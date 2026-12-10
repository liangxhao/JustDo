import { afterEach, describe, expect, it, vi } from 'vitest';

const { broadcast, assertStorageAdmission } = vi.hoisted(() => ({
  broadcast: vi.fn(),
  assertStorageAdmission: vi.fn(),
}));
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: broadcast } }],
  },
}));
vi.mock('../../../storage/relocationAdmission', () => ({
  assertStorageExecutionAdmission: assertStorageAdmission,
}));
vi.mock('../../../cowork/coworkLogger', () => ({ coworkLog: vi.fn() }));

import { createDefaultAgentRuntimeSettings } from '../../../../shared/agents/agentRuntimeSettings';
import {
  AutomaticErrorRetryDisposition,
  AutomaticErrorRetryIpc,
  AutomaticErrorRetryPhase,
  type AutomaticErrorRetryRunMetadata,
} from '../../../../shared/cowork/automaticErrorRetry';
import type { BeginSessionRunInput, SessionRunState, SessionRunTiming } from '../../../../shared/cowork/sessionRun';
import type { CoworkStore } from '../../../data/coworkStore';
import type { GatewayClientLike, NativeRunTerminalReceipt } from '../../gateway/types';
import { ExecutionSuccessorClaims } from '../executionSuccessorClaims';
import { readNativeRetryFailureCode } from './failureCode';
import { buildRetryHistoryPresentations } from './historyPresentation';
import { AutomaticErrorRetryHost } from './host';
import {
  AUTOMATIC_ERROR_RETRY_RULES, CONTEXT_OVERFLOW_ERROR_CODE, REPLY_GENERATION_EXHAUSTED_CODE,
} from './rules';

const sessionId = 'desktop-session';
const sessionKey = `agent:main:justdo:${sessionId}`;
const nativeSessionId = 'native-session';
const lifecycleRevision = 'revision-one';
const rootRunId = 'desktop-input';
const hosts: AutomaticErrorRetryHost[] = [];
const terminal = (runId = rootRunId, status: NativeRunTerminalReceipt['status'] = 'failed'): NativeRunTerminalReceipt => ({
  runId, sessionKey, sessionId: nativeSessionId, lifecycleGeneration: null,
  clientGeneration: 1, agentSeq: 10, executionSettled: true, status, endedAt: 100,
  ...(status === 'failed' ? { observedFailureCode: CONTEXT_OVERFLOW_ERROR_CODE } : {}),
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function fixture(transcriptErrorCode: string | null = CONTEXT_OVERFLOW_ERROR_CODE, maxContinuations?: number) {
  // Ordinary prepared desktop sessions need not have an imported history binding.
  const session = {
    id: sessionId, agentId: 'main', cwd: 'E:/workspace/task', permissionMode: 'full',
    activeSkillIds: [] as string[],
  };
  const rows = new Map<string, SessionRunTiming>([[rootRunId, {
    id: 'receipt-root', sessionId, clientTurnId: rootRunId, startedAt: 1, state: 'running',
  }]]);
  const native = { key: sessionKey, sessionId: nativeSessionId, lifecycleRevision,
    lastRunId: rootRunId, activeRunIds: [] as string[] };
  const getSession = vi.fn(() => session);
  const beginSessionRun = vi.fn((input: BeginSessionRunInput) => {
    if ([...rows.values()].some(row => row.state === 'running')) throw new Error('A run is already open');
    const timing: SessionRunTiming = { ...input, id: `receipt-${input.clientTurnId}`, state: 'running' };
    rows.set(input.clientTurnId, timing);
    return timing;
  });
  const finishSessionRun = vi.fn((id: string, state: SessionRunState, endedAt: number) => {
    for (const [key, row] of rows) {
      if (row.id === id) rows.set(key, { ...row, state, endedAt });
    }
  });
  const setSessionRunAutomaticErrorRetry = vi.fn((clientTurnId: string, metadata: AutomaticErrorRetryRunMetadata) => {
    const row = rows.get(clientTurnId);
    if (row) rows.set(clientTurnId, { ...row, automaticErrorRetry: metadata });
  });
  const settings = createDefaultAgentRuntimeSettings();
  if (maxContinuations !== undefined) settings.automaticErrorRetry.maxContinuations = maxContinuations;
  const store = {
    getSession,
    getAgentRuntimeSettings: () => settings,
    getLatestSessionRun: () => [...rows.values()].at(-1),
    getSessionRunByClientTurnId: (clientTurnId: string) => rows.get(clientTurnId),
    beginSessionRun, finishSessionRun, setSessionRunAutomaticErrorRetry,
  };
  const request = vi.fn(async (
    method: string, params?: Record<string, unknown>, _options?: Parameters<GatewayClientLike['request']>[2],
  ): Promise<Record<string, unknown>> => {
    if (method === 'sessions.describe') return { session: native };
    if (method === 'runtimeServices.executionFailure') return {
      sessionKey, sessionId: nativeSessionId, lifecycleRevision, runId: params?.runId, identityMatched: true,
      errorCode: transcriptErrorCode,
    };
    if (method === 'agent') return { runId: params?.idempotencyKey, status: 'accepted' };
    throw new Error(`Unexpected method ${method}`);
  });
  let client = { request } as unknown as GatewayClientLike;
  let generation = 1;
  let blocked = false;
  const prepare = vi.fn(async () => {});
  const beforeSuccessor = vi.fn();
  const beginRun = vi.fn();
  const confirmed = vi.fn();
  const finalResponseObserved = vi.fn();
  const rejected = vi.fn();
  const unknown = vi.fn();
  const adoptTechnicalRun = vi.fn(() => true);
  const unclaimed = vi.fn();
  const onPresentation = vi.fn();
  const claims = new ExecutionSuccessorClaims();
  const host = new AutomaticErrorRetryHost({
    retryDelayMs: 0,
    store: store as unknown as CoworkStore,
    successorClaims: claims,
    getClient: () => client,
    getGeneration: () => generation,
    sessionKey: () => sessionKey,
    isBlocked: () => blocked,
    prepare, beforeSuccessor, beginRun, confirmed, finalResponseObserved, rejected, unknown,
    adoptTechnicalRun, unclaimed, onPresentation,
    isResponseError: error => Boolean(error && typeof error === 'object' && 'gatewayCode' in error),
  });
  hosts.push(host);
  return {
    host, claims, session, rows, native, request, prepare, beforeSuccessor, beginRun,
    confirmed, finalResponseObserved, rejected, unknown, adoptTechnicalRun, unclaimed, onPresentation,
    beginSessionRun, finishSessionRun, setSessionRunAutomaticErrorRetry,
    replaceClient: () => { client = { request } as unknown as GatewayClientLike; },
    nextGeneration: () => { generation += 1; },
    block: () => { blocked = true; },
    arm: () => host.arm(sessionId, rootRunId, nativeSessionId),
    agentCalls: () => request.mock.calls.filter(([method]) => method === 'agent'),
  };
}

afterEach(() => {
  for (const host of hosts.splice(0)) host.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('automatic error retry host transport', () => {
  it.each([false, true])('observes an accepted successor final only while its source is current (retired=%s)', async retired => {
    const f = fixture();
    await f.arm();
    const defaultRequest = f.request.getMockImplementation()!;
    const final = deferred<Record<string, unknown>>();
    f.request.mockImplementation((method, args, options) => {
      if (method !== 'agent') return defaultRequest(method, args, options);
      expect(options?.expectFinal).toBe(true);
      options?.onAccepted?.({ status: 'accepted', runId: args?.idempotencyKey, sessionKey });
      return final.promise;
    });

    f.host.observeSettled(sessionId, terminal());
    await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledOnce());
    const [, runId] = f.confirmed.mock.calls[0];
    expect(f.finalResponseObserved).not.toHaveBeenCalled();
    if (retired) f.nextGeneration();
    final.resolve({ status: 'error', runId });
    await final.promise;
    await new Promise(resolve => setImmediate(resolve));

    if (retired) expect(f.finalResponseObserved).not.toHaveBeenCalled();
    else expect(f.finalResponseObserved).toHaveBeenCalledExactlyOnceWith(sessionId, runId);
    expect(f.agentCalls()).toHaveLength(1);
  });

  it('retains a single unknown attempt if the connected Gateway never acknowledges the continuation', async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.arm();
    const request = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, args, options) => method === 'agent'
      ? new Promise(() => {})
      : request(method, args, options));
    f.host.observeSettled(sessionId, terminal());
    await vi.waitFor(() => expect(f.agentCalls()).toHaveLength(1));
    const [, params, options] = f.agentCalls()[0];
    expect(options?.signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(f.unknown).toHaveBeenCalledExactlyOnceWith(sessionId, params?.idempotencyKey);
    expect(options?.signal?.aborted).toBe(true);
    expect(f.confirmed).not.toHaveBeenCalled();
    expect(f.finalResponseObserved).not.toHaveBeenCalled();
    expect(f.agentCalls()).toHaveLength(1);
  });

  it('shares the injected predecessor claim with an independent execution policy', async () => {
    const f = fixture();
    f.claims.claim(rootRunId, 'goal-successor');
    await f.arm();
    expect(f.host.coordinator.observeSettled(terminal())).toBe(false);
    expect(f.claims.isCurrent(rootRunId, 'goal-successor')).toBe(true);
    expect(f.agentCalls()).toHaveLength(0);
  });

  it('arms an ordinary prepared session without an imported history binding before native dispatch', async () => {
    const f = fixture();
    await f.arm();

    expect(f.host.coordinator.getPresentation(sessionId)).toMatchObject({
      phase: AutomaticErrorRetryPhase.Eligible, attempt: 0, maxContinuations: 20,
      runs: [expect.objectContaining({ runId: rootRunId, nativeSessionId, lifecycleRevision })],
    });
    expect(f.rows.get(rootRunId)?.automaticErrorRetry?.disposition).toBe(AutomaticErrorRetryDisposition.Candidate);
    expect(broadcast).toHaveBeenCalledWith(AutomaticErrorRetryIpc.Changed, expect.objectContaining({ sessionId }));
    expect(f.agentCalls()).toHaveLength(0);
  });

  it.each(['fixed selection', 'native runtime'] as const)('does not arm a session with an external %s', async identity => {
    const f = fixture();
    if (identity === 'fixed selection') {
      Object.assign(f.session, { executionSelection: { runtimeId: 'acp-codex', model: { kind: 'native', id: 'gpt-5.4' } } });
    } else {
      Object.assign(f.native, { agentRuntime: { id: 'acp-codex', source: 'session-key' } });
    }

    await f.arm();

    expect(f.host.coordinator.getPresentation(sessionId)).toBeNull();
    expect(f.host.coordinator.observeSettled(terminal())).toBe(false);
    expect(f.agentCalls()).toHaveLength(0);
    expect(f.rows.get(rootRunId)?.automaticErrorRetry).toBeUndefined();
  });

  it('keeps the original failed run when the native runtime changes before continuation', async () => {
    const f = fixture();
    await f.arm();
    f.prepare.mockImplementationOnce(async () => {
      Object.assign(f.native, { agentRuntimeOverride: 'acp-claude' });
    });

    f.host.coordinator.observeSettled(terminal());
    await vi.waitFor(() => expect(f.unclaimed).toHaveBeenCalledExactlyOnceWith(terminal()));

    expect(f.agentCalls()).toHaveLength(0);
    expect(f.beginSessionRun).not.toHaveBeenCalled();
    expect(f.beforeSuccessor).not.toHaveBeenCalled();
  });

  it('sends only fixed internal feedback with the same native identity and one idempotency key', async () => {
    const f = fixture();
    await f.arm();
    f.host.coordinator.observeSettled(terminal());
    await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledOnce());

    const params = f.agentCalls()[0]![1]!;
    expect(params).toEqual({
      sessionKey,
      expectedExistingSessionId: nativeSessionId,
      expectedExistingSessionLifecycleRevision: lifecycleRevision,
      agentId: 'main',
      message: AUTOMATIC_ERROR_RETRY_RULES.get(CONTEXT_OVERFLOW_ERROR_CODE)!.fixedPrompt,
      inputProvenance: { kind: 'internal_system', sourceTool: 'execution-error-retry' },
      deliver: false, suppressPromptPersistence: true, idempotencyKey: expect.any(String),
    });
    expect(params.idempotencyKey).not.toBe(rootRunId);
    expect(f.beginRun).toHaveBeenCalledWith(sessionId, expect.objectContaining({
      nativeSessionId, lifecycleRevision,
    }), params.idempotencyKey);
    expect(f.rows.get(rootRunId)?.state).toBe('failed');
    expect(f.rows.get(params.idempotencyKey as string)?.automaticErrorRetry).toMatchObject({
      predecessorRunId: rootRunId, attempt: 1,
    });
    expect(f.host.coordinator.observeSettled(terminal())).toBe(true);
    expect(f.agentCalls()).toHaveLength(1);
  });

  it('returns a recoverable Goal terminal after releasing its claim without launching a technical run', async () => {
    const f = fixture();
    await f.arm();
    Object.assign(f.native, {
      goal: { id: 'goal', status: 'active' },
      goalContinuation: { predecessor: {
        runId: rootRunId, executionRunId: 'native-execution', goalId: 'goal', sessionId: nativeSessionId,
        lifecycleRevision, executionSettled: true, retryableFailure: true,
      } },
    });
    const claimGoalSuccessor = vi.fn(() => f.claims.claim(rootRunId, 'goal-successor'));
    f.unclaimed.mockImplementation(claimGoalSuccessor);

    f.host.observeSettled(sessionId, terminal());
    await vi.waitFor(() => expect(f.unclaimed).toHaveBeenCalledExactlyOnceWith(terminal()));

    expect(claimGoalSuccessor).toHaveReturnedWith(true);
    expect(f.agentCalls()).toHaveLength(0);
    expect(f.request.mock.calls.filter(([method]) => method === 'sessions.describe')).toHaveLength(2);
    expect(f.beforeSuccessor).not.toHaveBeenCalled();
    expect(f.beginSessionRun).not.toHaveBeenCalled();
    expect(f.adoptTechnicalRun).not.toHaveBeenCalled();
  });

  it('keeps the technical retry when the recoverable terminal belongs to a different Goal', async () => {
    const f = fixture();
    await f.arm();
    Object.assign(f.native, {
      goal: { id: 'current-goal', status: 'active' },
      goalContinuation: { predecessor: {
        runId: rootRunId, executionRunId: rootRunId, goalId: 'previous-goal', sessionId: nativeSessionId,
        lifecycleRevision, executionSettled: true, retryableFailure: true,
      } },
    });

    f.host.observeSettled(sessionId, terminal());
    await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledOnce());

    expect(f.agentCalls()).toHaveLength(1);
    expect(f.unclaimed).not.toHaveBeenCalled();
  });

  it('installs the original interactive owner for the exact successor before native send', async () => {
    const f = fixture();
    const owner = { isCurrent: () => true, prepareSuccessor: vi.fn(), confirmSuccessor: vi.fn(), rejectSuccessor: vi.fn() };
    await f.host.arm(sessionId, rootRunId, nativeSessionId, owner);
    const physicalRoot = 'gateway-accepted-root';
    f.host.acceptInitialRun(sessionId, {
      sessionKey, nativeSessionId, lifecycleRevision, clientGeneration: 1,
      clientTurnId: rootRunId, nativeRunId: physicalRoot,
    });
    Object.assign(f.native, {
      goal: { id: 'goal', status: 'active' },
      goalContinuation: { predecessor: {
        runId: rootRunId, executionRunId: physicalRoot, goalId: 'goal', sessionId: nativeSessionId,
        lifecycleRevision, executionSettled: true, retryableFailure: true,
      } },
    });
    f.host.coordinator.observeSettled(terminal(physicalRoot));
    await vi.waitFor(() => expect(owner.confirmSuccessor).toHaveBeenCalledOnce());
    const params = f.agentCalls()[0]![1]!;
    expect(owner.prepareSuccessor).toHaveBeenCalledExactlyOnceWith({
      sessionKey, nativeSessionId, lifecycleRevision, clientGeneration: 1,
      predecessorRunId: physicalRoot, runId: params.idempotencyKey, attempt: 1,
    });
    expect(params).toMatchObject({ channel: 'webchat', suppressPromptPersistence: true });
    expect(owner.confirmSuccessor).toHaveBeenCalledWith(params.idempotencyKey);
    expect(owner.rejectSuccessor).not.toHaveBeenCalled();
  });

  it('uses a single activity revision for desktop and external retry presentation', async () => {
    const f = fixture();
    await f.arm();
    const desktop = f.host.getPresentation(sessionId)!;
    const external = { ...desktop, sessionId: 'external-session', phase: AutomaticErrorRetryPhase.Checking, runs: [] };
    f.host.publish(external);
    const active = f.host.getActivitySnapshot();
    expect(active.sessionIds).toEqual([external.sessionId]);
    expect(active.revision).toBeGreaterThan(desktop.revision);
    f.host.publish({ ...external, phase: AutomaticErrorRetryPhase.Completed });
    expect(f.host.getActivitySnapshot()).toEqual({ revision: active.revision + 1, sessionIds: [] });
  });

  it('keeps the real failure and sends nothing when the browser owner withdraws before dispatch', async () => {
    const f = fixture();
    const prepare = deferred<void>();
    f.prepare.mockReturnValue(prepare.promise);
    const owner = { isCurrent: vi.fn(() => true), prepareSuccessor: vi.fn(), confirmSuccessor: vi.fn(), rejectSuccessor: vi.fn() };
    await f.host.arm(sessionId, rootRunId, nativeSessionId, owner);
    f.host.observeSettled(sessionId, terminal());
    await vi.waitFor(() => expect(f.prepare).toHaveBeenCalledOnce());
    owner.isCurrent.mockReturnValue(false);
    prepare.resolve();
    await vi.waitFor(() => expect(f.host.coordinator.getTurn(sessionId, rootRunId)).toMatchObject({
      presentation: { phase: AutomaticErrorRetryPhase.Cancelled },
      lastSettledReceipt: terminal(), outstandingLaunch: false,
    }));
    expect(owner.prepareSuccessor).not.toHaveBeenCalled();
    expect(f.agentCalls()).toHaveLength(0);
  });

  it('continues a settled context overflow with saved work and spends the existing retry allowance', async () => {
    const f = fixture(null, 1);
    await f.arm();
    const overflow = (runId?: string): NativeRunTerminalReceipt => ({
      ...terminal(runId),
      observedFailureCode: readNativeRetryFailureCode({
        phase: 'error', executionSettled: true, livenessState: 'blocked',
        errorObservation: { failoverReason: CONTEXT_OVERFLOW_ERROR_CODE },
      }, nativeSessionId),
    });

    expect(f.host.coordinator.observeSettled(overflow())).toBe(true);
    await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledOnce());
    const params = f.agentCalls()[0]![1]!;
    expect(params).toMatchObject({
      expectedExistingSessionId: nativeSessionId,
      expectedExistingSessionLifecycleRevision: lifecycleRevision,
      message: expect.stringContaining('Review completed work and existing results before acting.'),
      suppressPromptPersistence: true,
    });
    expect(f.rows.get(rootRunId)?.automaticErrorRetry).toMatchObject({ ruleId: 'context-overflow' });

    const nextFailure = overflow(params.idempotencyKey as string);
    expect(f.host.coordinator.observeSettled(nextFailure)).toBe(false);
    expect(f.host.coordinator.getPresentation(sessionId)?.phase).toBe(AutomaticErrorRetryPhase.Failed);
    expect(f.agentCalls()).toHaveLength(1);
  });

  it('recovers from overflow followed by an exhausted reply within one continuation budget', async () => {
    const f = fixture(null, 2);
    await f.arm();
    const failedTurn = (runId: string, data: Record<string, unknown>): NativeRunTerminalReceipt => ({
      ...terminal(runId),
      observedFailureCode: readNativeRetryFailureCode({ phase: 'error', executionSettled: true, ...data }, nativeSessionId),
    });

    f.host.observeSettled(sessionId, failedTurn(rootRunId, {
      livenessState: 'blocked', errorObservation: { failoverReason: CONTEXT_OVERFLOW_ERROR_CODE },
    }));
    await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledOnce());
    const first = f.agentCalls()[0][1]!;
    const firstRunId = first.idempotencyKey as string;
    f.native.lastRunId = firstRunId;
    f.host.observeSettled(sessionId, failedTurn(firstRunId, {
      stopReason: 'error', replyGenerationExhausted: true,
    }));
    await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledTimes(2));
    const second = f.agentCalls()[1][1]!;
    const secondRunId = second.idempotencyKey as string;
    f.host.observeSettled(sessionId, terminal(secondRunId, 'completed'));

    expect(new Set([rootRunId, firstRunId, secondRunId]).size).toBe(3);
    for (const send of [first, second]) expect(send).toMatchObject({
      expectedExistingSessionId: nativeSessionId,
      expectedExistingSessionLifecycleRevision: lifecycleRevision,
      suppressPromptPersistence: true,
    });
    expect(f.host.getPresentation(sessionId)).toMatchObject({
      phase: AutomaticErrorRetryPhase.Completed, attempt: 2, maxContinuations: 2,
    });
    expect(buildRetryHistoryPresentations(sessionId, [...f.rows.values()])).toMatchObject([{
      runs: [
        { runId: rootRunId, disposition: AutomaticErrorRetryDisposition.Superseded },
        { runId: firstRunId, disposition: AutomaticErrorRetryDisposition.Superseded },
        { runId: secondRunId, disposition: AutomaticErrorRetryDisposition.Final },
      ],
    }]);
  });

  it.each([true, false])('resumes a stale reader only while its failed run is the native head (%s)', async isLatest => {
    const f = fixture(null);
    await f.arm();
    const error = 'Session reader operation is no longer current. Retry the turn.';
    const normalRequest = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params) => method === 'chat.history'
      ? Promise.resolve({ sessionKey, sessionId: nativeSessionId, sessionInfo: { sessionId: nativeSessionId },
        messages: [{ role: 'user', idempotencyKey: `${rootRunId}:user` },
          { role: 'custom', customType: 'run-failed-before-reply', __openclaw: { runId: rootRunId },
            content: `Your request couldn't be completed: ${error}` }] })
      : normalRequest(method, params));
    if (!isLatest) f.native.lastRunId = 'newer-native-run';

    const { agentSeq: _agentSeq, ...failed } = terminal();
    expect(f.host.coordinator.observeWaitSettled({ ...failed, source: 'agent.wait', error })).toBe(true);
    if (isLatest) {
      await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledOnce());
      expect(f.agentCalls()[0]?.[1]).toMatchObject({
        message: expect.stringContaining('Continue the task requested in the saved user message'),
        expectedExistingSessionId: nativeSessionId, suppressPromptPersistence: true,
      });
    } else {
      await vi.waitFor(() => expect(f.unclaimed).toHaveBeenCalledOnce());
      expect(f.agentCalls()).toHaveLength(0);
    }
  });

  it('does not resume a classified wait receipt after a newer native run took the head', async () => {
    const f = fixture(null);
    await f.arm();
    const request = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (method, params, options) => {
      const result = await request(method, params, options);
      return method === 'runtimeServices.executionFailure'
        ? { ...result, terminalFailureCode: REPLY_GENERATION_EXHAUSTED_CODE } : result;
    });
    f.native.lastRunId = 'newer-native-run';
    const { agentSeq: _agentSeq, ...failed } = terminal();

    expect(f.host.coordinator.observeWaitSettled({ ...failed, source: 'agent.wait' })).toBe(true);
    await vi.waitFor(() => expect(f.unclaimed).toHaveBeenCalledOnce());
    expect(f.agentCalls()).toHaveLength(0);
  });

  it.each([CONTEXT_OVERFLOW_ERROR_CODE, REPLY_GENERATION_EXHAUSTED_CODE])(
    'does not resume a live %s failure after a newer native run took the head', async observedFailureCode => {
      const f = fixture(null);
      await f.arm();
      f.native.lastRunId = 'newer-native-run';

      expect(f.host.coordinator.observeSettled({ ...terminal(), observedFailureCode })).toBe(true);
      await vi.waitFor(() => expect(f.unclaimed).toHaveBeenCalledOnce());
      expect(f.agentCalls()).toHaveLength(0);
    },
  );

  it.each([
    { ruleId: 'transcript-projection-rebuilding', data: { error: `Session transcript projection is rebuilding: ${nativeSessionId}` } },
    { ruleId: 'reply-generation-exhausted', data: { stopReason: 'error', replyGenerationExhausted: true } },
    { ruleId: 'context-overflow', data: { livenessState: 'blocked',
      error: 'Auto-compaction failed before the next model request. Try again or run /compact. Completed tool actions were not replayed; verify their effects before retrying.' } },
  ])('keeps the saved limit of three for repeated $ruleId failures without reading history', async ({ ruleId, data }) => {
    const f = fixture(null, 3);
    await f.arm();
    const observedFailureCode = readNativeRetryFailureCode({ phase: 'error', executionSettled: true, ...data }, nativeSessionId);
    const failure = (runId: string) => ({ ...terminal(runId), error: data.error, observedFailureCode });

    let runId = rootRunId;
    for (const attempt of [1, 2, 3]) {
      f.native.lastRunId = runId;
      expect(f.host.coordinator.observeSettled(failure(runId))).toBe(true);
      await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledTimes(attempt));
      const params = f.agentCalls()[attempt - 1]?.[1];
      expect(params).toMatchObject({
        expectedExistingSessionId: nativeSessionId,
        expectedExistingSessionLifecycleRevision: lifecycleRevision,
        message: expect.stringContaining(ruleId === 'context-overflow'
          ? 'Review completed work and existing results before acting.'
          : 'Continue the task requested in the saved user message'),
        inputProvenance: { kind: 'internal_system', sourceTool: 'execution-error-retry' },
        suppressPromptPersistence: true,
      });
      runId = params!.idempotencyKey as string;
    }

    expect(f.host.coordinator.observeSettled(failure(runId))).toBe(false);
    expect(f.host.getPresentation(sessionId)).toMatchObject({ phase: AutomaticErrorRetryPhase.Failed, attempt: 3 });
    expect(f.rows.get(rootRunId)?.automaticErrorRetry?.ruleId).toBe(ruleId);
    expect(f.agentCalls()).toHaveLength(3);
    expect(f.request.mock.calls.map(([method]) => method)).not.toContain('chat.history');
  });

  it('does not send when the business owner refuses technical adoption', async () => {
    const f = fixture();
    await f.arm();
    f.adoptTechnicalRun.mockReturnValue(false);

    f.host.coordinator.observeSettled(terminal());
    await vi.waitFor(() => expect(f.unclaimed).toHaveBeenCalledExactlyOnceWith(terminal()));

    expect(f.agentCalls()).toHaveLength(0);
    expect(f.beginRun).not.toHaveBeenCalled();
    expect(f.rejected).toHaveBeenCalledWith(sessionId, expect.any(String), rootRunId);
    expect([...f.rows.values()].every(row => row.state === 'failed')).toBe(true);
  });

  it('keeps scheduling even when storing and delivering an intermediate display update fails', async () => {
    const f = fixture();
    await f.arm();
    f.setSessionRunAutomaticErrorRetry.mockImplementationOnce(() => { throw new Error('Database busy'); });
    broadcast.mockImplementationOnce(() => { throw new Error('Frame was disposed'); });
    f.onPresentation.mockImplementationOnce(() => { throw new Error('Observer was disconnected'); });

    expect(f.host.coordinator.observeSettled(terminal())).toBe(true);
    await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledOnce());
    expect(f.agentCalls()).toHaveLength(1);
    expect(f.rows.get(rootRunId)?.automaticErrorRetry?.disposition).toBe(AutomaticErrorRetryDisposition.Superseded);
  });

  it.each(['released', 'new native head', 'new active run', 'stopped'] as const)(
    'waits for the exact settled predecessor to release its native slot (%s)', async outcome => {
      const f = fixture(null);
      await f.arm();
      f.native.activeRunIds = [rootRunId];
      f.host.observeSettled(sessionId, { ...terminal(), observedFailureCode: REPLY_GENERATION_EXHAUSTED_CODE });
      await vi.waitFor(() => expect(f.request.mock.calls.filter(([method]) => method === 'sessions.describe')).toHaveLength(2));
      expect(f.beginSessionRun).not.toHaveBeenCalled();
      expect(f.agentCalls()).toHaveLength(0);

      f.native.activeRunIds = outcome === 'new active run' ? ['competing-run'] : [];
      if (outcome === 'new native head') f.native.lastRunId = 'competing-run';
      if (outcome === 'stopped') f.host.cancel(sessionId);

      if (outcome === 'released') {
        await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledOnce(), { timeout: 2_000 });
        expect(f.host.getPresentation(sessionId)?.attempt).toBe(1);
        expect(f.agentCalls()).toHaveLength(1);
        expect(f.beginSessionRun).toHaveBeenCalledOnce();
      } else {
        await vi.waitFor(() => expect(f.host.getPresentation(sessionId)?.phase).toBe(outcome === 'stopped'
          ? AutomaticErrorRetryPhase.Cancelled : AutomaticErrorRetryPhase.Failed), { timeout: 2_000 });
        expect(f.agentCalls()).toHaveLength(0);
        expect(f.beginSessionRun).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['current without Goal', 'current with Goal', 'newer native run'] as const)(
    'passes pre-start handoff proof only for the exact Goal-free native head (%s)', async state => {
      const f = fixture();
      await f.arm();
      if (state === 'current with Goal') Object.assign(f.native, { goal: { id: 'goal' } });
      if (state === 'newer native run') f.native.lastRunId = 'new-run';
      f.adoptTechnicalRun.mockReturnValue(state === 'current without Goal');

      f.host.coordinator.observeSettled(terminal());

      if (state === 'newer native run') {
        await vi.waitFor(() => expect(f.unclaimed).toHaveBeenCalledOnce());
        expect(f.adoptTechnicalRun).not.toHaveBeenCalled();
      } else {
        await vi.waitFor(() => expect(f.adoptTechnicalRun).toHaveBeenCalledExactlyOnceWith(
          sessionId, rootRunId, expect.any(String), nativeSessionId, state === 'current without Goal',
        ));
      }
      expect(f.agentCalls()).toHaveLength(state === 'current without Goal' ? 1 : 0);
    },
  );

  it('returns a structured preaccept rejection to the original native terminal without another send', async () => {
    const f = fixture();
    await f.arm();
    const normalRequest = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params) => method === 'agent'
      ? Promise.reject(Object.assign(new Error('native admission refused'), { gatewayCode: 'INVALID_REQUEST' }))
      : normalRequest(method, params));

    f.host.coordinator.observeSettled(terminal());
    await vi.waitFor(() => expect(f.unclaimed).toHaveBeenCalledOnce());

    expect(f.rejected).toHaveBeenCalledWith(sessionId, f.agentCalls()[0]![1]!.idempotencyKey, rootRunId);
    expect(f.unknown).not.toHaveBeenCalled();
    expect(f.host.coordinator.getPresentation(sessionId)).toMatchObject({ phase: AutomaticErrorRetryPhase.Failed, attempt: 1 });
    expect(f.claims.isCurrent(rootRunId, sessionId)).toBe(false);
    expect(f.agentCalls()).toHaveLength(1);
  });

  it.each([
    Object.assign(new Error('service unavailable after send'), { gatewayCode: 'UNAVAILABLE' }),
    Object.assign(new Error('request timeout after send'), { requestSent: true }),
  ])('keeps %s unknown and never resends the same predecessor', async error => {
    const f = fixture();
    await f.arm();
    const normalRequest = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params) => method === 'agent'
      ? Promise.reject(error) : normalRequest(method, params));

    f.host.coordinator.observeSettled(terminal());
    await vi.waitFor(() => expect(f.unknown).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(f.host.coordinator.getPresentation(sessionId)?.phase).toBe(AutomaticErrorRetryPhase.Unknown));
    f.host.coordinator.observeSettled(terminal());

    expect(f.rejected).not.toHaveBeenCalled();
    expect(f.unclaimed).not.toHaveBeenCalled();
    expect(f.claims.isCurrent(rootRunId, sessionId)).toBe(true);
    expect(f.agentCalls()).toHaveLength(1);
    expect(f.host.coordinator.getPresentation(sessionId)?.attempt).toBe(1);
  });

  it.each(['stop', 'workspace', 'client', 'generation', 'execution selection'] as const)(
    'does not send when %s changes during asynchronous permission preparation', async boundary => {
      const f = fixture();
      await f.arm();
      const preparation = deferred<void>();
      f.prepare.mockReturnValue(preparation.promise);
      f.host.coordinator.observeSettled(terminal());
      await vi.waitFor(() => expect(f.prepare).toHaveBeenCalledOnce());
      if (boundary === 'stop') f.host.cancel(sessionId);
      else if (boundary === 'workspace') f.session.cwd = 'E:/workspace/new-task';
      else if (boundary === 'client') f.replaceClient();
      else if (boundary === 'generation') f.nextGeneration();
      else Object.assign(f.session, { executionSelection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'sonnet' } } });
      preparation.resolve();
      await vi.waitFor(() => expect(f.rejected).toHaveBeenCalledOnce());

      expect(f.agentCalls()).toHaveLength(0);
      expect(f.beforeSuccessor).not.toHaveBeenCalled();
      expect(f.host.coordinator.getPresentation(sessionId)?.phase).toBe(AutomaticErrorRetryPhase.Cancelled);
    },
  );

  it.each(['toolsAllow', 'inheritedToolDeny'] as const)(
    'refuses a fresh delegated %s scope that appears after arming', async capability => {
      const f = fixture();
      await f.arm();
      Object.assign(f.native, { [capability]: ['exec'] });

      f.host.coordinator.observeSettled(terminal());
      await vi.waitFor(() => expect(f.unclaimed).toHaveBeenCalledExactlyOnceWith(terminal()));

      expect(f.agentCalls()).toHaveLength(0);
      expect(f.beforeSuccessor).not.toHaveBeenCalled();
      expect(f.beginRun).not.toHaveBeenCalled();
      expect(f.host.coordinator.getPresentation(sessionId)?.phase).toBe(AutomaticErrorRetryPhase.Failed);
    },
  );

  it.each(['client', 'generation', 'workspace'] as const)(
    'does not reopen ownership when an accepted ACK arrives after %s changes', async boundary => {
      const f = fixture();
      await f.arm();
      const ack = deferred<Record<string, unknown>>();
      const normalRequest = f.request.getMockImplementation()!;
      f.request.mockImplementation((method, params) => method === 'agent'
        ? ack.promise : normalRequest(method, params));
      f.host.coordinator.observeSettled(terminal());
      await vi.waitFor(() => expect(f.agentCalls()).toHaveLength(1));
      const retryRunId = f.agentCalls()[0]![1]!.idempotencyKey as string;
      if (boundary === 'client') f.replaceClient();
      else if (boundary === 'generation') f.nextGeneration();
      else f.session.cwd = 'E:/workspace/replacement';

      ack.resolve({ runId: retryRunId, status: 'accepted' });
      await vi.waitFor(() => expect(f.host.coordinator.getPresentation(sessionId)?.phase)
        .toBe(AutomaticErrorRetryPhase.Cancelled));

      expect(f.confirmed).not.toHaveBeenCalled();
      expect(f.unknown).not.toHaveBeenCalled();
      expect(f.rejected).not.toHaveBeenCalled();
      expect(f.unclaimed).not.toHaveBeenCalled();
      expect(f.beginRun).toHaveBeenCalledOnce();
      expect(f.rows.get(retryRunId)?.state).toBe('running');
      expect(f.claims.isCurrent(rootRunId, sessionId)).toBe(true);
      expect(f.agentCalls()).toHaveLength(1);
    },
  );

  it('preserves a real fast successor terminal that arrives before the native acknowledgement', async () => {
    const f = fixture();
    await f.arm();
    const ack = deferred<Record<string, unknown>>();
    const normalRequest = f.request.getMockImplementation()!;
    f.request.mockImplementation((method, params) => method === 'agent'
      ? ack.promise : normalRequest(method, params));
    f.host.coordinator.observeSettled(terminal());
    await vi.waitFor(() => expect(f.agentCalls()).toHaveLength(1));
    const retryRunId = f.agentCalls()[0]![1]!.idempotencyKey as string;
    f.finishSessionRun(f.rows.get(retryRunId)!.id, 'completed', 200);

    expect(f.host.coordinator.observeSettled(terminal(retryRunId, 'completed'))).toBe(false);
    ack.resolve({ runId: retryRunId, status: 'accepted' });
    await vi.waitFor(() => expect(f.confirmed).toHaveBeenCalledWith(sessionId, retryRunId));

    expect(f.host.coordinator.getPresentation(sessionId)?.phase).toBe(AutomaticErrorRetryPhase.Completed);
    expect(f.rows.get(retryRunId)?.state).toBe('completed');
    expect(f.beginSessionRun).toHaveBeenCalledOnce();
    expect(f.agentCalls()).toHaveLength(1);
    expect(f.claims.isCurrent(rootRunId, sessionId)).toBe(false);
  });
});
