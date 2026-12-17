import { isPermissionMode, type PermissionMode } from '../protocol.js';

export const Preset = {
  Standard: 'standard',
  Chat: 'chat',
  Ptc: 'ptc',
  Minimal: 'minimal',
  Creator: 'cordis',
} as const;
export const PresetChannel = 'harness:preset';

export type PresetCommandResult =
  | { kind: 'success'; text?: string; sourceEventSeq?: number }
  | { kind: 'error'; text: string };

export type PresetId = typeof Preset[keyof typeof Preset];
export const maxPlanReviewCharacters = 40_000;

export function isPresetId(value: unknown): value is PresetId {
  return Object.values(Preset).some(id => value === id);
}

export function requiresDeveloperTools(id: PresetId): boolean {
  return id === Preset.Ptc || id === Preset.Minimal;
}

export interface PresetSessionView {
  id: PresetId;
  selectable: boolean;
  developerTools: boolean;
  plan?: { active: boolean; pending?: boolean };
  goal?: {
    id: string;
    objective: string;
    phase: 'active' | 'paused' | 'blocked' | 'complete';
    activation: 'armed' | 'disarmed';
    blockedReason?: string;
    roundsStarted: number;
    maxGoalRounds: number;
  };
}

export function isPresetCommand(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4128 &&
    (/^\/(?:compact|plan(?:[ \t]+off)?)[ \t]*$/u.test(value) ||
      /^\/goal(?:[ \t]+[^\r\n\0]+)?[ \t]*$/u.test(value) || !!permissionCommand(value));
}

export function permissionCommand(line: string): { mode?: PermissionMode } | undefined {
  const match = /^\/permission(?:[ \t]+([^ \t\r\n\0]+))?[ \t]*$/u.exec(line);
  if (match && (match[1] === undefined || isPermissionMode(match[1]))) return { mode: match[1] };
}
