import { composeBrowserGatewayPrompt, parseBrowserAnnotationPrompt } from '@shared/browser/browserMessageContext';
import { legacyBrowserRecordingPrompt } from '@shared/browser/browserRecordingTestFixtures';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { beginAssistantTurn } from '../../model/chat-transcript-state';
import { projectPersistedMessagesForActiveTurn } from '../../model/history/optimistic-history-tail';
import { projectTurnItems } from '../../model/timeline/project-turn-items';
import type { GatewayMessage } from '../../types';
import { ChatController } from '../chat-controller';
import {
  queuedInputDetail,
  queuedInputSnapshot,
  refreshNativePendingInputs,
} from './chat-pending-inputs';
import { fingerprintChatInput, recordRestagedAudioDirective } from './chat-queued-input';
import type { QueuedInputActionGuard } from './chat-queued-input-steering';

const sessionKey = 'agent:main:justdo:one';
const controllers: ChatController[] = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) controller.disconnect();
  vi.unstubAllGlobals();
});

function fixture() {
  const request = vi.fn(async (method: string, params: Record<string, unknown> = {}): Promise<unknown> =>
    method === 'chat.send' ? { runId: params.idempotencyKey, status: 'started' } : {},
  );
  const controller = new ChatController({ isPendingInputQueueVisible: () => true });
  controllers.push(controller);
  Object.assign(controller.state, {
    client: { request, stop: vi.fn() },
    connected: true,
    sessionKey,
    currentSessionId: 'native-one',
    chatSending: true,
    chatRunId: 'justdo-active',
    initialHistoryReady: true,
  });
  const refresh = vi.spyOn(controller, 'loadHistory').mockResolvedValue(true);
  const event = (event: string, payload: unknown) =>
    (
      controller as unknown as { handleEvent(frame: { event: string; payload: unknown }): void }
    ).handleEvent({ event, payload });
  return { controller, request, refresh, event };
}

async function queuedSteeringFixture(
  editableText?: string, prepared = editableText ?? 'Original prepared prompt and context', withAttachment = true,
) {
  const { controller, request, refresh, event } = fixture();
  const assertCurrent = vi.fn<QueuedInputActionGuard>();
  vi.spyOn(controller, 'getActiveNativeChatRunId').mockReturnValue('justdo-active');
  const attachments = withAttachment ? [{ name: 'input.png', mimeType: 'image/png', base64Data: 'YWJj' }] : [];
  await controller.queueMessage('Visible text', attachments, prepared, sessionKey, 'ask', undefined, undefined, undefined, editableText);
  const original = request.mock.calls[0][1]!;
  const runId = original.idempotencyKey as string;
  const refreshQueue = async (items: unknown[]) => {
    request.mockResolvedValueOnce({
      sessionId: 'native-one', inputReceipts: [{ runId, state: 'pending', queued: true }],
    });
    await refreshNativePendingInputs(controller.state, {
      sessionId: 'native-one', pendingInputs: { total: items.length, items },
    }, vi.fn(), vi.fn());
  };
  // The page may predate the send, while the newer receipt confirms custody.
  await refreshQueue([]);
  await refreshQueue([{
    id: 'input', runId, state: 'queued', acceptedAt: 1,
    message: { role: 'user', content: 'Display-only projection' },
  }]);
  request.mockClear();
  refresh.mockClear();
  return {
    controller, request, refresh, event, original, runId, assertCurrent,
    steer: (restore = false) => controller.steerQueuedInput('input', sessionKey, 'justdo-active', restore, assertCurrent),
    edit: (action: Parameters<typeof controller.editQueuedInput>[2], executionRuntimeId?: string) =>
      controller.editQueuedInput('input', sessionKey, action, assertCurrent, undefined, executionRuntimeId),
  };
}

describe('guiding a queued input', () => {
  test('refreshes a native steer on events without reloading the transcript or polling admission', async () => {
    vi.useFakeTimers();
    try {
      const f = await queuedSteeringFixture();
      const { controller } = f;
      controller.state.hello = { type: 'hello-ok', protocol: 3, features: { methods: ['chat.steerNow'] } };
      const emit = (reason: string, sessionId = 'native-one') =>
        f.event('sessions.changed', { sessionKey, sessionId, reason });

      emit('agent.input.settled');
      expect(f.request).not.toHaveBeenCalled();
      f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });
      await f.steer();
      const replacementRunId = f.request.mock.calls[1][1]?.idempotencyKey;
      const pending = {
        id: 'native-replacement', runId: replacementRunId, state: 'queued', acceptedAt: 2,
        message: { role: 'user', content: 'Display-only projection' },
      };
      const receipt = { runId: replacementRunId, state: 'pending' };
      const snapshot = (status: 'blocked' | 'available') => ({
        sessionId: 'native-one', inputReceipts: [receipt],
        pendingInputs: { total: 1, items: [{ ...pending, steerNow: { status } }] },
      });
      f.request.mockResolvedValueOnce({ sessionId: 'native-one', inputReceipts: [receipt] });
      await refreshNativePendingInputs(controller.state, snapshot('blocked'), vi.fn(), vi.fn());
      await vi.runAllTimersAsync();
      expect(f.request).toHaveBeenCalledTimes(3);
      expect(queuedInputSnapshot(controller.state, []).items[0]?.steerNowInputId).toBeUndefined();

      const firstRead = Promise.withResolvers<unknown>();
      f.request.mockClear().mockReturnValueOnce(firstRead.promise).mockResolvedValueOnce(snapshot('available'));
      f.refresh.mockClear();
      emit('agent.input.steering', 'old-physical');
      expect(f.request).not.toHaveBeenCalled();
      for (let index = 0; index < 3; index++) emit('agent.input.steering');
      expect(f.request).toHaveBeenCalledExactlyOnceWith('chat.history', {
        sessionKey, limit: 20, maxChars: 500_000, maxBytes: 64 * 1024,
        toolResultMaxChars: 2_000, inputRunIds: [replacementRunId],
      });
      firstRead.resolve(snapshot('blocked'));
      await vi.runAllTimersAsync();
      expect(f.request).toHaveBeenCalledTimes(2);
      expect(f.refresh).not.toHaveBeenCalled();
      expect(queuedInputSnapshot(controller.state, []).items).toMatchObject([
        { id: 'input', canWithdraw: false, steerNowInputId: 'native-replacement' },
      ]);

      f.request.mockClear().mockResolvedValueOnce({ status: 'interrupted' });
      await controller.sendSteerNow('native-replacement', sessionKey);
      expect(f.request).toHaveBeenCalledExactlyOnceWith('chat.steerNow', {
        sessionKey, sessionId: 'native-one', runId: replacementRunId,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test('enables steering when the exact pending input gains native queue membership after the send ACK', async () => {
    vi.useFakeTimers();
    try {
      const f = await queuedSteeringFixture();
      const pending = {
        id: 'input', runId: f.runId, state: 'queued', acceptedAt: 1,
        message: { role: 'user', content: 'Waiting for custody' },
      };
      f.request
        .mockResolvedValueOnce({ sessionId: 'native-one', inputReceipts: [{ runId: f.runId, state: 'pending' }] })
        .mockResolvedValueOnce({
          sessionId: 'native-one', inputReceipts: [{ runId: f.runId, state: 'pending', queued: true }],
        });
      await refreshNativePendingInputs(f.controller.state, {
        sessionId: 'native-one', pendingInputs: { total: 1, items: [pending] },
      }, vi.fn(), vi.fn());
      expect(queuedInputSnapshot(f.controller.state, []).items).toEqual([
        { id: 'input', text: 'Waiting for custody', canWithdraw: true, awaitingSteer: true },
      ]);

      await vi.runAllTimersAsync();

      expect(f.request.mock.calls.map(([, params]) => params?.inputRunIds)).toEqual([[f.runId], [f.runId]]);
      expect(queuedInputSnapshot(f.controller.state, []).items).toEqual([
        { id: 'input', text: 'Waiting for custody', canWithdraw: true, canSteer: true },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('withdraws the exact row and steers once with the original prepared envelope', async () => {
    const f = await queuedSteeringFixture();
    expect(queuedInputSnapshot(f.controller.state, []).items).toEqual([
      { id: 'input', text: 'Display-only projection', canWithdraw: true, canSteer: true },
    ]);
    f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });
    let finishSend!: (response: unknown) => void;
    const acknowledgement = new Promise(resolve => { finishSend = resolve; });
    f.request.mockImplementationOnce(() => acknowledgement);
    const steering = f.steer();
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledTimes(2));
    expect(f.request.mock.calls).toEqual([
      ['chat.abort', { sessionKey, runId: f.runId, discardPendingInput: true }],
      ['chat.send', { ...f.original, queueMode: 'steer', idempotencyKey: expect.any(String) }],
    ]);
    const replacementId = f.request.mock.calls[1][1]?.idempotencyKey;
    expect(replacementId).not.toBe(f.runId);
    f.request.mockResolvedValueOnce({
      sessionId: 'native-one', inputReceipts: [{ runId: replacementId, state: 'pending' }],
    });
    await refreshNativePendingInputs(f.controller.state, {
      sessionId: 'native-one', pendingInputs: { total: 1, items: [{
        id: 'staged', runId: replacementId, acceptedAt: 2, state: 'queued',
        message: { role: 'user', content: 'Display-only projection' },
      }] },
    }, vi.fn(), vi.fn());
    expect(queuedInputSnapshot(f.controller.state, []).items.map(row => row.id)).toEqual(['input']);
    finishSend({ runId: replacementId, status: 'started' });
    await steering;
    expect(f.controller.state.chatRunId).toBe('justdo-active');
    expect(f.controller.state.chatSending).toBe(true);
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
      { id: 'input', steeringAcknowledged: true },
    ]);

    const append = {
      sessionKey, sessionId: 'native-one', messageId: 'guide', messageSeq: 1, hasActiveRun: true,
      message: { role: 'user', content: 'Guidance', idempotencyKey: replacementId + ':user' },
    };
    f.event('session.message', append);
    f.event('session.message', {
      ...append,
      message: { ...append.message, __openclaw: { steerTargetRunId: 'justdo-active' } },
    });

    expect(f.controller.state.chatMessages).toMatchObject([
      { role: 'user', content: 'Guidance', __openclaw: { steerTargetRunId: 'justdo-active' } },
    ]);
    expect(queuedInputSnapshot(f.controller.state, f.controller.getLoadedMessages() as GatewayMessage[]).items).toEqual([]);
  });

  test('leaves the original input in queue when its steer target changed before withdrawal', async () => {
    const f = await queuedSteeringFixture();
    vi.mocked(f.controller.getActiveNativeChatRunId).mockReturnValue('justdo-successor');

    await f.steer();

    expect(f.request).not.toHaveBeenCalled();
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([{ id: 'input', canWithdraw: true }]);
  });

  test('prepares a workspace reference before withdrawing and replacing a legacy recording input', async () => {
    const legacyPrompt = legacyBrowserRecordingPrompt('Read this recording', {
      id: 'legacy', sessionId: '', profile: 'embedded', title: 'Actions', note: '', startedAt: 0,
      steps: [{ id: 'click', action: 'click', pageId: 'tab', at: 0, url: 'https://demo.test/', title: '' }],
      images: [],
      network: { entries: [{
        type: 'fetch', group: 'action', pageId: 'tab', stepId: 'click',
        method: 'POST', origin: 'https://api-canary.test', path: '/internal', search: '?secret=canary',
        outcome: 'complete', status: 201,
      }] },
    });
    const f = await queuedSteeringFixture('Read this recording', legacyPrompt, false);
    const reference = { recordingId: 'rec-7m4k9q2x8d', revision: 'rev-000001', requestCount: 1 };
    let release: () => void = () => {};
    const writing = new Promise(resolve => { release = () => resolve({ status: 'prepared', reference }); });
    const recordingFiles = vi.fn(() => writing);
    vi.stubGlobal('window', { electron: { browser: { recordingFiles } } });
    f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });

    const operation = f.controller.steerQueuedInput(
      'input', sessionKey, 'justdo-active', false, f.assertCurrent, 'product-session',
    );
    expect(recordingFiles).toHaveBeenCalledWith(expect.objectContaining({
      action: 'prepare', sessionId: 'product-session', draft: expect.objectContaining({
        network: expect.objectContaining({ entries: [expect.objectContaining({ status: 201 })] }),
      }),
    }));
    expect(f.request).not.toHaveBeenCalled();
    release();
    await operation;

    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['chat.abort', 'chat.send']);
    const replacement = String(f.request.mock.calls[1][1]?.message);
    expect(replacement).not.toMatch(/api-canary|secret=canary|networkInstruction|"method"|"status"/);
    expect(parseBrowserAnnotationPrompt(replacement)).toMatchObject({
      userText: 'Read this recording', recording: { recordingRef: reference },
    });
  });

  test('checks history readiness before withdrawal and lets Gateway admit the approved steer afterward', async () => {
    const f = await queuedSteeringFixture();
    f.controller.state.initialHistoryReady = false;
    await expect(f.steer()).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([{ id: 'input' }]);

    f.controller.state.initialHistoryReady = true;
    f.request.mockImplementationOnce(async () => {
      f.controller.state.initialHistoryReady = false;
      f.controller.state.historyReadFailed = true;
      f.controller.state.historyPreparationPending = true;
      return { ok: true, aborted: true, runIds: [f.runId] };
    });

    await f.steer();

    expect(f.assertCurrent.mock.calls).toEqual([['guarded', 'prepare'], ['guarded', 'dispatch']]);
    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['chat.abort', 'chat.send']);
    expect(f.request.mock.calls[1][1]).toEqual({
      ...f.original, queueMode: 'steer', idempotencyKey: expect.any(String),
    });
  });

  test.each([
    ['justdo-active', 'steer'],
    ['justdo-successor', 'followup'],
    [null, 'followup'],
  ])('uses exact native run confirmation (%s) to send as %s after withdrawal', async (nativeRun, queueMode) => {
    const f = await queuedSteeringFixture();
    f.request.mockImplementationOnce(async () => {
      vi.mocked(f.controller.getActiveNativeChatRunId).mockReturnValue(null);
      return { ok: true, aborted: true, runIds: [f.runId] };
    });
    f.request.mockResolvedValueOnce({
      session: {
        key: sessionKey, sessionId: 'native-one',
        hasActiveRun: nativeRun !== null, activeRunIds: nativeRun ? [nativeRun] : [],
      },
    });

    await f.steer();

    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['chat.abort', 'sessions.describe', 'chat.send']);
    expect(f.request.mock.calls[2][1]).toEqual({
      ...f.original, queueMode, idempotencyKey: expect.any(String),
    });
    expect(f.request.mock.calls[2][1]?.idempotencyKey).not.toBe(f.runId);
    expect(queuedInputSnapshot(f.controller.state, []).items.every(row => row.steeringStatus !== 'withdrawn')).toBe(true);
  });

  test.each(['stop', 'session reset'])('retains the withdrawn input if %s invalidates the native check', async reason => {
    const f = await queuedSteeringFixture();
    f.request.mockImplementationOnce(async () => {
      vi.mocked(f.controller.getActiveNativeChatRunId).mockReturnValue(null);
      return { ok: true, aborted: true, runIds: [f.runId] };
    });
    f.request.mockImplementationOnce(async () => {
      if (reason === 'stop') f.assertCurrent.mockImplementation(() => { throw new Error('Stopped'); });
      return {
        session: {
          key: sessionKey, sessionId: reason === 'session reset' ? 'new-native-session' : 'native-one',
          hasActiveRun: true, activeRunIds: ['justdo-active'],
        },
      };
    });

    await expect(f.steer()).rejects.toThrow();

    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['chat.abort', 'sessions.describe']);
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([{ id: 'input', steeringStatus: 'withdrawn' }]);
  });

  test('keeps the steer in place and retains fallback actions when its notice is dismissed', async () => {
    vi.useFakeTimers();
    try {
      const f = await queuedSteeringFixture('Original');
      const entry = (id: string, runId: string, acceptedAt: number, content = id) => ({
        id, runId, acceptedAt, state: 'queued', queued: true,
        message: { role: 'user', content },
      });
      const first = entry('first', 'run-first', 1);
      const selected = entry('input', f.runId, 2);
      const last = entry('last', 'run-last', 3);
      const receipt = (runId: unknown) => ({ runId, state: 'pending', queued: true });
      const neighbors = [receipt(first.runId), receipt(last.runId)];
      f.request.mockResolvedValueOnce({
        sessionId: 'native-one', inputReceipts: [...neighbors, receipt(f.runId)],
      });
      await refreshNativePendingInputs(f.controller.state, {
        sessionId: 'native-one', pendingInputs: { total: 3, items: [first, selected, last] },
      }, vi.fn(), vi.fn());
      f.request.mockClear();
      f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });
      await f.steer();
      const runId = f.request.mock.calls[1][1]?.idempotencyKey as string;
      const receipts = { sessionId: 'native-one', inputReceipts: [...neighbors, receipt(runId)] };
      const fallback = entry('fallback', runId, 4, 'Original');
      f.request.mockResolvedValueOnce({
        ...receipts, inputReceipts: [...neighbors, { runId, state: 'pending' }],
      }).mockResolvedValueOnce({
        sessionId: 'native-one', inputReceipts: [receipt(runId)], pendingInputs: { total: 1, items: [fallback] },
      });
      await refreshNativePendingInputs(f.controller.state, {
        sessionId: 'native-one', pendingInputs: {
          total: 3, items: [first, last, { ...fallback, queued: undefined }],
        },
      }, vi.fn(), vi.fn());
      expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
        { id: 'first' }, { id: 'input', steeringAcknowledged: true }, { id: 'last' },
      ]);

      await f.controller.withdrawQueuedInput('input');
      expect(queuedInputSnapshot(f.controller.state, []).items.map(row => row.id)).toEqual(['first', 'last']);

      await vi.runAllTimersAsync();

      expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
        { id: 'first' }, { id: 'last' },
        { id: 'fallback', text: 'Original', canSteer: true, canEdit: true, canWithdraw: true },
      ]);
      expect(f.request.mock.calls.filter(([method]) => method !== 'chat.history')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each(['committed message', 'consumed receipt'])('clears the steer notice after missing reads once a %s arrives', async evidence => {
    vi.useFakeTimers();
    try {
      const f = await queuedSteeringFixture();
      f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });
      await f.steer();
      const runId = f.request.mock.calls[1][1]?.idempotencyKey;
      const pending = { runId, state: 'pending' };
      const noReceipt = { sessionId: 'native-one', inputReceipts: [] };
      f.request.mockResolvedValueOnce(noReceipt).mockResolvedValueOnce(noReceipt);
      f.request.mockResolvedValueOnce({
        sessionId: 'native-one',
        ...(evidence === 'committed message' ? {
          inputReceipts: [pending],
          messages: [{
            role: 'user', content: 'Guidance', idempotencyKey: runId + ':user',
            __openclaw: { id: 'guide', seq: 1, steerTargetRunId: 'justdo-active' },
          }],
        } : { inputReceipts: [{ runId, state: 'consumed', consumedByEventId: 'guide' }] }),
      });
      const changed = vi.fn();
      const refreshHistory = vi.fn();
      await refreshNativePendingInputs(f.controller.state, {
        sessionId: 'native-one', pendingInputs: { total: 0, items: [] },
      }, changed, refreshHistory);
      changed.mockClear();
      expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([{ steeringAcknowledged: true }]);

      await vi.runAllTimersAsync();

      expect(queuedInputSnapshot(f.controller.state, []).items).toEqual([]);
      expect(changed).toHaveBeenCalledOnce();
      expect(refreshHistory).toHaveBeenCalledOnce();
      expect(f.request.mock.calls.slice(2).map(([method, params]) => [method, params?.inputRunIds])).toEqual([
        ['chat.history', [runId]], ['chat.history', [runId]], ['chat.history', [runId]],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([false, true])('recovers a steer without the annotated append event (bare append: %s)', async bareAppend => {
    const f = await queuedSteeringFixture();
    const { controller } = f;
    const { transcript, currentSessionId } = controller.state;
    transcript.sessionKey = sessionKey;
    transcript.sessionId = currentSessionId;
    const turn = beginAssistantTurn(transcript, { runId: 'justdo-active', sessionId: currentSessionId }, {
      now: () => 1, createId: prefix => `${prefix}-id`,
    });
    f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });
    await f.steer();
    const replacement = f.request.mock.calls[1][1]?.idempotencyKey;
    f.refresh.mockRestore();
    const original = { role: 'user', content: 'Original', __openclaw: { id: 'original', seq: 1, runId: turn.runId } };
    const bareGuide = { role: 'user', content: 'Guidance', __openclaw: {
      id: 'guide', seq: 2, idempotencyKey: `${replacement}:user`,
    } };
    const guide = { ...bareGuide, __openclaw: { ...bareGuide.__openclaw, steerTargetRunId: turn.runId } };
    if (bareAppend) f.event('session.message', {
      sessionKey, sessionId: currentSessionId, message: bareGuide, messageSeq: 2,
    });
    let historyReads = 0;
    f.request.mockImplementation(async (method, params) => {
      if (method !== 'chat.history') return {};
      if (params.inputRunIds) return {
        sessionId: currentSessionId, inputReceipts: [{ runId: replacement, state: 'consumed', consumedByEventId: 'guide' }],
        ...(bareAppend && historyReads >= 2 ? { messages: [guide] } : {}),
      };
      historyReads += 1;
      return {
        sessionId: currentSessionId,
        messages: historyReads > (bareAppend ? 2 : 1) ? [original, guide] : bareAppend ? [original, bareGuide] : [original],
        pendingInputs: { total: 0, items: [] },
      };
    });

    await controller.loadHistory();

    await vi.waitFor(() => expect(controller.state.chatMessages).toContainEqual(guide));
    expect(controller.state.transcript.activeTurn).toBe(turn);
    expect(controller.state.chatSending).toBe(true);
    expect(historyReads).toBe(bareAppend ? 3 : 2);
  });

  test.each([
    ['already started', { ok: true, aborted: false, runIds: [] }],
    ['unrelated run', { ok: true, aborted: true, runIds: ['another-run'] }],
  ])('skips resending when withdrawal reports %s', async (_name, reply) => {
    const f = await queuedSteeringFixture();
    f.request.mockResolvedValueOnce(reply);
    await expect(f.steer()).rejects.toThrow();
    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['chat.abort']);
  });

  test('preserves a recoverable row when Stop invalidates the request after withdrawal', async () => {
    const f = await queuedSteeringFixture();
    f.request.mockImplementationOnce(async () => {
      f.assertCurrent.mockImplementation(() => { throw new Error('Stopped'); });
      return { ok: true, aborted: true, runIds: [f.runId] };
    });
    await expect(f.steer()).rejects.toThrow('Stopped');
    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['chat.abort']);
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
      { id: 'input', steeringStatus: 'withdrawn' },
    ]);
    f.assertCurrent.mockReset();
    await f.steer(true);
    expect(f.request.mock.calls[1]).toEqual(['chat.send', {
      ...f.original, queueMode: 'followup', idempotencyKey: expect.any(String),
    }]);
  });

  test('waits for the exact committed user message after a lost steer acknowledgment', async () => {
    const f = await queuedSteeringFixture();
    f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });
    f.request.mockRejectedValueOnce(new Error('Lost acknowledgment'));
    await expect(f.steer()).rejects.toThrow();
    const replacementId = f.request.mock.calls[1][1]?.idempotencyKey;
    await expect(f.steer(true)).rejects.toThrow();
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
      { id: 'input', steeringStatus: 'send-unknown' },
    ]);
    await refreshNativePendingInputs(f.controller.state, {
      sessionId: 'native-one',
      messages: [{ role: 'user', __openclaw: {
        id: 'durable', seq: 1, idempotencyKey: replacementId + ':user',
      } }],
      pendingInputs: { total: 0, items: [] },
    }, vi.fn(), vi.fn());
    expect(queuedInputSnapshot(f.controller.state, []).items).toEqual([]);
  });

  test.each(['withdrawal', 'send'])('reconciles the exact retained input after a lost %s acknowledgment', async operation => {
    vi.useFakeTimers();
    try {
      const f = await queuedSteeringFixture();
      if (operation === 'send') {
        f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });
      }
      f.request.mockRejectedValueOnce(new Error('Lost acknowledgment'));
      await expect(f.steer()).rejects.toThrow();
      const runId = operation === 'send' ? f.request.mock.calls[1][1]?.idempotencyKey : f.runId;
      f.request.mockClear();
      f.request.mockResolvedValueOnce({ sessionId: 'native-one', inputReceipts: [] });
      f.request.mockResolvedValueOnce({
        sessionId: 'native-one', inputReceipts: [{ runId, state: 'consumed', consumedByEventId: 'user-input' }],
      });

      await refreshNativePendingInputs(f.controller.state, {
        sessionId: 'native-one', pendingInputs: { total: 0, items: [] },
      }, vi.fn(), vi.fn());
      expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
        { id: 'input', steeringStatus: `${operation}-unknown` },
      ]);
      await expect(f.steer(true)).rejects.toThrow();
      await vi.runAllTimersAsync();

      expect(queuedInputSnapshot(f.controller.state, []).items).toEqual([]);
      expect(f.request.mock.calls.map(([method, params]) => [method, params?.inputRunIds])).toEqual([
        ['chat.history', [runId]], ['chat.history', [runId]],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('offers restore only after an exact receipt confirms cancellation of a lost withdrawal', async () => {
    vi.useFakeTimers();
    try {
      const f = await queuedSteeringFixture();
      f.request.mockRejectedValueOnce(new Error('Lost withdrawal acknowledgment'));
      await expect(f.steer()).rejects.toThrow();
      f.request.mockResolvedValueOnce({ sessionId: 'native-one', inputReceipts: [] });
      f.request.mockResolvedValueOnce({
        sessionId: 'native-one', inputReceipts: [{ runId: f.runId, state: 'pending', cancelled: true }],
      });

      await refreshNativePendingInputs(f.controller.state, {
        sessionId: 'native-one', pendingInputs: { total: 0, items: [] },
      }, vi.fn(), vi.fn());
      expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
        { id: 'input', steeringStatus: 'withdrawal-unknown' },
      ]);
      await vi.runAllTimersAsync();

      expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([{ id: 'input', steeringStatus: 'withdrawn' }]);
      expect(f.request.mock.calls.map(([method]) => method)).toEqual(['chat.abort', 'chat.history', 'chat.history']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('editing a queued input', () => {
  test('keeps original native custody through edit and cancel or an unchanged save', async () => {
    const f = await queuedSteeringFixture('Original');
    const originalSnapshot = queuedInputSnapshot(f.controller.state, []);
    await f.edit({ kind: 'begin' });
    expect(f.controller.getQueuedInputEditText('input')).toBe('Original');
    f.controller.updateQueuedInputEditText('input', 'Unsaved edit');
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
      { id: 'input', editing: { status: 'queued' } },
    ]);
    await f.edit({ kind: 'cancel' });
    expect(queuedInputSnapshot(f.controller.state, [])).toEqual(originalSnapshot);
    await f.edit({ kind: 'begin' });
    await f.edit({ kind: 'save', text: 'Original' });
    expect(f.request).not.toHaveBeenCalled();
    expect(f.refresh).not.toHaveBeenCalled();
  });

  test('keeps the editor in native queue order as earlier inputs leave and new inputs arrive', async () => {
    const f = await queuedSteeringFixture('Original');
    const row = (id: string, runId: string, acceptedAt: number) => ({
      id, runId, acceptedAt, state: 'queued', queued: true,
      message: { role: 'user', content: id },
    });
    const a = row('a', 'run-a', 1);
    const b = row('input', f.runId, 2);
    const c = row('c', 'run-c', 3);
    const publish = async (items: ReturnType<typeof row>[]) => {
      f.request.mockResolvedValueOnce({
        sessionId: 'native-one',
        inputReceipts: items.map(({ runId }) => ({ runId, state: 'pending', queued: true })),
      });
      await refreshNativePendingInputs(f.controller.state, {
        sessionId: 'native-one', pendingInputs: { total: items.length, items },
      }, vi.fn(), vi.fn());
    };
    await publish([a, b]);
    await f.edit({ kind: 'begin' });
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
      { id: 'a' }, { id: 'input', editing: { movesBehindQueuedInputs: false } },
    ]);

    await publish([a, b, c]);
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
      { id: 'a' }, { id: 'input', editing: { movesBehindQueuedInputs: true } }, { id: 'c' },
    ]);
    await publish([b, c]);
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
      { id: 'input', editing: { movesBehindQueuedInputs: true } }, { id: 'c' },
    ]);
    f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });
    await f.edit({ kind: 'save', text: 'Edited' });
    const replacementId = f.request.mock.calls.at(-1)?.[1]?.idempotencyKey as string;
    await publish([c, row('edited', replacementId, 4)]);

    expect(queuedInputSnapshot(f.controller.state, []).items.map(item => item.id)).toEqual(['c', 'edited']);
  });

  test.each([
    { text: 'Edited body', executionRuntimeId: undefined },
    { text: '/compact', executionRuntimeId: 'acp-claude' },
    { text: '/workspace/release-notes.md', executionRuntimeId: undefined },
  ])('saves $text with the original attachments, context, and permissions', async ({ text, executionRuntimeId }) => {
    const f = await queuedSteeringFixture('Original', 'Original\n\nMEDIA:/workspace/audio.wav');
    await f.edit({ kind: 'begin' });
    f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });

    await f.edit({ kind: 'save', text }, executionRuntimeId);

    expect(f.request.mock.calls).toEqual([
      ['chat.abort', { sessionKey, runId: f.runId, discardPendingInput: true }],
      ['chat.send', {
        ...f.original,
        message: `${text}\n\nMEDIA:/workspace/audio.wav`,
        idempotencyKey: expect.any(String),
      }],
    ]);
    expect(f.request.mock.calls[1][1]?.idempotencyKey).not.toBe(f.runId);
  });

  test('keeps an edit draft without resending when the original leaves the queue', async () => {
    const f = await queuedSteeringFixture('Original');
    await f.edit({ kind: 'begin' });
    f.controller.updateQueuedInputEditText('input', 'Keep these edits');
    f.request.mockResolvedValueOnce({ ok: true, aborted: false, runIds: [] });

    await expect(f.edit({ kind: 'save', text: 'Keep these edits' })).rejects.toThrow();

    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['chat.abort']);
    expect(f.controller.getQueuedInputEditText('input')).toBe('Keep these edits');
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
      { id: 'input', editing: { status: 'edit-stale' } },
    ]);
    await f.edit({ kind: 'cancel' });
    expect(f.request).toHaveBeenCalledTimes(1);
  });

  test.each(['Invalid\u0000body', ' /stop ', '\u0001 \u007f'])(
    'validates a changed message before withdrawing the original (%j)',
    async text => {
      const f = await queuedSteeringFixture('Original', 'Original', false);
      await f.edit({ kind: 'begin' });

      await expect(f.edit({ kind: 'save', text })).rejects.toThrow();

      expect(f.request).not.toHaveBeenCalled();
      expect(f.controller.getQueuedInputEditText('input')).toBe('Original');
    },
  );

  test('closes an editor locally after an uncertain withdrawal without resending', async () => {
    const f = await queuedSteeringFixture('Original');
    await f.edit({ kind: 'begin' });
    f.request.mockRejectedValueOnce(new Error('Acknowledgment lost'));
    await expect(f.edit({ kind: 'save', text: 'Edited' })).rejects.toThrow();

    await f.edit({ kind: 'cancel' });

    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['chat.abort']);
    expect(f.controller.getQueuedInputEditText('input')).toBeUndefined();
    expect(queuedInputSnapshot(f.controller.state, []).items).toMatchObject([
      { id: 'input', steeringStatus: 'withdrawal-unknown' },
    ]);
  });

  test('can explicitly restore the original after withdrawal when an edited send never starts', async () => {
    const f = await queuedSteeringFixture('Original');
    await f.edit({ kind: 'begin' });
    f.request.mockResolvedValueOnce({ ok: true, aborted: true, runIds: [f.runId] });
    f.request.mockRejectedValueOnce(Object.assign(new Error('Disconnected'), { requestSent: false }));
    await expect(f.edit({ kind: 'save', text: 'Edited' })).rejects.toThrow();

    await f.edit({ kind: 'cancel' });

    expect(f.request.mock.calls[2]).toEqual([
      'chat.send', { ...f.original, idempotencyKey: expect.any(String) },
    ]);
    expect(f.request.mock.calls[2][1]?.idempotencyKey).not.toBe(f.runId);
  });
});

describe('native queued input', () => {
  test.each(['before-start', 'during-response'])(
    'shows a consumed queued user immediately %s without replacing live output',
    async timing => {
      const { controller, request, event, refresh } = fixture();
      const admissionId = 'justdo-queue-next';
      request.mockResolvedValueOnce({ inputReceipts: [{ runId: admissionId, state: 'pending' }] });
      await refreshNativePendingInputs(
        controller.state,
        {
          pendingInputs: {
            total: 1,
            items: [
              {
                id: 'input-next',
                runId: admissionId,
                state: 'queued', queued: true,
                acceptedAt: 1,
                message: { role: 'user', content: 'next prompt' },
              },
            ],
          },
        },
        vi.fn(),
        vi.fn(),
      );
      expect(queuedInputSnapshot(controller.state, []).items).toHaveLength(1);
      event('agent', {
        sessionKey,
        runId: timing === 'before-start' ? 'justdo-active' : 'native-followup',
        seq: 1,
        stream: 'lifecycle',
        data: { phase: 'start' },
      });
      event('agent', {
        sessionKey,
        runId: timing === 'before-start' ? 'justdo-active' : 'native-followup',
        seq: 2,
        stream: 'assistant',
        data: { text: 'streaming reply' },
      });
      const activeTurn = controller.state.transcript.activeTurn;
      const liveItems = projectTurnItems(activeTurn!);
      expect(liveItems.length).toBeGreaterThan(0);
      const activeRunId = controller.state.chatRunId;
      const append = {
        sessionKey,
        sessionId: 'native-one',
        messageId: 'durable-user',
        messageSeq: 1,
        runActive: true,
        message: {
          role: 'user',
          content: 'next prompt',
          __openclaw: {
            id: 'durable-user',
            seq: 1,
            idempotencyKey: `${admissionId}:user`,
          },
        },
      };
      // Persistence can race execution-start delivery and retain the old run.
      event('session.message', { ...append, sessionId: 'another-physical-session' });
      expect(controller.state.chatMessages).toEqual([]);
      event('session.message', { ...append, sessionKey: 'another-session' });
      expect(controller.state.chatMessages).toEqual([]);
      event('session.message', append);
      event('session.message', append);
      expect(controller.state.chatMessages).toHaveLength(1);
      expect(
        projectPersistedMessagesForActiveTurn(controller.state.chatMessages, activeTurn),
      ).toEqual([expect.objectContaining({ role: 'user', content: 'next prompt' })]);
      expect(
        queuedInputSnapshot(controller.state, controller.state.chatMessages as GatewayMessage[])
          .items,
      ).toEqual([]);
      expect(controller.state.transcript.activeTurn).toBe(activeTurn);
      expect(projectTurnItems(activeTurn!)).toEqual(liveItems);
      expect(controller.state.chatRunId).toBe(activeRunId);
      expect(controller.state.chatSending).toBe(true);
      expect(refresh).not.toHaveBeenCalled();
    },
  );
  test('reads full queued details from scoped native custody and rejects another session', async () => {
    const { controller, request } = fixture();
    const text = `${'Long text '.repeat(40)}\nNext line`;
    request.mockResolvedValueOnce({ inputReceipts: [{ runId: 'queued', state: 'pending' }] });
    await refreshNativePendingInputs(
      controller.state,
      {
        pendingInputs: {
          total: 1,
          items: [
            {
              id: 'input',
              runId: 'queued',
              state: 'queued', queued: true,
              acceptedAt: 1,
              message: {
                role: 'user',
                content: text,
                __openclaw: {
                  media: [
                    { path: '/tmp/spec.pdf', fileName: 'spec.pdf', contentType: 'application/pdf' },
                  ],
                },
              },
            },
          ],
        },
      },
      vi.fn(),
      vi.fn(),
    );
    expect(queuedInputDetail(controller.state, 'input')).toEqual({
      message: expect.objectContaining({
        content: text,
        __openclaw: expect.objectContaining({ media: expect.any(Array) }),
      }),
      truncated: false,
    });
    controller.state.sessionKey = 'another-session';
    expect(queuedInputDetail(controller.state, 'input')).toBeNull();
  });
  test('sends successive inputs with native followup custody without replacing the active run', async () => {
    const { controller, request, refresh } = fixture();
    const transcript = controller.state.transcript;
    await controller.queueMessage('first', [
      { name: 'image.png', mimeType: 'image/png', base64Data: 'YWJj' },
    ], undefined, sessionKey, 'ask');
    const firstRunId = request.mock.calls[0][1].idempotencyKey;
    request.mockResolvedValueOnce({ inputReceipts: [{ runId: firstRunId, state: 'pending' }] });
    await refreshNativePendingInputs(controller.state, {
      sessionId: 'native-one',
      pendingInputs: { total: 1, items: [{
        id: 'first-input', runId: firstRunId, state: 'queued', queued: true, acceptedAt: 1,
        message: { role: 'user', content: 'first' },
      }] },
    }, vi.fn(), vi.fn());
    expect(controller.shouldSubmitFollowup(sessionKey)).toBe(true);
    expect(controller.hasUnconfirmedQueuedInput()).toBe(false);
    await controller.queueMessage('second', [], undefined, sessionKey, 'ask');
    expect(request).toHaveBeenNthCalledWith(
      1,
      'chat.send',
      expect.objectContaining({
        sessionKey,
        sessionId: 'native-one',
        message: 'first',
        queueMode: 'followup',
        expectedPermissionMode: 'guarded',
        suppressCommandInterpretation: true,
        deliver: false,
        justdoUserInitiated: true,
        attachments: [
          { type: 'image', mimeType: 'image/png', content: 'YWJj', fileName: 'image.png' },
        ],
      }),
    );
    expect(request.mock.calls[0][1].idempotencyKey).not.toBe(
      request.mock.calls[2][1].idempotencyKey,
    );
    expect(controller.state.chatRunId).toBe('justdo-active');
    expect(controller.state.chatSending).toBe(true);
    expect(controller.state.transcript).toBe(transcript);
    expect(controller.state.chatMessages).toEqual([]);
    expect(refresh).toHaveBeenCalledTimes(2);
    controller.state.currentSessionId = 'new-native-incarnation';
    expect(controller.shouldSubmitFollowup(sessionKey)).toBe(false);
  });

  test('keeps separate identities for distinct drafts after two lost acknowledgements', async () => {
    const { controller, request } = fixture();
    request.mockRejectedValueOnce(new Error('connection lost')).mockRejectedValueOnce(new Error('response lost'));
    await expect(controller.queueMessage('first')).rejects.toThrow();
    controller.state.chatSending = false;
    controller.state.chatRunId = null;
    await expect(controller.queueMessage('second')).rejects.toThrow();
    await controller.queueMessage('third');
    const firstId = request.mock.calls[0][1].idempotencyKey;
    const secondId = request.mock.calls[1][1].idempotencyKey;
    const thirdId = request.mock.calls[2][1].idempotencyKey;
    expect(new Set([firstId, secondId, thirdId]).size).toBe(3);
    expect(controller.hasUnconfirmedQueuedInput()).toBe(true);

    await controller.queueMessage('first');
    expect(request.mock.calls[3][1].idempotencyKey).toBe(firstId);
    expect(controller.hasUnconfirmedQueuedInput()).toBe(true);
    await controller.queueMessage('second');
    expect(request.mock.calls[4][1].idempotencyKey).toBe(secondId);
    expect(controller.hasUnconfirmedQueuedInput()).toBe(false);
  });

  test('a permission change alone does not issue a new request for the same unknown draft', async () => {
    const { controller, request } = fixture();
    request.mockRejectedValueOnce(new Error('connection lost'));
    await expect(controller.queueMessage('first', [], undefined, sessionKey, 'ask')).rejects.toThrow();
    await expect(controller.queueMessage('first', [], undefined, sessionKey, 'auto')).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);

    await controller.queueMessage('first', [], undefined, sessionKey, 'ask');

    expect(request.mock.calls[1][1].idempotencyKey).toBe(request.mock.calls[0][1].idempotencyKey);
  });

  test.each(['in_flight', 'mismatched'])('keeps an uncertain %s acknowledgement under its original ID', async outcome => {
    const { controller, request } = fixture();
    request.mockImplementationOnce(async (_method, params) => outcome === 'in_flight'
      ? { runId: params.idempotencyKey, status: 'in_flight' }
      : { runId: 'another-input', status: 'started' });
    await expect(controller.queueMessage('first')).rejects.toThrow();
    expect(controller.hasUnconfirmedQueuedInput()).toBe(true);

    await controller.queueMessage('first');

    expect(request.mock.calls[1][1].idempotencyKey).toBe(request.mock.calls[0][1].idempotencyKey);
    expect(controller.hasUnconfirmedQueuedInput()).toBe(false);
  });

  test('a definitively unsent retry retains the earlier uncertain request', async () => {
    const { controller, request } = fixture();
    request.mockRejectedValueOnce(new Error('connection lost'));
    await expect(controller.queueMessage('first')).rejects.toThrow();
    request.mockRejectedValueOnce(Object.assign(new Error('socket closed'), { requestSent: false }));
    await expect(controller.queueMessage('first')).rejects.toThrow();
    expect(controller.hasUnconfirmedQueuedInput()).toBe(true);

    await controller.queueMessage('first');

    expect(request.mock.calls.map(([, params]) => params.idempotencyKey)).toEqual(
      Array<string>(3).fill(request.mock.calls[0][1].idempotencyKey as string),
    );
  });

  test('answers an unchanged retry from an exact recovered native receipt without sending it again', async () => {
    const { controller, request } = fixture();
    request.mockRejectedValueOnce(new Error('connection lost')).mockRejectedValueOnce(new Error('response lost'));
    await expect(controller.queueMessage('first')).rejects.toThrow();
    await expect(controller.queueMessage('second')).rejects.toThrow();
    const firstId = request.mock.calls[0][1].idempotencyKey;
    const secondId = request.mock.calls[1][1].idempotencyKey;
    const emptyHistory = { sessionId: 'native-one', pendingInputs: { total: 0, items: [] } };
    request.mockResolvedValueOnce({
      sessionId: 'different-native-session', inputReceipts: [{ runId: secondId, state: 'pending' }],
    });
    await refreshNativePendingInputs(controller.state, emptyHistory, vi.fn(), vi.fn());
    request.mockResolvedValueOnce({
      sessionId: 'native-one', inputReceipts: [{ runId: firstId, state: 'consumed', consumedByEventId: 'original-row' }],
    });
    await refreshNativePendingInputs(controller.state, emptyHistory, vi.fn(), vi.fn());

    expect(request).toHaveBeenLastCalledWith('chat.history', expect.objectContaining({
      inputRunIds: expect.arrayContaining([firstId, secondId]),
    }));
    await controller.queueMessage('first');
    expect(request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(2);
    expect(controller.hasUnconfirmedQueuedInput()).toBe(true);
    await controller.queueMessage('second');
    expect(request.mock.calls.at(-1)?.[1].idempotencyKey).toBe(secondId);
    expect(controller.hasUnconfirmedQueuedInput()).toBe(false);
  });

  test.each(['input receipt', 'persisted history', 'receipt lookup history', 'live append'])(
    'recovered admission from %s only intercepts retries of its own draft', async evidence => {
      const { controller, request, event } = fixture();
      request.mockRejectedValueOnce(new Error('connection lost'));
      await expect(controller.queueMessage('First draft')).rejects.toThrow();
      const runId = request.mock.calls[0][1].idempotencyKey;
      const message = {
        role: 'user', content: 'First draft',
        __openclaw: { id: 'first-row', seq: 1, idempotencyKey: `${runId}:user` },
      };
      const history = { sessionId: 'native-one', pendingInputs: { total: 0, items: [] } };
      if (evidence === 'input receipt') {
        request.mockResolvedValueOnce({
          sessionId: 'native-one',
          inputReceipts: [{ runId, state: 'consumed', consumedByEventId: 'first-row' }],
        });
        await refreshNativePendingInputs(controller.state, history, vi.fn(), vi.fn());
      } else if (evidence === 'persisted history') {
        await refreshNativePendingInputs(controller.state, { ...history, messages: [message] }, vi.fn(), vi.fn());
      } else if (evidence === 'receipt lookup history') {
        request.mockResolvedValueOnce({ ...history, inputReceipts: [], messages: [message] });
        await refreshNativePendingInputs(controller.state, history, vi.fn(), vi.fn());
      } else {
        event('session.message', { sessionKey, sessionId: 'native-one', message, runActive: true });
      }

      expect(controller.hasUnconfirmedQueuedInput()).toBe(false);
      expect(await controller.matchInputForRecovery('A new draft', [], sessionKey)).toBe(false);
      expect(await controller.matchInputForRecovery('First draft', [], sessionKey)).toBe(true);
      await controller.queueMessage('First draft');
      expect(request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(1);
      expect(controller.matchInputForRecovery('First draft', [], sessionKey)).toBeNull();
    },
  );

  test('does not dispatch after the physical session changes while hashing a draft', async () => {
    const { controller, request } = fixture();
    const sending = controller.queueMessage('first');
    controller.state.currentSessionId = 'different-native-session';

    await expect(sending).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  test('fingerprints the outbound text and included attachment data', async () => {
    const file = { name: 'sample.png', mimeType: 'image/png', base64Data: 'YWJj' };
    const fingerprint = await fingerprintChatInput('Original', [file]);

    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(await fingerprintChatInput('Original', [{ ...file }, { ...file, base64Data: '' }])).toBe(fingerprint);
    expect(await fingerprintChatInput('Original', [{ ...file, base64Data: 'Y2Jh' }])).not.toBe(fingerprint);
    expect(await fingerprintChatInput('Edited', [file])).not.toBe(fingerprint);
  });

  test('an unchanged browser draft retries with the original native input and a different context is a new input', async () => {
    const { controller, request } = fixture();
    const annotation = {
      id: 'annotated-page', modelContext: 'First annotation', title: 'Page',
      displayUrl: 'https://example.test/', markedRegionCount: 1, inspectedElement: false,
      dataUrl: '', fileName: 'page.png', addedAt: 1,
    };
    const draft = 'Describe the page';
    const original = composeBrowserGatewayPrompt(draft, [annotation]);
    const retry = composeBrowserGatewayPrompt(draft, [annotation]);
    const changed = composeBrowserGatewayPrompt(draft, [{ ...annotation, modelContext: 'Second annotation' }]);
    request.mockRejectedValueOnce(new Error('connection lost'));

    expect(retry).not.toBe(original);
    await expect(controller.queueMessage(draft, [], original)).rejects.toThrow();
    await controller.queueMessage(draft, [], changed);
    await controller.queueMessage(draft, [], retry);

    expect(request.mock.calls[1][1]).toMatchObject({ message: changed });
    expect(request.mock.calls[1][1].idempotencyKey).not.toBe(request.mock.calls[0][1].idempotencyKey);
    expect(request.mock.calls[2]).toEqual(request.mock.calls[0]);
  });

  test('a replaced external audio copy keeps the original uncertain draft without blocking edited text', async () => {
    const { controller, request } = fixture();
    const original = 'MEDIA:E:/项目/.audio-attachments-first/录音.mp3';
    const replacement = 'MEDIA:E:/项目/.audio-attachments-replacement/录音.mp3';
    const firstDraft = `Transcribe this recording\n\n${original}`;
    const retryDraft = `Transcribe this recording\n\n${replacement}`;
    request.mockRejectedValueOnce(new Error('connection lost'));
    await expect(controller.queueMessage(firstDraft)).rejects.toThrow();
    const firstRunId = request.mock.calls[0][1].idempotencyKey;

    recordRestagedAudioDirective(replacement, original);
    expect(await fingerprintChatInput(retryDraft, [])).toBe(await fingerprintChatInput(firstDraft, []));
    await expect(controller.queueMessage(retryDraft)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);

    const editedDraft = `Summarize this recording\n\n${replacement}`;
    await controller.queueMessage(editedDraft);
    expect(request).toHaveBeenLastCalledWith('chat.send', expect.objectContaining({ message: editedDraft }));
    expect(request.mock.calls[1][1].idempotencyKey).not.toBe(firstRunId);

    request.mockResolvedValueOnce({
      sessionId: 'native-one', inputReceipts: [{ runId: firstRunId, state: 'pending' }],
    });
    await refreshNativePendingInputs(controller.state, {
      sessionId: 'native-one', pendingInputs: { total: 0, items: [] },
    }, vi.fn(), vi.fn());
    await controller.queueMessage(retryDraft);
    expect(request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(2);
  });

  test.each([false, true])('sends a new identical draft after clearing the previous one (receipt recovered=%s)', async recovered => {
    const { controller, request } = fixture();
    const draft = 'Transcribe\n\nMEDIA:E:/项目/录音.mp3';
    let draftCurrent = true;
    request.mockRejectedValueOnce(new Error('connection lost'));
    await expect(controller.queueMessage(draft, [], undefined, sessionKey, undefined, undefined, undefined, () => draftCurrent)).rejects.toThrow();
    const priorRunId = request.mock.calls[0][1].idempotencyKey;

    if (recovered) {
      request.mockResolvedValueOnce({
        sessionId: 'native-one', inputReceipts: [{ runId: priorRunId, state: 'pending' }],
      });
      await refreshNativePendingInputs(controller.state, {
        sessionId: 'native-one', pendingInputs: { total: 0, items: [] },
      }, vi.fn(), vi.fn());
    }

    draftCurrent = false;
    expect(controller.hasUnconfirmedQueuedInput()).toBe(false);
    await controller.queueMessage(draft);
    const sends = request.mock.calls.filter(([method]) => method === 'chat.send');
    expect(sends).toHaveLength(2);
    expect(sends[1][1].idempotencyKey).not.toBe(priorRunId);
  });

  test('allows a corrected submission after a definitive rejection', async () => {
    const { controller, request } = fixture();
    request.mockRejectedValueOnce(
      Object.assign(new Error('rejected'), { gatewayCode: 'INVALID_REQUEST' }),
    );
    await expect(controller.queueMessage('first')).rejects.toThrow('rejected');
    await controller.queueMessage('changed');
    expect(request.mock.calls[1][1].idempotencyKey).not.toBe(
      request.mock.calls[0][1].idempotencyKey,
    );
  });

  test('rechecks Stop after preparing the input fingerprint and before sending', async () => {
    const { controller, request } = fixture();
    let cancelled = false;
    const sending = controller.queueMessage('next', [], undefined, sessionKey, 'ask', 'native-one', () => {
      if (cancelled) throw new Error('Stopped before dispatch');
    });
    cancelled = true;

    await expect(sending).rejects.toThrow('Stopped before dispatch');
    expect(request).not.toHaveBeenCalled();
    expect(controller.hasUnconfirmedQueuedInput()).toBe(false);
  });

  test('rejects duplicate in-flight sends and does not refresh another selected session', async () => {
    const { controller, request, refresh } = fixture();
    let accept!: (value: unknown) => void;
    let markIssued!: (runId: unknown) => void;
    const issued = new Promise(resolve => { markIssued = resolve; });
    request.mockImplementationOnce((_method, params) =>
      new Promise(resolve => {
        accept = resolve;
        markIssued(params.idempotencyKey);
      }),
    );
    const sending = controller.queueMessage('first');
    const runId = await issued;
    await expect(controller.queueMessage('first')).rejects.toThrow();
    refresh.mockClear();
    controller.state.sessionKey = 'agent:main:justdo:two';
    accept({ runId, status: 'started' });
    await sending;
    expect(refresh).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
    await expect(
      controller.queueMessage('wrong session', [], undefined, sessionKey),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });

  test.each(['disconnected', 'missing-identity', 'storage-error', 'compacting'])(
    'does not send when %s',
    async reason => {
      const { controller, request } = fixture();
      if (reason === 'disconnected') controller.state.connected = false;
      if (reason === 'missing-identity') controller.state.currentSessionId = null;
      if (reason === 'storage-error') controller.state.historyReadFailed = true;
      if (reason === 'compacting') controller.state.compactionInFlight = true;
      await expect(controller.queueMessage('first')).rejects.toThrow();
      expect(request).not.toHaveBeenCalled();
    },
  );

  test('withdraws only a native pending input with exact scoped cancellation', async () => {
    const { controller, request } = fixture();
    request.mockResolvedValueOnce({ inputReceipts: [{ runId: 'queued-one', state: 'pending' }] });
    await refreshNativePendingInputs(
      controller.state,
      {
        pendingInputs: {
          total: 1,
          items: [
            {
              id: 'input-one',
              runId: 'queued-one',
              state: 'queued', queued: true,
              acceptedAt: 1,
              message: { role: 'user', content: 'next' },
            },
          ],
        },
      },
      vi.fn(),
      vi.fn(),
    );
    await controller.withdrawQueuedInput('input-one');
    expect(request).toHaveBeenLastCalledWith('chat.abort', {
      sessionKey,
      runId: 'queued-one',
      discardPendingInput: true,
    });
    expect(controller.state.chatRunId).toBe('justdo-active');
    controller.state.sessionKey = 'agent:main:justdo:two';
    await expect(controller.withdrawQueuedInput('input-one')).rejects.toThrow();
    expect(request.mock.calls.filter(([method]) => method === 'chat.abort')).toHaveLength(1);
  });

  test('queue admission and cancellation events cannot bind over the current provisional turn', async () => {
    const { controller, request, event } = fixture();
    controller.state.chatSending = false;
    controller.state.chatRunId = null;
    await controller.sendMessage('active', [], undefined, { clientTurnId: 'justdo-active' });
    await controller.queueMessage('next');
    const queuedRunId = request.mock.calls.find(([, params]) => params.queueMode)?.[1]
      .idempotencyKey;
    event('agent', {
      sessionKey,
      runId: queuedRunId,
      seq: 1,
      stream: 'lifecycle',
      data: { phase: 'progress', stage: 'queued' },
    });
    event('chat', { sessionKey, runId: queuedRunId, state: 'aborted' });
    expect(controller.state.chatRunId).toBe('justdo-active');
    expect(controller.state.transcript.activeTurn?.runId).toBe('justdo-active');
    expect(controller.state.chatSending).toBe(true);
    event('chat', {
      sessionKey,
      runId: 'justdo-active',
      state: 'final',
      message: { role: 'assistant', content: 'done' },
    });
    event('agent', {
      sessionKey,
      runId: 'native-followup',
      seq: 1,
      stream: 'lifecycle',
      data: { phase: 'start' },
    });
    event('agent', {
      sessionKey,
      runId: 'native-followup',
      seq: 2,
      stream: 'assistant',
      data: { text: 'next response' },
    });
    expect(controller.state.chatRunId).toBe('native-followup');
    expect(controller.state.chatSending).toBe(true);
  });
});
