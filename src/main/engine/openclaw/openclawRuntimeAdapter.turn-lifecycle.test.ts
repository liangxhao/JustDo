import { expect, test, vi } from 'vitest';

const { sendToRenderer } = vi.hoisted(() => ({ sendToRenderer: vi.fn() }));

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => process.cwd(),
    getVersion: () => 'test-version',
  },
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: sendToRenderer } }],
  },
}));

vi.mock('../../cowork/coworkLogger', () => ({
  coworkLog: vi.fn(),
}));

import { createDefaultAgentRuntimeSettings } from '../../../shared/agents/agentRuntimeSettings';
import { normalizeAgentEvent } from '../../../shared/openclaw/agentEvent';
import type { GatewayClientLike, NativeRunTerminalReceipt, SessionTurn } from '../gateway/types';
import { AUTOMATIC_ERROR_RETRY_SETTLEMENT_GRACE_MS, type AutomaticErrorRetryLifecycle } from './automaticErrorRetry/lifecycle';
import { OpenClawRuntimeAdapter } from './openclawRuntimeAdapter';
import type { RuntimeSessionSnapshot } from './runtimeAdapterSupport';

const LONG_COMPACTION_DURATION_MS = 2 * 60 * 60 * 1000;

function createEmptyStore() {
  const session = {
    id: 'session-1',
    title: 'Test Session',
    status: 'completed',
    pinned: false,
    cwd: process.cwd(),
    executionMode: 'local',
    permissionMode: 'full' as const,
    activeSkillIds: [],
    agentId: 'main',
    modelRef: 'openai/gpt-5',
    messages: [] as Array<Record<string, unknown>>,
    createdAt: 1,
    updatedAt: 1,
  };
  let persistedGoalExecution: Record<string, unknown> | null = null;
  const planHandoffs = new Map<string, Record<string, unknown>>();
  return {
    session,
    planHandoffs,
    store: {
      getAgentRuntimeSettings: () => createDefaultAgentRuntimeSettings(),
      getSession: (sessionId: string) => (sessionId === session.id ? session : null),
      getAgent: () => null,
      updateSession: () => {},
      getSessionRunByClientTurnId: () => undefined,
      listSessions: () => [
        {
          id: session.id,
          title: session.title,
          status: session.status,
          pinned: false,
          groupId: null,
          agentId: 'main',
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
        },
      ],
      getGoalExecutionSnapshot: () => persistedGoalExecution,
      setGoalExecutionSnapshot: (snapshot: Record<string, unknown>) => {
        persistedGoalExecution = snapshot;
      },
      clearGoalExecutionSnapshot: () => {
        persistedGoalExecution = null;
      },
      createPlanHandoff: (input: Record<string, unknown>) => {
        const existing = planHandoffs.get(input.planId as string);
        if (existing) return existing;
        const handoff = {
          ...input,
          state: 'presented',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        planHandoffs.set(input.planId as string, handoff);
        return handoff;
      },
      migratePlanHandoffArtifact: (planId: string, artifact: Record<string, unknown>) => {
        const existing = planHandoffs.get(planId);
        if (!existing) throw new Error('Plan handoff not found.');
        const migrated = { ...existing, artifact, updatedAt: Date.now() };
        planHandoffs.set(planId, migrated);
        return migrated;
      },
      getPlanHandoff: (planId: string) => planHandoffs.get(planId),
      listRecoverablePlanHandoffs: () =>
        [...planHandoffs.values()].filter(handoff => handoff.state !== 'resolved'),
      transitionPlanHandoff: (input: Record<string, unknown>) => {
        const existing = planHandoffs.get(input.planId as string);
        if (!existing) throw new Error('Plan handoff not found.');
        const updated = {
          ...existing,
          state: input.nextState,
          ...(input.implementationSessionKey
            ? { implementationSessionKey: input.implementationSessionKey }
            : {}),
          ...(input.implementationGatewaySessionId
            ? { implementationGatewaySessionId: input.implementationGatewaySessionId }
            : {}),
          ...(input.implementationRunId ? { implementationRunId: input.implementationRunId } : {}),
          updatedAt: Date.now(),
        };
        planHandoffs.set(input.planId as string, updated);
        return updated;
      },
    },
  };
}

const createSessionTurn = (overrides: Partial<SessionTurn> = {}): SessionTurn => ({
  sessionId: 'session-1',
  sessionKey: 'agent:main:justdo:session-1',
  runId: 'run-1',
  turnToken: 1,
  stopRequested: false,
  knownRunIds: new Set(['run-1']),
  ...overrides,
});

type StopTestAdapter = {
  activeTurns: Map<string, SessionTurn>;
  gatewayClient: GatewayClientLike | null;
  goalContinuationCoordinator: { rollbackStop: (sessionId: string) => void };
  ensureGatewayClientReady: () => Promise<void>;
  reconcilePendingApprovals: () => Promise<void>;
  approvalReconciliation: { events: unknown[] } | null;
};

test('records only a matching whole-run terminal after chat final retires its binding', () => {
  const { store } = createEmptyStore();
  const recordSessionRunExecutionTiming = vi.fn();
  const adapter = new OpenClawRuntimeAdapter({ ...store, recordSessionRunExecutionTiming }, {});
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    sessionIdBySessionKey: Map<string, string>;
    gatewayClientGeneration: number;
    handleGatewayEvent: (event: { event: string; payload: unknown; seq?: number }) => void;
  };
  internals.gatewayClientGeneration = 7;
  const turn = createSessionTurn({ gatewaySessionId: 'native-1', lifecycleGeneration: 'epoch-1',
    lastAgentSeq: 1, status: 'running' });
  internals.activeTurns.set(turn.sessionId, turn);
  internals.sessionIdBySessionKey.set(turn.sessionKey, turn.sessionId);
  internals.handleGatewayEvent({ event: 'chat', payload: {
    sessionKey: turn.sessionKey, sessionId: 'native-1', lifecycleGeneration: 'epoch-1',
    runId: turn.runId, state: 'final',
  } });
  expect(internals.activeTurns.has(turn.sessionId)).toBe(false);
  expect(adapter.getRunTerminalReceipt(turn.runId)).toBeNull();
  const terminal = {
    sessionKey: turn.sessionKey, sessionId: 'native-1', lifecycleGeneration: 'epoch-1',
    runId: turn.runId, seq: 3, stream: 'lifecycle',
    data: { phase: 'end', executionSettled: true, startedAt: 1000, endedAt: 1234 },
  };
  for (const changed of [
    { sessionId: 'replacement' }, { lifecycleGeneration: 'replacement' }, { runId: 'other' },
    { sessionKey: `${turn.sessionKey}:child` }, { seq: 1 },
    { seq: undefined, aseq: 3 },
    { seq: 2, data: { phase: 'finishing', startedAt: 1000, endedAt: 1100 } },
  ]) {
    internals.handleGatewayEvent({ event: 'agent', seq: 90, payload: { ...terminal, ...changed } });
    expect(adapter.getRunTerminalReceipt(turn.runId)).toBeNull();
  }
  expect(recordSessionRunExecutionTiming).not.toHaveBeenCalled();
  internals.handleGatewayEvent({ event: 'agent', payload: terminal });
  expect(recordSessionRunExecutionTiming).toHaveBeenCalledExactlyOnceWith(turn.sessionId, turn.runId, {
    startedAt: 1000, endedAt: 1234,
  });
  expect(adapter.getRunTerminalReceipt(turn.runId)).toEqual({
    runId: turn.runId, sessionKey: turn.sessionKey, sessionId: 'native-1',
    lifecycleGeneration: 'epoch-1', clientGeneration: 7, agentSeq: 3, executionSettled: true,
    status: 'completed', endedAt: 1234,
  });
  const returned = adapter.getRunTerminalReceipt(turn.runId)!;
  returned.status = 'failed';
  expect(adapter.getRunTerminalReceipt(turn.runId)?.status).toBe('completed');
  internals.handleGatewayEvent({ event: 'agent', payload: { ...terminal, seq: 4,
    data: { phase: 'error', executionSettled: true, error: 'Settled failure' } } });
  internals.handleGatewayEvent({ event: 'agent', payload: { ...terminal, seq: 3 } });
  expect(adapter.getRunTerminalReceipt(turn.runId)?.status).toBe('failed');
  expect(adapter.getRunTerminalReceipt(turn.runId)?.agentSeq).toBe(4);
});

test.each([
  { connectionChange: 'WebSocket reconnect', gatewayRestarted: false, startedAt: 1_000 },
  { connectionChange: 'Gateway restart', gatewayRestarted: true, startedAt: 4_000 },
])('counts native retry time after $connectionChange', async ({ gatewayRestarted, startedAt }) => {
  const { store } = createEmptyStore();
  const recordSessionRunExecutionTiming = vi.fn();
  const getGatewayLifecycleGeneration = vi.fn(() => 1);
  const adapter = new OpenClawRuntimeAdapter({ ...store, recordSessionRunExecutionTiming }, { getGatewayLifecycleGeneration });
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    sessionIdBySessionKey: Map<string, string>;
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    handleGatewayEvent: (event: { event: string; payload: unknown }) => void;
  };
  const request = vi.fn();
  const gatewayClient = { request } as unknown as GatewayClientLike;
  internals.gatewayClient = gatewayClient;
  internals.gatewayClientGeneration = 7;
  const turn = createSessionTurn({ gatewaySessionId: 'native-1', lifecycleGeneration: 'epoch-1',
    lastAgentSeq: 0, status: 'running' });
  internals.activeTurns.set(turn.sessionId, turn);
  internals.sessionIdBySessionKey.set(turn.sessionKey, turn.sessionId);
  const identity = { sessionKey: turn.sessionKey, sessionId: 'native-1', runId: turn.runId };
  const lifecycle = (seq: number, data: Record<string, unknown>, overrides = {}) => {
    internals.handleGatewayEvent({ event: 'agent', payload: { ...identity, seq, stream: 'lifecycle', data, ...overrides } });
  };

  lifecycle(1, { phase: 'start', startedAt: 500 }, { sessionId: 'previous-native' });
  lifecycle(2, { phase: 'start', startedAt: 600 }, { lifecycleGeneration: 'previous-epoch' });
  lifecycle(3, { phase: 'start', startedAt: -1 });
  const readStatus = () => adapter.getSessionRuntimeStatus(turn.sessionId, { targeted: true });
  await expect(readStatus()).resolves.not.toHaveProperty('executionStart');
  lifecycle(4, { phase: 'start', startedAt: 1_000 });
  lifecycle(5, { phase: 'finishing', startedAt: 1_000, endedAt: 2_000 });
  internals.gatewayClient = null;
  await expect(readStatus()).resolves.not.toHaveProperty('executionStart');
  internals.gatewayClient = gatewayClient;
  internals.gatewayClientGeneration = 8;
  lifecycle(6, { phase: 'start', startedAt: 4_000 });
  if (gatewayRestarted) getGatewayLifecycleGeneration.mockReturnValue(2);
  const status = await readStatus();
  if (gatewayRestarted) expect(status).not.toHaveProperty('executionStart');
  else expect(status.executionStart).toEqual({
    runId: turn.runId, nativeSessionId: 'native-1', startedAt: 1_000, verifiedAt: expect.any(Number),
  });
  expect(request).not.toHaveBeenCalled();
  internals.handleGatewayEvent({ event: 'chat', payload: { ...identity, state: 'final' } });
  expect(internals.activeTurns.has(turn.sessionId)).toBe(false);
  expect(recordSessionRunExecutionTiming).not.toHaveBeenCalled();

  lifecycle(7, { phase: 'end', executionSettled: true, startedAt: 4_000, endedAt: 7_000 });

  expect(recordSessionRunExecutionTiming).toHaveBeenCalledExactlyOnceWith(turn.sessionId, turn.runId, {
    startedAt, endedAt: 7_000,
  });
});

test('restores the active clock from current native evidence after reconnect', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, { getGatewayLifecycleGeneration: () => 1 });
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    disconnectedSessionIds: Set<string>;
    gatewayClient: GatewayClientLike;
    gatewayClientGeneration: number;
    sessionIdBySessionKey: Map<string, string>;
    runtimeSessionSnapshot: (RuntimeSessionSnapshot & { expiresAt: number }) | null;
    handleGatewayEvent: (event: { event: string; payload: unknown }) => void;
  };
  const turn = createSessionTurn({ gatewaySessionId: 'native-1' });
  const describe = vi.fn<() => Promise<{ session: Record<string, unknown> | null }>>()
    .mockResolvedValue({ session: null });
  const request = vi.fn(async (method: string, _params: unknown) => method === 'sessions.describe'
    ? describe() : { runId: turn.runId, status: 'timeout' });
  internals.gatewayClient = { request } as unknown as GatewayClientLike;
  internals.activeTurns.set(turn.sessionId, turn);
  internals.sessionIdBySessionKey.set(turn.sessionKey, turn.sessionId);
  internals.handleGatewayEvent({ event: 'agent', payload: {
    sessionKey: turn.sessionKey, sessionId: 'native-1', runId: turn.runId,
    seq: 1, stream: 'lifecycle', data: { phase: 'start', startedAt: 1_000 },
  } });
  internals.disconnectedSessionIds.add(turn.sessionId);

  const readStatus = () => adapter.getSessionRuntimeStatus(turn.sessionId, { targeted: true, reconcileDisconnected: true });
  const row = { key: turn.sessionKey, sessionId: 'native-1', hasActiveRun: true, activeRunIds: [turn.runId] };
  const setSnapshot = (nativeRow: Record<string, unknown>, observedAt: number) => {
    internals.runtimeSessionSnapshot = { known: true, hasMore: false, sessions: [nativeRow], observedAt, expiresAt: Date.now() + 1_000 };
  };
  await expect(readStatus()).resolves.not.toHaveProperty('executionStart');
  setSnapshot({ ...row, sessionId: 'native-other' }, 1_500);
  await expect(readStatus()).resolves.not.toHaveProperty('executionStart');
  setSnapshot({ ...row, activeRunIds: ['other-run'] }, 1_500);
  await expect(readStatus()).resolves.not.toHaveProperty('executionStart');
  setSnapshot(row, 999);
  await expect(readStatus()).resolves.not.toHaveProperty('executionStart');

  const rendererConnectedAt = 1_750;
  setSnapshot(row, 1_500);
  const status = await readStatus();
  expect(status).toMatchObject({
    known: false, mainRunning: false, running: false,
    executionStart: { runId: turn.runId, nativeSessionId: 'native-1', startedAt: 1_000 },
  });
  expect(status.executionStart?.verifiedAt).toBeGreaterThan(rendererConnectedAt);
  expect(internals.runtimeSessionSnapshot?.observedAt).toBe(1_500);
  expect(internals.disconnectedSessionIds.has(turn.sessionId)).toBe(true);

  turn.preparedIdentity = { lifecycleRevision: 'current-revision', clientGeneration: internals.gatewayClientGeneration };
  const describedRow = { ...row, lifecycleRevision: turn.preparedIdentity.lifecycleRevision };
  setSnapshot({ ...row, key: 'different-session' }, 1_500);
  describe.mockResolvedValueOnce({ session: { ...describedRow, lifecycleRevision: 'old-revision' } });
  await expect(readStatus()).resolves.not.toHaveProperty('executionStart');
  describe.mockResolvedValue({ session: describedRow });
  for (const rosterRow of [{ ...row, key: 'different-session' }, { ...row, activeRunIds: undefined }]) {
    setSnapshot(rosterRow, 1_500);
    await expect(readStatus()).resolves.toMatchObject({
      known: false, running: false, executionStart: { runId: turn.runId, startedAt: 1_000 },
    });
  }
  expect(request.mock.calls.filter(([method]) => method === 'sessions.describe').map(([, params]) => params)).toEqual(
    Array.from({ length: 5 }, () => ({ key: turn.sessionKey })),
  );

  let resolveRead!: (result: { session: typeof describedRow }) => void;
  describe.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));
  const pendingStatus = readStatus();
  await vi.waitFor(() => expect(describe).toHaveBeenCalledTimes(6));
  internals.gatewayClientGeneration += 1;
  resolveRead({ session: describedRow });
  await expect(pendingStatus).resolves.not.toHaveProperty('executionStart');
});

test.each([
  ['blocked', 'error', 'context_overflow', 'context_overflow'],
  ['blocked', 'error', undefined, undefined],
  ['blocked', 'timeout', 'context_overflow', undefined],
  ['recoverable', 'error', 'context_overflow', undefined],
] as const)('retains context overflow only from a blocked, settled failure (%s, %s, %s)', (livenessState, stopReason, failoverReason, expected) => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as {
    rememberTerminalTurn: (turn: SessionTurn) => void;
    handleGatewayEvent: (event: { event: string; payload: unknown }) => void;
  };
  const turn = createSessionTurn({ gatewaySessionId: 'native-1', lastAgentSeq: 1 });
  internals.rememberTerminalTurn(turn);
  const terminal = {
    sessionKey: turn.sessionKey, sessionId: 'native-1', runId: turn.runId, stream: 'lifecycle',
    data: { livenessState, stopReason, error: 'Context overflow: prompt too large for the model.',
      ...(failoverReason ? { errorObservation: { failoverReason } } : {}) },
  };
  internals.handleGatewayEvent({ event: 'agent', payload: {
    ...terminal, seq: 2, data: { ...terminal.data, phase: 'finishing' },
  } });
  expect(adapter.getRunTerminalReceipt(turn.runId)).toBeNull();

  internals.handleGatewayEvent({ event: 'agent', payload: {
    ...terminal, seq: 3, data: { ...terminal.data, phase: 'error', executionSettled: true },
  } });
  const receipt = adapter.getRunTerminalReceipt(turn.runId);
  expect(receipt?.status).toBe('failed');
  expect(receipt?.observedFailureCode).toBe(expected);
});

test('does not grant a trailing terminal receipt to a replacement Gateway client generation', () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as {
    gatewayClientGeneration: number;
    rememberTerminalTurn: (turn: SessionTurn) => void;
    handleGatewayEvent: (event: { event: string; payload: unknown }) => void;
  };
  internals.gatewayClientGeneration = 7;
  const turn = createSessionTurn({ gatewaySessionId: 'native-1', lifecycleGeneration: 'epoch-1',
    lastAgentSeq: 1, status: 'running' });
  internals.rememberTerminalTurn(turn);
  internals.gatewayClientGeneration = 8;
  internals.handleGatewayEvent({ event: 'agent', payload: {
    sessionKey: turn.sessionKey, sessionId: 'native-1', lifecycleGeneration: 'epoch-1',
    runId: turn.runId, seq: 2, stream: 'lifecycle',
    data: { phase: 'error', executionSettled: true, error: 'Late error' },
  } });
  expect(adapter.getRunTerminalReceipt(turn.runId)).toBeNull();
});

test.each(['finished', 'stopping', 'different-input'] as const)(
  'uses the new desktop receipt to retire only a finished previous Stop (%s)', async stop => {
    const { store } = createEmptyStore();
    const turn = createSessionTurn({ gatewaySessionId: 'native-1' });
    const adapter = new OpenClawRuntimeAdapter({ ...store, getLatestSessionRun: () => ({
      clientTurnId: stop === 'different-input' ? 'other' : turn.runId,
      state: 'running',
    }) }, {});
    const internals = adapter as unknown as {
      gatewayClient: GatewayClientLike;
      preparedNativeSessions: Map<string, { gatewaySessionId: string }>;
      stoppedSessions: Map<string, number>;
      stopSessionPromises: Map<string, Promise<void>>;
    };
    const request = vi.fn(async () => ({ session: { key: turn.sessionKey,
      sessionId: turn.gatewaySessionId, lifecycleRevision: 'revision', activeRunIds: [] } }));
    internals.gatewayClient = { request } as unknown as GatewayClientLike;
    internals.preparedNativeSessions.set(turn.sessionId, { gatewaySessionId: 'native-1' });
    internals.stoppedSessions.set(turn.sessionId, Date.now());
    if (stop === 'stopping') internals.stopSessionPromises.set(turn.sessionId, Promise.resolve());

    await adapter.armAutomaticErrorRetry(turn.sessionId, turn.runId);

    if (stop === 'finished') {
      expect(adapter.getAutomaticErrorRetry(turn.sessionId)).toMatchObject({ phase: 'eligible', maxContinuations: 20 });
      expect(request).toHaveBeenCalledOnce();
    } else {
      expect(adapter.getAutomaticErrorRetry(turn.sessionId)).toBeNull();
      expect(request).not.toHaveBeenCalled();
    }
  },
);

test.each(['first-event', 'retired-turn', 'retired-pending', 'changed-revision', 'pending-wait', 'stopped', 'restarted', 'wait-failed'] as const)(
  'verifies a native chat dispatch failure before offering retry (%s)', async scenario => {
    if (scenario === 'retired-pending') vi.useFakeTimers();
    const { store } = createEmptyStore();
    const turn = createSessionTurn({ gatewaySessionId: 'native-1', lifecycleGeneration: 'epoch-1' });
    const adapter = new OpenClawRuntimeAdapter({ ...store,
      getLatestSessionRun: () => ({ clientTurnId: turn.runId }),
    }, {});
    const emitError = vi.fn();
    adapter.on('error', emitError);
    const internals = adapter as unknown as {
      gatewayClient: GatewayClientLike;
      sessionIdBySessionKey: Map<string, string>;
      preparedNativeSessions: Map<string, { gatewaySessionId: string }>;
      rememberTerminalTurn(turn: SessionTurn): void;
      automaticErrorRetryLifecycle: AutomaticErrorRetryLifecycle;
      handleGatewayEvent(event: { event: string; payload: unknown }): void;
    };
    const error = 'SessionWorkStartChangedError: Session reader operation is no longer current. Retry the turn.';
    const native = { key: turn.sessionKey, sessionId: 'native-1', lifecycleRevision: 'revision', lastRunId: turn.runId };
    const request = vi.fn(async (method: string) => {
      if (method !== 'agent.wait') return { session: { ...native } };
      if (scenario === 'wait-failed') throw new Error('private request details\nshould never reach recovery log');
      return { runId: turn.runId, status: 'error', endedAt: 1234, error,
        providerStarted: false, pendingError: scenario === 'pending-wait' || scenario === 'retired-pending',
        stopReason: scenario === 'restarted' ? 'restart' : undefined,
      };
    });
    internals.gatewayClient = { request } as unknown as GatewayClientLike;
    internals.sessionIdBySessionKey.set(turn.sessionKey, turn.sessionId);
    internals.preparedNativeSessions.set(turn.sessionId, { gatewaySessionId: 'native-1' });
    await adapter.armAutomaticErrorRetry(turn.sessionId, turn.runId);
    request.mockClear();
    if (scenario === 'retired-turn' || scenario === 'retired-pending') internals.rememberTerminalTurn(turn);
    if (scenario === 'changed-revision') native.lifecycleRevision = 'replacement';
    const reconcile = vi.spyOn(internals.automaticErrorRetryLifecycle, 'reconcileVerifiedWaitTerminal')
      .mockResolvedValue(undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      // Native pre-reply dispatch errors can be the first event and carry no SID.
      internals.handleGatewayEvent({ event: 'chat', payload: {
        sessionKey: turn.sessionKey, runId: turn.runId, seq: 1, state: 'error', errorMessage: error,
      } });
      if (scenario === 'stopped') adapter.cancelAutomaticErrorRetry(turn.sessionId);
      expect(request).toHaveBeenCalledWith('agent.wait', { runId: turn.runId, timeoutMs: 0 }, expect.any(Object));
      if (scenario === 'first-event' || scenario === 'retired-turn') {
        await vi.waitFor(() => expect(reconcile).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ runId: turn.runId, sessionId: 'native-1', phase: 'error', executionSettled: true }),
          expect.any(Object), 'failed', 1234,
        ));
      } else if (scenario === 'retired-pending') {
        await vi.advanceTimersByTimeAsync(AUTOMATIC_ERROR_RETRY_SETTLEMENT_GRACE_MS - 1);
        expect(emitError).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(reconcile).not.toHaveBeenCalled();
        expect(adapter.getAutomaticErrorRetry(turn.sessionId)?.phase).toBe('failed');
        expect(emitError).not.toHaveBeenCalled();
      } else {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(reconcile).not.toHaveBeenCalled();
      }
      const records = warn.mock.calls.map(([message]) => String(message))
        .filter(message => message.includes('session_reader_recovery'));
      expect(records).toHaveLength(1);
      expect(records[0]).not.toMatch(/private request details|SessionWorkStartChangedError|[\r\n]/u);
      const outcome = {
        'first-event': { stage: 'settlement', outcome: 'verified', providerStarted: false },
        'retired-turn': { stage: 'settlement', outcome: 'verified', providerStarted: false },
        'retired-pending': { stage: 'agent.wait', outcome: 'terminal_pending' },
        'changed-revision': { stage: 'sessions.describe', outcome: 'session_changed' },
        'pending-wait': { stage: 'agent.wait', outcome: 'terminal_pending' },
        stopped: { stage: 'agent.wait', outcome: 'candidate_changed' },
        restarted: { stage: 'agent.wait', outcome: 'run_restarted' },
        'wait-failed': { stage: 'agent.wait', outcome: 'request_failed' },
      }[scenario];
      expect(JSON.parse(records[0])).toMatchObject({ ...outcome, sessionId: turn.sessionId, runId: turn.runId });
    } finally {
      warn.mockRestore();
      adapter.cancelAutomaticErrorRetry(turn.sessionId);
      if (scenario === 'retired-pending') vi.useRealTimers();
    }
  },
);

test.each(['active', 'retired'])(
  'records a %s whole-run receipt from the real public wire shape without private generation',
  state => {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const internals = adapter as unknown as {
      activeTurns: Map<string, SessionTurn>;
      rememberTerminalTurn: (turn: SessionTurn) => void;
      observeRunTerminal: (event: unknown, admitted: boolean) => void;
      handleGatewayEvent: (frame: { event: string; payload: unknown }) => void;
    };
    const turn = createSessionTurn({ gatewaySessionId: 'native-1', lifecycleGeneration: null,
      lastAgentSeq: 1, status: 'running' });
    if (state === 'active') internals.activeTurns.set(turn.sessionId, turn);
    else internals.rememberTerminalTurn(turn);
    const native = {
      deliveryEvent: 'agent', sessionKey: turn.sessionKey, sessionId: 'native-1',
      runId: turn.runId, spawnedBy: null, agentSeq: 3, seq: 3, stream: 'lifecycle', timestamp: 1234,
      data: { phase: 'end', executionSettled: true, endedAt: 1234 },
    };
    Object.defineProperty(native, 'lifecycleGeneration', { value: 'internal-only', enumerable: false });
    const publicEvent = JSON.parse(JSON.stringify(native));
    expect(publicEvent).not.toHaveProperty('lifecycleGeneration');
    if (state === 'active') internals.observeRunTerminal(normalizeAgentEvent({
      deliveryEvent: 'agent', payload: publicEvent,
    }).event, true);
    else internals.handleGatewayEvent({ event: 'agent', payload: publicEvent });
    expect(adapter.getRunTerminalReceipt(turn.runId)).toMatchObject({
      lifecycleGeneration: null, status: 'completed', executionSettled: true, agentSeq: 3,
    });
  },
);

test('pins a first explicit retired generation and rejects later conflicts', () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as {
    rememberTerminalTurn: (turn: SessionTurn) => void;
    handleGatewayEvent: (frame: { event: string; payload: unknown }) => void;
  };
  const turn = createSessionTurn({ gatewaySessionId: 'native-1', lifecycleGeneration: null, lastAgentSeq: 1 });
  internals.rememberTerminalTurn(turn);
  const identity = { sessionKey: turn.sessionKey, sessionId: 'native-1', runId: turn.runId };
  internals.handleGatewayEvent({ event: 'agent', payload: {
    ...identity, lifecycleGeneration: 'known', seq: 2, stream: 'assistant', data: {},
  } });
  internals.handleGatewayEvent({ event: 'agent', payload: {
    ...identity, lifecycleGeneration: 'different', seq: 3, stream: 'lifecycle',
    data: { phase: 'end', executionSettled: true },
  } });
  expect(adapter.getRunTerminalReceipt(turn.runId)).toBeNull();
  internals.handleGatewayEvent({ event: 'agent', payload: {
    ...identity, seq: 4, stream: 'lifecycle', data: { phase: 'end', executionSettled: true },
  } });
  expect(adapter.getRunTerminalReceipt(turn.runId)).toMatchObject({ executionSettled: true });
});

test.each([
  { data: { status: 'timeout', stopReason: 'timeout' }, expected: 'failed' },
  { data: { status: 'error' }, expected: 'failed' },
  { data: { status: 'timeout', aborted: true }, expected: 'failed' },
  { data: { stopReason: 'timeout', aborted: true }, expected: 'failed' },
  { data: { stopReason: 'aborted', aborted: true }, expected: 'interrupted' },
  { data: { yielded: true }, expected: undefined },
])('preserves explicit end outcome and yield metadata: %j', ({ data, expected }) => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as {
    rememberTerminalTurn: (turn: SessionTurn) => void;
    handleGatewayEvent: (frame: { event: string; payload: unknown }) => void;
  };
  const turn = createSessionTurn({ gatewaySessionId: 'native-1', lifecycleGeneration: null, lastAgentSeq: 1 });
  internals.rememberTerminalTurn(turn);
  internals.handleGatewayEvent({ event: 'agent', payload: {
    sessionKey: turn.sessionKey, sessionId: 'native-1', runId: turn.runId,
    seq: 2, stream: 'lifecycle', data: { phase: 'end', executionSettled: true, endedAt: 1234, ...data },
  } });
  expect(adapter.getRunTerminalReceipt(turn.runId)?.status).toBe(expected);
});

test.each(['tool', 'assistant', 'lifecycle'])(
  'rejects a retired terminal older than an observed %s frame without settling on that frame',
  stream => {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const internals = adapter as unknown as {
      rememberTerminalTurn: (turn: SessionTurn) => void;
      handleGatewayEvent: (event: { event: string; payload: unknown }) => void;
    };
    const turn = createSessionTurn({
      gatewaySessionId: 'native-1', lifecycleGeneration: 'epoch-1', lastAgentSeq: 1,
    });
    internals.rememberTerminalTurn(turn);
    const identity = {
      sessionKey: turn.sessionKey, sessionId: 'native-1', lifecycleGeneration: 'epoch-1',
      runId: turn.runId,
    };
    internals.handleGatewayEvent({ event: 'agent', payload: {
      ...identity, seq: 4, stream, data: { phase: 'end', executionSettled: false },
    } });
    expect(adapter.getRunTerminalReceipt(turn.runId)).toBeNull();
    const terminal = {
      ...identity, seq: 3, stream: 'lifecycle', data: { phase: 'end', executionSettled: true },
    };
    internals.handleGatewayEvent({ event: 'agent', payload: terminal });
    expect(adapter.getRunTerminalReceipt(turn.runId)).toBeNull();
    internals.handleGatewayEvent({ event: 'agent', payload: { ...terminal, seq: 5 } });
    expect(adapter.getRunTerminalReceipt(turn.runId)).toMatchObject({
      status: 'completed', agentSeq: 5, executionSettled: true,
    });
  },
);

test.each([
  { sessionId: 'replacement' }, { lifecycleGeneration: 'replacement' }, { runId: 'other' },
  { sessionKey: 'other-key' }, { spawnedBy: 'child-run' },
])('does not advance a retired run sequence for a foreign frame %j', changed => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as {
    rememberTerminalTurn: (turn: SessionTurn) => void;
    handleGatewayEvent: (event: { event: string; payload: unknown }) => void;
  };
  const turn = createSessionTurn({
    gatewaySessionId: 'native-1', lifecycleGeneration: 'epoch-1', lastAgentSeq: 1,
  });
  internals.rememberTerminalTurn(turn);
  const identity = {
    sessionKey: turn.sessionKey, sessionId: 'native-1', lifecycleGeneration: 'epoch-1',
    runId: turn.runId,
  };
  internals.handleGatewayEvent({ event: 'agent', payload: {
    ...identity, ...changed, seq: 100, stream: 'tool', data: {},
  } });
  internals.handleGatewayEvent({ event: 'agent', payload: {
    ...identity, seq: 2, stream: 'lifecycle', data: { phase: 'end', executionSettled: true },
  } });
  expect(adapter.getRunTerminalReceipt(turn.runId)).toMatchObject({
    status: 'completed', agentSeq: 2, executionSettled: true,
  });
});

test('settles only the direct follow-up when a visible child still reports its spawn lineage', () => {
  const { store, session } = createEmptyStore();
  const sessionKey = 'agent:main:dashboard:child';
  const sessionId = 'native-child';
  const runId = 'direct-followup';
  Object.assign(session, { nativeSessionKey: sessionKey, nativeParentSessionId: 'parent' });
  Object.assign(store, {
    getSessionByNativeKey: (key: string) => key === sessionKey ? session : null,
    getLatestSessionRun: () => ({ rootRunId: runId }),
  });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as {
    preparedNativeSessions: Map<string, { gatewaySessionId: string }>;
    handleGatewayEvent: (event: { event: string; payload: unknown }) => void;
  };
  internals.preparedNativeSessions.set(session.id, { gatewaySessionId: sessionId });
  const identity = {
    sessionKey, sessionId, spawnedBy: 'agent:main:justdo:parent', lifecycleGeneration: 'epoch',
  };
  const emitLifecycle = (eventRunId: string, seq: number, data: Record<string, unknown>) =>
    internals.handleGatewayEvent({
      event: 'agent', payload: { ...identity, runId: eventRunId, seq, stream: 'lifecycle', data },
    });

  emitLifecycle('delegated-run', 1, { phase: 'start' });
  emitLifecycle('delegated-run', 2, { phase: 'end', executionSettled: true });
  emitLifecycle(runId, 1, { phase: 'start' });
  emitLifecycle(runId, 2, { phase: 'error', executionSettled: true, error: 'model request failed' });

  expect(adapter.getRunTerminalReceipt('delegated-run')).toBeNull();
  expect(adapter.getRunTerminalReceipt(runId)).toMatchObject({
    sessionKey, sessionId, status: 'failed', executionSettled: true,
  });
});

test.each(['empty', 'stopping', 'unknown'] as const)(
  'marks a locally rejected %s submission as unsent without releasing earlier execution guards',
  async reason => {
    const { store, session } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const internals = adapter as unknown as {
      stopSessionPromises: Map<string, Promise<void>>;
      unknownSessionRuns: Map<string, { runId: string; cancelled: boolean }>;
      gatewayClient: GatewayClientLike;
      runTurn: (sessionId: string, prompt: string, options: object) => Promise<void>;
    };
    const stopping = Promise.resolve();
    const unknown = { runId: 'earlier-unknown-run', cancelled: false };
    if (reason === 'stopping') internals.stopSessionPromises.set(session.id, stopping);
    if (reason === 'unknown') internals.unknownSessionRuns.set(session.id, unknown);
    const request = vi.fn();
    internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
    await expect(
      internals.runTurn(session.id, reason === 'empty' ? '' : 'new input', {}),
    ).rejects.toMatchObject({ requestSent: false });
    expect(request).not.toHaveBeenCalled();
    if (reason === 'stopping') expect(internals.stopSessionPromises.get(session.id)).toBe(stopping);
    if (reason === 'unknown') expect(internals.unknownSessionRuns.get(session.id)).toBe(unknown);
  },
);

test('stops an acknowledged turn with the Gateway root run before lifecycle events arrive', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn((method: string) => {
    if (method === 'chat.send') return Promise.resolve({ runId: 'gateway-run-1' });
    if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
    if (method === 'tasks.list') return Promise.resolve({ tasks: [] });
    if (method === 'sessions.abort') {
      return Promise.resolve({ ok: true, status: 'aborted' });
    }
    if (method === 'exec.approval.list' || method === 'plugin.approval.list') {
      return Promise.resolve([]);
    }
    return Promise.resolve({});
  });
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
    runTurn: (sessionId: string, prompt: string, options: Record<string, never>) => Promise<void>;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  internals.prepareSession = vi.fn().mockResolvedValue({
    sessionKey: 'agent:main:justdo:session-1',
    gatewaySessionId: 'gateway-session-1',
  });

  const running = internals.runTurn(session.id, 'hello', {});
  await vi.waitFor(() => {
    expect(internals.activeTurns.get(session.id)?.runId).toBe('gateway-run-1');
  });

  await adapter.stopSession(session.id);
  await running;

  expect(request).toHaveBeenCalledWith('sessions.abort', {
    key: 'agent:main:justdo:session-1',
    clearQueued: true,
  });
});

test('does not send native input when the Main-owned launch boundary rejects it', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.on('error', vi.fn());
  const request = vi.fn().mockResolvedValue({});
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.prepareSession = vi
    .fn()
    .mockResolvedValue({ sessionKey: 'agent:main:justdo:session-1', gatewaySessionId: 'native-1' });
  const beforeNativeSend = vi.fn().mockRejectedValue(new Error('launch cancelled'));
  const onNativeSendAbandoned = vi.fn().mockResolvedValue(undefined);
  await expect(
    adapter.startSession(session.id, 'start team', { beforeNativeSend, onNativeSendAbandoned }),
  ).rejects.toThrow('launch cancelled');
  expect(beforeNativeSend).toHaveBeenCalledOnce();
  expect(onNativeSendAbandoned).toHaveBeenCalledOnce();
  expect(request.mock.calls.some(([method]) => method === 'chat.send')).toBe(false);
});

test('waits for Gateway confirmation before clearing a stopped session', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as StopTestAdapter;
  const turn = createSessionTurn();
  internals.activeTurns.set(turn.sessionId, turn);

  let confirmAbort: ((value: Record<string, unknown>) => void) | undefined;
  const abortResponse = new Promise<Record<string, unknown>>(resolve => {
    confirmAbort = resolve;
  });
  const request = vi.fn((method: string) => {
    if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
    if (method === 'tasks.list') return Promise.resolve({ tasks: [] });
    if (method === 'sessions.abort') return abortResponse;
    return Promise.resolve({});
  });
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };

  const stopping = adapter.stopSession(turn.sessionId);
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith('sessions.abort', {
      key: turn.sessionKey,
      clearQueued: true,
    }),
  );
  expect(internals.activeTurns.get(turn.sessionId)).toBe(turn);

  confirmAbort?.({ ok: true, status: 'aborted', abortedRunId: turn.runId });
  await stopping;

  expect(internals.activeTurns.has(turn.sessionId)).toBe(false);
});

test('rejects new Main submissions while stopping and preserves a replacement turn on late acknowledgement', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as StopTestAdapter & {
    runTurn: (sessionId: string, prompt: string, options: object) => Promise<void>;
  };
  const turn = createSessionTurn();
  internals.activeTurns.set(turn.sessionId, turn);
  let confirmAbort!: (value: unknown) => void;
  const abort = new Promise(resolve => {
    confirmAbort = resolve;
  });
  const request = vi.fn(async (method: string) => {
    if (method === 'tasks.list') return { tasks: [] };
    if (method === 'sessions.abort') return abort;
    return [];
  });
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  const stopping = adapter.stopSession(turn.sessionId);
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith('sessions.abort', {
      key: turn.sessionKey,
      clearQueued: true,
    }),
  );

  await expect(internals.runTurn(turn.sessionId, 'new message', {})).rejects.toThrow(
    'still stopping',
  );
  const replacement = createSessionTurn({ runId: 'replacement-run' });
  internals.activeTurns.set(turn.sessionId, replacement);
  confirmAbort({ ok: true, status: 'aborted' });
  await stopping;

  expect(internals.activeTurns.get(turn.sessionId)).toBe(replacement);
});

test('internal conflict cancellation targets only the exact root run', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as StopTestAdapter & {
    abortSessionAndSubagents: (sessionId: string, turn: SessionTurn) => Promise<void>;
  };
  const turn = createSessionTurn();
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.abort') return { ok: true, status: 'aborted' };
    return [];
  });
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };

  await internals.abortSessionAndSubagents(turn.sessionId, turn);

  expect(request).toHaveBeenCalledWith('sessions.abort', {
    key: turn.sessionKey,
    runId: turn.runId,
  });
  expect(request.mock.calls.filter(([method]) => method === 'sessions.abort')).toHaveLength(1);
  expect(request.mock.calls.some(([method]) => method === 'tasks.list')).toBe(false);
});

test('coalesces concurrent stops for the same session', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as StopTestAdapter;
  const turn = createSessionTurn();
  internals.activeTurns.set(turn.sessionId, turn);
  let confirmAbort: ((value: Record<string, unknown>) => void) | undefined;
  const abortResponse = new Promise<Record<string, unknown>>(resolve => {
    confirmAbort = resolve;
  });
  const request = vi.fn((method: string) => {
    if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
    if (method === 'tasks.list') return Promise.resolve({ tasks: [] });
    if (method === 'sessions.abort') return abortResponse;
    if (method === 'exec.approval.list' || method === 'plugin.approval.list') {
      return Promise.resolve([]);
    }
    return Promise.resolve({});
  });
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };

  const first = adapter.stopSession(turn.sessionId);
  const second = adapter.stopSession(turn.sessionId);
  await vi.waitFor(() => {
    expect(request.mock.calls.filter(([method]) => method === 'sessions.abort')).toHaveLength(1);
  });
  confirmAbort?.({ ok: true, status: 'aborted', abortedRunId: turn.runId });

  await Promise.all([first, second]);
  expect(internals.activeTurns.has(turn.sessionId)).toBe(false);
});

test('preserves local running state when Gateway does not confirm the stop', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as StopTestAdapter;
  const turn = createSessionTurn();
  internals.activeTurns.set(turn.sessionId, turn);
  internals.gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request: vi.fn((method: string) => {
      if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
      return Promise.reject(new Error('abort unavailable'));
    }),
  };
  const stopped = vi.fn();
  const rollbackStop = vi.spyOn(internals.goalContinuationCoordinator, 'rollbackStop');
  adapter.on('sessionStopped', stopped);

  await expect(adapter.stopSession(turn.sessionId)).rejects.toThrow('abort unavailable');

  expect(internals.activeTurns.get(turn.sessionId)).toBe(turn);
  expect(turn.stopRequested).toBe(false);
  expect(rollbackStop).toHaveBeenCalledWith(turn.sessionId);
  expect(stopped).not.toHaveBeenCalled();
});

test('does not let a cancelled preparation clean up a newer turn', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  type SessionCreateResult = {
    sessionId: string;
    entry: { sessionId: string; permissionMode: string; sessionRoot: string };
  };
  let resolveSessionCreate: ((value: SessionCreateResult) => void) | undefined;
  const sessionCreate = new Promise<SessionCreateResult>(resolve => {
    resolveSessionCreate = resolve;
  });
  let sessionCreateCount = 0;
  const request = vi.fn((method: string) => {
    if (method === 'sessions.describe') return Promise.resolve({ session: null });
    if (method === 'sessions.create') {
      sessionCreateCount += 1;
      return sessionCreateCount === 1
        ? sessionCreate
        : Promise.resolve({
            sessionId: 'new-gateway-session',
            entry: {
              sessionId: 'new-gateway-session',
              permissionMode: 'full',
              sessionRoot: process.cwd(),
            },
          });
    }
    if (method === 'chat.send') return Promise.resolve({ runId: 'new-gateway-run' });
    if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
    if (method === 'tasks.list') return Promise.resolve({ tasks: [] });
    if (method === 'sessions.abort') {
      return Promise.resolve({ ok: true, status: 'no-active-run' });
    }
    if (method === 'exec.approval.list' || method === 'plugin.approval.list') {
      return Promise.resolve([]);
    }
    return Promise.resolve({});
  });
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    runTurn: (sessionId: string, prompt: string, options: Record<string, never>) => Promise<void>;
    resolveTurn: (sessionId: string) => void;
    cleanupSessionTurn: (sessionId: string) => void;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);

  const oldTurn = internals.runTurn(session.id, '/goal Ship the release', {});
  await vi.waitFor(() => {
    expect(request.mock.calls.some(([method]) => method === 'sessions.create')).toBe(true);
  });
  await adapter.stopSession(session.id);

  const newTurn = internals.runTurn(session.id, 'continue with a normal message', {});
  await vi.waitFor(() => {
    expect(internals.activeTurns.get(session.id)?.runId).toBe('new-gateway-run');
  });
  resolveSessionCreate?.({
    sessionId: 'old-gateway-session',
    entry: {
      sessionId: 'old-gateway-session',
      permissionMode: 'full',
      sessionRoot: process.cwd(),
    },
  });
  await oldTurn;

  expect(internals.activeTurns.get(session.id)?.runId).toBe('new-gateway-run');
  internals.resolveTurn(session.id);
  await newTurn;
  internals.cleanupSessionTurn(session.id);
});

test('aborts an older active turn while a new turn is resolving its conflict', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const oldTurn = createSessionTurn();
  let resolveConflict: (() => void) | undefined;
  const conflict = new Promise<void>(resolve => {
    resolveConflict = resolve;
  });
  const resolveActiveTurnConflict = vi.fn(() => conflict);
  const request = vi.fn((method: string) => {
    if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
    if (method === 'tasks.list') return Promise.resolve({ tasks: [] });
    if (method === 'sessions.abort') {
      return Promise.resolve({ ok: true, status: 'aborted' });
    }
    if (method === 'exec.approval.list' || method === 'plugin.approval.list') {
      return Promise.resolve([]);
    }
    return Promise.resolve({});
  });
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    gatewayClient: GatewayClientLike | null;
    resolveActiveTurnConflict: (sessionId: string) => Promise<void>;
    runTurn: (sessionId: string, prompt: string, options: Record<string, never>) => Promise<void>;
  };
  internals.activeTurns.set(session.id, oldTurn);
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.resolveActiveTurnConflict = resolveActiveTurnConflict;

  const running = internals.runTurn(session.id, '/goal Ship the release', {});
  await vi.waitFor(() => expect(resolveActiveTurnConflict).toHaveBeenCalledWith(session.id));

  await adapter.stopSession(session.id);
  resolveConflict?.();
  await running;

  expect(request).toHaveBeenCalledWith('sessions.abort', {
    key: oldTurn.sessionKey,
    clearQueued: true,
  });
});

test('re-aborts a turn stopped while chat.send is being accepted', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  let resolveChatSend: ((value: { runId: string }) => void) | undefined;
  const chatSend = new Promise<{ runId: string }>(resolve => {
    resolveChatSend = resolve;
  });
  let abortCount = 0;
  const request = vi.fn((method: string) => {
    if (method === 'sessions.create') {
      return Promise.resolve({ sessionId: 'gateway-session-1' });
    }
    if (method === 'chat.send') return chatSend;
    if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
    if (method === 'tasks.list') return Promise.resolve({ tasks: [] });
    if (method === 'sessions.abort') {
      abortCount += 1;
      return abortCount > 1
        ? Promise.resolve({ ok: true, status: 'aborted' })
        : Promise.reject(new Error('pre-ack abort unavailable'));
    }
    if (method === 'exec.approval.list' || method === 'plugin.approval.list') {
      return Promise.resolve([]);
    }
    return Promise.resolve({});
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
    runTurn: (sessionId: string, prompt: string, options: Record<string, never>) => Promise<void>;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  internals.prepareSession = vi.fn().mockResolvedValue({
    sessionKey: 'agent:main:justdo:session-1',
    gatewaySessionId: 'gateway-session-1',
  });

  const running = internals.runTurn(session.id, 'Ship the release', {});
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      'chat.send',
      expect.objectContaining({
        message: 'Ship the release',
        timeoutMs: 0,
      }),
    ),
  );

  let stopSettled = false;
  const stopping = adapter.stopSession(session.id).then(() => {
    stopSettled = true;
  });
  await vi.waitFor(() => {
    expect(request.mock.calls.filter(([method]) => method === 'sessions.abort')).toHaveLength(1);
  });
  expect(stopSettled).toBe(false);

  resolveChatSend?.({ runId: 'gateway-run-1' });
  await Promise.all([running, stopping]);

  const abortCalls = request.mock.calls.filter(([method]) => method === 'sessions.abort');
  expect(abortCalls).toHaveLength(2);
  expect(abortCalls[1]?.[1]).toEqual({
    key: 'agent:main:justdo:session-1',
    clearQueued: true,
  });
});

test('keeps a turn active when its post-ack abort cannot be confirmed', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  let resolveChatSend: ((value: { runId: string }) => void) | undefined;
  const chatSend = new Promise<{ runId: string }>(resolve => {
    resolveChatSend = resolve;
  });
  let abortCount = 0;
  const request = vi.fn((method: string) => {
    if (method === 'sessions.create') {
      return Promise.resolve({ sessionId: 'gateway-session-1' });
    }
    if (method === 'chat.send') return chatSend;
    if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
    if (method === 'tasks.list') return Promise.resolve({ tasks: [] });
    if (method === 'sessions.abort') {
      abortCount += 1;
      return abortCount === 1
        ? Promise.resolve({ ok: true, status: 'no-active-run' })
        : Promise.reject(new Error('post-ack abort unavailable'));
    }
    if (method === 'exec.approval.list' || method === 'plugin.approval.list') {
      return Promise.resolve([]);
    }
    return Promise.resolve({});
  });
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
    runTurn: (sessionId: string, prompt: string, options: Record<string, never>) => Promise<void>;
    resolveTurn: (sessionId: string) => void;
    cleanupSessionTurn: (sessionId: string) => void;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  internals.prepareSession = vi.fn().mockResolvedValue({
    sessionKey: 'agent:main:justdo:session-1',
    gatewaySessionId: 'gateway-session-1',
  });

  const running = internals.runTurn(session.id, '/goal Ship the release', {});
  await vi.waitFor(() => {
    expect(request.mock.calls.some(([method]) => method === 'chat.send')).toBe(true);
  });

  const stopping = adapter.stopSession(session.id);
  const stopAssertion = expect(stopping).rejects.toThrow('post-ack abort unavailable');
  await vi.waitFor(() => expect(abortCount).toBe(1));
  resolveChatSend?.({ runId: 'gateway-run-1' });
  await stopAssertion;

  expect(internals.activeTurns.get(session.id)?.stopRequested).toBe(false);
  internals.resolveTurn(session.id);
  await running;
  internals.cleanupSessionTurn(session.id);
});

test('does not report success when chat.send rejects and a key abort cannot be confirmed', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  let rejectChatSend: ((error: Error) => void) | undefined;
  const chatSend = new Promise<never>((_resolve, reject) => {
    rejectChatSend = reject;
  });
  let abortCount = 0;
  const request = vi.fn((method: string) => {
    if (method === 'sessions.create') {
      return Promise.resolve({ sessionId: 'gateway-session-1' });
    }
    if (method === 'chat.send') return chatSend;
    if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
    if (method === 'tasks.list') return Promise.resolve({ tasks: [] });
    if (method === 'sessions.abort') {
      abortCount += 1;
      return abortCount === 1
        ? Promise.resolve({ ok: true, status: 'no-active-run' })
        : Promise.reject(new Error('key abort unavailable'));
    }
    if (method === 'exec.approval.list' || method === 'plugin.approval.list') {
      return Promise.resolve([]);
    }
    return Promise.resolve({});
  });
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
    runTurn: (sessionId: string, prompt: string, options: Record<string, never>) => Promise<void>;
    resolveTurn: (sessionId: string) => void;
    cleanupSessionTurn: (sessionId: string) => void;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  internals.prepareSession = vi.fn().mockResolvedValue({
    sessionKey: 'agent:main:justdo:session-1',
    gatewaySessionId: 'gateway-session-1',
  });

  const running = internals.runTurn(session.id, '/goal Ship the release', {});
  await vi.waitFor(() => {
    expect(request.mock.calls.some(([method]) => method === 'chat.send')).toBe(true);
  });

  const stopping = adapter.stopSession(session.id);
  const stopAssertion = expect(stopping).rejects.toThrow('key abort unavailable');
  await vi.waitFor(() => expect(abortCount).toBe(1));
  rejectChatSend?.(new Error('chat.send response lost'));
  await stopAssertion;

  expect(internals.activeTurns.get(session.id)?.stopRequested).toBe(false);
  internals.resolveTurn(session.id);
  await running;
  internals.cleanupSessionTurn(session.id);
});

test('getSessionRuntimeStatus treats manual context compaction as locally running', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const sessionKey = 'agent:main:justdo:session-1';
  const request = vi.fn().mockResolvedValue({
    sessions: [
      {
        key: sessionKey,
        hasActiveRun: false,
        status: 'completed',
        runState: 'idle',
      },
    ],
  });
  adapter.rememberSessionKey('session-1', sessionKey);
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  adapter.handleGatewayEvent({
    event: 'session.operation',
    payload: { operation: 'compact', phase: 'start', sessionKey },
  });

  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toEqual({
    known: true,
    mainRunning: true,
    subagentRunning: false,
    running: true,
  });
  expect(request).not.toHaveBeenCalled();

  adapter.handleGatewayEvent({
    event: 'session.operation',
    payload: { operation: 'compact', phase: 'end', sessionKey },
  });

  await expect(
    adapter.getSessionRuntimeStatus('session-1', { forceRefresh: true }),
  ).resolves.toEqual({
    known: true,
    mainRunning: false,
    subagentRunning: false,
    running: false,
  });
  expect(request).toHaveBeenCalledOnce();
});

test.each(['error', 'failed'])('clears manual context compaction on %s', async phase => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const sessionKey = 'agent:main:justdo:session-1';
  const request = vi.fn().mockResolvedValue({ sessions: [] });
  adapter.rememberSessionKey('session-1', sessionKey);
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  adapter.handleGatewayEvent({
    event: 'session.operation',
    payload: { operation: 'compact', phase: 'start', sessionKey },
  });
  adapter.handleGatewayEvent({
    event: 'session.operation',
    payload: { operation: 'compact', phase, sessionKey },
  });

  await expect(
    adapter.getSessionRuntimeStatus('session-1', { forceRefresh: true }),
  ).resolves.toMatchObject({ mainRunning: false, running: false });
});

test('keeps healthy long manual compaction running until its native terminal event', async () => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const sessionKey = 'agent:main:justdo:session-1';
    const request = vi.fn().mockResolvedValue({ sessions: [] });
    adapter.rememberSessionKey('session-1', sessionKey);
    (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
      request,
    } as unknown as GatewayClientLike;

    adapter.handleGatewayEvent({
      event: 'session.operation',
      payload: { operation: 'compact', phase: 'start', sessionKey },
    });
    await vi.advanceTimersByTimeAsync(LONG_COMPACTION_DURATION_MS);

    await expect(
      adapter.getSessionRuntimeStatus('session-1', { forceRefresh: true }),
    ).resolves.toMatchObject({ mainRunning: true, running: true });
    expect(request).not.toHaveBeenCalled();
    adapter.handleGatewayEvent({
      event: 'session.operation',
      payload: { operation: 'compact', phase: 'end', sessionKey, completed: true },
    });

    await expect(
      adapter.getSessionRuntimeStatus('session-1', { forceRefresh: true }),
    ).resolves.toMatchObject({ mainRunning: false, running: false });
    expect(request).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  ['session.operation', { operation: 'reset', phase: 'end' }],
  ['session.operation', { operation: 'delete', phase: 'end' }],
  ['sessions.changed', { reason: 'reset' }],
  ['sessions.changed', { reason: 'delete' }],
  ['sessions.changed', { reason: 'new' }],
] as const)('clears manual compaction after %s %j', async (event, payload) => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const sessionKey = 'agent:main:justdo:session-1';
  adapter.rememberSessionKey('session-1', sessionKey);
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request: vi.fn().mockResolvedValue({ sessions: [] }),
  } as unknown as GatewayClientLike;
  adapter.handleGatewayEvent({
    event: 'session.operation',
    payload: { operation: 'compact', phase: 'start', sessionKey },
  });
  adapter.handleGatewayEvent({ event, payload: { ...payload, sessionKey } });
  await expect(
    adapter.getSessionRuntimeStatus('session-1', { forceRefresh: true }),
  ).resolves.toMatchObject({ mainRunning: false, running: false });
});

test('clears manual context compaction when Gateway state is cleaned up', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const sessionKey = 'agent:main:justdo:session-1';
  const request = vi.fn().mockResolvedValue({ sessions: [] });
  adapter.rememberSessionKey('session-1', sessionKey);
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  adapter.handleGatewayEvent({
    event: 'session.operation',
    payload: { operation: 'compact', phase: 'start', sessionKey },
  });
  (adapter as unknown as { cleanupGatewayClientState: () => void }).cleanupGatewayClientState();

  await expect(
    adapter.getSessionRuntimeStatus('session-1', { forceRefresh: true }),
  ).resolves.toMatchObject({ mainRunning: false, running: false });
});

test.each(['end', 'error'])('unsettled lifecycle %s cannot finish an active execution', phase => {
  vi.useFakeTimers();
  try {
    const { session, store } = createEmptyStore();
    session.status = 'running';
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const complete = vi.fn();
    adapter.on('complete', complete);
    const sessionKey = 'agent:main:justdo:session-1';
    adapter.rememberSessionKey('session-1', sessionKey);
    adapter.ensureActiveTurn('session-1', sessionKey, 'run-1');
    for (const [index, executionSettled] of [undefined, false].entries()) {
      adapter.handleGatewayEvent({
        event: 'agent',
        payload: {
          seq: index + 1,
          runId: 'run-1',
          sessionKey,
          stream: 'lifecycle',
          data: { phase, executionSettled },
        },
      });
      vi.advanceTimersByTime(2000);
      expect(adapter.isSessionActive('session-1')).toBe(true);
      expect(complete).not.toHaveBeenCalled();
    }
    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 3,
        runId: 'run-1',
        sessionKey,
        stream: 'lifecycle',
        data: { phase: 'end', executionSettled: true },
      },
    });
    vi.advanceTimersByTime(1500);
    expect(adapter.isSessionActive('session-1')).toBe(false);
    expect(complete).toHaveBeenCalledExactlyOnceWith('session-1', 'idle');
  } finally {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
});

test('lifecycle end clears the active turn when chat final is missing', () => {
  vi.useFakeTimers();
  try {
    const { session, store } = createEmptyStore();
    session.status = 'running';
    store.updateSession = (_sessionId: string, updates: Record<string, unknown>) => {
      Object.assign(session, updates);
    };
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const complete = vi.fn();
    adapter.on('complete', complete);
    adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
    adapter.ensureActiveTurn('session-1', 'agent:main:justdo:session-1', 'run-1');

    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 3,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'lifecycle',
        data: { phase: 'end', executionSettled: true },
      },
    });

    vi.advanceTimersByTime(1499);
    expect(adapter.isSessionActive('session-1')).toBe(true);

    vi.advanceTimersByTime(1);
    expect(adapter.isSessionActive('session-1')).toBe(false);
    expect(session.status).toBe('idle');
    expect(complete).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledWith('session-1', 'idle');
  } finally {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
});

test('chat final cancels the lifecycle end fallback', () => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const complete = vi.fn();
    adapter.on('complete', complete);
    adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
    adapter.ensureActiveTurn('session-1', 'agent:main:justdo:session-1', 'run-1');

    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 4,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'lifecycle',
        data: { phase: 'end', executionSettled: true },
      },
    });
    adapter.handleGatewayEvent({
      event: 'chat',
      payload: {
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        state: 'final',
        message: { role: 'assistant', content: 'done' },
      },
    });

    vi.advanceTimersByTime(1500);
    expect(complete).toHaveBeenCalledOnce();
  } finally {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
});

test('does not reopen a terminal run when Gateway replays late events', () => {
  const { session, store } = createEmptyStore();
  session.status = 'running';
  store.updateSession = (_sessionId: string, updates: Record<string, unknown>) => {
    Object.assign(session, updates);
  };
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const activity = vi.fn();
  const complete = vi.fn();
  const handleLifecycle = vi.spyOn(
    (
      adapter as unknown as {
        goalContinuationCoordinator: { handleLifecycle: (event: unknown) => Promise<void> };
      }
    ).goalContinuationCoordinator,
    'handleLifecycle',
  );
  adapter.on('activity', activity);
  adapter.on('complete', complete);
  const sessionKey = 'agent:main:justdo:session-1';
  adapter.rememberSessionKey('session-1', sessionKey);
  adapter.ensureActiveTurn('session-1', sessionKey, 'run-1');

  adapter.handleGatewayEvent({
    event: 'chat',
    payload: {
      runId: 'run-1',
      sessionKey,
      state: 'final',
      message: { role: 'assistant', content: 'done' },
    },
  });
  adapter.handleGatewayEvent({
    event: 'chat',
    payload: {
      runId: 'run-1',
      sessionKey,
      state: 'delta',
      message: { role: 'assistant', content: 'late' },
    },
  });
  adapter.handleGatewayEvent({
    event: 'agent',
    payload: {
      seq: 5,
      runId: 'run-1',
      sessionKey,
      stream: 'lifecycle',
      data: { phase: 'start' },
    },
  });
  adapter.handleGatewayEvent({
    event: 'agent',
    payload: {
      seq: 6,
      runId: 'run-1',
      sessionKey,
      stream: 'lifecycle',
      data: { phase: 'end' },
    },
  });

  expect(adapter.isSessionActive('session-1')).toBe(false);
  expect(activity).toHaveBeenCalledOnce();
  expect(complete).toHaveBeenCalledOnce();
  expect(handleLifecycle).toHaveBeenCalledWith(
    expect.objectContaining({ phase: 'end', executionSettled: false }),
  );
  adapter.handleGatewayEvent({
    event: 'agent',
    payload: {
      seq: 7,
      runId: 'run-1',
      sessionKey,
      stream: 'lifecycle',
      data: { phase: 'end', executionSettled: true },
    },
  });
  expect(handleLifecycle).toHaveBeenLastCalledWith(
    expect.objectContaining({ phase: 'end', executionSettled: true }),
  );
  expect(session.status).toBe('idle');
});

test('does not reopen a terminal turn through its superseded provisional run id', () => {
  const { session, store } = createEmptyStore();
  session.status = 'running';
  store.updateSession = (_sessionId: string, updates: Record<string, unknown>) => {
    Object.assign(session, updates);
  };
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const activity = vi.fn();
  adapter.on('activity', activity);
  const sessionKey = 'agent:main:justdo:session-1';
  adapter.rememberSessionKey('session-1', sessionKey);
  adapter.ensureActiveTurn('session-1', sessionKey, 'client-turn');
  const turn = (adapter as unknown as { activeTurns: Map<string, SessionTurn> }).activeTurns.get(
    'session-1',
  );
  expect(turn).toBeDefined();
  turn!.runId = 'gateway-run';
  turn!.knownRunIds.add('gateway-run');

  adapter.handleGatewayEvent({
    event: 'chat',
    payload: { runId: 'gateway-run', sessionKey, state: 'final' },
  });
  adapter.handleGatewayEvent({
    event: 'agent',
    payload: {
      seq: 8,
      runId: 'client-turn',
      sessionKey,
      stream: 'lifecycle',
      data: { phase: 'start' },
    },
  });

  expect(adapter.isSessionActive('session-1')).toBe(false);
  expect(activity).toHaveBeenCalledOnce();
  expect(session.status).toBe('idle');
});

test('late run compaction cannot cancel whole-run terminal cleanup', () => {
  vi.useFakeTimers();
  try {
    const { session, store } = createEmptyStore();
    session.status = 'running';
    store.updateSession = (_sessionId: string, updates: Record<string, unknown>) => {
      Object.assign(session, updates);
    };
    const adapter = new OpenClawRuntimeAdapter(store, {});
    adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
    adapter.ensureActiveTurn('session-1', 'agent:main:justdo:session-1', 'run-1');

    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 9,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'lifecycle',
        data: { phase: 'end', executionSettled: true },
      },
    });
    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 10,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'compaction',
        data: { phase: 'start' },
      },
    });
    vi.advanceTimersByTime(1499);
    expect(adapter.isSessionActive('session-1')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(adapter.isSessionActive('session-1')).toBe(false);
    expect(session.status).toBe('idle');
  } finally {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
});

test('independent manual compaction after a settled turn still waits for its own completion', () => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const key = 'agent:main:justdo:session-1';
    const complete = vi.fn();
    adapter.on('complete', complete);
    adapter.rememberSessionKey('session-1', key);
    adapter.ensureActiveTurn('session-1', key, 'run-1');
    adapter.handleGatewayEvent({ event: 'agent', payload: {
      seq: 1, runId: 'run-1', sessionKey: key, stream: 'lifecycle',
      data: { phase: 'end', executionSettled: true },
    } });
    adapter.handleGatewayEvent({ event: 'session.operation', payload: {
      operation: 'compact', phase: 'start', sessionKey: key,
    } });

    vi.advanceTimersByTime(LONG_COMPACTION_DURATION_MS);
    expect(adapter.isSessionActive('session-1')).toBe(true);
    expect(complete).not.toHaveBeenCalled();
    adapter.handleGatewayEvent({ event: 'session.operation', payload: {
      operation: 'compact', phase: 'end', sessionKey: key,
    } });
    vi.advanceTimersByTime(1500);
    expect(adapter.isSessionActive('session-1')).toBe(false);
    expect(complete).toHaveBeenCalledExactlyOnceWith('session-1', 'idle');
  } finally {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
});

test('whole-run error releases compaction even when its failure event is missing', () => {
  vi.useFakeTimers();
  try {
    const { session, store } = createEmptyStore();
    session.status = 'running';
    store.updateSession = (_sessionId: string, updates: Record<string, unknown>) => {
      Object.assign(session, updates);
    };
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const complete = vi.fn();
    adapter.on('complete', complete);
    adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
    adapter.ensureActiveTurn('session-1', 'agent:main:justdo:session-1', 'run-1');

    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 12,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'compaction',
        data: { phase: 'start' },
      },
    });
    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 13,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'lifecycle',
        data: { phase: 'error', executionSettled: true, error: 'Compaction timed out' },
      },
    });
    vi.advanceTimersByTime(1500);

    expect(adapter.isSessionActive('session-1')).toBe(false);
    expect(session.status).toBe('error');
    expect(complete).toHaveBeenCalledWith('session-1', 'error');
  } finally {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
});

test('long run compaction remains active until whole-run settlement', () => {
  vi.useFakeTimers();
  try {
    const { session, store } = createEmptyStore();
    session.status = 'running';
    store.updateSession = (_sessionId: string, updates: Record<string, unknown>) => {
      Object.assign(session, updates);
    };
    const adapter = new OpenClawRuntimeAdapter(store, {});
    adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
    adapter.ensureActiveTurn('session-1', 'agent:main:justdo:session-1', 'run-1');

    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 15,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'lifecycle',
        data: { phase: 'end', executionSettled: false },
      },
    });
    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 16,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'compaction',
        data: { phase: 'start' },
      },
    });

    vi.advanceTimersByTime(LONG_COMPACTION_DURATION_MS);
    expect(adapter.isSessionActive('session-1')).toBe(true);
    expect(session.status).toBe('running');
    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 17,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'compaction',
        data: { phase: 'end', completed: true, outcome: 'completed' },
      },
    });
    vi.advanceTimersByTime(1500);
    expect(adapter.isSessionActive('session-1')).toBe(true);
    adapter.handleGatewayEvent({
      event: 'agent',
      payload: {
        seq: 18,
        runId: 'run-1',
        sessionKey: 'agent:main:justdo:session-1',
        stream: 'lifecycle',
        data: { phase: 'end', executionSettled: true },
      },
    });
    vi.advanceTimersByTime(1500);
    expect(adapter.isSessionActive('session-1')).toBe(false);
    expect(session.status).toBe('idle');
  } finally {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
});

test.each(['failed', 'timeout', 'timed_out', 'killed', 'aborted', 'cancelled'])(
  'maps abnormal terminal session status %s to error',
  status => {
    const { session, store } = createEmptyStore();
    session.status = 'running';
    store.updateSession = (_sessionId: string, updates: Record<string, unknown>) => {
      Object.assign(session, updates);
    };
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const complete = vi.fn();
    adapter.on('complete', complete);
    adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
    adapter.ensureActiveTurn('session-1', 'agent:main:justdo:session-1', 'run-1');

    adapter.handleGatewayEvent({
      event: 'sessions.changed',
      payload: {
        sessionKey: 'agent:main:justdo:session-1',
        status,
        hasActiveRun: false,
      },
    });

    expect(session.status).toBe('error');
    expect(complete).toHaveBeenCalledWith('session-1', 'error');
  },
);

test.each([{ status: 'timeout' }])(
  'does not invent a terminal outcome when recovery returns %j',
  async result => {
    const { store } = createEmptyStore();
    store.updateSession = vi.fn();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    adapter.activeTurns.set('session-1', createSessionTurn());
    adapter.disconnectedSessionIds.add('session-1');
    adapter.gatewayClient = {
      request: vi.fn(async method => (method === 'agent.wait' ? result : { sessions: [] })),
    };
    await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toMatchObject({
      known: false,
    });
    expect(store.updateSession).not.toHaveBeenCalled();
    expect(adapter.activeTurns.has('session-1')).toBe(true);
  },
);

test.each([
  { binding: undefined, key: 'agent:main:justdo:session-1' },
  { binding: 'agent:main:dashboard:child', key: 'agent:main:dashboard:child' },
])('retains cancelled unknown admission and later aborts only its run in $key', async ({ binding, key }) => {
  const { store, session } = createEmptyStore();
  if (binding) Object.assign(session, { nativeSessionKey: binding, nativeParentSessionId: 'parent' });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as StopTestAdapter & {
    unknownSessionRuns: Map<string, { runId: string; cancelled: boolean }>;
    reconcileDisconnectedTurn: (sessionId: string) => Promise<void>;
  };
  let terminal = false;
  const request = vi.fn(async (method: string) => {
    if (method === 'tasks.list') return { tasks: [] };
    if (method === 'sessions.abort') return { ok: true, status: 'no-active-run' };
    if (method === 'agent.wait')
      return terminal
        ? { runId: 'unknown-run', status: 'timeout', endedAt: Date.now(), stopReason: 'rpc' }
        : { status: 'timeout' };
    return {};
  });
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  adapter.registerUnknownSessionRun(session.id, 'unknown-run');
  await expect(adapter.stopSession(session.id)).rejects.toThrow('unconfirmed');
  expect(internals.unknownSessionRuns.get(session.id)).toEqual({
    runId: 'unknown-run',
    cancelled: true,
  });
  expect(internals.activeTurns.get(session.id)?.runId).toBe('unknown-run');
  request.mockClear();
  terminal = true;
  await internals.reconcileDisconnectedTurn(session.id);
  expect(request).toHaveBeenCalledWith('sessions.abort', {
    key,
    runId: 'unknown-run',
  });
  expect(request.mock.calls.filter(([method]) => method === 'sessions.abort')).toHaveLength(1);
  expect(internals.unknownSessionRuns.has(session.id)).toBe(false);
  expect(internals.activeTurns.has(session.id)).toBe(false);
});

test.each([false, true])(
  'yielded unknown admission returns to normal runtime aggregation (cancelled=%s)',
  async cancelled => {
    const { store, session } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const internals = adapter as unknown as StopTestAdapter & {
      unknownSessionRuns: Map<string, { runId: string; cancelled: boolean }>;
      reconcileDisconnectedTurn: (sessionId: string) => Promise<void>;
    };
    const request = vi.fn(async (method: string) => {
      if (method === 'tasks.list') return { tasks: [] };
      if (method === 'sessions.abort') return { ok: true, status: 'aborted' };
      if (method === 'agent.wait') return { runId: 'yielded-run', status: 'ok', yielded: true };
      return {};
    });
    internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
    adapter.registerUnknownSessionRun(session.id, 'yielded-run', { cancelled });
    const complete = vi.fn();
    adapter.on('complete', complete);
    await internals.reconcileDisconnectedTurn(session.id);
    expect(internals.unknownSessionRuns.has(session.id)).toBe(false);
    expect(internals.activeTurns.has(session.id)).toBe(false);
    expect(complete).not.toHaveBeenCalled();
    if (cancelled) {
      expect(request).toHaveBeenCalledWith('sessions.abort', {
        key: 'agent:main:justdo:session-1',
        clearQueued: true,
      });
    } else {
      expect(request.mock.calls.some(([method]) => method === 'sessions.abort')).toBe(false);
    }
  },
);

test('late lost-ack reporting does not reopen an already terminated local run', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as StopTestAdapter & {
    unknownSessionRuns: Map<string, { runId: string; cancelled: boolean }>;
  };
  internals.gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request: vi.fn(async (method: string) => {
      if (method === 'tasks.list') return { tasks: [] };
      if (method === 'sessions.abort') return { ok: true, status: 'no-active-run' };
      return {};
    }),
  };
  internals.activeTurns.set(session.id, createSessionTurn({ runId: 'late-run' }));
  await adapter.stopSession(session.id);
  adapter.registerUnknownSessionRun(session.id, 'late-run');
  expect(internals.unknownSessionRuns.has(session.id)).toBe(false);
  expect(internals.activeTurns.has(session.id)).toBe(false);
  adapter.registerUnknownSessionRun(session.id, 'late-run', { cancelled: true });
  expect(internals.unknownSessionRuns.has(session.id)).toBe(false);
});

test.each([true, false])('confirms a lost acknowledgement from an exact terminal (display retired=%s)', retired => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as StopTestAdapter & {
    unknownSessionRuns: Map<string, { runId: string; cancelled: boolean }>;
    retiredRunBindings: Map<string, { runId: string; sessionKey: string; gatewaySessionId: string; clientGeneration: number }>;
    runTerminalReceipts: Map<string, NativeRunTerminalReceipt>;
  };
  const onConfirmed = vi.fn();
  const runId = 'short-run';
  const key = 'agent:main:justdo:session-1';
  adapter.rememberSessionKey(session.id, key);
  if (retired) internals.retiredRunBindings.set(runId, { runId, sessionKey: key, gatewaySessionId: 'native', clientGeneration: 0 });
  else internals.activeTurns.set(session.id, createSessionTurn({ runId, sessionKey: key, gatewaySessionId: 'native' }));
  internals.runTerminalReceipts.set(runId, {
    runId, sessionKey: key, sessionId: 'native', lifecycleGeneration: null, clientGeneration: 0, agentSeq: 2,
    endedAt: Date.now(), executionSettled: true, status: 'completed',
  });
  adapter.registerUnknownSessionRun(session.id, 'short-run', { onConfirmed });

  expect(onConfirmed).toHaveBeenCalledOnce();
  expect(internals.unknownSessionRuns.has(session.id)).toBe(false);
  expect(internals.activeTurns.has(session.id)).toBe(!retired);
});

test.each([
  { status: 'queued', hasActiveRun: false, lastRunId: 'run-current' },
  { status: 'done', hasActiveRun: false, lastRunId: 'run-previous' },
  { status: 'failed', hasActiveRun: false, sessionId: 'native-previous', lastRunId: 'run-current' },
])('does not settle the current turn from a nonterminal or foreign session row: %j', row => {
  const { session, store } = createEmptyStore();
  session.status = 'running';
  store.updateSession = (_sessionId: string, updates: Record<string, unknown>) =>
    Object.assign(session, updates);
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const complete = vi.fn();
  adapter.on('complete', complete);
  const key = 'agent:main:justdo:session-1';
  adapter.rememberSessionKey('session-1', key);
  adapter.ensureActiveTurn('session-1', key, 'run-current');
  adapter.activeTurns.get('session-1')!.gatewaySessionId = 'native-current';
  adapter.handleGatewayEvent({ event: 'sessions.changed', payload: { sessionKey: key, ...row } });
  expect(adapter.activeTurns.has('session-1')).toBe(true);
  expect(session.status).toBe('running');
  expect(complete).not.toHaveBeenCalled();
  adapter.handleGatewayEvent({
    event: 'sessions.changed',
    payload: {
      sessionKey: key,
      sessionId: 'native-current',
      lastRunId: 'run-current',
      status: 'done',
      hasActiveRun: false,
    },
  });
  expect(adapter.activeTurns.has('session-1')).toBe(false);
  expect(complete).toHaveBeenCalledWith('session-1', 'idle');
});
