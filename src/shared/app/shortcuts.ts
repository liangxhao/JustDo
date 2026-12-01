export const SEND_SHORTCUTS = ['Enter', 'Shift+Enter', 'Ctrl+Enter', 'Alt+Enter'] as const;
export type SendShortcut = (typeof SEND_SHORTCUTS)[number];

export const APP_SHORTCUT_ACTIONS = [
  'newChat',
  'search',
  'settings',
  'terminal',
  'browser',
  'sideChat',
  'files',
  'review',
] as const;
export type AppShortcutAction = (typeof APP_SHORTCUT_ACTIONS)[number];
export type ShortcutSettingsValue = Record<AppShortcutAction, string> & {
  sendMessage: SendShortcut;
};

export const DEFAULT_SHORTCUTS: ShortcutSettingsValue = {
  newChat: 'Ctrl+N',
  search: 'Ctrl+F',
  settings: 'Ctrl+,',
  sendMessage: 'Enter',
  terminal: 'Ctrl+`',
  browser: 'Ctrl+Shift+B',
  sideChat: 'Ctrl+Alt+S',
  files: 'Ctrl+P',
  review: 'Ctrl+Shift+G',
};

export const GLOBAL_SHORTCUT_ACTIONS = ['showApp', 'newChat', 'search'] as const;
export type GlobalShortcutAction = (typeof GLOBAL_SHORTCUT_ACTIONS)[number];
type GlobalShortcutSettings = Record<GlobalShortcutAction, string | null>;
export const DEFAULT_GLOBAL_SHORTCUTS: GlobalShortcutSettings = {
  showApp: null,
  newChat: null,
  search: null,
};

export type ShortcutSettingsDraft = {
  local: ShortcutSettingsValue;
  global: GlobalShortcutSettings;
};

type ShortcutStatus = 'unset' | 'registered' | 'unavailable';
export type ShortcutSettingsSnapshot = ShortcutSettingsDraft & {
  globalStatus: Record<GlobalShortcutAction, ShortcutStatus>;
};

type ShortcutScope = 'local' | 'global';
type ShortcutAction = keyof ShortcutSettingsValue | GlobalShortcutAction;
export type ShortcutValidationError =
  | {
      code: 'duplicate';
      scope: ShortcutScope;
      action: ShortcutAction;
      conflictingScope: ShortcutScope;
      conflictingAction: ShortcutAction;
    }
  | {
      code: 'invalid' | 'altGraph' | 'unavailable' | 'unsupported' | 'io';
      scope?: ShortcutScope;
      action?: ShortcutAction;
    };
export type ShortcutSaveResult =
  | { success: true; settings: ShortcutSettingsSnapshot }
  | ({ success: false } & ShortcutValidationError);

export type ShortcutActionEvent =
  | { action: Exclude<GlobalShortcutAction, 'showApp'>; source: 'system' }
  | { action: AppShortcutAction; source: 'browser' };

export const ShortcutIpc = {
  GetSettings: 'shortcuts:getSettings',
  SaveSettings: 'shortcuts:saveSettings',
  BeginCapture: 'shortcuts:beginCapture',
  EndCapture: 'shortcuts:endCapture',
  Action: 'shortcuts:action',
} as const;

type ShortcutInput = {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
};

export const matchesShortcut = (event: ShortcutInput, shortcut: string): boolean => {
  const parsed = parseShortcut(shortcut);
  return (
    !!parsed &&
    event.key.toLowerCase() === parsed.key.toLowerCase() &&
    event.altKey === parsed.altKey &&
    event.ctrlKey === parsed.ctrlKey &&
    event.shiftKey === parsed.shiftKey &&
    event.metaKey === parsed.metaKey
  );
};

export const resolveAppShortcut = (
  input: ShortcutInput,
  shortcuts: ShortcutSettingsValue,
): AppShortcutAction | undefined =>
  APP_SHORTCUT_ACTIONS.find(action => matchesShortcut(input, shortcuts[action]));

export const isCustomAppShortcut = (input: ShortcutInput, action: AppShortcutAction): boolean =>
  !matchesShortcut(input, DEFAULT_SHORTCUTS[action]);

const shortcutKeyNames = new Map([
  ['+', 'Plus'],
  [' ', 'Space'],
  ['escape', 'Esc'],
  ['enter', 'Enter'],
  ['backspace', 'Backspace'],
  ['delete', 'Delete'],
  ['tab', 'Tab'],
  ['arrowup', 'Up'],
  ['arrowdown', 'Down'],
  ['arrowleft', 'Left'],
  ['arrowright', 'Right'],
  ['pageup', 'PageUp'],
  ['pagedown', 'PageDown'],
  ['home', 'Home'],
  ['end', 'End'],
  ['insert', 'Insert'],
]);
const shortcutKeys = new Map(Array.from(shortcutKeyNames, ([key, name]) => [name, key] as const));

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export const normalizeShortcutActionEvent = (value: unknown): ShortcutActionEvent | null => {
  if (!isObject(value)) return null;
  const { action, source } = value;
  if (source === 'system' && (action === 'newChat' || action === 'search'))
    return { action, source };
  if (source !== 'browser') return null;
  const knownAction = APP_SHORTCUT_ACTIONS.find(candidate => candidate === action);
  return knownAction ? { action: knownAction, source } : null;
};

export const readLocalShortcuts = (value: unknown, platform: string): ShortcutSettingsValue => {
  const local = { ...DEFAULT_SHORTCUTS };
  if (!isObject(value)) return local;
  if (isSendShortcut(value.sendMessage)) local.sendMessage = value.sendMessage;

  const used = new Set([chordSignature(resolveSendShortcut(local.sendMessage, platform))]);
  const defaultsNeeded: AppShortcutAction[] = [];
  const assign = (action: AppShortcutAction, binding: string): boolean => {
    const signature = chordSignature(binding);
    if (signature !== null) {
      if (used.has(signature)) return false;
      used.add(signature);
    }
    local[action] = binding;
    return true;
  };
  for (const action of APP_SHORTCUT_ACTIONS) {
    const binding = value[action];
    if (!isAppBinding(binding) || !assign(action, binding)) defaultsNeeded.push(action);
  }
  for (const action of defaultsNeeded) {
    if (!assign(action, DEFAULT_SHORTCUTS[action])) local[action] = '';
  }
  return local;
};

export const readGlobalShortcuts = (value: unknown): GlobalShortcutSettings => {
  const global = { ...DEFAULT_GLOBAL_SHORTCUTS };
  if (!isObject(value)) return global;
  for (const action of GLOBAL_SHORTCUT_ACTIONS) {
    const binding = value[action];
    if (typeof binding === 'string' && toGlobalAccelerator(binding)) global[action] = binding;
  }
  return global;
};

const keyName = (key: string): string | undefined => {
  // Keep the original character because Unicode case conversion can expand it.
  if (/^(?!\p{ASCII}$)(?!\p{Default_Ignorable_Code_Point}$)[\p{L}\p{N}\p{P}\p{S}]$/u.test(key)) {
    return key;
  }
  const normalized = key.toLowerCase();
  const name = shortcutKeyNames.get(normalized);
  if (name) return name;
  const punctuation = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
  if (
    /^(?:[a-z0-9]|f(?:[1-9]|1\d|2[0-4]))$/u.test(normalized) ||
    (normalized.length === 1 && punctuation.includes(normalized))
  ) {
    return normalized.toUpperCase();
  }
  return undefined;
};

const formatChord = (input: ShortcutInput, key: string): string =>
  [
    ...(input.metaKey ? ['Cmd'] : []),
    ...(input.ctrlKey ? ['Ctrl'] : []),
    ...(input.altKey ? ['Alt'] : []),
    ...(input.shiftKey ? ['Shift'] : []),
    key,
  ].join('+');

const parseShortcut = (value: unknown): ShortcutInput | null => {
  if (typeof value !== 'string' || value.length > 80) return null;
  const tokens = value.split('+');
  const name = tokens.pop();
  if (!name) return null;
  const key = shortcutKeys.get(name) ?? name;
  const canonicalName = keyName(key);
  if (!canonicalName) return null;
  const input = {
    key,
    altKey: tokens.includes('Alt'),
    ctrlKey: tokens.includes('Ctrl'),
    shiftKey: tokens.includes('Shift'),
    metaKey: tokens.includes('Cmd'),
  };
  return formatChord(input, canonicalName) === value ? input : null;
};

const isReservedChord = (input: ShortcutInput, key: string): boolean => {
  if (
    !input.altKey &&
    (input.metaKey || input.ctrlKey) &&
    ['a', 'c', 'v', 'x', 'z', 'y'].includes(key)
  ) {
    return true;
  }
  return (
    (input.altKey && ['tab', 'f4'].includes(key)) ||
    (input.ctrlKey && input.altKey && key === 'delete') ||
    (input.metaKey && ['q', 'w'].includes(key))
  );
};

export const formatShortcutInput = (input: ShortcutInput): string | null => {
  const key = input.key.toLowerCase();
  const name = keyName(input.key);
  if (!name || (!input.ctrlKey && !input.altKey && !input.metaKey) || isReservedChord(input, key)) {
    return null;
  }
  return formatChord(input, name);
};

const isAppBinding = (value: unknown): value is string => {
  if (value === '') return true;
  const input = parseShortcut(value);
  return !!input && formatShortcutInput(input) === value;
};

export const isSendShortcut = (value: unknown): value is SendShortcut =>
  SEND_SHORTCUTS.some(option => option === value);

export const resolveSendShortcut = (shortcut: SendShortcut, platform: string): string =>
  shortcut === 'Ctrl+Enter' && platform === 'darwin' ? 'Cmd+Enter' : shortcut;

export const supportsGlobalShortcuts = (platform: string): boolean => platform === 'win32';

// Windows can deliver AltGr as Ctrl+Alt even while another application has focus.
const isAltGraphBinding = ({ altKey, ctrlKey, key }: ShortcutInput): boolean =>
  altKey && ctrlKey && /^[ -~]$/u.test(key);

export const isWindowsAltGraphShortcut = (shortcut: string): boolean => {
  const parsed = parseShortcut(shortcut);
  return !!parsed && isAltGraphBinding(parsed);
};

// Electron's Windows accelerator maps shifted punctuation to the base key plus Shift.
const acceleratorBaseKeys = "`1234567890-=[]\\;',./";
const acceleratorShiftedKeys = '~!@#$%^&*()_+{}|:"<>?';

export const toGlobalAccelerator = (shortcut: string): string | null => {
  if (!/^\p{ASCII}+$/u.test(shortcut)) return null;
  const parsed = parseShortcut(shortcut);
  if (!parsed || parsed.metaKey || isAltGraphBinding(parsed)) return null;
  // Electron would register these glyphs with Shift, even if the recorded key had none.
  if (!parsed.shiftKey && parsed.key.length === 1 && acceleratorShiftedKeys.includes(parsed.key)) {
    return null;
  }
  const key =
    parsed.shiftKey && parsed.key.length === 1
      ? (acceleratorShiftedKeys[acceleratorBaseKeys.indexOf(parsed.key)] ?? parsed.key)
      : parsed.key;
  return formatShortcutInput({ ...parsed, key });
};

type ShortcutBinding = {
  scope: ShortcutScope;
  action: ShortcutAction;
  signature: string | null;
};

const chordSignature = (shortcut: string | null): string | null => {
  const parsed = parseShortcut(shortcut);
  return parsed ? formatChord(parsed, parsed.key.toLowerCase()) : null;
};

const bindings = (settings: ShortcutSettingsDraft, platform: string): ShortcutBinding[] => [
  ...GLOBAL_SHORTCUT_ACTIONS.map(action => ({
    scope: 'global' as const,
    action,
    signature: chordSignature(toGlobalAccelerator(settings.global[action] ?? '')),
  })),
  ...APP_SHORTCUT_ACTIONS.map(action => ({
    scope: 'local' as const,
    action,
    signature: chordSignature(settings.local[action]),
  })),
  {
    scope: 'local',
    action: 'sendMessage',
    signature: chordSignature(resolveSendShortcut(settings.local.sendMessage, platform)),
  },
];

const conflictForBinding = (
  binding: ShortcutBinding,
  all: ShortcutBinding[],
): ShortcutValidationError | null => {
  if (binding.signature === null) return null;
  const conflict = all.find(
    candidate => candidate !== binding && candidate.signature === binding.signature,
  );
  return conflict
    ? {
        code: 'duplicate',
        scope: binding.scope,
        action: binding.action,
        conflictingScope: conflict.scope,
        conflictingAction: conflict.action,
      }
    : null;
};

export const hasGlobalShortcutConflict = (
  draft: ShortcutSettingsDraft,
  action: GlobalShortcutAction,
  platform: string,
): boolean => {
  const all = bindings(draft, platform);
  const binding = all.find(
    candidate => candidate.scope === 'global' && candidate.action === action,
  );
  return Boolean(binding && conflictForBinding(binding, all));
};

export const validateShortcutSettings = (
  value: unknown,
  platform: string,
): ShortcutValidationError | null => {
  if (!isObject(value) || !isObject(value.local) || !isObject(value.global))
    return { code: 'invalid' };
  const local = { ...DEFAULT_SHORTCUTS };
  for (const action of APP_SHORTCUT_ACTIONS) {
    const shortcut = value.local[action];
    if (!isAppBinding(shortcut)) return { code: 'invalid', scope: 'local', action };
    local[action] = shortcut;
  }
  if (!isSendShortcut(value.local.sendMessage)) {
    return { code: 'invalid', scope: 'local', action: 'sendMessage' };
  }
  local.sendMessage = value.local.sendMessage;
  const global = { ...DEFAULT_GLOBAL_SHORTCUTS };
  for (const action of GLOBAL_SHORTCUT_ACTIONS) {
    const shortcut = value.global[action];
    if (shortcut === null) continue;
    if (typeof shortcut !== 'string') return { code: 'invalid', scope: 'global', action };
    if (!supportsGlobalShortcuts(platform)) return { code: 'unsupported', scope: 'global', action };
    if (isWindowsAltGraphShortcut(shortcut)) return { code: 'altGraph', scope: 'global', action };
    if (!toGlobalAccelerator(shortcut)) return { code: 'invalid', scope: 'global', action };
    global[action] = shortcut;
  }
  const all = bindings({ local, global }, platform);
  for (const binding of all) {
    const conflict = conflictForBinding(binding, all);
    if (conflict) return conflict;
  }
  return null;
};
