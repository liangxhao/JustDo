import type { GoalExecutionSnapshot, SessionGoal } from '@shared/cowork/sessionGoal';

export async function readGoalState(
  readGoal: () => Promise<{ success: boolean; goal?: SessionGoal | null }>,
  readExecution: () => Promise<{ success: boolean; execution?: GoalExecutionSnapshot | null }>,
) {
  const goal = await readGoal();
  if (!goal.success || goal.goal === null) return { success: goal.success, goal: goal.goal };
  const execution = await readExecution();
  return {
    success: execution.success,
    goal: goal.goal,
    execution: execution.execution,
  };
}
