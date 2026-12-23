import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  EXTERNAL_MCP_CLOSE_METHOD,
  EXTERNAL_MCP_OPEN_METHOD,
  EXTERNAL_MCP_TOOL_NAME,
} from '../../../../plugins/extensions/runtime-services/contracts/external-mcp';
import {
  MCP_APP_HISTORY_TOOL_METHOD,
  MCP_APP_HISTORY_VIEW_METHOD,
} from '../../../../plugins/extensions/runtime-services/contracts/mcp-apps';
import {
  BUILTIN_MODEL_PROVIDER_ID,
  BUILTIN_SECRET_ID,
  BUILTIN_SECRET_SOURCE,
  MODEL_AUTH_SESSION_ENV,
  MODEL_AUTH_TYPE_ENV,
} from '../../../../plugins/extensions/runtime-services/contracts/model-auth';
import { SPEECH_SYNTHESIS_METHOD } from '../../../../plugins/extensions/runtime-services/contracts/speech';
import runtimeServicesPlugin from '../../../../plugins/extensions/runtime-services/index';
import {
  SESSION_POLICY_OWNER_METHOD,
  SESSION_POLICY_OWNER_POLICY,
} from '../../../../plugins/extensions/runtime-services/sdk/session-policy-owner';

const sdk = vi.hoisted(() => ({
  getSessionEntryAsync: vi.fn(),
  loadTranscriptEvents: vi.fn(),
  resolveTranscriptSessionKeyBySessionIdAsync: vi.fn(),
  readVisibleSessionTranscriptMessageEntries: vi.fn(),
  redactSensitiveText: vi.fn((text: string) =>
    text.replace(/Bearer secret-token/g, 'Bearer [REDACTED]'),
  ),
  fetchWithSsrFGuard: vi.fn(),
  resolveSecretRefValues: vi.fn(),
  ssrfPolicyFromHttpBaseUrlAllowedHostname: vi.fn(() => ({ allowedHostnames: ['example.test'] })),
}));
vi.mock('openclaw/plugin-sdk/plugin-runtime', () => ({}));
vi.mock('../../../../plugins/extensions/runtime-services/execution/tool-search-result-policy', () => ({
  registerToolSearchResultPolicy: vi.fn(),
}));

vi.mock('openclaw/plugin-sdk/codex-session-transcript-runtime', () => ({
  withCodexSessionTranscriptMirrorWriteLock: vi.fn(),
}));

vi.mock('openclaw/plugin-sdk/agent-scope-runtime', () => ({
  resolveAgentDir: vi.fn(),
}));
vi.mock('openclaw/plugin-sdk/agent-harness-runtime', () => ({
  getPluginToolMeta: vi.fn(),
  prepareHarnessNativeMcpAppPreview: vi.fn(),
}));
vi.mock('openclaw/plugin-sdk/codex-mcp-projection', () => ({
  materializeStaticMcpToolsForHarnessRun: vi.fn(),
}));
vi.mock('openclaw/plugin-sdk/gateway-method-runtime', () => ({
  dispatchGatewayMethod: vi.fn(),
}));
vi.mock('openclaw/plugin-sdk/process-runtime', () => ({
  isPidDefinitelyDead: vi.fn(),
  signalProcessTree: vi.fn(),
}));

vi.mock('openclaw/plugin-sdk/routing', () => ({
  isSubagentSessionKey: (key: string) => /^(?:agent:[^:]+:)?subagent:/i.test(key.trim()),
}));

vi.mock('openclaw/plugin-sdk/logging-core', () => ({
  redactSensitiveText: sdk.redactSensitiveText,
}));

vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({
  getSessionEntryAsync: sdk.getSessionEntryAsync,
  loadTranscriptEvents: sdk.loadTranscriptEvents,
  resolveTranscriptSessionKeyBySessionIdAsync: sdk.resolveTranscriptSessionKeyBySessionIdAsync,
}));
vi.mock('openclaw/plugin-sdk/session-store-paths', () => ({
  resolveStorePath: vi.fn(),
}));
vi.mock('openclaw/plugin-sdk/session-transcript-runtime', () => ({
  appendSessionTranscriptMessageByIdentity: vi.fn(),
  readSessionTranscriptRawDelta: vi.fn(),
  readVisibleSessionTranscriptMessageEntries: sdk.readVisibleSessionTranscriptMessageEntries,
}));
vi.mock('openclaw/plugin-sdk/ssrf-runtime', () => ({
  fetchWithSsrFGuard: sdk.fetchWithSsrFGuard,
  ssrfPolicyFromHttpBaseUrlAllowedHostname: sdk.ssrfPolicyFromHttpBaseUrlAllowedHostname,
}));
vi.mock('openclaw/plugin-sdk/secret-input', () => ({
  normalizeResolvedSecretInputString: vi.fn(),
}));
vi.mock('openclaw/plugin-sdk/secret-ref-runtime', () => ({
  resolveSecretRefValues: sdk.resolveSecretRefValues,
}));
vi.mock('openclaw/plugin-sdk/tts-runtime', () => ({
  resolveExplicitTtsOverridesAsync: vi.fn(),
  synthesizeSpeech: vi.fn(),
}));

type HookContext = {
  runId?: string;
  sessionKey?: string;
  modelProviderId?: string;
  modelId?: string;
};
type Hook = (event: Record<string, unknown>, context: HookContext) => void;
type EmbeddingAdapter = {
  create: (options: { config: object; model: string; remote: { baseUrl: string; apiKey?: string } }) => Promise<{
    provider: {
      embedBatch: (inputs: string[], options?: { signal?: AbortSignal }) => Promise<number[][]>;
    };
    runtime: { cacheKeyData: Record<string, unknown> };
  }>;
};
type HistoryHandler = (request: {
  params: Record<string, unknown>;
  respond: ReturnType<typeof vi.fn>;
}) => Promise<void>;

const temporaryStateDirs = new Set<string>();
const retireRegistrations: Array<() => void> = [];
afterEach(() => {
  retireRegistrations
    .splice(0)
    .reverse()
    .forEach(retire => retire());
  const base = path.resolve(os.tmpdir()) + path.sep;
  for (const directory of temporaryStateDirs) {
    if (
      !directory.startsWith(base) ||
      !path.basename(directory).startsWith('justdo-runtime-services-')
    )
      throw new Error('Unexpected Runtime Services test cleanup directory');
    fs.rmSync(directory, { recursive: true, force: true });
  }
  temporaryStateDirs.clear();
});

function registerPlugin() {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-runtime-services-'));
  temporaryStateDirs.add(stateDir);
  const hooks = new Map<string, Hook>();
  const emitAgentEvent = vi.fn((_event: { data: { stage: string } }) => ({ emitted: true }));
  const registerGatewayMethod = vi.fn();
  const registerEmbeddingProvider = vi.fn();
  const registerTool = vi.fn();
  const registerTrustedToolPolicy = vi.fn();
  const registerService = vi.fn();
  const registerRuntimeLifecycle = vi.fn();
  const controller = new AbortController();
  const disposers = new Set<() => void>();
  const retire = () => {
    controller.abort();
    [...disposers].forEach(dispose => dispose());
    disposers.clear();
  };
  retireRegistrations.push(retire);
  runtimeServicesPlugin.register({
    id: runtimeServicesPlugin.id,
    config: {
      memory: { search: { enabled: false } },
      plugins: { entries: { [runtimeServicesPlugin.id]: { hooks: { allowModelRequest: true } } } },
    },
    on: (name: string, hook: Hook) => hooks.set(name, hook),
    agent: { events: { emitAgentEvent } },
    session: { state: { registerSessionExtension: vi.fn() } },
    runtime: {
      events: { onAgentEvent: vi.fn(() => vi.fn()) },
      state: { resolveStateDir: () => stateDir },
      config: { current: () => ({}) },
    },
    lifecycle: {
      registerRuntimeLifecycle,
      signal: controller.signal,
      onDispose: (dispose: () => void) => {
        disposers.add(dispose);
        return () => disposers.delete(dispose);
      },
      runInBackgroundContext: <T>(run: () => T): T => {
        controller.signal.throwIfAborted();
        return run();
      },
    },
    registerTrustedToolPolicy,
    registerAgentToolResultMiddleware: vi.fn(),
    registerTool,
    registerProvider: vi.fn(),
    registerAgentHarness: vi.fn(),
    registerService,
    registerGatewayMethod,
    registerEmbeddingProvider,
    logger: { info: vi.fn() },
  } as never);
  return {
    retire,
    hooks,
    emitAgentEvent,
    registerGatewayMethod,
    registerEmbeddingProvider,
    registerTool,
    registerTrustedToolPolicy,
    registerService,
    registerRuntimeLifecycle,
  };
}

async function createEmbeddingProvider(data: unknown, ok = true, options?: Parameters<EmbeddingAdapter['create']>[0]) {
  const release = vi.fn();
  sdk.fetchWithSsrFGuard.mockResolvedValue({
    response: { ok, status: ok ? 200 : 503, json: async () => data },
    release,
  });
  const { registerEmbeddingProvider } = registerPlugin();
  const adapter = registerEmbeddingProvider.mock.calls[0][0] as EmbeddingAdapter;
  const { provider, runtime } = await adapter.create(options ?? {
    config: {},
    model: 'test-embedding',
    remote: { baseUrl: 'https://example.test/v1/' },
  });
  return { provider, runtime, release };
}

beforeEach(() => vi.clearAllMocks());

describe('runtime services startup and progress', () => {
  test('declares unconditional startup and registers history with memory search disabled', () => {
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(process.cwd(), 'plugins/extensions/runtime-services/openclaw.plugin.json'),
        'utf8',
      ),
    );
    expect(manifest.activation.onStartup).toBe(true);
    const {
      hooks,
      registerGatewayMethod,
      registerTool,
      registerTrustedToolPolicy,
      registerService,
      registerRuntimeLifecycle,
    } = registerPlugin();
    expect(hooks.get('before_model_request')).toBeTypeOf('function');
    expect(registerGatewayMethod).toHaveBeenCalledWith(SESSION_POLICY_OWNER_METHOD, expect.any(Function), {
      scope: 'operator.admin', profileAccess: 'independent',
    });
    expect(registerTrustedToolPolicy).toHaveBeenCalledWith(expect.objectContaining({
      id: SESSION_POLICY_OWNER_POLICY, evaluate: expect.any(Function),
    }));
    expect(registerGatewayMethod).toHaveBeenCalledWith(
      'runtimeServices.historyDetails',
      expect.any(Function),
      { scope: 'operator.read' },
    );
    expect(registerGatewayMethod).toHaveBeenCalledWith(
      'runtimeServices.historyMessage',
      expect.any(Function),
      { scope: 'operator.read' },
    );
    expect(registerGatewayMethod).toHaveBeenCalledWith(
      SPEECH_SYNTHESIS_METHOD,
      expect.any(Function),
      { scope: 'operator.write' },
    );
    for (const method of [MCP_APP_HISTORY_VIEW_METHOD, MCP_APP_HISTORY_TOOL_METHOD])
      expect(registerGatewayMethod).toHaveBeenCalledWith(method, expect.any(Function), {
        scope: 'operator.admin',
      });
    expect(registerGatewayMethod).toHaveBeenCalledWith(
      EXTERNAL_MCP_OPEN_METHOD,
      expect.any(Function),
      {
        scope: 'operator.write',
        profileAccess: 'required',
        sessionAccess: { mode: 'write' },
      },
    );
    expect(registerGatewayMethod).toHaveBeenCalledWith(
      EXTERNAL_MCP_CLOSE_METHOD,
      expect.any(Function),
      { scope: 'operator.admin' },
    );
    expect(manifest.contracts.tools).toContain(EXTERNAL_MCP_TOOL_NAME);
    expect(registerTool).toHaveBeenCalledWith(
      expect.objectContaining({ contextVersion: 2, create: expect.any(Function) }),
      { name: EXTERNAL_MCP_TOOL_NAME },
    );
    expect(registerTrustedToolPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'external-mcp', evaluate: expect.any(Function) }),
    );
    expect(registerService).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'external-mcp', stop: expect.any(Function) }),
    );
    expect(registerRuntimeLifecycle).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'external-mcp', cleanup: expect.any(Function) }),
    );
  });

  test('keeps successful tool-loop model calls in waiting state without inventing retries', () => {
    const { hooks, emitAgentEvent } = registerPlugin();
    const context = {
      runId: 'run-1',
      sessionKey: 'agent:main:justdo:session-1',
      modelProviderId: 'provider',
      modelId: 'model',
    };
    hooks.get('before_agent_reply')?.({}, context);
    hooks.get('model_call_started')?.({ callId: 'call-1' }, context);
    hooks.get('model_call_started')?.({ callId: 'call-2' }, context);

    expect(emitAgentEvent.mock.calls.map(([event]) => event.data.stage)).toEqual([
      'preparing',
      'waiting_model',
      'waiting_model',
    ]);
    expect(emitAgentEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        runId: context.runId,
        sessionKey: context.sessionKey,
        stream: 'lifecycle',
        data: expect.objectContaining({ provider: 'provider', model: 'model' }),
      }),
    );
  });

  test('does not emit progress for unrelated sessions or incomplete run identity', () => {
    const { hooks, emitAgentEvent } = registerPlugin();
    for (const context of [
      { runId: 'run-1', sessionKey: 'agent:main:other:session-1' },
      { sessionKey: 'agent:main:justdo:session-1' },
      { runId: 'run-1' },
    ]) {
      hooks.get('before_agent_reply')?.({}, context);
      hooks.get('model_call_started')?.({}, context);
    }
    expect(emitAgentEvent).not.toHaveBeenCalled();
  });
});

describe('runtime services embeddings', () => {
  test('keeps independently authenticated routes separate in the embedding cache', async () => {
    const baseUrl = 'https://models.example.test/v1';
    const model = 'embedding-alias';
    const options = { config: {}, model, remote: { baseUrl } };
    const { runtime: anonymous } = await createEmbeddingProvider({}, true, options);
    const createWithKey = async (apiKey: string, builtin = false) => {
      const { runtime } = await createEmbeddingProvider({}, true, {
        ...options,
        remote: { baseUrl, apiKey },
        config: builtin ? { models: { providers: { [BUILTIN_MODEL_PROVIDER_ID]: { baseUrl, apiKey } } } } : {},
      });
      return runtime.cacheKeyData;
    };

    const expectedIdentity = { endpointUrl: `${baseUrl}/embeddings`, model };
    expect(anonymous.cacheKeyData).toEqual(expectedIdentity);
    const first = await createWithKey('custom-key-first');
    expect(first).toMatchObject(expectedIdentity);
    expect(JSON.stringify(first)).not.toContain('custom-key-first');
    expect(await createWithKey('custom-key-first')).toEqual(first);
    expect(await createWithKey('custom-key-second')).not.toEqual(first);
    expect(await createWithKey('builtin-token-first', true)).toEqual(expectedIdentity);
    expect(await createWithKey('builtin-token-renewed', true)).toEqual(expectedIdentity);
    expect(sdk.fetchWithSsrFGuard).not.toHaveBeenCalled();
  });

  test('stops using a resolved built-in key after logout even on the same adapter', async () => {
    const baseUrl = 'https://models.example.test/v1';
    const apiKey = 'previously-resolved';
    const { provider } = await createEmbeddingProvider({ data: [{ embedding: [1] }] }, true, {
      model: 'test-embedding',
      remote: { baseUrl, apiKey },
      config: {
        models: { providers: { [BUILTIN_MODEL_PROVIDER_ID]: { baseUrl, apiKey } } },
        secrets: { providers: { [BUILTIN_SECRET_SOURCE]: { source: 'exec', env: {
          [MODEL_AUTH_SESSION_ENV]: 'a'.repeat(32), [MODEL_AUTH_TYPE_ENV]: 'jwt',
        } } } },
      },
    });
    sdk.resolveSecretRefValues
      .mockResolvedValueOnce(new Map([[`exec:${BUILTIN_SECRET_SOURCE}:${BUILTIN_SECRET_ID}`, 'current-key']]))
      .mockRejectedValueOnce(new Error('revoked'));

    await expect(provider.embedBatch(['before logout'])).resolves.toEqual([[1]]);
    await expect(provider.embedBatch(['after logout'])).rejects.toThrow(
      new Error('Could not read the built-in model sign-in data.'),
    );
    expect(sdk.fetchWithSsrFGuard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      init: expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer current-key' }) }),
    }));
  });

  test('restores request order for indexed responses while retaining proxy and abort support', async () => {
    const { provider, release } = await createEmbeddingProvider({
      data: [
        { index: 1, embedding: [0, 1] },
        { index: 0, embedding: [1, 0] },
      ],
    });
    const signal = new AbortController().signal;

    await expect(provider.embedBatch(['first', 'second'], { signal })).resolves.toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(sdk.fetchWithSsrFGuard).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://example.test/v1/embeddings',
        policy: { allowedHostnames: ['example.test'] },
        useEnvProxyForEligibleUrls: true,
        signal,
        init: expect.objectContaining({
          body: JSON.stringify({ model: 'test-embedding', input: ['first', 'second'] }),
          signal,
        }),
      }),
    );
    expect(release).toHaveBeenCalledOnce();
  });

  test('accepts positional responses when every entry omits index', async () => {
    const { provider } = await createEmbeddingProvider({
      data: [{ embedding: [1, 0] }, { embedding: [0, 1] }],
    });
    await expect(provider.embedBatch(['first', 'second'])).resolves.toEqual([
      [1, 0],
      [0, 1],
    ]);
  });

  test.each([
    ['duplicate', [0, 0]],
    ['out of range', [0, 2]],
    ['negative', [-1, 1]],
    ['fractional', [0, 0.5]],
    ['mixed indexed and positional', [0, undefined]],
    ['mixed positional and indexed', [undefined, 1]],
    ['non-numeric', [0, '1']],
  ])('rejects %s indexes and releases the response', async (_name, indexes) => {
    const { provider, release } = await createEmbeddingProvider({
      data: (indexes as unknown[]).map(index => ({ index, embedding: [1, 0] })),
    });
    await expect(provider.embedBatch(['first', 'second'])).rejects.toThrow('malformed');
    expect(release).toHaveBeenCalledOnce();
  });

  test.each([
    { data: [{ embedding: [1] }] },
    { data: [{ embedding: [] }, { embedding: [1] }] },
    { data: [{ embedding: [NaN] }, { embedding: [1] }] },
  ])('rejects malformed batches before memory indexing', async payload => {
    const { provider, release } = await createEmbeddingProvider(payload);
    await expect(provider.embedBatch(['first', 'second'])).rejects.toThrow('malformed');
    expect(release).toHaveBeenCalledOnce();
  });

  test('releases guarded responses on HTTP failure', async () => {
    const { provider, release } = await createEmbeddingProvider({}, false);
    await expect(provider.embedBatch(['first'])).rejects.toThrow('HTTP 503');
    expect(release).toHaveBeenCalledOnce();
  });
});

test('reads only requested history details from the specified native session', async () => {
  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'native-session-1' });
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValue([
    {
      entryId: 'message-1',
      message: {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'README.md' } },
          { type: 'toolCall', id: 'other-call', name: 'read', arguments: { path: 'other.md' } },
        ],
      },
    },
  ]);
  sdk.loadTranscriptEvents.mockReturnValue([
    {
      type: 'message',
      message: {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'README.md' } },
          { type: 'toolCall', id: 'other-call', name: 'read', arguments: { path: 'other.md' } },
        ],
      },
    },
    { type: 'compaction', id: 'compact-1', summary: 'Earlier work', tokensBefore: 1000 },
  ]);
  const { registerGatewayMethod } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.historyDetails',
  )![1] as HistoryHandler;
  const respond = vi.fn();
  const sessionKey = 'agent:main:justdo:session-1';

  await handler({
    params: { sessionKey, toolCallIds: ['call-1'], compactionEntryIds: ['compact-1'] },
    respond,
  });

  expect(sdk.loadTranscriptEvents).toHaveBeenCalledWith({
    sessionKey,
    sessionId: 'native-session-1',
  });
  expect(respond).toHaveBeenCalledWith(true, {
    toolInputs: { 'call-1': { name: 'read', input: { path: 'README.md' } } },
    compactionDetails: { 'compact-1': { summary: 'Earlier work', tokensBefore: 1000 } },
    failureDetails: {},
  });
});

test('batches exact visible failure details with tool inputs and redacts only error text', async () => {
  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'native-session-1' });
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValue([
    {
      entryId: 'failure-1',
      message: {
        role: 'assistant',
        stopReason: 'error',
        errorMessage: ' Connection error. ',
        diagnostics: 'private',
        errorBody: 'private',
      },
    },
    {
      entryId: 'failure-2',
      message: { role: 'assistant', stopReason: 'error', errorMessage: 'Bearer secret-token' },
    },
    {
      entryId: 'other',
      message: { role: 'assistant', stopReason: 'error', errorMessage: 'Not requested' },
    },
    {
      entryId: 'user',
      message: { role: 'user', stopReason: 'error', errorMessage: 'Not assistant' },
    },
    {
      entryId: 'success',
      message: { role: 'assistant', stopReason: 'stop', errorMessage: 'Not failure' },
    },
    {
      entryId: 'tool',
      message: {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'README.md' } },
        ],
      },
    },
  ]);
  const { registerGatewayMethod } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.historyDetails',
  )![1] as HistoryHandler;
  const respond = vi.fn();
  await handler({
    params: {
      sessionKey: 'session-1',
      failureMessageIds: ['failure-1', 'failure-2', 'user', 'success', 'missing'],
      toolCallIds: ['call-1'],
    },
    respond,
  });
  expect(sdk.readVisibleSessionTranscriptMessageEntries).toHaveBeenCalledExactlyOnceWith({
    sessionKey: 'session-1',
    sessionId: 'native-session-1',
  });
  expect(sdk.loadTranscriptEvents).not.toHaveBeenCalled();
  expect(sdk.redactSensitiveText).toHaveBeenCalledWith('Bearer secret-token', { mode: 'tools' });
  expect(respond).toHaveBeenCalledWith(true, {
    toolInputs: { 'call-1': { name: 'read', input: { path: 'README.md' } } },
    compactionDetails: {},
    failureDetails: {
      'failure-1': { errorMessage: 'Connection error.', emptyContent: true },
      'failure-2': { errorMessage: 'Bearer [REDACTED]', emptyContent: true },
    },
  });
});

test('pins history details to the requested native instance across async reads', async () => {
  const { registerGatewayMethod } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.historyDetails',
  )![1] as HistoryHandler;
  const params = {
    sessionKey: 'agent:main:session-1',
    sessionId: 'native-session-1',
    toolCallIds: ['call-1'],
  };
  const respond = vi.fn();
  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'different-instance' });
  await handler({ params, respond });
  expect(respond).toHaveBeenLastCalledWith(true, { status: 'changed' });
  expect(sdk.readVisibleSessionTranscriptMessageEntries).not.toHaveBeenCalled();

  sdk.getSessionEntryAsync.mockReturnValueOnce({ sessionId: params.sessionId });
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValueOnce([
    {
      entryId: 'source-1',
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'call-1', arguments: { private: 'do not publish' } }],
      },
    },
  ]);
  await handler({ params, respond });
  expect(respond).toHaveBeenLastCalledWith(true, { status: 'changed' });

  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: params.sessionId });
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValueOnce([
    {
      entryId: 'source-1',
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'call-1', arguments: { text: 'x'.repeat(256 * 1024) } }],
      },
    },
  ]);
  await handler({ params, respond });
  expect(respond).toHaveBeenLastCalledWith(
    true,
    expect.objectContaining({
      sessionId: params.sessionId,
      toolInputs: {},
      truncated: true,
    }),
  );
});

test.each([
  [[], true],
  [[{ type: 'text', text: '  ' }], true],
  [[{ type: 'text', text: 'Partial reply' }], false],
  [[{ type: 'thinking', thinking: 'Partial reasoning' }], false],
  [[{ type: 'toolCall', id: 'call-1', name: 'read' }], false],
  [[{ type: 'text', text: '[assistant turn failed before producing content]' }], true],
  ['Partial reply', false],
])(
  'reports the source failure content shape without returning it: %j',
  async (content, emptyContent) => {
    sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'native-session-1' });
    sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValue([
      {
        entryId: 'failure',
        message: {
          role: 'assistant',
          stopReason: 'error',
          content,
          errorMessage: 'Connection error.',
        },
      },
    ]);
    const { registerGatewayMethod } = registerPlugin();
    const handler = registerGatewayMethod.mock.calls.find(
      ([method]) => method === 'runtimeServices.historyDetails',
    )![1] as HistoryHandler;
    const respond = vi.fn();
    await handler({ params: { sessionKey: 'session-1', failureMessageIds: ['failure'] }, respond });
    expect(respond.mock.calls[0][1].failureDetails).toEqual({
      failure: { errorMessage: 'Connection error.', emptyContent },
    });
  },
);

test('bounds failure lookup batches and returned error text', async () => {
  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'native-session-1' });
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValue([
    {
      entryId: 'failure',
      message: { role: 'assistant', stopReason: 'error', errorMessage: 'x'.repeat(3000) },
    },
  ]);
  const { registerGatewayMethod } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.historyDetails',
  )![1] as HistoryHandler;
  const respond = vi.fn();
  await handler({
    params: { sessionKey: 'session-1', failureMessageIds: Array(251).fill('failure') },
    respond,
  });
  expect(sdk.readVisibleSessionTranscriptMessageEntries).not.toHaveBeenCalled();
  await handler({ params: { sessionKey: 'session-1', failureMessageIds: ['failure'] }, respond });
  expect(respond.mock.calls[1][1].failureDetails.failure.errorMessage).toHaveLength(2000);
});

test('reports a native repeated-tool stop as a diagnostic without recovering it as a reply', async () => {
  const errorMessage =
    'OpenClaw stopped this turn: the model called read with the same arguments 20 times in a row. Send a new message to continue.';
  const message = {
    role: 'assistant',
    stopReason: 'error',
    errorCode: 'tool_repeat_limit',
    errorMessage,
    content: [{ type: 'text', text: errorMessage }],
    __openclaw: { runId: 'run-1' },
  };
  const original = structuredClone(message);
  const withMedia = {
    ...message,
    openclawDelivery: { mediaUrls: ['output/report.pdf'] },
  };
  const originalWithMedia = structuredClone(withMedia);
  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'native-session-1' });
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValue([
    { entryId: 'failure', message },
    { entryId: 'failure-with-media', message: withMedia },
  ]);
  const { registerGatewayMethod } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.historyDetails',
  )![1] as HistoryHandler;
  const respond = vi.fn();

  await handler({
    params: {
      sessionKey: 'session-1',
      failureMessageIds: ['failure', 'failure-with-media'],
      includeFailurePartialContent: true,
    },
    respond,
  });

  expect(respond.mock.calls[0][1].failureDetails).toEqual({
    failure: { errorMessage, emptyContent: true },
    'failure-with-media': {
      errorMessage,
      emptyContent: false,
      partialContent: { runId: 'run-1', content: message.content, truncated: false },
    },
  });
  expect(sdk.loadTranscriptEvents).not.toHaveBeenCalled();
  expect(message).toEqual(original);
  expect(withMedia).toEqual(originalWithMedia);
});

test('optionally projects exact failed reasoning and commentary with redaction and no private metadata', async () => {
  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'native-session-1' });
  const message = {
    role: 'assistant',
    stopReason: 'error',
    errorMessage: 'Malformed tool call',
    __openclaw: { runId: 'run-1' },
    errorBody: 'private diagnostic',
    content: [
      { type: 'thinking', thinking: 'Bearer secret-token', thinkingSignature: 'private signature' },
      {
        type: 'text',
        text: 'Checking the environment.',
        textSignature: '{"v":1,"phase":"commentary"}',
      },
    ],
  };
  const original = structuredClone(message);
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValue([
    { entryId: 'failure', message },
  ]);
  const { registerGatewayMethod } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.historyDetails',
  )![1] as HistoryHandler;
  const respond = vi.fn();

  await handler({
    params: {
      sessionKey: 'session-1',
      failureMessageIds: ['failure'],
      includeFailurePartialContent: true,
    },
    respond,
  });

  expect(respond.mock.calls[0][1].failureDetails.failure).toEqual({
    errorMessage: 'Malformed tool call',
    emptyContent: false,
    partialContent: {
      runId: 'run-1',
      truncated: false,
      content: [
        { type: 'thinking', thinking: 'Bearer [REDACTED]' },
        { type: 'text', text: 'Checking the environment.' },
      ],
    },
  });
  expect(JSON.stringify(respond.mock.calls[0][1])).not.toMatch(
    /secret-token|private signature|private diagnostic|textSignature/,
  );
  expect(message).toEqual(original);
  expect(sdk.loadTranscriptEvents).not.toHaveBeenCalled();
});

test('does not return partial content for hidden, unbound, mixed-tool or rebound sources', async () => {
  const base = {
    role: 'assistant',
    stopReason: 'error',
    errorMessage: 'Failure',
    content: [{ type: 'thinking', thinking: 'Thought' }],
    __openclaw: { runId: 'run-1' },
  };
  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'native-session-1' });
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValue([
    { entryId: 'hidden', message: { ...base, display: false } },
    { entryId: 'unbound', message: { ...base, __openclaw: undefined } },
    {
      entryId: 'display',
      message: {
        ...base,
        openclawDisplayContent: [
          { type: 'text', text: 'Visible reply' },
          {
            type: 'attachment',
            attachment: { url: 'https://example.test/report.pdf', label: 'report.pdf' },
          },
        ],
      },
    },
    {
      entryId: 'mixed',
      message: {
        ...base,
        content: [...base.content, { type: 'toolCall', id: 'tool-1', name: 'exec' }],
      },
    },
    { entryId: 'rebound', message: base },
  ]);
  const { registerGatewayMethod } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.historyDetails',
  )![1] as HistoryHandler;
  const respond = vi.fn();
  await handler({
    params: {
      sessionKey: 'session-1',
      failureMessageIds: ['hidden', 'unbound', 'mixed', 'display'],
      includeFailurePartialContent: true,
    },
    respond,
  });
  for (const detail of Object.values(respond.mock.calls[0][1].failureDetails)) {
    expect(detail).not.toHaveProperty('partialContent');
  }
  sdk.getSessionEntryAsync
    .mockReturnValueOnce({ sessionId: 'native-session-1' })
    .mockReturnValue({ sessionId: 'replacement-session' });
  await handler({
    params: {
      sessionKey: 'session-1',
      failureMessageIds: ['rebound'],
      includeFailurePartialContent: true,
    },
    respond,
  });
  expect(respond.mock.calls[1][1].failureDetails.rebound).not.toHaveProperty('partialContent');
});

test('bounds partial content per message and per request and marks truncation', async () => {
  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'native-session-1' });
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValue(
    Array.from({ length: 6 }, (_, index) => ({
      entryId: `failure-${index}`,
      message: {
        role: 'assistant',
        stopReason: 'error',
        errorMessage: 'Failure',
        __openclaw: { runId: `run-${index}` },
        content: [{ type: 'thinking', thinking: 'x'.repeat(250_000) }],
      },
    })),
  );
  const { registerGatewayMethod } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.historyDetails',
  )![1] as HistoryHandler;
  const respond = vi.fn();
  await handler({
    params: {
      sessionKey: 'session-1',
      failureMessageIds: Array.from({ length: 6 }, (_, index) => `failure-${index}`),
      includeFailurePartialContent: true,
    },
    respond,
  });
  const details = respond.mock.calls[0][1].failureDetails;
  expect(details['failure-0'].partialContent).toMatchObject({
    truncated: true,
  });
  expect(details['failure-0'].partialContent.content[0].thinking).toHaveLength(200_000);
  expect(details['failure-0'].partialContent.content[0].thinking).toMatch(
    /\n\.\.\.\(truncated\)\.\.\.$/u,
  );
  expect(details['failure-4'].partialContent.content[0].thinking).toHaveLength(200_000);
  expect(details['failure-5']).not.toHaveProperty('partialContent');
});

test('reads one native transcript message through advancing bounded chunks', async () => {
  const sessionKey = 'agent:main:justdo:session-1';
  const message = { role: 'toolResult', content: `head:${'x'.repeat(200)}:tail` };
  sdk.getSessionEntryAsync.mockReturnValue({ sessionId: 'native-session-1' });
  sdk.readVisibleSessionTranscriptMessageEntries.mockResolvedValue([
    { entryId: 'message-1', message },
  ]);
  const { registerGatewayMethod } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.historyMessage',
  )?.[1] as HistoryHandler;
  const firstRespond = vi.fn();

  await handler({
    params: { sessionKey, messageId: 'message-1', cursor: 0, maxChars: 80 },
    respond: firstRespond,
  });

  const first = firstRespond.mock.calls[0]?.[1] as {
    chunk: string;
    complete: boolean;
    nextCursor: number;
    transferId: string;
  };
  expect(first.chunk).toHaveLength(80);
  expect(first.complete).toBe(false);
  const secondRespond = vi.fn();
  await handler({
    params: {
      sessionKey,
      messageId: 'message-1',
      cursor: first.nextCursor,
      maxChars: 1_024,
      transferId: first.transferId,
    },
    respond: secondRespond,
  });
  const second = secondRespond.mock.calls[0]?.[1] as { chunk: string; complete: boolean };

  expect(JSON.parse(first.chunk + second.chunk)).toEqual(message);
  expect(second.complete).toBe(true);
  expect(sdk.readVisibleSessionTranscriptMessageEntries).toHaveBeenCalledWith({
    sessionKey,
    sessionId: 'native-session-1',
  });
  expect(sdk.readVisibleSessionTranscriptMessageEntries).toHaveBeenCalledTimes(1);
});

test('retires the real capability registration rather than keeping a fixture provider alive', () => {
  const { registerGatewayMethod, retire } = registerPlugin();
  const handler = registerGatewayMethod.mock.calls.find(
    ([method]) => method === 'runtimeServices.capabilities',
  )![1];
  const respond = vi.fn();
  handler({ respond });
  expect(respond).toHaveBeenLastCalledWith(
    true,
    expect.objectContaining({
      version: 2,
      providerToken: expect.any(String),
      capabilities: { executionAdmission: 2 },
    }),
  );
  retire();
  handler({ respond });
  expect(respond).toHaveBeenLastCalledWith(
    false,
    undefined,
    expect.objectContaining({ code: 'UNAVAILABLE' }),
  );
});
