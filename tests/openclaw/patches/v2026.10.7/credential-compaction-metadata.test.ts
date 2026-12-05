import { expect, test, vi } from 'vitest';

import { projectBuiltinModelRequestMetadata } from '../../../../plugins/extensions/runtime-services/model-transport/request-metadata';
import { createModelTransportRegistry } from '../../../../plugins/extensions/runtime-services/model-transport/registry.mjs';

const { markModelCompactionStream, readModelMetadataSession, withModelRequestMetadata, wrapModelRequestMetadataStream } =
  require('../../../../src/main/openclaw/runtime/native-support/model-transport-bridge.mjs');

const source = '/fixture/runtime-services/index.js';
const rootDir = '/fixture/runtime-services';
const registration = { pluginId: 'runtime-services', source, rootDir };
const owner = { id: 'runtime-services', origin: 'bundled', enabled: true, status: 'loaded', source, rootDir };
const registry = createModelTransportRegistry({
  providerPolicies: [{
    provider: { id: 'builtin_models', label: 'Fixture', auth: [] },
    prepareMetadata: projectBuiltinModelRequestMetadata,
  }],
  responsePolicies: [],
});
const readRegistry = () => ({
  plugins: [owner], providers: [{ ...registration, provider: registry.providerRegistration('builtin_models') }],
});
const model = { provider: 'builtin_models', api: 'openai-completions' };
const facts = { sessionId: 'physical-child', parentSessionId: 'accepted-parent', modelProvider: model.provider, modelApi: model.api };
type Payload = { metadata: Record<string, unknown>; messages?: string[] };

test('an inline compaction through an outer async stream keeps auth and leaves the human marker for the agent', async () => {
  const takeUserInitiation = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const capture = async (_model: typeof model, _ctx: unknown, options: {
    apiKey?: string; onPayload: (payload: Payload, model: object) => unknown;
  }) => {
    const payload = { metadata: { inherited: 'kept', user_initiated: true } };
    await options.onPayload(payload, _model);
    return { apiKey: options.apiKey, metadata: payload.metadata };
  };
  const stream = wrapModelRequestMetadataStream(capture, { ...facts, purpose: 'agent', takeUserInitiation }, readRegistry);
  const outer = async (...args: Parameters<typeof capture>) => {
    await Promise.resolve();
    return stream(...args);
  };

  const compact = await markModelCompactionStream(outer)(model, {}, { apiKey: 'fixture-auth' });
  expect(compact).toEqual({ apiKey: 'fixture-auth', metadata: {
    inherited: 'kept', session_id: 'physical-child', parent_session_id: 'accepted-parent', request_purpose: 'context_compaction',
  } });
  expect(takeUserInitiation).not.toHaveBeenCalled();
  const first = await stream(model, {}, {});
  const second = await stream(model, {}, {});
  expect(first.metadata).toMatchObject({ request_purpose: 'agent', user_initiated: true });
  expect(second.metadata).not.toHaveProperty('user_initiated');
});

test('native session reads preserve only the bound parent and derive the reviewer session from its native entry', async () => {
  const current = vi.fn();
  const read = vi.fn(async (_params: unknown, verify: () => void, project: (value: unknown) => unknown) => {
    verify();
    return project({ ok: true, value: { sessionId: 'stored-child', parentSessionId: 'new-parent' } });
  });
  await expect(readModelMetadataSession({ sessionId: 'old-child', sessionKey: 'session' }, read, current)).resolves.toEqual({
    sessionId: 'old-child', parentSessionId: undefined,
  });
  await expect(readModelMetadataSession({ purpose: 'exec_review', sessionKey: 'session' }, read, current)).resolves.toEqual({
    sessionId: 'stored-child', parentSessionId: undefined,
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(current).toHaveBeenCalledTimes(4);
});

test('a direct reviewer uses the admitting registry, clears stale identity and preserves the async payload callback', async () => {
  const existing: Payload = { messages: ['fixture'], metadata: {
    custom: 'kept', session_id: 'other-session', request_purpose: 'agent',
    user_initiated: true, parent_session_id: 'other-parent',
  } };
  const prior = vi.fn(async (payload: Payload, _model: object) => ({
    ...payload, metadata: { ...payload.metadata, prior: true },
  }));
  const direct = withModelRequestMetadata({ onPayload: prior }, { ...facts, purpose: 'exec_review' },
    () => ({ plugins: [], providers: [] }), readRegistry);
  await expect(direct.onPayload(existing, model)).resolves.toEqual({ messages: ['fixture'], metadata: {
    custom: 'kept', session_id: 'physical-child', request_purpose: 'exec_review', prior: true,
  } });
  expect(prior).toHaveBeenCalledExactlyOnceWith(existing, model);
});

test.each(['agent', 'context_compaction'])('the existing %s stream callback receives the original model', async purpose => {
  const previous = vi.fn(async (payload: Payload, _model: object) => ({
    ...payload, messages: ['replacement'],
  }));
  const serialize = async (incoming: typeof model, _context: unknown, options: {
    onPayload: (payload: Payload, sdkModel: object) => unknown;
  }) => options.onPayload({ metadata: {} }, { ...incoming, headers: { authorization: 'fixture-only' } });
  const stream = wrapModelRequestMetadataStream(serialize, { ...facts, purpose }, readRegistry);

  await expect(stream(model, {}, { onPayload: previous })).resolves.toMatchObject({
    metadata: { request_purpose: purpose }, messages: ['replacement'],
  });
  expect(previous).toHaveBeenCalledTimes(1);
  expect(previous.mock.calls[0]?.[1]).toBe(model);
});

test('a mismatched or untrusted model route preserves the existing payload without consuming initiation', () => {
  const takeUserInitiation = vi.fn(() => true);
  const prepared = withModelRequestMetadata(undefined, { ...facts, purpose: 'agent', takeUserInitiation }, readRegistry);
  const rejected = withModelRequestMetadata(undefined, { ...facts, purpose: 'agent', takeUserInitiation }, () => ({
    ...readRegistry(), plugins: [{ ...owner, origin: 'workspace' }],
  }));
  const wire: Payload = { metadata: { invariant: true } };
  prepared.onPayload(wire, { ...model, provider: 'custom' });
  rejected.onPayload(wire, model);
  expect(wire.metadata).toEqual({ invariant: true });
  expect(takeUserInitiation).not.toHaveBeenCalled();
});
