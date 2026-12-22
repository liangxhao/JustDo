'use strict';

const fs = require('node:fs');
const path = require('node:path');
const json5Module = require('json5');
const JSON5 = json5Module.default ?? json5Module;

/** @param {string} extensionDir */
const isRuntimeBundledSource = (extensionDir) => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(extensionDir, 'package.json'), 'utf8'));
    return pkg?.openclaw?.runtimeBundled === true;
  } catch {
    return false;
  }
};

/** @typedef {{ complete: boolean; ids: string[] }} OpenClawExtensionInventory */

/** @param {unknown} error */
const isMissingPathError = (error) =>
  Boolean(
    error &&
    typeof error === 'object' &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR'),
  );

/**
 * @param {string} extensionDir
 * @returns {OpenClawExtensionInventory}
 */
const inspectOpenClawExtensionCandidate = (extensionDir) => {
  try {
    const manifest = JSON5.parse(fs.readFileSync(path.join(extensionDir, 'openclaw.plugin.json'), 'utf8'));
    const id = manifest?.id;
    return typeof id === 'string' && id.trim()
      ? { complete: true, ids: [id.trim()] }
      : { complete: false, ids: [] };
  } catch {
    return { complete: false, ids: [] };
  }
};

/**
 * @param {string} extensionsDir
 * @param {{ excludeRuntimeBundledSources?: boolean; ignoredFileNames?: readonly string[] }} options
 * @returns {OpenClawExtensionInventory}
 */
const inspectOpenClawExtensionDirectory = (extensionsDir, options = {}) => {
  let entries;
  try {
    entries = fs.readdirSync(extensionsDir, { withFileTypes: true });
  } catch (error) {
    return { complete: isMissingPathError(error), ids: [] };
  }

  const ids = new Set();
  let complete = true;
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isFile() && options.ignoredFileNames?.includes(entry.name)) continue;
    const extensionDir = path.join(extensionsDir, entry.name);
    let isDirectory = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        isDirectory = fs.statSync(extensionDir).isDirectory();
      } catch {
        complete = false;
        continue;
      }
    }
    if (!isDirectory) {
      complete = false;
      continue;
    }
    if (options.excludeRuntimeBundledSources && isRuntimeBundledSource(extensionDir)) continue;
    const candidate = inspectOpenClawExtensionCandidate(extensionDir);
    candidate.ids.forEach(id => ids.add(id));
    if (!candidate.complete) complete = false;
  }
  return { complete, ids: [...ids].sort() };
};

/**
 * @param {string} pluginPath
 * @returns {OpenClawExtensionInventory}
 */
const inspectConfiguredPluginPath = (pluginPath) => {
  try {
    // Standalone files may export a plugin ID that is unavailable without execution.
    if (!fs.statSync(pluginPath).isDirectory()) return { complete: false, ids: [] };
  } catch (error) {
    return { complete: isMissingPathError(error), ids: [] };
  }
  const candidate = inspectOpenClawExtensionCandidate(pluginPath);
  if (candidate.complete || fs.existsSync(path.join(pluginPath, 'openclaw.plugin.json'))) return candidate;
  const children = inspectOpenClawExtensionDirectory(pluginPath);
  return children.ids.length ? children : candidate;
};

module.exports = {
  isMissingPathError,
  isRuntimeBundledSource,
  inspectConfiguredPluginPath,
  inspectOpenClawExtensionCandidate,
  inspectOpenClawExtensionDirectory,
};
