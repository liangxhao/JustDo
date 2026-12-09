import { expect, test } from 'vitest';

const {
  projectPrivateTurnTranscript, readPrivateTurnContext, recordAcceptedHumanInput,
  transferAcceptedHumanInput, wrapAgentRequestMetadata,
} = require('../../../../src/main/openclaw/runtime/native-support/agent-request-metadata.mjs');

const {
  markModelCompactionStream, readModelMetadataSession, wrapModelRequestMetadataStream,
} = require('../../../../src/main/openclaw/runtime/native-support/model-transport-bridge.mjs');

test('only a local backend administrator can hide a transcript turn or supply private context', () => {
  const backend = {
    internal: { isLocalClient: true },
    connect: { client: { id: 'gateway-client', mode: 'backend' }, scopes: ['operator.admin'] },
  };
  const transcript = { message: 'visible input', display: true };
  expect(projectPrivateTurnTranscript(transcript, true, backend)).toEqual({ ...transcript, display: false });
  expect(projectPrivateTurnTranscript(transcript, false, backend)).toBe(transcript);
  expect(readPrivateTurnContext('  private model context  ', backend)).toBe('private model context');
  expect(transcript).toEqual({ message: 'visible input', display: true });

  for (const client of [
    undefined,
    { ...backend, internal: {} },
    { ...backend, connect: { ...backend.connect, scopes: ['operator.write'] } },
    { ...backend, connect: { ...backend.connect, client: { id: 'gateway-client', mode: 'webchat' } } },
    { ...backend, connect: { ...backend.connect, client: { id: 'other-client', mode: 'backend' } } },
  ]) {
    expect(projectPrivateTurnTranscript(transcript, true, client)).toBe(transcript);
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
  expect(markModelCompactionStream(accepted)(model, {}, {})).toMatchObject({
    purpose: 'context_compaction', sessionId, parentSessionId: 'admitted-parent', userInitiated: false,
  });
  expect(accepted(model, {}, {})).toMatchObject({ purpose: 'agent', sessionId, userInitiated: true });
  expect(accepted(model, {}, {})).toMatchObject({ purpose: 'agent', userInitiated: false });
});
