import { ArrowLeftIcon, ArrowPathIcon, ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/services/i18n';
import { externalViewerKey, type ExternalViewerCatalog, type ExternalViewerThread } from '@shared/app/external-access.js';
import { type SessionView, Status } from '@shared/protocol.js';
import { Conversation } from './conversation';
import './external-conversations.css';

const copy = {
  zh: { external: '外部会话', back: '返回', reload: '刷新', continue: '继续对话', copy: '复制会话 ID',
    copied: '已复制会话 ID', loading: '正在读取会话…', unavailable: '无法读取外部会话。', select: '从左侧选择要查看的会话。' },
  en: { external: 'External conversations', back: 'Back', reload: 'Refresh', continue: 'Continue conversation', copy: 'Copy session ID',
    copied: 'Session ID copied', loading: 'Loading conversation…', unavailable: 'Could not read the external conversation.',
    select: 'Select a conversation from the sidebar.' },
};

export function useExternalConversationCatalog() {
  const [catalog, setCatalog] = useState<ExternalViewerCatalog>({ threads: [], officialMore: false });
  const update = useRef<(more?: boolean) => void>(() => {});
  useEffect(() => {
    const api = window.harness.externalAccess;
    let active = true;
    let pending = false;
    let changed = false;
    let nextPage = false;
    function load(more = false) {
      if (pending) {
        if (more) nextPage = true;
        else changed = true;
        return;
      }
      pending = true;
      void (more ? api.moreOfficial() : api.list()).then(result => {
        if (active && !changed) setCatalog(result);
      }).catch(() => {}).finally(() => {
        pending = false;
        if (!active) return;
        if (changed) { changed = false; load(); }
        else if (nextPage) { nextPage = false; load(true); }
      });
    }
    update.current = load;
    const dispose = api.subscribe(event => { if (event.type === 'catalog') load(); });
    load();
    return () => { active = false; dispose(); update.current = () => {}; };
  }, []);
  const refresh = useCallback(() => update.current(), []);
  const more = useCallback(() => update.current(true), []);
  return { rows: catalog.threads, officialMore: catalog.officialMore, refresh, more };
}

export function ExternalConversationView({ thread, loadingThread, close, continueConversation }: {
  thread?: ExternalViewerThread;
  loadingThread?: boolean;
  close(): void;
  continueConversation?: () => void;
}) {
  const t = copy[useLanguage()];
  const api = window.harness.externalAccess;
  const [state, setState] = useState<SessionView>();
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const { id, scope, source } = thread ?? {};
  useEffect(() => {
    if (!id || !scope || !source) return;
    const ref = { id, scope, source };
    let active = true;
    let revision = 0;
    function load() {
      const attempt = ++revision;
      void api.read(ref).then(view => {
        if (!active || attempt !== revision) return;
        setState(view);
        setFailed(!view);
      }, () => { if (active && attempt === revision) setFailed(true); });
    }
    const expected = externalViewerKey(ref);
    const dispose = api.subscribe(event => {
      if (event.type === 'catalog' || externalViewerKey(event.ref) !== expected) return;
      if (event.type === 'refresh') { load(); return; }
      revision++;
      setState(event.view);
      setFailed(false);
    });
    load();
    return () => { active = false; dispose(); api.releaseView(ref); };
  }, [api, id, scope, source, refresh]);
  const title = thread?.title || (source === 'chrome' ? 'Chrome' : t.external);
  return <main className="workbench external-conversations">
    <header>
      <button type="button" title={t.back} aria-label={t.back} onClick={close}><ArrowLeftIcon /></button>
      <h2 title={title}>{title}</h2>
      {thread && <button type="button" title={t.copy} aria-label={t.copy} onClick={() => {
        void navigator.clipboard.writeText(thread.id).then(() => setCopied(true), () => {});
      }}><ClipboardDocumentIcon /></button>}
      {thread && <button type="button" title={t.reload} aria-label={t.reload} onClick={() => setRefresh(value => value + 1)}>
        <ArrowPathIcon />
      </button>}
      {!failed && state?.status === Status.Ready && continueConversation &&
        <button type="button" className="external-continue" onClick={continueConversation}>{t.continue}</button>}
    </header>
    {copied && <span className="sr-only" role="status">{t.copied}</span>}
    <div className="external-conversation-transcript">
      {failed ? <p role="alert">{t.unavailable}</p> : state && thread
        ? <Conversation state={state} variant="external" model={thread.model}
          previewAttachment={(_sessionId, messageId, index) => api.preview(thread, messageId, index)} />
        : <p role={thread || loadingThread ? 'status' : undefined}>{thread || loadingThread ? t.loading : t.select}</p>}
    </div>
  </main>;
}
