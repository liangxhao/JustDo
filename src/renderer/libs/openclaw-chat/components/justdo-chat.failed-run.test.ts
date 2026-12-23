/** @vitest-environment jsdom */

import './justdo-chat';

import { PRODUCT_NAME } from '@shared/productMetadata';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { ChatScrollController } from '@/libs/openclaw-chat/controllers/chat-scroll-controller';
import type { GatewayClient } from '@/libs/openclaw-chat/gateway/client';
import { hydrateTruncatedHistoryMessages } from '@/libs/openclaw-chat/gateway/history/chat-history-protocol';
import {
  beginAssistantTurn,
  createChatTranscriptState,
} from '@/libs/openclaw-chat/model/chat-transcript-state';
import { reconcileHistory } from '@/libs/openclaw-chat/model/history/history-reconciler';
import { FAILED_RUN_MESSAGE_FLAG } from '@/libs/openclaw-chat/model/turn/failed-run-message';
import { normalizeGatewayHistoryForDisplay } from '@/libs/openclaw-chat/pipeline/history-display-normalizer';
import type { GatewayMessage } from '@/libs/openclaw-chat/types';
import { i18nService } from '@/services/i18n';

import type { JustDoChatElement } from './justdo-chat';
import type { TerminalErrorMessage } from './timeline/terminal-error-message';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('justdo-chat failed runs', () => {
  test('folds finished work before a terminal error that arrives without reply text', async () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const turn = beginAssistantTurn(state, { runId: 'run-1' }, {
      now: () => 1,
      createId: prefix => `${prefix}-1`,
    });
    const base = { runId: turn.runId, firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 2 };
    turn.items.push(
      { ...base, id: 'thinking', type: 'thinking', status: 'completed', text: 'Checking.' },
      { ...base, id: 'tool', type: 'tool', status: 'completed', name: 'exec', toolCallId: 'call-1' },
    );
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.activeTurn = turn;
    document.body.append(chat);
    await chat.updateComplete;
    const root = chat.shadowRoot!;
    expect(root.querySelectorAll('[data-live-process-id]')).toHaveLength(2);
    expect(root.querySelector('.process-summary-group')).toBeNull();

    const message = 'The provider returned an incomplete response.';
    chat.activeTurn = {
      ...turn,
      status: 'error',
      items: [...turn.items, { ...base, id: 'terminal', type: 'terminal', status: 'error', message }],
    };
    await chat.updateComplete;
    const summary = root.querySelector<HTMLDetailsElement>('.process-summary-group')!;
    const error = root.querySelector<TerminalErrorMessage>('chat-terminal-error')!;
    await error.updateComplete;
    expect(summary.open).toBe(false);
    expect(root.querySelectorAll('[data-live-process-id]')).toHaveLength(0);
    expect([...summary.querySelectorAll('.process-summary__count')].map(count => count.textContent))
      .toEqual(['1', '1']);
    expect(summary.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(error.querySelector('.process-terminal__error-text')?.textContent).toBe(message);
  });

  test('hands a repeated-tool failure to one historical error row and preserves earlier output', async () => {
    const error = 'OpenClaw stopped this turn: the model called read with the same arguments 20 times in a row. Send a new message to continue.';
    const body = 'Checking the environment first.';
    const state = createChatTranscriptState('session-1', 'sid-1');
    const turn = beginAssistantTurn(state, { runId: 'run-1' }, {
      now: () => 1,
      createId: prefix => `${prefix}-1`,
    });
    turn.status = 'error';
    const base = { runId: turn.runId, firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 2 };
    turn.items.push(
      { ...base, id: 'reply', type: 'content', status: 'completed', text: body, sourceMode: 'snapshot' },
      { ...base, id: 'notice', type: 'content', status: 'completed', text: error, sourceMode: 'snapshot' },
      { ...base, id: 'terminal', type: 'terminal', status: 'error', message: error },
    );
    const nativeMessages = [
      {
        role: 'assistant', content: [{ type: 'text', text: body }], stopReason: 'toolUse',
        __openclaw: { id: 'reply-1', runId: turn.runId },
      },
      {
        role: 'assistant', content: [{ type: 'text', text: error }], stopReason: 'error',
        __openclaw: { id: 'failure-1', runId: turn.runId },
      },
    ];
    const original = structuredClone(nativeMessages);
    const hydrated = await hydrateTruncatedHistoryMessages({
      request: vi.fn().mockResolvedValue({
        failureDetails: { 'failure-1': { errorMessage: error, emptyContent: true } },
      }),
    } as unknown as GatewayClient, nativeMessages, 'session-1');
    const messages = await normalizeGatewayHistoryForDisplay(hydrated, {
      sessionKey: 'session-1', sessionId: 'sid-1', includeFailedRunOverlays: false,
    });
    const result = reconcileHistory(state, {
      request: { sessionKey: 'session-1', sessionId: 'sid-1', historyGeneration: state.historyGeneration },
      source: 'gateway', messages,
    });
    expect(result.activeTurnTakeover).toBe('retired');
    expect(state.activeTurn).toBeNull();
    expect(nativeMessages).toEqual(original);
    expect(turn.items[1]).toMatchObject({ text: error });

    for (let mount = 0; mount < 2; mount += 1) {
      const chat = document.createElement('justdo-chat') as JustDoChatElement;
      chat.messages = result.messages as GatewayMessage[];
      chat.activeTurn = state.activeTurn;
      document.body.append(chat);
      await chat.updateComplete;
      await chat.shadowRoot!.querySelector<TerminalErrorMessage>('chat-terminal-error')!.updateComplete;
      const displayedError = error.replace('OpenClaw', PRODUCT_NAME);
      expect(chat.shadowRoot!.querySelectorAll('.chat-avatar.error')).toHaveLength(1);
      expect(chat.shadowRoot!.querySelectorAll('.process-terminal--error')).toHaveLength(1);
      expect(chat.shadowRoot!.querySelector('.process-terminal__error-text')?.textContent).toBe(displayedError);
      expect(chat.shadowRoot!.textContent?.split('the same arguments 20 times')).toHaveLength(2);
      expect(chat.shadowRoot!.textContent?.split(body)).toHaveLength(2);
      chat.remove();
    }
  });

  test('keeps one summary and model diagnostic before and after a session remount', async () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const turn = beginAssistantTurn(state, { runId: 'run-1' }, {
      now: () => 1,
      createId: prefix => `${prefix}-1`,
    });
    const summary =
      "⚠️ OpenClaw couldn't finish this reply. For details, open Settings → Logs in the Control UI or run `openclaw logs --follow` in your terminal.";
    const detail = 'The provider returned an incomplete response.';
    turn.status = 'error';
    const terminal = {
      id: 'terminal',
      runId: turn.runId,
      firstSeq: 2,
      lastSeq: 2,
      startedAt: 1,
      updatedAt: 2,
      type: 'terminal' as const,
      status: 'error' as const,
      message: summary,
    };
    turn.items.push(terminal);
    const nativeMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: summary }],
      stopReason: 'error',
      __openclaw: { id: 'failure-1', runId: turn.runId },
    };
    const hydrated = await hydrateTruncatedHistoryMessages({
      request: vi.fn().mockResolvedValue({
        failureDetails: { 'failure-1': { emptyContent: true, errorMessage: detail } },
      }),
    } as unknown as GatewayClient, [nativeMessage], 'session-1');
    const failures = await normalizeGatewayHistoryForDisplay(hydrated, {
      sessionKey: 'session-1', sessionId: 'sid-1',
    }) as GatewayMessage[];
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.activeTurn = turn;
    document.body.append(chat);
    await chat.updateComplete;
    chat.messages = failures;
    await chat.updateComplete;
    await chat.shadowRoot!.querySelector<TerminalErrorMessage>('chat-terminal-error')!.updateComplete;
    const expected = `${PRODUCT_NAME} couldn't finish this reply: ${detail}`;
    expect(chat.shadowRoot!.querySelectorAll('.chat-avatar.error')).toHaveLength(1);
    expect(chat.shadowRoot!.querySelector('.process-terminal__error-text')?.textContent).toBe(expected);

    terminal.message = 'Session writer lost ownership';
    chat.requestUpdate();
    await chat.updateComplete;
    await chat.shadowRoot!.querySelector<TerminalErrorMessage>('chat-terminal-error')!.updateComplete;
    expect(chat.shadowRoot!.querySelectorAll('.chat-avatar.error')).toHaveLength(1);
    expect(chat.shadowRoot!.querySelector('.process-terminal__error-text')?.textContent)
      .toContain('Session writer lost ownership');
    expect(chat.shadowRoot!.querySelector('.process-terminal__error-text')?.textContent)
      .toContain(detail);
    terminal.message = summary;
    chat.requestUpdate();
    await chat.updateComplete;
    expect(chat.shadowRoot!.querySelectorAll('.chat-avatar.error')).toHaveLength(1);

    chat.activeTurn = null;
    await chat.updateComplete;
    await chat.shadowRoot!.querySelector<TerminalErrorMessage>('chat-terminal-error')!.updateComplete;
    expect(chat.shadowRoot!.querySelectorAll('.chat-avatar.error')).toHaveLength(1);
    expect(chat.shadowRoot!.querySelector('.process-terminal__error-text')?.textContent).toBe(expected);
    chat.remove();
    const restored = document.createElement('justdo-chat') as JustDoChatElement;
    restored.messages = failures;
    document.body.append(restored);
    await restored.updateComplete;
    await restored.shadowRoot!.querySelector<TerminalErrorMessage>('chat-terminal-error')!.updateComplete;
    expect(restored.shadowRoot!.querySelectorAll('.chat-avatar.error')).toHaveLength(1);
    expect(restored.shadowRoot!.querySelector('.process-terminal__error-text')?.textContent).toBe(expected);
    expect(turn.items[0]).toMatchObject({ message: summary });
    expect(nativeMessage.content).toEqual([{ type: 'text', text: summary }]);
    expect(failures[0].errorMessage).toBe(detail);
    expect(turn.status).toBe('error');
  });

  test('does not invent a summary when the native failure has only a cause', async () => {
    const detail = 'The provider returned an incomplete response.';
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = [{
      role: 'assistant', content: [], errorMessage: detail, stopReason: 'error',
      __openclaw: { id: 'failure', runId: 'run-1' },
    }];
    document.body.append(chat);
    await chat.updateComplete;
    await chat.shadowRoot!.querySelector<TerminalErrorMessage>('chat-terminal-error')!.updateComplete;
    expect(chat.shadowRoot!.querySelector('.process-terminal__error-text')?.textContent).toBe(detail);
    expect(chat.shadowRoot!.querySelectorAll('.chat-avatar.error')).toHaveLength(1);
  });

  test('expands a clipped error before navigating to a search match in its diagnostic tail', async () => {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = [
      {
        role: 'assistant',
        stopReason: 'error',
        errorMessage:
          'Provider request failed.\nFirst detail\nSecond detail\nThird detail\nSearchable tail cause',
        content: [],
        __openclaw: { id: 'failure-search', runId: 'run-1' },
      },
    ];
    document.body.append(chat);
    await chat.updateComplete;
    const error = chat.shadowRoot!.querySelector<TerminalErrorMessage>('chat-terminal-error')!;
    await error.updateComplete;
    const text = error.querySelector<HTMLElement>('.process-terminal__error-text')!;
    text.style.lineHeight = '20px';
    vi.spyOn(text, 'getBoundingClientRect').mockReturnValue({ width: 320 } as DOMRect);
    vi.spyOn(text, 'scrollHeight', 'get').mockReturnValue(100);
    chat.searchQuery = 'Searchable tail cause';
    await chat.updateComplete;
    const navigate = vi
      .spyOn(ChatScrollController.prototype, 'navigateToElement')
      .mockImplementation(target => {
        expect(text.classList.contains('is-expanded')).toBe(true);
        expect(target.textContent).toBe('Searchable tail cause');
      });

    expect(chat.navigateSearch(1)).toEqual({ index: 0, total: 1 });
    expect(navigate).toHaveBeenCalledOnce();
    expect(text.classList.contains('is-expanded')).toBe(true);
    expect(text.querySelector('.chat-search-mark')?.textContent).toBe('Searchable tail cause');
    expect(error.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
    expect(chat.messages[0].errorMessage).toContain('\nSearchable tail cause');
  });

  test('renders the public native contention diagnostic in the error details', async () => {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const diagnostic =
      'SQLite transaction admission remained busy. Execution may have occurred; check the recorded outcome before resending.';
    chat.messages = [
      {
        role: 'custom',
        customType: 'run-failed-before-reply',
        content:
          'Your request was interrupted while the server was busy. Check its status before trying again.',
        display: true,
        details: { errorKind: 'state_contention', diagnostic, error: 'Private report detail' },
        __openclaw: { id: 'failure-receipt', runId: 'run-1' },
      },
    ];
    document.body.append(chat);
    await chat.updateComplete;
    await chat.shadowRoot?.querySelector<TerminalErrorMessage>('chat-terminal-error')
      ?.updateComplete;

    expect(chat.shadowRoot?.querySelector('.process-terminal__error-text')?.textContent).toContain(
      diagnostic,
    );
    expect(chat.shadowRoot?.textContent).not.toContain('Private report detail');
    expect(chat.shadowRoot?.querySelector('.chat-avatar.error')).not.toBeNull();
  });

  test.each([
    ['The AI service is having trouble. Please try again in a moment.',
      'The AI service is having trouble. Please try again in a moment: HTTP 500\n'],
    ['HTTP 500', 'HTTP 500: '],
  ])('hands off a model HTTP failure to one historical error row with the provider reason (%s)', async (summary, renderedPrefix) => {
    const sessionKey = 'session-1';
    const sessionId = 'sid-1';
    const runId = 'run-1';
    const providerMessage = 'Backend worker could not load the model';
    const state = createChatTranscriptState(sessionKey, sessionId);
    const turn = beginAssistantTurn(state, { runId }, { now: () => 1, createId: prefix => prefix });
    turn.status = 'error';
    turn.items.push({
      id: 'terminal', runId, firstSeq: 2, lastSeq: 2, startedAt: 1, updatedAt: 2,
      type: 'terminal', status: 'error', message: summary === 'HTTP 500' ? '⚠️ HTTP 500' : `⚠️ ${summary}\nHTTP 500`,
    });
    const receipt = {
      role: 'custom', customType: 'run-failed-before-reply', display: true, content: `⚠️ ${summary}`,
      __openclaw: { id: 'receipt', runId },
      openclawRunError: { runId, summary, cause: { provider: 'fixture' } },
    };
    const request = vi.fn().mockResolvedValue({
      sessionId, failureReceiptDetails: { receipt: { runId, httpStatus: 500, providerMessage } },
    });
    const hydrated = await hydrateTruncatedHistoryMessages(
      { request } as unknown as GatewayClient, [receipt], sessionKey, () => true, sessionId,
    );
    const messages = await normalizeGatewayHistoryForDisplay(hydrated, {
      sessionKey, sessionId, includeFailedRunOverlays: false,
    });
    const result = reconcileHistory(state, {
      request: { sessionKey, sessionId, historyGeneration: state.historyGeneration },
      source: 'gateway', messages,
    });
    expect(request).toHaveBeenCalledWith('runtimeServices.historyDetails', {
      sessionKey, sessionId, failureReceiptIds: ['receipt'],
    });
    expect(result.activeTurnTakeover).toBe('retired');
    expect(receipt.content).toBe(`⚠️ ${summary}`);

    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = result.messages as GatewayMessage[];
    chat.activeTurn = state.activeTurn;
    document.body.append(chat);
    await chat.updateComplete;
    const errors = chat.shadowRoot!.querySelectorAll<TerminalErrorMessage>('chat-terminal-error');
    expect(errors).toHaveLength(1);
    await errors[0].updateComplete;
    expect(errors[0].querySelector('.process-terminal__error-text')?.textContent)
      .toBe(`${renderedPrefix}${providerMessage}`);
    chat.searchQuery = providerMessage;
    await chat.updateComplete;
    const navigate = vi.spyOn(ChatScrollController.prototype, 'navigateToElement').mockImplementation(() => {});
    expect(chat.navigateSearch(1)).toEqual({ index: 0, total: 1 });
    expect(navigate).toHaveBeenCalledOnce();
    expect(errors[0].querySelector('.chat-search-mark')?.textContent).toBe(providerMessage);
  });

  test('shows a native receipt alongside a differing live error without replacing the live cause', async () => {
    const state = createChatTranscriptState('session-1', 'sid-1');
    const turn = beginAssistantTurn(
      state,
      { runId: 'run-1' },
      {
        now: () => 1,
        createId: prefix => `${prefix}-1`,
      },
    );
    const liveError = 'The request could not finish.';
    turn.status = 'error';
    turn.items.push({
      id: 'terminal',
      runId: turn.runId,
      firstSeq: 2,
      lastSeq: 2,
      startedAt: 1,
      updatedAt: 2,
      type: 'terminal',
      status: 'error',
      message: liveError,
    });
    const receipt = {
      role: 'custom',
      customType: 'run-failed-before-reply',
      content:
        "Your request couldn't be completed: Persisted user turn changed before replay admission",
      display: true,
      __openclaw: { id: 'failure-receipt', runId: turn.runId },
    };
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.activeTurn = turn;
    chat.messages = [receipt];
    document.body.append(chat);
    await chat.updateComplete;

    const errors = chat.shadowRoot?.querySelectorAll('.process-terminal--error');
    expect(errors).toHaveLength(2);
    expect(chat.shadowRoot?.textContent).toContain(liveError);
    expect(chat.shadowRoot?.textContent).toContain(receipt.content);
    expect(chat.shadowRoot?.querySelector('.chat-avatar.other')).toBeNull();
    expect(turn.items).toMatchObject([{ type: 'terminal', message: liveError }]);
    expect(turn.status).toBe('error');
  });

  test.each([false, true])(
    'renders native failure receipts with the error avatar (enveloped=%s)',
    async enveloped => {
      const chat = document.createElement('justdo-chat') as JustDoChatElement;
      const receipt = {
        role: 'custom',
        customType: 'run-failed-before-reply',
        content:
          "Your request couldn't be completed: Persisted user turn changed before replay admission",
        display: true,
        timestamp: 6_000,
        __openclaw: { id: 'failure-receipt', runId: 'run-1' },
      };
      const message = enveloped ? { role: receipt.role, message: receipt } : receipt;
      const before = structuredClone(message);
      chat.messages = [message];
      document.body.append(chat);
      await chat.updateComplete;

      const errors = chat.shadowRoot?.querySelectorAll('.process-terminal--error');
      expect(errors).toHaveLength(1);
      expect(errors?.[0].textContent).toContain(receipt.content);
      expect(chat.shadowRoot?.querySelectorAll('.chat-avatar.error')).toHaveLength(1);
      expect(chat.shadowRoot?.querySelector('.chat-avatar.other')).toBeNull();
      expect(chat.shadowRoot?.querySelector('.chat-bubble')).toBeNull();
      expect(chat.messages).toEqual([before]);
    },
  );

  test('renders restored failed reasoning, content and one error without repeating the content', async () => {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const body = 'Checking the environment first.';
    const error = 'Provider returned an incomplete or malformed tool call';
    chat.messages = [
      {
        role: 'assistant',
        stopReason: 'error',
        errorMessage: error,
        content: [
          { type: 'thinking', thinking: 'Inspect the installed tools.' },
          { type: 'text', text: body },
        ],
        __openclaw: { id: 'failure-1', runId: 'run-1' },
      },
    ];
    document.body.append(chat);
    await chat.updateComplete;
    const text = chat.shadowRoot?.textContent ?? '';
    expect(text.split(body)).toHaveLength(2);
    expect(chat.shadowRoot?.querySelectorAll('.process-terminal--error')).toHaveLength(1);
    expect(chat.shadowRoot?.querySelector('.process-terminal--error')?.textContent).toContain(
      error,
    );
    expect(JSON.stringify(chat.messages)).toContain('Inspect the installed tools.');
  });

  test.each([
    [{ type: 'thinking', thinking: 'Partial reasoning' }],
    [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: {} }],
    [
      { type: 'text', text: 'Before tool' },
      { type: 'toolCall', id: 'call-1', name: 'read', arguments: {} },
      { type: 'text', text: 'After tool' },
    ],
  ])('shows exactly one native failure detail for content shape %#', async (...content) => {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = [
      {
        role: 'assistant',
        content,
        stopReason: 'error',
        errorMessage: 'Provider finish_reason: unsupported_terminal',
        __openclaw: { id: 'failure-1', runId: 'run-1' },
      },
    ];
    document.body.append(chat);
    await chat.updateComplete;
    const errors = chat.shadowRoot?.querySelectorAll('.process-terminal--error');
    expect(errors).toHaveLength(1);
    expect(errors?.[0].textContent).toContain('Provider finish_reason: unsupported_terminal');
  });

  test('shows the native diagnostic after a partial reply without requiring a local failure cache', async () => {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.messages = [
      {
        role: 'assistant',
        content: 'Partial reply',
        stopReason: 'error',
        errorMessage: 'Provider finish_reason: unsupported_terminal',
        __openclaw: { id: 'failure-1', runId: 'run-1' },
      },
    ];
    document.body.append(chat);
    await chat.updateComplete;
    expect(chat.shadowRoot?.textContent).toContain('Partial reply');
    expect(chat.shadowRoot?.querySelector('.process-terminal--error')?.textContent).toContain(
      'Provider finish_reason: unsupported_terminal',
    );
  });
  test.each([
    {
      message:
        'Provider request failed. For details, open Settings → Logs in the Control UI or run `openclaw logs --follow`.',
      summary: 'Provider request failed.',
    },
    {
      message:
        "OpenClaw couldn't finish this reply. For details, open Settings → Logs in the Control UI or run `openclaw logs --follow` in your terminal.\nProvider finish_reason: content_filter",
      summary: `${PRODUCT_NAME} couldn't finish this reply: Provider finish_reason: content_filter`,
    },
  ])('keeps a persisted failed run in the terminal error presentation: $summary', async ({ message, summary }) => {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.runTimings = [
      {
        id: 'timing-1',
        sessionId: 'session-1',
        clientTurnId: 'run-1',
        rootRunId: 'run-1',
        modelRef: 'zcode/glm-5.3-flash',
        startedAt: 1_000,
        endedAt: 6_000,
        executionTiming: { startedAt: 1_000, endedAt: 6_000 },
        state: 'failed',
      },
    ];
    chat.messages = [
      {
        role: 'system',
        content: message,
        timestamp: 6_000,
        runId: 'run-1',
        isError: true,
        provider: 'zcode',
        model: 'glm-5.3-flash',
        [FAILED_RUN_MESSAGE_FLAG]: true,
      },
    ];
    document.body.append(chat);
    await chat.updateComplete;
    await chat.shadowRoot?.querySelector<TerminalErrorMessage>('chat-terminal-error')?.updateComplete;

    const terminal = chat.shadowRoot?.querySelector<HTMLElement>(
      '.process-terminal.process-terminal--error',
    );
    expect(terminal?.textContent).toContain(summary);
    expect(terminal?.textContent).not.toContain('For details');
    expect(terminal?.textContent).not.toContain('openclaw');
    expect(chat.messages[0].content).toBe(message);
    expect(chat.shadowRoot?.querySelector('.chat-avatar.error')).not.toBeNull();
    expect(chat.shadowRoot?.querySelector('.chat-avatar.assistant')).toBeNull();
    expect(chat.shadowRoot?.querySelector('.chat-avatar.other')).toBeNull();
    expect(chat.shadowRoot?.querySelector('.chat-bubble')).toBeNull();
    expect(chat.shadowRoot?.querySelector('.process-terminal__footer')?.textContent).toContain(
      'zcode/glm-5.3-flash',
    );
    expect(chat.shadowRoot?.querySelector('.process-terminal__footer')?.textContent).toContain(
      i18nService.t('coworkRunFailedDuration').replace('{duration}', '5s'),
    );
    expect(chat.shadowRoot?.querySelector('.process-terminal__footer')?.textContent).not.toContain(
      i18nService.t('coworkRunWorkedDuration').replace('{duration}', '5s'),
    );

    chat.showProcessTurnStatus = true;
    await chat.updateComplete;
    await chat.shadowRoot?.querySelector<TerminalErrorMessage>('chat-terminal-error')?.updateComplete;

    const mainFooter = chat.shadowRoot?.querySelector('.process-terminal__footer');
    expect(mainFooter?.textContent).toContain('zcode/glm-5.3-flash');
    expect(mainFooter?.querySelector('time')?.getAttribute('datetime')).toBe(new Date(6_000).toISOString());
    expect(mainFooter?.textContent).not.toContain(i18nService.t('coworkRunFailedDuration').replace('{duration}', '5s'));
  });
});
