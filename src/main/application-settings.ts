import { lstat, opendir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { shell } from 'electron';

import { version } from '../../package.json';
import { ApplicationChannel, type ApplicationInfo, type StorageSummary } from '../application-settings.js';

type Listen = (channel: string, handler: (value: unknown, extra: unknown) => unknown) => void;

async function directory(path: string) {
  return (await lstat(path)).isDirectory() && !relative(path, await realpath(path));
}

// File metadata only. The native session service owns all transcript access.
async function measure(root: string, current?: string): Promise<StorageSummary | null> {
  const profiles = join(root, 'profiles');
  const desktop = join(root, 'desktop');
  const sessions = current && join(current, 'sessions');
  const attachments = current && join(current, 'attachments');
  const summary: StorageSummary = { total: 0, profiles: 0, desktop: 0, partial: false, scannedAt: Date.now() };
  if (current) summary.sessions = summary.attachments = 0;
  const queue = [{ path: root, inProfiles: false, inDesktop: false, inSessions: false, inAttachments: false }];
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
            inProfiles: folder.inProfiles || path === profiles,
            inDesktop: folder.inDesktop || path === desktop,
            inSessions: folder.inSessions || path === sessions,
            inAttachments: folder.inAttachments || path === attachments,
          });
        } else if (item.isFile()) {
          try {
            const file = await lstat(path);
            if (!file.isFile()) continue;
            summary.total += file.size;
            if (folder.inProfiles) summary.profiles += file.size;
            if (folder.inDesktop) summary.desktop += file.size;
            if (folder.inSessions) summary.sessions = (summary.sessions ?? 0) + file.size;
            if (folder.inAttachments) summary.attachments = (summary.attachments ?? 0) + file.size;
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

export function connectApplication(listen: Listen, root: string, profile: () => string | undefined, testing = false) {
  const scans = new Map<string | undefined, Promise<StorageSummary | null>>();
  listen(ApplicationChannel.Info, (): ApplicationInfo => ({
    directory: root, version, electron: process.versions.electron,
    platform: process.platform + ' · ' + process.arch,
  }));
  listen(ApplicationChannel.Storage, async () => {
    const selected = profile();
    let scan = scans.get(selected);
    if (!scan) {
      scan = measure(root, selected).finally(() => { scans.delete(selected); });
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
