import { type RefObject, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AdjustmentsHorizontalIcon, CheckCircleIcon, ChevronRightIcon, ClockIcon, LinkIcon, MinusCircleIcon, XMarkIcon,
} from '@heroicons/react/24/outline';

import { useLanguage } from '@/services/i18n';
import { presentedFiles } from '../../chat/delivery-cards';
import { WorkspaceFileIcon } from '../../shared/file-type-icon';
import './session-summary.css';

export type SummaryTab = 'subtasks' | 'deliverables';
type Task = NonNullable<Snapshot['subtasks']>[number];
type Message = Snapshot['messages'][number];
type File = ReturnType<typeof presentedFiles>[number];

const labels = {
  zh: {
    summary: '摘要', progress: '任务进度', outline: '会话大纲', deliverables: '交付文件', subtasks: '子任务', all: '查看全部',
    close: '关闭摘要', message: '消息', emptyFiles: '暂无交付文件', emptyTasks: '暂无子任务',
    pending: '待处理', in_progress: '进行中', running: '运行中', completed: '已完成', failed: '失败', stopped: '已停止', unknown: '状态未知',
  },
  en: {
    summary: 'Summary', progress: 'Task progress', outline: 'Conversation outline', deliverables: 'Delivered files', subtasks: 'Subtasks', all: 'View all',
    close: 'Close summary', message: 'Message', emptyFiles: 'No delivered files', emptyTasks: 'No subtasks',
    pending: 'Pending', in_progress: 'In progress', running: 'Running', completed: 'Completed', failed: 'Failed', stopped: 'Stopped', unknown: 'Unknown',
  },
};

function FileRows({ files, onOpen }: { files: readonly File[]; onOpen(path: string): void }) {
  return <ul className="session-summary-files">{files.map(file => {
    const name = file.path.split('/').at(-1) || file.path;
    return <li key={file.path}><button type="button" className="session-summary-row" title={file.path} onClick={() => onOpen(file.path)}>
      <WorkspaceFileIcon name={name} />
      <span className="session-summary-file"><span title={file.label ? file.path + ' · ' + file.label : undefined}>{name}</span></span>
    </button></li>;
  })}</ul>;
}

function SubtaskRows({ tasks }: { tasks: readonly Task[] }) {
  const t = labels[useLanguage()];
  const byId = new Map(tasks.map(task => [task.id, task]));
  return <ul className="session-summary-task-list">{tasks.map(task => {
    const parent = task.parentId ? byId.get(task.parentId) : undefined;
    return <li key={task.id} data-status={task.status}>
      <span className="session-summary-task-name" title={task.label}>
        {task.label}{parent && <small>{parent.label}</small>}
      </span>
      <small className="session-summary-status">{t[task.status]}</small>
    </li>;
  })}</ul>;
}

export function SummaryDetail({ tab, state, workspace, onOpenFile }: {
  tab: SummaryTab; state: Snapshot; workspace?: string; onOpenFile(path: string): void;
}) {
  const t = labels[useLanguage()];
  const tasks = state.subtasks ?? [];
  const files = tab === 'deliverables' ? presentedFiles(workspace, state.messages) : [];
  return <section className="session-summary-detail" aria-label={t[tab]}>
    {tab === 'subtasks'
      ? tasks.length ? <SubtaskRows tasks={tasks} /> : <p>{t.emptyTasks}</p>
      : files.length ? <FileRows files={files} onOpen={onOpenFile} /> : <p>{t.emptyFiles}</p>}
  </section>;
}

export function SessionSummary({ target, view, turns, state, workspace, onNavigate, onOpenTab, onOpenFile }: {
  target: HTMLElement | null;
  view: RefObject<HTMLDivElement>;
  turns: readonly { id: string; user?: Message }[];
  state: Snapshot;
  workspace?: string;
  onNavigate(): void;
  onOpenTab(tab: SummaryTab): void;
  onOpenFile(path: string): void;
}) {
  const t = labels[useLanguage()];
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
  if (!target || (!tasks.length && !progress.length && !turns.some(turn => turn.user) &&
      !state.messages.some(message => message.delivery?.files.some(file => file.kind === 'file')))) return null;
  const prompts = visible ? turns.filter(turn => turn.user) : [];
  const files = visible ? presentedFiles(workspace, state.messages) : [];
  const complete = progress.filter(task => task.status === 'completed').length;
  const taskCounts = (['running', 'completed', 'failed', 'stopped', 'pending', 'unknown'] as const).flatMap(status => {
    const count = tasks.filter(task => task.status === status).length;
    return count ? [{ status, count }] : [];
  });
  function openTab(tab: SummaryTab) {
    close();
    onOpenTab(tab);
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
            <span className="session-summary-counts" id="chat-summary-subtask-counts">
              {taskCounts.map(({ status, count }) => <span key={status} data-status={status}>{t[status]} {count}</span>)}
            </span>
            <ChevronRightIcon aria-hidden="true" />
          </button>
        </section>}
        {files.length > 0 && <section aria-labelledby="chat-summary-deliverables">
          <h3 id="chat-summary-deliverables">{t.deliverables}</h3>
          <FileRows files={files.slice(0, 3)} onOpen={path => { close(true); onOpenFile(path); }} />
          {files.length > 3 && <button type="button" className="session-summary-row session-summary-view-all"
            onClick={() => openTab('deliverables')}>
            <LinkIcon aria-hidden="true" />{t.all}
          </button>}
        </section>}
        {prompts.length > 0 && <section id="chat-outline" aria-labelledby="chat-summary-outline">
          <h3 id="chat-summary-outline">{t.outline}</h3>
          <ul>{prompts.map(({ id, user }, index) => {
            const label = user?.text || user?.attachments?.map(file => file.name).join(' · ') || t.message;
            return <li key={id}><button type="button" className="session-summary-row" title={label} onClick={() => {
              const message = view.current?.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(id) + '"]');
              if (message) {
                onNavigate();
                message.scrollIntoView({ block: 'center', behavior: 'instant' });
              }
              close(true);
            }}><small aria-hidden="true">{index + 1}</small><span className="session-summary-prompt">{label}</span></button></li>;
          })}</ul>
        </section>}
      </div>
    </aside>}
  </div>, target);
}
