import { beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  session: vi.fn(), transcript: vi.fn(), events: vi.fn(), dispatch: vi.fn(),
}));
vi.mock('openclaw/plugin-sdk/gateway-method-runtime', () => ({
  dispatchGatewayMethod: native.dispatch,
}));
vi.mock('openclaw/plugin-sdk/logging-core', () => ({
  redactSensitiveText: (value: string) => value,
  redactToolPayloadText: (value: string) => value,
}));
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({
  getSessionEntryAsync: native.session,
  loadTranscriptEvents: native.events,
}));
vi.mock('openclaw/plugin-sdk/session-transcript-runtime', () => ({
  readVisibleSessionTranscriptMessageEntries: native.transcript,
}));
vi.mock('openclaw/plugin-sdk/ssrf-runtime', () => ({
  fetchWithSsrFGuard: vi.fn(),
  ssrfPolicyFromHttpBaseUrlAllowedHostname: vi.fn(),
}));
vi.mock('../admission', () => ({ registerExecutionAdmission: () => ({ read: vi.fn() }) }));
vi.mock('../session-policy-owner', () => ({ registerSessionPolicyOwner: vi.fn() }));
vi.mock('../custody/service', () => ({ registerCustody: vi.fn() }));
vi.mock('../sdk/owner-provider', () => ({ registerOwnerProvider: vi.fn() }));
vi.mock('../sdk/provider', () => ({ registerRuntimeServicesProvider: vi.fn() }));
vi.mock('../execution/prepared-profile', () => ({ readPreparedManagedExecutionDescriptor: vi.fn() }));
vi.mock('../execution/tool-search-result-policy', () => ({ registerToolSearchResultPolicy: vi.fn() }));
vi.mock('../external-mcp', () => ({ registerExternalMcp: vi.fn() }));
vi.mock('../mcp-app-history', () => ({ registerMcpAppHistory: vi.fn() }));
vi.mock('../model-transport/register', () => ({ registerModelTransport: vi.fn() }));
vi.mock('../replay-admission-observations', () => ({
  registerReplayAdmissionObservations: vi.fn(),
}));
vi.mock('../scheduled-task-history', () => ({ registerScheduledTaskHistory: vi.fn() }));
vi.mock('../speech', () => ({ registerSpeechSynthesis: vi.fn() }));

import plugin from '../index';

function fixture() {
  const middleware = vi.fn();
  const tools = vi.fn();
  const handlers = new Map<
    string,
    (input: { params: unknown; respond: ReturnType<typeof vi.fn> }) => Promise<void>
  >();
  plugin.register({
    id: plugin.id,
    config: {},
    registerProvider: vi.fn(),
    registerEmbeddingProvider: vi.fn(),
    registerAgentToolResultMiddleware: middleware,
    registerTool: tools,
    runtime: { events: { onAgentEvent: () => () => {} } },
    lifecycle: { signal: new AbortController().signal, runInBackgroundContext: <T>(run: () => T) => run() },
    on: vi.fn(),
    registerGatewayMethod: (name: string, handler: never) => handlers.set(name, handler),
    logger: { info: vi.fn() },
  } as never);
  const call = async (params: Record<string, unknown>, method = 'runtimeServices.historyMessage') => {
    const respond = vi.fn();
    await handlers.get(method)!({ params, respond });
    return respond;
  };
  return Object.assign(call, { middleware, tools });
}

beforeEach(() => {
  vi.clearAllMocks();
  native.session.mockReturnValue({ sessionId: 'physical-original' });
  native.transcript.mockResolvedValue([
    { entryId: 'message', message: { role: 'toolResult', content: 'original' } },
  ]);
});

it('registers the native Goal result policy for direct and Tool Search completion updates', () => {
  const registered = fixture();
  expect(registered.middleware).toHaveBeenCalledWith(expect.any(Function), {
    runtimes: ['openclaw'], matcher: ['update_goal', 'finish_goal_turn'],
  });
  expect(registered.tools).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ contextVersion: 2 }), { name: 'finish_goal_turn' });
});

it.each(['denied', 'unavailable'])('withholds provider details when native session access is %s', async access => {
  native.events.mockResolvedValue([{
    type: 'custom_message', customType: 'run-failed-before-reply', display: true,
    id: 'receipt', parentId: 'failed-attempt', details: { runId: 'run', cause: { provider: 'fixture' } },
  }]);
  native.transcript.mockResolvedValue([{
    entryId: 'failed-attempt',
    message: {
      role: 'assistant', stopReason: 'error', provider: 'fixture', __openclaw: { runId: 'run' },
      errorMessage: '500 Model unavailable', errorBody: '{"message":"Model unavailable"}',
    },
  }]);
  if (access === 'denied') native.dispatch.mockResolvedValueOnce({ ok: true, payload: { session: null } });
  else native.dispatch.mockRejectedValueOnce(new Error('Native session lookup unavailable'));
  const respond = await fixture()({
    sessionKey: 'key', sessionId: 'physical-original', failureReceiptIds: ['receipt'],
  }, 'runtimeServices.historyDetails');

  expect(native.dispatch).toHaveBeenCalledExactlyOnceWith('sessions.describe', { key: 'key' });
  expect(respond).toHaveBeenCalledWith(true, expect.objectContaining({
    sessionId: 'physical-original', failureReceiptDetails: {},
  }));
});

it.each([null, 5, '', ' '])(
  'rejects an invalid explicit physical session identity: %s',
  async sessionId => {
    const respond = await fixture()({ sessionKey: 'key', sessionId, messageId: 'message' });
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ code: 'INVALID_REQUEST' }),
    );
    expect(native.transcript).not.toHaveBeenCalled();
  },
);

it('refuses a fallback after the native physical session rotates, even for the same message id', async () => {
  native.session.mockReturnValue({ sessionId: 'physical-successor' });
  const respond = await fixture()({
    sessionKey: 'key',
    sessionId: 'physical-original',
    messageId: 'message',
  });

  expect(respond).toHaveBeenCalledWith(true, { ok: false, unavailableReason: 'not_found' });
  expect(native.transcript).not.toHaveBeenCalled();
});

it('binds every chunk to the requested physical session and retires a transfer after reset', async () => {
  const request = fixture();
  const first = await request({
    sessionKey: 'key',
    sessionId: 'physical-original',
    messageId: 'message',
    maxChars: 5,
  });
  const result = first.mock.calls[0][1];
  expect(result).toMatchObject({ ok: true, complete: false, nextCursor: 5 });
  expect(native.transcript).toHaveBeenCalledExactlyOnceWith({
    sessionKey: 'key',
    sessionId: 'physical-original',
  });
  native.session.mockReturnValue({ sessionId: 'physical-successor' });

  const next = await request({
    sessionKey: 'key',
    sessionId: 'physical-original',
    messageId: 'message',
    cursor: 5,
    transferId: result.transferId,
  });

  expect(next).toHaveBeenCalledWith(true, { ok: false, unavailableReason: 'not_found' });
  expect(native.transcript).toHaveBeenCalledOnce();
});

it('keeps valid continuations at capacity when history transfers start concurrently', async () => {
  const request = fixture();
  const params = { sessionKey: 'key', sessionId: 'physical-original', messageId: 'message', maxChars: 5 };
  const firstChunks = await Promise.all(Array.from({ length: 9 }, async () => (await request(params)).mock.calls[0][1]));
  for (const [index, chunk] of firstChunks.entries()) {
    const response = await request({ ...params, cursor: chunk.nextCursor, transferId: chunk.transferId });
    expect(response).toHaveBeenCalledWith(true, index === 0
      ? { ok: false, unavailableReason: 'not_found' }
      : expect.objectContaining({ ok: true, nextCursor: 10 }));
  }
  expect(native.transcript).toHaveBeenCalledTimes(9);
});
