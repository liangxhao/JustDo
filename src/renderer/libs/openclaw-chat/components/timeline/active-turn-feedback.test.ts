/** @vitest-environment jsdom */
import { PRODUCT_NAME } from '@shared/productMetadata';
import { nothing, render } from 'lit';
import { afterEach, expect, test, vi } from 'vitest';

import { createRunActivity } from '@/libs/openclaw-chat/model/turn/run-activity';
import { i18nService } from '@/services/i18n';

import { chatStyles } from '../justdo-chat.styles';
import { renderTerminalTimelineMessage, renderTimelineItem } from './active-turn-timeline';
import type { TerminalErrorMessage } from './terminal-error-message';

let style: HTMLStyleElement | undefined;

afterEach(() => {
  render(nothing, document.body);
  style?.remove();
  style = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test.each([
  '⚠ Provider request failed.',
  'Provider request failed.\nThe connection closed before the response completed.',
  'Provider request failed. '.repeat(12),
  `${'Provider request failed. '.repeat(12)}\nThe connection closed.`,
])('keeps the error copy button hidden until interaction: %s', async message => {
  style = document.createElement('style');
  style.textContent = chatStyles.map(styles => styles.cssText).join('\n');
  document.head.append(style);
  render(renderTerminalTimelineMessage(message, 'error'), document.body);
  await document.querySelector<TerminalErrorMessage>('chat-terminal-error')?.updateComplete;
  expect(document.querySelector('.process-terminal--error')?.textContent).not.toContain('⚠');

  const copy = document.querySelector<HTMLButtonElement>('.message-copy')!;
  expect(getComputedStyle(copy).opacity).toBe('0');
  expect(getComputedStyle(copy).pointerEvents).toBe('none');
});

test.each(['\n', '\r\n'])(
  'joins short error details and copies the complete diagnostic with %j line endings',
  async lineEnding => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const summary = 'Provider request failed.';
    const detail = 'The connection closed before the response completed.';
    const message = `⚠️ ${summary}${lineEnding}${detail}`;
    render(renderTerminalTimelineMessage(message, 'error'), document.body);
    const error = document.querySelector<TerminalErrorMessage>('chat-terminal-error')!;
    await error.updateComplete;
    expect(error.querySelector('.process-terminal__error-text')?.textContent).toBe(
      `${summary.replace(/\.$/u, '')}: ${detail}`,
    );
    expect(error.querySelector<HTMLButtonElement>('button')?.hidden).toBe(true);
    expect(error.textContent?.split(summary.replace(/\.$/u, ''))).toHaveLength(2);
    expect(error.textContent).not.toContain('⚠');
    expect(document.querySelectorAll('.chat-avatar.error')).toHaveLength(1);
    expect(document.querySelector('.chat-avatar.assistant')).toBeNull();
    const copy = document.querySelector<HTMLButtonElement>('.message-copy')!;
    copy.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(message);
    expect(copy.getAttribute('aria-label')).toBe(i18nService.t('copied'));
    vi.advanceTimersByTime(1500);
    expect(copy.getAttribute('aria-label')).toBe(i18nService.t('coworkCopyError'));
  },
);

test.each([
  'For details, open Settings → Logs in the Control UI or run `openclaw logs --follow` in your terminal.',
  'If it continues, open Settings → Logs in the Control UI or run `openclaw logs --follow`.',
  'Troubleshooting: run `openclaw logs --follow` in a terminal.',
])('displays and copies the branded failure without the native log hint: %s', async hint => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const detail = 'Provider finish_reason: content_filter';
  const message = `⚠️ OpenClaw couldn't finish this reply. ${hint}\n${detail}`;

  render(renderTerminalTimelineMessage(message, 'error'), document.body);
  await document.querySelector<TerminalErrorMessage>('chat-terminal-error')?.updateComplete;

  expect(document.querySelector('.process-terminal__error-text')?.textContent).toBe(
    `${PRODUCT_NAME} couldn't finish this reply: ${detail}`,
  );
  expect(document.querySelector('.process-terminal')?.textContent).not.toContain(hint);
  document.querySelector<HTMLButtonElement>('.message-copy')!.click();
  await Promise.resolve();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(
    `⚠️ ${PRODUCT_NAME} couldn't finish this reply.\n${detail}`,
  );
});

test('updates the working stage and timer without announcing every elapsed tick', () => {
  render(
    renderTimelineItem({
      kind: 'waiting',
      key: 'waiting:run-1',
      stage: 'responding',
      notice: { kind: 'reconnecting', tone: 'warning' },
    }),
    document.body,
  );
  const label = document.querySelector('[role="status"]');
  expect(label?.textContent).toBe(i18nService.t('coworkWaitingReconnecting'));
  render(
    renderTimelineItem(
      {
        kind: 'waiting',
        key: 'waiting:run-1',
        startedAt: 1000,
        stage: 'thinking',
      },
      65000,
    ),
    document.body,
  );
  expect(document.querySelector('[role="status"]')?.textContent).toBe(
    i18nService.t('coworkWorkingThinking'),
  );
  expect(document.querySelector('[role="status"]')).toBe(label);
  expect(document.querySelector('.chat-working-indicator--warning')).toBeNull();
  expect(document.querySelector('.chat-working-indicator__elapsed')?.textContent).toBe('1m 4s');
  expect(
    document.querySelector('.chat-working-indicator__elapsed')?.getAttribute('aria-live'),
  ).toBe('off');
  render(
    renderTimelineItem(
      {
        kind: 'waiting',
        key: 'waiting:run-1',
        startedAt: 1000,
        stage: 'responding',
      },
      66000,
    ),
    document.body,
  );
  expect(document.querySelectorAll('.chat-working-indicator')).toHaveLength(1);
  expect(
    document.querySelector('.chat-group__avatar > .chat-working-indicator__spark'),
  ).not.toBeNull();
  expect(document.querySelector('[role="status"]')?.textContent).toBe(
    i18nService.t('coworkWorkingResponding'),
  );
});

test('keeps the received count as the last update ages into a long wait', () => {
  const activity = {
    ...createRunActivity('native-run', 1_000),
    stage: 'responding',
    lastModelActivityAt: 5_000,
    progress: { kind: 'model-stream', receivedChars: 240 },
  } as const;
  const item = { kind: 'waiting', key: 'stream', stage: 'responding', executionStartedAt: 1_000, activity } as const;
  const received = i18nService.t('coworkProgressReceivedChars').replace('{count}', '240');

  render(renderTimelineItem(item, 8_000), document.body);
  const detail = document.querySelector('.chat-working-indicator__detail');
  const elapsed = document.querySelector('.chat-working-indicator__elapsed');
  expect(detail?.textContent).toBe(`${received} · ${i18nService.t('coworkProgressUpdatedAgo').replace('{seconds}', '3')}`);
  expect(elapsed?.textContent).toBe(i18nService.t('coworkProgressRunElapsed').replace('{duration}', '7s'));

  render(renderTimelineItem({
    ...item,
    notice: { kind: 'response-paused', tone: 'neutral', quietStartedAt: 5_000 },
  }, 26_000), document.body);
  expect(detail?.textContent).toBe(`${received} · ${i18nService.t('coworkProgressNoUpdatesElapsed').replace('{duration}', '21s')}`);
  expect(elapsed?.textContent).toBe(i18nService.t('coworkProgressRunElapsed').replace('{duration}', '25s'));
  const status = document.querySelector('[role="status"]');
  expect(status?.querySelector('[aria-hidden="true"]')?.textContent)
    .toBe(i18nService.t('coworkWaitingResponsePausedCompact'));
  expect(status?.querySelector('.sr-only')?.textContent).toBe(i18nService.t('coworkWaitingResponsePaused'));
});

test('shows native retry countdown beside verified elapsed time until the deadline', () => {
  const activity = { ...createRunActivity('native-run', 1_000), stage: 'retrying',
    retryAttempt: 2, retryAt: 139_000 } as const;
  const timer = { kind: 'waiting', key: 'retry', stage: 'retrying', executionStartedAt: 1_000,
    activity } as const;
  render(renderTimelineItem(timer, 131_000), document.body);
  const elapsed = document.querySelector('.chat-working-indicator__elapsed');
  const detail = document.querySelector('.chat-working-indicator__detail');
  expect(elapsed?.textContent).toBe(i18nService.t('coworkProgressRunElapsed').replace('{duration}', '2m10s'));
  const ordinal = i18nService.t('coworkProgressRetryCount').replace('{attempt}', '2');
  expect(detail?.textContent).toBe(`${ordinal} · ${i18nService.t('coworkProgressRetryIn').replace('{seconds}', '8')}`);
  expect(elapsed?.getAttribute('aria-live')).toBe('off');
  expect(detail?.getAttribute('aria-live')).toBe('off');

  render(renderTimelineItem(timer, activity.retryAt), document.body);
  expect(elapsed?.textContent).toBe(i18nService.t('coworkProgressRunElapsed').replace('{duration}', '2m18s'));
  expect(detail?.textContent).toBe(ordinal);
  expect(document.querySelector('[role="status"]')?.textContent).toBe(i18nService.t('coworkErrorRetryPreparing'));
});

test('combines waiting and elapsed when they use the same exact start', () => {
  render(renderTimelineItem({
    kind: 'waiting', key: 'same-start', executionStartedAt: 1_000, stage: 'waiting-model',
    notice: { kind: 'waiting-model', tone: 'neutral', quietStartedAt: 1_000 },
  }, 21_000), document.body);

  expect(document.querySelector('.chat-working-indicator__elapsed')).toBeNull();
  expect(document.querySelector('.chat-working-indicator__detail')?.textContent)
    .toBe(i18nService.t('coworkProgressWaitElapsed').replace('{duration}', '20s'));
});
