import { randomUUID } from 'node:crypto';
import { constants, lstatSync, mkdtempSync, realpathSync } from 'node:fs';
import { copyFile, link, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { shell, type DownloadItem, type Session, type WebContents } from 'electron';

import { claimBrowserFileDownload } from '../agent/browser-file-operations.js';
import { type BrowserDownload, webAddress } from '../../../shared/browser/browser.js';

interface DownloadLocation {
  defaultPath(filename: string): string;
  askEveryTime(): boolean;
}

interface StagedDownload { directory: string; folder: string; file: string }

function stageDownload(target: string, name: string): StagedDownload {
  const directory = realpathSync(dirname(target));
  const folder = mkdtempSync(resolve(directory, '.browser-download-'));
  return { directory, folder, file: resolve(folder, name) };
}

async function finalizeDownload(stage: StagedDownload, name: string) {
  const extension = extname(name);
  const prefix = basename(name, extension);
  for (let attempt = 0; attempt < 100; attempt++) {
    const candidate = attempt === 0 ? name : `${prefix} (${attempt})${extension}`;
    const path = resolve(stage.directory, candidate);
    try {
      try {
        // Only publish into an unoccupied path. Chromium writes to the private stage.
        await link(stage.file, path);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!['EACCES', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(code ?? '')) throw error;
        await copyFile(stage.file, path, constants.COPYFILE_EXCL);
      }
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('No unused download filename');
}

async function cleanStage(stage: StagedDownload) {
  await unlink(stage.file).catch(() => {});
  await unlink(stage.file + '.crdownload').catch(() => {});
  await rmdir(stage.folder).catch(() => {});
}

export function browserDownloads(network: Session, admitted: (page: WebContents, initialURL: string) => boolean,
  publish: () => void, location: DownloadLocation, testDirectory?: string) {
  type Entry = { view: BrowserDownload; item?: DownloadItem; path?: string };
  const items = new Map<string, Entry>();
  network.on('will-download', (event, item, page) => {
    if (claimBrowserFileDownload(event, item, page)) return;
    const urls = item.getURLChain();
    if (!urls.length || urls.some(url => !webAddress(url)) || !admitted(page, urls[0]) ||
        [...items.values()].filter(row => row.view.pending).length >= 3) {
      event.preventDefault();
      return;
    }
    const id = randomUUID();
    const name = basename(item.getFilename()).replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu, '_').slice(0, 230).replace(/[. ]+$/u, '');
    const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;
    const filename = !name ? 'download' : reserved.test(name) ? '_' + name : name;
    const defaultPath = location.defaultPath(filename);
    item.setSaveDialogOptions({ defaultPath, properties: ['showOverwriteConfirmation'] });
    let stage: StagedDownload | undefined;
    if (!location.askEveryTime()) {
      try {
        stage = stageDownload(testDirectory ? resolve(testDirectory, filename) : defaultPath, filename);
        item.setSavePath(stage.file);
      } catch {
        if (stage) void cleanStage(stage);
        stage = undefined;
      }
    }
    if (!stage && testDirectory) item.setSavePath(resolve(testDirectory, id + '-' + filename));
    const host = new URL(urls[0]).host;
    const saved: Entry = { item, view: { id, filename, host, updatedAt: Date.now(),
      status: 'progressing', received: 0, total: item.getTotalBytes(), pending: true } };
    function update(status: 'progressing' | 'interrupted') {
      saved.view = { ...saved.view, status: item.isPaused() ? 'paused' : status,
        received: item.getReceivedBytes(), total: item.getTotalBytes(), resumable: item.canResume(), updatedAt: Date.now() };
      publish();
    }
    items.set(id, saved);
    if (items.size > 20) {
      const previous = [...items].find(([, row]) => !row.view.pending);
      if (previous) items.delete(previous[0]);
    }
    item.on('updated', (_event, status) => update(status));
    item.once('done', (_event, outcome) => {
      const path = item.getSavePath();
      const received = item.getReceivedBytes();
      const total = item.getTotalBytes();
      saved.item = undefined;
      async function finish() {
        let status = outcome;
        if (stage) {
          try {
            if (status === 'completed') saved.path = await finalizeDownload(stage, filename);
          } catch {
            status = 'interrupted';
            // Keep the completed content accessible if its final destination became unavailable.
            saved.path = path;
          }
          if (saved.path !== path) await cleanStage(stage);
        } else if (status === 'completed') saved.path = path;
        saved.view = { ...saved.view, status, received, total, pending: false, resumable: false, updatedAt: Date.now(),
          ...(stage && saved.path ? { filename: basename(saved.path) } : {}),
          ...(saved.path ? { fileAvailable: true } : {}) };
        publish();
      }
      void finish();
    });
    publish();
  });

  return {
    list: () => [...items.values()].reverse().map(row => row.view),
    clear() {
      for (const [id, entry] of items) if (!entry.view.pending) items.delete(id);
      publish();
    },
    async act(id: unknown, action: unknown) {
      const row = typeof id === 'string' ? items.get(id) : undefined;
      if (!row) return false;
      if (action === 'delete') {
        if (row.view.pending) return false;
        items.delete(row.view.id);
        publish();
        return true;
      }
      if ((action === 'reveal' || action === 'open') && row.path && !row.view.pending) {
        try {
          if (!lstatSync(row.path).isFile()) return false;
          if (action === 'open') return await shell.openPath(row.path) === '';
          shell.showItemInFolder(row.path);
          return true;
        } catch { return false; }
      }
      const { item } = row;
      if (!item) return false;
      if (action === 'cancel') item.cancel();
      else if (action === 'pause' && row.view.status === 'progressing') {
        item.pause();
        row.view = { ...row.view, status: 'paused', resumable: item.canResume() };
        publish();
      } else if (action === 'resume' && item.canResume()) {
        item.resume();
        row.view = { ...row.view, status: 'progressing', resumable: false };
        publish();
      }
      else return false;
      return true;
    },
  };
}
