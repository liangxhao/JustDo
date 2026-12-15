import { open } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import { type BrowserWindow, dialog } from 'electron';

import type { Diagram, DrawioBridge } from '../../../../plugins/extensions/drawio/contracts.js';
import { decodeDiagramExport, openEditorAssets } from '../../../../plugins/extensions/drawio/editor-files.js';
import { validateDiagram } from '../../../../plugins/extensions/drawio/editor-resource.mjs';
import { DRAWIO_XML_MAX_BYTES } from '../../../../plugins/extensions/drawio/file-contracts.mjs';
import { writeDocument } from '../../storage/replace-file.js';

type Assets = Awaited<ReturnType<typeof openEditorAssets>>;

export const drawioAssetDirectory = join(__dirname, 'drawio');

export function createDrawioHost(win: BrowserWindow, profile: string, testing: boolean):
  Pick<DrawioBridge, 'url' | 'open'> & { save(input: unknown): Promise<boolean>; close(): void } {
  let assets: Promise<Assets> | undefined;
  let closed = false;
  let editorUrl: string | undefined;
  // Only this session's editor can occupy the child frame. Checking event.source
  // alone would not distinguish a navigation that kept the same WindowProxy.
  win.webContents.on('will-frame-navigate', event => {
    if (!event.isMainFrame && (!editorUrl || event.url.split(/[?#]/, 1)[0] !== editorUrl))
      event.preventDefault();
  });
  return {
    async url() {
      if (closed) throw new Error('Diagram editor closed');
      assets ??= openEditorAssets(drawioAssetDirectory).catch(error => { assets = undefined; throw error; });
      editorUrl = new URL('editor/index.html', (await assets).base).href;
      return editorUrl;
    },
    async open(): Promise<Diagram | null> {
      const path = testing ? join(profile, 'diagram.drawio') : (await dialog.showOpenDialog(win, {
        properties: ['openFile'], filters: [{ name: 'draw.io', extensions: ['drawio'] }],
      })).filePaths[0];
      if (!path || closed) return null;
      if (extname(path).toLowerCase() !== '.drawio') throw new Error('Expected a .drawio file');
      const file = await open(path, 'r');
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > DRAWIO_XML_MAX_BYTES) throw new Error('Invalid draw.io source');
        return validateDiagram({ title: basename(path), xml: await file.readFile('utf8') });
      } finally {
        await file.close();
      }
    },
    async save(input: unknown) {
      if (closed) return false;
      const { bytes, name, format } = decodeDiagramExport(input);
      // The editor proposes a name. The dialog selects the destination.
      const path = testing ? join(profile, 'diagram.' + format) : (await dialog.showSaveDialog(win, {
        defaultPath: name, filters: [{ name: format, extensions: [format] }],
      })).filePath;
      if (!path || closed) return false;
      if (extname(path).toLowerCase() !== '.' + format) throw new Error('Mismatched export format');
      await writeDocument(path, bytes, () => !closed && !win.isDestroyed());
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      void assets?.then(({ http }) => { http.close(); http.closeAllConnections(); }, () => {});
    },
  };
}
