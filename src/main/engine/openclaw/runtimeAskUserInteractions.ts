import type { AppExecutionSessionQuery } from '@app-plugin/sdk/execution-source';
import type { AppExecutionSessionOwner } from '@app-plugin/sdk/main';
import { BrowserWindow } from 'electron';

import {
  type AskUserInteractionEnvelope,
  AskUserInteractionEvent,
  AskUserQuestionGateway,
  type AskUserRequest,
  parseAskUserAnswers,
  parseAskUserRequest,
} from '../../../shared/cowork/interactions/askUserQuestion';
import {
  CoworkInteractionIpc,
  CoworkInteractionKind,
  type CoworkInteractionOrigin,
} from '../../../shared/cowork/interactions/interactions';
import { OpenClawToolName } from '../../../shared/plugins/nativeIds';
import { coworkLog } from '../../cowork/coworkLogger';
import type { CoworkStore } from '../../data/coworkStore';
import { isRecord } from '../gateway/helpers';
import type { GatewayClientLike } from '../gateway/types';
import { ASK_USER_TERMINAL_CACHE_SIZE } from './runtimeAdapterSupport';
export interface AskUserBinding {
  client: GatewayClientLike;
  generation: number;
  request: AskUserRequest;
  revision: number;
  withdrawalRevision: number;
  claimedPluginId?: string;
  origin?: CoworkInteractionOrigin;
  reply?: { unconfirmed: boolean };
}
export type ExecutionSessionResolver = (
  query: AppExecutionSessionQuery,
) => Promise<
  (AppExecutionSessionOwner & { pluginId?: string; nativePluginId?: string; epoch?: string }) | null
>;
export interface RuntimeAskUserInteractionsContext {
  readonly store: CoworkStore;
  readonly emit: (eventName: string, ...args: unknown[]) => boolean;
  readonly resolveSessionIdBySessionKey: (sessionKey: string) => string | null;
  readonly resolveAskUserSessionId: (request: AskUserRequest) => string;
  readonly terminalAskUserIds: Set<string>;
  readonly pendingAskUserRequests: Map<string, AskUserRequest>;
  readonly pendingAskUserBindings: Map<string, AskUserBinding>;
  readonly askUserOriginRefresh: { revision: number; pending?: Promise<void> };
  readonly executionSessionResolver: ExecutionSessionResolver | undefined;
  readonly isNativeOnlyExecutionSource: ((nativePluginId: string) => boolean) | undefined;
  readonly sendCoworkInteraction: (interaction: AskUserInteractionEnvelope) => void;
  readonly toAskUserInteraction: (request: AskUserRequest) => AskUserInteractionEnvelope;
  readonly rememberTerminalAskUser: (requestId: string) => void;
  readonly sendAskUserDismiss: (requestId: string) => void;
  readonly gatewayClient: GatewayClientLike | null;
  readonly gatewayClientGeneration: number;
  readonly ensureGatewayClientReady: () => Promise<void>;
  readonly requireGatewayClient: () => GatewayClientLike;
  readonly readPendingAskUserInteractions: (
    client: GatewayClientLike,
  ) => Promise<AskUserInteractionEnvelope[]>;
}

export function resolveAskUserSessionId(
  this: RuntimeAskUserInteractionsContext,
  request: AskUserRequest,
): string {
  const origin = this.pendingAskUserBindings.get(request.requestId)?.origin;
  if (origin) return origin.ownerSessionId ?? '';
  return request.sessionKey ? (this.resolveSessionIdBySessionKey(request.sessionKey) ?? '') : '';
}

export function toAskUserInteraction(
  this: RuntimeAskUserInteractionsContext,
  request: AskUserRequest,
): AskUserInteractionEnvelope {
  const sessionId = this.resolveAskUserSessionId(request);
  return {
    sessionId,
    request: {
      requestId: request.requestId,
      toolName: OpenClawToolName.ASK_USER_QUESTION,
      interactionKind: CoworkInteractionKind.STRUCTURED_QUESTION,
      ...(this.pendingAskUserBindings.get(request.requestId)?.origin
        ? { origin: this.pendingAskUserBindings.get(request.requestId)!.origin }
        : {}),
      toolInput: {
        questions: request.questions,
        waitPolicy: request.waitPolicy,
        ...(request.expiresAt ? { expiresAt: request.expiresAt } : {}),
        ...(request.sessionKey ? { sessionKey: request.sessionKey } : {}),
        sessionId,
        ...(request.source ? { source: request.source } : {}),
        ...(request.createdAt !== undefined ? { createdAt: request.createdAt } : {}),
      },
    },
  };
}

export function sendCoworkInteraction(
  this: RuntimeAskUserInteractionsContext,
  interaction: AskUserInteractionEnvelope,
): void {
  this.emit(AskUserInteractionEvent.Changed, { sessionId: interaction.sessionId });
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(CoworkInteractionIpc.Stream, interaction);
    }
  }
}

export function sendAskUserDismiss(this: RuntimeAskUserInteractionsContext, requestId: string): void {
  this.emit(AskUserInteractionEvent.Changed, { requestId });
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(CoworkInteractionIpc.Dismiss, { requestId });
    }
  }
}

export function rememberTerminalAskUser(
  this: RuntimeAskUserInteractionsContext,
  requestId: string,
): void {
  this.terminalAskUserIds.add(requestId);
  while (this.terminalAskUserIds.size > ASK_USER_TERMINAL_CACHE_SIZE) {
    const oldestRequestId = this.terminalAskUserIds.values().next().value;
    if (typeof oldestRequestId !== 'string') break;
    this.terminalAskUserIds.delete(oldestRequestId);
  }
}

function bindAskUserRequest(
  this: RuntimeAskUserInteractionsContext,
  request: AskUserRequest,
  client: GatewayClientLike,
): AskUserBinding | null {
  const existing = this.pendingAskUserBindings.get(request.requestId);
  if (
    existing &&
    (existing.client !== client ||
      existing.generation !== this.gatewayClientGeneration ||
      JSON.stringify(existing.request) !== JSON.stringify(request))
  )
    return null;
  const binding = existing ?? {
    client,
    generation: this.gatewayClientGeneration,
    request,
    revision: 0,
    withdrawalRevision: 0,
  };
  this.pendingAskUserRequests.set(request.requestId, binding.request);
  this.pendingAskUserBindings.set(request.requestId, binding);
  return binding;
}
function currentAskUserBinding(
  this: RuntimeAskUserInteractionsContext,
  binding: AskUserBinding,
): boolean {
  return (
    this.gatewayClient === binding.client &&
    this.gatewayClientGeneration === binding.generation &&
    this.pendingAskUserBindings.get(binding.request.requestId) === binding &&
    this.pendingAskUserRequests.get(binding.request.requestId) === binding.request &&
    !this.terminalAskUserIds.has(binding.request.requestId)
  );
}
function isNativeOnlyQuestion(
  this: RuntimeAskUserInteractionsContext,
  binding: AskUserBinding,
): boolean {
  const owner = binding.request.source?.ownerPluginId;
  if (!owner || binding.claimedPluginId) return false;
  try {
    return this.isNativeOnlyExecutionSource?.(owner) === true;
  } catch {
    return false;
  }
}
async function projectAskUserOrigin(
  this: RuntimeAskUserInteractionsContext,
  binding: AskUserBinding,
  publish = true,
): Promise<boolean> {
  const revision = ++binding.revision;
  const request = binding.request;
  const source = request.source;
  const sessionKey = source?.sessionKey ?? request.sessionKey ?? '';
  const direct = !source?.ownerPluginId ? this.resolveSessionIdBySessionKey(sessionKey) : null;
  const nativeOnly = isNativeOnlyQuestion.call(this, binding);
  let owner: Awaited<ReturnType<ExecutionSessionResolver>> = null;
  let failed = false;
  if (source && !nativeOnly && this.executionSessionResolver) {
    try {
      owner = await this.executionSessionResolver({
        sessionKey,
        nativeSessionId: source.nativeSessionId,
        runId: source.runId,
        ...(source.lifecycleRevision !== undefined
          ? { lifecycleRevision: source.lifecycleRevision }
          : {}),
        ...(source.ownerPluginId ? { ownerPluginId: source.ownerPluginId } : {}),
      });
    } catch {
      failed = true;
    }
  }
  if (!currentAskUserBinding.call(this, binding) || revision !== binding.revision) return false;
  const nativeOwnerMatches =
    !source?.ownerPluginId || owner?.nativePluginId === source.ownerPluginId;
  if (owner?.pluginId && nativeOwnerMatches) binding.claimedPluginId ??= owner.pluginId;
  const validOwner =
    owner &&
    nativeOwnerMatches &&
    (!owner.ownerSessionId || this.store.getSession(owner.ownerSessionId)) &&
    (!binding.claimedPluginId || owner.pluginId === binding.claimedPluginId);
  const ownerSessionId = validOwner ? owner.ownerSessionId : (direct ?? undefined);
  const available =
    !failed &&
    owner?.pending !== true &&
    (binding.claimedPluginId || source?.ownerPluginId ? Boolean(validOwner) || nativeOnly : true);
  const agent = source?.agentId ? this.store.getAgent(source.agentId) : null;
  binding.origin = {
    sessionKey,
    ...(source
      ? {
          nativeSessionId: source.nativeSessionId,
          toolCallId: source.toolCallId,
          runId: source.runId,
          ...(source.agentId ? { agentId: source.agentId } : {}),
        }
      : {}),
    ...(request.createdAt !== undefined ? { createdAt: request.createdAt } : {}),
    ...(ownerSessionId ? { ownerSessionId } : {}),
    ...(owner?.label || agent?.name ? { label: owner?.label ?? agent!.name } : {}),
    ...(binding.claimedPluginId ? { pluginId: binding.claimedPluginId } : {}),
    ...(validOwner && owner.epoch ? { epoch: owner.epoch } : {}),
    available,
  };
  if (publish) this.sendCoworkInteraction(this.toAskUserInteraction(request));
  return true;
}
export function refreshExecutionSessionInteractions(
  this: RuntimeAskUserInteractionsContext,
  metadataOnly = false,
): Promise<void> {
  const state = this.askUserOriginRefresh;
  state.revision++;
  // Lifecycle withdrawal hides old UI synchronously. An ordinary receipt only
  // rechecks the association, preserving its confirmed display while awaiting
  // Native evidence. Replies always perform their own exact source check.
  for (const binding of this.pendingAskUserBindings.values()) {
    if (binding.origin?.available && isNativeOnlyQuestion.call(this, binding)) continue;
    binding.revision++;
    if (!metadataOnly && (binding.claimedPluginId || binding.request.source?.ownerPluginId))
      binding.withdrawalRevision++;
    if (
      !metadataOnly &&
      (binding.claimedPluginId || binding.request.source?.ownerPluginId) &&
      binding.origin?.available
    ) {
      binding.origin = { ...binding.origin, available: false };
      this.sendCoworkInteraction(this.toAskUserInteraction(binding.request));
    }
  }
  if (state.pending) return state.pending;
  const work = async (): Promise<void> => {
    let revision: number;
    do {
      revision = state.revision;
      await Promise.all(
        [...this.pendingAskUserBindings.values()].map(binding =>
          binding.origin?.available && isNativeOnlyQuestion.call(this, binding)
            ? Promise.resolve(true)
            : projectAskUserOrigin.call(this, binding),
        ),
      );
    } while (revision !== state.revision);
  };
  const pending = work().finally(() => {
    if (state.pending === pending) state.pending = undefined;
  });
  state.pending = pending;
  return pending;
}

export function handleAskUserRequested(
  this: RuntimeAskUserInteractionsContext,
  payload: unknown,
): void {
  const request = parseAskUserRequest(payload);
  if (!request) {
    coworkLog('WARN', 'OpenClawRuntime', 'Ignored malformed ask_user_question request');
    return;
  }
  if (this.terminalAskUserIds.has(request.requestId)) return;
  const client = this.gatewayClient;
  if (!client) return;
  const binding = bindAskUserRequest.call(this, request, client);
  if (!binding) return;
  void projectAskUserOrigin.call(this, binding).catch((): void => undefined);
}

export function handleAskUserResolved(
  this: RuntimeAskUserInteractionsContext,
  payload: unknown,
): void {
  if (
    !isRecord(payload) ||
    typeof payload.requestId !== 'string' ||
    !payload.requestId.trim() ||
    !['answered', 'cancelled', 'timeout'].includes(String(payload.status))
  ) {
    return;
  }
  const requestId = payload.requestId.trim();
  this.rememberTerminalAskUser(requestId);
  this.pendingAskUserBindings.delete(requestId);
  if (!this.pendingAskUserRequests.delete(requestId)) return;
  this.sendAskUserDismiss(requestId);
}

export async function readPendingAskUserInteractions(
  this: RuntimeAskUserInteractionsContext,
  client: GatewayClientLike,
): Promise<AskUserInteractionEnvelope[]> {
  const generation = this.gatewayClientGeneration;
  const prior = new Map(this.pendingAskUserBindings);
  // Only a read started after an uncertain send can prove it still waits.
  // An older in-flight snapshot must never unlock a possible Native effect.
  const unconfirmedReplies = new Map<string, NonNullable<AskUserBinding['reply']>>();
  for (const [id, binding] of prior) {
    if (binding.reply?.unconfirmed) unconfirmedReplies.set(id, binding.reply);
  }
  const result = await client.request(AskUserQuestionGateway.LIST, {});
  if (client !== this.gatewayClient || generation !== this.gatewayClientGeneration) return [];
  if (!isRecord(result) || !Array.isArray(result.requests)) {
    throw new Error('ask_user_question list returned an invalid payload.');
  }
  const interactions: AskUserInteractionEnvelope[] = [];
  const seen = new Set<string>();
  let complete = true;
  for (const [index, rawRequest] of result.requests.entries()) {
    const request = parseAskUserRequest(rawRequest);
    if (!request) {
      complete = false;
      coworkLog('WARN', 'OpenClawRuntime', 'Ignored malformed ask_user_question list entry', {
        index,
      });
      continue;
    }
    if (this.terminalAskUserIds.has(request.requestId)) continue;
    seen.add(request.requestId);
    const binding = bindAskUserRequest.call(this, request, client);
    if (!binding) continue;
    if (binding.reply && unconfirmedReplies.get(request.requestId) === binding.reply)
      delete binding.reply;
    await projectAskUserOrigin.call(this, binding, false);
    if (!currentAskUserBinding.call(this, binding)) continue;
    interactions.push(this.toAskUserInteraction(request));
  }
  if (client !== this.gatewayClient || generation !== this.gatewayClientGeneration) return [];
  for (const [id, binding] of complete ? prior : []) {
    if (seen.has(id) || this.pendingAskUserBindings.get(id) !== binding) continue;
    this.pendingAskUserBindings.delete(id);
    this.pendingAskUserRequests.delete(id);
    this.rememberTerminalAskUser(id);
    this.sendAskUserDismiss(id);
  }
  return interactions;
}

export async function listPendingStructuredQuestions(
  this: RuntimeAskUserInteractionsContext,
): Promise<AskUserInteractionEnvelope[]> {
  await this.ensureGatewayClientReady();
  return this.readPendingAskUserInteractions(this.requireGatewayClient());
}

export async function resolveAskUserInteraction(
  this: RuntimeAskUserInteractionsContext,
  requestId: string,
  response:
    | { behavior: 'submit'; answers: unknown }
    | { behavior: 'cancel' },
  options?: { assertCurrent: () => void },
): Promise<{ sessionId: string }> {
  options?.assertCurrent();
  const normalizedRequestId = requestId.trim();
  const pending = this.pendingAskUserRequests.get(normalizedRequestId);
  if (!normalizedRequestId || !pending) {
    throw new Error('This question is not an active JustDo ask_user_question interaction.');
  }
  const answers =
    response.behavior === 'submit'
      ? parseAskUserAnswers(response.answers, pending.questions)
      : undefined;
  if (response.behavior === 'submit' && !answers) {
    throw new Error('The submitted answers do not match the pending question.');
  }
  const binding = this.pendingAskUserBindings.get(normalizedRequestId);
  if (!binding || !currentAskUserBinding.call(this, binding))
    throw new Error('The question connection changed.');
  if (binding.reply?.unconfirmed) {
    const withdrawalRevision = binding.withdrawalRevision;
    // This is a fresh human retry. First prove the previous uncertain send
    // left this exact request pending; never replay it from a background read.
    await this.readPendingAskUserInteractions(binding.client);
    if (!currentAskUserBinding.call(this, binding))
      throw new Error('The question connection changed.');
    if (binding.withdrawalRevision !== withdrawalRevision)
      throw new Error('The question source is unavailable.');
  }
  if (binding.reply) {
    throw new Error(
      binding.reply.unconfirmed
        ? 'The previous answer is not yet confirmed. Refresh pending questions before trying again.'
        : 'This question is already being answered.',
    );
  }
  // This claim belongs to the exact request/connection binding, not a window.
  // Take it before source projection so competing windows cannot both send.
  const reply = { unconfirmed: false };
  binding.reply = reply;
  let nativeSendStarted = false;
  try {
    const withdrawalRevision = binding.withdrawalRevision;
    let projected = await projectAskUserOrigin.call(this, binding, false);
    if (
      !projected &&
      currentAskUserBinding.call(this, binding) &&
      binding.withdrawalRevision === withdrawalRevision &&
      binding.origin?.available === true
    ) {
      // An unrelated receipt may supersede the first read. Recheck this source
      // once before sending; never retry an answer that reached Native.
      projected = await projectAskUserOrigin.call(this, binding, false);
    }
    if (
      !projected ||
      !currentAskUserBinding.call(this, binding) ||
      binding.withdrawalRevision !== withdrawalRevision ||
      binding.origin?.available !== true
    ) {
      // A reply can supersede an in-flight metadata refresh. Publish this fresh
      // negative proof so the old, display-only form does not remain visible.
      if (
        projected &&
        currentAskUserBinding.call(this, binding) &&
        binding.origin?.available === false
      )
        this.sendCoworkInteraction(this.toAskUserInteraction(pending));
      throw new Error('The question source is unavailable.');
    }
    const client = binding.client;
    const ownerSessionId = binding.origin.ownerSessionId ?? '';
    options?.assertCurrent();
    nativeSendStarted = true;
    const result = await client.request(AskUserQuestionGateway.RESOLVE, {
      requestId: normalizedRequestId,
      behavior: response.behavior,
      ...(answers ? { answers } : {}),
      ...(pending.source ? { source: pending.source } : {}),
    });
    if (client !== this.gatewayClient || binding.generation !== this.gatewayClientGeneration)
      throw new Error('The question connection changed.');
    const resultSource =
      isRecord(result) && pending.source
        ? parseAskUserRequest({ ...pending, source: result.source })?.source
        : undefined;
    if (
      !isRecord(result) ||
      result.requestId !== normalizedRequestId ||
      !['answered', 'cancelled'].includes(String(result.status)) ||
      (pending.source && JSON.stringify(resultSource) !== JSON.stringify(pending.source))
    ) {
      throw new Error('ask_user_question resolve returned an invalid payload.');
    }
    this.rememberTerminalAskUser(normalizedRequestId);
    this.pendingAskUserBindings.delete(normalizedRequestId);
    if (this.pendingAskUserRequests.delete(normalizedRequestId)) {
      this.sendAskUserDismiss(normalizedRequestId);
    }
    return { sessionId: ownerSessionId };
  } catch (error) {
    if (nativeSendStarted) {
      // A failed acknowledgement does not prove Native rejected the answer.
      // Reconcile once without replaying it; preserve the claim if this read
      // also fails. An exact later pending snapshot can release the claim.
      reply.unconfirmed = true;
      if (currentAskUserBinding.call(this, binding))
        await this.readPendingAskUserInteractions(binding.client).catch((): void => undefined);
    }
    throw error;
  } finally {
    if (binding.reply === reply && !reply.unconfirmed) delete binding.reply;
  }
}

export async function reconcilePendingAskUserInteractions(
  this: RuntimeAskUserInteractionsContext,
  generation: number,
): Promise<void> {
  const client = this.gatewayClient;
  if (!client) return;
  try {
    const askUserInteractions = await this.readPendingAskUserInteractions(client);
    if (generation !== this.gatewayClientGeneration || client !== this.gatewayClient) return;
    for (const { request: { requestId } } of askUserInteractions) {
      const binding = this.pendingAskUserBindings.get(requestId);
      if (binding && currentAskUserBinding.call(this, binding))
        this.sendCoworkInteraction(this.toAskUserInteraction(binding.request));
    }
  } catch (error) {
    coworkLog('WARN', 'OpenClawRuntime', 'Failed to recover pending ask_user_question requests', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function dismissAllAskUserInteractions(this: RuntimeAskUserInteractionsContext): void {
  this.askUserOriginRefresh.revision++;
  this.pendingAskUserBindings.clear();
  for (const requestId of this.pendingAskUserRequests.keys()) {
    this.sendAskUserDismiss(requestId);
  }
  this.pendingAskUserRequests.clear();
  this.terminalAskUserIds.clear();
}
