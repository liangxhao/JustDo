import { createHash, createHmac, randomUUID } from 'node:crypto';
import { type BigIntStats, constants, linkSync, lstatSync, realpathSync, unlinkSync } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import { type BrowserWindow, shell } from 'electron';

import { FileChannel, type FileEdit, type FilePreview, type FileReview, type FolderPage } from '../files.js';
import { writeDocument } from './replace-file.js';

const TEXT_LIMIT = 256 * 1024;
const IMAGE_LIMIT = 4 * 1024 * 1024;
const SCAN_LIMIT = 8 * 1024 * 1024;
const MAX_ITEMS = 1200;
const PAGE_SIZE = 500;
const MAX_DEPTH = 16;
const SCAN_MS = 2500;
type Listen = (channel: string, handler: (value: unknown, workspace: unknown) => unknown) => void;
interface Root { path: string; identity: BigIntStats; key: string }
interface Snapshot {
  files: Map<string, { digest: string; text?: string }>;
  entries: Set<string>;
  complete: Set<string>;
  limited: boolean;
}

function visible(name: string) {
  return !!name && !name.startsWith('.') && !/[. ]$/.test(name) &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/u.test(name) &&
    !/^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name) &&
    !/^(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials|secrets?)(?:\.|$)|\.(?:env|pem|key|pfx|p12)$/i.test(name);
}

function same(a: BigIntStats, b: BigIntStats) {
  return a.ino === b.ino && a.dev === b.dev;
}

async function inspect(path: string) {
  const info = await lstat(path, { bigint: true });
  if (!(info.isDirectory() || (info.isFile() && info.nlink === 1n)) || relative(path, await realpath(path)))
    throw new Error('Not a local file or directory');
  return info;
}

async function checkRoot(root: Root) {
  const info = await inspect(root.path);
  if (!info.isDirectory() || !same(root.identity, info)) throw new Error('Workspace changed');
}

async function read(path: string, original: BigIntStats) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const verify = (info: BigIntStats) => {
      if (!same(original, info) || info.nlink !== 1n || info.size !== original.size ||
          info.mtimeNs !== original.mtimeNs || info.ctimeNs !== original.ctimeNs)
        throw new Error('File changed during reading');
    };
    verify(await handle.stat({ bigint: true }));
    const bytes = Buffer.alloc(Number(original.size));
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) throw new Error('Unexpected end of file');
      offset += bytesRead;
    }
    verify(await inspect(path));
    return bytes;
  } finally {
    await handle.close();
  }
}

function decode(bytes: Buffer) {
  if (bytes.includes(0)) return;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { return; }
}

// Bind edits to the preview, including this particular folder connection.
function revision(root: Root, name: string, info: BigIntStats) {
  return createHmac('sha256', root.key).update([name, info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join('\0')).digest('hex');
}

async function preview(root: Root, name: string): Promise<FilePreview> {
  const path = join(root.path, name);
  const info = await inspect(path);
  if (!info.isFile()) throw new Error('Not a file');
  const version = revision(root, name, info);
  const raster = /\.(?:png|jpe?g|webp)$/i.test(name);
  if (info.size > (raster ? IMAGE_LIMIT : TEXT_LIMIT)) return { type: 'large', version };
  const bytes = await read(path, info);
  if (raster) {
    const type = bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' ? 'png' :
      bytes.toString('hex', 0, 3) === 'ffd8ff' ? 'jpeg' :
        bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : '';
    return type ? { type: 'image', version, url: 'data:image/' + type + ';base64,' + bytes.toString('base64') } :
      { type: 'binary', version };
  }
  const text = decode(bytes);
  return text === undefined ? { type: 'binary', version } : { type: 'text', version, text };
}

async function changeFile(root: Root, edit: FileEdit, connected: () => boolean) {
  const file = join(root.path, edit.path);
  const current = () => {
    if (!connected() || !same(lstatSync(root.path, { bigint: true }), root.identity)) return false;
    const info = lstatSync(file, { bigint: true });
    return info.isFile() && info.nlink === 1n && !relative(file, realpathSync.native(file)) &&
      revision(root, edit.path, info) === edit.version;
  };
  if (!current()) return false;
  if (edit.type === 'save') {
    if (typeof edit.text !== 'string' || edit.text.includes('\0') || Buffer.byteLength(edit.text) > TEXT_LIMIT) return false;
    const source = await preview(root, edit.path);
    if (source.type !== 'text' || source.version !== edit.version) return false;
    await writeDocument(file, edit.text, current);
  } else if (edit.type === 'rename') {
    if (typeof edit.name !== 'string' || !visible(edit.name) || edit.name.length > 255) return false;
    const destination = join(dirname(file), edit.name);
    // link fails if the destination already exists. rename would silently overwrite it.
    linkSync(file, destination);
    try { unlinkSync(file); }
    catch (error) { unlinkSync(destination); throw error; }
  } else if (edit.type === 'trash') {
    await shell.trashItem(file);
  } else return false;
  return true;
}

async function list(root: Root, name: string): Promise<FolderPage> {
  const path = join(root.path, name);
  const dir = await inspect(path);
  if (!dir.isDirectory()) throw new Error('Not a directory');
  const entries: FolderPage['entries'] = [];
  const atLimit = name !== '' && name.split('/').length + 1 === MAX_DEPTH;
  let limited = false;
  let count = 0;
  for await (const entry of await opendir(path)) {
    if (++count > PAGE_SIZE) break;
    if (!visible(entry.name) || !(entry.isDirectory() || entry.isFile())) continue;
    if (entry.isDirectory() && atLimit) {
      limited = true;
      continue;
    }
    try {
      const info = await inspect(join(path, entry.name));
      entries.push({ name: entry.name, directory: info.isDirectory() });
    } catch { /* Do not publish unreadable entries or links. */ }
  }
  if (!same(await inspect(path), dir)) throw new Error('Directory changed');
  entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
  return { entries, limited: limited || count > PAGE_SIZE };
}

// Capture actual bytes, including changes made by other applications. A bounded
// breadth-first scan visits the workspace root before deeper dependencies.
async function scan(root: Root): Promise<Snapshot> {
  const snapshot: Snapshot = { files: new Map(), entries: new Set(), complete: new Set(), limited: false };
  const queue = [''];
  const deadline = Date.now() + SCAN_MS;
  let remaining = SCAN_LIMIT;
  let visited = 0;
  for (const parent of queue) {
    if (Date.now() > deadline) {
      snapshot.limited = true;
      break;
    }
    const directory = join(root.path, parent);
    try {
      const dir = await inspect(directory);
      if (!dir.isDirectory()) throw new Error('Not a directory');
      for await (const entry of await opendir(directory)) {
        if (++visited > MAX_ITEMS || Date.now() > deadline) {
          snapshot.limited = true;
          return snapshot;
        }
        if (!visible(entry.name)) continue;
        const name = parent ? parent + '/' + entry.name : entry.name;
        snapshot.entries.add(name);
        if (entry.isDirectory()) {
          if (name.split('/').length < MAX_DEPTH) queue.push(name);
          else snapshot.limited = true;
          continue;
        }
        if (!entry.isFile()) continue;
        try {
          const path = join(directory, entry.name);
          const file = await inspect(path);
          if (!file.isFile() || file.size > TEXT_LIMIT || file.size > remaining) {
            snapshot.limited = true;
            continue;
          }
          remaining -= Number(file.size);
          const bytes = await read(path, file);
          snapshot.files.set(name, { digest: createHash('sha256').update(bytes).digest('hex'), text: decode(bytes) });
        } catch { snapshot.limited = true; }
      }
      if (!same(await inspect(directory), dir)) throw new Error('Directory changed');
      snapshot.complete.add(parent);
    } catch {
      if (!parent) throw new Error('Cannot review this directory');
      snapshot.limited = true;
    }
  }
  return snapshot;
}

// A skipped, unreadable or unvisited path is not evidence of a deletion.
function absent(snapshot: Snapshot, path: string) {
  let parent = '';
  for (const part of path.split('/')) {
    const name = parent ? parent + '/' + part : part;
    if (!snapshot.entries.has(name)) return snapshot.complete.has(parent);
    parent = name;
  }
  return false;
}

function compare(base: Snapshot, latest: Snapshot): FileReview {
  const changes: FileReview['changes'] = [];
  let limited = base.limited || latest.limited;
  for (const path of new Set([...base.files.keys(), ...latest.files.keys()])) {
    const before = base.files.get(path);
    const after = latest.files.get(path);
    if (before?.digest === after?.digest) continue;
    if ((!before && !absent(base, path)) || (!after && !absent(latest, path))) {
      limited = true;
      continue;
    }
    changes.push({
      path, status: !before ? 'added' : !after ? 'deleted' : 'modified',
      before: before ? before.text : '', after: after ? after.text : '',
    });
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return { changes, limited };
}

export function connectFiles(win: BrowserWindow, listen: Listen, workspace: () => string | undefined) {
  let active: (Root & { base?: Snapshot; review?: Promise<FileReview> }) | undefined;
  win.once('closed', () => { active = undefined; });
  function serve(channel: string, action: (root: NonNullable<typeof active>, path: string, request: unknown) => Promise<unknown>) {
    listen(channel, async (input, selected) => {
      const root = active;
      const value = channel === FileChannel.Change ? (input as FileEdit)?.path : input;
      if (!root || selected !== root.path || selected !== workspace() || typeof value !== 'string') return null;
      const parts = value ? value.split('/') : [];
      if (parts.length > MAX_DEPTH || (channel === FileChannel.List && parts.length === MAX_DEPTH) ||
          !parts.every(visible)) return null;
      try {
        await checkRoot(root);
        // Inspect each parent before opening children so junctions are never traversed.
        let parent = root.path;
        for (const part of parts.slice(0, -1)) {
          parent = join(parent, part);
          if (!(await inspect(parent)).isDirectory()) return null;
        }
        const result = await action(root, value, input);
        await checkRoot(root);
        return active === root && workspace() === selected ? result : null;
      } catch { return null; }
    });
  }
  serve(FileChannel.List, list);
  serve(FileChannel.Preview, preview);
  serve(FileChannel.Change, (root, _path, input) => changeFile(root, input as FileEdit,
    () => active === root && workspace() === root.path && !win.isDestroyed()));
  serve(FileChannel.Review, async root => {
    const base = root.base;
    if (!base) return null;
    root.review ??= scan(root).then(latest => compare(base, latest)).finally(() => { root.review = undefined; });
    return root.review;
  });
  return {
    async sync() {
      const path = workspace();
      if (active?.path === path) return;
      active = undefined;
      if (!path) return;
      try {
        const root = { path, identity: await inspect(path), key: randomUUID() };
        const base = await scan(root).catch(() => undefined);
        if (!win.isDestroyed() && workspace() === path) active = { ...root, base };
      } catch { /* File browsing cannot block chat or authorize a stale workspace. */ }
    },
  };
}
