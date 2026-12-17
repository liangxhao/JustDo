import { useState } from 'react';
import {
  CheckIcon, FlagIcon, PauseIcon, PencilIcon, PlayIcon, TrashIcon, XMarkIcon,
} from '@heroicons/react/24/outline';

import type { PresetCommandResult, PresetSessionView } from '@shared/cowork/presets';
import { useLanguage } from '@/services/i18n';
import './goal-bar.css';

const copy = {
  zh: {
    goal: '目标', objective: '目标描述', edit: '编辑目标', save: '保存目标', cancel: '取消编辑',
    pause: '暂停目标', resume: '继续目标', clear: '清除目标', failed: '目标操作未完成，请重试。',
    active: '进行中', waiting: '待继续', paused: '已暂停', blocked: '受阻', complete: '已完成',
  },
  en: {
    goal: 'Goal', objective: 'Objective', edit: 'Edit goal', save: 'Save goal', cancel: 'Cancel editing',
    pause: 'Pause goal', resume: 'Resume goal', clear: 'Clear goal', failed: 'The goal action did not complete. Try again.',
    active: 'In progress', waiting: 'Ready to resume', paused: 'Paused', blocked: 'Blocked', complete: 'Completed',
  },
};

export function GoalBar({ goal, disabled, allowPause, focusComposer, run }: {
  goal: NonNullable<PresetSessionView['goal']>;
  disabled: boolean;
  allowPause: boolean;
  focusComposer(): void;
  run(line: string): Promise<PresetCommandResult | undefined>;
}) {
  const t = copy[useLanguage()];
  const [draft, setDraft] = useState<string>();
  const [action, setAction] = useState<'busy' | 'failed'>();
  const busy = action === 'busy';
  const unavailable = disabled || busy;
  const armed = goal.phase === 'active' && goal.activation === 'armed';
  const phase = goal.phase === 'active' && !armed ? 'waiting' : goal.phase;
  const StatusIcon = phase === 'complete' ? CheckIcon : FlagIcon;

  function closeEditor() {
    setDraft(undefined);
    setAction(undefined);
    focusComposer();
  }

  async function apply(line: string, onSuccess?: () => void) {
    setAction('busy');
    try {
      const result = await run(line);
      if (result?.kind === 'success') {
        setAction(undefined);
        onSuccess?.();
      } else setAction('failed');
    } catch {
      setAction('failed');
    }
  }

  return <section className="composer-goal-bar" aria-label={t.goal} data-phase={phase}>
    {draft === undefined ? <div className="composer-goal-row">
      <StatusIcon className="composer-goal-icon" aria-hidden="true" />
      <span className="composer-goal-objective" title={goal.objective}>{goal.objective}</span>
      <span className="composer-goal-phase" role="status"
        title={goal.blockedReason} aria-label={goal.blockedReason ? t[phase] + ' · ' + goal.blockedReason : undefined}>{t[phase]}</span>
      <div className="composer-goal-actions">
        {phase !== 'complete' && <button type="button" title={armed ? t.pause : t.resume} aria-label={armed ? t.pause : t.resume}
          disabled={busy || (disabled && !(armed && allowPause))}
          onClick={() => void apply(armed ? '/goal pause' : '/goal resume')}>
          {armed ? <PauseIcon aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}
        </button>}
        <button type="button" title={t.edit} aria-label={t.edit} disabled={unavailable} onClick={() => {
          setAction(undefined);
          setDraft(goal.objective);
        }}><PencilIcon aria-hidden="true" /></button>
        <button type="button" title={t.clear} aria-label={t.clear} disabled={unavailable}
          onClick={() => void apply('/goal clear', focusComposer)}><TrashIcon aria-hidden="true" /></button>
      </div>
    </div> : <form className="composer-goal-row" onSubmit={event => {
      event.preventDefault();
      const objective = draft.trim().replace(/\s+/gu, ' ');
      if (!unavailable && objective) void apply('/goal edit ' + objective, closeEditor);
    }} onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing && !busy) {
        event.preventDefault();
        event.stopPropagation();
        closeEditor();
      }
    }}>
      <FlagIcon className="composer-goal-icon" aria-hidden="true" />
      <textarea aria-label={t.objective} value={draft} maxLength={4000} rows={1} readOnly={unavailable} autoFocus
        onChange={event => setDraft(event.currentTarget.value)} />
      <div className="composer-goal-actions">
        <button type="submit" title={t.save} aria-label={t.save} disabled={unavailable || !draft.trim()}>
          <CheckIcon aria-hidden="true" />
        </button>
        <button type="button" title={t.cancel} aria-label={t.cancel} disabled={busy} onClick={closeEditor}>
          <XMarkIcon aria-hidden="true" />
        </button>
      </div>
    </form>}
    {action === 'failed' && <p className="composer-goal-error" role="alert">{t.failed}</p>}
  </section>;
}
