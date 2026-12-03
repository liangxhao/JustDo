import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

import { buildSync, transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';

import { replyRecoveryRuntime as runtime, replyRecoveryRuntimeRequired as required } from './reply-recovery-runtime';

const { TARGETS, OWNERS, NOTICE, transform, verifyCurrent } = require('../../../../scripts/patches/v2026.10.7/048-settled-finalization-output-cutoff.cjs').__testing;
const { transform: transformProviderRetry } = require('../../../../scripts/patches/v2026.10.7/046-settled-finalization-provider-retry.cjs').__testing;
const { functionRange } = require('../../../../scripts/patches/v2026.10.7/prepared-read-patch-shapes.js');
const textOwner = path.join(runtime, TARGETS.text);
const displayOwner = path.join(runtime, TARGETS.display);
const admissionOwner = path.join(runtime, TARGETS.admission);
const runnerOwner = path.join(runtime, TARGETS.runner);

async function loadToolCallSanitizer() {
  const source = transform(fs.readFileSync(textOwner, 'utf8'), 'text');
  const resolved = source.replace(/((?:from|import) ")(\.[^"]+)"/gu, (_match: string, prefix: string, target: string) =>
    `${prefix}${pathToFileURL(path.resolve(path.dirname(textOwner), target)).href}"`);
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(resolved).toString('base64')}`;
  return (await import(/* @vite-ignore */ moduleUrl)).f as (text: string) => string;
}

function finalizerCase(outcome: 'answered' | 'empty', cancelBeforeDelivery = false) {
  const scoped = transform(transformProviderRetry(fs.readFileSync(runnerOwner, 'utf8'), 'loop'), 'runner');
  const original = { currentAttemptCompletedAssistant: { stopReason: 'length' }, assistantTexts: [] };
  const finalAssistant = { stopReason: 'stop', text: 'Verified the saved receipt only.' };
  // Exercise the native current assistant fallback when an adapted result omits the completed slot.
  const result = outcome === 'answered'
    ? { currentAttemptAssistant: finalAssistant, assistantTexts: [finalAssistant.text] }
    : { currentAttemptCompletedAssistant: { stopReason: 'stop' }, assistantTexts: [] };
  const run = vi.fn(async () => ({ outcome, attempt: result }));
  const signal = new AbortController();
  const observe = vi.fn(async () => 'missing').mockImplementationOnce(async () => 'missing');
  if (cancelBeforeDelivery) observe.mockImplementationOnce(async () => { signal.abort(); return 'missing'; });
  const fallback = vi.fn();
  const retryLimit = functionRange(scoped, 'resolveConfiguredReplyRetryLimit').text;
  const owner = runInNewContext(`${retryLimit}\nasync ${functionRange(scoped, OWNERS.finalizer).text}; ${OWNERS.finalizer}`, {
    MAX_EMPTY_SETTLED_FINALIZATION_ATTEMPTS: 2,
    formatErrorMessage: String,
    log$3: { warn: vi.fn() },
    observeReplyDelivery: observe,
    prepareEmbeddedRunTerminal: ({ attempt }: { attempt: { assistantTexts: string[] } }) => ({
      replyDeliveryState: 'missing', payloadsWithToolMedia: attempt.assistantTexts.map(text => ({ text })),
    }),
    resolveSettledTurnFinalizationRequest: () => 'Native tool-free instruction.',
    resolveAdmittedRunActiveAssertion: () => vi.fn(),
    resolveSessionWriterDeliveryAuthority: () => undefined,
    isEmbeddedRunTerminalTimeout: () => false,
    isBuiltInOpenClawAgentHarness: () => true,
    classifyAgentRunTerminalOutcome: () => 'success',
    runPreparedSettledTurnFinalization: run,
    emitAgentEvent: vi.fn(),
    sleepWithAbort: async () => undefined,
    resolveSourceReplyDelivery: (_attempt: unknown, delivery: string) => delivery,
    mergeUsageIntoAccumulator: vi.fn(),
    mergeAttemptRunStatsIntoAccumulator: vi.fn(),
    buildSettledToolFallbackAttemptResult: fallback,
    buildAgentRunTerminalOutcome: (input: object) => ({ ...input, reason: 'failed' }),
    resolveFinalAssistantVisibleText: (assistant: { text?: string } | undefined) => assistant?.text,
    isSilentReplyText: (text: string) => text === 'NO_REPLY',
    setReplyPayloadMetadata: (payload: object, metadata: object) => ({ ...payload, metadata }),
    markReplyPayloadForSourceSuppressionDelivery: vi.fn(),
  });
  const completion = owner({
    initial: { attempt: original, terminalState: { outcome: { status: 'ok', stopReason: 'length' } } },
    finalization: {
      preparedAttempt: { config: { plugins: { entries: {
        'runtime-services': { config: { settledFinalizationMaxRetries: 1 } },
      } } } },
      abortSignal: signal.signal,
      harness: { finalizeSettledTurn: vi.fn() },
    },
    terminalBase: { runParams: {}, activeErrorContext: {}, usageAccumulator: {} },
  });
  return { completion, run, fallback, finalAssistant };
}

describe.skipIf(!required && ![textOwner, displayOwner, admissionOwner, runnerOwner].every(fs.existsSync))('native settled output cutoff', () => {
  it('removes a standalone transport opener while retaining Markdown code and explanatory text', async () => {
    const sanitize = await loadToolCallSanitizer();
    expect(sanitize(' <tool_call>\n')).toBe('');
    for (const literal of ['`<tool_call>`', '```xml\n<tool_call>\n```', '    <tool_call>', '\t<tool_call>',
      'Use this tag: <tool_call>', '"<tool_call>"']) expect(sanitize(literal)).toBe(literal);
  });

  it('does not certify the unadorned cutoff marker as visible delivery', async () => {
    const sanitize = await loadToolCallSanitizer();
    const source = transform(fs.readFileSync(displayOwner, 'utf8'), 'display');
    const shouldDrop = runInNewContext(`${functionRange(source, OWNERS.display).text}; ${OWNERS.display}`, {
      asOptionalObjectRecord: (value: unknown) => value,
      isProjectedForwardedMessage: () => false,
      resolveAssistantMessagePhase: () => 'final_answer',
      extractAssistantTextForSilentCheck: (message: { content: string }) => message.content,
      isSuppressedControlReplyText: () => false,
      stripToolCallXmlTags: sanitize,
      hasAssistantDisplayableNonTextContent: (message: { image?: boolean }) => message.image === true,
      hasTranscriptMediaFacts: (message: { media?: boolean }) => message.media === true,
    });
    const marker = { role: 'assistant', stopReason: 'length', content: '<tool_call>' };
    expect(shouldDrop(marker)).toBe(true);
    for (const control of [{ stopReason: 'stop' }, { content: '    <tool_call>' },
      { content: 'Already finished: <tool_call>' }, { image: true }, { media: true }]) {
      expect(shouldDrop({ ...marker, ...control })).toBe(false);
    }
    expect(marker.content).toBe('<tool_call>');
  });

  it.each(['stop', 'length'])('admits a tool-free summary when the completed assistant has only reasoning (%s)', stopReason => {
    const original = fs.readFileSync(admissionOwner, 'utf8');
    const readText = ({ content }: { content: { type: string; text?: string }[] }) =>
      content.filter(block => block.type === 'text').map(block => block.text).join('\n');
    const payloadMetadata = new WeakMap<object, object>();
    const read = (source: string) => {
      const functions = [
        'resolveCurrentAttemptAssistant', 'hasAsyncActivity', 'readSettledToolCalls', 'resolveSettledToolBatchEvidence',
        'readAssistantSnapshotText', 'hasComposedVisibleAnswerAfterSettledTools', OWNERS.deliveryCount,
        'joinAssistantTexts', 'isIncompleteTerminalAssistantTurn', 'classifyAssistantTurn',
        'resolveIncompleteTurnPayloadText', OWNERS.admission,
      ];
      return runInNewContext([
        ...functions.map(name => functionRange(source, name).text),
        `({ admit: ${OWNERS.admission}, countDelivery: ${OWNERS.deliveryCount}, warning: resolveIncompleteTurnPayloadText })`,
      ].join('\n'), {
        SETTLED_TOOL_TERMINAL_CONTINUATION_INSTRUCTION: 'Use the saved results. Tools are unavailable in this step.',
        resolveRawAssistantAnswerText: readText,
        extractEmbeddedAssistantText: readText,
        getReplyPayloadMetadata: (payload: object) => payloadMetadata.get(payload),
        parseReplyDirectives: (text: string) => ({ text }),
        assessLastAssistantMessage: () => 'incomplete-text',
        hasAttemptTerminalState: () => false,
        hasAcceptedSessionSpawn: () => false,
        hasCompletionMessageSessionSpawn: () => false,
        resolveSourceReplyDelivery: () => 'missing',
        shouldApplyNonVisibleTurnRetryGuard: () => true,
        projectAgentRunAttemptTerminal: () => ({}),
        renderAgentHarnessPreflightUserMessage: () => undefined,
      });
    };
    const assistant = { role: 'assistant', stopReason, content: [
      { type: 'thinking', thinking: 'Check what the write accomplished.', thinkingSignature: 'fixture-signature' },
    ] as { type: string; thinking?: string; thinkingSignature?: string; text?: string }[] };
    const input = {
      allowEmptyStopContinuation: true, payloadCount: 0, aborted: false, timedOut: false,
      attempt: {
        currentAttemptCompletedAssistant: assistant, assistantTexts: [],
        messagesSnapshot: [
          { role: 'user', content: 'Save the note.' },
          { role: 'toolResult', toolCallId: 'write-note', toolName: 'write', content: 'Note saved.' },
        ],
        terminal: { kind: 'ok' },
        toolMetas: [{ toolCallId: 'write-note', toolName: 'write', replaySafe: false }],
        itemLifecycle: { startedCount: 1, completedCount: 1, activeCount: 0 },
        replayMetadata: { hadPotentialSideEffects: true },
      },
    };
    const reasoning = { text: 'Check what the write accomplished.', isReasoning: true };
    const payloads = { attempt: input.attempt, payloads: [reasoning] };
    const patched = transform(original, 'admission');
    if (patched !== original) {
      const before = read(original);
      expect(before.admit(input)).toBeNull();
      expect(before.countDelivery(payloads)).toBe(1);
      expect(before.warning(input)).toBe(
        "⚠️ Agent couldn't generate a response. Note: some tool actions may have already been executed — please verify before retrying.",
      );
    }
    const after = read(patched);
    const payloadCount = after.countDelivery(payloads);
    expect(payloadCount).toBe(0);
    expect(after.admit({ ...input, payloadCount })).toContain('Tools are unavailable');
    const media = { ...reasoning, mediaUrls: ['/fixture/saved-result.png'] };
    const reply = { text: 'The note was saved.' };
    const delivered = { ...reasoning };
    payloadMetadata.set(delivered, { hostNotice: true });
    for (const payload of [reply, media, delivered]) {
      const payloadCount = after.countDelivery({ ...payloads, payloads: [payload] });
      expect(payloadCount).toBe(1);
      expect(after.admit({ ...input, payloadCount })).toBeNull();
    }
    expect(after.admit({ ...input, attempt: { ...input.attempt, itemLifecycle: {
      startedCount: 1, completedCount: 0, activeCount: 1,
    } } })).toBeNull();
    expect(after.admit({ ...input, attempt: { ...input.attempt, currentAttemptCompletedAssistant: {
      ...assistant, content: [{ type: 'text', text: 'The note was saved.' }],
    } } })).toBeNull();
  });

  it('uses the settled evidence for one summary without changing the incomplete result to success', async () => {
    const { completion, run, fallback, finalAssistant } = finalizerCase('answered');
    const result = await completion;
    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.stringContaining('what remains unfinished') }));
    expect(fallback).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      finalizationOutcome: 'answered',
      terminalState: { outcome: { status: 'error', stopReason: 'length' } },
      prepared: { payloadsWithToolMedia: [
        { text: finalAssistant.text }, { text: NOTICE, isError: true, isStatusNotice: true, metadata: { hostNotice: true } },
      ] },
    });
  });

  it('keeps the cutoff after two empty summaries and does not publish a success fallback', async () => {
    const { completion, run, fallback } = finalizerCase('empty');
    expect(await completion).toMatchObject({
      finalizationOutcome: 'failed', terminalState: { outcome: { status: 'error', stopReason: 'length' } },
      prepared: { payloadsWithToolMedia: [{ text: NOTICE, isError: true, isStatusNotice: true }] },
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('leaves native cancellation ownership in place if Stop arrives during summary delivery checks', async () => {
    const { completion, fallback } = finalizerCase('answered', true);
    expect(await completion).toMatchObject({ finalizationOutcome: 'failed', prepared: { payloadsWithToolMedia: [] } });
    expect(fallback).not.toHaveBeenCalled();
  });

  it('verifies compiled source and rejects a partial cutoff projection', () => {
    for (const [kind, owner] of [['text', textOwner], ['display', displayOwner], ['admission', admissionOwner], ['runner', runnerOwner]]) {
      const patched = transform(fs.readFileSync(owner, 'utf8'), kind);
      expect(transform(patched, kind)).toBe(patched);
      expect(() => verifyCurrent(transformSync(patched, { format: 'esm', target: 'node24' }).code, kind, false)).not.toThrow();
    }
    const patched = transform(fs.readFileSync(runnerOwner, 'utf8'), 'runner');
    const partial = patched.replace('terminalState: outputLimitTerminal ?? (', 'terminalState: undefined ?? (');
    expect(partial).not.toBe(patched);
    expect(() => transform(partial, 'runner')).toThrow('does not preserve its failed outcome');
    const noAuthoredSummaryGuard = patched.replace('(!cutoffSummary || isSilentReplyText(cutoffSummary))', '!cutoffSummary');
    expect(noAuthoredSummaryGuard).not.toBe(patched);
    expect(() => transform(noAuthoredSummaryGuard, 'runner')).toThrow('does not preserve its failed outcome');
  });

  it('verifies bundled finalization admission when esbuild renames colliding local bindings', () => {
    const patched = transform(fs.readFileSync(admissionOwner, 'utf8'), 'admission');
    const owners = [OWNERS.admission, OWNERS.deliveryCount];
    const bundled = buildSync({
      stdin: { contents: [
        'export const attempt = null, payload = null, text = null;',
        ...owners.map(name => functionRange(patched, name).text),
        `export { ${owners.join(', ')} };`,
      ].join('\n') },
      bundle: true,
      format: 'esm',
      platform: 'node',
      write: false,
    }).outputFiles[0].text;

    expect(bundled).toMatch(/\{ attempt: attempt\d+ \}/u);
    expect(bundled).toMatch(/const text\d+ = typeof payload\d+\.text/u);
    expect(() => verifyCurrent(bundled, 'admission', false)).not.toThrow();

    const activeToolPasses = bundled.replace('activeCount === 0', 'activeCount >= 0');
    expect(() => verifyCurrent(activeToolPasses, 'admission', false)).toThrow('must preserve native tool settlement');
    const reasoningCountsAsReply = bundled.replace(/\bkey\d* !== "isReasoning" && /u, '');
    expect(() => verifyCurrent(reasoningCountsAsReply, 'admission', false)).toThrow('standalone reasoning must not count');
  });
});
