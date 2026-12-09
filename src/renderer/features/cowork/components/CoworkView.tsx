import {
  AdjustmentsHorizontalIcon,
  ArrowTopRightOnSquareIcon,
  ArrowUturnLeftIcon,
  ChatBubbleLeftEllipsisIcon,
  ClipboardDocumentCheckIcon,
  CommandLineIcon,
  DocumentPlusIcon,
  DocumentTextIcon,
  LinkIcon,
  PhotoIcon,
  QueueListIcon,
  ShareIcon,
} from '@heroicons/react/24/outline';
import { AgentExecutionRuntimeId } from '@shared/agents/agentExecutionSelection';
import { MAIN_USER_AGENT_ID } from '@shared/agents/agents';
import type { AppShortcutAction } from '@shared/app/shortcuts';
import { type BrowserAgentInteractionState } from '@shared/browser/browser';
import { type BrowserAnnotationDraft } from '@shared/browser/browserAnnotation';
import { BrowserLinkTarget, isWebBrowserLink } from '@shared/browser/browserLinkOpening';
import { BROWSER_ANNOTATION_CONTEXT_MAX_LENGTH, composeBrowserGatewayPrompt, parseBrowserAnnotationPrompt, serializeBrowserAnnotationContext } from '@shared/browser/browserMessageContext';
import { type BrowserRecordingDraft, recordingImagesInStepOrder } from '@shared/browser/browserRecording';
import { DEFAULT_MAX_RETAINED_DISPLAY_TABS } from '@shared/cowork/displayTabRetention';
import { CoworkInteractionKind } from '@shared/cowork/interactions/interactions';
import { getMessageTitleInput } from '@shared/cowork/messageInput';
import type { SessionExportMcpAppBranding } from '@shared/cowork/sessionExportMcpAppBranding';
import type { SessionRunTiming } from '@shared/cowork/sessionRun';
import { isGoalEditCommand, resolveSlashInput } from '@shared/cowork/slashCommands';
import type { SubagentReadFailure } from '@shared/cowork/subagentDetails';
import { ExternalSessionSource } from '@shared/integrations/externalSession';
import { type ProgressCard, type ProgressCardViewState } from '@shared/openclaw/progressCard';
import { OpenClawToolName } from '@shared/plugins/nativeIds';
import { HOME_WORKSPACE_SESSION_ID } from '@shared/preview/filePreview';
import { resolvePermissionMode, toOpenClawSessionPermissionMode } from '@shared/security/approvals';
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import { observeChatContentWidth } from '@/app/chatContentWidth';
import RestoredHistoryNotice from '@/app/shell/startup/history/RestoredHistoryNotice';
import ApplicationLoading, {
  useInitialWorkspaceReadiness,
} from '@/app/shell/startup/routing/ApplicationLoading';
import { RendererStartupActivity } from '@/app/shell/startup/routing/startupPresentation';
import {
  getEngineReadinessSnapshot,
  useEngineReadiness,
} from '@/app/shell/startup/routing/useEngineReadiness';
import {
  BROWSER_ANNOTATION_MAX_COUNT,
  BROWSER_ANNOTATION_MAX_IMAGE_BYTES,
  browserAnnotationDataBytes,
} from '@/features/browser/annotation/browserAnnotation';
import BrowserPanel, {
  BROWSER_PANEL_DEFAULT_WIDTH,
  type BrowserPanelHandle,
  getBrowserTabDisplayTitle,
} from '@/features/browser/BrowserPanel';
import {
  type PendingBrowserAgentPanelState,
  promoteBrowserPanelTabs,
  promotePendingBrowserPanelItems,
} from '@/features/browser/browserPanelRetention';
import BrowserTabIcon from '@/features/browser/BrowserTabIcon';
import { browserTaskStopped } from '@/features/browser/intervention/browserTaskStopped';
import { MessageBrowserEvent } from '@/features/browser/messageBrowserLinks';
import { recordingSubmissionIssue } from '@/features/browser/recording/browserRecordingSubmission';
import {
  prepareBrowserRecordingForSend,
  sameRecordingPreparationSource,
  withoutRecordingFilesForSend,
} from '@/features/browser/recording/prepareBrowserRecordingForSend';
import { getBrowserTabLimit, useBrowserTabLimit } from '@/features/browser/useBrowserTabLimit';
import PlanApprovalDrawer from '@/features/cowork/components/approvals/PlanApprovalDrawer';
import {
  initialPlanPreviewState,
  planPreviewReducer,
  retainedPlanForSession,
} from '@/features/cowork/components/approvals/planPreviewState';
import JustDoChatWrapper, {
  type JustDoChatWrapperRef,
} from '@/features/cowork/components/chat/JustDoChatWrapper';
import SideChatPanel from '@/features/cowork/components/chat/SideChatPanel';
import CoworkPromptInput, {
  appendMediaDirectiveLines,
  type CoworkPromptInputRef,
} from '@/features/cowork/components/composer/CoworkPromptInput';
import { COMPOSER_FRAME_CLASS } from '@/features/cowork/components/composer/draft/composerStyles';
import { resolveAgentModelSelection } from '@/features/cowork/components/composer/selection/agentModelSelection';
import { captureHomeComposerModelSelection } from '@/features/cowork/components/composer/selection/homeModelSelection';
import {
  captureComposerDraftLifetime,
  type ComposerSubmissionMetadata,
  resolveComposerSubmissionStartedAt,
} from '@/features/cowork/components/composer/submission/composerSubmissionTiming';
import { submitCoworkMessage } from '@/features/cowork/components/composer/submission/coworkMessageSubmit';
import { QueuedInputCards } from '@/features/cowork/components/composer/submission/QueuedInputCards';
import {
  dismissWorktreeInitialCommit,
  useWorktreeInitialCommit,
} from '@/features/cowork/components/composer/worktree/useWorktreeInitialCommit';
import CoworkDisplayPanel, {
  type CoworkDisplayTab,
  type CoworkDisplayTabCloseActions,
} from '@/features/cowork/components/display/CoworkDisplayPanel';
import DisplayPanelLauncher from '@/features/cowork/components/display/DisplayPanelLauncher';
import SessionSummaryPanel from '@/features/cowork/components/display/summary/SessionSummaryPanel';
import SessionSummaryResourceList from '@/features/cowork/components/display/summary/SessionSummaryResourceList';
import { useSessionSummaryVisibility } from '@/features/cowork/components/display/summary/useSessionSummaryVisibility';
import {
  getAdjacentDisplayTabId,
  getBrowserPanelTargetId,
} from '@/features/cowork/components/display/tabs/displayTabSelection';
import NewDisplayTabButton from '@/features/cowork/components/display/tabs/NewDisplayTabButton';
import { useDisplayTabOrder } from '@/features/cowork/components/display/tabs/useDisplayTabOrder';
import { useDisplayTabSelection } from '@/features/cowork/components/display/tabs/useDisplayTabSelection';
import { useMcpAppTabs } from '@/features/cowork/components/display/tabs/useMcpAppTabs';
import { useRecordingReviewTabs } from '@/features/cowork/components/display/tabs/useRecordingReviewTabs';
import {
  HOME_DISPLAY_SESSION_KEY,
  useSessionDisplayState,
} from '@/features/cowork/components/display/tabs/useSessionDisplayState';
import { WORKSPACE_PRESENTATION_EVENT } from '@/features/cowork/components/display/workspace/useWorkspacePortal';
import { inferInitialGoalObjective } from '@/features/cowork/components/goals/goalPendingObjective';
import { useSessionRunProgress } from '@/features/cowork/components/goals/useSessionRunProgress';
import type { OpenMcpAppFile } from '@/features/cowork/components/mcpApps/fileApps';
import type { McpAppComposerMenu } from '@/features/cowork/components/mcpApps/McpAppsControls';
import { saveAppMessageAttachments } from '@/features/cowork/components/mcpApps/messageAttachments';
import { useHomeFileApps } from '@/features/cowork/components/mcpApps/useHomeFileApps';
import FilePreviewDrawer, {
  type FilePreviewDrawerHandle,
} from '@/features/cowork/components/preview/FilePreviewDrawer';
import {
  type FilePreviewNavigationOptions,
  isFilePreviewWithinPath,
  openManagedFilePreview,
  openResourceFilePreview,
} from '@/features/cowork/components/preview/filePreviewNavigation';
import { IMAGE_PREVIEW_EVENT } from '@/features/cowork/components/preview/imageFilePreview';
import { MessageFileLinkContext } from '@/features/cowork/components/preview/messageFileLinks';
import { openSummaryResource } from '@/features/cowork/components/preview/openSummaryResource';
import {
  SummaryMediaPreview,
  type SummaryMediaPreviewSource,
} from '@/features/cowork/components/preview/SummaryMediaPreview';
import UnsupportedFilePreview from '@/features/cowork/components/preview/UnsupportedFilePreview';
import { useFilePreviewEvents } from '@/features/cowork/components/preview/useFilePreviewEvents';
import { useMessageFileLinkNavigation } from '@/features/cowork/components/preview/useMessageFileLinkNavigation';
import WorkspaceFilesPanel from '@/features/cowork/components/preview/WorkspaceFilesPanel';
import { REVIEW_TAB_ID } from '@/features/cowork/components/review/reviewNavigation';
import { getCompactFolderName, getLastPathSegment } from '@/features/cowork/components/shared/path';
import WorkspaceFileIcon from '@/features/cowork/components/shared/WorkspaceFileIcon';
import { WorktreeSessionIndicator } from '@/features/cowork/components/shared/WorktreeSessionIndicator';
import { CoworkPet } from '@/features/cowork/components/status/CoworkPet';
import { isCoworkRunActive } from '@/features/cowork/components/status/coworkRunActivity';
import {
  resolveBackgroundRuntimeDiscoverySessionIds,
  resolveBackgroundRuntimeSessionIds,
} from '@/features/cowork/components/status/runtimePolling';
import type { ProgressCardRunState } from '@/features/cowork/components/status/SessionProgressCard';
import SubagentMessageDrawer from '@/features/cowork/components/subagents/SubagentMessageDrawer';
import { subagentReadMessage } from '@/features/cowork/components/subagents/subagentReadMessage';
import SubtaskListPanel from '@/features/cowork/components/subagents/SubtaskListPanel';
import {
  reconcileOpenSubtask,
  type Subtask,
} from '@/features/cowork/components/subagents/subtaskPresentation';
import TerminalPanel from '@/features/cowork/components/terminal/TerminalPanel';
import {
  selectCoworkConfig,
  selectCurrentSession,
  selectCurrentSessionMainRuntimeRunning,
  selectDraftBrowserAnnotations,
  selectIsOpenClawEngine,
  selectIsStreaming,
  selectSessionDirectory,
  selectSessionRuntimeActivity,
  selectSessionRunTimings,
} from '@/features/cowork/coworkSelectors';
import { coworkService } from '@/features/cowork/coworkService';
import { addDraftMessageQuote, removeDraftMessageQuotes } from '@/features/cowork/coworkSlice';
import {
  addDraftBrowserAnnotation,
  clearCurrentSession,
  clearDraftBrowserAnnotations,
  type DraftAttachment,
  setCurrentSession,
  setDraftAttachments,
  setDraftBrowserRecording,
  setDraftPrompt,
  setPlanMode,
  setStreaming,
  updateSessionStatus,
} from '@/features/cowork/coworkSlice';
import type {
  CoworkAttachmentPayload,
  CoworkInteractionRequest,
  CoworkInteractionResult,
  CoworkSession,
} from '@/features/cowork/coworkTypes';
import { type CoworkSessionListActionDetail } from '@/features/cowork/sessionListActions';
import { AppPluginSlot } from '@/features/plugins/app/AppPluginSlot';
import { useAppWorkspace } from '@/features/plugins/app/useAppWorkspace';
import { clearActiveSkills } from '@/features/plugins/skills/skillSlice';
import type { SettingsOpenOptions } from '@/features/settings/Settings';
import type { SendMotionOrigin } from '@/libs/openclaw-chat/components/message/send-motion';
import { REVIEW_OPEN_EVENT } from '@/libs/openclaw-chat/components/timeline/review-navigation';
import type {
  ChatContextUsageSnapshot,
  RewindEditorDraft,
} from '@/libs/openclaw-chat/gateway/chat-controller';
import { RecordingRewindUnavailableError } from '@/libs/openclaw-chat/gateway/history/chat-controller-history';
import type { QueuedInputSnapshot } from '@/libs/openclaw-chat/gateway/input/chat-pending-inputs';
import { fingerprintChatInput } from '@/libs/openclaw-chat/gateway/input/chat-queued-input';
import type { QueuedInputActionGuard } from '@/libs/openclaw-chat/gateway/input/chat-queued-input-steering';
import { FilePreviewOrigin } from '@/libs/openclaw-chat/message-actions';
import type {
  SessionSummaryResources,
  SummaryResource,
} from '@/libs/openclaw-chat/model/timeline/session-summary-resources';
import { OPEN_SPAWNED_AGENT_EVENT } from '@/libs/openclaw-chat/model/tools/spawn-tool-target';
import {
  COWORK_PLAN_PREVIEW_EVENT,
  isCoworkPlanPreview,
} from '@/libs/openclaw-chat/model/turn/plan-preview';
import { i18nService } from '@/services/i18n';
import { getGreetingPeriod, pickHomeGreeting } from '@/services/i18n/homeGreetings';
import BrainIcon from '@/shared/components/icons/BrainIcon';
import FolderIcon from '@/shared/components/icons/FolderIcon';
import SearchIcon from '@/shared/components/icons/SearchIcon';
import Modal from '@/shared/components/ui/Modal';
import { OwnerDocumentContext } from '@/shared/dom/ownerDocument';
import { type RootState, store } from '@/store';

import { readAppInput } from '../../../../../plugins/extensions/runtime-services/contracts/app-input';
import type { AppSubmission } from '../../../../../plugins/sdk/app-plugin-sdk/contracts';
import { renderCoworkHomeWorkspace } from './chat/CoworkHomeWorkspace';
import { useAutomaticErrorRetryActivity } from './chat/useAutomaticErrorRetryActivity';
import { useCoworkSideChats } from './chat/useCoworkSideChats';
import type { MessageQuoteHandler } from './composer/draft/messageQuote';
import {
  bindSessionSubmissionRun,
  createSessionSubmission,
  getSessionStopOperationKey,
  hasAcceptedSubmissionSuccessor,
  readRetainedDirectSubmission,
  type SessionSubmission,
  stopSessionSubmission,
} from './composer/submission/sessionSubmission';
import {
  BROWSER_DISPLAY_TAB_PREFIX,
  browserDisplayTabId,
  FILE_DISPLAY_TAB_PREFIX,
  fileDisplayTabId,
  MAX_TERMINAL_TABS,
  PLAN_DISPLAY_TAB_ID,
  SUBAGENT_DISPLAY_TAB_ID,
  SUBAGENTS_DISPLAY_TAB_ID,
  SUMMARY_RESOURCE_DISPLAY_TAB_IDS,
  type SummaryResourceListKind,
  TERMINAL_DISPLAY_TAB_PREFIX,
  WORKSPACE_FILES_DISPLAY_TAB_ID,
} from './display/tabs/displayTabIds';
import { useCoworkBrowserPanels } from './display/tabs/useCoworkBrowserPanels';
import { useMcpAppReferenceTabs } from './display/tabs/useMcpAppReferenceTabs';
import { useWebpageEmbedTabs } from './display/tabs/useWebpageEmbedTabs';
import { useWidgetReferenceTabs } from './display/tabs/useWidgetReferenceTabs';
import SessionReviewPanel from './review/SessionReviewPanel';
import SessionWorkspacePicker from './sessions/SessionWorkspacePicker';
import type { SessionTranscriptMutation } from './sessions/useCoworkSessionActions';
import { useCoworkSessionActions } from './sessions/useCoworkSessionActions';
import { useCoworkRuntimePolling } from './status/useCoworkRuntimePolling';
import { useSessionFocusRefresh } from './status/useSessionFocusRefresh';

const DEBUG_COWORK_VIEW =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_DEBUG_COWORK_VIEW === 'true';

const getSystemTerminalLabel = (): string => {
  if (window.electron.platform === 'win32') {
    return i18nService.t('coworkOpenWindowsSystemTerminal');
  }
  if (window.electron.platform === 'darwin') {
    return i18nService.t('coworkOpenMacSystemTerminal');
  }
  return i18nService.t('coworkOpenSystemTerminal');
};
function resolveProgressCardRunState(
  card: ProgressCard,
  runtimeRunning: boolean,
  runTimings: readonly SessionRunTiming[],
): ProgressCardRunState {
  const matchingRun = [...runTimings]
    .sort((left, right) => right.startedAt - left.startedAt)
    .find(
      timing =>
        card.updatedAt >= timing.startedAt &&
        (timing.endedAt === undefined || card.updatedAt <= timing.endedAt),
    );
  if (!matchingRun) return runtimeRunning ? 'running' : 'idle';
  if (matchingRun.state === 'running') return runtimeRunning ? 'running' : 'idle';
  return matchingRun.state;
}

function debugLog(...args: unknown[]): void {
  if (DEBUG_COWORK_VIEW) {
    console.debug(...args);
  }
}

export interface CoworkViewProps {
  onRequestAppSettings?: (options?: SettingsOpenOptions) => void;
  isQuestionInputBlocked?: boolean;
  inputBlockedMessage?: string;
  onNewChat?: () => void;
  planInteraction?: CoworkInteractionRequest | null;
  onPlanRespond?: (result: CoworkInteractionResult) => Promise<boolean>;
}

export type WorkspaceShortcutAction = Exclude<AppShortcutAction, 'newChat' | 'search' | 'settings'>;

export interface CoworkViewHandle {
  readSessionExportBranding: (sessionId: string) => SessionExportMcpAppBranding | undefined;
  focusComposer: () => void;
  runWorkspaceShortcut: (action: WorkspaceShortcutAction) => void;
  requestFilePreviewTransition: (options?: FilePreviewNavigationOptions) => Promise<boolean>;
  revealSearchMatch: (
    match: import('@shared/cowork/sessionSearch').CoworkSessionMessageSearchMatch,
  ) => void;
}

// Keep the last greeting across home view remounts in this app session.
let lastHomeGreeting: string | undefined;

type PendingMessageHistoryAction = {
  action: 'edit' | 'withdraw';
  entryId: string;
  sourceSessionId: string;
  confirmationKey: string;
  editedText?: string;
};

function restoredDraftAttachments(draft: RewindEditorDraft): DraftAttachment[] {
  const restoredAt = Date.now();
  const inline = draft.attachments.map((attachment, index) => ({
    path: `inline:${attachment.name}:reedit-${restoredAt}-${index}`,
    name: attachment.name,
    isImage: attachment.mimeType.startsWith('image/'),
    dataUrl: `data:${attachment.mimeType};base64,${attachment.base64Data}`,
  }));
  const paths = draft.filePaths.map(filePath => {
    const pathParts = filePath.split(/[\\/]/u).filter(Boolean);
    const name = pathParts[pathParts.length - 1] ?? filePath;
    return {
      path: filePath,
      name,
      isImage: /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)(?:[?#].*)?$/iu.test(filePath),
    };
  });
  return [...inline, ...paths];
}

const CoworkView = forwardRef<CoworkViewHandle, CoworkViewProps>((props, ref) => {
  const {
    onRequestAppSettings,
    isQuestionInputBlocked = false,
    inputBlockedMessage,
    onNewChat,
    planInteraction = null,
    onPlanRespond,
  } = props;
  const dispatch = useDispatch();
  const currentSession = useSelector(selectCurrentSession);
  const currentSessionId = currentSession?.id ?? null;
  const chatWidthCleanupRef = useRef<(() => void) | null>(null);
  const bindChatContentWidth = useCallback((pane: HTMLDivElement | null): void => {
    chatWidthCleanupRef.current?.();
    chatWidthCleanupRef.current = null;
    if (!pane?.parentElement) return;
    const observer = observeChatContentWidth(pane, window.electron?.window, pane.parentElement);
    chatWidthCleanupRef.current = observer.dispose;
  }, []);
  const [isWorkspaceDetached, setIsWorkspaceDetached] = useState(false);
  const sessions = useSelector(selectSessionDirectory);
  const config = useSelector(selectCoworkConfig);
  const [isInitialized, setIsInitialized] = useState(false);
  const [startupActivity, setStartupActivity] = useState<RendererStartupActivity>(
    RendererStartupActivity.Conversations,
  );
  const [startupError, setStartupError] = useState<string | null>(null);
  useInitialWorkspaceReadiness(isInitialized, startupError);
  const [greetingPeriod, setGreetingPeriod] = useState(() =>
    getGreetingPeriod(new Date().getHours()),
  );
  const [greetingKey, setGreetingKey] = useState(() =>
    pickHomeGreeting(getGreetingPeriod(new Date().getHours()), lastHomeGreeting),
  );
  useEffect(() => {
    const timer = setInterval(
      () => setGreetingPeriod(getGreetingPeriod(new Date().getHours())),
      60_000,
    );
    return () => clearInterval(timer);
  }, []);
  const [subtaskSnapshot, setSubtaskSnapshot] = useState<{
    sessionId: string | null;
    tasks: Subtask[];
  }>();
  const subtasks = subtaskSnapshot?.sessionId === currentSessionId ? subtaskSnapshot.tasks : [];
  const [subtaskReadFailure, setSubtaskReadFailure] = useState<{
    sessionId: string | null;
    reason: SubagentReadFailure;
  } | null>(null);
  const subtaskReadError = subtaskReadFailure?.sessionId === currentSessionId
    ? subtaskReadFailure.reason
    : undefined;
  const [subagentsPortalTarget, setSubagentsPortalTarget] = useState<HTMLDivElement | null>(null);
  const [summaryResources, setSummaryResources] = useState<SessionSummaryResources | null>(null);
  const {
    sessionKey: displaySessionKey,
    states: displayStates,
    state: {
      selectedSubagent,
      isSubagentsTabOpen,
      summaryResourceTabs,
      isDisplayPanelOpen,
      isBrowserPanelOpen,
      hasBrowserPanelOpened,
      browserPanelWidth,
      browserTabs,
      browserTabCreationSequence,
      terminalTabs,
      preferredDisplayTabId,
      sideChatTabs,
      isWorkspaceFilesOpen,
      isWorkspaceFilesTabOpen,
      isReviewOpen,
      reviewFocusPath,
      reviewFocusVersion,
      filesReveal,
      filePreviews,
      unsupportedFilePreviews,
    },
    setters: {
      setSelectedSubagent,
      setIsSubagentsTabOpen,
      setSummaryResourceTabs,
      setIsDisplayPanelOpen,
      setIsBrowserPanelOpen,
      setHasBrowserPanelOpened,
      setBrowserPanelTargetId,
      setBrowserTabCreationSequence,
      setTerminalTabs,
      setPreferredDisplayTabId,
      setSideChatTabs,
      setIsWorkspaceFilesOpen,
      setIsWorkspaceFilesTabOpen,
      setIsReviewOpen,
      setReviewFocusPath,
      setReviewFocusVersion,
      setFilesReveal,
      setFilePreviews,
      setUnsupportedFilePreviews,
    },
    setSessionField,
    openBrowserTab,
    trackResourcePreview,
    promote: promoteDisplaySession,
  } = useSessionDisplayState(
    currentSessionId,
    BROWSER_PANEL_DEFAULT_WIDTH,
    config.maxRetainedDisplayTabs ?? DEFAULT_MAX_RETAINED_DISPLAY_TABS,
    isInitialized ? sessions.map(session => session.id) : undefined,
    sessions.filter(session => session.status === 'running').map(session => session.id),
  );
  const isWorkspaceVisible = isDisplayPanelOpen || isWorkspaceDetached;
  const detachedRef = useRef(false);
  useEffect(() => {
    const listener = (event: Event) => {
      const next = (event as CustomEvent<boolean>).detail === true;
      if (detachedRef.current && !next) setIsDisplayPanelOpen(true);
      detachedRef.current = next;
      setIsWorkspaceDetached(next);
    };
    window.addEventListener(WORKSPACE_PRESENTATION_EVENT, listener);
    return () => window.removeEventListener(WORKSPACE_PRESENTATION_EVENT, listener);
  }, [setIsDisplayPanelOpen]);
  const summaryToggleRef = useRef<HTMLButtonElement>(null);
  const displayPanelToggleRef = useRef<HTMLButtonElement>(null);
  const [planPreviewState, dispatchPlanPreview] = useReducer(
    planPreviewReducer,
    initialPlanPreviewState,
  );
  const [queuedInputs, setQueuedInputs] = useState<QueuedInputSnapshot | null>(null);
  const [goalPresence, setGoalPresence] = useState<{
    sessionId: string | undefined;
    hasGoal: boolean;
    ready: boolean;
    objective?: string;
  }>({ sessionId: undefined, hasGoal: false, ready: false });
  const [contextUsage, setContextUsage] = useState<ChatContextUsageSnapshot | null>(null);
  const [progressCardState, setProgressCardState] = useState<ProgressCardViewState | null>(null);
  const [isSessionSearchOpen, setIsSessionSearchOpen] = useState(false);
  const [areProcessSummariesExpanded, setAreProcessSummariesExpanded] = useState(false);
  const [pendingSessionListAction, setPendingSessionListAction] =
    useState<CoworkSessionListActionDetail | null>(null);
  const [sessionTranscriptMutation, setSessionTranscriptMutation] =
    useState<SessionTranscriptMutation | null>(null);
  const [pendingMessageHistoryAction, setPendingMessageHistoryAction] =
    useState<PendingMessageHistoryAction | null>(null);
  const [pendingSourceReveal, setPendingSourceReveal] = useState<{
    sessionId: string;
    entryId: string;
    nativeSessionKey?: string;
    nativeSessionId?: string;
  } | null>(null);
  const [sessionSearchQuery, setSessionSearchQuery] = useState('');
  const [sessionSearchIgnoreCase, setSessionSearchIgnoreCase] = useState(true);
  const [sessionSearchMatchCount, setSessionSearchMatchCount] = useState(0);
  const [sessionSearchActiveIndex, setSessionSearchActiveIndex] = useState(-1);
  const [sessionSearchNavigation, setSessionSearchNavigation] = useState<{
    token: number;
    direction: 1 | -1;
  }>({ token: 0, direction: 1 });
  const sessionSearchInputRef = useRef<HTMLInputElement>(null);
  const sessionSearchPanelRef = useRef<HTMLDivElement>(null);
  const browserPanelRefs = useRef(new Map<string, BrowserPanelHandle>());
  const maximumBrowserTabs = useBrowserTabLimit();
  const continueBrowserTaskRef = useRef<
    | ((
        sessionId: string,
        prompt: string,
      ) => Promise<import('@shared/browser/browserIntervention').BrowserContinueResult>)
    | null
  >(null);
  continueBrowserTaskRef.current = null;
  const [browserAgentPanelStates, setBrowserAgentPanelStates] = useState(
    () => new Map<string, Map<string, BrowserAgentInteractionState>>(),
  );
  const pendingBrowserAgentPanelStatesRef = useRef(
    new Map<string, PendingBrowserAgentPanelState>(),
  );
  const pendingBrowserTabsRef = useRef(
    new Map<
      string,
      Array<{
        url?: string;
        sourceFilePath?: string;
        sourcePreviewUrl?: string;
        sourceRootPath?: string;
        sourcePreviewRootUrl?: string;
      }>
    >(),
  );
  const availableAgentBrowserSessionIdsRef = useRef<string[]>([]);
  availableAgentBrowserSessionIdsRef.current = sessions.map(session => session.id);
  const promotePendingBrowserTabs = useCallback((fromSessionKey: string, toSessionKey: string) => {
    promotePendingBrowserPanelItems(
      pendingBrowserTabsRef.current,
      fromSessionKey,
      toSessionKey,
      getBrowserTabLimit(),
    );
  }, []);
  const terminalSequenceRef = useRef(0);
  const sideChatSequenceRef = useRef(0);
  const sideChatTabsRef = useRef(sideChatTabs);
  sideChatTabsRef.current = sideChatTabs;
  const filePreviewDrawerRefs = useRef(new Map<string, FilePreviewDrawerHandle>());
  const filePreviewsRef = useRef(filePreviews);
  filePreviewsRef.current = filePreviews;
  const unsupportedFilePreviewsRef = useRef(unsupportedFilePreviews);
  unsupportedFilePreviewsRef.current = unsupportedFilePreviews;
  const filePreviewRequestIdRef = useRef(0);
  const sessionTranscriptMutationRef = useRef<SessionTranscriptMutation | null>(null);
  // Track if we're starting a session to prevent duplicate submissions
  const isStartingRef = useRef(false);
  // Track pending start request so stop can cancel delayed startup.
  const pendingStartRef = useRef<{
    requestId: number;
    worktree?: boolean;
    cancelled: boolean;
    cancellationAction: 'stop' | 'delete' | null;
    settled: Promise<boolean>;
    temporarySessionId?: string;
    canonicalSessionId?: string;
    clientTurnId?: string;
  } | null>(null);
  const [initialDispatchPendingSessionId, setInitialDispatchPendingSessionId] =
    useState<string | null>(null);
  const {
    dialog: worktreeInitialCommitDialog,
    requestConfirmation: requestWorktreeInitialCommit,
    finish: finishWorktreeInitialCommit,
  } = useWorktreeInitialCommit();
  const [worktreePreparing, setWorktreePreparing] = useState(false);
  useEffect(() => () => {
    const pending = pendingStartRef.current;
    if (!pending?.worktree || pending.canonicalSessionId || pending.cancelled) return;
    pending.cancelled = true;
    if (pending.clientTurnId) void coworkService.cancelSessionStart(pending.clientTurnId);
  }, []);
  const startRequestIdRef = useRef(0);
  // Ref for CoworkPromptInput
  const promptInputRef = useRef<CoworkPromptInputRef>(null);
  // Ref for JustDoChatWrapper (to call sendMessage)
  const chatWrapperRef = useRef<JustDoChatWrapperRef>(null);
  const [mcpAppMenu, setMcpAppMenu] = useState<McpAppComposerMenu | null>(null);
  const [historyReadiness, setHistoryReadiness] = useState<{
    sessionKey: string;
    ready: boolean;
  } | null>(null);
  const handleHistoryReadyChange = useCallback((sessionKey: string, ready: boolean) => {
    setHistoryReadiness({ sessionKey, ready });
  }, []);
  const pendingMessageSubmissionsRef = useRef(new Map<string, SessionSubmission>());
  const pendingFollowupSubmissionsRef = useRef(new Map<string, SessionSubmission>());
  const hasPendingMessageSubmission = (sessionId: string) =>
    pendingMessageSubmissionsRef.current.has(sessionId) || pendingFollowupSubmissionsRef.current.has(sessionId);
  // Buffer for pending user message when JustDoChatWrapper isn't mounted yet
  const pendingPromptRef = useRef<string | null>(null);
  const pendingSendMotionRef = useRef<SendMotionOrigin | undefined>(undefined);
  const pendingAttachmentsRef = useRef<CoworkAttachmentPayload[]>([]);
  const pendingGatewayPromptRef = useRef<string | undefined>(undefined);
  const pendingInitialGoalRef = useRef<{ sessionId: string; objective: string } | null>(null);

  const handleGoalPresenceChange = useCallback(
    (sessionId: string | undefined, hasGoal: boolean, ready: boolean, objective?: string) => {
      setGoalPresence(current =>
        current.sessionId === sessionId &&
        current.hasGoal === hasGoal &&
        current.ready === ready &&
        current.objective === objective
          ? current
          : { sessionId, hasGoal, ready, objective },
      );
    },
    [],
  );

  const retainedPlanInteraction = retainedPlanForSession(planPreviewState, currentSessionId);
  const visiblePlanInteraction = planInteraction ?? retainedPlanInteraction;
  const planPreviewReadOnly =
    visiblePlanInteraction !== null &&
    (planInteraction === null ||
      retainedPlanInteraction?.requestId === visiblePlanInteraction.requestId);
  const recordingReviewTabs = useRecordingReviewTabs(
    displaySessionKey,
    id => {
      setIsWorkspaceFilesOpen(false);
      setPreferredDisplayTabId(id);
    },
    () => setIsDisplayPanelOpen(true),
  );
  const mcpAppTabs = useMcpAppTabs(
    displaySessionKey,
    id => {
      setIsWorkspaceFilesOpen(false);
      setPreferredDisplayTabId(id);
    },
    () => setIsDisplayPanelOpen(true),
  );
  const mcpAppReferences = useMcpAppReferenceTabs(
    displaySessionKey,
    id => {
      setIsWorkspaceFilesOpen(false);
      setPreferredDisplayTabId(id);
    },
    () => setIsDisplayPanelOpen(true),
    mcpAppMenu?.sessionId === currentSessionId ? mcpAppMenu.fileCatalog : undefined,
    isInitialized ? sessions.map(session => session.id) : undefined,
  );
  const widgetReferences = useWidgetReferenceTabs(
    displaySessionKey,
    id => {
      setIsWorkspaceFilesOpen(false);
      setPreferredDisplayTabId(id);
    },
    () => setIsDisplayPanelOpen(true),
    isInitialized ? sessions.map(session => session.id) : undefined,
  );
  const webpageReferences = useWebpageEmbedTabs(
    displaySessionKey,
    id => {
      setIsWorkspaceFilesOpen(false);
      setPreferredDisplayTabId(id);
    },
    () => setIsDisplayPanelOpen(true),
    isInitialized ? sessions.map(session => session.id) : undefined,
  );
  const appFileOpenerRef = useRef<OpenMcpAppFile>(async () => false);
  const homeFileOpenerRef = useRef<OpenMcpAppFile>(async () => false);
  appFileOpenerRef.current = async input => {
    const request = {
      ...input,
      focusExisting: (handlerId: string) => mcpAppTabs.focusFile(input.filePath, handlerId),
    };
    if (!request.isCurrent()) return false;
    if (!currentSessionId) return homeFileOpenerRef.current(request);
    return mcpAppMenu?.sessionId === currentSessionId
      ? ((await mcpAppMenu.openFile?.(request)) ?? false)
      : false;
  };
  const openAppFile = useCallback<OpenMcpAppFile>(request => appFileOpenerRef.current(request), []);
  const openAppWorkspace = useCallback(
    (id: string) => {
      setPreferredDisplayTabId(id);
      setIsDisplayPanelOpen(true);
      setIsWorkspaceFilesOpen(false);
    },
    [setPreferredDisplayTabId, setIsDisplayPanelOpen, setIsWorkspaceFilesOpen],
  );
  const appWorkspace = useAppWorkspace(currentSessionId, openAppWorkspace);
  const unorderedDisplayTabIds = useMemo(
    () => [
      ...(isBrowserPanelOpen ? browserTabs.map(tab => browserDisplayTabId(tab.targetId)) : []),
      ...terminalTabs.map(tab => tab.id),
      ...(isWorkspaceFilesTabOpen ? [WORKSPACE_FILES_DISPLAY_TAB_ID] : []),
      ...filePreviews.map(preview => fileDisplayTabId(preview.filePath)),
      ...unsupportedFilePreviews.map(fileDisplayTabId),
      ...(visiblePlanInteraction ? [PLAN_DISPLAY_TAB_ID] : []),
      ...(selectedSubagent ? [SUBAGENT_DISPLAY_TAB_ID] : []),
      ...(isSubagentsTabOpen ? [SUBAGENTS_DISPLAY_TAB_ID] : []),
      ...summaryResourceTabs.map(kind => SUMMARY_RESOURCE_DISPLAY_TAB_IDS[kind]),
      ...appWorkspace.views.map(view => view.tabId),
      ...(isReviewOpen ? [REVIEW_TAB_ID] : []),
      ...sideChatTabs.map(tab => tab.id),
      ...recordingReviewTabs.tabs.map(tab => tab.id),
      ...mcpAppTabs.tabs.map(tab => tab.id),
      ...mcpAppReferences.tabs.map(tab => tab.id),
      ...widgetReferences.tabs.map(tab => tab.id),
      ...webpageReferences.tabs.map(tab => tab.id),
    ],
    [
      appWorkspace.views,
      browserTabs,
      filePreviews,
      isBrowserPanelOpen,
      isWorkspaceFilesTabOpen,
      selectedSubagent,
      isSubagentsTabOpen,
      summaryResourceTabs,
      isReviewOpen,
      sideChatTabs,
      terminalTabs,
      unsupportedFilePreviews,
      visiblePlanInteraction,
      recordingReviewTabs.tabs,
      mcpAppTabs.tabs,
      mcpAppReferences.tabs,
      widgetReferences.tabs,
      webpageReferences.tabs,
    ],
  );
  const { orderedIds: availableDisplayTabIds, replaceTab } = useDisplayTabOrder(
    displayStates[displaySessionKey]?.runtimeId ?? displaySessionKey,
    unorderedDisplayTabIds,
  );
  const sortDisplayTabs = (tabs: CoworkDisplayTab[]) => {
    const positions = new Map(availableDisplayTabIds.map((id, index) => [id, index]));
    return [...tabs].sort(
      (a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity),
    );
  };
  const openReview = useCallback(
    (filePath = '') => {
      if (!currentSessionId) return;
      setIsReviewOpen(true);
      setReviewFocusPath(filePath);
      setReviewFocusVersion(value => value + 1);
      setIsDisplayPanelOpen(true);
      setIsWorkspaceFilesOpen(false);
      setPreferredDisplayTabId(REVIEW_TAB_ID);
    },
    [
      currentSessionId,
      setIsReviewOpen,
      setReviewFocusPath,
      setReviewFocusVersion,
      setIsDisplayPanelOpen,
      setIsWorkspaceFilesOpen,
      setPreferredDisplayTabId,
    ],
  );
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; path: string }>).detail;
      if (detail?.sessionId === currentSessionId) openReview(detail.path);
    };
    window.addEventListener(REVIEW_OPEN_EVENT, listener);
    return () => window.removeEventListener(REVIEW_OPEN_EVENT, listener);
  }, [currentSessionId, openReview]);
  const activeDisplayTabId = useDisplayTabSelection(
    displayStates[displaySessionKey]?.runtimeId ?? displaySessionKey,
    availableDisplayTabIds,
    preferredDisplayTabId,
    setPreferredDisplayTabId,
  );
  const activeFilePreview = filePreviews.find(
    preview => fileDisplayTabId(preview.filePath) === activeDisplayTabId,
  );
  const activeUnsupportedFilePath = unsupportedFilePreviews.find(
    filePath => fileDisplayTabId(filePath) === activeDisplayTabId,
  );
  const activeSideChatTab = sideChatTabs.find(tab => tab.id === activeDisplayTabId);
  const pendingPlanRequestId = planInteraction?.requestId ?? null;
  const pendingPlanSessionId = planInteraction?.sessionId ?? null;
  const pendingPlanSessionIdRef = useRef(pendingPlanSessionId);
  pendingPlanSessionIdRef.current = pendingPlanSessionId;

  useEffect(
    () => () => {
      for (const tab of sideChatTabsRef.current) {
        dispatch(setDraftPrompt({ sessionId: tab.id, draft: '' }));
        dispatch(removeDraftMessageQuotes({ draftKey: tab.id }));
      }
    },
    [dispatch],
  );

  const selectAdjacentDisplayTabAfterClose = useCallback(
    (closingId: string) => {
      const adjacentId = getAdjacentDisplayTabId(availableDisplayTabIds, closingId);
      setPreferredDisplayTabId(current => (current === closingId ? adjacentId : current));
    },
    [availableDisplayTabIds, setPreferredDisplayTabId],
  );

  useEffect(() => {
    if (!pendingPlanRequestId || !pendingPlanSessionId) return;
    dispatchPlanPreview({ type: 'pending-shown', sessionId: pendingPlanSessionId });
    setIsWorkspaceFilesOpen(false);
    setPreferredDisplayTabId(PLAN_DISPLAY_TAB_ID);
    setIsDisplayPanelOpen(true);
  }, [
    pendingPlanRequestId,
    pendingPlanSessionId,
    setIsDisplayPanelOpen,
    setIsWorkspaceFilesOpen,
    setPreferredDisplayTabId,
  ]);

  const handlePlanRespond = useCallback(
    async (result: CoworkInteractionResult): Promise<boolean> => {
      if (!planInteraction || !onPlanRespond) return false;
      const sessionId = planInteraction.sessionId;
      const retainForImplementation = result.behavior === 'plan' && result.decision === 'implement';
      if (retainForImplementation) {
        chatWrapperRef.current?.preparePlanImplementationReset({
          requestId: planInteraction.requestId,
          toolName: planInteraction.toolName,
          toolInput: planInteraction.toolInput,
        });
        dispatchPlanPreview({ type: 'implementation-started', interaction: planInteraction });
      }

      const success = await onPlanRespond(result);
      if (!success && retainForImplementation) {
        chatWrapperRef.current?.cancelPlanImplementationReset(planInteraction.requestId);
        dispatchPlanPreview({ type: 'pending-shown', sessionId });
      }
      if (success && !retainForImplementation) {
        dispatchPlanPreview({ type: 'resolved-without-implementation', sessionId });
      }
      return success;
    },
    [onPlanRespond, planInteraction],
  );
  const handleAddBrowserAnnotation = useCallback(
    (annotation: BrowserAnnotationDraft): boolean => {
      if (currentSessionId?.startsWith('temp-')) return false;
      const draftKey = currentSessionId ?? '__home__';
      const state = store.getState();
      const existing = selectDraftBrowserAnnotations(state, draftKey);
      const nextContextLength = serializeBrowserAnnotationContext([...existing, annotation]).length;
      const imageBytes = existing.reduce(
        (total, item) => total + browserAnnotationDataBytes(item.dataUrl),
        0,
      );
      if (
        existing.length >= BROWSER_ANNOTATION_MAX_COUNT ||
        nextContextLength > BROWSER_ANNOTATION_CONTEXT_MAX_LENGTH ||
        imageBytes + browserAnnotationDataBytes(annotation.dataUrl) >
          BROWSER_ANNOTATION_MAX_IMAGE_BYTES
      ) {
        return false;
      }
      dispatch(addDraftBrowserAnnotation({ draftKey, annotation }));
      requestAnimationFrame(() => promptInputRef.current?.focus());
      return true;
    },
    [currentSessionId, dispatch],
  );
  useEffect(() => {
    if (currentSessionId) return;
    const next = pickHomeGreeting(getGreetingPeriod(new Date().getHours()), lastHomeGreeting);
    lastHomeGreeting = next;
    setGreetingKey(next);
  }, [currentSessionId, greetingPeriod]);
  const currentSessionIdRef = useRef(currentSessionId);
  currentSessionIdRef.current = currentSessionId;
  const isStreaming = useSelector(selectIsStreaming);
  const sessionRuntimeActivity = useSelector(selectSessionRuntimeActivity);
  const sessionRunTimings = useSelector(selectSessionRunTimings);
  useEffect(() => {
    if (!pendingSourceReveal || pendingSourceReveal.sessionId !== currentSessionId) return;
    let cancelled = false;
    const frame = requestAnimationFrame(() => {
      void chatWrapperRef.current
        ?.revealMessage(pendingSourceReveal.entryId, {
          sessionKey: pendingSourceReveal.nativeSessionKey,
          sessionId: pendingSourceReveal.nativeSessionId,
          isCurrent: () =>
            !cancelled && currentSessionIdRef.current === pendingSourceReveal.sessionId,
        })
        .then(revealed => {
          if (!cancelled && !revealed && pendingSourceReveal.nativeSessionId) {
            window.dispatchEvent(
              new CustomEvent('app:showToast', {
                detail: i18nService.t('searchMessageUnavailable'),
              }),
            );
          }
        })
        .catch(() => {
          if (!cancelled && pendingSourceReveal.nativeSessionId) {
            window.dispatchEvent(
              new CustomEvent('app:showToast', {
                detail: i18nService.t('searchMessageUnavailable'),
              }),
            );
          }
        })
        .finally(() => {
          if (!cancelled)
            setPendingSourceReveal(previous =>
              previous === pendingSourceReveal ? null : previous,
            );
        });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [currentSessionId, pendingSourceReveal]);
  const reconcileUnknownSubmissions = useCallback((runTimings: typeof sessionRunTimings) => {
    for (const [sessionId, operation] of pendingMessageSubmissionsRef.current) {
      if (!operation.unknownMarked) continue;
      const timings = runTimings[sessionId];
      const timing = timings?.find(run => run.id === operation.receiptId);
      if (!timing) continue;
      const latest = timings?.[timings.length - 1];
      if (timing.state === 'running' && !hasAcceptedSubmissionSuccessor(operation, timing, latest)) continue;
      const input = readRetainedDirectSubmission(operation, timing);
      if (input && !chatWrapperRef.current?.rememberDirectInput(input)) continue;
      if (timing.state === 'running') {
        pendingMessageSubmissionsRef.current.delete(sessionId);
      } else {
        if (operation.sessionKey && operation.runId) {
          chatWrapperRef.current?.settleConfirmedRun(
            operation.sessionKey,
            operation.runId,
            timing.state,
          );
        }
        operation.unknown = false;
        if (!operation.stopping) pendingMessageSubmissionsRef.current.delete(sessionId);
      }
    }
  }, []);
  useEffect(() => {
    reconcileUnknownSubmissions(sessionRunTimings);
  }, [historyReadiness, reconcileUnknownSubmissions, sessionRunTimings]);
  const isOpenClawEngine = useSelector(selectIsOpenClawEngine);
  const engineReadiness = useEngineReadiness();
  const isEngineReady = !isOpenClawEngine || engineReadiness.ready;
  const engineUnavailableMessage = isEngineReady
    ? undefined
    : i18nService.t(engineReadiness.pending ? 'enginePreparingSend' : 'engineUnavailableSend');
  const agentState = useSelector((state: RootState) => state.agent);
  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  const globalSelectedModel = useSelector((state: RootState) => state.model.selectedModel);

  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const currentAgentId = config.allowMainAgentSwitch
    ? agentState.currentAgentId
    : MAIN_USER_AGENT_ID;
  const homeApps = useHomeFileApps({
    currentSessionId,
    currentSessionCwd: currentSession?.cwd,
    sessionIds: sessions.map(session => session.id),
    sessionInteractive:
      sessionTranscriptMutation === null &&
      !currentSession?.external?.readOnly &&
      !currentSession?.branchCreationPending,
    enabled: !currentSessionId,
    launcherVisible: !currentSessionId && isWorkspaceVisible && !activeDisplayTabId && !isWorkspaceFilesOpen,
    cwd: config.workingDirectory.trim(),
    agentId: currentAgentId,
    permissionMode: config.permissionMode,
    addDraft: async text => {
      const active = store.getState().cowork.currentSession;
      if (
        (active?.id !== currentSessionIdRef.current && Boolean(currentSessionIdRef.current)) ||
        active?.external?.readOnly ||
        active?.branchCreationPending ||
        sessionTranscriptMutationRef.current !== null ||
        active?.id.startsWith('temp-') ||
        !text.trim() ||
        text.length > 4000 ||
        /^\s*[!/]/.test(text)
      )
        return false;
      if (promptInputRef.current) promptInputRef.current.appendValue(text);
      else {
        const draftKey = active?.id ?? HOME_DISPLAY_SESSION_KEY;
        const previous = store.getState().cowork.draftPrompts[draftKey] ?? '';
        dispatch(
          setDraftPrompt({
            sessionId: draftKey,
            draft: previous ? `${previous}\n\n${text}` : text,
          }),
        );
      }
      return true;
    },
  });
  homeFileOpenerRef.current = homeApps.openFile;
  const currentSessionMainRunning = useSelector(selectCurrentSessionMainRuntimeRunning);
  const automaticErrorRetryActive = useAutomaticErrorRetryActivity(
    currentSession?.id, currentSession ? sessionRunTimings[currentSession.id] : undefined,
  );
  const currentSessionRuntimeRunning = automaticErrorRetryActive || (currentSession
    ? currentSession.id.startsWith('temp-')
      ? currentSession.status === 'running'
      : sessionRuntimeActivity[currentSession.id] === true
    : isStreaming);
  const currentSessionRuntimeRunningRef = useRef(currentSessionRuntimeRunning);
  currentSessionRuntimeRunningRef.current = currentSessionRuntimeRunning;
  const canonicalGatewaySessionKey = currentSession
    ? currentSession.nativeSessionKey ||
      currentSession.external?.sessionKey ||
      `agent:${currentSession.agentId?.trim() || 'main'}:justdo:${currentSession.id}`
    : null;
  const [reportedGatewaySessionKey, setReportedGatewaySessionKey] = useState<{
    sessionId: string;
    sessionKey: string;
  } | null>(null);
  const currentGatewaySessionKey =
    reportedGatewaySessionKey?.sessionId === currentSessionId
      ? reportedGatewaySessionKey.sessionKey
      : canonicalGatewaySessionKey;
  const currentGatewaySessionKeyRef = useRef(currentGatewaySessionKey);
  currentGatewaySessionKeyRef.current = currentGatewaySessionKey;
  const { progress: goalRunProgress, nativeForegroundRunId, onActivityChange } =
    useSessionRunProgress(currentGatewaySessionKey);
  const summaryNavigationScope = useRef({ sessionKey: currentGatewaySessionKey, generation: 0 });
  if (summaryNavigationScope.current.sessionKey !== currentGatewaySessionKey) {
    summaryNavigationScope.current = {
      sessionKey: currentGatewaySessionKey,
      generation: summaryNavigationScope.current.generation + 1,
    };
  }
  const summaryResourceRequest = useRef(0);
  const [summaryMediaPreview, setSummaryMediaPreview] = useState<{
    source: SummaryMediaPreviewSource;
    scope: typeof summaryNavigationScope.current;
  } | null>(null);
  const currentSummaryResources =
    summaryResources?.sessionKey === currentGatewaySessionKey ? summaryResources : null;
  const summaryObjective =
    goalPresence.sessionId === currentSessionId ? goalPresence.objective : undefined;
  const progressCard =
    progressCardState?.sessionKey === currentGatewaySessionKey ? progressCardState.card : null;
  const summaryVisibility = useSessionSummaryVisibility(
    currentSessionId,
    !!summaryObjective ||
      !!progressCard ||
      subtasks.length > 0 ||
      appWorkspace.hasSummary ||
      appWorkspace.views.length > 0 ||
      !!currentSummaryResources?.outputs.length ||
      !!currentSummaryResources?.sources.length,
  );
  const handleGoalResumeAccepted = useCallback((sessionId: string, runId: string) => {
    if (currentSessionIdRef.current !== sessionId) return;
    const sessionKey = currentGatewaySessionKeyRef.current;
    if (sessionKey) chatWrapperRef.current?.beginGoalResume(sessionKey, runId);
  }, []);
  const currentSessionRunTimings = currentSession
    ? (sessionRunTimings[currentSession.id] ?? [])
    : [];
  const progressCardRunState = progressCard
    ? resolveProgressCardRunState(
        progressCard,
        currentSessionRuntimeRunning,
        currentSessionRunTimings,
      )
    : 'idle';
  const pendingInitialGoal = pendingInitialGoalRef.current;
  const initialGoalObjective =
    currentSessionRuntimeRunning &&
    pendingInitialGoal !== null &&
    pendingInitialGoal.sessionId === currentSession?.id
      ? pendingInitialGoal.objective
      : null;
  const backgroundSessionIdsKey = resolveBackgroundRuntimeSessionIds(
    sessions,
    currentSessionId,
    sessionRuntimeActivity,
  ).join('\n');
  const backgroundDiscoverySessionIdsKey = resolveBackgroundRuntimeDiscoverySessionIds(
    sessions,
    currentSessionId,
  ).join('\n');
  const currentSessionAgent = currentSession
    ? (agentState.agents.find(agent => agent.id === currentSession.agentId) ?? null)
    : null;
  const queuedInputBlockedRef = useRef(false);
  queuedInputBlockedRef.current = isQuestionInputBlocked || currentSessionAgent?.enabled === false;
  const { selectedModel: sessionSelectedModel } = resolveAgentModelSelection({
    agentId: currentSession?.agentId ?? 'main',
    agentModel: currentSessionAgent?.model || '',
    sessionModel: currentSession?.modelRef,
    availableModels,
    fallbackModel: globalSelectedModel,
  });
  const assistantName =
    sessionSelectedModel?.name?.trim() ||
    sessionSelectedModel?.id?.trim() ||
    currentSessionAgent?.name?.trim() ||
    'Assistant';

  const buildApiConfigNotice = (
    error?: string,
  ): { noticeI18nKey: string; noticeExtra?: string } => {
    const key = 'coworkModelSettingsRequired';
    if (!error) {
      return { noticeI18nKey: key };
    }
    const normalizedError = error.trim();
    if (
      normalizedError.startsWith('No enabled provider found for model:') ||
      normalizedError === 'No available model configured in enabled providers.'
    ) {
      return { noticeI18nKey: key };
    }
    return { noticeI18nKey: key, noticeExtra: error };
  };

  const ensureOpenClawReadyForSubmit = (): boolean => {
    if (!isOpenClawEngine || getEngineReadinessSnapshot().ready) {
      return true;
    }
    window.dispatchEvent(
      new CustomEvent('app:showToast', { detail: i18nService.t('coworkErrorEngineNotReady') }),
    );
    return false;
  };

  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        await coworkService.init();
        if (!active) return;
        setStartupActivity(RendererStartupActivity.EngineStatus);
        await coworkService.getOpenClawEngineStatus();
        if (!active) return;
        setIsInitialized(true);
      } catch (error) {
        console.error('[CoworkView] Workspace initialization failed:', error);
        if (active) setStartupError(i18nService.t('initializationError'));
      }
    };
    init();

    return () => {
      active = false;
    };
  }, [dispatch]);

  const handleStartSession = async (
    prompt: string,
    attachments?: CoworkAttachmentPayload[],
    gatewayPrompt?: string,
    worktree?: boolean,
    pluginSubmission?: AppSubmission,
    submission?: ComposerSubmissionMetadata,
  ): Promise<boolean | void> => {
    const homeState = store.getState();
    const runtimeId = homeState.agent.agents.find(agent => agent.id === currentAgentId)
      ?.executionSelection?.runtimeId ?? AgentExecutionRuntimeId.OpenClaw;
    const modelSelection = captureHomeComposerModelSelection(
      homeState, currentAgentId, submission?.externalModelRef,
    );
    if (!ensureOpenClawReadyForSubmit()) return false;
    // Prevent duplicate submissions
    if (isStartingRef.current) return false;
    isStartingRef.current = true;
    const requestId = ++startRequestIdRef.current;
    let resolveStartSettled!: (stopped: boolean) => void;
    const settled = new Promise<boolean>(resolve => {
      resolveStartSettled = resolve;
    });
    let cancelledStartStopped = false;
    const pendingStart: NonNullable<typeof pendingStartRef.current> = {
      requestId,
      worktree,
      cancelled: false,
      cancellationAction: null,
      settled,
    };
    pendingStartRef.current = pendingStart;
    const isPendingStartCancelled = () => {
      const pending = pendingStartRef.current;
      return !pending || pending.requestId !== requestId || pending.cancelled;
    };
    const getPendingCancellationAction = () => {
      const pending = pendingStartRef.current;
      if (!pending || pending.requestId !== requestId || !pending.cancelled) {
        return null;
      }
      return pending.cancellationAction;
    };

    const workingDirectory = config.workingDirectory;
    const isHomeStartCurrent = () => {
      const state = store.getState();
      const homeAgentId = state.cowork.config.allowMainAgentSwitch
        ? state.agent.currentAgentId
        : MAIN_USER_AGENT_ID;
      return !state.cowork.currentSession &&
        state.cowork.config.workingDirectory === workingDirectory &&
        state.cowork.config.permissionMode === config.permissionMode &&
        homeAgentId === currentAgentId;
    };
    const stopWatchingHome = worktree
      ? store.subscribe(() => {
          const pending = pendingStartRef.current;
          if (pending?.requestId !== requestId || pending.canonicalSessionId || pending.cancelled)
            return;
          if (isHomeStartCurrent()) return;
          pending.cancelled = true;
          finishWorktreeInitialCommit(false);
          if (pending.clientTurnId) void coworkService.cancelSessionStart(pending.clientTurnId);
        })
      : undefined;

    try {
      try {
        const apiConfig = runtimeId === AgentExecutionRuntimeId.OpenClaw
          ? await coworkService.checkApiConfig()
          : undefined;
        if (apiConfig && !apiConfig.hasConfig) {
          onRequestAppSettings?.({
            initialTab: 'model',
            ...buildApiConfigNotice(apiConfig.error),
          });
          isStartingRef.current = false;
          return false;
        }
      } catch (error) {
        console.error('Failed to check cowork API config:', error);
      }

      if (isPendingStartCancelled() || !isHomeStartCurrent()) return false;
      const homeAppContext = mcpAppTabs.readWorkspaceContext();
      if (homeAppContext?.isCurrent() && worktree) {
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: i18nService.t('mcpAppsWorkspaceStartUnavailable'),
          }),
        );
        return false;
      }

      // Ordinary starts show the optimistic conversation immediately. A Worktree
      // start waits on Home for the canonical checkout and renderer handoff.
      const startInPlanMode = store.getState().cowork.newSessionPlanMode;
      const tempSessionId = `temp-${Date.now()}`;
      const sourceAgentId = currentAgentId?.trim() || 'main';
      const temporarySessionKey = `agent:${sourceAgentId}:justdo:${tempSessionId}`;
      const appWorkspaceRequestId = homeAppContext
        ? homeApps.beginStart(tempSessionId, homeAppContext)
        : undefined;
      if (!worktree && pendingStartRef.current?.requestId === requestId)
        pendingStartRef.current.temporarySessionId = tempSessionId;
      const titleInput = getMessageTitleInput(prompt, attachments, gatewayPrompt);
      const fallbackTitle =
        titleInput.split('\n')[0].slice(0, 50) || i18nService.t('coworkAttachmentSession');
      const now = resolveComposerSubmissionStartedAt(submission);
      const newClientTurnId = () => `justdo-${now}-${crypto.randomUUID()}`;
      let clientTurnId = newClientTurnId();

      // Capture active skill IDs before clearing them
      const sessionSkillIds = [...activeSkillIds];

      const outboundPrompt = gatewayPrompt ?? prompt;
      const commandText = parseBrowserAnnotationPrompt(outboundPrompt)?.userText ?? outboundPrompt;
      const { command } = resolveSlashInput(commandText, { executionRuntimeId: runtimeId });
      const initialGoal = inferInitialGoalObjective(commandText, command?.name === 'goal');
      const deferInitialSubtaskReads =
        !worktree &&
        !startInPlanMode &&
        !appWorkspaceRequestId &&
        !pluginSubmission &&
        !command &&
        !readAppInput(outboundPrompt);
      const tempSession: CoworkSession = {
        id: tempSessionId,
        title: fallbackTitle,
        status: 'running',
        pinned: false,
        createdAt: now,
        updatedAt: now,
        cwd: config.workingDirectory || '',
        executionMode: config.executionMode || 'local',
        permissionMode: config.permissionMode,
        activeSkillIds: sessionSkillIds,
        agentId: currentAgentId,
      };

      const prepareHomePromotion = (targetSessionId: string) => {
        // Prepare the input for the new owner before its first synchronous render.
        pendingPromptRef.current = initialGoal ?? prompt;
        pendingSendMotionRef.current = submission?.sendMotionOrigin;
        pendingAttachmentsRef.current = attachments ?? [];
        pendingGatewayPromptRef.current = initialGoal ? undefined : gatewayPrompt;
        pendingInitialGoalRef.current = initialGoal
          ? { sessionId: targetSessionId, objective: initialGoal }
          : null;
        promoteDisplaySession(HOME_DISPLAY_SESSION_KEY, targetSessionId);
        if (appWorkspaceRequestId)
          mcpAppTabs.promote(HOME_DISPLAY_SESSION_KEY, targetSessionId, homeAppContext);
        promoteBrowserPanelTabs(HOME_DISPLAY_SESSION_KEY, targetSessionId);
        browserPanelRefs.current.forEach(panel =>
          panel.promoteRecordingSession(HOME_DISPLAY_SESSION_KEY, targetSessionId),
        );
        promotePendingBrowserTabs(HOME_DISPLAY_SESSION_KEY, targetSessionId);
      };

      if (!worktree) {
        // Local workspace state and Redux selection must reach the same commit.
        // An intermediate empty display state hides the native workspace surface.
        flushSync(() => {
          prepareHomePromotion(tempSessionId);
          dispatch(setCurrentSession(tempSession));
          dispatch(setPlanMode({ sessionId: tempSessionId, enabled: startInPlanMode }));
          dispatch(setStreaming(true));
        });
        dispatch(clearActiveSkills());
      }

      let unconfirmedInitialSessionId: string | undefined;
      const attemptStart = async (attemptId: string) => {
        if (pendingStartRef.current?.requestId === requestId) {
          pendingStartRef.current.clientTurnId = attemptId;
        }
        if (worktree) setWorktreePreparing(true);
        try {
          return await coworkService.startSession(
            {
              prompt,
              appWorkspaceRequestId,
              gatewayPrompt,
              title: fallbackTitle,
              cwd: workingDirectory || undefined,
              activeSkillIds: sessionSkillIds,
              agentId: currentAgentId,
              ...modelSelection,
              attachments,
              clientTurnId: attemptId,
              startedAt: now,
              planMode: startInPlanMode,
              worktree: worktree === true,
            },
            {
              ...(worktree ? { isCurrent: () => !isPendingStartCancelled() } : {}),
              onInitialDispatchPendingChange: deferInitialSubtaskReads
                ? (sessionId, pending) => {
                    if (pendingStartRef.current !== pendingStart) return;
                    setInitialDispatchPendingSessionId(current => {
                      if (pending) return sessionId;
                      return current === sessionId ? null : current;
                    });
                  }
                : undefined,
              dispatchInitialTurn: async (request, isTransportCancelled) => {
                if (
                  isPendingStartCancelled() ||
                  isTransportCancelled() ||
                  request.clientTurnId !== attemptId
                ) {
                  throw Object.assign(new Error(i18nService.t('coworkInitialDispatchCancelled')), {
                    requestSent: false,
                  });
                }
                const deadline = Date.now() + 10_000;
                while (Date.now() < deadline) {
                  if (isPendingStartCancelled() || isTransportCancelled())
                    throw Object.assign(
                      new Error(i18nService.t('coworkInitialDispatchCancelled')),
                      {
                        requestSent: false,
                      },
                    );
                  if (chatWrapperRef.current?.isInitialDispatchReady(request.sessionKey)) {
                    const originalDraftIsCurrent = submission?.isDraftCurrent;
                    const canonicalDraftIsCurrent = originalDraftIsCurrent && captureComposerDraftLifetime(request.sessionId);
                    return chatWrapperRef.current!.dispatchInitialTurn(
                      request.params,
                      () => isPendingStartCancelled() || isTransportCancelled(),
                      nativeSessionId => {
                        unconfirmedInitialSessionId = request.sessionId;
                        const wireMessage = typeof request.params.message === 'string'
                          ? request.params.message : outboundPrompt;
                        const wireCommandText = parseBrowserAnnotationPrompt(wireMessage)?.userText ?? wireMessage;
                        const { command: wireCommand } = resolveSlashInput(wireCommandText, {
                          interpretSlashCommands: request.params.suppressCommandInterpretation !== true,
                        });
                        if (wireCommand || request.params.intent !== undefined ||
                          readAppInput(outboundPrompt) ||
                          pendingMessageSubmissionsRef.current.has(request.sessionId)) return;
                        const operation = createSessionSubmission(originalDraftIsCurrent && canonicalDraftIsCurrent
                          ? () => originalDraftIsCurrent() && canonicalDraftIsCurrent()
                          : undefined);
                        operation.sessionKey = request.sessionKey;
                        operation.runId = attemptId;
                        operation.unknown = true;
                        operation.finish();
                        pendingMessageSubmissionsRef.current.set(request.sessionId, operation);
                        const reconcileSettled = (timing: SessionRunTiming) => {
                          operation.cancelled ||= pendingStart.cancelled || isTransportCancelled();
                          operation.unknownMarked = true;
                          reconcileUnknownSubmissions({ [request.sessionId]: [timing] });
                        };
                        void (async () => {
                          const [runs, session, fingerprint] = await Promise.all([
                            window.electron.cowork.listSessionRuns(request.sessionId),
                            window.electron.cowork.getSession(request.sessionId),
                            fingerprintChatInput(
                              wireMessage,
                              attachments ?? [],
                            ),
                          ]);
                          const timing = runs.timings?.find(run => run.clientTurnId === attemptId);
                          if (!timing || !session.session || pendingMessageSubmissionsRef.current.get(request.sessionId) !== operation) return;
                          operation.receiptId = timing.id;
                          operation.unknownInput = { fingerprint, nativeSessionId, workspaceRoot: session.session.cwd };
                          if (timing.state !== 'running') {
                            reconcileSettled(timing);
                            return;
                          }
                          await coworkService.markSessionRunUnknown({
                            sessionId: request.sessionId,
                            id: timing.id,
                            cancelled: operation.cancelled || pendingStart.cancelled || isTransportCancelled(),
                            requireRunning: true,
                          });
                          operation.unknownMarked = true;
                          reconcileUnknownSubmissions(selectSessionRunTimings(store.getState()));
                        })().catch(async () => {
                          // The running-only registration may lose a race to native settlement.
                          if (!operation.receiptId || !operation.unknownInput) return;
                          const result = await window.electron.cowork.listSessionRuns(request.sessionId)
                            .catch(() => null);
                          const timing = result?.timings?.find(run =>
                            run.id === operation.receiptId && run.state !== 'running',
                          );
                          if (timing && pendingMessageSubmissionsRef.current.get(request.sessionId) === operation) {
                            reconcileSettled(timing);
                          }
                        }).finally(() => {
                          if (!operation.unknownMarked && pendingMessageSubmissionsRef.current.get(request.sessionId) === operation) {
                            pendingMessageSubmissionsRef.current.delete(request.sessionId);
                          }
                        });
                      },
                      request.appWorkspaceAdopted
                        ? signal => mcpAppTabs.prepareContext(request.sessionId, signal)
                        : undefined,
                    );
                  }
                  await new Promise(resolve => setTimeout(resolve, 30));
                }
                throw Object.assign(new Error(i18nService.t('coworkInitialDispatchUnavailable')), {
                  requestSent: false,
                });
              },
              beforeSessionSelected: (session, appWorkspaceAdopted) => {
                if (pendingStartRef.current?.requestId === requestId)
                  pendingStartRef.current.canonicalSessionId = session.id;
                if (worktree) {
                  prepareHomePromotion(session.id);
                  dispatch(clearActiveSkills());
                  return;
                }
                promoteDisplaySession(tempSessionId, session.id);
                if (appWorkspaceAdopted) {
                  homeApps.promote(tempSessionId, session.id);
                  mcpAppTabs.promote(tempSessionId, session.id);
                } else if (appWorkspaceRequestId) {
                  homeApps.rollback(tempSessionId);
                  mcpAppTabs.promote(tempSessionId, HOME_DISPLAY_SESSION_KEY);
                }
                summaryVisibility.promote(tempSessionId, session.id);
                promoteBrowserPanelTabs(tempSessionId, session.id);
                browserPanelRefs.current.forEach(panel =>
                  panel.promoteRecordingSession(tempSessionId, session.id),
                );
                promotePendingBrowserTabs(tempSessionId, session.id);
                const targetAgentId = session.agentId?.trim() || sourceAgentId;
                chatWrapperRef.current?.registerSessionPromotion(
                  temporarySessionKey,
                  session.nativeSessionKey ||
                    session.external?.sessionKey ||
                    `agent:${targetAgentId}:justdo:${session.id}`,
                );
              },
            },
          );
        } finally {
          if (worktree) setWorktreePreparing(false);
        }
      };

      let startResult = await attemptStart(clientTurnId);
      if (worktree && startResult.worktreeInitialCommit) {
        if (isPendingStartCancelled()) {
          dismissWorktreeInitialCommit(startResult.worktreeInitialCommit.id);
          return false;
        }
        if (pendingStartRef.current?.requestId === requestId)
          pendingStartRef.current.clientTurnId = undefined;
        const committed = await requestWorktreeInitialCommit(startResult.worktreeInitialCommit);
        if (!committed && !isPendingStartCancelled()) promptInputRef.current?.focus();
        if (!committed || isPendingStartCancelled()) return false;
        clientTurnId = newClientTurnId();
        startResult = await attemptStart(clientTurnId);
        if (startResult.worktreeInitialCommit) {
          dismissWorktreeInitialCommit(startResult.worktreeInitialCommit.id);
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('worktreeStartPreparationFailed'),
            }),
          );
          return false;
        }
      }
      const {
        session: startedSession,
        error: startError,
        cancelled: startCancelled,
        acceptedRunId,
        nativeTitleTarget,
      } = startResult;

      if (!startedSession && (startError || startCancelled)) {
        const canonicalSessionId = pendingStart.canonicalSessionId;
        if (worktree && !canonicalSessionId) {
          cancelledStartStopped = true;
          return false;
        }
        const failedSessionId = canonicalSessionId ?? tempSessionId;
        if (!startCancelled && unconfirmedInitialSessionId === failedSessionId) return false;
        const selected = store.getState().cowork.currentSession;
        const failedSessionKey =
          selected?.id === failedSessionId
            ? selected.nativeSessionKey ||
              selected.external?.sessionKey ||
              `agent:${selected.agentId?.trim() || 'main'}:justdo:${failedSessionId}`
            : `agent:${currentAgentId?.trim() || 'main'}:justdo:${failedSessionId}`;
        dispatch(
          updateSessionStatus({
            sessionId: failedSessionId,
            status: startCancelled ? 'idle' : 'error',
          }),
        );
        if (failedSessionId !== tempSessionId) {
          chatWrapperRef.current?.clearSending(failedSessionKey);
        }
        chatWrapperRef.current?.clearSending(temporarySessionKey, undefined, {
          localPlaceholder: true,
        });
        const restoreHome =
          !canonicalSessionId && store.getState().cowork.currentSession?.id === tempSessionId;
        if (restoreHome || (appWorkspaceRequestId && !canonicalSessionId)) {
          flushSync(() => {
            if (appWorkspaceRequestId) {
              homeApps.rollback(tempSessionId);
              mcpAppTabs.promote(tempSessionId, HOME_DISPLAY_SESSION_KEY);
            }
            promoteDisplaySession(tempSessionId, HOME_DISPLAY_SESSION_KEY);
            if (!restoreHome) return;
            promoteBrowserPanelTabs(tempSessionId, HOME_DISPLAY_SESSION_KEY);
            browserPanelRefs.current.forEach(panel =>
              panel.promoteRecordingSession(tempSessionId, HOME_DISPLAY_SESSION_KEY),
            );
            promotePendingBrowserTabs(tempSessionId, HOME_DISPLAY_SESSION_KEY);
            pendingPromptRef.current = null;
            pendingSendMotionRef.current = undefined;
            pendingAttachmentsRef.current = [];
            pendingGatewayPromptRef.current = undefined;
            pendingInitialGoalRef.current = null;
            // The unsuccessful start leaves the Home composer draft intact.
            dispatch(clearCurrentSession());
          });
        }
        cancelledStartStopped = true;
        return false;
      }

      // Generate title in the background and update when ready
      if (startedSession && nativeTitleTarget && titleInput) {
        void coworkService
          .generateSessionTitle({
            userInput: titleInput,
            sessionId: startedSession.id,
            expectedTitle: fallbackTitle.trim(),
            nativeTarget: nativeTitleTarget,
          })
          .catch(error => {
            console.error('Failed to generate cowork session title:', error);
          });
      }

      // Stop immediately if user cancelled while startup request was in flight.
      if (isPendingStartCancelled() && startedSession) {
        cancelledStartStopped = await coworkService.stopSession(startedSession.id);
        if (cancelledStartStopped) {
          const sessionKey =
            startedSession.nativeSessionKey ||
            startedSession.external?.sessionKey ||
            `agent:${startedSession.agentId?.trim() || 'main'}:justdo:${startedSession.id}`;
          chatWrapperRef.current?.settleConfirmedRun(
            sessionKey,
            acceptedRunId ?? clientTurnId,
            'aborted',
          );
          chatWrapperRef.current?.clearSending(sessionKey, acceptedRunId ?? clientTurnId);
          chatWrapperRef.current?.clearSending(sessionKey, null);
        }
        if (getPendingCancellationAction() === 'delete') {
          await coworkService.deleteSession(startedSession.id);
        }
      }
      return Boolean(startedSession);
    } finally {
      stopWatchingHome?.();
      resolveStartSettled(cancelledStartStopped);
      if (pendingStartRef.current?.requestId === requestId) {
        pendingStartRef.current = null;
        setInitialDispatchPendingSessionId(null);
      }
      isStartingRef.current = false;
    }
  };

  const handleStopSession = async () => {
    if (
      pendingStartRef.current &&
      ((!currentSession && pendingStartRef.current.worktree) ||
        (currentSession &&
          (currentSession.id === pendingStartRef.current.temporarySessionId ||
            currentSession.id === pendingStartRef.current.canonicalSessionId)))
    ) {
      const pendingStart = pendingStartRef.current;
      pendingStart.cancelled = true;
      pendingStart.cancellationAction = 'stop';
      if (pendingStart.worktree && !pendingStart.canonicalSessionId)
        finishWorktreeInitialCommit(false);
      // Main knows the canonical session before chat.send acknowledges it. Send
      // cancellation by operation identity even if that acknowledgement is lost.
      if (!currentSession || !pendingMessageSubmissionsRef.current.get(currentSession.id)?.unknownMarked) {
        if (!pendingStart.clientTurnId) return pendingStart.settled;
        return coworkService.cancelSessionStart(pendingStart.clientTurnId);
      }
    }
    if (!currentSession) return false;
    const targetSessionKey = currentGatewaySessionKey;
    const targetSendingRunId = chatWrapperRef.current?.getSendingRunId() ?? null;
    const timings = sessionRunTimings[currentSession.id];
    const timing = timings?.[timings.length - 1];
    const targetRunId =
      targetSendingRunId ??
      (timing?.state === 'running' ? (timing.rootRunId ?? timing.clientTurnId) : null);
    const pendingSubmission = pendingMessageSubmissionsRef.current.get(currentSession.id);
    const pendingFollowup = pendingFollowupSubmissionsRef.current.get(currentSession.id);
    const targetSubmission = pendingSubmission?.unknown && targetSendingRunId &&
      pendingSubmission.runId !== targetSendingRunId ? undefined : pendingSubmission;
    const nativeTargetRunId = targetSendingRunId === nativeForegroundRunId
      ? targetSendingRunId ?? undefined : undefined;
    const stopOwner = pendingSubmission ?? pendingFollowup;
    const additionalFollowup = pendingSubmission ? pendingFollowup : undefined;
    if (additionalFollowup) additionalFollowup.cancelled = true;
    const stopping = stopSessionSubmission(stopOwner, async () => {
      const results = await Promise.allSettled([
        coworkService.stopSession(currentSession.id),
        targetSessionKey
          ? chatWrapperRef.current?.cancelManualCompaction(targetSessionKey)
          : undefined,
      ]);
      return (
        results[0].status === 'fulfilled' &&
        results[0].value === true &&
        results[1].status === 'fulfilled'
      );
    }, {
      pendingFollowup: additionalFollowup?.settled,
      nativeTargetRunId,
    });
    // The UI has a bounded wait, while admission cancellation can finish later.
    // Retain its fence and apply its eventual receipt even after that UI wait.
    void (stopOwner?.stopCompletion ?? stopping).then(stopped => {
      if (pendingFollowup && pendingFollowupSubmissionsRef.current.get(currentSession.id) === pendingFollowup) {
        pendingFollowupSubmissionsRef.current.delete(currentSession.id);
      }
      if (
        pendingSubmission &&
        !pendingSubmission.stopping &&
        !pendingSubmission.unknown &&
        pendingMessageSubmissionsRef.current.get(currentSession.id) === pendingSubmission
      ) {
        pendingMessageSubmissionsRef.current.delete(currentSession.id);
      }
      if (stopped && targetSessionKey) {
        // Admission can bind a canonical run while Stop is waiting. Apply the
        // receipt to that operation only, even after navigating to another chat.
        const stoppedRunId = targetSubmission?.runId ?? targetRunId;
        if (stoppedRunId) {
          chatWrapperRef.current?.settleConfirmedRun(targetSessionKey, stoppedRunId, 'aborted');
        }
        chatWrapperRef.current?.clearSending(targetSessionKey, targetSendingRunId);
      }
    });
    return stopping;
  };

  const handleSubtasksChange = useCallback(
    (nextSubtasks: Subtask[]) => {
      setSubtaskSnapshot({ sessionId: currentSessionId, tasks: nextSubtasks });
      setSelectedSubagent(current => {
        if (current?.parentSessionId && current.parentSessionId !== currentSessionId) return current;
        return reconcileOpenSubtask(current, nextSubtasks);
      });
    },
    [setSelectedSubagent, currentSessionId],
  );
  const handleSubtaskLoadErrorChange = useCallback(
    (reason: SubagentReadFailure | null) =>
      setSubtaskReadFailure(reason ? { sessionId: currentSessionId, reason } : null),
    [currentSessionId],
  );

  const closeBrowserPanel = useCallback(() => {
    setIsBrowserPanelOpen(false);
    setPreferredDisplayTabId(current =>
      current?.startsWith(BROWSER_DISPLAY_TAB_PREFIX) ? null : current,
    );
    requestAnimationFrame(() => displayPanelToggleRef.current?.focus());
  }, [setIsBrowserPanelOpen, setPreferredDisplayTabId]);

  const handleBrowserTargetChange = useCallback(
    (targetId: string | null) => {
      setBrowserPanelTargetId(targetId);
      if (targetId) {
        setIsWorkspaceFilesOpen(false);
        setPreferredDisplayTabId(browserDisplayTabId(targetId));
      }
    },
    [setBrowserPanelTargetId, setIsWorkspaceFilesOpen, setPreferredDisplayTabId],
  );

  const subtaskOpenRequestRef = useRef(0);
  const openSubtask = useCallback(
    (subtask: Subtask, parentSessionId = currentSessionId ?? undefined) => {
      subtaskOpenRequestRef.current += 1;
      setSelectedSubagent({ ...subtask, parentSessionId });
      setIsWorkspaceFilesOpen(false);
      setPreferredDisplayTabId(SUBAGENT_DISPLAY_TAB_ID);
      setIsDisplayPanelOpen(true);
    },
    [
      currentSessionId,
      setIsDisplayPanelOpen,
      setIsWorkspaceFilesOpen,
      setPreferredDisplayTabId,
      setSelectedSubagent,
    ],
  );

  useEffect(() => {
    let disposed = false;
    const handleOpenSpawnedAgent = (event: Event) => {
      const key = (event as CustomEvent<{ sessionKey?: unknown }>).detail?.sessionKey;
      if (typeof key !== 'string' || !key.trim() || !currentSessionId) return;
      const currentRequest = ++subtaskOpenRequestRef.current;
      const showFailure = (message: string) => {
        if (!disposed && currentRequest === subtaskOpenRequestRef.current) {
          window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
        }
      };
      void window.electron.cowork.findSubTaskChild(currentSessionId, key)
        .then(result => {
          if (disposed || currentRequest !== subtaskOpenRequestRef.current) return;
          if (!result.success) {
            showFailure(subagentReadMessage(result.reason));
          } else if (result.subagent) {
            openSubtask(result.subagent, currentSessionId);
          } else {
            showFailure(i18nService.t('subtaskCardMissing'));
          }
        })
        .catch(() => showFailure(subagentReadMessage()));
    };
    window.addEventListener(OPEN_SPAWNED_AGENT_EVENT, handleOpenSpawnedAgent);
    return () => {
      disposed = true;
      window.removeEventListener(OPEN_SPAWNED_AGENT_EVENT, handleOpenSpawnedAgent);
    };
  }, [currentSessionId, openSubtask]);

  const openDisplayPanel = useCallback(() => {
    setIsDisplayPanelOpen(true);
    if (isWorkspaceDetached) window.electron.workspaceWindow?.focus();
  }, [setIsDisplayPanelOpen, isWorkspaceDetached]);

  const closeDisplayPanel = useCallback(() => {
    filePreviewRequestIdRef.current += 1;
    setIsDisplayPanelOpen(false);
    setIsWorkspaceFilesOpen(false);
    requestAnimationFrame(() => displayPanelToggleRef.current?.focus());
  }, [setIsDisplayPanelOpen, setIsWorkspaceFilesOpen]);

  useSessionFocusRefresh(currentSession?.id, isOpenClawEngine && currentSessionRuntimeRunning);

  useCoworkRuntimePolling({
    currentSessionId,
    currentSessionRuntimeRunningRef,
    backgroundSessionIdsKey,
    backgroundDiscoverySessionIdsKey,
  });

  const requestFilePreviewTransition = useCallback(
    async (options?: FilePreviewNavigationOptions): Promise<boolean> => {
      if (options?.canCommit?.() === false) return false;
      for (const drawer of filePreviewDrawerRefs.current.values()) {
        if (!(await drawer.requestTransition())) return false;
        if (options?.canCommit?.() === false) return false;
      }
      if (options?.preserveTabs) return true;
      filePreviewRequestIdRef.current += 1;
      setFilePreviews([]);
      setUnsupportedFilePreviews([]);
      setPreferredDisplayTabId(current =>
        current?.startsWith(FILE_DISPLAY_TAB_PREFIX) ? null : current,
      );
      return true;
    },
    [setFilePreviews, setPreferredDisplayTabId, setUnsupportedFilePreviews],
  );

  const closeFilePreview = useCallback(
    async (filePath: string): Promise<boolean> => {
      const tabId = fileDisplayTabId(filePath);
      const canClose =
        (await filePreviewDrawerRefs.current.get(tabId)?.requestTransition()) ?? true;
      if (!canClose) return false;
      setFilePreviews(current => current.filter(preview => preview.filePath !== filePath));
      selectAdjacentDisplayTabAfterClose(tabId);
      return true;
    },
    [selectAdjacentDisplayTabAfterClose, setFilePreviews],
  );

  const closeUnsupportedFilePreview = useCallback(
    (filePath: string): void => {
      const tabId = fileDisplayTabId(filePath);
      setUnsupportedFilePreviews(current => current.filter(path => path !== filePath));
      selectAdjacentDisplayTabAfterClose(tabId);
    },
    [selectAdjacentDisplayTabAfterClose, setUnsupportedFilePreviews],
  );

  const prepareWorkspaceFileMutation = useCallback(
    async (affectedPaths: string[]): Promise<boolean> => {
      if (!affectedPaths.length) return true;
      const sourceSession = currentSessionIdRef.current;
      const isAffected = (filePath: string) =>
        affectedPaths.some(sourcePath => isFilePreviewWithinPath(filePath, sourcePath));
      const affected = filePreviewsRef.current.filter(preview => isAffected(preview.filePath));
      for (const preview of affected) {
        const drawer = filePreviewDrawerRefs.current.get(fileDisplayTabId(preview.filePath));
        if (drawer && !(await drawer.requestTransition())) return false;
        if (currentSessionIdRef.current !== sourceSession) return false;
      }
      // Edit grants and native viewers still point at the old path. Close only the
      // affected previews after their unsaved-change guards have been resolved.
      filePreviewRequestIdRef.current += 1;
      setFilePreviews(current => current.filter(preview => !isAffected(preview.filePath)));
      setUnsupportedFilePreviews(current => current.filter(filePath => !isAffected(filePath)));
      const affectedTabIds = new Set([
        ...affected.map(preview => fileDisplayTabId(preview.filePath)),
        ...unsupportedFilePreviewsRef.current.filter(isAffected).map(fileDisplayTabId),
      ]);
      setPreferredDisplayTabId(current =>
        current && affectedTabIds.has(current) ? null : current,
      );
      return true;
    },
    [setFilePreviews, setUnsupportedFilePreviews, setPreferredDisplayTabId],
  );

  useEffect(
    () => () => {
      filePreviewRequestIdRef.current += 1;
    },
    [],
  );

  const { openFilePreview } = useFilePreviewEvents({
    currentSessionIdRef,
    fileDisplayTabId,
    filePreviewRequestIdRef,
    filePreviewsRef,
    unsupportedFilePreviewsRef,
    setFilePreviews,
    setIsDisplayPanelOpen,
    setIsWorkspaceFilesOpen,
    setPreferredDisplayTabId,
    setUnsupportedFilePreviews,
    openAppFile,
    trackResourcePreview,
  });

  useEffect(() => {
    const handlePreviewPlan = (event: Event) => {
      if (!(event instanceof CustomEvent) || !isCoworkPlanPreview(event.detail)) return;
      const sessionId = currentSessionIdRef.current;
      if (!sessionId) return;
      const preview = event.detail;
      const interaction: CoworkInteractionRequest = {
        sessionId,
        requestId: `plan-preview:${preview.sourceId}`,
        toolName: OpenClawToolName.PRESENT_PLAN,
        interactionKind: CoworkInteractionKind.PLAN_APPROVAL,
        toolInput: {
          plan: preview.plan,
          ...(preview.title ? { title: preview.title } : {}),
        },
      };
      dispatchPlanPreview({ type: 'preview-opened', interaction });
      setIsWorkspaceFilesOpen(false);
      setPreferredDisplayTabId(PLAN_DISPLAY_TAB_ID);
      setIsDisplayPanelOpen(true);
    };
    window.addEventListener(COWORK_PLAN_PREVIEW_EVENT, handlePreviewPlan);
    return () => window.removeEventListener(COWORK_PLAN_PREVIEW_EVENT, handlePreviewPlan);
  }, [setIsDisplayPanelOpen, setIsWorkspaceFilesOpen, setPreferredDisplayTabId]);

  useEffect(() => {
    setIsSessionSearchOpen(false);
    setSessionSearchQuery('');
    setSessionSearchMatchCount(0);
    setSessionSearchActiveIndex(-1);
    setSessionSearchNavigation({ token: 0, direction: 1 });
    setAreProcessSummariesExpanded(false);
  }, [currentSession?.id]);

  useEffect(() => {
    if (!isSessionSearchOpen) return;
    requestAnimationFrame(() => {
      sessionSearchInputRef.current?.focus();
      sessionSearchInputRef.current?.select();
    });
  }, [isSessionSearchOpen]);

  useEffect(() => {
    if (!isSessionSearchOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (sessionSearchPanelRef.current?.contains(target)) return;
      setIsSessionSearchOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsSessionSearchOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isSessionSearchOpen]);

  const handleSessionSearchMatchCountChange = useCallback((total: number, index: number) => {
    setSessionSearchMatchCount(total);
    setSessionSearchActiveIndex(index);
  }, []);

  const navigateSessionSearch = useCallback((direction: 1 | -1) => {
    setSessionSearchNavigation(current => ({
      token: current.token + 1,
      direction,
    }));
  }, []);

  const sessionSearchMatchCountText = i18nService
    .t('coworkSearchMatchCount')
    .replace('{current}', String(sessionSearchActiveIndex >= 0 ? sessionSearchActiveIndex + 1 : 0))
    .split('{total}')
    .join(String(sessionSearchMatchCount));

  const currentSessionFolderPath = currentSession?.cwd?.trim() || '';
  useEffect(() => {
    if (currentSession && filesReveal && filesReveal.cwd !== currentSessionFolderPath) {
      setSessionField(displaySessionKey, 'filesReveal', null);
    }
  }, [currentSession, currentSessionFolderPath, displaySessionKey, filesReveal, setSessionField]);
  const currentSessionFolderName = currentSessionFolderPath
    ? getCompactFolderName(currentSessionFolderPath, 32)
    : '';
  const historyWorkspaceUnavailable = currentSession?.historyBinding?.workspaceUnavailable === true;
  const historyWorkspaceNoticeId = useId();
  const historyWorkspaceNotice = historyWorkspaceUnavailable
    ? i18nService.t('startupHistoryWorkspaceUnavailable')
    : '';
  const homeWorkspaceFolderPath = config.workingDirectory.trim();
  const workspaceFilesRootPath = currentSession
    ? currentSessionFolderPath
    : homeWorkspaceFolderPath;
  const terminalWorkingDirectory = currentSessionFolderPath || homeWorkspaceFolderPath;

  const { handleCreateBrowserTab, openLocalHtml } = useCoworkBrowserPanels({
    filePreviewRequestIdRef,
    pendingBrowserTabsRef,
    displaySessionKey,
    currentSessionId,
    browserTabs,
    isDisplayPanelOpen,
    hasDisplayTabs: availableDisplayTabIds.length > 0,
    setIsWorkspaceFilesOpen,
    setIsDisplayPanelOpen,
    setHasBrowserPanelOpened,
    setIsBrowserPanelOpen,
    setBrowserTabCreationSequence,
    browserTabCreationSequence,
    browserPanelRefs,
    displayStates,
    setBrowserAgentPanelStates,
    setSessionField,
    pendingBrowserAgentPanelStatesRef,
    sessions,
    availableAgentBrowserSessionIdsRef,
    handleBrowserTargetChange,
    openBrowserTab,
  });

  const openMessageFileLink = useMessageFileLinkNavigation({
    workspaceSessionId:
      currentSessionId ?? (workspaceFilesRootPath ? HOME_WORKSPACE_SESSION_ID : undefined),
    projectRoot: workspaceFilesRootPath,
    filePreviewRequestIdRef,
    openFilePreview,
    openLocalHtml,
  });
  const withMessageFileLinks = (content: React.ReactNode) => (
    <MessageFileLinkContext.Provider value={openMessageFileLink}>
      {content}
    </MessageFileLinkContext.Provider>
  );

  const handleOpenSummaryResourceList = (kind: SummaryResourceListKind) => {
    if (!currentSessionId) return;
    summaryVisibility.close();
    setSummaryResourceTabs(current => (current.includes(kind) ? current : [...current, kind]));
    setPreferredDisplayTabId(SUMMARY_RESOURCE_DISPLAY_TAB_IDS[kind]);
    setIsWorkspaceFilesOpen(false);
    openDisplayPanel();
  };

  const handleOpenSummaryResource = (resource: SummaryResource) => {
    if (!currentGatewaySessionKey) return;
    summaryVisibility.close();
    const sessionKey = currentGatewaySessionKey;
    const scope = summaryNavigationScope.current;
    const request = ++summaryResourceRequest.current;
    const isCurrent = () =>
      summaryNavigationScope.current === scope && summaryResourceRequest.current === request;
    const openFile = (filePath: string) => {
      window.dispatchEvent(
        new CustomEvent(
          /\.(?:html?|xhtml)$/iu.test(filePath)
            ? MessageBrowserEvent.OpenLocalHtml
            : 'cowork:preview-file',
          {
            detail: {
              filePath,
              workingDirectory: currentSessionFolderPath,
              displayTarget: BrowserLinkTarget.Embedded,
              currentSessionOnly: true,
              origin: FilePreviewOrigin.Summary,
              isCurrent,
            },
          },
        ),
      );
      if (isWorkspaceDetached) window.electron.workspaceWindow?.focus();
    };
    void openSummaryResource(resource, {
      sessionKey,
      isCurrent,
      resolveArtifact: (target, title) =>
        chatWrapperRef.current?.resolveSummaryArtifact(target, title, sessionKey) ?? null,
      readAttachment: target =>
        chatWrapperRef.current?.readSummaryAttachment(target, sessionKey) ?? null,
      openFile,
      openImage: (src, alt) => {
        window.dispatchEvent(new CustomEvent(IMAGE_PREVIEW_EVENT, { detail: { src, alt } }));
        if (isWorkspaceDetached) window.electron.workspaceWindow?.focus();
      },
      openUrl: url => {
        handleCreateBrowserTab(url);
        if (isWorkspaceDetached) window.electron.workspaceWindow?.focus();
      },
      openMedia: (url, label, kind) => {
        setSummaryMediaPreview({ source: { url, label, kind, sessionKey }, scope });
      },
    })
      .then(opened => {
        if (!opened && isCurrent())
          throw new Error(i18nService.t('coworkSummaryResourceUnavailable'));
      })
      .catch(() => {
        if (isCurrent())
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('coworkSummaryResourceUnavailable'),
            }),
          );
      });
  };

  const handleCreateTerminalTab = useCallback(() => {
    if (isOpenClawEngine && !getEngineReadinessSnapshot().ready) return;
    if (terminalTabs.length >= MAX_TERMINAL_TABS) return;
    if (!terminalWorkingDirectory) {
      window.dispatchEvent(
        new CustomEvent('app:showToast', {
          detail: i18nService.t('coworkTerminalCreateFailed'),
        }),
      );
      return;
    }
    terminalSequenceRef.current += 1;
    const number = terminalSequenceRef.current;
    const id = `${TERMINAL_DISPLAY_TAB_PREFIX}${crypto.randomUUID()}`;
    setTerminalTabs(current => [
      ...current,
      {
        id,
        cwd: terminalWorkingDirectory,
        sessionId: currentSession?.id,
        label: i18nService.t('coworkTerminalTitle').replace('{number}', String(number)),
      },
    ]);
    setPreferredDisplayTabId(id);
    setIsWorkspaceFilesOpen(false);
    setIsDisplayPanelOpen(true);
    return id;
  }, [
    setIsDisplayPanelOpen,
    setIsWorkspaceFilesOpen,
    setPreferredDisplayTabId,
    setTerminalTabs,
    terminalTabs.length,
    terminalWorkingDirectory,
    currentSession?.id,
    isOpenClawEngine,
  ]);

  const {
    handleCreateSideChat,
    closeSideChat,
    handleSideChatResult,
    handleSideChatStream,
    handleSendSideChat,
  } = useCoworkSideChats({
    currentSessionId,
    isOpenClawEngine,
    sideChatSequenceRef,
    setSideChatTabs,
    setPreferredDisplayTabId,
    setIsDisplayPanelOpen,
    dispatch,
    selectAdjacentDisplayTabAfterClose,
    chatWrapperRef,
  });

  const handleMessageQuote = useCallback<MessageQuoteHandler>(
    (quote, target) => {
      if (
        currentSession?.external?.readOnly ||
        !currentSessionId ||
        quote.sessionKey !== currentGatewaySessionKeyRef.current
      )
        return;
      const draftKey = target === 'side-chat' ? handleCreateSideChat() : currentSessionId;
      if (!draftKey) return;
      dispatch(addDraftMessageQuote({ draftKey, quote }));
      if (target === 'composer') requestAnimationFrame(() => promptInputRef.current?.focus());
    },
    [currentSessionId, currentSession?.external?.readOnly, dispatch, handleCreateSideChat],
  );

  const handleOpenWorkspaceFiles = useCallback(() => {
    if (!workspaceFilesRootPath || currentSessionId?.startsWith('temp-')) return;
    filePreviewRequestIdRef.current += 1;
    setIsWorkspaceFilesTabOpen(true);
    setIsWorkspaceFilesOpen(true);
    setPreferredDisplayTabId(WORKSPACE_FILES_DISPLAY_TAB_ID);
    setIsDisplayPanelOpen(true);
  }, [
    currentSessionId,
    setIsDisplayPanelOpen,
    setIsWorkspaceFilesOpen,
    setIsWorkspaceFilesTabOpen,
    setPreferredDisplayTabId,
    workspaceFilesRootPath,
  ]);

  const workspaceFilesDisplayTabs: CoworkDisplayTab[] = isWorkspaceFilesTabOpen
    ? [
        {
          id: WORKSPACE_FILES_DISPLAY_TAB_ID,
          label: i18nService.t('coworkWorkspaceFilesOpenTitle'),
          icon: <DocumentPlusIcon className="h-4 w-4" />,
          onSelect: handleOpenWorkspaceFiles,
          onClose: () => {
            filePreviewRequestIdRef.current += 1;
            setIsWorkspaceFilesTabOpen(false);
            setIsWorkspaceFilesOpen(false);
            selectAdjacentDisplayTabAfterClose(WORKSPACE_FILES_DISPLAY_TAB_ID);
          },
        },
      ]
    : [];

  useEffect(() => {
    if (!workspaceFilesRootPath) {
      setIsWorkspaceFilesOpen(false);
      setIsWorkspaceFilesTabOpen(false);
    } else if (activeDisplayTabId === WORKSPACE_FILES_DISPLAY_TAB_ID) {
      setIsWorkspaceFilesOpen(true);
    }
  }, [
    activeDisplayTabId,
    setIsWorkspaceFilesOpen,
    setIsWorkspaceFilesTabOpen,
    workspaceFilesRootPath,
  ]);

  const runWorkspaceShortcut = useCallback((action: WorkspaceShortcutAction) => {
    const handlers = {
      terminal: handleCreateTerminalTab,
      browser: () => handleCreateBrowserTab(),
      sideChat: handleCreateSideChat,
      files: handleOpenWorkspaceFiles,
      review: () => openReview(),
    };
    handlers[action]();
    if (isWorkspaceDetached) window.electron.workspaceWindow?.focus();
  }, [
    handleCreateBrowserTab, handleCreateSideChat, handleCreateTerminalTab,
    handleOpenWorkspaceFiles, isWorkspaceDetached, openReview,
  ]);

  useImperativeHandle(
    ref,
    () => ({
      readSessionExportBranding: sessionId => chatWrapperRef.current?.readSessionExportBranding(sessionId),
      focusComposer: () => promptInputRef.current?.focus(),
      requestFilePreviewTransition,
      runWorkspaceShortcut,
      revealSearchMatch: match =>
        setPendingSourceReveal({
          sessionId: match.sessionId,
          entryId: match.messageId,
          nativeSessionKey: match.nativeSessionKey,
          nativeSessionId: match.nativeSessionId,
        }),
    }),
    [requestFilePreviewTransition, runWorkspaceShortcut],
  );

  const closeTerminalTab = useCallback(
    (id: string) => {
      setTerminalTabs(current => current.filter(tab => tab.id !== id));
      selectAdjacentDisplayTabAfterClose(id);
    },
    [selectAdjacentDisplayTabAfterClose, setTerminalTabs],
  );

  const handleOpenSystemTerminal = useCallback(async (cwd: string) => {
    try {
      const result = await window.electron.openclaw.engine.openTerminal(cwd);
      if (result.success) return;
      console.warn('[CoworkView] Failed to open system terminal:', result.error);
    } catch (error) {
      console.error('[CoworkView] Failed to open system terminal:', error);
    }
    window.dispatchEvent(
      new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkOpenSystemTerminalFailed'),
      }),
    );
  }, []);

  const handleOpenCurrentSessionFolder = useCallback(async () => {
    if (!currentSessionFolderPath) return;
    try {
      const result = await window.electron.shell.openPath(currentSessionFolderPath);
      if (!result.success) {
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: result.error || i18nService.t('coworkOpenFolderFailed'),
          }),
        );
      }
    } catch (error) {
      window.dispatchEvent(
        new CustomEvent('app:showToast', {
          detail: error instanceof Error ? error.message : i18nService.t('coworkOpenFolderFailed'),
        }),
      );
    }
  }, [currentSessionFolderPath]);

  // Apply pending prompt to ChatController once the wrapper is mounted
  useEffect(() => {
    if (pendingPromptRef.current === null || !chatWrapperRef.current) return;
    debugLog(
      '[CoworkView] useEffect applying pendingPrompt:',
      pendingPromptRef.current.slice(0, 60),
    );
    chatWrapperRef.current.setPendingUserMessage(
      pendingPromptRef.current,
      pendingAttachmentsRef.current,
      pendingGatewayPromptRef.current,
      pendingSendMotionRef.current,
    );
    pendingPromptRef.current = null;
    pendingSendMotionRef.current = undefined;
    pendingAttachmentsRef.current = [];
    pendingGatewayPromptRef.current = undefined;
  });

  useCoworkSessionActions({
    setPendingSessionListAction,
    pendingSessionListAction,
    currentSession,
    currentSessionRuntimeRunning,
    sessionTranscriptMutationRef,
    setSessionTranscriptMutation,
    sessionTranscriptMutation,
  });

  if (!isInitialized) {
    if (startupError) {
      return (
        <div className="flex h-full flex-1 items-center justify-center bg-background p-6">
          <div className="max-w-md space-y-4 text-center">
            <p className="text-sm text-red-600 dark:text-red-300" role="alert">
              {startupError}
            </p>
            <button
              className="rounded-lg bg-primary px-4 py-2 text-sm text-white"
              type="button"
              onClick={() => window.location.reload()}
            >
              {i18nService.t('startupReload')}
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="flex-1 h-full flex flex-col bg-background">
        <ApplicationLoading activity={startupActivity} />
      </div>
    );
  }

  const homeConversationHeader = (
    <div className="cowork-workspace-header relative flex shrink-0 items-center justify-between border-b border-border px-2">
      <div className="h-7" />
      <div className="non-draggable flex items-center gap-1">
        {(!isDisplayPanelOpen || isWorkspaceDetached) && (
          <NewDisplayTabButton
            buttonRef={displayPanelToggleRef}
            boxedIcon
            detached={isWorkspaceDetached}
            onCreateTab={openDisplayPanel}
          />
        )}
      </div>
    </div>
  );

  const hasRetainedRuntimePanels =
    mcpAppTabs.hasRetainedPanels ||
    mcpAppReferences.hasRetainedPanels ||
    widgetReferences.hasRetainedPanels ||
    webpageReferences.hasRetainedPanels ||
    Object.values(displayStates).some(
      displayState => displayState.hasBrowserPanelOpened || displayState.terminalTabs.length > 0,
    );
  const renderDisplayLauncher = (onNavigateBrowser?: (url: string) => void) => {
    const replaceStartPage = (openContent: () => string | undefined) => () => {
      const startTab = onNavigateBrowser
        ? browserTabs.find(
            tab =>
              browserDisplayTabId(tab.targetId) === activeDisplayTabId && tab.url === 'about:blank',
          )
        : undefined;
      const replacementId = openContent();
      if (startTab && replacementId) {
        replaceTab(browserDisplayTabId(startTab.targetId), replacementId);
        browserPanelRefs.current
          .get(displaySessionKey)
          ?.closeTab(startTab.targetId, { preserveSelection: true });
      }
    };
    return (
      <DisplayPanelLauncher
        appItems={
          currentSessionId
            ? mcpAppMenu?.sessionId === currentSessionId
              ? mcpAppMenu.items
              : []
            : homeApps.menu.items
        }
        chatInputBlocked={Boolean(currentSession && isQuestionInputBlocked)}
        appsDisabled={!isEngineReady || currentSessionAgent?.enabled === false}
        visible={isWorkspaceVisible}
        showAddressInput={!onNavigateBrowser}
        onNavigateBrowser={onNavigateBrowser}
        browserDisabled={Boolean(currentSessionId?.startsWith('temp-'))}
        filesDisabled={!workspaceFilesRootPath || Boolean(currentSessionId?.startsWith('temp-'))}
        onCreateBrowser={handleCreateBrowserTab}
        onCreateSideChat={currentSession ? replaceStartPage(handleCreateSideChat) : undefined}
        onCreateTerminal={replaceStartPage(handleCreateTerminalTab)}
        onOpenFiles={
          currentSession || workspaceFilesRootPath
            ? replaceStartPage(() => {
                handleOpenWorkspaceFiles();
                return WORKSPACE_FILES_DISPLAY_TAB_ID;
              })
            : undefined
        }
        onOpenReview={
          currentSession
            ? replaceStartPage(() => {
                openReview();
                return REVIEW_TAB_ID;
              })
            : undefined
        }
        sideChatDisabled={
          !isEngineReady || Boolean(currentSessionId?.startsWith('temp-')) || !isOpenClawEngine
        }
        terminalDisabled={
          !isEngineReady || !terminalWorkingDirectory || terminalTabs.length >= MAX_TERMINAL_TABS
        }
      />
    );
  };
  const retainedRuntimePanels = Object.entries(displayStates).flatMap(
    ([sessionKey, displayState]) => {
      const isActiveSession = sessionKey === displaySessionKey;
      const runtimeActiveTabId = isActiveSession ? activeDisplayTabId : null;
      const browserVisible = Boolean(
        isActiveSession &&
        displayState.isBrowserPanelOpen &&
        runtimeActiveTabId?.startsWith(BROWSER_DISPLAY_TAB_PREFIX),
      );
      return [
        ...(displayState.hasBrowserPanelOpened
          ? [
              <BrowserPanel
                ref={panel => {
                  if (panel) browserPanelRefs.current.set(sessionKey, panel);
                  else browserPanelRefs.current.delete(sessionKey);
                }}
                key={`browser-runtime:${displayState.runtimeId}`}
                draftKey={sessionKey}
                capacityFeedbackEnabled={isActiveSession}
                onStopTask={
                  sessionKey === HOME_DISPLAY_SESSION_KEY
                    ? undefined
                    : async () => {
                        if (
                          currentSessionIdRef.current !== sessionKey ||
                          currentSession?.external?.readOnly
                        )
                          return false;
                        if (!(await handleStopSession())) return false;
                        return browserTaskStopped(
                          () => hasPendingMessageSubmission(sessionKey),
                          () =>
                            coworkService.getSessionRuntimeStatus(sessionKey, {
                              includeSubagents: true,
                              forceRefresh: true,
                              fullScan: true,
                            }),
                        );
                      }
                }
                onCheckTaskStopped={() =>
                  browserTaskStopped(
                    () => hasPendingMessageSubmission(sessionKey),
                    () =>
                      coworkService.getSessionRuntimeStatus(sessionKey, {
                        includeSubagents: true,
                        forceRefresh: true,
                        fullScan: true,
                      }),
                  )
                }
                onContinueTask={prompt =>
                  continueBrowserTaskRef.current?.(sessionKey, prompt) ?? Promise.resolve('failed')
                }
                isOpen={isWorkspaceVisible && browserVisible && !sessionKey.startsWith('temp-')}
                keepVisible={isWorkspaceVisible && browserVisible && sessionKey.startsWith('temp-')}
                width={displayState.browserPanelWidth}
                activeTargetId={getBrowserPanelTargetId(
                  runtimeActiveTabId, displayState.browserPanelTargetId,
                )}
                onClose={() => {
                  if (isActiveSession) closeBrowserPanel();
                }}
                onWidthChange={width => setSessionField(sessionKey, 'browserPanelWidth', width)}
                onActiveTargetChange={targetId => {
                  if (isActiveSession) {
                    handleBrowserTargetChange(targetId);
                    return;
                  }
                  setSessionField(sessionKey, 'browserPanelTargetId', targetId);
                  setSessionField(
                    sessionKey,
                    'preferredDisplayTabId',
                    targetId ? browserDisplayTabId(targetId) : null,
                  );
                }}
                onTabsChange={tabs => setSessionField(sessionKey, 'browserTabs', tabs)}
                onRecordingRetentionChange={retained =>
                  setSessionField(sessionKey, 'hasBrowserRecording', retained)
                }
                initialTabs={displayState.browserTabs}
                retainedTargetIds={displayState.browserTabs.map(tab => tab.targetId)}
                agentInteractionStates={[
                  ...(browserAgentPanelStates.get(sessionKey)?.values() ?? []),
                ]}
                onAddAnnotation={isActiveSession ? handleAddBrowserAnnotation : () => false}
                onRequestBrowserSettings={browserPage =>
                  onRequestAppSettings?.({ initialTab: 'browser', browserPage })
                }
                renderStartPage={isActiveSession ? renderDisplayLauncher : undefined}
                embedded
              />,
            ]
          : []),
        ...displayState.terminalTabs.map(tab => (
          <TerminalPanel
            key={`terminal-runtime:${displayState.runtimeId}:${tab.id}`}
            terminalId={tab.id}
            cwd={tab.cwd}
            sessionId={tab.sessionId}
            isObscured={!isActiveSession || runtimeActiveTabId !== tab.id}
          />
        )),
      ];
    },
  );

  // When there's a current session, show the session detail view
  if (currentSession) {
    const executionRuntimeId = currentSession.executionSelection?.runtimeId;
    const submitFollowup = (
      chat: JustDoChatWrapperRef,
      sessionKey: string,
      prompt: string,
      attachments?: CoworkAttachmentPayload[],
      gatewayPrompt?: string,
      authorize?: () => Promise<{
        nativeSessionId: string;
        permissionMode: Parameters<JustDoChatWrapperRef['queueMessage']>[4];
      }>,
      assertCurrent?: () => void,
      isDraftCurrent?: () => boolean,
      editableText?: string,
    ) => submitCoworkMessage(
      async () => {
        if (authorize) {
          const { nativeSessionId, permissionMode } = await authorize();
          return chat.queueMessage(prompt, attachments, gatewayPrompt, sessionKey, permissionMode, nativeSessionId, assertCurrent, isDraftCurrent, editableText);
        }
        const selected = store.getState().cowork.currentSession;
        const permissionMode = selected?.id === currentSession.id
          ? selected.permissionMode : currentSession.permissionMode;
        return chat.queueMessage(prompt, attachments, gatewayPrompt, sessionKey, permissionMode, undefined, assertCurrent, isDraftCurrent, editableText);
      },
      error => {
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: error instanceof Error ? error.message : String(error),
          }),
        );
      },
    );

    const handleQueueMessage = async (
      prompt: string,
      attachments?: CoworkAttachmentPayload[],
      gatewayPrompt?: string,
      _worktree?: boolean,
      _pluginSubmission?: AppSubmission,
      composerSubmission?: ComposerSubmissionMetadata,
    ) => {
      if (
        goalPresence.sessionId !== currentSession.id ||
        !goalPresence.ready ||
        goalPresence.hasGoal
      )
        return false;
      if (
        currentSession.branchCreationPending ||
        currentSession.external?.readOnly ||
        currentSessionAgent?.enabled === false
      )
        return false;
      if (!ensureOpenClawReadyForSubmit() || pendingStartRef.current?.cancelled) return false;
      const sessionKey = currentGatewaySessionKey;
      const chat = chatWrapperRef.current;
      const sessionId = currentSession.id;
      if (!sessionKey || !chat || pendingFollowupSubmissionsRef.current.has(sessionId)) return false;
      const original = pendingMessageSubmissionsRef.current.get(sessionId);
      const unresolved = original?.unknownInput;
      const originalId = original?.receiptId;
      const originalRunId = original?.runId;
      if (original && (
        !original.unknown || !original.unknownMarked || original.cancelled || original.stopping ||
        original.sessionKey !== sessionKey || !unresolved || !originalId || !originalRunId ||
        !composerSubmission?.canQueueFollowup?.() || chat.hasCanvasPreparations() ||
        readAppInput(gatewayPrompt ?? prompt) !== undefined
      )) return false;
      const operation = createSessionSubmission();
      operation.sessionKey = sessionKey;
      const submissions = original ? pendingFollowupSubmissionsRef.current : pendingMessageSubmissionsRef.current;
      submissions.set(sessionId, operation);
      const assertCurrent = () => {
        if (
          operation.cancelled || original?.cancelled || original?.stopping ||
          currentSessionIdRef.current !== sessionId || currentGatewaySessionKeyRef.current !== sessionKey ||
          chatWrapperRef.current !== chat || composerSubmission?.canQueueFollowup?.() === false ||
          (original && chat.hasCanvasPreparations())
        ) throw new Error(i18nService.t('coworkQueueUnavailable'));
      };
      const authorize = original && unresolved && originalId && originalRunId ? async () => {
        const fingerprint = await fingerprintChatInput(gatewayPrompt ?? prompt, attachments ?? []);
        assertCurrent();
        if (fingerprint === unresolved.fingerprint && original.isDraftCurrent?.() !== false) {
          throw new Error(i18nService.t('coworkSendOutcomeUnknown'));
        }
        const receipt = await window.electron.cowork.authorizeUnknownSessionFollowup({
          sessionId, id: originalId, runId: originalRunId, sessionKey, workspaceRoot: unresolved.workspaceRoot,
        });
        assertCurrent();
        if (!receipt.success) {
          throw new Error(receipt.error ?? i18nService.t('coworkQueueUnavailable'));
        }
        return { nativeSessionId: unresolved.nativeSessionId, permissionMode: receipt.permissionMode };
      } : undefined;
      return submitFollowup(chat, sessionKey, prompt, attachments, gatewayPrompt, authorize, assertCurrent, composerSubmission?.isDraftCurrent, composerSubmission?.editableQueueText).finally(() => {
        operation.finish();
        if (
          !operation.stopping &&
          submissions.get(sessionId) === operation
        )
          submissions.delete(sessionId);
      });
    };

    const runQueuedInputAction = async (
      action: (chat: JustDoChatWrapperRef, sessionKey: string,
        assertCurrent: QueuedInputActionGuard) => Promise<void>,
    ) => {
      const sessionId = currentSession.id;
      const sessionKey = currentGatewaySessionKey;
      const chat = chatWrapperRef.current;
      const submissions = pendingFollowupSubmissionsRef.current;
      if (!sessionKey || !chat || hasPendingMessageSubmission(sessionId)) {
        throw new Error(i18nService.t('coworkQueueUnavailable'));
      }
      const operation = createSessionSubmission();
      operation.sessionKey = sessionKey;
      const assertCurrent: QueuedInputActionGuard = (expectedPermissionMode, phase) => {
        const selected = store.getState().cowork.currentSession;
        if (expectedPermissionMode &&
            toOpenClawSessionPermissionMode(resolvePermissionMode(selected?.permissionMode)) !== expectedPermissionMode) {
          throw new Error(i18nService.t('coworkQueueSteerPermissionChanged'));
        }
        if (operation.cancelled || operation.stopping || selected?.id !== sessionId ||
            currentSessionIdRef.current !== sessionId ||
            currentGatewaySessionKeyRef.current !== sessionKey || chatWrapperRef.current !== chat ||
            sessionTranscriptMutationRef.current?.sessionId === sessionId || pendingPlanSessionIdRef.current === sessionId ||
            selected.external?.readOnly || queuedInputBlockedRef.current ||
            !promptInputRef.current?.canQueueFollowup(phase === 'dispatch')) {
          throw new Error(i18nService.t('coworkQueueUnavailable'));
        }
      };
      submissions.set(sessionId, operation);
      try {
        await action(chat, sessionKey, assertCurrent);
      } finally {
        operation.finish();
        if (!operation.stopping && submissions.get(sessionId) === operation) submissions.delete(sessionId);
      }
    };

    const handleSendMessage = async (
      prompt: string,
      attachments?: CoworkAttachmentPayload[],
      gatewayPrompt?: string,
      submission?: boolean | { clientTurnId: string; interpretSlashCommands?: boolean; assertCurrent?(): void },
      _pluginSubmission?: AppSubmission,
      composerSubmission?: ComposerSubmissionMetadata,
    ) => {
      if (currentSession.branchCreationPending || currentSession.external?.readOnly) return false;
      if (goalPresence.sessionId !== currentSession.id || !goalPresence.ready) return false;
      if (!ensureOpenClawReadyForSubmit() || pendingStartRef.current?.cancelled) return false;
      const outboundPrompt = gatewayPrompt ?? prompt;
      const explicitPlugin = readAppInput(outboundPrompt) !== undefined;
      const chat = chatWrapperRef.current;
      const allowFollowup = !explicitPlugin && composerSubmission?.canQueueFollowup?.() === true;
      const queue = () => handleQueueMessage(prompt, attachments, gatewayPrompt, undefined, undefined, composerSubmission);
      // The previous run may have finished while a queue acknowledgement was
      // lost. Preserve its idempotency identity even though the composer is idle.
      if (chat?.hasUnconfirmedQueuedInput()) {
        // This exact application suffix is only a restriction hint, not launch
        // authority. A queued native execution has no proven intent lineage yet.
        if (explicitPlugin) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('appPluginSubmitUnavailable'),
            }),
          );
          return false;
        }
        return allowFollowup && !chat.hasCanvasPreparations() ? queue() : false;
      }
      const slashOptions = {
        executionRuntimeId,
        interpretSlashCommands: typeof submission === 'object' ? submission.interpretSlashCommands : undefined,
      };
      const commandText = parseBrowserAnnotationPrompt(outboundPrompt)?.userText ?? outboundPrompt;
      const { command } = resolveSlashInput(commandText, slashOptions);
      const goalEdit = command?.name === 'goal' && isGoalEditCommand(commandText);
      const targetSessionKey = currentGatewaySessionKey;
      if (!targetSessionKey) return false;
      if (hasPendingMessageSubmission(currentSession.id)) {
        return allowFollowup ? queue() : false;
      }
      if (allowFollowup && chat && !chat.hasCanvasPreparations()) {
        if (chat.shouldSubmitFollowup(targetSessionKey)) return queue();
        const recoveredDraft = chat.matchInputForRecovery(outboundPrompt, attachments, targetSessionKey);
        if (recoveredDraft) {
          const matchesRecoverableInput = await recoveredDraft;
          if (!composerSubmission?.canQueueFollowup?.()) return false;
          if (matchesRecoverableInput || hasPendingMessageSubmission(currentSession.id)) return queue();
        }
      }
      const operation = createSessionSubmission(composerSubmission?.isDraftCurrent);
      operation.sessionKey = targetSessionKey;
      pendingMessageSubmissionsRef.current.set(currentSession.id, operation);
      let requestUnknown = false;
      let nativeSendIssued = false;
      const ensureSubmissionCurrent = () => {
        if (typeof submission === 'object') submission.assertCurrent?.();
        if (operation.cancelled || currentGatewaySessionKeyRef.current !== targetSessionKey) {
          throw new Error('The message submission context changed');
        }
      };
      const startedAt = resolveComposerSubmissionStartedAt(composerSubmission);
      const clientTurnId =
        typeof submission === 'object'
          ? submission.clientTurnId
          : `justdo-${startedAt}-${crypto.randomUUID()}`;
      let runTimingId: string | null = null;
      return submitCoworkMessage(
        async () => {
          ensureSubmissionCurrent();
          const permission = await coworkService.reconcileSessionPermissionMode(currentSession.id);
          if (!permission.success) {
            throw new Error(permission.error || i18nService.t('permissionModeSaveFailed'));
          }
          ensureSubmissionCurrent();
          const timing = await coworkService.beginSessionRun(
            {
              sessionId: currentSession.id,
              clientTurnId,
              startedAt,
              expectedWorkspaceRoot: permission.workspaceRoot,
              ...(explicitPlugin ? { pluginPrompt: outboundPrompt } : {}),
            },
            { allowFollowup: !explicitPlugin && composerSubmission?.canQueueFollowup?.() === true },
          );
          if (!timing) {
            ensureSubmissionCurrent();
            if (!composerSubmission?.canQueueFollowup?.()) return false;
            const chat = chatWrapperRef.current;
            if (!chat) throw new Error(i18nService.t('coworkQueueUnavailable'));
            // A prepared canvas is bound to the exact run and requires the direct send path.
            if (chat.hasCanvasPreparations())
              throw new Error(i18nService.t('coworkSessionRuntimeActive'));
            return submitFollowup(chat, targetSessionKey, prompt, attachments, gatewayPrompt, undefined, () => {
              ensureSubmissionCurrent();
              if (!composerSubmission.canQueueFollowup?.() || chat.hasCanvasPreparations()) {
                throw new Error(i18nService.t('coworkQueueUnavailable'));
              }
            }, composerSubmission.isDraftCurrent, composerSubmission.editableQueueText);
          }
          runTimingId = timing.id;
          operation.receiptId = timing.id;
          ensureSubmissionCurrent();
          const chatWrapper = chatWrapperRef.current;
          if (!chatWrapper) throw new Error('Chat controller is not ready');
          if (explicitPlugin) {
            const marked = await window.electron.cowork.markPluginSubmissionStarted({
              sessionId: currentSession.id,
              clientTurnId,
            });
            if (!marked.success)
              throw new Error(marked.error || i18nService.t('appPluginSubmitUnavailable'));
            ensureSubmissionCurrent();
          }
          let dispatchedNativeSessionId: string | null = null;
          await chatWrapper.sendMessage(prompt, attachments, gatewayPrompt, {
            sendMotionOrigin: composerSubmission?.sendMotionOrigin,
            propagateRequestFailure: true,
            expectedSessionKey: targetSessionKey,
            ...slashOptions,
            allowInactivePredecessor: !explicitPlugin && composerSubmission?.canQueueFollowup?.() === true,
            isCancelled: () => {
              try {
                ensureSubmissionCurrent();
                return false;
              } catch {
                return true;
              }
            },
            onRequestUnknown: async runId => {
              operation.runId = runId;
              requestUnknown = true;
              operation.unknown = true;
              await coworkService.markSessionRunUnknown({
                sessionId: currentSession.id,
                id: timing.id,
                cancelled: operation.cancelled,
              });
              if (allowFollowup && dispatchedNativeSessionId) {
                operation.unknownInput = {
                  fingerprint: await fingerprintChatInput(outboundPrompt, attachments ?? []),
                  nativeSessionId: dispatchedNativeSessionId,
                  workspaceRoot: permission.workspaceRoot ?? currentSession.cwd,
                };
              }
              operation.unknownMarked = true;
              reconcileUnknownSubmissions(selectSessionRunTimings(store.getState()));
            },
            clientTurnId,
            onRequestIssued: nativeSessionId => {
              nativeSendIssued = true;
              dispatchedNativeSessionId = nativeSessionId;
            },
            onRunBound: async runId => {
              await bindSessionSubmissionRun(operation, runId, () =>
                coworkService.bindSessionRun(timing.id, runId, currentSession.id),
              );
            },
          });
        },
        async err => {
          const cancelled = operation.cancelled;
          if (explicitPlugin && !nativeSendIssued) {
            // This failed sender cannot resume. Native abandonment still checks
            // exact user-input absence, dispatcher idle and the generation fence.
            operation.cancelled = true;
            await window.electron.cowork
              .abortPluginSubmissionBeforeSend({ sessionId: currentSession.id, clientTurnId })
              .catch(() => undefined);
          }
          if (runTimingId && !requestUnknown)
            void coworkService.failSessionRun(currentSession.id, runTimingId);
          else {
            void coworkService.refreshSessionRuntimeActivity(currentSession.id, {
              includeSubagents: true,
              forceRefresh: true,
              fullScan: true,
            });
          }
          if ((goalEdit && !requestUnknown) || cancelled) return;
          const message = i18nService.t(err instanceof Error ? err.message : String(err));
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: requestUnknown
                ? i18nService.t('coworkSendOutcomeUnknown')
                : i18nService.t('coworkErrorSessionStartFailed').replace('{error}', message),
            }),
          );
        },
      ).finally(() => {
        operation.finish();
        if (
          !operation.stopping &&
          !operation.unknown &&
          pendingMessageSubmissionsRef.current.get(currentSession.id) === operation
        ) {
          pendingMessageSubmissionsRef.current.delete(currentSession.id);
        }
      });
    };

    continueBrowserTaskRef.current = async (sessionId, prompt) => {
      if (currentSessionIdRef.current !== sessionId || currentSession.id !== sessionId)
        return 'failed';
      const stopped = await browserTaskStopped(
        () => hasPendingMessageSubmission(sessionId),
        () =>
          coworkService.getSessionRuntimeStatus(sessionId, {
            includeSubagents: true,
            forceRefresh: true,
            fullScan: true,
          }),
      );
      if (!stopped || currentSessionIdRef.current !== sessionId) return 'failed';
      const sent = await handleSendMessage(prompt);
      if (pendingMessageSubmissionsRef.current.get(sessionId)?.unknown) return 'unknown';
      return sent ? 'sent' : 'failed';
    };

    const handleAssistantMessageFork = async (entryId: string): Promise<boolean> => {
      const sourceSession = currentSession;
      const sourceSessionId = sourceSession.id;
      if (sourceSessionId.startsWith('temp-') || sessionTranscriptMutationRef.current) {
        return false;
      }
      const operation = { kind: 'fork' as const, sessionId: sourceSessionId };
      sessionTranscriptMutationRef.current = operation;
      setSessionTranscriptMutation(operation);
      try {
        const runtime = await coworkService.getSessionRuntimeStatus(sourceSessionId, {
          includeSubagents: true,
          forceRefresh: true,
          fullScan: true,
        });
        if (currentSessionIdRef.current !== sourceSessionId) return false;
        if (!runtime.known || runtime.running) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t(
                runtime.running
                  ? 'coworkForkWaitForCompletion'
                  : 'coworkMessageHistoryActivityUnknown',
              ),
            }),
          );
          return false;
        }
        const canNavigate = await requestFilePreviewTransition();
        if (!canNavigate || currentSessionIdRef.current !== sourceSessionId) return false;
        const forked = await coworkService.forkSession(sourceSession, entryId);
        if (!forked) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('coworkForkSessionFailed'),
            }),
          );
          return false;
        }
        dispatch(setDraftPrompt({ sessionId: forked.session.id, draft: forked.draft.text }));
        dispatch(
          setDraftAttachments({
            draftKey: forked.session.id,
            attachments: restoredDraftAttachments(forked.draft),
          }),
        );
        dispatch(clearDraftBrowserAnnotations({ draftKey: forked.session.id }));
        for (const annotation of forked.draft.browserAnnotations ?? []) {
          dispatch(addDraftBrowserAnnotation({ draftKey: forked.session.id, annotation }));
        }
        if (forked.draft.browserRecording)
          dispatch(
            setDraftBrowserRecording({
              draftKey: forked.session.id,
              recording: { ...forked.draft.browserRecording, sessionId: forked.session.id },
            }),
          );
        if (store.getState().cowork.currentSession?.id === forked.session.id) {
          requestAnimationFrame(() => {
            if (currentSessionIdRef.current === forked.session.id) promptInputRef.current?.focus();
          });
        }
        return true;
      } catch (error) {
        console.error('[CoworkView] Failed to fork from an assistant response:', error);
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: i18nService.t('coworkForkSessionFailed'),
          }),
        );
        return false;
      } finally {
        if (sessionTranscriptMutationRef.current === operation) {
          sessionTranscriptMutationRef.current = null;
          setSessionTranscriptMutation(null);
        }
      }
    };

    const handleOpenForkSource = async (): Promise<void> => {
      const sourceSessionId = currentSession.forkSource?.sessionId;
      const sourceEntryId = currentSession.forkSource?.entryId;
      if (!sourceSessionId || !sourceEntryId) return;
      const canNavigate = await requestFilePreviewTransition();
      if (!canNavigate || currentSessionIdRef.current !== currentSession.id) return;
      const loaded = await coworkService.loadSession(sourceSessionId);
      if (!loaded) {
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: i18nService.t('coworkBranchSourceUnavailable'),
          }),
        );
      } else {
        setPendingSourceReveal({ sessionId: sourceSessionId, entryId: sourceEntryId });
      }
    };

    const performLastUserMessageAction = async ({
      action,
      entryId,
      sourceSessionId,
      editedText,
    }: PendingMessageHistoryAction): Promise<boolean> => {
      if (currentSessionIdRef.current !== sourceSessionId || sessionTranscriptMutationRef.current) {
        return false;
      }
      const operation = { kind: 'message' as const, sessionId: sourceSessionId };
      sessionTranscriptMutationRef.current = operation;
      setSessionTranscriptMutation(operation);
      try {
        const runtime = await coworkService.getSessionRuntimeStatus(sourceSessionId, {
          includeSubagents: true,
          forceRefresh: true,
          fullScan: true,
        });
        if (currentSessionIdRef.current !== sourceSessionId) return false;
        if (!runtime.known || runtime.running) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t(
                runtime.running
                  ? 'coworkMessageHistoryWaitForCompletion'
                  : 'coworkMessageHistoryActivityUnknown',
              ),
            }),
          );
          return false;
        }
        if (action === 'edit' && store.getState().cowork.draftBrowserRecordings[sourceSessionId]) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', { detail: i18nService.t('recordingExisting') }),
          );
          return false;
        }
        const preparedBeforeRewind: {
          source?: BrowserRecordingDraft;
          recording?: BrowserRecordingDraft;
        } = {};
        const draft = await chatWrapperRef.current?.rewindToUserMessage(
          entryId,
          action === 'edit' ? {
            editedText,
            prepare: async recording => {
              preparedBeforeRewind.source = recording;
              const prepared = await prepareBrowserRecordingForSend(
                recording, sourceSessionId, currentSessionFolderPath,
              );
              preparedBeforeRewind.recording = prepared;
              return prepared;
            },
          } : undefined,
        );
        if (!draft) throw new Error('Chat controller is not ready');
        if (action === 'edit') {
          const nextText = editedText ?? draft.text;
          const attachments = [
            ...draft.attachments,
            ...(draft.browserRecording
              ? recordingImagesInStepOrder(draft.browserRecording)
              : []
            ).flatMap(image => {
              const match = /^data:(image\/[^;]+);base64,(.+)$/.exec(image.dataUrl);
              return match
                ? [{ name: image.fileName, mimeType: match[1], base64Data: match[2] }]
                : [];
            }),
          ];
          const sourceRecording = draft.browserRecording;
          let preparedRecording: BrowserRecordingDraft | undefined;
          if (sourceRecording) {
            const before = preparedBeforeRewind.recording;
            if (before && preparedBeforeRewind.source &&
                sameRecordingPreparationSource(sourceRecording, preparedBeforeRewind.source)) {
              preparedRecording = {
                ...sourceRecording,
                recordingRef: before.recordingRef,
                recordingDetailsUnavailable: before.recordingDetailsUnavailable,
              };
            } else {
              preparedRecording = await prepareBrowserRecordingForSend(
                sourceRecording, sourceSessionId, currentSessionFolderPath,
              );
            }
          }
          const selectedSession = store.getState().cowork.currentSession;
          if (
            preparedRecording?.recordingRef &&
            selectedSession?.id === sourceSessionId &&
            (selectedSession.cwd ?? '').trim() !== currentSessionFolderPath
          ) preparedRecording = withoutRecordingFilesForSend(preparedRecording);
          const recordingIssue = recordingSubmissionIssue(
            preparedRecording,
            attachments,
            !!promptInputRef.current?.supportsImages(),
          );
          if (recordingIssue)
            window.dispatchEvent(
              new CustomEvent('app:showToast', { detail: i18nService.t(recordingIssue) }),
            );
          const sendWithoutRecording = recordingIssue === 'recordingNetworkOnlySubmission' &&
            (!!nextText.trim() || attachments.length > 0 || draft.filePaths.length > 0);
          const sent = recordingIssue && !sendWithoutRecording
            ? false
            : await handleSendMessage(
                nextText,
                attachments,
                composeBrowserGatewayPrompt(
                  appendMediaDirectiveLines(nextText, draft.filePaths),
                  [],
                  sendWithoutRecording ? undefined : preparedRecording,
                ),
              );
          if (sent === false) {
            dispatch(setDraftPrompt({ sessionId: sourceSessionId, draft: nextText }));
            dispatch(
              setDraftAttachments({
                draftKey: sourceSessionId,
                attachments: restoredDraftAttachments(draft),
              }),
            );
            dispatch(clearDraftBrowserAnnotations({ draftKey: sourceSessionId }));
            if (currentSessionIdRef.current === sourceSessionId) {
              requestAnimationFrame(() => {
                if (currentSessionIdRef.current === sourceSessionId) promptInputRef.current?.focus();
              });
            }
          }
          if ((sent === false || sendWithoutRecording) && preparedRecording)
            dispatch(
              setDraftBrowserRecording({
                draftKey: sourceSessionId,
                recording: { ...preparedRecording, sessionId: sourceSessionId },
              }),
            );
        }
        return true;
      } catch (error) {
        const unavailableRecording = error instanceof RecordingRewindUnavailableError;
        if (!unavailableRecording) console.error('[CoworkView] Failed to update the last user message:', error);
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: i18nService.t(
              unavailableRecording ? 'recordingNetworkOnlySubmission' : 'coworkMessageHistoryMutationFailed',
            ),
          }),
        );
        return false;
      } finally {
        if (sessionTranscriptMutationRef.current === operation) {
          sessionTranscriptMutationRef.current = null;
          setSessionTranscriptMutation(null);
        }
      }
    };

    const handleLastUserMessageAction = (
      action: 'edit' | 'withdraw',
      entryId: string,
      editedText?: string,
    ): boolean | Promise<boolean> => {
      const sourceSessionId = currentSession.id;
      if (sessionTranscriptMutationRef.current) return false;
      if (action === 'edit') {
        return performLastUserMessageAction({
          action,
          entryId,
          sourceSessionId,
          confirmationKey: '',
          editedText,
        });
      }
      setPendingMessageHistoryAction({
        action,
        entryId,
        sourceSessionId,
        confirmationKey: 'coworkWithdrawLastMessageConfirm',
      });
      return true;
    };

    const planPreviewLabel = visiblePlanInteraction
      ? typeof visiblePlanInteraction.toolInput.title === 'string' &&
        visiblePlanInteraction.toolInput.title.trim()
        ? visiblePlanInteraction.toolInput.title.trim()
        : i18nService.t('planReviewTitle')
      : '';
    const displayTabs: CoworkDisplayTab[] = [
      ...(isReviewOpen
        ? [
            {
              id: REVIEW_TAB_ID,
              label: i18nService.t('reviewTitle'),
              icon: <ClipboardDocumentCheckIcon className="h-4 w-4" />,
              onSelect: () => setPreferredDisplayTabId(REVIEW_TAB_ID),
              onClose: () => {
                setIsReviewOpen(false);
                selectAdjacentDisplayTabAfterClose(REVIEW_TAB_ID);
              },
            },
          ]
        : []),
      ...recordingReviewTabs.tabs,
      ...mcpAppTabs.tabs,
      ...mcpAppReferences.tabs,
      ...widgetReferences.tabs,
      ...webpageReferences.tabs,
      ...(isBrowserPanelOpen
        ? browserTabs.map(tab => ({
            id: browserDisplayTabId(tab.targetId),
            label: getBrowserTabDisplayTitle(tab),
            icon: <BrowserTabIcon faviconUrl={tab.faviconUrl} />,
            onSelect: () => handleBrowserTargetChange(tab.targetId),
            onClose: () => browserPanelRefs.current.get(displaySessionKey)?.closeTab(tab.targetId),
            onContextMenu: (
              { x, y }: { x: number; y: number },
              closeActions: CoworkDisplayTabCloseActions,
            ) =>
              browserPanelRefs.current
                .get(displaySessionKey)
                ?.openTabContextMenu(tab.targetId, x, y, closeActions),
          }))
        : []),
      ...terminalTabs.map(tab => ({
        id: tab.id,
        label: tab.label,
        icon: <CommandLineIcon className="h-4 w-4" />,
        onSelect: () => {
          setIsWorkspaceFilesOpen(false);
          setPreferredDisplayTabId(tab.id);
        },
        onClose: () => closeTerminalTab(tab.id),
        contextMenuItems: [
          {
            id: 'open-system-terminal',
            label: getSystemTerminalLabel(),
            icon: <ArrowTopRightOnSquareIcon className="h-4 w-4 shrink-0" />,
            onSelect: () => handleOpenSystemTerminal(tab.cwd),
          },
        ],
      })),
      ...workspaceFilesDisplayTabs,
      ...filePreviews.map(preview => ({
        id: fileDisplayTabId(preview.filePath),
        label:
          preview.kind === 'image'
            ? preview.label || i18nService.t('coworkImagePreviewTitle')
            : preview.filePath.split(/[\\/]/).pop() || preview.filePath,
        icon:
          preview.kind === 'image' && /^(?:https?:|image:)/i.test(preview.filePath) ? (
            <PhotoIcon className="h-4 w-4" />
          ) : (
            <WorkspaceFileIcon fileName={getLastPathSegment(preview.filePath)} />
          ),
        onSelect: () => setPreferredDisplayTabId(fileDisplayTabId(preview.filePath)),
        onClose: () => closeFilePreview(preview.filePath),
      })),
      ...unsupportedFilePreviews.map(filePath => ({
        id: fileDisplayTabId(filePath),
        label: filePath.split(/[\\/]/).pop() || filePath,
        icon: <WorkspaceFileIcon fileName={getLastPathSegment(filePath)} />,
        onSelect: () => setPreferredDisplayTabId(fileDisplayTabId(filePath)),
        onClose: () => closeUnsupportedFilePreview(filePath),
      })),
      ...(visiblePlanInteraction
        ? [
            {
              id: PLAN_DISPLAY_TAB_ID,
              label: planPreviewLabel,
              icon: <ClipboardDocumentCheckIcon className="h-4 w-4" />,
              onSelect: () => {
                setIsWorkspaceFilesOpen(false);
                setPreferredDisplayTabId(PLAN_DISPLAY_TAB_ID);
              },
              ...(planPreviewReadOnly
                ? {
                    onClose: () => {
                      dispatchPlanPreview({ type: 'closed' });
                      selectAdjacentDisplayTabAfterClose(PLAN_DISPLAY_TAB_ID);
                    },
                  }
                : {}),
            },
          ]
        : []),
      ...(selectedSubagent
        ? [
            {
              id: SUBAGENT_DISPLAY_TAB_ID,
              label: selectedSubagent.label,
              icon: <QueueListIcon className="h-4 w-4" />,
              onSelect: () => {
                setIsWorkspaceFilesOpen(false);
                setPreferredDisplayTabId(SUBAGENT_DISPLAY_TAB_ID);
              },
              onClose: () => {
                setSelectedSubagent(null);
                selectAdjacentDisplayTabAfterClose(SUBAGENT_DISPLAY_TAB_ID);
              },
            },
          ]
        : []),
      ...(isSubagentsTabOpen
        ? [
            {
              id: SUBAGENTS_DISPLAY_TAB_ID,
              label: i18nService.t('coworkSummarySubagents'),
              icon: <QueueListIcon className="h-4 w-4" />,
              onSelect: () => setPreferredDisplayTabId(SUBAGENTS_DISPLAY_TAB_ID),
              onClose: () => {
                setIsSubagentsTabOpen(false);
                selectAdjacentDisplayTabAfterClose(SUBAGENTS_DISPLAY_TAB_ID);
              },
            },
          ]
        : []),
      ...summaryResourceTabs.map(kind => {
        const id = SUMMARY_RESOURCE_DISPLAY_TAB_IDS[kind];
        return {
          id,
          label: i18nService.t(
            kind === 'outputs' ? 'coworkSummaryOutputs' : 'coworkSummarySources',
          ),
          icon:
            kind === 'outputs' ? (
              <DocumentTextIcon className="h-4 w-4" />
            ) : (
              <LinkIcon className="h-4 w-4" />
            ),
          onSelect: () => setPreferredDisplayTabId(id),
          onClose: () => {
            setSummaryResourceTabs(current => current.filter(value => value !== kind));
            selectAdjacentDisplayTabAfterClose(id);
          },
        };
      }),
      ...appWorkspace.views.map(view => ({
        id: view.tabId,
        label: i18nService.t(view.labelKey),
        icon: view.icon ?? <ShareIcon className="h-4 w-4" />,
        onSelect: () => setPreferredDisplayTabId(view.tabId),
        onClose: () => {
          appWorkspace.close(view.tabId);
          selectAdjacentDisplayTabAfterClose(view.tabId);
        },
      })),
      ...sideChatTabs.map(tab => ({
        id: tab.id,
        label: tab.label,
        icon: <ChatBubbleLeftEllipsisIcon className="h-4 w-4" />,
        onSelect: () => setPreferredDisplayTabId(tab.id),
        onClose: () => closeSideChat(tab.id),
      })),
    ];

    return withMessageFileLinks(
      <div className="relative flex-1 flex flex-col h-full">
        <div key="cowork-display-host" className="cowork-display-host relative flex min-h-0 flex-1">
          <div ref={bindChatContentWidth} className="relative flex min-w-0 flex-1 flex-col">
            <div className="cowork-workspace-header relative flex shrink-0 items-center justify-between border-b border-border px-2">
              <div className="non-draggable flex h-7 min-w-0 flex-1 items-center overflow-hidden">
                <h1
                  className="cowork-session-title max-w-[min(34vw,28rem)] truncate text-sm font-semibold text-foreground"
                  title={currentSession.title}
                >
                  {currentSession.title}
                </h1>
                <WorktreeSessionIndicator
                  sessionId={currentSession.id}
                  nativeSessionKey={currentSession.nativeSessionKey}
                  className="ml-1.5"
                />
                {currentSession.handoffSource && (
                  <button
                    type="button"
                    className="ml-2 max-w-48 truncate text-xs text-secondary"
                    disabled={!currentSession.handoffSource.sessionId}
                    onClick={() =>
                      void (async () => {
                        const sourceId = currentSession.handoffSource?.sessionId;
                        if (sourceId && (await requestFilePreviewTransition()))
                          await coworkService.loadSession(sourceId);
                      })()
                    }
                  >
                    {i18nService
                      .t('agentHandoffFrom')
                      .replace('{title}', currentSession.handoffSource.title)}
                  </button>
                )}
                {currentSession.forkSource &&
                  (currentSession.forkSource.sessionId ? (
                    <button
                      type="button"
                      onClick={() => void handleOpenForkSource()}
                      className="ml-2 inline-flex min-w-0 max-w-[min(24vw,18rem)] items-center gap-1 rounded-md px-1.5 py-1 text-xs text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
                      title={i18nService
                        .t('coworkOpenBranchSource')
                        .replace('{title}', currentSession.forkSource.title)}
                      aria-label={i18nService
                        .t('coworkOpenBranchSource')
                        .replace('{title}', currentSession.forkSource.title)}
                    >
                      <ArrowUturnLeftIcon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        {i18nService
                          .t('coworkBranchedFrom')
                          .replace('{title}', currentSession.forkSource.title)}
                      </span>
                    </button>
                  ) : (
                    <span
                      className="ml-2 inline-flex min-w-0 max-w-[min(24vw,18rem)] items-center gap-1 px-1.5 py-1 text-xs text-muted"
                      title={i18nService.t('coworkBranchSourceUnavailable')}
                    >
                      <ArrowUturnLeftIcon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        {i18nService
                          .t('coworkBranchedFrom')
                          .replace('{title}', currentSession.forkSource.title)}
                      </span>
                    </span>
                  ))}
              </div>
              <div
                className={`non-draggable relative flex min-w-0 items-center gap-1 ${
                  historyWorkspaceUnavailable ? 'max-w-[calc(100%-4rem)]' : 'max-w-full'
                }`}
              >
                {historyWorkspaceUnavailable && (
                  <span
                    id={historyWorkspaceNoticeId}
                    role="status"
                    className="min-w-0 truncate text-xs text-secondary"
                    title={historyWorkspaceNotice}
                  >
                    {historyWorkspaceNotice}
                  </span>
                )}
                {currentSessionFolderPath && currentSessionFolderName && (
                  <button
                    type="button"
                    onClick={handleOpenCurrentSessionFolder}
                    className="cowork-workspace-folder inline-flex h-7 min-w-0 max-w-[220px] items-center gap-1.5 rounded-lg px-2.5 text-sm text-secondary transition-colors hover:bg-surface-raised hover:text-primary"
                    title={`${i18nService.t('coworkOpenFolder')}: ${currentSessionFolderPath}`}
                    aria-label={`${i18nService.t('coworkOpenFolder')}: ${currentSessionFolderName}`}
                  >
                    <FolderIcon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{currentSessionFolderName}</span>
                  </button>
                )}
                {(historyWorkspaceUnavailable ||
                  (!currentSession.external &&
                    !currentSession.branchCreationPending &&
                    (!currentSession.nativeSessionKey || currentSession.historyBinding) &&
                    !currentSession.id.startsWith('temp-'))) && (
                  <SessionWorkspacePicker
                    key={currentSession.id}
                    sessionId={currentSession.id}
                    cwd={currentSessionFolderPath}
                    disabled={
                      !historyWorkspaceUnavailable &&
                      (!isEngineReady ||
                        currentSessionRuntimeRunning ||
                        sessionTranscriptMutation !== null ||
                        Boolean(queuedInputs?.items.length))
                    }
                    recovery={
                      historyWorkspaceUnavailable
                        ? {
                            noticeId: historyWorkspaceNoticeId,
                            notice: historyWorkspaceNotice,
                            onWorkspaceChanged: () =>
                              coworkService.loadSession(currentSession.id, {
                                canSelect: () => currentSessionIdRef.current === currentSession.id,
                              }),
                          }
                        : undefined
                    }
                  />
                )}
                <button
                  type="button"
                  onMouseDown={event => event.stopPropagation()}
                  onClick={event => {
                    event.stopPropagation();
                    setAreProcessSummariesExpanded(expanded => !expanded);
                  }}
                  className={`inline-flex h-7 w-8 items-center justify-center rounded-lg transition-colors ${
                    areProcessSummariesExpanded
                      ? 'bg-surface-raised text-primary'
                      : 'text-secondary hover:bg-surface-raised hover:text-foreground'
                  }`}
                  title={i18nService.t(
                    areProcessSummariesExpanded
                      ? 'coworkCollapseAllProcessDetails'
                      : 'coworkExpandAllProcessDetails',
                  )}
                  aria-label={i18nService.t(
                    areProcessSummariesExpanded
                      ? 'coworkCollapseAllProcessDetails'
                      : 'coworkExpandAllProcessDetails',
                  )}
                  aria-pressed={areProcessSummariesExpanded}
                >
                  <BrainIcon className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onMouseDown={event => event.stopPropagation()}
                  onClick={event => {
                    event.stopPropagation();
                    setIsSessionSearchOpen(open => !open);
                  }}
                  className={`inline-flex h-7 w-8 items-center justify-center rounded-lg transition-colors ${
                    isSessionSearchOpen
                      ? 'text-primary hover:bg-surface-raised'
                      : 'text-secondary hover:bg-surface-raised hover:text-foreground'
                  }`}
                  title={i18nService.t('coworkSearchInSession')}
                  aria-label={i18nService.t('coworkSearchInSession')}
                >
                  <SearchIcon className="h-4 w-4" />
                </button>
                <AppPluginSlot slot="chat.action" context={{ session: currentSession }} />
                <div>
                  <button
                    ref={summaryToggleRef}
                    type="button"
                    onMouseDown={event => event.stopPropagation()}
                    onClick={event => {
                      event.stopPropagation();
                      if (!summaryVisibility.visible)
                        chatWrapperRef.current?.refreshSummaryResources();
                      summaryVisibility.toggle();
                    }}
                    className={`relative inline-flex h-7 w-8 items-center justify-center rounded-lg transition-colors ${
                      summaryVisibility.visible
                        ? 'bg-surface-raised text-primary'
                        : 'text-secondary hover:bg-surface-raised hover:text-foreground'
                    }`}
                    title={i18nService.t('coworkSummaryTitle')}
                    aria-label={i18nService.t('coworkSummaryTitle')}
                    aria-expanded={summaryVisibility.visible}
                    aria-controls="cowork-session-summary"
                  >
                    <AdjustmentsHorizontalIcon className="h-[18px] w-[18px]" />
                  </button>
                  <SessionSummaryPanel
                    sessionId={currentSession.id}
                    visible={summaryVisibility.visible}
                    anchorRef={summaryToggleRef}
                    objective={summaryObjective}
                    progress={
                      progressCard
                        ? {
                            card: progressCard,
                            runState: progressCardRunState,
                            onRefresh: () =>
                              chatWrapperRef.current?.refreshProgressCard() ??
                              Promise.resolve(false),
                          }
                        : undefined
                    }
                    tasks={subtasks}
                    subtaskReadError={subtaskReadError}
                    resources={currentSummaryResources}
                    pluginEntries={
                      <AppPluginSlot
                        slot="session.summary"
                        context={{ session: currentSession, onClose: summaryVisibility.close }}
                      />
                    }
                    onClose={summaryVisibility.close}
                    onOpenSubagents={() => {
                      summaryVisibility.close();
                      setIsSubagentsTabOpen(true);
                      setPreferredDisplayTabId(SUBAGENTS_DISPLAY_TAB_ID);
                      setIsWorkspaceFilesOpen(false);
                      openDisplayPanel();
                    }}
                    onOpenResource={handleOpenSummaryResource}
                    onOpenResourceList={handleOpenSummaryResourceList}
                  />
                  <OwnerDocumentContext.Provider
                    value={subagentsPortalTarget?.ownerDocument ?? document}
                  >
                    <SubtaskListPanel
                      sessionId={currentSession.id}
                      embedded
                      portalTarget={subagentsPortalTarget}
                      initialDispatchPending={initialDispatchPendingSessionId === currentSession.id}
                      summaryVisible={summaryVisibility.visible}
                      isOpen={
                        isSubagentsTabOpen &&
                        activeDisplayTabId === SUBAGENTS_DISPLAY_TAB_ID &&
                        isWorkspaceVisible
                      }
                      parentRunning={currentSessionRuntimeRunning}
                      onClose={() => {
                        setIsSubagentsTabOpen(false);
                        selectAdjacentDisplayTabAfterClose(SUBAGENTS_DISPLAY_TAB_ID);
                      }}
                      onOpenSubtask={openSubtask}
                      onSubtasksChange={handleSubtasksChange}
                      onLoadErrorChange={handleSubtaskLoadErrorChange}
                    />
                  </OwnerDocumentContext.Provider>
                </div>
                {(!isDisplayPanelOpen || isWorkspaceDetached) && (
                  <NewDisplayTabButton
                    buttonRef={displayPanelToggleRef}
                    boxedIcon
                    detached={isWorkspaceDetached}
                    onCreateTab={openDisplayPanel}
                  />
                )}
              </div>
              {isSessionSearchOpen && (
                <div
                  ref={sessionSearchPanelRef}
                  className="non-draggable absolute right-2 top-full z-40 mt-2 flex w-max max-w-[calc(100%-1rem)] flex-wrap items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 shadow-popover"
                >
                  <div className="flex min-w-0 flex-[1_1_13rem] items-center gap-1">
                    <SearchIcon className="h-4 w-4 shrink-0 text-muted" />
                    <input
                      ref={sessionSearchInputRef}
                      value={sessionSearchQuery}
                      onChange={event => {
                        setSessionSearchQuery(event.target.value);
                        setSessionSearchActiveIndex(-1);
                      }}
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          navigateSessionSearch(event.shiftKey ? -1 : 1);
                        }
                      }}
                      className="h-7 min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted focus:outline-none"
                      placeholder={i18nService.t('coworkSearchInSessionPlaceholder')}
                    />
                  </div>
                  <label className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-secondary hover:bg-surface-raised">
                    <input
                      type="checkbox"
                      checked={sessionSearchIgnoreCase}
                      onChange={event => {
                        setSessionSearchIgnoreCase(event.target.checked);
                        setSessionSearchActiveIndex(-1);
                      }}
                      className="h-3.5 w-3.5 rounded border-border accent-primary"
                    />
                    <span className="whitespace-nowrap">{i18nService.t('ignoreCase')}</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => navigateSessionSearch(-1)}
                    disabled={sessionSearchMatchCount === 0}
                    className="h-7 whitespace-nowrap rounded-md px-2 text-xs text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-secondary"
                  >
                    {i18nService.t('previous')}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateSessionSearch(1)}
                    disabled={sessionSearchMatchCount === 0}
                    className="h-7 whitespace-nowrap rounded-md px-2 text-xs text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-secondary"
                  >
                    {i18nService.t('next')}
                  </button>
                  <span className="min-w-[88px] text-center text-xs tabular-nums text-muted">
                    {sessionSearchMatchCountText}
                  </span>
                </div>
              )}
            </div>
            {/* Messages */}
            <RestoredHistoryNotice binding={currentSession.historyBinding} />
            <JustDoChatWrapper
              key="chat-controller"
              inputAdmissionOwner={pendingMessageSubmissionsRef.current}
              onMcpAppMenuChange={setMcpAppMenu}
              onSummaryResourcesChange={setSummaryResources}
              ref={chatWrapperRef}
              mcpAppFilePath={activeFilePreview?.filePath}
              onNewMcpAppDraft={async (text, content) => {
                const sessionId = currentSessionIdRef.current;
                const isCurrent = () =>
                  currentSessionIdRef.current === sessionId &&
                  !store.getState().cowork.currentSession?.external?.readOnly;
                if (!onNewChat || !sessionId || !isCurrent() || !text.trim() || text.length > 4000)
                  return false;
                const attachments = await saveAppMessageAttachments(
                  content,
                  currentSessionFolderPath,
                  isCurrent,
                );
                if (!isCurrent()) return false;
                const previous = store.getState().cowork.draftPrompts.__home__ ?? '';
                dispatch(
                  setDraftPrompt({
                    sessionId: '__home__',
                    draft: previous ? `${previous}\n\n${text}` : text,
                  }),
                );
                const existing = store.getState().cowork.draftAttachments.__home__ ?? [];
                dispatch(
                  setDraftAttachments({
                    draftKey: '__home__',
                    attachments: [...existing, ...attachments],
                  }),
                );
                onNewChat();
                return true;
              }}
              onOpenMcpAppFile={async file => {
                const sessionId = currentSessionIdRef.current;
                if (!sessionId || sessionId !== currentSession.id) return false;
                if (file.managed) return openManagedFilePreview({
                  filePath: file.path,
                  managed: file.managed,
                  signal: file.signal,
                  sessionId,
                  isCurrent: () => currentSessionIdRef.current === sessionId && file.isCurrent(),
                });
                if (file.preview) return openResourceFilePreview({
                  preview: file.preview,
                  sessionId,
                  isCurrent: () => currentSessionIdRef.current === sessionId && file.isCurrent(),
                });
                window.dispatchEvent(
                  new CustomEvent('cowork:preview-file', {
                    detail: {
                      filePath: file.path,
                      workingDirectory: currentSessionFolderPath,
                      currentSessionOnly: true,
                      isCurrent: () => currentSessionIdRef.current === sessionId,
                    },
                  }),
                );
                return true;
              }}
              onWidgetLink={(sessionKey, url) => {
                if (
                  currentSessionIdRef.current !== currentSession.id ||
                  currentGatewaySessionKeyRef.current !== sessionKey ||
                  !isWebBrowserLink(url)
                )
                  return;
                handleCreateBrowserTab(url);
                if (isWorkspaceDetached) window.electron.workspaceWindow?.focus();
              }}
              onWidgetDraft={
                sessionTranscriptMutation === null && !currentSession.external?.readOnly
                  ? (sessionKey, text) => {
                      const active = store.getState().cowork.currentSession;
                      if (
                        !active ||
                        active.id !== currentSessionIdRef.current ||
                        sessionKey !== currentGatewaySessionKeyRef.current ||
                        !text.trim() ||
                        text.length > 4000 ||
                        /^\s*[!/]/.test(text)
                      )
                        return false;
                      const composer = promptInputRef.current;
                      if (composer) {
                        composer.appendValue(text);
                      } else {
                        const previous = store.getState().cowork.draftPrompts[active.id] ?? '';
                        const draft = previous ? `${previous}\n\n${text}` : text;
                        dispatch(setDraftPrompt({ sessionId: active.id, draft }));
                      }
                      return true;
                    }
                  : undefined
              }
              onMessageQuote={
                sessionTranscriptMutation === null && !currentSession.external?.readOnly
                  ? handleMessageQuote
                  : undefined
              }
              onHistoryReadyChange={handleHistoryReadyChange}
              className="flex-1 min-h-0"
              assistantName={assistantName}
              workingDirectory={currentSessionFolderPath}
              searchQuery={isSessionSearchOpen ? sessionSearchQuery : ''}
              searchCaseSensitive={!sessionSearchIgnoreCase}
              searchNavigationToken={sessionSearchNavigation.token}
              searchNavigationDirection={sessionSearchNavigation.direction}
              processSummariesExpanded={areProcessSummariesExpanded}
              onSearchMatchCountChange={handleSessionSearchMatchCountChange}
              onActivityChange={onActivityChange}
              onQueuedInputsChange={setQueuedInputs}
              onContextUsageChange={setContextUsage}
              onProgressCardChange={setProgressCardState}
              onSideChatResult={handleSideChatResult}
              onSideChatStream={handleSideChatStream}
              onSessionKeyChange={sessionKey =>
                setReportedGatewaySessionKey({ sessionId: currentSession.id, sessionKey })
              }
              onLastUserMessageAction={
                sessionTranscriptMutation === null &&
                !(goalPresence.sessionId === currentSession.id && goalPresence.hasGoal)
                  ? handleLastUserMessageAction
                  : undefined
              }
              onAssistantMessageFork={
                sessionTranscriptMutation === null &&
                !currentSession.executionSelection &&
                (!currentSession.nativeSessionKey || !!currentSession.historyBinding) &&
                !currentSessionRuntimeRunning &&
                !currentSession.id.startsWith('temp-')
                  ? handleAssistantMessageFork
                  : undefined
              }
              runTimings={sessionRunTimings[currentSession.id] ?? []}
            />
            {/* Input */}
            <div className="cowork-composer-viewport shrink-0 pb-4 pt-2">
              <div className="cowork-content-width mx-auto min-w-0 space-y-1.5">
                {!currentSession.external?.readOnly && (
                  <CoworkPet
                    key={currentSession.id}
                    running={isCoworkRunActive(currentSessionRuntimeRunning, goalRunProgress)}
                    waiting={
                      isQuestionInputBlocked ||
                      Boolean(visiblePlanInteraction && !planPreviewReadOnly)
                    }
                    latestRun={currentSessionRunTimings[currentSessionRunTimings.length - 1]}
                  />
                )}
                {currentSession.branchCreationPending || currentSession.external?.readOnly ? (
                  <div className="rounded-xl border border-border bg-surface-raised px-4 py-3 text-center text-xs leading-5 text-secondary">
                    {i18nService.t(
                      currentSession.branchCreationPending
                        ? 'coworkBranchCreationPending'
                        : currentSession.external?.origin === ExternalSessionSource.Cli
                          ? 'agentCliSessionReadOnly'
                          : 'externalClientSessionReadOnly',
                    )}
                  </div>
                ) : (
                  <div className="relative isolate rounded-2xl">
                    {queuedInputs?.sessionKey === currentGatewaySessionKey && (
                      <QueuedInputCards
                        key={currentSession.id}
                        items={queuedInputs.items}
                        workingDirectory={currentSessionFolderPath}
                        getDetail={inputId =>
                          chatWrapperRef.current?.getQueuedInputDetail(
                            inputId,
                            queuedInputs.sessionKey,
                          ) ?? null
                        }
                        onSteer={(inputId, restore) => runQueuedInputAction((chat, sessionKey, assertCurrent) =>
                          chat.steerQueuedInput(inputId, sessionKey, nativeForegroundRunId, restore, assertCurrent)
                        )}
                        onEdit={async (inputId, action) => {
                          if (action.kind === 'cancel' &&
                              chatWrapperRef.current?.closeQueuedInputEdit(inputId, queuedInputs.sessionKey)) return;
                          await runQueuedInputAction((chat, sessionKey, assertCurrent) =>
                            chat.editQueuedInput(
                              inputId, sessionKey, action, permission => assertCurrent(permission, 'prepare'),
                              executionRuntimeId,
                            )
                          );
                        }}
                        getEditText={inputId =>
                          chatWrapperRef.current?.getQueuedInputEditText(inputId, queuedInputs.sessionKey)
                        }
                        onEditTextChange={(inputId, text) =>
                          chatWrapperRef.current?.updateQueuedInputEditText(inputId, queuedInputs.sessionKey, text)
                        }
                        hasActiveRun={nativeForegroundRunId !== null && pendingPlanSessionId !== currentSession.id}
                        onWithdraw={async inputId => {
                          const chat = chatWrapperRef.current;
                          if (!chat) throw new Error(i18nService.t('coworkQueueUnavailable'));
                          await chat.withdrawQueuedInput(inputId, queuedInputs.sessionKey);
                        }}
                      />
                    )}
                    <div className={`${COMPOSER_FRAME_CLASS} relative z-10`}>
                      <CoworkPromptInput
                        ref={promptInputRef}
                        onSubmit={handleSendMessage}
                        onQueue={handleQueueMessage}
                        onStop={handleStopSession}
                        stopOperationKey={getSessionStopOperationKey(
                          currentSession.id,
                          pendingStartRef.current,
                        )}
                        isStreaming={currentSessionMainRunning || nativeForegroundRunId !== null}
                        automaticRetryActive={automaticErrorRetryActive}
                        allowDraftWhileDisabled={!isEngineReady}
                        disabledMessage={engineUnavailableMessage}
                        disabled={
                          !isEngineReady ||
                          isQuestionInputBlocked ||
                          !historyReadiness?.ready ||
                          historyReadiness.sessionKey !== currentGatewaySessionKey ||
                          currentSessionAgent?.enabled === false
                        }
                        placeholder={i18nService.t(
                          currentSessionAgent?.enabled === false
                            ? 'agentUnavailable'
                            : 'coworkContinuePlaceholder',
                        )}
                        size="large"
                        showModelSelector={true}
                        sessionId={currentSession.id}
                        workingDirectory={currentSessionFolderPath}
                        modelAgentId={currentSession.agentId}
                        slashCommandSessionKey={currentGatewaySessionKey ?? undefined}
                        sessionModelRef={currentSession.modelRef}
                        contextUsage={contextUsage}
                        initialGoalObjective={initialGoalObjective}
                        goalRunProgress={goalRunProgress}
                        onGoalResumeAccepted={handleGoalResumeAccepted}
                        onGoalPresenceChange={handleGoalPresenceChange}
                      />
                    </div>
                    {isQuestionInputBlocked && (
                      <div
                        className="mt-2 flex items-center justify-center text-center"
                        role="status"
                        aria-live="polite"
                      >
                        <span className="rounded-full border border-border bg-surface/95 px-3 py-1.5 text-xs font-medium text-secondary shadow-subtle">
                          {inputBlockedMessage ?? i18nService.t('coworkQuestionInputBlocked')}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                <p className="px-1 text-center text-[11px] font-light leading-4 text-muted">
                  {i18nService.t('aiGeneratedDisclaimer')}
                </p>
              </div>
              <div className="cowork-composer-scrollbar-gutter" aria-hidden="true" />
            </div>
          </div>
          {(isDisplayPanelOpen ||
            isWorkspaceDetached ||
            hasBrowserPanelOpened ||
            displayTabs.length > 0 ||
            hasRetainedRuntimePanels) && (
            <CoworkDisplayPanel
              browserSessionKey={displaySessionKey}
              key="cowork-display-panel"
              activeTabId={activeDisplayTabId ?? ''}
              referenceContent={
                mcpAppReferences.panel(activeDisplayTabId) ??
                widgetReferences.panel(activeDisplayTabId) ??
                webpageReferences.panel(activeDisplayTabId)
              }
              isOpen={isDisplayPanelOpen}
              onClose={closeDisplayPanel}
              width={browserPanelWidth}
              onWidthChange={width =>
                setSessionField(displaySessionKey, 'browserPanelWidth', width)
              }
              showEmptyState={
                displayTabs.length === 0 || activeDisplayTabId === WORKSPACE_FILES_DISPLAY_TAB_ID
              }
              tabs={sortDisplayTabs(displayTabs)}
              fileAppCatalog={
                mcpAppMenu?.sessionId === currentSession.id ? mcpAppMenu.fileCatalog : undefined
              }
              workspacePath={currentSessionFolderPath ?? undefined}
              fileContextPath={activeFilePreview?.filePath ?? activeUnsupportedFilePath}
              emptyState={
                isWorkspaceFilesOpen ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 bg-background p-6 text-center">
                    <FolderIcon className="h-7 w-7 text-muted" />
                    <div className="text-sm font-semibold text-foreground">
                      {i18nService.t('coworkWorkspaceFilesOpenTitle')}
                    </div>
                    <div className="text-xs text-secondary">
                      {i18nService.t('coworkWorkspaceFilesOpenDescription')}
                    </div>
                  </div>
                ) : (
                  renderDisplayLauncher()
                )
              }
              sidePanel={
                currentSessionFolderPath && !currentSession.id.startsWith('temp-') ? (
                  <WorkspaceFilesPanel
                    key={`${currentSession.id}:${currentSessionFolderPath}`}
                    onBeforeMutation={prepareWorkspaceFileMutation}
                    isVisible={isWorkspaceVisible && isWorkspaceFilesOpen}
                    reveal={filesReveal?.cwd === currentSessionFolderPath ? filesReveal : undefined}
                    activeFilePath={activeFilePreview?.filePath ?? activeUnsupportedFilePath}
                    sessionId={currentSession.id}
                    onOpenFile={(filePath, appHandlerId) => {
                      window.dispatchEvent(
                        new CustomEvent('cowork:preview-file', {
                          detail: {
                            filePath,
                            appHandlerId,
                            keepWorkspaceFilesOpen: true,
                            workingDirectory: currentSessionFolderPath,
                          },
                        }),
                      );
                    }}
                  />
                ) : undefined
              }
              sidePanelVisible={isWorkspaceFilesOpen}
              onSidePanelToggle={() => setIsWorkspaceFilesOpen(open => !open)}
              onSidePanelClose={() => setIsWorkspaceFilesOpen(false)}
              actions={
                <NewDisplayTabButton
                  disabled={currentSession.id.startsWith('temp-')}
                  capacityReached={browserTabs.length >= maximumBrowserTabs}
                  onCreateTab={() => handleCreateBrowserTab()}
                />
              }
            >
              {/* Keep this first in both layouts: moving an iframe ancestor resets its document. */}
              <div key="mcp-app-panels" className="contents">
                {mcpAppTabs.panels(activeDisplayTabId)}
              </div>
              {/* Keep live browser and terminal ancestors in the same slot across layouts. */}
              <div key="retained-runtime-panels" className="contents">
                {retainedRuntimePanels}
              </div>
              {isReviewOpen && (
                <SessionReviewPanel
                  key={currentSession.id}
                  sessionId={currentSession.id}
                  visible={isWorkspaceVisible && activeDisplayTabId === REVIEW_TAB_ID}
                  running={currentSessionRuntimeRunning}
                  focusPath={reviewFocusPath}
                  focusVersion={reviewFocusVersion}
                  onOpenFile={(filePath, relative, reveal) => {
                    if (reveal) {
                      setFilesReveal({ cwd: currentSessionFolderPath, relativePath: relative });
                      setIsWorkspaceFilesOpen(true);
                    } else
                      window.dispatchEvent(
                        new CustomEvent('cowork:preview-file', {
                          detail: { filePath, workingDirectory: currentSessionFolderPath },
                        }),
                      );
                  }}
                />
              )}
              {isSubagentsTabOpen && (
                <div
                  key={`subagents:${currentSession.id}`}
                  ref={setSubagentsPortalTarget}
                  className="absolute inset-0"
                  hidden={activeDisplayTabId !== SUBAGENTS_DISPLAY_TAB_ID}
                />
              )}
              {summaryResourceTabs.map(kind => (
                <div
                  key={`${currentSession.id}:${kind}`}
                  className="absolute inset-0"
                  hidden={activeDisplayTabId !== SUMMARY_RESOURCE_DISPLAY_TAB_IDS[kind]}
                >
                  <SessionSummaryResourceList
                    kind={kind}
                    resources={currentSummaryResources}
                    onOpenResource={handleOpenSummaryResource}
                  />
                </div>
              ))}
              {recordingReviewTabs.panels(activeDisplayTabId)}
              {appWorkspace.views.map(view => (
                <div
                  key={`${view.pluginId}:${view.epoch}:${view.id}`}
                  className="absolute inset-0"
                  hidden={activeDisplayTabId !== view.tabId}
                >
                  <AppPluginSlot
                    slot="workspace.tab"
                    pluginId={view.pluginId}
                    contributionId={view.id}
                    context={{
                      session: currentSession,
                      selection: view.selection,
                      selectionRevision: view.selectionRevision,
                      active: activeDisplayTabId === view.tabId && isWorkspaceVisible,
                      draft: {
                        focus: () => requestAnimationFrame(() => promptInputRef.current?.focus()),
                        append: text =>
                          window.dispatchEvent(
                            new CustomEvent('cowork:append-draft', {
                              detail: { sessionId: currentSession.id, text },
                            }),
                          ),
                      },
                      onOpenSubtask: openSubtask,
                      submitUserTurn: {
                        assertReady: () => {
                          if (
                            currentSessionIdRef.current !== currentSession.id ||
                            currentGatewaySessionKeyRef.current !== currentGatewaySessionKey ||
                            currentSession.external ||
                            currentSessionRuntimeRunningRef.current ||
                            goalPresence.sessionId !== currentSession.id ||
                            !goalPresence.ready ||
                            goalPresence.hasGoal ||
                            hasPendingMessageSubmission(currentSession.id) ||
                            chatWrapperRef.current?.hasUnconfirmedQueuedInput()
                          )
                            throw new Error('appPluginSubmitUnavailable');
                        },
                        supportsImages: () => promptInputRef.current?.supportsImages() === true,
                        send: input =>
                          handleSendMessage(input.display, input.attachments, input.gateway, {
                            clientTurnId: input.clientTurnId,
                            interpretSlashCommands: false,
                            assertCurrent: input.assertCurrent,
                          }),
                        outcomeUnknown: () =>
                          pendingMessageSubmissionsRef.current.get(currentSession.id)?.unknown ===
                          true,
                      },
                    }}
                  />
                </div>
              ))}
              <SubagentMessageDrawer
                parentSessionId={selectedSubagent?.parentSessionId ?? currentSession.id}
                subagent={selectedSubagent}
                onClose={() => {
                  setSelectedSubagent(null);
                  selectAdjacentDisplayTabAfterClose(SUBAGENT_DISPLAY_TAB_ID);
                }}
                embedded
                isObscured={activeDisplayTabId !== SUBAGENT_DISPLAY_TAB_ID}
              />
              {filePreviews.map(preview => (
                <FilePreviewDrawer
                  key={fileDisplayTabId(preview.filePath)}
                  ref={drawer => {
                    const tabId = fileDisplayTabId(preview.filePath);
                    if (drawer) filePreviewDrawerRefs.current.set(tabId, drawer);
                    else filePreviewDrawerRefs.current.delete(tabId);
                  }}
                  preview={preview}
                  onClose={() => void closeFilePreview(preview.filePath)}
                  isObscured={
                    !isWorkspaceVisible || activeFilePreview?.filePath !== preview.filePath
                  }
                  embedded
                />
              ))}
              {unsupportedFilePreviews.map(filePath => (
                <UnsupportedFilePreview
                  key={fileDisplayTabId(filePath)}
                  filePath={filePath}
                  onClose={() => closeUnsupportedFilePreview(filePath)}
                  isObscured={activeUnsupportedFilePath !== filePath}
                />
              ))}
              {visiblePlanInteraction && (
                <PlanApprovalDrawer
                  key={`${visiblePlanInteraction.requestId}:${planPreviewReadOnly ? 'readonly' : 'approval'}`}
                  interaction={visiblePlanInteraction}
                  onRespond={planPreviewReadOnly ? undefined : handlePlanRespond}
                  readOnly={planPreviewReadOnly}
                  onClose={
                    planPreviewReadOnly
                      ? () => {
                          dispatchPlanPreview({ type: 'closed' });
                          selectAdjacentDisplayTabAfterClose(PLAN_DISPLAY_TAB_ID);
                        }
                      : undefined
                  }
                  embedded
                  isObscured={activeDisplayTabId !== PLAN_DISPLAY_TAB_ID}
                />
              )}
              {activeSideChatTab && (
                <SideChatPanel
                  key={activeSideChatTab.id}
                  assistantName={assistantName}
                  disabled={!isEngineReady}
                  draftKey={activeSideChatTab.id}
                  messages={activeSideChatTab.messages}
                  modelAgentId={currentSession.agentId}
                  onSubmit={question =>
                    handleSendSideChat(activeSideChatTab.id, question, currentSession.modelRef)
                  }
                  sessionId={activeSideChatTab.sessionId}
                  sessionModelRef={currentSession.modelRef}
                  workingDirectory={currentSessionFolderPath}
                />
              )}
            </CoworkDisplayPanel>
          )}
          {summaryMediaPreview?.scope === summaryNavigationScope.current && (
            <SummaryMediaPreview
              source={summaryMediaPreview.source}
              onClose={() => setSummaryMediaPreview(null)}
            />
          )}
          {pendingMessageHistoryAction && (
            <Modal
              onClose={() => setPendingMessageHistoryAction(null)}
              className="mx-4 w-full max-w-md overflow-hidden rounded-2xl bg-surface shadow-xl"
            >
              <div className="px-5 py-4">
                <h2 className="text-base font-semibold text-foreground">
                  {i18nService.t(
                    pendingMessageHistoryAction.action === 'edit'
                      ? 'coworkEditLastMessageConfirmTitle'
                      : 'coworkWithdrawLastMessageConfirmTitle',
                  )}
                </h2>
                <p className="mt-3 text-sm leading-6 text-secondary">
                  {i18nService.t(pendingMessageHistoryAction.confirmationKey)}
                </p>
              </div>
              <div className="flex items-center justify-end gap-3 border-t border-border px-5 py-4">
                <button
                  type="button"
                  onClick={() => setPendingMessageHistoryAction(null)}
                  className="rounded-lg px-4 py-2 text-sm font-medium text-secondary transition-colors hover:bg-surface-raised"
                >
                  {i18nService.t('cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const pending = pendingMessageHistoryAction;
                    setPendingMessageHistoryAction(null);
                    void performLastUserMessageAction(pending);
                  }}
                  className={`rounded-lg px-4 py-2 text-sm font-medium text-white transition-colors ${
                    pendingMessageHistoryAction.action === 'withdraw'
                      ? 'bg-red-500 hover:bg-red-600'
                      : 'bg-primary hover:opacity-90'
                  }`}
                >
                  {i18nService.t('confirm')}
                </button>
              </div>
            </Modal>
          )}
        </div>
      </div>,
    );
  }

  const homeDisplayTabs: CoworkDisplayTab[] = [
    ...recordingReviewTabs.tabs,
    ...mcpAppTabs.tabs,
    ...mcpAppReferences.tabs,
    ...widgetReferences.tabs,
    ...webpageReferences.tabs,
    ...(isBrowserPanelOpen
      ? browserTabs.map(tab => ({
          id: browserDisplayTabId(tab.targetId),
          label: getBrowserTabDisplayTitle(tab),
          icon: <BrowserTabIcon faviconUrl={tab.faviconUrl} />,
          onSelect: () => handleBrowserTargetChange(tab.targetId),
          onClose: () => browserPanelRefs.current.get(displaySessionKey)?.closeTab(tab.targetId),
          onContextMenu: (
            { x, y }: { x: number; y: number },
            closeActions: CoworkDisplayTabCloseActions,
          ) =>
            browserPanelRefs.current
              .get(displaySessionKey)
              ?.openTabContextMenu(tab.targetId, x, y, closeActions),
        }))
      : []),
    ...terminalTabs.map(tab => ({
      id: tab.id,
      label: tab.label,
      icon: <CommandLineIcon className="h-4 w-4" />,
      onSelect: () => setPreferredDisplayTabId(tab.id),
      onClose: () => closeTerminalTab(tab.id),
      contextMenuItems: [
        {
          id: 'open-system-terminal',
          label: getSystemTerminalLabel(),
          icon: <ArrowTopRightOnSquareIcon className="h-4 w-4 shrink-0" />,
          onSelect: () => handleOpenSystemTerminal(tab.cwd),
        },
      ],
    })),
    ...workspaceFilesDisplayTabs,
    ...filePreviews.map(preview => ({
      id: fileDisplayTabId(preview.filePath),
      label:
        preview.kind === 'image'
          ? preview.label || i18nService.t('coworkImagePreviewTitle')
          : preview.filePath.split(/[\\/]/).pop() || preview.filePath,
      icon:
        preview.kind === 'image' && /^(?:https?:|image:)/i.test(preview.filePath) ? (
          <PhotoIcon className="h-4 w-4" />
        ) : (
          <WorkspaceFileIcon fileName={getLastPathSegment(preview.filePath)} />
        ),
      onSelect: () => setPreferredDisplayTabId(fileDisplayTabId(preview.filePath)),
      onClose: () => closeFilePreview(preview.filePath),
    })),
    ...unsupportedFilePreviews.map(filePath => ({
      id: fileDisplayTabId(filePath),
      label: filePath.split(/[\\/]/).pop() || filePath,
      icon: <WorkspaceFileIcon fileName={getLastPathSegment(filePath)} />,
      onSelect: () => setPreferredDisplayTabId(fileDisplayTabId(filePath)),
      onClose: () => closeUnsupportedFilePreview(filePath),
    })),
  ];

  // Home view - no current session
  return withMessageFileLinks(
    renderCoworkHomeWorkspace({
      chatPaneRef: bindChatContentWidth,
      chatController:
        chatWrapperRef.current &&
        (mcpAppTabs.hasRetainedPanels ||
          mcpAppReferences.hasRetainedPanels ||
          widgetReferences.hasRetainedPanels ||
          webpageReferences.hasRetainedPanels) ? (
          <JustDoChatWrapper
            key="chat-controller"
            ref={chatWrapperRef}
            className="hidden"
            inputAdmissionOwner={pendingMessageSubmissionsRef.current}
          />
        ) : undefined,
      mcpAppMenu: homeApps.menu,
      maximumBrowserTabs,
      homeConversationHeader,
      greetingKey,
      promptInputRef,
      worktreeInitialCommitDialog,
      worktreePreparing,
      handleStartSession,
      handleStopSession,
      isStreaming,
      isEngineReady,
      engineUnavailableMessage,
      config,
      isDisplayPanelOpen,
      isWorkspaceDetached,
      hasBrowserPanelOpened,
      terminalTabs,
      filePreviews,
      unsupportedFilePreviews,
      recordingReviewTabs,
      mcpAppTabs,
      hasRetainedRuntimePanels,
      activeDisplayTabId,
      closeDisplayPanel,
      browserPanelWidth,
      setSessionField,
      displaySessionKey,
      homeDisplayTabs: sortDisplayTabs(homeDisplayTabs),
      isWorkspaceFilesOpen,
      browserTabs,
      handleCreateBrowserTab,
      handleCreateTerminalTab,
      homeWorkspaceFolderPath,
      handleOpenWorkspaceFiles,
      terminalWorkingDirectory,
      activeFilePreview,
      activeUnsupportedFilePath,
      retainedRuntimePanels,
      filePreviewDrawerRefs,
      closeFilePreview,
      closeUnsupportedFilePreview,
      prepareWorkspaceFileMutation,
    }),
  );
});

CoworkView.displayName = 'CoworkView';

export default CoworkView;
