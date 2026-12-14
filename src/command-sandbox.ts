export const CommandSandboxChannel = 'workspace:command-sandbox';

export const CommandMode = { Local: 'local', Sandbox: 'sandbox' } as const;
export type CommandMode = typeof CommandMode[keyof typeof CommandMode];

export const SandboxStatus = { Ready: 'ready', Unavailable: 'unavailable', Unsupported: 'unsupported' } as const;
export type SandboxStatus = typeof SandboxStatus[keyof typeof SandboxStatus];

export interface CommandSandboxSettings {
  mode: CommandMode;
  status: SandboxStatus;
}

export function isCommandMode(value: unknown): value is CommandMode {
  return value === CommandMode.Local || value === CommandMode.Sandbox;
}
