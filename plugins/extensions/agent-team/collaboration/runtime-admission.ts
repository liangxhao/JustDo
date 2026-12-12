import { AgentExecutionRuntimeId, AgentExecutionUseCase } from '@app-plugin/sdk/agent-execution';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { getSessionEntryAsync, type SessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';

import { assertTeamRuntimeUseCase, type TeamRuntimeEvidence } from '../contracts/runtimeAdmission';

const builtin = (id: unknown) => id === undefined || id === '' || ['openclaw', 'auto', 'default'].includes(String(id));

/** A profile/default or a historical harness field never proves this run's producer. */
export async function assertNativeTeamRuntime(
  api: OpenClawPluginApi,
  identity: { sessionKey: string; sessionId?: string; runId: string },
  useCase: AgentExecutionUseCase,
  observedEntry?: SessionEntry,
): Promise<TeamRuntimeEvidence> {
  const read = () => getSessionEntryAsync({ sessionKey: identity.sessionKey, readConsistency: 'latest' });
  const entry = observedEntry ?? await read();
  const agentId = identity.sessionKey.split(':')[1];
  const config = api.runtime.config.current();
  const agent = config.agents?.entries?.[agentId];
  if (agent?.runtime?.type === 'acp' || entry?.acp) throw new Error('teamExecutionRuntimeNotVerified');
  const override = entry?.agentRuntimeOverride;
  const historicalHarness = entry?.agentHarnessId;
  const configuredAlternative = Object.values({ ...config.agents?.defaults?.models, ...agent?.models })
    .some(model => !builtin(model.agentRuntime?.id));
  if (builtin(override) && builtin(historicalHarness) && (override === AgentExecutionRuntimeId.OpenClaw || !configuredAlternative))
    return assertTeamRuntimeUseCase(undefined, AgentExecutionRuntimeId.OpenClaw, useCase, '');
  // Unknown/default routing with a possible external producer remains unverified.
  if (builtin(override) || !identity.sessionId || !entry || entry.sessionId !== identity.sessionId ||
      !(entry.lifecycleRevision === null || (typeof entry.lifecycleRevision === 'string' && entry.lifecycleRevision)))
    throw new Error('teamExecutionRuntimeNotVerified');
  const runtimeId = override!;
  if (entry.permissionMode !== 'full' || !entry.modelOverride || entry.providerOverride !== runtimeId)
    throw new Error('teamExecutionRuntimeNotVerified');
  const producer = await api.runtime.gateway.request<Record<string, unknown>>('acpx.agentRuntimes.describeRun', {
    runtimeId, sessionKey: identity.sessionKey, sessionId: identity.sessionId, runId: identity.runId,
  }, { scopes: ['operator.read'] });
  const current = await read();
  const producerUseCases = producer.verifiedUseCases;
  if (producer.active !== true || producer.proven !== true || typeof producer.ownerGeneration !== 'string' ||
      !producer.ownerGeneration || producer.runtimeId !== runtimeId ||
      producer.sessionKey !== identity.sessionKey || producer.sessionId !== identity.sessionId ||
      producer.runId !== identity.runId || producer.lifecycleRevision !== entry.lifecycleRevision ||
      producer.modelRef !== `${runtimeId}/${entry.modelOverride}` || !Array.isArray(producerUseCases) ||
      !producerUseCases.includes(AgentExecutionUseCase.Conversation) || !producerUseCases.includes(useCase) ||
      current?.sessionId !== entry.sessionId || current.lifecycleRevision !== entry.lifecycleRevision ||
      current.agentRuntimeOverride !== runtimeId || current.permissionMode !== entry.permissionMode ||
      current.providerOverride !== entry.providerOverride || current.modelOverride !== entry.modelOverride)
    throw new Error('teamExecutionRuntimeNotVerified');
  return { runtimeId, verifiedUseCases: Object.values(AgentExecutionUseCase).filter(kind => producerUseCases.includes(kind)) };
}
