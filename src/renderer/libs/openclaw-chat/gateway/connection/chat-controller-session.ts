import { type NormalizedAgentEvent } from '@shared/openclaw/agentEvent';
import { type ProgressCard } from '@shared/openclaw/progressCard';
import { isGatewayInjectedModelRef, readModelRef } from '@shared/providers/modelRef';

import {
  type AssistantTurnTiming,
  bindAssistantTurnRunId,
  createChatTranscriptState,
  type HistorySource,
  normalizeTranscriptSessionKey,
  resetChatTranscriptState,
} from '@/libs/openclaw-chat/model/chat-transcript-state';
import {
  readOwnedLiveReply,
  shouldRetainOwnedReply,
} from '@/libs/openclaw-chat/model/history/assistant-history-handoff';
import { ChunkedMessageHistory } from '@/libs/openclaw-chat/model/history/chunked-message-history';
import { latestHistoryWindow } from '@/libs/openclaw-chat/model/history/history-window';
import { isPendingUserMessageMatch } from '@/libs/openclaw-chat/model/input/optimistic-user-message';
import { projectGatewayHistoryForDisplay } from '@/libs/openclaw-chat/pipeline/history-display-normalizer';
import type { GatewayMessage } from '@/libs/openclaw-chat/types';

import {
  asRecord,
  ChatState,
  debugLog,
  isSubagentTaskHistoryMessage,
  LocalCompactionStatus,
  LocalPlaceholderDraft,
  messageTimestampMs,
  OlderHistoryStatus,
  type PostFinalHistoryRequest,
  PROGRESS_CARD_GET_METHOD,
  SessionLiveState,
  SessionSelectionOptions,
  SwitchSessionOptions,
} from '../chat-controller-support';
import type { GatewayClient, GatewayEventFrame, GatewayHelloOk } from '../client';
export interface ChatControllerSessionContext {
  readonly chatMessagesBySession: Map<string, ChunkedMessageHistory>;
  readonly historySourceBySession: Map<string, HistorySource>;
  readonly state: ChatState;
  readonly liveStateBySession: Map<string, SessionLiveState>;
  readonly localPlaceholderBySession: Map<string, LocalPlaceholderDraft>;
  readonly clearRunActivityTimer: () => void;
  runProbeToken: symbol | null;
  readonly cacheCurrentTurnTiming: () => void;
  terminalLifecycleSeen: boolean;
  assistantSnapshotRunId: string | null;
  ignoredDeltaAfterAssistantSnapshotCount: number;
  readonly findLiveSessionState: (
    sessionKey: string | null | undefined,
    sessionId?: string | null,
  ) => [string, SessionLiveState] | null;
  readonly resetAssistantSnapshotSource: () => void;
  readonly scheduleRunActivityCheck: (delayMs?: number) => void;
  readonly scheduleChatLifecycleEndFallback: () => void;
  readonly isSelectedSession: (sessionKey: string) => boolean;
  readonly turnTimingBySession: Map<string, AssistantTurnTiming>;
  readonly pendingAnnounceEvents: Map<string, NormalizedAgentEvent[]>;
  readonly observedSessionMessageSeqBySession: Map<
    string,
    {
      sessionId: string | null;
      seq: number | null;
      pendingCatchUp: boolean;
      catchUpTargetSeq: number | null;
      catchUpAttempts: number;
      unsequencedCatchUpCompleted: boolean;
    }
  >;
  readonly finishTurnTimingForSession: (
    sessionKey: string,
    status: Exclude<AssistantTurnTiming['status'], 'running'>,
    runId?: string | null,
    endedAt?: number,
  ) => void;
  readonly resetTranscriptForSession: (
    sessionKey: string,
    sessionId: string | null,
    preserveTiming?: boolean,
  ) => void;
  subscribedMessageSessionKey: string | null;
  messageSubscriptionSeq: number;
  connectionInitializationSeq: number;
  historyReadAbortController: AbortController | null;
  readonly isConnectionInitializationCurrent: (params: {
    client: GatewayClient;
    sessionKey: string;
    initializationSeq: number;
  }) => boolean;
  readonly loadHistory: (
    queueIfBusy?: boolean,
    options?: {
      preferStartup?: boolean;
      reconcileSuspended?: boolean;
      backfillActiveSessionsYield?: boolean;
    },
  ) => Promise<boolean>;
  readonly hasExpectedInitialHistory: () => boolean;
  readonly loadOlderHistory: () => Promise<boolean>;
  readonly initialHistoryRetryDelaysMs: readonly number[];
  readonly waitForInitialHistoryRetry: (
    delayMs: number,
    params: { client: GatewayClient; sessionKey: string; initializationSeq: number },
  ) => Promise<boolean>;
  readonly notify: () => void;
  readonly expectInitialHistory: boolean;
  readonly findExpectedInitialHistoryIndex: (messages: readonly unknown[]) => number;
  readonly expectInitialUserMessage: boolean;
  readonly isExpectedInitialHistoryMessage: (message: unknown) => boolean;
  pendingHistoryReload: boolean;
  readonly setCurrentSessionMessages: (
    messages: unknown[],
    options?: { resetLoadedHistory?: boolean },
  ) => void;
  readonly hydrateCurrentSessionImages: (messages: unknown[], sessionKey: string) => void;
  readonly loadProgressCard: (sessionKey: string, force?: boolean) => Promise<void>;
  readonly syncMessageSessionSubscription: (
    sessionKey: string,
    options?: { propagateFailure?: boolean; signal?: AbortSignal },
  ) => Promise<boolean>;
  readonly initialMessageSubscriptionBarrierTimeoutMs: number;
  suspendedRunId: string | null;
  readonly reconcileSuspendedRun: () => Promise<void>;
  readonly loadInitialHistory: (params: {
    client: GatewayClient;
    sessionKey: string;
    initializationSeq: number;
  }) => Promise<void>;
  readonly manualCompactionRequestIdsBySession: Map<string, string>;
  manualCompactionRecoveryGeneration: number;
  readonly restorePendingManualCompactions: (sessionKey?: string) => void;
  readonly reconcileManualCompactions: (client: GatewayClient, generation: number) => Promise<void>;
  readonly settleCompactionRequest: (sessionKey: string, errorMessage?: string) => void;
  readonly clearLocalCompactionStatus: (sessionKey: string) => void;
  readonly rememberHistoryPagination: (sessionKey: string) => void;
  progressCardLoadGeneration: number;
  readonly progressCardCache: Map<string, ProgressCard | null>;
  historyPagingGeneration: number;
  readonly restoreHistoryPagination: (sessionKey: string) => void;
  currentMessageHistory: ChunkedMessageHistory;
  readonly beginRunActivity: (runId: string, startedAt?: number) => void;
  readonly clearRunActivity: () => void;
  readonly handleHello: (hello: GatewayHelloOk) => void;
  readonly handleEvent: (event: GatewayEventFrame) => void;
  readonly handleClose: () => void;
  expectedPlanImplementationReset: {
    requestId: string;
    sessionKey: string;
    toolName: string;
    toolInput: Record<string, unknown>;
  } | null;
  readonly clearLifecycleEndFallback: () => void;
  readonly cacheCurrentLiveState: (sessionKey: string) => void;
  readonly restoreLiveState: (sessionKey: string) => boolean;
  readonly clearPostFinalHistoryReload: () => void;
  readonly schedulePostFinalHistoryReload: (sessionKey: string, request: PostFinalHistoryRequest) => void;
  readonly clearDeferredHistoryReload: () => void;
  readonly clearActiveToolHistoryCatchUp: () => void;
  readonly initializeConnectedSession: (params: {
    client: GatewayClient;
    sessionKey: string;
    initializationSeq: number;
    resumedTransport: boolean;
  }) => Promise<void>;
  readonly settledCompactionEventIds: Set<string>;
  readonly localCompactionStatusBySession: Map<string, LocalCompactionStatus>;
  readonly clearAllSideChatRuns: () => void;
  readonly historyReloadRequested: Set<string>;
  readonly immediateHistoryReloadRequested: Set<string>;
  readonly isGatewayMethodAdvertised: (method: string) => boolean;
  readonly pendingSideChats: Map<string, { question: string; sessionKey: string }>;
  readonly publishSideChatFailure: (runId: string, text?: string) => void;
  readonly retainSideChatTombstone: (runId: string) => void;
}

export function cacheSessionMessages(
  this: ChatControllerSessionContext,
  sessionKey: string,
  history: ChunkedMessageHistory = this.currentMessageHistory,
): void {
  if (!sessionKey || this.state.localPlaceholder) return;
  this.chatMessagesBySession.delete(sessionKey);
  this.chatMessagesBySession.set(sessionKey, history);
  this.historySourceBySession.set(sessionKey, this.state.transcript.historySource);
  if (this.chatMessagesBySession.size > 20) {
    const oldestKey = this.chatMessagesBySession.keys().next().value;
    if (typeof oldestKey === 'string') {
      this.chatMessagesBySession.delete(oldestKey);
      this.historySourceBySession.delete(oldestKey);
    }
  }
}

export function findLiveSessionState(
  this: ChatControllerSessionContext,
  sessionKey: string | null | undefined,
  sessionId?: string | null,
): [string, SessionLiveState] | null {
  if (sessionKey) {
    const exact = this.liveStateBySession.get(sessionKey);
    if (exact) return [sessionKey, exact];
    const normalized = normalizeTranscriptSessionKey(sessionKey);
    for (const entry of this.liveStateBySession) {
      if (normalizeTranscriptSessionKey(entry[0]) === normalized) return entry;
    }
  }
  if (sessionId) {
    for (const entry of this.liveStateBySession) {
      if (entry[1].currentSessionId === sessionId || entry[1].transcript.sessionId === sessionId) {
        return entry;
      }
    }
  }
  return null;
}

export function cacheCurrentLiveState(
  this: ChatControllerSessionContext,
  sessionKey: string,
): void {
  if (!sessionKey) return;
  this.clearRunActivityTimer();
  this.runProbeToken = null;
  if (this.state.localPlaceholder) {
    const { pendingUserMessage, chatSending, runActivity } = this.state;
    if (pendingUserMessage) {
      this.localPlaceholderBySession.set(sessionKey, { pendingUserMessage, chatSending, runActivity });
    }
    return;
  }
  this.cacheCurrentTurnTiming();
  this.state.transcript.historyGeneration += 1;
  this.state.transcript.revision += 1;
  const turn = this.state.transcript.activeTurn;
  const hasUnsettledTurn =
    this.state.chatSending ||
    this.state.pendingUserMessage !== null ||
    turn?.status === 'running';
  if (turn && !hasUnsettledTurn && !shouldRetainOwnedReply(turn, this.state.chatMessages)) {
    this.state.transcript.activeTurn = null;
    this.state.transcript.revision += 1;
  }
  this.liveStateBySession.delete(sessionKey);
  this.liveStateBySession.set(sessionKey, {
    currentSessionId: this.state.currentSessionId,
    chatSending: this.state.chatSending,
    compactionInFlight: this.state.compactionInFlight,
    chatRunId: this.state.chatRunId,
    lastError: this.state.lastError,
    runActivity: this.state.runActivity,
    contextUsage: this.state.contextUsage,
    pendingUserMessage: this.state.pendingUserMessage,
    transcript: this.state.transcript,
    terminalLifecycleSeen: this.terminalLifecycleSeen,
    assistantSnapshotRunId: this.assistantSnapshotRunId,
    ignoredDeltaAfterAssistantSnapshotCount: this.ignoredDeltaAfterAssistantSnapshotCount,
  });
  if (this.liveStateBySession.size > 20) {
    const oldestSettledKey = [...this.liveStateBySession].find(
      ([, live]) => !live.chatSending && live.transcript.activeTurn?.status !== 'running',
    )?.[0];
    if (oldestSettledKey) this.liveStateBySession.delete(oldestSettledKey);
  }
}

export function restoreLiveState(this: ChatControllerSessionContext, sessionKey: string): boolean {
  const cachedEntry = this.state.localPlaceholder ? null : this.findLiveSessionState(sessionKey);
  if (!cachedEntry) {
    this.state.currentSessionId = null;
    this.state.chatSending = false;
    this.state.compactionInFlight = false;
    this.state.chatRunId = null;
    this.state.lastError = null;
    this.state.runActivity = null;
    this.state.contextUsage = null;
    this.state.pendingUserMessage = null;
    this.state.transcript = createChatTranscriptState(sessionKey, null);
    this.terminalLifecycleSeen = false;
    this.resetAssistantSnapshotSource();
    return false;
  }

  const [cachedKey, cached] = cachedEntry;
  if (cachedKey !== sessionKey) {
    this.liveStateBySession.delete(cachedKey);
    this.liveStateBySession.set(sessionKey, cached);
  }
  cached.transcript.sessionKey = sessionKey;
  if (cached.transcript.activeTurn) cached.transcript.activeTurn.sessionKey = sessionKey;
  this.state.currentSessionId = cached.currentSessionId;
  this.state.chatSending = cached.chatSending;
  this.state.compactionInFlight = cached.compactionInFlight;
  this.state.chatRunId = cached.chatRunId;
  this.state.lastError = cached.lastError;
  this.state.runActivity = cached.runActivity;
  this.state.contextUsage = cached.contextUsage;
  this.state.pendingUserMessage = cached.pendingUserMessage;
  this.state.transcript = cached.transcript;
  this.terminalLifecycleSeen = cached.terminalLifecycleSeen;
  this.assistantSnapshotRunId = cached.assistantSnapshotRunId;
  this.ignoredDeltaAfterAssistantSnapshotCount = cached.ignoredDeltaAfterAssistantSnapshotCount;
  if (this.state.chatSending && this.state.runActivity) this.scheduleRunActivityCheck();
  if (this.terminalLifecycleSeen && this.state.chatSending && !this.state.compactionInFlight) {
    this.scheduleChatLifecycleEndFallback();
  }
  return true;
}

export function isSelectedSession(this: ChatControllerSessionContext, sessionKey: string): boolean {
  return (
    !this.state.localPlaceholder &&
    normalizeTranscriptSessionKey(sessionKey) ===
    normalizeTranscriptSessionKey(this.state.sessionKey)
  );
}

export function getSessionRunId(
  this: ChatControllerSessionContext,
  sessionKey: string,
): string | null {
  if (this.isSelectedSession(sessionKey)) return this.state.chatRunId;
  return this.findLiveSessionState(sessionKey)?.[1].chatRunId ?? null;
}

export function bindAcknowledgedRun(
  this: ChatControllerSessionContext,
  sessionKey: string,
  provisionalRunId: string,
  acknowledgedRunId: string,
): void {
  if (this.isSelectedSession(sessionKey)) {
    if (this.state.chatRunId !== provisionalRunId) return;
    this.state.chatRunId = acknowledgedRunId;
    if (this.state.runActivity?.runId === provisionalRunId) {
      this.state.runActivity.runId = acknowledgedRunId;
    }
    bindAssistantTurnRunId(this.state.transcript, provisionalRunId, acknowledgedRunId);
    return;
  }

  const cached = this.findLiveSessionState(sessionKey)?.[1];
  if (!cached || cached.chatRunId !== provisionalRunId) return;
  cached.chatRunId = acknowledgedRunId;
  if (cached.runActivity?.runId === provisionalRunId) {
    cached.runActivity.runId = acknowledgedRunId;
  }
  bindAssistantTurnRunId(cached.transcript, provisionalRunId, acknowledgedRunId);
}

export function cacheCurrentTurnTiming(this: ChatControllerSessionContext): void {
  const turn = this.state.transcript.activeTurn;
  const sessionKey = turn?.sessionKey || this.state.transcript.sessionKey;
  if (!turn || !sessionKey) return;
  const existing = this.turnTimingBySession.get(sessionKey);
  const startedAt =
    existing?.runId === turn.runId ? Math.min(existing.startedAt, turn.startedAt) : turn.startedAt;
  this.turnTimingBySession.delete(sessionKey);
  this.turnTimingBySession.set(sessionKey, {
    runId: turn.runId,
    status: turn.status,
    startedAt,
    ...(turn.endedAt !== undefined ? { endedAt: turn.endedAt } : {}),
    ...(turn.modelRef || (existing?.runId === turn.runId && existing.modelRef)
      ? { modelRef: turn.modelRef ?? existing?.modelRef }
      : {}),
  });
  if (this.turnTimingBySession.size > 20) {
    const oldestSettledKey = [...this.turnTimingBySession].find(
      ([, timing]) => timing.status !== 'running',
    )?.[0];
    if (oldestSettledKey) this.turnTimingBySession.delete(oldestSettledKey);
  }
}

export function rememberRunModel(
  this: ChatControllerSessionContext,
  message: unknown,
  runId?: string | null,
  terminal = false,
): void {
  if (asRecord(message)?.role !== 'assistant' || !runId) return;
  const modelRef = readModelRef(message);
  if (!modelRef || isGatewayInjectedModelRef(modelRef)) return;
  const activity = this.state.runActivity;
  const turn = this.state.transcript.activeTurn;
  // An append can describe an earlier model attempt within this same run.
  // Live progress stays authoritative until the run reaches its terminal event.
  if (!terminal && this.state.chatSending && turn?.modelRef) return;
  if (activity?.runId === runId) {
    activity.model = modelRef;
    delete activity.provider;
  }
  if (turn?.runId === runId) turn.modelRef = modelRef;
  const cached = this.turnTimingBySession.get(this.state.sessionKey);
  if (cached?.runId === runId) {
    this.turnTimingBySession.set(this.state.sessionKey, { ...cached, modelRef });
  }
}

export function resetTranscriptForSession(
  this: ChatControllerSessionContext,
  sessionKey: string,
  sessionId: string | null,
  preserveTiming = true,
): void {
  this.pendingAnnounceEvents.clear();
  this.observedSessionMessageSeqBySession.delete(
    normalizeTranscriptSessionKey(this.state.transcript.sessionKey || sessionKey),
  );
  if (preserveTiming) {
    this.cacheCurrentTurnTiming();
  } else {
    this.turnTimingBySession.delete(this.state.transcript.sessionKey || sessionKey);
    this.turnTimingBySession.delete(sessionKey);
  }
  resetChatTranscriptState(this.state.transcript, sessionKey, sessionId);
}

export function finishCurrentTurnTiming(
  this: ChatControllerSessionContext,
  status: Exclude<AssistantTurnTiming['status'], 'running'>,
  runId?: string | null,
): void {
  const activeTurn = this.state.transcript.activeTurn;
  if (activeTurn?.status !== 'running') this.cacheCurrentTurnTiming();
  this.finishTurnTimingForSession(this.state.sessionKey, status, runId, activeTurn?.endedAt);
}

export function finishTurnTimingForSession(
  this: ChatControllerSessionContext,
  sessionKey: string,
  status: Exclude<AssistantTurnTiming['status'], 'running'>,
  runId?: string | null,
  endedAt = Date.now(),
): void {
  const timingKey = this.turnTimingBySession.has(sessionKey)
    ? sessionKey
    : [...this.turnTimingBySession.keys()].find(
        key => normalizeTranscriptSessionKey(key) === normalizeTranscriptSessionKey(sessionKey),
      );
  if (!timingKey) return;
  const cached = this.turnTimingBySession.get(timingKey);
  if (!cached || cached.status !== 'running') return;
  if (runId && cached.runId !== runId && !cached.runId.startsWith('justdo-')) return;
  this.turnTimingBySession.set(timingKey, {
    ...cached,
    status,
    endedAt,
  });
}

export function getCurrentTurnTiming(
  this: ChatControllerSessionContext,
): AssistantTurnTiming | null {
  if (this.state.localPlaceholder) return null;
  const activeTurn = this.state.transcript.activeTurn;
  const cached = this.turnTimingBySession.get(this.state.sessionKey);
  if (!activeTurn) {
    if (!cached || this.state.historyWindowEnd < this.state.loadedMessageCount) return null;
    const latestUserTimestamp = this.state.chatMessages.reduce<number | null>((latest, message) => {
      const record = asRecord(message);
      if (String(record?.role ?? '').toLowerCase() !== 'user') return latest;
      const timestamp = messageTimestampMs(message);
      return timestamp === null || (latest !== null && timestamp <= latest) ? latest : timestamp;
    }, null);
    if (
      cached.status !== 'running' &&
      cached.endedAt !== undefined &&
      latestUserTimestamp !== null &&
      latestUserTimestamp > cached.endedAt
    ) {
      return null;
    }
    return cached;
  }

  const canResumeCachedStart = cached?.status === 'running' && cached.runId === activeTurn.runId;
  return {
    runId: activeTurn.runId,
    status: activeTurn.status,
    startedAt: canResumeCachedStart
      ? Math.min(cached.startedAt, activeTurn.startedAt)
      : activeTurn.startedAt,
    ...(activeTurn.endedAt !== undefined ? { endedAt: activeTurn.endedAt } : {}),
    ...(activeTurn.modelRef || (canResumeCachedStart && cached.modelRef)
      ? { modelRef: activeTurn.modelRef ?? cached?.modelRef }
      : {}),
  };
}

export function ensureTranscriptSessionIdentity(this: ChatControllerSessionContext): void {
  if (this.state.transcript.sessionKey === this.state.sessionKey) return;
  this.resetTranscriptForSession(this.state.sessionKey, this.state.currentSessionId);
  this.state.transcript.persistedMessages = this.state.chatMessages;
}

export async function syncMessageSessionSubscription(
  this: ChatControllerSessionContext,
  sessionKey: string,
  options: { propagateFailure?: boolean; signal?: AbortSignal } = {},
): Promise<boolean> {
  const client = this.state.client;
  if (!client || !this.state.connected || !sessionKey) return false;

  const previousSessionKey = this.subscribedMessageSessionKey;
  const clientGeneration = client.generation;
  const localPlaceholder = this.state.localPlaceholder;
  if (!localPlaceholder && previousSessionKey === sessionKey) return true;
  const subscriptionSeq = ++this.messageSubscriptionSeq;
  // The previous subscription stops being a readiness guarantee as soon as
  // its removal is issued, including when selection returns before the ACK.
  this.subscribedMessageSessionKey = null;

  if (previousSessionKey) {
    await client
      .request('sessions.messages.unsubscribe', { key: previousSessionKey })
      .catch(() => {});
  }
  if (
    localPlaceholder ||
    this.state.client !== client ||
    client.generation !== clientGeneration ||
    options.signal?.aborted ||
    !this.state.connected ||
    subscriptionSeq !== this.messageSubscriptionSeq
  ) {
    return false;
  }
  try {
    await (options.signal
      ? client.request('sessions.messages.subscribe', { key: sessionKey }, { signal: options.signal })
      : client.request('sessions.messages.subscribe', { key: sessionKey }));
    if (
      this.state.client === client &&
      client.generation === clientGeneration &&
      !options.signal?.aborted &&
      this.state.connected &&
      subscriptionSeq === this.messageSubscriptionSeq
    ) {
      this.subscribedMessageSessionKey = sessionKey;
      return true;
    } else {
      // A newer transition may have requested this same key again. Unsubscribe
      // is key-scoped, so cleaning up that older ACK would remove the new edge.
      if (client.generation === clientGeneration &&
        (this.state.client !== client || !this.state.connected ||
          this.state.localPlaceholder || this.state.sessionKey !== sessionKey)) {
        await client.request('sessions.messages.unsubscribe', { key: sessionKey }).catch(() => {});
      }
      return false;
    }
  } catch (error) {
    if (subscriptionSeq === this.messageSubscriptionSeq) {
      this.subscribedMessageSessionKey = null;
    }
    if (options.propagateFailure) throw error;
    return false;
  }
}

export function isConnectionInitializationCurrent(
  this: ChatControllerSessionContext,
  params: {
    client: GatewayClient;
    sessionKey: string;
    initializationSeq: number;
  },
): boolean {
  return (
    this.state.client === params.client &&
    this.state.connected &&
    this.state.sessionKey === params.sessionKey &&
    this.connectionInitializationSeq === params.initializationSeq
  );
}

export async function waitForInitialHistoryRetry(
  this: ChatControllerSessionContext,
  delayMs: number,
  params: { client: GatewayClient; sessionKey: string; initializationSeq: number },
): Promise<boolean> {
  if (delayMs > 0) {
    await new Promise<void>(resolve => setTimeout(resolve, delayMs));
  } else {
    await Promise.resolve();
  }
  return this.isConnectionInitializationCurrent(params);
}

export async function loadInitialHistory(
  this: ChatControllerSessionContext,
  params: {
    client: GatewayClient;
    sessionKey: string;
    initializationSeq: number;
  },
): Promise<void> {
  let initialHistoryError: string | null = null;
  try {
    // The initial snapshot does not consume startup model/account metadata.
    const initialLoadSucceeded = await this.loadHistory(true);
    if (!this.isConnectionInitializationCurrent(params) || this.state.historyPreparationTimedOut) return;
    if (!initialLoadSucceeded) initialHistoryError = this.state.lastError;
    if (!this.expectInitialHistory || this.state.initialHistoryReady) return;

    // A subagent's originating task can be older than the recent startup
    // page. Follow the native offset chain before treating the missing row
    // as a persistence race and retrying the tail snapshot.
    while (this.state.historyHasMore && this.state.historyNextCursor) {
      const advanced = await this.loadOlderHistory();
      if (!this.isConnectionInitializationCurrent(params)) return;
      if (!this.expectInitialHistory || this.state.initialHistoryReady) return;
      if (!advanced) break;
    }

    for (const delayMs of this.initialHistoryRetryDelaysMs) {
      if (!(await this.waitForInitialHistoryRetry(delayMs, params))) return;
      const retrySucceeded = await this.loadHistory(false);
      if (!this.isConnectionInitializationCurrent(params) || this.state.historyPreparationTimedOut) return;
      if (retrySucceeded) {
        if (initialHistoryError !== null && this.state.lastError === initialHistoryError) {
          this.state.lastError = null;
        }
        initialHistoryError = null;
      } else {
        initialHistoryError = this.state.lastError;
      }
      if (!this.expectInitialHistory || this.state.initialHistoryReady) return;
    }
  } finally {
    if (!this.expectInitialHistory && this.isConnectionInitializationCurrent(params) && !this.state.chatLoading &&
      !this.state.historyReadFailed && !this.state.historyPreparationPending) {
      this.state.initialHistoryReady = true;
      this.notify();
    }
  }
}

export function hasExpectedInitialHistory(this: ChatControllerSessionContext): boolean {
  if (!this.expectInitialHistory) return true;
  return this.findExpectedInitialHistoryIndex(this.state.chatMessages) >= 0;
}

export function isExpectedInitialHistoryMessage(
  this: ChatControllerSessionContext,
  message: unknown,
): boolean {
  if (isSubagentTaskHistoryMessage(message)) return true;
  return (
    this.expectInitialUserMessage && String(asRecord(message)?.role ?? '').toLowerCase() === 'user'
  );
}

export function findExpectedInitialHistoryIndex(
  this: ChatControllerSessionContext,
  messages: readonly unknown[],
): number {
  return messages.findIndex(message => this.isExpectedInitialHistoryMessage(message));
}

export function admitExpectedInitialHistoryMessage(
  this: ChatControllerSessionContext,
  message: unknown,
): boolean {
  if (
    !this.expectInitialHistory ||
    this.hasExpectedInitialHistory() ||
    !this.isExpectedInitialHistoryMessage(message)
  ) {
    return false;
  }
  const projected = projectGatewayHistoryForDisplay([message]);
  if (projected.length !== 1 || !this.isExpectedInitialHistoryMessage(projected[0])) return false;
  const authoritativeMessage = projected[0] as GatewayMessage;
  const pendingMessage = this.state.pendingUserMessage;
  const admittedMessage =
    pendingMessage &&
    Array.isArray(pendingMessage.content) &&
    isPendingUserMessageMatch(authoritativeMessage, pendingMessage as unknown as GatewayMessage)
      ? { ...authoritativeMessage, content: pendingMessage.content }
      : authoritativeMessage;
  const admittedMessages = [admittedMessage];

  // session.message is emitted after OpenClaw appends the transcript row and
  // carries that authoritative row. Admit the task immediately instead of
  // waiting for a second history read, which can still observe an older
  // paged snapshot. Keep the optimistic attachment blocks until canonical
  // media hydration finishes, so the first durable row cannot flash the
  // image away. Forked parent context and assistant-only in-flight tails are
  // intentionally excluded from the subagent's own visible timeline.
  this.state.transcript.historySource = 'gateway';
  this.pendingHistoryReload = true;
  this.setCurrentSessionMessages(admittedMessages, { resetLoadedHistory: true });
  this.state.lastError = null;
  this.state.initialHistoryReady = true;
  this.notify();
  this.hydrateCurrentSessionImages(admittedMessages, this.state.sessionKey);
  return true;
}

export async function initializeConnectedSession(
  this: ChatControllerSessionContext,
  params: {
    client: GatewayClient;
    sessionKey: string;
    initializationSeq: number;
    resumedTransport: boolean;
  },
): Promise<void> {
  if (!this.isConnectionInitializationCurrent(params)) return;
  if (this.state.localPlaceholder) {
    await this.syncMessageSessionSubscription(params.sessionKey);
    return;
  }
  void this.loadProgressCard(params.sessionKey, true);
  if (!this.isConnectionInitializationCurrent(params)) return;
  // Establish the durable notification edge before taking the snapshot. Any
  // write racing the snapshot then either appears in history or queues a
  // session.message catch-up reload.
  const subscription = this.syncMessageSessionSubscription(params.sessionKey);
  let barrierTimer: ReturnType<typeof setTimeout> | null = null;
  const barrierTimedOut = Symbol('message-subscription-barrier-timeout');
  const subscriptionResult = await Promise.race([
    subscription,
    new Promise<typeof barrierTimedOut>(resolve => {
      barrierTimer = setTimeout(
        () => resolve(barrierTimedOut),
        this.initialMessageSubscriptionBarrierTimeoutMs,
      );
    }),
  ]);
  if (barrierTimer !== null) clearTimeout(barrierTimer);
  if (subscriptionResult === barrierTimedOut) {
    // A local Gateway should normally acknowledge immediately. Do not leave
    // the drawer blank for the client's full RPC timeout if it does not;
    // once the late subscription succeeds, force a catch-up snapshot to
    // close the temporary notification gap.
    void subscription.then(subscribed => {
      if (subscribed && this.isConnectionInitializationCurrent(params)) {
        void this.loadHistory(true);
      }
    });
  }
  if (!this.isConnectionInitializationCurrent(params)) return;

  // A local optimistic activity is not a native run identity. Only an actual
  // turn/send owner needs recovery; otherwise first-send preparation would
  // wait for the very history load it is allowed to run alongside.
  // Main can start a run while the renderer transport is offline. A close
  // observed while idle has no suspended ID, so capture the current owner at
  // initialization as well instead of trusting the old transport label.
  const pendingRunId =
    this.state.transcript.activeTurn?.status === 'running'
      ? this.state.transcript.activeTurn.runId
      : this.state.chatSending
        ? this.state.chatRunId
        : null;
  if (pendingRunId || (params.resumedTransport && this.suspendedRunId)) {
    this.suspendedRunId = pendingRunId ?? this.suspendedRunId;
    await this.reconcileSuspendedRun();
    if (this.state.historyPreparationTimedOut) return;
    for (const delayMs of this.initialHistoryRetryDelaysMs) {
      if (!this.suspendedRunId || !this.state.chatSending) break;
      if (!(await this.waitForInitialHistoryRetry(delayMs, params))) return;
      await this.reconcileSuspendedRun();
      if (this.state.historyPreparationTimedOut) return;
    }
    if (!this.expectInitialHistory && !this.state.initialHistoryReady && this.isConnectionInitializationCurrent(params) &&
      !this.state.historyReadFailed && !this.state.historyPreparationPending) {
      this.state.initialHistoryReady = true;
      this.notify();
    }
    return;
  }
  const turn = this.state.transcript.activeTurn;
  await this.loadInitialHistory(params);
  if (
    turn?.status === 'final' && this.state.transcript.activeTurn === turn &&
    !this.state.chatSending && !this.state.historyPreparationTimedOut &&
    this.isConnectionInitializationCurrent(params) &&
    shouldRetainOwnedReply(turn, this.state.chatMessages)
  ) {
    const reply = readOwnedLiveReply(turn, turn.runId);
    if (reply) this.schedulePostFinalHistoryReload(params.sessionKey, { runId: turn.runId, replyOwner: reply.owner });
  }
}

function restoreSelectedMessageHistory(this: ChatControllerSessionContext): void {
  const { sessionKey, localPlaceholder } = this.state;
  const cached = localPlaceholder ? undefined : this.chatMessagesBySession.get(sessionKey);
  this.currentMessageHistory = cached ?? new ChunkedMessageHistory();
  this.state.chatMessages = this.currentMessageHistory.recentMessages;
  this.state.loadedMessageCount = this.currentMessageHistory.length;
  const initialWindow = latestHistoryWindow(this.currentMessageHistory.length);
  this.state.historyWindowStart = initialWindow.start;
  this.state.historyWindowEnd = initialWindow.end;
  this.state.visibleChatMessages = this.currentMessageHistory.slice(
    initialWindow.start,
    initialWindow.end,
  );
  this.state.transcript.persistedMessages = this.state.chatMessages;
  this.state.transcript.historySource = localPlaceholder
    ? 'optimistic'
    : this.historySourceBySession.get(sessionKey) ?? 'optimistic';
}

export async function connect(
  this: ChatControllerSessionContext,
  url: string,
  token: string,
  sessionKey: string,
  { localPlaceholder = false }: SessionSelectionOptions,
): Promise<void> {
  this.historyReadAbortController?.abort();
  this.historyReadAbortController = null;
  this.state.historyPreparationPending = false;
  this.state.historyPreparationTimedOut = false;
  this.manualCompactionRecoveryGeneration += 1;
  for (const key of this.manualCompactionRequestIdsBySession.keys()) {
    this.settleCompactionRequest(key);
    this.clearLocalCompactionStatus(key);
  }
  this.manualCompactionRequestIdsBySession.clear();
  this.rememberHistoryPagination(this.state.sessionKey);
  // Stop existing client
  this.state.client?.stop();
  this.state.connected = false;
  this.state.transportStatus = 'connecting';
  this.messageSubscriptionSeq += 1;
  this.connectionInitializationSeq += 1;
  this.subscribedMessageSessionKey = null;
  this.progressCardLoadGeneration += 1;
  this.progressCardCache.clear();

  this.state.sessionKey = sessionKey;
  this.state.localPlaceholder = localPlaceholder;
  this.historyPagingGeneration += 1;
  this.state.currentSessionId = null;
  this.state.initialHistoryReady = false;
  this.state.historyReadFailed = false;
  this.state.olderHistory = { status: OlderHistoryStatus.Idle };
  this.restoreHistoryPagination(sessionKey);
  this.resetTranscriptForSession(sessionKey, null);
  this.state.chatLoading = !localPlaceholder;
  restoreSelectedMessageHistory.call(this);
  this.state.chatRunId = null;
  if (this.state.chatSending && this.state.pendingUserMessage) {
    this.beginRunActivity(`justdo-pending-${Date.now()}`);
  } else {
    this.clearRunActivity();
  }
  this.state.compactionInFlight = false;
  this.terminalLifecycleSeen = false;
  this.suspendedRunId = null;
  this.state.lastError = null;
  this.state.progressCard = null;
  this.state.progressCardLoading = false;
  this.state.progressCardAvailable = false;
  this.state.progressCardError = null;
  this.resetAssistantSnapshotSource();
  this.notify();

  const { GatewayClient } = await import('../client');
  const client = new GatewayClient({
    url,
    token,
    onHello: hello => this.handleHello(hello),
    onEvent: event => this.handleEvent(event),
    onGap: ({ expected, received }) => {
      debugLog('[ChatCtrl] Gateway event sequence gap; reconnecting for history recovery', {
        expected,
        received,
        sessionKey: this.state.sessionKey,
      });
    },
    onClose: () => this.handleClose(),
  });

  this.state.client = client;
  client.start();
}

export async function switchSession(
  this: ChatControllerSessionContext,
  sessionKey: string,
  options: SwitchSessionOptions = {},
): Promise<void> {
  this.historyReadAbortController?.abort();
  this.historyReadAbortController = null;
  this.state.historyPreparationPending = false;
  this.state.historyPreparationTimedOut = false;
  const previousSessionKey = this.state.sessionKey;
  if (
    this.expectedPlanImplementationReset &&
    normalizeTranscriptSessionKey(this.expectedPlanImplementationReset.sessionKey) !==
      normalizeTranscriptSessionKey(sessionKey)
  ) {
    this.expectedPlanImplementationReset = null;
  }
  const promotionSource = options.localPlaceholder ? undefined : options.promoteFromSessionKey?.trim();
  this.cacheCurrentLiveState(previousSessionKey);
  this.rememberHistoryPagination(previousSessionKey);
  const draftSource = options.localPlaceholder ? sessionKey : promotionSource;
  const draft = draftSource ? this.localPlaceholderBySession.get(draftSource) : undefined;
  if (draftSource) this.localPlaceholderBySession.delete(draftSource);
  debugLog('[ChatCtrl] switchSession:', sessionKey, {
    hadPendingUserMsg: !!this.state.pendingUserMessage,
    chatSending: this.state.chatSending,
    msgCount: this.state.chatMessages.length,
    previousSessionKey,
    promotionSource,
    isTempSessionPromotion: Boolean(promotionSource && draft),
  });
  this.clearLifecycleEndFallback();
  if (!draft || previousSessionKey !== promotionSource) {
    this.pendingAnnounceEvents.clear();
  }
  this.state.sessionKey = sessionKey;
  this.state.localPlaceholder = options.localPlaceholder ?? false;
  this.historyPagingGeneration += 1;
  this.progressCardLoadGeneration += 1;
  this.state.progressCard = this.state.localPlaceholder
    ? null
    : this.progressCardCache.get(sessionKey) ?? null;
  if (this.state.localPlaceholder) this.state.progressCardAvailable = false;
  this.state.progressCardLoading = false;
  this.state.progressCardError = null;
  this.state.initialHistoryReady = false;
  this.state.historyReadFailed = false;
  this.state.olderHistory = { status: OlderHistoryStatus.Idle };
  this.restoreHistoryPagination(sessionKey);
  this.restoreLiveState(sessionKey);
  if (draft && !this.state.chatSending && this.state.transcript.activeTurn?.status !== 'running') {
    this.state.pendingUserMessage = draft.pendingUserMessage;
    this.state.chatSending = draft.chatSending;
    this.state.runActivity = draft.runActivity;
    this.scheduleRunActivityCheck();
  }
  restoreSelectedMessageHistory.call(this);
  this.suspendedRunId = null;
  this.state.chatLoading = !this.state.localPlaceholder;
  this.pendingHistoryReload = false;
  this.observedSessionMessageSeqBySession.clear();
  this.clearPostFinalHistoryReload();
  this.clearDeferredHistoryReload();
  this.clearActiveToolHistoryCatchUp();
  this.restorePendingManualCompactions(sessionKey);
  const client = this.state.connected ? this.state.client : null;
  const initializationSeq = ++this.connectionInitializationSeq;
  this.notify();

  if (client) {
    await this.initializeConnectedSession({
      client,
      sessionKey,
      initializationSeq,
      resumedTransport: false,
    });
  }
}

export function disconnect(this: ChatControllerSessionContext): void {
  this.historyReadAbortController?.abort();
  this.historyReadAbortController = null;
  this.state.historyPreparationPending = false;
  this.state.historyPreparationTimedOut = false;
  this.manualCompactionRecoveryGeneration += 1;
  this.manualCompactionRequestIdsBySession.clear();
  this.settledCompactionEventIds.clear();
  this.clearLifecycleEndFallback();
  this.clearPostFinalHistoryReload();
  this.clearDeferredHistoryReload();
  this.clearActiveToolHistoryCatchUp();
  for (const sessionKey of [...this.localCompactionStatusBySession.keys()]) {
    this.clearLocalCompactionStatus(sessionKey);
  }
  this.state.client?.stop();
  this.state.client = null;
  this.state.connected = false;
  this.state.olderHistory = { status: OlderHistoryStatus.Idle };
  this.state.transportStatus = 'disconnected';
  this.state.chatSending = false;
  this.clearRunActivity();
  this.state.compactionInFlight = false;
  this.terminalLifecycleSeen = false;
  this.suspendedRunId = null;
  this.pendingAnnounceEvents.clear();
  this.clearAllSideChatRuns();
  this.observedSessionMessageSeqBySession.clear();
  this.historyReloadRequested.clear();
  this.immediateHistoryReloadRequested.clear();
  this.connectionInitializationSeq += 1;
  this.messageSubscriptionSeq += 1;
  this.subscribedMessageSessionKey = null;
  this.progressCardLoadGeneration += 1;
  this.progressCardCache.clear();
  this.state.progressCard = null;
  this.state.progressCardLoading = false;
  this.state.progressCardAvailable = false;
  this.state.progressCardError = null;
  this.notify();
}

export function handleHello(this: ChatControllerSessionContext, hello: GatewayHelloOk): void {
  debugLog('[ChatCtrl] handleHello — connected, sessionKey:', this.state.sessionKey);
  const resumedTransport = this.state.transportStatus === 'reconnecting';
  this.state.connected = true;
  this.state.gatewayConnectedAt = Date.now();
  this.state.transportStatus = 'connected';
  this.messageSubscriptionSeq += 1;
  this.subscribedMessageSessionKey = null;
  this.state.hello = hello;
  this.state.lastError = null;
  this.state.progressCardAvailable =
    !this.state.localPlaceholder && this.isGatewayMethodAdvertised(PROGRESS_CARD_GET_METHOD);
  const recoveryGeneration = ++this.manualCompactionRecoveryGeneration;
  this.restorePendingManualCompactions();
  this.notify();

  // Subscribe to session events (matches webchat: subscribeSessions + syncSelectedSessionMessageSubscription)
  this.state.client?.request('sessions.subscribe', {}).catch(() => {});
  const client = this.state.client;
  if (!client) return;
  const sessionKey = this.state.sessionKey;
  const initializationSeq = ++this.connectionInitializationSeq;
  // Restore the sending fence synchronously, then read operation receipts
  // after initial history so an unconfirmed-result notice stays visible.
  void this.initializeConnectedSession({
    client,
    sessionKey,
    initializationSeq,
    resumedTransport,
  }).finally(() => this.reconcileManualCompactions(client, recoveryGeneration));
}

export function handleClose(this: ChatControllerSessionContext): void {
  this.historyReadAbortController?.abort();
  this.historyReadAbortController = null;
  this.state.historyPreparationPending = false;
  this.state.historyPreparationTimedOut = false;
  this.manualCompactionRecoveryGeneration += 1;
  // A reconnected socket must establish authoritative history again. Invalidate
  // requests on this transport even when GatewayClient reuses its identity.
  this.state.initialHistoryReady = false;
  this.state.historyReadFailed = false;
  this.connectionInitializationSeq += 1;
  this.historyPagingGeneration += 1;
  this.state.olderHistory = { status: OlderHistoryStatus.Idle };
  if (!this.state.chatSending && this.state.runActivity?.yielded) this.clearRunActivity();
  for (const cached of this.liveStateBySession.values()) {
    if (!cached.chatSending && cached.runActivity?.yielded) cached.runActivity = null;
  }
  for (const runId of this.pendingSideChats.keys()) {
    this.publishSideChatFailure(runId);
    this.retainSideChatTombstone(runId);
  }
  // Progress observed on the lost transport is no longer an active fact.
  // Fresh native events/history can restore it; an unobserved failure must
  // not leave a permanent local "compacting" card after reconnection.
  for (const [sessionKey, status] of this.localCompactionStatusBySession) {
    if (status.message.__openclaw.phase !== 'in-progress') continue;
    this.clearLocalCompactionStatus(sessionKey);
    const cached = this.findLiveSessionState(sessionKey)?.[1];
    if (cached) cached.compactionInFlight = false;
  }
  const runInProgress =
    this.state.transcript.activeTurn?.status === 'running' ||
    (this.state.chatSending && this.state.runActivity !== null);
  this.suspendedRunId =
    this.state.transcript.activeTurn?.status === 'running'
      ? this.state.transcript.activeTurn.runId
      : this.state.chatSending
        ? this.state.chatRunId
        : null;
  this.state.connected = false;
  this.state.transportStatus = this.state.client && runInProgress ? 'reconnecting' : 'disconnected';
  // A transport interruption is not a terminal run event. Preserve the
  // active turn and sending state until history or Gateway events establish
  // the business outcome.
  this.state.compactionInFlight = false;
  this.terminalLifecycleSeen = false;
  this.messageSubscriptionSeq += 1;
  this.subscribedMessageSessionKey = null;
  this.progressCardLoadGeneration += 1;
  this.state.progressCard = null;
  this.state.progressCardLoading = false;
  this.state.progressCardAvailable = false;
  this.notify();
}
