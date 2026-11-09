import { existsSync, mkdtempSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { TeamDiscussionGateway, teamDiscussionSessionKey } from '../../contracts/teamDiscussion';
import { registerDiscussionService } from '../../discussion/discussion-service';
import { DiscussionSubjects } from '../../discussion/discussion-subjects';
import { DiscussionLedger } from '../../runtime/discussion/ledger';
import { createCustodyClientFixture, createNativeLifecycleFixture } from './fixtures/custodyClient';
import { prepareTeamPluginData } from './fixtures/pluginData';

const native = vi.hoisted(() => ({ entries: new Map<string, any>(), delivery: undefined as any,
  execute: vi.fn(), patch: vi.fn(), owner: { bind: vi.fn(), isCurrent: vi.fn(), reserve: vi.fn(), inspect: vi.fn(), enroll: vi.fn() } }));
const custody = createCustodyClientFixture();
vi.mock('@runtime-services/sdk/custody-client', () => ({ createCustodyClient: () => custody }));
vi.mock('@runtime-services/sdk/session-policy-owner-client', () => ({ createSessionPolicyOwnerClient: () => native.owner }));
vi.mock('../../discussion/discussion-execution', () => ({ executeGroupDiscussion: native.execute }));
vi.mock('../../discussion/discussion-summary', () => ({ registerDiscussionSummary: vi.fn() }));
vi.mock('../../discussion/discussion-channel', () => ({ discussionChannel: {}, bindDiscussionTransport: () => () => {} }));
vi.mock('openclaw/plugin-sdk/channel-inbound', () => ({ getGroupThreadDeliverySession: () => native.delivery }));
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({
  getSessionEntry: (input: any) => native.entries.get(input.sessionKey),
  patchSessionEntry: async (input: any) => {
    native.patch(input);
    input.assertCommitAllowed();
    const entry = native.entries.get(input.sessionKey);
    const patch = await input.update(entry);
    input.assertCommitAllowed();
    native.entries.set(input.sessionKey, { ...entry, ...patch });
  },
}));
vi.mock('openclaw/plugin-sdk/agent-harness-runtime', () => ({
  toolPolicy: { createToolPolicyMatcher: (policy: { deny?: string[] }) => (name: string) => !policy.deny?.includes(name) },
}));

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  custody.reset(); native.entries.clear(); native.delivery = undefined;
  native.execute.mockReset(); native.patch.mockReset();
  for (const method of Object.values(native.owner)) method.mockReset();
});

async function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'discussion-managed-'));
  roots.push(root);
  const dataDirectory = prepareTeamPluginData(root);
  const source = { agentId: 'main', sessionKey: 'agent:main:justdo:source', sessionId: 'source-native', lifecycleRevision: 'source-revision' };
  native.entries.set(source.sessionKey, { ...source, sessionRoot: root, permissionMode: 'full', agentRuntimeOverride: 'openclaw' });
  const config: any = { plugins: { entries: { 'agent-team': { enabled: true } } },
    agents: { entries: { main: { tools: { allow: ['read', 'write'], deny: ['write'] } }, alice: {}, bob: {} } } };
  const effects: string[] = [];
  const owners = new Map<string, any>();
  let ownerId = 'registration-1';
  native.owner.bind.mockResolvedValue(true); native.owner.isCurrent.mockReturnValue(true);
  native.owner.reserve.mockImplementation(async ({ sessionKey }) => {
    effects.push(`reserve:${sessionKey}`);
    if (owners.has(sessionKey)) throw new Error('Already reserved');
    const value = { version: 1, id: `reservation-${owners.size + 1}`, sessionKey,
      owner: { pluginId: 'agent-team', registrationId: ownerId, providerScope: 'scope' } };
    owners.set(sessionKey, { state: 'pending', reservation: value }); return value;
  });
  native.owner.inspect.mockImplementation(async ({ sessionKey }) => {
    const value = owners.get(sessionKey);
    if (!value) return { state: 'unmanaged', generation: 0 };
    if (value.state === 'pending') return { state: 'unknown' };
    return { ...value, state: value.receipt.owner.registrationId === ownerId ? 'active' : 'retired' };
  });
  native.owner.enroll.mockImplementation(async (input: any) => {
    effects.push(`enroll:${input.sessionKey}`);
    const old = owners.get(input.sessionKey);
    if (old?.state === 'pending' && old.reservation.id !== input.reservationId) throw new Error('Wrong reservation');
    const generation = (old?.generation ?? 0) + 1;
    const receipt = { version: 1, id: `owner-${generation}`, generation, sessionKey: input.sessionKey,
      sessionId: input.sessionId, lifecycleRevision: input.lifecycleRevision,
      owner: { pluginId: 'agent-team', registrationId: ownerId, providerScope: 'scope' } };
    owners.set(input.sessionKey, { state: 'active', generation, receipt }); return receipt;
  });
  const runtimes = ['acp-claude', 'acp-codex'].map(runtimeId => ({ runtimeId, registered: true,
    verifiedUseCases: ['conversation', 'discussion'], permissionModes: ['full'],
    verifiedDiscussionModelIds: [] as string[] }));
  const methods = new Map<string, (input: any) => unknown>();
  const hooks = new Map<string, (event: any, ctx: any) => any>();
  let service: any, policy: any, options: any, cleanup!: () => void;
  let producerActive = true;
  const gateway = vi.fn(async (method: string, params: any, options?: { scopes?: string[] }): Promise<any> => {
    if (method === 'acpx.agentRuntimes.list') return { runtimes };
    if (method === 'acpx.agentRuntimes.resolve') {
      const runtime = runtimes.find(row => row.runtimeId === params.runtimeId)!;
      runtime.verifiedDiscussionModelIds = ['native/model'];
      return { ...runtime, modelRef: `${params.runtimeId}/${params.model.id}` };
    }
    if (method === 'models.list') return { models: [{ provider: params.provider, id: 'native/model' }] };
    if (method === 'sessions.create') {
      effects.push(`create:${params.key}`);
      native.entries.set(params.key, { sessionId: `${params.agentId}-native`, lifecycleRevision: 'revision',
        sessionRoot: params.cwd, permissionMode: params.permissionMode, agentRuntimeOverride: params.agentRuntime,
        providerOverride: params.agentRuntime, modelOverride: 'native/model' });
      return { key: params.key, sessionId: `${params.agentId}-native` };
    }
    if (method === 'acpx.agentRuntimes.describeRun') return { ...params, active: producerActive, proven: true,
      ownerGeneration: 'producer', lifecycleRevision: 'revision', modelRef: `${params.runtimeId}/native/model`,
      verifiedUseCases: ['conversation', 'discussion'] };
    if (method === 'teamDiscussion.reconcileSubjects' && options) {
      custody.bind.mockImplementationOnce(async () => options.scopes?.includes('operator.read') === true);
      return call(method, params, { client: undefined, hasCurrentClientAuthority: undefined });
    }
    return call(method, params);
  });
  async function call(method: string, params: any, contextOverrides: Record<string, unknown> = {}) {
    let result: any, failure: any;
    const promise = methods.get(method)!({ params, client: { connect: { client: { mode: 'backend' } } },
      hasCurrentClientAuthority: () => true,
      respond: (ok: boolean, value: any, error: any) => { if (ok) result = value; else failure = error; }, ...contextOverrides });
    // Start responds before its owned dispatcher joins; other RPCs finish inline.
    if (method !== TeamDiscussionGateway.Start) await promise;
    else await vi.waitFor(() => { if (!result && !failure) throw new Error('No start ACK'); });
    if (failure) throw new Error(failure.message);
    return result;
  }
  const install = async () => {
    registerDiscussionService({ id: 'agent-team', lifecycle: createNativeLifecycleFixture(),
      runtime: { config: { current: () => config }, state: { resolveStateDir: () => root },
        channel: { commands: { isControlCommandMessage: () => false } }, gateway: { request: gateway },
        events: { onAgentEvent: vi.fn(() => () => {}) } }, logger: { warn: vi.fn() },
      registerService: (value: any) => { service = value; }, registerChannel: vi.fn(),
      registerTrustedToolPolicy: (value: any) => { policy = value; },
      registerGatewayMethod: (name: string, method: any) => methods.set(name, method),
      on: (name: string, handler: any) => hooks.set(name, handler),
    } as never);
    await service.start({ stateDir: root });
  };
  await install();
  const selections = ['alice', 'bob'].map((agentId, index) => ({ agentId, selectionRevision: 1,
    origin: 'assistant-default', selection: { runtimeId: runtimes[index].runtimeId, model: { kind: 'native', id: 'native/model' } },
    modelRef: `${runtimes[index].runtimeId}/native/model`, create: true }));
  const preparation = { roomId: 'room', cwd: root, permissionMode: 'full', sourceSessionId: 'source', summarySource: source,
    agentIds: ['alice', 'bob'], executionSelections: selections };
  let prepared: any[];
  const prepare = async (create = true, changes: Record<string, unknown> = {}) => {
    const result = await call(TeamDiscussionGateway.Prepare, { ...preparation, ...changes,
      executionSelections: selections.map(item => ({ ...item, create })) });
    prepared = result.members; return prepared;
  };
  native.execute.mockImplementation((input: any) => { options = input; return new Promise<void>(resolve => { cleanup = resolve; }); });
  const start = async (discussionId = 'batch', roomChanges: Record<string, unknown> = {}, stripRuntime = false,
    organizerExpiresAt?: number) => {
    const members = prepared.map(member => ({ agentId: member.agentId, sessionId: member.sessionId, lifecycleRevision: member.lifecycleRevision }));
    const room = { id: 'room', cwd: root, permissionMode: 'full', sourceSessionId: 'source', summarySource: source, members, ...roomChanges };
    return call(TeamDiscussionGateway.Start, { discussionId, room, organizerExpiresAt, members: stripRuntime ? prepared.map(({ runtimeId: _runtimeId,
      modelRef: _modelRef, policyFingerprint: _policyFingerprint, ...member }) => member) : prepared,
      send: { roomId: 'room', requestId: discussionId, expectedRevision: 1, message: 'Discuss', selectedAgentIds: [], rounds: 1 } });
  };
  const key = teamDiscussionSessionKey('room', 'alice');
  const identity = { sessionKey: key, sessionId: 'alice-native', runId: 'native-run', lifecycleRevision: 'revision' };
  const prompt = async (changes: any = {}) => hooks.get('before_prompt_build')!({}, { ...identity,
    inputProvenance: { kind: 'inter_session', sourceSessionKey: key, sourceChannel: 'agent-team', sourceTool: 'team_discussion' }, ...changes });
  const admit = async (changes: Record<string, unknown> = {}) => hooks.get('before_agent_run')!({}, { ...identity,
    inputProvenance: { kind: 'inter_session', sourceSessionKey: key, sourceChannel: 'agent-team', sourceTool: 'team_discussion' }, ...changes });
  const evaluate = (toolName = 'read', changes: any = {}) => policy.evaluate({ toolName }, { ...identity, ...changes });
  const finish = async () => { cleanup?.(); await service.stop(); };
  return { root, dataDirectory, source, config, effects, owners, prepare, start, call, identity, prompt, admit, evaluate, finish, gateway,
    clearPublishedModels: () => { for (const runtime of runtimes) runtime.verifiedDiscussionModelIds = []; },
    startup: () => hooks.get('gateway_start')!({}, {}),
    releaseCleanup: () => cleanup?.(),
    get options() { return options; }, get service() { return service; },
    retireProducer: () => { producerActive = false; },
    restart: async () => { await service.stop(); ownerId = 'registration-2'; await install(); },
  };
}

function alternativeSource(f: Awaited<ReturnType<typeof fixture>>) {
  const source = { agentId: 'alternate', sessionKey: 'agent:alternate:justdo:alternate-source',
    sessionId: 'alternate-native', lifecycleRevision: 'alternate-revision' };
  f.config.agents.entries.alternate = { tools: { allow: ['read', 'write'] } };
  native.entries.set(source.sessionKey, { ...source, sessionRoot: f.root, permissionMode: 'full', agentRuntimeOverride: 'openclaw' });
  return { summarySource: source, sourceSessionId: 'alternate-source' };
}

it('rejects a noncanonical managed room before marking, catalog lookup, reservation or native mutation', async () => {
  const f = await fixture();
  await expect(f.prepare(true, { roomId: 'Room' })).rejects.toThrow('teamDiscussionSessionChanged');
  expect(f.gateway).not.toHaveBeenCalled();
  expect(native.owner.reserve).not.toHaveBeenCalled();
  expect(native.patch).not.toHaveBeenCalled();
  expect(existsSync(path.join(f.dataDirectory, 'discussion-receipts', 'Room.json.managed'))).toBe(false);
  expect(f.effects).toEqual([]);
  await f.finish();
});

it('rejects a noncanonical managed Start before runtime qualification or native dispatch', async () => {
  const f = await fixture(); const prepared = await f.prepare();
  f.gateway.mockClear();
  await expect(f.call(TeamDiscussionGateway.Start, { discussionId: 'batch',
    room: { id: 'Room', cwd: f.root, permissionMode: 'full', sourceSessionId: 'source', summarySource: f.source,
      members: prepared.map(({ agentId, sessionId, lifecycleRevision }) => ({ agentId, sessionId, lifecycleRevision })) },
    members: prepared, send: { roomId: 'Room', requestId: 'batch', expectedRevision: 1, message: 'Discuss', selectedAgentIds: [], rounds: 1 },
  })).rejects.toThrow('teamDiscussionSessionChanged');
  expect(f.gateway).not.toHaveBeenCalled();
  expect(native.execute).not.toHaveBeenCalled();
  await f.finish();
});

it('keeps an unexpected create-key acknowledgement pending without patching or enrolling it', async () => {
  const f = await fixture(); const implementation = f.gateway.getMockImplementation()!;
  f.gateway.mockImplementation(async (method, params, options) => {
    const result = await implementation(method, params, options);
    return method === 'sessions.create' ? { ...result, key: params.key.replace(':room', ':Room') } : result;
  });
  await expect(f.prepare()).rejects.toThrow('teamDiscussionSessionChanged');
  expect(native.patch).not.toHaveBeenCalled();
  expect(native.owner.enroll).not.toHaveBeenCalled();
  expect(f.owners.get(f.identity.sessionKey).state).toBe('pending');
  expect(f.effects).toEqual([`reserve:${f.identity.sessionKey}`, `create:${f.identity.sessionKey}`]);
  await f.finish();
});

it('does not recover or recreate a historical managed subject with a noncanonical key', async () => {
  const f = await fixture();
  const sessionKey = teamDiscussionSessionKey('Room', 'alice');
  new DiscussionSubjects(path.join(f.dataDirectory, 'discussion-subjects')).reserve({ version: 1, roomId: 'Room', sessionKey,
    sessionId: 'historical-native', lifecycleRevision: 'historical-revision', sessionRoot: f.root,
    runtimeId: 'acp-claude', modelRef: 'acp-claude/native/model', reservationId: 'historical-reservation' });
  new DiscussionLedger(path.join(f.dataDirectory, 'discussion-receipts')).markManagedRoom('Room');
  await f.restart(); f.gateway.mockClear();
  await f.call('teamDiscussion.reconcileSubjects', {});
  expect(f.gateway).not.toHaveBeenCalled();
  expect(native.owner.enroll).not.toHaveBeenCalled();
  expect(native.owner.reserve).not.toHaveBeenCalled();
  expect(native.execute).not.toHaveBeenCalled();
  await f.finish();
});

it.each(['omitted-source', 'replacement-source', 'omitted-runtime-and-source'])(
  'rejects a caller projection with %s before model qualification or execution', async mismatch => {
    const f = await fixture(); await f.prepare();
    const changes = mismatch === 'replacement-source' ? alternativeSource(f)
      : { summarySource: undefined, sourceSessionId: undefined };
    f.gateway.mockClear();
    await expect(f.start('batch', changes, mismatch === 'omitted-runtime-and-source')).rejects.toThrow('teamDiscussionSessionChanged');
    expect(f.gateway).not.toHaveBeenCalled();
    expect(native.execute).not.toHaveBeenCalled();
    await f.finish();
  },
);

it('does not inject a source into a subject originally prepared without one', async () => {
  const f = await fixture(); await f.prepare(true, { summarySource: undefined, sourceSessionId: undefined });
  f.gateway.mockClear();
  await expect(f.start()).rejects.toThrow('teamDiscussionSessionChanged');
  expect(f.gateway).not.toHaveBeenCalled();
  expect(native.execute).not.toHaveBeenCalled();
  await f.finish();
});

it('checks an existing subject source before preparing or patching its security metadata', async () => {
  const f = await fixture(); await f.prepare();
  const changes = alternativeSource(f);
  const entries = JSON.stringify([...native.entries]);
  native.patch.mockClear(); f.gateway.mockClear();
  await expect(f.prepare(false, changes)).rejects.toThrow('teamDiscussionSessionChanged');
  expect(native.patch).not.toHaveBeenCalled();
  expect(f.gateway).not.toHaveBeenCalled();
  expect(JSON.stringify([...native.entries])).toBe(entries);
  await f.finish();
});

it.each(['omit', 'builtin'] as const)('does not downgrade managed preparation by %s execution selections', async mode => {
  const f = await fixture(); await f.prepare();
  const entries = JSON.stringify([...native.entries]);
  native.patch.mockClear(); f.gateway.mockClear();
  await expect(f.call(TeamDiscussionGateway.Prepare, { roomId: 'room', cwd: f.root, permissionMode: 'full',
    sourceSessionId: 'source', summarySource: f.source, agentIds: ['alice', 'bob'],
    ...(mode === 'builtin' ? { executionSelections: ['alice', 'bob'].map(agentId => ({ agentId, selectionRevision: 1,
      origin: 'assistant-default', selection: { runtimeId: 'openclaw', model: { kind: 'provider', ref: 'internal/changed' } },
      modelRef: 'internal/changed', create: false })) } : {}),
  })).rejects.toThrow('teamDiscussionSessionChanged');
  expect(native.patch).not.toHaveBeenCalled();
  expect(f.gateway).not.toHaveBeenCalled();
  expect(JSON.stringify([...native.entries])).toBe(entries);
  await f.finish();
});

it('retains the Required fence before Start when optional anchors and runtime fields are removed together', async () => {
  const f = await fixture(); await f.prepare();
  unlinkSync(path.join(f.dataDirectory, 'discussion-receipts', 'room.json.managed'));
  for (const file of readdirSync(path.join(f.dataDirectory, 'discussion-subjects')))
    unlinkSync(path.join(f.dataDirectory, 'discussion-subjects', file));
  await f.restart();
  for (const value of f.owners.values()) value.receipt.owner.registrationId = 'registration-2';
  f.gateway.mockClear();
  await expect(f.start('batch', { summarySource: undefined, sourceSessionId: undefined }, true))
    .rejects.toThrow('teamDiscussionSessionChanged');
  expect(native.execute).not.toHaveBeenCalled();
  expect(f.gateway).not.toHaveBeenCalled();
  await f.finish();
});

it('keeps the nested owner-read scope in the actual startup reconciliation request', async () => {
  const f = await fixture();
  await expect(f.gateway('teamDiscussion.reconcileSubjects', {}, { scopes: ['operator.admin'] }))
    .rejects.toThrow('teamDiscussionSessionChanged');
  await f.prepare(); await f.restart(); f.gateway.mockClear();
  await f.startup();
  expect(f.gateway.mock.calls).toEqual([['teamDiscussion.reconcileSubjects', {}, { scopes: ['operator.admin', 'operator.read'] }]]);
  expect(f.owners.get(f.identity.sessionKey).receipt.owner.registrationId).toBe('registration-2');
  expect(native.execute).not.toHaveBeenCalled();
  await f.finish();
});

it.each(['revoked-client', 'nonce-proof-unavailable', 'retired-service'] as const)(
  'rejects metadata recovery with %s without adopting the prior owner', async failure => {
    const f = await fixture(); await f.prepare(); await f.restart();
    native.owner.enroll.mockClear(); f.effects.splice(0);
    if (failure === 'nonce-proof-unavailable') custody.bind.mockResolvedValueOnce(false);
    if (failure === 'retired-service') await f.service.stop();
    await expect(f.call('teamDiscussion.reconcileSubjects', {}, { client: undefined,
      hasCurrentClientAuthority: failure === 'revoked-client' ? () => false : undefined,
    })).rejects.toThrow('teamDiscussionSessionChanged');
    expect(native.owner.enroll).not.toHaveBeenCalled();
    expect(f.owners.get(f.identity.sessionKey).receipt.owner.registrationId).toBe('registration-1');
    expect(native.execute).not.toHaveBeenCalled();
    expect(f.effects).toEqual([]);
    await f.finish();
  },
);

it('reserves a required negative fence before native creation and enrolls every owned exact member', async () => {
  const f = await fixture();
  await f.prepare();
  expect(f.effects).toEqual(['reserve:agent:alice:agent-team:group:room', 'create:agent:alice:agent-team:group:room',
    'enroll:agent:alice:agent-team:group:room', 'reserve:agent:bob:agent-team:group:room',
    'create:agent:bob:agent-team:group:room', 'enroll:agent:bob:agent-team:group:room']);
  expect(native.owner.reserve).not.toHaveBeenCalledWith({ sessionKey: f.source.sessionKey });
  expect(f.gateway.mock.calls.filter(([method]) => method === 'acpx.agentRuntimes.resolve')).toHaveLength(2);
  await f.finish();
});

it('reuses only backend-published exact models through native preparation and Start', async () => {
  const f = await fixture();
  for (const agentId of ['alice', 'bob']) {
    const runtimeId = agentId === 'alice' ? 'acp-claude' : 'acp-codex';
    await f.call(TeamDiscussionGateway.ResolveExecution, {
      agentId, selection: { runtimeId, model: { kind: 'native', id: 'native/model' } }, permissionMode: 'full',
    });
  }
  await f.prepare();
  await f.prepare(false);
  await f.start();
  expect(f.gateway.mock.calls.filter(([method]) => method === 'acpx.agentRuntimes.resolve')).toHaveLength(2);

  f.clearPublishedModels();
  await expect(f.options.beforeParticipant('alice')).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(f.gateway.mock.calls.filter(([method]) => method === 'acpx.agentRuntimes.resolve')).toHaveLength(2);
  expect(await f.evaluate()).toMatchObject({ allow: false });
  await f.finish();
});

it('validates a queued input for prepared external members without requiring a dispatch receipt', async () => {
  const f = await fixture();
  const members = (await f.prepare()).map(({ agentId, sessionId, lifecycleRevision }) => ({
    agentId, sessionId, lifecycleRevision,
  }));
  const room = { id: 'room', revision: 1, cwd: f.root, permissionMode: 'full', sourceSessionId: 'source',
    summarySource: f.source, members };
  const send = { roomId: room.id, requestId: 'queued', expectedRevision: 1,
    message: 'Discuss', selectedAgentIds: [], rounds: 1 };

  await expect(f.call(TeamDiscussionGateway.Validate, { room, send })).resolves.toEqual({ valid: true });
  const key = f.identity.sessionKey;
  native.entries.set(key, { ...native.entries.get(key), sessionId: 'replacement' });
  await expect(f.call(TeamDiscussionGateway.Validate, { room, send })).resolves.toEqual({
    valid: false, error: 'teamDiscussionSessionChanged',
  });
  expect(native.execute).not.toHaveBeenCalled();
  await f.finish();
});

it('does not create a native subject after an unknown reservation acknowledgement', async () => {
  const f = await fixture();
  native.owner.reserve.mockRejectedValueOnce(new Error('ACK lost'));
  await expect(f.prepare()).rejects.toThrow('ACK lost');
  expect(f.effects).toEqual([]);
  expect(f.gateway.mock.calls.some(([method]) => method === 'sessions.create')).toBe(false);
  await f.finish();
});

it.each(['prepare', 'start'] as const)('fences native %s effects when the organizer expires during a catalog read', async operation => {
  const f = await fixture();
  if (operation === 'start') await f.prepare();
  const now = Date.now();
  const expiry = now + 30_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const implementation = f.gateway.getMockImplementation()!;
  f.gateway.mockClear();
  f.gateway.mockImplementation(async (method, params, options) => {
    if (method === 'acpx.agentRuntimes.list') {
      reached.resolve();
      await resume.promise;
    }
    return implementation(method, params, options);
  });
  try {
    const result = operation === 'prepare'
      ? f.prepare(true, { organizerExpiresAt: expiry })
      : f.start('batch', {}, false, expiry);
    await reached.promise;
    clock.mockReturnValue(expiry);
    resume.resolve();

    await expect(result).rejects.toThrow('teamDiscussionSessionChanged');
    expect(f.gateway.mock.calls.some(([method]) => ['acpx.agentRuntimes.resolve', 'sessions.create'].includes(method))).toBe(false);
    expect(native.execute).not.toHaveBeenCalled();
    expect(custody.writeExecutionReceipt).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
    await f.finish();
  }
});

it('reconciles an existing exact owner after restart without new native creation or model input', async () => {
  const f = await fixture(); await f.prepare();
  await f.restart();
  f.effects.splice(0); f.gateway.mockClear();
  await f.call('teamDiscussion.reconcileSubjects', {});
  expect([...f.effects].sort()).toEqual(['enroll:agent:alice:agent-team:group:room', 'enroll:agent:bob:agent-team:group:room']);
  expect(f.owners.get(f.identity.sessionKey).receipt.owner.registrationId).toBe('registration-2');
  expect(f.gateway.mock.calls.some(([method]) => ['chat.send', 'sessions.create'].includes(method))).toBe(false);
  expect(native.execute).not.toHaveBeenCalled();
  expect(f.gateway.mock.calls.filter(([method]) => ['acpx.agentRuntimes.list', 'acpx.agentRuntimes.resolve', 'models.list'].includes(method))).toHaveLength(0);
  await f.finish();
});

it('restores only policy metadata while an unavailable runtime and a bare group turn remain denied', async () => {
  const f = await fixture(); await f.prepare(); await f.restart();
  const implementation = f.gateway.getMockImplementation()!;
  f.gateway.mockClear();
  f.gateway.mockImplementation((method, params) => method === 'acpx.agentRuntimes.list'
    ? Promise.resolve({ runtimes: [{ runtimeId: 'acp-claude', registered: false, verifiedUseCases: [], permissionModes: [] }] })
    : implementation(method, params));
  await f.call('teamDiscussion.reconcileSubjects', {});
  expect(f.owners.get(f.identity.sessionKey).receipt.owner.registrationId).toBe('registration-2');
  expect(f.gateway.mock.calls).toHaveLength(0);
  expect(await f.evaluate()).toMatchObject({ allow: false });
  expect(native.execute).not.toHaveBeenCalled();
  await expect(f.start()).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(native.execute).not.toHaveBeenCalled();
  await f.finish();
});

it('does not repair missing Required ownership for an existing subject', async () => {
  const f = await fixture(); await f.prepare();
  f.owners.delete(f.identity.sessionKey); f.effects.splice(0);
  await expect(f.prepare(false)).rejects.toThrow('teamDiscussionSessionChanged');
  expect(f.effects).toEqual([]);
  await f.finish();
});

it('joins prompt ingress captured before native start with that exact execution and live participant', async () => {
  const f = await fixture(); await f.prepare(); await f.start();
  const resolutions = f.gateway.mock.calls.filter(([method]) => method === 'acpx.agentRuntimes.resolve').length;
  await f.options.beforeParticipant('alice');
  expect(f.gateway.mock.calls.filter(([method]) => method === 'acpx.agentRuntimes.resolve')).toHaveLength(resolutions);
  native.delivery = { agentId: 'alice', sessionKey: f.identity.sessionKey };
  await f.prompt();
  const before = await f.call(TeamDiscussionGateway.Status, { roomId: 'room', discussionId: 'batch' });
  expect(before.executions).toEqual([]);
  f.options.onExecution({ ...f.identity, agentId: 'alice', discussionId: 'batch', outcome: 'running' });
  expect(await f.evaluate()).toBeUndefined();
  f.options.onOutcome('alice', 'completed', f.identity.runId);
  expect(await f.evaluate()).toMatchObject({ allow: false });
  await f.finish();
});

it('admits captured native group input before visible execution start without granting tool access', async () => {
  const f = await fixture(); await f.prepare(); await f.start(); await f.options.beforeParticipant('alice');
  native.delivery = { agentId: 'alice', sessionKey: f.identity.sessionKey };
  await f.prompt(); f.gateway.mockClear();
  expect(await f.admit()).toBeUndefined();
  expect(f.gateway.mock.calls.map(([method]) => method)).toEqual(['teamDiscussion.checkMemberAdmission']);
  expect((await f.call(TeamDiscussionGateway.Status, { roomId: 'room', discussionId: 'batch' })).executions).toEqual([]);
  expect(await f.evaluate()).toMatchObject({ allow: false });
  await f.finish();
});

it.each(['bare-input', 'missing-capture', 'missing-epoch', 'forged-source', 'wrong-run', 'changed-revision', 'closed-owner', 'retired-owner'] as const)(
  'blocks managed model input with %s before a visible execution start', async mismatch => {
    const f = await fixture(); await f.prepare(); await f.start(); await f.options.beforeParticipant('alice');
    native.delivery = { agentId: 'alice', sessionKey: f.identity.sessionKey };
    if (mismatch !== 'missing-capture') await f.prompt();
    const changes: Record<string, unknown> = {};
    if (mismatch === 'bare-input') { native.delivery = undefined; changes.inputProvenance = undefined; }
    if (mismatch === 'missing-epoch') f.options.afterParticipant('alice');
    if (mismatch === 'forged-source') changes.inputProvenance = { kind: 'inter_session',
      sourceSessionKey: teamDiscussionSessionKey('other', 'alice'), sourceChannel: 'agent-team', sourceTool: 'team_discussion' };
    if (mismatch === 'wrong-run') changes.runId = 'uncaptured-native-run';
    if (mismatch === 'changed-revision') native.entries.get(f.identity.sessionKey).lifecycleRevision = 'replacement';
    if (mismatch === 'closed-owner') new DiscussionLedger(path.join(f.dataDirectory, 'discussion-receipts')).closeRoom('room');
    if (mismatch === 'retired-owner') native.owner.isCurrent.mockReturnValue(false);
    f.gateway.mockClear();
    expect(await f.admit(changes)).toMatchObject({ outcome: 'block' });
    expect(f.gateway.mock.calls.map(([method]) => method)).toEqual(['teamDiscussion.checkMemberAdmission']);
    expect((await f.call(TeamDiscussionGateway.Status, { roomId: 'room', discussionId: 'batch' })).executions).toEqual([]);
    await f.finish();
  },
);

it('leaves an exact unguarded builtin subject on its original model admission path', async () => {
  const f = await fixture();
  native.entries.set(f.identity.sessionKey, { sessionId: f.identity.sessionId, lifecycleRevision: 'revision',
    sessionRoot: f.root, permissionMode: 'full', agentRuntimeOverride: 'openclaw' });
  expect(await f.admit({ inputProvenance: undefined })).toBeUndefined();
  expect(await f.call('teamDiscussion.checkMemberAdmission', f.identity,
    { client: { connect: { client: { mode: 'ui' } } } })).toEqual({ managed: false });
  expect(native.execute).not.toHaveBeenCalled();
  expect(native.owner.reserve).not.toHaveBeenCalled();
  await f.finish();
});

it.each(['no-group-scope', 'wrong-source', 'wrong-session', 'wrong-run'])(
  'rejects %s without borrowing an active discussion permit', async mismatch => {
    const f = await fixture(); await f.prepare(); await f.start(); await f.options.beforeParticipant('alice');
    if (mismatch !== 'no-group-scope') native.delivery = { agentId: 'alice', sessionKey: f.identity.sessionKey };
    const changes = mismatch === 'wrong-source' ? { inputProvenance: { kind: 'inter_session',
      sourceSessionKey: teamDiscussionSessionKey('other', 'alice'), sourceChannel: 'agent-team', sourceTool: 'team_discussion' } }
      : mismatch === 'wrong-session' ? { sessionId: 'other-native' } : {};
    if (mismatch === 'wrong-session') await expect(f.prompt(changes)).rejects.toThrow('teamDiscussionSessionChanged');
    else await f.prompt(changes);
    f.options.onExecution({ ...f.identity, agentId: 'alice', discussionId: 'batch', outcome: 'running' });
    expect(await f.evaluate('read', mismatch === 'wrong-run' ? { runId: 'unrelated-run' } : {})).toMatchObject({ allow: false });
    await f.finish();
  },
);

it('checks the current runtime producer and source ceiling again at each tool', async () => {
  const f = await fixture(); await f.prepare(); await f.start(); await f.options.beforeParticipant('alice');
  native.delivery = { agentId: 'alice', sessionKey: f.identity.sessionKey }; await f.prompt();
  f.options.onExecution({ ...f.identity, agentId: 'alice', discussionId: 'batch', outcome: 'running' });
  expect(await f.evaluate()).toBeUndefined();
  f.retireProducer();
  expect(await f.evaluate()).toMatchObject({ allow: false });
  expect(f.options.signal.aborted).toBe(true);
  await f.finish();
});

it('denies a missing managed marker while its immutable subject anchor remains', async () => {
  const f = await fixture(); await f.prepare();
  unlinkSync(path.join(f.dataDirectory, 'discussion-receipts', 'room.json.managed'));
  expect(await f.evaluate()).toMatchObject({ allow: false });
  await f.finish();
});

it.each([
  { webSearch: false },
  { mcpServers: { sourceServer: false }, skills: { sourceSkill: false } },
])('rejects a tightened source overlay until exact member preparation applies it: %j', async overlay => {
  const f = await fixture(); await f.prepare();
  native.entries.set(f.source.sessionKey, { ...native.entries.get(f.source.sessionKey), toolOverrides: overlay });
  await expect(f.start()).rejects.toThrow('teamDiscussionSourcePolicyUnsupported');
  expect(native.execute).not.toHaveBeenCalled();
  await f.prepare(false);
  expect(native.entries.get(f.identity.sessionKey).toolOverrides).toMatchObject(overlay);
  await f.start();
  expect(native.execute).toHaveBeenCalledOnce();
  await f.finish();
});

it('does not turn missing optional anchors into legacy tools while Required ownership remains active', async () => {
  const f = await fixture(); await f.prepare();
  unlinkSync(path.join(f.dataDirectory, 'discussion-receipts', 'room.json.managed'));
  for (const file of readdirSync(path.join(f.dataDirectory, 'discussion-subjects')))
    unlinkSync(path.join(f.dataDirectory, 'discussion-subjects', file));
  // A new materialized registration has no in-memory "seen" files. Its checks
  // still route to the published owner / Required receipt instead of granting.
  await f.restart();
  for (const value of f.owners.values()) value.receipt.owner.registrationId = 'registration-2';
  expect((await native.owner.inspect(f.identity)).state).toBe('active');
  expect(await f.evaluate()).toMatchObject({ allow: false });
  await expect(f.prepare(false)).rejects.toThrow('teamDiscussionSessionChanged');
  await f.finish();
});

it('holds Stop until the dispatcher joins cleanup even before a native start callback', async () => {
  const f = await fixture(); await f.prepare(); await f.start(); await f.options.beforeParticipant('alice');
  native.delivery = { agentId: 'alice', sessionKey: f.identity.sessionKey }; await f.prompt();
  let stopped = false;
  const stopping = f.call(TeamDiscussionGateway.Stop, { roomId: 'room', discussionId: 'batch' }).then(value => {
    stopped = true; return value;
  });
  await vi.waitFor(() => expect(f.options.signal.aborted).toBe(true));
  expect(stopped).toBe(false);
  f.options.onUnobservedExecution();
  f.releaseCleanup();
  expect((await stopping).state).toBe('unknown');
  // A callback arriving after dispatcher join cannot retrospectively associate
  // every potentially admitted run with this one observed terminal.
  f.options.onExecution({ ...f.identity, agentId: 'alice', discussionId: 'batch', outcome: 'running' });
  f.options.onOutcome('alice', 'completed', f.identity.runId);
  const status = await f.call(TeamDiscussionGateway.Status, { roomId: 'room', discussionId: 'batch' });
  expect(status.state).toBe('unknown');
  expect(custody.writeExecutionReceipt).toHaveBeenLastCalledWith(expect.objectContaining({ cleanupComplete: false }));
  await f.finish();
});

it('does not let another exact settled member conceal an unlocated dispatch during generic cleanup', async () => {
  const f = await fixture(); await f.prepare(); await f.start();
  f.options.onExecution({ agentId: 'bob', sessionKey: 'agent:bob:agent-team:group:room', sessionId: 'bob-native',
    lifecycleRevision: 'revision', discussionId: 'batch', runId: 'bob-known-run', outcome: 'running' });
  f.options.onOutcome('bob', 'completed', 'bob-known-run');
  f.options.onUnobservedExecution();
  f.releaseCleanup();
  await vi.waitFor(() => expect(custody.writeExecutionReceipt).toHaveBeenLastCalledWith(expect.objectContaining({
    cleanupComplete: false, subjects: [expect.objectContaining({ runId: 'bob-known-run' })],
  })));
  expect((await f.call(TeamDiscussionGateway.Status, { roomId: 'room', discussionId: 'batch' })).state).toBe('unknown');
  await f.finish();
});

it.each(['batch', 'another-batch'])(
  'admits only one native Start while the same room is preparing (concurrent ID: %s)', async discussionId => {
    const f = await fixture(); await f.prepare();
    f.clearPublishedModels();
    const implementation = f.gateway.getMockImplementation()!;
    let release!: () => void;
    let entered = false;
    f.gateway.mockImplementation(async (method, params) => {
      if (method === 'acpx.agentRuntimes.resolve' && !entered) {
        entered = true; await new Promise<void>(resolve => { release = resolve; });
      }
      return implementation(method, params);
    });
    const first = f.start();
    await vi.waitFor(() => expect(entered).toBe(true));
    await expect(f.start(discussionId)).rejects.toThrow('teamDiscussionBusy');
    expect(native.execute).not.toHaveBeenCalled();
    release(); await first;
    expect(native.execute).toHaveBeenCalledOnce();
    await f.finish();
  },
);

it.each(['stop', 'service-stop'] as const)('joins and invalidates a native Start preflight during %s', async stopKind => {
  const f = await fixture(); await f.prepare();
  f.clearPublishedModels();
  const implementation = f.gateway.getMockImplementation()!;
  let release!: () => void;
  let entered = false;
  f.gateway.mockImplementation(async (method, params) => {
    if (method === 'acpx.agentRuntimes.resolve' && !entered) {
      entered = true; await new Promise<void>(resolve => { release = resolve; });
    }
    return implementation(method, params);
  });
  const first = f.start().then(value => value, error => error);
  await vi.waitFor(() => expect(entered).toBe(true));
  let stopped = false;
  const stopping = (stopKind === 'stop' ? f.call(TeamDiscussionGateway.Stop, { roomId: 'room', discussionId: 'batch' })
    : f.service.stop()).then(value => { stopped = true; return value; });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(stopped).toBe(false);
  release();
  await stopping;
  expect((await first).message).toBe('teamDiscussionDisabled');
  expect(native.execute).not.toHaveBeenCalled();
  expect(custody.writeExecutionReceipt).not.toHaveBeenCalled();
  if (stopKind === 'stop') expect((await f.call(TeamDiscussionGateway.Status, { roomId: 'room', discussionId: 'batch' })).state).toBe('cancelled');
  await f.finish();
});

it('revokes an authenticated pending Start before awaiting the Stop owner proof', async () => {
  const f = await fixture(); await f.prepare();
  f.clearPublishedModels();
  const implementation = f.gateway.getMockImplementation()!;
  let releaseModel!: () => void;
  let entered = false;
  f.gateway.mockImplementation(async (method, params) => {
    if (method === 'acpx.agentRuntimes.resolve' && !entered) {
      entered = true; await new Promise<void>(resolve => { releaseModel = resolve; });
    }
    return implementation(method, params);
  });
  const first = f.start().then(value => value, error => error);
  await vi.waitFor(() => expect(entered).toBe(true));
  let releaseProof!: (ready: boolean) => void;
  custody.bind.mockImplementationOnce(() => new Promise<boolean>(resolve => { releaseProof = resolve; }));
  let stopped = false;
  const stopping = f.call(TeamDiscussionGateway.Stop, { roomId: 'room', discussionId: 'batch' })
    .then(value => { stopped = true; return value; });
  await vi.waitFor(() => expect(releaseProof).toBeTypeOf('function'));
  releaseModel();
  expect((await first).message).toBe('teamDiscussionDisabled');
  expect(stopped).toBe(false);
  expect(native.execute).not.toHaveBeenCalled();
  releaseProof(true);
  expect((await stopping).state).toBe('cancelled');
  await f.finish();
});

it('does not treat an outcome for another native run as the latest member terminal', async () => {
  const f = await fixture(); await f.prepare(); await f.start();
  f.options.onExecution({ ...f.identity, agentId: 'alice', discussionId: 'batch', outcome: 'running' });
  f.options.onOutcome('alice', 'completed', 'unrelated-run');
  await f.finish();
  const status = await f.call(TeamDiscussionGateway.Status, { roomId: 'room', discussionId: 'batch' });
  expect(status.executions).toMatchObject([{ runId: f.identity.runId, outcome: 'running' }]);
});
