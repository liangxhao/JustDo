import vm from 'node:vm';

import { type TSchema,Type } from 'typebox';
import { Value } from 'typebox/value';
import { expect, test, vi } from 'vitest';

const { transform, TARGETS } = require('../../../../scripts/patches/v2026.12.10/031-goal-continuation-admission.cjs').__testing;
const { functionRange } = require('../../../../scripts/patches/v2026.12.10/prepared-read-patch-shapes.js');
const {
  commitControllerGoalContinuation, describeGoalContinuation, goalContinuationReceipt,
  isRecoverableGoalFailure, projectGoalContinuationTerminal,
} = require('../../../../src/main/openclaw/runtime/native-support/goal-controller-continuation.mjs');

test('the existing agent validator admits valid Goal envelopes and preserves ordinary agent requests', () => {
  const nonEmpty = Type.String({ minLength: 1 });
  const properties = {
    message: nonEmpty, idempotencyKey: nonEmpty, sessionKey: Type.Optional(Type.String()),
    expectedExistingSessionId: Type.Optional(nonEmpty),
    expectedExistingSessionLifecycleRevision: Type.Optional(Type.Union([nonEmpty, Type.Null()])),
    suppressPromptPersistence: Type.Optional(Type.Boolean()), modelRun: Type.Optional(Type.Boolean()),
    lane: Type.Optional(Type.String()),
  };
  const closedObject = (fields: Record<string, TSchema>) => Type.Object(fields, { additionalProperties: false });
  const baseSchema = closedObject(properties);
  const owner = `
const AgentParamsSchema=closedObject({...baseProperties,});
const validateAgentParams=/* @__PURE__ */ createProtocolValidator(AgentParamsSchema,isAgentParams);
`;
  const patched = transform(owner, 'schema', TARGETS.schema);
  const validate = vm.runInNewContext(`${patched}\nvalidateAgentParams`, {
    Type, Value, closedObject, baseProperties: properties, NonEmptyString: nonEmpty,
    isAgentParams: (value: unknown) => Value.Check(baseSchema, value),
    createProtocolValidator: (_schema: TSchema, check: (value: unknown) => boolean, precheck: (value: unknown) => unknown) =>
      (value: unknown) => !precheck(value) && check(value),
  });
  const ordinary = { message: 'A question', idempotencyKey: 'ordinary-run' };
  const request = {
    ...ordinary, sessionKey: 'agent:main:justdo:session',
    expectedExistingSessionId: 'physical-session', expectedExistingSessionLifecycleRevision: 'incarnation',
    suppressPromptPersistence: true,
    goalContinuation: { goalId: 'goal', predecessorRunId: 'predecessor', automatic: true, maxAutomaticContinuations: 0 },
  };

  expect(validate(ordinary)).toBe(true);
  expect(validate(request)).toBe(true);
  expect(validate({ ...request, goalContinuation: { ...request.goalContinuation, maxAutomaticContinuations: 1000 } })).toBe(true);
  for (const invalid of [
    { ...ordinary, unrecognized: true },
    { ...request, sessionKey: undefined },
    { ...request, expectedExistingSessionId: ' ' },
    { ...request, expectedExistingSessionLifecycleRevision: null },
    { ...request, suppressPromptPersistence: false },
    { ...request, modelRun: true },
    { ...request, lane: 'subagent' },
    { ...request, goalContinuation: { ...request.goalContinuation, automatic: false } },
    { ...request, goalContinuation: { ...request.goalContinuation, maxAutomaticContinuations: 1001 } },
    { ...request, goalContinuation: { ...request.goalContinuation, unrecognized: true } },
  ]) expect(validate(invalid)).toBe(false);
});

test('Goal handoff checks the exact requester bucket and retains pending live transfers', () => {
  const sessionKey = 'agent:main:justdo:session';
  const unrelatedKey = 'agent:main:justdo:unrelated';
  const requester = { requesterSessionKey: sessionKey, expectsCompletionMessage: true, agentId: 'main' };
  const pendingTransfer = { ...requester, runId: 'transfer' };
  const requesterRuns = new Map([
    [sessionKey, [{ ...requester, runId: 'durable', delivery: { status: 'pending' } }]],
    [unrelatedKey, [{ ...requester, requesterSessionKey: unrelatedKey, runId: 'unrelated', delivery: { status: 'pending' } }]],
  ]);
  const runtimeRuns = new Map([[pendingTransfer.runId, pendingTransfer]]);
  const patched = transform('function retireSupersededSubagentRun(e,t,n){}', 'registry', TARGETS.registry);
  const hasHandoff = vm.runInNewContext(`(${functionRange(patched, 'hasGoalControllerHandoff').text})`, {
    getSubagentRunsForRequesterSession: (key: string) => requesterRuns.get(key) ?? [],
    listUnsettledRequesterChildrenInRuns: () => [],
    resolveRecordedRequester: (entry: typeof requester) => entry.agentId,
    isRequesterCompletionCohortCurrent: () => true,
    getLatestLiveSubagentRunByChildSessionKey: vi.fn(),
    hasPendingRequesterSettlement: () => false,
    getSubagentRunRuntimeKey: (entry: typeof pendingTransfer) => entry.runId,
    subagentLifecycleController: { runtimeRuns, pendingRequesterTransfers: new Set([pendingTransfer.runId]) },
  });

  expect(hasHandoff(sessionKey, 'main')).toBe(true);
  expect(hasHandoff(sessionKey, 'other-agent')).toBe(false);
  runtimeRuns.clear();
  expect(hasHandoff(sessionKey, 'main')).toBe(true);
  requesterRuns.delete(sessionKey);
  expect(hasHandoff(sessionKey, 'main')).toBe(false);
  expect(hasHandoff(unrelatedKey, 'main')).toBe(true);
});

test('Goal description retains exact receipts and uses the native Goal for the current count', () => {
  const identity = { sessionId: 'physical-session', lifecycleRevision: 'incarnation' };
  const acceptance = {
    runId: 'successor', goalId: 'goal', predecessorRunId: 'predecessor', continuationTurns: 2, acceptedAt: 100,
  };
  const predecessor = {
    ...identity, runId: 'predecessor', executionRunId: 'execution', goalId: 'goal', executionSettled: true,
  };
  expect(describeGoalContinuation({
    ...identity, goal: { id: 'goal', continuationTurns: 2 },
    goalContinuationTerminal: predecessor, goalContinuationAccepted: { ...acceptance, ...identity },
  })).toEqual({ predecessor, lastAccepted: acceptance });
});

const nativeTerminal = `
function projectSessionLifecyclePatch(e,t) {
  const m = {...t.patch}, r = t.providerReview;
  const {event} = t;
  const n = event.data.phase, u = event.runId, d = t.clientRunId, h = event.ts, g = m.status === 'killed';
  if(r&&Object.keys(m).length>0)m.providerReview=r.review;
  if((m.status===\`failed\`||m.status===\`timeout\`||g)&&e.goal?.status===\`active\`&&e.goal.updatedAt<=h)m.goal=buildUpdatedSessionGoalStatus(e,{status:\`paused\`,note:g?\`Paused after an interruption. Resume to continue.\`:\`Paused after an error. \${m.lastRunError??(m.status===\`timeout\`?\`Run timed out.\`:\`Run failed.\`)}\`},h);
  return m;
}
`;

test.each([
  { name: 'provider failure', data: { errorObservation: { failoverReason: 'server_error' } }, status: 'failed', retry: true },
  { name: 'framework failure without provider classification', data: {}, status: 'failed', retry: true },
  { name: 'whole-run timeout', data: { phase: 'end', stopReason: 'timeout', aborted: true }, status: 'timeout', retry: true },
  { name: 'provider authentication failure', data: { errorObservation: { failoverReason: 'auth_permanent' } }, status: 'failed', retry: false },
  { name: 'provider rejected the request format', data: { errorObservation: { failoverReason: 'format' } }, status: 'failed', retry: false },
  { name: 'authority revoked during timeout', data: { stopReason: 'auth-revoked', aborted: true }, status: 'timeout', retry: false },
  { name: 'provider access denied during timeout', data: { errorObservation: { failoverReason: 'unknown', httpStatus: 403 } }, status: 'timeout', retry: false },
  { name: 'native replay declared invalid', data: { replayInvalid: true }, status: 'failed', retry: false },
  { name: 'user Stop', data: { stopReason: 'rpc', aborted: true }, status: 'killed', retry: false },
  { name: 'attempt failure without settlement', data: { executionSettled: false }, status: 'failed', retry: false },
  { name: 'admission without execution', data: { executionStarted: false }, status: 'failed', retry: false },
])('persists the Goal and exact retry receipt together after $name', ({ data, status, retry }) => {
  const patched = transform(nativeTerminal, 'terminal', TARGETS.terminal);
  const project = vm.runInNewContext(`(${functionRange(patched, 'projectSessionLifecyclePatch').text})`, {
    projectGoalContinuationTerminal,
    isRecoverableGoalFailure,
    buildUpdatedSessionGoalStatus: (_entry: object, goal: object) => goal,
  });

  const patch = project({
    sessionId: 'physical-session', lifecycleRevision: 'incarnation',
    goal: { id: 'goal', status: 'active', updatedAt: 100 },
  }, {
    canonicalKey: 'agent:main:justdo:session', currentLifecycleGeneration: 'generation',
    event: {
      sessionId: 'physical-session', runId: 'native-run', lifecycleGeneration: 'generation', ts: 150,
      data: { phase: 'error', stopReason: 'error', executionSettled: true, ...data },
    },
    clientRunId: 'predecessor', patch: { status, lastRunId: 'predecessor' },
  });

  expect(patch.status).toBe(status);
  if (retry) {
    expect(patch.goal).toBeUndefined();
    expect(patch.goalContinuationTerminal).toMatchObject({
      runId: 'predecessor', executionRunId: 'native-run', goalId: 'goal',
      sessionId: 'physical-session', lifecycleRevision: 'incarnation', retryableFailure: true,
    });
  } else {
    expect(patch.goal).toMatchObject({ status: 'paused' });
    expect(patch.goalContinuationTerminal?.retryableFailure).toBeUndefined();
  }
});

const nativeTurn = `
function prepareSessionInput(e,f) { return {freshEntry:e,initialEntry:f,}; }
function buildAgentSessionPatch(e,p,u,D,A) { const M=p&&u&&!D&&A===e.freshEntry?.sessionId; }
async function prepareAgentRunDispatch(e) {
  const T = undefined, u = 'store-path', m = e.admission, h = e.activeRunAbort;
  const W = { runId: e.runId, acceptedAt: 100 };
  const O = error => error;
  let E, R, f;
  const assertInputOwnerCurrent = e.assertInputOwnerCurrent;
  const H={...e,lifecycleStorePath:u,assertInputCurrent:assertInputOwnerCurrent,entry:h.entry};
  const n = undefined;
  let S;
  S=await retainAgentTurnOperatorRun({...H,systemTurn:n});
  T?.markAccepted(e.runId);e.markAgentRunAccepted(true);E=void 0;setGatewayDedupeEntries({dedupe:e.context.dedupe,keys:e.agentDedupeKeys,entry:{ts:Date.now(),ok:true,payload:{...W,controlUiVisible:r,dedupeKeys:e.agentDedupeKeys,ownerConnId:e.ownerConnId,ownerDeviceId:e.ownerDeviceId}}});R=void 0;f=false;e.io.emitAcceptance([true,W,void 0],{runId:e.runId});S.armCancellation();
}
`;

test.each(['live', 'revoked-before-write', 'revoked-at-worker-grant', 'write-not-confirmed'] as const)(
  'conditional Goal ingress with %s native operator authority',
  async state => {
    const operator = new AbortController();
    const source = new AbortController();
    const revocation = new Error('operator grant revoked');
    if (state === 'revoked-before-write') operator.abort(revocation);
    const current = {
      sessionId: 'physical-session', lifecycleRevision: 'incarnation', lastRunId: 'predecessor',
      goal: { id: 'goal', status: 'active', continuationTurns: 0 },
      goalContinuationTerminal: {
        runId: 'predecessor', goalId: 'goal', sessionId: 'physical-session',
        lifecycleRevision: 'incarnation', executionSettled: true,
      },
    };
    const commit = vi.fn();
    const patchEntry = vi.fn(async (
      _target: unknown,
      update: (entry: typeof current) => object,
      write: {
        workerGuard: { assertCurrent: () => void; assertMutationAllowed: () => void };
        onCommitted: (entry: object) => void;
      },
    ) => {
      write.workerGuard.assertCurrent();
      const patch = update(current);
      if (state === 'revoked-at-worker-grant') operator.abort(revocation);
      write.workerGuard.assertMutationAllowed();
      if (state === 'write-not-confirmed') return;
      commit(patch);
      write.onCommitted({ ...current, ...patch });
    });
    const goalControllerOwners = {
      competingWork: () => false,
      queuedWork: () => false,
      hasHandoff: () => false,
      prepareHandoff: async () => undefined,
      withSource: (_input: unknown, run: () => unknown) => run(),
      patchEntry,
    };
    const emitAcceptance = vi.fn();
    const assertInputOwnerCurrent = vi.fn();
    const assertGatewayWorkAdmissionAllowed = vi.fn();
    const armCancellation = vi.fn();
    const patched = transform(nativeTurn, 'turn', TARGETS.turn);
    const dispatch = vm.runInNewContext(
      `(async ${functionRange(patched, 'prepareAgentRunDispatch').text})`,
      {
        commitControllerGoalContinuation, goalContinuationReceipt, goalControllerOwners,
        retainAgentTurnOperatorRun: async () => ({
          authority: Object.freeze({ signal: operator.signal }),
          armCancellation,
        }),
        setGatewayDedupeEntries: vi.fn(),
        SessionMutationAuthorizationChangedError: class extends Error {},
        r: false,
      },
    );

    const successor = dispatch({
      runId: 'successor',
      resolvedSessionKey: 'agent:main:goal-session',
      activeSessionAgentId: 'main',
      lifecycleGeneration: 'generation',
      request: {
        idempotencyKey: 'successor',
        expectedExistingSessionId: current.sessionId,
        expectedExistingSessionLifecycleRevision: current.lifecycleRevision,
        goalContinuation: { goalId: 'goal', predecessorRunId: 'predecessor', maxAutomaticContinuations: 2 },
      },
      admission: { isActive: () => true, run: (body: () => unknown) => body() },
      activeRunAbort: { entry: { input: {} }, controller: source },
      getAdmittedSessionId: () => current.sessionId,
      assertInputOwnerCurrent,
      assertGatewayWorkAdmissionAllowed,
      markAgentRunAccepted: vi.fn(),
      context: {},
      io: { emitAcceptance },
    });

    if (state === 'live') {
      await expect(successor).resolves.toBeUndefined();
      expect(commit).toHaveBeenCalledWith(expect.objectContaining({
        goal: expect.objectContaining({ continuationTurns: 1 }),
        goalContinuationAccepted: expect.objectContaining({ runId: 'successor', predecessorRunId: 'predecessor' }),
      }));
      expect(emitAcceptance).toHaveBeenCalledOnce();
      expect(armCancellation).toHaveBeenCalledOnce();
    } else {
      if (state === 'write-not-confirmed') {
        await expect(successor).rejects.toThrow('Goal continuation commit was not confirmed');
      } else {
        await expect(successor).rejects.toBe(revocation);
      }
      expect(commit).not.toHaveBeenCalled();
      expect(emitAcceptance).not.toHaveBeenCalled();
      expect(armCancellation).not.toHaveBeenCalled();
    }
    expect(patchEntry).toHaveBeenCalledTimes(state === 'revoked-before-write' ? 0 : 1);
    expect(assertInputOwnerCurrent).toHaveBeenCalled();
    expect(assertGatewayWorkAdmissionAllowed).toHaveBeenCalled();
  },
);
