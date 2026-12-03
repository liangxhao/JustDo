import fs from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import { replyRecoveryRuntime as runtime, replyRecoveryRuntimeRequired as required } from './reply-recovery-runtime';

const { TARGETS, TERMINAL, RUN_LOOP, transform } = require('../../../../scripts/patches/v2026.10.7/046-settled-finalization-provider-retry.cjs').__testing;
const { transformKind: markExhaustion } = require('../../../../scripts/patches/v2026.10.7/031-goal-continuation-admission.cjs').__testing;
const { functionRange } = require('../../../../scripts/patches/v2026.10.7/prepared-read-patch-shapes.js');
const { findMatchingDelimiter } = require('../../../../scripts/patches/v2026.10.7/_patch-utils.js');
const runner = path.join(runtime, TARGETS.loop);
const runIdentity = { runId: 'child-run', sessionKey: 'agent:main:subagent:child', lifecycleGeneration: 'child-generation' };
const emptyRetryPrompt = 'Continue from the current state and produce the visible answer.';

let owner: string;
let runWithBudget: (resolve: () => Promise<unknown>) => Promise<unknown>;

function fixture(options: {
  maxRetries?: number;
  nativeChild?: boolean;
  replayInvalid?: boolean;
  stopDuringWait?: boolean;
  deliveryDuringWait?: 'delivered' | 'pending';
} = {}) {
  const stop = new AbortController();
  const wait = vi.fn(async (_delayMs: number, signal: AbortSignal) => {
    if (options.stopDuringWait) {
      stop.abort(Object.assign(new Error('Stopped by caller'), { code: 'fixture_stop' }));
      throw new Error('aborted', { cause: signal.reason });
    }
  });
  const emit = vi.fn();
  const installPrompt = vi.fn();
  const warn = vi.fn();
  const assertActive = vi.fn(() => stop.signal.throwIfAborted());
  const observe = vi.fn(async () => options.deliveryDuringWait ?? 'missing');
  const resolve = runInNewContext(`${owner}; ${TERMINAL}`, {
    log$3: { warn },
    MAX_MISSING_ASSISTANT_RETRIES: 1,
    COMPACTION_CONTINUATION_RETRY_INSTRUCTION: 'continue after compaction',
    projectAgentRunAttemptTerminal: () => ({}),
    isEmbeddedRunTerminalAbort: () => false,
    isEmbeddedRunTerminalTimeout: () => false,
    isEmbeddedRunTerminalInterrupted: () => false,
    resolveSilentToolResultReplyPayload: () => undefined,
    resolveSettledToolBatchEvidence: () => ({ intentionalTermination: false }),
    shouldTreatEmptyAssistantReplyAsSilent: () => false,
    resolveReplyExpectation: () => 'required',
    resolveSourceReplyDelivery: (_: unknown, observed: string) => observed,
    resolveReasoningOnlyRetryInstruction: () => null,
    resolveEmptyResponseRetryInstruction: ({ payloadCount }: { payloadCount: number }) => payloadCount === 0 ? emptyRetryPrompt : null,
    shouldRetryMissingAssistantTurn: () => false,
    isTerminalAssistantError: () => false,
    hasAttemptTerminalState: () => false,
    isCompactionReplayCheckpoint: () => false,
    resolveIncompleteTurnPayloadText: ({ payloadCount }: { payloadCount: number }) => payloadCount === 0 ? 'incomplete' : null,
    completeEmbeddedRun: (input: unknown) => ({ action: 'complete', input }),
    emitAgentEvent: emit,
    sleepWithAbort: wait,
  });
  const retryState = { emptyResponseAttempts: 0, reasoningOnlyAttempts: 0, missingAssistantAttempts: 0, compactionContinuationAttempts: 0 };
  const attempt = {
    terminal: { kind: 'ok' }, replayMetadata: { replaySafe: true },
    currentAttemptAssistant: { stopReason: 'stop', content: [] },
    toolMetas: [], itemLifecycle: { startedCount: 0, activeCount: 0, completedCount: 0 },
  };
  const projectResponse = (answer?: string) => resolve({
    runParams: {
      ...runIdentity, sessionId: 'child-session-id', abortSignal: stop.signal,
      config: { plugins: { entries: { 'runtime-services': { config: { settledFinalizationMaxRetries: options.maxRetries } } } } },
    },
    sessionPromptState: {
      activateInternalPrompt: installPrompt,
      activateCompactionContinuation: vi.fn(),
      clearCompactionContinuation: vi.fn(),
    },
    subagentEmptyResponseRetryAuthority: options.nativeChild === false
      ? undefined : { lifecycleGeneration: runIdentity.lifecycleGeneration, assertActive },
    observeRetryReplyDelivery: observe,
    readTerminalToolPresentation: () => undefined,
    activeErrorContext: { provider: 'fixture', model: 'child' },
    attempt,
    attemptAssistant: attempt.currentAttemptAssistant,
    attemptCompactionCount: options.deliveryDuringWait ? 1 : 0,
    replayState: { replayInvalid: options.replayInvalid, hadPotentialSideEffects: false },
    prepared: { replyDeliveryState: 'missing', payloadsWithToolMedia: answer ? [{ text: answer }] : [] },
    terminalState: { outcome: { status: 'ok', stopReason: 'stop' } },
    settledTurnFinalizationOutcome: 'not-attempted',
    retryState,
  });
  return { projectResponse, emit, wait, installPrompt, observe, retryState, signal: stop.signal, warn };
}

describe.skipIf(!required && !fs.existsSync(runner))('delegated empty reply recovery', () => {
  beforeAll(() => {
    const source = markExhaustion(fs.readFileSync(runner, 'utf8'), 'replyResolution', runner);
    const patched = transform(source, 'loop');
    owner = `${functionRange(patched, 'resolveConfiguredReplyRetryLimit').text}\nasync ${functionRange(patched, TERMINAL).text}`;
    const loop = functionRange(patched, RUN_LOOP).text;
    const start = loop.indexOf('if (terminalResolution.action === "retry")');
    const end = findMatchingDelimiter(loop, loop.indexOf('{', start), '{', '}', 'terminal retry dispatch') + 1;
    runWithBudget = runInNewContext(`
      ${['createRunRetryBudget', 'isRunRetryBudgetExhausted', 'beginRunAttempt', 'recordRunRetry']
        .map(name => functionRange(patched, name).text).join('\n')}
      async resolve => {
        const runRetryBudget = createRunRetryBudget(32);
        while (!isRunRetryBudgetExhausted(runRetryBudget)) {
          beginRunAttempt(runRetryBudget);
          const terminalResolution = await resolve();
          if (terminalResolution.action === 'tool-progress') {
            recordRunRetry(runRetryBudget, 'progress_continuation');
            continue;
          }
          ${loop.slice(start, end)}
          return {
            terminal: terminalResolution,
            dispatched: runRetryBudget.attemptsDispatched,
            nativeRemaining: runRetryBudget.maxAttempts - runRetryBudget.attemptsCounted
          };
        }
        return { terminal: 'native-limit' };
      }`);
  });

  it('continues the same run after repeated empty stops and completes with the next visible answer', async () => {
    const f = fixture();
    const waits = [5_000, 10_000, 15_000, 15_000];
    for (const delayMs of waits) {
      expect(await f.projectResponse()).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
      expect(f.wait).toHaveBeenLastCalledWith(delayMs, f.signal);
    }
    expect(await f.projectResponse('Delegated work completed.')).toMatchObject({
      action: 'complete', input: { payloadCount: 1, payloadsForTerminalPath: [{ text: 'Delegated work completed.' }] },
    });
    const event = { ...runIdentity, stream: 'run_status' };
    expect(f.emit.mock.calls).toEqual(waits.flatMap((delayMs, index) => [
      [{ ...event, data: { phase: 'retrying', reason: 'empty_response', retryAttempt: index + 1, maxRetries: 20, delayMs } }],
      [{ ...event, data: { phase: 'starting_model' } }],
    ]));
    expect(f.installPrompt).toHaveBeenCalledTimes(4);
  });

  it.each([0, 50])('retains the original terminal result at a limit of %i', async maxRetries => {
    const f = fixture({ maxRetries });
    expect(await runWithBudget(f.projectResponse)).toMatchObject({
      terminal: { action: 'complete', input: { incompleteTurnText: 'incomplete' } },
      dispatched: maxRetries + 1, nativeRemaining: 31,
    });
    expect(f.wait).toHaveBeenCalledTimes(maxRetries);
    expect(f.installPrompt).toHaveBeenCalledTimes(maxRetries);
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining(`attempts=${maxRetries}/${maxRetries}`));
  });

  it('keeps native progress continuation from refunding an already exempt attempt', async () => {
    const f = fixture();
    const resolve = vi.fn(() => f.projectResponse('Completed after tool progress.'))
      .mockImplementationOnce(f.projectResponse)
      .mockResolvedValueOnce({ action: 'tool-progress' });
    expect(await runWithBudget(resolve)).toMatchObject({
      terminal: { action: 'complete', input: { payloadCount: 1 } },
      dispatched: 3, nativeRemaining: 30,
    });
  });

  it.each([{ nativeChild: false }, { replayInvalid: true }])('preserves native recovery outside the expanded retry policy', async options => {
    const f = fixture(options);
    expect(await f.projectResponse()).toEqual({ action: 'retry' });
    expect(await f.projectResponse()).toMatchObject({ action: 'complete', input: { replyGenerationExhausted: true } });
    expect(f.wait).not.toHaveBeenCalled();
    expect(f.emit).not.toHaveBeenCalled();
  });

  it.each(['delivered', 'pending'] as const)('honors %s delivery discovered during the wait before compaction recovery', async deliveryDuringWait => {
    const f = fixture({ deliveryDuringWait });
    expect(await f.projectResponse()).toMatchObject({
      action: 'complete', input: { prepared: { replyDeliveryState: deliveryDuringWait } },
    });
    expect(f.observe).toHaveBeenCalledOnce();
    expect(f.emit).toHaveBeenCalledTimes(1);
    expect(f.installPrompt).not.toHaveBeenCalled();
  });

  it('does not start another attempt after Stop interrupts the wait', async () => {
    const f = fixture({ stopDuringWait: true });
    const completion = f.projectResponse();
    await expect(completion).rejects.toBe(f.signal.reason);
    expect(f.retryState.emptyResponseAttempts).toBe(0);
    expect(f.emit).toHaveBeenCalledTimes(1);
    expect(f.installPrompt).not.toHaveBeenCalled();
  });
});
