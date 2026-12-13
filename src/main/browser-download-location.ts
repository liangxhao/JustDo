import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { app, type BrowserWindow, dialog } from 'electron';

import type { DownloadLocation } from '../browser.js';
import { withJsonFile } from './replace-file.js';

function isDirectory(path: string) {
  try { return statSync(path).isDirectory(); }
  catch { return false; }
}

export function browserDownloadLocation(win: BrowserWindow, language: () => string) {
  const filename = resolve(app.getPath('userData'), 'browser-download-location.json');
  const fallback = () => app.getPath('downloads');
  let configured: string | undefined;
  try {
    const { directory } = JSON.parse(readFileSync(filename, 'utf8'));
    if (typeof directory === 'string' && isAbsolute(directory) && !directory.includes('\0')) configured = directory;
  } catch { /* Missing or invalid settings use the system download folder. */ }

  function state(): DownloadLocation {
    const directory = configured ?? fallback();
    return { directory, custom: configured !== undefined, available: isDirectory(directory) };
  }

  return {
    defaultPath: (downloadName: string) => resolve(configured && isDirectory(configured) ? configured : fallback(), downloadName),
    change(action: unknown) {
      if (action === undefined) return state();
      if (action !== 'choose' && action !== 'reset') throw new Error('Invalid download location action');
      return withJsonFile(filename, async save => {
        let directory: string | undefined;
        if (action === 'choose') {
          const picked = await dialog.showOpenDialog(win, {
            title: language() === 'zh' ? '选择下载文件夹' : 'Select a download folder',
            defaultPath: configured && isDirectory(configured) ? configured : fallback(),
            properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
          });
          if (picked.canceled) return state();
          const selected = picked.filePaths[0];
          if (!selected || !isAbsolute(selected)) throw new Error('Missing download folder');
          directory = realpathSync(selected);
          if (!isDirectory(directory)) throw new Error('Invalid download folder');
        }
        if (directory !== configured) {
          await save(directory ? { directory } : {});
          configured = directory;
        }
        return state();
      });
    },
  };
}
