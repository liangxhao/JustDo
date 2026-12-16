import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SaxesParser } from 'saxes';

import { startAssets, validateOpenedDiagram } from './editor-resource.mjs';
import { DRAWIO_FILE_MAX_BYTES } from './file-contracts.mjs';

type Entry = { offset: number; size: number; sha256: string };

async function editorAssetReader(directory: string) {
  const index: Record<string, Entry> = JSON.parse(await readFile(join(directory, 'integrity.json'), 'utf8'));
  const file = join(directory, 'public.pack');
  return async (name: string) => {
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
  };
}

export async function openEditorAssets(directory: string) {
  const read = await editorAssetReader(directory);
  return startAssets(async name => name.startsWith('editor/') ? read(name) : undefined);
}

export async function readDrawioApp(directory: string) {
  const read = await editorAssetReader(directory);
  const bytes = await read('app.html');
  if (!bytes?.length || bytes.length > 2 * 1024 * 1024) throw new Error('Offline Draw.io MCP App resource unavailable');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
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

export function validateDrawioExport(format: string, bytes: Buffer): void {
  if (!bytes.length || bytes.length > DRAWIO_FILE_MAX_BYTES ||
      (format !== 'drawio' && format !== 'svg' && format !== 'png'))
    throw new Error('Invalid diagram save request');
  if (format === 'drawio') {
    validateOpenedDiagram({ xml: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
  } else if (format === 'svg') validateSvg(bytes);
  else if (!bytes.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')) ||
      !bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex')))
    throw new Error('Invalid PNG export');
}
