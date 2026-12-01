import fs from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

import { replyRecoveryRuntime as runtime, replyRecoveryRuntimeRequired as required } from './reply-recovery-runtime';

const { TARGET, PREPARE, TERMINAL, transform } = require('../../../../scripts/patches/v2026.10.7/051-settled-tool-continuation.cjs').__testing;
const { transformKind: transformReplyResolution } = require('../../../../scripts/patches/v2026.10.7/031-goal-continuation-admission.cjs').__testing;
const { transform: transformRetry } = require('../../../../scripts/patches/v2026.10.7/046-settled-finalization-provider-retry.cjs').__testing;
const { functionRange } = require('../../../../scripts/patches/v2026.10.7/prepared-read-patch-shapes.js');
const runner = path.join(runtime, TARGET);
const harness = path.join(runtime, 'dist/builtin-openclaw-Ci5YBsOb.mjs');

function fixture(toolName: 'read' | 'write', options: { outerBudgetAvailable?: boolean; progress?: boolean } = {}) {
  const sourceWithExhaustion = transformReplyResolution(fs.readFileSync(runner, 'utf8'), 'replyResolution', runner);
  const runnerSource = transform(transformRetry(sourceWithExhaustion, 'loop'));
  const harnessSource = fs.readFileSync(harness, 'utf8');
  const terminalAssistant = { role: 'assistant', stopReason: 'stop', content: [] };
  const answeredAssistant = { ...terminalAssistant, content: [{ type: 'text', text: 'Summary.' }] };
  const progress = options.progress ? [{ type: 'text', text: 'I will check the next file.' }] : [];
  const messagesSnapshot = [
    { role: 'user', content: 'Read the index and then the files it lists.' },
    { role: 'assistant', stopReason: 'toolUse', content: [...progress, { type: 'toolCall', id: 'index', name: toolName }] },
    { role: 'toolResult', toolCallId: 'index', toolName, content: [{ type: 'text', text: 'other.txt' }] },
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
  const assistantText = (message: { content: { type: string; text?: string }[] }) =>
    message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
  const source = [
    ...[
      'readSettledToolCalls', 'resolveSettledToolBatchEvidence', 'readAssistantSnapshotText',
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
    observeReplyDelivery: async () => 'missing',
    prepareEmbeddedRunTerminal: ({ attempt: current }: { attempt: typeof attempt }) => ({
      replyDeliveryState: 'missing', payloadsWithToolMedia: current.assistantTexts.map(text => ({ text })),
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
  const retryState = { emptyResponseAttempts: 0, settledToolContinuationStarted: false };
  return {
    summarize, installPrompt, retryState,
    prepare: ({ newTool = true } = {}) => {
      const current = newTool ? attempt : {
        ...attempt, toolMetas: [], assistantTexts: [], itemLifecycle: { startedCount: 0, activeCount: 0, completedCount: 0 },
      };
      return prepare({
        initial: { attempt: current, attemptAssistant: terminalAssistant, terminalState: { outcome: { status: 'ok', stopReason: 'stop' } } },
        finalization: {
          preparedAttempt: {},
          abortSignal: new AbortController().signal,
          harness: { finalizeSettledTurn: vi.fn() },
          resumedSettledToolTurn: retryState.settledToolContinuationStarted,
          canContinueSettledTools: options.outerBudgetAvailable !== false,
        },
        terminalBase: { runParams, activeErrorContext: {}, usageAccumulator: {} },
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

  it('preserves finalization when the native run has no slot for a first continuation', async () => {
    const run = fixture('read', { outerBudgetAvailable: false });

    expect(await run.prepare()).toMatchObject({ finalizationOutcome: 'answered' });

    expect(run.summarize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'Tools are unavailable in this step.' }));
    expect(run.installPrompt).not.toHaveBeenCalled();
  });
});
