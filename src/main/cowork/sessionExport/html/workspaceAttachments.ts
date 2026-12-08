import { type BigIntStats, constants } from 'node:fs';
import { type FileHandle, lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isWorkspaceRelativePath, normalizeWorkspaceRelativePath } from '../../../../shared/preview/workspaceFiles';

type SourceKind = 'markdown' | 'attachment';
type FileEntry = { path: string; stats: BigIntStats };
type WorkspaceRoot = FileEntry & { requestedStats: BigIntStats };
type OpenedWorkspaceFile = {
  file: FileHandle;
  path: string;
  relativePath: string;
  identity: string;
  assertCurrent: () => Promise<boolean>;
};

const WINDOWS = process.platform === 'win32';
const PATH_LIMIT = 32_768;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const OPEN_FLAGS = constants.O_RDONLY |
  (WINDOWS ? 0 : (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));

function nativePath(value: string, allowRoot = false): { absolute: boolean; value: string } | undefined {
  if (!value || value.length > PATH_LIMIT || CONTROL_CHARACTERS.test(value)) return;
  if (!WINDOWS && value.includes('\\')) return;
  const normalized = normalizeWorkspaceRelativePath(value);
  if (normalized.startsWith('//')) return;
  const drive = /^[A-Za-z]:\//u.test(normalized);
  const absolute = WINDOWS ? drive : normalized.startsWith('/');
  if (!absolute && (drive || normalized.startsWith('/'))) return;
  const relative = absolute ? normalized.slice(WINDOWS ? 3 : 1) : normalized.replace(/^\.\//u, '');
  const components = allowRoot ? relative.replace(/\/$/u, '') : relative;
  if (!isWorkspaceRelativePath(components, allowRoot)) return;
  return { absolute, value: absolute ? path.normalize(normalized) : components };
}

function sourcePath(source: string, sourceType: SourceKind): ReturnType<typeof nativePath> {
  if (typeof source !== 'string' || source.length > PATH_LIMIT || CONTROL_CHARACTERS.test(source)) return;
  const href = sourceType === 'markdown' ? source.split(/[?#]/u, 1)[0] : source;
  try {
    const localUrl = /^(file|localfile):\/\/\/(?!\/)/iu.exec(href);
    if (localUrl) {
      if (/[\\?#]|%(?:2f|5c)/iu.test(href)) return;
      // URL normalizes dot segments before fileURLToPath can inspect them.
      const decoded = decodeURIComponent(href.slice(localUrl[0].length));
      if (decoded.split('/').some(component => component === '.' || component === '..')) return;
      const filePath = localUrl[1].toLowerCase() === 'file'
        ? fileURLToPath(href) : WINDOWS ? decoded : `/${decoded}`;
      const result = nativePath(filePath);
      return result?.absolute ? result : undefined;
    }
    if (sourceType === 'markdown') {
      if (/%(?:2f|5c)/iu.test(href)) return;
      return nativePath(decodeURIComponent(href));
    }
    return nativePath(href);
  } catch {
    return undefined;
  }
}

function samePath(left: string, right: string): boolean {
  return WINDOWS ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function sameEntry(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino &&
    left.mode === right.mode && left.birthtimeNs === right.birthtimeNs;
}

function fileIdentity(stats: BigIntStats): string {
  return [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs].join(':');
}

function relativeTo(root: string, file: string): string | undefined {
  const relative = normalizeWorkspaceRelativePath(path.relative(root, file));
  return isWorkspaceRelativePath(relative, false) ? relative : undefined;
}

async function inspectRoot(requested: string): Promise<WorkspaceRoot | undefined> {
  const requestedStats = await lstat(requested, { bigint: true });
  if (!requestedStats.isDirectory() && !requestedStats.isSymbolicLink()) return;
  const canonical = await realpath(requested);
  if (!nativePath(canonical, true)?.absolute) return;
  const stats = await lstat(canonical, { bigint: true });
  if (!stats.isDirectory() || stats.isSymbolicLink()) return;
  // The explicitly chosen root may be an alias. Its request and target
  // identities both stay fixed, while descendants are inspected without aliases.
  if (requestedStats.isSymbolicLink()
    ? !sameEntry(requestedStats, await lstat(requested, { bigint: true }))
    : !sameEntry(requestedStats, stats)) return;
  return { path: canonical, stats, requestedStats };
}

async function inspectFile(root: string, relative: string): Promise<FileEntry | undefined> {
  const components = relative.split('/');
  let target = root;
  for (const [index, component] of components.entries()) {
    target = path.join(target, component);
    const stats = await lstat(target, { bigint: true });
    const last = index === components.length - 1;
    if (stats.isSymbolicLink() || (last ? !stats.isFile() : !stats.isDirectory())) return;
    const canonical = await realpath(target);
    if (!samePath(target, canonical)) return;
    if (last) return { path: canonical, stats };
  }
}

/** Open only regular files explicitly referenced under the exported session's workspace. */
export function createSessionExportWorkspaceFiles(cwd?: string): {
  open: (source: string, sourceType: SourceKind) => Promise<OpenedWorkspaceFile | undefined>;
} {
  const requestedRoot = cwd && nativePath(cwd, true);
  const snapshot = requestedRoot && requestedRoot.absolute
    ? inspectRoot(requestedRoot.value).catch((): undefined => undefined)
    : undefined;

  return {
    async open(source, sourceType) {
      if (!requestedRoot || !requestedRoot.absolute) return;
      const input = sourcePath(source, sourceType);
      if (!input) return;
      let file: FileHandle | undefined;
      try {
        const root = await snapshot;
        if (!root) return;
        const relative = input.absolute
          ? relativeTo(requestedRoot.value, input.value) ?? relativeTo(root.path, input.value)
          : input.value;
        if (!relative) return;
        const expected = await inspectFile(root.path, relative);
        if (!expected) return;
        const identity = fileIdentity(expected.stats);
        const assertCurrent = async () => {
          try {
            const currentRoot = await inspectRoot(requestedRoot.value);
            if (!currentRoot || !samePath(root.path, currentRoot.path) ||
              !sameEntry(root.requestedStats, currentRoot.requestedStats) ||
              !sameEntry(root.stats, currentRoot.stats)) return false;
            const current = await inspectFile(root.path, relative);
            if (!current || !samePath(expected.path, current.path) || identity !== fileIdentity(current.stats))
              return false;
            // A spelled-out absolute path must resolve to the same file even on
            // Windows directories that allow distinct names differing only by case.
            return !input.absolute || (
              samePath(expected.path, await realpath(input.value)) &&
              identity === fileIdentity(await lstat(input.value, { bigint: true }))
            );
          } catch {
            return false;
          }
        };
        file = await open(expected.path, OPEN_FLAGS);
        const opened = await file.stat({ bigint: true });
        if (!opened.isFile() || identity !== fileIdentity(opened) || !await assertCurrent()) {
          await file.close().catch(() => {});
          return;
        }
        return {
          file, path: expected.path, relativePath: normalizeWorkspaceRelativePath(path.relative(root.path, expected.path)),
          identity, assertCurrent,
        };
      } catch {
        await file?.close().catch(() => {});
        return undefined;
      }
    },
  };
}
