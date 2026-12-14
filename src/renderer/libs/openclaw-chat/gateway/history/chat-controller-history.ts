import type { BrowserRecordingDraft } from '@shared/browser/browserRecording';
import { readRecordingFileReference } from '@shared/browser/browserRecordingFiles';
import { parseStagedBrowserScreenshotSource } from '@shared/openclaw/assistantMedia';
import { isHiddenNativeMessage } from '@shared/openclaw/messageVisibility';
import MarkdownIt from 'markdown-it';

import { getTranscriptMedia, isTranscriptImage } from '@/libs/openclaw-chat/attachments';
import {
  CHAT_HISTORY_INITIAL_LIMIT,
  CHAT_HISTORY_MAX_CHARS,
  CHAT_HISTORY_OLDER_PAGE_LIMIT,
  type ChatHistoryPage,
  decodeHistoryOffsetCursor,
  hydrateTruncatedHistoryMessages,
  parseChatHistoryPage,
} from '@/libs/openclaw-chat/gateway/history/chat-history-protocol';
import {
  type AssistantTurn,
  type HistorySource,
  normalizeTranscriptSessionKey,
  type ToolItem,
  type TranscriptReducerDependencies,
} from '@/libs/openclaw-chat/model/chat-transcript-state';
import { ChunkedMessageHistory } from '@/libs/openclaw-chat/model/history/chunked-message-history';
import { mergeActiveSteeringHistory, reconcileHistory } from '@/libs/openclaw-chat/model/history/history-reconciler';
import {
  HISTORY_RENDER_WINDOW_SIZE,
  latestHistoryWindow,
  shiftHistoryWindowNewer,
  shiftHistoryWindowOlder,
} from '@/libs/openclaw-chat/model/history/history-window';
import {
  isLocallyOptimisticHistoryTail,
  retireSettledActiveTurn,
} from '@/libs/openclaw-chat/model/history/optimistic-history-tail';
import { isEntryAfterLatestReset } from '@/libs/openclaw-chat/model/history/transcript-identity';
import { parseEditorDraftPayload } from '@/libs/openclaw-chat/model/input/editor-draft';
import { isPendingUserMessageMatch } from '@/libs/openclaw-chat/model/input/optimistic-user-message';
import { projectPersistedTimeline } from '@/libs/openclaw-chat/model/timeline/project-history-timeline';
import {
  hasToolResultPayload,
  isSessionsYieldTool,
  readSessionsYieldReceipt,
} from '@/libs/openclaw-chat/model/tools/tool-lifecycle';
import {
  asToolRecord,
  isNativeToolResultMessage,
  isToolCallRecord,
  isToolResultType,
  readToolCallId,
  readToolError,
  readToolInput,
  readToolName,
  readToolOutput,
  unwrapToolMessage,
} from '@/libs/openclaw-chat/model/tools/tool-message-adapter';
import { readToolPresentation } from '@/libs/openclaw-chat/model/tools/tool-presentation';
import {
  confirmRecoveredToolSequence,
  hydrateToolPrecedingSegments,
} from '@/libs/openclaw-chat/model/turn/agent-event-reducer';
import type { RunActivityOptions, RunProgressStage } from '@/libs/openclaw-chat/model/turn/run-activity';
import { readRunningToolActivity, refineRunContinuation } from '@/libs/openclaw-chat/model/turn/run-progress';
import {
  hydrateGatewayHistoryForDisplay,
  projectGatewayHistoryForDisplay,
  shouldHideMessage,
} from '@/libs/openclaw-chat/pipeline/history-display-normalizer';
import { assistantMediaUrls, normalizeMessage } from '@/libs/openclaw-chat/pipeline/message-normalizer';
import type { GatewayMessage } from '@/libs/openclaw-chat/types';

import {
  asRecord,
  ChatHistorySnapshot,
  ChatState,
  ChatStreamUpdateKind,
  debugLog,
  getContentImageUrl,
  getImageUrlIdentity,
  InFlightRunSnapshot,
  LocalCompactionStatus,
  mergeRefreshedHistoryWindow,
  messageTimestampMs,
  normalizeSessionId,
  OlderHistoryStatus,
  precedingSegmentsByToolCallId,
  readExplicitMessageRunId,
  readLatestOpenClawMessageSeq,
  readNonBlankString,
  readOpenClawMessageSeq,
  readPositiveSafeInteger,
  readStringList,
  RewindEditorDraft,
  sliceActiveSubagentHistoryPrefix,
  summarizeHistoryForDebug,
  toolResultCallIds,
} from '../chat-controller-support';
import { beginNativePendingInputRead, refreshNativePendingInputs } from '../input/chat-pending-inputs';
import { HistoryPreparationTimeoutError, readHistoryAfterPreparation } from './history-preparation';

export interface ActiveToolHistoryOptions {
  backfillMissingSessionsYield?: boolean;
  backfillMissingToolsFromAppend?: boolean;
  committedImageRunId?: string;
}

export interface ChatControllerHistoryContext {
  readonly currentMessageHistory: ChunkedMessageHistory;
  readonly state: ChatState;
  readonly cacheSessionMessages: (sessionKey: string, history?: ChunkedMessageHistory) => void;
  readonly transcriptDependencies: TranscriptReducerDependencies;
  readonly updateRunActivity: (
    runId: string,
    stage: RunProgressStage,
    options?: RunActivityOptions,
  ) => void;
  readonly notifyStream: (kind?: ChatStreamUpdateKind) => void;
  readonly notify: () => void;
  readonly historyPaginationBySession: Map<
    string,
    { hasMore: boolean; nextCursor: string | null; advanced: boolean }
  >;
  historyPaginationAdvanced: boolean;
  readonly applyHistoryWindow: (window: { start: number; end: number }) => boolean;
  readonly loadOlderHistory: () => Promise<boolean>;
  newerHistoryNavigationRevision: number;
  readonly chatMessagesBySession: Map<string, ChunkedMessageHistory>;
  readonly historySourceBySession: Map<string, HistorySource>;
  readonly displayedHistoryLeafBySession: Map<string, string | null>;
  historyPagingGeneration: number;
  readonly resetHistoryPagination: (sessionKey: string) => void;
  readonly resetTranscriptForSession: (
    sessionKey: string,
    sessionId: string | null,
    preserveTiming?: boolean,
  ) => void;
  readonly clearRunActivity: () => void;
  readonly setCurrentSessionMessages: (
    messages: unknown[],
    options?: { resetLoadedHistory?: boolean; preserveActiveTurn?: boolean },
  ) => void;
  readonly loadHistory: (
    queueIfBusy?: boolean,
    options?: {
      preferStartup?: boolean;
      reconcileSuspended?: boolean;
      backfillActiveSessionsYield?: boolean;
      expectedCompactionSuccessor?: { previousSessionId: string; sessionId: string };
    },
  ) => Promise<boolean>;
  readonly scheduleDeferredHistoryReload: (sessionKey: string, reason: string) => void;
  readonly clearDeferredHistoryReload: () => void;
  readonly transcriptImageCache: Map<string, Promise<string | null>>;
  transcriptImageReadsActive: number;
  readonly transcriptImageReadWaiters: (() => void)[];
  readonly resolveTranscriptImageUrl: (
    mediaPath: string,
    sessionKey: string,
  ) => Promise<string | null>;
  readonly resolveManagedHistoryImages: (
    messages: unknown[],
    sessionKey: string,
  ) => Promise<unknown[]>;
  readonly loadOlderHistoryPage: (sessionKey: string, cursor: string) => Promise<ChatHistoryPage>;
  readonly normalizeHistoryPage: (messages: unknown[], sessionKey: string) => Promise<unknown[]>;
  readonly findExpectedInitialHistoryIndex: (messages: readonly unknown[]) => number;
  readonly expectInitialHistory: boolean;
  readonly rememberHistoryPagination: (sessionKey: string) => void;
  readonly ensureTranscriptSessionIdentity: () => void;
  readonly historyLoadsInFlight: Set<string>;
  historyReadAbortController: AbortController | null;
  readonly syncMessageSessionSubscription: (
    sessionKey: string,
    options?: { propagateFailure?: boolean; signal?: AbortSignal },
  ) => Promise<boolean>;
  readonly historyReloadRequested: Set<string>;
  readonly immediateHistoryReloadRequested: Set<string>;
  readonly _snap: () => Record<string, unknown>;
  historyLoadSeq: number;
  readonly applyHistorySessionInfo: (sessionInfo: ChatHistorySnapshot['sessionInfo'], sessionKey: string) => void;
  readonly projectLocalCompactionStatus: (sessionKey: string, messages: unknown[]) => unknown[];
  readonly recordLoadedSessionMessageSeq: (
    sessionKey: string,
    sessionId: string | null,
    loadedSeq: number | null,
    resolvePendingCatchUp: boolean,
  ) => void;
  readonly hydrateActiveToolItemsFromHistory: (
    messages: unknown[],
    options?: ActiveToolHistoryOptions,
  ) => boolean;
  readonly publishActiveToolHistoryRepair: () => void;
  readonly applyInFlightRunSnapshot: (
    snapshot: InFlightRunSnapshot | undefined,
    sessionKey: string,
    sessionId: string | null,
    requestRunId: string | null,
    sessionInfo: ChatHistorySnapshot['sessionInfo'],
    requireExactOwner?: boolean,
  ) => void;
  readonly unconfirmedChatRunId: () => string | null;
  readonly rememberRunModel: (message: unknown, runId?: string | null, terminal?: boolean) => void;
  readonly localCompactionStatusBySession: Map<string, LocalCompactionStatus>;
  readonly deferredHistoryReloadAttempts: Map<string, number>;
  readonly hydrateCurrentSessionImages: (messages: unknown[], sessionKey: string) => void;
}

export function setCurrentSessionMessages(
  this: ChatControllerHistoryContext,
  messages: unknown[],
  options: { resetLoadedHistory?: boolean; preserveActiveTurn?: boolean } = {},
): void {
  if (options.resetLoadedHistory) {
    this.currentMessageHistory.reset(messages);
    const nextWindow = latestHistoryWindow(messages.length);
    this.state.chatMessages = messages;
    this.state.loadedMessageCount = messages.length;
    this.state.historyWindowStart = nextWindow.start;
    this.state.historyWindowEnd = nextWindow.end;
    this.state.visibleChatMessages = this.currentMessageHistory.slice(
      nextWindow.start,
      nextWindow.end,
    );
    this.state.transcript.persistedMessages = messages;
    if (!options.preserveActiveTurn) retireSettledActiveTurn(this.state.transcript, messages, true);
    this.cacheSessionMessages(this.state.sessionKey);
    return;
  }
  const previousMessages = this.state.chatMessages;
  if (this.currentMessageHistory.recentMessages !== previousMessages) {
    this.currentMessageHistory.reset(previousMessages);
  }
  const previousTotal = this.currentMessageHistory.length;
  const wasAtLatest = this.state.historyWindowEnd >= previousTotal;
  this.currentMessageHistory.replaceRecent(messages);
  const nextTotal = this.currentMessageHistory.length;
  const nextWindow = wasAtLatest
    ? latestHistoryWindow(nextTotal)
    : {
        start: Math.min(this.state.historyWindowStart, nextTotal),
        end: Math.min(this.state.historyWindowEnd, nextTotal),
      };
  this.state.chatMessages = messages;
  this.state.loadedMessageCount = nextTotal;
  this.state.historyWindowStart = nextWindow.start;
  this.state.historyWindowEnd = nextWindow.end;
  this.state.visibleChatMessages = this.currentMessageHistory.slice(
    nextWindow.start,
    nextWindow.end,
  );
  this.state.transcript.persistedMessages = messages;
  if (!options.preserveActiveTurn) retireSettledActiveTurn(this.state.transcript, messages, true);
  this.cacheSessionMessages(this.state.sessionKey);
}

function childrenByMissingToolParent(turn: AssistantTurn): Map<string, ToolItem> {
  const childrenByMissingParent = new Map<string, ToolItem>();
  for (const item of turn.items) {
    if (item.type !== 'tool' || item.runId !== turn.runId || turn.toolById.get(item.toolCallId) !== item) continue;
    const parentId = item.presentation?.parentToolCallId;
    if (parentId && parentId !== item.toolCallId &&
        !turn.toolById.has(parentId) && !childrenByMissingParent.has(parentId)) {
      childrenByMissingParent.set(parentId, item);
    }
  }
  return childrenByMissingParent;
}

function insertRecoveredToolParent(turn: AssistantTurn, tool: ToolItem, child: ToolItem): void {
  turn.items.splice(turn.items.indexOf(child), 0, tool);
  // Running-tool activity reads map insertion order. Keep the admitted child
  // more recent than the restored parent there as well as in the timeline.
  const entries = [...turn.toolById];
  const childIndex = entries.findIndex(([, value]) => value === child);
  entries.splice(childIndex, 0, [tool.toolCallId, tool]);
  turn.toolById = new Map(entries);
}

function readUniqueNativeToolCalls(messages: readonly unknown[], runId: string) {
  const calls = new Map<string, Record<string, unknown> | null>();
  for (const entry of messages) {
    if (isHiddenNativeMessage(entry)) continue;
    const message = unwrapToolMessage(entry);
    const marker = asToolRecord(asToolRecord(entry)?.__openclaw) ?? asToolRecord(message?.__openclaw);
    if (message?.role !== 'assistant' || !Array.isArray(message.content) ||
        !readNonBlankString(marker?.id) || readPositiveSafeInteger(marker?.seq) === null ||
        readExplicitMessageRunId(entry) !== runId) continue;
    for (const value of message.content) {
      const call = asToolRecord(value);
      if (!call || !isToolCallRecord(call)) continue;
      const id = readToolCallId(call);
      if (!id) continue;
      calls.set(id, calls.has(id) ? null : call);
    }
  }
  return calls;
}

/** Restore the caller of an admitted child when the bounded live snapshot omitted it. */
function restoreActiveToolParentsFromHistory(
  turn: AssistantTurn,
  childrenByMissingParent: ReadonlyMap<string, ToolItem>,
  calls: ReturnType<typeof readUniqueNativeToolCalls>,
  dependencies: TranscriptReducerDependencies,
): boolean {
  let changed = false;
  for (const [toolCallId, child] of childrenByMissingParent) {
    const call = calls.get(toolCallId);
    if (!call) continue;
    const input = readToolInput(call);
    const tool: ToolItem = {
      id: dependencies.createId('history-tool'),
      runId: turn.runId,
      type: 'tool',
      status: 'running',
      name: readToolName(call),
      toolCallId,
      ...(input !== undefined ? { input } : {}),
      presentation: readToolPresentation({ args: input }),
      // The explicit child places the invocation before it. Native frames
      // still confirm the sequence, and the result has independent ownership.
      firstSeq: child.firstSeq,
      lastSeq: child.firstSeq,
      startedAt: child.startedAt,
      updatedAt: child.startedAt,
      agentSequenceUnconfirmed: true,
    };
    insertRecoveredToolParent(turn, tool, child);
    changed = true;
  }
  return changed;
}

function readOwnedYieldReceipt(messages: readonly unknown[], toolCallId: string) {
  let source: Record<string, unknown> | undefined;
  let timestamp: number | null = null;
  for (const value of messages) {
    const message = unwrapToolMessage(value);
    if (!message) continue;
    const candidates = message.role !== 'custom'
      ? [message]
      : (Array.isArray(message.content) ? message.content : []).map(asToolRecord)
        .filter(block => block !== null && isToolResultType(block.type));
    for (const candidate of candidates) {
      if (!candidate || readToolCallId(candidate) !== toolCallId) continue;
      if (source) return; // Multiple native rows cannot prove which result belongs to the invocation.
      source = candidate;
      timestamp = messageTimestampMs(message);
    }
  }
  if (!source) return;
  const toolName = readToolName(source);
  if (toolName !== 'tool' && !isSessionsYieldTool(toolName)) return;
  const output = readToolOutput(source);
  if (readToolError(source, output).failed) return;
  const receipt = readSessionsYieldReceipt(output);
  if (receipt) return { receipt, timestamp };
}

function readOwnedResultMessages(messages: readonly unknown[], runId: string): unknown[] {
  return messages.filter(value => readExplicitMessageRunId(value) === runId &&
    readOpenClawMessageSeq(value) !== null && isNativeToolResultMessage(value));
}

function refineRetainedYieldFromHistory(
  this: ChatControllerHistoryContext,
  messages: readonly unknown[],
): void {
  const activity = this.state.runActivity;
  if (!activity?.yielded || activity.stage !== 'waiting-continuation' ||
      activity.continuation?.waitingForSubtasks) return;
  // Committed history may have already taken over the assistant reply. Only
  // project the reason on the retained pause, without restoring that live turn.
  const calls = readUniqueNativeToolCalls(messages, activity.runId);
  const results = readOwnedResultMessages(messages, activity.runId);
  const successful = [...calls].flatMap(([toolCallId, call]) => {
    if (!call || !isSessionsYieldTool(readToolName(call))) return [];
    const yieldReceipt = readOwnedYieldReceipt(results, toolCallId)?.receipt;
    if (yieldReceipt !== 'yielded' && yieldReceipt !== 'yielded-for-subtasks') return [];
    return [{ toolCallId, yieldReceipt }];
  });
  const boundCallId = activity.continuation?.toolCallId;
  const evidence = boundCallId
    ? successful.find(candidate => candidate.toolCallId === boundCallId)
    : successful.length === 1 && successful[0].toolCallId === [...calls.keys()].pop()
      ? successful[0] : undefined;
  if (evidence?.yieldReceipt !== 'yielded-for-subtasks') return;
  this.state.runActivity = { ...activity, continuation: {
    toolCallId: evidence.toolCallId, waitingForSubtasks: true,
  } };
}

export function hydrateActiveToolItemsFromHistory(
  this: ChatControllerHistoryContext,
  messages: unknown[],
  options: ActiveToolHistoryOptions = {},
): boolean {
  const activeTurn = this.state.transcript.activeTurn;
  if (!activeTurn) return false;

  const activeRunMessages = messages.filter(message => {
    const explicitRunId = readExplicitMessageRunId(message);
    return !explicitRunId || explicitRunId === activeTurn.runId;
  });
  const persistedTools = new Map<string, ToolItem>(
    projectPersistedTimeline(activeRunMessages as GatewayMessage[])
      .flatMap(item =>
        item.kind === 'process-summary'
          ? item.items.filter(process => process.type === 'tool')
          : item.kind === 'live-process' && item.item.type === 'tool'
            ? [item.item]
            : item.kind === 'progress-receipt'
              ? [item.item]
              : item.kind === 'question-presentation'
                ? [item.item]
                : [],
      )
      .map(tool => [tool.toolCallId, tool] as const),
  );
  const authoritativeSegmentsByToolId = precedingSegmentsByToolCallId(activeRunMessages);
  const authoritativeToolResultIds = toolResultCallIds(activeRunMessages);
  const ownedResultMessages = readOwnedResultMessages(activeRunMessages, activeTurn.runId);
  const ownedToolResults = toolResultCallIds(ownedResultMessages);
  const childByMissingParent = childrenByMissingToolParent(activeTurn);
  let nativeCalls: ReturnType<typeof readUniqueNativeToolCalls> | undefined;
  const readNativeCalls = () => (nativeCalls ??= readUniqueNativeToolCalls(activeRunMessages, activeTurn.runId));
  const repairsYieldedTurn = activeTurn.status === 'final' && this.state.runActivity?.yielded === true &&
    this.state.runActivity.runId === activeTurn.runId;
  const ownedImageSequences = new Set(activeRunMessages.flatMap(message => {
    const runId = options.backfillMissingToolsFromAppend
      ? options.committedImageRunId
      : readExplicitMessageRunId(message);
    const seq = readOpenClawMessageSeq(message);
    return runId === activeTurn.runId && seq !== null ? [seq] : [];
  }));
  let changed = false;
  for (const [toolCallId, persistedTool] of persistedTools) {
    const hasOwnedResult = ownedToolResults.has(toolCallId);
    const persistedImages = persistedTool.presentation?.imageArtifacts;
    const imageArtifacts = authoritativeToolResultIds.has(toolCallId) &&
      persistedImages?.every(image => image.messageSeq !== undefined && ownedImageSequences.has(image.messageSeq))
      ? persistedImages
      : undefined;
    let liveTool = activeTurn.toolById.get(toolCallId);
    if (!liveTool) {
      const child = childByMissingParent.get(toolCallId);
      if (child && readNativeCalls().get(toolCallId) === null) continue;
      const timestampMatchesActiveTurn =
        persistedTool.startedAt > 0 && persistedTool.startedAt >= activeTurn.startedAt;
      const canBackfillMissingTool =
        hasOwnedResult || options.backfillMissingToolsFromAppend === true ||
        (options.backfillMissingSessionsYield === true && isSessionsYieldTool(persistedTool.name));
      if (
        !canBackfillMissingTool ||
        (!(activeTurn.status === 'running' && this.state.chatSending) && !(repairsYieldedTurn && hasOwnedResult)) ||
        (!hasOwnedResult && !timestampMatchesActiveTurn)
      ) {
        continue;
      }
      const now = this.transcriptDependencies.now();
      const startedAt = persistedTool.startedAt > 0 ? persistedTool.startedAt : now;
      liveTool = {
        ...persistedTool,
        ...(persistedImages && !imageArtifacts
          ? { presentation: { ...persistedTool.presentation, imageArtifacts: undefined } }
          : {}),
        id: this.transcriptDependencies.createId('history-tool'),
        runId: activeTurn.runId,
        firstSeq: activeTurn.lastAgentSeq,
        lastSeq: activeTurn.lastAgentSeq,
        startedAt,
        updatedAt: Math.max(startedAt, persistedTool.updatedAt || now),
        ...(!child ? { agentSequencePending: true } : {}),
        agentSequenceUnconfirmed: true,
      };
      // A transcript append can beat the corresponding Thinking and Tool
      // Agent frames across their independent delivery paths. Every restored
      // Tool starts as a live-tail boundary, even when the first observed row
      // is already terminal; terminal evidence below releases it immediately.
      if (child) insertRecoveredToolParent(activeTurn, liveTool, child);
      else {
        activeTurn.items.push(liveTool);
        activeTurn.toolById.set(toolCallId, liveTool);
      }
      changed = true;
    }
    if (hasOwnedResult && liveTool.yieldReceipt === undefined && isSessionsYieldTool(liveTool.name)) {
      const receipt = readOwnedYieldReceipt(ownedResultMessages, toolCallId);
      if (receipt) {
        liveTool.yieldReceipt = receipt.receipt;
        if (receipt.timestamp !== null) liveTool.yieldReceiptAt = receipt.timestamp;
        changed = true;
      }
    }
    const authoritativeSegments = authoritativeSegmentsByToolId.get(toolCallId);
    if (authoritativeSegments) {
      changed =
        hydrateToolPrecedingSegments(
          activeTurn,
          liveTool,
          authoritativeSegments,
          activeTurn.lastAgentSeq,
          persistedTool.updatedAt || this.transcriptDependencies.now(),
          this.transcriptDependencies,
        ) || changed;
    }
    if (liveTool.input === undefined && persistedTool.input !== undefined) {
      liveTool.input = persistedTool.input;
      changed = true;
    }
    const canApplyPersistedTerminalStatus =
      persistedTool.status !== 'running' &&
      (!isSessionsYieldTool(liveTool.name) ||
        hasToolResultPayload(persistedTool) ||
        persistedTool.status !== 'completed');
    const confirmsYieldedToolResult = hasOwnedResult && canApplyPersistedTerminalStatus &&
      liveTool.completionInferredAtYield === true;
    if ((liveTool.output === undefined || confirmsYieldedToolResult) && persistedTool.output !== undefined) {
      liveTool.output = persistedTool.output;
      changed = true;
    }
    if ((liveTool.error === undefined || confirmsYieldedToolResult) && persistedTool.error !== undefined) {
      liveTool.error = persistedTool.error;
      changed = true;
    }
    const parentToolCallId = persistedTool.presentation?.parentToolCallId;
    if (hasOwnedResult && parentToolCallId && !liveTool.presentation?.parentToolCallId) {
      liveTool.presentation = { ...liveTool.presentation, parentToolCallId };
      changed = true;
    }
    if (
      !liveTool.presentation?.questionResult &&
      persistedTool.status === 'completed' &&
      persistedTool.presentation?.questionResult
    ) {
      liveTool.presentation = {
        ...liveTool.presentation,
        questionResult: persistedTool.presentation.questionResult,
      };
      changed = true;
    }
    const liveImages = liveTool.presentation?.imageArtifacts;
    if (imageArtifacts &&
        (liveImages?.length !== imageArtifacts.length || imageArtifacts.some((image, index) => {
          const live = liveImages[index];
          return image.id !== live.id || image.messageSeq !== live.messageSeq ||
            image.mimeType !== live.mimeType || image.label !== live.label;
        }))) {
      liveTool.presentation = { ...liveTool.presentation, imageArtifacts };
      changed = true;
    }
    if (liveTool.agentSequenceUnconfirmed === true && authoritativeToolResultIds.has(toolCallId)) {
      const completedAt = persistedTool.updatedAt || persistedTool.startedAt;
      if (liveTool.historyCompletedAt !== completedAt) {
        liveTool.historyCompletedAt = completedAt;
        changed = true;
      }
    }
    if (
      liveTool.agentSequencePending === true &&
      (authoritativeToolResultIds.has(toolCallId) || canApplyPersistedTerminalStatus)
    ) {
      changed =
        confirmRecoveredToolSequence(
          activeTurn,
          liveTool,
          activeTurn.lastAgentSeq,
          persistedTool.updatedAt || this.transcriptDependencies.now(),
          'history',
        ) || changed;
    }
    if (confirmsYieldedToolResult || (liveTool.status === 'running' && canApplyPersistedTerminalStatus)) {
      liveTool.status = persistedTool.status;
      delete liveTool.completionInferredAtYield;
      changed = true;
    }
  }
  if (activeTurn.status === 'running') {
    const missingParents = childrenByMissingToolParent(activeTurn);
    if (missingParents.size) {
      changed = restoreActiveToolParentsFromHistory(
        activeTurn, missingParents, readNativeCalls(), this.transcriptDependencies,
      ) || changed;
    }
  }
  if (changed) this.state.transcript.revision += 1;
  return changed;
}

export function publishActiveToolHistoryRepair(
  this: ChatControllerHistoryContext,
  newerOwnedAppend?: unknown,
): void {
  const activeTurn = this.state.transcript.activeTurn;
  if (!activeTurn) return;
  const { stage, progress } = readRunningToolActivity(activeTurn.toolById);
  // A background tool repair must not rewind a newer Thinking/Content stage.
  const activity = this.state.runActivity;
  const currentStage = activity?.stage;
  const preservesLiveStage = currentStage === 'thinking' || currentStage === 'responding' ||
    currentStage === 'retrying' || (stage === 'waiting-continuation' && (
      currentStage === 'starting-model' || currentStage === 'receiving-model' ||
      currentStage === 'generating-tool-input' || currentStage === 'preparing-tool'
    ));
  const appendedMessage = unwrapToolMessage(newerOwnedAppend);
  const resumesTentativeYield = !activity?.yielded && progress?.kind === 'tool' &&
    appendedMessage?.role === 'assistant' && Array.isArray(appendedMessage.content) &&
    appendedMessage.content.some(value => {
      const block = asToolRecord(value);
      return block && isToolCallRecord(block) && readToolCallId(block) === progress.toolCallId;
    });
  if (currentStage !== 'waiting-continuation' || resumesTentativeYield) {
    this.updateRunActivity(activeTurn.runId, stage !== 'running-tool' && preservesLiveStage ? currentStage : stage);
  } else {
    this.state.runActivity = refineRunContinuation(activity, activeTurn);
  }
  // Tool starts and terminal history rows must bypass streaming throttling
  // so the repaired card and its waiting status change appear together.
  this.notifyStream('terminal');
}

export function applyHistoryWindow(
  this: ChatControllerHistoryContext,
  window: { start: number; end: number },
): boolean {
  if (
    window.start === this.state.historyWindowStart &&
    window.end === this.state.historyWindowEnd
  ) {
    return false;
  }
  this.state.historyWindowStart = window.start;
  this.state.historyWindowEnd = window.end;
  this.state.visibleChatMessages = this.currentMessageHistory.slice(window.start, window.end);
  this.state.transcript.revision += 1;
  this.notify();
  return true;
}

export function rememberHistoryPagination(
  this: ChatControllerHistoryContext,
  sessionKey: string,
): void {
  if (!sessionKey || this.state.localPlaceholder) return;
  this.historyPaginationBySession.set(sessionKey, {
    hasMore: this.state.historyHasMore,
    nextCursor: this.state.historyNextCursor,
    advanced: this.historyPaginationAdvanced,
  });
}

export function restoreHistoryPagination(
  this: ChatControllerHistoryContext,
  sessionKey: string,
): void {
  const cached = this.state.localPlaceholder ? undefined : this.historyPaginationBySession.get(sessionKey);
  this.historyPaginationAdvanced = cached?.advanced ?? false;
  this.state.historyHasMore = cached?.hasMore ?? false;
  this.state.historyNextCursor = cached?.nextCursor ?? null;
}

export function resetHistoryPagination(
  this: ChatControllerHistoryContext,
  sessionKey: string,
): void {
  this.historyPaginationAdvanced = false;
  this.state.olderHistory = { status: OlderHistoryStatus.Idle };
  this.state.historyHasMore = false;
  this.state.historyNextCursor = null;
  if (sessionKey) this.historyPaginationBySession.delete(sessionKey);
}

export async function showOlderHistory(this: ChatControllerHistoryContext): Promise<boolean> {
  const shifted = shiftHistoryWindowOlder(
    {
      start: this.state.historyWindowStart,
      end: this.state.historyWindowEnd,
    },
    this.currentMessageHistory.length,
  );
  if (this.applyHistoryWindow(shifted)) return true;
  return this.loadOlderHistory();
}

export function showNewerHistory(this: ChatControllerHistoryContext): boolean {
  this.newerHistoryNavigationRevision += 1;
  return this.applyHistoryWindow(
    shiftHistoryWindowNewer(
      {
        start: this.state.historyWindowStart,
        end: this.state.historyWindowEnd,
      },
      this.currentMessageHistory.length,
    ),
  );
}

export function showLatestHistory(this: ChatControllerHistoryContext): boolean {
  this.newerHistoryNavigationRevision += 1;
  return this.applyHistoryWindow(latestHistoryWindow(this.currentMessageHistory.length));
}

/** Explicit source navigation jumps once; wheel traversal still uses overlapping steps. */
export function showHistoryEntry(this: ChatControllerHistoryContext, entryId: string): boolean {
  const normalizedEntryId = entryId.trim();
  if (!normalizedEntryId) return false;
  const index = this.currentMessageHistory.toArray().findIndex(message => {
    const marker = asRecord(asRecord(message)?.__openclaw);
    return marker?.id === normalizedEntryId;
  });
  if (index < 0) return false;
  this.newerHistoryNavigationRevision += 1;
  if (index >= this.state.historyWindowStart && index < this.state.historyWindowEnd) return true;
  const count = this.currentMessageHistory.length;
  const start = Math.min(index, Math.max(0, count - HISTORY_RENDER_WINDOW_SIZE));
  this.applyHistoryWindow({ start, end: Math.min(count, start + HISTORY_RENDER_WINDOW_SIZE) });
  return true;
}

export function getLoadedMessages(this: ChatControllerHistoryContext): unknown[] {
  return this.currentMessageHistory.toArray();
}

export class RecordingRewindUnavailableError extends Error {
  constructor() {
    super('Recording details are unavailable for this network-only message');
  }
}

export async function rewindToUserMessage(
  this: ChatControllerHistoryContext,
  entryId: string,
  recordingEdit?: {
    editedText?: string;
    prepare: (recording: BrowserRecordingDraft) => Promise<BrowserRecordingDraft>;
  },
): Promise<RewindEditorDraft> {
  const normalizedEntryId = entryId.trim();
  const client = this.state.client;
  if (!normalizedEntryId) throw new Error('A persisted user message is required');
  if (!client || !this.state.connected) throw new Error('OpenClaw gateway is not connected');
  if (
    this.state.chatSending ||
    this.state.compactionInFlight ||
    this.state.chatLoading ||
    this.state.historyLoadingOlder ||
    this.state.pendingUserMessage !== null
  ) {
    throw new Error('Wait for the current session activity to finish');
  }

  const persistedMessages = this.currentMessageHistory.toArray() as GatewayMessage[];
  const latestUser = (() => {
    const messages = persistedMessages;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role?.toLowerCase() !== 'user') continue;
      const marker = message.__openclaw;
      if (marker?.kind === 'pending-send') return null;
      const id = typeof marker?.id === 'string' ? marker.id.trim() : '';
      return id ? { id, message } : null;
    }
    return null;
  })();
  if (latestUser?.id !== normalizedEntryId) {
    throw new Error('Only the latest persisted user message can be updated');
  }
  if (!isEntryAfterLatestReset(persistedMessages, normalizedEntryId)) {
    throw new Error('Messages before the latest reset cannot be updated');
  }

  const sessionKey = this.state.sessionKey;
  const described = await client.request<{ session?: { goal?: unknown } | null }>(
    'sessions.describe',
    { key: sessionKey },
  );
  if (described.session?.goal !== undefined && described.session.goal !== null) {
    throw new Error('Messages cannot be updated while the session has a Goal');
  }
  const sessionId = this.state.currentSessionId;
  const historyGeneration = this.state.transcript.historyGeneration;
  const clientGeneration = client.generation;
  this.state.chatLoading = true;
  this.notify();
  try {
    const content = recordingEdit ? normalizeMessage(latestUser.message).content : [];
    const recording = content.find(item => item.type === 'browser_recording');
    if (recordingEdit && recording?.type === 'browser_recording') {
      const prepared = await recordingEdit.prepare({ ...recording.recording, id: normalizedEntryId });
      if (
        this.state.client !== client || client.generation !== clientGeneration ||
        this.state.sessionKey !== sessionKey || this.state.currentSessionId !== sessionId ||
        this.state.transcript.historyGeneration !== historyGeneration || this.state.chatSending
      ) throw new Error('The message submission context changed');
      const hasText = recordingEdit.editedText === undefined
        ? content.some(item => item.type === 'text' && !!item.text?.trim())
        : !!recordingEdit.editedText.trim();
      const hasAttachment = content.some(item => item.type === 'attachment');
      if (!prepared.steps.length && !readRecordingFileReference(prepared.recordingRef) &&
          !hasText && !hasAttachment) {
        // No replacement can be sent. Keep the original native message intact.
        throw new RecordingRewindUnavailableError();
      }
    }
    const result = await client.request<{
      editorText?: unknown;
      editorAttachments?: Array<{ mimeType?: unknown; data?: unknown }>;
    }>('sessions.rewind', { sessionKey, entryId: normalizedEntryId });
    const draft = parseEditorDraftPayload(result.editorText, result.editorAttachments);
    if (this.state.sessionKey !== sessionKey) {
      this.chatMessagesBySession.delete(sessionKey);
      this.historySourceBySession.delete(sessionKey);
      this.historyPaginationBySession.delete(sessionKey);
      this.displayedHistoryLeafBySession.delete(normalizeTranscriptSessionKey(sessionKey));
      return draft;
    }

    this.historyPagingGeneration += 1;
    this.resetHistoryPagination(sessionKey);
    this.displayedHistoryLeafBySession.delete(normalizeTranscriptSessionKey(sessionKey));
    this.resetTranscriptForSession(sessionKey, this.state.currentSessionId ?? sessionId, false);
    this.setCurrentSessionMessages([], { resetLoadedHistory: true });
    this.state.pendingUserMessage = null;
    this.state.lastError = null;
    this.state.chatLoading = false;
    this.notify();

    try {
      const loaded = await this.loadHistory();
      if (!loaded && this.state.sessionKey === sessionKey) {
        this.scheduleDeferredHistoryReload(sessionKey, 'rewind-reload-failed');
      }
    } catch {
      if (this.state.sessionKey === sessionKey) {
        this.scheduleDeferredHistoryReload(sessionKey, 'rewind-reload-failed');
      }
    }
    return draft;
  } finally {
    if (this.state.sessionKey === sessionKey && this.state.chatLoading) {
      this.state.chatLoading = false;
      this.notify();
    }
  }
}

const screenshotMarkdown = new MarkdownIt();
const validateScreenshotMarkdownLink = screenshotMarkdown.validateLink.bind(screenshotMarkdown);
screenshotMarkdown.validateLink = source =>
  parseStagedBrowserScreenshotSource(source) !== null || validateScreenshotMarkdownLink(source);

function stagedScreenshotsInAssistantMarkdown(
  content: unknown[],
  existingSources: readonly string[],
): Array<{ path: string; fileName: string; kind: 'image' }> {
  const text = content.flatMap(block => {
    const value = asRecord(block);
    return value?.type === 'text' && typeof value.text === 'string' ? [value.text] : [];
  }).join('\n');
  if (!text.includes('embedded-browser-screenshot---')) return [];
  const existing = new Set(existingSources.map(parseStagedBrowserScreenshotSource));
  const screenshots = [];
  for (const block of screenshotMarkdown.parse(text, {})) {
    for (const token of block.children ?? []) {
      if (token.type !== 'image') continue;
      const path = token.attrGet('src');
      const decoded = parseStagedBrowserScreenshotSource(path);
      if (!path || !decoded || existing.has(decoded)) continue;
      existing.add(decoded);
      screenshots.push({
        path,
        fileName: token.content.trim() || decoded.slice(decoded.lastIndexOf('/') + 1),
        kind: 'image' as const,
      });
    }
  }
  return screenshots;
}

export async function resolveTranscriptImageUrl(
  this: ChatControllerHistoryContext,
  mediaPath: string,
  sessionKey: string,
): Promise<string | null> {
  const trimmedPath = mediaPath.trim();
  if (/^(?:data|blob|https?):/iu.test(trimmedPath)) return trimmedPath;

  const gatewayImage = /^media:\/\/inbound\/[^/?#]+$/iu.test(trimmedPath) ||
    parseStagedBrowserScreenshotSource(trimmedPath) !== null;
  const cacheKey = gatewayImage ? `${sessionKey}\0${trimmedPath}` : trimmedPath;
  const cached = this.transcriptImageCache.get(cacheKey);
  if (cached) return cached;

  const pending = (async () => {
    if (this.transcriptImageReadsActive >= 4) {
      await new Promise<void>(resolve => this.transcriptImageReadWaiters.push(resolve));
    }
    this.transcriptImageReadsActive += 1;
    try {
      if (gatewayImage) {
        const result = await window.electron.openclaw.engine.readAssistantMediaDataUrl({
          source: trimmedPath,
          sessionKey,
        });
        return result.success ? result.dataUrl : null;
      }
      const dialog = (
        window as unknown as {
          electron?: {
            dialog?: {
              readFileAsDataUrl?: (path: string) => Promise<{ success: boolean; dataUrl?: string }>;
            };
          };
        }
      ).electron?.dialog;
      const result = await dialog?.readFileAsDataUrl?.(trimmedPath);
      return result?.success && result.dataUrl ? result.dataUrl : null;
    } catch (error) {
      console.warn('[ChatCtrl] Failed to load transcript image', error);
      return null;
    } finally {
      this.transcriptImageReadsActive -= 1;
      this.transcriptImageReadWaiters.shift()?.();
    }
  })();

  this.transcriptImageCache.set(cacheKey, pending);
  void pending.then(value => {
    if (value === null && this.transcriptImageCache.get(cacheKey) === pending) {
      this.transcriptImageCache.delete(cacheKey);
    }
  });
  if (this.transcriptImageCache.size > 64) {
    const oldestPath = this.transcriptImageCache.keys().next().value;
    if (typeof oldestPath === 'string') this.transcriptImageCache.delete(oldestPath);
  }
  return pending;
}

export async function resolveManagedHistoryImages(
  this: ChatControllerHistoryContext,
  messages: unknown[],
  sessionKey: string,
): Promise<unknown[]> {
  return Promise.all(
    messages.map(async message => {
      const record = asRecord(message);
      if (!record) return message;
      // The normalizer replaces managed copies with these original delivery
      // paths. Hydrating the copies first would erase their outgoing identity.
      const usesOriginalDeliveryPaths =
        record.role === 'assistant' && assistantMediaUrls(record).length > 0;
      const originalContent = Array.isArray(record.content)
        ? record.content
        : typeof record.content === 'string'
          ? [{ type: 'text', text: record.content }]
          : [];
      const content = await Promise.all(
        originalContent.map(async value => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
          const block = value as Record<string, unknown>;
          const source = typeof block.url === 'string' ? block.url : '';
          if (
            usesOriginalDeliveryPaths ||
            block.type !== 'image' ||
            !source.startsWith('/api/chat/media/outgoing/')
          ) {
            return value;
          }
          try {
            const result = await window.electron.openclaw.engine.readAssistantMediaDataUrl({
              source,
              sessionKey,
            });
            return result.success ? { ...block, url: result.dataUrl } : value;
          } catch (error) {
            console.warn('[ChatCtrl] Failed to load managed outgoing image', error);
            return value;
          }
        }),
      );
      const media = getTranscriptMedia(record);
      if (record.role === 'assistant') {
        media.push(...stagedScreenshotsInAssistantMarkdown(
          originalContent, [...assistantMediaUrls(record), ...media.map(item => item.path)],
        ));
      }
      const transcriptImages = await Promise.all(
        media.map(async media => {
          if (!isTranscriptImage(media)) return null;
          try {
            const imageUrl = await this.resolveTranscriptImageUrl(media.path, sessionKey);
            if (!imageUrl) return null;
            return {
              type: 'image',
              url: imageUrl,
              alt: media.fileName || media.path.split(/[\\/]/).pop() || 'Image',
              ...(media.mimeType ? { mimeType: media.mimeType } : {}),
            };
          } catch (error) {
            console.warn('[ChatCtrl] Failed to load transcript image', error);
            return null;
          }
        }),
      );
      const imageBlocks = transcriptImages.filter(
        (value): value is NonNullable<typeof value> => value !== null,
      );
      const existingImageUrlCounts = new Map<string, number>();
      for (const url of content
        .map(getContentImageUrl)
        .filter((value): value is string => value !== null)) {
        const identity = getImageUrlIdentity(url);
        existingImageUrlCounts.set(identity, (existingImageUrlCounts.get(identity) ?? 0) + 1);
      }
      const uniqueImageBlocks = imageBlocks.filter(block => {
        const identity = getImageUrlIdentity(block.url);
        const existingCount = existingImageUrlCounts.get(identity) ?? 0;
        if (existingCount > 0) {
          existingImageUrlCounts.set(identity, existingCount - 1);
          return false;
        }
        return true;
      });
      if (uniqueImageBlocks.length === 0 && !Array.isArray(record.content)) return message;
      return { ...record, content: [...content, ...uniqueImageBlocks] };
    }),
  );
}

export function hydrateCurrentSessionImages(
  this: ChatControllerHistoryContext,
  messages: unknown[],
  sessionKey: string,
): void {
  void this.resolveManagedHistoryImages(messages, sessionKey).then(resolvedMessages => {
    if (this.state.sessionKey !== sessionKey || this.state.chatMessages !== messages) return;
    this.setCurrentSessionMessages(resolvedMessages, { preserveActiveTurn: true });
    this.notify();
  });
}

export async function loadOlderHistoryPage(
  this: ChatControllerHistoryContext,
  sessionKey: string,
  cursor: string,
): Promise<ChatHistoryPage> {
  const client = this.state.client;
  if (!client) throw new Error('OpenClaw Gateway is not connected');
  const sessionId = this.state.transcript.sessionId;
  const offset = decodeHistoryOffsetCursor(cursor);
  const result = await client.request<ChatHistorySnapshot>('chat.history', {
    sessionKey,
    limit: CHAT_HISTORY_OLDER_PAGE_LIMIT,
    maxChars: CHAT_HISTORY_MAX_CHARS,
    offset,
  });
  const returnedSessionId = normalizeSessionId(result?.sessionId ?? result?.sessionInfo?.sessionId);
  if (sessionId && returnedSessionId && returnedSessionId !== sessionId) {
    throw new Error('OpenClaw chat.history returned an older page for a different session');
  }
  const page = parseChatHistoryPage(result);
  if (page.nextCursor && decodeHistoryOffsetCursor(page.nextCursor) <= offset) {
    throw new Error('OpenClaw chat.history returned a non-advancing cursor');
  }
  return page;
}

export async function normalizeHistoryPage(
  this: ChatControllerHistoryContext,
  messages: unknown[],
  sessionKey: string,
): Promise<unknown[]> {
  const projected = projectGatewayHistoryForDisplay(messages);
  const client = this.state.client;
  const historyGeneration = this.state.transcript.historyGeneration;
  const pagingGeneration = this.historyPagingGeneration;
  const isCurrent = () =>
    this.state.client === client &&
    this.state.connected &&
    this.state.sessionKey === sessionKey &&
    this.state.transcript.historyGeneration === historyGeneration &&
    this.historyPagingGeneration === pagingGeneration;
  const hydratedFullMessages = client
    ? await hydrateTruncatedHistoryMessages(
        client,
        projected,
        sessionKey,
        isCurrent,
        this.state.currentSessionId,
      )
    : projected;
  if (!isCurrent()) return projected;
  const normalized = await hydrateGatewayHistoryForDisplay(hydratedFullMessages, {
    sessionKey,
    sessionId: this.state.transcript.sessionId,
    lastError: this.state.lastError,
    includeFailedRunOverlays: false,
    includeInterruptedOverlays: false,
  });
  return this.resolveManagedHistoryImages(normalized, sessionKey);
}

export async function loadOlderHistory(this: ChatControllerHistoryContext): Promise<boolean> {
  const sessionKey = this.state.sessionKey;
  const initialCursor = this.state.historyNextCursor;
  if (!initialCursor || this.state.localPlaceholder || !sessionKey || !this.state.connected || this.state.historyLoadingOlder) {
    return false;
  }

  const historyGeneration = this.state.transcript.historyGeneration;
  const sessionId = this.state.transcript.sessionId;
  const pagingGeneration = this.historyPagingGeneration;
  const requestedWindow = {
    start: this.state.historyWindowStart,
    end: this.state.historyWindowEnd,
  };
  const requestedNewerNavigationRevision = this.newerHistoryNavigationRevision;
  let cursor = initialCursor;
  let outcome: OlderHistoryStatus = OlderHistoryStatus.Idle;
  const request = { status: OlderHistoryStatus.Loading };
  const isCurrent = () => this.state.olderHistory === request &&
    this.state.sessionKey === sessionKey &&
    this.state.transcript.historyGeneration === historyGeneration &&
    this.state.transcript.sessionId === sessionId &&
    this.historyPagingGeneration === pagingGeneration;
  this.state.olderHistory = request;
  this.notify();
  try {
    while (true) {
      const page = await this.loadOlderHistoryPage(sessionKey, cursor);
      if (!isCurrent()) return false;
      const normalized = await this.normalizeHistoryPage(page.messages, sessionKey);
      if (!isCurrent()) return false;
      this.historyPaginationAdvanced = true;
      const subagentTaskPageIndex = this.findExpectedInitialHistoryIndex(normalized);
      if (this.expectInitialHistory && subagentTaskPageIndex >= 0) {
        const taskBoundedPage = normalized.slice(subagentTaskPageIndex);
        this.currentMessageHistory.prepend(taskBoundedPage);
        const boundedHistory = this.currentMessageHistory.toArray();
        const messages = this.state.chatSending
          ? sliceActiveSubagentHistoryPrefix(boundedHistory)
          : boundedHistory;
        this.state.transcript.historySource = 'gateway';
        this.state.historyHasMore = false;
        this.state.historyNextCursor = null;
        this.rememberHistoryPagination(sessionKey);
        this.setCurrentSessionMessages(messages, { resetLoadedHistory: true });
        this.state.initialHistoryReady = true;
        this.state.transcript.revision += 1;
        return true;
      }
      const { addedCount, hydratedExisting } = this.currentMessageHistory.prepend(normalized);
      this.state.historyHasMore = page.hasMore;
      this.state.historyNextCursor = page.nextCursor;
      this.rememberHistoryPagination(sessionKey);
      if (hydratedExisting) {
        const recent = this.currentMessageHistory.recentMessages;
        if (recent !== this.state.chatMessages) {
          this.state.chatMessages = recent;
          this.state.transcript.persistedMessages = recent;
          this.hydrateCurrentSessionImages(recent, sessionKey);
        }
        this.state.visibleChatMessages = this.currentMessageHistory.slice(
          this.state.historyWindowStart + addedCount,
          this.state.historyWindowEnd + addedCount,
        );
        if (addedCount === 0) {
          this.state.transcript.revision += 1;
          if (this.state.historyHasMore) this.notify();
        }
      }
      if (addedCount === 0) {
        if (!page.nextCursor) return false;
        cursor = page.nextCursor;
        continue;
      }

      this.state.loadedMessageCount = this.currentMessageHistory.length;
      const shouldShiftRequestedWindowOlder =
        this.state.historyWindowStart === requestedWindow.start &&
        this.state.historyWindowEnd === requestedWindow.end &&
        this.newerHistoryNavigationRevision === requestedNewerNavigationRevision;
      const preservedWindow = {
        start: this.state.historyWindowStart + addedCount,
        end: this.state.historyWindowEnd + addedCount,
      };
      this.state.historyWindowStart = preservedWindow.start;
      this.state.historyWindowEnd = preservedWindow.end;
      this.applyHistoryWindow(
        shouldShiftRequestedWindowOlder
          ? shiftHistoryWindowOlder(preservedWindow, this.currentMessageHistory.length)
          : preservedWindow,
      );
      this.state.transcript.revision += 1;
      outcome = OlderHistoryStatus.Loaded;
      return true;
    }
  } catch (error) {
    if (!isCurrent()) return false;
    outcome = OlderHistoryStatus.Failed;
    debugLog('[ChatCtrl] older history page unavailable', {
      sessionKey,
      cursor,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  } finally {
    if (this.state.olderHistory === request) {
      this.state.olderHistory = { status: outcome };
      this.notify();
    }
  }
}

export async function loadHistory(
  this: ChatControllerHistoryContext,
  queueIfBusy = false,
  options: {
    preferStartup?: boolean;
    reconcileSuspended?: boolean;
    backfillActiveSessionsYield?: boolean;
    expectedCompactionSuccessor?: { previousSessionId: string; sessionId: string };
  } = {},
): Promise<boolean> {
  const client = this.state.client;
  if (!client || !this.state.connected || this.state.localPlaceholder) return false;

  const sessionKey = this.state.sessionKey;
  this.ensureTranscriptSessionIdentity();
  const expectedSuccessor = options.expectedCompactionSuccessor;
  if (
    expectedSuccessor &&
    this.state.transcript.sessionId !== expectedSuccessor.previousSessionId
  ) {
    return false;
  }
  if (this.historyLoadsInFlight.has(sessionKey)) {
    if (queueIfBusy) {
      this.historyReloadRequested.add(sessionKey);
      this.immediateHistoryReloadRequested.add(sessionKey);
    }
    debugLog('[ChatCtrl] loadHistory SKIP busy', {
      sessionKey,
      queueIfBusy,
      queued: this.historyReloadRequested.has(sessionKey),
      inFlightSessions: [...this.historyLoadsInFlight],
      ...this._snap(),
    });
    return false;
  }
  let pagingGeneration = ++this.historyPagingGeneration;
  const loadSeq = ++this.historyLoadSeq;
  let transcriptHistoryGeneration = this.state.transcript.historyGeneration;
  const clientGeneration = client.generation;
  const readController = new AbortController();
  this.historyReadAbortController = readController;
  let sawPreparationPending = false;
  this.state.historyPreparationTimedOut = false;
  let requestedSessionId = this.state.transcript.sessionId;
  const readIsCurrent = () => this.state.client === client && client.generation === clientGeneration &&
    this.state.connected && this.state.sessionKey === sessionKey &&
    this.historyPagingGeneration === pagingGeneration &&
    this.state.transcript.historyGeneration === transcriptHistoryGeneration;
  this.historyLoadsInFlight.add(sessionKey);
  const previousMessages = this.state.chatMessages;
  const requestRunId = this.state.chatRunId;
  let pendingInputReadVersion = 0;
  const requestTranscriptRevision = this.state.transcript.revision;
  debugLog('[ChatCtrl] loadHistory START', {
    seq: loadSeq,
    sessionKey,
    chatSending: this.state.chatSending,
    pendingUserMsg: !!this.state.pendingUserMessage,
    chatRunId: this.state.chatRunId,
    previousSummary: summarizeHistoryForDebug(previousMessages),
    currentSummary: summarizeHistoryForDebug(this.state.chatMessages),
  });
  this.state.chatLoading = true;
  this.notify();

  try {
    // The UI and Gateway ship at the same OpenClaw version. One native RPC
    // owns both the recent page and its offset cursor; no REST/IPC fallback or
    // second independently timed snapshot is needed.
    const method = options.preferStartup ? 'chat.startup' : 'chat.history';
    const result = await readHistoryAfterPreparation<ChatHistorySnapshot>({
      sessionKey,
      controller: readController,
      isCurrent: readIsCurrent,
      read: async signal => {
        if (sawPreparationPending) {
          const subscribed = await this.syncMessageSessionSubscription(sessionKey, {
            propagateFailure: true, signal,
          });
          if (!subscribed) throw new DOMException('History subscription owner changed', 'AbortError');
        }
        signal.throwIfAborted();
        if (!readIsCurrent()) throw new DOMException('History owner changed', 'AbortError');
        if (sawPreparationPending) {
          // This subscribed snapshot covers notifications queued before dispatch.
          this.clearDeferredHistoryReload();
          this.historyReloadRequested.delete(sessionKey);
          this.immediateHistoryReloadRequested.delete(sessionKey);
        }
        pendingInputReadVersion = beginNativePendingInputRead();
        return client.request<ChatHistorySnapshot>(method, {
          sessionKey, limit: CHAT_HISTORY_INITIAL_LIMIT, maxChars: CHAT_HISTORY_MAX_CHARS,
        }, { signal });
      },
      onPending: () => {
        sawPreparationPending = true;
        this.state.historyPreparationPending = true;
        this.state.historyReadFailed = false;
        this.state.initialHistoryReady = false;
        this.state.lastError = null;
        this.notify();
      },
    });
    if (!readIsCurrent()) return false;
    // A current native snapshot ends preparation even when later reconciliation
    // deliberately declines to apply this page. It does not establish UI readiness.
    this.state.historyPreparationPending = false;
    const pagedHistory = parseChatHistoryPage(result);
    debugLog('[ChatCtrl] loadHistory RPC OK', {
      seq: loadSeq,
      method,
      sessionKey,
      rpcCount: pagedHistory.messages.length,
      rpcSessionId: result?.sessionId ?? null,
      rpcSummary: summarizeHistoryForDebug(pagedHistory.messages),
    });

    if (
      this.state.sessionKey !== sessionKey ||
      this.state.client !== client ||
      client.generation !== clientGeneration ||
      !this.state.connected ||
      this.historyPagingGeneration !== pagingGeneration ||
      this.state.transcript.historyGeneration !== transcriptHistoryGeneration
    ) {
      debugLog('[ChatCtrl] loadHistory ABORT identity changed after RPC', {
        seq: loadSeq,
        requestedSessionKey: sessionKey,
        currentSessionKey: this.state.sessionKey,
      });
      return false;
    }

    const loadedSessionId = normalizeSessionId(result?.sessionInfo?.sessionId ?? result?.sessionId);
    if (
      expectedSuccessor &&
      (loadedSessionId !== expectedSuccessor.sessionId ||
        normalizeSessionId(result?.sessionId) !== expectedSuccessor.sessionId ||
        result?.sessionInfo?.key !== sessionKey)
    ) {
      debugLog('[ChatCtrl] compaction successor no longer owns the history snapshot', {
        sessionKey,
        expectedSessionId: expectedSuccessor.sessionId,
        loadedSessionId,
      });
      this.state.chatLoading = false;
      this.notify();
      return false;
    }
    const normalizedSessionKey = normalizeTranscriptSessionKey(sessionKey);
    const responseHasActiveLeaf = Object.prototype.hasOwnProperty.call(
      result?.sessionInfo ?? {},
      'activeLeafEntryId',
    );
    const loadedActiveLeaf = responseHasActiveLeaf
      ? normalizeSessionId(result?.sessionInfo?.activeLeafEntryId)
      : undefined;
    const previousActiveLeafKnown = this.displayedHistoryLeafBySession.has(normalizedSessionKey);
    let previousActiveLeaf = this.displayedHistoryLeafBySession.get(normalizedSessionKey);
    // Durable session.message appends can advance the displayed transcript
    // without another history load. Compare against those descendants too:
    // rewinding to an intermediate append must not look like an advance from
    // the older leaf remembered by the last history RPC.
    const rememberedLeafIndex = previousActiveLeaf
      ? previousMessages.findIndex(
          message => asRecord(asRecord(message)?.__openclaw)?.id === previousActiveLeaf,
        )
      : -1;
    if (rememberedLeafIndex >= 0) {
      for (const message of previousMessages.slice(rememberedLeafIndex + 1)) {
        if (isLocallyOptimisticHistoryTail(message)) continue;
        const messageId = normalizeSessionId(asRecord(asRecord(message)?.__openclaw)?.id);
        if (messageId) previousActiveLeaf = messageId;
      }
    }
    // The native leaf also advances on ordinary appends. A tail that still
    // contains the previous leaf proves continuity, not a rewind/fork.
    const previousLeafIndex = previousActiveLeaf
      ? pagedHistory.messages.findIndex(
          message => asRecord(asRecord(message)?.__openclaw)?.id === previousActiveLeaf,
        )
      : -1;
    const loadedLeafIndex = loadedActiveLeaf
      ? pagedHistory.messages.findIndex(
          message => asRecord(asRecord(message)?.__openclaw)?.id === loadedActiveLeaf,
        )
      : -1;
    const advancesHistoryBranch = previousLeafIndex >= 0 && loadedLeafIndex > previousLeafIndex;
    const rotatesSessionIdentity = Boolean(
      loadedSessionId &&
      this.state.transcript.sessionId &&
      loadedSessionId !== this.state.transcript.sessionId,
    );
    const switchesHistoryBranch = Boolean(
      responseHasActiveLeaf &&
      previousActiveLeafKnown &&
      previousActiveLeaf !== loadedActiveLeaf &&
      !advancesHistoryBranch,
    );
    const authoritativeSessionId = loadedSessionId ?? this.state.transcript.sessionId;
    if (!rotatesSessionIdentity) {
      requestedSessionId = authoritativeSessionId;
      this.state.currentSessionId = authoritativeSessionId;
      this.state.transcript.sessionId = authoritativeSessionId;
    }
    const requestStillCurrent = (): boolean =>
      this.state.client === client &&
      client.generation === clientGeneration &&
      this.state.connected &&
      this.state.sessionKey === sessionKey &&
      this.historyPagingGeneration === pagingGeneration &&
      this.state.transcript.historyGeneration === transcriptHistoryGeneration &&
      this.state.transcript.sessionId === requestedSessionId;

    const rawMessages = pagedHistory.messages;
    debugLog('[ChatCtrl] loadHistory AFTER-AWAIT', {
      seq: loadSeq,
      sessionKey,
      source: 'rpc',
      rawMsgCount: rawMessages.length,
      rawSummary: summarizeHistoryForDebug(rawMessages),
      ...this._snap(),
    });
    // Remove stream-fallback messages — the real persisted message from the
    // gateway will replace them, preventing content duplication.
    const projectedMessages = projectGatewayHistoryForDisplay(rawMessages);
    debugLog('[ChatCtrl] loadHistory PROJECTED', {
      seq: loadSeq,
      sessionKey,
      rawCount: rawMessages.length,
      projectedCount: projectedMessages.length,
      hiddenCount: rawMessages.length - projectedMessages.length,
      projectedSummary: summarizeHistoryForDebug(projectedMessages),
    });
    const hydratedFullMessages = await hydrateTruncatedHistoryMessages(
      client,
      projectedMessages,
      sessionKey,
      requestStillCurrent,
      authoritativeSessionId,
    );
    if (!requestStillCurrent()) return false;
    const hydratedMessages = await hydrateGatewayHistoryForDisplay(hydratedFullMessages, {
      sessionKey,
      sessionId: authoritativeSessionId,
      lastError: this.state.lastError,
    });
    if (!requestStillCurrent()) {
      debugLog('[ChatCtrl] loadHistory ABORT identity changed during normalization', {
        seq: loadSeq,
        requestedSessionKey: sessionKey,
        currentSessionKey: this.state.sessionKey,
      });
      return false;
    }
    // Commit owns pagination from this point. Any older-page request that
    // started while the tail snapshot was being hydrated must not mutate the
    // new cursor or mix a prior branch into it.
    pagingGeneration = ++this.historyPagingGeneration;
    // Hydration awaits can span a run starting or finishing. Decide at commit
    // time, and retain a running turn even during suspended reconciliation:
    // that path still needs it to recover the remote run's lifecycle.
    const deferHistoryBranchReplacement = switchesHistoryBranch && this.state.chatSending;
    const replacesHistoryProjection =
      rotatesSessionIdentity || (switchesHistoryBranch && !deferHistoryBranchReplacement);
    const preserveLoadedPaginationDepth =
      !replacesHistoryProjection && this.historyPaginationAdvanced;
    // Hydrating oversized rows and compaction details can take multiple RPCs.
    // Keep the previous physical session visible until the replacement
    // snapshot is complete, then swap identity and messages in one render.
    // Clearing here used to expose a transient empty transcript whenever a
    // reset/rotation coincided with a large history response.
    if (replacesHistoryProjection) {
      this.state.contextUsage = null;
      const activeTurn = this.state.transcript.activeTurn;
      const preservesRunningTurn =
        rotatesSessionIdentity &&
        activeTurn?.status === 'running' &&
        result?.sessionInfo?.hasActiveRun === true &&
        readStringList(result.sessionInfo.activeRunIds).includes(activeTurn.runId);
      this.resetTranscriptForSession(sessionKey, authoritativeSessionId, false);
      // A successor can carry the same executing run. Keep its live items only
      // when the authoritative snapshot proves that owner survived rotation.
      if (preservesRunningTurn) {
        activeTurn.sessionId = authoritativeSessionId;
        this.state.transcript.activeTurn = activeTurn;
      } else if (rotatesSessionIdentity && result?.sessionInfo?.hasActiveRun === false) {
        // The predecessor no longer owns this physical session. This retires
        // Renderer sending state, without establishing a whole-run outcome.
        this.state.chatSending = false;
        this.state.chatRunId = null;
        this.state.compactionInFlight = false;
        this.clearRunActivity();
      }
      this.resetHistoryPagination(sessionKey);
      this.displayedHistoryLeafBySession.delete(normalizedSessionKey);
      this.currentMessageHistory.reset();
      this.state.chatMessages = [];
      this.state.loadedMessageCount = 0;
      this.state.visibleChatMessages = [];
      this.state.historyWindowStart = 0;
      this.state.historyWindowEnd = 0;
      transcriptHistoryGeneration = this.state.transcript.historyGeneration;
      requestedSessionId = authoritativeSessionId;
    }
    this.state.currentSessionId = authoritativeSessionId;
    this.state.transcript.sessionId = authoritativeSessionId;
    this.applyHistorySessionInfo(result?.sessionInfo, sessionKey);
    const refreshPendingInputs = () => {
      // A complete empty custody page can notify synchronously. Start this
      // only after committing history, or after rejecting a same-identity
      // refresh, so observers never see a successor with cleared old history.
      void refreshNativePendingInputs(
        this.state,
        result,
        () => this.notify(),
        activeSteering => {
          if (activeSteering) void this.loadHistory(true);
          else this.scheduleDeferredHistoryReload(sessionKey, 'pending-input-consumed');
        },
        pendingInputReadVersion,
      );
    };
    let messages = this.projectLocalCompactionStatus(sessionKey, hydratedMessages);
    messages = mergeRefreshedHistoryWindow(
      replacesHistoryProjection ? [] : previousMessages,
      messages,
    );
    debugLog('[ChatCtrl] loadHistory NORMALIZED', {
      seq: loadSeq,
      sessionKey,
      hydratedCount: hydratedMessages.length,
      normalizedSummary: summarizeHistoryForDebug(messages),
    });
    const loadedMessageSeq = readLatestOpenClawMessageSeq(messages);
    this.recordLoadedSessionMessageSeq(sessionKey, authoritativeSessionId, loadedMessageSeq, false);

    // During a live subagent run, history can already contain assistant/tool
    // artifacts from the same turn by the time its delayed first user turn
    // becomes readable. Only admit the authoritative prefix through that
    // user turn; the active transcript remains the sole owner of live output.
    const subagentTaskHistoryIndex = this.findExpectedInitialHistoryIndex(messages);
    const previousHasSubagentTask = this.findExpectedInitialHistoryIndex(previousMessages) >= 0;
    const currentHasSubagentTask =
      this.findExpectedInitialHistoryIndex(this.state.chatMessages) >= 0;
    if (currentHasSubagentTask && subagentTaskHistoryIndex < 0) {
      debugLog('[ChatCtrl] rejected history snapshot older than live subagent task event', {
        seq: loadSeq,
        sessionKey,
        ...this._snap(),
      });
      this.state.chatLoading = false;
      this.notify();
      return false;
    }
    if (this.expectInitialHistory && subagentTaskHistoryIndex > 0) {
      messages = messages.slice(subagentTaskHistoryIndex);
    }
    const catchesUpMissingInitialHistory =
      this.expectInitialHistory &&
      this.state.chatSending &&
      !previousHasSubagentTask &&
      subagentTaskHistoryIndex >= 0;
    if (catchesUpMissingInitialHistory) {
      messages = sliceActiveSubagentHistoryPrefix(messages);
    }

    if (!replacesHistoryProjection && messages.length === 0 && previousMessages.length > 0) {
      // A tail read can briefly observe the SQLite write/rewrite boundary.
      // An empty response is not proof that a stable displayed projection
      // disappeared; retain it and retry. Explicit reset/session/leaf scope
      // changes take the replacement path above and are still allowed empty.
      this.state.chatLoading = false;
      if (result?.sessionId === authoritativeSessionId) {
        this.applyInFlightRunSnapshot(
          result?.inFlightRun, sessionKey, authoritativeSessionId, requestRunId, result?.sessionInfo, true,
        );
        refreshPendingInputs();
      }
      this.scheduleDeferredHistoryReload(sessionKey, 'empty-history-snapshot');
      this.notify();
      return false;
    }

    // A follow-up can complete before any foreground snapshot exposes it.
    // When native confirms this unchanged session is idle, read its durable
    // rows while retaining the original unknown turn and its receipt.
    const unconfirmedRunId = replacesHistoryProjection || switchesHistoryBranch ? null : this.unconfirmedChatRunId();
    const restoresIdleUnconfirmedHistory = requestRunId !== null && requestRunId === this.state.chatRunId &&
      requestRunId === unconfirmedRunId && this.state.transcript.revision === requestTranscriptRevision &&
      !this.state.compactionInFlight && authoritativeSessionId !== null && result?.sessionId === authoritativeSessionId &&
      result.sessionInfo?.sessionId === authoritativeSessionId && result.sessionInfo.hasActiveRun === false &&
      !result.inFlightRun;

    // Active-run history is not allowed to replace the live timeline, but it
    // can safely hydrate the same Tool boundary by its stable call ID. This is
    // especially important for long sessions_yield joins whose live result
    // event may contain only a short summary or no renderable output.
    const repairedActiveTail = this.hydrateActiveToolItemsFromHistory(messages, {
      backfillMissingSessionsYield: options.backfillActiveSessionsYield,
    });
    if (repairedActiveTail && !replacesHistoryProjection) this.publishActiveToolHistoryRepair();
    if (!this.state.transcript.activeTurn && !rotatesSessionIdentity && !switchesHistoryBranch &&
        authoritativeSessionId !== null && result?.sessionId === authoritativeSessionId) {
      refineRetainedYieldFromHistory.call(this, messages);
    }
    if (options.backfillActiveSessionsYield) {
      // Resolve the transcript-level gap only after the same authoritative
      // snapshot has passed the identity/time-limited Tool hydration step.
      this.recordLoadedSessionMessageSeq(
        sessionKey,
        authoritativeSessionId,
        loadedMessageSeq,
        true,
      );
    }

    // Only clear pendingUserMessage if the user message is actually in the
    // loaded history.  For brand-new sessions the gateway may not have
    // persisted it yet — keep showing the optimistic bubble.
    let pendingUserMessageFoundIndex = -1;
    if (this.state.pendingUserMessage) {
      const p = this.state.pendingUserMessage;
      pendingUserMessageFoundIndex = messages.findIndex((message: unknown) =>
        isPendingUserMessageMatch(message as GatewayMessage, p as unknown as GatewayMessage),
      );
      if (pendingUserMessageFoundIndex >= 0 && Array.isArray(p.content)) {
        messages = messages.map((historyMessage, index) =>
          index === pendingUserMessageFoundIndex
            ? {
                ...(historyMessage as Record<string, unknown>),
                content: p.content,
              }
            : historyMessage,
        );
      }
    }

    const reconciliation = reconcileHistory(this.state.transcript, {
      request: {
        sessionKey,
        sessionId: requestedSessionId,
        historyGeneration: transcriptHistoryGeneration,
      },
      source: 'gateway',
      messages,
      requestStartMessages: replacesHistoryProjection ? [] : previousMessages,
      currentMessages: this.state.chatMessages,
      unconfirmedRunId,
      activeRun:
        this.state.chatSending &&
        !replacesHistoryProjection &&
        !options.reconcileSuspended &&
        !catchesUpMissingInitialHistory &&
        !restoresIdleUnconfirmedHistory,
      bootstrapActiveRun:
        !this.expectInitialHistory &&
        !this.state.initialHistoryReady &&
        !deferHistoryBranchReplacement &&
        result?.inFlightRun?.runId === this.state.transcript.activeTurn?.runId
          ? result.inFlightRun
          : undefined,
      isVisibleMessage: message => !shouldHideMessage(message),
    });
    if (!reconciliation.accepted) {
      debugLog('[ChatCtrl] loadHistory rejected by transcript reconciler', {
        seq: loadSeq,
        sessionKey,
        reason: reconciliation.reason,
        catchUp: reconciliation.catchUp,
        loadedSummary: summarizeHistoryForDebug(messages),
        previousSummary: summarizeHistoryForDebug(previousMessages),
        currentSummary: summarizeHistoryForDebug(this.state.chatMessages),
      });
      if (reconciliation.catchUp === 'deferred') {
        this.scheduleDeferredHistoryReload(sessionKey, reconciliation.reason ?? 'history-catch-up');
      }
      if (reconciliation.reason === 'active-run') {
        const turn = this.state.transcript.activeTurn;
        if (this.state.initialHistoryReady && !deferHistoryBranchReplacement &&
            authoritativeSessionId !== null && result?.sessionId === authoritativeSessionId &&
            turn?.status === 'running' && turn.sessionId === authoritativeSessionId) {
          const steeringHistory = mergeActiveSteeringHistory(this.state.chatMessages, messages, turn.runId);
          if (steeringHistory) {
            this.state.transcript.historySource = 'gateway';
            this.state.transcript.revision += 1;
            this.setCurrentSessionMessages(steeringHistory, { preserveActiveTurn: true });
            this.hydrateCurrentSessionImages(steeringHistory, sessionKey);
          }
        }
        // Persisted history must not replace a live turn, but the same RPC's
        // in-flight activity snapshot is designed to repair events missed
        // before reconnect. It has independent run/sequence ownership.
        this.applyInFlightRunSnapshot(
          result?.inFlightRun,
          sessionKey,
          authoritativeSessionId,
          requestRunId,
          result?.sessionInfo,
        );
      }
      refreshPendingInputs();
      this.state.chatLoading = false;
      this.notify();
      return false;
    }
    // A history refresh repairs missed native appends, including the actual
    // model after a fallback. Do not let an optimistic final record replace
    // that authoritative identity, or borrow metadata from another run.
    if (!this.state.chatSending) {
      for (const message of messages) {
        if (!isLocallyOptimisticHistoryTail(message)) {
          this.rememberRunModel(message, readExplicitMessageRunId(message));
        }
      }
    }
    messages = reconciliation.messages;
    debugLog('[ChatCtrl] loadHistory APPLY', {
      seq: loadSeq,
      sessionKey,
      beforeSummary: summarizeHistoryForDebug(this.state.chatMessages),
      nextSummary: summarizeHistoryForDebug(messages),
      preservedOptimisticTailCount: reconciliation.preservedOptimisticTailCount,
      activeTurnTakeover: reconciliation.activeTurnTakeover,
    });
    this.state.chatLoading = false;
    if (!preserveLoadedPaginationDepth) {
      this.state.historyHasMore =
        this.expectInitialHistory && subagentTaskHistoryIndex >= 0 ? false : pagedHistory.hasMore;
      this.state.historyNextCursor = this.state.historyHasMore ? pagedHistory.nextCursor : null;
    }
    this.rememberHistoryPagination(sessionKey);
    if (responseHasActiveLeaf && !deferHistoryBranchReplacement) {
      this.displayedHistoryLeafBySession.set(normalizedSessionKey, loadedActiveLeaf ?? null);
    }
    if (this.state.pendingUserMessage && pendingUserMessageFoundIndex >= 0) {
      debugLog('[ChatCtrl] loadHistory OK — pendingUserMessage found in history, clearing', {
        seq: loadSeq,
        sessionKey,
        foundIndex: pendingUserMessageFoundIndex,
      });
      this.state.pendingUserMessage = null;
    }
    this.setCurrentSessionMessages(messages, {
      resetLoadedHistory: this.expectInitialHistory && subagentTaskHistoryIndex >= 0,
    });
    refreshPendingInputs();
    if (repairedActiveTail && replacesHistoryProjection) this.publishActiveToolHistoryRepair();
    this.applyInFlightRunSnapshot(
      result?.inFlightRun,
      sessionKey,
      authoritativeSessionId,
      requestRunId,
      result?.sessionInfo,
    );
    const pendingCompaction = this.localCompactionStatusBySession.get(sessionKey);
    if (
      pendingCompaction?.message.__openclaw.phase === 'completed' &&
      pendingCompaction.markerExpected !== false
    ) {
      this.scheduleDeferredHistoryReload(sessionKey, 'compaction-marker-pending');
    } else {
      this.deferredHistoryReloadAttempts.delete(sessionKey);
    }
    this.hydrateCurrentSessionImages(messages, sessionKey);
    if (this.state.historyReadFailed) this.state.lastError = null;
    this.state.historyReadFailed = false;
    this.state.historyPreparationPending = false;
    this.state.historyPreparationTimedOut = false;
    if (!this.expectInitialHistory || this.findExpectedInitialHistoryIndex(hydratedMessages) >= 0)
      this.state.initialHistoryReady = true;
    this.notify();
    return true;
  } catch (err) {
    if (
      this.state.sessionKey !== sessionKey ||
      this.state.client !== client ||
      client.generation !== clientGeneration ||
      !this.state.connected ||
      this.historyPagingGeneration !== pagingGeneration ||
      this.state.transcript.historyGeneration !== transcriptHistoryGeneration
    )
      return false;
    if (readController.signal.aborted && !(err instanceof HistoryPreparationTimeoutError)) return false;
    this.state.chatLoading = false;
    this.state.historyPreparationPending = false;
    this.state.historyReadFailed = true;
    this.state.historyPreparationTimedOut = err instanceof HistoryPreparationTimeoutError;
    this.state.lastError = (err as Error).message;
    if (sawPreparationPending) {
      this.clearDeferredHistoryReload();
      this.historyReloadRequested.delete(sessionKey);
      this.immediateHistoryReloadRequested.delete(sessionKey);
    }
    if (err instanceof HistoryPreparationTimeoutError) {
      this.historyReloadRequested.delete(sessionKey);
      this.immediateHistoryReloadRequested.delete(sessionKey);
      this.notify();
      return false;
    }
    console.error('[ChatCtrl] loadHistory FAILED:', (err as Error).message);
    debugLog('[ChatCtrl] loadHistory FAILED', {
      seq: loadSeq,
      sessionKey,
      error: err instanceof Error ? err.message : String(err),
      ...this._snap(),
    });
    const pendingCompaction = this.localCompactionStatusBySession.get(sessionKey);
    if (
      pendingCompaction?.message.__openclaw.phase === 'completed' &&
      pendingCompaction.markerExpected !== false
    ) {
      this.scheduleDeferredHistoryReload(sessionKey, 'compaction-marker-pending');
    }
    this.notify();
    return false;
  } finally {
    if (this.historyReadAbortController === readController) this.historyReadAbortController = null;
    this.historyLoadsInFlight.delete(sessionKey);
    const reloadRequested = this.historyReloadRequested.delete(sessionKey);
    const immediateReloadRequested = this.immediateHistoryReloadRequested.delete(sessionKey);
    if (reloadRequested && immediateReloadRequested && this.state.sessionKey === sessionKey) {
      debugLog('[ChatCtrl] loadHistory QUEUED reload starting', {
        seq: loadSeq,
        sessionKey,
        nextSeq: this.historyLoadSeq + 1,
      });
      // A→B→A can leave the original A request in flight while the second A
      // initialization queues behind it. Start its replacement immediately
      // after releasing ownership; a generic debounce would leave the pane
      // visibly empty for another 1.2 seconds.
      void Promise.resolve().then(() => this.loadHistory(true));
    } else {
      debugLog('[ChatCtrl] loadHistory FINISH', {
        seq: loadSeq,
        sessionKey,
        queued: this.historyReloadRequested.has(sessionKey),
        ...this._snap(),
      });
    }
  }
}
