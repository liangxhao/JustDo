import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';

import { type BrowserWindow, dialog } from 'electron';

import { MAX_ATTACHMENTS, type Upload } from '../protocol.js';

const images = new Map<string, Upload['mediaType']>([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp'],
]);
const documents = ['txt', 'md', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'log', 'xml',
  'html', 'css', 'js', 'jsx', 'ts', 'tsx', 'py', 'rs', 'java', 'go', 'c', 'cpp', 'h', 'sql'];

async function load(path: string): Promise<Upload> {
  const name = basename(path);
  const extension = extname(name).slice(1).toLowerCase();
  const mediaType = images.get(extension);
  if ((!mediaType && !documents.includes(extension)) || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name))
    throw new Error('Unsupported attachment');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > (mediaType ? 4 * 1024 * 1024 : 64 * 1024))
      throw new Error('Invalid file size');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) throw new Error('File changed');
      offset += bytesRead;
    }
    if (mediaType) {
      if (!(mediaType === 'image/png' ? bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' :
          mediaType === 'image/jpeg' ? bytes.toString('hex', 0, 3) === 'ffd8ff' :
            bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'))
        throw new Error('Invalid image');
      return { name, mediaType, data: bytes.toString('base64') };
    }
    if (bytes.includes(0)) throw new Error('Not text');
    return { name, mediaType: 'text/plain', data: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } finally {
    await file.close();
  }
}

// Only dialog-selected bytes are eligible for submission. A token is scoped
// to both the originating model/workspace partition and the native session.
export class Attachments {
  private readonly pending = new Map<string, { owner: string; file: Upload }>();
  private picking = false;

  async pick(win: BrowserWindow, owner: string, testDirectory?: string) {
    if (this.picking) throw new Error('Already selecting');
    this.picking = true;
    try {
      const paths = testDirectory ? (await readdir(testDirectory)).map(name => resolve(testDirectory, name)) :
        (await dialog.showOpenDialog(win, {
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: 'UTF-8 / PNG / JPEG / WebP', extensions: [...documents, ...images.keys()] }],
        })).filePaths;
      const selected = [...this.pending.values()];
      if (selected.filter(item => item.owner === owner).length + paths.length > MAX_ATTACHMENTS)
        throw new Error('Too many files');
      const files = await Promise.all(paths.map(load));
      const held = selected.reduce((size, item) => size + item.file.data.length, 0);
      if (held + files.reduce((size, file) => size + file.data.length, 0) > 64 * 1024 * 1024)
        throw new Error('Too many draft attachments');
      return files.map(file => {
        const token = randomUUID();
        this.pending.set(token, { owner, file });
        return { token, ...file };
      });
    } catch {
      throw new Error('Could not attach files');
    } finally {
      this.picking = false;
    }
  }

  resolve(owner: string, tokens: unknown): Upload[] | undefined {
    if (!Array.isArray(tokens) || tokens.length > MAX_ATTACHMENTS || new Set(tokens).size !== tokens.length)
      return;
    const files: Upload[] = [];
    for (const token of tokens) {
      const item = this.pending.get(token);
      if (!item || item.owner !== owner) return;
      files.push(item.file);
    }
    return files;
  }

  discard(token: string) {
    this.pending.delete(token);
  }

  clear() {
    this.pending.clear();
  }
}
