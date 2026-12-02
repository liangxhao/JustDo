import { afterEach, expect, test, vi } from 'vitest';

import { projectPersistedMessagesForActiveTurn } from '../../model/history/optimistic-history-tail';
import { projectTurnItems } from '../../model/timeline/project-turn-items';
import { ChatController } from '../chat-controller';
import { extractSnapshotText } from '../chat-controller-support';
import type { GatewayHelloOk } from '../client';

const controllers: ChatController[] = [];
const sessionKey = 'agent:main:justdo:offline-start';

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.disconnect();
  vi.useRealTimers();
});

test('retires a transport history failure without clearing the conversation or confirming readiness', () => {
  const controller = new ChatController();
  controllers.push(controller);
  const messages = [{ role: 'assistant', content: 'Retained history' }];
  controller.state.chatMessages = messages;
  controller.state.connected = true;
  controller.state.initialHistoryReady = true;
  controller.state.historyReadFailed = true;
  controller.state.lastError = 'Previous read failure';
  controller.state.chatSending = true;
  controller.state.chatRunId = 'unsettled-run';

  (controller as unknown as { handleClose(): void }).handleClose();

  expect(controller.state.historyReadFailed).toBe(false);
  expect(controller.state.initialHistoryReady).toBe(false);
  expect(controller.state.connected).toBe(false);
  expect(controller.state.chatMessages).toEqual(messages);
  expect(controller.state.lastError).toBe('Previous read failure');
  expect(controller.state.chatSending).toBe(true);
  expect(controller.state.chatRunId).toBe('unsettled-run');
});

test.each(['failed', 'killed', 'done'])(
  'settles native %s without a visible reply or hasActiveRun',
  async status => {
    const controller = new ChatController({ initialHistoryRetryDelaysMs: [] });
    controllers.push(controller);
    const request = vi
      .fn()
      .mockImplementation((method: string) =>
        Promise.resolve(
          method === 'sessions.describe'
            ? { session: { status, lastRunId: 'terminal-run' } }
            : {
                messages: [
                  {
                    role: 'user',
                    content: 'task',
                    __openclaw: { idempotencyKey: 'terminal-run:user' },
                  },
                ],
              },
        ),
      );
    controller.state.client = { request, stop: vi.fn() } as never;
    controller.state.sessionKey = sessionKey;
    controller.state.transcript.sessionKey = sessionKey;
    controller.setPendingUserMessage('task');
    controller.state.chatRunId = 'terminal-run';
    (controller as unknown as { handleHello(hello: Record<string, unknown>): void }).handleHello(
      {},
    );
    await vi.waitFor(() => expect(controller.state.initialHistoryReady).toBe(true));
    expect(controller.state.chatSending).toBe(false);
    expect(controller.state.chatRunId).toBeNull();
    expect(controller.state.transcript.terminalRunIds.has('terminal-run')).toBe(true);
    if (status === 'failed') expect(controller.state.lastError).toBeTruthy();
    else expect(controller.state.lastError).toBeNull();
  },
);

test.each(['failed', 'killed', 'done'])(
  'does not settle from another run native %s status',
  async status => {
    const controller = new ChatController({ initialHistoryRetryDelaysMs: [] });
    controllers.push(controller);
    const request = vi
      .fn()
      .mockImplementation((method: string) =>
        Promise.resolve(
          method === 'sessions.describe'
            ? { session: { status, lastRunId: 'old-run' } }
            : { messages: [] },
        ),
      );
    controller.state.client = { request, stop: vi.fn() } as never;
    controller.state.sessionKey = sessionKey;
    controller.state.transcript.sessionKey = sessionKey;
    controller.setPendingUserMessage('task');
    controller.state.chatRunId = 'new-run';
    (controller as unknown as { handleHello(hello: Record<string, unknown>): void }).handleHello(
      {},
    );
    await vi.waitFor(() => expect(controller.state.initialHistoryReady).toBe(true));
    expect(controller.state.chatSending).toBe(true);
    expect(controller.state.chatRunId).toBe('new-run');
  },
);

test('keeps an exact native running status without hasActiveRun or redundant retries', async () => {
  const controller = new ChatController({ initialHistoryRetryDelaysMs: [0, 0] });
  controllers.push(controller);
  const request = vi
    .fn()
    .mockImplementation((method: string) =>
      Promise.resolve(
        method === 'chat.startup'
          ? { messages: [] }
          : method === 'sessions.describe'
            ? { session: { status: 'running', lastRunId: 'active-run' } }
            : {},
      ),
    );
  controller.state.client = { request, stop: vi.fn() } as never;
  controller.state.sessionKey = sessionKey;
  controller.state.transcript.sessionKey = sessionKey;
  controller.setPendingUserMessage('active task');
  controller.state.chatRunId = 'active-run';
  (controller as unknown as { handleHello(hello: Record<string, unknown>): void }).handleHello({});
  await vi.waitFor(() => expect(controller.state.initialHistoryReady).toBe(true));
  expect(controller.state.chatSending).toBe(true);
  expect(controller.state.chatRunId).toBe('active-run');
  expect(request.mock.calls.filter(([method]) => method === 'chat.startup')).toHaveLength(1);
});

test.each(['text', 'attachment'])(
  'settles an offline Main run with a durable %s reply',
  async type => {
    const messages = [
      {
        role: 'user',
        content: 'offline task',
        __openclaw: { seq: 1, idempotencyKey: 'offline-run:user' },
      },
      {
        role: 'assistant',
        content:
          type === 'text'
            ? [{ type: 'text', text: 'completed answer' }]
            : [
                {
                  type: 'attachment',
                  attachment: { kind: 'file', url: 'file:///test/result.txt', label: 'result.txt' },
                },
              ],
        stopReason: 'stop',
        __openclaw: { seq: 2, runId: 'offline-run' },
      },
    ];
    const request = vi
      .fn()
      .mockImplementation((method: string) =>
        Promise.resolve(
          method === 'chat.startup'
            ? { messages, sessionInfo: { key: sessionKey, hasActiveRun: false } }
            : method === 'sessions.describe'
              ? { session: { key: sessionKey, status: 'done', lastRunId: 'offline-run' } }
              : {},
        ),
      );
    const controller = new ChatController({ initialHistoryRetryDelaysMs: [0, 0] });
    controllers.push(controller);
    controller.state.client = { request, stop: vi.fn() } as never;
    controller.state.sessionKey = sessionKey;
    controller.state.transcript.sessionKey = sessionKey;
    controller.state.connected = true;
    const lifecycle = controller as unknown as {
      handleClose(): void;
      handleHello(hello: Record<string, unknown>): void;
    };

    lifecycle.handleClose();
    expect(controller.state.transportStatus).toBe('disconnected');
    // Main uses its own connection and can finish before the renderer reconnects.
    controller.setPendingUserMessage('offline task');
    controller.state.chatRunId = 'offline-run';
    lifecycle.handleHello({});

    await vi.waitFor(() => expect(controller.state.initialHistoryReady).toBe(true));
    expect(controller.state.chatMessages).toEqual(messages);
    expect(controller.state.pendingUserMessage).toBeNull();
    expect(controller.state.chatSending).toBe(false);
    expect(controller.state.chatRunId).toBeNull();
    expect(controller.state.runActivity).toBeNull();
    expect(controller.state.transcript.activeTurn).toBeNull();
  },
);

function startStockQueuedReply() {
  const controller = new ChatController({ initialHistoryRetryDelaysMs: [] });
  controllers.push(controller);
  const sessionId = 'physical-stock-queue';
  const clientRunId = 'client-queued-run';
  const nativeRunId = 'native-followup-run';
  const text = 'The stock queued reply.';
  const user = {
    role: 'user', content: 'Follow up.', __openclaw: { id: 'queued-user', seq: 1, runId: clientRunId },
  };
  const reply = {
    role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop', timestamp: Date.now(),
    __openclaw: { id: 'queued-reply', seq: 2, runId: nativeRunId },
  };
  const history = {
    sessionId, messages: [user, reply],
    sessionInfo: { key: sessionKey, sessionId, hasActiveRun: false, activeRunIds: [] },
  };
  const client = {
    generation: 1, stop: vi.fn(), request: vi.fn(async (method: string) =>
      method === 'chat.history' || method === 'chat.startup' ? history : {}),
  };
  const hello: GatewayHelloOk = { type: 'hello-ok', protocol: 3, features: { methods: ['acpx.runProgress.read'] } };
  controller.state.client = client as never;
  controller.state.hello = hello;
  controller.state.connected = true;
  controller.state.sessionKey = controller.state.transcript.sessionKey = sessionKey;
  controller.state.currentSessionId = controller.state.transcript.sessionId = sessionId;
  controller.state.chatMessages = controller.state.transcript.persistedMessages = [user];
  const transport = controller as unknown as {
    handleEvent(event: { event: string; payload: unknown }): void;
    handleClose(): void;
    handleHello(value: GatewayHelloOk): void;
  };
  const emit = (event: string, payload: Record<string, unknown>) =>
    transport.handleEvent({ event, payload: { sessionKey, sessionId, ...payload } });
  const visibleReply = () => {
    const turn = controller.state.transcript.activeTurn;
    return [
      ...projectPersistedMessagesForActiveTurn(controller.state.chatMessages, turn)
        .map(extractSnapshotText),
      ...projectTurnItems(turn).flatMap(item => item.kind === 'content' ? [item.item.text] : []),
    ].filter(value => value === text);
  };

  emit('agent', { runId: clientRunId, stream: 'lifecycle', seq: 1, data: { phase: 'start' } });
  emit('sessions.changed', { runId: nativeRunId, clientRunId, phase: 'start' });
  emit('agent', {
    runId: clientRunId, stream: 'assistant', seq: 2,
    data: { itemId: 'stock-stream:0', text, delta: text },
  });
  return { controller, user, reply, text, client, hello, transport, emit, clientRunId, nativeRunId, visibleReply };
}

test('still displays an admitted stock queued reply after the Chat buffer is released', () => {
  const { controller, emit, clientRunId, nativeRunId, reply, text, visibleReply } = startStockQueuedReply();
  expect(visibleReply()).toEqual([text]);
  emit('session.message', { runId: nativeRunId, messageSeq: 2, message: reply, hasActiveRun: true });

  // The stock stream's occurrence ID is independent of the native history ID.
  emit('chat', { runId: clientRunId, seq: 2, state: 'delta', replace: true, deltaText: '' });
  expect(visibleReply()).toEqual([text]);
  expect(controller.state.transcript.activeTurn?.status).toBe('running');
  expect(projectTurnItems(controller.state.transcript.activeTurn).some(item => item.kind === 'content')).toBe(false);
});

test('reconnects a stock queued final to history carrying the native run ID', async () => {
  const { controller, user, reply, text, client, hello, transport, emit, clientRunId, visibleReply } =
    startStockQueuedReply();
  emit('chat', { runId: clientRunId, seq: 3, state: 'final', message: { role: 'assistant', content: text } });
  expect(controller.state.transcript.activeTurn?.status).toBe('final');
  expect(visibleReply()).toEqual([text]);
  transport.handleClose();
  client.generation += 1;
  transport.handleHello({ ...hello });

  await vi.waitFor(() => expect(controller.state.initialHistoryReady).toBe(true));
  expect(controller.state.chatMessages).toEqual([user, reply]);
  expect(controller.state.transcript.activeTurn).toBeNull();
  expect(visibleReply()).toEqual([text]);
});

test('keeps pending Main work when reconnect startup fails', async () => {
  const request = vi
    .fn()
    .mockImplementation((method: string) =>
      method === 'chat.startup'
        ? Promise.reject(new Error('snapshot unavailable'))
        : Promise.resolve({}),
    );
  const controller = new ChatController({ initialHistoryRetryDelaysMs: [0, 0] });
  controllers.push(controller);
  controller.state.client = { request, stop: vi.fn() } as never;
  controller.state.sessionKey = sessionKey;
  controller.state.transcript.sessionKey = sessionKey;
  controller.setPendingUserMessage('pending task');
  controller.state.chatRunId = 'pending-run';

  (controller as unknown as { handleHello(hello: Record<string, unknown>): void }).handleHello({});

  await vi.waitFor(() => expect(controller.state.historyReadFailed).toBe(true));
  expect(controller.state.initialHistoryReady).toBe(false);
  expect(controller.state.chatSending).toBe(true);
  expect(controller.state.chatRunId).toBe('pending-run');
  expect(controller.state.pendingUserMessage).not.toBeNull();
});

test('retries an inactive pre-dispatch snapshot until this run has a durable result', async () => {
  let reads = 0;
  const controller = new ChatController({ initialHistoryRetryDelaysMs: [0, 0] });
  controllers.push(controller);
  const request = vi.fn().mockImplementation((method: string) => {
    if (method === 'chat.startup') {
      reads += 1;
      expect(controller.state.chatSending).toBe(true);
      return Promise.resolve({
        messages:
          reads === 1
            ? []
            : [
                { role: 'user', content: 'pending task' },
                {
                  role: 'assistant',
                  content: 'done',
                  stopReason: 'stop',
                  __openclaw: { runId: 'pending-run' },
                },
              ],
      });
    }
    return Promise.resolve(
      method === 'sessions.describe'
        ? {
            session: {
              hasActiveRun: false,
              status: 'done',
              lastRunId: reads === 1 ? 'previous-run' : 'pending-run',
            },
          }
        : {},
    );
  });
  controller.state.client = { request, stop: vi.fn() } as never;
  controller.state.sessionKey = sessionKey;
  controller.state.transcript.sessionKey = sessionKey;
  controller.setPendingUserMessage('pending task');
  controller.state.chatRunId = 'pending-run';
  (controller as unknown as { handleHello(hello: Record<string, unknown>): void }).handleHello({});

  await vi.waitFor(() => expect(controller.state.initialHistoryReady).toBe(true));
  expect(reads).toBe(2);
  expect(controller.state.chatSending).toBe(false);
  expect(controller.state.transcript.terminalRunIds.has('pending-run')).toBe(true);
});

test.each(['other-run', 'thinking', 'commentary', 'segment'])(
  'does not settle pending work from %s history',
  async kind => {
    const controller = new ChatController({ initialHistoryRetryDelaysMs: [] });
    controllers.push(controller);
    const reply = {
      role: 'assistant',
      content:
        kind === 'thinking' ? [{ type: 'thinking', thinking: 'thinking text' }] : 'visible text',
      ...(kind === 'other-run' ? { __openclaw: { runId: 'other-run' } } : {}),
      ...(kind === 'commentary' ? { phase: 'commentary' } : {}),
      ...(kind === 'segment' ? { openclawStreamFallback: { source: 'segment' } } : {}),
    };
    const request = vi
      .fn()
      .mockImplementation((method: string) =>
        Promise.resolve(
          method === 'chat.startup'
            ? { messages: [{ role: 'user', content: 'pending task' }, reply] }
            : method === 'sessions.describe'
              ? { session: { hasActiveRun: false } }
              : {},
        ),
      );
    controller.state.client = { request, stop: vi.fn() } as never;
    controller.state.sessionKey = sessionKey;
    controller.state.transcript.sessionKey = sessionKey;
    controller.setPendingUserMessage('pending task');
    controller.state.chatRunId = 'pending-run';
    (controller as unknown as { handleHello(hello: Record<string, unknown>): void }).handleHello(
      {},
    );

    await vi.waitFor(() => expect(controller.state.initialHistoryReady).toBe(true));
    expect(controller.state.chatSending).toBe(true);
    expect(controller.state.chatRunId).toBe('pending-run');
  },
);
