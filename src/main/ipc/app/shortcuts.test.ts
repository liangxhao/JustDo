import { EventEmitter } from 'node:events';

import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { beforeEach, expect, test, vi } from 'vitest';

import {
  DEFAULT_GLOBAL_SHORTCUTS,
  DEFAULT_SHORTCUTS,
  ShortcutIpc,
} from '../../../shared/app/shortcuts';
import { ShortcutService } from '../../core/app/shortcutService';
import type { SqliteStore } from '../../data/sqliteStore';
import { registerShortcutHandlers } from './shortcuts';

const handlers = vi.hoisted(
  () => new Map<string, (event: IpcMainInvokeEvent, payload?: unknown) => unknown>(),
);
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: IpcMainInvokeEvent) => unknown) => {
      handlers.set(channel, handler);
    },
  },
}));

beforeEach(() => handlers.clear());

function setup() {
  const register = vi.fn(() => true);
  const unregister = vi.fn();
  const service = new ShortcutService({
    platform: 'win32',
    native: { register, unregister },
    onActivate: vi.fn(),
  });
  service.initialize({ review: 'Ctrl+Alt+R' }, { showApp: 'Ctrl+Shift+K' });
  const current = {
    shortcuts: { experimentalAction: 'Ctrl+Alt+Z', review: 'Ctrl+Alt+R' },
    providers: { keep: true },
  };
  const set = vi.fn();
  const store = {
    get: () => current,
    set,
    getDatabase: () => ({ transaction: (work: () => void) => work }),
  } as unknown as SqliteStore;
  const contents = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
    isFocused: () => true,
  });
  const event = {
    sender: contents,
    senderFrame: contents.mainFrame,
  } as unknown as IpcMainInvokeEvent;
  registerShortcutHandlers({
    getMainWindow: () => window as unknown as BrowserWindow,
    getStore: () => store,
    service,
  });
  return { event, window, contents, set, service, unregister, register };
}

test('rejects non-main frames and persists only a valid shortcut settings change', async () => {
  const { event, set } = setup();
  const saveSettings = handlers.get(ShortcutIpc.SaveSettings)!;
  const getSettings = handlers.get(ShortcutIpc.GetSettings)!;
  const others = { ...event, senderFrame: {} } as IpcMainInvokeEvent;
  const local = { ...DEFAULT_SHORTCUTS, review: '' };
  const global = { ...DEFAULT_GLOBAL_SHORTCUTS, showApp: 'Ctrl+Shift+K' };

  expect(() => getSettings(others)).toThrow('main application frame');
  expect(() => saveSettings(others, { local, global })).toThrow('main application frame');
  expect(await saveSettings(event, { local })).toEqual({ success: false, code: 'invalid' });
  expect(set).not.toHaveBeenCalled();

  expect(await saveSettings(event, { local, global })).toMatchObject({ success: true });
  expect(set).toHaveBeenCalledExactlyOnceWith('app_config', {
    shortcuts: local,
    providers: { keep: true },
    globalShortcuts: global,
  });
});

test('restores native shortcuts when a capture window blurs or navigates', () => {
  const { event, window, contents, register, unregister, service } = setup();
  const beginCapture = handlers.get(ShortcutIpc.BeginCapture)!;
  const endCapture = handlers.get(ShortcutIpc.EndCapture)!;

  expect(beginCapture(event)).toBe(true);
  expect(beginCapture(event)).toBe(true);
  contents.emit('did-start-navigation', { isSameDocument: true, isMainFrame: true });
  expect(register).toHaveBeenCalledTimes(1);
  window.emit('blur');
  endCapture(event);
  expect(unregister).toHaveBeenCalledExactlyOnceWith('Ctrl+Shift+K');
  expect(register).toHaveBeenCalledTimes(2);
  expect(service.getSettings().globalStatus.showApp).toBe('registered');

  beginCapture(event);
  contents.emit('did-start-navigation', { isSameDocument: false, isMainFrame: true });
  expect(register).toHaveBeenCalledTimes(3);
  expect(service.getSettings().globalStatus.showApp).toBe('registered');
  expect(window.listenerCount('blur')).toBe(0);
});
