/** @vitest-environment jsdom */

import './justdo-chat';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { ChatScrollController } from '@/libs/openclaw-chat/controllers/chat-scroll-controller';
import { ChatController } from '@/libs/openclaw-chat/gateway/chat-controller';

import type { JustDoChatElement } from './justdo-chat';

function notifyController(controller: ChatController): void {
  (controller as unknown as { notify(): void }).notify();
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('justdo-chat last user message actions', () => {
  test('quotes with the native session key while display preferences use a physical identity', async () => {
    const controller = new ChatController();
    const sessionKey = 'agent:main:quote-session';
    controller.state.sessionKey = sessionKey;
    controller.state.currentSessionId = 'quote-physical-session';
    controller.state.connected = true;
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(
      [{ role: 'assistant', content: 'Reply to quote', __openclaw: { id: 'reply' } }],
      { resetLoadedHistory: true },
    );
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const onQuote = vi.fn();
    chat.controller = controller;
    chat.onMessageQuote = onQuote;
    document.body.append(chat);
    await chat.updateComplete;
    const root = chat.shadowRoot!;
    const source = root.querySelector<HTMLElement>('[data-assistant-entry="reply"]')!;
    expect(source).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(source);
    Object.defineProperty(root, 'getSelection', {
      value: () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => range }),
    });
    for (const target of ['composer', 'side-chat'] as const) {
      source.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      root
        .querySelectorAll<HTMLButtonElement>('[role=menuitem]')
        [target === 'composer' ? 1 : 2].click();
      expect(onQuote).toHaveBeenLastCalledWith(
        expect.objectContaining({
          sessionKey,
          entryId: 'reply',
          text: expect.stringContaining('Reply to quote'),
        }),
        target,
      );
    }
    chat.remove();
    controller.disconnect();
  });

  test('only exposes actions for the latest persisted user message while idle', async () => {
    const controller = new ChatController();
    const messages = [
      {
        role: 'user',
        content: 'first prompt',
        timestamp: 1,
        __openclaw: { id: 'user-1', seq: 1 },
      },
      {
        role: 'assistant',
        content: 'first reply',
        timestamp: 2,
        __openclaw: { id: 'assistant-1', seq: 2 },
      },
      {
        role: 'user',
        content: 'latest prompt',
        timestamp: 3,
        __openclaw: { id: 'user-2', seq: 3 },
      },
      {
        role: 'assistant',
        content: 'latest reply',
        timestamp: 4,
        __openclaw: { id: 'assistant-2', seq: 4 },
      },
    ];
    controller.state.sessionKey = 'agent:main:justdo:session-1';
    controller.state.connected = true;
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(messages, { resetLoadedHistory: true });
    const onAction = vi.fn().mockResolvedValue(true);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    chat.onLastUserMessageAction = onAction;
    document.body.append(chat);
    await chat.updateComplete;

    const buttons = chat.shadowRoot?.querySelectorAll<HTMLButtonElement>('.user-message-action');
    const actions = chat.shadowRoot?.querySelector<HTMLElement>('.user-message-actions');
    expect(buttons).toHaveLength(2);
    expect(actions).not.toBeNull();
    expect(getComputedStyle(actions as HTMLElement).pointerEvents).toBe('auto');
    buttons?.[0]?.click();
    await chat.updateComplete;
    expect(onAction).not.toHaveBeenCalled();
    const editor = chat.shadowRoot?.querySelector<HTMLTextAreaElement>(
      '.user-message-editor__input',
    );
    expect(editor?.value).toBe('latest prompt');

    editor!.value = 'corrected prompt';
    editor!.dispatchEvent(new InputEvent('input', { bubbles: true }));
    chat.shadowRoot?.querySelector<HTMLButtonElement>('.user-message-editor__submit')?.click();
    await vi.waitFor(() => {
      expect(onAction).toHaveBeenCalledWith('edit', 'user-2', 'corrected prompt');
    });
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelector('.user-message-editor')).toBeNull();

    controller.state.chatSending = true;
    notifyController(controller);
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelectorAll('.user-message-action')).toHaveLength(0);
  });

  test('cancels inline editing without mutating message history', async () => {
    const controller = new ChatController();
    controller.state.sessionKey = 'agent:main:justdo:session-1';
    controller.state.connected = true;
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(
      [{ role: 'user', content: 'original', __openclaw: { id: 'user-1' } }],
      { resetLoadedHistory: true },
    );
    const onAction = vi.fn().mockResolvedValue(true);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    chat.onLastUserMessageAction = onAction;
    document.body.append(chat);
    await chat.updateComplete;

    chat.shadowRoot?.querySelector<HTMLButtonElement>('.user-message-action')?.click();
    await chat.updateComplete;
    chat.shadowRoot
      ?.querySelector<HTMLButtonElement>('.user-message-editor__actions button')
      ?.click();
    await chat.updateComplete;

    expect(onAction).not.toHaveBeenCalled();
    expect(chat.shadowRoot?.querySelector('.user-message-editor')).toBeNull();
    expect(chat.shadowRoot?.textContent).toContain('original');
  });

  test('offers assistant fork only after the latest reset', async () => {
    const controller = new ChatController();
    controller.state.sessionKey = 'agent:main:justdo:session-1';
    controller.state.connected = true;
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(
      [
        {
          role: 'user',
          content: 'plan this',
          runId: 'plan-run',
          __openclaw: { id: 'planning-user' },
        },
        {
          role: 'assistant',
          content: 'the plan',
          runId: 'plan-run',
          __openclaw: { id: 'planning-assistant' },
        },
        {
          role: 'system',
          content: '',
          __openclaw: { id: 'context-reset', kind: 'reset' },
        },
        {
          role: 'user',
          content: 'implementation prompt',
          runId: 'implementation-run',
          __openclaw: { id: 'implementation-user' },
        },
        {
          role: 'assistant',
          content: 'implementation result',
          runId: 'implementation-run',
          __openclaw: { id: 'implementation-assistant' },
        },
      ],
      { resetLoadedHistory: true },
    );
    const onFork = vi.fn().mockResolvedValue(true);
    const onAction = vi.fn().mockResolvedValue(true);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    chat.runTimings = [
      {
        id: 'plan-timing',
        sessionId: 'session-1',
        clientTurnId: 'plan-run',
        rootRunId: 'plan-run',
        startedAt: 1,
        endedAt: 2,
        state: 'completed',
      },
      {
        id: 'implementation-timing',
        sessionId: 'session-1',
        clientTurnId: 'implementation-run',
        rootRunId: 'implementation-run',
        startedAt: 3,
        endedAt: 4,
        state: 'completed',
      },
    ];
    chat.onAssistantMessageFork = onFork;
    chat.onLastUserMessageAction = onAction;
    document.body.append(chat);
    await chat.updateComplete;

    expect(chat.shadowRoot?.querySelectorAll('.user-message-action--edit')).toHaveLength(1);
    expect(chat.shadowRoot?.querySelectorAll('.user-message-action--withdraw')).toHaveLength(1);
    const forkButtons = chat.shadowRoot?.querySelectorAll<HTMLButtonElement>(
      '.assistant-message-action--fork',
    );
    expect(forkButtons).toHaveLength(1);
    forkButtons?.[0]?.click();
    expect(onFork).toHaveBeenCalledWith('implementation-assistant');
    const scrollIntoView = vi.fn();
    const sourceRow = [
      ...(chat.shadowRoot?.querySelectorAll<HTMLElement>('.chat-history-row') ?? []),
    ].find(row => row.dataset.entryId === 'implementation-assistant');
    Object.defineProperty(sourceRow!, 'scrollIntoView', { value: scrollIntoView });

    expect(chat.revealMessage('implementation-assistant')).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'center',
      inline: 'nearest',
    });

    controller.state.chatSending = true;
    notifyController(controller);
    await chat.updateComplete;

    expect(chat.shadowRoot?.querySelectorAll('.user-message-action')).toHaveLength(0);
    const streamingForkButtons = chat.shadowRoot?.querySelectorAll<HTMLButtonElement>(
      '.assistant-message-action--fork',
    );
    expect(streamingForkButtons).toHaveLength(1);
    streamingForkButtons?.[0]?.click();
    expect(onFork).toHaveBeenCalledTimes(2);
    expect(onFork).toHaveBeenLastCalledWith('implementation-assistant');
  });

  test('hides edit and withdraw when a native reset follows the last user message', async () => {
    const controller = new ChatController();
    controller.state.sessionKey = 'agent:main:justdo:session-1';
    controller.state.connected = true;
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(
      [
        { role: 'user', content: 'plan this', __openclaw: { id: 'planning-user' } },
        {
          role: 'system',
          content: '',
          __openclaw: { id: 'plan-reset', kind: 'reset' },
        },
        { role: 'assistant', content: 'implementation finished', __openclaw: { id: 'result' } },
      ],
      { resetLoadedHistory: true },
    );
    const onAction = vi.fn().mockResolvedValue(true);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    chat.onLastUserMessageAction = onAction;
    document.body.append(chat);
    await chat.updateComplete;

    expect(chat.shadowRoot?.querySelector('.user-message-action--edit')).toBeNull();
    expect(chat.shadowRoot?.querySelector('.user-message-action--withdraw')).toBeNull();
  });

  test('offers fork for a completed receipt and for a persisted reply without a receipt', async () => {
    const controller = new ChatController();
    controller.state.sessionKey = 'agent:main:justdo:session-1';
    controller.state.connected = true;
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(
      [
        {
          role: 'user',
          content: 'first',
          __openclaw: { id: 'user-1', runId: 'run-1' },
        },
        {
          role: 'assistant',
          content: 'reply',
          __openclaw: { id: 'assistant-1', runId: 'run-1' },
        },
        {
          role: 'user',
          content: 'second',
          __openclaw: { id: 'user-2' },
        },
        {
          role: 'assistant',
          content: 'second reply',
          stopReason: 'stop',
          __openclaw: { id: 'assistant-2' },
        },
        {
          role: 'user',
          content: 'third',
          __openclaw: { id: 'user-3', runId: 'run-3' },
        },
        {
          role: 'assistant',
          content: 'partial output preserved during recovery',
          __openclaw: { id: 'assistant-3', runId: 'run-3' },
        },
      ],
      { resetLoadedHistory: true },
    );
    const onFork = vi.fn();
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    chat.runTimings = [
      {
        id: 'timing-1',
        sessionId: 'session-1',
        clientTurnId: 'run-1',
        rootRunId: 'run-1',
        startedAt: 1,
        endedAt: 2,
        state: 'completed',
      },
    ];
    chat.onAssistantMessageFork = onFork;
    document.body.append(chat);
    await chat.updateComplete;

    const forkButtons = chat.shadowRoot?.querySelectorAll<HTMLButtonElement>(
      '.assistant-message-action--fork',
    );
    expect(forkButtons).toHaveLength(2);
    forkButtons?.[0]?.click();
    forkButtons?.[1]?.click();
    expect(onFork).toHaveBeenNthCalledWith(1, 'assistant-1');
    expect(onFork).toHaveBeenNthCalledWith(2, 'assistant-2');
  });

  test.each(['aborted', 'failed'] as const)(
    'does not offer fork after an %s assistant run',
    async state => {
      const controller = new ChatController();
      controller.state.sessionKey = 'agent:main:justdo:session-1';
      controller.state.connected = true;
      (
        controller as unknown as {
          setCurrentSessionMessages(
            messages: unknown[],
            options: { resetLoadedHistory: boolean },
          ): void;
        }
      ).setCurrentSessionMessages(
        [
          { role: 'user', content: 'try this', runId: 'run-1', __openclaw: { id: 'user-1' } },
          {
            role: 'assistant',
            content: 'partial result',
            stopReason: 'stop',
            runId: 'run-1',
            __openclaw: { id: 'assistant-1' },
          },
        ],
        { resetLoadedHistory: true },
      );
      const chat = document.createElement('justdo-chat') as JustDoChatElement;
      chat.controller = controller;
      chat.runTimings = [
        {
          id: 'timing-1',
          sessionId: 'session-1',
          clientTurnId: 'run-1',
          rootRunId: 'run-1',
          startedAt: 1,
          endedAt: 2,
          state,
        },
      ];
      chat.onAssistantMessageFork = vi.fn();
      document.body.append(chat);
      await chat.updateComplete;

      expect(chat.shadowRoot?.querySelector('.assistant-message-action--fork')).toBeNull();
    },
  );

  test('allows a completed assistant response to fork in the active context', async () => {
    const controller = new ChatController();
    controller.state.sessionKey = 'agent:main:justdo:session-1';
    controller.state.connected = true;
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(
      [
        {
          role: 'user',
          content: 'plan this',
          runId: 'plan-run',
          __openclaw: { id: 'planning-user' },
        },
        {
          role: 'assistant',
          content: 'draft plan',
          runId: 'plan-run',
          __openclaw: { id: 'planning-assistant' },
        },
      ],
      { resetLoadedHistory: true },
    );
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    chat.runTimings = [
      {
        id: 'plan-timing',
        sessionId: 'session-1',
        clientTurnId: 'plan-run',
        rootRunId: 'plan-run',
        startedAt: 1,
        endedAt: 2,
        state: 'completed',
      },
    ];
    chat.onAssistantMessageFork = vi.fn();
    document.body.append(chat);
    await chat.updateComplete;

    expect(chat.shadowRoot?.querySelectorAll('.assistant-message-action--fork')).toHaveLength(1);
  });

  test('does not reveal a retired entry through loaded history after reset', async () => {
    const controller = new ChatController();
    controller.state.sessionKey = 'agent:main:justdo:session-1';
    controller.state.connected = true;
    const messages = [
      {
        role: 'user',
        content: 'old planning prompt',
        __openclaw: { id: 'planning-user', runId: 'planning-run' },
      },
      {
        role: 'assistant',
        content: 'old planning reply',
        __openclaw: { id: 'planning-assistant', runId: 'planning-run' },
      },
      ...Array.from({ length: 788 }, (_, index) => ({
        role: 'system',
        content: '',
        __openclaw: { id: `filler-${index}` },
      })),
      {
        role: 'system',
        content: '',
        __openclaw: { id: 'context-reset', kind: 'reset' },
      },
      {
        role: 'user',
        content: 'implementation prompt',
        __openclaw: { id: 'implementation-user', runId: 'implementation-run' },
      },
    ];
    (
      controller as unknown as {
        setCurrentSessionMessages(
          messages: unknown[],
          options: { resetLoadedHistory: boolean },
        ): void;
      }
    ).setCurrentSessionMessages(messages, { resetLoadedHistory: true });
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    chat.runTimings = [
      {
        id: 'planning-timing',
        sessionId: 'session-1',
        clientTurnId: 'planning-run',
        rootRunId: 'planning-run',
        startedAt: 1,
        endedAt: 2,
        state: 'completed',
      },
    ];
    chat.onAssistantMessageFork = vi.fn();
    document.body.append(chat);
    await chat.updateComplete;

    const navigate = vi.spyOn(ChatScrollController.prototype, 'navigateToElement')
      .mockImplementation(() => undefined);
    try {
      expect(chat.revealMessage('planning-assistant')).toBe(false);
    } finally {
      navigate.mockRestore();
    }
    expect(chat.shadowRoot?.querySelector('[data-entry-id="planning-assistant"]')).toBeNull();
    expect(chat.shadowRoot?.textContent).toContain('implementation prompt');
    expect(chat.shadowRoot?.textContent).not.toContain('old planning reply');
    expect(chat.shadowRoot?.querySelector('.assistant-message-action--fork')).toBeNull();
  });

  test('does not expose actions while disconnected or when the latest user entry is pending', async () => {
    const controller = new ChatController();
    controller.state.sessionKey = 'agent:main:justdo:session-1';
    const setMessages = (messages: unknown[]) =>
      (
        controller as unknown as {
          setCurrentSessionMessages(
            messages: unknown[],
            options: { resetLoadedHistory: boolean },
          ): void;
        }
      ).setCurrentSessionMessages(messages, { resetLoadedHistory: true });
    setMessages([{ role: 'user', content: 'persisted', __openclaw: { id: 'persisted-user' } }]);
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.controller = controller;
    chat.onLastUserMessageAction = vi.fn();
    document.body.append(chat);
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelectorAll('.user-message-action')).toHaveLength(0);

    controller.state.connected = true;
    setMessages([
      { role: 'user', content: 'persisted', __openclaw: { id: 'persisted-user' } },
      { role: 'user', content: 'pending', __openclaw: { kind: 'pending-send' } },
    ]);
    notifyController(controller);
    await chat.updateComplete;
    expect(chat.shadowRoot?.querySelectorAll('.user-message-action')).toHaveLength(0);
  });
});

test('offline full-output requests finish immediately and remain retryable', async () => {
  const controller = new ChatController();
  const request = vi.fn();
  controller.state.client = { request } as unknown as NonNullable<typeof controller.state.client>;
  controller.state.sessionKey = 'agent:main:justdo:offline';
  controller.state.connected = false;
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.controller = controller;
  document.body.append(chat);
  await chat.updateComplete;
  const complete = vi.fn();
  chat.dispatchEvent(
    new CustomEvent('tool-output-request', {
      detail: { runId: 'r', toolCallId: 't', messageId: 'm', isCurrent: () => true, complete },
    }),
  );
  expect(complete).toHaveBeenCalledWith(null);
  expect(request).not.toHaveBeenCalled();
});

test('discards full-output responses after the native session identity changes', async () => {
  const controller = new ChatController();
  let resolveRequest!: (value: unknown) => void;
  const request = vi.fn(
    () =>
      new Promise(resolve => {
        resolveRequest = resolve;
      }),
  );
  controller.state.client = { request } as unknown as NonNullable<typeof controller.state.client>;
  controller.state.sessionKey = 'agent:main:justdo:reset';
  controller.state.currentSessionId = 'old-session';
  controller.state.connected = true;
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  chat.controller = controller;
  document.body.append(chat);
  await chat.updateComplete;
  const complete = vi.fn();
  chat.dispatchEvent(
    new CustomEvent('tool-output-request', {
      detail: { runId: 'r', toolCallId: 't', messageId: 'm', isCurrent: () => true, complete },
    }),
  );
  expect(request).toHaveBeenCalledTimes(1);
  controller.state.currentSessionId = 'new-session';
  resolveRequest({
    ok: true,
    message: { role: 'toolResult', toolCallId: 't', content: 'old output' },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(complete).not.toHaveBeenCalled();
});
