import { captureSendMotionOrigin } from '@/libs/openclaw-chat/components/message/send-motion';

import {
  appendMediaDirectiveLines,
  extractBase64FromDataUrl,
  isImageAttachment,
} from './draft/composerMedia';
import {
  selectComposerModel,
  waitForComposerModelSelection,
} from './selection/selectComposerModel';
import {
  captureComposerDraftLifetime,
  clearComposerDraftLifetime,
  type ComposerSubmissionMetadata,
} from './submission/composerSubmissionTiming';
export { appendMediaDirectiveLines } from './draft/composerMedia';
import { ArrowPathIcon, ChevronDownIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { FolderIcon } from '@heroicons/react/24/solid';
import {
  getAgentExecutionRuntimeDefinition,
  RuntimeModelKind,
} from '@shared/agents/agentExecutionSelection';
import { MAIN_USER_AGENT_ID } from '@shared/agents/agents';
import { resolveSendShortcut } from '@shared/app/shortcuts';
import { composeBrowserGatewayPrompt } from '@shared/browser/browserMessageContext';
import { recordingImagesInStepOrder } from '@shared/browser/browserRecording';
import {
  exceedsSessionGoalTextLimit,
  GoalExecutionPhase,
  type GoalExecutionSnapshot,
  SESSION_GOAL_MAX_NOTE_LENGTH,
  type SessionGoal,
  SessionGoalMutationAction,
  type SessionGoalMutationRequest,
  SessionGoalStatus,
} from '@shared/cowork/sessionGoal';
import {
  isGoalClearCommand,
  parseGoalStartObjective,
  resolveSlashInput,
  supportsOpenClawSlashCommands,
} from '@shared/cowork/slashCommands';
import type { OpenClawModelChoice } from '@shared/openclaw/models';
import { isLocalAudioAttachment } from '@shared/speech/localAsr';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { useEngineReadiness } from '@/app/shell/startup/routing/useEngineReadiness';
import BrowserAnnotationCard from '@/features/browser/annotation/BrowserAnnotationCard';
import { BrowserRecordingDraftCard } from '@/features/browser/recording/BrowserRecordingDraftCard';
import { recordingSubmissionIssue } from '@/features/browser/recording/browserRecordingSubmission';
import {
  prepareBrowserRecordingForSend,
  withoutRecordingFilesForSend,
} from '@/features/browser/recording/prepareBrowserRecordingForSend';
import AttachmentCard from '@/features/cowork/components/composer/attachments/AttachmentCard';
import { resolveAgentModelSelection } from '@/features/cowork/components/composer/selection/agentModelSelection';
import FolderSelectorPopover, {
  areFolderPathsEqual,
} from '@/features/cowork/components/composer/selection/FolderSelectorPopover';
import PermissionModeSelector from '@/features/cowork/components/composer/selection/PermissionModeSelector';
import { SpeechInputControls } from '@/features/cowork/components/composer/speech/SpeechInputControls';
import { useSpeechTranscriptionActivity } from '@/features/cowork/components/composer/speech/useSpeechTranscriptionActivity';
import { RunControlButton } from '@/features/cowork/components/composer/submission/RunControlButton';
import { useSessionStop } from '@/features/cowork/components/composer/submission/useSessionStop';
import { runGoalActionSingleFlight } from '@/features/cowork/components/goals/goalActionSingleFlight';
import {
  shouldDiscardGoalCompletionFeedback,
  submitGoalCompletionFeedback,
} from '@/features/cowork/components/goals/goalCompletionFeedback';
import { pauseGoalRun } from '@/features/cowork/components/goals/goalPause';
import {
  resolveGoalClearFetch,
  resolvePendingGoalObjectiveOnSessionChange,
  shouldApplyGoalClearResult,
} from '@/features/cowork/components/goals/goalPendingObjective';
import { acceptedGoalResumeRunId } from '@/features/cowork/components/goals/goalResume';
import GoalStatusCard from '@/features/cowork/components/goals/GoalStatusCard';
import { getCompactFolderName } from '@/features/cowork/components/shared/path';
import ContextUsageIndicator from '@/features/cowork/components/status/ContextUsageIndicator';
import {
  contextUsageMatchesSession,
  resolveContextUsageDisplay,
  resolveContextUsageLimit,
} from '@/features/cowork/components/status/contextUsageRefresh';
import {
  selectDraftAttachments,
  selectDraftBrowserAnnotations,
  selectDraftCatalogSelection,
  selectDraftPrompts,
} from '@/features/cowork/coworkSelectors';
import { coworkService } from '@/features/cowork/coworkService';
import { removeDraftMessageQuotes } from '@/features/cowork/coworkSlice';
import {
  clearDraftAttachments,
  clearDraftBrowserAnnotations,
  type DraftAttachment,
  hydrateDraftImageAttachment,
  removeDraftBrowserAnnotation,
  removeDraftBrowserRecording,
  setDraftCatalogSelection,
  setDraftPrompt,
} from '@/features/cowork/coworkSlice';
import { CoworkAttachmentPayload } from '@/features/cowork/coworkTypes';
import ModelSelector from '@/features/models/ModelSelector';
import { isSameModelIdentity, type Model } from '@/features/models/modelSlice';
import { enrichModelsFromOpenClawCatalog } from '@/features/models/openclawModelCatalog';
import {
  matchesOpenClawModelRef,
  resolveOpenClawModelRef,
  toOpenClawModelRef,
} from '@/features/models/openclawModelRef';
import { blocksAppComposerSubmission } from '@/features/plugins/app/composerAdmission';
import { useAppComposer } from '@/features/plugins/app/useAppComposer';
import { useExtensionEnablement } from '@/features/plugins/extensions/useExtensionEnablement';
import { ActiveSkillBadge } from '@/features/plugins/skills';
import { RealtimeVoiceOrb } from '@/features/speech/realtime/RealtimeVoiceOrb';
import { useRealtimeVoiceSession } from '@/features/speech/realtime/useRealtimeVoiceSession';
import { requestSpeechSettings } from '@/features/speech/speechSettingsNavigation';
import type { ChatContextUsageSnapshot } from '@/libs/openclaw-chat/gateway/chat-controller';
import { recordRestagedAudioDirective } from '@/libs/openclaw-chat/gateway/input/chat-queued-input';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';
import { rendererPreferences } from '@/services/rendererPreferences';
import PaperClipIcon from '@/shared/components/icons/PaperClipIcon';
import XMarkIcon from '@/shared/components/icons/XMarkIcon';
import Modal from '@/shared/components/ui/Modal';
import { useOwnerDocument, useOwnerWindow } from '@/shared/dom/ownerDocument';
import { type RootState, store } from '@/store';

import type { AppSubmission } from '../../../../../../plugins/sdk/app-plugin-sdk/contracts';
import { isImagePath } from './attachments/composerAttachmentFiles';
import { useComposerAttachments } from './attachments/useComposerAttachments';
import ComposerFeatureMenu, { useComposerInlineMenu } from './ComposerFeatureMenu';
import { buildComposerFeatures } from './composerFeatures';
import {
  composeCatalogPrompt,
  ComposerCatalogKind,
  type ComposerCatalogSelection,
  type DraftCatalogSelection,
} from './draft/composerCatalogSelection';
import { hasComposerContent } from './draft/composerContent';
import {
  COMPOSER_SURFACE_CLASS,
  COMPOSER_TEXTAREA_CLASS,
  COMPOSER_TEXTAREA_MAX_HEIGHT,
  COMPOSER_TEXTAREA_MIN_HEIGHT,
  resizeComposerTextarea,
} from './draft/composerStyles';
import FeatureTextarea from './draft/FeatureTextarea';
import {
  appendMessageQuotes,
  companionSelectionContext,
  EMPTY_MESSAGE_QUOTES,
  messageQuoteAttachments,
  quotedGatewayPrompt,
  submitMessageQuoteDrafts,
  submittedMessageQuotes,
} from './draft/messageQuote';
import { ConversationAgentSelector } from './selection/ConversationAgentSelector';
import { isComposerSendShortcut } from './sendShortcut';
import { useGoalReadiness } from './submission/useGoalReadiness';
import { useComposerCatalogFeatures } from './useComposerCatalogFeatures';

// CoworkAttachment is aliased from the Redux-persisted DraftAttachment type
// so that attachment state survives view switches (cowork ↔ skills, etc.)
type CoworkAttachment = DraftAttachment;

const EMPTY_MODELS: Model[] = [];
const SLASH_SEARCH_QUERY = /^\/([^/\s]*)$/u;

function readSideChatCommand(prompt: string): string | null {
  const prefix = /^\/(?:btw|side)(?::|\s|$)/i.exec(prompt);
  return prefix ? prompt.slice(prefix[0].length).trim() : null;
}

export interface CoworkPromptInputRef {
  supportsImages: () => boolean;
  canQueueFollowup: (afterWithdrawal?: boolean) => boolean;
  /** 在当前草稿后追加文字 */
  appendValue: (value: string) => void;
  /** 聚焦输入框 */
  focus: () => void;
}

interface CoworkPromptInputProps {
  onSubmit: (
    prompt: string,
    attachments?: CoworkAttachmentPayload[],
    gatewayPrompt?: string,
    worktree?: boolean,
    pluginSubmission?: AppSubmission,
    submission?: ComposerSubmissionMetadata,
  ) => boolean | void | Promise<boolean | void>;
  onQueue?: CoworkPromptInputProps['onSubmit'];
  onSideChatCommand?: (question: string) => boolean;
  onStop?: () => boolean | void | Promise<boolean | void>;
  /** Stable cancellation identity while a temporary session becomes canonical. */
  stopOperationKey?: string;
  isStreaming?: boolean;
  automaticRetryActive?: boolean;
  placeholder?: string;
  disabled?: boolean;
  /** Keep text editing available while execution and native controls are disabled. */
  allowDraftWhileDisabled?: boolean;
  disabledMessage?: string;
  size?: 'normal' | 'large';
  workingDirectory?: string;
  onWorkingDirectoryChange?: (dir: string) => Promise<boolean>;
  showFolderSelector?: boolean;
  showModelSelector?: boolean;
  companionModel?: {
    value?: string;
    defaultModel?: string;
    onChange: (model?: string) => void;
  };
  sessionId?: string;
  /** Overrides only the local draft identity while preserving the real session for model controls. */
  draftKeyOverride?: string;
  /** Agent that owns the session. Defaults to the agent selected on the home screen. */
  modelAgentId?: string;
  onConversationAgentChange?: (agentId: string) => void | Promise<void>;
  /** Native Gateway session key used to resolve session-scoped commands and skills. */
  slashCommandSessionKey?: string;
  /** Last Gateway-confirmed model for this session. */
  sessionModelRef?: string;
  /** Context-window usage from chat.history/sessions.changed for this session. */
  contextUsage?: ChatContextUsageSnapshot | null;
  /** Objective inferred from the optimistic first message while the real session is being created. */
  initialGoalObjective?: string | null;
  /** Live execution phase projected from the Gateway chat stream. */
  isCompacting?: boolean;
  /** Notifies the chat projection as soon as a Goal resume is accepted. */
  onGoalResumeAccepted?: (sessionId: string, runId: string) => void;
  /** Reports whether the canonical session currently owns Goal metadata. */
  onGoalPresenceChange?: (
    sessionId: string | undefined,
    hasGoal: boolean,
    ready: boolean,
    objective?: string,
  ) => void;
  /** When true, hides attachment/skill buttons but keeps the input box visible (disabled) */
  remoteManaged?: boolean;
  mode?: 'default' | 'side-chat' | 'temporary-side-chat';
}

interface GoalCompletionFeedbackState {
  completedGoalId: string;
  preparedObjective?: string;
}

interface SubmittedComposerDraft {
  body: string;
  catalogSelection?: DraftCatalogSelection;
  isCatalogDraftCurrent?: () => boolean;
}

const goalFeedbackStorageKey = (sessionId: string): string =>
  `justdo:goal-completion-feedback:${sessionId}`;

const CoworkPromptInput = React.forwardRef<CoworkPromptInputRef, CoworkPromptInputProps>(
  (props, ref) => {
    const ownerDocument = useOwnerDocument();
    const ownerWindow = useOwnerWindow();
    const {
      onSubmit: submitPrompt,
      onQueue: queuePrompt,
      onSideChatCommand,
      onStop,
      stopOperationKey,
      isStreaming = false,
      automaticRetryActive = false,
      placeholder = 'Enter your task...',
      disabled = false,
      allowDraftWhileDisabled = false,
      disabledMessage,
      size = 'normal',
      workingDirectory = '',
      onWorkingDirectoryChange,
      showFolderSelector = false,
      showModelSelector = false,
      companionModel,
      sessionId,
      draftKeyOverride,
      modelAgentId,
      onConversationAgentChange,
      slashCommandSessionKey,
      sessionModelRef,
      contextUsage = null,
      initialGoalObjective = null,
      isCompacting = false,
      onGoalResumeAccepted,
      onGoalPresenceChange,
      remoteManaged = false,
      mode = 'default',
    } = props;
    const isTemporarySideChat = mode === 'temporary-side-chat';
    const isSideChat = isTemporarySideChat || mode === 'side-chat';
    const engineReadiness = useEngineReadiness();
    const engineReadyRef = useRef(engineReadiness.ready);
    engineReadyRef.current = engineReadiness.ready;
    const dispatch = useDispatch();
    const draftKey = draftKeyOverride || sessionId || '__home__';
    const extensionEnablement = useExtensionEnablement();
    const clearCatalogSelection = useCallback(() => {
      dispatch(setDraftCatalogSelection({ draftKey }));
    }, [dispatch, draftKey]);
    const appComposer = useAppComposer(
      draftKey,
      !remoteManaged && !isSideChat,
      selectedMode => {
        clearCatalogSelection();
        ownerWindow.requestAnimationFrame(() => {
          if (currentDraftKeyRef.current !== draftKey) return;
          const input = textareaRef.current;
          input?.focus();
          if (selectedMode.selectionCaret === 'start') input?.setSelectionRange(0, 0);
        });
      },
    );
    const currentDraftKeyRef = useRef(draftKey);
    currentDraftKeyRef.current = draftKey;
    const composerSendContext = useRef({ key: draftKey, active: true });
    if (composerSendContext.current.key !== draftKey) {
      composerSendContext.current.active = false;
      composerSendContext.current = { key: draftKey, active: true };
    }
    useEffect(() => {
      const context = composerSendContext.current;
      context.active = true;
      return () => {
        context.active = false;
      };
    }, [draftKey]);
    const messageQuotes = useSelector(
      (state: RootState) => state.cowork.draftMessageQuotes?.[draftKey] ?? EMPTY_MESSAGE_QUOTES,
    );
    const agents = useSelector((state: RootState) => state.agent.agents);
    const allowMainAgentSwitch = useSelector(
      (state: RootState) => state.cowork.config.allowMainAgentSwitch === true,
    );
    const selectedAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
    const effectiveAgentId =
      modelAgentId ?? (allowMainAgentSwitch ? selectedAgentId : MAIN_USER_AGENT_ID);
    const currentAgent = agents.find(agent => agent.id === effectiveAgentId);
    const currentSessionExecution = useSelector((state: RootState) =>
      state.cowork.currentSession?.id === sessionId
        ? state.cowork.currentSession?.executionSelection
        : undefined,
    );
    // A profile default applies only to a new subject. Existing subjects use
    // the fixed selection projected by Main, including when the profile changes.
    const executionSelection = sessionId
      ? currentSessionExecution
      : currentAgent?.executionSelection;
    const externalExecution = !!executionSelection && !supportsOpenClawSlashCommands(executionSelection.runtimeId);
    const externalRuntimeId = externalExecution ? executionSelection.runtimeId : undefined;
    const externalRuntimeName = externalRuntimeId
      ? getAgentExecutionRuntimeDefinition(externalRuntimeId)?.name ?? externalRuntimeId
      : undefined;
    const homeRuntimeId = !sessionId && !isSideChat && !remoteManaged && !companionModel
      ? externalRuntimeId
      : undefined;
    const showWorktreeCheckbox = useSelector(
      (state: RootState) => state.cowork.config.showWorktreeCheckbox === true,
    );
    const [useWorktree, setUseWorktree] = useState(false);
    const canSelectWorktree =
      showWorktreeCheckbox && showFolderSelector && !sessionId && !remoteManaged && !isSideChat &&
      !externalExecution;
    useEffect(() => {
      if (!canSelectWorktree) setUseWorktree(false);
    }, [canSelectWorktree]);
    const onSubmit = useCallback(
      async (
        prompt: string,
        attachments?: CoworkAttachmentPayload[],
        gatewayPrompt?: string,
        queue = false,
        submission?: ComposerSubmissionMetadata,
        slashCommand = false,
        isCatalogDraftCurrent?: () => boolean,
      ) => {
        const submit = queue ? queuePrompt : submitPrompt;
        if (!submit) return false;
        const sendContext = composerSendContext.current;
        const isSubmissionCurrent = () =>
          sendContext.active &&
          composerSendContext.current === sendContext &&
          currentDraftKeyRef.current === draftKey &&
          appComposer.isCurrentSelection() &&
          isCatalogDraftCurrent?.() !== false;
        const quotes = submittedMessageQuotes(messageQuotes, slashCommand);
        const baseGateway = isTemporarySideChat
          ? prompt
          : quotedGatewayPrompt(prompt, gatewayPrompt, quotes, isSideChat) ?? prompt;
        try {
          const prepared = await appComposer.prepare({
            prompt: baseGateway,
            sessionId,
            queued: queue,
          });
          if (!isSubmissionCurrent()) return false;
          const result = await submitMessageQuoteDrafts(
            quotes,
            () =>
              isSubmissionCurrent() &&
              submit(
                isTemporarySideChat ? prompt : appendMessageQuotes(
                  prompt,
                  quotes,
                  i18nService.t('messageQuoteContext'),
                  isSideChat,
                ),
                !isSideChat && quotes.length
                  ? [...(attachments ?? []), ...messageQuoteAttachments(quotes)]
                  : attachments,
                prepared.prompt === prompt && !gatewayPrompt ? undefined : prepared.prompt,
                canSelectWorktree && useWorktree,
                prepared.submission,
                isTemporarySideChat && submission && quotes.length
                  ? { ...submission, selectionContext: companionSelectionContext(quotes) }
                  : submission,
              ),
            ids => dispatch(removeDraftMessageQuotes({ draftKey, ids })),
          );
          if (result !== false) appComposer.accepted();
          return result;
        } catch (error) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t(
                error instanceof Error ? error.message : 'appPluginSubmitUnavailable',
              ),
            }),
          );
          return false;
        }
      },
      [
        appComposer,
        messageQuotes,
        isSideChat,
        isTemporarySideChat,
        queuePrompt,
        submitPrompt,
        draftKey,
        sessionId,
        canSelectWorktree,
        useWorktree,
        dispatch,
      ],
    );
    const supportsAttachments = !remoteManaged && !isSideChat;
    const supportsSlashCommands = !remoteManaged && !isSideChat && !externalExecution;
    const supportsAgentControls = !remoteManaged && !isSideChat;
    const supportsSpeechInput = !remoteManaged;
    const value = useSelector((state: RootState) => selectDraftPrompts(state)[draftKey] ?? '');
    const commandContextKey = JSON.stringify([draftKey, sessionId, slashCommandSessionKey, effectiveAgentId]);
    const catalogContextKey = JSON.stringify([commandContextKey, workingDirectory]);
    const slashSearchContextKey = JSON.stringify([catalogContextKey, size]);
    const [slashSearch, setSlashSearch] = useState<{ contextKey: string; text: string; query: string }>();
    const composingTextarea = useRef<HTMLTextAreaElement | null>(null);
    const dismissSlashSearch = useCallback(() => setSlashSearch(undefined), []);
    const activeCatalogContext = supportsSlashCommands ? catalogContextKey : null;
    const activeCatalogContextRef = useRef(activeCatalogContext);
    activeCatalogContextRef.current = activeCatalogContext;
    const savedCatalogSelection = useSelector((state: RootState) =>
      selectDraftCatalogSelection(state, draftKey),
    );
    const selectionContextKey = savedCatalogSelection?.kind === ComposerCatalogKind.Skill
      ? catalogContextKey
      : commandContextKey;
    const catalogSelection = supportsSlashCommands && savedCatalogSelection?.contextKey === selectionContextKey
      ? savedCatalogSelection
      : undefined;
    useEffect(() => {
      if (savedCatalogSelection && !catalogSelection) clearCatalogSelection();
    }, [savedCatalogSelection, catalogSelection, clearCatalogSelection]);
    const getCatalogSelection = useCallback(
      () => selectDraftCatalogSelection(store.getState(), draftKey),
      [draftKey],
    );
    const catalogPrompt = composeCatalogPrompt(value, catalogSelection);
    const hasSideChatCommand = Boolean(
      !catalogSelection && onSideChatCommand && readSideChatCommand(value.trim()) !== null,
    );
    const removeComposerFeature = useCallback(() => {
      if (getCatalogSelection()) clearCatalogSelection();
      else appComposer.clear();
    }, [appComposer, clearCatalogSelection, getCatalogSelection]);
    const getValue = useCallback(
      () => selectDraftPrompts(store.getState())[draftKey] ?? '',
      [draftKey],
    );
    const setValue = useCallback(
      (draft: string) => dispatch(setDraftPrompt({ sessionId: draftKey, draft })),
      [dispatch, draftKey],
    );
    const attachments = useSelector((state: RootState) =>
      selectDraftAttachments(state, draftKey),
    ) as CoworkAttachment[];
    const browserAnnotations = useSelector((state: RootState) =>
      selectDraftBrowserAnnotations(state, draftKey),
    );
    const browserRecording = useSelector(
      (state: RootState) => state.cowork.draftBrowserRecordings?.[draftKey],
    );
    const [recordingTextOnly, setRecordingTextOnly] = useState(false);
    useEffect(() => setRecordingTextOnly(false), [browserRecording?.id]);
    const availableModels = useSelector((state: RootState) => state.model.availableModels);
    const [openClawModelCatalog, setOpenClawModelCatalog] = useState<OpenClawModelChoice[]>([]);
    const modelCatalogRequestRef = useRef(0);
    const modelCatalogReadFailedRef = useRef(false);
    const globalSelectedModel = useSelector((state: RootState) => state.model.selectedModel);
    const shouldLoadOpenClawModelCatalog =
      !remoteManaged &&
      (!externalExecution || isTemporarySideChat) &&
      (showModelSelector || (isSideChat && availableModels.length === 0));
    const loadOpenClawModelCatalog = useCallback(async (onLoaded?: () => void) => {
      if (!shouldLoadOpenClawModelCatalog || !effectiveAgentId) return;
      const requestId = ++modelCatalogRequestRef.current;
      modelCatalogReadFailedRef.current = false;
      try {
        const result = await coworkService.listModels({ agentId: effectiveAgentId });
        if (requestId !== modelCatalogRequestRef.current) return;
        modelCatalogReadFailedRef.current = !result.success;
        setOpenClawModelCatalog(result.success ? result.models : []);
        if (result.success) onLoaded?.();
      } catch {
        if (requestId !== modelCatalogRequestRef.current) return;
        modelCatalogReadFailedRef.current = true;
        setOpenClawModelCatalog([]);
      }
    }, [effectiveAgentId, shouldLoadOpenClawModelCatalog]);
    useEffect(() => {
      setOpenClawModelCatalog([]);
      if (!shouldLoadOpenClawModelCatalog || !effectiveAgentId) return;
      const refreshSessionModel = () => {
        if (!isTemporarySideChat && showModelSelector && sessionId)
          void coworkService.refreshSessionModel(sessionId, effectiveAgentId);
      };
      const unsubscribe = window.electron?.openclaw?.models?.onChanged?.(() => {
        void loadOpenClawModelCatalog(refreshSessionModel);
      });
      void loadOpenClawModelCatalog();
      refreshSessionModel();
      return () => {
        unsubscribe?.();
        modelCatalogRequestRef.current += 1;
      };
    }, [availableModels, effectiveAgentId, isTemporarySideChat, loadOpenClawModelCatalog,
      sessionId, shouldLoadOpenClawModelCatalog, showModelSelector]);
    const selectableModels = useMemo(
      () => enrichModelsFromOpenClawCatalog(availableModels, openClawModelCatalog),
      [availableModels, openClawModelCatalog],
    );
    const selectedCompanionModel = companionModel?.value
      ? resolveOpenClawModelRef(companionModel.value, selectableModels)
      : null;
    const companionDefaultLabel = companionModel?.defaultModel
      ? resolveOpenClawModelRef(companionModel.defaultModel, selectableModels)?.name ?? companionModel.defaultModel
      : i18nService.t('agentExecutionRuntimeDefaultLabel');
    const nativeDefault = openClawModelCatalog.find(model =>
      model.isExternal && model.tags?.includes('default'),
    );
    const nativeDefaultModel = nativeDefault
      ? resolveOpenClawModelRef(`${nativeDefault.provider}/${nativeDefault.id}`, selectableModels)
      : null;
    const { selectedModel: agentSelectedModel, hasInvalidExplicitModel: hasUnresolvedAgentModel } =
      resolveAgentModelSelection({
        agentId: effectiveAgentId ?? 'main',
        agentModel: currentAgent?.model ?? '',
        availableModels: selectableModels,
        fallbackModel: nativeDefaultModel ?? globalSelectedModel,
      });
    const confirmedPropModel = sessionModelRef
      ? resolveOpenClawModelRef(sessionModelRef, selectableModels)
      : null;
    const hasUnresolvedSessionModel = !!sessionModelRef && !confirmedPropModel;
    const baseSelectedModel = hasUnresolvedSessionModel
      ? null
      : (confirmedPropModel ?? agentSelectedModel);
    const modelSelectionContextKey = `${sessionId ?? '__home__'}\0${effectiveAgentId ?? ''}`;
    const homeRuntimeModelContextKey = homeRuntimeId
      ? `${modelSelectionContextKey}\0${homeRuntimeId}\0${currentAgent?.executionRevision ?? 0}`
      : undefined;
    const [homeRuntimeModels, setHomeRuntimeModels] = useState<{
      contextKey: string | undefined;
      catalog?: { choices: Model[]; defaultName?: string; stale?: true };
      selected?: Model;
      request?: symbol;
    }>(() => ({ contextKey: homeRuntimeModelContextKey }));
    if (homeRuntimeModels.contextKey !== homeRuntimeModelContextKey) {
      setHomeRuntimeModels({ contextKey: homeRuntimeModelContextKey });
    }
    const homeCatalog = homeRuntimeModels.catalog;
    useEffect(() => {
      if (!homeCatalog || homeCatalog.stale) return;
      // Gateway also announces unrelated config writes. Refresh on next open,
      // without discarding the active menu or a still-running native lookup.
      return window.electron?.openclaw?.models?.onChanged?.(() => {
        setHomeRuntimeModels(current => current.catalog === homeCatalog
          ? { ...current, catalog: { ...homeCatalog, stale: true } } : current);
      });
    }, [homeCatalog]);
    const configuredRuntimeModelId = externalExecution && executionSelection.model.kind === RuntimeModelKind.Native
      ? executionSelection.model.id
      : undefined;
    const loadHomeRuntimeModels = async () => {
      if (!homeRuntimeId || homeRuntimeModels.request || (homeCatalog && !homeCatalog.stale)) return;
      const request = Symbol();
      setHomeRuntimeModels(current => ({ ...current, catalog: undefined, request }));
      const result = await coworkService.listModels({ runtimeId: homeRuntimeId });
      setHomeRuntimeModels(current => {
        if (current.request !== request) return current;
        if (!result.success) return { ...current, request: undefined };
        const choices: Model[] = [];
        let defaultName: string | undefined;
        for (const { id, name } of result.models) {
          if (id === configuredRuntimeModelId) defaultName = name;
          else choices.push({ id, name, provider: externalRuntimeName, providerKey: homeRuntimeId });
        }
        return { ...current, request: undefined, catalog: { choices, defaultName } };
      });
    };
    const homeRuntimeModelId = homeRuntimeModels.selected?.id;
    const manualModelSelection = useSelector(
      (state: RootState) => state.cowork.manualModelSelections[modelSelectionContextKey],
    );
    const hasManualModelSelection = useSelector((state: RootState) =>
      Object.prototype.hasOwnProperty.call(
        state.cowork.manualModelSelections,
        modelSelectionContextKey,
      ),
    );
    const sendPreparationRef = useRef<{ contextKey: string; token: symbol } | null>(null);
    const [sendPreparation, setSendPreparation] = useState<typeof sendPreparationRef.current>(null);
    const renderedModelContextRef = useRef({ key: modelSelectionContextKey });
    if (renderedModelContextRef.current.key !== modelSelectionContextKey) {
      renderedModelContextRef.current = { key: modelSelectionContextKey };
      sendPreparationRef.current = null;
    }
    const preparingSend =
      sendPreparation === sendPreparationRef.current &&
      sendPreparation?.contextKey === modelSelectionContextKey;
    const [goalActionPending, setGoalActionPending] = useState(false);
    const goalActionPendingRef = useRef(false);
    const [completionFeedback, setCompletionFeedback] =
      useState<GoalCompletionFeedbackState | null>(null);
    const completionFeedbackRef = useRef<GoalCompletionFeedbackState | null>(null);
    const [endingGoalId, setEndingGoalId] = useState<string | null>(null);
    const goalEndCancelButtonRef = useRef<HTMLButtonElement>(null);
    const goalEndConfirmButtonRef = useRef<HTMLButtonElement>(null);
    const modelSelectionContextRef = useRef(0);
    const renderedSessionIdRef = useRef(sessionId);
    renderedSessionIdRef.current = sessionId;
    const recordingWorkspaceRef = useRef(workingDirectory);
    recordingWorkspaceRef.current = workingDirectory;
    const selectedModel = externalExecution
      ? null
      : hasManualModelSelection
        ? manualModelSelection
        : baseSelectedModel;
    const availableSelectedModel = selectedModel && selectableModels.find(model =>
      (!selectedModel.isExternal || model.isExternal) && isSameModelIdentity(model, selectedModel),
    );
    const hasUnavailableExternalHomeModel = !sessionId && !isSideChat &&
      selectedModel?.isExternal === true && !availableSelectedModel;
    const effectiveSelectedModel = hasUnavailableExternalHomeModel
      ? null
      : (availableSelectedModel ?? selectedModel ?? null);
    const hasNoAvailableModels =
      !isTemporarySideChat && !remoteManaged && !externalExecution && selectableModels.length === 0;
    const externalHomeModelRef = !sessionId && effectiveSelectedModel?.isExternal
      ? toOpenClawModelRef(effectiveSelectedModel)
      : undefined;
    const modelSupportsImage = !!effectiveSelectedModel?.supportsImage;
    const draftPresenceRef = useRef<{ key: string; hasContent: boolean } | null>(null);
    const [showFolderMenu, setShowFolderMenu] = useState(false);
    const [pendingWorkingDirectory, setPendingWorkingDirectory] = useState<string | null>(null);
    const changingWorkingDirectory = pendingWorkingDirectory !== null;
    const displayedWorkingDirectory = pendingWorkingDirectory ?? workingDirectory;
    const folderButtonTitle =
      displayedWorkingDirectory ||
      i18nService.t(changingWorkingDirectory ? 'workspacePickerApplying' : 'coworkSelectProject');
    const workingDirectoryChangePending = useRef(false);
    const [showFolderRequiredWarning, setShowFolderRequiredWarning] = useState(false);
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const [isAddingFile, setIsAddingFile] = useState(false);
    const [imageVisionHint, setImageVisionHint] = useState(false);
    const [sessionGoal, setSessionGoal] = useState<SessionGoal | null>(null);
    const [goalExecution, setGoalExecution] = useState<GoalExecutionSnapshot | null>(null);
    const [goalExecutionRead, setGoalExecutionRead] = useState<{
      goalId: string;
      status: 'ready' | 'failed';
    } | null>(null);
    const sessionGoalRef = useRef<SessionGoal | null>(null);
    const [pendingGoalObjective, setPendingGoalObjective] = useState<string | null>(
      initialGoalObjective,
    );
    const pendingGoalCancellationRef = useRef<{
      sessionId: string | undefined;
      objective: string;
    } | null>(null);
    const goalStateSessionIdRef = useRef(sessionId);
    const initialGoalObjectiveRef = useRef(initialGoalObjective);
    initialGoalObjectiveRef.current = initialGoalObjective;
    const goalStateMatchesSession = !externalExecution && goalStateSessionIdRef.current === sessionId;
    const hasSessionGoal = goalStateMatchesSession && Boolean(sessionGoal || pendingGoalObjective);
    const {
      goalReadReady: nativeGoalReadReady,
      goalReadPending,
      goalReadFailed,
      goalSubmissionBlocked,
      readGoal,
      invalidateGoalRead,
    } = useGoalReadiness(externalExecution ? undefined : sessionId, isSideChat, engineReadiness.ready);
    const goalReadReady = externalExecution || nativeGoalReadReady;
    const goalControlsReady = !sessionGoal || (
      goalReadReady &&
      (sessionGoal.status !== SessionGoalStatus.Active ||
        (goalExecutionRead?.status === 'ready' && goalExecutionRead.goalId === sessionGoal.id))
    );
    const browserAnnotationsUseGoalTextChannel =
      !!sessionGoal &&
      (sessionGoal.status === SessionGoalStatus.Blocked ||
        sessionGoal.status === SessionGoalStatus.UsageLimited ||
        sessionGoal.status === SessionGoalStatus.BudgetLimited ||
        (goalControlsReady && goalExecution?.phase === GoalExecutionPhase.AwaitingInput &&
          (!goalExecution.goalId || goalExecution.goalId === sessionGoal.id)));
    const browserAnnotationsDeferredForGoal = completionFeedback !== null;
    const retryGoalReadRef = useRef<(() => Promise<void>) | null>(null);
    const summaryGoalObjective = goalStateMatchesSession
      ? (sessionGoal?.objective ?? pendingGoalObjective ?? undefined)
      : undefined;
    useEffect(() => {
      onGoalPresenceChange?.(sessionId, hasSessionGoal, goalReadReady, summaryGoalObjective);
    }, [hasSessionGoal, goalReadReady, onGoalPresenceChange, sessionId, summaryGoalObjective]);
    const { isStopping, isStopPending, requestStop } = useSessionStop(
      stopOperationKey ?? sessionId,
      onStop,
    );
    const goalAutoRunning =
      hasSessionGoal &&
      sessionGoal?.status === SessionGoalStatus.Active &&
      (!goalExecution?.goalId || goalExecution.goalId === sessionGoal.id) &&
      (goalExecution?.phase === GoalExecutionPhase.Running ||
        goalExecution?.phase === GoalExecutionPhase.Continuing ||
        goalExecution?.phase === GoalExecutionPhase.Retrying);
    const goalExecutionReadFailed =
      goalExecutionRead?.status === 'failed' && goalExecutionRead.goalId === sessionGoal?.id;
    const isAwaitingAutomaticRetry = automaticRetryActive && !isStreaming;
    const nativeRunActive = automaticRetryActive || isStreaming || isCompacting;
    const canStopRun = goalAutoRunning || nativeRunActive;
    const isRunActive = isStopping || canStopRun;
    // A retained Goal snapshot can still warrant Stop after reconnect. A failed
    // local read of that same Goal cannot establish that a foreground run exists.
    const canSendWithStaleGoalActivity =
      goalReadReady && goalExecutionReadFailed && goalAutoRunning &&
      goalExecution?.goalId === sessionGoal?.id && !nativeRunActive && !isStopping;
    const isSubmissionRunActive = isRunActive && !canSendWithStaleGoalActivity;
    const compactContextAvailable = Boolean(sessionId && slashCommandSessionKey && supportsSlashCommands) &&
      !disabled && !isRunActive && !changingWorkingDirectory && !goalActionPending;
    const compactContext = { available: compactContextAvailable, nativeSessionId: contextUsage?.sessionId };
    const compactContextRef = useRef(compactContext);
    compactContextRef.current = compactContext;
    const skillsBlocked = completionFeedback !== null ||
      (hasSessionGoal && sessionGoal?.status !== SessionGoalStatus.Complete);
    const blocksOrdinarySubmission = goalSubmissionBlocked &&
      (hasSessionGoal || Boolean(appComposer.selected));
    const goalBlocksDraftSubmission = blocksOrdinarySubmission ||
      (goalSubmissionBlocked && completionFeedback !== null) ||
      ((goalSubmissionBlocked || canSendWithStaleGoalActivity) &&
        resolveSlashInput(catalogPrompt ?? '', { interpretSlashCommands: supportsSlashCommands }).command?.name === 'goal');
    const transcriptionActivity = useSpeechTranscriptionActivity();
    const realtimeVoice = useRealtimeVoiceSession({
      sessionId,
      allowRealtime: supportsSpeechInput && !remoteManaged && !isSideChat,
      startDisabled: (disabled && !allowDraftWhileDisabled) || isRunActive,
    });
    const canQueue =
      Boolean(queuePrompt) && goalReadReady && !isSideChat && !isStopping && !hasSessionGoal &&
      !isAwaitingAutomaticRetry;
    const submissionAvailability = {
      disabled: disabled || blocksOrdinarySubmission,
      goalSubmissionBlocked,
      isSubmissionRunActive,
      canQueue,
      skillsBlocked,
    };
    const submissionAvailabilityRef = useRef(submissionAvailability);
    submissionAvailabilityRef.current = submissionAvailability;

    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const folderButtonRef = useRef<HTMLButtonElement>(null);
    const dragDepthRef = useRef(0);
    const warningTimerRef = useRef<ReturnType<typeof setTimeout>>();
    const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);
    const contextMenuRef = useRef<HTMLDivElement>(null);
    const goalClearPendingRef = useRef(false);
    const goalClearTargetIdRef = useRef<string | null>(null);
    const submittedDraftsRef = useRef(new Set<string>());
    const updateCompletionFeedback = useCallback((next: GoalCompletionFeedbackState | null) => {
      completionFeedbackRef.current = next;
      setCompletionFeedback(next);
    }, []);
    const applyAcceptedGoalClear = useCallback(() => {
      sessionGoalRef.current = null;
      setSessionGoal(null);
      setPendingGoalObjective(null);
      setGoalExecution(null);
      if (!isSideChat && sessionId && !sessionId.startsWith('temp-')) {
        rendererPreferences.removeItem(goalFeedbackStorageKey(sessionId));
      }
      updateCompletionFeedback(null);
    }, [isSideChat, sessionId, updateCompletionFeedback]);
    const beginGoalClear = useCallback(() => {
      goalClearPendingRef.current = true;
      goalClearTargetIdRef.current = sessionGoalRef.current?.id ?? null;
    }, []);
    const cancelGoalClear = useCallback(() => {
      goalClearPendingRef.current = false;
      goalClearTargetIdRef.current = null;
    }, []);
    const runGoalAction = useCallback(
      (action: () => void | Promise<void>) =>
        runGoalActionSingleFlight(goalActionPendingRef, setGoalActionPending, action),
      [],
    );
    const mutateGoal = useCallback(
      async (request: SessionGoalMutationRequest): Promise<boolean> => {
        if (!goalControlsReady || !sessionId || sessionId.startsWith('temp-')) return false;
        if (request.action === SessionGoalMutationAction.Clear) beginGoalClear();
        let result: Awaited<ReturnType<typeof window.electron.cowork.mutateSessionGoal>>;
        try {
          result = await window.electron.cowork.mutateSessionGoal(sessionId, request);
        } catch {
          if (
            renderedSessionIdRef.current === sessionId &&
            request.action === SessionGoalMutationAction.Clear
          )
            cancelGoalClear();
          return false;
        }
        // Apply a delayed mutation result only to its originating session.
        if (renderedSessionIdRef.current !== sessionId) return result.success;
        if (!result.success || result.goal === undefined) {
          if (request.action === SessionGoalMutationAction.Clear) cancelGoalClear();
          return false;
        }
        if (result.goal === null) {
          if (
            request.action === SessionGoalMutationAction.Clear &&
            !shouldApplyGoalClearResult(request.goalId, sessionGoalRef.current?.id ?? null)
          ) {
            cancelGoalClear();
            return true;
          }
          applyAcceptedGoalClear();
        } else {
          if (request.action === SessionGoalMutationAction.Clear) cancelGoalClear();
          sessionGoalRef.current = result.goal;
          setSessionGoal(result.goal);
          if (result.execution) setGoalExecution(result.execution);
          if (request.action === SessionGoalMutationAction.Resume) {
            const runId = acceptedGoalResumeRunId(result, sessionId);
            if (runId) onGoalResumeAccepted?.(sessionId, runId);
          }
        }
        return true;
      },
      [applyAcceptedGoalClear, beginGoalClear, cancelGoalClear, goalControlsReady, onGoalResumeAccepted, sessionId],
    );
    useEffect(() => {
      const previousSessionId = goalStateSessionIdRef.current;
      goalStateSessionIdRef.current = sessionId;
      const pendingCancellation = pendingGoalCancellationRef.current;
      const carriesPendingCancellation =
        !!pendingCancellation &&
        (pendingCancellation.sessionId === sessionId ||
          (pendingCancellation.sessionId === previousSessionId &&
            !!previousSessionId?.startsWith('temp-') &&
            !!sessionId &&
            !sessionId.startsWith('temp-')));
      if (carriesPendingCancellation) {
        pendingCancellation.sessionId = sessionId;
      } else {
        pendingGoalCancellationRef.current = null;
      }
      cancelGoalClear();
      modelSelectionContextRef.current += 1;
      setSessionGoal(null);
      sessionGoalRef.current = null;
      setGoalExecution(null);
      setGoalExecutionRead(null);
      let restoredFeedback: GoalCompletionFeedbackState | null = null;
      if (!isSideChat && sessionId && !sessionId.startsWith('temp-')) {
        try {
          const raw = rendererPreferences.getItem(goalFeedbackStorageKey(sessionId));
          const parsed = raw ? (JSON.parse(raw) as Partial<GoalCompletionFeedbackState>) : null;
          if (parsed?.completedGoalId) {
            restoredFeedback = {
              completedGoalId: parsed.completedGoalId,
              ...(parsed.preparedObjective ? { preparedObjective: parsed.preparedObjective } : {}),
            };
          }
        } catch {
          rendererPreferences.removeItem(goalFeedbackStorageKey(sessionId));
        }
      }
      updateCompletionFeedback(restoredFeedback);
      setEndingGoalId(null);
      setPendingGoalObjective(current =>
        isSideChat
          ? null
          : resolvePendingGoalObjectiveOnSessionChange({
              previousSessionId,
              nextSessionId: sessionId,
              currentObjective: current,
              initialObjective: initialGoalObjectiveRef.current,
              startupCancelled: carriesPendingCancellation,
            }),
      );
    }, [cancelGoalClear, sessionId, effectiveAgentId, isSideChat, updateCompletionFeedback]);

    useEffect(() => {
      if (endingGoalId) goalEndCancelButtonRef.current?.focus();
    }, [endingGoalId]);

    useEffect(() => {
      if (!disabled) return;
      setShowFolderMenu(false);
      setContextMenuPos(null);
      setIsDraggingFiles(false);
      dragDepthRef.current = 0;
      setEndingGoalId(null);
    }, [disabled]);

    const insertSpeechTranscript = useCallback(
      (transcript: string) => {
        const currentValue = getValue();
        const textarea = textareaRef.current;
        const start = textarea?.selectionStart ?? currentValue.length;
        const end = textarea?.selectionEnd ?? start;
        const left = currentValue.slice(0, start);
        const right = currentValue.slice(end);
        const prefix = left && !/\s$/.test(left) ? ' ' : '';
        const suffix = right && !/^\s/.test(right) ? ' ' : '';
        const insertion = `${prefix}${transcript.trim()}${suffix}`;
        const nextValue = `${left}${insertion}${right}`;
        const nextCaret = left.length + insertion.length;
        setValue(nextValue);
        ownerWindow.requestAnimationFrame(() => {
          textareaRef.current?.focus();
          textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
        });
      },
      [getValue, ownerWindow, setValue],
    );

    const canQueueFollowup = useCallback((afterWithdrawal = false) =>
      !isStopPending() && !goalActionPendingRef.current && !sessionGoalRef.current &&
      submissionAvailabilityRef.current.canQueue && (afterWithdrawal || !submissionAvailabilityRef.current.disabled),
    [isStopPending]);

    // 暴露方法给父组件
    React.useImperativeHandle(ref, () => ({
      supportsImages: () => modelSupportsImage,
      canQueueFollowup,
      appendValue: (appendedValue: string) => {
        const clean = appendedValue.trim();
        if (!clean) return;
        const currentValue = getValue();
        const nextValue = currentValue.trim() ? `${currentValue.trimEnd()}\n\n${clean}` : clean;
        setValue(nextValue);
        ownerWindow.requestAnimationFrame(() => {
          const textarea = textareaRef.current;
          if (!textarea) return;
          resizeTextarea(textarea);
          textarea.focus();
          textarea.setSelectionRange(nextValue.length, nextValue.length);
        });
      },
      focus: () => {
        textareaRef.current?.focus();
      },
    }));

    const isLarge = size === 'large';
    const minHeight = isLarge ? COMPOSER_TEXTAREA_MIN_HEIGHT : 24;
    const maxHeight = COMPOSER_TEXTAREA_MAX_HEIGHT;
    const resizeTextarea = useCallback(
      (textarea: HTMLTextAreaElement) => {
        resizeComposerTextarea(textarea, minHeight);
      },
      [minHeight],
    );

    useEffect(() => () => clearTimeout(warningTimerRef.current), []);

    useEffect(() => {
      if (workingDirectory?.trim()) {
        setShowFolderRequiredWarning(false);
      }
    }, [workingDirectory]);

    useEffect(() => {
      const previous = draftPresenceRef.current;
      const hasContent = Boolean(catalogSelection) || hasComposerContent(
        value,
        attachments.length,
        browserAnnotations.length,
        Boolean(browserRecording),
        false,
        messageQuotes.length,
      );
      if (!hasContent && previous?.key === draftKey && previous.hasContent) {
        clearComposerDraftLifetime(draftKey);
      }
      draftPresenceRef.current = { key: draftKey, hasContent };
    }, [draftKey, value, catalogSelection, attachments.length, browserAnnotations.length, browserRecording, messageQuotes.length]);

    const submitPreparedPrompt = useCallback(
      async (promptValue: string, submission: ComposerSubmissionMetadata, draft: SubmittedComposerDraft) => {
        const trimmedValue = promptValue.trim();
        const { command } = resolveSlashInput(trimmedValue, { interpretSlashCommands: supportsSlashCommands });
        const rawSlashCommand = command !== null;
        if (
          blocksAppComposerSubmission(appComposer.selected, {
            running: isRunActive,
            slashCommand: rawSlashCommand,
            completionFeedback: completionFeedbackRef.current !== null,
            goalStatus: sessionGoalRef.current?.status,
          })
        ) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('appPluginSubmitUnavailable'),
            }),
          );
          return;
        }
        if (isSideChat) {
          if (
            !trimmedValue ||
            isRunActive ||
            isStopPending() ||
            disabled ||
            hasNoAvailableModels ||
            submittedDraftsRef.current.has(draftKey)
          ) {
            return;
          }
          submittedDraftsRef.current.add(draftKey);
          try {
            const result = await onSubmit(trimmedValue, undefined, undefined, false, submission);
            if (
              result === false ||
              submission?.isDraftCurrent?.() === false ||
              getValue() !== promptValue
            ) return;
            clearComposerDraftLifetime(draftKey);
            setValue('');
          } finally {
            submittedDraftsRef.current.delete(draftKey);
          }
          return;
        }
        const isGoalCommand = command?.name === 'goal';
        if (
          blocksOrdinarySubmission ||
          (goalSubmissionBlocked && (isGoalCommand || completionFeedbackRef.current)) ||
          (canSendWithStaleGoalActivity && isGoalCommand)
        ) return;
        if (browserRecording && rawSlashCommand) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', { detail: i18nService.t('recordingSpecial') }),
          );
          return;
        }
        if (isRunActive && canQueue && (rawSlashCommand || draft.catalogSelection)) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('coworkQueueCommandUnsupported'),
            }),
          );
          return;
        }
        if (browserRecording && completionFeedbackRef.current) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', { detail: i18nService.t('recordingSpecial') }),
          );
          return;
        }
        if (browserRecording?.images.length && !recordingTextOnly && !modelSupportsImage) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', { detail: i18nService.t('recordingVision') }),
          );
          return;
        }

        if (showFolderSelector && !workingDirectory?.trim()) {
          setShowFolderRequiredWarning(true);
          clearTimeout(warningTimerRef.current);
          warningTimerRef.current = setTimeout(() => {
            setShowFolderRequiredWarning(false);
            warningTimerRef.current = undefined;
          }, 3000);
          return;
        }

        const submissionContext = modelSelectionContextRef.current;
        const submittedCompletionFeedback = completionFeedbackRef.current;
        const submissionIsCurrent = () =>
          modelSelectionContextRef.current === submissionContext &&
          renderedSessionIdRef.current === sessionId;
        // Attachments and browser context are independent message content.
        if (
          !hasComposerContent(
            trimmedValue,
            attachments.length,
            submittedCompletionFeedback ? 0 : browserAnnotations.length,
            Boolean(browserRecording),
            Boolean(submittedCompletionFeedback),
            messageQuotes.length,
          ) ||
          (isSubmissionRunActive && !canQueue) ||
          isStopPending() ||
          goalActionPendingRef.current ||
          disabled ||
          hasNoAvailableModels ||
          hasUnavailableExternalHomeModel
        )
          return;
        if (submittedDraftsRef.current.has(draftKey)) return;
        submittedDraftsRef.current.add(draftKey);
        try {
          setShowFolderRequiredWarning(false);

          const goalForResume = sessionGoalRef.current;
          const executionAwaitsInputForGoal =
            goalControlsReady &&
            goalExecution?.phase === GoalExecutionPhase.AwaitingInput &&
            (!goalExecution.goalId || goalExecution.goalId === goalForResume?.id);
          const resumeWithInput =
            !goalSubmissionBlocked &&
            goalForResume &&
            (goalForResume.status === SessionGoalStatus.Blocked ||
              goalForResume.status === SessionGoalStatus.UsageLimited ||
              goalForResume.status === SessionGoalStatus.BudgetLimited ||
              executionAwaitsInputForGoal) &&
            !isRunActive &&
            !rawSlashCommand;
          if (resumeWithInput && browserRecording) {
            window.dispatchEvent(
              new CustomEvent('app:showToast', { detail: i18nService.t('recordingSpecial') }),
            );
            return;
          }
          if (resumeWithInput && attachments.length > 0) {
            window.dispatchEvent(
              new CustomEvent('app:showToast', {
                detail: i18nService.t('coworkGoalResumeAttachmentUnsupported'),
              }),
            );
            return;
          }

          const attachmentPayloads: CoworkAttachmentPayload[] = [];
          const mediaDirectivePaths: string[] = [];
          let attachmentPreparationFailed = false;
          let imagePreparationFailed = false;
          for (const attachment of attachments) {
            if (!attachment.path.startsWith('inline:') && isLocalAudioAttachment(attachment.path)) {
              const staged = await window.electron.localAsr.stageAttachment(
                attachment.path,
                workingDirectory,
              );
              if (!staged.success || !staged.path) {
                window.dispatchEvent(
                  new CustomEvent('app:showToast', {
                    detail: i18nService.t('localAsrAttachmentCopyFailed'),
                  }),
                );
                return;
              }
              if (staged.draftPath) {
                recordRestagedAudioDirective(
                  appendMediaDirectiveLines('', [staged.path]),
                  appendMediaDirectiveLines('', [staged.draftPath]),
                );
              }
              mediaDirectivePaths.push(staged.path);
              continue;
            }
            const attachmentIsImage = isImageAttachment(attachment);
            let dataUrl = attachment.dataUrl;

            if (attachmentIsImage && !dataUrl && !attachment.path.startsWith('inline:')) {
              try {
                const result = await window.electron.dialog.readFileAsDataUrl(attachment.path);
                dataUrl = result.success ? result.dataUrl : undefined;
              } catch (error) {
                console.error('Failed to read image before submit:', error);
              }
            }

            if (!dataUrl) {
              if (!attachment.path.startsWith('inline:')) {
                mediaDirectivePaths.push(attachment.path);
              } else {
                attachmentPreparationFailed = true;
                imagePreparationFailed ||= attachmentIsImage;
              }
              continue;
            }

            const extracted = extractBase64FromDataUrl(dataUrl);
            if (extracted) {
              attachmentPayloads.push({
                name: attachment.name,
                mimeType: extracted.mimeType,
                base64Data: extracted.base64Data,
              });
            } else if (!attachment.path.startsWith('inline:')) {
              mediaDirectivePaths.push(attachment.path);
            } else if (!extracted) {
              attachmentPreparationFailed = true;
              imagePreparationFailed ||= attachmentIsImage;
            }
          }

          const submittedRecording = browserRecording
            ? {
                ...browserRecording,
                images: recordingTextOnly ? [] : recordingImagesInStepOrder(browserRecording),
              }
            : undefined;
          for (const image of submittedRecording?.images ?? []) {
            const extracted = extractBase64FromDataUrl(image.dataUrl);
            if (!extracted) {
              attachmentPreparationFailed = true;
              continue;
            }
            attachmentPayloads.push({
              name: image.fileName,
              mimeType: extracted.mimeType,
              base64Data: extracted.base64Data,
            });
          }
          const submittedBrowserAnnotations = rawSlashCommand ? [] : browserAnnotations;
          const userAttachmentPayloadCount = attachmentPayloads.length;
          if (!resumeWithInput) {
            for (const annotation of submittedBrowserAnnotations) {
              const extracted = extractBase64FromDataUrl(annotation.dataUrl);
              if (!extracted) {
                attachmentPreparationFailed = true;
                imagePreparationFailed = true;
                continue;
              }
              attachmentPayloads.push({
                name: annotation.fileName,
                mimeType: extracted.mimeType,
                base64Data: extracted.base64Data,
              });
            }
          }

          let preparedRecording = submittedRecording
            ? await prepareBrowserRecordingForSend(
                submittedRecording, draftKey, workingDirectory, canSelectWorktree && useWorktree,
              )
            : undefined;
          if (preparedRecording?.recordingRef && recordingWorkspaceRef.current !== workingDirectory) {
            preparedRecording = withoutRecordingFilesForSend(preparedRecording);
          }
          if (
            !submissionIsCurrent() ||
            draft.isCatalogDraftCurrent?.() === false ||
            submission?.isDraftCurrent?.() === false ||
            (browserRecording &&
              store.getState().cowork.draftBrowserRecordings[draftKey] !== browserRecording) ||
            isStopPending() ||
            goalActionPendingRef.current ||
            submissionAvailabilityRef.current.disabled ||
            (submissionAvailabilityRef.current.goalSubmissionBlocked &&
              (isGoalCommand || submittedCompletionFeedback || resumeWithInput))
          )
            return;
          // Goal state can change while attachment preparation is in flight.
          if ((isSubmissionRunActive || submissionAvailabilityRef.current.isSubmissionRunActive) &&
              (!submissionAvailabilityRef.current.canQueue || rawSlashCommand || draft.catalogSelection))
            return;
          const recordingIssue = recordingSubmissionIssue(
            preparedRecording,
            attachmentPayloads,
            modelSupportsImage,
          );
          const hasIndependentInput = trimmedValue || mediaDirectivePaths.length ||
            attachments.length || submittedBrowserAnnotations.length;
          if (recordingIssue === 'recordingNetworkOnlySubmission' && hasIndependentInput) {
            preparedRecording = undefined;
            window.dispatchEvent(
              new CustomEvent('app:showToast', { detail: i18nService.t(recordingIssue) }),
            );
          } else if (recordingIssue) {
            window.dispatchEvent(
              new CustomEvent('app:showToast', { detail: i18nService.t(recordingIssue) }),
            );
            return;
          }
          if (attachmentPreparationFailed) {
            if (!modelSupportsImage && imagePreparationFailed) {
              setImageVisionHint(true);
            }
            return;
          }

          const clearSubmittedInput = () => {
            if (
              submission?.isDraftCurrent?.() === false ||
              getValue() !== draft.body ||
              selectDraftAttachments(store.getState(), draftKey) !== attachments
            )
              return;
            const stillVisible = submissionIsCurrent();
            clearComposerDraftLifetime(draftKey);
            if (draft.catalogSelection) clearCatalogSelection();
            setValue('');
            dispatch(clearDraftAttachments(draftKey));
            if (
              composerSendContext.current.active &&
              currentDraftKeyRef.current === draftKey &&
              stillVisible
            ) {
              setImageVisionHint(false);
            }
          };
          const finalPrompt = appendMediaDirectiveLines(trimmedValue, mediaDirectivePaths);
          const browserGatewayPrompt = composeBrowserGatewayPrompt(
            finalPrompt,
            submittedBrowserAnnotations,
            preparedRecording,
          );
          const clearSubmittedBrowserAnnotations = () => {
            if (preparedRecording)
              dispatch(
                removeDraftBrowserRecording({
                  draftKey,
                  id: preparedRecording.id,
                  expectedRecording: browserRecording,
                }),
              );
            dispatch(
              clearDraftBrowserAnnotations({
                draftKey,
                annotationIds: submittedBrowserAnnotations.map(annotation => annotation.id),
              }),
            );
          };
          const feedback = submittedCompletionFeedback;
          if (feedback && sessionId && !rawSlashCommand) {
            if (!goalControlsReady) return;
            const outcome = await submitGoalCompletionFeedback({
              completedGoalId: feedback.completedGoalId,
              preparedObjective: feedback.preparedObjective,
              restart: (goalId, objective) =>
                window.electron.cowork.restartCompletedGoalForFeedback(
                  sessionId,
                  goalId,
                  objective,
                ),
              onPrepared: objective => {
                const nextFeedback = {
                  completedGoalId: feedback.completedGoalId,
                  preparedObjective: objective,
                };
                rendererPreferences.setItem(
                  goalFeedbackStorageKey(sessionId),
                  JSON.stringify(nextFeedback),
                );
                if (submissionIsCurrent()) updateCompletionFeedback(nextFeedback);
              },
              canSend: submissionIsCurrent,
              feedback: finalPrompt,
              send: async goalPrompt =>
                onSubmit(
                  finalPrompt,
                  userAttachmentPayloadCount > 0
                    ? attachmentPayloads.slice(0, userAttachmentPayloadCount)
                    : undefined,
                  goalPrompt,
                  false,
                  submission,
                ),
            });
            if (outcome === 'context_changed') return;
            if (outcome === 'restart_failed') {
              if (!submissionIsCurrent()) return;
              window.dispatchEvent(
                new CustomEvent('app:showToast', {
                  detail: i18nService.t('coworkGoalContinueImprovingFailed'),
                }),
              );
              return;
            }
            if (outcome === 'send_failed') {
              if (submissionIsCurrent()) {
                window.dispatchEvent(
                  new CustomEvent('app:showToast', {
                    detail: i18nService.t('coworkGoalFeedbackSendFailed'),
                  }),
                );
              }
              return;
            }
            const submissionStillCurrent = submissionIsCurrent();
            clearSubmittedInput();
            if (submissionStillCurrent) {
              rendererPreferences.removeItem(goalFeedbackStorageKey(sessionId));
              updateCompletionFeedback(null);
            }
            return;
          }
          if (resumeWithInput) {
            const resumeQuotes = [...messageQuotes];
            const resumeNote = appendMessageQuotes(
              browserGatewayPrompt,
              resumeQuotes,
              i18nService.t('messageQuoteContext'),
            );
            if (exceedsSessionGoalTextLimit(resumeNote, SESSION_GOAL_MAX_NOTE_LENGTH)) {
              window.dispatchEvent(
                new CustomEvent('app:showToast', {
                  detail: i18nService
                    .t('coworkGoalResumeNoteTooLong')
                    .replace('{max}', String(SESSION_GOAL_MAX_NOTE_LENGTH)),
                }),
              );
              return;
            }
            const accepted = await submitMessageQuoteDrafts(
              resumeQuotes,
              async () => {
                let resumed = false;
                const started = await runGoalAction(async () => {
                  resumed = await mutateGoal({
                    action: SessionGoalMutationAction.Resume,
                    goalId: goalForResume.id,
                    note: resumeNote,
                  });
                });
                return started && resumed;
              },
              ids => dispatch(removeDraftMessageQuotes({ draftKey, ids })),
            );
            if (!accepted) {
              window.dispatchEvent(
                new CustomEvent('app:showToast', {
                  detail: i18nService.t('coworkGoalResumeForInputFailed'),
                }),
              );
              return;
            }
            clearSubmittedInput();
            clearSubmittedBrowserAnnotations();
            return;
          }
          const goalCommand = !isRunActive && command?.name === 'goal';
          const goalObjective = goalCommand ? parseGoalStartObjective(trimmedValue) : null;
          const goalClear = goalCommand && isGoalClearCommand(trimmedValue);
          if (goalObjective) {
            cancelGoalClear();
            setPendingGoalObjective(goalObjective);
          }
          if (goalClear) {
            beginGoalClear();
          }

          const clearBeforeSubmit =
            command?.clearComposerBeforeExecution && !command.argumentsText &&
            !draft.isCatalogDraftCurrent && !isRunActive && !(canSelectWorktree && useWorktree);
          if (clearBeforeSubmit) {
            clearSubmittedInput();
          }
          let result: boolean | void;
          try {
            result = await onSubmit(
              finalPrompt,
              attachmentPayloads.length > 0 ? attachmentPayloads : undefined,
              submittedBrowserAnnotations.length > 0 || preparedRecording
                ? browserGatewayPrompt
                : undefined,
              isSubmissionRunActive,
              externalHomeModelRef && submission
                ? { ...submission, externalModelRef: externalHomeModelRef }
                : submission && submissionAvailabilityRef.current.canQueue &&
              !appComposer.selected && !rawSlashCommand && !draft.catalogSelection
                ? {
                    ...submission,
                    editableQueueText: trimmedValue,
                    canQueueFollowup: () =>
                      submissionIsCurrent() &&
                      submission.isDraftCurrent?.() !== false &&
                      appComposer.isCurrentSelection() &&
                      canQueueFollowup(),
                  }
                : submission,
              rawSlashCommand,
              draft.isCatalogDraftCurrent,
            );
          } catch (error) {
            if (goalClear) cancelGoalClear();
            if (goalObjective) {
              setPendingGoalObjective(current => (current === goalObjective ? null : current));
            }
            throw error;
          }
          if (!submissionIsCurrent()) {
            if (result !== false) {
              if (!clearBeforeSubmit) clearSubmittedInput();
              clearSubmittedBrowserAnnotations();
            }
            return;
          }
          if (result === false) {
            if (goalClear) cancelGoalClear();
            if (goalObjective) {
              setPendingGoalObjective(current => (current === goalObjective ? null : current));
            }
            return;
          }
          if (goalObjective && sessionId && !sessionId.startsWith('temp-')) {
            try {
              const refreshed = await window.electron.cowork.getSessionGoal(sessionId);
              if (submissionIsCurrent() && refreshed.success && refreshed.goal) {
                sessionGoalRef.current = refreshed.goal;
                setSessionGoal(refreshed.goal);
                setPendingGoalObjective(null);
              }
            } catch {
              // The Gateway session event listener remains the fallback convergence path.
            }
          }
          if (goalClear) applyAcceptedGoalClear();
          if (!clearBeforeSubmit) {
            clearSubmittedInput();
          }
          clearSubmittedBrowserAnnotations();
        } finally {
          submittedDraftsRef.current.delete(draftKey);
        }
      },
      [
        getValue,
        setValue,
        isRunActive,
        isSubmissionRunActive,
        blocksOrdinarySubmission,
        canSendWithStaleGoalActivity,
        canQueue,
        goalControlsReady,
        goalSubmissionBlocked,
        supportsSlashCommands,
        isStopPending,
        canQueueFollowup,
        disabled,
        onSubmit,
        appComposer,
        messageQuotes,
        attachments,
        browserAnnotations,
        browserRecording,
        recordingTextOnly,
        showFolderSelector,
        workingDirectory,
        canSelectWorktree,
        useWorktree,
        dispatch,
        draftKey,
        modelSupportsImage,
        hasNoAvailableModels,
        hasUnavailableExternalHomeModel,
        externalHomeModelRef,
        sessionId,
        goalExecution?.goalId,
        goalExecution?.phase,
        applyAcceptedGoalClear,
        beginGoalClear,
        cancelGoalClear,
        mutateGoal,
        runGoalAction,
        updateCompletionFeedback,
        isSideChat,
        clearCatalogSelection,
      ],
    );

    const preparedSubmitRef = useRef(submitPreparedPrompt);
    preparedSubmitRef.current = submitPreparedPrompt;
    const isCatalogActionDraftEmpty = useCallback(() => {
      const state = store.getState();
      return completionFeedbackRef.current === null &&
        !getCatalogSelection() && !appComposer.selected && appComposer.isCurrentSelection() &&
        !hasComposerContent(
          getValue(),
          selectDraftAttachments(state, draftKey).length,
          selectDraftBrowserAnnotations(state, draftKey).length,
          Boolean(state.cowork.draftBrowserRecordings?.[draftKey]),
          false,
          state.cowork.draftMessageQuotes?.[draftKey]?.length ?? 0,
        );
    }, [appComposer, draftKey, getCatalogSelection, getValue]);
    const handleSubmit = useCallback(
      async (promptOverride?: string, source: 'composer' | 'context-panel' = 'composer') => {
        dismissSlashSearch();
        if (workingDirectoryChangePending.current) return;
        if (sendPreparationRef.current?.contextKey === modelSelectionContextKey) return;
        const fromContextPanel = source === 'context-panel';
        const { available: canCompact, nativeSessionId } = compactContextRef.current;
        const body = getValue();
        const selected = getCatalogSelection();
        const quickAction = !fromContextPanel && promptOverride !== undefined;
        if (
          fromContextPanel ? !canCompact :
            (selected && selected !== catalogSelection) ||
              (quickAction && (!activeCatalogContextRef.current || !isCatalogActionDraftEmpty()))
        ) return;
        const prompt = promptOverride ?? composeCatalogPrompt(body, selected);
        if (prompt === null) return;
        const sideQuestion = onSideChatCommand ? readSideChatCommand(prompt.trim()) : null;
        if (onSideChatCommand && sideQuestion !== null) {
          if (!disabled && onSideChatCommand(sideQuestion) && getValue() === prompt) {
            clearComposerDraftLifetime(draftKey);
            setValue('');
          }
          return;
        }

        const startedAt = Date.now();
        const draftLifetimeIsCurrent = fromContextPanel ? undefined : captureComposerDraftLifetime(draftKey);
        const catalogDraftMatches = () => getCatalogSelection() === selected &&
          (!(selected || quickAction) || getValue() === body) &&
          (!quickAction || isCatalogActionDraftEmpty());
        const catalogScope = activeCatalogContextRef.current;
        const isCatalogDraftCurrent = selected || quickAction
          ? () => activeCatalogContextRef.current === catalogScope && catalogDraftMatches() &&
              !submissionAvailabilityRef.current.isSubmissionRunActive &&
              !submissionAvailabilityRef.current.disabled && !isStopPending() &&
              (selected?.kind !== ComposerCatalogKind.Skill || !submissionAvailabilityRef.current.skillsBlocked)
          : undefined;
        const submission: ComposerSubmissionMetadata | undefined = fromContextPanel ? undefined : {
          startedAt,
          sendMotionOrigin: captureSendMotionOrigin(textareaRef.current),
          isDraftCurrent: () => draftLifetimeIsCurrent?.() === true && catalogDraftMatches(),
          ...(isCatalogDraftCurrent ? { canDispatchCatalog: catalogDraftMatches } : {}),
          ...(homeRuntimeId && homeRuntimeModelId
            ? { externalRuntimeModel: { runtimeId: homeRuntimeId, modelId: homeRuntimeModelId } }
            : {}),
        };
        const owner = { contextKey: modelSelectionContextKey, token: Symbol() };
        const modelContext = renderedModelContextRef.current;
        const sendContext = composerSendContext.current;
        const isCurrentSelection = appComposer.isCurrentSelection;
        const ownsPreparation = () => sendPreparationRef.current === owner &&
          (isTemporarySideChat || renderedModelContextRef.current === modelContext) &&
          composerSendContext.current === sendContext && sendContext.active;
        sendPreparationRef.current = owner;
        setSendPreparation(owner);
        try {
          // Home sends pin their captured model explicitly in Main. Existing
          // sessions must join the actual selection receipt, never its error-swallowing queue tail.
          if (!isTemporarySideChat && sessionId) {
            try {
              if (!(await waitForComposerModelSelection(modelSelectionContextKey))) return;
            } catch (error) {
              if (
                sendPreparationRef.current === owner &&
                renderedModelContextRef.current === modelContext &&
                composerSendContext.current === sendContext &&
                sendContext.active
              ) {
                window.dispatchEvent(
                  new CustomEvent('app:showToast', {
                    detail: i18nService
                      .t('coworkModelPreparationFailed')
                      .replace('{error}', error instanceof Error ? error.message : String(error)),
                  }),
                );
              }
              return;
            }
          } else if (!isTemporarySideChat) {
            // Allow the same-tick model selection to render its current capabilities.
            await Promise.resolve();
          }
          if (!submission) {
            const canDispatchCatalog = () => ownsPreparation() &&
              activeCatalogContextRef.current === catalogScope &&
              compactContextRef.current.nativeSessionId === nativeSessionId &&
              compactContextRef.current.available && !isStopPending() &&
              !workingDirectoryChangePending.current && !goalActionPendingRef.current;
            // The context panel issues a session command independently of the draft and plugin mode.
            if (!canDispatchCatalog()) return;
            let accepted: boolean | void;
            try {
              accepted = await submitPrompt(prompt, undefined, undefined, false, undefined, {
                startedAt,
                canDispatchCatalog,
              });
            } catch {
              accepted = false;
            }
            if (accepted === false && canDispatchCatalog()) {
              window.dispatchEvent(new CustomEvent('app:showToast', {
                detail: i18nService.t('coworkContextUsageCompactStartFailed'),
              }));
            }
            return;
          }
          if (
            !ownsPreparation() || !isCurrentSelection() || !catalogDraftMatches() ||
            isCatalogDraftCurrent?.() === false
          )
            return;
          await preparedSubmitRef.current(prompt, submission, {
            body,
            catalogSelection: selected,
            isCatalogDraftCurrent,
          });
        } finally {
          if (sendPreparationRef.current === owner) {
            sendPreparationRef.current = null;
            if (composerSendContext.current.active) setSendPreparation(null);
          }
        }
      },
      [modelSelectionContextKey, sessionId, appComposer, getValue, isTemporarySideChat,
        onSideChatCommand, disabled, draftKey, setValue, homeRuntimeId, homeRuntimeModelId,
        catalogSelection, getCatalogSelection, isCatalogActionDraftEmpty, isStopPending, dismissSlashSearch,
        submitPrompt],
    );

    const updateSlashSearch = (text: string) => {
      const match = supportsSlashCommands && !disabled && !isRunActive && !preparingSend &&
        !getCatalogSelection() && !appComposer.selected && SLASH_SEARCH_QUERY.exec(text);
      setSlashSearch(match ? { contextKey: slashSearchContextKey, text, query: match[1] } : undefined);
    };
    const handleInputChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      const text = event.currentTarget.value;
      setValue(text);
      if (composingTextarea.current !== event.currentTarget && !(event.nativeEvent as InputEvent).isComposing) {
        updateSlashSearch(text);
      }
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const isComposing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
      if (isComposing || composingTextarea.current === event.currentTarget) return;
      // Editable startup drafts keep normal text editing, including newlines,
      // without executing slash commands or the send shortcut.
      if (disabled) return;
      if (inlineCommandMenu.onKeyDown(event)) return;

      if (event.key !== 'Enter') return;

      // Use synced state (kept up-to-date via config-updated event) so that
      // changes made in the Settings panel are reflected immediately without
      // requiring a configService read at event time.
      const isSendCombo = isComposerSendShortcut(event, currentSendShortcut);

      if (isSendCombo && !disabled &&
          (hasSideChatCommand || ((!isSubmissionRunActive || canQueue) && !goalBlocksDraftSubmission))) {
        event.preventDefault();
        handleSubmit();
      } else {
        // Any non-send Enter combo inserts a newline.
        // Shift+Enter inserts newline natively; for other combos use execCommand.
        if (!event.shiftKey) {
          event.preventDefault();
          ownerDocument.execCommand('insertText', false, '\n');
        }
      }
    };

    const handleStopClick = () => {
      if (!onStop || isStopPending()) return;
      const stoppedSessionId = sessionId;
      const pendingCancellation =
        !sessionGoalRef.current && pendingGoalObjective
          ? { sessionId, objective: pendingGoalObjective }
          : null;
      if (pendingCancellation) {
        pendingGoalCancellationRef.current = pendingCancellation;
      }
      void (async () => {
        try {
          const stopped = await requestStop();
          if (renderedSessionIdRef.current !== stoppedSessionId) return;
          if (!pendingCancellation || pendingGoalCancellationRef.current !== pendingCancellation) {
            return;
          }
          if (stopped === false) {
            pendingGoalCancellationRef.current = null;
            setPendingGoalObjective(pendingCancellation.objective);
            return;
          }
          setPendingGoalObjective(null);
        } catch {
          if (pendingGoalCancellationRef.current === pendingCancellation) {
            pendingGoalCancellationRef.current = null;
            if (pendingCancellation) {
              setPendingGoalObjective(pendingCancellation.objective);
            }
          }
        }
      })();
    };

    const containerClass = isLarge
      ? COMPOSER_SURFACE_CLASS
      : 'relative flex min-h-[80px] flex-wrap items-end gap-x-2 gap-y-2.5 px-3 py-2 rounded-xl border border-border bg-[var(--composer-bg)]';

    const textareaClass = isLarge
      ? COMPOSER_TEXTAREA_CLASS
      : 'block flex-1 resize-none bg-transparent text-foreground placeholder:text-secondary focus:outline-none text-sm leading-6 min-h-[24px] max-h-[200px]';

    const truncatePath = (path: string, maxLength = 30): string => {
      if (!path) return i18nService.t('noFolderSelected');
      return getCompactFolderName(path, maxLength) || i18nService.t('noFolderSelected');
    };

    const handleFolderSelect = async (path: string) => {
      if (
        !onWorkingDirectoryChange ||
        (path !== '' && areFolderPathsEqual(path, workingDirectory, window.electron.platform)) ||
        workingDirectoryChangePending.current ||
        sendPreparationRef.current
      ) {
        return;
      }
      workingDirectoryChangePending.current = true;
      setPendingWorkingDirectory(path);
      try {
        if (await onWorkingDirectoryChange(path).catch(() => false)) return;
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: i18nService.t('sessionWorkspaceUnavailable'),
          }),
        );
      } finally {
        workingDirectoryChangePending.current = false;
        setPendingWorkingDirectory(null);
      }
    };

    const hasImageAttachment = attachments.some(isImageAttachment);

    useEffect(() => {
      setImageVisionHint(!modelSupportsImage && hasImageAttachment);
    }, [draftKey, hasImageAttachment, modelSupportsImage]);

    useEffect(() => {
      const imagesToHydrate = attachments.filter(
        attachment =>
          !attachment.dataUrl &&
          !attachment.path.startsWith('inline:') &&
          isImagePath(attachment.path),
      );
      if (imagesToHydrate.length === 0) return;

      let cancelled = false;
      void Promise.all(
        imagesToHydrate.map(async attachment => {
          try {
            const result = await window.electron.dialog.readFileAsDataUrl(attachment.path);
            return result.success && result.dataUrl
              ? { path: attachment.path, dataUrl: result.dataUrl }
              : null;
          } catch (error) {
            console.error('Failed to hydrate image after model switch:', error);
            return null;
          }
        }),
      ).then(results => {
        if (cancelled) return;
        for (const result of results) {
          if (!result) continue;
          dispatch(
            hydrateDraftImageAttachment({
              draftKey,
              path: result.path,
              dataUrl: result.dataUrl,
            }),
          );
        }
      });

      return () => {
        cancelled = true;
      };
    }, [attachments, dispatch, draftKey]);

    const contextUsageDisplay = useMemo(() => {
      if (!contextUsage || !sessionId) return null;
      const sessionKey = slashCommandSessionKey ?? `agent:${effectiveAgentId?.trim() || 'main'}:justdo:${sessionId}`;
      if (!contextUsageMatchesSession(contextUsage.sessionKey, sessionKey)) {
        return null;
      }
      if (
        contextUsage.modelRef &&
        effectiveSelectedModel &&
        !matchesOpenClawModelRef(contextUsage.modelRef, effectiveSelectedModel)
      ) {
        return null;
      }
      const totalTokens = contextUsage.totalTokens ?? contextUsage.estimatedPromptTokens ?? (
        isStreaming || isCompacting ? contextUsage.lastKnownTotalTokens : undefined
      );
      if (totalTokens === undefined) return null;
      const contextTokens = resolveContextUsageLimit(
        contextUsage,
        effectiveSelectedModel?.contextLength,
      );
      if (contextTokens <= 0) return null;
      return {
        ...resolveContextUsageDisplay(totalTokens, contextTokens),
        contextTokens,
        approximate: !contextUsage.totalTokensFresh,
      };
    }, [contextUsage, effectiveAgentId, effectiveSelectedModel, sessionId, slashCommandSessionKey, isStreaming, isCompacting]);
    const contextUsageBadge = contextUsageDisplay ? (
      <ContextUsageIndicator
        key={JSON.stringify([commandContextKey, contextUsage?.sessionId])}
        {...contextUsageDisplay}
        onCompact={supportsSlashCommands ? () => void handleSubmit('/compact', 'context-panel') : undefined}
        compactDisabled={!compactContextAvailable || preparingSend}
        compacting={isCompacting}
      />
    ) : null;

    const {
      handleAddFile,
      handleRemoveAttachment,
      handleDragEnter,
      handleDragOver,
      handleDragLeave,
      handleDrop,
      handlePaste,
    } = useComposerAttachments({
      dispatch,
      draftKey,
      workingDirectory,
      disabled,
      isRunActive: isRunActive && !canQueue,
      modelSupportsImage,
      setImageVisionHint,
      supportsAttachments,
      isAddingFile,
      setIsAddingFile,
      attachments,
      dragDepthRef,
      setIsDraggingFiles,
    });
    const canStartGoal = !goalSubmissionBlocked && !canSendWithStaleGoalActivity &&
      (!hasSessionGoal || sessionGoal?.status === SessionGoalStatus.Complete);
    const catalogDisabled = disabled || isRunActive;
    const activeSlashSearch = !catalogDisabled && !preparingSend && supportsSlashCommands &&
      !catalogSelection && !appComposer.selected && slashSearch?.contextKey === slashSearchContextKey &&
      slashSearch.text === value ? slashSearch : undefined;
    useEffect(() => {
      if (slashSearch && !activeSlashSearch) dismissSlashSearch();
    }, [slashSearch, activeSlashSearch, dismissSlashSearch]);
    const selectCatalogFeature = (selection: ComposerCatalogSelection, consumeSearchText?: string) => {
      if (!supportsSlashCommands || catalogDisabled ||
          currentDraftKeyRef.current !== draftKey || activeCatalogContextRef.current !== catalogContextKey ||
          (selection.kind === ComposerCatalogKind.Goal && !canStartGoal) ||
          (selection.kind === ComposerCatalogKind.Skill && skillsBlocked)) return;
      const currentValue = getValue();
      if (consumeSearchText !== undefined ? currentValue !== consumeSearchText :
          !selection.acceptsBody && currentValue.trim()) return;
      if (appComposer.selected) appComposer.clear();
      const contextKey = selection.kind === ComposerCatalogKind.Skill ? catalogContextKey : commandContextKey;
      const snapshot: DraftCatalogSelection = { ...selection, contextKey };
      dispatch(setDraftCatalogSelection({ draftKey, selection: snapshot, consumeSearchText }));
      dismissSlashSearch();
      ownerWindow.requestAnimationFrame(() => {
        if (currentDraftKeyRef.current !== draftKey || getCatalogSelection() !== snapshot) return;
        const input = textareaRef.current;
        if (!input) return;
        const end = input.value.length;
        input.focus();
        input.setSelectionRange(end, end);
      });
    };
    const catalog = useComposerCatalogFeatures({
      contextKey: catalogContextKey,
      enabled: supportsSlashCommands,
      disabled: catalogDisabled,
      agentId: effectiveAgentId,
      sessionKey: slashCommandSessionKey,
      selection: catalogSelection,
      canStartGoal,
      skillsBlocked,
      canExecute: !preparingSend && isCatalogActionDraftEmpty(),
      hasBody: Boolean(value.trim()),
      onSelect: selectCatalogFeature,
      onInlineSelect: selection => {
        if (activeSlashSearch) selectCatalogFeature(selection, activeSlashSearch.text);
      },
      onExecute: prompt => void handleSubmit(prompt),
    });
    const inlineCommandMenu = useComposerInlineMenu({
      open: Boolean(activeSlashSearch),
      query: activeSlashSearch?.query ?? '',
      items: activeSlashSearch ? catalog.inlineItems(activeSlashSearch.query) : [],
      anchorRef: textareaRef,
      onDismiss: dismissSlashSearch,
      onOpen: catalog.onInlineOpen,
      onClose: catalog.onInlineClose,
    });
    const slashSearchInputProps = {
      'aria-controls': inlineCommandMenu.menu ? inlineCommandMenu.popupId : undefined,
      'aria-autocomplete': inlineCommandMenu.menu ? 'list' as const : undefined,
      'aria-activedescendant': inlineCommandMenu.activeItemId,
      onBlur: (event: React.FocusEvent<HTMLTextAreaElement>) => {
        if (composingTextarea.current === event.currentTarget) composingTextarea.current = null;
        if (!inlineCommandMenu.contains(event.relatedTarget)) {
          dismissSlashSearch();
        }
      },
      onCompositionStart: (event: React.CompositionEvent<HTMLTextAreaElement>) => {
        composingTextarea.current = event.currentTarget;
        dismissSlashSearch();
      },
      onCompositionEnd: (event: React.CompositionEvent<HTMLTextAreaElement>) => {
        const input = event.currentTarget;
        if (composingTextarea.current === input) composingTextarea.current = null;
        if (input === textareaRef.current && input === ownerDocument.activeElement) updateSlashSearch(input.value);
      },
    };
    const featureToken = catalogSelection
      ? {
          label: catalogSelection.label,
          icon: undefined,
          removeLabel: i18nService.t('composerRemoveSelection').replace('{label}', catalogSelection.label),
        }
      : appComposer.token;
    const attachmentFeatures = supportsAttachments
      ? [
          {
            id: 'attachments',
            label: i18nService.t('coworkFilesAndFolders'),
            section: i18nService.t('composerAttachments'),
            icon: <PaperClipIcon className="h-4 w-4" />,
            disabled: disabled || (isRunActive && !canQueue) || isAddingFile,
            onSelect: handleAddFile,
          },
        ]
      : [];
    const pluginFeatures = buildComposerFeatures(
      appComposer.features.map(feature => ({
        ...feature,
        disabled: disabled || isRunActive,
      })),
      extensionEnablement,
    );
    const composerFeatures = [...attachmentFeatures, ...catalog.items, ...pluginFeatures];
    const featureMenuSearch = supportsSlashCommands ? {
      searchLabel: i18nService.t('composerSearchFeatures'),
      emptyLabel: i18nService.t('composerCatalogNoMatches'),
      filterItems: (query: string) => {
        const match = query.trim().toLowerCase();
        if (!match) return composerFeatures;
        const includesQuery = (item: { label: string; description?: string }) =>
          [item.label, item.description].some(text => text?.toLowerCase().includes(match));
        return [
          ...attachmentFeatures.filter(includesQuery),
          ...catalog.searchItems(query),
          ...pluginFeatures.filter(item => includesQuery(item) || item.children?.some(includesQuery)),
        ];
      },
    } : undefined;
    const openFeatureMenu = () => {
      catalog.onOpen();
      dismissSlashSearch();
    };

    // Context menu handling for textarea
    const handleContextMenu = useCallback(
      (event: React.MouseEvent<HTMLTextAreaElement>) => {
        event.preventDefault();
        event.stopPropagation();
        const textarea = textareaRef.current;
        if (!textarea) return;

        // Calculate menu position
        const x = event.clientX;
        const y = event.clientY;

        // Adjust position if near screen edges
        const menuWidth = 140;
        const menuHeight = 100;
        const adjustedX = x + menuWidth > ownerWindow.innerWidth ? x - menuWidth : x;
        const adjustedY = y + menuHeight > ownerWindow.innerHeight ? y - menuHeight : y;

        setContextMenuPos({ x: adjustedX, y: adjustedY });
      },
      [ownerWindow],
    );

    const closeContextMenu = useCallback(() => {
      setContextMenuPos(null);
    }, []);

    // Close context menu on click outside or scroll
    useEffect(() => {
      if (!contextMenuPos) return;

      const handleClickOutside = (event: MouseEvent) => {
        const target = event.target as Node;
        if (!contextMenuRef.current?.contains(target)) {
          closeContextMenu();
        }
      };

      const handleScroll = () => {
        closeContextMenu();
      };

      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          closeContextMenu();
        }
      };

      ownerDocument.addEventListener('mousedown', handleClickOutside);
      ownerWindow.addEventListener('scroll', handleScroll, true);
      ownerWindow.addEventListener('resize', handleScroll);
      ownerDocument.addEventListener('keydown', handleKeyDown);

      return () => {
        ownerDocument.removeEventListener('mousedown', handleClickOutside);
        ownerWindow.removeEventListener('scroll', handleScroll, true);
        ownerWindow.removeEventListener('resize', handleScroll);
        ownerDocument.removeEventListener('keydown', handleKeyDown);
      };
    }, [contextMenuPos, closeContextMenu, ownerDocument, ownerWindow]);

    const handleContextMenuAction = useCallback(
      async (action: 'cut' | 'copy' | 'paste' | 'selectAll') => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        closeContextMenu();
        textarea.focus();

        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const selectedText = value.substring(start, end);
        const hasSelection = start !== end;
        const replacesWholeDraft = hasSelection && start === 0 && end === value.length;
        const consumeSelectedFeature = () => {
          if (!replacesWholeDraft) return;
          removeComposerFeature();
        };
        const draftIsCurrent = () =>
          composerSendContext.current.active &&
          currentDraftKeyRef.current === draftKey &&
          getCatalogSelection() === savedCatalogSelection &&
          appComposer.isCurrentSelection() &&
          getValue() === value;

        switch (action) {
          case 'cut':
            if (hasSelection) {
              await ownerWindow.navigator.clipboard.writeText(selectedText);
              if (!draftIsCurrent()) return;
              const newValue = value.substring(0, start) + value.substring(end);
              setValue(newValue);
              consumeSelectedFeature();
              // Reset selection to start position
              ownerWindow.requestAnimationFrame(() => {
                textarea.selectionStart = start;
                textarea.selectionEnd = start;
              });
            }
            break;

          case 'copy':
            if (hasSelection) {
              await ownerWindow.navigator.clipboard.writeText(selectedText);
            }
            break;

          case 'paste':
            try {
              const clipText = await ownerWindow.navigator.clipboard.readText();
              if (!draftIsCurrent()) return;
              if (clipText) {
                const newValue = value.substring(0, start) + clipText + value.substring(end);
                setValue(newValue);
                consumeSelectedFeature();
                ownerWindow.requestAnimationFrame(() => {
                  const newPos = start + clipText.length;
                  textarea.selectionStart = newPos;
                  textarea.selectionEnd = newPos;
                });
              }
            } catch {
              // Clipboard read permission denied or empty
            }
            break;

          case 'selectAll':
            ownerWindow.requestAnimationFrame(() => {
              textarea.selectionStart = 0;
              textarea.selectionEnd = value.length;
            });
            break;
        }
      },
      [value, getValue, setValue, closeContextMenu, appComposer, draftKey, ownerWindow,
        getCatalogSelection, savedCatalogSelection, removeComposerFeature],
    );

    const contextMenuItems = useMemo(() => {
      // Directly read textarea selection at render time when menu is open
      const textarea = textareaRef.current;
      const start = textarea?.selectionStart ?? 0;
      const end = textarea?.selectionEnd ?? 0;
      const hasSelection = contextMenuPos ? start !== end : false;

      return [
        {
          action: 'cut' as const,
          label: i18nService.t('contextMenuCut'),
          disabled: !hasSelection || disabled,
        },
        {
          action: 'copy' as const,
          label: i18nService.t('contextMenuCopy'),
          disabled: !hasSelection,
        },
        {
          action: 'paste' as const,
          label: i18nService.t('contextMenuPaste'),
          disabled,
        },
        {
          action: 'selectAll' as const,
          label: i18nService.t('contextMenuSelectAll'),
          disabled: value.length === 0,
        },
      ];
    }, [disabled, value, contextMenuPos]);

    const canSubmit =
      !disabled && !changingWorkingDirectory && !preparingSend &&
      (hasSideChatCommand || (
        !goalBlocksDraftSubmission &&
        (!isSubmissionRunActive || (canQueue && !catalogSelection)) &&
        (catalogSelection?.kind !== ComposerCatalogKind.Skill || !skillsBlocked) &&
        catalogPrompt !== null &&
        (isSideChat || !goalActionPending) &&
        !hasNoAvailableModels &&
        !hasUnavailableExternalHomeModel &&
        (isSideChat
          ? !!value.trim()
          : hasComposerContent(
              catalogPrompt,
              attachments.length,
              completionFeedback ? 0 : browserAnnotations.length,
              Boolean(browserRecording),
              Boolean(completionFeedback),
              messageQuotes.length,
            ))
      ));
    const effectivePlaceholder =
      isRunActive && canQueue
        ? i18nService.t('coworkQueuePlaceholder')
        : catalogSelection?.kind === ComposerCatalogKind.Goal
          ? i18nService.t('composerGoalPlaceholder')
        : catalogSelection && catalogPrompt === null && !catalogSelection.acceptsBody
          ? i18nService.t('composerCommandNeedsEmptyDraft')
        : !isSideChat && completionFeedback
          ? i18nService.t('coworkGoalCompletionFeedbackPlaceholder')
          : placeholder;
    const enhancedContainerClass = isDraggingFiles
      ? `${containerClass} ring-2 ring-primary/50 border-primary/60`
      : containerClass;

    // Sync send shortcut from config
    const [currentSendShortcut, setCurrentSendShortcut] = useState(
      () => configService.getConfig().shortcuts.sendMessage,
    );
    const sendShortcutLabel = resolveSendShortcut(currentSendShortcut, window.electron.platform);

    // Sync when config is updated elsewhere (e.g. Settings panel)
    useEffect(() => {
      const syncFromConfig = () => {
        const latest = configService.getConfig().shortcuts.sendMessage;
        setCurrentSendShortcut(latest);
      };
      window.addEventListener('config-updated', syncFromConfig);
      return () => window.removeEventListener('config-updated', syncFromConfig);
    }, []);

    // OpenClaw owns Goal lifecycle state. Refresh on session events, on reconnect, or on Retry.
    useEffect(() => {
      if (!engineReadiness.ready || externalExecution || isSideChat || !sessionId || sessionId.startsWith('temp-'))
        return;
      // Keep the last activity visible during reconnect, but check the local
      // snapshot in the current scope before authorizing Goal mutations.
      setGoalExecutionRead(null);
      let cancelled = false;
      let executionRevision = 0;
      let observedExecution: GoalExecutionSnapshot | undefined;
      let hydratedExecutionGoalId: string | undefined;
      let requestInFlight = false;
      let refreshQueued = false;
      const fetchGoal = async () => {
        if (cancelled || !engineReadyRef.current) return;
        if (requestInFlight) {
          refreshQueued = true;
          return;
        }
        requestInFlight = true;
        try {
          const requestedRevision = executionRevision;
          const result = await readGoal(async () => {
            const result = await window.electron.cowork.getSessionGoal(sessionId);
            return result.goal === undefined ? { success: false } : result;
          }).catch(() => ({ success: false as const }));
          if (cancelled || !result.success) return;
          const nextGoal = result.goal ?? null;
          if (goalClearPendingRef.current) {
            const clearDecision = resolveGoalClearFetch(
              goalClearTargetIdRef.current,
              nextGoal?.id ?? null,
            );
            if (clearDecision === 'cleared') {
              cancelGoalClear();
              applyAcceptedGoalClear();
              return;
            }
            if (clearDecision === 'ignore_old_goal') return;
            cancelGoalClear();
          }
          const previousGoalId = sessionGoalRef.current?.id;
          sessionGoalRef.current = nextGoal;
          setSessionGoal(nextGoal);
          if (!nextGoal) {
            if (requestedRevision === executionRevision) setGoalExecution(null);
          } else if (nextGoal.id !== previousGoalId) {
            setGoalExecution(observedExecution?.goalId === nextGoal.id ? observedExecution : null);
          }
          if (
            nextGoal &&
            nextGoal.status === SessionGoalStatus.Active &&
            hydratedExecutionGoalId !== nextGoal.id &&
            observedExecution?.goalId !== nextGoal.id
          ) {
            // The local execution snapshot is only needed when opening a Goal
            // before its live activity arrives. Its read cannot invalidate Goal metadata.
            hydratedExecutionGoalId = nextGoal.id;
            const hydrationRevision = executionRevision;
            void (async () => {
              const result = await window.electron.cowork.getGoalExecution(sessionId).catch(() => null);
              if (cancelled || sessionGoalRef.current?.id !== nextGoal.id) return;
              if (hydrationRevision !== executionRevision) {
                if (observedExecution?.goalId === nextGoal.id) return;
                hydratedExecutionGoalId = undefined;
                setGoalExecutionRead({ goalId: nextGoal.id, status: 'failed' });
                return;
              }
              const execution = result?.execution;
              if (
                result?.success &&
                (!execution || (execution.sessionId === sessionId &&
                  (!execution.goalId || execution.goalId === nextGoal.id)))
              ) {
                setGoalExecutionRead({ goalId: nextGoal.id, status: 'ready' });
                setGoalExecution(result.execution ?? null);
              } else {
                hydratedExecutionGoalId = undefined;
                setGoalExecutionRead({ goalId: nextGoal.id, status: 'failed' });
              }
            })();
          }
          const feedback = completionFeedbackRef.current;
          if (
            feedback &&
            shouldDiscardGoalCompletionFeedback(feedback.completedGoalId, nextGoal?.id)
          ) {
            rendererPreferences.removeItem(goalFeedbackStorageKey(sessionId));
            updateCompletionFeedback(null);
          }
          // A successful null response can occur between command acceptance and Gateway metadata
          // convergence. Keep the optimistic card mounted until a canonical Goal replaces it;
          // submission failures and unrelated session changes clear the pending objective explicitly.
          if (nextGoal) {
            pendingGoalCancellationRef.current = null;
            setPendingGoalObjective(null);
          }
        } finally {
          requestInFlight = false;
          if (refreshQueued && !cancelled) {
            refreshQueued = false;
            void fetchGoal();
          }
        }
      };
      retryGoalReadRef.current = fetchGoal;
      const removeGoalListener = window.electron.cowork.onSessionGoalChanged(data => {
        if (data.sessionId === sessionId) void fetchGoal();
      });
      const removeExecutionListener = window.electron.cowork.onGoalExecutionChanged(snapshot => {
        if (snapshot.sessionId !== sessionId) return;
        executionRevision += 1;
        const previous = observedExecution;
        observedExecution = snapshot;
        setGoalExecution(snapshot);
        if (snapshot.goalId && snapshot.goalId !== previous?.goalId) {
          setGoalExecutionRead({ goalId: snapshot.goalId, status: 'ready' });
        }
        // A new Goal identity or a terminal tool result can precede its native
        // metadata event. Other activity updates already carry everything needed.
        if (
          (snapshot.goalId &&
            snapshot.goalId !== previous?.goalId &&
            snapshot.goalId !== sessionGoalRef.current?.id) ||
          (snapshot.phase !== previous?.phase &&
            (snapshot.phase === GoalExecutionPhase.AwaitingConfirmation ||
              snapshot.phase === GoalExecutionPhase.AwaitingInput ||
              snapshot.phase === GoalExecutionPhase.Stopped))
        ) {
          void fetchGoal();
        }
      });
      void fetchGoal();
      return () => {
        cancelled = true;
        invalidateGoalRead();
        if (retryGoalReadRef.current === fetchGoal) retryGoalReadRef.current = null;
        removeGoalListener();
        removeExecutionListener();
      };
    }, [
      applyAcceptedGoalClear,
      cancelGoalClear,
      engineReadiness.ready,
      externalExecution,
      isSideChat,
      invalidateGoalRead,
      readGoal,
      sessionId,
      updateCompletionFeedback,
    ]);

    const handleGoalEdit = useCallback(
      async (objective: string): Promise<boolean> => {
        const currentGoal = sessionGoalRef.current;
        const stoppedCurrentGoal =
          goalExecution?.phase === GoalExecutionPhase.Stopped &&
          !!currentGoal &&
          (!goalExecution.goalId || goalExecution.goalId === currentGoal.id);
        const normalizedObjective = objective.trim();
        if (
          !currentGoal ||
          currentGoal.status === SessionGoalStatus.Complete ||
          goalExecution?.phase === GoalExecutionPhase.AwaitingConfirmation ||
          !normalizedObjective ||
          disabled ||
          (isRunActive && !stoppedCurrentGoal) ||
          goalActionPendingRef.current
        ) {
          return false;
        }
        let accepted = false;
        try {
          const started = await runGoalAction(async () => {
            accepted = await mutateGoal({
              action: SessionGoalMutationAction.Edit,
              goalId: currentGoal.id,
              objective,
            });
          });
          if (started && accepted) return true;
        } catch {
          // submitGoalCommand failures are surfaced as a Goal-specific toast below.
        }
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: i18nService.t('coworkGoalEditFailed'),
          }),
        );
        return false;
      },
      [
        disabled,
        goalExecution?.goalId,
        goalExecution?.phase,
        isRunActive,
        runGoalAction,
        mutateGoal,
      ],
    );

    const handleGoalPause = useCallback(async () => {
      if (disabled || !onStop) return;
      const goalToPause = sessionGoalRef.current;
      await runGoalAction(async () => {
        const pendingCancellation = pendingGoalObjective
          ? { sessionId, objective: pendingGoalObjective }
          : null;
        if (pendingCancellation) {
          pendingGoalCancellationRef.current = pendingCancellation;
        }
        try {
          const result = await pauseGoalRun({
            sessionId,
            goal: goalToPause,
            stop: requestStop,
            pause: async goal => {
              if (
                !(await mutateGoal({
                  action: SessionGoalMutationAction.Pause,
                  goalId: goal.id,
                }))
              ) {
                throw new Error('Failed to pause session goal');
              }
            },
          });
          if (renderedSessionIdRef.current !== sessionId) return;
          if (
            result === 'stop_failed' &&
            pendingCancellation &&
            pendingGoalCancellationRef.current === pendingCancellation
          ) {
            pendingGoalCancellationRef.current = null;
            setPendingGoalObjective(pendingCancellation.objective);
          } else if (result === 'stopped') {
            setPendingGoalObjective(null);
          }
        } catch {
          if (pendingCancellation && pendingGoalCancellationRef.current === pendingCancellation) {
            pendingGoalCancellationRef.current = null;
            setPendingGoalObjective(pendingCancellation.objective);
          }
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('coworkGoalPauseFailed'),
            }),
          );
        }
      });
    }, [disabled, mutateGoal, onStop, pendingGoalObjective, requestStop, runGoalAction, sessionId]);

    const handleGoalResume = useCallback(async () => {
      const goal = sessionGoalRef.current;
      if (!goal || disabled || isRunActive) return;
      let resumed = false;
      await runGoalAction(async () => {
        resumed = await mutateGoal({
          action: SessionGoalMutationAction.Resume,
          goalId: goal.id,
        });
      });
      if (!resumed) {
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: i18nService.t('coworkGoalContinueFailed'),
          }),
        );
      }
    }, [disabled, isRunActive, mutateGoal, runGoalAction]);

    const handleGoalContinue = useCallback(async () => {
      if (
        !sessionId ||
        sessionId.startsWith('temp-') ||
        disabled ||
        !goalControlsReady ||
        (isRunActive && goalExecution?.phase !== GoalExecutionPhase.Stopped)
      ) {
        return;
      }
      await runGoalAction(async () => {
        try {
          const result = await window.electron.cowork.continueGoal(sessionId);
          if (result.success) {
            if (result.execution) setGoalExecution(result.execution);
            return;
          }
        } catch {
          // The same user-facing failure applies to transport and Gateway rejections.
        }
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: i18nService.t('coworkGoalContinueFailed'),
          }),
        );
      });
    }, [disabled, goalControlsReady, goalExecution?.phase, isRunActive, runGoalAction, sessionId]);

    const handleGoalContinueImproving = useCallback(() => {
      const goal = sessionGoalRef.current;
      const completionVisible =
        goal?.status === SessionGoalStatus.Complete ||
        goalExecution?.phase === GoalExecutionPhase.AwaitingConfirmation;
      if (!goal || !completionVisible || disabled) return;
      const nextFeedback = {
        completedGoalId: goal.id,
        preparedObjective: goal.objective,
      };
      if (sessionId && !sessionId.startsWith('temp-')) {
        rendererPreferences.setItem(
          goalFeedbackStorageKey(sessionId),
          JSON.stringify(nextFeedback),
        );
      }
      updateCompletionFeedback(nextFeedback);
      ownerWindow.requestAnimationFrame(() => textareaRef.current?.focus());
    }, [disabled, goalExecution?.phase, sessionId, updateCompletionFeedback, ownerWindow]);

    const handleGoalCancelImproving = useCallback(() => {
      if (sessionId && !sessionId.startsWith('temp-')) {
        rendererPreferences.removeItem(goalFeedbackStorageKey(sessionId));
      }
      updateCompletionFeedback(null);
    }, [sessionId, updateCompletionFeedback]);

    const handleGoalClear = useCallback(() => {
      const goal = sessionGoalRef.current;
      if (!goal || disabled || goalActionPendingRef.current) return;
      void runGoalAction(async () => {
        if (!(await mutateGoal({ action: SessionGoalMutationAction.Clear, goalId: goal.id }))) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('coworkGoalClearFailed'),
            }),
          );
        }
      });
    }, [disabled, mutateGoal, runGoalAction]);

    const handleGoalEndRequest = useCallback(() => {
      const goal = sessionGoalRef.current;
      if (!goal || disabled || goalActionPendingRef.current) return;
      setEndingGoalId(goal.id);
    }, [disabled]);

    const handleGoalEndConfirm = useCallback(async () => {
      const goalId = endingGoalId;
      setEndingGoalId(null);
      if (!goalId || disabled || sessionGoalRef.current?.id !== goalId) return;
      await runGoalAction(async () => {
        if (!(await mutateGoal({ action: SessionGoalMutationAction.Clear, goalId }))) {
          window.dispatchEvent(
            new CustomEvent('app:showToast', {
              detail: i18nService.t('coworkGoalClearFailed'),
            }),
          );
        }
      });
    }, [disabled, endingGoalId, mutateGoal, runGoalAction]);

    const handleGoalEndDialogKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'Escape' && !goalActionPending) {
          event.preventDefault();
          setEndingGoalId(null);
          return;
        }
        if (event.key !== 'Tab') return;
        const firstButton = goalEndCancelButtonRef.current;
        const lastButton = goalEndConfirmButtonRef.current;
        if (!firstButton || !lastButton) return;
        if (event.shiftKey && ownerDocument.activeElement === firstButton) {
          event.preventDefault();
          lastButton.focus();
        } else if (!event.shiftKey && ownerDocument.activeElement === lastButton) {
          event.preventDefault();
          firstButton.focus();
        }
      },
      [goalActionPending, ownerDocument],
    );

    return (
      <div className="relative">
        {inlineCommandMenu.menu}
        {!isSideChat && (sessionGoal || pendingGoalObjective) && (
          <GoalStatusCard
            goal={sessionGoal}
            pendingObjective={pendingGoalObjective}
            execution={goalExecution}
            isRunning={isRunActive}
            completionFeedbackActive={completionFeedback !== null}
            disabled={disabled || goalActionPending || !goalControlsReady}
            onEdit={handleGoalEdit}
            onPause={handleGoalPause}
            onResume={handleGoalResume}
            onClear={handleGoalClear}
            onContinue={handleGoalContinue}
            onContinueImproving={handleGoalContinueImproving}
            onCancelContinueImproving={handleGoalCancelImproving}
            onEnd={handleGoalEndRequest}
          />
        )}
        {!isSideChat && endingGoalId && (
          <Modal
            onClose={() => setEndingGoalId(null)}
            className="mx-4 w-full max-w-sm overflow-hidden rounded-2xl bg-surface shadow-xl"
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="cowork-goal-end-confirm-title"
              aria-describedby="cowork-goal-end-confirm-message"
              onKeyDown={handleGoalEndDialogKeyDown}
            >
              <div className="flex items-center gap-3 px-5 py-4">
                <div className="rounded-full bg-red-100 p-2 dark:bg-red-900/30">
                  <ExclamationTriangleIcon className="h-5 w-5 text-red-600 dark:text-red-500" />
                </div>
                <h2
                  id="cowork-goal-end-confirm-title"
                  className="text-base font-semibold text-foreground"
                >
                  {i18nService.t('coworkGoalEndConfirmTitle')}
                </h2>
              </div>
              <div className="px-5 pb-4">
                <p id="cowork-goal-end-confirm-message" className="text-sm text-secondary">
                  {i18nService.t('coworkGoalEndConfirmMessage')}
                </p>
              </div>
              <div className="flex items-center justify-end gap-3 border-t border-border px-5 py-4">
                <button
                  ref={goalEndCancelButtonRef}
                  type="button"
                  onClick={() => setEndingGoalId(null)}
                  className="rounded-lg px-4 py-2 text-sm font-medium text-secondary transition-colors hover:bg-surface-raised"
                >
                  {i18nService.t('cancel')}
                </button>
                <button
                  ref={goalEndConfirmButtonRef}
                  type="button"
                  disabled={goalActionPending}
                  onClick={() => void handleGoalEndConfirm()}
                  className="rounded-lg bg-red-500 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {i18nService.t('coworkGoalEnd')}
                </button>
              </div>
            </div>
          </Modal>
        )}
        {supportsAttachments && attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {attachments.map(attachment => (
              <AttachmentCard
                key={attachment.path}
                attachment={attachment}
                onRemove={handleRemoveAttachment}
              />
            ))}
          </div>
        )}
        {!isSideChat && browserRecording && (
          <BrowserRecordingDraftCard
            key={`${draftKey}:${browserRecording.id}`}
            draft={browserRecording}
            draftKey={draftKey}
            textOnly={recordingTextOnly}
            onTextOnly={setRecordingTextOnly}
          />
        )}
        {messageQuotes.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {messageQuotes.map(quote => (
              <div
                key={quote.id}
                className="max-w-full rounded-lg border border-border px-3 py-2 text-sm"
              >
                <div className="flex items-center gap-2">
                  <span>{i18nService.t('messageQuoteLabel')}</span>
                  <button
                    type="button"
                    aria-label={i18nService.t('messageQuoteRemove')}
                    onClick={() =>
                      dispatch(removeDraftMessageQuotes({ draftKey, ids: [quote.id] }))
                    }
                  >
                    ×
                  </button>
                </div>
                <blockquote className="max-h-24 overflow-auto whitespace-pre-wrap">
                  {quote.text}
                </blockquote>
              </div>
            ))}
          </div>
        )}
        {!isSideChat && browserAnnotations.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {browserAnnotations.map(annotation => (
              <BrowserAnnotationCard
                key={annotation.id}
                annotation={annotation}
                includesImage={
                  !browserAnnotationsUseGoalTextChannel && !browserAnnotationsDeferredForGoal
                }
                textOnlyMessage={
                  browserAnnotationsDeferredForGoal
                    ? i18nService.t('browserAnnotationGoalDeferred')
                    : browserAnnotationsUseGoalTextChannel
                      ? i18nService.t('browserAnnotationGoalTextOnly')
                      : undefined
                }
                onRemove={() =>
                  dispatch(removeDraftBrowserAnnotation({ draftKey, annotationId: annotation.id }))
                }
              />
            ))}
          </div>
        )}
        {supportsAttachments && imageVisionHint && (
          <div className="mb-2 flex items-start gap-1.5 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-2.5 py-1.5 text-xs text-amber-700 dark:text-amber-400">
            <ExclamationTriangleIcon className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
            <span>{i18nService.t('imageVisionHint')}</span>
            <button
              type="button"
              onClick={() => setImageVisionHint(false)}
              className="ml-auto flex-shrink-0 rounded-full p-0.5 hover:bg-amber-200/50 dark:hover:bg-amber-800/50"
            >
              <XMarkIcon className="h-3 w-3" />
            </button>
          </div>
        )}
        <div
          className={
            isLarge && showFolderSelector && !remoteManaged
              ? 'rounded-[20px] bg-[var(--composer-frame-bg)] p-1 shadow-subtle'
              : undefined
          }
        >
          {isLarge && showFolderSelector && !remoteManaged && (
            <div className="relative flex flex-wrap items-center gap-1.5 px-2 py-1.5">
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                {allowMainAgentSwitch && !sessionId && !isSideChat && (
                  <ConversationAgentSelector
                    agentId={effectiveAgentId}
                    disabled={disabled || isStreaming}
                    onChange={onConversationAgentChange}
                  />
                )}
                <button
                  ref={folderButtonRef as React.RefObject<HTMLButtonElement>}
                  disabled={changingWorkingDirectory || preparingSend}
                  type="button"
                  onClick={() => setShowFolderMenu(!showFolderMenu)}
                  aria-haspopup="dialog"
                  aria-expanded={showFolderMenu}
                  aria-busy={changingWorkingDirectory}
                  title={folderButtonTitle}
                  aria-label={i18nService.t('workspacePickerTitle')}
                  className={`flex min-w-0 max-w-full items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 rounded-full bg-surface text-sm transition-colors ${
                    showFolderRequiredWarning
                      ? 'ring-1 ring-warning text-warning animate-shake'
                      : 'text-secondary hover:bg-surface-raised hover:text-foreground'
                  }`}
                >
                  <FolderIcon className="h-4 w-4 flex-shrink-0" />
                  <span className="min-w-0 max-w-[150px] truncate text-xs">
                    {displayedWorkingDirectory
                      ? truncatePath(displayedWorkingDirectory)
                      : folderButtonTitle}
                  </span>
                  {changingWorkingDirectory ? (
                    <ArrowPathIcon
                      className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <ChevronDownIcon className="h-3 w-3 shrink-0" />
                  )}
                  {workingDirectory && !changingWorkingDirectory && (
                    <span
                      role="button"
                      tabIndex={-1}
                      onClick={e => {
                        e.stopPropagation();
                        void handleFolderSelect('');
                      }}
                      className="flex-shrink-0 ml-0.5 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                    >
                      <XMarkIcon className="h-3 w-3" />
                    </span>
                  )}
                </button>
              </div>
              <FolderSelectorPopover
                isOpen={showFolderMenu && !preparingSend}
                onClose={() => setShowFolderMenu(false)}
                onSelectFolder={nextCwd => void handleFolderSelect(nextCwd)}
                anchorRef={folderButtonRef as React.RefObject<HTMLElement>}
                currentFolder={workingDirectory}
              />
              {canSelectWorktree && (
                <label
                  className="ml-auto flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap px-2 text-xs text-secondary"
                  title={i18nService.t('worktreeComposerDescription')}
                >
                  <input
                    type="checkbox"
                    checked={useWorktree}
                    disabled={disabled || isStreaming}
                    onChange={event => setUseWorktree(event.target.checked)}
                    className="h-3.5 w-3.5 shrink-0 accent-primary"
                  />
                  {i18nService.t('worktreeComposerLabel')}
                </label>
              )}
              {showFolderRequiredWarning && (
                <div className="absolute left-0 top-full mt-1 px-2 py-1 rounded-md bg-surface-raised text-warning text-xs whitespace-nowrap animate-fade-in-up shadow-subtle z-10">
                  {i18nService.t('coworkSelectFolderFirst')}
                </div>
              )}
            </div>
          )}
          <RealtimeVoiceOrb session={realtimeVoice} onOpenSettings={requestSpeechSettings} />
          <div
            className={enhancedContainerClass}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {isDraggingFiles && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] bg-primary/10 text-xs font-medium text-primary">
                {i18nService.t('coworkDropFileHint')}
              </div>
            )}
            {isLarge ? (
              <>
                <FeatureTextarea
                  {...slashSearchInputProps}
                  containerClassName={isLarge ? undefined : 'basis-full'}
                  key={draftKey}
                  featureLabel={featureToken?.label}
                  featureIcon={featureToken?.icon}
                  featureAppearance={catalogSelection ? 'catalog' : undefined}
                  removeLabel={
                    featureToken?.removeLabel ?? i18nService.t('appPluginRemoveMode')
                  }
                  onRemoveFeature={removeComposerFeature}
                  onLayoutChange={resizeTextarea}
                  ref={textareaRef}
                  value={value}
                  onChange={handleInputChange}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  onContextMenu={handleContextMenu}
                  placeholder={effectivePlaceholder}
                  disabled={disabled && !allowDraftWhileDisabled}
                  rows={1}
                  className={textareaClass}
                  style={{ minHeight, maxHeight }}
                />
                <div className="flex flex-wrap items-center justify-between gap-1 px-3 pb-2 pt-0.5">
                  <div className="relative flex min-w-0 max-w-full flex-wrap items-center gap-1">
                    {appComposer.options}
                    {supportsAgentControls && (
                      <ComposerFeatureMenu
                        key={catalogContextKey}
                        backLabel={i18nService.t('back')}
                        items={composerFeatures}
                        rootSearch={featureMenuSearch}
                        viewportPlacement
                        preventTriggerPointerFocus={Boolean(activeSlashSearch)}
                        onOpen={openFeatureMenu}
                        onClose={catalog.onClose}
                        label={i18nService.t('composerFeatures')}
                        disabled={composerFeatures.every(item => item.disabled)}
                      />
                    )}
                    {supportsSpeechInput && (
                      <SpeechInputControls
                        key={`speech:${draftKey}`}
                        realtime={realtimeVoice}
                        transcription={transcriptionActivity}
                        disabled={(disabled && !allowDraftWhileDisabled) || isRunActive}
                        onTranscript={insertSpeechTranscript}
                      />
                    )}
                    {supportsAgentControls && <PermissionModeSelector disabled={disabled} />}
                  </div>
                  {supportsAgentControls && <ActiveSkillBadge />}
                  <div className="ml-auto flex min-w-0 max-w-full flex-[1_1_8rem] items-center justify-end gap-1">
                    {supportsAgentControls && contextUsageBadge}
                    {showModelSelector && !remoteManaged && (
                      <div className="flex min-w-0 max-w-56 items-center">
                        {homeRuntimeId ? (
                          <ModelSelector
                            key={homeRuntimeModelContextKey}
                            dropdownDirection="up"
                            dropdownAlign="right"
                            value={homeRuntimeModels.selected}
                            defaultLabel={`${externalRuntimeName} · ${homeCatalog?.defaultName ??
                              configuredRuntimeModelId ?? i18nService.t('agentExecutionRuntimeDefaultLabel')}`}
                            models={homeCatalog?.choices ?? EMPTY_MODELS}
                            disabled={disabled || preparingSend}
                            loading={homeRuntimeModels.request !== undefined}
                            onOpen={() => void loadHomeRuntimeModels()}
                            onChange={selected =>
                              setHomeRuntimeModels(current => ({ ...current, selected: selected ?? undefined }))}
                          />
                        ) : externalExecution && !companionModel ? (
                          <div
                            className="truncate px-2.5 text-sm text-muted"
                            title={i18nService.t('agentExecutionNewSessionsOnly')}
                          >
                            {externalRuntimeName}
                            {' · '}
                            {sessionModelRef ||
                              (executionSelection.model.kind === RuntimeModelKind.Native
                                ? executionSelection.model.id
                                : i18nService.t('agentExecutionRuntimeDefaultLabel'))}
                          </div>
                        ) : isSideChat && !companionModel ? (
                          <div
                            className="flex h-8 min-w-0 max-w-full cursor-default items-center rounded-full px-2.5 text-muted opacity-60"
                            title={`${i18nService.t('sideChatModelReadOnly')}: ${effectiveSelectedModel?.name || i18nService.t('modelSelectorChooseModel')}`}
                            aria-label={i18nService.t('sideChatModelReadOnly')}
                          >
                            <span className="min-w-0 max-w-56 truncate text-sm" dir="rtl">
                              <bdi>
                                {effectiveSelectedModel?.name ||
                                  i18nService.t('modelSelectorChooseModel')}
                              </bdi>
                            </span>
                          </div>
                        ) : (
                          <ModelSelector
                            dropdownDirection="up"
                            dropdownAlign="right"
                            value={companionModel ? selectedCompanionModel : effectiveSelectedModel}
                            defaultLabel={companionModel ? companionDefaultLabel : undefined}
                            emptyLabel={companionModel
                              ? companionModel.value
                              : hasUnresolvedSessionModel || hasUnresolvedAgentModel || hasUnavailableExternalHomeModel
                                ? i18nService.t('modelSelectorUnavailableSelection')
                                : undefined}
                            models={selectableModels}
                            disabled={disabled || preparingSend}
                            onOpen={() => {
                              if (modelCatalogReadFailedRef.current) void loadOpenClawModelCatalog();
                            }}
                            onChange={nextModel => {
                              if (companionModel) {
                                companionModel.onChange(nextModel ? toOpenClawModelRef(nextModel) ?? undefined : undefined);
                                return;
                              }
                              if (
                                sendPreparationRef.current?.contextKey === modelSelectionContextKey
                              )
                                return;
                              return selectComposerModel(nextModel, {
                                dispatch,
                                modelSelectionContextKey,
                                sessionId,
                                effectiveAgentId,
                                agentSelectedModel,
                                effectiveSelectedModel,
                                availableModels: selectableModels,
                              });
                            }}
                          />
                        )}
                      </div>
                    )}
                    <RunControlButton
                      isRunning={isSubmissionRunActive && !hasSideChatCommand}
                      isStopping={isStopping && !hasSideChatCommand}
                      canSubmit={canSubmit}
                      canQueue={canQueue}
                      size="large"
                      sendTitle={sendShortcutLabel}
                      onStop={onStop && canStopRun ? handleStopClick : undefined}
                      onSend={() => void handleSubmit()}
                    />
                  </div>
                </div>
              </>
            ) : (
              <>
                <FeatureTextarea
                  {...slashSearchInputProps}
                  containerClassName={isLarge ? undefined : 'basis-full'}
                  key={draftKey}
                  featureLabel={featureToken?.label}
                  featureIcon={featureToken?.icon}
                  featureAppearance={catalogSelection ? 'catalog' : undefined}
                  removeLabel={
                    featureToken?.removeLabel ?? i18nService.t('appPluginRemoveMode')
                  }
                  onRemoveFeature={removeComposerFeature}
                  onLayoutChange={resizeTextarea}
                  ref={textareaRef}
                  value={value}
                  onChange={handleInputChange}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  onContextMenu={handleContextMenu}
                  placeholder={effectivePlaceholder}
                  disabled={disabled && !allowDraftWhileDisabled}
                  rows={1}
                  className={textareaClass}
                />

                {!remoteManaged && (
                  <div className="flex flex-1 items-center gap-1">
                    {appComposer.options}
                    {supportsAgentControls && (
                      <ComposerFeatureMenu
                        key={catalogContextKey}
                        backLabel={i18nService.t('back')}
                        items={composerFeatures}
                        rootSearch={featureMenuSearch}
                        viewportPlacement
                        preventTriggerPointerFocus={Boolean(activeSlashSearch)}
                        onOpen={openFeatureMenu}
                        onClose={catalog.onClose}
                        label={i18nService.t('composerFeatures')}
                        disabled={composerFeatures.every(item => item.disabled)}
                      />
                    )}
                    {supportsSpeechInput && (
                      <SpeechInputControls
                        key={`speech:${draftKey}`}
                        realtime={realtimeVoice}
                        transcription={transcriptionActivity}
                        disabled={(disabled && !allowDraftWhileDisabled) || isRunActive}
                        onTranscript={insertSpeechTranscript}
                      />
                    )}
                    {supportsAgentControls && (
                      <>
                        <PermissionModeSelector disabled={disabled} />
                        {contextUsageBadge}
                      </>
                    )}
                  </div>
                )}

                <RunControlButton
                  isRunning={isSubmissionRunActive && !hasSideChatCommand}
                  isStopping={isStopping && !hasSideChatCommand}
                  canSubmit={canSubmit}
                  canQueue={canQueue}
                  size="normal"
                  sendTitle={sendShortcutLabel}
                  onStop={onStop && canStopRun ? handleStopClick : undefined}
                  onSend={() => void handleSubmit()}
                />
              </>
            )}
          </div>
        </div>
        {disabled && disabledMessage && (
          <p role="status" className="px-3 pb-2 text-xs text-secondary">
            {disabledMessage}
          </p>
        )}
        {engineReadiness.ready &&
          ((goalSubmissionBlocked && goalReadFailed) || goalExecutionReadFailed) && (
          <div role="status" className="flex items-center gap-2 px-3 pb-2 text-xs text-secondary">
            <span>{i18nService.t('coworkSessionStateReadFailed')}</span>
            <button
              type="button"
              className="shrink-0 underline disabled:cursor-wait disabled:opacity-50"
              disabled={goalReadPending || disabled}
              onClick={() => void retryGoalReadRef.current?.()}
            >
              {i18nService.t(
                goalReadPending ? 'coworkSessionStateChecking' : 'coworkSessionStateRetry',
              )}
            </button>
            {canSendWithStaleGoalActivity && onStop && (
              <button
                type="button"
                className="shrink-0 underline"
                onClick={handleStopClick}
              >
                {i18nService.t('coworkStopTask')}
              </button>
            )}
          </div>
        )}
        {/* Context menu for textarea */}
        {contextMenuPos && (
          <div
            ref={contextMenuRef}
            className="fixed z-50 min-w-[140px] rounded-lg border border-border bg-surface shadow-lg overflow-hidden py-1"
            style={{ top: contextMenuPos.y, left: contextMenuPos.x }}
            role="menu"
          >
            {contextMenuItems.map(item => (
              <button
                key={item.action}
                type="button"
                onClick={() => {
                  if (!item.disabled) {
                    handleContextMenuAction(item.action);
                  }
                }}
                className={`w-full px-3 py-1.5 text-sm text-left transition-colors ${
                  item.disabled
                    ? 'text-gray-400 dark:text-gray-500'
                    : 'text-foreground hover:bg-surface-raised'
                }`}
                role="menuitem"
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  },
);

CoworkPromptInput.displayName = 'CoworkPromptInput';

export default CoworkPromptInput;
