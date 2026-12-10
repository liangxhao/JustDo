import { randomUUID } from 'crypto';
import { BrowserWindow } from 'electron';

import {
  GoalExecutionPhase,
  type GoalExecutionSnapshot,
  type GoalFeedbackPreparationResult,
  isDefinitiveSessionGoalGatewayError,
  normalizeSessionGoal,
  type SessionGoal,
  sessionGoalGatewayRejectionReason,
  SessionGoalIpc,
  SessionGoalMutationAction,
  type SessionGoalMutationOutcome,
  type SessionGoalMutationRequest,
  type SessionGoalMutationResult,
  SessionGoalStatus,
} from '../../../shared/cowork/sessionGoal';
import { t } from '../../core/i18n';
import { coworkLog } from '../../cowork/coworkLogger';
import type { CoworkStore } from '../../data/coworkStore';
import { GoalContinuationCoordinator } from '../../openclaw/goals/goalContinuationCoordinator';
import {
  buildManagedSessionKey,
  DEFAULT_MANAGED_AGENT_ID,
} from '../../openclaw/sessions/openclawSessionKeys';
import { isRecord } from '../gateway/helpers';
import type { GatewayClientLike, SessionTurn } from '../gateway/types';
import type { CoworkPreparedSession, CoworkPrepareSessionOptions } from '../types';
import {
  readActiveRunIds,
  RetainedSessionGoalMutation,
  RUNTIME_SESSION_PAGE_SIZE,
  RuntimeSessionSnapshot,
} from './runtimeAdapterSupport';
import { OPENCLAW_COMPACT_SESSION_ROW_MODE, parseSessionsListPageV2026_10_6 } from './wire/v2026_10_6';

export interface GoalRecoveryOptions {
  stopGoalsCreatedBeforeMs?: number;
  sessionIds?: readonly string[];
}

export type GoalRecoverySessionBinding = Pick<ReturnType<CoworkStore['listSessions']>[number],
  'nativeSessionKey' | 'external' | 'agentId'>;

export interface RuntimeGoalOperationsContext {
  readonly gatewayClientGeneration: number;
  readonly runtimeSessionSnapshotGeneration: number;
  readonly appStartedAtMs: number;
  readonly store: CoworkStore;
  readonly gatewayClient: GatewayClientLike | null;
  readonly sessionIdBySessionKey: ReadonlyMap<string, string>;
  readonly getSessionKeysForSession: (sessionId: string, session?: GoalRecoverySessionBinding | null,
    capturedKeys?: readonly string[]) => string[];
  readonly goalContinuationCoordinator: GoalContinuationCoordinator;
  readonly goalMutationOperations: Map<string, RetainedSessionGoalMutation>;
  readonly mutateSessionGoal: (
    sessionId: string,
    request: SessionGoalMutationRequest,
  ) => Promise<SessionGoalMutationOutcome>;
  readonly executeSessionGoalMutation: (
    sessionId: string,
    operation: RetainedSessionGoalMutation,
  ) => Promise<SessionGoalMutationOutcome>;
  readonly requireGatewayClient: () => GatewayClientLike;
  readonly prepareSessionKey: (
    sessionId: string,
    sessionKey: string,
    options?: CoworkPrepareSessionOptions,
  ) => Promise<CoworkPreparedSession>;
  readonly rememberSessionKey: (sessionId: string, sessionKey: string) => void;
  readonly performSessionGoalMutation: (
    sessionId: string,
    request: SessionGoalMutationRequest,
    params: Record<string, unknown>,
  ) => Promise<SessionGoalMutationOutcome>;
  readonly stoppedSessions: Map<string, number>;
  readonly goalIdsActivatedThisApp: Set<string>;
  readonly ensureActiveTurn: (sessionId: string, sessionKey: string, runId: string) => void;
  readonly manuallyStoppedSessions: Set<string>;
  readonly goalReplacementPromises: Map<string, Promise<GoalFeedbackPreparationResult>>;
  readonly performCompletedGoalReplacement: (
    sessionId: string,
    expectedGoalId: string,
    preparedObjective?: string,
  ) => Promise<GoalFeedbackPreparationResult>;
  goalRecoveryGeneration: number | null;
  goalRecoveryRequested: boolean;
  readonly goalRecoverySessionIds: Set<string>;
  goalRecoveryTimer: NodeJS.Timeout | null;
  readonly getRuntimeSessionSnapshot: (
    forceRefresh?: boolean,
    fullScan?: boolean,
  ) => Promise<RuntimeSessionSnapshot>;
  readonly scheduleGoalRecovery: (
    generation: number,
    options?: GoalRecoveryOptions,
  ) => void;
  readonly runtimeRowString: (value: unknown) => string;
  readonly activeTurns: Map<string, SessionTurn>;
  readonly isSessionActive: (sessionId: string) => boolean;
  readonly goalSessionsActivatingThisApp: Set<string>;
  initialGatewayGoalRecoveryPending: boolean;
  readonly recoverActiveGoals: (
    generation: number,
    options?: GoalRecoveryOptions,
  ) => Promise<void>;
}

export async function persistTerminalGoalSnapshot(
  this: RuntimeGoalOperationsContext,
  snapshot: GoalExecutionSnapshot,
): Promise<void> {
  if (!snapshot.goalId && !snapshot.runId) return;
  const generation = this.gatewayClientGeneration;
  const session = this.store.getSession(snapshot.sessionId);
  const client = this.gatewayClient;
  if (!session || !client) return;
  const binding = goalMutationBinding(session);
  const boundKey = session.historyBinding?.sessionKey || session.nativeSessionKey;
  const turn = this.activeTurns.get(snapshot.sessionId);
  const activeTurn = turn?.runId === snapshot.runId ? turn : undefined;
  const nativeSessionId = session.historyBinding?.nativeSessionId ?? activeTurn?.gatewaySessionId;
  const candidateKeys = new Set(boundKey ? [boundKey] : [
    ...this.getSessionKeysForSession(snapshot.sessionId),
    buildManagedSessionKey(snapshot.sessionId, DEFAULT_MANAGED_AGENT_ID),
  ]);
  const isCurrent = () =>
    this.gatewayClient === client && this.gatewayClientGeneration === generation &&
      this.goalContinuationCoordinator.getSnapshot(snapshot.sessionId) === snapshot &&
      goalMutationBinding(this.store.getSession(snapshot.sessionId)) === binding;

  for (const delayMs of [0, 100, 250, 500, 1_000] as const) {
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    if (!isCurrent()) return;
    for (const candidateKey of candidateKeys) {
      try {
        const { session: row } = await client.request<{ session?: Record<string, unknown> | null }>(
          'sessions.describe',
          { key: candidateKey },
        );
        if (!isCurrent()) return;
        if (
          !row || row.key !== candidateKey || typeof row.sessionId !== 'string' ||
          !row.sessionId.trim() || (nativeSessionId && row.sessionId !== nativeSessionId)
        ) continue;
        const goal = normalizeSessionGoal(row.goal);
        if (!goal || !goalMatchesTerminalPhase(goal, snapshot.phase)) continue;
        const sameRun = snapshot.runId !== undefined && row.lastRunId === snapshot.runId;
        if (goal.id !== snapshot.goalId && !sameRun) continue;
        this.goalContinuationCoordinator.restoreSnapshot({
          ...snapshot, goalId: goal.id, identityPending: false,
        });
        return;
      } catch {
        // A later retry or reconnect recovery can converge the snapshot.
        if (!isCurrent()) return;
      }
    }
  }
}

function goalMatchesTerminalPhase(goal: SessionGoal, phase: GoalExecutionPhase): boolean {
  switch (phase) {
    case GoalExecutionPhase.AwaitingConfirmation:
      return goal.status === SessionGoalStatus.Complete;
    case GoalExecutionPhase.AwaitingInput:
      return goal.status === SessionGoalStatus.Blocked ||
        goal.status === SessionGoalStatus.UsageLimited ||
        goal.status === SessionGoalStatus.BudgetLimited;
    case GoalExecutionPhase.Stopped:
      return goal.status === SessionGoalStatus.Active || goal.status === SessionGoalStatus.Paused;
    default:
      return false;
  }
}

function goalMutationBinding(session: ReturnType<CoworkStore['getSession']>): string | null {
  return session ? JSON.stringify([
    session.agentId, session.nativeSessionKey, session.historyBinding, session.external,
    session.branchCreationPending,
  ]) : null;
}

export async function mutateSessionGoal(
  this: RuntimeGoalOperationsContext,
  sessionId: string,
  request: SessionGoalMutationRequest,
): Promise<SessionGoalMutationOutcome> {
  const session = this.store.getSession(sessionId);
  if (!session) throw new Error('Session not found');
  const signature = JSON.stringify([
    request.action,
    request.goalId,
    request.action === 'edit'
      ? request.objective
      : request.action === 'clear'
        ? null
        : (request.note ?? null),
  ]);
  const retained = this.goalMutationOperations.get(sessionId);
  if (retained?.retired === 'expired' && !retained.promise) {
    // Expiry says nothing about the original commit. This explicit request only
    // refreshes the canonical Goal; a subsequent human decision gets a new ID.
    const client = this.requireGatewayClient();
    const generation = this.gatewayClientGeneration;
    await client.request('sessions.describe', { key: retained.params.sessionKey });
    if (this.gatewayClient !== client || this.gatewayClientGeneration !== generation) {
      throw new Error('Gateway connection changed while reviewing an expired Goal operation');
    }
    if (this.goalMutationOperations.get(sessionId) === retained) {
      this.goalMutationOperations.delete(sessionId);
    }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(SessionGoalIpc.Changed, { sessionId });
    }
    throw new Error('Goal operation expired; review the refreshed Goal before trying again');
  }
  if (retained) {
    const client = this.gatewayClient;
    const generation = this.gatewayClientGeneration;
    const pending = this.executeSessionGoalMutation(sessionId, retained);
    if (retained.signature === signature) return pending;
    // Finish the exact prior operation before resolving the new user's action.
    try {
      await pending;
    } catch (error) {
      if (
        !isDefinitiveSessionGoalGatewayError(error) ||
        this.goalMutationOperations.get(sessionId) === retained ||
        this.gatewayClient !== client || this.gatewayClientGeneration !== generation
      ) throw error;
    }
    return this.mutateSessionGoal(sessionId, request);
  }

  const client = this.requireGatewayClient();
  const generation = this.gatewayClientGeneration;
  const sourceBinding = goalMutationBinding(session);
  const assertSourceCurrent = () => {
    if (
      this.gatewayClient !== client || this.gatewayClientGeneration !== generation ||
      goalMutationBinding(this.store.getSession(sessionId)) !== sourceBinding
    ) throw new Error('Gateway session changed while locating the Goal');
  };
  const historyBinding = session.historyBinding;
  const boundKey = historyBinding?.sessionKey || session.nativeSessionKey;
  const candidateKeys = boundKey ? [boundKey] : [
    ...this.getSessionKeysForSession(sessionId),
    buildManagedSessionKey(sessionId, session.agentId || DEFAULT_MANAGED_AGENT_ID),
    buildManagedSessionKey(sessionId, DEFAULT_MANAGED_AGENT_ID),
  ];
  let target:
    | {
        sessionKey: string;
        gatewaySessionId: string;
        agentId: string;
      }
    | undefined;
  for (const candidateKey of new Set(candidateKeys)) {
    const result = await client.request<{
      session?: { key?: string; sessionId?: string; goal?: unknown } | null;
    }>('sessions.describe', { key: candidateKey });
    const goal = normalizeSessionGoal(result.session?.goal);
    if (!result.session || goal?.id !== request.goalId) continue;
    const gatewaySessionId = result.session.sessionId?.trim();
    if (!gatewaySessionId) throw new Error('Gateway session has no sessionId');
    const sessionKey = result.session.key?.trim() || candidateKey;
    if (historyBinding
      ? sessionKey !== historyBinding.sessionKey || gatewaySessionId !== historyBinding.nativeSessionId
      : boundKey && sessionKey !== boundKey) continue;
    target = {
      sessionKey,
      gatewaySessionId,
      agentId: session.agentId || DEFAULT_MANAGED_AGENT_ID,
    };
    break;
  }
  if (!target) throw new Error('The displayed goal is no longer current');
  assertSourceCurrent();
  if (request.action === SessionGoalMutationAction.Resume || (session.nativeSessionKey && !session.historyBinding)) {
    await this.prepareSessionKey(sessionId, target.sessionKey);
    assertSourceCurrent();
  } else if (session.branchCreationPending) {
    throw new Error(t('coworkBranchCreationPending'));
  }
  // Target lookup or preparation can race with another user's mutation.
  if (this.goalMutationOperations.has(sessionId)) return this.mutateSessionGoal(sessionId, request);
  this.rememberSessionKey(sessionId, target.sessionKey);

  const identity = {
    sessionKey: target.sessionKey,
    agentId: target.agentId,
    sessionId: target.gatewaySessionId,
    goalId: request.goalId,
    operationId: randomUUID(),
    issuedAtMs: Date.now(),
  };
  const params =
    request.action === 'clear'
      ? identity
      : request.action === 'edit'
        ? { ...identity, action: request.action, objective: request.objective }
        : {
            ...identity,
            action: request.action,
            ...(request.note ? { note: request.note } : {}),
          };
  const operation = { request, signature, params };
  this.goalMutationOperations.set(sessionId, operation);
  return this.executeSessionGoalMutation(sessionId, operation);
}

export function executeSessionGoalMutation(
  this: RuntimeGoalOperationsContext,
  sessionId: string,
  operation: RetainedSessionGoalMutation,
): Promise<SessionGoalMutationOutcome> {
  if (operation.promise) return operation.promise;
  const promise = this.performSessionGoalMutation(
    sessionId,
    operation.request,
    operation.params,
  ).finally(() => {
    if (this.goalMutationOperations.get(sessionId) === operation) {
      operation.promise = undefined;
    }
  });
  operation.promise = promise;
  return promise;
}

export async function performSessionGoalMutation(
  this: RuntimeGoalOperationsContext,
  sessionId: string,
  request: SessionGoalMutationRequest,
  params: Record<string, unknown>,
): Promise<SessionGoalMutationOutcome> {
  const client = this.requireGatewayClient();
  const generation = this.gatewayClientGeneration;
  const capturedIdentity = goalMutationBinding(this.store.getSession(sessionId));
  const method = request.action === 'clear' ? 'sessions.goal.clear' : 'sessions.goal.update';
  let rawMutation: SessionGoalMutationResult;
  try {
    rawMutation = await client.request<SessionGoalMutationResult>(method, params);
  } catch (error) {
    const operation = this.goalMutationOperations.get(sessionId);
    if (operation?.params === params && sessionGoalGatewayRejectionReason(error) === 'expired') {
      operation.retired = 'expired';
    }
    if (
      isDefinitiveSessionGoalGatewayError(error) &&
      this.goalMutationOperations.get(sessionId)?.params === params
    ) {
      this.goalMutationOperations.delete(sessionId);
    }
    throw error;
  }
  const rejectMismatchedReceipt = (): never => {
    // A mismatched response cannot prove whether this operation committed.
    throw new Error('Gateway returned a mismatched goal mutation receipt');
  };
  if (
    rawMutation.operationId !== params.operationId ||
    rawMutation.action !== request.action ||
    rawMutation.goalId !== request.goalId ||
    rawMutation.sessionId !== params.sessionId ||
    (request.action === 'clear'
      ? rawMutation.status !== 'cleared'
      : request.action === 'resume'
        ? rawMutation.status !== 'started' ||
          rawMutation.runId?.trim() !== String(params.operationId)
        : rawMutation.status !== 'updated')
  ) {
    rejectMismatchedReceipt();
  }

  const mutationGoal = normalizeSessionGoal(rawMutation.goal);
  if (mutationGoal && mutationGoal.id !== request.goalId) {
    rejectMismatchedReceipt();
  }
  const mutationRunId = rawMutation.runId?.trim() || undefined;
  let goal = request.action === 'clear' ? null : (mutationGoal ?? null);
  let activeRunIds: string[] = [];
  if (rawMutation.replayed || (request.action !== 'clear' && !goal)) {
    const described = await client.request<{
      session?: { key?: unknown; sessionId?: unknown; activeRunIds?: unknown; goal?: unknown } | null;
    }>('sessions.describe', { key: params.sessionKey, agentId: params.agentId });
    if (described.session?.key !== params.sessionKey || described.session.sessionId !== params.sessionId)
      throw new Error('Gateway session changed while reconciling the Goal operation');
    goal = normalizeSessionGoal(described.session?.goal) ?? null;
    if (rawMutation.replayed && request.action === 'resume' && goal?.id === request.goalId &&
      goal.status === SessionGoalStatus.Active && (!Array.isArray(described.session.activeRunIds) ||
        !described.session.activeRunIds.every(id => typeof id === 'string' && id.trim())))
      throw new Error('Goal replay activity is still unconfirmed');
    activeRunIds = readActiveRunIds(described.session.activeRunIds);
  }
  if (this.gatewayClient !== client || this.gatewayClientGeneration !== generation ||
    goalMutationBinding(this.store.getSession(sessionId)) !== capturedIdentity) {
    throw new Error('Gateway connection changed while reconciling the Goal operation');
  }
  const mutation: SessionGoalMutationResult = {
    operationId: rawMutation.operationId,
    action: rawMutation.action,
    sessionId: rawMutation.sessionId,
    goalId: rawMutation.goalId,
    status: rawMutation.status,
    ...(mutationGoal ? { goal: mutationGoal } : {}),
    ...(mutationRunId ? { runId: mutationRunId } : {}),
    ...(rawMutation.replayed ? { replayed: true } : {}),
  };

  let execution: GoalExecutionSnapshot | undefined;
  const resumeRunIsCurrent =
    !mutation.replayed || (!!mutation.runId && activeRunIds.includes(mutation.runId));
  if (
    request.action === 'resume' &&
    mutation.runId &&
    goal?.id === request.goalId &&
    goal?.status === SessionGoalStatus.Active &&
    resumeRunIsCurrent
  ) {
    this.stoppedSessions.delete(sessionId);
    this.goalIdsActivatedThisApp.add(`${sessionId}:${goal.id}`);
    this.ensureActiveTurn(sessionId, String(params.sessionKey), mutation.runId);
    const turn = this.activeTurns.get(sessionId);
    if (turn?.runId === mutation.runId) turn.gatewaySessionId = mutation.sessionId;
    this.goalContinuationCoordinator.restoreRunning(
      sessionId, goal.id, mutation.runId, goal.continuationTurns,
    );
    execution = this.goalContinuationCoordinator.getSnapshot(sessionId) ?? undefined;
  } else if (!goal) {
    this.stoppedSessions.delete(sessionId);
    this.manuallyStoppedSessions.delete(sessionId);
    this.goalContinuationCoordinator.clearSession(sessionId);
    this.store.clearGoalExecutionSnapshot?.(sessionId);
  } else {
    this.goalContinuationCoordinator.synchronizeGoal(sessionId, goal, {
      preserveStopped: request.action === 'edit',
    });
    execution = this.goalContinuationCoordinator.getSnapshot(sessionId) ?? undefined;
  }

  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(SessionGoalIpc.Changed, { sessionId });
  }
  const operation = this.goalMutationOperations.get(sessionId);
  if (operation?.params === params) this.goalMutationOperations.delete(sessionId);
  return { mutation, goal, ...(execution ? { execution } : {}) };
}

export async function restartCompletedGoalForFeedback(
  this: RuntimeGoalOperationsContext,
  sessionId: string,
  expectedGoalId: string,
  preparedObjective?: string,
): Promise<GoalFeedbackPreparationResult> {
  const existing = this.goalReplacementPromises.get(sessionId);
  if (existing) return existing;
  const replacement = this.performCompletedGoalReplacement(
    sessionId,
    expectedGoalId,
    preparedObjective,
  );
  this.goalReplacementPromises.set(sessionId, replacement);
  try {
    return await replacement;
  } finally {
    if (this.goalReplacementPromises.get(sessionId) === replacement) {
      this.goalReplacementPromises.delete(sessionId);
    }
  }
}

export async function performCompletedGoalReplacement(
  this: RuntimeGoalOperationsContext,
  sessionId: string,
  expectedGoalId: string,
  preparedObjective?: string,
): Promise<GoalFeedbackPreparationResult> {
  const session = this.store.getSession(sessionId);
  if (!session) throw new Error('Session not found');
  const client = this.requireGatewayClient();
  const generation = this.gatewayClientGeneration;
  const candidateKeys = [
    ...this.getSessionKeysForSession(sessionId),
    buildManagedSessionKey(sessionId, session.agentId || DEFAULT_MANAGED_AGENT_ID),
    buildManagedSessionKey(sessionId, DEFAULT_MANAGED_AGENT_ID),
  ];
  let sessionKey = '';
  let completedGoal: SessionGoal | null = null;
  let observedGoal: SessionGoal | null = null;
  const convergenceDelays = [0, 100, 250, 500] as const;
  for (const delayMs of convergenceDelays) {
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    let expectedGoalStillActive = false;
    for (const candidateKey of new Set(candidateKeys)) {
      const result = await client.request<{ session?: { key?: string; goal?: unknown } | null }>(
        'sessions.describe',
        { key: candidateKey },
      );
      const goal = normalizeSessionGoal(result.session?.goal);
      if (!goal) {
        sessionKey ||= result.session?.key?.trim() || candidateKey;
        continue;
      }
      observedGoal = goal;
      if (goal.id !== expectedGoalId) continue;
      if (goal.status === SessionGoalStatus.Active) expectedGoalStillActive = true;
      if (goal.status !== SessionGoalStatus.Complete) continue;
      sessionKey = result.session?.key?.trim() || candidateKey;
      completedGoal = goal;
      break;
    }
    if (completedGoal) break;
    if (
      !expectedGoalStillActive ||
      this.goalContinuationCoordinator.getSnapshot(sessionId)?.phase !==
        GoalExecutionPhase.AwaitingConfirmation
    ) {
      break;
    }
    if (generation !== this.gatewayClientGeneration) {
      throw new Error('OpenClaw Gateway connection changed');
    }
  }
  if (!sessionKey || !completedGoal) {
    const fallbackObjective = preparedObjective?.trim();
    if (!observedGoal && fallbackObjective) {
      const retained = this.goalMutationOperations.get(sessionId);
      if (
        retained?.request.action === 'clear' &&
        retained.request.goalId === expectedGoalId &&
        !retained.promise
      ) {
        this.goalMutationOperations.delete(sessionId);
      }
      return { objective: fallbackObjective };
    }
    throw new Error('The completed goal changed before feedback could be submitted');
  }
  this.rememberSessionKey(sessionId, sessionKey);

  const cleared = await this.mutateSessionGoal(sessionId, {
    action: 'clear',
    goalId: expectedGoalId,
  });
  if (cleared.goal) {
    throw new Error('The completed goal changed while it was being cleared');
  }
  return { objective: completedGoal.objective };
}

const MIN_UNLISTED_SESSIONS_FOR_GOAL_RECOVERY_PAGE = 32;

function hasEnoughUnlistedManagedSessions(
  sessions: ReadonlyArray<Pick<ReturnType<CoworkStore['listSessions']>[number], 'id' | 'agentId' | 'external'>>,
  listed: ReadonlyMap<string, unknown>,
): boolean {
  let unlisted = 0;
  for (const session of sessions) {
    if (session.external) continue;
    const key = buildManagedSessionKey(session.id, session.agentId || DEFAULT_MANAGED_AGENT_ID);
    if (listed.has(key)) continue;
    unlisted += 1;
    if (unlisted >= MIN_UNLISTED_SESSIONS_FOR_GOAL_RECOVERY_PAGE) return true;
  }
  return false;
}

async function readGoalRecoveryNextPage(
  client: GatewayClientLike,
  offset: number,
): Promise<ReadonlyMap<string, boolean> | undefined> {
  try {
    const page = parseSessionsListPageV2026_10_6(await client.request('sessions.list', {
      rowMode: OPENCLAW_COMPACT_SESSION_ROW_MODE,
      limit: RUNTIME_SESSION_PAGE_SIZE,
      offset,
    }));
    if (page.hasMore && (page.nextOffset == null || page.nextOffset <= offset)) return;

    const keysWithoutGoal = new Map<string, boolean>();
    for (const row of page.sessions) {
      const hasNoGoal = !keysWithoutGoal.has(row.key) &&
        row.rowMode === OPENCLAW_COMPACT_SESSION_ROW_MODE &&
        typeof row.sessionId === 'string' && Boolean(row.sessionId.trim()) &&
        row.archived === false && row.goal === undefined;
      keysWithoutGoal.set(row.key, hasNoGoal);
    }
    return keysWithoutGoal;
  } catch {
    // The existing per-key recovery remains available if this optional read fails.
    return undefined;
  }
}

export async function recoverActiveGoals(
  this: RuntimeGoalOperationsContext,
  generation: number,
  options: GoalRecoveryOptions = {},
): Promise<void> {
  if (generation !== this.gatewayClientGeneration) return;
  options = {
    ...options,
    stopGoalsCreatedBeforeMs: options.stopGoalsCreatedBeforeMs ??
      (this.initialGatewayGoalRecoveryPending ? this.appStartedAtMs : undefined),
  };
  if (this.goalRecoveryGeneration === generation) {
    this.scheduleGoalRecovery(generation, options);
    return;
  }
  if (this.goalRecoveryTimer) {
    clearTimeout(this.goalRecoveryTimer);
    this.goalRecoveryTimer = null;
  }
  this.goalRecoveryGeneration = generation;
  if (!options.sessionIds) {
    this.goalRecoveryRequested = false;
    this.goalRecoverySessionIds.clear();
  }
  try {
    const managedSessions = options.sessionIds
      ? options.sessionIds.map(id => this.store.getSession(id)).filter(session => session !== null)
      : this.store.listSessions();
    const decisionEpochs = new Map(managedSessions.map(session => [
      session.id, this.goalContinuationCoordinator.getDecisionEpoch(session.id),
    ]));
    const snapshotGeneration = this.runtimeSessionSnapshotGeneration;
    const runtimeSnapshot: RuntimeSessionSnapshot = options.sessionIds
      ? { known: true, sessions: [], hasMore: true }
      : await this.getRuntimeSessionSnapshot(true);
    if (generation !== this.gatewayClientGeneration || !this.gatewayClient) return;
    if (!runtimeSnapshot.known) {
      this.goalRecoveryGeneration = null;
      this.scheduleGoalRecovery(generation, options);
      return;
    }
    const client = this.gatewayClient;
    const isClientCurrent = () =>
      this.gatewayClient === client && this.gatewayClientGeneration === generation;
    const nextPageIsCurrent = () => isClientCurrent() &&
      this.runtimeSessionSnapshotGeneration === snapshotGeneration;
    let nextOffset = runtimeSnapshot.nextOffset;
    let keysWithoutGoal: ReadonlyMap<string, boolean> | undefined;
    let hadInspectionFailure = false;
    const capturedKeys = new Map<string, string[]>();
    for (const [key, id] of this.sessionIdBySessionKey) {
      if (!decisionEpochs.has(id)) continue;
      const keys = capturedKeys.get(id);
      if (keys) keys.push(key);
      else capturedKeys.set(id, [key]);
    }
    const runtimeRowsByKey = new Map(
      runtimeSnapshot.sessions
        .map(row => [this.runtimeRowString(row.key), row] as const)
        .filter(([key]) => Boolean(key)),
    );
    for (const session of managedSessions) {
      if (!isClientCurrent()) return;
      const decisionEpoch = decisionEpochs.get(session.id);
      if (this.goalContinuationCoordinator.getDecisionEpoch(session.id) !== decisionEpoch) continue;
      const managedKey = buildManagedSessionKey(session.id, session.agentId || DEFAULT_MANAGED_AGENT_ID);
      const boundKey = session.historyBinding?.sessionKey || session.nativeSessionKey;
      const candidateKeys = [
        ...(boundKey ? [boundKey] : []),
        ...this.getSessionKeysForSession(session.id, session, capturedKeys.get(session.id) ?? []),
        managedKey,
        buildManagedSessionKey(session.id, DEFAULT_MANAGED_AGENT_ID),
      ];
      for (const candidateKey of new Set(candidateKeys)) {
        let result: { session?: (Record<string, unknown> & { key?: string }) | null };
        let pointReadGeneration: number | undefined;
        const listedSession = runtimeRowsByKey.get(candidateKey);
        if (listedSession) {
          result = { session: listedSession };
        } else {
          // Scoped recovery uses point reads. A catalogue scan needs them only
          // when the Gateway reports more rows than the first page returned.
          if (!runtimeSnapshot.hasMore) continue;
          const useNextPage = !session.external && candidateKey === managedKey;
          if (useNextPage && keysWithoutGoal?.get(candidateKey) && nextPageIsCurrent()) continue;
          try {
            const readPoint = () => {
              pointReadGeneration = this.runtimeSessionSnapshotGeneration;
              return client.request<typeof result>('sessions.describe', { key: candidateKey });
            };
            const pending = readPoint();
            if (useNextPage && nextOffset !== undefined && nextPageIsCurrent()) {
              const offset = nextOffset;
              nextOffset = undefined;
              // A compact page costs more than a handful of point reads.
              if (hasEnoughUnlistedManagedSessions(managedSessions, runtimeRowsByKey)) {
                // Keep progressing with the exact reads while this optional page is in flight.
                void readGoalRecoveryNextPage(client, offset).then(keys => {
                  if (nextPageIsCurrent()) keysWithoutGoal = keys;
                });
              }
            }
            result = await pending.catch(async error => {
              const waiting = this.goalContinuationCoordinator.getSnapshot(session.id);
              if (!options.sessionIds || waiting?.phase !== GoalExecutionPhase.Waiting ||
                  waiting.waitingReason !== 'native-wake' || waiting.identityPending || !isClientCurrent() ||
                  this.goalContinuationCoordinator.getDecisionEpoch(session.id) !== decisionEpoch) throw error;
              // A native child may publish only one wake. Retry its exact read once.
              await new Promise(resolve => setTimeout(resolve, 500));
              if (!isClientCurrent() || this.goalContinuationCoordinator.getDecisionEpoch(session.id) !== decisionEpoch ||
                  this.goalContinuationCoordinator.getSnapshot(session.id) !== waiting) return {};
              return readPoint();
            });
          } catch (error) {
            hadInspectionFailure = true;
            coworkLog('WARN', 'GoalContinuation', 'Failed to inspect a goal during recovery', {
              sessionId: session.id,
              error: error instanceof Error ? error.message : String(error),
            });
            continue;
          }
        }
        if (!isClientCurrent()) return;
        if (this.goalContinuationCoordinator.getDecisionEpoch(session.id) !== decisionEpoch) break;
        const observed = result.session;
        if (!observed) continue;
        const nativeSessionId = observed.sessionId;
        const lifecycleRevision = observed.lifecycleRevision;
        const canReusePointRead = pointReadGeneration === this.runtimeSessionSnapshotGeneration &&
          observed.key === candidateKey &&
          typeof nativeSessionId === 'string' && Boolean(nativeSessionId.trim()) &&
          typeof lifecycleRevision === 'string' && Boolean(lifecycleRevision.trim());
        if (!isRecord(observed.goal) || observed.goal.status !== SessionGoalStatus.Active) {
          const goal = normalizeSessionGoal(observed.goal);
          if (options.sessionIds && canReusePointRead && (observed.goal == null || goal) &&
              !this.isSessionActive(session.id) && !this.manuallyStoppedSessions.has(session.id) &&
              this.goalContinuationCoordinator.retireWaitingGoal(session.id, candidateKey, {
                sessionId: nativeSessionId, lifecycleRevision,
              }, decisionEpoch, goal)) break;
          continue;
        }
        const goalId =
          typeof observed.goal.id === 'string' ? observed.goal.id.trim() : '';
        if (!goalId) continue;
        const continuationTurns = normalizeSessionGoal(observed.goal)?.continuationTurns ?? 0;
        const sessionKey = observed.key?.trim() || candidateKey;
        this.rememberSessionKey(session.id, sessionKey);
        const manuallyStopped = this.manuallyStoppedSessions.has(session.id);
        const activeTurn = this.activeTurns.get(session.id);
        if (activeTurn?.stopRequested || (this.isSessionActive(session.id) && !activeTurn)) break;
        const persistedExecution = this.store.getGoalExecutionSnapshot?.(session.id) ?? null;
        const goalCreatedAt = observed.goal.createdAt;
        let staleUnboundExecution: GoalExecutionSnapshot | undefined;
        if (
          persistedExecution &&
          (persistedExecution.phase === GoalExecutionPhase.AwaitingConfirmation ||
            persistedExecution.phase === GoalExecutionPhase.AwaitingInput ||
            persistedExecution.phase === GoalExecutionPhase.Stopped)
        ) {
          if (persistedExecution.goalId === goalId) {
            if (!manuallyStopped) {
              this.goalContinuationCoordinator.restoreSnapshot({
                ...persistedExecution,
                identityPending: false,
              });
            }
            break;
          }
          if (persistedExecution.identityPending && !persistedExecution.goalId) {
            if (typeof goalCreatedAt !== 'number' || !Number.isFinite(goalCreatedAt) ||
                goalCreatedAt <= persistedExecution.updatedAt) break;
            staleUnboundExecution = persistedExecution;
          }
        }
        if (manuallyStopped && !staleUnboundExecution) break;
        const runtimeRow = runtimeRowsByKey.get(sessionKey) ?? (canReusePointRead ? observed : undefined);
        if (activeTurn || runtimeRow?.hasActiveRun === true) {
          if (staleUnboundExecution) break;
          let runId = activeTurn?.runId ?? this.runtimeRowString(runtimeRow?.runId);
          if (!activeTurn && options.sessionIds) {
            // Active work may only be queued or releasing a writer.
            const activeRunIds = runtimeRow?.activeRunIds;
            if (runtimeRow?.status !== 'running' || !Array.isArray(activeRunIds) || activeRunIds.length !== 1) break;
            runId = this.runtimeRowString(activeRunIds[0]);
            if (!runId) break;
          }
          this.goalIdsActivatedThisApp.add(`${session.id}:${goalId}`);
          const current = this.goalContinuationCoordinator.getSnapshot(session.id);
          if (current?.phase !== GoalExecutionPhase.Running || current.runId !== runId) {
            this.goalContinuationCoordinator.restoreRunning(
              session.id, goalId, activeTurn ? runId : runId || undefined, continuationTurns,
            );
          }
          break;
        }
        // A user turn can pass readiness before chat.send has established
        // activeTurns. Do not auto-continue an older Goal in that window.
        if (this.goalSessionsActivatingThisApp.has(session.id)) break;
        const belongsToPriorApp =
          options.stopGoalsCreatedBeforeMs !== undefined &&
          !this.goalIdsActivatedThisApp.has(`${session.id}:${goalId}`) &&
          (typeof goalCreatedAt !== 'number' ||
            !Number.isFinite(goalCreatedAt) ||
            goalCreatedAt < options.stopGoalsCreatedBeforeMs);
        const startupStop: GoalExecutionSnapshot | null = belongsToPriorApp ? {
          sessionId: session.id,
          goalId,
          phase: GoalExecutionPhase.Stopped,
          continuationCount: persistedExecution?.continuationCount ?? 0,
          updatedAt: Date.now(),
        } : null;
        if (startupStop && !staleUnboundExecution) {
          this.goalContinuationCoordinator.restoreSnapshot(startupStop);
          break;
        }
        // Child activity and idle rows cannot establish a settled main run or
        // authorize a new one. Read the native continuation owner and receipt.
        const source = staleUnboundExecution ? this.store.getSession(session.id) : null;
        const binding = goalMutationBinding(source);
        const describeGeneration = this.runtimeSessionSnapshotGeneration;
        const described = canReusePointRead ? observed : (await client.request<{
          session?: Record<string, unknown> | null;
        }>('sessions.describe', { key: sessionKey })).session;
        if (!isClientCurrent()) return;
        if (this.goalContinuationCoordinator.getDecisionEpoch(session.id) !== decisionEpoch) break;
        if (this.isSessionActive(session.id)) break;
        const canonicalGoal = normalizeSessionGoal(described?.goal);
        if (!canonicalGoal || canonicalGoal.id !== goalId) break;
        if (staleUnboundExecution) {
          const boundKey = source?.historyBinding?.sessionKey || source?.nativeSessionKey || managedKey;
          const boundId = source?.historyBinding?.nativeSessionId;
          const observedId = this.runtimeRowString(observed.sessionId);
          const observedRevision = this.runtimeRowString(observed.lifecycleRevision);
          const current = this.store.getGoalExecutionSnapshot?.(session.id);
          if (
            !binding || goalMutationBinding(this.store.getSession(session.id)) !== binding ||
            describeGeneration !== this.runtimeSessionSnapshotGeneration ||
            candidateKey !== boundKey || described?.key !== candidateKey ||
            typeof described.sessionId !== 'string' || !described.sessionId.trim() ||
            (boundId && described.sessionId !== boundId) || (observedId && described.sessionId !== observedId) ||
            typeof described.lifecycleRevision !== 'string' || !described.lifecycleRevision.trim() ||
            (observedRevision && described.lifecycleRevision !== observedRevision) ||
            canonicalGoal.createdAt <= staleUnboundExecution.updatedAt ||
            !current?.identityPending || current.goalId || current.runId !== staleUnboundExecution.runId ||
            current.phase !== staleUnboundExecution.phase || current.updatedAt !== staleUnboundExecution.updatedAt ||
            !this.goalContinuationCoordinator.retireUnboundTerminal(current)
          ) break;
          this.manuallyStoppedSessions.delete(session.id);
          this.store.clearGoalExecutionSnapshot?.(session.id);
          if (startupStop && canonicalGoal.status === SessionGoalStatus.Active) {
            this.goalContinuationCoordinator.restoreSnapshot({ ...startupStop, identityPending: false });
            break;
          }
        }
        if (canonicalGoal.status !== SessionGoalStatus.Active) {
          this.goalContinuationCoordinator.synchronizeGoal(session.id, canonicalGoal);
          break;
        }
        await this.goalContinuationCoordinator.reconcileNativeObservation(
          session.id, sessionKey, canonicalGoal, described,
        );
        break;
      }
    }
    if (!isClientCurrent()) return;
    if (hadInspectionFailure && !options.sessionIds) {
      this.goalRecoveryGeneration = null;
      this.scheduleGoalRecovery(generation, options);
    } else if (!options.sessionIds && options.stopGoalsCreatedBeforeMs !== undefined) {
      this.initialGatewayGoalRecoveryPending = false;
      this.goalSessionsActivatingThisApp.clear();
    }
  } catch (error) {
    if (generation === this.gatewayClientGeneration) {
      if (!options.sessionIds) {
        this.goalRecoveryGeneration = null;
        this.scheduleGoalRecovery(generation, options);
      }
      coworkLog('WARN', 'GoalContinuation', 'Failed to recover active goals after reconnect', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  } finally {
    // Coalesce overlapping scans, while allowing later native changes to be
    // inspected again within the same connection generation.
    if (this.goalRecoveryGeneration === generation) {
      this.goalRecoveryGeneration = null;
      if (generation === this.gatewayClientGeneration) {
        this.scheduleGoalRecovery(generation, {
          stopGoalsCreatedBeforeMs: options.stopGoalsCreatedBeforeMs,
          sessionIds: this.goalRecoveryRequested ? undefined : [...this.goalRecoverySessionIds],
        });
      }
    }
  }
}

export function scheduleGoalRecovery(
  this: RuntimeGoalOperationsContext,
  generation: number,
  options: GoalRecoveryOptions = {},
): void {
  if (generation !== this.gatewayClientGeneration) return;
  if (options.sessionIds) {
    if (!options.sessionIds.length) return;
    if (!this.goalRecoveryRequested) {
      for (const id of options.sessionIds) this.goalRecoverySessionIds.add(id);
    }
  } else {
    this.goalRecoveryRequested = true;
    this.goalRecoverySessionIds.clear();
  }
  if (this.goalRecoveryTimer || this.goalRecoveryGeneration === generation) return;
  this.goalRecoveryTimer = setTimeout(() => {
    this.goalRecoveryTimer = null;
    const sessionIds = this.goalRecoveryRequested ? undefined : [...this.goalRecoverySessionIds];
    this.goalRecoveryRequested = false;
    this.goalRecoverySessionIds.clear();
    void this.recoverActiveGoals(generation, {
      ...(options.stopGoalsCreatedBeforeMs === undefined ? {} : {
        stopGoalsCreatedBeforeMs: options.stopGoalsCreatedBeforeMs,
      }),
      ...(sessionIds ? { sessionIds } : {}),
    });
  }, 2_000);
}

export function cancelGoalRecovery(this: RuntimeGoalOperationsContext): void {
  if (this.goalRecoveryTimer) clearTimeout(this.goalRecoveryTimer);
  this.goalRecoveryTimer = null;
  this.goalRecoveryGeneration = null;
  this.goalRecoveryRequested = false;
  this.goalRecoverySessionIds.clear();
}
