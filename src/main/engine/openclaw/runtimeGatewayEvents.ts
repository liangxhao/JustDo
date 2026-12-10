import { BrowserWindow } from 'electron';

import { AskUserQuestionGateway } from '../../../shared/cowork/interactions/askUserQuestion';
import { PlanModeGateway } from '../../../shared/cowork/interactions/planMode';
import { GoalExecutionPhase, SessionGoalIpc, SessionGoalStatus } from '../../../shared/cowork/sessionGoal';
import {
  normalizeAgentEvent,
  normalizeChatEvent,
  type NormalizedAgentEvent,
  type NormalizedChatEvent,
} from '../../../shared/openclaw/agentEvent';
import { isInternalManagedSubagentHandoffError } from '../../../shared/openclaw/internalRunError';
import type { MessageDomainAdmission } from '../../../shared/openclaw/messageDomain';
import {
  classifyChatEvent,
  normalizeMessageSessionKey,
  normalizeToolEvent,
} from '../../../shared/openclaw/messageDomain';
import { WORKBOARD_CHANGED_EVENT } from '../../../shared/openclaw/workboard';
import { ApprovalKind, OpenClawApprovalIpc } from '../../../shared/security/approvals';
import { observeWebpageEmbedSessionEvent } from '../../chat/embed/webpageEmbedSessions';
import { coworkLog } from '../../cowork/coworkLogger';
import type { CoworkSessionStatus, CoworkStore } from '../../data/coworkStore';
import { GoalContinuationCoordinator, type GoalLifecycleEvent } from '../../openclaw/goals/goalContinuationCoordinator';
import { SessionExecApprovalGrants } from '../../openclaw/permissions/sessionExecApprovalGrants';
import { isVisibleNativeChildSession } from '../../openclaw/sessions/visibleChildSession';
import { notifyNativeQuestionChanged } from '../../plugins/mcp/nativeQuestionEvents';
import { isRecord } from '../gateway/helpers';
import type { GatewayClientLike, GatewayEventFrame, SessionTurn } from '../gateway/types';
import { ERROR_TERMINAL_SESSION_STATUSES } from './runtimeAdapterSupport';
import type { GoalRecoveryOptions } from './runtimeGoalOperations';
import {
  invalidateTargetedSessionStatusChecks,
  type SubagentStatusSnapshot,
} from './runtimeSessionStatus';
import { type GatewaySubagent } from './subagentGateway';
export interface RuntimeGatewayEventsContext {
  readonly emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  readonly gatewayClient: GatewayClientLike | null;
  readonly gatewayClientGeneration: number;
  readonly gatewayLifecycleGeneration: number;
  readonly sessionActivityChecks: Map<string, Set<symbol>>;
  readonly targetedSessionStatusChecks: Map<string, Set<symbol>>;
  lastTickTimestamp: number;
  readonly handleChatEvent: (payload: unknown, frameSeq?: number) => void;
  lastAgentActivityTimestamp: number;
  readonly handleAgentEvent: (
    deliveryEvent: 'agent' | 'session.tool',
    payload: unknown,
    frameSeq?: number,
  ) => void;
  readonly handleSessionMessageEvent: (payload: unknown) => void;
  readonly handleAskUserRequested: (payload: unknown) => void;
  readonly handleAskUserResolved: (payload: unknown) => void;
  readonly handlePlanModeRequested: (payload: unknown) => Promise<void>;
  readonly handlePlanModeResolved: (payload: unknown) => Promise<void>;
  readonly handleExecApprovalRequested: (payload: unknown) => Promise<void>;
  readonly broadcastApproval: (channel: string, kind: ApprovalKind, payload: unknown) => void;
  readonly handlePluginApprovalRequested: (payload: unknown) => void;
  readonly handleSessionOperationEvent: (payload: unknown) => void;
  readonly handleSessionsChangedEvent: (payload: unknown) => void;
  readonly resolveSessionIdBySessionKey: (sessionKey: string) => string | null;
  readonly invalidateSubagentStatusSnapshot: (sessionId: string) => void;
  readonly subagentStatusCache: Map<string, SubagentStatusSnapshot>;
  readonly subagentStatusRefreshes: Map<string, Promise<GatewaySubagent[]>>;
  readonly sessionIdByRunId: Map<string, string>;
  readonly isRecentTerminalRun: (runId: string) => boolean;
  readonly isAnnounceRunId: (runId: string) => boolean;
  readonly ensureActiveTurn: (sessionId: string, sessionKey: string, runId: string) => void;
  readonly activeTurns: Map<string, SessionTurn>;
  readonly unknownSessionRuns: Map<
    string,
    { runId: string; cancelled: boolean; onConfirmed?: () => void }
  >;
  readonly reconcileDisconnectedTurn: (sessionId: string) => Promise<void>;
  readonly confirmUnknownSessionRunAdmission: (sessionId: string, turn: SessionTurn) => void;
  readonly rememberTerminalTurn: (turn: SessionTurn) => void;
  readonly observeRunTerminal: (event: NormalizedAgentEvent, admitted?: boolean) => void;
  readonly isDirectVisibleChildTurn: (sessionId: string, event: NormalizedAgentEvent) => boolean;
  readonly cleanupSessionTurn: (sessionId: string) => void;
  readonly store: CoworkStore;
  readonly terminalLifecycleSessionIds: Set<string>;
  readonly terminalLifecycleErrorSessionIds: Set<string>;
  readonly resolveTurn: (sessionId: string) => void;
  readonly goalContinuationCoordinator: GoalContinuationCoordinator;
  readonly forwardGoalLifecycle?: (event: GoalLifecycleEvent) => void;
  readonly cancelAutomaticErrorRetry?: (sessionId: string) => void;
  readonly deferRetryError?: (sessionId: string, runId: string, error: string, retiredEvent?: NormalizedChatEvent) => boolean;
  readonly verifyRetryChatFailure?: (sessionId: string, event: NormalizedChatEvent) => Promise<void>;
  readonly classifyMainAgentEvent: (
    turn: SessionTurn,
    event: NormalizedAgentEvent,
  ) => MessageDomainAdmission;
  readonly rootRunIdBySession: Map<string, string>;
  readonly handleCompactionPhase: (
    sessionId: string,
    phase: string,
    turn: SessionTurn | undefined,
  ) => void;
  readonly scheduleLifecycleEndFallback: (sessionId: string, turn: SessionTurn) => void;
  readonly sessionExecApprovalGrants: SessionExecApprovalGrants;
  readonly clearCompactionInFlight: (sessionId: string) => void;
  readonly compactionInFlightSessionIds: Set<string>;
  readonly lifecycleEndFallbackTimers: Map<string, NodeJS.Timeout>;
  readonly invalidateRuntimeSessionSnapshot: () => void;
  readonly scheduleGoalRecovery: (generation: number, options?: GoalRecoveryOptions) => void;
  readonly waitingGoalSessionIds: ReadonlySet<string>;
}

export function handleGatewayEvent(
  this: RuntimeGatewayEventsContext,
  event: GatewayEventFrame,
): void {
  this.emit('gatewayEvent', event);
  if (event.event === 'tick') {
    this.lastTickTimestamp = Date.now();
    return;
  }

  if (event.event === 'chat') {
    this.handleChatEvent(event.payload, event.seq);
    return;
  }

  if (event.event === 'agent') {
    this.lastAgentActivityTimestamp = Date.now();
    this.handleAgentEvent('agent', event.payload, event.seq);
    return;
  }

  if (event.event === 'session.tool') {
    this.lastAgentActivityTimestamp = Date.now();
    this.handleAgentEvent('session.tool', event.payload, event.seq);
    return;
  }

  if (event.event === 'session.message') {
    this.handleSessionMessageEvent(event.payload);
    return;
  }

  if (event.event === AskUserQuestionGateway.REQUESTED_EVENT) {
    this.handleAskUserRequested(event.payload);
    return;
  }

  if (event.event === AskUserQuestionGateway.RESOLVED_EVENT) {
    this.handleAskUserResolved(event.payload);
    return;
  }

  if (event.event === PlanModeGateway.REQUESTED_EVENT) {
    void this.handlePlanModeRequested(event.payload).catch(error => {
      coworkLog('ERROR', 'OpenClawRuntime', 'Failed to handle Plan mode request event', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return;
  }

  if (event.event === PlanModeGateway.RESOLVED_EVENT) {
    void this.handlePlanModeResolved(event.payload).catch(error => {
      coworkLog('ERROR', 'OpenClawRuntime', 'Failed to handle Plan mode resolved event', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return;
  }

  if (event.event === 'exec.approval.requested') {
    void this.handleExecApprovalRequested(event.payload);
    return;
  }

  if (event.event === 'question.requested' || event.event === 'question.resolved') {
    notifyNativeQuestionChanged();
    return;
  }

  if (event.event === 'exec.approval.resolved') {
    this.broadcastApproval(OpenClawApprovalIpc.Resolved, ApprovalKind.Exec, event.payload);
    return;
  }

  if (event.event === 'plugin.approval.requested') {
    void this.handlePluginApprovalRequested(event.payload);
    return;
  }

  if (event.event === 'plugin.approval.resolved') {
    this.broadcastApproval(OpenClawApprovalIpc.Resolved, ApprovalKind.Plugin, event.payload);
    return;
  }

  if (event.event === 'cron') {
    this.emit('cronChanged', event.payload);
    return;
  }

  if (event.event === WORKBOARD_CHANGED_EVENT) {
    this.emit('workboardChanged', event.payload);
    return;
  }

  if (event.event === 'session.operation') {
    observeWebpageEmbedSessionEvent(this.gatewayClient, event.event, event.payload);
    this.handleSessionOperationEvent(event.payload);
    return;
  }

  if (event.event === 'sessions.changed') {
    observeWebpageEmbedSessionEvent(this.gatewayClient, event.event, event.payload);
    this.handleSessionsChangedEvent(event.payload);
    return;
  }
}

export function handleChatEvent(
  this: RuntimeGatewayEventsContext,
  payload: unknown,
  frameSeq?: number,
): void {
  const event = normalizeChatEvent({ payload, frameSeq });
  if (!event) return;
  const sessionKey = event.sessionKey;
  const runId = event.runId ?? '';

  let sessionId = runId ? (this.sessionIdByRunId.get(runId) ?? null) : null;
  if (!sessionId && sessionKey) {
    sessionId = this.resolveSessionIdBySessionKey(sessionKey);
  }
  if (!sessionId) return;
  if (event.state === 'error') {
    // Keep normal error delivery when a read-only retry verification fails.
    void this.verifyRetryChatFailure?.(sessionId, event).catch(() => {});
  }
  // Gateway reconnects can replay a terminal run. Reject it before creating
  // local lifecycle state; otherwise a late delta/start can strand the
  // session in running even though its final event was already accepted.
  if (runId && this.isRecentTerminalRun(runId)) {
    if (event.state === 'error') this.deferRetryError?.(sessionId, runId, event.errorMessage ?? 'chat error', event);
    return;
  }
  if (sessionKey && runId && !this.isAnnounceRunId(runId)) {
    this.ensureActiveTurn(sessionId, sessionKey, runId);
  }

  const turn = this.activeTurns.get(sessionId);
  if (!turn) return;

  const admission = classifyChatEvent({
    selected: { sessionKey: turn.sessionKey, sessionId: turn.gatewaySessionId },
    activeRun: { ...turn, sessionId: turn.gatewaySessionId },
    event,
  });
  if (admission === 'ignored-session') return;

  if (runId && turn.runId !== runId && this.isAnnounceRunId(runId)) {
    if (event.state !== 'delta') turn.knownRunIds.add(runId);
    return;
  }
  if (turn.runId && !runId) return;
  if (admission === 'ignored-run') return;
  if (admission === 'bind-provisional-run' && !turn.knownRunIds.has(runId)) return;
  if (this.unknownSessionRuns.get(sessionId)?.cancelled && event.state === 'delta') {
    void this.reconcileDisconnectedTurn(sessionId);
  }
  if (admission === 'bind-provisional-run' && runId) {
    this.sessionIdByRunId.delete(turn.runId);
    turn.runId = runId;
    turn.knownRunIds.add(runId);
    this.sessionIdByRunId.set(runId, sessionId);
  }
  this.confirmUnknownSessionRunAdmission(sessionId, turn);
  if (!turn.gatewaySessionId && event.sessionId) turn.gatewaySessionId = event.sessionId;
  if (!turn.lifecycleGeneration && event.lifecycleGeneration) {
    turn.lifecycleGeneration = event.lifecycleGeneration;
  }

  if (event.state === 'delta') return;
  if (this.unknownSessionRuns.has(sessionId)) {
    // A display final confirms neither execution settlement nor cancellation.
    // Keep the exact unknown run available for authoritative receipt recovery.
    void this.reconcileDisconnectedTurn(sessionId);
    return;
  }

  const finish = (status: 'idle' | 'error'): void => {
    this.rememberTerminalTurn(turn);
    this.cleanupSessionTurn(sessionId);
    this.store.updateSession(sessionId, { status });
    this.terminalLifecycleSessionIds.add(sessionId);
    if (status === 'error') {
      this.terminalLifecycleErrorSessionIds.add(sessionId);
    } else {
      this.terminalLifecycleErrorSessionIds.delete(sessionId);
    }
    this.resolveTurn(sessionId);
    this.emit('complete', sessionId, status);
  };

  if (event.state === 'final' || event.state === 'aborted') {
    finish('idle');
    return;
  }
  if (event.state !== 'error') return;
  if (isInternalManagedSubagentHandoffError(event.errorMessage)) {
    coworkLog('WARN', 'OpenClawRuntime', 'Suppressed internal managed handoff run error', {
      sessionId,
      runId,
    });
    finish('idle');
    return;
  }
  finish('error');
  const error = event.errorMessage ?? 'chat error';
  if (!this.deferRetryError?.(sessionId, runId, error)) this.emit('error', sessionId, error);
}

export function handleAgentEvent(
  this: RuntimeGatewayEventsContext,
  deliveryEvent: 'agent' | 'session.tool',
  payload: unknown,
  frameSeq?: number,
): void {
  const { event } = normalizeAgentEvent({ deliveryEvent, payload, frameSeq });
  if (!event) return;

  // A chat final can retire the local turn before its whole-run terminal.
  // Only an exact retained native binding can admit that trailing receipt.
  this.observeRunTerminal(event);

  const { runId, stream, agentSeq } = event;
  const sessionKey = event.sessionKey ?? '';
  const data = event.data;
  const forwardGoalEvent = () => {
    if (stream === 'tool' && sessionKey) {
      const tool = normalizeToolEvent(data);
      this.goalContinuationCoordinator.handleToolEvent({
        runId,
        sessionKey,
        sessionId: event.sessionId,
        lifecycleGeneration: event.lifecycleGeneration,
        agentSeq,
        spawnedBy: event.spawnedBy,
        name: tool.name,
        toolCallId: tool.toolCallId,
        ...(tool.input === undefined ? {} : { input: tool.input }),
        ...(tool.output === null ? {} : { output: tool.output }),
        status: tool.status,
        failed: tool.failed,
      });
    }
    if (stream === 'lifecycle' && sessionKey) {
      const phase = typeof data.phase === 'string' ? data.phase : '';
      if (phase === 'start' || phase === 'end' || phase === 'error') {
        const lifecycle: GoalLifecycleEvent = {
          runId,
          sessionKey,
          sessionId: event.sessionId,
          lifecycleGeneration: event.lifecycleGeneration,
          agentSeq,
          spawnedBy: event.spawnedBy,
          phase,
          executionSettled: data.executionSettled === true,
          ...(typeof data.aborted === 'boolean' ? { aborted: data.aborted } : {}),
          ...(typeof data.yielded === 'boolean' ? { yielded: data.yielded } : {}),
          ...(typeof data.livenessState === 'string' ? { livenessState: data.livenessState } : {}),
          ...(typeof data.stopReason === 'string' ? { stopReason: data.stopReason } : {}),
          ...(typeof data.status === 'string' ? { status: data.status } : {}),
          ...(typeof data.timeoutPhase === 'string' ? { timeoutPhase: data.timeoutPhase } : {}),
          ...(typeof data.error === 'string' ? { error: data.error } : {}),
        };
        if (this.forwardGoalLifecycle) this.forwardGoalLifecycle(lifecycle);
        else void this.goalContinuationCoordinator.handleLifecycle(lifecycle);
      }
    }
  };

  let sessionId = runId ? (this.sessionIdByRunId.get(runId) ?? null) : null;
  if (!sessionId && sessionKey) {
    sessionId = this.resolveSessionIdBySessionKey(sessionKey);
  }
  if (
    !sessionId ||
    this.isAnnounceRunId(runId) ||
    (event.spawnedBy && !this.isDirectVisibleChildTurn(sessionId, event))
  ) return;

  // Chat final can retire Main before the whole-run terminal arrives. Only
  // the Goal admission record may accept that exact trailing event.
  if (!this.activeTurns.has(sessionId)) forwardGoalEvent();
  if (this.isRecentTerminalRun(runId)) return;

  if (!this.activeTurns.has(sessionId) && stream === 'lifecycle' && data.phase === 'start') {
    this.ensureActiveTurn(sessionId, sessionKey, runId);
  }
  const turn = this.activeTurns.get(sessionId);
  if (!turn) return;

  const admission = this.classifyMainAgentEvent(turn, event);
  if (
    admission === 'ignored-session' ||
    admission === 'ignored-run' ||
    admission === 'ignored-sequence' ||
    admission === 'ignored-terminal'
  ) {
    return;
  }
  if (admission === 'bind-provisional-run') {
    this.sessionIdByRunId.delete(turn.runId);
    turn.runId = runId;
    this.rootRunIdBySession.set(sessionId, runId);
    const timing = this.store.getLatestSessionRun(sessionId);
    if (timing?.state === 'running') this.store.bindSessionRunRootRun(timing.id, runId);
  }
  if (!turn.gatewaySessionId && event.sessionId) turn.gatewaySessionId = event.sessionId;
  if (!turn.lifecycleGeneration && event.lifecycleGeneration) {
    turn.lifecycleGeneration = event.lifecycleGeneration;
  }
  if (event.deliveryEvent === 'agent' && event.sessionId &&
    turn.gatewaySessionId === event.sessionId && this.rootRunIdBySession.get(sessionId) !== runId) {
    this.rootRunIdBySession.set(sessionId, turn.runId);
  }
  if (event.deliveryEvent === 'agent' && stream === 'lifecycle') {
    const { phase, startedAt } = data;
    if (phase === 'start' && event.sessionKey && event.sessionId &&
        typeof startedAt === 'number' && Number.isSafeInteger(startedAt) && startedAt > 0) {
      const { executionStart } = turn;
      const gatewayLifecycleGeneration = this.gatewayLifecycleGeneration;
      if (executionStart?.runId !== runId || executionStart.gatewaySessionId !== event.sessionId ||
          executionStart.gatewayLifecycleGeneration !== gatewayLifecycleGeneration) {
        turn.executionStart = { runId, gatewaySessionId: event.sessionId, gatewayLifecycleGeneration, startedAt };
      }
    } else if (data.executionSettled === true) {
      this.observeRunTerminal(event, true);
    }
  }
  forwardGoalEvent();
  turn.lastAgentSeq = event.agentSeq;
  turn.knownRunIds.add(runId);
  this.sessionIdByRunId.set(runId, sessionId);
  this.confirmUnknownSessionRunAdmission(sessionId, turn);

  if (
    this.unknownSessionRuns.get(sessionId)?.cancelled &&
    !(stream === 'lifecycle' && (data.phase === 'end' || data.phase === 'error'))
  ) {
    void this.reconcileDisconnectedTurn(sessionId);
  }
  if (stream === 'compaction') {
    // This admitted run has already settled. A trailing progress event cannot
    // reclaim its activity or cancel terminal cleanup. Manual compaction uses
    // the separate session.operation owner below.
    if (this.terminalLifecycleSessionIds.has(sessionId)) return;
    const phase = typeof data.phase === 'string' ? data.phase : '';
    this.handleCompactionPhase(sessionId, phase, turn);
    return;
  }
  if (stream !== 'lifecycle') return;

  const phase = typeof data.phase === 'string' ? data.phase : '';
  // Only the outer execution owner can establish completion. Attempt-level
  // terminals may be followed by retry/fallback work under the same run.
  if ((phase === 'end' || phase === 'error') && data.executionSettled !== true) return;
  const internalManagedHandoffError =
    phase === 'error' && isInternalManagedSubagentHandoffError(data.error);
  if (phase === 'end' || phase === 'error') {
    this.terminalLifecycleSessionIds.add(sessionId);
    // Whole-run settlement includes any run-owned compaction. Its individual
    // end event or chat final may be missing; neither may retain this turn.
    this.clearCompactionInFlight(sessionId);
  }
  if (phase === 'error') {
    if (internalManagedHandoffError) {
      this.terminalLifecycleErrorSessionIds.delete(sessionId);
    } else {
      this.terminalLifecycleErrorSessionIds.add(sessionId);
    }
    this.scheduleLifecycleEndFallback(sessionId, turn);
  } else if (phase === 'end') {
    this.terminalLifecycleErrorSessionIds.delete(sessionId);
    this.scheduleLifecycleEndFallback(sessionId, turn);
  }
}

export function handleSessionMessageEvent(
  this: RuntimeGatewayEventsContext,
  payload: unknown,
): void {
  if (!isRecord(payload)) return;
  const sessionKey = typeof payload.sessionKey === 'string' ? payload.sessionKey.trim() : '';
  if (!sessionKey) return;
  const sessionId = this.resolveSessionIdBySessionKey(sessionKey);
  if (!sessionId) return;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(SessionGoalIpc.Changed, { sessionId });
    }
  }
}

export function handleSessionOperationEvent(
  this: RuntimeGatewayEventsContext,
  payload: unknown,
): void {
  if (!isRecord(payload)) return;
  const sessionKey = typeof payload.sessionKey === 'string' ? payload.sessionKey.trim() : '';
  if (!sessionKey) return;
  if (payload.operation === 'reset' || payload.operation === 'delete') {
    this.sessionExecApprovalGrants.clearSession(sessionKey);
    const sessionId = this.resolveSessionIdBySessionKey(sessionKey);
    if (sessionId) {
      this.cancelAutomaticErrorRetry?.(sessionId);
      this.sessionActivityChecks.delete(sessionId);
      this.clearCompactionInFlight(sessionId);
      this.goalContinuationCoordinator.invalidateForUserTurn(sessionId);
    }
    return;
  }
  if (payload.operation !== 'compact') return;
  const sessionId = this.resolveSessionIdBySessionKey(sessionKey);
  if (!sessionId) return;
  const phase = typeof payload.phase === 'string' ? payload.phase : '';
  this.handleCompactionPhase(sessionId, phase, this.activeTurns.get(sessionId));
}

export function handleCompactionPhase(
  this: RuntimeGatewayEventsContext,
  sessionId: string,
  phase: string,
  turn: SessionTurn | undefined,
): void {
  if (phase === 'start') {
    this.clearCompactionInFlight(sessionId);
    this.compactionInFlightSessionIds.add(sessionId);
    // The native watchdog resets with progress. Elapsed time cannot prove
    // compaction ended; terminal events and transport/session cleanup own it.
    const timer = this.lifecycleEndFallbackTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.lifecycleEndFallbackTimers.delete(sessionId);
    }
    return;
  }
  if (phase !== 'end' && phase !== 'error' && phase !== 'failed') return;
  this.clearCompactionInFlight(sessionId);
  if (turn && this.terminalLifecycleSessionIds.has(sessionId)) {
    this.scheduleLifecycleEndFallback(sessionId, turn);
  }
}

export function clearCompactionInFlight(
  this: RuntimeGatewayEventsContext,
  sessionId: string,
): void {
  this.compactionInFlightSessionIds.delete(sessionId);
}

export function clearAllCompactionInFlight(this: RuntimeGatewayEventsContext): void {
  this.compactionInFlightSessionIds.clear();
}

async function recordAcceptedInputActivity(
  context: RuntimeGatewayEventsContext,
  sessionId: string,
  sessionKey: string,
  nativeSessionId: string,
  timestamp: number,
): Promise<void> {
  const client = context.gatewayClient;
  if (!client) return;
  const generation = context.gatewayClientGeneration;
  const checks = context.sessionActivityChecks.get(sessionId) ?? new Set<symbol>();
  const token = Symbol();
  checks.add(token);
  context.sessionActivityChecks.set(sessionId, checks);
  try {
    const result = await client.request<{ session?: Record<string, unknown> | null }>(
      'sessions.describe',
      { key: sessionKey },
    );
    const turn = context.activeTurns.get(sessionId);
    if (
      context.gatewayClient !== client ||
      context.gatewayClientGeneration !== generation ||
      context.sessionActivityChecks.get(sessionId) !== checks ||
      context.resolveSessionIdBySessionKey(sessionKey) !== sessionId ||
      !context.store.getSession(sessionId) ||
      result.session?.sessionId !== nativeSessionId ||
      typeof result.session?.key !== 'string' ||
      normalizeMessageSessionKey(result.session?.key) !== normalizeMessageSessionKey(sessionKey)
    ) {
      return;
    }
    if (
      turn?.gatewaySessionId &&
      (turn.gatewaySessionId !== nativeSessionId ||
        normalizeMessageSessionKey(turn.sessionKey) !== normalizeMessageSessionKey(sessionKey))
    ) {
      return;
    }
    // Input custody is conversation activity, never evidence of a new execution.
    context.emit('activity', sessionId, 'other', timestamp);
  } catch {
    // A failed identity lookup cannot establish activity for this incarnation.
  } finally {
    checks.delete(token);
    if (checks.size === 0 && context.sessionActivityChecks.get(sessionId) === checks) {
      context.sessionActivityChecks.delete(sessionId);
    }
  }
}

export function handleSessionsChangedEvent(
  this: RuntimeGatewayEventsContext,
  payload: unknown,
): void {
  if (!isRecord(payload)) return;
  const reason = typeof payload.reason === 'string' ? payload.reason.trim().toLowerCase() : '';
  const subtaskProjectionChanged = reason !== 'activity-summary' || payload.catalogChanged === true;
  invalidateTargetedSessionStatusChecks(this.targetedSessionStatusChecks, payload);
  this.invalidateRuntimeSessionSnapshot();
  // Creation, deletion and ancestor changes can affect other subtask views.
  if (subtaskProjectionChanged) {
    for (const id of new Set([
      ...this.subagentStatusCache.keys(),
      ...this.subagentStatusRefreshes.keys(),
    ]))
      this.invalidateSubagentStatusSnapshot(id);
  }
  const source = isRecord(payload.session) ? payload.session : payload;
  const hasProjectedGoal = Object.hasOwn(source, 'goal') || Object.hasOwn(payload, 'goal');
  const projectedGoal = Object.hasOwn(source, 'goal') ? source.goal : payload.goal;
  const sessionKey =
    (typeof source.key === 'string' && source.key.trim()) ||
    (typeof payload.sessionKey === 'string' && payload.sessionKey.trim()) ||
    (typeof payload.key === 'string' && payload.key.trim()) ||
    '';
  const sessionId = sessionKey ? this.resolveSessionIdBySessionKey(sessionKey) : null;
  const goalSnapshot = sessionId ? this.goalContinuationCoordinator.getSnapshot(sessionId) : null;
  const waitingGoal = Boolean(goalSnapshot?.goalId && goalSnapshot.phase === GoalExecutionPhase.Waiting);
  const liveGoal = waitingGoal || Boolean(goalSnapshot?.goalId && (
    goalSnapshot.phase === GoalExecutionPhase.Running || goalSnapshot.phase === GoalExecutionPhase.Continuing ||
    goalSnapshot.phase === GoalExecutionPhase.Retrying
  ));
  if (subtaskProjectionChanged) {
    if (!sessionKey && payload.catalogChanged === true) {
      this.scheduleGoalRecovery(this.gatewayClientGeneration);
    } else {
      const targets = new Set<string>();
      if (sessionId) {
        const activeGoal = isRecord(projectedGoal) && projectedGoal.status === SessionGoalStatus.Active;
        // The native publisher may coalesce a Goal mutation into a later row update.
        if (reason === 'goal' || activeGoal || (!hasProjectedGoal && liveGoal) || waitingGoal) targets.add(sessionId);
      }
      let hasParent = false;
      let hasChild = /^agent:[^:]+:subagent:/i.test(sessionKey);
      const ancestorKeys = [source.controlOwnerSessionKey, source.parentSessionKey, source.spawnedBy];
      for (const ancestors of [payload.ancestorSessions, payload.ancestorSessionRefs]) {
        if (!Array.isArray(ancestors)) continue;
        for (const ancestor of ancestors) {
          if (isRecord(ancestor) && typeof ancestor.sessionId === 'string' && ancestor.sessionId.trim()) {
            ancestorKeys.push(ancestor.key);
          }
        }
      }
      for (const key of new Set(ancestorKeys)) {
        if (typeof key !== 'string' || !key.trim()) continue;
        hasChild = true;
        const parentId = this.resolveSessionIdBySessionKey(key.trim());
        if (!parentId) continue;
        hasParent = true;
        if (this.waitingGoalSessionIds.has(parentId)) targets.add(parentId);
      }
      // Native row projection can retire the key while delivering an update.
      if ((!sessionKey && reason === 'update') ||
          (!hasParent && (hasChild || (payload.catalogChanged === true && source === payload)))) {
        for (const id of this.waitingGoalSessionIds) targets.add(id);
      }
      if (targets.size) this.scheduleGoalRecovery(this.gatewayClientGeneration, { sessionIds: [...targets] });
    }
  }
  const visibleChildDiscovered =
    !sessionId && typeof source.parentSessionKey === 'string' &&
    typeof payload.agentId === 'string' &&
    isVisibleNativeChildSession(source, payload.agentId) &&
    this.resolveSessionIdBySessionKey(source.parentSessionKey);
  if (subtaskProjectionChanged || visibleChildDiscovered) {
    this.emit('taskChanged', visibleChildDiscovered ? { visibleChildDiscovered: true } : {});
  }
  if (!sessionKey) return;
  const changedIncarnation = reason === 'delete' || reason === 'reset' || reason === 'new';
  if (changedIncarnation) {
    this.sessionExecApprovalGrants.clearSession(sessionKey);
    if (sessionId) {
      this.sessionActivityChecks.delete(sessionId);
      this.clearCompactionInFlight(sessionId);
      this.goalContinuationCoordinator.clearSession(sessionId);
    }
  }
  if (!sessionId) return;

  if (reason !== 'activity-summary' && (projectedGoal !== null || reason === 'goal' || changedIncarnation || liveGoal)) {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(SessionGoalIpc.Changed, { sessionId });
      }
    }
  }

  const turn = this.activeTurns.get(sessionId);
  const hasActiveRun = source.hasActiveRun === true;
  const status = typeof source.status === 'string' ? source.status.trim().toLowerCase() : '';
  const eventMatchesTurn = Boolean(
    turn && normalizeMessageSessionKey(turn.sessionKey) === normalizeMessageSessionKey(sessionKey),
  );
  const isCreationSnapshot = reason === 'create' || reason === 'new';
  // Native rows may describe queued work or a previously settled run. A
  // catalog/event refresh must not terminate a newer local turn with the same key.
  const isSessionBoundary = reason === 'reset' || reason === 'delete';
  const rowSessionId = typeof source.sessionId === 'string' ? source.sessionId : undefined;
  if (
    reason === 'send' &&
    rowSessionId?.trim() &&
    typeof payload.ts === 'number' &&
    Number.isSafeInteger(payload.ts) &&
    payload.ts >= 0 &&
    (!turn?.gatewaySessionId || (eventMatchesTurn && turn.gatewaySessionId === rowSessionId))
  ) {
    void recordAcceptedInputActivity(this, sessionId, sessionKey, rowSessionId, payload.ts);
  }
  const rowRunId = typeof source.lastRunId === 'string' ? source.lastRunId : undefined;
  const matchesCurrentIdentity = isSessionBoundary || Boolean(
    turn &&
    (!rowSessionId || !turn.gatewaySessionId || rowSessionId === turn.gatewaySessionId) &&
    (!rowRunId || rowRunId === turn.runId),
  );
  const shouldClearRun =
    eventMatchesTurn && matchesCurrentIdentity && !isCreationSnapshot && !hasActiveRun &&
    status && status !== 'running' && status !== 'queued';
  if (!shouldClearRun) return;
  if (this.unknownSessionRuns.has(sessionId)) {
    // Catalog status is not a terminal receipt. Retain uncertain admission so
    // the exact agent.wait path can still reconcile or cancel the original run.
    void this.reconcileDisconnectedTurn(sessionId);
    return;
  }

  const terminalStatus: CoworkSessionStatus = ERROR_TERMINAL_SESSION_STATUSES.has(status)
    ? 'error'
    : 'idle';
  this.rememberTerminalTurn(turn);
  this.cleanupSessionTurn(sessionId);
  this.store.updateSession(sessionId, { status: terminalStatus });
  this.resolveTurn(sessionId);
  this.emit('complete', sessionId, terminalStatus);
}
