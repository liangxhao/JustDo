import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChatBubbleLeftRightIcon, CheckIcon, ChevronDownIcon, ClipboardDocumentListIcon, CommandLineIcon, FlagIcon,
  LockClosedIcon, RectangleStackIcon, SparklesIcon, WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';

import { Preset, requiresDeveloperTools, type PresetId, type PresetSessionView } from '@shared/cowork/presets';
import { useLanguage } from '@/services/i18n';
import { useComposerMenu } from '../composer-menu';
import { planModeEnabled } from './preset-commands';
import './preset-controls.css';

const messages = {
  zh: {
    preset: '会话预设', standard: '标准', chat: '聊天', ptc: 'PTC', minimal: '精简', cordis: '创造',
    locked: '会话开始后固定当前预设',
    descriptions: {
      standard: '处理文件、代码和资料，按需调用已启用的工具。支持计划和目标。',
      chat: '适合问答、写作和讨论。只对话，不调用工具。',
      ptc: '按程序批量调用已启用的工具，筛选、整理或汇总结果。',
      minimal: '使用工作目录中的终端和图片读取工具。工具可用性取决于工作目录和权限。',
      cordis: '制作 Harness 插件，组合工具和提示词，定制预设。',
    },
    plan: '计划模式',
    goal: '目标', objective: '目标描述', save: '保存目标', pause: '暂停', resume: '继续', clear: '清除',
    close: '关闭', busy: '处理中…', failed: '操作未完成，请重试',
    active: '进行中', paused: '已暂停', blocked: '受阻', complete: '已完成',
  },
  en: {
    preset: 'Session preset', standard: 'Standard', chat: 'Chat', ptc: 'PTC', minimal: 'Minimal', cordis: 'Creator',
    locked: 'The preset is fixed after the conversation starts',
    descriptions: {
      standard: 'Work with files, code, and documents using enabled tools. Supports plans and goals.',
      chat: 'For questions, writing, and discussion without tool calls.',
      ptc: 'Call enabled tools in batches and filter, organize, or summarize their results.',
      minimal: 'Use the terminal and image reader. Availability depends on the working folder and permissions.',
      cordis: 'Build Harness plugins and combine tools and instructions into custom presets.',
    },
    plan: 'Plan mode',
    goal: 'Goal', objective: 'Objective', save: 'Save goal', pause: 'Pause', resume: 'Resume', clear: 'Clear',
    close: 'Close', busy: 'Working…', failed: 'The operation did not complete. Try again.',
    active: 'Active', paused: 'Paused', blocked: 'Blocked', complete: 'Complete',
  },
};

const presetIcons = {
  [Preset.Standard]: SparklesIcon,
  [Preset.Chat]: ChatBubbleLeftRightIcon,
  [Preset.Ptc]: RectangleStackIcon,
  [Preset.Minimal]: CommandLineIcon,
  [Preset.Creator]: WrenchScrewdriverIcon,
};

export function PresetLabel({ id }: { id: PresetId }) {
  const t = messages[useLanguage()];
  return <span id="chat-preset-label" className="chat-preset-label" data-preset={id}
    title={t.locked + ' · ' + t.descriptions[id]}>
    <LockClosedIcon aria-hidden="true" /><span>{t[id]}</span>
  </span>;
}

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
  const menuId = useId();
  const canSelect = state.selectable && !unavailable;
  const { trigger, menu, expanded, close, toggle, triggerKey, menuKey } = useComposerMenu(canSelect, 'left', 400);
  const CurrentIcon = presetIcons[state.id];
  const planning = planModeEnabled(state.plan);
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

  if (!state.selectable && !planning && !showGoal && !goal && !busy && !notice) return null;

  return <div className="preset-controls">
    {state.selectable && <button ref={trigger} id="composer-preset-picker" className="preset-trigger" type="button"
      data-preset={state.id} disabled={!canSelect} title={t.preset}
      aria-label={t.preset + ' · ' + t[state.id]} aria-haspopup="menu" aria-expanded={expanded}
      aria-controls={expanded ? menuId : undefined} onClick={toggle} onKeyDown={triggerKey}>
      <CurrentIcon aria-hidden="true" />
      <span>{t[state.id]}</span>
      <ChevronDownIcon aria-hidden="true" />
    </button>}
    {expanded && createPortal(<div ref={menu} id={menuId} className="composer-menu composer-preset-menu"
      role="menu" aria-label={t.preset} onKeyDown={menuKey}>
      {Object.values(Preset).filter(id => state.developerTools || !requiresDeveloperTools(id)).map(id => {
        const Icon = presetIcons[id];
        const selected = id === state.id;
        const descriptionId = menuId + '-' + id;
        return <button key={id} type="button" role="menuitemradio" tabIndex={-1} data-preset-option={id}
          aria-checked={selected} aria-label={t[id]} aria-describedby={descriptionId}
          onClick={() => { close(); if (!selected) void act(() => select(id)); }}>
          <Icon aria-hidden="true" />
          <span><strong>{t[id]}</strong><small id={descriptionId}>{t.descriptions[id]}</small></span>
          <span className="preset-selection-mark" aria-hidden="true">{selected && <CheckIcon />}</span>
        </button>;
      })}
    </div>, document.body)}
    {planning && <span id="preset-plan-status"><ClipboardDocumentListIcon aria-hidden="true" />{t.plan}</span>}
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
