import { realpath } from 'node:fs/promises';

import { AgentExecutionRuntimeId, AgentExecutionUseCase, SessionExecutionPreparationState,
  readSessionExecutionEvidence } from '@app-plugin/sdk/agent-execution';
import { APP_GATEWAY_REQUEST_TIMEOUT_MAX_MS } from '@app-plugin/sdk/main';

import { CollaborationGateway, type CollaborationRoom } from '../../contracts/collaboration';
import { parseCollaborationSourceSafety, type CollaborationSourceSafety } from '../../contracts/collaborationSourceSafety';
import { verifyTeamRuntimeUseCase } from '../../contracts/runtimeAdmission';
import type { TeamHostGatewayRequest, TeamHostSession, TeamHostStore } from '../ports';

const policy = (row: TeamHostSession | null) => row && JSON.stringify([
  row.agentId, row.cwd, row.permissionMode, row.executionMode, row.external,
  row.nativeSessionKey, row.historyBinding,
]);

export function resolveCollaborationRuntimeModel(request: TeamHostGatewayRequest, params: unknown,
  expiresAt: unknown): Promise<unknown> {
  const method = 'acpx.agentRuntimes.resolve';
  if (typeof expiresAt !== 'number') return request(method, params);
  const timeoutMs = Math.max(1, Math.min(APP_GATEWAY_REQUEST_TIMEOUT_MAX_MS, Math.floor(expiresAt - Date.now())));
  return request(method, params, { timeoutMs });
}

/** Native owns source configuration and returns a digest rather than exposing it to Main. */
export async function readCollaborationSourceSafety(input: {
  source: CollaborationRoom['members'][number];
  request: <T>(method: string, params: unknown) => Promise<T>;
  assertCurrent(): void;
  expected?: CollaborationSourceSafety;
}): Promise<CollaborationSourceSafety> {
  input.assertCurrent();
  const value = await input.request(CollaborationGateway.SourceSafety, { sessionKey: input.source.sessionKey,
    ...(input.expected ? { expected: input.expected } : {}) });
  input.assertCurrent();
  const receipt = parseCollaborationSourceSafety(value);
  if (receipt.sessionKey !== input.source.sessionKey ||
      (input.expected && JSON.stringify(receipt) !== JSON.stringify(input.expected)))
    throw new Error('teamCollaborationSourcePolicyUnsupported');
  return receipt;
}

/** Read only: an unknown preparation never allocates or confirms another native subject. */
export async function readCollaborationMemberReadiness(input: {
  member: CollaborationRoom['members'][number];
  store: Pick<TeamHostStore, 'getSession' | 'getSessionExecutionBinding'>;
  request: TeamHostGatewayRequest;
  assertCurrent(): void;
  expectedSessionId?: string;
  expiresAt?: unknown;
  source?: CollaborationRoom['members'][number];
  sourceSafety?: CollaborationSourceSafety;
  initializeSourceSubject?: boolean;
}): Promise<CollaborationSourceSafety | undefined> {
  const { member, store } = input;
  input.assertCurrent();
  const product = store.getSession(member.sessionId);
  if (!product || product.external || product.agentId !== member.agentId ||
      (product.nativeSessionKey !== undefined && product.nativeSessionKey !== member.sessionKey) ||
      (product.historyBinding && product.historyBinding.sessionKey !== member.sessionKey))
    throw new Error('collaborationInvalidMembers');
  const identity = policy(product);
  const binding = store.getSessionExecutionBinding?.(member.sessionId) ?? null;
  const bindingIdentity = JSON.stringify(binding);
  const assertCurrent = () => {
    input.assertCurrent();
    if (policy(store.getSession(member.sessionId)) !== identity ||
        JSON.stringify(store.getSessionExecutionBinding?.(member.sessionId) ?? null) !== bindingIdentity)
      throw new Error('teamFeatureStatusUnknown');
  };
  const described = await input.request<{ session?: Record<string, unknown> | null }>(
    'sessions.describe', { key: member.sessionKey, agentId: member.agentId },
  );
  assertCurrent();
  const native = described.session;
  if (!native || native.key !== member.sessionKey || typeof native.sessionId !== 'string' || !native.sessionId ||
      (native.agentId !== undefined && native.agentId !== member.agentId) ||
      !(native.lifecycleRevision === null ||
        (typeof native.lifecycleRevision === 'string' && native.lifecycleRevision.length > 0)) ||
      (input.expectedSessionId !== undefined && native.sessionId !== input.expectedSessionId) ||
      (product.historyBinding && native.sessionId !== product.historyBinding.nativeSessionId))
    throw new Error('teamFeatureStatusUnknown');
  const evidence = readSessionExecutionEvidence(native);
  if (!binding) {
    // Legacy OpenClaw members do not acquire a new default on continuation.
    if (native.acp || (native.agentRuntimeOverride !== undefined &&
        !['', 'openclaw', 'auto', 'default'].includes(String(native.agentRuntimeOverride))) ||
        (native.agentRuntime !== undefined && (!evidence || evidence.runtimeId !== AgentExecutionRuntimeId.OpenClaw)))
      throw new Error('teamExecutionRuntimeNotVerified');
    return;
  }
  const fixed = binding.nativeBinding;
  if (binding.sessionId !== member.sessionId || binding.agentId !== member.agentId ||
      binding.expectedSessionKey !== member.sessionKey ||
      binding.selection.runtimeId === AgentExecutionRuntimeId.OpenClaw ||
      binding.state !== SessionExecutionPreparationState.Confirmed || !fixed ||
      !binding.preparedModelRef || fixed.sessionKey !== member.sessionKey ||
      fixed.sessionId !== native.sessionId || fixed.lifecycleRevision !== native.lifecycleRevision ||
      fixed.runtimeId !== binding.selection.runtimeId || fixed.modelRef !== binding.preparedModelRef)
    throw new Error('teamFeatureStatusUnknown');
  const expectedPermission = { ask: 'guarded', auto: 'workspace', full: 'full' }[product.permissionMode];
  const sessionRoot = native.sessionRoot;
  if (native.acp || !evidence?.explicitRuntime || evidence.runtimeId !== fixed.runtimeId || evidence.modelRef !== fixed.modelRef ||
      product.executionMode !== 'local' || native.permissionMode !== expectedPermission ||
      typeof sessionRoot !== 'string' ||
      (sessionRoot !== product.cwd && (await realpath(product.cwd).catch(() => undefined)) !== sessionRoot))
    throw new Error('teamExecutionRuntimeNotVerified');
  if (!input.source) throw new Error('teamCollaborationSourcePolicyUnsupported');
  const sourceSafety = await readCollaborationSourceSafety({ source: input.source,
    request: input.request, assertCurrent, expected: input.sourceSafety });
  const inventory = await input.request('acpx.agentRuntimes.list', {});
  assertCurrent();
  await verifyTeamRuntimeUseCase({ inventory, selection: binding.selection, expectedModelRef: fixed.modelRef,
    useCase: AgentExecutionUseCase.Collaboration, permissionMode: product.permissionMode,
    resolve: params => resolveCollaborationRuntimeModel(input.request, params, input.expiresAt) });
  assertCurrent();
  const reserved = await input.request<{ sessionKey?: unknown; sessionId?: unknown; lifecycleRevision?: unknown }>(
    CollaborationGateway.ReserveSubject, { sessionKey: member.sessionKey, sessionId: fixed.sessionId,
      lifecycleRevision: fixed.lifecycleRevision, runtimeId: fixed.runtimeId, modelRef: fixed.modelRef,
      sessionRoot, sourceSafety, allowCreate: input.initializeSourceSubject === true });
  assertCurrent();
  if (reserved.sessionKey !== member.sessionKey || reserved.sessionId !== fixed.sessionId ||
      reserved.lifecycleRevision !== fixed.lifecycleRevision) throw new Error('teamCollaborationSourcePolicyUnsupported');
  return readCollaborationSourceSafety({ source: input.source, request: input.request, assertCurrent, expected: sourceSafety });
}
