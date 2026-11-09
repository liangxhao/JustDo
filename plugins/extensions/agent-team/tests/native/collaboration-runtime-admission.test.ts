import { beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ entry: undefined as Record<string, unknown> | undefined }));
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({ getSessionEntry: () => native.entry }));

import { assertNativeTeamRuntime } from '../../collaboration/runtime-admission';

const identity = { sessionKey: 'agent:developer:justdo:conversation', sessionId: 'native-member', runId: 'run' };
const proof = { ...identity, lifecycleRevision: 'revision', runtimeId: 'acp-claude',
  active: true, proven: true, ownerGeneration: 'adapter-generation/run-grant', modelRef: 'acp-claude/original-model',
  verifiedUseCases: ['conversation', 'collaboration'] };
const config = { agents: { entries: { developer: {} } } };
const inventory = (useCases: string[]) => ({ runtimes: [{ runtimeId: 'acp-claude', registered: true,
  verifiedUseCases: useCases, permissionModes: ['full'] }] });
const api = (request: ReturnType<typeof vi.fn>) => ({
  runtime: { config: { current: () => config }, gateway: { request } },
});
beforeEach(() => {
  native.entry = { sessionId: identity.sessionId, lifecycleRevision: 'revision',
    agentRuntimeOverride: 'acp-claude', permissionMode: 'full',
    providerOverride: 'acp-claude', modelOverride: 'original-model' };
});

it('does not turn conversation-only runtime qualification into Team execution', async () => {
  const request = vi.fn(async () => inventory(['conversation']));
  await expect(assertNativeTeamRuntime(api(request) as never, identity, 'collaboration'))
    .rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(request).toHaveBeenCalledOnce();
});

it('requires this exact active producer in addition to the requested use-case qualification', async () => {
  const request = vi.fn(async (method: string) => method === 'acpx.agentRuntimes.list'
    ? inventory(['conversation', 'collaboration']) : proof);
  await expect(assertNativeTeamRuntime(api(request) as never, identity, 'collaboration'))
    .resolves.toMatchObject({ runtimeId: 'acp-claude', verifiedUseCases: ['conversation', 'collaboration'] });
  expect(request).toHaveBeenLastCalledWith('acpx.agentRuntimes.describeRun', {
    ...identity, runtimeId: 'acp-claude',
  }, { scopes: ['operator.read'] });
  await expect(assertNativeTeamRuntime(api(request) as never, identity, 'organizer'))
    .rejects.toThrow('teamExecutionRuntimeNotVerified');
});

it('rejects a retired producer or an incarnation changed while reading its proof', async () => {
  const request = vi.fn(async (method: string) => method === 'acpx.agentRuntimes.list'
    ? inventory(['conversation', 'collaboration']) : { ...proof, active: false, proven: false });
  await expect(assertNativeTeamRuntime(api(request) as never, identity, 'collaboration'))
    .rejects.toThrow('teamExecutionRuntimeNotVerified');
  request.mockImplementation(async (method: string) => {
    if (method === 'acpx.agentRuntimes.list') return inventory(['conversation', 'collaboration']);
    native.entry = { ...native.entry, lifecycleRevision: 'replacement' };
    return proof;
  });
  await expect(assertNativeTeamRuntime(api(request) as never, identity, 'collaboration'))
    .rejects.toThrow('teamExecutionRuntimeNotVerified');
});

it('does not interpret a historical harness field as this run producer', async () => {
  native.entry = { ...native.entry, agentRuntimeOverride: undefined, agentHarnessId: 'acp-claude' };
  const request = vi.fn();
  await expect(assertNativeTeamRuntime(api(request) as never, identity, 'collaboration'))
    .rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(request).not.toHaveBeenCalled();
});

it('keeps an explicit OpenClaw source independent from other configured runtime aliases', async () => {
  native.entry = { ...native.entry, agentRuntimeOverride: 'openclaw' };
  const request = vi.fn();
  const sourceApi = api(request);
  sourceApi.runtime.config.current = () => ({ agents: { entries: { developer: {
    models: { 'acp-claude/sonnet': { agentRuntime: { id: 'acp-claude' } } },
  } } } }) as typeof config;
  await expect(assertNativeTeamRuntime(sourceApi as never, identity, 'organizer')).resolves.toMatchObject({ runtimeId: 'openclaw' });
  expect(request).not.toHaveBeenCalled();
  delete native.entry.agentRuntimeOverride;
  await expect(assertNativeTeamRuntime(sourceApi as never, identity, 'organizer')).rejects.toThrow('teamExecutionRuntimeNotVerified');
});

it.each(['model', 'model-use-case', 'missing-use-cases'])(
  'does not borrow the runtime inventory discussion qualification with a %s producer mismatch', async mismatch => {
    const request = vi.fn(async (method: string) => method === 'acpx.agentRuntimes.list'
      ? inventory(['conversation', 'collaboration', 'discussion'])
      : { ...proof, ...(mismatch === 'model' ? { modelRef: 'acp-claude/another-model',
        verifiedUseCases: ['conversation', 'discussion'] } : mismatch === 'missing-use-cases'
          ? { verifiedUseCases: undefined } : {}) });
    await expect(assertNativeTeamRuntime(api(request) as never, identity, 'discussion'))
      .rejects.toThrow('teamExecutionRuntimeNotVerified');
    expect(request.mock.calls.map(([method]) => method)).toEqual(['acpx.agentRuntimes.list', 'acpx.agentRuntimes.describeRun']);
  },
);

it('uses exact active-run discussion qualification without launching a model catalog process per tool', async () => {
  const request = vi.fn(async (method: string) => method === 'acpx.agentRuntimes.list'
    ? inventory(['conversation', 'collaboration', 'discussion']) : { ...proof, verifiedUseCases: ['conversation', 'discussion'] });
  await expect(assertNativeTeamRuntime(api(request) as never, identity, 'discussion'))
    .resolves.toMatchObject({ verifiedUseCases: ['conversation', 'discussion'] });
  expect(request.mock.calls.map(([method]) => method)).toEqual(['acpx.agentRuntimes.list', 'acpx.agentRuntimes.describeRun']);
});
