import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SaxesParser } from 'saxes';

import type { SaveInput } from './contracts.js';
import { startAssets, validateDiagram } from './editor-resource.mjs';
import { DRAWIO_FILE_MAX_BYTES } from './file-contracts.mjs';

type Entry = { offset: number; size: number; sha256: string };

export async function openEditorAssets(directory: string) {
  const index: Record<string, Entry> = JSON.parse(await readFile(join(directory, 'integrity.json'), 'utf8'));
  const file = join(directory, 'public.pack');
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

export function decodeDiagramExport(input: unknown) {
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
