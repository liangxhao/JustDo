// @vitest-environment jsdom

import { GoalExecutionPhase, SESSION_GOAL_MAX_OBJECTIVE_LENGTH, SessionGoalStatus } from '@shared/cowork/sessionGoal';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import GoalStatusCard, { formatGoalElapsed, goalElapsedEnd } from './GoalStatusCard';

afterEach(cleanup);

const actionLabel = (key: string) => `aria-label="${i18nService.t(key)}"`;

const activeGoal = {
  schemaVersion: 1 as const,
  id: 'goal-1',
  objective: 'Build a release dashboard',
  status: SessionGoalStatus.Active,
  createdAt: 1,
  updatedAt: 1,
  tokenStart: 0,
  tokensUsed: 42_000,
  tokenBudget: 50_000,
  continuationTurns: 0,
};

const findButtonByLabel = (
  node: React.ReactNode,
  label: string,
): React.ReactElement<{ children?: React.ReactNode; onClick?: () => void }> | null => {
  if (!React.isValidElement(node)) return null;
  const element = node as React.ReactElement<{
    children?: React.ReactNode;
    label?: string;
    onClick?: () => void;
  }>;
  if (
    (element.type === 'button' && element.props.children === label) ||
    element.props.label === label
  ) {
    return element;
  }
  let match: ReturnType<typeof findButtonByLabel> = null;
  React.Children.forEach(element.props.children, child => {
    if (!match) match = findButtonByLabel(child, label);
  });
  return match;
};

describe('GoalStatusCard', () => {
  it('shows native waiting instead of main execution when only descendants are busy', () => {
    const rendered = renderToStaticMarkup(React.createElement(GoalStatusCard, {
      goal: activeGoal,
      isRunning: true,
      execution: { sessionId: 'session-1', goalId: activeGoal.id,
        phase: GoalExecutionPhase.Waiting, waitingReason: 'native-wake',
        continuationCount: 1, updatedAt: Date.now() },
      onPause: vi.fn(),
    }));
    expect(rendered).toContain(i18nService.t('coworkGoalWaitingHint'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalPhaseRunning'));
    expect(rendered).toContain(i18nService.t('coworkGoalPause'));
  });

  it('renders an optimistic goal with live execution activity', () => {
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: null,
        pendingObjective: 'Build a release dashboard',
        isRunning: true,
      }),
    );

    expect(rendered).toContain('Build a release dashboard');
    expect(rendered).toContain(i18nService.t('coworkGoalPhaseRunning'));
    expect(rendered).not.toContain('<button');
  });

  it('never presents an active goal as waiting for confirmation', () => {
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: activeGoal,
        execution: null,
        onEdit: vi.fn(),
        onPause: vi.fn(),
      }),
    );

    expect(rendered).toContain(i18nService.t('coworkGoalActiveHint'));
    expect(rendered).toContain(actionLabel('coworkGoalPause'));
    expect(rendered).not.toContain(actionLabel('coworkGoalContinue'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalMarkComplete'));
    expect(rendered).not.toContain('42k');
    expect(rendered).not.toContain('50k');
    expect(rendered).toContain(i18nService.t('coworkGoalEdit'));
  });

  it('exposes full status and summary text when their labels are truncated', () => {
    const statusNote = 'Five quicksort implementations completed and repaired';
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: { ...activeGoal, lastStatusNote: statusNote },
        onPause: vi.fn(),
      }),
    );

    expect(rendered).toContain(`title="${i18nService.t('coworkGoalActive')}"`);
    expect(rendered).toContain(`title="${statusNote}"`);
  });

  it('preserves and submits an objective at the native Unicode character limit', () => {
    const onEdit = vi.fn().mockResolvedValue(false);
    render(React.createElement(GoalStatusCard, { goal: activeGoal, onEdit }));
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('coworkGoalEdit') }));
    const editor = screen.getByRole('textbox');
    const objective = `开${'𠮷'.repeat(SESSION_GOAL_MAX_OBJECTIVE_LENGTH - 2)}尾`;
    fireEvent.change(editor, { target: { value: objective } });
    expect(editor).toHaveProperty('value', objective);
    fireEvent.click(screen.getByRole('button', { name: i18nService.t('save') }));
    expect(onEdit).toHaveBeenCalledExactlyOnceWith(objective);
  });

  it('hides editing while the goal is running or complete', () => {
    const running = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: activeGoal,
        isRunning: true,
        onEdit: vi.fn(),
        onPause: vi.fn(),
      }),
    );
    const complete = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: { ...activeGoal, status: SessionGoalStatus.Complete },
        onClear: vi.fn(),
        onEdit: vi.fn(),
      }),
    );

    expect(running).not.toContain(`aria-label="${i18nService.t('coworkGoalEdit')}"`);
    expect(complete).not.toContain(`aria-label="${i18nService.t('coworkGoalEdit')}"`);
  });

  it('formats compact elapsed goal age in both languages', () => {
    const previousLanguage = i18nService.getLanguage();
    try {
      i18nService.setLanguage('en', { persist: false });
      const start = 1_000_000;
      expect(formatGoalElapsed(start, start + 30_000)).toBe('<1 min');
      expect(formatGoalElapsed(start, start + 17 * 60_000)).toBe('17 min');
      expect(formatGoalElapsed(start, start + 125 * 60_000)).toBe('2 hr 5 min');
      expect(formatGoalElapsed(start, start + 50 * 60 * 60_000)).toBe('2 d 2 hr');

      i18nService.setLanguage('zh', { persist: false });
      expect(formatGoalElapsed(start, start + 30_000)).toBe('<1 分钟');
      expect(formatGoalElapsed(start, start + 125 * 60_000)).toBe('2 小时 5 分钟');
    } finally {
      i18nService.setLanguage(previousLanguage, { persist: false });
    }
  });

  it('freezes elapsed time at the canonical terminal-state timestamp', () => {
    expect(
      goalElapsedEnd(
        { ...activeGoal, status: SessionGoalStatus.Paused, pausedAt: 2_000, updatedAt: 3_000 },
        9_000,
      ),
    ).toBe(2_000);
    expect(
      goalElapsedEnd(
        {
          ...activeGoal,
          status: SessionGoalStatus.BudgetLimited,
          budgetLimitedAt: 4_000,
          updatedAt: 5_000,
        },
        9_000,
      ),
    ).toBe(4_000);
    expect(goalElapsedEnd(activeGoal, 9_000)).toBe(9_000);
  });

  it('keeps an active goal live while its execution snapshot is not matched yet', () => {
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: activeGoal,
        execution: {
          sessionId: 'session-1',
          phase: GoalExecutionPhase.Running,
          runId: 'initial-run',
          continuationCount: 0,
          updatedAt: Date.now(),
        },
        isRunning: true,
        onPause: vi.fn(),
      }),
    );

    expect(rendered).toContain(i18nService.t('coworkGoalPhaseRunning'));
    expect(rendered).toContain(actionLabel('coworkGoalPause'));
    expect(rendered).not.toContain(actionLabel('coworkGoalContinue'));
    expect(rendered).not.toContain(actionLabel('coworkGoalMarkComplete'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalActive'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalActiveHint'));
  });

  it('renders a pausable automatic continuation with its current count', () => {
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: activeGoal,
        execution: {
          sessionId: 'session-1',
          goalId: 'goal-1',
          phase: GoalExecutionPhase.Running,
          runId: 'run-1',
          continuationCount: 3,
          updatedAt: Date.now(),
        },
        onPause: vi.fn(),
      }),
    );

    expect(rendered).toContain(i18nService.t('coworkGoalPause'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalMarkComplete'));
    expect(rendered).toContain(i18nService.t('coworkGoalContinuationCount').replace('{count}', '3'));
    expect(rendered).toContain('<span aria-hidden="true">3</span>');
    expect(rendered).toContain(i18nService.t('coworkGoalPhaseRunning'));
  });

  it('ignores an execution snapshot that belongs to a replaced goal', () => {
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: { ...activeGoal, id: 'goal-2' },
        execution: {
          sessionId: 'session-1',
          goalId: 'goal-1',
          phase: GoalExecutionPhase.Running,
          runId: 'old-run',
          continuationCount: 3,
          updatedAt: Date.now(),
        },
        onPause: vi.fn(),
      }),
    );

    expect(rendered).toContain(i18nService.t('coworkGoalActiveHint'));
    expect(rendered).toContain(i18nService.t('coworkGoalPause'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalPhaseRunning'));
  });

  it('renders continue after an active goal is explicitly stopped', () => {
    const onContinue = vi.fn();
    const tree = GoalStatusCard({
      goal: activeGoal,
      execution: {
        sessionId: 'session-1',
        goalId: 'goal-1',
        phase: GoalExecutionPhase.Stopped,
        continuationCount: 1,
        updatedAt: Date.now(),
      },
      isRunning: true,
      onEdit: vi.fn(),
      onPause: vi.fn(),
      onContinue,
    });
    const continueButton = findButtonByLabel(tree, i18nService.t('coworkGoalContinue'));
    const rendered = renderToStaticMarkup(tree);

    expect(rendered).toContain(i18nService.t('coworkGoalStoppedHint'));
    expect(rendered).not.toContain(actionLabel('coworkGoalPause'));
    expect(rendered).toContain(`aria-label="${i18nService.t('coworkGoalEdit')}"`);
    expect(continueButton).not.toBeNull();
    continueButton?.props.onClick?.();
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it('shows the automatic retry attempt and its failure reason without a confirmation action', () => {
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: activeGoal,
        execution: {
          sessionId: 'session-1',
          goalId: 'goal-1',
          phase: GoalExecutionPhase.Retrying,
          retryAttempt: 4,
          error: 'The previous run is still active.',
          continuationCount: 1,
          updatedAt: Date.now(),
        },
        onPause: vi.fn(),
      }),
    );

    expect(rendered).toContain(i18nService.t('coworkGoalRetryingAttemptHint').replace('{attempt}', '4'));
    expect(rendered).toContain(i18nService.t('coworkErrorDetails'));
    expect(rendered).toContain('The previous run is still active.');
    expect(rendered).toContain(i18nService.t('coworkGoalPause'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalMarkComplete'));
  });

  it.each([
    [SessionGoalStatus.Paused, 'coworkGoalPaused'],
    [SessionGoalStatus.Blocked, 'coworkGoalBlocked'],
    [SessionGoalStatus.UsageLimited, 'coworkGoalUsageLimited'],
    [SessionGoalStatus.BudgetLimited, 'coworkGoalBudgetLimited'],
  ] as const)(
    'renders resume and end actions for OpenClaw %s lifecycle state',
    (status, labelKey) => {
      const rendered = renderToStaticMarkup(
        React.createElement(GoalStatusCard, {
          goal: { ...activeGoal, status },
          execution: {
            sessionId: 'session-1',
            phase: GoalExecutionPhase.Waiting,
            continuationCount: 0,
            updatedAt: Date.now(),
          },
          onResume: vi.fn(),
          onClear: vi.fn(),
        }),
      );

      expect(rendered).toContain(i18nService.t(labelKey));
      expect(rendered).toContain(i18nService.t('coworkGoalResume'));
      expect(rendered).toContain(i18nService.t('coworkGoalEnd'));
      expect(rendered).not.toContain(actionLabel('coworkGoalContinue'));
    },
  );

  it('does not let the shared awaiting-input phase collapse a native limited status', () => {
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: { ...activeGoal, status: SessionGoalStatus.BudgetLimited },
        execution: {
          sessionId: 'session-1',
          goalId: 'goal-1',
          phase: GoalExecutionPhase.AwaitingInput,
          continuationCount: 1,
          updatedAt: Date.now(),
        },
        onResume: vi.fn(),
        onEnd: vi.fn(),
      }),
    );

    expect(rendered).toContain(i18nService.t('coworkGoalBudgetLimited'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalBlocked'));
  });

  it('shows completion actions and the result summary with a screen-reader-only status', () => {
    const statusNote = 'The dashboard is ready for review';
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: {
          ...activeGoal,
          status: SessionGoalStatus.Complete,
          completedAt: activeGoal.createdAt + 30_000,
          lastStatusNote: statusNote,
        },
        onClear: vi.fn(),
        onContinueImproving: vi.fn(),
      }),
    );

    expect(rendered).toContain(i18nService.t('coworkGoalComplete'));
    expect(rendered).toContain('role="status" aria-live="polite" class="sr-only"');
    expect(rendered).toContain(`title="${statusNote}"`);
    const elapsed = i18nService.t('coworkGoalElapsedLessThanMinute').replace('<', '&lt;');
    expect(rendered).toContain(
      i18nService.t('coworkGoalElapsedLabel').replace('{elapsed}', elapsed),
    );
    expect(rendered).toContain(actionLabel('coworkGoalContinueImproving'));
    expect(rendered).toContain(actionLabel('coworkGoalMarkComplete'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalClear'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalEnd'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalResume'));
  });

  it('uses an awaiting-confirmation execution before complete metadata arrives', () => {
    const rendered = renderToStaticMarkup(
      React.createElement(GoalStatusCard, {
        goal: activeGoal,
        execution: {
          sessionId: 'session-1',
          phase: GoalExecutionPhase.AwaitingConfirmation,
          continuationCount: 2,
          updatedAt: Date.now(),
        },
        onClear: vi.fn(),
        onPause: vi.fn(),
      }),
    );

    expect(rendered).toContain(i18nService.t('coworkGoalComplete'));
    expect(rendered).toContain(i18nService.t('coworkGoalMarkComplete'));
    expect(rendered).not.toContain(i18nService.t('coworkGoalPause'));
    expect(rendered).not.toContain(actionLabel('coworkGoalContinue'));
  });

  it('labels the icon-only confirmation on focus and clears the goal on activation', async () => {
    const onClear = vi.fn();
    render(React.createElement(GoalStatusCard, {
      goal: { ...activeGoal, status: SessionGoalStatus.Complete },
      onClear,
    }));
    const name = i18nService.t('coworkGoalMarkComplete');
    const confirmButton = screen.getByRole('button', { name });

    expect(confirmButton.textContent).toBe('');
    fireEvent.focusIn(confirmButton);
    expect((await screen.findByRole('tooltip')).textContent).toBe(name);
    fireEvent.click(confirmButton);
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('enters and cancels completion feedback without changing the goal', () => {
    const goal = { ...activeGoal, status: SessionGoalStatus.Complete };
    const onContinueImproving = vi.fn();
    const onCancelContinueImproving = vi.fn();
    const cancelLabel = i18nService.t('coworkGoalCancelImproving');
    const { rerender } = render(React.createElement(GoalStatusCard, { goal, onContinueImproving }));

    fireEvent.click(
      screen.getByRole('button', { name: i18nService.t('coworkGoalContinueImproving') }),
    );
    expect(onContinueImproving).toHaveBeenCalledOnce();

    rerender(React.createElement(GoalStatusCard, {
      goal,
      completionFeedbackActive: true,
      onContinueImproving,
    }));
    expect(screen.getByText(i18nService.t('coworkGoalCompletionFeedbackHint'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: i18nService.t('coworkGoalMarkComplete') })).toBeNull();
    expect(screen.getByRole('button', { name: cancelLabel }).hasAttribute('disabled')).toBe(true);

    rerender(React.createElement(GoalStatusCard, {
      goal,
      completionFeedbackActive: true,
      onCancelContinueImproving,
    }));
    fireEvent.click(screen.getByRole('button', { name: cancelLabel }));
    expect(onCancelContinueImproving).toHaveBeenCalledOnce();
  });

  it('delegates the end action instead of clearing the goal directly', () => {
    const onEnd = vi.fn();
    const tree = GoalStatusCard({
      goal: { ...activeGoal, status: SessionGoalStatus.Paused },
      onResume: vi.fn(),
      onEnd,
    });
    const endButton = findButtonByLabel(tree, i18nService.t('coworkGoalEnd'));

    expect(endButton).not.toBeNull();
    endButton?.props.onClick?.();
    expect(onEnd).toHaveBeenCalledOnce();
  });
});
