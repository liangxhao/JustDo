import { readErrorDisplayMessage } from './errorDisplay';

export type AgentDeliveryEvent = 'agent' | 'session.tool';

export const TERMINAL_GUARD_OBSERVATION_KEY = 'justdoTerminalGuardObservation';

export interface TerminalGuardObservation {
  token: string;
  action: 'update' | 'commit' | 'rollback';
}

export interface NormalizedAgentEvent {
  runId: string;
  sessionKey: string | null;
  sessionId: string | null;
  lifecycleGeneration: string | null;
  agentId: string | null;
  spawnedBy: string | null;
  agentSeq: number;
  frameSeq: number | null;
  deliveryEvent: AgentDeliveryEvent;
  stream: string;
  timestamp: number;
  data: Record<string, unknown>;
}

/** Preparation and model call observations may belong to auxiliary work in the same session. */
export function isModelLifecycleProgress(event: NormalizedAgentEvent): boolean {
  return event.stream === 'lifecycle' && event.data.phase === 'progress' &&
    (event.data.stage === 'preparing' || event.data.stage === 'waiting_model');
}

export function isNativeRunTimeout(data: { status?: unknown; stopReason?: unknown }): boolean {
  return data.stopReason === 'timeout' || data.status === 'timeout' || data.status === 'timed_out';
}

export const MESSAGE_COMMENTARY_SNAPSHOT = 'message' as const;

/** Native model-message identity; a present ID set proves message completion. */
export interface AssistantTextScope {
  id: string;
  commentaryItemIds?: string[];
  /** The preamble text is a complete commentary snapshot of this native message. */
  commentarySnapshot?: typeof MESSAGE_COMMENTARY_SNAPSHOT;
}

export function readAssistantTextScope(data: Record<string, unknown>): AssistantTextScope | null {
  const scope = asRecord(data.assistantTextScope);
  const id = nonEmptyString(scope?.id);
  if (!scope || !id) return null;
  const snapshot =
    scope.commentarySnapshot === MESSAGE_COMMENTARY_SNAPSHOT
      ? { commentarySnapshot: MESSAGE_COMMENTARY_SNAPSHOT }
      : {};
  if (scope.commentaryItemIds === undefined) return { id, ...snapshot };
  if (!Array.isArray(scope.commentaryItemIds)) return null;
  const ids = scope.commentaryItemIds.map(nonEmptyString);
  if (ids.some(value => value === null)) return null;
  return { id, commentaryItemIds: ids as string[], ...snapshot };
}

export interface NormalizedChatEvent {
  runId: string | null;
  sessionKey: string;
  sessionId: string | null;
  lifecycleGeneration: string | null;
  frameSeq: number | null;
  /** Native run sequence carried by the chat payload, never the WS frame sequence. */
  sourceSeq?: number;
  /** Exact terminal time from a verified native run receipt, when available. */
  endedAt?: number;
  state: 'delta' | 'final' | 'aborted' | 'error';
  yielded?: true;
  message?: unknown;
  deltaText?: string;
  replace: boolean;
  errorMessage?: string;
}

export interface AgentEventNormalizationResult {
  event: NormalizedAgentEvent | null;
  reason?: 'invalid-payload' | 'missing-run' | 'missing-sequence' | 'missing-stream';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readTerminalGuardObservation(
  data: Record<string, unknown>,
): TerminalGuardObservation | null {
  const value = asRecord(data[TERMINAL_GUARD_OBSERVATION_KEY]);
  const token = nonEmptyString(value?.token);
  const action = value?.action;
  if (!token || (action !== 'update' && action !== 'commit' && action !== 'rollback')) {
    return null;
  }
  return { token, action };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function safeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function finiteTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    const normalized = nonEmptyString(value);
    if (normalized) return normalized;
  }
  return null;
}

export function normalizeAgentEvent(params: {
  deliveryEvent: AgentDeliveryEvent;
  payload: unknown;
  frameSeq?: unknown;
  now?: number;
}): AgentEventNormalizationResult {
  const payload = asRecord(params.payload);
  if (!payload) return { event: null, reason: 'invalid-payload' };

  const data = asRecord(payload.data) ?? {};
  const runId = nonEmptyString(payload.runId);
  if (!runId) return { event: null, reason: 'missing-run' };

  const agentSeq = safeInteger(payload.seq);
  if (agentSeq === null) {
    return { event: null, reason: 'missing-sequence' };
  }

  const stream = nonEmptyString(payload.stream);
  if (!stream) return { event: null, reason: 'missing-stream' };

  const now = finiteTimestamp(params.now, Date.now());
  return {
    event: {
      runId,
      sessionKey: firstString(
        payload.sessionKey,
        payload.session,
        payload.key,
        data.sessionKey,
        data.session,
        data.key,
      ),
      sessionId: firstString(payload.sessionId, data.sessionId),
      lifecycleGeneration: firstString(
        payload.lifecycleGeneration,
        payload.gatewayGeneration,
        data.lifecycleGeneration,
        data.gatewayGeneration,
      ),
      agentId: firstString(payload.agentId, data.agentId),
      spawnedBy: firstString(payload.spawnedBy, data.spawnedBy),
      agentSeq,
      frameSeq: safeInteger(params.frameSeq),
      deliveryEvent: params.deliveryEvent,
      stream,
      timestamp: finiteTimestamp(payload.ts ?? payload.timestamp ?? data.ts, now),
      data,
    },
  };
}

export function normalizeChatEvent(params: {
  payload: unknown;
  frameSeq?: unknown;
}): NormalizedChatEvent | null {
  const payload = asRecord(params.payload);
  if (!payload) return null;
  const state = payload.state;
  if (state !== 'delta' && state !== 'final' && state !== 'aborted' && state !== 'error') {
    return null;
  }
  const sessionKey = nonEmptyString(payload.sessionKey);
  if (!sessionKey) return null;
  const sourceSeq = safeInteger(payload.seq);
  const errorMessage = typeof payload.errorMessage === 'string' ? payload.errorMessage : undefined;
  const displayError = state === 'error' ? readErrorDisplayMessage(errorMessage, payload.errorDetail) : errorMessage;

  return {
    runId: nonEmptyString(payload.runId),
    sessionKey,
    sessionId: nonEmptyString(payload.sessionId),
    lifecycleGeneration: firstString(payload.lifecycleGeneration, payload.gatewayGeneration),
    frameSeq: safeInteger(params.frameSeq),
    state,
    ...(state === 'final' && payload.yielded === true ? { yielded: true as const } : {}),
    ...(sourceSeq !== null ? { sourceSeq } : {}),
    ...(payload.message !== undefined ? { message: payload.message } : {}),
    ...(typeof payload.deltaText === 'string' ? { deltaText: payload.deltaText } : {}),
    replace: payload.replace === true,
    ...(typeof displayError === 'string' && (displayError || errorMessage !== undefined)
      ? { errorMessage: displayError }
      : {}),
  };
}
