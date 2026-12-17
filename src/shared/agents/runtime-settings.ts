import { isPresetId, Preset, type PresetId, requiresDeveloperTools } from '../cowork/presets.js';
import { isPermissionMode, PermissionMode } from '../protocol.js';

export const RuntimeSettingsChannel = 'runtime:settings';
export type RuntimeSettingsFocus = 'agent-loop' | 'terminal' | 'subagent';

export interface RuntimeSettings {
  streamIdleSeconds: number;
  maxOutputTokens: number | null;
  maxParallelToolCalls: number;
  maxActiveSubagents: number;
  subagentMaxDepth: number;
  subagentModelId: string | null;
  mcpToolTimeoutSeconds: number;
  mcpAppsEnabled: boolean;
  workspaceCommandTimeoutSeconds: number;
  workspaceCommandOutputBytes: number;
  defaultSessionPreset: PresetId;
  defaultPermissionMode: PermissionMode;
  developerTools: boolean;
}

export const runtimeSettingsDefaults: Readonly<RuntimeSettings> = {
  streamIdleSeconds: 300,
  maxOutputTokens: null,
  maxParallelToolCalls: 10,
  maxActiveSubagents: 4,
  subagentMaxDepth: 1,
  subagentModelId: null,
  mcpToolTimeoutSeconds: 30,
  mcpAppsEnabled: true,
  workspaceCommandTimeoutSeconds: 30,
  workspaceCommandOutputBytes: 16 * 1024,
  defaultSessionPreset: Preset.Standard,
  defaultPermissionMode: PermissionMode.Workspace,
  developerTools: false,
};

export const runtimeSettingsLimits = {
  streamIdleSeconds: { min: 1, max: 3600 },
  maxOutputTokens: { min: 1, max: 1_000_000 },
  maxParallelToolCalls: { min: 1, max: 16 },
  maxActiveSubagents: { min: 1, max: 16 },
  subagentMaxDepth: { min: 1, max: 3 },
  mcpToolTimeoutSeconds: { min: 1, max: 3600 },
  workspaceCommandTimeoutSeconds: { min: 1, max: 360 },
  workspaceCommandOutputBytes: { min: 1024, max: 64 * 1024 },
} as const;

export function validateRuntimeSettings(input: unknown): RuntimeSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid runtime settings');
  const { streamIdleSeconds, maxOutputTokens, maxParallelToolCalls, mcpToolTimeoutSeconds,
    workspaceCommandTimeoutSeconds, defaultSessionPreset, developerTools,
    defaultPermissionMode = runtimeSettingsDefaults.defaultPermissionMode,
    workspaceCommandOutputBytes = runtimeSettingsDefaults.workspaceCommandOutputBytes,
    maxActiveSubagents = runtimeSettingsDefaults.maxActiveSubagents,
    subagentMaxDepth = runtimeSettingsDefaults.subagentMaxDepth,
    subagentModelId = runtimeSettingsDefaults.subagentModelId,
    mcpAppsEnabled = runtimeSettingsDefaults.mcpAppsEnabled } = input as RuntimeSettings;
  if (!isPresetId(defaultSessionPreset)) throw new Error('Invalid default session preset');
  if (!isPermissionMode(defaultPermissionMode)) throw new Error('Invalid default permission mode');
  if (typeof developerTools !== 'boolean') throw new Error('Invalid developer tools setting');
  if (typeof mcpAppsEnabled !== 'boolean') throw new Error('Invalid MCP Apps setting');
  if (subagentModelId !== null && (typeof subagentModelId !== 'string' || !subagentModelId.trim() ||
      subagentModelId.length > 128 || /[\p{Cc}\p{Cf}]/u.test(subagentModelId)))
    throw new Error('Invalid subagent model selection');
  const settings = { streamIdleSeconds, maxOutputTokens, maxParallelToolCalls, mcpToolTimeoutSeconds,
    mcpAppsEnabled, workspaceCommandTimeoutSeconds, workspaceCommandOutputBytes, maxActiveSubagents,
    subagentMaxDepth, subagentModelId, developerTools, defaultPermissionMode,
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
