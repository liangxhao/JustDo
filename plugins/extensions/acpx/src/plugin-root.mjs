import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function isAcpxPluginRoot(dir) {
  return (
    fs.existsSync(path.join(dir, 'openclaw.plugin.json')) &&
    fs.existsSync(path.join(dir, 'package.json'))
  );
}

function resolveNearestAcpxPluginRoot(moduleUrl) {
  let cursor = path.dirname(fileURLToPath(moduleUrl));
  for (let i = 0; i < 3; i += 1) {
    // Bundled entries live at the plugin root while source files still live under src/.
    if (isAcpxPluginRoot(cursor)) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(moduleUrl)), '..');
}

function resolveWorkspaceAcpxPluginRoot(currentRoot) {
  if (
    path.basename(currentRoot) !== 'acpx' ||
    path.basename(path.dirname(currentRoot)) !== 'extensions' ||
    path.basename(path.dirname(path.dirname(currentRoot))) !== 'dist'
  ) {
    return null;
  }
  const workspaceRoot = path.resolve(currentRoot, '..', '..', '..', 'extensions', 'acpx');
  return isAcpxPluginRoot(workspaceRoot) ? workspaceRoot : null;
}

function resolveRepoAcpxPluginRoot(currentRoot) {
  const workspaceRoot = path.join(currentRoot, 'extensions', 'acpx');
  return isAcpxPluginRoot(workspaceRoot) ? workspaceRoot : null;
}

function resolveAcpxPluginRootFromOpenClawLayout(moduleUrl) {
  let cursor = path.dirname(fileURLToPath(moduleUrl));
  for (let i = 0; i < 5; i += 1) {
    const candidates = [
      path.join(cursor, 'extensions', 'acpx'),
      path.join(cursor, 'dist', 'extensions', 'acpx'),
      path.join(cursor, 'dist-runtime', 'extensions', 'acpx'),
    ];
    for (const candidate of candidates) {
      if (isAcpxPluginRoot(candidate)) {
        return candidate;
      }
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return null;
}
/** Resolve the ACPX plugin root across source, dist, and dist-runtime layouts. */
export function resolveAcpxPluginRoot(moduleUrl = import.meta.url) {
  const resolvedRoot = resolveNearestAcpxPluginRoot(moduleUrl);
  // In a live repo checkout, dist/ can be rebuilt out from under the running gateway.
  // Prefer the stable source plugin root when a built extension is running beside it.
  return (
    resolveWorkspaceAcpxPluginRoot(resolvedRoot) ??
    resolveRepoAcpxPluginRoot(resolvedRoot) ??
    // Shared dist/dist-runtime chunks can load this module outside the plugin tree.
    // Scan common OpenClaw layouts before falling back to the nearest path guess.
    resolveAcpxPluginRootFromOpenClawLayout(moduleUrl) ??
    resolvedRoot
  );
}
