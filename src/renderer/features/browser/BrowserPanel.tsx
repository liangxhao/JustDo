import {
  ArrowLeftIcon, ArrowPathIcon, ArrowRightIcon, BookmarkIcon, GlobeAltIcon, MagnifyingGlassIcon, PauseIcon, PlayIcon,
  StopIcon, VideoCameraIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  browserSearchPresets, type BrowserState, type DemonstrationAction, type HistoryAction, isBrowserFaviconDataUrl, resolveBrowserInput,
} from '@shared/browser/browser.js';
import { i18nService } from '@/services/i18n';
import { savePreferences, usePreferences } from '@/services/rendererPreferences';
import { Capture, demonstrationCopy, type DemoDraft } from '@/features/browser/recording/browser-demonstration';
import { BrowserRecordingSettings } from '@/features/browser/recording/BrowserRecordingSettings';
import { useBrowserAnnotation } from '@/features/browser/annotation/browser-annotation';
import { type BrowserSettingsTarget, useBrowserMenu } from './BrowserOverflowMenu';
import { BrowserControlFeedback, ChromeConnection, type BrowserControl } from './BrowserControl';
import { covered, watchNativeViewport } from '@/shared/dom/native-viewport';
import { RecentFileCards } from '@/features/cowork/components/preview/recent-files';
import './browser.css';

const labels = {
  zh: {
    placeholder: '输入网址', search: '输入网址或搜索', go: '访问', invalid: '请输入有效的 HTTP 或 HTTPS 地址，不要包含账号或密码。',
    chooseSearch: '选择搜索引擎', searchSaveError: '无法保存搜索引擎，请重试。',
    recent: '最近访问', empty: '暂无访问记录', pin: '固定', unpin: '取消固定', remove: '移除', save: '无法保存最近访问记录。',
    back: '后退', forward: '前进', reload: '刷新', stop: '停止加载', load: '无法打开此网页，请检查网址和网络后刷新。',
    crash: '网页停止响应，请刷新重试。',
    loading: '正在读取最近访问…', record: '录制操作', pause: '暂停录制', resume: '继续录制', review: '操作演示', stopReview: '停止并预览',
  },
  en: {
    placeholder: 'Enter a web address', search: 'Enter a web address or search', go: 'Go', invalid: 'Enter an HTTP or HTTPS address without credentials.',
    chooseSearch: 'Choose a search engine', searchSaveError: 'Could not save the search engine. Try again.',
    recent: 'Recently visited', empty: 'No recent visits', pin: 'Pin', unpin: 'Unpin', remove: 'Remove', save: 'Could not save recent visits.',
    back: 'Back', forward: 'Forward', reload: 'Reload', stop: 'Stop loading', load: 'Check the address and your connection, then reload.',
    crash: 'Page unavailable. Reload to try again.',
    loading: 'Loading recent visits…', record: 'Record actions', pause: 'Pause recording', resume: 'Resume recording', review: 'Operation recording', stopReview: 'Stop and preview',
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

export function BrowserSiteIcon({ faviconUrl, historyUrl }: { faviconUrl?: string; historyUrl?: string }) {
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (historyUrl && !isBrowserFaviconDataUrl(faviconUrl)) {
      void window.harness.browser.historyFavicon(historyUrl).catch(() => {});
    }
  }, [faviconUrl, historyUrl]);
  return isBrowserFaviconDataUrl(faviconUrl) && faviconUrl !== failed
    ? <img className="site-favicon" src={faviconUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailed(faviconUrl)} />
    : <GlobeAltIcon aria-hidden="true" />;
}

interface OpenSite { onOpen(url: string): void }

function Location({ onOpen, url }: OpenSite & { url?: string }) {
  const lang = i18nService.getLanguage();
  const t = labels[lang];
  const { browserSearchTemplate } = usePreferences();
  const searchEnabled = browserSearchTemplate !== '';
  const placeholder = searchEnabled ? t.search : t.placeholder;
  const [draft, edit] = useState<string>();
  const [query, setQuery] = useState<string>();
  const [error, setError] = useState<'address' | 'save'>();
  const [saving, setSaving] = useState(false);
  const savingSearch = useRef(false);
  const id = url === undefined ? 'launch' : 'browser';
  const value = draft ?? url ?? '';
  useLayoutEffect(() => {
    edit(undefined);
    setQuery(undefined);
    setError(undefined);
  }, [url]);

  function reset() {
    edit(undefined);
    setQuery(undefined);
    setError(undefined);
  }

  function submit() {
    const target = resolveBrowserInput(value, browserSearchTemplate);
    setError(target ? undefined : 'address');
    setQuery(target && 'query' in target ? target.query : undefined);
    if (target && 'url' in target) {
      edit(undefined);
      onOpen(target.url);
    }
  }

  async function chooseSearch(template: string, button: HTMLButtonElement) {
    if (!query || savingSearch.current) return;
    const target = resolveBrowserInput(query, template);
    if (!target || !('url' in target)) return;
    savingSearch.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await savePreferences({ browserSearchTemplate: template });
      if (button.checkVisibility()) {
        reset();
        onOpen(target.url);
      }
    } catch {
      setError('save');
    } finally {
      savingSearch.current = false;
      setSaving(false);
    }
  }

  const field = <form className="web-address" onSubmit={event => { event.preventDefault(); if (!saving) submit(); }}>
    {url === undefined ? <MagnifyingGlassIcon /> : <GlobeAltIcon />}
    <input id={id + '-url'} type="text" inputMode={searchEnabled ? 'search' : 'url'} spellCheck={false} autoComplete="off"
      value={value} aria-label={placeholder} placeholder={placeholder} aria-invalid={error === 'address'} readOnly={saving}
      onFocus={event => event.target.select()} onChange={event => {
        edit(event.target.value);
        setQuery(undefined);
        setError(undefined);
      }} />
    <button id={id + '-go'} disabled={saving || !value.trim()} aria-label={t.go} title={t.go}><ArrowRightIcon /></button>
  </form>;
  return <div className="web-location"
    onBlur={event => {
      if (url && !savingSearch.current && !event.currentTarget.contains(event.relatedTarget)) reset();
    }}
    onKeyDown={event => { if (event.key === 'Escape' && !saving) reset(); }}>
    {field}
    {query && <div id={id + '-search-choices'} className="web-search-choices" role="group" aria-label={t.chooseSearch}>
      <span role="status">{t.chooseSearch}</span>
      {browserSearchPresets.map(preset => <button type="button" key={preset.id} data-search-provider={preset.id} disabled={saving}
        onClick={event => void chooseSearch(preset.template, event.currentTarget)}>{preset.name[lang]}</button>)}
    </div>}
    {error && <p role="alert">{error === 'address' ? t.invalid : t.searchSaveError}</p>}
  </div>;
}

export function AddressBar({ onOpen }: OpenSite) {
  return <Location onOpen={onOpen} />;
}

export function RecentSites({ onOpen, recent, visible, files }: OpenSite & {
  recent?: BrowserState['recent']; visible: boolean;
  files: { paths: string[]; open(path: string): void; remove(path: string): void };
}) {
  const t = labels[i18nService.getLanguage()];
  const [failed, setFailed] = useState(false);
  const change = (url: string, action: HistoryAction) => {
    setFailed(false);
    void window.harness.browser.history(url, action).catch(() => setFailed(true));
  };
  const available = 8 - (recent?.filter(item => item.pinned).length ?? 0);
  const paths = files.paths.slice(0, Math.max(0, available));
  const sites = recent?.slice(0, 8 - paths.length);
  return <section aria-label={t.recent}>
    <h2>{t.recent}</h2>
    {!recent && <p className="web-empty" role="status">{t.loading}</p>}
    {sites?.length === 0 && !paths.length && <p className="web-empty">{t.empty}</p>}
    <div className="web-sites">{sites?.map(item => {
      const pin = item.pinned ? t.unpin : t.pin;
      return <div key={item.url} className="web-site" data-recent-url={item.url} onContextMenu={event => {
        event.preventDefault();
        const menu = event.currentTarget.querySelector<HTMLElement>('[popover]')!;
        menu.showPopover();
        menu.style.left = Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 8) + 'px';
        menu.style.top = Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 8) + 'px';
        menu.querySelector('button')?.focus();
      }}>
        <button className="recent-open" title={item.title + '\n' + item.url} onClick={() => onOpen(item.url)}>
          <b aria-hidden="true"><BrowserSiteIcon faviconUrl={item.faviconUrl} historyUrl={visible ? item.url : undefined} /></b>
          <span>{item.title}</span>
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
    })}
      <RecentFileCards paths={paths} onOpen={files.open} onRemove={files.remove} />
    </div>
    {failed && <p className="web-warning" role="alert">{t.save}</p>}
  </section>;
}

// WebContentsView is composited above the renderer, including native HTML dialogs.
// Keep the page alive while a tab or dialog temporarily covers its viewport.
function useViewport(active: boolean, id: string | undefined, onRevealed: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const api = window.harness.browser;
    if (!active || !id) return;
    const box = ref.current!;
    let previous: string | undefined;
    let disposed = false;
    const sync = () => {
      const rect = box.getBoundingClientRect();
      const visible = !covered(rect) && box.checkVisibility();
      const { x, y, width, height } = rect;
      const bounds = visible && width && height ? { x, y, width, height } : null;
      const key = JSON.stringify(bounds);
      if (key === previous) return;
      previous = key;
      void api.layout(id, bounds).then(() => {
        if (bounds && !disposed && key === previous) onRevealed();
      }).catch(() => {});
    };
    const unwatch = watchNativeViewport(box, sync);
    return () => {
      disposed = true;
      unwatch();
      void api.layout(id, null);
    };
  }, [active, id, onRevealed]);
  return ref;
}

export function BrowserPanel({ state, active, onSettings, onDraft, onRecordingReview, sessionId, control }: {
  state?: BrowserState; active: boolean; onSettings(section: BrowserSettingsTarget): void;
  onDraft: DemoDraft; onRecordingReview(): void; sessionId: string; control: BrowserControl;
}) {
  const t = labels[i18nService.getLanguage()];
  const api = window.harness.browser;
  const id = state?.activeId;
  const [settingsOpen, showRecordingSettings] = useState(false);
  useLayoutEffect(() => { showRecordingSettings(false); }, [id, active]);
  const [recordFailed, reportRecording] = useState(false);
  const demonstration = state?.demonstration;
  const recorded = !!(demonstration?.steps.length || demonstration?.requests.length);
  const recordingCopy = demonstrationCopy[i18nService.getLanguage()];
  const demo = (action: DemonstrationAction) => id
    ? api.demonstration(id, action).catch(() => false) : Promise.resolve(false);
  const ready = !!id && active && !!state?.url && !state.loading && !state.error;
  const annotation = useBrowserAnnotation({
    id, sessionId, url: state?.url, revision: state?.documentRevision,
    available: ready && !!sessionId && !demonstration?.recording && !settingsOpen, bridge: api.annotation, onDraft,
  });
  const menu = useBrowserMenu({ state, active, blocked: annotation.active, onSettings, onRecording: () => showRecordingSettings(true) });
  const viewport = useViewport(active && !settingsOpen && !annotation.active && !annotation.menuOpen && !menu.obscuresPage,
    id, menu.clearPreview);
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
      <div className="browser-record-tools">
        {demonstration?.recording ? <>
          <span data-paused={!!demonstration.paused} className="browser-record-count">{demonstration.steps.length}</span>
          <button id="browser-record-pause" type="button" aria-pressed={!!demonstration.paused}
            title={demonstration.paused ? t.resume : t.pause} aria-label={demonstration.paused ? t.resume : t.pause}
            onClick={() => void demo(demonstration.paused ? 'resume' : 'pause').then(ok => reportRecording(!ok))}>
            {demonstration.paused ? <PlayIcon /> : <PauseIcon />}
          </button>
          <button id="browser-demo-button" type="button" title={t.stopReview} aria-label={t.stopReview}
            onClick={() => void demo('stop').then(ok => { reportRecording(!ok); if (ok) onRecordingReview(); })}><StopIcon /></button>
        </> : recorded ? <button id="browser-demo-button" className="browser-record-review" type="button"
          aria-label={t.review} onClick={onRecordingReview}>{t.review}</button> :
          <button id="browser-demo-button" type="button" title={t.record} aria-label={t.record}
            disabled={!ready || annotation.active} onClick={() => void demo({ type: 'start', pictures: false, network: false })
              .then(ok => reportRecording(!ok))}><VideoCameraIcon /></button>}
      </div>
      {annotation.toolbar}
      {menu.toolbar}
    </div>
    {active && <BrowserControlFeedback control={control} />}
    {active && control.view?.effective === 'chrome' &&
      <ChromeConnection key={control.sessionId} control={control} onSettings={() => onSettings('browser')} />}
    {recordFailed && <p className="browser-option-feedback" role="alert">{recordingCopy.failed}</p>}
    {menu.content}
    {demonstration?.recording && (demonstration.pictures || demonstration.network) && active && !settingsOpen &&
      <Capture key={'capture:' + id} data={demonstration} act={demo} />}
    <div id="browser-viewport" ref={viewport} aria-busy={!!state?.loading} data-options-docked={menu.docked || undefined}>
      {menu.image && <img className="browser-menu-frame" src={menu.image} alt="" aria-hidden="true" draggable={false} />}
      {state?.error && <p role="alert">{t[state.error]}</p>}
      {annotation.overlay}
    </div>
    {settingsOpen && active && id && <BrowserRecordingSettings append={recorded}
      onStart={async options => {
        const started = await demo({ type: 'start', ...options });
        if (started) reportRecording(false);
        return started;
      }} onClose={() => showRecordingSettings(false)} />}
  </div>;
}
