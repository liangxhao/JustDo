import { setTimeout as retryDelay } from 'node:timers/promises';

import { createHash } from 'crypto';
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

vi.mock('node:timers/promises', async importOriginal => {
  const timers = await importOriginal<typeof import('node:timers/promises')>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});

import { createDefaultAgentRuntimeSettings } from '../../../shared/agents/agentRuntimeSettings';
import { AutomaticErrorRetryPhase } from '../../../shared/cowork/automaticErrorRetry';
import { AskUserQuestionGateway } from '../../../shared/cowork/interactions/askUserQuestion';
import { CoworkPlanHandoffState } from '../../../shared/cowork/interactions/planHandoff';
import type { BeginSessionRunInput, SessionRunState, SessionRunTiming } from '../../../shared/cowork/sessionRun';
import { PRODUCT_NAME_LOWERCASE } from '../../../shared/productMetadata';
import type { GatewayClientLike, SessionTurn } from '../gateway/types';
import type { AutomaticErrorRetryHost } from './automaticErrorRetry/host';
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
      getSessionExecutionBinding: () => null,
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

type SessionPreparationInternals = {
  gatewayClient: GatewayClientLike | null;
  ensureGatewayClientReady: () => Promise<void>;
};

const getSessionPreparationInternals = (
  adapter: OpenClawRuntimeAdapter,
): SessionPreparationInternals => adapter as unknown as SessionPreparationInternals;

test('unfinished branch records cannot create an empty target through prepare, model or Plan changes', async () => {
  const { store, session } = createEmptyStore();
  Object.assign(session, { branchCreationPending: true });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = getSessionPreparationInternals(adapter);
  const request = vi.fn();
  internals.gatewayClient = { request } as unknown as GatewayClientLike;
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  await expect(adapter.prepareSession(session.id)).rejects.toThrow();
  await expect(adapter.setPlanMode(session.id, true)).rejects.toThrow();
  await expect(adapter.patchSessionModel(session.id, 'provider/model')).resolves.toMatchObject({
    ok: false,
  });
  expect(request).not.toHaveBeenCalled();
  expect(internals.ensureGatewayClientReady).not.toHaveBeenCalled();
});

test('retains the workspace preparation fence until every in-flight native create has settled', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = getSessionPreparationInternals(adapter);
  const pending: Array<{ resolve(value: unknown): void; reject(error: Error): void }> = [];
  const request = vi.fn((method: string) => method === 'sessions.describe'
    ? Promise.resolve({ session: null })
    : new Promise((resolve, reject) => pending.push({ resolve, reject })));
  internals.gatewayClient = { request } as unknown as GatewayClientLike;
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  expect(adapter.hasActiveSessions()).toBe(false);
  const first = adapter.prepareSession(session.id);
  const second = adapter.prepareSession(session.id).catch(error => error);
  expect(adapter.isSessionPreparing(session.id)).toBe(true);
  expect(adapter.hasActiveSessions()).toBe(true);
  expect(adapter.isSessionPreparing('another-session')).toBe(false);
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[0].resolve(createPreparedSessionReceipt());
  await first;
  expect(adapter.isSessionPreparing(session.id)).toBe(true);
  expect(adapter.hasActiveSessions()).toBe(true);
  pending[1].reject(new Error('native preparation failed'));
  await expect(second).resolves.toBeInstanceOf(Error);
  expect(adapter.isSessionPreparing(session.id)).toBe(false);
  expect(adapter.hasActiveSessions()).toBe(false);
  expect(adapter.hasUnconfirmedSessionPreparation(session.id)).toBe(false);
});

test('keeps an unknown native workspace mutation fenced across reconnection until its process is replaced', async () => {
  const { store, session } = createEmptyStore();
  let processGeneration = 1;
  const adapter = new OpenClawRuntimeAdapter(store, {
    getGatewayProcessGeneration: () => processGeneration,
  });
  const internals = getSessionPreparationInternals(adapter);
  const timeout = Object.assign(new Error('request timeout: sessions.create'), {
    code: 'CLIENT_TIMEOUT', requestSent: true,
  });
  const request = vi.fn((method: string) => method === 'sessions.describe'
    ? Promise.resolve({ session: null }) : Promise.reject(timeout));
  internals.gatewayClient = { request } as unknown as GatewayClientLike;
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  await expect(adapter.prepareSession(session.id)).rejects.toBe(timeout);
  expect(adapter.isSessionPreparing(session.id)).toBe(false);
  expect(adapter.hasUnconfirmedSessionPreparation(session.id)).toBe(true);
  internals.gatewayClient = { request } as unknown as GatewayClientLike;
  expect(adapter.hasUnconfirmedSessionPreparation(session.id)).toBe(true);
  processGeneration++;
  expect(adapter.hasUnconfirmedSessionPreparation(session.id)).toBe(false);
});

const createAskUserRequest = () => ({
  requestId: 'ask_0123456789abcdef',
  questions: [
    {
      id: 'deploy_target',
      header: 'Deploy',
      question: 'Where should this be deployed?',
      options: [
        { id: 'staging', label: 'Staging' },
        { id: 'production', label: 'Production' },
      ],
      allowOther: true,
    },
  ],
  sessionKey: 'agent:main:justdo:session-1',
  waitPolicy: { mode: 'required' as const },
});

const createPlanModeRequest = () => ({
  requestId: 'plan_0123456789abcdef',
  sessionKey: 'agent:main:justdo:session-1',
  title: 'Implementation plan',
  plan: '1. Inspect\n2. Implement\n3. Verify',
});

const createApprovedPlanArtifactStore = (
  verifiedMarkdown = '1. Inspect\n2. Implement\n3. Verify',
) => ({
  publish: vi.fn(
    (input: { workspaceRoot: string; sessionId: string; planId: string; markdown: string }) => ({
      sessionId: input.sessionId,
      planId: input.planId,
      workspaceRoot: input.workspaceRoot,
      relativePath: `.${PRODUCT_NAME_LOWERCASE}/plans/${input.sessionId}/${input.planId}.md`,
      sha256: createHash('sha256').update(input.markdown.replace(/\r\n?/g, '\n')).digest('hex'),
      byteLength: Buffer.byteLength(input.markdown),
    }),
  ),
  readVerified: vi.fn(() => verifiedMarkdown),
});

const seedPresentedPlan = (
  adapter: OpenClawRuntimeAdapter,
  request: ReturnType<typeof createPlanModeRequest>,
) => {
  const internals = adapter as unknown as {
    persistAndVerifyPresentedPlan: (sessionId: string, request: unknown) => unknown;
    pendingPlanModeRequests: Map<string, unknown>;
  };
  internals.persistAndVerifyPresentedPlan('session-1', request);
  internals.pendingPlanModeRequests.set(request.requestId, request);
};

test('recovers an admitted same-session implementation without resetting its active run', async () => {
  const { store, planHandoffs } = createEmptyStore();
  const artifactStore = createApprovedPlanArtifactStore();
  const adapter = new OpenClawRuntimeAdapter(store, {}, undefined, artifactStore);
  const planRequest = createPlanModeRequest();
  seedPresentedPlan(adapter, planRequest);
  store.transitionPlanHandoff({
    planId: planRequest.requestId,
    expectedState: CoworkPlanHandoffState.Presented,
    nextState: CoworkPlanHandoffState.Dispatching,
    implementationSessionKey: planRequest.sessionKey,
    transitionedAt: Date.now(),
  });

  const implementationClientTurnId = `justdo-plan-implementation-${planRequest.requestId}`;
  const activeTurns = (adapter as unknown as { activeTurns: Map<string, SessionTurn> }).activeTurns;
  activeTurns.set(
    'session-1',
    createSessionTurn({
      runId: 'implementation-run-1',
      knownRunIds: new Set([implementationClientTurnId, 'implementation-run-1']),
    }),
  );
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.describe') {
      return { session: { sessionId: 'gateway-session-1' } };
    }
    throw new Error(`Unexpected method: ${method}`);
  });
  const internals = getSessionPreparationInternals(adapter);
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);

  await expect(
    adapter.resolveAskUserInteraction(planRequest.requestId, {
      behavior: 'plan',
      decision: 'implement',
    }),
  ).resolves.toEqual({ sessionId: 'session-1' });

  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('sessions.describe', { key: planRequest.sessionKey });
  expect(planHandoffs.get(planRequest.requestId)).toMatchObject({
    state: CoworkPlanHandoffState.Resolved,
    implementationSessionKey: planRequest.sessionKey,
    implementationGatewaySessionId: 'gateway-session-1',
    implementationRunId: 'implementation-run-1',
  });
});

test('rejects an implementation session that did not persist the inherited model', () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as {
    assertPreparedSessionEntry: (
      entry: Record<string, unknown>,
      permissionMode: string,
      workspaceRoot: string,
      expectedModelRef: string,
    ) => void;
  };

  expect(() =>
    internals.assertPreparedSessionEntry(
      {
        permissionMode: 'full',
        sessionRoot: process.cwd(),
        providerOverride: 'anthropic',
        modelOverride: 'claude-sonnet-4',
      },
      'full',
      process.cwd(),
      'openai/gpt-5',
    ),
  ).toThrow('did not persist the requested session model');
});

test('does not authorize requests returned by a stale Gateway reconciliation', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const pendingRequest = createAskUserRequest();
  let resolveList!: (value: unknown) => void;
  const oldClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request: vi.fn(
      () =>
        new Promise<unknown>(resolve => {
          resolveList = resolve;
        }),
    ),
  };
  const newClient = { start: vi.fn(), stop: vi.fn(), request: vi.fn() };
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    reconcilePendingAskUserInteractions: (generation: number) => Promise<void>;
  };
  internals.gatewayClient = oldClient;
  internals.gatewayClientGeneration = 1;

  const reconciliation = internals.reconcilePendingAskUserInteractions(1);
  internals.gatewayClient = newClient;
  internals.gatewayClientGeneration = 2;
  resolveList({ requests: [pendingRequest] });
  await reconciliation;

  await expect(
    adapter.resolveAskUserInteraction(pendingRequest.requestId, { behavior: 'cancel' }),
  ).rejects.toThrow('not an active JustDo ask_user_question interaction');
  expect(newClient.request).not.toHaveBeenCalled();
});

test('rejects forged answers before calling the extension resolve RPC', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const question = createAskUserRequest();
  const pendingRequest = {
    ...question,
    createdAt: Date.now(),
    source: {
      sessionKey: question.sessionKey,
      nativeSessionId: 'native-question-session',
      lifecycleRevision: 'question-revision',
      runId: 'question-run',
      toolCallId: 'question-call',
      agentId: 'main',
    },
  };
  const request = vi.fn();
  const internals = getSessionPreparationInternals(adapter);
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  adapter.handleGatewayEvent({
    event: AskUserQuestionGateway.REQUESTED_EVENT,
    payload: pendingRequest,
  });

  await expect(
    adapter.resolveAskUserInteraction(pendingRequest.requestId, {
      behavior: 'submit',
      answers: { deploy_target: { selected: ['forged'] } },
    }),
  ).rejects.toThrow('do not match the pending question');
  expect(request).not.toHaveBeenCalled();
});

test.each([
  { prompt: 'describe this page', interpretSlashCommands: false, suppress: false },
  { prompt: '/stop', interpretSlashCommands: false, suppress: true },
  { prompt: '/goal Review this page', interpretSlashCommands: false, suppress: true },
  { prompt: '/config', interpretSlashCommands: undefined, suppress: true },
  { prompt: '/usr/local/bin', interpretSlashCommands: undefined, suppress: true },
])('sends ordinary input with browser context ($prompt)', async ({ prompt, interpretSlashCommands, suppress }) => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn(async (method: string, _params?: Record<string, unknown>) => {
    if (method === 'chat.send') return { runId: 'gateway-run-1' };
    throw new Error(`Unexpected method: ${method}`);
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
    resolveTurn: (sessionId: string) => void;
    cleanupSessionTurn: (sessionId: string) => void;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  internals.prepareSession = vi.fn().mockResolvedValue({
    sessionKey: 'agent:main:justdo:session-1',
    gatewaySessionId: 'gateway-session-1',
  });

  const accepted = vi.fn();
  const running = adapter.startSession(session.id, prompt, {
    agentId: 'main',
    interpretSlashCommands,
    untrustedContext: '# Chrome tabs:\n- Current title: "Example"',
    onAccepted: accepted,
  });
  await vi.waitFor(() => expect(accepted).toHaveBeenCalledOnce());

  const sent = request.mock.calls.find(([method]) => method === 'chat.send')?.[1];
  expect(sent).toMatchObject({
    message: prompt,
    justdoUntrustedContext: '# Chrome tabs:\n- Current title: "Example"',
    timeoutMs: 0,
  });
  if (suppress) expect(sent).toHaveProperty('suppressCommandInterpretation', true);
  else expect(sent).not.toHaveProperty('suppressCommandInterpretation');
  expect(sent).not.toHaveProperty('intent');

  internals.resolveTurn(session.id);
  await running;
  internals.cleanupSessionTurn(session.id);
});

test('sends image-only turns without inventing user text', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn(async (method: string) => {
    if (method === 'chat.send') return { runId: 'gateway-run-1' };
    throw new Error(`Unexpected method: ${method}`);
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
    resolveTurn: (sessionId: string) => void;
    cleanupSessionTurn: (sessionId: string) => void;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  internals.prepareSession = vi.fn().mockResolvedValue({
    sessionKey: 'agent:main:justdo:session-1',
    gatewaySessionId: 'gateway-session-1',
  });

  const running = adapter.startSession(session.id, '', {
    agentId: 'main',
    attachments: [{ name: 'image.png', mimeType: 'image/png', base64Data: 'aGVsbG8=' }],
  });
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('chat.send', expect.anything()));

  expect(request).toHaveBeenCalledWith(
    'chat.send',
    expect.objectContaining({
      message: '',
      attachments: [
        { type: 'image', fileName: 'image.png', mimeType: 'image/png', content: 'aGVsbG8=' },
      ],
    }),
  );

  internals.resolveTurn(session.id);
  await running;
  internals.cleanupSessionTurn(session.id);
});

test('binds a new session receipt to the Gateway acknowledged root run', async () => {
  const { store, session } = createEmptyStore();
  const timing = {
    id: 'timing-1',
    sessionId: session.id,
    clientTurnId: 'client-turn-1',
    rootRunId: 'client-turn-1',
    startedAt: 1_000,
    state: 'running' as const,
  };
  const bindSessionRunRootRun = vi.fn().mockReturnValue({
    ...timing,
    rootRunId: 'gateway-run-1',
  });
  Object.assign(store, {
    getSessionRunByClientTurnId: vi.fn().mockReturnValue(timing),
    bindSessionRunRootRun,
  });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn().mockResolvedValue({ runId: 'gateway-run-1' });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    ensureGatewayClientReady: () => Promise<void>;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
    runTurn: (
      sessionId: string,
      prompt: string,
      options: { clientTurnId: string },
    ) => Promise<void>;
    resolveTurn: (sessionId: string) => void;
    cleanupSessionTurn: (sessionId: string) => void;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  internals.prepareSession = vi.fn().mockResolvedValue({
    sessionKey: 'agent:main:justdo:session-1',
    gatewaySessionId: 'gateway-session-1',
  });

  const running = internals.runTurn(session.id, 'hello', {
    clientTurnId: 'client-turn-1',
  });
  await vi.waitFor(() => {
    expect(bindSessionRunRootRun).toHaveBeenCalledWith('timing-1', 'gateway-run-1');
  });
  internals.resolveTurn(session.id);
  await running;
  internals.cleanupSessionTurn(session.id);
});

test('cleans a pending turn without leaking a rejection when chat.send fails', async () => {
  const { store, session } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.on('error', vi.fn());
  const request = vi.fn((method: string) => {
    if (method === 'chat.send') return Promise.reject(new Error('send failed'));
    return Promise.resolve({});
  });
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    pendingTurns: Map<string, unknown>;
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

  await expect(internals.runTurn(session.id, 'hello', {})).rejects.toThrow('send failed');

  expect(internals.pendingTurns.has(session.id)).toBe(false);
  expect(internals.activeTurns.has(session.id)).toBe(false);
});

test('reports preparation failures before an active turn is created', async () => {
  const { store, session } = createEmptyStore();
  const updateSession = vi.fn((_sessionId: string, updates: Record<string, unknown>) => {
    Object.assign(session, updates);
  });
  Object.assign(store, { updateSession });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const error = vi.fn();
  adapter.on('error', error);
  (
    adapter as unknown as {
      sessionRpc: { waitForModelUpdate: () => Promise<void> };
    }
  ).sessionRpc = {
    waitForModelUpdate: vi.fn().mockRejectedValue(new Error('model update failed')),
  };

  await expect(adapter.startSession(session.id, 'hello')).rejects.toThrow('model update failed');

  expect(updateSession).toHaveBeenCalledWith(session.id, { status: 'error' });
  expect(error).toHaveBeenCalledWith(session.id, 'model update failed');
  expect(adapter.isSessionActive(session.id)).toBe(false);
});

test.each(['same', '/goal Review the project', '/compact', '/restart', 'runtime', 'executionMode', 'assistant', 'owner', 'owner-runtime'])('pins the external native SID and rejects a changed policy before dispatch (%s)', async changed => {
  const { store, session } = createEmptyStore();
  const key = 'agent:main:justdo:session-1';
  const selection = { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } };
  const binding = { revision: 3, state: 'confirmed', selection, expectedSessionKey: key,
    requiredPolicyOwnerId: changed.startsWith('owner') ? 'fixture-policy' : undefined,
    preparedModelRef: 'acp-claude/Vendor/Model', nativeBinding: {
      sessionId: 'gateway-session-1', lifecycleRevision: 'incarnation-1',
    } };
  Object.assign(session, { executionSelection: selection });
  const assistant = { enabled: true };
  Object.assign(store, { getSessionExecutionBinding: () => binding, getAgent: () => assistant });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.on('error', vi.fn());
  const entry = { key, sessionId: 'gateway-session-1', lifecycleRevision: 'incarnation-1',
    agentRuntime: { id: 'acp-claude', source: 'session-key' }, modelProvider: 'acp-claude', model: 'Vendor/Model',
    permissionMode: 'full', sessionRoot: session.cwd };
  let ownerAvailable = changed === 'owner-runtime';
  const request = vi.fn(async (method: string, _params?: Record<string, unknown>) => {
    if (method === 'sessions.describe') return { session: entry };
    if (method === 'runtimeServices.sessionPolicyOwner') {
      if (changed === 'owner-runtime') entry.agentRuntime.id = 'openclaw';
      return ownerAvailable ? { state: 'active', generation: 2, receipt: { version: 1, id: 'policy-receipt', generation: 2,
        sessionKey: key, sessionId: entry.sessionId, lifecycleRevision: entry.lifecycleRevision,
        owner: { pluginId: 'fixture-policy', registrationId: 'fresh-owner', providerScope: 'fresh-scope' } } }
      : { state: 'unmanaged', generation: 0 };
    }
    if (method === 'chat.send') throw new Error('send boundary reached');
    return {};
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request } as unknown as GatewayClientLike;
  internals.prepareSession = vi.fn().mockResolvedValue({ sessionKey: key, gatewaySessionId: entry.sessionId });
  const literalSlash = changed.startsWith('/');
  const reachesSend = changed === 'same' || literalSlash;
  const prompt = literalSlash ? changed : 'continue';
  await expect(adapter.startSession(session.id, prompt, {
    ...(literalSlash ? {
      attachments: [{ name: 'notes.txt', mimeType: 'text/plain', base64Data: 'bm90ZXM=' }],
      untrustedContext: 'Browser context',
    } : {}),
    beforeNativeSend: async () => {
      if (changed === 'runtime') entry.agentRuntime.id = 'openclaw';
      if (changed === 'executionMode') Object.assign(session, { executionMode: 'sandbox' });
      if (changed === 'assistant') assistant.enabled = false;
    },
  })).rejects.toThrow(reachesSend ? 'send boundary reached' : changed === 'owner'
    ? /权限保护|agentExecutionPolicyOwnerUnavailable/ : /运行时身份|agentExecutionBindingConflict/);
  const sent = request.mock.calls.filter(([method]) => method === 'chat.send');
  expect(sent).toHaveLength(reachesSend ? 1 : 0);
  if (reachesSend) expect(sent[0][1]).toMatchObject({
    sessionKey: key, sessionId: 'gateway-session-1',
  });
  if (literalSlash) {
    expect(sent[0][1]).toMatchObject({
      message: prompt,
      suppressCommandInterpretation: true,
      timeoutMs: 0,
      attachments: [{ type: 'file', fileName: 'notes.txt', mimeType: 'text/plain', content: 'bm90ZXM=' }],
      justdoUntrustedContext: 'Browser context',
    });
    expect(sent[0][1]).not.toHaveProperty('intent');
  }
  if (changed === 'same') expect(sent[0][1]).not.toHaveProperty('suppressCommandInterpretation');
  if (changed === 'owner') {
    // Reconciliation alone does not replay rejected input. A new explicit send
    // observes the fresh owner and reaches the original native send boundary.
    ownerAvailable = true;
    expect(request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(0);
    await expect(adapter.startSession(session.id, 'new explicit input'))
      .rejects.toThrow('send boundary reached');
    expect(request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(1);
  }
});

test.each(['same', 'runtime', 'permission', 'binding'])('rechecks fixed execution after the final native admission read (%s)', async changed => {
  const { store, session } = createEmptyStore();
  const key = 'agent:main:justdo:session-1';
  const selection = { runtimeId: 'acp-claude', model: { kind: 'native', id: 'sonnet' } };
  const binding = { revision: 3, state: 'confirmed', selection, expectedSessionKey: key,
    preparedModelRef: 'acp-claude/sonnet', nativeBinding: {
      sessionId: 'gateway-session-1', lifecycleRevision: 'incarnation-1',
    } };
  Object.assign(session, { executionSelection: selection });
  let revision = binding.revision;
  Object.assign(store, { getSessionExecutionBinding: () => ({ ...binding, revision }), getAgent: () => ({ enabled: true }) });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.on('error', vi.fn());
  let reads = 0;
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.describe') {
      reads++;
      if (changed === 'binding') revision++;
      return { session: { key, sessionId: 'gateway-session-1', lifecycleRevision: 'incarnation-1',
        agentRuntime: { id: changed === 'runtime' ? 'openclaw' : 'acp-claude', source: 'session-key' },
        modelProvider: 'acp-claude', model: 'sonnet', sessionRoot: session.cwd,
        permissionMode: changed === 'permission' ? 'guarded' : 'full' } };
    }
    if (method === 'chat.send') throw new Error('Native send boundary reached');
    return {};
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike;
    prepareSession: () => Promise<{ sessionKey: string; gatewaySessionId: string }>;
    runTurn: (id: string, prompt: string, options: { finalSyncAdmission: () => void }) => Promise<void>;
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request } as unknown as GatewayClientLike;
  internals.prepareSession = vi.fn().mockResolvedValue({ sessionKey: key, gatewaySessionId: 'gateway-session-1' });
  const admission = vi.fn();
  const result = internals.runTurn(session.id, 'continue', { finalSyncAdmission: admission });
  if (changed === 'same') await expect(result).rejects.toThrow('Native send boundary reached');
  else await expect(result).rejects.toMatchObject({ requestSent: false });
  expect(reads).toBe(1);
  expect(admission).toHaveBeenCalledTimes(changed === 'same' ? 1 : 0);
  expect(request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(changed === 'same' ? 1 : 0);
});

test('recovers a managed session ID when the in-memory session-key mapping is missing', () => {
  const { store } = createEmptyStore();
  const getSession = vi.spyOn(store, 'getSession');
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as {
    sessionIdBySessionKey: Map<string, string>;
    resolveSessionIdBySessionKey: (sessionKey: string) => string | null;
  };
  const sessionKey = 'agent:main:justdo:session-1';

  expect(internals.sessionIdBySessionKey.size).toBe(0);
  expect(internals.resolveSessionIdBySessionKey(sessionKey)).toBe('session-1');
  expect(internals.sessionIdBySessionKey.get(sessionKey)).toBe('session-1');
  expect(getSession).toHaveBeenCalledWith('session-1');

  getSession.mockClear();
  expect(internals.resolveSessionIdBySessionKey(sessionKey)).toBe('session-1');
  expect(getSession).not.toHaveBeenCalled();

  expect(internals.resolveSessionIdBySessionKey('agent:main:justdo:missing')).toBeNull();
  expect(internals.resolveSessionIdBySessionKey('agent:other:justdo:session-1')).toBeNull();
});

test('recovers a native worktree binding before first preparation and after cache loss', () => {
  const { store, session } = createEmptyStore();
  const key = 'agent:main:subagent:child';
  const nativeSession = { ...session, nativeSessionKey: key };
  const getSessionByNativeKey = vi.fn((candidate: string) =>
    candidate === key ? nativeSession : null,
  );
  const adapter = new OpenClawRuntimeAdapter({ ...store, getSessionByNativeKey }, {});
  const internals = adapter as unknown as {
    sessionIdBySessionKey: Map<string, string>;
    resolveSessionIdBySessionKey: (sessionKey: string) => string | null;
  };

  expect(internals.resolveSessionIdBySessionKey(key)).toBe(session.id);
  expect(adapter.resolveDiagnosticSession('native-run', key)).toBe(session.id);
  internals.sessionIdBySessionKey.clear();
  expect(internals.resolveSessionIdBySessionKey(key)).toBe(session.id);
  expect(internals.resolveSessionIdBySessionKey('agent:other:subagent:child')).toBeNull();
  expect(getSessionByNativeKey).toHaveBeenCalledWith(key);
});

test('does not recover a persisted native key bound to a different agent', () => {
  const { store, session } = createEmptyStore();
  const key = 'agent:other:subagent:child';
  const adapter = new OpenClawRuntimeAdapter(
    {
      ...store,
      getSessionByNativeKey: () => ({ ...session, nativeSessionKey: key }),
    },
    {},
  );
  expect(adapter.resolveDiagnosticSession('native-run', key)).toBeNull();
});

test('keeps a managed parent turn alive during an incremental-join refill gap', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const turn = createSessionTurn();
  const collectRunningSubagentSessionKeys = vi.fn().mockResolvedValue([]);
  const startTurnTimeoutWatchdog = vi.fn();
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    gatewayClient: GatewayClientLike | null;
    collectRunningSubagentSessionKeys: typeof collectRunningSubagentSessionKeys;
    startTurnTimeoutWatchdog: typeof startTurnTimeoutWatchdog;
    handleTurnTimeoutWatchdog: (sessionId: string, turn: SessionTurn) => Promise<void>;
  };
  internals.activeTurns.set(turn.sessionId, turn);
  internals.gatewayClient = {
    start: vi.fn(),
    stop: vi.fn(),
    request: vi.fn(),
  };
  internals.collectRunningSubagentSessionKeys = collectRunningSubagentSessionKeys;
  internals.startTurnTimeoutWatchdog = startTurnTimeoutWatchdog;

  await internals.handleTurnTimeoutWatchdog(turn.sessionId, turn);

  expect(collectRunningSubagentSessionKeys).toHaveBeenCalledWith(internals.gatewayClient, [
    turn.sessionKey,
  ]);
  expect(startTurnTimeoutWatchdog).toHaveBeenCalledWith(turn.sessionId);
  expect(internals.activeTurns.get(turn.sessionId)).toBe(turn);
});

test('does not schedule a local watchdog when the Agent run limit is unlimited', () => {
  const { store } = createEmptyStore();
  const runtimeSettings = createDefaultAgentRuntimeSettings();
  runtimeSettings.agent.runTimeoutSeconds = 0;
  store.getAgentRuntimeSettings = () => runtimeSettings;
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
  const turn = createSessionTurn();
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    startTurnTimeoutWatchdog: (sessionId: string) => void;
  };
  internals.activeTurns.set(turn.sessionId, turn);

  internals.startTurnTimeoutWatchdog(turn.sessionId);

  expect(setTimeoutSpy).not.toHaveBeenCalled();
});

test('publishes completion when a non-managed turn reaches its local watchdog', async () => {
  const { session, store } = createEmptyStore();
  session.status = 'running';
  store.updateSession = (_sessionId: string, updates: Record<string, unknown>) => {
    Object.assign(session, updates);
  };
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const complete = vi.fn();
  adapter.on('complete', complete);
  const turn = createSessionTurn({ sessionKey: 'agent:main:discord:channel-1' });
  const internals = adapter as unknown as {
    activeTurns: Map<string, SessionTurn>;
    handleTurnTimeoutWatchdog: (sessionId: string, turn: SessionTurn) => Promise<void>;
  };
  internals.activeTurns.set(turn.sessionId, turn);

  await internals.handleTurnTimeoutWatchdog(turn.sessionId, turn);

  expect(adapter.isSessionActive(turn.sessionId)).toBe(false);
  expect(session.status).toBe('idle');
  expect(complete).toHaveBeenCalledWith(turn.sessionId, 'idle');
});

test('publishes Workboard revision invalidations without projecting card data', () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const listener = vi.fn();
  adapter.on('workboardChanged', listener);

  adapter.handleGatewayEvent({
    event: 'plugin.workboard.changed',
    payload: { epoch: 'epoch-1', revision: 7 },
  });

  expect(listener).toHaveBeenCalledWith({ epoch: 'epoch-1', revision: 7 });
});

test('forwards native plugin events without adding product-specific routing', () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const listener = vi.fn();
  adapter.on('gatewayEvent', listener);
  const event = { event: 'plugin.example.changed', payload: { revision: 7 } };
  adapter.handleGatewayEvent(event);
  expect(listener).toHaveBeenCalledExactlyOnceWith(event);
});

test('invalidates native projections only when the current replacement Gateway client is usable', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const listener = vi.fn();
  adapter.on('workboardChanged', listener);
  const hellos: Array<() => void> = [];
  class Client {
    constructor(options: { onHelloOk: () => void }) { hellos.push(options.onHelloOk); }
    start = vi.fn();
    stop = vi.fn();
    request = vi.fn().mockResolvedValue({});
  }
  const internals = adapter as unknown as {
    gatewayClientGeneration: number;
    loadGatewayClientCtor: () => Promise<typeof Client>;
    createGatewayClient: (connection: { url: string; clientEntryPath: string }) => Promise<void>;
    startTickWatchdog: () => void;
    handleGatewayReady: () => Promise<void>;
    reconcilePendingApprovals: () => Promise<void>;
    reconcilePendingAskUserInteractions: () => Promise<void>;
  };
  internals.loadGatewayClientCtor = async () => Client;
  internals.startTickWatchdog = vi.fn();
  internals.handleGatewayReady = vi.fn().mockResolvedValue(undefined);
  internals.reconcilePendingApprovals = vi.fn().mockResolvedValue(undefined);
  internals.reconcilePendingAskUserInteractions = vi.fn().mockResolvedValue(undefined);
  const connection = { url: 'ws://127.0.0.1', clientEntryPath: '/fixture/client.js' };
  await internals.createGatewayClient(connection);
  expect(listener).not.toHaveBeenCalled();
  hellos[0]();
  expect(listener).toHaveBeenCalledExactlyOnceWith({});
  internals.gatewayClientGeneration++;
  await internals.createGatewayClient(connection);
  hellos[0]();
  expect(listener).toHaveBeenCalledTimes(1);
  hellos[1]();
  expect(listener).toHaveBeenCalledTimes(2);
});

test('getSessionKeysForSession prefers channel keys before managed fallback', () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});

  adapter.rememberSessionKey(
    'session-1',
    'agent:main:openai-user:telegram:__default__:2459325231940374',
  );
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');

  expect(adapter.getSessionKeysForSession('session-1')).toEqual([
    'agent:main:openai-user:telegram:__default__:2459325231940374',
    'agent:main:justdo:session-1',
  ]);
});

test('getSessionRuntimeStatus only treats the main session as running', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn().mockResolvedValue({
    sessions: [
      {
        key: 'agent:main:justdo:session-1',
        hasActiveRun: false,
        status: 'completed',
        runState: 'idle',
      },
      {
        key: 'agent:main:subagent:child-run',
        hasActiveRun: true,
        status: 'running',
        runState: 'active',
      },
    ],
  });

  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toEqual({
    known: true,
    mainRunning: false,
    subagentRunning: false,
    running: false,
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('sessions.list', {
    rowMode: 'compact',
    limit: 500,
  });
});

test('getSessionRuntimeStatuses shares one Gateway snapshot across concurrent callers', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  let resolveRequest: ((value: { sessions: [] }) => void) | undefined;
  const request = vi.fn(
    () =>
      new Promise<{ sessions: [] }>(resolve => {
        resolveRequest = resolve;
      }),
  );
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  const first = adapter.getSessionRuntimeStatus('session-1', { includeSubagents: true });
  const second = adapter.getSessionRuntimeStatus('session-2', { includeSubagents: true });
  expect(request).toHaveBeenCalledTimes(1);
  resolveRequest?.({ sessions: [] });

  await expect(Promise.all([first, second])).resolves.toEqual([
    { known: true, mainRunning: false, subagentRunning: false, running: false },
    { known: true, mainRunning: false, subagentRunning: false, running: false },
  ]);
});

test('omits pending-input harness rows while advancing native runtime list pagination', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn(async (_method: string, params: { offset?: number }) =>
    params.offset === 1
      ? { sessions: [{ key: 'agent:main:justdo:session-1', hasActiveRun: false }], hasMore: false }
      : {
          sessions: [
            {
              key: 'agent:main:harness:inert-custody:room:1',
              spawnedBy: 'agent:main:justdo:session-1',
              hasActiveRun: true,
            },
          ],
          hasMore: true,
        },
  );
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;
  await expect(
    adapter.getSessionRuntimeStatus('session-1', { includeSubagents: true, fullScan: true }),
  ).resolves.toEqual({
    known: true,
    mainRunning: false,
    subagentRunning: false,
    running: false,
  });
  expect(request.mock.calls.map(([, params]) => params)).toEqual([
    { rowMode: 'compact', limit: 500 },
    { rowMode: 'compact', limit: 500, offset: 1 },
  ]);
});

test('getSessionRuntimeStatus stays unknown when a truncated snapshot omits the session', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn().mockResolvedValue({ sessions: [], hasMore: true });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toEqual({
    known: false,
    mainRunning: false,
    subagentRunning: false,
    running: false,
  });
});

test('getSessionRuntimeStatus remains authoritative for rows present in a truncated snapshot', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  const request = vi.fn().mockResolvedValue({
    sessions: [
      {
        key: 'agent:main:justdo:session-1',
        hasActiveRun: false,
        status: 'completed',
      },
    ],
    hasMore: true,
  });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toEqual({
    known: true,
    mainRunning: false,
    subagentRunning: false,
    running: false,
  });
});

test('scans beyond an inferred 500-row boundary before reporting a parent idle', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  const request = vi.fn(async (_method: string, params?: Record<string, unknown>) => {
    if (params?.offset === 500) {
      return {
        sessions: [
          {
            key: 'agent:main:subagent:child',
            spawnedBy: 'agent:main:justdo:session-1',
            hasActiveRun: true,
            status: 'running',
          },
          ...Array.from({ length: 18 }, (_, index) => ({
            key: `agent:main:subagent:second-page-filler-${index}`,
            status: 'completed',
          })),
        ],
      };
    }
    return {
      sessions: [
        {
          key: 'agent:main:justdo:session-1',
          hasActiveRun: false,
          status: 'completed',
        },
        ...Array.from({ length: 499 }, (_, index) => ({
          key: `agent:main:subagent:first-page-filler-${index}`,
          status: 'completed',
        })),
      ],
    };
  });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  await expect(
    adapter.getSessionRuntimeStatus('session-1', { includeSubagents: true }),
  ).resolves.toMatchObject({ known: false, running: false });
  await expect(
    adapter.getSessionRuntimeStatus('session-1', {
      includeSubagents: true,
      forceRefresh: true,
      fullScan: true,
    }),
  ).resolves.toMatchObject({
    known: true,
    mainRunning: false,
    subagentRunning: true,
    running: true,
  });
  expect(request).toHaveBeenCalledWith('sessions.list', {
    rowMode: 'compact', limit: 500, offset: 500,
  });
});

test('sessions.changed invalidates the cached runtime snapshot', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      sessions: [
        {
          key: 'agent:main:justdo:session-1',
          hasActiveRun: true,
          status: 'running',
        },
      ],
    })
    .mockResolvedValueOnce({
      sessions: [
        {
          key: 'agent:main:justdo:session-1',
          hasActiveRun: false,
          status: 'completed',
        },
      ],
    });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    handleSessionsChangedEvent: (payload: unknown) => void;
  };
  internals.gatewayClient = { request } as unknown as GatewayClientLike;

  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toMatchObject({
    running: true,
  });
  internals.handleSessionsChangedEvent({
    key: 'agent:main:justdo:session-1',
    hasActiveRun: false,
    status: 'completed',
  });

  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toMatchObject({
    running: false,
  });
  expect(request).toHaveBeenCalledTimes(2);
});

test('sessions.changed prevents an in-flight runtime snapshot from becoming authoritative', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  let resolveFirstRequest:
    ((value: { sessions: Array<Record<string, unknown>> }) => void) | undefined;
  const request = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<{ sessions: Array<Record<string, unknown>> }>(resolve => {
          resolveFirstRequest = resolve;
        }),
    )
    .mockResolvedValueOnce({
      sessions: [
        {
          key: 'agent:main:justdo:session-1',
          hasActiveRun: false,
          status: 'completed',
        },
      ],
    });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    handleSessionsChangedEvent: (payload: unknown) => void;
  };
  internals.gatewayClient = { request } as unknown as GatewayClientLike;

  const staleStatus = adapter.getSessionRuntimeStatus('session-1');
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  internals.handleSessionsChangedEvent({ key: 'agent:main:justdo:session-1' });
  resolveFirstRequest?.({
    sessions: [
      {
        key: 'agent:main:justdo:session-1',
        hasActiveRun: true,
        status: 'running',
      },
    ],
  });

  await expect(staleStatus).resolves.toMatchObject({ known: false });
  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toMatchObject({
    known: true,
    running: false,
  });
  expect(request).toHaveBeenCalledTimes(2);
});

test('getSessionRuntimeStatus can bypass a cached running snapshot after completion', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      sessions: [
        {
          key: 'agent:main:justdo:session-1',
          hasActiveRun: true,
          status: 'running',
        },
      ],
    })
    .mockResolvedValueOnce({
      sessions: [
        {
          key: 'agent:main:justdo:session-1',
          hasActiveRun: false,
          status: 'completed',
        },
      ],
    });
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toMatchObject({
    running: true,
  });
  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toMatchObject({
    running: true,
  });
  await expect(
    adapter.getSessionRuntimeStatus('session-1', { forceRefresh: true }),
  ).resolves.toEqual({
    known: true,
    mainRunning: false,
    subagentRunning: false,
    running: false,
  });
  expect(request).toHaveBeenCalledTimes(2);
});

test('getSessionRuntimeStatus reports unknown when the Gateway snapshot fails', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const request = vi.fn().mockRejectedValue(new Error('request timeout'));
  (adapter as unknown as { gatewayClient: GatewayClientLike | null }).gatewayClient = {
    request,
  } as unknown as GatewayClientLike;

  await expect(adapter.getSessionRuntimeStatus('session-1')).resolves.toEqual({
    known: false,
    mainRunning: false,
    subagentRunning: false,
    running: false,
  });
  expect(request).toHaveBeenCalledTimes(1);
});

test('adopts a replayed resume run only while Gateway still reports that exact run active', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const pausedGoal = {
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
  const activeGoal = { ...pausedGoal, status: 'active' as const, updatedAt: 3 };
  let describeCalls = 0;
  let resumeRunId = '';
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
          goal: describeCalls === 1 ? pausedGoal : activeGoal,
          activeRunIds: resumeRunId ? [resumeRunId] : [],
        },
      };
    }
    if (method === 'sessions.list') {
      return {
        sessions: [{ key: 'agent:main:justdo:session-1', activeRunIds: [resumeRunId] }],
      };
    }
    if (method === 'sessions.goal.update') {
      resumeRunId = String(params?.operationId);
      return {
        operationId: params?.operationId,
        action: 'resume',
        sessionId: 'gateway-session-1',
        goalId: 'goal-1',
        goal: activeGoal,
        runId: resumeRunId,
        status: 'started',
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
    adapter.mutateSessionGoal('session-1', { action: 'resume', goalId: 'goal-1' }),
  ).resolves.toMatchObject({
    mutation: { replayed: true, status: 'started', runId: expect.any(String) },
    goal: { status: 'active' },
    execution: { phase: 'running', runId: expect.any(String) },
  });
  expect(resumeRunId).not.toBe('');
  expect(request.mock.calls.some(([method]) => method === 'sessions.list')).toBe(false);
});

test('does not clear active metadata based on a stale local completion latch', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  let describeCount = 0;
  let cleared = false;
  const makeGoal = (id: string, status: 'complete' | 'active') => ({
    schemaVersion: 1,
    id,
    objective: 'Ship the release',
    status,
  });
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.describe') {
      describeCount += 1;
      return {
        session: {
          key: 'agent:main:justdo:session-1',
          goal: cleared ? null : makeGoal('goal-1', 'active'),
        },
      };
    }
    if (method === 'sessions.goal.clear') {
      cleared = true;
      return { ok: true, cleared: true, key: 'agent:main:justdo:session-1' };
    }
    throw new Error(`unexpected method ${method}`);
  });
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    goalContinuationCoordinator: { getSnapshot: (sessionId: string) => unknown };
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
  expect(describeCount).toBe(4);
  expect(request.mock.calls.some(([method]) => method === 'sessions.goal.clear')).toBe(false);
});

test.each([undefined, 500])('uses point recovery for small truncated lists (%s)', async nextOffset => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.initialGatewayGoalRecoveryPending = false;
  const request = vi.fn(async (method: string) => {
    if (method === 'automationPermission.info') {
      return { loaded: true, policyId: 'native-session-automation-permission' };
    }
    if (method === 'sessions.list') {
      return {
        sessions: [{ key: 'agent:main:justdo:another-session' }],
        hasMore: true,
        nextOffset,
      };
    }
    if (method === 'sessions.describe') {
      return {
        session: {
          key: 'agent:main:justdo:session-1',
          goal: { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active' },
        },
      };
    }
    if (method === 'sessions.create') return createPreparedSessionReceipt();
    throw new Error(`unexpected method ${method}`);
  });
  const continueGoal = vi.fn().mockResolvedValue(undefined);
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    recoverActiveGoals: (generation: number) => Promise<void>;
    goalContinuationCoordinator: { reconcileNativeObservation: typeof continueGoal };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.gatewayClientGeneration = 4;
  internals.goalContinuationCoordinator.reconcileNativeObservation = continueGoal;

  await internals.recoverActiveGoals(4);

  expect(request).toHaveBeenCalledWith('sessions.describe', {
    key: 'agent:main:justdo:session-1',
  });
  expect(request.mock.calls.filter(([method]) => method === 'sessions.list')).toHaveLength(1);
  expect(continueGoal).toHaveBeenCalledOnce();
});

test.each(['current', 'invalidated', 'late'] as const)(
  'uses only a timely and current recovery page to skip redundant session reads (%s)',
  async pageState => {
    const { store } = createEmptyStore();
    const [session] = store.listSessions();
    const ordinaryIds = Array.from({ length: 40 }, (_, index) => `ordinary-${index}`);
    vi.spyOn(store, 'listSessions').mockReturnValue([
      ...['first-missing', ...ordinaryIds, 'active-goal', 'unlisted'].map(id => ({ ...session, id })),
      session,
    ]);
    const key = (id: string) => `agent:main:justdo:${id}`;
    const goal = { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active' };
    const compactRow = (id: string) => ({
      key: key(id), sessionId: `native-${id}`, rowMode: 'compact', archived: false,
    });
    const activeSession = { ...compactRow('active-goal'), goal };
    const describedActiveSession = { ...activeSession, lifecycleRevision: 'active-goal-revision' };
    const supplementalPage = {
      sessions: [...ordinaryIds.map(compactRow), activeSession],
      hasMore: false,
      nextOffset: null,
    };
    let releasePage!: (page: typeof supplementalPage) => void;
    const nextPage = new Promise<typeof supplementalPage>(resolve => { releasePage = resolve; });
    let finishFirstDescribe!: (value: { session: null }) => void;
    const firstDescribe = new Promise<{ session: null }>(resolve => { finishFirstDescribe = resolve; });
    const request = vi.fn(async (method: string, params?: { key?: string; offset?: number }) => {
      if (method === 'sessions.list') {
        return params?.offset === 500 ? nextPage : {
          sessions: [{ ...compactRow(session.id), hasActiveRun: false }],
          hasMore: true,
          nextOffset: 500,
        };
      }
      if (method === 'sessions.describe') {
        if (params?.key === key('first-missing')) return firstDescribe;
        if (params?.key === activeSession.key) return { session: describedActiveSession };
        return { session: null };
      }
      throw new Error(`unexpected method ${method}`);
    });
    const adapter = new OpenClawRuntimeAdapter(store, {});
    adapter.initialGatewayGoalRecoveryPending = false;
    const internals = adapter as unknown as {
      gatewayClient: GatewayClientLike | null;
      gatewayClientGeneration: number;
      invalidateRuntimeSessionSnapshot: () => void;
      recoverActiveGoals: (generation: number) => Promise<void>;
      goalContinuationCoordinator: { reconcileNativeObservation: () => Promise<void> };
    };
    internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request } as GatewayClientLike;
    internals.gatewayClientGeneration = 4;
    const reconcile = vi.spyOn(internals.goalContinuationCoordinator, 'reconcileNativeObservation')
      .mockResolvedValue(undefined);

    const recovery = internals.recoverActiveGoals(4);
    await vi.waitFor(() => expect(request.mock.calls.slice(0, 3)).toEqual([
      ['sessions.list', { rowMode: 'compact', limit: 500 }],
      ['sessions.describe', { key: key('first-missing') }],
      ['sessions.list', { rowMode: 'compact', limit: 500, offset: 500 }],
    ]));
    await expect(adapter.getSessionRuntimeStatus(session.id, { forceRefresh: true }))
      .resolves.toMatchObject({ known: true, running: false });

    if (pageState !== 'late') {
      releasePage(supplementalPage);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    if (pageState === 'invalidated') internals.invalidateRuntimeSessionSnapshot();
    finishFirstDescribe({ session: null });
    await recovery;
    if (pageState === 'late') releasePage(supplementalPage);

    expect(request.mock.calls.filter(([method]) => method === 'sessions.describe')
      .map(([, params]) => params?.key)).toEqual([
      key('first-missing'),
      ...(pageState === 'current' ? [] : ordinaryIds.map(key)),
      activeSession.key,
      key('unlisted'),
    ]);
    expect(request.mock.calls.filter(([method, params]) => method === 'sessions.list' && params?.offset))
      .toHaveLength(1);
    expect(reconcile).toHaveBeenCalledExactlyOnceWith(
      'active-goal', activeSession.key, expect.objectContaining({ id: goal.id }), describedActiveSession,
    );
  },
);

test('preserves a persisted terminal latch with unknown Goal identity without rebinding it', async () => {
  const { store } = createEmptyStore();
  const adapter = new OpenClawRuntimeAdapter(store, {});
  store.setGoalExecutionSnapshot({
    sessionId: 'session-1',
    phase: 'awaiting_confirmation',
    continuationCount: 1,
    updatedAt: 10,
    identityPending: true,
  });
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.list') {
      return {
        sessions: [
          {
            key: 'agent:main:justdo:session-1',
            goal: { id: 'goal-1', objective: 'Ship the release', status: 'active' },
          },
        ],
      };
    }
    throw new Error(`unexpected method ${method}`);
  });
  const restoreSnapshot = vi.fn();
  const internals = adapter as unknown as {
    gatewayClient: GatewayClientLike | null;
    gatewayClientGeneration: number;
    recoverActiveGoals: (generation: number) => Promise<void>;
    goalContinuationCoordinator: {
      restoreSnapshot: typeof restoreSnapshot;
    };
  };
  internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
  internals.gatewayClientGeneration = 8;
  internals.goalContinuationCoordinator.restoreSnapshot = restoreSnapshot;

  await internals.recoverActiveGoals(8);

  expect(restoreSnapshot).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
  expect(adapter.getGoalExecution('session-1')).toMatchObject({
    phase: 'awaiting_confirmation', identityPending: true,
  });
});

test.each([
  { scenario: 'a Goal created before Stop', age: -1, expected: 'unbound-stop' },
  { scenario: 'a later Goal on the same native incarnation', expected: 'waiting' },
  { scenario: 'a later Goal reported by a replaced incarnation', revision: 'replacement-revision', expected: 'unbound-stop' },
  { scenario: 'a later Goal with its own exact native Stop', killed: true, expected: 'bound-stop' },
  { scenario: 'a Goal created while the application was closed', startup: true, expected: 'bound-stop' },
])(
  'recovers $scenario after a desktop Stop with no Goal',
  async ({ age = 1, revision = 'current-revision', killed, startup, expected }) => {
    const { store } = createEmptyStore();
    const adapter = new OpenClawRuntimeAdapter(store, {});
    adapter.initialGatewayGoalRecoveryPending = Boolean(startup);
    const session = {
      key: 'agent:main:justdo:session-1',
      sessionId: 'native-session-1',
      lifecycleRevision: 'current-revision',
      goal: { schemaVersion: 1, id: 'goal-1', objective: 'Ship', status: 'active', createdAt: 0 },
    };
    const request = vi.fn(async (method: string) => {
      if (method === 'sessions.abort') return { ok: true, status: 'no-active-run' };
      if (method === 'sessions.list') return { sessions: [session] };
      if (method === 'sessions.describe') return { session: {
        ...session, lifecycleRevision: revision,
        ...(killed ? {
          status: 'killed', abortedLastRun: true, lastRunId: 'stopped-native-run',
          activeRunIds: [], endedAt: session.goal.createdAt + 1,
          goalContinuation: { continuationTurns: 0, predecessor: {
            sessionId: session.sessionId, lifecycleRevision: revision, goalId: session.goal.id,
            runId: 'stopped-native-run', phase: 'end', executionSettled: true,
          } },
        } : {}),
      } };
      throw new Error(`unexpected method ${method}`);
    });
    const internals = adapter as unknown as {
      gatewayClient: GatewayClientLike | null;
      gatewayClientGeneration: number;
      recoverActiveGoals: (generation: number) => Promise<void>;
    };
    internals.gatewayClient = { start: vi.fn(), stop: vi.fn(), request };
    internals.gatewayClientGeneration = 4;

    if (startup) {
      store.setGoalExecutionSnapshot({
        sessionId: 'session-1', phase: 'stopped', continuationCount: 0,
        updatedAt: 10, identityPending: true,
      });
    } else {
      await adapter.stopSession('session-1');
    }
    const stopped = adapter.getGoalExecution('session-1');
    expect(stopped?.phase).toBe('stopped');
    session.goal.createdAt = stopped!.updatedAt + age;
    await internals.recoverActiveGoals(4);

    if (expected === 'waiting') {
      expect(adapter.getGoalExecution('session-1')).toMatchObject({ phase: 'waiting', goalId: 'goal-1' });
      expect(store.getGoalExecutionSnapshot('session-1')).toBeNull();
    } else if (expected === 'bound-stop') {
      const boundStop = { phase: 'stopped', goalId: 'goal-1', identityPending: false };
      expect(adapter.getGoalExecution('session-1')).toMatchObject(boundStop);
      expect(store.getGoalExecutionSnapshot('session-1')).toMatchObject(boundStop);
    } else {
      expect(adapter.getGoalExecution('session-1')).toEqual(stopped);
      expect(store.getGoalExecutionSnapshot('session-1')).toMatchObject({
        phase: 'stopped', identityPending: true,
      });
    }
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      ...(startup ? [] : ['sessions.abort']), 'sessions.list', ...(age > 0 ? ['sessions.describe'] : []),
    ]);
  },
);

test('chat delta without run id is ignored while a turn is active', () => {
  const session = {
    id: 'session-1',
    title: 'Session',
    status: 'running',
    pinned: false,
    cwd: '',
    executionMode: 'local',
    activeSkillIds: [],
    messages: [] as Array<Record<string, unknown>>,
    createdAt: 1,
    updatedAt: 1,
  };
  const store = {
    getAgentRuntimeSettings: () => createDefaultAgentRuntimeSettings(),
    getSession: (sessionId: string) => (sessionId === session.id ? session : null),
    getSessionExecutionBinding: () => null,
    getAgent: () => null,
    updateSession: (_sessionId: string, updates: Record<string, unknown>) => {
      Object.assign(session, updates);
    },
  };
  const adapter = new OpenClawRuntimeAdapter(store, {});
  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  adapter.ensureActiveTurn('session-1', 'agent:main:justdo:session-1', 'main-run');

  adapter.handleGatewayEvent({
    event: 'chat',
    payload: {
      sessionKey: 'agent:main:justdo:session-1',
      state: 'delta',
      message: { role: 'assistant', content: 'unowned partial' },
    },
  });

  expect(session.messages).toHaveLength(0);
});

test('patchSessionModel applies immediately to subsequent calls while session is active', async () => {
  const session = {
    id: 'session-1',
    title: 'Session',
    status: 'running',
    pinned: false,
    cwd: '',
    executionMode: 'local',
    activeSkillIds: [],
    messages: [] as Array<Record<string, unknown>>,
    createdAt: 1,
    updatedAt: 1,
    agentId: 'main',
  };
  const store = {
    getSessionExecutionBinding: () => null,
    getAgentRuntimeSettings: () => createDefaultAgentRuntimeSettings(),
    getSession: (sessionId: string) => (sessionId === session.id ? session : null),
    getAgent: () => null,
    updateSession: (_sessionId: string, updates: Record<string, unknown>) => {
      Object.assign(session, updates);
    },
  };
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const patchSessionModel = vi.fn().mockResolvedValue({
    ok: true,
    modelRef: 'bailian/qwen3.6-plus',
    appliesTo: 'subsequent-calls',
    source: 'gateway',
  });
  (
    adapter as unknown as {
      sessionRpc: { patchModel: typeof patchSessionModel };
    }
  ).sessionRpc = { patchModel: patchSessionModel };

  adapter.rememberSessionKey('session-1', 'agent:main:justdo:session-1');
  adapter.ensureActiveTurn('session-1', 'agent:main:justdo:session-1', 'main-run');
  const result = await adapter.patchSessionModel('session-1', 'bailian/qwen3.6-plus');

  expect(result).toEqual({
    ok: true,
    modelRef: 'bailian/qwen3.6-plus',
    appliesTo: 'subsequent-calls',
    source: 'gateway',
  });
  expect(patchSessionModel).toHaveBeenCalledWith(
    'session-1',
    'bailian/qwen3.6-plus',
    undefined,
    'subsequent-calls',
  );
});

test.each([false, true])('holds a prepared desktop error until native classification finishes (supported: %s)', async supported => {
  vi.useFakeTimers();
  const { store, session } = createEmptyStore();
  const key = 'agent:main:justdo:session-1';
  const runId = 'desktop-input';
  const nativeSessionId = 'gateway-session-1';
  const lifecycleRevision = 'revision-one';
  const rows = new Map<string, SessionRunTiming>([[runId, {
    id: 'root-timing', sessionId: session.id, clientTurnId: runId, state: 'running', startedAt: 1,
  }]]);
  Object.assign(store, {
    getLatestSessionRun: () => [...rows.values()].at(-1),
    getSessionRunByClientTurnId: (id: string) => rows.get(id),
    finishSessionRun: (id: string, state: SessionRunState, endedAt: number) => {
      for (const [key, row] of rows) if (row.id === id) rows.set(key, { ...row, state, endedAt });
    },
    beginSessionRun: (input: BeginSessionRunInput) => {
      const timing: SessionRunTiming = { ...input, id: 'retry-timing', state: 'running' };
      rows.set(input.clientTurnId, timing);
      return timing;
    },
    bindSessionRunRootRun: vi.fn(),
    setSessionRunAutomaticErrorRetry: vi.fn(),
  });
  const adapter = new OpenClawRuntimeAdapter(store, {});
  const internals = adapter as unknown as SessionPreparationInternals & {
    gatewayClientGeneration: number;
    automaticErrorRetryHost: AutomaticErrorRetryHost;
    ensureActiveTurn: (sessionId: string, sessionKey: string, runId: string) => void;
    handleGatewayEvent: (event: unknown) => void;
  };
  let resolveFailure!: (value: unknown) => void;
  const failure = new Promise(resolve => { resolveFailure = resolve; });
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'sessions.describe') return { session: {
      key, sessionId: nativeSessionId, lifecycleRevision,
      permissionMode: 'full', sessionRoot: process.cwd(), activeRunIds: [], lastRunId: runId,
    } };
    if (method === 'sessions.create') return createPreparedSessionReceipt(key);
    if (method === 'runtimeServices.executionFailure') return failure;
    if (method === 'agent') return { runId: params?.idempotencyKey, status: 'accepted' };
    throw new Error(`unexpected request ${method}`);
  });
  internals.gatewayClient = { request } as unknown as GatewayClientLike;
  internals.ensureGatewayClientReady = vi.fn().mockResolvedValue(undefined);
  adapter.setContinuationPermissionPreparer(async () => {});
  const errors = vi.fn();
  adapter.on('error', errors);
  try {
    await adapter.prepareSession(session.id);
    await adapter.armAutomaticErrorRetry(session.id, runId);
    expect(adapter.getAutomaticErrorRetry(session.id)?.phase).toBe(AutomaticErrorRetryPhase.Eligible);
    internals.ensureActiveTurn(session.id, key, runId);
    internals.handleGatewayEvent({ event: 'chat', payload: {
      sessionKey: key, sessionId: nativeSessionId, runId,
      state: 'error', errorMessage: 'native tool failure',
    } });
    internals.automaticErrorRetryHost.coordinator.observeSettled({
      runId, sessionKey: key, sessionId: nativeSessionId, lifecycleGeneration: null,
      clientGeneration: internals.gatewayClientGeneration, agentSeq: 3,
      executionSettled: true, status: 'failed', endedAt: Date.now(),
      ...(supported ? { observedFailureCode: 'context_overflow' } : {}),
    });

    await vi.advanceTimersByTimeAsync(6_000);
    expect(adapter.getAutomaticErrorRetry(session.id)?.phase).toBe(AutomaticErrorRetryPhase.Checking);
    expect(errors).not.toHaveBeenCalled();

    const delay = vi.mocked(retryDelay);
    if (supported) delay.mockImplementationOnce((ms, value) => new Promise(resolve => {
      setTimeout(resolve, ms, value);
    }));
    resolveFailure({ sessionKey: key, sessionId: nativeSessionId,
      lifecycleRevision, runId, identityMatched: true,
      errorCode: supported ? 'context_overflow' : 'tool_repeat_limit' });
    if (supported) {
      await vi.advanceTimersByTimeAsync(4_999);
      expect(adapter.getAutomaticErrorRetry(session.id)?.phase).toBe(AutomaticErrorRetryPhase.Checking);
      expect(errors).not.toHaveBeenCalled();
      expect(request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(adapter.getAutomaticErrorRetry(session.id)?.phase).toBe(AutomaticErrorRetryPhase.Running);
      const successor = adapter.getAutomaticErrorRetry(session.id)!.runs.at(-1)!;
      internals.automaticErrorRetryHost.coordinator.observeSettled({
        runId: successor.runId, sessionKey: key, sessionId: nativeSessionId, lifecycleGeneration: null,
        clientGeneration: internals.gatewayClientGeneration, agentSeq: 5,
        executionSettled: true, status: 'completed', endedAt: Date.now(),
      });
      expect(adapter.getAutomaticErrorRetry(session.id)?.phase).toBe(AutomaticErrorRetryPhase.Completed);
      expect(errors).not.toHaveBeenCalled();
      expect(request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    } else {
      await vi.waitFor(() => expect(errors).toHaveBeenCalledExactlyOnceWith(session.id, 'native tool failure'));
      expect(adapter.getAutomaticErrorRetry(session.id)?.phase).toBe(AutomaticErrorRetryPhase.Failed);
      expect(request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(0);
    }
  } finally {
    vi.mocked(retryDelay).mockReset();
    internals.automaticErrorRetryHost.clear();
    vi.useRealTimers();
  }
});
