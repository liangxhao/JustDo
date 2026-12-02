import type { AssistantTurn, ToolItem } from '../chat-transcript-state';
import { hasToolResultPayload, isSessionsYieldTool, isSubtaskYield, isWaitingSessionsYield } from '../tools/tool-lifecycle';
import type { RunActivity, RunActivityOptions, RunContinuation, RunProgressStage } from './run-activity';

export const RUN_STREAM_PROGRESS_ITEM_ID = 'run-stream-progress';
export const RUN_REQUEST_ACTIVITY_ITEM_ID = 'run-request-activity';

const startupStages: Readonly<Record<string, RunProgressStage>> = {
  waiting_for_state: 'preparing',
  preparing_workspace: 'preparing-workspace',
  naming_worktree: 'preparing-workspace',
  creating_worktree: 'preparing-workspace',
  running_setup: 'preparing-workspace',
  provisioning_environment: 'preparing-workspace',
  preparing_context: 'preparing',
  memory_flushing: 'memory-flushing',
  starting_model: 'starting-model',
};
const lifecycleStages: Readonly<Record<string, RunProgressStage>> = {
  queued: 'queued',
  preparing: 'preparing',
  waiting_model: 'waiting-model',
  retrying: 'retrying',
};

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const name = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() && value.length <= 256 ? value : undefined;

export function readRunningToolActivity(
  tools: ReadonlyMap<string, ToolItem> | undefined,
  toolCallId?: string,
): {
  stage: RunProgressStage;
  progress?: RunActivityOptions['progress'];
  modelActivity: true;
} {
  const latestFirst = toolCallId === undefined ? [...(tools?.values() ?? [])].reverse() : [];
  const candidate = toolCallId === undefined
    ? latestFirst.find(item => item.status === 'running')
    : tools?.get(toolCallId);
  const tool = candidate?.status === 'running' ? candidate : undefined;
  return {
    stage: tool ? 'running-tool' : isWaitingSessionsYield(latestFirst[0])
      ? 'waiting-continuation'
      : 'waiting-model',
    modelActivity: true,
    ...(tool
      ? {
          progress: {
            kind: 'tool',
            toolCallId: tool.toolCallId,
            name: tool.name,
            outputChars: tool.output?.length,
            summary: tool.progressText,
          } as const,
        }
      : {}),
  };
}

/** Attach display evidence to the most recent admitted tool at the point the run enters a wait. */
export function readRunContinuation(
  turn: AssistantTurn | null,
  runId: string | null,
  gatewayServer: unknown,
  activity: RunActivity | null,
  yielded?: true,
): RunContinuation | undefined {
  if (!turn || turn.runId !== runId) return;
  if (activity?.runId === runId && activity.yielded)
    return refineRunContinuation(activity, turn, gatewayServer)?.continuation;
  const latest = [...turn.items].reverse().find(item => item.type === 'tool');
  if (latest && !latest.agentSequenceUnconfirmed && isSessionsYieldTool(latest.name) &&
      (!yielded || latest.status === 'running' || isSuccessfulYield(latest) ||
        (latest.status === 'completed' && !hasToolResultPayload(latest)))) {
    return { toolCallId: latest.toolCallId, waitingForSubtasks: isSubtaskYield(latest, gatewayServer, yielded) };
  }
  const tool = yielded && uniqueSuccessfulYield(turn);
  if (tool && isSubtaskYield(tool, gatewayServer, yielded)) {
    return { toolCallId: tool.toolCallId, waitingForSubtasks: true };
  }
}

function isSuccessfulYield(tool: ToolItem): boolean {
  // already_pending refers to an earlier native wait and never paused this run.
  return tool.status === 'completed' &&
    (tool.yieldReceipt === 'yielded' || tool.yieldReceipt === 'yielded-for-subtasks');
}

function uniqueSuccessfulYield(turn: AssistantTurn): ToolItem | undefined {
  const successful = [...turn.toolById.values()].filter(isSuccessfulYield);
  if (successful.length !== 1) return;
  const [tool] = successful;
  const latest = [...turn.items].reverse().find(item => item.type === 'tool' && !item.agentSequenceUnconfirmed);
  if (!latest || latest === tool ||
      (tool.agentSequenceUnconfirmed && (tool.yieldReceiptAt ?? 0) > latest.updatedAt)) return tool;
}

/** A delayed result can decorate the bound wait without changing its stage or activity time. */
export function refineRunContinuation(
  activity: RunActivity | null,
  turn: AssistantTurn | null,
  gatewayServer: unknown,
): RunActivity | null {
  const continuation = activity?.continuation;
  if (!activity || activity.stage !== 'waiting-continuation' ||
      continuation?.waitingForSubtasks || turn?.runId !== activity.runId) return activity;
  // Missing Tool frames leave the pause unbound until an exact receipt arrives.
  const tool = continuation ? turn.toolById.get(continuation.toolCallId) :
    activity.yielded ? uniqueSuccessfulYield(turn) : undefined;
  return tool && isSubtaskYield(tool, gatewayServer, activity.yielded)
    ? { ...activity, continuation: { toolCallId: tool.toolCallId, waitingForSubtasks: true } }
    : activity;
}

export function readCommandOutputActivity(
  tools: ReadonlyMap<string, ToolItem> | undefined,
  data: Record<string, unknown>,
): ({ stage: RunProgressStage } & RunActivityOptions) | null {
  const tool = typeof data.toolCallId === 'string' ? tools?.get(data.toolCallId) : undefined;
  if (tool?.status !== 'running' || typeof data.output !== 'string' || !data.output.length)
    return null;
  return {
    stage: 'running-tool',
    modelActivity: true,
    progress: {
      kind: 'tool',
      toolCallId: tool.toolCallId,
      name: tool.name,
      outputChars: data.output.length,
    },
  };
}

/** Read bounded native metadata; argument fragments and private model text stay in the runtime. */
export function readRunProgress(
  stream: string,
  data: Record<string, unknown>,
): ({ stage: RunProgressStage } & RunActivityOptions) | null {
  const phase = typeof data.phase === 'string' ? data.phase : '';
  if (
    stream === 'lifecycle' && phase === 'end' && data.yielded === true &&
    data.livenessState === 'paused' && data.stopReason === 'end_turn' && data.aborted !== true &&
    data.status !== 'cancelled' && data.status !== 'timed_out' && data.timeoutPhase == null && data.error == null
  ) {
    return { stage: 'waiting-continuation', yielded: true };
  }
  if (stream === 'lifecycle' && phase === 'progress') {
    const stage =
      typeof data.stage === 'string' &&
      Object.prototype.hasOwnProperty.call(lifecycleStages, data.stage)
        ? lifecycleStages[data.stage]
        : undefined;
    return stage
      ? {
          stage,
          provider: typeof data.provider === 'string' ? data.provider : undefined,
          model: typeof data.model === 'string' ? data.model : undefined,
          retryReason: stage === 'retrying' ? data.reason : undefined,
          retryAttempt: stage === 'retrying' ? data.retryAttempt : undefined,
          maxRetries: stage === 'retrying' ? data.maxRetries : undefined,
          at: count(data.at),
        }
      : null;
  }
  if (
    stream === 'lifecycle' &&
    phase === 'fallback_step' &&
    data.fallbackStepFinalOutcome === 'next_fallback'
  ) {
    return { stage: 'retrying', retryReason: data.fallbackStepFromFailureReason };
  }
  if (stream === 'run_status' && phase === 'retrying') {
    return {
      stage: 'retrying',
      retryReason: data.reason,
      retryAttempt: data.retryAttempt,
      maxRetries: data.maxRetries,
      retryDelayMs: count(data.delayMs),
    };
  }
  if (
    stream === 'item' &&
    data.itemId === RUN_REQUEST_ACTIVITY_ITEM_ID &&
    data.kind === 'status' &&
    phase === 'update' &&
    data.status === 'running'
  ) {
    const at = count(data.at);
    if (
      at === undefined ||
      !data.progress ||
      typeof data.progress !== 'object' ||
      Array.isArray(data.progress) ||
      (data.progress as Record<string, unknown>).kind !== 'model-activity'
    )
      return null;
    return {
      stage: 'receiving-model',
      modelActivity: true,
      progress: { kind: 'model-activity' },
      at,
    };
  }
  if (
    stream === 'item' &&
    data.itemId === RUN_STREAM_PROGRESS_ITEM_ID &&
    data.kind === 'status' &&
    phase === 'update' &&
    data.status === 'running'
  ) {
    if (!data.progress || typeof data.progress !== 'object' || Array.isArray(data.progress))
      return null;
    const progress = data.progress as Record<string, unknown>;
    const receivedChars = count(progress.receivedChars);
    if (receivedChars === undefined) return null;
    if (progress.kind === 'tool-input') {
      const toolCallId = name(progress.toolCallId);
      const toolName = name(progress.name);
      if (!toolCallId || !toolName) return null;
      const complete = progress.complete === true;
      return {
        stage: complete ? 'preparing-tool' : 'generating-tool-input',
        modelActivity: true,
        progress: { kind: 'tool-input', toolCallId, name: toolName, receivedChars, complete },
      };
    }
    if (progress.kind === 'model') {
      return {
        stage: 'receiving-model',
        modelActivity: true,
        progress: { kind: 'model-stream', receivedChars },
      };
    }
    return null;
  }
  const stage =
    stream === 'run_status' && Object.prototype.hasOwnProperty.call(startupStages, phase)
      ? startupStages[phase]
      : undefined;
  return stage ? { stage } : null;
}
