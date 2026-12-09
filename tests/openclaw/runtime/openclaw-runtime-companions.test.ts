import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  getRuntimeCompanionPathsReferencedByBundle,
  hasStaleRuntimeWorkerImportMetaUrl,
  rewriteRuntimeWorkerImportMetaUrls,
  syncRuntimeBundledAssets,
  OPENCLAW_CLI_ROOT_FILES,
  verifyPublicCliRootFiles,
  verifyPublicCliArchiveEntries,
} = require('../../../scripts/openclaw/openclaw-runtime-companions.cjs') as {
  getRuntimeCompanionPathsReferencedByBundle: (bundle: string) => string[];
  hasStaleRuntimeWorkerImportMetaUrl: (bundle: string) => boolean;
  rewriteRuntimeWorkerImportMetaUrls: (source: string, replacement: string) => string;
  syncRuntimeBundledAssets: (runtimeRoot: string, bundle: string) => string[];
  OPENCLAW_CLI_ROOT_FILES: string[];
  verifyPublicCliRootFiles: (runtimeRoot: string) => void;
  verifyPublicCliArchiveEntries: (entries: Set<string>) => void;
};

it('requires native CLI helpers in both bare and archived runtimes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-cli-companions-'));
  try {
    for (const name of OPENCLAW_CLI_ROOT_FILES) fs.writeFileSync(path.join(root, name), 'export {};');
    const entries = new Set(OPENCLAW_CLI_ROOT_FILES.map(name => '/' + name));
    expect(() => verifyPublicCliRootFiles(root)).not.toThrow();
    expect(() => verifyPublicCliArchiveEntries(entries)).not.toThrow();
    fs.rmSync(path.join(root, 'cli-root-options.mjs'));
    entries.delete('/cli-root-options.mjs');
    expect(() => verifyPublicCliRootFiles(root)).toThrow('cli-root-options.mjs');
    expect(() => verifyPublicCliArchiveEntries(entries)).toThrow('cli-root-options.mjs');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('OpenClaw runtime companions', () => {
  it('keeps the Windows command Job launcher in dist after bundling', () => {
    const source = `function resolveManagedWindowsJobEntrypointUrl() {
      const e2 = new URL(import.meta.url);
      const t4 = e2.pathname.lastIndexOf('/dist/');
      return t4 < 0 ? new URL('./managed-windows-job-launcher.mjs', e2) : new URL(e2.pathname.slice(0, t4 + 6) + 'tooling/managed-windows-job-launcher.js', e2);
    }`;
    expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);
    const rewritten = rewriteRuntimeWorkerImportMetaUrls(source,
      'new URL("./dist/managed-windows-job-fixture.mjs", "file:///runtime/gateway-bundle.mjs").href');
    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(new Function(rewritten + '; return resolveManagedWindowsJobEntrypointUrl().href;')())
      .toBe('file:///runtime/dist/tooling/managed-windows-job-launcher.js');
    expect(getRuntimeCompanionPathsReferencedByBundle(rewritten))
      .toContain('dist/tooling/managed-windows-job-launcher.js');
    expect(rewriteRuntimeWorkerImportMetaUrls(rewritten, 'another')).toBe(rewritten);
  });
  it('makes the original build identity available beside the bundled commit reader', () => {
    const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-build-identity-'));
    try {
      fs.mkdirSync(path.join(runtimeRoot, 'dist'));
      const sourcePath = path.join(runtimeRoot, 'dist', 'build-info.json');
      const metadata = { version: '2026.9.6', builtAt: '2026-09-23T16:33:12.144Z' };
      fs.writeFileSync(sourcePath, JSON.stringify(metadata));
      const bundledRequire = createRequire(path.join(runtimeRoot, 'gateway-bundle.mjs'));
      expect(() => bundledRequire('./build-info.json')).toThrow();

      const copied = syncRuntimeBundledAssets(runtimeRoot, 'build-info.json');

      expect(copied).toEqual(['build-info.json']);
      expect(bundledRequire('./build-info.json')).toEqual(metadata);
      expect(fs.readFileSync(path.join(runtimeRoot, 'build-info.json'))).toEqual(
        fs.readFileSync(sourcePath),
      );
      expect(
        getRuntimeCompanionPathsReferencedByBundle('build-info.json'),
      ).toEqual(['build-info.json']);
    } finally {
      fs.rmSync(runtimeRoot, { recursive: true, force: true });
    }
  });

  it('rejects missing build metadata referenced by the bundle', () => {
    const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-build-identity-'));
    try {
      expect(() =>
        syncRuntimeBundledAssets(runtimeRoot, 'build-info.json'),
      ).toThrow('dist/build-info.json');
      expect(fs.existsSync(path.join(runtimeRoot, 'build-info.json'))).toBe(false);
    } finally {
      fs.rmSync(runtimeRoot, { recursive: true, force: true });
    }
  });

  it.each(['"', "'", '\x60'])('resolves the native launcher with %s quotes from the original entry location', (quote) => {
    const launcher = quote + '../node-host-launcher.mjs' + quote;
    const source = `await import(new URL(${launcher}, import.meta.url).href);`;
    expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);
    const rewritten = rewriteRuntimeWorkerImportMetaUrls(
      source,
      'new URL("./dist/entry.js", import.meta.url).href',
    );
    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(rewritten).toContain(
      `new URL(${launcher}, new URL("./dist/entry.js", import.meta.url).href)`,
    );
    expect(getRuntimeCompanionPathsReferencedByBundle(rewritten)).toEqual([
      'node-host-launcher.mjs',
    ]);
  });

  it('retains the renderer-independent highlight chunk at its published dist location', () => {
    const source = 'createRequire(import.meta.url)(new URL(`highlight-runtime-A1b9.mjs`, import.meta.url).href);';
    const ownerUrl = 'new URL("./dist/ignore-rules-A2c9.mjs", import.meta.url).href';
    expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);
    const rewritten = rewriteRuntimeWorkerImportMetaUrls(source, ownerUrl);
    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(rewritten).toContain('new URL(`highlight-runtime-A1b9.mjs`, ' + ownerUrl + ')');
    expect(getRuntimeCompanionPathsReferencedByBundle(rewritten)).toEqual(['dist/highlight-runtime-A1b9.mjs']);
  });

  it.each([
    { role: 'state', relative: 'assets', owner: 'dist/sqlite-catalogs.mjs' },
    { role: 'agent', relative: '../../assets', owner: 'dist/config/sessions/sqlite-catalogs.mjs' },
  ])('preserves the native $role catalog location when bundling $owner', ({ role, relative, owner }) => {
    const entry = `${relative}/sqlite-schema/sqlite-${role}-catalogs.json`;
    const source = `return new URL(${JSON.stringify(entry)}, import.meta.url).href;`;
    expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);

    const rewritten = rewriteRuntimeWorkerImportMetaUrls(source, `new URL('./${owner}', 'file:///runtime/gateway-bundle.mjs').href`);
    const expected = `dist/assets/sqlite-schema/sqlite-${role}-catalogs.json`;
    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(new Function(rewritten)()).toBe(`file:///runtime/${expected}`);
    expect(getRuntimeCompanionPathsReferencedByBundle(rewritten)).toContain(expected);
    expect(rewriteRuntimeWorkerImportMetaUrls(rewritten, 'alternate')).toBe(rewritten);
  });

  it.each([
    { asset: '../dist/archive-parser.wasm', owner: 'node_modules/@openclaw/fs-safe/dist/archive-tar-wasm.js' },
    { asset: './owner-dacl-batch-worker.js', owner: 'node_modules/@openclaw/fs-safe/dist/windows-security-command.js' },
    { asset: 'tree-sitter-bash.wasm', owner: 'dist/extract.mjs' },
  ])('uses the original owner for $asset after bundling', ({ asset, owner }) => {
    const original = `return new URL(${JSON.stringify(asset)}, import.meta.url).href;`;
    const ownerUrl = new URL(owner, 'file:///runtime/gateway-bundle.mjs');
    const rewritten = rewriteRuntimeWorkerImportMetaUrls(original, JSON.stringify(ownerUrl.href));
    const assetUrl = new URL(asset, ownerUrl);

    expect(hasStaleRuntimeWorkerImportMetaUrl(original)).toBe(true);
    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(new Function(rewritten)()).toBe(assetUrl.href);
    expect(getRuntimeCompanionPathsReferencedByBundle(rewritten)).toContain(
      assetUrl.pathname.slice('/runtime/'.length),
    );
  });

  it('keeps all native session export templates next to the original command owner', () => {
    const source = 'const EXPORT_HTML_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "export-html");';
    const rewritten = rewriteRuntimeWorkerImportMetaUrls(
      source, 'new URL("./dist/commands-handlers.runtime.mjs", import.meta.url).href',
    );

    expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);
    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(rewritten).toContain('fileURLToPath(new URL("./dist/commands-handlers.runtime.mjs", import.meta.url).href)');
    expect(getRuntimeCompanionPathsReferencedByBundle(rewritten)).toEqual([
      'dist/export-html/template.html',
      'dist/export-html/template.css',
      'dist/export-html/template.js',
      'dist/export-html/vendor/marked.min.js',
      'dist/export-html/vendor/highlight.min.js',
    ]);
  });

  it('keeps built plugin contract discovery in the published runtime mode', () => {
    const source = [
      'const CURRENT_MODULE_PATH = fileURLToPath(import.meta.url);',
      'const RUNNING_FROM_BUILT_ARTIFACT = CURRENT_MODULE_PATH.includes("/dist/");',
      'return RUNNING_FROM_BUILT_ARTIFACT;',
    ].join('\n');
    const rewritten = rewriteRuntimeWorkerImportMetaUrls(source, '"file:///runtime/dist/setup-registry.mjs"');
    expect(hasStaleRuntimeWorkerImportMetaUrl(source.replace(';\nconst RUNNING_FROM_BUILT_ARTIFACT', ', RUNNING_FROM_BUILT_ARTIFACT'))).toBe(true);

    expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);
    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(new Function('fileURLToPath', rewritten)((url: string) => new URL(url).pathname)).toBe(true);
  });

  it('preserves the file and versioned chunk of the published config reader', () => {
    const unrebased = 'new URL("./io.runtime-DH6SjeIF.mjs", import.meta.url).href';
    const rebased = 'new URL("./io.runtime-DH6SjeIF.mjs", new URL("./dist/io.runtime.js", import.meta.url).href).href';
    expect(hasStaleRuntimeWorkerImportMetaUrl(unrebased)).toBe(true);
    expect(hasStaleRuntimeWorkerImportMetaUrl(rebased)).toBe(false);
    expect(getRuntimeCompanionPathsReferencedByBundle(rebased)).toEqual([
      'dist/io.runtime.js',
      'dist/io.runtime-DH6SjeIF.mjs',
    ]);
  });

  it('anchors the shared v2026.9.6 process entrypoints module to its dist location', () => {
    const source = `
      const currentModuleUrl = import.meta.url;
      const runtimeProcessEntrypoints = {
        sqliteReadOnly: {
          currentModuleUrl,
          sourceWorkerName: 'sqlite-readonly-location.worker',
          distWorkerPath: 'infra/sqlite-readonly-location.worker.js',
        },
      };
    `;

    expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);

    const rewritten = rewriteRuntimeWorkerImportMetaUrls(
      source,
      "new URL('./dist/runtime-process-entrypoints.js', import.meta.url).href",
    );

    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(rewritten).toContain(
      "const currentModuleUrl = new URL('./dist/runtime-process-entrypoints.js', import.meta.url).href;",
    );
  });

  it('anchors generic runtime workers to their original dist module', () => {
    const source = `
      const workerUrl = resolveRuntimeWorkerUrl({
        currentModuleUrl: import.meta.url,
        sourceWorkerName: 'sqlite-readonly-location.worker',
        distWorkerPath: 'infra/sqlite-readonly-location.worker.js',
      });
      const unrelated = import.meta.url;
    `;

    const rewritten = rewriteRuntimeWorkerImportMetaUrls(
      source,
      "new URL('./dist/sqlite-readonly-location.js', import.meta.url).href",
    );

    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(rewritten).toContain(
      "currentModuleUrl: new URL('./dist/sqlite-readonly-location.js', import.meta.url).href",
    );
    expect(rewritten).toContain('const unrelated = import.meta.url');
  });

  it('anchors the database verifier worker to its original dist module', () => {
    const source = `
      function resolveDatabaseVerifyWorkerUrl(currentModuleUrl = import.meta.url) {
        return new URL('./openclaw-database-verify.worker.js', currentModuleUrl);
      }
    `;

    const rewritten = rewriteRuntimeWorkerImportMetaUrls(
      source,
      "new URL('./dist/state/openclaw-database-verify.js', import.meta.url).href",
    );

    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(rewritten).toContain(
      "currentModuleUrl = new URL('./dist/state/openclaw-database-verify.js', import.meta.url).href",
    );
  });

  it('requires every companion referenced by the v2026.9.6 bundle', () => {
    const bundle = `
      distWorkerPath: 'infra/sqlite-readonly-location.worker.js';
      distWorkerPath: 'agents/model-provider-auth.worker.js';
      return new URL('./openclaw-database-verify.worker.js', currentModuleUrl);
      distWorkerPath: 'config/sessions/session-accessor.sqlite-archive.worker.js';
      distWorkerPath: 'config/sessions/session-transcript-reconcile.worker.js';
      distWorkerPath: 'infra/tailscale-route-owner.worker.js';
      distWorkerPath: 'process/supervisor/service-child-relay.js';
      distWorkerPath: 'process/supervisor/service-child-group-anchor.js';
      distWorkerPath: 'process/supervisor/service-child-windows-job-anchor.js';
    `;

    expect(getRuntimeCompanionPathsReferencedByBundle(bundle)).toEqual([
      'dist/agents/model-provider-auth.worker.js',
      'dist/state/openclaw-database-verify.worker.js',
      'dist/infra/sqlite-readonly-location.worker.js',
      'dist/config/sessions/session-accessor.sqlite-archive.worker.js',
      'dist/config/sessions/session-transcript-reconcile.worker.js',
      'dist/infra/tailscale-route-owner.worker.js',
      'dist/process/supervisor/service-child-relay.js',
      'dist/process/supervisor/service-child-group-anchor.js',
      'dist/process/supervisor/service-child-windows-job-anchor.js',
    ]);
  });

  it('copies web-tree-sitter WASM beside a bundle that resolves it via import.meta.url', () => {
    const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-runtime-companions-'));
    const sourcePath = path.join(
      runtimeRoot,
      'node_modules',
      'web-tree-sitter',
      'web-tree-sitter.wasm',
    );

    try {
      fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
      fs.writeFileSync(sourcePath, Buffer.from([0x00, 0x61, 0x73, 0x6d]));

      const copied = syncRuntimeBundledAssets(
        runtimeRoot,
        `return new URL('web-tree-sitter.wasm', import.meta.url).href;`,
      );

      expect(copied).toEqual(['web-tree-sitter.wasm']);
      expect(fs.readFileSync(path.join(runtimeRoot, 'web-tree-sitter.wasm'))).toEqual(
        fs.readFileSync(sourcePath),
      );
      expect(getRuntimeCompanionPathsReferencedByBundle('load web-tree-sitter.wasm')).toContain(
        'web-tree-sitter.wasm',
      );
    } finally {
      fs.rmSync(runtimeRoot, { recursive: true, force: true });
    }
  });
});

it('anchors the dynamically loaded binding repair companion to dist after bundling', () => {
  const source =
    'return new URL(source ? `./legacy-config-binding-repair.runtime.ts` : `./legacy-config-binding-repair.runtime.js`, import.meta.url).href;';
  const replacement = 'new URL("./dist/io.snapshot.mjs", "file:///runtime/gateway-bundle.mjs").href';
  expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);
  const rewritten = rewriteRuntimeWorkerImportMetaUrls(source, replacement);
  expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
  expect(new Function('source', rewritten)(false))
    .toBe('file:///runtime/dist/legacy-config-binding-repair.runtime.js');
  expect(getRuntimeCompanionPathsReferencedByBundle(rewritten)).toContain(
    'dist/legacy-config-binding-repair.runtime.js',
  );
});

it('anchors the shared entrypoint factory and inventories every referenced native worker', () => {
  const source =
    'function runtimeProcessEntrypoint(modulePath) { return { currentModuleUrl: import.meta.url, sourceWorkerName: modulePath, distWorkerPath: modulePath + ".js" }; } const entries = { readonly: runtimeProcessEntrypoint("infra/sqlite-readonly-location.worker"), state: runtimeProcessEntrypoint("state/openclaw-state.worker"), memory: runtimeProcessEntrypoint("worker/memory-worker-entry") };';
  expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);
  const replacement =
    'new URL("./dist/runtime-process-entrypoints-native.mjs", "file:///runtime/gateway-bundle.mjs").href';
  const rewritten = rewriteRuntimeWorkerImportMetaUrls(source, replacement);
  expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
  expect(new Function(rewritten + '; return entries.readonly.currentModuleUrl;')()).toBe(
    'file:///runtime/dist/runtime-process-entrypoints-native.mjs',
  );
  expect(getRuntimeCompanionPathsReferencedByBundle(rewritten)).toEqual([
    'dist/infra/sqlite-readonly-location.worker.js',
    'dist/state/openclaw-state.worker.js',
    'dist/worker/memory-worker-entry.js',
  ]);
  expect(rewriteRuntimeWorkerImportMetaUrls(rewritten, replacement)).toBe(rewritten);
});
it('anchors the shared credential and database process inventory to its original module', () => {
  const source = [
    'function createRuntimeProcessEntrypoints(currentModuleUrl) {',
    '  return {',
    '    credential: new URL("./infra/client-credential.worker.js", currentModuleUrl).href,',
    '    sqlite: new URL("./infra/sqlite-store.worker.js", currentModuleUrl).href,',
    '  };',
    '}',
    'const runtimeProcessEntrypoints = createRuntimeProcessEntrypoints(import.meta.url);',
  ].join('\n');
  const replacement =
    'new URL("./dist/runtime-process-entrypoints-native.mjs", "file:///runtime/gateway-bundle.mjs").href';
  const rewritten = rewriteRuntimeWorkerImportMetaUrls(source, replacement);
  expect(hasStaleRuntimeWorkerImportMetaUrl(
    'runtimeProcessEntrypoints2 = createRuntimeProcessEntrypoints3(import.meta.url);',
  )).toBe(true);
  expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
  expect(new Function(rewritten + '\nreturn runtimeProcessEntrypoints;')()).toEqual({
    credential: 'file:///runtime/dist/infra/client-credential.worker.js',
    sqlite: 'file:///runtime/dist/infra/sqlite-store.worker.js',
  });
  expect(rewriteRuntimeWorkerImportMetaUrls(rewritten, replacement)).toBe(rewritten);
});

it('verifies published runtime output paths for workers and sealed processes', () => {
  const declarations = [
    'runtimeProcessEntrypoint(`worker/memory-worker-entry`,`agents/workspace-memory.worker`)',
    'loaderFreeEntrypoint(`infra/runtime-worker-loader`)',
    'runtimeProcessEntrypoint(`infra/package-update-activation-sealed`,`package-update-activation-recovery`,`.mjs`)',
  ].join('\n');
  expect(getRuntimeCompanionPathsReferencedByBundle(declarations)).toEqual([
    'dist/agents/workspace-memory.worker.js',
    'dist/infra/runtime-worker-loader.js',
    'dist/package-update-activation-recovery.mjs',
  ]);
});

it.each(['facade-activation-check', 'plugin-metadata-readers', 'telegram-ingress-worker'])(
  'anchors the %s companion to its original module',
  name => {
    const source = 'new URL("./' + name + '.runtime.js", import.meta.url)';
    const rewritten = rewriteRuntimeWorkerImportMetaUrls(source, 'originalModuleUrl');
    expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);
    expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
    expect(rewritten).toContain(', originalModuleUrl)');
    expect(getRuntimeCompanionPathsReferencedByBundle(rewritten)).toContain(
      'dist/' + name + '.runtime.js',
    );
  },
);
it('preserves the source module for compile-cache self workers and lazy runtime imports', () => {
  const source =
    'new Worker(new URL(import.meta.url)); importRuntimeModule(import.meta.url, ["./subagent-registry.runtime", ".js"]);';
  const rewritten = rewriteRuntimeWorkerImportMetaUrls(source, 'originalModuleUrl');
  expect(hasStaleRuntimeWorkerImportMetaUrl(source)).toBe(true);
  expect(hasStaleRuntimeWorkerImportMetaUrl(rewritten)).toBe(false);
  expect(rewritten).toContain('new Worker(new URL(originalModuleUrl))');
  expect(rewritten).toContain('importRuntimeModule(originalModuleUrl,');
});
