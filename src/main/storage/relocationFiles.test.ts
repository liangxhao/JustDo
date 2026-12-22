import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { BROWSER_PANEL_PARTITION } from '../../shared/browser/browser';
import {
  copyRelocationFiles,
  StorageRelocationFileFailureReason,
} from './relocationFiles';
import { readStorageDirectoryIdentity } from './relocationState';

const fixtures: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of fixtures.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-relocation-files-'));
  fixtures.push(root);
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  const target = path.join(root, 'target');
  fs.mkdirSync(target, { mode: 0o700 });
  return { root, source, target };
}
function file(root: string, name: string, value: string) {
  const destination = path.join(root, name);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, value);
  return destination;
}

test('copies ordinary entries and skips protected top-level directories without modifying the source', async () => {
  const { source, target } = fixture();
  file(source, 'openclaw/state/role.md', 'role fixture');
  file(source, 'account/user.json', 'private fixed fixture');
  file(source, 'outbound-header-proxy/config.json', 'fixed policy');
  file(source, 'outbound-header-proxy/certs/ca.pem', 'certificate fixture');
  file(source, 'repair-mode/configuration-backup.json', 'fixed private backup fixture');
  file(source, 'storage-location.json', 'control fixture');
  fs.mkdirSync(path.join(source, 'empty'));

  await copyRelocationFiles({
    sourceRoot: source,
    targetRoot: target,
  });

  expect(fs.readFileSync(path.join(target, 'openclaw/state/role.md'), 'utf8')).toBe('role fixture');
  expect(fs.readFileSync(path.join(source, 'account/user.json'), 'utf8')).toBe(
    'private fixed fixture',
  );
  expect(fs.existsSync(path.join(target, 'account'))).toBe(false);
  expect(fs.existsSync(path.join(target, 'storage-location.json'))).toBe(false);
  expect(fs.existsSync(path.join(target, 'outbound-header-proxy'))).toBe(false);
  expect(fs.existsSync(path.join(target, 'repair-mode'))).toBe(false);
  expect(fs.readFileSync(path.join(source, 'repair-mode/configuration-backup.json'), 'utf8')).toBe('fixed private backup fixture');
  expect(fs.existsSync(path.join(target, 'empty'))).toBe(true);
  if (process.platform !== 'win32') {
    expect(fs.statSync(target).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(target, 'openclaw')).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(target, 'openclaw/state/role.md')).mode & 0o777).toBe(0o600);
  }
});

test.skipIf(process.platform !== 'win32')('copies distinct NTFS names that JavaScript folds to the same case', async () => {
  const { source, target } = fixture();
  const entries = [['K.md', 'Kelvin sign'], ['k.md', 'Latin letter']] as const;
  for (const [name, bytes] of entries)
    fs.writeFileSync(path.join(source, name), bytes, { flag: 'wx' });

  await copyRelocationFiles({ sourceRoot: source, targetRoot: target });

  for (const [name, bytes] of entries)
    expect(fs.readFileSync(path.join(target, name), 'utf8')).toBe(bytes);
});

test.each(process.platform === 'win32' ? [false, true] : [false])(
  'skips managed browser caches and copies persistent profile data (alternate Windows casing: %s)', async alternateCase => {
  const { root, source, target } = fixture();
  const profile = BROWSER_PANEL_PARTITION.slice('persist:'.length);
  const partition = alternateCase ? `partitions/${profile.toUpperCase()}` : `Partitions/${profile}`;
  const cacheName = alternateCase ? 'code cache' : 'Code Cache';
  const outside = file(root, 'outside/asset', 'outside bytes');
  const cache = path.join(source, partition, cacheName);
  const cookies = `${partition}/Network/Cookies`;
  const offline = `${partition}/Service Worker/CacheStorage/site`;
  const unknown = 'Partitions/unmanaged/Cache/entry';
  file(source, cookies, 'session cookies');
  file(source, offline, 'offline site');
  file(source, unknown, 'unmanaged data');
  fs.symlinkSync(path.dirname(outside), cache, 'junction');

  await copyRelocationFiles({ sourceRoot: source, targetRoot: target });

  expect(fs.existsSync(path.join(target, partition, cacheName))).toBe(false);
  expect(fs.readFileSync(path.join(target, cookies), 'utf8')).toBe('session cookies');
  expect(fs.readFileSync(path.join(target, offline), 'utf8')).toBe('offline site');
  expect(fs.readFileSync(path.join(target, unknown), 'utf8')).toBe('unmanaged data');
  expect(fs.readFileSync(outside, 'utf8')).toBe('outside bytes');
  },
);

test('substitutes only explicit native snapshots and tolerates native-owned heartbeat changes in excluded families', async () => {
  const { root, source, target } = fixture();
  const relative = 'openclaw/Custom/State.sqlite';
  file(source, relative, 'live native database');
  const wal = file(source, `${relative}-wal`, 'live wal');
  file(source, 'openclaw/Custom/config.json', 'static config');
  const snapshot = file(root, 'native-snapshots/state.sqlite', 'verified native snapshot');

  const manifest = await copyRelocationFiles({
    sourceRoot: source,
    targetRoot: target,
    replaceFiles: new Map([[relative, snapshot]]),
    excludeRelativePaths: [`${relative}-wal`],
    onProgress: () => fs.appendFileSync(wal, 'heartbeat'),
  });

  expect(fs.readFileSync(path.join(target, relative), 'utf8')).toBe(
    'verified native snapshot',
  );
  expect(fs.existsSync(path.join(target, `${relative}-wal`))).toBe(false);
  expect(
    manifest.entries.find(entry => entry.relativePath === relative)
      ?.provenance,
  ).toEqual({ snapshotPath: snapshot });
});

test('copies the ordinary file to EOF even when it grows after opening', async () => {
  const { source, target } = fixture();
  const filename = file(source, 'role.md', 'original');
  const edited = 'more bytes by the time the file is opened';
  const open = fsp.open;
  vi.spyOn(fsp, 'open').mockImplementation(async (name, flags, mode) => {
    if (name === path.join(target, 'role.md')) fs.writeFileSync(filename, edited);
    return open(name, flags, mode);
  });
  const onProgress = vi.fn();

  const manifest = await copyRelocationFiles({ sourceRoot: source, targetRoot: target, onProgress });

  expect(fs.readFileSync(path.join(target, 'role.md'), 'utf8')).toBe(edited);
  expect(manifest.entries).toMatchObject([{
    relativePath: 'role.md', size: edited.length, physical: { size: edited.length },
  }]);
  expect(onProgress).toHaveBeenLastCalledWith({
    copiedBytes: edited.length, totalBytes: edited.length, copiedFiles: 1, totalFiles: 1,
  });
});

test.skipIf(process.platform !== 'win32')('copies unchanged bytes when only Windows file metadata changes', async () => {
  const { source, target } = fixture();
  const filename = file(source, 'role.md', 'original');
  const before = fs.statSync(filename, { bigint: true });
  let markedReadOnly = false;
  try {
    await copyRelocationFiles({
      sourceRoot: source,
      targetRoot: target,
      onProgress: () => {
        if (markedReadOnly) return;
        // Initial progress is emitted after the inventory, before the file is opened.
        fs.chmodSync(filename, 0o444);
        markedReadOnly = true;
      },
    });
    const after = fs.statSync(filename, { bigint: true });
    expect(after.ctimeNs).not.toBe(before.ctimeNs);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    expect(fs.readFileSync(path.join(target, 'role.md'), 'utf8')).toBe('original');
  } finally {
    fs.chmodSync(filename, 0o600);
  }
});

test('detects a truncated destination before returning the completed copy', async () => {
  const { source, target } = fixture();
  file(source, 'role.md', 'original');
  const onProgress = vi.fn();
  const opendir = fsp.opendir;
  vi.spyOn(fsp, 'opendir').mockImplementation(async (directory, options) => {
    if (directory === target) {
      expect(onProgress).toHaveBeenLastCalledWith({ copiedBytes: 8, totalBytes: 8, copiedFiles: 1, totalFiles: 1 });
      file(target, 'role.md', 'short');
    }
    return opendir(directory, options);
  });
  await expect(copyRelocationFiles({ sourceRoot: source, targetRoot: target, onProgress })).rejects.toMatchObject({
    reason: StorageRelocationFileFailureReason.TargetVerification,
    path: path.join(target, 'role.md'),
  });
});

test('preserves a destination file created before its exclusive copy starts', async () => {
  const { source, target } = fixture();
  file(source, 'a.txt', 'first');
  file(source, 'b.txt', 'second');

  const open = fsp.open;
  vi.spyOn(fsp, 'open').mockImplementation(async (filename, flags, mode) => {
    if (filename === path.join(target, 'b.txt') && flags === 'wx')
      file(target, 'b.txt', 'preserve existing file');
    return open(filename, flags, mode);
  });
  await expect(copyRelocationFiles({ sourceRoot: source, targetRoot: target }))
    .rejects.toMatchObject({ code: 'EEXIST' });

  expect(fs.readFileSync(path.join(target, 'b.txt'), 'utf8')).toBe('preserve existing file');
  expect(fs.readFileSync(path.join(source, 'b.txt'), 'utf8')).toBe('second');
});

test('rejects an unrelated junction without following it', async () => {
  const { root, source, target } = fixture();
  const outside = file(root, 'outside/data.txt', 'outside');
  fs.symlinkSync(path.dirname(outside), path.join(source, 'linked'), 'junction');
  await expect(copyRelocationFiles({ sourceRoot: source, targetRoot: target })).rejects.toMatchObject({
    reason: StorageRelocationFileFailureReason.UnsupportedEntry,
    path: path.join(source, 'linked'),
  });
});

test('reports progress during a large file copy and uses the actual copy scope for totals', async () => {
  const { source, target } = fixture();
  const largeFile = Buffer.alloc(3 * 1024 * 1024);
  fs.writeFileSync(path.join(source, 'large.sqlite'), largeFile);
  file(source, 'zero-bytes', '');
  file(source, 'backups/excluded.txt', 'not copied');
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 250));
  const onProgress = vi.fn();

  await copyRelocationFiles({ sourceRoot: source, targetRoot: target, onProgress });

  const reports = onProgress.mock.calls.map(([report]) => report);
  expect(reports[0]).toEqual({ copiedBytes: 0, totalBytes: largeFile.length, copiedFiles: 0, totalFiles: 2 });
  expect(reports.some(report => report.copiedBytes > 0 && report.copiedBytes < largeFile.length)).toBe(true);
  expect(reports.at(-1)).toEqual({ copiedBytes: largeFile.length, totalBytes: largeFile.length, copiedFiles: 2, totalFiles: 2 });
});

test('preserves the failing destination path when handle operations emit only a system code', async () => {
  const { source, target } = fixture();
  file(source, 'role.md', 'original');
  const destination = path.join(target, 'role.md');
  const open = fsp.open;
  vi.spyOn(fsp, 'open').mockImplementation(async (filename, flags, mode) => {
    const handle = await open(filename, flags, mode);
    if (filename === destination) vi.spyOn(handle, 'sync').mockRejectedValueOnce(
      Object.assign(new Error('fixture failure'), { code: 'ENOSPC', syscall: 'fsync' }),
    );
    return handle;
  });

  await expect(copyRelocationFiles({ sourceRoot: source, targetRoot: target })).rejects.toMatchObject({
    code: 'ENOSPC', syscall: 'fsync', path: destination,
  });
});

test('keeps the verified transfer scratch separate from copied data', async () => {
  const { source, target } = fixture();
  file(source, 'state.sqlite', 'original');
  const scratch = path.join(target, 'storage-transfer-owned');
  const snapshot = file(scratch, 'snapshots/state.sqlite', 'temporary');
  const targetScratch = { path: scratch, identity: readStorageDirectoryIdentity(scratch) };

  const manifest = await copyRelocationFiles({
    sourceRoot: source, targetRoot: target, targetScratch,
    replaceFiles: new Map([['state.sqlite', snapshot]]),
  });

  expect(manifest.entries.map(entry => entry.relativePath)).toEqual(['state.sqlite']);
  expect(fs.readFileSync(path.join(target, 'state.sqlite'), 'utf8')).toBe('temporary');
  expect(fs.readFileSync(snapshot, 'utf8')).toBe('temporary');
});

test('refuses to skip transfer scratch if it was replaced before verification', async () => {
  const { root, source, target } = fixture();
  file(source, 'role.md', 'original');
  const scratch = path.join(target, 'storage-transfer-owned');
  fs.mkdirSync(scratch);
  const targetScratch = { path: scratch, identity: readStorageDirectoryIdentity(scratch) };
  const onProgress = vi.fn(() => {
    if (onProgress.mock.calls.length === 1) {
      fs.renameSync(scratch, path.join(root, 'original-scratch'));
      fs.mkdirSync(scratch);
    }
  });

  await expect(copyRelocationFiles({ sourceRoot: source, targetRoot: target, targetScratch, onProgress })).rejects.toMatchObject({
    reason: StorageRelocationFileFailureReason.TargetChanged,
    path: scratch,
  });
});

test('copies static hardlinks as independent files on the destination', async () => {
  const { source, target } = fixture();
  const first = 'openclaw/state/extensions/example/notes.txt';
  const second = 'hardlinked-notes.txt';
  fs.linkSync(file(source, first, 'installed bytes'), path.join(source, second));

  await copyRelocationFiles({ sourceRoot: source, targetRoot: target });

  expect(fs.statSync(path.join(source, first)).nlink).toBe(2);
  for (const relative of [first, second]) {
    expect(fs.readFileSync(path.join(target, relative), 'utf8')).toBe('installed bytes');
    expect(fs.statSync(path.join(target, relative)).nlink).toBe(1);
  }
});

test('honors cancellation without publishing a complete manifest or deleting source files', async () => {
  const { source, target } = fixture();
  file(source, 'role.md', 'original');
  const controller = new AbortController();
  controller.abort();
  await expect(
    copyRelocationFiles({ sourceRoot: source, targetRoot: target, signal: controller.signal }),
  ).rejects.toThrow();
  expect(fs.readFileSync(path.join(source, 'role.md'), 'utf8')).toBe('original');
});

test('leaves the top-level upgrade backup on its original drive without inspecting its contents', async () => {
  const { root, source, target } = fixture();
  const outside = path.dirname(file(root, 'runtime/outside.txt', 'runtime'));
  const original = file(source, 'backups/archive.txt', 'archived files');
  file(source, 'account/private.sqlite', 'fixed data');
  fs.symlinkSync(outside, path.join(source, 'backups', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  file(source, 'documents/backups/report.txt', 'ordinary project file');

  await copyRelocationFiles({
    sourceRoot: source,
    targetRoot: target,
    replaceFiles: new Map([
      ['backups/archive.txt', path.join(root, 'unused-snapshot')],
      ['account/private.sqlite', path.join(root, 'unused-fixed-snapshot')],
    ]),
  });

  expect(fs.existsSync(path.join(target, 'backups'))).toBe(false);
  expect(fs.existsSync(path.join(target, 'account'))).toBe(false);
  expect(fs.readFileSync(path.join(target, 'documents/backups/report.txt'), 'utf8')).toBe('ordinary project file');
  expect(fs.readFileSync(original, 'utf8')).toBe('archived files');
});
