export const defaultShortcuts = {
  newChat: 'Ctrl+N', search: 'Ctrl+K', settings: 'Ctrl+,', home: 'Ctrl+Shift+B',
  review: 'Ctrl+Shift+G', terminal: 'Ctrl+`', files: 'Ctrl+P', chat: 'Ctrl+Alt+S',
} as const;

export type ShortcutAction = keyof typeof defaultShortcuts;
export const sendShortcuts = ['Enter', 'Shift+Enter', 'Ctrl+Enter', 'Alt+Enter'] as const;
export type Shortcuts = Partial<Record<ShortcutAction, string>> & { send?: typeof sendShortcuts[number] };
export const shortcutActions = Object.keys(defaultShortcuts) as ShortcutAction[];

export function validShortcuts(input: unknown): input is Shortcuts {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) return false;
  for (const [name, binding] of Object.entries(input)) {
    if (name === 'send') {
      if (!sendShortcuts.some(value => value === binding)) return false;
    } else if (!Object.hasOwn(defaultShortcuts, name) || typeof binding !== 'string' || binding && (
      !/^Ctrl\+(?:Alt\+)?(?:Shift\+)?[A-Z0-9,`]$/.test(binding) || /^Ctrl\+[ACRVWXYZ]$/.test(binding)
    )) return false;
  }
  const resolved = { ...defaultShortcuts, ...input };
  const bindings = shortcutActions.map(name => resolved[name]).filter(Boolean);
  return new Set(bindings).size === bindings.length;
}

interface KeyInput {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

export function keyBinding(event: KeyInput): string | undefined {
  if ((!event.ctrlKey && !event.metaKey) || (event.ctrlKey && event.metaKey)) return;
  const code = event.code;
  const key = code === 'Backquote' ? '`' : code === 'Comma' ? ',' :
    /^Digit[0-9]$/.test(code) ? code.slice(-1) : event.key.toUpperCase();
  return 'Ctrl+' + (event.altKey ? 'Alt+' : '') + (event.shiftKey ? 'Shift+' : '') + key;
}

export function meetsSendShortcut(event: KeyInput, shortcuts: Shortcuts) {
  if (event.key !== 'Enter' || event.metaKey) return false;
  const send = shortcuts.send ?? 'Enter';
  return event.ctrlKey === (send === 'Ctrl+Enter') && event.shiftKey === (send === 'Shift+Enter') &&
    event.altKey === (send === 'Alt+Enter');
}
