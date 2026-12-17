import { normalizeOpenClawPluginPolicyId, OpenClawExtensionId } from '../../shared/plugins/nativeIds';
import type { SystemTaskSettings, SystemTaskSettingsPatch } from '../../shared/scheduledTask/types';

const { KNOWLEDGE, MEMORY_CORE } = OpenClawExtensionId;

type ConfigRecord = Record<string, unknown>;
const record = (value: unknown): ConfigRecord =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as ConfigRecord) : {};

const readPluginPolicyIds = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((id): id is string => typeof id === 'string')
        .map(normalizeOpenClawPluginPolicyId)
        .filter(Boolean)
    : [];

export function readSystemTaskSettings(value: unknown): SystemTaskSettings {
  const config = record(value);
  const plugins = record(config.plugins);
  const entries = record(plugins.entries);
  const pluginEnablement = new Map<string, boolean>();
  for (const [id, entry] of Object.entries(entries)) {
    const { enabled } = record(entry);
    if (typeof enabled === 'boolean') {
      pluginEnablement.set(normalizeOpenClawPluginPolicyId(id), enabled);
    }
  }
  const configuredSlot = record(plugins.slots).memory;
  const slot = (typeof configuredSlot === 'string' ? configuredSlot.trim() : '') || MEMORY_CORE;
  const allow = readPluginPolicyIds(plugins.allow);
  const deny = readPluginPolicyIds(plugins.deny);
  const memory = record(entries[MEMORY_CORE]);
  // Gateway can load Memory Core's dreaming sidecar with Knowledge as the selected backend.
  const slotSupportsDreaming =
    slot === KNOWLEDGE
      ? pluginEnablement.get(KNOWLEDGE) !== false && !deny.includes(KNOWLEDGE)
      : slot === MEMORY_CORE && (allow.length === 0 || allow.includes(MEMORY_CORE));
  return {
    memoryDreamingEnabled: record(record(memory.config).dreaming).enabled !== false,
    memoryAvailable:
      slotSupportsDreaming &&
      plugins.enabled !== false &&
      pluginEnablement.get(MEMORY_CORE) !== false &&
      !deny.includes(MEMORY_CORE),
  };
}

function readShadowedMemoryConfig(entries: ConfigRecord): ConfigRecord | undefined {
  const rows = Object.entries(entries);
  const configOwner = rows.findLastIndex(([id, entry]) =>
    normalizeOpenClawPluginPolicyId(id) === MEMORY_CORE && Object.hasOwn(record(entry), 'config'),
  );
  const canonicalEntry = rows.findIndex(([id]) => id === MEMORY_CORE);
  if (configOwner < 0 || (canonicalEntry >= 0 && canonicalEntry <= configOwner)) return undefined;
  // The canonical Dreaming write will become the last config for the normalized plugin ID.
  return record(record(rows[configOwner][1]).config);
}

export function buildSystemTaskSettingsPatch(
  input: SystemTaskSettingsPatch,
  config: unknown,
): ConfigRecord {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(key => key !== 'memoryDreamingEnabled')
  )
    throw new Error('Invalid system task settings');
  if (input.memoryDreamingEnabled === undefined) return {};
  if (
    typeof input.memoryDreamingEnabled !== 'boolean' ||
    !readSystemTaskSettings(config).memoryAvailable
  )
    throw new Error('Memory dreaming settings are unavailable');

  const plugins = record(record(config).plugins);
  const previousMemoryConfig = readShadowedMemoryConfig(record(plugins.entries));
  return {
    plugins: {
      entries: {
        [MEMORY_CORE]: {
          config: {
            ...previousMemoryConfig,
            dreaming: { ...record(previousMemoryConfig?.dreaming), enabled: input.memoryDreamingEnabled },
          },
        },
      },
    },
  };
}
