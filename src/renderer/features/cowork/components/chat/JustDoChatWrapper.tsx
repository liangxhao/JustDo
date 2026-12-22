/**
 * JustDoChatWrapper — React component that manages the <justdo-chat> Lit element.
 *
 * Creates a ChatController that connects directly to the OpenClaw gateway
 * (same approach as the webchat). Passes the controller to the Lit element.
 *
 * This replaces the Redux → CoworkMessage → gateway conversion approach
 * with a direct gateway connection, identical to OpenClaw's webchat.
 */
import {
  readSessionExportMcpAppBranding,
  type SessionExportMcpAppBranding,
} from '@shared/cowork/sessionExportMcpAppBranding';
import type { SessionRunTiming } from '@shared/cowork/sessionRun';
import { isChatSendStopReceipt } from '@shared/openclaw/chatSendReceipt';
import type { ProgressCardViewState } from '@shared/openclaw/progressCard';
import { McpAppMethod } from '@shared/plugins/mcpApps';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useSelector } from 'react-redux';

import { useEngineReadiness } from '@/app/shell/startup/routing/useEngineReadiness';
import ChatMessageDisplay from '@/features/cowork/components/chat/ChatMessageDisplay';
import {
  selectCurrentSession,
  selectCurrentSessionExecutionStart,
  selectCurrentSessionSubagentActivity,
} from '@/features/cowork/coworkSelectors';
import type { CoworkAttachmentPayload, CoworkSession } from '@/features/cowork/coworkTypes';
import { subscribeRealtimeVoiceTimeline } from '@/features/speech/realtime/realtimeVoiceEvents';
import type { JustDoChatElement } from '@/libs/openclaw-chat/components/justdo-chat';
import type { McpAppViewContext } from '@/libs/openclaw-chat/components/mcp-app/view';
import { registerSendMotion, type SendMotionOrigin } from '@/libs/openclaw-chat/components/message/send-motion';
import {
  NATIVE_WIDGET_DRAFT_EVENT,
  type NativeWidgetContext,
} from '@/libs/openclaw-chat/components/native-widget/host';
import { NativeWidgetView } from '@/libs/openclaw-chat/components/native-widget/view';
import {
  type ChatContextUsageSnapshot,
  ChatController,
  type RewindEditorDraft,
} from '@/libs/openclaw-chat/gateway/chat-controller';
import type { GatewayClient } from '@/libs/openclaw-chat/gateway/client';
import { ChatSummaryResourceObserver } from '@/libs/openclaw-chat/gateway/history/chat-summary-resources';
import {
  type QueuedInputDetail,
  queuedInputDetail,
  type QueuedInputSnapshot,
  queuedInputSnapshot,
} from '@/libs/openclaw-chat/gateway/input/chat-pending-inputs';
import {
  bindChatInputAdmissionOwner,
  rememberDirectInput,
  type RetainedDirectInput,
} from '@/libs/openclaw-chat/gateway/input/chat-queued-input';
import type {
  QueuedInputActionGuard, QueuedInputEditAction,
} from '@/libs/openclaw-chat/gateway/input/chat-queued-input-steering';
import { dispatchInitialTurn } from '@/libs/openclaw-chat/gateway/input/initial-turn-dispatch';
import {
  createSessionCompanionConnection,
  type SessionCompanionConnection,
} from '@/libs/openclaw-chat/gateway/session-companion';
import {
  resolveSummaryArtifactResource,
  resolveSummaryAttachment,
  type SessionSummaryResources,
  type SummaryResource,
  type SummaryResourceTarget,
} from '@/libs/openclaw-chat/model/timeline/session-summary-resources';
import type { GatewayMessage, UserMessageHistoryAction } from '@/libs/openclaw-chat/types';
import { i18nService } from '@/services/i18n';
import LoadingDots from '@/shared/components/ui/LoadingDots';

import type { MessageQuoteHandler } from '../composer/draft/messageQuote';
import { type McpAppComposerMenu, McpAppsControls } from '../mcpApps/McpAppsControls';


const DEBUG_CHAT_WRAPPER =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_DEBUG_CHAT_WRAPPER === 'true';

function debugLog(...args: unknown[]): void {
  if (DEBUG_CHAT_WRAPPER) {
    console.debug(...args);
  }
}

interface JustDoChatWrapperProps {
  onWidgetDraft?: (sessionKey: string, text: string) => void | boolean;
  onWidgetLink?: (sessionKey: string, url: string) => void;
  onOpenMcpAppFile?: McpAppViewContext['openFile'];
  mcpAppFilePath?: string;
  onNewMcpAppDraft?: (text: string, content: unknown[]) => Promise<boolean>;
  onMcpAppMenuChange?: (menu: McpAppComposerMenu) => void;
  className?: string;
  assistantName?: string;
  workingDirectory?: string;
  inputAdmissionOwner?: object;
  searchQuery?: string;
  searchCaseSensitive?: boolean;
  searchNavigationToken?: number;
  searchNavigationDirection?: 1 | -1;
  processSummariesExpanded?: boolean;
  onSearchMatchCountChange?: (total: number, index: number) => void;
  onActivityChange?: (isCompacting: boolean, sessionKey: string, nativeForegroundRunId: string | null) => void;
  onQueuedInputsChange?: (snapshot: QueuedInputSnapshot | null) => void;
  onContextUsageChange?: (usage: ChatContextUsageSnapshot | null) => void;
  onProgressCardChange?: (state: ProgressCardViewState | null) => void;
  onSummaryResourcesChange?: (state: SessionSummaryResources | null) => void;
  onHistoryReadyChange?: (sessionKey: string, ready: boolean) => void;
  onSessionKeyChange?: (sessionKey: string) => void;
  runTimings?: SessionRunTiming[];
  onLastUserMessageAction?: (
    action: UserMessageHistoryAction,
    entryId: string,
    editedText?: string,
  ) => boolean | Promise<boolean>;
  onMessageQuote?: MessageQuoteHandler;
  onAssistantMessageFork?: (entryId: string) => boolean | Promise<boolean>;
  onSideChatConnectionChange?: (connection: SessionCompanionConnection | null) => void;
}

export interface JustDoChatWrapperRef {
  readSessionExportBranding: (sessionId: string) => SessionExportMcpAppBranding | undefined;
  refreshSummaryResources: () => void;
  readSummaryAttachment: (
    target: Extract<SummaryResourceTarget, { kind: 'attachment' }>,
    expectedSessionKey: string,
  ) => { url: string; label: string; mimeType?: string } | null;
  resolveSummaryArtifact: (
    target: Extract<SummaryResourceTarget, { kind: 'artifact' }>,
    title: string,
    expectedSessionKey: string,
  ) => SummaryResource | null;
  dispatchInitialTurn: (
    params: Record<string, unknown>,
    isCancelled?: () => boolean,
    onUnconfirmed?: (nativeSessionId: string) => void,
    prepareAppContext?: (signal: AbortSignal) => Promise<void>,
  ) => Promise<unknown>;
  isInitialDispatchReady: (sessionKey: string) => boolean;
  getQueuedInputDetail: (inputId: string, expectedSessionKey: string) => QueuedInputDetail | null;
  withdrawQueuedInput: (inputId: string, expectedSessionKey: string) => Promise<void>;
  getQueuedInputEditText: (inputId: string, expectedSessionKey: string) => string | undefined;
  closeQueuedInputEdit: (inputId: string, expectedSessionKey: string) => boolean;
  updateQueuedInputEditText: (inputId: string, expectedSessionKey: string, text: string) => void;
  editQueuedInput: (inputId: string, expectedSessionKey: string, action: QueuedInputEditAction,
    assertCurrent: (expectedPermissionMode: string | undefined) => void, executionRuntimeId?: string) => Promise<void>;
  sendSteerNow: (inputId: string, expectedSessionKey: string) => Promise<void>;
  steerQueuedInput: (
    inputId: string, expectedSessionKey: string, expectedRunId: string | null, restore: boolean,
    assertCurrent: QueuedInputActionGuard,
  ) => Promise<void>;
  hasUnconfirmedQueuedInput: () => boolean;
  rememberDirectInput: (input: RetainedDirectInput) => boolean;
  matchInputForRecovery: (
    message: string,
    attachments: CoworkAttachmentPayload[] | undefined,
    expectedSessionKey: string,
  ) => Promise<boolean> | null;
  shouldSubmitFollowup: (expectedSessionKey: string) => boolean;
  hasPendingManualCompaction: (sessionKey: string) => boolean;
  hasCanvasPreparations: () => boolean;
  queueMessage: (
    text: string,
    attachments: CoworkAttachmentPayload[] | undefined,
    gatewayMessage: string | undefined,
    expectedSessionKey: string,
    permissionMode?: import('@shared/security/approvals').PermissionMode,
    expectedSessionId?: string,
    assertCurrent?: () => void,
    isDraftCurrent?: () => boolean,
    editableText?: string,
  ) => Promise<void>;
  sendMessage: (
    text: string,
    attachments?: CoworkAttachmentPayload[],
    gatewayMessage?: string,
    options?: {
      propagateRequestFailure?: boolean;
      expectedSessionKey?: string;
      executionRuntimeId?: string;
      interpretSlashCommands?: boolean;
      isCancelled?: () => boolean;
      onRequestUnknown?: (runId: string) => void | Promise<void>;
      clientTurnId?: string;
      onRunBound?: (runId: string) => void | Promise<void>;
      onRequestIssued?: (nativeSessionId: string | null) => void;
      onLocalCommandSettled?: () => void;
      allowInactivePredecessor?: boolean;
      sendMotionOrigin?: SendMotionOrigin;
    },
  ) => Promise<void>;
  /** Set an optimistic user message shown until gateway history loads */
  setPendingUserMessage: (
    text: string,
    attachments?: CoworkAttachmentPayload[],
    gatewayMessage?: string,
    sendMotionOrigin?: SendMotionOrigin,
  ) => void;
  /** Register the exact temporary/canonical pair created for a new session. */
  registerSessionPromotion: (sourceSessionKey: string, targetSessionKey: string) => void;
  /** Clear sending state (e.g. when session start fails) */
  cancelManualCompaction: (sessionKey: string) => Promise<void>;
  settleConfirmedRun: (
    sessionKey: string,
    runId: string,
    state: 'completed' | 'failed' | 'aborted',
  ) => void;
  getSendingRunId: () => string | null;
  clearSending: (
    expectedSessionKey?: string,
    expectedRunId?: string | null,
    options?: { localPlaceholder?: boolean },
  ) => void;
  /** Adopt an accepted Goal resume before its first stream event arrives. */
  beginGoalResume: (sessionKey: string, runId: string) => void;
  /** Clear the current card only if its completed revision is still current. */
  dismissProgressCard: () => Promise<boolean>;
  refreshProgressCard: () => Promise<boolean>;
  rewindToUserMessage: (
    entryId: string,
    recordingEdit?: Parameters<ChatController['rewindToUserMessage']>[1],
  ) => Promise<RewindEditorDraft>;
  revealMessage: (
    entryId: string,
    options?: {
      sessionKey?: string;
      sessionId?: string;
      isCurrent?: () => boolean;
    },
  ) => Promise<boolean>;
}

function isLocalPlaceholderSession(session: CoworkSession | null): boolean {
  return Boolean(
    session?.id.startsWith('temp-') &&
    !session.nativeSessionKey &&
    !session.external &&
    !session.historyBinding,
  );
}

const JustDoChatWrapper = forwardRef<JustDoChatWrapperRef, JustDoChatWrapperProps>(
  (
    {
      className,
      assistantName,
      workingDirectory,
      inputAdmissionOwner,
      searchQuery,
      searchCaseSensitive,
      searchNavigationToken,
      searchNavigationDirection,
      processSummariesExpanded,
      onSearchMatchCountChange,
      onActivityChange,
      onQueuedInputsChange,
      onContextUsageChange,
      onProgressCardChange,
      onSummaryResourcesChange,
      onSessionKeyChange,
      onHistoryReadyChange,
      onLastUserMessageAction,
      onMessageQuote,
      onWidgetDraft,
      onWidgetLink,
      onOpenMcpAppFile,
      mcpAppFilePath,
      onNewMcpAppDraft,
      onMcpAppMenuChange,
      onAssistantMessageFork,
      onSideChatConnectionChange,
      runTimings = [],
    },
    ref,
  ) => {
    const engineReadiness = useEngineReadiness();
    const engineReadyRef = useRef(engineReadiness.ready);
    engineReadyRef.current = engineReadiness.ready;
    const currentSession = useSelector(selectCurrentSession) as CoworkSession | null;
    const executionStart = useSelector(selectCurrentSessionExecutionStart);
    const subagentActivity = useSelector(selectCurrentSessionSubagentActivity);
    const currentSessionId = currentSession?.id;
    const branchCreationPending = currentSession?.branchCreationPending === true;
    const canOpenMcpApp = !currentSession?.external?.readOnly && !branchCreationPending;
    const localPlaceholder = isLocalPlaceholderSession(currentSession);
    const activeProductSessionId = useRef(currentSessionId);
    const previousProductSessionId = useRef(currentSessionId);
    activeProductSessionId.current = currentSessionId;
    const workingDirectoryRef = useRef(currentSession?.cwd);
    workingDirectoryRef.current = currentSession?.cwd;
    const currentSessionAgentId = currentSession?.agentId;
    const canonicalSessionKey = currentSessionId
      ? currentSession.nativeSessionKey ||
        currentSession.external?.sessionKey ||
        `agent:${currentSessionAgentId?.trim() || 'main'}:justdo:${currentSessionId}`
      : null;
    const externalSessionRefreshRevision = currentSession?.external
      ? `${currentSession.external.status}:${currentSession.updatedAt}`
      : '';
    const initialSessionRef = useRef(currentSession);
    const branchCreationPendingRef = useRef(branchCreationPending);
    branchCreationPendingRef.current = branchCreationPending;
    const assertSessionMutationAllowed = useCallback(() => {
      if (!engineReadyRef.current) {
        throw Object.assign(new Error(i18nService.t('coworkErrorEngineNotReady')), {
          requestSent: false,
        });
      }
      if (branchCreationPendingRef.current) {
        throw Object.assign(new Error(i18nService.t('coworkBranchCreationPending')), {
          requestSent: false,
        });
      }
    }, []);
    const canonicalSessionKeyRef = useRef(canonicalSessionKey);
    canonicalSessionKeyRef.current = canonicalSessionKey;
    const controllerRef = useRef<ChatController | null>(null);
    const currentSessionAgentIdRef = useRef(currentSessionAgentId);
    currentSessionAgentIdRef.current = currentSessionAgentId;
    const chatElementRef = useRef<JustDoChatElement | null>(null);
    const widgetDraftCallback = useRef(onWidgetDraft);
    widgetDraftCallback.current = onWidgetDraft;
    const widgetLinkCallback = useRef(onWidgetLink);
    widgetLinkCallback.current = onWidgetLink;
    const openWidgetLink = useCallback(
      (sessionKey: string, url: string) => {
        const state = controllerRef.current?.state;
        if (
          activeProductSessionId.current === currentSessionId &&
          state?.connected &&
          state.sessionKey === sessionKey &&
          canonicalSessionKeyRef.current === sessionKey
        )
          widgetLinkCallback.current?.(sessionKey, url);
      },
      [currentSessionId],
    );
    const openMcpAppFileCallback = useRef(onOpenMcpAppFile);
    openMcpAppFileCallback.current = onOpenMcpAppFile;
    const newMcpAppDraftCallback = useRef(onNewMcpAppDraft);
    newMcpAppDraftCallback.current = onNewMcpAppDraft;
    const canDraftWidget = useCallback(
      () => !branchCreationPendingRef.current && typeof widgetDraftCallback.current === 'function',
      [],
    );
    const addMcpAppDraft = useCallback(
      async (text: string): Promise<boolean> => {
        const state = controllerRef.current?.state;
        if (
          !state?.connected ||
          !canDraftWidget() ||
          !text.trim() ||
          text.length > 4000 ||
          /^\s*[!/]/.test(text)
        )
          return false;
        return widgetDraftCallback.current?.(state.sessionKey, text) !== false;
      },
      [canDraftWidget],
    );
    const captureWidgetContext = useCallback((): NativeWidgetContext | undefined => {
      const controller = controllerRef.current;
      const state = controller?.state;
      const client = state?.client;
      const sessionKey = canonicalSessionKeyRef.current;
      if (!controller || !state?.connected || !client || !sessionKey || !currentSessionId) return;
      const generation = client.generation;
      const sessionId = state.currentSessionId ?? undefined;
      const isCurrent = () =>
        activeProductSessionId.current === currentSessionId &&
        controllerRef.current === controller &&
        controller.state.client === client &&
        controller.state.connected &&
        canonicalSessionKeyRef.current === sessionKey &&
        controller.state.sessionKey === sessionKey &&
        (controller.state.currentSessionId ?? undefined) === sessionId &&
        client.generation === generation;
      if (!isCurrent()) return;
      return {
        client,
        generation,
        sessionKey,
        sessionId,
        agentId: currentSessionAgentId ?? /^agent:([^:]+):/.exec(sessionKey)?.[1],
        presentationScope: currentSessionId,
        boardExecutionOwner: controller,
        isCurrent,
        canDraft: () => isCurrent() && canDraftWidget(),
        addDraft: text => {
          if (
            !isCurrent() ||
            !canDraftWidget() ||
            typeof text !== 'string' ||
            !text.trim() ||
            text.length > 4000 ||
            /^\s*[!/]/.test(text)
          )
            return false;
          return widgetDraftCallback.current?.(sessionKey, text) !== false;
        },
        openLink: url => {
          if (isCurrent()) openWidgetLink(sessionKey, url);
        },
      };
    }, [currentSessionId, currentSessionAgentId, canDraftWidget, openWidgetLink]);
    const openMcpAppFile = useCallback(
      (file: { path: string; name: string }) =>
        openMcpAppFileCallback.current?.(file) ?? Promise.resolve(false),
      [],
    );
    const prepareAppRef = useRef<() => Promise<McpAppViewContext>>();
    const captureMcpAppContext = useCallback((): McpAppViewContext | undefined => {
      const controller = controllerRef.current;
      const sessionKey = canonicalSessionKeyRef.current;
      if (!controller || !currentSessionId || !sessionKey || !controller.mcpApps.ready) return;
      const nativeSessionId = controller.state.currentSessionId;
      const build = (resuming: boolean): McpAppViewContext | undefined => {
        if (
          activeProductSessionId.current !== currentSessionId ||
          controllerRef.current !== controller ||
          canonicalSessionKeyRef.current !== sessionKey ||
          controller.state.sessionKey !== sessionKey ||
          !nativeSessionId ||
          controller.state.currentSessionId !== nativeSessionId ||
          (resuming && !canDraftWidget()) ||
          !controller.mcpApps.ready
        )
          return;
        const binding = controller.mcpApps.bind();
        return {
          apps: controller.mcpApps,
          sessionKey,
          presentationScope: currentSessionId,
          getWorkingDirectory: () =>
            activeProductSessionId.current === currentSessionId ? workingDirectoryRef.current : undefined,
          isCurrent: () =>
            activeProductSessionId.current === currentSessionId &&
            controllerRef.current === controller &&
            canonicalSessionKeyRef.current === sessionKey &&
            binding.isCurrent(),
          isLocalExportOwner: () =>
            activeProductSessionId.current === currentSessionId &&
            controllerRef.current === controller &&
            canonicalSessionKeyRef.current === sessionKey &&
            controller.state.sessionKey === sessionKey &&
            canDraftWidget(),
          canDraft: canDraftWidget,
          addDraft: addMcpAppDraft,
          openFile: openMcpAppFile,
          refresh: () => prepareAppRef.current!(),
          resume: () => build(true),
          addNewDraft: (text, content) =>
            newMcpAppDraftCallback.current?.(text, content) ?? Promise.resolve(false),
        };
      };
      return build(false);
    }, [currentSessionId, canDraftWidget, addMcpAppDraft, openMcpAppFile]);
    const prepareMcpApp = useCallback(async (): Promise<McpAppViewContext> => {
      assertSessionMutationAllowed();
      const controller = controllerRef.current;
      const sessionKey = canonicalSessionKeyRef.current;
      if (!controller || !currentSessionId || !sessionKey || !canOpenMcpApp)
        throw new Error('Session unavailable');
      if (activeProductSessionId.current !== currentSessionId)
        throw new Error('App conversation changed');
      if (
        !controller.state.currentSessionId ||
        !controller.state.initialHistoryReady ||
        controller.state.sessionKey !== sessionKey
      ) {
        const prepared = await window.electron.mcpApps.prepare(currentSessionId);
        if (
          !prepared.success ||
          controllerRef.current !== controller ||
          canonicalSessionKeyRef.current !== sessionKey ||
          prepared.value.sessionKey !== sessionKey
        )
          throw new Error('Session changed');
        await controller.loadHistory(true);
        if (
          controllerRef.current !== controller ||
          canonicalSessionKeyRef.current !== sessionKey ||
          controller.state.currentSessionId !== prepared.value.gatewaySessionId
        )
          throw new Error('Native session changed');
      }
      assertSessionMutationAllowed();
      const context = captureMcpAppContext();
      if (!context) throw new Error('Native App session changed');
      return context;
    }, [currentSessionId, canOpenMcpApp, assertSessionMutationAllowed, captureMcpAppContext]);
    prepareAppRef.current = prepareMcpApp;
    const onboardMcpApp = useCallback(
      async (pluginId: string, signal: AbortSignal) => {
        assertSessionMutationAllowed();
        const controller = controllerRef.current;
        if (!controller) throw new Error('Session unavailable');
        const productSessionId = activeProductSessionId.current;
        const binding = controller.mcpApps.bind();
        const result = await binding.request<{ runId?: string; status?: string }>(
          McpAppMethod.Onboard,
          {
            pluginId,
            idempotencyKey: crypto.randomUUID(),
          },
          signal,
        );
        if (
          branchCreationPendingRef.current ||
          !binding.isCurrent() ||
          activeProductSessionId.current !== productSessionId ||
          controllerRef.current !== controller
        )
          return;
        if (result.status === 'started' && typeof result.runId === 'string') {
          controller.beginGoalResume(binding.sessionKey, result.runId);
        }
        await controller.loadHistory(true);
      },
      [assertSessionMutationAllowed],
    );
    const handleWidgetDraft = useCallback((event: Event) => {
      const widget = event.composedPath()[0];
      const detail = (event as CustomEvent<{ sessionKey: string; text: string }>).detail;
      const state = controllerRef.current?.state;
      if (
        !(widget instanceof NativeWidgetView) ||
        !chatElementRef.current?.shadowRoot?.contains(widget) ||
        !state?.connected ||
        detail?.sessionKey !== state.sessionKey ||
        typeof detail.text !== 'string' ||
        detail.text.length > 4000 ||
        !detail.text.trim() ||
        /^\s*[!/]/.test(detail.text)
      )
        return;
      widgetDraftCallback.current?.(detail.sessionKey, detail.text);
    }, []);
    const handleChatElementChange = useCallback(
      (element: JustDoChatElement | null) => {
        const previous = chatElementRef.current;
        previous?.removeEventListener(NATIVE_WIDGET_DRAFT_EVENT, handleWidgetDraft);
        if (previous && previous !== element) {
          previous.captureMcpAppContext = undefined;
          previous.captureWidgetContext = undefined;
          previous.canDraftWidget = undefined;
          previous.openWidgetLink = undefined;
          previous.addMcpAppDraft = undefined;
          previous.openMcpAppFile = undefined;
          previous.addNewMcpAppDraft = undefined;
        }
        chatElementRef.current = element;
        if (element) {
          element.captureMcpAppContext = captureMcpAppContext;
          element.captureWidgetContext = captureWidgetContext;
          element.canDraftWidget = canDraftWidget;
          element.openWidgetLink = openWidgetLink;
          element.addMcpAppDraft = addMcpAppDraft;
          element.openMcpAppFile = openMcpAppFile;
          element.addNewMcpAppDraft = (text, content) =>
            newMcpAppDraftCallback.current?.(text, content) ?? Promise.resolve(false);
        }
        element?.addEventListener(NATIVE_WIDGET_DRAFT_EVENT, handleWidgetDraft);
      },
      [
        captureMcpAppContext,
        captureWidgetContext,
        canDraftWidget,
        handleWidgetDraft,
        addMcpAppDraft,
        openMcpAppFile,
        openWidgetLink,
      ],
    );
    useLayoutEffect(() => {
      // The live callback fences input immediately; refresh policy/UI without
      // replacing the iframe or discarding its local component selections.
      chatElementRef.current?.requestUpdate();
    }, [onWidgetDraft]);
    const historyReadyCallback = useRef(onHistoryReadyChange);
    historyReadyCallback.current = onHistoryReadyChange;
    const [historyStatus, setHistoryStatus] = useState<
      'loading' | 'error' | 'preparation-pending' | 'ready'
    >('loading');
    const [loadingHistorySessionKey, setLoadingHistorySessionKey] = useState(
      localPlaceholder ? null : canonicalSessionKey,
    );
    const publishHistoryPresentationRef = useRef<(() => void) | null>(null);
    const [controller, setController] = useState<ChatController | null>(null);
    const connectedRef = useRef(false);
    const connectingControllerRef = useRef<ChatController | null>(null);
    const onActivityChangeRef = useRef(onActivityChange);
    const queuedInputsCallback = useRef(onQueuedInputsChange);
    queuedInputsCallback.current = onQueuedInputsChange;
    const onContextUsageChangeRef = useRef(onContextUsageChange);
    const onProgressCardChangeRef = useRef(onProgressCardChange);
    const onSessionKeyChangeRef = useRef(onSessionKeyChange);
    const onSideChatConnectionChangeRef = useRef(onSideChatConnectionChange);
    const sideChatConnectionRef = useRef<{
      client: GatewayClient;
      generation: number;
      connection: SessionCompanionConnection;
    } | null>(null);
    const lastActivityKeyRef = useRef('');
    const lastContextUsageKeyRef = useRef('');
    const lastProgressCardKeyRef = useRef('');
    const summaryResourcesCallback = useRef(onSummaryResourcesChange);
    const summaryObserverRef = useRef<ChatSummaryResourceObserver | null>(null);
    summaryResourcesCallback.current = onSummaryResourcesChange;
    const [connectionError, setConnectionError] = useState<string | null>(null);
    // Buffer for pending user message when the controller is not yet created
    const pendingUserMessageRef = useRef<{
      text: string;
      attachments: CoworkAttachmentPayload[];
      gatewayMessage?: string;
      sendMotionOrigin?: SendMotionOrigin;
    } | null>(null);
    const promotionSourceByTargetRef = useRef(new Map<string, string>());
    const lastReportedSessionKeyRef = useRef('');

    onSideChatConnectionChangeRef.current = onSideChatConnectionChange;

    const publishSideChatConnection = useCallback(() => {
      const publish = onSideChatConnectionChangeRef.current;
      if (!publish) return;
      const controller = controllerRef.current;
      const state = controller?.state;
      const client = state?.client;
      const productSessionId = activeProductSessionId.current;
      const sessionKey = canonicalSessionKeyRef.current;
      const previous = sideChatConnectionRef.current;
      if (!controller || !client || !state.connected || state.localPlaceholder || branchCreationPendingRef.current ||
          !productSessionId || !sessionKey || state.sessionKey !== sessionKey) {
        if (previous) {
          sideChatConnectionRef.current = null;
          publish(null);
        }
        return;
      }

      const { generation } = client;
      const agentId = currentSessionAgentIdRef.current?.trim() || undefined;
      const nativeSessionId = state.currentSessionId;
      if (previous?.client === client && previous.generation === generation &&
          previous.connection.agentId === agentId &&
          previous.connection.productSessionId === productSessionId &&
          previous.connection.sessionKey === sessionKey &&
          previous.connection.nativeSessionId === nativeSessionId) return;

      const connection = createSessionCompanionConnection(
        client,
        { productSessionId, sessionKey, nativeSessionId, agentId },
        () => controllerRef.current === controller && controller.state.connected &&
          controller.state.client === client && client.generation === generation,
      );
      sideChatConnectionRef.current = { client, generation, connection };
      publish(connection);
    }, []);

    useEffect(() => {
      onActivityChangeRef.current = onActivityChange;
    }, [onActivityChange]);

    useEffect(() => {
      onContextUsageChangeRef.current = onContextUsageChange;
    }, [onContextUsageChange]);

    useEffect(() => {
      onProgressCardChangeRef.current = onProgressCardChange;
    }, [onProgressCardChange]);

    useEffect(() => {
      onSessionKeyChangeRef.current = onSessionKeyChange;
    }, [onSessionKeyChange]);

    // Expose sendMessage and setPendingUserMessage to parent via ref
    useImperativeHandle(
      ref,
      () => ({
        readSessionExportBranding: sessionId => {
          const controller = controllerRef.current;
          if (!controller || activeProductSessionId.current !== sessionId) return;
          const { sessionKey, currentSessionId: nativeSessionId } = controller.state;
          if (sessionKey !== canonicalSessionKeyRef.current || !nativeSessionId) return;
          return readSessionExportMcpAppBranding({
            sessionKey, nativeSessionId, servers: controller.mcpApps.iconCatalog?.servers,
          });
        },
        refreshSummaryResources: () => summaryObserverRef.current?.retry(),
        readSummaryAttachment: (target, expectedSessionKey) => {
          const controller = controllerRef.current;
          if (!controller?.state.connected || controller.state.sessionKey !== expectedSessionKey)
            return null;
          return resolveSummaryAttachment(controller.getLoadedMessages(), target);
        },
        resolveSummaryArtifact: (target, title, expectedSessionKey) => {
          const controller = controllerRef.current;
          if (!controller?.state.connected || controller.state.sessionKey !== expectedSessionKey)
            return null;
          return resolveSummaryArtifactResource(controller.getLoadedMessages(), target, title);
        },
        isInitialDispatchReady: sessionKey =>
          !branchCreationPendingRef.current &&
          (controllerRef.current?.isInitialDispatchReady(sessionKey) ?? false),
        dispatchInitialTurn: async (params, isCancelled, onUnconfirmed, prepareAppContext) => {
          assertSessionMutationAllowed();
          const controller = controllerRef.current;
          if (!controller)
            throw Object.assign(new Error(i18nService.t('coworkInitialDispatchUnavailable')), {
              requestSent: false,
            });
          const sessionKey = controller.state.sessionKey;
          const dispatchRunId =
            typeof params.idempotencyKey === 'string' ? params.idempotencyKey : '';
          const nativeSessionId = typeof params.sessionId === 'string' ? params.sessionId : controller.state.currentSessionId;
          let receipt: unknown;
          try {
            receipt = await dispatchInitialTurn(
              controller.state,
              params,
              () => controller.beginInitialDispatch(sessionKey, dispatchRunId),
              isCancelled,
              prepareAppContext,
            );
            if ((receipt as { status?: string } | null)?.status === 'in_flight') {
              throw Object.assign(new Error(i18nService.t('coworkSendOutcomeUnknown')), { requestSent: true });
            }
          } catch (error) {
            const failure = error as { requestSent?: unknown; gatewayCode?: unknown } | null;
            if (nativeSessionId && dispatchRunId && failure?.requestSent === true && typeof failure.gatewayCode !== 'string') {
              controller.noteUnconfirmedChatRun(sessionKey, dispatchRunId, nativeSessionId);
              onUnconfirmed?.(nativeSessionId);
            }
            throw error;
          }
          if (isChatSendStopReceipt(receipt)) {
            // A native control ACK never starts this initial execution. Its
            // optimistic prompt otherwise waits forever for a stream terminal.
            // The exact dispatch owner protects any newer execution in this session.
            controller.clearSending(sessionKey, dispatchRunId);
            if (controller.state.sessionKey === sessionKey) void controller.loadHistory(true);
          }
          return receipt;
        },
        hasUnconfirmedQueuedInput: () =>
          controllerRef.current?.hasUnconfirmedQueuedInput() ?? false,
        rememberDirectInput: input => {
          const controller = controllerRef.current;
          if (!controller) return false;
          rememberDirectInput(controller.state, input);
          return true;
        },
        matchInputForRecovery: (message, attachments, expectedSessionKey) =>
          controllerRef.current?.matchInputForRecovery(message, attachments, expectedSessionKey) ?? null,
        shouldSubmitFollowup: expectedSessionKey =>
          controllerRef.current?.shouldSubmitFollowup(expectedSessionKey) ?? false,
        hasPendingManualCompaction: sessionKey =>
          controllerRef.current?.hasPendingManualCompaction(sessionKey) ?? false,
        hasCanvasPreparations: () => controllerRef.current?.mcpApps.hasCanvasPreparations ?? false,
        getQueuedInputDetail: (inputId, expectedSessionKey) => {
          const controller = controllerRef.current;
          return controller?.state.sessionKey === expectedSessionKey
            ? queuedInputDetail(controller.state, inputId)
            : null;
        },
        sendSteerNow: async (inputId, expectedSessionKey) => {
          await controllerRef.current?.sendSteerNow(inputId, expectedSessionKey);
        },
        steerQueuedInput: async (inputId, expectedSessionKey, expectedRunId, restore, assertCurrent) => {
          const controller = controllerRef.current;
          if (!controller) throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
          const workspaceSessionId = activeProductSessionId.current ?? undefined;
          await controller.steerQueuedInput(inputId, expectedSessionKey, expectedRunId, restore, (expectedPermissionMode, phase) => {
            assertSessionMutationAllowed();
            if (controllerRef.current !== controller ||
                (activeProductSessionId.current ?? undefined) !== workspaceSessionId)
              throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
            assertCurrent(expectedPermissionMode, phase);
          }, workspaceSessionId);
        },
        getQueuedInputEditText: (inputId, expectedSessionKey) => {
          const controller = controllerRef.current;
          return controller?.state.sessionKey === expectedSessionKey
            ? controller.getQueuedInputEditText(inputId) : undefined;
        },
        closeQueuedInputEdit: (inputId, expectedSessionKey) =>
          controllerRef.current?.closeQueuedInputEdit(inputId, expectedSessionKey) ?? false,
        updateQueuedInputEditText: (inputId, expectedSessionKey, text) => {
          const controller = controllerRef.current;
          if (controller?.state.sessionKey === expectedSessionKey) {
            controller.updateQueuedInputEditText(inputId, text);
          }
        },
        editQueuedInput: async (inputId, expectedSessionKey, action, assertCurrent, executionRuntimeId) => {
          const controller = controllerRef.current;
          if (!controller) throw new Error(i18nService.t('coworkQueueEditUnavailable'));
          const workspaceSessionId = activeProductSessionId.current ?? undefined;
          await controller.editQueuedInput(inputId, expectedSessionKey, action, expectedPermissionMode => {
            assertSessionMutationAllowed();
            if (controllerRef.current !== controller ||
                (activeProductSessionId.current ?? undefined) !== workspaceSessionId)
              throw new Error(i18nService.t('coworkQueueEditUnavailable'));
            assertCurrent(expectedPermissionMode);
          }, workspaceSessionId, executionRuntimeId);
        },
        withdrawQueuedInput: async (inputId, expectedSessionKey) => {
          assertSessionMutationAllowed();
          const controller = controllerRef.current;
          if (!controller || controller.state.sessionKey !== expectedSessionKey)
            throw new Error(i18nService.t('coworkQueueUnavailable'));
          await controller.withdrawQueuedInput(inputId);
        },
        queueMessage: async (text, attachments, gatewayMessage, expectedSessionKey, permissionMode, expectedSessionId, assertCurrent, isDraftCurrent, editableText) => {
          assertSessionMutationAllowed();
          const controller = controllerRef.current;
          if (!controller?.state.initialHistoryReady || controller.state.historyReadFailed)
            throw new Error(i18nService.t('storageHistoryFailed'));
          await controller.queueMessage(text, attachments, gatewayMessage, expectedSessionKey, permissionMode, expectedSessionId, assertCurrent, isDraftCurrent, editableText);
        },
        sendMessage: async (text: string, attachments = [], gatewayMessage, options) => {
          assertSessionMutationAllowed();
          const controller = controllerRef.current;
          if (!controller) throw new Error('Controller not initialized');
          if (!controller.state.initialHistoryReady || controller.state.historyReadFailed) {
            throw new Error(i18nService.t('storageHistoryFailed'));
          }
          await controller.sendMessage(text, attachments, gatewayMessage, {
            ...options,
            onOptimisticMessage: message => registerSendMotion(message, options?.sendMotionOrigin),
          });
        },
        setPendingUserMessage: (text: string, attachments = [], gatewayMessage, sendMotionOrigin) => {
          const controller = controllerRef.current;
          // Always buffer the prompt — survives StrictMode remounts where the
          // controller is destroyed and recreated.
          pendingUserMessageRef.current = { text, attachments, gatewayMessage, sendMotionOrigin };
          if (controller) {
            debugLog('[JustDoChatWrapper] setPendingUserMessage (immediate):', text.slice(0, 60));
            controller.setPendingUserMessage(text, attachments, gatewayMessage,
              message => registerSendMotion(message, sendMotionOrigin));
          } else {
            debugLog(
              '[JustDoChatWrapper] setPendingUserMessage (buffered, no controller):',
              text.slice(0, 60),
            );
          }
        },
        registerSessionPromotion: (sourceSessionKey: string, targetSessionKey: string) => {
          promotionSourceByTargetRef.current.set(targetSessionKey, sourceSessionKey);
        },
        cancelManualCompaction: async sessionKey => {
          await controllerRef.current?.cancelManualCompaction(sessionKey);
        },
        settleConfirmedRun: (sessionKey, runId, state) => {
          controllerRef.current?.settleConfirmedRun(sessionKey, runId, state);
        },
        getSendingRunId: () => {
          const state = controllerRef.current?.state;
          return (
            state?.chatRunId ??
            (state?.transcript.activeTurn?.status === 'running'
              ? state.transcript.activeTurn.runId
              : null)
          );
        },
        clearSending: (expectedSessionKey, expectedRunId, options) => {
          controllerRef.current?.clearSending(expectedSessionKey, expectedRunId, options);
        },
        beginGoalResume: (sessionKey: string, runId: string) => {
          controllerRef.current?.beginGoalResume(sessionKey, runId);
        },
        refreshProgressCard: async () => controllerRef.current?.refreshProgressCard() ?? false,
        dismissProgressCard: async () => {
          assertSessionMutationAllowed();
          return controllerRef.current?.dismissProgressCard() ?? false;
        },
        rewindToUserMessage: async (entryId, recordingEdit) => {
          assertSessionMutationAllowed();
          const controller = controllerRef.current;
          if (!controller) throw new Error('Controller not initialized');
          return controller.rewindToUserMessage(entryId, recordingEdit);
        },
        revealMessage: async (entryId, options = {}) => {
          const normalizedEntryId = entryId.trim();
          const controller = controllerRef.current;
          if (!normalizedEntryId || !controller) return false;
          const expectedKey = options.sessionKey ?? canonicalSessionKeyRef.current;
          const isCurrent = () =>
            controllerRef.current === controller &&
            canonicalSessionKeyRef.current === expectedKey &&
            (options.isCurrent?.() ?? true);
          let waitDeadline = Date.now() + 10_000;
          while (isCurrent()) {
            if (controller.state.sessionKey === expectedKey && controller.state.historyReadFailed)
              return false;
            if (
              controller.state.sessionKey !== expectedKey ||
              !controller.state.initialHistoryReady
            ) {
              if (Date.now() >= waitDeadline) return false;
              await new Promise<void>(resolve => window.setTimeout(resolve, 100));
              continue;
            }
            if (
              controller.state.historyReadFailed ||
              (options.sessionId && controller.state.currentSessionId !== options.sessionId)
            )
              return false;
            const entryLoaded = controller.showHistoryEntry(normalizedEntryId);
            const chat = chatElementRef.current;
            if (chat) {
              await chat.updateComplete;
              if (
                !isCurrent() ||
                controller.state.sessionKey !== expectedKey ||
                (options.sessionId && controller.state.currentSessionId !== options.sessionId)
              )
                return false;
              if (!controller.state.initialHistoryReady) continue;
              if (controller.state.historyReadFailed) return false;
              if (chat.revealMessage(normalizedEntryId)) return true;
              // A loaded entry can be intentionally hidden by native display rules.
              if (entryLoaded) return false;
            }
            if (chat && !controller.state.chatLoading && !controller.state.historyLoadingOlder) {
              if (!controller.state.historyHasMore) return false;
              const advanced = await controller.loadOlderHistory();
              if (!isCurrent()) return false;
              if (!advanced) return false;
              waitDeadline = Date.now() + 10_000;
              continue;
            }
            if (Date.now() >= waitDeadline) return false;
            await new Promise<void>(resolve => window.setTimeout(resolve, 25));
          }
          return false;
        },
      }),
      [assertSessionMutationAllowed],
    );

    // Create the Lit element and controller on mount
    useEffect(() => {
      const controller = new ChatController({
        isPendingInputQueueVisible: () => Boolean(queuedInputsCallback.current),
      });
      if (inputAdmissionOwner) bindChatInputAdmissionOwner(controller.state, inputAdmissionOwner);
      controllerRef.current = controller;
      setController(controller);
      const unsubscribeVoice = subscribeRealtimeVoiceTimeline(update => {
        const source = update.type === 'event' ? update.event.source : update.session.source;
        if (activeProductSessionId.current !== source.productSessionId ||
          canonicalSessionKeyRef.current !== source.sessionKey || branchCreationPendingRef.current) return;
        controller.acceptRealtimeVoiceUpdate(update);
      });

      let lastHistoryReady = '';
      const summaryObserver = new ChatSummaryResourceObserver(
        () => ({
          sessionKey: controller.state.sessionKey,
          connected: controller.state.connected,
          ready: controller.state.initialHistoryReady && !controller.state.historyReadFailed,
          running: controller.state.chatSending,
          messages: controller.getLoadedMessages(),
          client: controller.state.client,
        }),
        snapshot => summaryResourcesCallback.current?.(snapshot),
      );
      summaryObserverRef.current = summaryObserver;
      const publishHistoryPresentation = () => {
        const nextLoadingSessionKey =
          !controller.state.localPlaceholder &&
          (!controller.state.connected ||
            !controller.state.initialHistoryReady ||
            (controller.state.historyReadFailed && controller.state.chatLoading)) &&
          !controller.state.pendingUserMessage &&
          (controller.state.chatMessages.length === 0 || controller.state.historyPreparationPending)
            ? controller.state.sessionKey
            : null;
        setLoadingHistorySessionKey(nextLoadingSessionKey);
        const ready =
          controller.state.connected &&
          controller.state.initialHistoryReady &&
          !controller.state.historyReadFailed;
        const readyKey = `${controller.state.sessionKey}:${ready}`;
        if (readyKey !== lastHistoryReady) {
          lastHistoryReady = readyKey;
          historyReadyCallback.current?.(controller.state.sessionKey, ready);
        }
        setHistoryStatus(
          controller.state.historyReadFailed
            ? controller.state.chatLoading
              ? 'loading'
              : controller.state.historyPreparationTimedOut ? 'preparation-pending' : 'error'
            : !controller.state.connected || !controller.state.initialHistoryReady
              ? 'loading'
              : 'ready',
        );
      };
      publishHistoryPresentationRef.current = publishHistoryPresentation;
      const publishActivity = () => {
        publishSideChatConnection();
        if (summaryResourcesCallback.current) summaryObserver.publish();
        publishHistoryPresentation();
        if (controller.state.sessionKey !== lastReportedSessionKeyRef.current) {
          lastReportedSessionKeyRef.current = controller.state.sessionKey;
          onSessionKeyChangeRef.current?.(controller.state.sessionKey);
        }
        const isCompacting = controller.state.chatSending && controller.state.compactionInFlight;
        const nativeForegroundRunId = controller.getActiveNativeChatRunId();
        const key = JSON.stringify([controller.state.sessionKey, isCompacting, nativeForegroundRunId]);
        if (key !== lastActivityKeyRef.current) {
          lastActivityKeyRef.current = key;
          onActivityChangeRef.current?.(isCompacting, controller.state.sessionKey, nativeForegroundRunId);
        }
        const usage = controller.getContextUsageForDisplay();
        const contextKey = usage
          ? [
              usage.sessionKey,
              usage.sessionId ?? '',
              usage.totalTokens,
              usage.contextTokens ?? '',
              usage.promptBudgetBeforeReserve ?? '',
              usage.estimatedPromptTokens ?? '',
              usage.lastKnownTotalTokens ?? '',
              usage.totalTokensFresh,
              usage.updatedAt ?? '',
              usage.modelRef ?? '',
            ].join(':')
          : '';
        if (contextKey !== lastContextUsageKeyRef.current) {
          lastContextUsageKeyRef.current = contextKey;
          onContextUsageChangeRef.current?.(usage);
        }
        const progressCardKey = [
          controller.state.sessionKey,
          controller.state.progressCard?.revision ?? 'none',
          controller.state.progressCardLoading,
          controller.state.progressCardAvailable,
          controller.state.progressCardError ?? '',
        ].join(':');
        if (progressCardKey !== lastProgressCardKeyRef.current) {
          lastProgressCardKeyRef.current = progressCardKey;
          onProgressCardChangeRef.current?.({
            sessionKey: controller.state.sessionKey,
            card: controller.state.progressCard,
            loading: controller.state.progressCardLoading,
            available: controller.state.progressCardAvailable,
            error: controller.state.progressCardError,
          });
        }
      };
      let lastQueuedInputs = '';
      const unsubscribeState = controller.subscribe(() => {
        publishActivity();
        const onQueueChange = queuedInputsCallback.current;
        if (!onQueueChange) return;
        const snapshot = queuedInputSnapshot(
          controller.state,
          controller.getLoadedMessages() as GatewayMessage[],
        );
        const key = JSON.stringify(snapshot);
        if (key !== lastQueuedInputs) {
          lastQueuedInputs = key;
          onQueueChange(snapshot);
        }
      });
      const unsubscribeStream = controller.onStream(publishActivity);
      // Apply any buffered pending user message (set before controller existed)
      if (pendingUserMessageRef.current) {
        debugLog('[JustDoChatWrapper] applying buffered pendingUserMessage on mount');
        controller.setPendingUserMessage(
          pendingUserMessageRef.current.text,
          pendingUserMessageRef.current.attachments,
          pendingUserMessageRef.current.gatewayMessage,
          message => registerSendMotion(message, pendingUserMessageRef.current?.sendMotionOrigin),
        );
        pendingUserMessageRef.current = null;
      }

      // Set initial sessionKey from current session BEFORE connecting
      // (avoids race with the session-switch effect)
      const initialSession = initialSessionRef.current;
      if (initialSession) {
        const agentId = initialSession.agentId?.trim() || 'main';
        const sessionKey =
          initialSession.nativeSessionKey ||
          initialSession.external?.sessionKey ||
          `agent:${agentId}:justdo:${initialSession.id}`;
        controller.state.sessionKey = sessionKey;
        controller.state.localPlaceholder = isLocalPlaceholderSession(initialSession);
      }
      publishHistoryPresentation();

      return () => {
        summaryObserver.dispose();
        summaryObserverRef.current = null;
        summaryResourcesCallback.current?.(null);
        if (publishHistoryPresentationRef.current === publishHistoryPresentation) {
          publishHistoryPresentationRef.current = null;
        }
        unsubscribeState();
        unsubscribeVoice();
        unsubscribeStream();
        lastActivityKeyRef.current = '';
        lastContextUsageKeyRef.current = '';
        lastProgressCardKeyRef.current = '';
        lastReportedSessionKeyRef.current = '';
        onActivityChangeRef.current?.(false, controller.state.sessionKey, null);
        queuedInputsCallback.current?.(null);
        onContextUsageChangeRef.current?.(null);
        onProgressCardChangeRef.current?.(null);
        debugLog('[JustDoChatWrapper] cleanup — disconnecting controller');
        try {
          controller.disconnect();
        } catch {
          // Cleanup errors are non-fatal
        }
        controllerRef.current = null;
        publishSideChatConnection();
        setController(null);
        connectedRef.current = false;
      };
    }, [inputAdmissionOwner, publishSideChatConnection]);

    const connectController = useCallback((target: ChatController) => {
      if (controllerRef.current !== target || connectedRef.current ||
        connectingControllerRef.current === target) return;
      connectingControllerRef.current = target;
      setConnectionError(null);
      void connectToGateway(target)
        .then(success => {
          if (controllerRef.current !== target) {
            // A StrictMode remount or unmount retires this exact controller.
            target.disconnect();
            return;
          }
          if (success) connectedRef.current = true;
          else setConnectionError('Failed to connect to OpenClaw gateway');
        })
        .catch((error: unknown) => {
          if (controllerRef.current === target)
            setConnectionError(error instanceof Error ? error.message : 'Unknown connection error');
        })
        .finally(() => {
          if (connectingControllerRef.current === target) connectingControllerRef.current = null;
        });
    }, []);

    useEffect(() => {
      // Only the first connection waits for startup admission. Once connected,
      // the existing client owns reconnects and preserves this controller.
      if (engineReadiness.ready && controller) connectController(controller);
    }, [connectController, controller, engineReadiness.ready]);

    useLayoutEffect(() => {
      // Startup/restart owns availability feedback. Retire earlier connection
      // errors and recheck failed history through the existing reader when ready.
      setConnectionError(null);
      if (!engineReadiness.ready) return;
      const target = controllerRef.current;
      if (target?.state.connected && target.state.historyReadFailed) {
        void target.loadHistory(true);
      }
    }, [engineReadiness.ready]);

    useEffect(() => {
      const controller = controllerRef.current;
      if (
        !controller ||
        !connectedRef.current ||
        !canonicalSessionKey ||
        !externalSessionRefreshRevision ||
        controller.state.sessionKey !== canonicalSessionKey
      ) {
        return;
      }
      void controller.loadHistory(true);
    }, [canonicalSessionKey, externalSessionRefreshRevision]);

    // Synchronize the imperative controller before the browser paints the new
    // Redux session. A passive effect leaves one frame where the chat still
    // projects the previous/partial controller transcript; for a cold session
    // that can expose an assistant-only snapshot until Gateway history arrives.
    useLayoutEffect(() => {
      const controller = controllerRef.current;
      const previousSessionId = previousProductSessionId.current;
      previousProductSessionId.current = currentSessionId;
      if (!controller) return;
      if (previousSessionId !== currentSessionId) controller.clearRealtimeVoiceProjection();
      if (!currentSessionId) {
        if (previousSessionId) controller.mcpApps.invalidate(true);
        setLoadingHistorySessionKey(null);
        publishSideChatConnection();
        return;
      }

      // Build the gateway session key (same format as the main-process session-key helpers).
      const sessionKey = canonicalSessionKey;
      if (!sessionKey) return;

      if (
        controller.state.sessionKey !== sessionKey ||
        controller.state.localPlaceholder !== localPlaceholder ||
        (connectedRef.current && !previousSessionId)
      ) {
        const promoteFromSessionKey = promotionSourceByTargetRef.current.get(sessionKey);
        promotionSourceByTargetRef.current.delete(sessionKey);
        // Reset the selected history synchronously, including during a reconnect.
        void controller.switchSession(sessionKey, { localPlaceholder, promoteFromSessionKey });
      }
      publishSideChatConnection();
      publishHistoryPresentationRef.current?.();
    }, [branchCreationPending, canonicalSessionKey, currentSessionId, currentSessionAgentId, localPlaceholder, publishSideChatConnection]);

    if (!connectedRef.current && !engineReadiness.ready) {
      return (
        <div
          className={`${className ?? ''} flex min-h-0 flex-1 items-center justify-center gap-2 px-4 text-sm text-secondary`}
          role={engineReadiness.failed ? 'alert' : 'status'}
        >
          <span>{i18nService.t(engineReadiness.failed ? 'engineUnavailableContent' : 'enginePreparingContent')}</span>
          {engineReadiness.pending && <LoadingDots />}
        </div>
      );
    }

    if (engineReadiness.ready && connectionError) {
      return (
        <div
          className={`${className ?? ''} flex items-center justify-center`}
          style={{ flex: 1, minHeight: 0 }}
        >
          <div className="text-center space-y-3">
            <div className="text-red-500 text-sm">{connectionError}</div>
            <button
              type="button"
              onClick={() => {
                const controller = controllerRef.current;
                if (controller && engineReadyRef.current) connectController(controller);
              }}
              className="px-3 py-1.5 text-xs rounded bg-surface-raised hover:bg-surface-raised/80 transition-colors"
            >
              Retry Connection
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        data-review-session-id={currentSessionId}
        className={`${className ?? ''} flex min-h-0 flex-col`}
      >
        {engineReadiness.ready && (historyStatus === 'error' || historyStatus === 'preparation-pending' ||
          (historyStatus === 'loading' &&
            canonicalSessionKey &&
            loadingHistorySessionKey === canonicalSessionKey)) && (
          <div
            className="flex items-center justify-center gap-2 px-4 py-3 text-sm text-secondary"
            role={historyStatus === 'loading' ? 'status' : 'alert'}
          >
            <span>
              {i18nService.t(
                historyStatus === 'preparation-pending' ? 'storageHistoryPreparationPending' :
                  historyStatus === 'error' ? 'storageHistoryFailed' : 'storageHistoryLoading',
              )}
            </span>
            {historyStatus === 'loading' && <LoadingDots />}
            {(historyStatus === 'error' || historyStatus === 'preparation-pending') && (
              <button
                type="button"
                className="ml-2 underline"
                onClick={() => void controller?.loadHistory(true)}
              >
                {i18nService.t('storageHistoryRetry')}
              </button>
            )}
          </div>
        )}
        <ChatMessageDisplay
          productSessionId={currentSessionId}
          className="flex-1 min-h-0"
          controller={controller}
          showHistoryEmptyState={Boolean(currentSessionId)}
          showProcessTurnStatus
          pendingSteersInComposer={Boolean(onQueuedInputsChange && currentSession &&
            !currentSession.branchCreationPending && !currentSession.external?.readOnly)}
          executionStart={currentSession?.external?.readOnly ? undefined : executionStart ?? null}
          subagentActivity={subagentActivity?.sessionKey === canonicalSessionKey ? subagentActivity : undefined}
          assistantName={assistantName}
          workingDirectory={workingDirectory}
          searchQuery={searchQuery}
          searchCaseSensitive={searchCaseSensitive}
          searchNavigationToken={searchNavigationToken}
          searchNavigationDirection={searchNavigationDirection}
          processSummariesExpanded={processSummariesExpanded}
          onSearchMatchCountChange={onSearchMatchCountChange}
          runTimings={runTimings}
          useOpenRunTimingForActivity={!currentSession?.external?.readOnly}
          onLastUserMessageAction={
            currentSession?.branchCreationPending ? undefined : onLastUserMessageAction
          }
          onMessageQuote={onMessageQuote}
          onAssistantMessageFork={
            currentSession?.branchCreationPending ? undefined : onAssistantMessageFork
          }
          onChatElementChange={handleChatElementChange}
        />
        {controller?.mcpApps && currentSessionId && (
          <McpAppsControls
            key={currentSessionId}
            apps={controller.mcpApps}
            prepare={prepareMcpApp}
            sessionId={currentSessionId}
            canOpenApp={canOpenMcpApp}
            canDraft={canDraftWidget}
            addDraft={addMcpAppDraft}
            filePath={mcpAppFilePath}
            onOnboard={onboardMcpApp}
            onMenuChange={onMcpAppMenuChange}
          />
        )}
      </div>
    );
  },
);

// ─── Gateway Connection ─────────────────────────────────────────────────────

/** Typed access to the Electron preload bridge for OpenClaw engine info. */
interface OpenClawEngineBridge {
  getPort: () => Promise<{ success: boolean; port?: number }>;
  getToken: () => Promise<{ success: boolean; token?: string }>;
}

function getEngineBridge(): OpenClawEngineBridge | undefined {
  const electron = (window as unknown as Record<string, unknown>).electron as
    Record<string, unknown> | undefined;
  const openclaw = electron?.openclaw as Record<string, unknown> | undefined;
  return openclaw?.engine as OpenClawEngineBridge | undefined;
}

export async function connectToGateway(controller: ChatController): Promise<boolean> {
  const engine = getEngineBridge();
  if (!engine) {
    console.error('[JustDoChatWrapper] openclaw.engine API not available');
    return false;
  }

  const [portResult, tokenResult] = await Promise.all([engine.getPort(), engine.getToken()]);

  if (!portResult?.success || !portResult.port) {
    console.error('[JustDoChatWrapper] Gateway port not available:', portResult);
    return false;
  }

  const url = `ws://127.0.0.1:${portResult.port}`;
  const token = tokenResult?.success ? tokenResult.token : undefined;

  // Use sessionKey already set on the controller (set by session-switch effect)
  const { sessionKey, localPlaceholder } = controller.state;

  await controller.connect(url, token ?? '', sessionKey || 'agent:main:justdo:default', {
    localPlaceholder: !!sessionKey && localPlaceholder,
  });
  return true;
}

export default JustDoChatWrapper;
