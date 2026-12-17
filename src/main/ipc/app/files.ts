import { createHash, createHmac, randomUUID } from 'node:crypto';
import { type BigIntStats, constants, linkSync, lstatSync, realpathSync, unlinkSync } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, type BrowserWindow, shell } from 'electron';

import { validateDiagram } from '../../../../plugins/extensions/drawio/editor-resource.mjs';
import { DRAWIO_XML_MAX_BYTES } from '../../../../plugins/extensions/drawio/file-contracts.mjs';
import { localHtmlNavigationSuffix } from '../../../shared/browser/browser-link.js';
import { filePreviewKind, isPreviewableDotfile, previewAssetMime } from '../../../shared/preview/file-preview.js';
import { FileChannel, type FileEdit, type FilePreview, type FileReview, type FolderPage } from '../../../shared/preview/files.js';
import { connectFilePreviewAssets } from './file-preview-assets.js';
import { type PreviewFileLease, sameFileVersion } from '../../storage/preview-file.js';
import { localImage, previewImageLimit, remotePreviewImage } from './file-preview-images.js';
import { launchChrome } from '../../chrome/chrome-launch.js';
import { showWindowsOpenWithDialog } from '../../core/filesystem/windows-open-with.js';
import { writeDocument } from '../../storage/replace-file.js';
import { connectFileTree } from './file-tree.js';

const TEXT_LIMIT = 2 * 1024 * 1024;
const REVIEW_FILE_LIMIT = 256 * 1024;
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
  const lower = name.toLowerCase();
  return !!name && (!name.startsWith('.') || isPreviewableDotfile(name)) && !/[. ]$/.test(name) &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/u.test(name) &&
    !/^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name) &&
    (lower === '.env' || !/^(?:id_(?:rsa|dsa|ecdsa|ed25519)|credentials|secrets?)(?:\.|$)|\.(?:env|pem|key|pfx|p12)$/i.test(name));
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
function revision(root: Root, identity: string | undefined, name: string, info: BigIntStats) {
  return createHmac('sha256', root.key).update([identity, name, info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join('\0')).digest('hex');
}

function safeParts(path: unknown, allowRoot: boolean, passive = false) {
  if (typeof path !== 'string' || (!path && !allowRoot) || path.length > 4096) return;
  const parts = path ? path.split('/') : [];
  if (parts.length > MAX_DEPTH || !parts.every(visible) ||
      (passive ? parts : parts.slice(0, -1)).some(part => part.startsWith('.'))) return;
  return parts;
}

async function checkedTarget(root: Root, parts: string[]) {
  await checkRoot(root);
  let parent = root.path;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    if (!(await inspect(parent)).isDirectory()) throw new Error('Not a directory');
  }
  const file = join(root.path, ...parts);
  const info = await inspect(file);
  if (info.isDirectory() && parts.at(-1)?.startsWith('.')) throw new Error('Not an accessible directory');
  return { file, info };
}

function createLease(root: Root, file: string, info: BigIntStats, connected: () => boolean): PreviewFileLease {
  return {
    file, info, connected,
    current() {
      if (!connected()) return false;
      try {
        const folder = lstatSync(root.path, { bigint: true });
        return folder.isDirectory() && same(folder, root.identity) && !relative(root.path, realpathSync.native(root.path)) &&
          !relative(file, realpathSync.native(file)) && sameFileVersion(info, lstatSync(file, { bigint: true }));
      } catch { return false; }
    },
  };
}

async function preview(root: Root, identity: string | undefined, path: string, lease: PreviewFileLease,
  prepare: (kind: 'pdf' | 'audio' | 'video' | 'image' | 'html', mime: string) => string): Promise<FilePreview> {
  const { file, info } = lease;
  const version = revision(root, identity, path, info);
  const kind = filePreviewKind(path);
  const mime = previewAssetMime(path);
  if (!kind) return { type: 'binary', version };
  if (kind === 'pdf' || kind === 'audio' || kind === 'video' || kind === 'image') {
    return mime ? { type: kind, version, url: prepare(kind, mime) } : { type: 'binary', version };
  }

  const ceiling = kind === 'drawio' ? DRAWIO_XML_MAX_BYTES : TEXT_LIMIT;
  if (info.size > ceiling) {
    return kind === 'html' ? { type: 'html', version, url: prepare(kind, mime!), encoding: 'large' } : { type: 'large', version };
  }
  const bytes = await read(file, info);

  const text = decode(bytes)?.replace(/^\uFEFF/, '');
  if (kind === 'html') {
    const encoding = text === undefined ? 'invalid' : undefined;
    const url = prepare(kind, encoding ? mime! : mime + '; charset=utf-8');
    return { type: 'html', version, url, text, encoding };
  }
  if (text === undefined) return { type: 'invalid-text', version };
  if (kind === 'drawio') {
    try { return { type: 'drawio', version, diagram: validateDiagram({ title: basename(path), xml: text }) }; }
    catch { return { type: 'binary', version }; }
  }
  return { type: 'text', version, text, ...(kind === 'markdown' && { format: 'markdown' }) };
}

function relativeImagePath(path: string, url: string) {
  const suffix = url.split(/[?#]/, 1)[0];
  if (!suffix || suffix.startsWith('/') || suffix.includes('\\') || suffix.includes(':')) return;
  const parts = path.split('/').slice(0, -1);
  const parentDepth = parts.length;
  for (const component of suffix.split('/')) {
    let name = component;
    try { name = decodeURIComponent(component); } catch { /* A literal percent is an ordinary filename character. */ }
    if (name === '.') continue;
    if (name === '..') {
      if (parts.length <= parentDepth) return;
      parts.pop();
    } else {
      if (!visible(name) || name.startsWith('.')) return;
      parts.push(name);
    }
  }
  return parts.join('/');
}

async function changeFile(root: Root, identity: string | undefined, edit: FileEdit, connected: () => boolean) {
  const file = join(root.path, edit.path);
  const current = () => {
    if (!connected() || !same(lstatSync(root.path, { bigint: true }), root.identity)) return false;
    const info = lstatSync(file, { bigint: true });
    return info.isFile() && info.nlink === 1n && !relative(file, realpathSync.native(file)) &&
      revision(root, identity, edit.path, info) === edit.version;
  };
  if (!current()) return false;
  if (edit.type === 'save') {
    if (typeof edit.text !== 'string' || edit.text.includes('\0') || Buffer.byteLength(edit.text) > TEXT_LIMIT) return false;
    const kind = filePreviewKind(edit.path);
    if (kind !== 'text' && kind !== 'markdown' && kind !== 'html') return false;
    const info = await inspect(file);
    if (info.size > TEXT_LIMIT || revision(root, identity, edit.path, info) !== edit.version) return false;
    const source = decode(await read(file, info));
    if (source === undefined) return false;
    const text = (source.startsWith('\uFEFF') ? '\uFEFF' : '') + edit.text;
    if (Buffer.byteLength(text) > TEXT_LIMIT) return false;
    await writeDocument(file, text, current);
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
    if (!visible(entry.name) || !(entry.isDirectory() || entry.isFile()) ||
        (entry.isDirectory() && entry.name.startsWith('.'))) continue;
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
        if (entry.name.startsWith('.') || !visible(entry.name)) continue;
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
          if (!file.isFile() || file.size > REVIEW_FILE_LIMIT || file.size > remaining) {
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

export function connectFiles(win: BrowserWindow, listen: Listen, workspace: () => string | undefined,
  currentSession: () => string | undefined = () => undefined, session: () => string | undefined = () => undefined) {
  let active: (Root & { base?: Snapshot; review?: Promise<FileReview> }) | undefined;
  const assets = connectFilePreviewAssets(win);
  win.once('closed', () => { active = undefined; });

  function selection(selected: unknown) {
    const root = active;
    const identity = currentSession();
    if (!root || selected !== root.path || workspace() !== selected || win.isDestroyed()) return;
    return { root, identity, connected: () => active === root && workspace() === selected &&
      currentSession() === identity && !win.isDestroyed() };
  }

  async function access(selected: unknown, path: unknown, passive = false) {
    const context = selection(selected);
    const parts = safeParts(path, false, passive);
    if (!context || !parts) return null;
    try {
      const { file, info } = await checkedTarget(context.root, parts);
      if (!info.isFile() || !context.connected()) return null;
      const lease = createLease(context.root, file, info, context.connected);
      return lease.current() ? lease : null;
    } catch { return null; }
  }
  function serve(channel: string, action: (root: NonNullable<typeof active>, path: string, request: unknown) => Promise<unknown>) {
    listen(channel, async (input, selected) => {
      const root = active;
      const value = channel === FileChannel.Change ? (input as FileEdit)?.path : input;
      if (!root || selected !== root.path || selected !== workspace() || typeof value !== 'string') return null;
      const parts = value ? value.split('/') : [];
      if (parts.length > MAX_DEPTH || (channel === FileChannel.List && parts.length === MAX_DEPTH) ||
          !parts.every(visible) || parts.slice(0, -1).some(part => part.startsWith('.')) ||
          (channel === FileChannel.List && parts.at(-1)?.startsWith('.'))) return null;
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
  listen(FileChannel.Preview, async (value, selected) => {
    const context = selection(selected);
    if (!context || typeof value !== 'string') return null;
    const lease = await access(selected, value);
    if (!lease || !context.connected()) return null;
    try {
      const result = await preview(context.root, context.identity, value, lease, (kind, mime) => assets.prepare(value, kind, mime, lease,
        path => lease.current() ? access(selected, path, true) : Promise.resolve(null)));
      return lease.current() ? result : null;
    } catch { return null; }
  });
  listen(FileChannel.PreviewMessageMedia, async (input, selected) => {
    const { sessionId, path } = (input ?? {}) as { sessionId?: unknown; path?: unknown };
    if (typeof sessionId !== 'string' || sessionId !== session() || typeof path !== 'string' || path.length > 4096)
      return null;
    const type = filePreviewKind(path);
    const mime = previewAssetMime(path);
    if ((type !== 'audio' && type !== 'video' && type !== 'image') || !mime) return null;
    const lease = await access(selected, path, true);
    return lease?.current() ? { type, url: assets.prepareMessageMedia(path, type, mime, lease) } : null;
  });
  listen(FileChannel.ReleaseMessageMedia, assets.releaseMessageMedia);
  listen(FileChannel.PreviewImage, async (input, selected) => {
    const { path, source } = (input ?? {}) as { path?: unknown; source?: unknown };
    if (typeof path !== 'string' || filePreviewKind(path) !== 'markdown' || typeof source !== 'string' ||
        !source || source.length > 4096 || /[\p{Cc}]/u.test(source)) return null;
    const parent = await access(selected, path);
    if (!parent || parent.info.size > TEXT_LIMIT) return null;
    if (/^(?:https?:)?\/\//i.test(source)) {
      const image = await remotePreviewImage(source.startsWith('//') ? 'https:' + source : source, parent.connected);
      return parent.current() ? image : null;
    }
    const location = relativeImagePath(path, source);
    if (!location || filePreviewKind(location) !== 'image' || !parent.current()) return null;
    const lease = await access(selected, location, true);
    if (!lease || lease.info.size > previewImageLimit) return null;
    try {
      const image = localImage(location, await read(lease.file, lease.info));
      return lease.current() && parent.current() ? image : null;
    } catch { return null; }
  });
  listen(FileChannel.PreviewLayout, (input, selected) => {
    const { url, bounds } = (input ?? {}) as { url?: unknown; bounds?: unknown };
    return assets.layout(url, bounds, Boolean(selection(selected)));
  });
  listen(FileChannel.Open, async (input, selected) => {
    const { path, action, navigationSuffix } = (input ?? {}) as { path?: unknown; action?: unknown; navigationSuffix?: unknown };
    if (action !== 'default' && action !== 'reveal' && action !== 'choose' && action !== 'chrome') return false;
    const context = selection(selected);
    const parts = safeParts(path, action === 'reveal');
    if (!context || !parts) return false;
    try {
      const { file, info } = await checkedTarget(context.root, parts);
      await checkRoot(context.root);
      if (!same(info, await inspect(file)) || !context.connected()) return false;
      if (action === 'reveal') {
        if (!parts.length) return (await shell.openPath(file)) === '';
        shell.showItemInFolder(file);
        return true;
      }
      if (!info.isFile()) return false;
      if (navigationSuffix !== undefined) {
        const suffix = localHtmlNavigationSuffix(navigationSuffix);
        if (!suffix || filePreviewKind(file) !== 'html' || (action !== 'default' && action !== 'chrome')) return false;
        const address = new URL(suffix, pathToFileURL(file)).href;
        if (action === 'chrome') return launchChrome(address);
        await shell.openExternal(address);
        return true;
      }
      if (action === 'default') return (await shell.openPath(file)) === '';
      if (action === 'chrome') return filePreviewKind(file) === 'html' && launchChrome(pathToFileURL(file).href);
      if (process.platform !== 'win32') return false;
      await showWindowsOpenWithDialog(file, win.getNativeWindowHandle());
      return true;
    } catch { return false; }
  });
  listen(FileChannel.DragDelivery, async (input, selected) => {
    const { sessionId, path } = (input ?? {}) as { sessionId?: unknown; path?: unknown };
    if (typeof sessionId !== 'string' || sessionId !== session()) return false;
    const lease = await access(selected, path);
    if (!lease) return false;
    try {
      const icon = await app.getFileIcon(lease.file, { size: 'normal' });
      if (!lease.current()) return false;
      win.webContents.startDrag({ file: lease.file, icon });
      return true;
    } catch { return false; }
  });
  serve(FileChannel.Change, async (root, _path, input) => {
    const context = selection(root.path);
    return !!context && context.root === root && changeFile(root, context.identity, input as FileEdit, context.connected);
  });
  connectFileTree(win, listen, () => active?.path === workspace() ? active : undefined, currentSession, visible);
  serve(FileChannel.Review, async root => {
    const base = root.base;
    if (!base) return null;
    root.review ??= scan(root).then(latest => compare(base, latest)).finally(() => { root.review = undefined; });
    return root.review;
  });
  let previewSession = currentSession();
  return {
    access,
    syncPreviewSession() {
      const next = currentSession();
      if (next === previewSession) return;
      previewSession = next;
      assets.clear();
    },
    async sync() {
      const path = workspace();
      if (active?.path === path) return;
      active = undefined;
      assets.clear();
      if (!path) return;
      try {
        const root = { path, identity: await inspect(path), key: randomUUID() };
        const base = await scan(root).catch(() => undefined);
        if (!win.isDestroyed() && workspace() === path) active = { ...root, base };
      } catch { /* File browsing cannot block chat or authorize a stale workspace. */ }
    },
  };
}
