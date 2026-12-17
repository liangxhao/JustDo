import type { Agent } from '@deepseek-ai/dsh-agent';
import { foldGoal, type GoalBlockReason, type GoalService, type GoalView } from '@deepseek-ai/dsh-goal';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';

import { ExternalGoalStatus as Status, type ExternalGoal, type ExternalConversationAction } from '../../shared/external-conversations.js';
import { reportedUsage } from './usage.js';

type SetGoal = Extract<ExternalConversationAction, { kind: 'goal-set' }>;
type Fold = NonNullable<ReturnType<typeof foldGoal>['goal']>;

const goalBudgetEvent = 'plugin:app-server/goal-budget';

type GoalBudgetRecord = { goalId: GoalView['id']; tokenBudget: number | null; reset: boolean };

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    [goalBudgetEvent]: GoalBudgetRecord;
  }
}

export function saveGoalBudget(agent: Agent, goal: GoalView, tokenBudget: number | null, reset: boolean) {
  // Older native readers preserve this opaque adapter record while replaying
  // only the Goal service's own lifecycle events.
  appendPluginRecord(agent.session, goalBudgetEvent, { goalId: goal.id, tokenBudget, reset });
}

function statusOf(goal: Fold): ExternalGoal['status'] {
  if (goal.phase !== 'blocked') return goal.phase;
  if (goal.blockedReason?.code === 'usage-limited') return Status.UsageLimited;
  if (goal.blockedReason?.code === 'budget-limited') return Status.BudgetLimited;
  return Status.Blocked;
}

const blockReasons: Partial<Record<ExternalGoal['status'], GoalBlockReason>> = {
  blocked: { code: 'external-blocked', message: 'The app-server client blocked this goal.' },
  usageLimited: { code: 'usage-limited', message: 'The app-server client reported a usage limit.' },
  budgetLimited: { code: 'budget-limited', message: 'The app-server client reported a budget limit.' },
};

export function goalBudgetStop(goals: GoalService, agent: Agent, goal: GoalView, status: 'budgetLimited' | 'usageLimited') {
  const reason = status === Status.BudgetLimited
    ? { code: 'budget-limited', message: 'Reported provider usage reached the configured goal token budget.' }
    : { code: 'usage-limited', message: 'The provider did not report enough usage to continue a budgeted goal.' };
  return goals.block(agent, goal, reason);
}

export function goalTokens(event: SessionEvent<'assistant/message'>): number | undefined {
  const usage = reportedUsage([event]);
  const total = usage.input + usage.output;
  return usage.reported && Number.isSafeInteger(total) ? total : undefined;
}

export const sumGoalTokens = (current: number, additional: number) => Math.min(Number.MAX_SAFE_INTEGER, current + additional);

export function matchesGoalEnqueue(events: readonly SessionEvent[], turnOffset: number, runId: string) {
  if (events[turnOffset]?.type !== 'turn/start') return false;
  const input = events.slice(turnOffset).find(event => event.type === 'user/message' && event.data.id === runId);
  const source = input?.type === 'user/message' ? input.data.source : undefined;
  if (source?.kind !== 'goal' || source.round < 1) return false;
  // Goal admission records the offset at turn/start, after the driver queued
  // the native input. Check only the gap since the preceding turn settled.
  const first = events.findLastIndex((event, index) => index < turnOffset && event.type === 'turn/end') + 1;
  const queued = events.slice(first, turnOffset).flatMap(event =>
    event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn' ? event.data.inserted : []);
  const candidate = queued[0];
  return queued.length === 1 && candidate.id === runId && candidate.source.kind === 'goal' &&
    candidate.source.goalId === source.goalId && candidate.source.revision === source.revision && candidate.source.round === source.round;
}

export function setExternalGoal(goals: GoalService, agent: Agent, change: SetGoal, previous: GoalView | undefined): GoalView | undefined {
  const replaced = change.objective !== undefined && change.objective !== previous?.objective;
  const target = change.status ?? (replaced || !previous ? Status.Active : statusOf(previous));
  const reason = blockReasons[target];
  if ((!previous && !change.objective) || (!replaced && previous?.phase === 'complete' && target !== Status.Complete)) return;
  if (previous && !replaced && previous.roundsStarted >= previous.maxGoalRounds &&
      (target === Status.Active || (target !== statusOf(previous) && previous.phase !== 'active' && target !== Status.Complete))) return;
  if (replaced && previous && previous.phase !== 'complete') goals.complete(agent, previous);
  let view = replaced && change.objective ? goals.create(agent, { objective: change.objective }) : previous!;
  if (target === Status.Active) return view.activation === 'armed' || (previous && !replaced && !change.status) ? view : goals.resume(agent, view);
  if (target === Status.Complete) return view.phase === 'complete' ? view : goals.complete(agent, view);
  if (statusOf(view) === target) return view;
  if (view.phase !== 'active') view = goals.resume(agent, view);
  return reason ? goals.block(agent, view, reason) : goals.pause(agent, view);
}

export function externalGoalSnapshot(threadId: string, events: readonly SessionEvent[]): ExternalGoal | null {
  const { goal, createdAt, updatedAt } = foldGoal(events);
  if (!goal || createdAt === undefined || updatedAt === undefined) return null;
  let tokenBudget: number | null = null;
  let tokensUsed = 0;
  let modified = updatedAt;
  let start: number | undefined;
  let attributed = false;
  let elapsed = 0;
  for (const event of events) {
    if (event.type === 'turn/start') {
      start = event.time;
      attributed = false;
    } else if (event.type === 'user/message' && event.data.source.kind === 'goal' &&
      event.data.source.goalId === goal.id && event.data.source.round > 0) {
      attributed = true;
    } else if (event.type === 'assistant/message' && event.surfaceOp === 'append' && attributed) {
      tokensUsed = sumGoalTokens(tokensUsed, goalTokens(event) ?? 0);
    } else if (event.ignorable === true) {
      const record = pluginRecordOf(event);
      if (record?.type !== goalBudgetEvent) continue;
      const data = record.data as Partial<GoalBudgetRecord> | null;
      if (data?.goalId !== goal.id) continue;
      const budget = data.tokenBudget;
      if (typeof data.reset !== 'boolean' || budget !== null &&
          (budget === undefined || !Number.isSafeInteger(budget) || budget <= 0)) throw new Error('Invalid stored goal token budget');
      tokenBudget = budget;
      modified = Math.max(modified, record.time);
      if (data.reset) tokensUsed = 0;
    } else if (event.type === 'turn/end') {
      if (attributed && start !== undefined) elapsed += Math.max(0, event.time - start);
      attributed = false;
      start = undefined;
    }
  }
  return {
    threadId, objective: goal.objective, status: statusOf(goal), tokenBudget, tokensUsed,
    timeUsedSeconds: Math.floor(elapsed / 1000), createdAt: Math.floor(createdAt / 1000), updatedAt: Math.floor(modified / 1000),
  };
}
