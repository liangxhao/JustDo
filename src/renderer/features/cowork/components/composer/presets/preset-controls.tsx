import { useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ChatBubbleLeftRightIcon, CheckIcon, ChevronDownIcon, ClipboardDocumentListIcon, CommandLineIcon,
  LockClosedIcon, RectangleStackIcon, SparklesIcon, WrenchScrewdriverIcon, XMarkIcon,
} from '@heroicons/react/24/outline';

import { Preset, requiresDeveloperTools, type PresetId, type PresetSessionView } from '@shared/cowork/presets';
import { useLanguage } from '@/services/i18n';
import { useComposerMenu } from '../composer-menu';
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
    plan: '计划模式', exitPlan: '退出计划模式',
    busy: '处理中…', failed: '操作未完成，请重试',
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
    plan: 'Plan mode', exitPlan: 'Leave plan mode',
    busy: 'Working…', failed: 'The operation did not complete. Try again.',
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

export function PlanModeChip({ disabled, exit }: { disabled: boolean; exit(): void }) {
  const t = messages[useLanguage()];
  return <button id="preset-plan-status" className="preset-plan-chip" type="button"
    disabled={disabled} aria-label={t.exitPlan} title={t.exitPlan} onClick={exit}>
    <ClipboardDocumentListIcon aria-hidden="true" />
    <span>{t.plan}</span><XMarkIcon aria-hidden="true" />
  </button>;
}

interface Props {
  state: PresetSessionView;
  disabled: boolean;
  projectPicker?: ReactNode;
  showPicker: boolean;
  select(id: PresetId): Promise<unknown>;
}

export function PresetControls({ state, disabled, projectPicker, showPicker, select }: Props) {
  const t = messages[useLanguage()];
  const [action, setAction] = useState<'busy' | 'failed'>();
  const busy = action === 'busy';
  const menuId = useId();
  const showSelection = showPicker && state.selectable;
  const canSelect = showSelection && !disabled && !busy;
  const { trigger, menu, expanded, close, toggle, triggerKey, menuKey } = useComposerMenu(canSelect, 'left', 400);
  const CurrentIcon = presetIcons[state.id];

  async function selectPreset(id: PresetId) {
    setAction('busy');
    try {
      await select(id);
      setAction(undefined);
    } catch {
      setAction('failed');
    }
  }

  return <>
    {(projectPicker || showSelection) && <div className="composer-context-pickers">
      {projectPicker}
      {showSelection && <button ref={trigger} id="composer-preset-picker" className="composer-context-trigger" type="button"
        data-preset={state.id} disabled={!canSelect} title={t[state.id]}
        aria-label={t.preset + ' · ' + t[state.id]} aria-haspopup="menu" aria-expanded={expanded}
        aria-controls={expanded ? menuId : undefined} onClick={toggle} onKeyDown={triggerKey}>
        <CurrentIcon aria-hidden="true" />
        <span>{t[state.id]}</span>
        <ChevronDownIcon aria-hidden="true" />
      </button>}
    </div>}
    {expanded && createPortal(<div ref={menu} id={menuId} className="composer-menu composer-preset-menu"
      role="menu" aria-label={t.preset} onKeyDown={menuKey}>
      {Object.values(Preset).filter(id => state.developerTools || !requiresDeveloperTools(id)).map(id => {
        const Icon = presetIcons[id];
        const selected = id === state.id;
        const descriptionId = menuId + '-' + id;
        return <button key={id} type="button" role="menuitemradio" tabIndex={-1} data-preset-option={id}
          aria-checked={selected} aria-label={t[id]} aria-describedby={descriptionId}
          onClick={() => { close(); if (!selected) void selectPreset(id); }}>
          <Icon aria-hidden="true" />
          <span><strong>{t[id]}</strong><small id={descriptionId}>{t.descriptions[id]}</small></span>
          <span className="preset-selection-mark" aria-hidden="true">{selected && <CheckIcon />}</span>
        </button>;
      })}
    </div>, document.body)}
    {action && <output className="preset-notice" role="status">{busy ? t.busy : t.failed}</output>}
  </>;
}
