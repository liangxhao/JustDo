import { afterEach, expect, test, vi } from 'vitest';

import { ChatController } from '@/libs/openclaw-chat/gateway/chat-controller';
import { RUN_PROBE_INTERVAL_MS, RUN_STALL_NOTICE_MS } from '@/libs/openclaw-chat/model/turn/run-activity';

afterEach(() => {
  vi.useRealTimers();
});

function setupCompactionEvents(controller: ChatController, sessionKey: string) {
  let seq = 0;
  const handle = (
    controller as unknown as {
      handleEvent(event: { event: string; payload: unknown }): void;
    }
  ).handleEvent.bind(controller);
  return (stream: string, data: Record<string, unknown>) =>
    handle({
      event: 'agent',
      payload: { sessionKey, runId: 'run-1', seq: ++seq, stream, data },
    });
}

test.each(['completed', 'failed', 'skipped', 'aborted'] as const)(
  'applies an automatic compaction %s received after switching away',
  async outcome => {
    vi.useFakeTimers();
    const controller = new ChatController();
    const sessionKey = 'agent:main:justdo:compacting';
    controller.state.sessionKey = sessionKey;
    const emit = setupCompactionEvents(controller, sessionKey);
    emit('lifecycle', { phase: 'start' });
    emit('compaction', { phase: 'start', itemId: 'compact-1' });
    expect(controller.state.compactionInFlight).toBe(true);

    await controller.switchSession('agent:main:justdo:other');
    emit('compaction', {
      phase: 'end',
      itemId: 'compact-1',
      completed: outcome === 'completed',
      outcome,
      reason: 'native reason',
    });

    expect(controller.state.compactionInFlight).toBe(false);
    expect(controller.state.chatMessages).toEqual([]);
    await controller.switchSession(sessionKey);
    expect(controller.state.compactionInFlight).toBe(false);
    expect(controller.state.chatMessages).toEqual(outcome === 'failed' ? [] : [
      expect.objectContaining({
        __openclaw: expect.objectContaining({ kind: 'compaction-status', phase: outcome }),
      }),
    ]);
    controller.disconnect();
  },
);

test('shows a compaction that began in the background immediately on returning to the session', async () => {
  vi.useFakeTimers();
  const controller = new ChatController();
  const sessionKey = 'agent:main:justdo:compacting';
  controller.state.sessionKey = sessionKey;
  const emit = setupCompactionEvents(controller, sessionKey);
  emit('lifecycle', { phase: 'start' });
  await controller.switchSession('agent:main:justdo:other');

  emit('compaction', { phase: 'start', itemId: 'compact-1' });
  expect(controller.state.chatMessages).toEqual([]);
  await controller.switchSession(sessionKey);

  expect(controller.state.compactionInFlight).toBe(true);
  expect(controller.state.chatMessages).toEqual([
    expect.objectContaining({
      __openclaw: expect.objectContaining({ kind: 'compaction-status', phase: 'in-progress' }),
    }),
  ]);
  emit('compaction', {
    phase: 'end',
    itemId: 'compact-1',
    completed: false,
    outcome: 'failed',
  });
  expect(controller.state.compactionInFlight).toBe(false);
  controller.disconnect();
});

test.each(['selected', 'background'] as const)(
  'releases the %s chat on whole-run settlement even when the automatic compaction end is missing',
  async placement => {
    vi.useFakeTimers();
    const controller = new ChatController();
    const sessionKey = 'agent:main:justdo:compacting';
    controller.state.sessionKey = sessionKey;
    const emit = setupCompactionEvents(controller, sessionKey);
    const compaction = { itemId: 'automatic-1', operationId: 'automatic-1' };
    emit('lifecycle', { phase: 'start' });
    emit('compaction', { phase: 'start', ...compaction });
    emit('lifecycle', { phase: 'end', executionSettled: false });
    await vi.advanceTimersByTimeAsync(1_600);
    expect(controller.state.chatSending).toBe(true);
    expect(controller.state.compactionInFlight).toBe(true);

    if (placement === 'background') await controller.switchSession('agent:main:justdo:other');
    emit('lifecycle', { phase: 'end', executionSettled: true });
    emit('compaction', { phase: 'update', ...compaction });
    if (placement === 'background') await controller.switchSession(sessionKey);
    await vi.advanceTimersByTimeAsync(1_600);

    expect(controller.state.chatSending).toBe(false);
    expect(controller.state.compactionInFlight).toBe(false);
    expect(controller.state.chatMessages).toEqual([]);
    controller.disconnect();
  },
);

test('recovers the durable compaction marker when chat.final arrives before its lifecycle terminal', async () => {
  vi.useFakeTimers();
  const controller = new ChatController();
  const sessionKey = 'agent:main:justdo:compacting';
  const sessionId = 'native-compacting';
  const runId = 'run-1';
  controller.state.sessionKey = sessionKey;
  controller.state.currentSessionId = sessionId;
  const emit = setupCompactionEvents(controller, sessionKey);
  const handle = (event: string, payload: unknown) =>
    (controller as unknown as { handleEvent(frame: { event: string; payload: unknown }): void })
      .handleEvent({ event, payload });
  const marker = {
    role: 'system',
    __openclaw: { kind: 'compaction', id: 'native-marker', seq: 1, itemId: 'compact-1', runId },
  };
  const answer = {
    role: 'assistant', content: 'Final reply', __openclaw: { id: 'final-entry', seq: 2, runId },
  };
  controller.state.client = { request: vi.fn().mockResolvedValue({ sessionId, messages: [marker, answer] }), stop: vi.fn() } as never;
  controller.state.connected = true;
  emit('lifecycle', { phase: 'start' });
  emit('compaction', { phase: 'start', itemId: 'compact-1' });
  handle('session.message', { sessionKey, sessionId, runId, messageSeq: 1, message: marker });
  handle('chat', {
    sessionKey, sessionId, runId, state: 'final',
    message: answer,
  });

  expect(controller.state.chatSending).toBe(false);
  expect(controller.state.chatMessages).toEqual([expect.objectContaining({ content: 'Final reply' })]);
  await vi.advanceTimersByTimeAsync(100);
  expect(controller.state.chatMessages).toEqual([
    expect.objectContaining({ __openclaw: expect.objectContaining({ id: 'native-marker' }) }),
    expect.objectContaining({ content: 'Final reply' }),
  ]);
  controller.disconnect();
});

test('recovers a chat with missing compaction and chat terminals only from its exact run receipt', async () => {
  vi.useFakeTimers();
  const controller = new ChatController();
  const sessionKey = 'agent:main:justdo:compacting';
  const sessionId = 'native-compacting';
  const runId = 'run-1';
  controller.state.sessionKey = sessionKey;
  controller.state.currentSessionId = sessionId;
  controller.state.connected = true;
  let receipt: Record<string, unknown> = { runId, status: 'timeout' };
  const request = vi.fn(async (method: string) => {
    if (method === 'sessions.describe') {
      return { session: { key: sessionKey, sessionId, lifecycleRevision: 'same-revision', hasActiveRun: false } };
    }
    if (method === 'agent.wait') return receipt;
    return { sessionId, messages: [] };
  });
  controller.state.client = { request, stop: vi.fn() } as never;
  const emit = setupCompactionEvents(controller, sessionKey);
  emit('lifecycle', { phase: 'start' });
  emit('compaction', { phase: 'start', itemId: 'compact-1' });

  await vi.advanceTimersByTimeAsync(RUN_STALL_NOTICE_MS);
  expect(request).toHaveBeenCalledWith('agent.wait', { runId, timeoutMs: 0 });
  expect(controller.state.chatSending).toBe(true);
  expect(controller.state.compactionInFlight).toBe(true);

  receipt = { runId, status: 'ok', endedAt: Date.now(), terminalReceipt: { runId, sessionId } };
  await vi.advanceTimersByTimeAsync(RUN_PROBE_INTERVAL_MS);
  expect(controller.state.chatSending).toBe(false);
  expect(controller.state.compactionInFlight).toBe(false);
  expect(controller.state.chatMessages).toEqual([]);
  controller.disconnect();
});

test('drops unconfirmed background progress on transport loss and restores it from fresh events', async () => {
  vi.useFakeTimers();
  const controller = new ChatController();
  const sessionKey = 'agent:main:justdo:compacting';
  controller.state.sessionKey = sessionKey;
  const emit = setupCompactionEvents(controller, sessionKey);
  emit('lifecycle', { phase: 'start' });
  emit('compaction', { phase: 'start', itemId: 'compact-1' });
  await controller.switchSession('agent:main:justdo:other');
  (controller as unknown as { handleClose(): void }).handleClose();
  await controller.switchSession(sessionKey);
  expect(controller.state.compactionInFlight).toBe(false);
  expect(controller.state.chatMessages).toEqual([]);

  emit('compaction', { phase: 'start', itemId: 'compact-1' });
  expect(controller.state.compactionInFlight).toBe(true);
  expect(controller.state.chatMessages).toEqual([
    expect.objectContaining({ __openclaw: expect.objectContaining({ phase: 'in-progress' }) }),
  ]);
  controller.disconnect();
});
