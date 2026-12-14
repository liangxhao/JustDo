/** Conditional Goal ingress under the native session controller and SQLite writer. */
export function projectGoalContinuationTerminal(entry, lifecycle, phase, runId) {
  if (phase === 'start') return { goalContinuationTerminal: undefined };
  const event = lifecycle.event;
  if (
    !entry.goal || !runId || !event.runId || event.data?.executionSettled !== true ||
    event.data.executionStarted === false || event.sessionId !== entry.sessionId ||
    !event.lifecycleGeneration ||
    event.lifecycleGeneration !== lifecycle.currentLifecycleGeneration ||
    (phase !== 'end' && phase !== 'error')
  ) return {};
  return {
    goalContinuationTerminal: {
      runId,
      executionRunId: event.runId,
      goalId: entry.goal.id,
      sessionId: entry.sessionId,
      lifecycleRevision: entry.lifecycleRevision,
      lifecycleGeneration: event.lifecycleGeneration,
      executionSettled: true,
      yielded: event.data?.yielded === true,
      phase,
    },
  };
}

export function usesConditionalGoalContinuation(sessionKey) {
  return /^agent:[^:]+:justdo:[^:]+$/i.test(sessionKey.trim());
}

export function isRecoverableGoalFailure(sessionKey, event, patch) {
  const predecessor = patch.goalContinuationTerminal;
  const data = event.data;
  if ((patch.status !== 'failed' && patch.status !== 'timeout') ||
      !predecessor || predecessor.runId !== patch.lastRunId || !predecessor.lifecycleRevision ||
      data.yielded === true || data.replayInvalid === true || !usesConditionalGoalContinuation(sessionKey)) return false;

  // A timeout can carry the abort flag that stopped execution. A caller stop
  // or ownership change still ends pursuit, even if timeout details coexist.
  if (['rpc', 'stop', 'aborted', 'auth-revoked', 'restart', 'superseded'].includes(data.stopReason)) return false;

  const observation = data.errorObservation;
  const reason = observation?.failoverReason;
  if (['auth', 'auth_permanent', 'billing', 'format', 'model_not_found', 'session_expired', 'tls_certificate'].includes(reason)) return false;
  const kind = observation?.providerRuntimeFailureKind;
  if (['auth_scope', 'auth_invalid_token', 'auth_html', 'sandbox_blocked', 'replay_invalid'].includes(kind)) return false;
  const code = observation?.providerErrorCode;
  if (['model_request_policy_denied', 'harness_update_required', 'tool_repeat_limit'].includes(code)) return false;
  if ([401, 403].includes(observation?.httpStatus)) return false;
  return patch.status === 'timeout' || (predecessor.phase === 'error' && data.aborted !== true);
}

export function goalContinuationReceipt(receipt) {
  return {
    goalId: receipt.goalId,
    predecessorRunId: receipt.predecessorRunId,
    continuationTurns: receipt.continuationTurns,
    acceptedAt: receipt.acceptedAt,
  };
}

export function describeGoalContinuation(entry) {
  if (!entry.goal) return undefined;
  const predecessor = entry.goalContinuationTerminal;
  const receipt = entry.goalContinuationAccepted;
  const belongsToGoal = value => value?.goalId === entry.goal.id &&
    value.sessionId === entry.sessionId && value.lifecycleRevision === entry.lifecycleRevision;
  return {
    ...(belongsToGoal(predecessor) ? { predecessor: { ...predecessor } } : {}),
    ...(belongsToGoal(receipt) ? { lastAccepted: { runId: receipt.runId, ...goalContinuationReceipt(receipt) } } : {}),
  };
}

export async function commitControllerGoalContinuation(params, native, accepted, publish) {
  const { request, admission, sourceInput, goalSignal: signal, lifecycleStorePath, activeSessionAgentId: agentId } = params;
  if (!admission || !sourceInput || !lifecycleStorePath)
    throw new Error('Goal continuation has no native session admission.');
  const condition = request.goalContinuation;
  const sessionKey = params.resolvedSessionKey;
  const sessionId = params.getAdmittedSessionId();
  const identities = [sessionKey, sessionId];
  const deferred = reason => {
    throw native.admissionError({
      code: 'INVALID_REQUEST',
      message: `Goal continuation deferred: ${reason}`,
      details: { code: 'GOAL_CONTINUATION_DEFERRED', reason },
    });
  };
  const assertOwner = () => {
    params.assertGoalOwnerCurrent();
    if (!admission.isActive())
      throw new Error('Goal continuation admission has retired.');
    signal.throwIfAborted();
  };
  const assertUnblocked = () => {
    if (native.competingWork(lifecycleStorePath, identities, agentId)) deferred('main-running');
    if (native.queuedWork(lifecycleStorePath, identities, agentId)) deferred('queued-input');
    if (native.hasHandoff(sessionKey, agentId)) deferred('native-handoff');
  };
  let replayed;
  let committed;
  await native.prepareHandoff();
  return await native.withSource(sourceInput, () => admission.run(async () => {
    assertOwner();
    await native.patchEntry(
      { agentId, storePath: lifecycleStorePath, target: { canonicalKey: sessionKey, storeKeys: [sessionKey] } },
      current => {
        assertOwner();
        if (
          current.sessionId !== sessionId || sessionId !== request.expectedExistingSessionId ||
          current.lifecycleRevision !== request.expectedExistingSessionLifecycleRevision
        ) deferred('stale-predecessor');
        const receipt = current.goalContinuationAccepted;
        if (receipt?.runId === request.idempotencyKey && receipt.sessionId === sessionId &&
          receipt.lifecycleRevision === current.lifecycleRevision) {
          if (receipt.goalId !== condition.goalId || receipt.predecessorRunId !== condition.predecessorRunId)
            deferred('stale-predecessor');
          replayed = receipt;
          return null;
        }
        assertUnblocked();
        if (current.goal?.id !== condition.goalId || current.goal.status !== 'active') deferred('goal-inactive');
        if (receipt?.goalId === condition.goalId && receipt.predecessorRunId === condition.predecessorRunId)
          deferred('stale-predecessor');
        const predecessor = current.goalContinuationTerminal;
        if (
          predecessor?.executionSettled !== true || predecessor.goalId !== condition.goalId ||
          predecessor.sessionId !== sessionId || predecessor.lifecycleRevision !== current.lifecycleRevision
        ) deferred('predecessor-unconfirmed');
        if (predecessor.runId !== condition.predecessorRunId) deferred('stale-predecessor');
        const ownsPredecessor = runId => runId === predecessor.runId || runId === predecessor.executionRunId;
        if (
          (current.lifecycleRunId && !ownsPredecessor(current.lifecycleRunId)) ||
          (current.activeWriterRunId && !ownsPredecessor(current.activeWriterRunId))
        ) deferred('native-handoff');
        if (current.lastRunId !== predecessor.runId &&
          !(predecessor.yielded === true && current.lifecycleRunId && ownsPredecessor(current.lifecycleRunId)))
          deferred('stale-predecessor');
        if (current.goal.continuationTurns >= condition.maxAutomaticContinuations) deferred('limit-reached');
        const continuationTurns = current.goal.continuationTurns + 1;
        return {
          goal: { ...current.goal, continuationTurns },
          goalContinuationAccepted: {
            runId: params.runId, sessionKey, agentId, sessionId,
            lifecycleRevision: current.lifecycleRevision,
            goalId: condition.goalId, predecessorRunId: condition.predecessorRunId,
            continuationTurns, acceptedAt: accepted.acceptedAt,
          },
        };
      },
      {
        signal,
        workerGuard: {
          assertCurrent: assertOwner,
          assertMutationAllowed() {
            assertOwner();
            assertUnblocked();
          },
        },
        onCommitted: current => {
          committed = current.goalContinuationAccepted;
          if (committed?.runId !== params.runId || committed.sessionId !== sessionId ||
            committed.lifecycleRevision !== request.expectedExistingSessionLifecycleRevision)
            throw new Error('Goal continuation commit identity changed.');
          accepted.goalContinuation = goalContinuationReceipt(committed);
          publish();
        },
      },
    );
    if (!committed && !replayed) throw new Error('Goal continuation commit was not confirmed.');
    return replayed;
  }));
}
