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
const continuationPrompt = 'Continue the current task from the existing transcript, preserving completed work. If an action was interrupted, inspect its state before deciding whether to retry it. Do not restart the task or repeat completed actions.';

type PriorTool = {
  toolCallId: string;
  toolName: 'read' | 'write';
  isError: boolean;
  replaySafe: boolean;
  resultMissing?: boolean;
};

function fixture(toolName: 'read' | 'write', options: {
  outerBudgetAvailable?: boolean; progress?: boolean; failedToolResult?: boolean;
  delegatedRetries?: number; stopDuringRetry?: boolean; stopDuringDeliveryCheck?: boolean;
  unavailableReplyInput?: boolean; disableTools?: boolean; priorTools?: PriorTool[];
} = {}) {
  const sourceWithExhaustion = transformReplyResolution(fs.readFileSync(runner, 'utf8'), 'replyResolution', runner);
  const runnerSource = transform(transformCutoff(transformRetry(sourceWithExhaustion, 'loop'), 'runner'));
  const harnessSource = transformRetry(fs.readFileSync(harness, 'utf8'), 'harness');
  const terminalAssistant = { role: 'assistant', stopReason: 'stop', content: [] };
  const answeredAssistant = { ...terminalAssistant, content: [{ type: 'text', text: 'Summary.' }] };
  const progress = options.progress ? [{ type: 'text', text: 'I will check the next file.' }] : [];
  const priorTools = options.priorTools ?? [];
  const messagesSnapshot = [
    { role: 'user', content: 'Read the index and then the files it lists.', idempotencyKey: 'delegated-input' },
    ...priorTools.flatMap(({ toolCallId, toolName, isError, resultMissing }) => [
      { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: toolCallId, name: toolName }] },
      ...(resultMissing ? [] : [{ role: 'toolResult', toolCallId, toolName, isError, content: [] }]),
    ]),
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
    itemLifecycle: { startedCount: 1 + priorTools.length, activeCount: 0, completedCount: 1 + priorTools.length },
    toolMetas: [...priorTools, { toolCallId: 'index', toolName, replaySafe: replayMetadata.replaySafe }],
    replayMetadata,
    messagesSnapshot,
  };
  const summarize = vi.fn(async (_request: { settledAttempt: typeof attempt }) => ({
    outcome: 'answered',
    attempt: { ...attempt, assistantTexts: ['Summary.'], currentAttemptCompletedAssistant: answeredAssistant },
  }));
  const installPrompt = vi.fn();
  const markOwnedTranscriptRetry = vi.fn();
  const controller = new AbortController();
  const abortReason = Object.assign(new Error('Stopped by caller'), { code: 'fixture_stop' });
  const emit = vi.fn();
  const wait = vi.fn(async (_delayMs: number, signal: AbortSignal) => {
    if (options.stopDuringRetry && wait.mock.calls.length === 2) {
      controller.abort(abortReason);
      throw new Error('aborted', { cause: signal.reason });
    }
  });
  const delegated = options.delegatedRetries !== undefined;
  const runParams = {
    runId: 'run', sessionId: 'session', sessionKey: 'agent:main:subagent:child',
    lane: delegated ? 'subagent' : 'main', spawnedBy: delegated ? 'agent:main:parent' : undefined,
    abortSignal: controller.signal,
    config: { plugins: { entries: { 'runtime-services': { config: { settledFinalizationMaxRetries: options.delegatedRetries } } } } },
  };
  let replyDeliveryState: 'missing' | 'delivered' = 'missing';
  const assistantText = (message: { content: { type: string; text?: string }[] }) =>
    message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
  const source = [
    ...[
      'isCurrentAttemptReplaySafe', 'readSettledToolCalls', 'resolveSettledToolBatchEvidence', 'readAssistantSnapshotText',
      'hasComposedVisibleAnswerAfterSettledTools', 'countSettledTurnDeliveryPayloads',
      'readDelegatedReplyUserEntryId',
    ].map(name => functionRange(harnessSource, name).text),
    ...['resolveConfiguredReplyRetryLimit', 'isDelegatedReplyRetryRun', 'earlierToolFailuresAreSettled']
      .map(name => functionRange(runnerSource, name).text),
    functionRange(runnerSource, 'resolveSettledTurnFinalizationRequest').text,
    ...[PREPARE, TERMINAL].map(name => `async ${functionRange(runnerSource, name).text}`),
    `({ prepare: ${PREPARE}, terminal: ${TERMINAL}, readEntry: readDelegatedReplyUserEntryId })`,
  ].join('\n');
  const { prepare, terminal, readEntry } = runInNewContext(source, {
    AbortController, Error,
    CONTINUATION_PROMPT: continuationPrompt,
    AGENT_LANE_SUBAGENT: 'subagent',
    isSubagentSessionKey: (key: string) => key.startsWith('agent:main:subagent:'),
    emitAgentEvent: emit,
    sleepWithAbort: wait,
    MAX_MISSING_ASSISTANT_RETRIES: 1,
    log$3: { warn: vi.fn() },
    traceAttempts: false,
    resolveCurrentAttemptAssistant: (current: typeof attempt) => current.currentAttemptAssistant ?? current.currentAttemptCompletedAssistant,
    hasAsyncActivity: () => false,
    hasAttemptTerminalState: () => false,
    isTerminalAssistantError: (message?: { errorCode?: string }) => message?.errorCode === 'fixture_permanent_failure',
    isEmbeddedRunTerminalAbort: () => false,
    isEmbeddedRunTerminalTimeout: () => false,
    isEmbeddedRunTerminalInterrupted: () => false,
    parseReplyDirectives: (text: string) => ({ text }),
    extractEmbeddedAssistantText: assistantText,
    resolveRawAssistantAnswerText: assistantText,
    resolveFinalAssistantVisibleText: (message: Parameters<typeof assistantText>[0]) => {
      const text = assistantText(message).trim();
      return text && text !== '<tool_call>' ? text : undefined;
    },
    getReplyPayloadMetadata: () => undefined,
    resolveReplyExpectation: () => 'required',
    resolveSilentToolResultReplyPayload: () => undefined,
    shouldTreatEmptyAssistantReplyAsSilent: () => false,
    resolveSettledToolTerminalContinuationInstruction: ({ payloadCount, attempt: current }: {
      payloadCount: number; attempt: typeof attempt;
    }) => payloadCount === 0 && current.toolMetas.length ? 'Tools are unavailable in this step.' : null,
    resolveSourceReplyDelivery: (_: unknown, state: string) => state,
    resolveAdmittedRunActiveAssertion: () => () => {
      if (controller.signal.aborted) throw new Error('admitted run authority is no longer active');
    },
    resolveSessionWriterDeliveryAuthority: () => undefined,
    isBuiltInOpenClawAgentHarness: () => true,
    observeReplyDelivery: async () => {
      if (options.stopDuringDeliveryCheck) controller.abort(abortReason);
      return replyDeliveryState;
    },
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
    buildAgentRunTerminalOutcome: (outcome: object) => outcome,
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
    delegatedSettledToolReply: undefined,
  };
  let attemptsDispatched = 0;
  return {
    summarize, installPrompt, markOwnedTranscriptRetry, retryState, emit, wait, abortReason,
    prepare: ({
      newTool = true, toolUse = false, compactions = 0, contextCompactions = 0,
      uncertain = false, skippedAttempt = false, structuredCall = false, delivered = false,
      answered = false, newUser, terminalFailure, partialReply, permanentFailure,
    }: {
      newTool?: boolean; toolUse?: boolean; compactions?: number; contextCompactions?: number;
      uncertain?: boolean; skippedAttempt?: boolean; structuredCall?: boolean; delivered?: boolean;
      answered?: boolean; newUser?: 'keyed' | 'unkeyed'; terminalFailure?: 'length' | 'transport';
      partialReply?: boolean; permanentFailure?: boolean;
    } = {}) => {
      attemptsDispatched += skippedAttempt ? 2 : 1;
      replyDeliveryState = delivered ? 'delivered' : 'missing';
      const transportAssistant = structuredCall || partialReply || permanentFailure ? {
        ...terminalAssistant, stopReason: 'error', errorCode: permanentFailure ? 'fixture_permanent_failure' : undefined,
        content: structuredCall ? [{ type: 'toolCall' }] : partialReply ? [{ type: 'text', text: 'Partial text.' }] : [],
      } : undefined;
      const assistant = answered ? answeredAssistant : terminalFailure === 'transport' ? transportAssistant : terminalFailure === 'length' ? {
        ...terminalAssistant, stopReason: 'length', content: [{ type: 'text', text: partialReply ? 'Partial text.' : '<tool_call>' }],
      } : toolUse ? {
        ...terminalAssistant, stopReason: 'toolUse',
        content: structuredCall ? [{ type: 'toolCall', id: 'next-file', name: 'read', arguments: { path: 'other.txt' } }] : [],
      } : terminalAssistant;
      const settledTurnFinalizationContext = terminalFailure === 'transport' ? { source: 'openclaw-transcript' } : undefined;
      const current = {
        ...attempt, currentAttemptAssistant: terminalFailure === 'transport' ? undefined : assistant, currentAttemptCompletedAssistant: assistant,
        settledTurnFinalizationContext,
        messagesSnapshot: [
          ...messagesSnapshot,
          ...(newUser ? [{ role: 'user', idempotencyKey: newUser === 'keyed' ? 'new-user' : undefined, content: 'Extra work.' }] : []),
          ...(attemptsDispatched > 1 && !newTool ? [{ role: 'user', provenance: { kind: 'internal_system' }, display: false }] : []),
        ],
        ...(newTool ? {} : {
          toolMetas: [], assistantTexts: [],
          itemLifecycle: { startedCount: 0, activeCount: 0, completedCount: 0 },
          currentAttemptReplayMetadata: { replaySafe: !uncertain, hadPotentialSideEffects: uncertain },
        }),
        ...(answered ? { assistantTexts: ['Summary.'] } : {}),
      };
      const entries = current.messagesSnapshot.flatMap(message => message.role === 'user' ? [{
        type: 'message', id: message.content === 'Extra work.' ? 'new-native-entry' : 'first-native-entry', message,
      }] : []);
      const delegatedReplyUserEntryId = readEntry(runParams, {
        getBranch: () => {
          if (options.unavailableReplyInput) throw new Error('Native transcript view expired');
          return entries;
        },
      }, assistant, settledTurnFinalizationContext);
      return prepare({
        initial: {
          attempt: { ...current, delegatedReplyUserEntryId }, attemptAssistant: current.currentAttemptAssistant, attemptCompactionCount: compactions,
          sessionIdUsed: 'session', sessionFileUsed: 'session-file',
          terminalState: { outcome: terminalFailure === 'transport'
            ? { status: 'error', error: 'Fixture provider disconnected' }
            : { status: 'ok', stopReason: assistant?.stopReason } },
        },
        finalization: {
          preparedAttempt: { ...runParams, lifecycleGeneration: 'generation', disableTools: options.disableTools },
          abortSignal: controller.signal,
          delegatedSettledToolReply: retryState.delegatedSettledToolReply,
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
      subagentEmptyResponseRetryAuthority: delegated
        ? { lifecycleGeneration: 'generation', assertActive: () => controller.signal.throwIfAborted() } : undefined,
      readTerminalToolPresentation: () => undefined,
      sessionPromptState: { activateInternalPrompt: installPrompt, markOwnedTranscriptRetry, clearCompactionContinuation: vi.fn() },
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
    expect(run.installPrompt).toHaveBeenCalledExactlyOnceWith(continuationPrompt);
    expect(run.markOwnedTranscriptRetry).toHaveBeenCalledOnce();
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

  it('keeps the delegated retries on the normal transcript and accepts a newly settled tool batch', async () => {
    const run = fixture('write', { delegatedRetries: 4 });
    for (const input of [{}, { newTool: false }, { newTool: false, toolUse: true }, { newTool: true }]) {
      expect(await run.terminal(await run.prepare(input))).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
    }
    const answer = await run.prepare({ newTool: false, answered: true });
    expect(answer).toMatchObject({
      finalizationOutcome: 'not-attempted', prepared: { payloadsWithToolMedia: [{ text: 'Summary.' }] },
    });
    expect(await run.terminal(answer)).toMatchObject({ action: 'complete', payloadCount: 1 });
    expect(run.installPrompt.mock.calls).toEqual(Array.from({ length: 4 }, () => [continuationPrompt]));
    expect(run.markOwnedTranscriptRetry).toHaveBeenCalledTimes(4);
    expect(run.summarize).not.toHaveBeenCalled();
    expect(run.wait.mock.calls.map(([ms]) => ms)).toEqual([5_000, 10_000, 15_000, 15_000]);
    const notices = run.emit.mock.calls.filter(([event]) => event.data.phase === 'retrying');
    expect(notices.map(([event]) => [event.data.retryAttempt, event.data.maxRetries])).toEqual([[1, 4], [2, 4], [3, 4], [4, 4]]);
  });

  it.each([0, 1, 50])('uses at most %i delegated retries and preserves the original blank terminal when exhausted', async delegatedRetries => {
    const run = fixture('write', { delegatedRetries });
    let prepared = await run.prepare();
    for (let retry = 0; retry < delegatedRetries; retry++) {
      expect(await run.terminal(prepared)).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
      prepared = await run.prepare({ newTool: false });
    }
    const resolution = await run.terminal(prepared);
    expect(resolution).toMatchObject({ action: 'complete', incompleteTurnText: 'Missing final reply.' });
    expect(run.wait).toHaveBeenCalledTimes(delegatedRetries);
    expect(run.installPrompt).toHaveBeenCalledTimes(delegatedRetries);
    expect(run.summarize).not.toHaveBeenCalled();
  });

  it.each(['keyed', 'unkeyed'] as const)('preserves native handling when a new %s input follows the settled write', async newUser => {
    const run = fixture('write', { delegatedRetries: 3 });
    await run.terminal(await run.prepare());
    const result = await run.terminal(await run.prepare({ newTool: false, newUser }));
    expect(result).toMatchObject({ action: 'complete' });
    expect(run.summarize).not.toHaveBeenCalled();
    expect(run.wait).toHaveBeenCalledOnce();
  });

  it('retains the native Stop reason during delegated backoff', async () => {
    const run = fixture('write', { delegatedRetries: 3, stopDuringRetry: true });
    await run.terminal(await run.prepare());
    await expect(run.terminal(await run.prepare({ newTool: false }))).rejects.toBe(run.abortReason);
    expect(run.installPrompt).toHaveBeenCalledOnce();
    expect(run.summarize).not.toHaveBeenCalled();
  });

  it('retains the native Stop reason when the initial delivery observation overlaps cancellation', async () => {
    const run = fixture('write', { delegatedRetries: 3, stopDuringDeliveryCheck: true });
    await expect(run.prepare()).rejects.toBe(run.abortReason);
    expect(run.installPrompt).not.toHaveBeenCalled();
    expect(run.summarize).not.toHaveBeenCalled();
  });

  it('retains native exhaustion if the current branch evidence is unavailable', async () => {
    const run = fixture('write', { delegatedRetries: 3, unavailableReplyInput: true });
    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry' });
    const result = await run.terminal(await run.prepare({ newTool: false }));
    expect(result).toMatchObject({ action: 'complete', replyGenerationExhausted: true });
    expect(run.summarize).not.toHaveBeenCalled();
    expect(run.wait).not.toHaveBeenCalled();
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

  const failedRead: PriorTool = { toolCallId: 'failed', toolName: 'read', isError: true, replaySafe: true };
  const laterRead: PriorTool = { toolCallId: 'later', toolName: 'read', isError: false, replaySafe: true };

  it('continues a blank reply after a proven earlier read failure and later successful work', async () => {
    const run = fixture('write', { priorTools: [failedRead, laterRead] });

    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry' });
    expect(run.installPrompt.mock.calls[0]).toContain(continuationPrompt);
    expect(run.summarize).not.toHaveBeenCalled();
    expect(await run.terminal(await run.prepare({ newTool: false })))
      .toMatchObject({ action: 'complete', replyGenerationExhausted: true });
  });

  it('uses the delegated budget after a proven earlier read failure and later successful work', async () => {
    const run = fixture('write', { priorTools: [failedRead, laterRead], delegatedRetries: 2 });

    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
    expect(await run.terminal(await run.prepare({ newTool: false }))).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
    expect(await run.terminal(await run.prepare({ newTool: false, answered: true })))
      .toMatchObject({ action: 'complete', payloadCount: 1 });
    expect(run.installPrompt.mock.calls).toEqual([[continuationPrompt], [continuationPrompt]]);
    expect(run.wait.mock.calls.map(([ms]) => ms)).toEqual([5_000, 10_000]);
    expect(run.summarize).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'a missing saved result', priorTools: [{ ...failedRead, resultMissing: true }, laterRead] },
    { name: 'an earlier success', priorTools: [laterRead, failedRead] },
    { name: 'a reused call identity', priorTools: [failedRead, { ...laterRead, toolCallId: failedRead.toolCallId }] },
    { name: 'possible side effects', priorTools: [{ ...failedRead, replaySafe: false }, laterRead] },
  ])('keeps native handling for an earlier tool failure with $name', async ({ priorTools }) => {
    const run = fixture('write', { priorTools });

    expect(await run.terminal(await run.prepare())).toMatchObject({ action: 'complete', replyGenerationExhausted: false });
    expect(run.installPrompt).not.toHaveBeenCalled();
  });

  it('does not carry a failed saved tool result as proof of successful work', async () => {
    const run = fixture('write', { failedToolResult: true });
    const terminal = await run.terminal(await run.prepare());
    expect(terminal).toMatchObject({ action: 'complete', replyGenerationExhausted: false });
    expect(run.installPrompt).not.toHaveBeenCalled();
    expect(run.summarize).not.toHaveBeenCalled();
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

  it('preserves native isolated finalization for an already tool-disabled run', async () => {
    const run = fixture('read', { outerBudgetAvailable: false, disableTools: true });

    expect(await run.prepare()).toMatchObject({ finalizationOutcome: 'answered' });

    expect(run.summarize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'Tools are unavailable in this step.' }));
    expect(run.installPrompt).not.toHaveBeenCalled();
  });

  it('keeps the original terminal result when a tool-enabled run has no native slot to continue', async () => {
    const run = fixture('write', { outerBudgetAvailable: false });
    expect(await run.terminal(await run.prepare())).toMatchObject({ action: 'complete' });
    expect(run.summarize).not.toHaveBeenCalled();
  });

  it.each(['length', 'transport'] as const)('resumes after %s both immediately after a settled batch and on its continuation', async terminalFailure => {
    const run = fixture('write', { delegatedRetries: 3 });
    expect(await run.terminal(await run.prepare({ terminalFailure }))).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
    expect(await run.terminal(await run.prepare({ newTool: false, terminalFailure }))).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
    expect(await run.terminal(await run.prepare({ newTool: false }))).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
    expect(run.summarize).not.toHaveBeenCalled();
    expect(run.markOwnedTranscriptRetry).toHaveBeenCalledTimes(3);
  });

  it('preserves the typed output-limit failure after the last continuation when no new tools ran', async () => {
    const run = fixture('write', { delegatedRetries: 1 });
    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
    const terminal = await run.terminal(await run.prepare({ terminalFailure: 'length', newTool: false }));
    expect(terminal).toMatchObject({ action: 'complete', terminalState: { outcome: { status: 'error', stopReason: 'length' } } });
    expect(run.summarize).not.toHaveBeenCalled();
    expect(run.wait).toHaveBeenCalledOnce();
  });

  it('does not treat a visible cutoff as a blank delegated reply', async () => {
    const run = fixture('write', { delegatedRetries: 3 });
    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
    expect(await run.terminal(await run.prepare({ terminalFailure: 'length', newTool: false, partialReply: true })))
      .toMatchObject({ action: 'complete', terminalState: { outcome: { status: 'ok', stopReason: 'length' } } });
    expect(run.summarize).not.toHaveBeenCalled();
    expect(run.wait).toHaveBeenCalledOnce();
  });

  it.each([
    { structuredCall: true }, { partialReply: true }, { permanentFailure: true },
  ])('retains a transport failure with assistant output or a permanent error (%j)', async evidence => {
    const run = fixture('write', { delegatedRetries: 3 });
    expect(await run.terminal(await run.prepare())).toEqual({ action: 'retry', subagentEmptyResponseRetry: true });
    const terminal = await run.terminal(await run.prepare({ ...evidence, terminalFailure: 'transport', newTool: false }));
    expect(terminal).toMatchObject({ action: 'complete', terminalState: { outcome: { status: 'error' } } });
    expect(run.summarize).not.toHaveBeenCalled();
    expect(run.wait).toHaveBeenCalledOnce();
  });

  it('preserves the typed output-limit failure when delegated continuations are disabled', async () => {
    const run = fixture('write', { delegatedRetries: 0 });
    const terminal = await run.terminal(await run.prepare({ terminalFailure: 'length' }));
    expect(terminal).toMatchObject({ action: 'complete', terminalState: { outcome: { status: 'error', stopReason: 'length' } } });
    expect(run.summarize).not.toHaveBeenCalled();
    expect(run.wait).not.toHaveBeenCalled();
  });
});
