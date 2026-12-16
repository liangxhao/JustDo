import { isPresetId, Preset, type PresetId, requiresDeveloperTools } from '../cowork/presets.js';

export const RuntimeSettingsChannel = 'runtime:settings';

export interface RuntimeSettings {
  streamIdleSeconds: number;
  maxOutputTokens: number | null;
  maxParallelToolCalls: number;
  mcpToolTimeoutSeconds: number;
  mcpAppsEnabled: boolean;
  workspaceCommandTimeoutSeconds: number;
  defaultSessionPreset: PresetId;
  developerTools: boolean;
}

export const runtimeSettingsDefaults: Readonly<RuntimeSettings> = {
  streamIdleSeconds: 300,
  maxOutputTokens: null,
  maxParallelToolCalls: 10,
  mcpToolTimeoutSeconds: 30,
  mcpAppsEnabled: true,
  workspaceCommandTimeoutSeconds: 30,
  defaultSessionPreset: Preset.Standard,
  developerTools: false,
};

export const runtimeSettingsLimits = {
  streamIdleSeconds: { min: 1, max: 3600 },
  maxOutputTokens: { min: 1, max: 1_000_000 },
  maxParallelToolCalls: { min: 1, max: 16 },
  mcpToolTimeoutSeconds: { min: 1, max: 3600 },
  workspaceCommandTimeoutSeconds: { min: 1, max: 360 },
} as const;

export function validateRuntimeSettings(input: unknown): RuntimeSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid runtime settings');
  const { streamIdleSeconds, maxOutputTokens, maxParallelToolCalls, mcpToolTimeoutSeconds,
    workspaceCommandTimeoutSeconds, defaultSessionPreset, developerTools,
    mcpAppsEnabled = runtimeSettingsDefaults.mcpAppsEnabled } = input as RuntimeSettings;
  if (!isPresetId(defaultSessionPreset)) throw new Error('Invalid default session preset');
  if (typeof developerTools !== 'boolean') throw new Error('Invalid developer tools setting');
  if (typeof mcpAppsEnabled !== 'boolean') throw new Error('Invalid MCP Apps setting');
  const settings = { streamIdleSeconds, maxOutputTokens, maxParallelToolCalls, mcpToolTimeoutSeconds,
    mcpAppsEnabled, workspaceCommandTimeoutSeconds, developerTools,
    defaultSessionPreset: developerTools || !requiresDeveloperTools(defaultSessionPreset) ? defaultSessionPreset : Preset.Standard };
  for (const key of Object.keys(runtimeSettingsLimits) as (keyof typeof runtimeSettingsLimits)[]) {
    const value = settings[key];
    const { min, max } = runtimeSettingsLimits[key];
    if (key === 'maxOutputTokens' && value === null) continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
      throw new Error('Invalid runtime setting: ' + key);
  }
  return settings;
}
