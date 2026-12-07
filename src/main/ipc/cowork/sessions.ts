import { randomUUID } from 'crypto';
import { ipcMain } from 'electron';

import type { AutomaticErrorRetryActivitySnapshot } from '../../../shared/cowork/automaticErrorRetry';
import {
  type CopyCoworkSessionInput,
  CoworkSessionCopyIpc,
} from '../../../shared/cowork/sessionCopy';
import {
  SESSION_SUMMARY_BATCH_LIMIT,
  SessionDirectoryIpc,
} from '../../../shared/cowork/sessionDirectory';
import {
  CoworkSessionForkIpc,
  type ForkCoworkSessionInput,
} from '../../../shared/cowork/sessionFork';
import {
  type BeginSessionRunInput,
  SessionRunBeginErrorCode,
  SessionRunIpc,
  type SessionRunState,
  type SessionRuntimeActivity,
  type SessionRuntimeSnapshot,
  type SessionRunTiming,
  type SessionRunUnknownInput,
  type UnknownSessionFollowupInput,
  type UnknownSessionFollowupResult,
} from '../../../shared/cowork/sessionRun';
import { CoworkSessionSearchIpc } from '../../../shared/cowork/sessionSearch';
import type { CoworkSubagentConversationIdentity } from '../../../shared/cowork/subagentDetails';
import { ExternalSessionSource } from '../../../shared/integrations/externalSession';
import {
  isPermissionMode,
  type PermissionMode,
} from '../../../shared/security/approvals';
import { t } from '../../core/i18n';
import { isHistoryWorkspaceAvailable } from '../../cowork/sessions/historyWorkspace';
import { createNativeChildSessionDiscovery } from '../../cowork/sessions/nativeChildSessionDiscovery';
import { copyCoworkSession, forkCoworkSession, type SessionBranchOperationDependencies } from '../../cowork/sessions/sessionBranchOperations';
import { deleteBoundNativeSession } from '../../cowork/sessions/sessionDeletion';
import { ActiveSessionRunError, type CoworkSession, type CoworkStore } from '../../data/coworkStore';
import type { CoworkEngineRouter } from '../../engine';
import { isWorkspacePathWithin } from '../../engine/openclaw/runtimeAdapterSupport';
import type { PermissionModeOperationResult } from '../../openclaw/permissions/sessionPermissionModeCoordinator';
import { buildManagedSessionKey } from '../../openclaw/sessions/openclawSessionKeys';
import {
  parseCoworkSessionSearchOptions,
  searchCoworkSessionMessages,
} from '../../openclaw/sessions/openclawSessionSearch';
import {
  type AppSessionParticipants,
  cancelSessionPluginsWithoutWaiting,
} from '../../plugins/app/sessionParticipants';
import type { WorkspaceAppSessions } from '../../plugins/mcp/workspaceAppSession';
import { registerMcpAppHandlers } from '../plugins/mcpApps';
import { registerAutomaticErrorRetryHandlers } from './automaticErrorRetry';
import { registerSessionWorkspaceHandler } from './sessionWorkspace';

interface SessionHandlerDependencies {
  isAllowedWorkspaceSender?: (event: Electron.IpcMainInvokeEvent) => boolean;
  getStartupEngineNotReadyResponse?: () => { success: boolean; code: string; error: string } | undefined;
  workspaceAppSessions?: WorkspaceAppSessions;
  getSessionPlugins?: () => AppSessionParticipants;
  getCoworkStore: () => CoworkStore;
  getCoworkEngineRouter: () => CoworkEngineRouter;
  getAutomaticErrorRetryActivity?: () => AutomaticErrorRetryActivitySnapshot | null;
  isExternalSessionExecuting?: (sessionId: string) => boolean;
  setSessionPermissionMode: (
    sessionId: string,
    permissionMode: PermissionMode,
    options?: { deferIfActive?: boolean },
  ) => Promise<PermissionModeOperationResult>;
  requestGateway?: <T>(method: string, params?: unknown) => Promise<T>;
  onSessionsChanged?: () => void;
}

const isRestartCheckpoint = (timing: SessionRunTiming | undefined): boolean =>
  timing?.state === 'aborted' &&
  timing.startedAt === timing.acceptedAt &&
  timing.startedAt === timing.endedAt;

export const registerCoworkSessionHandlers = ({
  isAllowedWorkspaceSender,
  getStartupEngineNotReadyResponse,
  getCoworkStore,
  getCoworkEngineRouter,
  getAutomaticErrorRetryActivity,
  isExternalSessionExecuting,
  setSessionPermissionMode,
  requestGateway,
  workspaceAppSessions,
  onSessionsChanged,
  getSessionPlugins,
}: SessionHandlerDependencies) => {
  registerAutomaticErrorRetryHandlers({
    isAllowedSender: event => isAllowedWorkspaceSender?.(event) === true,
    getStore: getCoworkStore, getRouter: getCoworkEngineRouter,
    getActivity: () => getAutomaticErrorRetryActivity?.() ?? null,
  });
  const sessionBranchDependencies: SessionBranchOperationDependencies = {
    getCoworkStore,
    getCoworkEngineRouter,
    requestGateway,
    isManagedSession: sessionId => getSessionPlugins?.().isManaged(sessionId),
  };
  const deletingSessionSets = new Set<ReadonlySet<string>>();
  const isProductSessionDeleting = (sessionId: string) => [...deletingSessionSets].some(ids => ids.has(sessionId));
  const discoverNativeChildSessions = createNativeChildSessionDiscovery({
    getCoworkStore,
    requestGateway,
    isParentDeleting: isProductSessionDeleting,
  });
  const disposeMcpAppResourcePreviews = registerMcpAppHandlers({
    isAllowedWorkspaceSender,
    getCoworkStore,
    getCoworkEngineRouter,
    requestGateway,
    workspaceAppSessions,
  });
  const unknownAdmissions = new Map<string, { id: string; runId: string; cancelled: boolean }>();
  const stoppingSessions = new Map<string, Promise<{ success: boolean; error?: string }>>();
  const setSessionWorkspace = registerSessionWorkspaceHandler({
    getCoworkStore,
    getCoworkEngineRouter,
    isAllowedSender: event => isAllowedWorkspaceSender?.(event) === true,
    isManaged: sessionId => getSessionPlugins?.().isManaged(sessionId) === true,
    blocksWorkspaceChange: (sessionId, cwd) =>
      getSessionPlugins?.().blocksWorkspaceChange(sessionId, cwd) === true,
    isBlocked: sessionId => stoppingSessions.has(sessionId) || unknownAdmissions.has(sessionId) ||
      getSessionPlugins?.().isDeleting(sessionId) === true,
    onSessionsChanged,
  });
  const idleConfirmations = new Map<string, { count: number; observedAt: number }>();
  const revisions = new Map<string, number>();
  const terminalOutcomes = new Map<string, Exclude<SessionRunState, 'running' | 'completed'>>();
  const finalizedOutcomes = new Map<
    string,
    { id: string; state: Exclude<SessionRunState, 'running'> }
  >();
  const nextRevision = (sessionId: string): number => {
    const revision = Math.max(Date.now(), (revisions.get(sessionId) ?? 0) + 1);
    revisions.set(sessionId, revision);
    return revision;
  };
  const reconcileRuntimeStatus = async (
    sessionId: string,
    raw: SessionRuntimeActivity,
  ): Promise<SessionRuntimeSnapshot> => {
    const store = getCoworkStore();
    let timing = store.getLatestSessionRun(sessionId);
    const external = store.getSession?.(sessionId)?.external;
    if (external?.readOnly === true && (
      external.origin === ExternalSessionSource.Cli ||
      external.origin === ExternalSessionSource.HistoricalAppServer
    )) {
      // Native activity and the external owner's receipt are independent.
      // An open receipt can survive a restart even when Gateway confirms inactivity.
      const preparingOrExecuting = isExternalSessionExecuting?.(sessionId) === true;
      return {
        ...raw,
        // A live client can still be preparing an input that Gateway has yet to observe.
        known: raw.known || preparingOrExecuting,
        running: raw.running || preparingOrExecuting,
        revision: nextRevision(sessionId),
        ...(timing ? { timing } : {}),
      };
    }

    if (stoppingSessions.has(sessionId) && !raw.running) {
      return {
        ...raw,
        known: false,
        running: true,
        revision: nextRevision(sessionId),
        ...(timing ? { timing } : {}),
      };
    }

    const unknownAdmission = unknownAdmissions.get(sessionId);
    if (unknownAdmission && timing?.id === unknownAdmission.id && timing.state === 'running') {
      // No-active-run is not a negative admission receipt. A request already
      // received by Gateway may still be inside asynchronous pre-admission.
      // Keep both its identity and any user cancellation intent until the
      // runtime supplies an actual terminal result for that exact request.
      try {
        if (requestGateway) {
          const result = await requestGateway<{
            runId?: string;
            status?: string;
            endedAt?: number;
            stopReason?: string;
            yielded?: boolean;
          }>('agent.wait', { runId: unknownAdmission.runId, timeoutMs: 0 });
          const matchesRun = !result.runId || result.runId === unknownAdmission.runId;
          if (matchesRun && result.status === 'ok' && result.yielded === true) {
            // Yield proves admission, but not completion of the user task. The
            // runtime transfers responsibility to descendants or a later root.
            // Bind this receipt and resume aggregate reconciliation instead of
            // waiting forever for the old run's cached yielded snapshot to change.
            const refreshed = await getCoworkEngineRouter().getSessionRuntimeStatus(sessionId, {
              includeSubagents: true,
              forceRefresh: true,
              fullScan: true,
            });
            const latest = store.getLatestSessionRun(sessionId);
            if (
              unknownAdmissions.get(sessionId) === unknownAdmission &&
              latest?.id === unknownAdmission.id &&
              latest.state === 'running' &&
              !stoppingSessions.has(sessionId) &&
              (!unknownAdmission.cancelled || (refreshed.known && !refreshed.running))
            ) {
              store.bindSessionRunRootRun(latest.id, unknownAdmission.runId);
              unknownAdmissions.delete(sessionId);
              if (unknownAdmission.cancelled) terminalOutcomes.set(sessionId, 'aborted');
              return reconcileRuntimeStatus(sessionId, refreshed);
            }
          }
          const terminal =
            !result.yielded &&
            (result.status === 'ok' ||
              result.status === 'error' ||
              (result.status === 'timeout' && typeof result.endedAt === 'number'));
          if (matchesRun && terminal) {
            const refreshed = await getCoworkEngineRouter().getSessionRuntimeStatus(sessionId, {
              includeSubagents: true,
              forceRefresh: true,
              fullScan: true,
            });
            const latest = store.getLatestSessionRun(sessionId);
            if (
              unknownAdmissions.get(sessionId) === unknownAdmission &&
              latest?.id === unknownAdmission.id &&
              latest.state === 'running' &&
              !stoppingSessions.has(sessionId) &&
              refreshed.known &&
              !refreshed.running
            ) {
              const state =
                unknownAdmission.cancelled ||
                result.stopReason === 'rpc' ||
                result.stopReason === 'aborted'
                  ? 'aborted'
                  : result.status === 'ok'
                    ? 'completed'
                    : 'failed';
              // A terminal result for this exact unknown native run also proves
              // admission. Preserve it before settlement so every sender can
              // recover a lost ACK without treating product idle as acceptance.
              store.bindSessionRunRootRun(latest.id, unknownAdmission.runId);
              timing = store.finishSessionRun(latest.id, state, result.endedAt ?? Date.now());
              unknownAdmissions.delete(sessionId);
              terminalOutcomes.delete(sessionId);
              idleConfirmations.delete(sessionId);
              if (timing) finalizedOutcomes.set(sessionId, { id: timing.id, state });
              return {
                ...refreshed,
                running: false,
                revision: nextRevision(sessionId),
                ...(timing ? { timing } : {}),
              };
            }
          }
        }
      } catch {
        // Retain unknown and cancellation intent while the authority is unavailable.
      }
      const latest = store.getLatestSessionRun(sessionId);
      return {
        ...raw,
        known: false,
        running: latest?.state === 'running',
        revision: nextRevision(sessionId),
        ...(latest ? { timing: latest } : {}),
      };
    }

    if (timing?.state === 'running' && timing.acceptedAt === undefined && !raw.running) {
      if (terminalOutcomes.get(sessionId) === 'aborted') {
        // An acknowledged user stop also terminates submissions cancelled before
        // Gateway admission; they will never acquire acceptedAt.
        timing = store.finishSessionRun(timing.id, 'aborted', Date.now());
        terminalOutcomes.delete(sessionId);
        idleConfirmations.delete(sessionId);
        if (timing) finalizedOutcomes.set(sessionId, { id: timing.id, state: 'aborted' });
      } else if (requestGateway) {
        const pendingTimingId = timing.id;
        const pendingRootRunId = timing.rootRunId;
        try {
          const result = await requestGateway<{
            runId?: string;
            status?: string;
            endedAt?: number;
            stopReason?: string;
            yielded?: boolean;
          }>('agent.wait', { runId: timing.rootRunId ?? timing.clientTurnId, timeoutMs: 0 });
          const latest = store.getLatestSessionRun(sessionId);
          if (latest?.id !== pendingTimingId || latest.state !== 'running') {
            return {
              ...raw,
              known: false,
              running: latest?.state === 'running',
              revision: nextRevision(sessionId),
              ...(latest ? { timing: latest } : {}),
            };
          }
          if (
            stoppingSessions.has(sessionId) ||
            terminalOutcomes.has(sessionId) ||
            latest.acceptedAt !== undefined ||
            latest.rootRunId !== pendingRootRunId
          ) {
            return {
              ...raw,
              known: false,
              running: true,
              revision: nextRevision(sessionId),
              timing: latest,
            };
          }
          timing = latest;
          const matchesRun =
            !result.runId || result.runId === (timing.rootRunId ?? timing.clientTurnId);
          if (matchesRun && result.status === 'ok' && result.yielded === true) {
            // Main-started turns can lose their ACK without going through the
            // renderer unknown IPC. Yield still proves their admission.
            const refreshed = await getCoworkEngineRouter().getSessionRuntimeStatus(sessionId, {
              includeSubagents: true,
              forceRefresh: true,
              fullScan: true,
            });
            const current = store.getLatestSessionRun(sessionId);
            if (
              current?.id === pendingTimingId &&
              current.state === 'running' &&
              current.acceptedAt === undefined &&
              current.rootRunId === pendingRootRunId &&
              !stoppingSessions.has(sessionId) &&
              !terminalOutcomes.has(sessionId) &&
              !unknownAdmissions.has(sessionId)
            ) {
              store.bindSessionRunRootRun(current.id, current.rootRunId ?? current.clientTurnId);
            }
            return reconcileRuntimeStatus(sessionId, refreshed);
          }
          const terminal =
            !result.yielded &&
            (result.status === 'ok' ||
              result.status === 'error' ||
              (result.status === 'timeout' && typeof result.endedAt === 'number'));
          if (matchesRun && terminal && raw.known) {
            // agent.wait is asynchronous: children or a stop may have started
            // since the original snapshot. Never settle against that stale idle.
            const refreshed = await getCoworkEngineRouter().getSessionRuntimeStatus(sessionId, {
              includeSubagents: true,
              forceRefresh: true,
              fullScan: true,
            });
            const current = store.getLatestSessionRun(sessionId);
            if (
              !refreshed.known ||
              refreshed.running ||
              stoppingSessions.has(sessionId) ||
              terminalOutcomes.has(sessionId) ||
              current?.id !== pendingTimingId ||
              current.state !== 'running' ||
              current.acceptedAt !== undefined ||
              current.rootRunId !== pendingRootRunId
            ) {
              return {
                ...refreshed,
                known: false,
                running: current?.state === 'running',
                revision: nextRevision(sessionId),
                ...(current ? { timing: current } : {}),
              };
            }
            raw = refreshed;
            const state =
              result.stopReason === 'aborted' || result.stopReason === 'rpc'
                ? 'aborted'
                : result.status === 'ok'
                  ? 'completed'
                  : 'failed';
            store.bindSessionRunRootRun(timing.id, timing.rootRunId ?? timing.clientTurnId);
            timing = store.finishSessionRun(timing.id, state, result.endedAt ?? Date.now());
            idleConfirmations.delete(sessionId);
            if (timing) finalizedOutcomes.set(sessionId, { id: timing.id, state });
          } else {
            return {
              ...raw,
              known: false,
              running: true,
              revision: nextRevision(sessionId),
              timing,
            };
          }
        } catch {
          return { ...raw, known: false, running: true, revision: nextRevision(sessionId), timing };
        }
      }
    }

    if (raw.running) {
      idleConfirmations.delete(sessionId);
      let rootRunId = raw.rootRunId;
      if (timing && rootRunId && rootRunId !== (timing.rootRunId ?? timing.clientTurnId)) {
        // Another active run can be a native follow-up or a preceding run
        // whose events are still arriving. A status read cannot transfer an
        // open receipt away from its own send or verified continuation.
        if (timing.endedAt === undefined ||
          store.hasOtherSessionRunWithRoot(sessionId, timing.id, rootRunId)) {
          rootRunId = undefined;
        }
      }
      if (!timing || timing.endedAt !== undefined) {
        const sameRootRun =
          Boolean(timing && rootRunId) &&
          (timing.rootRunId === rootRunId || timing.clientTurnId === rootRunId);
        const onlySubagents = raw.subagentRunning && !raw.mainRunning;
        if (timing && (sameRootRun || (!onlySubagents && !raw.rootRunId && isRestartCheckpoint(timing)))) {
          const finalized = finalizedOutcomes.get(sessionId);
          if (finalized?.id === timing.id && finalized.state !== 'completed') {
            terminalOutcomes.set(sessionId, finalized.state);
          }
          timing = store.reopenSessionRun(timing.id);
        } else if (rootRunId) {
          const startedAt = Date.now();
          timing = store.beginSessionRun({
            sessionId,
            clientTurnId: `runtime-recovery-${randomUUID()}`,
            startedAt,
          });
          timing = store.bindSessionRunRootRun(timing.id, rootRunId);
        }
      }
      if (timing?.state === 'running' && timing.acceptedAt === undefined &&
        rootRunId === (timing.rootRunId ?? timing.clientTurnId)) {
        timing = store.bindSessionRunRootRun(timing.id, rootRunId);
      }
      const { rootRunId: _observedRoot, ...activity } = raw;
      return {
        ...activity,
        ...(rootRunId ? { rootRunId } : {}),
        running: true,
        revision: nextRevision(sessionId),
        ...(timing ? { timing } : {}),
      };
    }

    if (!raw.known) {
      // Unknown is absence of evidence, not evidence that the previous known-idle
      // observation became invalid. A later active snapshot or a new run clears
      // the confirmation; preserving it lets paginated discovery converge.
      return {
        ...raw,
        running: timing?.state === 'running',
        revision: nextRevision(sessionId),
        ...(timing ? { timing } : {}),
      };
    }

    if (timing?.state === 'running' && timing.acceptedAt === undefined) {
      idleConfirmations.delete(sessionId);
      return { ...raw, running: true, revision: nextRevision(sessionId), timing };
    }

    if (timing?.state === 'running') {
      const now = Date.now();
      const previous = idleConfirmations.get(sessionId);
      const confirmation =
        previous && now - previous.observedAt >= 750
          ? { count: previous.count + 1, observedAt: now }
          : (previous ?? { count: 1, observedAt: now });
      idleConfirmations.set(sessionId, confirmation);
      if (confirmation.count < 2) {
        return { ...raw, running: true, revision: nextRevision(sessionId), timing };
      }
      idleConfirmations.delete(sessionId);
      const sessionState = store.getSession(sessionId)?.status;
      const state =
        terminalOutcomes.get(sessionId) ?? (sessionState === 'error' ? 'failed' : 'completed');
      terminalOutcomes.delete(sessionId);
      timing = store.finishSessionRun(timing.id, state, now);
      if (timing) finalizedOutcomes.set(sessionId, { id: timing.id, state });
    }

    return {
      ...raw,
      running: false,
      revision: nextRevision(sessionId),
      ...(timing ? { timing } : {}),
    };
  };

  ipcMain.handle('cowork:session:stop', (_event, sessionId: string) => {
    const unknown = unknownAdmissions.get(sessionId);
    if (unknown) unknown.cancelled = true;
    const existing = stoppingSessions.get(sessionId);
    if (existing) return existing;
    const pending = Promise.resolve().then(async () => {
      try {
        cancelSessionPluginsWithoutWaiting(getSessionPlugins, sessionId);
        await getCoworkEngineRouter().stopSession(sessionId, { diagnosticUserInitiated: true });
        if (unknownAdmissions.has(sessionId)) {
          return {
            success: false,
            error: 'The Gateway has not confirmed the cancelled message outcome yet.',
          };
        }
        terminalOutcomes.set(sessionId, 'aborted');
        return { success: true };
      } catch (error) {
        terminalOutcomes.delete(sessionId);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to stop session',
        };
      } finally {
        stoppingSessions.delete(sessionId);
      }
    });
    stoppingSessions.set(sessionId, pending);
    return pending;
  });

  ipcMain.handle('cowork:session:run:begin', async (_event, input: BeginSessionRunInput) => {
    if (
      !input ||
      typeof input.sessionId !== 'string' ||
      typeof input.clientTurnId !== 'string' ||
      (input.expectedWorkspaceRoot !== undefined && typeof input.expectedWorkspaceRoot !== 'string') ||
      (input.pluginPrompt !== undefined && typeof input.pluginPrompt !== 'string')
    )
      return { success: false, error: 'Invalid session run input.' };
    const isWorkspaceSender = isAllowedWorkspaceSender?.(_event) === true;
    if (isWorkspaceSender)
      getCoworkEngineRouter().cancelAutomaticErrorRetry?.(input.sessionId);
    const startupUnavailable = getStartupEngineNotReadyResponse?.();
    if (startupUnavailable) return startupUnavailable;
    if (getSessionPlugins?.().isDeleting(input.sessionId))
      return { success: false, error: 'collaborationDeletePending' };
    try {
      if (stoppingSessions.has(input.sessionId) || unknownAdmissions.has(input.sessionId)) {
        return {
          success: false,
          errorCode: SessionRunBeginErrorCode.RuntimeActive,
          error: 'The session is still stopping.',
        };
      }
      const store = getCoworkStore();
      const session = store.getSession(input.sessionId);
      if (session?.branchCreationPending)
        return {
          success: false,
          errorCode: SessionRunBeginErrorCode.RuntimeUnknown,
          error: t('coworkBranchCreationPending'),
        };
      const owner = session?.agentId;
      if (owner && !store.getAgent(owner)?.enabled)
        return { success: false, error: 'agentUnavailable' };
      const isOrdinaryWorkspaceInput = isWorkspaceSender && session && !session.external?.readOnly && !input.pluginPrompt;
      const restartCheckpoint = store.getLatestSessionRun(input.sessionId);
      if (isRestartCheckpoint(restartCheckpoint)) {
        const checkpointIdentity = JSON.stringify(restartCheckpoint);
        const raw = await getCoworkEngineRouter().getSessionRuntimeStatus(input.sessionId, {
          includeSubagents: true,
          forceRefresh: true,
          targeted: true,
        });
        const latest = store.getLatestSessionRun(input.sessionId);
        if (!isRestartCheckpoint(latest) || JSON.stringify(latest) !== checkpointIdentity)
          return { success: false, errorCode: SessionRunBeginErrorCode.RuntimeUnknown };
        if (getSessionPlugins?.().isDeleting(input.sessionId))
          return { success: false, error: 'collaborationDeletePending' };
        if (!raw.known) {
          return {
            success: false,
            errorCode: SessionRunBeginErrorCode.RuntimeUnknown,
          };
        }
        const snapshot = await reconcileRuntimeStatus(input.sessionId, raw);
        // An idle parent can accept a new ordinary turn while its children run.
        const onlySubagents = snapshot.known && !snapshot.mainRunning && snapshot.subagentRunning;
        if (snapshot.running && !(isOrdinaryWorkspaceInput && onlySubagents)) {
          return { success: false, errorCode: SessionRunBeginErrorCode.RuntimeActive, snapshot };
        }
      }
      // Receipt reconciliation gates explicit plugin launches.
      if (getSessionPlugins && input.pluginPrompt) {
        if (stoppingSessions.has(input.sessionId)) {
          return { success: false, errorCode: SessionRunBeginErrorCode.RuntimeActive };
        }
        const launch = getSessionPlugins();
        if (launch.isDeleting(input.sessionId))
          return { success: false, error: 'collaborationDeletePending' };
        const released = await launch.releaseIfSettled(input.sessionId).catch(() => false);
        if (!released) throw new Error('appPluginLaunchUnconfirmed');
        await launch.register({
          sessionId: input.sessionId,
          clientTurnId: input.clientTurnId,
          prompt: input.pluginPrompt,
          assertCurrent: () => {
            if (
              stoppingSessions.has(input.sessionId) ||
              getSessionPlugins?.().isDeleting(input.sessionId)
            )
              throw new Error('collaborationDeletePending');
          },
        });
      }
      if (unknownAdmissions.has(input.sessionId)) {
        if (input.pluginPrompt)
          await getSessionPlugins?.().cancel(input.sessionId, input.clientTurnId)
            .catch((): void => undefined);
        return { success: false, errorCode: SessionRunBeginErrorCode.RuntimeUnknown };
      }
      const stopping = stoppingSessions.has(input.sessionId);
      if (stopping && !input.pluginPrompt)
        return { success: false, errorCode: SessionRunBeginErrorCode.RuntimeActive };
      if (stopping || isProductSessionDeleting(input.sessionId) || getSessionPlugins?.().isDeleting(input.sessionId))
        throw new Error('collaborationDeletePending');
      const startupBeforeAdmission = getStartupEngineNotReadyResponse?.();
      if (startupBeforeAdmission) {
        if (input.pluginPrompt)
          await getSessionPlugins?.().cancel(input.sessionId, input.clientTurnId)
            .catch((): void => undefined);
        return startupBeforeAdmission;
      }
      if (input.expectedWorkspaceRoot !== undefined &&
        store.getSession(input.sessionId)?.cwd !== input.expectedWorkspaceRoot) {
        if (input.pluginPrompt)
          await getSessionPlugins?.().cancel(input.sessionId, input.clientTurnId)
            .catch((): void => undefined);
        return { success: false, error: t('sessionWorkspaceChanged') };
      }
      let timing: SessionRunTiming;
      try {
        timing = store.beginSessionRun(input);
      } catch (error) {
        // Only an admitted predecessor can hand an ordinary user input over to native followup.
        if (error instanceof ActiveSessionRunError && error.accepted && isOrdinaryWorkspaceInput) {
          return { success: false, errorCode: SessionRunBeginErrorCode.FollowupAvailable };
        }
        throw error;
      }
      idleConfirmations.delete(input.sessionId);
      terminalOutcomes.delete(input.sessionId);
      finalizedOutcomes.delete(input.sessionId);
      getCoworkEngineRouter().cancelAutomaticErrorRetry?.(input.sessionId);
      if (isWorkspaceSender && !input.pluginPrompt &&
        !getSessionPlugins?.().isManaged(input.sessionId)) {
        await getCoworkEngineRouter().armAutomaticErrorRetry?.(input.sessionId, input.clientTurnId);
        timing = store.getSessionRun(timing.id) ?? timing;
      }
      return {
        success: true,
        timing,
        snapshot: {
          revision: nextRevision(input.sessionId),
          known: true,
          mainRunning: true,
          subagentRunning: false,
          running: true,
          timing,
        } satisfies SessionRuntimeSnapshot,
      };
    } catch (error) {
      if (input.pluginPrompt)
        await getSessionPlugins?.()
          .cancel(input.sessionId, input.clientTurnId)
          .catch((): void => undefined);
      return {
        success: false,
        error: error instanceof Error ? t(error.message) : 'Failed to begin session run',
      };
    }
  });

  ipcMain.handle(
    SessionRunIpc.PluginSubmissionStarted,
    async (_event, input: { sessionId: string; clientTurnId: string }) => {
      try {
        if (
          !input ||
          typeof input.sessionId !== 'string' ||
          typeof input.clientTurnId !== 'string' ||
          stoppingSessions.has(input.sessionId) ||
          getSessionPlugins?.().isDeleting(input.sessionId) ||
          getCoworkStore().getLatestSessionRun(input.sessionId)?.clientTurnId !==
            input.clientTurnId ||
          !getSessionPlugins
        )
          throw new Error('appPluginLaunchUnconfirmed');
        await getSessionPlugins().markSubmissionStarted(input.sessionId, input.clientTurnId);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: t(error instanceof Error ? error.message : 'appPluginLaunchUnconfirmed'),
        };
      }
    },
  );

  ipcMain.handle(
    SessionRunIpc.PluginSubmissionAbortedBeforeSend,
    async (_event, input: { sessionId: string; clientTurnId: string }) => {
      try {
        if (
          !input ||
          typeof input.sessionId !== 'string' ||
          typeof input.clientTurnId !== 'string' ||
          Object.keys(input).some(key => !['sessionId', 'clientTurnId'].includes(key)) ||
          !getSessionPlugins
        )
          throw new Error('appPluginLaunchUnconfirmed');
        const success = await getSessionPlugins().abortBeforeSend(
          input.sessionId,
          input.clientTurnId,
        );
        return { success, ...(!success ? { error: t('appPluginLaunchUnconfirmed') } : {}) };
      } catch (error) {
        return {
          success: false,
          error: t(error instanceof Error ? error.message : 'appPluginLaunchUnconfirmed'),
        };
      }
    },
  );

  ipcMain.handle(SessionRunIpc.Unknown, (_event, input: SessionRunUnknownInput) => {
    try {
      if (
        !input ||
        typeof input.sessionId !== 'string' ||
        typeof input.id !== 'string' ||
        (input.cancelled !== undefined && typeof input.cancelled !== 'boolean') ||
        (input.requireRunning !== undefined && input.requireRunning !== true)
      ) {
        return { success: false, error: 'Invalid unknown session run input.' };
      }
      const store = getCoworkStore();
      let timing = store.getLatestSessionRun(input.sessionId);
      if (!timing || timing.id !== input.id || (input.requireRunning && timing.state !== 'running')) {
        return { success: false, error: 'The session run is no longer current.' };
      }
      const cancelled =
        input.cancelled === true ||
        stoppingSessions.has(input.sessionId) ||
        terminalOutcomes.get(input.sessionId) === 'aborted' ||
        timing.state === 'aborted' ||
        unknownAdmissions.get(input.sessionId)?.cancelled === true;
      if (timing.state !== 'running') {
        // The transport error may reach the renderer after an optimistic Stop
        // snapshot. Restore the receipt before allowing another submission.
        timing = store.reopenSessionRun(timing.id);
        if (!timing) return { success: false, error: 'Failed to restore the unknown session run.' };
      }
      const runId = timing.rootRunId ?? timing.clientTurnId;
      unknownAdmissions.set(input.sessionId, { id: timing.id, runId, cancelled });
      idleConfirmations.delete(input.sessionId);
      finalizedOutcomes.delete(input.sessionId);
      getCoworkEngineRouter().registerUnknownSessionRun(input.sessionId, runId, { cancelled });
      return {
        success: true,
        snapshot: {
          revision: nextRevision(input.sessionId),
          known: false,
          running: true,
          mainRunning: false,
          subagentRunning: false,
          timing,
        } satisfies SessionRuntimeSnapshot,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to record unknown session run.',
      };
    }
  });

  ipcMain.handle(
    SessionRunIpc.AuthorizeUnknownFollowup,
    (event, input: UnknownSessionFollowupInput): UnknownSessionFollowupResult => {
      if (
        isAllowedWorkspaceSender?.(event) !== true || !input ||
        ![input.sessionId, input.id, input.runId, input.sessionKey, input.workspaceRoot]
          .every(value => typeof value === 'string' && value.trim().length > 0)
      ) return { success: false };

      const startup = getStartupEngineNotReadyResponse?.();
      if (startup) return { success: false, error: startup.error };

      const { sessionId } = input;
      const unknown = unknownAdmissions.get(sessionId);
      if (
        (unknown && (unknown.id !== input.id || unknown.runId !== input.runId || unknown.cancelled)) ||
        stoppingSessions.has(sessionId) || terminalOutcomes.get(sessionId) === 'aborted' ||
        isProductSessionDeleting(sessionId)
      ) return { success: false };

      const plugins = getSessionPlugins?.();
      const store = getCoworkStore();
      const session = store.getSession(sessionId);
      if (
        !session || session.branchCreationPending || session.external?.readOnly ||
        (session.agentId && !store.getAgent(session.agentId)?.enabled) ||
        plugins?.isDeleting(sessionId) || plugins?.isManaged(sessionId)
      ) return { success: false };

      const nativeKey = session.nativeSessionKey || session.external?.sessionKey ||
        buildManagedSessionKey(sessionId, session.agentId);
      if (nativeKey !== input.sessionKey) return { success: false };
      if (session.cwd !== input.workspaceRoot) {
        return { success: false, error: t('sessionWorkspaceChanged') };
      }

      const timing = store.getLatestSessionRun(sessionId);
      if (timing?.id !== input.id || timing.state !== 'running') {
        return { success: false };
      }
      const originalRunMatches = (timing.rootRunId ?? timing.clientTurnId) === input.runId;
      if (unknown ? !originalRunMatches : (
        timing.acceptedAt === undefined || (!originalRunMatches && timing.clientTurnId !== input.runId)
      )) return { success: false };

      // Yield can confirm admission while the same receipt still tracks native continuation.
      return { success: true, permissionMode: session.permissionMode };
    },
  );

  ipcMain.handle('cowork:session:run:bind', (_event, input: { id: string; rootRunId: string }) => {
    try {
      return {
        success: true,
        timing: getCoworkStore().bindSessionRunRootRun(input.id, input.rootRunId),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to bind session run',
      };
    }
  });

  ipcMain.handle('cowork:session:run:list', (_event, sessionId: string) => {
    try {
      return { success: true, timings: getCoworkStore().getSessionRuns(sessionId) };
    } catch (error) {
      return {
        success: false,
        timings: [],
        error: error instanceof Error ? error.message : 'Failed to list session runs',
      };
    }
  });

  ipcMain.handle(
    'cowork:session:run:fail',
    async (_event, input: { sessionId: string; id: string; endedAt: number }) => {
      try {
        const raw = await getCoworkEngineRouter().getSessionRuntimeStatus(input.sessionId, {
          includeSubagents: true,
          forceRefresh: true,
          fullScan: true,
        });
        if (!raw.known || raw.running || unknownAdmissions.has(input.sessionId)) {
          return {
            success: true,
            snapshot: await reconcileRuntimeStatus(input.sessionId, raw),
          };
        }
        idleConfirmations.delete(input.sessionId);
        terminalOutcomes.delete(input.sessionId);
        const timing = getCoworkStore().finishSessionRun(input.id, 'failed', input.endedAt);
        if (timing)
          await getSessionPlugins?.()
            .cancel(input.sessionId, timing.clientTurnId)
            .catch((): undefined => undefined);
        if (timing) finalizedOutcomes.set(input.sessionId, { id: timing.id, state: 'failed' });
        return {
          success: true,
          snapshot: {
            revision: nextRevision(input.sessionId),
            known: true,
            mainRunning: false,
            subagentRunning: false,
            running: false,
            ...(timing ? { timing } : {}),
          } satisfies SessionRuntimeSnapshot,
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to fail session run',
        };
      }
    },
  );

  const completeSessionDeletion = (
    store: CoworkStore,
    sessionId: string,
    persistedSession: CoworkSession | null,
    nativeAlreadyDeleted = false,
  ): void => {
    const planWorkspaceRoots = store
      .listPlanHandoffs(sessionId)
      .map(handoff => handoff.artifact.workspaceRoot)
      .filter((root): root is string => typeof root === 'string');
    if (persistedSession?.cwd) planWorkspaceRoots.push(persistedSession.cwd);
    store.deleteSession(sessionId);
    idleConfirmations.delete(sessionId);
    terminalOutcomes.delete(sessionId);
    finalizedOutcomes.delete(sessionId);
    revisions.delete(sessionId);
    unknownAdmissions.delete(sessionId);
    getSessionPlugins?.().confirmDeleted([sessionId]);
    try {
      getCoworkEngineRouter().onSessionDeleted(
        sessionId,
        persistedSession?.agentId || 'main',
        persistedSession?.nativeSessionKey ? [persistedSession.nativeSessionKey] : [],
        planWorkspaceRoots,
        ...(nativeAlreadyDeleted ? [true] as const : []),
      );
    } catch {
      // The persisted deletion succeeded; cache cleanup is best effort.
    }
  };

  const reconcileDeletedChildren = async (
    store: CoworkStore,
    parentId: string,
    deletion: Set<string>,
  ): Promise<void> => {
    for (const { id, sessionKey } of store.listNativeChildBindings(parentId)) {
      const blocked = 'Delete independent child sessions before deleting their parent.';
      if (!requestGateway || !sessionKey || deletion.has(id)) throw new Error(blocked);
      deletion.add(id);
      await reconcileDeletedChildren(store, id, deletion);
      const described = await requestGateway<{ session?: unknown }>('sessions.describe', {
        key: sessionKey,
      });
      if (described.session !== null) throw new Error(blocked);
      const child = store.getSession(id);
      if (!child) continue;
      if (child.nativeSessionKey !== sessionKey || child.nativeParentSessionId !== parentId)
        throw new Error(blocked);
      completeSessionDeletion(store, id, child, true);
    }
  };

  ipcMain.handle('cowork:session:delete', async (event, sessionId: string, expected?: CoworkSubagentConversationIdentity) => {
    let release: (() => void) | undefined;
    const deletion = new Set([sessionId]);
    deletingSessionSets.add(deletion);
    try {
      release = getSessionPlugins?.().acquireDeletion([sessionId]);
      const store = getCoworkStore();
      if (expected !== undefined) {
        const child = store.getSession(sessionId);
        if (!isAllowedWorkspaceSender?.(event) || !child?.nativeParentSessionId || child.historyBinding ||
          !expected || typeof expected.sessionKey !== 'string' || child.nativeSessionKey !== expected.sessionKey ||
          typeof expected.sessionId !== 'string' || !expected.sessionId.trim() ||
          (expected.lifecycleRevision !== undefined && typeof expected.lifecycleRevision !== 'string')) {
          throw new Error('Invalid child conversation for deletion.');
        }
      }
      await reconcileDeletedChildren(store, sessionId, deletion);
      if (!expected) {
        if (await getSessionPlugins?.().deleteManaged(sessionId)) return { success: true };
        await getCoworkEngineRouter().stopSession(sessionId, { bestEffort: true });
      }
      const persistedSession = store.getSession(sessionId);
      if (expected && persistedSession?.nativeSessionKey !== expected.sessionKey) {
        throw new Error('The conversation changed before deletion.');
      }
      if (persistedSession?.nativeSessionKey) {
        await deleteBoundNativeSession(persistedSession, requestGateway, () => {
          const workspaceInUse = store.listSessions().some(summary => {
            if (summary.id === sessionId) return false;
            const other = store.getSession(summary.id);
            return other && isWorkspacePathWithin(other.cwd, persistedSession.cwd);
          });
          if (workspaceInUse) throw new Error(t('worktreeSharedWorkspaceDeleteBlocked'));
        }, expected);
      }
      completeSessionDeletion(store, sessionId, persistedSession, !!persistedSession?.nativeParentSessionId);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete session',
      };
    } finally {
      deletingSessionSets.delete(deletion);
      release?.();
    }
  });

  ipcMain.handle(CoworkSessionCopyIpc.Copy, async (_event, input: CopyCoworkSessionInput) => {
    const sourceSessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    const title = typeof input?.title === 'string' ? input.title.trim() : '';
    if (!sourceSessionId || !title) {
      return { success: false, error: 'A source session and title are required.' };
    }

    return copyCoworkSession(sessionBranchDependencies, { sessionId: sourceSessionId, title });
  });

  ipcMain.handle(CoworkSessionForkIpc.Fork, async (_event, input: ForkCoworkSessionInput) => {
    const sourceSessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    const title = typeof input?.title === 'string' ? input.title.trim() : '';
    const entryId = typeof input?.entryId === 'string' ? input.entryId.trim() : '';
    if (!sourceSessionId || !title || !entryId) {
      return {
        success: false,
        error: 'A source session, title, and entry are required.',
      };
    }

    return forkCoworkSession(sessionBranchDependencies, { sessionId: sourceSessionId, title, entryId });
  });

  ipcMain.handle('cowork:session:deleteBatch', async (_event, sessionIds: string[]) => {
    const deletedSessionIds: string[] = [];
    const errors: string[] = [];
    let release: (() => void) | undefined;
    let deletion: Set<string> | undefined;
    try {
      deletion = new Set(sessionIds);
      deletingSessionSets.add(deletion);
      release = getSessionPlugins?.().acquireDeletion(sessionIds);
      if (
        sessionIds.some(id => {
          const session = getCoworkStore().getSession?.(id);
          return session?.nativeSessionKey && !session.historyBinding;
        })
      ) {
        return {
          success: false,
          deletedSessionIds,
          error: t('nativeBoundSessionDeleteIndividually'),
        };
      }
      const store = getCoworkStore();
      for (const id of new Set(sessionIds)) await reconcileDeletedChildren(store, id, deletion);
      const standalone: string[] = [];
      const processed = new Set<string>();
      await getSessionPlugins?.().prepareDelete(sessionIds);
      for (const id of sessionIds) {
        if (processed.has(id)) continue;
        try {
          const cohort = getSessionPlugins?.().expandResources([id]) ?? [id];
          if (await getSessionPlugins?.().deleteManaged(id)) {
            cohort.forEach(member => processed.add(member));
            deletedSessionIds.push(...cohort);
          } else standalone.push(id);
        } catch (error) {
          errors.push(error instanceof Error ? error.message : 'appPluginUnavailable');
        }
      }
      sessionIds = standalone;
      if (!sessionIds.length)
        return {
          success: errors.length === 0,
          deletedSessionIds,
          ...(errors.length ? { error: errors[0] } : {}),
        };
      const router = getCoworkEngineRouter();
      const agentIds = new Map(
        sessionIds.map(sessionId => [sessionId, store.getSession(sessionId)?.agentId || 'main']),
      );
      const nativeKeys = new Map(
        sessionIds.map(id => [id, store.getSession(id)?.nativeSessionKey]),
      );
      const planWorkspaceRoots = new Map(
        sessionIds.map(sessionId => [
          sessionId,
          [
            ...store
              .listPlanHandoffs(sessionId)
              .map(handoff => handoff.artifact.workspaceRoot)
              .filter((root): root is string => typeof root === 'string'),
            ...(store.getSession(sessionId)?.cwd ? [store.getSession(sessionId)!.cwd] : []),
          ],
        ]),
      );
      await Promise.all(
        sessionIds.map(sessionId => router.stopSession(sessionId, { bestEffort: true })),
      );
      const confirmed: string[] = [];
      for (const id of sessionIds) {
        try {
          const session = store.getSession(id);
          if (session?.nativeSessionKey) await deleteBoundNativeSession(session, requestGateway);
          confirmed.push(id);
        } catch (error) {
          errors.push(error instanceof Error ? error.message : 'Failed to delete native history.');
        }
      }
      sessionIds = confirmed;
      if (sessionIds.length) store.deleteSessions(sessionIds);
      getSessionPlugins?.().confirmDeleted(sessionIds);
      deletedSessionIds.push(...sessionIds);
      sessionIds.forEach(sessionId => {
        unknownAdmissions.delete(sessionId);
        try {
          router.onSessionDeleted(
            sessionId,
            agentIds.get(sessionId) || 'main',
            nativeKeys.get(sessionId) ? [nativeKeys.get(sessionId)!] : [],
            planWorkspaceRoots.get(sessionId),
          );
        } catch {
          // The persisted deletion succeeded; cache cleanup is best effort.
        }
      });
      return {
        success: errors.length === 0,
        deletedSessionIds,
        ...(errors.length ? { error: errors[0] } : {}),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to batch delete sessions',
        deletedSessionIds,
      };
    } finally {
      if (deletion) deletingSessionSets.delete(deletion);
      release?.();
    }
  });

  ipcMain.handle(
    'cowork:session:pin',
    async (_event, options: { sessionId: string; pinned: boolean }) => {
      try {
        getCoworkStore().setSessionPinned(options.sessionId, options.pinned);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update session pin',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:session:setPermissionMode',
    async (
      _event,
      options: { sessionId: string; permissionMode: unknown; deferIfActive?: unknown },
    ) => {
      try {
        if (!options?.sessionId || !isPermissionMode(options.permissionMode)) {
          return { success: false, error: 'Invalid session permission mode.' };
        }
        const result = await setSessionPermissionMode(options.sessionId, options.permissionMode, {
          deferIfActive: options.deferIfActive === true,
        });
        if ('error' in result) {
          return {
            success: false,
            error: result.error,
          };
        }
        return { success: true, ...(result.deferred ? { deferred: true } : {}) };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update session permission.',
        };
      }
    },
  );

  ipcMain.handle('cowork:session:get', async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 512) {
      return { success: false, error: 'Session ID must be a non-empty bounded string.' };
    }
    try {
      const store = getCoworkStore();
      let session = store.getSession(sessionId);
      if (session?.historyBinding && store.applyHistorySessionDefaults?.(sessionId))
        session = store.getSession(sessionId);
      if (session?.historyBinding) {
        const { cwd } = session;
        const workspaceUnavailable = !(await isHistoryWorkspaceAvailable(cwd));
        session = store.getSession(sessionId);
        if (session?.historyBinding && session.cwd === cwd) {
          session = { ...session, historyBinding: { ...session.historyBinding, workspaceUnavailable } };
        }
      }
      if (!session) return { success: false, error: 'Session not found.' };
      return { success: true, session };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get session',
      };
    }
  });

  ipcMain.handle('cowork:session:list', async (_event, agentId?: string) => {
    try {
      await discoverNativeChildSessions();
      return { success: true, sessions: getCoworkStore().listSessions(agentId, {
        excludeNativeChildren: true,
        excludePendingFirstSend: true,
      }) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list sessions',
      };
    }
  });

  ipcMain.handle(SessionDirectoryIpc.List, async (_event, rawAgentId: unknown) => {
    try {
      if (
        rawAgentId !== undefined &&
        (typeof rawAgentId !== 'string' || !rawAgentId.trim() || rawAgentId.length > 512)
      )
        throw new Error('Agent ID must be a non-empty bounded string.');
      const entries = getCoworkStore().listSessionDirectory(rawAgentId as string | undefined, {
        excludeNativeChildren: true,
        excludePendingFirstSend: true,
      });
      void discoverNativeChildSessions();
      return { success: true, entries };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read session directory.',
      };
    }
  });

  ipcMain.handle(SessionDirectoryIpc.ReadSummaries, async (_event, rawIds: unknown) => {
    try {
      if (
        !Array.isArray(rawIds) ||
        rawIds.length > SESSION_SUMMARY_BATCH_LIMIT ||
        rawIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 512)
      )
        throw new Error(
          `Session IDs must be a string array with at most ${SESSION_SUMMARY_BATCH_LIMIT} entries.`,
        );
      const sessions = getCoworkStore().readSessionSummaries([...new Set(rawIds as string[])], {
        excludeNativeChildren: true,
        excludePendingFirstSend: true,
      });
      return { success: true, sessions };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read session summaries.',
      };
    }
  });

  ipcMain.handle(SessionDirectoryIpc.SearchSummaries, async () => {
    try {
      return { success: true, sessions: getCoworkStore().listSessionSearchSummaries() };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read search sessions.',
      };
    }
  });

  ipcMain.handle(
    CoworkSessionSearchIpc.SearchMessages,
    async (_event, rawQuery: unknown, rawOptions: unknown) => {
      try {
        if (typeof rawQuery !== 'string') {
          return { success: false, error: 'Search query must be a string.' };
        }
        if (!requestGateway) {
          return { success: false, error: 'OpenClaw Gateway search is unavailable.' };
        }
        const result = await searchCoworkSessionMessages({
          query: rawQuery,
          store: getCoworkStore(),
          requestGateway,
          options: parseCoworkSessionSearchOptions(rawOptions),
        });
        return { success: true, ...result };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to search session messages',
        };
      }
    },
  );

  ipcMain.handle('cowork:session:remoteManaged', async (_event, sessionId: string) => {
    try {
      const session = getCoworkStore().getSession(sessionId);
      return { success: true, remoteManaged: !!session?.external };
    } catch (error) {
      return {
        success: false,
        remoteManaged: false,
        error: error instanceof Error ? error.message : 'Failed to check remote managed status',
      };
    }
  });

  ipcMain.handle(
    'cowork:session:runtimeStatus',
    async (
      _event,
      sessionId: string,
      options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
    ) => {
      try {
        return {
          success: true,
          ...(await reconcileRuntimeStatus(
            sessionId,
            await getCoworkEngineRouter().getSessionRuntimeStatus(sessionId, {
              includeSubagents: options?.includeSubagents === true,
              forceRefresh: options?.forceRefresh === true,
              ...(getCoworkStore().getSession?.(sessionId)?.external
                ? { fullScan: options?.fullScan === true }
                : { targeted: true, reconcileDisconnected: true }),
            }),
          )),
        };
      } catch (error) {
        return {
          success: false,
          known: false,
          mainRunning: false,
          subagentRunning: false,
          running: false,
          error: error instanceof Error ? error.message : 'Failed to get session runtime status',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:sessions:runtimeStatus',
    async (
      _event,
      sessionIds: string[],
      options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
    ) => {
      try {
        return {
          success: true,
          statuses: Object.fromEntries(
            await Promise.all(
              Object.entries(
                await getCoworkEngineRouter().getSessionRuntimeStatuses(sessionIds, options),
              ).map(async ([sessionId, status]) => [
                sessionId,
                await reconcileRuntimeStatus(sessionId, status),
              ]),
            ),
          ),
        };
      } catch (error) {
        return {
          success: false,
          statuses: {},
          error: error instanceof Error ? error.message : 'Failed to get session runtime statuses',
        };
      }
    },
  );
  return { setSessionWorkspace, discoverNativeChildSessions, disposeMcpAppResourcePreviews };
};
