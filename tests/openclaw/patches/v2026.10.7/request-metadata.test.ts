import vm from 'node:vm';

import { afterEach, expect, test, vi } from 'vitest';
import { projectBuiltinModelRequestMetadata } from '../../../../plugins/extensions/runtime-services/model-transport/request-metadata';

const { patchFollowupInitiation, patchChatRegistration, __testing: { WRAPPER, ADMISSION_MARKER, FOLLOWUP_TRANSFER } } = require('../../../../scripts/patches/v2026.10.7/003-agent-request-metadata.cjs');
const { readModelMetadataSession, wrapModelRequestMetadataStream } = require('../../../../src/main/openclaw/runtime/native-support/model-transport-bridge.mjs');

const managedModel = { provider: 'builtin_models', api: 'openai-completions' };
const owner = { id: 'runtime-services', source: 'bundled-entry.js', rootDir: 'runtime-services' };
const nativeRegistry = {
  plugins: [{ ...owner, origin: 'bundled', enabled: true, status: 'loaded' }],
  providers: [{ ...owner, pluginId: owner.id, provider: {
    id: managedModel.provider,
    modelTransport: { prepareMetadata: projectBuiltinModelRequestMetadata },
  } }],
};

function serializeRequest(model: typeof managedModel, _context: unknown, options: {
  onPayload?: (payload: object, model: typeof managedModel) => unknown;
}) {
  const payload = { metadata: { keep: 'value' } };
  return options?.onPayload?.(payload, model) ?? payload;
}

function metadataContext(readSessionEntry: unknown) {
  return vm.createContext({
    readModelMetadataSession,
    wrapModelRequestMetadataStream,
    getModelMetadataRegistry: () => nativeRegistry,
    loadJustDoSessionEntry: readSessionEntry,
    serializeRequest,
    replyRunRegistry: { bindSourceTurnId: vi.fn() },
  });
}

afterEach(() => vi.restoreAllMocks());

test.each([true, false])('queued execution preserves human initiation evidence only when admitted: %s', async human => {
  const context = metadataContext(async (_scope: unknown, _assert: unknown, consume: (value: object) => unknown) =>
    consume({ ok: true, value: { sessionId: 'session' } }));
  vm.runInContext(`globalThis[Symbol.for("justdo.builtin-models.human-runs")] = new Set(${human ? '["queued-admission"]' : '[]'});`, context);
  const source = `async function executeFollowupTurn(turn, sourceTurnId) {
    replyRunRegistry.bindSourceTurnId(turn.operation, sourceTurnId);
    return wrapJustDoAgentRequestMetadata(serializeRequest, {
      runId: turn.runId, sessionId: 'session', sessionKey: 'agent:main:session',
      modelProvider: 'builtin_models', modelApi: 'openai-completions', assertCurrent: () => {}
    });
  }`;
  const patched = patchFollowupInitiation(source, 'native.mjs');
  expect(patchFollowupInitiation(patched, 'native.mjs')).toBe(patched);
  const execute = vm.runInContext(`${WRAPPER}\n${patched}\nexecuteFollowupTurn`, context);
  const turn = { runId: 'native-execution', operation: {} };
  const stream = await execute(turn, 'queued-admission');
  expect(stream(managedModel, {}, {}).metadata.user_initiated).toBe(human ? true : undefined);
  expect(stream(managedModel, {}, {}).metadata).not.toHaveProperty('user_initiated');
  expect(turn.runId).toBe('native-execution');
  expect(vm.runInContext('globalThis[Symbol.for("justdo.builtin-models.human-runs")].size', context)).toBe(0);
});

test('rejects previous admission markers and partial queue transfers instead of upgrading them', () => {
  const oldRegistration = `// ${ADMISSION_MARKER.replace('queued-input revision ', '')}
    if (p.justdoUserInitiated === true) { humanRuns.add(clientRunId); }`;
  expect(() => patchChatRegistration(oldRegistration, 'native.mjs')).toThrow(/historical or partial/);
  expect(() => patchFollowupInitiation(`replyRunRegistry.bindSourceTurnId(turn.operation, sourceTurnId);\n${FOLLOWUP_TRANSFER.replace('.add(turn.runId)', '.add("wrong")')}`, 'native.mjs')).toThrow(/partial/);
});

test('preserves the embedded worker comma-expression source binding', () => {
  const source = 'function executeFollowupTurn(Kt,kn){return kn&&(replyRunRegistry.bindSourceTurnId(Kt.operation,kn),42)}';
  const patched = patchFollowupInitiation(source, 'worker.mjs');
  const context = vm.createContext({ replyRunRegistry: { bindSourceTurnId: vi.fn() } });
  vm.runInContext('globalThis[Symbol.for("justdo.builtin-models.human-runs")] = new Set(["source"]);', context);
  const execute = vm.runInContext(`${patched};executeFollowupTurn`, context);
  expect(execute({ runId: 'execution', operation: {} }, 'source')).toBe(42);
  expect(vm.runInContext('[...globalThis[Symbol.for("justdo.builtin-models.human-runs")]]', context)).toEqual(['execution']);
  expect(patchFollowupInitiation(patched, 'worker.mjs')).toBe(patched);
});

test('reads parent metadata through the worker and consumes human initiation once', async () => {
  const read = vi.fn(async (_scope, assertCurrent, consume) => {
    assertCurrent();
    return consume({ ok: true, value: { sessionId: 'child', parentSessionId: 'parent' } });
  });
  const context = metadataContext(read);
  vm.runInContext('globalThis[Symbol.for("justdo.builtin-models.human-runs")] = new Set(["run"]);', context);
  const wrap = vm.runInContext(`${WRAPPER}\nwrapJustDoAgentRequestMetadata`, context);
  const assertCurrent = vi.fn();
  const stream = await wrap(serializeRequest, {
    sessionId: 'child', sessionKey: 'agent:main:child', agentId: 'main', runId: 'run',
    modelProvider: 'builtin_models', modelApi: 'openai-completions', assertCurrent,
  });
  expect(read).toHaveBeenCalledOnce();
  expect(assertCurrent).toHaveBeenCalledTimes(2);
  expect(stream({ ...managedModel, provider: 'external' }, {}, {}).metadata).toEqual({ keep: 'value' });
  expect(stream(managedModel, {}, {}).metadata).toEqual({ keep: 'value', session_id: 'child', parent_session_id: 'parent', request_purpose: 'agent', user_initiated: true });
  expect(stream(managedModel, {}, {}).metadata).toEqual({ keep: 'value', session_id: 'child', parent_session_id: 'parent', request_purpose: 'agent' });
});

test('does not disclose a stale parent and rejects authority revoked during the worker read', async () => {
  const context = metadataContext(async (_scope: unknown, _assert: unknown, consume: (value: object) => unknown) =>
    consume({ ok: true, value: { sessionId: 'old', parentSessionId: 'private-parent' } }));
  const wrap = vm.runInContext(`${WRAPPER}\nwrapJustDoAgentRequestMetadata`, context);
  const params = { sessionId: 'child', sessionKey: 'agent:main:child', modelProvider: 'builtin_models', modelApi: 'openai-completions', assertCurrent: () => {} };
  const stream = await wrap(serializeRequest, params);
  expect(stream(managedModel, {}, {}).metadata).not.toHaveProperty('parent_session_id');
  await expect(wrap(serializeRequest, { ...params, assertCurrent: () => { throw new Error('revoked'); } })).rejects.toThrow('revoked');
});

test.each([
  { modelProvider: 'external', sessionId: 'child' },
  { modelProvider: 'builtin_models', sessionId: ' ' },
])('discards unused admission evidence for $modelProvider and session "$sessionId"', async facts => {
  const read = vi.fn();
  const context = metadataContext(read);
  vm.runInContext('globalThis[Symbol.for("justdo.builtin-models.human-runs")] = new Set(["run"]);', context);
  const wrap = vm.runInContext(`${WRAPPER}\nwrapJustDoAgentRequestMetadata`, context);
  const stream = () => {};
  expect(await wrap(stream, { ...facts, runId: 'run', modelApi: 'openai-completions' })).toBe(stream);
  expect(read).not.toHaveBeenCalled();
  expect(vm.runInContext('globalThis[Symbol.for("justdo.builtin-models.human-runs")].size', context)).toBe(0);
});
