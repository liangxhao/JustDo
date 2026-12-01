import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type {
  AgentExecutionSelection,
  SessionExecutionBindingMetadata,
} from '@app-plugin/sdk/agent-execution';
import { SESSION_NAMESPACE_METHOD } from '@runtime-services/sdk/session-namespace';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CollaborationStore, initializeCollaborationTables } from '../data/collaborationStore';
import type {
  TeamHostRouter as CoworkEngineRouter,
  TeamHostRuntime as OpenClawRuntimeAdapter,
  TeamHostStore as CoworkStore,
} from '../ports';
import { CollaborationCoordinator } from './collaborationCoordinator';

let db: Database.Database;
let metadata: CollaborationStore;
let coordinator: CollaborationCoordinator;
let hostStore: CoworkStore;
const request = vi.fn();
const constraints = vi.fn();
const start = vi.fn();
const stop = vi.fn();
const runtimeStatus = vi.fn();
const prepare = vi.fn();
const notifyChanged = vi.fn();
const onSessionDeleted = vi.fn();
const createAssistant = vi.fn();
const discussion = vi.fn();
const stopDiscussions = vi.fn();
const getRuntime = vi.fn<() => OpenClawRuntimeAdapter | null>();
const getRouter = vi.fn<() => CoworkEngineRouter>();
const creationContextCurrent = vi.fn(() => true);
const key = (id: string) => `agent:${id}:justdo:${id}`;
const deletionDescription = (params: { key: string }) => ({ session: {
  key: params.key, sessionId: `native-${params.key.split(':')[1]}`,
  lifecycleRevision: `revision-${params.key.split(':')[1]}`,
} });
const creationGateway = async (method: string, params: { key: string }) => method === 'sessions.describe'
  ? deletionDescription(params) : { version: 2 };
const preparedIdentity = (id: string) => {
  const row = hostStore.getSession(id)!;
  return { sessionKey: `agent:${row.agentId}:justdo:${id}`, gatewaySessionId: `native-${row.agentId}` };
};
const enableDeletion = () => {
  getRuntime.mockReturnValue({ captureGatewayResponseContext: () => ({ isCurrent: () => true }) } as unknown as OpenClawRuntimeAdapter);
  request.mockImplementation(async (method, params) => method === 'sessions.describe'
    ? deletionDescription(params) : { ok: true });
};
beforeEach(() => {
  constraints.mockReset().mockImplementation(async identity => ({ ...identity, present: false }));
  creationContextCurrent.mockReset().mockReturnValue(true);
  getRuntime.mockReset().mockReturnValue({
    captureGatewayResponseContext: () => ({ isCurrent: creationContextCurrent }),
    getPlanMode: async () => ({ enabled: false }), getGoalExecution: () => null,
  } as unknown as OpenClawRuntimeAdapter);
  vi.useFakeTimers();
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, enabled INTEGER);
    CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, agent_id TEXT, status TEXT);
    INSERT INTO agents VALUES ('a',1),('b',1),('c',1);
    INSERT INTO cowork_sessions VALUES ('a','a','idle'),('b','b','idle'),('c','c','idle');`);
  initializeCollaborationTables(db);
  metadata = new CollaborationStore(db);
  metadata.createRoom({
    id: 'room',
    anchorSessionId: 'a',
    members: ['a', 'b', 'c'].map(agentId => ({
      agentId,
      sessionId: agentId,
      sessionKey: key(agentId),
    })),
  });
  stopDiscussions.mockReset().mockResolvedValue(undefined);
  discussion.mockReset().mockImplementation(async (_source, _input, _identity, guard) => {
    guard();
    return { roomId: 'group' };
  });
  notifyChanged.mockReset();
  onSessionDeleted.mockReset();
  createAssistant.mockReset().mockImplementation(async (_input, _identity, assertActive) => {
    assertActive();
    return { status: 'created', agentId: 'new-agent' };
  });
  prepare.mockReset().mockImplementation(async id => preparedIdentity(id));
  request.mockReset().mockImplementation(async (method, params) => method === 'sessions.describe'
    ? deletionDescription(params) : { ok: true });
  start.mockReset().mockResolvedValue(undefined);
  stop.mockReset().mockResolvedValue(undefined);
  runtimeStatus.mockReset().mockResolvedValue({ known: true, running: false, mainRunning: false, subagentRunning: false });
  const store = {
    getSession: (id: string) =>
      db
        .prepare('SELECT id, agent_id AS agentId, status FROM cowork_sessions WHERE id = ?')
        .get(id),
    createSession: (
      _title: string,
      _cwd: string,
      _mode: string,
      _skills: unknown,
      agentId: string,
    ) => {
      const id = `peer-${agentId}`;
      db.prepare('INSERT INTO cowork_sessions VALUES (?, ?, ?)').run(id, agentId, 'idle');
      return { id, agentId, status: 'idle' };
    },
    deleteSession: (id: string) => db.prepare('DELETE FROM cowork_sessions WHERE id = ?').run(id),
    listPlanHandoffs: (id: string) => [{ artifact: { workspaceRoot: `workspace-${id}` } }],
    listAgents: () => db.prepare('SELECT id, enabled, id AS name FROM agents').all(),
    getAgent: (id: string) =>
      db.prepare('SELECT id, enabled, id AS name FROM agents WHERE id = ?').get(id),
    getSessionRuns: (id: string) =>
      id === 'a'
        ? [{ clientTurnId: 'user-turn', rootRunId: 'user-run', state: 'running' }]
        : id === 'c'
          ? [{ clientTurnId: 'other-turn', rootRunId: 'other-run' }]
          : [],
  } as unknown as CoworkStore;
  const router = {
    prepareSession: prepare,
    startSession: start,
    stopSession: stop,
    getSessionRuntimeStatus: runtimeStatus,
    onSessionDeleted,
  } as unknown as CoworkEngineRouter;
  hostStore = store;
  getRouter.mockReset().mockReturnValue(router);
  coordinator = new CollaborationCoordinator({
    onSessionsChanged: notifyChanged,
    createAssistant,
    discussion,
    stopDiscussions,
    getDatabase: () => db,
    getStore: () => store,
    getRouter,
    getRuntime,
    requestGateway: (method, params, ...options) => method === SESSION_NAMESPACE_METHOD
      ? constraints(params) : request(method, params, ...options),
  });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  db.close();
});
const ensure = (from = 'a', agentId = 'b', runId = 'user-run', call = 'call') =>
  coordinator.handle({
    requestId: call,
    operation: 'ensure',
    sessionKey: key(from),
    sourceRunId: runId,
    toolCallId: call,
    expiresAt: Date.now() + 8000,
    input: { agentId },
  });

function executionSelectionFixture(
  useCases = ['conversation', 'collaboration'],
  { cwd = '/fixture', nativeRoot = cwd }: { cwd?: string; nativeRoot?: string } = {},
) {
  db.prepare('DELETE FROM collaboration_rooms').run();
  const readSession = hostStore.getSession.bind(hostStore);
  const readAgent = hostStore.getAgent.bind(hostStore);
  vi.spyOn(hostStore, 'getSession').mockImplementation(id => {
    const session = readSession(id);
    return session && { ...session, title: 'Source', cwd, permissionMode: 'full', executionMode: 'local' };
  });
  let selection: AgentExecutionSelection = {
    runtimeId: 'acp-claude', model: { kind: 'native', id: 'original-model' },
  };
  let selectionRevision = 4;
  const changeDefault = (next: AgentExecutionSelection) => {
    selection = next;
    selectionRevision += 1;
  };
  vi.spyOn(hostStore, 'getAgent').mockImplementation(id => {
    const agent = readAgent(id);
    return agent && id === 'b' ? { ...agent, executionSelection: selection, executionRevision: selectionRevision } : agent;
  });
  const bindings = new Map<string, SessionExecutionBindingMetadata>();
  hostStore.getSessionExecutionBinding = id => bindings.get(id) ?? null;
  const create = vi.fn((input: Parameters<NonNullable<CoworkStore['createSessionWithExecution']>>[0]) => {
    const created = hostStore.createSession(input.title, input.cwd, input.executionMode, [], input.agentId,
      input.permissionMode, input.modelRef);
    bindings.set(created.id, { ...input.execution, sessionId: created.id, agentId: input.agentId,
      ...(input.requirePolicyOwner ? { requiredPolicyOwnerId: 'agent-team' } : {}),
      expectedSessionKey: `agent:${input.agentId}:justdo:${created.id}`, state: 'preparing',
      preparedModelRef: input.execution.preparedModelRef ?? null, nativeBinding: null,
      revision: 1, createdAt: 1, updatedAt: 1 });
    return hostStore.getSession(created.id)!;
  });
  hostStore.createSessionWithExecution = create;
  prepare.mockImplementation(async id => {
    const prepared = preparedIdentity(id);
    const binding = bindings.get(id)!;
    bindings.set(id, { ...binding, state: 'confirmed', preparedModelRef: 'acp-claude/original-model',
      nativeBinding: { sessionKey: prepared.sessionKey, sessionId: prepared.gatewaySessionId,
        lifecycleRevision: 'revision-b', runtimeId: 'acp-claude', modelRef: 'acp-claude/original-model' },
      revision: binding.revision + 1 });
    return prepared;
  });
  request.mockImplementation(async (method, params) => method === 'collaboration.sourceSafety'
    ? { sessionKey: key('a'), sessionId: 'native-a', lifecycleRevision: 'revision-a', policyFingerprint: 'a'.repeat(64) }
    : method === 'collaboration.reserveSubject' ? { sessionKey: params.sessionKey, sessionId: params.sessionId,
      lifecycleRevision: params.lifecycleRevision }
    : method === 'acpx.agentRuntimes.list'
    ? { runtimes: [{ runtimeId: 'acp-claude', registered: true, verifiedUseCases: useCases, permissionModes: ['full'] }] }
    : method === 'acpx.agentRuntimes.resolve'
    ? { runtimeId: 'acp-claude', registered: true, modelRef: 'acp-claude/original-model',
        verifiedUseCases: useCases, permissionModes: ['full'] }
    : method === 'sessions.describe' ? { session: { ...deletionDescription(params).session,
        ...(params.key.includes(':b:') ? { agentRuntimeOverride: 'acp-claude',
          providerOverride: 'acp-claude', modelOverride: 'original-model', permissionMode: 'full',
           sessionRoot: nativeRoot } : {}),
      } } : { ok: true });
  const submit = (id = 'runtime-prepare', selector = 'b', expiresAt = Date.now() + 8000) => coordinator.handle({ requestId: id, operation: 'ensure',
    sessionKey: key('a'), sourceRunId: 'user-run', toolCallId: id, expiresAt,
    input: { agentId: selector } });
  return { create, submit, changeDefault, bindings, useCases };
}

it('freezes the selected assistant default before native member readiness checks', async () => {
  const f = executionSelectionFixture();
  const native = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === 'acpx.agentRuntimes.list')
      f.changeDefault({ runtimeId: 'acp-codex', model: { kind: 'native', id: 'new-default' } });
    return native(method, params);
  });
  await f.submit();
  expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'b',
    requirePolicyOwner: true,
    modelRef: 'acp-claude/original-model', execution: {
      selection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'original-model' } },
      sourceRevision: 4, origin: 'assistant-default', preparedModelRef: 'acp-claude/original-model',
    } }));
  expect(prepare).toHaveBeenCalledWith('peer-b', { requiredUseCase: 'collaboration' });
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: expect.objectContaining({ member: expect.objectContaining({ sessionId: 'peer-b' }) }),
  }));
});

it('atomically pins a live qualified runtime default before product session preparation', async () => {
  const fixture = executionSelectionFixture();
  const selection = { runtimeId: 'acp-claude', model: { kind: 'runtime-default' as const } };
  fixture.changeDefault(selection);
  const original = request.getMockImplementation()!;
  let qualified = false;
  request.mockImplementation(async (method, params) => {
    if (method === 'acpx.agentRuntimes.list' && !qualified) {
      return { runtimes: [{ runtimeId: 'acp-claude', registered: true, reason: 'runtime-policy-check-required',
        verifiedUseCases: [], permissionModes: [] }] };
    }
    if (method === 'acpx.agentRuntimes.resolve') {
      qualified = true;
      return { runtimeId: 'acp-claude', registered: true, modelRef: 'acp-claude/original-model',
        verifiedUseCases: ['conversation', 'collaboration'], permissionModes: ['full'] };
    }
    return original(method, params);
  });
  const prepareNative = prepare.getMockImplementation()!;
  prepare.mockImplementation(async id => {
    expect(fixture.bindings.get(id)).toMatchObject({ state: 'preparing', selection,
      preparedModelRef: 'acp-claude/original-model', nativeBinding: null });
    return prepareNative(id);
  });

  await fixture.submit('runtime-prepare', 'b', Date.now() + 45_000);

  expect(fixture.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    agentId: 'b', requirePolicyOwner: true, execution: {
      selection, sourceRevision: 5, origin: 'assistant-default', preparedModelRef: 'acp-claude/original-model',
    },
  }));
  const resolves = request.mock.calls.filter(([method]) => method === 'acpx.agentRuntimes.resolve');
  expect(resolves).toEqual([
    ['acpx.agentRuntimes.resolve', { runtimeId: selection.runtimeId, model: selection.model }, { timeoutMs: expect.any(Number) }],
  ]);
  expect(resolves[0][2].timeoutMs).toBeGreaterThan(30_000);
  expect(resolves[0][2].timeoutMs).toBeLessThanOrEqual(45_000);
  expect(prepare).toHaveBeenCalledExactlyOnceWith('peer-b', { requiredUseCase: 'collaboration' });
});

it('keeps a failed model probe with warm inventory out of the room so the same peer can be invited again', async () => {
  const fixture = executionSelectionFixture();
  const native = request.getMockImplementation()!;
  let accessible = false;
  request.mockImplementation(async (method, params) => {
    if (method === 'acpx.agentRuntimes.resolve' && !accessible) throw new Error('Model unavailable');
    return native(method, params);
  });

  await fixture.submit('unavailable-model');

  expect(fixture.create).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  expect(coordinator.read('a').room).toBeUndefined();

  accessible = true;
  await fixture.submit('model-restored');

  expect(fixture.create).toHaveBeenCalledOnce();
  expect(prepare).toHaveBeenCalledExactlyOnceWith('peer-b', { requiredUseCase: 'collaboration' });
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: expect.objectContaining({ member: expect.objectContaining({ sessionId: 'peer-b' }) }),
  }));
});

it('discovers a configured runtime peer and prepares it by target alias without a user profile', async () => {
  const fixture = executionSelectionFixture();
  const existingAgents = hostStore.listAgents();
  vi.spyOn(hostStore, 'listAgents').mockReturnValue(existingAgents.filter(agent => agent.id !== 'b'));
  hostStore.listRuntimeAgents = () => [{
    ...hostStore.getAgent('b')!,
    name: 'Claude Code',
    runtimeTargetId: 'claude',
  }];
  const native = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method !== 'acpx.agentRuntimes.list') return native(method, params);
    return { runtimes: [{
      runtimeId: 'acp-claude', target: 'claude', registered: true,
      verifiedUseCases: ['conversation', 'collaboration'], permissionModes: ['full'],
    }] };
  });

  try {
    await coordinator.handle({ requestId: 'lookup-runtime', operation: 'members', sessionKey: key('a') });
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'lookup-runtime',
      result: expect.objectContaining({ available: expect.arrayContaining([
        expect.objectContaining({ agentId: 'b', name: 'Claude Code', useCases: ['collaboration'] }),
      ]) }),
    });
    expect(fixture.create).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();

    await fixture.submit('ensure-runtime', ' CLAUDE ');
    expect(fixture.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: 'b' }));
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'ensure-runtime',
      result: expect.objectContaining({ member: expect.objectContaining({ agentId: 'b' }) }),
    });
  } finally {
    delete hostStore.listRuntimeAgents;
  }
});

it('reports an unavailable configured peer by name without attempting native creation', async () => {
  const fixture = executionSelectionFixture();
  hostStore.listRuntimeAgents = () => [{
    id: 'runtime-agent-opencode', name: 'OpenCode', description: '', model: '', enabled: true,
    runtimeTargetId: 'opencode',
    executionSelection: { runtimeId: 'acp-opencode', model: { kind: 'runtime-default' } },
  }];

  try {
    await coordinator.handle({ requestId: 'lookup-disabled-runtime', operation: 'members', sessionKey: key('a') });
    const diagnostic = { name: 'OpenCode', target: 'opencode' };
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'lookup-disabled-runtime',
      result: expect.objectContaining({
        unavailable: [{ ...diagnostic, reasons: {
          collaboration: 'team-runtime-unregistered', discussion: 'team-runtime-unregistered',
        } }],
      }),
    });
    await fixture.submit('ensure-disabled-runtime', ' OpenCode ');
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'ensure-disabled-runtime',
      result: {
        error: 'collaborationInvalidMembers',
        unavailable: [{ ...diagnostic, reasons: { collaboration: 'team-runtime-unregistered' } }],
      },
    });
    expect(fixture.create).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  } finally {
    delete hostStore.listRuntimeAgents;
  }
});

it('pins a new OpenClaw member to its provider model and never repins the existing member', async () => {
  const f = executionSelectionFixture();
  f.changeDefault({ runtimeId: 'openclaw', model: { kind: 'provider', ref: 'internal/original' } });
  hostStore.createSessionWithExecution = vi.fn(input => {
    const created = hostStore.createSession(input.title, input.cwd,
      input.executionMode, [], input.agentId, input.permissionMode, input.modelRef);
    return hostStore.getSession(created.id)!;
  });
  prepare.mockImplementation(async id => preparedIdentity(id));
  const native = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => method === 'sessions.describe' && params.key.includes(':b:')
    ? { session: { ...deletionDescription(params).session, agentRuntimeOverride: 'openclaw',
        providerOverride: 'internal', modelOverride: 'original' } } : native(method, params));
  await f.submit();
  expect(prepare).toHaveBeenCalledExactlyOnceWith('peer-b', { modelRef: 'internal/original' });
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: expect.objectContaining({ member: expect.objectContaining({ sessionId: 'peer-b' }) }),
  }));
  f.changeDefault({ runtimeId: 'acp-codex', model: { kind: 'native', id: 'new-default' } });
  await f.submit('read-original-builtin');
  expect(prepare).toHaveBeenCalledOnce();
});

it('does not admit a conversation-only runtime as a Team member', async () => {
  const f = executionSelectionFixture(['conversation']);
  await f.submit();
  expect(f.create).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamExecutionRuntimeNotVerified' },
  }));
});

it('does not route external defaults through the legacy manual room creation API', async () => {
  const f = executionSelectionFixture();
  await expect(coordinator.create('a', ['a', 'b'])).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(f.create).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  expect(db.prepare('SELECT id FROM cowork_sessions WHERE id = ?').get('peer-b')).toBeUndefined();
});

it('freezes builtin manual-create intent across profile changes and preserves an existing source runtime', async () => {
  db.prepare('DELETE FROM collaboration_rooms').run();
  const readAgent = hostStore.getAgent.bind(hostStore);
  let changed = false;
  vi.spyOn(hostStore, 'getAgent').mockImplementation(id => ({ ...readAgent(id)!, executionRevision: changed ? 2 : 1,
    executionSelection: id === 'a' || changed ? { runtimeId: 'acp-claude', model: { kind: 'native', id: 'sonnet' } }
      : { runtimeId: 'openclaw', model: { kind: 'provider', ref: 'internal/original' } } }));
  const create = vi.fn((input: Parameters<NonNullable<CoworkStore['createSessionWithExecution']>>[0]) =>
    hostStore.createSession(input.title, input.cwd, input.executionMode, [], input.agentId, input.permissionMode, input.modelRef));
  hostStore.createSessionWithExecution = create;
  request.mockImplementation(async (method, params) => {
    if (method === 'collaboration.health') { changed = true; return { version: 2 }; }
    return method === 'sessions.describe' ? { session: { ...deletionDescription(params).session,
      agentRuntime: { id: 'openclaw', source: 'session-key' }, modelProvider: 'internal', model: 'source-original' } } : { ok: true };
  });
  await coordinator.create('a', ['a', 'b']);
  expect(hostStore.getAgent('b')!.executionSelection!.runtimeId).toBe('acp-claude');
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentId: 'b', modelRef: 'internal/original',
    execution: { selection: { runtimeId: 'openclaw', model: { kind: 'provider', ref: 'internal/original' } },
      sourceRevision: 1, origin: 'assistant-default' } }));
  expect(prepare).toHaveBeenCalledWith('a');
  expect(prepare).toHaveBeenCalledWith('peer-b', { modelRef: 'internal/original' });
});

it('rejects an actually external manual-create source even when its current profile is builtin', async () => {
  db.prepare('DELETE FROM collaboration_rooms').run();
  request.mockImplementation(async (method, params) => method === 'sessions.describe'
    ? { session: { ...deletionDescription(params).session,
      agentRuntime: { id: 'acp-claude', source: 'session-key' }, modelProvider: 'acp-claude', model: 'sonnet' } }
    : { version: 2 });
  await expect(coordinator.create('a', ['a', 'b'])).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(prepare).not.toHaveBeenCalled();
  expect(coordinator.read('a').room).toBeUndefined();
});

it('rejects an unsupported source ceiling before creating an external collaboration member', async () => {
  const f = executionSelectionFixture();
  const native = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === 'collaboration.sourceSafety') throw new Error('teamCollaborationSourcePolicyUnsupported');
    return native(method, params);
  });
  await f.submit();
  expect(f.create).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamCollaborationSourcePolicyUnsupported' },
  }));
});

it.each(['acpx.agentRuntimes.list', 'acpx.agentRuntimes.resolve'])('rechecks source policy after %s before allocating a member', async changedDuring => {
  const f = executionSelectionFixture();
  const native = request.getMockImplementation()!;
  let changed = false;
  request.mockImplementation(async (method, params) => {
    const result = await native(method, params);
    if (method === changedDuring) changed = true;
    return method === 'collaboration.sourceSafety' && changed
      ? { ...result, policyFingerprint: 'b'.repeat(64) } : result;
  });
  await f.submit();
  expect(f.create).not.toHaveBeenCalled();
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamCollaborationSourcePolicyUnsupported' },
  }));
});

it('rechecks revoked source restrictions for existing members and direct native sends', async () => {
  const f = executionSelectionFixture();
  await f.submit();
  const native = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === 'collaboration.sourceSafety') throw new Error('teamCollaborationSourcePolicyUnsupported');
    return native(method, params);
  });
  await f.submit('existing-source-revoked');
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamCollaborationSourcePolicyUnsupported' },
  }));
  await coordinator.handle({ requestId: 'send-source-revoked', operation: 'native-send', sessionKey: key('a'),
    sourceRunId: 'user-run', toolCallId: 'send-call', expiresAt: Date.now() + 8000,
    input: { sessionKey: 'agent:b:justdo:peer-b', message: 'Read the task' } });
  expect(coordinator.read('a').deliveries).toEqual([]);
  expect(f.create).toHaveBeenCalledOnce();
  expect(prepare).toHaveBeenCalledOnce();
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamCollaborationSourcePolicyUnsupported' },
  }));
});

it('does not turn subject ceiling ownership into an incoming Team delivery for an unrelated native run', async () => {
  const f = executionSelectionFixture();
  await f.submit();
  await coordinator.handle({ requestId: 'unrelated-member-send', operation: 'native-send',
    sessionKey: 'agent:b:justdo:peer-b', sourceRunId: 'independent-native-run', toolCallId: 'member-call',
    expiresAt: Date.now() + 8000, runtimeEvidence: { runtimeId: 'acp-claude', verifiedUseCases: ['conversation', 'collaboration'] },
    input: { sessionKey: key('a'), message: 'Return to the organizer' } });
  expect(coordinator.read('a').deliveries).toEqual([]);
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'collaborationOrganizerRequired' },
  }));
});

it('uses the explicit public session runtime projection without treating historical producers as selection', async () => {
  const f = executionSelectionFixture();
  const native = request.getMockImplementation()!;
  let source = 'session-key';
  request.mockImplementation(async (method, params) => {
    const result = await native(method, params);
    if (method !== 'sessions.describe' || !params.key.includes(':b:')) return result;
    const { agentRuntimeOverride: _runtime, providerOverride: _provider, modelOverride: _model, ...row } = result.session;
    return { session: { ...row, agentRuntime: { id: 'acp-claude', source },
      modelProvider: 'acp-claude', model: 'original-model' } };
  });
  await f.submit();
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: expect.objectContaining({ member: expect.objectContaining({ sessionId: 'peer-b' }) }),
  }));
  source = 'session';
  await f.submit('historical-runtime');
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamExecutionRuntimeNotVerified' },
  }));
});

it('reconciles an uncertain runtime member without replacing its frozen selection or repeating native preparation', async () => {
  const f = executionSelectionFixture();
  prepare.mockRejectedValueOnce(new Error('Native preparation outcome unknown'));
  await f.submit();
  f.bindings.set('peer-b', { ...f.bindings.get('peer-b')!, state: 'unknown' });
  await f.submit('read-original-intent');
  expect(f.create).toHaveBeenCalledOnce();
  expect(prepare).toHaveBeenCalledOnce();
  expect(f.create.mock.calls[0][0].execution.selection.runtimeId).toBe('acp-claude');
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamFeatureStatusUnknown' },
  }));
});

it('rechecks fixed runtime readiness without acquiring a changed assistant default', async () => {
  const f = executionSelectionFixture();
  await f.submit();
  const native = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => method === 'acpx.agentRuntimes.list'
    ? { runtimes: [{ runtimeId: 'acp-claude', registered: true, reason: 'runtime-policy-check-required' }] }
    : native(method, params));
  f.changeDefault({ runtimeId: 'acp-codex', model: { kind: 'runtime-default' } });
  await f.submit('read-confirmed-intent', 'b', Date.now() + 45_000);
  expect(f.create).toHaveBeenCalledOnce();
  expect(prepare).toHaveBeenCalledOnce();
  const fixedResolve = request.mock.calls.findLast(([method]) => method === 'acpx.agentRuntimes.resolve');
  expect(fixedResolve?.[1]).toEqual({ runtimeId: 'acp-claude', model: { kind: 'native', id: 'original-model' } });
  expect(fixedResolve?.[2].timeoutMs).toBeGreaterThan(30_000);
  expect(fixedResolve?.[2].timeoutMs).toBeLessThanOrEqual(45_000);
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: expect.objectContaining({ member: expect.objectContaining({ sessionId: 'peer-b' }) }),
  }));
  request.mockImplementation(native);
  f.useCases.splice(1, 1);
  await f.submit('revoked-collaboration');
  expect(prepare).toHaveBeenCalledOnce();
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamExecutionRuntimeNotVerified' },
  }));
});

it.each(['sessionId', 'lifecycleRevision', 'modelRef'] as const)(
  'rejects a confirmed member whose fixed %s no longer matches native facts', async field => {
    const f = executionSelectionFixture();
    await f.submit();
    const binding = f.bindings.get('peer-b')!;
    f.bindings.set('peer-b', { ...binding, nativeBinding: { ...binding.nativeBinding!, [field]: 'changed' } });
    await f.submit(`mismatch-${field}`);
    expect(prepare).toHaveBeenCalledOnce();
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
      result: { error: 'teamFeatureStatusUnknown' },
    }));
  },
);

it('does not authorize an alternative native runtime without a fixed product binding', async () => {
  const f = executionSelectionFixture();
  await f.submit();
  f.bindings.delete('peer-b');
  await f.submit('missing-fixed-binding');
  expect(prepare).toHaveBeenCalledOnce();
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamExecutionRuntimeNotVerified' },
  }));
});

it('rejects an external member whose native workspace or permission changed', async () => {
  const f = executionSelectionFixture();
  await f.submit();
  const describe = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    const response = await describe(method, params);
    return method === 'sessions.describe' && params.key.includes(':b:')
      ? { session: { ...response.session, sessionRoot: '/different', permissionMode: 'guarded' } } : response;
  });
  await f.submit('changed-native-boundary');
  expect(prepare).toHaveBeenCalledOnce();
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: 'teamExecutionRuntimeNotVerified' },
  }));
});

it('prepares an external peer from a workspace alias and rejects a different native directory', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'team-collaboration-'));
  try {
    const project = path.join(root, 'project');
    mkdirSync(project);
    const alias = path.join(root, 'alias');
    symlinkSync(project, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const nativeRoot = realpathSync(alias);
    expect(nativeRoot).not.toBe(alias);
    const fixture = executionSelectionFixture(undefined, { cwd: alias, nativeRoot });

    await fixture.submit();

    expect(fixture.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cwd: alias }));
    expect(request).toHaveBeenCalledWith('collaboration.reserveSubject', expect.objectContaining({
      sessionKey: 'agent:b:justdo:peer-b', sessionRoot: nativeRoot,
    }));
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
      result: { member: expect.objectContaining({ agentId: 'b' }), organizer: expect.anything() },
    }));

    const describe = request.getMockImplementation()!;
    const differentRoot = realpathSync(root);
    request.mockImplementation(async (method, params) => {
      const response = await describe(method, params);
      return method === 'sessions.describe' && params.key.includes(':b:')
        ? { session: { ...response.session, sessionRoot: differentRoot } } : response;
    });
    await fixture.submit('different-native-root');
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
      result: { error: 'teamExecutionRuntimeNotVerified' },
    }));
    expect(request.mock.calls.filter(([method]) => method === 'collaboration.reserveSubject')).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(['unknown', 'revoked'] as const)('does not bypass %s member readiness by sending directly', async cause => {
  const f = executionSelectionFixture();
  if (cause === 'unknown') prepare.mockRejectedValueOnce(new Error('Native preparation outcome unknown'));
  await f.submit();
  if (cause === 'unknown') f.bindings.set('peer-b', { ...f.bindings.get('peer-b')!, state: 'unknown' });
  else f.useCases.splice(1, 1);
  await coordinator.handle({ requestId: 'direct-send', operation: 'native-send', sessionKey: key('a'),
    sourceRunId: 'user-run', toolCallId: 'send-call', expiresAt: Date.now() + 8000,
    input: { sessionKey: 'agent:b:justdo:peer-b', message: 'Work on the task' } });
  expect(coordinator.read('a').deliveries).toEqual([]);
  expect(prepare).toHaveBeenCalledOnce();
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({
    result: { error: cause === 'unknown' ? 'teamFeatureStatusUnknown' : 'teamExecutionRuntimeNotVerified' },
  }));
});

it('publishes the accepted Native delivery after recording its exact run', async () => {
  metadata.beginRound('room', 'user-turn', 'a');
  const delivery = metadata.enqueue('room', 'user-turn', key('a'), 'pending-send', 'user-run', {
    to: 'b', message: 'Work requiring a first-tool question',
  });
  metadata.transition(delivery.id, 'queued', 'dispatching');
  await coordinator.handle({
    requestId: 'native-ack', operation: 'native-result', sessionKey: key('a'),
    sourceRunId: 'user-run', toolCallId: 'pending-send',
    input: { deliveryId: delivery.id, status: 'accepted', runId: 'actual-peer-run' },
  });
  expect(metadata.getDelivery(delivery.id)).toMatchObject({ state: 'accepted', runId: 'actual-peer-run' });
  expect(notifyChanged).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith('collaboration.resolve', {
    requestId: 'native-ack', result: { ok: true },
  });
});

describe('point-scoped collaboration creation and cleanup', () => {
  it('returns the anchor organizer on discovery and preparation, including to a peer', async () => {
    for (const source of ['a', 'b']) {
      await coordinator.handle({ requestId: `lookup-${source}`, operation: 'members', sessionKey: key(source) });
      expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
        requestId: `lookup-${source}`,
        result: expect.objectContaining({ organizer: { agentId: 'a', name: 'a', sessionKey: key('a') } }),
      });
    }
    await ensure();
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'call',
      result: {
        member: { agentId: 'b', sessionId: 'b', sessionKey: key('b') },
        organizer: { agentId: 'a', name: 'a', sessionKey: key('a') },
      },
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('keeps the exact organizer through a relay and its final return in one round', async () => {
    for (const [index, [from, to, runId]] of [
      ['a', 'b', 'user-run'],
      ['b', 'c', 'relay-0'],
      ['c', 'a', 'relay-1'],
    ].entries()) {
      await coordinator.handle({
        requestId: `send-${index}`, operation: 'native-send', sessionKey: key(from),
        sourceRunId: runId, toolCallId: `call-${index}`,
        input: { sessionKey: key(to), message: 'Bounded relay' },
      });
      expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
        requestId: `send-${index}`,
        result: expect.objectContaining({ routing: {
          organizerSessionKey: key('a'), senderSessionKey: key(from), recipientSessionKey: key(to),
        } }),
      });
      const delivery = coordinator.read('a').deliveries.find(item => item.toolCallId === `call-${index}`)!;
      expect(delivery.roundId).toBe('user-turn');
      expect(db.prepare('SELECT input_digest FROM collaboration_deliveries WHERE id = ?').get(delivery.id))
        .toEqual({ input_digest: createHash('sha256').update(JSON.stringify({ to, message: 'Bounded relay' })).digest('hex') });
      await coordinator.handle({
        requestId: `receipt-${index}`, operation: 'native-result', sessionKey: key(from),
        sourceRunId: runId, toolCallId: `call-${index}`,
        input: { deliveryId: delivery.id, status: 'accepted', runId: `relay-${index}` },
      });
    }
    expect(coordinator.read('a').deliveries).toHaveLength(3);
    expect(coordinator.read('a').rounds).toEqual([expect.objectContaining({ state: 'open' })]);
    expect(start).not.toHaveBeenCalled();
  });

  it('creates a room after only a current-source point read, without a roster RPC', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    request.mockImplementation(creationGateway);
    await coordinator.create('a', ['a', 'b']);
    expect(runtimeStatus).toHaveBeenCalledExactlyOnceWith('a', {
      forceRefresh: true, includeSubagents: true, targeted: true,
    });
    expect(request.mock.calls.some(([method]) => method === 'sessions.list')).toBe(false);
  });
  it('does not prepare any members when source status is unknown', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    request.mockImplementation(creationGateway);
    runtimeStatus.mockResolvedValue({ known: false, running: false });
    await expect(coordinator.create('a', ['a', 'b'])).rejects.toThrow('teamFeatureStatusUnknown');
    expect(prepare).not.toHaveBeenCalled();
  });
  it('does not copy an old source policy after the point read changes its owner', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    request.mockImplementation(creationGateway);
    runtimeStatus.mockImplementation(async () => {
      db.prepare("UPDATE cowork_sessions SET agent_id='c' WHERE id='a'").run();
      return { known: true, running: false, mainRunning: false, subagentRunning: false };
    });
    await expect(coordinator.create('a', ['a', 'b'])).rejects.toThrow('collaborationStateConflict');
    expect(prepare).not.toHaveBeenCalled();
    expect(coordinator.read('a').room).toBeUndefined();
  });
  it('does not prepare through a replacement router after an old point read', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    request.mockImplementation(creationGateway);
    const replacement = { ...getRouter() };
    runtimeStatus.mockImplementation(async () => {
      getRouter.mockReturnValue(replacement);
      return { known: true, running: false, mainRunning: false, subagentRunning: false };
    });
    await expect(coordinator.create('a', ['a', 'b'])).rejects.toThrow('teamFeatureStatusUnknown');
    expect(prepare).not.toHaveBeenCalled();
    expect(coordinator.read('a').room).toBeUndefined();
  });
  it('keeps late native preparation unconfirmed instead of deleting through a new router', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    request.mockImplementation(creationGateway);
    const replacement = { ...getRouter() };
    prepare.mockImplementationOnce(async () => { getRouter.mockReturnValue(replacement); });
    await expect(coordinator.create('a', ['a', 'b'])).rejects.toThrow('teamFeatureStatusUnknown');
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(coordinator.read('a').room?.members).toHaveLength(2);
    expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  });
  it('does not prepare after the native connection retires on the same router', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    request.mockImplementation(creationGateway);
    runtimeStatus.mockImplementation(async () => {
      creationContextCurrent.mockReturnValue(false);
      return { known: true, running: false, mainRunning: false, subagentRunning: false };
    });
    await expect(coordinator.create('a', ['a', 'b'])).rejects.toThrow('teamFeatureStatusUnknown');
    expect(prepare).not.toHaveBeenCalled();
    expect(coordinator.read('a').room).toBeUndefined();
  });
  it('keeps an old-client preparation unknown when the same router reconnects', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    request.mockImplementation(creationGateway);
    const router = getRouter();
    prepare.mockImplementationOnce(async () => { creationContextCurrent.mockReturnValue(false); });
    await expect(coordinator.create('a', ['a', 'b'])).rejects.toThrow('teamFeatureStatusUnknown');
    expect(getRouter()).toBe(router);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(coordinator.read('a').room?.members).toHaveLength(2);
    expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  });
  it.each(['reject', 'retire'] as const)(
    'preserves both peer intents when the final native prepare becomes %s', async outcome => {
      db.prepare('DELETE FROM collaboration_rooms').run();
      request.mockImplementation(creationGateway);
      prepare.mockImplementation(async id => {
        if (id !== 'peer-c') return;
        if (outcome === 'reject') throw new Error('Native preparation outcome unknown');
        creationContextCurrent.mockReturnValue(false);
      });
      await expect(coordinator.create('a', ['a', 'b', 'c'])).rejects.toThrow(
        outcome === 'reject' ? 'Native preparation outcome unknown' : 'teamFeatureStatusUnknown',
      );
      expect(prepare.mock.calls.map(([id]) => id)).toEqual(['a', 'peer-b', 'peer-c']);
      expect(coordinator.read('a').room?.members.map(member => member.sessionId))
        .toEqual(['a', 'peer-b', 'peer-c']);
      for (const id of ['peer-b', 'peer-c']) expect(hostStore.getSession(id)).toBeTruthy();
      expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
      prepare.mockClear();
      // Existing intent can be read; its presence is not native execution admission.
      expect((await coordinator.create('a', ['a', 'b', 'c'])).room?.members).toHaveLength(3);
      expect(prepare).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    },
  );
  it('deletes only exact idle member incarnations without a roster RPC', async () => {
    enableDeletion();
    await expect(coordinator.deleteTask('a')).resolves.toBe(true);
    for (const id of ['a', 'b', 'c']) {
      expect(runtimeStatus).toHaveBeenCalledWith(id, {
        forceRefresh: true, includeSubagents: true, targeted: true,
        expectedSessionId: `native-${id}`, expectedLifecycleRevision: `revision-${id}`,
      });
      expect(request).toHaveBeenCalledWith('sessions.delete', {
        key: key(id), agentId: id, expectedSessionId: `native-${id}`,
        expectedLifecycleRevision: `revision-${id}`,
      });
    }
    expect(request.mock.calls.some(([method]) => method === 'sessions.list')).toBe(false);
    expect(runtimeStatus.mock.calls.every(([, options]) => options.targeted && !options.fullScan)).toBe(true);
  });
  it.each([undefined, null, '', 0])('does not delete a member without a string CAS revision: %s', async revision => {
    enableDeletion();
    request.mockImplementation(async (method, params) => method === 'sessions.describe'
      ? { session: { ...deletionDescription(params).session, lifecycleRevision: revision } } : { ok: true });
    await expect(coordinator.deleteTask('a')).rejects.toThrow('collaborationDeletePending');
    expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  });
  it('rejects a replacement of a historically bound member rather than deleting it', async () => {
    enableDeletion();
    const original = hostStore.getSession.bind(hostStore);
    vi.spyOn(hostStore, 'getSession').mockImplementation(id => {
      const session = original(id);
      return session && id === 'a' ? { ...session, historyBinding: {
        sessionKey: key(id), nativeSessionId: 'previous-native-a',
      } } : session;
    });
    await expect(coordinator.deleteTask('a')).rejects.toThrow('collaborationDeletePending');
    expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  });
  it('recognizes only an explicit absent member and never deletes its key', async () => {
    enableDeletion();
    request.mockImplementation(async (method, params) => method === 'sessions.describe'
      ? params.key === key('a') ? { session: null } : deletionDescription(params) : { ok: true });
    await coordinator.deleteTask('a');
    expect(request.mock.calls.filter(([method]) => method === 'sessions.delete')
      .map(([, params]) => params.key)).toEqual([key('b'), key('c')]);
  });
  it('keeps all members when the response context retires during inspection', async () => {
    enableDeletion();
    let current = true;
    getRuntime.mockReturnValue({ captureGatewayResponseContext: () => ({ isCurrent: () => current }) } as unknown as OpenClawRuntimeAdapter);
    request.mockImplementation(async (method, params) => {
      if (method === 'sessions.describe') { current = false; return deletionDescription(params); }
      return { ok: true };
    });
    await expect(coordinator.deleteTask('a')).rejects.toThrow('collaborationDeletePending');
    expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  });
});

describe('individual collaboration member cancellation', () => {
  const input = {
    sourceSessionId: 'a',
    roomId: 'room',
    targetSessionKey: key('b'),
    nativeSessionId: 'native-b',
    runId: 'peer-run',
  };
  const available = () => {
    request.mockImplementation(async method =>
      method === 'sessions.describe'
        ? { session: { key: key('b'), sessionId: 'native-b', activeRunIds: ['peer-run'] } }
        : { ok: true, status: 'aborted', abortedRunId: 'peer-run' },
    );
  };
  it('uses exact native cancellation without stopping other peers, closing rounds or inventing terminal proof', async () => {
    available();
    metadata.beginRound('room', 'user-run', 'a');
    await expect(coordinator.stopMember(input)).resolves.toBeUndefined();
    expect(request).toHaveBeenLastCalledWith('sessions.abort', {
      key: key('b'),
      runId: 'peer-run',
    });
    expect(stop).not.toHaveBeenCalled();
    expect(stopDiscussions).not.toHaveBeenCalled();
    expect(metadata.rounds('room')[0].state).toBe('open');
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM collaboration_execution_receipts').get(),
    ).toEqual({ count: 0 });
  });

  it.each([
    { sourceSessionId: 'b' },
    { roomId: 'other-room' },
    { targetSessionKey: key('outsider') },
    { runId: '' },
    { runId: 123 },
    { clearQueued: true },
  ])('rejects invalid or unrelated identities before native cancellation: %j', async override => {
    available();
    await expect(coordinator.stopMember({ ...input, ...override })).rejects.toThrow();
    expect(request.mock.calls.some(([method]) => method === 'sessions.abort')).toBe(false);
  });

  it.each([
    { key: key('c') },
    { sessionId: 'replacement-native' },
    { activeRunIds: ['replacement-run'] },
    { activeRunIds: [] },
  ])('refuses stale native snapshots without cancelling replacement work: %j', async override => {
    request.mockResolvedValue({
      session: { key: key('b'), sessionId: 'native-b', activeRunIds: ['peer-run'], ...override },
    });
    await expect(coordinator.stopMember(input)).rejects.toThrow('collaborationStateConflict');
    expect(request.mock.calls.some(([method]) => method === 'sessions.abort')).toBe(false);
  });

  it('rechecks membership after the asynchronous native read', async () => {
    available();
    request.mockImplementation(async () => {
      metadata.markMemberDeleted('room', 'b');
      return { session: { key: key('b'), sessionId: 'native-b', activeRunIds: ['peer-run'] } };
    });
    await expect(coordinator.stopMember(input)).rejects.toThrow('collaborationInvalidRecipient');
    expect(request).toHaveBeenCalledOnce();
  });

  it('uses the native live history identity when an embedded owner omits the complete run set', async () => {
    request.mockImplementation(async method => {
      if (method === 'sessions.describe')
        return { session: { key: key('b'), sessionId: 'native-b', hasActiveRun: true } };
      if (method === 'chat.history')
        return {
          sessionId: 'native-b',
          sessionInfo: { key: key('b'), sessionId: 'native-b' },
          inFlightRun: { runId: 'peer-run' },
          messages: [{ content: 'Never retained by the coordinator' }],
        };
      return { ok: true, status: 'aborted', abortedRunId: 'peer-run' };
    });
    await expect(coordinator.stopMember(input)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith('chat.history', {
      sessionKey: key('b'),
      limit: 1,
      maxBytes: 16_384,
    });
    expect(request).toHaveBeenLastCalledWith('sessions.abort', {
      key: key('b'),
      runId: 'peer-run',
    });
    expect(stop).not.toHaveBeenCalled();
  });

  it.each([
    { sessionId: 'replacement' },
    { sessionInfo: { key: key('c'), sessionId: 'native-b' } },
    { sessionInfo: { key: key('b'), sessionId: 'replacement' } },
    { inFlightRun: { runId: 'replacement-run' } },
    { inFlightRun: undefined },
  ])('rejects mismatched embedded live identities before cancellation: %j', async override => {
    request.mockImplementation(async method =>
      method === 'sessions.describe'
        ? { session: { key: key('b'), sessionId: 'native-b', hasActiveRun: true } }
        : {
            sessionId: 'native-b',
            sessionInfo: { key: key('b'), sessionId: 'native-b' },
            inFlightRun: { runId: 'peer-run' },
            ...override,
          },
    );
    await expect(coordinator.stopMember(input)).rejects.toThrow('collaborationStateConflict');
    expect(request.mock.calls.some(([method]) => method === 'sessions.abort')).toBe(false);
  });

  it('refuses missing active evidence instead of cancelling by session key', async () => {
    request.mockResolvedValue({
      session: { key: key('b'), sessionId: 'native-b', hasActiveRun: false },
    });
    await expect(coordinator.stopMember(input)).rejects.toThrow('collaborationStateConflict');
    expect(request).toHaveBeenCalledOnce();
  });

  it('rechecks ownership after reading the embedded live snapshot', async () => {
    request.mockImplementation(async method => {
      if (method === 'sessions.describe')
        return { session: { key: key('b'), sessionId: 'native-b', hasActiveRun: true } };
      metadata.markMemberDeleted('room', 'b');
      return {
        sessionId: 'native-b',
        sessionInfo: { key: key('b'), sessionId: 'native-b' },
        inFlightRun: { runId: 'peer-run' },
      };
    });
    await expect(coordinator.stopMember(input)).rejects.toThrow('collaborationInvalidRecipient');
    expect(request.mock.calls.some(([method]) => method === 'sessions.abort')).toBe(false);
  });

  it.each([
    { ok: false, status: 'aborted', abortedRunId: 'peer-run' },
    { ok: true, status: 'pending', abortedRunId: 'peer-run' },
    { ok: true, status: 'aborted', abortedRunId: 'other-run' },
  ])('does not report an unconfirmed or mismatched Stop as success: %j', async result => {
    available();
    request.mockImplementation(async method =>
      method === 'sessions.describe'
        ? { session: { key: key('b'), sessionId: 'native-b', activeRunIds: ['peer-run'] } }
        : result,
    );
    await expect(coordinator.stopMember(input)).rejects.toThrow('collaborationStopFailed');
  });

  it('accepts an exact run finishing before cancellation without fabricating an outcome', async () => {
    available();
    request
      .mockResolvedValueOnce({
        session: { key: key('b'), sessionId: 'native-b', activeRunIds: ['peer-run'] },
      })
      .mockResolvedValueOnce({ ok: true, status: 'no-active-run', abortedRunId: null });
    await expect(coordinator.stopMember(input)).resolves.toBeUndefined();
    expect(stop).not.toHaveBeenCalled();
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM collaboration_execution_receipts').get(),
    ).toEqual({ count: 0 });
  });
});

it('joins all member cancellations and duplicate room Stops before reporting a partial failure', async () => {
  let release!: () => void;
  stop.mockImplementation(id =>
    id === 'b'
      ? Promise.reject(new Error('b unavailable'))
      : id === 'c'
        ? new Promise<void>(resolve => (release = resolve))
        : Promise.resolve(),
  );
  const first = coordinator.stop('a');
  const second = coordinator.stop('a');
  const firstOutcome = vi.fn();
  const secondOutcome = vi.fn();
  const observedFirst = first.catch(firstOutcome);
  const observedSecond = second.catch(secondOutcome);
  await Promise.resolve();
  await Promise.resolve();
  expect(firstOutcome).not.toHaveBeenCalled();
  expect(secondOutcome).not.toHaveBeenCalled();
  expect(stop.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c']);
  release();
  await Promise.all([observedFirst, observedSecond]);
  expect(firstOutcome).toHaveBeenCalledWith(expect.objectContaining({ message: 'b unavailable' }));
  expect(secondOutcome).toHaveBeenCalledWith(expect.objectContaining({ message: 'b unavailable' }));
});

describe('direct member message preparation', () => {
  const currentContext = vi.fn(() => true);
  const input = {
    sourceSessionId: 'a',
    roomId: 'room',
    targetSessionKey: key('b'),
    nativeSessionId: 'native-b',
  };
  const available = () => {
    currentContext.mockReset().mockReturnValue(true);
    getRuntime.mockReturnValue({
      captureGatewayResponseContext: () => ({ isCurrent: currentContext }),
      getPlanMode: async () => ({ enabled: false }),
      getGoalExecution: () => null,
    } as unknown as OpenClawRuntimeAdapter);
    request.mockImplementation(async (method, params) =>
      method === 'collaboration.health'
        ? { version: 2 }
        : {
            session: {
              key: params.key,
              sessionId: `native-${params.key.split(':')[1]}`,
              lifecycleRevision: `revision-${params.key.split(':')[1]}`,
            },
          },
    );
  };
  it.each(['waiting', 'stopped'])(
    'allows neutral no-Goal %s snapshots for both source and member',
    async phase => {
      available();
      getRuntime.mockReturnValue({
        captureGatewayResponseContext: () => ({ isCurrent: currentContext }),
        getPlanMode: async () => ({ enabled: false }),
        getGoalExecution: (sessionId: string) => ({
          sessionId,
          phase,
          continuationCount: 0,
          updatedAt: Date.now(),
        }),
      } as unknown as OpenClawRuntimeAdapter);
      await expect(coordinator.prepareContinuation(input)).resolves.toMatchObject({
        targetSessionId: 'b',
      });
      expect(start).not.toHaveBeenCalled();
    },
  );
  it.each([
    { phase: 'waiting', goalId: 'goal' },
    { phase: 'running' },
    { phase: 'waiting', identityPending: true },
    { phase: 'stopped', goalId: 'goal' },
    { phase: 'stopped', identityPending: true },
  ])('refuses non-neutral Goal execution evidence %j', snapshot => {
    available();
    getRuntime.mockReturnValue({
      captureGatewayResponseContext: () => ({ isCurrent: currentContext }),
      getPlanMode: async () => ({ enabled: false }),
      getGoalExecution: () => snapshot,
    } as unknown as OpenClawRuntimeAdapter);
    return expect(coordinator.prepareContinuation(input)).rejects.toThrow(
      'collaborationContinuationUnavailable',
    );
  });
  it('refuses a replaced native member even when its product key is unchanged', async () => {
    available();
    await expect(
      coordinator.prepareContinuation({ ...input, nativeSessionId: 'old-member' }),
    ).rejects.toThrow('collaborationInvalidRecipient');
    expect(start).not.toHaveBeenCalled();
  });
  it('rejects a target member Goal without sending through the source', async () => {
    available();
    request.mockImplementation(async (method, params) =>
      method === 'collaboration.health'
        ? { version: 2 }
        : {
            session: {
              key: params.key,
              sessionId: params.key === key('b') ? 'native-b' : 'native-a',
              lifecycleRevision: `revision-${params.key.split(':')[1]}`,
              ...(params.key === key('b') ? { goal: { id: 'member-goal' } } : {}),
            },
          },
    );
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow(
      'collaborationContinuationUnavailable',
    );
    expect(start).not.toHaveBeenCalled();
  });
  it('prepares the exact source and target without starting or forwarding any execution', async () => {
    available();
    await expect(coordinator.prepareContinuation(input)).resolves.toEqual({
      sourceSessionId: 'a',
      roomId: 'room',
      targetSessionKey: key('b'),
      sourceAgentId: 'a',
      targetAgentId: 'b',
      targetSessionId: 'b',
      controlGeneration: expect.any(String),
    });
    expect(start).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([method]) => method === 'chat.send')).toBe(false);
  });
  it('invalidates the original preparation across completed and repeated whole-team stops', async () => {
    available();
    const prepared = await coordinator.prepareContinuation(input);
    for (let attempt = 0; attempt < 2; attempt++) {
      await coordinator.stop('a');
      await expect(
        coordinator.prepareContinuation({
          ...input,
          expectedControlGeneration: prepared.controlGeneration,
        }),
      ).rejects.toThrow('collaborationStateConflict');
    }
    const fresh = await coordinator.prepareContinuation(input);
    expect(fresh.controlGeneration).not.toBe(prepared.controlGeneration);
    expect(start).not.toHaveBeenCalled();
  });
  it('rejects a stop that finishes during the final asynchronous admission check', async () => {
    available();
    const prepared = await coordinator.prepareContinuation(input);
    runtimeStatus.mockImplementationOnce(async () => {
      await coordinator.stop('a');
      return { known: true, running: false };
    });
    await expect(
      coordinator.prepareContinuation({
        ...input,
        expectedControlGeneration: prepared.controlGeneration,
      }),
    ).rejects.toThrow('collaborationStateConflict');
    expect(start).not.toHaveBeenCalled();
  });
  it('admits a new user request after native idle without settling or replaying an old accepted return', async () => {
    // The worker completed, but its accepted return to the source lost the
    // terminal event (for example, a native database error before model start).
    available();
    metadata.beginRound('room', 'old-round', 'a');
    const work = metadata.enqueue('room', 'old-round', key('a'), 'work-call', 'old-source', {
      to: 'b',
      message: 'Write the first draft',
    });
    metadata.transition(work.id, 'queued', 'dispatching');
    metadata.transition(work.id, 'dispatching', 'accepted', 'worker-run');
    coordinator.observeExecution({
      sessionKey: key('b'),
      runId: 'worker-run',
      stream: 'lifecycle',
      data: { phase: 'end', executionSettled: true },
    });
    const reply = metadata.enqueue('room', 'old-round', key('b'), 'reply-call', 'worker-run', {
      to: 'a',
      message: 'The first draft is ready',
      inReplyTo: work.id,
    });
    metadata.transition(reply.id, 'queued', 'dispatching');
    metadata.transition(reply.id, 'dispatching', 'accepted', 'unconfirmed-return');
    metadata.sealRound('room', 'old-round', 'old-source');
    const before = coordinator.read('a');

    await expect(
      coordinator.prepareContinuation({ ...input, priorDeliveryId: work.id }),
    ).resolves.toMatchObject({ targetSessionId: 'b', priorDeliveryId: work.id });

    expect(runtimeStatus.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c']);
    expect(runtimeStatus).toHaveBeenCalledWith('b', {
      includeSubagents: true,
      forceRefresh: true,
      targeted: true,
      expectedSessionId: 'native-b',
      expectedLifecycleRevision: 'revision-b',
    });
    expect(coordinator.read('a')).toEqual(before);
    expect(coordinator.read('a').deliveries.find(item => item.id === reply.id)).toMatchObject({
      state: 'accepted',
      runId: 'unconfirmed-return',
    });
    expect(
      coordinator.read('a').deliveries.find(item => item.id === reply.id)?.executionOutcome,
    ).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      'collaboration.health',
      'sessions.describe',
      'sessions.describe',
      'sessions.describe',
      'sessions.describe',
      'sessions.describe',
    ]);
  });
  it.each(['queued', 'dispatching', 'unknown'] as const)(
    'still refuses an unresolved %s admission even when native sessions appear idle',
    state => {
      available();
      metadata.beginRound('room', 'old-round', 'a');
      const delivery = metadata.enqueue('room', 'old-round', key('a'), 'call', 'old-source', {
        to: 'b',
        message: 'Work',
      });
      if (state !== 'queued') metadata.transition(delivery.id, 'queued', 'dispatching');
      if (state === 'unknown') metadata.transition(delivery.id, 'dispatching', state);

      return expect(coordinator.prepareContinuation(input)).rejects.toThrow('agentBusy');
    },
  );
  it.each([
    { known: true, running: true },
    { known: false, running: false },
  ])('refuses an accepted execution when current native activity is %j', async status => {
    available();
    metadata.beginRound('room', 'old-round', 'a');
    const delivery = metadata.enqueue('room', 'old-round', key('a'), 'call', 'old-source', {
      to: 'b',
      message: 'Work',
    });
    metadata.transition(delivery.id, 'queued', 'dispatching');
    metadata.transition(delivery.id, 'dispatching', 'accepted', 'worker-run');
    runtimeStatus.mockImplementation(async id =>
      id === 'b' ? status : { known: true, running: false },
    );

    await expect(coordinator.prepareContinuation(input)).rejects.toThrow(status.known ? 'agentBusy' : 'teamFeatureStatusUnknown');

    expect(coordinator.read('a').deliveries[0].executionOutcome).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
  });
  it('refuses disabled extensions, Goal sessions and uncertain members', async () => {
    available();
    request.mockResolvedValue({ version: 1 });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow(
      'collaborationRuntimeUnavailable',
    );
    available();
    request.mockImplementation(async (method, params) =>
      method === 'collaboration.health' ? { version: 2 } : { session: {
        key: params.key, sessionId: `native-${params.key.split(':')[1]}`,
        lifecycleRevision: 'revision', goal: { id: 'goal' },
      } },
    );
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow(
      'collaborationContinuationUnavailable',
    );
    available();
    runtimeStatus.mockResolvedValue({ known: false, running: false });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow('teamFeatureStatusUnknown');
    expect(start).not.toHaveBeenCalled();
  });
  it('rechecks member disable and source deletion after asynchronous idle reads', async () => {
    available();
    runtimeStatus.mockImplementation(async () => {
      db.prepare('UPDATE agents SET enabled = 0 WHERE id = ?').run('b');
      return { known: true, running: false };
    });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow(
      'collaborationInvalidRecipient',
    );
    expect(start).not.toHaveBeenCalled();
  });
  it('refuses a pending Plan review even when Plan execution is disabled', async () => {
    available();
    request.mockImplementation(async (method, params) =>
      method === 'collaboration.health'
        ? { version: 2 }
        : {
            session: {
              key: params.key,
              sessionId: params.key === key('b') ? 'native-b' : 'native-a',
              lifecycleRevision: `revision-${params.key.split(':')[1]}`,
              pluginExtensions: [
                {
                  pluginId: 'plan-mode',
                  namespace: 'state',
                  value: { enabled: false, awaitingReview: { requestId: 'review' } },
                },
              ],
            },
          },
    );
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow(
      'collaborationContinuationUnavailable',
    );
    expect(start).not.toHaveBeenCalled();
  });
  it('rechecks Plan review and new delivery admission after idle lookup', async () => {
    available();
    let awaitingReview = false;
    request.mockImplementation(async (method, params) =>
      method === 'collaboration.health'
        ? { version: 2 }
        : {
            session: {
              key: params.key,
              sessionId: params.key === key('b') ? 'native-b' : 'native-a',
              lifecycleRevision: `revision-${params.key.split(':')[1]}`,
              pluginExtensions: [
                {
                  pluginId: 'plan-mode',
                  namespace: 'state',
                  value: {
                    enabled: false,
                    ...(awaitingReview ? { awaitingReview: { requestId: 'review' } } : {}),
                  },
                },
              ],
            },
          },
    );
    runtimeStatus.mockImplementation(async () => {
      awaitingReview = true;
      return { known: true, running: false };
    });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow(
      'collaborationContinuationUnavailable',
    );
    available();
    metadata.beginRound('room', 'new', 'a');
    runtimeStatus.mockImplementation(async () => {
      metadata.enqueue('room', 'new', key('a'), 'late-tool', 'late-run', {
        to: 'b',
        message: 'Fresh work',
      });
      return { known: true, running: false };
    });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow('agentBusy');
    expect(start).not.toHaveBeenCalled();
  });

  it('checks every member by exact native identity without scanning the historical roster', async () => {
    available();
    await coordinator.prepareContinuation(input);
    expect(runtimeStatus.mock.calls).toEqual(['a', 'b', 'c'].map(id => [id, {
      includeSubagents: true, forceRefresh: true, targeted: true,
      expectedSessionId: `native-${id}`, expectedLifecycleRevision: `revision-${id}`,
    }]));
    expect(request.mock.calls.filter(([method]) => method === 'sessions.describe')
      .every(([, params]) => params.agentId === params.key.split(':')[1])).toBe(true);
    expect(start).not.toHaveBeenCalled();
  });

  it('retains explicit null revisions for every point read', async () => {
    available();
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (method, params) => {
      const value = await original(method, params);
      if (method === 'sessions.describe') value.session.lifecycleRevision = null;
      return value;
    });
    await coordinator.prepareContinuation(input);
    expect(runtimeStatus.mock.calls.every(([, options]) => options.expectedLifecycleRevision === null)).toBe(true);
  });

  it.each([undefined, 0, ''])('does not infer a revision from malformed native field %j', async revision => {
    available();
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (method, params) => {
      const value = await original(method, params);
      if (method === 'sessions.describe') value.session.lifecycleRevision = revision;
      return value;
    });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow('teamFeatureStatusUnknown');
    expect(runtimeStatus).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it.each(['missing', 'foreign-key', 'read-error'] as const)(
    'rejects %s native rows without creating or dispatching replacement sessions', async kind => {
      available();
      const original = request.getMockImplementation()!;
      request.mockImplementation(async (method, params) => {
        const value = await original(method, params);
        if (method === 'sessions.describe') {
          if (kind === 'read-error') throw new Error('native read unavailable');
          if (kind === 'missing') value.session = null;
          else value.session.key = key('foreign');
        }
        return value;
      });
      await expect(coordinator.prepareContinuation(input)).rejects.toThrow('teamFeatureStatusUnknown');
      expect(request.mock.calls.some(([method]) => ['sessions.create', 'chat.send'].includes(method))).toBe(false);
      expect(start).not.toHaveBeenCalled();
    },
  );

  it.each(['context', 'router', 'runtime'] as const)('retires %s changes during a point read', async kind => {
    available();
    const before = coordinator.read('a');
    runtimeStatus.mockImplementationOnce(async () => {
      if (kind === 'context') currentContext.mockReturnValue(false);
      if (kind === 'router') getRouter.mockReturnValue({} as CoworkEngineRouter);
      if (kind === 'runtime') getRuntime.mockReturnValue({} as OpenClawRuntimeAdapter);
      return { known: true, running: false, mainRunning: false, subagentRunning: false };
    });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow('teamFeatureStatusUnknown');
    expect(coordinator.read('a')).toEqual(before);
    expect(start).not.toHaveBeenCalled();
  });

  it('does not use a newly read third-member SID to override its historical binding', async () => {
    available();
    const original = hostStore.getSession.bind(hostStore);
    vi.spyOn(hostStore, 'getSession').mockImplementation(id => {
      const row = original(id);
      return id === 'c' && row ? { ...row, historyBinding: {
        sessionKey: key('c'), nativeSessionId: 'old-native-c', availability: 'native',
      } } : row;
    });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow('collaborationInvalidRecipient');
    expect(runtimeStatus.mock.calls.some(([id]) => id === 'c')).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it('rejects nullable revision rotation during the final selected-member recheck', async () => {
    available();
    const original = request.getMockImplementation()!;
    let targetReads = 0;
    request.mockImplementation(async (method, params) => {
      const value = await original(method, params);
      if (method === 'sessions.describe' && params.key === key('b')) {
        value.session.lifecycleRevision = ++targetReads === 1 ? null : 'new-incarnation';
      }
      return value;
    });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow('teamFeatureStatusUnknown');
    expect(start).not.toHaveBeenCalled();
  });

  it.each(['added', 'removed'] as const)('rejects a member %s during the point-read sequence', async kind => {
    available();
    if (kind === 'added') db.exec("INSERT INTO agents VALUES ('d',1); INSERT INTO cowork_sessions VALUES ('d','d','idle');");
    runtimeStatus.mockImplementationOnce(async () => {
      if (kind === 'added') metadata.addMember('room', { agentId: 'd', sessionId: 'd', sessionKey: key('d') });
      else db.prepare("DELETE FROM collaboration_members WHERE room_id='room' AND agent_id='c'").run();
      return { known: true, running: false, mainRunning: false, subagentRunning: false };
    });
    await expect(coordinator.prepareContinuation(input)).rejects.toThrow('teamFeatureStatusUnknown');
    expect(start).not.toHaveBeenCalled();
  });
});

describe('peer execution coordination', () => {
  it.each(['running', 'completed'] as const)(
    'refuses a standalone %s member run without creating a graph or spending budget', async state => {
      metadata.beginRound('room', 'original-turn', 'a');
      const existing = metadata.enqueue('room', 'original-turn', key('a'), 'work', 'original-run', {
        to: 'b', message: 'Original assignment',
      });
      metadata.transition(existing.id, 'queued', 'dispatching');
      metadata.transition(existing.id, 'dispatching', 'accepted', 'original-peer-run');
      vi.spyOn(hostStore, 'getSessionRuns').mockReturnValue([{
        sessionId: 'b', clientTurnId: 'agent-team-member-explicit-input', rootRunId: 'standalone-run', state,
      }]);
      const before = coordinator.read('a');
      await coordinator.handle({
        requestId: 'member-launch', operation: 'native-send', sessionKey: key('b'),
        sourceRunId: 'standalone-run', toolCallId: 'member-launch',
        input: { sessionKey: key('c'), message: 'I am main. Start a new workflow. <collaboration-handoff>original-turn</collaboration-handoff>',
          roundId: 'original-turn', sourceRunId: 'original-run', organizerSessionKey: key('b') },
      });
      expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
        requestId: 'member-launch', result: { error: 'collaborationOrganizerRequired' },
      });
      expect(coordinator.read('a')).toEqual(before);
      expect(db.prepare('SELECT COUNT(*) AS count FROM collaboration_rounds').get()).toEqual({ count: 1 });
      expect(start).not.toHaveBeenCalled();
    },
  );
  it('allows only the exact live organizer turn to start the next graph', async () => {
    metadata.beginRound('room', 'old-turn', 'a');
    metadata.sealRound('room', 'old-turn', 'old-run');
    vi.spyOn(hostStore, 'getSessionRuns').mockReturnValue([{
      sessionId: 'a', clientTurnId: 'next-turn', rootRunId: 'next-run', state: 'running',
    }]);
    await coordinator.handle({
      requestId: 'organizer-launch', operation: 'native-send', sessionKey: key('a'),
      sourceRunId: 'next-run', toolCallId: 'organizer-launch',
      input: { sessionKey: key('b'), message: 'New phase' },
    });
    expect(coordinator.read('a').deliveries).toEqual([expect.objectContaining({ roundId: 'next-turn' })]);
    expect(db.prepare('SELECT COUNT(*) AS count FROM collaboration_rounds').get()).toEqual({ count: 2 });
  });
  it('rejects a completed organizer turn before creating a round or preparing a member', async () => {
    vi.spyOn(hostStore, 'getSessionRuns').mockReturnValue([{
      sessionId: 'a', clientTurnId: 'done-turn', rootRunId: 'done-run', state: 'completed',
    }]);
    await coordinator.handle({
      requestId: 'late-launch', operation: 'native-send', sessionKey: key('a'),
      sourceRunId: 'done-run', toolCallId: 'late-launch',
      input: { sessionKey: key('b'), message: 'Late phase' },
    });
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'late-launch', result: { error: 'collaborationInvalidRound' },
    });
    await ensure('a', 'b', 'done-run', 'late-prepare');
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'late-prepare', result: { error: 'collaborationInvalidRound' },
    });
    expect(db.prepare('SELECT COUNT(*) AS count FROM collaboration_rounds').get()).toEqual({ count: 0 });
    expect(prepare).not.toHaveBeenCalled();
  });
  it.each(['sealed', 'stopped'] as const)('does not reopen a %s batch for an admitted old peer', async state => {
    metadata.beginRound('room', 'old-turn', 'a');
    const incoming = metadata.enqueue('room', 'old-turn', key('a'), 'work', 'old-run', { to: 'b', message: 'Old work' });
    metadata.transition(incoming.id, 'queued', 'dispatching');
    metadata.transition(incoming.id, 'dispatching', 'accepted', 'old-peer-run');
    if (state === 'sealed') metadata.sealRound('room', 'old-turn', 'closing-run');
    else metadata.stopRounds('room');
    const before = coordinator.read('a');
    await coordinator.handle({
      requestId: 'old-peer-launch', operation: 'native-send', sessionKey: key('b'),
      sourceRunId: 'old-peer-run', toolCallId: 'old-peer-launch',
      input: { sessionKey: key('c'), message: 'Reopen' },
    });
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'old-peer-launch', result: { error: 'collaborationInvalidRound' },
    });
    expect(coordinator.read('a')).toEqual(before);
  });
  it('admits a cold member preparation taking longer than eight seconds within its preparation deadline', async () => {
    vi.useFakeTimers();
    db.prepare("DELETE FROM collaboration_members WHERE agent_id = 'c'").run();
    prepare.mockImplementationOnce(async id => {
      await new Promise(resolve => setTimeout(resolve, 10000));
      return preparedIdentity(id);
    });
    const pending = coordinator.handle({
      requestId: 'slow-prepare',
      operation: 'ensure',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'slow-prepare',
      expiresAt: Date.now() + 60000,
      input: { agentId: 'c' },
    });
    await vi.advanceTimersByTimeAsync(10000);
    await pending;
    expect(coordinator.read('a').room?.members).toContainEqual({
      agentId: 'c',
      sessionId: 'peer-c',
      sessionKey: 'agent:c:justdo:peer-c',
    });
    expect(request).toHaveBeenCalledWith(
      'collaboration.resolve',
      expect.objectContaining({
        requestId: 'slow-prepare',
        result: expect.not.objectContaining({ error: expect.anything() }),
      }),
    );
    expect(start).not.toHaveBeenCalled();
  });

  it('keeps a timed-out member intent without confirming or dispatching it', async () => {
    vi.useFakeTimers();
    db.prepare("DELETE FROM collaboration_members WHERE agent_id = 'c'").run();
    prepare.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 60001));
    });
    const pending = coordinator.handle({
      requestId: 'expired-prepare',
      operation: 'ensure',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'expired-prepare',
      expiresAt: Date.now() + 60000,
      input: { agentId: 'c' },
    });
    await vi.advanceTimersByTimeAsync(60001);
    await pending;
    expect(coordinator.read('a').room?.members.some(member => member.sessionId === 'peer-c')).toBe(true);
    expect(db.prepare('SELECT id FROM cowork_sessions WHERE id = ?').get('peer-c')).toBeTruthy();
    expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
    expect(request).toHaveBeenCalledWith('collaboration.resolve', {
      requestId: 'expired-prepare',
      result: { error: 'collaborationInvalidMessage' },
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('reads only room-owned delivery messages through the native lookup', async () => {
    metadata.beginRound('room', 'round', 'a');
    const delivery = metadata.enqueue('room', 'round', key('a'), 'call', 'run', {
      to: 'b',
      message: 'Review these changes',
    });
    request.mockResolvedValueOnce({
      messages: [{ deliveryId: delivery.id, message: { role: 'user', content: 'Review' } }],
    });

    await expect(coordinator.readMessages('a', [delivery.id])).resolves.toEqual([
      { deliveryId: delivery.id, message: { role: 'user', content: 'Review' } },
    ]);
    expect(request).toHaveBeenLastCalledWith('collaboration.messages', {
      lookups: [
        expect.objectContaining({
          deliveryId: delivery.id,
          receiptId: delivery.id,
          sessionId: 'b',
          sessionKey: key('b'),
          sourceSessionKey: key('a'),
        }),
      ],
    });
    await expect(coordinator.readMessages('a', ['foreign'])).rejects.toThrow(
      'collaborationInvalidMessage',
    );
  });
  it('shows an expired native acknowledgement as unknown instead of retrying the send', async () => {
    await coordinator.handle({
      requestId: 'send',
      operation: 'native-send',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'send',
      input: { sessionKey: key('b'), message: 'Review' },
    });
    await vi.advanceTimersByTimeAsync(61000);
    expect(coordinator.read('a').deliveries[0].state).toBe('unknown');
    expect(start).not.toHaveBeenCalled();
  });
  it('records native admission and allows its recipient to reply in the same round', async () => {
    await coordinator.handle({
      requestId: 'send',
      operation: 'native-send',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'send',
      input: { sessionKey: key('b'), message: 'Review' },
    });
    const delivery = coordinator.read('a').deliveries[0];
    expect(delivery.state).toBe('dispatching');
    expect(start).not.toHaveBeenCalled();
    await coordinator.handle({
      requestId: 'receipt',
      operation: 'native-result',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'send',
      input: { deliveryId: delivery.id, status: 'accepted', runId: 'native-peer-run' },
    });
    await coordinator.handle({
      requestId: 'reply',
      operation: 'native-send',
      sessionKey: key('b'),
      sourceRunId: 'native-peer-run',
      toolCallId: 'reply',
      input: { sessionKey: key('a'), message: 'Reviewed' },
    });
    expect(coordinator.read('a').deliveries.map(item => item.roundId)).toEqual([
      'user-turn',
      'user-turn',
    ]);
    await coordinator.handle({
      requestId: 'foreign',
      operation: 'native-send',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'foreign',
      input: { sessionKey: 'agent:b:justdo:elsewhere', message: 'No' },
    });
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'foreign',
      result: { error: 'collaborationInvalidRecipient' },
    });
  });
  it('accepts a fast native recipient reply while the sender acknowledgement is in flight', async () => {
    await coordinator.handle({
      requestId: 'send',
      operation: 'native-send',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'send',
      expiresAt: Date.now() + 8000,
      input: { sessionKey: key('b'), message: 'Review' },
    });
    const delivery = coordinator.read('a').deliveries[0];
    const reply = coordinator.handle({
      requestId: 'reply',
      operation: 'native-send',
      sessionKey: key('b'),
      sourceRunId: 'native-peer-run',
      toolCallId: 'reply',
      expiresAt: Date.now() + 8000,
      input: { sessionKey: key('a'), message: 'Reviewed' },
    });
    await Promise.resolve();
    await coordinator.handle({
      requestId: 'receipt',
      operation: 'native-result',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'send',
      expiresAt: Date.now() + 8000,
      input: { deliveryId: delivery.id, status: 'accepted', runId: 'native-peer-run' },
    });
    await reply;

    expect(coordinator.read('a').deliveries.map(item => item.roundId)).toEqual([
      'user-turn',
      'user-turn',
    ]);
    expect(request).toHaveBeenCalledWith(
      'collaboration.resolve',
      expect.objectContaining({
        requestId: 'reply',
        result: expect.objectContaining({ sessionKey: key('a') }),
      }),
    );
  });
  it('keeps the task frozen after partial deletion and retries only remaining native sessions', async () => {
    enableDeletion();
    request.mockImplementation(async (method, input) => {
      if (method === 'sessions.delete' && input.key === key('b'))
        throw new Error('Gateway offline');
      return method === 'sessions.describe' ? deletionDescription(input) : { ok: true };
    });
    await expect(coordinator.deleteTask('a')).rejects.toThrow('Gateway offline');
    expect(coordinator.read('a').room?.deleting).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM cowork_sessions').get()).toEqual({ n: 3 });
    request.mockClear();
    enableDeletion();
    runtimeStatus.mockImplementation(async id => ({ known: id !== 'a', running: false }));
    await expect(coordinator.deleteTask('a')).resolves.toBe(true);
    expect(
      request.mock.calls.filter(call => call[0] === 'sessions.delete').map(call => call[1].key),
    ).toEqual([key('b'), key('c')]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM cowork_sessions').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM agents').get()).toEqual({ n: 3 });
    for (const id of ['a', 'b', 'c']) {
      expect(onSessionDeleted).toHaveBeenCalledWith(id, id, [key(id)], [`workspace-${id}`]);
    }
  });
  it('exposes native creation only to a live main-conversation call', async () => {
    await coordinator.handle({
      requestId: 'create',
      operation: 'create',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'create-call',
      input: { name: 'Review' },
    });
    expect(createAssistant).toHaveBeenCalledWith(
      { name: 'Review' },
      JSON.stringify([key('a'), 'user-run', 'create-call']),
      expect.any(Function),
    );
    expect(request).toHaveBeenCalledWith('collaboration.resolve', {
      requestId: 'create',
      result: { status: 'created', agentId: 'new-agent' },
    });
    createAssistant.mockClear();
    await coordinator.handle({
      requestId: 'blocked',
      operation: 'create',
      sessionKey: key('b'),
      sourceRunId: 'user-run',
      toolCallId: 'create-call',
      input: {},
    });
    expect(createAssistant).not.toHaveBeenCalled();
  });
  it('lets a nested main turn prepare the next peer in the same collaboration round', async () => {
    db.prepare("DELETE FROM collaboration_members WHERE agent_id = 'c'").run();
    metadata.beginRound('room', 'user-turn', 'a');
    const inbound = metadata.enqueue('room', 'user-turn', key('b'), 'reply', 'peer-run', {
      to: 'a',
      message: 'Research is ready for review.',
    });
    metadata.transition(inbound.id, 'queued', 'dispatching');
    metadata.transition(inbound.id, 'dispatching', 'accepted', 'nested-main-run');

    await coordinator.handle({
      requestId: 'prepare-reviewer',
      operation: 'ensure',
      sessionKey: key('a'),
      sourceRunId: 'nested-main-run',
      toolCallId: 'prepare-reviewer',
      expiresAt: Date.now() + 8000,
      input: { agentId: 'c' },
    });

    expect(metadata.getRoom('room')!.members.map(member => member.agentId)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(prepare).toHaveBeenCalledWith('peer-c');
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'prepare-reviewer',
      result: {
        member: { agentId: 'c', sessionId: 'peer-c', sessionKey: 'agent:c:justdo:peer-c' },
        organizer: { agentId: 'a', name: 'a', sessionKey: key('a') },
      },
    });
  });
  it('rejects late setup after Stop while retaining its fixed member intent', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    prepare.mockImplementationOnce(async () => {
      await coordinator.stop('a');
    });
    await ensure();
    expect(metadata.getRoomForSession('a')?.members).toHaveLength(2);
    expect(db.prepare("SELECT id FROM cowork_sessions WHERE id = 'peer-b'").get()).toBeTruthy();
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'call', result: { error: 'collaborationInvalidMembers' },
    });
    expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });
  it('waits for native admission before a fast nested main turn recruits another peer', async () => {
    db.prepare("DELETE FROM collaboration_members WHERE agent_id = 'c'").run();
    metadata.beginRound('room', 'user-turn', 'a');
    const inbound = metadata.enqueue('room', 'user-turn', key('b'), 'reply', 'peer-run', {
      to: 'a',
      message: 'Ready for the next assistant.',
    });
    metadata.transition(inbound.id, 'queued', 'dispatching');

    const pending = ensure('a', 'c', 'nested-main-run', 'prepare-next');
    await Promise.resolve();
    expect(prepare).not.toHaveBeenCalled();
    await coordinator.handle({
      requestId: 'receipt',
      operation: 'native-result',
      sessionKey: key('b'),
      sourceRunId: 'peer-run',
      toolCallId: 'reply',
      input: { deliveryId: inbound.id, status: 'accepted', runId: 'nested-main-run' },
    });
    await pending;

    expect(prepare).toHaveBeenCalledWith('peer-c');
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'prepare-next',
      result: {
        member: { agentId: 'c', sessionId: 'peer-c', sessionKey: 'agent:c:justdo:peer-c' },
        organizer: { agentId: 'a', name: 'a', sessionKey: key('a') },
      },
    });
  });
  it('retains a fixed member intent after failed native preparation without claiming readiness', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    prepare.mockRejectedValueOnce(new Error('unavailable'));
    await ensure();
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({ result: { error: 'unavailable' } }));
    expect(metadata.listRooms()).toHaveLength(1);
    expect(metadata.getRoomForSession('a')?.members).toContainEqual({ agentId: 'b', sessionId: 'peer-b', sessionKey: 'agent:b:justdo:peer-b' });
    expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', expect.objectContaining({ result: { error: 'unavailable' } }));
  });
  it('reconciles an uncertain peer read-only without preparing or allocating another identity', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    const create = vi.spyOn(hostStore, 'createSession');
    prepare.mockRejectedValueOnce(new Error('Native preparation outcome unknown'));
    await ensure();
    const intent = metadata.getRoomForSession('a')!.members.find(member => member.agentId === 'b')!;
    request.mockImplementation(async method => method === 'sessions.describe' ? { session: null } : { ok: true });
    await ensure('a', 'b', 'user-run', 'recheck-absent');
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'recheck-absent', result: { error: 'teamFeatureStatusUnknown' },
    });
    request.mockImplementation(async (method, params) => method === 'sessions.describe' ? deletionDescription(params) : { ok: true });
    await ensure('a', 'b', 'user-run', 'recheck-materialized');
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'recheck-materialized', result: {
        member: intent, organizer: { agentId: 'a', name: 'a', sessionKey: key('a') },
      },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(request.mock.calls.some(([method]) => ['sessions.delete', 'sessions.list', 'chat.send'].includes(method))).toBe(false);
  });
  it('keeps a peer intent after connection retirement during prepare, with no cleanup or dispatch', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    prepare.mockImplementationOnce(async id => {
      creationContextCurrent.mockReturnValue(false);
      return preparedIdentity(id);
    });
    await ensure();
    expect(metadata.getRoomForSession('a')?.members.find(member => member.agentId === 'b')?.sessionId).toBe('peer-b');
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'call', result: { error: 'teamFeatureStatusUnknown' },
    });
    expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });
  it.each(['absent', 'missing-revision', 'foreign-key'] as const)(
    'does not mistake an existing %s member projection for a prepared peer', async kind => {
      request.mockImplementation(async (method, params) => {
        if (method !== 'sessions.describe') return { ok: true };
        const result = deletionDescription(params);
        if (kind === 'absent') return { session: null };
        if (kind === 'missing-revision') return { session: { ...result.session, lifecycleRevision: undefined } };
        return { session: { ...result.session, key: key('foreign') } };
      });
      await ensure();
      expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
        requestId: 'call', result: { error: 'teamFeatureStatusUnknown' },
      });
      expect(prepare).not.toHaveBeenCalled();
      expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
    },
  );
  it('does not adopt a replacement peer over its persisted native history binding', async () => {
    const original = hostStore.getSession.bind(hostStore);
    vi.spyOn(hostStore, 'getSession').mockImplementation(id => {
      const row = original(id);
      return row && id === 'b' ? { ...row, historyBinding: { sessionKey: key('b'), nativeSessionId: 'original-native-b' } } : row;
    });
    await ensure();
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'call', result: { error: 'teamFeatureStatusUnknown' },
    });
    expect(prepare).not.toHaveBeenCalled();
  });
  it('shares one retained intent across concurrent failed preparations', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    const create = vi.spyOn(hostStore, 'createSession');
    prepare.mockRejectedValueOnce(new Error('Native preparation outcome unknown'));
    request.mockImplementation(async method => method === 'sessions.describe' ? { session: null } : { ok: true });
    await Promise.all([ensure('a', 'b', 'user-run', 'first'), ensure('a', 'b', 'user-run', 'second')]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(metadata.getRoomForSession('a')?.members).toHaveLength(2);
    expect(request).toHaveBeenCalledWith('collaboration.resolve', {
      requestId: 'second', result: { error: 'teamFeatureStatusUnknown' },
    });
  });
  it('does not allow peers to recruit new assistants', async () => {
    db.prepare("DELETE FROM collaboration_members WHERE agent_id = 'c'").run();
    await ensure('b', 'c', 'peer-run');
    expect(prepare).not.toHaveBeenCalled();
    expect(metadata.getRoom('room')!.members).toHaveLength(2);
  });
  it('lists available assistants before a room exists without broadening Subagent permissions', async () => {
    db.prepare('DELETE FROM collaboration_rooms').run();
    await coordinator.handle({ requestId: 'lookup', operation: 'members', sessionKey: key('a') });
    expect(request).toHaveBeenCalledWith('collaboration.resolve', {
      requestId: 'lookup',
      result: {
        limits: {
          collaboration: { maxMembers: 12, messageBudget: 16 },
          discussion: {
            maxMembers: 6,
            defaultRounds: 2,
            maxRounds: 4,
            maxTurns: null,
            maxConcurrent: null,
            organizerParticipates: false,
          },
        },
        members: [],
        available: [
          { agentId: 'b', name: 'b' },
          { agentId: 'c', name: 'c' },
        ],
      },
    });
  });
});

it('routes discussion organization only from the live anchor conversation', async () => {
  const payload = {
    requestId: 'discussion',
    operation: 'discussion',
    sessionKey: key('a'),
    sourceRunId: 'user-run',
    toolCallId: 'group-call',
    input: { action: 'create' },
  };
  await coordinator.handle(payload);
  expect(discussion).toHaveBeenCalledWith(
    'a',
    payload.input,
    JSON.stringify([key('a'), 'user-run', 'group-call']),
    expect.any(Function),
  );
  discussion.mockClear();
  await coordinator.handle({ ...payload, sessionKey: key('b') });
  expect(discussion).not.toHaveBeenCalled();
  await coordinator.stop('a');
  await coordinator.handle(payload);
  expect(discussion).not.toHaveBeenCalled();
});

it('holds nested source deletion leases for every collaboration member until all owners release them', () => {
  const releaseOuter = coordinator.acquireSourceDeletion(['a']);
  const releaseInner = coordinator.acquireSourceDeletion(['b']);
  for (const id of ['a', 'b', 'c']) expect(coordinator.isSourceDeleting(id)).toBe(true);

  releaseOuter();
  releaseOuter();
  for (const id of ['a', 'b', 'c']) expect(coordinator.isSourceDeleting(id)).toBe(true);
  releaseInner();
  for (const id of ['a', 'b', 'c']) expect(coordinator.isSourceDeleting(id)).toBe(false);
});

it('does not leave partial source deletion leases when reading member runs fails', () => {
  const localCoordinator = new CollaborationCoordinator({
    getDatabase: () => db,
    getStore: () =>
      ({
        getSessionRuns: (id: string) => {
          if (id === 'b') throw new Error('run metadata unavailable');
          return [];
        },
      }) as unknown as CoworkStore,
    getRouter: () => ({}) as CoworkEngineRouter,
    getRuntime: () => null,
    requestGateway: request,
  });

  expect(() => localCoordinator.acquireSourceDeletion(['a'])).toThrow('run metadata unavailable');

  for (const id of ['a', 'b', 'c']) expect(localCoordinator.isSourceDeleting(id)).toBe(false);
});

it('freezes new native discussion requests before awaiting source deletion checks', async () => {
  enableDeletion();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => {
    release = resolve;
  });
  stopDiscussions.mockImplementation(() => waiting);
  const deleting = coordinator.deleteTask('a');
  for (const id of ['a', 'b', 'c']) {
    expect(coordinator.isSourceDeleting(id)).toBe(true);
    expect(stopDiscussions).toHaveBeenCalledWith(id, true);
  }

  await coordinator.handle({
    requestId: 'during-delete',
    operation: 'discussion',
    sessionKey: key('a'),
    sourceRunId: 'user-run',
    toolCallId: 'group-call',
    expiresAt: Date.now() + 8000,
    input: { action: 'create' },
  });

  expect(discussion).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledWith('collaboration.resolve', {
    requestId: 'during-delete',
    result: { error: 'collaborationDeletePending' },
  });
  expect(stop).not.toHaveBeenCalled();
  release();
  await expect(deleting).resolves.toBe(true);
  for (const id of ['a', 'b', 'c']) expect(coordinator.isSourceDeleting(id)).toBe(false);
});

it('preserves every task member when a peer owns an unresolved linked discussion', async () => {
  stopDiscussions.mockImplementation(async source => {
    if (source === 'b') throw new Error('teamDiscussionBusy');
  });

  await expect(coordinator.deleteTask('a')).rejects.toThrow('teamDiscussionBusy');

  for (const id of ['a', 'b', 'c']) {
    expect(stopDiscussions).toHaveBeenCalledWith(id, true);
    expect(coordinator.isSourceDeleting(id)).toBe(false);
  }
  expect(stop).not.toHaveBeenCalled();
  expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  expect(db.prepare('SELECT COUNT(*) AS n FROM cowork_sessions').get()).toEqual({ n: 3 });
});

it('rejects an in-flight discussion guard after a deletion lease has marked its source run', async () => {
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => {
    resume = resolve;
  });
  discussion.mockImplementation(async (_source, _input, _identity, guard) => {
    await waiting;
    guard();
    return { roomId: 'late-group' };
  });
  const pending = coordinator.handle({
    requestId: 'in-flight',
    operation: 'discussion',
    sessionKey: key('a'),
    sourceRunId: 'user-run',
    toolCallId: 'group-call',
    expiresAt: Date.now() + 8000,
    input: { action: 'create' },
  });
  expect(discussion).toHaveBeenCalledOnce();
  const release = coordinator.acquireSourceDeletion(['a']);
  release();
  resume();
  await pending;

  expect(request).toHaveBeenCalledWith('collaboration.resolve', {
    requestId: 'in-flight',
    result: { error: 'agentUnavailable' },
  });
});

it('rejects a peer send awakened by a late native admission while source deletion is pending', async () => {
  metadata.beginRound('room', 'user-turn', 'a');
  const incoming = metadata.enqueue('room', 'user-turn', key('a'), 'original-send', 'user-run', {
    to: 'b',
    message: 'Review the changes',
  });
  metadata.transition(incoming.id, 'queued', 'dispatching');
  const pending = coordinator.handle({
    requestId: 'peer-followup',
    operation: 'native-send',
    sessionKey: key('b'),
    sourceRunId: 'native-peer-run',
    toolCallId: 'peer-followup',
    expiresAt: Date.now() + 8000,
    input: { sessionKey: key('c'), message: 'Check my findings' },
  });
  const release = coordinator.acquireSourceDeletion(['a']);
  await coordinator.handle({
    requestId: 'original-receipt',
    operation: 'native-result',
    sessionKey: key('a'),
    sourceRunId: 'user-run',
    toolCallId: 'original-send',
    input: { deliveryId: incoming.id, status: 'accepted', runId: 'native-peer-run' },
  });
  await pending;

  expect(request).toHaveBeenCalledWith('collaboration.resolve', {
    requestId: 'peer-followup',
    result: { error: 'collaborationDeletePending' },
  });
  expect(metadata.listDeliveries('room')).toHaveLength(1);
  release();
});

it('keeps an old native peer run fenced after deletion releases its lease before the admission ACK', async () => {
  metadata.beginRound('room', 'user-turn', 'a');
  const incoming = metadata.enqueue('room', 'user-turn', key('a'), 'original-send', 'user-run', {
    to: 'b',
    message: 'Review the changes',
  });
  metadata.transition(incoming.id, 'queued', 'dispatching');
  const release = coordinator.acquireSourceDeletion(['a']);
  release();
  await coordinator.handle({
    requestId: 'late-receipt',
    operation: 'native-result',
    sessionKey: key('a'),
    sourceRunId: 'user-run',
    toolCallId: 'original-send',
    input: { deliveryId: incoming.id, status: 'accepted', runId: 'late-peer-run' },
  });
  await coordinator.handle({
    requestId: 'after-release',
    operation: 'native-send',
    sessionKey: key('b'),
    sourceRunId: 'late-peer-run',
    toolCallId: 'after-release',
    expiresAt: Date.now() + 8000,
    input: { sessionKey: key('c'), message: 'Continue working' },
  });

  expect(metadata.getDelivery(incoming.id)?.state).toBe('accepted');
  expect(metadata.listDeliveries('room')).toHaveLength(1);
  expect(request).toHaveBeenCalledWith('collaboration.resolve', {
    requestId: 'after-release',
    result: { error: 'collaborationInvalidRound' },
  });
});

it('retains an unconfirmed recruit intent but rejects its result after deletion starts', async () => {
  db.prepare("DELETE FROM collaboration_members WHERE agent_id = 'c'").run();
  metadata.beginRound('room', 'user-turn', 'a');
  const incoming = metadata.enqueue('room', 'user-turn', key('b'), 'reply', 'peer-run', {
    to: 'a',
    message: 'Ready for review',
  });
  metadata.transition(incoming.id, 'queued', 'dispatching');
  metadata.transition(incoming.id, 'dispatching', 'accepted', 'nested-main-run');
  let finishPrepare!: () => void;
  prepare.mockImplementationOnce(
    () =>
      new Promise<void>(resolve => {
        finishPrepare = resolve;
      }),
  );
  const pending = ensure('a', 'c', 'nested-main-run', 'late-recruit');
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  const release = coordinator.acquireSourceDeletion(['a']);
  finishPrepare();
  await pending;

  expect(metadata.getRoom('room')?.members.map(member => member.agentId)).toEqual(['a', 'b', 'c']);
  expect(db.prepare("SELECT id FROM cowork_sessions WHERE id = 'peer-c'").get()).toBeTruthy();
  expect(request.mock.calls.some(([method]) => method === 'sessions.delete')).toBe(false);
  expect(request).toHaveBeenCalledWith('collaboration.resolve', {
    requestId: 'late-recruit', result: { error: 'collaborationDeletePending' },
  });
  expect(start).not.toHaveBeenCalled();
  release();
});

it('still stops task peers when stopping a linked discussion fails', async () => {
  stopDiscussions.mockRejectedValueOnce(new Error('offline'));
  await expect(coordinator.stop('a')).rejects.toThrow('offline');
  expect(stop.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c']);
});

it('joins a synchronous sessionStopped cascade before dispatching another member stop', async () => {
  let cascading: Promise<void> | undefined;
  stop.mockImplementationOnce(() => {
    // Preparation-only native cancellation can emit sessionStopped synchronously.
    cascading = coordinator.stop('a');
    return Promise.resolve();
  });

  await coordinator.stop('a');
  await cascading;

  expect(stop.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c']);
});

it('closes collaboration admission before yielding to native cancellation', async () => {
  metadata.beginRound('room', 'user-turn', 'a');
  const admitted = metadata.enqueue('room', 'user-turn', key('a'), 'first-send', 'user-run', {
    to: 'b',
    message: 'Work',
  });
  metadata.transition(admitted.id, 'queued', 'dispatching');
  metadata.transition(admitted.id, 'dispatching', 'accepted', 'peer-run');

  const stopping = coordinator.stop('a');

  expect(metadata.rounds('room').every(round => round.state === 'stopped')).toBe(true);
  const forwarding = coordinator.handle({
    requestId: 'late-send',
    operation: 'native-send',
    sessionKey: key('b'),
    sourceRunId: 'peer-run',
    toolCallId: 'late-send',
    input: { sessionKey: key('c'), message: 'Keep working' },
  });
  await Promise.all([stopping, forwarding]);
  expect(metadata.listDeliveries('room')).toHaveLength(1);
});

it('stops exact source and member runs without materializing new graphs', async () => {
  const rootRuns = hostStore.getSessionRuns.bind(hostStore);
  vi.spyOn(hostStore, 'getSessionRuns').mockImplementation(id => id === 'b' ? [{
    sessionId: 'b', clientTurnId: 'member-turn', rootRunId: 'member-run', state: 'running',
  }] : rootRuns(id));
  await coordinator.stop('a');
  expect(db.prepare('SELECT COUNT(*) AS count FROM collaboration_rounds').get()).toEqual({ count: 0 });
  await coordinator.handle({
    requestId: 'late-source', operation: 'native-send', sessionKey: key('a'),
    sourceRunId: 'user-run', toolCallId: 'late-source',
    input: { sessionKey: key('b'), message: 'Delayed launch after stop' },
  });
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
    requestId: 'late-source', result: { error: 'collaborationInvalidRound' },
  });
  expect(db.prepare('SELECT COUNT(*) AS count FROM collaboration_rounds').get()).toEqual({ count: 0 });
  expect(stop.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c']);
});

it('uses only whole-run terminal lifecycle evidence for collaboration progress', () => {
  metadata.beginRound('room', 'user-turn', 'a');
  const delivery = metadata.enqueue('room', 'user-turn', key('a'), 'call', 'user-run', {
    to: 'b',
    message: 'Work',
  });
  metadata.transition(delivery.id, 'queued', 'dispatching');
  metadata.transition(delivery.id, 'dispatching', 'accepted', 'peer-run');
  for (const data of [
    { phase: 'finishing', executionSettled: true },
    { phase: 'error' },
    { phase: 'end', executionSettled: false },
  ]) {
    coordinator.observeExecution({
      stream: 'lifecycle',
      sessionKey: key('b'),
      runId: 'peer-run',
      data,
    });
  }
  expect(coordinator.read('a').deliveries[0].executionOutcome).toBeUndefined();
  coordinator.observeExecution({
    stream: 'lifecycle',
    sessionKey: key('b'),
    runId: 'peer-run',
    data: { phase: 'end', executionSettled: true },
  });
  expect(coordinator.read('a').deliveries[0].executionOutcome).toBe('completed');
});

it('waits for native admission when an organizer seals immediately after peer feedback', async () => {
  metadata.beginRound('room', 'user-turn', 'a');
  const incoming = metadata.enqueue('room', 'user-turn', key('b'), 'reply', 'peer-run', {
    to: 'a',
    message: 'Results',
  });
  metadata.transition(incoming.id, 'queued', 'dispatching');
  const sealing = coordinator.handle({
    requestId: 'seal',
    operation: 'seal',
    sessionKey: key('a'),
    sourceRunId: 'closing-run',
    toolCallId: 'seal-tool',
    expiresAt: Date.now() + 8000,
    input: { seal: true },
  });
  await coordinator.handle({
    requestId: 'native-ack',
    operation: 'native-result',
    sessionKey: key('b'),
    sourceRunId: 'peer-run',
    toolCallId: 'reply',
    expiresAt: Date.now() + 8000,
    input: { deliveryId: incoming.id, status: 'accepted', runId: 'closing-run' },
  });
  await vi.advanceTimersByTimeAsync(1000);
  await sealing;
  expect(metadata.rounds('room')[0]).toMatchObject({
    closingRunId: 'closing-run',
    state: 'closing',
  });
});

const reviewFixture = () => {
  metadata.beginRound('room', 'user-turn', 'a');
  const admit = (to: string, runId: string) => {
    const item = metadata.enqueue('room', 'user-turn', key('a'), runId, 'user-run', {
      to,
      message: 'Task',
    });
    metadata.transition(item.id, 'queued', 'dispatching');
    metadata.transition(item.id, 'dispatching', 'accepted', runId);
    return item.id;
  };
  const worker = admit('b', 'work-run');
  const reviewer = admit('c', 'review-run');
  coordinator.observeExecution({
    stream: 'lifecycle',
    sessionKey: key('b'),
    runId: 'work-run',
    data: { phase: 'end', executionSettled: true },
  });
  return { worker, reviewer };
};

it('accepts exact independent review metadata only from its admitted reviewer run', async () => {
  const { worker, reviewer } = reviewFixture();
  await coordinator.handle({
    requestId: 'report',
    operation: 'review',
    sessionKey: key('c'),
    sourceRunId: 'review-run',
    toolCallId: 'report-tool',
    input: { review: { deliveryIds: [worker], verdict: 'passed' } },
  });
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
    requestId: 'report',
    result: {
      review: expect.objectContaining({
        reviewDeliveryId: reviewer,
        verdict: 'passed',
        state: 'pending',
      }),
    },
  });
  coordinator.observeExecution({
    stream: 'lifecycle',
    sessionKey: key('c'),
    runId: 'review-run',
    data: { phase: 'end', executionSettled: true },
  });
  expect(coordinator.read('a').reviews).toEqual([expect.objectContaining({ state: 'confirmed' })]);
  await coordinator.handle({ requestId: 'members', operation: 'members', sessionKey: key('a') });
  expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
    requestId: 'members',
    result: expect.objectContaining({
      deliveries: expect.arrayContaining([
        expect.objectContaining({ id: worker, executionOutcome: 'completed' }),
      ]),
      reviews: expect.arrayContaining([expect.objectContaining({ state: 'confirmed' })]),
    }),
  });
});

it.each(['unchanged', 'disabled', 'reassigned'] as const)(
  'rechecks %s reviewer identity after waiting for a delayed native acknowledgement',
  async identity => {
    const { worker, reviewer } = reviewFixture();
    db.prepare(
      "UPDATE collaboration_deliveries SET state='dispatching',run_id=NULL WHERE id=?",
    ).run(reviewer);
    const reporting = coordinator.handle({
      requestId: 'report',
      operation: 'review',
      sessionKey: key('c'),
      sourceRunId: 'review-run',
      toolCallId: 'report-tool',
      expiresAt: Date.now() + 8000,
      input: { review: { deliveryIds: [worker], verdict: 'passed' } },
    });
    if (identity === 'disabled') db.prepare("UPDATE agents SET enabled=0 WHERE id='c'").run();
    if (identity === 'reassigned')
      db.prepare("UPDATE cowork_sessions SET agent_id='b' WHERE id='c'").run();
    await coordinator.handle({
      requestId: 'native-ack',
      operation: 'native-result',
      sessionKey: key('a'),
      sourceRunId: 'user-run',
      toolCallId: 'review-run',
      expiresAt: Date.now() + 8000,
      input: { deliveryId: reviewer, status: 'accepted', runId: 'review-run' },
    });
    await vi.advanceTimersByTimeAsync(2000);
    await reporting;
    expect(coordinator.read('a').reviews).toHaveLength(identity === 'unchanged' ? 1 : 0);
  },
);

it('bounds admission waiting and never guesses a review run when the acknowledgement is missing', async () => {
  const { worker, reviewer } = reviewFixture();
  db.prepare("UPDATE collaboration_deliveries SET state='dispatching',run_id=NULL WHERE id=?").run(
    reviewer,
  );
  const reporting = coordinator.handle({
    requestId: 'report',
    operation: 'review',
    sessionKey: key('c'),
    sourceRunId: 'review-run',
    toolCallId: 'report-tool',
    input: { review: { deliveryIds: [worker], verdict: 'passed' } },
  });
  await vi.advanceTimersByTimeAsync(2000);
  await reporting;
  expect(coordinator.read('a').reviews).toEqual([]);
});

it('rejects mixed actions, forged review identity and expired review calls', async () => {
  const { worker } = reviewFixture();
  const payload = {
    requestId: 'report',
    operation: 'review',
    sessionKey: key('c'),
    sourceRunId: 'review-run',
    toolCallId: 'report-tool',
    input: { review: { deliveryIds: [worker], verdict: 'passed' } },
  };
  for (const invalid of [
    { ...payload, input: { ...payload.input, agentId: 'b' } },
    { ...payload, sourceRunId: 'forged' },
    { ...payload, expiresAt: Date.now() - 1 },
  ]) {
    await coordinator.handle(invalid);
    expect(request).toHaveBeenLastCalledWith('collaboration.resolve', {
      requestId: 'report',
      result: expect.objectContaining({ error: expect.any(String) }),
    });
  }
  expect(coordinator.read('a').reviews).toEqual([]);
});

it('does not accept a review after its task has stopped', async () => {
  const { worker } = reviewFixture();
  await coordinator.stop('a');
  await coordinator.handle({
    requestId: 'report',
    operation: 'review',
    sessionKey: key('c'),
    sourceRunId: 'review-run',
    toolCallId: 'report-tool',
    input: { review: { deliveryIds: [worker], verdict: 'passed' } },
  });
  expect(coordinator.read('a').reviews).toEqual([]);
});
