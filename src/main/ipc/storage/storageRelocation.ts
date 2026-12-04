import { type BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';

import { StorageRelocationError, StorageRelocationIpc } from '../../../shared/storage/storageRelocation';
import type { StorageRelocationController } from '../../storage/storageRelocationController';

export function registerStorageRelocationHandlers(deps: {
  getMainWindow: () => BrowserWindow | null;
  getController: () => StorageRelocationController;
}): void {
  const allowed = (event: IpcMainInvokeEvent): boolean => {
    const window = deps.getMainWindow();
    return (
      !!window &&
      !window.isDestroyed() &&
      !event.sender.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame
    );
  };
  for (const channel of [
    StorageRelocationIpc.Status,
    StorageRelocationIpc.Prepare,
    StorageRelocationIpc.Commit,
    StorageRelocationIpc.Discard,
  ]) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      const [planId] = args;
      const hasPlan = args.length === 1 && typeof planId === 'string' &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(planId);
      const validArgs = channel === StorageRelocationIpc.Status ? args.length === 0 || hasPlan
        : channel === StorageRelocationIpc.Prepare ? args.length === 0 : hasPlan;
      if (!allowed(event) || !validArgs)
        return { success: false, code: StorageRelocationError.Unavailable };
      const controller = deps.getController();
      if (channel === StorageRelocationIpc.Status) return controller.status(planId as string | undefined);
      if (channel === StorageRelocationIpc.Prepare) return controller.prepare();
      if (channel === StorageRelocationIpc.Discard) return controller.discard(args[0] as string);
      return controller.commit(args[0] as string);
    });
  }
}
