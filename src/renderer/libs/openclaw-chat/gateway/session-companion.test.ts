import { expect, test, vi } from 'vitest';

import type { GatewayClient } from './client';
import { createSessionCompanionConnection } from './session-companion';

const scope = {
  productSessionId: 'product',
  sessionKey: 'agent:main:work',
  nativeSessionId: 'native',
  agentId: 'main',
};

test('uses the native session companion RPCs with distinct Stop and Clear requests', async () => {
  const snapshot = { exchanges: [{ question: 'First?', answer: 'First answer', ts: 1 }], defaultModel: 'test/default' };
  const answer = { answer: 'Second answer', ts: 2 };
  const request = vi.fn<GatewayClient['request']>()
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce(answer)
    .mockResolvedValue({ ok: true });
  const connection = createSessionCompanionConnection({ request }, scope, () => true);
  expect(connection.agentId).toBe(scope.agentId);
  const params = { askId: 'ask', question: 'Second?\n  Details', selectionContext: 'Selected text', model: 'test/other' };

  await expect(connection.read()).resolves.toBe(snapshot);
  await expect(connection.ask(params)).resolves.toBe(answer);
  await connection.reset(params.askId);
  await connection.reset();

  const target = { sessionKey: scope.sessionKey, agentId: scope.agentId };
  expect(request.mock.calls).toEqual([
    ['sessions.companion.state', target, undefined],
    ['sessions.companion.ask', { ...params, ...target }, { timeoutMs: 310_000 }],
    ['sessions.companion.reset', { ...target, cancelAskId: params.askId }, undefined],
    ['sessions.companion.reset', target, undefined],
  ]);
});

test('keeps errors from native asks and does not admit retired transport requests or responses', async () => {
  const nativeError = Object.assign(new Error('Native busy'), {
    gatewayCode: 'UNAVAILABLE',
    retryable: true,
    details: { code: 'SESSION_COMPANION_BUSY' },
  });
  const deferred = Promise.withResolvers<unknown>();
  const request = vi.fn<GatewayClient['request']>()
    .mockRejectedValueOnce(nativeError)
    .mockImplementationOnce(<T,>() => deferred.promise as Promise<T>);
  let current = true;
  const connection = createSessionCompanionConnection({ request }, scope, () => current);

  await expect(connection.ask({ askId: 'busy', question: 'First?' })).rejects.toBe(nativeError);
  const read = connection.read();
  current = false;
  deferred.resolve({ exchanges: [] });
  await expect(read).rejects.toThrow();
  await expect(connection.reset()).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});
