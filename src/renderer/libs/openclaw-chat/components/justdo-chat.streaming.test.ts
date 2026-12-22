/** @vitest-environment jsdom */

import './justdo-chat';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { ChatController } from '@/libs/openclaw-chat/gateway/chat-controller';
import type { GatewayClient } from '@/libs/openclaw-chat/gateway/client';
import type { AcpRunProgressSnapshot } from '@/libs/openclaw-chat/gateway/execution/acp-run-progress';
import { refreshNativePendingInputs } from '@/libs/openclaw-chat/gateway/input/chat-pending-inputs';
import {
  beginAssistantTurn,
  createChatTranscriptState,
} from '@/libs/openclaw-chat/model/chat-transcript-state';
import { i18nService } from '@/services/i18n';

import { ChatScrollController } from '../controllers/chat-scroll-controller';
import type { JustDoChatElement } from './justdo-chat';
import { materializeDisclosureContents } from './timeline/disclosure-content';
import type { ToolOutput } from './tools/tool-output';

type TestGatewayEvent = { event: string; payload: unknown };

const ACP_READ_CALL = 'acp-tool:39e96982-12f5-46ec-ae89-76597e68c36e:2';

const controllers: ChatController[] = [];

function gatewayEventHandler(controller: ChatController): (event: TestGatewayEvent) => void {
  return (
    controller as unknown as {
      handleEvent(event: TestGatewayEvent): void;
    }
  ).handleEvent.bind(controller);
}

function notifyController(controller: ChatController): void {
  (
    controller as unknown as {
      notify(): void;
    }
  ).notify();
}

function createAnimationFrameHarness(): {
  drain: (chat: JustDoChatElement, afterFrame?: () => void) => Promise<void>;
  runNext: (chat: JustDoChatElement, timestamp?: number) => Promise<void>;
} {
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));

  const runNext = async (chat: JustDoChatElement, timestamp = performance.now()): Promise<void> => {
    const next = callbacks.entries().next().value as [number, FrameRequestCallback] | undefined;
    expect(next).toBeDefined();
    if (!next) return;
    callbacks.delete(next[0]);
    next[1](timestamp);
    await chat.updateComplete;
  };

  return {
    runNext,
    drain: async (chat, afterFrame) => {
      for (let count = 0; callbacks.size > 0 && count < 100; count += 1) {
        await runNext(chat);
        afterFrame?.();
      }
      expect(callbacks.size).toBe(0);
    },
  };
}

function assistantText(chat: JustDoChatElement): string {
  return (
    chat.shadowRoot?.querySelector<HTMLElement>('.chat-bubble__text')?.textContent?.trim() ?? ''
  );
}

function mockScrollLayout(chat: JustDoChatElement, contentHeight: () => number): void {
  const viewportHeight = 400;
  let scrollTop = 0;
  Object.defineProperties(chat, {
    clientHeight: { value: viewportHeight },
    scrollHeight: { get: () => viewportHeight + contentHeight() },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.max(0, Math.min(value, contentHeight())); },
    },
  });
}

function prepareController(sessionKey = 'agent:main:justdo:streaming-test'): ChatController {
  const controller = new ChatController();
  controller.state.sessionKey = sessionKey;
  controller.state.transcript.sessionKey = controller.state.sessionKey;
  controllers.push(controller);
  return controller;
}

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.disconnect();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('justdo-chat direct-property streaming', () => {
  test('renders ACP observations with the shared Tool row, status indicators and process summary', async () => {
    vi.useFakeTimers();
    const controller = prepareController('agent:main:acp:streaming-test');
    const { state } = controller;
    const reportedKind = 'repository_inspection';
    const makeSnapshot = (status: 'pending' | 'in_progress' | 'completed') => ({
      snapshot: {
        sessionKey: state.sessionKey, sessionId: 'native-session', runId: 'native-run',
        tools: [
          { id: 1, kind: reportedKind, status },
          {
            id: 2, toolCallId: ACP_READ_CALL, kind: 'read', status: 'completed',
            title: 'Reading configuration', target: 'src/config.ts', input: '{"path":"src/config.ts","limit":20}',
          },
        ],
      },
    });
    const request = vi.fn()
      .mockResolvedValueOnce(makeSnapshot('pending'))
      .mockResolvedValueOnce(makeSnapshot('in_progress'))
      .mockResolvedValue(makeSnapshot('completed'));
    state.connected = true;
    state.currentSessionId = 'native-session';
    state.client = { generation: 1, request, stop: vi.fn() } as unknown as GatewayClient;
    state.hello = { type: 'hello-ok', protocol: 3, features: { methods: ['acpx.runProgress.read'] } };
    const notifyStream = vi.fn();
    const unsubscribe = controller.onStream(notifyStream);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);

    await vi.advanceTimersByTimeAsync(1);
    await chat.updateComplete;
    const shadow = chat.shadowRoot!;
    const liveRow = shadow.querySelector('.process-live--tool .process-summary__tool')!;
    const status = liveRow.querySelector('.process-summary__tool-status')!;
    expect(liveRow.querySelector('.process-summary__tool-title strong')?.textContent).toBe(reportedKind);
    expect(status.getAttribute('aria-label')).toBe(i18nService.t('coworkProgressCardPending'));
    expect(state.transcript.activeTurn).toBeNull();

    await vi.advanceTimersByTimeAsync(650);
    await chat.updateComplete;
    expect(shadow.querySelector('.process-live--tool .process-summary__tool')).toBe(liveRow);
    expect(shadow.querySelector('.process-tool-preview-layout')).toBeNull();
    expect(status.classList.contains('process-summary__tool-status--running')).toBe(true);
    expect(status.getAttribute('aria-label')).toBe(i18nService.t('coworkToolRunning'));

    const turn = beginAssistantTurn(
      state.transcript,
      { runId: 'client-run', sessionId: 'native-session', startedAt: 1_000 },
      { now: () => 1_000, createId: prefix => prefix + '-native' },
    );
    turn.items.push(
      {
        type: 'thinking', id: 'reasoning', runId: turn.runId,
        status: 'completed', text: 'Checking the input.',
        firstSeq: 1, lastSeq: 1, startedAt: 1_001, updatedAt: 1_001,
      },
      {
        type: 'content', id: 'answer', runId: turn.runId,
        status: 'streaming', sourceMode: 'delta', text: 'Here is the answer.',
        firstSeq: 2, lastSeq: 2, startedAt: 1_002, updatedAt: 1_002,
      },
    );
    notifyController(controller);
    await chat.updateComplete;
    expect(shadow.querySelector('.process-summary__tool')).toBeNull();

    gatewayEventHandler(controller)({
      event: 'sessions.changed',
      payload: {
        sessionKey: state.sessionKey, sessionId: 'native-session', phase: 'model',
        runId: 'native-run', clientRunId: 'client-run',
      },
    });
    await chat.updateComplete;
    const runningTool = shadow.querySelector('.process-live--tool')!;
    const [, completedTool] = shadow.querySelectorAll('.process-summary-group .process-summary');
    const answer = shadow.querySelector('.chat-bubble__text')!;
    expect(runningTool.compareDocumentPosition(completedTool)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(completedTool.compareDocumentPosition(answer)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await vi.advanceTimersByTimeAsync(650);
    await chat.updateComplete;

    const group = shadow.querySelector<HTMLDetailsElement>('.process-summary-group')!;
    const summary = group.querySelector('summary')!;
    expect(summary.textContent).toContain(i18nService.t('coworkThinkingLabel'));
    expect(summary.textContent).toContain('Tool');
    expect(shadow.querySelector('.process-live--tool')).toBeNull();
    expect(assistantText(chat)).toBe('Here is the answer.');

    summary.click();
    await chat.updateComplete;
    const tool = group.querySelector<HTMLDetailsElement>('.process-summary__tool')!;
    expect(group.open).toBe(true);
    expect(group.textContent).toContain('Checking the input.');
    expect(tool.querySelector('.process-summary__tool-status--completed')?.getAttribute('aria-label'))
      .toBe(i18nService.t('coworkStatusCompleted'));
    tool.querySelector('summary')!.click();
    await chat.updateComplete;
    const [fallbackInfo, fallbackStatus] =
      tool.querySelectorAll<ToolOutput>('.process-summary__tool-detail justdo-tool-output');
    expect(fallbackInfo.text).toBe(reportedKind);
    expect(fallbackStatus.text).toBe(i18nService.t('coworkStatusCompleted'));
    const readTool = group.querySelectorAll<HTMLDetailsElement>('.process-summary__tool')[1];
    readTool.querySelector('summary')!.click();
    await chat.updateComplete;
    const readDetail = readTool.querySelector('.process-summary__tool-detail')!;
    const [readParams, readStatus] = readDetail.querySelectorAll<ToolOutput>('justdo-tool-output');
    expect(JSON.parse(readParams.text)).toEqual({ path: 'src/config.ts', limit: 20 });
    expect(readStatus.text).toBe(i18nService.t('coworkStatusCompleted'));
    expect(readDetail.textContent).toContain(i18nService.t('coworkToolInput'));
    expect(readDetail.textContent).toContain(i18nService.t('coworkToolResult'));
    expect(turn.items.map(item => item.type)).toEqual(['thinking', 'content']);
    expect(turn.toolById.size).toBe(0);
    expect(state.chatMessages).toEqual([]);
    expect(notifyStream).not.toHaveBeenCalled();

    beginAssistantTurn(
      state.transcript,
      { runId: 'next-run', sessionId: 'native-session', startedAt: 2_000 },
      { now: () => 2_000, createId: prefix => prefix + '-next' },
    );
    notifyController(controller);
    await chat.updateComplete;
    expect(shadow.querySelector('.process-summary__tool')).toBeNull();

    chat.remove();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(3);
    unsubscribe();
  });

  test('renders ACP thinking before tools and groups it with the Tool rows before the reply', async () => {
    vi.useFakeTimers();
    const controller = prepareController('agent:main:acp:streaming-test');
    const { state } = controller;
    const makeSnapshot = (text: string, active: boolean, tools: unknown[] = []) => ({
      snapshot: {
        sessionKey: state.sessionKey, sessionId: 'native-session', runId: 'native-run',
        thinking: [{ id: 1, text, active }], tools,
      },
    });
    const request = vi.fn()
      .mockResolvedValueOnce(makeSnapshot('Checking.', true))
      .mockResolvedValueOnce(makeSnapshot('Checking. Found the settings.', true))
      .mockResolvedValueOnce(makeSnapshot('Checking. Found the settings.', false, [{
        id: 2, kind: 'read', status: 'completed', title: 'Read settings',
      }]))
      .mockResolvedValue(makeSnapshot('Checking. Found the settings.', false, [{
        id: 2, kind: 'read', status: 'completed', title: 'Read settings', target: 'settings.json',
      }]));
    state.connected = true;
    state.currentSessionId = 'native-session';
    state.client = { generation: 1, request, stop: vi.fn() } as unknown as GatewayClient;
    state.hello = { type: 'hello-ok', protocol: 3, features: { methods: ['acpx.runProgress.read'] } };
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);

    await vi.advanceTimersByTimeAsync(1);
    await chat.updateComplete;
    const shadow = chat.shadowRoot!;
    const thinking = shadow.querySelector('.chat-group--streaming-thinking')!;
    expect(thinking.querySelector('[data-thinking-body]')?.textContent).toContain('Checking.');
    expect(shadow.querySelector('.process-live--tool')).toBeNull();

    await vi.advanceTimersByTimeAsync(650);
    await chat.updateComplete;
    expect(shadow.querySelector('.chat-group--streaming-thinking')).toBe(thinking);
    expect(thinking.querySelector('[data-thinking-body]')?.textContent).toContain('Found the settings.');

    await vi.advanceTimersByTimeAsync(650);
    await chat.updateComplete;
    const liveTool = shadow.querySelector('.process-live--tool')!;
    const completedThinking = shadow.querySelector('[data-thinking-body]')!;
    expect(completedThinking.compareDocumentPosition(liveTool)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(liveTool.querySelector('.process-summary__tool-title strong')?.textContent).toBe('Read settings');
    expect(state.transcript.activeTurn).toBeNull();

    await vi.advanceTimersByTimeAsync(650);
    await chat.updateComplete;
    expect(shadow.querySelector('.process-live--tool')).toBe(liveTool);
    expect(liveTool.querySelector('.process-summary__tool-title strong')?.textContent).toBe('Read settings');
    expect(liveTool.querySelector('.process-summary__tool-input')?.textContent).toBe('settings.json');

    const turn = beginAssistantTurn(
      state.transcript,
      { runId: 'native-run', sessionId: 'native-session', startedAt: 1_000 },
      { now: () => 1_000, createId: prefix => prefix + '-native' },
    );
    turn.items.push({
      type: 'content', id: 'answer', runId: turn.runId,
      status: 'streaming', sourceMode: 'delta', text: 'The settings are ready.',
      firstSeq: 1, lastSeq: 1, startedAt: 1_001, updatedAt: 1_001,
    });
    notifyController(controller);
    await chat.updateComplete;
    const group = shadow.querySelector<HTMLDetailsElement>('.process-summary-group')!;
    expect(group.compareDocumentPosition(shadow.querySelector('.chat-bubble__text')!))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    group.querySelector<HTMLElement>('summary')!.click();
    await chat.updateComplete;
    expect(group.textContent).toContain('Found the settings.');
    expect(group.querySelector('.process-summary__tool-title')?.textContent).toContain('settings.json');
    expect(turn.items.map(item => item.type)).toEqual(['content']);
    expect(turn.toolById.size).toBe(0);
  });

  test('shows a short ACP tool beside committed Thinking before its exact native answer', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const { state } = controller;
    const history = [
      { role: 'user', content: 'Check the configuration.' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'I checked the existing configuration.' },
          { type: 'text', text: 'The configuration is ready.' },
        ],
        __openclaw: { runId: 'client-run' },
      },
    ];
    let visibleHistory = history;
    state.connected = true;
    state.client = {
      request: vi.fn(async () => ({ messages: visibleHistory, sessionId: 'native-session' })),
      stop: vi.fn(),
    } as unknown as GatewayClient;
    await controller.loadHistory();
    const nativeHistory = structuredClone(state.transcript.persistedMessages);
    let progress: AcpRunProgressSnapshot | null = null;
    vi.spyOn(controller, 'getAcpRunProgress').mockImplementation(() => progress);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const shadow = chat.shadowRoot!;
    expect([...shadow.querySelectorAll('.chat-bubble__text')].map(bubble => bubble.textContent?.trim()))
      .toContain('The configuration is ready.');
    expect(shadow.querySelector('.process-summary__tool')).toBeNull();

    progress = {
      runId: 'native-run', clientRunId: 'client-run', retired: true,
      tools: [{
        id: 2, toolCallId: ACP_READ_CALL, kind: 'read', status: 'completed',
        title: 'Read configuration', target: 'settings.json',
      }],
    };
    notifyController(controller);
    await chat.updateComplete;
    await frames.drain(chat);
    const completed = shadow.querySelector<HTMLDetailsElement>('.completed-process')!;
    expect(completed).not.toBeNull();
    const answer = [...shadow.querySelectorAll('.chat-bubble__text')].find(element =>
      element.textContent?.includes('The configuration is ready.'),
    )!;
    expect(completed.compareDocumentPosition(answer)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    completed.querySelector<HTMLElement>('summary')!.click();
    await chat.updateComplete;
    const group = shadow.querySelector<HTMLDetailsElement>('.process-summary-group')!;
    expect(group.querySelector('summary')?.textContent).toContain(i18nService.t('coworkThinkingLabel'));
    expect(group.querySelector('summary')?.textContent).toContain('Tool');
    group.querySelector<HTMLElement>('summary')!.click();
    await chat.updateComplete;
    expect(group.textContent).toContain('I checked the existing configuration.');
    expect(group.querySelector('.process-summary__tool-title')?.textContent).toContain('settings.json');
    expect(state.transcript.activeTurn).toBeNull();
    expect(state.transcript.persistedMessages).toEqual(nativeHistory);

    visibleHistory = [...history, { role: 'user', content: 'Check a different file.' }];
    await controller.loadHistory();
    await chat.updateComplete;
    await frames.drain(chat);
    const previousProcess = shadow.querySelector<HTMLDetailsElement>('.completed-process')!;
    if (!previousProcess.open) {
      previousProcess.querySelector<HTMLElement>('summary')!.click();
      await chat.updateComplete;
    }
    expect(shadow.querySelector('.process-summary__tool')).toBeNull();
    expect(shadow.querySelector('.process-summary-group > summary')?.textContent).toContain(i18nService.t('coworkThinkingLabel'));
    expect(shadow.querySelector('.process-summary-group > summary')?.textContent).not.toContain('Tool');

    const durableTool = {
      role: 'custom', customType: 'acp-tool-activity', display: true, excludeFromContext: true,
      __openclaw: { runId: 'native-run' },
      content: [
        { type: 'toolCall', id: ACP_READ_CALL, name: 'read', arguments: { path: 'settings.json', limit: 20 } },
        { type: 'toolResult', toolCallId: ACP_READ_CALL, toolName: 'read', isError: false },
      ],
    };
    visibleHistory = [history[0], durableTool, history[1]];
    await controller.loadHistory();
    await chat.updateComplete;
    await frames.drain(chat);
    const openTool = async (element: JustDoChatElement) => {
      const root = element.shadowRoot!;
      for (const selector of ['.completed-process', '.process-summary-group']) {
        const details = root.querySelector<HTMLDetailsElement>(selector);
        if (details && !details.open) details.querySelector<HTMLElement>('summary')!.click();
        await element.updateComplete;
      }
      const tools = root.querySelectorAll<HTMLDetailsElement>('.process-summary__tool');
      expect(tools).toHaveLength(1);
      const [tool] = tools;
      expect(tool.dataset.toolIdentity).toBe(JSON.stringify(['native-run', ACP_READ_CALL]));
      if (!tool.open) tool.querySelector<HTMLElement>('summary')!.click();
      materializeDisclosureContents(tool);
      await element.updateComplete;
      return tool;
    };
    const assertParams = (tool: HTMLDetailsElement) => {
      const [params, status] = tool.querySelectorAll<ToolOutput>('.process-summary__tool-detail justdo-tool-output');
      expect(JSON.parse(params.text)).toEqual({ path: 'settings.json', limit: 20 });
      expect(status.text).toBe(i18nService.t('coworkStatusCompleted'));
      expect(tool.querySelector('.process-summary__tool-status--completed')).not.toBeNull();
      expect(tool.closest('.process-tool-preview-layout')).toBeNull();
    };
    assertParams(await openTool(chat));

    progress = null;
    chat.remove();
    const reopened = document.createElement('justdo-chat') as JustDoChatElement;
    reopened.controller = controller;
    document.body.append(reopened);
    await reopened.updateComplete;
    await frames.drain(reopened);
    assertParams(await openTool(reopened));
  });

  test('shows a neutral first-send indicator until a real connection interruption', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    controller.setPendingUserMessage('hello');
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);

    const label = chat.shadowRoot?.querySelector('.chat-working-indicator__label');
    expect(label?.textContent).toContain(i18nService.t('coworkWorkingStarting'));
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator--warning')).toBeNull();
    expect(chat.shadowRoot?.textContent).not.toContain(i18nService.t('coworkWaitingDisconnected'));

    (controller as unknown as { handleClose(): void }).handleClose();
    await frames.drain(chat);
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__label')).toBe(label);
    expect(label?.textContent).toContain(i18nService.t('coworkWaitingDisconnected'));
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator--warning')).not.toBeNull();
  });

  test.each(['', '执行完成。'])('renders a whole commentary snapshot in one Markdown container and preserves answer %j', async answer => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const handle = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const scope = { id: 'native-commentary-source', commentarySnapshot: 'message' };
    const first = '```xml';
    const text = `${first}\n<function_calls>literal example</function_calls>\n\`\`\``;
    const send = async (seq: number, stream: string, data: Record<string, unknown>) => {
      handle({ event: 'agent', payload: {
        sessionKey: controller.state.sessionKey, runId: 'whole-commentary', seq, stream, data,
      } });
      await frames.drain(chat);
      await chat.updateComplete;
    };
    await send(1, 'item', { kind: 'preamble', phase: 'update', itemId: 'first',
      progressText: first, assistantTextScope: scope });
    await send(2, 'thinking', { text: 'Working.' });
    await send(3, 'item', { kind: 'preamble', phase: 'update', itemId: 'second',
      progressText: text, assistantTextScope: scope });
    const completedScope = { ...scope, commentaryItemIds: ['first', 'second'] };
    await send(4, 'assistant', { itemId: 'answer', text: answer, replace: true,
      assistantTextScope: completedScope });
    await send(5, 'item', { kind: 'preamble', phase: 'end', itemId: 'second',
      progressText: text, assistantTextScope: completedScope });
    const bubbles = Array.from(chat.shadowRoot?.querySelectorAll('.chat-bubble__text') ?? []);
    expect(bubbles).toHaveLength(answer ? 2 : 1);
    expect(bubbles[0].querySelectorAll('pre')).toHaveLength(1);
    expect(bubbles[0].textContent).toContain('<function_calls>literal example</function_calls>');
    if (answer) expect(bubbles[1].textContent).toContain(answer);
  });

  test.each(['', '执行完成。'])('renders each signed commentary block once and preserves final answer %j', async answer => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const handle = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const first = '已理解流程。现在执行。';
    const second = 'Phase0：检查框图与接口。';
    const scope = { id: 'native-source-18' };
    const completedScope = { ...scope, commentaryItemIds: ['commentary-0', 'commentary-1'] };
    const visible = () => Array.from(chat.shadowRoot?.querySelectorAll('.chat-bubble__text') ?? [])
      .map(element => element.textContent?.trim());
    const send = async (seq: number, stream: string, data: Record<string, unknown>) => {
      handle({ event: 'agent', payload: {
        sessionKey: controller.state.sessionKey, runId: 'commentary-blocks', seq, stream, data,
      } });
      await frames.drain(chat);
      await chat.updateComplete;
    };
    await send(759, 'assistant', { itemId: 'native-subscription:18', text: first + second, assistantTextScope: scope });
    expect(visible()).toEqual([first + second]);
    await send(777, 'item', { kind: 'preamble', phase: 'update', itemId: 'commentary-0', progressText: first,
      assistantTextScope: scope });
    expect(visible()).toEqual([first]);
    for (const seq of [780, 782]) {
      await send(seq, 'item', { kind: 'preamble', phase: 'update', itemId: 'commentary-1', progressText: second,
        assistantTextScope: scope });
      expect(visible()).toEqual([first, second]);
    }
    await send(784, 'assistant', { itemId: 'native-subscription:18', text: answer, delta: '', replace: true,
      assistantTextScope: completedScope });
    await send(785, 'item', { kind: 'preamble', phase: 'end', itemId: 'commentary-1', progressText: second,
      assistantTextScope: completedScope });
    expect(visible()).toEqual(answer ? [first, second, answer] : [first, second]);
  });

  test('retains animated nodes across generic and detailed tool-call observations with reduced motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'), media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    controller.state.connected = true;
    controller.state.transportStatus = 'connected';
    const handle = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const send = (seq: number, detailed: boolean) => handle({ event: 'agent', payload: {
      sessionKey: controller.state.sessionKey, runId: 'hidden-argument-progress', seq,
      stream: 'item', ts: Date.now(),
      data: {
        itemId: detailed ? 'run-stream-progress' : 'run-request-activity',
        kind: 'status', phase: 'update', status: 'running', at: Date.now(),
        progress: detailed
          ? { kind: 'tool-input', name: 'tool_call', toolCallId: 'call-1', receivedChars: 240 }
          : { kind: 'model-activity' },
      },
    } });

    send(1, false);
    await frames.drain(chat);
    const spark = chat.shadowRoot?.querySelector('.chat-working-indicator__spark');
    const label = chat.shadowRoot?.querySelector('.chat-working-indicator__label');
    expect(spark).toBeTruthy();
    expect(label?.textContent).toContain(i18nService.t('coworkWorkingModelStream'));
    expect(controller.state.runActivity?.progress).toEqual({ kind: 'model-activity' });
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__detail')?.textContent).not.toContain('240');

    send(2, true);
    await frames.drain(chat);
    expect(label?.textContent).toContain(i18nService.t('coworkWorkingToolInput'));
    send(3, false);
    await frames.drain(chat);
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__spark')).toBe(spark);
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__label')).toBe(label);
    expect(label?.textContent).toContain(i18nService.t('coworkWorkingToolInput'));
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__detail')?.textContent).toContain('240');
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__detail')?.getAttribute('aria-live')).toBe('off');
    expect(controller.state.transcript.activeTurn?.toolById.size).toBe(0);
  });

  test('retains the animated indicator elements while argument counters update', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    controller.state.connected = true;
    controller.state.transportStatus = 'connected';
    const handle = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const send = (seq: number, receivedChars: number) => handle({ event: 'agent', payload: {
      sessionKey: controller.state.sessionKey, runId: 'argument-progress', seq, stream: 'item',
      data: { itemId: 'run-stream-progress', kind: 'status', phase: 'update', status: 'running',
        progress: { kind: 'tool-input', name: 'write', toolCallId: 'call-1', receivedChars } },
    } });
    send(1, 120);
    await frames.drain(chat);
    const spark = chat.shadowRoot?.querySelector('.chat-working-indicator__spark');
    const label = chat.shadowRoot?.querySelector('.chat-working-indicator__label');
    expect(spark).toBeTruthy();
    expect(label?.textContent).toContain(i18nService.t('coworkWorkingToolInput'));
    send(2, 240);
    await frames.drain(chat);
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__spark')).toBe(spark);
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__label')).toBe(label);
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__detail')?.textContent).toContain('240');
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__detail')?.getAttribute('aria-live')).toBe('off');
  });

  test('announces responding when the same native Content resumes after Thinking', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const handle = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const sessionKey = controller.state.sessionKey;
    for (const [seq, stream, data] of [
      [1, 'assistant', { itemId: 'reply-1', text: 'Hello' }],
      [2, 'thinking', { text: 'Checking' }],
      [3, 'assistant', { itemId: 'reply-1', text: 'Hello world' }],
    ] as const) {
      handle({
        event: 'agent',
        payload: { sessionKey, runId: 'native-response', seq, stream, data },
      });
    }
    await frames.drain(chat);
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelector('[role="status"].sr-only')?.textContent?.trim()).toBe(
      i18nService.t('coworkRunStateResponding'),
    );
    expect(chat.shadowRoot?.querySelectorAll('.chat-bubble__text')).toHaveLength(1);
    expect(assistantText(chat)).toBe('Hello world');
  });

  test('renders one copy inside a Content bubble when Agent deltas overlap a parallel Chat snapshot', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const handleEvent = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const sessionKey = controller.state.sessionKey;
    const runId = 'overlapping-stream';

    handleEvent({
      event: 'agent',
      payload: {
        sessionKey,
        runId,
        seq: 1,
        stream: 'assistant',
        data: { itemId: 'reply-1', text: 'Result: ' },
      },
    });
    handleEvent({
      event: 'chat',
      payload: {
        sessionKey,
        runId,
        seq: 2,
        state: 'delta',
        deltaText: 'Ready.',
        message: { role: 'assistant', content: 'Result: Ready.' },
      },
    });
    handleEvent({
      event: 'agent',
      payload: {
        sessionKey,
        runId,
        seq: 3,
        stream: 'assistant',
        data: { itemId: 'reply-1', delta: 'Ready. Done.' },
      },
    });
    await frames.drain(chat);
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelectorAll('.chat-bubble__text')).toHaveLength(1);
    expect(assistantText(chat)).toBe('Result: Ready. Done.');
  });

  test('stops tool animation and flushes paced content on a confirmed stop without a terminal frame', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    controller.state.sessionKey = 'agent:main:justdo:confirmed-stop-dom';
    controller.state.transcript.sessionKey = controller.state.sessionKey;
    const handleEvent = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);

    handleEvent({
      event: 'agent',
      payload: {
        session: controller.state.sessionKey,
        runId: 'stopped-run',
        seq: 1,
        stream: 'tool',
        data: { phase: 'start', toolCallId: 'slow-tool', name: 'exec' },
      },
    });
    handleEvent({
      event: 'agent',
      payload: {
        session: controller.state.sessionKey,
        runId: 'stopped-run',
        seq: 2,
        stream: 'assistant',
        data: { text: 'The partial answer received before cancellation.' },
      },
    });
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelector('.process-summary__tool-status--running')).not.toBeNull();

    controller.settleConfirmedRun(controller.state.sessionKey, 'stopped-run', 'aborted');
    await chat.updateComplete;
    expect(assistantText(chat)).toBe('The partial answer received before cancellation.');
    expect(chat.shadowRoot?.querySelector('.process-summary__tool-status--running')).toBeNull();
    expect(chat.shadowRoot?.querySelector('.chat-container')?.getAttribute('aria-busy')).toBe(
      'false',
    );

    for (let count = 0; count < 3; count += 1) {
      handleEvent({
        event: 'chat',
        payload: {
          sessionKey: controller.state.sessionKey,
          runId: 'stopped-run',
          state: 'aborted',
        },
      });
    }
    await frames.drain(chat);
    expect(chat.shadowRoot?.querySelectorAll('.process-terminal')).toHaveLength(1);
    expect(chat.shadowRoot?.querySelectorAll('.chat-bubble__text')).toHaveLength(1);
    expect(chat.shadowRoot?.querySelector('.chat-container')?.getAttribute('aria-busy')).toBe(
      'false',
    );
  });

  test('waits for history content before showing completed run metadata', async () => {
    const controller = prepareController();
    const previousAnswer = {
      role: 'assistant', content: 'Previous answer', timestamp: 1_000,
      __openclaw: { runId: 'previous-run' },
    };
    let history: unknown[] = [previousAnswer];
    vi.spyOn(controller, 'getLoadedMessages').mockImplementation(() => history);
    controller.state.chatLoading = true;
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    chat.runTimings = [
      {
        id: 'previous-run', sessionId: 'session-1', clientTurnId: 'previous-run',
        startedAt: 1, endedAt: 2_000, state: 'completed',
        executionTiming: { startedAt: 1, endedAt: 2_000 },
      },
      {
        id: 'history-run',
        sessionId: 'session-1',
        clientTurnId: 'history-run',
        rootRunId: 'history-run',
        startedAt: 1_000,
        endedAt: 8_000,
        executionTiming: { startedAt: 1_000, endedAt: 8_000 },
        state: 'completed',
      },
    ];
    document.body.append(chat);
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelector('.active-turn__footer')).toBeNull();
    expect(chat.shadowRoot?.textContent).not.toContain('Worked for 7s');
    expect(chat.shadowRoot?.textContent).toContain('Worked for 1s');

    history = [
      previousAnswer,
      {
        role: 'assistant',
        content: 'Loaded answer',
        timestamp: 8_000,
        __openclaw: { runId: 'history-run' },
      },
    ];
    controller.state.chatMessages = history;
    controller.state.transcript.persistedMessages = history;
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(history, { resetLoadedHistory: true });
    controller.state.chatLoading = false;
    controller.state.initialHistoryReady = true;
    notifyController(controller);
    await chat.updateComplete;
    expect(chat.shadowRoot?.textContent).toContain('Loaded answer');
    const footers = () => [...(chat.shadowRoot?.querySelectorAll('.chat-group__footer') ?? [])]
      .map(footer => footer.textContent);
    expect(footers()).toEqual([expect.stringContaining('Worked for 1s'), expect.stringContaining('Worked for 7s')]);
    chat.runTimings = [chat.runTimings[0], {
      ...chat.runTimings[1], executionTiming: { startedAt: 2_000, endedAt: 8_000 },
    }];
    await chat.updateComplete;
    expect(footers()).toEqual([expect.stringContaining('Worked for 1s'), expect.stringContaining('Worked for 6s')]);
  });

  test.each(['completed', 'failed'] as const)('shows footer duration only in the standalone view for %s turns', async state => {
    const frames = createAnimationFrameHarness();
    const startedAt = new Date(2026, 8, 17, 9, 30, 0).getTime();
    const endedAt = startedAt + 2_500;
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = [
      {
        role: 'user',
        content: 'Side question',
        timestamp: startedAt,
        __openclaw: { runId: 'side-complete' },
      },
      {
        role: 'assistant',
        content: 'Side answer',
        timestamp: endedAt,
        modelName: 'openai/gpt-5.6',
        __openclaw: { runId: 'side-complete' },
      },
    ];
    chat.runTimings = [
      {
        id: 'side-chat:side-complete',
        sessionId: 'session-1',
        clientTurnId: 'side-complete',
        rootRunId: 'side-complete',
        modelRef: 'openai/gpt-5.6',
        startedAt,
        endedAt,
        executionTiming: { startedAt, endedAt },
        state,
      },
    ];
    document.body.append(chat);

    await chat.updateComplete;
    await frames.drain(chat);

    const footer = chat.shadowRoot?.querySelector('.chat-group--assistant .chat-group__footer');
    expect(footer?.textContent).toContain('openai/gpt-5.6');
    expect(footer?.textContent).toContain('2026-09-17 09:30');
    expect(footer?.textContent).toContain('Worked for 2s');

    chat.showProcessTurnStatus = true;
    await chat.updateComplete;
    await frames.drain(chat);

    const mainFooter = chat.shadowRoot?.querySelector('.chat-group--assistant .chat-group__footer');
    expect(mainFooter?.textContent).toContain('openai/gpt-5.6');
    expect(mainFooter?.querySelector('time')?.textContent).toContain('2026-09-17 09:30');
    expect(mainFooter?.textContent).not.toContain('Worked for 2s');
  });

  test('shows and announces when a native chat turn is waiting for subtasks', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const handle = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);

    const tool = { toolCallId: 'yield-call', name: 'sessions_yield' };
    for (const [index, data] of [
      { ...tool, phase: 'start' },
      { ...tool, phase: 'result', result: { details: {
        status: 'already_pending',
        pendingChildren: [{ runId: 'child-run', childSessionKey: 'agent:main:subagent:child', state: 'running', wakeArmed: true }],
      } } },
    ].entries()) {
      handle({ event: 'agent', payload: {
        sessionKey: controller.state.sessionKey, runId: 'native-wait', seq: index + 1, stream: 'tool', data,
      } });
    }
    await frames.drain(chat);
    await chat.updateComplete;

    const label = i18nService.t('coworkWorkingWaitingSubtasks');
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__label')?.textContent?.trim()).toBe(label);
    expect(chat.shadowRoot?.querySelector('[role="status"].sr-only')?.textContent?.trim()).toBe(label);
  });

  test.each([false, true])('shows independently active subtasks after a parent reply (yielded: %s)', async yielded => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    controller.state.connected = true;
    controller.state.gatewayConnectedAt = 1_000;
    controller.state.client = { request: vi.fn().mockResolvedValue({}), stop: vi.fn() } as never;
    controller.state.currentSessionId = 'physical-session';
    controller.state.transcript.sessionId = 'physical-session';
    const handle = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    const childActivity = {
      sessionKey: controller.state.sessionKey, sessionId: 'physical-session', observedAt: 1_250, running: true,
    };
    chat.subagentActivity = childActivity;
    document.body.append(chat);
    const run = { sessionKey: controller.state.sessionKey, runId: 'parent-run', sessionId: 'physical-session' };
    await chat.updateComplete;

    handle({ event: 'agent', payload: { ...run, seq: 1, stream: 'lifecycle', data: { phase: 'start' } } });
    handle({ event: 'chat', payload: {
      ...run, state: 'final', ...(yielded ? { yielded: true } : {}),
      message: { role: 'assistant', content: 'Delegated the work.' },
    } });
    await frames.drain(chat);
    await chat.updateComplete;

    const label = i18nService.t('coworkWorkingSubtasksRunning');
    const indicators = chat.shadowRoot?.querySelectorAll('.chat-working-indicator__label');
    expect(indicators).toHaveLength(1);
    expect(indicators?.[0].textContent?.trim()).toBe(label);
    expect(chat.shadowRoot?.querySelector('[role="status"].sr-only')?.textContent?.trim()).toBe(label);
    expect(controller.state.chatSending).toBe(false);
    expect(controller.shouldSubmitFollowup(run.sessionKey)).toBe(yielded);

    chat.subagentActivity = { ...childActivity, sessionKey: 'agent:main:justdo:different-session' };
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelector('.chat-working-indicator__label')?.textContent?.trim()).toBe(
      yielded ? i18nService.t('coworkWorkingWaitingContinuation') : undefined,
    );
  });

  test('ignores earlier child observations on reconnect or same-key session rotation', async () => {
    const controller = prepareController();
    const state = controller.state;
    state.connected = true;
    state.gatewayConnectedAt = 1_000;
    state.currentSessionId = 'first-session';
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    const first = {
      sessionKey: state.sessionKey, sessionId: 'first-session', observedAt: 1_250, running: true,
    };
    chat.subagentActivity = first;
    document.body.append(chat);
    const childLabel = () => chat.shadowRoot?.querySelector('.chat-working-indicator__label')?.textContent?.trim();
    const label = i18nService.t('coworkWorkingSubtasksRunning');
    await chat.updateComplete;
    expect(childLabel()).toBe(label);

    state.connected = false;
    chat.requestUpdate();
    await chat.updateComplete;
    expect(childLabel()).toBeUndefined();
    state.connected = true;
    state.gatewayConnectedAt = 2_000;
    chat.requestUpdate();
    await chat.updateComplete;
    expect(childLabel()).toBeUndefined();
    chat.subagentActivity = { ...first, observedAt: 2_250 };
    await chat.updateComplete;
    expect(childLabel()).toBe(label);

    state.currentSessionId = 'replacement-session';
    chat.requestUpdate();
    await chat.updateComplete;
    expect(childLabel()).toBeUndefined();
    chat.subagentActivity = { ...first, sessionId: 'replacement-session', observedAt: 3_000 };
    await chat.updateComplete;
    expect(childLabel()).toBe(label);
  });

  test('renders an accessible waiting row while a standalone consumer is streaming', async () => {
    const frames = createAnimationFrameHarness();
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = [{ role: 'user', content: 'Side question' }];
    chat.isStreaming = true;
    document.body.append(chat);

    await chat.updateComplete;
    await frames.drain(chat);

    const container = chat.shadowRoot?.querySelector('.chat-container');
    expect(container?.getAttribute('role')).toBe('log');
    expect(container?.getAttribute('aria-busy')).toBe('true');
    expect(
      chat.shadowRoot?.querySelectorAll('.chat-reading-indicator, .chat-working-indicator'),
    ).toHaveLength(1);
  });

  test('keeps one waiting indicator while a continued side turn gains its active transcript', async () => {
    const frames = createAnimationFrameHarness();
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = [
      { role: 'user', content: 'First side question' },
      { role: 'assistant', content: 'First side answer', __openclaw: { runId: 'side-first' } },
      { role: 'user', content: 'Follow-up side question' },
    ];
    chat.runTimings = [{
      id: 'side-first', sessionId: 'session-1', clientTurnId: 'side-first', state: 'completed',
      startedAt: 1_000, endedAt: 8_000, executionTiming: { startedAt: 1_000, endedAt: 8_000 },
    }];
    chat.isStreaming = true;
    document.body.append(chat);

    await chat.updateComplete;
    await frames.drain(chat);
    expect(
      chat.shadowRoot?.querySelectorAll('.chat-reading-indicator, .chat-working-indicator'),
    ).toHaveLength(1);
    const transcript = createChatTranscriptState('agent:main:justdo:side-chat');
    chat.activeTurn = beginAssistantTurn(
      transcript,
      { runId: 'side-follow-up', startedAt: 2_000 },
      { now: () => 2_000, createId: prefix => `${prefix}-follow-up` },
    );
    await chat.updateComplete;
    await frames.drain(chat);

    expect(
      chat.shadowRoot?.querySelectorAll('.chat-reading-indicator, .chat-working-indicator'),
    ).toHaveLength(1);
    expect(chat.shadowRoot?.querySelector('.active-turn__footer')?.textContent ?? '').not.toContain('Worked for 7s');
  });

  test('renders an isolated active turn with the normal Thinking, Tool, and Content timeline', async () => {
    const frames = createAnimationFrameHarness();
    const transcript = createChatTranscriptState('agent:main:justdo:side-chat');
    const turn = beginAssistantTurn(
      transcript,
      { runId: 'side-run', startedAt: 1_000 },
      { now: () => 1_000, createId: prefix => `${prefix}-1` },
    );
    const thinking = {
      id: 'thinking-1',
      runId: 'side-run',
      firstSeq: 1,
      lastSeq: 1,
      startedAt: 1_001,
      updatedAt: 1_001,
      type: 'thinking' as const,
      status: 'running' as const,
      text: 'Inspecting the current context.',
    };
    const tool = {
      id: 'tool-1',
      runId: 'side-run',
      firstSeq: 2,
      lastSeq: 2,
      startedAt: 1_002,
      updatedAt: 1_002,
      type: 'tool' as const,
      status: 'running' as const,
      toolCallId: 'read-1',
      name: 'read',
      input: { path: 'README.md' },
    };
    const content = {
      id: 'content-1',
      runId: 'side-run',
      firstSeq: 3,
      lastSeq: 3,
      startedAt: 1_003,
      updatedAt: 1_003,
      type: 'content' as const,
      status: 'streaming' as const,
      text: 'A side-chat response.',
      sourceMode: 'snapshot' as const,
    };
    turn.items.push(thinking, tool, content);
    turn.toolById.set(tool.toolCallId, tool);
    turn.lastAgentSeq = 3;

    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = [{ role: 'user', content: 'Side question' }];
    chat.activeTurn = turn;
    chat.isStreaming = true;
    document.body.append(chat);

    await chat.updateComplete;
    await frames.drain(chat);

    expect(chat.shadowRoot?.textContent).toContain('Inspecting the current context.');
    expect(chat.shadowRoot?.textContent).toContain('read');
    expect(chat.shadowRoot?.textContent).toContain('A side-chat response.');
    expect(chat.shadowRoot?.querySelector('.chat-container')?.getAttribute('aria-busy')).toBe(
      'true',
    );
  });
});

describe('justdo-chat assistant stream rendering', () => {
  test('returns keyboard focus to the process entry when the focused live summary folds', async () => {
    const frames = createAnimationFrameHarness();
    const transcript = createChatTranscriptState('agent:main:focus-test');
    const turn = beginAssistantTurn(transcript, { runId: 'focus-run', startedAt: 1_000 }, {
      now: () => 1_000, createId: prefix => `${prefix}-1`,
    });
    turn.items.push({
      type: 'thinking', id: 'focus-thinking', runId: turn.runId, status: 'completed',
      firstSeq: 1, lastSeq: 1, startedAt: 1_001, updatedAt: 1_001, text: 'Reviewing the process.',
    }, {
      type: 'content', id: 'focus-answer', runId: turn.runId, status: 'completed', sourceMode: 'snapshot',
      firstSeq: 2, lastSeq: 2, startedAt: 1_002, updatedAt: 1_002, text: 'Review finished.',
    });
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = [{ role: 'user', content: 'Review the process.' }];
    chat.activeTurn = turn;
    chat.isStreaming = true;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const root = chat.shadowRoot!;
    const original = root.querySelector<HTMLElement>('.process-summary-group > summary')!;
    original.focus();
    expect(root.activeElement).toBe(original);

    chat.activeTurn = { ...turn, status: 'final', endedAt: 1_004 };
    chat.isStreaming = false;
    await chat.updateComplete;

    expect(original.isConnected).toBe(false);
    expect(root.activeElement).toBe(root.querySelector('.completed-process > summary'));
  });

  test.each(['result-only', 'assistant-call'] as const)(
    'shows delayed Thinking before a recovered %s Tool before its live start arrives',
    async source => {
      const frames = createAnimationFrameHarness();
      const controller = prepareController();
      controller.state.initialHistoryReady = true;
      const chat = document.createElement('justdo-chat') as JustDoChatElement;
      chat.controller = controller;
      document.body.append(chat);
      await chat.updateComplete;
      await frames.drain(chat);
      const handleEvent = gatewayEventHandler(controller);
      const sessionKey = controller.state.sessionKey;
      const emit = (seq: number, stream: string, ts: number, data: Record<string, unknown>) =>
        handleEvent({
          event: 'agent',
          payload: { sessionKey, runId: 'order-run', seq, stream, ts, data },
        });
      emit(1, 'lifecycle', 1_000, { phase: 'start' });
      handleEvent({
        event: 'session.message',
        payload: {
          sessionKey,
          activeRunIds: ['order-run'],
          message:
            source === 'result-only'
              ? {
                  role: 'toolResult',
                  timestamp: 1_500,
                  toolCallId: 'read-1',
                  toolName: 'read',
                  content: 'done',
                }
              : {
                  role: 'assistant',
                  timestamp: 1_000,
                  content: [
                    { type: 'thinking', thinking: 'Reason before reading.' },
                    { type: 'toolCall', id: 'read-1', name: 'read', arguments: {} },
                  ],
                },
        },
      });
      await chat.updateComplete;
      await frames.drain(chat);
      const order = () => controller.state.transcript.activeTurn?.items.map(item => item.type);
      emit(2, 'thinking', 1_100, {
        text: 'Reason before reading.',
        progressSegmentFirstSeq: 2,
        progressSegmentStartedAt: 1_100,
      });
      expect(order()).toEqual(['thinking', 'tool']);
      await chat.updateComplete;
      await frames.drain(chat, () => expect(order()).toEqual(['thinking', 'tool']));
      const summary = chat.shadowRoot?.querySelector<HTMLButtonElement>(
        '[data-process-summary-key]',
      );
      if (summary?.getAttribute('aria-expanded') === 'false') summary.click();
      await chat.updateComplete;
      const domOrder = () =>
        Array.from(
          chat.shadowRoot?.querySelectorAll(
            '.process-summary__item, .chat-group--streaming-thinking, [data-live-process-id]',
          ) ?? [],
        ).map(element =>
          element.matches('.process-summary__item--thinking, .chat-group--streaming-thinking')
            ? 'thinking'
            : 'tool',
        );
      expect(domOrder()).toEqual(['thinking', 'tool']);
      emit(3, 'tool', 1_300, { phase: 'start', name: 'read', toolCallId: 'read-1', args: {} });
      await chat.updateComplete;
      await frames.drain(chat, () => expect(order()).toEqual(['thinking', 'tool']));
      expect(order()).toEqual(['thinking', 'tool']);
      expect(domOrder()).toEqual(['thinking', 'tool']);
    },
  );

  test.each([false, true])('keeps a guide between live tools despite delayed or replayed publication (first append annotated: %s)', async annotated => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const { sessionKey } = controller.state;
    const sessionId = 'steering-session';
    const runId = 'steered-run';
    const original = { role: 'user', content: 'Initial input', __openclaw: { id: 'initial', seq: 1, runId } };
    const request = vi.fn(async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      if (method === 'chat.send') return { runId: params.idempotencyKey, status: 'started' };
      if (method === 'chat.abort') return { ok: true, aborted: true, runIds: [params.runId] };
      return { sessionId, messages: [original] };
    });
    controller.state.client = { request, stop: vi.fn(), generation: 1 } as unknown as GatewayClient;
    controller.state.connected = true;
    await controller.loadHistory();
    vi.spyOn(controller, 'loadHistory').mockResolvedValue(true);
    const historyRequests = () => request.mock.calls.filter(([method]) => method === 'chat.history').length;
    const initialHistoryReads = historyRequests();
    vi.spyOn(controller, 'getActiveNativeChatRunId').mockReturnValue(runId);
    const event = gatewayEventHandler(controller);
    event({ event: 'agent', payload: {
      sessionKey, runId, seq: 1, ts: 1000, stream: 'lifecycle', data: { phase: 'start' },
    } });
    const tool = (seq: number, toolCallId: string) => event({ event: 'agent', payload: {
      sessionKey, runId, seq, ts: 1000 + seq, stream: 'tool',
      data: { phase: 'start', toolCallId, name: 'read', args: { path: `${toolCallId}.txt` } },
    } });
    await controller.queueMessage('Guidance', [], 'Guidance', sessionKey, 'ask');
    const pendingId = request.mock.calls.find(([method]) => method === 'chat.send')?.[1]?.idempotencyKey;
    expect(pendingId).toEqual(expect.any(String));
    request.mockResolvedValueOnce({ sessionId, inputReceipts: [{ runId: pendingId, state: 'pending', queued: true }] });
    await refreshNativePendingInputs(controller.state, { sessionId, pendingInputs: { total: 1, items: [{
      id: 'queued', runId: pendingId, state: 'queued', acceptedAt: 1001, message: { role: 'user', content: 'Guidance' },
    }] } }, () => notifyController(controller), vi.fn());

    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    event({ event: 'agent', payload: {
      sessionKey, runId, seq: 2, ts: 1002, stream: 'item', data: {
        kind: 'preamble', phase: 'end', itemId: 'before-guide', progressText: 'Guidance preparation',
      },
    } });
    tool(3, 'before-click');
    await frames.drain(chat);
    const selector = '[data-entry-id], [data-live-process-id]';
    const rows = () => [...chat.shadowRoot!.querySelectorAll<HTMLElement>(selector)];
    const order = () => rows().map(node => node.dataset.entryId ?? node.textContent?.match(/\b[\w-]+\.txt\b/)?.[0]);
    expect(order()).toEqual(['initial', 'before-click.txt']);
    const firstTool = rows()[1];
    await controller.steerQueuedInput('queued', sessionKey, runId, false, vi.fn());
    const replacement = request.mock.calls.filter(([method]) => method === 'chat.send').at(-1)?.[1];
    expect(replacement).toMatchObject({ queueMode: 'steer', idempotencyKey: expect.any(String) });
    expect(replacement?.idempotencyKey).not.toBe(pendingId);
    tool(4, 'before-injection');
    tool(5, 'after-injection');
    const append = (stamped: boolean) => event({ event: 'session.message', payload: {
      sessionKey, sessionId, messageId: 'guide', messageSeq: 3, hasActiveRun: true,
      message: {
        role: 'user', content: 'Guidance', idempotencyKey: `${replacement?.idempotencyKey}:user`,
        ...(stamped ? { __openclaw: { steerTargetRunId: runId } } : {}),
      },
    } });
    append(annotated);
    await frames.drain(chat);
    const confirmedOrder = ['initial', 'before-click.txt', 'guide', 'before-injection.txt', 'after-injection.txt'];
    expect(order()).toEqual(annotated ? confirmedOrder : [
      'initial', 'before-click.txt', 'before-injection.txt', 'after-injection.txt', 'guide',
    ]);
    if (!annotated) {
      append(true);
      await frames.drain(chat);
      expect(order()).toEqual(confirmedOrder);
    }
    const movingTool = rows().find(row => row.textContent?.includes('before-injection.txt'))!;
    const indicator = movingTool.querySelector('.process-summary__tool-status--running')!;
    const pulse = { animationName: 'process-pulse', currentTime: 800, playState: 'running', effect: { target: indicator } };
    const restartedPulse = { ...pulse, currentTime: 0 };
    const readToolMotion = vi.fn(() => [pulse]);
    Object.defineProperty(movingTool.closest('.chat-group')!, 'getAnimations', { value: readToolMotion });
    Object.defineProperty(indicator, 'getAnimations', { value: () => [restartedPulse] });
    // This exact call was committed before the guide, but published later.
    event({ event: 'session.message', payload: {
      sessionKey, sessionId, runId, messageId: 'prior-call', messageSeq: 2, hasActiveRun: true,
      message: { role: 'assistant', content: [{ type: 'toolCall', id: 'before-injection', name: 'read' }] },
    } });
    const actualOrder = ['initial', 'before-click.txt', 'before-injection.txt', 'guide', 'after-injection.txt'];
    await frames.drain(chat);
    expect(order()).toEqual(actualOrder);
    expect(rows()[2]).toBe(movingTool);
    expect(restartedPulse.currentTime).toBe(800);
    readToolMotion.mockClear();
    chat.requestUpdate();
    await frames.drain(chat);
    expect(readToolMotion).not.toHaveBeenCalled();
    const guide = rows()[3];
    append(false);
    await frames.drain(chat);
    expect(order()).toEqual(actualOrder);
    expect(rows()[3]).toBe(guide);
    expect(rows()[1]).toBe(firstTool);
    expect(chat.shadowRoot!.querySelector('[data-following-history]')).toBeNull();
    expect(historyRequests()).toBe(initialHistoryReads + 1); // The pending input receipt only.
    expect([...chat.shadowRoot!.querySelectorAll('[data-entry-id="guide"]')]).toHaveLength(1);
    chat.searchQuery = 'Guidance';
    await frames.drain(chat);
    expect(chat.getSearchMatchCount()).toBe(2);
    const navigate = vi.spyOn(ChatScrollController.prototype, 'navigateToElement').mockImplementation(() => undefined);
    try {
      expect(chat.navigateSearch(1)).toEqual({ index: 0, total: 2 });
      expect(chat.shadowRoot!.querySelector('.chat-search-mark')?.parentElement?.textContent).toContain('Guidance preparation');
      expect(chat.navigateSearch(1)).toEqual({ index: 1, total: 2 });
      expect(chat.shadowRoot!.querySelector('.chat-search-mark')?.closest('[data-entry-id="guide"]')).toBe(guide);
    } finally {
      navigate.mockRestore();
    }
  });

  test('preserves a visible preamble across the native text-stripped session message and full history takeover', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const sessionKey = controller.state.sessionKey;
    const sessionId = 'diagnostic-session';
    const runId = 'diagnostic-run';
    const preamble = '诊断第一步：准备读取';
    const user = { role: 'user', content: 'Run the diagnostic.', timestamp: 1_000 };
    let history: Record<string, unknown> = { messages: [user], sessionId };
    controller.state.client = { request: vi.fn(async () => history), stop: vi.fn() } as never;
    controller.state.connected = true;
    await controller.loadHistory();
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const handleEvent = gatewayEventHandler(controller);
    const emit = (seq: number, stream: string, data: Record<string, unknown>) =>
      handleEvent({
        event: 'agent',
        payload: { sessionKey, runId, seq, ts: 2_000 + seq, stream, data },
      });
    const matchingBubbles = () =>
      Array.from(chat.shadowRoot?.querySelectorAll('.chat-bubble__text') ?? []).filter(
        element => element.textContent?.trim() === preamble,
      );
    handleEvent({
      event: 'agent',
      payload: {
        sessionKey,
        runId,
        seq: 1,
        ts: 1_900,
        stream: 'lifecycle',
        data: { phase: 'start' },
      },
    });
    emit(7, 'thinking', { text: 'Execute the first step.' });
    for (const seq of [16, 18, 20]) {
      emit(seq, 'item', {
        kind: 'preamble',
        phase: seq === 20 ? 'end' : 'update',
        itemId: 'commentary-first',
        progressText: preamble,
        progressSegmentFirstSeq: 16,
        progressSegmentStartedAt: 2_016,
      });
      await chat.updateComplete;
      await frames.drain(chat);
      expect(matchingBubbles()).toHaveLength(1);
    }
    // Captured native session.message omits text, but retains Thinking/Tool calls.
    const strippedMessage = {
      role: 'assistant',
      timestamp: 2_000,
      stopReason: 'toolUse',
      openclawDelivery: { textPhaseRequiresTerminal: true },
      content: [
        { type: 'thinking', thinking: 'Execute the first step.' },
        { type: 'toolCall', id: 'echo-first', name: 'exec', arguments: { command: 'echo first' } },
      ],
      __openclaw: { runId, id: 'assistant-first', seq: 2, recordTimestampMs: 2_021 },
    };
    handleEvent({
      event: 'session.message',
      payload: {
        sessionKey,
        sessionId,
        messageId: 'assistant-first',
        messageSeq: 2,
        hasActiveRun: true,
        message: strippedMessage,
      },
    });
    expect(
      controller.state.transcript.activeTurn?.items.some(
        item => item.type === 'content' && item.text === preamble,
      ),
    ).toBe(true);
    await chat.updateComplete;
    await frames.drain(chat, () => expect(matchingBubbles()).toHaveLength(1));
    expect(matchingBubbles()).toHaveLength(1);
    emit(22, 'tool', {
      phase: 'start',
      name: 'exec',
      toolCallId: 'echo-first',
      args: { command: 'echo first' },
    });
    emit(24, 'tool', { phase: 'result', name: 'exec', toolCallId: 'echo-first', result: 'first' });
    await chat.updateComplete;
    await frames.drain(chat, () => expect(matchingBubbles()).toHaveLength(1));
    const completeMessage = {
      ...strippedMessage,
      content: [
        strippedMessage.content[0],
        { type: 'text', text: preamble },
        strippedMessage.content[1],
      ],
    };
    history = {
      messages: [
        user,
        completeMessage,
        { role: 'toolResult', toolCallId: 'echo-first', content: 'first', timestamp: 2_024 },
      ],
      sessionId,
      sessionInfo: { hasActiveRun: false, activeRunIds: [] },
    };
    handleEvent({ event: 'chat', payload: { sessionKey, runId, state: 'final' } });
    await controller.loadHistory();
    await chat.updateComplete;
    await frames.drain(chat);
    expect(matchingBubbles()).toHaveLength(1);
  });

  test('renders live preamble updates between Thinking and Tools without waiting for history', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const request = vi.fn(async () => ({
      messages: [{ role: 'user', content: 'Collect agent results.', timestamp: 1_000 }],
    }));
    controller.state.client = { request, stop: vi.fn() } as never;
    controller.state.connected = true;
    await controller.loadHistory();
    const initialRequests = request.mock.calls.length;
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const handleEvent = gatewayEventHandler(controller);
    const emit = (seq: number, stream: string, data: Record<string, unknown>) =>
      handleEvent({
        event: 'agent',
        payload: {
          sessionKey: controller.state.sessionKey,
          runId: 'run-preamble',
          seq,
          stream,
          data,
        },
      });
    const visibleReplies = () =>
      Array.from(
        chat.shadowRoot?.querySelectorAll('.chat-bubble--assistant .chat-bubble__text') ?? [],
      ).map(element => element.textContent?.trim());
    emit(7, 'thinking', { text: 'Choose five agents.' });
    await chat.updateComplete;
    await frames.drain(chat);
    expect(chat.shadowRoot?.querySelector('.chat-group--streaming-thinking')).not.toBeNull();
    emit(52, 'item', {
      kind: 'preamble',
      phase: 'update',
      itemId: 'dispatch',
      progressText: 'Dispatching',
    });
    await chat.updateComplete;
    await frames.drain(chat);
    expect(visibleReplies()).toEqual(['Dispatching']);
    emit(54, 'item', {
      kind: 'preamble',
      phase: 'end',
      itemId: 'dispatch',
      progressText: 'Dispatching five agents.',
    });
    await chat.updateComplete;
    await frames.drain(chat);
    expect(visibleReplies()).toEqual(['Dispatching five agents.']);
    emit(57, 'tool', { phase: 'start', toolCallId: 'spawn-1', name: 'sessions_spawn' });
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelector('.process-summary__tool-status--running')).not.toBeNull();
    expect(visibleReplies()).toEqual(['Dispatching five agents.']);
    emit(59, 'tool', {
      phase: 'result',
      toolCallId: 'spawn-1',
      name: 'sessions_spawn',
      result: 'accepted',
    });
    emit(141, 'thinking', { text: 'Wait for the remaining results.' });
    await chat.updateComplete;
    await frames.drain(chat);
    expect(chat.shadowRoot?.querySelector('.chat-group--streaming-thinking')).not.toBeNull();
    emit(150, 'item', {
      kind: 'preamble',
      phase: 'end',
      itemId: 'wait',
      progressText: 'Waiting for the remaining results.',
    });
    await chat.updateComplete;
    await frames.drain(chat);
    expect(visibleReplies()).toEqual([
      'Dispatching five agents.',
      'Waiting for the remaining results.',
    ]);
    emit(153, 'tool', { phase: 'start', toolCallId: 'yield-1', name: 'sessions_yield' });
    await chat.updateComplete;
    expect(visibleReplies()).toEqual([
      'Dispatching five agents.',
      'Waiting for the remaining results.',
    ]);
    expect(controller.state.transcript.activeTurn?.items.map(item => item.type)).toEqual([
      'thinking',
      'content',
      'tool',
      'thinking',
      'content',
      'tool',
    ]);
    expect(request).toHaveBeenCalledTimes(initialRequests);
  });

  test('keeps every visible reply separated while history overtakes subagent result Thinking', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const sessionKey = controller.state.sessionKey;
    const runId = 'run-subagent-results';
    const user = { role: 'user', content: 'Collect five agent results.', timestamp: 1_000 };
    let history: Record<string, unknown> = { messages: [user] };
    controller.state.client = { request: vi.fn(async () => history), stop: vi.fn() } as never;
    controller.state.connected = true;
    await controller.loadHistory();
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const handleEvent = gatewayEventHandler(controller);
    const emit = (seq: number, stream: string, data: Record<string, unknown>, id = runId) =>
      handleEvent({ event: 'agent', payload: { sessionKey, runId: id, seq, stream, data } });
    const replies = [
      'Five agents dispatched.',
      'Waiting for three agents.',
      'Two agents returned the same blessing.',
    ];
    const bubbles = () => {
      materializeDisclosureContents(chat.shadowRoot!);
      return Array.from(chat.shadowRoot?.querySelectorAll('.chat-bubble__text') ?? [])
        .map(element => element.textContent?.trim())
        .filter(text => replies.includes(text ?? ''));
    };
    emit(76, 'assistant', { text: replies[0] });
    await chat.updateComplete;
    await frames.drain(chat);
    expect(bubbles()).toEqual(replies.slice(0, 1));
    for (const [index, seq] of [
      [1, 78],
      [2, 83],
    ]) {
      history = {
        messages: [user],
        sessionInfo: { hasActiveRun: true, activeRunIds: [runId] },
        inFlightRun: {
          runId,
          text: replies.slice(0, index + 1).join(''),
          events: [{ runId, seq: seq + 1, stream: 'usage', data: {} }],
        },
      };
      await controller.loadHistory();
      await chat.updateComplete;
      await frames.drain(chat, () => expect(bubbles()).toEqual(replies.slice(0, index)));
      expect(bubbles()).toEqual(replies.slice(0, index));
      emit(seq, 'thinking', { text: `Review result ${index}.` });
      await chat.updateComplete;
      await frames.drain(chat, () => expect(bubbles()).toEqual(replies.slice(0, index)));
      expect(chat.shadowRoot?.querySelector('.chat-group--streaming-thinking')).not.toBeNull();
      const items = controller.state.transcript.activeTurn?.items ?? [];
      expect(items[items.length - 1]).toMatchObject({
        type: 'thinking',
        text: `Review result ${index}.`,
      });
      expect(bubbles()).toEqual(replies.slice(0, index));
      emit(seq + 2, 'assistant', { text: replies[index] });
      await chat.updateComplete;
      await frames.drain(chat, () => {
        for (const previous of replies.slice(0, index)) expect(bubbles()).toContain(previous);
      });
      expect(bubbles()).toEqual(replies.slice(0, index + 1));
    }
    handleEvent({
      event: 'chat',
      payload: {
        sessionKey,
        runId,
        state: 'final',
        message: { role: 'assistant', content: replies[2] },
      },
    });
    await chat.updateComplete;
    await frames.drain(chat);
    expect(bubbles()).toEqual(replies);
    history = {
      messages: [
        user,
        ...replies.map((text, index) => ({
          role: 'assistant',
          runId,
          timestamp: 2_000 + index,
          content: [
            ...(index ? [{ type: 'thinking', thinking: `Review result ${index}.` }] : []),
            { type: 'text', text },
          ],
        })),
      ],
      sessionInfo: { hasActiveRun: false, activeRunIds: [] },
    };
    await controller.loadHistory();
    await chat.updateComplete;
    await frames.drain(chat);
    expect(bubbles()).toEqual(replies);
    const announceId = 'announce:requester-settle:main:results';
    emit(1, 'lifecycle', { phase: 'start' }, announceId);
    emit(2, 'thinking', { text: 'The result was already delivered.' }, announceId);
    emit(3, 'assistant', { text: 'NO_REPLY' }, announceId);
    handleEvent({
      event: 'chat',
      payload: {
        sessionKey,
        runId: announceId,
        state: 'final',
        message: { role: 'assistant', content: 'NO_REPLY' },
      },
    });
    await chat.updateComplete;
    await frames.drain(chat);
    expect(bubbles()).toEqual(replies);
  });

  test('does not show the previous model while the next prompt is still optimistic', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    controller.state.chatMessages = [
      { role: 'user', content: 'previous prompt', timestamp: 1_000 },
      {
        role: 'assistant',
        content: 'previous answer',
        timestamp: 2_000,
        provider: 'previous-provider',
        model: 'previous-model',
      },
    ];
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(controller.state.chatMessages, { resetLoadedHistory: true });
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    controller.state.pendingUserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'next prompt' }],
      text: 'next prompt',
      timestamp: Date.now(),
    };
    controller.state.chatSending = true;
    beginAssistantTurn(
      controller.state.transcript,
      { runId: 'run-next' },
      {
        now: Date.now,
        createId: () => 'turn-next',
      },
    );
    notifyController(controller);
    await chat.updateComplete;
    await frames.drain(chat);

    expect(controller.state.visibleChatMessages).toEqual(
      expect.arrayContaining([expect.objectContaining({ model: 'previous-model' })]),
    );
    const footer = chat.shadowRoot?.querySelector('.active-turn__footer');
    expect(footer).not.toBeNull();
    expect(footer?.textContent).not.toContain('previous-provider/previous-model');
  });

  test.each([
    { source: 'agent', finish: false },
    { source: 'chat', finish: false },
    { source: 'agent', finish: true },
  ] as const)(
    'renders a large $source snapshot on the first commit without jumping (same-frame final: $finish)',
    async ({ source, finish }) => {
      const frames = createAnimationFrameHarness();
      const controller = prepareController();
      const handleEvent = gatewayEventHandler(controller);
      const chat = document.createElement('justdo-chat') as JustDoChatElement;
      mockScrollLayout(chat, () => assistantText(chat).length > 50 ? 1000 : 0);
      chat.controller = controller;
      document.body.append(chat);
      await chat.updateComplete;
      await frames.drain(chat);
      const payload = { sessionKey: controller.state.sessionKey, runId: 'run-1' };
      if (finish) {
        handleEvent({ event: 'agent', payload: {
          ...payload, seq: 1, stream: 'assistant', data: { text: '及' },
        } });
        await frames.drain(chat);
      }
      const previousTop = chat.scrollTop;
      const text = '及时显示正文。'.repeat(600);
      handleEvent({
        event: source,
        payload: {
          ...payload,
          seq: finish ? 2 : 1,
          ...(source === 'agent'
            ? { stream: 'assistant', data: { text } }
            : { state: 'delta', message: { role: 'assistant', content: text } }),
        },
      });
      if (finish) {
        handleEvent({ event: 'chat', payload: {
          ...payload, state: 'final', message: { role: 'assistant', content: text },
        } });
        await chat.updateComplete;
      } else {
        await frames.runNext(chat);
      }
      expect(assistantText(chat)).toBe(text);
      expect(chat.scrollTop).toBe(previousTop);
      expect(controller.state.transcript.activeTurn?.status).toBe(finish ? 'final' : 'running');
    },
  );

  test('follows the layout growth of a same-length native Markdown replacement', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    mockScrollLayout(chat, () => 24 * (chat.shadowRoot?.querySelectorAll('.chat-bubble__text p').length ?? 0));
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const handleEvent = gatewayEventHandler(controller);
    const before = '检查已完成。  '.repeat(100).trimEnd();
    const after = before.replaceAll('  ', '\n\n');
    const snapshot = (seq: number, text: string) => handleEvent({
      event: 'agent',
      payload: { sessionKey: controller.state.sessionKey, runId: 'replace-layout', seq,
        stream: 'assistant', data: { itemId: 'report', text, replace: true } },
    });
    snapshot(1, before);
    await frames.drain(chat);
    const previousTop = chat.scrollTop;

    snapshot(2, after);
    await frames.runNext(chat);

    expect(chat.shadowRoot?.querySelectorAll('.chat-bubble__text p').length).toBeGreaterThan(50);
    expect(chat.scrollTop).toBe(previousTop);
  });

  test('eases a large reply first displayed by native history after final', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const sessionKey = controller.state.sessionKey;
    const sessionId = 'native-session';
    controller.state.currentSessionId = sessionId;
    controller.state.transcript.sessionId = sessionId;
    controller.state.transcript.historySource = 'gateway';
    controller.state.initialHistoryReady = true;
    const historyRequest = vi.fn();
    controller.state.client = { request: historyRequest, stop: vi.fn() } as never;
    controller.state.connected = true;
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    mockScrollLayout(chat, () => assistantText(chat).length > 50 ? 1000 : 0);
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const handleEvent = gatewayEventHandler(controller);
    const owner = { sessionKey, sessionId, runId: 'report-run' };
    const scope = { id: 'answer-scope' };
    handleEvent({ event: 'agent', payload: { ...owner, seq: 1, stream: 'assistant',
      data: { itemId: 'report', assistantTextScope: scope, text: '检查' } } });
    await frames.drain(chat);
    expect(assistantText(chat)).toBe('检查');

    const finalText = '检查已完成。'.repeat(600);
    const message = { role: 'assistant', content: finalText, stopReason: 'stop',
      openclawDelivery: { messageScopeId: scope.id },
      __openclaw: { id: 'report-entry', seq: 1, runId: owner.runId } };
    historyRequest.mockResolvedValue({ sessionId, messages: [message] });
    handleEvent({ event: 'chat', payload: { ...owner, state: 'final' } });
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelector('[data-entry-id="report-entry"]')).toBeNull();
    await controller.loadHistory(true);
    await chat.updateComplete;

    expect(chat.shadowRoot?.querySelector('[data-entry-id="report-entry"]')?.textContent)
      .toContain(finalText);
    expect(chat.shadowRoot?.querySelectorAll('.chat-bubble__text')).toHaveLength(1);
    expect(chat.scrollTop).toBe(0);
  });

  test('opens the first authoritative history at the end of an already running session', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const sessionKey = controller.state.sessionKey;
    const sessionId = 'native-running';
    const runId = 'running-report';
    const startedAt = Date.now();
    controller.state.currentSessionId = sessionId;
    controller.state.transcript.sessionId = sessionId;
    controller.state.connected = true;
    controller.state.chatSending = true;
    controller.state.chatRunId = runId;
    beginAssistantTurn(controller.state.transcript, { runId, sessionId, startedAt }, {
      now: Date.now, createId: () => 'running',
    });
    const history = {
      sessionId,
      sessionInfo: { key: sessionKey, sessionId, hasActiveRun: true, activeRunIds: [runId] },
      inFlightRun: { runId, startedAt, events: [] },
      messages: [
        { role: 'assistant', content: '已完成的上一轮历史。'.repeat(300), timestamp: startedAt - 1000,
          __openclaw: { id: 'older-answer', seq: 1, runId: 'older-run' } },
        { role: 'user', content: '继续整理', timestamp: startedAt,
          __openclaw: { id: 'current-input', seq: 2, runId } },
      ],
    };
    controller.state.client = { request: vi.fn(async () => history), stop: vi.fn() } as never;
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    mockScrollLayout(chat, () => chat.shadowRoot?.querySelector('[data-entry-id="older-answer"]') ? 1600 : 0);
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);
    const generation = controller.state.transcript.historyGeneration;

    await controller.loadHistory();
    await chat.updateComplete;

    expect(controller.state.initialHistoryReady).toBe(true);
    expect(controller.state.transcript.historyGeneration).toBe(generation);
    expect(controller.state.transcript.activeTurn?.runId).toBe(runId);
    expect(chat.shadowRoot?.querySelector('[data-entry-id="older-answer"]')).not.toBeNull();
    expect(chat.scrollTop).toBe(1600);
  });

  test('smoothly follows a side reply first shown at completion', async () => {
    const frames = createAnimationFrameHarness();
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    mockScrollLayout(chat, () => chat.shadowRoot?.textContent?.includes('唯一的结尾。') ? 1000 : 0);
    const runId = 'side-report';
    const prompt = { id: runId + ':user', role: 'user', content: '总结一下', __openclaw: { runId } };
    chat.messages = [prompt];
    chat.isStreaming = true;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);

    const finalText = '这是一段很长的回复。'.repeat(100) + '唯一的结尾。';
    chat.messages = [prompt, { id: runId + ':assistant', role: 'assistant', content: finalText,
      __openclaw: { runId } }];
    chat.isStreaming = false;
    await chat.updateComplete;

    expect(chat.shadowRoot?.querySelector('.chat-history-row .chat-group--assistant .chat-bubble__text')?.textContent)
      .toContain(finalText);
    expect(chat.scrollTop).toBe(0);
  });

  test('keeps the visible side reply in place as completion removes the live process rows', async () => {
    const frames = createAnimationFrameHarness();
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const runId = 'side-report';
    const rowKey = 'live-side-answer';
    const messageId = 'provided-by-the-side-host';
    const prompt = { id: 'side-user', role: 'user', content: '总结一下', __openclaw: { runId } };
    chat.messages = [prompt];
    chat.directReply = { runId, messageId };
    chat.isStreaming = true;
    const text = '这是一段很长的回复。'.repeat(100) + '唯一的结尾。';
    mockScrollLayout(chat, () => chat.shadowRoot?.textContent?.includes('唯一的结尾。') ? 1000 : 0);
    const measure = HTMLElement.prototype.getBoundingClientRect;
    const answerBounds = (position: number) => new DOMRect(0, position - chat.scrollTop, 500, 1000);
    const checked = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.groupKey === rowKey) return answerBounds(160);
        if (this.matches('.chat-history-row[data-reading-anchor]')) return answerBounds(48);
        return measure.call(this);
      },
    );
    try {
      document.body.append(chat);
      await chat.updateComplete;
      await frames.drain(chat);
      const turn = beginAssistantTurn(createChatTranscriptState('agent:main:side-chat', 'native-side'), {
        runId, startedAt: 1,
      }, { now: () => 1, createId: () => 'side-turn' });
      turn.items.push(
        { id: 'side-process', type: 'thinking', status: 'completed', runId, text: '核对报告',
          firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 1 },
        { id: rowKey, type: 'content', status: 'streaming', runId, text, sourceMode: 'delta',
          firstSeq: 2, lastSeq: 2, startedAt: 1, updatedAt: 1 },
      );
      chat.activeTurn = turn;
      await chat.updateComplete;
      const live = chat.shadowRoot!.querySelector<HTMLElement>('[data-group-key="' + rowKey + '"]')!;
      expect(live.textContent).toContain(text);
      expect(chat.scrollTop).toBe(0);
      const time = performance.now();
      for (let step = 1; step < 20 && chat.scrollTop < 120; step += 1) {
        await frames.runNext(chat, time + step * 16);
      }
      const offset = live.getBoundingClientRect().top;
      expect(chat.scrollTop).toBeGreaterThanOrEqual(120);
      expect(chat.scrollTop).toBeLessThan(1000);

      chat.messages = [prompt, { id: messageId, role: 'assistant', content: text, __openclaw: { runId } }];
      chat.activeTurn = null;
      chat.isStreaming = false;
      await chat.updateComplete;

      const durable = chat.shadowRoot!.querySelector<HTMLElement>('.chat-history-row[data-reading-anchor]')!;
      expect(durable.textContent).toContain(text);
      expect(durable.getBoundingClientRect().top).toBeCloseTo(offset);
    } finally {
      checked.mockRestore();
    }
  });

  test('renders the latest burst snapshot on the first frame and avoids history duplication', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const handleEvent = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const searchMatchCounts: number[] = [];
    chat.searchQuery = '世界';
    chat.addEventListener('search-match-count-change', event => {
      searchMatchCounts.push((event as CustomEvent<{ total: number }>).detail.total);
    });
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);

    handleEvent({
      event: 'agent',
      payload: {
        session: controller.state.sessionKey,
        runId: 'run-1',
        seq: 1,
        stream: 'assistant',
        data: { text: '你' },
      },
    });
    handleEvent({
      event: 'agent',
      payload: {
        session: controller.state.sessionKey,
        runId: 'run-1',
        seq: 2,
        stream: 'assistant',
        data: { text: '你好' },
      },
    });

    expect(controller.state.transcript.activeTurn?.items).toMatchObject([
      { type: 'content', text: '你好' },
    ]);
    expect(assistantText(chat)).toBe('');

    await frames.runNext(chat);
    expect(assistantText(chat)).toBe('你好');
    await frames.drain(chat);

    handleEvent({
      event: 'chat',
      payload: {
        sessionKey: controller.state.sessionKey,
        runId: 'run-1',
        state: 'final',
        message: { role: 'assistant', content: '你好，世界！' },
      },
    });
    await chat.updateComplete;

    expect(controller.state.transcript.activeTurn?.status).toBe('final');
    expect(assistantText(chat)).toBe('你好，世界！');
    expect(chat.shadowRoot?.querySelector('.chat-group--streaming')).toBeNull();
    expect(chat.shadowRoot?.querySelector('.chat-container')?.getAttribute('aria-busy')).toBe(
      'false',
    );

    const authoritativeHistory = [{ role: 'assistant', content: '你好，世界！', runId: 'run-1' }];
    controller.state.chatMessages = authoritativeHistory;
    controller.state.visibleChatMessages = authoritativeHistory;
    controller.state.transcript.persistedMessages = authoritativeHistory;
    controller.state.transcript.activeTurn = null;
    notifyController(controller);
    await chat.updateComplete;

    expect(assistantText(chat)).toBe('你好，世界！');
    expect(chat.shadowRoot?.querySelectorAll('.chat-bubble__text')).toHaveLength(1);

    await frames.drain(chat);
    expect(assistantText(chat)).toBe('你好，世界！');
    expect(searchMatchCounts[searchMatchCounts.length - 1]).toBe(1);
    expect(chat.shadowRoot?.querySelector('.chat-group--streaming')).toBeNull();
    expect(chat.shadowRoot?.querySelector('.chat-container')?.getAttribute('aria-busy')).toBe(
      'false',
    );
  });

  test('flushes queued assistant text before rendering the following Tool', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const handleEvent = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);

    handleEvent({
      event: 'agent',
      payload: {
        session: controller.state.sessionKey,
        runId: 'run-1',
        seq: 1,
        stream: 'assistant',
        data: { text: '先完成这段正文' },
      },
    });
    expect(assistantText(chat)).toBe('');

    handleEvent({
      event: 'agent',
      payload: {
        session: controller.state.sessionKey,
        runId: 'run-1',
        seq: 2,
        stream: 'tool',
        data: { phase: 'start', toolCallId: 'call-1', name: 'exec' },
      },
    });
    await chat.updateComplete;

    expect(assistantText(chat)).toBe('先完成这段正文');
    expect(chat.shadowRoot?.querySelector('.process-summary__tool-title strong')?.textContent).toBe(
      'Exec',
    );
  });

  test('seeds an existing background stream when returning to its session', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const firstSessionKey = controller.state.sessionKey;
    const secondSessionKey = 'agent:main:justdo:streaming-test-2';
    const handleEvent = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);

    handleEvent({
      event: 'agent',
      payload: {
        session: firstSessionKey,
        runId: 'run-1',
        seq: 1,
        stream: 'assistant',
        data: { text: '已经看到' },
      },
    });
    await frames.drain(chat);
    expect(assistantText(chat)).toBe('已经看到');

    await controller.switchSession(secondSessionKey);
    await chat.updateComplete;
    expect(assistantText(chat)).toBe('');

    handleEvent({
      event: 'agent',
      payload: {
        session: firstSessionKey,
        runId: 'run-1',
        seq: 2,
        stream: 'assistant',
        data: { text: '已经看到并在后台完成' },
      },
    });

    await controller.switchSession(firstSessionKey);
    await chat.updateComplete;

    expect(assistantText(chat)).toBe('已经看到并在后台完成');
    await frames.drain(chat);
    expect(assistantText(chat)).toBe('已经看到并在后台完成');
  });

  test('flushes terminal Mermaid content before enhancing it', async () => {
    const frames = createAnimationFrameHarness();
    const controller = prepareController();
    const handleEvent = gatewayEventHandler(controller);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    document.body.append(chat);
    await chat.updateComplete;
    await frames.drain(chat);

    handleEvent({
      event: 'agent',
      payload: {
        session: controller.state.sessionKey,
        runId: 'run-1',
        seq: 1,
        stream: 'assistant',
        data: { text: 'diagram' },
      },
    });
    await frames.drain(chat);

    handleEvent({
      event: 'chat',
      payload: {
        sessionKey: controller.state.sessionKey,
        runId: 'run-1',
        state: 'final',
        message: {
          role: 'assistant',
          content: 'diagram\n\n```mermaid\nflowchart LR\nA-->B\n```',
        },
      },
    });
    await chat.updateComplete;

    expect(chat.shadowRoot?.querySelector('.mermaid-block')).not.toBeNull();

    await frames.drain(chat);
    await Promise.resolve();

    expect(
      chat.shadowRoot?.querySelector('.mermaid-block[data-mermaid-rendered="true"]'),
    ).not.toBeNull();
  });
});
