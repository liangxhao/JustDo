import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { expect, test, vi } from 'vitest';

import {
  type BundledPythonCleanupResult,
  MemoryManagementIpc,
  type MemorySnapshot,
  WorkingSetCleanupScope,
} from '../../../shared/app/memoryManagement';
import { registerMemoryManagementHandlers } from './memoryManagement';

const { handlers, collectMemorySnapshot, stopBundledPython, trimManagedWorkingSets } = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>(),
  collectMemorySnapshot: vi.fn(),
  stopBundledPython: vi.fn(),
  trimManagedWorkingSets: vi.fn(),
}));
vi.mock('electron', () => ({ ipcMain: { handle: handlers.set.bind(handlers) } }));
vi.mock('../../core/runtime/memorySnapshot', () => ({ collectMemorySnapshot, stopBundledPython, trimManagedWorkingSets }));

test('samples once for concurrent reads from the current main frame', async () => {
  const mainFrame = {};
  const sender = { mainFrame, isDestroyed: () => false };
  const window = { webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  const pending = Promise.withResolvers<MemorySnapshot>();
  collectMemorySnapshot.mockReturnValueOnce(pending.promise);
  registerMemoryManagementHandlers({
    getMainWindow: () => window,
    getManager: () => null,
    isQuitting: () => false,
  });
  const snapshot = handlers.get(MemoryManagementIpc.Snapshot)!;

  expect(() => snapshot({ ...event, senderFrame: null })).toThrow();
  expect(() => snapshot(event, 123)).toThrow();
  expect(collectMemorySnapshot).not.toHaveBeenCalled();

  const first = snapshot(event);
  const second = snapshot(event);
  const sampled: MemorySnapshot = {
    desktop: { count: 3, workingSetBytes: 200 },
    engineProcessPresent: false,
    engine: null,
  };
  pending.resolve(sampled);
  await expect(Promise.all([first, second])).resolves.toEqual([sampled, sampled]);
  expect(collectMemorySnapshot).toHaveBeenCalledOnce();
});

test('only the main frame can end bundled Python and the caller cannot pass a process ID', async () => {
  const mainFrame = {};
  const sender = { mainFrame, isDestroyed: () => false };
  const window = { webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  const pending = Promise.withResolvers<BundledPythonCleanupResult>();
  stopBundledPython.mockReturnValueOnce(pending.promise);
  registerMemoryManagementHandlers({
    getMainWindow: () => window,
    getManager: () => null,
    isQuitting: () => false,
  });
  const stop = handlers.get(MemoryManagementIpc.StopBundledPython)!;
  expect(() => stop({ ...event, senderFrame: null })).toThrow();
  expect(() => stop(event, 123)).toThrow();
  expect(stopBundledPython).not.toHaveBeenCalled();

  const first = stop(event);
  const second = stop(event);
  pending.resolve({ stopped: 1, remaining: 0 });
  await expect(Promise.all([first, second])).resolves.toEqual([
    { stopped: 1, remaining: 0 },
    { stopped: 1, remaining: 0 },
  ]);
  expect(stopBundledPython).toHaveBeenCalledExactlyOnceWith(null);
});

test('lets the current main frame trim a managed group by scope', async () => {
  const mainFrame = {};
  const sender = { mainFrame, isDestroyed: () => false };
  const window = { webContents: sender, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  trimManagedWorkingSets.mockResolvedValueOnce({ accepted: 2, failed: 1 });
  registerMemoryManagementHandlers({
    getMainWindow: () => window,
    getManager: () => null,
    isQuitting: () => false,
  });
  const trim = handlers.get(MemoryManagementIpc.TrimWorkingSets)!;

  expect(() => trim({ ...event, senderFrame: null }, WorkingSetCleanupScope.Children)).toThrow();
  expect(() => trim(event)).toThrow();
  expect(() => trim(event, 123)).toThrow();
  expect(() => trim(event, WorkingSetCleanupScope.Node, 123)).toThrow();
  await expect(trim(event, WorkingSetCleanupScope.Children)).resolves.toEqual({ accepted: 2, failed: 1 });
  expect(trimManagedWorkingSets).toHaveBeenCalledExactlyOnceWith(null, WorkingSetCleanupScope.Children);
});
