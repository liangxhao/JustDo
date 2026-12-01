import { type BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';

import { ShortcutIpc } from '../../../shared/app/shortcuts';
import type { ShortcutService } from '../../core/app/shortcutService';
import { enqueueAppConfigUpdate } from '../../data/appConfigUpdateQueue';
import type { SqliteStore } from '../../data/sqliteStore';

export function registerShortcutHandlers({
  getMainWindow,
  getStore,
  service,
}: {
  getMainWindow: () => BrowserWindow | null;
  getStore: () => SqliteStore;
  service: ShortcutService;
}): void {
  let capture: { window: BrowserWindow; stop: () => void } | undefined;

  const getWindow = (event: IpcMainInvokeEvent) => {
    const window = getMainWindow();
    if (
      !window ||
      window.isDestroyed() ||
      event.sender.isDestroyed() ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    ) {
      throw new Error('Shortcut settings require the main application frame.');
    }
    return window;
  };

  ipcMain.handle(ShortcutIpc.GetSettings, event => {
    getWindow(event);
    return service.getSettings();
  });

  ipcMain.handle(ShortcutIpc.SaveSettings, (event, settings: unknown) => {
    getWindow(event);
    return enqueueAppConfigUpdate(async () => {
      getWindow(event);
      return service.save(settings, ({ local, global }) => {
        const store = getStore();
        const current = store.get<Record<string, unknown>>('app_config');
        const change = {
          ...current,
          shortcuts: local,
          globalShortcuts: global,
        };
        store.getDatabase().transaction(() => store.set('app_config', change))();
      });
    });
  });

  ipcMain.handle(ShortcutIpc.BeginCapture, event => {
    const window = getWindow(event);
    if (!window.isFocused() || !service.beginCapture(window)) return false;
    if (capture?.window === window) return true;
    const contents = window.webContents;
    const stop = () => {
      if (capture?.window !== window) return;
      capture = undefined;
      window.off('blur', stop);
      window.off('closed', stop);
      contents.off('render-process-gone', stop);
      contents.off('did-start-navigation', onNavigation);
      service.endCapture(window);
    };
    const onNavigation = (
      details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (details.isMainFrame && !details.isSameDocument) stop();
    };
    capture = { window, stop };
    window.once('blur', stop);
    window.once('closed', stop);
    contents.once('render-process-gone', stop);
    contents.on('did-start-navigation', onNavigation);
    return true;
  });

  ipcMain.handle(ShortcutIpc.EndCapture, event => {
    const window = getWindow(event);
    if (capture?.window === window) capture.stop();
  });
}
