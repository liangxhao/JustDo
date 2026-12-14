import { BrowserWindow, ipcMain } from 'electron';

import {
  AgentExecutionRuntimeId,
  AgentExecutionSelectionError,
  AgentExecutionSelectionOrigin,
  type AssistantRuntimeModelOverride,
  RuntimeModelKind,
} from '../../../shared/agents/agentExecutionSelection';
import { MAIN_USER_AGENT_ID } from '../../../shared/agents/agents';
import {
  parseBrowserAnnotationPrompt,
  replaceBrowserGatewayRecording,
} from '../../../shared/browser/browserMessageContext';
import type { RecordingFileReference } from '../../../shared/browser/browserRecordingFiles';
import type { CoworkAttachmentPayload } from '../../../shared/cowork/attachments';
import { hasMessageInput } from '../../../shared/cowork/messageInput';
import { NativeSessionDispatchIpc } from '../../../shared/cowork/nativeSessionDispatch';
import { type CancelSessionStartInput, SessionStartIpc } from '../../../shared/cowork/sessionStart';
import type { SessionTitleTarget } from '../../../shared/cowork/sessionTitle';
import { WorktreeInitialCommitIpc } from '../../../shared/cowork/worktreeInitialCommit';
import type { McpAppWorkspaceBinding } from '../../../shared/plugins/mcpApps';
import {
  getEffectiveCustomProviderDisplayName,
  isJustDoCustomProviderKey,
  normalizeOpenClawProviderId,
} from '../../../shared/providers';
import { matchesModelSelectionIdentity } from '../../../shared/providers/modelSelectionIdentity';
import { resolvePermissionMode } from '../../../shared/security/approvals';
import { ProjectInitialCommitError } from '../../core/filesystem/projectInitialCommit';
import { resolveTaskWorkingDirectory } from '../../core/filesystem/taskWorkspace';
import { t } from '../../core/i18n';
import type { CoworkStore } from '../../data/coworkStore';
import type { CoworkEngineRouter } from '../../engine';
import type { OpenClawEngineStatus } from '../../openclaw/runtime/openclawEngineManager';
import {
  createSessionWorktree,
  discardPreparedWorktreeSession,
  readWorktreeSourceCommit,
  WorktreeRepositoryNoCommitsError,
} from '../../openclaw/sessions/worktreeSession';
import {
  type AppSessionParticipants,
  cancelSessionPluginsWithoutWaiting,
} from '../../plugins/app/sessionParticipants';
import { WorkspaceAppAdoptionUnavailable, type WorkspaceAppSessions } from '../../plugins/mcp/workspaceAppSession';
import { resolveAllEnabledProviderConfigs } from '../../providers/providerApiConfig';
import { captureInitialDispatchLease, NativeSessionDispatcher } from './nativeSessionDispatch';
import { WorktreeInitialCommitOffers } from './worktreeInitialCommitOffers';

interface SessionExecutionHandlerDependencies {
  getStartupEngineNotReadyResponse?: () => { success: boolean; code: string; error: string } | undefined;
  workspaceAppSessions?: WorkspaceAppSessions;
  getMainWindow?: () => BrowserWindow | null;
  getSessionPlugins?: () => AppSessionParticipants;
  ensureEngineRunning: () => Promise<OpenClawEngineStatus>;
  getCoworkStore: () => CoworkStore;
  getCoworkEngineRouter: () => CoworkEngineRouter;
  waitForConfigUpdates: () => Promise<void>;
  hasNativeLanguageModel?: (modelRef: string) => boolean;
  bindInitialRecordingReference?: (
    sessionId: string, workspaceRoot: string, reference: RecordingFileReference,
  ) => Promise<boolean>;
  requestGateway?: <T>(method: string, params?: unknown) => Promise<T>;
  getEngineNotReadyResponse: (status: OpenClawEngineStatus) => {
    success: boolean;
    code: string;
    error: string;
    engineStatus: OpenClawEngineStatus;
  };
}

interface StartSessionOptions {
  appWorkspaceRequestId?: string;
  rendererDispatch?: boolean;
  worktree?: boolean;
  prompt: string;
  gatewayPrompt?: string;
  cwd?: string;
  title?: string;
  activeSkillIds?: string[];
  attachments?: CoworkAttachmentPayload[];
  agentId?: string;
  modelRef?: string;
  externalRuntimeModel?: AssistantRuntimeModelOverride;
  requireExternalModel?: true;
  clientTurnId?: string;
  startedAt?: number;
}

const broadcastSessionError = (sessionId: string, error: unknown): void => {
  const errorMessage = error instanceof Error ? error.message : String(error);
  BrowserWindow.getAllWindows().forEach(window => {
    if (window.isDestroyed()) return;
    window.webContents.send('cowork:stream:error', { sessionId, error: errorMessage });
  });
};

const resolveConfiguredInitialModelRef = (requested: string): string | undefined => {
  const routes = resolveAllEnabledProviderConfigs().flatMap(provider => {
    const providerId = isJustDoCustomProviderKey(provider.providerName)
      ? normalizeOpenClawProviderId(getEffectiveCustomProviderDisplayName(
          provider.providerName, provider.displayName,
        ))
      : normalizeOpenClawProviderId(provider.providerName);
    return provider.models.map(model => `${providerId}/${model.id.trim()}`);
  });
  // A concrete user-provider route wins over a built-in model's short alias.
  return routes.find(route => route === requested) ??
    routes.find(route => matchesModelSelectionIdentity(route, requested));
};

export const registerCoworkSessionExecutionHandlers = ({
  getStartupEngineNotReadyResponse,
  ensureEngineRunning,
  getCoworkStore,
  getCoworkEngineRouter,
  waitForConfigUpdates,
  hasNativeLanguageModel,
  bindInitialRecordingReference,
  getEngineNotReadyResponse,
  requestGateway,
  getMainWindow,
  getSessionPlugins,
  workspaceAppSessions,
}: SessionExecutionHandlerDependencies): void => {
  const nativeDispatcher = new NativeSessionDispatcher();
  const initialCommitOffers = new WorktreeInitialCommitOffers(() =>
    getCoworkStore().getConfig().workingDirectory,
  );
  ipcMain.handle(WorktreeInitialCommitIpc.Confirm, (event, input: unknown) =>
    initialCommitOffers.confirm(event, input),
  );
  ipcMain.handle(WorktreeInitialCommitIpc.Dismiss, (event, id: unknown) =>
    initialCommitOffers.dismiss(event, id),
  );
  ipcMain.handle(NativeSessionDispatchIpc.Respond, (event, input: unknown) =>
    nativeDispatcher.respond(event, input),
  );
  type PendingStart = {
    cancelled: boolean;
    sessionId?: string;
    cancelBeforeAdmission: () => void;
    cancellation: Promise<void>;
    confirmCancellation?: () => void;
    stopping?: Promise<{ success: boolean; error?: string }>;
  };
  const pendingStarts = new Map<string, PendingStart>();
  ipcMain.handle(SessionStartIpc.Cancel, async (_event, input: CancelSessionStartInput) => {
    if (!input || typeof input.clientTurnId !== 'string' || !input.clientTurnId.trim()) {
      return { success: false, error: 'Invalid start operation.' };
    }
    const operation = pendingStarts.get(input.clientTurnId);
    if (!operation) {
      // Admission may have replied immediately before this IPC was delivered.
      // An old cancellation must never abort a later turn in the same session.
      const store = getCoworkStore();
      const timing = store.getSessionRunByClientTurnId(input.clientTurnId);
      if (!timing) return { success: false, error: 'Unknown start operation.' };
      if (timing.state !== 'running') return { success: true };
      if (store.getLatestSessionRun(timing.sessionId)?.id !== timing.id) {
        return { success: false, error: 'The start operation is no longer current.' };
      }
      try {
        cancelSessionPluginsWithoutWaiting(getSessionPlugins, timing.sessionId, input.clientTurnId);
        await getCoworkEngineRouter().stopSession(timing.sessionId, {
          diagnosticUserInitiated: true,
        });
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to stop session',
        };
      }
    }
    operation.cancelled = true;
    if (!operation.sessionId) {
      operation.cancelBeforeAdmission();
      return { success: true };
    }
    if (operation.stopping) return operation.stopping;
    const stopping = (async () => {
      try {
        cancelSessionPluginsWithoutWaiting(
          getSessionPlugins,
          operation.sessionId!,
          input.clientTurnId,
        );
        await getCoworkEngineRouter().stopSession(operation.sessionId!, {
          diagnosticUserInitiated: true,
        });
        operation.confirmCancellation?.();
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to stop session',
        };
      } finally {
        operation.stopping = undefined;
      }
    })();
    operation.stopping = stopping;
    return stopping;
  });
  ipcMain.handle('cowork:session:start', async (event, options: StartSessionOptions) => {
    let operation: PendingStart | undefined;
    let dispatchLease: ReturnType<typeof captureInitialDispatchLease> | undefined;
    let worktreeDispatchStarted = false;
    let appBinding: McpAppWorkspaceBinding | undefined;
    try {
      if (!options || typeof options.prompt !== 'string' || !hasMessageInput(options)) {
        return { success: false, error: 'Prompt is required.' };
      }
      const startupUnavailable = getStartupEngineNotReadyResponse?.();
      if (startupUnavailable) return startupUnavailable;
      if (options.modelRef !== undefined && (
        typeof options.modelRef !== 'string' || !options.modelRef.trim() ||
        !options.modelRef.trim().includes('/')
      )) return { success: false, error: t('selectedModelUnavailable') };
      if (options.requireExternalModel !== undefined &&
          (options.requireExternalModel !== true || options.modelRef === undefined)) {
        return { success: false, error: t('selectedModelUnavailable') };
      }
      if (options.rendererDispatch !== undefined && typeof options.rendererDispatch !== 'boolean') {
        return { success: false, error: t('coworkInitialDispatchInvalid') };
      }
      if (options.rendererDispatch) {
        const window = getMainWindow?.();
        if (
          !window ||
          window.isDestroyed() ||
          event.sender.isDestroyed() ||
          event.sender !== window.webContents ||
          event.senderFrame !== window.webContents.mainFrame ||
          !/^https?:\/\//i.test(window.webContents.getURL()) ||
          typeof options.clientTurnId !== 'string' ||
          !options.clientTurnId.trim()
        ) {
          return {
            success: false,
            error: t('coworkInitialDispatchUnavailable'),
          };
        }
        dispatchLease = captureInitialDispatchLease(event, () => {
          if (operation && (!operation.sessionId || (options.worktree && !worktreeDispatchStarted))) {
            operation.cancelled = true;
            operation.cancelBeforeAdmission();
          }
        });
      }
      if (options.worktree !== undefined && typeof options.worktree !== 'boolean') {
        return { success: false, error: t('worktreeSelectionInvalid') };
      }
      if (
        options.appWorkspaceRequestId !== undefined &&
        (!options.rendererDispatch ||
          options.worktree ||
          !workspaceAppSessions ||
          typeof options.appWorkspaceRequestId !== 'string' ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
            options.appWorkspaceRequestId,
          ))
      )
        return { success: false, error: t('coworkInitialDispatchInvalid') };
      if (options.worktree && !requestGateway) {
        return { success: false, error: t('worktreeCreateUnavailable') };
      }
      if (
        options.gatewayPrompt !== undefined &&
        (typeof options.gatewayPrompt !== 'string' || !options.gatewayPrompt.trim())
      ) {
        return { success: false, error: 'Gateway prompt is invalid.' };
      }

      if (options.clientTurnId) {
        if (pendingStarts.has(options.clientTurnId)) {
          return { success: false, error: 'The start operation is already pending.' };
        }
        let cancelBeforeAdmission!: () => void;
        const cancellation = new Promise<void>(resolve => {
          cancelBeforeAdmission = resolve;
        });
        operation = { cancelled: false, cancelBeforeAdmission, cancellation };
        pendingStarts.set(options.clientTurnId, operation);
      }
      const initialCommitGeneration = dispatchLease ? initialCommitOffers.beginStart() : undefined;
      await Promise.race([waitForConfigUpdates(), ...(operation ? [operation.cancellation] : [])]);
      if (operation?.cancelled) return { success: false, cancelled: true };
      const startupAfterConfig = getStartupEngineNotReadyResponse?.();
      if (startupAfterConfig) return startupAfterConfig;
      const store = getCoworkStore();
      const agentId = options.agentId || MAIN_USER_AGENT_ID;
      if (agentId !== MAIN_USER_AGENT_ID && store.getConfig().allowMainAgentSwitch !== true) {
        return { success: false, error: 'agentUnavailable' };
      }
      const existingTiming = options.clientTurnId
        ? store.getSessionRunByClientTurnId(options.clientTurnId)
        : undefined;
      if (existingTiming) {
        const existingSession = store.getSession(existingTiming.sessionId);
        if (existingSession?.agentId === agentId) {
          return { success: true, session: existingSession, timing: existingTiming };
        }
      }
      const engineStatus = await Promise.race([
        ensureEngineRunning(),
        ...(operation ? [operation.cancellation.then((): null => null)] : []),
      ]);
      if (!engineStatus || operation?.cancelled) return { success: false, cancelled: true };
      const startupAfterEngine = getStartupEngineNotReadyResponse?.();
      if (startupAfterEngine) return startupAfterEngine;
      if (engineStatus.phase !== 'running') {
        return getEngineNotReadyResponse(engineStatus);
      }

      const config = store.getConfig();
      if (agentId !== MAIN_USER_AGENT_ID && config.allowMainAgentSwitch !== true) {
        return { success: false, error: 'agentUnavailable' };
      }
      const permissionMode = resolvePermissionMode(config.permissionMode);
      const selectedWorkspaceRoot = (options.cwd || config.workingDirectory || '').trim();
      if (!selectedWorkspaceRoot) {
        return { success: false, error: 'Please select a task folder before submitting.' };
      }

      const fallbackTitle = options.prompt.split('\n')[0].slice(0, 50) || 'New Session';
      const agent = store.getAgent(agentId);
      if (!agent || !agent.enabled || agent.deletedAt)
        return { success: false, error: 'agentUnavailable' };
      const savedSelection = agent.executionSelection;
      let executionSelection = savedSelection?.runtimeId === AgentExecutionRuntimeId.OpenClaw
        ? undefined : savedSelection;
      if (executionSelection && (options.worktree || options.appWorkspaceRequestId))
        return { success: false, error: t('agentExecutionBranchUnavailable') };
      const override = options.externalRuntimeModel;
      if (override !== undefined) {
        if (!executionSelection || override?.runtimeId !== executionSelection.runtimeId)
          return { success: false, error: AgentExecutionSelectionError.BindingConflict };
        executionSelection = { ...executionSelection, model: { kind: RuntimeModelKind.Native, id: override.modelId } };
      }
      const resolveInitialModelRef = (requested: string) => {
        if (options.requireExternalModel) return hasNativeLanguageModel?.(requested) ? requested : undefined;
        return resolveConfiguredInitialModelRef(requested);
      };
      let selectedModelRef: string | undefined;
      if (executionSelection) {
        selectedModelRef = executionSelection.model.kind === RuntimeModelKind.Native && typeof executionSelection.model.id === 'string'
          ? `${executionSelection.runtimeId}/${executionSelection.model.id}` : undefined;
        if (options.requireExternalModel ||
            (options.modelRef !== undefined && options.modelRef !== selectedModelRef))
          return { success: false, error: AgentExecutionSelectionError.BindingConflict };
      } else if (options.modelRef !== undefined) {
        selectedModelRef = resolveInitialModelRef(options.modelRef.trim());
        if (!selectedModelRef) return { success: false, error: t('selectedModelUnavailable') };
      }
      const assertInitialModelAvailable = () => {
        if (!executionSelection && selectedModelRef && resolveInitialModelRef(selectedModelRef) !== selectedModelRef)
          throw Object.assign(new Error(t('selectedModelUnavailable')), { requestSent: false });
      };
      const initialModelRef = executionSelection ? selectedModelRef : selectedModelRef ??
        (agentId === 'main' ? undefined : agent.model.trim() || undefined);
      let resolvedWorkspaceRoot = resolveTaskWorkingDirectory(selectedWorkspaceRoot);
      // An explicit local commit avoids remote discovery. An unborn repository
      // still reaches Gateway's repository validation and initial-commit offer.
      const worktreeSourceCommit = options.worktree
        ? await readWorktreeSourceCommit(resolvedWorkspaceRoot)
        : undefined;
      if (operation?.cancelled) return { success: false, cancelled: true };
      const createSession = (reservedSessionId?: string) =>
        store.createSession(
          options.title?.trim() || fallbackTitle,
          resolvedWorkspaceRoot,
          config.executionMode || 'local',
          options.activeSkillIds || [],
          agentId,
          permissionMode,
          initialModelRef,
          undefined,
          undefined,
          reservedSessionId,
          executionSelection ? { executionDefault: { selection: executionSelection,
            sourceRevision: agent.executionRevision ?? 0, origin: AgentExecutionSelectionOrigin.AssistantDefault } }
            : { captureExecutionDefault: false },
        );
      const adopted = options.appWorkspaceRequestId
        ? await workspaceAppSessions!.adopt(
            event.sender,
            { requestId: options.appWorkspaceRequestId, cwd: resolvedWorkspaceRoot, agentId },
            createSession,
            () => !operation?.cancelled && dispatchLease?.isCurrent() === true,
          ).catch((error: unknown): undefined => {
            if (!(error instanceof WorkspaceAppAdoptionUnavailable)) throw error;
            return undefined;
          })
        : undefined;
      if (options.appWorkspaceRequestId && !adopted) {
        if (operation?.cancelled || !dispatchLease?.isCurrent())
          return { success: false, cancelled: true };
        const current = store.getConfig();
        const currentAgent = store.getAgent(agentId);
        if (
          current.workingDirectory !== config.workingDirectory ||
          resolvePermissionMode(current.permissionMode) !== permissionMode ||
          (agentId !== MAIN_USER_AGENT_ID && current.allowMainAgentSwitch !== true) ||
          !currentAgent?.enabled || currentAgent.deletedAt
        ) return { success: false, error: t('coworkInitialDispatchUnavailable') };
      }
      const session = adopted?.value ?? createSession();
      appBinding = adopted?.binding;
      const appWorkspaceAdopted = appBinding ? { appWorkspaceAdopted: true as const } : {};
      if (appBinding && operation) operation.sessionId = session.id;
      if (options.worktree) {
        try {
          resolvedWorkspaceRoot = await createSessionWorktree(
            store, session, requestGateway!, worktreeSourceCommit,
          );
        } catch (error) {
          if (!(error instanceof WorktreeRepositoryNoCommitsError) ||
            initialCommitGeneration === undefined || !dispatchLease?.isCurrent() || operation?.cancelled) {
            throw error;
          }
          try {
            const offer = await initialCommitOffers.open(
              event,
              resolvedWorkspaceRoot,
              initialCommitGeneration,
              () => dispatchLease?.isCurrent() === true && !operation?.cancelled,
            );
            if (offer) return { success: false, worktreeInitialCommit: offer };
          } catch (inspectError) {
            return {
              success: false,
              error: t(inspectError instanceof ProjectInitialCommitError
                ? inspectError.code
                : 'worktreeInitialCommitUnavailable'),
            };
          }
          throw error;
        }
        if (operation?.cancelled) {
          await discardPreparedWorktreeSession(store, session.id, requestGateway!);
          return { success: false, cancelled: true };
        }
      }
      let outbound = options.gatewayPrompt ?? options.prompt;
      if (bindInitialRecordingReference && options.rendererDispatch && options.gatewayPrompt) {
        const browser = parseBrowserAnnotationPrompt(outbound);
        const recording = browser?.recording;
        if (recording?.recordingRef) {
          const bound = await bindInitialRecordingReference(
            session.id, resolvedWorkspaceRoot, recording.recordingRef,
          ).catch(() => false);
          let recordingUnavailable = false;
          if (!bound) {
            const fallback = browser.annotations.length || browser.modelContext.trim()
              ? replaceBrowserGatewayRecording(outbound, undefined) ?? options.prompt
              : browser.userText || options.prompt;
            outbound = recording.steps.length
              ? replaceBrowserGatewayRecording(outbound, {
                  ...recording, recordingRef: undefined, recordingDetailsUnavailable: true,
                }) ?? fallback
              : fallback;
            recordingUnavailable = !hasMessageInput({ prompt: outbound, attachments: options.attachments });
          }
          if (operation?.cancelled || recordingUnavailable) {
            if (options.worktree) await discardPreparedWorktreeSession(store, session.id, requestGateway!);
            else if (!appBinding) store.deleteSession(session.id);
            return {
              success: false,
              ...(operation?.cancelled ? { cancelled: true } : { error: t('recordingNetworkOnlySubmission') }),
              ...(appBinding ? { session: store.getSession(session.id) ?? session } : {}),
              ...appWorkspaceAdopted,
            };
          }
        }
      }
      const pluginSubmission = getSessionPlugins?.().matches(outbound) === true;
      if (pluginSubmission) {
        if (!getSessionPlugins || !options.clientTurnId)
          throw new Error('appPluginLaunchContractUnavailable');
        if (operation) operation.sessionId = session.id;
        await getSessionPlugins().register({
          sessionId: session.id,
          clientTurnId: options.clientTurnId,
          prompt: outbound.trim(),
          assertCurrent: () => {
            if (operation?.cancelled) throw new Error('appPluginLaunchContractUnavailable');
          },
        });
        if (operation?.cancelled) {
          await getSessionPlugins().cancel(session.id, options.clientTurnId);
          if (options.worktree) await discardPreparedWorktreeSession(store, session.id, requestGateway!);
          return {
            success: false,
            cancelled: true,
            ...(appBinding ? { session: store.getSession(session.id) ?? session } : {}),
            ...appWorkspaceAdopted,
          };
        }
      }
      store.updateSession(session.id, { status: 'running' });
      const timing =
        options.clientTurnId && Number.isFinite(options.startedAt)
          ? store.beginSessionRun({
              sessionId: session.id,
              clientTurnId: options.clientTurnId,
              startedAt: options.startedAt!,
            })
          : undefined;

      let resolveAdmission!: () => void;
      let rejectAdmission!: (error: unknown) => void;
      let admissionSettled = false;
      let nativeTitleTarget: SessionTitleTarget | undefined;
      const admission = new Promise<void>((resolve, reject) => {
        resolveAdmission = resolve;
        rejectAdmission = reject;
      });
      const cancelledBeforeWorktreeDispatch = () =>
        options.worktree && options.rendererDispatch && operation?.cancelled && !worktreeDispatchStarted;
      const run = getCoworkEngineRouter().startSession(
        session.id,
        outbound,
        {
          skillIds: options.activeSkillIds,
          workspaceRoot: resolvedWorkspaceRoot,
          confirmationMode: 'modal',
          automaticErrorRetry: options.rendererDispatch === true && !pluginSubmission && !appBinding,
          attachments: options.attachments,
          agentId,
          ...(selectedModelRef ? { initialModelRef: selectedModelRef } : {}),
          clientTurnId: options.clientTurnId,
          ...(appBinding ? { expectedInitialSessionId: appBinding.gatewaySessionId } : {}),
          ...(options.rendererDispatch
            ? {
                dispatchChatSend: (
                  params: Record<string, unknown>,
                  prepared: { sessionKey: string },
                ) => {
                  if (options.worktree) {
                    if (cancelledBeforeWorktreeDispatch()) {
                      throw Object.assign(new Error(t('coworkInitialDispatchCancelled')), {
                        requestSent: false,
                      });
                    }
                    worktreeDispatchStarted = true;
                  }
                  return nativeDispatcher.dispatch(
                    event,
                    {
                      clientTurnId: options.clientTurnId!,
                      sessionId: session.id,
                      sessionKey: prepared.sessionKey,
                      ...appWorkspaceAdopted,
                      params,
                    },
                    dispatchLease,
                  );
                },
              }
            : {}),
          ...(pluginSubmission
            ? {
                beforeNativeSend: async () => {
                  assertInitialModelAvailable();
                  if (operation?.cancelled) throw new Error('appPluginLaunchContractUnavailable');
                  await getSessionPlugins!().markSubmissionStarted(
                    session.id,
                    options.clientTurnId!,
                  );
                },
                onNativeSendAbandoned: async () => {
                  await getSessionPlugins!().abortBeforeSend(session.id, options.clientTurnId!);
                },
              }
            : {}),
          ...(selectedModelRef && !executionSelection && !pluginSubmission
            ? { beforeNativeSend: async () => assertInitialModelAvailable() }
            : {}),
          onAccepted: prepared => {
            if (prepared) {
              nativeTitleTarget = {
                sessionKey: prepared.sessionKey,
                nativeSessionId: prepared.gatewaySessionId,
                lifecycleRevision: prepared.lifecycleRevision ?? null,
              };
            }
            admissionSettled = true;
            resolveAdmission();
          },
        },
      );
      if (operation) {
        operation.sessionId = session.id;
        operation.confirmCancellation = () => {
          if (timing) store.finishSessionRun(timing.id, 'aborted', Date.now());
          if (!admissionSettled) {
            admissionSettled = true;
            resolveAdmission();
          }
        };
      }
      void run
        .then(() => {
          if (!admissionSettled) {
            admissionSettled = true;
            resolveAdmission();
          }
        })
        .catch(error => {
          if (pluginSubmission)
            void getSessionPlugins!()
              .cancel(session.id, options.clientTurnId)
              .catch((): void => undefined);
          if (!admissionSettled) {
            admissionSettled = true;
            rejectAdmission(error);
          }
          if (cancelledBeforeWorktreeDispatch()) return;
          console.error('[Cowork] session error:', error);
          try {
            if (store.getSession(session.id)?.status !== 'error') {
              store.updateSession(session.id, { status: 'error' });
              broadcastSessionError(session.id, error);
            }
          } catch (handlerError) {
            console.error('[Cowork] failed to send error notification to renderer:', handlerError);
          }
        });
      await admission.catch(error => {
        if (!cancelledBeforeWorktreeDispatch()) throw error;
      });
      if (cancelledBeforeWorktreeDispatch()) {
        await discardPreparedWorktreeSession(store, session.id, requestGateway!);
        return { success: false, cancelled: true };
      }

      return {
        success: true,
        session: store.getSession(session.id) || { ...session, status: 'running' as const },
        ...appWorkspaceAdopted,
        ...(nativeTitleTarget ? { nativeTitleTarget } : {}),
        ...(timing
          ? { timing: store.getSessionRunByClientTurnId(timing.clientTurnId) ?? timing }
          : {}),
      };
    } catch (error) {
      return {
        success: false,
        ...(options?.appWorkspaceRequestId && operation?.sessionId
          ? { session: getCoworkStore().getSession(operation.sessionId) ?? undefined }
          : {}),
        ...(appBinding ? { appWorkspaceAdopted: true } : {}),
        ...((options?.worktree || options?.appWorkspaceRequestId) && operation?.cancelled
          ? { cancelled: true }
          : {}),
        error: error instanceof Error ? t(error.message) : 'Failed to start session',
      };
    } finally {
      dispatchLease?.dispose();
      if (operation && pendingStarts.get(options.clientTurnId!) === operation) {
        pendingStarts.delete(options.clientTurnId!);
      }
    }
  });
};
