import { expect, test, vi } from 'vitest';

const {
  readPrivateTurnContext, recordAcceptedHumanInput,
  transferAcceptedHumanInput, wrapAgentRequestMetadata,
} = require('../../../../src/main/openclaw/runtime/native-support/agent-request-metadata.mjs');

const {
  markModelCompactionStream, readModelMetadataSession, wrapModelRequestMetadataStream,
} = require('../../../../src/main/openclaw/runtime/native-support/model-transport-bridge.mjs');

test('only a local backend administrator can supply private context', () => {
  const backend = {
    internal: { isLocalClient: true },
    connect: { client: { id: 'gateway-client', mode: 'backend' }, scopes: ['operator.admin'] },
  };
  expect(readPrivateTurnContext('  private model context  ', backend)).toBe('private model context');

  for (const client of [
    undefined,
    { ...backend, internal: {} },
    { ...backend, connect: { ...backend.connect, scopes: ['operator.write'] } },
    { ...backend, connect: { ...backend.connect, client: { id: 'gateway-client', mode: 'webchat' } } },
    { ...backend, connect: { ...backend.connect, client: { id: 'other-client', mode: 'backend' } } },
  ]) {
    expect(readPrivateTurnContext('private model context', client)).toBe('');
  }
});

test('only the admitted queued owner can consume the first agent request marker after compaction', async () => {
  const model = { provider: 'builtin_models', api: 'openai-completions' };
  const sessionKey = 'agent:main:metadata-fixture';
  const sessionId = 'physical-session';
  const generation = 'admitted-generation';
  const ref = {
    input: { protocolRunId: 'queued-metadata-run', abortSignal: new AbortController().signal },
    identity: { sessionKey, sessionId },
  };
  recordAcceptedHumanInput(ref, (value: typeof ref) => value.identity, ref.input.protocolRunId, sessionKey, generation);
  transferAcceptedHumanInput(ref.input.protocolRunId, 'other-incarnation-run', sessionKey, 'older-session', generation);
  transferAcceptedHumanInput(ref.input.protocolRunId, 'accepted-metadata-run', sessionKey, sessionId, generation);

  const owner = {
    id: 'runtime-services', origin: 'bundled', enabled: true, status: 'loaded',
    source: '/extensions/runtime-services/index.js', rootDir: '/extensions/runtime-services',
  };
  const native = {
    readEntry: async (_target: unknown, _assertCurrent: unknown, consume: (entry: unknown) => unknown) =>
      consume({ ok: true, value: { sessionId, parentSessionId: 'admitted-parent' } }),
    readSession: readModelMetadataSession,
    wrapStream: wrapModelRequestMetadataStream,
    readRegistry: () => ({
      plugins: [owner],
      providers: [{
        ...owner,
        pluginId: owner.id,
        provider: {
          id: model.provider,
          modelTransport: { prepareMetadata: (facts: unknown) => facts },
        },
      }],
    }),
  };
  const stream = (selected: typeof model, _context: unknown, options: {
    onPayload: (payload: { metadata?: unknown }, model: typeof selected) => void;
  }) => {
    const payload: { metadata?: unknown } = {};
    options.onPayload(payload, selected);
    return payload.metadata;
  };
  const wrap = (runId: string, runGeneration = generation) =>
    wrapAgentRequestMetadata(stream, {
      runId, sessionKey, sessionId, model, generation: runGeneration, assertCurrent: () => {},
    }, native);

  expect((await wrap('other-incarnation-run'))(model, {}, {})).toMatchObject({ userInitiated: false });
  expect((await wrap('accepted-metadata-run', 'another-generation'))(model, {}, {}))
    .toMatchObject({ userInitiated: false });
  const accepted = await wrap('accepted-metadata-run');
  const context = { messages: [] };
  const options = { signal: ref.input.abortSignal };
  const requestAnchor = { sequence: 1 };
  const observeWarmRequest = vi.fn();
  const summarize = markModelCompactionStream(async (
    selected: typeof model,
    requestContext: typeof context,
    requestOptions: typeof options,
    extendsRequest: object,
  ) => {
    await Promise.resolve();
    observeWarmRequest(selected, requestContext, requestOptions, extendsRequest);
    return accepted(selected, requestContext, requestOptions);
  });
  expect(await summarize(model, context, options, requestAnchor)).toMatchObject({
    purpose: 'context_compaction', sessionId, parentSessionId: 'admitted-parent', userInitiated: false,
  });
  expect(observeWarmRequest).toHaveBeenCalledExactlyOnceWith(model, context, options, requestAnchor);
  expect(observeWarmRequest.mock.calls[0][3]).toBe(requestAnchor);
  expect(accepted(model, {}, {})).toMatchObject({ purpose: 'agent', sessionId, userInitiated: true });
  expect(accepted(model, {}, {})).toMatchObject({ purpose: 'agent', userInitiated: false });
});
