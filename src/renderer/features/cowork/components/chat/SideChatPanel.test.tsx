/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { forwardRef, useImperativeHandle } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

import type { GatewayMessage } from '@/libs/openclaw-chat/types';
import { i18nService } from '@/services/i18n';

import SideChatPanel from './SideChatPanel';

const { composerFocus } = vi.hoisted(() => ({ composerFocus: vi.fn() }));

vi.mock('@/features/cowork/components/composer/CoworkPromptInput', () => ({
  default: forwardRef<{ focus: () => void }, {
    mode?: string;
    isStreaming?: boolean;
    disabled?: boolean;
    onSubmit: (...arguments_: unknown[]) => unknown;
    onStop: () => unknown;
  }>(({ mode, isStreaming, disabled, onSubmit, onStop }, ref) => {
    useImperativeHandle(ref, () => ({ focus: composerFocus }));
    return (
      <div data-mode={mode}>
        <button type="button" disabled={disabled}
          onClick={() => onSubmit('Follow up?', undefined, undefined, false, undefined, { selectionContext: 'Quote' })}>
          Ask
        </button>
        {isStreaming && <button type="button" onClick={onStop}>Stop</button>}
      </div>
    );
  }),
}));

vi.mock('@/features/cowork/components/chat/ChatMessageDisplay', () => ({
  default: ({ gatewayMessages }: { gatewayMessages: GatewayMessage[] }) => (
    <div>
      {gatewayMessages.map(message => <div key={message.id}>{String(message.content)}</div>)}
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  composerFocus.mockClear();
});

test('keeps the original welcome text and focuses the composer when reopened', async () => {
  i18nService.setLanguage('en', { persist: false });
  const panel = (focusVersion: number) => (
    <SideChatPanel
      draftKey="side-chat:product"
      sessionId="product"
      exchanges={[]}
      focusVersion={focusVersion}
      model={{ onChange: vi.fn() }}
      onSubmit={vi.fn()}
      onStop={vi.fn()}
    />
  );

  const { rerender } = render(panel(1));
  expect(screen.getByRole('heading', { name: 'Side chat' })).toBeTruthy();
  expect(screen.getByText('Side chat is temporary. It disappears when you close the app.')).toBeTruthy();
  await waitFor(() => expect(composerFocus).toHaveBeenCalledOnce());

  rerender(panel(2));
  await waitFor(() => expect(composerFocus).toHaveBeenCalledTimes(2));
});

test('displays native answers and current question and delegates the companion actions', () => {
  i18nService.setLanguage('en', { persist: false });
  const onSubmit = vi.fn().mockResolvedValue(true);
  const onStop = vi.fn().mockResolvedValue(true);
  render(
    <SideChatPanel
      draftKey="side-chat:product"
      sessionId="product"
      exchanges={[{ question: 'Earlier question?', answer: 'Native answer.', ts: 1 }]}
      pending={{ askId: 'ask', question: 'Current question?', startedAt: 2 }}
      model={{ onChange: vi.fn() }}
      onSubmit={onSubmit}
      onStop={onStop}
    />,
  );

  expect(screen.getByRole('region', { name: 'Side chat' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Side chat' })).toBeNull();
  expect(screen.getByText('Earlier question?')).toBeTruthy();
  expect(screen.getByText('Native answer.')).toBeTruthy();
  expect(screen.getByText('Current question?')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith('Follow up?', 'Quote');
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(onStop).toHaveBeenCalledOnce();
});
