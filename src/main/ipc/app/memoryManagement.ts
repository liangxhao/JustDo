import { type BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';

import {
  type BundledPythonCleanupResult,
  MemoryManagementIpc,
  type MemorySnapshot,
  WorkingSetCleanupScope,
} from '../../../shared/app/memoryManagement';
import { collectMemorySnapshot, stopBundledPython, trimManagedWorkingSets } from '../../core/runtime/memorySnapshot';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';

type MemoryManagementOptions = {
  getMainWindow: () => BrowserWindow | null;
  getManager: () => OpenClawEngineManager | null;
  isQuitting: () => boolean;
};

export function registerMemoryManagementHandlers(options: MemoryManagementOptions): void {
  let snapshot: Promise<MemorySnapshot> | undefined;
  let bundledPythonCleanup: Promise<BundledPythonCleanupResult> | undefined;

  const assertMainFrame = (event: IpcMainInvokeEvent) => {
    const window = options.getMainWindow();
    if (
      !window ||
      window.isDestroyed() ||
      event.sender.isDestroyed() ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      throw new Error('Invalid memory management request.');
    if (options.isQuitting()) throw new Error('Application is shutting down.');
  };

  ipcMain.handle(MemoryManagementIpc.Snapshot, (event, ...args: unknown[]) => {
    assertMainFrame(event);
    if (args.length) throw new Error('Invalid memory management request.');
    snapshot ??= collectMemorySnapshot(options.getManager()).finally(() => {
      snapshot = undefined;
    });
    return snapshot;
  });

  ipcMain.handle(MemoryManagementIpc.StopBundledPython, (event, ...args: unknown[]) => {
    assertMainFrame(event);
    if (args.length) throw new Error('Invalid memory management request.');
    bundledPythonCleanup ??= stopBundledPython(options.getManager()).finally(() => {
      bundledPythonCleanup = undefined;
    });
    return bundledPythonCleanup;
  });

  ipcMain.handle(MemoryManagementIpc.TrimWorkingSets, (event, ...args: unknown[]) => {
    assertMainFrame(event);
    const [scope] = args;
    if (args.length !== 1 || (
      scope !== WorkingSetCleanupScope.Node &&
      scope !== WorkingSetCleanupScope.Other &&
      scope !== WorkingSetCleanupScope.Children
    )) {
      throw new Error('Invalid working set cleanup scope.');
    }
    return trimManagedWorkingSets(options.getManager(), scope);
  });
}
