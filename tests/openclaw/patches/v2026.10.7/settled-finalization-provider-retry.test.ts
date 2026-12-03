import fs from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';

import { replyRecoveryRuntime as runtime, replyRecoveryRuntimeRequired as required } from './reply-recovery-runtime';

const { TARGETS, OWNER, TERMINAL, RUN_LOOP, transform, verifyCurrent } = require('../../../../scripts/patches/v2026.10.7/046-settled-finalization-provider-retry.cjs').__testing;
const { transform: transformCutoff } = require('../../../../scripts/patches/v2026.10.7/048-settled-finalization-output-cutoff.cjs').__testing;
const { functionRange } = require('../../../../scripts/patches/v2026.10.7/prepared-read-patch-shapes.js');
const projection = path.join(runtime, TARGETS.projection);
const fallbackText = 'The tool run finished, but no final summary was produced. I did not repeat any completed actions.';

const baseResult = {
  terminal: { kind: 'ok' },
  toolMetas: [],
  itemLifecycle: { startedCount: 0, activeCount: 0, completedCount: 0 },
  replayMetadata: { replaySafe: true },
  messagingToolSentTexts: [],
  messagingToolSentMediaUrls: [],
  messagingToolSentTargets: [],
};
const transportReceipt = {
  type: 'provider_transport_failure',
  details: { phase: 'before_message_stream_start', eventsEmitted: false },
};

function project(status?: number, retryAfterMs?: number) {
  const source = transform(fs.readFileSync(projection, 'utf8'), 'projection');
  const result = runInNewContext(`${functionRange(source, OWNER.projection).text}; ${OWNER.projection}`, {
    extractFailoverHttpStatus: () => status,
    isRetryableAssistantError: () => true,
    isAuthAssistantError: (message: { errorMessage: string }) => message.errorMessage.includes('invalid API key'),
    isBillingAssistantError: (message: { errorMessage: string }) => message.errorMessage.includes('insufficient quota'),
    isRateLimitAssistantError: () => false,
    resolveRetryAfterMs: () => retryAfterMs,
    assertSettledTurnFinalizationResult: () => { throw new Error('existing native validation'); },
  });
  return (assistant: Record<string, unknown>, options: {
    builtIn?: boolean;
    attempt?: Partial<typeof baseResult>;
  } = {}) => result({
    ...baseResult, ...options.attempt,
    currentAttemptCompletedAssistant: { errorMessage: 'temporary model failure', stopReason: 'error', content: [], ...assistant },
  }, options.builtIn !== false);
}

function runFinalizer(
  outcomes: readonly ('empty' | 'temporary' | 'permanent' | 'answered')[],
  options: {
    builtIn?: boolean;
    maxRetries?: number;
    cutoff?: boolean;
    deliveryDuringWait?: string;
    stopDuringWait?: boolean;
    originalFailure?: 'transient-transport' | 'unclassified';
  } = {},
) {
  let source = transform(fs.readFileSync(path.join(runtime, TARGETS.loop), 'utf8'), 'loop');
  if (options.cutoff) source = transformCutoff(source, 'runner');
  const stopReason = options.cutoff ? 'length' : options.originalFailure ? 'error' : 'stop';
  const terminalOutcome = options.originalFailure
    ? { status: 'error', stopReason, error: 'The original provider response ended without a reply.' }
    : { status: 'ok', stopReason };
  const original = {
    assistantTexts: [],
    currentAttemptCompletedAssistant: { stopReason },
    ...(options.originalFailure === 'transient-transport' ? {
      settledTurnFinalizationContext: { source: 'openclaw-transcript', messages: [
        { role: 'user', content: 'Write the note.' },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'write-note', name: 'write' }] },
        { role: 'toolResult', toolCallId: 'write-note', toolName: 'write', content: 'Note saved.' },
      ] },
    } : {}),
  };
  const answer = { text: 'Verified the saved tool evidence.', stopReason: 'stop' };
  let index = 0;
  const run = vi.fn(async (_request: { settledAttempt: typeof original }) => {
    const outcome = outcomes[index++];
    if (outcome === 'temporary') throw new Error('temporary provider failure', {
      cause: { kind: 'settled-finalization-provider-retry' },
    });
    if (outcome === 'permanent') throw new Error('invalid API key');
    return outcome === 'answered'
      ? { outcome, attempt: { currentAttemptCompletedAssistant: answer, assistantTexts: [answer.text] } }
      : { outcome, attempt: original };
  });
  const abortController = new AbortController();
  const emit = vi.fn();
  const delay = vi.fn(async (_durationMs: number, signal: AbortSignal) => {
    if (options.stopDuringWait) abortController.abort();
    signal.throwIfAborted();
  });
  const fallback = vi.fn(() => original);
  const retryLimit = functionRange(source, 'resolveConfiguredReplyRetryLimit').text;
  const owner = runInNewContext(`${retryLimit}\nasync ${functionRange(source, OWNER.loop).text}; ${OWNER.loop}`, {
    Error,
    MAX_EMPTY_SETTLED_FINALIZATION_ATTEMPTS: 2,
    SETTLED_TOOL_FINALIZATION_FALLBACK_TEXT: fallbackText,
    log$3: { warn: vi.fn() },
    formatErrorMessage: String,
    observeReplyDelivery: async () => (delay.mock.calls.length ? options.deliveryDuringWait : undefined) ?? 'missing',
    prepareEmbeddedRunTerminal: ({ attempt, replyDeliveryState }: { attempt: typeof original; replyDeliveryState: string }) => ({
      replyDeliveryState, payloadsWithToolMedia: attempt.assistantTexts.map(text => ({ text })),
    }),
    resolveSettledTurnFinalizationRequest: () => 'Native tool-free instruction.',
    resolveAdmittedRunActiveAssertion: () => vi.fn(),
    resolveSessionWriterDeliveryAuthority: () => undefined,
    isEmbeddedRunTerminalTimeout: () => false,
    isBuiltInOpenClawAgentHarness: () => options.builtIn !== false,
    classifyAgentRunTerminalOutcome: ({ status }: { status: string }) => status === 'error' ? 'failure' : 'success',
    runPreparedSettledTurnFinalization: run,
    emitAgentEvent: emit,
    sleepWithAbort: delay,
    resolveSourceReplyDelivery: (_: unknown, state: string) => state,
    mergeUsageIntoAccumulator: vi.fn(),
    mergeAttemptRunStatsIntoAccumulator: vi.fn(),
    buildSettledToolFallbackAttemptResult: fallback,
    persistSettledToolFallbackTranscript: async () => undefined,
    resolveEmbeddedRunAttemptTerminalOutcome: () => ({ status: 'ok' }),
    buildAgentRunTerminalOutcome: (outcome: object) => outcome,
    resolveFinalAssistantVisibleText: (assistant?: { text?: string }) => assistant?.text,
    isSilentReplyText: () => false,
    isReplyPayloadTerminalContent: () => true,
    setReplyPayloadMetadata: (payload: object) => payload,
    markReplyPayloadForSourceSuppressionDelivery: vi.fn(),
  });
  const completion = owner({
    initial: { attempt: original, terminalState: { outcome: terminalOutcome } },
    finalization: {
      preparedAttempt: {
        runId: 'native-run', sessionKey: 'native-key', lifecycleGeneration: 'native-generation',
        ...(options.maxRetries === undefined ? {} : { config: { plugins: { entries: {
          'runtime-services': { config: { settledFinalizationMaxRetries: options.maxRetries } },
        } } } }),
      },
      abortSignal: abortController.signal,
      harness: { finalizeSettledTurn: vi.fn() },
    },
    terminalBase: { runParams: {}, activeErrorContext: {}, usageAccumulator: {} },
  });
  return { completion, run, emit, delay, fallback, signal: abortController.signal };
}

describe.skipIf(!required && !fs.existsSync(projection))('native tool-free finalizer provider recovery', () => {
  it('retains a retry receipt for temporary provider failures before output', () => {
    for (const operation of [
      () => project(503, 1_000)({}),
      () => project()({ diagnostics: [transportReceipt] }),
    ]) {
      let evidence: unknown;
      try { operation(); } catch (error) { evidence = (error as Error).cause; }
      expect(evidence).toEqual({ kind: 'settled-finalization-provider-retry' });
    }
  });

  it('preserves delivery, scope, provider and timeout guards', () => {
    expect(() => project(503)({}, { builtIn: false })).toThrow('existing native validation');
    expect(() => project(503, 30_000)({})).toThrow('existing native validation');
    expect(() => project(429)({})).toThrow('existing native validation');
    expect(() => project(503)({ errorMessage: '503 invalid API key' })).toThrow('existing native validation');
    expect(() => project(503)({ content: [{ type: 'text', text: 'partial result' }] })).toThrow('existing native validation');
    expect(() => project()({ diagnostics: [{ ...transportReceipt, details: { eventsEmitted: true } }] }))
      .toThrow('existing native validation');
    expect(() => project(503)({}, { attempt: { terminal: { kind: 'aborted' } } }))
      .toThrow('did not complete successfully');
    expect(() => project(503)({}, { attempt: { toolMetas: [{}] } })).toThrow('reported capability activity');
  });

  it('advances the same waiting schedule across empty and temporary results', async () => {
    const f = runFinalizer(['temporary', 'empty', 'temporary', 'answered']);
    expect(await f.completion).toMatchObject({ finalizationOutcome: 'answered' });
    expect(f.run).toHaveBeenCalledTimes(4);
    const waits = [5_000, 10_000, 15_000];
    expect(f.delay.mock.calls).toEqual(waits.map(ms => [ms, f.signal]));
    const event = {
      runId: 'native-run', sessionKey: 'native-key', lifecycleGeneration: 'native-generation',
      stream: 'run_status',
    };
    expect(f.emit.mock.calls).toEqual(waits.flatMap((delayMs, index) => [
      [{ ...event, data: {
        phase: 'retrying', reason: 'settled_finalization', retryAttempt: index + 1, maxRetries: 20, delayMs,
      } }],
      [{ ...event, data: { phase: 'starting_model' } }],
    ]));
    for (const index of waits.keys()) {
      const waited = f.delay.mock.invocationCallOrder[index];
      const starting = f.emit.mock.invocationCallOrder[index * 2 + 1];
      expect(f.emit.mock.invocationCallOrder[index * 2]).toBeLessThan(waited);
      expect(starting).toBeGreaterThan(waited);
      expect(starting).toBeLessThan(f.run.mock.invocationCallOrder[index + 1]);
    }
    expect(f.fallback).not.toHaveBeenCalled();
  });

  it('retries a transient summary failure after the original post-tool transport failure', async () => {
    const f = runFinalizer(['temporary', 'empty', 'answered'], { originalFailure: 'transient-transport' });

    expect(await f.completion).toMatchObject({
      finalizationOutcome: 'answered', terminalState: { outcome: { status: 'ok' } },
    });
    expect(f.run).toHaveBeenCalledTimes(3);
    const savedContext = f.run.mock.calls[0][0].settledAttempt.settledTurnFinalizationContext;
    expect(savedContext?.messages.filter(message => message.role === 'toolResult')).toEqual([
      expect.objectContaining({ toolCallId: 'write-note', content: 'Note saved.' }),
    ]);
    expect(f.run.mock.calls.every(([request]) => request.settledAttempt.settledTurnFinalizationContext === savedContext))
      .toBe(true);
    expect(f.delay.mock.calls).toEqual([5_000, 10_000].map(ms => [ms, f.signal]));
    expect(f.fallback).not.toHaveBeenCalled();
  });

  it('keeps the original failure when settled summary retries lack native transient evidence', async () => {
    const f = runFinalizer(['temporary', 'answered'], { originalFailure: 'unclassified' });

    expect(await f.completion).toMatchObject({
      finalizationOutcome: 'failed',
      terminalState: { outcome: {
        status: 'error', stopReason: 'error', error: 'The original provider response ended without a reply.',
      } },
    });
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.delay).not.toHaveBeenCalled();
  });

  it.each([
    { maxRetries: undefined, retryCount: 20 },
    { maxRetries: 50, retryCount: 50 },
  ])('exhausts $retryCount retries and delivers the fallback once', async ({ maxRetries, retryCount }) => {
    const f = runFinalizer([...Array<'empty'>(retryCount + 1).fill('empty'), 'answered'], { maxRetries });
    expect(await f.completion).toMatchObject({ finalizationOutcome: 'completed-empty' });
    expect(f.run).toHaveBeenCalledTimes(retryCount + 1);
    const waits = [5_000, 10_000, ...Array<number>(retryCount - 2).fill(15_000)];
    expect(f.delay.mock.calls).toEqual(waits.map(ms => [ms, f.signal]));
    expect(f.fallback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: fallbackText }));
  });

  it('preserves the original cutoff after exhausting the configured retries', async () => {
    const f = runFinalizer(['empty', 'empty', 'empty', 'answered'], { cutoff: true, maxRetries: 2 });
    expect(await f.completion).toMatchObject({
      finalizationOutcome: 'failed', terminalState: { outcome: { status: 'error', stopReason: 'length' } },
    });
    expect(f.run).toHaveBeenCalledTimes(3);
    expect(f.delay.mock.calls).toEqual([5_000, 10_000].map(ms => [ms, f.signal]));
    expect(f.fallback).not.toHaveBeenCalled();
  });

  it('keeps the first tool-free summary attempt when the configured retry budget is zero', async () => {
    const f = runFinalizer(['empty', 'answered'], { maxRetries: 0 });
    expect(await f.completion).toMatchObject({ finalizationOutcome: 'completed-empty' });
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.delay).not.toHaveBeenCalled();
    expect(f.emit).not.toHaveBeenCalled();
    expect(f.fallback).toHaveBeenCalledOnce();
  });

  it('keeps the custom empty limit and does not repeat a permanent provider failure', async () => {
    const custom = runFinalizer(['empty', 'empty', 'answered'], { builtIn: false });
    const permanent = runFinalizer(['permanent', 'answered']);
    await Promise.all([custom.completion, permanent.completion]);
    expect(custom.run).toHaveBeenCalledTimes(2);
    expect(permanent.run).toHaveBeenCalledOnce();
    expect(custom.delay).not.toHaveBeenCalled();
    expect(permanent.delay).not.toHaveBeenCalled();
  });

  it.each(['empty', 'temporary'] as const)('stops retrying when delivery appears while waiting after %s', async outcome => {
    const f = runFinalizer([outcome, 'answered'], { deliveryDuringWait: 'delivered' });
    expect(await f.completion).toMatchObject({ finalizationOutcome: 'failed', prepared: { replyDeliveryState: 'delivered' } });
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.emit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: expect.objectContaining({ phase: 'retrying' }) }));
    expect(f.fallback).not.toHaveBeenCalled();
  });

  it('preserves cancellation without another model request or fallback reply', async () => {
    const f = runFinalizer(['empty', 'answered'], { stopDuringWait: true });
    expect(await f.completion).toMatchObject({ finalizationOutcome: 'failed' });
    expect(f.delay.mock.calls).toEqual([[5_000, f.signal]]);
    expect(f.emit).toHaveBeenCalledOnce();
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.fallback).not.toHaveBeenCalled();
  });

  it('keeps each locked source transformation idempotent', () => {
    for (const [kind, target] of Object.entries(TARGETS) as [string, string][]) {
      const source = fs.readFileSync(path.join(runtime, target), 'utf8');
      const patched = transform(source, kind);
      expect(transform(patched, kind)).toBe(patched);
    }
  });

  it('verifies the composed finalizer with the native reply projection binding renamed', () => {
    const source = transform(fs.readFileSync(path.join(runtime, TARGETS.loop), 'utf8'), 'loop');
    const composed = transformCutoff(source, 'runner');
    const finalizer = functionRange(composed, OWNER.loop).text.replace(/\bprepared\b/gu, 'prepared2');
    const otherOwners = [TERMINAL, RUN_LOOP].map(owner => `async ${functionRange(composed, owner).text}`);
    const budgetOwners = ['resolveConfiguredReplyRetryLimit', 'isDelegatedReplyRetryRun',
      'isRunRetryBudgetExhausted', 'beginRunAttempt', 'recordRunRetry']
      .map(owner => functionRange(composed, owner).text);
    const renamed = [`async ${finalizer}`, ...otherOwners, ...budgetOwners].join('\n');
    const compiled = transformSync(renamed, { format: 'esm', target: 'esnext' }).code;
    expect(() => verifyCurrent(compiled, 'loop')).not.toThrow();
    expect(() => verifyCurrent(renamed.replace('finalizationAttempt += 1;', ''), 'loop'))
      .toThrow('isolated finalization retry owner changed');
    expect(() => verifyCurrent(renamed.replace('prepared2 = { ...prepared2, replyDeliveryState:', 'other = { ...prepared2, replyDeliveryState:'), 'loop'))
      .toThrow('isolated finalization retry owner changed');
    expect(() => verifyCurrent(compiled.replace('runRetryBudget.emptyResponseRetryPending = true;', ''), 'loop'))
      .toThrow('delegated empty reply retry authority or native attempt reservation changed');
  });
});
