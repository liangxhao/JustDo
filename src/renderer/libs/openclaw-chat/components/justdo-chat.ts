/**
 * <justdo-chat> Lit custom element.
 * Renders OpenClaw-style chat messages in a shadow DOM.
 *
 * Can receive messages either:
 * 1. Directly via properties (messages, stream, etc.)
 * 2. Via a ChatController reference (controller property)
 */
import { AutomaticErrorRetryPhase } from '@shared/cowork/automaticErrorRetry';
import { readRunProcessSummary } from '@shared/cowork/runProcessSummary';
import type { SessionExecutionStart, SessionRunTiming, SessionSubagentActivity } from '@shared/cowork/sessionRun';
import { ArtifactRpcMethod } from '@shared/openclaw/artifacts';
import { EnginePhase, type OpenClawEngineStatus } from '@shared/openclaw/engineStatus';
import { McpAppEvent } from '@shared/plugins/mcpApps';
import { LocalSpeechModelKind } from '@shared/speech/localSpeechModels';
import {
  getSpeechSynthesisSettingsKey,
  normalizeLocalSpeechSettings,
} from '@shared/speech/localSpeechSettings';
import {
  resolveOnlineSpeechBinding,
  resolveOnlineSpeechVoiceSelection,
} from '@shared/speech/onlineSpeechModels';
import { html, LitElement, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { guard } from 'lit/directives/guard.js';
import { ref } from 'lit/directives/ref.js';
import { repeat } from 'lit/directives/repeat.js';

import { subscribeMessagePresentation } from '@/features/plugins/app/messagePresentation';
import {
  renderChatFooterMetadata,
  renderMessageBlock,
  renderMessageBlockWithTrailingStream,
  renderReadingIndicatorGroup,
  renderStreamingGroup,
  shouldRenderGroupAvatarByPrevItem,
  shouldRenderGroupFooterByNextItem,
  type UserMessageStatus,
} from '@/libs/openclaw-chat/components/message/message-render';
import {
  type EditDiffMode,
  renderTerminalTimelineMessage,
  renderTimelineItem,
} from '@/libs/openclaw-chat/components/timeline/active-turn-timeline';
import { chatMinimap, type ChatMinimapHandle } from '@/libs/openclaw-chat/components/timeline/chat-minimap';
import { renderCompactionDivider } from '@/libs/openclaw-chat/components/timeline/compaction-divider';
import { renderCompletedProcess } from '@/libs/openclaw-chat/components/timeline/completed-process';
import { CompletedProcessMotion } from '@/libs/openclaw-chat/components/timeline/completed-process-motion';
import {
  animateDisclosureOpening,
  materializeDisclosureContent,
  materializeDisclosureContents,
} from '@/libs/openclaw-chat/components/timeline/disclosure-content';
import { historyViewport, type HistoryViewportHandle } from '@/libs/openclaw-chat/components/timeline/history-viewport';
import { runProgressLabelKey } from '@/libs/openclaw-chat/components/timeline/run-progress-label';
import { WorkingTailMotion } from '@/libs/openclaw-chat/components/timeline/working-tail-motion';
import { AutomaticErrorRetryPresentationController } from '@/libs/openclaw-chat/controllers/automatic-error-retry-presentation';
import { ChatScrollController } from '@/libs/openclaw-chat/controllers/chat-scroll-controller';
import { HistoryDisclosureState } from '@/libs/openclaw-chat/controllers/history-disclosure-state';
import { HistoryRenderScheduler } from '@/libs/openclaw-chat/controllers/history-render-scheduler';
import { HistorySearchIndex, type HistorySearchMatch } from '@/libs/openclaw-chat/controllers/history-search-index';
import type { HistoryViewportWindow } from '@/libs/openclaw-chat/controllers/history-viewport-window';
import { MessageDisclosureState } from '@/libs/openclaw-chat/controllers/message-disclosure-state';
import { StreamRenderScheduler } from '@/libs/openclaw-chat/controllers/stream-render-scheduler';
import type { ChatController } from '@/libs/openclaw-chat/gateway/chat-controller';
import { isSubagentTaskHistoryMessage, OlderHistoryStatus } from '@/libs/openclaw-chat/gateway/chat-controller-support';
import type { AcpRunProgressSnapshot } from '@/libs/openclaw-chat/gateway/execution/acp-run-progress';
import {
  nativePendingInputReadFailed,
  nativePendingInputState,
  projectNativePendingInputs,
} from '@/libs/openclaw-chat/gateway/input/chat-pending-inputs';
import type { MessageQuoteHandler, OpenMessageFileLink } from '@/libs/openclaw-chat/message-actions';
import {
  traceTimelineDom,
  traceTimelineProjection,
} from '@/libs/openclaw-chat/model/chat-timeline-trace';
import {
  type AssistantTurn,
  type AssistantTurnTiming,
} from '@/libs/openclaw-chat/model/chat-transcript-state';
import {
  readLatestLiveAssistantReply,
  readReplyHistoryOwner,
} from '@/libs/openclaw-chat/model/history/assistant-history-handoff';
import {
  projectLiveTurnAfterSteering,
  projectPersistedMessagesForActiveTurn,
  readMessageFollowingActiveTurn,
  readSteeringHistoryOwners,
} from '@/libs/openclaw-chat/model/history/optimistic-history-tail';
import { readCommittedUserInputKey } from '@/libs/openclaw-chat/model/history/session-message-apply';
import { activeTranscriptEntryIds } from '@/libs/openclaw-chat/model/history/transcript-identity';
import { mergePendingUserMessageForDisplay } from '@/libs/openclaw-chat/model/input/optimistic-user-message';
import {
  type ActiveTurnFooter,
  formatActiveTurnDuration,
  formatActiveTurnTimestamp,
  projectActiveTurnFooter,
  resolveActiveTurnModel,
  selectActiveTurnTiming,
  shouldRenderInterruptedTerminalFallback,
} from '@/libs/openclaw-chat/model/timeline/active-turn-footer';
import {
  type ChatMinimapEntry,
  projectChatMinimapEntries,
} from '@/libs/openclaw-chat/model/timeline/chat-minimap';
import { coalesceAdjacentProcessSummaries } from '@/libs/openclaw-chat/model/timeline/coalesce-process-summaries';
import { unfoldProcessItems } from '@/libs/openclaw-chat/model/timeline/completed-process';
import { HistoryProcessIdentity } from '@/libs/openclaw-chat/model/timeline/history-process-identity';
import { type LiveSteeringBoundaries, projectLiveSteeringPlacement } from '@/libs/openclaw-chat/model/timeline/live-steering-placement';
import { PersistedTimelineCache } from '@/libs/openclaw-chat/model/timeline/persisted-timeline-cache';
import {
  createProcessSummarySessionIdentity,
  ProcessSummaryTakeoverSetTracker,
  ProcessSummaryTakeoverTracker,
} from '@/libs/openclaw-chat/model/timeline/process-summary-takeover';
import {
  type PersistedTimelineItem,
  projectPersistedTimeline,
} from '@/libs/openclaw-chat/model/timeline/project-history-timeline';
import {
  type ActiveTurnTimelineItem,
  type ProcessSummaryTimelineItem,
  projectTurnItems,
} from '@/libs/openclaw-chat/model/timeline/project-turn-items';
import type {
  CompletedProcessTimelineItem,
  VisibleTimelineItem,
  VisibleTimelineRow,
} from '@/libs/openclaw-chat/model/timeline/timeline-avatar-state';
import {
  type IncrementalTimelineView,
  PersistedTimelineRenderCache,
  projectIncrementalTimelineView,
} from '@/libs/openclaw-chat/model/timeline/timeline-render-cache';
import {
  isFailedRunMessage,
  readFailedRunMessageModelRef,
  readFailedRunMessageText,
  readFailedRunMessageTimestamp,
  withFailureDetailsForDisplay,
} from '@/libs/openclaw-chat/model/turn/failed-run-message';
import { isUnconfirmedWaitingStatus, projectWaitingStatus } from '@/libs/openclaw-chat/model/turn/run-activity';
import {
  isRetryFailureTurn,
  projectRetryFailureMessages,
  projectRetryFailureTurn,
  projectRetryWaitingItem,
  retryMessageRunId,
} from '@/libs/openclaw-chat/pipeline/automatic-error-retry-display';
import { buildChatItems } from '@/libs/openclaw-chat/pipeline/build-chat-items';
import { extractTextCached } from '@/libs/openclaw-chat/pipeline/message-extract';
import {
  isPluginReplyMirror,
  isTeamDiscussionInput,
  isTrustedPeerInput,
  withSubagentInputSender,
} from '@/libs/openclaw-chat/pipeline/message-normalizer';
import type {
  ChatItem,
  GatewayMessage,
  MessageGroup,
  UserMessageHistoryAction,
} from '@/libs/openclaw-chat/types';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';
import { isDomHTMLElement } from '@/shared/dom/ownerDocument';

import { readCompleteHistoryMessage } from '../gateway/history/chat-history-protocol';
import {
  createToolImageArtifactReader,
  type ToolImageArtifactReader,
} from '../gateway/history/tool-image-artifacts';
import { resolveFullToolOutput, toolDisclosureIdentity } from '../model/tools/tool-presentation';
import { chatStyles } from './justdo-chat.styles';
import { renderMessageDiagram } from './markdown/mermaidRenderer';
import { RichMessageControls } from './markdown/rich-message-controls';
import { McpAppAnchor } from './mcp-app/anchor';
import { McpAppView, type McpAppViewContext } from './mcp-app/view';
import { renderChatAvatar } from './message/chat-avatar';
import {
  handleMessageDiagramToggle,
  handleMessageImageClick,
  handleMessageImageContextMenu,
  handleMessageLinkClick,
} from './message/message-content-interactions';
import { sendMotionRef } from './message/send-motion';
import { revealThinkingContent, ThinkingContentPresentation } from './message/thinking-content';
import { NativeWidgetAnchor } from './native-widget/anchor';
import {
  NATIVE_WIDGET_CONTEXT_REQUEST,
  NATIVE_WIDGET_DRAFT_EVENT,
  type NativeWidgetContext,
} from './native-widget/host';
import { getNativeWidgetPresentations } from './native-widget/presentations';
import { NativeWidgetView } from './native-widget/view';
import {
  attachRetiredAcpTools,
  projectAcpRunProgress,
  suppressAlreadyPresentedAcpTools,
} from './timeline/acp-run-progress';
import { captureSteeringRowMotion } from './timeline/steering-row-motion';
import type { TerminalErrorMessage } from './timeline/terminal-error-message';
import { EditDiffMonacoController } from './tools/edit-diff-monaco';
import { isRawOnlyTerminalMatch, terminalSourceOmissions } from './tools/terminal-output';
import {
  toolEditInputBodyRanges,
  type ToolInputMirrorRange,
  toolInputMirrorRange,
  toolPatchInputBodyRanges,
} from './tools/tool-inline-preview';
import { TOOL_OUTPUT_REQUEST, type ToolOutput } from './tools/tool-output';
import { WebpageEmbedAnchor } from './webpage-embed/anchor';
import { WEBPAGE_EMBED_CONTEXT_REQUEST, type WebpageEmbedContext } from './webpage-embed/context';
import { getWebpageEmbedPresentations } from './webpage-embed/presentations';

const MERMAID_BUBBLE_MIN_WIDTH = 500;
const MERMAID_BUBBLE_MAX_WIDTH = 820;
const MERMAID_BUBBLE_HORIZONTAL_PADDING = 64;
const FOLLOWING_HISTORY_VIEWPORT = 'following-history';
const PROCESS_ROW_ESTIMATE_PX = 64;
const MAX_SPEECH_AUDIO_BASE64_LENGTH = 64 * 1024 * 1024;
const TOOL_PREVIEW_DISCLOSURE_SELECTOR = '.process-tool-preview-layout > details[data-tool-identity]';
const EDIT_PATH_SEARCH_SELECTOR = '[data-tool-search-source="edit-path"]';

type HistoryViewportName = 'history' | typeof FOLLOWING_HISTORY_VIEWPORT;

interface HistoryAnswerMatch {
  viewport: HistoryViewportName | 'active';
  key: string;
  enclosingProcess?: CompletedProcessTimelineItem;
  precedingProcessKey?: string;
}

interface SearchDomMatch {
  node: Text;
  start: number;
  endNode: Text;
  end: number;
  editDiff?: { host: HTMLElement; lineIndex: number };
}

interface ToolSearchFilter {
  mirror?: ToolInputMirrorRange;
  ignored?: readonly ToolInputMirrorRange[];
  terminalOmissions?: ReturnType<typeof terminalSourceOmissions>;
}

function openClawEntryId(message: GatewayMessage | undefined): string | null {
  const marker = message?.__openclaw;
  if (marker?.kind === 'pending-send') return null;
  const id = marker && typeof marker.id === 'string' ? marker.id.trim() : '';
  return id || null;
}

function gatewayMessageRunId(message: GatewayMessage | undefined): string | null {
  if (!message) return null;
  const record = message as Record<string, unknown>;
  const metadata =
    record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
      ? (record.metadata as Record<string, unknown>)
      : null;
  const marker = message.__openclaw;
  for (const value of [
    record.runId,
    record.run_id,
    metadata?.runId,
    metadata?.run_id,
    marker?.runId,
    marker?.run_id,
  ]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/** A caller-owned live reply and its replacement row in a direct-property chat. */
export interface DirectReplyIdentity {
  runId: string;
  messageId: string;
}

function directReplyReadingAnchor(reply: DirectReplyIdentity): string {
  return JSON.stringify(['direct-reply', reply.runId, reply.messageId]);
}

function latestUserMessage(messages: readonly GatewayMessage[]): GatewayMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role?.toLowerCase() !== 'user') continue;
    return message;
  }
  return undefined;
}

function lastHistoryMessage(timeline: readonly PersistedTimelineItem[]) {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const item = timeline[index];
    if (item.kind === 'history-message') return item;
  }
  return undefined;
}

@customElement('justdo-chat')
export class JustDoChatElement extends LitElement {
  private readonly codeCopyFeedbackTimers = new WeakMap<HTMLButtonElement, number>();

  // ─── Properties ─────────────────────────────────────────────────────────

  /** Direct message input (when not using controller) */
  @property({ type: Array, attribute: false })
  declare messages: GatewayMessage[];

  /** Isolated active turn supplied by standalone consumers such as side chat. */
  @property({ attribute: false })
  declare activeTurn: AssistantTurn | null;

  @property({ type: String, attribute: false })
  declare stream: string | null;

  @property({ type: Number, attribute: false })
  declare streamStartedAt: number | null;

  @property({ type: Boolean, attribute: false })
  declare isStreaming: boolean;

  @property({ attribute: false })
  declare directReply: DirectReplyIdentity | undefined;

  @property({ attribute: false })
  declare subagentActivity: SessionSubagentActivity | undefined;

  /** Null selects verified desktop timing while a current execution start is unavailable. */
  @property({ attribute: false })
  declare executionStart: SessionExecutionStart | null | undefined;

  @property({ type: String, attribute: false })
  declare assistantName: string;

  @property({ attribute: false })
  declare assistantId: string;

  @property({ attribute: false })
  declare peerColors: Readonly<Record<string, string>>;

  private get assistantAvatar(): TemplateResult | undefined {
    return this.peerPerspective && this.assistantName
      ? renderChatAvatar('assistant', {
          id: this.assistantId || `local:${this.assistantName}`,
          label: this.assistantName,
          color: this.peerColors[this.assistantId],
        })
      : undefined;
  }

  /** Display names for trusted inter-session senders, keyed by native agent id. */
  @property({ attribute: false })
  declare peerNames: Readonly<Record<string, string>>;

  /** Show a selected agent on the left and its trusted peer inputs on the right. */
  @property({ type: Boolean, attribute: false })
  declare peerPerspective: boolean;

  @property({ type: Boolean, attribute: false })
  declare showHistoryEmptyState: boolean;

  @property({ type: Boolean, attribute: false })
  declare showProcessTurnStatus: boolean;

  @property({ type: Boolean, attribute: false })
  declare pendingSteersInComposer: boolean;

  /** Native parent from the selected child session's ancestry. */
  @property({ type: String, attribute: false })
  declare subagentParentSessionKey: string;

  @property({ type: String, attribute: false })
  declare subagentTaskEntryId: string;

  @property({ type: String, attribute: false })
  declare workingDirectory: string;

  @property({ attribute: false })
  declare onOpenFile: OpenMessageFileLink | undefined;

  @property({ type: String, attribute: false })
  declare searchQuery: string;

  @property({ type: Boolean, attribute: false })
  declare searchCaseSensitive: boolean;

  @property({ type: Boolean, attribute: false })
  declare processSummariesExpanded: boolean;

  @property({ type: Array, attribute: false })
  declare runTimings: SessionRunTiming[];

  @property({ type: Boolean, attribute: false })
  declare useOpenRunTimingForActivity: boolean;

  @property({ attribute: false })
  declare productSessionId: string;

  @property({ attribute: false })
  declare onLastUserMessageAction:
    | ((
        action: UserMessageHistoryAction,
        entryId: string,
        editedText?: string,
      ) => boolean | Promise<boolean>)
    | undefined;

  @property({ attribute: false })
  declare onMessageQuote: MessageQuoteHandler | undefined;

  @property({ attribute: false })
  declare canDraftWidget: (() => boolean) | undefined;

  @property({ attribute: false })
  declare openWidgetLink: ((sessionKey: string, url: string) => void) | undefined;

  @property({ attribute: false })
  declare addMcpAppDraft: ((text: string) => Promise<boolean>) | undefined;

  @property({ attribute: false })
  declare addNewMcpAppDraft: ((text: string, content: unknown[]) => Promise<boolean>) | undefined;

  @property({ attribute: false })
  declare openMcpAppFile: McpAppViewContext['openFile'];
  captureMcpAppContext?: () => McpAppViewContext | undefined;
  captureWidgetContext?: () => NativeWidgetContext | undefined;

  @property({ attribute: false })
  declare onAssistantMessageFork: ((entryId: string) => boolean | Promise<boolean>) | undefined;

  @state()
  declare private userMessageEditor: { entryId: string; value: string; submitting: boolean } | null;

  @state()
  declare private openProcessSummaryKey: string | null;

  @state()
  declare private collapsedProcessSummaryKeys: ReadonlySet<string>;

  @state()
  declare private editDiffModes: ReadonlyMap<string, EditDiffMode>;

  @state()
  declare private thinkingViewRevision: number;

  @state()
  declare private localTtsAvailable: boolean;

  @state()
  declare private speechLoadingGroupKey: string | null;

  @state()
  declare private speechPlayingGroupKey: string | null;

  private readonly chatScrollController = new ChatScrollController(
    () => this.syncScrollIndicator(),
    async () => {
      const ctrl = this._controller;
      if (!ctrl?.state.connected || !ctrl.state.initialHistoryReady || ctrl.state.historyReadFailed) return false;
      const shifted = await ctrl.loadOlderHistory();
      if (shifted) await this.historyRenderComplete;
      return shifted;
    },
    dragging => {
      if (!dragging && this.scrollbarRenderDeferred) this.requestUpdate();
      for (const viewport of this.historyViewports.values()) viewport.refresh();
    },
  );
  private readonly historyViewports = new Map<string, HistoryViewportHandle>();
  private renderedScrollScope: readonly [
    ChatController | null, string, string | undefined, string | null | undefined,
  ] | undefined;
  private historyReadingHandoffKey?: string;
  private directLiveReadingAnchor?: { rowKey: string; anchor: string };
  private followPresentation?: {
    scope: string | null;
    historyReady: boolean;
    hasLiveOutput: boolean;
    smoothGrowth: boolean;
  };
  private readonly processViewportLayouts = new Map<string, HistoryViewportWindow>();
  private historyPresentationRows: readonly VisibleTimelineRow[] = [];
  private activeHistoryRowKeys?: ReadonlySet<string>;
  private followingHistoryRows?: readonly VisibleTimelineRow[];
  private steeringMotionKeys?: readonly string[];
  private restoreSteeringMotion?: () => void;
  private readonly historyProcessIdentity = new HistoryProcessIdentity();
  private readonly historySearchIndex = new HistorySearchIndex();
  private historyOwnerRevision = 0;
  private readonly thinkingContentPresentation = new ThinkingContentPresentation({
    isFollowing: () => this.chatScrollController.state.mode === 'follow',
    requestUpdate: () => {
      this.thinkingViewRevision += 1;
    },
    preserve: element => {
      this.chatScrollController.preserveAnchorForInteraction(element);
    },
  });
  private scrollbarRenderDeferred = false;
  private scrollbarDeferredProperties = new Map<string | number | symbol, unknown>();
  private scrollbarRenderWaiters: Array<() => void> = [];
  private readonly streamRenderScheduler = new StreamRenderScheduler(
    () => this.publishStreamFrame(),
    () => Date.now(),
    () => this.ownerDocument.defaultView ?? undefined,
  );
  private readonly persistedTimelineCache = new PersistedTimelineCache();
  private projectedActiveHistorySource: GatewayMessage[] | null = null;
  private projectedActiveTurnKey = '';
  private projectedActiveMessages: GatewayMessage[] = [];
  private steeringHistoryOwners: ReturnType<typeof readSteeringHistoryOwners> = null;
  private projectedFollowingMessageId: string | null = null;
  private peerFilteredHistory = new WeakMap<GatewayMessage[], GatewayMessage[]>();
  private peerPerspectiveHistory = new WeakMap<GatewayMessage[], GatewayMessage[]>();
  private persistedRenderRevision = 0;
  private readonly persistedTimelineRenderCache = new PersistedTimelineRenderCache();
  private historyWithAcpTools: {
    source: readonly PersistedTimelineItem[];
    progress: AcpRunProgressSnapshot;
    timeline: readonly PersistedTimelineItem[];
  } | null = null;
  private readonly historyRenderScheduler = new HistoryRenderScheduler<VisibleTimelineRow>(() =>
    this.streamRenderScheduler.schedule(),
  );
  private readonly historyDisclosureState = new HistoryDisclosureState();
  private readonly completedProcessMotion = new CompletedProcessMotion(this);
  private readonly workingTailMotion = new WorkingTailMotion();
  private readonly messageDisclosureState = new MessageDisclosureState();
  private renderStartedAt = 0;
  private readonly processSummaryTakeoverTracker = new ProcessSummaryTakeoverTracker();
  private readonly collapsedProcessSummaryTakeoverTracker = new ProcessSummaryTakeoverSetTracker();
  private readonly persistedProcessSummaries = new WeakMap<readonly VisibleTimelineRow[], readonly ProcessSummaryTimelineItem[]>();
  private processResolution: {
    persisted: readonly ProcessSummaryTimelineItem[];
    active: string;
    scope: string;
    open: string | null;
    collapsed: ReadonlySet<string>;
    expanded: boolean;
  } | null = null;
  private readonly editDiffMonacoController = new EditDiffMonacoController();
  private renderedOpenProcessSummaryKey: string | null = null;
  private renderedCollapsedProcessSummaryKeys: ReadonlySet<string> = new Set();
  private focusedProcessSummaryKeyBeforeRender: string | null = null;
  private liveProcessFocus: {
    element: Element;
    processId?: string;
    summaryKey?: string;
    summaryTail?: string;
    target?: VisibleTimelineItem;
  } | null = null;
  private completedProcessFocus: {
    element: HTMLElement;
    key: string;
    sources: readonly string[];
    scope: string | null;
    toolIdentity?: string;
  } | null = null;
  private processSummarySessionIdentity: string | null = null;
  private processMotionScope: string | null = null;
  private lastSearchEnhancementKey = '';
  private lastMermaidEnhancementKey = '';
  private minimap: ChatMinimapHandle | null = null;
  private outputReadContext: unknown[] = [];
  private messageThemeObserver: MutationObserver | null = null;
  private richMessageControls: RichMessageControls | null = null;
  private mermaidScrollFrame: number | null = null;
  private editDiffMonacoFrame: number | null = null;
  private activeTurnClockTimer: ReturnType<typeof setInterval> | null = null;
  private retryCountdownAt?: number;
  private actionableUserEntryId: string | null = null;
  private assistantForkAvailable = false;
  private userMessageHistoryActionsAvailable = false;
  private forkEligibilityMessages: GatewayMessage[] = [];
  private actionEligibilitySource: GatewayMessage[] | null = null;
  private actionEligibilityIds: ReadonlySet<string> = new Set();

  constructor() {
    super();
    this.messages = [];
    this.activeTurn = null;
    this.stream = null;
    this.streamStartedAt = null;
    this.isStreaming = false;
    this.assistantName = '';
    this.assistantId = '';
    this.peerColors = {};
    this.peerNames = {};
    this.peerPerspective = false;
    this.showHistoryEmptyState = false;
    this.showProcessTurnStatus = false;
    this.pendingSteersInComposer = false;
    this.subagentParentSessionKey = '';
    this.subagentTaskEntryId = '';
    this.workingDirectory = '';
    this.searchQuery = '';
    this.searchCaseSensitive = false;
    this.processSummariesExpanded = false;
    this.runTimings = [];
    this.useOpenRunTimingForActivity = true;
    this.productSessionId = '';
    this.onLastUserMessageAction = undefined;
    this.onAssistantMessageFork = undefined;
    this.onMessageQuote = undefined;
    this.canDraftWidget = undefined;
    this.openWidgetLink = undefined;
    this.userMessageEditor = null;
    this.openProcessSummaryKey = null;
    this.collapsedProcessSummaryKeys = new Set();
    this.editDiffModes = new Map();
    this.thinkingViewRevision = 0;
    this.localTtsAvailable = false;
    this.speechLoadingGroupKey = null;
    this.speechPlayingGroupKey = null;
  }

  /** ChatController reference (preferred — connects directly to gateway) */
  private _controller: ChatController | null = null;
  private toolImageReaderScope?: { isCurrent: () => boolean; read: ToolImageArtifactReader };
  private _controllerUnsubscribe: (() => void) | null = null;
  private _streamUnsubscribe: (() => void) | null = null;
  private _acpProgressUnsubscribe: (() => void) | null = null;
  private pendingInputReadFailureScope: readonly unknown[] = [];
  private unsubscribeMessagePresentation: (() => void) | null = null;
  private retryHistorySource: GatewayMessage[] | null = null;
  private retryHistoryKey = '';
  private retryHistoryMessages: GatewayMessage[] = [];
  private readonly automaticErrorRetry = new AutomaticErrorRetryPresentationController(() => {
    this.persistedTimelineCache.clear();
    this.persistedTimelineRenderCache.clear();
    this.historySearchIndex.clear();
    this.requestUpdate();
  });
  private readonly handleMessagePresentationChanged = () => {
    this.peerFilteredHistory = new WeakMap();
    this.peerPerspectiveHistory = new WeakMap();
    this.persistedTimelineCache.clear();
    this.persistedTimelineRenderCache.clear();
    this.historySearchIndex.clear();
    this.persistedRenderRevision++;
    this.requestUpdate();
  };
  private activeSearchIndex = -1;

  get controller(): ChatController | null {
    return this._controller;
  }

  set controller(ctrl: ChatController | null) {
    if (this._controller === ctrl) return;
    if (ctrl && !this.hasAttribute('tabindex')) this.tabIndex = 0;
    this.chatScrollController.cancelOlderHistoryWait();
    this.chatScrollController.cancelFollowMotion();
    this.followPresentation = undefined;
    this.toolImageReaderScope = undefined;
    this.historyOwnerRevision += 1;
    this.processViewportLayouts.clear();
    this.processResolution = null;
    this.processSummarySessionIdentity = null;
    this.stopSpeech();
    this.unsubscribeController();
    this.historyRenderScheduler.clear();
    this.historyProcessIdentity.clear();
    this.historySearchIndex.clear();
    this.historyDisclosureState.reset(null);
    this.completedProcessMotion.reset(null);
    this.workingTailMotion.reset(null);
    this.messageDisclosureState.reset(null);
    this.thinkingContentPresentation.reset(null);
    this._controller = ctrl;
    this.pendingInputReadFailureScope = [];
    this.editDiffModes = new Map();
    if (ctrl) this.subscribeController(ctrl);
    this.observeAcpRunProgress();
    void this.refreshLocalTtsStatus();
    this.requestUpdate();
  }

  /** Resolves after actual commits, including history batches and thumb-drag deferral. */
  public get historyRenderComplete(): Promise<void> {
    return this.updateComplete.then(async () => {
      if (this.scrollbarRenderDeferred) {
        await new Promise<void>(resolve => this.scrollbarRenderWaiters.push(resolve));
      }
      await this.historyRenderScheduler.complete;
    });
  }

  private speechAudio: HTMLAudioElement | null = null;
  private speechObjectUrl: string | null = null;
  private speechRequestGeneration = 0;
  private localTtsStatusGeneration = 0;
  private speechConfigurationKey = '';
  private unsubscribeLocalSpeechModels: (() => void) | null = null;
  private unsubscribeSpeechEngine: (() => void) | null = null;

  private async refreshLocalTtsStatus(): Promise<void> {
    const generation = this.localTtsStatusGeneration + 1;
    this.localTtsStatusGeneration = generation;
    try {
      const config = configService.getConfig();
      const settings = normalizeLocalSpeechSettings(config.voice);
      const selection =
        settings.synthesisMode === 'online'
          ? resolveOnlineSpeechBinding(
              config.onlineModelProviders?.['speech-synthesis'],
              settings.onlineTtsModelRef,
              settings.onlineTtsBindingId,
              'tts',
            )
          : null;
      const configurationKey = JSON.stringify([
        getSpeechSynthesisSettingsKey(settings),
        ...(settings.synthesisMode === 'online'
          ? [
              selection?.provider.baseUrl,
              selection?.provider.apiKey,
              selection?.model.id,
              selection?.binding,
              selection ? resolveOnlineSpeechVoiceSelection(selection.model, selection.binding, settings.onlineTtsVoiceSelection) : null,
            ]
          : []),
      ]);
      if (configurationKey !== this.speechConfigurationKey) {
        this.speechConfigurationKey = configurationKey;
        this.localTtsAvailable = false;
        this.stopSpeech();
      }
      if (!settings.outputEnabled) {
        this.localTtsAvailable = false;
        this.stopSpeech();
        return;
      }
      const status =
        settings.synthesisMode === 'online'
          ? await window.electron.onlineTts.getStatus()
          : await window.electron.localTts.getStatus(settings.ttsModelId);
      if (!this.isConnected || generation !== this.localTtsStatusGeneration) return;
      this.localTtsAvailable = status.available;
      if (!this.localTtsAvailable) this.stopSpeech();
    } catch {
      if (!this.isConnected || generation !== this.localTtsStatusGeneration) return;
      this.localTtsAvailable = false;
      this.stopSpeech();
    }
  }

  private readonly handleSpeechConfigUpdated = (): void => {
    void this.refreshLocalTtsStatus();
  };

  private readonly handleSpeechEngineProgress = (status: OpenClawEngineStatus): void => {
    if (normalizeLocalSpeechSettings(configService.getConfig().voice).synthesisMode !== 'online')
      return;
    if (status.phase === EnginePhase.Running) {
      void this.refreshLocalTtsStatus();
      return;
    }
    this.localTtsStatusGeneration += 1;
    this.localTtsAvailable = false;
    this.stopSpeech();
  };

  private stopSpeech(): void {
    this.speechRequestGeneration += 1;
    if (this.speechAudio) {
      this.speechAudio.onended = null;
      this.speechAudio.onerror = null;
      this.speechAudio.pause();
    }
    this.speechAudio = null;
    if (this.speechObjectUrl) URL.revokeObjectURL(this.speechObjectUrl);
    this.speechObjectUrl = null;
    this.speechLoadingGroupKey = null;
    this.speechPlayingGroupKey = null;
  }

  private readonly handleSpeak = async (groupKey: string, text: string): Promise<void> => {
    if (this.speechLoadingGroupKey === groupKey || this.speechPlayingGroupKey === groupKey) {
      this.stopSpeech();
      return;
    }
    const controller = this._controller;
    if (!this.isConnected || !this.localTtsAvailable || !controller || !text.trim()) return;

    this.stopSpeech();
    const requestGeneration = this.speechRequestGeneration;
    this.speechLoadingGroupKey = groupKey;
    try {
      const result = await controller.speak(text);
      if (
        requestGeneration !== this.speechRequestGeneration ||
        this.speechLoadingGroupKey !== groupKey
      ) {
        return;
      }
      if (
        typeof result.audioBase64 !== 'string' ||
        !result.audioBase64 ||
        result.audioBase64.length > MAX_SPEECH_AUDIO_BASE64_LENGTH ||
        (result.mimeType !== undefined && !result.mimeType.startsWith('audio/'))
      ) {
        throw new Error('Invalid speech audio response.');
      }
      const bytes = Uint8Array.from(atob(result.audioBase64), char => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mimeType ?? 'audio/wav' }));
      const audio = new Audio(url);
      this.speechAudio = audio;
      this.speechObjectUrl = url;
      this.speechLoadingGroupKey = null;
      this.speechPlayingGroupKey = groupKey;
      audio.onended = () => {
        if (requestGeneration === this.speechRequestGeneration && this.speechAudio === audio) {
          this.stopSpeech();
        }
      };
      audio.onerror = () => {
        if (requestGeneration !== this.speechRequestGeneration || this.speechAudio !== audio) {
          return;
        }
        this.stopSpeech();
        window.dispatchEvent(
          new CustomEvent('app:showToast', { detail: i18nService.t('localTtsPlaybackFailed') }),
        );
      };
      await audio.play();
    } catch {
      if (requestGeneration !== this.speechRequestGeneration) return;
      this.stopSpeech();
      window.dispatchEvent(
        new CustomEvent('app:showToast', { detail: i18nService.t('localTtsPlaybackFailed') }),
      );
    }
  };

  private getSpeechState(groupKey: string): 'idle' | 'loading' | 'playing' {
    if (this.speechLoadingGroupKey === groupKey) return 'loading';
    if (this.speechPlayingGroupKey === groupKey) return 'playing';
    return 'idle';
  }

  // ─── Styles ─────────────────────────────────────────────────────────────

  private get animationWindow(): Window & typeof globalThis {
    return (this.ownerDocument.defaultView ?? window) as Window & typeof globalThis;
  }

  static styles = chatStyles;

  protected createRenderRoot(): HTMLElement | DocumentFragment {
    if (this.ownerDocument === document) return super.createRenderRoot();
    // Constructed stylesheets cannot be adopted by another document. Keep the
    // source registry for nested custom elements and materialize styles locally.
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    for (const sheet of (this.constructor as typeof LitElement).elementStyles) {
      const style = this.ownerDocument.createElement('style');
      style.textContent =
        'cssText' in sheet
          ? sheet.cssText
          : Array.from(sheet.cssRules, rule => rule.cssText).join('\n');
      root.appendChild(style);
    }
    this.renderOptions.renderBefore = root.firstChild;
    return root;
  }

  // ─── Rendering ──────────────────────────────────────────────────────────

  private messagesForPerspective(messages: GatewayMessage[]): GatewayMessage[] {
    if (this.peerPerspective) {
      let projected = this.peerPerspectiveHistory.get(messages);
      if (!projected) {
        // Incoming peer messages can carry the native assistant role. Project
        // their display side before timeline grouping, not only inside bubbles,
        // so they reset the local assistant's consecutive-message avatar slot.
        // A room-owned session also stores public group mirrors, including
        // borrowed-source replies. They are not this member's model execution.
        const parentKey = this.subagentParentSessionKey;
        const firstUserInput = parentKey ? messages.find(message => message.role === 'user') : undefined;
        const initialTask = firstUserInput && !firstUserInput.provenance &&
          !firstUserInput.__openclaw?.senderIdentity &&
          ((this.subagentTaskEntryId && firstUserInput.__openclaw?.id === this.subagentTaskEntryId) ||
            isSubagentTaskHistoryMessage(firstUserInput))
          ? firstUserInput : undefined;
        projected = messages
          .filter(message => !isPluginReplyMirror(message))
          .map(message => {
            if (message === initialTask) return withSubagentInputSender(message, parentKey);
            if (!isTrustedPeerInput(message)) return message;
            const input = message.role === 'assistant' ? { ...message, role: 'user' } : message;
            return parentKey ? withSubagentInputSender(input) : input;
          });
        this.peerPerspectiveHistory.set(messages, projected);
      }
      return projected;
    }
    let projected = this.peerFilteredHistory.get(messages);
    if (!projected) {
      projected = messages.filter(
        message => !isTrustedPeerInput(message) && !isTeamDiscussionInput(message),
      );
      this.peerFilteredHistory.set(messages, projected);
    }
    return projected;
  }

  render(): TemplateResult {
    this.historyPresentationRows = [];
    this.activeHistoryRowKeys = undefined;
    this.followingHistoryRows = undefined;
    this.historyReadingHandoffKey = undefined;
    this.directLiveReadingAnchor = undefined;
    this.retryCountdownAt = undefined;
    // Use controller state if available, otherwise use direct properties
    const ctrl = this._controller;
    const sourceActiveTurn = this.activeTurnForDisplay(ctrl);
    const loadedHistory = ctrl ? ctrl.getLoadedMessages() as GatewayMessage[] : this.messages;
    const sourcePersistedMessages = this.messagesForPerspective(loadedHistory);
    this.automaticErrorRetry.selectSession(this.productSessionId || null);
    const retryBinding = {
      sessionKey: ctrl?.state.sessionKey ?? sourceActiveTurn?.sessionKey ?? '',
      nativeSessionId: ctrl?.state.currentSessionId ?? ctrl?.state.transcript.sessionId ?? sourceActiveTurn?.sessionId ?? null,
    };
    this.automaticErrorRetry.refreshSettledChain(retryBinding, this.runTimings);
    const hiddenRetryRunIds = this.automaticErrorRetry.hiddenRuns(
      retryBinding, sourcePersistedMessages, sourceActiveTurn, this.runTimings,
    );
    const activeFailure = sourceActiveTurn !== null && isRetryFailureTurn(sourceActiveTurn);
    const observedRetry = this.automaticErrorRetry.progress(retryBinding, hiddenRetryRunIds, this.runTimings);
    const retryProgress = sourceActiveTurn && !activeFailure && observedRetry?.phase === AutomaticErrorRetryPhase.Eligible
      ? undefined : observedRetry;
    const retryUncertain = retryProgress?.phase === AutomaticErrorRetryPhase.Unknown ||
      retryProgress?.phase === AutomaticErrorRetryPhase.Cancelled;
    const retryBusy = Boolean(retryProgress) && !retryUncertain;
    const checkingRuns = this.automaticErrorRetry.hydrating
      ? this.automaticErrorRetry.checkingRuns(retryBinding, sourcePersistedMessages, sourceActiveTurn, this.runTimings)
      : undefined;
    const checkingActiveFailure = sourceActiveTurn !== null && activeFailure &&
      !hiddenRetryRunIds.has(sourceActiveTurn.runId) && checkingRuns?.has(sourceActiveTurn.runId) === true;
    const hiddenActiveFailureRuns = checkingActiveFailure
      ? new Set([...hiddenRetryRunIds, sourceActiveTurn.runId])
      : sourceActiveTurn && !activeFailure && hiddenRetryRunIds.has(sourceActiveTurn.runId)
        ? this.automaticErrorRetry.hiddenRuns(retryBinding, [], sourceActiveTurn, this.runTimings)
        : hiddenRetryRunIds;
    const retryHistoryKey = JSON.stringify([[...hiddenRetryRunIds].sort(), checkingRuns ? [...checkingRuns].sort() : null]);
    if (this.retryHistorySource !== sourcePersistedMessages || this.retryHistoryKey !== retryHistoryKey) {
      this.retryHistorySource = sourcePersistedMessages;
      this.retryHistoryKey = retryHistoryKey;
      this.retryHistoryMessages = projectRetryFailureMessages(sourcePersistedMessages, hiddenRetryRunIds, checkingRuns);
    }
    const activePersistedMessages = this.retryHistoryMessages;
    const activeTurn = projectRetryFailureTurn(
      withFailureDetailsForDisplay(sourceActiveTurn, sourcePersistedMessages), hiddenActiveFailureRuns,
    );
    const latestLiveReply = readLatestLiveAssistantReply(sourceActiveTurn);
    const replyOwner = readReplyHistoryOwner(latestLiveReply);
    const fallbackReply = latestLiveReply?.chatFallback && !replyOwner;
    let pendingMessage = (ctrl?.state.pendingUserMessage as GatewayMessage | null) ?? null;
    const compactionOwners =
      activeTurn?.items
        .filter(item => item.type === 'compaction')
        .map(item => [item.eventId, item.historyEntryId, item.message?.__openclaw?.id]) ?? [];
    const activeTurnHistoryKey = activeTurn
      ? `${activeTurn.runId}:${JSON.stringify(replyOwner ?? null)}:${fallbackReply ? 'fallback' : ''}:${activeTurn.status}:${[...activeTurn.toolById.keys()].join(
          ',',
        )}:${pendingMessage === null ? 'settled' : 'pending'}:${JSON.stringify(compactionOwners)}:${JSON.stringify(
          sourceActiveTurn?.items.filter(item => item.type === 'terminal').map(item => item.message),
        )}:${activeTurn.items.some(item => item.type === 'terminal')}`
      : 'idle';
    if (
      this.projectedActiveHistorySource !== activePersistedMessages ||
      this.projectedActiveTurnKey !== activeTurnHistoryKey
    ) {
      this.projectedActiveHistorySource = activePersistedMessages;
      this.projectedActiveTurnKey = activeTurnHistoryKey;
      this.projectedFollowingMessageId = sourceActiveTurn
        ? readMessageFollowingActiveTurn(activePersistedMessages, sourceActiveTurn.runId, replyOwner)
        : null;
      this.steeringHistoryOwners = sourceActiveTurn
        ? readSteeringHistoryOwners(activePersistedMessages, sourceActiveTurn.runId)
        : null;
      this.projectedActiveMessages = projectPersistedMessagesForActiveTurn(
        activePersistedMessages,
        sourceActiveTurn,
        pendingMessage,
        activeTurn,
        replyOwner,
        this.steeringHistoryOwners,
      );
    }
    let messages = this.projectedActiveMessages;
    if (ctrl) {
      const pending = projectNativePendingInputs(
        ctrl.state,
        messages,
        loadedHistory,
        false,
        this.pendingSteersInComposer,
      );
      messages = pending.messages;
      if (pending.suppressOptimistic) pendingMessage = null;
    }
    const persistedMessages = messages;
    this.forkEligibilityMessages = ctrl
      ? sourcePersistedMessages
      : persistedMessages;
    if (this.actionEligibilitySource !== this.forkEligibilityMessages) {
      this.actionEligibilitySource = this.forkEligibilityMessages;
      this.actionEligibilityIds = activeTranscriptEntryIds(this.forkEligibilityMessages);
    }
    const isStreaming = ctrl ? ctrl.state.chatSending : this.isStreaming;
    const lastSourceMessage = sourcePersistedMessages[sourcePersistedMessages.length - 1];
    const checkingHydration = sourceActiveTurn
      ? checkingActiveFailure
      : !isStreaming && checkingRuns !== undefined &&
        lastSourceMessage !== activePersistedMessages[activePersistedMessages.length - 1] &&
        !hiddenRetryRunIds.has(retryMessageRunId(lastSourceMessage) ?? '');
    const historyActionsAvailable = Boolean(
      ctrl &&
      ctrl.state.connected &&
      !ctrl.state.chatLoading &&
      !ctrl.state.historyLoadingOlder &&
      !ctrl.state.compactionInFlight,
    );
    this.assistantForkAvailable = historyActionsAvailable && Boolean(this.onAssistantMessageFork);
    this.userMessageHistoryActionsAvailable = Boolean(
      historyActionsAvailable &&
      !retryBusy &&
      !isStreaming &&
      ctrl?.state.pendingUserMessage === null,
    );
    this.actionableUserEntryId = this.userMessageHistoryActionsAvailable
      ? openClawEntryId(latestUserMessage(this.forkEligibilityMessages))
      : null;

    // Merge the optimistic prompt in turn order during session transitions.
    messages = mergePendingUserMessageForDisplay(messages, pendingMessage);

    const activeProjectionVariant = activeTurn
      ? activeTurn.status === 'running'
        ? `${activeTurn.runId}:running:${[...activeTurn.toolById.keys()].join(',')}`
        : `${activeTurn.runId}:${activeTurn.status}:${activeTurn.items
            .filter(item => item.type === 'content')
            .map(item => item.text)
            .join('\n')}`
      : 'idle';
    const displayRunTimings = this.runTimings.filter(timing =>
      !hiddenRetryRunIds.has(timing.rootRunId ?? timing.clientTurnId),
    );
    const latestRunTiming = displayRunTimings[displayRunTimings.length - 1] ?? null;
    const currentRunTiming = !this.useOpenRunTimingForActivity && latestRunTiming?.state === 'running'
      ? null
      : latestRunTiming;
    const processFoldOptions = {
      foldUnresolvedTools: true,
      showProcessTurnStatus: this.showProcessTurnStatus,
      activeRunId: sourceActiveTurn?.runId ??
        (currentRunTiming?.state === 'running' ? currentRunTiming.rootRunId : undefined),
      protectTrailingTurn: Boolean(
        activeTurn || isStreaming || currentRunTiming?.state === 'running',
      ),
    };
    const persistedRunTimings = displayRunTimings;
    const runTimingSignature = displayRunTimings
      .map(timing => JSON.stringify([timing.id, timing.rootRunId, timing.clientTurnId, timing.state,
        timing.startedAt, timing.endedAt, timing.executionTiming, timing.executionOutcome, timing.modelRef]))
      .join('|');
    const getHistoryTimeline = () =>
      this.persistedTimelineCache.get(
        {
          sessionKey: ctrl?.state.sessionKey ?? '',
          sessionId: ctrl?.state.currentSessionId ?? null,
          historyGeneration: ctrl?.state.transcript.historyGeneration ?? 0,
          messages: persistedMessages,
          pendingMessage,
          projectionVariant: activeProjectionVariant,
          runTimingSignature,
        },
        () => this.historyProcessIdentity.reconcile(
          coalesceAdjacentProcessSummaries(
            projectPersistedTimeline(messages, persistedRunTimings, {
              groupLiveToolFamilies: true,
              liveSteeringTurn: this.steeringHistoryOwners ? activeTurn ?? undefined : undefined,
            }),
          ),
          JSON.stringify([ctrl?.state.sessionKey ?? '', ctrl?.state.currentSessionId ?? null,
            ctrl?.state.transcript.historyGeneration ?? 0, ctrl?.state.client?.generation ?? 0]),
        ),
      );

    if (ctrl || activeTurn) {
      const historyTimeline = getHistoryTimeline();
      const liveTurn = projectLiveTurnAfterSteering(activeTurn, this.steeringHistoryOwners, historyTimeline);
      const placement = ctrl && this.steeringHistoryOwners
        ? projectLiveSteeringPlacement(sourceActiveTurn, liveTurn, {
          sessionId: ctrl.state.currentSessionId,
          historyGeneration: ctrl.state.transcript.historyGeneration,
          client: ctrl.state.client,
          clientGeneration: ctrl.state.client?.generation,
        }, historyTimeline, this.steeringHistoryOwners) : undefined;
      const { items: nativeTimeline, executionStartedAt, waitingStatus } = this.projectActiveTimeline(
        placement?.turn ?? liveTurn, placement?.boundaries,
      );
      const waitingRow = nativeTimeline.find(item => item.kind === 'waiting');
      const waitingLabel = waitingRow?.labelKey ?? (waitingRow?.stage === 'waiting-continuation'
        ? runProgressLabelKey(waitingRow.stage, waitingRow.activity)
        : undefined);
      const retryWaiting = executionStartedAt !== undefined && isUnconfirmedWaitingStatus(waitingStatus)
        ? undefined
        : projectRetryWaitingItem(retryProgress, activeTurn, nativeTimeline,
            checkingHydration && (sourceActiveTurn !== null ||
              !nativeTimeline.some(item => item.kind === 'waiting')));
      const transportStatus = ctrl?.state.transportStatus;
      const connectionWaiting: ActiveTurnTimelineItem | undefined = executionStartedAt !== undefined && !waitingStatus &&
        (retryWaiting || ctrl?.state.chatSending || activeTurn?.status === 'running') &&
        (transportStatus === 'disconnected' || transportStatus === 'reconnecting')
        ? { kind: 'waiting-status', key: 'waiting-status:connection', status: { kind: transportStatus, tone: 'warning' } }
        : undefined;
      const replacingWaiting = connectionWaiting ?? retryWaiting;
      this.retryCountdownAt = connectionWaiting ? undefined : retryWaiting?.retry?.retryAt;
      const activeTimeline = replacingWaiting
        ? [...nativeTimeline.filter(item => item.kind !== 'waiting' && item.kind !== 'waiting-status'), replacingWaiting]
        : nativeTimeline;
      traceTimelineProjection(
        ctrl?.state.sessionKey ?? activeTurn?.sessionKey ?? '',
        historyTimeline,
        activeTimeline,
      );
      const controllerTiming = ctrl?.getCurrentTurnTiming();
      const liveTiming = activeTurn
        ? (controllerTiming?.runId === activeTurn.runId ? controllerTiming : activeTurn)
        : (isStreaming && controllerTiming?.status === 'running' ? controllerTiming : null);
      const matchingReceipts = liveTiming ? displayRunTimings.filter(timing =>
        (timing.rootRunId ?? timing.clientTurnId) === liveTiming.runId,
      ) : [];
      const receipt = matchingReceipts.length === 1 ? matchingReceipts[0] : null;
      const interruptedHistory = !liveTiming && currentRunTiming?.state === 'aborted'
        ? lastHistoryMessage(historyTimeline) : undefined;
      const receiptAnchor = !liveTiming && currentRunTiming?.state === 'running'
        ? latestUserMessage(messages) : interruptedHistory?.message;
      const anchorRole = receiptAnchor?.role?.toLowerCase();
      const anchorRunId = gatewayMessageRunId(receiptAnchor);
      const trailingReceipt = currentRunTiming && (
        interruptedHistory?.runReceiptId === currentRunTiming.id ||
        ((anchorRole === 'user' || (interruptedHistory && anchorRole === 'assistant')) &&
          (anchorRunId
            ? anchorRunId === (currentRunTiming.rootRunId ?? currentRunTiming.clientTurnId)
            : readCommittedUserInputKey(receiptAnchor) === `${currentRunTiming.clientTurnId}:user`)))
        ? currentRunTiming : null;
      const activeFooterTiming = selectActiveTurnTiming(liveTiming, receipt) ?? trailingReceipt;
      const footerRunId = activeFooterTiming && ('runId' in activeFooterTiming
        ? activeFooterTiming.runId : activeFooterTiming.rootRunId ?? activeFooterTiming.clientTurnId);
      const footerExecutionStartedAt = executionStartedAt === undefined ? undefined
        : replacingWaiting || footerRunId !== this.executionStart?.runId ? null : executionStartedAt;
      const footerReceipt = receipt ?? trailingReceipt;
      const historyOwnsFooter = footerReceipt && footerReceipt.state !== 'running' && historyTimeline.some(item =>
        item.kind === 'history-message' && item.runReceiptId === footerReceipt.id,
      );
      const projectedFooter =
        (!activeTurn || !hiddenActiveFailureRuns.has(activeTurn.runId)) &&
        (activeTimeline.length > 0 || trailingReceipt ||
          (liveTiming?.status === 'running' && pendingMessage !== null))
          ? projectActiveTurnFooter(activeFooterTiming, Date.now(), footerExecutionStartedAt)
          : null;
      const activeTurnFooter = historyOwnsFooter ? null : projectedFooter;
      const liveRunExecution = this.showProcessTurnStatus && receipt && !historyOwnsFooter
        ? readRunProcessSummary(receipt) : undefined;
      const acpProgress = suppressAlreadyPresentedAcpTools(
        ctrl?.getAcpRunProgress() ?? null, historyTimeline, activeTimeline,
      );
      const historyProgress = acpProgress?.retired && pendingMessage === null &&
        (!sourceActiveTurn || (sourceActiveTurn.status === 'final' &&
          (sourceActiveTurn.runId === acpProgress.runId || sourceActiveTurn.runId === acpProgress.clientRunId) &&
          !activeTimeline.some(item => item.kind === 'content' && item.nativeRunId === sourceActiveTurn.runId &&
            !item.item.preambleItemId)))
        ? acpProgress : null;
      const displayHistory = this.projectHistoryWithAcpTools(historyTimeline, historyProgress);
      const persistedView = this.persistedTimelineRenderCache.get(
        displayHistory, processFoldOptions, this.projectedFollowingMessageId,
      );
      const timelineView = projectIncrementalTimelineView({
        persisted: persistedView,
        activeTimeline: projectAcpRunProgress(
          activeTimeline, displayHistory === historyTimeline ? acpProgress : null, sourceActiveTurn,
        ),
        suppressTrailingAssistantFooter: activeTurnFooter !== null || isStreaming,
        foldSettledTurn:
          activeTurn?.status === 'final' && !isStreaming && currentRunTiming?.state !== 'running',
        foldUnresolvedTools: true,
        showProcessTurnStatus: this.showProcessTurnStatus,
        liveRunExecution,
      });
      const motionRows = timelineView.activeHistoryKeys ? timelineView.activeRows : undefined;
      const previousMotionKeys = this.steeringMotionKeys;
      const motionRowsChanged = motionRows
        ? previousMotionKeys?.length !== motionRows.length ||
          motionRows.some(({ item }, index) => item.key !== previousMotionKeys[index])
        : previousMotionKeys !== undefined;
      if (motionRowsChanged) {
        this.steeringMotionKeys = motionRows?.map(({ item }) => item.key);
        this.restoreSteeringMotion = this.shadowRoot ? captureSteeringRowMotion(this.shadowRoot) : undefined;
      }
      const hasVisibleInterruptedTerminal = [
        ...timelineView.persistedRows,
        ...(timelineView.seamRow ? [timelineView.seamRow] : []),
        ...timelineView.activeRows,
      ].some(row => row.item.kind === 'terminal' && row.item.item.status === 'aborted');
      const interruptedTerminalFallback = shouldRenderInterruptedTerminalFallback(
        projectedFooter,
        hasVisibleInterruptedTerminal,
      )
        ? ({
            kind: 'terminal',
            key: `terminal:aborted:fallback:${activeTurn?.runId ?? trailingReceipt?.id ?? 'run'}`,
            item: {
              id: `terminal:aborted:fallback:${activeTurn?.runId ?? trailingReceipt?.id ?? 'run'}`,
              runId: activeTurn?.runId ?? trailingReceipt?.rootRunId ?? trailingReceipt?.clientTurnId ?? 'run',
              firstSeq: activeTurn?.lastAgentSeq ?? 0,
              lastSeq: activeTurn?.lastAgentSeq ?? 0,
              startedAt: projectedFooter?.completedAt ?? Date.now(),
              updatedAt: projectedFooter?.completedAt ?? Date.now(),
              type: 'terminal',
              status: 'aborted',
              message: i18nService.t('coworkRunInterruptedMessage'),
            },
          } satisfies ActiveTurnTimelineItem)
        : null;
      this.activeHistoryRowKeys = timelineView.activeHistoryKeys;
      this.followingHistoryRows = timelineView.followingRows;
      this.historyPresentationRows = timelineView.followingRows || this.activeHistoryRowKeys
        ? persistedView.rows : timelineView.persistedRows;
      this.resolveOpenProcessSummaryKey(
        this.historyPresentationRows,
        [
          ...(timelineView.seamRow ? [timelineView.seamRow.item] : []),
          ...timelineView.activeRows.flatMap(({ item }) => this.activeHistoryRowKeys?.has(item.key) ? [] : [item]),
        ],
        createProcessSummarySessionIdentity({
          sessionKey: ctrl?.state.sessionKey ?? activeTurn?.sessionKey ?? '',
          sessionId:
            ctrl?.state.currentSessionId ??
            ctrl?.state.transcript.sessionId ??
            activeTurn?.sessionId ??
            null,
          historyGeneration: ctrl?.state.transcript.historyGeneration ?? 0,
        }),
      );
      this.syncFollowPresentation(ctrl ? this.processMotionScope : 'direct',
        !timelineView.followingRows?.length &&
        (isStreaming || activeTurn?.status === 'running' || timelineView.activeRows.some(({ item }) =>
          item.kind === 'content' && item.item.preambleItemId === undefined)));
      if (!ctrl && this.directReply) {
        const bodies = timelineView.activeRows.flatMap(({ item }) =>
          item.kind === 'content' && item.item.preambleItemId === undefined ? [item] : []);
        // The direct host supplies one final body for this run. Only a
        // single visible body has an unambiguous anchor in that projection.
        if (bodies.length === 1 && bodies[0].nativeRunId === this.directReply.runId) {
          this.directLiveReadingAnchor = {
            rowKey: bodies[0].key, anchor: directReplyReadingAnchor(this.directReply),
          };
        }
      }
      const historyReadingHandoff = this.resolveHistoryAnswerHandoffs(timelineView);
      this.historyReadingHandoffKey = historyReadingHandoff?.key;
      const voiceTranscripts = ctrl?.getLiveVoiceTranscripts() ?? [];
      const state = ctrl?.state;
      const historyReady = state?.connected && state.initialHistoryReady && !state.historyReadFailed;
      const hasOlder = state?.historyHasMore === true;
      const olderStatus = historyReady ? state.olderHistory.status : undefined;
      const loadingOlder = olderStatus === OlderHistoryStatus.Loading;
      const olderFailed = olderStatus === OlderHistoryStatus.Failed && hasOlder;
      const emptyHistory = this.showHistoryEmptyState && historyReady && !state.localPlaceholder &&
        !isStreaming && !pendingMessage && !activeTurnFooter && !interruptedTerminalFallback && !voiceTranscripts.length &&
        !persistedView.rows.length && !timelineView.activeRows.length && !timelineView.seamRow;
      const showLoaded = !emptyHistory && olderStatus === OlderHistoryStatus.Loaded;
      const emptyReadUnconfirmed = emptyHistory && !hasOlder && state.transcript.historySource !== 'gateway';
      return html`
        <div class="chat-shell">
          ${this.renderMinimap(timelineView.minimapPrefix, timelineView.minimapTail)}
          <div class="history-page-loading" role="status" tabindex="-1">
            ${loadingOlder || olderFailed || showLoaded
              ? html`<div class="history-page-loading__label" ?data-loaded=${showLoaded}>
                  ${loadingOlder ? html`<span class="history-page-loading__spinner" aria-hidden="true"></span>` : nothing}
                  <span>${i18nService.t(loadingOlder ? 'coworkLoadingOlderMessages'
                    : olderFailed ? 'coworkOlderMessagesFailed' : 'coworkOlderMessagesLoaded')}</span>
                </div>`
              : nothing}
          </div>
          ${emptyHistory && !loadingOlder ? html`<div class="history-empty">
            <span role="status">${i18nService.t(emptyReadUnconfirmed
              ? state.chatLoading ? 'storageHistoryLoading' : 'coworkHistoryUnconfirmed'
              : hasOlder ? 'coworkNoVisibleRecentMessages' : 'coworkNoHistoryMessages')}</span>
            ${emptyReadUnconfirmed && !state.chatLoading
              ? html`<button type="button" @click=${(event: Event) => {
                    this.focusHistoryStatus(event);
                    void ctrl?.loadHistory(true);
                  }}>${i18nService.t('storageHistoryRetry')}</button>`
              : nothing}
          </div>` : nothing}
          <div
            class="chat-container"
            role="log"
            ?data-compact-process=${this.showProcessTurnStatus}
            ?data-following-history=${Boolean(timelineView.followingRows?.length)}
            aria-busy=${activeTurn?.status === 'running' || isStreaming || retryBusy}
          >
            <div class="sr-only" role="status" aria-live="polite">
              ${retryWaiting ? nothing : waitingLabel
                ? i18nService.t(waitingLabel)
                : activeTurn && (activeTurn.status !== 'error' || !hiddenActiveFailureRuns.has(activeTurn.runId))
                  ? i18nService.t(this.activeTurnStatusKey(activeTurn)) : nothing}
            </div>
            ${this.renderPersistedRows(timelineView.persistedRows, 'history',
              historyReadingHandoff?.viewport === 'history' ? historyReadingHandoff : undefined)}
            ${
              timelineView.seamRow
                ? this.renderVisibleTimelineItem(
                    timelineView.seamRow.item,
                    timelineView.seamRow.showAvatar,
                    timelineView.seamRow.showFooter,
                  )
                : nothing
            }
            ${repeat(
              timelineView.activeRows,
              row => row.item.key,
              row => {
                const childAnchor = historyReadingHandoff?.viewport === 'active' &&
                  historyReadingHandoff.enclosingProcess?.key === row.item.key ? historyReadingHandoff.key : undefined;
                const content = this.renderVisibleTimelineItem(row.item, row.showAvatar, row.showFooter, false, childAnchor);
                return timelineView.activeHistoryKeys?.has(row.item.key)
                  ? html`<div class="history-viewport-row" data-history-key=${row.item.key}>${content}</div>`
                  : content;
              },
            )}
            ${repeat(
              voiceTranscripts,
              entry => entry.key,
              entry => renderMessageBlock({
                kind: 'group', key: entry.key, role: entry.role,
                messages: [{ key: entry.key, message: { role: entry.role,
                  content: [{ type: 'text', text: entry.text }], timestamp: entry.timestamp } }],
                timestamp: entry.timestamp, isStreaming: !entry.final,
              }, {
                assistantName: this.assistantName, assistantAvatar: this.assistantAvatar,
                showFooter: false,
                workingDirectory: this.workingDirectory, sessionKey: this.mediaSessionKey,
                onOpenFile: this.onOpenFile,
              }),
            )}
            ${
              interruptedTerminalFallback
                ? renderTimelineItem(interruptedTerminalFallback)
                : nothing
            }
            ${
              activeTurnFooter
                ? html`
                    <section
                      class="active-turn chat-group chat-group--assistant chat-group--continuation"
                    >
                      <div class="chat-group__avatar" aria-hidden="true"></div>
                      <footer class="chat-group__content active-turn__footer">
                        ${this.activeTurnFooter(
                          activeTurnFooter,
                          messages,
                          activeFooterTiming,
                          activeTimeline.some(
                            item => item.kind === 'waiting' && (item.startedAt !== undefined || item.executionStartedAt != null),
                          ),
                        )}
                      </footer>
                    </section>
                  `
                : nothing
            }
            ${timelineView.followingRows
              ? this.renderPersistedRows(timelineView.followingRows, FOLLOWING_HISTORY_VIEWPORT,
                  historyReadingHandoff?.viewport === FOLLOWING_HISTORY_VIEWPORT ? historyReadingHandoff : undefined)
              : nothing}
            ${
              ctrl
                ? html`
                    <button
                      type="button"
                      class="new-messages-indicator"
                      data-jump-to-latest
                      hidden
                      aria-label=${i18nService.t('coworkJumpToLatest')}
                      title=${i18nService.t('coworkJumpToLatest')}
                      @click=${() => this._controller?.showLatestHistory()}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6 9l6 6 6-6"></path>
                      </svg>
                    </button>
                  `
                : nothing
            }
          </div>
        </div>
      `;
    }

    // Direct-property mode remains for standalone consumers without a controller.
    this.steeringMotionKeys = undefined;
    const stream = this.stream;
    this.syncFollowPresentation('direct', Boolean(isStreaming || stream));

    if (!isStreaming && !stream) {
      const historyTimeline = getHistoryTimeline();
      const { rows: visibleRows, minimapPrefix, minimapTail } = this.persistedTimelineRenderCache.get(
        historyTimeline,
        processFoldOptions,
      );
      this.historyPresentationRows = visibleRows;
      this.resolveOpenProcessSummaryKey(
        visibleRows,
        [],
        'direct',
      );
      const historyHandoff = this.directReply
        ? this.resolveHistoryAnswerHandoffs({ activeRows: [], persistedRows: visibleRows })
        : undefined;
      this.historyReadingHandoffKey = historyHandoff?.key;
      return html`
        <div class="chat-shell">
          ${this.renderMinimap(minimapPrefix, minimapTail)}
          <div class="chat-container" role="log">
            ${this.renderPersistedRows(visibleRows, 'history', historyHandoff)}
            ${checkingHydration
              ? renderReadingIndicatorGroup({ label: i18nService.t('coworkErrorRetryChecking') })
              : nothing}
          </div>
        </div>
      `;
    }

    const hasAssistantStream = Boolean(stream && stream.trim().length > 0);
    const shouldRenderWaitingStream = isStreaming && !hasAssistantStream;
    // A pending turn without content is rendered explicitly below. Passing an
    // empty string into buildChatItems would create a second waiting bubble.
    const displayStream = shouldRenderWaitingStream ? null : stream;
    const items = this.buildItems(messages, [], [], displayStream);
    const minimapEntries = projectChatMinimapEntries(getHistoryTimeline(), displayStream);
    // Always render the chat container — never show "No messages"
    return html`
      <div class="chat-shell">
        ${this.renderMinimap(minimapEntries)}
        <div class="chat-container" role="log" aria-busy=${isStreaming}>
          <div class="sr-only" role="status" aria-live="polite">
            ${shouldRenderWaitingStream ? i18nService.t('coworkRunStateStarting') : nothing}
          </div>
          ${this.renderItems(items)}
          ${
            shouldRenderWaitingStream
              ? renderStreamingGroup('', this.streamStartedAt ?? Date.now(), null, {
                  showAvatar: !items.some(
                    item => item.kind === 'group' && item.role === 'assistant',
                  ),
                })
              : nothing
          }
        </div>
      </div>
    `;
  }

  private syncFollowPresentation(scope: string | null, hasLiveOutput: boolean): void {
    const previous = this.followPresentation?.scope === scope ? this.followPresentation : undefined;
    const state = this._controller?.state;
    const historyReady = state?.initialHistoryReady === true && !state.historyReadFailed &&
      state.transcript.historySource === 'gateway';
    const continuing = previous !== undefined && (!historyReady || previous.historyReady);
    if (!continuing) this.chatScrollController.cancelFollowMotion();
    // Follow the rendered height across the last live commit and its final
    // replacement. Text lengths cannot tell whether the layout has grown.
    this.followPresentation = {
      scope,
      historyReady: historyReady || previous?.historyReady === true,
      hasLiveOutput,
      smoothGrowth: continuing && (previous.hasLiveOutput || hasLiveOutput),
    };
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribeMessagePresentation ??= subscribeMessagePresentation(this.handleMessagePresentationChanged);
    if (this._controller && !this._controllerUnsubscribe)
      this.subscribeController(this._controller);
    this.observeAcpRunProgress();
    this.requestUpdate();
    this.addEventListener(NATIVE_WIDGET_CONTEXT_REQUEST, this.handleWidgetContext);
    this.addEventListener(WEBPAGE_EMBED_CONTEXT_REQUEST, this.handleWebpageEmbedContext);
    this.addEventListener(McpAppEvent.ContextRequest, this.handleMcpAppContext);
    this.addEventListener(TOOL_OUTPUT_REQUEST, this.handleToolOutputRequest);
    this.messageThemeObserver = new MutationObserver(() => {
      this.renderRoot
        .querySelectorAll<HTMLElement>('.mermaid-block')
        .forEach(block => delete block.dataset.mermaidRendered);
      void this.renderMermaidDiagrams();
    });
    this.messageThemeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    this.chatScrollController.connect(this);
    this.renderRoot?.addEventListener('click', this.handleMarkdownClick);
    this.renderRoot?.addEventListener('contextmenu', this.handleInlineImageContextMenu);
    this.renderRoot?.addEventListener('keydown', this.handleTimelineKeyDown);
    this.renderRoot?.addEventListener('toggle', this.handleEditDiffToggle, true);
    this.addEventListener('scroll', this.handleMermaidVisibilityScroll, { passive: true });
    this.addEventListener('scroll', this.handleMinimapScroll, { passive: true });
    window.addEventListener('config-updated', this.handleSpeechConfigUpdated);
    this.unsubscribeSpeechEngine =
      window.electron?.openclaw?.engine?.onProgress?.(this.handleSpeechEngineProgress) ?? null;
    this.unsubscribeLocalSpeechModels =
      window.electron?.localSpeechModels?.onChanged?.(status => {
        if (status.kind === LocalSpeechModelKind.Tts) void this.refreshLocalTtsStatus();
      }) ?? null;
    void this.refreshLocalTtsStatus();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.automaticErrorRetry.dispose();
    this.unsubscribeMessagePresentation?.();
    this.unsubscribeMessagePresentation = null;
    this.removeEventListener(NATIVE_WIDGET_CONTEXT_REQUEST, this.handleWidgetContext);
    this.removeEventListener(WEBPAGE_EMBED_CONTEXT_REQUEST, this.handleWebpageEmbedContext);
    getWebpageEmbedPresentations(this.ownerDocument).refresh(this);
    getNativeWidgetPresentations(this.ownerDocument).refresh(this);
    this.removeEventListener(McpAppEvent.ContextRequest, this.handleMcpAppContext);
    this.richMessageControls?.dispose();
    this.richMessageControls = null;
    this.removeEventListener(TOOL_OUTPUT_REQUEST, this.handleToolOutputRequest);
    this.messageThemeObserver?.disconnect();
    this.messageThemeObserver = null;
    this.chatScrollController.disconnect();
    this.followPresentation = undefined;
    this.scrollbarRenderDeferred = false;
    this.scrollbarDeferredProperties.clear();
    for (const resolve of this.scrollbarRenderWaiters.splice(0)) resolve();
    this.streamRenderScheduler.dispose();
    this.persistedTimelineCache.clear();
    this.persistedTimelineRenderCache.clear();
    this.historyRenderScheduler.clear();
    this.historyDisclosureState.reset(null);
    this.processViewportLayouts.clear();
    this.completedProcessMotion.reset(null);
    this.workingTailMotion.reset(null);
    this.messageDisclosureState.reset(null);
    this.thinkingContentPresentation.reset(null);
    this.processSummaryTakeoverTracker.clear();
    this.collapsedProcessSummaryTakeoverTracker.clear();
    this.localTtsStatusGeneration += 1;
    this.localTtsAvailable = false;
    this.stopSpeech();
    this.processSummarySessionIdentity = null;
    this.renderedOpenProcessSummaryKey = null;
    this.renderedCollapsedProcessSummaryKeys = new Set();
    this.renderRoot?.removeEventListener('click', this.handleMarkdownClick);
    this.renderRoot?.removeEventListener('contextmenu', this.handleInlineImageContextMenu);
    this.renderRoot?.removeEventListener('keydown', this.handleTimelineKeyDown);
    this.renderRoot?.removeEventListener('toggle', this.handleEditDiffToggle, true);
    this.removeEventListener('scroll', this.handleMermaidVisibilityScroll);
    this.removeEventListener('scroll', this.handleMinimapScroll);
    window.removeEventListener('config-updated', this.handleSpeechConfigUpdated);
    this.unsubscribeSpeechEngine?.();
    this.unsubscribeSpeechEngine = null;
    this.unsubscribeLocalSpeechModels?.();
    this.unsubscribeLocalSpeechModels = null;
    if (this.mermaidScrollFrame !== null)
      this.animationWindow.cancelAnimationFrame(this.mermaidScrollFrame);
    this.mermaidScrollFrame = null;
    if (this.editDiffMonacoFrame !== null)
      this.animationWindow.cancelAnimationFrame(this.editDiffMonacoFrame);
    this.editDiffMonacoFrame = null;
    this.editDiffMonacoController.dispose();
    this.stopActiveTurnClock();
    this.unsubscribeController();
  }

  protected firstUpdated(): void {
    this.animationWindow.requestAnimationFrame(() => void this.renderMermaidDiagrams());
  }

  protected shouldUpdate(changedProperties: Map<string | number | symbol, unknown>): boolean {
    if (!this.isConnected) return false;
    const controller = this._controller;
    const scope = [
      controller, this.productSessionId, controller?.state.sessionKey,
      controller?.state.currentSessionId ?? controller?.state.transcript.sessionId,
    ] as const;
    if (this.chatScrollController.isDraggingScrollbar) {
      if (scope.every((value, index) => value === this.renderedScrollScope?.[index])) {
        this.scrollbarRenderDeferred = true;
        for (const [key, value] of changedProperties) {
          if (!this.scrollbarDeferredProperties.has(key))
            this.scrollbarDeferredProperties.set(key, value);
        }
        return false;
      }
      // The old transcript's drag cannot defer the new transcript's first paint.
      this.chatScrollController.reset();
    }
    this.renderedScrollScope = scope;
    for (const [key, value] of this.scrollbarDeferredProperties) {
      if (!changedProperties.has(key)) changedProperties.set(key, value);
    }
    this.scrollbarDeferredProperties.clear();
    this.scrollbarRenderDeferred = false;
    return true;
  }

  protected willUpdate(changedProperties: Map<string | number | symbol, unknown>): void {
    this.renderStartedAt = performance.now();
    if (changedProperties.has('subagentParentSessionKey') || changedProperties.has('subagentTaskEntryId')) {
      this.peerPerspectiveHistory = new WeakMap();
    }
    this.historyDisclosureState.capture(this.renderRoot);
    this.completedProcessMotion.capture(this.renderRoot);
    this.workingTailMotion.capture(this.renderRoot, this.chatScrollController.state.mode === 'follow');
    this.messageDisclosureState.capture(this.renderRoot as ShadowRoot);
    // Native details changes open synchronously; its toggle event is queued.
    // Capture before a stream/page commit can restore an older preference.
    this.renderRoot
      .querySelectorAll<HTMLDetailsElement>('details[data-tool-identity]')
      .forEach(details => this.richMessageControls?.rememberTool(details));
    // Stream/clock ticks only change the live lane. Any presentation property
    // change invalidates the retained history templates, including search/TTS.
    if (
      [...changedProperties.keys()].some(
        key =>
          ![
            'activeTurn',
            'stream',
            'streamStartedAt',
            'isStreaming',
            'openProcessSummaryKey',
            'collapsedProcessSummaryKeys',
            'processSummariesExpanded',
          ].includes(String(key)),
      )
    ) {
      this.persistedRenderRevision += 1;
    }
    const focusedKey =
      this.renderRoot?.querySelector<HTMLElement>('[data-process-summary-key]:focus')?.dataset
        .processSummaryKey ?? null;
    this.focusedProcessSummaryKeyBeforeRender =
      focusedKey === this.openProcessSummaryKey ? focusedKey : null;
    const focusedElement = this.shadowRoot?.activeElement;
    const completedKey = focusedElement?.closest<HTMLElement>('[data-completed-process-key]')?.dataset.completedProcessKey;
    const processId = focusedElement?.closest<HTMLElement>('[data-live-process-id]')?.dataset.liveProcessId;
    const liveSummary = focusedElement?.closest('.process-summary-group');
    const heading = liveSummary?.firstElementChild;
    const summary = !completedKey && isDomHTMLElement(heading) ? heading.dataset : undefined;
    this.liveProcessFocus = focusedElement && (processId || summary?.processSummaryKey)
      ? { element: focusedElement, processId, summaryKey: summary?.processSummaryKey,
          summaryTail: summary?.processSummaryTail } : null;
    this.completedProcessFocus = isDomHTMLElement(focusedElement) && completedKey ? {
      element: focusedElement,
      key: completedKey,
      sources: this.historyDisclosureState.completedProcessSources(completedKey),
      scope: this.processSummarySessionIdentity,
      toolIdentity: focusedElement.closest<HTMLElement>('[data-tool-identity]')?.dataset.toolIdentity,
    } : null;
    if (changedProperties.has('processSummariesExpanded')) {
      this.completedProcessMotion.reset(null);
      this.historyDisclosureState.clear();
      this.openProcessSummaryKey = null;
      this.renderedOpenProcessSummaryKey = null;
      this.collapsedProcessSummaryKeys = new Set();
      this.renderedCollapsedProcessSummaryKeys = new Set();
      this.processSummaryTakeoverTracker.clear();
      this.collapsedProcessSummaryTakeoverTracker.clear();
    }
    const ctrl = this._controller;
    const historyMayTakeOver = this.followPresentation?.hasLiveOutput === true &&
      this.chatScrollController.state.mode === 'follow' && (ctrl
        ? ctrl.state.transcript.activeTurn?.status !== 'running' ||
          this.messagesForPerspective(ctrl.getLoadedMessages() as GatewayMessage[]) !== this.retryHistorySource
        : Boolean(this.directReply && !this.activeTurn && !this.isStreaming));
    this.chatScrollController.beforeRender(historyMayTakeOver);
  }

  protected updated(changedProperties?: Map<string | number | symbol, unknown>): void {
    this.restoreSteeringMotion?.();
    this.restoreSteeringMotion = undefined;
    this.syncWidgetContexts();
    this.syncPendingInputReadFailure();
    traceTimelineDom(this._controller?.state.sessionKey ?? '', this.shadowRoot);
    this.syncActiveTurnClock();
    if (
      this.focusedProcessSummaryKeyBeforeRender !== null &&
      this.focusedProcessSummaryKeyBeforeRender !== this.renderedOpenProcessSummaryKey &&
      this.renderedOpenProcessSummaryKey !== null
    ) {
      this.focusProcessSummary(this.renderedOpenProcessSummaryKey);
    }
    this.focusedProcessSummaryKeyBeforeRender = null;
    this.restoreFoldedLiveProcessFocus();
    const transcriptRevision =
      this._controller?.state.transcript.revision ??
      this.messages.length + (this.stream?.length ?? 0) + (this.activeTurn?.lastAgentSeq ?? 0);
    const displayActiveTurn = this.activeTurnForDisplay(this._controller);
    const activeContentDisplaySignature = this.searchQuery.trim()
      ? (displayActiveTurn?.items
          .filter(item => item.type === 'content')
          .map(item => `${item.id}:${item.text.length}`)
          .join('|') ?? '')
      : '';
    this.richMessageControls ??= new RichMessageControls(this.renderRoot as ShadowRoot, element =>
      this.chatScrollController.preserveAnchorForInteraction(element),
    );
    this.richMessageControls.reset(
      this._controller?.state.sessionKey ?? '',
      this.processSummarySessionIdentity ?? '',
    );
    this.richMessageControls.onQuote = this.onMessageQuote;
    this.messageDisclosureState.reset(this.processSummarySessionIdentity ?? 'direct');
    this.messageDisclosureState.restore(this.renderRoot as ShadowRoot);
    this.richMessageControls.sync();
    this.syncReturningProcessSummaries();
    this.restoreCompletedProcessFocus();
    this.completedProcessMotion.afterRender();
    this.workingTailMotion.afterRender(this.renderRoot);
    this.chatScrollController.afterRender(
      transcriptRevision, this.historyReadingHandoffKey, this.followPresentation?.smoothGrowth,
    );
    this.syncScrollIndicator();
    this.scheduleEditDiffMonacoSync();
    if (changedProperties?.has('searchQuery') || changedProperties?.has('searchCaseSensitive')) {
      this.activeSearchIndex = -1;
      this.clearSearchMarks();
    }
    const searchEnhancementKey = `${this.searchQuery}:${this.searchCaseSensitive}:${transcriptRevision}:${activeContentDisplaySignature}`;
    if (searchEnhancementKey !== this.lastSearchEnhancementKey) {
      this.lastSearchEnhancementKey = searchEnhancementKey;
      this.animationWindow.requestAnimationFrame(() => this.emitSearchMatchCount());
    }
    const completedContent =
      displayActiveTurn?.items.filter(
        item => item.type === 'content' && item.status !== 'streaming',
      ) ?? [];
    const completedContentKey = completedContent
      .map(item => `${item.id}:${item.lastSeq}`)
      .join('|');
    const outputReadContext = [
      this._controller?.state.client,
      this._controller?.state.hello,
      this._controller?.state.connected,
      this._controller?.state.sessionKey,
      this._controller?.state.currentSessionId,
    ];
    if (outputReadContext.some((value, index) => value !== this.outputReadContext[index])) {
      this.renderRoot
        .querySelectorAll<ToolOutput>('justdo-tool-output')
        .forEach(output => output.cancelLoad());
      this.outputReadContext = outputReadContext;
    }
    const mermaidEnhancementKey = `${this.persistedTimelineCache.revision}:${completedContentKey}`;
    if (mermaidEnhancementKey !== this.lastMermaidEnhancementKey) {
      this.lastMermaidEnhancementKey = mermaidEnhancementKey;
      this.animationWindow.requestAnimationFrame(() => void this.renderMermaidDiagrams());
    }
    this.historyRenderScheduler.afterCommit(performance.now() - this.renderStartedAt);
    for (const resolve of this.scrollbarRenderWaiters.splice(0)) resolve();
  }

  private syncScrollIndicator(): void {
    this.thinkingContentPresentation.syncScrollMode();
    // Layout-dependent scroll state only changes this control, not the transcript.
    const indicator = this.renderRoot?.querySelector<HTMLButtonElement>('[data-jump-to-latest]');
    if (!indicator) return;
    indicator.hidden =
      this.chatScrollController.state.mode !== 'paused' || !this.chatScrollController.canScrollDown;
  }

  private syncActiveTurnClock(): void {
    const isRunning =
      (this.retryCountdownAt !== undefined && Date.now() < this.retryCountdownAt) ||
      this._controller?.state.runActivity != null ||
      (this.useOpenRunTimingForActivity &&
        this.runTimings[this.runTimings.length - 1]?.state === 'running') ||
      this._controller?.getCurrentTurnTiming()?.status === 'running' ||
      this.activeTurn?.status === 'running' ||
      this._controller?.state.compactionInFlight === true;
    if (isRunning && this.activeTurnClockTimer === null) {
      this.activeTurnClockTimer = setInterval(() => this.requestUpdate(), 1_000);
      return;
    }
    if (!isRunning) this.stopActiveTurnClock();
  }

  private stopActiveTurnClock(): void {
    if (this.activeTurnClockTimer === null) return;
    clearInterval(this.activeTurnClockTimer);
    this.activeTurnClockTimer = null;
  }

  private focusProcessSummary(key: string): void {
    Array.from(this.renderRoot.querySelectorAll<HTMLElement>('[data-process-summary-key]'))
      .find(element => element.dataset.processSummaryKey === key)
      ?.focus({ preventScroll: true });
  }

  private restoreFoldedLiveProcessFocus(): void {
    const focus = this.liveProcessFocus;
    this.liveProcessFocus = null;
    if (!focus?.target || focus.element.isConnected || this.shadowRoot?.activeElement) return;
    const documentFocus = this.ownerDocument.activeElement;
    if (documentFocus && documentFocus !== this.ownerDocument.body && documentFocus !== this) return;

    if (focus.target.kind === 'completed-process') {
      const key = focus.target.key;
      Array.from(this.renderRoot.querySelectorAll<HTMLDetailsElement>('[data-completed-process-key]'))
        .find(element => element.dataset.completedProcessKey === key)
        ?.querySelector<HTMLElement>('summary')
        ?.focus({ preventScroll: true });
      return;
    }
    this.focusProcessSummary(focus.target.key);
  }

  private restoreCompletedProcessFocus(): void {
    const focus = this.completedProcessFocus;
    this.completedProcessFocus = null;
    if (!focus || focus.scope !== this.processSummarySessionIdentity || focus.element.isConnected ||
      this.shadowRoot?.activeElement) return;

    const documentFocus = this.ownerDocument.activeElement;
    if (documentFocus && documentFocus !== this.ownerDocument.body && documentFocus !== this) return;

    const processes = [...this.renderRoot.querySelectorAll<HTMLDetailsElement>('[data-completed-process-key]')];
    const key = this.historyDisclosureState.completedProcessMatch(
      focus.key, processes.map(process => process.dataset.completedProcessKey!), focus.sources, focus.toolIdentity,
    );
    const process = processes.find(candidate => candidate.dataset.completedProcessKey === key);
    if (!process) return;

    if (process.open && focus.toolIdentity) {
      [...process.querySelectorAll<HTMLDetailsElement>('[data-tool-identity]')]
        .find(details => details.dataset.toolIdentity === focus.toolIdentity)
        ?.querySelector<HTMLElement>('summary')
        ?.focus({ preventScroll: true });
    }
    if (!this.shadowRoot?.activeElement) {
      process.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
    }
  }

  private resolveOpenProcessSummaryKey(
    rows: readonly VisibleTimelineRow[],
    activeItems: readonly VisibleTimelineItem[],
    sessionIdentity: string,
  ): void {
    const motionScope = JSON.stringify([
      sessionIdentity,
      this._controller?.state.client?.generation ?? 0,
      this.historyOwnerRevision,
    ]);
    const focus = this.liveProcessFocus;
    if (focus && this.processMotionScope === motionScope) {
      const containsProcess = (item: VisibleTimelineItem) => item.kind === 'process-summary' &&
        (item.key === focus.summaryKey || item.items.some(process => process.id === focus.processId ||
          (focus.summaryTail && JSON.stringify([process.type, process.id]) === focus.summaryTail)));
      const matches = activeItems.filter(item => containsProcess(item) ||
        (item.kind === 'completed-process' && item.items.some(containsProcess)));
      if (matches.length === 1) focus.target = matches[0];
    }
    this.processMotionScope = motionScope;
    this.completedProcessMotion.reset(motionScope);
    this.workingTailMotion.reset(motionScope);
    let persisted = this.persistedProcessSummaries.get(rows);
    if (!persisted) {
      persisted = unfoldProcessItems(rows.map(row => row.item))
        .filter((item): item is ProcessSummaryTimelineItem => item.kind === 'process-summary');
      this.persistedProcessSummaries.set(rows, persisted);
    }
    const active = unfoldProcessItems(activeItems)
      .filter((item): item is ProcessSummaryTimelineItem => item.kind === 'process-summary');
    const signature = JSON.stringify(active.map(item => [item.key, item.runId,
      item.items.map(process => [process.id, process.lastSeq])]));
    const previous = this.processResolution;
    if (previous?.persisted === persisted && previous.active === signature &&
      previous.scope === sessionIdentity && previous.open === this.openProcessSummaryKey &&
      previous.collapsed === this.collapsedProcessSummaryKeys &&
      previous.expanded === this.processSummariesExpanded) return;
    if (this.processSummarySessionIdentity !== sessionIdentity) {
      this.historyDisclosureState.reset(sessionIdentity);
      this.processViewportLayouts.clear();
      this.thinkingContentPresentation.reset(sessionIdentity);
      this.processSummaryTakeoverTracker.clear();
      this.collapsedProcessSummaryTakeoverTracker.clear();
      this.processSummarySessionIdentity = sessionIdentity;
      this.renderedOpenProcessSummaryKey = null;
      this.renderedCollapsedProcessSummaryKeys = new Set();
    } else {
      const sourceItems = [...persisted, ...active];
      this.renderedOpenProcessSummaryKey = this.processSummaryTakeoverTracker.resolve(
        this.openProcessSummaryKey,
        sourceItems,
      );
      let collapsed: ReadonlySet<string> = this.processSummariesExpanded
        ? this.collapsedProcessSummaryTakeoverTracker.resolve(
            this.collapsedProcessSummaryKeys,
            sourceItems,
          )
        : new Set();
      if (
        collapsed.size !== this.renderedCollapsedProcessSummaryKeys.size ||
        [...collapsed].some(key => !this.renderedCollapsedProcessSummaryKeys.has(key))
      ) {
        this.renderedCollapsedProcessSummaryKeys = collapsed;
      }
    }
    // Reconcile while rendering so Lit consumes the derived state in this update.
    this.openProcessSummaryKey = this.renderedOpenProcessSummaryKey;
    if (
      this.collapsedProcessSummaryKeys.size !== this.renderedCollapsedProcessSummaryKeys.size ||
      [...this.collapsedProcessSummaryKeys].some(
        key => !this.renderedCollapsedProcessSummaryKeys.has(key),
      )
    ) {
      this.collapsedProcessSummaryKeys = this.renderedCollapsedProcessSummaryKeys;
    }
    this.processResolution = { persisted, active: signature, scope: sessionIdentity,
      open: this.openProcessSummaryKey, collapsed: this.collapsedProcessSummaryKeys,
      expanded: this.processSummariesExpanded };
  }

  private syncReturningProcessSummaries(): void {
    const returning = this.historyDisclosureState.returningSummaries(
      [...this.renderRoot.querySelectorAll<HTMLElement>('[data-process-summary-key]')]
        .map(element => element.dataset.processSummaryKey!),
    );
    if (!this.processSummariesExpanded && returning.open) {
      this.renderedOpenProcessSummaryKey = returning.open;
      this.openProcessSummaryKey = returning.open;
    }
    if (this.processSummariesExpanded && returning.collapsed.length > 0) {
      const collapsed = new Set([...this.renderedCollapsedProcessSummaryKeys, ...returning.collapsed]);
      this.renderedCollapsedProcessSummaryKeys = collapsed;
      this.collapsedProcessSummaryKeys = collapsed;
    }
  }

  private readonly handleMarkdownClick = (event: Event): void => {
    if (handleMessageImageClick(event)) return;
    if (handleMessageLinkClick(event, this.workingDirectory, this.onOpenFile)) return;
    const element = event.composedPath().find(node => isDomHTMLElement(node)) as
      HTMLElement | undefined;
    const toolPreviewToggle = element?.closest<HTMLElement>('.tool-output-preview-toggle');
    if (toolPreviewToggle) {
      const anchor = toolPreviewToggle.getAttribute('aria-expanded') === 'true'
        ? toolPreviewToggle
        : toolPreviewToggle.closest<HTMLElement>('justdo-tool-output') ?? toolPreviewToggle;
      this.chatScrollController.preserveAnchorForInteraction(anchor);
      return;
    }
    const disclosureSummary = element?.closest<HTMLElement>(
      '.completed-process > summary, .process-summary__tool > summary, [data-message-disclosure-owner] details.markdown-disclosure > summary',
    );
    if (disclosureSummary) {
      const details = disclosureSummary.parentElement;
      if (details?.matches('.completed-process')) {
        this.completedProcessMotion.cancel(details as HTMLDetailsElement);
      }
      this.chatScrollController.preserveAnchorForInteraction(disclosureSummary);
      if (details?.matches('.completed-process, .process-summary__tool')) animateDisclosureOpening(details);
      return;
    }
    const summaryButton = element?.closest<HTMLElement>('[data-process-summary-key]');
    if (summaryButton) {
      const summaryKey = summaryButton.dataset.processSummaryKey ?? null;
      const details = summaryButton.parentElement;
      this.chatScrollController.preserveAnchorForInteraction(summaryButton);
      if (details?.matches('.process-summary-group')) {
        this.completedProcessMotion.cancel(details as HTMLDetailsElement);
      }
      animateDisclosureOpening(details);
      if (this.processSummariesExpanded && summaryKey) {
        const collapsedKeys = new Set(this.renderedCollapsedProcessSummaryKeys);
        if (collapsedKeys.has(summaryKey)) {
          collapsedKeys.delete(summaryKey);
        } else {
          collapsedKeys.add(summaryKey);
        }
        this.collapsedProcessSummaryKeys = collapsedKeys;
        return;
      }
      this.openProcessSummaryKey =
        this.renderedOpenProcessSummaryKey === summaryKey ? null : summaryKey;
      return;
    }
    if (element?.closest('[data-jump-to-latest]')) {
      const latest = this.historyPresentationRows[this.historyPresentationRows.length - 1];
      if (latest) this.revealPersistedHistoryRow(latest.item.key);
      this.chatScrollController.jumpToLatest();
      return;
    }
    const copyTarget = event
      .composedPath()
      .find(node => isDomHTMLElement(node) && node.classList.contains('code-block-copy')) as
      HTMLButtonElement | undefined;
    if (copyTarget) {
      event.preventDefault();
      event.stopPropagation();
      const code = copyTarget.dataset.code;
      if (code === undefined) return;
      void this.copyCodeBlock(copyTarget, code);
      return;
    }

    handleMessageDiagramToggle(event);
  };

  private readonly handleInlineImageContextMenu = handleMessageImageContextMenu;

  private readonly handleTimelineKeyDown = (event: Event): void => {
    const keyboardEvent = event as KeyboardEvent;
    if (keyboardEvent.key === 'Escape' && this.richMessageControls?.close()) {
      keyboardEvent.preventDefault();
      keyboardEvent.stopPropagation();
      return;
    }
    if (keyboardEvent.key !== 'Escape' || !this.openProcessSummaryKey) return;
    keyboardEvent.preventDefault();
    const selector = `[data-process-summary-key="${CSS.escape(this.openProcessSummaryKey)}"]`;
    const summary = this.shadowRoot?.querySelector<HTMLElement>(selector);
    const focused = this.shadowRoot?.activeElement;
    const restoreFocus = summary && focused && summary.parentElement?.contains(focused);
    if (restoreFocus) {
      const summaryRect = summary.getBoundingClientRect();
      const viewport = this.getBoundingClientRect();
      if (summaryRect.bottom > viewport.top && summaryRect.top < viewport.bottom) {
        this.chatScrollController.preserveAnchorForInteraction(summary);
      }
    }
    this.openProcessSummaryKey = null;
    if (restoreFocus) {
      void this.updateComplete.then(() => {
        const activeElement = this.shadowRoot?.activeElement;
        let documentFocus = this.ownerDocument.activeElement;
        while (documentFocus?.shadowRoot?.activeElement) {
          documentFocus = documentFocus.shadowRoot.activeElement;
        }
        const focusLost = !activeElement &&
          (!documentFocus || documentFocus === this || documentFocus === this.ownerDocument.body);
        if (focusLost || activeElement === focused) {
          this.shadowRoot?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
        }
      });
    }
  };

  private readonly handleEditDiffModeChange = (toolId: string, mode: EditDiffMode): void => {
    if (this.editDiffModes.get(toolId) === mode) return;
    const nextModes = new Map(this.editDiffModes);
    nextModes.set(toolId, mode);
    this.editDiffModes = nextModes;
  };

  private readonly handleEditDiffToggle = (event: Event): void => {
    if (isDomHTMLElement(event.target) && event.target.tagName === 'DETAILS') {
      this.richMessageControls?.rememberTool(event.target as HTMLDetailsElement);
      if (!(event.target as HTMLDetailsElement).open)
        event.target
          .querySelectorAll<ToolOutput>('justdo-tool-output')
          .forEach(output => output.cancelLoad());
      else {
        this.handleMermaidVisibilityScroll();
        // Lazy disclosure bodies commit in the target's toggle listener,
        // after this capture listener. Enhance their newly mounted content.
        queueMicrotask(() => {
          if (this.isConnected) this.richMessageControls?.sync();
        });
      }
    }
    this.scheduleEditDiffMonacoSync();
  };

  private scheduleEditDiffMonacoSync(): void {
    if (this.editDiffMonacoFrame !== null) return;
    this.editDiffMonacoFrame = this.animationWindow.requestAnimationFrame(() => {
      this.editDiffMonacoFrame = null;
      void this.editDiffMonacoController.sync(this.renderRoot);
    });
  }

  private readonly handleMermaidVisibilityScroll = (): void => {
    if (this.mermaidScrollFrame !== null) return;
    this.mermaidScrollFrame = this.animationWindow.requestAnimationFrame(() => {
      this.mermaidScrollFrame = null;
      void this.renderMermaidDiagrams();
    });
  };

  private readonly handleToolOutputRequest = (event: Event): void => {
    const detail = (
      event as CustomEvent<{
        runId: string;
        toolCallId: string;
        messageId: string;
        isCurrent: () => boolean;
        complete: (text: string | null) => void;
      }>
    ).detail;
    const controller = this._controller;
    const client = controller?.state.client;
    const sessionKey = controller?.state.sessionKey;
    const sessionId = controller?.state.currentSessionId;
    const hello = controller?.state.hello;
    if (!client || !sessionKey || !controller.state.connected) {
      detail.complete(null);
      return;
    }
    const isCurrent = () =>
      detail.isCurrent() &&
      this._controller === controller &&
      controller.state.client === client &&
      controller.state.connected &&
      controller.state.hello === hello &&
      controller.state.currentSessionId === sessionId &&
      controller.state.sessionKey === sessionKey;
    void (async () => {
      try {
        const message = await readCompleteHistoryMessage(
          client,
          sessionKey,
          detail.messageId,
          isCurrent,
          true,
          sessionId,
        );
        if (isCurrent()) detail.complete(resolveFullToolOutput(message, detail));
      } catch {
        if (isCurrent()) detail.complete(null);
      }
    })();
  };

  private async copyCodeBlock(button: HTMLButtonElement, code: string): Promise<void> {
    try {
      await this.animationWindow.navigator.clipboard.writeText(code);
      const activeTimer = this.codeCopyFeedbackTimers.get(button);
      if (activeTimer !== undefined) window.clearTimeout(activeTimer);
      const copiedLabel = i18nService.t('copied');
      const copyLabel = i18nService.t('copyToClipboard');
      button.classList.add('copied');
      button.setAttribute('aria-label', copiedLabel);
      button.title = copiedLabel;
      const timer = window.setTimeout(() => {
        button.classList.remove('copied');
        button.setAttribute('aria-label', copyLabel);
        button.title = copyLabel;
        this.codeCopyFeedbackTimers.delete(button);
      }, 1500);
      this.codeCopyFeedbackTimers.set(button, timer);
    } catch (error) {
      button.classList.remove('copied');
      button.title = i18nService.t('messageCopyFailed');
      button.setAttribute('aria-label', i18nService.t('messageCopyFailed'));
      void error;
    }
  }

  private async renderMermaidDiagrams(): Promise<void> {
    const blocks = this.renderRoot.querySelectorAll<HTMLElement>(
      '.mermaid-block:not([data-mermaid-rendered])',
    );
    for (const block of blocks) {
      if (!this.isConnected || !block.isConnected) return;
      if (block.closest('details:not([open])')) continue;
      const hostRect = this.getBoundingClientRect();
      const blockRect = block.getBoundingClientRect();
      if (blockRect.bottom < hostRect.top || blockRect.top > hostRect.bottom) continue;
      await renderMessageDiagram(block);
      const preview = block.querySelector<HTMLElement>('.mermaid-preview');
      if (preview && block.isConnected) this.resizeMermaidBubble(block, preview);
    }
  }

  private resizeMermaidBubble(block: HTMLElement, preview: HTMLElement): void {
    const svg = preview.querySelector<SVGSVGElement>('svg');
    const bubble = block.closest<HTMLElement>('.chat-bubble--assistant');
    if (!svg || !bubble) return;

    const diagramWidth = svg.viewBox.baseVal.width || svg.getBoundingClientRect().width;
    const preferredWidth = Math.min(
      MERMAID_BUBBLE_MAX_WIDTH,
      Math.max(MERMAID_BUBBLE_MIN_WIDTH, diagramWidth + MERMAID_BUBBLE_HORIZONTAL_PADDING),
    );
    const currentWidth = Number.parseFloat(bubble.style.width) || 0;
    bubble.style.width = `${Math.max(currentWidth, preferredWidth)}px`;
  }

  private widgetContext(): NativeWidgetContext | undefined {
    if (this.captureWidgetContext) {
      const capture = this.captureWidgetContext;
      const context = capture();
      if (!context) return;
      const isCurrent = () =>
        this.isConnected && this.captureWidgetContext === capture && context.isCurrent();
      return {
        ...context,
        presentationOwner: this,
        isCurrent,
        canDraft: () => isCurrent() && context.canDraft(),
        addDraft: context.addDraft
          ? text => (isCurrent() ? context.addDraft!(text) : false)
          : undefined,
        openLink: context.openLink
          ? url => {
              if (isCurrent()) context.openLink!(url);
            }
          : undefined,
      };
    }
    const controller = this._controller;
    const client = controller?.state.client;
    const sessionKey = controller?.state.sessionKey;
    if (!controller?.state.connected || !client || !sessionKey) return;
    const generation = client.generation;
    const sessionId = controller.state.currentSessionId ?? undefined;
    const openWidgetLink = this.openWidgetLink;
    const isCurrent = () =>
      this.isConnected &&
      this._controller === controller &&
      controller.state.client === client &&
      controller.state.connected &&
      controller.state.sessionKey === sessionKey &&
      (controller.state.currentSessionId ?? undefined) === sessionId &&
      this.openWidgetLink === openWidgetLink &&
      client.generation === generation;
    return {
      client,
      sessionKey,
      generation,
      sessionId,
      agentId: /^agent:([^:]+):/.exec(sessionKey)?.[1],
      presentationOwner: this,
      boardExecutionOwner: controller,
      canDraft: () => this.canDraftWidget?.() === true,
      isCurrent,
      addDraft: text => {
        if (
          !isCurrent() ||
          this.canDraftWidget?.() !== true ||
          typeof text !== 'string' ||
          !text.trim() ||
          text.length > 4000 ||
          /^\s*[!/]/.test(text)
        )
          return false;
        return this.dispatchEvent(
          new CustomEvent(NATIVE_WIDGET_DRAFT_EVENT, {
            bubbles: true,
            composed: true,
            detail: { sessionKey, text },
          }),
        );
      },
      openLink: url => {
        if (isCurrent()) openWidgetLink?.(sessionKey, url);
      },
    };
  }

  private readonly handleWidgetContext = (event: Event): void => {
    const widget = event.composedPath()[0];
    if (
      !(widget instanceof NativeWidgetView || widget instanceof NativeWidgetAnchor) ||
      !this.renderRoot.contains(widget)
    )
      return;
    event.stopPropagation();
    widget.context = this.widgetContext();
  };

  private webpageEmbedContext(): WebpageEmbedContext | undefined {
    const binding = this.widgetContext();
    if (!binding) return;
    return {
      sessionKey: binding.sessionKey,
      sessionId: binding.sessionId,
      presentationScope: binding.presentationScope,
      presentationOwner: this,
      isCurrent: binding.isCurrent,
      openLink: binding.openLink,
    };
  }

  private readonly handleWebpageEmbedContext = (event: Event): void => {
    const anchor = event.composedPath()[0];
    if (!(anchor instanceof WebpageEmbedAnchor) || !this.renderRoot.contains(anchor)) return;
    event.stopPropagation();
    anchor.context = this.webpageEmbedContext();
  };

  private syncWidgetContexts(): void {
    const webpageContext = this.webpageEmbedContext();
    getWebpageEmbedPresentations(this.ownerDocument).refresh(this, webpageContext);
    this.renderRoot?.querySelectorAll<WebpageEmbedAnchor>('webpage-embed').forEach(anchor => {
      anchor.context = webpageContext;
    });
    const context = this.widgetContext();
    getNativeWidgetPresentations(this.ownerDocument).refresh(this, context);
    this.renderRoot
      ?.querySelectorAll<NativeWidgetView | NativeWidgetAnchor>(
        'justdo-native-widget, native-widget-anchor',
      )
      .forEach(widget => {
        widget.context = context;
      });
    this.renderRoot
      ?.querySelectorAll<McpAppView | McpAppAnchor>('mcp-app-view, mcp-app-anchor')
      .forEach(view => {
        view.context = this.mcpAppContext();
      });
  }

  private mcpAppContext(): McpAppViewContext | undefined {
    if (this.captureMcpAppContext) return this.captureMcpAppContext();
    const native = this.widgetContext();
    const controller = this._controller;
    if (!native || !controller) return;
    const sessionId = controller.state.currentSessionId;
    return {
      apps: controller.mcpApps,
      sessionKey: native.sessionKey,
      isCurrent: () => native.isCurrent() && controller.state.currentSessionId === sessionId,
      canDraft: native.canDraft,
      addDraft: text => this.addMcpAppDraft?.(text) ?? Promise.resolve(false),
      addNewDraft: (text, content) =>
        this.addNewMcpAppDraft?.(text, content) ?? Promise.resolve(false),
      openFile: this.openMcpAppFile,
    };
  }

  private readonly handleMcpAppContext = (event: Event): void => {
    const view = event.composedPath()[0];
    if (
      !(view instanceof McpAppView || view instanceof McpAppAnchor) ||
      !this.renderRoot.contains(view)
    )
      return;
    event.stopPropagation();
    view.context = this.mcpAppContext();
  };

  private syncPendingInputReadFailure(): void {
    if (!this.isConnected) return;
    const ctrl = this._controller;
    const scope =
      ctrl && nativePendingInputReadFailed(ctrl.state)
        ? [ctrl, ctrl.state.client, ctrl.state.client?.generation, ctrl.state.sessionKey,
            ctrl.state.currentSessionId, ctrl.state.transcript.historyGeneration]
        : [];
    const changed =
      scope.length !== this.pendingInputReadFailureScope.length ||
      scope.some((value, index) => value !== this.pendingInputReadFailureScope[index]);
    this.pendingInputReadFailureScope = scope;
    if (scope.length && changed) {
      this.ownerDocument.defaultView?.dispatchEvent(
        new CustomEvent('app:showToast', { detail: i18nService.t('messagePendingInputReadFailed') }),
      );
    }
  }

  private subscribeController(ctrl: ChatController): void {
    let transcript = ctrl.state.transcript;
    let historyGeneration = transcript.historyGeneration;
    let ready = ctrl.state.connected && ctrl.state.initialHistoryReady;
    this._controllerUnsubscribe = ctrl.subscribe(() => {
      const nextReady = ctrl.state.connected && ctrl.state.initialHistoryReady;
      if (ctrl.state.transcript !== transcript || ctrl.state.transcript.historyGeneration !== historyGeneration ||
          (ready && !nextReady)) {
        this.chatScrollController.cancelOlderHistoryWait();
      }
      transcript = ctrl.state.transcript;
      historyGeneration = transcript.historyGeneration;
      ready = nextReady;
      this.syncWidgetContexts();
      this.requestUpdate();
    });
    this._streamUnsubscribe = ctrl.onStream(kind => {
      if (kind === 'tool-partial') {
        this.streamRenderScheduler.scheduleToolPartial();
      } else if (kind === 'terminal') {
        this.streamRenderScheduler.flush();
      } else {
        this.streamRenderScheduler.schedule();
      }
    });
  }

  private focusHistoryStatus(event: Event): void {
    if (event.currentTarget === this.shadowRoot?.activeElement) {
      this.renderRoot.querySelector<HTMLElement>('.history-page-loading')?.focus({ preventScroll: true });
    }
  }

  private observeAcpRunProgress(): void {
    if (this.isConnected && this._controller && !this._acpProgressUnsubscribe) {
      this._acpProgressUnsubscribe = this._controller.observeAcpRunProgress(
        this.ownerDocument,
        () => this.requestUpdate(),
      );
    }
  }

  private unsubscribeController(): void {
    this._controllerUnsubscribe?.();
    this._streamUnsubscribe?.();
    this._acpProgressUnsubscribe?.();
    this._controllerUnsubscribe = null;
    this._streamUnsubscribe = null;
    this._acpProgressUnsubscribe = null;
  }

  private publishStreamFrame(): void {
    this.historyRenderScheduler.beginFrame();
    this.requestUpdate();
  }

  public getSearchMatchCount(): number {
    return this.historySearchMatches().length + this.collectSearchMatches(undefined, true).length;
  }

  public navigateSearch(direction: 1 | -1): { index: number; total: number } {
    this.clearSearchMarks();
    this.flushHistoryRender();
    const history = this.historySearchMatches();
    const live = this.collectSearchMatches(undefined, true);
    const total = history.length + live.length;
    if (total === 0) {
      this.activeSearchIndex = -1;
      this.clearSearchMarks();
      return { index: -1, total: 0 };
    }

    this.activeSearchIndex =
      this.activeSearchIndex < 0
        ? direction === 1
          ? 0
          : total - 1
        : (this.activeSearchIndex + direction + total) % total;

    const match = this.activeHistoryRowKeys && history.length && live.length
      ? this.orderSteeringSearchMatches(history, live)[this.activeSearchIndex]
      : history[this.activeSearchIndex] ?? live[this.activeSearchIndex - history.length];
    if (match && 'path' in match) {
      const target = this.revealHistorySearchMatch(match);
      const matches = target
        ? match.editDiff ? this.collectEditDiffSearchMatches(target.element) : this.collectSearchMatches(target.element)
        : [];
      this.highlightSearchMatch(target ? matches[target.occurrence] : undefined);
      if (target && !matches[target.occurrence]) this.chatScrollController.navigateToElement(target.element, 'smooth');
    } else {
      this.highlightSearchMatch(match);
    }
    return { index: this.activeSearchIndex, total };
  }

  private orderSteeringSearchMatches(
    history: readonly HistorySearchMatch[], live: readonly SearchDomMatch[],
  ): Array<HistorySearchMatch | SearchDomMatch> {
    const activeHistoryElements = new Map<string, HTMLElement>();
    for (const element of this.renderRoot.querySelectorAll<HTMLElement>('.chat-container > .history-viewport-row')) {
      const key = element.dataset.historyKey;
      if (key && this.activeHistoryRowKeys?.has(key)) activeHistoryElements.set(key, element);
    }
    const followingKeys = new Set(this.followingHistoryRows?.map(({ item }) => item.key));
    const earlier: HistorySearchMatch[] = [];
    const later: HistorySearchMatch[] = [];
    const mixed: Array<{ node: Node; match: HistorySearchMatch | SearchDomMatch }> = live.map(match => ({ node: match.node, match }));
    for (const match of history) {
      const key = match.path[0];
      const node = activeHistoryElements.get(key);
      if (node) mixed.push({ node, match });
      else if (followingKeys.has(key)) later.push(match);
      else earlier.push(match);
    }
    mixed.sort((left, right) => {
      const order = left.node.compareDocumentPosition(right.node);
      return order & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : order & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
    });
    return [...earlier, ...mixed.map(({ match }) => match), ...later];
  }

  public revealMessage(entryId: string): boolean {
    const normalizedEntryId = entryId.trim();
    if (!normalizedEntryId) return false;
    this.flushHistoryRender();
    this.revealHistoryPresentation(item =>
      item.kind === 'history-message' && openClawEntryId(item.message) === normalizedEntryId,
    );
    materializeDisclosureContents(this.renderRoot, details => !details.matches(TOOL_PREVIEW_DISCLOSURE_SELECTOR));
    const rows = this.renderRoot.querySelectorAll<HTMLElement>('.chat-history-row[data-entry-id]');
    const target = [...rows].find(row => row.dataset.entryId === normalizedEntryId);
    if (!target) return false;
    this.expandSearchMatchContainers(target);
    target.classList.remove('chat-history-row--revealed');
    this.chatScrollController.navigateToElement(target, 'smooth');
    this.animationWindow.requestAnimationFrame(() =>
      target.classList.add('chat-history-row--revealed'),
    );
    window.setTimeout(() => target.classList.remove('chat-history-row--revealed'), 1_900);
    return true;
  }

  private emitSearchMatchCount(): void {
    if (!this.isConnected) return;
    const total = this.getSearchMatchCount();
    if (this.activeSearchIndex >= total) {
      this.activeSearchIndex = total > 0 ? total - 1 : -1;
    }
    this.dispatchEvent(
      new CustomEvent('search-match-count-change', {
        detail: { total, index: this.activeSearchIndex },
      }),
    );
  }

  private historySearchMatches(): readonly HistorySearchMatch[] {
    return this.historySearchIndex.find(this.historyPresentationRows, this.searchQuery, this.searchCaseSensitive);
  }

  private revealHistorySearchMatch(match: HistorySearchMatch): {
    element: HTMLElement;
    occurrence: number;
  } | null {
    const materializeGrouping = (details: HTMLDetailsElement): boolean =>
      !details.matches(TOOL_PREVIEW_DISCLOSURE_SELECTOR);
    let target: HTMLElement | null = null;
    for (let index = 0; index < match.path.length; index += 1) {
      const key = match.path[index];
      if (index === 0) this.revealPersistedHistoryRow(key);
      else this.historyViewports.get(`completed:${match.path[index - 1]}`)?.reveal(key);
      target = [...this.renderRoot.querySelectorAll<HTMLElement>('.history-viewport-row')]
        .find(row => row.dataset.historyKey === key) ?? null;
      if (!target) return null;
      materializeDisclosureContents(target, materializeGrouping);
    }
    if (match.processId) {
      this.historyViewports.get(`process:${match.path[match.path.length - 1]}`)?.reveal(match.processId);
      const processRow = [...(target?.querySelectorAll<HTMLElement>('[data-inline-process-id], [data-live-process-id]') ?? [])]
        .find(row => (row.dataset.inlineProcessId ?? row.dataset.liveProcessId) === match.processId);
      if (processRow) {
        materializeDisclosureContents(processRow, materializeGrouping);
        target = processRow;
      } else if (match.toolSource || match.editDiff) return null;
    }
    if (match.editDiff && target) {
      return { element: target, occurrence: match.occurrence };
    }
    if (match.toolSource === 'edit-path' && target) {
      const element = target.querySelector<HTMLElement>(EDIT_PATH_SEARCH_SELECTOR);
      return element ? { element, occurrence: match.occurrence } : null;
    }
    if (match.toolSource && target) {
      if (match.toolSource === 'raw-input' || match.toolSource === 'raw-result') {
        const details = target.querySelector<HTMLDetailsElement>('details[data-tool-identity]');
        if (details) materializeDisclosureContent(details);
      }
      const readerSource = match.toolSource === 'exec-command' ? 'exec-result' : match.toolSource;
      const reader = target.querySelector<ToolOutput>(`justdo-tool-output[data-tool-search-source="${readerSource}"]`);
      if (!reader) return null;
      if (match.toolSource === 'exec-command')
        return reader.prepareCommandSearch(this.searchQuery, this.searchCaseSensitive, match.occurrence);
      const result = reader.prepareSearch(this.searchQuery, this.searchCaseSensitive, match.occurrence);
      if (result.occurrence === null) return null;
      const element = match.toolSource === 'exec-result'
        ? reader.querySelector<HTMLElement>('pre.tool-output-terminal') ?? reader
        : reader;
      return { element, occurrence: result.occurrence };
    }
    if (match.processId && target) {
      let occurrence = match.occurrence;
      for (const reader of target.querySelectorAll<ToolOutput>('justdo-tool-output')) {
        const result = reader.prepareSearch(this.searchQuery, this.searchCaseSensitive, occurrence);
        if (result.occurrence !== null) return { element: reader, occurrence: result.occurrence };
        occurrence -= result.count;
      }
    }
    return target ? { element: target, occurrence: match.occurrence } : null;
  }

  private collectEditDiffSearchMatches(target: HTMLElement): SearchDomMatch[] {
    return [...target.querySelectorAll<HTMLElement>('[data-edit-diff-monaco]')]
      .flatMap(host => this.collectEditDiffHunkSearchMatches(host));
  }

  private collectEditDiffHunkSearchMatches(host: HTMLElement): SearchDomMatch[] {
    const rows = new Map<number, HTMLElement>();
    for (const row of host.querySelectorAll<HTMLElement>('[data-edit-diff-line-index]')) {
      const index = Number(row.dataset.editDiffLineIndex);
      const code = row.querySelector<HTMLElement>('code');
      if (code && !rows.has(index)) rows.set(index, code);
    }
    const matches: SearchDomMatch[] = [];
    for (const [lineIndex, code] of [...rows].sort(([left], [right]) => left - right)) {
      for (const match of this.collectSearchMatches(code)) {
        matches.push({ ...match, editDiff: { host, lineIndex } });
      }
    }
    return matches;
  }

  private mirroredToolSearchReaders(root: Element, matcher: RegExp): Map<Element, true | ToolSearchFilter> {
    const readers = new Map<Element, true | ToolSearchFilter>();
    for (const reader of root.querySelectorAll<ToolOutput>(
      'justdo-tool-output[data-tool-search-source="raw-input"], justdo-tool-output[data-tool-search-source="raw-result"]',
    )) {
      if (reader.closest('.chat-container > .history-viewport-row')) continue;
      const details = reader.closest(TOOL_PREVIEW_DISCLOSURE_SELECTOR);
      const preview = details?.nextElementSibling;
      if (!preview?.classList.contains('process-tool-preview')) continue;
      if (reader.dataset.toolSearchSource === 'raw-result') {
        const result = preview.querySelector<ToolOutput>('justdo-tool-output[data-tool-search-source="exec-result"]');
        if (result?.paginate !== false || result.resultText !== reader.resultText ||
            !result.querySelector('pre.tool-output-terminal')) continue;
        // The terminal mirrors the raw result except for characters removed from its display.
        const terminalOmissions = terminalSourceOmissions(reader.resultText);
        readers.set(reader, terminalOmissions.length ? { terminalOmissions } : true);
        continue;
      }
      const path = reader.dataset.toolSearchMirror;
      if (reader.hasAttribute('data-tool-search-patch')) {
        readers.set(reader, path ? { ignored: toolPatchInputBodyRanges(reader.text, path.split('.')) } : true);
        continue;
      }
      const edit = preview.querySelector('.edit-diff');
      const ignored = edit ? toolEditInputBodyRanges(reader.text, reader.dataset.toolSearchEditRoot) : undefined;
      const input = (edit ? details?.querySelector(EDIT_PATH_SEARCH_SELECTOR) : preview.querySelector(
        'justdo-tool-output[data-tool-search-source="write"] pre, [data-tool-search-source="exec-command"]',
      ))?.textContent;
      matcher.lastIndex = 0;
      const mirror = path && input && matcher.test(input) ? toolInputMirrorRange(reader.text, path.split('.')) : undefined;
      if (mirror || ignored?.length) readers.set(reader, { mirror, ignored });
    }
    return readers;
  }

  private collectSearchMatches(
    container?: Element,
    excludeHistory = false,
  ): SearchDomMatch[] {
    const query = this.searchQuery.trim();
    const root = container ?? this.shadowRoot?.querySelector('.chat-container');
    if (!query || !root) return [];
    materializeDisclosureContents(root, excludeHistory
      ? details => !details.matches(TOOL_PREVIEW_DISCLOSURE_SELECTOR) ||
          !details.closest('.chat-container > .history-viewport-row')
      : undefined);

    const matcher = new RegExp(this.escapeRegExp(query), this.searchCaseSensitive ? 'g' : 'gi');
    const mirroredReaders = excludeHistory ? this.mirroredToolSearchReaders(root, matcher) : undefined;
    const walker = this.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || !node.nodeValue) return NodeFilter.FILTER_REJECT;
        if (parent.closest(
          '.chat-group__footer, button, input, textarea, select, script, style, template, ' +
          '.process-summary, .process-summary__item-heading, ' +
          '.process-summary__detail-label, .code-block-header, .message-reader-actions, .tool-output-feedback, ' +
          '[data-tool-search-placeholder]',
        ) || (
          parent.closest('.process-summary__tool-title') && !parent.closest(EDIT_PATH_SEARCH_SELECTOR)
        )) {
          return NodeFilter.FILTER_REJECT;
        }
        if (excludeHistory && parent.closest('.chat-container > .history-viewport-row')) {
          return NodeFilter.FILTER_REJECT;
        }
        const reader = mirroredReaders?.size ? parent.closest('justdo-tool-output') : null;
        if (reader && mirroredReaders?.get(reader) === true) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const matches: SearchDomMatch[] = [];
    let block: Element | null = null;
    let nodes: Text[] = [];
    const flush = () => {
      const text = nodes.map(node => node.nodeValue ?? '').join('');
      const pre = block?.matches('pre') ? block as HTMLPreElement : null;
      const reader = pre && mirroredReaders?.size ? pre.closest('justdo-tool-output') : null;
      const filter = reader && mirroredReaders?.get(reader);
      const pageStart = Number(pre?.dataset.toolSearchStart ?? 0);
      matcher.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = matcher.exec(text))) {
        const start = match.index;
        const end = start + match[0].length;
        if (filter && filter !== true) {
          const { mirror, ignored, terminalOmissions } = filter;
          const sourceStart = pageStart + start;
          const sourceEnd = pageStart + end;
          const overlaps = (range: ToolInputMirrorRange) => sourceStart < range.end && sourceEnd > range.start;
          if (mirror && sourceStart >= mirror.start && sourceEnd <= mirror.end) continue;
          if (ignored?.some(overlaps)) continue;
          if (terminalOmissions && !isRawOnlyTerminalMatch(terminalOmissions, sourceStart, sourceEnd)) continue;
        }
        let offset = 0;
        let first: { node: Text; offset: number } | null = null;
        for (const node of nodes) {
          const next = offset + (node.nodeValue?.length ?? 0);
          if (!first && start < next) first = { node, offset: start - offset };
          if (first && end <= next) {
            matches.push({ node: first.node, start: first.offset, endNode: node, end: end - offset });
            break;
          }
          offset = next;
        }
      }
      nodes = [];
    };
    const liveEditHosts = excludeHistory ? new Set<HTMLElement>() : null;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (liveEditHosts) {
        const host = node.parentElement?.closest<HTMLElement>('[data-edit-diff-monaco]');
        if (host) {
          if (!liveEditHosts.has(host)) {
            flush();
            block = null;
            matches.push(...this.collectEditDiffHunkSearchMatches(host));
            liveEditHosts.add(host);
          }
          continue;
        }
      }
      const parentBlock = node.parentElement?.closest('p, pre, li, td, th, h1, h2, h3, h4, h5, h6, summary, .chat-bubble__text, .markdown-content') ?? node.parentElement;
      if (block !== parentBlock) flush();
      block = parentBlock;
      nodes.push(node);
    }
    flush();
    return matches;
  }

  private highlightSearchMatch(
    match: SearchDomMatch | undefined,
  ): void {
    this.clearSearchMarks(false);
    if (!match) return;

    const editor = match.editDiff && this.editDiffMonacoController.revealSearch(
      match.editDiff.host, match.editDiff.lineIndex, match.start, match.end - match.start,
    );
    if (editor?.native) {
      this.expandSearchMatchContainers(editor.container);
      this.chatScrollController.navigateToElement(editor.container, 'smooth');
      return;
    }

    const range = this.ownerDocument.createRange();
    range.setStart(match.node, match.start);
    range.setEnd(match.endNode, match.end);

    const mark = this.ownerDocument.createElement('span');
    mark.className = 'chat-search-mark';
    mark.dataset.justdoSearchMark = 'true';
    mark.append(range.extractContents());
    range.insertNode(mark);
    this.expandSearchMatchContainers(mark);
    const preview = mark.closest('[data-preview-collapsed]')
      ?.closest<ToolOutput>('justdo-tool-output');
    if (preview) {
      void preview.revealSearchPreview().then(() => {
        if (mark.isConnected) this.chatScrollController.navigateToElement(mark, 'smooth');
      });
    } else this.chatScrollController.navigateToElement(mark, 'smooth');
  }

  private expandSearchMatchContainers(mark: HTMLElement): void {
    mark.closest<TerminalErrorMessage>('chat-terminal-error')?.revealText();
    revealThinkingContent(mark);
    let current: HTMLElement | null = mark;
    while (current) {
      const details: HTMLDetailsElement | null = current.closest('details');
      if (!details) return;
      if (current.closest('summary')?.parentElement !== details) {
        this.completedProcessMotion.cancel(details);
        details.open = true;
      }
      current = details.parentElement;
    }
  }

  private clearSearchMarks(resetReaders = true): void {
    this.editDiffMonacoController.clearSearch();
    const root = this.shadowRoot;
    if (!root) return;
    root.querySelectorAll<HTMLElement>('[data-justdo-search-mark="true"]').forEach(mark => {
      const parent = mark.parentNode;
      if (!parent) return;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    });
    if (resetReaders) root.querySelectorAll<ToolOutput>('justdo-tool-output')
      .forEach(reader => reader.clearSearch());
  }

  private escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  private buildItems(
    messages?: unknown[],
    toolMessages?: unknown[],
    streamSegments?: Array<{ text: string; ts: number }>,
    stream?: string | null,
  ): Array<ChatItem | MessageGroup> {
    const msgs = messages ?? this.messages ?? [];

    try {
      const result = buildChatItems({
        sessionKey: '',
        messages: msgs,
        toolMessages: toolMessages ?? [],
        stream: stream ?? this.stream,
        streamStartedAt: this.streamStartedAt,
        streamSegments: streamSegments ?? [],
        queue: [],
        showToolCalls: true,
        peerPerspective: this.peerPerspective,
      });
      return result ?? [];
    } catch (err) {
      console.error('[justdo-chat] buildChatItems error:', err);
      return [];
    }
  }

  private activeTurnStatusKey(turn: AssistantTurn): string {
    if (turn.status === 'final') return 'coworkRunStateDone';
    if (turn.status === 'aborted' || turn.status === 'error') {
      return 'coworkRunStateInterrupted';
    }
    const last = turn.items[turn.items.length - 1];
    if (last?.type === 'thinking' && last.status === 'running') {
      return 'coworkRunStateThinking';
    }
    if (last?.type === 'thinking') {
      for (let index = turn.items.length - 2; index >= 0; index -= 1) {
        const item = turn.items[index];
        if (item.type === 'thinking') continue;
        if (
          item.type === 'content' &&
          item.assistantItemId !== undefined &&
          (item.lastTextSeq ?? -1) >= last.lastSeq
        )
          return 'coworkRunStateResponding';
        break;
      }
    }
    if (last?.type === 'tool' && last.status === 'running') return 'coworkRunStateTool';
    if (last?.type === 'content' && last.status === 'streaming') {
      return 'coworkRunStateResponding';
    }
    return 'coworkRunStateStarting';
  }

  private activeTurnFooter(
    footer: ActiveTurnFooter,
    persistedMessages: GatewayMessage[],
    timing: AssistantTurnTiming | SessionRunTiming | null,
    hasWorkingTimer = false,
  ): TemplateResult | typeof nothing {
    const model = resolveActiveTurnModel(persistedMessages, footer.modelRef);
    let forkPoint: { entryId: string } | null = null;
    if (this.assistantForkAvailable && footer.status === 'completed' && !footer.running && timing) {
      const timingRunIds = new Set([
        'runId' in timing ? timing.runId : undefined,
        'rootRunId' in timing ? timing.rootRunId : undefined,
        'clientTurnId' in timing ? timing.clientTurnId : undefined,
      ].filter((value): value is string => typeof value === 'string' && value.length > 0));
      for (let index = this.forkEligibilityMessages.length - 1; index >= 0; index -= 1) {
        const message = this.forkEligibilityMessages[index];
        if (
          message.role?.toLowerCase() === 'assistant' &&
          timingRunIds.has(gatewayMessageRunId(message) ?? '')
        ) {
          forkPoint = this.assistantForkPoint(openClawEntryId(message));
          break;
        }
      }
    }
    return this.renderRunFooter({
      status: footer.status,
      running: footer.running,
      model,
      completedAt: footer.completedAt,
      durationMs: footer.running && hasWorkingTimer ? undefined : footer.durationMs,
      forkPoint,
    });
  }

  private failedRunFooter(
    item: Extract<PersistedTimelineItem, { kind: 'history-message' }>,
  ): TemplateResult | typeof nothing {
    return this.renderRunFooter({
      status: 'failed',
      running: false,
      model: item.modelRef ?? readFailedRunMessageModelRef(item.message),
      completedAt: item.completedAt ?? readFailedRunMessageTimestamp(item.message),
      durationMs: item.durationMs,
    });
  }

  /**
   * Allows only entries on the implementation side of the latest Plan reset.
   * The Gateway validates and includes the selected assistant entry atomically.
   */
  private assistantForkPoint(entryId: string | null): { entryId: string } | null {
    if (!entryId || !this.actionEligibilityIds.has(entryId)) {
      return null;
    }
    return { entryId };
  }

  private renderRunFooter(details: {
    status: ActiveTurnFooter['status'];
    running: boolean;
    model?: string;
    completedAt?: number | null;
    durationMs?: number;
    forkPoint?: { entryId: string } | null;
  }): TemplateResult | typeof nothing {
    const model = details.model?.trim() ?? '';
    const completedDateCandidate =
      typeof details.completedAt === 'number' && Number.isFinite(details.completedAt)
        ? new Date(details.completedAt)
        : null;
    const completedDate =
      completedDateCandidate && Number.isFinite(completedDateCandidate.getTime())
        ? completedDateCandidate
        : null;
    const compact = details.running && this.executionStart !== undefined;
    const durationKey = details.running
      ? (compact ? 'coworkProgressRunElapsed' : 'coworkRunWorkingDuration')
      : details.status === 'failed'
        ? 'coworkRunFailedDuration'
        : details.status === 'aborted'
          ? 'coworkRunAbortedDuration'
          : 'coworkRunWorkedDuration';
    const durationLabel =
      (details.running || !this.showProcessTurnStatus) &&
      typeof details.durationMs === 'number' && Number.isFinite(details.durationMs)
        ? i18nService
            .t(durationKey)
            .replace('{duration}', formatActiveTurnDuration(details.durationMs, compact))
        : '';
    if (!model && !completedDate && !durationLabel && !details.forkPoint) return nothing;
    return html`
      ${renderChatFooterMetadata(
        model,
        completedDate ? { date: completedDate, text: formatActiveTurnTimestamp(completedDate) } : null,
        durationLabel,
      )}
      ${
        details.forkPoint
          ? html`
              <button
                type="button"
                class="assistant-message-action assistant-message-action--fork"
                aria-label=${i18nService.t('coworkForkFromMessage')}
                title=${i18nService.t('coworkForkFromMessage')}
                @click=${(event: Event) => {
                  event.stopPropagation();
                  void this.onAssistantMessageFork?.(details.forkPoint!.entryId);
                }}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="1.8"
                    d="M7 4v4a4 4 0 0 0 4 4h6m0 0-3-3m3 3-3 3M7 20v-4"
                  ></path>
                </svg>
              </button>
            `
          : nothing
      }
    `;
  }

  private get mediaSessionKey(): string {
    return this._controller?.state.sessionKey ?? this.activeTurn?.sessionKey ?? '';
  }

  private readToolImages(): ToolImageArtifactReader | undefined {
    if (this.toolImageReaderScope?.isCurrent()) return this.toolImageReaderScope.read;
    this.toolImageReaderScope = undefined;
    const controller = this._controller;
    if (!controller?.state.connected) return;
    const { client, sessionKey, currentSessionId, hello, transcript } = controller.state;
    if (!client || !sessionKey || !currentSessionId ||
        !hello?.features?.methods?.includes(ArtifactRpcMethod.DOWNLOAD)) return;
    const generation = client.generation;
    const historyGeneration = transcript.historyGeneration;
    const isCurrent = () =>
      this.isConnected &&
      this.toolImageReaderScope?.read === read &&
      this._controller === controller &&
      controller.state.connected &&
      controller.state.client === client &&
      client.generation === generation &&
      controller.state.hello === hello &&
      controller.state.sessionKey === sessionKey &&
      controller.state.currentSessionId === currentSessionId &&
      controller.state.transcript.historyGeneration === historyGeneration;
    const read: ToolImageArtifactReader = createToolImageArtifactReader(client, sessionKey, isCurrent);
    this.toolImageReaderScope = { isCurrent, read };
    return read;
  }

  private resolveHistoryAnswerHandoffs(
    view: Pick<IncrementalTimelineView, 'activeRows' | 'persistedRows' | 'followingRows' | 'activeHistoryKeys'>,
  ): HistoryAnswerMatch | undefined {
    const reading = this.chatScrollController.liveReadingAnchors;
    const animating = this.completedProcessMotion.pendingAnswerHandoffs;
    const workingTail = this.workingTailMotion.pendingAnswerHandoff;
    const retained = this.historyRenderScheduler.isPending ? this.chatScrollController.retainedHistoryAnchor : undefined;
    if (!reading.length && !animating.length && !workingTail && !retained) return;
    const liveKeys = new Set(view.activeRows.flatMap(({ item }) => {
      if (view.activeHistoryKeys?.has(item.key)) return [];
      return item.kind === 'completed-process' ? item.items.map(child => child.key) : [item.key];
    }));
    const wanted = new Set([...reading, ...animating]
      .filter(anchor => !liveKeys.has(anchor.displayKey)).map(anchor => anchor.key));
    if (workingTail && !liveKeys.has(workingTail.displayKey)) wanted.add(workingTail.key);
    if (retained) wanted.add(retained.anchorKey);
    if (!wanted.size) return;

    const matches = new Map<string, HistoryAnswerMatch | null>();
    let retainedMatch: HistoryAnswerMatch | null | undefined;
    const matchItem = (item: VisibleTimelineItem, viewport: HistoryAnswerMatch['viewport'],
      enclosingProcess?: CompletedProcessTimelineItem, precedingProcessKey?: string) => {
      if (item.kind !== 'history-message') return;
      const anchor = this.historyAnswerAnchor(item.message);
      if (!anchor || !wanted.has(anchor)) return;
      const match = { viewport, key: item.key, enclosingProcess, precedingProcessKey };
      matches.set(anchor, matches.has(anchor) ? null : match);
      if (retained && retained.key === item.key && retained.anchorKey === anchor) {
        retainedMatch = retainedMatch === undefined ? match : null;
      }
    };
    const history = [
      ['history', view.persistedRows], ['active', view.activeHistoryKeys ? view.activeRows : []],
      [FOLLOWING_HISTORY_VIEWPORT, view.followingRows ?? []],
    ] as const;
    for (const [viewport, rows] of history) {
      for (const [index, { item }] of rows.entries()) {
        if (viewport === 'active' && !view.activeHistoryKeys?.has(item.key)) continue;
        if (item.kind === 'completed-process') {
          for (const child of item.items) matchItem(child, viewport, item);
        } else {
          const previous = rows[index - 1]?.item;
          matchItem(item, viewport, undefined, previous?.kind === 'completed-process' ? previous.key : undefined);
        }
      }
    }
    for (const anchor of animating) {
      if (liveKeys.has(anchor.displayKey)) continue;
      const match = matches.get(anchor.key);
      if (match?.precedingProcessKey) this.completedProcessMotion.approveAnswerHandoff(anchor.key, match.key, match.precedingProcessKey);
    }
    const isAvailable = (match: HistoryAnswerMatch): boolean =>
      !match.enclosingProcess || this.completedProcessExpanded(match.enclosingProcess);
    let workingTailMatch: HistoryAnswerMatch | undefined;
    if (workingTail && !liveKeys.has(workingTail.displayKey) && !view.followingRows?.length) {
      const match = matches.get(workingTail.key);
      if (match && !match.enclosingProcess) {
        this.workingTailMotion.approveHistoryAnswer(match.key);
        workingTailMatch = match;
      }
    }
    if (retainedMatch && isAvailable(retainedMatch)) return retainedMatch;
    for (const anchor of reading) {
      if (liveKeys.has(anchor.displayKey)) continue;
      const match = matches.get(anchor.key);
      if (match && isAvailable(match)) return match;
    }
    return workingTailMatch;
  }

  private renderPersistedRows(
    rows: readonly VisibleTimelineRow[],
    viewport: HistoryViewportName = 'history',
    readingHandoff?: HistoryAnswerMatch,
  ) {
    const readingAnchorScope = this.assistantReadingAnchorScope;
    const readingAnchorKey = readingHandoff?.enclosingProcess?.key ?? readingHandoff?.key;
    const childAnchorKey = readingHandoff?.enclosingProcess ? readingHandoff.key : undefined;
    const renderedRows = viewport === 'history'
      ? this.historyRenderScheduler.select(
          rows,
          this.processSummarySessionIdentity ?? 'direct',
          Boolean(this.searchQuery.trim()),
          readingAnchorKey,
        )
      : rows;
    return guard(
      [
        renderedRows,
        this.persistedRenderRevision,
        this.mediaSessionKey,
        readingAnchorScope,
        readingAnchorKey,
        childAnchorKey,
        this.readToolImages(),
        this.assistantForkAvailable,
        this.userMessageHistoryActionsAvailable,
        this.actionableUserEntryId,
        this.forkEligibilityMessages,
        this.renderedOpenProcessSummaryKey,
        this.renderedCollapsedProcessSummaryKeys,
        this.processSummariesExpanded,
        this.showProcessTurnStatus,
      ],
      () =>
        this.renderHistoryViewport(
          viewport,
          renderedRows,
          row => row.item.key,
          row => {
            const item = row.item;
            return item.kind === 'history-message'
              ? guard(
                  [
                    item.message,
                    item.durationMs,
                    this.showProcessTurnStatus,
                    item.completedAt,
                    item.modelRef,
                    item.runState,
                    row.showAvatar,
                    row.showFooter,
                    this.persistedRenderRevision,
                    this.mediaSessionKey,
                    readingAnchorScope,
                    this.historyMessageActionsKey(item, row.showFooter),
                  ],
                  () => this.renderVisibleTimelineItem(item, row.showAvatar, row.showFooter),
                )
              : this.renderVisibleTimelineItem(item, row.showAvatar, row.showFooter, false,
                  item.key === readingAnchorKey ? childAnchorKey : undefined);
          },
          readingAnchorKey,
        ),
    );
  }

  private renderHistoryViewport<T>(
    name: string,
    items: readonly T[],
    key: (item: T) => string,
    render: (item: T, index: number) => unknown,
    readingAnchorKey?: string,
  ) {
    const isMainHistory = name === 'history' || name === FOLLOWING_HISTORY_VIEWPORT;
    return historyViewport({
      items,
      key,
      render,
      host: this,
      scope: JSON.stringify([this.processSummarySessionIdentity ?? 'direct',
        this._controller?.state.client?.generation ?? 0, this.historyOwnerRevision, name]),
      follow: () => isMainHistory && this.chatScrollController.followsHistoryTail,
      readingAnchorKey,
      estimatedRowHeight: isMainHistory ? undefined : PROCESS_ROW_ESTIMATE_PX,
      retainedLayouts: isMainHistory ? undefined : this.processViewportLayouts,
      isDraggingScrollbar: () => this.chatScrollController.isDraggingScrollbar,
      beforeCommit: () => {
        this.historyDisclosureState.capture(this.renderRoot);
        this.completedProcessMotion.capture(this.renderRoot);
        this.messageDisclosureState.capture(this.renderRoot as ShadowRoot);
        this.chatScrollController.beforeRender();
      },
      afterCommit: () => {
        if (!this.isConnected) return;
        this.messageDisclosureState.restore(this.renderRoot as ShadowRoot);
        this.richMessageControls?.sync();
        this.syncReturningProcessSummaries();
        this.completedProcessMotion.afterRender();
        this.chatScrollController.afterRender(this._controller?.state.transcript.revision ?? 0);
        this.syncWidgetContexts();
        this.scheduleEditDiffMonacoSync();
        this.minimap?.refresh();
        this.animationWindow.requestAnimationFrame(() => void this.renderMermaidDiagrams());
      },
      ref: viewport => {
        if (viewport) this.historyViewports.set(name, viewport);
        else this.historyViewports.delete(name);
      },
    });
  }

  private historyMessageActionsKey(
    item: Extract<VisibleTimelineItem, { kind: 'history-message' }>,
    showFooter: boolean,
  ): boolean {
    if (item.message.role?.toLowerCase() !== 'user') {
      return Boolean(this.historyAssistantForkPoint(item, showFooter));
    }
    if (!this.userMessageHistoryActionsAvailable) return false;
    const entryId = openClawEntryId(item.message);
    if (!entryId || !this.actionEligibilityIds.has(entryId)) return false;
    return entryId === this.actionableUserEntryId && Boolean(this.onLastUserMessageAction);
  }

  private historyAssistantForkPoint(
    item: Extract<VisibleTimelineItem, { kind: 'history-message' }>,
    showFooter: boolean,
  ): { entryId: string } | null {
    return this.assistantForkAvailable && showFooter && item.message.role?.toLowerCase() === 'assistant' &&
      (item.runState === 'completed' || item.canForkWithoutReceipt)
      ? this.assistantForkPoint(openClawEntryId(item.message))
      : null;
  }

  private get assistantReadingAnchorScope(): string | undefined {
    const state = this._controller?.state;
    if (!state || !this.processSummarySessionIdentity) return undefined;
    return JSON.stringify([
      this.processSummarySessionIdentity, state.client?.generation ?? 0, this.historyOwnerRevision,
    ]);
  }

  private assistantReadingAnchor(runId: unknown, messageScopeId: unknown): string | undefined {
    if (typeof runId !== 'string' || !runId || typeof messageScopeId !== 'string' || !messageScopeId) return;
    const scope = this.assistantReadingAnchorScope;
    return scope ? JSON.stringify([scope, runId, messageScopeId]) : undefined;
  }

  private historyAnswerAnchor(message: GatewayMessage): string | undefined {
    if (message.role !== 'assistant' || isFailedRunMessage(message) ||
      message.phase === 'commentary' || message.channel === 'commentary') return;
    if (!this._controller && this.directReply && message.id === this.directReply.messageId &&
        gatewayMessageRunId(message) === this.directReply.runId) {
      return directReplyReadingAnchor(this.directReply);
    }
    if (!openClawEntryId(message)) return;
    const delivery = message.openclawDelivery as { messageScopeId?: unknown } | undefined;
    return this.assistantReadingAnchor(message.__openclaw?.runId ?? message.runId, delivery?.messageScopeId);
  }

  private completedProcessExpanded(item: CompletedProcessTimelineItem): boolean {
    return this.historyDisclosureState.expanded(item.key, this.processSummariesExpanded, item.items.flatMap(child => [
      child.key,
      ...(child.kind === 'process-summary' ? child.items.flatMap(process => [
        `process:${process.id}`,
        // Live and persisted projections can assign different row IDs to the same call.
        ...(process.type === 'tool' && process.toolCallId && process.toolCallId !== process.id
          ? [toolDisclosureIdentity(process)] : []),
      ]) : []),
    ]));
  }

  private renderVisibleTimelineItem(
    item: VisibleTimelineItem,
    showAvatar: boolean,
    showFooter: boolean,
    withinCompletedProcess = false,
    childReadingAnchorKey?: string,
  ): TemplateResult | typeof nothing {
    if (item.kind === 'compaction') {
      return item.item.message
        ? this.renderVisibleTimelineItem(
            { kind: 'history-message', key: item.key, message: item.item.message },
            false,
            false,
          )
        : nothing;
    }
    if (item.kind === 'completed-process') {
      const expanded = this.completedProcessExpanded(item);
      return renderCompletedProcess(item, {
        sessionIdentity: this.processSummarySessionIdentity,
        showAvatar,
        expanded,
        showTurnStatus: this.showProcessTurnStatus,
        onRender: this.completedProcessMotion.ref(item, expanded),
        assistantAvatar: this.assistantAvatar,
        renderItem: (child, childShowsAvatar) =>
          this.renderVisibleTimelineItem(child, childShowsAvatar, false, true),
        renderItems: render => this.renderHistoryViewport(
          `completed:${item.key}`,
          item.items,
          child => child.key,
          render,
          expanded ? childReadingAnchorKey : undefined,
        ),
      });
    }
    if (item.kind === 'phase-boundary') {
      return html`
        <div class="phase-boundary" data-history-key=${item.key} role="separator">
          <span>${item.label}</span>
        </div>
      `;
    }
    if (item.kind === 'history-message') {
      if (isFailedRunMessage(item.message)) {
        return html`
          <div
            class="chat-history-row"
            data-history-key=${item.key}
            data-minimap-anchor=${item.key}
          >
            ${renderTerminalTimelineMessage(
              readFailedRunMessageText(item.message),
              'error',
              showAvatar,
              showFooter ? this.failedRunFooter(item) : nothing,
            )}
          </div>
        `;
      }
      const historyItems = this.buildItems([item.message], [], [], null).map(historyItem =>
        historyItem.kind === 'group' &&
        historyItem.role === 'assistant' && item.runState !== undefined
          ? {
              ...historyItem,
              durationMs: this.showProcessTurnStatus ? undefined : item.durationMs,
              runState: this._controller ? item.runState : undefined,
              ...(item.completedAt !== undefined ? { timestamp: item.completedAt } : {}),
            }
          : historyItem,
      );
      const entryId = openClawEntryId(item.message);
      const pendingInputState = nativePendingInputState(item.message);
      const userMessageStatus: UserMessageStatus | undefined =
        pendingInputState === 'cancelled' || pendingInputState === 'interrupted'
          ? {
              state: pendingInputState,
              label: i18nService.t(
                pendingInputState === 'cancelled'
                  ? 'messagePendingInputCancelledShort' : 'messagePendingInputInterruptedShort',
              ),
              description: i18nService.t(
                pendingInputState === 'cancelled'
                  ? 'messagePendingInputCancelled' : 'messagePendingInputInterrupted',
              ),
            }
          : undefined;
      const isPersistedUserMessage =
        !pendingInputState && item.message.role?.toLowerCase() === 'user' && entryId;
      const readingAnchor = this.historyAnswerAnchor(item.message) ??
        (isPersistedUserMessage && readCommittedUserInputKey(item.message) ? `user-entry:${entryId}` : undefined);
      const canEditOrWithdraw =
        isPersistedUserMessage &&
        entryId === this.actionableUserEntryId &&
        this.actionEligibilityIds.has(entryId) &&
        Boolean(this.onLastUserMessageAction);
      const userMessageActions =
        entryId && canEditOrWithdraw
          ? {
              entryId,
              canEdit: canEditOrWithdraw,
              canWithdraw: canEditOrWithdraw,
              onAction: (action: UserMessageHistoryAction, targetEntryId: string) => {
                if (action === 'edit') {
                  this.userMessageEditor = {
                    entryId: targetEntryId,
                    value: extractTextCached(item.message) ?? '',
                    submitting: false,
                  };
                  void this.updateComplete.then(() => {
                    this.renderRoot
                      .querySelector<HTMLTextAreaElement>('.user-message-editor__input')
                      ?.focus();
                  });
                  return;
                }
                this.onLastUserMessageAction?.(action, targetEntryId);
              },
              ...(canEditOrWithdraw && this.userMessageEditor?.entryId === entryId
                ? {
                    editor: {
                      value: this.userMessageEditor.value,
                      submitting: this.userMessageEditor.submitting,
                      onChange: (value: string) => {
                        if (!this.userMessageEditor || this.userMessageEditor.entryId !== entryId)
                          return;
                        this.userMessageEditor = { ...this.userMessageEditor, value };
                      },
                      onCancel: () => {
                        if (!this.userMessageEditor?.submitting) this.userMessageEditor = null;
                      },
                      onSubmit: async () => {
                        if (!this.userMessageEditor || this.userMessageEditor.submitting) return;
                        const value = this.userMessageEditor.value;
                        this.userMessageEditor = { ...this.userMessageEditor, submitting: true };
                        const completed = await this.onLastUserMessageAction?.(
                          'edit',
                          entryId,
                          value,
                        );
                        if (completed) {
                          this.userMessageEditor = null;
                        } else if (this.userMessageEditor?.entryId === entryId) {
                          this.userMessageEditor = { ...this.userMessageEditor, submitting: false };
                        }
                      },
                    },
                  }
                : {}),
            }
          : undefined;
      const assistantForkPoint = this.historyAssistantForkPoint(item, showFooter);
      const assistantMessageFork = assistantForkPoint
        ? {
            ...assistantForkPoint,
            onFork: (sourceEntryId: string) => {
              void this.onAssistantMessageFork?.(sourceEntryId);
            },
          }
        : undefined;
      return html`
        <div
          class="chat-history-row"
          data-history-key=${item.key}
          data-minimap-anchor=${item.key}
          data-entry-id=${entryId ?? nothing}
          data-reading-anchor=${readingAnchor ?? nothing}
          ${ref(sendMotionRef(item.message))}
        >
          ${this.renderItems(
            historyItems,
            null,
            showAvatar,
            showFooter,
            userMessageActions,
            assistantMessageFork,
            item.key,
            userMessageStatus,
          )}
        </div>
      `;
    }
    let expanded = item.kind === 'process-summary' &&
      ((this.processSummariesExpanded && !this.renderedCollapsedProcessSummaryKeys.has(item.key)) ||
        this.renderedOpenProcessSummaryKey === item.key);
    if (item.kind === 'process-summary' &&
      ![...this.renderRoot.querySelectorAll<HTMLElement>('[data-process-summary-key]')]
        .some(element => element.dataset.processSummaryKey === item.key)) {
      expanded = this.historyDisclosureState.expanded(item.key, expanded);
    }
    return renderTimelineItem(
      item,
      Date.now(),
      expanded,
      showAvatar,
      this.editDiffModes,
      this.handleEditDiffModeChange,
      this.localTtsAvailable
        ? {
            state: this.getSpeechState(item.key),
            onSpeak: this.handleSpeak,
          }
        : undefined,
      this.assistantAvatar,
      process => this.thinkingContentPresentation.render(process),
      {
        workingDirectory: this.workingDirectory,
        onOpenFile: this.onOpenFile,
        sessionKey: this.mediaSessionKey,
        readToolImage: this.readToolImages(),
        withinCompletedProcess,
        readingAnchor: item.kind === 'content' && item.item.preambleItemId === undefined
          ? this.directLiveReadingAnchor?.rowKey === item.key
            ? this.directLiveReadingAnchor.anchor
            : this.assistantReadingAnchor(item.nativeRunId, item.item.assistantTextScopeId)
          : undefined,
        onProcessSummaryRender: item.kind === 'process-summary' && !withinCompletedProcess
          ? this.completedProcessMotion.ref(item, expanded)
          : undefined,
      },
      item.kind === 'process-summary'
        ? (items, render) => this.renderHistoryViewport(
            `process:${item.key}`,
            items,
            process => process.id,
            render,
          )
        : undefined,
    );
  }

  private renderMinimap(prefix: readonly ChatMinimapEntry[], tail: ChatMinimapEntry | null = null) {
    // Removing the previous scope's child part disconnects its directive and cancels its frame.
    return repeat([this.assistantReadingAnchorScope], scope => scope, () => html`${chatMinimap({
      host: this,
      prefix,
      tail,
      allowUnkeyedAnchors: !this._controller,
      navigate: this.scrollToMinimapEntry,
      bind: this.bindMinimap,
    })}`);
  }

  private readonly bindMinimap = (minimap: ChatMinimapHandle, connected: boolean): void => {
    // Lit can connect the replacement before disconnecting the previous part.
    if (connected) this.minimap = minimap;
    else if (this.minimap === minimap) this.minimap = null;
  };

  private readonly scrollToMinimapEntry = (entry: ChatMinimapEntry, entryIndex: number): boolean => {
    this.flushHistoryRender();
    this.revealHistoryPresentation(item => item.key === entry.anchorKey);
    const target = this.resolveMinimapAnchor(entry, entryIndex);
    if (!target) return false;

    const hostTop = this.getBoundingClientRect().top;
    const targetTop = target.getBoundingClientRect().top;
    const nextScrollTop = Math.max(0, this.scrollTop + targetTop - hostTop - 16);
    this.chatScrollController.navigateTo(nextScrollTop, 'smooth');
    return true;
  };

  private flushHistoryRender(): void {
    if (!this.historyRenderScheduler.isPending) return;
    this.historyRenderScheduler.flush();
    this.requestUpdate();
    this.performUpdate();
  }

  private revealHistoryPresentation(matches: (item: VisibleTimelineItem) => boolean): boolean {
    for (const row of this.historyPresentationRows) {
      const item = row.item;
      if (matches(item)) return this.revealPersistedHistoryRow(item.key);
      if (item.kind !== 'completed-process') continue;
      const child = item.items.find(matches);
      if (!child) continue;
      this.revealPersistedHistoryRow(item.key);
      materializeDisclosureContents(this.renderRoot);
      return this.historyViewports.get(`completed:${item.key}`)?.reveal(child.key) ?? false;
    }
    return false;
  }

  private revealPersistedHistoryRow(key: string): boolean {
    return this.historyViewports.get('history')?.reveal(key) === true ||
      this.historyViewports.get(FOLLOWING_HISTORY_VIEWPORT)?.reveal(key) === true ||
      this.activeHistoryRowKeys?.has(key) === true;
  }

  private readonly handleMinimapScroll = (): void => {
    this.minimap?.refresh();
  };

  private resolveMinimapAnchor(entry: ChatMinimapEntry, entryIndex: number): HTMLElement | null {
    const keyedAnchor = this.renderRoot.querySelector<HTMLElement>(
      `[data-minimap-anchor="${CSS.escape(entry.anchorKey)}"]`,
    );
    if (keyedAnchor) return keyedAnchor;
    if (entryIndex < 0 || this._controller || this.renderRoot.querySelector('[data-minimap-anchor]')) {
      return null;
    }
    return (
      this.renderRoot.querySelectorAll<HTMLElement>('.chat-container .chat-group--user')[
        entryIndex
      ] ?? null
    );
  }

  private projectHistoryWithAcpTools(
    source: readonly PersistedTimelineItem[],
    progress: AcpRunProgressSnapshot | null,
  ): readonly PersistedTimelineItem[] {
    if (!progress) {
      this.historyWithAcpTools = null;
      return source;
    }
    const cached = this.historyWithAcpTools;
    if (cached?.source === source && cached.progress === progress) return cached.timeline;
    const timeline = attachRetiredAcpTools(source, progress);
    this.historyWithAcpTools = { source, progress, timeline };
    return timeline;
  }

  private activeTurnForDisplay(ctrl: ChatController | null): AssistantTurn | null {
    return ctrl ? ctrl.state.transcript.activeTurn : this.activeTurn;
  }

  private projectActiveTimeline(turn: AssistantTurn | null, steeringBoundaries?: LiveSteeringBoundaries) {
    const chat = this._controller?.state;
    const runId = turn ? (turn.status === 'running' ? turn.runId : null) : chat?.chatSending ? chat.chatRunId : null;
    const start = this.executionStart;
    const connectedAt = start === undefined ? null : chat?.gatewayConnectedAt ?? null;
    const activity = chat?.runActivity ?? null;
    const currentActivity = start === undefined || activity?.runId === runId || (runId === null && activity?.yielded)
      ? activity : null;
    // Require Main's verification for this connection and the displayed native run.
    const verifiedStart = start && start.runId === runId && chat?.connected && chat.transportStatus === 'connected' &&
      start.nativeSessionId === chat.currentSessionId && (!turn || turn.sessionId === start.nativeSessionId) &&
      connectedAt !== null && start.verifiedAt > connectedAt
      ? start.startedAt : undefined;
    const waitingStatus = chat
      ? projectWaitingStatus({
          activity: currentActivity,
          transportStatus: chat.transportStatus,
          quietStartedAfter: connectedAt === null ? undefined : Math.max(verifiedStart ?? 0, connectedAt),
        })
      : null;
    const executionStartedAt = start === undefined ? undefined
      : isUnconfirmedWaitingStatus(waitingStatus) ? null : verifiedStart ?? null;
    // Recovered counters remain visible while the update age waits for this connection's first progress.
    const displayActivity = currentActivity?.lastModelActivityAt != null && connectedAt !== null &&
      currentActivity.lastModelActivityAt < connectedAt ? { ...currentActivity, lastModelActivityAt: null } : currentActivity;
    const childActivity = this.subagentActivity;
    return {
      waitingStatus,
      executionStartedAt,
      items: projectTurnItems(
        turn,
        chat?.chatSending ?? this.isStreaming,
        waitingStatus,
        displayActivity,
        chat?.connected === true && chat.gatewayConnectedAt !== null && childActivity?.running === true &&
          childActivity.sessionKey === chat.sessionKey && childActivity.sessionId === chat.currentSessionId &&
          childActivity.observedAt > chat.gatewayConnectedAt,
        executionStartedAt,
        steeringBoundaries,
      ),
    };
  }

  private renderItem(
    item: ChatItem | MessageGroup,
    thinkingStream: string | null = null,
    showAvatar = true,
  ): TemplateResult | typeof nothing {
    if (!item) return nothing;

    if ('kind' in item) {
      if (item.kind === 'group') {
        return renderMessageBlock(item as MessageGroup, {
          searchQuery: this.searchQuery,
          showAvatar,
          assistantName: this.assistantName,
          assistantAvatar: this.assistantAvatar,
          peerColors: this.peerColors,
          peerNames: this.peerNames,
          peerPerspective: this.peerPerspective,
          workingDirectory: this.workingDirectory,
          sessionKey: this.mediaSessionKey,
          onOpenFile: this.onOpenFile,
          speechState: this.getSpeechState(item.key),
          onSpeak: this.localTtsAvailable ? this.handleSpeak : undefined,
        });
      }
      if (item.kind === 'stream') {
        const streamItem = item as {
          kind: 'stream';
          text: string;
          thinkingText?: string | null;
          startedAt: number;
          isStreaming: boolean;
        };
        const thinkingText =
          streamItem.thinkingText ?? (streamItem.isStreaming ? thinkingStream : null);
        return renderStreamingGroup(streamItem.text, streamItem.startedAt, thinkingText, {
          showAvatar,
          onOpenFile: this.onOpenFile,
          workingDirectory: this.workingDirectory,
          sessionKey: this.mediaSessionKey,
        });
      }
      if (item.kind === 'divider') {
        return renderCompactionDivider(item);
      }
      if (item.kind === 'reading-indicator') {
        return nothing;
      }
    }

    return nothing;
  }

  private renderItems(
    items: Array<ChatItem | MessageGroup>,
    thinkingStream: string | null = null,
    initialAssistantAvatar?: boolean,
    allowFooter = true,
    userMessageActions?: {
      entryId: string;
      onAction: (action: UserMessageHistoryAction, entryId: string) => void;
    },
    assistantMessageFork?: {
      entryId: string;
      onFork: (entryId: string) => void;
    },
    disclosureOwner?: string,
    userMessageStatus?: UserMessageStatus,
  ): Array<TemplateResult | typeof nothing> {
    const rendered: Array<TemplateResult | typeof nothing> = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const prev = items[index - 1];
      const next = items[index + 1];
      if (
        item?.kind === 'group' &&
        item.role === 'assistant' &&
        next?.kind === 'stream' &&
        next.isStreaming
      ) {
        rendered.push(
          renderMessageBlockWithTrailingStream(item, next.text, thinkingStream, {
            disclosureOwner,
            searchQuery: this.searchQuery,
            showAvatar: shouldRenderGroupAvatarByPrevItem(item as MessageGroup, prev),
            workingDirectory: this.workingDirectory,
            sessionKey: this.mediaSessionKey,
            onOpenFile: this.onOpenFile,
            assistantName: this.assistantName,
            assistantAvatar: this.assistantAvatar,
            peerColors: this.peerColors,
            peerNames: this.peerNames,
            peerPerspective: this.peerPerspective,
            speechState: this.getSpeechState(item.key),
            onSpeak: this.localTtsAvailable ? this.handleSpeak : undefined,
          }),
        );
        index += 1;
        continue;
      }

      if (item?.kind === 'group') {
        const showAvatar =
          index === 0 && item.role === 'assistant'
            ? (initialAssistantAvatar ??
              shouldRenderGroupAvatarByPrevItem(item as MessageGroup, prev))
            : shouldRenderGroupAvatarByPrevItem(item as MessageGroup, prev);
        rendered.push(
          renderMessageBlock(item as MessageGroup, {
            disclosureOwner,
            searchQuery: this.searchQuery,
            showFooter:
              allowFooter && shouldRenderGroupFooterByNextItem(item as MessageGroup, next),
            showAvatar,
            assistantName: this.assistantName,
            assistantAvatar: this.assistantAvatar,
            peerColors: this.peerColors,
            peerNames: this.peerNames,
            peerPerspective: this.peerPerspective,
            workingDirectory: this.workingDirectory,
            sessionKey: this.mediaSessionKey,
            onOpenFile: this.onOpenFile,
            speechState: this.getSpeechState(item.key),
            onSpeak: this.localTtsAvailable ? this.handleSpeak : undefined,
            userMessageActions,
            userMessageStatus,
            assistantMessageFork,
          }),
        );
        continue;
      }

      const showAvatar =
        item?.kind === 'stream'
          ? !(prev?.kind === 'group' && prev.role === 'assistant') && prev?.kind !== 'stream'
          : true;
      rendered.push(this.renderItem(item, thinkingStream, showAvatar));
    }

    return rendered;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'justdo-chat': JustDoChatElement;
  }
}
