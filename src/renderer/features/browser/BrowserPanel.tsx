import {
  ArrowLeftIcon, ArrowPathIcon, ArrowRightIcon, BookmarkIcon, GlobeAltIcon, PauseIcon, PlayIcon,
  StopIcon, VideoCameraIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { type MutableRefObject, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  type BrowserBounds, type BrowserState, type DemonstrationAction, type HistoryAction, isBrowserFaviconDataUrl,
} from '@shared/browser/browser.js';
import { localHtmlAddress } from '@shared/browser/local-html.js';
import { i18nService } from '@/services/i18n';
import { Capture, demonstrationCopy, type DemoDraft } from '@/features/browser/recording/browser-demonstration';
import { BrowserRecordingSettings } from '@/features/browser/recording/BrowserRecordingSettings';
import { useBrowserAnnotation } from '@/features/browser/annotation/browser-annotation';
import { AddressBar } from './BrowserAddressBar';
import { BrowserLoadErrorPage } from './BrowserLoadErrorPage';
import { type BrowserSettingsTarget, useBrowserMenu } from './BrowserOverflowMenu';
import { BrowserHttpAuthModal } from './BrowserHttpAuthModal';
import { BrowserControlFeedback, ChromeConnection, type BrowserControl } from './BrowserControl';
import { availableNativeViewport, watchNativeViewport } from '@/shared/dom/native-viewport';
import { RecentFileCards } from '@/features/cowork/components/preview/recent-files';
import { WorkspaceFileIcon } from '@/features/cowork/components/shared/file-type-icon';
import './browser.css';

const labels = {
  zh: {
    go: '访问',
    recent: '最近访问', empty: '暂无访问记录', pin: '固定', unpin: '取消固定', remove: '移除', save: '无法保存最近访问记录。',
    back: '后退', forward: '前进', reload: '刷新', stop: '停止加载',
    loading: '正在读取最近访问…', record: '录制操作', pause: '暂停录制', resume: '继续录制', review: '操作演示', stopReview: '停止并预览',
  },
  en: {
    go: 'Go',
    recent: 'Recently visited', empty: 'No recent visits', pin: 'Pin', unpin: 'Unpin', remove: 'Remove', save: 'Could not save recent visits.',
    back: 'Back', forward: 'Forward', reload: 'Reload', stop: 'Stop loading',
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

export function BrowserSiteIcon({ faviconUrl, historyUrl, url }: { faviconUrl?: string; historyUrl?: string; url?: string }) {
  const [failed, setFailed] = useState<string>();
  const local = localHtmlAddress(url ?? historyUrl);
  useEffect(() => {
    if (historyUrl && !local && !isBrowserFaviconDataUrl(faviconUrl)) {
      void window.harness.browser.historyFavicon(historyUrl).catch(() => {});
    }
  }, [faviconUrl, historyUrl, local]);
  if (local) return <WorkspaceFileIcon name={decodeURIComponent(new URL(local).pathname)} appId={null} />;
  return isBrowserFaviconDataUrl(faviconUrl) && faviconUrl !== failed
    ? <img className="site-favicon" src={faviconUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailed(faviconUrl)} />
    : <GlobeAltIcon aria-hidden="true" />;
}

interface OpenSite { onOpen(url: string): void }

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
          <b aria-hidden="true"><BrowserSiteIcon faviconUrl={item.faviconUrl} url={item.url} historyUrl={visible ? item.url : undefined} /></b>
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

type ViewportPlacement = { bounds: BrowserBounds | null; applied: Promise<boolean> };

function sameBounds(first: BrowserBounds | null, second: BrowserBounds | null) {
  return first === second || !!first && !!second && first.x === second.x && first.y === second.y &&
    first.width === second.width && first.height === second.height;
}

// WebContentsView is composited above the renderer, including native HTML dialogs.
function useViewport(ref: RefObject<HTMLDivElement | null>, place: MutableRefObject<(() => ViewportPlacement) | undefined>,
  active: boolean, id: string | undefined, revision: number | undefined, onRevealed: () => void) {
  useLayoutEffect(() => {
    const api = window.harness.browser;
    if (!active || !id || revision === undefined) return;
    const box = ref.current!;
    let previous: ViewportPlacement | undefined;
    let awaitingReveal = true;
    let disposed = false;
    const sync = () => {
      const bounds = box.checkVisibility() ? availableNativeViewport(box.getBoundingClientRect()) : null;
      if (previous && sameBounds(bounds, previous.bounds)) return previous;
      if (!bounds) awaitingReveal = true;
      const placement: ViewportPlacement = {
        bounds,
        applied: api.layout(id, { revision, bounds }).then(applied => {
          if (applied && bounds && awaitingReveal && !disposed && previous === placement) {
            awaitingReveal = false;
            onRevealed();
          }
          return applied;
        }, () => {
          if (previous === placement) previous = undefined;
          return false;
        }),
      };
      previous = placement;
      return placement;
    };
    place.current = sync;
    const unwatch = watchNativeViewport(box, sync, { browser: true });
    return () => {
      disposed = true;
      place.current = undefined;
      unwatch();
      if (previous?.bounds) void api.layout(id, { revision, bounds: null }).catch(() => {});
    };
  }, [ref, place, active, id, revision, onRevealed]);
}

export function BrowserPanel({ state, active, onSettings, onDraft, onRecordingReview, onOpenRecording, sessionId, control }: {
  state?: BrowserState; active: boolean; onSettings(section: BrowserSettingsTarget): void;
  onDraft: DemoDraft; onRecordingReview(): void; sessionId: string; control: BrowserControl;
  onOpenRecording?(): Promise<'opened' | 'cancelled' | 'failed'>;
}) {
  const t = labels[i18nService.getLanguage()];
  const api = window.harness.browser;
  const id = state?.activeId;
  const panel = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const placeViewport = useRef<() => ViewportPlacement>();
  useEffect(() => {
    if (!active || !id) return;
    return api.onFocusAddress(target => {
      if (target !== id) return;
      const address = panel.current?.querySelector<HTMLInputElement>('#browser-url');
      address?.focus({ preventScroll: true });
      address?.select();
    });
  }, [active, api, id]);
  const authenticationId = state?.httpAuth?.id;
  useEffect(() => {
    if (!active && authenticationId) void api.answerHttpAuth({ id: authenticationId }).catch(() => false);
  }, [active, api, authenticationId]);
  const [suggestionsRoot, setSuggestionsRoot] = useState<HTMLDivElement | null>(null);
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
    prepareCapture: async () => {
      const box = viewport.current;
      const placement = placeViewport.current?.();
      if (!box || !placement?.bounds || !sameBounds(box.getBoundingClientRect(), placement.bounds) || !await placement.applied) return;
      return () => box.checkVisibility() && sameBounds(placement.bounds, availableNativeViewport(box.getBoundingClientRect()));
    },
  });
  const menu = useBrowserMenu({ state, active, blocked: annotation.active, onSettings, onRecording: () => showRecordingSettings(true) });
  useViewport(viewport, placeViewport, active && !annotation.active && !menu.obscuresPage,
    id, state?.viewportRevision, menu.clearPreview);
  const reload = state?.loading ? t.stop : t.reload;
  return <div className="web-panel" ref={panel}>
    <div className="web-toolbar">
      <button id="browser-back" title={t.back} aria-label={t.back} disabled={!state?.canBack}
        onClick={() => api.action('back', id)}><ArrowLeftIcon /></button>
      <button id="browser-forward" title={t.forward} aria-label={t.forward} disabled={!state?.canForward}
        onClick={() => api.action('forward', id)}><ArrowRightIcon /></button>
      <button id="browser-reload" title={reload} aria-label={reload} disabled={!state?.url}
        onClick={() => api.action(state?.loading ? 'stop' : 'reload', id)}>{state?.loading ? <XMarkIcon /> : <ArrowPathIcon />}</button>
      <AddressBar key={id} active={active} url={state?.url ?? ''} suggestionsRoot={suggestionsRoot}
        onOpen={url => id ? api.navigate(url, id) : undefined} />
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
    <div className="browser-address-suggestion-space" ref={setSuggestionsRoot} />
    {active && <BrowserControlFeedback control={control} />}
    {active && control.view?.effective === 'chrome' &&
      <ChromeConnection key={control.sessionId} control={control} onSettings={() => onSettings('browser')} />}
    {recordFailed && <p className="browser-option-feedback" role="alert">{recordingCopy.failed}</p>}
    {menu.content}
    {demonstration?.recording && (demonstration.pictures || demonstration.network) && active && !settingsOpen &&
      <Capture key={'capture:' + id} data={demonstration} act={demo} />}
    <div id="browser-viewport" ref={viewport} aria-busy={!!state?.loading} data-options-docked={menu.docked || undefined}>
      {menu.image && <img className="browser-menu-frame" src={menu.image} alt="" aria-hidden="true" draggable={false} />}
      {state?.error && <BrowserLoadErrorPage type={state.error} code={state.errorCode}
        retry={() => void api.action('reload', id)} disabled={!active || !id || !!state.loading} />}
      {annotation.overlay}
    </div>
    {settingsOpen && active && id && <BrowserRecordingSettings append={recorded} onOpenSaved={onOpenRecording}
      onStart={async options => {
        const started = await demo({ type: 'start', ...options });
        if (started) reportRecording(false);
        return started;
      }} onClose={() => showRecordingSettings(false)} />}
    {active && state?.httpAuth && <BrowserHttpAuthModal key={state.httpAuth.id}
      request={state.httpAuth} answer={api.answerHttpAuth} />}
  </div>;
}
