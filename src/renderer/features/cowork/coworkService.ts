import type { NativeSessionDispatchRequest } from '@shared/cowork/nativeSessionDispatch';
import { SessionCopyErrorCode } from '@shared/cowork/sessionCopy';
import type { SessionDetailStats } from '@shared/cowork/sessionDetails';
import { SESSION_SUMMARY_BATCH_LIMIT } from '@shared/cowork/sessionDirectory';
import {
  type BeginSessionRunInput,
  SessionRunBeginErrorCode,
  type SessionRuntimeSnapshot,
  type SessionRunTiming,
  type SessionRunUnknownInput,
} from '@shared/cowork/sessionRun';
import { SessionWorkspaceFailure, type SetSessionWorkspaceInput, type SetSessionWorkspaceResult } from '@shared/cowork/sessionWorkspace';
import type { CoworkSubagentConversationIdentity } from '@shared/cowork/subagentDetails';
import { isGatewayToolFailureNotice } from '@shared/cowork/toolFailureNotice';
import type { WorktreeInitialCommitOffer } from '@shared/cowork/worktreeInitialCommit';
import { isInternalManagedSubagentHandoffError } from '@shared/openclaw/internalRunError';
import type { OpenClawModelsListResult } from '@shared/openclaw/models';
import type { PermissionMode } from '@shared/security/approvals';
import { flushSync } from 'react-dom';

import { agentService } from '@/features/agents/agentService';
import {
  addGroup,
  addSession,
  clearCurrentSession,
  clearPendingInteractions,
  deleteGroup as deleteGroupAction,
  deleteSession as deleteSessionAction,
  deleteSessions as deleteSessionsAction,
  dequeuePendingInteraction,
  enqueuePendingInteraction,
  moveSessionToGroup,
  observeSessionExecutionStart,
  receiveSessionModelSelection,
  setConfig,
  setCurrentSession,
  setGroups,
  setPlanMode as setPlanModeState,
  setRemoteManaged,
  setSessionDirectory,
  setSessionListStatus,
  setSessionMainRuntimeActivity,
  setSessionRuntimeActivity,
  setSessionRuntimeSnapshot,
  setSessionRunTimings,
  setSessionWorktreeBinding,
  setStreaming,
  touchSessionActivity,
  updateCurrentSessionPermissionMode,
  updateCurrentSessionWorkspace,
  updateGroup,
  updateSessionPinned,
  updateSessionStatus,
  updateSessionTitle,
  upsertSessionRunTiming,
  upsertSessionSummaries,
} from '@/features/cowork/coworkSlice';
import type {
  CoworkApiConfig,
  CoworkConfigUpdate,
  CoworkInteractionResult,
  CoworkSession,
  CoworkStartOptions,
  CreateGroupInput,
  OpenClawEngineStatus,
  SessionGroup,
  UpdateGroupInput,
} from '@/features/cowork/coworkTypes';
import { parseEditorDraftPayload } from '@/libs/openclaw-chat/model/input/editor-draft';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';

import { listenInitialSessionDispatch } from './nativeSessionDispatch';

type StartSessionHooks = {
  beforeSessionSelected?: (session: CoworkSession, appWorkspaceAdopted?: true) => void;
  onInitialDispatchPendingChange?: (sessionId: string, pending: boolean) => void;
  isCurrent?: () => boolean;
  dispatchInitialTurn?: (
    request: NativeSessionDispatchRequest,
    isCancelled: () => boolean,
  ) => Promise<unknown>;
};

type InitialNativeStart = {
  cancelled: boolean;
  sessionId?: string;
  deleted: boolean;
  deletion?: Promise<boolean>;
};

const DEBUG_COWORK_SERVICE =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_DEBUG_COWORK_SERVICE === 'true';

function debugLog(...args: unknown[]): void {
  if (DEBUG_COWORK_SERVICE) {
    console.debug(...args);
  }
}

type SessionRuntimeStatus = SessionRuntimeSnapshot;

const TERMINAL_IDLE_CONFIRM_DELAY_MS = 750;
const TERMINAL_IDLE_CONFIRM_MAX_ATTEMPTS = 5;
const SESSION_LIST_REFRESH_DELAY_MS = 100;

export class CoworkService {
  private streamListenerCleanups: Array<() => void> = [];
  private initialized = false;
  private initializationTask: Promise<void> | null = null;
  private initializationGeneration = 0;
  private openClawStatus: OpenClawEngineStatus | null = null;
  private openClawStatusRevision = 0;
  private openClawStatusListeners = new Set<(status: OpenClawEngineStatus) => void>();
  private openClawEngineListenerAttached = false;
  private latestLoadSessionsRequestId = 0;
  private readonly summaryReads = new Map<string, Promise<boolean>>();
  private sessionListRefreshTimer: number | null = null;
  private sessionListRefreshTask: Promise<void> | null = null;
  private sessionListRefreshPending = false;
  private sessionListRefreshGeneration = 0;
  private latestLoadSessionRequestId = 0;
  private directoryWorkspaceChanges?: Map<string, string>;
  private sessionWorkspaceRead?: { sessionId: string; cwd?: string };
  private readonly sessionModelRevisions = new Map<string, number>();
  private readonly sessionModelReadVersions = new Map<string, number>();
  private readonly runtimeStatusRequestVersions = new Map<string, number>();
  private readonly runtimeActivityVersions = new Map<string, number>();
  private readonly terminalIdleConfirmationTimers = new Map<string, number>();
  private readonly terminalIdleConfirmationTokens = new Map<string, symbol>();
  private readonly sessionPermissionModeUpdates = new Map<
    string,
    Promise<{ success: boolean; error?: string; engineStatus?: OpenClawEngineStatus }>
  >();
  private readonly temporarySessionPermissionModes = new Map<string, PermissionMode>();
  private readonly initialNativeStarts = new Map<string, InitialNativeStart>();
  private readonly interactionResponses = new Map<string, Promise<boolean>>();

  init(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    if (this.initializationTask) return this.initializationTask;

    const task = this.initialize(this.initializationGeneration).finally(() => {
      if (this.initializationTask === task) this.initializationTask = null;
    });
    this.initializationTask = task;
    return task;
  }

  private async initialize(generation: number): Promise<void> {
    const isCurrent = () => generation === this.initializationGeneration;

    // Load initial config
    await this.loadConfig();
    if (!isCurrent()) return;

    // Install invalidation listeners before the first read starts background discovery.
    this.setupStreamListeners();
    this.setupOpenClawEngineListeners();

    // Load sessions list
    await this.loadSessions();
    if (!isCurrent()) return;

    // Load session groups
    await this.loadGroups();
    if (!isCurrent()) return;

    // Load OpenClaw status
    await this.loadOpenClawEngineStatus();
    if (!isCurrent()) return;

    this.initialized = true;
  }

  private setupStreamListeners(): void {
    const cowork = window.electron?.cowork;
    if (!cowork) return;

    // Clean up any existing listeners
    this.cleanupListeners();

    // Lightweight activity listener. Transcript content comes directly from
    // Gateway WebChat events and never crosses the Electron IPC bridge.
    const activityCleanup = cowork.onSessionActivity(async ({ sessionId, kind, timestamp }) => {
      // Check if session exists in current list
      const state = store.getState().cowork;
      const sessionExists = (state.sessionDirectory ?? state.sessions).some(
        session => session.id === sessionId,
      );
      const currentSessionId = state.currentSession?.id;
      const isCurrentSession = currentSessionId === sessionId;

      debugLog('[CoworkService] ▶ onSessionActivity', {
        sessionId: sessionId.slice(0, 8),
        kind,
        sessionExists,
        isCurrentSession,
        currentSessionId: currentSessionId?.slice?.(0, 8),
        totalSessions: state.sessions.length,
        isStreaming: state.isStreaming,
      });
      if (!sessionExists) {
        // Session was created by IM or another source, refresh the session list
        debugLog(
          '[CoworkService] onSessionActivity: session NOT found in Redux, calling loadSessions...',
        );
        await this.loadSessions();
        const newState = store.getState().cowork;
        const nowExists = newState.sessions.some(s => s.id === sessionId);
        debugLog(
          '[CoworkService] onSessionActivity: after loadSessions, sessionExists=',
          nowExists,
          'totalSessions=',
          newState.sessions.length,
        );
      }

      // A new user turn means this session is actively running again
      // (especially important for IM-triggered turns that do not originate in this renderer).
      if (kind === 'user') {
        this.markSessionInProgress(sessionId);
        store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
      }

      store.dispatch(touchSessionActivity({ sessionId, timestamp }));
    });
    this.streamListenerCleanups.push(activityCleanup);

    // Extension interaction request listener
    const interactionCleanup = cowork.onStreamInteraction(({ sessionId, request }) => {
      store.dispatch(
        enqueuePendingInteraction({
          sessionId,
          toolName: request.toolName,
          toolInput: request.toolInput,
          requestId: request.requestId,
          toolUseId: request.toolUseId ?? null,
          interactionKind: request.interactionKind,
          ...(request.origin ? { origin: request.origin } : {}),
        }),
      );
    });
    this.streamListenerCleanups.push(interactionCleanup);

    // Interaction dismiss listener (timeout or server-side resolution)
    const interactionDismissCleanup = cowork.onStreamInteractionDismiss(({ requestId }) => {
      store.dispatch(dequeuePendingInteraction({ requestId }));
    });
    this.streamListenerCleanups.push(interactionDismissCleanup);

    // Listener registration happens before replay, so requests created during
    // renderer startup are either received live or deduplicated by request id.
    void cowork.replayPendingInteractions().catch(error => {
      console.error('Failed to replay pending interactions:', error);
    });

    // Complete listener
    const completeCleanup = cowork.onStreamComplete(({ sessionId, finalStatus }) => {
      if (finalStatus === undefined) return;
      void this.refreshSessionModel(sessionId);
      const status = finalStatus;
      store.dispatch(setSessionMainRuntimeActivity({ sessionId, running: status === 'running' }));
      if (status === 'running') {
        this.markSessionInProgress(sessionId);
      } else if (status === 'error') {
        this.confirmTerminalSessionIdle(sessionId);
      } else {
        // Main completion can precede subagent/announce completion. Wait for
        // Main's authoritative aggregate snapshot before clearing the indicator.
        this.confirmTerminalSessionIdle(sessionId);
      }
      store.dispatch(updateSessionStatus({ sessionId, status }));
    });
    this.streamListenerCleanups.push(completeCleanup);

    // Error listener
    const errorCleanup = cowork.onStreamError(({ sessionId, error }) => {
      // A failed tool call is already represented by its tool_result and does
      // not mean the overall run failed. OpenClaw can forward this synthetic
      // notice after a successfully completed turn.
      if (isGatewayToolFailureNotice(error) || isInternalManagedSubagentHandoffError(error)) {
        return;
      }
      this.confirmTerminalSessionIdle(sessionId);
      store.dispatch(updateSessionStatus({ sessionId, status: 'error' }));
    });
    this.streamListenerCleanups.push(errorCleanup);

    // Sessions changed listener (new channel sessions discovered by polling)
    const sessionsChangedCleanup = cowork.onSessionsChanged(() => {
      this.scheduleSessionListRefresh();
    });
    const workspaceChangedCleanup = cowork.onSessionWorkspaceChanged(change => {
      this.directoryWorkspaceChanges?.set(change.sessionId, change.cwd);
      if (this.sessionWorkspaceRead?.sessionId === change.sessionId) {
        this.sessionWorkspaceRead.cwd = change.cwd;
      }
      store.dispatch(updateCurrentSessionWorkspace(change));
    });
    this.streamListenerCleanups.push(sessionsChangedCleanup, workspaceChangedCleanup);
  }

  private setupOpenClawEngineListeners(): void {
    if (this.openClawEngineListenerAttached) return;
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.onProgress) return;

    const statusCleanup = engineApi.onProgress(status => {
      this.notifyOpenClawStatus(status);
    });
    this.streamListenerCleanups.push(statusCleanup);
    this.openClawEngineListenerAttached = true;
  }

  private notifyOpenClawStatus(status: OpenClawEngineStatus): void {
    this.openClawStatus = status;
    this.openClawStatusRevision += 1;
    this.openClawStatusListeners.forEach(listener => {
      listener(status);
    });
  }

  private cleanupListeners(): void {
    this.streamListenerCleanups.forEach(cleanup => cleanup());
    this.streamListenerCleanups = [];
    this.sessionListRefreshGeneration += 1;
    if (this.sessionListRefreshTimer !== null) window.clearTimeout(this.sessionListRefreshTimer);
    this.sessionListRefreshTimer = null;
    this.sessionListRefreshTask = null;
    this.sessionListRefreshPending = false;
    this.latestLoadSessionsRequestId += 1;
    this.terminalIdleConfirmationTimers.forEach(timer => window.clearTimeout(timer));
    this.terminalIdleConfirmationTimers.clear();
    this.terminalIdleConfirmationTokens.clear();
    this.openClawEngineListenerAttached = false;
  }

  private scheduleSessionListRefresh(): void {
    this.sessionListRefreshPending = true;
    if (this.sessionListRefreshTimer !== null || this.sessionListRefreshTask) return;
    const generation = this.sessionListRefreshGeneration;
    // Use a fixed window rather than restarting the timer on every event, so a
    // continuously changing session still updates the sidebar promptly.
    this.sessionListRefreshTimer = window.setTimeout(() => {
      this.sessionListRefreshTimer = null;
      if (generation !== this.sessionListRefreshGeneration) return;
      this.sessionListRefreshPending = false;
      const currentSessionId = store.getState().cowork.currentSessionId;
      if (currentSessionId) void this.refreshSessionModel(currentSessionId);
      const task = this.loadSessions()
        .catch(error => {
          console.error('[CoworkService] onSessionsChanged: loadSessions FAILED:', error);
        })
        .finally(() => {
          if (this.sessionListRefreshTask !== task) return;
          this.sessionListRefreshTask = null;
          if (this.sessionListRefreshPending) this.scheduleSessionListRefresh();
        });
      this.sessionListRefreshTask = task;
    }, SESSION_LIST_REFRESH_DELAY_MS);
  }

  async loadSessions(agentId?: string): Promise<void> {
    const requestId = ++this.latestLoadSessionsRequestId;
    const workspaceChanges = new Map<string, string>();
    this.directoryWorkspaceChanges = workspaceChanges;
    try {
      const result = await window.electron?.cowork?.listSessionDirectory(agentId);
      // Only the latest request may update the list or its loading state.
      if (requestId !== this.latestLoadSessionsRequestId) return;
      if (!result?.success || !result.entries) {
        store.dispatch(setSessionListStatus('error'));
        return;
      }
      store.dispatch(setSessionDirectory(workspaceChanges.size ? result.entries.map(entry => {
        const cwd = workspaceChanges.get(entry.id);
        return cwd === undefined ? entry : { ...entry, cwd };
      }) : result.entries));
      // A cold directory read leaves summary hydration to the mounted list.
      await this.ensureSessionSummaries(store.getState().cowork.sessions.map(session => session.id), true);
    } catch (error) {
      if (requestId === this.latestLoadSessionsRequestId) {
        store.dispatch(setSessionListStatus('error'));
      }
      throw error;
    } finally {
      if (this.directoryWorkspaceChanges === workspaceChanges) this.directoryWorkspaceChanges = undefined;
    }
  }

  async ensureSessionSummaries(sessionIds: string[], force = false): Promise<boolean> {
    const generation = this.initializationGeneration;
    if (force) {
      const active = [
        ...new Set(
          sessionIds
            .map(id => this.summaryReads.get(id))
            .filter((task): task is Promise<boolean> => task !== undefined),
        ),
      ];
      if (active.length) {
        await Promise.all(active);
        if (generation !== this.initializationGeneration) return false;
        return this.ensureSessionSummaries(sessionIds, true);
      }
    }
    const state = store.getState().cowork;
    const loaded = new Set(state.sessions.map(session => session.id));
    const directory = state.sessionDirectory
      ? new Set(state.sessionDirectory.map(entry => entry.id))
      : null;
    const ids = [...new Set(sessionIds)].filter(
      id => (!directory || directory.has(id)) && (force || !loaded.has(id)),
    );
    const pending = new Set<Promise<boolean>>();
    const unread: string[] = [];
    for (const id of ids) {
      const task = this.summaryReads.get(id);
      if (task) pending.add(task);
      else unread.push(id);
    }
    for (let offset = 0; offset < unread.length; offset += SESSION_SUMMARY_BATCH_LIMIT) {
      const batch = unread.slice(offset, offset + SESSION_SUMMARY_BATCH_LIMIT);
      const task = this.readSessionSummaryBatch(batch)
        .then(succeeded => {
          if (!succeeded) return false;
          const current = store.getState().cowork;
          const currentIds = current.sessionDirectory
            ? new Set(current.sessionDirectory.map(entry => entry.id))
            : null;
          const available = new Set(current.sessions.map(session => session.id));
          return batch.every(id => (currentIds && !currentIds.has(id)) || available.has(id));
        })
        .finally(() => {
          for (const id of batch) {
            if (this.summaryReads.get(id) === task) this.summaryReads.delete(id);
          }
        });
      for (const id of batch) this.summaryReads.set(id, task);
      pending.add(task);
    }
    return (await Promise.all(pending)).every(Boolean);
  }

  readSessionSummaryPage(rawIds: string[], isVisible: (id: string) => boolean): Promise<boolean> {
    return this.readSessionSummaryBatch(rawIds, isVisible);
  }

  private readSessionSummaryBatch(batch: string[], isVisible?: (id: string) => boolean): Promise<boolean> {
    const read = window.electron?.cowork?.readSessionSummaries;
    if (!read) return Promise.resolve(false);
    const generation = this.initializationGeneration;
    const titlesAtRequest = new Map(
      store.getState().cowork.sessions.map(session => [session.id, session.title]),
    );
    return Promise.resolve()
      .then(async () => {
        const result = await read(batch);
        if (generation !== this.initializationGeneration || !result.success || !result.sessions)
          return false;
        const expected = new Set(batch);
        if (result.sessions.some(session => !expected.has(session.id))) return false;
        const currentTitles = new Map(
          store.getState().cowork.sessions.map(session => [session.id, session.title]),
        );
        const admitted = isVisible
          ? result.sessions.filter(session => isVisible(session.id))
          : result.sessions;
        if (admitted.length) {
          store.dispatch(
            upsertSessionSummaries(admitted.map(session => {
              const title = currentTitles.get(session.id);
              return title !== undefined && title !== titlesAtRequest.get(session.id)
                ? { ...session, title }
                : session;
            })),
          );
        }
        return true;
      })
      .catch(() => false);
  }

  async getSessionRuntimeStatus(
    sessionId: string,
    options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
  ): Promise<SessionRuntimeStatus> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionRuntimeStatus) {
      return {
        revision: 0,
        known: false,
        mainRunning: false,
        subagentRunning: false,
        running: false,
      };
    }
    const result = await cowork.getSessionRuntimeStatus(sessionId, options);
    if (
      !result.success ||
      typeof result.revision !== 'number' ||
      !Number.isSafeInteger(result.revision) ||
      result.revision <= 0
    ) {
      return {
        revision: 0,
        known: false,
        mainRunning: false,
        subagentRunning: false,
        running: false,
      };
    }
    return {
      known: result.known,
      mainRunning: result.mainRunning,
      subagentRunning: result.subagentRunning,
      ...(result.subagentActivity ? { subagentActivity: result.subagentActivity } : {}),
      ...(result.executionStart ? { executionStart: result.executionStart } : {}),
      running: result.running,
      revision: result.revision,
      ...(result.timing ? { timing: result.timing } : {}),
      ...(result.worktreeBinding ? { worktreeBinding: result.worktreeBinding } : {}),
    };
  }

  async refreshSessionRuntimeActivity(
    sessionId: string,
    options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
  ): Promise<SessionRuntimeStatus | null> {
    const requestVersion = this.nextRuntimeStatusRequestVersion(sessionId);
    const status = await this.getSessionRuntimeStatus(sessionId, {
      includeSubagents: options?.includeSubagents === true,
      forceRefresh: options?.forceRefresh === true,
      ...(options?.fullScan ? { fullScan: true } : {}),
    });
    return this.applyRuntimeStatus(sessionId, status, requestVersion) ? status : null;
  }

  async refreshSessionRuntimeActivities(
    sessionIds: string[],
    options?: { fullScan?: boolean },
  ): Promise<void> {
    const uniqueSessionIds = [...new Set(sessionIds.filter(id => !id.startsWith('temp-')))];
    if (uniqueSessionIds.length === 0) return;
    const requestVersions = new Map(
      uniqueSessionIds.map(sessionId => [
        sessionId,
        this.nextRuntimeStatusRequestVersion(sessionId),
      ]),
    );
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionRuntimeStatuses) {
      await Promise.all(
        uniqueSessionIds.map(sessionId =>
          this.getSessionRuntimeStatus(sessionId, {
            includeSubagents: true,
            ...(options?.fullScan ? { fullScan: true } : {}),
          }).then(status => {
            this.applyRuntimeStatus(sessionId, status, requestVersions.get(sessionId));
          }),
        ),
      );
      return;
    }
    const result = await cowork.getSessionRuntimeStatuses(uniqueSessionIds, {
      includeSubagents: true,
      ...(options?.fullScan ? { fullScan: true } : {}),
    });
    if (!result.success) return;
    for (const sessionId of uniqueSessionIds) {
      const status = result.statuses[sessionId];
      if (status) this.applyRuntimeStatus(sessionId, status, requestVersions.get(sessionId));
    }
  }

  private nextRuntimeStatusRequestVersion(sessionId: string): number {
    const next = (this.runtimeStatusRequestVersions.get(sessionId) ?? 0) + 1;
    this.runtimeStatusRequestVersions.set(sessionId, next);
    return next;
  }

  /** Unknown reads order responses without taking ownership of provisional activity. */
  private advanceRuntimeActivityVersion(sessionId: string): void {
    this.runtimeActivityVersions.set(
      sessionId,
      (this.runtimeActivityVersions.get(sessionId) ?? 0) + 1,
    );
  }

  private invalidateRuntimeActivity(sessionId: string): void {
    this.nextRuntimeStatusRequestVersion(sessionId);
    this.advanceRuntimeActivityVersion(sessionId);
  }

  markSessionInProgress(sessionId: string): void {
    this.cancelTerminalIdleConfirmation(sessionId);
    this.invalidateRuntimeActivity(sessionId);
    store.dispatch(setSessionMainRuntimeActivity({ sessionId, running: true }));
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: true }));
  }

  clearSessionInProgress(sessionId: string): void {
    this.cancelTerminalIdleConfirmation(sessionId);
    this.invalidateRuntimeActivity(sessionId);
    store.dispatch(setSessionMainRuntimeActivity({ sessionId, running: false }));
    store.dispatch(setSessionRuntimeActivity({ sessionId, running: false }));
  }

  private applyRuntimeStatus(
    sessionId: string,
    status: SessionRuntimeStatus,
    requestVersion?: number,
  ): boolean {
    if (
      requestVersion !== undefined &&
      this.runtimeStatusRequestVersions.get(sessionId) !== requestVersion
    ) {
      return false;
    }
    if (!Number.isSafeInteger(status.revision) || status.revision <= 0) {
      return true;
    }
    if (status.worktreeBinding) {
      store.dispatch(setSessionWorktreeBinding({
        sessionId, binding: status.worktreeBinding, revision: status.revision,
      }));
    }
    if (!status.known) {
      if (status.executionStart) {
        store.dispatch(observeSessionExecutionStart({ sessionId, executionStart: status.executionStart }));
      }
      return true;
    }
    this.advanceRuntimeActivityVersion(sessionId);
    store.dispatch(setSessionRuntimeSnapshot({ sessionId, snapshot: status }));
    return true;
  }

  private confirmTerminalSessionIdle(sessionId: string): void {
    this.cancelTerminalIdleConfirmation(sessionId);
    this.invalidateRuntimeActivity(sessionId);
    const token = Symbol(sessionId);
    this.terminalIdleConfirmationTokens.set(sessionId, token);
    this.runTerminalIdleConfirmation(sessionId, token, 1);
  }

  private runTerminalIdleConfirmation(sessionId: string, token: symbol, attempt: number): void {
    void this.refreshSessionRuntimeActivity(sessionId, {
      includeSubagents: true,
      forceRefresh: true,
      // A truncated first page can prove that the main run ended, but cannot
      // prove that no descendant is still active. Terminal reconciliation must
      // cover the complete parent/child graph before closing the open receipt.
      fullScan: true,
    })
      .catch((): SessionRuntimeStatus => ({
        revision: 0,
        known: false,
        mainRunning: false,
        subagentRunning: false,
        running: false,
      }))
      .then(status => {
        if (this.terminalIdleConfirmationTokens.get(sessionId) !== token) return;
        if (store.getState().cowork.sessionRuntimeActivity[sessionId] !== true) {
          this.terminalIdleConfirmationTokens.delete(sessionId);
          return;
        }
        if (status === null || attempt >= TERMINAL_IDLE_CONFIRM_MAX_ATTEMPTS) {
          this.terminalIdleConfirmationTokens.delete(sessionId);
          return;
        }
        const timer = window.setTimeout(() => {
          this.terminalIdleConfirmationTimers.delete(sessionId);
          if (this.terminalIdleConfirmationTokens.get(sessionId) !== token) return;
          this.runTerminalIdleConfirmation(sessionId, token, attempt + 1);
        }, TERMINAL_IDLE_CONFIRM_DELAY_MS);
        this.terminalIdleConfirmationTimers.set(sessionId, timer);
      });
  }

  private cancelTerminalIdleConfirmation(sessionId: string): void {
    const timer = this.terminalIdleConfirmationTimers.get(sessionId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.terminalIdleConfirmationTimers.delete(sessionId);
    }
    this.terminalIdleConfirmationTokens.delete(sessionId);
  }

  async beginSessionRun(input: BeginSessionRunInput): Promise<SessionRunTiming>;
  async beginSessionRun(
    input: BeginSessionRunInput,
    options: { allowFollowup: boolean },
  ): Promise<SessionRunTiming | null>;
  async beginSessionRun(
    input: BeginSessionRunInput,
    options?: { allowFollowup: boolean },
  ): Promise<SessionRunTiming | null> {
    const allowFollowup = options?.allowFollowup === true;
    if (!allowFollowup) {
      this.cancelTerminalIdleConfirmation(input.sessionId);
      this.invalidateRuntimeActivity(input.sessionId);
    }
    const result = await window.electron.cowork.beginSessionRun(input);
    if (!result.success || !result.timing) {
      if (result.snapshot) {
        this.invalidateRuntimeActivity(input.sessionId);
        store.dispatch(
          setSessionRuntimeSnapshot({
            sessionId: input.sessionId,
            snapshot: result.snapshot,
          }),
        );
      }
      const followupAvailable = result.errorCode === SessionRunBeginErrorCode.FollowupAvailable;
      if (followupAvailable && allowFollowup) return null;
      const localizedError =
        followupAvailable || result.errorCode === SessionRunBeginErrorCode.RuntimeActive
          ? i18nService.t('coworkSessionRuntimeActive')
          : result.errorCode === SessionRunBeginErrorCode.RuntimeUnknown
            ? i18nService.t('coworkSessionRuntimeUnknown')
            : result.error;
      throw new Error(localizedError || 'Failed to begin session run');
    }
    if (allowFollowup) this.cancelTerminalIdleConfirmation(input.sessionId);
    this.invalidateRuntimeActivity(input.sessionId);
    store.dispatch(
      setSessionRuntimeSnapshot({
        sessionId: input.sessionId,
        snapshot:
          result.snapshot ??
          ({
            revision: input.startedAt,
            known: true,
            mainRunning: true,
            subagentRunning: false,
            running: true,
            timing: result.timing,
          } satisfies SessionRuntimeSnapshot),
      }),
    );
    return result.timing;
  }

  async bindSessionRun(id: string, rootRunId: string, sessionId: string): Promise<void> {
    const result = await window.electron.cowork.bindSessionRun({ id, rootRunId });
    if (!result.success || !result.timing) return;
    store.dispatch(
      upsertSessionRunTiming({
        sessionId,
        timing: result.timing,
      }),
    );
  }

  async loadSessionRuns(sessionId: string): Promise<void> {
    const listSessionRuns = window.electron.cowork.listSessionRuns;
    if (!listSessionRuns) return;
    const result = await listSessionRuns(sessionId);
    if (result.success) {
      store.dispatch(setSessionRunTimings({ sessionId, timings: result.timings }));
    }
  }

  async markSessionRunUnknown(input: SessionRunUnknownInput): Promise<void> {
    this.invalidateRuntimeActivity(input.sessionId);
    const result = await window.electron.cowork.markSessionRunUnknown(input);
    this.invalidateRuntimeActivity(input.sessionId);
    if (!result.success) throw new Error(result.error || 'Failed to record unknown run admission');
    if (result.snapshot) {
      store.dispatch(
        setSessionRuntimeSnapshot({ sessionId: input.sessionId, snapshot: result.snapshot }),
      );
    }
  }

  async failSessionRun(sessionId: string, id: string): Promise<void> {
    this.invalidateRuntimeActivity(sessionId);
    const result = await window.electron.cowork.failSessionRun({
      sessionId,
      id,
      endedAt: Date.now(),
    });
    this.invalidateRuntimeActivity(sessionId);
    if (result.success && result.snapshot) {
      store.dispatch(setSessionRuntimeSnapshot({ sessionId, snapshot: result.snapshot }));
    }
  }

  async loadConfig(): Promise<void> {
    const result = await window.electron?.cowork?.getConfig();
    if (result?.success && result.config) {
      store.dispatch(setConfig(result.config));
    }
  }

  async loadOpenClawEngineStatus(): Promise<OpenClawEngineStatus | null> {
    this.setupOpenClawEngineListeners();
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.getStatus) {
      return null;
    }
    const statusRevision = this.openClawStatusRevision;
    const result = await engineApi.getStatus();
    if (result?.success && result.status) {
      if (statusRevision !== this.openClawStatusRevision) {
        return this.openClawStatus;
      }
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  async startSession(
    options: CoworkStartOptions,
    hooks: StartSessionHooks = {},
  ): Promise<{
    session: CoworkSession | null;
    error?: string;
    cancelled?: boolean;
    acceptedRunId?: string;
    nativeTitleTarget?: import('@shared/cowork/sessionTitle').SessionTitleTarget;
    worktreeInitialCommit?: WorktreeInitialCommitOffer;
  }> {
    const cowork = window.electron?.cowork;
    if (!cowork) {
      console.error('Cowork API not available');
      return { session: null, error: 'Cowork API not available' };
    }

    const temporarySessionId = store.getState().cowork.currentSession?.id;
    const waitsOnHome = options.worktree && hooks.dispatchInitialTurn && !temporarySessionId;
    const pendingTemporarySessionId = temporarySessionId?.startsWith('temp-')
      ? temporarySessionId
      : undefined;
    const publishPromotedSession = (
      session: CoworkSession,
      publish: () => void,
      appWorkspaceAdopted?: true,
    ): void => {
      const beforeSessionSelected = hooks.beforeSessionSelected;
      if (!beforeSessionSelected) {
        publish();
        return;
      }
      // A Redux selection can commit before queued local workspace state.
      // Publish both together so the native surface never observes an empty owner.
      flushSync(() => {
        beforeSessionSelected(session, appWorkspaceAdopted);
        publish();
      });
    };
    let dispatchedSessionId: string | undefined;
    const nativeStart: InitialNativeStart = { cancelled: false, deleted: false };
    const isStartCurrent = () =>
      !nativeStart.cancelled &&
      store.getState().cowork.currentSession?.id === temporarySessionId &&
      (hooks.isCurrent?.() ?? true);
    const stopDispatch =
      hooks.dispatchInitialTurn &&
      options.clientTurnId &&
      typeof cowork.onNativeSessionDispatch === 'function' &&
      typeof cowork.respondNativeSessionDispatch === 'function' &&
      /^https?:$/.test(window.location.protocol)
        ? listenInitialSessionDispatch(cowork, options.clientTurnId, async request => {
            if (!isStartCurrent()) {
              throw Object.assign(new Error(i18nService.t('coworkInitialDispatchUnavailable')), {
                requestSent: false,
              });
            }
            const row = await cowork.getSession(request.sessionId).catch(error => {
              throw Object.assign(
                error instanceof Error
                  ? error
                  : new Error(i18nService.t('coworkInitialDispatchUnavailable')),
                { requestSent: false },
              );
            });
            if (
              !row.success ||
              !row.session ||
              !isStartCurrent() ||
              row.session.id !== request.sessionId ||
              (options.worktree && row.session.nativeSessionKey !== request.sessionKey)
            ) {
              throw Object.assign(new Error(i18nService.t('coworkInitialDispatchUnavailable')), {
                requestSent: false,
              });
            }
            const preparedSession = { ...row.session, status: 'running' as const };
            nativeStart.sessionId = preparedSession.id;
            let provisionalActivityVersion: number | undefined;
            publishPromotedSession(preparedSession, () => {
              hooks.onInitialDispatchPendingChange?.(preparedSession.id, true);
              dispatchedSessionId = preparedSession.id;
              // Promotion can beat the asynchronous session-activity hydration.
              // Preserve Stop while this exact initial submission awaits admission.
              this.markSessionInProgress(preparedSession.id);
              provisionalActivityVersion = this.runtimeActivityVersions.get(preparedSession.id);
              store.dispatch(addSession({ session: preparedSession, select: true }));
              if (options.worktree) {
                // The first-turn handoff follows Main's confirmed native Worktree creation.
                // A later authoritative runtime snapshot supersedes this observation.
                store.dispatch(setSessionWorktreeBinding({
                  sessionId: preparedSession.id,
                  binding: { nativeSessionKey: request.sessionKey, isWorktree: true },
                  revision: 0,
                }));
              }
              if (waitsOnHome) store.dispatch(setStreaming(true));
              store.dispatch(
                setPlanModeState({
                  sessionId: preparedSession.id,
                  enabled: options.planMode ?? false,
                  ...(pendingTemporarySessionId ? { promoteFrom: pendingTemporarySessionId } : {}),
                }),
              );
            }, request.appWorkspaceAdopted);
            try {
              return await hooks.dispatchInitialTurn!(request, () => nativeStart.cancelled);
            } catch (error) {
              // A newer activity claim or observation owns any replacement run.
              if (
                (error as { requestSent?: unknown } | null)?.requestSent === false &&
                this.runtimeActivityVersions.get(preparedSession.id) === provisionalActivityVersion
              ) {
                this.clearSessionInProgress(preparedSession.id);
              }
              throw error;
            } finally {
              hooks.onInitialDispatchPendingChange?.(preparedSession.id, false);
            }
          })
        : undefined;
    if (options.worktree && hooks.dispatchInitialTurn && !stopDispatch) {
      const error = i18nService.t('coworkInitialDispatchUnavailable');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: error }));
      return { session: null, error };
    }
    if (!waitsOnHome) store.dispatch(setStreaming(true));
    if (stopDispatch && options.clientTurnId)
      this.initialNativeStarts.set(options.clientTurnId, nativeStart);
    try {
      const result = await cowork.startSession({
        ...options,
        ...(stopDispatch ? { rendererDispatch: true } : {}),
      }).catch((error): Awaited<ReturnType<typeof cowork.startSession>> => {
        if (!stopDispatch || dispatchedSessionId || options.worktree || options.appWorkspaceRequestId)
          throw error;
        // Only this delegated path proves chat.send has not been called. Fence
        // an already received handoff that is still awaiting its session row.
        const cancelled = nativeStart.cancelled;
        nativeStart.cancelled = true;
        return cancelled
          ? { success: false, cancelled: true }
          : { success: false, error: 'coworkInitialDispatchUnavailable' };
      });
      if (nativeStart.deleted || (nativeStart.deletion && (await nativeStart.deletion))) {
        return { session: null, cancelled: true };
      }
      if (result.session && result.appWorkspaceAdopted && !dispatchedSessionId) {
        // Adoption can finish before dispatch or after navigation. Move the
        // retained canvas to its canonical owner without changing navigation.
        const select = store.getState().cowork.currentSession?.id === temporarySessionId;
        const adoptedSession = result.session;
        publishPromotedSession(adoptedSession, () => {
          dispatchedSessionId = adoptedSession.id;
          store.dispatch(addSession({ session: adoptedSession, select }));
        }, result.appWorkspaceAdopted);
      }
      if (result.success && result.session) {
        const planModeEnabled = pendingTemporarySessionId
          ? (store.getState().cowork.planModeBySession[pendingTemporarySessionId] ??
            options.planMode ??
            false)
          : (options.planMode ?? false);
        const permissionMode = pendingTemporarySessionId
          ? await this.promoteTemporarySessionPermissionMode(
              pendingTemporarySessionId,
              result.session.id,
              result.session.permissionMode,
            )
          : result.session.permissionMode;
        // Permission promotion also awaits Main. A confirmed Delete during that
        // wait must win over this stale initial admission snapshot.
        if (nativeStart.deleted || (nativeStart.deletion && (await nativeStart.deletion))) {
          return { session: null, cancelled: true };
        }
        const isRunning = result.timing ? result.timing.state === 'running' : true;
        const runningSession: CoworkSession = {
          ...result.session,
          permissionMode,
          status: isRunning ? 'running' : result.session.status,
        };
        const select =
          store.getState().cowork.currentSession?.id ===
            (dispatchedSessionId ?? temporarySessionId) &&
          (!waitsOnHome || dispatchedSessionId !== undefined || isStartCurrent());
        const publishSession = () => store.dispatch(addSession({ session: runningSession, select }));
        // Resolve the temporary App owner even when an undispatched start settles in the background.
        if (!dispatchedSessionId && (select || options.appWorkspaceRequestId)) {
          publishPromotedSession(runningSession, publishSession, result.appWorkspaceAdopted);
        } else {
          publishSession();
        }
        store.dispatch(
          setPlanModeState({
            sessionId: runningSession.id,
            enabled: planModeEnabled,
            ...(pendingTemporarySessionId ? { promoteFrom: pendingTemporarySessionId } : {}),
          }),
        );
        if (isRunning) this.markSessionInProgress(runningSession.id);
        if (result.timing) {
          store.dispatch(
            setSessionRuntimeSnapshot({
              sessionId: runningSession.id,
              snapshot: {
                revision: result.timing.startedAt,
                known: true,
                mainRunning: isRunning,
                subagentRunning: false,
                running: isRunning,
                timing: result.timing,
              },
            }),
          );
        }
        return {
          session: runningSession,
          nativeTitleTarget: result.nativeTitleTarget,
          acceptedRunId:
            result.timing?.rootRunId ?? result.timing?.clientTurnId ?? options.clientTurnId,
        };
      }

      if (pendingTemporarySessionId) {
        this.temporarySessionPermissionModes.delete(pendingTemporarySessionId);
      }

      if (options.worktree && !result.worktreeInitialCommit) {
        // Failed or cancelled preparation can retain native recovery evidence.
        // Refresh navigation so that entry remains reachable from the session list.
        await this.loadSessions().catch(() => undefined);
      }

      if (result.engineStatus) {
        this.notifyOpenClawStatus(result.engineStatus);
      }

      // Show a user-visible error when session start fails
      if (result.error && !result.worktreeInitialCommit) {
        const errorContent =
          result.code === 'ENGINE_NOT_READY'
            ? i18nService.t('coworkErrorEngineNotReady')
            : i18nService.t(result.error);
        window.dispatchEvent(new CustomEvent('app:showToast', { detail: errorContent }));
      }

      if (
        (!waitsOnHome || dispatchedSessionId !== undefined) &&
        store.getState().cowork.currentSession?.id === (dispatchedSessionId ?? temporarySessionId)
      ) {
        // A failed handoff response can still have reached Gateway. Only the
        // sender's definite pre-send failure above retires provisional activity.
        store.dispatch(
          setStreaming(
            dispatchedSessionId !== undefined &&
              store.getState().cowork.sessionMainRuntimeActivity[dispatchedSessionId] === true,
          ),
        );
      }
      if (!result.cancelled && !result.worktreeInitialCommit)
        console.error('Failed to start session:', result.error);
      return {
        session: null,
        error: result.error,
        cancelled: result.cancelled,
        ...(result.worktreeInitialCommit ? { worktreeInitialCommit: result.worktreeInitialCommit } : {}),
      };
    } finally {
      stopDispatch?.();
      if (pendingTemporarySessionId) {
        this.temporarySessionPermissionModes.delete(pendingTemporarySessionId);
      }
      if (
        options.clientTurnId &&
        this.initialNativeStarts.get(options.clientTurnId) === nativeStart
      ) {
        this.initialNativeStarts.delete(options.clientTurnId);
      }
    }
  }

  async cancelSessionStart(clientTurnId: string): Promise<boolean> {
    const pending = this.initialNativeStarts.get(clientTurnId);
    if (pending) pending.cancelled = true;
    try {
      const result = await window.electron?.cowork?.cancelSessionStart({ clientTurnId });
      return result?.success === true;
    } catch (error) {
      console.error('Failed to cancel session start:', error);
      return false;
    }
  }

  async stopSession(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    try {
      const result = await cowork.stopSession(sessionId);
      if (result.success) {
        if (store.getState().cowork.currentSession?.id === sessionId) {
          store.dispatch(setStreaming(false));
        }
        this.confirmTerminalSessionIdle(sessionId);
        return true;
      }

      console.error('Failed to stop session:', result.error);
      return false;
    } catch (error) {
      console.error('Failed to stop session:', error);
      return false;
    }
  }

  async deleteSession(sessionId: string, expected?: CoworkSubagentConversationIdentity): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const initialStart = [...this.initialNativeStarts].find(
      ([, pending]) => pending.sessionId === sessionId,
    );
    const removeSession = async () => {
      const result = await (expected ? cowork.deleteSession(sessionId, expected) : cowork.deleteSession(sessionId));
      if (result.success) {
        store.dispatch(deleteSessionAction(sessionId));
        return true;
      }

      console.error('Failed to delete session:', result.error);
      return false;
    };
    if (!initialStart) return removeSession();
    const [clientTurnId, pending] = initialStart;
    if (pending.deletion) return pending.deletion;
    const deletion = (async () => {
      if (!(await this.cancelSessionStart(clientTurnId))) return false;
      return removeSession();
    })();
    pending.deletion = deletion;
    try {
      const deleted = await deletion;
      pending.deleted ||= deleted;
      return deleted;
    } finally {
      if (pending.deletion === deletion) pending.deletion = undefined;
    }
  }

  async copySession(
    session: CoworkSession,
    onFailure?: (code: SessionCopyErrorCode | undefined) => void,
  ): Promise<CoworkSession | null> {
    const cowork = window.electron?.cowork;
    if (!cowork?.copySession) {
      onFailure?.(SessionCopyErrorCode.GatewayUnavailable);
      return null;
    }

    const title = i18nService.t('coworkCopySessionTitle').replace('{title}', session.title);
    try {
      const result = await cowork.copySession({ sessionId: session.id, title });
      if (result.success && result.session) {
        const select = store.getState().cowork.currentSession?.id === session.id;
        if (select) this.latestLoadSessionRequestId += 1;
        store.dispatch(addSession({ session: result.session, select }));
        store.dispatch(
          setPlanModeState({
            sessionId: result.session.id,
            enabled: result.planModeEnabled === true,
          }),
        );
        return result.session;
      }
      if (result.session) store.dispatch(addSession({ session: result.session, select: false }));
      console.error('Failed to copy session:', result.error);
      onFailure?.(result.errorCode);
      return null;
    } catch (error) {
      console.error('Failed to copy session:', error);
      // A lost IPC response cannot prove that the native creation did not commit.
      onFailure?.(SessionCopyErrorCode.CreationUnconfirmed);
      return null;
    }
  }

  async forkSession(
    session: CoworkSession,
    entryId: string,
  ): Promise<{
    session: CoworkSession;
    draft: ReturnType<typeof parseEditorDraftPayload>;
  } | null> {
    const cowork = window.electron?.cowork;
    if (!cowork?.forkSession) return null;

    const title = i18nService.t('coworkForkSessionTitle').replace('{title}', session.title);
    try {
      const result = await cowork.forkSession({
        sessionId: session.id,
        title,
        entryId,
      });
      if (result.success && result.session) {
        const select = store.getState().cowork.currentSession?.id === session.id;
        if (select) this.latestLoadSessionRequestId += 1;
        store.dispatch(addSession({ session: result.session, select }));
        store.dispatch(setPlanModeState({ sessionId: result.session.id, enabled: false }));
        if (select) void this.loadSessionRuns(result.session.id).catch(() => undefined);
        return {
          session: result.session,
          draft: parseEditorDraftPayload(undefined, undefined),
        };
      }
      if (result.session) store.dispatch(addSession({ session: result.session, select: false }));
      console.error('Failed to fork session:', result.error);
      return null;
    } catch (error) {
      console.error('Failed to fork session:', error);
      return null;
    }
  }

  async deleteSessions(sessionIds: string[]): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const result = await cowork.deleteSessions(sessionIds);
    if (result.deletedSessionIds?.length)
      store.dispatch(deleteSessionsAction(result.deletedSessionIds));
    if (result.success) {
      store.dispatch(deleteSessionsAction(sessionIds));
      return true;
    }

    console.error('Failed to batch delete sessions:', result.error);
    return false;
  }

  async setSessionPinned(sessionId: string, pinned: boolean): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.setSessionPinned) return false;

    const result = await cowork.setSessionPinned({ sessionId, pinned });
    if (result.success) {
      store.dispatch(updateSessionPinned({ sessionId, pinned }));
      return true;
    }

    console.error('Failed to update session pin:', result.error);
    return false;
  }

  async renameSession(sessionId: string, title: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.renameSession) return false;

    const normalizedTitle = title.trim();
    if (!normalizedTitle) return false;

    const result = await cowork.renameSession({ sessionId, title: normalizedTitle });
    if (result.success) {
      store.dispatch(updateSessionTitle({ sessionId, title: result.title }));
      return true;
    }
    return false;
  }

  async getSessionDetails(sessionId: string): Promise<{
    session: CoworkSession | null;
    stats?: SessionDetailStats;
    gatewaySessionId?: string;
    error?: string;
  }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionDetails) {
      return { session: null, error: 'Cowork API not available' };
    }

    const result = await cowork.getSessionDetails(sessionId);
    if (result.success) {
      return {
        session: result.session,
        stats: result.stats,
        ...(result.gatewaySessionId ? { gatewaySessionId: result.gatewaySessionId } : {}),
      };
    }
    return { session: null, error: result.error };
  }

  async loadSession(
    sessionId: string,
    options: { canSelect?: () => boolean; onSelected?: () => void } = {},
  ): Promise<CoworkSession | null> {
    const cowork = window.electron?.cowork;
    if (!cowork || options.canSelect?.() === false) return null;
    if (sessionId.startsWith('temp-')) return null;
    const requestId = ++this.latestLoadSessionRequestId;
    const modelRevision = this.sessionModelRevisions.get(sessionId) ?? 0;
    const confirmedModelRef = store.getState().cowork.userConfirmedSessionModelRefs[sessionId];
    const modelReadVersion = (this.sessionModelReadVersions.get(sessionId) ?? 0) + 1;
    this.sessionModelReadVersions.set(sessionId, modelReadVersion);

    const workspaceRead: { sessionId: string; cwd?: string } = { sessionId };
    this.sessionWorkspaceRead = workspaceRead;
    let result: Awaited<ReturnType<typeof cowork.getSession>>;
    try {
      result = await cowork.getSession(sessionId);
    } finally {
      if (this.sessionWorkspaceRead === workspaceRead) this.sessionWorkspaceRead = undefined;
    }
    if (options.canSelect?.() === false) return null;
    // A child conversation is opened from its parent's subagent details.
    // Selecting its product row here would add it back to the sidebar.
    if (result.success && result.session?.nativeParentSessionId) return null;
    // Superseded failures are as stale as superseded successful reads.
    if (requestId !== this.latestLoadSessionRequestId)
      return result.success ? (result.session ?? null) : null;
    if (result.success && result.session) {
      const loaded = workspaceRead.cwd === undefined ? result.session : {
        ...result.session,
        cwd: workspaceRead.cwd,
        ...(result.session.historyBinding && {
          historyBinding: { ...result.session.historyBinding, workspaceUnavailable: false },
        }),
      };
      const mainRuntimeRunning =
        store.getState().cowork.sessionMainRuntimeActivity[sessionId] === true ||
        (!loaded.external?.readOnly && loaded.status === 'running');
      let session = mainRuntimeRunning
        ? { ...loaded, status: 'running' as const }
        : loaded;
      const modelChangedDuringRead =
        modelRevision !== (this.sessionModelRevisions.get(sessionId) ?? 0) ||
        modelReadVersion !== this.sessionModelReadVersions.get(sessionId) ||
        confirmedModelRef !== store.getState().cowork.userConfirmedSessionModelRefs[sessionId];
      session = {
        ...session,
        modelRef: modelChangedDuringRead
          ? store.getState().cowork.userConfirmedSessionModelRefs[sessionId]
          : session.modelRef,
      };
      store.dispatch(setCurrentSession(session));
      // Mount the authenticated history reader without waiting for model metadata.
      if (!modelChangedDuringRead) {
        void this.refreshSessionModel(sessionId, session.agentId?.trim() || 'main', {
          canApply: () =>
            requestId === this.latestLoadSessionRequestId &&
            store.getState().cowork.currentSession?.id === sessionId,
        });
      }
      if (cowork.getPlanMode) {
        const planModeBeforeLoad = store.getState().cowork.planModeBySession[sessionId];
        void cowork
          .getPlanMode(sessionId)
          .then(planMode => {
            if (requestId !== this.latestLoadSessionRequestId || !planMode.success) return;
            if (store.getState().cowork.planModeBySession[sessionId] !== planModeBeforeLoad) {
              return;
            }
            store.dispatch(setPlanModeState({ sessionId, enabled: planMode.enabled === true }));
          })
          .catch((): undefined => undefined);
      }
      void this.loadSessionRuns(sessionId);
      if (mainRuntimeRunning) {
        this.markSessionInProgress(sessionId);
      }
      store.dispatch(setStreaming(mainRuntimeRunning));

      // Commit navigation-owned drafts before selection effects unmount their origin.
      // The selection guard above has already authorized this synchronous phase.
      let selectionFailure: { error: unknown } | undefined;
      try {
        options.onSelected?.();
      } catch (error) {
        selectionFailure = { error };
      }

      const imResult = await cowork.remoteManaged(sessionId);
      if (requestId === this.latestLoadSessionRequestId) {
        store.dispatch(setRemoteManaged(imResult?.remoteManaged ?? false));
      }
      if (selectionFailure) throw selectionFailure.error;

      return loaded;
    }

    console.error(
      'Failed to load session:',
      new Error(result.error || 'Session response did not include a session.'),
      `sessionId=${sessionId}`,
    );
    return null;
  }

  async respondToInteraction(requestId: string, result: CoworkInteractionResult): Promise<boolean> {
    const existingResponse = this.interactionResponses.get(requestId);
    if (existingResponse) return existingResponse;

    const response = this.performInteractionResponse(requestId, result);
    this.interactionResponses.set(requestId, response);
    try {
      return await response;
    } finally {
      if (this.interactionResponses.get(requestId) === response) {
        this.interactionResponses.delete(requestId);
      }
    }
  }

  private async performInteractionResponse(
    requestId: string,
    result: CoworkInteractionResult,
  ): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;
    const interaction = store
      .getState()
      .cowork.pendingInteractions.find(candidate => candidate.requestId === requestId);

    try {
      const response = await cowork.respondToInteraction({ requestId, result });
      if (response.success) {
        if (result.behavior === 'plan' && result.decision === 'implement' && interaction) {
          store.dispatch(setPlanModeState({ sessionId: interaction.sessionId, enabled: false }));
        }
        store.dispatch(dequeuePendingInteraction({ requestId }));
        return true;
      }

      console.error('Failed to respond to interaction:', response.error);
      return false;
    } catch (error) {
      console.error('Failed to respond to interaction:', error);
      return false;
    }
  }

  async setPlanMode(sessionId: string | undefined, enabled: boolean): Promise<boolean> {
    if (!sessionId || sessionId.startsWith('temp-')) {
      store.dispatch(setPlanModeState({ sessionId, enabled }));
      return true;
    }
    const cowork = window.electron?.cowork;
    if (!cowork) return false;
    try {
      if (!enabled) {
        const pendingPlan = store
          .getState()
          .cowork.pendingInteractions.find(
            interaction =>
              interaction.sessionId === sessionId &&
              interaction.interactionKind === 'plan-approval',
          );
        if (
          pendingPlan &&
          !(await this.respondToInteraction(pendingPlan.requestId, {
            behavior: 'plan',
            decision: 'cancel',
          }))
        ) {
          return false;
        }
      }
      const result = await cowork.setPlanMode(sessionId, enabled);
      if (!result.success) return false;
      store.dispatch(setPlanModeState({ sessionId, enabled: result.enabled === true }));
      return true;
    } catch {
      return false;
    }
  }

  async updateConfig(config: CoworkConfigUpdate): Promise<boolean> {
    return (await this.updateConfigResult(config)).success;
  }

  async updatePermissionMode(
    permissionMode: PermissionMode,
  ): Promise<{ success: boolean; error?: string; engineStatus?: OpenClawEngineStatus }> {
    const currentSession = store.getState().cowork.currentSession;
    if (currentSession) {
      if (currentSession.permissionMode === permissionMode) return { success: true };
      if (currentSession.id.startsWith('temp-')) {
        this.temporarySessionPermissionModes.set(currentSession.id, permissionMode);
        store.dispatch(
          updateCurrentSessionPermissionMode({
            sessionId: currentSession.id,
            permissionMode,
          }),
        );
        return { success: true };
      }

      const previousUpdate = this.sessionPermissionModeUpdates.get(currentSession.id);
      const update = (async () => {
        if (previousUpdate) await previousUpdate;
        const result = await this.setSessionPermissionMode(currentSession.id, permissionMode, true);
        if (result.success) {
          store.dispatch(
            updateCurrentSessionPermissionMode({
              sessionId: currentSession.id,
              permissionMode,
            }),
          );
        }
        return result;
      })();
      this.sessionPermissionModeUpdates.set(currentSession.id, update);
      try {
        return await update;
      } finally {
        if (this.sessionPermissionModeUpdates.get(currentSession.id) === update) {
          this.sessionPermissionModeUpdates.delete(currentSession.id);
        }
      }
    }

    const previousConfig = store.getState().cowork.config;
    if (previousConfig.permissionMode === permissionMode) return { success: true };

    store.dispatch(setConfig({ ...previousConfig, permissionMode }));
    try {
      const result = await this.updateConfigResult({ permissionMode });
      if (!result.success) store.dispatch(setConfig(previousConfig));
      return result;
    } catch (error) {
      const cowork = window.electron?.cowork;
      const authoritative = await cowork?.getConfig().catch(() => null);
      store.dispatch(
        setConfig(
          authoritative?.success && authoritative.config ? authoritative.config : previousConfig,
        ),
      );
      throw error;
    }
  }

  private async promoteTemporarySessionPermissionMode(
    temporarySessionId: string,
    canonicalSessionId: string,
    initialPermissionMode: PermissionMode,
  ): Promise<PermissionMode> {
    let appliedPermissionMode = initialPermissionMode;
    while (true) {
      const requestedPermissionMode = this.temporarySessionPermissionModes.get(temporarySessionId);
      if (!requestedPermissionMode || requestedPermissionMode === appliedPermissionMode) {
        if (
          this.temporarySessionPermissionModes.get(temporarySessionId) === requestedPermissionMode
        ) {
          this.temporarySessionPermissionModes.delete(temporarySessionId);
        }
        return appliedPermissionMode;
      }

      const result = await this.setSessionPermissionMode(
        canonicalSessionId,
        requestedPermissionMode,
        true,
      );
      if (result.success) {
        appliedPermissionMode = requestedPermissionMode;
        continue;
      }
      if (
        this.temporarySessionPermissionModes.get(temporarySessionId) !== requestedPermissionMode
      ) {
        continue;
      }

      this.temporarySessionPermissionModes.delete(temporarySessionId);
      const message = i18nService.t('coworkPermissionModeUpdateFailed');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
      return appliedPermissionMode;
    }
  }

  async setSessionWorkspace(input: SetSessionWorkspaceInput): Promise<SetSessionWorkspaceResult> {
    try {
      return await window.electron.cowork.setSessionWorkspace(input);
    } catch {
      return { success: false, reason: SessionWorkspaceFailure.Unavailable };
    }
  }

  async reconcileSessionPermissionMode(
    sessionId: string,
  ): Promise<{ success: boolean; error?: string; engineStatus?: OpenClawEngineStatus; workspaceRoot?: string }> {
    const pendingUpdate = this.sessionPermissionModeUpdates.get(sessionId);
    if (pendingUpdate) {
      const result = await pendingUpdate;
      if (!result.success) return result;
    }

    const state = store.getState().cowork;
    let session = state.currentSession?.id === sessionId ? state.currentSession : undefined;
    if (!session) {
      const result = await window.electron?.cowork?.getSession?.(sessionId);
      if (result?.success) session = result.session;
    }
    if (!session || session.id !== sessionId) return { success: false, error: 'Session not found' };
    const workspaceRoot = session.cwd;
    const result = await this.setSessionPermissionMode(sessionId, session.permissionMode);
    return { ...result, ...(result.success ? { workspaceRoot } : {}) };
  }

  private async setSessionPermissionMode(
    sessionId: string,
    permissionMode: PermissionMode,
    deferIfActive = false,
  ): Promise<{ success: boolean; error?: string; engineStatus?: OpenClawEngineStatus }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.setSessionPermissionMode) {
      return { success: false, error: 'Cowork API not available' };
    }
    const result = await cowork.setSessionPermissionMode({
      sessionId,
      permissionMode,
      deferIfActive,
    });
    if (result.engineStatus) this.notifyOpenClawStatus(result.engineStatus);
    return result;
  }

  async updateConfigResult(
    config: CoworkConfigUpdate,
  ): Promise<{ success: boolean; error?: string; engineStatus?: OpenClawEngineStatus }> {
    const cowork = window.electron?.cowork;
    if (!cowork) return { success: false };

    const currentConfig = store.getState().cowork.config;
    const engineChanged =
      config.agentEngine !== undefined && config.agentEngine !== currentConfig.agentEngine;
    const result = await cowork.setConfig(config);
    if (result.success) {
      store.dispatch(setConfig(result.config));
      if (engineChanged) {
        store.dispatch(clearPendingInteractions());
        store.dispatch(setStreaming(false));
      }
      return result;
    }

    console.error('Failed to update config:', result.error);
    return result;
  }

  async getApiConfig(): Promise<CoworkApiConfig | null> {
    if (!window.electron?.getApiConfig) {
      return null;
    }
    return window.electron.getApiConfig();
  }

  async checkApiConfig(options?: {
    probeModel?: boolean;
  }): Promise<{ hasConfig: boolean; config: CoworkApiConfig | null; error?: string } | null> {
    if (!window.electron?.checkApiConfig) {
      return null;
    }
    return window.electron.checkApiConfig(options);
  }

  async saveApiConfig(
    config: CoworkApiConfig,
  ): Promise<{ success: boolean; error?: string } | null> {
    if (!window.electron?.saveApiConfig) {
      return null;
    }
    return window.electron.saveApiConfig(config);
  }

  onOpenClawEngineStatus(callback: (status: OpenClawEngineStatus) => void): () => void {
    this.setupOpenClawEngineListeners();
    this.openClawStatusListeners.add(callback);
    if (this.openClawStatus) {
      callback(this.openClawStatus);
    }
    return () => {
      this.openClawStatusListeners.delete(callback);
    };
  }

  async getOpenClawEngineStatus(): Promise<OpenClawEngineStatus | null> {
    return this.loadOpenClawEngineStatus();
  }

  async restartOpenClawGateway(): Promise<OpenClawEngineStatus | null> {
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.restartGateway) {
      return null;
    }
    const result = await engineApi.restartGateway();
    if (result?.status) {
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  async startOpenClawGateway(): Promise<OpenClawEngineStatus> {
    this.setupOpenClawEngineListeners();
    const statusRevision = this.openClawStatusRevision;
    const result = await window.electron.openclaw.engine.startGateway();
    if (result.status && statusRevision === this.openClawStatusRevision) {
      this.notifyOpenClawStatus(result.status);
    }
    if (!result.success || !result.status) {
      throw new Error(result.error || result.status?.message || i18nService.t('engineStartFailed'));
    }
    return result.status;
  }

  async generateSessionTitle(request: import('@shared/cowork/sessionTitle').GenerateSessionTitleRequest): Promise<void> {
    const title = await window.electron?.generateSessionTitle?.(request);
    if (title) store.dispatch(updateSessionTitle({ sessionId: request.sessionId, title }));
  }

  async patchSessionModel(options: {
    sessionId: string;
    model: string;
    agentId?: string;
  }): Promise<{
    success: boolean;
    modelRef?: string;
    appliesTo?: 'next-turn' | 'subsequent-calls';
    source?: 'gateway' | 'local-cache' | 'agent-default';
    error?: string;
  }> {
    if (!window.electron?.cowork?.patchSessionModel) {
      return { success: false, error: 'patchSessionModel API not available' };
    }
    const advanceRevision = () =>
      this.sessionModelRevisions.set(
        options.sessionId,
        (this.sessionModelRevisions.get(options.sessionId) ?? 0) + 1,
      );
    advanceRevision();
    try {
      return await window.electron.cowork.patchSessionModel(options);
    } finally {
      advanceRevision();
    }
  }

  async getSessionModel(options: { sessionId: string; agentId?: string }): Promise<{
    success: boolean;
    modelRef?: string;
    source?: 'gateway' | 'local-cache' | 'agent-default';
    error?: string;
  }> {
    if (!window.electron?.cowork?.getSessionModel) {
      return { success: false, error: 'getSessionModel API not available' };
    }
    return window.electron.cowork.getSessionModel(options);
  }

  async refreshSessionModel(
    sessionId: string,
    agentId = 'main',
    options: { canApply?: () => boolean } = {},
  ): Promise<void> {
    if (sessionId.startsWith('temp-')) return;
    const revision = this.sessionModelRevisions.get(sessionId) ?? 0;
    const confirmedModelRef = store.getState().cowork.userConfirmedSessionModelRefs[sessionId];
    const contextKey = `${sessionId}\0${agentId}`;
    if (store.getState().cowork.pendingModelSelectionTaskIds[contextKey] !== undefined) return;
    const readVersion = (this.sessionModelReadVersions.get(sessionId) ?? 0) + 1;
    this.sessionModelReadVersions.set(sessionId, readVersion);
    try {
      const result = await this.getSessionModel({ sessionId, agentId });
      if (options.canApply?.() === false) return;
      if (revision !== (this.sessionModelRevisions.get(sessionId) ?? 0)) return;
      if (readVersion !== this.sessionModelReadVersions.get(sessionId)) return;
      if (confirmedModelRef !== store.getState().cowork.userConfirmedSessionModelRefs[sessionId])
        return;
      if (result.success && result.source === 'gateway' && result.modelRef) {
        store.dispatch(
          receiveSessionModelSelection({ sessionId, agentId, modelRef: result.modelRef }),
        );
      }
    } catch {
      // Offline reads must not replace the last confirmed user selection.
    }
  }

  async setDefaultModel(options: {
    modelId: string;
    providerKey?: string;
    modelRef?: string;
    agentId?: string;
  }): Promise<{ success: boolean; error?: string }> {
    if (!window.electron?.cowork?.setDefaultModel) {
      return { success: false, error: 'setDefaultModel API not available' };
    }
    const result = await window.electron.cowork.setDefaultModel(options);
    if (result.success && (!options.agentId || options.agentId === 'main')) {
      configService.acceptDefaultModelSelection(options.modelId, options.providerKey);
    }
    // A preference write or rollback can change its CAS revision. Re-read Main
    // rather than deriving a revision from the requested model or its outcome.
    if (typeof window.electron?.agents?.list === 'function') await agentService.loadAgents();
    return result;
  }

  async listModels(options?: { agentId?: string }): Promise<OpenClawModelsListResult> {
    if (!window.electron?.openclaw?.models?.list) {
      return { success: false, models: [], error: 'listModels API not available' };
    }
    return window.electron.openclaw.models.list(options).catch(error => ({
      success: false,
      models: [],
      error: error instanceof Error ? error.message : String(error),
    }));
  }

  async getRecentCwds(limit?: number): Promise<string[]> {
    if (!window.electron?.getRecentCwds) {
      return [];
    }
    return window.electron.getRecentCwds(limit);
  }

  clearSession(): void {
    this.latestLoadSessionRequestId += 1;
    store.dispatch(clearCurrentSession());
  }

  // Session Group methods
  async loadGroups(): Promise<void> {
    if (!window.electron?.sessionGroup?.list) return;
    const result = await window.electron.sessionGroup.list();
    if (result.success && result.groups) {
      store.dispatch(setGroups(result.groups));
    }
  }

  // Get subagent status for a session
  async getSubTaskStatus(
    sessionId?: string,
    forceRefresh = false,
  ): Promise<{
    subagents?: Array<{
      id: string;
      taskName: string;
      sessionKey: string;
      sessionId?: string;
      label: string;
      labelSource: 'taskName' | 'label' | 'task';
      status:
        'pending' | 'running' | 'done' | 'failed' | 'killed' | 'timeout' | 'blocked' | 'unknown';
      task?: string;
      runId?: string;
      model?: string;
      startedAt?: number;
      updatedAt?: number;
      endedAt?: number;
      runtimeMs?: number;
      runtimeSampledAt?: number;
      totalTokens?: number;
      progressSummary?: string;
      terminalSummary?: string;
      error?: string;
      lastActivity?: string;
      lastToolName?: string;
      toolUseCount?: number;
    }>;
  }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSubTaskStatus) {
      return { subagents: [] };
    }

    const result = forceRefresh
      ? await cowork.getSubTaskStatus(sessionId, true)
      : await cowork.getSubTaskStatus(sessionId);
    if (result.success) {
      return {
        subagents: result.subagents,
      };
    }
    return { subagents: [] };
  }

  async createGroup(input: CreateGroupInput): Promise<SessionGroup | null> {
    if (!window.electron?.sessionGroup?.create) return null;
    const result = await window.electron.sessionGroup.create(input);
    if (result.success && result.group) {
      store.dispatch(addGroup(result.group));
      return result.group;
    }
    return null;
  }

  async updateGroup(id: string, input: UpdateGroupInput): Promise<SessionGroup | null> {
    if (!window.electron?.sessionGroup?.update) return null;
    const result = await window.electron.sessionGroup.update(id, input);
    if (result.success && result.group) {
      store.dispatch(updateGroup({ id, updates: input }));
      return result.group;
    }
    return null;
  }

  async deleteGroup(id: string): Promise<boolean> {
    if (!window.electron?.sessionGroup?.delete) return false;
    const result = await window.electron.sessionGroup.delete(id);
    if (result.success) {
      store.dispatch(deleteGroupAction(id));
      return true;
    }
    return false;
  }

  async moveSessionToGroup(sessionId: string, groupId: string | null): Promise<boolean> {
    if (!window.electron?.sessionGroup?.moveSession) return false;
    const result = await window.electron.sessionGroup.moveSession(sessionId, groupId);
    if (result.success) {
      store.dispatch(moveSessionToGroup({ sessionId, groupId }));
      return true;
    }
    return false;
  }

  async reorderGroups(groupIds: string[]): Promise<boolean> {
    if (!window.electron?.sessionGroup?.reorder) return false;
    const result = await window.electron.sessionGroup.reorder(groupIds);
    return result.success;
  }

  destroy(): void {
    this.initializationGeneration += 1;
    this.summaryReads.clear();
    this.initializationTask = null;
    this.cleanupListeners();
    this.openClawStatusListeners.clear();
    this.initialized = false;
  }
}

export const coworkService = new CoworkService();
