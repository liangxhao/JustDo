import { useState } from 'react';
import { ClipboardDocumentListIcon, FlagIcon } from '@heroicons/react/24/outline';

import { Preset, isPresetId, type PresetId, type PresetSessionView } from '@shared/cowork/presets';
import { useLanguage } from '@/services/i18n';
import { planModeEnabled } from './preset-commands';
import './preset-controls.css';

const messages = {
  zh: {
    preset: '会话预设', standard: '标准', chat: '聊天', minimal: '精简', locked: '会话开始后固定当前预设',
    plan: '计划模式',
    goal: '目标', objective: '目标描述', save: '保存目标', pause: '暂停', resume: '继续', clear: '清除',
    close: '关闭', busy: '处理中…', failed: '操作未完成，请重试',
    active: '进行中', paused: '已暂停', blocked: '受阻', complete: '已完成',
  },
  en: {
    preset: 'Session preset', standard: 'Standard', chat: 'Chat', minimal: 'Minimal', locked: 'The preset is fixed after the conversation starts',
    plan: 'Plan mode',
    goal: 'Goal', objective: 'Objective', save: 'Save goal', pause: 'Pause', resume: 'Resume', clear: 'Clear',
    close: 'Close', busy: 'Working…', failed: 'The operation did not complete. Try again.',
    active: 'Active', paused: 'Paused', blocked: 'Blocked', complete: 'Complete',
  },
};

interface Props {
  state: PresetSessionView;
  disabled: boolean;
  allowPause?: boolean;
  goalOpen: boolean;
  onGoalOpen(open: boolean): void;
  select(id: PresetId): Promise<unknown>;
  run(line: string): Promise<string | undefined>;
}

export function PresetControls({ state, disabled, allowPause, goalOpen, onGoalOpen, select, run }: Props) {
  const t = messages[useLanguage()];
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [objective, setObjective] = useState<string>();
  const unavailable = disabled || busy;
  const showGoal = !!state.plan && goalOpen;
  const goal = state.goal;
  const draft = objective ?? goal?.objective ?? '';

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await action();
      if (typeof result === 'string') setNotice(result);
    } catch {
      setNotice(t.failed);
    } finally {
      setBusy(false);
    }
  }

  return <div className="preset-controls">
    <select aria-label={t.preset} value={state.id} disabled={unavailable || !state.selectable}
      title={state.selectable ? t.preset : t.locked} onChange={event => {
        const id = event.currentTarget.value;
        if (isPresetId(id)) void act(() => select(id));
      }}>
      <option value={Preset.Standard}>{t.standard}</option>
      <option value={Preset.Chat}>{t.chat}</option>
      <option value={Preset.Minimal}>{t.minimal}</option>
    </select>
    {planModeEnabled(state.plan) && <span id="preset-plan-status"><ClipboardDocumentListIcon aria-hidden="true" />{t.plan}</span>}
    {goal && <button className="icon-button" type="button" aria-label={t.goal} title={t.goal} aria-expanded={showGoal}
      onClick={() => onGoalOpen(!showGoal)}><FlagIcon aria-hidden="true" /></button>}
    {showGoal && <form className="preset-goal" onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        onGoalOpen(false);
      }
    }} onSubmit={event => {
      event.preventDefault();
      const text = draft.trim().replace(/\s+/gu, ' ');
      if (!unavailable && text) void act(async () => {
        const result = await run(goal ? '/goal edit ' + text : '/goal ' + text);
        setObjective(undefined);
        return result;
      });
    }}>
      <label>{t.objective}<textarea value={draft} maxLength={4000} rows={3} disabled={unavailable} autoFocus
        onChange={event => setObjective(event.currentTarget.value)} /></label>
      {goal && <div>{t[goal.phase]}{goal.blockedReason && <p>{goal.blockedReason}</p>}</div>}
      <div className="preset-goal-actions">
        <button type="submit" disabled={unavailable || !draft.trim()}>{t.save}</button>
        {goal?.phase === 'active' && <button type="button" disabled={busy || (disabled && !allowPause)}
          onClick={() => void act(() => run('/goal pause'))}>{t.pause}</button>}
        {(goal?.phase === 'paused' || goal?.phase === 'blocked') && <button type="button" disabled={unavailable}
          onClick={() => void act(() => run('/goal resume'))}>{t.resume}</button>}
        {goal && <button type="button" disabled={unavailable} onClick={() => void act(() => run('/goal clear'))}>{t.clear}</button>}
        <button type="button" id="close-goal-editor" onClick={() => onGoalOpen(false)}>{t.close}</button>
      </div>
    </form>}
    {(busy || notice) && <output className="preset-notice" aria-live="polite">{busy ? t.busy : notice}</output>}
  </div>;
}
