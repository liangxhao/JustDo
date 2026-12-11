/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { addDraftMessageQuote, removeDraftMessageQuotes, setDraftPrompt } from '@/features/cowork/coworkSlice';
import type { SessionCompanionConnection } from '@/libs/openclaw-chat/gateway/session-companion';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';

import { useSessionDisplayState } from '../display/tabs/useSessionDisplayState';
import { useCoworkSideChats } from './useCoworkSideChats';

function renderSideChat(connection: SessionCompanionConnection) {
  const dispatch = vi.fn();
  return renderHook(({ presented, scope }: { presented: boolean; scope: SessionCompanionConnection | null }) => {
    const productId = scope?.productSessionId ?? 'product';
    const display = useSessionDisplayState(productId, 480);
    const chat = useCoworkSideChats({
      currentSessionId: productId,
      isOpenClawEngine: true,
      connection: scope,
      presented: presented && display.state.sideChatTabs.length > 0,
      setSideChatTabs: display.setters.setSideChatTabs,
      setPreferredDisplayTabId: display.setters.setPreferredDisplayTabId,
      setIsDisplayPanelOpen: display.setters.setIsDisplayPanelOpen,
      dispatch,
      selectAdjacentDisplayTabAfterClose: vi.fn(),
    });
    return { ...chat, tabs: display.state.sideChatTabs, dispatch };
  }, { initialProps: { presented: true, scope: connection as SessionCompanionConnection | null } });
}

test('opens one native thread, rehydrates after hiding, and sends only the next question and options', async () => {
  const firstAnswer = { question: 'Initial question?', answer: 'Earlier answer.', ts: 1 };
  const read = vi.fn().mockResolvedValue({ exchanges: [firstAnswer], defaultModel: 'acme/default' });
  const ask = vi.fn().mockImplementation(async () => {
    const answer = { answer: 'Native follow-up answer.', ts: 2 };
    read.mockResolvedValue({
      exchanges: [firstAnswer, { question: 'And then?', ...answer }],
      defaultModel: 'acme/default',
    });
    return answer;
  });
  const reset = vi.fn();
  const scope = {
    productSessionId: 'product', sessionKey: 'agent:main:session', nativeSessionId: 'native',
    isCurrent: () => true, read, ask, reset,
  };
  const { result, rerender } = renderSideChat(scope);
  act(() => {
    const first = result.current.handleCreateSideChat();
    expect(result.current.handleCreateSideChat()).toBe(first);
  });
  expect(result.current.tabs).toHaveLength(1);
  await waitFor(() => expect(result.current.companion.exchanges).toEqual([firstAnswer]));

  rerender({ presented: false, scope });
  expect(reset).not.toHaveBeenCalled();
  rerender({ presented: true, scope });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(result.current.companion.model.defaultModel).toBe('acme/default');
  act(() => result.current.companion.model.onChange('acme/chosen'));
  await act(async () => {
    expect(await result.current.handleSendSideChat('And then?', 'Selected source text')).toBe(true);
  });

  expect(ask).toHaveBeenCalledExactlyOnceWith({
    askId: expect.any(String), question: 'And then?', selectionContext: 'Selected source text',
    model: 'acme/chosen',
  });
  expect(result.current.companion.exchanges.at(-1)).toMatchObject({ answer: 'Native follow-up answer.' });
  rerender({ presented: true, scope: { ...scope, productSessionId: 'another-product', sessionKey: 'another-session' } });
  expect(result.current.tabs).toEqual([]);
  expect(result.current.companion.exchanges).toEqual([]);
  rerender({ presented: true, scope });
  expect(result.current.tabs).toHaveLength(1);
  await waitFor(() => expect(result.current.companion.exchanges.map(exchange => exchange.question))
    .toEqual(['Initial question?', 'And then?']));
});

test('stops the exact ask without clearing history and closes only after a confirmed reset', async () => {
  const answer = { question: 'Initial question?', answer: 'Earlier answer.', ts: 1 };
  const read = vi.fn().mockResolvedValue({ exchanges: [answer] });
  let rejectAsk!: (reason: Error) => void;
  const ask = vi.fn(() => new Promise<never>((_, reject) => { rejectAsk = reject; }));
  const reset = vi.fn().mockResolvedValue(undefined);
  let sourceCurrent = true;
  const source = {
    productSessionId: 'product', sessionKey: 'agent:main:session', nativeSessionId: null,
    isCurrent: () => sourceCurrent, read, ask, reset,
  };
  const { result, rerender } = renderSideChat(source);
  act(() => { result.current.handleCreateSideChat(); });
  await waitFor(() => expect(result.current.companion.exchanges).toEqual([answer]));
  let submission!: Promise<boolean>;
  act(() => { submission = result.current.handleSendSideChat('Another question?'); });
  const askId = result.current.companion.pending?.askId;
  expect(askId).toBeTruthy();
  sourceCurrent = false;
  rerender({ presented: true, scope: { ...source, nativeSessionId: 'native', isCurrent: () => true } });
  expect(result.current.companion.pending?.askId).toBe(askId);
  await act(async () => { expect(await result.current.stopSideChat()).toBe(true); });
  expect(reset).toHaveBeenCalledExactlyOnceWith(askId);
  expect(result.current.companion.pending?.askId).toBe(askId);
  await act(async () => {
    rejectAsk(new Error('Stopped by user.'));
    expect(await submission).toBe(false);
  });
  expect(result.current.companion.exchanges).toEqual([answer]);
  expect(result.current.companion.pending).toBeUndefined();

  reset.mockRejectedValueOnce(new Error('Connection interrupted.'));
  const tab = result.current.tabs[0];
  await act(async () => { expect(await result.current.closeSideChat(tab.id)).toBe(false); });
  expect(result.current.tabs).toEqual([tab]);
  expect(result.current.companion.error).toContain('Connection interrupted.');
  await act(async () => { expect(await result.current.closeSideChat(tab.id)).toBe(true); });
  expect(reset.mock.calls.slice(1)).toEqual([[], []]);
  expect(result.current.tabs).toEqual([]);
});

test('opens the same tab and stages a typed side command when the Gateway is unavailable', async () => {
  const read = vi.fn();
  const ask = vi.fn();
  const reset = vi.fn();
  const { result, rerender } = renderSideChat({
    productSessionId: 'product', sessionKey: 'agent:main:session', nativeSessionId: 'native',
    isCurrent: () => true, read, ask, reset,
  });
  rerender({ presented: true, scope: null });
  await act(async () => {
    expect(result.current.handleSideChatCommand('  Ask after reconnecting  ')).toBe(true);
  });
  const [tab] = result.current.tabs;
  expect(tab?.id).toBe('side-chat:product');
  expect(result.current.dispatch).toHaveBeenCalledWith(expect.objectContaining({
    payload: { sessionId: tab.id, draft: 'Ask after reconnecting' },
  }));
  act(() => { expect(result.current.handleCreateSideChat()).toBe(tab.id); });
  expect(result.current.tabs).toHaveLength(1);
  expect(ask).not.toHaveBeenCalled();
});

test('sends the side-chat quote with a typed side command and consumes it after success', async () => {
  const draftKey = 'side-chat:product';
  const scope = {
    productSessionId: 'product', sessionKey: 'agent:main:session', nativeSessionId: 'native',
    isCurrent: () => true, read: vi.fn().mockResolvedValue({ exchanges: [] }),
    ask: vi.fn().mockResolvedValue({ answer: 'Answer', ts: 1 }), reset: vi.fn(),
  };
  const { result } = renderSideChat(scope);
  store.dispatch(addDraftMessageQuote({
    draftKey, quote: { id: 'source-quote', text: 'Selected passage', sessionKey: scope.sessionKey },
  }));
  try {
    await act(async () => { expect(result.current.handleSideChatCommand('Explain this.')).toBe(true); });

    expect(scope.ask).toHaveBeenCalledExactlyOnceWith({
      askId: expect.any(String), question: 'Explain this.',
      selectionContext: expect.stringContaining('Selected passage'),
    });
    expect(result.current.dispatch).toHaveBeenCalledExactlyOnceWith(
      removeDraftMessageQuotes({ draftKey, ids: ['source-quote'] }),
    );
  } finally {
    store.dispatch(removeDraftMessageQuotes({ draftKey }));
  }
});

test('retains presented history through disconnect and failed hydration until a new state arrives', async () => {
  const answer = { question: 'Earlier?', answer: 'Native history', ts: 5 };
  let connected = true;
  let rejectAsk!: (error: Error) => void;
  const original = {
    productSessionId: 'product', sessionKey: 'agent:main:session', agentId: 'main', nativeSessionId: 'native',
    isCurrent: () => connected, read: vi.fn().mockResolvedValue({ exchanges: [answer] }),
    ask: vi.fn(() => new Promise<never>((_, reject) => { rejectAsk = reject; })), reset: vi.fn(),
  };
  const { result, rerender } = renderSideChat(original);
  act(() => { result.current.handleCreateSideChat(); });
  await waitFor(() => expect(result.current.companion.exchanges).toEqual([answer]));

  let submission!: Promise<boolean>;
  act(() => { submission = result.current.handleSendSideChat('Current question?'); });
  connected = false;
  rerender({ presented: true, scope: null });
  await act(async () => {
    rejectAsk(new Error('Gateway disconnected.'));
    expect(await submission).toBe(false);
  });
  const interrupted = i18nService.t('sideChatRunInterrupted');
  expect(result.current.companion.error).toBe(interrupted);
  expect(result.current.companion.exchanges).toEqual([answer]);
  expect(result.current.companion.connected).toBe(false);
  const reconnected = { ...original, isCurrent: () => true };
  const failing = { ...reconnected, read: vi.fn().mockRejectedValue(new Error('Read unavailable.')) };
  rerender({ presented: true, scope: failing });
  await waitFor(() => expect(result.current.companion.loading).toBe(false));
  expect(result.current.companion.error).toBe(interrupted);
  expect(result.current.companion.exchanges).toEqual([answer]);
  const updated = { question: 'After reconnect?', answer: 'Latest state', ts: 6 };
  rerender({
    presented: true,
    scope: { ...reconnected, read: async () => ({ exchanges: [answer, updated] }) },
  });
  await waitFor(() => expect(result.current.companion.exchanges).toEqual([answer, updated]));
  expect(result.current.companion.error).toBeUndefined();

  rerender({ presented: true, scope: { ...reconnected, agentId: 'other', read: async () => ({ exchanges: [] }) } });
  expect(result.current.companion.exchanges).toEqual([]);
});

test('shows an ask failure when the connection learns the current session ID mid-request', async () => {
  let rejectAsk!: (error: Error) => void;
  const scope = {
    productSessionId: 'product', sessionKey: 'agent:main:session', nativeSessionId: null,
    isCurrent: () => true, read: vi.fn().mockResolvedValue({ exchanges: [] }),
    ask: vi.fn(() => new Promise<never>((_, reject) => { rejectAsk = reject; })), reset: vi.fn(),
  };
  const { result, rerender } = renderSideChat(scope);
  act(() => { result.current.handleCreateSideChat(); });
  let submission!: Promise<boolean>;
  act(() => { submission = result.current.handleSendSideChat('A side question.'); });
  rerender({ presented: true, scope: { ...scope, nativeSessionId: 'discovered-native-id' } });

  await act(async () => {
    rejectAsk(new Error('Provider unavailable.'));
    expect(await submission).toBe(false);
  });

  expect(result.current.companion.error).toContain('Provider unavailable.');
});

test('applies a confirmed reset to its original draft after switching sessions', async () => {
  const draftKey = 'side-chat:product';
  let finishReset!: () => void;
  const original = {
    productSessionId: 'product', sessionKey: 'agent:main:session', nativeSessionId: 'native',
    isCurrent: () => true, read: vi.fn().mockResolvedValue({ exchanges: [] }), ask: vi.fn(),
    reset: vi.fn(() => new Promise<void>(resolve => { finishReset = resolve; })),
  };
  const { result, rerender } = renderSideChat(original);
  try {
    store.dispatch(setDraftPrompt({ sessionId: draftKey, draft: 'Before closing' }));
    store.dispatch(addDraftMessageQuote({
      draftKey, quote: { id: 'old', text: 'Old selection', sessionKey: original.sessionKey },
    }));
    act(() => { result.current.handleCreateSideChat(); });
    let close!: Promise<boolean>;
    act(() => { close = result.current.closeSideChat(draftKey); });
    rerender({
      presented: true,
      scope: { ...original, productSessionId: 'other-product', sessionKey: 'other-session' },
    });
    const otherTab = 'side-chat:other-product';
    act(() => { result.current.handleCreateSideChat(); });
    await act(async () => { finishReset(); expect(await close).toBe(false); });

    expect(result.current.tabs.map(tab => tab.id)).toEqual([otherTab]);
    expect(result.current.dispatch.mock.calls).toEqual([
      [setDraftPrompt({ sessionId: draftKey, draft: '' })],
      [removeDraftMessageQuotes({ draftKey, ids: ['old'] })],
    ]);
    rerender({ presented: true, scope: original });
    expect(result.current.tabs.map(tab => tab.id)).toEqual([draftKey]);
  } finally {
    store.dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
    store.dispatch(removeDraftMessageQuotes({ draftKey }));
  }
});

test('keeps a newly staged quote and draft when closing finishes after the edit', async () => {
  const draftKey = 'side-chat:product';
  const read = vi.fn().mockResolvedValue({ exchanges: [] });
  let finishReset!: () => void;
  const reset = vi.fn(() => new Promise<void>(resolve => { finishReset = resolve; }));
  const original = {
    productSessionId: 'product', sessionKey: 'agent:main:session', agentId: 'main', nativeSessionId: null,
    isCurrent: () => true, read, ask: vi.fn(), reset,
  };
  const { result, rerender } = renderSideChat(original);
  try {
    store.dispatch(setDraftPrompt({ sessionId: draftKey, draft: 'Before closing' }));
    store.dispatch(addDraftMessageQuote({
      draftKey, quote: { id: 'old', text: 'Old selection', sessionKey: original.sessionKey },
    }));
    act(() => { result.current.handleCreateSideChat(); });
    let close!: Promise<boolean>;
    act(() => { close = result.current.closeSideChat(draftKey); });
    expect(reset).toHaveBeenCalledOnce();

    store.dispatch(setDraftPrompt({ sessionId: draftKey, draft: 'After closing started' }));
    store.dispatch(addDraftMessageQuote({
      draftKey, quote: { id: 'new', text: 'New selection', sessionKey: original.sessionKey },
    }));
    rerender({ presented: true, scope: { ...original, nativeSessionId: 'discovered-native-id' } });
    await act(async () => { finishReset(); expect(await close).toBe(false); });

    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.dispatch).toHaveBeenCalledExactlyOnceWith(
      removeDraftMessageQuotes({ draftKey, ids: ['old'] }),
    );
    expect(store.getState().cowork.draftPrompts[draftKey]).toBe('After closing started');
  } finally {
    store.dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
    store.dispatch(removeDraftMessageQuotes({ draftKey }));
  }
});
