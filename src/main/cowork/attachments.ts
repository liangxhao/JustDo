import { randomUUID } from 'node:crypto';
import { readdir, type FileHandle } from 'node:fs/promises';
import { extname, resolve } from 'node:path';

import { type BrowserWindow, dialog, shell } from 'electron';

import { identifyLocalFile, openLocalFile } from '../../node/attachments/local-file.js';
import {
  ATTACHMENT_CHUNK_BYTES, ATTACHMENT_IMAGE_BYTES, ATTACHMENT_TEXT_BYTES, LOCAL_FILE_ATTACHMENT,
  type AttachmentPreview, type InlineAttachment, type LocalFileUpload, type SelectedAttachment, type Upload,
} from '../../shared/protocol.js';
import { AttachmentCaptureStore } from './attachment-capture.js';

const images = new Map<string, InlineAttachment['mediaType']>([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp'],
]);
const documents = ['txt', 'md', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'log', 'xml',
  'html', 'css', 'js', 'jsx', 'ts', 'tsx', 'py', 'rs', 'java', 'go', 'c', 'cpp', 'h', 'sql'];

type CapturedFile = { path: string; claims: number; retained: boolean; detached: boolean };
type DraftAttachment = { file: Upload; capture?: CapturedFile };
const draftImageBudget = 64 * 1024 * 1024;

function format(name: string) {
  if (typeof name !== 'string' || !name || name.length > 255 || /[\\/:\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name))
    throw new Error('Invalid filename');
  const extension = extname(name).slice(1).toLowerCase();
  const mediaType = images.get(extension);
  if (!mediaType && !documents.includes(extension)) throw new Error('Unsupported attachment');
  return { mediaType, limit: mediaType ? ATTACHMENT_IMAGE_BYTES : ATTACHMENT_TEXT_BYTES };
}

function attachment(name: string, bytes: Buffer): InlineAttachment {
  const { mediaType, limit } = format(name);
  if (!bytes.length || bytes.length > limit) throw new Error('Invalid file size');
  if (mediaType) {
    if (!(mediaType === 'image/png' ? bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' :
        mediaType === 'image/jpeg' ? bytes.toString('hex', 0, 3) === 'ffd8ff' :
          bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'))
      throw new Error('Invalid image');
    return { name, mediaType, data: bytes.toString('base64') };
  }
  if (bytes.includes(0)) throw new Error('Not text');
  return { name, mediaType: 'text/plain', data: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
}

async function readInline(file: FileHandle, limit: number) {
  const { size } = await file.stat();
  if (!size || size > limit) return;
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
    if (!bytesRead) throw new Error('File changed');
    offset += bytesRead;
  }
  return bytes;
}

async function loadInline(reference: LocalFileUpload, allowText: boolean): Promise<Upload> {
  try {
    const { mediaType, limit } = format(reference.name);
    if (!mediaType && !allowText) return reference;
    const file = await openLocalFile(reference);
    try {
      const bytes = await readInline(file, limit);
      if (!bytes) return reference;
      const inline = attachment(reference.name, bytes);
      return inline.mediaType === 'text/plain' ? inline : { ...inline, fallback: reference };
    } finally {
      await file.close();
    }
  } catch { return reference; }
}

export async function previewLocalFile(reference: LocalFileUpload, current: () => boolean): Promise<AttachmentPreview> {
  const file = await openLocalFile(reference);
  try {
    let result: InlineAttachment | undefined;
    try {
      const { limit } = format(reference.name);
      const bytes = await readInline(file, limit);
      if (bytes) result = attachment(reference.name, bytes);
    } catch { /* An unsupported original can still be located in the system file manager. */ }
    if (!current()) throw new Error('Attachment session changed');
    if (result) return result;
    shell.showItemInFolder(reference.path);
    return { opened: true };
  } finally {
    await file.close();
  }
}

// A token binds admitted bytes to the original model and workspace partition
// and native session, including when the draft is queued for the next turn.
export class Attachments {
  private readonly pending = new Map<string, DraftAttachment & { owner: string }>();
  readonly captured: AttachmentCaptureStore;
  private inlineBytes = 0;
  private generation = 0;
  private picking = false;

  constructor(root: string) {
    this.captured = new AttachmentCaptureStore(root);
  }

  track(current: () => boolean) {
    const generation = this.generation;
    return () => generation === this.generation && current();
  }

  private async retain(owner: string, reference: LocalFileUpload, imageInput: boolean, current: () => boolean,
    capture?: CapturedFile): Promise<SelectedAttachment> {
    const candidate = imageInput && this.inlineBytes < draftImageBudget ? await loadInline(reference, !!capture) : reference;
    if (!current()) throw new Error('Attachment session changed');
    const file = candidate.mediaType !== LOCAL_FILE_ATTACHMENT && this.inlineBytes + candidate.data.length > draftImageBudget
      ? reference : candidate;
    const token = randomUUID();
    if (capture && file.mediaType === 'text/plain') {
      void this.captured.remove(capture.path);
      capture = undefined;
    }
    this.pending.set(token, { file, owner, capture });
    const { name } = file;
    if (file.mediaType === LOCAL_FILE_ATTACHMENT) return { name, mediaType: file.mediaType, path: file.path, token };
    this.inlineBytes += file.data.length;
    return { name, mediaType: file.mediaType, data: file.data, token };
  }

  async admit(owner: string, paths: unknown, imageInput: boolean, current: () => boolean) {
    if (!Array.isArray(paths) || !paths.every(path => typeof path === 'string')) throw new Error('Invalid attachments');
    const files: SelectedAttachment[] = [];
    try {
      for (const path of paths) {
        if (!current()) throw new Error('Attachment session changed');
        files.push(await this.retain(owner, await identifyLocalFile(path), imageInput, current));
      }
      return files;
    } catch (error) {
      await Promise.all(files.map(file => this.discard(file.token)));
      throw error;
    }
  }

  async admitBytes(owner: string, entries: readonly { name: string; bytes: ArrayBuffer }[], current: () => boolean) {
    const files: SelectedAttachment[] = [];
    try {
      for (const { name, bytes } of entries) {
        const id = await this.captured.begin(owner, name, bytes.byteLength, current);
        try {
          for (let offset = 0; offset < bytes.byteLength; offset += ATTACHMENT_CHUNK_BYTES)
            await this.captured.append(id, bytes.slice(offset, offset + ATTACHMENT_CHUNK_BYTES));
          files.push(await this.finishCapture(id));
        } catch (error) {
          await this.captured.cancel(id);
          throw error;
        }
      }
      return files;
    } catch (error) {
      await Promise.all(files.map(file => this.discard(file.token)));
      throw error;
    }
  }

  finishCapture(id: string) {
    return this.captured.finish(id, (owner, file, current) =>
      this.retain(owner, file, true, current, { path: file.path, claims: 0, retained: false, detached: false }));
  }

  async pick(win: BrowserWindow, owner: string, imageInput: boolean, current: () => boolean, testDirectory?: string) {
    if (this.picking) throw new Error('Already selecting');
    this.picking = true;
    try {
      const paths = testDirectory ? (await readdir(testDirectory)).sort().map(name => resolve(testDirectory, name)) :
        (await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] })).filePaths;
      return await this.admit(owner, paths, imageInput, current);
    } catch {
      throw new Error('Could not attach files');
    } finally {
      this.picking = false;
    }
  }

  async previewDraft(owner: string, token: string, current: () => boolean): Promise<AttachmentPreview> {
    const file = this.resolve(owner, [token])?.[0];
    if (!file || !current()) throw new Error('Preview unavailable');
    return file.mediaType === LOCAL_FILE_ATTACHMENT ? previewLocalFile(file, current) : file;
  }

  resolve(owner: string, tokens: unknown, imageInput = true): Upload[] | undefined {
    if (!Array.isArray(tokens) || new Set(tokens).size !== tokens.length)
      return;
    const files: Upload[] = [];
    for (const token of tokens) {
      const item = this.pending.get(token);
      if (!item || item.owner !== owner) return;
      const file = item.file;
      files.push(!imageInput && !item.capture && file.mediaType !== LOCAL_FILE_ATTACHMENT && file.fallback ? file.fallback : file);
    }
    return files;
  }

  discard(token: string) {
    const draft = this.pending.get(token);
    if (!draft) return;
    this.pending.delete(token);
    if (draft.file.mediaType !== LOCAL_FILE_ATTACHMENT) this.inlineBytes -= draft.file.data.length;
    if (draft.capture) {
      draft.capture.detached = true;
      return this.removeIfUnused(draft.capture);
    }
  }

  // A request can lose its reply after the native session has accepted it.
  hold(tokens: readonly string[]) {
    const captures = tokens.flatMap(token => {
      const capture = this.pending.get(token)?.capture;
      if (!capture) return [];
      capture.claims++;
      return [capture];
    });
    return (retain: boolean) => {
      for (const capture of captures) {
        capture.claims--;
        capture.retained ||= retain;
        void this.removeIfUnused(capture);
      }
    };
  }

  private removeIfUnused(capture: CapturedFile) {
    if (capture.detached && !capture.claims && !capture.retained) return this.captured.remove(capture.path);
  }

  async clear() {
    this.generation++;
    await Promise.all([this.captured.clear(), ...[...this.pending.keys()].map(token => this.discard(token))]);
  }
}
