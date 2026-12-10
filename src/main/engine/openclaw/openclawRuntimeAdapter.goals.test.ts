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
import { SessionGoalIpc } from '../../../shared/cowork/sessionGoal';
import { SessionPermissionModeCoordinator } from '../../openclaw/permissions/sessionPermissionModeCoordinator';
import type { GatewayClientLike, SessionTurn } from '../gateway/types';
import { OpenClawRuntimeAdapter } from './openclawRuntimeAdapter';

const createPreparedSessionReceipt = (key = 'agent:main:justdo:session-1') => ({
  key,
  sessionId: 'gateway-session-1',
  entry: {
    sessionId: 'gateway-session-1',
    permissionMode: 'full',
    sessionRoot: process.cwd(),
  },
});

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
      beginSessionRun: vi.fn(),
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

const activeRecoveryGoal = {
  schemaVersion: 1, id: 'goal-1', objective: 'Ship the release', status: 'active',
  createdAt: 1, updatedAt: 1, tokenStart: 0, tokensUsed: 0, continuationTurns: 0,
};

const createSessionTurn = (overrides: Partial<SessionTurn> = {}): SessionTurn => ({
  sessionId: 'session-1',
  sessionKey: 'agent:main:justdo:session-1',
  runId: 'run-1',
  turnToken: 1,
  stopRequested: false,
  knownRunIds: new Set(['run-1']),
  ...overrides,
});

test('continues a goal with the canonical key that actually owns it', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const canonicalKey = 'agent:legacy:justdo:session-1';
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.describe') {
      if (params.key !== canonicalKey) return { session: null };
      return {
        session: {
          key: canonicalKey,
          goal: {
            schemaVersion: 1,
            id: 'goal-1',
            objective: 'Ship the release',
            status: 'active',
            createdAt: 1,
            updatedAt: 1,
            tokenStart: 0,
            tokensUsed: 0,
            continuationTurns: 0,
          },
        },
      };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt(canonicalKey);
    throw new Error(`unexpected method ${method}`);
  });
  const continueGoal = vi.fn().mockResolvedValue({
    sessionId: 'session-1',
    goalId: 'goal-1',
    phase: 'running',
    continuationCount: 1,
    updatedAt: 1,
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    sessionIdBySessionKey: Map<string, string>;
    goalContinuationCoordinator: { continue: typeof continueGoal };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.sessionIdBySessionKey.set(canonicalKey, 'session-1');
  internals.goalContinuationCoordinator.continue = continueGoal;

  await adapter.continueGoal('session-1');

  expect(request).toHaveBeenCalledWith(
    'sessions.create',
    expect.objectContaining({ key: canonicalKey, permissionMode: 'full' }),
  );
  expect(continueGoal).toHaveBeenCalledWith('session-1', canonicalKey);
});

test('cancels a goal turn stopped while its Gateway session is being prepared', async () => {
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
  const request = vi.fn((method: string) => {
    if (method === 'sessions.describe') return Promise.resolve({ session: null });
    if (method === 'sessions.create') return sessionCreate;
    if (method === 'sessions.list') return Promise.resolve({ sessions: [] });
    if (method === 'tasks.list') return Promise.resolve({ tasks: [] });
    if (method === 'sessions.abort') {
      return Promise.resolve({ ok: true, status: 'no-active-run' });
    }
    if (method === 'exec.approval.list' || method === 'plugin.approval.list') {
      return Promise.resolve([]);
    }
    if (method === 'chat.send') return Promise.resolve({ runId: 'unexpected-run' });
    return Promise.resolve({});
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    runTurn: (sessionId: string, prompt: string, options: Record<string, never>) => Promise<void>;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);

  const running = internals.runTurn(session.id, '/goal Ship the release', {});
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith('sessions.create', {
      key: 'agent:main:justdo:session-1',
      cwd: process.cwd(),
      permissionMode: 'full',
      displayName: 'Test Session',
    }),
  );

  await adapter.stopSession(session.id);
  resolveSessionCreate?.({
    sessionId: 'gateway-session-1',
    entry: {
      sessionId: 'gateway-session-1',
      permissionMode: 'full',
      sessionRoot: process.cwd(),
    },
  });
  await running;

  expect(request.mock.calls.some(([method]) => method === 'chat.send')).toBe(false);
});

test('locally cancels a goal turn stopped before Gateway readiness', async () => {
  const { store, session } = createEmptyStore();
  const updateSession = vi.fn();
  Object.assign(store, { updateSession });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  let resolveGatewayReady: (() => void) | undefined;
  const gatewayReady = new Promise<void>(resolve => {
    resolveGatewayReady = resolve;
  });
  const ensureGatewayClientReady = vi.fn(() => gatewayReady);
  const internals = adapter as unknown as {
    ensureGatewayClientReady: () => Promise<void>;
    runTurn: (sessionId: string, prompt: string, options: Record<string, never>) => Promise<void>;
  };
  internals.ensureGatewayClientReady = ensureGatewayClientReady;

  const running = internals.runTurn(session.id, '/goal Ship the release', {});
  await vi.waitFor(() => expect(ensureGatewayClientReady).toHaveBeenCalledOnce());

  await expect(adapter.stopSession(session.id)).resolves.toBeUndefined();
  resolveGatewayReady?.();
  await running;

  expect(updateSession).toHaveBeenLastCalledWith(session.id, { status: 'idle' });
});

test('refreshes a replayed Goal start receipt instead of adopting a historical run', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'chat.send') {
      return {
        operationId: params?.idempotencyKey,
        action: 'start',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        runId: params?.idempotencyKey,
        status: 'started',
        replayed: true,
      };
    }
    if (method === 'sessions.describe') {
      return {
        session: {
          goal: {
            schemaVersion: 1,
            id: 'goal-1',
            objective: 'Ship the release',
            status: 'complete',
            createdAt: 1,
            updatedAt: 2,
            tokenStart: 0,
            tokensUsed: 10,
            continuationTurns: 1,
          },
          key: 'agent:main:justdo:session-1',
          sessionId: 'gateway-session-1',
          activeRunIds: [],
        },
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
    activeTurns: Map<string, SessionTurn>;
    runTurn: (sessionId: string, prompt: string, options: Record<string, never>) => Promise<void>;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  internals.prepareSession = vi.fn().mockResolvedValue({
    sessionKey: 'agent:main:justdo:session-1',
    gatewaySessionId: 'gateway-session-1',
  });

  await internals.runTurn(session.id, '/goal Ship the release', {});

  const goalSend = request.mock.calls.find(([method]) => method === 'chat.send')?.[1];
  expect(goalSend).toMatchObject({
    sessionKey: 'agent:main:justdo:session-1',
    sessionId: 'gateway-session-1',
    message: 'Ship the release',
    intent: {
      kind: 'session-goal-start',
      version: 1,
      issuedAtMs: expect.any(Number),
    },
    idempotencyKey: expect.any(String),
  });
  expect(goalSend).not.toHaveProperty('timeoutMs');
  expect(request).toHaveBeenCalledWith('sessions.describe', {
    key: 'agent:main:justdo:session-1',
    agentId: 'main',
  });
  expect(internals.activeTurns.has(session.id)).toBe(false);
});

test('resumes a blocked goal atomically through the structured Goal RPC', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const blockedGoal = {
    schemaVersion: 1 as const,
    id: 'goal-1',
    objective: 'Ship the release',
    status: 'blocked' as const,
    createdAt: 1,
    updatedAt: 2,
    tokenStart: 0,
    tokensUsed: 0,
    continuationTurns: 0,
  };
  let resumeRunId = '';
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    if (method === 'sessions.describe') {
      return {
        session: {
          key: 'agent:main:justdo:session-1',
          sessionId: 'gateway-session-1',
          goal: blockedGoal,
        },
      };
    }
    if (method === 'sessions.goal.update') {
      resumeRunId = String(params?.operationId);
      return {
        operationId: params?.operationId,
        action: 'resume',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        goal: { ...blockedGoal, status: 'active', updatedAt: 3 },
        runId: resumeRunId,
        status: 'started',
      };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    throw new Error(`unexpected method ${method}`);
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };

  const result = await adapter.mutateSessionGoal('session-1', {
    action: 'resume',
    goalId: 'goal-1',
    note: 'Credentials are available now.',
  });

  expect(request).toHaveBeenCalledWith(
    'sessions.goal.update',
    expect.objectContaining({
      action: 'resume',
      goalId: 'goal-1',
      sessionId: 'gateway-session-1',
      note: 'Credentials are available now.',
      operationId: expect.any(String),
      issuedAtMs: expect.any(Number),
    }),
  );
  expect(request.mock.calls.some(([method]) => method === 'chat.send')).toBe(false);
  expect(result).toMatchObject({
    goal: { status: 'active' },
    execution: { goalId: 'goal-1', phase: 'running', runId: resumeRunId },
  });
});

test('does not bind a replayed resume run to a replacement canonical goal', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const baseGoal = {
    schemaVersion: 1 as const,
    objective: 'Ship the release',
    createdAt: 1,
    updatedAt: 2,
    tokenStart: 0,
    tokensUsed: 0,
    continuationTurns: 0,
  };
  const pausedGoal = { ...baseGoal, id: 'goal-1', status: 'paused' as const };
  const replacementGoal = {
    ...baseGoal,
    id: 'goal-2',
    objective: 'Prepare the next release',
    status: 'active' as const,
    updatedAt: 3,
  };
  let resumeIssued = false;
  let resumeRunId = '';
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    if (method === 'sessions.describe') {
      return {
        session: {
          key: 'agent:main:justdo:session-1',
          sessionId: 'gateway-session-1',
          goal: resumeIssued ? replacementGoal : pausedGoal,
        },
      };
    }
    if (method === 'sessions.goal.update') {
      resumeIssued = true;
      resumeRunId = String(params?.operationId);
      return {
        operationId: resumeRunId,
        action: 'resume',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        runId: resumeRunId,
        status: 'started',
        replayed: true,
      };
    }
    if (method === 'sessions.list') {
      return {
        sessions: [{ key: 'agent:main:justdo:session-1', activeRunIds: [resumeRunId] }],
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request,
  };

  await expect(
    adapter.mutateSessionGoal('session-1', { action: 'resume', goalId: 'goal-1' }),
  ).resolves.toMatchObject({
    goal: { id: 'goal-2' },
    execution: { goalId: 'goal-2', phase: 'waiting' },
  });
});

test.each(['missing-run-ids', 'malformed-run-ids', 'wrong-key', 'wrong-sid', 'read-failure', 'connection-change'])(
  'holds an acknowledged replay run pending for %s until its exact whole-run terminal', async failure => {
    const { store, session } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const key = 'agent:main:justdo:session-1';
    let runId = '';
    const internals = adapter as unknown as {
      gatewayClient: GatewayClientLike; gatewayClientGeneration: number;
      ensureGatewayClientReady: () => Promise<void>; prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
      runTurn: (id: string, prompt: string, options: Record<string, never>) => Promise<void>;
      unknownSessionRuns: Map<string, { runId: string }>;
      handleAgentEvent: (event: string, payload: unknown) => void;
    };
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'chat.send') {
        runId = String(params?.idempotencyKey);
        return { operationId: runId, action: 'start', sessionId: 'gateway-session-1', goalId: 'goal-1',
          runId, status: 'started', replayed: true };
      }
      expect(method).toBe('sessions.describe');
      if (failure === 'read-failure') throw new Error('Observation unavailable after ACK');
      if (failure === 'connection-change') internals.gatewayClientGeneration += 1;
      return { session: { key: failure === 'wrong-key' ? 'other' : key,
        sessionId: failure === 'wrong-sid' ? 'other' : 'gateway-session-1',
        ...(failure === 'missing-run-ids' ? {} : { activeRunIds: failure === 'malformed-run-ids' ? [true] : [runId] }),
        goal: { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active',
          createdAt: 1, updatedAt: 2, tokenStart: 0, tokensUsed: 0, continuationTurns: 0 } } };
    });
    internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
    internals.ensureGatewayClientReady = async () => {};
    internals.prepareSession = async () => ({ sessionKey: key, gatewaySessionId: 'gateway-session-1' });
    let completed = false;
    const pending = internals.runTurn(session.id, '/goal start Ship', {}).then(() => { completed = true; });
    await vi.waitFor(() => expect(internals.unknownSessionRuns.get(session.id)?.runId).toBe(runId));
    expect(completed).toBe(false);
    expect(request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(1);
    expect(request.mock.calls.some(([method]) => method === 'sessions.list')).toBe(false);
    const identity = { sessionKey: key, runId, stream: 'lifecycle' };
    internals.handleAgentEvent('agent', { ...identity, sessionId: 'wrong-sid', seq: 1,
      data: { phase: 'end', executionSettled: true } });
    expect(completed).toBe(false);
    internals.handleAgentEvent('agent', { ...identity, sessionId: 'gateway-session-1', seq: 2,
      data: { phase: 'end', executionSettled: true } });
    await pending;
    expect(completed).toBe(true);
    adapter.goalContinuationCoordinator.clear();
  },
);

test.each(['missing-run-ids', 'malformed-run-ids', 'wrong-sid', 'read-failure', 'product-identity-change'])(
  'retains the exact resume operation when the post-ACK observation is %s', async failure => {
    const { store, session } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const paused = { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'paused',
      createdAt: 1, updatedAt: 2, tokenStart: 0, tokensUsed: 0, continuationTurns: 0 };
    let mutationIssued = false, runId = '';
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'automationPermission.info') return { loaded: true, policyId: 'native-session-automation-permission' };
      if (method === 'sessions.create') return createPreparedSessionReceipt();
      if (method === 'sessions.goal.update') {
        mutationIssued = true;
        runId = String(params?.operationId);
        return { operationId: runId, action: 'resume', sessionId: 'gateway-session-1', goalId: 'goal-1',
          runId, status: 'started', replayed: true };
      }
      expect(method).toBe('sessions.describe');
      if (mutationIssued && failure === 'read-failure') throw new Error('Observation unavailable after ACK');
      if (mutationIssued && failure === 'product-identity-change') session.agentId = 'other';
      return { session: { key: 'agent:main:justdo:session-1',
        sessionId: mutationIssued && failure === 'wrong-sid' ? 'other' : 'gateway-session-1',
        ...(failure === 'missing-run-ids' ? {} : { activeRunIds: failure === 'malformed-run-ids' ? [true] : [runId] }),
        goal: { ...paused, status: mutationIssued ? 'active' : 'paused' } } };
    });
    const internals = adapter as unknown as { gatewayClient: GatewayClientLike; goalMutationOperations: Map<string, unknown> };
    internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
    const restore = vi.spyOn(adapter.goalContinuationCoordinator, 'restoreRunning');
    await expect(adapter.mutateSessionGoal(session.id, { action: 'resume', goalId: 'goal-1' })).rejects.toThrow();
    expect(internals.goalMutationOperations.has(session.id)).toBe(true);
    expect(restore).not.toHaveBeenCalled();
    expect(request.mock.calls.filter(([method]) => method === 'sessions.goal.update')).toHaveLength(1);
    expect(request.mock.calls.some(([method]) => method === 'sessions.list')).toBe(false);
  },
);

test('reuses the exact Goal operation identity after an ambiguous transport failure', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const goal = {
    schemaVersion: 1 as const,
    id: 'goal-1',
    objective: 'Ship the release',
    status: 'paused' as const,
    createdAt: 1,
    updatedAt: 2,
    tokenStart: 0,
    tokensUsed: 0,
    continuationTurns: 0,
  };
  let updateAttempts = 0;
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.describe') {
      return {
        session: {
          key: 'agent:main:justdo:session-1',
          sessionId: 'gateway-session-1',
          goal,
        },
      };
    }
    if (method === 'sessions.goal.update') {
      updateAttempts += 1;
      if (updateAttempts === 1) {
        throw Object.assign(new Error('unavailable after commit'), {
          gatewayCode: 'UNAVAILABLE',
          retryable: false,
        });
      }
      return {
        operationId: params?.operationId,
        action: 'pause',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        goal,
        status: 'updated',
        replayed: true,
      };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    throw new Error(`unexpected method ${method}`);
  });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request,
  };
  const operation = { action: 'pause' as const, goalId: 'goal-1', note: 'Hold.' };

  await expect(adapter.mutateSessionGoal('session-1', operation)).rejects.toThrow(
    'unavailable after commit',
  );
  await expect(adapter.mutateSessionGoal('session-1', operation)).resolves.toMatchObject({
    mutation: { replayed: true },
    goal: { status: 'paused' },
  });

  const updateParams = request.mock.calls
    .filter(([method]) => method === 'sessions.goal.update')
    .map(([, params]) => params);
  expect(updateParams).toHaveLength(2);
  expect(updateParams[1]).toEqual(updateParams[0]);
});

test('retains a mismatched receipt until the original operation is reconciled', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  let matchingReceipt = false;
  const goal = {
    schemaVersion: 1 as const,
    id: 'goal-1',
    objective: 'Ship the release',
    status: 'active' as const,
    createdAt: 1,
    updatedAt: 2,
    tokenStart: 0,
    tokensUsed: 0,
    continuationTurns: 0,
  };
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    if (method === 'sessions.describe') {
      return {
        session: {
          key: 'agent:main:justdo:session-1',
          sessionId: 'gateway-session-1',
          goal,
        },
      };
    }
    if (method === 'sessions.goal.update' && params?.action === 'pause') {
      return {
        operationId: matchingReceipt ? params.operationId : 'wrong-operation',
        action: 'pause',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        goal,
        status: 'updated',
      };
    }
    if (method === 'sessions.goal.update' && params?.action === 'edit') {
      return {
        operationId: params.operationId,
        action: 'edit',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        goal: { ...goal, objective: String(params.objective) },
        status: 'updated',
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request,
  };

  await expect(
    adapter.mutateSessionGoal('session-1', { action: 'pause', goalId: 'goal-1' }),
  ).rejects.toThrow('mismatched goal mutation receipt');
  await expect(adapter.mutateSessionGoal('session-1', {
    action: 'edit', goalId: 'goal-1', objective: 'Ship the release safely',
  })).rejects.toThrow('mismatched goal mutation receipt');
  matchingReceipt = true;
  await expect(
    adapter.mutateSessionGoal('session-1', {
      action: 'edit',
      goalId: 'goal-1',
      objective: 'Ship the release safely',
    }),
  ).resolves.toMatchObject({ goal: { objective: 'Ship the release safely' } });

  expect(
    request.mock.calls
      .filter(([method]) => method === 'sessions.goal.update')
      .map(([, params]) => params?.action),
  ).toEqual(['pause', 'pause', 'pause', 'edit']);
  const pauses = request.mock.calls.filter(([method, params]) => method === 'sessions.goal.update' && params?.action === 'pause');
  expect(pauses[1][1]).toEqual(pauses[0][1]);
  expect(pauses[2][1]).toEqual(pauses[0][1]);
});

test('settles an ambiguous Goal operation before applying a newer action', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const baseGoal = {
    schemaVersion: 1 as const,
    id: 'goal-1',
    objective: 'Ship the release',
    createdAt: 1,
    updatedAt: 2,
    tokenStart: 0,
    tokensUsed: 0,
    continuationTurns: 0,
  };
  let currentGoal: typeof baseGoal & { status: 'active' | 'paused' } = {
    ...baseGoal,
    status: 'active',
  };
  let pauseParams: Record<string, unknown> | undefined;
  let pauseAttempts = 0;
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    if (method === 'sessions.describe') {
      return {
        session: {
          key: 'agent:main:justdo:session-1',
          sessionId: 'gateway-session-1',
          goal: currentGoal,
          activeRunIds: [],
        },
      };
    }
    if (method === 'sessions.goal.update' && params?.action === 'pause') {
      pauseAttempts += 1;
      pauseParams ??= params;
      currentGoal = { ...baseGoal, status: 'paused' as const, updatedAt: 3 };
      if (pauseAttempts === 1) throw new Error('connection closed after commit');
      return {
        operationId: params.operationId,
        action: 'pause',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        goal: currentGoal,
        status: 'updated',
        replayed: true,
      };
    }
    if (method === 'sessions.goal.update' && params?.action === 'resume') {
      currentGoal = { ...baseGoal, status: 'active' as const, updatedAt: 4 };
      return {
        operationId: params.operationId,
        action: 'resume',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        goal: currentGoal,
        runId: params.operationId,
        status: 'started',
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request,
  };

  await expect(
    adapter.mutateSessionGoal('session-1', { action: 'pause', goalId: 'goal-1' }),
  ).rejects.toThrow('connection closed after commit');
  await expect(
    adapter.mutateSessionGoal('session-1', { action: 'resume', goalId: 'goal-1' }),
  ).resolves.toMatchObject({
    goal: { status: 'active' },
    execution: { phase: 'running', runId: expect.any(String) },
  });

  const updates = request.mock.calls.filter(([method]) => method === 'sessions.goal.update');
  expect(updates.map(([, params]) => params?.action)).toEqual(['pause', 'pause', 'resume']);
  expect(updates[1]?.[1]).toEqual(pauseParams);
  expect(updates[2]?.[1]?.operationId).not.toBe(pauseParams?.operationId);
});

test('refreshes a replayed clear receipt and preserves a newer canonical goal', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const oldGoal = {
    schemaVersion: 1 as const,
    id: 'goal-1',
    objective: 'Ship the release',
    status: 'complete' as const,
    createdAt: 1,
    updatedAt: 2,
    tokenStart: 0,
    tokensUsed: 10,
    continuationTurns: 1,
  };
  const newGoal = {
    ...oldGoal,
    id: 'goal-2',
    objective: 'Prepare the next release',
    status: 'active' as const,
    updatedAt: 3,
  };
  let describeCalls = 0;
  let clearIssued = false;
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    if (method === 'sessions.describe') {
      describeCalls += 1;
      return {
        session: {
          key: 'agent:main:justdo:session-1',
          sessionId: 'gateway-session-1',
          goal: clearIssued ? newGoal : oldGoal,
        },
      };
    }
    if (method === 'sessions.goal.clear') {
      clearIssued = true;
      return {
        operationId: params?.operationId,
        action: 'clear',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        status: 'cleared',
        replayed: true,
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request,
  };

  await expect(
    adapter.mutateSessionGoal('session-1', { action: 'clear', goalId: 'goal-1' }),
  ).resolves.toMatchObject({
    mutation: { replayed: true },
    goal: { id: 'goal-2', status: 'active' },
    execution: { goalId: 'goal-2' },
  });
  expect(describeCalls).toBe(2);
});

test('clears a completed goal before returning its objective for combined feedback', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const goal = (id: string, status: 'complete' | 'active') => ({
    schemaVersion: 1,
    id,
    objective: 'Ship the release',
    status,
    createdAt: 1,
    updatedAt: 1,
    tokenStart: 0,
    tokensUsed: 0,
    continuationTurns: 0,
  });
  let currentGoal: ReturnType<typeof goal> | null = goal('goal-1', 'complete');
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    if (method === 'sessions.describe') {
      return {
        session: {
          key: 'agent:main:justdo:session-1',
          sessionId: 'gateway-session-1',
          goal: currentGoal,
        },
      };
    }
    if (method === 'sessions.goal.clear') {
      currentGoal = null;
      return {
        operationId: params?.operationId,
        action: 'clear',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        status: 'cleared',
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    stoppedSessions: Map<string, number>;
    manuallyStoppedSessions: Set<string>;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.stoppedSessions.set('session-1', Date.now());
  internals.manuallyStoppedSessions.add('session-1');

  const [first, concurrent] = await Promise.all([
    adapter.restartCompletedGoalForFeedback('session-1', 'goal-1'),
    adapter.restartCompletedGoalForFeedback('session-1', 'goal-1'),
  ]);

  expect(request).toHaveBeenCalledWith(
    'sessions.goal.clear',
    expect.objectContaining({
      sessionKey: 'agent:main:justdo:session-1',
      sessionId: 'gateway-session-1',
      goalId: 'goal-1',
      operationId: expect.any(String),
      issuedAtMs: expect.any(Number),
    }),
  );
  expect(request.mock.calls.some(([method]) => method === 'chat.send')).toBe(false);
  expect(first).toEqual({ objective: 'Ship the release' });
  expect(concurrent).toEqual(first);
  expect(internals.stoppedSessions.has('session-1')).toBe(false);
  expect(internals.manuallyStoppedSessions.has('session-1')).toBe(false);
});

test('requires canonical complete metadata before replacing a goal', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const makeGoal = (id: string) => ({
    schemaVersion: 1,
    id,
    objective: 'Ship the release',
    status: 'active',
  });
  let currentGoal: ReturnType<typeof makeGoal> | null = makeGoal('goal-1');
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.describe') {
      return {
        session: { key: 'agent:main:justdo:session-1', goal: currentGoal },
      };
    }
    if (method === 'sessions.goal.clear') {
      currentGoal = null;
      return { ok: true, cleared: true, key: 'agent:main:justdo:session-1' };
    }
    throw new Error(`unexpected method ${method}`);
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    goalContinuationCoordinator: {
      getSnapshot: (sessionId: string) => {
        sessionId: string;
        goalId?: string;
        phase: string;
        continuationCount: number;
        updatedAt: number;
      };
    };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  vi.spyOn(internals.goalContinuationCoordinator, 'getSnapshot').mockReturnValue({
    sessionId: 'session-1',
    phase: 'awaiting_confirmation',
    continuationCount: 1,
    updatedAt: 2,
  });

  await expect(adapter.restartCompletedGoalForFeedback('session-1', 'goal-1')).rejects.toThrow(
    'completed goal changed',
  );
  expect(request.mock.calls.some(([method]) => method === 'sessions.goal.clear')).toBe(false);
});

test('treats an already-cleared completed goal as prepared when the objective was persisted', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn().mockResolvedValue({
    session: { key: 'agent:main:justdo:session-1', goal: null },
  });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request,
  };

  await expect(
    adapter.restartCompletedGoalForFeedback('session-1', 'goal-1', 'Ship the release'),
  ).resolves.toEqual({ objective: 'Ship the release' });
  expect(request.mock.calls.some(([method]) => method === 'sessions.goal.clear')).toBe(false);
});

test('rejects completion feedback replacement when the completed goal changed', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn().mockResolvedValue({
    session: {
      key: 'agent:main:justdo:session-1',
      goal: {
        schemaVersion: 1,
        id: 'different-goal',
        objective: 'Different goal',
        status: 'complete',
      },
    },
  });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request,
  };

  await expect(adapter.restartCompletedGoalForFeedback('session-1', 'goal-1')).rejects.toThrow(
    'completed goal changed',
  );
  expect(request.mock.calls.some(([method]) => method === 'chat.send')).toBe(false);
});

test('keeps an idle goal waiting without native settlement evidence and rechecks in the same generation', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.initialGatewayGoalRecoveryPending = false;
  const request = vi.fn(async (method: string) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.list') {
      return {
        sessions: [
          {
            key: 'agent:main:justdo:session-1',
            goal: { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active' },
          },
        ],
      };
    }
    if (method === 'sessions.describe') return {
      session: { key: 'agent:main:justdo:session-1', sessionId: 'native-1', lifecycleRevision: 'rev-1',
        goal: { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active' } },
    };
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    throw new Error(`unexpected method ${method}`);
  });
  const continueGoal = vi.fn().mockResolvedValue(undefined);
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    recoverActiveGoals: (generation: number) => Promise<void>;
    goalContinuationCoordinator: { continue: typeof continueGoal };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.gatewayClientGeneration = 3;
  internals.goalContinuationCoordinator.continue = continueGoal;

  await internals.recoverActiveGoals(3);
  await internals.recoverActiveGoals(3);

  expect(continueGoal).not.toHaveBeenCalled();
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toMatchObject({
    phase: 'waiting', waitingReason: 'native-guard', continuationCount: 0,
  });
  expect(request.mock.calls.filter(([method]) => method === 'sessions.describe')).toHaveLength(2);
});

test('stops an active goal on the initial app connection instead of relaunching it', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.list') {
      return {
        sessions: [
          {
            key: 'agent:main:justdo:session-1',
            goal: { id: 'goal-1', status: 'active', createdAt: 100 },
          },
        ],
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  const continueGoal = vi.fn();
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    initialGatewayGoalRecoveryPending: boolean;
    recoverActiveGoals: (
      generation: number,
      options?: { stopGoalsCreatedBeforeMs?: number },
    ) => Promise<void>;
    goalContinuationCoordinator: { continue: typeof continueGoal };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.gatewayClientGeneration = 3;
  internals.goalContinuationCoordinator.continue = continueGoal;

  await internals.recoverActiveGoals(3, { stopGoalsCreatedBeforeMs: 200 });

  expect(continueGoal).not.toHaveBeenCalled();
  expect(store.getGoalExecutionSnapshot('session-1')).toMatchObject({
    goalId: 'goal-1',
    phase: 'stopped',
  });
  expect(internals.initialGatewayGoalRecoveryPending).toBe(false);
});

test('inspects a new goal after the app-start boundary without treating idle as settlement', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.describe') return {
      session: { key: 'agent:main:justdo:session-1', sessionId: 'native-1', lifecycleRevision: 'rev-1',
        goal: { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active', createdAt: 300 } },
    };
    return {
      sessions: [
        {
          key: 'agent:main:justdo:session-1',
          goal: { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active', createdAt: 300 },
        },
      ],
    };
  });
  const continueGoal = vi.fn().mockResolvedValue(undefined);
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    recoverActiveGoals: (
      generation: number,
      options?: { stopGoalsCreatedBeforeMs?: number },
    ) => Promise<void>;
    goalContinuationCoordinator: { continue: typeof continueGoal };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.gatewayClientGeneration = 3;
  internals.goalContinuationCoordinator.continue = continueGoal;

  await internals.recoverActiveGoals(3, { stopGoalsCreatedBeforeMs: 200 });

  expect(continueGoal).not.toHaveBeenCalled();
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')?.phase).toBe('waiting');
  expect(store.getGoalExecutionSnapshot('session-1')).toBeNull();
});

test('preserves the active Gateway owner even when goal metadata predates app start', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn().mockResolvedValue({
    sessions: [
      {
        key: 'agent:main:justdo:session-1',
        hasActiveRun: true,
        runId: 'run-current',
        goal: { id: 'goal-1', status: 'active', createdAt: 100 },
      },
    ],
  });
  const continueGoal = vi.fn();
  const restoreRunning = vi.fn();
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    recoverActiveGoals: (
      generation: number,
      options?: { stopGoalsCreatedBeforeMs?: number },
    ) => Promise<void>;
    goalContinuationCoordinator: {
      continue: typeof continueGoal;
      restoreRunning: typeof restoreRunning;
    };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.gatewayClientGeneration = 3;
  internals.goalContinuationCoordinator.continue = continueGoal;
  internals.goalContinuationCoordinator.restoreRunning = restoreRunning;

  await internals.recoverActiveGoals(3, { stopGoalsCreatedBeforeMs: 200 });

  expect(restoreRunning).toHaveBeenCalledWith('session-1', 'goal-1', 'run-current', 0);
  expect(continueGoal).not.toHaveBeenCalled();
  expect(store.getGoalExecutionSnapshot('session-1')).toBeNull();
});

test('does not auto-continue an old goal while a current-app user turn is activating', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn().mockResolvedValue({
    sessions: [
      {
        key: 'agent:main:justdo:session-1',
        goal: { id: 'goal-1', status: 'active', createdAt: 100 },
      },
    ],
  });
  const continueGoal = vi.fn();
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    goalSessionsActivatingThisApp: Set<string>;
    recoverActiveGoals: (
      generation: number,
      options?: { stopGoalsCreatedBeforeMs?: number },
    ) => Promise<void>;
    goalContinuationCoordinator: { continue: typeof continueGoal };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.gatewayClientGeneration = 3;
  internals.goalSessionsActivatingThisApp.add('session-1');
  internals.goalContinuationCoordinator.continue = continueGoal;

  await internals.recoverActiveGoals(3, { stopGoalsCreatedBeforeMs: 200 });

  expect(continueGoal).not.toHaveBeenCalled();
  expect(store.getGoalExecutionSnapshot('session-1')).toBeNull();
});

test.each(['replacement-run', 'newer-run'])(
  'persists a provisional terminal latch and only adopts a replacement Goal owned by its run (%s)',
  async lastRunId => {
    vi.useFakeTimers();
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const request = vi.fn().mockResolvedValue({
      session: {
        key: 'agent:main:justdo:session-1',
        sessionId: 'native-session-1',
        lastRunId,
        goal: {
          schemaVersion: 1,
          id: 'goal-2',
          objective: 'Improved release',
          status: 'complete',
          createdAt: 1,
          updatedAt: 2,
          tokenStart: 0,
          tokensUsed: 0,
          continuationTurns: 1,
        },
      },
    });
    const internals = adapter as unknown as {
      gatewayClient: GatewayClientLike | null;
      goalContinuationCoordinator: {
        restoreSnapshot: (snapshot: Record<string, unknown>) => void;
      };
    };
    internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };

    internals.goalContinuationCoordinator.restoreSnapshot({
      sessionId: 'session-1',
      goalId: 'goal-1',
      phase: 'awaiting_confirmation',
      runId: 'replacement-run',
      continuationCount: 1,
      updatedAt: 10,
    });

    expect(store.getGoalExecutionSnapshot('session-1')).toMatchObject({
      goalId: 'goal-1',
      identityPending: true,
    });

    await vi.runAllTimersAsync();
    const sameRun = lastRunId === 'replacement-run';
    const expected = {
      goalId: sameRun ? 'goal-2' : 'goal-1',
      identityPending: !sameRun,
    };
    expect(store.getGoalExecutionSnapshot('session-1')).toMatchObject({
      ...expected,
      phase: 'awaiting_confirmation',
    });
    if (sameRun) expect(adapter.getGoalExecution('session-1')).toMatchObject(expected);
    expect(request).toHaveBeenCalledTimes(sameRun ? 1 : 5);
  },
);

test('restores but does not duplicate a goal run already active after reconnect', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.list') {
      return {
        sessions: [
          {
            key: 'agent:main:justdo:session-1',
            runId: 'active-run',
            hasActiveRun: true,
            goal: { id: 'goal-1', status: 'active' },
          },
        ],
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  const restoreRunning = vi.fn();
  const continueGoal = vi.fn();
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    recoverActiveGoals: (generation: number) => Promise<void>;
    goalContinuationCoordinator: {
      restoreRunning: typeof restoreRunning;
      continue: typeof continueGoal;
    };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.gatewayClientGeneration = 4;
  internals.goalContinuationCoordinator.restoreRunning = restoreRunning;
  internals.goalContinuationCoordinator.continue = continueGoal;

  await internals.recoverActiveGoals(4);

  expect(restoreRunning).toHaveBeenCalledWith('session-1', 'goal-1', 'active-run', 0);
  expect(continueGoal).not.toHaveBeenCalled();
});

test.each(['paused', 'blocked', 'complete'])(
  'does not recover a %s goal after reconnect',
  async status => {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const request = vi.fn(async (method: string) => {
      if (method === 'sessions.list') {
        return {
          sessions: [
            {
              key: 'agent:main:justdo:session-1',
              goal: { id: 'goal-1', status },
            },
          ],
        };
      }
      throw new Error(`unexpected method ${method}`);
    });
    const continueGoal = vi.fn();
    const internals = adapter as unknown as {
      gatewayClient: GatewayClientLike | null;
      gatewayClientGeneration: number;
      recoverActiveGoals: (generation: number) => Promise<void>;
      goalContinuationCoordinator: { continue: typeof continueGoal };
    };
    internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
    internals.gatewayClientGeneration = 5;
    internals.goalContinuationCoordinator.continue = continueGoal;

    await internals.recoverActiveGoals(5);

    expect(continueGoal).not.toHaveBeenCalled();
  },
);

test.each(['continuing', 'retrying'])(
  'keeps %s goal scheduling active without claiming a root run',
  async phase => {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    adapter.gatewayClient = { request: vi.fn().mockResolvedValue({ sessions: [] }) };
    adapter.goalContinuationCoordinator.restoreSnapshot({
      sessionId: 'session-1',
      goalId: 'goal-1',
      phase,
      continuationCount: 1,
      updatedAt: Date.now(),
    });
    await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toMatchObject({
      known: true,
      mainRunning: false,
      subagentRunning: false,
      running: true,
    });
    adapter.goalContinuationCoordinator.stop('session-1');
    adapter.goalContinuationCoordinator.confirmStop('session-1');
    await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toMatchObject({
      running: false,
    });
  },
);

test('concurrent recovery polls wait until Goal lifecycle reconciliation completes', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.activeTurns.set('session-1', createSessionTurn());
  adapter.disconnectedSessionIds.add('session-1');
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  adapter.gatewayClient = {
    request: vi.fn(async method => (method === 'agent.wait' ? { runId: 'run-1', status: 'ok' } : { sessions: [] })),
  };
  let finishGoal;
  adapter.goalContinuationCoordinator.reconcileSettledRun = vi.fn(
    () =>
      new Promise<void>(resolve => {
        finishGoal = resolve;
      }),
  );
  const first = adapter.getSessionRuntimeStatus('session-1');
  await vi.waitFor(() => expect(finishGoal).toBeDefined());
  let secondSettled = false;
  const second = adapter.getSessionRuntimeStatus('session-1').then(status => {
    secondSettled = true;
    return status;
  });
  await Promise.resolve();
  expect(secondSettled).toBe(false);
  finishGoal();
  await Promise.all([first, second]);
  expect(
    adapter.gatewayClient.request.mock.calls.filter(([method]) => method === 'agent.wait'),
  ).toHaveLength(1);
});


test.each(['receipt-invalid', 'expired'])('recovers a typed %s Goal failure without silently issuing a new operation', async reason => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const goal = { schemaVersion: 1, id: 'goal-1', objective: 'Ship the release', status: 'paused',
    createdAt: 1, updatedAt: 2, tokenStart: 0, tokensUsed: 0, continuationTurns: 0 };
  let attempts = 0;
  let failInspection = false;
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'automationPermission.info') return { loaded: true, policyId: 'native-session-automation-permission' };
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    if (method === 'sessions.describe') {
      if (failInspection) throw new Error('inspection unavailable');
      return { session: { key: 'agent:main:justdo:session-1', sessionId: 'gateway-session-1', goal } };
    }
    if (method === 'sessions.goal.update') {
      if (++attempts === 1) throw Object.assign(new Error(reason), {
        gatewayCode: 'INVALID_REQUEST', details: { code: 'GOAL_OPERATION_REJECTED', reason },
      });
      return { operationId: params!.operationId, action: params!.action, sessionId: 'gateway-session-1',
        goalId: 'goal-1', goal, status: 'updated', ...(params!.action === 'pause' ? { replayed: true } : {}) };
    }
    throw new Error(method);
  });
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;
  await expect(adapter.mutateSessionGoal('session-1', { action: 'pause', goalId: 'goal-1' })).rejects.toThrow(reason);
  const edit = { action: 'edit', goalId: 'goal-1', objective: 'Ship safely' } as const;
  if (reason === 'expired') {
    failInspection = true;
    await expect(adapter.mutateSessionGoal('session-1', edit)).rejects.toThrow('inspection unavailable');
    expect(attempts).toBe(1);
    failInspection = false;
    await expect(adapter.mutateSessionGoal('session-1', edit)).rejects.toThrow('review the refreshed Goal');
    expect(attempts).toBe(1);
  }
  await adapter.mutateSessionGoal('session-1', edit);
  const updates = request.mock.calls.filter(([method]) => method === 'sessions.goal.update');
  if (reason === 'receipt-invalid') {
    expect(updates.map(([, params]) => params!.action)).toEqual(['pause', 'pause', 'edit']);
    expect(updates[1][1]).toEqual(updates[0][1]);
  } else {
    expect(updates.map(([, params]) => params!.action)).toEqual(['pause', 'edit']);
    expect(updates[1][1]!.operationId).not.toBe(updates[0][1]!.operationId);
    expect(sendToRenderer).toHaveBeenCalledWith('cowork:session:goalChanged', { sessionId: 'session-1' });
  }
});

test.each(['invalid', 'receipt-invalid'])(
  'handles a later Goal action after the pending action fails with %s',
  async reason => {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const key = 'agent:main:justdo:session-1';
    const sessionId = 'gateway-session-1';
    const goal = { schemaVersion: 1, id: 'goal-1', objective: 'Ship the release', status: 'active',
      createdAt: 1, updatedAt: 1, tokenStart: 0, tokensUsed: 0, continuationTurns: 0 };
    const failure = Object.assign(new Error(reason), {
      gatewayCode: 'INVALID_REQUEST', details: { code: 'GOAL_OPERATION_REJECTED', reason },
    });
    let rejectEdit!: (error: Error) => void;
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'sessions.describe') return { session: { key, sessionId, goal } };
      if (method === 'sessions.goal.update' && params?.action === 'edit') {
        return new Promise((_resolve, reject) => { rejectEdit = reject; });
      }
      if (method === 'sessions.goal.update' && params?.action === 'pause') {
        return { ...params, status: 'updated', goal: { ...goal, status: 'paused' } };
      }
      throw new Error(method);
    });
    adapter.gatewayClient = { request } as unknown as GatewayClientLike;
    const edit = adapter.mutateSessionGoal('session-1', {
      action: 'edit', goalId: goal.id, objective: 'New objective',
    });
    const editRejected = expect(edit).rejects.toBe(failure);
    await vi.waitFor(() => expect(rejectEdit).toBeDefined());
    const pause = adapter.mutateSessionGoal('session-1', { action: 'pause', goalId: goal.id });
    const pauseOutcome = reason === 'invalid'
      ? expect(pause).resolves.toMatchObject({ mutation: { action: 'pause' }, goal: { status: 'paused' } })
      : expect(pause).rejects.toBe(failure);
    rejectEdit(failure);
    await Promise.all([editRejected, pauseOutcome]);
    const updates = request.mock.calls.filter(([method]) => method === 'sessions.goal.update');
    expect(updates.map(([, params]) => params?.action)).toEqual(
      reason === 'invalid' ? ['edit', 'pause'] : ['edit'],
    );
    if (reason === 'invalid') expect(updates[1][1]?.operationId).not.toBe(updates[0][1]?.operationId);
  },
);

test('shares the same Goal update when two callers finish overlapping lookups', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  const sessionId = 'gateway-session-1';
  const goal = { schemaVersion: 1, id: 'goal-1', objective: 'Ship the release', status: 'active',
    createdAt: 1, updatedAt: 1, tokenStart: 0, tokensUsed: 0, continuationTurns: 0 };
  let finishWrite!: () => void;
  const write = new Promise<void>(resolve => { finishWrite = resolve; });
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'sessions.describe') return { session: { key, sessionId, goal } };
    if (method === 'sessions.goal.update') {
      await write;
      return { ...params, status: 'updated', goal: { ...goal, status: 'paused' } };
    }
    throw new Error(method);
  });
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;
  const input = { action: 'pause', goalId: goal.id } as const;
  const first = adapter.mutateSessionGoal('session-1', input);
  const second = adapter.mutateSessionGoal('session-1', input);
  await vi.waitFor(() => expect(request.mock.calls.some(([method]) => method === 'sessions.goal.update')).toBe(true));
  finishWrite();
  const outcomes = await Promise.all([first, second]);
  expect(outcomes[0]).toEqual(outcomes[1]);
  expect(request.mock.calls.filter(([method]) => method === 'sessions.goal.update')).toHaveLength(1);
});

test('updates Goal metadata in an unavailable workspace and still prepares before resuming', async () => {
  const { store, session } = createEmptyStore();
  session.cwd = '';
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  const sessionId = 'gateway-session-1';
  Object.assign(session, { historyBinding: { sessionKey: key, nativeSessionId: sessionId } });
  const goal = { schemaVersion: 1, id: 'goal-1', objective: 'Ship the release', status: 'paused',
    createdAt: 1, updatedAt: 1, tokenStart: 0, tokensUsed: 0, continuationTurns: 0 };
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'sessions.describe') return { session: { key, sessionId, goal } };
    if (method === 'sessions.goal.update' && params?.action === 'edit') {
      return { ...params, status: 'updated', goal: { ...goal, objective: params.objective } };
    }
    throw new Error(method);
  });
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;

  await expect(adapter.mutateSessionGoal('session-1', {
    action: 'edit', goalId: goal.id, objective: 'Edited without the workspace',
  })).resolves.toMatchObject({ goal: { objective: 'Edited without the workspace' } });
  await expect(adapter.mutateSessionGoal('session-1', { action: 'resume', goalId: goal.id }))
    .rejects.toThrow('The session workspace must be an absolute path.');
  expect(request.mock.calls.filter(([method]) => method === 'sessions.goal.update')
    .map(([, params]) => params?.action)).toEqual(['edit']);
});

test('does not update a historical Goal after its native session is replaced', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  Object.assign(session, { historyBinding: { sessionKey: key, nativeSessionId: 'previous-session' } });
  const goal = { schemaVersion: 1, id: 'goal-1', objective: 'Ship the release', status: 'paused',
    createdAt: 1, updatedAt: 1, tokenStart: 0, tokensUsed: 0, continuationTurns: 0 };
  const request = vi.fn().mockResolvedValue({ session: { key, sessionId: 'replacement-session', goal } });
  adapter.gatewayClient = { request };

  await expect(adapter.mutateSessionGoal('session-1', {
    action: 'edit', goalId: goal.id, objective: 'New objective',
  })).rejects.toThrow('The displayed goal is no longer current');
  expect(request).toHaveBeenCalledExactlyOnceWith('sessions.describe', { key });
});

test('rejects stale Goal lifecycle and tool events before Main admission can filter them', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  adapter.activeTurns.set('session-1', createSessionTurn({ gatewaySessionId: 'native-current',
    lifecycleGeneration: 'generation-current', lastAgentSeq: 0, status: 'running' }));
  adapter.goalContinuationCoordinator.restoreRunning('session-1', 'goal-1', 'run-1');
  const request = vi.fn().mockResolvedValue({});
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;
  for (const patch of [{ sessionId: 'native-old' }, { lifecycleGeneration: 'generation-old' }, { runId: 'old-run' }]) {
    for (const data of [{ phase: 'start' }, { phase: 'end', executionSettled: true }]) {
      adapter.handleAgentEvent('agent', { sessionKey: 'agent:main:justdo:session-1', sessionId: 'native-current',
        lifecycleGeneration: 'generation-current', runId: 'run-1', seq: 2, stream: 'lifecycle', data, ...patch });
    }
    adapter.handleAgentEvent('session.tool', { sessionKey: 'agent:main:justdo:session-1', sessionId: 'native-current',
      lifecycleGeneration: 'generation-current', runId: 'run-1', seq: 3, stream: 'tool',
      data: { phase: 'result', name: 'update_goal', toolCallId: 'call-old', args: { status: 'complete' },
        result: { status: 'updated', goal: { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'complete' } } }, ...patch });
  }
  await Promise.resolve();
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toMatchObject({ phase: 'running', runId: 'run-1' });
  expect(request).not.toHaveBeenCalled();
  adapter.goalContinuationCoordinator.clear();
});


test.each([undefined, 'generation-current'])('consumes a valid late Goal completion after chat final with generation %s', async lifecycleGeneration => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  const identity = { sessionKey: key, sessionId: 'native-current', lifecycleGeneration, runId: 'run-1' };
  adapter.rememberSessionKey('session-1', key);
  adapter.activeTurns.set('session-1', createSessionTurn({ gatewaySessionId: identity.sessionId,
    lifecycleGeneration: identity.lifecycleGeneration, lastAgentSeq: 0, status: 'running' }));
  adapter.goalContinuationCoordinator.restoreRunning('session-1', 'goal-1', 'run-1');
  adapter.handleAgentEvent('agent', { ...identity, seq: 1, stream: 'lifecycle', data: { phase: 'start' } });
  adapter.handleChatEvent({ ...identity, state: 'final' });
  expect(adapter.activeTurns.has('session-1')).toBe(false);
  adapter.handleAgentEvent('session.tool', { ...identity, seq: 2, stream: 'tool', data: {
    phase: 'result', name: 'update_goal', toolCallId: 'call-complete', args: { status: 'complete' },
    result: { status: 'updated', goal: { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'complete' } },
  } });
  adapter.handleAgentEvent('agent', { ...identity, seq: 3, stream: 'lifecycle', data: { phase: 'end', executionSettled: true } });
  await Promise.resolve();
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toMatchObject({ phase: 'awaiting_confirmation' });
  expect(adapter.activeTurns.has('session-1')).toBe(false);
  adapter.goalContinuationCoordinator.clear();
});

test.each([
  ['end', 'before'], ['end', 'after'], ['error', 'before'], ['error', 'after'],
] as const)('continues a settled Goal after missing compaction completion (%s, start %s terminal)', async (phase, order) => {
  vi.useFakeTimers();
  const { store } = createEmptyStore();
  store.getConfig = () => ({ maxGoalContinuationTurns: 25 });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  const identity = { sessionKey: key, sessionId: 'native-current', lifecycleGeneration: 'generation-current', runId: 'run-1' };
  const goal = { ...activeRecoveryGoal };
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'sessions.describe') return {
      session: { key, sessionId: identity.sessionId, lifecycleRevision: 'revision-1', goal },
    };
    if (method === 'agent') {
      goal.continuationTurns += 1;
      return { runId: params!.idempotencyKey, status: 'accepted', goalContinuation: {
        goalId: goal.id, predecessorRunId: identity.runId,
        continuationTurns: goal.continuationTurns, acceptedAt: Date.now(),
      } };
    }
    throw new Error(`Unexpected method ${method}`);
  });
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;
  const prepareSession = vi.fn().mockResolvedValue(undefined);
  const permissions = new SessionPermissionModeCoordinator({
    getCoworkStore: () => store,
    isSessionActive: sessionId => adapter.isSessionActive(sessionId),
    prepareSession,
  });
  adapter.setContinuationPermissionPreparer(async sessionId => {
    const result = await permissions.prepareSessionForRun(sessionId);
    if (!result.success) throw new Error(result.error);
  });
  try {
    adapter.rememberSessionKey('session-1', key);
    adapter.ensureActiveTurn('session-1', key, identity.runId);
    adapter.handleAgentEvent('agent', { ...identity, seq: 1, stream: 'lifecycle', data: { phase: 'start' } });
    await vi.advanceTimersByTimeAsync(9 * 60 * 60 * 1000);
    const compact = (seq: number) => adapter.handleAgentEvent('agent', {
      ...identity, seq, stream: 'compaction', data: { phase: 'start' },
    });
    if (order === 'before') compact(2);
    adapter.handleAgentEvent('agent', { ...identity, seq: 3, stream: 'lifecycle', data: {
      phase, executionSettled: true, ...(phase === 'error' ? { error: 'Final answer unavailable' } : {}),
    } });
    if (order === 'after') compact(4);

    // Neither chat final nor compaction end arrives. Exact whole-run settlement
    // must still release the predecessor before the real permission preparation.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    expect(prepareSession).toHaveBeenCalledOnce();
    const successor = request.mock.calls.find(([method]) => method === 'agent')![1]!;
    expect(successor).toMatchObject({
      expectedExistingSessionId: identity.sessionId,
      expectedExistingSessionLifecycleRevision: 'revision-1',
      goalContinuation: { goalId: goal.id, predecessorRunId: identity.runId, automatic: true },
    });
    expect(successor.idempotencyKey).not.toBe(identity.runId);
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000);
    expect(request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toMatchObject({
      phase: 'running', runId: successor.idempotencyKey, continuationCount: 1,
    });
  } finally {
    adapter.goalContinuationCoordinator.clear();
    adapter.cleanupSessionTurn('session-1');
    vi.useRealTimers();
  }
});

test('retains an unknown automatic Goal run in Main and queries only its exact receipt', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  const goal = { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active', createdAt: 1, updatedAt: 1,
    tokenStart: 0, tokensUsed: 0, continuationTurns: 0 };
  store.getConfig = () => ({ maxGoalContinuationTurns: 25 });
  adapter.prepareSession = vi.fn().mockResolvedValue({ sessionKey: key, gatewaySessionId: 'native-current' });
  let waitSettled = false;
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'sessions.describe') return { session: { key, sessionId: 'native-current', goal } };
    if (method === 'agent') throw Object.assign(new Error('ACK timed out'), { code: 'CLIENT_TIMEOUT', requestSent: true });
    if (method === 'agent.wait') return { runId: params!.runId, status: waitSettled ? 'ok' : 'timeout' };
    throw new Error(method);
  });
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;
  const snapshot = await adapter.goalContinuationCoordinator.continue('session-1', key);
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('agent.wait', { runId: snapshot.runId, timeoutMs: 0 }));
  expect(adapter.activeTurns.get('session-1')).toMatchObject({ runId: snapshot.runId, gatewaySessionId: 'native-current' });
  expect(adapter.unknownSessionRuns.get('session-1')).toMatchObject({ runId: snapshot.runId });
  adapter.handleGatewayEvent({ event: 'sessions.changed', payload: {
    reason: 'runtime', sessionKey: key,
    session: { key, sessionId: 'native-current', lastRunId: snapshot.runId,
      hasActiveRun: false, status: 'done' },
  } });
  expect(adapter.activeTurns.get('session-1')?.runId).toBe(snapshot.runId);
  expect(adapter.unknownSessionRuns.get('session-1')?.runId).toBe(snapshot.runId);
  adapter.handleChatEvent({ sessionKey: key, sessionId: 'native-current', runId: snapshot.runId,
    state: 'final' });
  expect(adapter.activeTurns.get('session-1')?.runId).toBe(snapshot.runId);
  expect(adapter.unknownSessionRuns.get('session-1')?.runId).toBe(snapshot.runId);
  await adapter.reconcileDisconnectedTurn('session-1');
  goal.status = 'complete';
  waitSettled = true;
  await adapter.reconcileDisconnectedTurn('session-1');
  expect(adapter.activeTurns.has('session-1')).toBe(false);
  expect(adapter.unknownSessionRuns.has('session-1')).toBe(false);
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')?.phase).toBe('awaiting_confirmation');
  expect(request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
  adapter.cancelGoalRecovery();
  adapter.goalContinuationCoordinator.clear();
});


test('keeps cancellation pending while a continuation send is unconfirmed', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  const goal = { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active',
    createdAt: 1, updatedAt: 1, tokenStart: 0, tokensUsed: 0, continuationTurns: 0 };
  store.getConfig = () => ({ maxGoalContinuationTurns: 25 });
  adapter.prepareSession = vi.fn().mockResolvedValue({ sessionKey: key, gatewaySessionId: 'native-current' });
  adapter.abortSessionAndSubagents = vi.fn().mockResolvedValue(undefined);
  let confirmSend: (() => void) | undefined;
  let terminal = false;
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'sessions.describe') return { session: { key, sessionId: 'native-current', goal } };
    if (method === 'agent') {
      await new Promise<void>(resolve => { confirmSend = resolve; });
      return { runId: params!.idempotencyKey, status: 'accepted' };
    }
    if (method === 'agent.wait') return { runId: params!.runId, status: terminal ? 'ok' : 'timeout', ...(terminal ? { stopReason: 'aborted' } : {}) };
    if (method === 'sessions.abort') return { ok: true, status: 'no-active-run' };
    throw new Error(method);
  });
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;
  const continuing = adapter.goalContinuationCoordinator.continue('session-1', key);
  await vi.waitFor(() => expect(confirmSend).toBeDefined());
  const runId = adapter.activeTurns.get('session-1')!.runId;
  await expect(adapter.stopSession('session-1')).rejects.toThrow('unconfirmed');
  confirmSend!();
  await continuing;
  expect(adapter.unknownSessionRuns.get('session-1')).toMatchObject({ runId, cancelled: true });
  terminal = true;
  await adapter.reconcileDisconnectedTurn('session-1');
  expect(adapter.unknownSessionRuns.has('session-1')).toBe(false);
  expect(adapter.activeTurns.has('session-1')).toBe(false);
  expect(request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
  adapter.goalContinuationCoordinator.clear();
});

test('forwards the full native waiting and failure classification to Goal coordination', () => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const key = 'agent:main:justdo:session-1';
    adapter.rememberSessionKey('session-1', key);
    adapter.activeTurns.set('session-1', createSessionTurn({ gatewaySessionId: 'native-1' }));
    const handleLifecycle = vi.spyOn(adapter.goalContinuationCoordinator, 'handleLifecycle')
      .mockResolvedValue(undefined);
    adapter.handleAgentEvent('agent', {
      sessionKey: key, sessionId: 'native-1', runId: 'run-1', seq: 1, stream: 'lifecycle',
      data: { phase: 'end', executionSettled: true, yielded: true, livenessState: 'paused',
        stopReason: 'end_turn', status: 'timed_out', timeoutPhase: 'tool', aborted: false,
        error: 'Timed out while waiting' },
    });
    expect(handleLifecycle).toHaveBeenCalledWith(expect.objectContaining({
      yielded: true, livenessState: 'paused', stopReason: 'end_turn', status: 'timed_out',
      timeoutPhase: 'tool', error: 'Timed out while waiting', executionSettled: true,
    }));
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test('invalidates automatic decisions synchronously when a user turn starts preparing', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.on('error', () => {});
  let rejectPreparation!: (reason: Error) => void;
  adapter.sessionRpc.waitForModelUpdate = vi.fn(() => new Promise<void>((_resolve, reject) => {
    rejectPreparation = reject;
  }));
  const invalidate = vi.spyOn(adapter.goalContinuationCoordinator, 'invalidateForUserTurn');
  const starting = adapter.runTurn('session-1', 'New user direction', {});
  expect(invalidate).toHaveBeenCalledExactlyOnceWith('session-1');
  expect(adapter.pendingTurnStarts.has('session-1')).toBe(true);
  rejectPreparation(new Error('Preparation cancelled'));
  await expect(starting).rejects.toThrow('Preparation cancelled');
  adapter.goalContinuationCoordinator.clear();
});

test('coalesces child change notifications into Goal recovery without binding them as a main run', async () => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const recover = vi.spyOn(adapter, 'recoverActiveGoals').mockResolvedValue(undefined);
    adapter.gatewayClientGeneration = 7;
    adapter.goalContinuationCoordinator.restoreSnapshot({
      sessionId: 'session-1', goalId: activeRecoveryGoal.id, phase: 'waiting',
      continuationCount: 0, updatedAt: Date.now(),
    });
    for (let index = 0; index < 3; index++) {
      adapter.handleGatewayEvent({ event: 'sessions.changed', payload: {
        reason: 'runtime', sessionKey: 'agent:main:subagent:child-1',
        session: { key: 'agent:main:subagent:child-1', spawnedBy: 'agent:main:justdo:session-1' },
      } });
    }
    expect(adapter.activeTurns.size).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(recover).toHaveBeenCalledExactlyOnceWith(7, { sessionIds: ['session-1'] });
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test('does not rescan Goals for activity summaries and still recovers for catalog invalidation', async () => {
  vi.useFakeTimers();
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const recover = vi.spyOn(adapter, 'recoverActiveGoals').mockResolvedValue(undefined);
  adapter.gatewayClientGeneration = 7;
  const sessionKey = 'agent:main:justdo:session-1';

  for (let index = 0; index < 3; index++) {
    adapter.handleGatewayEvent({
      event: 'sessions.changed', payload: { reason: 'activity-summary', sessionKey },
    });
    await vi.advanceTimersByTimeAsync(2_000);
  }
  expect(recover).not.toHaveBeenCalled();

  adapter.handleGatewayEvent({ event: 'sessions.changed', payload: { reason: 'goal', sessionKey } });
  adapter.handleGatewayEvent({
    event: 'sessions.changed', payload: { reason: 'activity-summary', catalogChanged: true },
  });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(recover).toHaveBeenCalledExactlyOnceWith(7, {});
});

test.each(['ancestorSessions', 'ancestorSessionRefs'])('rechecks only the waiting root from native %s', async field => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const recover = vi.spyOn(adapter, 'recoverActiveGoals').mockResolvedValue(undefined);
    adapter.gatewayClientGeneration = 7;
    const rootKey = 'agent:main:justdo:session-1';
    const parentKey = 'agent:main:justdo:parent-2';
    const childKey = 'agent:main:subagent:child-1';
    adapter.rememberSessionKey('parent-2', parentKey);
    for (const sessionId of ['session-1', 'unrelated']) {
      adapter.goalContinuationCoordinator.restoreSnapshot({
        sessionId, goalId: `${sessionId}-goal`, phase: 'waiting', waitingReason: 'native-wake',
        continuationCount: 0, updatedAt: Date.now(),
      });
    }

    adapter.handleGatewayEvent({ event: 'sessions.changed', payload: {
      sessionKey: childKey, session: { key: childKey, spawnedBy: parentKey },
      [field]: [{ key: rootKey, sessionId: 'root-incarnation', agentId: 'main' }],
    } });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(recover).toHaveBeenCalledExactlyOnceWith(7, { sessionIds: ['session-1'] });
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test('a keyless native update inspects waiting Goals without a catalogue scan', async () => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const listSessions = vi.spyOn(store, 'listSessions');
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const request = vi.fn().mockResolvedValue({ session: null });
    adapter.gatewayClient = { request } as unknown as GatewayClientLike;
    adapter.gatewayClientGeneration = 7;
    adapter.goalContinuationCoordinator.restoreSnapshot({
      sessionId: 'session-1', goalId: activeRecoveryGoal.id, phase: 'waiting', waitingReason: 'native-wake',
      continuationCount: 0, updatedAt: Date.now(),
    });

    adapter.handleGatewayEvent({ event: 'sessions.changed', payload: { reason: 'update', agentId: 'main' } });
    await vi.advanceTimersByTimeAsync(2_000);

    expect(request).toHaveBeenCalledExactlyOnceWith('sessions.describe', { key: 'agent:main:justdo:session-1' });
    expect(listSessions).not.toHaveBeenCalled();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test('inspects only the affected Goal and never enumerates sessions for ordinary keyed changes', async () => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const listSessions = vi.spyOn(store, 'listSessions');
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const key = 'agent:main:justdo:session-1';
    let running = false;
    const request = vi.fn(async () => ({ session: {
      key, sessionId: 'native-1', lifecycleRevision: 'rev-1',
      goal: activeRecoveryGoal, hasActiveRun: true, status: running ? 'running' : 'queued',
      activeRunIds: running ? ['native-goal-run'] : [],
    } }));
    adapter.gatewayClient = { request } as unknown as GatewayClientLike;
    adapter.gatewayClientGeneration = 7;

    adapter.handleGatewayEvent({ event: 'sessions.changed', payload: { sessionKey: key, reason: 'runtime' } });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).not.toHaveBeenCalled();
    expect(listSessions).not.toHaveBeenCalled();
    sendToRenderer.mockClear();
    adapter.handleGatewayEvent({ event: 'sessions.changed', payload: {
      reason: 'runtime', sessionKey: key, session: { key }, goal: null,
    } });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).not.toHaveBeenCalled();
    expect(sendToRenderer).not.toHaveBeenCalledWith(SessionGoalIpc.Changed, { sessionId: 'session-1' });

    adapter.handleGatewayEvent({ event: 'sessions.changed', payload: { sessionKey: key, reason: 'goal' } });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledExactlyOnceWith('sessions.describe', { key });
    expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toBeNull();

    running = true;
    adapter.handleGatewayEvent({ event: 'sessions.changed', payload: { sessionKey: key, reason: 'goal' } });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(listSessions).not.toHaveBeenCalled();
    expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toMatchObject({
      goalId: activeRecoveryGoal.id, phase: 'running', runId: 'native-goal-run',
    });
    sendToRenderer.mockClear();
    adapter.handleGatewayEvent({ event: 'sessions.changed', payload: {
      reason: 'runtime', sessionKey: key, session: { key }, goal: null,
    } });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(sendToRenderer).toHaveBeenCalledWith(SessionGoalIpc.Changed, { sessionId: 'session-1' });
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test.each([false, true])('bounds a failed warm Goal lookup when the Goal is waiting for a native wake (%s)', async nativeWake => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    const request = vi.fn().mockRejectedValue(new Error('Native read unavailable'));
    adapter.gatewayClient = { request } as unknown as GatewayClientLike;
    adapter.gatewayClientGeneration = 7;
    const key = 'agent:main:justdo:session-1';

    if (nativeWake) {
      adapter.goalContinuationCoordinator.restoreSnapshot({
        sessionId: 'session-1', goalId: activeRecoveryGoal.id, phase: 'waiting', waitingReason: 'native-wake',
        continuationCount: 0, updatedAt: Date.now(),
      });
      const childKey = 'agent:main:subagent:child-1';
      adapter.handleGatewayEvent({ event: 'sessions.changed', payload: {
        reason: 'runtime', sessionKey: childKey, session: { key: childKey, spawnedBy: key },
      } });
    } else {
      adapter.handleGatewayEvent({ event: 'sessions.changed', payload: { reason: 'goal', sessionKey: key } });
    }
    await vi.advanceTimersByTimeAsync(30_000);

    expect(request.mock.calls).toEqual(Array.from({ length: nativeWake ? 2 : 1 }, () => ['sessions.describe', { key }]));
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test.each(['cleared', 'paused', 'changed-revision', 'no-row'])('retires a stale waiting Goal only on an exact native row (%s)', async state => {
  vi.useFakeTimers();
  const { store } = createEmptyStore();
  store.getConfig = () => ({ maxGoalContinuationTurns: 25 });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  try {
    const key = 'agent:main:justdo:session-1';
    const goal = { ...activeRecoveryGoal, schemaVersion: 1 as const, status: 'active' as const };
    const current = { key, sessionId: 'native-1', lifecycleRevision: 'rev-1', goal, goalContinuation: {
      predecessor: { runId: 'settled-parent', goalId: goal.id, sessionId: 'native-1',
        lifecycleRevision: 'rev-1', executionSettled: true, phase: 'end', yielded: true },
    } };
    let session: Record<string, unknown> | null = current;
    const request = vi.fn(async (method: string) => {
      if (method === 'sessions.describe') return { session };
      if (method === 'agent') throw Object.assign(new Error('Waiting for child handoff'), {
        gatewayCode: 'INVALID_REQUEST', details: { code: 'GOAL_CONTINUATION_DEFERRED', reason: 'native-handoff' },
      });
      throw new Error(method);
    });
    adapter.gatewayClient = { request } as unknown as GatewayClientLike;
    adapter.gatewayClientGeneration = 7;
    adapter.prepareSession = vi.fn().mockResolvedValue({ sessionKey: key, gatewaySessionId: 'native-1' });
    await adapter.goalContinuationCoordinator.reconcileNativeObservation('session-1', key, goal, current);
    const waiting = adapter.goalContinuationCoordinator.getSnapshot('session-1');
    expect(waiting).toMatchObject({ goalId: goal.id, phase: 'waiting', runId: 'settled-parent' });

    session = state === 'no-row' ? null : { ...current,
      lifecycleRevision: state === 'changed-revision' ? 'rev-2' : 'rev-1',
      goal: state === 'paused' ? { ...goal, status: 'paused' } : null,
    };
    await adapter.recoverActiveGoals(7, { sessionIds: ['session-1'] });

    const snapshot = adapter.goalContinuationCoordinator.getSnapshot('session-1');
    if (state === 'paused') expect(snapshot).toMatchObject({ goalId: goal.id, phase: 'stopped' });
    else if (state === 'cleared') expect(snapshot?.goalId).toBeUndefined();
    else expect(snapshot).toBe(waiting);
    expect(request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
  } finally {
    adapter.goalContinuationCoordinator.clear();
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test('recovers collector-only work from the exact native predecessor without fabricating a running parent', async () => {
  const { store } = createEmptyStore();
  store.getConfig = () => ({ maxGoalContinuationTurns: 25 });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.initialGatewayGoalRecoveryPending = false;
  const key = 'agent:main:justdo:session-1';
  let currentGoal = { ...activeRecoveryGoal };
  const described = () => ({ key, sessionId: 'native-1', lifecycleRevision: 'rev-1',
    goal: currentGoal, goalContinuation: {
      predecessor: { runId: 'settled-parent', goalId: currentGoal.id, sessionId: 'native-1',
        lifecycleRevision: 'rev-1', executionSettled: true, phase: 'end', yielded: true } } });
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'sessions.list') return { sessions: [{ ...described(),
      runId: 'settled-parent', hasActiveRun: false, hasActiveSubagentRun: true }] };
    if (method === 'sessions.describe') return { session: described() };
    if (method === 'agent') {
      currentGoal = { ...currentGoal, continuationTurns: currentGoal.continuationTurns + 1 };
      return { runId: params!.idempotencyKey, status: 'accepted', goalContinuation: {
        goalId: currentGoal.id, predecessorRunId: 'settled-parent',
        continuationTurns: currentGoal.continuationTurns, acceptedAt: Date.now() } };
    }
    throw new Error(method);
  });
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;
  adapter.gatewayClientGeneration = 4;
  adapter.prepareSession = vi.fn().mockResolvedValue({ sessionKey: key, gatewaySessionId: 'native-1' });
  const restoreRunning = vi.spyOn(adapter.goalContinuationCoordinator, 'restoreRunning');

  await adapter.recoverActiveGoals(4);
  await adapter.recoverActiveGoals(4);

  expect(restoreRunning).not.toHaveBeenCalled();
  expect(request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
  expect(request).toHaveBeenCalledWith('agent', expect.objectContaining({
    goalContinuation: { goalId: currentGoal.id, predecessorRunId: 'settled-parent',
      maxAutomaticContinuations: 25, automatic: true },
  }));
  const activeRun = adapter.activeTurns.get('session-1')!.runId;
  expect(activeRun).not.toBe('settled-parent');
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toMatchObject({
    runId: activeRun, phase: 'running', continuationCount: 1,
  });
  adapter.goalContinuationCoordinator.clear();
});

test('drops an old recovery scan after a user decision even after user preparation has finished', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  let releaseList!: (value: unknown) => void;
  const request = vi.fn(() => new Promise(resolve => { releaseList = resolve; }));
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;
  adapter.gatewayClientGeneration = 4;
  const recovering = adapter.recoverActiveGoals(4);
  await vi.waitFor(() => expect(releaseList).toBeDefined());
  adapter.goalContinuationCoordinator.invalidateForUserTurn('session-1');
  releaseList({ sessions: [{ key: 'agent:main:justdo:session-1',
    hasActiveRun: true, runId: 'old-root', goal: activeRecoveryGoal }] });
  await recovering;
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toBeNull();
  adapter.goalContinuationCoordinator.clear();
});

test('rechecks a native change that arrives while the previous scoped recovery is still reading', async () => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    let releaseRead!: (value: unknown) => void;
    let reads = 0;
    adapter.gatewayClient = { request: vi.fn(async method => {
      if (method !== 'sessions.describe') throw new Error(method);
      reads += 1;
      if (reads === 1) return await new Promise(resolve => { releaseRead = resolve; });
      return { session: null };
    }) } as unknown as GatewayClientLike;
    adapter.gatewayClientGeneration = 4;
    adapter.goalContinuationCoordinator.restoreSnapshot({
      sessionId: 'session-1', goalId: activeRecoveryGoal.id, phase: 'waiting',
      continuationCount: 0, updatedAt: Date.now(),
    });
    const first = adapter.recoverActiveGoals(4, { sessionIds: ['session-1'] });
    await vi.advanceTimersByTimeAsync(0);
    expect(releaseRead).toBeDefined();
    adapter.handleGatewayEvent({ event: 'sessions.changed', payload: {
      sessionKey: 'agent:main:subagent:collector-1', reason: 'runtime',
    } });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reads).toBe(1);
    releaseRead({ session: null });
    await first;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reads).toBe(2);
    adapter.cancelGoalRecovery();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test('preserves the Stop latch while recovery still observes the parent running', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  adapter.gatewayClientGeneration = 4;
  adapter.gatewayClient = { request: vi.fn(async method => method === 'sessions.list'
    ? { sessions: [{ key, hasActiveRun: true, runId: 'run-1', goal: activeRecoveryGoal }] }
    : { session: { key, sessionId: 'native-1', goal: activeRecoveryGoal } }) } as unknown as GatewayClientLike;
  adapter.rememberSessionKey('session-1', key);
  adapter.activeTurns.set('session-1', createSessionTurn({ gatewaySessionId: 'native-1' }));
  adapter.goalContinuationCoordinator.restoreSnapshot({
    sessionId: 'session-1', goalId: 'goal-1', phase: 'waiting', waitingReason: 'native-wake',
    continuationCount: 0, updatedAt: 1,
  });
  let confirmAbort!: () => void;
  adapter.abortSessionAndSubagents = vi.fn(() => new Promise<void>(resolve => { confirmAbort = resolve; }));
  const restoreRunning = vi.spyOn(adapter.goalContinuationCoordinator, 'restoreRunning');
  const stopping = adapter.stopSession('session-1');
  await vi.waitFor(() => expect(confirmAbort).toBeDefined());
  await adapter.recoverActiveGoals(4);
  expect(restoreRunning).not.toHaveBeenCalled();
  confirmAbort();
  await stopping;
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')?.phase).toBe('stopped');
  adapter.goalContinuationCoordinator.clear();
});

test('keeps the initial app cutoff when an event starts recovery without options', async () => {
  vi.useFakeTimers();
  try {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, { getAppStartedAtMs: () => 200 });
    const key = 'agent:main:justdo:session-1';
    const oldGoal = { ...activeRecoveryGoal, createdAt: 100 };
    const nativeSession = { key, sessionId: 'native-1', lifecycleRevision: 'rev-1', goal: oldGoal,
      goalContinuation: { predecessor: {
        goalId: oldGoal.id, runId: 'settled-parent', sessionId: 'native-1',
        lifecycleRevision: 'rev-1', executionSettled: true, phase: 'end', yielded: false,
      } } };
    const request = vi.fn(async method => method === 'sessions.list'
      ? { sessions: [nativeSession] } : { session: nativeSession });
    adapter.gatewayClient = { request } as unknown as GatewayClientLike;
    adapter.gatewayClientGeneration = 4;
    adapter.handleGatewayEvent({ event: 'sessions.changed', payload: { sessionKey: key, reason: 'goal' } });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')?.phase).toBe('stopped');
    expect(request).toHaveBeenCalledWith('sessions.describe', { key });
    expect(request.mock.calls.every(([method]) => method === 'sessions.describe')).toBe(true);
    expect(adapter.initialGatewayGoalRecoveryPending).toBe(true);
    await adapter.recoverActiveGoals(4);
    expect(adapter.initialGatewayGoalRecoveryPending).toBe(false);
    adapter.cancelGoalRecovery();
    adapter.goalContinuationCoordinator.clear();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test('converges a yielded exact wait receipt from unknown Goal admission to Waiting', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn(async () => ({ runId: 'yielded-run', status: 'ok', yielded: true }));
  adapter.gatewayClient = { request } as unknown as GatewayClientLike;
  adapter.registerUnknownSessionRun('session-1', 'yielded-run');
  adapter.goalContinuationCoordinator.restoreSnapshot({ sessionId: 'session-1', goalId: 'goal-1',
    runId: 'yielded-run', phase: 'running', continuationCount: 4, identityPending: true, updatedAt: 1 });
  await adapter.reconcileDisconnectedTurn('session-1');
  expect(adapter.unknownSessionRuns.has('session-1')).toBe(false);
  expect(adapter.activeTurns.has('session-1')).toBe(false);
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toMatchObject({
    runId: 'yielded-run', phase: 'waiting', waitingReason: 'native-wake', continuationCount: 4,
  });
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')?.identityPending).not.toBe(true);
  adapter.cancelGoalRecovery();
  adapter.goalContinuationCoordinator.clear();
});

test.each([undefined, 'generation-current'])('binds a first native Goal event with generation %s before applying its lifecycle state', lifecycleGeneration => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  adapter.rememberSessionKey('session-1', key);
  adapter.activeTurns.set('session-1', createSessionTurn({ gatewaySessionId: null,
    lifecycleGeneration: null, lastAgentSeq: -1, status: 'running' }));
  adapter.handleAgentEvent('agent', { sessionKey: key, sessionId: 'native-current',
    lifecycleGeneration, runId: 'run-1', seq: 1,
    stream: 'lifecycle', data: { phase: 'start' } });
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toMatchObject({ phase: 'running', runId: 'run-1' });
  expect(adapter.activeTurns.get('session-1')).toMatchObject({ gatewaySessionId: 'native-current', lastAgentSeq: 1 });
  adapter.goalContinuationCoordinator.clear();
});


test('does not infer Goal run ownership from a provisional run prefix', () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const key = 'agent:main:justdo:session-1';
  const runId = 'justdo-1700000000000-prepared';
  adapter.rememberSessionKey('session-1', key);
  adapter.activeTurns.set('session-1', createSessionTurn({ runId, knownRunIds: new Set([runId]),
    gatewaySessionId: 'native-current', lifecycleGeneration: 'generation-current', lastAgentSeq: 0, status: 'running' }));
  adapter.goalContinuationCoordinator.restoreRunning('session-1', 'goal-1', runId);
  const event = { sessionKey: key, sessionId: 'native-current', lifecycleGeneration: 'generation-current', runId: 'unowned-run' };
  adapter.handleAgentEvent('agent', { ...event, seq: 1, stream: 'lifecycle', data: { phase: 'start' } });
  adapter.handleChatEvent({ ...event, state: 'final' });
  expect(adapter.activeTurns.get('session-1')?.runId).toBe(runId);
  expect(adapter.goalContinuationCoordinator.getSnapshot('session-1')).toMatchObject({ phase: 'running', runId });
  adapter.goalContinuationCoordinator.clear();
});
