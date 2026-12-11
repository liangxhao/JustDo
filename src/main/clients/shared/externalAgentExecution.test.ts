import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CoworkStore } from '../../data/coworkStore';
import type { CoworkEngineRouter } from '../../engine/cowork/coworkEngineRouter';
import type { GatewayClientLike } from '../../engine/gateway/types';
import { AUTOMATIC_ERROR_RETRY_FAILURE_METHOD } from '../../engine/openclaw/automaticErrorRetry/failureCode';
import { CONTEXT_OVERFLOW_ERROR_CODE } from '../../engine/openclaw/automaticErrorRetry/rules';
import type { OpenClawRuntimeAdapter } from '../../engine/openclaw/openclawRuntimeAdapter';
import { holdPublishedRetryBudget } from '../../openclaw/config/retryBudgetPublication';
import { AcpProgress } from '../cli/acpProgress';
import { createExternalAgentExecution } from './externalAgentExecution';
import {
  ExternalAgentCancelledError,
  ExternalAgentOutcomeUnknownError,
  ExternalAgentStreamError,
} from './externalAgentTypes';

afterEach(() => vi.useRealTimers());

function fixture(
  timing?: Parameters<typeof createExternalAgentExecution>[1],
  maxContinuations = 0,
  transcriptErrorCode: string | null = null,
) {
  const runtime = new EventEmitter();
  const session = {
    id: 'local',
    agentId: 'assistant',
    cwd: '/task',
    permissionMode: 'ask',
    modelRef: 'provider/old',
  };
  const store = {
    getSession: vi.fn(() => session),
    beginSessionRun: vi.fn(() => ({ id: 'timing' })),
    finishSessionRun: vi.fn(),
    updateSession: vi.fn(),
    getAgentRuntimeSettings: vi.fn(() => ({ automaticErrorRetry: { maxContinuations } })),
  };
  const identity: { sessionId: string; lifecycleRevision: string; activeRunIds?: string[]; lastRunId?: string; goal?: unknown } = {
    sessionId: 'native-id',
    lifecycleRevision: 'revision-1',
  };
  let finishAgent!: (value: unknown) => void;
  let finishReceipt!: (value: unknown) => void;
  const request = vi.fn(
    (
      method: string,
      _params?: unknown,
      _options?: Parameters<GatewayClientLike['request']>[2],
    ): Promise<unknown> => {
      if (method === 'sessions.describe') return Promise.resolve({ session: { key: 'native-key', ...identity } });
      if (method === AUTOMATIC_ERROR_RETRY_FAILURE_METHOD)
        return Promise.resolve({ ..._params as object, identityMatched: true, errorCode: transcriptErrorCode });
      if (method === 'agent' || method === 'chat.send')
        return new Promise(resolve => {
          finishAgent = resolve;
        });
      if (method === 'agent.wait') {
        const wait = _params as { runId: string; timeoutMs: number };
        if (wait.timeoutMs > 0)
          return Promise.resolve({ runId: wait.runId, status: 'timeout' });
        return new Promise(resolve => {
          finishReceipt = resolve;
        });
      }
      return Promise.resolve({});
    },
  );
  let current = { request } as unknown as GatewayClientLike;
  const patchSessionModel = vi.fn(async (_id: string, model: string) => {
    session.modelRef = model;
    return { ok: true, modelRef: model };
  });
  const registerUnknownSessionRun = vi.fn();
  const reconcileExternalGoalStop = vi.fn();
  const fetchSessionHistoryByKey = vi.fn(async () => ({ sessionKey: 'native-key', messages: [] as unknown[] }));
  const publishAutomaticErrorRetry = vi.fn();
  Object.assign(runtime, {
    ensureReady: async () => {},
    getGatewayClient: () => current,
    getGatewayClientGeneration: () => 1,
    captureGatewayResponseContext: () => {
      const source = current;
      return { isCurrent: () => current === source, isResponseError: () => false };
    },
    patchSessionModel,
    registerUnknownSessionRun,
    reconcileExternalGoalStop,
    fetchSessionHistoryByKey,
    publishAutomaticErrorRetry,
  });
  const router = {
    isSessionActive: () => false,
    prepareSession: vi.fn(async (..._args: Parameters<CoworkEngineRouter['prepareSession']>) => ({
      sessionKey: 'native-key',
      gatewaySessionId: 'native-id',
    })),
  };
  const execute = createExternalAgentExecution(
    {
      getStore: () => store as unknown as CoworkStore,
      getRouter: () => router as unknown as CoworkEngineRouter,
      getRuntime: () => runtime as OpenClawRuntimeAdapter,
      ensureReady: async () => ({ phase: 'running' }),
    },
    timing,
  );
  const controller = new AbortController();
  const onEvent = vi.fn();
  const onUnconfirmed = vi.fn();
  const onSettled = vi.fn();
  const cleanup = vi.fn();
  const onPrepared = vi.fn(async () => cleanup);
  const input = {
    sessionId: 'local',
    runId: 'run',
    message: 'task',
    modelRef: 'provider/selected',
    signal: controller.signal,
    onEvent,
    onUnconfirmed,
    onSettled,
    hooks: { onPrepared },
  };
  return {
    runtime,
    store,
    router,
    identity,
    request,
    patchSessionModel,
    execute,
    input,
    controller,
    onEvent,
    onUnconfirmed,
    onSettled,
    cleanup,
    onPrepared,
    registerUnknownSessionRun,
    reconcileExternalGoalStop,
    fetchSessionHistoryByKey,
    publishAutomaticErrorRetry,
    finishAgent: (value: unknown) => finishAgent(value),
    finishReceipt: (value: unknown) => finishReceipt(value),
    replaceClient: (replacement: GatewayClientLike) => {
      current = replacement;
    },
  };
}

const final = { status: 'ok', result: { payloads: [{ text: 'Answer' }] } };
const receipt = {
  runId: 'run',
  status: 'ok',
  endedAt: 100,
  terminalReply: { disposition: 'visible', text: 'Confirmed answer' },
};

const fullReply = 'A'.repeat(5000) + ' FINAL-SUFFIX';
const cappedReply = fullReply.slice(0, 4095) + '…';
const fullResponse = (text = fullReply, snapshot = cappedReply) => ({
  runId: 'run',
  status: 'ok',
  result: {
    meta: { terminalReply: { disposition: 'visible', text: snapshot } },
    payloads: [{ text }],
  },
});
const cappedReceipt = { ...receipt, terminalReply: { disposition: 'visible', text: cappedReply } };
const fullWaitReceipt = { ...cappedReceipt, payloads: [{ text: fullReply }] };
const repeatedToolFailureCopy =
  'OpenClaw stopped this turn: the model called read with the same arguments 20 times in a row. Send a new message to continue.';
const missingReplyCopy = "⚠️ Agent couldn't generate a response. Please try again.";
const emitTerminal = (f: ReturnType<typeof fixture>, text = cappedReply, seq = 1) =>
  f.runtime.emit('gatewayEvent', {
    event: 'agent',
    payload: {
      seq,
      sessionKey: 'native-key',
      sessionId: 'native-id',
      runId: 'run',
      lifecycleGeneration: 'generation-1',
      stream: 'lifecycle',
      data: {
        phase: 'end',
        executionSettled: true,
        terminalReply: { disposition: 'visible', text },
      },
    },
  });

describe('external execution ownership', () => {
  it.each([
    { stopReason: 'rpc', sameGoal: true },
    { stopReason: 'stop', sameGoal: true },
    { stopReason: 'rpc', sameGoal: false },
  ])(
    'reconciles lost Goal cancellation with reason $stopReason only for the original Goal (current: $sameGoal)',
    async ({ stopReason, sameGoal }) => {
      const f = fixture();
      const expectedGoal = {
        sessionKey: 'native-key', sessionId: 'native-id', lifecycleRevision: 'revision-1',
        id: 'goal-id', objective: 'Review results',
      };
      f.identity.activeRunIds = [];
      const goal = { schemaVersion: 1, id: expectedGoal.id, objective: expectedGoal.objective, status: 'active', updatedAt: 50 };
      f.identity.goal = goal;
      const running = f.execute({ ...f.input, expectedBinding: expectedGoal, hooks: { ...f.input.hooks, expectedGoal } });
      const assertion = expect(running).rejects.toBeInstanceOf(ExternalAgentCancelledError);
      await vi.waitFor(() => expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true));
      f.finishAgent(final);
      await vi.waitFor(() => expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true));
      f.controller.abort();
      expect(f.reconcileExternalGoalStop).not.toHaveBeenCalled();
      f.identity.lastRunId = 'run';
      if (!sameGoal) f.identity.goal = { ...goal, id: 'new-goal' };
      f.finishReceipt({ runId: 'run', status: 'error', endedAt: 100, stopReason });

      await assertion;
      if (sameGoal) {
        expect(f.reconcileExternalGoalStop).toHaveBeenCalledExactlyOnceWith('local', 'native-key', 'run', expect.objectContaining(goal));
      } else {
        expect(f.reconcileExternalGoalStop).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['lifecycle', 'wait'])(
    'completes a Goal turn with the model stop reason from %s',
    async source => {
      const f = fixture();
      const expectedGoal = {
        sessionKey: 'native-key', sessionId: 'native-id', lifecycleRevision: 'revision-1',
        id: 'goal-id', objective: 'Review results',
      };
      f.identity.goal = { schemaVersion: 1, ...expectedGoal, status: 'active', updatedAt: 50 };
      f.identity.activeRunIds = [];
      const running = f.execute({ ...f.input, expectedBinding: expectedGoal, hooks: { ...f.input.hooks, expectedGoal } });
      const assertion = expect(running).resolves.toBe(receipt.terminalReply.text);
      await vi.waitFor(() => expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true));
      f.identity.lastRunId = 'run';
      if (source === 'lifecycle') {
        f.runtime.emit('gatewayEvent', {
          event: 'agent',
          payload: {
            seq: 1, sessionKey: 'native-key', sessionId: 'native-id', runId: 'run',
            lifecycleGeneration: 'generation-1', stream: 'lifecycle',
            data: { phase: 'end', executionSettled: true, aborted: false, stopReason: 'stop',
              terminalReply: receipt.terminalReply },
          },
        });
      } else {
        f.finishAgent(final);
        await vi.waitFor(() => expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true));
        f.finishReceipt({ ...receipt, stopReason: 'stop' });
      }

      await assertion;
      expect(f.onSettled).toHaveBeenCalledWith('completed');
      expect(f.reconcileExternalGoalStop).not.toHaveBeenCalled();
    },
  );

  it('rejects a Goal turn when the verified native Goal changes during preparation', async () => {
    const f = fixture();
    const expectedGoal = {
      sessionKey: 'native-key', sessionId: 'native-id', lifecycleRevision: 'revision-1',
      id: 'goal-id', objective: 'Review results',
    };
    f.identity.activeRunIds = [];
    f.identity.goal = { schemaVersion: 1, ...expectedGoal, status: 'active' };
    f.onPrepared.mockImplementationOnce(async () => {
      f.identity.goal = { schemaVersion: 1, ...expectedGoal, status: 'paused' };
      return f.cleanup;
    });

    await expect(f.execute({ ...f.input, expectedBinding: expectedGoal, hooks: { ...f.input.hooks, expectedGoal } }))
      .rejects.toThrow('The native Goal changed');

    expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(false);
    expect(f.store.beginSessionRun).not.toHaveBeenCalled();
    expect(f.cleanup).toHaveBeenCalledOnce();
  });
  it.each([0, 1])('submits using the published retry budget %i while settings are staged', async maximum => {
    const f = fixture({ retryDelayMs: 0 }, 1 - maximum);
    const release = holdPublishedRetryBudget(f.store as unknown as CoworkStore, maximum);
    const outcome = f.execute({ ...f.input, isRetryCurrent: () => true });
    void outcome.catch(() => undefined);
    try {
      expect(f.store.getAgentRuntimeSettings).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1));
      if (maximum > 0) {
        expect(f.publishAutomaticErrorRetry).toHaveBeenCalledWith(expect.objectContaining({ maxContinuations: maximum }));
      } else {
        expect(f.publishAutomaticErrorRetry).not.toHaveBeenCalled();
      }
      emitTerminal(f);
      f.finishAgent(fullResponse());
      await expect(outcome).resolves.toBe(fullReply);
    } finally {
      release();
      f.controller.abort();
    }
  });

  it('skips native preparation for an already cancelled external submission', async () => {
    const f = fixture(undefined, 1);
    f.controller.abort();
    await expect(f.execute({ ...f.input, isRetryCurrent: () => true })).rejects.toBeInstanceOf(ExternalAgentCancelledError);
    expect(f.router.prepareSession).not.toHaveBeenCalled();
    expect(f.store.beginSessionRun).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
  });

  it.each([
    { ruleId: 'context-overflow', copy: 'Context overflow: prompt too large for the model', transcriptErrorCode: null,
      evidence: { stopReason: 'error', livenessState: 'blocked', errorObservation: { failoverReason: CONTEXT_OVERFLOW_ERROR_CODE } } },
    { ruleId: 'session-reader-not-current', copy: 'Session reader operation is no longer current. Retry the turn.', transcriptErrorCode: null, evidence: {} },
    { ruleId: 'transcript-projection-rebuilding', copy: 'Session transcript projection is rebuilding: native-id',
      transcriptErrorCode: null, evidence: {} },
    { ruleId: 'reply-generation-exhausted', copy: missingReplyCopy, transcriptErrorCode: null,
      evidence: { stopReason: 'error', replyGenerationExhausted: true } },
  ])('continues an external request after $ruleId and holds errors until final failure', async ({ ruleId, copy, transcriptErrorCode, evidence }) => {
    const f = fixture({ retryDelayMs: 0 }, 2, transcriptErrorCode);
    const staleReader = ruleId === 'session-reader-not-current';
    const beforeModel = staleReader || ruleId === 'transcript-projection-rebuilding';
    if (staleReader) {
      const nativeRequest = f.request.getMockImplementation()!;
      f.request.mockImplementation((method, params, options) => method === 'chat.history'
        ? Promise.resolve({
          sessionKey: 'native-key', sessionId: 'native-id', sessionInfo: { sessionId: 'native-id' },
          messages: [
            { role: 'user', idempotencyKey: `${f.input.runId}:user` },
            { role: 'custom', customType: 'run-failed-before-reply', __openclaw: { runId: f.identity.lastRunId },
              content: `Your request couldn't be completed: ${copy}` },
          ],
        })
        : nativeRequest(method, params, options));
    }
    f.identity.activeRunIds = [];
    const onRetryPrepared = vi.fn();
    const onRetry = vi.fn();
    const outcome = f.execute({
      ...f.input, isRetryCurrent: () => true, onRetryPrepared,
      hooks: { ...f.input.hooks, interactiveApprovals: true, onRetry },
      attachments: [{ name: 'photo.png', mimeType: 'image/png', base64Data: 'aW1hZ2U=' }],
    });
    const rejected = expect(outcome).rejects.toThrow(copy);
    const agentCalls = () => f.request.mock.calls.filter(([method]) => method === 'agent');
    let runId = f.input.runId;
    for (const attempt of [0, 1, 2]) {
      await vi.waitFor(() => expect(agentCalls()).toHaveLength(attempt + 1));
      const [, params] = agentCalls()[attempt];
      const id = (params as { idempotencyKey: string }).idempotencyKey;
      if (attempt) {
        expect(id).not.toBe(runId);
        expect(onRetryPrepared).toHaveBeenNthCalledWith(attempt, runId, id);
        expect(params).toEqual(expect.objectContaining({
          channel: 'webchat', deliver: false, suppressPromptPersistence: true,
          expectedExistingSessionId: 'native-id', expectedExistingSessionLifecycleRevision: 'revision-1',
          inputProvenance: { kind: 'internal_system', sourceTool: 'execution-error-retry' },
        }));
        expect(params).not.toHaveProperty('attachments');
        expect(f.cleanup).toHaveBeenCalledTimes(attempt);
        expect(f.onEvent.mock.calls.flatMap(([event]) => event.data.error ?? [])).toEqual([]);
      }
      runId = id;
      f.identity.lastRunId = id;
      const emit = (seq: number, stream: string, data: Record<string, unknown>) => f.runtime.emit('gatewayEvent', {
        event: 'agent',
        payload: {
          runId: id, sessionKey: 'native-key', sessionId: 'native-id', lifecycleGeneration: 'generation-1',
          seq, stream, data,
        },
      });
      if (!beforeModel) {
        if (!attempt) emit(1, 'assistant', {
          itemId: 'scoped', assistantTextScope: { id: 'model-output' },
          text: copy, delta: copy,
        });
        emit(2, 'assistant', {
          itemId: 'native-failure', text: copy,
          ...(attempt ? { delta: '', replace: true } : { delta: copy }),
        });
      }
      emit(3, 'lifecycle', { phase: 'finishing', livenessState: 'blocked', error: copy });
      emit(4, 'lifecycle', {
        ...evidence, phase: 'error', executionSettled: true, error: copy,
      });
    }
    await rejected;
    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(f.onSettled).toHaveBeenCalledExactlyOnceWith('failed');
    const output = f.onEvent.mock.calls.map(([event]) => ({ runId: event.runId, data: event.data }));
    expect(output.filter(event => event.data.text)).toEqual(beforeModel ? [] : [{
      runId: f.input.runId,
      data: expect.objectContaining({ itemId: 'scoped', text: copy }),
    }]);
    expect(output.filter(event => event.data.phase === 'finishing')).toEqual(
      Array.from({ length: 3 }, () => expect.objectContaining({ data: { phase: 'finishing', livenessState: 'blocked' } })),
    );
    expect(output.filter(event => event.data.error)).toEqual([{
      runId, data: expect.objectContaining({ error: copy }),
    }]);
    expect(f.publishAutomaticErrorRetry).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'failed', attempt: 2, runs: [
        expect.objectContaining({ disposition: 'superseded', ruleId }),
        expect.objectContaining({ disposition: 'superseded', ruleId }),
        expect.objectContaining({ disposition: 'final' }),
      ],
    }));
  });

  it.each([
    [0, repeatedToolFailureCopy], [1, repeatedToolFailureCopy], [1, missingReplyCopy],
  ])('delivers genuine unscoped assistant copy on success with %i retries configured (%s)', async (maxContinuations, copy) => {
    const f = fixture(undefined, maxContinuations);
    const outcome = f.execute({ ...f.input, isRetryCurrent: () => true });
    await vi.waitFor(() => expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1));
    f.runtime.emit('gatewayEvent', {
      event: 'agent',
      payload: {
        seq: 1, sessionKey: 'native-key', sessionId: 'native-id', runId: 'run',
        lifecycleGeneration: 'generation-1', stream: 'assistant',
        data: { itemId: 'model-output', text: copy, delta: copy },
      },
    });
    await Promise.resolve();
    expect(f.onEvent).toHaveBeenCalledTimes(maxContinuations && copy === missingReplyCopy ? 0 : 1);
    f.runtime.emit('gatewayEvent', {
      event: 'agent',
      payload: {
        seq: 2, sessionKey: 'native-key', sessionId: 'native-id', runId: 'run',
        lifecycleGeneration: 'generation-1', stream: 'tool', data: { phase: 'start', toolCallId: 'lookup' },
      },
    });
    await vi.waitFor(() => expect(f.onEvent).toHaveBeenCalledTimes(2));
    emitTerminal(f, copy, 3);
    await expect(outcome).resolves.toBe(copy);
    expect(f.onEvent.mock.calls.map(([event]) => event.stream)).toEqual(['assistant', 'tool', 'lifecycle']);
    expect(f.onEvent.mock.calls[0][0].data.text).toBe(copy);
  });

  it.each([true, false])('selects the requested model before dispatch, with first native creation %s', async fresh => {
    const f = fixture();
    const outcome = f.execute({ ...f.input, ...(fresh ? { initialSession: true } : {
      expectedBinding: { sessionKey: 'native-key', sessionId: 'native-id', lifecycleRevision: 'revision-1' },
    }) });
    await vi.waitFor(() => expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1));
    if (fresh) {
      expect(f.router.prepareSession).toHaveBeenCalledWith('local', expect.objectContaining({
        modelRef: f.input.modelRef,
      }));
      expect(f.patchSessionModel).not.toHaveBeenCalled();
    } else {
      expect(f.router.prepareSession).toHaveBeenCalledWith('local', expect.objectContaining({ expectedSessionId: 'native-id' }));
      expect(f.router.prepareSession.mock.calls[0][1]).not.toHaveProperty('modelRef');
      expect(f.patchSessionModel).toHaveBeenCalledWith('local', f.input.modelRef, 'assistant');
    }
    emitTerminal(f);
    f.finishAgent(fullResponse());
    await expect(outcome).resolves.toBe(fullReply);
  });

  it('cancels an external retry during its delay without issuing another native request', async () => {
    const f = fixture({ retryDelayMs: 5000 }, 1);
    f.identity.activeRunIds = [];
    f.identity.lastRunId = f.input.runId;
    const rejected = expect(f.execute({ ...f.input, isRetryCurrent: () => true }))
      .rejects.toBeInstanceOf(ExternalAgentCancelledError);
    await vi.waitFor(() => expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1));
    f.runtime.emit('gatewayEvent', {
      event: 'agent',
      payload: {
        runId: f.input.runId, sessionKey: 'native-key', sessionId: 'native-id', lifecycleGeneration: 'generation-1',
        seq: 1, stream: 'lifecycle', data: {
          phase: 'error', executionSettled: true, stopReason: 'error', livenessState: 'blocked',
          errorObservation: { failoverReason: CONTEXT_OVERFLOW_ERROR_CODE },
        },
      },
    });
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith(
      AUTOMATIC_ERROR_RETRY_FAILURE_METHOD, expect.anything(), expect.anything(),
    ));
    await vi.waitFor(() => expect(f.publishAutomaticErrorRetry).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'checking', attempt: 0, maxContinuations: 1, retryAt: expect.any(Number),
    })));
    f.controller.abort();
    await rejected;
    expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    expect(f.publishAutomaticErrorRetry).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'cancelled' }));
    expect(f.publishAutomaticErrorRetry.mock.lastCall?.[0]).not.toHaveProperty('retryAt');
  });

  it('keeps the exact successor pending after losing its send outcome and does not use the remaining allowance', async () => {
    const f = fixture({ retryDelayMs: 0, timeoutMs: 100, pollIntervalMs: 20 }, 2);
    f.identity.activeRunIds = [];
    f.identity.lastRunId = f.input.runId;
    const outcome = f.execute({ ...f.input, isRetryCurrent: () => true });
    const rejected = expect(outcome).rejects.toBeInstanceOf(ExternalAgentOutcomeUnknownError);
    const agentCalls = () => f.request.mock.calls.filter(([method]) => method === 'agent');
    await vi.waitFor(() => expect(agentCalls()).toHaveLength(1));
    f.runtime.emit('gatewayEvent', {
      event: 'agent',
      payload: {
        runId: f.input.runId, sessionKey: 'native-key', sessionId: 'native-id', lifecycleGeneration: 'generation-1',
        seq: 1, stream: 'lifecycle', data: {
          phase: 'error', executionSettled: true, stopReason: 'error', livenessState: 'blocked',
          errorObservation: { failoverReason: CONTEXT_OVERFLOW_ERROR_CODE },
        },
      },
    });
    await vi.waitFor(() => expect(agentCalls()).toHaveLength(2));
    const nativeSuccessor = (agentCalls()[1][1] as { idempotencyKey: string }).idempotencyKey;
    f.finishAgent({ status: 'ok', runId: nativeSuccessor });
    await rejected;
    expect(agentCalls()).toHaveLength(2);
    expect(f.onSettled).not.toHaveBeenCalled();
    expect(f.registerUnknownSessionRun).toHaveBeenCalledWith('local', nativeSuccessor, { cancelled: false });
    expect(f.publishAutomaticErrorRetry).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'unknown', attempt: 1, runs: [
        expect.objectContaining({ runId: f.input.runId, disposition: 'pending' }),
        expect.objectContaining({ runId: nativeSuccessor, disposition: 'pending' }),
      ],
    }));
  });

  it('passes real image bytes through the native agent RPC while retaining its revision CAS', async () => {
    const f = fixture();
    const attachments = [{ name: 'photo.png', mimeType: 'image/png', base64Data: 'aW1hZ2U=' }];
    const task = f.execute({ ...f.input, attachments });
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent', expect.objectContaining({
      message: 'task', attachments: [{ type: 'image', mimeType: 'image/png', fileName: 'photo.png', content: 'aW1hZ2U=' }],
      expectedExistingSessionId: 'native-id', expectedExistingSessionLifecycleRevision: 'revision-1',
    }), expect.anything()));
    f.finishAgent(final);
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent.wait', expect.anything()));
    f.finishReceipt(receipt);
    await expect(task).resolves.toBe('Confirmed answer');
    expect(f.request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(0);
  });

  it('admits image-only input through chat.send without placeholder text and activates prepared approval ownership after ACK', async () => {
    const f = fixture();
    const task = f.execute({ ...f.input, message: '', attachments: [{ name: 'photo.png', mimeType: 'image/png', base64Data: 'aW1hZ2U=' }] });
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('chat.send', expect.objectContaining({
      message: '', sessionKey: 'native-key', sessionId: 'native-id', idempotencyKey: 'run',
      deliver: false, attachments: [{ type: 'image', mimeType: 'image/png', fileName: 'photo.png', content: 'aW1hZ2U=' }],
    }), expect.anything()));
    const binding = f.onPrepared.mock.calls[0][0] as unknown as { runIdReady: Promise<string | undefined> };
    let ready = false;
    void binding.runIdReady.then(() => { ready = true; });
    await Promise.resolve();
    expect(ready).toBe(false);
    f.finishAgent({ status: 'started', runId: 'run' });
    await expect(binding.runIdReady).resolves.toBe('run');
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent.wait', expect.anything()));
    f.finishReceipt(receipt);
    await expect(task).resolves.toBe('Confirmed answer');
    expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(0);
  });

  it.each(['revision', 'runId'])('retains an uncertain media admission after a changed %s without retry or approval activation', async kind => {
    const f = fixture();
    const task = f.execute({ ...f.input, message: '', attachments: [{ name: 'photo.png', mimeType: 'image/png', base64Data: 'aW1hZ2U=' }] });
    const failed = expect(task).rejects.toBeInstanceOf(ExternalAgentOutcomeUnknownError);
    await vi.waitFor(() => expect(f.request.mock.calls.some(([method]) => method === 'chat.send')).toBe(true));
    const binding = f.onPrepared.mock.calls[0][0] as unknown as { runIdReady: Promise<string | undefined> };
    if (kind === 'revision') f.identity.lifecycleRevision = 'replacement';
    f.finishAgent({ status: 'started', runId: kind === 'runId' ? 'foreign-run' : 'run' });
    await failed;
    await expect(binding.runIdReady).resolves.toBeUndefined();
    expect(f.cleanup).not.toHaveBeenCalled();
    expect(f.registerUnknownSessionRun).toHaveBeenCalledWith('local', 'run', expect.anything());
    expect(f.request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(1);
    expect(f.request.mock.calls.filter(([method]) => method === 'agent.wait')).toHaveLength(0);
  });

  it('recovers a long media-only reply solely from one exact native final message and all of its text blocks', async () => {
    const f = fixture();
    const completeText = fullReply + '\nFinal second block';
    f.fetchSessionHistoryByKey.mockResolvedValue({ sessionKey: 'native-key', messages: [
      { role: 'assistant', phase: 'final_answer', content: [{ type: 'text', text: 'Foreign reply' }], __openclaw: { runId: 'foreign-run' } },
      { role: 'assistant', phase: 'commentary', content: 'Working', __openclaw: { runId: 'run' } },
      { role: 'assistant', phase: 'final_answer', content: [{ type: 'text', text: fullReply }, { type: 'text', text: 'Final second block' }], __openclaw: { runId: 'run' } },
    ] });
    const task = f.execute({ ...f.input, message: '', attachments: [{ name: 'photo.png', mimeType: 'image/png', base64Data: 'aW1hZ2U=' }] });
    await vi.waitFor(() => expect(f.request.mock.calls.some(([method]) => method === 'chat.send')).toBe(true));
    f.finishAgent({ status: 'started', runId: 'run' });
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent.wait', expect.anything()));
    f.finishReceipt(cappedReceipt);
    await expect(task).resolves.toBe(completeText);
    expect(f.fetchSessionHistoryByKey).toHaveBeenCalledWith('native-key', undefined, expect.objectContaining({ forceFullSnapshot: true, signal: expect.any(AbortSignal) }));
    expect(f.onSettled).toHaveBeenCalledWith('completed');
  });

  it.each(['foreign-run', 'identity-change', 'commentary', 'ambiguous-final', 'mismatched-snapshot', 'conflicting-stamps'])
  ('does not fill a capped media reply from unsafe history: %s', async reason => {
    const f = fixture();
    f.fetchSessionHistoryByKey.mockImplementation(async () => {
      if (reason === 'identity-change') f.identity.lifecycleRevision = 'replacement';
      const message = { role: 'assistant', phase: reason === 'commentary' ? 'commentary' : 'final_answer',
        content: reason === 'mismatched-snapshot' ? 'Other prefix' + fullReply : fullReply,
        ...(reason === 'conflicting-stamps' ? { runId: 'foreign-run' } : {}),
        __openclaw: { runId: reason === 'foreign-run' ? 'foreign-run' : 'run' } };
      return { sessionKey: 'native-key', messages: reason === 'ambiguous-final' ? [message, message] : [message] };
    });
    const task = f.execute({ ...f.input, message: '', attachments: [{ name: 'photo.png', mimeType: 'image/png', base64Data: 'aW1hZ2U=' }] });
    const failed = expect(task).rejects.toBeInstanceOf(ExternalAgentStreamError);
    await vi.waitFor(() => expect(f.request.mock.calls.some(([method]) => method === 'chat.send')).toBe(true));
    f.finishAgent({ status: 'started', runId: 'run' });
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent.wait', expect.anything()));
    f.finishReceipt(cappedReceipt);
    await failed;
    expect(f.onSettled).toHaveBeenCalledWith('completed');
    expect(f.store.finishSessionRun).toHaveBeenCalledExactlyOnceWith('timing', 'completed', expect.any(Number));
    expect(f.cleanup).toHaveBeenCalledOnce();
    expect(f.request.mock.calls.filter(([method]) => method === 'chat.send')).toHaveLength(1);
  });
  it.each([false, true])(
    'declares an interactive approval surface only with an explicit flag (%s) after preparation',
    async interactive => {
      const f = fixture();
      let prepared!: (value: typeof f.cleanup) => void;
      f.onPrepared.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            prepared = resolve;
          }),
      );
      const running = f.execute({
        ...f.input,
        hooks: {
          onPrepared: f.onPrepared,
          ...(interactive ? { interactiveApprovals: true as const } : {}),
        },
      });
      await vi.waitFor(() => expect(f.onPrepared).toHaveBeenCalledOnce());
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(false);
      prepared(f.cleanup);
      await vi.waitFor(() =>
        expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
      );
      const params = f.request.mock.calls.find(([method]) => method === 'agent')![1];
      if (interactive) expect(params).toMatchObject({ channel: 'webchat', deliver: false });
      else {
        expect(params).not.toHaveProperty('channel');
        expect(params).not.toHaveProperty('deliver');
      }
      f.finishAgent(final);
      await vi.waitFor(() =>
        expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
      );
      f.finishReceipt(receipt);
      await expect(running).resolves.toBe('Confirmed answer');
      expect(f.cleanup).toHaveBeenCalledOnce();
    },
  );

  it('does not submit an interactive run when approval preparation fails', async () => {
    const f = fixture();
    f.onPrepared.mockRejectedValueOnce(new Error('Approval route unavailable.'));
    await expect(
      f.execute({
        ...f.input,
        hooks: { interactiveApprovals: true, onPrepared: f.onPrepared },
      }),
    ).rejects.toThrow('Approval route unavailable.');
    expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(false);
    expect(f.store.beginSessionRun).not.toHaveBeenCalled();
    expect(f.registerUnknownSessionRun).not.toHaveBeenCalled();
    expect(f.runtime.listenerCount('gatewayEvent')).toBe(0);
  });

  it('recovers a long final reply from the same completed RPC and its matching producer snapshot', async () => {
    const f = fixture();
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    f.finishAgent(fullResponse());
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
    );
    f.finishReceipt(cappedReceipt);

    await expect(running).resolves.toBe(fullReply);
    expect(f.onSettled).toHaveBeenCalledWith('completed');
    expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
  });

  it('waits briefly for the same final RPC after live settlement without duplicating its ACP text', async () => {
    const f = fixture({ outputRecoveryTimeoutMs: 1000 });
    const updates = vi.fn();
    const progress = new AcpProgress(updates);
    const running = f.execute({ ...f.input, onEvent: event => progress.accept(event) });
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    const finalSignal = f.request.mock.calls.find(([method]) => method === 'agent')![2]!.signal!;
    f.runtime.emit('gatewayEvent', {
      event: 'agent',
      payload: {
        seq: 1,
        sessionKey: 'native-key',
        sessionId: 'native-id',
        runId: 'run',
        stream: 'assistant',
        data: { text: fullReply, assistantTextScope: { id: 'final-answer' } },
      },
    });
    emitTerminal(f, cappedReply, 2);
    await vi.waitFor(() => expect(f.onSettled).toHaveBeenCalledWith('completed'));
    expect(finalSignal.aborted).toBe(false);
    f.finishAgent(fullResponse());

    const text = await running;
    progress.finish(text);
    expect(text).toBe(fullReply);
    expect(updates.mock.calls.map(([value]) => value.content.text)).toEqual([fullReply]);
    expect(f.onSettled).toHaveBeenCalledOnce();
  });

  it.each([false, true])('recovers the complete reply after live settlement (replacement=%s)', async replace => {
    const f = fixture({ outputRecoveryTimeoutMs: 1000 });
    const waitReceipt = { ...fullWaitReceipt, stopReason: replace ? 'length' : 'stop' };
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params, options) =>
      method === 'agent.wait' ? Promise.resolve(waitReceipt) : original(method, params, options),
    );
    const replacementRequest = vi.fn(async (method: string) =>
      method === 'sessions.describe' ? { session: { key: 'native-key', ...f.identity } } : waitReceipt,
    );
    if (replace) f.onSettled.mockImplementationOnce(() => {
      f.replaceClient({ request: replacementRequest } as unknown as GatewayClientLike);
    });
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request).toHaveBeenCalledWith('agent', expect.anything(), expect.anything()),
    );
    emitTerminal(f);

    await expect(running).resolves.toBe(fullReply);
    expect(f.onSettled).toHaveBeenCalledExactlyOnceWith('completed');
    expect(replace ? replacementRequest : f.request).toHaveBeenCalledWith(
      'agent.wait', { runId: 'run', timeoutMs: 1000 }, { signal: expect.any(AbortSignal) },
    );
    expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    expect(f.request.mock.calls.find(([method]) => method === 'agent')![2]!.signal!.aborted).toBe(true);
  });

  it.each(['producer preview', 'malformed payload', 'text output limit', 'connection generation'])(
    'keeps a successful native outcome and rejects an incompatible recovered %s',
    async mismatch => {
      const f = fixture({ outputRecoveryTimeoutMs: 1000 });
      const original = f.request.getMockImplementation()!;
      const reply = mismatch === 'producer preview'
        ? { ...fullWaitReceipt, terminalReply: { disposition: 'visible', text: 'Different producer' } }
        : mismatch === 'malformed payload'
          ? { ...fullWaitReceipt, payloads: [{ text: fullReply, mediaUrls: [false] }] }
          : mismatch === 'text output limit'
            ? { ...fullWaitReceipt, payloads: [{ text: fullReply }, { text: 'x'.repeat(2 * 1024 * 1024) }] }
            : fullWaitReceipt;
      let returnReply!: (response: unknown) => void;
      f.request.mockImplementation((method, params, options) =>
        method === 'agent.wait'
          ? new Promise(resolve => { returnReply = resolve; })
          : original(method, params, options),
      );
      const running = f.execute(f.input);
      const rejected = expect(running).rejects.toBeInstanceOf(ExternalAgentStreamError);
      await vi.waitFor(() =>
        expect(f.request).toHaveBeenCalledWith('agent', expect.anything(), expect.anything()),
      );
      emitTerminal(f);
      await vi.waitFor(() => expect(returnReply).toBeDefined());
      if (mismatch === 'connection generation')
        Object.assign(f.runtime, { getGatewayClientGeneration: () => 2 });
      returnReply(reply);
      f.finishAgent(mismatch === 'connection generation' ? fullResponse() : { status: 'error' });

      await rejected;
      expect(f.onSettled).toHaveBeenCalledExactlyOnceWith('completed');
      expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    },
  );

  it('preserves transport-supported media when recovering a long final reply', async () => {
    const f = fixture();
    const mediaUrl = `data:image/png;base64,${'A'.repeat(2 * 1024 * 1024)}`;
    const running = f.execute(f.input);
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent', expect.anything(), expect.anything()));
    emitTerminal(f);
    const response = fullResponse();
    f.finishAgent({
      ...response,
      result: { ...response.result, payloads: [{ text: fullReply, mediaUrl }] },
    });

    expect((await running) === `${fullReply}\n${mediaUrl}`).toBe(true);
  });

  it('cancels reply recovery without changing the recorded successful execution', async () => {
    const f = fixture();
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params, options) =>
      method === 'agent.wait' ? new Promise(() => {}) : original(method, params, options),
    );
    const running = f.execute(f.input);
    const rejected = expect(running).rejects.toBeInstanceOf(ExternalAgentStreamError);
    await vi.waitFor(() =>
      expect(f.request).toHaveBeenCalledWith('agent', expect.anything(), expect.anything()),
    );
    emitTerminal(f);
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith(
      'agent.wait', { runId: 'run', timeoutMs: 5000 }, { signal: expect.any(AbortSignal) },
    ));

    f.controller.abort();

    await rejected;
    expect(f.onSettled).toHaveBeenCalledExactlyOnceWith('completed');
    expect(f.store.finishSessionRun).toHaveBeenCalledExactlyOnceWith('timing', 'completed', expect.any(Number));
    expect(f.request.mock.calls.find(([method]) => method === 'agent.wait')?.[2]?.signal?.aborted).toBe(true);
    expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    expect(f.request.mock.calls.some(([method]) => method === 'sessions.abort')).toBe(false);
  });

  it('bounds hung reply recovery after known settlement and retires its transport waits', async () => {
    const f = fixture({ outputRecoveryTimeoutMs: 1000 });
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params, options) =>
      method === 'agent' || method === 'agent.wait'
        ? new Promise((_resolve, reject) => {
            options?.signal?.addEventListener(
              'abort',
              () => reject(new Error('Reply waiter retired')),
              { once: true },
            );
          })
        : original(method, params, options),
    );
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    const rejected = expect(running).rejects.toBeInstanceOf(ExternalAgentStreamError);
    vi.useFakeTimers();
    emitTerminal(f);
    await vi.advanceTimersByTimeAsync(1000);

    await rejected;
    expect(f.onSettled).toHaveBeenCalledExactlyOnceWith('completed');
    expect(f.store.finishSessionRun).toHaveBeenCalledWith(
      'timing',
      'completed',
      expect.any(Number),
    );
    expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    expect(f.request.mock.calls.some(([method]) => method === 'sessions.abort')).toBe(false);
    for (const method of ['agent', 'agent.wait']) {
      expect(f.request.mock.calls.find(([name]) => name === method)?.[2]?.signal?.aborted).toBe(true);
    }
  });

  it.each(['run', 'producer', 'payload', 'unbound-tail', 'yielded'])(
    'does not promote a capped snapshot to complete output with mismatched %s evidence',
    async mismatch => {
      const f = fixture();
      const response = fullResponse();
      if (mismatch === 'run') response.runId = 'other-run';
      if (mismatch === 'producer')
        response.result.meta.terminalReply.text = 'Different final reply';
      if (mismatch === 'payload') response.result.payloads[0].text = 'B' + fullReply.slice(1);
      if (mismatch === 'unbound-tail') {
        response.result.payloads[0].text = fullReply.slice(0, 4095) + ' OLD ATTEMPT TAIL';
        response.result.meta.terminalReply.text = 'Different producer';
      }
      if (mismatch === 'yielded') Object.assign(response.result.meta, { yielded: true });
      const original = f.request.getMockImplementation()!;
      f.request.mockImplementation((method, params, options) =>
        method === 'agent' ? Promise.resolve(response) : original(method, params, options),
      );
      const running = f.execute(f.input);
      if (mismatch === 'yielded') {
        await vi.waitFor(() =>
          expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
        );
        // Exact live settlement supplies the non-yielded whole-run outcome;
        // the separate final RPC still cannot supply a yielded output payload.
        emitTerminal(f);
      } else {
        await vi.waitFor(() =>
          expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
        );
        f.finishReceipt(cappedReceipt);
      }

      await expect(running).rejects.toBeInstanceOf(ExternalAgentStreamError);
      expect(f.onSettled).toHaveBeenCalledExactlyOnceWith('completed');
      expect(f.store.finishSessionRun).toHaveBeenCalledWith(
        'timing',
        'completed',
        expect.any(Number),
      );
    },
  );

  it('matches native UTF-16-safe truncation when a capped reply is shorter than 4096 characters', async () => {
    const f = fixture();
    const text = 'A'.repeat(4094) + '😀' + 'remaining'.repeat(200);
    const snapshot = 'A'.repeat(4094) + '…';
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    f.finishAgent(fullResponse(text, snapshot));
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
    );
    f.finishReceipt({ ...receipt, terminalReply: { disposition: 'visible', text: snapshot } });

    await expect(running).resolves.toBe(text);
  });

  it.each(['sessionId', 'lifecycleRevision'] as const)(
    'prevents native admission when %s changes after the final identity read',
    async field => {
      const f = fixture();
      const original = f.request.getMockImplementation()!;
      let admitted = false;
      f.request.mockImplementation((method, params, options) => {
        if (method === 'sessions.messages.subscribe') {
          f.identity[field] = 'replacement';
          return Promise.resolve({});
        }
        if (method === 'agent') {
          const input = params as {
            expectedExistingSessionId?: string;
            expectedExistingSessionLifecycleRevision?: string;
          };
          if (
            input.expectedExistingSessionId !== undefined &&
            (input.expectedExistingSessionId !== f.identity.sessionId ||
              (input.expectedExistingSessionLifecycleRevision !== undefined &&
                input.expectedExistingSessionLifecycleRevision !== f.identity.lifecycleRevision))
          ) {
            return Promise.reject(new Error('Native admission rejected a changed session.'));
          }
          admitted = true;
          return Promise.resolve(final);
        }
        return original(method, params, options);
      });
      await expect(f.execute(f.input)).rejects.toBeInstanceOf(ExternalAgentOutcomeUnknownError);
      expect(admitted).toBe(false);
      expect(f.store.finishSessionRun).not.toHaveBeenCalled();
    },
  );

  it.each(['unavailable', 'hung-query', 'missing-receipt'])(
    'bounds reconciliation for %s without inventing settlement',
    async mode => {
      const f = fixture({ timeoutMs: 1000, pollIntervalMs: 100 });
      const original = f.request.getMockImplementation()!;
      f.request.mockImplementation(method =>
        method === 'agent.wait'
          ? mode === 'hung-query'
            ? new Promise(() => {})
            : Promise.resolve({ runId: 'run', status: 'timeout' })
          : original(method),
      );
      const running = f.execute(f.input);
      await vi.waitFor(() =>
        expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
      );
      vi.useFakeTimers();
      if (mode === 'unavailable')
        Object.assign(f.runtime, {
          ensureReady: () => Promise.reject(new Error('Gateway unavailable')),
        });
      const rejected = expect(running).rejects.toBeInstanceOf(ExternalAgentOutcomeUnknownError);
      f.finishAgent(final);
      await vi.advanceTimersByTimeAsync(1000);
      await rejected;
      expect(f.store.finishSessionRun).not.toHaveBeenCalled();
      expect(f.onSettled).not.toHaveBeenCalled();
      expect(f.cleanup).not.toHaveBeenCalled();
      f.controller.abort();
      expect(f.request).toHaveBeenCalledWith('sessions.abort', { key: 'native-key', runId: 'run' });
    },
  );

  it.each(['session-projection', 'pending-receipt'])(
    'does not impose a task deadline while %s proves the exact run remains active',
    async proof => {
      const f = fixture({ timeoutMs: 1000, pollIntervalMs: 100 });
      if (proof === 'session-projection') f.identity.activeRunIds = ['run'];
      let completed = false;
      const original = f.request.getMockImplementation()!;
      f.request.mockImplementation(method =>
        method === 'agent.wait'
          ? Promise.resolve(
              completed
                ? receipt
                : { runId: 'run', status: proof === 'pending-receipt' ? 'pending' : 'timeout' },
            )
          : original(method),
      );
      const running = f.execute(f.input);
      await vi.waitFor(() =>
        expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
      );
      vi.useFakeTimers();
      f.finishAgent(final);
      await vi.advanceTimersByTimeAsync(5000);
      expect(f.store.finishSessionRun).not.toHaveBeenCalled();
      expect(f.onSettled).not.toHaveBeenCalled();
      completed = true;
      f.identity.activeRunIds = [];
      await vi.advanceTimersByTimeAsync(100);
      await expect(running).resolves.toBe('Confirmed answer');
      expect(f.onSettled).toHaveBeenCalledWith('completed');
    },
  );

  it.each(['agent', 'agent.wait'])(
    'wakes a pending %s read on exact live settlement and ignores its late conflicting reply',
    async pending => {
      const f = fixture({ timeoutMs: 100, pollIntervalMs: 10 });
      const running = f.execute(f.input);
      const outcome = running.then(
        value => ({ value }),
        error => ({ error }),
      );
      await vi.waitFor(() =>
        expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
      );
      const finalWaitSignal = f.request.mock.calls.find(([method]) => method === 'agent')![2]!
        .signal!;
      const retiredFinalWait = vi.fn();
      finalWaitSignal.addEventListener('abort', retiredFinalWait);
      if (pending === 'agent.wait') {
        f.finishAgent(final);
        await vi.waitFor(() =>
          expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
        );
      }
      vi.useFakeTimers();
      f.runtime.emit('gatewayEvent', {
        event: 'agent',
        payload: {
          seq: 1,
          sessionKey: 'native-key',
          sessionId: 'native-id',
          runId: 'run',
          lifecycleGeneration: 'generation-1',
          stream: 'lifecycle',
          data: {
            phase: 'end',
            executionSettled: true,
            terminalReply: { disposition: 'visible', text: 'Live answer' },
          },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(f.onSettled).toHaveBeenCalledWith('completed');
      expect(await outcome).toEqual({ value: 'Live answer' });
      expect(retiredFinalWait).toHaveBeenCalledTimes(pending === 'agent' ? 1 : 0);
      expect(f.controller.signal.aborted).toBe(false);
      expect(f.request.mock.calls.some(([method]) => method === 'sessions.abort')).toBe(false);

      if (pending === 'agent') f.finishAgent({ status: 'error', summary: 'Late failure' });
      else f.finishReceipt({ runId: 'run', status: 'error', endedAt: 100, error: 'Late failure' });
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.store.finishSessionRun).toHaveBeenCalledExactlyOnceWith(
        'timing',
        'completed',
        expect.any(Number),
      );
      expect(f.onSettled).toHaveBeenCalledTimes(1);
      expect(f.cleanup).toHaveBeenCalledTimes(1);
      expect(f.registerUnknownSessionRun).not.toHaveBeenCalled();
      expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    },
  );

  it.each([false, true])('uses a wait reply only with compatible live success (conflict=%s)', async conflict => {
    const f = fixture();
    const run = f.execute(f.input);
    const assertion = expect(run).resolves.toBe(conflict ? final.result.payloads[0].text : receipt.terminalReply.text);
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent', expect.anything(), expect.anything()));
    f.finishAgent(conflict ? final : { runId: f.input.runId, status: 'error' });
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent.wait', expect.anything()));

    let finishDescribe!: () => void;
    f.request.mockImplementationOnce(method => {
      expect(method).toBe('sessions.describe');
      return new Promise(resolve => {
        finishDescribe = () => resolve({ session: { key: 'native-key', ...f.identity } });
      });
    });
    f.finishReceipt(conflict ? { ...receipt, status: 'error', stopReason: 'error', error: 'Conflicting failure' } : receipt);
    await vi.waitFor(() => expect(finishDescribe).toBeDefined());
    f.runtime.emit('gatewayEvent', {
      event: 'agent', payload: {
        runId: f.input.runId, sessionKey: 'native-key', sessionId: 'native-id', seq: 1,
        stream: 'lifecycle', data: { phase: 'end', executionSettled: true },
      },
    });
    finishDescribe();

    await assertion;
    expect(f.onSettled).toHaveBeenCalledExactlyOnceWith('completed');
  });

  it('recovers exhausted replies when the live terminal arrives during wait receipt verification', async () => {
    const f = fixture({ retryDelayMs: 0 }, 1, null);
    f.identity.lastRunId = f.input.runId;
    f.identity.activeRunIds = [];
    let holdDescribe = false;
    let finishDescribe: (() => void) | undefined;
    const request = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params, options) => {
      if (method === 'sessions.describe' && holdDescribe) {
        holdDescribe = false;
        return new Promise(resolve => {
          finishDescribe = () => resolve({ session: { key: 'native-key', ...f.identity } });
        });
      }
      return request(method, params, options);
    });
    const run = f.execute({ ...f.input, isRetryCurrent: () => true });
    const outcome = run.then(value => ({ value }), error => ({ error }));
    const sends = () => f.request.mock.calls.filter(([method]) => method === 'agent');
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    f.finishAgent({ runId: f.input.runId, status: 'error' });
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent.wait', expect.anything()));

    holdDescribe = true;
    f.finishReceipt({ runId: f.input.runId, status: 'error', endedAt: 100, error: missingReplyCopy });
    await vi.waitFor(() => expect(finishDescribe).toBeDefined());
    f.runtime.emit('gatewayEvent', {
      event: 'agent', payload: {
        runId: f.input.runId, sessionKey: 'native-key', sessionId: 'native-id', seq: 1,
        stream: 'lifecycle', data: { phase: 'error', executionSettled: true, stopReason: 'error',
          error: missingReplyCopy, replyGenerationExhausted: true },
      },
    });
    finishDescribe!();
    await vi.waitFor(() => expect(sends()).toHaveLength(2));
    const successor = sends()[1][1] as { idempotencyKey: string };
    f.runtime.emit('gatewayEvent', {
      event: 'agent', payload: {
        runId: successor.idempotencyKey, sessionKey: 'native-key', sessionId: 'native-id', seq: 1,
        stream: 'lifecycle', data: { phase: 'end', executionSettled: true,
          terminalReply: { disposition: 'visible', text: 'Recovered answer' } },
      },
    });

    expect(await outcome).toEqual({ value: 'Recovered answer' });
    expect(successor.idempotencyKey).not.toBe(f.input.runId);
    expect(f.publishAutomaticErrorRetry).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'completed', attempt: 1 }));
  });

  it('does not turn an exact provider timeout into a tool-error continuation', async () => {
    const f = fixture({ retryDelayMs: 0 }, 1);
    f.identity.lastRunId = f.input.runId;
    f.identity.activeRunIds = [];
    const run = f.execute({ ...f.input, isRetryCurrent: () => true });
    const rejection = expect(run).rejects.toThrow(repeatedToolFailureCopy);
    await vi.waitFor(() => expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1));
    f.finishAgent({ runId: f.input.runId, status: 'error' });
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledWith('agent.wait', expect.anything()));

    f.finishReceipt({ runId: f.input.runId, status: 'error', endedAt: 100, stopReason: 'error',
      error: repeatedToolFailureCopy, timeoutPhase: 'model_response' });

    await rejection;
    expect(f.request.mock.calls.map(([method]) => method)).not.toContain(AUTOMATIC_ERROR_RETRY_FAILURE_METHOD);
    expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
  });

  it.each(['agent', 'agent.wait'])(
    'rechecks native incarnation after a live terminal wakes %s',
    async pending => {
      const f = fixture({ timeoutMs: 100, pollIntervalMs: 10 });
      const running = f.execute(f.input);
      await vi.waitFor(() =>
        expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
      );
      if (pending === 'agent.wait') {
        f.finishAgent(final);
        await vi.waitFor(() =>
          expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
        );
      }
      const rejected = expect(running).rejects.toBeInstanceOf(ExternalAgentOutcomeUnknownError);
      f.identity.lifecycleRevision = 'replacement-revision';
      f.runtime.emit('gatewayEvent', {
        event: 'agent',
        payload: {
          seq: 1,
          sessionKey: 'native-key',
          sessionId: 'native-id',
          runId: 'run',
          lifecycleGeneration: 'generation-1',
          stream: 'lifecycle',
          data: {
            phase: 'end',
            executionSettled: true,
            terminalReply: { disposition: 'visible', text: 'Old incarnation reply' },
          },
        },
      });
      await rejected;
      expect(f.store.finishSessionRun).not.toHaveBeenCalled();
      expect(f.onSettled).not.toHaveBeenCalled();
      expect(f.cleanup).not.toHaveBeenCalled();
      f.controller.abort();
      expect(f.request).toHaveBeenCalledWith('sessions.abort', { key: 'native-key', runId: 'run' });
    },
  );

  it('releases a possibly admitted subscription when its ACK arrives after live settlement', async () => {
    const f = fixture({ timeoutMs: 100, pollIntervalMs: 10 });
    let acknowledgeSubscription!: () => void;
    const replacementRequest = vi.fn((method: string) => {
      if (method === 'sessions.describe') return Promise.resolve({ session: { ...f.identity } });
      if (method === 'sessions.messages.subscribe')
        return new Promise<void>(resolve => {
          acknowledgeSubscription = resolve;
        });
      return Promise.resolve({});
    });
    const replacement = { request: replacementRequest } as unknown as GatewayClientLike;
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params, options) => {
      if (method === 'agent') {
        f.replaceClient(replacement);
        return Promise.reject(new Error('Final response lost'));
      }
      return original(method, params, options);
    });
    const running = f.execute({ ...f.input, hooks: undefined });
    const outcome = running.then(
      value => ({ value }),
      error => ({ error }),
    );
    await vi.waitFor(() =>
      expect(replacementRequest).toHaveBeenCalledWith('sessions.messages.subscribe', {
        key: 'native-key',
        subscriptionId: 'external-agent:run',
      }),
    );
    vi.useFakeTimers();
    f.runtime.emit('gatewayEvent', {
      event: 'agent',
      payload: {
        seq: 1,
        sessionKey: 'native-key',
        sessionId: 'native-id',
        runId: 'run',
        lifecycleGeneration: 'generation-1',
        stream: 'lifecycle',
        data: {
          phase: 'end',
          executionSettled: true,
          terminalReply: { disposition: 'visible', text: 'Live answer' },
        },
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.onSettled).toHaveBeenCalledWith('completed');
    expect(await outcome).toEqual({ value: 'Live answer' });
    expect(replacementRequest).toHaveBeenCalledWith('sessions.messages.unsubscribe', {
      key: 'native-key',
      subscriptionId: 'external-agent:run',
    });
    acknowledgeSubscription();
    await vi.advanceTimersByTimeAsync(1000);
    expect(
      replacementRequest.mock.calls.filter(
        ([method]) => method === 'sessions.messages.unsubscribe',
      ),
    ).toHaveLength(1);
    expect(f.store.finishSessionRun).toHaveBeenCalledTimes(1);
    expect(f.onSettled).toHaveBeenCalledTimes(1);
  });

  it('leaves the unbounded final RPC wait on caller cancellation and reconciles instead of assuming cancellation', async () => {
    const f = fixture({ timeoutMs: 1000, pollIntervalMs: 100 });
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params, options) => {
      if (method === 'agent')
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new Error('Transport wait cancelled')),
            { once: true },
          );
        });
      if (method === 'agent.wait') return Promise.resolve({ runId: 'run', status: 'timeout' });
      return original(method, params, options);
    });
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    vi.useFakeTimers();
    const rejected = expect(running).rejects.toBeInstanceOf(ExternalAgentOutcomeUnknownError);
    f.controller.abort();
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(f.request).toHaveBeenCalledWith('sessions.abort', { key: 'native-key', runId: 'run' });
    expect(f.store.finishSessionRun).not.toHaveBeenCalled();
    expect(f.onSettled).not.toHaveBeenCalled();
  });

  it.each(['missing', 'silent', 'empty'])(
    'preserves native success when the recovered reply is %s',
    async disposition => {
      const f = fixture();
      f.request.mockImplementation(method => {
        if (method === 'agent')
          return Promise.reject(new Error('gateway closed (1006): reply lost'));
        if (method === 'agent.wait')
          return Promise.resolve({
            runId: 'run',
            status: 'ok',
            endedAt: 100,
            ...(disposition === 'missing' ? {} : { terminalReply: { disposition } }),
          });
        return Promise.resolve(
          method === 'sessions.describe' ? { session: { ...f.identity } } : {},
        );
      });
      const running = f.execute(f.input);
      if (disposition === 'missing')
        await expect(running).rejects.toBeInstanceOf(ExternalAgentStreamError);
      else await expect(running).resolves.toBe('');
      expect(f.onSettled).toHaveBeenCalledWith('completed');
      expect(f.store.finishSessionRun).toHaveBeenCalledWith(
        'timing',
        'completed',
        expect.any(Number),
      );
    },
  );

  it.each(['lifecycle', 'wait', 'error-text'])(
    'uses exact cancellation evidence from %s',
    async source => {
      const f = fixture();
      const running = f.execute(f.input);
      await vi.waitFor(() =>
        expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
      );
      if (source === 'lifecycle') {
        f.runtime.emit('gatewayEvent', {
          event: 'agent',
          payload: {
            seq: 1,
            sessionKey: 'native-key',
            sessionId: 'native-id',
            runId: 'run',
            lifecycleGeneration: 'generation-1',
            stream: 'lifecycle',
            data: { phase: 'end', executionSettled: true, aborted: true },
          },
        });
      }
      f.finishAgent(final);
      if (source !== 'lifecycle') {
        await vi.waitFor(() =>
          expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
        );
        f.finishReceipt({
          runId: 'run',
          status: 'error',
          endedAt: 100,
          ...(source === 'wait' ? { stopReason: 'aborted' } : { error: 'aborted' }),
        });
      }
      if (source === 'error-text') {
        await expect(running).rejects.not.toBeInstanceOf(ExternalAgentCancelledError);
        expect(f.store.finishSessionRun).toHaveBeenCalledWith(
          'timing',
          'failed',
          expect.any(Number),
        );
      } else {
        await expect(running).rejects.toBeInstanceOf(ExternalAgentCancelledError);
        expect(f.store.finishSessionRun).toHaveBeenCalledWith(
          'timing',
          'aborted',
          expect.any(Number),
        );
      }
      expect(f.controller.signal.aborted).toBe(false);
    },
  );

  it('awaits exact terminal evidence after a final response and cancellation acknowledgement', async () => {
    const f = fixture();
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request).toHaveBeenCalledWith(
        'agent',
        expect.objectContaining({ sessionKey: 'native-key', idempotencyKey: 'run' }),
        { expectFinal: true, signal: expect.any(AbortSignal) },
      ),
    );
    expect(f.onPrepared).toHaveBeenCalledWith(
      expect.objectContaining({
        localSessionId: 'local',
        sessionKey: 'native-key',
        sessionId: 'native-id',
        lifecycleRevision: 'revision-1',
      }),
    );
    expect(f.onPrepared.mock.invocationCallOrder[0]).toBeLessThan(
      f.request.mock.invocationCallOrder[
        f.request.mock.calls.findIndex(([method]) => method === 'agent')
      ],
    );
    f.finishAgent(final);
    await vi.waitFor(() =>
      expect(f.request).toHaveBeenCalledWith('agent.wait', { runId: 'run', timeoutMs: 0 }),
    );
    f.controller.abort();
    expect(f.request).toHaveBeenCalledWith('sessions.abort', { key: 'native-key', runId: 'run' });
    expect(f.store.finishSessionRun).not.toHaveBeenCalled();
    expect(f.cleanup).not.toHaveBeenCalled();
    f.finishReceipt(receipt);
    await expect(running).resolves.toBe('Confirmed answer');
    expect(f.store.finishSessionRun).toHaveBeenCalledWith(
      'timing',
      'completed',
      expect.any(Number),
    );
    expect(f.onSettled).toHaveBeenCalledWith('completed');
    expect(f.cleanup).toHaveBeenCalledTimes(1);
    expect(f.request).toHaveBeenCalledWith('sessions.messages.unsubscribe', {
      key: 'native-key',
      subscriptionId: 'external-agent:run',
    });
  });

  it('admits only exact native identity, run, generation and increasing sequence', async () => {
    const f = fixture();
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    const emit = (overrides: Record<string, unknown>) =>
      f.runtime.emit('gatewayEvent', {
        event: 'agent',
        payload: {
          seq: 1,
          sessionKey: 'native-key',
          sessionId: 'native-id',
          runId: 'run',
          lifecycleGeneration: 'generation-1',
          stream: 'tool',
          data: {},
          ...overrides,
        },
      });
    for (const overrides of [
      { sessionId: 'other-id' },
      { sessionKey: 'other-key' },
      { runId: 'other-run' },
      { spawnedBy: 'parent' },
      {},
      {},
      { seq: 2, lifecycleGeneration: 'old-generation' },
    ])
      emit(overrides);
    await vi.waitFor(() => expect(f.onEvent).toHaveBeenCalledTimes(1));
    emit({ seq: 2, stream: 'lifecycle', data: { phase: 'end', executionSettled: false } });
    f.finishAgent(final);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
    );
    expect(f.store.finishSessionRun).not.toHaveBeenCalled();
    f.finishReceipt(receipt);
    await expect(running).resolves.toBe('Confirmed answer');
  });

  it('cleans preparation hooks after cancellation before native admission', async () => {
    const f = fixture();
    f.onPrepared.mockImplementation(async () => {
      f.controller.abort();
      return f.cleanup;
    });
    await expect(f.execute(f.input)).rejects.toThrow('Task cancelled');
    expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(false);
    expect(f.store.beginSessionRun).not.toHaveBeenCalled();
    expect(f.cleanup).toHaveBeenCalledTimes(1);
    expect(f.runtime.listenerCount('gatewayEvent')).toBe(0);
  });

  it.each([false, true])('recovers exact native execution across disconnect without replaying the task (fullReply=%s)', async complete => {
    const f = fixture();
    const input = { ...f.input, hooks: undefined };
    let finish!: (value: unknown) => void;
    const replacementRequest = vi.fn((method: string) =>
      method === 'sessions.describe'
        ? Promise.resolve({ session: { key: 'native-key', ...f.identity } })
        : method === 'agent.wait'
          ? new Promise(resolve => {
              finish = resolve;
            })
          : Promise.resolve({}),
    );
    const replacement = { request: replacementRequest } as unknown as GatewayClientLike;
    f.request.mockImplementation(method => {
      if (method === 'agent') {
        f.replaceClient(replacement);
        return Promise.reject(new Error('gateway closed (1006): connection lost'));
      }
      return Promise.resolve(method === 'sessions.describe' ? { session: { ...f.identity } } : {});
    });
    const running = f.execute(input);
    await vi.waitFor(() =>
      expect(replacementRequest).toHaveBeenCalledWith('agent.wait', { runId: 'run', timeoutMs: 0 }),
    );
    expect(f.onUnconfirmed).toHaveBeenCalled();
    expect(f.registerUnknownSessionRun).toHaveBeenCalledWith('local', 'run', { cancelled: false });
    expect(f.store.finishSessionRun).not.toHaveBeenCalled();
    finish(complete ? fullWaitReceipt : receipt);
    await expect(running).resolves.toBe(complete ? fullReply : 'Confirmed answer');
    expect(replacementRequest.mock.calls.filter(([method]) => method === 'agent.wait')).toHaveLength(1);
    expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
    expect(replacementRequest.mock.calls.some(([method]) => method === 'agent')).toBe(false);
  });

  it('does not transfer external tool or approval ownership implicitly to a replacement connection', async () => {
    const f = fixture();
    const replacementRequest = vi.fn(async (method: string) =>
      method === 'sessions.describe' ? { session: { ...f.identity } } : {},
    );
    const replacement = { request: replacementRequest } as unknown as GatewayClientLike;
    f.request.mockImplementation(method => {
      if (method === 'agent') {
        f.replaceClient(replacement);
        return Promise.reject(new Error('gateway closed (1006): connection lost'));
      }
      return Promise.resolve(method === 'sessions.describe' ? { session: { ...f.identity } } : {});
    });
    await expect(f.execute(f.input)).rejects.toBeInstanceOf(ExternalAgentOutcomeUnknownError);
    expect(f.cleanup).not.toHaveBeenCalled();
    expect(f.store.finishSessionRun).not.toHaveBeenCalled();
    f.controller.abort();
    expect(replacementRequest).toHaveBeenCalledWith('sessions.abort', {
      key: 'native-key',
      runId: 'run',
    });
  });

  it('does not treat a missing lifecycle start and unstructured request failure as rejection', async () => {
    const f = fixture();
    let finish!: (value: unknown) => void;
    f.request.mockImplementation(method => {
      if (method === 'agent') return Promise.reject(new Error('Unstructured execution failure'));
      if (method === 'agent.wait')
        return new Promise(resolve => {
          finish = resolve;
        });
      return Promise.resolve(method === 'sessions.describe' ? { session: { ...f.identity } } : {});
    });
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request).toHaveBeenCalledWith('agent.wait', { runId: 'run', timeoutMs: 0 }),
    );
    expect(f.onUnconfirmed).toHaveBeenCalled();
    expect(f.store.finishSessionRun).not.toHaveBeenCalled();
    expect(f.cleanup).not.toHaveBeenCalled();
    finish(receipt);
    await expect(running).resolves.toBe('Confirmed answer');
    expect(f.request.mock.calls.filter(([method]) => method === 'agent')).toHaveLength(1);
  });

  it('releases preparation resources when transport explicitly proves the request was never sent', async () => {
    const f = fixture();
    const failure = Object.assign(new Error('Not sent'), { requestSent: false });
    f.request.mockImplementation(method =>
      method === 'agent'
        ? Promise.reject(failure)
        : Promise.resolve(method === 'sessions.describe' ? { session: { ...f.identity } } : {}),
    );
    await expect(f.execute(f.input)).rejects.toThrow('Not sent');
    expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(false);
    expect(f.cleanup).toHaveBeenCalledTimes(1);
    expect(f.store.finishSessionRun).toHaveBeenCalledWith('timing', 'failed', expect.any(Number));
  });

  it('keeps an unprovable yielded continuation reserved and does not infer its result from history or idle', async () => {
    const f = fixture();
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    f.finishAgent({
      status: 'ok',
      result: { meta: { yielded: true }, payloads: [{ text: 'Working' }] },
    });
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
    );
    f.finishReceipt({ ...fullWaitReceipt, yielded: true });
    await expect(running).rejects.toBeInstanceOf(ExternalAgentOutcomeUnknownError);
    expect(f.cleanup).not.toHaveBeenCalled();
    expect(f.store.finishSessionRun).not.toHaveBeenCalled();
    expect(f.request.mock.calls.some(([method]) => method === 'chat.history')).toBe(false);
    f.controller.abort();
    expect(f.request).toHaveBeenCalledWith('sessions.abort', { key: 'native-key', runId: 'run' });
  });

  it('keeps uncertain work reserved when a same-key native conversation is reset', async () => {
    const f = fixture();
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    f.finishAgent(final);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
    );
    f.identity.lifecycleRevision = 'replacement-revision';
    f.finishReceipt(receipt);
    await expect(running).rejects.toBeInstanceOf(ExternalAgentOutcomeUnknownError);
    expect(f.store.finishSessionRun).not.toHaveBeenCalled();
    expect(f.cleanup).not.toHaveBeenCalled();
  });

  it('preserves native success while reporting a failed output transport', async () => {
    const f = fixture();
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    f.controller.abort(new ExternalAgentStreamError('Output unavailable'));
    f.finishAgent(final);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
    );
    f.finishReceipt(receipt);
    await expect(running).rejects.toThrow('Output unavailable');
    expect(f.store.finishSessionRun).toHaveBeenCalledWith(
      'timing',
      'completed',
      expect.any(Number),
    );
    expect(f.onSettled).toHaveBeenCalledWith('completed');
  });

  it('does not replace exact native failure with a concurrent local stop request', async () => {
    const f = fixture();
    const running = f.execute(f.input);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent')).toBe(true),
    );
    f.controller.abort();
    f.finishAgent(final);
    await vi.waitFor(() =>
      expect(f.request.mock.calls.some(([method]) => method === 'agent.wait')).toBe(true),
    );
    f.finishReceipt({ runId: 'run', status: 'error', endedAt: 100, error: 'Native failure' });
    await expect(running).rejects.not.toBeInstanceOf(ExternalAgentCancelledError);
    expect(f.store.finishSessionRun).toHaveBeenCalledWith('timing', 'failed', expect.any(Number));
    expect(f.onSettled).toHaveBeenCalledWith('failed');
  });
});
