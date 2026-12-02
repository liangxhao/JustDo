import { afterEach, expect, test, vi } from 'vitest';

import {
  isLocallyOptimisticHistoryTail,
  projectPersistedMessagesForActiveTurn,
} from '../../model/history/optimistic-history-tail';
import { projectTurnItems } from '../../model/timeline/project-turn-items';
import { ChatController } from '../chat-controller';
import { extractSnapshotText } from '../chat-controller-support';

const sessionKey = 'agent:main:final-history-handoff';
const sessionId = 'physical-final-history-handoff';
const runId = 'run-final-history-handoff';
const controllers: ChatController[] = [];

afterEach(() => {
  controllers.splice(0).forEach(controller => controller.disconnect());
  vi.useRealTimers();
});

function setup({ managedRunId, earlierReply = false }: { managedRunId?: string; earlierReply?: boolean } = {}) {
  const controller = new ChatController();
  controllers.push(controller);
  controller.state.sessionKey = sessionKey;
  controller.state.currentSessionId = sessionId;
  controller.state.transcript.sessionKey = sessionKey;
  controller.state.transcript.sessionId = sessionId;
  const internal = controller as unknown as {
    handleEvent(event: { event: string; payload: unknown }): void;
  };
  let seq = 0;
  const emit = (stream: string, data: Record<string, unknown>) => internal.handleEvent({
    event: 'agent',
    payload: { sessionKey, sessionId, runId, seq: ++seq, stream, data },
  });
  emit('lifecycle', { phase: 'start' });
  for (const text of ['A', 'B', 'C', 'D', 'E']) {
    emit('thinking', { text: `Reasoning ${text}` });
    emit('item', {
      kind: 'preamble', phase: 'end', itemId: `commentary-${text}`, progressText: text,
      assistantTextScope: { id: `message-${text}`, commentaryItemIds: [`commentary-${text}`] },
    });
    emit('tool', { phase: 'start', toolCallId: `tool-${text}`, name: 'read' });
    emit('tool', { phase: 'result', toolCallId: `tool-${text}`, name: 'read', result: 'ok' });
  }
  if (earlierReply) {
    emit('assistant', { itemId: 'earlier-answer', text: 'Earlier body.', replace: true });
    emit('tool', { phase: 'start', toolCallId: 'after-earlier', name: 'read' });
    emit('tool', { phase: 'result', toolCallId: 'after-earlier', name: 'read', result: 'ok' });
  }
  emit('assistant', {
    itemId: 'final-answer', text: 'F', replace: true,
    ...(managedRunId
      ? { replyHistoryRunId: managedRunId }
      : { assistantTextScope: { id: 'final-message', commentaryItemIds: [] } }),
  });
  const durable = {
    role: 'assistant', content: [{ type: 'text', text: 'F' }], stopReason: 'stop',
    ...(!managedRunId ? { openclawDelivery: { messageScopeId: 'final-message' } } : {}),
    __openclaw: {
      id: 'durable-final', seq: 1, runId: managedRunId ?? runId,
      ...(managedRunId ? { idempotencyKey: 'final-answer' } : {}),
    },
  };
  const publishDurable = () => internal.handleEvent({
    event: 'session.message',
    payload: { sessionKey, sessionId, runId: managedRunId ?? runId, hasActiveRun: true, messageSeq: 1, message: durable },
  });
  const finish = (text?: string) => internal.handleEvent({
    event: 'chat',
    payload: {
      sessionKey, sessionId, runId, state: 'final',
      ...(text === undefined ? {} : { message: {
        role: 'assistant', content: [{ type: 'text', text }],
      } }),
    },
  });
  const retract = () => internal.handleEvent({
    event: 'chat',
    payload: { sessionKey, sessionId, runId, seq: seq + 1, state: 'delta', replace: true, deltaText: '' },
  });
  return { controller, durable, publishDurable, finish, retract, emit };
}

function visibleReply(controller: ChatController, text = 'F'): string[] {
  const turn = controller.state.transcript.activeTurn;
  return [
    ...projectPersistedMessagesForActiveTurn(controller.state.chatMessages, turn).map(extractSnapshotText),
    ...projectTurnItems(turn).flatMap(item => item.kind === 'content' ? [item.item.text] : []),
  ].filter(value => value === text);
}

test.each([false, true])(
  'keeps a durable final when a later Chat completion contains all process text (background=%s)',
  async background => {
    const { controller, durable, publishDurable, finish } = setup();
    publishDurable();
    expect(controller.state.chatMessages).toEqual([durable]);
    if (background) await controller.switchSession('agent:main:other-handoff-session');

    finish('ABCDEF');

    if (background) await controller.switchSession(sessionKey);
    expect(controller.state.chatMessages).toEqual([durable]);
    expect(controller.state.chatMessages.some(isLocallyOptimisticHistoryTail)).toBe(false);
    const visible = projectTurnItems(controller.state.transcript.activeTurn)
      .flatMap(item => item.kind === 'content' ? [item.item.text] : []);
    expect(visible.some(text => text === 'ABCDEF')).toBe(false);
    expect(extractSnapshotText(controller.state.chatMessages[controller.state.chatMessages.length - 1])).toBe('F');

    controller.state.client = {
      request: vi.fn().mockResolvedValue({ messages: [durable] }), stop: vi.fn(),
    } as never;
    controller.state.connected = true;
    await controller.loadHistory(true);
    expect(controller.state.transcript.activeTurn).toBeNull();
    expect(extractSnapshotText(controller.state.chatMessages[controller.state.chatMessages.length - 1])).toBe('F');
  },
);

test('still displays a final when its durable message has not arrived', () => {
  const { controller, finish } = setup();
  finish('F');
  expect(extractSnapshotText(controller.state.chatMessages[controller.state.chatMessages.length - 1])).toBe('F');
  expect(controller.state.chatMessages.some(isLocallyOptimisticHistoryTail)).toBe(true);
});

test.each([false, true])('preserves a reply on Chat buffer release only with its durable row (%s)', hasDurable => {
  const { controller, durable, publishDurable, finish, retract, emit } = setup({ managedRunId: runId, earlierReply: true });
  if (hasDurable) publishDurable();
  expect(visibleReply(controller)).toEqual(['F']);
  expect(visibleReply(controller, 'Earlier body.')).toEqual(['Earlier body.']);

  retract();
  emit('assistant', { itemId: 'covered-late-answer', text: 'Covered late body.', replace: true });

  expect(visibleReply(controller)).toEqual(hasDurable ? ['F'] : []);
  expect(visibleReply(controller, 'Earlier body.')).toEqual([]);
  expect(visibleReply(controller, 'Covered late body.')).toEqual([]);
  if (hasDurable) {
    finish('F');
    expect(controller.state.chatMessages).toEqual([durable]);
    expect(visibleReply(controller)).toEqual(['F']);
  }
});

test('automatically reads the full history before retiring the live process timeline', async () => {
  vi.useFakeTimers();
  const { controller, durable, publishDurable, finish } = setup();
  const request = vi.fn().mockResolvedValue({ messages: [durable] });
  controller.state.client = { request, stop: vi.fn() } as never;
  controller.state.connected = true;
  publishDurable();
  finish('ABCDEF');
  expect(controller.state.transcript.activeTurn?.status).toBe('final');
  expect((controller as unknown as { postFinalHistoryRecovery: unknown }).postFinalHistoryRecovery)
    .not.toBeNull();

  await vi.advanceTimersByTimeAsync(0);
  expect(controller.state.transcript.activeTurn?.status).toBe('final');

  await vi.advanceTimersByTimeAsync(150);

  expect(request).toHaveBeenCalledWith('chat.history', expect.anything(), expect.anything());
  expect(controller.state.transcript.activeTurn).toBeNull();
  expect(controller.state.chatMessages).toEqual([durable]);
});

function managedHistory(nativeRunId: string, durable: ReturnType<typeof setup>['durable']) {
  const user = {
    role: 'user', content: 'Read the file.', __openclaw: { id: 'user', seq: 1, runId },
  };
  const tool = {
    role: 'custom', customType: 'acp-tool-activity', display: true, excludeFromContext: true,
    content: [
      { type: 'toolCall', id: 'adapter-observation/read:file', name: 'read', arguments: { path: 'file.txt' } },
      { type: 'toolResult', toolCallId: 'adapter-observation/read:file', toolName: 'read', isError: false },
    ],
    __openclaw: { id: 'acp-tool', seq: 2, runId: nativeRunId },
  };
  const persistedReply = {
    ...durable,
    __openclaw: { ...durable.__openclaw, seq: 3 },
  };
  return { user, tool, persistedReply };
}

test.each([runId, 'queued-native-run'])('hands off the managed ACP reply for %s after Tool-only history', async nativeRunId => {
  vi.useFakeTimers();
  const { controller, durable, finish } = setup({ managedRunId: nativeRunId });
  const { user, tool, persistedReply } = managedHistory(nativeRunId, durable);
  const followup = Promise.withResolvers<{ sessionId: string; messages: unknown[] }>();
  const request = vi.fn()
    .mockResolvedValueOnce({ sessionId, messages: [user, tool] })
    .mockReturnValueOnce(followup.promise);
  controller.state.client = { request, stop: vi.fn() } as never;
  controller.state.connected = true;
  controller.state.chatMessages = [user];
  controller.state.transcript.persistedMessages = [user];
  const visible = () => visibleReply(controller);

  expect(visible()).toEqual(['F']);
  finish(nativeRunId === runId ? undefined : 'F');
  await vi.advanceTimersByTimeAsync(100);

  expect(controller.state.chatMessages).toEqual([user, tool]);
  expect(visible()).toEqual(['F']);

  await vi.advanceTimersByTimeAsync(400);
  expect(visible()).toEqual(['F']);
  followup.resolve({ sessionId, messages: [user, tool, persistedReply] });
  await vi.advanceTimersByTimeAsync(0);

  expect(controller.state.transcript.activeTurn).toBeNull();
  expect(controller.state.chatMessages).toEqual([user, tool, persistedReply]);
  expect(visible()).toEqual(['F']);
  await vi.advanceTimersByTimeAsync(6000);
  expect(request.mock.calls.map(([method]) => method)).toEqual(['chat.history', 'chat.history']);
});

test('resumes the managed reply handoff when returning to the session before native history catches up', async () => {
  vi.useFakeTimers();
  const nativeRunId = 'queued-native-run';
  const { controller, durable, finish } = setup({ managedRunId: nativeRunId });
  const { user, tool, persistedReply } = managedHistory(nativeRunId, durable);
  const readSelectedHistory = vi.fn()
    .mockResolvedValueOnce({ sessionId, messages: [user, tool] })
    .mockResolvedValueOnce({ sessionId, messages: [user, tool, persistedReply] });
  const request = vi.fn(async (method: string, params: { sessionKey?: string }) => {
    if (method !== 'chat.history') return {};
    return params.sessionKey === sessionKey
      ? readSelectedHistory()
      : { sessionId: 'physical-other-session', messages: [] };
  });
  controller.state.client = { request, stop: vi.fn() } as never;
  controller.state.connected = true;
  controller.state.chatMessages = controller.state.transcript.persistedMessages = [user];

  finish('F');
  expect(visibleReply(controller)).toEqual(['F']);
  await controller.switchSession('agent:main:other-handoff-session');
  await vi.advanceTimersByTimeAsync(500);
  expect(readSelectedHistory).not.toHaveBeenCalled();

  await controller.switchSession(sessionKey);
  expect(controller.state.chatMessages).toEqual([user, tool]);
  expect(visibleReply(controller)).toEqual(['F']);

  await vi.advanceTimersByTimeAsync(100);
  expect(controller.state.transcript.activeTurn).toBeNull();
  expect(visibleReply(controller)).toEqual(['F']);
  await vi.advanceTimersByTimeAsync(6000);
  expect(readSelectedHistory).toHaveBeenCalledTimes(2);
});
