import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { shell, type DownloadItem, type Session, type WebContents } from 'electron';

import { type BrowserDownload, webAddress } from '../browser.js';

export function browserDownloads(network: Session, admitted: (page: WebContents, initialURL: string) => boolean,
  publish: () => void, defaultPath: (filename: string) => string, testDirectory?: string) {
  type Entry = { view: BrowserDownload; item?: DownloadItem; path?: string };
  const items = new Map<string, Entry>();
  network.on('will-download', (event, item, page) => {
    const urls = item.getURLChain();
    if (!urls.length || urls.some(url => !webAddress(url)) || !admitted(page, urls[0]) ||
        [...items.values()].filter(row => row.item).length >= 3) {
      event.preventDefault();
      return;
    }
    const id = randomUUID();
    const name = basename(item.getFilename()).replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu, '_').slice(0, 230);
    const filename = !name || name === '.' || name === '..' ? 'download' : name;
    item.setSaveDialogOptions({ defaultPath: defaultPath(filename), properties: ['showOverwriteConfirmation'] });
    if (testDirectory) item.setSavePath(resolve(testDirectory, id + '-' + filename));
    const saved: Entry = { item, view: { id, filename, status: 'progressing', received: 0, total: item.getTotalBytes(), pending: true } };
    function update(status: 'progressing' | 'interrupted') {
      saved.view = { ...saved.view, status: item.isPaused() ? 'paused' : status,
        received: item.getReceivedBytes(), total: item.getTotalBytes(), resumable: item.canResume() };
      publish();
    }
    items.set(id, saved);
    if (items.size > 20) {
      const previous = [...items].find(([, row]) => !row.item);
      if (previous) items.delete(previous[0]);
    }
    item.on('updated', (_event, status) => update(status));
    item.once('done', (_event, status) => {
      if (status === 'completed') saved.path = item.getSavePath();
      saved.view = { ...saved.view, status, received: item.getReceivedBytes(), total: item.getTotalBytes(),
        pending: false, resumable: false };
      saved.item = undefined;
      publish();
    });
    publish();
  });

  return {
    list: () => [...items.values()].reverse().map(row => row.view),
    act(id: unknown, action: unknown) {
      const row = typeof id === 'string' ? items.get(id) : undefined;
      if (!row) return false;
      if (action === 'reveal' && row.path) {
        try {
          if (!statSync(row.path).isFile()) return false;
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
