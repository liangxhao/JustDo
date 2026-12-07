/** @vitest-environment jsdom */

import './justdo-chat';

import { afterEach, expect, test, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import { ChatController } from '../gateway/chat-controller';
import { beginAssistantTurn, createChatTranscriptState } from '../model/chat-transcript-state';
import { advanceRunActivity, createRunActivity } from '../model/turn/run-activity';
import type { JustDoChatElement } from './justdo-chat';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('does not resurrect rendering resources from a pending update after removal', async () => {
  const frame = vi.fn(() => 1);
  const interval = vi.fn(() => 123);
  vi.stubGlobal('requestAnimationFrame', frame);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('setInterval', interval);
  vi.stubGlobal('clearInterval', vi.fn());
  const transcript = createChatTranscriptState('agent:main:lifecycle', 'physical-session');
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.activeTurn = beginAssistantTurn(
    transcript,
    { runId: 'active-run' },
    { now: () => 1, createId: prefix => prefix },
  );
  document.body.append(chat);
  await chat.updateComplete;
  const resources = chat as unknown as {
    richMessageControls: object | null;
    activeTurnClockTimer: unknown;
  };
  expect(resources.richMessageControls).not.toBeNull();
  expect(resources.activeTurnClockTimer).toBe(123);
  frame.mockClear();
  interval.mockClear();
  chat.requestUpdate();
  chat.remove();
  await chat.updateComplete;
  await chat.historyRenderComplete;
  expect(resources.richMessageControls).toBeNull();
  expect(resources.activeTurnClockTimer).toBeNull();
  expect(frame).not.toHaveBeenCalled();
  expect(interval).not.toHaveBeenCalled();
  document.body.append(chat);
  await chat.updateComplete;
  expect(resources.richMessageControls).not.toBeNull();
  expect(interval).toHaveBeenCalledOnce();
});

test('an external open receipt keeps its place in history without driving the live footer', async () => {
  const controller = new ChatController();
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  controller.state.chatMessages = [
    { role: 'user', content: 'First request', timestamp: 1_000 },
    { role: 'assistant', content: 'First reply', timestamp: 2_000 },
    {
      role: 'user', content: 'Second request', timestamp: 3_000,
      __openclaw: { id: 'second-input', seq: 3, idempotencyKey: 'second:user' },
    },
    { role: 'assistant', content: 'Second reply', timestamp: 4_000 },
  ];
  vi.spyOn(controller, 'getLoadedMessages').mockReturnValue(controller.state.chatMessages);
  chat.controller = controller;
  chat.runTimings = [
    { id: 'first', sessionId: 'session', clientTurnId: 'first', state: 'completed', startedAt: 1_000, endedAt: 2_000 },
    { id: 'second', sessionId: 'session', clientTurnId: 'second', state: 'running', startedAt: 3_000 },
  ];
  chat.useOpenRunTimingForActivity = false;
  document.body.append(chat);
  await chat.updateComplete;

  expect(chat.shadowRoot?.querySelector('.chat-group--assistant')).not.toBeNull();
  expect(chat.shadowRoot?.querySelector('.active-turn__footer')).toBeNull();

  chat.useOpenRunTimingForActivity = true;
  await chat.updateComplete;
  expect(chat.shadowRoot?.querySelector('.active-turn__footer')).not.toBeNull();
});

test('shows desktop waiting times only for the verified run and restores its start after reconnect', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(131_000);
  const controller = new ChatController();
  const { state } = controller;
  const sessionKey = 'agent:main:desktop-timing';
  const runId = 'native-run';
  const sessionId = 'physical-session';
  state.sessionKey = sessionKey;
  state.currentSessionId = sessionId;
  state.transcript = createChatTranscriptState(sessionKey, sessionId);
  beginAssistantTurn(state.transcript, { runId, startedAt: 100 }, { now: Date.now, createId: prefix => prefix });
  state.chatRunId = runId;
  state.chatSending = true;
  state.connected = true;
  state.transportStatus = 'connected';
  state.gatewayConnectedAt = 500;
  const waiting = {
    ...createRunActivity(runId, 100),
    stage: 'waiting-model' as const,
    stageChangedAt: 106_000,
  };
  state.runActivity = waiting;
  const executionStart = { runId, nativeSessionId: sessionId, startedAt: 1_000, verifiedAt: 1_200 };
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.controller = controller;
  chat.executionStart = null;
  chat.runTimings = [{
    id: 'receipt', sessionId: 'product-session', clientTurnId: 'input', rootRunId: runId,
    startedAt: 100, state: 'running',
  }];
  document.body.append(chat);
  const expectClocks = async (elapsed?: string, detail?: string) => {
    await chat.updateComplete;
    const root = chat.shadowRoot!;
    expect([...root.querySelectorAll('.chat-working-indicator__elapsed')].map(node => node.textContent))
      .toEqual(elapsed ? [elapsed] : []);
    expect(root.querySelector('.chat-working-indicator__detail')?.textContent).toBe(detail);
    expect(root.querySelector('.active-turn__footer')?.textContent?.trim() ?? '').toBe('');
  };
  const runtimeLabel = (duration: string) =>
    i18nService.t('coworkProgressRunElapsed').replace('{duration}', duration);
  const received = i18nService.t('coworkProgressReceivedChars').replace('{count}', '240');
  const noUpdates = (duration: string) =>
    i18nService.t('coworkProgressNoUpdatesElapsed').replace('{duration}', duration);

  await expectClocks();
  for (const wrongIdentity of [{ runId: 'prior-run' }, { nativeSessionId: 'prior-session' }]) {
    chat.executionStart = { ...executionStart, ...wrongIdentity };
    await expectClocks();
  }

  chat.executionStart = executionStart;
  await expectClocks(runtimeLabel('2m10s'), i18nService.t('coworkProgressWaitElapsed').replace('{duration}', '25s'));
  const response = { modelActivity: true, progress: { kind: 'model-stream', receivedChars: 240 } } as const;
  state.runActivity = advanceRunActivity(waiting, 'responding', { ...response, at: 106_000 }, false);
  chat.requestUpdate();
  await expectClocks(runtimeLabel('2m10s'), `${received} · ${noUpdates('25s')}`);
  state.runActivity = advanceRunActivity(waiting, 'responding', { ...response, at: Date.now() }, false);
  chat.requestUpdate();
  await expectClocks(runtimeLabel('2m10s'), `${received} · ${i18nService.t('coworkProgressUpdatedNow')}`);

  state.connected = false;
  state.transportStatus = 'reconnecting';
  chat.requestUpdate();
  await expectClocks();
  expect(chat.shadowRoot?.querySelector('.chat-working-indicator__label')?.textContent)
    .toBe(i18nService.t('coworkWaitingReconnecting'));

  vi.setSystemTime(196_000);
  state.connected = true;
  state.transportStatus = 'connected';
  state.gatewayConnectedAt = 195_000;
  chat.requestUpdate();
  await expectClocks(undefined, received);
  chat.executionStart = { ...executionStart, verifiedAt: 195_500 };
  await expectClocks(runtimeLabel('3m15s'), received);
  vi.setSystemTime(214_999);
  chat.requestUpdate();
  await expectClocks(runtimeLabel('3m33s'), received);
  vi.setSystemTime(215_000);
  chat.requestUpdate();
  await expectClocks(runtimeLabel('3m34s'), `${received} · ${noUpdates('20s')}`);

  state.runActivity = advanceRunActivity(waiting, 'responding', { ...response, at: Date.now() }, false);
  chat.requestUpdate();
  await expectClocks(runtimeLabel('3m34s'), `${received} · ${i18nService.t('coworkProgressUpdatedNow')}`);
});

test.each([undefined, true, false])('restores one interruption notice and duration with endTurn %j', async endTurn => {
  const controller = new ChatController();
  controller.state.chatMessages = [
    { role: 'user', content: 'Request', __openclaw: { id: 'input', seq: 1, idempotencyKey: 'stopped:user' } },
    ...(endTurn === undefined ? [] : [{
      role: 'assistant', content: 'Partial reply', endTurn, __openclaw: { runId: 'stopped' },
    }]),
  ];
  vi.spyOn(controller, 'getLoadedMessages').mockReturnValue(controller.state.chatMessages);
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.controller = controller;
  chat.runTimings = [{
    id: 'receipt', sessionId: 'session', clientTurnId: 'stopped', state: 'aborted',
    startedAt: 1_000, endedAt: 20_000, executionTiming: { startedAt: 1_000, endedAt: 4_000 },
  }];
  document.body.append(chat);
  await chat.updateComplete;

  expect(chat.shadowRoot?.querySelectorAll('.process-terminal--aborted')).toHaveLength(1);
  expect(chat.shadowRoot?.textContent?.match(/Stopped after 3s/g)).toHaveLength(1);
  if (endTurn !== undefined) {
    expect(chat.shadowRoot?.querySelector('.chat-group--assistant .chat-bubble__text')?.textContent)
      .toContain('Partial reply');
  }
});

test('resubscribes to the existing controller when the same element reconnects', async () => {
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const controller = new ChatController();
  const subscribe = vi.spyOn(controller, 'subscribe');
  const onStream = vi.spyOn(controller, 'onStream');
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.controller = controller;
  document.body.append(chat);
  await chat.updateComplete;
  expect(subscribe).toHaveBeenCalledOnce();
  expect(onStream).toHaveBeenCalledOnce();
  chat.remove();
  chat.requestUpdate();
  await chat.updateComplete;
  document.body.append(chat);
  await chat.updateComplete;
  expect(subscribe).toHaveBeenCalledTimes(2);
  expect(onStream).toHaveBeenCalledTimes(2);
  chat.remove();
  controller.disconnect();
});
