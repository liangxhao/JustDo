import './GoalStatusCard.css';

import {
  ArrowPathIcon,
  ArrowPathRoundedSquareIcon,
  ChatBubbleBottomCenterTextIcon,
  CheckIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  PauseCircleIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { FlagIcon } from '@heroicons/react/24/solid';
import {
  GoalExecutionPhase,
  type GoalExecutionSnapshot,
  SESSION_GOAL_MAX_OBJECTIVE_LENGTH,
  type SessionGoal,
  SessionGoalStatus,
} from '@shared/cowork/sessionGoal';
import React, { useEffect, useRef, useState } from 'react';

import { getGoalPresentation } from '@/features/cowork/components/goals/goalPresentation';
import { i18nService } from '@/services/i18n';
import Tooltip from '@/shared/components/ui/Tooltip';

interface GoalStatusCardProps {
  goal: SessionGoal | null;
  pendingObjective?: string | null;
  execution?: GoalExecutionSnapshot | null;
  isRunning?: boolean;
  completionFeedbackActive?: boolean;
  disabled?: boolean;
  onEdit?: (objective: string) => Promise<boolean>;
  onPause?: () => void;
  onResume?: () => void;
  onClear?: () => void;
  onContinue?: () => void;
  onContinueImproving?: () => void;
  onCancelContinueImproving?: () => void;
  onEnd?: () => void;
}

export const formatGoalElapsed = (createdAt: number, now: number): string => {
  const elapsedMinutes = Math.max(0, Math.floor((now - createdAt) / 60_000));
  if (elapsedMinutes < 1) return i18nService.t('coworkGoalElapsedLessThanMinute');
  if (elapsedMinutes < 60) {
    return i18nService.t('coworkGoalElapsedMinutes').replace('{minutes}', String(elapsedMinutes));
  }

  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) {
    return i18nService
      .t('coworkGoalElapsedHours')
      .replace('{hours}', String(elapsedHours))
      .replace('{minutes}', String(elapsedMinutes % 60));
  }

  return i18nService
    .t('coworkGoalElapsedDays')
    .replace('{days}', String(Math.floor(elapsedHours / 24)))
    .replace('{hours}', String(elapsedHours % 24));
};

export const goalElapsedEnd = (goal: SessionGoal, now: number): number => {
  switch (goal.status) {
    case SessionGoalStatus.Active:
      return now;
    case SessionGoalStatus.Paused:
      return goal.pausedAt ?? goal.updatedAt;
    case SessionGoalStatus.Blocked:
      return goal.blockedAt ?? goal.updatedAt;
    case SessionGoalStatus.UsageLimited:
      return goal.usageLimitedAt ?? goal.updatedAt;
    case SessionGoalStatus.BudgetLimited:
      return goal.budgetLimitedAt ?? goal.updatedAt;
    case SessionGoalStatus.Complete:
      return goal.completedAt ?? goal.updatedAt;
  }
};

const GoalMetric = ({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof ClockIcon;
  label: string;
  value: string;
}) => (
  <span className="inline-flex items-center gap-1 whitespace-nowrap" title={label}>
    <Icon aria-hidden="true" className="h-3 w-3 shrink-0" />
    <span className="sr-only">{label}</span>
    <span aria-hidden="true">{value}</span>
  </span>
);

const GoalElapsed = ({ goal }: { goal: SessionGoal }) => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (goal.status !== SessionGoalStatus.Active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [goal.status]);

  const value = formatGoalElapsed(goal.createdAt, goalElapsedEnd(goal, now));
  return (
    <GoalMetric
      icon={ClockIcon}
      label={i18nService.t('coworkGoalElapsedLabel').replace('{elapsed}', value)}
      value={value}
    />
  );
};

interface GoalCardHeaderProps {
  objective: string;
  canEdit: boolean;
  children?: React.ReactNode;
  onEdit?: (objective: string) => Promise<boolean>;
}

const GoalCardHeader = ({ objective, canEdit, children, onEdit }: GoalCardHeaderProps) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(objective);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editing) setDraft(objective);
  }, [editing, objective]);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (!editing || canEdit || saving) return;
    setDraft(objective);
    setEditing(false);
  }, [canEdit, editing, objective, saving]);

  const cancel = () => {
    if (saving) return;
    setDraft(objective);
    setEditing(false);
  };

  const save = async () => {
    if (!draft.trim() || !onEdit || saving) return;
    setSaving(true);
    try {
      if (await onEdit(draft)) setEditing(false);
    } catch {
      // The caller owns user-facing error reporting. Keep the draft open for retry.
    } finally {
      setSaving(false);
    }
  };

  const canStartEditing = canEdit && !!onEdit;

  return (
    <div className="goal-card-header">
      {editing ? (
        <textarea
          ref={inputRef}
          rows={2}
          value={draft}
          maxLength={SESSION_GOAL_MAX_OBJECTIVE_LENGTH}
          disabled={saving}
          aria-label={i18nService.t('coworkGoalEditPlaceholder')}
          placeholder={i18nService.t('coworkGoalEditPlaceholder')}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              cancel();
            } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void save();
            }
          }}
          className="max-h-40 min-h-14 min-w-32 flex-1 basis-52 resize-y rounded-md border border-border bg-surface px-2.5 py-1 text-sm font-medium text-foreground outline-none transition-colors focus:border-primary disabled:opacity-60"
        />
      ) : (
        <h2
          className="line-clamp-2 min-w-0 flex-1 basis-20 whitespace-pre-wrap break-words text-sm font-semibold leading-6 text-foreground"
          title={objective}
        >
          {objective}
        </h2>
      )}
      {(editing || canStartEditing || children) && (
        <div className="goal-card-actions">
          {editing ? (
            <>
              <GoalActionButton
                action="save"
                busy={saving}
                disabled={saving || !draft.trim()}
                label={saving ? i18nService.t('saving') : i18nService.t('save')}
                onClick={() => void save()}
              />
              <GoalActionButton
                action="cancel"
                disabled={saving}
                label={i18nService.t('cancel')}
                onClick={cancel}
              />
            </>
          ) : canStartEditing && (
            <GoalActionButton
              action="edit"
              label={i18nService.t('coworkGoalEdit')}
              onClick={() => setEditing(true)}
            />
          )}
          {children}
        </div>
      )}
    </div>
  );
};

const GoalStatusIcon = ({ status, live }: { status: SessionGoal['status']; live: boolean }) => {
  if (live) return <ArrowPathIcon aria-hidden="true" className="h-3 w-3 shrink-0 animate-spin" />;
  if (status === SessionGoalStatus.Paused) {
    return <PauseCircleIcon aria-hidden="true" className="h-3 w-3 shrink-0" />;
  }
  if (
    status === SessionGoalStatus.Blocked ||
    status === SessionGoalStatus.UsageLimited ||
    status === SessionGoalStatus.BudgetLimited
  ) {
    return <ExclamationTriangleIcon aria-hidden="true" className="h-3 w-3 shrink-0" />;
  }
  return <FlagIcon aria-hidden="true" className="h-3 w-3 shrink-0" />;
};

const EndGoalIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M4 21V8m0-4c5-3 10 3 16 0v11l-2 .8M4 15c2.7-1.6 5.3-.6 8 0M3 3l18 18" />
  </svg>
);

const SaveGoalIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M5 3h12l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm2 0v6h9V3M7 21v-7h10v7" />
  </svg>
);

const GOAL_ACTION_ICONS = {
  cancel: XMarkIcon,
  confirm: CheckIcon,
  edit: PencilIcon,
  end: EndGoalIcon,
  feedback: ChatBubbleBottomCenterTextIcon,
  pause: PauseIcon,
  resume: PlayIcon,
  save: SaveGoalIcon,
} as const;

const GoalActionButton = ({
  action,
  busy = false,
  disabled = false,
  label,
  onClick,
}: {
  action: keyof typeof GOAL_ACTION_ICONS;
  busy?: boolean;
  disabled?: boolean;
  label: string;
  onClick: () => void;
}) => {
  const Icon = busy ? ArrowPathIcon : GOAL_ACTION_ICONS[action];
  return (
    <Tooltip content={label} className="shrink-0" dismissOnClick renderInPortal>
      <button
        type="button"
        className="goal-card-action"
        data-action={action}
        aria-label={label}
        aria-busy={busy || undefined}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon aria-hidden="true" strokeWidth={2} className={`h-3.5 w-3.5${busy ? ' animate-spin' : ''}`} />
      </button>
    </Tooltip>
  );
};

const GoalStatusCard: React.FC<GoalStatusCardProps> = ({
  goal,
  pendingObjective,
  execution = null,
  isRunning = false,
  completionFeedbackActive = false,
  disabled = false,
  onEdit,
  onPause,
  onResume,
  onClear,
  onContinue,
  onContinueImproving,
  onCancelContinueImproving,
  onEnd,
}) => {
  const status = goal?.status ?? SessionGoalStatus.Active;
  const objective = goal?.objective ?? pendingObjective ?? '';
  const matchedExecution =
    goal && execution && (!execution.goalId || execution.goalId === goal.id) ? execution : null;
  const effectiveStatus =
    matchedExecution?.phase === GoalExecutionPhase.AwaitingConfirmation
      ? SessionGoalStatus.Complete
      : matchedExecution?.phase === GoalExecutionPhase.AwaitingInput &&
          status === SessionGoalStatus.Active
        ? SessionGoalStatus.Blocked
        : status;
  const presentation = getGoalPresentation(effectiveStatus);
  const awaitingConfirmation = effectiveStatus === SessionGoalStatus.Complete;
  const continuationCount = matchedExecution?.continuationCount ?? 0;
  const executionRunning =
    matchedExecution?.phase === GoalExecutionPhase.Running ||
    matchedExecution?.phase === GoalExecutionPhase.Continuing;
  const retrying = matchedExecution?.phase === GoalExecutionPhase.Retrying;
  const retryHint = retrying && matchedExecution.retryAttempt
    ? i18nService.t('coworkGoalRetryingAttemptHint').replace('{attempt}', String(matchedExecution.retryAttempt))
    : i18nService.t('coworkGoalRetryingHint');
  const waiting = matchedExecution?.phase === GoalExecutionPhase.Waiting &&
    matchedExecution.waitingReason !== undefined;
  const stopped = matchedExecution?.phase === GoalExecutionPhase.Stopped;
  const live =
    !stopped &&
    (executionRunning || retrying || (!waiting && isRunning)) &&
    effectiveStatus === SessionGoalStatus.Active;
  const runningLabel = live && !retrying ? i18nService.t('coworkGoalPhaseRunning') : undefined;
  const statusLabel = goal
    ? runningLabel ?? i18nService.t(presentation.labelKey)
    : i18nService.t('coworkGoalCreating');
  const canEdit =
    !!goal &&
    !awaitingConfirmation &&
    !completionFeedbackActive &&
    (!isRunning || stopped) &&
    !executionRunning &&
    !retrying &&
    !disabled;
  const idleExecutionHint = completionFeedbackActive
    ? i18nService.t('coworkGoalCompletionFeedbackHint')
    : retrying
      ? retryHint
      : stopped
        ? i18nService.t('coworkGoalStoppedHint')
        : waiting
          ? i18nService.t('coworkGoalWaitingHint')
          : goal?.lastStatusNote || (presentation.hintKey && i18nService.t(presentation.hintKey));
  const liveExecutionHint = retrying ? retryHint : !goal ? runningLabel : undefined;
  const executionHint = live ? liveExecutionHint : idleExecutionHint;
  const onFeedbackAction = completionFeedbackActive
    ? onCancelContinueImproving
    : onContinueImproving;
  const goalActions = !goal ? null : stopped && effectiveStatus === SessionGoalStatus.Active ? (
    <GoalActionButton
      action="resume"
      disabled={disabled || !onContinue}
      label={i18nService.t('coworkGoalContinue')}
      onClick={() => onContinue?.()}
    />
  ) : effectiveStatus === SessionGoalStatus.Active ? (
    <GoalActionButton
      action="pause"
      disabled={disabled || !onPause}
      label={i18nService.t('coworkGoalPause')}
      onClick={() => onPause?.()}
    />
  ) : !awaitingConfirmation ? (
    <>
      <GoalActionButton
        action="resume"
        disabled={disabled || isRunning || !onResume}
        label={i18nService.t('coworkGoalResume')}
        onClick={() => onResume?.()}
      />
      <GoalActionButton
        action="end"
        disabled={disabled || isRunning || !onEnd}
        label={i18nService.t('coworkGoalEnd')}
        onClick={() => onEnd?.()}
      />
    </>
  ) : (
    <>
      <GoalActionButton
        action={completionFeedbackActive ? 'cancel' : 'feedback'}
        disabled={disabled || !onFeedbackAction}
        label={i18nService.t(
          completionFeedbackActive ? 'coworkGoalCancelImproving' : 'coworkGoalContinueImproving',
        )}
        onClick={() => onFeedbackAction?.()}
      />
      {!completionFeedbackActive && (
        <GoalActionButton
          action="confirm"
          disabled={disabled || isRunning || !onClear}
          label={i18nService.t('coworkGoalMarkComplete')}
          onClick={() => onClear?.()}
        />
      )}
    </>
  );

  return (
    <section
      className="goal-status-card shadow-subtle"
      data-tone={presentation.tone}
      aria-label={i18nService.t('coworkGoalTitle')}
    >
      <GoalCardHeader
        key={goal?.id ?? 'pending-goal'}
        objective={objective}
        canEdit={canEdit}
        onEdit={onEdit}
      >
        {goalActions}
      </GoalCardHeader>

      <div className="goal-card-content">
        <div className="goal-card-summary">
          <span
            role="status"
            aria-live="polite"
            title={awaitingConfirmation ? undefined : statusLabel}
            className={awaitingConfirmation ? 'sr-only' : 'goal-card-status'}
          >
            {!awaitingConfirmation && <GoalStatusIcon status={effectiveStatus} live={live} />}
            <span className="truncate">{statusLabel}</span>
          </span>
          {executionHint && (
            <span className="min-w-0 truncate" title={executionHint}>
              {executionHint}
            </span>
          )}
        </div>
        {goal && (
          <div className="goal-card-metrics">
            {continuationCount > 0 && (
              <GoalMetric
                icon={ArrowPathRoundedSquareIcon}
                label={i18nService
                  .t('coworkGoalContinuationCount')
                  .replace('{count}', String(continuationCount))}
                value={String(continuationCount)}
              />
            )}
            <GoalElapsed goal={goal} />
          </div>
        )}
      </div>
      {(retrying || stopped) && matchedExecution?.error && (
        <details className="mt-1.5 text-xs text-secondary">
          <summary className="cursor-pointer">{i18nService.t('coworkErrorDetails')}</summary>
          <p className="mt-1 whitespace-pre-wrap break-words">{matchedExecution.error}</p>
        </details>
      )}
    </section>
  );
};

export default GoalStatusCard;
