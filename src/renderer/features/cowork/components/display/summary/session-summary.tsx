import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AdjustmentsHorizontalIcon, CheckCircleIcon, ClockIcon, LinkIcon, MinusCircleIcon, XMarkIcon,
} from '@heroicons/react/24/outline';

import { useLanguage } from '@/services/i18n';
import { type SessionView, SessionSubtaskStatus } from '@shared/protocol.js';
import { useAttachmentPreview } from '../../composer/attachments/attachments';
import { WorkspaceFileIcon } from '../../shared/file-type-icon';
import SubagentIcon from '../../subagents/SubagentIcon';
import { summaryFiles, type SummaryFile, type SummaryFileTab } from './session-summary-resources';
import './session-summary.css';

export type SummaryTab = 'subtasks' | SummaryFileTab;

const labels = {
  zh: {
    summary: '摘要', progress: '任务进度', deliverables: '输出内容', sources: '来源', subtasks: '子智能体', all: '查看全部',
    close: '关闭摘要', empty: '暂无', emptyDeliverables: '暂无输出内容', emptySources: '暂无来源',
    pending: '待处理', in_progress: '进行中', completed: '已完成',
    subtaskCounts: { running: '运行中', pending: '待处理', failed: '失败', stopped: '停止', completed: '完成', unknown: '状态未知' },
  },
  en: {
    summary: 'Summary', progress: 'Task progress', deliverables: 'Outputs', sources: 'Sources', subtasks: 'Subagents', all: 'View all',
    close: 'Close summary', empty: 'None', emptyDeliverables: 'No outputs', emptySources: 'No sources',
    pending: 'Pending', in_progress: 'In progress', completed: 'Completed',
    subtaskCounts: { running: 'running', pending: 'pending', failed: 'failed', stopped: 'stopped', completed: 'completed', unknown: 'unknown' },
  },
};

const subtaskStatusOrder = [
  SessionSubtaskStatus.Running, SessionSubtaskStatus.Pending, SessionSubtaskStatus.Failed,
  SessionSubtaskStatus.Stopped, SessionSubtaskStatus.Completed, SessionSubtaskStatus.Unknown,
];

function FileRows({ files, sessionId, onOpen }: {
  files: readonly SummaryFile[]; sessionId: string; onOpen(path: string): void;
}) {
  const { open, loading, feedback } = useAttachmentPreview();
  return <>
    <ul className="session-summary-files">{files.map(file => {
      const path = 'path' in file ? file.path : undefined;
      const key = 'path' in file ? 'path:' + file.path : JSON.stringify([file.messageId, file.index]);
      return <li key={key}><button type="button" className="session-summary-row" title={path ?? file.name}
        disabled={!path && loading} onClick={() => {
          if ('path' in file) onOpen(file.path);
          else void open(() => window.harness.preview(sessionId, file.messageId, file.index));
        }}>
        <WorkspaceFileIcon name={file.name} />
        <span className="session-summary-file"><span title={'path' in file && file.label ? file.path + ' · ' + file.label : undefined}>
          {file.name}
        </span></span>
      </button></li>;
    })}</ul>
    {feedback}
  </>;
}

export function SummaryFiles({ tab, state, workspace, onOpenFile }: {
  tab: SummaryFileTab; state: SessionView; workspace?: string; onOpenFile(path: string): void;
}) {
  const t = labels[useLanguage()];
  const files = summaryFiles(tab, state.messages, workspace);
  return <section className="session-summary-detail" aria-label={t[tab]}>
    {files.length ? <FileRows files={files} sessionId={state.sessionId} onOpen={onOpenFile} /> :
      <p>{tab === 'sources' ? t.emptySources : t.emptyDeliverables}</p>}
  </section>;
}

export function SessionSummary({ target, state, workspace, onOpenTab, onOpenFile }: {
  target: HTMLElement | null;
  state: SessionView;
  workspace?: string;
  onOpenTab(tab: SummaryTab): void;
  onOpenFile(path: string): void;
}) {
  const language = useLanguage();
  const t = labels[language];
  const [visible, setVisible] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  function close(restoreFocus = false) {
    setVisible(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!visible || !target) return;
    panel.current?.focus({ preventScroll: true });
    const pointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setVisible(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setVisible(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', pointer);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', pointer);
      document.removeEventListener('keydown', key);
    };
  }, [target, visible]);

  const tasks = state.subtasks ?? [];
  const progress = state.taskProgress ?? [];
  if (!target) return null;
  const complete = progress.filter(task => task.status === 'completed').length;
  const counts = new Map<SessionSubtaskStatus, number>();
  if (visible) for (const task of tasks) {
    counts.set(task.status, (counts.get(task.status) ?? 0) + 1);
  }
  const visibleStatuses = subtaskStatusOrder.filter(status => counts.has(status));
  function openTab(tab: SummaryTab) {
    close();
    onOpenTab(tab);
  }
  function fileSection(tab: SummaryFileTab) {
    const files = summaryFiles(tab, state.messages, workspace);
    if (tab === 'sources' && !files.length) return null;
    const id = 'chat-summary-' + tab;
    return <section aria-labelledby={id}>
      <h3 id={id}>{t[tab]}{!files.length && <small>{t.empty}</small>}</h3>
      {files.length > 0 && <FileRows files={files.slice(0, 3)} sessionId={state.sessionId}
        onOpen={path => { close(true); onOpenFile(path); }} />}
      {files.length > 3 && <button type="button" className="session-summary-row session-summary-view-all"
        onClick={() => openTab(tab)}>
        <LinkIcon aria-hidden="true" />{t.all}
      </button>}
    </section>;
  }
  return createPortal(<div className="session-summary-anchor" ref={container}>
    <button ref={trigger} id="chat-summary-toggle" type="button" title={t.summary} aria-label={t.summary}
      aria-haspopup="dialog" aria-expanded={visible} aria-controls={visible ? 'chat-summary' : undefined}
      onClick={() => setVisible(current => !current)}><AdjustmentsHorizontalIcon aria-hidden="true" /></button>
    {visible && <aside ref={panel} id="chat-summary" className="session-summary" aria-labelledby="chat-summary-title"
      role="dialog" tabIndex={-1}>
      <div className="session-summary-header">
        <h2 id="chat-summary-title">{t.summary}</h2>
        <button type="button" aria-label={t.close} onClick={() => close(true)}><XMarkIcon aria-hidden="true" /></button>
      </div>
      <div className="session-summary-body">
        {progress.length > 0 && <section aria-labelledby="chat-summary-progress">
          <h3 id="chat-summary-progress">{t.progress}<small>{complete}/{progress.length}</small></h3>
          <ul className="session-summary-progress">{progress.map(item => {
            const Icon = item.status === 'completed' ? CheckCircleIcon : item.status === 'in_progress' ? ClockIcon : MinusCircleIcon;
            return <li key={item.content} data-status={item.status}>
              <Icon aria-hidden="true" /><span>{item.content}</span><small className="session-summary-status">{t[item.status]}</small>
            </li>;
          })}</ul>
        </section>}
        {tasks.length > 0 && <section aria-labelledby="chat-summary-subtasks">
          <h3 id="chat-summary-subtasks">{t.subtasks}</h3>
          <button type="button" id="chat-summary-open-subtasks" className="session-summary-row" aria-labelledby="chat-summary-subtasks"
            aria-describedby="chat-summary-subtask-counts" onClick={() => openTab('subtasks')}>
            <span className="session-summary-task-icons" aria-hidden="true">
              {tasks.slice(0, 3).map(task => <SubagentIcon key={task.id} identity={task.id} size={16} />)}
            </span>
            <span className="session-summary-counts" id="chat-summary-subtask-counts">
              {visibleStatuses.map((status, index) => <span key={status} data-status={status}>
                {counts.get(status)} {t.subtaskCounts[status]}
                {index < visibleStatuses.length - 1 && <span className="session-summary-count-separator">{language === 'zh' ? '、' : ', '}</span>}
              </span>)}
            </span>
          </button>
        </section>}
        {fileSection('deliverables')}
        {fileSection('sources')}
      </div>
    </aside>}
  </div>, target);
}
