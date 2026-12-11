import { createPropertyContext } from '@shared/app/propertyContext';
import { readErrorDisplayMessage } from '@shared/openclaw/errorDisplay';
import { FAILED_RUN_MESSAGE_FLAG } from '@shared/openclaw/runFailureDisplay';
import type { RealtimeVoiceTimelineUpdate } from '@shared/speech/realtimeVoice';

import { RealtimeVoiceProjection } from '../model/voice/realtime-voice-projection';
import {
  appendTerminalMessage,
  asRecord,
  assistantEventText,
  type ChatContextUsageSnapshot,
  ChatControllerOptions,
  ChatHistorySnapshot,
  ChatState,
  ChatStateListener,
  ChatStreamListener,
  ChatStreamUpdateKind,
  cloneAssistantTurn,
  collectActiveThinkingText,
  contextUsageSnapshotsEqual,
  debugLog,
  DEFAULT_INITIAL_HISTORY_RETRY_DELAYS_MS,
  DEFAULT_INITIAL_MESSAGE_SUBSCRIPTION_BARRIER_TIMEOUT_MS,
  hasStableProgressOwner,
  InFlightRunSnapshot,
  isChatTextRetraction,
  isHiddenOrPendingControlReplyText,
  LocalCompactionStatus,
  LocalPlaceholderDraft,
  normalizeSessionId,
  OlderHistoryStatus,
  PostFinalHistoryRecovery,
  type PostFinalHistoryRequest,
  readChatContextUsageSnapshot,
  readNonBlankString,
  readStringList,
  resolveInterruptedTurnMessage,
  RewindEditorDraft,
  SessionLiveState,
  SessionSelectionOptions,
  SideChatResult,
  SideChatResultListener,
  SideChatStreamListener,
  SideChatStreamUpdate,
  summarizeMessagesForDebug,
  SwitchSessionOptions,
  withThinkingContent,
} from './chat-controller-support';
import * as chatControllerCompaction from './compaction/chat-controller-compaction';
import {
  type ChatControllerCompactionContext,
  type ManualCompactionOperation,
} from './compaction/chat-controller-compaction';
import * as chatControllerSession from './connection/chat-controller-session';
import { type ChatControllerSessionContext } from './connection/chat-controller-session';
import { AcpRunProgress } from './execution/acp-run-progress';
import {
  hasSelectedAssistantTextSource,
  recoverAssistantText,
} from './execution/assistant-text-recovery';
import * as chatControllerProgress from './execution/chat-controller-progress';
import { type ChatControllerProgressContext } from './execution/chat-controller-progress';
import * as chatControllerRecovery from './execution/chat-controller-recovery';
import { type ChatControllerRecoveryContext } from './execution/chat-controller-recovery';
import { findPersistedChatFinal } from './execution/chat-final-source';
import type { ActiveToolHistoryOptions, ChatControllerHistoryContext } from './history/chat-controller-history';
import * as chatControllerHistory from './history/chat-controller-history';
import { McpAppSession } from './mcp-app/mcp-app-session';
export type {
  ChatContextUsageSnapshot,
  ChatControllerOptions,
  ChatState,
  ChatStateListener,
  ChatStreamListener,
  ChatStreamUpdateKind,
  RewindEditorDraft,
  SideChatResult,
  SideChatResultListener,
  SideChatStreamListener,
  SideChatStreamUpdate,
} from './chat-controller-support';
/**
 * Chat controller — manages chat state and gateway interaction.
 * Simplified version of OpenClaw's controllers/chat.ts.
 *
 * This directly replicates the webchat's approach:
 * - Connects to gateway via GatewayClient
 * - Loads history via chat.history / chat.startup RPC
 * - Handles streaming events (delta, final, aborted, error)
 * - Sends messages via chat.send RPC
 *
 * No renderer-side transcript cache and no Redux. JustDo-specific Gateway
 * methods stay narrow: they only recover data that OpenClaw intentionally
 * omits from bounded history payloads.
 */

import { parseBrowserAnnotationPrompt } from '@shared/browser/browserMessageContext';
import { type CoworkAttachmentPayload, toGatewayAttachment } from '@shared/cowork/attachments';
import {
  isDefinitiveSessionGoalGatewayError,
  normalizeSessionGoal,
  type SessionGoalMutationResult,
  SessionGoalStatus,
} from '@shared/cowork/sessionGoal';
import {
  parseGoalStartObjective,
  resolveSlashInput,
  SlashCommandBeforeSendHook,
  SlashCommandExecution,
} from '@shared/cowork/slashCommands';
import {
  normalizeAgentEvent,
  type NormalizedAgentEvent,
  type NormalizedChatEvent,
  readTerminalGuardObservation,
} from '@shared/openclaw/agentEvent';
import { isInternalManagedSubagentHandoffError } from '@shared/openclaw/internalRunError';
import { type ProgressCard } from '@shared/openclaw/progressCard';
import { modelRefFromIdentity } from '@shared/providers/modelRef';
import type { LocalTtsSpeakResult } from '@shared/speech/localTts';

import { toAttachmentContentBlocks } from '@/libs/openclaw-chat/attachments';
import type {
  GatewayClient,
  GatewayCloseInfo,
  GatewayEventFrame,
  GatewayHelloOk,
} from '@/libs/openclaw-chat/gateway/client';
import { type ChatHistoryPage } from '@/libs/openclaw-chat/gateway/history/chat-history-protocol';
import { traceTimelineController } from '@/libs/openclaw-chat/model/chat-timeline-trace';
import {
  type AssistantTurn,
  type AssistantTurnTiming,
  beginAssistantTurn,
  bindAssistantTurnRunId,
  type ChatTranscriptState,
  createChatTranscriptState,
  type HistorySource,
  isTerminalRun,
  normalizeTranscriptSessionKey,
  pruneRecentRuns,
  RECENT_RUN_RETENTION_MS,
  type TranscriptReducerDependencies,
} from '@/libs/openclaw-chat/model/chat-transcript-state';
import {
  readCommittedLiveReplyId,
  readOwnedLiveReply,
} from '@/libs/openclaw-chat/model/history/assistant-history-handoff';
import { ChunkedMessageHistory } from '@/libs/openclaw-chat/model/history/chunked-message-history';
import { markOptimisticHistoryTail } from '@/libs/openclaw-chat/model/history/optimistic-history-tail';
import {
  readPreambleText,
  readToolProgressText,
  reduceAgentEvent,
  reduceChatEvent,
  restoreInFlightContent,
} from '@/libs/openclaw-chat/model/turn/agent-event-reducer';
import {
  advanceRunActivity,
  createRunActivity,
  retainYieldedActivity,
  RUN_PROBE_INTERVAL_MS,
  RUN_STALL_NOTICE_MS,
  type RunActivity,
  type RunActivityOptions,
  type RunProgressStage,
} from '@/libs/openclaw-chat/model/turn/run-activity';
import {
  readCommandOutputActivity,
  readRunContinuation,
  readRunningToolActivity,
  readRunProgress,
  refineRunContinuation,
} from '@/libs/openclaw-chat/model/turn/run-progress';
import {
  persistFailedRun,
  projectGatewayHistoryForDisplay,
  shouldHideMessage,
  stripAssistantSilentReplySuffix,
} from '@/libs/openclaw-chat/pipeline/history-display-normalizer';
import { i18nService } from '@/services/i18n';

import { markNativeBoardRealtime } from '../pipeline/native-board';
import type { GatewayMessage } from '../types';
import {
  hasNativePendingFollowup, nativeQueuedInputRunId, queuedInputSnapshot, readLiveQueuedInput, retireNativeQueuedInput,
} from './input/chat-pending-inputs';
import { hasUnconfirmedQueuedInput, matchInputForRecovery, sendQueuedInput } from './input/chat-queued-input';
import {
  beginQueuedInputEdit, closeQueuedInputEditLocally, dismissQueuedSteeringRecovery, finishQueuedInputEdit,
  type QueuedInputActionGuard, type QueuedInputEditAction, readQueuedInputEditor, restoreQueuedSteering, steerQueuedInput,
} from './input/chat-queued-input-steering';

function matchesActiveHistoryRun(
  info: ChatHistorySnapshot['sessionInfo'], sessionKey: string, sessionId: string, runId: string,
): boolean {
  const ids = info?.activeRunIds;
  return info?.sessionId === sessionId &&
    (info.key === undefined || normalizeTranscriptSessionKey(info.key) === normalizeTranscriptSessionKey(sessionKey)) &&
    info.hasActiveRun === true && (ids === undefined || (Array.isArray(ids) && ids.includes(runId)));
}

// ─── ChatController ─────────────────────────────────────────────────────────

export class ChatController {
  readonly mcpApps = new McpAppSession(() => {
    const {
      client,
      connected,
      sessionKey,
      currentSessionId,
      initialHistoryReady,
      historyReadFailed,
    } = this.state;
    if (
      !client ||
      !connected ||
      !sessionKey ||
      !currentSessionId ||
      !initialHistoryReady ||
      historyReadFailed
    )
      return;
    const generation = client.generation;
    const agentId = /^agent:([^:]+):/.exec(sessionKey)?.[1];
    return {
      client,
      generation,
      sessionKey,
      sessionId: currentSessionId,
      agentId,
      isOwnerCurrent: () =>
        this.state.client === client &&
        this.state.connected &&
        client.generation === generation &&
        (this.state.sessionKey === sessionKey
          ? this.state.currentSessionId === currentSessionId && !this.state.historyReadFailed
          : this.liveStateBySession.get(sessionKey)?.currentSessionId === currentSessionId),
      isCurrent: () =>
        this.state.client === client &&
        this.state.connected &&
        this.state.sessionKey === sessionKey &&
        this.state.currentSessionId === currentSessionId &&
        this.state.initialHistoryReady &&
        !this.state.historyReadFailed &&
        client.generation === generation,
    };
  });

  private readonly localSlashCommandHandlers = new Map<
    string,
    (argumentsText: string, onSettled?: () => void) => Promise<void>
  >([['compact', (argumentsText, onSettled) => this.compactSession(argumentsText, onSettled)]]);

  private readonly slashCommandBeforeSendHandlers = new Map<
    string,
    (sessionKey: string) => Promise<void>
  >([
    [
      SlashCommandBeforeSendHook.EnsureSessionEntry,
      sessionKey => this.ensureSessionEntry(sessionKey),
    ],
  ]);

  private chatMessagesBySession = new Map<string, ChunkedMessageHistory>();
  private historySourceBySession = new Map<string, HistorySource>();
  private liveStateBySession = new Map<string, SessionLiveState>();
  private readonly localPlaceholderBySession = new Map<string, LocalPlaceholderDraft>();
  private turnTimingBySession = new Map<string, AssistantTurnTiming>();
  private currentMessageHistory = new ChunkedMessageHistory();
  private readonly realtimeVoiceProjection = new RealtimeVoiceProjection();
  private transcriptImageCache = new Map<string, Promise<string | null>>();
  private transcriptImageReadsActive = 0;
  private transcriptImageReadWaiters: Array<() => void> = [];
  readonly state: ChatState;
  private listeners: Set<ChatStateListener> = new Set();
  private streamListeners: Set<ChatStreamListener> = new Set();
  private sideChatResultListeners: Set<SideChatResultListener> = new Set();
  private sideChatStreamListeners: Set<SideChatStreamListener> = new Set();
  private localSideChatRunIds = new Set<string>();
  private pendingSideChats = new Map<string, { question: string; sessionKey: string }>();
  private sideChatTranscripts = new Map<string, ChatTranscriptState>();
  private sideChatAssistantSnapshotRunIds = new Set<string>();
  private sideChatTombstoneOrder: string[] = [];
  private lifecycleEndFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private postFinalHistoryReloadTimer: ReturnType<typeof setTimeout> | null = null;
  private postFinalHistoryRecovery: PostFinalHistoryRecovery | null = null;
  private deferredHistoryReload: chatControllerRecovery.DeferredHistoryReload | null = null;
  private activeToolHistoryCatchUpTimer: ReturnType<typeof setTimeout> | null = null;
  private deferredHistoryReloadAttempts = new Map<string, number>();
  private observedSessionMessageSeqBySession = new Map<
    string,
    {
      sessionId: string | null;
      seq: number | null;
      pendingCatchUp: boolean;
      catchUpTargetSeq: number | null;
      catchUpAttempts: number;
      unsequencedCatchUpCompleted: boolean;
    }
  >();
  private localCompactionStatusBySession = new Map<string, LocalCompactionStatus>();
  private settledCompactionEventIds = new Set<string>();
  private manualCompactionRequestIdsBySession = new Map<string, string>();
  private manualCompactionOperations = new Map<string, ManualCompactionOperation>();
  private manualCompactionRecoveryGeneration = 0;
  private progressCardCache = new Map<string, ProgressCard | null>();
  private progressCardLoadGeneration = 0;
  private readonly acpRunProgress = new AcpRunProgress(
    () => this.state,
    () => this.getActiveNativeChatRunId(),
  );
  private assistantSnapshotRunId: string | null = null;
  private ignoredDeltaAfterAssistantSnapshotCount = 0;
  private pendingAnnounceEvents = new Map<string, NormalizedAgentEvent[]>();
  private historyLoadSeq = 0;
  private historyPagingGeneration = 0;
  private historyPaginationAdvanced = false;
  private historyPaginationBySession = new Map<
    string,
    { hasMore: boolean; nextCursor: string | null; advanced: boolean }
  >();
  private displayedHistoryLeafBySession = new Map<string, string | null>();
  private newerHistoryNavigationRevision = 0;
  private connectionInitializationSeq = 0;
  private subscribedMessageSessionKey: string | null = null;
  private messageSubscriptionSeq = 0;
  private suspendedRunId: string | null = null;
  private runActivityTimer: ReturnType<typeof setTimeout> | null = null;
  private runProbeToken: symbol | null = null;
  private readonly acknowledgedChatTurns = new WeakMap<AssistantTurn, {
    runId: string;
    sessionId: string;
    client: GatewayClient;
    generation: number;
  }>();
  private readonly unconfirmedChatRuns = new WeakMap<ChatTranscriptState, { runId: string; sessionId: string }>();
  private readonly inactiveChatRuns = new WeakMap<ChatTranscriptState, {
    runId: string;
    sessionKey: string;
    sessionId: string;
    turn: AssistantTurn;
    activity: RunActivity;
    client: GatewayClient;
    generation: number;
    historyGeneration: number;
    agentSeq: number;
  }>();
  private terminalLifecycleSeen = false;
  private transcriptIdSequence = 0;
  private readonly retainedGoalStartOperations = new Map<
    string,
    {
      signature: string;
      operationId: string;
      issuedAtMs: number;
    }
  >();
  private readonly expectInitialHistory: boolean;
  private readonly expectInitialUserMessage: boolean;
  private readonly initialMessageSubscriptionBarrierTimeoutMs: number;
  private readonly initialHistoryRetryDelaysMs: readonly number[];
  private readonly transcriptDependencies: TranscriptReducerDependencies = {
    now: () => Date.now(),
    createId: prefix => `${prefix}-${++this.transcriptIdSequence}`,
  };

  /** Compact state snapshot for diagnostic logging */
  private _snap(): Record<string, unknown> {
    return {
      chatSending: this.state.chatSending,
      chatRunId: this.state.chatRunId,
      msgCount: this.currentMessageHistory.length,
      activeItemCount: this.state.transcript.activeTurn?.items.length ?? 0,
      activeTurnStatus: this.state.transcript.activeTurn?.status ?? null,
      hasPending: !!this.state.pendingUserMessage,
      pendingReload: this.pendingHistoryReload,
      chatLoading: this.state.chatLoading,
      initialHistoryReady: this.state.initialHistoryReady,
      connected: this.state.connected,
      msgRoles: (this.state.chatMessages as Array<Record<string, unknown>>)
        .slice(-5)
        .map(
          m =>
            `${m.role ?? '?'}${(m as Record<string, unknown>).__openclawStreamFallback ? '(fallback)' : ''}`,
        ),
      tail: summarizeMessagesForDebug(this.state.chatMessages, 3),
    };
  }

  constructor(options: ChatControllerOptions = {}) {
    this.expectInitialHistory = options.expectInitialHistory === true;
    this.expectInitialUserMessage = options.expectInitialUserMessage === true;
    this.initialMessageSubscriptionBarrierTimeoutMs = Math.max(
      0,
      options.initialMessageSubscriptionBarrierTimeoutMs ??
        DEFAULT_INITIAL_MESSAGE_SUBSCRIPTION_BARRIER_TIMEOUT_MS,
    );
    this.initialHistoryRetryDelaysMs =
      options.initialHistoryRetryDelaysMs ?? DEFAULT_INITIAL_HISTORY_RETRY_DELAYS_MS;
    this.state = {
      client: null,
      connected: false,
      gatewayConnectedAt: null,
      transportStatus: 'connecting',
      sessionKey: '',
      localPlaceholder: false,
      currentSessionId: null,
      initialHistoryReady: false,
      chatLoading: false,
      olderHistory: { status: OlderHistoryStatus.Idle },
      get historyLoadingOlder() { return this.olderHistory.status === OlderHistoryStatus.Loading; },
      historyHasMore: false,
      historyNextCursor: null,
      loadedMessageCount: 0,
      chatMessages: [],
      visibleChatMessages: [],
      historyWindowStart: 0,
      historyWindowEnd: 0,
      chatSending: false,
      compactionInFlight: false,
      chatRunId: null,
      lastError: null,
      hello: null,
      runActivity: null,
      contextUsage: null,
      progressCard: null,
      progressCardLoading: false,
      progressCardAvailable: false,
      progressCardError: null,
      pendingUserMessage: null,
      transcript: createChatTranscriptState(),
    };
  }

  async speak(text: string): Promise<LocalTtsSpeakResult> {
    return window.electron.speechSynthesis.speak(text);
  }

  /** Set an optimistic user message shown until the next loadHistory.
   *  Also marks chatSending=true so fallback history reloads are deferred. */
  setPendingUserMessage(
    text: string,
    attachments: CoworkAttachmentPayload[] = [],
    gatewayMessage?: string,
    onOptimisticMessage?: (message: object) => void,
  ): void {
    debugLog('[ChatCtrl] setPendingUserMessage:', text.slice(0, 60));
    const attachmentBlocks = toAttachmentContentBlocks(attachments);
    const displaySource =
      gatewayMessage && parseBrowserAnnotationPrompt(gatewayMessage) ? gatewayMessage : text;
    const rawPendingMessage = {
      role: 'user',
      content:
        attachmentBlocks.length > 0
          ? [{ type: 'text', text: displaySource }, ...attachmentBlocks]
          : displaySource,
      text,
      timestamp: Date.now(),
    };
    this.state.pendingUserMessage = (projectGatewayHistoryForDisplay([rawPendingMessage])[0] ??
      rawPendingMessage) as NonNullable<ChatState['pendingUserMessage']>;
    onOptimisticMessage?.(this.state.pendingUserMessage);
    this.state.chatSending = true;
    this.beginRunActivity(`justdo-pending-${Date.now()}`);
    this.notify();
  }

  /** Clear sending state (e.g. when session start fails) */
  clearSending(
    expectedSessionKey?: string,
    expectedRunId?: string | null,
    { localPlaceholder = false }: SessionSelectionOptions = {},
  ): void {
    if (localPlaceholder && expectedSessionKey &&
      (!this.state.localPlaceholder || this.state.sessionKey !== expectedSessionKey)) {
      this.localPlaceholderBySession.delete(expectedSessionKey);
      return;
    }
    if (!localPlaceholder && expectedSessionKey && !this.isSelectedSession(expectedSessionKey)) {
      const cached = this.findLiveSessionState(expectedSessionKey)?.[1];
      if (!cached || (expectedRunId !== undefined && cached.chatRunId !== expectedRunId)) return;
      cached.chatSending = false;
      cached.chatRunId = null;
      cached.pendingUserMessage = null;
      cached.assistantSnapshotRunId = null;
      cached.ignoredDeltaAfterAssistantSnapshotCount = 0;
      cached.runActivity = null;
      return;
    }
    if (expectedRunId !== undefined && this.state.chatRunId !== expectedRunId) return;
    this.state.chatSending = false;
    this.state.chatRunId = null;
    this.state.pendingUserMessage = null;
    this.resetAssistantSnapshotSource();
    this.clearRunActivity();
    this.notify();
  }

  /** Apply a confirmed result only to the same live run, including background sessions. */
  settleConfirmedRun(
    sessionKey: string,
    runId: string,
    state: 'completed' | 'failed' | 'aborted',
    receipt?: { endedAt: number; error?: string },
  ): void {
    const live = this.isSelectedSession(sessionKey)
      ? this.state
      : this.findLiveSessionState(sessionKey)?.[1];
    if (!live) return;
    if (this.unconfirmedChatRunId(live) === runId) this.unconfirmedChatRuns.delete(live.transcript);
    const turn = live.transcript.activeTurn;
    // Sending can already be cleared while the transcript still awaits its
    // terminal frame. Never let an old receipt terminate a replacement run.
    if ((live.chatRunId ?? (turn?.status === 'running' ? turn.runId : null)) !== runId) {
      // A Main-started run can be stopped before its first stream frame. Keep
      // its terminal fence without creating a message or touching newer work.
      if (!isTerminalRun(live.transcript, runId)) {
        live.transcript.terminalRunIds.add(runId);
        live.transcript.recentRuns.set(runId, {
          runId,
          sessionId: live.currentSessionId,
          lifecycleGeneration: null,
          lastAgentSeq: -1,
          terminalStatus:
            state === 'completed' ? 'final' : state === 'failed' ? 'error' : 'aborted',
          expiresAt: this.transcriptDependencies.now() + RECENT_RUN_RETENTION_MS,
        });
        pruneRecentRuns(live.transcript, this.transcriptDependencies.now());
      }
      return;
    }
    const event: NormalizedChatEvent = {
      runId,
      sessionKey,
      sessionId: this.isSelectedSession(sessionKey)
        ? this.state.currentSessionId
        : (this.findLiveSessionState(sessionKey)?.[1].currentSessionId ?? null),
      lifecycleGeneration: turn?.lifecycleGeneration ?? null,
      frameSeq: null,
      replace: false,
      state: state === 'completed' ? 'final' : state === 'failed' ? 'error' : 'aborted',
      ...(receipt ? { endedAt: receipt.endedAt, errorMessage: receipt.error } : {}),
    };
    if (!this.isSelectedSession(sessionKey)) {
      this.applyBackgroundChatEvent(event);
      return;
    }
    if (reduceChatEvent(this.state.transcript, event, this.transcriptDependencies) === 'applied') {
      this.handleChatEvent(event);
      this.notify();
    }
  }

  /** Adopt an accepted Goal resume before its first Gateway stream event arrives. */
  beginGoalResume(sessionKey: string, runId: string): void {
    const normalizedRunId = runId.trim();
    if (
      !normalizedRunId ||
      normalizeTranscriptSessionKey(sessionKey) !==
        normalizeTranscriptSessionKey(this.state.sessionKey)
    ) {
      return;
    }
    const activeTurn = this.state.transcript.activeTurn;
    // The lifecycle event can beat the IPC response. Never replace an already
    // observed copy of this run or discard content received during admission.
    if (activeTurn?.runId === normalizedRunId) return;

    beginAssistantTurn(
      this.state.transcript,
      {
        runId: normalizedRunId,
        sessionId: this.state.currentSessionId,
        startedAt: Date.now(),
      },
      this.transcriptDependencies,
    );
    this.state.chatSending = true;
    this.state.chatRunId = normalizedRunId;
    this.beginRunActivity(normalizedRunId);
    this.state.lastError = null;
    this.resetAssistantSnapshotSource();
    this.notify();
  }

  /** Reload the saved progress card without starting an agent turn. */
  refreshProgressCard(): Promise<boolean> {
    return chatControllerProgress.refreshProgressCard.call(this.chatControllerProgressContext);
  }

  /** Safely dismiss an unchanged, fully completed progress card. */
  dismissProgressCard(): Promise<boolean> {
    return chatControllerProgress.dismissProgressCard.call(this.chatControllerProgressContext);
  }

  observeAcpRunProgress(document: Document, changed: () => void): () => void {
    return this.acpRunProgress.observe(document, changed);
  }

  getAcpRunProgress() {
    return this.acpRunProgress.current;
  }

  /** Subscribe to state changes */
  subscribe(listener: ChatStateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Admitted Talk captions share this display owner, never the persisted transcript. */
  acceptRealtimeVoiceUpdate(update: RealtimeVoiceTimelineUpdate): void {
    if (this.realtimeVoiceProjection.accept(update, this.voiceProjectionContext())) this.notify();
  }

  clearRealtimeVoiceProjection(): void {
    if (this.realtimeVoiceProjection.clear()) this.notify();
  }

  getLiveVoiceTranscripts() {
    return this.realtimeVoiceProjection.entries(this.voiceProjectionContext());
  }

  private voiceProjectionContext() {
    return { connected: this.state.connected, sessionKey: this.state.sessionKey,
      sessionId: this.state.currentSessionId, client: this.state.client,
      clientGeneration: this.state.client?.generation ?? 0,
      historyGeneration: this.state.transcript.historyGeneration, messages: this.getLoadedMessages() };
  }

  /** Subscribe to stream updates (for real-time rendering) */
  onStream(listener: ChatStreamListener): () => void {
    this.streamListeners.add(listener);
    return () => this.streamListeners.delete(listener);
  }

  /** Subscribe to ephemeral /btw replies, which never enter the main transcript. */
  onSideChatResult(listener: SideChatResultListener): () => void {
    this.sideChatResultListeners.add(listener);
    return () => this.sideChatResultListeners.delete(listener);
  }

  /** Subscribe to isolated /btw Thinking, Tool, and Content timeline updates. */
  onSideChatStream(listener: SideChatStreamListener): () => void {
    this.sideChatStreamListeners.add(listener);
    return () => this.sideChatStreamListeners.delete(listener);
  }

  private publishSideChatStream(
    runId: string,
    sessionKey: string,
    kind: ChatStreamUpdateKind = 'stream',
    turn: AssistantTurn | null = this.sideChatTranscripts.get(runId)?.activeTurn ?? null,
  ): void {
    const update: SideChatStreamUpdate = {
      runId,
      sessionKey,
      turn: turn ? cloneAssistantTurn(turn) : null,
      kind,
    };
    for (const listener of this.sideChatStreamListeners) listener(update);
  }

  private clearSideChatTranscript(
    runId: string,
    sessionKey: string,
    kind: ChatStreamUpdateKind = 'terminal',
  ): void {
    this.sideChatTranscripts.delete(runId);
    this.sideChatAssistantSnapshotRunIds.delete(runId);
    this.publishSideChatStream(runId, sessionKey, kind, null);
  }

  private publishSideChatFailure(runId: string, text = ''): void {
    const pending = this.pendingSideChats.get(runId);
    if (!pending) return;
    this.pendingSideChats.delete(runId);
    const result: SideChatResult = {
      runId,
      sessionKey: pending.sessionKey,
      question: pending.question,
      text,
      isError: true,
    };
    for (const listener of this.sideChatResultListeners) listener(result);
    this.clearSideChatTranscript(runId, pending.sessionKey);
  }

  private retainSideChatTombstone(runId: string): void {
    if (!this.sideChatTombstoneOrder.includes(runId)) this.sideChatTombstoneOrder.push(runId);
    while (this.sideChatTombstoneOrder.length > 256) {
      const expiredRunId = this.sideChatTombstoneOrder.shift();
      if (expiredRunId && !this.pendingSideChats.has(expiredRunId)) {
        this.localSideChatRunIds.delete(expiredRunId);
      }
    }
  }

  private clearSideChatRun(runId: string): void {
    this.localSideChatRunIds.delete(runId);
    this.pendingSideChats.delete(runId);
    this.sideChatTranscripts.delete(runId);
    this.sideChatAssistantSnapshotRunIds.delete(runId);
    this.sideChatTombstoneOrder = this.sideChatTombstoneOrder.filter(id => id !== runId);
  }

  private clearAllSideChatRuns(): void {
    this.sideChatTombstoneOrder = [];
    this.pendingSideChats.clear();
    this.sideChatTranscripts.clear();
    this.sideChatAssistantSnapshotRunIds.clear();
    this.localSideChatRunIds.clear();
  }

  private notify(): void {
    this.mcpApps.refreshBinding();
    this.acpRunProgress.sync();
    debugLog('[ChatCtrl] ▶ notify', this._snap());
    for (const listener of this.listeners) listener(this.state);
  }

  private notifyStream(kind: ChatStreamUpdateKind = 'stream'): void {
    debugLog('[ChatCtrl] ▶ notifyStream', this._snap());
    for (const listener of this.streamListeners) listener(kind);
  }

  private beginRunActivity(runId: string, startedAt = Date.now()): void {
    this.clearRunActivityTimer();
    this.runProbeToken = null;
    this.inactiveChatRuns.delete(this.state.transcript);
    this.state.runActivity = createRunActivity(runId, startedAt);
    this.scheduleRunActivityCheck();
  }

  private updateRunActivity(
    runId: string,
    stage: RunProgressStage,
    options: RunActivityOptions = {},
  ): void {
    const at = options.at ?? Date.now();
    let activity = this.state.runActivity;
    if (!activity || (activity.yielded && activity.runId !== runId && this.state.chatRunId === runId)) {
      this.beginRunActivity(runId, at);
      activity = this.state.runActivity;
    }
    if (!activity) return;
    if (activity.runId !== runId) {
      if (!activity.runId.startsWith('justdo-')) return;
      activity.runId = runId;
    }
    const stageChanged = activity.stage !== stage;
    const activeTurn = this.state.transcript.activeTurn;
    const continuation = stage === 'waiting-continuation'
      ? readRunContinuation(activeTurn, runId, activity, options.yielded)
      : undefined;
    activity = advanceRunActivity(
      activity,
      stage,
      { ...options, at, continuation },
      [...(activeTurn?.toolById.values() ?? [])].some(
        tool => tool.status === 'running',
      ),
    );
    this.state.runActivity = activity;
    const modelRef = modelRefFromIdentity(activity.model, activity.provider);
    if (
      modelRef &&
      activeTurn &&
      (activeTurn.runId === activity.runId || activeTurn.runId.startsWith('justdo-'))
    ) {
      activeTurn.modelRef = modelRef;
    }
    if (options.modelActivity || stageChanged) {
      this.scheduleRunActivityCheck();
    }
  }

  private scheduleRunActivityCheck(delayMs?: number): void {
    this.clearRunActivityTimer();
    const activity = this.state.runActivity;
    if (!activity || !this.state.chatSending || activity.yielded) return;
    const quietSince = Math.max(
      activity.lastModelActivityAt ?? activity.startedAt,
      activity.stageChangedAt,
    );
    const delay =
      delayMs ?? Math.max(0, RUN_STALL_NOTICE_MS - Math.max(0, Date.now() - quietSince));
    this.runActivityTimer = setTimeout(() => {
      this.runActivityTimer = null;
      if (!this.state.runActivity || !this.state.chatSending) return;
      const runId = this.state.runActivity.runId;
      const sessionKey = this.state.sessionKey;
      this.notify();
      void this.probeActiveRun().finally(() => {
        if (
          this.state.runActivity?.runId === runId &&
          this.state.sessionKey === sessionKey &&
          this.state.chatSending &&
          !this.runActivityTimer
        ) {
          this.scheduleRunActivityCheck(RUN_PROBE_INTERVAL_MS);
        }
      });
    }, delay);
  }

  private async probeActiveRun(): Promise<void> {
    const {
      runActivity: activity, client, sessionKey, currentSessionId, chatRunId, transcript, compactionInFlight,
    } = this.state;
    if (
      !activity || activity.yielded || !client || !this.state.connected ||
      this.state.localPlaceholder || this.runProbeToken
    ) return;
    const runId = activity.runId;
    const generation = client.generation;
    const suspendedRunId = this.suspendedRunId;
    const { activeTurn, historyGeneration } = transcript;
    const agentSeq = activeTurn?.lastAgentSeq;
    const lifecycleGeneration = activeTurn?.lifecycleGeneration;
    const probeToken = Symbol('run-probe');
    const isCurrent = () =>
      this.runProbeToken === probeToken &&
      this.state.client === client && client.generation === generation && this.state.connected &&
      !this.state.localPlaceholder &&
      this.state.sessionKey === sessionKey && this.state.currentSessionId === currentSessionId &&
      this.state.transcript === transcript && transcript.historyGeneration === historyGeneration &&
      this.state.chatSending && this.state.chatRunId === chatRunId &&
      this.state.runActivity === activity && activity.runId === runId &&
      this.state.compactionInFlight === compactionInFlight && this.suspendedRunId === suspendedRunId &&
      transcript.activeTurn === activeTurn && activeTurn?.lastAgentSeq === agentSeq &&
      activeTurn?.lifecycleGeneration === lifecycleGeneration;
    const describe = async () => (await client.request<{ session?: Record<string, unknown> | null }>(
      'sessions.describe', { key: sessionKey },
    ))?.session;
    this.runProbeToken = probeToken;
    if (activity.probeState === 'idle' || activity.probeState === 'active') activity.probeState = 'checking';
    this.notify();
    try {
      const session = await describe();
      if (!isCurrent()) return;
      const active = session?.hasActiveRun === true;
      const matchedRun =
        currentSessionId && session?.key === sessionKey && session.sessionId === currentSessionId &&
        chatRunId === runId && activeTurn?.runId === runId &&
        activeTurn.sessionId === currentSessionId && activeTurn.status === 'running' && !suspendedRunId;
      if (matchedRun && session.hasActiveRun === false && !compactionInFlight) {
        const receipt = asRecord(await client.request('agent.wait', { runId, timeoutMs: 0 }));
        if (!isCurrent()) return;
        const outcome = chatControllerRecovery.readRunWaitDisplayOutcome(receipt, {
          runId, sessionId: currentSessionId,
        });
        const missingResult = receipt?.runId === runId && receipt.status === 'timeout' &&
          receipt.endedAt === undefined && receipt.timeoutPhase === undefined &&
          receipt.yielded !== true && !receipt.pendingError;
        const acknowledgement = this.acknowledgedChatTurns.get(activeTurn);
        const admitted = acknowledgement?.runId === runId && acknowledgement.sessionId === currentSessionId;
        let verifiedIdle = false;
        if (outcome || (missingResult && admitted)) {
          const confirmedSession = await describe();
          if (!isCurrent()) return;
          if (
            confirmedSession?.key === sessionKey && confirmedSession.sessionId === currentSessionId &&
            confirmedSession.lifecycleRevision === session.lifecycleRevision &&
            confirmedSession.hasActiveRun === false
          ) {
            if (outcome) {
              this.settleConfirmedRun(sessionKey, runId, outcome.state, outcome);
              return;
            }
            verifiedIdle = true;
            this.inactiveChatRuns.set(transcript, {
              runId, sessionKey, sessionId: currentSessionId, turn: activeTurn, activity, client, generation, historyGeneration,
              agentSeq: activeTurn.lastAgentSeq,
            });
          } else if (
            confirmedSession?.key !== sessionKey || confirmedSession.sessionId !== currentSessionId ||
            confirmedSession.lifecycleRevision !== session.lifecycleRevision ||
            (Array.isArray(confirmedSession.activeRunIds) && confirmedSession.activeRunIds.includes(runId))
          ) {
            this.inactiveChatRuns.delete(transcript);
          }
        } else {
          this.inactiveChatRuns.delete(transcript);
        }
        activity.probeState = outcome || (missingResult && admitted && !verifiedIdle) ? 'failed' : 'inactive';
        activity.activeRunConfirmedAt = null;
      } else {
        const activeRunIds = session?.activeRunIds;
        let confirmedRun = Array.isArray(activeRunIds) && activeRunIds.includes(runId);
        if (matchedRun && active && transcript.sessionId === currentSessionId) {
          const needsConfirmation = this.getActiveNativeChatRunId() === null;
          const mayHaveSuccessor = activeTurn.items.length === 0 && !confirmedRun &&
            Array.isArray(activeRunIds) && activeRunIds.length > 0 &&
            this.unconfirmedChatRunId(this.state) === runId;
          // Read the scoped in-flight snapshot for an embedded run or a successor.
          if (mayHaveSuccessor || (activeRunIds === undefined && needsConfirmation)) {
            const history = await client.request<ChatHistorySnapshot>('chat.history', {
              sessionKey, limit: 1,
            }, { timeoutMs: RUN_PROBE_INTERVAL_MS });
            if (!isCurrent()) return;
            const snapshot = history?.inFlightRun;
            if (history?.sessionId === currentSessionId && snapshot) {
              if (mayHaveSuccessor && activeTurn.items.length === 0 && activeRunIds.includes(snapshot.runId)) {
                this.applyInFlightRunSnapshot(snapshot, sessionKey, currentSessionId, runId, history.sessionInfo, true);
                if (this.state.chatRunId !== runId) return;
              }
              confirmedRun = snapshot.runId === runId &&
                matchesActiveHistoryRun(history.sessionInfo, sessionKey, currentSessionId, runId);
            }
          }
          if (confirmedRun && needsConfirmation) {
            this.acknowledgedChatTurns.set(activeTurn, { runId, sessionId: currentSessionId, client, generation });
          }
        }
        if (session?.key !== sessionKey || session.sessionId !== currentSessionId || confirmedRun) {
          this.inactiveChatRuns.delete(transcript);
        }
        activity.probeState = active ? 'active' : 'idle';
        activity.activeRunConfirmedAt = active ? Date.now() : null;
      }
      this.notify();
    } catch {
      if (!isCurrent()) return;
      activity.probeState = 'failed';
      activity.activeRunConfirmedAt = null;
      this.notify();
    } finally {
      if (this.runProbeToken === probeToken) this.runProbeToken = null;
    }
  }

  private clearRunActivityTimer(): void {
    if (!this.runActivityTimer) return;
    clearTimeout(this.runActivityTimer);
    this.runActivityTimer = null;
  }

  private clearRunActivity(): void {
    this.clearRunActivityTimer();
    this.runProbeToken = null;
    this.inactiveChatRuns.delete(this.state.transcript);
    this.state.runActivity = null;
  }

  private getInactiveChatRun(cached?: SessionLiveState, forSuccessor = false): AssistantTurn | null {
    const { client, connected } = this.state;
    const { chatSending, chatRunId, currentSessionId, runActivity, transcript, compactionInFlight } = cached ?? this.state;
    const observed = this.inactiveChatRuns.get(transcript);
    return observed && connected && chatSending && observed.turn.status === 'running' &&
      client === observed.client && client.generation === observed.generation &&
      (forSuccessor || (runActivity?.probeState === 'inactive' && transcript.historyGeneration === observed.historyGeneration)) &&
      transcript.activeTurn === observed.turn &&
      chatRunId === observed.runId && observed.turn.runId === observed.runId &&
      normalizeTranscriptSessionKey(transcript.sessionKey) === normalizeTranscriptSessionKey(observed.sessionKey) &&
      currentSessionId === observed.sessionId && currentSessionId === observed.turn.sessionId &&
      runActivity === observed.activity && observed.turn.lastAgentSeq === observed.agentSeq &&
      (cached || !this.suspendedRunId) && !compactionInFlight
      ? observed.turn : null;
  }

  private releaseChatDisplay(turn: AssistantTurn | null, cached?: SessionLiveState, retire = true): void {
    const live = cached ?? this.state;
    const { transcript } = live;
    if (transcript.activeTurn !== turn) return;
    if (retire && turn) transcript.retiredDisplayRunIds.add(turn.runId);
    transcript.activeTurn = null;
    transcript.revision += 1;
    live.chatSending = false;
    live.chatRunId = null;
    if (cached) {
      this.inactiveChatRuns.delete(transcript);
      cached.runActivity = null;
      cached.terminalLifecycleSeen = false;
      cached.assistantSnapshotRunId = null;
      cached.ignoredDeltaAfterAssistantSnapshotCount = 0;
    } else {
      this.terminalLifecycleSeen = false;
      this.resetAssistantSnapshotSource();
      this.clearLifecycleEndFallback();
      this.clearRunActivity();
    }
  }

  private unconfirmedChatRunId(live: Pick<SessionLiveState, 'transcript' | 'currentSessionId'>): string | null {
    const admission = this.unconfirmedChatRuns.get(live.transcript);
    return admission && admission.sessionId === live.currentSessionId ? admission.runId : null;
  }

  noteUnconfirmedChatRun(sessionKey: string, runId: string, sessionId: string): void {
    const live = this.isSelectedSession(sessionKey)
      ? this.state : this.findLiveSessionState(sessionKey)?.[1];
    if (live?.chatRunId === runId && (!live.currentSessionId || live.currentSessionId === sessionId)) {
      this.unconfirmedChatRuns.set(live.transcript, { runId, sessionId });
    }
  }

  private conflictsWithInactiveChatRun(runId: string | null, cached?: SessionLiveState): boolean {
    const live = cached ?? this.state;
    const unconfirmedRunId = this.unconfirmedChatRunId(live);
    if (unconfirmedRunId && live.chatRunId && live.chatRunId !== runId &&
      (unconfirmedRunId === live.chatRunId || unconfirmedRunId === runId)) return true;
    const previous = this.getInactiveChatRun(cached, true);
    return previous !== null && previous.runId !== runId;
  }

  private releaseInactiveChatRunForSuccessor(
    successor: Pick<NormalizedAgentEvent, 'runId' | 'sessionKey' | 'sessionId'>,
    cached?: SessionLiveState,
  ): void {
    const previous = this.getInactiveChatRun(cached, true);
    const { transcript } = cached ?? this.state;
    if (
      !previous || successor.runId === previous.runId || successor.sessionId !== previous.sessionId ||
      !successor.sessionKey ||
      normalizeTranscriptSessionKey(successor.sessionKey) !== normalizeTranscriptSessionKey(previous.sessionKey) ||
      transcript.retiredDisplayRunIds.has(successor.runId) ||
      isTerminalRun(transcript, successor.runId)
    ) return;
    this.releaseChatDisplay(previous, cached);
  }

  private recordChatRunStart(
    event: NormalizedAgentEvent,
    live: Pick<SessionLiveState, 'currentSessionId' | 'transcript'>,
    previousTurn: AssistantTurn | null,
    previousRunId: string | undefined,
  ): void {
    const turn = live.transcript.activeTurn;
    const client = this.state.client;
    if (
      client && turn?.runId === event.runId && (turn !== previousTurn || previousRunId === event.runId) &&
      event.sessionId && event.sessionId === turn.sessionId && event.sessionId === live.currentSessionId &&
      event.sessionKey && normalizeTranscriptSessionKey(event.sessionKey) === normalizeTranscriptSessionKey(turn.sessionKey)
    ) this.acknowledgedChatTurns.set(turn, {
      runId: event.runId, sessionId: event.sessionId, client, generation: client.generation,
    });
  }

  private cacheSessionMessages(
    sessionKey: string,
    history: ChunkedMessageHistory = this.currentMessageHistory,
  ): void {
    return chatControllerSession.cacheSessionMessages.call(
      this.chatControllerSessionContext,
      sessionKey,
      history,
    );
  }

  private findLiveSessionState(
    sessionKey: string | null | undefined,
    sessionId?: string | null,
  ): [string, SessionLiveState] | null {
    return chatControllerSession.findLiveSessionState.call(
      this.chatControllerSessionContext,
      sessionKey,
      sessionId,
    );
  }

  private cacheCurrentLiveState(sessionKey: string): void {
    return chatControllerSession.cacheCurrentLiveState.call(
      this.chatControllerSessionContext,
      sessionKey,
    );
  }

  private restoreLiveState(sessionKey: string): boolean {
    return chatControllerSession.restoreLiveState.call(
      this.chatControllerSessionContext,
      sessionKey,
    );
  }

  private isSelectedSession(sessionKey: string): boolean {
    return chatControllerSession.isSelectedSession.call(
      this.chatControllerSessionContext,
      sessionKey,
    );
  }

  private getSessionRunId(sessionKey: string): string | null {
    return chatControllerSession.getSessionRunId.call(
      this.chatControllerSessionContext,
      sessionKey,
    );
  }

  private bindAcknowledgedRun(
    sessionKey: string,
    provisionalRunId: string,
    acknowledgedRunId: string,
  ): void {
    return chatControllerSession.bindAcknowledgedRun.call(
      this.chatControllerSessionContext,
      sessionKey,
      provisionalRunId,
      acknowledgedRunId,
    );
  }

  private persistRunFailure(
    sessionKey: string,
    sessionId: string | null,
    runId: string | null,
    error: string,
    timestamp = Date.now(),
  ): void {
    const liveState = this.isSelectedSession(sessionKey)
      ? this.state
      : this.findLiveSessionState(sessionKey, sessionId)?.[1];
    const activeTurn = liveState?.transcript.activeTurn;
    persistFailedRun({
      sessionKey,
      sessionId: sessionId ?? liveState?.currentSessionId ?? activeTurn?.sessionId ?? null,
      runId,
      error,
      timestamp,
      promptTimestamp:
        activeTurn && (!runId || activeTurn.runId === runId) ? activeTurn.startedAt : null,
    });
  }

  private settleChatSend(
    sessionKey: string,
    runId: string,
    state: 'final' | 'error',
    errorMessage?: string,
  ): void {
    const sessionId = this.isSelectedSession(sessionKey)
      ? this.state.currentSessionId
      : (this.findLiveSessionState(sessionKey)?.[1].currentSessionId ?? null);
    const terminalMessage =
      state === 'error'
        ? {
            role: 'system',
            content: errorMessage ?? 'Unknown error',
            isError: true,
            [FAILED_RUN_MESSAGE_FLAG]: true,
            runId,
            timestamp: Date.now(),
          }
        : undefined;
    const event: NormalizedChatEvent = {
      runId,
      sessionKey,
      sessionId,
      lifecycleGeneration: null,
      frameSeq: null,
      state,
      replace: false,
      ...(terminalMessage ? { message: terminalMessage } : {}),
      ...(errorMessage ? { errorMessage } : {}),
    };

    if (!this.isSelectedSession(sessionKey)) {
      this.applyBackgroundChatEvent(event);
      return;
    }
    if (reduceChatEvent(this.state.transcript, event, this.transcriptDependencies) !== 'applied') {
      return;
    }
    if (state === 'error') {
      this.persistRunFailure(
        sessionKey,
        sessionId,
        runId,
        errorMessage ?? 'Unknown error',
        terminalMessage?.timestamp,
      );
    }
    this.finishTurnTimingForSession(sessionKey, state, runId);
    this.state.chatSending = false;
    this.state.chatRunId = null;
    this.clearRunActivity();
    this.resetAssistantSnapshotSource();
    if (state === 'error') {
      this.state.lastError = errorMessage ?? 'Unknown error';
      this.setCurrentSessionMessages([...this.state.chatMessages, terminalMessage]);
    }
    this.notify();
  }

  private settleCompactionRequest(sessionKey: string): void {
    return chatControllerCompaction.settleCompactionRequest.call(
      this.chatControllerCompactionContext,
      sessionKey,
    );
  }

  hasPendingManualCompaction(sessionKey: string): boolean {
    return this.isSelectedSession(sessionKey) &&
      chatControllerCompaction.hasPendingManualCompaction.call(this.chatControllerCompactionContext);
  }

  private cacheCurrentTurnTiming(): void {
    return chatControllerSession.cacheCurrentTurnTiming.call(this.chatControllerSessionContext);
  }

  private rememberRunModel(message: unknown, runId?: string | null, terminal = false): void {
    return chatControllerSession.rememberRunModel.call(
      this.chatControllerSessionContext,
      message,
      runId,
      terminal,
    );
  }

  private resetTranscriptForSession(
    sessionKey: string,
    sessionId: string | null,
    preserveTiming = true,
  ): void {
    return chatControllerSession.resetTranscriptForSession.call(
      this.chatControllerSessionContext,
      sessionKey,
      sessionId,
      preserveTiming,
    );
  }

  private finishCurrentTurnTiming(
    status: Exclude<AssistantTurnTiming['status'], 'running'>,
    runId?: string | null,
  ): void {
    return chatControllerSession.finishCurrentTurnTiming.call(
      this.chatControllerSessionContext,
      status,
      runId,
    );
  }

  private finishTurnTimingForSession(
    sessionKey: string,
    status: Exclude<AssistantTurnTiming['status'], 'running'>,
    runId?: string | null,
    endedAt = Date.now(),
  ): void {
    return chatControllerSession.finishTurnTimingForSession.call(
      this.chatControllerSessionContext,
      sessionKey,
      status,
      runId,
      endedAt,
    );
  }

  getCurrentTurnTiming(): AssistantTurnTiming | null {
    return chatControllerSession.getCurrentTurnTiming.call(this.chatControllerSessionContext);
  }

  private setCurrentSessionMessages(
    messages: unknown[],
    options: { resetLoadedHistory?: boolean; preserveActiveTurn?: boolean } = {},
  ): void {
    return chatControllerHistory.setCurrentSessionMessages.call(
      this.chatControllerHistoryContext,
      messages,
      options,
    );
  }

  /**
   * A live run owns the visible timeline, so history reconciliation correctly
   * refuses to replace it. The transcript can still repair that timeline by a
   * stable Tool call ID: hydrate known cards plus their preceding Thinking and
   * visible content, and restore a Tool whose Agent start frame was missed.
   */
  private hydrateActiveToolItemsFromHistory(
    messages: unknown[],
    options: ActiveToolHistoryOptions = {},
  ): boolean {
    return chatControllerHistory.hydrateActiveToolItemsFromHistory.call(
      this.chatControllerHistoryContext,
      messages,
      options,
    );
  }

  private publishActiveToolHistoryRepair(newerOwnedAppend?: unknown): void {
    return chatControllerHistory.publishActiveToolHistoryRepair.call(
      this.chatControllerHistoryContext,
      newerOwnedAppend,
    );
  }

  private updateLocalCompactionMessage(
    sessionKey: string,
    statusId: string,
    replacement: unknown | null,
  ): void {
    return chatControllerCompaction.updateLocalCompactionMessage.call(
      this.chatControllerCompactionContext,
      sessionKey,
      statusId,
      replacement,
    );
  }

  private projectLocalCompactionStatus(sessionKey: string, messages: unknown[]): unknown[] {
    return chatControllerCompaction.projectLocalCompactionStatus.call(
      this.chatControllerCompactionContext,
      sessionKey,
      messages,
    );
  }

  private beginLocalCompactionStatus(
    sessionKey: string,
    options: { forceNew?: boolean; eventId?: string } = {},
  ): LocalCompactionStatus {
    return chatControllerCompaction.beginLocalCompactionStatus.call(
      this.chatControllerCompactionContext,
      sessionKey,
      options,
    );
  }

  private completeLocalCompactionStatus(
    sessionKey: string,
    tokens?: { before?: number; after?: number },
  ): LocalCompactionStatus | null {
    return chatControllerCompaction.completeLocalCompactionStatus.call(
      this.chatControllerCompactionContext,
      sessionKey,
      tokens,
    );
  }

  private updateLocalCompactionSummary(
    sessionKey: string,
    status: LocalCompactionStatus,
    data: Record<string, unknown>,
  ): void {
    return chatControllerCompaction.updateLocalCompactionSummary.call(
      this.chatControllerCompactionContext,
      sessionKey,
      status,
      data,
    );
  }

  private clearLocalCompactionStatus(sessionKey: string): void {
    return chatControllerCompaction.clearLocalCompactionStatus.call(
      this.chatControllerCompactionContext,
      sessionKey,
    );
  }

  private applyHistoryWindow(window: { start: number; end: number }): boolean {
    return chatControllerHistory.applyHistoryWindow.call(this.chatControllerHistoryContext, window);
  }

  private rememberHistoryPagination(sessionKey: string): void {
    return chatControllerHistory.rememberHistoryPagination.call(
      this.chatControllerHistoryContext,
      sessionKey,
    );
  }

  private restoreHistoryPagination(sessionKey: string): void {
    return chatControllerHistory.restoreHistoryPagination.call(
      this.chatControllerHistoryContext,
      sessionKey,
    );
  }

  private resetHistoryPagination(sessionKey: string): void {
    return chatControllerHistory.resetHistoryPagination.call(
      this.chatControllerHistoryContext,
      sessionKey,
    );
  }

  showOlderHistory(): Promise<boolean> {
    return chatControllerHistory.showOlderHistory.call(this.chatControllerHistoryContext);
  }

  showNewerHistory(): boolean {
    return chatControllerHistory.showNewerHistory.call(this.chatControllerHistoryContext);
  }

  showLatestHistory(): boolean {
    return chatControllerHistory.showLatestHistory.call(this.chatControllerHistoryContext);
  }

  showHistoryEntry(entryId: string): boolean {
    return chatControllerHistory.showHistoryEntry.call(this.chatControllerHistoryContext, entryId);
  }

  /** Materialize every loaded page only for explicit whole-history consumers such as export. */
  getLoadedMessages(): unknown[] {
    return chatControllerHistory.getLoadedMessages.call(this.chatControllerHistoryContext);
  }

  /** Repoint the current transcript to the state before one persisted user message. */
  rewindToUserMessage(
    entryId: string,
    recordingEdit?: Parameters<typeof chatControllerHistory.rewindToUserMessage>[1],
  ): Promise<RewindEditorDraft> {
    return chatControllerHistory.rewindToUserMessage.call(
      this.chatControllerHistoryContext,
      entryId,
      recordingEdit,
    );
  }

  private ensureTranscriptSessionIdentity(): void {
    return chatControllerSession.ensureTranscriptSessionIdentity.call(
      this.chatControllerSessionContext,
    );
  }

  private syncMessageSessionSubscription(
    sessionKey: string,
    options?: { propagateFailure?: boolean; signal?: AbortSignal },
  ): Promise<boolean> {
    return chatControllerSession.syncMessageSessionSubscription.call(
      this.chatControllerSessionContext,
      sessionKey,
      options,
    );
  }

  private isConnectionInitializationCurrent(params: {
    client: GatewayClient;
    sessionKey: string;
    initializationSeq: number;
  }): boolean {
    return chatControllerSession.isConnectionInitializationCurrent.call(
      this.chatControllerSessionContext,
      params,
    );
  }

  private waitForInitialHistoryRetry(
    delayMs: number,
    params: { client: GatewayClient; sessionKey: string; initializationSeq: number },
  ): Promise<boolean> {
    return chatControllerSession.waitForInitialHistoryRetry.call(
      this.chatControllerSessionContext,
      delayMs,
      params,
    );
  }

  private loadInitialHistory(params: {
    client: GatewayClient;
    sessionKey: string;
    initializationSeq: number;
  }): Promise<void> {
    return chatControllerSession.loadInitialHistory.call(this.chatControllerSessionContext, params);
  }

  private hasExpectedInitialHistory(): boolean {
    return chatControllerSession.hasExpectedInitialHistory.call(this.chatControllerSessionContext);
  }

  private isExpectedInitialHistoryMessage(message: unknown): boolean {
    return chatControllerSession.isExpectedInitialHistoryMessage.call(
      this.chatControllerSessionContext,
      message,
    );
  }

  private findExpectedInitialHistoryIndex(messages: readonly unknown[]): number {
    return chatControllerSession.findExpectedInitialHistoryIndex.call(
      this.chatControllerSessionContext,
      messages,
    );
  }

  private admitExpectedInitialHistoryMessage(message: unknown): boolean {
    return chatControllerSession.admitExpectedInitialHistoryMessage.call(
      this.chatControllerSessionContext,
      message,
    );
  }

  private initializeConnectedSession(params: {
    client: GatewayClient;
    sessionKey: string;
    initializationSeq: number;
    resumedTransport: boolean;
  }): Promise<void> {
    return chatControllerSession.initializeConnectedSession.call(
      this.chatControllerSessionContext,
      params,
    );
  }

  private acceptRunId(runId: string | undefined | null, allowProvisionalBinding = true): boolean {
    if (!runId || !this.state.chatRunId || runId === this.state.chatRunId) return true;
    if (
      allowProvisionalBinding &&
      this.state.chatSending &&
      this.state.chatRunId.startsWith('justdo-')
    ) {
      this.state.chatRunId = runId;
      return true;
    }
    return false;
  }

  private clearLifecycleEndFallback(): void {
    if (!this.lifecycleEndFallbackTimer) return;
    clearTimeout(this.lifecycleEndFallbackTimer);
    this.lifecycleEndFallbackTimer = null;
  }

  private scheduleChatLifecycleEndFallback(): void {
    if (!this.state.chatSending || this.state.compactionInFlight) return;
    const endingRunId = this.state.chatRunId;
    this.clearLifecycleEndFallback();
    this.lifecycleEndFallbackTimer = setTimeout(() => {
      this.lifecycleEndFallbackTimer = null;
      if (
        !this.state.chatSending ||
        this.state.compactionInFlight ||
        this.state.chatRunId !== endingRunId
      ) {
        return;
      }
      debugLog('[ChatCtrl] ▶ lifecycle:end fallback', this._snap());
      const yieldedActivity = retainYieldedActivity(this.state.runActivity, endingRunId);
      reduceChatEvent(
        this.state.transcript,
        {
          runId: endingRunId,
          sessionKey: this.state.sessionKey,
          sessionId: this.state.currentSessionId,
          lifecycleGeneration: this.state.transcript.activeTurn?.lifecycleGeneration ?? null,
          frameSeq: null,
          state: 'final',
          ...(yieldedActivity ? { yielded: true as const } : {}),
          replace: false,
        },
        this.transcriptDependencies,
      );
      if (!yieldedActivity) this.finishCurrentTurnTiming('final', endingRunId);
      this.state.chatSending = false;
      this.state.chatRunId = null;
      this.clearRunActivity();
      this.state.runActivity = yieldedActivity;
      this.terminalLifecycleSeen = false;
      this.flushPendingHistoryReload();
      this.notify();
    }, 1500);
    this.notifyStream();
  }

  private handleCompactionPhase(
    phase: string,
    sessionKey = this.state.sessionKey,
    data: Record<string, unknown> = {},
  ): void {
    return chatControllerCompaction.handleCompactionPhase.call(
      this.chatControllerCompactionContext,
      phase,
      sessionKey,
      data,
    );
  }

  private observeCompactionHistoryMessage(message: unknown): boolean {
    return chatControllerCompaction.observeCompactionHistoryMessage.call(
      this.chatControllerCompactionContext,
      message,
    );
  }

  private clearPostFinalHistoryReload(): void {
    return chatControllerRecovery.clearPostFinalHistoryReload.call(
      this.chatControllerRecoveryContext,
    );
  }

  private clearDeferredHistoryReload(): void {
    return chatControllerRecovery.clearDeferredHistoryReload.call(
      this.chatControllerRecoveryContext,
    );
  }

  private clearActiveToolHistoryCatchUp(): void {
    return chatControllerRecovery.clearActiveToolHistoryCatchUp.call(
      this.chatControllerRecoveryContext,
    );
  }

  private resetActiveToolHistoryCatchUpForRun(sessionKey: string): void {
    return chatControllerRecovery.resetActiveToolHistoryCatchUpForRun.call(
      this.chatControllerRecoveryContext,
      sessionKey,
    );
  }

  private observeSessionMessageSeq(
    sessionKey: string,
    sessionId: string | null,
    incomingSeq: number | null,
    loadedSeq: number | null,
  ): boolean {
    return chatControllerRecovery.observeSessionMessageSeq.call(
      this.chatControllerRecoveryContext,
      sessionKey,
      sessionId,
      incomingSeq,
      loadedSeq,
    );
  }

  private recordLoadedSessionMessageSeq(
    sessionKey: string,
    sessionId: string | null,
    loadedSeq: number | null,
    resolvePendingCatchUp: boolean,
  ): void {
    return chatControllerRecovery.recordLoadedSessionMessageSeq.call(
      this.chatControllerRecoveryContext,
      sessionKey,
      sessionId,
      loadedSeq,
      resolvePendingCatchUp,
    );
  }

  private claimActiveToolHistoryCatchUp(sessionKey: string, sessionId: string | null): boolean {
    return chatControllerRecovery.claimActiveToolHistoryCatchUp.call(
      this.chatControllerRecoveryContext,
      sessionKey,
      sessionId,
    );
  }

  private hasPendingActiveToolHistoryCatchUp(
    sessionKey: string,
    sessionId: string | null,
  ): boolean {
    return chatControllerRecovery.hasPendingActiveToolHistoryCatchUp.call(
      this.chatControllerRecoveryContext,
      sessionKey,
      sessionId,
    );
  }

  private scheduleActiveToolHistoryCatchUp(sessionKey: string, runId: string): void {
    return chatControllerRecovery.scheduleActiveToolHistoryCatchUp.call(
      this.chatControllerRecoveryContext,
      sessionKey,
      runId,
    );
  }

  private scheduleDeferredHistoryReload(sessionKey: string, reason: string): void {
    return chatControllerRecovery.scheduleDeferredHistoryReload.call(
      this.chatControllerRecoveryContext,
      sessionKey,
      reason,
    );
  }

  private postFinalHistoryHasCaughtUp(recovery: PostFinalHistoryRecovery): boolean {
    return chatControllerRecovery.postFinalHistoryHasCaughtUp.call(
      this.chatControllerRecoveryContext,
      recovery,
    );
  }

  private scheduleNextPostFinalHistoryReload(recovery: PostFinalHistoryRecovery): void {
    return chatControllerRecovery.scheduleNextPostFinalHistoryReload.call(
      this.chatControllerRecoveryContext,
      recovery,
    );
  }

  private schedulePostFinalHistoryReload(
    sessionKey: string,
    request: PostFinalHistoryRequest,
  ): void {
    return chatControllerRecovery.schedulePostFinalHistoryReload.call(
      this.chatControllerRecoveryContext,
      sessionKey,
      request,
    );
  }

  private resetAssistantSnapshotSource(): void {
    this.assistantSnapshotRunId = null;
    this.ignoredDeltaAfterAssistantSnapshotCount = 0;
  }

  private isGatewayMethodAdvertised(method: string): boolean {
    const methods = this.state.hello?.features?.methods;
    return Array.isArray(methods) && methods.includes(method);
  }

  private rememberProgressCard(sessionKey: string, card: ProgressCard | null): void {
    return chatControllerProgress.rememberProgressCard.call(
      this.chatControllerProgressContext,
      sessionKey,
      card,
    );
  }

  private async loadProgressCard(sessionKey: string, force = false): Promise<void> {
    await chatControllerProgress.loadProgressCard.call(
      this.chatControllerProgressContext,
      sessionKey,
      force,
    );
  }

  private handleProgressCardChanged(payload: unknown): void {
    return chatControllerProgress.handleProgressCardChanged.call(
      this.chatControllerProgressContext,
      payload,
    );
  }

  // ─── Connection ───────────────────────────────────────────────────────

  /**
   * Connect to the gateway and load chat history for the given session.
   * This replicates the webchat's connectGateway + loadChatHistory flow.
   */
  connect(
    url: string,
    token: string,
    sessionKey: string,
    options: SessionSelectionOptions = {},
  ): Promise<void> {
    this.mcpApps.invalidate();
    return chatControllerSession.connect.call(
      this.chatControllerSessionContext,
      url,
      token,
      sessionKey,
      options,
    );
  }

  /** Switch to a different session */
  switchSession(sessionKey: string, options: SwitchSessionOptions = {}): Promise<void> {
    this.mcpApps.invalidate(true);
    return chatControllerSession.switchSession.call(
      this.chatControllerSessionContext,
      sessionKey,
      options,
    );
  }

  /** Disconnect and clean up */
  disconnect(): void {
    this.mcpApps.invalidate();
    return chatControllerSession.disconnect.call(this.chatControllerSessionContext);
  }

  // ─── Gateway Callbacks ────────────────────────────────────────────────

  private handleHello(hello: GatewayHelloOk): void {
    return chatControllerSession.handleHello.call(this.chatControllerSessionContext, hello);
  }

  private handleClose(info?: GatewayCloseInfo): void {
    this.mcpApps.invalidateTransport(info);
    return chatControllerSession.handleClose.call(this.chatControllerSessionContext);
  }

  private reconcileSuspendedRun(): Promise<void> {
    return chatControllerRecovery.reconcileSuspendedRun.call(this.chatControllerRecoveryContext);
  }

  private applyBackgroundChatEvent(
    payload: NormalizedChatEvent,
    suppressedErrorMessage?: string,
  ): void {
    const cachedEntry = this.findLiveSessionState(payload.sessionKey);
    if (!cachedEntry) {
      if (payload.state !== 'delta') {
        this.finishTurnTimingForSession(payload.sessionKey, payload.state, payload.runId);
      }
      return;
    }

    const [sessionKey, cached] = cachedEntry;
    if (this.conflictsWithInactiveChatRun(payload.runId, cached)) return;
    const retractsText = isChatTextRetraction(payload);
    if (
      payload.state === 'delta' &&
      !retractsText &&
      cached.assistantSnapshotRunId &&
      (!payload.runId || payload.runId === cached.assistantSnapshotRunId)
    ) {
      cached.ignoredDeltaAfterAssistantSnapshotCount += 1;
      return;
    }
    const turn = cached.transcript.activeTurn;
    const messages = this.chatMessagesBySession.get(sessionKey)?.recentMessages ?? [];
    const liveThinkingText = collectActiveThinkingText(turn);
    const startedAt = turn?.startedAt ?? null;
    const persistedFinal = findPersistedChatFinal(payload, messages, turn);
    const retainedContentItemId = retractsText ? readCommittedLiveReplyId(turn, payload.runId, messages) : undefined;
    if (persistedFinal) payload = { ...payload, message: persistedFinal };
    const reduceResult = reduceChatEvent(cached.transcript, payload, this.transcriptDependencies, retainedContentItemId);
    if (reduceResult !== 'applied') return;
    if (payload.state === 'delta') return;
    const failedErrorMessage =
      suppressedErrorMessage ??
      (payload.state === 'error' ? (payload.errorMessage ?? 'Unknown error') : null);
    if (failedErrorMessage) {
      this.persistRunFailure(sessionKey, payload.sessionId, payload.runId, failedErrorMessage);
    }

    const yieldedActivity = payload.state === 'final'
      ? retainYieldedActivity(
        cached.runActivity, payload.runId, payload.yielded,
        payload.yielded
          ? readRunContinuation(
            cached.transcript.activeTurn, payload.runId, cached.runActivity, payload.yielded,
          )
          : undefined,
      )
      : null;
    if (!yieldedActivity) this.finishTurnTimingForSession(sessionKey, payload.state, payload.runId);
    let terminalMessage =
      payload.state === 'final'
        ? stripAssistantSilentReplySuffix(payload.message)
        : payload.message;
    if (payload.state === 'aborted') {
      terminalMessage = resolveInterruptedTurnMessage(
        cached.transcript.activeTurn,
        terminalMessage,
        payload.runId,
        this.chatMessagesBySession.get(sessionKey)?.recentMessages,
      );
    }
    const ownedReply = payload.state === 'final' && readOwnedLiveReply(cached.transcript.activeTurn, payload.runId);
    if (terminalMessage && !shouldHideMessage(terminalMessage) && !persistedFinal && !ownedReply) {
      const runScopedMessage =
        payload.runId && typeof terminalMessage === 'object' && !Array.isArray(terminalMessage)
          ? { ...(terminalMessage as Record<string, unknown>), runId: payload.runId }
          : terminalMessage;
      const projectedMessage = markOptimisticHistoryTail(
        liveThinkingText && payload.state !== 'aborted'
          ? withThinkingContent(runScopedMessage, liveThinkingText)
          : runScopedMessage,
      );
      const history = this.chatMessagesBySession.get(sessionKey) ?? new ChunkedMessageHistory();
      history.replaceRecent(
        appendTerminalMessage(history.recentMessages, projectedMessage, startedAt),
      );
      this.chatMessagesBySession.set(sessionKey, history);
      cached.transcript.persistedMessages = history.recentMessages;
    }
    cached.chatSending = false;
    cached.compactionInFlight = false;
    cached.chatRunId = null;
    cached.runActivity = yieldedActivity;
    cached.terminalLifecycleSeen = false;
    cached.assistantSnapshotRunId = null;
    cached.ignoredDeltaAfterAssistantSnapshotCount = 0;
    if (payload.state === 'error') {
      cached.lastError = payload.errorMessage ?? 'Unknown error';
    }
  }

  private applyBackgroundAgentEvent(event: NormalizedAgentEvent): void {
    const cachedEntry = this.findLiveSessionState(event.sessionKey, event.sessionId);
    if (!cachedEntry) return;
    const [sessionKey, cached] = cachedEntry;
    const previousTurn = cached.transcript.activeTurn;
    const previousRunId = previousTurn?.runId;
    const liveStart = event.stream === 'lifecycle' && event.data.phase === 'start';
    if (liveStart) {
      this.releaseInactiveChatRunForSuccessor(event, cached);
    }
    if (this.conflictsWithInactiveChatRun(event.runId, cached)) return;
    if (liveStart && this.retireYieldedDisplayForSuccessor(cached.transcript, cached.runActivity, event)) {
      cached.chatSending = false;
      cached.chatRunId = null;
      cached.runActivity = createRunActivity(event.runId, event.timestamp);
      cached.assistantSnapshotRunId = null;
      cached.ignoredDeltaAfterAssistantSnapshotCount = 0;
    }
    const backgroundAssistantText = assistantEventText(event.data);
    if (
      event.stream === 'assistant' &&
      backgroundAssistantText !== null &&
      isHiddenOrPendingControlReplyText(backgroundAssistantText)
    ) {
      return;
    }
    const previousHighWater = Math.max(
      cached.transcript.activeTurn?.lastAgentSeq ?? -1,
      cached.transcript.activeTurn?.lastSnapshotAgentSeq ?? -1,
    );
    const reduceResult = reduceAgentEvent(cached.transcript, event, this.transcriptDependencies, {
      allowSequenceBackfill:
        event.deliveryEvent === 'session.tool' || hasStableProgressOwner(event),
    });
    if (reduceResult === 'needs-text-snapshot') {
      const transcript = cached.transcript;
      const client = this.state.client;
      cached.chatSending = true;
      cached.chatRunId = event.runId;
      void recoverAssistantText({
        transcript,
        client,
        dependencies: this.transcriptDependencies,
        isCurrent: () =>
          this.state.client === client &&
          this.findLiveSessionState(sessionKey, event.sessionId)?.[1] === cached &&
          cached.transcript === transcript,
        notify: () => {
          if (transcript.activeTurn?.assistantTextSourceSelected) {
            cached.assistantSnapshotRunId = event.runId;
            cached.ignoredDeltaAfterAssistantSnapshotCount = 0;
          }
        },
      });
      return;
    }
    if (reduceResult !== 'applied') return;
    if (liveStart) this.recordChatRunStart(event, cached, previousTurn, previousRunId);

    const turn = cached.transcript.activeTurn;
    const tools = turn?.toolById;
    const phase = event.data.phase;
    if (event.agentSeq <= previousHighWater && event.stream === 'tool' &&
        (phase === 'start' || phase === 'result')) {
      cached.runActivity = refineRunContinuation(cached.runActivity, turn);
    }
    let progress = readRunProgress(event.stream, event.data);
    if (event.stream === 'thinking' || (event.stream === 'assistant' && backgroundAssistantText)) {
      progress = {
        stage: event.stream === 'thinking' ? 'thinking' : 'responding',
        modelActivity: true,
      };
    } else if (event.stream === 'tool' && phase !== 'input_delta') {
      progress = readRunningToolActivity(tools);
    } else if (event.stream === 'item' && readToolProgressText(event.data) !== null) {
      const tool =
        typeof event.data.toolCallId === 'string' ? tools?.get(event.data.toolCallId) : undefined;
      if (tool?.status === 'running') progress = readRunningToolActivity(tools, tool.toolCallId);
    } else if (event.stream === 'command_output') {
      progress = readCommandOutputActivity(tools, event.data);
    } else if (
      event.stream === 'compaction' &&
      ['start', 'update', 'end', 'error', 'failed'].includes(String(phase))
    ) {
      progress = {
        stage: phase === 'start' || phase === 'update' ? 'compacting' : 'waiting-model',
      };
    }
    if (progress && event.agentSeq > previousHighWater) {
      const { stage, ...options } = progress;
      const continuation = stage === 'waiting-continuation'
        ? readRunContinuation(
          cached.transcript.activeTurn, event.runId, cached.runActivity, options.yielded,
        )
        : undefined;
      cached.chatSending = true;
      cached.chatRunId = event.runId;
      cached.runActivity = advanceRunActivity(
        cached.runActivity?.runId === event.runId
          ? cached.runActivity
          : createRunActivity(event.runId, event.timestamp),
        stage,
        { ...options, at: options.at ?? event.timestamp, continuation },
        [...(tools?.values() ?? [])].some(tool => tool.status === 'running'),
      );
    }
    if (event.stream === 'compaction') {
      const phase = typeof event.data.phase === 'string' ? event.data.phase : '';
      this.handleCompactionPhase(phase, sessionKey, event.data);
      return;
    }

    const terminalGuardObservation =
      event.stream === 'assistant' ? readTerminalGuardObservation(event.data) : null;
    if (terminalGuardObservation?.action === 'rollback') {
      cached.assistantSnapshotRunId = null;
      cached.ignoredDeltaAfterAssistantSnapshotCount = 0;
      return;
    }
    if (terminalGuardObservation?.action === 'commit') return;

    if (
      event.stream === 'thinking' ||
      event.stream === 'assistant' ||
      event.stream === 'tool' ||
      (event.stream === 'lifecycle' && event.data.phase === 'start')
    ) {
      cached.chatSending = true;
      cached.chatRunId = event.runId;
    }
    if (
      event.stream === 'assistant' &&
      hasSelectedAssistantTextSource(
        cached.transcript.activeTurn,
        event.data,
        backgroundAssistantText,
      )
    ) {
      cached.assistantSnapshotRunId = event.runId;
      cached.ignoredDeltaAfterAssistantSnapshotCount = 0;
    }
    if (event.stream !== 'lifecycle') return;

    if (phase === 'start') {
      cached.terminalLifecycleSeen = false;
      if (cached.runActivity?.runId !== event.runId) {
        cached.runActivity = createRunActivity(event.runId, event.timestamp);
      }
    }
    if (phase === 'end' && event.data.aborted === true) {
      this.applyBackgroundChatEvent({
        runId: event.runId,
        sessionKey,
        sessionId: event.sessionId,
        lifecycleGeneration: event.lifecycleGeneration,
        frameSeq: event.frameSeq,
        state: 'aborted',
        replace: false,
      });
      return;
    }
    if (phase === 'end') cached.terminalLifecycleSeen = true;
    if (phase === 'error') {
      const errorMessage =
        readErrorDisplayMessage(readNonBlankString(event.data.error), event.data.errorObservation) ?? 'Unknown error';
      if (isInternalManagedSubagentHandoffError(errorMessage)) {
        this.applyBackgroundChatEvent(
          {
            runId: event.runId,
            sessionKey,
            sessionId: event.sessionId,
            lifecycleGeneration: event.lifecycleGeneration,
            frameSeq: event.frameSeq,
            state: 'final',
            replace: false,
          },
          errorMessage,
        );
        return;
      }
      this.applyBackgroundChatEvent({
        runId: event.runId,
        sessionKey,
        sessionId: event.sessionId,
        lifecycleGeneration: event.lifecycleGeneration,
        frameSeq: event.frameSeq,
        state: 'error',
        replace: false,
        errorMessage,
      });
    }
  }

  /**
   * Gateway reports an internal Agent-stream sequence gap as an unsequenced
   * `stream:error` frame. It is transport recovery evidence, not a transcript
   * item, so only the exact selected-session/run owner may retire the socket.
   */
  private recoverFromInternalAgentSequenceGap(payloadValue: unknown): boolean {
    return chatControllerRecovery.recoverFromInternalAgentSequenceGap.call(
      this.chatControllerRecoveryContext,
      payloadValue,
    );
  }

  private handleEvent(event: GatewayEventFrame): void {
    const previousDisplayRunId = this.state.transcript.activeTurn?.runId;
    traceTimelineController(event, this.state.transcript, 'before', this.state.chatRunId);
    try {
      this.handleTimelineEvent(event);
      this.acpRunProgress.onGatewayEvent(event, previousDisplayRunId);
    } finally {
      traceTimelineController(event, this.state.transcript, 'after', this.state.chatRunId);
    }
  }

  private handleTimelineEvent(event: GatewayEventFrame): void {
    return chatControllerRecovery.handleTimelineEvent.call(
      this.chatControllerRecoveryContext,
      event,
    );
  }

  private bufferPendingAnnounceEvent(event: NormalizedAgentEvent): void {
    let events = this.pendingAnnounceEvents.get(event.runId);
    if (!events) {
      if (this.pendingAnnounceEvents.size >= 8) {
        const oldestRunId = this.pendingAnnounceEvents.keys().next().value;
        if (typeof oldestRunId === 'string') this.pendingAnnounceEvents.delete(oldestRunId);
      }
      events = [];
      this.pendingAnnounceEvents.set(event.runId, events);
    }
    events.push(event);
    if (events.length > 100) events.splice(0, events.length - 100);
  }

  private flushPendingAnnounceEvents(runId: string): void {
    const events = this.pendingAnnounceEvents.get(runId);
    if (!events?.length) return;
    this.pendingAnnounceEvents.delete(runId);
    for (const event of [...events].sort((left, right) => left.agentSeq - right.agentSeq)) {
      this.applyNormalizedAgentEvent(event);
    }
  }

  private retireYieldedDisplayForSuccessor(
    transcript: ChatState['transcript'], activity: RunActivity | null,
    successor: Pick<NormalizedAgentEvent, 'runId' | 'sessionId' | 'sessionKey'>,
  ): boolean {
    const previous = transcript.activeTurn;
    if (
      previous?.status !== 'running' || !activity?.yielded || activity.runId !== previous.runId ||
      successor.runId === previous.runId || !successor.sessionId ||
      successor.sessionId !== previous.sessionId || successor.sessionId !== transcript.sessionId ||
      (successor.sessionKey && normalizeTranscriptSessionKey(successor.sessionKey) !== normalizeTranscriptSessionKey(transcript.sessionKey)) ||
      transcript.retiredDisplayRunIds.has(successor.runId) ||
      isTerminalRun(transcript, successor.runId)
    ) return false;
    // The old display owner yielded. The successor starts under its own native ID.
    return reduceChatEvent(transcript, {
      runId: previous.runId, sessionKey: transcript.sessionKey, sessionId: previous.sessionId,
      lifecycleGeneration: previous.lifecycleGeneration, frameSeq: null, state: 'final', yielded: true, replace: false,
    }, this.transcriptDependencies) === 'applied';
  }

  private releaseSelectedYieldedDisplay(successor: Pick<NormalizedAgentEvent, 'runId' | 'sessionId' | 'sessionKey'>): void {
    if (!this.retireYieldedDisplayForSuccessor(this.state.transcript, this.state.runActivity, successor)) return;
    this.state.chatSending = false;
    this.state.chatRunId = null;
    this.resetAssistantSnapshotSource();
    this.clearLifecycleEndFallback();
  }

  private applyNormalizedAgentEvent(
    event: NormalizedAgentEvent,
    options: { replaySnapshot?: boolean } = {},
  ): void {
    const previousTurn = this.state.transcript.activeTurn;
    const previousRunId = previousTurn?.runId;
    const liveStart = !options.replaySnapshot && event.stream === 'lifecycle' && event.data.phase === 'start';
    if (liveStart) {
      this.releaseInactiveChatRunForSuccessor(event);
      this.releaseSelectedYieldedDisplay(event);
    }
    if (this.conflictsWithInactiveChatRun(event.runId)) {
      this.scheduleDeferredHistoryReload(this.state.sessionKey, 'inactive-run-successor');
      return;
    }
    const previousHighWater =
      previousTurn?.runId === event.runId
        ? Math.max(previousTurn.lastAgentSeq, previousTurn.lastSnapshotAgentSeq ?? -1)
        : -1;
    const phase = event.data.phase;
    const parentId = event.stream === 'tool' && (phase === 'start' || phase === 'update' || phase === 'result')
      ? event.data.parentToolCallId
      : undefined;
    const relatedToolId = typeof parentId === 'string' ? String(event.data.toolCallId ?? '') : '';
    const previousTool = relatedToolId ? previousTurn?.toolById.get(relatedToolId) : undefined;
    const previousParentId = previousTool?.presentation?.parentToolCallId;
    const previouslyRecovered = previousTool?.runId === event.runId &&
      previousTool.firstSeq <= (previousTurn?.lastSnapshotAgentSeq ?? -1);
    const reduceResult = reduceAgentEvent(
      this.state.transcript,
      event,
      this.transcriptDependencies,
      {
        allowSequenceBackfill:
          options.replaySnapshot === true ||
          event.deliveryEvent === 'session.tool' ||
          hasStableProgressOwner(event),
        replaySnapshot: options.replaySnapshot === true,
      },
    );
    if (reduceResult === 'needs-text-snapshot') {
      const transcript = this.state.transcript;
      const client = this.state.client;
      this.state.chatSending = true;
      this.state.chatRunId = event.runId;
      void recoverAssistantText({
        transcript,
        client,
        dependencies: this.transcriptDependencies,
        isCurrent: () => this.state.client === client && this.state.transcript === transcript,
        notify: () => {
          if (transcript.activeTurn?.assistantTextSourceSelected) {
            this.assistantSnapshotRunId = event.runId;
            this.ignoredDeltaAfterAssistantSnapshotCount = 0;
          }
          this.notifyStream('terminal');
        },
      });
      this.notifyStream();
      return;
    }
    const turn = this.state.transcript.activeTurn;
    if (
      (reduceResult === 'applied' || reduceResult === 'presentation-repaired') &&
      typeof parentId === 'string' &&
      parentId !== previousParentId &&
      turn?.runId === event.runId &&
      !turn.toolById.has(parentId) &&
      turn.toolById.get(relatedToolId)?.presentation?.parentToolCallId === parentId
    ) {
      this.hydrateActiveToolItemsFromHistory(this.state.chatMessages);
      if (!previousParentId && (reduceResult === 'presentation-repaired' || previouslyRecovered) &&
          !options.replaySnapshot && turn.status === 'running' && !turn.toolById.has(parentId)) {
        // The initial live-prefix projection can omit this same-run call.
        // Reuse the authorized history read now that the child names its caller.
        void this.loadHistory(true);
      }
    }
    if (reduceResult === 'presentation-repaired') {
      this.notifyStream('terminal');
      return;
    }
    if (reduceResult === 'applied') {
      if (liveStart) this.recordChatRunStart(event, this.state, previousTurn, previousRunId);
      // Native routes live tool results through agent or session.tool by recipient.
      if (
        !options.replaySnapshot &&
        (event.deliveryEvent === 'agent' || event.deliveryEvent === 'session.tool') &&
        event.stream === 'tool' &&
        event.data.phase === 'result' &&
        this.state.connected &&
        this.state.initialHistoryReady &&
        event.sessionKey === this.state.sessionKey &&
        event.sessionId === this.state.currentSessionId &&
        this.state.client &&
        this.state.currentSessionId
      ) {
        const tool = this.state.transcript.activeTurn?.toolById.get(
          String(event.data.toolCallId ?? ''),
        );
        if (tool?.status === 'completed')
          markNativeBoardRealtime(tool, {
            client: this.state.client,
            generation: this.state.client.generation,
            sessionKey: this.state.sessionKey,
            sessionId: this.state.currentSessionId,
          });
      }
      // A bounded history snapshot can arrive after newer live activity. Its
      // missing owner still repairs the transcript, but must not rewind the
      // current run activity (for example responding -> thinking).
      if (event.agentSeq > previousHighWater) {
        this.handleAgentEvent(event);
      } else {
        const activity = this.state.runActivity;
        if (event.stream === 'tool' && (phase === 'start' || phase === 'result')) {
          this.state.runActivity = refineRunContinuation(activity, turn);
        }
        this.notifyStream('terminal');
      }
      return;
    }
    debugLog('[ChatCtrl] Agent event ignored by ordered reducer', {
      runId: event.runId.slice(0, 12),
      agentSeq: event.agentSeq,
      stream: event.stream,
      result: reduceResult,
    });
  }

  private contextUsageActivityId(): string | undefined {
    if (!this.state.chatSending) return undefined;
    const compaction = this.manualCompactionRequestIdsBySession.get(this.state.sessionKey);
    if (compaction) return `compaction:${compaction}`;
    return this.state.chatRunId ? `run:${this.state.chatRunId}` : undefined;
  }

  getContextUsageForDisplay(): ChatContextUsageSnapshot | null {
    const usage = this.state.contextUsage;
    if (!usage?.lastKnownActivityId || usage.lastKnownActivityId === this.contextUsageActivityId()) {
      return usage;
    }
    const { lastKnownActivityId: _activity, lastKnownTotalTokens: _total, ...current } = usage;
    return current;
  }

  private applySessionContextUsage(
    value: unknown,
    sessionKey: string,
    invalidatesPrevious = false,
  ): boolean {
    const next = readChatContextUsageSnapshot(value, sessionKey);
    const previous = this.state.contextUsage;
    if (!next) {
      if (!invalidatesPrevious || !previous) return false;
      this.state.contextUsage = null;
      return true;
    }
    const currentSessionId = this.state.currentSessionId ?? this.state.transcript.sessionId;
    if (
      normalizeTranscriptSessionKey(next.sessionKey) !==
        normalizeTranscriptSessionKey(this.state.sessionKey) ||
      (next.sessionId && currentSessionId && next.sessionId !== currentSessionId)
    )
      return false;
    const sameGeneration =
      previous !== null &&
      normalizeTranscriptSessionKey(previous.sessionKey) ===
        normalizeTranscriptSessionKey(next.sessionKey) &&
      (!previous.sessionId || !next.sessionId || previous.sessionId === next.sessionId);
    if (
      sameGeneration &&
      previous.updatedAt !== null &&
      next.updatedAt !== null &&
      next.updatedAt < previous.updatedAt
    ) {
      return false;
    }
    const samePhysicalModel = currentSessionId && next.sessionId === currentSessionId &&
      sameGeneration && previous.sessionId === currentSessionId &&
      previous.modelRef && previous.modelRef === next.modelRef;
    const activityId = this.contextUsageActivityId();
    const retainsLastKnownUsage = !invalidatesPrevious && activityId && samePhysicalModel &&
      next.totalTokens === null && next.estimatedPromptTokens === undefined &&
      !next.activeModelMismatch && !previous.activeModelMismatch;
    const sameActivityTotal = previous?.lastKnownActivityId === activityId
      ? previous?.lastKnownTotalTokens
      : undefined;
    const lastKnownTotalTokens = retainsLastKnownUsage
      ? (previous.totalTokens ?? previous.estimatedPromptTokens ?? sameActivityTotal)
      : undefined;
    let usage = next;
    if (lastKnownTotalTokens != null) {
      const promptBudgetBeforeReserve = next.promptBudgetBeforeReserve ?? (
        next.contextTokens === null || next.contextTokens === previous?.contextTokens
          ? previous?.promptBudgetBeforeReserve
          : undefined
      );
      usage = {
        ...next,
        contextTokens: next.contextTokens ?? previous?.contextTokens ?? null,
        ...(promptBudgetBeforeReserve ? { promptBudgetBeforeReserve } : {}),
        lastKnownTotalTokens,
        lastKnownActivityId: activityId,
      };
    } else if (next.totalTokens === null && samePhysicalModel && previous.totalTokens !== null && !invalidatesPrevious) {
      const row = asRecord(value);
      if (row && !Object.prototype.hasOwnProperty.call(row, 'totalTokens') && row.totalTokensFresh !== false) {
        // A partial budget or route update can change the limit without reporting a new total.
        usage = {
          ...next,
          totalTokens: previous.totalTokens,
          totalTokensFresh: previous.totalTokensFresh,
          contextTokens: next.contextTokens ?? previous.contextTokens,
        };
      }
    }
    if (contextUsageSnapshotsEqual(previous, usage)) return false;
    this.state.contextUsage = usage;
    return true;
  }

  private applyInFlightRunSnapshot(
    snapshot: InFlightRunSnapshot | undefined,
    sessionKey: string,
    sessionId: string | null,
    requestRunId: string | null,
    sessionInfo: ChatHistorySnapshot['sessionInfo'],
    requireExactOwner = false,
  ): void {
    const runId = snapshot?.runId?.trim();
    if (!snapshot || !runId || this.state.sessionKey !== sessionKey) return;

    const activeRunIds = sessionInfo?.activeRunIds;
    const previousRunId = this.state.chatRunId;
    const exactActiveSnapshot = sessionId !== null && sessionId === this.state.currentSessionId &&
      sessionId === this.state.transcript.sessionId && matchesActiveHistoryRun(sessionInfo, sessionKey, sessionId, runId);
    if (requireExactOwner && !exactActiveSnapshot) return;
    if (exactActiveSnapshot && previousRunId === requestRunId &&
        !(previousRunId && activeRunIds?.includes(previousRunId))) {
      const unconfirmedRunId = this.unconfirmedChatRunId(this.state);
      const previous = this.state.transcript.activeTurn;
      if (
        unconfirmedRunId && previousRunId &&
        (!previous || (previous.runId === previousRunId && previous.sessionId === sessionId)) &&
        previousRunId !== runId &&
        (unconfirmedRunId === previousRunId || unconfirmedRunId === runId) &&
        !isTerminalRun(this.state.transcript, runId) && !this.state.transcript.retiredDisplayRunIds.has(runId)
      ) {
        // Native selected a different foreground owner. The old submission is
        // still tracked and can be restored if native later starts it.
        this.releaseChatDisplay(previous, undefined, previousRunId !== unconfirmedRunId);
        this.pendingHistoryReload = true;
      }
      this.releaseInactiveChatRunForSuccessor({ runId, sessionKey, sessionId });
      this.releaseSelectedYieldedDisplay({ runId, sessionKey, sessionId });
    }
    const currentRunId = this.state.chatRunId;
    const terminalSnapshotRun = isTerminalRun(this.state.transcript, runId);
    const snapshotIsActive =
      sessionInfo?.hasActiveRun !== false &&
      (!Array.isArray(activeRunIds) || activeRunIds.includes(runId));
    const requestObservedRunRetirement = Boolean(requestRunId && !currentRunId && previousRunId === currentRunId);
    const canBindRequestedProvisionalRun = Boolean(
      currentRunId?.startsWith('justdo-') && currentRunId === requestRunId,
    );
    if (
      terminalSnapshotRun ||
      this.state.transcript.retiredDisplayRunIds.has(runId) ||
      this.conflictsWithInactiveChatRun(runId) ||
      !snapshotIsActive ||
      requestObservedRunRetirement ||
      (currentRunId && currentRunId !== runId && !canBindRequestedProvisionalRun)
    ) {
      debugLog('[ChatCtrl] stale in-flight run snapshot ignored', {
        sessionKey,
        snapshotRunId: runId,
        requestRunId,
        currentRunId,
        terminalSnapshotRun: terminalSnapshotRun ?? null,
        hasActiveRun: sessionInfo?.hasActiveRun,
      });
      return;
    }

    const activeTurn = this.state.transcript.activeTurn;
    if (activeTurn && activeTurn.runId !== runId) {
      const pausedOwner = this.state.runActivity;
      if (
        exactActiveSnapshot && previousRunId === requestRunId && !currentRunId &&
        activeTurn.status === 'final' && activeTurn.sessionId === sessionId &&
        pausedOwner?.yielded && pausedOwner.runId === activeTurn.runId && !activeRunIds?.includes(activeTurn.runId)
      ) {
        this.releaseChatDisplay(activeTurn, undefined, false);
        this.pendingHistoryReload = true;
      } else {
        if (!canBindRequestedProvisionalRun || activeTurn.items.length > 0) return;
        this.bindAcknowledgedRun(sessionKey, activeTurn.runId, runId);
      }
    }
    if (!this.state.transcript.activeTurn) {
      beginAssistantTurn(
        this.state.transcript,
        {
          runId,
          sessionId,
          startedAt:
            typeof snapshot.startedAt === 'number' && Number.isFinite(snapshot.startedAt)
              ? snapshot.startedAt
              : Date.now(),
        },
        this.transcriptDependencies,
      );
    }

    this.state.chatRunId = runId;
    this.state.chatSending = true;
    const snapshotTurn = this.state.transcript.activeTurn;
    const client = this.state.client;
    if (exactActiveSnapshot && client && snapshotTurn?.runId === runId && snapshotTurn.sessionId === sessionId) {
      this.acknowledgedChatTurns.set(snapshotTurn, { runId, sessionId, client, generation: client.generation });
      this.inactiveChatRuns.delete(this.state.transcript);
      if (this.state.runActivity?.runId === runId && this.state.runActivity.probeState === 'inactive') {
        this.state.runActivity = { ...this.state.runActivity, probeState: 'active', activeRunConfirmedAt: Date.now() };
      }
    }
    if (!this.state.runActivity || this.state.runActivity.runId !== runId) {
      this.beginRunActivity(
        runId,
        typeof snapshot.startedAt === 'number' && Number.isFinite(snapshot.startedAt)
          ? snapshot.startedAt
          : Date.now(),
      );
    }

    const replayEvents = Array.isArray(snapshot.events) ? [...snapshot.events] : [];
    let hasOwnedAssistantSnapshot = false;
    replayEvents.sort((left, right) => left.seq - right.seq);
    for (const replayEvent of replayEvents) {
      if (!replayEvent || replayEvent.runId !== runId) continue;
      // Recovery is a sparse state snapshot, not a contiguous event log.
      // Replay only timeline owners; non-display state must not interfere
      // with queued live Thinking/Content or the separate live sequence fence.
      if (
        replayEvent.stream !== 'thinking' &&
        replayEvent.stream !== 'assistant' &&
        replayEvent.stream !== 'tool' &&
        !readRunProgress(replayEvent.stream, replayEvent.data ?? {}) &&
        !(
          replayEvent.stream === 'item' &&
          (readPreambleText(replayEvent.data ?? {}) !== null ||
            readToolProgressText(replayEvent.data ?? {}) !== null)
        )
      ) {
        continue;
      }
      const normalized = normalizeAgentEvent({
        deliveryEvent: 'agent',
        payload: {
          ...replayEvent,
          sessionKey: replayEvent.sessionKey ?? sessionKey,
        },
      });
      if (normalized.event) {
        this.applyNormalizedAgentEvent(normalized.event, { replaySnapshot: true });
        if (
          normalized.event.stream === 'assistant' &&
          normalized.event.data.assistantTextSnapshot === true &&
          typeof normalized.event.data.itemId === 'string'
        )
          hasOwnedAssistantSnapshot = true;
      }
    }

    // Owned Agent snapshots already restore individual messages. The legacy
    // Chat buffer is run-cumulative and cannot identify which preview became
    // commentary. Only use it when no owned projection is available.
    const restoredTurn = this.state.transcript.activeTurn;
    const text = typeof snapshot.text === 'string' ? snapshot.text : '';
    if (
      restoredTurn &&
      !hasOwnedAssistantSnapshot &&
      !restoredTurn.items.some(
        item => item.type === 'content' && item.assistantTextScopeId !== undefined,
      ) &&
      restoredTurn.assistantSuppressionSeq === undefined &&
      (this.suspendedRunId === runId ||
        !restoredTurn.items.some(
          item =>
            item.type === 'content' &&
            item.preambleItemId === undefined &&
            item.text &&
            item.recoveredSnapshotText !== item.text,
        )) &&
      text.trim() &&
      !isHiddenOrPendingControlReplyText(text) &&
      restoreInFlightContent(this.state.transcript, text, this.transcriptDependencies)
    ) {
      this.updateRunActivity(runId, 'responding', { modelActivity: true });
    }
    this.notifyStream();
  }

  private pendingHistoryReload = false;
  private historyLoadsInFlight = new Set<string>();
  private historyReadAbortController: AbortController | null = null;
  private historyReloadRequested = new Set<string>();
  private immediateHistoryReloadRequested = new Set<string>();

  private resolveTranscriptImageUrl(mediaPath: string, sessionKey: string): Promise<string | null> {
    return chatControllerHistory.resolveTranscriptImageUrl.call(
      this.chatControllerHistoryContext,
      mediaPath,
      sessionKey,
    );
  }

  private resolveManagedHistoryImages(messages: unknown[], sessionKey: string): Promise<unknown[]> {
    return chatControllerHistory.resolveManagedHistoryImages.call(
      this.chatControllerHistoryContext,
      messages,
      sessionKey,
    );
  }

  private hydrateCurrentSessionImages(messages: unknown[], sessionKey: string): void {
    return chatControllerHistory.hydrateCurrentSessionImages.call(
      this.chatControllerHistoryContext,
      messages,
      sessionKey,
    );
  }

  private loadOlderHistoryPage(sessionKey: string, cursor: string): Promise<ChatHistoryPage> {
    return chatControllerHistory.loadOlderHistoryPage.call(
      this.chatControllerHistoryContext,
      sessionKey,
      cursor,
    );
  }

  private normalizeHistoryPage(messages: unknown[], sessionKey: string): Promise<unknown[]> {
    return chatControllerHistory.normalizeHistoryPage.call(
      this.chatControllerHistoryContext,
      messages,
      sessionKey,
    );
  }

  loadOlderHistory(): Promise<boolean> {
    return chatControllerHistory.loadOlderHistory.call(this.chatControllerHistoryContext);
  }

  // ─── History Loading ──────────────────────────────────────────────────

  loadHistory(
    queueIfBusy = false,
    options: {
      preferStartup?: boolean;
      reconcileSuspended?: boolean;
      backfillActiveSessionsYield?: boolean;
      expectedCompactionSuccessor?: { previousSessionId: string; sessionId: string };
    } = {},
  ): Promise<boolean> {
    return chatControllerHistory.loadHistory.call(
      this.chatControllerHistoryContext,
      queueIfBusy,
      options,
    );
  }

  // ─── Chat Event Handling ──────────────────────────────────────────────

  private handleChatEvent(payload: NormalizedChatEvent): void {
    return chatControllerRecovery.handleChatEvent.call(this.chatControllerRecoveryContext, payload);
  }

  private handleDelta(payload: NormalizedChatEvent): void {
    return chatControllerRecovery.handleDelta.call(this.chatControllerRecoveryContext, payload);
  }

  private handleFinal(payload: NormalizedChatEvent): void {
    return chatControllerRecovery.handleFinal.call(this.chatControllerRecoveryContext, payload);
  }

  private handleAborted(payload: NormalizedChatEvent): void {
    return chatControllerRecovery.handleAborted.call(this.chatControllerRecoveryContext, payload);
  }

  private handleError(payload: NormalizedChatEvent): void {
    return chatControllerRecovery.handleError.call(this.chatControllerRecoveryContext, payload);
  }

  private flushPendingHistoryReload(): void {
    if (this.pendingHistoryReload) {
      debugLog('[ChatCtrl] flushPendingHistoryReload → loadHistory:', this.state.sessionKey, {
        ...this._snap(),
      });
      this.pendingHistoryReload = false;
      this.loadHistory();
    }
  }

  // ─── Agent Tool Events ─────────────────────────────────────────────────

  /** Apply controller effects after the canonical transcript admitted an Agent event. */
  private handleAgentEvent(payload: NormalizedAgentEvent): void {
    return chatControllerRecovery.handleAgentEvent.call(
      this.chatControllerRecoveryContext,
      payload,
    );
  }

  // ─── Send Message ─────────────────────────────────────────────────────

  /** Send an isolated OpenClaw /btw turn without touching main chat state. */
  async sendSideQuestion(question: string, runId: string): Promise<string> {
    const client = this.state.client;
    if (!client || !this.state.connected) throw new Error('not connected');
    if (this.state.historyReadFailed || this.state.historyPreparationPending) {
      throw new Error(i18nService.t(this.state.historyPreparationPending || this.state.historyPreparationTimedOut
        ? 'storageHistoryPreparationPending' : 'storageHistoryFailed'));
    }
    const normalizedQuestion = question.trim().replace(/\s*[\r\n]+\s*/g, ' ');
    const proposedRunId = runId.trim();
    if (!normalizedQuestion) throw new Error('Side chat question is required');
    if (!proposedRunId) throw new Error('Side chat run id is required');

    const sessionKey = this.state.sessionKey;
    let trackedRunId = proposedRunId;
    let terminalAck = false;
    this.localSideChatRunIds.add(proposedRunId);
    this.pendingSideChats.set(proposedRunId, { question: normalizedQuestion, sessionKey });
    const transcript = createChatTranscriptState(sessionKey, this.state.currentSessionId);
    beginAssistantTurn(
      transcript,
      {
        runId: proposedRunId,
        sessionId: this.state.currentSessionId,
        startedAt: Date.now(),
      },
      this.transcriptDependencies,
    );
    this.sideChatTranscripts.set(proposedRunId, transcript);
    try {
      const ack = await client.request<{ runId?: string; status?: string }>('chat.send', {
        sessionKey,
        ...(this.state.currentSessionId ? { sessionId: this.state.currentSessionId } : {}),
        message: `/btw ${normalizedQuestion}`,
        deliver: false,
        justdoUserInitiated: true,
        idempotencyKey: proposedRunId,
      });
      const acceptedRunId = readNonBlankString(ack?.runId) ?? proposedRunId;
      if (acceptedRunId !== proposedRunId) {
        const pending = this.pendingSideChats.get(proposedRunId);
        const sideTranscript = this.sideChatTranscripts.get(proposedRunId);
        const hadAssistantSnapshot = this.sideChatAssistantSnapshotRunIds.has(proposedRunId);
        this.clearSideChatRun(proposedRunId);
        this.localSideChatRunIds.add(acceptedRunId);
        if (pending) this.pendingSideChats.set(acceptedRunId, pending);
        if (sideTranscript) {
          bindAssistantTurnRunId(sideTranscript, proposedRunId, acceptedRunId);
          this.sideChatTranscripts.set(acceptedRunId, sideTranscript);
        }
        if (hadAssistantSnapshot) this.sideChatAssistantSnapshotRunIds.add(acceptedRunId);
        trackedRunId = acceptedRunId;
      }
      if (ack?.status === 'error' || ack?.status === 'timeout') {
        terminalAck = true;
        this.clearSideChatRun(acceptedRunId);
        throw new Error(`Side chat ${ack.status}`);
      }
      return acceptedRunId;
    } catch (error) {
      this.pendingSideChats.delete(trackedRunId);
      this.sideChatTranscripts.delete(trackedRunId);
      this.sideChatAssistantSnapshotRunIds.delete(trackedRunId);
      if (!terminalAck) this.retainSideChatTombstone(trackedRunId);
      throw error;
    }
  }

  async queueMessage(
    message: string,
    attachments: CoworkAttachmentPayload[] = [],
    gatewayMessage = message,
    expectedSessionKey = this.state.sessionKey,
    permissionMode?: import('@shared/security/approvals').PermissionMode,
    expectedSessionId?: string,
    assertCurrent?: () => void,
    isDraftCurrent?: () => boolean,
    editableText?: string,
  ): Promise<void> {
    // Native custody owns ordering and persistence.
    if (expectedSessionId && this.state.currentSessionId !== expectedSessionId) {
      throw new Error(i18nService.t('coworkQueueUnavailable'));
    }
    try {
      await sendQueuedInput(this.state, gatewayMessage, attachments, expectedSessionKey, permissionMode, assertCurrent, isDraftCurrent, editableText);
    } finally {
      if (this.state.sessionKey === expectedSessionKey) void this.loadHistory(true);
    }
  }

  hasUnconfirmedQueuedInput(): boolean {
    return hasUnconfirmedQueuedInput(this.state);
  }

  matchInputForRecovery(
    message: string,
    attachments: CoworkAttachmentPayload[] | undefined,
    expectedSessionKey: string,
  ): Promise<boolean> | null {
    return matchInputForRecovery(this.state, message, attachments ?? [], expectedSessionKey);
  }

  getActiveNativeChatRunId(): string | null {
    const { connected, client, chatSending, chatRunId, currentSessionId, runActivity, transcript } = this.state;
    const turn = transcript.activeTurn;
    if (
      !connected || !client || this.suspendedRunId || !chatSending || !chatRunId ||
      !currentSessionId || transcript.sessionId !== currentSessionId || turn?.status !== 'running' ||
      turn.runId !== chatRunId || turn.sessionId !== currentSessionId || runActivity?.runId !== chatRunId ||
      runActivity.yielded || runActivity.probeState === 'inactive' || this.getInactiveChatRun(undefined, true)
    ) return null;
    const acknowledged = this.acknowledgedChatTurns.get(turn);
    return acknowledged?.runId === chatRunId && acknowledged.sessionId === currentSessionId &&
      acknowledged.client === client && acknowledged.generation === client.generation ? chatRunId : null;
  }

  shouldSubmitFollowup(expectedSessionKey: string): boolean {
    const { sessionKey, connected, client, currentSessionId, transcript, chatRunId, runActivity } = this.state;
    if (!connected || !client || !currentSessionId || this.suspendedRunId || sessionKey !== expectedSessionKey) return false;
    return hasNativePendingFollowup(this.state) || (
      transcript.sessionId === currentSessionId &&
      runActivity?.stage === 'waiting-continuation' &&
      (runActivity.runId === chatRunId || (chatRunId === null && runActivity.yielded === true))
    );
  }

  async steerQueuedInput(
    inputId: string,
    expectedSessionKey: string,
    expectedRunId: string | null,
    restore: boolean,
    assertCurrent: QueuedInputActionGuard,
    workspaceSessionId?: string,
  ): Promise<void> {
    const assertReady: QueuedInputActionGuard = (expectedPermissionMode, phase) => {
      if (this.state.sessionKey !== expectedSessionKey || (phase === 'prepare' && !this.state.initialHistoryReady)) {
        throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
      }
      assertCurrent(expectedPermissionMode, phase);
    };
    try {
      if (restore) {
        await restoreQueuedSteering(this.state, inputId, assertReady, workspaceSessionId);
      } else {
        const input = readLiveQueuedInput(this.state, inputId);
        const position = this.readQueuedInputPosition(inputId);
        if (!input || !position) throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
        if (!expectedRunId) return;
        await steerQueuedInput(
          this.state, input, position, assertReady,
          {
            runId: expectedRunId,
            isCurrent: () => this.getActiveNativeChatRunId() === expectedRunId,
            selectMode: () => {
              const activeRunId = this.getActiveNativeChatRunId();
              if (activeRunId !== null) return activeRunId === expectedRunId ? 'steer' : 'followup';
              return this.confirmQueuedSteerTarget(expectedSessionKey, expectedRunId);
            },
          },
          runId => retireNativeQueuedInput(this.state, runId),
          workspaceSessionId,
        );
      }
    } finally {
      if (this.state.sessionKey === expectedSessionKey) {
        this.notify();
        void this.loadHistory(true);
      }
    }
  }

  private async confirmQueuedSteerTarget(sessionKey: string, runId: string): Promise<'steer' | 'followup'> {
    const { client, currentSessionId } = this.state;
    if (!client || !currentSessionId) return 'followup';
    let session: Record<string, unknown> | undefined;
    try {
      const described = await client.request<{ session?: Record<string, unknown> }>(
        'sessions.describe', { key: sessionKey }, { timeoutMs: 1000 },
      );
      session = described?.session;
    } catch {
      return 'followup';
    }
    const matchesKey = typeof session?.key === 'string' &&
      normalizeTranscriptSessionKey(session.key) === normalizeTranscriptSessionKey(sessionKey);
    if ((typeof session?.key === 'string' && !matchesKey) ||
        (typeof session?.sessionId === 'string' && session.sessionId !== currentSessionId)) {
      throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
    }
    const activeRunId = this.getActiveNativeChatRunId();
    const activeRunIds = session?.activeRunIds;
    if ((activeRunId === null || activeRunId === runId) &&
        matchesKey && session?.sessionId === currentSessionId &&
        session.hasActiveRun === true && Array.isArray(activeRunIds) &&
        activeRunIds.length === 1 && activeRunIds[0] === runId) return 'steer';
    return 'followup';
  }

  private readQueuedInputPosition(inputId: string) {
    const ids = queuedInputSnapshot(this.state, this.getLoadedMessages() as GatewayMessage[]).items
      .filter(row => !row.steeringStatus).map(row => row.id);
    const index = ids.indexOf(inputId);
    return index < 0 ? null : { index, previous: ids.slice(0, index).reverse(), next: ids.slice(index + 1) };
  }

  getQueuedInputEditText(inputId: string): string | undefined {
    return readQueuedInputEditor(this.state, inputId)?.draft;
  }

  updateQueuedInputEditText(inputId: string, text: string): void {
    const editor = readQueuedInputEditor(this.state, inputId);
    if (editor) editor.draft = text;
  }

  closeQueuedInputEdit(inputId: string, expectedSessionKey: string): boolean {
    if (this.state.sessionKey !== expectedSessionKey || !closeQueuedInputEditLocally(this.state, inputId)) return false;
    this.notify();
    return true;
  }

  async editQueuedInput(
    inputId: string,
    expectedSessionKey: string,
    action: QueuedInputEditAction,
    assertCurrent: (expectedPermissionMode: string | undefined) => void,
    workspaceSessionId?: string,
    executionRuntimeId?: string,
  ): Promise<void> {
    if (action.kind === 'cancel' && this.closeQueuedInputEdit(inputId, expectedSessionKey)) return;
    let refresh = false;
    const assertReady = (expectedPermissionMode: string | undefined) => {
      if (!this.state.initialHistoryReady || this.state.sessionKey !== expectedSessionKey) {
        throw new Error(i18nService.t('coworkQueueEditUnavailable'));
      }
      assertCurrent(expectedPermissionMode);
    };
    try {
      if (action.kind === 'begin') {
        const input = readLiveQueuedInput(this.state, inputId);
        const position = this.readQueuedInputPosition(inputId);
        if (!input || !position) throw new Error(i18nService.t('coworkQueueEditUnavailable'));
        beginQueuedInputEdit(this.state, input, position, assertReady);
      } else {
        await finishQueuedInputEdit(
          this.state, inputId, action, assertReady, readLiveQueuedInput(this.state, inputId),
          () => { refresh = true; },
          runId => retireNativeQueuedInput(this.state, runId),
          workspaceSessionId,
          executionRuntimeId,
        );
      }
    } finally {
      if (this.state.sessionKey === expectedSessionKey) {
        this.notify();
        if (refresh) void this.loadHistory(true);
      }
    }
  }

  async withdrawQueuedInput(inputId: string): Promise<void> {
    if (dismissQueuedSteeringRecovery(this.state, inputId)) {
      this.notify();
      return;
    }
    const sessionKey = this.state.sessionKey;
    const runId = nativeQueuedInputRunId(this.state, inputId);
    const client = this.state.client;
    if (!runId || !client || !this.state.connected)
      throw new Error(i18nService.t('coworkQueueUnavailable'));
    try {
      // Native withdrawal is atomic: if consumption already started, it fails
      // instead of cancelling the active execution.
      await client.request('chat.abort', { sessionKey, runId, discardPendingInput: true });
    } finally {
      if (this.state.sessionKey === sessionKey) void this.loadHistory(true);
    }
  }

  beginInitialDispatch(sessionKey: string, runId: string): void {
    if (
      !runId ||
      !this.state.connected ||
      this.state.localPlaceholder ||
      !this.state.client ||
      this.state.sessionKey !== sessionKey ||
      (this.state.chatRunId !== null && this.state.chatRunId !== runId)
    ) {
      throw Object.assign(new Error(i18nService.t('coworkInitialDispatchUnavailable')), {
        requestSent: false,
      });
    }
    // Record the exact Main send key only at transport invocation. An unknown
    // response can then recover this owner without inventing a native run ID.
    if (this.state.pendingUserMessage && !this.state.pendingUserMessage.__openclaw?.idempotencyKey) {
      this.state.pendingUserMessage = {
        ...this.state.pendingUserMessage,
        __openclaw: { idempotencyKey: `${runId}:user` },
      };
    }
    this.state.chatRunId = runId;
    if (this.state.runActivity) this.state.runActivity = { ...this.state.runActivity, runId };
  }

  isInitialDispatchReady(sessionKey: string): boolean {
    // Main has already prepared this native session. History/export hydration
    // is independent of send admission, but the live notification edge is not.
    return Boolean(
      this.state.connected &&
      !this.state.localPlaceholder &&
      this.state.client &&
      this.state.sessionKey === sessionKey &&
      this.subscribedMessageSessionKey === sessionKey &&
      !this.suspendedRunId,
    );
  }

  async sendMessage(
    message: string,
    attachments: CoworkAttachmentPayload[] = [],
    gatewayMessage = message,
    options: {
      propagateRequestFailure?: boolean;
      expectedSessionKey?: string;
      executionRuntimeId?: string;
      interpretSlashCommands?: boolean;
      isCancelled?: () => boolean;
      onRequestUnknown?: (runId: string) => void | Promise<void>;
      clientTurnId?: string;
      onRunBound?: (runId: string) => void | Promise<void>;
      /** Synchronous owning-sender evidence, immediately before native submission. */
      onRequestIssued?: (nativeSessionId: string | null) => void;
      onLocalCommandSettled?: () => void;
      onOptimisticMessage?: (message: object) => void;
      allowInactivePredecessor?: boolean;
    } = {},
  ): Promise<void> {
    const client = this.state.client;
    if (!client || !this.state.connected) throw new Error('not connected');
    if (this.state.historyReadFailed || this.state.historyPreparationPending) {
      throw new Error(i18nService.t(this.state.historyPreparationPending || this.state.historyPreparationTimedOut
        ? 'storageHistoryPreparationPending' : 'storageHistoryFailed'));
    }
    if (
      this.state.localPlaceholder ||
      options.isCancelled?.() ||
      (options.expectedSessionKey && options.expectedSessionKey !== this.state.sessionKey)
    ) {
      throw new Error('The message submission context changed');
    }
    if (this.hasPendingManualCompaction(this.state.sessionKey)) {
      throw new Error(i18nService.t('coworkCompactionInProgress'));
    }
    const inactive = options.allowInactivePredecessor ? this.getInactiveChatRun() : null;
    if (this.state.chatSending && !inactive) throw new Error('A message is already being sent');

    const browserPrompt = parseBrowserAnnotationPrompt(gatewayMessage);
    const commandMessage = browserPrompt?.userText ?? gatewayMessage;
    const { command: slashCommand, suppressCommandInterpretation } = resolveSlashInput(commandMessage, options);
    const goalCommand = slashCommand?.name === 'goal';
    const goalStartObjective = goalCommand ? parseGoalStartObjective(commandMessage) : null;
    const gatewayOutboundMessage = goalStartObjective ?? gatewayMessage;
    const displayMessage = goalStartObjective ?? message;
    if (slashCommand?.execution === SlashCommandExecution.Local) {
      const handler = this.localSlashCommandHandlers.get(slashCommand.name);
      if (!handler) {
        throw new Error(`No local handler registered for /${slashCommand.name}`);
      }
      await handler(slashCommand.argumentsText, options.onLocalCommandSettled);
      return;
    }

    const sessionKey = this.state.sessionKey;
    this.ensureTranscriptSessionIdentity();

    try {
      for (const hook of slashCommand?.beforeSend ?? []) {
        const handler = this.slashCommandBeforeSendHandlers.get(hook);
        if (!handler) throw new Error(`No slash command hook registered for ${hook}`);
        await handler(sessionKey);
        if (this.state.sessionKey !== sessionKey || options.isCancelled?.()) {
          throw new Error('The message submission context changed');
        }
      }
    } catch (error) {
      if (this.state.sessionKey !== sessionKey) throw error;
      const sessionError = error instanceof Error ? error : new Error(String(error));
      this.state.lastError = sessionError.message;
      this.notify();
      throw sessionError;
    }

    const goalStartSessionId =
      goalStartObjective === null ? null : this.state.currentSessionId?.trim();
    if (goalStartObjective !== null && !goalStartSessionId) {
      throw new Error('Gateway session identity is unavailable for Goal start');
    }

    const proposedRunId =
      options.clientTurnId?.trim() ||
      `justdo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const goalStartSignature =
      goalStartObjective === null
        ? null
        : JSON.stringify([
            sessionKey,
            goalStartSessionId,
            goalStartObjective,
            attachments.map(attachment => [
              attachment.name,
              attachment.mimeType,
              attachment.base64Data,
            ]),
          ]);
    let goalStartOperation = goalStartSignature
      ? (this.retainedGoalStartOperations.get(goalStartSignature) ?? null)
      : null;
    if (goalStartSignature && !goalStartOperation) {
      const encodedIssuedAtMs = /^justdo-(\d{10,16})-/.exec(proposedRunId)?.[1];
      goalStartOperation = {
        signature: goalStartSignature,
        operationId: proposedRunId,
        issuedAtMs: encodedIssuedAtMs ? Number(encodedIssuedAtMs) : Date.now(),
      };
      this.retainedGoalStartOperations.set(goalStartSignature, goalStartOperation);
    }
    const runId = goalStartOperation?.operationId ?? proposedRunId;
    const gatewayAttachments = attachments
      .filter(attachment => attachment.base64Data)
      .map(toGatewayAttachment);
    const nativeSend = {
      sessionKey,
      ...(goalStartSessionId || this.state.currentSessionId
        ? { sessionId: goalStartSessionId || this.state.currentSessionId }
        : {}),
      message: gatewayOutboundMessage,
      ...(suppressCommandInterpretation ? { suppressCommandInterpretation: true } : {}),
      ...(goalStartOperation
        ? {
            intent: {
              kind: 'session-goal-start',
              version: 1,
              issuedAtMs: goalStartOperation.issuedAtMs,
            },
          }
        : {}),
      deliver: false,
      justdoUserInitiated: true,
      idempotencyKey: runId,
      ...(gatewayAttachments.length > 0 ? { attachments: gatewayAttachments } : {}),
    };
    const generation = client.generation;
    const nativeSessionId = this.state.currentSessionId;
    // Prepare optional canvas context before optimistic insertion or native dispatch.
    const preparedSend =
      (slashCommand && goalStartObjective === null) ||
      !this.mcpApps.hasCanvasPreparations
        ? { method: 'chat.send', params: nativeSend }
        : await this.mcpApps.prepareChatSend(nativeSend);
    if (
      this.state.client !== client ||
      !this.state.connected ||
      client.generation !== generation ||
      this.state.sessionKey !== sessionKey ||
      this.state.currentSessionId !== nativeSessionId ||
      (this.state.chatSending && (!inactive || this.getInactiveChatRun() !== inactive)) ||
      options.isCancelled?.()
    )
      throw new Error('The message submission context changed');
    if (inactive) this.releaseChatDisplay(inactive);
    debugLog('[ChatCtrl] sendMessage:', displayMessage.slice(0, 60), {
      sessionKey,
      runId,
    });
    this.clearPostFinalHistoryReload();
    this.clearDeferredHistoryReload();
    this.resetActiveToolHistoryCatchUpForRun(sessionKey);
    this.historyReloadRequested.delete(sessionKey);
    this.immediateHistoryReloadRequested.delete(sessionKey);
    this.pendingHistoryReload = inactive !== null;

    // Optimistic: append user message immediately
    const attachmentBlocks = toAttachmentContentBlocks(attachments);
    const optimisticDisplayMessage =
      browserPrompt && goalStartObjective === null ? gatewayOutboundMessage : displayMessage;
    const rawUserMessage = {
      role: 'user',
      content:
        attachmentBlocks.length > 0
          ? [{ type: 'text', text: optimisticDisplayMessage }, ...attachmentBlocks]
          : optimisticDisplayMessage,
      timestamp: Date.now(),
      __openclaw: { idempotencyKey: `${runId}:user`, runId },
    };
    const userMessage = projectGatewayHistoryForDisplay([rawUserMessage])[0] ?? rawUserMessage;
    // A post-send history refresh can race Gateway transcript persistence,
    // especially when the run is stopped before the model replies. Protect
    // the prompt until chat.history contains its authoritative replacement.
    const optimisticUserMessage = markOptimisticHistoryTail(userMessage);
    if (optimisticUserMessage && typeof optimisticUserMessage === 'object') {
      options.onOptimisticMessage?.(optimisticUserMessage);
    }
    this.setCurrentSessionMessages([
      ...this.state.chatMessages,
      optimisticUserMessage,
    ]);
    beginAssistantTurn(
      this.state.transcript,
      {
        runId,
        sessionId: this.state.currentSessionId,
        startedAt: Date.now(),
      },
      this.transcriptDependencies,
    );
    this.state.chatSending = true;
    this.state.chatRunId = runId;
    this.beginRunActivity(runId);
    this.resetAssistantSnapshotSource();
    this.state.lastError = null;
    this.notify();

    let sendAcknowledged = false;
    try {
      options.onRequestIssued?.(nativeSessionId);
      if ('onRequest' in preparedSend) preparedSend.onRequest?.();
      const ack = await client.request<
        SessionGoalMutationResult | { runId?: string; status?: string }
      >(preparedSend.method, preparedSend.params);
      sendAcknowledged = true;
      if (!goalStartOperation && ack?.status === 'in_flight' && options.onRequestUnknown) {
        throw new Error(i18nService.t('coworkSendOutcomeUnknown'));
      }
      if (goalStartOperation) {
        const receipt = asRecord(ack);
        const receiptGoal = asRecord(receipt?.goal);
        if (
          receipt?.operationId !== runId ||
          receipt.action !== 'start' ||
          receipt.sessionId !== goalStartSessionId ||
          receipt.status !== 'started' ||
          receipt.runId !== runId ||
          typeof receipt.goalId !== 'string' ||
          !receipt.goalId.trim() ||
          (receipt.goal !== undefined && receiptGoal?.id !== receipt.goalId)
        ) {
          throw new Error('Gateway returned a mismatched Goal start receipt');
        }
      }
      try {
        await options.onRunBound?.(ack?.runId ?? runId);
      } catch (error) {
        debugLog('[ChatCtrl] failed to persist root run binding', error);
      }
      if (goalStartOperation && 'replayed' in ack && ack.replayed) {
        const retainReplayUnknown = async () => {
          try { await options.onRequestUnknown?.(runId); }
          catch (error) { debugLog('[ChatCtrl] failed to retain Goal replay observation', error); }
        };
        let described: {
          session?: { key?: unknown; sessionId?: unknown; activeRunIds?: unknown; goal?: unknown } | null;
        };
        try { described = await client.request('sessions.describe', { key: sessionKey }); }
        catch { await retainReplayUnknown(); return; }
        if (
          this.state.client !== client || !this.state.connected || client.generation !== generation ||
          this.state.sessionKey !== sessionKey || this.state.currentSessionId !== nativeSessionId ||
          described.session?.key !== sessionKey || described.session.sessionId !== goalStartSessionId
        ) { await retainReplayUnknown(); return; }
        const activeRunIds = readStringList(described.session.activeRunIds);
        const currentGoal = normalizeSessionGoal(described.session?.goal);
        if (currentGoal?.id === ack.goalId && currentGoal.status === SessionGoalStatus.Active &&
          (!Array.isArray(described.session.activeRunIds) ||
            !described.session.activeRunIds.every(id => typeof id === 'string' && id.trim()))) {
          await retainReplayUnknown();
          return;
        }
        const replayStillCurrent =
          activeRunIds.includes(runId) &&
          currentGoal?.id === ack.goalId &&
          currentGoal.status === SessionGoalStatus.Active;
        if (!replayStillCurrent) {
          if (
            goalStartSignature &&
            this.retainedGoalStartOperations.get(goalStartSignature) === goalStartOperation
          ) {
            this.retainedGoalStartOperations.delete(goalStartSignature);
          }
          this.settleChatSend(sessionKey, runId, 'final');
          void this.loadHistory(true);
          return;
        }
      }
      if (
        goalStartOperation &&
        goalStartSignature &&
        this.retainedGoalStartOperations.get(goalStartSignature) === goalStartOperation
      ) {
        this.retainedGoalStartOperations.delete(goalStartSignature);
      }

      if (ack?.runId) this.bindAcknowledgedRun(sessionKey, runId, ack.runId);
      const acknowledgedLive = this.isSelectedSession(sessionKey)
        ? this.state : this.findLiveSessionState(sessionKey, nativeSessionId)?.[1];
      const acknowledgedTurn = acknowledgedLive?.transcript.activeTurn;
      if (
        ack?.status === 'started' && nativeSessionId && acknowledgedTurn &&
        ack.runId === acknowledgedTurn.runId && acknowledgedTurn.sessionId === nativeSessionId &&
        acknowledgedLive?.currentSessionId === nativeSessionId && this.state.client === client && client.generation === generation
      ) this.acknowledgedChatTurns.set(acknowledgedTurn, { runId: ack.runId, sessionId: nativeSessionId, client, generation });

      // If status is "ok", the run already completed
      const acknowledgedRunId = ack?.runId ?? runId;
      const activeRunId = this.getSessionRunId(sessionKey);
      const ackMatchesActiveRun = activeRunId === runId || activeRunId === acknowledgedRunId;
      if (ack?.status === 'ok' && ackMatchesActiveRun) {
        this.settleChatSend(sessionKey, acknowledgedRunId, 'final');
      }
    } catch (err) {
      if (!sendAcknowledged && 'onRejected' in preparedSend) preparedSend.onRejected?.(err);
      // A lost ACK does not prove rejection. Keep its operation identity live.
      // Ordinary sends with proof that no frame was sent can release the draft.
      // Goal starts retain their existing operation reconciliation rules.
      const definitiveRejection = goalStartOperation
        ? isDefinitiveSessionGoalGatewayError(err)
        : (!sendAcknowledged && asRecord(err)?.requestSent === false) ||
          typeof asRecord(err)?.gatewayCode === 'string';
      if (options.onRequestUnknown && !definitiveRejection) {
        if (nativeSessionId) this.noteUnconfirmedChatRun(sessionKey, runId, nativeSessionId);
        await options.onRequestUnknown(runId);
        throw err;
      }
      if (
        goalStartOperation &&
        goalStartSignature &&
        this.retainedGoalStartOperations.get(goalStartSignature) === goalStartOperation &&
        isDefinitiveSessionGoalGatewayError(err)
      ) {
        this.retainedGoalStartOperations.delete(goalStartSignature);
      }
      if (this.getSessionRunId(sessionKey) !== runId) {
        if (options.propagateRequestFailure) throw err;
        return;
      }
      this.settleChatSend(sessionKey, runId, 'error', (err as Error).message);
      if (options.propagateRequestFailure) throw err;
    }
  }

  private async ensureSessionEntry(sessionKey: string): Promise<void> {
    const client = this.state.client;
    if (!client || !this.state.connected) throw new Error('not connected');

    // Some Gateway commands persist state against an existing session entry.
    // sessions.create is idempotent, so it safely creates or reuses that entry.
    const created = await client.request<{
      sessionId?: string;
      entry?: { sessionId?: string };
    }>('sessions.create', { key: sessionKey });
    const sessionId = normalizeSessionId(created?.sessionId ?? created?.entry?.sessionId);
    if (!sessionId) throw new Error(i18nService.t('coworkGoalSessionCreateFailed'));
    if (this.state.sessionKey === sessionKey) this.state.currentSessionId = sessionId;
  }

  cancelManualCompaction(sessionKey: string): Promise<void> {
    return chatControllerCompaction.cancelManualCompaction.call(
      this.chatControllerCompactionContext,
      sessionKey,
    );
  }

  private restorePendingManualCompactions(sessionKey?: string): void {
    chatControllerCompaction.restorePendingManualCompactions.call(
      this.chatControllerCompactionContext,
      sessionKey,
    );
  }

  private reconcileManualCompactions(client: GatewayClient, generation: number): Promise<void> {
    return chatControllerCompaction.reconcileManualCompactions.call(
      this.chatControllerCompactionContext,
      client,
      generation,
    );
  }

  private compactSession(argumentsText: string, onSettled?: () => void): Promise<void> {
    return chatControllerCompaction.compactSession.call(
      this.chatControllerCompactionContext,
      argumentsText,
      onSettled,
    );
  }

  /** Abort the current run */
  async abort(): Promise<void> {
    const client = this.state.client;
    if (!client || !this.state.connected || !this.state.chatRunId) return;
    try {
      await client.request('chat.abort', {
        sessionKey: this.state.sessionKey,
        runId: this.state.chatRunId,
      });
    } catch {
      // Ignore abort errors
    }
  }

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly chatControllerHistoryContext: ChatControllerHistoryContext =
    createPropertyContext<ChatControllerHistoryContext>({
      currentMessageHistory: { get: () => this.currentMessageHistory },
      state: { get: () => this.state },
      cacheSessionMessages: { get: () => this.cacheSessionMessages.bind(this) },
      transcriptDependencies: { get: () => this.transcriptDependencies },
      updateRunActivity: { get: () => this.updateRunActivity.bind(this) },
      notifyStream: { get: () => this.notifyStream.bind(this) },
      notify: { get: () => this.notify.bind(this) },
      historyPaginationBySession: { get: () => this.historyPaginationBySession },
      historyPaginationAdvanced: {
        get: () => this.historyPaginationAdvanced,
        set: value => {
          this.historyPaginationAdvanced = value;
        },
      },
      applyHistoryWindow: { get: () => this.applyHistoryWindow.bind(this) },
      loadOlderHistory: { get: () => this.loadOlderHistory.bind(this) },
      newerHistoryNavigationRevision: {
        get: () => this.newerHistoryNavigationRevision,
        set: value => {
          this.newerHistoryNavigationRevision = value;
        },
      },
      chatMessagesBySession: { get: () => this.chatMessagesBySession },
      historySourceBySession: { get: () => this.historySourceBySession },
      displayedHistoryLeafBySession: { get: () => this.displayedHistoryLeafBySession },
      historyPagingGeneration: {
        get: () => this.historyPagingGeneration,
        set: value => {
          this.historyPagingGeneration = value;
        },
      },
      resetHistoryPagination: { get: () => this.resetHistoryPagination.bind(this) },
      resetTranscriptForSession: { get: () => this.resetTranscriptForSession.bind(this) },
      clearRunActivity: { get: () => this.clearRunActivity.bind(this) },
      setCurrentSessionMessages: { get: () => this.setCurrentSessionMessages.bind(this) },
      loadHistory: { get: () => this.loadHistory.bind(this) },
      scheduleDeferredHistoryReload: { get: () => this.scheduleDeferredHistoryReload.bind(this) },
      clearDeferredHistoryReload: { get: () => this.clearDeferredHistoryReload.bind(this) },
      transcriptImageCache: { get: () => this.transcriptImageCache },
      transcriptImageReadsActive: {
        get: () => this.transcriptImageReadsActive,
        set: value => {
          this.transcriptImageReadsActive = value;
        },
      },
      transcriptImageReadWaiters: { get: () => this.transcriptImageReadWaiters },
      resolveTranscriptImageUrl: { get: () => this.resolveTranscriptImageUrl.bind(this) },
      resolveManagedHistoryImages: { get: () => this.resolveManagedHistoryImages.bind(this) },
      loadOlderHistoryPage: { get: () => this.loadOlderHistoryPage.bind(this) },
      normalizeHistoryPage: { get: () => this.normalizeHistoryPage.bind(this) },
      findExpectedInitialHistoryIndex: {
        get: () => this.findExpectedInitialHistoryIndex.bind(this),
      },
      expectInitialHistory: { get: () => this.expectInitialHistory },
      rememberHistoryPagination: { get: () => this.rememberHistoryPagination.bind(this) },
      ensureTranscriptSessionIdentity: {
        get: () => this.ensureTranscriptSessionIdentity.bind(this),
      },
      historyLoadsInFlight: { get: () => this.historyLoadsInFlight },
      syncMessageSessionSubscription: { get: () => this.syncMessageSessionSubscription.bind(this) },
      historyReadAbortController: {
        get: () => this.historyReadAbortController,
        set: value => { this.historyReadAbortController = value; },
      },
      historyReloadRequested: { get: () => this.historyReloadRequested },
      immediateHistoryReloadRequested: { get: () => this.immediateHistoryReloadRequested },
      _snap: { get: () => this._snap.bind(this) },
      historyLoadSeq: {
        get: () => this.historyLoadSeq,
        set: value => {
          this.historyLoadSeq = value;
        },
      },
      applyHistorySessionInfo: {
        get: () => (info, sessionKey) => {
          this.acpRunProgress.setSessionInfo(info);
          this.applySessionContextUsage(info, sessionKey);
        },
      },
      projectLocalCompactionStatus: { get: () => this.projectLocalCompactionStatus.bind(this) },
      recordLoadedSessionMessageSeq: { get: () => this.recordLoadedSessionMessageSeq.bind(this) },
      hydrateActiveToolItemsFromHistory: {
        get: () => this.hydrateActiveToolItemsFromHistory.bind(this),
      },
      publishActiveToolHistoryRepair: { get: () => this.publishActiveToolHistoryRepair.bind(this) },
      applyInFlightRunSnapshot: { get: () => this.applyInFlightRunSnapshot.bind(this) },
      unconfirmedChatRunId: { get: () => () => this.unconfirmedChatRunId(this.state) },
      rememberRunModel: { get: () => this.rememberRunModel.bind(this) },
      localCompactionStatusBySession: { get: () => this.localCompactionStatusBySession },
      deferredHistoryReloadAttempts: { get: () => this.deferredHistoryReloadAttempts },
      hydrateCurrentSessionImages: { get: () => this.hydrateCurrentSessionImages.bind(this) },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly chatControllerCompactionContext: ChatControllerCompactionContext =
    createPropertyContext<ChatControllerCompactionContext>({
      isSelectedSession: { get: () => this.isSelectedSession.bind(this) },
      state: { get: () => this.state },
      findLiveSessionState: { get: () => this.findLiveSessionState.bind(this) },
      chatMessagesBySession: { get: () => this.chatMessagesBySession },
      setCurrentSessionMessages: { get: () => this.setCurrentSessionMessages.bind(this) },
      localCompactionStatusBySession: { get: () => this.localCompactionStatusBySession },
      deferredHistoryReloadAttempts: { get: () => this.deferredHistoryReloadAttempts },
      updateLocalCompactionMessage: { get: () => this.updateLocalCompactionMessage.bind(this) },
      transcriptIdSequence: {
        get: () => this.transcriptIdSequence,
        set: value => {
          this.transcriptIdSequence = value;
        },
      },
      settledCompactionEventIds: { get: () => this.settledCompactionEventIds },
      beginLocalCompactionStatus: { get: () => this.beginLocalCompactionStatus.bind(this) },
      updateLocalCompactionSummary: { get: () => this.updateLocalCompactionSummary.bind(this) },
      clearLifecycleEndFallback: { get: () => this.clearLifecycleEndFallback.bind(this) },
      notifyStream: { get: () => this.notifyStream.bind(this) },
      notify: { get: () => this.notify.bind(this) },
      completeLocalCompactionStatus: { get: () => this.completeLocalCompactionStatus.bind(this) },
      projectLocalCompactionStatus: { get: () => this.projectLocalCompactionStatus.bind(this) },
      terminalLifecycleSeen: { get: () => this.terminalLifecycleSeen },
      scheduleChatLifecycleEndFallback: {
        get: () => this.scheduleChatLifecycleEndFallback.bind(this),
      },
      scheduleDeferredHistoryReload: { get: () => this.scheduleDeferredHistoryReload.bind(this) },
      manualCompactionOperations: { get: () => this.manualCompactionOperations },
      manualCompactionRecoveryGeneration: { get: () => this.manualCompactionRecoveryGeneration },
      settleCompactionRequest: { get: () => this.settleCompactionRequest.bind(this) },
      manualCompactionRequestIdsBySession: { get: () => this.manualCompactionRequestIdsBySession },
      loadHistory: { get: () => this.loadHistory.bind(this) },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly chatControllerRecoveryContext: ChatControllerRecoveryContext =
    createPropertyContext<ChatControllerRecoveryContext>({
      postFinalHistoryReloadTimer: {
        get: () => this.postFinalHistoryReloadTimer,
        set: value => {
          this.postFinalHistoryReloadTimer = value;
        },
      },
      postFinalHistoryRecovery: {
        get: () => this.postFinalHistoryRecovery,
        set: value => {
          this.postFinalHistoryRecovery = value;
        },
      },
      deferredHistoryReload: {
        get: () => this.deferredHistoryReload,
        set: value => {
          this.deferredHistoryReload = value;
        },
      },
      activeToolHistoryCatchUpTimer: {
        get: () => this.activeToolHistoryCatchUpTimer,
        set: value => {
          this.activeToolHistoryCatchUpTimer = value;
        },
      },
      clearActiveToolHistoryCatchUp: { get: () => this.clearActiveToolHistoryCatchUp.bind(this) },
      observedSessionMessageSeqBySession: { get: () => this.observedSessionMessageSeqBySession },
      state: { get: () => this.state },
      historyLoadsInFlight: { get: () => this.historyLoadsInFlight },
      scheduleActiveToolHistoryCatchUp: {
        get: () => this.scheduleActiveToolHistoryCatchUp.bind(this),
      },
      claimActiveToolHistoryCatchUp: { get: () => this.claimActiveToolHistoryCatchUp.bind(this) },
      loadHistory: { get: () => this.loadHistory.bind(this) },
      hasPendingActiveToolHistoryCatchUp: {
        get: () => this.hasPendingActiveToolHistoryCatchUp.bind(this),
      },
      deferredHistoryReloadAttempts: { get: () => this.deferredHistoryReloadAttempts },
      _snap: { get: () => this._snap.bind(this) },
      historyReloadRequested: { get: () => this.historyReloadRequested },
      hasExpectedInitialHistory: { get: () => this.hasExpectedInitialHistory.bind(this) },
      scheduleDeferredHistoryReload: { get: () => this.scheduleDeferredHistoryReload.bind(this) },
      postFinalHistoryHasCaughtUp: { get: () => this.postFinalHistoryHasCaughtUp.bind(this) },
      scheduleNextPostFinalHistoryReload: {
        get: () => this.scheduleNextPostFinalHistoryReload.bind(this),
      },
      clearPostFinalHistoryReload: { get: () => this.clearPostFinalHistoryReload.bind(this) },
      suspendedRunId: {
        get: () => this.suspendedRunId,
        set: value => {
          this.suspendedRunId = value;
        },
      },
      clearRunActivity: { get: () => this.clearRunActivity.bind(this) },
      notify: { get: () => this.notify.bind(this) },
      transcriptDependencies: { get: () => this.transcriptDependencies },
      handleAborted: { get: () => this.handleAborted.bind(this) },
      isSelectedSession: { get: () => this.isSelectedSession.bind(this) },
      localSideChatRunIds: { get: () => this.localSideChatRunIds },
      pendingSideChats: { get: () => this.pendingSideChats },
      sideChatResultListeners: { get: () => this.sideChatResultListeners },
      clearSideChatTranscript: { get: () => this.clearSideChatTranscript.bind(this) },
      handleProgressCardChanged: { get: () => this.handleProgressCardChanged.bind(this) },
      sideChatTranscripts: { get: () => this.sideChatTranscripts },
      sideChatAssistantSnapshotRunIds: { get: () => this.sideChatAssistantSnapshotRunIds },
      publishSideChatStream: { get: () => this.publishSideChatStream.bind(this) },
      publishSideChatFailure: { get: () => this.publishSideChatFailure.bind(this) },
      retainSideChatTombstone: { get: () => this.retainSideChatTombstone.bind(this) },
      ensureTranscriptSessionIdentity: {
        get: () => this.ensureTranscriptSessionIdentity.bind(this),
      },
      applyBackgroundChatEvent: { get: () => this.applyBackgroundChatEvent.bind(this) },
      conflictsWithInactiveChatRun: { get: () => this.conflictsWithInactiveChatRun.bind(this) },
      flushPendingAnnounceEvents: { get: () => this.flushPendingAnnounceEvents.bind(this) },
      pendingAnnounceEvents: { get: () => this.pendingAnnounceEvents },
      assistantSnapshotRunId: {
        get: () => this.assistantSnapshotRunId,
        set: value => {
          this.assistantSnapshotRunId = value;
        },
      },
      ignoredDeltaAfterAssistantSnapshotCount: {
        get: () => this.ignoredDeltaAfterAssistantSnapshotCount,
        set: value => {
          this.ignoredDeltaAfterAssistantSnapshotCount = value;
        },
      },
      persistRunFailure: { get: () => this.persistRunFailure.bind(this) },
      handleChatEvent: { get: () => this.handleChatEvent.bind(this) },
      recoverFromInternalAgentSequenceGap: {
        get: () => this.recoverFromInternalAgentSequenceGap.bind(this),
      },
      findLiveSessionState: { get: () => this.findLiveSessionState.bind(this) },
      applyBackgroundAgentEvent: { get: () => this.applyBackgroundAgentEvent.bind(this) },
      applyNormalizedAgentEvent: { get: () => this.applyNormalizedAgentEvent.bind(this) },
      bufferPendingAnnounceEvent: { get: () => this.bufferPendingAnnounceEvent.bind(this) },
      resetTranscriptForSession: { get: () => this.resetTranscriptForSession.bind(this) },
      historyPagingGeneration: {
        get: () => this.historyPagingGeneration,
        set: value => {
          this.historyPagingGeneration = value;
        },
      },
      resetHistoryPagination: { get: () => this.resetHistoryPagination.bind(this) },
      displayedHistoryLeafBySession: { get: () => this.displayedHistoryLeafBySession },
      pendingHistoryReload: {
        get: () => this.pendingHistoryReload,
        set: value => {
          this.pendingHistoryReload = value;
        },
      },
      currentMessageHistory: { get: () => this.currentMessageHistory },
      setCurrentSessionMessages: { get: () => this.setCurrentSessionMessages.bind(this) },
      applySessionContextUsage: { get: () => this.applySessionContextUsage.bind(this) },
      admitExpectedInitialHistoryMessage: {
        get: () => this.admitExpectedInitialHistoryMessage.bind(this),
      },
      observeCompactionHistoryMessage: {
        get: () => this.observeCompactionHistoryMessage.bind(this),
      },
      hydrateActiveToolItemsFromHistory: {
        get: () => this.hydrateActiveToolItemsFromHistory.bind(this),
      },
      publishActiveToolHistoryRepair: { get: () => this.publishActiveToolHistoryRepair.bind(this) },
      rememberRunModel: { get: () => this.rememberRunModel.bind(this) },
      hydrateCurrentSessionImages: { get: () => this.hydrateCurrentSessionImages.bind(this) },
      observeSessionMessageSeq: { get: () => this.observeSessionMessageSeq.bind(this) },
      localCompactionStatusBySession: { get: () => this.localCompactionStatusBySession },
      handleCompactionPhase: { get: () => this.handleCompactionPhase.bind(this) },
      acceptRunId: { get: () => this.acceptRunId.bind(this) },
      handleDelta: { get: () => this.handleDelta.bind(this) },
      handleFinal: { get: () => this.handleFinal.bind(this) },
      handleError: { get: () => this.handleError.bind(this) },
      updateRunActivity: { get: () => this.updateRunActivity.bind(this) },
      notifyStream: { get: () => this.notifyStream.bind(this) },
      clearLifecycleEndFallback: { get: () => this.clearLifecycleEndFallback.bind(this) },
      finishCurrentTurnTiming: { get: () => this.finishCurrentTurnTiming.bind(this) },
      terminalLifecycleSeen: {
        get: () => this.terminalLifecycleSeen,
        set: value => {
          this.terminalLifecycleSeen = value;
        },
      },
      resetAssistantSnapshotSource: { get: () => this.resetAssistantSnapshotSource.bind(this) },
      messageSubscriptionSeq: { get: () => this.messageSubscriptionSeq },
      subscribedMessageSessionKey: { get: () => this.subscribedMessageSessionKey },
      schedulePostFinalHistoryReload: { get: () => this.schedulePostFinalHistoryReload.bind(this) },
      flushPendingHistoryReload: { get: () => this.flushPendingHistoryReload.bind(this) },
      resetActiveToolHistoryCatchUpForRun: {
        get: () => this.resetActiveToolHistoryCatchUpForRun.bind(this),
      },
      scheduleChatLifecycleEndFallback: {
        get: () => this.scheduleChatLifecycleEndFallback.bind(this),
      },
      clearLocalCompactionStatus: { get: () => this.clearLocalCompactionStatus.bind(this) },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly chatControllerSessionContext: ChatControllerSessionContext =
    createPropertyContext<ChatControllerSessionContext>({
      chatMessagesBySession: { get: () => this.chatMessagesBySession },
      historySourceBySession: { get: () => this.historySourceBySession },
      state: { get: () => this.state },
      liveStateBySession: { get: () => this.liveStateBySession },
      localPlaceholderBySession: { get: () => this.localPlaceholderBySession },
      clearRunActivityTimer: { get: () => this.clearRunActivityTimer.bind(this) },
      runProbeToken: {
        get: () => this.runProbeToken,
        set: value => {
          this.runProbeToken = value;
        },
      },
      cacheCurrentTurnTiming: { get: () => this.cacheCurrentTurnTiming.bind(this) },
      terminalLifecycleSeen: {
        get: () => this.terminalLifecycleSeen,
        set: value => {
          this.terminalLifecycleSeen = value;
        },
      },
      assistantSnapshotRunId: {
        get: () => this.assistantSnapshotRunId,
        set: value => {
          this.assistantSnapshotRunId = value;
        },
      },
      ignoredDeltaAfterAssistantSnapshotCount: {
        get: () => this.ignoredDeltaAfterAssistantSnapshotCount,
        set: value => {
          this.ignoredDeltaAfterAssistantSnapshotCount = value;
        },
      },
      findLiveSessionState: { get: () => this.findLiveSessionState.bind(this) },
      resetAssistantSnapshotSource: { get: () => this.resetAssistantSnapshotSource.bind(this) },
      scheduleRunActivityCheck: { get: () => this.scheduleRunActivityCheck.bind(this) },
      scheduleChatLifecycleEndFallback: {
        get: () => this.scheduleChatLifecycleEndFallback.bind(this),
      },
      isSelectedSession: { get: () => this.isSelectedSession.bind(this) },
      turnTimingBySession: { get: () => this.turnTimingBySession },
      pendingAnnounceEvents: { get: () => this.pendingAnnounceEvents },
      observedSessionMessageSeqBySession: { get: () => this.observedSessionMessageSeqBySession },
      finishTurnTimingForSession: { get: () => this.finishTurnTimingForSession.bind(this) },
      resetTranscriptForSession: { get: () => this.resetTranscriptForSession.bind(this) },
      subscribedMessageSessionKey: {
        get: () => this.subscribedMessageSessionKey,
        set: value => {
          this.subscribedMessageSessionKey = value;
        },
      },
      messageSubscriptionSeq: {
        get: () => this.messageSubscriptionSeq,
        set: value => {
          this.messageSubscriptionSeq = value;
        },
      },
      connectionInitializationSeq: {
        get: () => this.connectionInitializationSeq,
        set: value => {
          this.connectionInitializationSeq = value;
        },
      },
      historyReadAbortController: {
        get: () => this.historyReadAbortController,
        set: value => { this.historyReadAbortController = value; },
      },
      isConnectionInitializationCurrent: {
        get: () => this.isConnectionInitializationCurrent.bind(this),
      },
      loadHistory: { get: () => this.loadHistory.bind(this) },
      hasExpectedInitialHistory: { get: () => this.hasExpectedInitialHistory.bind(this) },
      loadOlderHistory: { get: () => this.loadOlderHistory.bind(this) },
      initialHistoryRetryDelaysMs: { get: () => this.initialHistoryRetryDelaysMs },
      waitForInitialHistoryRetry: { get: () => this.waitForInitialHistoryRetry.bind(this) },
      notify: { get: () => this.notify.bind(this) },
      expectInitialHistory: { get: () => this.expectInitialHistory },
      findExpectedInitialHistoryIndex: {
        get: () => this.findExpectedInitialHistoryIndex.bind(this),
      },
      expectInitialUserMessage: { get: () => this.expectInitialUserMessage },
      isExpectedInitialHistoryMessage: {
        get: () => this.isExpectedInitialHistoryMessage.bind(this),
      },
      pendingHistoryReload: {
        get: () => this.pendingHistoryReload,
        set: value => {
          this.pendingHistoryReload = value;
        },
      },
      setCurrentSessionMessages: { get: () => this.setCurrentSessionMessages.bind(this) },
      hydrateCurrentSessionImages: { get: () => this.hydrateCurrentSessionImages.bind(this) },
      loadProgressCard: { get: () => this.loadProgressCard.bind(this) },
      syncMessageSessionSubscription: { get: () => this.syncMessageSessionSubscription.bind(this) },
      initialMessageSubscriptionBarrierTimeoutMs: {
        get: () => this.initialMessageSubscriptionBarrierTimeoutMs,
      },
      suspendedRunId: {
        get: () => this.suspendedRunId,
        set: value => {
          this.suspendedRunId = value;
        },
      },
      reconcileSuspendedRun: { get: () => this.reconcileSuspendedRun.bind(this) },
      loadInitialHistory: { get: () => this.loadInitialHistory.bind(this) },
      manualCompactionRequestIdsBySession: { get: () => this.manualCompactionRequestIdsBySession },
      settleCompactionRequest: { get: () => this.settleCompactionRequest.bind(this) },
      clearLocalCompactionStatus: { get: () => this.clearLocalCompactionStatus.bind(this) },
      manualCompactionRecoveryGeneration: {
        get: () => this.manualCompactionRecoveryGeneration,
        set: value => {
          this.manualCompactionRecoveryGeneration = value;
        },
      },
      restorePendingManualCompactions: {
        get: () => this.restorePendingManualCompactions.bind(this),
      },
      reconcileManualCompactions: { get: () => this.reconcileManualCompactions.bind(this) },
      rememberHistoryPagination: { get: () => this.rememberHistoryPagination.bind(this) },
      progressCardLoadGeneration: {
        get: () => this.progressCardLoadGeneration,
        set: value => {
          this.progressCardLoadGeneration = value;
        },
      },
      progressCardCache: { get: () => this.progressCardCache },
      historyPagingGeneration: {
        get: () => this.historyPagingGeneration,
        set: value => {
          this.historyPagingGeneration = value;
        },
      },
      restoreHistoryPagination: { get: () => this.restoreHistoryPagination.bind(this) },
      currentMessageHistory: {
        get: () => this.currentMessageHistory,
        set: value => {
          this.currentMessageHistory = value;
        },
      },
      beginRunActivity: { get: () => this.beginRunActivity.bind(this) },
      clearRunActivity: { get: () => this.clearRunActivity.bind(this) },
      handleHello: { get: () => this.handleHello.bind(this) },
      handleEvent: { get: () => this.handleEvent.bind(this) },
      handleClose: { get: () => this.handleClose.bind(this) },
      clearLifecycleEndFallback: { get: () => this.clearLifecycleEndFallback.bind(this) },
      cacheCurrentLiveState: { get: () => this.cacheCurrentLiveState.bind(this) },
      restoreLiveState: { get: () => this.restoreLiveState.bind(this) },
      clearPostFinalHistoryReload: { get: () => this.clearPostFinalHistoryReload.bind(this) },
      clearDeferredHistoryReload: { get: () => this.clearDeferredHistoryReload.bind(this) },
      schedulePostFinalHistoryReload: { get: () => this.schedulePostFinalHistoryReload.bind(this) },
      clearActiveToolHistoryCatchUp: { get: () => this.clearActiveToolHistoryCatchUp.bind(this) },
      initializeConnectedSession: { get: () => this.initializeConnectedSession.bind(this) },
      settledCompactionEventIds: { get: () => this.settledCompactionEventIds },
      localCompactionStatusBySession: { get: () => this.localCompactionStatusBySession },
      clearAllSideChatRuns: { get: () => this.clearAllSideChatRuns.bind(this) },
      historyReloadRequested: { get: () => this.historyReloadRequested },
      immediateHistoryReloadRequested: { get: () => this.immediateHistoryReloadRequested },
      isGatewayMethodAdvertised: { get: () => this.isGatewayMethodAdvertised.bind(this) },
      pendingSideChats: { get: () => this.pendingSideChats },
      publishSideChatFailure: { get: () => this.publishSideChatFailure.bind(this) },
      retainSideChatTombstone: { get: () => this.retainSideChatTombstone.bind(this) },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly chatControllerProgressContext: ChatControllerProgressContext =
    createPropertyContext<ChatControllerProgressContext>({
      state: { get: () => this.state },
      isGatewayMethodAdvertised: { get: () => this.isGatewayMethodAdvertised.bind(this) },
      progressCardLoadGeneration: {
        get: () => this.progressCardLoadGeneration,
        set: value => {
          this.progressCardLoadGeneration = value;
        },
      },
      rememberProgressCard: { get: () => this.rememberProgressCard.bind(this) },
      notify: { get: () => this.notify.bind(this) },
      progressCardCache: { get: () => this.progressCardCache },
      loadProgressCard: { get: () => this.loadProgressCard.bind(this) },
    });
}
