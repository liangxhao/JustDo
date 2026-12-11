import { randomUUID } from 'node:crypto';

import { toGatewayAttachment } from '../../../shared/cowork/attachments';
import {
  AutomaticErrorRetryDisposition as Disposition,
  AutomaticErrorRetryPhase as Phase,
  type AutomaticErrorRetryPresentation,
} from '../../../shared/cowork/automaticErrorRetry';
import { normalizeSessionGoal, type SessionGoal, SessionGoalStatus } from '../../../shared/cowork/sessionGoal';
import { normalizeAgentEvent, readTerminalGuardObservation } from '../../../shared/openclaw/agentEvent';
import { isKnownAutomaticRetryFailureCopy } from '../../../shared/openclaw/automaticErrorRetryDisplay';
import { toOpenClawSessionPermissionMode } from '../../../shared/security/approvals';
import type { CoworkStore } from '../../data/coworkStore';
import type { CoworkEngineRouter } from '../../engine/cowork/coworkEngineRouter';
import { isRecord } from '../../engine/gateway/helpers';
import { prepareNativeSendBinding } from '../../engine/gateway/nativeSendAdmission';
import type { GatewayClientLike, GatewayEventFrame } from '../../engine/gateway/types';
import type { AutomaticErrorRetryBinding, AutomaticErrorRetrySettledReceipt } from '../../engine/openclaw/automaticErrorRetry/coordinator';
import { readAutomaticErrorRetryFailureCode, readNativeRetryFailureCode } from '../../engine/openclaw/automaticErrorRetry/failureCode';
import { waitForAutomaticErrorRetry } from '../../engine/openclaw/automaticErrorRetry/retryDecision';
import type { OpenClawRuntimeAdapter } from '../../engine/openclaw/openclawRuntimeAdapter';
import { readPublishedRetryBudget } from '../../openclaw/config/retryBudgetPublication';
import type { OpenClawEngineStatus } from '../../openclaw/runtime/openclawEngineManager';
import { assertStorageExecutionAdmission } from '../../storage/relocationAdmission';
import { appServerNativeMessageRunIds, projectCodexHistory } from '../appServer/protocol/appServerHistory';
import { createAppServerHistoryReader } from '../appServer/protocol/appServerHistoryReader';
import { ExternalAgentProgress } from './externalAgentProgress';
import {
  ExternalAgentCancelledError,
  type ExternalAgentExecution,
  ExternalAgentExecutionOutcome,
  type ExternalAgentNativeBinding,
  ExternalAgentOutcomeUnknownError,
  ExternalAgentStreamError,
} from './externalAgentTypes';

export type { ExternalAgentNativeBinding, ExternalAgentRunHooks } from './externalAgentTypes';

interface Dependencies {
  getStore: () => CoworkStore;
  getRouter: () => CoworkEngineRouter;
  getRuntime: () => OpenClawRuntimeAdapter | null;
  ensureReady: () => Promise<Pick<OpenClawEngineStatus, 'phase' | 'message'>>;
}

interface ReconciliationTiming {
  timeoutMs?: number;
  pollIntervalMs?: number;
  outputRecoveryTimeoutMs?: number;
  progressTimeoutMs?: number;
  retryDelayMs?: number;
}

interface NativeSessionIdentity {
  sessionId: string;
  lifecycleRevision: string;
  activeRunIds?: string[];
  lastRunId?: string;
  goal?: SessionGoal;
}

type NativeReplyPayload = {
  text?: string;
  mediaUrl?: string;
  mediaUrls?: string[];
};

interface RecoveredReply {
  payloads: NativeReplyPayload[];
  isCurrent: () => boolean;
}

interface WaitReply extends RecoveredReply {
  assertCurrentIdentity: (signal: AbortSignal) => Promise<void>;
}

interface NativeResult {
  runId?: string;
  status: string;
  outputRecovered?: boolean;
  summary?: string;
  result?: {
    meta?: {
      yielded?: boolean;
      terminalReply?: { disposition?: string; text?: string };
    };
    payloads?: NativeReplyPayload[];
  };
}

interface SettledResult extends NativeResult {
  terminalReplyText?: string;
  retryReceipt?: AutomaticErrorRetrySettledReceipt;
  waitReply?: WaitReply;
}

interface NativeReceipt {
  runId?: string;
  status?: string;
  endedAt?: number;
  yielded?: boolean;
  pendingError?: boolean;
  error?: string;
  stopReason?: string;
  timeoutPhase?: string;
  terminalReply?: { disposition?: string; text?: string };
  payloads?: unknown;
}

interface RetryAttemptContext {
  predecessorRunId: string;
  binding: AutomaticErrorRetryBinding;
  client: GatewayClientLike;
  assertCurrent(): void;
}

type AttemptSettlement = {
  binding: AutomaticErrorRetryBinding;
  client: GatewayClientLike;
  receipt?: AutomaticErrorRetrySettledReceipt;
  outcome: ExternalAgentExecutionOutcome;
};

type RetryPresentation = Omit<AutomaticErrorRetryPresentation, 'revision'>;

const cancelledBeforeSubmission = (signal: AbortSignal): ExternalAgentCancelledError | ExternalAgentStreamError =>
  signal.reason instanceof ExternalAgentStreamError
    ? signal.reason : new ExternalAgentCancelledError('Task cancelled before native submission.');

const retrySourceIdentity = (store: CoworkStore, sessionId: string): string => {
  const session = store.getSession(sessionId);
  return JSON.stringify(session && [session.agentId, session.cwd, session.permissionMode, session.modelRef,
    session.activeSkillIds, session.nativeSessionKey, session.historyBinding, session.nativeParentSessionId]);
};

type AttemptInput = Parameters<ExternalAgentExecution>[0] & {
  retry?: RetryAttemptContext;
  onAttemptSettled?: (result: AttemptSettlement) => void;
  onAttemptPrepared?: (binding: AutomaticErrorRetryBinding) => void;
  onAttemptAdmitted?: () => void;
  onAttemptNotSent?: () => void;
  onAttemptCleanupFailed?: () => void;
  holdTerminalError?: (event: Parameters<AttemptInput['onEvent']>[0]) => void;
};

class NativeIdentityChangedError extends Error {}

const TERMINAL_REPLY_MAX_CHARS = 4096;
const MAX_OUTPUT_CHARS = 2 * 1024 * 1024;
const UNSTAMPED_PROGRESS_STREAMS = new Set(['assistant', 'thinking', 'tool']);
const NON_RETRY_STOP_REASONS = new Set(['aborted', 'rpc', 'stop', 'restart', 'superseded', 'timeout', 'hard_timeout']);
const UNSUCCESSFUL_LIFECYCLE_STATUSES = new Set([
  'aborted', 'canceled', 'cancelled', 'error', 'failed', 'timed_out', 'timeout',
]);
// OpenClaw also reports `stop` when the model finishes normally.
const isOperatorStop = (reason: unknown, unsuccessful: boolean): boolean =>
  reason === 'rpc' || (reason === 'stop' && unsuccessful);
const isReceiptOperatorStop = (receipt: NativeReceipt): boolean =>
  isOperatorStop(receipt.stopReason, receipt.status !== 'ok');

/** Native final-RPC payloads are display projections; do not recreate private metadata stripping. */
const projectTerminalReplyText = (value: string): string => {
  const text = value.trim();
  if (text.length <= TERMINAL_REPLY_MAX_CHARS) return text;
  let end = TERMINAL_REPLY_MAX_CHARS - 1;
  const previous = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
};

const isOptionalString = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === 'string';

const isOptionalStringArray = (value: unknown): value is string[] | undefined =>
  value === undefined || (Array.isArray(value) && value.every(part => typeof part === 'string'));

function readCompleteReplyPayloads(value: unknown, preview: string): NativeReplyPayload[] | undefined {
  if (!Array.isArray(value)) return;
  const payloads: NativeReplyPayload[] = [];
  const textParts: string[] = [];
  let textLength = 0;
  for (const entry of value) {
    if (!isRecord(entry)) return;
    const { text, mediaUrl, mediaUrls } = entry;
    if (!isOptionalString(text) || !isOptionalString(mediaUrl) || !isOptionalStringArray(mediaUrls)) return;
    if (text) {
      textLength += text.length + (textParts.length ? 1 : 0);
      if (textLength > MAX_OUTPUT_CHARS) return;
      textParts.push(text);
    }
    if (text || mediaUrl || mediaUrls?.length) payloads.push({ text, mediaUrl, mediaUrls });
  }
  if (projectTerminalReplyText(textParts.join('\n')) === preview) return payloads;
}

const isSuccessfulWaitReceipt = (receipt: NativeReceipt, runId: string): boolean =>
  receipt.runId === runId && receipt.status === 'ok' && Number.isFinite(receipt.endedAt) &&
  !receipt.pendingError && !receipt.yielded && !receipt.error && !receipt.timeoutPhase &&
  receipt.stopReason !== 'aborted' && !isReceiptOperatorStop(receipt);

function readWaitReplyPayloads(
  receipt: NativeReceipt,
  expectedPreview?: string,
): NativeReplyPayload[] | undefined {
  const reply = receipt.terminalReply;
  if (
    reply?.disposition !== 'visible' || typeof reply.text !== 'string' || !reply.text.endsWith('…') ||
    (expectedPreview !== undefined && reply.text !== expectedPreview)
  ) return;
  return readCompleteReplyPayloads(receipt.payloads, reply.text);
}

const textResult = (result: NativeResult): string =>
  (result.result?.payloads ?? [])
    .flatMap(payload => [
      payload.text ?? '',
      ...(payload.mediaUrls ?? []),
      ...(payload.mediaUrl ? [payload.mediaUrl] : []),
    ])
    .filter(Boolean)
    .join('\n');

/** Authenticated native execution; all transport adapters share this boundary. */
export function createExternalAgentExecution(
  deps: Dependencies,
  timing: ReconciliationTiming = {},
): ExternalAgentExecution {
  const reconciliationTimeoutMs = timing.timeoutMs ?? 30_000;
  const pollIntervalMs = timing.pollIntervalMs ?? 1000;
  const outputRecoveryTimeoutMs = timing.outputRecoveryTimeoutMs ?? 5000;
  const executeAttempt = async ({
    sessionId,
    runId,
    message,
    attachments,
    modelRef,
    initialSession,
    onEvent,
    signal,
    hooks,
    onUnconfirmed,
    onSettled,
    expectedBinding,
    retry,
    onAttemptSettled,
    onAttemptPrepared,
    onAttemptAdmitted,
    onAttemptNotSent,
    onAttemptCleanupFailed,
    holdTerminalError,
  }: AttemptInput): Promise<string> => {
    const checkCancelled = () => {
      if (signal.aborted)
        throw new ExternalAgentCancelledError('Task cancelled before native submission.');
      retry?.assertCurrent();
    };
    checkCancelled();
    const readiness = await deps.ensureReady();
    if (readiness.phase !== 'running')
      throw new Error(readiness.message || 'Execution runtime is unavailable.');
    checkCancelled();
    const store = deps.getStore();
    const session = store.getSession(sessionId);
    if (!session) throw new Error('Conversation is unavailable.');
    const router = deps.getRouter();
    if (router.isSessionActive(sessionId))
      throw new Error('Conversation already has an active turn.');
    // Select the model during native preparation for the first tracked external execution.
    // A separate model patch can leave a live-switch marker that preempts native error handling.
    const initialModelRef = initialSession && !expectedBinding && !session.nativeSessionKey && !session.historyBinding
      ? modelRef : undefined;
    const prepared = await router.prepareSession(sessionId, {
      agentId: session.agentId,
      permissionMode: session.permissionMode,
      workspaceRoot: session.cwd,
      ...(initialModelRef ? { modelRef: initialModelRef } : {}),
      ...(expectedBinding ? { expectedSessionId: expectedBinding.sessionId } : {}),
    });
    checkCancelled();
    const runtime = deps.getRuntime();
    if (!runtime) throw new Error('Execution runtime is unavailable.');
    await runtime.ensureReady();
    const initialClient = runtime.getGatewayClient();
    const initialGeneration = runtime.getGatewayClientGeneration?.() ?? 0;
    const key = prepared.sessionKey;
    if (!initialClient || !key || !prepared.gatewaySessionId)
      throw new Error('The native conversation identity is unavailable.');
    if (retry && (retry.client !== initialClient || retry.binding.clientGeneration !== initialGeneration))
      throw new Error('The native retry connection changed.');
    let client: GatewayClientLike = initialClient;
    const expectedGoal = hooks?.expectedGoal;
    const mediaOnly = !message.trim() && Boolean(attachments?.length);
    // The media-only native RPC has no lifecycle-revision CAS. Pin its complete
    // transport generation and verify the session incarnation on both sides.
    const mediaConnection = mediaOnly ? runtime.captureGatewayResponseContext() : null;
    const mediaClientGeneration = mediaOnly ? runtime.getGatewayClientGeneration() : undefined;
    if (mediaOnly && !mediaConnection?.isCurrent())
      throw new Error('The native media connection could not be pinned.');
    let resolveMediaRun: ((value: string | undefined) => void) | undefined;
    const mediaRunReady = mediaOnly ? new Promise<string | undefined>(resolve => { resolveMediaRun = resolve; }) : undefined;
    const describe = async (
      current: GatewayClientLike,
      goalCheck = false,
      requireCanonicalKey = false,
      signal?: AbortSignal,
    ): Promise<NativeSessionIdentity> => {
      const requestOptions: [options?: { signal: AbortSignal }] = signal ? [{ signal }] : [];
      const result = await current.request<{
        session?: {
          key?: string;
          sessionId?: string;
          lifecycleRevision?: string;
          activeRunIds?: unknown;
          lastRunId?: unknown;
          goal?: unknown;
          spawnedBy?: unknown;
          subagentRole?: unknown;
          acp?: unknown;
          inheritedToolAllow?: unknown;
          inheritedToolDeny?: unknown;
          toolsAllow?: unknown;
        };
      }>('sessions.describe', { key }, ...requestOptions);
      const described = result.session;
      if (
        runtime.getGatewayClient() !== current ||
        ((requireCanonicalKey || mediaOnly || retry || onAttemptSettled) &&
          (deps.getRuntime() !== runtime || described?.key !== key)) ||
        (mediaOnly && !mediaConnection?.isCurrent()) ||
        (retry && (described?.spawnedBy || described?.subagentRole || described?.acp ||
          described?.inheritedToolAllow || described?.inheritedToolDeny || described?.toolsAllow)) ||
        described?.sessionId !== prepared.gatewaySessionId ||
        typeof described.lifecycleRevision !== 'string' ||
        !described.lifecycleRevision
      )
        throw new NativeIdentityChangedError(
          'The native conversation identity changed or could not be verified.',
        );
      const goal = expectedGoal ? normalizeSessionGoal(described.goal) : undefined;
      if (goalCheck && expectedGoal) {
        if (described.key !== expectedGoal.sessionKey || described.sessionId !== expectedGoal.sessionId ||
            described.lifecycleRevision !== expectedGoal.lifecycleRevision || goal?.id !== expectedGoal.id ||
            goal.objective !== expectedGoal.objective || goal.status !== SessionGoalStatus.Active ||
            !Array.isArray(described.activeRunIds) || described.activeRunIds.length !== 0 ||
            deps.getRuntime() !== runtime || runtime.getGatewayClientGeneration() !== initialGeneration)
          throw new Error('The native Goal changed or the conversation is busy.');
      }
      return {
        sessionId: described.sessionId,
        lifecycleRevision: described.lifecycleRevision,
        ...(goal ? { goal } : {}),
        ...(typeof described.lastRunId === 'string' ? { lastRunId: described.lastRunId } : {}),
        ...(Array.isArray(described.activeRunIds) &&
        described.activeRunIds.every(value => typeof value === 'string')
          ? { activeRunIds: described.activeRunIds as string[] }
          : {}),
      };
    };
    const identity = await describe(client);
    if (
      expectedBinding &&
      (expectedBinding.sessionKey !== key ||
        expectedBinding.sessionId !== identity.sessionId ||
        expectedBinding.lifecycleRevision !== identity.lifecycleRevision)
    )
      throw new Error('The external conversation native identity changed.');
    const binding: ExternalAgentNativeBinding = {
      localSessionId: sessionId,
      runId,
      sessionKey: key,
      ...identity,
      client,
      ...(mediaRunReady ? { runIdReady: mediaRunReady } : {}),
    };
    const assertIdentity = async (
      current: GatewayClientLike,
      requireCanonicalKey = false,
      signal?: AbortSignal,
    ): Promise<NativeSessionIdentity> => {
      const next = await describe(current, false, requireCanonicalKey, signal);
      if (next.lifecycleRevision !== identity.lifecycleRevision)
        throw new NativeIdentityChangedError(
          'The native conversation incarnation changed during execution.',
        );
      return next;
    };
    const captureReplyAuthority = (current: GatewayClientLike) => {
      const generation = runtime.getGatewayClientGeneration();
      const isCurrent = () => deps.getRuntime() === runtime && runtime.getGatewayClient() === current &&
        runtime.getGatewayClientGeneration() === generation;
      const assertCurrentIdentity = async (signal: AbortSignal) => {
        signal.throwIfAborted();
        if (!isCurrent()) throw new NativeIdentityChangedError('The native reply connection changed.');
        await assertIdentity(current, true, signal);
        signal.throwIfAborted();
        if (!isCurrent()) throw new NativeIdentityChangedError('The native reply connection changed.');
      };
      return { generation, isCurrent, assertCurrentIdentity };
    };
    const assertRetryHead = async (predecessorRunId: string): Promise<void> => {
      assertStorageExecutionAdmission();
      checkCancelled();
      const head = await assertIdentity(client);
      checkCancelled();
      if (head.lastRunId !== predecessorRunId || head.activeRunIds?.length !== 0 ||
          runtime.getGatewayClientGeneration() !== initialGeneration)
        throw new Error('The failed native run is no longer the current session head.');
    };
    const retryBinding: AutomaticErrorRetryBinding = {
      sessionId, clientTurnId: runId, runId, sessionKey: key,
      nativeSessionId: identity.sessionId, lifecycleRevision: identity.lifecycleRevision,
      clientGeneration: initialGeneration,
    };
    checkCancelled();
    if (modelRef && !initialModelRef) {
      const result = await runtime.patchSessionModel(sessionId, modelRef, session.agentId);
      if (result.ok === false)
        throw new Error(result.error || 'The selected model could not be applied.');
      checkCancelled();
      await assertIdentity(client);
    }

    let cleanup: void | (() => void | Promise<void>) = undefined;
    let submitted = false;
    let settled = false;
    let yielded = false;
    let nativeGeneration: string | null = null;
    let lastSequence = -1;
    let lastProgressSequence = -1;
    let blockedFailureCopy = false;
    let startProgressProof: { source: GatewayClientLike; sequence: number } | undefined;
    let terminalProgressProof: { source: GatewayClientLike; sequence: number } | undefined;
    let terminal:
      | { status: string; text?: string; silent?: boolean; yielded?: boolean; replyKnown?: boolean;
          summary?: string; retryReceipt?: AutomaticErrorRetrySettledReceipt }
      | undefined;
    const terminalWake = Symbol('execution-settled');
    let wakeTerminal!: (value: typeof terminalWake) => void;
    const terminalAvailable = new Promise<typeof terminalWake>(resolve => {
      wakeTerminal = resolve;
    });
    let outputError: Error | undefined;
    let timingId: string | undefined;
    let nativeOutcome: ExternalAgentExecutionOutcome | undefined;
    let finalResponse: Promise<NativeResult> | undefined;
    let finalResponseAuthority: ReturnType<typeof captureReplyAuthority> | undefined;
    let finalResponsePending = false;
    let finalWaitController: AbortController | undefined;
    const subscription = { key, subscriptionId: `external-agent:${runId}` };
    const subscriptions = new Set<GatewayClientLike>();
    const subscribe = async (current: GatewayClientLike): Promise<void> => {
      if (subscriptions.has(current)) return;
      // The subscription may be admitted even when its ACK is lost. Record
      // ownership before sending so terminal cleanup covers a late ACK too.
      subscriptions.add(current);
      await current.request('sessions.messages.subscribe', subscription);
    };
    const abort = (): void => {
      if (settled) return;
      // Exact run cancellation is safe even when its ACK cannot prove settlement.
      void runtime
        .getGatewayClient()
        ?.request('sessions.abort', { key, runId })
        .catch(() => {});
    };
    const progress = new ExternalAgentProgress({
      isCurrent: source => runtime.getGatewayClient() === source && client === source,
      verify: async (source, events) => {
        const current = await assertIdentity(source);
        if (
          nativeGeneration &&
          events.some(
            event => event.lifecycleGeneration && event.lifecycleGeneration !== nativeGeneration,
          )
        ) {
          throw new ExternalAgentStreamError('The native progress generation changed.');
        }
        const terminalProof = terminalProgressProof;
        const hasTerminal = terminalProof?.source === source;
        const provenBeforeTerminal =
          hasTerminal && events.every(event => event.agentSeq < terminalProof.sequence);
        const startProof = startProgressProof;
        const provenAfterStart =
          startProof?.source === source &&
          events.every(event => event.agentSeq > startProof.sequence);
        // Projected native owners may omit activeRunIds. An exact native start
        // also binds this display stream, but can never extend it past terminal.
        if (
          (hasTerminal && !provenBeforeTerminal) ||
          (!current.activeRunIds?.includes(runId) && !provenBeforeTerminal && !provenAfterStart)
        ) {
          throw new ExternalAgentStreamError('Native progress has no exact current run proof.');
        }
        return identity.sessionId;
      },
      deliver: onEvent,
      fail: error => {
        outputError = error;
        abort();
      },
      timeoutMs: timing.progressTimeoutMs,
    });
    const handle = (frame: GatewayEventFrame): void => {
      if (
        runtime.getGatewayClient() !== client ||
        (frame.event !== 'agent' && frame.event !== 'session.tool')
      )
        return;
      const event = normalizeAgentEvent({
        deliveryEvent: frame.event,
        payload: frame.payload,
        frameSeq: frame.seq,
      }).event;
      if (
        !event ||
        event.sessionKey !== key ||
        (event.sessionId !== null && event.sessionId !== identity.sessionId) ||
        (event.sessionId === null && !UNSTAMPED_PROGRESS_STREAMS.has(event.stream)) ||
        event.runId !== runId ||
        event.spawnedBy ||
        (event.sessionId !== null && event.agentSeq <= lastSequence) ||
        (nativeGeneration &&
          event.lifecycleGeneration &&
          event.lifecycleGeneration !== nativeGeneration)
      )
        return;
      // Unverified display events must never advance execution's generation or
      // sequence frontier and suppress a later exact whole-run terminal.
      if (event.sessionId !== null) {
        if (event.lifecycleGeneration) nativeGeneration = event.lifecycleGeneration;
        lastSequence = event.agentSeq;
      }
      if (event.stream === 'lifecycle' && event.data.phase === 'start' && !startProgressProof) {
        startProgressProof = { source: client, sequence: event.agentSeq };
      }
      if (
        event.stream === 'lifecycle' &&
        event.data.executionSettled === true &&
        (event.data.phase === 'end' || event.data.phase === 'error')
      ) {
        const reply = event.data.terminalReply as
          { disposition?: string; text?: string } | undefined;
        const stopReason = event.data.stopReason;
        const error = typeof event.data.error === 'string' ? event.data.error : undefined;
        const status = event.data.status;
        const unsuccessful = event.data.phase === 'error' ||
          (typeof status === 'string' && UNSUCCESSFUL_LIFECYCLE_STATUSES.has(status));
        const interrupted = event.data.aborted === true || stopReason === 'aborted' ||
          isOperatorStop(stopReason, unsuccessful);
        const retryReceipt = onAttemptSettled && event.data.phase === 'error' && !interrupted &&
          !event.data.yielded && !event.data.timeoutPhase &&
          event.data.status !== 'timed_out' && event.data.status !== 'timeout' &&
          !(typeof stopReason === 'string' && NON_RETRY_STOP_REASONS.has(stopReason)) &&
          client === initialClient && runtime.getGatewayClientGeneration?.() === initialGeneration
          ? {
              runId, sessionKey: key, sessionId: identity.sessionId, clientGeneration: initialGeneration,
              lifecycleGeneration: nativeGeneration, agentSeq: event.agentSeq, executionSettled: true as const,
              status: 'failed' as const, endedAt: typeof event.data.endedAt === 'number' &&
                Number.isFinite(event.data.endedAt) ? event.data.endedAt : event.timestamp,
              error, observedFailureCode: readNativeRetryFailureCode(event.data, identity.sessionId),
            }
          : undefined;
        terminal = {
          status: interrupted ? 'cancelled' : event.data.phase === 'error' ? 'error' : 'ok',
          summary: error,
          retryReceipt,
          ...(typeof reply?.text === 'string' && reply.text.length <= 2 * 1024 * 1024
            ? { text: reply.text }
            : {}),
          silent: reply?.disposition === 'silent' || reply?.disposition === 'empty',
          replyKnown:
            reply?.disposition === 'silent' ||
            reply?.disposition === 'empty' ||
            (reply?.disposition === 'visible' &&
              typeof reply.text === 'string' &&
              reply.text.length <= 2 * 1024 * 1024),
          yielded: event.data.yielded === true,
        };
        if (!terminal.yielded) {
          terminalProgressProof = { source: client, sequence: event.agentSeq };
          wakeTerminal(terminalWake);
        }
      }
      if (event.agentSeq <= lastProgressSequence) return;
      lastProgressSequence = event.agentSeq;
      if (holdTerminalError) {
        if (event.stream === 'lifecycle') {
          if (event.data.phase === 'error' && event.data.executionSettled === true) {
            holdTerminalError(event);
            return;
          }
          if (event.data.phase === 'finishing' && event.data.livenessState === 'blocked' &&
              isKnownAutomaticRetryFailureCopy(event.data.error, identity.sessionId)) {
            blockedFailureCopy = true;
            const data = { ...event.data };
            delete data.error;
            progress.enqueue({ ...event, data }, client);
            return;
          }
        }
      }
      // The exact unscoped native failure copy can also be an authored answer.
      // Hold it in the ordered queue until exact whole-run settlement.
      const deferFailureCopy = Boolean(holdTerminalError && event.stream === 'assistant' &&
        typeof event.data.itemId === 'string' && event.data.assistantTextScope === undefined &&
        event.data.phase === undefined && event.data.mediaUrls === undefined &&
        event.data.managedMediaUrls === undefined && !readTerminalGuardObservation(event.data) &&
        isKnownAutomaticRetryFailureCopy(event.data.text, identity.sessionId) &&
        (event.data.delta === event.data.text || (event.data.replace === true && event.data.delta === '')));
      if (holdTerminalError && !blockedFailureCopy && (
        (event.stream === 'tool' && event.data.phase === 'start') ||
        (event.stream === 'assistant' && typeof event.data.text === 'string' && event.data.text.trim() &&
          !isKnownAutomaticRetryFailureCopy(event.data.text, identity.sessionId) && !readTerminalGuardObservation(event.data))
      )) progress.settleDeferred(true);
      progress.enqueue(event, client, deferFailureCopy);
    };
    const receiptResult = (receipt: NativeReceipt, waitReply?: WaitReply): SettledResult => ({
      status:
        receipt.stopReason === 'aborted' || isReceiptOperatorStop(receipt)
          ? 'cancelled'
          : receipt.status === 'ok'
            ? 'ok'
            : 'error',
      summary: receipt.error,
      retryReceipt: onAttemptSettled && receipt.status === 'error' && !receipt.yielded && !receipt.pendingError &&
        !receipt.timeoutPhase &&
        (receipt.stopReason === undefined || receipt.stopReason === 'error') &&
        client === initialClient && runtime.getGatewayClientGeneration?.() === initialGeneration
        ? {
            source: 'agent.wait', runId, sessionKey: key, sessionId: identity.sessionId,
            clientGeneration: initialGeneration, lifecycleGeneration: nativeGeneration,
            executionSettled: true, status: 'failed', endedAt: receipt.endedAt,
            error: receipt.error, stopReason: receipt.stopReason,
          }
        : undefined,
      ...(receipt.terminalReply?.disposition === 'visible' &&
      typeof receipt.terminalReply.text === 'string'
        ? { terminalReplyText: receipt.terminalReply.text }
        : {}),
      ...(waitReply ? { waitReply } : {}),
      outputRecovered:
        receipt.terminalReply?.disposition === 'silent' ||
        receipt.terminalReply?.disposition === 'empty' ||
        (receipt.terminalReply?.disposition === 'visible' &&
          typeof receipt.terminalReply.text === 'string' &&
          receipt.terminalReply.text.length <= 2 * 1024 * 1024),
      result: {
        payloads:
          receipt.terminalReply?.disposition === 'visible'
            ? [{ text: receipt.terminalReply.text }]
            : [],
      },
    });
    const awaitSettlement = async (initial?: NativeResult): Promise<SettledResult> => {
      const settleLive = (confirmed: NonNullable<typeof terminal>, waitReply?: WaitReply): SettledResult => {
        settled = true;
        onAttemptAdmitted?.();
        return {
          status: confirmed.status,
          summary: confirmed.summary,
          retryReceipt: confirmed.retryReceipt,
          ...(confirmed.text !== undefined ? { terminalReplyText: confirmed.text } : {}),
          ...(waitReply ? { waitReply } : {}),
          outputRecovered: confirmed.replyKnown || Array.isArray(initial?.result?.payloads),
          result: {
            payloads: confirmed.text || confirmed.silent
              ? [{ text: confirmed.text }]
              : initial?.result?.payloads,
          },
        };
      };
      // agent.wait is the native whole-run receipt API. A chat final, idle state,
      // cancellation ACK, or new owner cannot replace its exact terminal evidence.
      let deadline = Date.now() + reconciliationTimeoutMs;
      const unavailable = () =>
        new ExternalAgentOutcomeUnknownError(
          'Native execution could not be reconciled within the authority wait window; the conversation remains reserved.',
        );
      const withinWindow = async <T>(task: Promise<T>): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            task,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(unavailable()), Math.max(0, deadline - Date.now()));
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      for (;;) {
        if (terminal && !terminal.yielded) {
          // A matching live terminal can arrive while a read is pending. Give
          // its identity check a bounded window before adopting that evidence.
          deadline = Date.now() + reconciliationTimeoutMs;
          const confirmed = terminal;
          await withinWindow(assertIdentity(client));
          return settleLive(confirmed);
        }
        if (Date.now() >= deadline) throw unavailable();
        try {
          await withinWindow(runtime.ensureReady());
          const current = runtime.getGatewayClient();
          if (current) {
            await withinWindow(assertIdentity(current));
            if (current !== client) {
              if (typeof cleanup === 'function')
                throw new ExternalAgentOutcomeUnknownError(
                  'The native connection changed while external tools or approval ownership were installed; the conversation remains reserved.',
                );
              client = current;
              nativeGeneration = null;
              lastSequence = -1;
              lastProgressSequence = -1;
              blockedFailureCopy = false;
              progress.settleDeferred(false);
              startProgressProof = undefined;
              terminalProgressProof = undefined;
              // Session-scoped MCP and approval leases belong to the original
              // native incarnation; connection recovery never recreates a run.
            }
            const subscribed = await withinWindow(
              Promise.race([subscribe(current), terminalAvailable]),
            );
            if (subscribed === terminalWake) continue;
            if (signal.aborted || outputError)
              void current.request('sessions.abort', { key, runId }).catch(() => {});
            const replyAuthority = captureReplyAuthority(current);
            const receipt = await withinWindow(
              Promise.race([
                current.request<NativeReceipt>('agent.wait', {
                  runId,
                  timeoutMs: 0,
                }),
                terminalAvailable,
              ]),
            );
            // The abandoned read has no stateful continuation. A late receipt
            // cannot overwrite the terminal adopted after identity verification.
            if (receipt === terminalWake) continue;
            if (runtime.getGatewayClient() !== current) continue;
            const observation = await withinWindow(assertIdentity(current));
            const waitFinished = !receipt.pendingError && typeof receipt.endedAt === 'number' &&
              Number.isFinite(receipt.endedAt) &&
              (receipt.status === 'ok' || receipt.status === 'error' || receipt.status === 'timeout');
            const successfulWait = isSuccessfulWaitReceipt(receipt, runId);
            const waitPayloads = !mediaOnly && !yielded && successfulWait && replyAuthority.isCurrent()
              ? readWaitReplyPayloads(receipt, terminal?.replyKnown ? terminal.text ?? '' : undefined)
              : undefined;
            const waitReply = waitPayloads && {
              payloads: waitPayloads,
              isCurrent: replyAuthority.isCurrent,
              assertCurrentIdentity: replyAuthority.assertCurrentIdentity,
            };
            let projectedReceipt: SettledResult | undefined;
            if (terminal && !terminal.yielded) {
              if (terminal.status !== 'ok' || !successfulWait || yielded) return settleLive(terminal);
              if (terminal.replyKnown) return settleLive(terminal, waitReply);
              // A compatible success can fill a missing live preview.
              projectedReceipt = receiptResult(receipt, waitReply);
              if (!projectedReceipt.outputRecovered) return settleLive(terminal);
            }
            if (receipt.runId !== runId) {
              onUnconfirmed?.();
            } else if (receipt.yielded || yielded || terminal?.yielded) {
              // Public session ownership/currentRunId does not prove a wake's
              // predecessor. Keep the reservation instead of guessing from a
              // run suffix or the latest assistant message in history.
              throw new ExternalAgentOutcomeUnknownError(
                'Native execution yielded. Its continuation cannot be attributed through the current public API; the conversation remains reserved.',
              );
            } else if (waitFinished) {
              settled = true;
              // The live terminal may have been lost. Use the exact native receipt
              // and the current Goal/run head before suppressing a successor.
              const currentGoal = observation.goal;
              if (expectedGoal && isReceiptOperatorStop(receipt) &&
                  currentGoal?.id === expectedGoal.id && currentGoal.objective === expectedGoal.objective &&
                  currentGoal.status === SessionGoalStatus.Active && currentGoal.updatedAt <= receipt.endedAt &&
                  observation.lastRunId === runId && observation.activeRunIds?.length === 0 &&
                  deps.getRuntime() === runtime && runtime.getGatewayClient() === current &&
                  runtime.getGatewayClientGeneration() === replyAuthority.generation) {
                try {
                  runtime.reconcileExternalGoalStop(sessionId, key, runId, currentGoal);
                } catch {
                  // Local stop projection cannot undo the verified native terminal.
                }
              }
              onAttemptAdmitted?.();
              return receipt.terminalReply ||
                receipt.stopReason === 'aborted' ||
                isReceiptOperatorStop(receipt)
                ? projectedReceipt ?? receiptResult(receipt, waitReply)
                : initial && receipt.status === 'ok'
                  ? {
                      ...initial,
                      status: 'ok',
                      outputRecovered: Array.isArray(initial.result?.payloads),
                    }
                  : projectedReceipt ?? receiptResult(receipt, waitReply);
            }
            if (
              observation.activeRunIds?.includes(runId) ||
              (receipt.runId === runId &&
                ['pending', 'accepted', 'running'].includes(receipt.status ?? ''))
            )
              deadline = Date.now() + reconciliationTimeoutMs;
            else onUnconfirmed?.();
          }
        } catch (error) {
          if (error instanceof ExternalAgentOutcomeUnknownError) {
            if (terminal && !terminal.yielded) continue;
            throw error;
          }
          if (error instanceof NativeIdentityChangedError)
            throw new ExternalAgentOutcomeUnknownError(error.message);
          // A missing authority or a plain wait timeout is an unknown outcome.
          onUnconfirmed?.();
        }
        let pollTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            terminalAvailable,
            new Promise<void>(resolve => {
              pollTimer = setTimeout(
                resolve,
                Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())),
              );
            }),
          ]);
        } finally {
          if (pollTimer) clearTimeout(pollTimer);
        }
      }
    };
    const recoverFullOutput = async (outcome: SettledResult): Promise<NativeResult> => {
      const snapshot = outcome.terminalReplyText;
      // The native snapshot reserves one UTF-16 unit for an ellipsis and trims
      // whitespace/surrogate boundaries, so a truncated snapshot may be shorter
      // than 4096. An ellipsis alone cannot prove the final reply is complete.
      if (!snapshot?.endsWith('…')) return outcome;
      if (mediaOnly) {
        try {
          await assertIdentity(client);
          const read = createAppServerHistoryReader(() => deps.getRuntime() === runtime ? runtime : null, outputRecoveryTimeoutMs);
          const history = await read({ sessionKey: key, nativeSessionId: identity.sessionId, lifecycleRevision: identity.lifecycleRevision });
          await assertIdentity(client);
          const exact = history.messages.filter(raw => {
            const stamps = appServerNativeMessageRunIds(raw);
            if (stamps.includes(runId) && stamps.length !== 1) throw new Error('Native final message has conflicting run stamps.');
            return stamps.length === 1 && stamps[0] === runId;
          });
          const finals = exact.map(raw => projectCodexHistory({ threadId: sessionId, messages: [raw], runs: [] }).items
            .flatMap(({ item }) => item.type === 'agentMessage' && item.phase === 'final_answer' && typeof item.text === 'string'
              ? [item.text] : []).filter(Boolean).join('\n')).filter(Boolean);
          // Do not select the latest of several final messages, or mistake the
          // first block of a multi-block final for its complete producer reply.
          if (finals.length === 1 && finals[0].length <= MAX_OUTPUT_CHARS && projectTerminalReplyText(finals[0]) === snapshot)
            return { ...outcome, result: { payloads: [{ text: finals[0] }] }, outputRecovered: true };
        } catch {
          // A changed authority or incomplete exact-run history never restores a reply.
        }
        return { ...outcome, result: undefined, outputRecovered: false };
      }
      const waitController = new AbortController();
      const recoverySignal = AbortSignal.any([signal, waitController.signal]);
      const outputDeadline = Promise.withResolvers<undefined>();
      const stopWaiting = () => outputDeadline.resolve(undefined);
      signal.addEventListener('abort', stopWaiting, { once: true });
      if (signal.aborted) stopWaiting();
      const timer = setTimeout(stopWaiting, outputRecoveryTimeoutMs);
      const unavailable = () => new Error('A verified complete native reply is unavailable.');
      const fromFinalResponse = async (): Promise<RecoveredReply> => {
        const full = await finalResponse;
        const authority = finalResponseAuthority;
        const reply = full?.result?.meta?.terminalReply;
        if (!authority || full?.runId !== runId || full.status !== 'ok' || full.result?.meta?.yielded === true ||
            reply?.disposition !== 'visible' || reply.text !== snapshot) throw unavailable();
        const payloads = readCompleteReplyPayloads(full.result?.payloads, snapshot);
        if (!payloads) throw unavailable();
        await authority.assertCurrentIdentity(recoverySignal);
        return { payloads, isCurrent: authority.isCurrent };
      };
      const fromWait = async (): Promise<RecoveredReply> => {
        recoverySignal.throwIfAborted();
        const current = runtime.getGatewayClient();
        if (!current) throw unavailable();
        const authority = captureReplyAuthority(current);
        if (!authority.isCurrent()) throw unavailable();
        const receipt = await current.request<NativeReceipt>(
          'agent.wait', { runId, timeoutMs: Math.max(1, Math.ceil(outputRecoveryTimeoutMs)) },
          { signal: recoverySignal },
        );
        if (!isSuccessfulWaitReceipt(receipt, runId)) throw unavailable();
        const payloads = readWaitReplyPayloads(receipt, snapshot);
        if (!payloads) throw unavailable();
        await authority.assertCurrentIdentity(recoverySignal);
        return { payloads, isCurrent: authority.isCurrent };
      };
      const recover = async () => {
        const waitReply = outcome.waitReply;
        if (waitReply) {
          try {
            await waitReply.assertCurrentIdentity(recoverySignal);
            return waitReply;
          } catch { /* The preview still has its existing settlement semantics. */ }
        }
        if (!finalResponsePending) return fromFinalResponse().catch(fromWait);
        return Promise.any([fromFinalResponse(), fromWait()]);
      };
      try {
        const reply = await Promise.race([
          recover().catch((): undefined => undefined),
          outputDeadline.promise,
        ]);
        if (!recoverySignal.aborted && reply?.isCurrent())
          return { ...outcome, result: { payloads: reply.payloads }, outputRecovered: true };
        return { ...outcome, result: undefined, outputRecovered: false };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stopWaiting);
        waitController.abort();
      }
    };
    runtime.on('gatewayEvent', handle);
    try {
      if (retry) await assertRetryHead(retry.predecessorRunId);
      cleanup = await hooks?.onPrepared?.(binding);
      checkCancelled();
      await assertIdentity(client);
      await subscribe(client);
      checkCancelled();
      if (mediaOnly) {
        const mediaBinding = await prepareNativeSendBinding({
          client, sessionKey: key, nativeSessionId: identity.sessionId,
          clientGeneration: mediaClientGeneration!, isCurrent: () => deps.getRuntime() === runtime && mediaConnection!.isCurrent(),
        });
        if (mediaBinding.lifecycleRevision !== identity.lifecycleRevision)
          throw new Error('The native media session changed before submission.');
        checkCancelled();
      }
      if (retry) await assertRetryHead(retry.predecessorRunId);
      if (expectedGoal) await describe(client, true);
      checkCancelled();
      timingId = store.beginSessionRun({
        sessionId,
        clientTurnId: runId,
        modelRef: store.getSession(sessionId)?.modelRef,
        startedAt: Date.now(),
      }).id;
      store.updateSession(sessionId, { status: 'running' });
      onAttemptPrepared?.(retryBinding);
      signal.addEventListener('abort', abort, { once: true });
      checkCancelled();
      if (retry) assertStorageExecutionAdmission();
      submitted = true;
      let result: NativeResult | undefined;
      try {
        finalWaitController = new AbortController();
        if (!mediaOnly) finalResponseAuthority = captureReplyAuthority(client);
        finalResponsePending = true;
        finalResponse = client
          .request<NativeResult>(
            mediaOnly ? 'chat.send' : 'agent',
            mediaOnly ? {
              sessionKey: key,
              sessionId: identity.sessionId,
              message,
              idempotencyKey: runId,
              deliver: false,
              expectedPermissionMode: toOpenClawSessionPermissionMode(session.permissionMode),
              attachments: attachments!.map(toGatewayAttachment),
            } : {
              sessionKey: key,
              agentId: session.agentId,
              message,
              idempotencyKey: runId,
              expectedExistingSessionId: identity.sessionId,
              expectedExistingSessionLifecycleRevision: identity.lifecycleRevision,
              ...(attachments?.length ? { attachments: attachments.map(toGatewayAttachment) } : {}),
              ...(expectedGoal ? { suppressPromptPersistence: true } : {}),
              ...(retry ? {
                inputProvenance: { kind: 'internal_system', sourceTool: 'execution-error-retry' },
                deliver: false, suppressPromptPersistence: true,
              } : {}),
              ...(hooks?.interactiveApprovals === true
                ? { channel: 'webchat', deliver: false }
                : {}),
            },
            // Cancels this transport wait only. The abort listener separately
            // requests exact native cancellation; settlement still needs evidence.
            {
              expectFinal: true, signal: AbortSignal.any([signal, finalWaitController.signal]),
              ...((onAttemptAdmitted || hooks?.onGoalAdmitted) && !mediaOnly ? {
                onAccepted: value => {
                  const accepted = value as { runId?: string; sessionKey?: string } | undefined;
                  if (accepted?.runId === runId && accepted.sessionKey === key &&
                    client === initialClient && runtime.getGatewayClientGeneration?.() === initialGeneration) {
                    onAttemptAdmitted?.();
                    hooks?.onGoalAdmitted?.();
                  }
                },
              } : {}),
            },
          )
          .then(
            async response => {
              finalResponsePending = false;
              if (mediaOnly) {
                if (response.runId !== runId ||
                  (response as NativeResult & { sessionId?: unknown }).sessionId !== undefined &&
                  (response as NativeResult & { sessionId?: unknown }).sessionId !== identity.sessionId)
                  throw new ExternalAgentOutcomeUnknownError('Native media admission returned a different execution identity.');
                await assertIdentity(client);
                resolveMediaRun?.(runId);
              }
              return response;
            },
            error => {
              finalResponsePending = false;
              throw error;
            },
          );
        const response = await Promise.race([finalResponse, terminalAvailable]);
        if (response !== terminalWake) {
          result = response;
          yielded = result.result?.meta?.yielded === true;
        }
      } catch (error) {
        if (
          error instanceof Error &&
          (error as Error & { requestSent?: unknown }).requestSent === false
        ) {
          submitted = false;
          throw error;
        }
        if (error instanceof ExternalAgentOutcomeUnknownError || error instanceof NativeIdentityChangedError)
          throw error;
        onUnconfirmed?.();
        runtime.registerUnknownSessionRun(sessionId, runId, { cancelled: signal.aborted });
      }
      const outcome = await awaitSettlement(result);
      const exactGeneration = runtime.getGatewayClientGeneration?.() === initialGeneration;
      nativeOutcome =
        outcome.status === 'ok'
          ? ExternalAgentExecutionOutcome.Completed
          : outcome.status === 'cancelled'
            ? ExternalAgentExecutionOutcome.Cancelled
            : ExternalAgentExecutionOutcome.Failed;
      onSettled?.(nativeOutcome);
      store.finishSessionRun(
        timingId,
        nativeOutcome === ExternalAgentExecutionOutcome.Completed
          ? 'completed'
          : nativeOutcome === ExternalAgentExecutionOutcome.Cancelled
            ? 'aborted'
            : 'failed',
        Date.now(),
      );
      if (!onAttemptSettled || nativeOutcome !== ExternalAgentExecutionOutcome.Failed) store.updateSession(sessionId, {
        status:
          nativeOutcome === ExternalAgentExecutionOutcome.Completed
            ? 'completed'
            : nativeOutcome === ExternalAgentExecutionOutcome.Cancelled
              ? 'idle'
              : 'error',
      });
      onAttemptSettled?.({
        binding: retryBinding, client, receipt: exactGeneration ? outcome.retryReceipt : undefined,
        outcome: nativeOutcome,
      });
      // Native settlement never waits for progress admission. Preserve its
      // outcome, then finish the bounded, ordered protocol output separately.
      progress.settleDeferred(nativeOutcome === ExternalAgentExecutionOutcome.Completed ||
        (!blockedFailureCopy && !isKnownAutomaticRetryFailureCopy(outcome.summary, identity.sessionId)));
      await progress.flush();
      if (outputError) throw outputError;
      if (signal.reason instanceof ExternalAgentStreamError) throw signal.reason;
      // Whole-run evidence determines execution outcome. Complete output uses
      // the exact native reply and its producer-owned preview.
      const output =
        nativeOutcome === ExternalAgentExecutionOutcome.Completed
          ? await recoverFullOutput(outcome)
          : outcome;
      if (
        nativeOutcome === ExternalAgentExecutionOutcome.Completed &&
        output.outputRecovered === false
      )
        throw new ExternalAgentStreamError(
          'Native execution completed, but its final reply could not be recovered.',
        );
      if (outcome.status === 'cancelled')
        throw new ExternalAgentCancelledError('Native execution was cancelled.');
      if (outcome.status !== 'ok') throw new Error(outcome.summary || 'Native execution failed.');
      return textResult(output);
    } catch (error) {
      if (submitted && !settled) {
        onUnconfirmed?.();
        runtime.registerUnknownSessionRun(sessionId, runId, { cancelled: signal.aborted });
        throw error instanceof ExternalAgentOutcomeUnknownError
          ? error
          : new ExternalAgentOutcomeUnknownError(
              'Native execution could not be confirmed; the conversation remains reserved.',
            );
      }
      if (!submitted) onAttemptNotSent?.();
      const cancelled = error instanceof ExternalAgentCancelledError;
      if (timingId && !nativeOutcome)
        store.finishSessionRun(timingId, cancelled ? 'aborted' : 'failed', Date.now());
      if (timingId && !nativeOutcome && !retry)
        store.updateSession(sessionId, { status: cancelled ? 'idle' : 'error' });
      throw error;
    } finally {
      resolveMediaRun?.(undefined);
      progress.close();
      // Retire an orphaned final-RPC waiter after the bounded output recovery.
      // This does not issue a native Stop or change an established outcome.
      if (finalResponsePending) finalWaitController?.abort();
      runtime.off('gatewayEvent', handle);
      if (!submitted || settled) {
        signal.removeEventListener('abort', abort);
        if (typeof cleanup === 'function') {
          try {
            await cleanup();
          } catch {
            onAttemptCleanupFailed?.();
            console.warn('[ExternalAgentExecution] Native turn cleanup failed.');
          }
        }
        await Promise.allSettled(
          [...subscriptions].map(current =>
            current.request('sessions.messages.unsubscribe', subscription),
          ),
        );
      } else if (signal.aborted) {
        // Preserve cancellation after returning an unknown outcome. Protocol
        // owners retain the signal until EOF/close, and the exact run guard
        // prevents a late abort from stopping a replacement native turn.
        abort();
      }
    }
  };

  return async input => {
    const isRetryCurrent = input.isRetryCurrent;
    if (!isRetryCurrent || input.hooks?.expectedGoal) return executeAttempt(input);
    if (input.signal.aborted) throw cancelledBeforeSubmission(input.signal);
    const store = deps.getStore();
    const maximum = readPublishedRetryBudget(store);
    if (!maximum) return executeAttempt(input);

    const controller = new AbortController();
    const signal = AbortSignal.any([input.signal, controller.signal]);
    let releaseCancellation: (() => void) | undefined;
    let publishRuntime: OpenClawRuntimeAdapter | null = null;
    let sourceIdentity: string | undefined;
    const presentation: RetryPresentation = {
      sessionId: input.sessionId, chainId: input.runId, phase: Phase.Eligible,
      attempt: 0, maxContinuations: maximum, runs: [],
    };
    const publish = (phase: RetryPresentation['phase']): void => {
      presentation.phase = phase;
      if (presentation.runs.length)
        publishRuntime?.publishAutomaticErrorRetry?.({ ...presentation, runs: presentation.runs.map(run => ({ ...run })) });
    };
    const finish = (
      phase: RetryPresentation['phase'], outcome?: ExternalAgentExecutionOutcome, cancelledWhileWaiting = false,
    ): void => {
      for (const run of presentation.runs) {
        if (run.disposition !== Disposition.Superseded) run.disposition = Disposition.Final;
      }
      if (cancelledWhileWaiting && presentation.runs[0]) presentation.runs[0].chainPhase = Phase.Cancelled;
      publish(phase);
      if (outcome) input.onSettled?.(outcome);
      if (outcome === ExternalAgentExecutionOutcome.Failed || outcome === ExternalAgentExecutionOutcome.Cancelled)
        store.updateSession(input.sessionId, { status: outcome === ExternalAgentExecutionOutcome.Failed ? 'error' : 'idle' });
    };
    const addRun = (binding: AutomaticErrorRetryBinding, predecessorRunId?: string, ruleId?: string): void => {
      presentation.runs.push({
        chainId: input.runId, attempt: presentation.attempt, maxContinuations: maximum,
        sessionKey: binding.sessionKey, nativeSessionId: binding.nativeSessionId,
        lifecycleRevision: binding.lifecycleRevision, runId: binding.runId, clientTurnId: binding.runId,
        disposition: predecessorRunId ? Disposition.Pending : Disposition.Candidate,
        ...(predecessorRunId ? { predecessorRunId, ruleId } : {}),
      });
    };
    const cancelled = () => cancelledBeforeSubmission(signal);

    let next: AttemptInput = { ...input, signal };
    let predecessorError: unknown;
    const forwardTerminal = (event: Parameters<AttemptInput['onEvent']>[0] | undefined, attempt: AttemptSettlement): void => {
      const runtime = deps.getRuntime();
      if (event && runtime === publishRuntime && runtime?.getGatewayClient() === attempt.client &&
          runtime.getGatewayClientGeneration() === attempt.binding.clientGeneration) input.onEvent(event);
    };
    let forwardPredecessorTerminal: (() => void) | undefined;
    try {
      for (;;) {
        let settlement: AttemptSettlement | undefined;
        let cleanupFailed = false;
        let stoppedAtSettlement = false;
        let prepared = false;
        let admitted = false;
        const { runId, retry } = next;
        const predecessorRun = presentation.runs.at(-1);
        let error: unknown;
        let terminalError: Parameters<AttemptInput['onEvent']>[0] | undefined;
        const forwardEvent: AttemptInput['onEvent'] = retry ? event => {
          if (event.stream !== 'tool' || typeof event.data.toolCallId !== 'string') return input.onEvent(event);
          input.onEvent({ ...event, data: { ...event.data, toolCallId: `${runId}:${event.data.toolCallId}` } });
        } : input.onEvent;
        try {
          const value = await executeAttempt({
            ...next,
            onEvent: forwardEvent,
            onSettled: undefined,
            onAttemptSettled: result => {
              settlement = result;
              stoppedAtSettlement = signal.aborted;
            },
            onAttemptCleanupFailed: () => { cleanupFailed = true; },
            holdTerminalError: event => { terminalError = event; },
            onAttemptPrepared: binding => {
              publishRuntime ??= deps.getRuntime();
              releaseCancellation ??= publishRuntime?.registerExternalAutomaticErrorRetryCancellation?.(
                input.sessionId, () => controller.abort(),
              );
              if (retry) input.onRetryPrepared?.(retry.predecessorRunId, runId);
              else sourceIdentity = retrySourceIdentity(store, input.sessionId);
              prepared = true;
              addRun(binding, retry?.predecessorRunId, predecessorRun?.ruleId);
              publish(retry ? Phase.Preparing : Phase.Eligible);
            },
            onAttemptAdmitted: () => {
              if (!prepared || admitted) return;
              admitted = true;
              if (retry && predecessorRun) {
                predecessorRun.disposition = Disposition.Superseded;
                publish(Phase.Running);
              }
            },
            onAttemptNotSent: () => {
              if (retry && prepared) input.onRetryNotSent?.(retry.predecessorRunId, runId);
            },
          });
          finish(Phase.Completed, settlement?.outcome);
          return value;
        } catch (caught) {
          error = caught;
        }
        const attempt = settlement;
        if (!attempt && error instanceof ExternalAgentOutcomeUnknownError) {
          publish(Phase.Unknown);
          throw error;
        }
        if (signal.aborted && !attempt) {
          finish(Phase.Cancelled, retry ? ExternalAgentExecutionOutcome.Cancelled : undefined, Boolean(retry));
          throw cancelled();
        }
        if (!attempt && retry) {
          finish(Phase.Failed, ExternalAgentExecutionOutcome.Failed);
          forwardPredecessorTerminal?.();
          throw predecessorError;
        }
        if (!attempt || !attempt.receipt || cleanupFailed || stoppedAtSettlement ||
            error instanceof ExternalAgentStreamError || signal.reason instanceof ExternalAgentStreamError ||
            presentation.attempt >= maximum) {
          finish(attempt?.outcome === ExternalAgentExecutionOutcome.Completed ? Phase.Completed :
            attempt?.outcome === ExternalAgentExecutionOutcome.Cancelled ? Phase.Cancelled : Phase.Failed, attempt?.outcome);
          if (attempt && terminalError && !cleanupFailed && !(error instanceof ExternalAgentStreamError))
            forwardTerminal(terminalError, attempt);
          throw error;
        }
        const retryReceipt = attempt.receipt;
        const current = (): boolean => {
          const runtime = deps.getRuntime();
          return !signal.aborted && isRetryCurrent() && runtime === publishRuntime &&
            runtime?.getGatewayClient() === attempt.client &&
            runtime.getGatewayClientGeneration() === attempt.binding.clientGeneration &&
            sourceIdentity === retrySourceIdentity(store, input.sessionId) &&
            readPublishedRetryBudget(store) > 0;
        };
        const failed = presentation.runs.at(-1);
        if (failed) failed.disposition = Disposition.Pending;
        publish(Phase.Checking);
        let rule: Awaited<ReturnType<typeof waitForAutomaticErrorRetry>>;
        try {
          rule = await waitForAutomaticErrorRetry({
            readFailureCode: () => readAutomaticErrorRetryFailureCode(
              attempt.client, attempt.binding, retryReceipt, signal, { userInputRunId: input.runId },
            ),
            isCurrent: current, attempt: presentation.attempt, signal, retryDelayMs: timing.retryDelayMs,
            onBackoff: retryAt => {
              presentation.retryAt = retryAt;
              publish(Phase.Checking);
            },
          });
        } catch {
          // Classifier failure and withdrawn authority leave the original result in place.
        }
        delete presentation.retryAt;
        if (signal.aborted) {
          finish(Phase.Cancelled, ExternalAgentExecutionOutcome.Cancelled, true);
          throw cancelled();
        }
        if (!rule || !current()) {
          finish(Phase.Failed, attempt.outcome);
          forwardTerminal(terminalError, attempt);
          throw error;
        }
        if (failed) failed.ruleId = rule.id;
        predecessorError = error;
        forwardPredecessorTerminal = () => forwardTerminal(terminalError, attempt);
        try {
          input.hooks?.onRetry?.();
        } catch (cause) {
          finish(Phase.Failed, attempt.outcome);
          throw cause;
        }
        presentation.attempt++;
        next = {
          ...input, signal, runId: randomUUID(), message: rule.fixedPrompt, modelRef: undefined,
          initialSession: undefined, attachments: undefined,
          expectedBinding: {
            sessionKey: attempt.binding.sessionKey, sessionId: attempt.binding.nativeSessionId,
            lifecycleRevision: attempt.binding.lifecycleRevision!,
          },
          retry: {
            predecessorRunId: runId, binding: attempt.binding, client: attempt.client,
            assertCurrent: () => {
              if (!current()) throw new Error('The external retry owner changed.');
            },
          },
        };
      }
    } finally {
      releaseCancellation?.();
    }
  };
}
