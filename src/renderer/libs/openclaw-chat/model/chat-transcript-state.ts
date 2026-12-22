import type { AssistantTextScope, NormalizedAgentEvent } from '@shared/openclaw/agentEvent';
import { messageSessionMatches, normalizeMessageSessionKey } from '@shared/openclaw/messageDomain';

import type { GatewayMessage } from '../types';
import type { ToolPresentation } from './tools/tool-presentation';

export type TurnStatus = 'running' | 'final' | 'aborted' | 'error';
export type ProcessStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export type HistorySource = 'gateway' | 'optimistic';

export interface BaseTurnItem {
  id: string;
  runId: string;
  /** Exact owner carried by a timeline projection, independent of fallback keys. */
  nativeRunId?: string;
  firstSeq: number;
  lastSeq: number;
  startedAt: number;
  updatedAt: number;
}

export interface ThinkingItem extends BaseTurnItem {
  type: 'thinking';
  status: ProcessStatus;
  text: string;
  thinkingItemId?: string;
  /** External thinking projected only for the currently observed run. */
  observed?: true;
  /** Authoritative history text awaiting a matching delayed Agent snapshot. */
  recoveredSnapshotText?: string;
  /** Native assistant history supplied this segment immediately before the call. */
  historyToolCallId?: string;
}

export interface ToolItem extends BaseTurnItem {
  type: 'tool';
  status: ProcessStatus;
  toolCallId: string;
  presentation?: ToolPresentation;
  name: string;
  /** A recovered Tool still reserves the live tail for its preceding text. */
  agentSequencePending?: boolean;
  /** A history projection has no canonical Agent sequence, even after its result arrives. */
  agentSequenceUnconfirmed?: boolean;
  /** Actual toolResult record time, unlike an assistant message's model-start timestamp. */
  historyCompletedAt?: number;
  /** The yielded display closed before this tool reported its result. */
  completionInferredAtYield?: true;
  /** Explicit native sessions_yield invocation arguments, when delivered. */
  /** Wait evidence from an admitted native result, independent of merged tool display output. */
  yieldReceipt?: 'yielded' | 'yielded-for-subtasks' | 'pending-subtasks';
  /** Time of the exact native Yield result restored from history. */
  yieldReceiptAt?: number;
  input?: unknown;
  output?: string;
  /** The exact native dispatch_action invocation and its successful result are paired. */
  widgetDispatch?: 'started' | 'succeeded';
  /** Sanitized native item progress; separate from the authoritative result. */
  progressText?: string;
  /** Typed progress has a distinct delivery lane from raw Tool partials. */
  progressSeq?: number;
  error?: string;
}

export interface ContentItem extends BaseTurnItem {
  type: 'content';
  status: 'streaming' | 'completed' | 'interrupted';
  text: string;
  sourceMode: 'delta' | 'snapshot' | 'replaceable';
  /** Native assistant message owner; cumulative updates can cross Thinking boundaries. */
  assistantItemId?: string;
  /** The producer writes assistantItemId as the committed reply's idempotency key for this run. */
  replyHistoryRunId?: string;
  /** Last text update; lastSeq may also advance when a Tool closes this segment. */
  lastTextSeq?: number;
  /** Chat is a cumulative alternative, never an Agent message baseline. */
  chatFallback?: true;
  chatSourceSeq?: number;
  assistantTextSourcePending?: true;
  /** Native item/preamble commentary owner, separate from assistant reply segments. */
  preambleItemId?: string;
  /** Explicit native model-message association across assistant/preamble lanes. */
  assistantTextScopeId?: string;
  assistantTextScopeSuppressed?: boolean;
  /** Scope of this accepted preamble snapshot, never inferred from matching text. */
  commentarySnapshot?: AssistantTextScope['commentarySnapshot'];
  followingToolCallId?: string;
  /** Authoritative history text awaiting a matching delayed Agent snapshot. */
  recoveredSnapshotText?: string;
  historyToolCallId?: string;
  /** Optimistic managed-terminal observation that can still be committed or rolled back. */
  terminalGuardObservationToken?: string;
}

export interface TerminalItem extends BaseTurnItem {
  type: 'terminal';
  status: 'aborted' | 'error';
  message: string;
}

/** Display position belongs to the admitted Agent sequence; lifecycle stays controller-owned. */
export interface CompactionItem extends BaseTurnItem {
  type: 'compaction';
  status: ProcessStatus;
  eventId?: string;
  historyEntryId?: string;
  message?: GatewayMessage;
}

export type TurnItem = ThinkingItem | ToolItem | ContentItem | TerminalItem | CompactionItem;

export interface AssistantTurn {
  id: string;
  runId: string;
  sessionId: string | null;
  lifecycleGeneration: string | null;
  sessionKey: string;
  status: TurnStatus;
  lastAgentSeq: number;
  /** Recovery snapshots are sparse and must never advance the live event fence. */
  lastSnapshotAgentSeq?: number;
  /** Identity-only coordination of the two native text delivery lanes. */
  assistantTextBaselineOwnerIds?: Set<string>;
  assistantTextUnkeyedBaseline?: true;
  assistantTextRecoveryOwnerIds?: Set<string>;
  assistantTextSourceSelected?: true;
  /** Empty cumulative chat snapshots suppress older assistant owners, including unseen ones. */
  assistantSuppressionSeq?: number;
  /**
   * Per projected activity owner sequence fences. A history in-flight snapshot
   * can arrive after a newer live event for another owner, so the run-wide
   * high-water mark alone cannot decide whether that snapshot fills a gap.
   */
  activityEventSeqById?: Map<string, number>;
  /** Identity-only presentation facts, scoped to this active turn. */
  assistantTextScopes?: Map<
    string,
    {
      completedSeq: number;
      commentaryItemIds: string[];
      assistantItemId: string | null;
    }
  >;
  startedAt: number;
  endedAt?: number;
  modelRef?: string;
  items: TurnItem[];
  toolById: Map<string, ToolItem>;
}

export type AssistantTurnTiming = Pick<
  AssistantTurn,
  'runId' | 'status' | 'startedAt' | 'endedAt' | 'modelRef'
>;

export interface RecentRunState {
  runId: string;
  sessionId: string | null;
  lifecycleGeneration: string | null;
  lastAgentSeq: number;
  terminalStatus: Exclude<TurnStatus, 'running'> | null;
  expiresAt: number;
}

export interface ChatTranscriptState {
  sessionKey: string;
  sessionId: string | null;
  persistedMessages: unknown[];
  historySource: HistorySource;
  historyGeneration: number;
  activeTurn: AssistantTurn | null;
  recentRuns: Map<string, RecentRunState>;
  /** Identity-only fences live until this session projection is reset. */
  terminalRunIds: Set<string>;
  /** Runs replaced in the live display while their execution result remained unknown. */
  retiredDisplayRunIds: Set<string>;
  revision: number;
}

export interface TranscriptReducerDependencies {
  now: () => number;
  createId: (prefix: string) => string;
}

export const MAX_RECENT_RUNS = 24;
export const RECENT_RUN_RETENTION_MS = 5 * 60 * 1000;

export function createChatTranscriptState(
  sessionKey = '',
  sessionId: string | null = null,
): ChatTranscriptState {
  return {
    sessionKey,
    sessionId,
    persistedMessages: [],
    historySource: 'optimistic',
    historyGeneration: 0,
    activeTurn: null,
    recentRuns: new Map(),
    terminalRunIds: new Set(),
    retiredDisplayRunIds: new Set(),
    revision: 0,
  };
}

export function resetChatTranscriptState(
  state: ChatTranscriptState,
  sessionKey: string,
  sessionId: string | null,
): void {
  state.sessionKey = sessionKey;
  state.sessionId = sessionId;
  state.persistedMessages = [];
  state.historySource = 'optimistic';
  state.historyGeneration += 1;
  state.activeTurn = null;
  state.recentRuns.clear();
  state.terminalRunIds.clear();
  state.retiredDisplayRunIds.clear();
  state.revision += 1;
}

export function beginAssistantTurn(
  state: ChatTranscriptState,
  params: {
    runId: string;
    sessionId?: string | null;
    lifecycleGeneration?: string | null;
    startedAt?: number;
  },
  dependencies: TranscriptReducerDependencies,
): AssistantTurn {
  const turn: AssistantTurn = {
    id: dependencies.createId('turn'),
    runId: params.runId,
    sessionId: params.sessionId ?? state.sessionId,
    lifecycleGeneration: params.lifecycleGeneration ?? null,
    sessionKey: state.sessionKey,
    status: 'running',
    lastAgentSeq: -1,
    activityEventSeqById: new Map(),
    startedAt: params.startedAt ?? dependencies.now(),
    items: [],
    toolById: new Map(),
  };
  state.activeTurn = turn;
  state.revision += 1;
  return turn;
}

export function bindAssistantTurnRunId(
  state: ChatTranscriptState,
  provisionalRunId: string,
  runId: string,
): boolean {
  const turn = state.activeTurn;
  if (!turn || turn.runId !== provisionalRunId || !provisionalRunId.startsWith('justdo-')) {
    return false;
  }
  turn.runId = runId;
  for (const item of turn.items) item.runId = runId;
  state.revision += 1;
  return true;
}

export function eventMatchesTranscriptSession(
  state: ChatTranscriptState,
  event: Pick<NormalizedAgentEvent, 'sessionKey' | 'sessionId'>,
): boolean {
  return messageSessionMatches(state, event);
}

/**
 * Gateway events may use either `justdo:<id>` or
 * `agent:<agent-id>:justdo:<id>` for the same managed session. No other suffix
 * relationship is an alias.
 */
export function normalizeTranscriptSessionKey(sessionKey: string): string {
  return normalizeMessageSessionKey(sessionKey);
}

export function isTerminalRun(state: ChatTranscriptState, runId: string): boolean {
  return state.terminalRunIds.has(runId) || Boolean(state.recentRuns.get(runId)?.terminalStatus);
}

export function pruneRecentRuns(state: ChatTranscriptState, now: number): void {
  for (const [runId, run] of state.recentRuns) {
    if (run.expiresAt <= now) state.recentRuns.delete(runId);
  }
  while (state.recentRuns.size > MAX_RECENT_RUNS) {
    const oldest = state.recentRuns.keys().next().value as string | undefined;
    if (!oldest) break;
    state.recentRuns.delete(oldest);
  }
}
