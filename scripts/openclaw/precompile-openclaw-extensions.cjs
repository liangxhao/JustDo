'use strict';

/**
 * Pre-compile OpenClaw extension plugins from TypeScript to JavaScript.
 *
 * This eliminates the ~135s jiti/Babel runtime transpilation overhead on first
 * gateway startup. Compile setup-api entries too: bundled JavaScript uses the
 * native loader, while TypeScript setup triggers a fresh source/dependency
 * capture during configuration and migration checks.
 *
 * Usage:
 *   node scripts/openclaw/precompile-openclaw-extensions.cjs [runtime-dir]
 *
 * If runtime-dir is not specified, defaults to vendor/openclaw-runtime/current.
 */

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '../..');

// SDK imports that must stay external — jiti resolves them via alias at runtime.
const SDK_EXTERNALS = [
  'openclaw/plugin-sdk',
  'openclaw/plugin-sdk/*',
  'clawdbot/plugin-sdk',
  'clawdbot/plugin-sdk/*',
];

// Preserve the native SDK loaders and their package-relative binary resolution.
const NATIVE_EXTERNALS = ['@trycua/cua-driver', '@trycua/cua-driver-*', 'rastermill'];

// esbuild plugin: mark relative imports into openclaw core (../../../src/...)
// as external — they only exist in the full openclaw source tree and are
// resolved at runtime by jiti.
const openclawInternalsPlugin = {
  name: 'externalize-openclaw-internals',
  setup(build) {
    build.onResolve({ filter: /^\.\.\/.*\/src\// }, args => ({
      path: args.path,
      external: true,
    }));
  },
};
// Runtime copies have no repository tsconfig/package alias. Bundle SDK source
// helpers into ordinary Native extensions as well as app companion extensions.
const appSdkSourcesPlugin = {
  name: 'bundle-app-sdk-source',
  setup(build) {
    build.onResolve({ filter: /^@app-plugin\/sdk\/[a-z-]+$/ }, args => ({
      path: path.join(
        rootDir,
        'plugins/sdk/app-plugin-sdk',
        args.path.slice('@app-plugin/sdk/'.length) + '.ts',
      ),
    }));
  },
};

/**
 * Resolve the TypeScript entry point for a plugin directory.
 * Returns null if the plugin is already compiled (.js) or has no TS entry.
 */
function resolvePluginEntry(pluginDir) {
  const pkgPath = path.join(pluginDir, 'package.json');

  // 1) Try package.json → openclaw.extensions
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const entries = pkg.openclaw?.extensions;
      if (Array.isArray(entries) && entries.length > 0) {
        const entry = entries[0]; // First entry is the main one
        if (entry.endsWith('.js') || entry.endsWith('.mjs') || entry.endsWith('.cjs')) {
          return null; // Already compiled
        }
        const abs = path.resolve(pluginDir, entry);
        if (fs.existsSync(abs)) {
          return { entryAbs: abs, entryRel: entry, hasPkg: true };
        }
      }
    } catch {
      // Malformed package.json — fall through to convention
    }
  }

  // 2) Convention: index.ts
  const indexTs = path.join(pluginDir, 'index.ts');
  if (fs.existsSync(indexTs)) {
    return { entryAbs: indexTs, entryRel: './index.ts', hasPkg: fs.existsSync(pkgPath) };
  }

  return null;
}

async function precompileOpenClawExtensions(runtimeDir, options = {}) {
  const extensionsDir = path.join(runtimeDir, 'dist', 'extensions');
  if (!fs.existsSync(extensionsDir)) {
    if (options.required) {
      throw new Error(`[precompile-extensions] Missing extensions directory: ${extensionsDir}`);
    }
    console.log('[precompile-extensions] No extensions directory found, skipping.');
    return { compiled: 0, skipped: 0, errors: 0 };
  }
  const esbuild = require('esbuild');
  const t0 = Date.now();
  const dirs = fs
    .readdirSync(extensionsDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort();

  let compiled = 0;
  let skipped = 0;
  let errors = 0;

  for (const name of dirs) {
    const pluginDir = path.join(extensionsDir, name);
    const mainEntry = resolvePluginEntry(pluginDir);
    const entries = mainEntry ? [mainEntry] : [];
    // OpenClaw discovers setup independently of the main package entry. Even
    // an already compiled index.js may still have a TypeScript setup module.
    for (const directory of ['', 'dist']) {
      for (const extension of ['ts', 'mts', 'cts']) {
        for (const module of ['setup-api', 'provider-policy-api', 'provider-contract-api']) {
          const entryRel = `./${directory ? directory + '/' : ''}${module}.${extension}`;
          const entryAbs = path.join(pluginDir, entryRel);
          if (fs.existsSync(entryAbs)) entries.push({ entryAbs, entryRel, hasPkg: false });
        }
      }
    }

    const pkgPath = path.join(pluginDir, 'package.json');
    const manifestPath = path.join(pluginDir, 'openclaw.plugin.json');
    const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')) : {};
    const manifest = fs.existsSync(manifestPath)
      ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      : {};
    const preservePackageLayout = pkg.openclaw?.runtimeBundled === true ||
      pkg.openclaw?.build?.bundleFromSource === true;
    const declaredEntries = [
      manifest.capabilityCatalogEntry,
      ...(preservePackageLayout ? (pkg.openclaw?.build?.workerEntries ?? []) : []),
    ];
    for (const entryRel of declaredEntries) {
      if (typeof entryRel !== 'string' || !/\.(?:ts|mts|cts)$/.test(entryRel)) continue;
      const entryAbs = path.resolve(pluginDir, entryRel);
      const relative = path.relative(pluginDir, entryAbs);
      if (
        !relative ||
        relative.startsWith('..') ||
        path.isAbsolute(relative) ||
        !fs.existsSync(entryAbs)
      )
        throw new Error(`[precompile-extensions] Invalid declared entry for ${name}: ${entryRel}`);
      if (!entries.some(entry => entry.entryAbs === entryAbs))
        entries.push({ entryAbs, entryRel, hasPkg: false });
    }

    if (entries.length === 0) {
      skipped++;
      continue;
    }

    try {
      for (const entry of entries) {
        const outputExtension = entry.entryAbs.endsWith('.mts')
          ? '.mjs'
          : entry.entryAbs.endsWith('.cts')
            ? '.cjs'
            : '.js';
        const outFile = entry.entryAbs.replace(/\.(?:tsx?|mts|cts)$/, outputExtension);
        const outRel = entry.entryRel.replace(/\.(?:tsx?|mts|cts)$/, outputExtension);
        const splitRuntime = entry === mainEntry && pkg.openclaw?.build?.splitRuntime === true;
        if (splitRuntime && outputExtension === '.cjs') {
          throw new Error('Runtime code splitting requires an ESM entry');
        }
        await esbuild.build({
          entryPoints: [entry.entryAbs],
          bundle: true,
          platform: 'node',
          format: outputExtension === '.cjs' ? 'cjs' : 'esm',
          // The external-client MCP transport bundles cross-spawn's CJS helpers.
          // Give only this plugin's ESM bundle a native require for Node builtins.
          ...(name === 'runtime-services'
            ? {
                nodePaths: [path.join(rootDir, 'node_modules')],
                ...(outputExtension !== '.cjs'
                  ? {
                      banner: {
                        js: "import { createRequire as createRuntimeRequire } from 'node:module'; const require = createRuntimeRequire(import.meta.url);",
                      },
                    }
                  : {}),
              }
            : {}),
          target: 'es2023',
          ...(splitRuntime
            ? {
                splitting: true,
                // Keep lazy modules beside the entry so their package-relative resources resolve.
                outdir: path.dirname(outFile),
                outExtension: { '.js': outputExtension },
                chunkNames: 'runtime-[name]-[hash]',
              }
            : { outfile: outFile }),
          // Match resource sync for source-bundled packages so dependencies can
          // still load their workers and native assets next to their own modules.
          // Other extensions continue to inline dependencies except native SDKs.
          external: [...SDK_EXTERNALS, ...NATIVE_EXTERNALS],
          ...(preservePackageLayout ? { packages: 'external' } : {}),
          plugins: [appSdkSourcesPlugin, openclawInternalsPlugin],
          // Silence warnings about __dirname/__filename in ESM
          logLevel: 'warning',
        });

        // Keep the explicit entry in sync: bundled plugins do not infer adjacent .js files.
        if (entry.hasPkg) {
          const pkgPath = path.join(pluginDir, 'package.json');
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          if (Array.isArray(pkg.openclaw?.extensions)) {
            pkg.openclaw.extensions = pkg.openclaw.extensions.map(e =>
              e === entry.entryRel ? outRel : e,
            );
            fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
          }
        }

        if (manifest.capabilityCatalogEntry === entry.entryRel) {
          manifest.capabilityCatalogEntry = outRel;
          fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
        }
        if (pkg.openclaw?.build?.workerEntries?.includes(entry.entryRel)) {
          const updated = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          updated.openclaw.build.workerEntries = updated.openclaw.build.workerEntries.map(e =>
            e === entry.entryRel ? outRel : e,
          );
          fs.writeFileSync(pkgPath, JSON.stringify(updated, null, 2) + '\n');
        }

        // Remove source only after the package entry was updated successfully.
        if (entry.entryAbs !== outFile && fs.existsSync(entry.entryAbs)) {
          fs.unlinkSync(entry.entryAbs);
        }
      }

      compiled++;
    } catch (err) {
      console.error(`[precompile-extensions] FAILED ${name}: ${err.message || err}`);
      errors++;
    }
  }

  const elapsed = Date.now() - t0;
  console.log(
    `[precompile-extensions] Done in ${elapsed}ms: ` +
      `${compiled} compiled, ${skipped} skipped, ${errors} errors`,
  );

  if (errors > 0) {
    if (options.required) {
      throw new Error(`[precompile-extensions] Failed to compile ${errors} extension(s).`);
    }
    // Non-fatal — plugins will fall back to jiti runtime compilation
    console.warn(
      '[precompile-extensions] Some plugins failed to compile. They will use jiti fallback.',
    );
  }
  return { compiled, skipped, errors };
}

if (require.main === module) {
  const runtimeDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(rootDir, 'vendor', 'openclaw-runtime', 'current');
  precompileOpenClawExtensions(runtimeDir).catch(error => {
    console.error(
      `[precompile-extensions] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}

module.exports = { precompileOpenClawExtensions };
