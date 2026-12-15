export const Preset = {
  Standard: 'standard',
  Chat: 'chat',
  Minimal: 'minimal',
} as const;
export const PresetChannel = 'harness:preset';

export type PresetId = typeof Preset[keyof typeof Preset];
export const maxPlanReviewCharacters = 40_000;

export function isPresetId(value: unknown): value is PresetId {
  return value === Preset.Standard || value === Preset.Chat || value === Preset.Minimal;
}

export interface PresetSessionView {
  id: PresetId;
  selectable: boolean;
  plan?: { active: boolean; pending?: boolean };
  goal?: {
    objective: string;
    phase: 'active' | 'paused' | 'blocked' | 'complete';
    blockedReason?: string;
    roundsStarted: number;
    maxGoalRounds: number;
  };
}

export function isPresetCommand(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4128 &&
    (/^\/(?:compact|plan(?:[ \t]+off)?)[ \t]*$/u.test(value) ||
      /^\/goal(?:[ \t]+[^\r\n\0]+)?[ \t]*$/u.test(value));
}
