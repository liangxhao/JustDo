import { randomUUID } from 'crypto';
import { BrowserWindow } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';

import { normalizeExecutionFailureCopy } from '../../../../plugins/extensions/runtime-services/contracts/execution-failure-copy';
import { normalizeSessionDisplayName } from '../../../../plugins/extensions/runtime-services/contracts/session-display-name';
import { createPropertyContext } from '../../../shared/app/propertyContext';
import type { DiagnosticGatewayInfo } from '../../../shared/cowork/diagnostics/sessionDiagnostics';
import { isKnownAutomaticRetryFailureCopy } from '../../../shared/openclaw/automaticErrorRetryDisplay';
import { OpenClawExtensionId } from '../../../shared/plugins/nativeIds';
import {
  assertFixedSessionExecutionEntry,
  assertFixedSessionPolicyOwner,
  assertUnboundSessionExecution,
  type PreparedSessionExecution,
  prepareSessionExecution,
} from '../../agents/sessionExecutionPreparation';
import { ensureProjectGitRepository } from '../../core/filesystem/projectGit';
import { t } from '../../core/i18n';
import {
  areWorkspacePathsEquivalent,
  CLIENT_TIMEOUT_GRACE_MS,
  LIFECYCLE_END_FALLBACK_MS,
  PendingTurnStart,
  RACE_RESOLUTION_MS,
  readActiveRunIds,
  RetainedSessionGoalMutation,
  RuntimeSessionSnapshot,
  SessionAbortResponse,
  SessionRuntimeStatus,
  STOP_COOLDOWN_MS,
  TITLE_SESSION_ID_POLL_INTERVAL_MS,
  TITLE_SESSION_ID_RESOLUTION_TIMEOUT_MS,
  TITLE_SESSION_ID_SNAPSHOT_INTERVAL_MS,
} from './runtimeAdapterSupport';
import * as runtimeGatewayConnection from './runtimeGatewayConnection';
import { type RuntimeGatewayConnectionContext } from './runtimeGatewayConnection';
import * as runtimeGatewayEvents from './runtimeGatewayEvents';
import { type RuntimeGatewayEventsContext } from './runtimeGatewayEvents';
import * as runtimeGoalOperations from './runtimeGoalOperations';
import { type RuntimeGoalOperationsContext } from './runtimeGoalOperations';
import * as runtimeHistory from './runtimeHistory';
import { type RuntimeHistoryContext } from './runtimeHistory';
import * as runtimePlanInteractions from './runtimePlanInteractions';
import {
  type AskUserBinding,
  type ExecutionSessionResolver,
  type RuntimePlanInteractionsContext,
} from './runtimePlanInteractions';
import * as runtimeSessionStatus from './runtimeSessionStatus';
import { type RuntimeSessionStatusContext } from './runtimeSessionStatus';
export { mergeGatewayHistoryPages } from './runtimeAdapterSupport';

import { parseBrowserAnnotationPrompt } from '../../../shared/browser/browserMessageContext';
import {
  type CoworkAttachmentPayload,
  toGatewayAttachment,
} from '../../../shared/cowork/attachments';
import { AutomaticErrorRetryPhase, type AutomaticErrorRetryPresentation } from '../../../shared/cowork/automaticErrorRetry';
import {
  type AskUserInteractionEnvelope,
  type AskUserRequest,
} from '../../../shared/cowork/interactions/askUserQuestion';
import { type CoworkInteractionEnvelope } from '../../../shared/cowork/interactions/interactions';
import {
  type CoworkPlanArtifactReference,
  type CoworkPlanHandoff,
} from '../../../shared/cowork/interactions/planHandoff';
import {
  type PlanModeInteractionEnvelope,
  type PlanModeRequest,
  type PlanModeState,
} from '../../../shared/cowork/interactions/planMode';
import { hasMessageInput } from '../../../shared/cowork/messageInput';
import {
  GoalExecutionIpc,
  GoalExecutionPhase,
  type GoalExecutionSnapshot,
  type GoalFeedbackPreparationResult,
  normalizeSessionGoal,
  type SessionGoal,
  SessionGoalIpc,
  type SessionGoalMutationOutcome,
  type SessionGoalMutationRequest,
  type SessionGoalMutationResult,
  SessionGoalStatus,
} from '../../../shared/cowork/sessionGoal';
import { readRunExecutionTiming } from '../../../shared/cowork/sessionRun';
import { isSourceGroupedSession } from '../../../shared/cowork/sessionSource';
import {
  parseGoalStartObjective,
  resolveSlashInput,
  SlashCommandBeforeSendHook,
} from '../../../shared/cowork/slashCommands';
import { type NormalizedAgentEvent, type NormalizedChatEvent } from '../../../shared/openclaw/agentEvent';
import { isChatSendStopReceipt } from '../../../shared/openclaw/chatSendReceipt';
import { isGatewayRequestOutcomeUnknown } from '../../../shared/openclaw/gatewayRequestOutcome';
import { isInternalManagedSubagentHandoffError } from '../../../shared/openclaw/internalRunError';
import {
  classifyAgentEvent,
  normalizeMessageSessionKey,
} from '../../../shared/openclaw/messageDomain';
import { normalizeModelRef, readModelRef } from '../../../shared/providers/modelRef';
import { matchesModelSelectionIdentity } from '../../../shared/providers/modelSelectionIdentity';
import {
  ApprovalDecision,
  type ApprovalDecision as ApprovalDecisionValue,
  ApprovalKind,
  type ApprovalRequest,
  ExecApprovalDecision,
  type ExecApprovalRequest,
  OpenClawApprovalIpc,
  type PermissionMode,
  type PluginApprovalRequest,
  toOpenClawSessionPermissionMode,
} from '../../../shared/security/approvals';
import type { ApprovedPlanArtifactStore } from '../../cowork/approvedPlans/approvedPlanArtifactStore';
import { coworkLog } from '../../cowork/coworkLogger';
import { type SessionTitleFetch, SessionTitleGenerator } from '../../cowork/sessionTitleGenerator';
import type { CoworkStore } from '../../data/coworkStore';
import { GoalContinuationCoordinator, type GoalLifecycleEvent } from '../../openclaw/goals/goalContinuationCoordinator';
import { GoalEventAdmission } from '../../openclaw/goals/goalEventAdmission';
import {
  type ExternalApprovalBinding,
  ExternalApprovalRouting,
  type ExternalPermissionPresenter,
} from '../../openclaw/permissions/externalApprovalRouting';
import {
  buildSessionExecApprovalFingerprint,
  SessionExecApprovalGrants,
} from '../../openclaw/permissions/sessionExecApprovalGrants';
import {
  OpenClawEngineManager,
  type OpenClawGatewayConnectionInfo,
} from '../../openclaw/runtime/openclawEngineManager';
import {
  buildManagedSessionKey,
  DEFAULT_MANAGED_AGENT_ID,
  isManagedSessionKey,
  parseManagedSessionKey,
} from '../../openclaw/sessions/openclawSessionKeys';
import {
  isNativeDashboardSessionKey,
  isVisibleNativeChildSession,
  readNativeSessionPermissionMode,
  readNativeSessionWorkspace,
} from '../../openclaw/sessions/visibleChildSession';
import { resolveRawApiConfig } from '../../providers/providerApiConfig';
import { isRecord } from '../gateway/helpers';
import {
  confirmPreparedManagedSessionModelSelection,
  pinPreparedManagedSessionModel,
  reconcilePreparedManagedSessionModel,
} from '../gateway/managedSessionModels';
import { admitNativeSend, notifyNativeAccepted, prepareNativeSendBinding } from '../gateway/nativeSendAdmission';
import { enqueueSessionModelOperation } from '../gateway/sessionModelOperations';
import { SessionRpc } from '../gateway/sessionRpc';
import { waitForSessionStorageReadiness } from '../gateway/sessionStoragePreparation';
import type {
  GatewayClientCtor,
  GatewayClientLike,
  GatewayEventFrame,
  GatewayResponseContext,
  NativeRunTerminalReceipt,
  SessionTurn,
} from '../gateway/types';
import type {
  CoworkGenerateTitleOptions,
  CoworkNativeSendBinding,
  CoworkPreparedSession,
  CoworkPrepareSessionOptions,
  CoworkRuntime,
  CoworkRuntimeEvents,
  CoworkRuntimeStatusOptions,
  CoworkStartOptions,
  CoworkStopOptions,
  GatewayRequestOptions,
} from '../types';
import type { AutomaticErrorRetryBinding, AutomaticErrorRetryWaitReceipt } from './automaticErrorRetry/coordinator';
import { hasObservedRetryTerminalFailure, isSessionReaderErrorHint, readNativeRetryFailureCode } from './automaticErrorRetry/failureCode';
import { AutomaticErrorRetryHost } from './automaticErrorRetry/host';
import { AUTOMATIC_ERROR_RETRY_SETTLEMENT_WAIT_MS, AutomaticErrorRetryLifecycle } from './automaticErrorRetry/lifecycle';
import { logSessionReaderRecovery } from './automaticErrorRetry/sessionReaderRecoveryLog';
import { ExecutionSuccessorClaims } from './executionSuccessorClaims';
import { type GatewaySubagent, listGatewaySubagents, SUBAGENT_STATUSES } from './subagentGateway';

type NativeWaitResult = {
  runId?: string;
  status?: string;
  startedAt?: number;
  endedAt?: number;
  providerStarted?: boolean;
  stopReason?: string;
  error?: string;
  pendingError?: boolean;
  yielded?: boolean;
  livenessState?: string;
  timeoutPhase?: string;
  terminalReceipt?: unknown;
};

function isFinishedWait(result: NativeWaitResult | undefined, runId: string): result is NativeWaitResult & { endedAt: number } {
  return result?.runId === runId && result.pendingError !== true &&
    (result.status === 'ok' || result.status === 'error' || result.status === 'timeout') &&
    typeof result.endedAt === 'number' && Number.isFinite(result.endedAt);
}

function isVerifiedPausedWait(result: NativeWaitResult): boolean {
  return result.yielded === true && result.status === 'ok' && !result.error && !result.timeoutPhase &&
    Number.isFinite(result.endedAt) && result.livenessState === 'paused' &&
    (result.stopReason === undefined || result.stopReason === 'end_turn');
}

export class OpenClawRuntimeAdapter extends EventEmitter implements CoworkRuntime {
  private readonly store: CoworkStore;
  private readonly engineManager: OpenClawEngineManager;

  // Per-session turn state (replaces 25+ scattered Maps)
  private readonly activeTurns = new Map<string, SessionTurn>();
  private readonly sessionIdBySessionKey = new Map<string, string>();
  private readonly sessionIdByRunId = new Map<string, string>();
  private readonly rootRunIdBySession = new Map<string, string>();
  private readonly pendingTurns = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void }
  >();
  private readonly pendingTurnStarts = new Map<string, PendingTurnStart>();
  private readonly stopSessionPromises = new Map<string, Promise<void>>();
  private readonly confirmationModeBySession = new Map<string, 'modal' | 'text'>();
  private readonly stoppedSessions = new Map<string, number>();
  private readonly manuallyStoppedSessions = new Set<string>();
  private readonly disconnectedSessionIds = new Set<string>();
  private readonly unknownSessionRuns = new Map<
    string,
    { runId: string; cancelled: boolean; onConfirmed?: () => void }
  >();
  private readonly disconnectedRecoveryPromises = new Map<string, Promise<void>>();
  private readonly terminalLifecycleSessionIds = new Set<string>();
  private readonly terminalLifecycleErrorSessionIds = new Set<string>();
  private readonly recentTerminalRunIds = new Map<string, number>();
  private readonly retiredRunBindings = new Map<
    string,
    Pick<
      SessionTurn,
      'sessionId' | 'runId' | 'sessionKey' | 'gatewaySessionId' | 'preparedIdentity' | 'lifecycleGeneration' | 'lastAgentSeq' | 'executionStart'
    > & {
      clientGeneration: number;
    }
  >();
  private readonly runTerminalReceipts = new Map<string, NativeRunTerminalReceipt>();
  private readonly compactionInFlightSessionIds = new Set<string>();
  private readonly sessionPreparationCounts = new Map<string, number>();
  private readonly unconfirmedSessionPreparationProcesses = new Map<string, number | undefined>();
  private readonly lifecycleEndFallbackTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // Gateway connection
  private gatewayClient: GatewayClientLike | null = null;
  private gatewayClientVersion: string | null = null;
  private diagnosticGatewayInfo: DiagnosticGatewayInfo | null = null;
  private gatewayClientEntryPath: string | null = null;
  private pendingGatewayClient: GatewayClientLike | null = null;
  private readonly intentionallyStoppedGatewayClients = new WeakSet<object>();
  private gatewayReadyPromise: Promise<void> | null = null;
  private gatewayClientInitLock: Promise<void> | null = null;
  private gatewayClientGeneration = 0;
  private readonly sessionActivityChecks = new Map<string, Set<symbol>>();
  private readonly targetedSessionStatusChecks = new Map<string, Set<symbol>>();
  private readonly targetedSessionStatusWarnings: RuntimeSessionStatusContext['targetedSessionStatusWarnings'] =
    new Map();
  private automationPermissionVerifiedGeneration = -1;
  private continuationPermissionPreparer: ((sessionId: string) => Promise<void>) | null = null;
  private gatewayStoppingIntentionally = false;
  private gatewayReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private gatewayReconnectAttempt = 0;
  private goalRecoveryGeneration: number | null = null;
  private goalRecoveryRequested = false;
  private goalRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly appStartedAtMs: number;
  private initialGatewayGoalRecoveryPending = true;
  private readonly goalIdsActivatedThisApp = new Set<string>();
  private readonly goalSessionsActivatingThisApp = new Set<string>();
  private readonly goalReplacementPromises = new Map<
    string,
    Promise<GoalFeedbackPreparationResult>
  >();
  private readonly goalMutationOperations = new Map<string, RetainedSessionGoalMutation>();

  // Tick watchdog
  private lastTickTimestamp = 0;
  private lastAgentActivityTimestamp = 0;
  private tickWatchdogTimer: ReturnType<typeof setInterval> | null = null;

  // Channel session sync
  private readonly latestTurnTokenBySession = new Map<string, number>();
  private readonly sessionExecApprovalGrants = new SessionExecApprovalGrants();
  private readonly approvalResolutionByKey = new Map<
    string,
    { client: GatewayClientLike; generation: number; promise: Promise<void> }
  >();
  private readonly externalApprovalRouting = new ExternalApprovalRouting(() => this.gatewayClient);
  private readonly planResolutionByRequestId = new Map<string, Promise<{ sessionId: string }>>();
  private approvalReconciliation: {
    generation: number;
    events: Array<{ channel: string; payload: Record<string, unknown> }>;
  } | null = null;
  private readonly pendingAskUserRequests = new Map<string, AskUserRequest>();
  private readonly pendingAskUserBindings = new Map<string, AskUserBinding>();
  private readonly askUserOriginRefresh: { revision: number; pending?: Promise<void> } = {
    revision: 0,
  };
  private executionSessionResolver?: ExecutionSessionResolver;
  private isNativeOnlyExecutionSource?: (nativePluginId: string) => boolean;
  setExecutionSessionResolver(
    resolver: ExecutionSessionResolver,
    nativeOnly?: (nativePluginId: string) => boolean,
  ): void {
    this.executionSessionResolver = resolver;
    this.isNativeOnlyExecutionSource = nativeOnly;
    void this.refreshExecutionSessionInteractions().catch((): void => undefined);
  }
  refreshExecutionSessionInteractions(metadataOnly = false): Promise<void> {
    return runtimePlanInteractions.refreshExecutionSessionInteractions.call(
      this.runtimePlanInteractionsContext,
      metadataOnly,
    );
  }
  private readonly pendingPlanModeRequests = new Map<string, PlanModeRequest>();
  private readonly terminalAskUserIds = new Set<string>();
  private readonly subagentStatusCache = new Map<string, runtimeSessionStatus.SubagentStatusSnapshot>();
  private readonly subagentStatusRefreshes = new Map<string, Promise<GatewaySubagent[]>>();
  private readonly subagentStatusGenerations = new Map<string, number>();
  private runtimeSessionSnapshot: (RuntimeSessionSnapshot & { expiresAt: number }) | null = null;
  private runtimeSessionSnapshotPromise: Promise<RuntimeSessionSnapshot> | null = null;
  private runtimeSessionSnapshotQueuedRefresh: RuntimeSessionStatusContext['runtimeSessionSnapshotQueuedRefresh'] =
    null;
  private runtimeSessionSnapshotGeneration = 0;
  private lastRuntimeStatusWarningAt = 0;
  private readonly sessionHistorySnapshots = new Map<
    string,
    { messages: unknown[]; deltaCursor: string }
  >();

  // Collaborators
  private sessionRpc!: SessionRpc;
  private titleGenerator!: SessionTitleGenerator;
  private readonly goalContinuationCoordinator: GoalContinuationCoordinator;
  private readonly automaticErrorRetryHost: AutomaticErrorRetryHost;
  private readonly automaticErrorRetryLifecycle: AutomaticErrorRetryLifecycle;
  private readonly externalRetryCancellations = new Map<string, () => void>();
  private readonly executionSuccessorClaims = new ExecutionSuccessorClaims();
  private readonly preparedNativeSessions = new Map<string, CoworkPreparedSession & {
    managedWorkspace?: {
      root: string;
      permissionMode: string;
      sandboxMode: 'off' | null;
      gatewayRevision: string;
      hasModelOverride: boolean;
    };
  }>();

  get agentTimeoutSeconds(): number {
    return this.store.getAgentRuntimeSettings().agent.runTimeoutSeconds;
  }

  constructor(
    store: CoworkStore,
    engineManager: OpenClawEngineManager,
    titleFetch?: SessionTitleFetch,
    private readonly approvedPlanArtifactStore?: Pick<
      ApprovedPlanArtifactStore,
      'publish' | 'readVerified'
    > &
      Partial<
        Pick<ApprovedPlanArtifactStore, 'cleanupStaleTemporaryFiles' | 'removeSessionArtifacts'>
      >,
  ) {
    super();
    this.store = store;
    this.engineManager = engineManager;
    const readAppStartedAtMs = (
      engineManager as OpenClawEngineManager & { getAppStartedAtMs?: () => number }
    ).getAppStartedAtMs;
    this.appStartedAtMs =
      typeof readAppStartedAtMs === 'function'
        ? readAppStartedAtMs.call(engineManager)
        : Date.now();
    this.goalContinuationCoordinator = new GoalContinuationCoordinator({
      getClient: () => this.gatewayClient,
      resolveSessionId: sessionKey => this.resolveSessionIdBySessionKey(sessionKey),
      resolveAgentId: sessionId => this.store.getSession(sessionId)?.agentId || 'main',
      getMaxContinuationTurns: () => this.store.getConfig().maxGoalContinuationTurns,
      claimSuccessor: (predecessorRunId, successorRunId) =>
        this.executionSuccessorClaims.claim(predecessorRunId, successorRunId),
      releaseSuccessor: (predecessorRunId, successorRunId) =>
        this.executionSuccessorClaims.release(predecessorRunId, successorRunId),
      isSuccessorCurrent: (predecessorRunId, successorRunId) =>
        this.executionSuccessorClaims.isCurrent(predecessorRunId, successorRunId),
      eventAdmission: new GoalEventAdmission(sessionId => this.activeTurns.get(sessionId)),
      onRunAccepted: (sessionId, sessionKey, runId, nativeSessionId, successor) => {
        if (this.terminalLifecycleSessionIds.has(sessionId)) {
          this.cleanupSessionTurn(sessionId);
        }
        this.stoppedSessions.delete(sessionId);
        this.ensureActiveTurn(sessionId, sessionKey, runId);
        const turn = this.activeTurns.get(sessionId);
        if (turn?.runId === runId) turn.gatewaySessionId = nativeSessionId;
        // Fence cancellation before sending, including the interval before an
        // ACK or any lifecycle event can establish native admission.
        this.registerUnknownSessionRun(sessionId, runId);
        if (successor?.predecessorRunId) {
          const predecessor = this.runTerminalReceipts.get(successor.predecessorRunId) ??
            this.automaticErrorRetryHost.coordinator.getSettledReceipt(successor.predecessorRunId);
          const previous = this.store.getActiveSessionRun?.(sessionId);
          if (predecessor && previous &&
            (previous.rootRunId ?? previous.clientTurnId) === predecessor.runId) {
            this.store.finishSessionRun(previous.id,
              predecessor.status === 'completed' ? 'completed' :
                predecessor.status === 'interrupted' ? 'aborted' : 'failed', predecessor.endedAt ?? Date.now());
          }
          if (!this.store.getActiveSessionRun?.(sessionId))
            this.store.beginSessionRun({ sessionId, clientTurnId: runId, startedAt: Date.now() });
          this.automaticErrorRetryHost.adoptBusinessRun(sessionId, successor.predecessorRunId,
            runId, nativeSessionId, successor.businessRetry);
        }
      },
      onRunConfirmed: (sessionId, runId) => {
        const pending = this.unknownSessionRuns.get(sessionId);
        if (this.activeTurns.get(sessionId)?.runId === runId && !pending?.cancelled) {
          try {
            const timing = this.store.getSessionRunByClientTurnId(runId);
            if (timing?.sessionId === sessionId && timing.state === 'running' &&
              timing.acceptedAt === undefined && (timing.rootRunId ?? timing.clientTurnId) === runId) {
              this.store.bindSessionRunRootRun(timing.id, runId);
            }
          } catch {
            coworkLog('WARN', 'OpenClawRuntime', 'Failed to record Goal run admission', { sessionId, runId });
          }
        }
        if (pending?.runId === runId && !pending.cancelled) {
          this.unknownSessionRuns.delete(sessionId);
          this.disconnectedSessionIds.delete(sessionId);
        }
      },
      onRunFailed: (sessionId, runId) => {
        if (this.activeTurns.get(sessionId)?.runId === runId) this.cleanupSessionTurn(sessionId);
        const timing = this.store.getSessionRunByClientTurnId(runId);
        if (timing?.sessionId === sessionId && timing.state === 'running' &&
          (timing.rootRunId ?? timing.clientTurnId) === runId) {
          this.store.finishSessionRun(timing.id, 'failed', Date.now());
        }
      },
      onRunUnknown: (sessionId, runId) => {
        this.registerUnknownSessionRun(sessionId, runId);
        void this.reconcileDisconnectedTurn(sessionId);
      },
      onSnapshot: snapshot => {
        if (
          snapshot.phase === GoalExecutionPhase.AwaitingConfirmation ||
          snapshot.phase === GoalExecutionPhase.AwaitingInput ||
          snapshot.phase === GoalExecutionPhase.Stopped
        ) {
          if (snapshot.identityPending === false) {
            this.store.setGoalExecutionSnapshot?.(snapshot);
          } else {
            this.store.setGoalExecutionSnapshot?.({ ...snapshot, identityPending: true });
            void this.persistTerminalGoalSnapshot(snapshot);
          }
        } else if (
          snapshot.phase === GoalExecutionPhase.Running ||
          snapshot.phase === GoalExecutionPhase.Continuing ||
          snapshot.phase === GoalExecutionPhase.Retrying ||
          snapshot.phase === GoalExecutionPhase.Waiting
        ) {
          this.store.clearGoalExecutionSnapshot?.(snapshot.sessionId);
        }
        this.broadcastGoalExecution(snapshot);
      },
      prepareSessionForContinuation: async sessionId => {
        if (this.continuationPermissionPreparer) {
          await this.continuationPermissionPreparer(sessionId);
          return;
        }
        await this.prepareSession(sessionId);
      },
      waitBeforeAutomaticContinuation: () => new Promise(resolve => setTimeout(resolve, 1_600)),
    });

    this.automaticErrorRetryHost = new AutomaticErrorRetryHost({
      store: this.store,
      successorClaims: this.executionSuccessorClaims,
      getClient: () => this.gatewayClient,
      getGeneration: () => this.gatewayClientGeneration,
      sessionKey: sessionId => this.toSessionKey(sessionId),
      isBlocked: sessionId => this.stoppedSessions.has(sessionId) ||
        this.stopSessionPromises.has(sessionId) || !this.store.getSession(sessionId),
      prepare: async sessionId => {
        if (this.continuationPermissionPreparer) await this.continuationPermissionPreparer(sessionId);
        else await this.prepareSession(sessionId);
      },
      beforeSuccessor: (sessionId, predecessorRunId) => {
        const current = this.activeTurns.get(sessionId);
        if (current && current.runId !== predecessorRunId)
          throw Object.assign(new Error('A newer execution owns this conversation.'), { requestSent: false });
        if (current) this.cleanupSessionTurn(sessionId);
        this.resolveTurn(sessionId);
      },
      beginRun: (sessionId, binding, runId) => {
        this.ensureActiveTurn(sessionId, binding.sessionKey, runId);
        const turn = this.activeTurns.get(sessionId);
        if (turn?.runId === runId) turn.gatewaySessionId = binding.nativeSessionId;
        this.registerUnknownSessionRun(sessionId, runId);
      },
      confirmed: (sessionId, runId) => {
        const pending = this.unknownSessionRuns.get(sessionId);
        if (pending?.runId === runId && !pending.cancelled) this.unknownSessionRuns.delete(sessionId);
        const timing = this.store.getSessionRunByClientTurnId(runId);
        if (timing?.state === 'running') this.store.bindSessionRunRootRun(timing.id, runId);
        this.automaticErrorRetryLifecycle.confirmSuccessor(runId);
      },
      finalResponseObserved: (sessionId, runId) => {
        if (!this.getRunTerminalReceipt(runId)) void this.performDisconnectedTurnRecovery(sessionId, runId);
      },
      rejected: (sessionId, runId, predecessor) => {
        if (this.activeTurns.get(sessionId)?.runId === runId) this.cleanupSessionTurn(sessionId);
        this.goalContinuationCoordinator.rollbackTechnicalRun(sessionId, predecessor, runId);
      },
      unknown: (sessionId, runId) => {
        const activeRunId = this.activeTurns.get(sessionId)?.runId;
        const retired = this.retiredRunBindings.get(runId);
        const latest = this.automaticErrorRetryHost.coordinator.getPresentation(sessionId)?.runs.at(-1);
        const retiredSuccessor = !activeRunId && retired?.clientGeneration === this.gatewayClientGeneration &&
          latest?.runId === runId && latest.attempt > 0 && retired.sessionKey === latest.sessionKey &&
          retired.gatewaySessionId === latest.nativeSessionId;
        if (activeRunId !== runId && this.unknownSessionRuns.get(sessionId)?.runId !== runId && !retiredSuccessor) return;
        this.registerUnknownSessionRun(sessionId, runId);
        void this.reconcileDisconnectedTurn(sessionId);
      },
      adoptTechnicalRun: (sessionId, predecessor, runId, nativeSessionId, currentPredecessorWithoutGoal) => {
        const metadata = this.automaticErrorRetryHost.coordinator.getRunMetadata(predecessor);
        return this.goalContinuationCoordinator.adoptTechnicalRun(sessionId, predecessor, runId,
          nativeSessionId, metadata?.lifecycleRevision, currentPredecessorWithoutGoal);
      },
      unclaimed: receipt => this.automaticErrorRetryLifecycle.onUnclaimedSettled(receipt),
      isResponseError: error => this.captureGatewayResponseContext()?.isResponseError(error) === true,
      onPresentation: presentation => this.automaticErrorRetryLifecycle.onPresentation(presentation),
    });
    this.automaticErrorRetryLifecycle = new AutomaticErrorRetryLifecycle({
      coordinator: this.automaticErrorRetryHost.coordinator,
      resolveSessionId: sessionKey => this.resolveSessionIdBySessionKey(sessionKey),
      isConnectionCurrent: ({ client, generation }) =>
        this.gatewayClient === client && this.gatewayClientGeneration === generation,
      handleGoalLifecycle: event => { void this.goalContinuationCoordinator.handleLifecycle(event); },
      reconcileGoalTerminal: event => this.goalContinuationCoordinator.reconcileSettledRun(event),
      emitError: (sessionId, error) => { this.emit('error', sessionId, error); },
    });

    this.titleGenerator = new SessionTitleGenerator({
      resolveApiConfig: () => resolveRawApiConfig(),
      fetch: titleFetch,
    });
    this.sessionRpc = new SessionRpc({
      getGatewayClient: () => this.gatewayClient,
      store: this.store,
      resolveSessionKey: (sessionId, agentId) => this.toSessionKey(sessionId, agentId),
    });
  }

  // ─── Session Lifecycle ──────────────────────────────────────────────────

  override on<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.on(event, listener);
  }

  override off<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.off(event, listener);
  }

  async startSession(
    sessionId: string,
    prompt: string,
    options: CoworkStartOptions = {},
  ): Promise<void> {
    await this.runTurn(sessionId, prompt, {
      initialModelRef: options.initialModelRef,
      expectedInitialSessionId: options.expectedInitialSessionId,
      skillIds: options.skillIds,
      confirmationMode: options.confirmationMode,
      attachments: options.attachments,
      agentId: options.agentId,
      workspaceRoot: options.workspaceRoot,
      clientTurnId: options.clientTurnId,
      interpretSlashCommands: options.interpretSlashCommands,
      automaticErrorRetry: options.automaticErrorRetry,
      automaticErrorRetryOwner: options.automaticErrorRetryOwner,
      beforeNativeSend: options.beforeNativeSend,
      finalSyncAdmission: options.finalSyncAdmission,
      onNativeAccepted: options.onNativeAccepted,
      onNativeSendAbandoned: options.onNativeSendAbandoned,
      planMode: options.planMode,
      allowDefaultPlanModeOff: options.allowDefaultPlanModeOff,
      untrustedContext: options.untrustedContext,
      onAccepted: options.onAccepted,
      dispatchChatSend: options.dispatchChatSend,
    });
  }

  async prepareSession(
    sessionId: string,
    options: CoworkPrepareSessionOptions = {},
  ): Promise<CoworkPreparedSession> {
    return this.withSessionPreparation(sessionId, async () => {
      const session = this.store.getSession(sessionId);
      if (!session) throw new Error(`Session ${sessionId} not found`);

      const agentId = options.agentId || session.agentId || DEFAULT_MANAGED_AGENT_ID;
      const sessionKey = session.nativeSessionKey || this.toSessionKey(sessionId, agentId);
      const prepare = () => this.prepareSessionWorkspace(sessionId, sessionKey, options).catch(error => {
        if (error instanceof Error && /^agentExecution[A-Z]/u.test(error.message)) {
          throw Object.assign(new Error(t(error.message)), { code: error.message, requestSent: false });
        }
        throw error;
      });
      // Include model-queue waits: their captured workspace can already be stale.
      return options.modelRef ? enqueueSessionModelOperation(sessionKey, prepare) : prepare();
    });
  }

  isSessionPreparing(sessionId: string): boolean {
    return (this.sessionPreparationCounts.get(sessionId) ?? 0) > 0;
  }

  hasUnconfirmedSessionPreparation(sessionId: string): boolean {
    if (!this.unconfirmedSessionPreparationProcesses.has(sessionId)) return false;
    if (this.unconfirmedSessionPreparationProcesses.get(sessionId) ===
      this.engineManager.getGatewayProcessGeneration?.()) return true;
    this.unconfirmedSessionPreparationProcesses.delete(sessionId);
    return false;
  }

  private async withSessionPreparation<T>(sessionId: string, prepare: () => Promise<T>): Promise<T> {
    this.sessionPreparationCounts.set(sessionId, (this.sessionPreparationCounts.get(sessionId) ?? 0) + 1);
    try {
      return await prepare();
    } finally {
      const remaining = (this.sessionPreparationCounts.get(sessionId) ?? 1) - 1;
      if (remaining) this.sessionPreparationCounts.set(sessionId, remaining);
      else this.sessionPreparationCounts.delete(sessionId);
    }
  }

  setContinuationPermissionPreparer(preparer: ((sessionId: string) => Promise<void>) | null): void {
    this.continuationPermissionPreparer = preparer;
  }

  private async prepareSessionKey(
    sessionId: string,
    sessionKey: string,
    options: CoworkPrepareSessionOptions = {},
  ): Promise<CoworkPreparedSession> {
    return this.withSessionPreparation(sessionId, () =>
      this.prepareSessionWorkspace(sessionId, sessionKey, options));
  }

  private async prepareSessionWorkspace(
    sessionId: string,
    sessionKey: string,
    options: CoworkPrepareSessionOptions = {},
  ): Promise<CoworkPreparedSession> {
    let session = this.store.getSession(sessionId);
    const adoptedDefaults =
      !!session?.historyBinding && this.store.applyHistorySessionDefaults?.(sessionId);
    if (adoptedDefaults) session = this.store.getSession(sessionId);
    if (!session) throw new Error(`Session ${sessionId} not found`);
    if (session.branchCreationPending && !options.pendingBranchPreparation) {
      throw new Error(t('coworkBranchCreationPending'));
    }

    const workspaceRoot = (options.workspaceRoot || session.cwd).trim();
    if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) {
      throw new Error('The session workspace must be an absolute path.');
    }
    if (session.historyBinding && !fs.existsSync(workspaceRoot)) {
      throw new Error(
        'The historical workspace is unavailable. Select an existing folder before continuing.',
      );
    }
    const permissionMode: PermissionMode = adoptedDefaults
      ? session.permissionMode
      : (options.permissionMode ?? session.permissionMode);
    const nativePermissionMode = toOpenClawSessionPermissionMode(permissionMode);
    const originalSessionAgentId = session.agentId;
    const originalSessionCwd = session.cwd;
    const originalSessionPermissionMode = session.permissionMode;
    const originalExecutionMode = session.executionMode;
    const originalExternal = JSON.stringify(session.external);
    const originalNativeSessionKey = session.nativeSessionKey;
    const originalNativeParentSessionId = session.nativeParentSessionId;
    const originalBindingKey = session.historyBinding?.sessionKey;
    const originalBindingSessionId = session.historyBinding?.nativeSessionId;
    const originalBranchCreationPending = session.branchCreationPending;

    options.signal?.throwIfAborted();
    await this.ensureGatewayClientReady();
    options.signal?.throwIfAborted();
    const initialModelClient = this.requireGatewayClient();
    const initialModelConnectionGeneration = this.gatewayClientGeneration;
    let executionPreparation: PreparedSessionExecution | null = null;
    const isInitialModelContextCurrent = () => {
      const current = this.store.getSession(sessionId);
      return (
        !options.signal?.aborted &&
        this.gatewayClient === initialModelClient &&
        this.gatewayClientGeneration === initialModelConnectionGeneration &&
        !!current &&
        current.agentId === originalSessionAgentId &&
        current.cwd === originalSessionCwd &&
        current.permissionMode === originalSessionPermissionMode &&
        current.executionMode === originalExecutionMode && JSON.stringify(current.external) === originalExternal &&
        current.nativeSessionKey === originalNativeSessionKey &&
        current.nativeParentSessionId === originalNativeParentSessionId &&
        current.historyBinding?.sessionKey === originalBindingKey &&
        current.historyBinding?.nativeSessionId === originalBindingSessionId &&
        current.branchCreationPending === originalBranchCreationPending &&
        (!executionPreparation || executionPreparation.isCurrent())
      );
    };
    const assertPreparationCurrent = () => {
      options.signal?.throwIfAborted();
      if (!isInitialModelContextCurrent()) throw new Error(t('sessionModelPreparationChanged'));
    };
    assertPreparationCurrent();
    executionPreparation = await prepareSessionExecution({
      store: this.store, session, sessionKey, permissionMode, modelRef: options.modelRef,
      requiredUseCase: options.requiredUseCase,
      request: (method, params, requestOptions) => requestOptions
        ? initialModelClient.request(method, params, requestOptions)
        : initialModelClient.request(method, params),
      assertCurrent: assertPreparationCurrent,
      readExistingSession: () => waitForSessionStorageReadiness({
        client: initialModelClient, sessionKey, agentId: session.agentId,
        isCurrent: isInitialModelContextCurrent, signal: options.signal,
      }),
    });
    assertPreparationCurrent();
    if (executionPreparation) {
      options = { ...options, modelRef: executionPreparation.modelRef };
      const entry = executionPreparation.existingEntry;
      if (options.expectedSessionId && entry?.sessionId !== options.expectedSessionId)
        throw new Error('agentExecutionBindingConflict');
      if (entry) {
        this.assertPreparedSessionEntry(entry, nativePermissionMode, workspaceRoot);
        await ensureProjectGitRepository(workspaceRoot);
        assertPreparationCurrent();
        if (session.modelRef !== executionPreparation.modelRef)
          this.store.updateSession(sessionId, { modelRef: executionPreparation.modelRef });
        this.rememberSessionKey(sessionId, sessionKey);
        const prepared = {
          sessionKey, gatewaySessionId: entry.sessionId as string,
          ...(typeof entry.lifecycleRevision === 'string' ? { lifecycleRevision: entry.lifecycleRevision } : {}),
        };
        this.preparedNativeSessions.set(sessionId, prepared);
        return prepared;
      }
    }
    const pinInitialModel = (gatewaySessionId: string) => pinPreparedManagedSessionModel({
      client: initialModelClient,
      isCurrentConnection: isInitialModelContextCurrent,
      sessionKey,
      gatewaySessionId,
      modelRef: options.modelRef!,
      persistModelRef: modelRef => this.store.updateSession(sessionId, { modelRef }),
    });
    if (session.historyBinding && options.expectedSessionId &&
      options.expectedSessionId !== session.historyBinding.nativeSessionId)
      throw new Error('The prepared historical conversation identity does not match its binding.');
    if (options.expectedSessionId) {
      const client = this.requireGatewayClient();
      const generation = this.gatewayClientGeneration;
      const { session: entry } = await client.request<{
        session?: Record<string, unknown>;
      }>('sessions.describe', { key: sessionKey, agentId: session.agentId });
      assertPreparationCurrent();
      if (
        this.gatewayClient !== client ||
        this.gatewayClientGeneration !== generation ||
        entry?.sessionId !== options.expectedSessionId
      )
        throw new Error('The prepared App conversation identity changed.');
      if (!executionPreparation) assertUnboundSessionExecution(entry);
      this.assertPreparedSessionEntry(entry, nativePermissionMode, workspaceRoot);
      if (options.modelRef) await pinInitialModel(options.expectedSessionId);
      else if (typeof entry.modelOverride === 'string' && entry.modelOverride.trim()) {
        const configGeneration = this.engineManager.getGatewayConfigReloadGeneration();
        await reconcilePreparedManagedSessionModel({
          client,
          isCurrentConnection: () =>
            isInitialModelContextCurrent() &&
            this.gatewayClient === client &&
            this.gatewayClientGeneration === generation &&
            this.engineManager.getGatewayConfigReloadGeneration() === configGeneration,
          sessionKey,
          gatewaySessionId: options.expectedSessionId,
          agentId: options.agentId || session.agentId || DEFAULT_MANAGED_AGENT_ID,
          getPersistedModelRef: () => this.store.getSession(sessionId)?.modelRef,
          persistModelRef: modelRef => this.store.updateSession(sessionId, { modelRef }),
        });
      }
      assertPreparationCurrent();
      await ensureProjectGitRepository(workspaceRoot);
      assertPreparationCurrent();
      if (options.modelRef && !isInitialModelContextCurrent())
        throw new Error(t('sessionModelPreparationChanged'));
      this.rememberSessionKey(sessionId, sessionKey);
      const prepared = {
        sessionKey, gatewaySessionId: options.expectedSessionId,
        ...(typeof entry.lifecycleRevision === 'string' ? { lifecycleRevision: entry.lifecycleRevision } : {}),
      };
      this.preparedNativeSessions.set(sessionId, prepared);
      return prepared;
    }
    if (session.nativeSessionKey && !session.historyBinding) {
      if (sessionKey !== session.nativeSessionKey) {
        throw new Error('The native session key does not match its persisted binding.');
      }
      const described = await this.requireGatewayClient().request<{
        session?: Record<string, unknown> | null;
      }>('sessions.describe', { key: sessionKey });
      assertPreparationCurrent();
      const entry = described.session;
      if (!executionPreparation) assertUnboundSessionExecution(entry);
      const nativeRoot = entry && readNativeSessionWorkspace(entry);
      const worktreeId = (entry?.worktree as { id?: unknown } | null | undefined)?.id;
      const isWorktree = entry?.worktree != null;
      const lifecycleRevision = entry?.lifecycleRevision;
      const parent = !isWorktree && originalNativeParentSessionId
        ? this.store.getSession(originalNativeParentSessionId)
        : null;
      const parentKey = parent && (
        parent.nativeSessionKey || parent.external?.sessionKey || this.toSessionKey(parent.id, parent.agentId)
      );
      const hasExpectedBinding = isWorktree
        ? typeof worktreeId === 'string' && worktreeId.length > 0
        : !!entry && !!parentKey && entry.key === sessionKey && entry.parentSessionKey === parentKey &&
          isVisibleNativeChildSession(entry, session.agentId) &&
          readNativeSessionPermissionMode(entry.permissionMode) !== undefined;
      if (
        typeof entry?.sessionId !== 'string' ||
        !entry.sessionId.trim() ||
        !hasExpectedBinding ||
        typeof nativeRoot !== 'string' ||
        !path.isAbsolute(nativeRoot) ||
        !areWorkspacePathsEquivalent(nativeRoot, workspaceRoot)
      ) {
        throw new Error(t('nativeBoundSessionUnavailable'));
      }
      if (entry.permissionMode !== nativePermissionMode) {
        const patched = await this.requireGatewayClient().request<{
          key?: unknown;
          entry?: Record<string, unknown>;
        }>('sessions.patch', {
          key: sessionKey,
          permissionMode: nativePermissionMode,
          expectedSessionId: entry.sessionId,
          expectedPermissionMode: entry.permissionMode ?? null,
          ...(typeof lifecycleRevision === 'string' ? { expectedLifecycleRevision: lifecycleRevision } : {}),
        });
        assertPreparationCurrent();
        if (!executionPreparation) assertUnboundSessionExecution(patched.entry);
        const patchedWorktreeId = (patched.entry?.worktree as { id?: unknown } | null | undefined)
          ?.id;
        if (
          patched.key !== sessionKey ||
          patched.entry?.sessionId !== entry.sessionId ||
          (typeof lifecycleRevision === 'string' && patched.entry.lifecycleRevision !== lifecycleRevision) ||
          patchedWorktreeId !== worktreeId ||
          (entry.worktree == null && patched.entry.worktree != null)
        ) {
          throw new Error(t('nativeBoundSessionPermissionIdentityChanged'));
        }
        this.assertPreparedSessionEntry(
          { ...patched.entry, sessionRoot: readNativeSessionWorkspace(patched.entry) },
          nativePermissionMode,
          workspaceRoot,
        );
      }
      if (options.modelRef) await pinInitialModel(entry.sessionId);
      assertPreparationCurrent();
      this.rememberSessionKey(sessionId, sessionKey);
      const prepared = {
        sessionKey, gatewaySessionId: entry.sessionId,
        ...(typeof lifecycleRevision === 'string' ? { lifecycleRevision } : {}),
      };
      this.preparedNativeSessions.set(sessionId, prepared);
      return prepared;
    }
    const client = this.requireGatewayClient();
    const generation = this.gatewayClientGeneration;
    const previous = this.preparedNativeSessions.get(sessionId);
    const gatewayRevision = this.engineManager.getGatewaySessionPreparationRevision?.();
    const describedEntry = executionPreparation ? null : await waitForSessionStorageReadiness({
      client,
      sessionKey,
      agentId: session.historyBinding ? session.agentId : options.agentId || session.agentId || DEFAULT_MANAGED_AGENT_ID,
      isCurrent: isInitialModelContextCurrent,
      signal: options.signal,
    });
    assertPreparationCurrent();
    if (!executionPreparation) assertUnboundSessionExecution(describedEntry);
    if (session.historyBinding && (session.historyBinding.sessionKey !== sessionKey ||
      describedEntry?.sessionId !== session.historyBinding.nativeSessionId)) {
      throw new Error('The imported conversation identity changed. No replacement conversation was created.');
    }
    const managedRoot =
      !session.external && !session.historyBinding && !session.nativeParentSessionId &&
      sessionKey === buildManagedSessionKey(session.id, session.agentId);
    const reconcileModel = (
      gatewaySessionId: string, expectedLifecycleRevision?: string, isWorkspaceCurrent?: () => boolean,
    ) => {
      const configGeneration = this.engineManager.getGatewayConfigReloadGeneration();
      return reconcilePreparedManagedSessionModel({
        client,
        isCurrentConnection: () => isInitialModelContextCurrent() &&
          this.engineManager.getGatewayConfigReloadGeneration() === configGeneration &&
          (isWorkspaceCurrent?.() ?? true),
        sessionKey,
        gatewaySessionId,
        expectedLifecycleRevision,
        agentId: options.agentId || session.agentId || DEFAULT_MANAGED_AGENT_ID,
        getPersistedModelRef: () => this.store.getSession(sessionId)?.modelRef,
        persistModelRef: modelRef => this.store.updateSession(sessionId, { modelRef }),
      });
    };
    const isWorkspacePreparationCurrent = () =>
      this.preparedNativeSessions.get(sessionId) === previous &&
      this.sessionPreparationCounts.get(sessionId) === 1 &&
      !this.hasUnconfirmedSessionPreparation(sessionId);
    const canReuse = () => isWorkspacePreparationCurrent() &&
      this.engineManager.getGatewaySessionPreparationRevision?.() === gatewayRevision;
    let projectGitPrepared = false;
    if (managedRoot && !options.modelRef && !session.branchCreationPending &&
      gatewayRevision !== undefined && previous?.managedWorkspace?.gatewayRevision === gatewayRevision &&
      previous.managedWorkspace.permissionMode === nativePermissionMode &&
      previous.sessionKey === sessionKey && previous.lifecycleRevision &&
      describedEntry?.sessionId === previous.gatewaySessionId &&
      describedEntry.lifecycleRevision === previous.lifecycleRevision &&
      describedEntry.sandboxMode === (previous.managedWorkspace.sandboxMode ?? undefined) &&
      !(previous.managedWorkspace.hasModelOverride && describedEntry.modelOverrideSource === null) &&
      canReuse() && this.hasPreparedManagedWorkspace(
        describedEntry, nativePermissionMode, workspaceRoot, previous.managedWorkspace.root,
      )) {
      const hasModelOverride = describedEntry.modelOverrideSource === 'user' || describedEntry.modelOverrideSource === 'auto';
      if (hasModelOverride) {
        await reconcileModel(previous.gatewaySessionId, previous.lifecycleRevision, canReuse);
        assertPreparationCurrent();
      }
      await ensureProjectGitRepository(workspaceRoot);
      projectGitPrepared = true;
      assertPreparationCurrent();
      if (canReuse()) {
        this.rememberSessionKey(sessionId, sessionKey);
        return {
          sessionKey, gatewaySessionId: previous.gatewaySessionId,
          lifecycleRevision: previous.lifecycleRevision,
        };
      }
      if (hasModelOverride || !isWorkspacePreparationCurrent())
        throw new Error(t('sessionModelPreparationChanged'));
    }
    const preparationProcessGeneration = this.engineManager.getGatewayProcessGeneration?.();
    const displayName = managedRoot
      ? normalizeSessionDisplayName(this.store.getSession(session.id)?.title)
      : undefined;
    executionPreparation?.markCreationUnknown();
    const result = await client.request<{
      ok?: unknown;
      key?: unknown;
      sessionId?: unknown;
      runError?: unknown;
      resolved?: unknown;
      entry?: Record<string, unknown>;
    }>('sessions.create', {
      key: sessionKey,
      cwd: workspaceRoot,
      permissionMode: nativePermissionMode,
      ...(displayName ? { displayName } : {}),
      ...(options.modelRef ? { model: options.modelRef } : {}),
      ...(executionPreparation ? { agentRuntime: executionPreparation.runtimeId } : {}),
    }).catch(error => {
      // A transport timeout does not retire a dispatched native root mutation.
      // A later WS connection or successful prepare cannot prove it has ended.
      if (isGatewayRequestOutcomeUnknown(error) &&
        preparationProcessGeneration === this.engineManager.getGatewayProcessGeneration?.())
        this.unconfirmedSessionPreparationProcesses.set(sessionId, preparationProcessGeneration);
      throw error;
    });
    assertPreparationCurrent();
    const entry = result?.entry;
    const gatewaySessionId = typeof result?.sessionId === 'string'
      ? result.sessionId.trim()
      : typeof entry?.sessionId === 'string'
        ? entry.sessionId.trim()
        : '';
    if (!result || !gatewaySessionId) {
      throw new Error('OpenClaw sessions.create returned no sessionId.');
    }
    if (!executionPreparation) assertUnboundSessionExecution(entry);
    if (
      session.historyBinding &&
      (gatewaySessionId !== session.historyBinding.nativeSessionId ||
        this.gatewayClient !== client ||
        this.gatewayClientGeneration !== generation)
    )
      throw new Error('The imported conversation changed during preparation.');
    this.assertPreparedSessionEntry(entry, nativePermissionMode, workspaceRoot);
    if (executionPreparation) {
      const modelRef = confirmPreparedManagedSessionModelSelection(
        result, sessionKey, gatewaySessionId, executionPreparation.modelRef,
      );
      executionPreparation.confirm(result);
      this.store.updateSession(sessionId, { modelRef });
    } else if (options.modelRef) {
      if (!isInitialModelContextCurrent()) throw new Error(t('sessionModelPreparationChanged'));
      this.store.updateSession(sessionId, {
        modelRef: confirmPreparedManagedSessionModelSelection(
          result,
          sessionKey,
          gatewaySessionId,
          options.modelRef,
        ),
      });
    } else if (typeof entry?.modelOverride === 'string' && entry.modelOverride.trim()) {
      if (result.key !== sessionKey || entry.sessionId !== gatewaySessionId) {
        throw new Error(t('sessionModelIdentityChanged'));
      }
      await reconcileModel(gatewaySessionId);
    }
    assertPreparationCurrent();
    if (!projectGitPrepared) await ensureProjectGitRepository(workspaceRoot);
    assertPreparationCurrent();
    if (options.modelRef && !isInitialModelContextCurrent())
      throw new Error(t('sessionModelPreparationChanged'));

    this.rememberSessionKey(sessionId, sessionKey);
    const prepared = {
      sessionKey, gatewaySessionId,
      ...(typeof entry?.lifecycleRevision === 'string' ? { lifecycleRevision: entry.lifecycleRevision } : {}),
    };
    // Retain the directory validated by an ordinary operator create. Delegated
    // sandboxed sessions can require additional native containment checks.
    const managedWorkspace = managedRoot && gatewayRevision !== undefined &&
      this.engineManager.getGatewaySessionPreparationRevision?.() === gatewayRevision &&
      result.key === sessionKey && entry?.sessionId === gatewaySessionId &&
      entry.createdVia === 'operator' && entry.sandbox == null && typeof entry.sessionRoot === 'string' &&
      (entry.sandboxMode === undefined || entry.sandboxMode === 'off')
      ? {
          root: entry.sessionRoot,
          permissionMode: nativePermissionMode,
          sandboxMode: entry.sandboxMode === 'off' ? 'off' as const : null,
          gatewayRevision,
          hasModelOverride: typeof entry.modelOverride === 'string' && Boolean(entry.modelOverride.trim()),
        }
      : undefined;
    this.preparedNativeSessions.set(sessionId, { ...prepared, managedWorkspace });
    // An absent Plan Mode namespace is disabled. An existing row or stored state
    // still needs the explicit write, which also clears pending review state.
    if (options.allowDefaultPlanModeOff && managedRoot && describedEntry === null &&
      result.ok === true && result.runError === undefined &&
      result.key === sessionKey && result.sessionId === gatewaySessionId &&
      entry?.sessionId === gatewaySessionId && prepared.lifecycleRevision &&
      entry.createdVia === 'operator' && entry.planMode === undefined &&
      (entry.pluginExtensions === undefined || (isRecord(entry.pluginExtensions) &&
        !Object.hasOwn(entry.pluginExtensions, OpenClawExtensionId.PLAN_MODE)))) {
      return { ...prepared, defaultPlanModeOffGeneration: generation };
    }
    return prepared;
  }

  private hasPreparedManagedWorkspace(
    entry: Record<string, unknown>, permissionMode: string, workspaceRoot: string, preparedRoot: string,
  ): boolean {
    if (entry.permissionMode !== permissionMode || entry.permissionModePending !== false ||
      entry.sessionRoot !== preparedRoot || entry.spawnedCwd !== preparedRoot ||
      entry.archived !== false || entry.worktree != null || entry.repositoryWorkspaceId != null ||
      entry.execNode != null || entry.execCwd != null || entry.spawnedWorkspaceDir != null ||
      (entry.modelOverrideSource !== null && entry.modelOverrideSource !== 'user' &&
        entry.modelOverrideSource !== 'auto')) return false;
    // A create with cwd validates and sets both native paths, even on a reused key.
    try {
      const cwd = fs.realpathSync(workspaceRoot);
      return cwd === preparedRoot && fs.statSync(cwd).isDirectory();
    } catch {
      return false;
    }
  }

  private assertPreparedSessionEntry(
    entry: Record<string, unknown> | undefined,
    permissionMode: string,
    workspaceRoot: string,
    expectedModelRef?: string,
  ): void {
    if (entry?.permissionMode !== permissionMode) {
      throw new Error('OpenClaw did not persist the requested session permission mode.');
    }
    if (
      typeof entry.sessionRoot !== 'string' ||
      !areWorkspacePathsEquivalent(entry.sessionRoot, workspaceRoot)
    ) {
      throw new Error('OpenClaw did not persist the requested session workspace boundary.');
    }
    if (!expectedModelRef) return;
    const persistedModelRef =
      normalizeModelRef(entry.modelOverride, entry.providerOverride) ?? readModelRef(entry);
    if (persistedModelRef !== expectedModelRef) {
      throw new Error('OpenClaw did not persist the requested session model.');
    }
  }

  async stopSession(sessionId: string, options: CoworkStopOptions = {}): Promise<void> {
    this.cancelAutomaticErrorRetry(sessionId);
    const existing = this.stopSessionPromises.get(sessionId);
    if (existing) return existing;
    // Capture identity before cancellation mutates or removes the active turn.
    const nativeRunId =
      this.activeTurns.get(sessionId)?.runId || this.unknownSessionRuns.get(sessionId)?.runId;
    const diagnostic = {
      sessionId,
      nativeRunId,
      userInitiated: options.diagnosticUserInitiated === true,
    };
    this.emitDiagnostic('diagnosticCancellation', { ...diagnostic, phase: 'requested' });
    const stopping = this.stopSessionInternal(sessionId, options, true);
    this.stopSessionPromises.set(sessionId, stopping);
    try {
      await stopping;
      this.emitDiagnostic('diagnosticCancellation', { ...diagnostic, phase: 'acknowledged' });
    } catch (error) {
      this.emitDiagnostic('diagnosticCancellation', { ...diagnostic, phase: 'failed' });
      throw error;
    } finally {
      if (this.stopSessionPromises.get(sessionId) === stopping) {
        this.stopSessionPromises.delete(sessionId);
      }
    }
  }

  registerUnknownSessionRun(
    sessionId: string,
    runId: string,
    options: { cancelled?: boolean; onConfirmed?: () => void } = {},
  ): void {
    const existing = this.unknownSessionRuns.get(sessionId);
    const current = this.activeTurns.get(sessionId);
    if ((current && current.runId !== runId) || (existing && existing.runId !== runId)) return;
    const session = this.store.getSession(sessionId);
    if (!session || !runId.trim()) return;
    const retired = this.retiredRunBindings.get(runId);
    const terminal = this.getRunTerminalReceipt(runId);
    const binding = current ?? retired;
    if (terminal?.clientGeneration === this.gatewayClientGeneration &&
        terminal.sessionKey === binding?.sessionKey && terminal.sessionId === binding.gatewaySessionId &&
        (current || (retired?.clientGeneration === terminal.clientGeneration &&
          this.resolveSessionIdBySessionKey(retired.sessionKey) === sessionId)) &&
        (!terminal.lifecycleGeneration || !binding.lifecycleGeneration || terminal.lifecycleGeneration === binding.lifecycleGeneration)) {
      options.onConfirmed?.();
      return;
    }
    // Display retirement keeps the turn closed in the UI. Only native
    // settlement can confirm the lost ACK; it never triggers a second send.
    const displayRetired = !current && (retired !== undefined || this.isRecentTerminalRun(runId));
    const stoppedLocally = this.stoppedSessions.has(sessionId);
    if (displayRetired && stoppedLocally && !this.automaticErrorRetryHost.coordinator.isTechnicalRun(runId)) return;
    if (!displayRetired) {
      this.stoppedSessions.delete(sessionId);
      const sessionKey = current?.sessionKey ?? session.nativeSessionKey ??
        buildManagedSessionKey(sessionId, session.agentId || DEFAULT_MANAGED_AGENT_ID);
      this.ensureActiveTurn(sessionId, sessionKey, runId);
    }
    if (existing?.runId === runId) {
      existing.cancelled ||= options.cancelled === true || stoppedLocally;
      existing.onConfirmed ??= options.onConfirmed;
    } else {
      this.unknownSessionRuns.set(sessionId, {
        runId,
        cancelled: options.cancelled === true || stoppedLocally,
        ...(options.onConfirmed ? { onConfirmed: options.onConfirmed } : {}),
      });
    }
    this.disconnectedSessionIds.add(sessionId);
    if (displayRetired) void this.reconcileDisconnectedTurn(sessionId);
  }

  private confirmUnknownSessionRunAdmission(sessionId: string, turn: SessionTurn): void {
    const unknownRun = this.unknownSessionRuns.get(sessionId);
    if (!unknownRun || !turn.knownRunIds.has(unknownRun.runId)) return;
    const onConfirmed = unknownRun.onConfirmed;
    unknownRun.onConfirmed = undefined;
    onConfirmed?.();
  }

  private confirmRetiredUnknownAdmission(sessionId: string, runId: string): void {
    const unknown = this.unknownSessionRuns.get(sessionId);
    if (this.activeTurns.has(sessionId) || unknown?.runId !== runId) return;
    this.unknownSessionRuns.delete(sessionId);
    this.disconnectedSessionIds.delete(sessionId);
    unknown.onConfirmed?.();
  }

  private async stopSessionInternal(
    sessionId: string,
    options: CoworkStopOptions,
    cancelPendingStart: boolean,
  ): Promise<void> {
    // Permission revocation is local and immediate, independent of Stop ACK or
    // uncertain Native execution. Do not touch independently owned peers.
    for (const key of new Set([
      ...this.getSessionKeysForSession(sessionId),
      this.activeTurns.get(sessionId)?.sessionKey,
    ])) {
      if (key) this.sessionExecApprovalGrants.clearSession(key);
    }
    const pendingStart = cancelPendingStart ? this.pendingTurnStarts.get(sessionId) : undefined;
    const unknownRun = this.unknownSessionRuns.get(sessionId);
    if (cancelPendingStart && unknownRun) unknownRun.cancelled = true;
    const pendingStartWasSending = pendingStart?.phase === 'sending';
    if (pendingStart) {
      pendingStart.cancelled = true;
      if (pendingStart.phase === 'preparing') pendingStart.preparationAbortController.abort();
    }
    this.goalContinuationCoordinator.stop(sessionId);
    const turn = this.activeTurns.get(sessionId);
    if (turn) {
      turn.stopRequested = true;
    }
    this.manuallyStoppedSessions.add(sessionId);
    const canCancelPreparationLocally =
      pendingStart?.phase === 'preparing' && (!turn || pendingStart.turn === turn);

    if (!canCancelPreparationLocally) {
      try {
        await this.abortSessionAndSubagents(sessionId, turn, cancelPendingStart);
        if (unknownRun?.cancelled) {
          await this.reconcileDisconnectedTurn(sessionId);
          if (this.unknownSessionRuns.get(sessionId) === unknownRun) {
            throw new Error(
              'The submitted run is still unconfirmed; cancellation remains pending.',
            );
          }
        }
      } catch (error) {
        if (unknownRun?.cancelled && this.unknownSessionRuns.get(sessionId) === unknownRun) {
          if (options.bestEffort) return;
          throw error;
        }
        if (pendingStartWasSending) {
          coworkLog('WARN', 'OpenClawRuntime', 'Initial abort raced a pending chat.send', {
            error: String(error),
            sessionId,
          });
        } else {
          if (turn && this.activeTurns.get(sessionId) === turn) {
            turn.stopRequested = false;
          }
          this.manuallyStoppedSessions.delete(sessionId);
          this.goalContinuationCoordinator.rollbackStop(sessionId);
          if (!options.bestEffort) {
            throw error;
          }
          coworkLog('WARN', 'OpenClawRuntime', 'Failed to confirm session stop', {
            error: String(error),
            sessionId,
          });
          return;
        }
      }
    }

    if (pendingStartWasSending) {
      await pendingStart.settled;
    }
    if (pendingStart?.cancellationAbortError) {
      if (this.unknownSessionRuns.get(sessionId)?.cancelled) {
        if (options.bestEffort) return;
        throw pendingStart.cancellationAbortError;
      }
      if (turn && this.activeTurns.get(sessionId) === turn) {
        turn.stopRequested = false;
      }
      this.manuallyStoppedSessions.delete(sessionId);
      this.goalContinuationCoordinator.rollbackStop(sessionId);
      if (!options.bestEffort) {
        throw pendingStart.cancellationAbortError;
      }
      coworkLog('WARN', 'OpenClawRuntime', 'Failed to confirm a cancelled turn start', {
        error: String(pendingStart.cancellationAbortError),
        sessionId,
      });
      return;
    }

    // Renderer may report a lost ACK while the stop RPC itself is pending.
    // Re-read admission uncertainty before any terminal cleanup.
    const lateUnknownRun = this.unknownSessionRuns.get(sessionId);
    if (cancelPendingStart && lateUnknownRun) {
      lateUnknownRun.cancelled = true;
      await this.reconcileDisconnectedTurn(sessionId);
      if (this.unknownSessionRuns.get(sessionId) === lateUnknownRun) {
        if (options.bestEffort) return;
        throw new Error('The submitted run is still unconfirmed; cancellation remains pending.');
      }
    }
    // A delayed acknowledgement must never retire a replacement run.
    const currentTurn = this.activeTurns.get(sessionId);
    if (currentTurn && currentTurn !== turn && currentTurn !== pendingStart?.turn) return;

    this.goalContinuationCoordinator.confirmStop(sessionId);

    this.stoppedSessions.set(sessionId, Date.now());
    this.terminalLifecycleSessionIds.delete(sessionId);
    this.terminalLifecycleErrorSessionIds.delete(sessionId);
    if (turn) this.rememberTerminalTurn(turn);
    this.cleanupSessionTurn(sessionId);
    this.store.updateSession(sessionId, { status: 'idle' });
    this.emit('sessionStopped', sessionId);
    this.resolveTurn(sessionId);
  }

  getGoalExecution(sessionId: string): GoalExecutionSnapshot | null {
    return (
      this.goalContinuationCoordinator.getSnapshot(sessionId) ??
      this.store.getGoalExecutionSnapshot?.(sessionId)
    );
  }

  async continueGoal(sessionId: string): Promise<GoalExecutionSnapshot> {
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error('Session not found');
    const client = this.requireGatewayClient();
    const candidateKeys = [
      ...this.getSessionKeysForSession(sessionId),
      buildManagedSessionKey(sessionId, session.agentId || DEFAULT_MANAGED_AGENT_ID),
      buildManagedSessionKey(sessionId, DEFAULT_MANAGED_AGENT_ID),
    ];
    let sessionKey = '';
    let goalId = '';
    for (const candidateKey of new Set(candidateKeys)) {
      const result = await client.request<{
        session?: { key?: string; goal?: unknown } | null;
      }>('sessions.describe', { key: candidateKey });
      const described = result.session;
      if (!described || !isRecord(described.goal)) continue;
      if (described.goal.status !== SessionGoalStatus.Active) continue;
      sessionKey = described.key?.trim() || candidateKey;
      goalId = typeof described.goal.id === 'string' ? described.goal.id.trim() : '';
      this.rememberSessionKey(sessionId, sessionKey);
      break;
    }
    if (!sessionKey) throw new Error('The session does not have an active goal');
    await this.prepareSessionKey(sessionId, sessionKey);
    // Explicit user intent transfers this Goal to the current app lifecycle.
    // Keep that ownership across Gateway reconnects, but not app restarts.
    if (goalId) this.goalIdsActivatedThisApp.add(`${sessionId}:${goalId}`);
    const continued = await this.goalContinuationCoordinator.continue(sessionId, sessionKey);
    if (continued.goalId) {
      this.goalIdsActivatedThisApp.add(`${sessionId}:${continued.goalId}`);
    }
    return continued;
  }

  private persistTerminalGoalSnapshot(snapshot: GoalExecutionSnapshot): Promise<void> {
    return runtimeGoalOperations.persistTerminalGoalSnapshot.call(
      this.runtimeGoalOperationsContext,
      snapshot,
    );
  }

  mutateSessionGoal(
    sessionId: string,
    request: SessionGoalMutationRequest,
  ): Promise<SessionGoalMutationOutcome> {
    return runtimeGoalOperations.mutateSessionGoal.call(
      this.runtimeGoalOperationsContext,
      sessionId,
      request,
    );
  }

  synchronizeExternalGoal(sessionId: string, goal: SessionGoal | null, activated: boolean): void {
    if (!goal) {
      this.stoppedSessions.delete(sessionId);
      this.manuallyStoppedSessions.delete(sessionId);
      this.goalContinuationCoordinator.clearSession(sessionId);
      this.store.clearGoalExecutionSnapshot?.(sessionId);
    } else if (activated || goal.status !== SessionGoalStatus.Active) {
      if (activated) {
        this.stoppedSessions.delete(sessionId);
        this.manuallyStoppedSessions.delete(sessionId);
        this.goalIdsActivatedThisApp.add(`${sessionId}:${goal.id}`);
      }
      this.goalContinuationCoordinator.synchronizeGoal(sessionId, goal);
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(SessionGoalIpc.Changed, { sessionId });
    }
  }

  /** The external executor has verified current native head and exact whole-run Stop. */
  reconcileExternalGoalStop(sessionId: string, sessionKey: string, runId: string, goal: SessionGoal): void {
    const active = this.activeTurns.get(sessionId);
    if ((active && active.runId !== runId) || this.resolveSessionIdBySessionKey(sessionKey) !== sessionId)
      return;
    this.goalContinuationCoordinator.reconcileConfirmedGoalStop(sessionId, sessionKey, runId, goal);
  }

  private executeSessionGoalMutation(
    sessionId: string,
    operation: RetainedSessionGoalMutation,
  ): Promise<SessionGoalMutationOutcome> {
    return runtimeGoalOperations.executeSessionGoalMutation.call(
      this.runtimeGoalOperationsContext,
      sessionId,
      operation,
    );
  }

  private performSessionGoalMutation(
    sessionId: string,
    request: SessionGoalMutationRequest,
    params: Record<string, unknown>,
  ): Promise<SessionGoalMutationOutcome> {
    return runtimeGoalOperations.performSessionGoalMutation.call(
      this.runtimeGoalOperationsContext,
      sessionId,
      request,
      params,
    );
  }

  restartCompletedGoalForFeedback(
    sessionId: string,
    expectedGoalId: string,
    preparedObjective?: string,
  ): Promise<GoalFeedbackPreparationResult> {
    return runtimeGoalOperations.restartCompletedGoalForFeedback.call(
      this.runtimeGoalOperationsContext,
      sessionId,
      expectedGoalId,
      preparedObjective,
    );
  }

  private performCompletedGoalReplacement(
    sessionId: string,
    expectedGoalId: string,
    preparedObjective?: string,
  ): Promise<GoalFeedbackPreparationResult> {
    return runtimeGoalOperations.performCompletedGoalReplacement.call(
      this.runtimeGoalOperationsContext,
      sessionId,
      expectedGoalId,
      preparedObjective,
    );
  }

  async stopAllSessions(): Promise<void> {
    const sessionIds = [...new Set([
      ...this.activeTurns.keys(), ...this.pendingTurnStarts.keys(), ...this.externalRetryCancellations.keys(),
      ...this.automaticErrorRetryHost.getActivitySnapshot().sessionIds,
    ])];
    await Promise.all(
      sessionIds.map(sessionId => this.stopSession(sessionId, { bestEffort: true })),
    );
  }

  private async abortSessionAndSubagents(
    sessionId: string,
    turn?: SessionTurn,
    fullSession = false,
  ): Promise<void> {
    const client = this.gatewayClient;
    if (!client) {
      if (!turn && !this.store.getSession(sessionId)) return;
      throw new Error('OpenClaw Gateway is not connected; the session stop was not confirmed.');
    }

    const parentKeys = [
      ...new Set([...(turn ? [turn.sessionKey] : []), ...this.getSessionKeysForSession(sessionId)]),
    ];
    // OpenClaw owns queue clearing, descendant cancellation (including idle
    // ancestors), and run-bound approval revocation. Send Stop immediately;
    // display inventories and approval list RPCs are not cancellation barriers.
    // Native partial-cascade failures still reject this request.
    const targets =
      turn && !fullSession
        ? [{ key: turn.sessionKey, runId: turn.runId }]
        : parentKeys.map(key => ({ key, clearQueued: true }));
    const results = await Promise.allSettled(
      targets.map(async target => {
        const response = await client.request<SessionAbortResponse>('sessions.abort', target);
        if (
          response.ok !== true ||
          (response.status !== 'aborted' && response.status !== 'no-active-run')
        ) {
          throw new Error(`Gateway did not confirm abort for session ${target.key}.`);
        }
      }),
    );
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failure) throw failure.reason;
    this.invalidateSubagentStatusSnapshot(sessionId);
  }

  private async collectRunningSubagentSessionKeys(
    client: GatewayClientLike,
    parentKeys: string[],
  ): Promise<string[]> {
    const pendingParentKeys = [...parentKeys];
    const visitedParentKeys = new Set<string>();
    const runningKeys = new Set<string>();

    while (pendingParentKeys.length > 0) {
      const parentKey = pendingParentKeys.shift();
      if (!parentKey || visitedParentKeys.has(parentKey)) continue;
      visitedParentKeys.add(parentKey);
      const subagents = await listGatewaySubagents({
        client,
        parentKeys: [parentKey],
        requireComplete: true,
      });
      for (const subagent of subagents) {
        if (!visitedParentKeys.has(subagent.sessionKey)) {
          pendingParentKeys.push(subagent.sessionKey);
        }
        if (
          (subagent.status === SUBAGENT_STATUSES.PENDING ||
            subagent.status === SUBAGENT_STATUSES.RUNNING) &&
          !runningKeys.has(subagent.sessionKey)
        ) {
          runningKeys.add(subagent.sessionKey);
        }
      }
    }

    return [...runningKeys];
  }

  isSessionActive(sessionId: string): boolean {
    return this.activeTurns.has(sessionId) || this.pendingTurnStarts.has(sessionId) ||
      this.unknownSessionRuns.has(sessionId);
  }

  hasActiveSessions(): boolean {
    return this.activeTurns.size > 0 || this.pendingTurnStarts.size > 0 || this.sessionPreparationCounts.size > 0 ||
      this.automaticErrorRetryHost.getActivitySnapshot().sessionIds.length > 0;
  }

  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null {
    return this.confirmationModeBySession.get(sessionId) ?? null;
  }

  // ─── Run Turn ───────────────────────────────────────────────────────────

  private async runTurn(
    sessionId: string,
    prompt: string,
    options: {
      initialModelRef?: string;
      expectedInitialSessionId?: string;
      skillIds?: string[];
      confirmationMode?: 'modal' | 'text';
      attachments?: CoworkAttachmentPayload[];
      agentId?: string;
      workspaceRoot?: string;
      clientTurnId?: string;
      interpretSlashCommands?: boolean;
      automaticErrorRetry?: boolean;
      automaticErrorRetryOwner?: CoworkStartOptions['automaticErrorRetryOwner'];
      beforeNativeSend?: () => Promise<void>;
      finalSyncAdmission?: CoworkStartOptions['finalSyncAdmission'];
      onNativeAccepted?: CoworkStartOptions['onNativeAccepted'];
      onNativeSendAbandoned?: () => Promise<void>;
      planMode?: boolean;
      allowDefaultPlanModeOff?: true;
      untrustedContext?: string;
      hiddenUserMessage?: boolean;
      onAccepted?: CoworkStartOptions['onAccepted'];
      dispatchChatSend?: CoworkStartOptions['dispatchChatSend'];
    },
  ): Promise<void> {
    if (!hasMessageInput({ prompt, attachments: options.attachments })) {
      throw Object.assign(new Error('Prompt is required.'), { requestSent: false });
    }
    if (options.finalSyncAdmission && options.dispatchChatSend) {
      throw Object.assign(new Error('Final native admission requires direct native dispatch.'), { requestSent: false });
    }
    if (this.stopSessionPromises.has(sessionId)) {
      throw Object.assign(new Error('The session is still stopping. Retry after it has stopped.'), {
        requestSent: false,
      });
    }
    if (this.unknownSessionRuns.has(sessionId)) {
      throw Object.assign(new Error('The previous submission is still awaiting confirmation.'), {
        requestSent: false,
      });
    }
    const browserPrompt = parseBrowserAnnotationPrompt(prompt);
    const commandPrompt = browserPrompt?.userText ?? prompt;

    const previousStart = this.pendingTurnStarts.get(sessionId);
    if (previousStart) {
      previousStart.cancelled = true;
      if (previousStart.phase === 'preparing') previousStart.preparationAbortController.abort();
    }
    let resolveSettled!: () => void;
    const pendingStart: PendingTurnStart = {
      cancelled: false,
      preparationAbortController: new AbortController(),
      phase: 'preparing',
      settled: new Promise<void>(resolve => {
        resolveSettled = resolve;
      }),
      resolveSettled: () => resolveSettled(),
    };
    this.pendingTurnStarts.set(sessionId, pendingStart);
    this.cancelAutomaticErrorRetry(sessionId);
    this.goalContinuationCoordinator.invalidateForUserTurn(sessionId);
    const isStartCancelled = () =>
      pendingStart.cancelled || this.pendingTurnStarts.get(sessionId) !== pendingStart;
    let completionPromise: Promise<void> | null = null;
    let turn: SessionTurn | null = null;
    let failureReported = false;
    let nativeSendIssued = false;

    try {
      // A user-initiated turn is current-app work even when it continues a Goal
      // whose immutable createdAt predates this app process.
      if (this.initialGatewayGoalRecoveryPending) {
        this.goalSessionsActivatingThisApp.add(sessionId);
      }

      await this.sessionRpc.waitForModelUpdate(sessionId);
      if (isStartCancelled()) return;

      this.stoppedSessions.delete(sessionId);
      this.manuallyStoppedSessions.delete(sessionId);
      // Resolve stale activeTurns
      if (this.activeTurns.has(sessionId)) {
        await this.resolveActiveTurnConflict(sessionId);
        if (isStartCancelled()) return;
      }

      const session = this.store.getSession(sessionId);
      if (!session) throw new Error(`Session ${sessionId} not found`);
      const slashInput = resolveSlashInput(commandPrompt, {
        executionRuntimeId: session.executionSelection?.runtimeId,
        interpretSlashCommands: options.interpretSlashCommands,
      });
      const goalStartObjective = slashInput.command?.name === 'goal'
        ? parseGoalStartObjective(commandPrompt)
        : null;

      const confirmationMode =
        options.confirmationMode ?? this.confirmationModeBySession.get(sessionId) ?? 'modal';
      this.confirmationModeBySession.set(sessionId, confirmationMode);

      const agentId = options.agentId || session.agentId || 'main';
      this.store.updateSession(sessionId, { status: 'running' });
      this.emit('activity', sessionId, 'user', Date.now());
      if (options.initialModelRef) await this.ensureGatewayClientReady();
      const initialDispatchClient = this.gatewayClient;
      const initialDispatchGeneration = this.gatewayClientGeneration;
      const preparedSession = await this.prepareSession(sessionId, {
        signal: pendingStart.preparationAbortController.signal,
        ...(options.initialModelRef ? { modelRef: options.initialModelRef } : {}),
        ...(options.planMode === false && options.allowDefaultPlanModeOff ? { allowDefaultPlanModeOff: true } : {}),
        expectedSessionId: options.expectedInitialSessionId,
        permissionMode: session.permissionMode,
        workspaceRoot: options.workspaceRoot,
        agentId,
      });
      if (isStartCancelled()) return;
      const sessionKey = preparedSession.sessionKey;
      const executionBinding = session.executionSelection
        ? this.store.getSessionExecutionBinding(sessionId)
        : null;
      if (session.executionSelection && !executionBinding) throw new Error('agentExecutionBindingConflict');

      const useDefaultPlanModeOff = options.planMode === false &&
        preparedSession.defaultPlanModeOffGeneration === this.gatewayClientGeneration && this.gatewayClient !== null;
      if (options.planMode !== undefined && !useDefaultPlanModeOff) {
        await this.patchPlanModeState(this.requireGatewayClient(), sessionKey, agentId, {
          enabled: options.planMode,
          updatedAt: Date.now(),
        });
      }

      const runId = options.clientTurnId?.trim() || randomUUID();
      const encodedIssuedAtMs = /^justdo-(\d{10,16})-/.exec(runId)?.[1];
      const persistedStartedAt = options.clientTurnId
        ? this.store.getSessionRunByClientTurnId(options.clientTurnId)?.startedAt
        : undefined;
      const goalIssuedAtMs =
        typeof persistedStartedAt === 'number' && Number.isSafeInteger(persistedStartedAt)
          ? persistedStartedAt
          : encodedIssuedAtMs
            ? Number(encodedIssuedAtMs)
            : Date.now();
      this.rootRunIdBySession.set(sessionId, runId);
      const turnToken = this.nextTurnToken(sessionId);
      completionPromise = new Promise<void>((resolve, reject) => {
        this.pendingTurns.set(sessionId, { resolve, reject });
      });
      // chat.send can fail before execution reaches the final await below. Keep
      // the original promise rejectable for active-turn failures, but attach a
      // handler immediately so an admission/send exception cannot create an
      // unhandled rejection alongside the error propagated by runTurn itself.
      void completionPromise.catch((): void => undefined);

      // Create SessionTurn (replaces 22-field ActiveTurn)
      turn = {
        sessionId,
        sessionKey,
        runId,
        gatewaySessionId: preparedSession.gatewaySessionId,
        preparedIdentity: preparedSession.lifecycleRevision
          ? { lifecycleRevision: preparedSession.lifecycleRevision, clientGeneration: this.gatewayClientGeneration }
          : undefined,
        lifecycleGeneration: null,
        lastAgentSeq: -1,
        status: 'running',
        turnToken,
        stopRequested: false,
        knownRunIds: new Set([runId]),
      };
      pendingStart.turn = turn;
      this.activeTurns.set(sessionId, turn);
      this.sessionIdByRunId.set(runId, sessionId);
      this.startTurnTimeoutWatchdog(sessionId);
      this.lastAgentActivityTimestamp = Date.now();

      const client = this.requireGatewayClient();
      const replayClientGeneration = this.gatewayClientGeneration;
      const replaySourceIdentity = () => {
        const source = this.store.getSession(sessionId);
        return (
          source &&
          JSON.stringify([
            source.agentId,
            source.nativeSessionKey,
            source.historyBinding,
            source.external,
          ])
        );
      };
      const replayCapturedIdentity = replaySourceIdentity();
      try {
        const attachments = options.attachments?.length
          ? options.attachments.map(toGatewayAttachment)
          : undefined;
        const commandSessionId =
          executionBinding || options.initialModelRef || options.finalSyncAdmission || options.onNativeAccepted ||
          options.automaticErrorRetryOwner ||
          goalStartObjective !== null ||
          slashInput.command?.beforeSend?.includes(SlashCommandBeforeSendHook.EnsureSessionEntry)
            ? preparedSession.gatewaySessionId
            : undefined;
        if (isStartCancelled()) return;
        await options.beforeNativeSend?.();
        if (isStartCancelled()) return;
        if (options.automaticErrorRetry || options.automaticErrorRetryOwner) {
          await this.automaticErrorRetryHost.arm(
            sessionId, runId, preparedSession.gatewaySessionId, options.automaticErrorRetryOwner,
          );
          if (isStartCancelled()) return;
        }
        const sendParams: Record<string, unknown> = {
          sessionKey,
          ...(commandSessionId ? { sessionId: commandSessionId } : {}),
          message: goalStartObjective ?? prompt.trim(),
          ...(slashInput.suppressCommandInterpretation ? { suppressCommandInterpretation: true } : {}),
          ...(goalStartObjective !== null
            ? {
                intent: {
                  kind: 'session-goal-start',
                  version: 1,
                  issuedAtMs: goalIssuedAtMs,
                },
              }
            : {}),
          deliver: false,
          justdoUserInitiated: true,
          ...(options.untrustedContext?.trim()
            ? { justdoUntrustedContext: options.untrustedContext.trim() }
            : {}),
          ...(options.hiddenUserMessage ? { justdoHideUserMessage: true } : {}),
          // Structured Goal admission rejects transient timeout overrides because
          // recovery must use only durable session settings.
          ...(goalStartObjective === null ? { timeoutMs: 0 } : {}),
          idempotencyKey: runId,
          ...(attachments ? { attachments } : {}),
        };
        let nativeSendBinding: CoworkNativeSendBinding | undefined;
        const isNativeSendCurrent = () => !isStartCancelled() && this.gatewayClient === client &&
          this.gatewayClientGeneration === replayClientGeneration &&
          replaySourceIdentity() === replayCapturedIdentity;
        const assertExecutionCurrent = () => {
          if (!executionBinding) return;
          const current = this.store.getSession(sessionId);
          const assistant = this.store.getAgent(session.agentId);
          if (this.gatewayClient !== client || this.gatewayClientGeneration !== replayClientGeneration ||
            isStartCancelled() || this.store.getSessionExecutionBinding(sessionId)?.revision !== executionBinding.revision ||
            current?.agentId !== session.agentId || current.cwd !== session.cwd || current.permissionMode !== session.permissionMode ||
            current.executionMode !== 'local' || current.external || current.historyBinding ||
            current.nativeSessionKey !== session.nativeSessionKey || !assistant?.enabled || assistant.deletedAt)
            throw Object.assign(new Error(t('agentExecutionBindingConflict')), { requestSent: false });
        };
        const assertExecutionEntry = (entry: Readonly<Record<string, unknown>> | undefined) => {
          assertExecutionCurrent();
          if (executionBinding) assertFixedSessionExecutionEntry(executionBinding, entry,
            preparedSession.gatewaySessionId, toOpenClawSessionPermissionMode(session.permissionMode),
            (options.workspaceRoot || session.cwd).trim());
        };
        const needsNativeSendBinding = options.finalSyncAdmission || options.onNativeAccepted || options.automaticErrorRetryOwner;
        const send = async () => {
          if (useDefaultPlanModeOff && !isNativeSendCurrent()) {
            throw Object.assign(new Error('The prepared native owner changed.'), { requestSent: false });
          }
          if (executionBinding) {
            assertExecutionCurrent();
            if (executionBinding.requiredPolicyOwnerId) {
              await assertFixedSessionPolicyOwner(executionBinding,
                (method, params) => client.request(method, params), assertExecutionCurrent);
            }
            if (!needsNativeSendBinding) {
              const described = await client.request<{ session?: Record<string, unknown> }>(
                'sessions.describe', { key: sessionKey, agentId },
              );
              assertExecutionEntry(described.session);
            }
          } else if (options.initialModelRef) {
            const assertCurrent = () => {
              if (
                this.gatewayClient !== initialDispatchClient ||
                this.gatewayClientGeneration !== initialDispatchGeneration ||
                client !== initialDispatchClient ||
                isStartCancelled()
              ) {
                throw Object.assign(new Error(t('sessionModelPreparationChanged')), {
                  requestSent: false,
                });
              }
            };
            assertCurrent();
            const described = await client.request<{ session?: Record<string, unknown> }>(
              'sessions.describe',
              { key: sessionKey },
            );
            assertCurrent();
            const entry = described.session;
            if (entry?.key !== sessionKey || entry.sessionId !== preparedSession.gatewaySessionId) {
              throw Object.assign(new Error(t('sessionModelIdentityChanged')), {
                requestSent: false,
              });
            }
            this.assertPreparedSessionEntry(
              entry,
              toOpenClawSessionPermissionMode(session.permissionMode),
              (options.workspaceRoot || session.cwd).trim(),
            );
            // The public describe row projects selection in model/provider; activeModel
            // is execution evidence. Require the explicit user pin's provenance too.
            const selectedRef = readModelRef(entry);
            if (
              entry.modelOverrideSource !== 'user' ||
              !selectedRef ||
              !matchesModelSelectionIdentity(options.initialModelRef, selectedRef)
            ) {
              throw Object.assign(new Error(t('sessionModelPreparationUnconfirmed')), {
                requestSent: false,
              });
            }
          }
          if (needsNativeSendBinding) {
            nativeSendBinding = await prepareNativeSendBinding({
              client, isCurrent: isNativeSendCurrent, sessionKey,
              nativeSessionId: preparedSession.gatewaySessionId,
              clientGeneration: replayClientGeneration,
              ...(executionBinding ? { assertSession: assertExecutionEntry } : {}),
            });
            if (!isNativeSendCurrent())
              throw Object.assign(new Error('The prepared native owner changed.'), { requestSent: false });
            assertExecutionCurrent();
            admitNativeSend(nativeSendBinding, options.finalSyncAdmission);
            assertExecutionCurrent();
            if (!isNativeSendCurrent())
              throw Object.assign(new Error('The native owner changed during admission.'), { requestSent: false });
          }
          pendingStart.phase = 'sending';
          nativeSendIssued = true;
          return options.dispatchChatSend
            ? options.dispatchChatSend(sendParams, preparedSession)
            : client.request('chat.send', sendParams);
        };
        const result = (await (executionBinding || options.initialModelRef
          ? enqueueSessionModelOperation(sessionKey, send)
          : send())) as SessionGoalMutationResult | { runId?: string };
        if (goalStartObjective === null && isChatSendStopReceipt(result)) {
          this.cleanupSessionTurn(sessionId);
          this.rootRunIdBySession.delete(sessionId);
          this.store.updateSession(sessionId, { status: 'idle' });
          const timing = options.clientTurnId
            ? this.store.getSessionRunByClientTurnId(options.clientTurnId)
            : undefined;
          if (timing?.state === 'running')
            this.store.finishSessionRun(timing.id, 'aborted', Date.now());
          this.resolveTurn(sessionId);
          this.emit('complete', sessionId, 'idle');
          options.onAccepted?.();
          return;
        }
        if (goalStartObjective !== null) {
          const receipt = result as Partial<SessionGoalMutationResult>;
          const receiptGoal = normalizeSessionGoal(receipt.goal);
          if (
            receipt.operationId !== runId ||
            receipt.action !== 'start' ||
            receipt.sessionId !== preparedSession.gatewaySessionId ||
            receipt.status !== 'started' ||
            receipt.runId?.trim() !== runId ||
            typeof receipt.goalId !== 'string' ||
            !receipt.goalId.trim() ||
            (receipt.goal !== undefined && receiptGoal?.id !== receipt.goalId)
          ) {
            throw new Error('Gateway returned a mismatched Goal start receipt');
          }
        }
        if (nativeSendBinding && (options.onNativeAccepted || options.automaticErrorRetryOwner)) {
          try {
            notifyNativeAccepted({
              binding: nativeSendBinding, receipt: result, clientTurnId: runId,
              isCurrent: isNativeSendCurrent,
              onAccepted: accepted => {
                options.onNativeAccepted?.(accepted);
                if (this.automaticErrorRetryHost.acceptInitialRun(sessionId, accepted)) {
                  const terminal = this.getRunTerminalReceipt(accepted.nativeRunId);
                  if (terminal) this.automaticErrorRetryHost.observeSettled(sessionId, terminal);
                }
              },
            });
          } catch {
            // The input is already accepted. An observer cannot undo its outcome.
            console.warn(`[NativeInputAdmission] ${JSON.stringify({ code: 'ACK_OBSERVER_FAILED', sessionId })}`);
          }
        }
        options.onAccepted?.(preparedSession);
        let replayUnconfirmed = false;
        if ('replayed' in result && result.replayed) {
          const replayRunId = result.runId?.trim();
          let runtimeRow:
            | { key?: unknown; sessionId?: unknown; goal?: unknown; activeRunIds?: unknown }
            | null
            | undefined;
          try {
            runtimeRow = (
              await client.request<{ session?: typeof runtimeRow }>('sessions.describe', {
                key: sessionKey,
                agentId,
              })
            ).session;
          } catch {
            replayUnconfirmed = true;
          }
          if (
            this.gatewayClient !== client ||
            this.gatewayClientGeneration !== replayClientGeneration ||
            replaySourceIdentity() !== replayCapturedIdentity ||
            this.activeTurns.get(sessionId) !== turn ||
            runtimeRow?.key !== sessionKey ||
            runtimeRow.sessionId !== preparedSession.gatewaySessionId
          )
            replayUnconfirmed = true;
          const currentGoal = normalizeSessionGoal(runtimeRow?.goal);
          const activeRunIds = readActiveRunIds(runtimeRow?.activeRunIds);
          if (
            currentGoal?.id === result.goalId &&
            currentGoal.status === SessionGoalStatus.Active &&
            (!Array.isArray(runtimeRow?.activeRunIds) ||
              !runtimeRow.activeRunIds.every(id => typeof id === 'string' && id.trim()))
          )
            replayUnconfirmed = true;
          const replayStillCurrent =
            !!replayRunId &&
            activeRunIds.includes(replayRunId) &&
            currentGoal?.id === result.goalId &&
            currentGoal.status === SessionGoalStatus.Active;
          if (replayUnconfirmed) {
            this.registerUnknownSessionRun(sessionId, replayRunId || runId, {
              cancelled: isStartCancelled(),
            });
            if (isStartCancelled())
              pendingStart.cancellationAbortError = new Error(
                'The Goal replay is still unconfirmed.',
              );
          } else if (replayStillCurrent) {
            this.rootRunIdBySession.set(sessionId, replayRunId);
            this.sessionIdByRunId.set(replayRunId, sessionId);
            turn.knownRunIds.add(replayRunId);
            turn.runId = replayRunId;
            this.goalContinuationCoordinator.restoreRunning(sessionId, currentGoal.id, replayRunId);
          } else {
            this.cleanupSessionTurn(sessionId);
            this.rootRunIdBySession.delete(sessionId);
            this.store.updateSession(sessionId, { status: 'idle' });
            this.resolveTurn(sessionId);
            for (const window of BrowserWindow.getAllWindows()) {
              if (!window.isDestroyed()) {
                window.webContents.send(SessionGoalIpc.Changed, { sessionId });
              }
            }
            return;
          }
        }
        if (!replayUnconfirmed) {
          const rootRunId = result.runId?.trim() || turn.runId || runId;
          this.rootRunIdBySession.set(sessionId, rootRunId);
          this.sessionIdByRunId.set(rootRunId, sessionId);
          turn.knownRunIds.add(rootRunId);
          turn.runId = rootRunId;
          if (isStartCancelled()) {
            try {
              await this.abortSessionAndSubagents(
                sessionId,
                { ...turn, runId: rootRunId },
                this.stopSessionPromises.has(sessionId),
              );
            } catch (error) {
              pendingStart.cancellationAbortError = error;
            }
            if (!pendingStart.cancellationAbortError) return;
          } else {
            const timing = options.clientTurnId
              ? this.store.getSessionRunByClientTurnId(options.clientTurnId)
              : undefined;
            if (timing?.state === 'running') {
              this.store.bindSessionRunRootRun(timing.id, rootRunId);
            }
          }
        }
      } catch (error) {
        // The presenting Renderer can authoritatively reject its closed handoff
        // before issuing chat.send. Unknown handoffs retain the launch fence.
        if (
          options.dispatchChatSend &&
          error instanceof Error &&
          (error as Error & { requestSent?: boolean }).requestSent === false
        ) {
          nativeSendIssued = false;
        }
        if (isStartCancelled()) {
          if (
            nativeSendIssued &&
            (this.disconnectedSessionIds.has(sessionId) || isGatewayRequestOutcomeUnknown(error))
          ) {
            this.registerUnknownSessionRun(sessionId, turn.runId, { cancelled: true });
            pendingStart.cancellationAbortError = new Error(
              'The submitted run is still unconfirmed; cancellation remains pending.',
            );
            await this.reconcileDisconnectedTurn(sessionId);
            if (!this.unknownSessionRuns.has(sessionId))
              pendingStart.cancellationAbortError = undefined;
            return;
          }
          try {
            await this.abortSessionAndSubagents(sessionId);
          } catch (abortError) {
            pendingStart.cancellationAbortError = abortError;
          }
          if (!pendingStart.cancellationAbortError) return;
        } else if (
          nativeSendIssued &&
          (this.disconnectedSessionIds.has(sessionId) || isGatewayRequestOutcomeUnknown(error))
        ) {
          this.registerUnknownSessionRun(sessionId, turn.runId, {
            onConfirmed: options.onAccepted,
          });
          coworkLog(
            'WARN',
            'OpenClawRuntime',
            'chat.send outcome is unknown; awaiting authoritative recovery',
            {
              sessionId,
            },
          );
        } else {
          this.cleanupSessionTurn(sessionId);
          this.store.updateSession(sessionId, { status: 'error' });
          const message = t(error instanceof Error ? error.message : String(error));
          this.emit('error', sessionId, message);
          this.rejectTurn(sessionId, new Error(message));
          failureReported = true;
          throw error;
        }
      }
    } catch (error) {
      if (!isStartCancelled()) {
        if (!failureReported) {
          this.cleanupSessionTurn(sessionId);
          this.store.updateSession(sessionId, { status: 'error' });
          const message = t(error instanceof Error ? error.message : String(error));
          this.emit('error', sessionId, message);
          this.rejectTurn(sessionId, new Error(message));
        }
        throw error;
      }
      return;
    } finally {
      if (
        isStartCancelled() &&
        turn &&
        this.activeTurns.get(sessionId) === turn &&
        !pendingStart.cancellationAbortError
      ) {
        this.cleanupSessionTurn(sessionId);
        this.store.updateSession(sessionId, { status: 'idle' });
        this.resolveTurn(sessionId);
      }
      pendingStart.phase = 'settled';
      pendingStart.resolveSettled();
      if (this.pendingTurnStarts.get(sessionId) === pendingStart) {
        this.pendingTurnStarts.delete(sessionId);
      }
      if (!nativeSendIssued) {
        if (options.automaticErrorRetryOwner && turn)
          this.automaticErrorRetryHost.coordinator.expireUnsettledCandidate(sessionId, turn.runId);
        await options.onNativeSendAbandoned?.().catch((): void => undefined);
      }
    }

    await completionPromise;
  }

  // ─── Gateway Event Routing ──────────────────────────────────────────────

  private handleGatewayEvent(event: GatewayEventFrame): void {
    return runtimeGatewayEvents.handleGatewayEvent.call(this.runtimeGatewayEventsContext, event);
  }

  // ─── Chat Event Handling (aligned with webchat) ─────────────────────────

  private handleChatEvent(payload: unknown, frameSeq?: number): void {
    return runtimeGatewayEvents.handleChatEvent.call(
      this.runtimeGatewayEventsContext,
      payload,
      frameSeq,
    );
  }
  // ─── Agent Event Handling (tool stream) ─────────────────────────────────

  private handleAgentEvent(
    deliveryEvent: 'agent' | 'session.tool',
    payload: unknown,
    frameSeq?: number,
  ): void {
    return runtimeGatewayEvents.handleAgentEvent.call(
      this.runtimeGatewayEventsContext,
      deliveryEvent,
      payload,
      frameSeq,
    );
  }
  private handleSessionMessageEvent(payload: unknown): void {
    return runtimeGatewayEvents.handleSessionMessageEvent.call(
      this.runtimeGatewayEventsContext,
      payload,
    );
  }

  private resolveAskUserSessionId(request: AskUserRequest): string {
    return runtimePlanInteractions.resolveAskUserSessionId.call(
      this.runtimePlanInteractionsContext,
      request,
    );
  }

  private resolvePlanModeSessionId(request: PlanModeRequest): string {
    return runtimePlanInteractions.resolvePlanModeSessionId.call(
      this.runtimePlanInteractionsContext,
      request,
    );
  }

  private toPlanModeInteraction(request: PlanModeRequest): PlanModeInteractionEnvelope {
    return runtimePlanInteractions.toPlanModeInteraction.call(
      this.runtimePlanInteractionsContext,
      request,
    );
  }

  private isPlanModeInteraction(
    interaction: CoworkInteractionEnvelope,
  ): interaction is PlanModeInteractionEnvelope {
    return runtimePlanInteractions.isPlanModeInteraction.call(
      this.runtimePlanInteractionsContext,
      interaction,
    );
  }

  private toAskUserInteraction(request: AskUserRequest): AskUserInteractionEnvelope {
    return runtimePlanInteractions.toAskUserInteraction.call(
      this.runtimePlanInteractionsContext,
      request,
    );
  }

  private parseAskUserInteractionRequest(
    interaction: AskUserInteractionEnvelope,
  ): AskUserRequest | null {
    return runtimePlanInteractions.parseAskUserInteractionRequest.call(
      this.runtimePlanInteractionsContext,
      interaction,
    );
  }

  private sendCoworkInteraction(interaction: CoworkInteractionEnvelope): void {
    return runtimePlanInteractions.sendCoworkInteraction.call(
      this.runtimePlanInteractionsContext,
      interaction,
    );
  }

  private sendAskUserDismiss(requestId: string): void {
    return runtimePlanInteractions.sendAskUserDismiss.call(
      this.runtimePlanInteractionsContext,
      requestId,
    );
  }

  private rememberTerminalAskUser(requestId: string): void {
    return runtimePlanInteractions.rememberTerminalAskUser.call(
      this.runtimePlanInteractionsContext,
      requestId,
    );
  }

  private handleAskUserRequested(payload: unknown): void {
    return runtimePlanInteractions.handleAskUserRequested.call(
      this.runtimePlanInteractionsContext,
      payload,
    );
  }

  private handleAskUserResolved(payload: unknown): void {
    return runtimePlanInteractions.handleAskUserResolved.call(
      this.runtimePlanInteractionsContext,
      payload,
    );
  }

  private handlePlanModeRequested(payload: unknown): Promise<void> {
    return runtimePlanInteractions.handlePlanModeRequested.call(
      this.runtimePlanInteractionsContext,
      payload,
    );
  }

  private cancelUnpersistedPlanRequest(
    client: GatewayClientLike,
    generation: number,
    request: PlanModeRequest,
  ): Promise<boolean> {
    return runtimePlanInteractions.cancelUnpersistedPlanRequest.call(
      this.runtimePlanInteractionsContext,
      client,
      generation,
      request,
    );
  }

  private handlePlanModeResolved(payload: unknown): Promise<void> {
    return runtimePlanInteractions.handlePlanModeResolved.call(
      this.runtimePlanInteractionsContext,
      payload,
    );
  }

  private readPendingAskUserInteractions(
    client: GatewayClientLike,
  ): Promise<AskUserInteractionEnvelope[]> {
    return runtimePlanInteractions.readPendingAskUserInteractions.call(
      this.runtimePlanInteractionsContext,
      client,
    );
  }

  private readPendingPlanModeInteractions(
    client: GatewayClientLike,
    generation: number,
  ): Promise<PlanModeInteractionEnvelope[]> {
    return runtimePlanInteractions.readPendingPlanModeInteractions.call(
      this.runtimePlanInteractionsContext,
      client,
      generation,
    );
  }

  private persistAndVerifyPresentedPlan(
    sessionId: string,
    request: PlanModeRequest,
  ): { handoff: CoworkPlanHandoff; markdown: string } {
    return runtimePlanInteractions.persistAndVerifyPresentedPlan.call(
      this.runtimePlanInteractionsContext,
      sessionId,
      request,
    );
  }

  private buildPlanImplementationPrompt(
    approvedPlanMarkdown: string,
    approvedPlanRelativePath: string,
  ): string {
    return runtimePlanInteractions.buildPlanImplementationPrompt.call(
      this.runtimePlanInteractionsContext,
      approvedPlanMarkdown,
      approvedPlanRelativePath,
    );
  }

  private buildPlanRevisionPrompt(
    request: PlanModeRequest,
    approvedPlanMarkdown: string,
    feedback: string | undefined,
  ): string {
    return runtimePlanInteractions.buildPlanRevisionPrompt.call(
      this.runtimePlanInteractionsContext,
      request,
      approvedPlanMarkdown,
      feedback,
    );
  }

  private startRecoveredPlanRevision(
    sessionId: string,
    request: PlanModeRequest,
    approvedPlanMarkdown: string,
    feedback: string | undefined,
  ): void {
    return runtimePlanInteractions.startRecoveredPlanRevision.call(
      this.runtimePlanInteractionsContext,
      sessionId,
      request,
      approvedPlanMarkdown,
      feedback,
    );
  }

  private stopPlanningTurnForImplementation(
    sessionId: string,
    planningTurn: SessionTurn | undefined,
  ): Promise<void> {
    return runtimePlanInteractions.stopPlanningTurnForImplementation.call(
      this.runtimePlanInteractionsContext,
      sessionId,
      planningTurn,
    );
  }

  private startApprovedPlanImplementation(
    client: GatewayClientLike,
    sessionId: string,
    request: PlanModeRequest,
    approvedPlanMarkdown: string,
    artifact: CoworkPlanArtifactReference,
  ): Promise<void> {
    return runtimePlanInteractions.startApprovedPlanImplementation.call(
      this.runtimePlanInteractionsContext,
      client,
      sessionId,
      request,
      approvedPlanMarkdown,
      artifact,
    );
  }

  private completePlanHandoffResolution(planId: string): void {
    return runtimePlanInteractions.completePlanHandoffResolution.call(
      this.runtimePlanInteractionsContext,
      planId,
    );
  }

  private isPlanRequestMissing(
    client: GatewayClientLike,
    generation: number,
    requestId: string,
  ): Promise<boolean> {
    return runtimePlanInteractions.isPlanRequestMissing.call(
      this.runtimePlanInteractionsContext,
      client,
      generation,
      requestId,
    );
  }

  private resolvePlanModeInteraction(
    pendingPlan: PlanModeRequest,
    response: { behavior: 'plan'; decision: 'implement' | 'revise' | 'cancel'; feedback?: string },
  ): Promise<{ sessionId: string }> {
    return runtimePlanInteractions.resolvePlanModeInteraction.call(
      this.runtimePlanInteractionsContext,
      pendingPlan,
      response,
    );
  }

  listPendingAskUserInteractions(): Promise<
    Array<AskUserInteractionEnvelope | PlanModeInteractionEnvelope>
  > {
    return runtimePlanInteractions.listPendingAskUserInteractions.call(
      this.runtimePlanInteractionsContext,
    );
  }

  listPendingStructuredQuestions(): Promise<AskUserInteractionEnvelope[]> {
    return runtimePlanInteractions.listPendingStructuredQuestions.call(this.runtimePlanInteractionsContext);
  }

  resolveAskUserInteraction(
    requestId: string,
    response:
      | { behavior: 'submit'; answers: unknown }
      | { behavior: 'cancel' }
      | { behavior: 'plan'; decision: 'implement' | 'revise' | 'cancel'; feedback?: string },
    options?: { assertCurrent: () => void },
  ): Promise<{ sessionId: string }> {
    return runtimePlanInteractions.resolveAskUserInteraction.call(
      this.runtimePlanInteractionsContext,
      requestId,
      response,
      options,
    );
  }

  private reconcilePendingAskUserInteractions(generation: number): Promise<void> {
    return runtimePlanInteractions.reconcilePendingAskUserInteractions.call(
      this.runtimePlanInteractionsContext,
      generation,
    );
  }

  private dismissAllAskUserInteractions(): void {
    return runtimePlanInteractions.dismissAllAskUserInteractions.call(
      this.runtimePlanInteractionsContext,
    );
  }

  private patchPlanModeState(
    client: GatewayClientLike,
    sessionKey: string,
    agentId: string | undefined,
    state: PlanModeState,
  ): Promise<void> {
    return runtimePlanInteractions.patchPlanModeState.call(
      this.runtimePlanInteractionsContext,
      client,
      sessionKey,
      agentId,
      state,
    );
  }

  private persistPlanReviewAdmission(
    client: GatewayClientLike,
    sessionId: string,
    request: PlanModeRequest,
  ): Promise<void> {
    return runtimePlanInteractions.persistPlanReviewAdmission.call(
      this.runtimePlanInteractionsContext,
      client,
      sessionId,
      request,
    );
  }

  setPlanMode(sessionId: string, enabled: boolean): Promise<{ enabled: boolean }> {
    if (this.store.getSession(sessionId)?.branchCreationPending) {
      return Promise.reject(new Error(t('coworkBranchCreationPending')));
    }
    return runtimePlanInteractions.setPlanMode.call(
      this.runtimePlanInteractionsContext,
      sessionId,
      enabled,
    );
  }

  getPlanMode(sessionId: string): Promise<{ enabled: boolean }> {
    return runtimePlanInteractions.getPlanMode.call(this.runtimePlanInteractionsContext, sessionId);
  }

  private broadcastApproval(channel: string, kind: ApprovalKind, payload: unknown): void {
    if (!isRecord(payload)) return;
    if (channel === OpenClawApprovalIpc.Resolved && typeof payload.id === 'string') {
      this.externalApprovalRouting.resolved(kind, payload.id);
    }
    const normalizedPayload = { ...payload, kind };
    const reconciliation = this.approvalReconciliation;
    if (reconciliation?.generation === this.gatewayClientGeneration) {
      reconciliation.events.push({ channel, payload: normalizedPayload });
      return;
    }
    this.sendApprovalPayload(channel, normalizedPayload);
  }

  private sendApprovalPayload(channel: string, payload: unknown): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(channel, payload);
    }
  }

  private broadcastGoalExecution(snapshot: GoalExecutionSnapshot): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(GoalExecutionIpc.Changed, snapshot);
      }
    }
  }

  private normalizeExecApprovalRequest(payload: unknown): ExecApprovalRequest | null {
    if (!isRecord(payload) || typeof payload.id !== 'string' || !isRecord(payload.request)) {
      return null;
    }
    return payload as unknown as ExecApprovalRequest;
  }

  private captureApprovalConnection(): {
    client: GatewayClientLike | null;
    generation: number;
    isCurrent: () => boolean;
  } {
    const client = this.gatewayClient;
    const generation = this.gatewayClientGeneration;
    const responseContext = this.captureGatewayResponseContext();
    return {
      client,
      generation,
      isCurrent: () => this.gatewayClient === client && this.gatewayClientGeneration === generation &&
        (!responseContext || responseContext.isCurrent()),
    };
  }

  private async tryAutoResolveSessionApproval(
    request: ExecApprovalRequest,
    connection = this.captureApprovalConnection(),
  ): Promise<boolean> {
    if (!this.sessionExecApprovalGrants.matches(request)) return false;
    if (!Number.isFinite(request.expiresAtMs) || request.expiresAtMs <= Date.now()) return false;
    try {
      await this.resolveApprovalAllowOnce(ApprovalKind.Exec, request.id, connection);
      return true;
    } catch (error) {
      coworkLog('WARN', 'OpenClawRuntime', 'Failed to apply session exec approval grant', {
        approvalId: request.id,
        sessionKey: request.request.sessionKey,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  private resolveApprovalAllowOnce(
    kind: ApprovalKind,
    id: string,
    connection = this.captureApprovalConnection(),
  ): Promise<void> {
    const key = `${kind}:${id}`;
    const { client, generation } = connection;
    if (!connection.isCurrent()) return Promise.reject(new Error('Approval connection changed.'));
    if (!client) return Promise.reject(new Error('OpenClaw Gateway is unavailable.'));
    const current = this.approvalResolutionByKey.get(key);
    if (current?.client === client && current.generation === generation) return current.promise;
    const resolving = client
      .request(kind === ApprovalKind.Plugin ? 'plugin.approval.resolve' : 'exec.approval.resolve', {
        id,
        decision: ExecApprovalDecision.AllowOnce,
      })
      .then((): void => undefined)
      .finally((): void => {
        if (this.approvalResolutionByKey.get(key)?.promise === resolving) {
          this.approvalResolutionByKey.delete(key);
        }
      });
    this.approvalResolutionByKey.set(key, { client, generation, promise: resolving });
    return resolving;
  }

  private async handleExecApprovalRequested(payload: unknown): Promise<void> {
    const connection = this.captureApprovalConnection();
    const request = this.normalizeExecApprovalRequest(payload);
    if (request && this.externalApprovalRouting.route({ ...request, kind: ApprovalKind.Exec }))
      return;
    const resolved = request && await this.tryAutoResolveSessionApproval(request, connection);
    if (!connection.isCurrent()) return;
    if (!resolved) {
      this.broadcastApproval(OpenClawApprovalIpc.Requested, ApprovalKind.Exec, payload);
    }
  }

  private handlePluginApprovalRequested(payload: unknown): void {
    if (
      isRecord(payload) &&
      typeof payload.id === 'string' &&
      isRecord(payload.request) &&
      this.externalApprovalRouting.route({
        ...payload,
        kind: ApprovalKind.Plugin,
      } as ApprovalRequest)
    )
      return;
    this.broadcastApproval(OpenClawApprovalIpc.Requested, ApprovalKind.Plugin, payload);
  }

  claimExternalApprovalOwner(
    binding: ExternalApprovalBinding,
    present: ExternalPermissionPresenter,
    signal?: AbortSignal,
  ): () => void {
    const connection = this.captureApprovalConnection();
    return this.externalApprovalRouting.claim(binding, present, signal, connection.isCurrent);
  }

  async listPendingApprovals(): Promise<ApprovalRequest[]> {
    await this.ensureGatewayClientReady();
    const client = this.requireGatewayClient();
    const connection = this.captureApprovalConnection();
    const assertCurrent = () => {
      if (!connection.isCurrent()) throw new Error('Approval connection changed.');
    };
    const [execRequests, pluginRequests] = await Promise.all([
      client.request<ExecApprovalRequest[]>('exec.approval.list'),
      client.request<PluginApprovalRequest[]>('plugin.approval.list'),
    ]);
    assertCurrent();
    const requests: ApprovalRequest[] = [];
    for (const request of Array.isArray(execRequests) ? execRequests : []) {
      assertCurrent();
      if (this.externalApprovalRouting.route({ ...request, kind: ApprovalKind.Exec })) continue;
      const resolved = await this.tryAutoResolveSessionApproval(request, connection);
      assertCurrent();
      if (!resolved) {
        requests.push({ ...request, kind: ApprovalKind.Exec });
      }
    }
    for (const request of Array.isArray(pluginRequests) ? pluginRequests : []) {
      assertCurrent();
      if (this.externalApprovalRouting.route({ ...request, kind: ApprovalKind.Plugin })) continue;
      requests.push({ ...request, kind: ApprovalKind.Plugin });
    }
    assertCurrent();
    return requests.sort((a, b) => a.createdAtMs - b.createdAtMs);
  }

  async resolveApproval(
    id: string,
    decision: ApprovalDecisionValue,
    kind: ApprovalKind,
  ): Promise<void> {
    if (this.externalApprovalRouting.ownsRequest(kind, id)) {
      throw new Error('This approval belongs to the external client.');
    }
    if (decision === ApprovalDecision.AllowForSession) {
      if (kind !== ApprovalKind.Exec) {
        throw new Error('Session approval is only available for host commands.');
      }
      return this.resolveSessionExecApproval(id);
    }
    await this.ensureGatewayClientReady();
    const client = this.requireGatewayClient();
    if (decision === ApprovalDecision.AllowForView) {
      const generation = this.gatewayClientGeneration;
      if (kind !== ApprovalKind.Plugin) throw new Error('App grants require a plugin approval.');
      const pending = await client.request<PluginApprovalRequest[]>('plugin.approval.list');
      if (this.gatewayClient !== client || this.gatewayClientGeneration !== generation)
        throw new Error('App approval connection changed.');
      const request = Array.isArray(pending)
        ? pending.find(item => item.id === id)?.request
        : undefined;
      if (
        request?.pluginId !== 'bundle-mcp' ||
        !request.allowedDecisions?.includes(ExecApprovalDecision.AllowAlways) ||
        !request.actions?.some(
          action =>
            action.kind === 'decision' &&
            action.decision === ExecApprovalDecision.AllowAlways &&
            action.command === 'allow-always',
        )
      ) {
        throw new Error('This approval does not offer a current App grant.');
      }
      await client.request('plugin.approval.resolve', {
        id,
        decision: ExecApprovalDecision.AllowAlways,
      });
      return;
    }
    if (decision === ApprovalDecision.AllowOnce) {
      await this.resolveApprovalAllowOnce(kind, id);
      return;
    }
    await client.request(
      kind === ApprovalKind.Plugin ? 'plugin.approval.resolve' : 'exec.approval.resolve',
      { id, decision },
    );
  }

  private async resolveSessionExecApproval(id: string): Promise<void> {
    const read = this.sessionExecApprovalGrants.captureRequest();
    if (!read) throw new Error('The pending command cannot be granted for this session.');
    try {
      await this.ensureGatewayClientReady();
      const client = this.requireGatewayClient();
      const generation = this.gatewayClientGeneration;
      const pending = await client.request<ExecApprovalRequest[]>('exec.approval.list');
      if (this.gatewayClient !== client || this.gatewayClientGeneration !== generation) {
        throw new Error('Session approval connection changed.');
      }
      const request = Array.isArray(pending) ? pending.find(item => item.id === id) : undefined;
      if (
        !request ||
        !read.isCurrent(request) ||
        !Number.isFinite(request.expiresAtMs) ||
        request.expiresAtMs <= Date.now() ||
        !buildSessionExecApprovalFingerprint(request)
      ) {
        throw new Error('The pending command cannot be granted for this session.');
      }
      const grant = this.sessionExecApprovalGrants.prepareGrant(request);
      if (!grant) throw new Error('The pending command cannot be granted for this session.');
      try {
        await this.resolveApprovalAllowOnce(ApprovalKind.Exec, id);
        if (
          this.gatewayClient === client &&
          this.gatewayClientGeneration === generation &&
          read.isCurrent(request)
        )
          grant.commit();
      } finally {
        grant.release();
      }
    } finally {
      read.release();
    }
  }

  clearSessionExecApprovalGrants(sessionKey: string): void {
    this.sessionExecApprovalGrants.clearSession(sessionKey);
  }

  private async reconcilePendingApprovals(
    expectedGeneration = this.gatewayClientGeneration,
  ): Promise<void> {
    const reconciliation = {
      generation: expectedGeneration,
      events: [] as Array<{
        channel: string;
        payload: Record<string, unknown>;
      }>,
    };
    this.approvalReconciliation = reconciliation;
    try {
      const requests = await this.listPendingApprovals();
      if (expectedGeneration !== this.gatewayClientGeneration) return;
      this.sendApprovalPayload(OpenClawApprovalIpc.Snapshot, requests);
      if (this.approvalReconciliation === reconciliation) {
        this.approvalReconciliation = null;
        for (const event of reconciliation.events) {
          this.sendApprovalPayload(event.channel, event.payload);
        }
      }
    } catch (error) {
      coworkLog('WARN', 'OpenClawRuntime', 'Failed to reconcile pending approvals', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (this.approvalReconciliation === reconciliation) {
        this.approvalReconciliation = null;
        if (expectedGeneration === this.gatewayClientGeneration) {
          for (const event of reconciliation.events) {
            this.sendApprovalPayload(event.channel, event.payload);
          }
        }
      }
    }
  }

  private handleSessionOperationEvent(payload: unknown): void {
    return runtimeGatewayEvents.handleSessionOperationEvent.call(
      this.runtimeGatewayEventsContext,
      payload,
    );
  }

  private handleCompactionPhase(
    sessionId: string,
    phase: string,
    turn: SessionTurn | undefined,
  ): void {
    return runtimeGatewayEvents.handleCompactionPhase.call(
      this.runtimeGatewayEventsContext,
      sessionId,
      phase,
      turn,
    );
  }

  private clearCompactionInFlight(sessionId: string): void {
    return runtimeGatewayEvents.clearCompactionInFlight.call(
      this.runtimeGatewayEventsContext,
      sessionId,
    );
  }

  private clearAllCompactionInFlight(): void {
    return runtimeGatewayEvents.clearAllCompactionInFlight.call(this.runtimeGatewayEventsContext);
  }

  private handleSessionsChangedEvent(payload: unknown): void {
    return runtimeGatewayEvents.handleSessionsChangedEvent.call(
      this.runtimeGatewayEventsContext,
      payload,
    );
  }

  private isAnnounceRunId(runId: string): boolean {
    return runId.startsWith('announce:v1:');
  }

  private classifyMainAgentEvent(turn: SessionTurn, event: NormalizedAgentEvent) {
    const admission = classifyAgentEvent({
      selected: { sessionKey: turn.sessionKey, sessionId: turn.gatewaySessionId },
      activeRun: { ...turn, sessionId: turn.gatewaySessionId },
      event,
      terminalRun: this.isRecentTerminalRun(event.runId),
    });
    // A provisional prefix is not authority to replace a prepared run. Only
    // aliases already bound by its acceptance receipt may change that identity.
    return admission === 'bind-provisional-run' && !turn.knownRunIds.has(event.runId)
      ? 'ignored-run'
      : admission;
  }

  private rememberTerminalRun(runId: string): void {
    if (!runId) return;
    const now = Date.now();
    for (const [knownRunId, expiresAt] of this.recentTerminalRunIds) {
      if (expiresAt <= now) this.recentTerminalRunIds.delete(knownRunId);
    }
    this.recentTerminalRunIds.set(runId, now + 5 * 60 * 1000);
    while (this.recentTerminalRunIds.size > 24) {
      const oldest = this.recentTerminalRunIds.keys().next().value as string | undefined;
      if (!oldest) break;
      this.recentTerminalRunIds.delete(oldest);
    }
  }

  private rememberTerminalTurn(turn: SessionTurn): void {
    this.retiredRunBindings.set(turn.runId, {
      sessionId: turn.sessionId,
      runId: turn.runId,
      sessionKey: turn.sessionKey,
      gatewaySessionId: turn.gatewaySessionId,
      preparedIdentity: turn.preparedIdentity,
      lifecycleGeneration: turn.lifecycleGeneration,
      lastAgentSeq: turn.lastAgentSeq,
      executionStart: turn.executionStart,
      clientGeneration: this.gatewayClientGeneration,
    });
    while (this.retiredRunBindings.size > 100) {
      this.retiredRunBindings.delete(this.retiredRunBindings.keys().next().value!);
    }
    for (const runId of turn.knownRunIds) this.rememberTerminalRun(runId);
    this.rememberTerminalRun(turn.runId);
  }

  private isDirectVisibleChildTurn(sessionId: string, event: NormalizedAgentEvent): boolean {
    const session = this.store.getSession(sessionId);
    if (
      !session?.nativeParentSessionId ||
      !isNativeDashboardSessionKey(event.sessionKey, session.agentId) ||
      session.nativeSessionKey !== event.sessionKey ||
      !event.sessionId ||
      this.preparedNativeSessions.get(sessionId)?.gatewaySessionId !== event.sessionId
    ) return false;
    // Dashboard events can retain the earlier spawn's display lineage. The
    // exact product receipt identifies a directly submitted turn in this child.
    return this.store.getLatestSessionRun(sessionId)?.rootRunId === event.runId;
  }

  private observeRunTerminal(event: NormalizedAgentEvent, admitted = false): void {
    if (event.deliveryEvent !== 'agent' || !event.sessionKey || !event.sessionId)
      return;
    if (event.spawnedBy) {
      const sessionId = this.resolveSessionIdBySessionKey(event.sessionKey);
      if (!sessionId || !this.isDirectVisibleChildTurn(sessionId, event)) return;
    }
    const active = admitted
      ? [...this.activeTurns.values()].find(turn => turn.runId === event.runId)
      : undefined;
    const binding = active
      ? { ...active, clientGeneration: this.gatewayClientGeneration }
      : this.retiredRunBindings.get(event.runId);
    if (
      !binding ||
      binding.clientGeneration !== this.gatewayClientGeneration ||
      binding.runId !== event.runId ||
      binding.gatewaySessionId !== event.sessionId ||
      (binding.lifecycleGeneration &&
        event.lifecycleGeneration &&
        binding.lifecycleGeneration !== event.lifecycleGeneration) ||
      normalizeMessageSessionKey(binding.sessionKey) !==
        normalizeMessageSessionKey(event.sessionKey) ||
      (!admitted && event.agentSeq <= binding.lastAgentSeq)
    )
      return;
    if (!admitted) {
      this.retiredRunBindings.set(event.runId, {
        ...binding,
        lifecycleGeneration: binding.lifecycleGeneration ?? event.lifecycleGeneration,
        lastAgentSeq: event.agentSeq,
      });
    }
    if (
      event.stream !== 'lifecycle' ||
      event.data.executionSettled !== true ||
      event.data.yielded === true ||
      !['end', 'error'].includes(String(event.data.phase))
    )
      return;
    const previous = this.runTerminalReceipts.get(event.runId);
    if (previous && event.agentSeq <= previous.agentSeq) return;
    const timedOut =
      event.data.status === 'timeout' ||
      event.data.status === 'timed_out' ||
      event.data.stopReason === 'timeout';
    const interrupted =
      !timedOut &&
      (event.data.aborted === true ||
        event.data.stopReason === 'aborted' ||
        event.data.stopReason === 'rpc');
    const failed =
      !interrupted &&
      (timedOut ||
        event.data.status === 'error' ||
        (event.data.phase === 'error' && !isInternalManagedSubagentHandoffError(event.data.error)));
    const observedFailureCode = failed && !timedOut
      ? readNativeRetryFailureCode(event.data, event.sessionId) : undefined;
    this.runTerminalReceipts.set(event.runId, {
      runId: event.runId,
      sessionKey: binding.sessionKey,
      sessionId: event.sessionId,
      lifecycleGeneration: event.lifecycleGeneration,
      clientGeneration: this.gatewayClientGeneration,
      agentSeq: event.agentSeq,
      executionSettled: true,
      status: interrupted ? 'interrupted' : failed ? 'failed' : 'completed',
      endedAt:
        typeof event.data.endedAt === 'number' && Number.isFinite(event.data.endedAt)
          ? event.data.endedAt
          : event.timestamp,
      ...(failed && typeof event.data.error === 'string'
        ? { error: event.data.error.slice(0, 4096) }
        : {}),
      ...(observedFailureCode ? { observedFailureCode } : {}),
    });
    const sessionId = this.resolveSessionIdBySessionKey(binding.sessionKey);
    const receipt = this.runTerminalReceipts.get(event.runId)!;
    if (sessionId && !admitted) this.confirmRetiredUnknownAdmission(sessionId, event.runId);
    if (sessionId) this.recordNativeExecutionTiming(sessionId, binding, event.data);
    if (sessionId) this.automaticErrorRetryHost.observeSettled(sessionId, receipt);
    else this.automaticErrorRetryHost.coordinator.observeSettled(receipt);
    while (this.runTerminalReceipts.size > 100) {
      this.runTerminalReceipts.delete(this.runTerminalReceipts.keys().next().value!);
    }
  }

  private recordNativeExecutionTiming(
    sessionId: string,
    binding: Pick<SessionTurn, 'runId' | 'gatewaySessionId' | 'executionStart'>,
    result: { startedAt?: unknown; endedAt?: unknown },
  ): void {
    const { runId, gatewaySessionId, executionStart } = binding;
    const terminalTiming = readRunExecutionTiming(result.startedAt, result.endedAt);
    // The native terminal can carry the start of the last model attempt.
    const observedTiming = executionStart?.runId === runId && executionStart.gatewaySessionId === gatewaySessionId &&
      executionStart.gatewayLifecycleGeneration === this.engineManager.getGatewayLifecycleGeneration()
      ? readRunExecutionTiming(executionStart.startedAt, result.endedAt)
      : undefined;
    const executionTiming = observedTiming && (!terminalTiming || observedTiming.startedAt < terminalTiming.startedAt)
      ? observedTiming : terminalTiming;
    if (!executionTiming) return;
    try {
      this.store.recordSessionRunExecutionTiming(sessionId, runId, executionTiming);
    } catch {
      coworkLog('WARN', 'OpenClawRuntime', 'Failed to persist run execution timing', { sessionId, runId });
    }
  }

  private isRecentTerminalRun(runId: string): boolean {
    const expiresAt = this.recentTerminalRunIds.get(runId);
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      this.recentTerminalRunIds.delete(runId);
      return false;
    }
    return true;
  }

  private cleanupSessionTurn(sessionId: string): void {
    this.disconnectedSessionIds.delete(sessionId);
    this.unknownSessionRuns.delete(sessionId);
    const lifecycleEndFallbackTimer = this.lifecycleEndFallbackTimers.get(sessionId);
    if (lifecycleEndFallbackTimer) {
      clearTimeout(lifecycleEndFallbackTimer);
      this.lifecycleEndFallbackTimers.delete(sessionId);
    }
    const turn = this.activeTurns.get(sessionId);
    if (turn) {
      for (const runId of turn.knownRunIds) {
        this.sessionIdByRunId.delete(runId);
      }
    }
    this.activeTurns.delete(sessionId);
    this.clearCompactionInFlight(sessionId);
  }

  private scheduleLifecycleEndFallback(sessionId: string, turn: SessionTurn): void {
    if (this.compactionInFlightSessionIds.has(sessionId)) return;
    const existingTimer = this.lifecycleEndFallbackTimers.get(sessionId);
    if (existingTimer) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
      this.lifecycleEndFallbackTimers.delete(sessionId);
      if (this.activeTurns.get(sessionId) !== turn) return;
      const terminalStatus = this.terminalLifecycleErrorSessionIds.has(sessionId)
        ? 'error'
        : 'idle';
      this.rememberTerminalTurn(turn);
      this.cleanupSessionTurn(sessionId);
      this.store.updateSession(sessionId, { status: terminalStatus });
      this.resolveTurn(sessionId);
      this.emit('complete', sessionId, terminalStatus);
    }, LIFECYCLE_END_FALLBACK_MS);
    this.lifecycleEndFallbackTimers.set(sessionId, timer);
  }

  private ensureActiveTurn(sessionId: string, sessionKey: string, runId: string): void {
    if (this.activeTurns.has(sessionId)) return;
    if (this.isSessionInStopCooldown(sessionId)) return;
    if (this.manuallyStoppedSessions.has(sessionId)) {
      this.manuallyStoppedSessions.delete(sessionId);
    }
    this.terminalLifecycleSessionIds.delete(sessionId);
    this.terminalLifecycleErrorSessionIds.delete(sessionId);
    this.clearCompactionInFlight(sessionId);

    const turnRunId = runId || randomUUID();
    const turnToken = this.nextTurnToken(sessionId);

    this.activeTurns.set(sessionId, {
      sessionId,
      sessionKey,
      runId: turnRunId,
      gatewaySessionId: null,
      lifecycleGeneration: null,
      lastAgentSeq: -1,
      status: 'running',
      turnToken,
      stopRequested: false,
      knownRunIds: runId ? new Set([runId]) : new Set([turnRunId]),
    });
    if (runId) this.sessionIdByRunId.set(runId, sessionId);
    this.store.updateSession(sessionId, { status: 'running' });
    this.emit('activity', sessionId, 'user', Date.now());
    this.startTurnTimeoutWatchdog(sessionId);
  }

  private async resolveActiveTurnConflict(sessionId: string): Promise<void> {
    const session = this.store.getSession(sessionId);
    if (!session) {
      this.cleanupSessionTurn(sessionId);
      return;
    }

    const isTerminalStatus =
      session.status === 'completed' || session.status === 'idle' || session.status === 'error';
    if (this.terminalLifecycleSessionIds.has(sessionId) || isTerminalStatus) {
      this.cleanupSessionTurn(sessionId);
      return;
    }

    await new Promise(resolve => setTimeout(resolve, RACE_RESOLUTION_MS));
    if (!this.activeTurns.has(sessionId)) return;
    await this.stopSessionInternal(sessionId, {}, false);
  }

  private startTurnTimeoutWatchdog(sessionId: string): void {
    const turn = this.activeTurns.get(sessionId);
    if (!turn) return;
    const timeoutSeconds = this.agentTimeoutSeconds;
    if (timeoutSeconds === 0) return;
    const timeoutMs = timeoutSeconds * 1000 + CLIENT_TIMEOUT_GRACE_MS;
    setTimeout(() => {
      void this.handleTurnTimeoutWatchdog(sessionId, turn);
    }, timeoutMs);
  }

  private async handleTurnTimeoutWatchdog(sessionId: string, turn: SessionTurn): Promise<void> {
    const currentTurn = this.activeTurns.get(sessionId);
    if (!currentTurn || currentTurn.turnToken !== turn.turnToken) return;

    const client = this.gatewayClient;
    if (isManagedSessionKey(turn.sessionKey)) {
      try {
        if (client) await this.collectRunningSubagentSessionKeys(client, [turn.sessionKey]);
      } catch (error) {
        coworkLog('WARN', 'OpenClawRuntime', 'Failed to inspect subagents at turn timeout', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const latestTurn = this.activeTurns.get(sessionId);
      if (!latestTurn || latestTurn.turnToken !== turn.turnToken) return;
      // Managed chat.send has no Gateway deadline. Its local watchdog must not
      // manufacture a terminal state while the same run is between incremental
      // joins, processing a Tool Result, waiting on a child, or temporarily
      // unable to query Gateway state. Explicit Stop and lifecycle terminal
      // events remain authoritative.
      this.startTurnTimeoutWatchdog(sessionId);
      return;
    }

    this.rememberTerminalTurn(turn);
    this.cleanupSessionTurn(sessionId);
    this.store.updateSession(sessionId, { status: 'idle' });
    this.terminalLifecycleSessionIds.add(sessionId);
    this.terminalLifecycleErrorSessionIds.delete(sessionId);
    this.resolveTurn(sessionId);
    this.emit('complete', sessionId, 'idle');
  }

  private isSessionInStopCooldown(sessionId: string): boolean {
    const stoppedAt = this.stoppedSessions.get(sessionId);
    if (stoppedAt === undefined) return false;
    if (Date.now() - stoppedAt < STOP_COOLDOWN_MS) return true;
    this.stoppedSessions.delete(sessionId);
    return false;
  }

  private resolveTurn(sessionId: string): void {
    const pending = this.pendingTurns.get(sessionId);
    if (!pending) return;
    this.pendingTurns.delete(sessionId);
    pending.resolve();
  }

  private rejectTurn(sessionId: string, error: Error): void {
    const pending = this.pendingTurns.get(sessionId);
    if (!pending) return;
    this.pendingTurns.delete(sessionId);
    pending.reject(error);
  }

  private rememberSessionKey(sessionId: string, sessionKey: string): void {
    this.sessionIdBySessionKey.set(sessionKey, sessionId);
  }

  /** Diagnostics must never fall back to the latest run or an unrelated session. */
  resolveDiagnosticSession(runId: string, sessionKey?: string): string | null {
    if (!runId.trim()) return null;
    const activeSession = [...this.activeTurns].find(
      ([, turn]) => turn.runId === runId || turn.knownRunIds.has(runId),
    )?.[0];
    if (!sessionKey) return activeSession ?? null;
    const sessionId = this.resolveSessionIdBySessionKey(sessionKey);
    if (!sessionId || (activeSession && activeSession !== sessionId)) return null;
    return sessionId;
  }

  private emitDiagnostic(eventName: string, event: unknown): void {
    // Observability must never change cancellation or connection behavior.
    for (const listener of this.rawListeners(eventName)) {
      try {
        listener.call(this, event);
      } catch {
        coworkLog('WARN', 'OpenClawRuntime', 'Diagnostic observer failed');
      }
    }
  }

  private resolveSessionIdBySessionKey(sessionKey: string): string | null {
    const exact = this.sessionIdBySessionKey.get(sessionKey);
    if (exact) return exact;

    const nativeSession = this.store.getSessionByNativeKey?.(sessionKey);
    if (nativeSession) {
      const agentId = nativeSession.agentId?.trim() || DEFAULT_MANAGED_AGENT_ID;
      if (
        nativeSession.nativeSessionKey !== sessionKey ||
        !sessionKey.startsWith(`agent:${agentId}:`)
      )
        return null;
      this.rememberSessionKey(nativeSession.id, sessionKey);
      return nativeSession.id;
    }

    // Managed keys embed the local session ID. Recover the mapping after a
    // reconnect or other in-memory cache gap so a terminal lifecycle event
    // cannot strand an otherwise active Goal. The store and agent checks keep
    // arbitrary or cross-agent Gateway keys out of local sessions.
    const managedKey = parseManagedSessionKey(sessionKey);
    if (managedKey) {
      const managedSession = this.store.getSession(managedKey.sessionId);
      const managedAgentId = managedSession?.agentId?.trim() || DEFAULT_MANAGED_AGENT_ID;
      if (!managedSession || (managedKey.agentId && managedKey.agentId !== managedAgentId)) {
        return null;
      }
      this.rememberSessionKey(managedKey.sessionId, sessionKey);
      return managedKey.sessionId;
    }

    const normalized = normalizeMessageSessionKey(sessionKey);
    for (const [knownKey, sessionId] of this.sessionIdBySessionKey) {
      if (normalizeMessageSessionKey(knownKey) === normalized) return sessionId;
    }
    return null;
  }

  private findSessionKeyBySessionId(sessionId: string): string {
    for (const [sessionKey, mappedSessionId] of this.sessionIdBySessionKey.entries()) {
      if (mappedSessionId === sessionId) return sessionKey;
    }
    const session = this.store.getSession(sessionId);
    if (session?.external?.sessionKey) return session.external.sessionKey;
    return session ? this.toSessionKey(sessionId, session.agentId || 'main') : '';
  }

  private nextTurnToken(sessionId: string): number {
    const current = this.latestTurnTokenBySession.get(sessionId) ?? 0;
    const next = current + 1;
    this.latestTurnTokenBySession.set(sessionId, next);
    return next;
  }

  private toSessionKey(sessionId: string, agentId?: string): string {
    const nativeSessionKey = this.store.getSession(sessionId)?.nativeSessionKey;
    if (nativeSessionKey) return nativeSessionKey;
    return buildManagedSessionKey(sessionId, agentId);
  }

  private requireGatewayClient(): GatewayClientLike {
    if (!this.gatewayClient) throw new Error('OpenClaw gateway client is unavailable.');
    return this.gatewayClient;
  }

  // ─── Gateway Connection Management ──────────────────────────────────────

  connectGatewayIfNeeded(): Promise<void> {
    return runtimeGatewayConnection.connectGatewayIfNeeded.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  private ensureAutomationPermissionPolicyReady(): Promise<void> {
    return runtimeGatewayConnection.ensureAutomationPermissionPolicyReady.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  reconnectGateway(): Promise<void> {
    return runtimeGatewayConnection.reconnectGateway.call(this.runtimeGatewayConnectionContext);
  }

  disconnectGatewayClient(): void {
    return runtimeGatewayConnection.disconnectGatewayClient.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  private ensureGatewayClientReady(): Promise<void> {
    return runtimeGatewayConnection.ensureGatewayClientReady.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  private _ensureGatewayClientReadyImpl(): Promise<void> {
    return runtimeGatewayConnection._ensureGatewayClientReadyImpl.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  private createGatewayClient(connection: OpenClawGatewayConnectionInfo): Promise<void> {
    return runtimeGatewayConnection.createGatewayClient.call(
      this.runtimeGatewayConnectionContext,
      connection,
    );
  }

  private stopGatewayClient(): void {
    this.automaticErrorRetryHost.clear();
    this.automaticErrorRetryLifecycle.clearWaitTerminals();
    this.preparedNativeSessions.clear();
    return runtimeGatewayConnection.stopGatewayClient.call(this.runtimeGatewayConnectionContext);
  }

  private subscribeGatewaySessions(): Promise<void> {
    return runtimeGatewayConnection.subscribeGatewaySessions.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  private handleGatewayReady(generation: number): Promise<void> {
    return runtimeGatewayConnection.handleGatewayReady.call(
      this.runtimeGatewayConnectionContext,
      generation,
    );
  }

  private recoverActiveGoals(
    generation: number,
    options: { stopGoalsCreatedBeforeMs?: number } = {},
  ): Promise<void> {
    return runtimeGoalOperations.recoverActiveGoals.call(
      this.runtimeGoalOperationsContext,
      generation,
      options,
    );
  }

  private scheduleGoalRecovery(
    generation: number,
    options: { stopGoalsCreatedBeforeMs?: number } = {},
  ): void {
    return runtimeGoalOperations.scheduleGoalRecovery.call(
      this.runtimeGoalOperationsContext,
      generation,
      options,
    );
  }

  private cancelGoalRecovery(): void {
    return runtimeGoalOperations.cancelGoalRecovery.call(this.runtimeGoalOperationsContext);
  }

  /** Clean up internal gateway client state without calling client.stop().
   *  Used when the connection is already closed (onClose) — calling stop()
   *  on a closed connection would reject all pending requests with
   *  "gateway client stopped" noise. */
  private cleanupGatewayClientState(): void {
    this.automaticErrorRetryHost.clear();
    this.automaticErrorRetryLifecycle.clear();
    this.preparedNativeSessions.clear();
    return runtimeGatewayConnection.cleanupGatewayClientState.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  private loadGatewayClientCtor(clientEntryPath: string): Promise<GatewayClientCtor> {
    return runtimeGatewayConnection.loadGatewayClientCtor.call(
      this.runtimeGatewayConnectionContext,
      clientEntryPath,
    );
  }

  // ─── Tick Watchdog ──────────────────────────────────────────────────────

  private startTickWatchdog(): void {
    return runtimeGatewayConnection.startTickWatchdog.call(this.runtimeGatewayConnectionContext);
  }

  private stopTickWatchdog(): void {
    return runtimeGatewayConnection.stopTickWatchdog.call(this.runtimeGatewayConnectionContext);
  }

  private checkTickHealth(): void {
    return runtimeGatewayConnection.checkTickHealth.call(this.runtimeGatewayConnectionContext);
  }

  onSystemResume(): void {
    return runtimeGatewayConnection.onSystemResume.call(this.runtimeGatewayConnectionContext);
  }

  // ─── Gateway Reconnect ──────────────────────────────────────────────────

  private cancelGatewayReconnect(): void {
    return runtimeGatewayConnection.cancelGatewayReconnect.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  private scheduleGatewayReconnect(): void {
    return runtimeGatewayConnection.scheduleGatewayReconnect.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  private attemptGatewayReconnect(): Promise<void> {
    return runtimeGatewayConnection.attemptGatewayReconnect.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  // ─── Session Deletion ───────────────────────────────────────────────────

  onSessionDeleted(
    sessionId: string,
    agentId?: string,
    persistedSessionKeys: string[] = [],
    workspaceRoots: string[] = [],
    nativeAlreadyDeleted = false,
  ): void {
    this.cancelAutomaticErrorRetry(sessionId);
    this.automaticErrorRetryHost.forgetPresentation(sessionId);
    this.preparedNativeSessions.delete(sessionId);
    this.emit('sessionDeleted', sessionId);
    const removedKeys: string[] = [
      ...new Set(persistedSessionKeys.map(key => key.trim()).filter(Boolean)),
    ];
    for (const [key, id] of this.sessionIdBySessionKey.entries()) {
      if (id === sessionId) {
        if (!removedKeys.includes(key)) removedKeys.push(key);
        this.sessionIdBySessionKey.delete(key);
      }
    }
    if (removedKeys.length === 0) {
      const effectiveAgentId = agentId || 'main';
      removedKeys.push(buildManagedSessionKey(sessionId, effectiveAgentId));
    }

    for (const key of removedKeys) {
      this.sessionExecApprovalGrants.clearSession(key);
    }
    this.latestTurnTokenBySession.delete(sessionId);
    this.stoppedSessions.delete(sessionId);
    this.cleanupSessionTurn(sessionId);
    this.confirmationModeBySession.delete(sessionId);
    this.rootRunIdBySession.delete(sessionId);
    this.manuallyStoppedSessions.delete(sessionId);
    this.goalMutationOperations.delete(sessionId);
    this.goalContinuationCoordinator.clearSession(sessionId);
    this.terminalLifecycleSessionIds.delete(sessionId);
    this.terminalLifecycleErrorSessionIds.delete(sessionId);
    this.invalidateSubagentStatusSnapshot(sessionId);
    for (const workspaceRoot of new Set(workspaceRoots.filter(path.isAbsolute))) {
      try {
        this.approvedPlanArtifactStore?.removeSessionArtifacts?.(workspaceRoot, sessionId);
      } catch (error) {
        coworkLog('WARN', 'OpenClawRuntime', 'Failed to remove approved-plan artifacts', {
          sessionId,
          workspaceRoot,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (!nativeAlreadyDeleted)
      this.deleteOpenClawSessionByKeysWithRetry(sessionId, removedKeys).catch(() => {});
  }

  private async deleteOpenClawSessionByKeysWithRetry(
    _sessionId: string,
    sessionKeys: string[],
  ): Promise<void> {
    if (sessionKeys.length === 0) return;
    const maxWaitMs = 5000;
    const startTime = Date.now();
    while (!this.gatewayClient && Date.now() - startTime < maxWaitMs) {
      try {
        await this.ensureGatewayClientReady();
      } catch {
        // Gateway may still be booting; retry until the short deletion grace window expires.
      }
      if (!this.gatewayClient) await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!this.gatewayClient) return;
    try {
      await Promise.allSettled(
        sessionKeys.map(key => this.deleteSessionTree(this.gatewayClient!, key)),
      );
    } catch {
      // Best-effort cleanup only; local session deletion has already completed.
    }
  }

  private async deleteSessionTree(client: GatewayClientLike, sessionKey: string): Promise<void> {
    try {
      const listResult = await client.request<{ sessions?: Array<{ key: string }> }>(
        'sessions.list',
        { spawnedBy: sessionKey, limit: 100 },
      );
      for (const child of listResult.sessions ?? [])
        await this.deleteSessionTree(client, child.key);
      if (!sessionKey.endsWith(':main')) {
        await client.request('sessions.delete', { key: sessionKey, deleteTranscript: true });
        this.sessionExecApprovalGrants.clearSession(sessionKey);
      }
    } catch {
      // Keep recursive cleanup best-effort so a missing child transcript does not abort siblings.
    }
  }

  // ─── Public API ─────────────────────────────────────────────────────────

  armAutomaticErrorRetry(sessionId: string, clientTurnId: string): Promise<void> {
    if (this.stoppedSessions.has(sessionId) && !this.stopSessionPromises.has(sessionId) &&
        !this.activeTurns.has(sessionId) && !this.pendingTurnStarts.has(sessionId) &&
        !this.unknownSessionRuns.has(sessionId)) {
      const timing = this.store.getLatestSessionRun(sessionId);
      // The workspace has already registered this explicit input. Retire the
      // previous Stop's display cooldown before the new input contacts Gateway.
      if (timing?.clientTurnId === clientTurnId && timing.state === 'running' &&
          timing.acceptedAt === undefined && (timing.rootRunId ?? clientTurnId) === clientTurnId &&
          !this.isRecentTerminalRun(clientTurnId)) this.stoppedSessions.delete(sessionId);
    }
    return this.automaticErrorRetryHost.arm(sessionId, clientTurnId,
      this.preparedNativeSessions.get(sessionId)?.gatewaySessionId);
  }

  cancelAutomaticErrorRetry(sessionId: string): void {
    this.externalRetryCancellations.get(sessionId)?.();
    this.automaticErrorRetryHost.cancel(sessionId);
    this.automaticErrorRetryLifecycle.cancel(sessionId);
  }

  getAutomaticErrorRetry(sessionId: string) {
    return this.automaticErrorRetryHost.getPresentation(sessionId);
  }

  getAutomaticErrorRetryActivity() {
    return this.automaticErrorRetryHost.getActivitySnapshot();
  }

  publishAutomaticErrorRetry(presentation: Omit<AutomaticErrorRetryPresentation, 'revision'>): void {
    if (this.store.getSession(presentation.sessionId)) this.automaticErrorRetryHost.publish(presentation, false);
  }

  registerExternalAutomaticErrorRetryCancellation(sessionId: string, cancel: () => void): () => void {
    this.externalRetryCancellations.set(sessionId, cancel);
    return () => {
      if (this.externalRetryCancellations.get(sessionId) === cancel) this.externalRetryCancellations.delete(sessionId);
    };
  }

  getAutomaticErrorRetryTurn(sessionId: string, logicalTurnId: string) {
    return this.automaticErrorRetryHost.coordinator.getTurn(sessionId, logicalTurnId);
  }

  cancelAutomaticErrorRetryTurn(sessionId: string, logicalTurnId: string) {
    const cancelled = this.automaticErrorRetryHost.coordinator.cancelTurn(sessionId, logicalTurnId);
    const unknown = this.unknownSessionRuns.get(sessionId);
    if (unknown && cancelled.physicalRunId === unknown.runId) {
      unknown.cancelled = true;
      void this.reconcileDisconnectedTurn(sessionId);
    }
    return cancelled;
  }

  observeAutomaticErrorRetryWait(
    receipt: AutomaticErrorRetryWaitReceipt,
    identity: Pick<AutomaticErrorRetryBinding, 'sessionKey' | 'nativeSessionId' | 'lifecycleRevision'>,
  ): boolean {
    const sessionId = this.resolveSessionIdBySessionKey(receipt.sessionKey);
    if (!sessionId) return false;
    const { coordinator } = this.automaticErrorRetryHost;
    const metadata = coordinator.getRunMetadata(receipt.runId);
    if (!metadata || metadata.sessionKey !== identity.sessionKey || metadata.nativeSessionId !== identity.nativeSessionId ||
        metadata.lifecycleRevision !== identity.lifecycleRevision) return false;
    return this.automaticErrorRetryHost.observeWaitSettled(sessionId, receipt, identity);
  }

  private forwardGoalLifecycle(event: GoalLifecycleEvent): void {
    this.automaticErrorRetryLifecycle.forwardGoalLifecycle(event);
  }

  private deferRetryError(sessionId: string, runId: string, error: string, retiredEvent?: NormalizedChatEvent): boolean {
    if (retiredEvent) {
      const retired = this.retiredRunBindings.get(runId);
      const metadata = this.automaticErrorRetryHost.coordinator.getRunMetadata(runId);
      if (!retired || !metadata || retired.clientGeneration !== this.gatewayClientGeneration ||
          (retired.gatewaySessionId && retired.gatewaySessionId !== metadata.nativeSessionId) ||
          normalizeMessageSessionKey(retiredEvent.sessionKey) !== normalizeMessageSessionKey(retired.sessionKey) ||
          (retiredEvent.sessionId && retiredEvent.sessionId !== metadata.nativeSessionId) ||
          (retiredEvent.lifecycleGeneration && retired.lifecycleGeneration &&
            retiredEvent.lifecycleGeneration !== retired.lifecycleGeneration)) return false;
    }
    return this.automaticErrorRetryLifecycle.deferError(sessionId, runId, retiredEvent ? undefined : error);
  }

  /** chat.error wakes an exact lookup when the native whole-run event may have been missed. */
  private async verifyRetryChatFailure(sessionId: string, event: NormalizedChatEvent): Promise<void> {
    const readerFailure = isSessionReaderErrorHint(event.errorMessage);
    const failureCopy = normalizeExecutionFailureCopy(event.errorMessage);
    if ((!readerFailure && !isKnownAutomaticRetryFailureCopy(failureCopy)) || !event.runId) return;
    const { runId } = event;
    const log = (check: Parameters<typeof logSessionReaderRecovery>[1]) => {
      if (readerFailure) logSessionReaderRecovery({ sessionId, runId }, check);
    };
    const client = this.gatewayClient;
    if (!client) return log({ stage: 'chat_error', outcome: 'gateway_unavailable' });
    const generation = this.gatewayClientGeneration;
    const active = this.activeTurns.get(sessionId);
    const turn = active?.runId === runId ? active : this.retiredRunBindings.get(runId);
    const { coordinator } = this.automaticErrorRetryHost;
    const binding = coordinator.getCandidateBinding(sessionId, runId);
    if (!binding) return log({ stage: 'chat_error', outcome: 'candidate_unavailable' });
    if (binding.clientGeneration !== generation ||
        normalizeMessageSessionKey(event.sessionKey) !== normalizeMessageSessionKey(binding.sessionKey) ||
        (turn?.gatewaySessionId && turn.gatewaySessionId !== binding.nativeSessionId) ||
        (event.sessionId && event.sessionId !== binding.nativeSessionId) ||
        (event.lifecycleGeneration && turn?.lifecycleGeneration && event.lifecycleGeneration !== turn.lifecycleGeneration)) {
      return log({ stage: 'chat_error', outcome: 'identity_mismatch' });
    }
    const isCurrent = () => {
      const current = this.activeTurns.get(sessionId);
      return client === this.gatewayClient && generation === this.gatewayClientGeneration &&
        !this.unknownSessionRuns.has(sessionId) && (!current || (current.runId === runId && !current.stopRequested)) &&
        coordinator.getCandidateBinding(sessionId, runId)?.clientTurnId === binding.clientTurnId;
    };
    let stage: 'agent.wait' | 'sessions.describe' | 'settlement' = 'agent.wait';
    if (!readerFailure) await Promise.resolve();
    if (!isCurrent()) return log({ stage, outcome: 'candidate_changed' });

    try {
      const result = await this.readRetrySettlementHint(client, runId, binding, isCurrent, !readerFailure, failureCopy);
      if (!isCurrent()) return log({ stage, outcome: 'candidate_changed' });
      if (!result) return log({ stage, outcome: 'terminal_unconfirmed' });
      if (result.runId === runId && result.pendingError === true) return log({ stage, outcome: 'terminal_pending' });
      if (result.runId === runId && (result.yielded === true ||
          (result.stopReason !== undefined && result.stopReason !== 'error'))) {
        const outcome = result.stopReason === 'restart' ? 'run_restarted'
          : result.stopReason === 'superseded' ? 'run_superseded' : 'terminal_ineligible';
        return log({ stage, outcome });
      }
      if (result.runId !== runId || result.status !== 'error' ||
          result.timeoutPhase || typeof result.endedAt !== 'number' || !Number.isFinite(result.endedAt) ||
          (readerFailure && !isSessionReaderErrorHint(result.error))) {
        return log({ stage, outcome: 'terminal_unconfirmed' });
      }

      stage = 'sessions.describe';
      const { session } = await client.request<{ session?: Record<string, unknown> }>(
        'sessions.describe', { key: binding.sessionKey }, { timeoutMs: readerFailure ? 4_000 : 3_000 },
      );
      if (!isCurrent()) return log({ stage, outcome: 'candidate_changed' });
      if (session?.key !== binding.sessionKey || session.sessionId !== binding.nativeSessionId ||
          session.lifecycleRevision !== binding.lifecycleRevision || session.lastRunId !== binding.clientTurnId) {
        const identityReported = typeof session?.key === 'string' && typeof session.sessionId === 'string' &&
          typeof session.lifecycleRevision === 'string' && typeof session.lastRunId === 'string';
        return log({ stage, outcome: identityReported ? 'session_changed' : 'identity_unconfirmed' });
      }

      stage = 'settlement';
      log({ stage, outcome: 'verified',
        providerStarted: typeof result.providerStarted === 'boolean' ? result.providerStarted : undefined,
      });
      this.recordNativeExecutionTiming(sessionId, {
        runId, gatewaySessionId: binding.nativeSessionId, executionStart: turn?.executionStart,
      }, result);
      await this.automaticErrorRetryLifecycle.reconcileVerifiedWaitTerminal({
        runId, sessionKey: binding.sessionKey, sessionId: binding.nativeSessionId,
        lifecycleGeneration: turn?.lifecycleGeneration ?? event.lifecycleGeneration, executionSettled: true,
        phase: 'error',
        ...(result.stopReason === 'error' ? { stopReason: 'error' } : {}),
        ...(typeof result.error === 'string' ? { error: result.error } : {}),
      }, { client, generation }, 'failed', result.endedAt);
    } catch {
      if (stage === 'settlement') log({ stage, outcome: 'reconcile_failed' });
      else log({ stage, outcome: 'request_failed' });
    }
  }

  private async readRetrySettlementHint(
    client: GatewayClientLike, runId: string,
    binding: { sessionKey: string; nativeSessionId: string | null; lifecycleRevision?: string | null },
    isCurrent: () => boolean, allowPendingRead: boolean, chatFailureCopy?: string,
  ): Promise<NativeWaitResult | undefined> {
    const result = await client.request<NativeWaitResult>('agent.wait', { runId, timeoutMs: 0 },
      { timeoutMs: allowPendingRead ? 3_000 : 4_000 });
    if (!allowPendingRead || result.runId !== runId || !isCurrent()) return result;
    const pending = result.pendingError === true || result.status === 'pending' ||
      (result.status === 'timeout' && result.endedAt === undefined);
    const knownFailure = result.status === 'error' &&
      (isKnownAutomaticRetryFailureCopy(chatFailureCopy) ||
        isKnownAutomaticRetryFailureCopy(normalizeExecutionFailureCopy(result.error)));
    if (!pending && !knownFailure) return result;
    const waited = pending
      ? await client.request<NativeWaitResult>('agent.wait', { runId, timeoutMs: AUTOMATIC_ERROR_RETRY_SETTLEMENT_WAIT_MS },
        { timeoutMs: AUTOMATIC_ERROR_RETRY_SETTLEMENT_WAIT_MS + 2_000 })
      : result;
    const unconfirmed = pending ? result : undefined;
    if (!isFinishedWait(waited, runId) || !binding.nativeSessionId) return unconfirmed;
    const receipt = waited.terminalReceipt;
    if (isRecord(receipt) && receipt.runId === runId && receipt.sessionId === binding.nativeSessionId) return waited;
    // Native wait can report a paused yield without the optional terminal receipt.
    // The caller still verifies the current native session before releasing the retry.
    if (receipt === undefined && isVerifiedPausedWait(waited)) return waited;
    // A provisional failure can acquire an end time without a whole-run
    // terminal. A blocked run may instead be attested by Runtime Services.
    if (!isCurrent() || waited.status !== 'error' || waited.timeoutPhase || binding.lifecycleRevision === undefined)
      return unconfirmed;
    const confirmed = await hasObservedRetryTerminalFailure(client, {
      sessionKey: binding.sessionKey, nativeSessionId: binding.nativeSessionId, lifecycleRevision: binding.lifecycleRevision,
    }, runId, waited);
    return confirmed && isCurrent() ? waited : unconfirmed;
  }

  /** A display final may already have retired the turn while its lifecycle event was lost. */
  private async reconcileRetiredRun(
    sessionId: string, runId: string, client: GatewayClientLike, previousWait?: NativeWaitResult,
  ): Promise<void> {
    const { coordinator } = this.automaticErrorRetryHost;
    const unknown = this.unknownSessionRuns.get(sessionId);
    if (unknown && unknown.runId !== runId) return;
    const currentRetryRun = () => {
      const turn = coordinator.getPresentation(sessionId);
      const run = turn?.runs.at(-1);
      if (run?.runId !== runId) return;
      if (run.attempt > 0 && (turn?.phase === AutomaticErrorRetryPhase.Running || turn?.phase === AutomaticErrorRetryPhase.Unknown ||
          (unknown && turn?.phase === AutomaticErrorRetryPhase.Preparing))) return run;
      if (unknown && (coordinator.getCandidateBinding(sessionId, runId) ||
          (unknown.cancelled && coordinator.getTurn(sessionId, run.chainId)?.outstandingLaunch))) return run;
    };
    const canConfirmOrdinaryAdmission = () => {
      if (!coordinator.ownsRun(runId)) return true;
      const presentation = coordinator.getPresentation(sessionId);
      const last = presentation?.runs.at(-1);
      return last?.runId === runId && last.attempt === 0 &&
        (presentation?.phase === AutomaticErrorRetryPhase.Failed ||
          presentation?.phase === AutomaticErrorRetryPhase.Cancelled ||
          presentation?.phase === AutomaticErrorRetryPhase.Completed);
    };
    const retryRun = currentRetryRun();
    const generation = this.gatewayClientGeneration;
    const retired = this.retiredRunBindings.get(runId);
    if (!retired || retired.clientGeneration !== generation) return;
    const prepared = retired.preparedIdentity;
    const ordinaryBinding = unknown && retired.sessionId === sessionId &&
        retired.gatewaySessionId && prepared?.clientGeneration === generation
      ? { sessionKey: retired.sessionKey, nativeSessionId: retired.gatewaySessionId,
          lifecycleRevision: prepared.lifecycleRevision, clientTurnId: runId }
      : undefined;
    const binding = retryRun ?? (canConfirmOrdinaryAdmission() ? ordinaryBinding : undefined);
    if (!binding ||
        retired.sessionKey !== binding.sessionKey || retired.gatewaySessionId !== binding.nativeSessionId) return;
    // The candidate may expire while the exact read is pending. Its original
    // admission can still settle without reviving an expired retry policy.
    const ordinaryBindingMatches = ordinaryBinding !== undefined && (!retryRun || retryRun.attempt === 0) &&
      binding.lifecycleRevision === ordinaryBinding.lifecycleRevision && binding.clientTurnId === ordinaryBinding.clientTurnId;
    const isRetryRunCurrent = () => retryRun !== undefined && currentRetryRun()?.chainId === retryRun.chainId;
    const currentRetiredBinding = () => {
      if (client !== this.gatewayClient || generation !== this.gatewayClientGeneration ||
          this.activeTurns.has(sessionId) || this.unknownSessionRuns.get(sessionId) !== unknown ||
          !(isRetryRunCurrent() || (ordinaryBindingMatches && canConfirmOrdinaryAdmission()))) return undefined;
      const current = this.retiredRunBindings.get(runId);
      // Later native progress can update the retained sequence without replacing the identity.
      return current?.clientGeneration === generation && current.sessionId === retired.sessionId &&
        current.sessionKey === retired.sessionKey && current.gatewaySessionId === retired.gatewaySessionId &&
        current.preparedIdentity === prepared &&
        (!retired.lifecycleGeneration || current.lifecycleGeneration === retired.lifecycleGeneration)
        ? current : undefined;
    };
    const isCurrent = () => currentRetiredBinding() !== undefined;
    try {
      if (!isCurrent()) return;
      const result = isFinishedWait(previousWait, runId) ? previousWait
        : await this.readRetrySettlementHint(client, runId, binding, isCurrent, true);
      if (!isCurrent() || !isFinishedWait(result, runId) ||
          result.stopReason === 'restart' || result.stopReason === 'superseded' ||
          (result.yielded === true && !isVerifiedPausedWait(result))) return;
      const { session } = await client.request<{ session?: Record<string, unknown> }>(
        'sessions.describe', { key: binding.sessionKey }, { timeoutMs: 3_000 },
      );
      const verifiedRetired = currentRetiredBinding();
      if (!verifiedRetired || session?.key !== binding.sessionKey || session.sessionId !== binding.nativeSessionId ||
          session.lifecycleRevision !== binding.lifecycleRevision || session.lastRunId !== binding.clientTurnId) return;
      const { lifecycleGeneration } = verifiedRetired;
      // Stop retains custody of a yielded run until its original descendants
      // have been handled by the native stop path.
      if (result.yielded === true && unknown?.cancelled) return;
      this.confirmRetiredUnknownAdmission(sessionId, runId);
      if (result.yielded === true) {
        const session = this.store.getSession(sessionId);
        const verifiedIdentity = isRetryRunCurrent() && session && !isSourceGroupedSession(session) ? binding : undefined;
        await this.automaticErrorRetryLifecycle.reconcileVerifiedWaitTerminal({
          runId, sessionKey: binding.sessionKey, sessionId: binding.nativeSessionId,
          lifecycleGeneration, executionSettled: true,
          phase: 'end', yielded: true, livenessState: 'paused', stopReason: 'end_turn',
        }, { client, generation }, 'completed', result.endedAt, verifiedIdentity);
        this.scheduleGoalRecovery(generation);
        return;
      }
      const aborted = result.stopReason === 'aborted' || result.stopReason === 'rpc' ||
        (result.stopReason === 'stop' && result.status !== 'ok');
      const status = aborted ? 'interrupted' : result.status === 'ok' ? 'completed' : 'failed';
      const stopReason = !aborted && (result.status === 'timeout' || result.timeoutPhase) ? 'timeout' : result.stopReason;
      this.recordNativeExecutionTiming(sessionId, verifiedRetired, result);
      await this.automaticErrorRetryLifecycle.reconcileVerifiedWaitTerminal({
        runId, sessionKey: binding.sessionKey, sessionId: binding.nativeSessionId,
        lifecycleGeneration, executionSettled: true,
        phase: status === 'completed' ? 'end' : 'error', aborted,
        ...(typeof stopReason === 'string' ? { stopReason } : {}),
        ...(status === 'failed' && typeof result.error === 'string' ? { error: result.error } : {}),
      }, { client, generation }, status, result.endedAt);
    } catch {
      // A missing or unverified receipt leaves the execution lifecycle unchanged.
    }
  }

  getGatewayClient(): GatewayClientLike | null {
    return this.gatewayClient;
  }

  getGatewayClientGeneration(): number {
    return this.gatewayClientGeneration;
  }

  captureGatewayResponseContext(): GatewayResponseContext | null {
    return runtimeGatewayConnection.captureGatewayResponseContext.call(
      this.runtimeGatewayConnectionContext,
    );
  }

  getRunTerminalReceipt(runId: string): NativeRunTerminalReceipt | null {
    const receipt = this.runTerminalReceipts.get(runId);
    return receipt ? { ...receipt } : null;
  }

  getDiagnosticGatewayInfo(): DiagnosticGatewayInfo | null {
    return this.gatewayClient && this.diagnosticGatewayInfo
      ? { ...this.diagnosticGatewayInfo }
      : null;
  }

  getSessionKeysForSession(sessionId: string, session = this.store.getSession(sessionId)): string[] {
    const keys: string[] = [];
    for (const [key, id] of this.sessionIdBySessionKey.entries()) {
      if (id === sessionId) keys.push(key);
    }
    if (session?.nativeSessionKey && !keys.includes(session.nativeSessionKey)) {
      keys.push(session.nativeSessionKey);
    }
    if (session?.external?.sessionKey && !keys.includes(session.external.sessionKey)) {
      keys.push(session.external.sessionKey);
    }
    if (!session?.nativeSessionKey) {
      const managedKey = buildManagedSessionKey(sessionId, session?.agentId);
      if (!keys.includes(managedKey)) keys.push(managedKey);
    }
    return keys;
  }

  async ensureReady(): Promise<void> {
    await this.ensureGatewayClientReady();
  }

  getSubagentStatuses(
    sessionId?: string,
    forceRefresh = false,
  ): Promise<{
    subagents: GatewaySubagent[];
  }> {
    return runtimeSessionStatus.getSubagentStatuses.call(
      this.runtimeSessionStatusContext,
      sessionId,
      forceRefresh,
    );
  }

  private refreshSubagentStatuses(sessionId: string): Promise<GatewaySubagent[]> {
    return runtimeSessionStatus.refreshSubagentStatuses.call(
      this.runtimeSessionStatusContext,
      sessionId,
    );
  }

  private invalidateSubagentStatusSnapshot(sessionId: string): void {
    return runtimeSessionStatus.invalidateSubagentStatusSnapshot.call(
      this.runtimeSessionStatusContext,
      sessionId,
    );
  }

  async getSessionRuntimeStatus(
    sessionId: string,
    options?: CoworkRuntimeStatusOptions,
  ): Promise<SessionRuntimeStatus> {
    const status = await runtimeSessionStatus.getSessionRuntimeStatus.call(
      this.runtimeSessionStatusContext,
      sessionId,
      options,
    );
    const client = this.gatewayClient;
    const turn = this.activeTurns.get(sessionId);
    const start = turn?.executionStart;
    if (!client || !start) return status;
    const isCurrentStart = () => !this.unknownSessionRuns.has(sessionId) &&
      !this.terminalLifecycleSessionIds.has(sessionId) && start.runId === turn.runId &&
      start.gatewaySessionId === turn.gatewaySessionId &&
      start.gatewayLifecycleGeneration === this.engineManager.getGatewayLifecycleGeneration();
    if (!isCurrentStart()) return status;

    if (this.disconnectedSessionIds.has(sessionId)) {
      // Read-only evidence for the presentation clock while Main retains disconnected custody.
      const key = turn.sessionKey;
      const snapshot = this.runtimeSessionSnapshot;
      let row = snapshot?.known && snapshot.observedAt !== undefined && snapshot.observedAt >= start.startedAt
        ? snapshot.sessions.find(row => row.key === key) : undefined;
      const exactRunsMissing = row?.sessionId === start.gatewaySessionId && row.hasActiveRun === true &&
        !Array.isArray(row.activeRunIds);
      if ((!row || exactRunsMissing) && options?.reconcileDisconnected === true) {
        const clientGeneration = this.gatewayClientGeneration;
        const snapshotGeneration = this.runtimeSessionSnapshotGeneration;
        const described = await client.request<{ session?: Record<string, unknown> | null }>(
          'sessions.describe', { key }, { timeoutMs: 3_000 },
        ).catch((): null => null);
        if (this.gatewayClient !== client || this.gatewayClientGeneration !== clientGeneration ||
            this.runtimeSessionSnapshotGeneration !== snapshotGeneration || this.activeTurns.get(sessionId) !== turn ||
            turn.sessionKey !== key || turn.executionStart !== start || !isCurrentStart()) return status;
        row = described?.session ?? undefined;
        const expectedRevision = turn.preparedIdentity?.lifecycleRevision;
        if (expectedRevision !== undefined && row?.lifecycleRevision !== expectedRevision) return status;
      }
      if (row?.key !== key || row.sessionId !== start.gatewaySessionId || row.hasActiveRun !== true ||
          !Array.isArray(row.activeRunIds) || !row.activeRunIds.includes(start.runId)) return status;
    } else if (!status.known || !status.mainRunning || status.rootRunId !== turn.runId) {
      return status;
    }

    return {
      ...status,
      executionStart: {
        runId: start.runId,
        nativeSessionId: start.gatewaySessionId,
        startedAt: start.startedAt,
        verifiedAt: Date.now(),
      },
    };
  }

  getSessionRuntimeStatuses(
    sessionIds: string[],
    options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
  ): Promise<Record<string, SessionRuntimeStatus>> {
    return runtimeSessionStatus.getSessionRuntimeStatuses.call(
      this.runtimeSessionStatusContext,
      sessionIds,
      options,
    );
  }

  private runtimeRowString(value: unknown): string {
    return runtimeSessionStatus.runtimeRowString.call(this.runtimeSessionStatusContext, value);
  }

  private isRuntimeSessionRowMainActive(row: Record<string, unknown>): boolean {
    return runtimeSessionStatus.isRuntimeSessionRowMainActive.call(
      this.runtimeSessionStatusContext,
      row,
    );
  }

  private isRuntimeSessionRowActive(row: Record<string, unknown>): boolean {
    return runtimeSessionStatus.isRuntimeSessionRowActive.call(
      this.runtimeSessionStatusContext,
      row,
    );
  }

  private reconcileDisconnectedTurn(sessionId: string): Promise<void> {
    const existing = this.disconnectedRecoveryPromises.get(sessionId);
    if (existing) return existing;
    const pending = this.performDisconnectedTurnRecovery(sessionId).finally(() => {
      if (this.disconnectedRecoveryPromises.get(sessionId) === pending) {
        this.disconnectedRecoveryPromises.delete(sessionId);
      }
    });
    this.disconnectedRecoveryPromises.set(sessionId, pending);
    return pending;
  }

  private async performDisconnectedTurnRecovery(sessionId: string, observedFinalRunId?: string): Promise<void> {
    if (!observedFinalRunId && !this.disconnectedSessionIds.has(sessionId)) return;
    const client = this.gatewayClient;
    const turn = this.activeTurns.get(sessionId);
    const retiredRunId = observedFinalRunId ?? this.unknownSessionRuns.get(sessionId)?.runId;
    if (client && retiredRunId && !turn) {
      await this.reconcileRetiredRun(sessionId, retiredRunId, client);
      return;
    }
    if (!client || !turn?.runId || (observedFinalRunId && turn.runId !== observedFinalRunId)) return;
    const generation = this.gatewayClientGeneration;
    const capturedRunId = turn.runId;
    const capturedSessionKey = turn.sessionKey;
    const nativeSessionId = turn.gatewaySessionId;
    const lifecycleGeneration = turn.lifecycleGeneration;
    const retryMetadata = this.automaticErrorRetryHost.coordinator.getRunMetadata(turn.runId);
    let verifiedRetryIdentity: { sessionKey: string; nativeSessionId: string; lifecycleRevision: string | null } | undefined;
    const isCurrent = () => this.gatewayClient === client && this.gatewayClientGeneration === generation &&
      turn.runId === capturedRunId && turn.sessionKey === capturedSessionKey &&
      this.activeTurns.get(sessionId) === turn && turn.gatewaySessionId === nativeSessionId &&
      turn.lifecycleGeneration === lifecycleGeneration;
    const reconcileIfRetired = async (result?: NativeWaitResult): Promise<void> => {
      if (!observedFinalRunId || this.gatewayClient !== client || this.gatewayClientGeneration !== generation ||
          this.activeTurns.has(sessionId) || this.unknownSessionRuns.has(sessionId) || turn.stopRequested) return;
      await this.reconcileRetiredRun(sessionId, observedFinalRunId, client, result);
    };
    const reconcileTerminal = (
      event: GoalLifecycleEvent & { phase: 'end' | 'error'; executionSettled: true },
      status: 'completed' | 'failed' | 'interrupted',
      endedAt?: number,
    ) => this.automaticErrorRetryLifecycle.reconcileVerifiedWaitTerminal(
      event, { client, generation }, status, endedAt, verifiedRetryIdentity,
    );
    const verifyRetryIdentity = async (): Promise<boolean> => {
      if (!retryMetadata) return true;
      const described = await client.request<{ session?: Record<string, unknown> }>(
        'sessions.describe', { key: turn.sessionKey },
      );
      if (!isCurrent() || !nativeSessionId || described.session?.key !== turn.sessionKey ||
        described.session.sessionId !== nativeSessionId || nativeSessionId !== retryMetadata.nativeSessionId ||
        (described.session.lifecycleRevision ?? null) !== retryMetadata.lifecycleRevision) return false;
      verifiedRetryIdentity = {
        sessionKey: turn.sessionKey, nativeSessionId, lifecycleRevision: retryMetadata.lifecycleRevision,
      };
      return true;
    };
    try {
      const unknownRun = this.unknownSessionRuns.get(sessionId);
      if (unknownRun?.cancelled && unknownRun.runId === turn.runId) {
        // Precise identity also cancels native pre-registered admission. Never
        // use a broad stop here: an old cancelled request must not kill a successor.
        if (!await verifyRetryIdentity() || !isCurrent()) return;
        await client.request('sessions.abort', { key: turn.sessionKey, runId: unknownRun.runId });
        if (!isCurrent()) return;
      }
      const result = observedFinalRunId
        ? await this.readRetrySettlementHint(client, capturedRunId, {
            sessionKey: capturedSessionKey, nativeSessionId, lifecycleRevision: retryMetadata?.lifecycleRevision,
          }, isCurrent, true)
        : await client.request<NativeWaitResult>('agent.wait', { runId: capturedRunId, timeoutMs: 0 });
      if (!isCurrent()) return reconcileIfRetired(result);
      if (!result || result.runId !== turn.runId || result.pendingError === true) return;
      if (retryMetadata && ((result.yielded !== true && !Number.isFinite(result.endedAt)) ||
        result.stopReason === 'restart' || result.stopReason === 'superseded')) return;
      if (retryMetadata && (!await verifyRetryIdentity() || !isCurrent())) return reconcileIfRetired(result);
      if (
        result.yielded === true &&
        result.status === 'ok' &&
        !result.error &&
        result.stopReason !== 'aborted' &&
        result.stopReason !== 'rpc'
      ) {
        // Stop still owns descendant cancellation for an admitted turn.
        // The cancelled-unknown path below handles its own exact recovery.
        if (turn.stopRequested && !unknownRun?.cancelled) return;
        // External clients keep their own logical-turn settlement and Stop contract.
        const retrySession = verifiedRetryIdentity && !unknownRun?.cancelled
          ? this.store.getSession(sessionId) : null;
        const settleRetry = retrySession !== null && !isSourceGroupedSession(retrySession);
        // Chat delivery can preserve the paused yield without projecting a stop reason.
        if (settleRetry && !isVerifiedPausedWait(result)) return;
        this.confirmUnknownSessionRunAdmission(sessionId, turn);
        // Yield proves admission, but not whole-session completion. Release the
        // old request identity to normal parent/descendant activity aggregation.
        // Cancelled admission still owns its session fence until queued and
        // descendant work has received the explicit full-session stop.
        if (unknownRun?.cancelled) {
          await this.abortSessionAndSubagents(sessionId, turn, true);
          if (!isCurrent()) return;
          this.goalContinuationCoordinator.confirmStop(sessionId);
        }
        this.cleanupSessionTurn(sessionId);
        this.resolveTurn(sessionId);
        if (!unknownRun?.cancelled) {
          // Native agent.wait reports yielded only from the exact whole-run
          // terminal. Descendants retain native custody after this run settles.
          await reconcileTerminal({
            sessionKey: turn.sessionKey,
            sessionId: turn.gatewaySessionId,
            lifecycleGeneration: turn.lifecycleGeneration,
            runId: turn.runId,
            phase: 'end',
            executionSettled: true,
            yielded: true,
            livenessState: 'paused',
            stopReason: 'end_turn',
          }, 'completed', settleRetry ? result.endedAt : undefined);
        }
        this.scheduleGoalRecovery(this.gatewayClientGeneration);
        return;
      }
      // A plain timeout means no terminal receipt was found, not a failed run.
      if (
        result.status !== 'ok' &&
        result.status !== 'error' &&
        !(result.status === 'timeout' && typeof result.endedAt === 'number')
      )
        return;
      const aborted = result.stopReason === 'aborted' || result.stopReason === 'rpc' ||
        (result.stopReason === 'stop' && result.status !== 'ok');
      const stopReason = !aborted && (result.status === 'timeout' || result.timeoutPhase) ? 'timeout' : result.stopReason;
      this.confirmUnknownSessionRunAdmission(sessionId, turn);
      if (verifiedRetryIdentity && result.yielded !== true && isFinishedWait(result, turn.runId))
        this.recordNativeExecutionTiming(sessionId, turn, result);
      if (this.unknownSessionRuns.get(sessionId)?.runId === turn.runId) {
        this.unknownSessionRuns.delete(sessionId);
      }
      // The lifecycle event may have been lost with the connection as well.
      // Reserve generic recovery before publishing the display final or letting
      // the Goal owner schedule a successor for this same exact predecessor.
      const reconciliation = reconcileTerminal({
        sessionKey: turn.sessionKey,
        sessionId: turn.gatewaySessionId,
        lifecycleGeneration: turn.lifecycleGeneration,
        runId: turn.runId,
        phase: result.status === 'ok' ? 'end' : 'error',
        executionSettled: true,
        aborted,
        ...(stopReason ? { stopReason } : {}),
        ...(result.error ? { error: result.error } : {}),
      }, aborted ? 'interrupted' : result.status === 'ok' ? 'completed' : 'failed', result.endedAt);
      this.handleChatEvent({
        sessionKey: turn.sessionKey,
        runId: turn.runId,
        state: aborted ? 'aborted' : result.status === 'ok' ? 'final' : 'error',
        ...(result.error ? { errorMessage: result.error } : {}),
      });
      await reconciliation;
    } catch {
      // Keep execution outcome unknown when the authority cannot be queried.
      await reconcileIfRetired();
    }
  }

  private invalidateRuntimeSessionSnapshot(): void {
    return runtimeSessionStatus.invalidateRuntimeSessionSnapshot.call(
      this.runtimeSessionStatusContext,
    );
  }

  private getRuntimeSessionSnapshot(
    forceRefresh = false,
    fullScan = false,
  ): Promise<RuntimeSessionSnapshot> {
    return runtimeSessionStatus.getRuntimeSessionSnapshot.call(
      this.runtimeSessionStatusContext,
      forceRefresh,
      fullScan,
    );
  }

  fetchSessionHistoryByKey(
    sessionKey: string,
    fallbackSessionId?: string | null,
    options: {
      forceFullSnapshot?: boolean;
      scheduledTaskRun?: boolean;
      includePendingInputs?: boolean;
      /** Applies to standard authenticated chat-history reads. */
      signal?: AbortSignal;
    } = {},
  ): Promise<runtimeHistory.RuntimeSessionHistory | null> {
    return runtimeHistory.fetchSessionHistoryByKey.call(
      this.runtimeHistoryContext,
      sessionKey,
      fallbackSessionId,
      options,
    );
  }

  private setSessionHistorySnapshot(
    sessionKey: string,
    messages: unknown[],
    deltaCursor: string,
  ): void {
    return runtimeHistory.setSessionHistorySnapshot.call(
      this.runtimeHistoryContext,
      sessionKey,
      messages,
      deltaCursor,
    );
  }

  // ─── Public API ────────────────────────────────────────────────────────

  async generateTitle(
    userIntent: string | null,
    options: CoworkGenerateTitleOptions = {},
  ): Promise<string> {
    const localSessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
    if (!localSessionId) {
      return this.titleGenerator.getFallbackTitle(userIntent);
    }
    const gatewaySessionId = await this.resolveGatewaySessionIdForTitle(localSessionId);
    if (!gatewaySessionId) {
      console.warn(
        '[OpenClawRuntime] Gateway session ID unavailable; using fallback session title',
        { sessionId: localSessionId },
      );
      return this.titleGenerator.getFallbackTitle(userIntent);
    }
    return this.titleGenerator.generateTitle(userIntent, {
      sessionId: gatewaySessionId,
      timeoutMs: options.timeoutMs,
    });
  }

  private async resolveGatewaySessionIdForTitle(
    localSessionId: string,
  ): Promise<string | undefined> {
    try {
      await this.ensureGatewayClientReady();
    } catch {
      return undefined;
    }

    const sessionKey = this.findSessionKeyBySessionId(localSessionId);
    const source = this.store.getSession(localSessionId);
    const client = this.gatewayClient;
    if (!sessionKey || !source || !client) return undefined;
    if (source.historyBinding && source.historyBinding.sessionKey !== sessionKey) return undefined;
    const generation = this.gatewayClientGeneration;
    const identity = (row: typeof source) =>
      JSON.stringify([row.agentId, row.nativeSessionKey, row.historyBinding, row.external]);
    const capturedIdentity = identity(source);
    const expectedSessionId = source.historyBinding?.nativeSessionId;
    const agentId = source.agentId || DEFAULT_MANAGED_AGENT_ID;
    const current = () => {
      const row = this.store.getSession(localSessionId);
      return (
        this.gatewayClient === client &&
        this.gatewayClientGeneration === generation &&
        !!row &&
        identity(row) === capturedIdentity &&
        this.findSessionKeyBySessionId(localSessionId) === sessionKey
      );
    };

    const deadline = Date.now() + TITLE_SESSION_ID_RESOLUTION_TIMEOUT_MS;
    let nextSnapshotAt = 0;
    while (Date.now() <= deadline) {
      if (!current()) return undefined;
      const activeSessionId = this.runtimeRowString(
        this.activeTurns.get(localSessionId)?.gatewaySessionId,
      );
      if (activeSessionId)
        return !expectedSessionId || activeSessionId === expectedSessionId
          ? activeSessionId
          : undefined;

      const now = Date.now();
      if (now >= nextSnapshotAt) {
        type NativeTitleSession = { key?: unknown; sessionId?: unknown; agentId?: unknown };
        let session: NativeTitleSession | null | undefined;
        try {
          session = (
            await client.request<{ session?: NativeTitleSession | null }>(
              'sessions.describe',
              { key: sessionKey, agentId },
              { timeoutMs: Math.max(1, deadline - Date.now()) },
            )
          ).session;
        } catch {
          // Only the existing key may be observed again within the original budget.
        }
        if (!current()) return undefined;
        if (session) {
          if (
            session.key !== sessionKey ||
            (session.agentId !== undefined && session.agentId !== agentId)
          )
            return undefined;
          const nativeSessionId = this.runtimeRowString(session.sessionId);
          if (nativeSessionId)
            return !expectedSessionId || nativeSessionId === expectedSessionId
              ? nativeSessionId
              : undefined;
        }
        nextSnapshotAt = Date.now() + TITLE_SESSION_ID_SNAPSHOT_INTERVAL_MS;
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      await new Promise(resolve =>
        setTimeout(resolve, Math.min(TITLE_SESSION_ID_POLL_INTERVAL_MS, remainingMs)),
      );
    }
    return undefined;
  }

  async patchSessionModel(sessionId: string, model: string, agentId?: string) {
    if (this.store.getSession(sessionId)?.branchCreationPending) {
      return { ok: false as const, error: t('coworkBranchCreationPending') };
    }
    return this.sessionRpc.patchModel(
      sessionId,
      model,
      agentId,
      this.isSessionActive(sessionId) ? 'subsequent-calls' : 'next-turn',
    );
  }

  async getSessionModel(sessionId: string, agentId?: string) {
    return this.sessionRpc.getModel(sessionId, agentId);
  }

  async requestGateway<T>(
    method: string,
    params?: unknown,
    options?: GatewayRequestOptions,
  ): Promise<T> {
    const assertBeforeSend = options?.assertBeforeSend;
    assertBeforeSend?.();
    await this.ensureGatewayClientReady();
    assertBeforeSend?.();
    // Admission stays inside Main; only native transport options cross this boundary.
    return options?.timeoutMs !== undefined
      ? this.requireGatewayClient().request<T>(method, params, { timeoutMs: options.timeoutMs })
      : this.requireGatewayClient().request<T>(method, params);
  }

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly runtimePlanInteractionsContext: RuntimePlanInteractionsContext =
    createPropertyContext<RuntimePlanInteractionsContext>({
      emit: { get: () => this.emit.bind(this) },
      resolveSessionIdBySessionKey: { get: () => this.resolveSessionIdBySessionKey.bind(this) },
      resolvePlanModeSessionId: { get: () => this.resolvePlanModeSessionId.bind(this) },
      resolveAskUserSessionId: { get: () => this.resolveAskUserSessionId.bind(this) },
      terminalAskUserIds: { get: () => this.terminalAskUserIds },
      pendingAskUserRequests: { get: () => this.pendingAskUserRequests },
      pendingAskUserBindings: { get: () => this.pendingAskUserBindings },
      askUserOriginRefresh: { get: () => this.askUserOriginRefresh },
      executionSessionResolver: { get: () => this.executionSessionResolver },
      isNativeOnlyExecutionSource: { get: () => this.isNativeOnlyExecutionSource },
      sendCoworkInteraction: { get: () => this.sendCoworkInteraction.bind(this) },
      toAskUserInteraction: { get: () => this.toAskUserInteraction.bind(this) },
      rememberTerminalAskUser: { get: () => this.rememberTerminalAskUser.bind(this) },
      sendAskUserDismiss: { get: () => this.sendAskUserDismiss.bind(this) },
      gatewayClient: { get: () => this.gatewayClient },
      gatewayClientGeneration: { get: () => this.gatewayClientGeneration },
      cancelUnpersistedPlanRequest: { get: () => this.cancelUnpersistedPlanRequest.bind(this) },
      persistAndVerifyPresentedPlan: { get: () => this.persistAndVerifyPresentedPlan.bind(this) },
      persistPlanReviewAdmission: { get: () => this.persistPlanReviewAdmission.bind(this) },
      store: { get: () => this.store },
      patchPlanModeState: { get: () => this.patchPlanModeState.bind(this) },
      completePlanHandoffResolution: { get: () => this.completePlanHandoffResolution.bind(this) },
      pendingPlanModeRequests: { get: () => this.pendingPlanModeRequests },
      toPlanModeInteraction: { get: () => this.toPlanModeInteraction.bind(this) },
      planResolutionByRequestId: { get: () => this.planResolutionByRequestId },
      isPlanRequestMissing: { get: () => this.isPlanRequestMissing.bind(this) },
      approvedPlanArtifactStore: { get: () => this.approvedPlanArtifactStore },
      startSession: { get: () => this.startSession.bind(this) },
      buildPlanRevisionPrompt: { get: () => this.buildPlanRevisionPrompt.bind(this) },
      activeTurns: { get: () => this.activeTurns },
      stopSessionInternal: { get: () => this.stopSessionInternal.bind(this) },
      invalidateRuntimeSessionSnapshot: {
        get: () => this.invalidateRuntimeSessionSnapshot.bind(this),
      },
      stopPlanningTurnForImplementation: {
        get: () => this.stopPlanningTurnForImplementation.bind(this),
      },
      runTurn: { get: () => this.runTurn.bind(this) },
      buildPlanImplementationPrompt: { get: () => this.buildPlanImplementationPrompt.bind(this) },
      ensureGatewayClientReady: { get: () => this.ensureGatewayClientReady.bind(this) },
      requireGatewayClient: { get: () => this.requireGatewayClient.bind(this) },
      startApprovedPlanImplementation: {
        get: () => this.startApprovedPlanImplementation.bind(this),
      },
      startRecoveredPlanRevision: { get: () => this.startRecoveredPlanRevision.bind(this) },
      readPendingAskUserInteractions: { get: () => this.readPendingAskUserInteractions.bind(this) },
      readPendingPlanModeInteractions: {
        get: () => this.readPendingPlanModeInteractions.bind(this),
      },
      isPlanModeInteraction: { get: () => this.isPlanModeInteraction.bind(this) },
      parseAskUserInteractionRequest: { get: () => this.parseAskUserInteractionRequest.bind(this) },
      resolvePlanModeInteraction: { get: () => this.resolvePlanModeInteraction.bind(this) },
      isSessionActive: { get: () => this.isSessionActive.bind(this) },
      toSessionKey: { get: () => this.toSessionKey.bind(this) },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly runtimeGatewayConnectionContext: RuntimeGatewayConnectionContext =
    createPropertyContext<RuntimeGatewayConnectionContext>({
      gatewayClient: {
        get: () => this.gatewayClient,
        set: value => {
          this.gatewayClient = value;
        },
      },
      ensureGatewayClientReady: { get: () => this.ensureGatewayClientReady.bind(this) },
      automationPermissionVerifiedGeneration: {
        get: () => this.automationPermissionVerifiedGeneration,
        set: value => {
          this.automationPermissionVerifiedGeneration = value;
        },
      },
      gatewayClientGeneration: {
        get: () => this.gatewayClientGeneration,
        set: value => {
          this.gatewayClientGeneration = value;
        },
      },
      requireGatewayClient: { get: () => this.requireGatewayClient.bind(this) },
      stopGatewayClient: { get: () => this.stopGatewayClient.bind(this) },
      gatewayReconnectAttempt: {
        get: () => this.gatewayReconnectAttempt,
        set: value => {
          this.gatewayReconnectAttempt = value;
        },
      },
      scheduleGatewayReconnect: { get: () => this.scheduleGatewayReconnect.bind(this) },
      ensureAutomationPermissionPolicyReady: {
        get: () => this.ensureAutomationPermissionPolicyReady.bind(this),
      },
      gatewayClientInitLock: {
        get: () => this.gatewayClientInitLock,
        set: value => {
          this.gatewayClientInitLock = value;
        },
      },
      _ensureGatewayClientReadyImpl: { get: () => this._ensureGatewayClientReadyImpl.bind(this) },
      engineManager: { get: () => this.engineManager },
      gatewayClientVersion: {
        get: () => this.gatewayClientVersion,
        set: value => {
          this.gatewayClientVersion = value;
        },
      },
      diagnosticGatewayInfo: {
        get: () => this.diagnosticGatewayInfo,
        set: value => {
          this.diagnosticGatewayInfo = value;
        },
      },
      gatewayClientEntryPath: {
        get: () => this.gatewayClientEntryPath,
        set: value => {
          this.gatewayClientEntryPath = value;
        },
      },
      gatewayReadyPromise: {
        get: () => this.gatewayReadyPromise,
        set: value => {
          this.gatewayReadyPromise = value;
        },
      },
      createGatewayClient: { get: () => this.createGatewayClient.bind(this) },
      loadGatewayClientCtor: { get: () => this.loadGatewayClientCtor.bind(this) },
      pendingGatewayClient: {
        get: () => this.pendingGatewayClient,
        set: value => {
          this.pendingGatewayClient = value;
        },
      },
      intentionallyStoppedGatewayClients: { get: () => this.intentionallyStoppedGatewayClients },
      emitDiagnostic: { get: () => this.emitDiagnostic.bind(this) },
      emit: { get: () => this.emit.bind(this) },
      lastTickTimestamp: {
        get: () => this.lastTickTimestamp,
        set: value => {
          this.lastTickTimestamp = value;
        },
      },
      startTickWatchdog: { get: () => this.startTickWatchdog.bind(this) },
      handleGatewayReady: { get: () => this.handleGatewayReady.bind(this) },
      reconcilePendingApprovals: { get: () => this.reconcilePendingApprovals.bind(this) },
      reconcilePendingAskUserInteractions: {
        get: () => this.reconcilePendingAskUserInteractions.bind(this),
      },
      gatewayStoppingIntentionally: {
        get: () => this.gatewayStoppingIntentionally,
        set: value => {
          this.gatewayStoppingIntentionally = value;
        },
      },
      activeTurns: { get: () => this.activeTurns },
      disconnectedSessionIds: { get: () => this.disconnectedSessionIds },
      cleanupGatewayClientState: { get: () => this.cleanupGatewayClientState.bind(this) },
      handleGatewayEvent: { get: () => this.handleGatewayEvent.bind(this) },
      goalContinuationCoordinator: { get: () => this.goalContinuationCoordinator },
      cancelGoalRecovery: { get: () => this.cancelGoalRecovery.bind(this) },
      dismissAllAskUserInteractions: { get: () => this.dismissAllAskUserInteractions.bind(this) },
      cancelGatewayReconnect: { get: () => this.cancelGatewayReconnect.bind(this) },
      stopTickWatchdog: { get: () => this.stopTickWatchdog.bind(this) },
      invalidateRuntimeSessionSnapshot: {
        get: () => this.invalidateRuntimeSessionSnapshot.bind(this),
      },
      stoppedSessions: { get: () => this.stoppedSessions },
      clearAllCompactionInFlight: { get: () => this.clearAllCompactionInFlight.bind(this) },
      lastAgentActivityTimestamp: {
        get: () => this.lastAgentActivityTimestamp,
        set: value => {
          this.lastAgentActivityTimestamp = value;
        },
      },
      subscribeGatewaySessions: { get: () => this.subscribeGatewaySessions.bind(this) },
      recoverActiveGoals: { get: () => this.recoverActiveGoals.bind(this) },
      initialGatewayGoalRecoveryPending: { get: () => this.initialGatewayGoalRecoveryPending },
      appStartedAtMs: { get: () => this.appStartedAtMs },
      tickWatchdogTimer: {
        get: () => this.tickWatchdogTimer,
        set: value => {
          this.tickWatchdogTimer = value;
        },
      },
      checkTickHealth: { get: () => this.checkTickHealth.bind(this) },
      attemptGatewayReconnect: { get: () => this.attemptGatewayReconnect.bind(this) },
      gatewayReconnectTimer: {
        get: () => this.gatewayReconnectTimer,
        set: value => {
          this.gatewayReconnectTimer = value;
        },
      },
      connectGatewayIfNeeded: { get: () => this.connectGatewayIfNeeded.bind(this) },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly runtimeHistoryContext: RuntimeHistoryContext =
    createPropertyContext<RuntimeHistoryContext>({
      gatewayClient: { get: () => this.gatewayClient },
      sessionHistorySnapshots: { get: () => this.sessionHistorySnapshots },
      setSessionHistorySnapshot: { get: () => this.setSessionHistorySnapshot.bind(this) },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly runtimeGoalOperationsContext: RuntimeGoalOperationsContext =
    createPropertyContext<RuntimeGoalOperationsContext>({
      gatewayClientGeneration: { get: () => this.gatewayClientGeneration },
      runtimeSessionSnapshotGeneration: { get: () => this.runtimeSessionSnapshotGeneration },
      store: { get: () => this.store },
      gatewayClient: { get: () => this.gatewayClient },
      getSessionKeysForSession: { get: () => this.getSessionKeysForSession.bind(this) },
      goalContinuationCoordinator: { get: () => this.goalContinuationCoordinator },
      goalMutationOperations: { get: () => this.goalMutationOperations },
      appStartedAtMs: { get: () => this.appStartedAtMs },
      mutateSessionGoal: { get: () => this.mutateSessionGoal.bind(this) },
      executeSessionGoalMutation: { get: () => this.executeSessionGoalMutation.bind(this) },
      requireGatewayClient: { get: () => this.requireGatewayClient.bind(this) },
      prepareSessionKey: { get: () => this.prepareSessionKey.bind(this) },
      rememberSessionKey: { get: () => this.rememberSessionKey.bind(this) },
      performSessionGoalMutation: { get: () => this.performSessionGoalMutation.bind(this) },
      stoppedSessions: { get: () => this.stoppedSessions },
      goalIdsActivatedThisApp: { get: () => this.goalIdsActivatedThisApp },
      ensureActiveTurn: { get: () => this.ensureActiveTurn.bind(this) },
      manuallyStoppedSessions: { get: () => this.manuallyStoppedSessions },
      goalReplacementPromises: { get: () => this.goalReplacementPromises },
      performCompletedGoalReplacement: {
        get: () => this.performCompletedGoalReplacement.bind(this),
      },
      goalRecoveryGeneration: {
        get: () => this.goalRecoveryGeneration,
        set: value => {
          this.goalRecoveryGeneration = value;
        },
      },
      goalRecoveryTimer: {
        get: () => this.goalRecoveryTimer,
        set: value => {
          this.goalRecoveryTimer = value;
        },
      },
      goalRecoveryRequested: {
        get: () => this.goalRecoveryRequested,
        set: value => {
          this.goalRecoveryRequested = value;
        },
      },
      getRuntimeSessionSnapshot: { get: () => this.getRuntimeSessionSnapshot.bind(this) },
      scheduleGoalRecovery: { get: () => this.scheduleGoalRecovery.bind(this) },
      runtimeRowString: { get: () => this.runtimeRowString.bind(this) },
      activeTurns: { get: () => this.activeTurns },
      isSessionActive: { get: () => this.isSessionActive.bind(this) },
      goalSessionsActivatingThisApp: { get: () => this.goalSessionsActivatingThisApp },
      initialGatewayGoalRecoveryPending: {
        get: () => this.initialGatewayGoalRecoveryPending,
        set: value => {
          this.initialGatewayGoalRecoveryPending = value;
        },
      },
      recoverActiveGoals: { get: () => this.recoverActiveGoals.bind(this) },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly runtimeSessionStatusContext: RuntimeSessionStatusContext =
    createPropertyContext<RuntimeSessionStatusContext>({
      subagentStatusCache: { get: () => this.subagentStatusCache },
      subagentStatusRefreshes: { get: () => this.subagentStatusRefreshes },
      refreshSubagentStatuses: { get: () => this.refreshSubagentStatuses.bind(this) },
      ensureGatewayClientReady: { get: () => this.ensureGatewayClientReady.bind(this) },
      gatewayClient: { get: () => this.gatewayClient },
      gatewayClientGeneration: { get: () => this.gatewayClientGeneration },
      captureGatewayResponseContext: { get: () => this.captureGatewayResponseContext.bind(this) },
      targetedSessionStatusChecks: { get: () => this.targetedSessionStatusChecks },
      targetedSessionStatusWarnings: { get: () => this.targetedSessionStatusWarnings },
      unknownSessionRuns: { get: () => this.unknownSessionRuns },
      subagentStatusGenerations: { get: () => this.subagentStatusGenerations },
      getSessionKeysForSession: { get: () => this.getSessionKeysForSession.bind(this) },
      store: { get: () => this.store },
      invalidateSubagentStatusSnapshot: {
        get: () => this.invalidateSubagentStatusSnapshot.bind(this),
      },
      getSessionRuntimeStatuses: { get: () => this.getSessionRuntimeStatuses.bind(this) },
      disconnectedSessionIds: { get: () => this.disconnectedSessionIds },
      disconnectedRecoveryPromises: { get: () => this.disconnectedRecoveryPromises },
      reconcileDisconnectedTurn: { get: () => this.reconcileDisconnectedTurn.bind(this) },
      goalContinuationCoordinator: { get: () => this.goalContinuationCoordinator },
      isSessionActive: { get: () => this.isSessionActive.bind(this) },
      getActiveRunId: { get: () => (sessionId: string) => {
        const turn = this.activeTurns.get(sessionId);
        return turn?.gatewaySessionId && turn.lastAgentSeq >= 0 ? turn.runId : undefined;
      } },
      compactionInFlightSessionIds: { get: () => this.compactionInFlightSessionIds },
      rootRunIdBySession: { get: () => this.rootRunIdBySession },
      getRuntimeSessionSnapshot: { get: () => this.getRuntimeSessionSnapshot.bind(this) },
      runtimeRowString: { get: () => this.runtimeRowString.bind(this) },
      isRuntimeSessionRowMainActive: { get: () => this.isRuntimeSessionRowMainActive.bind(this) },
      isRuntimeSessionRowActive: { get: () => this.isRuntimeSessionRowActive.bind(this) },
      runtimeSessionSnapshot: {
        get: () => this.runtimeSessionSnapshot,
        set: value => {
          this.runtimeSessionSnapshot = value;
        },
      },
      runtimeSessionSnapshotGeneration: {
        get: () => this.runtimeSessionSnapshotGeneration,
        set: value => {
          this.runtimeSessionSnapshotGeneration = value;
        },
      },
      runtimeSessionSnapshotPromise: {
        get: () => this.runtimeSessionSnapshotPromise,
        set: value => {
          this.runtimeSessionSnapshotPromise = value;
        },
      },
      runtimeSessionSnapshotQueuedRefresh: {
        get: () => this.runtimeSessionSnapshotQueuedRefresh,
        set: value => {
          this.runtimeSessionSnapshotQueuedRefresh = value;
        },
      },
      lastRuntimeStatusWarningAt: {
        get: () => this.lastRuntimeStatusWarningAt,
        set: value => {
          this.lastRuntimeStatusWarningAt = value;
        },
      },
    });

  // Resolve dependencies at call time so cancellation, session changes, and teardown stay authoritative.
  private readonly runtimeGatewayEventsContext: RuntimeGatewayEventsContext =
    createPropertyContext<RuntimeGatewayEventsContext>({
      emit: { get: () => this.emit.bind(this) },
      gatewayClient: { get: () => this.gatewayClient },
      gatewayClientGeneration: { get: () => this.gatewayClientGeneration },
      gatewayLifecycleGeneration: { get: () => this.engineManager.getGatewayLifecycleGeneration() },
      sessionActivityChecks: { get: () => this.sessionActivityChecks },
      targetedSessionStatusChecks: { get: () => this.targetedSessionStatusChecks },
      lastTickTimestamp: {
        get: () => this.lastTickTimestamp,
        set: value => {
          this.lastTickTimestamp = value;
        },
      },
      handleChatEvent: { get: () => this.handleChatEvent.bind(this) },
      lastAgentActivityTimestamp: {
        get: () => this.lastAgentActivityTimestamp,
        set: value => {
          this.lastAgentActivityTimestamp = value;
        },
      },
      handleAgentEvent: { get: () => this.handleAgentEvent.bind(this) },
      handleSessionMessageEvent: { get: () => this.handleSessionMessageEvent.bind(this) },
      handleAskUserRequested: { get: () => this.handleAskUserRequested.bind(this) },
      handleAskUserResolved: { get: () => this.handleAskUserResolved.bind(this) },
      handlePlanModeRequested: { get: () => this.handlePlanModeRequested.bind(this) },
      handlePlanModeResolved: { get: () => this.handlePlanModeResolved.bind(this) },
      handleExecApprovalRequested: { get: () => this.handleExecApprovalRequested.bind(this) },
      broadcastApproval: { get: () => this.broadcastApproval.bind(this) },
      handlePluginApprovalRequested: { get: () => this.handlePluginApprovalRequested.bind(this) },
      handleSessionOperationEvent: { get: () => this.handleSessionOperationEvent.bind(this) },
      handleSessionsChangedEvent: { get: () => this.handleSessionsChangedEvent.bind(this) },
      resolveSessionIdBySessionKey: { get: () => this.resolveSessionIdBySessionKey.bind(this) },
      invalidateSubagentStatusSnapshot: {
        get: () => this.invalidateSubagentStatusSnapshot.bind(this),
      },
      subagentStatusCache: { get: () => this.subagentStatusCache },
      subagentStatusRefreshes: { get: () => this.subagentStatusRefreshes },
      sessionIdByRunId: { get: () => this.sessionIdByRunId },
      isRecentTerminalRun: { get: () => this.isRecentTerminalRun.bind(this) },
      isAnnounceRunId: { get: () => this.isAnnounceRunId.bind(this) },
      ensureActiveTurn: { get: () => this.ensureActiveTurn.bind(this) },
      activeTurns: { get: () => this.activeTurns },
      unknownSessionRuns: { get: () => this.unknownSessionRuns },
      reconcileDisconnectedTurn: { get: () => this.reconcileDisconnectedTurn.bind(this) },
      confirmUnknownSessionRunAdmission: {
        get: () => this.confirmUnknownSessionRunAdmission.bind(this),
      },
      rememberTerminalTurn: { get: () => this.rememberTerminalTurn.bind(this) },
      observeRunTerminal: { get: () => this.observeRunTerminal.bind(this) },
      isDirectVisibleChildTurn: { get: () => this.isDirectVisibleChildTurn.bind(this) },
      forwardGoalLifecycle: { get: () => this.forwardGoalLifecycle.bind(this) },
      deferRetryError: { get: () => this.deferRetryError.bind(this) },
      verifyRetryChatFailure: { get: () => this.verifyRetryChatFailure.bind(this) },
      cancelAutomaticErrorRetry: { get: () => this.cancelAutomaticErrorRetry.bind(this) },
      cleanupSessionTurn: { get: () => this.cleanupSessionTurn.bind(this) },
      store: { get: () => this.store },
      terminalLifecycleSessionIds: { get: () => this.terminalLifecycleSessionIds },
      terminalLifecycleErrorSessionIds: { get: () => this.terminalLifecycleErrorSessionIds },
      resolveTurn: { get: () => this.resolveTurn.bind(this) },
      goalContinuationCoordinator: { get: () => this.goalContinuationCoordinator },
      classifyMainAgentEvent: { get: () => this.classifyMainAgentEvent.bind(this) },
      rootRunIdBySession: { get: () => this.rootRunIdBySession },
      handleCompactionPhase: { get: () => this.handleCompactionPhase.bind(this) },
      scheduleLifecycleEndFallback: { get: () => this.scheduleLifecycleEndFallback.bind(this) },
      sessionExecApprovalGrants: { get: () => this.sessionExecApprovalGrants },
      clearCompactionInFlight: { get: () => this.clearCompactionInFlight.bind(this) },
      compactionInFlightSessionIds: { get: () => this.compactionInFlightSessionIds },
      lifecycleEndFallbackTimers: { get: () => this.lifecycleEndFallbackTimers },
      invalidateRuntimeSessionSnapshot: {
        get: () => this.invalidateRuntimeSessionSnapshot.bind(this),
      },
      scheduleGoalRecovery: { get: () => this.scheduleGoalRecovery.bind(this) },
    });
}
