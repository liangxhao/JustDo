import fs, { type BigIntStats } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import type { StorageRelocationCopyProgress } from '../../shared/storage/storageRelocation';
import { restrictCredentialFile } from '../openclaw/config/models/providerSecretFile';
import { isBrowserCacheRelativePath } from './browserCachePaths';
import { RELOCATION_ROOT_SCOPE } from './relocationScope';
import {
  assertCanonicalDirectory,
  assertCanonicalParentDirectory,
  isRelocationRootPath,
  pathsOverlap,
  readStorageDirectoryIdentity,
  readStorageRootIdentity,
  STORAGE_RELOCATION_ACCESS_OPTIONS,
  StorageRelocationFile,
  type StorageRootIdentity,
} from './relocationState';

export type RelocationPhysicalIdentity = {
  dev: string;
  ino: string;
  birthtimeNs: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
};
export type RelocationManifestEntry = {
  relativePath: string;
  kind: 'directory' | 'file';
  size: number;
  physical: RelocationPhysicalIdentity;
  /** Exact native-owned snapshot substituted for this explicit source file. */
  provenance?: { snapshotPath: string };
};
export type RelocationManifest = {
  sourceRoot: string;
  targetRoot: string;
  sourcePhysical: RelocationPhysicalIdentity;
  targetPhysical: RelocationPhysicalIdentity;
  entries: RelocationManifestEntry[];
  skippedBrowserCaches: string[];
};
type RelocationTargetScratch = { path: string; identity: string };
export type RelocationCopyOptions = {
  sourceRoot: string;
  targetRoot: string;
  targetIdentity?: Pick<StorageRootIdentity, 'profileId' | 'rootId'>;
  /** Transfer scratch created by the coordinator for this migration. */
  targetScratch?: RelocationTargetScratch;
  excludeRelativePaths?: readonly string[];
  replaceFiles?: ReadonlyMap<string, string>;
  credentialFiles?: readonly string[];
  signal?: AbortSignal;
  onProgress?: (progress: StorageRelocationCopyProgress) => void;
};

const COPY_PROGRESS_INTERVAL_MS = 200;
export const StorageRelocationFileFailureReason = {
  UnsupportedEntry: 'unsupported-entry',
  SourceChanged: 'source-changed',
  TargetChanged: 'target-changed',
  TargetVerification: 'target-verification',
  CredentialAccess: 'credential-access',
} as const;
type StorageRelocationFileFailureReason = typeof StorageRelocationFileFailureReason[keyof typeof StorageRelocationFileFailureReason];

export class StorageRelocationFileFailure extends Error {
  constructor(readonly reason: StorageRelocationFileFailureReason, readonly path?: string, cause?: unknown) {
    super(`Storage relocation file failure (${reason}).`, { cause });
  }
}

const canonicalCase = (value: string) =>
  process.platform === 'win32' ? value.toLowerCase() : value;
const samePath = (left: string, right: string) => canonicalCase(left) === canonicalCase(right);
const compareEntries = (left: RelocationManifestEntry, right: RelocationManifestEntry) =>
  left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0;
const isRegularFile = (stat: BigIntStats, allowHardlinks: boolean) =>
  stat.isFile() && (allowHardlinks || stat.nlink === 1n);
const excludedRoots = new Set(RELOCATION_ROOT_SCOPE.skipCopy.map(canonicalCase));
const excludesRoot = (name: string) => excludedRoots.has(name.split('/', 1)[0]);

/** The manifest uses portable forward-slash relative paths; traversal, ADS and aliases fail. */
export function normalizeRelocationRelativePath(value: string): string {
  const normalized = value.replace(/\\/gu, '/');
  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized
      .split('/')
      .some(
        segment =>
          !segment ||
          segment === '.' ||
          segment === '..' ||
          /[<>:"|?*\u0000-\u001f]/u.test(segment) ||
          /[ .]$/u.test(segment),
      )
  )
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.UnsupportedEntry);
  return normalized;
}
export function relocationPhysicalIdentity(stat: BigIntStats): RelocationPhysicalIdentity {
  if (stat.size < 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER))
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.UnsupportedEntry);
  return {
    dev: String(stat.dev),
    ino: String(stat.ino),
    birthtimeNs: String(stat.birthtimeNs),
    size: Number(stat.size),
    mtimeNs: String(stat.mtimeNs),
    ctimeNs: String(stat.ctimeNs),
  };
}
export function sameRelocationPhysical(
  left: RelocationPhysicalIdentity,
  right: RelocationPhysicalIdentity,
  content: boolean,
): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.birthtimeNs === right.birthtimeNs &&
    // Windows updates ctime for permission and file attribute changes too.
    (!content || (left.size === right.size && left.mtimeNs === right.mtimeNs))
  );
}
async function metadata(
  filename: string,
  kind: 'directory' | 'file',
  reason: StorageRelocationFileFailureReason,
): Promise<RelocationPhysicalIdentity> {
  const stat = await fsp.lstat(filename, { bigint: true });
  if (
    stat.isSymbolicLink() ||
    (kind === 'file' ? !isRegularFile(stat, false) : !stat.isDirectory())
  )
    throw new StorageRelocationFileFailure(reason, filename);
  return relocationPhysicalIdentity(stat);
}
function canonicalFile(filename: string, reason: StorageRelocationFileFailureReason): string {
  if (!isRelocationRootPath(filename)) throw new StorageRelocationFileFailure(reason);
  assertCanonicalParentDirectory(path.dirname(filename));
  const real = fs.realpathSync.native(filename);
  if (!samePath(real, filename)) throw new StorageRelocationFileFailure(reason, filename);
  return real;
}

function sourceExclusions(root: string, relative: readonly string[], skippedBrowserCaches: string[]) {
  const nested = [...new Set(relative.map(value => canonicalCase(normalizeRelocationRelativePath(value))))];
  return (name: string) => {
    const normalized = canonicalCase(name);
    if (isBrowserCacheRelativePath(name.replaceAll('/', path.sep), root)) {
      skippedBrowserCaches.push(name);
      return true;
    }
    return excludesRoot(normalized) || nested.some(value => normalized === value || normalized.startsWith(`${value}/`));
  };
}

async function inventory(
  root: string,
  exclude: (name: string) => boolean,
  signal?: AbortSignal,
  source = false,
  targetPhysical?: RelocationPhysicalIdentity,
): Promise<RelocationManifestEntry[]> {
  const entries: RelocationManifestEntry[] = [];
  const pending = [''];
  const change = source ? StorageRelocationFileFailureReason.SourceChanged : StorageRelocationFileFailureReason.TargetVerification;
  const unsupported = source ? StorageRelocationFileFailureReason.UnsupportedEntry : StorageRelocationFileFailureReason.TargetVerification;
  while (pending.length) {
    signal?.throwIfAborted();
    const parent = pending.pop()!;
    const directory = path.join(root, parent);
    assertCanonicalDirectory(directory);
    const before = await metadata(directory, 'directory', change);
    if (!parent && targetPhysical && !sameRelocationPhysical(targetPhysical, before, false))
      throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetChanged, directory);
    const stream = await fsp.opendir(directory);
    for await (const entry of stream) {
      signal?.throwIfAborted();
      const filename = path.join(directory, entry.name);
      let relative: string;
      try {
        relative = normalizeRelocationRelativePath(parent ? `${parent}/${entry.name}` : entry.name);
      } catch (error) {
        throw new StorageRelocationFileFailure(unsupported, directory, error);
      }
      if (exclude(relative)) continue;
      const stat = await fsp.lstat(filename, { bigint: true });
      if (stat.isSymbolicLink() ||
          (!stat.isDirectory() && !isRegularFile(stat, source)))
        throw new StorageRelocationFileFailure(unsupported, filename);
      if (stat.isDirectory()) {
        entries.push({
          relativePath: relative,
          kind: 'directory',
          size: 0,
          physical: relocationPhysicalIdentity(stat),
        });
        pending.push(relative);
      } else {
        const physical = relocationPhysicalIdentity(stat);
        entries.push({ relativePath: relative, kind: 'file', size: physical.size, physical });
      }
    }
    assertCanonicalDirectory(directory);
    if (!sameRelocationPhysical(before, await metadata(directory, 'directory', change), false))
      throw new StorageRelocationFileFailure(change, directory);
  }
  return entries.sort(compareEntries);
}

async function withFilePath<T>(operation: Promise<T>, filename: string): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    const details = error as NodeJS.ErrnoException | undefined;
    if (typeof details?.code !== 'string' || details.path) throw error;
    throw Object.assign(new Error('Storage relocation file operation failed.', { cause: error }), {
      code: details.code, syscall: details.syscall, path: filename,
    });
  }
}

/** Bounded chunk I/O avoids holding whole files or unretired stream owners in memory. */
async function copyFileBytes(
  source: Awaited<ReturnType<typeof fsp.open>>,
  destination: Awaited<ReturnType<typeof fsp.open>>,
  sourcePath: string,
  targetPath: string,
  buffer: Buffer,
  expectedSize: number | undefined,
  onBytesCopied: (bytes: number) => void,
  signal?: AbortSignal,
): Promise<number> {
  let position = 0;
  while (true) {
    signal?.throwIfAborted();
    const { bytesRead } = await withFilePath(source.read(buffer, 0, buffer.length, position), sourcePath);
    if (!bytesRead) break;
    if (expectedSize !== undefined && position + bytesRead > expectedSize)
      throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.SourceChanged, sourcePath);
    let offset = 0;
    while (offset < bytesRead) {
      signal?.throwIfAborted();
      const { bytesWritten } = await withFilePath(destination.write(
        buffer,
        offset,
        bytesRead - offset,
        position + offset,
      ), targetPath);
      if (!bytesWritten)
        throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetVerification, targetPath);
      offset += bytesWritten;
    }
    position += bytesRead;
    onBytesCopied(bytesRead);
  }
  return position;
}

function checkTargetScratch(targetRoot: string, scratch?: RelocationTargetScratch): string | undefined {
  if (!scratch) return undefined;
  if (!samePath(path.dirname(scratch.path), targetRoot))
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetChanged, targetRoot);
  let identity: string;
  try {
    identity = readStorageDirectoryIdentity(scratch.path);
  } catch (error) {
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetChanged, scratch.path, error);
  }
  if (identity !== scratch.identity)
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetChanged, scratch.path);
  return path.basename(scratch.path);
}

export function checkRelocationTargetContents(
  targetRoot: string,
  expected?: RelocationCopyOptions['targetIdentity'],
  scratch?: RelocationTargetScratch,
): void {
  const scratchName = checkTargetScratch(targetRoot, scratch);
  const entries = fs.readdirSync(targetRoot);
  if (entries.some(name => name !== StorageRelocationFile.RootIdentity && name !== scratchName))
    throw Object.assign(new Error('The migration target is not empty.'), {
      code: 'target-not-empty', path: targetRoot,
    });
  if (!expected && !entries.includes(StorageRelocationFile.RootIdentity)) return;
  let marker: ReturnType<typeof readStorageRootIdentity>;
  try { marker = readStorageRootIdentity(targetRoot); }
  catch (error) {
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetChanged, targetRoot, error);
  }
  if (!marker || (expected && (marker.rootId !== expected.rootId || marker.profileId !== expected.profileId)))
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetChanged, targetRoot);
}

/** Copies under offline custody and verifies the destination. */
export async function copyRelocationFiles(
  options: RelocationCopyOptions,
): Promise<RelocationManifest> {
  const sourceRoot = assertCanonicalDirectory(options.sourceRoot);
  const targetRoot = assertCanonicalDirectory(options.targetRoot);
  if (pathsOverlap(sourceRoot, targetRoot))
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetChanged, targetRoot);
  checkRelocationTargetContents(targetRoot, options.targetIdentity, options.targetScratch);
  const sourcePhysical = await metadata(sourceRoot, 'directory', StorageRelocationFileFailureReason.SourceChanged);
  const targetPhysical = await metadata(targetRoot, 'directory', StorageRelocationFileFailureReason.TargetChanged);
  const credentialFiles = new Set(options.credentialFiles?.map(filename => {
    const relative = path.relative(targetRoot, filename);
    try { return path.relative(sourceRoot, fs.realpathSync.native(path.join(sourceRoot, relative))); }
    catch { return relative; }
  }));
  const replacements = new Map<string, { relativePath: string; snapshotPath: string }>();
  for (const [relative, snapshotPath] of options.replaceFiles ?? []) {
    const relativePath = normalizeRelocationRelativePath(relative);
    const normalized = canonicalCase(relativePath);
    if (excludesRoot(normalized)) continue;
    if (replacements.has(normalized))
      throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.UnsupportedEntry, sourceRoot);
    replacements.set(normalized, {
      relativePath,
      snapshotPath: canonicalFile(snapshotPath, StorageRelocationFileFailureReason.SourceChanged),
    });
  }
  const skippedBrowserCaches: string[] = [];
  const excluded = sourceExclusions(sourceRoot, [
    ...(options.excludeRelativePaths ?? []),
    ...replacements.keys(),
  ], skippedBrowserCaches);
  const entries = await inventory(sourceRoot, excluded, options.signal, true);
  for (const { relativePath, snapshotPath } of replacements.values()) {
    options.signal?.throwIfAborted();
    const destination = canonicalFile(path.join(sourceRoot, relativePath), StorageRelocationFileFailureReason.SourceChanged);
    if (pathsOverlap(targetRoot, snapshotPath)) {
      const scratchRelative = options.targetScratch && path.relative(options.targetScratch.path, snapshotPath);
      if (!scratchRelative || scratchRelative === '..' || scratchRelative.startsWith(`..${path.sep}`) || path.isAbsolute(scratchRelative))
        throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetChanged, targetRoot);
    }
    const physical = await metadata(snapshotPath, 'file', StorageRelocationFileFailureReason.SourceChanged);
    entries.push({
      relativePath: normalizeRelocationRelativePath(path.relative(sourceRoot, destination)),
      kind: 'file',
      size: physical.size,
      physical,
      provenance: { snapshotPath },
    });
  }
  const files = entries.filter(entry => entry.kind === 'file');
  let totalBytes = files.reduce((total, entry) => total + entry.size, 0);
  let copiedBytes = 0;
  let copiedFiles = 0;
  let nextProgress = 0;
  const emitProgress = (force = false) => {
    const now = performance.now();
    if (!options.onProgress || (!force && now < nextProgress)) return;
    nextProgress = now + COPY_PROGRESS_INTERVAL_MS;
    options.onProgress({ copiedBytes, totalBytes: Math.max(totalBytes, copiedBytes), copiedFiles, totalFiles: files.length });
  };
  emitProgress(true);
  // Parents are created before children regardless of filename sorting.
  const directories = entries
    .filter(entry => entry.kind === 'directory')
    .sort((a, b) => a.relativePath.split('/').length - b.relativePath.split('/').length);
  for (const entry of directories) {
    options.signal?.throwIfAborted();
    const destination = path.join(targetRoot, entry.relativePath);
    assertCanonicalParentDirectory(path.dirname(destination));
    await fsp.mkdir(destination, { mode: 0o700 });
  }
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  for (const [index, entry] of files.entries()) {
    options.signal?.throwIfAborted();
    const source = entry.provenance?.snapshotPath ?? path.join(sourceRoot, entry.relativePath);
    // A static source hardlink is materialized as its own target file. Snapshots
    // and target files still require a single link.
    const allowHardlinks = !entry.provenance;
    const destination = path.join(targetRoot, entry.relativePath);
    canonicalFile(source, StorageRelocationFileFailureReason.SourceChanged);
    const sourceHandle = await fsp.open(
      source,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
    );
    try {
      const before = await withFilePath(sourceHandle.stat({ bigint: true }), source);
      const physical = relocationPhysicalIdentity(before);
      if (
        !isRegularFile(before, allowHardlinks) ||
        !sameRelocationPhysical(entry.physical, physical, !allowHardlinks)
      )
        throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.SourceChanged, source);
      totalBytes += physical.size - entry.size;
      options.signal?.throwIfAborted();
      assertCanonicalParentDirectory(path.dirname(destination));
      // The target remains inactive until the locator commits. Exclusive creation
      // preserves any unexpected existing file, and children inherit the root ACL.
      const targetHandle = await fsp.open(destination, 'wx', 0o600);
      let copied: number;
      try {
        canonicalFile(destination, StorageRelocationFileFailureReason.TargetChanged);
        // The native file provider opens only protected credentials. Apply the
        // existing file protection while the new file is empty.
        if (credentialFiles.has(entry.relativePath.replaceAll('/', path.sep))) {
          try { restrictCredentialFile(destination, STORAGE_RELOCATION_ACCESS_OPTIONS); }
          catch (error) {
            throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.CredentialAccess, destination, error);
          }
        }
        const expectedSize = entry.provenance ? physical.size : undefined;
        copied = await copyFileBytes(sourceHandle, targetHandle, source, destination, buffer, expectedSize, bytes => {
          copiedBytes += bytes;
          emitProgress();
        }, options.signal);
        if (expectedSize !== undefined && copied !== expectedSize)
          throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.SourceChanged, source);
        await withFilePath(targetHandle.sync(), destination);
      } finally {
        await withFilePath(targetHandle.close(), destination);
      }
      if (entry.provenance &&
          !sameRelocationPhysical(physical, relocationPhysicalIdentity(await withFilePath(sourceHandle.stat({ bigint: true }), source)), true))
        throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.SourceChanged, source);
      totalBytes += copied - physical.size;
      files[index] = { ...entry, physical: { ...physical, size: copied }, size: copied };
    } finally {
      await withFilePath(sourceHandle.close(), source);
    }
    copiedFiles += 1;
    if (copiedFiles < files.length) emitProgress();
  }
  const manifest: RelocationManifest = {
    sourceRoot,
    targetRoot,
    sourcePhysical,
    targetPhysical,
    entries: [...directories, ...files].sort(compareEntries),
    skippedBrowserCaches,
  };
  emitProgress(true);
  await verifyTargetManifest(manifest, options.targetScratch, options.signal);
  options.signal?.throwIfAborted();
  return manifest;
}

/** Check that every expected file and directory was created before native preparation. */
async function verifyTargetManifest(
  manifest: RelocationManifest,
  scratch?: RelocationTargetScratch,
  signal?: AbortSignal,
): Promise<void> {
  const scratchName = checkTargetScratch(manifest.targetRoot, scratch);
  const current = await inventory(
    manifest.targetRoot,
    name => name === scratchName || canonicalCase(name) === canonicalCase(StorageRelocationFile.RootIdentity),
    signal,
    false,
    manifest.targetPhysical,
  );
  checkTargetScratch(manifest.targetRoot, scratch);
  if (current.length !== manifest.entries.length)
    throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetVerification, manifest.targetRoot);
  for (let index = 0; index < current.length; index += 1) {
    signal?.throwIfAborted();
    const actual = current[index];
    const expected = manifest.entries[index];
    if (
      actual.relativePath !== expected.relativePath ||
      actual.kind !== expected.kind ||
      actual.size !== expected.size
    )
      throw new StorageRelocationFileFailure(StorageRelocationFileFailureReason.TargetVerification, path.join(manifest.targetRoot, expected.relativePath));
  }
}
