import { createHmac } from 'node:crypto';
import { type BigIntStats, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'node:path';

import { type BrowserWindow, clipboard } from 'electron';
import { TreeChannel, type TreeCompletion, type TreeError, type TreeMutation, type TreeRequest, type TreeResult } from '../../../shared/preview/file-tree.js';
import { WindowsFileClipboard, type WindowsFileClipboardSnapshot, type WindowsFileMutationIdentity } from '../../core/filesystem/windows-file-clipboard.js';

interface Root {
  path: string;
  identity: BigIntStats;
  key: string;
}

type Listen = (channel: string, handler: (value: unknown, workspace: unknown) => unknown) => void;
type ClipboardBackend = Pick<WindowsFileClipboard, 'read' | 'write' | 'paste' | 'rename' | 'trash'>;
type Scope = { root: Root; session: string; current(): boolean };
type Entry = { path: string; stats: BigIntStats; identity: { dev: string; ino: string } };

const failure = (error: TreeError = 'failed'): TreeResult<never> => ({ ok: false, error });
const identity = (stat: BigIntStats) => ({ dev: stat.dev.toString(), ino: stat.ino.toString() });
const same = (left: BigIntStats, right: BigIntStats) => left.dev === right.dev && left.ino === right.ino;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const fileName = (name: string) => name.length > 0 && name.length <= 255 && !!name.trim() &&
  !/[. ]$/.test(name) && !/[\p{Cc}\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/u.test(name) &&
  !/^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name);

class OperationError extends Error {
  constructor(readonly code: TreeError) { super(code); }
}

function outcome(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (error instanceof OperationError) return failure(error.code);
  if (code === 'EEXIST' || code === 'already-exists') return failure('already-exists');
  if (code === 'clipboard-changed') return failure('clipboard-changed');
  return failure();
}

function inspect(path: string): Entry {
  const stats = lstatSync(path, { bigint: true });
  if (!(stats.isDirectory() || (stats.isFile() && stats.nlink === 1n)) || relative(path, realpathSync.native(path)))
    throw new OperationError('changed');
  return { path, stats, identity: identity(stats) };
}

function relativeInside(root: string, path: string) {
  const suffix = relative(root, path);
  if (suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix)) return suffix.split(sep).join('/');
}

function optionalEntry(path: string): Entry | undefined {
  try { return inspect(path); }
  catch (error) { if (!missing(error)) throw error; }
}

function revision(scope: Scope, parts: unknown[]) {
  return createHmac('sha256', scope.root.key).update(JSON.stringify([scope.session, scope.root.path, ...parts])).digest('hex');
}

function noLongerExists(path: string) {
  try { lstatSync(path); return false; }
  catch (error) { return missing(error); }
}

export class WorkspaceTreeOperations {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly visible: (name: string) => boolean,
    private readonly native: ClipboardBackend = new WindowsFileClipboard()) {}

  private entry(scope: Scope, path: string, allowRoot: boolean) {
    if (!scope.current()) throw new OperationError('changed');
    const root = inspect(scope.root.path);
    if (!root.stats.isDirectory() || !same(root.stats, scope.root.identity)) throw new OperationError('changed');
    if (!path && allowRoot) return root;
    const parts = path.split('/');
    if (parts.length > 16 || !parts.every(part => fileName(part) && this.visible(part))) throw new OperationError('failed');
    let entry = root;
    for (const part of parts) {
      if (!entry.stats.isDirectory()) throw new OperationError('failed');
      entry = inspect(join(entry.path, part));
      if (entry.stats.isDirectory() && part.startsWith('.')) throw new OperationError('failed');
    }
    return entry;
  }

  private mutation(scope: Scope, request: Exclude<TreeMutation, { kind: 'paste' }>) {
    const create = request.kind === 'create-directory';
    const source = create ? undefined : this.entry(scope, request.path, false);
    const target = create ? this.entry(scope, request.path, true) : this.entry(scope,
      request.path.split('/').slice(0, -1).join('/'), true);
    if (!target.stats.isDirectory()) throw new OperationError('failed');
    const newName = 'name' in request ? request.name : undefined;
    if (newName !== undefined && (!fileName(newName) || !this.visible(newName) ||
        ((create || source?.stats.isDirectory()) && newName.startsWith('.')))) throw new OperationError('failed');
    const destination = newName ? join(target.path, newName) : source!.path;
    const destinationEntry = newName ? optionalEntry(destination) : undefined;
    if (destinationEntry && (!source || !same(destinationEntry.stats, source.stats))) throw new OperationError('already-exists');
    return {
      revision: revision(scope, [request, target.identity, source?.identity, source?.stats.ctimeNs.toString()]),
      affected: source ? [request.path] : [],
      path: relativeInside(scope.root.path, destination)!,
      destination, target, source,
    };
  }

  private async paste(scope: Scope, path: string) {
    const target = this.entry(scope, path, true);
    if (!target.stats.isDirectory()) throw new OperationError('failed');
    const snapshot = await this.native.read();
    const current = this.entry(scope, path, true);
    if (!same(target.stats, current.stats)) throw new OperationError('changed');
    if (!snapshot.paths.length) throw new OperationError('unavailable');
    const affected = new Set<string>();
    const stamps: Array<unknown> = [];
    const sources: Array<{ path: string; identity: WindowsFileMutationIdentity } | null> = [];
    for (const source of snapshot.paths) {
      if (!isAbsolute(source) || /^[\\/]{2}[?.][\\/]/.test(source) ||
          !source.slice(parse(source).root.length).split(/[\\/]/).every(fileName)) throw new OperationError('failed');
      const item = optionalEntry(source);
      const nativeName = basename(source);
      if (!this.visible(nativeName)) throw new OperationError('failed');
      const sameFolder = relative(target.path, dirname(source)) === '';
      if (item?.stats.isDirectory() && relativeInside(source, target.path) !== undefined) throw new OperationError('failed');
      const destination = join(target.path, nativeName);
      const existing = sameFolder ? undefined : optionalEntry(destination);
      const sourceRelative = relativeInside(scope.root.path, source);
      if (item && !sameFolder && snapshot.mode === 'move' && sourceRelative) affected.add(sourceRelative);
      if (item && existing) affected.add(relativeInside(scope.root.path, destination)!);
      const parent = item ? inspect(dirname(source)) : undefined;
      const admitted = item && parent ? {
        path: item.path,
        identity: { ...item.identity, parentDev: parent.identity.dev, parentIno: parent.identity.ino },
      } : null;
      stamps.push([admitted?.identity, existing?.identity]);
      sources.push(admitted);
    }
    return { revision: revision(scope, [path, target.identity, snapshot, stamps]),
      affected: [...affected], target, snapshot, sources };
  }

  copyPath(scope: Scope, path: string) {
    const target = this.entry(scope, path, true);
    if (!scope.current()) return false;
    clipboard.writeText(target.path);
    return true;
  }

  async write(scope: Scope, path: string, mode: 'copy' | 'move') {
    const source = this.entry(scope, path, false);
    if (!scope.current()) return false;
    await this.native.write([source.path], mode);
    return scope.current();
  }

  async clipboard() {
    return (await this.native.read()).paths.length > 0;
  }

  async prepare(scope: Scope, request: TreeMutation) {
    const prepared = request.kind === 'paste' ? await this.paste(scope, request.path) : this.mutation(scope, request);
    if (!scope.current()) return failure('changed');
    return { ok: true, value: { revision: prepared.revision, affected: prepared.affected } } as const;
  }

  apply(scope: Scope, request: TreeMutation, expected: string, owner: () => string): Promise<TreeResult<TreeCompletion>> {
    const operation = this.queue.then(async (): Promise<TreeResult<TreeCompletion>> => {
      if (request.kind === 'paste') {
        const selected = await this.paste(scope, request.path);
        if (selected.revision !== expected || !scope.current()) return failure('changed');
        const result = await this.native.paste(selected.snapshot, selected.target.path, owner(), selected.target.identity,
          selected.sources.map(source => source?.identity ?? null));
        return { ok: true, value: { cancelled: result.cancelled, removed: this.removed(scope, selected.snapshot,
          selected.sources.flatMap(source => source ? [source.path] : [])) } };
      }
      const selected = this.mutation(scope, request);
      if (selected.revision !== expected || !scope.current()) return failure('changed');
      if (request.kind === 'create-directory') {
        mkdirSync(selected.destination);
        return { ok: true, value: { path: selected.path, removed: [] } } as const;
      }
      const source = selected.source!;
      const { dev, ino } = selected.target.identity;
      const nativeIdentity = { ...source.identity, parentDev: dev, parentIno: ino };
      if (request.kind === 'trash') {
        await this.native.trash(source.path, nativeIdentity);
        return { ok: true, value: { removed: [request.path] } } as const;
      }
      await this.native.rename(source.path, request.name, nativeIdentity);
      return { ok: true, value: { path: selected.path, removed: request.path === selected.path ? [] : [request.path] } } as const;
    }).catch(outcome);
    this.queue = operation;
    return operation;
  }

  private removed(scope: Scope, snapshot: WindowsFileClipboardSnapshot, sources: string[]) {
    return snapshot.mode === 'move' ? sources.flatMap(path => {
      const inside = relativeInside(scope.root.path, path);
      return inside && noLongerExists(path) ? [inside] : [];
    }) : [];
  }
}

function mutation(value: unknown): value is TreeMutation {
  if (!value || typeof value !== 'object') return false;
  const request = value as Partial<TreeMutation>;
  return typeof request.path === 'string' && request.path.length <= 4096 &&
    (request.kind === 'paste' || request.kind === 'trash' ||
      ((request.kind === 'create-directory' || request.kind === 'rename') && typeof request.name === 'string'));
}

export function connectFileTree(win: BrowserWindow, listen: Listen, currentRoot: () => Root | undefined,
  currentSession: () => string | undefined, visible: (name: string) => boolean) {
  const windows = process.platform === 'win32';
  const operations = new WorkspaceTreeOperations(visible);
  const owner = () => {
    const handle = win.getNativeWindowHandle();
    return (handle.length === 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0))).toString();
  };
  listen(TreeChannel, async (raw, workspace) => {
    const root = currentRoot();
    const session = currentSession();
    if (!raw || typeof raw !== 'object') return failure();
    const request = raw as Partial<TreeRequest>;
    if (!root || workspace !== root.path || session === undefined)
      return request.action === 'clipboard' ? null :
        request.action === 'copy-path' || request.action === 'transfer' ? false : failure('unavailable');
    const current = () => !win.isDestroyed() && root === currentRoot() && session === currentSession();
    const scope = { root, session, current };
    try {
      switch (request.action) {
        case 'clipboard':
          return { available: windows, canPaste: windows && await operations.clipboard() && current() };
        case 'copy-path':
          return typeof request.path === 'string' && request.path.length <= 4096 && operations.copyPath(scope, request.path);
        case 'transfer':
          return windows && typeof request.path === 'string' && request.path.length <= 4096 &&
            (request.mode === 'copy' || request.mode === 'move') && await operations.write(scope, request.path, request.mode);
        case 'prepare':
        case 'apply': {
          if (!mutation(request.mutation)) return failure();
          if (!windows && request.mutation.kind !== 'create-directory') return failure('unavailable');
          if (request.action === 'prepare') return await operations.prepare(scope, request.mutation);
          if (!('revision' in request) || typeof request.revision !== 'string' || !/^[a-f0-9]{64}$/.test(request.revision)) return failure();
          return await operations.apply(scope, request.mutation, request.revision, owner);
        }
        default:
          return failure();
      }
    } catch (error) {
      if (request.action === 'clipboard') return { available: windows, canPaste: false };
      if (request.action === 'copy-path' || request.action === 'transfer') return false;
      return outcome(error);
    }
  });
}
