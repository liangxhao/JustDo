export const RuntimeSettingsChannel = 'runtime:settings';

export interface RuntimeSettings {
  streamIdleSeconds: number;
  maxOutputTokens: number | null;
  maxParallelToolCalls: number;
  mcpToolTimeoutSeconds: number;
}

export const runtimeSettingsDefaults: Readonly<RuntimeSettings> = {
  streamIdleSeconds: 300,
  maxOutputTokens: null,
  maxParallelToolCalls: 10,
  mcpToolTimeoutSeconds: 30,
};

export const runtimeSettingsLimits = {
  streamIdleSeconds: { min: 1, max: 3600 },
  maxOutputTokens: { min: 1, max: 1_000_000 },
  maxParallelToolCalls: { min: 1, max: 16 },
  mcpToolTimeoutSeconds: { min: 1, max: 3600 },
} as const;

export function validateRuntimeSettings(input: unknown): RuntimeSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid runtime settings');
  const { streamIdleSeconds, maxOutputTokens, maxParallelToolCalls, mcpToolTimeoutSeconds } = input as RuntimeSettings;
  const settings = { streamIdleSeconds, maxOutputTokens, maxParallelToolCalls, mcpToolTimeoutSeconds };
  for (const key of Object.keys(runtimeSettingsLimits) as (keyof RuntimeSettings)[]) {
    const value = settings[key];
    const { min, max } = runtimeSettingsLimits[key];
    if (key === 'maxOutputTokens' && value === null) continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
      throw new Error('Invalid runtime setting: ' + key);
  }
  return settings;
}
