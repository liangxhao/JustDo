import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname, join } from 'node:path';

import { type BrowserWindow, dialog } from 'electron';

import { openEditorAssets, validateDrawioExport } from '../../../../plugins/extensions/drawio/editor-files.js';
import { DRAWIO_FILE_MAX_BYTES } from '../../../../plugins/extensions/drawio/file-contracts.mjs';
import type { readMcpExport } from '../../../node/plugins/mcp-ui-export.js';
import { openedFileAsset } from '../../ipc/app/file-app-asset.js';
import { writeDocument } from '../../storage/replace-file.js';

type Assets = Awaited<ReturnType<typeof openEditorAssets>>;
export const drawioAssetDirectory = join(__dirname, 'drawio');

export function createDrawioHost(win: BrowserWindow, profile: string, testing: boolean) {
  let assets: Promise<Assets> | undefined;
  let closed = false;
  return {
    async assetBase() {
      if (closed) throw new Error('Diagram editor closed');
      assets ??= openEditorAssets(drawioAssetDirectory).catch(error => { assets = undefined; throw error; });
      return (await assets).base;
    },
    async open(dirty: boolean, language: string, current: () => boolean) {
      if (dirty && !testing) {
        const zh = language === 'zh';
        const { response } = await dialog.showMessageBox(win, {
          type: 'warning', message: zh ? '打开其他文件会丢弃当前画布的未保存更改。' :
            'Opening a different file discards unsaved changes to the current drawing.',
          buttons: zh ? ['取消', '继续打开'] : ['Cancel', 'Continue'], defaultId: 0, cancelId: 0,
        });
        if (response !== 1 || !current()) return null;
      }
      const path = testing ? join(profile, 'diagram.drawio') : (await dialog.showOpenDialog(win, {
        properties: ['openFile'], filters: [{ name: 'draw.io', extensions: ['drawio'] }],
      })).filePaths[0];
      if (!path || closed || !current()) return null;
      if (extname(path).toLowerCase() !== '.drawio') throw new Error('Expected a .drawio file');
      const descriptor = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await descriptor.stat({ bigint: true });
        if (!info.isFile() || info.nlink !== 1n || info.size > DRAWIO_FILE_MAX_BYTES || info.size === 0n)
          throw new Error('Invalid draw.io source');
        return closed || !current() ? null : openedFileAsset({ file: path, info, current: () => !closed }, current);
      } finally {
        await descriptor.close();
      }
    },
    async save(file: NonNullable<ReturnType<typeof readMcpExport>>, current: () => boolean) {
      const { name, extension, bytes } = file;
      const writable = () => !closed && !win.isDestroyed() && current();
      if (!writable()) return { isError: true };
      validateDrawioExport(extension, bytes);
      const path = testing ? join(profile, 'diagram.' + extension) : (await dialog.showSaveDialog(win, {
        defaultPath: name, filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      })).filePath;
      if (!path) return { isError: true, _meta: { canceled: true } };
      if (!writable() || extname(path).toLowerCase() !== '.' + extension) return { isError: true };
      await writeDocument(path, bytes, writable);
      return {};
    },
    close() {
      if (closed) return;
      closed = true;
      void assets?.then(({ http }) => { http.close(); http.closeAllConnections(); }, () => {});
    },
  };
}
