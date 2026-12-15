import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { app, type BrowserWindow, dialog } from 'electron';

import type { DownloadLocation } from '../../../shared/browser/browser.js';
import { withJsonFile } from '../../storage/replace-file.js';

function isDirectory(path: string) {
  try { return statSync(path).isDirectory(); }
  catch { return false; }
}

export function browserDownloadLocation(win: BrowserWindow, browserDirectory: string, language: () => string) {
  const filename = resolve(browserDirectory, 'browser-download-location.json');
  const fallback = () => app.getPath('downloads');
  let configured: string | undefined;
  let askEveryTime = true;
  try {
    const { directory, askEveryTime: ask } = JSON.parse(readFileSync(filename, 'utf8'));
    if (typeof directory === 'string' && isAbsolute(directory) && !directory.includes('\0')) configured = directory;
    if (typeof ask === 'boolean') askEveryTime = ask;
  } catch { /* Missing or invalid settings use the system download folder. */ }

  function state(): DownloadLocation {
    const directory = configured ?? fallback();
    return { directory, custom: configured !== undefined, available: isDirectory(directory), askEveryTime };
  }

  return {
    defaultPath: (downloadName: string) => resolve(configured && isDirectory(configured) ? configured : fallback(), downloadName),
    askEveryTime: () => askEveryTime,
    change(action: unknown) {
      if (action === undefined) return state();
      const ask = typeof action === 'object' && action && !Array.isArray(action)
        ? (action as { askEveryTime?: unknown }).askEveryTime : undefined;
      if (action !== 'choose' && action !== 'reset' && typeof ask !== 'boolean')
        throw new Error('Invalid download location action');
      return withJsonFile(filename, async save => {
        let directory = action === 'reset' ? undefined : configured;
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
        const nextAsk = typeof ask === 'boolean' ? ask : askEveryTime;
        if (directory !== configured || nextAsk !== askEveryTime) {
          await save({ directory, askEveryTime: nextAsk });
          configured = directory;
          askEveryTime = nextAsk;
        }
        return state();
      });
    },
  };
}
