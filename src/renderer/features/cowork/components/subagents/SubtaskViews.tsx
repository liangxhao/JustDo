import { memo, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ChevronDownIcon, ChevronRightIcon, QueueListIcon } from '@heroicons/react/24/outline';

import { type SessionSubtask, SessionSubtaskStatus, Status, SubtaskAction,
  type SubtaskConversation, SubtaskWatchAction } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import { Conversation } from '../chat/conversation';
import { FileScope } from '../chat/file-links';
import { WebLinkScope } from '../chat/markdown';
import { ComposerAction, ComposerInput } from '../composer/composer-input';
import SubagentIcon from './SubagentIcon';
import './subtasks.css';

const labels = {
  zh: {
    title: '子任务', active: '进行中', finished: '已结束',
    loading: '正在读取子任务会话…', empty: '暂无子任务', noMessages: '暂无会话消息',
    failedLoad: '无法读取子任务会话。', retry: '重试', more: '查看更多',
    prompt: '继续向子智能体提问', send: '发送', stop: '停止', stopping: '正在停止…',
    sendFailed: '未能确认发送结果，请核对对话。', stopFailed: '未能确认停止请求。',
    pending: '待处理', running: '运行中', completed: '已完成', failed: '已失败', stopped: '已停止', unknown: '状态未知',
  },
  en: {
    title: 'Subtasks', active: 'Active', finished: 'Finished',
    loading: 'Loading subtask conversation…', empty: 'No subtasks', noMessages: 'No messages yet',
    failedLoad: 'Could not load the subtask conversation.', retry: 'Retry', more: 'Show more',
    prompt: 'Ask the subagent a follow-up', send: 'Send', stop: 'Stop', stopping: 'Stopping…',
    sendFailed: 'Submission could not be confirmed. Check the conversation.', stopFailed: 'The stop request could not be confirmed.',
    pending: 'Pending', running: 'Running', completed: 'Completed', failed: 'Failed', stopped: 'Stopped', unknown: 'Unknown',
  },
};

function inProgress(task: SessionSubtask) {
  return task.status === SessionSubtaskStatus.Pending || task.status === SessionSubtaskStatus.Running;
}

const pageSize = 50;

export const SubtaskList = memo(function SubtaskList({ tasks, open }: {
  tasks: readonly SessionSubtask[]; open(id: string): void;
}) {
  const t = labels[useLanguage()];
  const [expanded, setExpanded] = useState(true);
  const [limit, setLimit] = useState(pageSize);
  const waiting: SessionSubtask[] = [];
  const finished: SessionSubtask[] = [];
  for (const task of tasks) (inProgress(task) ? waiting : finished).push(task);
  const rows = (group: readonly SessionSubtask[]) => <ul className="subtask-rows">
    {group.map(task => <li key={task.id} data-status={task.status}>
      <button type="button" className="subtask-row" onClick={() => open(task.id)}>
        <SubagentIcon identity={task.id} />
        <span className="subtask-label" title={task.label}>{task.label}</span>
        <span className="subtask-status">{t[task.status]}</span>
      </button>
    </li>)}
  </ul>;
  return <section className="subtask-panel" aria-label={t.title}>
    <header className="subtask-header"><h2>{t.title}</h2></header>
    <div className="subtask-groups">
      {!tasks.length && <div className="subtask-placeholder"><QueueListIcon aria-hidden="true" /><p>{t.empty}</p></div>}
      {!!waiting.length && <section>
        <h3>{t.active} ({waiting.length})</h3>
        {rows(waiting)}
      </section>}
      {!!finished.length && <section>
        <h3><button type="button" className="subtask-group-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t.finished} ({finished.length})
          {expanded ? <ChevronDownIcon aria-hidden="true" /> : <ChevronRightIcon aria-hidden="true" />}
        </button></h3>
        {expanded && <>{rows(finished.slice(0, limit))}
          {finished.length > limit && <button type="button" className="subtask-more" onClick={() => setLimit(limit + pageSize)}>{t.more}</button>}
        </>}
      </section>}
    </div>
  </section>;
}, (previous, next) => previous.open === next.open && previous.tasks.length === next.tasks.length &&
  previous.tasks.every((task, index) => {
    const current = next.tasks[index];
    return task.id === current.id && task.label === current.label && task.status === current.status;
  }));

export function SubtaskTranscript({ parentId, task, model, workspace, onOpenLink, text, editDraft, parentReady }: {
  parentId: string; task: SessionSubtask; model?: string; workspace?: string; onOpenLink(event: MouseEvent<HTMLDivElement>): void;
  text: string; editDraft(update: (current: string) => string): void; parentReady: boolean;
}) {
  const t = labels[useLanguage()];
  const [view, setView] = useState<SubtaskConversation | null>();
  const [retry, setRetry] = useState(0);
  const watch = useRef<string>();
  const submitting = useRef(false);
  const [sending, setSending] = useState(false);
  const [stopRequested, requestStop] = useState<string>();
  const [error, setError] = useState<'sendFailed' | 'stopFailed'>();
  const childId = task.id;
  useEffect(() => {
    let current = true;
    const watchId = crypto.randomUUID();
    watch.current = watchId;
    const api = window.harness;
    const stop = api.watchSubtask(update => {
      if (current && update.subtaskWatchId === watchId) setView(update.view ?? null);
    });
    const failed = () => { if (current) setView(null); };
    void api.subtaskView({ sessionId: parentId, childId, watchId, action: SubtaskWatchAction.Open })
      .then(ok => { if (!ok) failed(); }, failed);
    return () => {
      current = false;
      watch.current = undefined;
      stop();
      void api.subtaskView({ sessionId: parentId, watchId, action: SubtaskWatchAction.Close }).catch(() => {});
    };
  }, [parentId, childId, retry]);

  const active = inProgress(task);
  const canSend = parentReady && !active && !sending && !!text.trim();
  const stopping = !!view?.activationId && stopRequested === view.activationId;

  async function send() {
    const watchId = watch.current;
    if (!watchId || !view || !canSend || submitting.current) return;
    submitting.current = true;
    setSending(true);
    setError(undefined);
    try {
      const accepted = await window.harness.subtaskControl({ sessionId: parentId, childId, watchId,
        action: SubtaskAction.Send, text });
      if (!accepted) throw new Error('Subagent submission not accepted');
      editDraft(current => current === text ? '' : current);
    } catch {
      if (watch.current === watchId) setError('sendFailed');
    } finally {
      submitting.current = false;
      if (watch.current === watchId) setSending(false);
    }
  }

  async function stop() {
    const watchId = watch.current;
    const activationId = view?.activationId;
    if (!watchId || !activationId || stopping) return;
    requestStop(activationId);
    setError(undefined);
    try {
      const accepted = await window.harness.subtaskControl({ sessionId: parentId, childId, watchId,
        action: SubtaskAction.Stop, activationId });
      if (!accepted) throw new Error('Subagent stop not accepted');
    } catch {
      if (watch.current !== watchId) return;
      requestStop(undefined);
      setError('stopFailed');
    }
  }

  return <section className="subtask-panel" aria-label={task.label}>
    <header className="subtask-header" data-status={task.status}>
      <SubagentIcon identity={task.id} />
      <h2 title={task.label}>{task.label}</h2>
      <span className="subtask-status">{t[task.status]}</span>
    </header>
    {view === undefined ? <p role="status" className="subtask-placeholder">{t.loading}</p> : view === null ?
      <div role="alert" className="subtask-placeholder">{t.failedLoad}
        <button type="button" onClick={() => { setView(undefined); setRetry(retry + 1); }}>{t.retry}</button>
      </div> : view.messages.length ? <div className="messages subtask-messages" onClick={onOpenLink}>
        <FileScope.Provider value={workspace}><WebLinkScope.Provider value={true}>
          <Conversation state={{ sessionId: task.id, messages: view.messages, runId: view.runId,
            status: view.runId && active ? stopping ? Status.Stopping : Status.Running : Status.Ready }} variant="subtask" model={model} />
        </WebLinkScope.Provider></FileScope.Provider>
      </div> : <p role="status" className="subtask-placeholder">{active ? t.loading : t.noMessages}</p>}
    {view && task.continuable && <footer className="subtask-composer composer">
      {error && <p role="alert">{t[error]}</p>}
      <div className="input-box">
        <ComposerInput id="subtask-prompt" rows={2} value={text}
          placeholder={t.prompt} aria-label={t.prompt} submitShortcut={active ? undefined : () => void send()}
          onChange={event => {
            const value = event.currentTarget.value;
            editDraft(() => value);
            setError(undefined);
          }} />
        <div className="controls"><div className="composer-actions">
          {active ? <ComposerAction id="subtask-stop" kind="stop" label={stopping ? t.stopping : t.stop}
            disabled={!view.activationId || stopping} onClick={() => void stop()} />
            : <ComposerAction id="subtask-send" kind="send" label={t.send} disabled={!canSend} onClick={() => void send()} />}
        </div></div>
      </div>
    </footer>}
  </section>;
}
