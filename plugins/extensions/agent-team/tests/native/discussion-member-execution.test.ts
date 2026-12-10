import { beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ entries: new Map<string, Record<string, unknown>>() }));
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({
  getSessionEntry: ({ sessionKey }: { sessionKey: string }) => native.entries.get(sessionKey.toLowerCase()),
  prepareSessionEntryPatch: vi.fn(async (input: {
    sessionKey: string;
    authority: { source(): void };
    prepare: (entry: unknown) => unknown;
  }) => {
    input.authority.source();
    const current = native.entries.get(input.sessionKey.toLowerCase())!;
    const patched = { ...current, ...await input.prepare(current) as object };
    native.entries.set(input.sessionKey.toLowerCase(), patched);
    return patched;
  }),
  patchSessionEntry: vi.fn(async (input: { sessionKey: string; update: (entry: unknown) => unknown; assertCommitAllowed: () => void }) => {
    input.assertCommitAllowed();
    const key = input.sessionKey.toLowerCase();
    const current = native.entries.get(key)!;
    native.entries.set(key, { ...current, ...await input.update(current) as object });
  }),
}));
vi.mock('openclaw/plugin-sdk/session-binding-runtime', () => ({
  composeSessionEntryCommitGuards: (guards: Array<() => void>) => () => {
    for (const guard of guards) guard();
  },
}));
vi.mock('openclaw/plugin-sdk/agent-harness-runtime', () => ({
  // This unit verifies composition and metadata; the prepared-host probe owns native matcher/tool behavior.
  toolPolicy: { createToolPolicyMatcher: () => () => true },
}));
vi.mock('openclaw/plugin-sdk/agent-runtime', () => ({ resolveDefaultModelForAgent: vi.fn() }));

import { resolveDefaultModelForAgent } from 'openclaw/plugin-sdk/agent-runtime';
import { patchSessionEntry, prepareSessionEntryPatch } from 'openclaw/plugin-sdk/session-store-runtime';

import { prepareDiscussionMemberExecution, prepareFrozenBuiltinDiscussionMemberExecution, resolveDiscussionExecution } from '../../discussion/discussion-member-execution';

const key = 'agent:member:agent-team:group:room';
const choice = { agentId: 'member', selectionRevision: 3, origin: 'assistant-default' as const,
  selection: { runtimeId: 'acp-claude', model: { kind: 'native' as const, id: 'Vendor/Model' } },
  modelRef: 'acp-claude/Vendor/Model', create: true };
const entry = () => ({ sessionId: 'native-member', lifecycleRevision: 'member-revision', sessionRoot: '/project',
  permissionMode: 'full', agentRuntimeOverride: 'acp-claude', providerOverride: 'acp-claude', modelOverride: 'Vendor/Model',
  authProfileOverride: 'member-account', toolOverrides: { skills: { member: false } } });
beforeEach(() => {
  native.entries.clear();
  vi.mocked(patchSessionEntry).mockClear();
  vi.mocked(prepareSessionEntryPatch).mockClear();
});

function fixture(useCases = ['conversation', 'discussion']) {
  const cfg = { agents: { entries: {
    main: { model: 'internal/source-model', skills: ['source-skill'], tools: { allow: ['group:fs'], deny: ['exec'] } },
    member: { model: 'internal/member-model', skills: ['member-skill'], tools: { allow: ['read', 'exec'] } },
  } } };
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'acpx.agentRuntimes.list') return { runtimes: [{ runtimeId: 'acp-claude', registered: true,
      verifiedUseCases: useCases, permissionModes: ['full'] }] };
    if (method === 'acpx.agentRuntimes.resolve') return { runtimeId: 'acp-claude', registered: true,
      modelRef: 'acp-claude/Vendor/Model', verifiedUseCases: useCases, permissionModes: ['full'] };
    if (method === 'sessions.create') {
      native.entries.set(String(params.key), entry());
      return { key: params.key, sessionId: entry().sessionId };
    }
    throw new Error('Unexpected native effect');
  });
  const source = { entry: { sessionId: 'native-source', permissionMode: 'full', modelOverride: 'source-model',
    agentRuntimeOverride: 'openclaw', authProfileOverride: 'source-account',
    toolOverrides: { skills: { source: false }, webSearch: false } }, assertCurrent: vi.fn(), assertExecutionCurrent: vi.fn() };
  const room = { id: 'room', cwd: '/project', permissionMode: 'full', summarySource: { agentId: 'main' },
    members: [{ agentId: 'member' }] };
  const api = { runtime: { config: { current: () => cfg }, gateway: { request } } };
  const prepare = (create = true) => prepareDiscussionMemberExecution(api as never, {
    room: room as never, selection: { ...choice, create }, source: source as never,
    permissionMode: 'full', assertCurrent: vi.fn(),
  });
  return { cfg, request, prepare, api, room, source };
}

it('rejects a managed key that native routing would canonicalize before qualification or reservation effects', async () => {
  const f = fixture();
  const beforeCreate = vi.fn();
  await expect(prepareDiscussionMemberExecution(f.api as never, {
    room: { ...f.room, id: 'Room' } as never, selection: choice, source: f.source as never,
    permissionMode: 'full', assertCurrent: vi.fn(), beforeCreate,
  })).rejects.toThrow('teamDiscussionSessionChanged');
  expect(f.request).not.toHaveBeenCalled();
  expect(beforeCreate).not.toHaveBeenCalled();
  expect(patchSessionEntry).not.toHaveBeenCalled();
});

it.each(['alias-key', 'missing-key', 'different-session'] as const)(
  'keeps creation with a %s acknowledgement unknown without patching the member', async mismatch => {
    const f = fixture();
    const implementation = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (method, params) => {
      if (method !== 'sessions.create') return implementation(method, params);
      native.entries.set(key, entry());
      return { key: mismatch === 'missing-key' ? undefined : mismatch === 'alias-key' ? key.replace('room', 'Room') : key,
        sessionId: mismatch === 'different-session' ? 'different-native' : entry().sessionId };
    });
    await expect(f.prepare()).rejects.toThrow('teamDiscussionSessionChanged');
    expect(patchSessionEntry).not.toHaveBeenCalled();
  },
);

it('uses native creation to pin the exact model and runtime without a display catalog read', async () => {
  const f = fixture();
  const prepared = await f.prepare();
  expect(f.request).toHaveBeenLastCalledWith('sessions.create', expect.objectContaining({
    key, model: 'acp-claude/Vendor/Model', agentRuntime: 'acp-claude', permissionMode: 'full',
  }), expect.anything());
  expect(prepared.executionBinding).toMatchObject({ sessionKey: key, runtimeId: 'acp-claude', modelRef: choice.modelRef });
  expect(native.entries.get(key)).toMatchObject({ authProfileOverride: 'member-account', modelOverride: 'Vendor/Model',
    agentRuntimeOverride: 'acp-claude', elevatedLevel: 'off',
    toolOverrides: { skills: { member: false, source: false }, webSearch: false } });
  expect(f.cfg.agents.entries.member.skills).toEqual(['member-skill']);
});

it('uses the exact model returned by the discussion qualification request', async () => {
  const f = fixture();
  await expect(resolveDiscussionExecution(f.api as never, {
    agentId: choice.agentId,
    selection: choice.selection,
    permissionMode: 'full',
  })).resolves.toEqual({ runtimeId: choice.selection.runtimeId, modelRef: choice.modelRef });
  expect(f.request.mock.calls).toEqual([
    ['acpx.agentRuntimes.resolve', choice.selection, expect.anything()],
  ]);
});

it('reports an invalid discussion selection when OpenClaw has no configured default model', async () => {
  const f = fixture();
  vi.mocked(resolveDefaultModelForAgent).mockReturnValueOnce(undefined);

  await expect(resolveDiscussionExecution(f.api as never, {
    agentId: 'member',
    selection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' } },
    permissionMode: 'full',
  })).rejects.toThrow('teamExecutionSelectionInvalid');
  expect(f.request).not.toHaveBeenCalled();
});

it('rejects a guarded external discussion before querying the runtime owner', async () => {
  const f = fixture();
  await expect(resolveDiscussionExecution(f.api as never, {
    agentId: choice.agentId,
    selection: choice.selection,
    permissionMode: 'ask',
  })).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(f.request).not.toHaveBeenCalled();
});

it('does not promote conversation/collaboration qualification to discussion execution', async () => {
  const unqualified = fixture(['conversation', 'collaboration']);
  await expect(unqualified.prepare()).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(unqualified.request.mock.calls.some(([method]) => method === 'sessions.create')).toBe(false);
});

it('only reconciles the original unknown native subject without replaying its creation', async () => {
  const f = fixture();
  await expect(f.prepare(false)).rejects.toThrow('teamDiscussionSessionChanged');
  native.entries.set(key, entry());
  expect((await f.prepare(false)).sessionId).toBe('native-member');
  expect(f.request.mock.calls.some(([method]) => method === 'sessions.create')).toBe(false);
});

const builtinChoice = {
  ...choice,
  selection: { runtimeId: 'openclaw', model: { kind: 'provider' as const, ref: 'internal/vendor/model' } },
  modelRef: 'internal/vendor/model',
};

function defaultBuiltinFixture(roomId = 'room') {
  const f = fixture();
  const defaultEntry = {
    ...entry(), agentRuntimeOverride: 'openclaw', modelOverrideSource: 'default',
    providerOverride: undefined, modelOverride: undefined,
  };
  const receipt = {
    key, sessionId: defaultEntry.sessionId, entry: { lifecycleRevision: defaultEntry.lifecycleRevision },
    resolved: { modelProvider: 'internal', model: 'vendor/model' },
  };
  const request = vi.fn(async () => {
    native.entries.set(key, defaultEntry);
    return receipt;
  });
  const api = { ...f.api, runtime: { ...f.api.runtime, gateway: { request } } };
  const input = { room: { ...f.room, id: roomId } as never, selection: builtinChoice, source: f.source as never,
    permissionMode: 'full', assertCurrent: vi.fn() };
  return { api, input, receipt, request };
}

it.each([
  ['mixed', prepareDiscussionMemberExecution, 'room'],
  ['OpenClaw-only', prepareFrozenBuiltinDiscussionMemberExecution, 'room'],
  ['OpenClaw-only with a case-normalized native key', prepareFrozenBuiltinDiscussionMemberExecution, 'Room'],
] as const)('pins the acknowledged default-shaped OpenClaw member in a %s room', async (_kind, prepare, roomId) => {
  const { api, input, receipt, request } = defaultBuiltinFixture(roomId);

  const member = await prepare(api as never, input);

  expect(member.executionBinding).toMatchObject({ sessionKey: `agent:member:agent-team:group:${roomId}`, sessionId: receipt.sessionId,
    lifecycleRevision: receipt.entry.lifecycleRevision, modelRef: builtinChoice.modelRef });
  expect(native.entries.get(key)).toMatchObject({ providerOverride: 'internal', modelOverride: 'vendor/model',
    modelOverrideSource: 'user', modelOverrideRouteResolution: 'resolved' });
  expect(request).toHaveBeenCalledOnce();
  expect(prepareSessionEntryPatch).toHaveBeenCalledOnce();
});

it('does not pin a model different from the default route in the create receipt', async () => {
  const { api, input, receipt } = defaultBuiltinFixture();
  receipt.resolved.model = 'another-model';

  await expect(prepareDiscussionMemberExecution(api as never, input)).rejects.toThrow('teamDiscussionSessionChanged');

  expect(prepareSessionEntryPatch).not.toHaveBeenCalled();
});

it('preserves a same-session model edit that arrives before the default pin', async () => {
  const { api, input } = defaultBuiltinFixture();
  vi.mocked(prepareSessionEntryPatch).mockImplementationOnce(async params => {
    const changed = { ...native.entries.get(key)!, providerOverride: 'internal',
      modelOverride: 'new-selection', modelOverrideSource: 'user' };
    native.entries.set(key, changed);
    await params.prepare(changed as never, {});
    return changed as never;
  });

  await expect(prepareDiscussionMemberExecution(api as never, input)).rejects.toThrow('teamDiscussionSessionChanged');

  expect(native.entries.get(key)?.modelOverride).toBe('new-selection');
});

it('keeps a frozen builtin model and runtime when a later profile default selects an external runtime', async () => {
  const f = fixture();
  f.cfg.agents.entries.member.model = 'acp-codex/new-default';
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    expect(method).toBe('sessions.create');
    native.entries.set(String(params.key), { ...entry(), agentRuntimeOverride: params.agentRuntime,
      providerOverride: 'internal', modelOverride: 'original-model' });
    return { key: params.key, sessionId: entry().sessionId };
  });
  const source = { entry: { permissionMode: 'full', providerOverride: 'source', modelOverride: 'latest-model',
    agentRuntimeOverride: 'openclaw', authProfileOverride: 'source-account', toolOverrides: { webSearch: false } }, assertCurrent: vi.fn() };
  const prepared = await prepareFrozenBuiltinDiscussionMemberExecution({ runtime: { config: { current: () => f.cfg },
    gateway: { request } } } as never, {
    room: { id: 'room', cwd: '/project' } as never,
    selection: { ...choice, selection: { runtimeId: 'openclaw', model: { kind: 'provider', ref: 'internal/original-model' } },
      modelRef: 'internal/original-model' }, source: source as never, permissionMode: 'full', assertCurrent: vi.fn(),
  });
  expect(request).toHaveBeenCalledExactlyOnceWith('sessions.create', expect.objectContaining({
    model: 'internal/original-model', agentRuntime: 'openclaw',
  }), expect.anything());
  expect(prepared.runtimeId).toBeUndefined();
  expect(prepared.frozenBuiltinModelRef).toBe('internal/original-model');
  expect(prepared.executionBinding).toMatchObject({ runtimeId: 'openclaw', modelRef: 'internal/original-model' });
  expect(native.entries.get(key)).toMatchObject({ agentRuntimeOverride: 'openclaw', providerOverride: 'internal',
    modelOverride: 'original-model', authProfileOverride: 'member-account', toolOverrides: { webSearch: false } });
});
