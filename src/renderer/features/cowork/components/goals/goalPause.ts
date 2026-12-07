import type { SessionGoal } from '@shared/cowork/sessionGoal';

type GoalPauseResult = 'stop_failed' | 'stopped' | 'paused';

export const pauseGoalRun = async ({
  sessionId,
  goal,
  stop,
  pause,
}: {
  sessionId: string | undefined;
  goal: SessionGoal | null;
  stop: () => boolean | void | Promise<boolean | void>;
  pause: (goal: SessionGoal) => void | Promise<void>;
}): Promise<GoalPauseResult> => {
  const stopped = await stop();
  if (stopped === false) return 'stop_failed';
  if (!sessionId || !goal) return 'stopped';
  // Native pause fences the Goal ID captured before stopping.
  await pause(goal);
  return 'paused';
};
