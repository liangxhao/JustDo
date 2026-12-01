import { expect, it, vi } from 'vitest';

import { createRunToolGrant, type RunToolInvocation } from './run-tool-grant.js';

const identity = {
  runId: 'run-one',
  sessionKey: 'agent:member:chat:one',
  sessionId: 'sid-one',
  lifecycleRevision: null,
  generation: 'gateway-one/plugin-one',
};
const tools = [{ name: 'sessions_send', inputSchema: { type: 'object' } }];
const create = (overrides: Partial<Parameters<typeof createRunToolGrant>[0]> = {}) =>
  createRunToolGrant({
    identity,
    tools,
    signal: new AbortController().signal,
    assertCurrent: () => {},
    invoke: async () => 'accepted',
    ...overrides,
  });

it('uses the captured run and host-generated tool-call identity, and reconciles a duplicate once', async () => {
  const invoke = vi.fn(async (_call: RunToolInvocation) => 'accepted');
  const scope = create({ invoke });
  const request = {
    grantId: scope.grantId,
    requestId: 'mcp-one',
    toolName: 'sessions_send',
    arguments: { target: 'peer' },
  };
  const result = scope.call(request);
  expect(scope.call(request)).toBe(result);
  await expect(result).resolves.toBe('accepted');
  expect(invoke).toHaveBeenCalledTimes(1);
  const call = invoke.mock.calls[0][0];
  expect(call.identity).toEqual(identity);
  expect(call.toolCallId).toMatch(/^runtime-tool-/);
  expect(call.toolCallId).not.toBe(request.requestId);
  expect(() => scope.call({ ...request, arguments: { target: 'other' } })).toThrow('reused');
  await scope.drain();
});

it('cannot rebind a retired transport grant to a later run', async () => {
  const previous = create();
  const invoke = vi.fn(async () => 'accepted');
  const next = create({ identity: { ...identity, runId: 'run-two' }, invoke });
  previous.revoke();
  expect(() => previous.listTools(previous.grantId)).toThrow('unavailable');
  expect(() =>
    next.call({
      grantId: previous.grantId,
      requestId: 'late',
      toolName: 'sessions_send',
      arguments: {},
    }),
  ).toThrow('unavailable');
  expect(invoke).not.toHaveBeenCalled();
  await next.drain();
});

it('rejects a queued call when the owner changes before execution', async () => {
  let current = true;
  const invoke = vi.fn(async () => 'accepted');
  const assertCurrent = vi.fn(() => {
    if (!current) throw new Error('owner changed');
  });
  const scope = create({
    invoke,
    assertCurrent,
  });
  expect(scope.aborted).toBe(false);
  expect(assertCurrent).not.toHaveBeenCalled();
  const result = scope.call({
    grantId: scope.grantId,
    requestId: 'one',
    toolName: 'sessions_send',
    arguments: {},
  });
  current = false;
  await expect(result).rejects.toThrow('owner changed');
  expect(invoke).not.toHaveBeenCalled();
  expect(scope.aborted).toBe(true);
  expect(() => scope.listTools(scope.grantId)).toThrow('unavailable');
  await scope.drain();
});

it('joins an in-flight invocation after revocation without calling cancellation a settled result', async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => {
    finish = resolve;
  });
  const invoke = vi.fn(async call => {
    await pending;
    expect(call.signal.aborted).toBe(true);
    return 'side effect completed';
  });
  const scope = create({ invoke });
  const result = scope.call({
    grantId: scope.grantId,
    requestId: 'one',
    toolName: 'sessions_send',
    arguments: {},
  });
  await Promise.resolve();
  let drained = false;
  const draining = scope.drain().then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  finish();
  await expect(result).rejects.toThrow('unavailable');
  await draining;
  expect(drained).toBe(true);
});
