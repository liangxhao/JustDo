'use strict';

const fs = require('fs');
const path = require('path');
const OPENCLAW_CLI_ROOT_FILES = require('../../src/shared/openclaw/cliRuntimeFiles.json');

function verifyPublicCliRootFiles(runtimeRoot) {
  const missing = OPENCLAW_CLI_ROOT_FILES.filter(
    name => !fs.statSync(path.join(runtimeRoot, name), { throwIfNoEntry: false })?.isFile(),
  );
  if (missing.length) throw new Error('OpenClaw public CLI bootstrap is incomplete: ' + missing.join(', '));
}

function verifyPublicCliArchiveEntries(entries) {
  const missing = OPENCLAW_CLI_ROOT_FILES.filter(name => !entries.has('/' + name));
  if (missing.length) throw new Error('OpenClaw public CLI archive is incomplete: ' + missing.join(', '));
}

const SQLITE_CATALOG_ROLES = ['agent', 'client', 'daemon', 'memory', 'state'];
const SQLITE_CATALOG_URL = /new URL\((["'`])((?:\.\.?\/)*assets\/sqlite-schema\/sqlite-(?:agent|client|daemon|memory|state)-catalogs\.json)\1\s*,\s*import\.meta\.url\)/g;

const NATIVE_ASSET_URL = /new URL\((["'`])((?:\.\/|\.\.\/dist\/)?(?:windows-security-helper\.exe|owner-dacl-batch-worker\.js|archive-parser\.wasm|watch-io-worker\.js|tree-sitter-bash\.wasm))\1\s*,\s*import\.meta\.url\)/g;
const PUBLISHED_CONFIG_READER_CHUNK = /new URL\(["']\.\/(io\.runtime-[\w-]+\.mjs)["'],\s*new URL\(["']\.\/dist\/io\.runtime\.js["'],\s*import\.meta\.url\)\.href\)/g;
const EXPORT_HTML_TEMPLATE_DIRECTORY = /\bEXPORT_HTML_DIR\s*=\s*[\w$]+\.join\([\w$]+\.dirname\(fileURLToPath\d*\(import\.meta\.url\)\),\s*["']export-html["']\)/g;
const BUILT_ARTIFACT_LOCATION = /\bCURRENT_MODULE_PATH\d*\s*=\s*fileURLToPath\d*\(import\.meta\.url\)\s*[;,]\s*(?:const\s+)?RUNNING_FROM_BUILT_ARTIFACT\d*\s*=/g;

const RUNTIME_COMPANION_CHECKS = [
  { marker: 'build-info.json', path: 'build-info.json' },
  {
    marker: 'legacy-config-binding-repair.runtime',
    path: 'dist/legacy-config-binding-repair.runtime.js',
  },
  {
    marker: 'node-host-launcher.mjs',
    path: 'node-host-launcher.mjs',
  },
  {
    marker: 'subagent-registry.runtime',
    path: 'dist/subagent-registry.runtime.js',
  },
  {
    marker: 'model-provider-auth.worker.js',
    path: 'dist/agents/model-provider-auth.worker.js',
  },
  {
    marker: 'compaction-planning.worker.js',
    path: 'dist/agents/compaction-planning.worker.js',
  },
  {
    marker: 'code-mode-node.worker.js',
    path: 'dist/agents/code-mode-node.worker.js',
  },
  {
    marker: 'audit-event-writer.worker.js',
    path: 'dist/audit/audit-event-writer.worker.js',
  },
  {
    marker: 'openclaw-database-verify.worker.js',
    path: 'dist/state/openclaw-database-verify.worker.js',
  },
  {
    marker: 'sqlite-readonly-location.worker.js',
    path: 'dist/infra/sqlite-readonly-location.worker.js',
  },
  {
    marker: 'session-accessor.sqlite-archive.worker.js',
    path: 'dist/config/sessions/session-accessor.sqlite-archive.worker.js',
  },
  {
    marker: 'session-transcript-reconcile.worker.js',
    path: 'dist/config/sessions/session-transcript-reconcile.worker.js',
  },
  {
    marker: 'tailscale-route-owner.worker.js',
    path: 'dist/infra/tailscale-route-owner.worker.js',
  },
  {
    marker: 'service-child-relay.js',
    path: 'dist/process/supervisor/service-child-relay.js',
  },
  {
    marker: 'service-child-group-anchor.js',
    path: 'dist/process/supervisor/service-child-group-anchor.js',
  },
  {
    marker: 'service-child-windows-job-anchor.js',
    path: 'dist/process/supervisor/service-child-windows-job-anchor.js',
  },
  {
    marker: 'managed-windows-job-launcher',
    path: 'dist/tooling/managed-windows-job-launcher.js',
  },
  {
    marker: 'web-tree-sitter.wasm',
    path: 'web-tree-sitter.wasm',
  },
  { marker: './dist/io.runtime.js', path: 'dist/io.runtime.js' },
  { marker: 'tree-sitter-bash.wasm', path: 'dist/tree-sitter-bash.wasm' },
  ...['template.html', 'template.css', 'template.js', 'vendor/marked.min.js', 'vendor/highlight.min.js']
    .map(name => ({ marker: 'export-html', path: `dist/export-html/${name}` })),
  ...['windows-security-helper.exe', 'owner-dacl-batch-worker.js', 'archive-parser.wasm', 'watch-io-worker.js']
    .map(name => ({ marker: name, path: `node_modules/@openclaw/fs-safe/dist/${name}` })),
  ...SQLITE_CATALOG_ROLES.map(role => ({
    marker: `sqlite-${role}-catalogs.json`,
    path: `dist/assets/sqlite-schema/sqlite-${role}-catalogs.json`,
  })),
];

const RUNTIME_BUNDLED_ASSET_COPIES = [
  {
    // 10.4 removed the startup identity helper; native commit readers still
    // resolve build-info beside their executing module.
    marker: 'build-info.json',
    source: 'dist/build-info.json',
    target: 'build-info.json',
  },
  {
    marker: 'web-tree-sitter.wasm',
    source: 'node_modules/web-tree-sitter/web-tree-sitter.wasm',
    target: 'web-tree-sitter.wasm',
  },
];

const RUNTIME_RELATIVE_COMPANIONS = [
  'legacy-config-binding-repair.runtime',
  'facade-activation-check.runtime',
  'plugin-metadata-readers.runtime',
  'telegram-ingress-worker.runtime',
];
const RELATIVE_COMPANION_URL =
  /new URL\(([^\n;]*["'\x60]\.\/(?:legacy-config-binding-repair|facade-activation-check|plugin-metadata-readers|telegram-ingress-worker)\.runtime\.js["'\x60]),\s*import\.meta\.url\)/g;
const RUNTIME_PROCESS_ENTRYPOINTS_URL =
  /\bruntimeProcessEntrypoints\d*\s*=\s*createRuntimeProcessEntrypoints\d*\(\s*import\.meta\.url\s*\)/;
const NODE_HOST_LAUNCHER_URL =
  /new URL\((["'\x60])\.\.\/node-host-launcher\.mjs\1,\s*import\.meta\.url\)/g;
const HIGHLIGHT_RUNTIME_URL =
  /new URL\((["'\x60])(?:\.\/)?(highlight-runtime-[\w-]+\.mjs)\1,\s*import\.meta\.url\)/g;
const WINDOWS_JOB_ENTRYPOINT_URL =
  /\bfunction\s+resolveManagedWindowsJobEntrypointUrl\d*\(\)\s*\{\s*const\s+[\w$]+\s*=\s*new URL\(import\.meta\.url\)/g;
const STALE_RUNTIME_WORKER_URL_PATTERNS = [
  /currentModuleUrl:\s*import\.meta\.url/,
  /new Worker\(new URL\(import\.meta\.url\)/,
  /importRuntimeModule\(import\.meta\.url,/,
  new RegExp(RELATIVE_COMPANION_URL.source),
  new RegExp(SQLITE_CATALOG_URL.source),
  new RegExp(NATIVE_ASSET_URL.source),
  new RegExp(EXPORT_HTML_TEMPLATE_DIRECTORY.source),
  new RegExp(BUILT_ARTIFACT_LOCATION.source),
  /new URL\(["']\.\/io\.runtime-[\w-]+\.mjs["'],\s*import\.meta\.url\)/,
  new RegExp(NODE_HOST_LAUNCHER_URL.source),
  new RegExp(HIGHLIGHT_RUNTIME_URL.source),
  /resolveRuntimeWorkerUrl\(\s*\{\s*currentModuleUrl:\s*import\.meta\.url,/,
  /resolveDatabaseVerifyWorkerUrl\(\s*currentModuleUrl\s*=\s*import\.meta\.url\s*\)/,
  /(?:const\s+)?currentModuleUrl\s*=\s*import\.meta\.url;\s*(?:const\s+)?runtimeProcessEntrypoints\s*=/,
  RUNTIME_PROCESS_ENTRYPOINTS_URL,
  new RegExp(WINDOWS_JOB_ENTRYPOINT_URL.source),
];

function rewriteRuntimeWorkerImportMetaUrls(source, replacement) {
  return source
    .replace(WINDOWS_JOB_ENTRYPOINT_URL, match => match.replace('import.meta.url', replacement))
    .replace(RELATIVE_COMPANION_URL, (_match, args) => `new URL(${args}, ${replacement})`)
    .replace(SQLITE_CATALOG_URL, match => match.replace('import.meta.url', replacement))
    .replace(NATIVE_ASSET_URL, match => match.replace('import.meta.url', replacement))
    .replace(EXPORT_HTML_TEMPLATE_DIRECTORY, match => match.replace('import.meta.url', replacement))
    .replace(BUILT_ARTIFACT_LOCATION, match => match.replace('import.meta.url', replacement))
    .replace(/currentModuleUrl:\s*import\.meta\.url/g, `currentModuleUrl: ${replacement}`)
    .replace(/new Worker\(new URL\(import\.meta\.url\)/g, `new Worker(new URL(${replacement})`)
    .replace(/importRuntimeModule\(import\.meta\.url,/g, `importRuntimeModule(${replacement},`)
    .replace(NODE_HOST_LAUNCHER_URL, match => match.replace('import.meta.url', replacement))
    .replace(HIGHLIGHT_RUNTIME_URL, match => match.replace('import.meta.url', replacement))
    .replace(/const currentModuleUrl\s*=\s*import\.meta\.url\s*;/g, match =>
      match.replace('import.meta.url', replacement),
    )
    .replace(RUNTIME_PROCESS_ENTRYPOINTS_URL, match => match.replace('import.meta.url', replacement))
    .replace(/resolveRuntimeWorkerUrl\(\s*\{\s*currentModuleUrl:\s*import\.meta\.url,/g, match =>
      match.replace('import.meta.url', replacement),
    )
    .replace(
      /resolveDatabaseVerifyWorkerUrl\(\s*currentModuleUrl\s*=\s*import\.meta\.url\s*\)/g,
      match => match.replace('import.meta.url', replacement),
    );
}

function hasStaleRuntimeWorkerImportMetaUrl(bundle) {
  return STALE_RUNTIME_WORKER_URL_PATTERNS.some(pattern => pattern.test(bundle));
}

function getRuntimeCompanionPathsReferencedByBundle(bundle) {
  const paths = RUNTIME_COMPANION_CHECKS.filter(({ marker }) => bundle.includes(marker)).map(
    ({ path: relativePath }) => relativePath,
  );
  for (const match of bundle.matchAll(PUBLISHED_CONFIG_READER_CHUNK)) {
    paths.push(`dist/${match[1]}`);
  }
  for (const match of bundle.matchAll(/new URL\((["'\x60])(?:\.\/)?(highlight-runtime-[\w-]+\.mjs)\1,/g)) {
    paths.push(`dist/${match[2]}`);
  }
  for (const [, , source, , built = source, , extension = ".js"] of bundle.matchAll(
    /(?:runtimeProcessEntrypoint|loaderFreeEntrypoint)\d*\(\s*(["'\x60])([a-zA-Z0-9_./-]+)\1(?:,\s*(["'\x60])([a-zA-Z0-9_./-]+)\3(?:,\s*(["'\x60])(\.(?:mjs|js))\5)?)?\s*\)/g,
  )) {
    paths.push(`dist/${built}${extension}`);
  }
  for (const companion of RUNTIME_RELATIVE_COMPANIONS) {
    if (bundle.includes(companion + '.js')) paths.push(`dist/${companion}.js`);
  }
  return [...new Set(paths)];
}

function verifyRuntimeCompanionFiles(runtimeRoot, bundle) {
  const missing = getRuntimeCompanionPathsReferencedByBundle(bundle).filter(
    relativePath =>
      !fs.statSync(path.join(runtimeRoot, relativePath), { throwIfNoEntry: false })?.isFile(),
  );
  if (missing.length > 0) {
    throw new Error(
      'Bundled gateway companion files referenced by the bundle are missing: ' + missing.join(', '),
    );
  }
}

function syncRuntimeBundledAssets(runtimeRoot, bundle) {
  const copied = [];

  for (const asset of RUNTIME_BUNDLED_ASSET_COPIES) {
    if (!bundle.includes(asset.marker)) continue;

    const sourcePath = path.join(runtimeRoot, asset.source);
    const targetPath = path.join(runtimeRoot, asset.target);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(
        `Bundled runtime asset source is missing: ${asset.source} (required by ${asset.marker})`,
      );
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.copyFileSync(sourcePath, targetPath);
    copied.push(asset.target);
  }

  return copied;
}

module.exports = {
  OPENCLAW_CLI_ROOT_FILES,
  getRuntimeCompanionPathsReferencedByBundle,
  hasStaleRuntimeWorkerImportMetaUrl,
  rewriteRuntimeWorkerImportMetaUrls,
  syncRuntimeBundledAssets,
  verifyRuntimeCompanionFiles,
  verifyPublicCliRootFiles,
  verifyPublicCliArchiveEntries,
};
