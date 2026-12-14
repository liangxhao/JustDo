import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import { type BrowserWindow, dialog } from 'electron';
import { SaxesParser } from 'saxes';

import { startAssets, validateDiagram } from '../../plugins/extensions/drawio/editor-resource.mjs';
import { DRAWIO_FILE_MAX_BYTES, DRAWIO_XML_MAX_BYTES } from '../../plugins/extensions/drawio/file-contracts.mjs';
import type { Diagram, DrawioBridge, SaveInput } from './contracts.js';
import { writeDocument } from '../main/replace-file.js';

type Assets = Awaited<ReturnType<typeof startAssets>>;
type Entry = { offset: number; size: number; sha256: string };

export const drawioAssetDirectory = join(__dirname, 'drawio');

async function startEditor(): Promise<Assets> {
  const index: Record<string, Entry> = JSON.parse(await readFile(join(drawioAssetDirectory, 'integrity.json'), 'utf8'));
  const file = join(drawioAssetDirectory, 'public.pack');
  return startAssets(async name => {
    if (!Object.hasOwn(index, name)) return;
    const { offset, size, sha256 } = index[name];
    if (!Number.isSafeInteger(offset) || offset < 8 || !Number.isSafeInteger(size) ||
      size < 0 || size > 32 * 1024 * 1024) return;
    const handle = await open(file, 'r');
    try {
      const data = Buffer.alloc(size);
      const { bytesRead } = await handle.read(data, 0, size, offset);
      if (bytesRead !== size || createHash('sha256').update(data).digest('hex') !== sha256) return;
      return data;
    } finally {
      await handle.close();
    }
  });
}

// The iframe has no file capabilities. Only an explicit save dialog chooses
// the destination, and a diagram title is never accepted as a path.
function suggestedName(title: string): string {
  const name = title.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .replace(/\.drawio$/i, '').slice(0, 100).trim().replace(/[. ]+$/g, '');
  return name && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) ? name : 'Diagram';
}

function validateSvg(bytes: Buffer) {
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const parser = new SaxesParser();
  let first = true;
  const invalid = () => { throw new Error('Invalid SVG export'); };
  parser.on('processinginstruction', invalid);
  parser.on('doctype', text => { if (text.includes('[')) invalid(); });
  parser.on('opentag', tag => {
    if (first && tag.name !== 'svg') invalid();
    first = false;
    if (/(?:^|:)(?:script|iframe|embed|object|set|animate\w*|audio|video|link|meta|form)$/i.test(tag.name)) invalid();
    for (const [key, value] of Object.entries(tag.attributes)) {
      if (/^on/i.test(key)) invalid();
      if (/(?:^|:)(?:href|src)$/i.test(key) &&
          !/^(?:#|data:image\/(?:png|jpeg|gif|webp);base64,)/i.test(value) &&
          !(tag.name === 'a' && /^https?:\/\//i.test(value))) invalid();
    }
  });
  parser.write(xml).close();
}

function decode(input: unknown) {
  const { format, data, title } = (input ?? {}) as Partial<SaveInput>;
  if ((format !== 'drawio' && format !== 'svg' && format !== 'png') ||
      typeof title !== 'string' || typeof data !== 'string' || data.length > DRAWIO_FILE_MAX_BYTES * 2)
    throw new Error('Invalid diagram save request');
  let bytes: Buffer;
  if (format === 'drawio') {
    bytes = Buffer.from(validateDiagram({ xml: data }).xml);
  } else {
    const prefix = format === 'png' ? 'data:image/png;base64,' : 'data:image/svg+xml;base64,';
    if (!data.startsWith(prefix)) throw new Error('Invalid diagram export');
    const payload = data.slice(prefix.length);
    bytes = Buffer.from(payload, 'base64');
    if (bytes.length > DRAWIO_FILE_MAX_BYTES || bytes.toString('base64') !== payload)
      throw new Error('Invalid diagram export length');
    if (format === 'svg') validateSvg(bytes);
    else if (!bytes.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')) ||
        !bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex')))
      throw new Error('Invalid PNG export');
  }
  return { format, bytes, name: suggestedName(title) + '.' + format };
}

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
      assets ??= startEditor().catch(error => { assets = undefined; throw error; });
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
      const { bytes, name, format } = decode(input);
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
