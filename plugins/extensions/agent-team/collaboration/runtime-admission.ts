import { AgentExecutionRuntimeId, AgentExecutionUseCase } from '@app-plugin/sdk/agent-execution';
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';
import { getSessionEntry } from 'openclaw/plugin-sdk/session-store-runtime';

import { assertTeamRuntimeUseCase, type TeamRuntimeEvidence } from '../contracts/runtimeAdmission';

const builtin = (id: unknown) => id === undefined || id === '' || ['openclaw', 'auto', 'default'].includes(String(id));

/** A profile/default or a historical harness field never proves this run's producer. */
export async function assertNativeTeamRuntime(
  api: OpenClawPluginApi,
  identity: { sessionKey: string; sessionId?: string; runId: string },
  useCase: AgentExecutionUseCase,
): Promise<TeamRuntimeEvidence> {
  const read = () => getSessionEntry({ sessionKey: identity.sessionKey, readConsistency: 'latest' });
  const entry = read();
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
  const permissionMode = ({ guarded: 'ask', workspace: 'auto', full: 'full' } as Record<string, string>)[entry.permissionMode ?? ''];
  const rpc = <T>(method: string, params: Record<string, unknown>) =>
    api.runtime.gateway.request<T>(method, params, { scopes: ['operator.read'] });
  const inventory = await rpc('acpx.agentRuntimes.list', {});
  if (typeof entry.modelOverride !== 'string' || !entry.modelOverride || entry.providerOverride !== runtimeId)
    throw new Error('teamExecutionRuntimeNotVerified');
  const evidence = assertTeamRuntimeUseCase(inventory, runtimeId, useCase, permissionMode);
  const producer = await rpc<Record<string, unknown>>('acpx.agentRuntimes.describeRun', {
    runtimeId, sessionKey: identity.sessionKey, sessionId: identity.sessionId, runId: identity.runId,
  });
  const current = read();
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
  return { ...evidence, verifiedUseCases: evidence.verifiedUseCases.filter(kind => producerUseCases.includes(kind)) };
}
