import { isDeepStrictEqual } from 'node:util';

import path from 'path';

import { normalizeOpenClawAgentId } from '../../../../shared/agents/agentId';
import {
  type AgentRuntimeSettings,
  createDefaultAgentRuntimeSettings,
} from '../../../../shared/agents/agentRuntimeSettings';
import { getExternalAgentDefinition } from '../../../../shared/integrations/externalAgentCatalog';
import { OPENCLAW_COMPACTION_TIMEOUT_SECONDS } from '../../../../shared/openclaw/compaction';
import { OpenClawExtensionId } from '../../../../shared/plugins/nativeIds';
import type { Agent } from '../../../data/coworkStore';
import { isRecord, ownsConfigInclude } from '../configShape';
import { containsBuiltinModelRef } from '../models/builtinSecretProjection';
import { resolveConfiguredPluginPath } from '../plugins/extensionInventory';
import { resolveManagedAgentWorkspace } from './agentWorkspace';

export const listKnownOpenClawWorkspaceDirs = ({
  stateDir,
  mainWorkspaceDir,
  agents,
  existingConfig,
}: {
  stateDir: string;
  mainWorkspaceDir: string;
  agents: readonly Agent[];
  existingConfig?: Record<string, unknown> | null;
}): string[] => {
  const workspaceDirs = new Set([mainWorkspaceDir, resolveManagedAgentWorkspace(stateDir, 'main')]);
  const existingAgents = isRecord(existingConfig?.agents) ? existingConfig.agents : {};
  const existingDefaults = isRecord(existingAgents.defaults) ? existingAgents.defaults : {};
  const configuredDefaultWorkspace =
    typeof existingDefaults.workspace === 'string' && existingDefaults.workspace.trim()
      ? resolveConfiguredPluginPath(existingDefaults.workspace)
      : null;
  if (configuredDefaultWorkspace) workspaceDirs.add(configuredDefaultWorkspace);

  const addDefaultAgentWorkspace = (agentId: string): void => {
    const normalizedAgentId = normalizeOpenClawAgentId(agentId);
    workspaceDirs.add(resolveManagedAgentWorkspace(stateDir, normalizedAgentId));
    if (normalizedAgentId === 'main') return;
    // Current OpenClaw nests non-default agents under agents.defaults.workspace.
    workspaceDirs.add(path.join(mainWorkspaceDir, normalizedAgentId));
    if (configuredDefaultWorkspace) {
      workspaceDirs.add(path.join(configuredDefaultWorkspace, normalizedAgentId));
    } else {
      // Current native keyed agents without a workspace use this directory.
      workspaceDirs.add(path.join(stateDir, `workspace-${normalizedAgentId}`));
    }
  };
  agents.forEach(agent => addDefaultAgentWorkspace(agent.id));

  const existingAgentEntries = isRecord(existingAgents.entries)
    ? Object.entries(existingAgents.entries)
    : [];
  for (const [agentId, entry] of existingAgentEntries) {
    if (!isRecord(entry)) continue;
    const configuredWorkspace = typeof entry.workspace === 'string' ? entry.workspace.trim() : '';
    if (configuredWorkspace) {
      workspaceDirs.add(resolveConfiguredPluginPath(configuredWorkspace));
      continue;
    }
    addDefaultAgentWorkspace(agentId);
  }

  return [...workspaceDirs];
};

export const canonicalizeAgentEntry = (value: Record<string, unknown>): Record<string, unknown> => {
  const entry = { ...value };
  delete entry.id;
  delete entry.default;

  return entry;
};

export const constrainAgentEntryToAvailableModels = (
  entry: Record<string, unknown>,
  fallbackPrimaryModel: string,
  availableModelRefs: ReadonlySet<string>,
): Record<string, unknown> => {
  const runtime = isRecord(entry.runtime) ? entry.runtime : undefined;
  if (runtime?.type === 'acp') {
    // ACP model selection comes from explicit spawn/subagent settings or the
    // harness default. Injecting the embedded Agent's primary model here turns
    // an omitted sessions_spawn.model into an invalid ACP model override.
    return entry;
  }
  const model = isRecord(entry.model) ? entry.model : {};
  const primary = typeof model.primary === 'string' ? model.primary : '';
  if (primary && availableModelRefs.has(primary)) {
    return entry;
  }
  return {
    ...entry,
    model: {
      ...model,
      primary: fallbackPrimaryModel,
    },
  };
};

export function isLegacyManagedAcpAgentEntry(agentId: string, entry: unknown): boolean {
  if (!getExternalAgentDefinition(agentId) || !isRecord(entry) || typeof entry.workspace !== 'string') {
    return false;
  }
  return isDeepStrictEqual(entry, {
    workspace: entry.workspace,
    runtime: { type: 'acp', acp: { agent: agentId, backend: OpenClawExtensionId.ACPX, cwd: entry.workspace } },
  });
}

export const mergeAgentEntriesWithManagedMainSettings = (
  managedEntries: Record<string, unknown>,
  existingEntries: Record<string, unknown>,
): Record<string, unknown> => {
  const unmanagedExistingEntries = Object.fromEntries(
    Object.entries(existingEntries).filter(([agentId, entry]) => !isLegacyManagedAcpAgentEntry(agentId, entry)),
  );
  const entries: Record<string, unknown> = {
    ...managedEntries,
    ...unmanagedExistingEntries,
  };
  // Authentication sync preserves native settings, but managed role homes and
  // inheritance from agents.defaults.cwd must match normal settings sync.
  for (const [agentId, entry] of Object.entries(managedEntries)) {
    if (!isRecord(entry) || 'runtime' in entry) continue;
    const existingEntry = entries[agentId];
    const { cwd: _cwd, ...preservedEntry } = isRecord(existingEntry) ? existingEntry : {};
    entries[agentId] = {
      ...preservedEntry,
      ...(typeof entry.workspace === 'string' ? { workspace: entry.workspace } : {}),
    };
  }
  return entries;
};

// Keep the product's historical 365-day stale-session policy. In current
// OpenClaw, maxEntries archives overflow entries; it does not shorten the
// transcript retention window or authorize JustDo to delete message rows.
export const OPENCLAW_SESSION_PRUNE_AFTER = '365d';

export const OPENCLAW_SESSION_MAX_ENTRIES = 500;

export const buildManagedOpenClawSessionConfig = (existing?: unknown, inheritsConfig = false) => {
  const session = isRecord(existing) ? existing : {};
  const maintenance = isRecord(session.maintenance) ? session.maintenance : {};
  const { coldStorage } = maintenance;
  const inheritsColdStorage = inheritsConfig || [session, maintenance, coldStorage].some(ownsConfigInclude);
  return {
    ...session,
    dmScope: 'per-account-channel-peer',
    reset: { mode: 'none' },
    maintenance: {
      ...maintenance,
      mode: 'enforce',
      pruneAfter: OPENCLAW_SESSION_PRUNE_AFTER,
      maxEntries: OPENCLAW_SESSION_MAX_ENTRIES,
      // Cold storage remains opt-in in the product.
      ...(!inheritsColdStorage && (coldStorage === undefined || isRecord(coldStorage))
        ? { coldStorage: { enabled: false, ...(isRecord(coldStorage) ? coldStorage : {}) } }
        : {}),
    },
  };
};

export const buildManagedOpenClawSubagentConfig = (
  settings: AgentRuntimeSettings = createDefaultAgentRuntimeSettings(),
  builtinAvailable = true,
) => ({
  ...(settings.subagents.delegationMode
    ? { delegationMode: settings.subagents.delegationMode }
    : {}),
  maxSpawnDepth: settings.subagents.maxSpawnDepth,
  maxChildrenPerAgent: settings.subagents.maxChildrenPerAgent,
  maxConcurrent: settings.subagents.maxConcurrent,
  runTimeoutSeconds: settings.subagents.runTimeoutSeconds,
  archiveAfterMinutes: settings.subagents.archiveAfterMinutes,
  ...(settings.subagents.model && (builtinAvailable || !containsBuiltinModelRef(settings.subagents.model))
    ? { model: settings.subagents.model }
    : {}),
  ...(settings.subagents.thinking ? { thinking: settings.subagents.thinking } : {}),
});

export const mergeManagedOpenClawSubagentConfig = (
  existingValue: unknown,
  managedValue: unknown,
): Record<string, unknown> => {
  const existing = isRecord(existingValue) ? existingValue : {};
  const managed = isRecord(managedValue) ? managedValue : {};
  const merged: Record<string, unknown> = { ...existing, ...managed };
  for (const key of ['delegationMode', 'model', 'thinking'] as const) {
    if (!Object.prototype.hasOwnProperty.call(managed, key)) delete merged[key];
  }
  return merged;
};

export const buildManagedOpenClawAgentThinkingConfig = (
  settings: AgentRuntimeSettings = createDefaultAgentRuntimeSettings(),
) => (settings.agent.thinking ? { thinkingDefault: settings.agent.thinking } : {});

/** Public-model fallback is unavailable in the intranet distribution. */
export const buildManagedOpenClawEmbeddedAgentConfig = (value: unknown) => {
  const existing = isRecord(value) ? value : {};
  const cyberFailover = isRecord(existing.cyberFailover) ? { ...existing.cyberFailover } : {};
  delete cyberFailover.model;
  return { ...existing, cyberFailover: { ...cyberFailover, mode: 'off' } };
};

function isManagedDisabledHeartbeat(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length === 1 && value.every === '0m';
}

function projectHeartbeatOwner(
  current: unknown,
  source: unknown,
  managed: boolean,
): unknown {
  if (!isRecord(source) || !Object.hasOwn(source, 'heartbeat')) return current;
  const heartbeat = source.heartbeat;
  if (managed && isManagedDisabledHeartbeat(heartbeat)) {
    if (!isRecord(current) || !Object.hasOwn(current, 'heartbeat')) return current;
    const { heartbeat: _discarded, ...rest } = current;
    return rest;
  }
  if (!isRecord(current)) return source;
  return current.heartbeat === heartbeat ? current : { ...current, heartbeat };
}

/** Keep authored heartbeat config available to native Doctor during the cutover. */
export function projectRetiredManagedHeartbeat(
  config: Record<string, unknown>,
  source: Record<string, unknown> = config,
): Record<string, unknown> {
  if (!isRecord(source.agents)) return config;
  const agents = isRecord(config.agents) ? config.agents : {};
  const defaults = projectHeartbeatOwner(agents.defaults, source.agents.defaults, true);
  const entries = isRecord(agents.entries) ? agents.entries : {};
  const priorEntries = isRecord(source.agents.entries) ? source.agents.entries : {};
  const changedEntries = Object.entries(priorEntries)
    .map(([id, prior]) => [id, projectHeartbeatOwner(entries[id], prior, id === 'main')] as const)
    .filter(([id, entry]) => entries[id] !== entry);
  if (defaults === agents.defaults && !changedEntries.length) return config;
  return {
    ...config,
    agents: {
      ...agents,
      ...(defaults !== agents.defaults ? { defaults } : {}),
      ...(changedEntries.length ? { entries: { ...entries, ...Object.fromEntries(changedEntries) } } : {}),
    },
  };
}

/** Keep a smaller raw history tail when the native safeguard compacts. */
export const buildManagedOpenClawCompactionConfig = (existing?: unknown) => ({
  ...(isRecord(existing) && Object.hasOwn(existing, 'maxSummaryChars')
    ? { maxSummaryChars: existing.maxSummaryChars }
    : {}),
  mode: 'safeguard',
  timeoutSeconds: OPENCLAW_COMPACTION_TIMEOUT_SECONDS,
  keepRecentTokens: 8_000,
  recentTurnsPreserve: 1,
  memoryFlush: {
    enabled: false,
  },
  midTurnPrecheck: {
    enabled: true,
  },
});
