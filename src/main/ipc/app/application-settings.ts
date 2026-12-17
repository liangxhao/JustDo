import { lstat, opendir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { shell } from 'electron';

import { PRODUCT_VERSION } from '../../../shared/productMetadata.js';
import { ApplicationChannel, type ApplicationInfo, type StorageSummary } from '../../../shared/app/application-settings.js';
import type { DataPaths } from '../../storage/data-paths.js';

type Listen = (channel: string, handler: (value: unknown, extra: unknown) => unknown) => void;

async function directory(path: string) {
  return (await lstat(path)).isDirectory() && !relative(path, await realpath(path));
}

// File metadata only. The native session service owns all transcript access.
async function measure(paths: DataPaths, current?: string): Promise<StorageSummary | null> {
  const { root, harness, desktop, browser } = paths;
  type Category = 'harness' | 'desktop' | 'browser';
  const categories = new Map<string, Category>([[harness, 'harness'], [desktop, 'desktop'], [browser, 'browser']]);
  const sessions = current && join(current, 'sessions');
  const attachments = current && join(current, 'attachments');
  const summary: StorageSummary = { total: 0, harness: 0, desktop: 0, browser: 0, partial: false, scannedAt: Date.now() };
  if (current) summary.sessions = summary.attachments = 0;
  const queue: { path: string; category?: Category; sessionData?: 'sessions' | 'attachments' }[] = [{ path: root }];
  const deadline = Date.now() + 2500;
  let visited = 0;
  for (const folder of queue) {
    if (Date.now() >= deadline) return { ...summary, partial: true };
    try {
      if (!await directory(folder.path)) throw new Error('Directory unavailable');
      for await (const item of await opendir(folder.path)) {
        if (++visited > 15000 || Date.now() >= deadline) return { ...summary, partial: true };
        const path = join(folder.path, item.name);
        if (item.isDirectory()) {
          queue.push({
            path,
            category: folder.category ?? categories.get(path),
            sessionData: folder.sessionData ?? (path === sessions ? 'sessions' : path === attachments ? 'attachments' : undefined),
          });
        } else if (item.isFile()) {
          try {
            const file = await lstat(path);
            if (!file.isFile()) continue;
            summary.total += file.size;
            if (folder.category) summary[folder.category] += file.size;
            if (folder.sessionData) summary[folder.sessionData] = (summary[folder.sessionData] ?? 0) + file.size;
          } catch { summary.partial = true; }
        }
      }
    } catch {
      if (folder.path === root) return null;
      summary.partial = true;
    }
  }
  return summary;
}

export function connectApplication(listen: Listen, paths: DataPaths, profile: () => string | undefined, testing = false) {
  const { root } = paths;
  const scans = new Map<string | undefined, Promise<StorageSummary | null>>();
  listen(ApplicationChannel.Info, (): ApplicationInfo => ({
    directory: root, version: PRODUCT_VERSION, electron: process.versions.electron,
    platform: process.platform + ' · ' + process.arch,
  }));
  listen(ApplicationChannel.Storage, async () => {
    const selected = profile();
    let scan = scans.get(selected);
    if (!scan) {
      scan = measure(paths, selected).finally(() => { scans.delete(selected); });
      scans.set(selected, scan);
    }
    const result = await scan;
    return profile() === selected ? result : null;
  });
  listen(ApplicationChannel.OpenDirectory, async () => {
    try {
      return await directory(root) && (testing || await shell.openPath(root) === '');
    } catch { return false; }
  });
}
