'use strict';

/**
 * Clean up unnecessary files from the OpenClaw runtime to reduce package size.
 *
 * Two strategies:
 * 1. Remove unnecessary files (.map, .d.ts, README, etc.) from all packages
 * 2. Replace large packages not needed at runtime with lightweight stubs
 *    (same approach as AutoClaw — import succeeds, actual calls throw in existing try-catch)
 */

const fs = require('fs');
const path = require('path');
const { retireAppPlugins } = require('../plugins/retired-app-plugins.cjs');
const { prepareChromeRelay } = require('./prepare-chrome-relay.cjs');

const REMOVE_OPTIONS = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 200,
};

function resolveRepoRoot() {
  return path.resolve(__dirname, '../..');
}

function removeDirectory(dirPath) {
  fs.rmSync(dirPath, REMOVE_OPTIONS);
}

// ─── Strategy 1: File cleanup patterns ───

const PATTERNS_TO_DELETE = [
  // Debug symbols are kept by build tooling, not needed to load native modules.
  /\.pdb$/i,
  // Source maps
  /\.map$/i,
  // TypeScript declarations
  /\.d\.ts$/i,
  /\.d\.cts$/i,
  /\.d\.mts$/i,
  // Documentation files
  /^readme(\.(md|txt|rst))?$/i,
  /^changelog(\.(md|txt|rst))?$/i,
  /^history(\.(md|txt|rst))?$/i,
  /^license(\.(md|txt))?$/i,
  /^licence(\.(md|txt))?$/i,
  /^authors(\.(md|txt))?$/i,
  /^contributors(\.(md|txt))?$/i,
  // Config files not needed at runtime
  /^\.eslintrc/i,
  /^\.prettierrc/i,
  /^\.editorconfig$/i,
  /^\.npmignore$/i,
  /^\.gitignore$/i,
  /^\.gitattributes$/i,
  /^tsconfig(\..+)?\.json$/i,
  /^jest\.config/i,
  /^vitest\.config/i,
  /^\.babelrc/i,
  /^babel\.config/i,
  // Test files
  /\.test\.\w+$/i,
  /\.spec\.\w+$/i,
];

const DIRS_TO_DELETE = new Set([
  'test',
  'tests',
  '__tests__',
  '__mocks__',
  '.github',
  'example',
  'examples',
  'coverage',
]);

// ─── Strategy 2: Stub replacements ───
// Packages not needed in headless gateway mode, replaced with lightweight stubs.
// The stub allows require/import to succeed but throws when actually called.
// Callers already have try-catch protection.

// OpenClaw 2026.9.6 also uses Koffi for Windows SQLite snapshot filesystem checks.
// Keep its loader and platform native package even in headless Gateway builds.
const PACKAGES_TO_STUB = [];

const GENERIC_STUB_INDEX_CJS = `// Stub (CJS): this package is not needed for headless gateway operation.
module.exports = new Proxy({}, {
  get(_, prop) {
    if (prop === '__esModule') return false;
    if (prop === 'default') return module.exports;
    if (prop === 'then') return undefined;
    return function() {
      throw new Error(require('./package.json').name + ' is not available in this build');
    };
  }
});
`;

const GENERIC_STUB_INDEX_ESM = `// Stub (ESM): this package is not needed for headless gateway operation.
const handler = {
  get(_, prop) {
    if (prop === 'then') return undefined;
    return function() {
      throw new Error('This package is not available in this build (stub)');
    };
  }
};
const stub = new Proxy({}, handler);
export default stub;
export const chromium = stub;
export const devices = stub;
export const firefox = stub;
export const webkit = stub;
export const getDocument = stub;
export const version = '0.0.0-stub';
`;

function stubPackage(pkgDir, pkgName, stats) {
  if (!fs.existsSync(pkgDir)) return;

  // Read original version for the stub package.json
  let version = '0.0.0-stub';
  try {
    const origPkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    version = origPkg.version || version;
  } catch {
    /* ignore */
  }

  // Remove all contents
  removeDirectory(pkgDir);
  fs.mkdirSync(pkgDir, { recursive: true });

  // Write dual CJS + ESM stub files
  fs.writeFileSync(path.join(pkgDir, 'index.js'), GENERIC_STUB_INDEX_CJS, 'utf8');
  fs.writeFileSync(path.join(pkgDir, 'index.mjs'), GENERIC_STUB_INDEX_ESM, 'utf8');
  fs.writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify(
      {
        name: pkgName,
        version,
        main: 'index.js',
        exports: {
          '.': {
            import: './index.mjs',
            require: './index.js',
            default: './index.js',
          },
        },
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  stats.stubbed.push(pkgName);
}

// ─── File cleanup ───

function isLegalMetadataFile(filename) {
  return /^(?:licen[cs]es?|copying|copyright|notices?|third[_-]party[_-](?:notices?|licenses?)|patents|authors)(?:[._-].+)?$/i.test(filename);
}

function isLegalMetadataPath(entryPath) {
  const segments = entryPath.replaceAll('\\', '/').split('/');
  return segments.some(isLegalMetadataFile);
}

function shouldDeleteFile(filename, options = {}) {
  // Markdown can be native agent-readable knowledge, including dependency docs.
  if (/\.md$/i.test(filename) || isLegalMetadataFile(filename)) return false;
  if (options.preserveLegalFiles && /^readme(?:\.(?:txt|rst))?$/i.test(filename)) return false;
  return PATTERNS_TO_DELETE.some(pattern => pattern.test(filename));
}

function isCompiledSdkSourceDirectory(parentDir, entryName) {
  if (entryName !== 'src') return false;
  const packagePath = path.join(parentDir, 'package.json');
  if (!fs.existsSync(packagePath)) return false;
  const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  const entryPoints = {
    openai: ['index.js', 'index.mjs'],
    '@anthropic-ai/sdk': ['index.js', 'index.mjs'],
    '@mistralai/mistralai': ['esm/index.js'],
  }[pkg.name];
  return Boolean(entryPoints?.every(entry => fs.existsSync(path.join(parentDir, entry))));
}

function cleanDir(dirPath, stats, options = {}) {
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);

    if (entry.isDirectory()) {
      if (options.protectedDirectories?.has(path.resolve(fullPath))) continue;
      if (isLegalMetadataFile(entry.name)) continue;
      // Only reviewed SDKs with their compiled entry points present qualify.
      // Retain Markdown even inside these source trees for agent knowledge.
      if (isCompiledSdkSourceDirectory(dirPath, entry.name)) {
        cleanDir(fullPath, stats, { ...options, compiledSourceOnly: true });
        continue;
      }
      if (DIRS_TO_DELETE.has(entry.name.toLowerCase()) && !options.compiledSourceOnly) {
        // Traverse filtered trees so their notices and agent-readable Markdown
        // survive even when adjacent development-only files are discarded.
        cleanDir(fullPath, stats, { ...options, compiledSourceOnly: true });
        continue;
      }
      cleanDir(fullPath, stats, options);
      // Remove empty directories
      try {
        const remaining = fs.readdirSync(fullPath);
        if (remaining.length === 0) {
          fs.rmdirSync(fullPath);
        }
      } catch {
        /* ignore */
      }
    } else if (entry.isFile() &&
      (shouldDeleteFile(entry.name, options) ||
        (options.compiledSourceOnly && !/\.md$/i.test(entry.name) &&
          !isLegalMetadataFile(entry.name)))) {
      try {
        const size = fs.statSync(fullPath).size;
        fs.unlinkSync(fullPath);
        stats.filesRemoved++;
        stats.bytesFreed += size;
      } catch {
        /* ignore */
      }
    }
  }
}

function pruneExtensionDependencies(extensionDir, options = {}) {
  const nodeModulesDir = path.join(extensionDir, 'node_modules');
  const stats = { filesRemoved: 0, dirsRemoved: 0, bytesFreed: 0 };
  if (fs.existsSync(nodeModulesDir)) {
    cleanDir(nodeModulesDir, stats, {
      preserveLegalFiles: options.preserveLegalFiles === true,
    });
  }
  return stats;
}

function shouldPreserveExtensionLegalFiles(extensionId) {
  return (
    extensionId === 'acpx' ||
    extensionId === 'openai' ||
    extensionId === 'mxc' ||
    extensionId === 'stt-local-cli' ||
    extensionId === 'typesafe'
  );
}

// ─── Extension pruning policy ───

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function listLocalExtensionIds(repoRoot) {
  const sourceDir = path.join(repoRoot, 'plugins/extensions');
  if (!fs.existsSync(sourceDir)) {
    return [];
  }

  return fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);
}

function loadExtensionPrunePolicy(repoRoot) {
  const policyPath = path.join(repoRoot, 'plugins', 'extensions', 'prune-policy.json');
  if (!fs.existsSync(policyPath)) {
    return { policyPath, keep: [], protected: [] };
  }

  const policy = readJson(policyPath);
  const packagePath = path.join(repoRoot, 'package.json');
  const expectedOpenClawVersion = String(readJson(packagePath)?.openclaw?.version || '').replace(
    /^v/,
    '',
  );
  if (!expectedOpenClawVersion || policy.openclawVersion !== expectedOpenClawVersion) {
    throw new Error(
      `Extension prune policy targets OpenClaw ${String(policy.openclawVersion)}, ` +
        `expected ${expectedOpenClawVersion || 'a package.json openclaw.version'}: ${policyPath}`,
    );
  }
  if (!Array.isArray(policy.keep)) {
    throw new Error(`Invalid extension prune policy, "keep" must be an array: ${policyPath}`);
  }
  if (!Array.isArray(policy.remove)) {
    throw new Error(`Invalid extension prune policy, "remove" must be an array: ${policyPath}`);
  }

  const remove = policy.remove.flatMap((group, index) => {
    if (!group || !Array.isArray(group.extensions)) {
      throw new Error(
        `Invalid extension prune policy, "remove[${index}].extensions" must be an array: ${policyPath}`,
      );
    }
    return group.extensions;
  });
  const invalidIds = [...policy.keep, ...remove].filter(
    extensionId => typeof extensionId !== 'string' || extensionId.trim().length === 0,
  );
  if (invalidIds.length > 0) {
    throw new Error(
      `Invalid extension prune policy, extension ids must be non-empty strings: ${policyPath}`,
    );
  }

  const duplicates = [...policy.keep, ...remove].filter(
    (extensionId, index, extensionIds) => extensionIds.indexOf(extensionId) !== index,
  );
  if (duplicates.length > 0) {
    throw new Error(
      `Invalid extension prune policy, duplicate extension ids: ${[...new Set(duplicates)].join(', ')}`,
    );
  }

  return {
    policyPath,
    keep: policy.keep,
    remove,
    archiveExclusions: policy.remove.filter(group => group.excludeFromGatewayArchive === true)
      .flatMap(group => group.extensions),
    protected: listLocalExtensionIds(repoRoot),
  };
}

function pruneRuntimeExtensions(runtimeRoot, stats, options = {}) {
  const repoRoot = options.repoRoot || resolveRepoRoot();
  const label = options.label || 'prune-openclaw-runtime';
  const extensionsDir = path.join(runtimeRoot, 'dist', 'extensions');
  if (!fs.existsSync(extensionsDir)) {
    return;
  }

  const policy = loadExtensionPrunePolicy(repoRoot);
  const retired = retireAppPlugins(repoRoot, runtimeRoot, options);
  for (const entry of retired) {
    stats.extensionDirsRemoved++;
    stats.bytesFreed += entry.bytes;
  }

  if (policy.keep.length === 0) {
    console.log(`[${label}] No extension keep policy found, skipping extension directory pruning.`);
    return { kept: [], protected: [], removed: retired.map(item => item.id) };
  }

  const keep = new Set([...policy.keep, ...policy.protected]);
  // A local replacement must actually have been assembled. Merely having the
  // same directory name must never protect the public upstream implementation.
  for (const id of policy.protected) {
    const sourcePackage = path.join(repoRoot, 'plugins/extensions', id, 'package.json');
    if (!fs.existsSync(sourcePackage)) continue;
    const source = JSON.parse(fs.readFileSync(sourcePackage, 'utf8'));
    if (source.openclaw?.runtimeBundled !== true) continue;
    const targetPackage = path.join(extensionsDir, id, 'package.json');
    const target = fs.existsSync(targetPackage)
      ? JSON.parse(fs.readFileSync(targetPackage, 'utf8'))
      : null;
    if (target?.openclaw?.runtimeBundled !== true || target.version !== source.version)
      throw new Error(`[${label}] Missing local source replacement: ${id}`);
  }
  const reviewed = new Set([...policy.keep, ...policy.remove, ...policy.protected]);
  const removed = retired.map(item => item.id);
  const protectedKept = [];
  const entries = fs.readdirSync(extensionsDir, { withFileTypes: true });
  const unknown = entries
    .filter(entry => entry.isDirectory() && !reviewed.has(entry.name))
    .map(entry => entry.name)
    .sort();

  if (unknown.length > 0) {
    throw new Error(
      `Unreviewed OpenClaw extension dirs found: ${unknown.join(', ')}. ` +
        `Update ${policy.policyPath} before pruning this runtime.`,
    );
  }

  if (!keep.has('browser') && entries.some(entry => entry.isDirectory() && entry.name === 'browser')) {
    prepareChromeRelay(runtimeRoot);
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    if (keep.has(entry.name)) {
      if (policy.protected.includes(entry.name) && !policy.keep.includes(entry.name)) {
        protectedKept.push(entry.name);
      }
      continue;
    }

    const fullPath = path.join(extensionsDir, entry.name);
    const size = getDirectorySize(fullPath);
    removeDirectory(fullPath);
    removed.push(entry.name);
    stats.extensionDirsRemoved++;
    stats.bytesFreed += size;
  }

  console.log(
    `[${label}] Extension keep policy: kept ${policy.keep.length} OpenClaw-managed extensions` +
      (protectedKept.length > 0 ? `, protected local extensions: ${protectedKept.join(', ')}` : ''),
  );
  console.log(
    `[${label}] Removed ${removed.length} extension dirs` +
      (removed.length > 0 ? `: ${removed.join(', ')}` : ''),
  );

  return { kept: policy.keep, protected: protectedKept, removed };
}

function getDirectorySize(dirPath) {
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    try {
      if (entry.isDirectory()) {
        total += getDirectorySize(fullPath);
      } else if (entry.isFile()) {
        total += fs.statSync(fullPath).size;
      }
    } catch {
      /* ignore */
    }
  }

  return total;
}

function logSummary(stats) {
  const mbFreed = (stats.bytesFreed / 1024 / 1024).toFixed(1);
  console.log(
    `[prune-openclaw-runtime] Stubbed: ${stats.stubbed.length > 0 ? stats.stubbed.join(', ') : 'none'}`,
  );
  console.log(
    `[prune-openclaw-runtime] Removed ${stats.filesRemoved} files, ${stats.dirsRemoved} dirs, ` +
      `${stats.extensionDirsRemoved} extension dirs, freed ${mbFreed} MB`,
  );
}

// ─── Main ───

function main() {
  const runtimeRoot =
    process.argv[2] || path.join(__dirname, '../..', 'vendor', 'openclaw-runtime', 'current');

  if (!fs.existsSync(runtimeRoot)) {
    console.error(`[prune-openclaw-runtime] Runtime root not found: ${runtimeRoot}`);
    process.exit(1);
  }

  console.log(`[prune-openclaw-runtime] Cleaning ${runtimeRoot} ...`);

  const stats = {
    filesRemoved: 0,
    dirsRemoved: 0,
    extensionDirsRemoved: 0,
    bytesFreed: 0,
    stubbed: [],
  };

  const nodeModulesDir = path.join(runtimeRoot, 'node_modules');
  if (!fs.existsSync(nodeModulesDir)) {
    console.log('[prune-openclaw-runtime] No node_modules found, skipping node_modules cleanup.');
    logSummary(stats);
    return;
  }
  // Upstream bundled dependencies are source artifacts, including legal notices
  // and any declared development-looking files. Keep their complete proven tree.
  const bundledProof = path.join(runtimeRoot, 'runtime-bundled-dependencies.json');
  const packageFile = path.join(runtimeRoot, 'package.json');
  const metadata = fs.existsSync(packageFile) ? readJson(packageFile) : {};
  let verifyBundled;
  let protectedDirectories = new Set();
  if (fs.existsSync(bundledProof) || 'bundleDependencies' in metadata || 'bundledDependencies' in metadata) {
    const { verifyBundledDependencies } = require('./openclaw-bundled-dependencies.cjs');
    const { readOpenClawSourceLock } = require('./verify-openclaw-runtime-patches.cjs');
    const repoRoot = resolveRepoRoot();
    const sourceLock = readOpenClawSourceLock(repoRoot, readJson(path.join(repoRoot, 'package.json')).openclaw.version);
    verifyBundled = () => verifyBundledDependencies(fs.realpathSync(runtimeRoot), { sourceLock });
    protectedDirectories = new Set(verifyBundled().dependencies.map(dependency =>
      path.resolve(runtimeRoot, dependency.path)));
  }

  // Step 1: Replace large unnecessary packages with stubs
  for (const pkgName of PACKAGES_TO_STUB) {
    stubPackage(path.join(nodeModulesDir, pkgName), pkgName, stats);
  }

  // Step 1b: Remove broken .bin symlinks left behind by stubbed packages
  const binDir = path.join(nodeModulesDir, '.bin');
  if (fs.existsSync(binDir)) {
    try {
      for (const entry of fs.readdirSync(binDir)) {
        const linkPath = path.join(binDir, entry);
        try {
          fs.statSync(linkPath); // follows symlink — throws if target is missing
        } catch {
          fs.unlinkSync(linkPath);
          stats.filesRemoved++;
        }
      }
    } catch {
      /* ignore */
    }
  }

  // Step 2: Clean unnecessary files from node_modules only
  cleanDir(nodeModulesDir, stats, { protectedDirectories });

  // Step 3: Clean node_modules inside extensions (but not extension source files)
  const extensionsDir = path.join(runtimeRoot, 'dist', 'extensions');
  if (fs.existsSync(extensionsDir)) {
    try {
      for (const ext of fs.readdirSync(extensionsDir, { withFileTypes: true })) {
        if (!ext.isDirectory()) continue;
        const extNodeModules = path.join(extensionsDir, ext.name, 'node_modules');
        if (fs.existsSync(extNodeModules)) {
          cleanDir(extNodeModules, stats, {
            preserveLegalFiles: shouldPreserveExtensionLegalFiles(ext.name),
          });
        }
      }
    } catch {
      /* ignore */
    }
  }

  if (verifyBundled) verifyBundled();
  logSummary(stats);
}

if (require.main === module) {
  main();
}

module.exports = {
  loadExtensionPrunePolicy,
  isLegalMetadataFile,
  isLegalMetadataPath,
  pruneExtensionDependencies,
  pruneRuntimeExtensions,
  shouldPreserveExtensionLegalFiles,
};
