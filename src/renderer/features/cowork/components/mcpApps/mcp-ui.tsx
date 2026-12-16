import './mcp-ui.css';

import {
  ArrowPathIcon, ArrowTopRightOnSquareIcon, ArrowsPointingOutIcon, ShieldCheckIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { selectMcpAppIcon } from '@shared/plugins/mcp-app-icons.js';
import type { McpUiBounds, McpUiState, McpUiTarget } from '@shared/plugins/mcp-ui.js';
import type { PanelApp } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import { AppIcon } from '@/shared/components/app-icon';
import { covered, watchNativeViewport } from '@/shared/dom/native-viewport';
import { type MessageAppTab, useMessageApps } from './message-app-scope';
import { drawioAppId } from './drawio-editors';
import { DRAWIO_FILE_MAX_BYTES } from '../../../../../../plugins/extensions/drawio/file-contracts.mjs';

const drawioFileLimit = DRAWIO_FILE_MAX_BYTES / 1024 ** 2;

const labels = {
  zh: {
    reload: '重新加载应用', reopen: '重新打开应用', openDiagram: '打开画布',
    loading: '正在读取应用界面…', failed: '界面加载失败，请检查服务后重试。',
    drawingFileFailed: `无法打开图表。请检查文件是否为有效的 .drawio，大小上限为 ${drawioFileLimit} MiB。`,
    readOnly: '只读',
    resources: '加载同源资源', title: '允许本次加载这些资源吗？', allow: '允许本次加载', offline: '保持离线',
    prompt: '桌面端将从当前 MCP 服务获取以下文件。脚本可在沙箱中运行。界面会重新打开，未提交的输入将丢失。',
    partial: '部分资源未加载。', loaded: '已加载本次授权的资源。',
    pin: '在侧边栏打开', pinned: '已在侧边栏', view: '查看', expand: '放大应用', close: '关闭应用', restore: '返回消息',
  },
  en: {
    reload: 'Reload app', reopen: 'Reopen app', openDiagram: 'Open drawing',
    loading: 'Loading app…', failed: 'Cannot load the app. Check the service and retry.',
    drawingFileFailed: `Could not open the drawing. Check that it is a valid .drawio file up to ${drawioFileLimit} MiB.`,
    readOnly: 'Read only',
    resources: 'Load same-origin files', title: 'Allow these assets once?', allow: 'Allow once', offline: 'Stay offline',
    prompt: 'The desktop will fetch these files from the current MCP server. Scripts may run in the sandbox. The view will reload and discard unsent input.',
    partial: 'Some assets did not load.', loaded: 'Approved assets loaded.',
    pin: 'Open in sidebar', pinned: 'In sidebar', view: 'View', expand: 'Expand app', close: 'Close app', restore: 'Return to message',
  },
};
const minSharedHeaderWidth = 220;

interface Props {
  target: McpUiTarget;
  active: boolean;
  canOpen?: boolean;
  message?: { id: string; app: PanelApp; title: string; initiallyClosed?: boolean };
  expanded?: boolean;
  allowFullscreen?: boolean;
  onDisplayMode?(mode: 'inline' | 'fullscreen'): void;
  onFileViewed?(path: string): void;
  onClose?(): void;
}

function clipWithinScroll(bounds: DOMRect, viewport: HTMLElement) {
  const box = viewport.getBoundingClientRect();
  const left = Math.max(bounds.left, box.left + viewport.clientLeft);
  const top = Math.max(bounds.top, box.top + viewport.clientTop);
  return {
    x: left, y: top,
    width: Math.min(bounds.right, box.left + viewport.clientLeft + viewport.clientWidth) - left,
    height: Math.min(bounds.bottom, box.top + viewport.clientTop + viewport.clientHeight) - top,
  };
}

function Resource({
  target: { sessionId, appId, tool, seq, resultId, file }, active, message, expanded: sidebarExpanded,
  allowFullscreen = true, canOpen = true, onDisplayMode, onFileViewed, onClose,
}: Props) {
  const t = labels[useLanguage()];
  const workspace = file?.workspace;
  const path = file?.path;
  const source = useMemo<McpUiTarget>(() => ({
    sessionId, appId, tool, seq, resultId, file: workspace && path ? { workspace, path } : undefined,
  }), [sessionId, appId, tool, seq, resultId, workspace, path]);
  const drawio = appId === drawioAppId;
  const scope = useMessageApps();
  const viewport = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const heading = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const permit = useRef<HTMLDialogElement>(null);
  const permitTitle = useId();
  const headingId = useId();
  const syncPosition = useRef<() => Promise<boolean>>();
  const [id, identify] = useState(() => crypto.randomUUID());
  const [admitted, admit] = useState(false);
  const [closed, setClosed] = useState(() => !!message?.initiallyClosed && !scope?.editors.isRetained(source));
  const [openedOnce, setOpenedOnce] = useState(!closed);
  const [expanded, expand] = useState(false);
  const [shared, share] = useState(false);
  const [headerFits, setHeaderFits] = useState(false);
  const [height, setHeight] = useState<number>();
  const [ordinal, setOrdinal] = useState(1);
  const [editorTitle, setEditorTitle] = useState<string>();
  const [editorReady, setEditorReady] = useState(false);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [state, setState] = useState<McpUiState | null>(null);
  const [accessReadOnly, setAccessReadOnly] = useState<boolean>();
  const liveId = useRef<string>(undefined);
  const discard = useRef<string>();
  const updateTitle = scope?.updateTitle;
  const trackEditor = scope?.editors.update;
  const forgetEditor = scope?.editors.forget;
  const detachEditor = scope?.editors.detach;
  const focusEditor = scope?.editors.focus;
  const canRetain = scope?.editors.isRetained;
  const tab: MessageAppTab | undefined = message && `message-app:${sessionId}:${message.id}`;
  const dock = tab && scope?.tabs.get(tab);
  const dockViewport = dock ? dock.viewport : undefined;
  const started = !closed && admitted;
  const api = window.harness.mcpUi;
  const unpin = scope?.unpin;
  const number = scope?.number;

  useEffect(() => {
    if (active && started && status === 'ready' && (!drawio || editorReady) && path) onFileViewed?.(path);
  }, [active, drawio, editorReady, started, status, path, onFileViewed]);

  useLayoutEffect(() => {
    if (!tab || !unpin) return;
    if (number) setOrdinal(number(tab, sessionId, appId));
    if (!drawio) return () => unpin(tab);
  }, [appId, drawio, number, sessionId, tab, unpin]);

  useLayoutEffect(() => {
    if (!active || !canOpen || admitted || closed) return;
    const node = card.current;
    if (!message || !node || dockViewport) { admit(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) admit(true);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active, admitted, canOpen, closed, dockViewport, message]);

  useLayoutEffect(() => {
    if (!started) return;
    liveId.current = id;
    if (drawio) trackEditor?.(source, id, undefined, () => {
      discard.current = id;
      expand(false);
      setClosed(true);
      if (tab) unpin?.(tab);
    });
    const fail = () => {
      if (liveId.current !== id || discard.current === id) return;
      setStatus('failed');
      setEditorReady(false);
      if (drawio) forgetEditor?.(source, id);
    };
    const remove = api.failed(key => { if (key === id) fail(); });
    setStatus('loading');
    setEditorReady(false);
    setState(null);
    setAccessReadOnly(undefined);
    void api.open(id, source).then(result => {
      if (liveId.current !== id || discard.current === id) return;
      if (!result) { fail(); return; }
      setState(result);
      setStatus('ready');
      if (result.sharedHeader) share(true);
      if (drawio && result.editorState) {
        trackEditor?.(source, id, result.editorState);
        setEditorTitle(result.editorState.title);
        setEditorReady(result.editorState.ready);
      }
    }, fail);
    return () => {
      liveId.current = undefined;
      remove();
      if (drawio && discard.current !== id && canRetain?.(source)) {
        detachEditor?.(source, id);
        void api.detach(id);
      } else {
        if (drawio) {
          forgetEditor?.(source, id);
          if (tab) unpin?.(tab);
        }
        void api.close(id);
      }
    };
  }, [api, canRetain, detachEditor, drawio, forgetEditor, id, source, started, tab, trackEditor, unpin]);

  const presentation = expanded || sidebarExpanded
    ? 'expanded' : dock || !message ? 'sidebar' : 'inline';
  const readOnly = accessReadOnly ?? state?.readOnly;
  const notice = readOnly ? t.readOnly : undefined;
  const suffix = ordinal > 1 ? ` · #${ordinal}` : '';
  const title = message && (editorTitle || message.title).slice(0, 560 - suffix.length) + suffix;
  const merged = !!title && shared && headerFits && status === 'ready' && presentation === 'inline' && !closed;
  useLayoutEffect(() => {
    if (tab && title && dock) updateTitle?.(tab, title);
  }, [dock, tab, title, updateTitle]);
  const lightIcon = selectMcpAppIcon(message?.app.icons, 'light')?.src;
  const darkIcon = selectMcpAppIcon(message?.app.icons, 'dark')?.src;
  const initials = Array.from(message?.app.name.trim() ?? '').slice(0, 2).join('').toLocaleUpperCase();
  useLayoutEffect(() => {
    if (header.current) header.current.inert = merged;
  }, [merged]);

  useLayoutEffect(() => {
    const box = viewport.current;
    if (!active || !started || status === 'failed' || !box || (dock && !dockViewport)) return;
    let previous: string | undefined;
    let projected = Promise.resolve(false);
    const sync = () => {
      const rect = box.getBoundingClientRect();
      const { x, y, width, height } = rect;
      const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
      const display = dockViewport?.dataset.presentation === 'expanded' ? 'expanded' : presentation;
      const canShare = width >= minSharedHeaderWidth;
      if (presentation === 'inline') setHeaderFits(canShare);
      const clipper = presentation === 'inline' ? box.closest<HTMLElement>('.chat-scroll') : null;
      const clip = clipper ? clipWithinScroll(rect, clipper) : undefined;
      const occupied = clip ? new DOMRect(clip.x, clip.y, clip.width, clip.height) : rect;
      const bounds: McpUiBounds | null = x < window.innerWidth && y < window.innerHeight && width > 0 && height > 0 &&
        (!clip || clip.width > 0 && clip.height > 0) && box.checkVisibility() && !covered(occupied, box)
        ? {
            x, y, width, height, theme, clip, presentation: display,
            allowFullscreen: dockViewport ? dockViewport.dataset.appAllowFullscreen === 'true' : allowFullscreen,
          }
        : null;
      if (bounds && canShare && merged && title && heading.current && actions.current) {
        bounds.sharedHeader = {
          height: 44, left: Math.min(Math.floor(width * 0.45), Math.ceil(heading.current.getBoundingClientRect().width) + 14),
          right: Math.min(Math.floor(width * 0.55), Math.ceil(actions.current.getBoundingClientRect().width) + 12), title, notice,
          icon: theme === 'light' ? lightIcon : darkIcon, initials,
          controls: [{ action: 'pin', label: t.pin }, { action: 'expand', label: t.expand }, { action: 'close', label: t.close }],
        };
      }
      const key = JSON.stringify(bounds);
      if (key !== previous) {
        previous = key;
        if (drawio && bounds && (seq === undefined || dockViewport)) focusEditor?.(source, dockViewport ? tab : undefined);
        projected = api.layout(id, bounds).then(() => !!bounds, () => false);
      }
      return projected;
    };
    syncPosition.current = sync;
    const refresh = () => { void sync(); };
    const unwatch = watchNativeViewport(box, refresh, { theme: true, scroll: presentation === 'inline' });
    const resize = new ResizeObserver(refresh);
    if (heading.current) resize.observe(heading.current);
    if (actions.current) resize.observe(actions.current);
    const thread = presentation === 'inline' ? box.closest('.chat-list') : null;
    if (thread) resize.observe(thread);
    return () => {
      if (syncPosition.current === sync) syncPosition.current = undefined;
      unwatch();
      resize.disconnect();
      void api.layout(id, null);
    };
  }, [active, allowFullscreen, api, darkIcon, dock, dockViewport, drawio, focusEditor, id, initials, lightIcon, merged, notice,
    presentation, seq, source, started, status, t, tab, title]);

  useLayoutEffect(() => {
    if (!started) return;
    return api.events((viewId, event) => {
      if (viewId !== id || discard.current === id) return;
      if (event.type === 'sharedHeader') share(event.supported);
      if (drawio && event.type === 'editorState') {
        trackEditor?.(source, id, event);
        setEditorTitle(event.title);
        setEditorReady(event.ready);
      }
      if (event.type === 'readOnly') setAccessReadOnly(event.value);
      if (event.type === 'resize') setHeight(Math.min(1200, Math.max(160, event.height)));
      if (event.type === 'close' || event.type === 'header' && event.action === 'close') {
        if (closeView()) onClose?.();
      }
      if (event.type === 'header' && event.action === 'pin' && tab && message && title && !closed) {
        expand(false);
        scope?.pin(tab, sessionId, message.app, title);
      }
      if (event.type === 'header' && event.action === 'expand' && !closed) expand(true);
      if (event.type === 'display') {
        if (tab && dock) scope?.show(tab, event.mode);
        else if (message) expand(event.mode === 'fullscreen');
        else onDisplayMode?.(event.mode);
      }
    });
  });

  useLayoutEffect(() => {
    const surface = dialog.current;
    if (!expanded || !surface) return;
    const anchor = card.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    surface.showModal();
    restore.current?.focus({ preventScroll: true });
    return () => {
      surface.close();
      if (previous?.isConnected && previous.checkVisibility()) previous.focus({ preventScroll: true });
      else if (anchor?.isConnected) anchor.focus({ preventScroll: true });
    };
  }, [expanded]);

  function allowDiscard() {
    if (drawio && scope?.editors.allowClose([source]) === false) return false;
    discard.current = id;
    if (drawio) forgetEditor?.(source, id);
    return true;
  }

  function closeView() {
    if (!allowDiscard()) return false;
    if (tab) unpin?.(tab);
    expand(false);
    setClosed(true);
    return true;
  }

  function reload() {
    if (!canOpen) return;
    if (started && !allowDiscard()) return;
    setClosed(false);
    setOpenedOnce(true);
    setStatus('loading');
    setLoadingAssets(false);
    share(false);
    setHeight(undefined);
    setEditorTitle(undefined);
    admit(true);
    identify(crypto.randomUUID());
  }

  async function loadResources() {
    permit.current?.close();
    if (!await syncPosition.current?.() || liveId.current !== id) return;
    setLoadingAssets(true);
    const result = await api.resources(id).catch(() => null);
    if (liveId.current !== id) return;
    setLoadingAssets(false);
    setState(result);
    setStatus(result ? 'ready' : 'failed');
  }

  const resources = !closed && !loadingAssets && !readOnly && status === 'ready' && !!state?.resources.length;
  const assetsNotice = state?.partial === undefined ? undefined : state.partial ? t.partial : t.loaded;
  const assetControls = <>
    {resources && <button id={active && !message ? 'mcp-resources' : undefined} type="button"
      onClick={() => permit.current?.showModal()}>{t.resources}</button>}
    {assetsNotice && <span className="mcp-ui-notice" role="status">{assetsNotice}</span>}
  </>;
  const legacyViewport = active && !message;
  const surface = !closed && <div id={legacyViewport ? 'mcp-ui-viewport' : undefined}
    className="mcp-ui-viewport" ref={viewport} data-status={loadingAssets ? 'loading' : status}
    data-editor-ready={drawio ? editorReady : undefined}
    style={presentation === 'inline' && height ? { height } : undefined}>
    {(status === 'loading' || loadingAssets) && <div className="mcp-ui-loading" role="status"><ArrowPathIcon />{t.loading}</div>}
    {status === 'failed' && <div className="mcp-ui-loading" role="alert">{drawio && file ? t.drawingFileFailed : t.failed}</div>}
  </div>;
  const bar = (resources || assetsNotice || notice || status === 'failed' || closed) &&
    <div className="mcp-ui-bar mcp-ui-resources">
      {(resources || assetsNotice) && <ShieldCheckIcon aria-hidden="true" />}
      {notice && <span className="mcp-ui-notice">{notice}</span>}
      {assetControls}
      {(status === 'failed' || closed || assetsNotice) && <button id={active && !message ? 'mcp-ui-reload' : undefined}
        type="button" disabled={!canOpen} title={closed ? t.reopen : t.reload} aria-label={closed ? t.reopen : t.reload}
        onClick={reload}><ArrowPathIcon /></button>}
    </div>;
  const resourceDialog = resources && <dialog ref={permit} className="model-settings mcp-resource-dialog"
    id={active && !message ? 'mcp-resource-dialog' : undefined} aria-labelledby={permitTitle}>
    <h2 id={permitTitle}>{t.title}</h2>
    <p>{t.prompt}</p>
    <ul dir="ltr">{state?.resources.map((url, index) => <li key={index}>{url}</li>)}</ul>
    <footer>
      <button id={active && !message ? 'mcp-offline' : undefined} autoFocus
        onClick={() => permit.current?.close()}>{t.offline}</button>
      <button className="primary-action" id={active && !message ? 'mcp-allow-resources' : undefined}
        onClick={() => void loadResources()}>{t.allow}</button>
    </footer>
  </dialog>;

  if (!message) return <section className="mcp-ui" data-presentation="sidebar">
    {bar}{surface}{resourceDialog}
  </section>;

  return <section className="mcp-ui mcp-message-app" ref={card} tabIndex={-1}
    data-message-app={message.id} data-pinned={!!dock} data-merged={merged}>
    <div ref={header} className="mcp-ui-bar mcp-message-app-heading" aria-hidden={merged || undefined}>
      <div className="mcp-ui-heading-label" ref={heading}>
        <AppIcon app={message.app} />
        <bdi title={title}>{title}</bdi>
        {dock && <span className="mcp-ui-notice">{t.pinned}</span>}
        {notice && <span className="mcp-ui-notice">{notice}</span>}
      </div>
      <div className="mcp-ui-actions" ref={actions}>
        {dock && tab ? <button type="button" data-mcp-result={message.id} onClick={() => scope?.show(tab)}
          aria-label={`${t.view} · ${title}`}>{t.view}<ArrowTopRightOnSquareIcon /></button>
          : !openedOnce ? <button type="button" disabled={!canOpen} data-mcp-reopen title={t.openDiagram}
            aria-label={t.openDiagram} onClick={reload}>{t.openDiagram}<ArrowTopRightOnSquareIcon /></button>
          : closed || status === 'failed' ? <button type="button" disabled={!canOpen} data-mcp-reopen title={closed ? t.reopen : t.reload}
            aria-label={closed ? t.reopen : t.reload} onClick={reload}><ArrowPathIcon /></button>
            : <>
              {tab && <button type="button" disabled={!started && !canOpen} data-mcp-result={message.id}
                title={t.pin} aria-label={t.pin}
                onClick={() => { admit(true); scope?.pin(tab, sessionId, message.app, title ?? message.title); }}><ArrowTopRightOnSquareIcon /></button>}
              <button type="button" disabled={!started && !canOpen} title={t.expand} aria-label={t.expand} data-mcp-expand
                onClick={() => { admit(true); expand(true); }}><ArrowsPointingOutIcon /></button>
              <button type="button" title={t.close} aria-label={t.close} data-mcp-close
                onClick={closeView}><XMarkIcon /></button>
            </>}
      </div>
    </div>
    {!dock && !expanded && <>
      {(resources || assetsNotice) && <div className="mcp-ui-bar mcp-ui-resources">{assetControls}</div>}
      {surface}{resourceDialog}
    </>}
    {dockViewport && !expanded && createPortal(<section className="mcp-ui" data-presentation="sidebar">
      {bar}{surface}{resourceDialog}
    </section>, dockViewport)}
    {expanded && createPortal(
      <dialog ref={dialog} className="mcp-ui-expanded" aria-labelledby={headingId}
        onCancel={event => { event.preventDefault(); expand(false); }}>
        <div className="mcp-ui mcp-ui-expanded-card">
          <div className="mcp-ui-bar mcp-ui-expanded-heading">
            <div className="mcp-ui-heading-label">
              <bdi id={headingId} title={title}>{title}</bdi>
              {notice && <span className="mcp-ui-notice">{notice}</span>}
            </div>
            <button type="button" ref={restore} data-mcp-restore title={t.restore} aria-label={t.restore}
              onClick={() => expand(false)}><XMarkIcon /></button>
          </div>
          {(resources || assetsNotice || status === 'failed') && bar}
          {surface}{resourceDialog}
        </div>
      </dialog>, document.body,
    )}
  </section>;
}

export function McpUi(props: Props) {
  return <Resource key={JSON.stringify(props.target)} {...props} />;
}
