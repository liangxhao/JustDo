import fs from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

import { replyRecoveryRuntime as runtime, replyRecoveryRuntimeRequired as required } from './reply-recovery-runtime';

const { TARGET, PREPARE, TERMINAL, transform } = require('../../../../scripts/patches/v2026.10.7/051-settled-tool-continuation.cjs').__testing;
const { transformRunner: transformFormatRecovery } = require('../../../../scripts/patches/v2026.10.7/029-tool-call-format-recovery.cjs').__testing;
const { transform: transformAdmission, transformKind: transformReplyResolution } = require('../../../../scripts/patches/v2026.10.7/031-goal-continuation-admission.cjs').__testing;
const { transform: transformRetry } = require('../../../../scripts/patches/v2026.10.7/046-settled-finalization-provider-retry.cjs').__testing;
const { transform: transformCutoff } = require('../../../../scripts/patches/v2026.10.7/048-settled-finalization-output-cutoff.cjs').__testing;
const { functionRange } = require('../../../../scripts/patches/v2026.10.7/prepared-read-patch-shapes.js');
const runner = path.join(runtime, TARGET);
const harness = path.join(runtime, 'dist/builtin-openclaw-Ci5YBsOb.mjs');

function fixture(toolName: 'read' | 'write', options: {
  outerBudgetAvailable?: boolean; progress?: boolean; failedToolResult?: boolean;
} = {}) {
  const sourceWithExhaustion = transformReplyResolution(fs.readFileSync(runner, 'utf8'), 'replyResolution', runner);
  const runnerSource = transform(transformRetry(sourceWithExhaustion, 'loop'));
  const harnessSource = fs.readFileSync(harness, 'utf8');
  const terminalAssistant = { role: 'assistant', stopReason: 'stop', content: [] };
  const answeredAssistant = { ...terminalAssistant, content: [{ type: 'text', text: 'Summary.' }] };
  const progress = options.progress ? [{ type: 'text', text: 'I will check the next file.' }] : [];
  const messagesSnapshot = [
    { role: 'user', content: 'Read the index and then the files it lists.' },
    { role: 'assistant', stopReason: 'toolUse', content: [...progress, { type: 'toolCall', id: 'index', name: toolName }] },
    { role: 'toolResult', toolCallId: 'index', toolName, isError: options.failedToolResult,
      content: [{ type: 'text', text: 'other.txt' }] },
    terminalAssistant,
  ];
  const replayMetadata = { replaySafe: toolName === 'read', hadPotentialSideEffects: toolName === 'write' };
  const attempt = {
    terminal: { kind: 'ok' },
    currentAttemptAssistant: terminalAssistant,
    currentAttemptCompletedAssistant: terminalAssistant,
    assistantTexts: progress.map(block => block.text),
    itemLifecycle: { startedCount: 1, activeCount: 0, completedCount: 1 },
    toolMetas: [{ toolCallId: 'index', toolName, replaySafe: replayMetadata.replaySafe }],
    replayMetadata,
    messagesSnapshot,
  };
  const summarize = vi.fn(async () => ({
    outcome: 'answered',
    attempt: { ...attempt, assistantTexts: ['Summary.'], currentAttemptCompletedAssistant: answeredAssistant },
  }));
  const installPrompt = vi.fn();
  const runParams = { runId: 'run', sessionId: 'session' };
  let replyDeliveryState: 'missing' | 'delivered' = 'missing';
  const assistantText = (message: { content: { type: string; text?: string }[] }) =>
    message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
  const source = [
    ...[
      'isCurrentAttemptReplaySafe', 'readSettledToolCalls', 'resolveSettledToolBatchEvidence', 'readAssistantSnapshotText',
      'hasComposedVisibleAnswerAfterSettledTools', 'countSettledTurnDeliveryPayloads',
    ].map(name => functionRange(harnessSource, name).text),
    functionRange(runnerSource, 'resolveSettledTurnFinalizationRequest').text,
    ...[PREPARE, TERMINAL].map(name => `async ${functionRange(runnerSource, name).text}`),
    `({ prepare: ${PREPARE}, terminal: ${TERMINAL} })`,
  ].join('\n');
  const { prepare, terminal } = runInNewContext(source, {
    AbortController, Error,
    MAX_MISSING_ASSISTANT_RETRIES: 1,
    log$3: { warn: vi.fn() },
    traceAttempts: false,
    resolveCurrentAttemptAssistant: (current: typeof attempt) => current.currentAttemptAssistant,
    hasAsyncActivity: () => false,
    hasAttemptTerminalState: () => false,
    isTerminalAssistantError: () => false,
    isEmbeddedRunTerminalAbort: () => false,
    isEmbeddedRunTerminalTimeout: () => false,
    isEmbeddedRunTerminalInterrupted: () => false,
    parseReplyDirectives: (text: string) => ({ text }),
    extractEmbeddedAssistantText: assistantText,
    resolveRawAssistantAnswerText: assistantText,
    getReplyPayloadMetadata: () => undefined,
    resolveReplyExpectation: () => 'required',
    resolveSilentToolResultReplyPayload: () => undefined,
    shouldTreatEmptyAssistantReplyAsSilent: () => false,
    resolveSettledToolTerminalContinuationInstruction: ({ payloadCount, attempt: current }: {
      payloadCount: number; attempt: typeof attempt;
    }) => payloadCount === 0 && current.toolMetas.length ? 'Tools are unavailable in this step.' : null,
    resolveSourceReplyDelivery: (_: unknown, state: string) => state,
    resolveAdmittedRunActiveAssertion: () => vi.fn(),
    resolveSessionWriterDeliveryAuthority: () => undefined,
    isBuiltInOpenClawAgentHarness: () => true,
    observeReplyDelivery: async () => replyDeliveryState,
    prepareEmbeddedRunTerminal: ({ attempt: current, replyDeliveryState }: {
      attempt: typeof attempt; replyDeliveryState: string;
    }) => ({
      replyDeliveryState, payloadsWithToolMedia: current.assistantTexts.map(text => ({ text })),
    }),
    projectAgentRunAttemptTerminal: () => ({}),
    resolveEmptyResponseRetryInstruction: () => null,
    resolveReasoningOnlyRetryInstruction: () => null,
    shouldRetryMissingAssistantTurn: () => false,
    isCompactionReplayCheckpoint: () => false,
    resolveIncompleteTurnPayloadText: ({ payloadCount }: { payloadCount: number }) =>
      payloadCount === 0 ? 'Missing final reply.' : null,
    completeEmbeddedRun: (result: object) => ({ action: 'complete', ...result }),
    classifyAgentRunTerminalOutcome: () => 'success',
    runPreparedSettledTurnFinalization: summarize,
    mergeUsageIntoAccumulator: vi.fn(),
    mergeAttemptRunStatsIntoAccumulator: vi.fn(),
    resolveEmbeddedRunAttemptTerminalOutcome: () => ({ status: 'ok', stopReason: 'stop' }),
    isReplyPayloadTerminalContent: () => true,
    markReplyPayloadForSourceSuppressionDelivery: vi.fn(),
  });
  const retryState = {
    emptyResponseAttempts: 0, settledToolContinuationStarted: false, settledToolContinuationFromFirstAttempt: false,
  };
  let attemptsDispatched = 0;
  return {
    summarize, installPrompt, retryState,
    prepare: ({
      newTool = true, toolUse = false, compactions = 0, contextCompactions = 0,
      uncertain = false, skippedAttempt = false, structuredCall = false, delivered = false,
    } = {}) => {
      attemptsDispatched += skippedAttempt ? 2 : 1;
      replyDeliveryState = delivered ? 'delivered' : 'missing';
      const assistant = toolUse ? {
        ...terminalAssistant, stopReason: 'toolUse',
        content: structuredCall ? [{ type: 'toolCall', id: 'next-file', name: 'read', arguments: { path: 'other.txt' } }] : [],
      } : terminalAssistant;
      const current = {
        ...attempt, currentAttemptAssistant: assistant, currentAttemptCompletedAssistant: assistant,
        ...(newTool ? {} : {
          toolMetas: [], assistantTexts: [],
          itemLifecycle: { startedCount: 0, activeCount: 0, completedCount: 0 },
          currentAttemptReplayMetadata: { replaySafe: !uncertain, hadPotentialSideEffects: uncertain },
        }),
      };
      return prepare({
        initial: {
          attempt: current, attemptAssistant: assistant, attemptCompactionCount: compactions,
          terminalState: { outcome: { status: 'ok', stopReason: assistant.stopReason } },
        },
        finalization: {
          preparedAttempt: {},
          abortSignal: new AbortController().signal,
          harness: { finalizeSettledTurn: vi.fn() },
          resumedSettledToolTurn: retryState.settledToolContinuationStarted,
          continuationFromFirstAttempt: retryState.settledToolContinuationFromFirstAttempt,
          attemptNumber: attemptsDispatched,
          canContinueSettledTools: options.outerBudgetAvailable !== false,
        },
        terminalBase: { runParams, activeErrorContext: {}, usageAccumulator: {},
          contextRecoveryState: { autoCompactionCount: contextCompactions } },
      });
    },
    terminal: (prepared: { finalizationOutcome: string }) => terminal({
      ...prepared, activeErrorContext: {}, runParams, retryState,
      replayState: replayMetadata,
      settledTurnFinalizationOutcome: prepared.finalizationOutcome,
      readTerminalToolPresentation: () => undefined,
      sessionPromptState: { activateInternalPrompt: installPrompt, clearCompactionContinuation: vi.fn() },
    }),
  };
}

describe.skipIf(!required && !fs.existsSync(runner))('native post-tool empty-stop continuation', () => {
  it('keeps tool format recovery verifiable after all terminal patches compose', () => {
    const native = fs.readFileSync(runner, 'utf8');
    const formatRecovery = transformFormatRecovery(native, runner);
    const exhaustion = transformAdmission(formatRecovery, ['replyResolution'], runner);
    const retry = transformRetry(exhaustion, 'loop');
    const patched = transform(transformCutoff(retry, 'runner'));

    expect(transformFormatRecovery(patched, runner, { verifyOnly: true })).toBe(patched);
    expect(transformAdmission(patched, ['replyResolution'], runner)).toBe(patched);
  });

  it.each(['read', 'write'] as const)('uses normal retry after %s and keeps the original result available', async toolName => {
    const run = fixture(toolName);
    const prepared = await run.prepare();

    expect(await run.terminal(prepared)).toEqual({ action: 'retry' });

    expect(prepared.attempt.messagesSnapshot).toContainEqual(expect.objectContaining({ role: 'toolResult', toolCallId: 'index' }));
    expect(run.installPrompt).toHaveBeenCalledExactlyOnceWith('Continue the task from the current conversation.');
    expect(run.retryState.emptyResponseAttempts).toBe(1);
    expect(run.summarize).not.toHaveBeenCalled();
  });

  it.each([true, false])('hands a second blank stop after a write to normal reply exhaustion with new tool work=%s', async newTool => {
    const run = fixture('write', { progress: true });
    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry' });

    const terminal = await run.terminal(await run.prepare({ newTool }));

    expect(terminal).toMatchObject({
      action: 'complete', replyGenerationExhausted: true, incompleteTurnText: 'Missing final reply.', payloadCount: newTool ? 1 : 0,
    });
    expect(run.installPrompt).toHaveBeenCalledTimes(1);
    expect(run.summarize).not.toHaveBeenCalled();
  });

  it('hands a missing tool call on the directly resumed attempt to the original exhaustion path', async () => {
    const run = fixture('write');
    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry' });

    const terminal = await run.terminal(await run.prepare({ newTool: false, toolUse: true }));
    expect(terminal).toMatchObject({ action: 'complete', replyGenerationExhausted: true });
    expect(run.installPrompt).toHaveBeenCalledOnce();
    expect(run.summarize).not.toHaveBeenCalled();
  });

  it.each([
    [{ compactions: 1 }, {}],
    [{}, { compactions: 1 }],
    [{}, { contextCompactions: 1 }],
    [{}, { uncertain: true }],
    [{}, { skippedAttempt: true }],
  ])('retains a missing-call failure without direct settled evidence (%j, %j)', async (first, second) => {
    const run = fixture('write');
    expect(await run.terminal(await run.prepare(first))).toEqual({ action: 'retry' });

    const terminal = await run.terminal(await run.prepare({ ...second, newTool: false, toolUse: true }));
    expect(terminal).toMatchObject({ action: 'complete', replyGenerationExhausted: false });
    expect(run.installPrompt).toHaveBeenCalledOnce();
  });

  it('does not carry a failed saved tool result as proof of successful work', async () => {
    const run = fixture('write', { failedToolResult: true });
    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry' });

    const terminal = await run.terminal(await run.prepare({ newTool: false, toolUse: true }));
    expect(terminal).toMatchObject({ action: 'complete', replyGenerationExhausted: false });
  });

  it.each([
    { name: 'a structured tool call', structuredCall: true },
    { name: 'an already delivered answer', delivered: true },
  ])('does not count $name as missing reply generation', async ({ structuredCall, delivered }) => {
    const run = fixture('write');
    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry' });

    const terminal = await run.terminal(await run.prepare({
      newTool: false, toolUse: true, structuredCall, delivered,
    }));
    expect(terminal).toMatchObject({ action: 'complete' });
    expect(terminal).not.toMatchObject({ replyGenerationExhausted: true });
    expect(run.installPrompt).toHaveBeenCalledOnce();
    expect(run.summarize).not.toHaveBeenCalled();
  });

  it('preserves finalization when the native run has no slot for a first continuation', async () => {
    const run = fixture('read', { outerBudgetAvailable: false });

    expect(await run.prepare()).toMatchObject({ finalizationOutcome: 'answered' });

    expect(run.summarize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'Tools are unavailable in this step.' }));
    expect(run.installPrompt).not.toHaveBeenCalled();
  });
});
