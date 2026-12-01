import {
  DEFAULT_GLOBAL_SHORTCUTS,
  DEFAULT_SHORTCUTS,
  type ShortcutSaveResult,
} from '@shared/app/shortcuts';
import { afterEach, expect, test, vi } from 'vitest';

import { type AppConfig, defaultConfig } from '@/app/config';
import { ConfigService } from '@/services/config';

afterEach(() => vi.unstubAllGlobals());

test('keeps a newly saved shortcut after an outstanding app config write settles', async () => {
  const ordinaryConfig = Promise.withResolvers<AppConfig>();
  const patchAppConfig = vi.fn(() => ordinaryConfig.promise);
  const local = { ...DEFAULT_SHORTCUTS, search: 'Ctrl+Shift+F' };
  const global = { ...DEFAULT_GLOBAL_SHORTCUTS };
  const saveSettings = vi.fn(async (): Promise<ShortcutSaveResult> => ({
    success: true,
    settings: {
      local,
      global,
      globalStatus: { showApp: 'unset', newChat: 'unset', search: 'unset' },
    },
  }));
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    electron: { shortcuts: { saveSettings }, store: { patchAppConfig } },
  });
  const service = new ConfigService();

  const updatingConfig = service.updateConfig({ language: 'en' });
  const savingShortcuts = service.saveShortcutSettings({ local, global });
  await Promise.resolve();
  expect(patchAppConfig).toHaveBeenCalledWith({ language: 'en' });
  ordinaryConfig.resolve({
    ...defaultConfig,
    language: 'en',
    shortcuts: { ...DEFAULT_SHORTCUTS, oldCustomEntry: 'Alt+X' },
  });
  await Promise.all([updatingConfig, savingShortcuts]);

  expect(service.getConfig().language).toBe('en');
  expect(service.getConfig().shortcuts).toEqual(local);
});

test('keeps committed shortcuts when an older config read returns late', async () => {
  const read = Promise.withResolvers<AppConfig>();
  const local = { ...DEFAULT_SHORTCUTS, search: 'Ctrl+Shift+F' };
  const global = { ...DEFAULT_GLOBAL_SHORTCUTS };
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    electron: {
      shortcuts: {
        saveSettings: async (): Promise<ShortcutSaveResult> => ({
          success: true,
          settings: {
            local,
            global,
            globalStatus: { showApp: 'unset', newChat: 'unset', search: 'unset' },
          },
        }),
      },
      store: {
        get: () => read.promise,
        patchAppConfig: async () => defaultConfig,
      },
    },
  });
  const service = new ConfigService();

  const reload = service.reloadFromStore();
  await service.saveShortcutSettings({ local, global });
  read.resolve({ ...defaultConfig, language: 'en', shortcuts: DEFAULT_SHORTCUTS });
  await reload;

  expect(service.getConfig().language).toBe('en');
  expect(service.getConfig().shortcuts).toEqual(local);
});

test('initializes bindings from the current shortcut fields and fills unset values', async () => {
  vi.stubGlobal('window', {
    electron: {
      store: {
        get: async () => ({
          ...defaultConfig,
          shortcuts: {
            newChat: '',
            search: 'Ctrl+Shift+F',
            terminal: 'Control+T',
            unusedAction: 'Alt+M',
          },
        }),
        patchAppConfig: async () => defaultConfig,
      },
    },
  });
  const service = new ConfigService();

  await service.init();

  expect(service.getConfig().shortcuts).toEqual({
    ...DEFAULT_SHORTCUTS,
    newChat: '',
    search: 'Ctrl+Shift+F',
  });
});
