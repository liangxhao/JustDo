/** @vitest-environment jsdom */

import './justdo-chat';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ChatScrollController } from '../controllers/chat-scroll-controller';
import { ChatController } from '../gateway/chat-controller';
import { beginAssistantTurn, createChatTranscriptState } from '../model/chat-transcript-state';
import type { GatewayMessage } from '../types';
import type { JustDoChatElement } from './justdo-chat';

const controllers: ChatController[] = [];
const sessionKey = 'agent:main:history-scroll';
const sessionId = 'history-scroll-session';

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});

afterEach(() => {
  document.body.replaceChildren();
  for (const controller of controllers.splice(0)) controller.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function controlFrames() {
  let nextId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.mocked(window.requestAnimationFrame).mockImplementation(callback => {
    nextId += 1;
    frames.set(nextId, callback);
    return nextId;
  });
  vi.mocked(window.cancelAnimationFrame).mockImplementation(id => { frames.delete(id); });
  return () => {
    const snapshot = [...frames.values()];
    frames.clear();
    snapshot.forEach(callback => callback(0));
  };
}

function setup({ deferOlderPage = false, unresolvedTools = false } = {}) {
  const messages: GatewayMessage[] = Array.from({ length: 1_000 }, (_, index) => ({
    role: 'assistant',
    content: index === 999 ? 'The actual final answer' : unresolvedTools
      ? [{ type: 'toolCall', id: `yield-${index}`, name: 'sessions_yield' }]
      : `Intermediate commentary ${index}`,
    timestamp: index + 1,
    __openclaw: { id: `entry-${index}`, seq: index + 1 },
  }));
  let releaseOlderPage: (() => void) | null = null;
  const request = vi.fn(async (_method: string, params: { offset?: number; limit: number }) => {
    const end = messages.length - (params.offset ?? 0);
    const start = Math.max(0, end - params.limit);
    const page = {
      messages: messages.slice(start, end),
      sessionId,
      hasMore: start > 0,
      nextOffset: messages.length - start,
      sessionInfo: {
        sessionId,
        activeLeafEntryId: 'entry-999',
        hasActiveRun: false,
        activeRunIds: [],
      },
    };
    if (deferOlderPage && (params.offset ?? 0) > 0) {
      return new Promise<typeof page>(resolve => {
        releaseOlderPage = () => resolve(page);
      });
    }
    return page;
  });
  const controller = new ChatController();
  controllers.push(controller);
  controller.state.sessionKey = sessionKey;
  controller.state.connected = true;
  controller.state.client = { generation: 1, stop() {}, request } as never;
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.controller = controller;
  return {
    controller,
    chat,
    request,
    releaseOlderPage() {
      if (!releaseOlderPage) throw new Error('No older history request is waiting');
      releaseOlderPage();
      releaseOlderPage = null;
    },
  };
}

test('updates the minimap for mounted history without rendering the message timeline', async () => {
  const runFrame = controlFrames();
  const { chat, controller } = setup();
  const messages: GatewayMessage[] = Array.from({ length: 500 }, (_, index) => ({
    role: 'user',
    content: `Question ${index + 1}`,
    __openclaw: { id: `question-${index + 1}` },
  }));
  vi.spyOn(controller, 'getLoadedMessages').mockReturnValue(messages);
  Object.defineProperty(chat, 'clientHeight', { value: 600 });
  document.body.append(chat);
  await chat.updateComplete;
  runFrame();
  await chat.updateComplete;

  const root = chat.shadowRoot!;
  const anchors = [...root.querySelectorAll<HTMLElement>('[data-minimap-anchor]')];
  expect(anchors.length).toBeGreaterThan(2);
  expect(anchors.length).toBeLessThan(messages.length);
  Object.defineProperty(chat, 'scrollHeight', { value: 10_000 });
  let visibleIndex = 0;
  anchors.forEach((anchor, index) => {
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, (index - visibleIndex) * 128, 400, 128),
    );
  });
  const render = vi.spyOn(chat as unknown as { render(): unknown }, 'render');
  const activeLabel = () => root.querySelector('.chat-minimap [aria-current]')?.getAttribute('aria-label');

  chat.dispatchEvent(new Event('scroll'));
  runFrame();
  await chat.updateComplete;
  expect(anchors[0].textContent?.trim().split('\n')[0]).toBe(activeLabel());

  visibleIndex = 1;
  chat.dispatchEvent(new Event('scroll'));
  runFrame();
  await chat.updateComplete;
  expect(anchors[1].textContent?.trim().split('\n')[0]).toBe(activeLabel());
  expect(root.querySelectorAll('.chat-minimap__item')).toHaveLength(250);
  const activeButton = root.querySelector<HTMLButtonElement>('.chat-minimap [aria-current]')!;
  activeButton.focus();
  expect(root.querySelector('.chat-minimap__preview')?.textContent).toContain(activeLabel());
  activeButton.blur();
  expect(root.querySelector('.chat-minimap__preview')).toBeNull();
  expect(render).not.toHaveBeenCalled();
});

test('keeps the minimap in sync after standalone chat switches to streaming', async () => {
  const runFrame = controlFrames();
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.messages = ['First', 'Second', 'Third'].flatMap((content, index) => [
    { role: 'user', content, timestamp: index * 2 + 1 },
    { role: 'assistant', content: `Reply to ${content}`, timestamp: index * 2 + 2 },
  ]);
  Object.defineProperty(chat, 'clientHeight', { value: 240 });
  document.body.append(chat);
  await chat.updateComplete;
  runFrame();

  chat.stream = 'In progress';
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  const groups = [...root.querySelectorAll<HTMLElement>('.chat-container .chat-group--user')];
  expect(groups).toHaveLength(3);
  let visibleIndex = 0;
  groups.forEach((group, index) => {
    vi.spyOn(group, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, (index - visibleIndex) * 128, 400, 128),
    );
  });
  Object.defineProperty(chat, 'scrollHeight', { value: 600 });
  runFrame();
  const activeLabel = () => root.querySelector('.chat-minimap [aria-current]')?.getAttribute('aria-label');
  expect(activeLabel()).toBe('First');

  visibleIndex = 1;
  chat.dispatchEvent(new Event('scroll'));
  runFrame();
  expect(activeLabel()).toBe('Second');
});

test('refreshes a focused minimap preview and clears it on session replacement', async () => {
  const runFrame = controlFrames();
  const { chat, controller, request } = setup();
  const history: GatewayMessage[] = [
    { role: 'user', content: 'First question', __openclaw: { id: 'first', seq: 1 } },
    { role: 'user', content: 'Second question', __openclaw: { id: 'second', seq: 2 } },
    { role: 'assistant', content: 'Original answer', __openclaw: { id: 'answer', seq: 3 } },
  ];
  const page = (messages: GatewayMessage[], activeLeafEntryId: string) => ({
    messages, sessionId, hasMore: false, nextOffset: messages.length,
    sessionInfo: { sessionId, activeLeafEntryId, hasActiveRun: false, activeRunIds: [] },
  });
  request.mockResolvedValue(page(history, 'answer'));
  expect(await controller.loadHistory()).toBe(true);
  document.body.append(chat);
  await chat.updateComplete;

  const root = chat.shadowRoot!;
  const preview = () => root.querySelector('.chat-minimap__preview');
  const second = root.querySelector<HTMLButtonElement>('.chat-minimap [aria-label="Second question"]')!;
  second.focus();
  expect(preview()?.textContent).toContain('Original answer');

  request.mockResolvedValue(page([
    history[0],
    history[1],
    { ...history[2], content: 'Refreshed answer' },
    { role: 'user', content: 'Third question', __openclaw: { id: 'third', seq: 4 } },
  ], 'third'));
  expect(await controller.loadHistory()).toBe(true);
  await chat.historyRenderComplete;
  expect(root.querySelector('[data-entry-id="answer"]')?.textContent).toContain('Refreshed answer');
  expect(root.querySelector('.chat-minimap [aria-label="Third question"]')).not.toBeNull();
  expect(root.activeElement).toBe(second);
  expect(preview()?.textContent).toContain('Refreshed answer');

  const replacement = setup();
  replacement.controller.state.sessionKey = 'agent:main:forked-history-scroll';
  replacement.request.mockResolvedValue(page([
    history[0], history[1], { ...history[2], content: 'Answer in a different session' },
  ], 'answer'));
  expect(await replacement.controller.loadHistory()).toBe(true);
  runFrame();
  chat.dispatchEvent(new Event('scroll'));
  chat.controller = replacement.controller;
  await chat.historyRenderComplete;

  const queryAnchors = vi.spyOn(root, 'querySelectorAll');
  runFrame();
  expect(queryAnchors.mock.calls.filter(([selector]) => selector === '[data-minimap-anchor]')).toHaveLength(1);
  expect(root.querySelector('[data-entry-id="answer"]')?.textContent).toContain('Answer in a different session');
  expect(root.querySelector('.chat-minimap [aria-label="Third question"]')).toBeNull();
  expect(preview()).toBeNull();
});

test('keeps a long folded turn and its true final answer stable across native history pages', async () => {
  const { controller, chat, request } = setup();
  await controller.loadHistory();
  document.body.append(chat);
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  const final = root.querySelector<HTMLElement>('[data-entry-id="entry-999"]')!;
  const process = root.querySelector<HTMLDetailsElement>('.completed-process')!;
  const processKey = process.dataset.completedProcessKey;
  expect(final.textContent).toContain('The actual final answer');
  expect(process.open).toBe(false);

  for (const loadedCount of [500, 750, 1_000]) {
    expect(await controller.loadOlderHistory()).toBe(true);
    await chat.updateComplete;
    await chat.historyRenderComplete;

    expect(controller.state.loadedMessageCount).toBe(loadedCount);
    expect(root.querySelector('[data-entry-id="entry-999"]')).toBe(final);
    expect(root.querySelector('.completed-process')).toBe(process);
    expect(process.dataset.completedProcessKey).toBe(processKey);
    expect(root.querySelector('[data-entry-id="entry-935"]')).toBeNull();
    expect(root.querySelectorAll('.chat-container > [data-history-key]')).toHaveLength(2);
    expect(process.querySelector('.completed-process__items [data-entry-id]')).toBeNull();
    expect(root.querySelectorAll('[data-entry-id]')).toHaveLength(1);
  }

  expect(controller.getLoadedMessages()).toHaveLength(1_000);
  expect(controller.state.historyHasMore).toBe(false);
  expect(request.mock.calls.filter(([method]) => method === 'chat.history')).toHaveLength(4);
  expect(request.mock.calls.every(([, params]) => params.limit === 250)).toBe(true);
});

test('mounts the next exact answer when the first visible live answer has no history replacement', async () => {
  const runId = 'run-with-two-answers';
  const controller = new ChatController();
  controllers.push(controller);
  controller.state.sessionKey = sessionKey;
  controller.state.currentSessionId = sessionId;
  controller.state.transcript = createChatTranscriptState(sessionKey, sessionId);
  const turn = beginAssistantTurn(controller.state.transcript, { runId, sessionId, startedAt: 1 }, {
    now: () => 1, createId: prefix => `${prefix}-two-answers`,
  });
  for (const [index, id] of ['withdrawn', 'answer'].entries()) {
    turn.items.push({
      id, runId, type: 'content', status: 'streaming', text: `Live ${id}`, sourceMode: 'delta',
      assistantTextScopeId: `scope-${id}`, firstSeq: index + 1, lastSeq: index + 1, startedAt: 1, updatedAt: 1,
    });
  }
  controller.state.chatSending = true;
  const input: GatewayMessage = { role: 'user', content: 'Work', __openclaw: { id: 'input', runId } };
  let messages = [input];
  vi.spyOn(controller, 'getLoadedMessages').mockImplementation(() => messages);
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.controller = controller;
  document.body.append(chat);
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  const reading = ['withdrawn', 'answer'].map(displayKey => ({
    displayKey, key: root.querySelector<HTMLElement>(`[data-group-key="${displayKey}"]`)!.dataset.readingAnchor!,
  }));
  vi.spyOn(ChatScrollController.prototype, 'liveReadingAnchors', 'get').mockReturnValue(reading);

  messages = [input, ...Array.from({ length: 40 }, (_, index): GatewayMessage => ({
    role: 'user', content: `Late input ${index}`, __openclaw: { id: `late-${index}` },
  })), {
    role: 'assistant', content: 'Durable answer', runId, __openclaw: { id: 'final-answer', runId },
    openclawDelivery: { messageScopeId: 'scope-answer' },
  }];
  controller.state.transcript.activeTurn = null;
  controller.state.chatSending = false;
  chat.requestUpdate();
  await chat.updateComplete;

  expect(root.querySelector('[data-entry-id="final-answer"]')?.textContent).toContain('Durable answer');
  expect(root.querySelector('[data-entry-id="late-39"]')).toBeNull();
});

test('retains expanded unresolved tool history across native page prepends', async () => {
  const { controller, chat } = setup({ unresolvedTools: true });
  await controller.loadHistory();
  document.body.append(chat);
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  const final = root.querySelector('[data-entry-id="entry-999"]')!;
  const process = root.querySelector<HTMLDetailsElement>('.completed-process')!;
  process.querySelector<HTMLElement>('summary')!.click();
  await chat.updateComplete;
  const inner = process.querySelector<HTMLElement>('[data-process-summary-key]')!;
  inner.click();
  await chat.updateComplete;
  const innerDetails = inner.closest<HTMLDetailsElement>('details')!;
  const processKey = process.dataset.completedProcessKey;
  const summaryKey = inner.dataset.processSummaryKey;
  expect(final.textContent).toContain('The actual final answer');
  expect(process.open).toBe(true);
  expect(innerDetails.open).toBe(true);

  for (const loadedCount of [500, 750, 1_000]) {
    expect(await controller.loadOlderHistory()).toBe(true);
    await chat.updateComplete;
    await chat.historyRenderComplete;

    expect(controller.state.loadedMessageCount).toBe(loadedCount);
    expect(root.querySelector('.completed-process')).toBe(process);
    expect(process.dataset.completedProcessKey).toBe(processKey);
    expect(process.querySelector('[data-process-summary-key]')).toBe(inner);
    expect(inner.dataset.processSummaryKey).toBe(summaryKey);
    expect(process.open).toBe(true);
    expect(innerDetails.open).toBe(true);
    expect(root.querySelector('[data-entry-id="entry-999"]')).toBe(final);
    expect(root.querySelectorAll('.process-summary__item').length).toBeGreaterThan(0);
    expect(root.querySelectorAll('.process-summary__item').length).toBeLessThanOrEqual(250);
  }
});

test('preserves the paused reading position when wheel input fetches a short folded page', async () => {
  const { controller, chat, releaseOlderPage } = setup({ deferOlderPage: true });
  let scrollTop = 0;
  Object.defineProperties(chat, {
    clientHeight: { value: 600 },
    scrollHeight: { value: 800 },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, 200));
      },
    },
  });
  chat.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
  await controller.loadHistory();
  document.body.append(chat);
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  const final = root.querySelector<HTMLElement>('[data-entry-id="entry-999"]')!;
  const process = root.querySelector<HTMLDetailsElement>('.completed-process')!;
  const loadingStatus = root.querySelector<HTMLElement>('.history-page-loading[role="status"]')!;
  process.getBoundingClientRect = () => new DOMRect(0, -scrollTop, 800, 40);
  final.getBoundingClientRect = () => new DOMRect(0, 40 - scrollTop, 800, 760);

  // The native history is long, but the collapsed presentation is only two rows.
  expect(scrollTop).toBe(200);
  expect(loadingStatus.textContent?.trim()).toBe('');
  chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
  await chat.updateComplete;
  expect(loadingStatus.textContent).toContain('正在加载更早的消息…');
  expect(final.isConnected).toBe(true);
  expect(scrollTop).toBe(200);

  // Model the browser applying the user's continued wheel movement during I/O.
  scrollTop = 160;
  chat.dispatchEvent(new Event('scroll'));
  const readingOffset = final.getBoundingClientRect().top;
  releaseOlderPage();
  await vi.waitFor(() => expect(controller.state.loadedMessageCount).toBe(500));
  await chat.updateComplete;
  await chat.historyRenderComplete;

  expect(controller.state.historyHasMore).toBe(true);
  expect(loadingStatus.textContent).toContain('已加载一批更早的消息');
  expect(loadingStatus.querySelector('.history-page-loading__spinner')).toBeNull();
  expect(root.querySelector('[data-entry-id="entry-999"]')).toBe(final);
  expect(root.querySelector('.completed-process')).toBe(process);
  expect(scrollTop).toBe(160);
  expect(final.getBoundingClientRect().top).toBe(readingOffset);
});

test.each(['request failure', 'repeated cursor', 'backward cursor', 'different physical session'])(
  'explains an older page %s and keeps scrolling as the way to request the same cursor',
  async failure => {
    const { controller, chat, request } = setup();
    await controller.loadHistory();
    const recent = controller.state.chatMessages.at(-1) as GatewayMessage;
    const duplicatePage = {
      sessionId, messages: [recent], hasMore: true, nextOffset: 250,
      sessionInfo: { sessionId, activeLeafEntryId: 'entry-999', hasActiveRun: false, activeRunIds: [] },
    };
    if (failure === 'request failure') {
      request.mockRejectedValueOnce(new Error('Page unavailable'));
    } else {
      const responseSessionId = failure === 'different physical session' ? 'other-history-session' : sessionId;
      const nextOffset = failure === 'backward cursor' ? 125 : failure === 'repeated cursor' ? 250 : 500;
      request.mockResolvedValueOnce({
        ...duplicatePage,
        messages: [{ role: 'user', content: 'Inadmissible page', __openclaw: { id: 'inadmissible-entry' } }],
        sessionId: responseSessionId,
        sessionInfo: { ...duplicatePage.sessionInfo, sessionId: responseSessionId },
        nextOffset,
      });
    }
    document.body.append(chat);
    await chat.updateComplete;
    const root = chat.shadowRoot!;
    const status = root.querySelector<HTMLElement>('.history-page-loading')!;
    const final = root.querySelector('[data-entry-id="entry-999"]');
    const wheelUp = () => chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));

    wheelUp();
    await vi.waitFor(() => expect(status.textContent).toContain('未能加载更早的消息'));
    expect(status.querySelector('button')).toBeNull();
    expect(controller.getLoadedMessages()).toHaveLength(250);
    expect(request.mock.calls.filter(([, params]) => params.offset).map(([, params]) => params.offset)).toEqual([250]);

    request.mockResolvedValueOnce({ ...duplicatePage, hasMore: false });
    wheelUp();
    await vi.waitFor(() => expect(status.textContent?.trim()).toBe(''));
    wheelUp();
    await chat.updateComplete;
    expect(request.mock.calls.filter(([, params]) => params.offset).map(([, params]) => params.offset)).toEqual([250, 250]);
    expect(root.querySelector('[data-entry-id="entry-999"]')).toBe(final);
  },
);

test.each([
  { hasMore: false, input: 'wheel' },
  { hasMore: true, input: 'wheel' },
  { hasMore: true, input: 'keyboard' },
])('explains an empty first page with earlier records available = $hasMore ($input)', async ({ hasMore, input }) => {
  const { controller, chat, request } = setup();
  request.mockResolvedValueOnce({
    sessionId, messages: [], hasMore, nextOffset: 250,
    sessionInfo: { sessionId, activeLeafEntryId: 'entry-999', hasActiveRun: false, activeRunIds: [] },
  });
  chat.showHistoryEmptyState = true;
  await controller.loadHistory();
  document.body.append(chat);
  await chat.updateComplete;

  const root = chat.shadowRoot!;
  const empty = root.querySelector('.history-empty')!;
  expect(empty.textContent).toContain(hasMore ? '向上滚动可加载更早的记录' : '这段对话暂无消息');
  expect(request.mock.calls.filter(([method]) => method === 'chat.history')).toHaveLength(1);
  expect(empty.querySelector('button')).toBeNull();
  if (input === 'keyboard') {
    expect(chat.tabIndex).toBe(0);
    chat.focus();
    expect(document.activeElement).toBe(chat);
    chat.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp' }));
  } else {
    chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
  }
  if (hasMore) {
    await vi.waitFor(() => expect(controller.getLoadedMessages()).toHaveLength(250));
    await chat.updateComplete;
    expect(root.querySelector('.history-empty')).toBeNull();
  } else {
    await chat.updateComplete;
  }
  expect(request.mock.calls.filter(([method]) => method === 'chat.history')).toHaveLength(hasMore ? 2 : 1);
});

test.each([
  'reselecting the same session',
  'switching away and back',
])('lets a new wheel request proceed after %s with the old page pending', async selection => {
  const { controller, chat, request } = setup();
  const read = request.getMockImplementation()!;
  type Page = Awaited<ReturnType<typeof read>>;
  const previous = Promise.withResolvers<Page>();
  const current = Promise.withResolvers<Page>();
  const returningTail = Promise.withResolvers<Page>();
  let delayTail = false;
  let olderRequests = 0;
  request.mockImplementation((method, params) => {
    if (method !== 'chat.history') return read(method, params);
    if (params.offset === undefined) return delayTail ? returningTail.promise : read(method, params);
    olderRequests += 1;
    return olderRequests === 1 ? previous.promise : current.promise;
  });
  await controller.loadHistory();
  document.body.append(chat);
  await chat.updateComplete;
  const status = chat.shadowRoot!.querySelector<HTMLElement>('.history-page-loading')!;
  const wheelUp = () => chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));

  wheelUp();
  await chat.updateComplete;
  expect(status.textContent).toContain('正在加载更早的消息');
  if (selection === 'switching away and back') await controller.switchSession('agent:main:another-history');
  delayTail = true;
  const returning = controller.switchSession(sessionKey);
  await chat.updateComplete;
  wheelUp();
  await chat.updateComplete;
  expect(olderRequests).toBe(1);

  returningTail.resolve(await read('chat.history', { limit: 250 }));
  await returning;
  await chat.updateComplete;
  wheelUp();
  await chat.updateComplete;
  expect(olderRequests).toBe(2);
  expect(status.textContent).toContain('正在加载更早的消息');

  previous.reject(new Error('The prior page is no longer available'));
  await previous.promise.catch(() => {});
  await chat.updateComplete;
  expect(status.textContent).toContain('正在加载更早的消息');

  current.resolve(await read('chat.history', { offset: 250, limit: 250 }));
  await vi.waitFor(() => expect(status.textContent).toContain('已加载一批更早的消息'));
  expect(controller.getLoadedMessages()).toHaveLength(500);
});

test('replaces the previous transcript on session switch even while its scrollbar is held', async () => {
  const { controller, chat, request } = setup();
  await controller.loadHistory();
  Object.defineProperties(chat, {
    clientWidth: { value: 400 }, clientHeight: { value: 300 },
    offsetWidth: { value: 412 }, scrollHeight: { value: 1_200 },
  });
  vi.spyOn(chat, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 412, 300));
  document.body.append(chat);
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  const firstAnswer = () => root.querySelector('[data-entry-id="entry-999"]');
  expect(firstAnswer()?.textContent).toContain('The actual final answer');

  const render = vi.spyOn(chat, 'render');
  chat.dispatchEvent(Object.assign(
    new MouseEvent('pointerdown', { clientX: 406, clientY: 100 }), { pointerId: 1 },
  ));
  chat.assistantName = 'Updated assistant';
  await chat.updateComplete;
  expect(render).not.toHaveBeenCalled();

  const read = request.getMockImplementation()!;
  const nextPage = Promise.withResolvers<Awaited<ReturnType<typeof read>>>();
  request.mockImplementation((method, params) => method === 'chat.history' ? nextPage.promise : read(method, params));
  const switching = controller.switchSession('agent:main:another-history');
  await chat.updateComplete;
  expect(firstAnswer()).toBeNull();

  nextPage.resolve({
    sessionId: 'other-native-session',
    messages: [{ role: 'assistant', content: 'Answer from the second session', timestamp: 1,
      __openclaw: { id: 'other-entry', seq: 1 } }],
    hasMore: false,
    nextOffset: 1,
    sessionInfo: { sessionId: 'other-native-session', activeLeafEntryId: 'other-entry', hasActiveRun: false, activeRunIds: [] },
  });
  await switching;
  await chat.updateComplete;
  expect(root.querySelector('[data-entry-id="other-entry"]')?.textContent).toContain('Answer from the second session');
  expect(firstAnswer()).toBeNull();
});

test('clears the older page indicator without an error when a newer history snapshot supersedes it', async () => {
  const { controller, chat, releaseOlderPage } = setup({ deferOlderPage: true });
  await controller.loadHistory();
  document.body.append(chat);
  await chat.updateComplete;
  const status = chat.shadowRoot!.querySelector<HTMLElement>('.history-page-loading')!;

  chat.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
  await chat.updateComplete;
  expect(status.textContent).toContain('正在加载更早的消息');
  expect(await controller.loadHistory()).toBe(true);
  releaseOlderPage();

  await vi.waitFor(() => expect(status.textContent?.trim()).toBe(''));
  expect(controller.getLoadedMessages()).toHaveLength(250);
  expect(controller.state.historyNextCursor).toBe('offset:250');
});

test('searches a loaded offscreen entry inside a long folded turn without mounting its whole body', async () => {
  const { controller, chat, request } = setup();
  await controller.loadHistory();
  while (controller.state.historyHasMore) await controller.loadOlderHistory();
  document.body.append(chat);
  await chat.updateComplete;
  const root = chat.shadowRoot!;
  expect(root.querySelector('[data-entry-id="entry-100"]')).toBeNull();
  const initialRequests = request.mock.calls.length;
  const navigate = vi.spyOn(ChatScrollController.prototype, 'navigateToElement')
    .mockImplementation(() => undefined);

  chat.searchQuery = 'Intermediate commentary 100';
  await chat.updateComplete;
  expect(chat.getSearchMatchCount()).toBe(1);
  expect(root.querySelector('[data-entry-id="entry-100"]')).toBeNull();
  expect(chat.navigateSearch(1)).toEqual({ index: 0, total: 1 });

  const target = root.querySelector<HTMLElement>('[data-entry-id="entry-100"]')!;
  expect(target).not.toBeNull();
  expect(target.closest<HTMLDetailsElement>('.completed-process')?.open).toBe(true);
  expect(target.querySelector('.chat-search-mark')?.textContent).toBe('Intermediate commentary 100');
  expect(root.querySelectorAll('[data-entry-id]').length).toBeLessThanOrEqual(251);
  expect(request).toHaveBeenCalledTimes(initialRequests);
  expect(navigate).toHaveBeenCalled();
});

test('finds and navigates folded followup output after the previous live response', async () => {
  const runId = 'previous-run';
  const commentary = Array.from({ length: 500 }, (_, index): GatewayMessage => ({
    role: 'assistant',
    content: `Queued commentary ${index}`,
    __openclaw: { id: `followup-commentary-${index}`, seq: index + 3 },
  }));
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.messages = [
    { role: 'user', content: 'First request', __openclaw: { id: 'first-user', seq: 1, runId } },
    { role: 'user', content: 'Queued request',
      __openclaw: { id: 'followup-user', seq: 2, idempotencyKey: 'justdo-queue-next:user' } },
    ...commentary,
    { role: 'assistant', content: 'Next final response',
      __openclaw: { id: 'followup-reply', seq: 503, runId: 'next-run' } },
    { role: 'user', content: 'Later request', __openclaw: { id: 'later-user', seq: 504 } },
  ];
  chat.activeTurn = beginAssistantTurn(createChatTranscriptState(sessionKey, sessionId), { runId }, {
    now: () => 1_000,
    createId: prefix => `${prefix}-live`,
  });
  chat.activeTurn.items.push({
    id: 'live-content', runId, type: 'content', status: 'streaming', text: 'Previous live response',
    sourceMode: 'snapshot', firstSeq: 1, lastSeq: 1, startedAt: 1_000, updatedAt: 1_000,
  });
  chat.isStreaming = true;
  chat.searchQuery = 'Queued commentary 100';
  document.body.append(chat);
  await chat.updateComplete;
  const navigate = vi.spyOn(ChatScrollController.prototype, 'navigateToElement')
    .mockImplementation(() => undefined);

  const text = chat.shadowRoot!.textContent!;
  expect(text).toContain('Previous live response');
  expect(text.indexOf('Queued request')).toBeGreaterThan(text.indexOf('Previous live response'));
  expect(chat.shadowRoot?.querySelector('[data-entry-id="followup-commentary-100"]')).toBeNull();
  expect(chat.getSearchMatchCount()).toBe(1);
  expect(chat.navigateSearch(1)).toEqual({ index: 0, total: 1 });
  expect(chat.shadowRoot?.querySelector('[data-entry-id="followup-commentary-100"] .chat-search-mark')?.textContent)
    .toBe('Queued commentary 100');
  expect(navigate).toHaveBeenCalled();
});

test('navigates each search occurrence across Markdown text nodes and preserves its formatting', async () => {
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.messages = [{
    role: 'assistant',
    content: 'one **needle** one needle',
    __openclaw: { id: 'markdown-search' },
  }];
  document.body.append(chat);
  await chat.updateComplete;
  vi.spyOn(ChatScrollController.prototype, 'navigateToElement')
    .mockImplementation(() => undefined);
  chat.searchQuery = 'one needle';
  await chat.updateComplete;
  expect(chat.getSearchMatchCount()).toBe(2);
  const root = chat.shadowRoot!;
  const paragraph = root.querySelector<HTMLElement>('.markdown-content p')!;
  const highlightedOffset = () => {
    const marks = [...paragraph.querySelectorAll<HTMLElement>('.chat-search-mark')];
    expect(marks.map(mark => mark.textContent).join('')).toBe('one needle');
    const before = document.createRange();
    before.selectNodeContents(paragraph);
    before.setEndBefore(marks[0]);
    return before.toString().length;
  };

  expect(chat.navigateSearch(1)).toEqual({ index: 0, total: 2 });
  expect(highlightedOffset()).toBe(0);
  expect(paragraph.querySelector('strong')?.textContent).toBe('needle');
  expect(chat.navigateSearch(1)).toEqual({ index: 1, total: 2 });
  expect(highlightedOffset()).toBe(11);
  expect(paragraph.querySelector('strong')?.textContent).toBe('needle');
  expect(chat.navigateSearch(1)).toEqual({ index: 0, total: 2 });
  expect(highlightedOffset()).toBe(0);
});

test('restores an evicted process choice after another offscreen process is opened', async () => {
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.messages = Array.from({ length: 150 }, (_, index): GatewayMessage[] => [
    { role: 'user', content: `Question ${index}`, __openclaw: { id: `user-${index}` } },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: `Reasoning ${index}` },
        { type: 'text', text: `Commentary ${index}` },
      ],
      __openclaw: { id: `process-${index}` },
    },
    { role: 'assistant', content: `Final ${index}`, __openclaw: { id: `final-${index}` } },
  ]).flat();
  document.body.append(chat);
  await chat.updateComplete;
  vi.spyOn(ChatScrollController.prototype, 'navigateToElement')
    .mockImplementation(() => undefined);
  const root = chat.shadowRoot!;
  const processFor = (index: number) => root
    .querySelector<HTMLElement>(`[data-entry-id="final-${index}"]`)!
    .closest('.history-viewport-row')!
    .previousElementSibling!
    .querySelector<HTMLDetailsElement>('.completed-process')!;

  expect(chat.revealMessage('user-0')).toBe(true);
  await chat.updateComplete;
  const original = processFor(0);
  original.querySelector<HTMLElement>('summary')!.click();
  await chat.updateComplete;
  const inner = original.querySelector<HTMLElement>('[data-process-summary-key]')!;
  inner.click();
  await chat.updateComplete;
  expect(inner.closest<HTMLDetailsElement>('details')!.open).toBe(true);
  const processKey = original.dataset.completedProcessKey;
  const summaryKey = inner.dataset.processSummaryKey;

  expect(chat.revealMessage('user-100')).toBe(true);
  await chat.updateComplete;
  expect(original.isConnected).toBe(false);
  const other = processFor(100);
  other.querySelector<HTMLElement>('summary')!.click();
  await chat.updateComplete;
  const otherInner = other.querySelector<HTMLElement>('[data-process-summary-key]')!;
  otherInner.click();
  await chat.updateComplete;
  expect(otherInner.closest<HTMLDetailsElement>('details')!.open).toBe(true);

  expect(chat.revealMessage('user-0')).toBe(true);
  await chat.updateComplete;
  const returned = processFor(0);
  const returnedInner = returned.querySelector<HTMLElement>('[data-process-summary-key]')!;
  expect(returned.dataset.completedProcessKey).toBe(processKey);
  expect(returned).not.toBe(original);
  expect(returned.open).toBe(true);
  expect(returnedInner.dataset.processSummaryKey).toBe(summaryKey);
  expect(returnedInner.closest<HTMLDetailsElement>('details')!.open).toBe(true);
});
