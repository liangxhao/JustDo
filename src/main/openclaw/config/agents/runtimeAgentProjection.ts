import fs from 'fs';
import JSON5 from 'json5';
import path from 'path';

import { normalizeOpenClawAgentId } from '../../../../shared/agents/agentId';
import {
  getRuntimeAgentTarget,
  isReservedRuntimeAgentId,
  projectRuntimeAgents,
} from '../../../../shared/agents/runtimeAgents';
import { EXTERNAL_AGENT_IDS, getExternalAgentRuntimeDisplayName } from '../../../../shared/integrations/externalAgentCatalog';
import type { ExternalAgentSettings } from '../../../../shared/integrations/externalAgents';
import { isRecord } from '../configShape';
import { isLegacyManagedAcpAgentEntry } from './agentProjection';
import { resolveManagedAgentWorkspace } from './agentWorkspace';

export function isManagedRuntimeAgentEntry(stateDir: string, agentId: string, entry: unknown): boolean {
  const target = getRuntimeAgentTarget(agentId);
  return !!target && isRecord(entry) && !('runtime' in entry) &&
    typeof entry.workspace === 'string' &&
    path.normalize(entry.workspace) === path.normalize(resolveManagedAgentWorkspace(stateDir, agentId)) &&
    isRecord(entry.identity) && entry.identity.name === getExternalAgentRuntimeDisplayName(target);
}

/** Read-only negative admission check. No config content or credentials cross this port. */
export function isProjectedRuntimeAgent(configPath: string, stateDir: string, agentId: string): boolean {
  try {
    const config: unknown = JSON5.parse(fs.readFileSync(configPath, 'utf8'));
    return isRecord(config) && isRecord(config.agents) && isRecord(config.agents.entries) &&
      !Object.keys(config.agents.entries).some(id => id !== agentId && normalizeOpenClawAgentId(id) === agentId) &&
      isManagedRuntimeAgentEntry(stateDir, agentId, config.agents.entries[agentId]);
  } catch { return false; }
}

/** Regular native role owners; each session still pins its own external harness/model. */
export function projectRuntimeAgentEntries(input: {
  stateDir: string;
  settings: ExternalAgentSettings;
  entries: Record<string, unknown>;
  previousEntries?: Record<string, unknown>;
  /** Real user profiles take precedence even if their generated role shape coincides. */
  protectedAgentIds?: ReadonlySet<string>;
}): Record<string, unknown> {
  const expectedWorkspace = (id: string) => resolveManagedAgentWorkspace(input.stateDir, id);
  const previousEntries = input.previousEntries ?? {};
  const reserved = new Map<string, Record<string, unknown>>();
  const foreign = new Map<string, unknown>();
  for (const source of [previousEntries, input.entries]) {
    for (const [id, entry] of Object.entries(source)) {
      if (!isReservedRuntimeAgentId(id)) continue;
      if (input.protectedAgentIds?.has(id) || !isManagedRuntimeAgentEntry(input.stateDir, id, entry)) {
        foreign.set(id, entry);
        reserved.delete(id);
      } else if (!foreign.has(id)) reserved.set(id, { ...reserved.get(id), ...(entry as Record<string, unknown>) });
    }
  }
  const entries = Object.fromEntries(Object.entries(input.entries).filter(([id, entry]) =>
    !isReservedRuntimeAgentId(id) &&
    (input.protectedAgentIds?.has(id) || !isLegacyManagedAcpAgentEntry(id, entry))));
  for (const id of EXTERNAL_AGENT_IDS) {
    if (Object.hasOwn(entries, id) || !Object.hasOwn(previousEntries, id)) continue;
    const previous = previousEntries[id];
    if (!isLegacyManagedAcpAgentEntry(id, previous)) entries[id] = previous;
  }
  for (const [id, entry] of foreign) entries[id] = entry;
  for (const agent of projectRuntimeAgents(input.settings)) {
    if (!agent.enabled || [...foreign.keys()].some(id => normalizeOpenClawAgentId(id) === agent.id)) continue;
    const existing = reserved.get(agent.id) ?? {};
    const { cwd: _cwd, model: _model, ...preserved } = existing;
    entries[agent.id] = { ...preserved, identity: { name: agent.name }, workspace: expectedWorkspace(agent.id) };
  }
  return entries;
}
