import { ClockIcon } from '@heroicons/react/24/outline';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Status } from '../protocol.js';
import { i18nService } from './i18n';
import { advance, Delivery, loadSchedules, pending, type Schedule } from './schedules';

const labels = {
  zh: {
    title: '定时任务', unread: '条新记录', prompt: '发送给此对话的消息', when: '本地时间', daily: '每天重复',
    scope: '仅在应用打开、当前对话空闲时发送。错过不补发，工具审批照常进行。任务内容保存在本机。',
    unavailable: '请先返回空闲对话并清空草稿，再添加任务。', add: '添加任务', save: '保存修改', close: '关闭',
    future: '请选择未来的时间。', edit: '编辑', remove: '删除', cancel: '取消编辑', next: '下次', once: '单次',
    failed: '无法读写任务，本次已暂停调度。请检查本地存储并重新打开此对话。',
    sent: '已提交', skipped: '已跳过', unknown: '发送未确认，请查看对话',
  },
  en: {
    title: 'Scheduled tasks', unread: 'new entries', prompt: 'Message to send to this chat', when: 'Local time',
    daily: 'Repeat daily', scope: 'Runs only while the app is open and this chat is active and idle. Missed times are skipped. Tool approvals still apply. Tasks are saved locally.',
    unavailable: 'Return to an idle chat and clear any draft before adding a task.', add: 'Add task', save: 'Save changes',
    close: 'Close', future: 'Choose a time in the future.', edit: 'Edit', remove: 'Delete', cancel: 'Cancel edit',
    next: 'Next', once: 'Once', failed: 'Cannot read or save tasks. Scheduling paused. Check local storage and reopen this chat.',
    sent: 'Submitted', skipped: 'Skipped', unknown: 'Submission unconfirmed. Check the chat.',
  },
};

export interface ScheduleProps {
  state: Snapshot;
  canSchedule: boolean;
  onRun(text: string, sessionId: string): Promise<boolean>;
}

function localTime(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}

function load(sessionId: string) {
  const key = 'schedules.' + sessionId;
  const openedAt = Date.now();
  try {
    return { key, openedAt, tasks: sessionId ? loadSchedules(key) : [], failed: false };
  } catch {
    return { key, openedAt, tasks: [], failed: true };
  }
}

// Rail remounts this button on session changes. Never transfer a timer, prompt or receipt to the next chat.
export function ScheduleButton({ state, canSchedule, onRun }: ScheduleProps) {
  const language = i18nService.getLanguage();
  const t = labels[language];
  const { sessionId } = state;
  const [initial] = useState(() => load(sessionId));
  const [tasks, setTasks] = useState(initial.tasks);
  const [failed, setFailed] = useState(initial.failed);
  const [editing, setEditing] = useState('');
  const [text, setText] = useState('');
  const [time, setTime] = useState('');
  const [daily, setDaily] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const ready = !!sessionId && canSchedule && state.status === Status.Ready;
  const latest = useRef({ ready, onRun, tasks });
  const unread = tasks.filter(task => task.last?.unread).length;
  const label = unread ? `${t.title}, ${unread} ${t.unread}` : t.title;

  useLayoutEffect(() => {
    latest.current.ready = ready;
    latest.current.onRun = onRun;
    if (state.approval || state.question) dialog.current?.close();
  }, [ready, onRun, state.approval, state.question]);

  const commit = useCallback((next: Schedule[]) => {
    try {
      localStorage.setItem(initial.key, JSON.stringify(next));
      latest.current.tasks = next;
      setTasks(next);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  }, [initial]);

  useLayoutEffect(() => {
    if (failed) return;
    const due = tasks.reduce((at, task) => pending(task) ? Math.min(task.at, at) : at, Infinity);
    if (!Number.isFinite(due)) return;
    let timer: number;
    function tick() {
      const now = Date.now();
      if (now < due) {
        timer = window.setTimeout(tick, Math.min(due - now, 60000));
        return;
      }
      const { rows, send } = advance(tasks, now, initial.openedAt, latest.current.ready);
      if (!commit(rows) || !send) return;
      void latest.current.onRun(send.text, sessionId).then(ok => {
        if (!dialog.current) return;
        // The user may have edited or removed the task while Main was accepting the turn.
        commit(latest.current.tasks.map(task => task.id === send.id && task.last?.at === send.at
          ? { ...task, last: { ...task.last, status: ok ? Delivery.Sent : Delivery.Skipped } } : task));
      }).catch(() => { /* The consumed slot already records an unknown outcome. */ });
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [tasks, failed, sessionId, initial, commit]);

  function edit(task?: Schedule) {
    setEditing(task?.id ?? '');
    setText(task?.text ?? '');
    setTime(localTime(task && pending(task) ? task.at : Math.ceil(Date.now() / 60000) * 60000 + 60000));
    setDaily(task?.daily ?? false);
    setInvalid(false);
  }

  return <>
    <button id="nav-schedules" title={label} aria-label={label} aria-haspopup="dialog" onClick={() => {
      edit();
      dialog.current?.showModal();
      if (unread && !failed) commit(tasks.map(task => task.last?.unread
        ? { ...task, last: { ...task.last, unread: false } } : task));
    }}>
      <ClockIcon strokeWidth={2} />
      {(failed || unread > 0) && <span aria-hidden="true">{failed ? '!' : unread > 99 ? '99+' : unread}</span>}
    </button>
    {createPortal(<dialog ref={dialog} id="schedules" className="model-settings" aria-label={t.title}>
      <h2>{t.title}</h2>
      <p>{t.scope}</p>
      {failed ? <p role="alert">{t.failed}</p> : <>
        {ready ? <form onSubmit={event => {
          event.preventDefault();
          const at = new Date(time).getTime();
          if (!Number.isFinite(at) || at <= Date.now()) { setInvalid(true); return; }
          if (!text.trim()) return;
          const item = { id: editing || crypto.randomUUID(), at, daily, text: text.trim() };
          if (commit([...tasks.filter(task => task.id !== editing), item].sort((a, b) => a.at - b.at))) {
            dialog.current?.close();
          }
        }}>
          <label>{t.prompt}
            <textarea id="schedule-text" required rows={3} value={text} onChange={event => setText(event.target.value)} />
          </label>
          <div className="setting-row">
            <label>{t.when}
              <input id="schedule-time" type="datetime-local" required step={1} value={time}
                onChange={event => { setTime(event.target.value); setInvalid(false); }} />
            </label>
            <label><input type="checkbox" id="schedule-daily" checked={daily}
              onChange={event => setDaily(event.target.checked)} /> {t.daily}</label>
          </div>
          {invalid && <p role="alert">{t.future}</p>}
          <div className="schedule-actions">
            {editing && <button type="button" onClick={() => edit()}>{t.cancel}</button>}
            <button id="schedule-save" className="primary-action" disabled={!text.trim() || !time}>
              {editing ? t.save : t.add}
            </button>
          </div>
        </form> : <p>{t.unavailable}</p>}
        {tasks.map(task => <article key={task.id}>
          <div>{task.text}</div>
          {pending(task) && <p>{task.daily ? t.daily + ' · ' + t.next : t.once} · {new Date(task.at).toLocaleString(language)}</p>}
          {task.last && <p data-delivery={task.last.status}>
            {t[task.last.status]} · {new Date(task.last.at).toLocaleString(language)}
          </p>}
          <div className="schedule-actions">
            <button disabled={!ready} onClick={() => {
              edit(task);
              dialog.current?.scrollTo(0, 0);
              document.getElementById('schedule-text')?.focus();
            }}>{t.edit}</button>
            <button onClick={() => {
              if (commit(tasks.filter(row => row.id !== task.id)) && editing === task.id) edit();
            }}>{t.remove}</button>
          </div>
        </article>)}
      </>}
      <footer><button id="schedule-close" onClick={() => dialog.current?.close()}>{t.close}</button></footer>
    </dialog>, document.body)}
  </>;
}
