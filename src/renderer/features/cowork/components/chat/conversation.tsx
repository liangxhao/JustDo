import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownIcon, UserIcon } from '@heroicons/react/24/outline';
import { SparklesIcon } from '@heroicons/react/24/solid';

import { Status } from '@shared/protocol.js';
import { AttachmentList } from '@/features/cowork/components/composer/attachments/attachments';
import { AppIcon } from '@/shared/components/app-icon';
import { useLanguage } from '@/services/i18n';
import { CopyButton } from './markdown';
import { ChatActions } from './find';
import { SessionSummary, type SummaryTab } from '../display/summary/session-summary';
import { FileScope } from './file-links';
import { DeliveryCards, type DragDelivery } from './delivery-cards';
import { MessageReferences } from './message-references';
import type { Reference } from '../composer/references';
import { ChatMinimap } from './minimap';
import { answerStart, ProcessMode, Timeline } from './process';
import { SpeakButton } from '@/features/speech/speech';
import './chat.css';
import './chat-navigation.css';

type Row = Snapshot['messages'][number];
type Turn = { id: string; user?: Row; rows: Row[] };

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

type HistoryAction = (type: 'fork' | 'edit', messageId: string) => void;

function Attribution({ user, row, speechText, model, history }: {
  user?: boolean; row: Row; speechText?: string; model?: string; history?(): void;
}) {
  const zh = useLanguage() === 'zh';
  const historyLabel = user ? (zh ? '编辑到分支' : 'Edit in a branch') : (zh ? '从此回复创建分支' : 'Branch from this reply');
  const author = user ? 'You' : model || (zh ? '助手' : 'Assistant');
  const date = row.timestamp == null ? undefined : new Date(row.timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  const action = history && <button type="button" className={user ? 'chat-edit' : 'chat-fork'} title={historyLabel}
    aria-label={historyLabel} onClick={history}>
    <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={user ? 'm16.86 3.49 3.65 3.65M5 19l3.9-.78L19.6 7.52a2.58 2.58 0 0 0-3.65-3.65L5.25 14.57 5 19Z'
        : 'M7 4v4a4 4 0 0 0 4 4h6m0 0-3-3m3 3-3 3M7 20v-4'} />
    </svg>
  </button>;
  return (
    <div className="chat-meta">
      {user && action}
      <bdi className="chat-author" title={author}>{author}</bdi>
      {date && <time dateTime={date.toISOString()}>
        {' · ' + date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
          ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())}
      </time>}
      {!user && action}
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

const Exchange = memo(function Exchange({ turn, active, stopping, sessionId, main, onHistory, onReference,
  onOpenDelivery, onDragDelivery, apps, model }: {
  turn: Turn; active: boolean; stopping: boolean; sessionId: string; main: boolean;
  onHistory?: HistoryAction;
  onReference?(reference: Reference): void;
  onOpenDelivery?(path: string): void;
  onDragDelivery?: DragDelivery;
  apps?: Snapshot['apps'];
  model?: string;
}) {
  const { user, rows } = turn;
  const zh = useLanguage() === 'zh';
  const last = rows.at(-1);
  const files = main && !active ? rows.flatMap(row => row.delivery?.files ?? []) : [];
  const start = active ? 0 : answerStart(rows);
  const answer = active ? '' : rows.slice(start).filter(row => row.role === 'assistant').map(row => row.text).join('');
  const replyModel = active ? undefined :
    rows.findLast(row => row.role === 'assistant' && row.model)?.model ?? rows.findLast(row => row.model)?.model ?? model;
  return (
    <article className="chat-turn">
      {user && (
        <section className="chat-group--user" data-message-id={user.id}>
          <div className="chat-avatar"><UserIcon width={17} /></div>
          <div className="chat-content">
            {user.text && <div className="chat-plain chat-message-bubble">
              <span className="chat-message-text"><MessageReferences text={user.text} onOpen={onReference} /></span>
              <CopyButton text={user.text} floating />
            </div>}
            {user.attachments && <AttachmentList sessionId={sessionId} messageId={user.id} files={user.attachments} />}
            <Attribution user row={user}
              history={onHistory && user.canEdit ? () => onHistory('edit', user.id) : undefined} />
          </div>
        </section>
      )}
      {(active || last) && (
        <section className="chat-group--assistant" aria-busy={active}>
          <div className="chat-avatar"><SparklesIcon width={16} /></div>
          <div className="chat-content">
            <Timeline rows={rows} active={active} turnId={turn.id} start={start} />
            {rows.map(row => row.browserScreenshot && <div key={row.id} data-browser-screenshot>
              <AttachmentList sessionId={sessionId} messageId={row.browserScreenshot.seq} files={[row.browserScreenshot.file]} />
            </div>)}
            {apps?.length ? rows.map(row => {
              const view = row.mcpView;
              if (!view) return null;
              const app = apps.find(item => item.tools.some(tool => tool.name === row.toolName && tool.viewKey === view.key));
              const tool = app?.tools.find(item => item.name === row.toolName);
              return app && tool && <button className="open-message-app" key={row.id} type="button" data-mcp-result={row.id}
                onClick={() => window.dispatchEvent(new CustomEvent('open-message-app', { detail: row.id }))}>
                <AppIcon app={app} />
                {zh ? '在应用中查看' : 'Open in app'} · {app.name} / {tool.label}
              </button>;
            }) : null}
            {!!files.length && onOpenDelivery && <DeliveryCards files={files} onOpen={onOpenDelivery} onDrag={onDragDelivery} />}
            {active ? <Working started={user?.timestamp} stopping={stopping} />
              : last && <Attribution row={last} speechText={main ? answer : undefined} model={replyModel}
                history={onHistory && user?.canFork && answer ? () => onHistory('fork', user.id) : undefined} />}
          </div>
        </section>
      )}
    </article>
  );
});

export function Conversation({ state, onHistory, onReference, onDragDelivery, onSummary, jump, variant = 'main', model }: {
  state: Snapshot; onHistory?: HistoryAction; jump?: { messageId: string; query: string };
  variant?: 'main' | 'side'; model?: string;
  onReference?(reference: Reference): void;
  onDragDelivery?: DragDelivery;
  onSummary?: { openTab(tab: SummaryTab): void; openFile(path: string): void };
}) {
  const zh = useLanguage() === 'zh';
  const workspace = useContext(FileScope);
  const main = variant === 'main';
  const turns = useMemo(() => turnsOf(state.messages), [state.messages]);
  const latest = turns.at(-1)?.id;
  const running = state.status === Status.Running || state.status === Status.Stopping;
  const activeTurn = running && turns.some(turn => turn.user?.id === state.runId) ? latest : undefined;
  const view = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const navigating = useRef(false);
  const [away, setAway] = useState(false);
  const [chatActions, setChatActions] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { if (main) setChatActions(document.getElementById('chat-actions')); }, [main]);
  const [expanded, expand] = useState(false);
  const [query, search] = useState('');
  const beforeSearch = useRef(0);
  const searching = !!query;
  const mode = useMemo(() => ({ expanded, searching, following: !away, follow }), [expanded, searching, away]);
  const hasProcess = state.messages.some(row => row.role === 'thinking' || row.role === 'tool');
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
        <div className="chat-list"><ProcessMode.Provider value={mode}>
          {turns.map(turn => (
            <Exchange key={turn.id} sessionId={state.sessionId} turn={turn} active={turn.id === activeTurn} main={main}
              apps={main && state.status === Status.Ready ? state.apps : undefined}
              stopping={state.status === Status.Stopping} onHistory={onHistory} onReference={onReference}
              onOpenDelivery={onSummary?.openFile} onDragDelivery={onDragDelivery} model={model} />
          ))}
        </ProcessMode.Provider></div>
      </div>
      {!searching && <ChatMinimap key={state.sessionId} turns={turns} scrollRef={view}
        onNavigate={() => {
          navigating.current = true;
          follow.current = false;
        }} />}
      {main && !searching && onSummary && <SessionSummary target={chatActions} view={view} state={state}
        workspace={workspace} turns={turns} onOpenTab={onSummary.openTab} onOpenFile={onSummary.openFile}
        onNavigate={() => {
          navigating.current = true;
          follow.current = false;
        }} />}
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
