import {
  AutomaticErrorRetryDisposition as Disposition,
  AutomaticErrorRetryPhase as Phase,
  type AutomaticErrorRetryPresentation,
  type AutomaticErrorRetryPresentedRun,
} from '@shared/cowork/automaticErrorRetry';
import type { SessionRunTiming } from '@shared/cowork/sessionRun';
import { isKnownAutomaticRetryFailureCopy } from '@shared/openclaw/automaticErrorRetryDisplay';
import { normalizeMessageSessionKey } from '@shared/openclaw/messageDomain';

import type { AssistantTurn, TurnItem } from '../model/chat-transcript-state';
import type { ActiveTurnTimelineItem, WaitingTimelineItem } from '../model/timeline/project-turn-items';
import { normalizeRunRetryAttempt } from '../model/turn/run-activity';

export { isRetryFailureMessage, projectRetryFailureMessages, retryMessageRunId } from '@shared/openclaw/automaticErrorRetryDisplay';

export function isFinalRetryTiming(timing: SessionRunTiming): boolean {
  // The aggregate product state can still be running after the exact native
  // run settled and Main finalized its retry policy.
  return Boolean(timing.executionTiming) && timing.automaticErrorRetry?.disposition === Disposition.Final;
}

export function hasExactFinalRetryTiming(
  sessionId: string,
  run: AutomaticErrorRetryPresentedRun,
  timings: readonly SessionRunTiming[],
): boolean {
  return timings.some(timing => {
    const retry = timing.automaticErrorRetry;
    return timing.sessionId === sessionId && (timing.rootRunId ?? timing.clientTurnId) === run.runId &&
      isFinalRetryTiming(timing) && retry?.chainId === run.chainId &&
      retry.nativeSessionId === run.nativeSessionId && retry.lifecycleRevision === run.lifecycleRevision &&
      normalizeMessageSessionKey(retry.sessionKey) === normalizeMessageSessionKey(run.sessionKey);
  });
}

export function isRetryFailurePreview(item: TurnItem): boolean {
  return item.type === 'content' && item.preambleItemId === undefined && item.assistantTextScopeId === undefined &&
    isKnownAutomaticRetryFailureCopy(item.text);
}

export function isRetryFailureTurn(turn: AssistantTurn): boolean {
  return turn.status === 'error' || (turn.status === 'running' &&
    turn.items.some(item => item.runId === turn.runId && isRetryFailurePreview(item)));
}

export function projectRetryFailureTurn(turn: AssistantTurn | null, hiddenRunIds: ReadonlySet<string>): AssistantTurn | null {
  if (!turn || !hiddenRunIds.has(turn.runId)) return turn;
  if (turn.status === 'running') {
    const items = turn.items.filter(item => item.runId !== turn.runId || !isRetryFailurePreview(item));
    return items.length === turn.items.length ? turn : { ...turn, items };
  }
  if (turn.status !== 'error') return turn;
  const errors = new Set(turn.items.flatMap(item =>
    item.type === 'terminal' && item.status === 'error' ? [item.message.trim()] : [],
  ));
  return { ...turn, items: turn.items.filter(item =>
    !(item.type === 'terminal' && item.status === 'error') &&
    !(item.type === 'content' && item.runId === turn.runId &&
      (isRetryFailurePreview(item) || errors.has(item.text.trim()))),
  ) };
}

export function projectRetryWaitingItem(
  presentation: AutomaticErrorRetryPresentation | undefined,
  turn: AssistantTurn | null,
  timeline: readonly ActiveTurnTimelineItem[],
  checkingFailure: boolean,
): WaitingTimelineItem | undefined {
  const key = `waiting:${turn?.runId ?? 'pending-turn'}`;
  const checking: WaitingTimelineItem = { kind: 'waiting', key, labelKey: 'coworkErrorRetryChecking' };
  const heldFailure = checkingFailure ? checking : undefined;
  if (!presentation) return heldFailure;
  const waiting = timeline.find(item => item.kind === 'waiting');
  const activity = waiting?.activity;
  const liveRunId = turn?.status === 'running' ? turn.runId : activity?.runId;
  if (liveRunId && !presentation.runs.some(run => run.runId === liveRunId)) return heldFailure;

  const launching = presentation.phase === Phase.Preparing || presentation.phase === Phase.Running;
  if (launching || presentation.phase === Phase.Unknown) {
    const successorId = presentation.runs[presentation.runs.length - 1]?.runId;
    const terminal = launching && turn && turn.runId === successorId && turn.status !== 'running';
    const hasNativeProgress = activity && activity.runId === successorId && activity.stage !== 'starting';
    const hasExecutionStart = liveRunId === successorId && waiting?.executionStartedAt != null;
    if (terminal || hasNativeProgress || hasExecutionStart) return heldFailure;
  }

  const retryAt = presentation.phase === Phase.Checking && Number.isSafeInteger(presentation.retryAt)
    ? presentation.retryAt : undefined;
  if (!launching && retryAt === undefined) return checking;
  const retryAttempt = normalizeRunRetryAttempt(presentation.attempt + (retryAt === undefined ? 0 : 1));
  return retryAttempt !== undefined ? {
    kind: 'waiting', key, stage: 'retrying',
    ...(retryAt === undefined ? { labelKey: 'coworkErrorRetryPreparing' } : {}),
    retry: { retryAttempt, retryAt },
  } : checking;
}
