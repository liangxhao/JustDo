import {
  ArrowPathIcon, CalendarDaysIcon, ChatBubbleLeftRightIcon, CheckIcon, ClockIcon, Cog6ToothIcon,
  InboxIcon, InformationCircleIcon, MagnifyingGlassIcon, PencilSquareIcon, PlayIcon, PlusIcon,
  TrashIcon, UserIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';

import { StaticMarkdown } from '@/features/cowork/components/chat/markdown';
import { i18nService } from '@/services/i18n';
import {
  Delivery, maxScheduleInterval, maxScheduleName, maxScheduleText,
  type Schedule, type ScheduleController, type ScheduleResult, type ScheduleRule,
} from '@/features/scheduled-tasks/schedules';
import './schedule-page.css';

const labels = {
  zh: {
    title: '定时任务', tasks: '任务', inbox: '收件箱', taskHint: '通过定时任务自动化 AI 工作流',
    inboxTitle: '执行收件箱', inboxHint: '集中查看任务的提交记录及需要处理的异常',
    refresh: '刷新', create: '新建任务', createFirst: '创建第一个任务', empty: '暂无定时任务',
    emptyHint: '按计划向指定对话发送消息，也可以为任务创建新对话。', search: '搜索任务名称或内容', custom: '自定义任务',
    customHint: '在此管理、编辑和运行你创建的任务', noMatch: '没有符合条件的任务', clear: '清除筛选',
    all: '全部', active: '已启用', paused: '已暂停', failed: '未确认', unread: '未读', markAll: '全部已读',
    emptyInbox: '暂无执行结果', emptyUnread: '没有未读执行结果', allTasks: '全部任务',
    unknown: '发送未确认', sent: '已提交', skipped: '已跳过', cron: 'Cron', rrule: 'RRULE',
    target: '任务目标', original: '指定对话', newOnce: '创建并复用任务对话', newEach: '每次创建新对话',
    expression: '表达式', timeZone: '时区',
    run: '立即运行', history: '运行历史', edit: '编辑任务', remove: '删除任务', details: '运行详情',
    read: '标为已读', deleteResult: '删除执行结果', openChat: '查看原对话', close: '关闭', back: '返回对话',
    cancel: '取消', save: '保存更改', next: '下次运行', last: '上次运行', none: '暂无运行记录',
    createTitle: '创建任务', editorHint: '设置任务内容和执行计划', name: '任务名称', namePlaceholder: '例如：早间简报',
    prompt: '消息 / 提示词', promptPlaceholder: '需要助手做什么？', schedule: '调度计划', when: '本地时间',
    once: '单次', recurring: '周期', daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月',
    interval: '固定间隔', intervalMinutes: '间隔（分钟）', minutes: '分钟', enabledNow: '立即启用', enabledHint: '保存后按计划运行',
    settings: '定时任务设置', autoRun: '启用自动调度',
    autoHint: '关闭后暂停自动触发。任务和各自的启用状态会保留，仍可立即运行。',
    autoPaused: '自动调度已暂停。可在右上角的定时任务设置中重新启用。',
    needsConfirmation: '上次退出时有任务的投递状态可能未确认。核对原对话后，可在定时任务设置中恢复调度。',
    enableFailed: '无法启用此任务，请检查本地存储。已过期的单次任务需修改执行时间。',
    today: '今天', yesterday: '昨天',
    bound: '关联对话', currentChat: '当前对话', future: '请选择未来的有效时间，间隔须为正整数。',
    unavailable: '请先打开一个可用的对话，再新建任务。',
    failedStore: '无法读写任务。请检查本地存储后刷新。',
    saveFailed: '未能保存任务。请检查输入和本地存储。',
    runTitle: '立即运行任务', runHint: '将在关联对话发送下列消息，本次运行不改变原计划。',
    runUnavailable: '请等当前操作完成后再运行。',
    notRun: '无法立即运行，请检查关联对话和收件箱。',
    deleteTaskHint: '删除此任务后，将取消未来的安排。已有记录仍可在收件箱查看。',
    deleteReceiptHint: '删除此条记录后，原对话和任务计划仍会保留。',
    automatic: '定时触发', manual: '手动运行', receiptTime: '尝试时间', trigger: '触发方式', state: '状态',
    sentHint: '消息已被对话接纳。可以打开原对话查看实际回复。',
    resultReply: '对话回复',
    skippedHint: '这一轮未发送。详情以计划和当时的会话可用状态为准。',
    unknownHint: '可能已发送。请先查看原对话。',
    confirm: '删除', record: '条', originalTask: '历史任务',
  },
  en: {
    title: 'Scheduled Tasks', tasks: 'Tasks', inbox: 'Inbox', taskHint: 'Automate AI workflows with scheduled tasks',
    inboxTitle: 'Execution Inbox', inboxHint: 'Review task submissions and entries that need attention',
    refresh: 'Refresh', create: 'New Task', createFirst: 'Create Your First Task', empty: 'No scheduled tasks',
    emptyHint: 'Schedule a message for a linked chat or create a chat for the task.', search: 'Search task name or content',
    custom: 'Custom tasks', customHint: 'Manage, edit and run your scheduled tasks here',
    noMatch: 'No tasks match these filters', clear: 'Clear filters', all: 'All', active: 'Enabled', paused: 'Paused',
    failed: 'Unconfirmed', unread: 'Unread', markAll: 'Mark all as read', emptyInbox: 'No execution results',
    emptyUnread: 'No unread results', allTasks: 'All tasks', unknown: 'Submission unconfirmed', sent: 'Submitted',
    skipped: 'Skipped', cron: 'Cron', rrule: 'RRULE', target: 'Destination', original: 'Linked conversation',
    newOnce: 'Create and reuse conversation', newEach: 'Create a conversation each time', expression: 'Expression', timeZone: 'Time zone',
    run: 'Run Now', history: 'Run History', edit: 'Edit Task', remove: 'Delete Task',
    details: 'Run Details', read: 'Mark as read', deleteResult: 'Delete result', openChat: 'Open original chat',
    close: 'Close', back: 'Return to chat', cancel: 'Cancel', save: 'Save Changes', next: 'Next', last: 'Last',
    none: 'No run history', createTitle: 'Create Task', editorHint: 'Define the message and its schedule',
    name: 'Task name', namePlaceholder: 'For example, Morning Briefing', prompt: 'Message / Prompt',
    promptPlaceholder: 'What should the assistant do?', schedule: 'Schedule', when: 'Local time',
    once: 'Once', recurring: 'Recurring', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', monthly: 'Monthly',
    interval: 'Fixed interval', intervalMinutes: 'Interval (minutes)', minutes: 'minutes', enabledNow: 'Enable immediately',
    settings: 'Scheduler Settings', autoRun: 'Enable automatic scheduling',
    autoHint: 'Pause automatic runs while preserving your tasks and their enabled states. Run Now remains available.',
    autoPaused: 'Automatic scheduling is paused. Use Scheduler Settings to resume it.',
    needsConfirmation: 'A delivery may be unconfirmed after the last exit. Review the original chat before resuming in Scheduler Settings.',
    enableFailed: 'Could not enable this task. Check local storage and reschedule any expired one-time task.',
    today: 'Today', yesterday: 'Yesterday',
    enabledHint: 'Start running on schedule after saving', bound: 'Linked chat', currentChat: 'Current chat',
    future: 'Choose a valid future time and enter a positive whole-number interval.',
    unavailable: 'Open an available chat before creating a task.',
    failedStore: 'Cannot read or write tasks. Check local storage and refresh.',
    saveFailed: 'The task could not be saved. Check the inputs and local storage.',
    runTitle: 'Run Task Now', runHint: 'Send this message to the linked chat and keep its existing schedule.',
    runUnavailable: 'Wait for the current operation to finish.',
    notRun: 'The task could not run. Check the linked chat and the Inbox.',
    deleteTaskHint: 'Deleting this task cancels future runs. Existing entries remain in the Inbox.',
    deleteReceiptHint: 'Deleting this entry keeps the chat and task schedule.',
    automatic: 'Scheduled', manual: 'Manual', receiptTime: 'Attempted at', trigger: 'Trigger', state: 'Status',
    sentHint: 'The chat accepted the message. Open the original chat to see the actual reply.',
    resultReply: 'Conversation reply',
    skippedHint: 'The message was skipped. Check the schedule and chat availability.',
    unknownHint: 'The message may have been sent. Check the original chat before running again.',
    confirm: 'Delete', record: 'entries', originalTask: 'Historical task',
  },
};

type Copy = typeof labels.en | typeof labels.zh;
type Language = keyof typeof labels;
type Tab = 'tasks' | 'inbox';
type Filter = 'all' | 'active' | 'paused' | 'failed';
type Overlay = { kind: 'create'; sessionId: string } | { kind: 'settings' } |
  { kind: 'edit' | 'run' | 'deleteTask' | 'history'; id: string } |
  { kind: 'details' | 'deleteResult'; id: string };
const cycles = ['daily', 'weekdays', 'weekly', 'monthly', 'interval', 'cron', 'rrule'] as const;

function localTime(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}

function timeLabel(at: number, language: Language) {
  return new Date(at).toLocaleString(language, { dateStyle: 'short', timeStyle: 'medium' });
}

function describeRule(rule: ScheduleRule, t: Copy) {
  return rule.kind === 'interval' ? `${t.interval} · ${rule.minutes} ${t.minutes}` : t[rule.kind];
}

function dayLabel(date: string, language: Language, t: Copy) {
  const yesterday = new Date();
  const today = localTime(+yesterday).slice(0, 10);
  if (date === today) return t.today;
  yesterday.setDate(yesterday.getDate() - 1);
  return date === localTime(+yesterday).slice(0, 10) ? t.yesterday :
    new Date(date + 'T12:00').toLocaleDateString(language, { dateStyle: 'medium' });
}

function newTime() {
  return Math.ceil(Date.now() / 60000) * 60000 + 60000;
}

function ScheduleModal({ id, title, subtitle, closeLabel, onClose, children }: {
  id?: string;
  title: string;
  subtitle?: string;
  closeLabel: string;
  onClose(): void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const trigger = document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>('[data-schedule-focus]')?.focus();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  return <dialog id={id} ref={dialog} className="schedule-modal" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="schedule-modal-header">
      <div><h2 id={heading}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
      <button type="button" className="schedule-modal-close" aria-label={closeLabel} onClick={onClose}>
        <XMarkIcon />
      </button>
    </header>
    {children}
  </dialog>;
}

function Editor({ task, controller, sessionId, sessionTitle, t, onClose }: {
  task?: Schedule;
  controller: ScheduleController;
  sessionId: string;
  sessionTitle: string | undefined;
  t: Copy;
  onClose(): void;
}) {
  const [name, setName] = useState(task?.name ?? '');
  const [text, setText] = useState(task?.text ?? '');
  const [time, setTime] = useState(() => localTime(task?.at ?? newTime()));
  const [kind, setKind] = useState<ScheduleRule['kind']>(task?.rule.kind ?? 'once');
  const [interval, setInterval] = useState(task?.rule.kind === 'interval' ? String(task.rule.minutes) : '60');
  const [expression, setExpression] = useState(task?.rule.kind === 'cron' || task?.rule.kind === 'rrule' ? task.rule.expression : '');
  const [timeZone, setTimeZone] = useState(() =>
    task?.rule.kind === 'cron' ? task.rule.timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [target, setTarget] = useState(task?.target ?? 'session');
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(task?.enabled ?? true);
  const [error, setError] = useState<'future' | 'saveFailed'>();
  const mode = kind === 'once' ? 'once' : 'recurring';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const rule: ScheduleRule = kind === 'interval' ? { kind, minutes: Number(interval) }
      : kind === 'cron' ? { kind, expression: expression.trim(), timeZone: timeZone.trim() }
        : kind === 'rrule' ? { kind, expression } : { kind };
    const at = task && time === localTime(task.at) ? task.at : new Date(time).getTime();
    const unchanged = !!task && at === task.at && kind === task.rule.kind &&
      (rule.kind !== 'interval' || (task.rule.kind === 'interval' && rule.minutes === task.rule.minutes));
    if (!Number.isFinite(at) || (kind === 'once' && !unchanged && at <= Date.now()) ||
        (rule.kind === 'interval' && (!Number.isSafeInteger(rule.minutes) || rule.minutes < 1 || rule.minutes > maxScheduleInterval))) {
      setError('future');
      return;
    }
    if (!text.trim()) return;
    const title = name.trim() || (task?.name ?? text.trim().split(/\r?\n/u)[0].slice(0, maxScheduleName));
    setSaving(true);
    const saved = await controller.save({ sessionId: target === 'session' ? sessionId || undefined : undefined,
      id: task?.id, revision: task?.revision, name: title, text: text.trim(), at, enabled, rule, target });
    setSaving(false);
    if (!saved) {
      setError('saveFailed');
      return;
    }
    onClose();
  }

  return <ScheduleModal id="schedule-editor" title={task ? t.edit : t.createTitle} subtitle={t.editorHint}
    closeLabel={t.close} onClose={onClose}>
    <form onSubmit={event => void submit(event)}>
      <div className="schedule-modal-body schedule-editor-fields">
        <label>{t.name}<input id="schedule-name" data-schedule-focus value={name} maxLength={maxScheduleName}
          placeholder={t.namePlaceholder} onChange={event => { setName(event.target.value); setError(undefined); }} /></label>
        <label>{t.prompt}<textarea id="schedule-text" required rows={3} maxLength={maxScheduleText} value={text} placeholder={t.promptPlaceholder}
          onChange={event => { setText(event.target.value); setError(undefined); }} /></label>
        <fieldset>
          <legend>{t.schedule}</legend>
          <div className="schedule-option-row schedule-filter-buttons">
            <button type="button" aria-pressed={mode === 'recurring'} onClick={() => { if (kind === 'once') setKind('daily'); }}>
              {t.recurring}
            </button>
            <button type="button" aria-pressed={mode === 'once'} onClick={() => setKind('once')}>{t.once}</button>
          </div>
          {mode === 'recurring' && <div className="schedule-option-row schedule-filter-buttons">
            {cycles.map(cycle => <button key={cycle} type="button" aria-pressed={kind === cycle}
              onClick={() => { setKind(cycle); setError(undefined); }}>{t[cycle]}</button>)}
          </div>}
          {kind === 'interval' && <label className="schedule-interval">{t.intervalMinutes}
            <input id="schedule-interval" type="number" min="1" max={maxScheduleInterval} step="1" required value={interval}
              onChange={event => { setInterval(event.target.value); setError(undefined); }} />
          </label>}
          {kind === 'cron' || kind === 'rrule' ? <label>{t.expression}<textarea required value={expression} maxLength={4096}
            onChange={event => { setExpression(event.target.value); setError(undefined); }} /></label>
            : kind !== 'interval' && <label>{t.when}<input id="schedule-time" type="datetime-local" required step={1} value={time}
              onChange={event => { setTime(event.target.value); setError(undefined); }} /></label>}
          {kind === 'cron' && <label>{t.timeZone}<input required value={timeZone} maxLength={100} placeholder="Asia/Shanghai"
            onChange={event => { setTimeZone(event.target.value); setError(undefined); }} /></label>}
        </fieldset>
        <label>{t.target}<select value={target} onChange={event => {
          const value = event.target.value;
          if (value === 'session' || value === 'new_once' || value === 'new') setTarget(value);
        }}><option value="session">{t.original}</option><option value="new_once">{t.newOnce}</option>
          <option value="new">{t.newEach}</option></select></label>
        {target === 'session' && <p className="schedule-bound"><UserIcon />{t.bound} · {sessionTitle || t.currentChat}</p>}
        <div className="schedule-enable">
          <div><label htmlFor="schedule-enabled">{t.enabledNow}</label><p>{t.enabledHint}</p></div>
          <button id="schedule-enabled" type="button" className="schedule-switch" role="switch"
            aria-label={t.enabledNow} aria-checked={enabled} onClick={() => setEnabled(!enabled)}>
            <i aria-hidden="true" />
          </button>
        </div>
        {error && <p className="schedule-alert" role="alert">{t[error]}</p>}
      </div>
      <footer>
        <button type="button" className="schedule-action" onClick={onClose}>{t.cancel}</button>
        <button type="submit" id="schedule-save" className="schedule-action" data-primary disabled={saving || !text.trim() || !time}>
          {task ? t.save : t.createTitle}
        </button>
      </footer>
    </form>
  </ScheduleModal>;
}

function TaskCard({ task, sessionTitle, last, language, t, ready, disabled, onAction, onToggle, onOpenSession }: {
  task: Schedule;
  sessionTitle: string | undefined;
  last?: ScheduleResult;
  language: Language;
  t: Copy;
  ready: boolean;
  disabled: boolean;
  onToggle(): void;
  onOpenSession?(): void;
  onAction(kind: 'run' | 'history' | 'edit' | 'deleteTask'): void;
}) {
  const next = [describeRule(task.rule, t), task.enabled ? t.next + ' · ' + timeLabel(task.at, language) : undefined]
    .filter(Boolean).join(' · ');
  return <article className="schedule-card" data-schedule-id={task.id} data-paused={!task.enabled}>
    <header>
      <span className="schedule-card-icon"><ClockIcon /></span>
      <h3 title={task.name}>{task.name}</h3>
      <button type="button" className="schedule-switch" role="switch" data-schedule-action="toggle"
        aria-label={task.name + ' · ' + (task.enabled ? t.active : t.paused)} aria-checked={task.enabled}
        disabled={disabled} onClick={onToggle}>{task.enabled ? t.active : t.paused}<i aria-hidden="true" /></button>
    </header>
    <div className="schedule-card-info">
      <UserIcon />{onOpenSession ? <button type="button" className="schedule-card-chat" data-schedule-action="open-chat"
        title={t.openChat} aria-label={t.openChat + ' · ' + (sessionTitle || t.currentChat)}
        onClick={onOpenSession}>{sessionTitle || t.currentChat}</button>
        : <span title={sessionTitle}>{sessionTitle || t.currentChat}</span>}
      <CalendarDaysIcon /><span title={next}>{next}</span>
      <ChatBubbleLeftRightIcon /><span className="schedule-card-prompt" title={task.text}>{task.text}</span>
      {last && <><ClockIcon /><span title={timeLabel(last.at, language)}>{t.last} · {timeLabel(last.at, language)} · {t[last.status]}</span></>}
    </div>
    <footer>
      <button type="button" data-schedule-action="run" disabled={!ready} title={!ready ? t.runUnavailable : undefined}
        onClick={() => onAction('run')}><PlayIcon />{t.run}</button>
      <button type="button" data-schedule-action="history" onClick={() => onAction('history')}><ClockIcon />{t.history}</button>
      <span className="schedule-spacer" />
      <button type="button" className="schedule-icon-only" data-schedule-action="edit" title={t.edit}
        aria-label={t.edit + ' · ' + task.name} disabled={disabled} onClick={() => onAction('edit')}><PencilSquareIcon /></button>
      <button type="button" className="schedule-icon-only" data-schedule-action="delete" title={t.remove}
        aria-label={t.remove + ' · ' + task.name} disabled={disabled} onClick={() => onAction('deleteTask')}><TrashIcon /></button>
    </footer>
  </article>;
}

function Empty({ title, text, action, filtered }: { title: string; text?: string; action?: ReactNode; filtered?: boolean }) {
  return <div className="schedule-empty" data-filtered={filtered || undefined}>
    {filtered ? <MagnifyingGlassIcon /> : <ClockIcon />}
    <h2>{title}</h2>{text && <p>{text}</p>}{action}
  </div>;
}

function RefreshButton({ label, onRefresh, iconOnly = false }: { label: string; onRefresh(): void; iconOnly?: boolean }) {
  return <button type="button" className="schedule-action" aria-label={label} title={label} onClick={onRefresh}>
    <ArrowPathIcon />{!iconOnly && label}
  </button>;
}

function ScheduleResultPreview({ sessionId, taskId, resultId, label, targetRunning }: {
  sessionId: string; taskId: string; resultId: string; label: string; targetRunning: boolean;
}) {
  const [text, setText] = useState<string>();
  useEffect(() => {
    if (text !== undefined) return;
    let current = true;
    void window.harness.scheduleResult(sessionId, taskId, resultId).then(result => {
      if (current) setText(result);
    }, () => {});
    return () => { current = false; };
  }, [sessionId, taskId, resultId, targetRunning, text]);
  return text ? <section className="schedule-result-reply">
    <h3>{label}</h3>
    <StaticMarkdown text={text} />
  </section> : null;
}

export interface SchedulePageProps {
  controller: ScheduleController;
  sessionId: string;
  sessionTitle(sessionId: string): string | undefined;
  canCreate: boolean;
  canRun: boolean;
  awaitingUser?: boolean;
  sessionRunning(sessionId: string): boolean;
  onClose(): void;
  onOpenSession(sessionId: string): void;
  canOpenSession?(sessionId: string): boolean;
}

export function SchedulePage({
  controller, sessionId, sessionTitle, canCreate, canRun, awaitingUser, sessionRunning, onClose, onOpenSession, canOpenSession,
}: SchedulePageProps) {
  const language = i18nService.getLanguage();
  const t = labels[language];
  const { tasks, results, failed, unread, autoEnabled, confirmationRequired } = controller;
  const [tab, selectTab] = useState<Tab>('tasks');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [readFilter, setReadFilter] = useState(false);
  const [resultTask, setResultTask] = useState('');
  const [overlay, setOverlay] = useState<Overlay>();
  const [running, setRunning] = useState(false);
  const [actionError, setActionError] = useState<'notRun' | 'enableFailed' | 'failedStore'>();
  const task = overlay && (overlay.kind === 'edit' || overlay.kind === 'run' ||
    overlay.kind === 'deleteTask' || overlay.kind === 'history') ? tasks.find(row => row.id === overlay.id) : undefined;
  const receipt = overlay && (overlay.kind === 'details' || overlay.kind === 'deleteResult')
    ? results.find(row => row.id === overlay.id) : undefined;
  const editing = overlay?.kind === 'create' ? overlay : overlay?.kind === 'edit' ? task : undefined;
  const sessionAvailable = (id: string) => canOpenSession ? canOpenSession(id) : id === sessionId;
  const order = results.slice().sort((a, b) => b.at - a.at);
  const latest = new Map<string, ScheduleResult>();
  const taskNames = new Map(tasks.map(row => [row.id, row.name]));
  order.forEach(row => {
    if (!latest.has(row.taskId)) latest.set(row.taskId, row);
    if (!taskNames.has(row.taskId)) taskNames.set(row.taskId, row.name || t.originalTask);
  });
  const selectedTaskId = taskNames.has(resultTask) ? resultTask : '';
  const failedTasks = tasks.filter(row => latest.get(row.id)?.status === Delivery.Unknown);
  const activeCount = tasks.filter(row => row.enabled).length;
  const counts: Record<Filter, number> = { all: tasks.length, active: activeCount, paused: tasks.length - activeCount, failed: failedTasks.length };
  const filters = { all: t.all, active: t.active, paused: t.paused, failed: t.failed };
  const keyword = search.trim().toLocaleLowerCase(language);
  const visible = tasks.filter(row =>
    (filter === 'all' || (filter === 'failed' && failedTasks.includes(row)) ||
      (filter === 'active' && row.enabled) || (filter === 'paused' && !row.enabled)) &&
    (!keyword || (row.name + ' ' + row.text).toLocaleLowerCase(language).includes(keyword)));
  const groups = new Map<string, ScheduleResult[]>();
  order.forEach(row => {
    if ((readFilter && !row.unread) || (selectedTaskId && selectedTaskId !== row.taskId)) return;
    const date = localTime(row.at).slice(0, 10);
    const group = groups.get(date);
    if (group) group.push(row);
    else groups.set(date, [row]);
  });
  const opener = canCreate && !failed;
  const close = () => setOverlay(undefined);
  const create = () => {
    setActionError(undefined);
    setOverlay({ kind: 'create', sessionId });
  };
  const openDetails = (row: ScheduleResult) => {
    if (row.unread) controller.markRead(row.id);
    setOverlay({ kind: 'details', id: row.id });
  };
  const openLinkedChat = (id: string) => {
    close();
    onOpenSession(id);
  };
  return <main className="schedule-page" id="schedules" aria-label={t.title}>
    <div className="schedule-content">
      <nav className="schedule-tabs" aria-label={t.title}>
        <div role="tablist" onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const next = tab === 'tasks' ? 'inbox' : 'tasks';
          selectTab(next);
          document.getElementById(next === 'tasks' ? 'schedule-tasks' : 'schedule-results')?.focus();
        }}>
          <button id="schedule-tasks" type="button" role="tab" aria-controls="schedule-task-list"
            aria-selected={tab === 'tasks'} tabIndex={tab === 'tasks' ? 0 : -1}
            onClick={() => selectTab('tasks')}><ClockIcon />{t.tasks}</button>
          <button id="schedule-results" type="button" role="tab" aria-controls="schedule-inbox"
            aria-selected={tab === 'inbox'} tabIndex={tab === 'inbox' ? 0 : -1}
            onClick={() => selectTab('inbox')}><InboxIcon />{t.inbox}{unread > 0 && <span data-count>{unread > 99 ? '99+' : unread}</span>}</button>
        </div>
        <div className="schedule-tab-actions">
          <button id="schedule-settings" type="button" className="schedule-action" title={t.settings} aria-label={t.settings}
            onClick={() => setOverlay({ kind: 'settings' })}><Cog6ToothIcon /></button>
          <button id="schedule-close" type="button" className="schedule-action" title={t.close} aria-label={t.close} onClick={onClose}><XMarkIcon /></button>
        </div>
      </nav>
      {awaitingUser && <div className="schedule-alert" role="status"><button type="button" className="schedule-action"
        data-primary onClick={onClose}>{t.back}</button></div>}
      {failed && <p className="schedule-alert" role="alert">{t.failedStore}</p>}
      {actionError && <p className="schedule-alert" role="alert">{t[actionError]}</p>}
      <section id="schedule-task-list" role="tabpanel" aria-labelledby="schedule-tasks" hidden={tab !== 'tasks'}>
        <div className="schedule-heading">
          <div><h1>{t.tasks}</h1><p>{t.taskHint}</p></div>
          <div className="schedule-section-actions">
            <RefreshButton label={t.refresh} onRefresh={() => { controller.refresh(); setActionError(undefined); }} />
            <button id="schedule-new" type="button" className="schedule-action" data-primary disabled={!opener}
              title={!opener ? t.unavailable : undefined} onClick={create}>
              <PlusIcon />{t.create}
            </button>
          </div>
        </div>
        {!autoEnabled && <p className="schedule-notice" role="status">{confirmationRequired ? t.needsConfirmation : t.autoPaused}</p>}
        <div className="schedule-filters">
          <label className="schedule-search"><MagnifyingGlassIcon />
            <input id="schedule-search" type="search" value={search} placeholder={t.search} aria-label={t.search}
              onChange={event => setSearch(event.target.value)} />
          </label>
          <div className="schedule-filter-buttons">
            {(Object.keys(filters) as Filter[]).map(key => <button type="button" key={key} aria-pressed={filter === key}
              data-filter={key} onClick={() => setFilter(key)}>{filters[key]}<span>{counts[key]}</span></button>)}
          </div>
        </div>
        {!tasks.length && !failed && <Empty title={t.empty} text={opener ? t.emptyHint : t.unavailable}
          action={<button type="button" className="schedule-action" data-primary disabled={!opener}
            onClick={create}><PlusIcon />{t.createFirst}</button>} />}
        {!!tasks.length && !visible.length && <Empty title={t.noMatch} filtered
          action={<button data-clear type="button" onClick={() => { setSearch(''); setFilter('all'); }}>{t.clear}</button>} />}
        {!!visible.length && <section aria-labelledby="schedule-custom-heading">
          <div className="schedule-group">
            <span className="schedule-card-icon"><UserIcon /></span>
            <div><h2 id="schedule-custom-heading">{t.custom}<span>{visible.length}</span></h2><p>{t.customHint}</p></div>
          </div>
          <div className="schedule-grid" data-compact={visible.length <= 2 || undefined}>
            {visible.map(row => <TaskCard key={row.id} task={row} sessionTitle={sessionTitle(row.sessionId)}
              last={latest.get(row.id)} language={language} t={t} disabled={failed}
              ready={canRun && !failed && !running && !row.running && !confirmationRequired}
              onOpenSession={row.sessionId !== sessionId && sessionAvailable(row.sessionId) ? () => openLinkedChat(row.sessionId) : undefined}
              onToggle={() => { void controller.setEnabled(row.id, !row.enabled).then(ok => setActionError(ok ? undefined : 'enableFailed')); }}
              onAction={kind => { setActionError(undefined); setOverlay({ kind, id: row.id }); }} />)}
          </div>
        </section>}
      </section>
      <section id="schedule-inbox" role="tabpanel" aria-labelledby="schedule-results" hidden={tab !== 'inbox'}>
        <div className="schedule-heading">
          <div><h1>{t.inboxTitle}</h1><p>{t.inboxHint}</p></div>
          <div className="schedule-section-actions">
            <button type="button" className="schedule-action" disabled={!unread || failed} onClick={() => controller.markRead()}>
              <CheckIcon />{t.markAll}
            </button>
            <RefreshButton label={t.refresh} iconOnly onRefresh={() => controller.refresh()} />
          </div>
        </div>
        <div className="schedule-filters">
          <div className="schedule-filter-buttons">
            <button type="button" aria-pressed={!readFilter} onClick={() => setReadFilter(false)}>{t.all}</button>
            <button type="button" aria-pressed={readFilter} onClick={() => setReadFilter(true)}>{t.unread}<span>{unread}</span></button>
          </div>
          <select aria-label={t.allTasks} value={selectedTaskId}
            onChange={event => setResultTask(event.target.value)}>
            <option value="">{t.allTasks}</option>
            {[...taskNames].map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </select>
        </div>
        {!groups.size && <Empty title={readFilter ? t.emptyUnread : t.emptyInbox} />}
        {[...groups].map(([date, rows]) => <section key={date} className="schedule-inbox-day" aria-label={date}>
          <h2>{dayLabel(date, language, t)}
            <span>{rows.length} {t.record}</span></h2>
          {rows.map(row => <div className="schedule-inbox-row" data-unread={row.unread || undefined} key={row.id}>
            <time className="schedule-inbox-rail" dateTime={new Date(row.at).toISOString()}>
              {new Date(row.at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })}
            </time>
            <article className="schedule-inbox-card" data-schedule-result={row.id} data-delivery={row.status}>
              <header>
                <div><h3>{row.name}</h3><p className="schedule-delivery" data-status={row.status}>{t[row.status]}</p></div>
                <div className="schedule-inbox-actions">
                  <button type="button" aria-label={t.details} title={t.details} onClick={() => openDetails(row)}><InformationCircleIcon /></button>
                  {row.unread && <button type="button" aria-label={t.read} title={t.read} disabled={failed}
                    onClick={() => controller.markRead(row.id)}><CheckIcon /></button>}
                  <button type="button" aria-label={t.deleteResult} title={t.deleteResult} data-schedule-action="delete"
                    disabled={failed} onClick={() => setOverlay({ kind: 'deleteResult', id: row.id })}><TrashIcon /></button>
                </div>
              </header>
              <p>{sessionTitle(row.sessionId) || t.currentChat} · {row.trigger === 'manual' ? t.manual : t.automatic}</p>
              {row.status !== Delivery.Skipped && sessionAvailable(row.sessionId) && <button type="button" data-open-session
                onClick={() => { controller.markRead(row.id); openLinkedChat(row.sessionId); }}>{t.openChat}</button>}
            </article>
          </div>)}
        </section>)}
      </section>
    </div>
    {editing && <Editor task={task} controller={controller}
      sessionId={editing.sessionId} sessionTitle={sessionTitle(editing.sessionId)}
      t={t} onClose={close} />}
    {overlay?.kind === 'settings' && <ScheduleModal id="schedule-settings-dialog" title={t.settings} closeLabel={t.close} onClose={close}>
      <div className="schedule-modal-body schedule-editor-fields">
        <div className="schedule-enable">
          <div><label htmlFor="schedule-auto-enabled">{t.autoRun}</label><p>{confirmationRequired ? t.needsConfirmation : t.autoHint}</p></div>
          <button id="schedule-auto-enabled" type="button" role="switch" className="schedule-switch" aria-checked={autoEnabled}
            aria-label={t.autoRun} disabled={failed} onClick={() => void controller.setAutoEnabled(!autoEnabled)}><i aria-hidden="true" /></button>
        </div>
        {failed && <p className="schedule-alert" role="alert">{t.failedStore}</p>}
      </div>
      <footer><button id="schedule-settings-close" type="button" className="schedule-action"
        data-schedule-focus onClick={close}>{t.close}</button></footer>
    </ScheduleModal>}
    {overlay?.kind === 'run' && task && <ScheduleModal id="schedule-run-dialog" title={t.runTitle} closeLabel={t.close} onClose={close}>
      <div className="schedule-modal-body"><p>{t.runHint}</p><pre>{task.text}</pre></div>
      <footer>
        <button type="button" className="schedule-action" data-schedule-focus onClick={close}>{t.cancel}</button>
        <button id="schedule-run-confirm" type="button" className="schedule-action" data-primary
          disabled={!canRun || failed || task.running || confirmationRequired} onClick={event => {
            event.currentTarget.closest('dialog')?.close();
            close();
            setRunning(true);
            void controller.runNow(task.id).then(ok => { if (!ok) setActionError('notRun'); })
              .catch(() => setActionError('notRun')).finally(() => setRunning(false));
          }}>{t.run}</button>
      </footer>
    </ScheduleModal>}
    {(overlay?.kind === 'deleteTask' && task || overlay?.kind === 'deleteResult' && receipt) &&
      <ScheduleModal id="schedule-delete-dialog" title={receipt ? t.deleteResult : t.remove} closeLabel={t.close} onClose={close}>
        <div className="schedule-modal-body"><p>{task?.name ?? receipt?.name}</p>
          <p>{receipt ? t.deleteReceiptHint : t.deleteTaskHint}</p></div>
        <footer>
          <button type="button" className="schedule-action" data-schedule-focus onClick={close}>{t.cancel}</button>
          <button id="schedule-delete-confirm" type="button" className="schedule-action" data-danger
            disabled={failed} onClick={() => {
              if (task) void controller.remove(task.id).then(ok => { if (ok) close(); else setActionError('failedStore'); });
              else if (receipt && controller.removeResult(receipt.id)) close();
            }}>{t.confirm}</button>
        </footer>
      </ScheduleModal>}
    {overlay?.kind === 'history' && task && <ScheduleModal id="schedule-history-dialog" title={task.name + ' · ' + t.history}
      closeLabel={t.close} onClose={close}>
      <div className="schedule-modal-body">
        {latest.has(task.id) ? <ul className="schedule-history">
          {order.filter(row => row.taskId === task.id).map(row => <li key={row.id}>
            <div><strong className="schedule-delivery" data-delivery={row.status}>{t[row.status]}</strong>
              <time dateTime={new Date(row.at).toISOString()}>{timeLabel(row.at, language)}</time></div>
            <button type="button" className="schedule-action" onClick={() => openDetails(row)}>{t.details}</button>
          </li>)}
        </ul> : <p>{t.none}</p>}
      </div>
    </ScheduleModal>}
    {overlay?.kind === 'details' && receipt && <ScheduleModal id="schedule-run-details" title={t.details} subtitle={receipt.name}
      closeLabel={t.close} onClose={close}>
      <div className="schedule-modal-body">
        <dl className="schedule-meta">
          <dt>{t.state}</dt><dd className="schedule-delivery" data-delivery={receipt.status}>{t[receipt.status]}</dd>
          <dt>{t.receiptTime}</dt><dd>{timeLabel(receipt.at, language)}</dd>
          <dt>{t.trigger}</dt><dd>{receipt.trigger === 'manual' ? t.manual : t.automatic}</dd>
          <dt>{t.bound}</dt><dd>{sessionTitle(receipt.sessionId) || t.currentChat}</dd>
        </dl>
        <p className="schedule-receipt-hint">{t[`${receipt.status}Hint`]}</p>
        {receipt.status === Delivery.Sent && sessionAvailable(receipt.sessionId) &&
          <ScheduleResultPreview key={JSON.stringify([sessionId, receipt.id])}
            sessionId={sessionId} taskId={receipt.taskId} resultId={receipt.id} label={t.resultReply}
            targetRunning={sessionRunning(receipt.sessionId)} />}
      </div>
      {receipt.status !== Delivery.Skipped && sessionAvailable(receipt.sessionId) && <footer>
        <button type="button" className="schedule-action" data-primary onClick={() => openLinkedChat(receipt.sessionId)}>{t.openChat}</button>
      </footer>}
    </ScheduleModal>}
  </main>;
}
