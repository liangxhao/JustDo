import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  StorageMaintenancePhase,
  type StorageMaintenanceStatus,
  StorageRelocationIpc,
} from '../../shared/storage/storageRelocation';
import { StorageProcessesStillRunningError } from './relocationProcessRetirement';
import { runStorageMaintenance } from './storageMaintenance';
import { StorageStartupFailure } from './storageStartupFailure';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  handle: vi.fn(),
  frame: { url: 'http://127.0.0.1/maintenance' },
  retire: vi.fn(),
  forcedRetire: vi.fn(),
  execute: vi.fn(),
  findLockers: vi.fn(),
  journal: vi.fn(),
  locator: vi.fn(),
  cancelRelocation: vi.fn(),
  relaunch: vi.fn(),
  exit: vi.fn(),
  removeMenu: vi.fn(),
}));

const contents = {
  mainFrame: mocks.frame,
  send: mocks.send,
  setWindowOpenHandler: () => {},
  on: () => {},
};
vi.mock('electron', () => ({
  app: {
    whenReady: async () => {},
    getAppPath: () => 'app',
    getPath: () => 'app.exe',
    relaunch: mocks.relaunch,
    exit: mocks.exit,
    getAppMetrics: () => [{ pid: 3200 }],
    getSystemLocale: () => 'zh-CN',
  },
  ipcMain: { handle: mocks.handle },
  BrowserWindow: class {
    webContents = contents;
    removeMenu = mocks.removeMenu;
    isDestroyed() { return false; }
    async loadURL() {}
    on() {}
  },
}));

vi.mock('../core/window/renderer/applicationRendererHost', () => ({
  startApplicationRendererHost: async () => ({ url: mocks.frame.url }),
}));
vi.mock('../core/filesystem/windowsFileLockDiagnostics', () => ({
  findWindowsLockingProcesses: mocks.findLockers,
}));
vi.mock('./relocationProcessRetirement', async importOriginal => ({
  ...await importOriginal<typeof import('./relocationProcessRetirement')>(),
  assertStorageProcessesRetired: mocks.retire,
  waitForForcedStorageRetirement: mocks.forcedRetire,
}));
vi.mock('./relocationState', async importOriginal => ({
  ...await importOriginal<typeof import('./relocationState')>(),
  readRelocationJournal: mocks.journal,
  readStorageLocator: mocks.locator,
  cancelRelocation: mocks.cancelRelocation,
}));
vi.mock('./relocationTransaction', () => ({ executeStorageRelocation: mocks.execute }));

const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
let root: string;
let sourceRoot: string;
let targetRoot: string;
beforeEach(() => {
  vi.resetAllMocks();
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'storage-lock-test-')));
  sourceRoot = path.join(root, 'source');
  targetRoot = path.join(root, 'target');
  fs.mkdirSync(sourceRoot);
  fs.mkdirSync(targetRoot);
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: root });
  mocks.journal.mockReturnValue({
    transactionId: 'request-id',
    profileId: 'profile-id',
    sourceRoot,
    targetRoot,
    sourceRootId: 'source-id',
    targetRootId: 'target-id',
    sourceRevision: 1,
    sourceProcesses: [{ pid: 45, creationTime: 1 }],
    cleanShutdown: { processes: [{ pid: 45, creationTime: 1 }] },
  });
  mocks.locator.mockReturnValue({
    activeRoot: sourceRoot, profileId: 'profile-id', activeRootId: 'source-id', revision: 1,
  });
});
afterEach(() => {
  if (resourcesPath) Object.defineProperty(process, 'resourcesPath', resourcesPath);
  else Reflect.deleteProperty(process, 'resourcesPath');
  fs.rmSync(root, { recursive: true, force: true });
});

function lastStatus() {
  return mocks.send.mock.lastCall?.[1] as StorageMaintenanceStatus | undefined;
}

test('identifies exact file users and marks the maintenance app separately', async () => {
  const filename = path.join(sourceRoot, 'history.sqlite');
  fs.writeFileSync(filename, '');
  mocks.execute.mockRejectedValue(Object.assign(new Error('private native text'), {
    code: 'EBUSY', path: filename,
  }));
  let report!: (value: unknown) => void;
  mocks.findLockers.mockReturnValue(new Promise(resolve => { report = resolve; }));

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });
  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    errorPath: filename,
    blocking: { kind: 'file', checking: true, processes: [] },
    canRetry: false,
    canCancel: true,
  }));
  expect(mocks.findLockers).toHaveBeenCalledExactlyOnceWith(filename, {
    exact: true, signal: expect.any(AbortSignal),
  });

  report({ available: true, processes: [{ name: 'Backup App', pid: 1234 }, { name: 'node', pid: 3200 }] });

  await vi.waitFor(() => expect(mocks.send.mock.lastCall).toEqual([
    StorageRelocationIpc.MaintenanceChanged,
    expect.objectContaining({
      errorPath: filename,
      canRetry: false,
      canCancel: true,
      blocking: {
        kind: 'file',
        processes: [
          { name: 'Backup App', pid: 1234, appOwned: false },
          { name: 'node', pid: 3200, appOwned: true },
        ],
      },
    }),
  ]));
  expect(JSON.stringify(lastStatus())).not.toContain('private native text');
});

test('starts offline copy after the forced handoff only once the old processes have exited', async () => {
  const processes = [{ pid: 45, creationTime: 1 }];
  const retired = Promise.withResolvers<void>();
  const copying = Promise.withResolvers<void>();
  const cleaned = Promise.withResolvers<void>();
  mocks.journal.mockReturnValue({
    ...mocks.journal(), cleanShutdown: undefined, forcedShutdown: { processes },
  });
  mocks.forcedRetire.mockReturnValue(retired.promise);
  mocks.execute.mockImplementation(async ({ onPhase }) => {
    onPhase(StorageMaintenancePhase.CopyingData);
    await copying.promise;
    onPhase(StorageMaintenancePhase.SwitchingLocation);
    await cleaned.promise;
  });

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });
  expect(mocks.forcedRetire).toHaveBeenCalledExactlyOnceWith(processes);
  expect(mocks.execute).not.toHaveBeenCalled();
  expect(mocks.removeMenu).toHaveBeenCalledOnce();
  expect(lastStatus()?.phase).toBe(StorageMaintenancePhase.RetiringProcesses);

  retired.resolve();
  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    phase: StorageMaintenancePhase.CopyingData, canCancel: true,
  }));
  mocks.send.mockImplementationOnce(() => { throw new Error('Renderer is unavailable.'); });
  copying.resolve();
  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    phase: StorageMaintenancePhase.SwitchingLocation, canCancel: false,
  }));
  expect(mocks.relaunch).not.toHaveBeenCalled();
  cleaned.resolve();
  await vi.waitFor(() => expect(mocks.relaunch).toHaveBeenCalledOnce());
});

test('checks interrupted shutdown again and restores the original folder only after retirement', async () => {
  mocks.journal.mockReturnValue({
    transactionId: 'request-id', sourceRoot, targetRoot, profileId: 'profile-id',
    sourceRootId: 'root-id', sourceRevision: 1, sourceProcesses: [{ pid: 45, creationTime: 1 }],
  });
  mocks.locator.mockReturnValue({
    activeRoot: sourceRoot, profileId: 'profile-id', activeRootId: 'root-id', revision: 1,
  });
  mocks.retire.mockRejectedValueOnce(new StorageProcessesStillRunningError([{ pid: 45, name: 'JustDo' }]));

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });

  expect(mocks.execute).not.toHaveBeenCalled();
  expect(mocks.findLockers).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    error: 'shutdown-incomplete',
    canRetry: true,
    canCancel: false,
    blocking: { kind: 'retirement', processes: [{ pid: 45, name: 'JustDo', appOwned: true }] },
  }));
  const handler = (channel: string) => mocks.handle.mock.calls.find(([name]) => name === channel)?.[1];
  const event = { sender: contents, senderFrame: mocks.frame };
  await handler(StorageRelocationIpc.MaintenanceRetry)(event);

  expect(lastStatus()).toMatchObject({ error: 'shutdown-incomplete', canRetry: false, canCancel: true });
  expect(mocks.execute).not.toHaveBeenCalled();
  await handler(StorageRelocationIpc.MaintenanceCancel)(event);
  expect(mocks.cancelRelocation).toHaveBeenCalledExactlyOnceWith(sourceRoot, 'request-id');
  expect(mocks.relaunch).toHaveBeenCalledOnce();
});

test('does not query a busy path outside the migration roots', async () => {
  const filename = path.join(root, 'outside.txt');
  fs.writeFileSync(filename, '');
  mocks.execute.mockRejectedValue(Object.assign(new Error('busy'), { code: 'EBUSY', path: filename }));

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });
  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    blocking: { kind: 'file', processes: [] },
    canRetry: false,
    canCancel: true,
  }));

  expect(mocks.findLockers).not.toHaveBeenCalled();
  expect(lastStatus()?.errorPath).toBeUndefined();
});

test('also identifies an exact locked item when opening the saved data path fails', async () => {
  const filename = path.join(sourceRoot, 'storage-root.json');
  fs.writeFileSync(filename, '');
  mocks.findLockers.mockResolvedValue({ available: true, processes: [{ name: 'Sync App', pid: 3210 }] });
  const cause = Object.assign(new Error('private text'), { code: 'EACCES', path: filename });

  await runStorageMaintenance({
    bootstrapRoot: targetRoot,
    initialError: new StorageStartupFailure('data', sourceRoot, cause),
  });

  expect(mocks.execute).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    error: 'unavailable', dataPath: sourceRoot, errorPath: filename, canRetry: true,
    blocking: { kind: 'file', processes: [{ name: 'Sync App', pid: 3210, appOwned: false }] },
  }));
});

test('returns to the original location without waiting for optional lock diagnostics', async () => {
  const filename = path.join(sourceRoot, 'locked.sqlite');
  fs.writeFileSync(filename, '');
  const diagnostic = Promise.withResolvers<unknown>();
  mocks.execute.mockRejectedValue(Object.assign(new Error('File is busy'), { code: 'EBUSY', path: filename }));
  mocks.findLockers.mockReturnValue(diagnostic.promise);

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });
  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    canCancel: true, blocking: { kind: 'file', checking: true },
  }));
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === StorageRelocationIpc.MaintenanceCancel)?.[1];
  await handler({ sender: contents, senderFrame: mocks.frame });
  expect(mocks.cancelRelocation).toHaveBeenCalledExactlyOnceWith(sourceRoot, 'request-id');
  expect(mocks.relaunch).toHaveBeenCalledOnce();

  diagnostic.resolve({ available: true, processes: [{ name: 'Sync App', pid: 3210 }] });
  await diagnostic.promise;
  expect(lastStatus()?.blocking?.processes).toEqual([]);
});

test('preserves the permission reason when no file user can be identified', async () => {
  const filename = path.join(targetRoot, 'protected.txt');
  fs.writeFileSync(filename, '');
  mocks.execute.mockRejectedValue(Object.assign(new Error('private text'), { code: 'EPERM', path: filename }));
  mocks.findLockers.mockResolvedValue({ available: false, processes: [] });

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });

  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    errorPath: filename,
    errorDetail: expect.stringContaining('(EPERM)'),
    blocking: undefined,
    canRetry: false,
    canCancel: true,
  }));
});

test('admits an exact item in temporary storage created by this attempt', async () => {
  const scratch = path.join(root, 'storage-snapshot');
  fs.mkdirSync(scratch);
  const filename = path.join(scratch, '0.sqlite');
  fs.writeFileSync(filename, '');
  mocks.execute.mockImplementationOnce(async ({ onTemporaryDirectory }) => {
    onTemporaryDirectory(scratch);
    throw Object.assign(new Error('busy'), { code: 'EBUSY', path: filename });
  });
  mocks.findLockers.mockResolvedValue({ available: true, processes: [{ name: 'Backup App', pid: 1234 }] });

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });

  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    errorPath: filename,
    blocking: { kind: 'file', processes: [{ name: 'Backup App', pid: 1234, appOwned: false }] },
  }));
});

test('shows disk space failure and returns to the unchanged source without retrying the partial target', async () => {
  const filename = path.join(targetRoot, 'large-data.bin');
  const copyProgress = { copiedBytes: 1, totalBytes: 2, copiedFiles: 0, totalFiles: 1 };
  mocks.execute.mockImplementationOnce(async ({ onPhase, onCopyProgress }) => {
    onPhase(StorageMaintenancePhase.CopyingData);
    onCopyProgress(copyProgress);
    throw Object.assign(new Error('Private native text'), { code: 'ENOSPC', path: filename });
  });
  const event = { sender: contents, senderFrame: mocks.frame };

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });
  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    dataPath: sourceRoot,
    targetPath: targetRoot,
    phase: StorageMaintenancePhase.CopyingData,
    copyProgress,
    errorPath: filename,
    errorDetail: expect.stringContaining('(ENOSPC)'),
    canRetry: false,
    canCancel: true,
  }));
  const handler = (channel: string) => mocks.handle.mock.calls.find(call => call[0] === channel)![1];

  await handler(StorageRelocationIpc.MaintenanceRetry)(event);
  await handler(StorageRelocationIpc.MaintenanceCancel)(event);

  expect(mocks.execute).toHaveBeenCalledOnce();
  expect(mocks.cancelRelocation).toHaveBeenCalledExactlyOnceWith(sourceRoot, 'request-id');
  expect(mocks.relaunch).toHaveBeenCalledOnce();
  expect(mocks.exit).toHaveBeenCalledExactlyOnceWith(0);
});

test('reports a failed completion record while keeping the destination active', async () => {
  mocks.execute.mockImplementationOnce(async ({ onPhase }) => {
    onPhase(StorageMaintenancePhase.SwitchingLocation);
    mocks.locator.mockReturnValue({
      activeRoot: targetRoot, profileId: 'profile-id', activeRootId: 'target-id', revision: 2,
    });
    onPhase(StorageMaintenancePhase.CleaningSource);
    throw new Error('Private completion details');
  });

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });

  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    phase: StorageMaintenancePhase.CleaningSource,
    dataPath: targetRoot,
    destinationActive: true,
    canRetry: true,
    canCancel: false,
    errorDetail: expect.stringContaining('迁移完成记录'),
  }));
  expect(JSON.stringify(lastStatus())).not.toContain('Private completion details');
  expect(mocks.relaunch).not.toHaveBeenCalled();
});

test('fences returning to the original folder while a new migration worker might still be running', async () => {
  mocks.execute.mockRejectedValue(Object.assign(new Error('Unconfirmed worker'), {
    code: 'retirement-unconfirmed',
  }));

  await runStorageMaintenance({ bootstrapRoot: sourceRoot });

  await vi.waitFor(() => expect(lastStatus()).toMatchObject({
    errorDetail: expect.stringContaining('无法确认迁移进程已退出'),
    canRetry: false,
    canCancel: false,
  }));
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === StorageRelocationIpc.MaintenanceCancel)?.[1];
  await handler({ sender: contents, senderFrame: mocks.frame });

  expect(mocks.cancelRelocation).not.toHaveBeenCalled();
  expect(mocks.relaunch).not.toHaveBeenCalled();
});
