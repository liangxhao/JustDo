import fs from 'fs';
import path from 'path';

import { t } from '../../core/i18n';

export const OPENCLAW_PLUGIN_MANIFEST = 'openclaw.plugin.json';
const SUPPORTED_ARCHIVE_EXTENSIONS = ['.zip', '.tar', '.tar.gz', '.tgz'];

export const isSupportedArchive = (filePath: string): boolean => {
  const lowerPath = filePath.toLowerCase();
  return SUPPORTED_ARCHIVE_EXTENSIONS.some(extension => lowerPath.endsWith(extension));
};

export const resolveExtractedPluginDirectory = (extractDir: string): string => {
  // OpenClaw uses package/ first. Unwrap only a single, unambiguous directory.
  const packed = path.join(extractDir, 'package');
  if (fs.statSync(packed, { throwIfNoEntry: false })?.isDirectory()) return packed;
  const entries = fs.readdirSync(extractDir, { withFileTypes: true });
  const [wrapper] = entries;
  return entries.length === 1 && wrapper.isDirectory() && !wrapper.name.startsWith('.')
    ? path.join(extractDir, wrapper.name)
    : extractDir;
};

export const readNativeExtensionEntries = (directory: string): string[] => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const entries: unknown = manifest?.openclaw?.extensions;
    return Array.isArray(entries) && entries.every(entry => typeof entry === 'string' && entry.trim())
      ? entries : [];
  } catch {
    return [];
  }
};

/** Shared format boundary for local imports and downloaded marketplace extensions. */
export const assertNativeExtensionDirectory = (pluginDirectory: string): void => {
  // Detect only the native manifest marker. OpenClaw owns schema and runtime entry
  // validation; malformed native manifests must keep their native error.
  if (fs.existsSync(path.join(pluginDirectory, OPENCLAW_PLUGIN_MANIFEST))) return;
  throw new Error(t('extensionNativeFormatRequired'));
};
