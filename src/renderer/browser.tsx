import {
  ArrowDownTrayIcon, ArrowLeftIcon, ArrowPathIcon, ArrowRightIcon, BookmarkIcon, ClipboardDocumentListIcon, GlobeAltIcon,
  SparklesIcon, MagnifyingGlassIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type BrowserDownload, type BrowserState, type DemonstrationAction, type DownloadAction, type HistoryAction, webAddress } from '../browser.js';
import { i18nService } from './i18n';
import { Capture, Demonstration, demonstrationCopy, type DemoDraft } from './browser-demonstration';
import { covered } from './native-viewport';
import './browser.css';

const labels = {
  zh: {
    placeholder: '输入网址', go: '访问', invalid: '请输入有效的 HTTP 或 HTTPS 地址，不要包含账号或密码。',
    recent: '最近访问', empty: '暂无访问记录', pin: '固定', unpin: '取消固定', remove: '移除', save: '无法保存最近访问记录。',
    back: '后退', forward: '前进', reload: '刷新', stop: '停止加载', load: '无法打开此网页，请检查网址和网络后刷新。',
    crash: '网页停止响应，请刷新重试。',
    loading: '正在读取最近访问…', enabled: '浏览器操作已启用，每次需确认。打开插件设置', disabled: '浏览器操作已关闭。打开插件设置',
  },
  en: {
    placeholder: 'Enter a web address', go: 'Go', invalid: 'Enter an HTTP or HTTPS address without credentials.',
    recent: 'Recently visited', empty: 'No recent visits', pin: 'Pin', unpin: 'Unpin', remove: 'Remove', save: 'Could not save recent visits.',
    back: 'Back', forward: 'Forward', reload: 'Reload', stop: 'Stop loading', load: 'Check the address and your connection, then reload.',
    crash: 'Page unavailable. Reload to try again.',
    loading: 'Loading recent visits…', enabled: 'Browser actions on with approval. Open plugins', disabled: 'Browser actions off. Open plugins',
  },
};

export function useBrowser() {
  const [state, setState] = useState<BrowserState>();
  useEffect(() => {
    const api = window.harness.browser;
    const unsubscribe = api.subscribe(setState);
    void api.state().then(initial => setState(latest => latest ?? initial));
    return unsubscribe;
  }, []);
  return state;
}

function address(value: string) {
  const raw = value.trim();
  if (/^[a-z][\w+.-]*:/i.test(raw) && !/^[\w.-]+:\d+(?:[/?#]|$)/i.test(raw)) return webAddress(raw);
  const loopback = /^(?:localhost|127(?:\.\d+){3}|\[::1\])(?=[:/?#]|$)/i.test(raw);
  if (/^[/?#]/.test(raw)) return;
  return webAddress((loopback ? 'http://' : 'https://') + raw);
}

interface OpenSite { onOpen(url: string): void }

function Location({ onOpen, url }: OpenSite & { url?: string }) {
  const t = labels[i18nService.getLanguage()];
  const [draft, edit] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const id = url === undefined ? 'launch' : 'browser';
  const value = draft ?? url ?? '';
  useEffect(() => { edit(undefined); setInvalid(false); }, [url]);
  return <div className="web-location">
    <form className="web-address" onSubmit={event => {
      event.preventDefault();
      const target = address(value);
      setInvalid(!target);
      if (!target) return;
      edit(undefined);
      onOpen(target);
    }}>
      {url === undefined ? <MagnifyingGlassIcon /> : <GlobeAltIcon />}
      <input id={id + '-url'} type="text" inputMode="url" spellCheck={false} autoComplete="off"
        value={value} aria-label={t.placeholder} placeholder={t.placeholder} aria-invalid={invalid}
        onFocus={event => event.target.select()} onChange={event => { edit(event.target.value); setInvalid(false); }}
        onBlur={event => {
          if (url && !event.currentTarget.form?.contains(event.relatedTarget)) { edit(undefined); setInvalid(false); }
        }}
        onKeyDown={event => { if (event.key === 'Escape') { edit(undefined); setInvalid(false); } }} />
      <button id={id + '-go'} disabled={!value.trim()} aria-label={t.go} title={t.go}><ArrowRightIcon /></button>
    </form>
    {invalid && <p role="alert">{t.invalid}</p>}
  </div>;
}

export function AddressBar({ onOpen }: OpenSite) {
  return <Location onOpen={onOpen} />;
}

export function RecentSites({ onOpen, recent }: OpenSite & { recent?: BrowserState['recent'] }) {
  const t = labels[i18nService.getLanguage()];
  const [failed, setFailed] = useState(false);
  const change = (url: string, action: HistoryAction) => {
    setFailed(false);
    void window.harness.browser.history(url, action).catch(() => setFailed(true));
  };
  return <section aria-label={t.recent}>
    <h2>{t.recent}</h2>
    {!recent && <p className="web-empty" role="status">{t.loading}</p>}
    {recent?.length === 0 && <p className="web-empty">{t.empty}</p>}
    <div className="web-sites">{recent?.map(item => {
      const pin = item.pinned ? t.unpin : t.pin;
      const host = new URL(item.url).hostname.replace(/^www\./, '');
      return <div key={item.url} className="web-site" data-recent-url={item.url} onContextMenu={event => {
        event.preventDefault();
        const menu = event.currentTarget.querySelector<HTMLElement>('[popover]')!;
        menu.showPopover();
        menu.style.left = Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 8) + 'px';
        menu.style.top = Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 8) + 'px';
        menu.querySelector('button')?.focus();
      }}>
        <button className="recent-open" title={item.title + '\n' + item.url} onClick={() => onOpen(item.url)}>
          <b aria-hidden="true">{host.slice(0, 1).toUpperCase()}</b><span>{item.title}</span>
        </button>
        <button className="recent-pin" title={pin} aria-label={pin} aria-pressed={item.pinned}
          onClick={() => change(item.url, item.pinned ? 'unpin' : 'pin')}><BookmarkIcon /></button>
        <button className="recent-delete" title={t.remove} aria-label={t.remove}
          onClick={() => change(item.url, 'delete')}><XMarkIcon /></button>
        <div className="recent-menu" ref={menu => { if (menu) menu.popover = 'auto'; }}
          onClick={event => event.currentTarget.hidePopover()}>
          <button onClick={() => onOpen(item.url)}>{t.go}</button>
          <button onClick={() => change(item.url, item.pinned ? 'unpin' : 'pin')}>{pin}</button>
          <button onClick={() => change(item.url, 'delete')}>{t.remove}</button>
        </div>
      </div>;
    })}</div>
    {failed && <p className="web-warning" role="alert">{t.save}</p>}
  </section>;
}

// WebContentsView is composited above the renderer, including native HTML dialogs.
// Keep the page alive while a tab or dialog temporarily covers its viewport.
function useViewport(active: boolean, id?: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const api = window.harness.browser;
    if (!active || !id) return;
    const box = ref.current!;
    let previous: string | undefined;
    const sync = () => {
      const rect = box.getBoundingClientRect();
      const visible = !covered(rect) && box.checkVisibility();
      const { x, y, width, height } = rect;
      const bounds = visible && width && height ? { x, y, width, height } : null;
      const key = JSON.stringify(bounds);
      if (key === previous) return;
      previous = key;
      void api.layout(id, bounds);
    };
    const resize = new ResizeObserver(sync);
    resize.observe(box);
    const modal = new MutationObserver(sync);
    modal.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'aria-modal', 'hidden'] });
    window.addEventListener('resize', sync);
    document.addEventListener('transitionend', sync);
    sync();
    return () => {
      resize.disconnect();
      modal.disconnect();
      window.removeEventListener('resize', sync);
      document.removeEventListener('transitionend', sync);
      void api.layout(id, null);
    };
  }, [active, id]);
  return ref;
}

const downloadCopy = {
  zh: {
    title: '下载', empty: '暂无下载记录', close: '关闭', paused: '已暂停', completed: '已完成', cancelled: '已取消',
    progressing: '下载中', interrupted: '已中断', pause: '暂停', resume: '继续', cancel: '取消',
    reveal: '显示所在文件夹', failed: '无法处理该下载，请检查文件或下载状态。',
  },
  en: {
    title: 'Downloads', empty: 'No downloads yet', close: 'Close', paused: 'Paused', completed: 'Completed', cancelled: 'Cancelled',
    progressing: 'Downloading', interrupted: 'Interrupted', pause: 'Pause', resume: 'Resume', cancel: 'Cancel',
    reveal: 'Show in folder', failed: 'Could not perform this action. Check the file or download status.',
  },
};

function Downloads({ items, close }: { items: BrowserDownload[]; close(): void }) {
  const t = downloadCopy[i18nService.getLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, report] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  async function act(id: string, action: DownloadAction) {
    report(!await window.harness.browser.download(id, action).catch(() => false));
  }
  return <dialog ref={dialog} id="browser-downloads" aria-label={t.title} onClose={close}>
    <header><h2>{t.title}</h2><button aria-label={t.close} onClick={() => dialog.current?.close()}><XMarkIcon /></button></header>
    <div className="browser-download-list">
      {!items.length && <p>{t.empty}</p>}
      {items.map(item => <article key={item.id} data-download-status={item.status}>
        <strong title={item.filename}>{item.filename}</strong>
        <p>{t[item.status]}{item.total > 0 && item.status === 'progressing' &&
          ' · ' + Math.min(100, Math.floor(100 * item.received / item.total)) + '%'}</p>
        <div>
          {item.status === 'progressing' && <button onClick={() => void act(item.id, 'pause')}>{t.pause}</button>}
          {item.pending && item.resumable && ['paused', 'interrupted'].includes(item.status) &&
            <button onClick={() => void act(item.id, 'resume')}>{t.resume}</button>}
          {item.pending && <button onClick={() => void act(item.id, 'cancel')}>{t.cancel}</button>}
          {item.status === 'completed' && <button onClick={() => void act(item.id, 'reveal')}>{t.reveal}</button>}
        </div>
      </article>)}
    </div>
    {failed && <p role="alert">{t.failed}</p>}
  </dialog>;
}

export function BrowserPanel({ state, active, enabled, onPlugins, onDraft, sessionId }: {
  state?: BrowserState; active: boolean; enabled: boolean; onPlugins(): void; onDraft: DemoDraft; sessionId: string;
}) {
  const t = labels[i18nService.getLanguage()];
  const api = window.harness.browser;
  const id = state?.activeId;
  const [downloadsOpen, showDownloads] = useState(false);
  const [demoOpen, showDemo] = useState(false);
  const downloadsTitle = downloadCopy[i18nService.getLanguage()].title;
  const demonstration = state?.demonstration;
  const demoTitle = demonstrationCopy[i18nService.getLanguage()][demonstration?.recording ? 'stop' : 'title'];
  const demo = (action: DemonstrationAction) => id
    ? api.demonstration(id, action).catch(() => false) : Promise.resolve(false);
  const viewport = useViewport(active && !downloadsOpen && !demoOpen, id);
  const reload = state?.loading ? t.stop : t.reload;
  return <div className="web-panel">
    <div className="web-toolbar">
      <button id="browser-back" title={t.back} aria-label={t.back} disabled={!state?.canBack}
        onClick={() => api.action('back', id)}><ArrowLeftIcon /></button>
      <button id="browser-forward" title={t.forward} aria-label={t.forward} disabled={!state?.canForward}
        onClick={() => api.action('forward', id)}><ArrowRightIcon /></button>
      <button id="browser-reload" title={reload} aria-label={reload} disabled={!state?.url}
        onClick={() => api.action(state?.loading ? 'stop' : 'reload', id)}>{state?.loading ? <XMarkIcon /> : <ArrowPathIcon />}</button>
      <Location key={id} url={state?.url ?? ''} onOpen={url => { if (id) void api.navigate(url, id); }} />
      <button id="browser-download-button" title={downloadsTitle} aria-label={downloadsTitle}
        onClick={() => showDownloads(true)}><ArrowDownTrayIcon /></button>
      <button id="browser-demo-button" title={demoTitle} aria-label={demoTitle} data-recording={!!demonstration?.recording}
        disabled={!id} onClick={() => {
          if (demonstration?.recording) void demo('stop').then(ok => { if (ok) showDemo(true); });
          else showDemo(true);
        }}><ClipboardDocumentListIcon /></button>
      <button id="browser-tools" data-enabled={enabled} title={enabled ? t.enabled : t.disabled}
        aria-label={enabled ? t.enabled : t.disabled} onClick={onPlugins}><SparklesIcon /></button>
    </div>
    {demonstration?.recording && active && <Capture key={id} data={demonstration} act={demo} />}
    <div id="browser-viewport" ref={viewport} aria-busy={!!state?.loading}>
      {state?.error && <p role="alert">{t[state.error]}</p>}
    </div>
    {downloadsOpen && active && <Downloads items={state?.downloads ?? []} close={() => showDownloads(false)} />}
    {demoOpen && active && id && demonstration && <Demonstration key={id} id={id} sessionId={sessionId}
      data={demonstration} act={demo} onDraft={onDraft} close={() => showDemo(false)} />}
  </div>;
}
