import { memo, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownIcon, FlagIcon, UserIcon } from '@heroicons/react/24/outline';
import { SparklesIcon } from '@heroicons/react/24/solid';

import { type AttachmentPreview, type MessageHistoryAction, type SessionView, SessionSubtaskStatus, Status } from '@shared/protocol.js';
import { AttachmentList } from '@/features/cowork/components/composer/attachments/attachments';
import { McpUi } from '@/features/cowork/components/mcpApps/mcp-ui';
import { drawioUpdateTool } from '../../../../../../plugins/extensions/drawio/contracts.js';
import { useLanguage } from '@/services/i18n';
import { CopyButton, Markdown } from './markdown';
import { ChatActions } from './find';
import { SessionSummary, type SummaryTab } from '../display/summary/session-summary';
import { FileScope } from './file-links';
import { DeliveryCards } from './delivery-cards';
import { TurnChangesCard } from './turn-changes-card';
import type { TurnReviewRequest } from '../preview/turn-review-request';
import type { DragDelivery } from './assistant-media';
import { UserMessageActions, UserMessageDeleteDialog, UserMessageEditor } from './user-message-actions';
import type { Reference } from '../composer/references';
import { ChatMinimap } from './minimap';
import { answerStart, ProcessMode, Timeline } from './process';
import { ToolDiffModeProvider } from './tool-diff-mode';
import { SpeakButton } from '@/features/speech/speech';
import './chat.css';
import './chat-navigation.css';

type Row = Snapshot['messages'][number];
type Turn = { id: string; user?: Row; rows: Row[] };

const subtaskNotices = {
  zh: { completed: '子智能体已完成', stopped: '子智能体已停止', failed: '子智能体执行失败', unknown: '子智能体已结束' },
  en: { completed: 'Subagent finished', stopped: 'Subagent stopped', failed: 'Subagent failed', unknown: 'Subagent ended' },
};

function turnsOf(messages: Row[]) {
  const turns: Turn[] = [];
  for (const row of messages) {
    const turn = turns.at(-1);
    if (row.role === 'user') turns.push({ id: row.id, user: row, rows: [] });
    else if (!turn) turns.push({ id: row.id, rows: [row] });
    else turn.rows.push(row);
  }
  return turns;
}

type HistoryAction = (action: MessageHistoryAction) => Promise<boolean>;

function Attribution({ user, row, speechText, model, branch, userActions }: {
  user?: boolean; row: Row; speechText?: string; model?: string; branch?(): void; userActions?: ReactNode;
}) {
  const zh = useLanguage() === 'zh';
  const historyLabel = zh ? '从此回复创建分支' : 'Branch from this reply';
  const sender = row.delegated ? (zh ? '主会话' : 'Main conversation') :
    row.subtaskNotice ? (zh ? '子智能体' : 'Subagent') : 'You';
  const author = user ? sender : model || (zh ? '助手' : 'Assistant');
  const date = row.timestamp == null ? undefined : new Date(row.timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  const action = branch && <button type="button" className="chat-fork" title={historyLabel}
    aria-label={historyLabel} onClick={branch}>
    <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 4v4a4 4 0 0 0 4 4h6m0 0-3-3m3 3-3 3M7 20v-4" />
    </svg>
  </button>;
  return (
    <div className="chat-meta">
      {userActions}
      <bdi className="chat-author" title={author}>{author}</bdi>
      {date && <time dateTime={date.toISOString()}>
        {' · ' + date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
          ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())}
      </time>}
      {action}
      {speechText && <SpeakButton text={speechText} />}
    </div>
  );
}

function Working({ started, stopping }: { started?: number; stopping: boolean }) {
  const zh = useLanguage() === 'zh';
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (stopping) return;
    const start = started ?? Date.now();
    const timer = window.setInterval(() => setSeconds(Math.max(0, Math.floor((Date.now() - start) / 1000))), 1000);
    return () => window.clearInterval(timer);
  }, [started, stopping]);
  return (
    <div className="chat-meta">
      <span className="chat-pulse" />
      {stopping ? (zh ? '正在停止…' : 'Stopping…')
        : zh ? '处理中 · ' + seconds + ' 秒' : 'Working for ' + seconds + 's'}
    </div>
  );
}

const Exchange = memo(function Exchange({ turn, active, stopping, sessionId, main, onHistory, canChangeUser, canFork, onReference,
  onOpenDelivery, onDragDelivery, onTurnReview, apps, canOpenApp, model, previewAttachment }: {
  turn: Turn; active: boolean; stopping: boolean; sessionId: string; main: boolean;
  onHistory?: HistoryAction;
  canChangeUser: boolean;
  canFork: boolean;
  onReference?(reference: Reference): void;
  onOpenDelivery?(path: string): void;
  onTurnReview?(request: TurnReviewRequest): void;
  onDragDelivery?: DragDelivery;
  apps?: Snapshot['apps'];
  canOpenApp: boolean;
  model?: string;
  previewAttachment?: (sessionId: string, messageId: string | number, index: number) => Promise<AttachmentPreview>;
}) {
  const { user, rows } = turn;
  const language = useLanguage();
  const notice = user?.subtaskNotice;
  const userText = notice ? subtaskNotices[language][notice] : user?.text;
  const goalRound = user?.goalRound;
  const goalMarker = goalRound !== undefined && (goalRound > 1 || !userText);
  const [editing, setEditing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (!canChangeUser && !committing) {
      setEditing(false);
      setConfirmDelete(false);
    }
  }, [canChangeUser, committing]);
  const last = rows.at(-1);
  const files = main && !active && onOpenDelivery ? rows.flatMap(row => row.delivery?.files ?? []) : [];
  const changes = main && !active && onTurnReview ? rows.findLast(row => row.turnChanges)?.turnChanges : undefined;
  const screenshots = rows.flatMap(row => row.browserScreenshot ? [row.browserScreenshot] : []);
  const start = active ? 0 : answerStart(rows);
  const answer = !active && (main || onHistory) ? rows.slice(start).filter(row => row.role === 'assistant').map(row => row.text).join('') : '';
  const replyModel = active ? undefined :
    rows.findLast(row => row.role === 'assistant' && row.model)?.model ?? rows.findLast(row => row.model)?.model ?? model;
  const messageApps = new Map<string, ReactNode>();
  if (apps?.length) for (const row of rows) {
    const view = row.mcpView;
    if (!view || !row.toolName) continue;
    const app = apps.find(item => item.tools.some(tool => tool.name === row.toolName && tool.viewKey === view.key));
    const tool = app?.tools.find(item => item.name === row.toolName && item.viewKey === view.key);
    if (app && tool) messageApps.set(row.id, <McpUi active canOpen={canOpenApp}
      target={{ sessionId, appId: app.id, tool: tool.name, seq: view.seq, resultId: view.resultId }}
      message={{
        id: row.id, app: { ...app, icons: tool.icons ?? app.icons }, title: tool.label || app.name,
        initiallyClosed: tool.name === drawioUpdateTool,
      }} />);
  }
  return (
    <article className="chat-turn">
      {user && (goalMarker ? (
        <div className="chat-group--user chat-goal-round" data-message-id={user.id}>
          <div className="chat-content">
            <FlagIcon aria-hidden="true" />
            <span>{language === 'zh' ? `目标 · 第 ${goalRound} 轮` : `Goal · Round ${goalRound}`}</span>
            {userText && <bdi title={userText}>{userText}</bdi>}
          </div>
        </div>
      ) : (
        <section className="chat-group--user" data-message-id={user.id}>
          <div className="chat-avatar"><UserIcon width={17} /></div>
          <div className="chat-content">
            {editing && onHistory && (canChangeUser || committing) ?
              <UserMessageEditor text={user.text} attachments={!!user.attachments?.length} cancel={() => setEditing(false)}
                submit={async text => {
                  setCommitting(true);
                  try { return await onHistory({ type: 'edit', messageId: user.id, text }); }
                  finally { setCommitting(false); }
                }} /> : <>
                {(userText || !!user.attachments?.length) && <div className="chat-plain chat-message-bubble">
                  {userText && <>
                    <Markdown className="chat-message-text" text={userText} userMessage onReference={onReference} />
                    <CopyButton text={userText} floating />
                  </>}
                  {!!user.attachments?.length && <AttachmentList sessionId={sessionId} messageId={user.id}
                    files={user.attachments} previewAttachment={previewAttachment} />}
                </div>}
                <Attribution user row={user} userActions={canChangeUser &&
                  <UserMessageActions edit={() => setEditing(true)} remove={() => setConfirmDelete(true)} />} />
              </>}
            {confirmDelete && onHistory && canChangeUser &&
              <UserMessageDeleteDialog cancel={() => setConfirmDelete(false)} confirm={() => {
                setConfirmDelete(false);
                void onHistory({ type: 'delete-message', messageId: user.id });
              }} />}
          </div>
        </section>
      ))}
      {(active || last) && (
        <section className="chat-group--assistant" aria-busy={active}>
          <div className="chat-avatar"><SparklesIcon width={16} /></div>
          <div className="chat-content">
            <Timeline rows={rows} active={active} turnId={turn.id} start={start} apps={messageApps} />
            {(!!files.length || !!screenshots.length) && <DeliveryCards sessionId={sessionId} files={files} screenshots={screenshots}
              onOpen={onOpenDelivery} onDrag={onDragDelivery} />}
            {changes && onTurnReview && <TurnChangesCard key={changes.seq} sessionId={sessionId} seq={changes.seq} open={onTurnReview} />}
            {active ? <Working started={user?.timestamp} stopping={stopping} />
              : last && <Attribution row={last} speechText={main ? answer : undefined} model={replyModel}
                branch={onHistory && canFork && user?.canFork && answer ? () => void onHistory({ type: 'fork', messageId: user.id }) : undefined} />}
          </div>
        </section>
      )}
    </article>
  );
});

export function Conversation({ state, onHistory, canFork = false, historyWaiting = false, onReference, onDragDelivery, onTurnReview,
  onSummary, jump, variant = 'main', model,
  previewAttachment }: {
  state: SessionView; onHistory?: HistoryAction; jump?: { messageId: string; query: string };
  historyWaiting?: boolean;
  canFork?: boolean;
  variant?: 'main' | 'side' | 'subtask' | 'external'; model?: string;
  onReference?(reference: Reference): void;
  onDragDelivery?: DragDelivery;
  onSummary?: { openTab(tab: SummaryTab): void; openFile(path: string): void };
  onTurnReview?(request: TurnReviewRequest): void;
  previewAttachment?: (sessionId: string, messageId: string | number, index: number) => Promise<AttachmentPreview>;
}) {
  const zh = useLanguage() === 'zh';
  const workspace = useContext(FileScope);
  const main = variant === 'main';
  const turns = useMemo(() => turnsOf(state.messages), [state.messages]);
  const latest = turns.at(-1)?.id;
  const canChangeHistory = !!onHistory && !historyWaiting && state.status === Status.Ready && !state.preset?.goal &&
    !state.subtasks?.some(task => task.status === SessionSubtaskStatus.Pending || task.status === SessionSubtaskStatus.Running) &&
    !state.jobs?.some(job => job.sessionId === state.sessionId && (job.status === 'running' || job.status === 'stopping'));
  const running = state.status === Status.Running || state.status === Status.Stopping;
  const activeTurn = running && turns.some(turn => turn.user?.id === state.runId) ? latest : undefined;
  const view = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const navigating = useRef(false);
  const [away, setAway] = useState(false);
  const [summaryTarget, setSummaryTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { if (main) setSummaryTarget(document.getElementById('chat-summary-slot')); }, [main]);
  const [expanded, expand] = useState(false);
  const [query, search] = useState('');
  const beforeSearch = useRef(0);
  const searching = !!query;
  const mode = useMemo(() => ({ expanded, searching, following: !away, follow }), [expanded, searching, away]);
  const hasProcess = main && state.messages.some(row => row.role === 'thinking' || row.role === 'tool');
  useLayoutEffect(() => {
    const el = view.current!;
    navigating.current = false;
    if (searching) { follow.current = false; return; }
    follow.current = true;
    el.scrollTop = el.scrollHeight;
    const observer = new ResizeObserver(() => {
      if (!el.clientHeight) return;
      if (follow.current) el.scrollTop = el.scrollHeight;
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (gap <= 1 && !navigating.current) follow.current = true;
      setAway(gap >= 40);
    });
    const finishNavigation = () => {
      if (!navigating.current) return;
      navigating.current = false;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    };
    el.addEventListener('scrollend', finishNavigation);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => {
      observer.disconnect();
      el.removeEventListener('scrollend', finishNavigation);
    };
  }, [state.sessionId, latest, searching]);

  return (
    <div data-chat="" data-chat-variant={variant} data-searching={searching}>
      <div className="chat-scroll" ref={view}
        onClickCapture={event => {
          // Keep the selected disclosure in place while it grows.
          if ((event.target as Element).closest('summary, button[aria-expanded]')) follow.current = false;
        }}
        onScroll={event => {
          const el = event.currentTarget;
          const atLatest = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          if (!navigating.current) follow.current = atLatest;
          setAway(!atLatest);
        }}>
        <div className="chat-list"><ProcessMode.Provider value={mode}><ToolDiffModeProvider key={state.sessionId}>
          {turns.map(turn => (
            <Exchange key={turn.id} sessionId={state.sessionId} turn={turn} active={turn.id === activeTurn} main={main}
              apps={main ? state.apps : undefined} canOpenApp={state.status !== Status.Starting}
              stopping={state.status === Status.Stopping} onHistory={onHistory} canFork={canFork}
              canChangeUser={canChangeHistory && turn.id === latest && turn.user?.canEdit === true} onReference={onReference}
              onOpenDelivery={onSummary?.openFile} onDragDelivery={onDragDelivery} onTurnReview={onTurnReview} model={model}
              previewAttachment={previewAttachment} />
          ))}
        </ToolDiffModeProvider></ProcessMode.Provider></div>
      </div>
      {!searching && <ChatMinimap key={state.sessionId} turns={turns} scrollRef={view}
        onNavigate={() => {
          navigating.current = true;
          follow.current = false;
        }} />}
      {main && !searching && onSummary && <SessionSummary target={summaryTarget} state={state}
        workspace={workspace} onOpenTab={onSummary.openTab} onOpenFile={onSummary.openFile} />}
      {main && <ChatActions view={view} jump={jump} expanded={expanded} toggle={() => expand(!expanded)}
        query={query} hasProcess={hasProcess} change={text => {
          const el = view.current!;
          if (!query && text) beforeSearch.current = el.scrollTop;
          if (query && !text) requestAnimationFrame(() => {
            if (el.isConnected) {
              el.scrollTop = beforeSearch.current;
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
              setAway(!follow.current);
            }
          });
          search(text);
        }} />}
      {away && !query && (
        <button type="button" className="chat-scroll-down" aria-label={zh ? '回到底部' : 'Jump to latest'}
          onClick={() => {
            const el = view.current!;
            navigating.current = false;
            follow.current = true;
            el.scrollTop = el.scrollHeight;
          }}>
          <ArrowDownIcon width={17} />
        </button>
      )}
    </div>
  );
}
