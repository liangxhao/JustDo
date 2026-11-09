import {
  EXTERNAL_AGENT_CATALOG,
  type ExternalAgentDefinition,
  getExternalAgentRuntimeDisplayName,
} from '../integrations/externalAgentCatalog';
import type { ExternalAgentSettings } from '../integrations/externalAgents';
import { normalizeOpenClawAgentId } from './agentId';
import type { Agent } from './agents';

/** Managed product identities, separate from ACP targets and editable assistant profiles. */
export const RUNTIME_AGENT_ID_PREFIX = 'runtime-agent-';
export interface RuntimeAgent extends Agent {
  runtimeTargetId: string;
}

export function runtimeAgentId(targetId: string): string {
  const id = `${RUNTIME_AGENT_ID_PREFIX}${targetId}`;
  if (!EXTERNAL_AGENT_CATALOG.some(target => target.id === targetId) ||
      id.length > 64 || normalizeOpenClawAgentId(id) !== id)
    throw new Error('agentExecutionTargetConflict');
  return id;
}

export const isReservedRuntimeAgentId = (id: string): boolean =>
  normalizeOpenClawAgentId(id).startsWith(RUNTIME_AGENT_ID_PREFIX);

export const getRuntimeAgentTarget = (id: string): ExternalAgentDefinition | undefined =>
  EXTERNAL_AGENT_CATALOG.find(target => runtimeAgentId(target.id) === id);

/** Product metadata ownership only; never execution or native-run authorization. */
export const runtimeAgentRowIdentity = (targetId: string): string =>
  JSON.stringify({ kind: 'runtime-agent', version: 1, targetId });

export function hasRuntimeAgentRowIdentity(row: { id?: unknown; identity?: unknown }): boolean {
  const target = typeof row.id === 'string' ? getRuntimeAgentTarget(row.id) : undefined;
  return !!target && row.identity === runtimeAgentRowIdentity(target.id);
}

/** Settings metadata only. The owning native runtime still qualifies every use case. */
export function projectRuntimeAgents(settings: ExternalAgentSettings): RuntimeAgent[] {
  return EXTERNAL_AGENT_CATALOG.map((target): RuntimeAgent => ({
    id: runtimeAgentId(target.id),
    runtimeTargetId: target.id,
    name: getExternalAgentRuntimeDisplayName(target),
    description: '',
    systemPrompt: '',
    identity: '',
    model: '',
    icon: '',
    skillIds: [],
    enabled: settings.agents[target.id].enabled,
    isDefault: false,
    createdAt: 0,
    updatedAt: 0,
    executionRevision: 1,
    executionSelection: { runtimeId: `acp-${target.id}`, model: { kind: 'runtime-default' } },
  }));
}
