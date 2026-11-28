/** @vitest-environment jsdom */

import './justdo-chat';

import {
  AutomaticErrorRetryDisposition as Disposition,
  AutomaticErrorRetryPhase as Phase,
  type AutomaticErrorRetryPresentation,
} from '@shared/cowork/automaticErrorRetry';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import type { AssistantTurn } from '../model/chat-transcript-state';
import type { JustDoChatElement } from './justdo-chat';

const error = 'synthetic repeated failure';
const receipt = (disposition: AutomaticErrorRetryPresentation['runs'][number]['disposition'],
  phase: AutomaticErrorRetryPresentation['phase'], revision = 1): AutomaticErrorRetryPresentation => ({
  sessionId: 'product', chainId: 'chain', revision, phase, attempt: 1, maxContinuations: 2,
  runs: [{ chainId: 'chain', attempt: 0, maxContinuations: 2, runId: 'native-run',
    clientTurnId: 'turn', sessionKey: 'agent:main:justdo:product', nativeSessionId: 'native-session',
    lifecycleRevision: 'one', disposition }],
});

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('shows retry backoff below the conversation and holds errors until the final failure', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  let publish!: (value: AutomaticErrorRetryPresentation) => void;
  let resolve!: (value: unknown) => void;
  const remove = vi.fn();
  const original = window.electron;
  Object.defineProperty(window, 'electron', { configurable: true, value: {
    ...original,
    cowork: {
      ...original?.cowork,
      getAutomaticErrorRetry: vi.fn(() => new Promise(value => { resolve = value; })),
      onAutomaticErrorRetryChanged: (callback: typeof publish) => { publish = callback; return remove; },
    },
  } });
  try {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.productSessionId = 'product';
    chat.messages = [
      { role: 'user', content: 'Retry the saved task', __openclaw: { id: 'question' } },
      { role: 'assistant', content: error, errorMessage: error, stopReason: 'error',
        runId: 'native-run', __openclaw: { id: 'error-entry', runId: 'native-run' } },
    ];
    chat.activeTurn = {
      runId: 'native-run', sessionId: 'native-session', sessionKey: 'agent:main:justdo:product',
      lifecycleGeneration: null, id: 'turn', status: 'error', lastAgentSeq: 2,
      startedAt: 1, endedAt: 2, toolById: new Map(), items: [{ id: 'terminal', runId: 'native-run',
        firstSeq: 2, lastSeq: 2, startedAt: 2, updatedAt: 2, type: 'terminal', status: 'error', message: error }],
    } satisfies AssistantTurn;
    document.body.append(chat);
    await chat.updateComplete;
    expect(chat.shadowRoot!.textContent).not.toContain(error);

    const root = chat.shadowRoot!;
    const retryLabel = () => root.querySelector('.chat-working-indicator__label');
    const retryDetail = () => root.querySelector('.chat-working-indicator__detail');
    const backoff = { ...receipt(Disposition.Pending, Phase.Checking), attempt: 0, retryAt: Date.now() + 5_000 };
    resolve({ success: true, presentations: [backoff] });
    await vi.waitFor(async () => {
      await chat.updateComplete;
      expect(retryLabel()?.textContent?.trim()).toBe(i18nService.t('coworkWorkingRetrying'));
    });
    const label = retryLabel()!;
    const question = root.querySelector('.chat-group--user')!;
    expect(question.textContent).toContain('Retry the saved task');
    expect(question.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(root.textContent).not.toContain(error);
    expect(retryDetail()?.textContent).toContain(i18nService.t('coworkProgressRetryCount').replace('{attempt}', '1').replace('{max}', '2'));
    expect(retryDetail()?.textContent).toContain(i18nService.t('coworkProgressRetryIn').replace('{seconds}', '5'));
    expect(retryDetail()?.getAttribute('aria-live')).toBe('off');
    await vi.advanceTimersByTimeAsync(1_000);
    await chat.updateComplete;
    expect(retryLabel()).toBe(label);
    expect(retryDetail()?.textContent).toContain(i18nService.t('coworkProgressRetryIn').replace('{seconds}', '4'));
    await vi.advanceTimersByTimeAsync(4_000);
    await chat.updateComplete;
    expect(retryLabel()?.textContent?.trim()).toBe(i18nService.t('coworkErrorRetryPreparing'));
    expect(retryDetail()?.textContent?.trim()).toBe(i18nService.t('coworkProgressRetryCount').replace('{attempt}', '1').replace('{max}', '2'));

    const finalError = 'last retry failure';
    const pending = receipt(Disposition.Pending, Phase.Preparing, 2);
    const successor = { ...pending.runs[0], runId: 'successor', clientTurnId: 'successor', attempt: 1 };
    publish({ ...pending, runs: [...pending.runs, successor] });
    await chat.updateComplete;
    expect(retryLabel()?.textContent?.trim()).toBe(i18nService.t('coworkErrorRetryPreparing'));
    expect(retryDetail()?.textContent).not.toContain(i18nService.t('coworkProgressRetryIn').replace('{seconds}', '4'));
    chat.messages = [...chat.messages, { role: 'assistant', content: finalError, errorMessage: finalError,
      stopReason: 'error', runId: 'successor', __openclaw: { id: 'successor-entry', runId: 'successor' } }];
    publish({ ...pending, revision: 3, phase: Phase.Unknown, runs: [...pending.runs, successor] });
    await chat.updateComplete;
    expect(chat.shadowRoot!.textContent).not.toContain(error);
    expect(chat.shadowRoot!.textContent).not.toContain(finalError);
    expect(retryLabel()?.textContent?.trim()).toBe(i18nService.t('coworkErrorRetryChecking'));

    publish({ ...pending, revision: 4, phase: Phase.Failed, runs: [
      { ...pending.runs[0], disposition: Disposition.Superseded },
      { ...successor, disposition: Disposition.Final },
    ] });
    await chat.updateComplete;
    expect(chat.shadowRoot!.textContent).not.toContain(error);
    expect(chat.shadowRoot!.textContent).toContain(finalError);
    expect(retryLabel()).toBeNull();
    chat.remove();
    expect(remove).toHaveBeenCalledOnce();
  } finally {
    Object.defineProperty(window, 'electron', { configurable: true, value: original });
  }
});

test('holds a bound native error preview and reveals the same exact text when it is an authored final answer', async () => {
  const original = window.electron;
  Object.defineProperty(window, 'electron', { configurable: true, value: {
    ...original,
    cowork: {
      ...original?.cowork,
      getAutomaticErrorRetry: async () => ({ success: true, presentations: [receipt(Disposition.Candidate, Phase.Eligible)] }),
      onAutomaticErrorRetryChanged: () => () => {},
    },
  } });
  try {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const text = "Agent couldn't generate a response. Please try again.";
    const turn: AssistantTurn = {
      runId: 'native-run', sessionId: 'native-session', sessionKey: 'agent:main:justdo:product',
      lifecycleGeneration: null, id: 'turn', status: 'running', lastAgentSeq: 2,
      startedAt: 1, toolById: new Map(), items: [
        { id: 'preview', runId: 'native-run', firstSeq: 1, lastSeq: 2, startedAt: 1, updatedAt: 2,
          type: 'content', sourceMode: 'snapshot', status: 'streaming', text },
        { id: 'work', runId: 'native-run', firstSeq: 1, lastSeq: 1, startedAt: 1, updatedAt: 1,
          type: 'content', sourceMode: 'snapshot', status: 'completed', text: 'Work in progress' },
      ],
    };
    chat.productSessionId = 'product';
    chat.activeTurn = turn;
    document.body.append(chat);
    await vi.waitFor(() => expect(chat.shadowRoot!.textContent).toContain('Work in progress'));
    expect(chat.shadowRoot!.textContent).not.toContain(text);

    chat.activeTurn = { ...turn, status: 'final' };
    await chat.updateComplete;
    expect(chat.shadowRoot!.textContent).toContain(text);
  } finally {
    Object.defineProperty(window, 'electron', { configurable: true, value: original });
  }
});

test.each([false, true])('waits for exact output-cutoff reply evidence before drawing the warning (reply delivered=%s)', async delivered => {
  vi.useFakeTimers();
  const chat = document.createElement('justdo-chat') as JustDoChatElement;
  const warning = '⚠️ The model was cut off at its output token limit. Some work may be unfinished.';
  const endedAt = Date.now();
  const turn: AssistantTurn = {
    runId: 'cutoff-run', sessionId: 'native-session', sessionKey: 'agent:main:justdo:product',
    lifecycleGeneration: null, id: 'turn', status: 'error', lastAgentSeq: 2, startedAt: endedAt - 1,
    endedAt, toolById: new Map(), items: [{ id: 'terminal', runId: 'cutoff-run',
      firstSeq: 2, lastSeq: 2, startedAt: endedAt, updatedAt: endedAt, type: 'terminal', status: 'error', message: warning }],
  };
  chat.activeTurn = turn;
  document.body.append(chat);
  await chat.updateComplete;
  expect(chat.shadowRoot!.querySelector('.process-terminal--error')).toBeNull();
  expect(chat.shadowRoot!.querySelector('.chat-working-indicator__label')?.textContent?.trim())
    .toBe(i18nService.t('coworkErrorRetryChecking'));

  if (delivered) {
    chat.activeTurn = { ...turn, outputCutoffReply: 'The report was saved.' };
    await chat.updateComplete;
    expect(chat.shadowRoot!.textContent).toContain('The report was saved.');
  }
  await vi.advanceTimersByTimeAsync(5_000);
  await chat.updateComplete;
  expect(chat.shadowRoot!.querySelector('.chat-working-indicator__label')).toBeNull();
  expect(Boolean(chat.shadowRoot!.querySelector('.process-terminal--error'))).toBe(!delivered);
});

test('renders ordinary history immediately while retry metadata is still loading', async () => {
  const original = window.electron;
  Object.defineProperty(window, 'electron', { configurable: true, value: {
    ...original,
    cowork: {
      ...original?.cowork,
      getAutomaticErrorRetry: () => new Promise(() => {}),
      onAutomaticErrorRetryChanged: () => () => {},
    },
  } });
  try {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.productSessionId = 'product';
    chat.messages = [{ role: 'assistant', content: 'Ordinary answer', __openclaw: { id: 'reply' } }];
    document.body.append(chat);
    await chat.updateComplete;
    expect(chat.shadowRoot!.textContent).toContain('Ordinary answer');
    expect(chat.shadowRoot!.querySelector('.chat-working-indicator__label')).toBeNull();
    chat.remove();
  } finally {
    Object.defineProperty(window, 'electron', { configurable: true, value: original });
  }
});
