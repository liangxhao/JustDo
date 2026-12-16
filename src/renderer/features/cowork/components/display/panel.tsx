import {
  ChatBubbleLeftEllipsisIcon, CommandLineIcon, DocumentPlusIcon, ExclamationTriangleIcon, FolderIcon,
  FolderOpenIcon, GlobeAltIcon, RectangleStackIcon, Square2StackIcon, VideoCameraIcon,
} from '@heroicons/react/24/outline';
import { type PointerEvent as ReactPointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type ModelInfo, type PanelApp, type SelectedAttachment, Status } from '@shared/protocol.js';
import type { BrowserOpenTarget, RecordingOpenedRevision, RecordingReviewAction, RecordingReviewExport } from '@shared/browser/browser.js';
import { localHtmlAddress, nativeHtmlInput } from '@shared/browser/local-html.js';
import type { RecordingBodyDirection } from '@shared/browser/recording-network.js';
import { defaultShortcuts, keyBinding } from '@shared/app/shortcuts.js';
import type { Diagram } from '../../../../../../plugins/extensions/drawio/contracts.js';
import { usePreferences } from '@/services/rendererPreferences';
import { BrowserPanel, BrowserSiteIcon, RecentSites, useBrowser } from '@/features/browser/BrowserPanel';
import { AddressBar } from '@/features/browser/BrowserAddressBar';
import { BrowserControlFeedback, ChromeConnection, type BrowserControl } from '@/features/browser/BrowserControl';
import type { BrowserSettingsTarget } from '@/features/browser/BrowserOverflowMenu';
import { BrowserRecordingReview } from '@/features/browser/recording/BrowserRecordingReview';
import { Files, Review, type WorkspaceFileRequest, type WorkspaceFileTab } from '@/features/cowork/components/preview/files';
import { i18nService } from '@/services/i18n';
import { WorkspaceTabs, type WorkspaceTab } from '@/features/cowork/components/display/tabs/panel-tabs';
import { SummaryDetail, type SummaryTab } from '@/features/cowork/components/display/summary/session-summary';
import { SideChat } from '@/features/cowork/components/chat/side-chat';
import { Terminal } from '@/features/cowork/components/terminal/terminal';
import { McpUi } from '@/features/cowork/components/mcpApps/mcp-ui';
import { AppIcon } from '@/shared/components/app-icon';
import { DrawioIcon } from '../../../../../../plugins/extensions/drawio/icon';
import { WorkspaceFileApps } from '@/features/cowork/components/shared/file-type-icon';
import { useRecentFiles } from '@/features/cowork/components/preview/recent-files';
import './panel.css';

const labels = {
  zh: {
    browserFailed: '无法打开网页，请重试。若仍无法打开，请重新启动应用。',
    capacity: (limit: number) => '网页标签已达上限（' + limit + '）。请关闭部分标签，或在浏览器设置中提高上限。',
    loading: '正在加载应用…', failed: '部分应用连接失败', check: '检查插件设置',
    count: (n: number) => n + ' 个工具',
    launch: '打开应用界面', back: '返回工具列表',
    home: '新标签页', browser: '浏览器', tools: '工具', review: '审阅', terminal: '终端', recording: '操作演示',
    files: '文件', browse: '打开文件', chat: '侧边聊天', apps: '应用', subtasks: '子任务', deliverables: '交付文件',
    resize: '调整右侧栏宽度', folder: '请先选择工作目录', chooseFolder: '设置工作目录', app: '应用工具', draft: '添加到输入框',
    explain: '选择操作后补充要求并发送。调用服务前仍需确认。', use: '请调用工具',
  },
  en: {
    browserFailed: 'Cannot open this page. Try again or restart the app.',
    capacity: (limit: number) => 'Browser tab limit reached (' + limit + '). Close a tab or raise the limit in Browser settings.',
    loading: 'Loading apps…', failed: 'Some apps could not connect', check: 'Check plugin settings',
    count: (n: number) => n === 1 ? '1 tool' : n + ' tools',
    launch: 'Open app view', back: 'Back to tools',
    home: 'New tab', browser: 'Browser', tools: 'Tools', review: 'Review', terminal: 'Terminal', recording: 'Browser demonstration',
    files: 'Files', browse: 'Open a file', chat: 'Side chat', apps: 'Apps', subtasks: 'Subtasks', deliverables: 'Delivered files',
    resize: 'Resize right panel', folder: 'Choose a working folder first', chooseFolder: 'Set working directory', app: 'App tools', draft: 'Add to prompt',
    explain: 'Choose an action, add instructions and send. Calls require confirmation.', use: 'Use tool',
  },
};

const tools = { review: Square2StackIcon, terminal: CommandLineIcon, files: FolderIcon, chat: ChatBubbleLeftEllipsisIcon };
const summaryTools = { subtasks: RectangleStackIcon, deliverables: FolderOpenIcon };
type ToolTab = keyof typeof tools | SummaryTab;
const toolIcons = { ...tools, ...summaryTools };
type AppTab = `app:${string}`;
type Tab = ToolTab | AppTab;
type HomeTab = `home:${number}`;
type Page = Tab | HomeTab | 'browser' | 'file' | 'drawio' | 'recording';
type AppView = { tab: AppTab; tool: string; seq?: number };
const firstHome: HomeTab = 'home:1';
const isHome = (id: string): id is HomeTab => id.startsWith('home:');
const isApp = (id: string): id is AppTab => id.startsWith('app:');

function replaceInOrder(order: string[], previous: string, next: string) {
  return order.includes(previous) ? order.filter(id => id !== next).map(id => id === previous ? next : id) :
    order.includes(next) ? order : [...order, next];
}

function insertTab(order: string[], next: string, after?: string) {
  const remaining = order.filter(id => id !== next);
  const index = after === undefined ? -1 : remaining.indexOf(after);
  return index < 0 ? [...remaining, next] : remaining.toSpliced(index + 1, 0, next);
}

interface Props {
  fileRequest?: WorkspaceFileRequest & { review?: true };
  onFileOpened(): void;
  summaryRequest?: SummaryTab;
  onSummaryOpened(): void;
  onOpenSummaryFile(path: string): void;
  browserRequest?: { target: BrowserOpenTarget };
  onBrowserOpened(request: { target: BrowserOpenTarget }): void;
  recordingRequest?: RecordingOpenedRevision;
  onRecordingOpened(revision: RecordingOpenedRevision): void;
  state: Snapshot;
  sessionId: string;
  model: ModelInfo;
  browserControl: BrowserControl;
  locked: boolean;
  visible: boolean;
  hidden: boolean;
  onReveal(): void;
  onHide(): void;
  onWorkspaceNavigation(): void;
  onFileNavigationCheck(check?: () => boolean): void;
  onFileDirtyChange(dirty: boolean): void;
  onDraw(): boolean;
  onOpenDiagram(diagram: Diagram): void;
  drawing?: { key: number; close(): boolean; render(active: boolean, close: () => void): ReactNode };
  onPlugins(): void;
  onBrowserSettings(section: BrowserSettingsTarget): void;
  onWorkspace(anchor: HTMLButtonElement): void;
  onDraft(value: string, images?: SelectedAttachment[]): void;
}

function Apps({ state, model, locked, onDraw, onPlugins, open }: Pick<Props, 'state' | 'model' | 'locked' | 'onPlugins'> & {
  onDraw(): void;
  open(app: PanelApp): void;
}) {
  const t = labels[i18nService.getLanguage()];
  const [failed, setFailed] = useState('');
  const errors = (state.extensionErrors ?? []).join(',');
  useEffect(() => {
    setFailed('');
    if (!errors) return;
    let stale = false;
    const ids = new Set(errors.split(','));
    void window.harness.extensions().then(entries => {
      const names = entries.filter(entry => entry.kind === 'mcp' && entry.enabled && ids.has(entry.id))
        .map(entry => entry.name);
      if (!stale && names.length) setFailed(t.failed + ' · ' + names.join(', '));
    }).catch(() => { if (!stale) setFailed(t.failed); });
    return () => { stale = true; };
  }, [errors, t]);
  const loading = state.status === Status.Starting && !state.apps;
  return <section aria-label={t.apps} aria-busy={loading || undefined}>
    <h2>{t.apps}</h2>
    <div className="panel-apps">
      {loading && <div className="panel-app-loading" role="status">
        <span>{t.loading}</span>
        <div aria-hidden="true"><i /><i /><i /><i /></div>
      </div>}
      {failed && <div className="panel-app-failed">
        <p role="alert"><ExclamationTriangleIcon />{failed}</p>
        <button onClick={onPlugins}>{t.check}</button>
      </div>}
      {model.drawEnabled && <button id="open-drawio" onClick={onDraw} title="Draw.io">
        <span className="panel-app-mark"><DrawioIcon /></span><span>Draw.io</span>
      </button>}
      {state.apps?.filter(app => app.tools.length).map(app => {
        const summary = t.count(app.tools.length);
        return <button key={app.id} data-panel-app={app.name} aria-label={app.name} disabled={locked}
          title={app.name + '\n' + summary} onClick={() => open(app)}>
          <span className="panel-app-mark"><AppIcon app={app} /></span><span>{app.name}</span><small>{summary}</small>
        </button>;
      })}
    </div>
  </section>;
}

// Each main conversation owns one panel. The next panel may mount while Main
// is still destroying the previous session's native pages.
let pagesReleased = Promise.resolve(true);
const releasePages = () => window.harness.browser.action('dispose').then(() => true, () => false);

export function Panel({ state, sessionId, model, browserControl, locked, visible, hidden, onReveal, onHide, onDraw, onOpenDiagram, onPlugins,
  drawing, onWorkspace, onDraft, onBrowserSettings, fileRequest, onFileOpened, summaryRequest, onSummaryOpened,
  onOpenSummaryFile, browserRequest, onBrowserOpened, recordingRequest, onRecordingOpened,
  onWorkspaceNavigation, onFileNavigationCheck, onFileDirtyChange }: Props) {
  const t = labels[i18nService.getLanguage()];
  const { shortcuts, browserTabLimit } = usePreferences();
  const browser = useBrowser();
  const revealedBrowserTab = useRef<string>(undefined);
  const [active, setActive] = useState<Page>(firstHome);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [openedRevision, setOpenedRevision] = useState<{ workspace: string | undefined; revision: RecordingOpenedRevision }>();
  const savedReview = openedRevision?.workspace === model.workspace && openedRevision?.revision.source.sessionId === sessionId
    ? openedRevision.revision : undefined;
  const showingReview = reviewOpen && (!openedRevision || !!savedReview);
  const reviewData = savedReview?.recording ?? browser?.demonstration;
  const savedSource = savedReview?.source;
  const currentReviewScope = useRef<symbol>();
  useLayoutEffect(() => {
    currentReviewScope.current = Symbol();
    return () => { currentReviewScope.current = undefined; };
  }, [sessionId, model.workspace]);
  useLayoutEffect(() => {
    if (!openedRevision || savedReview) return;
    setOpenedRevision(undefined);
    setReviewOpen(false);
  }, [openedRevision, savedReview]);
  const recordingId = browser?.demonstration.id ?? 0;
  const recording = !savedReview && browser?.demonstration.recording;
  const reviewRecording = useCallback(async (action: RecordingReviewAction) => {
    if (!savedSource) return window.harness.browser.reviewRecording({ sessionId, recordingId }, action).catch(() => false);
    if (savedReview?.readOnly) return false;
    if (action === 'clear') return true;
    setOpenedRevision(current => {
      if (!current || current.revision.source !== savedSource) return current;
      const { revision } = current;
      const steps = revision.recording.steps.filter(step => step.id !== action.id && step.relatedStep !== action.id);
      const requests = revision.recording.requests.filter(row => row.id !== action.id);
      return { ...current, revision: { ...revision, recording: { ...revision.recording, steps, requests } } };
    });
    return true;
  }, [savedReview?.readOnly, savedSource, sessionId, recordingId]);
  const previewRecording = useCallback((step: number) => savedSource ? Promise.resolve(undefined) :
    window.harness.browser.picture({ sessionId, recordingId }, step).catch(() => undefined), [savedSource, sessionId, recordingId]);
  const attachRecording = useCallback((steps: number[]) => savedSource ? Promise.resolve(undefined) :
    window.harness.browser.pictures({ sessionId, recordingId }, steps).catch(() => undefined), [savedSource, sessionId, recordingId]);
  const exportRecording = useCallback((selection: RecordingReviewExport) =>
    window.harness.browser.exportRecording(savedSource ?? { sessionId, recordingId }, selection).catch(() => undefined),
  [savedSource, sessionId, recordingId]);
  const readRecordingBody = useCallback((row: number, direction: RecordingBodyDirection) =>
    window.harness.browser.recordingBody(savedSource ?? { sessionId, recordingId }, row, direction), [savedSource, sessionId, recordingId]);
  const [homes, setHomes] = useState<HomeTab[]>([firstHome]);
  const homeSequence = useRef(1);
  const [order, setOrder] = useState<string[]>([firstHome]);
  const activePage = useRef(active);
  useLayoutEffect(() => { activePage.current = active; }, [active]);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [file, selectFile] = useState<WorkspaceFileRequest>();
  const consumeFileRequest = useCallback((opened: WorkspaceFileRequest) => {
    selectFile(current => current === opened ? undefined : current);
  }, []);
  const [reviewFile, selectReviewFile] = useState<{ path: string }>();
  const [fileTabs, setFileTabs] = useState<readonly WorkspaceFileTab[]>([]);
  const [selectedFile, setSelectedFile] = useState('');
  const [browseRevision, setBrowseRevision] = useState(0);
  const [treeVisible, setTreeVisible] = useState(false);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const [treeTarget, setTreeTarget] = useState<HTMLDivElement | null>(null);
  const changeFileTabs = useCallback((next: readonly WorkspaceFileTab[], selected: string) => {
    setFileTabs(next);
    setSelectedFile(selected);
  }, []);
  const activateFile = useCallback(() => setActive('file'), []);
  const browse = tabs.includes('files');
  const page = active === 'file' && !selectedFile && browse ? 'files' : active;
  const launcher = isHome(page) || (page === 'files' && !!model.workspace && !treeVisible);
  const recentFiles = useRecentFiles(model.workspace);
  useLayoutEffect(() => {
    if (!fileRequest) return;
    if (fileRequest.review) {
      selectReviewFile(fileRequest);
      setTabs(list => list.includes('review') ? list : [...list, 'review']);
      setActive('review');
    } else selectFile(fileRequest);
    onFileOpened();
  }, [fileRequest, onFileOpened]);
  useLayoutEffect(() => {
    if (model.workspace && sessionId) return;
    changeFileTabs([], '');
    selectFile(undefined);
  }, [model.workspace, sessionId, changeFileTabs]);
  const [appView, setAppView] = useState<AppView>();
  const closeFileApp = useCallback(() => setAppView(undefined), []);
  useLayoutEffect(() => {
    if (state.sessionId) return;
    // Local files and browser tabs stay with the conversation across Host reloads.
    setTabs(current => current.filter(tab => tab === 'files'));
    setAppView(undefined);
  }, [state.sessionId]);
  const [maximized, maximize] = useState(false);
  const [width, setWidth] = useState(520);
  const [resizing, setResizing] = useState(false);
  const resizeCleanup = useRef<() => void>();
  const [workbenchWidth, setWorkbenchWidth] = useState(0);
  const root = useRef<HTMLElement>(null);
  const showRecording = useCallback((revision?: RecordingOpenedRevision) => {
    onWorkspaceNavigation();
    setOpenedRevision(revision ? { workspace: model.workspace, revision } : undefined);
    setReviewOpen(true);
    setActive('recording');
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-panel-tab=recording]')?.focus());
  }, [model.workspace, onWorkspaceNavigation]);
  useLayoutEffect(() => {
    if (!visible || hidden || !recordingRequest) return;
    showRecording(recordingRequest);
    onRecordingOpened(recordingRequest);
  }, [recordingRequest, visible, hidden, showRecording, onRecordingOpened]);
  const mounted = useRef(false);
  const [browserFailed, setBrowserFailed] = useState(false);
  const [capacityWarning, showCapacityWarning] = useState(false);
  const navigation = useRef(new Set<Page>());
  useLayoutEffect(() => {
    mounted.current = true;
    const workbench = root.current?.parentElement;
    const measure = () => { if (workbench?.clientWidth) setWorkbenchWidth(workbench.clientWidth); };
    const resize = new ResizeObserver(measure);
    if (workbench) resize.observe(workbench);
    measure();
    return () => {
      mounted.current = false;
      resize.disconnect();
      pagesReleased = releasePages();
    };
  }, []);
  const open = useCallback((tab: Tab) => {
    setTabs(list => list.includes(tab) ? list : [...list, tab]);
    if (tab === 'files') setBrowseRevision(revision => revision + 1);
    setActive(tab);
  }, []);
  const replaceHome = useCallback((home: HomeTab, id: string) => {
    setHomes(list => list.filter(item => item !== home));
    setOrder(list => replaceInOrder(list, home, id));
  }, []);
  useLayoutEffect(() => {
    if (!summaryRequest || !visible || hidden) return;
    open(summaryRequest);
    onSummaryOpened();
    requestAnimationFrame(() => {
      if (activePage.current === summaryRequest) {
        root.current?.querySelector<HTMLButtonElement>('[data-panel-tab="' + summaryRequest + '"]')
          ?.focus({ preventScroll: true });
      }
    });
  }, [summaryRequest, visible, hidden, open, onSummaryOpened]);
  const openFromLauncher = (tab: Tab) => {
    onWorkspaceNavigation();
    if (isHome(page) && !tabs.includes(tab)) replaceHome(page, tab);
    open(tab);
  };
  const canAddHome = homes.length + (browser?.tabs.length ?? 0) < browserTabLimit;
  useEffect(() => { if (canAddHome) showCapacityWarning(false); }, [canAddHome]);
  const openHome = useCallback((after?: string) => {
    if (!canAddHome) { showCapacityWarning(true); return; }
    const id: HomeTab = `home:${++homeSequence.current}`;
    setHomes(current => [...current, id]);
    setOrder(current => insertTab(current, id, after));
    setActive(id);
    requestAnimationFrame(() => root.current?.querySelector<HTMLInputElement>('#launch-url')?.focus());
  }, [canAddHome]);
  useLayoutEffect(() => {
    if (drawing?.key == null) return;
    setActive('drawio');
  }, [drawing?.key]);
  useLayoutEffect(() => {
    const tab = browser?.approvedTab;
    if (!visible || !tab || tab.sessionId !== sessionId || tab.tabId !== browser.activeId ||
        tab.tabId === revealedBrowserTab.current) return;
    revealedBrowserTab.current = tab.tabId;
    if (isHome(activePage.current)) replaceHome(activePage.current, 'browser:' + tab.tabId);
    setActive('browser');
    onReveal();
  }, [browser, onReveal, sessionId, visible, replaceHome]);
  useEffect(() => {
    if (locked || !visible || state.status !== Status.Ready || !state.apps?.length) return;
    function launch(event: Event) {
      const row = state.messages.find(item => item.id === (event as CustomEvent).detail);
      if (!row?.mcpView || !row.toolName) return;
      const app = state.apps?.find(item => item.tools.some(tool =>
        tool.name === row.toolName && tool.viewKey === row.mcpView?.key));
      if (!app) return;
      const tab: AppTab = `app:${app.id}`;
      setAppView({ tab, tool: row.toolName, seq: row.mcpView.seq });
      onReveal();
      open(tab);
    }
    window.addEventListener('open-message-app', launch);
    return () => window.removeEventListener('open-message-app', launch);
  }, [locked, visible, state.status, state.apps, state.messages, onReveal, open]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!visible || event.defaultPrevented || event.repeat || event.isComposing ||
          document.querySelector('dialog[open]') || (event.target instanceof Element && event.target.closest('#file-editor'))) return;
      const key = keyBinding(event);
      if (!key) return;
      if (key === (shortcuts.home ?? defaultShortcuts.home)) {
        event.preventDefault();
        onWorkspaceNavigation();
        onReveal();
        if (hidden && isHome(activePage.current)) requestAnimationFrame(() => root.current?.querySelector<HTMLInputElement>('#launch-url')?.focus());
        else openHome();
        return;
      }
      const tab = (Object.keys(tools) as (keyof typeof tools)[]).find(id => (shortcuts[id] ?? defaultShortcuts[id]) === key);
      if (!tab || (tab === 'chat' && !model.model)) return;
      event.preventDefault();
      onWorkspaceNavigation();
      onReveal();
      open(tab);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [visible, hidden, model.model, onReveal, shortcuts, open, openHome, onWorkspaceNavigation]);
  const navigate = useCallback(async (target: BrowserOpenTarget) => {
    const source = activePage.current;
    if (navigation.current.has(source)) return;
    if (!isHome(source) && !canAddHome) { showCapacityWarning(true); return; }
    navigation.current.add(source);
    setBrowserFailed(false);
    try {
      const previous = pagesReleased;
      if (!await previous && mounted.current) {
        if (pagesReleased === previous) pagesReleased = releasePages();
        if (!await pagesReleased) { if (mounted.current) setBrowserFailed(true); return; }
      }
      if (!mounted.current) return;
      const id = await window.harness.browser.open(target);
      if (!mounted.current) return;
      if (!id) {
        if (typeof target !== 'string' || localHtmlAddress(target) || nativeHtmlInput(target)) setBrowserFailed(true);
        return;
      }
      if (isHome(source)) replaceHome(source, 'browser:' + id);
      if (activePage.current === source) setActive('browser');
    } catch {
      if (mounted.current) setBrowserFailed(true);
    } finally {
      navigation.current.delete(source);
    }
  }, [canAddHome, replaceHome]);
  useEffect(() => {
    if (!browserRequest || !visible || hidden) return;
    onBrowserOpened(browserRequest);
    void navigate(browserRequest.target);
  }, [browserRequest, visible, hidden, navigate, onBrowserOpened]);

  const navigateFromLauncher = (url: string) => {
    onWorkspaceNavigation();
    return navigate(url);
  };
  const close = (tab: Tab) => {
    if (isApp(tab)) setAppView(current => current?.tab === tab ? undefined : current);
    if (tab === 'review') selectReviewFile(undefined);
    setTabs(list => list.filter(item => item !== tab));
  };
  const requiresFolder = (tab: Page) => tab === 'files' || tab === 'review' || tab === 'terminal';
  const minWidth = Math.min(360, Math.floor(workbenchWidth * 0.52) || 360);
  const maxWidth = Math.max(minWidth, workbenchWidth - 360);
  const clamp = (pixels: number) => Math.max(minWidth, Math.min(maxWidth, Math.round(pixels)));
  const panelWidth = clamp(width);
  const full = maximized && !hidden && !state.approval && !state.question && !locked;
  useLayoutEffect(() => () => resizeCleanup.current?.(), [full, hidden, visible]);
  function beginResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeCleanup.current?.();
    const handle = event.currentTarget;
    const body = handle.ownerDocument.body;
    const previousCursor = body.style.cursor;
    const previousUserSelect = body.style.userSelect;
    const { pointerId, clientX: startX } = event;
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId === pointerId) setWidth(clamp(panelWidth + startX - pointer.clientX));
    };
    const finish = (pointer: PointerEvent) => {
      if (pointer.pointerId === pointerId) cleanup();
    };
    function cleanup() {
      resizeCleanup.current = undefined;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', cleanup);
      handle.removeEventListener('lostpointercapture', finish);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      body.style.cursor = previousCursor;
      body.style.userSelect = previousUserSelect;
      setResizing(false);
    }
    handle.setPointerCapture(pointerId);
    resizeCleanup.current = cleanup;
    body.style.cursor = 'col-resize';
    body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', cleanup);
    handle.addEventListener('lostpointercapture', finish);
    setResizing(true);
  }
  const selected = page === 'file' ? 'file:' + selectedFile : page === 'browser' ? 'browser:' + browser?.activeId : page;
  const descriptors: WorkspaceTab[] = homes.map(id => ({
    id, tool: 'home', title: t.home, icon: <GlobeAltIcon />,
    select: () => setActive(id), close: () => setHomes(list => list.filter(item => item !== id)),
  }));
  if (drawing) descriptors.push({
    id: 'drawio', title: 'Draw.io', tool: 'drawio', icon: <DrawioIcon />,
    select: () => setActive('drawio'), close: drawing.close,
  });
  if (showingReview && (!recording || active === 'recording')) descriptors.push({
    id: 'recording', tool: 'recording', title: t.recording, icon: <VideoCameraIcon />,
    select: () => setActive('recording'), close: () => { setReviewOpen(false); setOpenedRevision(undefined); },
  });
  for (const site of browser?.tabs ?? []) {
    const id = 'browser:' + site.id;
    const title = site.customTitle || site.title || new URL(site.url).host || t.browser;
    descriptors.push({
      id, browserId: site.id, tool: 'browser', icon: <BrowserSiteIcon faviconUrl={site.faviconUrl} url={site.url} />,
      title, detail: title + '\n' + site.url,
      select: () => { void window.harness.browser.action('select', site.id); setActive('browser'); },
      close: () => window.harness.browser.action('close', site.id),
      browserActions: {
        canAdd: canAddHome,
        muted: !!site.muted,
        newRight: () => { onWorkspaceNavigation(); openHome(id); },
        reload: () => window.harness.browser.action('reload', site.id),
        duplicate: async () => {
          if (!canAddHome) return;
          onWorkspaceNavigation();
          const current = activePage.current;
          const copy = await window.harness.browser.duplicate(site.id);
          if (!copy || !mounted.current) return;
          setOrder(order => insertTab(order, 'browser:' + copy, id));
          if (activePage.current === current) setActive('browser');
        },
        copyUrl: () => navigator.clipboard.writeText(site.url),
        openExternal: () => localHtmlAddress(site.url)
          ? window.harness.browser.action('open-local-external', site.id)
          : window.harness.openSystemBrowserLink(site.url),
        rename: title => window.harness.browser.action({ type: 'rename', title }, site.id),
        toggleMute: () => window.harness.browser.action({ type: 'mute', muted: !site.muted }, site.id),
      },
    });
  }
  for (const tab of tabs) {
    const appTab = isApp(tab);
    const appId = appTab ? tab.slice(4) : '';
    const app = appTab ? state.apps?.find(item => item.id === appId) : undefined;
    const Icon = tab === 'files' ? DocumentPlusIcon : toolIcons[tab as ToolTab];
    descriptors.push({
      id: tab, tool: appTab ? 'app' : tab,
      icon: appTab ? <AppIcon app={app ?? { id: appId, name: t.app }} /> : <Icon />,
      title: appTab ? app?.name ?? t.app : tab === 'files' ? t.browse : t[tab as ToolTab],
      select: () => open(tab), close: () => close(tab),
    });
  }
  for (const tab of fileTabs) {
    descriptors.push({
      id: 'file:' + tab.key, title: tab.label, detail: tab.path, filePath: tab.path, icon: tab.icon,
      select: tab.onSelect, close: tab.onClose,
    });
  }
  const byId = new Map(descriptors.map(tab => [tab.id, tab]));
  const displayTabs = [...order.flatMap(id => byId.has(id) ? [byId.get(id)!] : []),
    ...descriptors.filter(tab => !order.includes(tab.id))];
  const ids = JSON.stringify(displayTabs.map(tab => tab.id));
  const closing = useRef(false);
  useLayoutEffect(() => {
    const next: string[] = JSON.parse(ids);
    setOrder(current => JSON.stringify(current) === ids ? current : next);
  }, [ids]);
  useLayoutEffect(() => {
    if (!visible || closing.current || byId.has(selected)) return;
    const frame = requestAnimationFrame(() => {
      if (closing.current || activePage.current !== active) return;
      const next = displayTabs.at(-1);
      if (next) {
        if (next.select() === false) setActive('file');
      }
      else if (canAddHome) openHome();
    });
    return () => cancelAnimationFrame(frame);
  });
  const closeTabs = async (ids: readonly string[]) => {
    if (closing.current) return false;
    closing.current = true;
    const closed = new Set<string>();
    try {
      for (const id of ids) {
        const tab = byId.get(id);
        if (!tab?.close || await tab.close() === false) break;
        closed.add(id);
      }
      const remaining = displayTabs.filter(tab => !closed.has(tab.id));
      if (!remaining.length && closed.size) {
        const home: HomeTab = `home:${++homeSequence.current}`;
        setHomes([home]);
        setActive(home);
        maximize(false);
        onHide();
      } else if (closed.has(selected) && activePage.current === active) {
        const position = displayTabs.findIndex(tab => tab.id === selected);
        const next = displayTabs.slice(position + 1).find(tab => !closed.has(tab.id)) ?? remaining.at(-1);
        if (next?.select() === false) setActive('file');
      }
      return closed.size > 0;
    } finally {
      closing.current = false;
    }
  };
  return <WorkspaceFileApps.Provider value={state.apps}>
    {!hidden && !full && <div role="separator" aria-label={t.resize} aria-orientation="vertical" tabIndex={0}
      aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={panelWidth} className="panel-grip" data-dragging={resizing}
      onPointerDown={beginResize} onKeyDown={event => {
        const steps = { ArrowLeft: panelWidth + 24, ArrowRight: panelWidth - 24, Home: minWidth, End: maxWidth };
        if (!Object.hasOwn(steps, event.key)) return;
        event.preventDefault();
        setWidth(clamp(steps[event.key as keyof typeof steps]));
      }} />}
    <aside ref={root} className="workspace panel" hidden={hidden} data-testid={hidden ? undefined : 'right-workspace'} data-full={full}
      aria-label={t.tools} style={{ flexBasis: panelWidth }}>
    <WorkspaceTabs tabs={displayTabs.map(tab => ({ ...tab, select: () => {
      onWorkspaceNavigation();
      return tab.select();
    } }))} selected={selected} expanded={full} toggle={() => maximize(!full)}
      visible={visible && !hidden} closeTabs={ids => { onWorkspaceNavigation(); return closeTabs(ids); }}
      disabled={locked || !!state.approval || !!state.question} hide={() => { maximize(false); onHide(); }}
      newTab={{ title: t.home, select: () => { onWorkspaceNavigation(); openHome(); }, hint: !canAddHome ? t.capacity(browserTabLimit) :
        t.home + ' (' + (shortcuts.home ?? defaultShortcuts.home) + ')' }} />
    <div ref={setToolbarTarget} className="panel-file-toolbar" />
    {((capacityWarning && !canAddHome) || (page === 'browser' || isHome(page)) &&
      browser?.capacity && browser.tabs.length >= browserTabLimit) &&
      <p className="web-warning" id="browser-capacity" role="alert">{t.capacity(browserTabLimit)}</p>}
    <div className="panel-content">
      <div className="panel-pages">
        {!hidden && launcher && <div className="panel-launcher">
          <AddressBar key={page} onOpen={navigateFromLauncher} />
          {visible && <BrowserControlFeedback control={browserControl} />}
          {visible && browserControl.view?.effective === 'chrome' &&
            <ChromeConnection key={browserControl.sessionId} control={browserControl} onSettings={() => onBrowserSettings('browser')} />}
          {browserFailed && <p className="web-warning" role="alert">{t.browserFailed}</p>}
          <div className="panel-launcher-content">
            <section aria-label={t.tools}><h2>{t.tools}</h2>
              <div className="panel-tools">
                {(Object.keys(tools) as (keyof typeof tools)[]).map(key => {
                  const Icon = tools[key];
                  const binding = shortcuts[key] ?? defaultShortcuts[key];
                  return <button key={key} id={'tool-' + key} disabled={key === 'chat' && !model.model}
                    title={t[key] + (binding ? ' (' + binding + ')' : '')} aria-label={t[key]} onClick={() => openFromLauncher(key)}>
                    <Icon /><span>{t[key]}</span>{binding && <kbd aria-hidden="true">{binding}</kbd>}
                  </button>;
                })}
              </div>
            </section>
            <Apps state={state} model={model} locked={locked} onDraw={() => {
              onWorkspaceNavigation();
              if (drawing) setActive('drawio');
              else if (onDraw() && isHome(page)) replaceHome(page, 'drawio');
            }} onPlugins={onPlugins} open={app => openFromLauncher(`app:${app.id}`)} />
            <RecentSites onOpen={navigateFromLauncher} recent={browser?.recent} visible={visible} files={{
              paths: recentFiles.paths,
              remove: recentFiles.forget,
              open: path => {
                onWorkspaceNavigation();
                selectFile({ path });
              },
            }} />
          </div>
        </div>}
        {!!browser?.tabs.length && <div className="panel-page" data-tool="browser" hidden={page !== 'browser'}>
          <BrowserPanel state={browser} active={visible && !hidden && page === 'browser'} sessionId={state.sessionId} control={browserControl}
            onRecordingReview={() => showRecording()}
            onOpenRecording={sessionId ? async () => {
              const scope = currentReviewScope.current;
              const opened = await window.harness.browser.openRecordingRevision(sessionId).catch(() => null);
              if (!scope || currentReviewScope.current !== scope) return 'cancelled';
              if (!opened) return opened === null ? 'failed' : 'cancelled';
              showRecording(opened);
              return 'opened';
            } : undefined}
            onSettings={onBrowserSettings} onDraft={(value, images) => {
              maximize(false);
              onDraft(value, images);
            }} />
        </div>}
        {showingReview && reviewData && <div className="panel-page" data-tool="recording" hidden={page !== 'recording' || recording}>
          <BrowserRecordingReview key={savedSource?.revisionToken ?? recordingId}
            recording={reviewData} initialRevision={savedReview}
            readOnly={savedReview?.readOnly} act={reviewRecording}
            exportRecording={!savedReview?.readOnly && model.workspace && model.execution?.workspaceAccess !== 'read' ? exportRecording : undefined}
            readBody={readRecordingBody}
            preview={previewRecording} attach={attachRecording} onClose={() => { onWorkspaceNavigation(); void closeTabs(['recording']); }}
            onDraft={(value, images) => { maximize(false); onDraft(value, images); void reviewRecording('clear'); }} />
        </div>}
        {drawing && <div className="panel-page" data-tool="drawio" hidden={page !== 'drawio'}>
          {drawing.render(visible && !hidden && page === 'drawio', () => { void closeTabs(['drawio']); })}
        </div>}
        {tabs.filter(tab => tab !== 'files' || !model.workspace).map(tab => {
          const app = isApp(tab) ? state.apps?.find(item => item.id === tab.slice(4)) : undefined;
          const view = appView?.tab === tab ? appView : undefined;
          const firstView = app?.tools.find(item => item.ui);
          return <div key={tab} hidden={tab !== page} className="panel-page" data-tool={app ? 'app' : tab}>
          {requiresFolder(tab) && !model.workspace ? page === tab && <div className="panel-prompt">
            <p>{t.folder}</p>
            <button type="button" className="panel-workspace-picker" aria-haspopup="dialog" disabled={locked}
              onClick={event => onWorkspace(event.currentTarget)}>{t.chooseFolder}</button>
          </div> :
            tab === 'review' ? <Review workspace={model.workspace} focus={reviewFile} /> :
            tab === 'terminal' ? <Terminal sessionId={state.sessionId} workspace={model.workspace} /> :
            tab === 'chat' ? <SideChat model={model.model} active={visible && !hidden && page === tab} /> :
            tab === 'subtasks' || tab === 'deliverables' ? (page === tab &&
              <SummaryDetail tab={tab} state={state} workspace={model.workspace} onOpenFile={onOpenSummaryFile} />) :
            app && view ? <>
              <button id={page === tab ? 'back-to-app' : undefined}
                onClick={() => setAppView(undefined)}>‹ {t.back} · {app.name}</button>
              <McpUi target={{ sessionId: state.sessionId, appId: app.id, tool: view.tool, seq: view.seq }}
                active={visible && !hidden && page === tab} />
            </> :
            <section className="panel-prompt"><h2>{app?.name}</h2><p>{t.explain}</p>
              {app?.tools.map(tool => <article key={tool.name}>
                <strong>{tool.label}</strong>
                {tool.description && <p>{tool.description}</p>}
                <div>
                  {tool.ui && <button id={tool === firstView && page === tab ? 'open-mcp-ui' : undefined}
                    disabled={locked} onClick={() => { if (isApp(tab)) setAppView({ tab, tool: tool.name }); }}>{t.launch}</button>}
                  <button disabled={locked} data-app-tool={tool.name}
                    onClick={() => { maximize(false); onDraft(t.use + ' ' + tool.name + ' '); }}>{t.draft}</button>
                </div>
              </article>)}
            </section>}
          </div>;
        })}
        {model.workspace && sessionId && <div hidden={launcher || (page !== 'file' && page !== 'files')}
          className="panel-page" data-tool="files">
          <Files workspace={model.workspace} sessionId={sessionId} panelVisible={visible && !hidden}
            active={visible && !hidden && (page === 'file' || page === 'files')} browse={page === 'files'}
            browseOpen={browse} browseRevision={browseRevision} onTreeVisibilityChange={setTreeVisible}
            request={file} onRequestConsumed={consumeFileRequest} apps={state.apps} onOpenUrl={navigate}
            onOpenDiagram={model.drawEnabled ? onOpenDiagram : undefined} onOpenFileApp={closeFileApp}
            viewed={recentFiles.viewed} forget={recentFiles.forget} onFileTabsChange={changeFileTabs} onActivateFile={activateFile}
            toolbarTarget={toolbarTarget} treeTarget={treeTarget} onNavigationCheck={onFileNavigationCheck}
            onDirtyChange={onFileDirtyChange} />
        </div>}
      </div>
      <div className="panel-file-tree" ref={setTreeTarget} />
    </div>
  </aside></WorkspaceFileApps.Provider>;
}
