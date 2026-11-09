import {
  AgentExecutionSelectionOrigin,
  type AgentExecutionSelection,
  parseAgentExecutionSelectionShape,
} from '@app-plugin/sdk/agent-execution';

import { isTeamDiscussionAgentId } from './discussionInput';

export interface TeamMemberExecutionSelection {
  agentId: string;
  selection: AgentExecutionSelection;
  selectionRevision: number;
  origin: AgentExecutionSelectionOrigin;
}

const fail = (): never => { throw new Error('teamExecutionSelectionInvalid'); };
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every(key => keys.includes(key));

export function parseTeamMemberExecutionSelections(value: unknown): TeamMemberExecutionSelection[] {
  if (!Array.isArray(value) || value.length > 64) return fail();
  const seen = new Set<string>();
  return value.map(member => {
    if (!record(member) || !exactKeys(member, ['agentId', 'selection', 'selectionRevision', 'origin']) ||
        !isTeamDiscussionAgentId(member.agentId) || seen.has(member.agentId) ||
        !Number.isSafeInteger(member.selectionRevision) || Number(member.selectionRevision) < 0 ||
        !Object.values(AgentExecutionSelectionOrigin).includes(member.origin as AgentExecutionSelectionOrigin) ||
        (member.origin !== AgentExecutionSelectionOrigin.Legacy && Number(member.selectionRevision) < 1)) return fail();
    seen.add(member.agentId);
    return {
      agentId: member.agentId,
      selection: parseAgentExecutionSelectionShape(member.selection),
      selectionRevision: Number(member.selectionRevision),
      origin: member.origin as TeamMemberExecutionSelection['origin'],
    };
  });
}

/** Capture defaults once at the explicit source request, before native preparation. */
export function captureTeamMemberExecutionSelections(agents: readonly {
  id: string;
  model?: string;
  enabled: boolean;
  deletedAt?: number | null;
  executionSelection?: AgentExecutionSelection;
  executionRevision?: number;
}[], organizerAgentId: string): TeamMemberExecutionSelection[] {
  return parseTeamMemberExecutionSelections(agents.filter(agent => agent.enabled && !agent.deletedAt &&
    agent.id !== organizerAgentId).map(agent => ({
    agentId: agent.id,
    selection: agent.executionSelection ?? { runtimeId: 'openclaw', model: agent.id !== 'main' && agent.model?.trim()
      ? { kind: 'provider', ref: agent.model.trim() } : { kind: 'runtime-default' } },
    selectionRevision: agent.executionSelection ? agent.executionRevision : 0,
    origin: agent.executionSelection ? AgentExecutionSelectionOrigin.AssistantDefault : AgentExecutionSelectionOrigin.Legacy,
  })));
}
