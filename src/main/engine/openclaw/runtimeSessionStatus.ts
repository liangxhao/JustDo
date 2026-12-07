import { GoalExecutionPhase } from '../../../shared/cowork/sessionGoal';
import type { SessionWorktreeBinding } from '../../../shared/cowork/sessionRun';
import { SubagentReadFailure } from '../../../shared/cowork/subagentDetails';
import { redactLogText } from '../../core/logging/logRedaction';
import type { CoworkSession, CoworkStore } from '../../data/coworkStore';
import { GoalContinuationCoordinator } from '../../openclaw/goals/goalContinuationCoordinator';
import { buildManagedSessionKey, isCustodySessionKey } from '../../openclaw/sessions/openclawSessionKeys';
import { invalidateSessionListRequests } from '../gateway/sessionListClient';
import { isRetiredPluginReadError } from '../gateway/sessionReadRecovery';
import type { GatewayClientLike, GatewayResponseContext } from '../gateway/types';
import type { CoworkRuntimeStatusOptions } from '../types';
import {
  RUNTIME_SESSION_PAGE_SIZE,
  RUNTIME_SESSION_SNAPSHOT_TTL_MS,
  RUNTIME_STATUS_WARNING_INTERVAL_MS,
  RuntimeSessionSnapshot,
  SessionRuntimeStatus,
  SUBAGENT_STATUS_CACHE_TTL_MS,
} from './runtimeAdapterSupport';
import { type GatewaySubagent, listGatewaySubagents } from './subagentGateway';
import { readSubagentProjection, SubagentReadError } from './subagentRead';
import { OPENCLAW_COMPACT_SESSION_ROW_MODE } from './wire/v2026_10_6';

export interface SubagentStatusSnapshot {
  client: GatewayClientLike;
  clientGeneration: number;
  expiresAt: number;
  subagents: GatewaySubagent[];
}

export interface RuntimeSessionStatusContext {
  readonly subagentStatusCache: Map<string, SubagentStatusSnapshot>;
  readonly subagentStatusRefreshes: Map<string, Promise<GatewaySubagent[]>>;
  readonly refreshSubagentStatuses: (sessionId: string) => Promise<GatewaySubagent[]>;
  readonly ensureGatewayClientReady: () => Promise<void>;
  readonly gatewayClient: GatewayClientLike | null;
  readonly gatewayClientGeneration: number;
  readonly captureGatewayResponseContext: () => GatewayResponseContext | null;
  readonly targetedSessionStatusChecks: Map<string, Set<symbol>>;
  readonly targetedSessionStatusWarnings: Map<string, Map<string, number>>;
  readonly unknownSessionRuns: ReadonlyMap<string, unknown>;
  readonly subagentStatusGenerations: Map<string, number>;
  readonly getSessionKeysForSession: (sessionId: string, session?: CoworkSession | null) => string[];
  readonly store: CoworkStore;
  readonly invalidateSubagentStatusSnapshot: (sessionId: string) => void;
  readonly getSessionRuntimeStatuses: (
    sessionIds: string[],
    options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
  ) => Promise<Record<string, SessionRuntimeStatus>>;
  readonly disconnectedSessionIds: Set<string>;
  readonly disconnectedRecoveryPromises: Map<string, Promise<void>>;
  readonly reconcileDisconnectedTurn: (sessionId: string) => Promise<void>;
  readonly goalContinuationCoordinator: GoalContinuationCoordinator;
  readonly isSessionActive: (sessionId: string) => boolean;
  readonly getActiveRunId: (sessionId: string) => string | undefined;
  readonly compactionInFlightSessionIds: Set<string>;
  readonly rootRunIdBySession: Map<string, string>;
  readonly getRuntimeSessionSnapshot: (
    forceRefresh?: boolean,
    fullScan?: boolean,
  ) => Promise<RuntimeSessionSnapshot>;
  readonly runtimeRowString: (value: unknown) => string;
  readonly isRuntimeSessionRowMainActive: (row: Record<string, unknown>) => boolean;
  readonly isRuntimeSessionRowActive: (row: Record<string, unknown>) => boolean;
  runtimeSessionSnapshot: (RuntimeSessionSnapshot & { expiresAt: number }) | null;
  runtimeSessionSnapshotGeneration: number;
  runtimeSessionSnapshotPromise: Promise<RuntimeSessionSnapshot> | null;
  runtimeSessionSnapshotQueuedRefresh: {
    forceRefresh: boolean;
    fullScan: boolean;
    promise: Promise<RuntimeSessionSnapshot>;
  } | null;
  lastRuntimeStatusWarningAt: number;
}

export async function getSubagentStatuses(
  this: RuntimeSessionStatusContext,
  sessionId?: string,
  forceRefresh = false,
): Promise<{
  subagents: GatewaySubagent[];
}> {
  if (!sessionId) return { subagents: [] };
  if (forceRefresh) {
    invalidateSessionListRequests(this.gatewayClient);
    this.invalidateSubagentStatusSnapshot(sessionId);
  }
  const cached = this.subagentStatusCache.get(sessionId);
  if (
    cached &&
    cached.client === this.gatewayClient &&
    cached.clientGeneration === this.gatewayClientGeneration &&
    cached.expiresAt > Date.now()
  ) {
    return { subagents: cached.subagents };
  }

  let refresh = this.subagentStatusRefreshes.get(sessionId);
  if (!refresh) {
    refresh = this.refreshSubagentStatuses(sessionId);
    this.subagentStatusRefreshes.set(sessionId, refresh);
    const clearRefresh = () => {
      if (this.subagentStatusRefreshes.get(sessionId) === refresh) {
        this.subagentStatusRefreshes.delete(sessionId);
      }
    };
    void refresh.then(clearRefresh, clearRefresh);
  }
  const subagents = await refresh;
  return {
    subagents,
  };
}

export async function refreshSubagentStatuses(
  this: RuntimeSessionStatusContext,
  sessionId: string,
): Promise<GatewaySubagent[]> {
  if (!this.gatewayClient) {
    try {
      await this.ensureGatewayClientReady();
    } catch (error) {
      if (this.gatewayClient) throw error;
      throw new SubagentReadError(
        SubagentReadFailure.Disconnected, 'Gateway client not connected', { cause: error },
      );
    }
  }
  const client = this.gatewayClient;
  if (!client) throw new SubagentReadError(SubagentReadFailure.Disconnected, 'Gateway client not connected');

  const now = Date.now();
  const clientGeneration = this.gatewayClientGeneration;
  const refreshGeneration = this.subagentStatusGenerations.get(sessionId) ?? 0;
  const refreshCurrent = () =>
    (this.subagentStatusGenerations.get(sessionId) ?? 0) === refreshGeneration;
  const subagents = await readSubagentProjection(
    client,
    () => this.gatewayClient === client && this.gatewayClientGeneration === clientGeneration,
    () => {
      const response = refreshCurrent() ? this.captureGatewayResponseContext() : null;
      return response && {
        isCurrent: () => refreshCurrent() && response.isCurrent(),
        isResponseError: response.isResponseError,
      };
    },
    readClient => listGatewaySubagents({
      client: readClient,
      parentKeys: this.getSessionKeysForSession(sessionId),
    }),
  );
  if (
    !refreshCurrent() ||
    !this.store.getSession(sessionId)
  ) {
    return subagents;
  }
  this.subagentStatusCache.set(sessionId, {
    client,
    clientGeneration,
    expiresAt: now + SUBAGENT_STATUS_CACHE_TTL_MS,
    subagents,
  });
  return subagents;
}

export function invalidateSubagentStatusSnapshot(
  this: RuntimeSessionStatusContext,
  sessionId: string,
): void {
  this.subagentStatusCache.delete(sessionId);
  // Let the next caller start an authoritative read even if an older snapshot
  // is still in flight. The generation guard prevents that stale request from
  // repopulating the cache when it eventually resolves.
  this.subagentStatusRefreshes.delete(sessionId);
  this.subagentStatusGenerations.set(
    sessionId,
    (this.subagentStatusGenerations.get(sessionId) ?? 0) + 1,
  );
}

export async function getSessionRuntimeStatus(
  this: RuntimeSessionStatusContext,
  sessionId: string,
  options?: CoworkRuntimeStatusOptions,
): Promise<SessionRuntimeStatus> {
  if (!sessionId) {
    return { known: true, mainRunning: false, subagentRunning: false, running: false };
  }
  if (options?.targeted) {
    if (options.reconcileDisconnected === true &&
      (this.disconnectedSessionIds.has(sessionId) || this.disconnectedRecoveryPromises.has(sessionId))) {
      await this.reconcileDisconnectedTurn(sessionId);
    }
    return getTargetedSessionRuntimeStatus.call(this, sessionId, options);
  }
  const statuses = await this.getSessionRuntimeStatuses([sessionId], options);
  return (
    statuses[sessionId] ?? {
      known: false,
      mainRunning: false,
      subagentRunning: false,
      running: false,
    }
  );
}

function readWorktreeBinding(
  session: CoworkSession | null,
  row?: Record<string, unknown>,
): SessionWorktreeBinding | undefined {
  const nativeSessionKey = session?.nativeSessionKey;
  if (
    !nativeSessionKey || session.external || !row || row.key !== nativeSessionKey ||
    typeof row.sessionId !== 'string' || !row.sessionId.trim() ||
    (row.agentId !== undefined && row.agentId !== session.agentId) ||
    (session.historyBinding && row.sessionId !== session.historyBinding.nativeSessionId)
  ) return;
  if (row.worktree == null) return { nativeSessionKey, isWorktree: false };
  if (typeof row.worktree !== 'object' || Array.isArray(row.worktree)) return;
  const worktreeId = (row.worktree as { id?: unknown }).id;
  if (typeof worktreeId === 'string' && worktreeId.trim()) return { nativeSessionKey, isWorktree: true };
}

function readContinuationRoot(this: RuntimeSessionStatusContext, sessionId: string): string | undefined {
  const rootRunId = this.rootRunIdBySession.get(sessionId);
  if (!rootRunId) return;
  const timing = this.store.getLatestSessionRun(sessionId);
  if (timing?.acceptedAt !== undefined && (timing.rootRunId ?? timing.clientTurnId) === rootRunId) {
    return rootRunId;
  }
}

const TargetedStatusReason = {
  SourceUnavailable: { code: 'source-unavailable', detail: 'the local managed session was unavailable' },
  SourceChanged: { code: 'source-changed', detail: 'the local session changed during the lookup' },
  ConnectionUnavailable: { code: 'connection-unavailable', detail: 'the Gateway connection was unavailable' },
  ConnectionChanged: { code: 'connection-changed', detail: 'the Gateway connection changed during the lookup' },
  UnknownCustody: { code: 'unconfirmed-custody', detail: 'Main still has a run to verify' },
  NativeReadFailed: { code: 'native-read-failed', detail: 'the Gateway session lookup could not be completed' },
  NativeRowMissing: { code: 'native-row-missing', detail: 'the Gateway lookup found no session for this key' },
  NativeRowInvalid: { code: 'native-row-invalid', detail: 'the Gateway returned an invalid session status' },
  NativeSessionMismatch: { code: 'native-session-mismatch', detail: 'the Gateway returned a different native session ID' },
  NativeRevisionMismatch: { code: 'native-revision-mismatch', detail: 'the Gateway lifecycle revision did not match the expected revision' },
  NativeAgentMismatch: { code: 'native-agent-mismatch', detail: 'the Gateway returned a session for a different agent' },
  EventRetired: { code: 'event-retired', detail: 'a Gateway session update invalidated the retried result' },
  RetryIdentityMissing: { code: 'retry-identity-missing', detail: 'a session update invalidated the result before the native session identity could be established for a retry' },
} as const;

type TargetedStatusReason = (typeof TargetedStatusReason)[keyof typeof TargetedStatusReason];
type UnconfirmedCustody = {
  reconciliationPending: boolean;
  recoveryInFlight: boolean;
  unresolvedRunTracked: boolean;
};
const MAX_TARGETED_STATUS_WARNING_SESSIONS = 256;

function describeUnconfirmedCustody(custody: UnconfirmedCustody): string {
  const details = [];
  if (custody.recoveryInFlight) details.push('run reconciliation is in progress');
  else if (custody.reconciliationPending) details.push('run reconciliation is pending');
  if (custody.unresolvedRunTracked) details.push('Main is tracking an unresolved run');
  return details.join(' and ');
}

/** A native current-row observation is independent of unrelated roster invalidations. */
async function getTargetedSessionRuntimeStatus(
  this: RuntimeSessionStatusContext,
  sessionId: string,
  options: CoworkRuntimeStatusOptions,
): Promise<SessionRuntimeStatus> {
  const source = this.store.getSession(sessionId);
  const key = source && !source.external
    ? source.nativeSessionKey || buildManagedSessionKey(sessionId, source.agentId) : undefined;
  const expectedSessionId = options.expectedSessionId ?? source?.historyBinding?.nativeSessionId;
  const expectedLifecycleRevision = options.expectedLifecycleRevision;
  let describeRequests = 0;
  let observedIdentity: { sessionId: string; lifecycleRevision: string | null | undefined } | undefined;
  const unknown = (reason: TargetedStatusReason, custody?: UnconfirmedCustody): SessionRuntimeStatus => {
    const warningsBySession = this.targetedSessionStatusWarnings;
    let warnings = warningsBySession.get(sessionId);
    if (!warnings) {
      warnings = new Map();
      warningsBySession.set(sessionId, warnings);
      if (warningsBySession.size > MAX_TARGETED_STATUS_WARNING_SESSIONS) {
        warningsBySession.delete(warningsBySession.keys().next().value!);
      }
    }
    const warningKey = custody
      ? `${reason.code}/${custody.reconciliationPending}/${custody.recoveryInFlight}/${custody.unresolvedRunTracked}`
      : reason.code;
    const now = performance.now();
    const previous = warnings.get(warningKey);
    if (previous === undefined || now - previous >= RUNTIME_STATUS_WARNING_INTERVAL_MS) {
      warnings.set(warningKey, now);
      const detail = custody ? describeUnconfirmedCustody(custody) : reason.detail;
      console.warn(`[OpenClawRuntime] Session runtime status is unknown because ${detail} ${JSON.stringify({
        reason: reason.code, sessionId, key, expectedSessionId: observedIdentity?.sessionId ?? expectedSessionId ?? null,
        describeRequests, ...custody,
      })}`);
    }
    return { known: false, mainRunning: false, subagentRunning: false, running: false };
  };
  if (!source || source.external || !key) return unknown(TargetedStatusReason.SourceUnavailable);
  const activity = (
    mainRunning: boolean,
    subagentRunning = false,
    rootRunId?: string,
  ): SessionRuntimeStatus => {
    this.targetedSessionStatusWarnings.delete(sessionId);
    const running = mainRunning || subagentRunning;
    return { known: true, mainRunning, subagentRunning, running, ...(rootRunId ? { rootRunId } : {}) };
  };
  const localStatus = (): SessionRuntimeStatus | undefined => {
    const reconciliationPending = this.disconnectedSessionIds.has(sessionId);
    const recoveryInFlight = this.disconnectedRecoveryPromises.has(sessionId);
    const unresolvedRunTracked = this.unknownSessionRuns.has(sessionId);
    if (reconciliationPending || recoveryInFlight || unresolvedRunTracked) {
      return unknown(TargetedStatusReason.UnknownCustody, {
        reconciliationPending, recoveryInFlight, unresolvedRunTracked,
      });
    }
    if (this.isSessionActive(sessionId)) return activity(true, false, this.getActiveRunId(sessionId));
    const phase = this.goalContinuationCoordinator.getSnapshot(sessionId)?.phase;
    if (this.compactionInFlightSessionIds.has(sessionId) ||
      phase === GoalExecutionPhase.Continuing || phase === GoalExecutionPhase.Retrying) {
      return activity(true, false, readContinuationRoot.call(this, sessionId));
    }
  };
  const initialStatus = localStatus();
  if (initialStatus) return initialStatus;
  const identityOf = (row: typeof source) => JSON.stringify([row.agentId, row.cwd, row.permissionMode,
    row.nativeSessionKey, row.historyBinding, row.status, row.nativeParentSessionId,
    row.forkSource, row.handoffSource, row.branchCreationPending]);
  const identity = identityOf(source);
  try { await this.ensureGatewayClientReady(); } catch { return unknown(TargetedStatusReason.ConnectionUnavailable); }
  const client = this.gatewayClient;
  if (!client) return unknown(TargetedStatusReason.ConnectionUnavailable);
  const generation = this.gatewayClientGeneration;
  const sourceCurrent = () => {
    const row = this.store.getSession(sessionId);
    return !!row && !row.external && identityOf(row) === identity;
  };
  const connectionCurrent = () => this.gatewayClient === client && this.gatewayClientGeneration === generation;
  while (describeRequests < 2) {
    const checks = this.targetedSessionStatusChecks.get(key) ?? new Set<symbol>();
    const token = Symbol();
    checks.add(token);
    this.targetedSessionStatusChecks.set(key, checks);
    const eventCurrent = () => this.targetedSessionStatusChecks.get(key) === checks && checks.has(token);
    try {
      if (!sourceCurrent()) return unknown(TargetedStatusReason.SourceChanged);
      if (!connectionCurrent()) return unknown(TargetedStatusReason.ConnectionChanged);
      const statusBeforeRead = localStatus();
      if (statusBeforeRead) return statusBeforeRead;
      const observedAt = Date.now();
      describeRequests += 1;
      const described = await client.request<{ session?: Record<string, unknown> | null }>(
        'sessions.describe', { key, agentId: source.agentId },
      );
      if (!sourceCurrent()) return unknown(TargetedStatusReason.SourceChanged);
      if (!connectionCurrent()) return unknown(TargetedStatusReason.ConnectionChanged);
      const statusAfterRead = localStatus();
      if (statusAfterRead) return statusAfterRead;
      const row = described?.session;
      if (row === null) {
        if (!eventCurrent()) return unknown(TargetedStatusReason.RetryIdentityMissing);
        const fresh = !expectedSessionId && !observedIdentity && !source.nativeSessionKey && !source.historyBinding &&
          source.status === 'idle' && !source.forkSource && !source.handoffSource &&
          !source.nativeParentSessionId && !source.branchCreationPending &&
          this.store.getSessionRuns(sessionId).length === 0 &&
          /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(sessionId);
        return fresh ? activity(false) : unknown(TargetedStatusReason.NativeRowMissing);
      }
      if (!row || row.key !== key || typeof row.sessionId !== 'string' || !row.sessionId ||
        typeof row.hasActiveRun !== 'boolean' ||
        (row.hasActiveSubagentRun !== undefined && typeof row.hasActiveSubagentRun !== 'boolean'))
        return unknown(TargetedStatusReason.NativeRowInvalid);
      if ((expectedSessionId !== undefined && row.sessionId !== expectedSessionId) ||
        (observedIdentity && row.sessionId !== observedIdentity.sessionId))
        return unknown(TargetedStatusReason.NativeSessionMismatch);
      if ((expectedLifecycleRevision !== undefined && row.lifecycleRevision !== expectedLifecycleRevision) ||
        (observedIdentity && row.lifecycleRevision !== observedIdentity.lifecycleRevision))
        return unknown(TargetedStatusReason.NativeRevisionMismatch);
      if (row.agentId !== undefined && row.agentId !== source.agentId)
        return unknown(TargetedStatusReason.NativeAgentMismatch);
      if (!eventCurrent()) {
        if (describeRequests === 2) return unknown(TargetedStatusReason.EventRetired);
        if (!(row.lifecycleRevision === undefined || row.lifecycleRevision === null ||
          (typeof row.lifecycleRevision === 'string' && row.lifecycleRevision.length > 0)))
          return unknown(TargetedStatusReason.RetryIdentityMissing);
        // sessions.create responds before its asynchronous change publication.
        // Discard the retired response and observe once more, within the same
        // product, transport and native incarnation. No write is replayed.
        observedIdentity = { sessionId: row.sessionId, lifecycleRevision: row.lifecycleRevision as string | null | undefined };
        continue;
      }
      // Native omits hasActiveSubagentRun when its complete descendant projection is inactive.
      const mainRunning = row.hasActiveRun;
      const subagentRunning = options.includeSubagents === true && row.hasActiveSubagentRun === true;
      // Native membership can include a directly spawned subagent or an
      // abort controller that still matches the logical key after a reset.
      const rootRunId = !mainRunning && subagentRunning
        ? readContinuationRoot.call(this, sessionId) : undefined;
      const worktreeBinding = readWorktreeBinding(source, row);
      return {
        ...activity(mainRunning, subagentRunning, rootRunId),
        ...(options.includeSubagents === true ? {
          subagentActivity: { sessionKey: key, sessionId: row.sessionId, observedAt, running: subagentRunning },
        } : {}),
        ...(worktreeBinding && { worktreeBinding }),
      };
    } catch {
      return unknown(TargetedStatusReason.NativeReadFailed);
    } finally {
      checks.delete(token);
      if (!checks.size && this.targetedSessionStatusChecks.get(key) === checks)
        this.targetedSessionStatusChecks.delete(key);
    }
  }
  return unknown(TargetedStatusReason.EventRetired);
}

/** Native child notifications need not name every ancestor; ambiguous lineage retires all readers. */
export function invalidateTargetedSessionStatusChecks(checks: Map<string, Set<symbol>>, payload: Record<string, unknown>): void {
  const session = payload.session;
  const row = session && typeof session === 'object' && !Array.isArray(session)
    ? session as Record<string, unknown> : payload;
  const key = [row.key, payload.key, payload.sessionKey].find((value): value is string => typeof value === 'string' && value.length > 0);
  const owners = [row.spawnedBy, row.parentSessionKey, row.controlOwnerSessionKey,
    payload.spawnedBy, payload.parentSessionKey, payload.controlOwnerSessionKey,
    ...(Array.isArray(row.childOwnerSessionKeys) ? row.childOwnerSessionKeys : []),
    ...(Array.isArray(payload.childOwnerSessionKeys) ? payload.childOwnerSessionKeys : [])];
  const controlOwner = Object.hasOwn(row, 'controlOwnerSessionKey') ? row.controlOwnerSessionKey : payload.controlOwnerSessionKey;
  // A full native root publication explicitly says it has no control owner.
  // G -> C does not prove C has no parent S, even when neither event field names S.
  if (!key || controlOwner !== null || owners.some(value => typeof value === 'string' && value.length > 0)) {
    checks.clear(); return;
  }
  checks.delete(key);
}

export async function getSessionRuntimeStatuses(
  this: RuntimeSessionStatusContext,
  sessionIds: string[],
  options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
): Promise<Record<string, SessionRuntimeStatus>> {
  const uniqueSessionIds = [...new Set(sessionIds.filter(Boolean))];
  const disconnected = uniqueSessionIds.filter(
    sessionId =>
      this.disconnectedSessionIds.has(sessionId) ||
      this.disconnectedRecoveryPromises.has(sessionId),
  );
  if (disconnected.length > 0) {
    await Promise.all(disconnected.map(sessionId => this.reconcileDisconnectedTurn(sessionId)));
  }
  const hasLocalTurn = (sessionId: string) =>
    !this.disconnectedSessionIds.has(sessionId) && this.isSessionActive(sessionId);
  const statuses: Record<string, SessionRuntimeStatus> = {};
  if (
    options?.includeSubagents !== true &&
    uniqueSessionIds.every(sessionId => hasLocalTurn(sessionId) || this.compactionInFlightSessionIds.has(sessionId))
  ) {
    for (const sessionId of uniqueSessionIds) {
      const rootRunId = hasLocalTurn(sessionId) ? this.getActiveRunId(sessionId)
        : readContinuationRoot.call(this, sessionId);
      statuses[sessionId] = {
        known: true,
        mainRunning: true,
        subagentRunning: false,
        running: true,
        ...(rootRunId ? { rootRunId } : {}),
      };
    }
    return statuses;
  }

  const snapshot = await this.getRuntimeSessionSnapshot(
    options?.forceRefresh === true,
    options?.fullScan === true,
  );
  const parentByKey = new Map<string, string>();
  const rowByKey = new Map<string, Record<string, unknown>>();
  for (const row of snapshot.sessions) {
    const key = this.runtimeRowString(row.key);
    if (typeof row.key === 'string') rowByKey.set(row.key, row);
    const parent = this.runtimeRowString(row.spawnedBy);
    if (key && parent) parentByKey.set(key, parent);
  }

  for (const sessionId of uniqueSessionIds) {
    const localTurnActive = hasLocalTurn(sessionId);
    const compacting = this.compactionInFlightSessionIds.has(sessionId);
    const localRunning = localTurnActive || compacting;
    const phase = this.goalContinuationCoordinator.getSnapshot(sessionId)?.phase;
    const scheduling = phase === GoalExecutionPhase.Continuing || phase === GoalExecutionPhase.Retrying;
    if (!snapshot.known && !localRunning && !scheduling) {
      statuses[sessionId] = {
        known: false,
        mainRunning: false,
        subagentRunning: false,
        running: false,
      };
      continue;
    }

    const session = this.store.getSession(sessionId);
    const sessionKeys = new Set(this.getSessionKeysForSession(sessionId, session));
    const nativeKey = session?.nativeSessionKey;
    const worktreeBinding = snapshot.known && nativeKey
      ? readWorktreeBinding(session, rowByKey.get(nativeKey))
      : undefined;
    const hasMainSessionRow = snapshot.sessions.some(row =>
      sessionKeys.has(this.runtimeRowString(row.key)),
    );
    const nativeMainRunning = snapshot.sessions.some(row =>
      sessionKeys.has(this.runtimeRowString(row.key)) && this.isRuntimeSessionRowMainActive(row),
    );
    const mainRunning = localRunning || nativeMainRunning;
    let subagentRunning = false;
    if (options?.includeSubagents) {
      subagentRunning = snapshot.sessions.some(
        row => sessionKeys.has(this.runtimeRowString(row.key)) && row.hasActiveSubagentRun === true,
      );
      subagentRunning ||= snapshot.sessions.some(row => {
        if (!this.isRuntimeSessionRowActive(row)) return false;
        let parent = parentByKey.get(this.runtimeRowString(row.key));
        const visited = new Set<string>();
        while (parent && !visited.has(parent)) {
          if (sessionKeys.has(parent)) return true;
          visited.add(parent);
          parent = parentByKey.get(parent);
        }
        return false;
      });
    }
    const requestedStateIsCovered =
      mainRunning ||
      !snapshot.hasMore ||
      (hasMainSessionRow && options?.includeSubagents !== true) ||
      subagentRunning;
    const known =
      localRunning ||
      scheduling ||
      (snapshot.known &&
        requestedStateIsCovered &&
        (!this.disconnectedSessionIds.has(sessionId) || mainRunning || subagentRunning));
    const rootRunId = localTurnActive ? this.getActiveRunId(sessionId)
      : !nativeMainRunning && (compacting || subagentRunning || scheduling)
        ? readContinuationRoot.call(this, sessionId) : undefined;
    const exactKey = nativeKey || session?.external?.sessionKey ||
      (session && buildManagedSessionKey(sessionId, session.agentId));
    const row = exactKey ? rowByKey.get(exactKey) : undefined;
    const subagentActivity = options?.includeSubagents && snapshot.known && snapshot.observedAt !== undefined &&
      exactKey && typeof row?.sessionId === 'string' && row.sessionId.trim() &&
      (!session?.historyBinding || session.historyBinding.nativeSessionId === row.sessionId) &&
      (row.agentId === undefined || row.agentId === session?.agentId) &&
      (row.hasActiveSubagentRun === true ||
        (!snapshot.hasMore && (row.hasActiveSubagentRun === undefined || row.hasActiveSubagentRun === false)))
      ? { sessionKey: exactKey, sessionId: row.sessionId, observedAt: snapshot.observedAt, running: row.hasActiveSubagentRun === true }
      : undefined;
    statuses[sessionId] = {
      known,
      mainRunning,
      subagentRunning,
      ...(subagentActivity && { subagentActivity }),
      running: mainRunning || subagentRunning || scheduling,
      ...(worktreeBinding && { worktreeBinding }),
      ...(rootRunId ? { rootRunId } : {}),
    };
  }
  return statuses;
}

export function runtimeRowString(this: RuntimeSessionStatusContext, value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function isRuntimeSessionRowMainActive(
  this: RuntimeSessionStatusContext,
  row: Record<string, unknown>,
): boolean {
  return (
    row.hasActiveRun === true ||
    row.runState === 'active' ||
    // Current Gateway activity flags outrank persisted status strings.
    (row.hasActiveRun === undefined &&
      row.runState === undefined &&
      (row.status === 'pending' || row.status === 'running'))
  );
}

export function isRuntimeSessionRowActive(
  this: RuntimeSessionStatusContext,
  row: Record<string, unknown>,
): boolean {
  return (
    this.isRuntimeSessionRowMainActive(row) ||
    row.hasActiveSubagentRun === true ||
    row.subagentRunState === 'active' ||
    row.subagentRunState === 'pending'
  );
}

export function invalidateRuntimeSessionSnapshot(this: RuntimeSessionStatusContext): void {
  this.runtimeSessionSnapshot = null;
  this.runtimeSessionSnapshotGeneration += 1;
}

const SNAPSHOT_RECOVERY_DELAYS_MS = [250, 750, 1_500, 2_500] as const;
const SNAPSHOT_RECOVERY_BUDGET_MS = 10_000;

function isRetiredPluginResponse(error: unknown, getResponse: () => GatewayResponseContext | null): boolean {
  if (!isRetiredPluginReadError(error)) return false;
  const response = getResponse();
  return response?.isCurrent() === true && response.isResponseError(error);
}

export async function getRuntimeSessionSnapshot(
  this: RuntimeSessionStatusContext,
  forceRefresh = false,
  fullScan = false,
): Promise<RuntimeSessionSnapshot> {
  const now = Date.now();
  if (
    !forceRefresh &&
    this.runtimeSessionSnapshot &&
    this.runtimeSessionSnapshot.expiresAt > now &&
    (!fullScan || !this.runtimeSessionSnapshot.hasMore)
  ) {
    return this.runtimeSessionSnapshot;
  }
  if (this.runtimeSessionSnapshotPromise) {
    if (!forceRefresh && !fullScan) return this.runtimeSessionSnapshotPromise;
    let queued = this.runtimeSessionSnapshotQueuedRefresh;
    if (!queued) {
      const pending = this.runtimeSessionSnapshotPromise;
      queued = {
        forceRefresh,
        fullScan,
        promise: pending,
      };
      const request = queued;
      this.runtimeSessionSnapshotQueuedRefresh = request;
      request.promise = pending.then(snapshot => {
        // Release the queued slot before starting the next read. Notifications
        // arriving during that read must still be able to request a newer one.
        if (this.runtimeSessionSnapshotQueuedRefresh === request) {
          this.runtimeSessionSnapshotQueuedRefresh = null;
        }
        return request.forceRefresh || (request.fullScan && snapshot.hasMore)
          ? this.getRuntimeSessionSnapshot(request.forceRefresh, request.fullScan)
          : snapshot;
      }).finally(() => {
        if (this.runtimeSessionSnapshotQueuedRefresh === request) {
          this.runtimeSessionSnapshotQueuedRefresh = null;
        }
      });
    } else {
      queued.forceRefresh ||= forceRefresh;
      queued.fullScan ||= fullScan;
    }
    return queued.promise;
  }
  const client = this.gatewayClient;
  if (!client) return { known: false, sessions: [], hasMore: false };
  if (forceRefresh) invalidateSessionListRequests(client);
  const clientGeneration = this.gatewayClientGeneration;
  const connectionCurrent = () => this.gatewayClient === client && this.gatewayClientGeneration === clientGeneration;
  let snapshotGeneration = this.runtimeSessionSnapshotGeneration;

  this.runtimeSessionSnapshotPromise = (async (): Promise<RuntimeSessionSnapshot> => {
    let recoveryDeadline: number | undefined;
    for (let attempt = 0; ; attempt += 1) {
      // Every recovery is a new scan: never combine pages across a plugin reload.
      const sessions: Array<Record<string, unknown>> = [];
      let offset = 0;
      let observedAt: number | undefined;
      try {
        while (true) {
          if (!connectionCurrent() || snapshotGeneration !== this.runtimeSessionSnapshotGeneration) {
            return { known: false, sessions: [], hasMore: false };
          }
          const remaining = recoveryDeadline === undefined ? undefined
            : Math.ceil(recoveryDeadline - performance.now());
          if (remaining !== undefined && remaining <= 0) throw new Error('Session snapshot recovery timed out');
          const args: Parameters<GatewayClientLike['request']> = ['sessions.list', {
            rowMode: OPENCLAW_COMPACT_SESSION_ROW_MODE,
            limit: RUNTIME_SESSION_PAGE_SIZE,
            ...(offset > 0 ? { offset } : {}),
          }];
          if (remaining !== undefined) args[2] = { timeoutMs: remaining, signal: AbortSignal.timeout(remaining) };
          const result = await client.request<{
            ts?: number;
            sessions?: Array<Record<string, unknown>>;
            hasMore?: boolean;
            nextOffset?: number | null;
          }>(...args);
          if (!connectionCurrent() || snapshotGeneration !== this.runtimeSessionSnapshotGeneration) {
            return { known: false, sessions: [], hasMore: false };
          }
          if (recoveryDeadline !== undefined && performance.now() >= recoveryDeadline) {
            throw new Error('Session snapshot recovery timed out');
          }
          // A concurrent session-list caller may have started this page.
          // Preserve Gateway's own snapshot time instead of dating that page when we joined.
          const pageObservedAt = typeof result.ts === 'number' && Number.isSafeInteger(result.ts) && result.ts > 0
            ? result.ts : undefined;
          observedAt = offset === 0 ? pageObservedAt
            : observedAt !== undefined && pageObservedAt !== undefined ? Math.min(observedAt, pageObservedAt) : undefined;
          const page = result.sessions ?? [];
          sessions.push(
            ...page.filter(
              row =>
                !isCustodySessionKey(typeof row.key === 'string' ? row.key : undefined),
            ),
          );
          const hasMore =
            result.hasMore === true ||
            (result.hasMore === undefined && page.length >= RUNTIME_SESSION_PAGE_SIZE);
          if (!fullScan || !hasMore) {
            const { nextOffset } = result;
            const canContinue = result.hasMore === true &&
              typeof nextOffset === 'number' && Number.isSafeInteger(nextOffset) && nextOffset > offset;
            return { known: true, sessions, hasMore,
              ...(observedAt !== undefined && { observedAt }), ...(canContinue ? { nextOffset } : {}) };
          }
          if (page.length === 0) return { known: true, sessions, hasMore: true,
            ...(observedAt !== undefined && { observedAt }) };
          offset += page.length;
        }
      } catch (error) {
        if (!connectionCurrent()) return { known: false, sessions: [], hasMore: false };
        if (attempt >= SNAPSHOT_RECOVERY_DELAYS_MS.length ||
          !isRetiredPluginResponse(error, () => this.captureGatewayResponseContext())) throw error;
        recoveryDeadline ??= performance.now() + SNAPSHOT_RECOVERY_BUDGET_MS;
        const delay = SNAPSHOT_RECOVERY_DELAYS_MS[attempt];
        if (performance.now() + delay >= recoveryDeadline) throw error;
        await new Promise(resolve => setTimeout(resolve, delay));
        if (!connectionCurrent()) return { known: false, sessions: [], hasMore: false };
        if (performance.now() >= recoveryDeadline) throw error;
        invalidateSessionListRequests(client);
        // A fresh first page covers earlier invalidations; later events still retire it.
        snapshotGeneration = this.runtimeSessionSnapshotGeneration;
      }
    }
  })()
    .catch((error): RuntimeSessionSnapshot => {
      if (now - this.lastRuntimeStatusWarningAt >= RUNTIME_STATUS_WARNING_INTERVAL_MS) {
        this.lastRuntimeStatusWarningAt = now;
        console.warn(`[OpenClawRuntime] Failed to query session runtime snapshot ${JSON.stringify({
          error: redactLogText(error instanceof Error ? error.message : String(error)),
        })}`);
      }
      return { known: false, sessions: [], hasMore: false };
    })
    .then(snapshot => {
      if (!connectionCurrent() || snapshotGeneration !== this.runtimeSessionSnapshotGeneration) {
        return { known: false, sessions: [], hasMore: false };
      }

      this.runtimeSessionSnapshot = {
        ...snapshot,
        expiresAt: Date.now() + RUNTIME_SESSION_SNAPSHOT_TTL_MS,
      };
      return snapshot;
    })
    .finally(() => {
      this.runtimeSessionSnapshotPromise = null;
    });
  return this.runtimeSessionSnapshotPromise;
}
