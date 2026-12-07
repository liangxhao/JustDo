export const RUN_STALL_NOTICE_MS = 20_000;
export const RUN_SLOW_NOTICE_MS = 60_000;
export const RUN_LONG_NOTICE_MS = 240_000;
export const RUN_PROBE_INTERVAL_MS = 15_000;
export const RUN_CONFIRMATION_FRESH_MS = RUN_PROBE_INTERVAL_MS * 2;

export type ChatTransportStatus = 'connecting' | 'disconnected' | 'connected' | 'reconnecting';

export type RunProgressStage =
  | 'starting'
  | 'queued'
  | 'preparing'
  | 'preparing-workspace'
  | 'starting-model'
  | 'memory-flushing'
  | 'receiving-model'
  | 'generating-tool-input'
  | 'preparing-tool'
  | 'compacting'
  | 'waiting-model'
  | 'waiting-continuation'
  | 'thinking'
  | 'responding'
  | 'running-tool'
  | 'retrying';

export type RunProgressDetail =
  | {
      kind: 'tool-input';
      toolCallId: string;
      name: string;
      receivedChars: number;
      complete: boolean;
    }
  | { kind: 'model-stream'; receivedChars: number }
  | { kind: 'model-activity' }
  | { kind: 'tool'; toolCallId: string; name: string; outputChars?: number; summary?: string };

export interface RunContinuation {
  toolCallId: string;
  waitingForSubtasks: boolean;
}

export interface RunActivityOptions {
  modelActivity?: boolean;
  yielded?: true;
  continuation?: RunContinuation;
  provider?: string;
  model?: string;
  retryAttempt?: unknown;
  retryDelayMs?: number;
  progress?: RunProgressDetail;
  at?: number;
}

export interface RunActivity {
  runId: string;
  stage: RunProgressStage;
  startedAt: number;
  stageChangedAt: number;
  lastAgentEventAt: number;
  lastModelActivityAt: number | null;
  hasRunningTool: boolean;
  yielded?: true;
  continuation?: RunContinuation;
  provider?: string;
  model?: string;
  retryAttempt?: number;
  retryAt?: number;
  progress?: RunProgressDetail;
  activeRunConfirmedAt: number | null;
  probeState: 'idle' | 'checking' | 'active' | 'inactive' | 'failed';
}

export type RunRetryProgress = Pick<RunActivity, 'retryAttempt' | 'retryAt'>;

export function createRunActivity(runId: string, startedAt: number): RunActivity {
  return {
    runId,
    stage: 'starting',
    startedAt,
    stageChangedAt: startedAt,
    lastAgentEventAt: startedAt,
    lastModelActivityAt: null,
    hasRunningTool: false,
    activeRunConfirmedAt: null,
    probeState: 'idle',
  };
}

export type WaitingStatusProjection = {
  tone: 'neutral' | 'warning';
} & (
  | { kind: 'waiting-model' | 'response-paused' | 'slow-active' | 'long-wait'; quietStartedAt: number }
  | { kind: 'disconnected' | 'reconnecting' | 'probe-failed' | 'outcome-unconfirmed'; quietStartedAt?: never }
);

export type WaitingStatusKind = WaitingStatusProjection['kind'];

export function isUnconfirmedWaitingStatus(status: WaitingStatusProjection | null | undefined): boolean {
  return status != null && status.quietStartedAt === undefined;
}

export function normalizeRunRetryAttempt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Shared display projection for the selected run and its in-memory background view. */
export function advanceRunActivity(
  activity: RunActivity,
  stage: RunProgressStage,
  options: RunActivityOptions,
  hasRunningTool: boolean,
): RunActivity {
  const next = { ...activity };
  const at = options.at ?? Date.now();
  const genericModelActivity =
    stage === 'receiving-model' && options.progress?.kind === 'model-activity';
  const preserveDetailedProgress =
    genericModelActivity &&
    ['thinking', 'responding', 'generating-tool-input', 'preparing-tool', 'running-tool'].includes(
      activity.stage,
    );
  // A content-free heartbeat must not replace a more specific visible model stage.
  if (
    stage === 'receiving-model' &&
    (preserveDetailedProgress || activity.stage === 'thinking' || activity.stage === 'responding')
  ) {
    stage = activity.stage;
  }
  const stageChanged = activity.stage !== stage;
  if (stageChanged) {
    next.stage = stage;
    next.stageChangedAt = at;
    delete next.progress;
  }
  if (options.progress && (!genericModelActivity || !next.progress)) {
    next.progress = options.progress;
  }
  next.lastAgentEventAt = at;
  next.hasRunningTool = hasRunningTool;
  if (options.yielded) next.yielded = true;
  else if (stage !== 'waiting-continuation') delete next.yielded;
  if (stage !== 'waiting-continuation') delete next.continuation;
  else if (options.continuation) next.continuation = options.continuation;
  else if (options.yielded && !activity.yielded) delete next.continuation;
  if (options.provider) next.provider = options.provider;
  if (options.model) next.model = options.model;
  delete next.retryAttempt;
  delete next.retryAt;
  if (stage === 'retrying') {
    const retryAttempt = normalizeRunRetryAttempt(options.retryAttempt);
    if (retryAttempt !== undefined) next.retryAttempt = retryAttempt;
    if (options.retryDelayMs !== undefined) next.retryAt = at + options.retryDelayMs;
  }
  if (options.modelActivity) next.lastModelActivityAt = at;
  if (options.modelActivity || stageChanged) {
    next.probeState = 'idle';
    next.activeRunConfirmedAt = null;
  }
  return next;
}

/** Presentation of an admitted pause can outlive the chat delivery owner. */
export function retainYieldedActivity(
  activity: RunActivity | null,
  runId: string | null,
  yielded?: true,
  continuation?: RunContinuation,
): RunActivity | null {
  if (!runId) return null;
  const current = activity?.runId === runId ? activity : null;
  if (current?.yielded) return current;
  return yielded
    ? advanceRunActivity(
        current ?? createRunActivity(runId, Date.now()), 'waiting-continuation', { yielded, continuation }, false,
      )
    : null;
}

export function projectWaitingStatus(params: {
  activity: RunActivity | null;
  transportStatus: ChatTransportStatus;
  quietStartedAfter?: number;
  now?: number;
}): WaitingStatusProjection | null {
  const { activity, transportStatus } = params;
  // Initial preparation and the first handshake do not establish transport loss
  // or model silence. Keep the ordinary activity stage until connection evidence.
  if (!activity || transportStatus === 'connecting') return null;
  if (transportStatus === 'reconnecting') {
    return { kind: 'reconnecting', tone: 'warning' };
  }
  if (transportStatus === 'disconnected') {
    return { kind: 'disconnected', tone: 'warning' };
  }
  if (activity.probeState === 'inactive') {
    return { kind: 'outcome-unconfirmed', tone: 'neutral' };
  }
  // A running tool is observable work, not evidence that the model is stalled.
  // Resume model-wait notices only after the last running tool settles.
  if (activity.hasRunningTool) return null;
  // Preserve the native stages that have their own progress.
  if (
    ['queued', 'preparing-workspace', 'memory-flushing', 'compacting', 'waiting-continuation', 'retrying'].includes(
      activity.stage,
    )
  )
    return null;
  const now = params.now ?? Date.now();
  const quietSince = Math.max(
    activity.lastModelActivityAt ?? activity.startedAt,
    activity.stageChangedAt,
    params.quietStartedAfter ?? 0,
  );
  const quietMs = Math.max(0, now - quietSince);
  const confirmationFresh =
    activity.activeRunConfirmedAt !== null &&
    now - activity.activeRunConfirmedAt <= RUN_CONFIRMATION_FRESH_MS;
  if (quietMs < RUN_STALL_NOTICE_MS) return null;
  if (activity.probeState === 'failed') {
    return { kind: 'probe-failed', tone: 'neutral' };
  }
  if (activity.stage === 'preparing') return null;
  if (quietMs >= RUN_LONG_NOTICE_MS && confirmationFresh) {
    return { kind: 'long-wait', tone: 'warning', quietStartedAt: quietSince };
  }
  if (quietMs >= RUN_SLOW_NOTICE_MS && confirmationFresh) {
    return { kind: 'slow-active', tone: 'neutral', quietStartedAt: quietSince };
  }
  return {
    kind: activity.stage === 'responding' ? 'response-paused' : 'waiting-model',
    tone: 'neutral',
    quietStartedAt: quietSince,
  };
}
