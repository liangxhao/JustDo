import { afterEach, expect, test, vi } from 'vitest';

import { ChatController } from '../chat-controller';
import { asRecord } from '../chat-controller-support';

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const controller = new ChatController();
  controller.state.sessionKey = 'agent:main:justdo:compaction-lifecycle';
  controller.state.connected = true;
  const emit = (phase: string, data: Record<string, unknown> = {}) =>
    (
      controller as unknown as {
        handleCompactionPhase(phase: string, key: string, data: Record<string, unknown>): void;
      }
    ).handleCompactionPhase(phase, controller.state.sessionKey, data);
  return { controller, emit };
}

test.each(['Compaction cancelled', 'Error: Compaction cancelled', 'aborted'])(
  'preserves native cancellation without an outcome field: %s',
  reason => {
    const { controller, emit } = setup();
    emit('start', { operationId: 'native-operation' });
    emit('end', { operationId: 'native-operation', completed: false, reason });
    expect(controller.state.compactionInFlight).toBe(false);
    expect(controller.state.chatMessages[0]).toMatchObject({
      __openclaw: { phase: 'aborted', reason },
    });
  },
);

test('does not hide an actual failure behind an arbitrary cancellation substring', () => {
  const { controller, emit } = setup();
  emit('start', { operationId: 'manual-operation' });
  emit('error', { reason: 'An automatic compaction attempt failed' });
  expect(controller.state.compactionInFlight).toBe(true);
  expect(controller.state.chatMessages[0]).toMatchObject({ __openclaw: { phase: 'in-progress' } });
  emit('end', { operationId: 'manual-operation', completed: false, reason: 'provider failed after compaction cancelled' });
  expect(controller.state.chatMessages[0]).toMatchObject({ __openclaw: { phase: 'failed' } });
});

test.each([true, false])(
  'does not wait for a marker after endpoint compaction when history succeeds: %s',
  async historySucceeds => {
    vi.useFakeTimers();
    const { controller } = setup();
    const request = vi.fn(async (method: string) => {
      if (method === 'sessions.compact') {
        return {
          ok: true,
          compacted: true,
          result: { kind: 'server-endpoint', tokensBefore: 100, tokensAfter: 20 },
        };
      }
      if (!historySucceeds) throw new Error('history unavailable');
      return { messages: [] };
    });
    controller.state.client = { request } as never;
    await controller.sendMessage('/compact');
    expect(request.mock.calls.map(call => call[0])).toEqual(['sessions.compact', 'chat.history']);
    expect(controller.state.chatSending).toBe(false);
    expect(controller.state.chatMessages[0]).toMatchObject({
      __openclaw: { phase: 'completed', tokensBefore: 100, tokensAfter: 20 },
    });
    expect(vi.getTimerCount()).toBe(0);
  },
);

test('completes marker-free automatic recovery without scheduling marker catchup', () => {
  vi.useFakeTimers();
  const { controller, emit } = setup();
  emit('start', { itemId: 'recovery' });
  emit('end', { itemId: 'recovery', completed: true, outcome: 'completed', markerExpected: false });
  expect(controller.state.compactionInFlight).toBe(false);
  expect(controller.state.chatMessages[0]).toMatchObject({ __openclaw: { phase: 'completed' } });
  expect(vi.getTimerCount()).toBe(0);
});

test('settles manual compaction after unowned model progress arrives on the same session', async () => {
  vi.useFakeTimers();
  const { controller } = setup();
  const { sessionKey } = controller.state;
  const sessionId = 'native-compaction-session';
  controller.state.currentSessionId = sessionId;
  let finishCompact!: (result: unknown) => void;
  const compact = new Promise(resolve => { finishCompact = resolve; });
  const request = vi.fn(async (method: string, _params: Record<string, unknown>) =>
    method === 'sessions.compact' ? compact : { sessionId, messages: [] },
  );
  controller.state.client = { request } as never;
  const handle = (event: string, payload: unknown) =>
    (controller as unknown as { handleEvent(frame: { event: string; payload: unknown }): void })
      .handleEvent({ event, payload });

  const sending = controller.sendMessage('/compact');
  const operationId = request.mock.calls[0][1].operationId;
  handle('agent', {
    sessionKey, sessionId, runId: 'diagnostic-model-call', seq: 1, stream: 'lifecycle',
    data: { phase: 'progress', stage: 'waiting_model' },
  });
  handle('session.operation', {
    sessionKey, operation: 'compact', operationId, phase: 'end',
    completed: true, outcome: 'completed', markerExpected: false,
  });
  finishCompact({ ok: true, compacted: true, operationId });
  await sending;
  await vi.advanceTimersByTimeAsync(0);

  expect(controller.state.chatSending).toBe(false);
  expect(controller.state.compactionInFlight).toBe(false);
  expect(controller.state.chatRunId).toBeNull();
  expect(controller.state.runActivity).toBeNull();
  expect(controller.state.transcript.activeTurn).toBeNull();
  expect(controller.state.chatMessages).toContainEqual(expect.objectContaining({
    __openclaw: expect.objectContaining({ kind: 'compaction-status', phase: 'completed' }),
  }));
});

test.each([true, false])(
  'refreshes manual marker-free history once when native end precedes the RPC (history succeeds: %s)',
  async historySucceeds => {
    vi.useFakeTimers();
    const { controller, emit } = setup();
    let finishCompact!: (result: unknown) => void;
    const compact = new Promise(resolve => {
      finishCompact = resolve;
    });
    let operationId = '';
    const authoritativeMessage = { role: 'assistant', content: 'Retained current context' };
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'sessions.compact') {
        operationId = params.operationId as string;
        return compact;
      }
      if (method === 'chat.history') {
        if (!historySucceeds) throw new Error('history unavailable');
        return { messages: [authoritativeMessage] };
      }
      throw new Error('Unexpected RPC: ' + method);
    });
    controller.state.client = { request } as never;
    controller.state.chatMessages = [{ role: 'assistant', content: 'Previous context' }];
    const compacting = controller.sendMessage('/compact');
    const terminal = {
      operationId,
      completed: true,
      outcome: 'completed',
      markerExpected: false,
      tokensBefore: 100,
      tokensAfter: 20,
    };
    emit('end', terminal);
    finishCompact({
      ok: true,
      compacted: true,
      markerExpected: false,
      result: { kind: 'server-endpoint', tokensBefore: 100, tokensAfter: 20 },
    });
    await compacting;
    await vi.advanceTimersByTimeAsync(0);
    expect(request.mock.calls.map(call => call[0])).toEqual(['sessions.compact', 'chat.history']);
    expect(controller.state.chatSending).toBe(false);
    expect(controller.state.chatMessages).toContainEqual(
      expect.objectContaining({
        __openclaw: expect.objectContaining({
          phase: 'completed',
          tokensBefore: 100,
          tokensAfter: 20,
        }),
      }),
    );
    if (historySucceeds) expect(controller.state.chatMessages).toContainEqual(authoritativeMessage);
    emit('end', terminal);
    await vi.advanceTimersByTimeAsync(10000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test.each(['receipt', 'gateway-error', 'connection-error', 'other-operation'] as const)(
  'refines only the settled manual divider when the initiating RPC returns a %s',
  async reply => {
    const { controller, emit } = setup();
    let finishCompact!: (result: unknown) => void;
    let rejectCompact!: (error: Error) => void;
    const request = vi.fn((_method: string, _params: { key: string; operationId: string }) =>
      new Promise((resolve, reject) => {
        finishCompact = resolve;
        rejectCompact = reject;
      }),
    );
    controller.state.client = { request } as never;
    const compacting = controller.sendMessage('/compact');
    const [, params] = request.mock.calls[0];
    emit('end', { operationId: params.operationId, outcome: 'failed', completed: false, reason: 'native-error' });
    expect(controller.state.chatSending).toBe(false);
    const [divider] = controller.state.chatMessages;
    const dividerId = asRecord(asRecord(divider)?.__openclaw)?.id;
    expect(divider).toMatchObject({ __openclaw: { phase: 'failed', reason: 'native-error' } });

    // An ordinary run can start as soon as the original operation settled.
    controller.state.chatSending = true;
    controller.state.chatRunId = 'later-run';
    const reason = 'Summarization failed: 429 {"error":{"message":"provider diagnostics"}}';
    if (reply === 'receipt') finishCompact({ ...params, outcome: 'failed', reason });
    else if (reply === 'other-operation') finishCompact({ ...params, operationId: 'other', outcome: 'failed', reason });
    else rejectCompact(reply === 'gateway-error'
      ? Object.assign(new Error(reason), { gatewayCode: 'UNAVAILABLE' })
      : new Error('connection closed'));
    await compacting;

    const display = reply === 'receipt' || reply === 'gateway-error'
      ? 'Summarization failed: HTTP 429'
      : 'native-error';
    expect(controller.state.chatMessages).toEqual([
      expect.objectContaining({
        __openclaw: expect.objectContaining({ id: dividerId, phase: 'failed', reason: display }),
      }),
    ]);
    expect(controller.state.chatSending).toBe(true);
    expect(controller.state.chatRunId).toBe('later-run');
    expect(controller.state.lastError).toBeNull();
  },
);

test('does not refresh a newer automatic compaction from a delayed manual terminal and RPC', async () => {
  vi.useFakeTimers();
  const { controller, emit } = setup();
  let finishCompact!: (result: unknown) => void;
  const compact = new Promise(resolve => {
    finishCompact = resolve;
  });
  let operationId = '';
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    operationId = params.operationId as string;
    if (method !== 'sessions.compact') throw new Error('Unexpected RPC: ' + method);
    return compact;
  });
  controller.state.client = { request } as never;
  const compacting = controller.sendMessage('/compact');
  emit('start', { operationId: 'newer-automatic-operation' });
  emit('end', { operationId, completed: true, outcome: 'completed', markerExpected: false });
  finishCompact({
    ok: true,
    compacted: true,
    markerExpected: false,
    result: { kind: 'server-endpoint' },
  });
  await compacting;
  await vi.advanceTimersByTimeAsync(10000);
  expect(request).toHaveBeenCalledTimes(1);
  expect(controller.state.chatSending).toBe(true);
  expect(controller.state.compactionInFlight).toBe(true);
  expect(controller.state.chatMessages[0]).toMatchObject({ __openclaw: { phase: 'in-progress' } });
});

test('does not assign current RPC token counts to a delayed earlier marker when a marker is expected', async () => {
  const { controller } = setup();
  const earlierMarker = {
    role: 'system',
    __openclaw: { kind: 'compaction', id: 'earlier-marker-without-accounting' },
  };
  const request = vi.fn(async (method: string) =>
    method === 'sessions.compact'
      ? {
          ok: true,
          compacted: true,
          markerExpected: true,
          result: { tokensBefore: 100, tokensAfter: 20 },
        }
      : { messages: [earlierMarker] },
  );
  controller.state.client = { request } as never;
  await controller.sendMessage('/compact');
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    'sessions.compact',
    'chat.history',
  ]);
  expect(controller.state.chatMessages).toContainEqual(earlierMarker);
});

test.each(['unknown', 'wrong-operation', 'wrong-session', 'missing-outcome'])(
  'does not unlock an uncertain cancellation using %s evidence',
  async evidence => {
    const { controller } = setup();
    let rejectCompact!: (error: Error) => void;
    const compact = new Promise((_resolve, reject) => {
      rejectCompact = reject;
    });
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'sessions.compact') return compact;
      rejectCompact(new Error('connection closed'));
      return {
        ...params,
        phase: evidence === 'unknown' ? 'unknown' : 'settled',
        outcome: evidence === 'missing-outcome' ? undefined : 'aborted',
        ...(evidence === 'wrong-operation' ? { operationId: 'another-operation' } : {}),
        ...(evidence === 'wrong-session' ? { key: 'another-session' } : {}),
      };
    });
    controller.state.client = { request } as never;
    const onLocalCommandSettled = vi.fn();
    const compacting = controller.sendMessage('/compact', [], undefined, { onLocalCommandSettled });
    await expect(controller.cancelManualCompaction(controller.state.sessionKey)).rejects.toThrow();
    await compacting;
    expect(controller.state.chatSending).toBe(true);
    expect(controller.state.compactionInFlight).toBe(true);
    expect(onLocalCommandSettled).not.toHaveBeenCalled();
    expect(request.mock.calls.filter(call => call[0] === 'sessions.compact')).toHaveLength(1);
  },
);

test('uses the native terminal after transport loss without aborting newer session work', async () => {
  const { controller, emit } = setup();
  let rejectCompact!: (error: Error) => void;
  const compact = new Promise((_resolve, reject) => {
    rejectCompact = reject;
  });
  let operationId = '';
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'sessions.compact') {
      operationId = params.operationId as string;
      return compact;
    }
    throw new Error('connection closed');
  });
  controller.state.client = { request } as never;
  const onLocalCommandSettled = vi.fn();
  const compacting = controller.sendMessage('/compact', [], undefined, { onLocalCommandSettled });
  await expect(controller.cancelManualCompaction(controller.state.sessionKey)).rejects.toThrow();
  expect(onLocalCommandSettled).not.toHaveBeenCalled();
  emit('end', { operationId, completed: false, outcome: 'aborted' });
  expect(onLocalCommandSettled).toHaveBeenCalledOnce();
  expect(controller.state.chatSending).toBe(false);
  rejectCompact(new Error('late connection closed'));
  await compacting;
  expect(onLocalCommandSettled).toHaveBeenCalledOnce();
  const originalKey = controller.state.sessionKey;
  controller.state.sessionKey = 'agent:main:justdo:new-session';
  controller.state.chatSending = true;
  await controller.cancelManualCompaction(originalKey);
  expect(controller.state.chatSending).toBe(true);
  expect(request.mock.calls.filter(call => call[0] === 'sessions.compaction.abort')).toHaveLength(
    1,
  );
});

test.each(['failure', 'rejection', 'not-sent'])(
  'wakes Stop immediately on a definitive compact %s and keeps the failure visible',
  async outcome => {
    vi.useFakeTimers();
    const { controller } = setup();
    const compact = Promise.withResolvers<unknown>();
    const request = vi.fn(async (method: string, params: Record<string, unknown>) =>
      method === 'sessions.compact' ? compact.promise : { ...params, phase: 'in-progress' },
    );
    controller.state.client = { request } as never;
    const onLocalCommandSettled = vi.fn();
    const compacting = controller.sendMessage('/compact', [], undefined, { onLocalCommandSettled });
    const stopping = controller.cancelManualCompaction(controller.state.sessionKey);
    await vi.advanceTimersByTimeAsync(0);
    expect(onLocalCommandSettled).not.toHaveBeenCalled();
    if (outcome === 'failure') {
      compact.resolve({ ok: false, outcome: 'failed', reason: 'model unavailable' });
    } else {
      const evidence = outcome === 'rejection' ? { gatewayCode: 'INVALID_REQUEST' } : { requestSent: false };
      compact.reject(Object.assign(new Error('rejected'), evidence));
    }
    await Promise.all([compacting, stopping]);
    expect(vi.getTimerCount()).toBe(0);
    expect(request).toHaveBeenCalledTimes(2);
    expect(onLocalCommandSettled).toHaveBeenCalledOnce();
    expect(controller.state.compactionInFlight).toBe(false);
    expect(controller.state.chatMessages[0]).toMatchObject({ __openclaw: { phase: 'failed' } });
  },
);
