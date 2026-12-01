import { expect, test, vi } from 'vitest';

import {
  DEFAULT_GLOBAL_SHORTCUTS,
  DEFAULT_SHORTCUTS,
  formatShortcutInput,
  resolveAppShortcut,
  toGlobalAccelerator,
  validateShortcutSettings,
} from '../../../shared/app/shortcuts';
import { ShortcutService } from './shortcutService';

function createService(platform = 'win32') {
  const callbacks = new Map<string, () => void>();
  const occupied = new Set<string>();
  const register = vi.fn((accelerator: string, activate: () => void) => {
    if (occupied.has(accelerator) || callbacks.has(accelerator)) return false;
    callbacks.set(accelerator, activate);
    return true;
  });
  const unregister = vi.fn((accelerator: string) => callbacks.delete(accelerator));
  const onActivate = vi.fn();
  const service = new ShortcutService({ platform, native: { register, unregister }, onActivate });
  return { service, register, unregister, callbacks, occupied, onActivate };
}

test('loads canonical saved bindings and defaults malformed values without blocking valid registrations', () => {
  const { service, occupied, callbacks, onActivate } = createService();
  occupied.add('Ctrl+Shift+S');
  service.initialize(
    { sideChat: '', files: 'Control+J', terminal: 'Alt+F1', sendMessage: 'Return' },
    {
      showApp: 'Ctrl+Shift+M',
      search: 'Ctrl+Shift+S',
      newChat: 'CmdOrCtrl+Shift+K',
    },
  );

  callbacks.get('Ctrl+Shift+M')?.();

  expect(onActivate).toHaveBeenCalledOnce();
  expect(onActivate).toHaveBeenCalledWith('showApp');
  expect(service.getSettings()).toEqual({
    local: { ...DEFAULT_SHORTCUTS, sideChat: '', terminal: 'Alt+F1' },
    global: { showApp: 'Ctrl+Shift+M', search: 'Ctrl+Shift+S', newChat: null },
    globalStatus: { showApp: 'registered', search: 'unavailable', newChat: 'unset' },
  });
});

test('keeps a saved system shortcut from taking over an application binding at startup', () => {
  const { service, register } = createService();

  service.initialize(undefined, { showApp: 'Ctrl+F' });

  expect(service.getSettings()).toMatchObject({
    local: { search: 'Ctrl+F' },
    globalStatus: { showApp: 'unavailable' },
  });
  expect(register).not.toHaveBeenCalled();
});

test('fills only unused local defaults after reserving saved bindings and the platform send key', () => {
  const { service } = createService('darwin');

  service.initialize(
    {
      newChat: 'Ctrl+F',
      search: 'Control+S',
      terminal: 'Cmd+Enter',
      sendMessage: 'Ctrl+Enter',
    },
    undefined,
  );

  expect(service.getSettings().local).toMatchObject({
    newChat: 'Ctrl+F',
    search: '',
    terminal: DEFAULT_SHORTCUTS.terminal,
    sendMessage: 'Ctrl+Enter',
  });

  const duplicate = {
    local: { ...DEFAULT_SHORTCUTS, newChat: 'Ctrl+F' },
    global: DEFAULT_GLOBAL_SHORTCUTS,
  };
  expect(service.save(duplicate, vi.fn())).toMatchObject({
    success: false,
    code: 'duplicate',
    action: 'newChat',
    conflictingAction: 'search',
  });
});

test('keeps the running configuration if a replacement cannot be registered or saved', () => {
  const { service, occupied, callbacks, onActivate } = createService();
  service.initialize(undefined, { showApp: 'Ctrl+Shift+M' });
  const previous = service.getSettings();
  const persist = vi.fn();
  occupied.add('Ctrl+Shift+K');
  const next = {
    local: { ...DEFAULT_SHORTCUTS, terminal: 'Ctrl+Shift+T' },
    global: { showApp: 'Ctrl+Shift+H', newChat: 'Ctrl+Shift+K', search: null },
  };

  expect(service.save(next, persist)).toEqual({
    success: false,
    code: 'unavailable',
    scope: 'global',
    action: 'newChat',
  });
  expect(persist).not.toHaveBeenCalled();
  expect([...callbacks.keys()]).toEqual(['Ctrl+Shift+M']);

  occupied.clear();
  persist.mockImplementation(() => {
    callbacks.get('Ctrl+Shift+H')?.();
    callbacks.get('Ctrl+Shift+M')?.();
    throw new Error('Cannot write');
  });
  expect(service.save(next, persist)).toEqual({ success: false, code: 'io' });
  expect(service.getSettings()).toEqual(previous);
  expect([...callbacks.keys()]).toEqual(['Ctrl+Shift+M']);
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('showApp');
});

test('applies a new key and reassigns keys it already owns after persistence', () => {
  const { service, callbacks, register, unregister, onActivate } = createService();
  service.initialize(undefined, { showApp: 'Ctrl+Shift+M', search: 'Ctrl+Shift+K' });
  register.mockClear();
  const persist = vi.fn();
  const next = {
    local: { ...DEFAULT_SHORTCUTS },
    global: { showApp: 'Ctrl+Shift+K', newChat: 'Ctrl+Shift+M', search: 'Ctrl+Shift+H' },
  };

  const result = service.save(next, persist);
  callbacks.get('Ctrl+Shift+K')?.();
  callbacks.get('Ctrl+Shift+M')?.();
  callbacks.get('Ctrl+Shift+H')?.();

  expect(result).toMatchObject({ success: true, settings: { global: next.global } });
  expect(persist).toHaveBeenCalledExactlyOnceWith(next);
  expect(register).toHaveBeenCalledExactlyOnceWith('Ctrl+Shift+H', expect.any(Function));
  expect(unregister).not.toHaveBeenCalled();
  expect(onActivate.mock.calls).toEqual([['showApp'], ['newChat'], ['search']]);
});

test('releases owned shortcuts during capture and reports a binding acquired by another app', () => {
  const { service, occupied, callbacks, onActivate, register } = createService();
  service.initialize(undefined, { showApp: 'Ctrl+Shift+M', newChat: 'Ctrl+Shift+H' });
  const owner = {};
  const other = {};

  expect(service.beginCapture(owner)).toBe(true);
  expect(service.beginCapture(other)).toBe(false);
  service.endCapture(other);
  expect(callbacks.size).toBe(0);
  occupied.add('Ctrl+Shift+M');
  service.endCapture(owner);
  callbacks.get('Ctrl+Shift+H')?.();

  expect(service.getSettings().globalStatus).toEqual({
    showApp: 'unavailable',
    newChat: 'registered',
    search: 'unset',
  });
  expect(onActivate).toHaveBeenCalledExactlyOnceWith('newChat');
  service.dispose();
  expect(callbacks.size).toBe(0);
  expect(register).toHaveBeenCalledTimes(4);
});

test('rejects ineffective or conflicting hotkeys without registering them', () => {
  const { service, register } = createService();
  const draft = { local: { ...DEFAULT_SHORTCUTS }, global: { ...DEFAULT_GLOBAL_SHORTCUTS } };
  const persist = vi.fn();

  expect(
    service.save({ ...draft, global: { ...draft.global, showApp: 'Ctrl+N' } }, persist),
  ).toEqual({
    success: false,
    code: 'duplicate',
    scope: 'global',
    action: 'showApp',
    conflictingScope: 'local',
    conflictingAction: 'newChat',
  });
  expect(
    service.save({ ...draft, global: { ...draft.global, showApp: 'Cmd+Alt+M' } }, persist),
  ).toMatchObject({ success: false, code: 'invalid', action: 'showApp' });
  expect(
    service.save({ ...draft, local: { ...draft.local, terminal: 'Ctrl+X+T' } }, persist),
  ).toMatchObject({ success: false, code: 'invalid', action: 'terminal' });
  expect(register).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});

test('keeps application bindings editable where system-wide bindings are unsupported', () => {
  const { service, register } = createService('linux');
  const global = { ...DEFAULT_GLOBAL_SHORTCUTS, showApp: 'Ctrl+Shift+M' };
  service.initialize(undefined, global);
  const persist = vi.fn();

  expect(
    service.save(
      { local: { ...DEFAULT_SHORTCUTS, review: '' }, global: service.getSettings().global },
      persist,
    ),
  ).toMatchObject({
    success: true,
    settings: { global: DEFAULT_GLOBAL_SHORTCUTS, globalStatus: { showApp: 'unset' } },
  });
  expect(
    service.save(
      {
        local: { ...DEFAULT_SHORTCUTS, review: '' },
        global: { ...global, showApp: 'Ctrl+Shift+K' },
      },
      persist,
    ),
  ).toMatchObject({ success: false, code: 'unsupported', action: 'showApp' });
  expect(register).not.toHaveBeenCalled();
});

test('coalesces native repeats until the key has been quiet', () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  try {
    const { service, callbacks, onActivate } = createService();
    service.initialize(undefined, { newChat: 'Ctrl+Shift+M' });
    const press = callbacks.get('Ctrl+Shift+M')!;

    press();
    vi.advanceTimersByTime(1_000);
    press();
    vi.advanceTimersByTime(33);
    press();
    expect(onActivate).toHaveBeenCalledExactlyOnceWith('newChat');

    vi.advanceTimersByTime(1_200);
    press();
    expect(onActivate.mock.calls).toEqual([['newChat'], ['newChat']]);
  } finally {
    vi.useRealTimers();
  }
});

test('detects equivalent native punctuation and the macOS composer shortcut', () => {
  expect(toGlobalAccelerator('Ctrl+Shift+=')).toBe('Ctrl+Shift+Plus');
  const draft = {
    local: { ...DEFAULT_SHORTCUTS, terminal: 'Cmd+Enter', sendMessage: 'Ctrl+Enter' },
    global: { ...DEFAULT_GLOBAL_SHORTCUTS },
  };

  expect(validateShortcutSettings(draft, 'darwin')).toMatchObject({
    code: 'duplicate',
    action: 'terminal',
    conflictingAction: 'sendMessage',
  });
});

test.each(['Control+J', 'CmdOrCtrl+K', 'Ctrl+ArrowUp', 'Shift+Ctrl+K', 'Ctrl+Ctrl+K'])(
  'rejects a noncanonical persisted chord %s on save',
  terminal => {
    const local = { ...DEFAULT_SHORTCUTS, terminal };
    expect(validateShortcutSettings({ local, global: DEFAULT_GLOBAL_SHORTCUTS }, 'win32')).toEqual({
      code: 'invalid',
      scope: 'local',
      action: 'terminal',
    });
  },
);

test.each(['Ctrl+Alt+Q', 'Ctrl+Alt+Space', 'Ctrl+Alt+Shift+!'])(
  'leaves AltGr typing available across Windows apps for %s',
  showApp => {
    const { service, register } = createService();
    const draft = { local: DEFAULT_SHORTCUTS, global: { ...DEFAULT_GLOBAL_SHORTCUTS, showApp } };
    expect(service.save(draft, vi.fn())).toEqual({
      success: false,
      code: 'altGraph',
      scope: 'global',
      action: 'showApp',
    });
    expect(register).not.toHaveBeenCalled();
  },
);

test('accepts Ctrl+Alt navigation and function keys for system shortcuts', () => {
  const { service, callbacks } = createService();
  const draft = {
    local: { ...DEFAULT_SHORTCUTS, terminal: 'Ctrl+Alt+Q' },
    global: { ...DEFAULT_GLOBAL_SHORTCUTS, showApp: 'Ctrl+Alt+F9', search: 'Ctrl+Alt+Left' },
  };

  expect(service.save(draft, vi.fn())).toMatchObject({ success: true });
  expect([...callbacks.keys()]).toEqual(['Ctrl+Alt+F9', 'Ctrl+Alt+Left']);
});

test('excludes punctuation that Electron would register with a different Shift modifier', () => {
  const input = { key: '+', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false };
  const binding = formatShortcutInput(input)!;
  const local = { ...DEFAULT_SHORTCUTS, files: binding };

  expect(resolveAppShortcut(input, local)).toBe('files');
  expect(toGlobalAccelerator(binding)).toBeNull();
});

test.each(['ä', 'ß', 'İ'])('records and dispatches a printable local key %s', key => {
  const input = { key, altKey: true, ctrlKey: false, shiftKey: false, metaKey: false };
  const recorded = formatShortcutInput(input);
  expect(recorded).toBe(`Alt+${key}`);
  const local = { ...DEFAULT_SHORTCUTS, terminal: recorded! };

  expect(
    validateShortcutSettings({ local, global: DEFAULT_GLOBAL_SHORTCUTS }, 'darwin'),
  ).toBeNull();
  expect(resolveAppShortcut(input, local)).toBe('terminal');
  expect(toGlobalAccelerator(recorded!)).toBeNull();
});

test.each(['\u200d', '\u115f'])('rejects invisible input %j as a local shortcut key', key => {
  const input = { key, altKey: true, ctrlKey: false, shiftKey: false, metaKey: false };
  expect(formatShortcutInput(input)).toBeNull();
});
