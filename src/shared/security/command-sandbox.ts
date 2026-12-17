export const CommandMode = { Local: 'local', Sandbox: 'sandbox' } as const;
export type CommandMode = typeof CommandMode[keyof typeof CommandMode];

export function isCommandMode(value: unknown): value is CommandMode {
  return value === CommandMode.Local || value === CommandMode.Sandbox;
}
