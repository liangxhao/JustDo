import type { PanelApp } from '../protocol.js';

export { OpenedFileMethod } from '../../../plugins/sdk/app-plugin-sdk/mcp-app.js';

const extension = /^\.[a-z\d][a-z\d_-]{0,31}$/;

export function fileAppExtension(path: string) {
  const name = path.split('/').at(-1);
  if (!name || name.startsWith('.')) return;
  const index = name.lastIndexOf('.');
  const value = index >= 0 ? name.slice(index).toLowerCase() : '';
  if (extension.test(value)) return value;
}

export function fileAppExtensions(metadata: unknown): string[] {
  if (!metadata || typeof metadata !== 'object') return [];
  const { entrypoints } = metadata as { entrypoints?: unknown };
  if (!Array.isArray(entrypoints) || entrypoints.length > 64) return [];
  const result = new Set<string>();
  for (const entry of entrypoints) {
    if (entry?.type !== 'file' || !Array.isArray(entry.extensions) || entry.extensions.length > 64) continue;
    for (const item of entry.extensions) {
      if (typeof item !== 'string') continue;
      const value = item.toLowerCase();
      if (extension.test(value)) result.add(value);
      if (result.size === 64) return [...result];
    }
  }
  return [...result];
}

export function hasGlobalAppEntry(metadata: unknown) {
  if (!metadata || typeof metadata !== 'object') return false;
  const { entrypoints } = metadata as { entrypoints?: unknown };
  return Array.isArray(entrypoints) && entrypoints.length <= 64 && entrypoints.some(entry => entry?.type === 'global');
}

export function matchingFileApps(apps: readonly PanelApp[] | undefined, path: string) {
  const value = fileAppExtension(path);
  if (!value || !apps) return [];
  return apps.flatMap(app => (app.fileTools ?? []).filter(tool => tool.extensions.includes(value))
    .map(tool => ({ appId: app.id, tool: tool.name, label: tool.label || app.name })));
}

export function defaultFileApp(apps: readonly PanelApp[] | undefined, path: string) {
  const candidates = matchingFileApps(apps, path);
  return candidates.length === 1 ? candidates[0] : undefined;
}
