/** @vitest-environment jsdom */

import './justdo-chat';

import {
  AutomaticErrorRetryDisposition as Disposition,
  AutomaticErrorRetryPhase as Phase,
  type AutomaticErrorRetryPresentation,
} from '@shared/cowork/automaticErrorRetry';
import type { SessionRunTiming } from '@shared/cowork/sessionRun';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import { ChatController } from '../gateway/chat-controller';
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
    const root = chat.shadowRoot!;
    const question = root.querySelector('.chat-group--user')!;
    expect(question?.textContent).toContain('Retry the saved task');
    expect(root.textContent).not.toContain(error);
    const retryLabel = () => root.querySelector('.chat-working-indicator__label');
    const retryDetail = () => root.querySelector('.chat-working-indicator__detail');
    const backoff = { ...receipt(Disposition.Pending, Phase.Checking), attempt: 0, retryAt: Date.now() + 5_000 };
    resolve({ success: true, presentations: [backoff] });
    await vi.waitFor(async () => {
      await chat.updateComplete;
      expect(retryLabel()?.textContent?.trim()).toBe(i18nService.t('coworkWorkingRetrying'));
    });
    const label = retryLabel()!;
    expect(root.querySelector('.chat-group--user')).toBe(question);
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

test.each(['live event', 'history read', 'run timings', 'settled successor'] as const)('hides a superseded Gateway failure under the managed session alias using %s', async source => {
  const diagnostic = "Your request couldn't be completed: ⚠️ Agent couldn't generate a response. Please try again.";
  const completed = receipt(Disposition.Superseded, Phase.Completed);
  const originalRun = completed.runs[0];
  const successor: AutomaticErrorRetryPresentation['runs'][number] = {
    ...originalRun, runId: 'successor', clientTurnId: 'successor', attempt: 1,
    predecessorRunId: originalRun.runId, disposition: Disposition.Final,
  };
  completed.runs.push(successor);
  let publish!: (value: AutomaticErrorRetryPresentation) => void;
  const original = window.electron;
  Object.defineProperty(window, 'electron', { configurable: true, value: {
    ...original,
    cowork: {
      ...original?.cowork,
      getAutomaticErrorRetry: async () => ({
        success: true,
        presentations: source === 'history read' ? [{ ...completed, phase: Phase.Failed, revision: 0 }] : [],
      }),
      onAutomaticErrorRetryChanged: (callback: typeof publish) => { publish = callback; return () => {}; },
    },
  } });
  const controller = new ChatController();
  try {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    chat.productSessionId = 'product';
    chat.controller = controller;
    const failure = {
      role: 'custom', customType: 'run-failed-before-reply', content: diagnostic, display: true, timestamp: 4,
      __openclaw: { id: 'failure-entry', seq: 4, runId: 'native-run' },
    };
    const otherFailure = {
      ...failure, content: 'A different run failed.', timestamp: 2,
      __openclaw: { id: 'different-entry', seq: 2, runId: 'different-run' },
    };
    const messages = [
      { role: 'user', content: 'Earlier task', timestamp: 1, __openclaw: { id: 'earlier-task', seq: 1 } },
      otherFailure,
      { role: 'user', content: 'Current task', timestamp: 3, __openclaw: { id: 'current-task', seq: 3 } },
      failure,
      { role: 'assistant', content: 'The task is complete.', timestamp: 5,
        __openclaw: { id: 'answer-entry', seq: 5, runId: 'successor' } },
    ];
    controller.state.sessionKey = 'justdo:product';
    controller.state.connected = true;
    controller.state.client = { generation: 1, stop() {}, request: async () => ({
      messages, sessionId: 'native-session', hasMore: false,
      sessionInfo: { sessionId: 'native-session', activeLeafEntryId: 'answer-entry', activeRunIds: [] },
    }) } as never;
    await controller.loadHistory();
    document.body.append(chat);
    await chat.updateComplete;
    const root = chat.shadowRoot!;
    if (source !== 'history read') {
      await vi.waitFor(() => expect(root.textContent).toContain(diagnostic));
      if (source === 'live event') {
        publish(completed);
      } else if (source === 'settled successor') {
        const timing: SessionRunTiming = {
          id: 'successor-timing', sessionId: 'product', rootRunId: successor.runId, clientTurnId: successor.clientTurnId,
          startedAt: 4, endedAt: 5, state: 'completed', automaticErrorRetry: successor,
        };
        chat.runTimings = [timing];
        await chat.updateComplete;
        expect(root.textContent).toContain(diagnostic);
        chat.runTimings = [{ ...timing, executionTiming: { startedAt: 4, endedAt: 5 } }];
      } else {
        chat.runTimings = [{
          id: 'original-timing', sessionId: 'product', rootRunId: originalRun.runId, clientTurnId: originalRun.clientTurnId,
          startedAt: 3, endedAt: 4, state: 'failed', automaticErrorRetry: originalRun,
        }, {
          id: 'foreign-timing', sessionId: 'product', rootRunId: 'different-run', clientTurnId: 'different-run',
          startedAt: 1, endedAt: 2, state: 'failed', automaticErrorRetry: { ...originalRun, nativeSessionId: 'foreign-session' },
        }];
      }
    }
    await vi.waitFor(() => {
      expect(root.textContent).toContain('The task is complete.');
      expect(root.textContent).not.toContain(diagnostic);
    });

    await controller.loadHistory();
    await chat.updateComplete;
    expect(root.textContent?.includes('The task is complete.')).toBe(true);
    expect(root.textContent?.includes(otherFailure.content)).toBe(true);
    expect(root.textContent?.includes(diagnostic)).toBe(false);
    expect(controller.getLoadedMessages()).toContainEqual(failure);
  } finally {
    controller.disconnect();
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

test('keeps prior history and useful partial output mounted when retry metadata times out', async () => {
  vi.useFakeTimers();
  const nativeFailure = "Agent couldn't generate a response. Please try again.";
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
    chat.messages = [
      { role: 'assistant', content: 'Previous answer', __openclaw: { id: 'earlier' } },
      { role: 'user', content: 'Current question', __openclaw: { id: 'question' } },
      { role: 'assistant', content: [{ type: 'text', text: 'The report is ready' }, { type: 'text', text: nativeFailure }],
        stopReason: 'error', __openclaw: { id: 'failed' } },
      { role: 'assistant', content: nativeFailure, stopReason: 'error', __openclaw: {
        id: 'file-only-failure', media: [{ path: 'E:/out/proof.pdf', fileName: 'proof.pdf', contentType: 'application/pdf' }],
      } },
      { role: 'assistant', content: nativeFailure, stopReason: 'error', __openclaw: {
        id: 'image-reference', media: [{ path: 'E:/out/still-loading.png', contentType: 'image/png' }],
      } },
      { role: 'assistant', content: nativeFailure, stopReason: 'error', __openclaw: { id: 'native-delivery' },
        openclawDelivery: { mediaUrls: ['E:/out/delivered.pdf'] } },
    ];
    document.body.append(chat);
    await chat.updateComplete;
    const root = chat.shadowRoot!;
    const earlier = root.querySelector('[data-entry-id="earlier"]');
    const checking = () => root.querySelector('.chat-working-indicator__label');
    expect(earlier?.textContent).toContain('Previous answer');
    expect(root.textContent).toContain('The report is ready');
    expect(root.textContent).toContain('proof.pdf');
    expect(root.textContent).toContain('delivered.pdf');
    expect(root.querySelector('[data-entry-id="image-reference"]')).toBeNull();
    expect(root.textContent).not.toContain(nativeFailure);
    expect(checking()?.textContent?.trim()).toBe(i18nService.t('coworkErrorRetryChecking'));

    await vi.advanceTimersByTimeAsync(5000);
    await chat.updateComplete;
    expect(root.querySelector('[data-entry-id="earlier"]')).toBe(earlier);
    expect(root.textContent).toContain(nativeFailure);
    expect(root.textContent).toContain('proof.pdf');
    expect(checking()).toBeNull();
  } finally {
    Object.defineProperty(window, 'electron', { configurable: true, value: original });
  }
});

test('keeps the active answer and timer while checking a prior error from the same run', async () => {
  const original = window.electron;
  let publish!: (value: AutomaticErrorRetryPresentation) => void;
  Object.defineProperty(window, 'electron', { configurable: true, value: {
    ...original,
    cowork: {
      ...original?.cowork,
      getAutomaticErrorRetry: () => new Promise(() => {}),
      onAutomaticErrorRetryChanged: (listener: typeof publish) => { publish = listener; return () => {}; },
    },
  } });
  try {
    const chat = document.createElement('justdo-chat') as JustDoChatElement;
    const startedAt = Date.now() - 2_000;
    chat.productSessionId = 'product';
    chat.messages = [{ role: 'assistant', content: error, errorMessage: error, stopReason: 'error',
      runId: 'native-run', __openclaw: { id: 'prior-attempt', runId: 'native-run' } }];
    chat.activeTurn = {
      runId: 'native-run', sessionId: 'native-session', sessionKey: 'agent:main:justdo:product',
      lifecycleGeneration: null, id: 'turn', status: 'running', lastAgentSeq: 3, startedAt,
      modelRef: 'internal/model', toolById: new Map(), items: [{ id: 'answer', runId: 'native-run',
        firstSeq: 3, lastSeq: 3, startedAt, updatedAt: startedAt, type: 'content',
        sourceMode: 'delta', status: 'streaming', text: 'Current answer' }],
    } satisfies AssistantTurn;
    document.body.append(chat);
    await chat.updateComplete;

    const root = chat.shadowRoot!;
    expect(root.textContent).toContain('Current answer');
    const footer = root.querySelector('.active-turn__footer');
    expect(footer).not.toBeNull();
    expect(root.textContent).not.toContain(error);
    expect(root.textContent).not.toContain(i18nService.t('coworkErrorRetryChecking'));

    publish(receipt(Disposition.Candidate, Phase.Eligible));
    await chat.updateComplete;
    expect(root.querySelector('.active-turn__footer')).toBe(footer);
    expect(root.textContent).not.toContain(i18nService.t('coworkErrorRetryChecking'));
  } finally {
    Object.defineProperty(window, 'electron', { configurable: true, value: original });
  }
});
