import {
  ChatBubbleLeftEllipsisIcon, CommandLineIcon, DocumentPlusIcon, ExclamationTriangleIcon, FolderIcon,
  GlobeAltIcon, ShareIcon, Square2StackIcon, Squares2X2Icon,
} from '@heroicons/react/24/outline';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type ModelInfo, type PanelApp, type SelectedAttachment, Status } from '../protocol.js';
import { defaultShortcuts, keyBinding } from '../shortcuts.js';
import type { Diagram } from '../drawio/contracts.js';
import { usePreferences } from './preferences-store';
import { AddressBar, BrowserPanel, RecentSites, useBrowser } from './browser';
import { Files, Review, type WorkspaceFileTab } from './files';
import { i18nService } from './i18n';
import { WorkspaceTabs, type WorkspaceTab } from './panel-tabs';
import { SideChat } from './side-chat';
import { Terminal } from './terminal';
import { McpUi } from './mcp-ui';
import { useRecentFiles } from './recent-files';
import './panel.css';

const labels = {
  zh: {
    browserFailed: '无法打开网页，请重试。若仍无法打开，请重新启动应用。',
    capacity: (limit: number) => '网页标签已达上限（' + limit + '）。请关闭部分标签，或在浏览器设置中提高上限。',
    loading: '正在加载应用…', failed: '部分应用连接失败', check: '检查插件设置',
    count: (n: number) => n + ' 个工具',
    launch: '打开应用界面', back: '返回工具列表',
    home: '新标签页', browser: '浏览器', tools: '工具', review: '审阅', terminal: '终端',
    files: '文件', browse: '打开文件', chat: '侧边聊天', apps: '应用',
    resize: '调整右侧栏宽度', folder: '请先选择工作目录', chooseFolder: '设置工作目录', app: '应用工具', draft: '添加到输入框',
    explain: '选择操作后补充要求并发送。调用服务前仍需确认。', use: '请调用工具',
  },
  en: {
    browserFailed: 'Cannot open this page. Try again or restart the app.',
    capacity: (limit: number) => 'Browser tab limit reached (' + limit + '). Close a tab or raise the limit in Browser settings.',
    loading: 'Loading apps…', failed: 'Some apps could not connect', check: 'Check plugin settings',
    count: (n: number) => n === 1 ? '1 tool' : n + ' tools',
    launch: 'Open app view', back: 'Back to tools',
    home: 'New tab', browser: 'Browser', tools: 'Tools', review: 'Review', terminal: 'Terminal',
    files: 'Files', browse: 'Open a file', chat: 'Side chat', apps: 'Apps',
    resize: 'Resize right panel', folder: 'Choose a working folder first', chooseFolder: 'Set working directory', app: 'App tools', draft: 'Add to prompt',
    explain: 'Choose an action, add instructions and send. Calls require confirmation.', use: 'Use tool',
  },
};

const tools = { review: Square2StackIcon, terminal: CommandLineIcon, files: FolderIcon, chat: ChatBubbleLeftEllipsisIcon };
type Tab = keyof typeof tools | 'browser' | 'app';
interface Props {
  fileRequest?: { path: string };
  onFileOpened(): void;
  state: Snapshot;
  sessionId: string;
  model: ModelInfo;
  locked: boolean;
  visible: boolean;
  hidden: boolean;
  onReveal(): void;
  onHide(): void;
  onFileNavigationCheck(check?: () => boolean): void;
  onFileDirtyChange(dirty: boolean): void;
  onDraw(): void;
  onOpenDiagram(diagram: Diagram): void;
  onPlugins(): void;
  onWorkspace(anchor: HTMLButtonElement): void;
  onDraft(value: string, images?: SelectedAttachment[]): void;
}

function Apps({ state, model, locked, onDraw, onPlugins, open }: Pick<Props, 'state' | 'model' | 'locked' | 'onDraw' | 'onPlugins'> & {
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
        <ShareIcon aria-hidden="true" /><span>Draw.io</span>
      </button>}
      {state.apps?.filter(app => app.tools.length).map(app => {
        const summary = t.count(app.tools.length);
        return <button key={app.id} data-panel-app={app.name} aria-label={app.name} disabled={locked}
          title={app.name + '\n' + summary} onClick={() => open(app)}>
          <Squares2X2Icon /><span>{app.name}</span><small>{summary}</small>
        </button>;
      })}
    </div>
  </section>;
}

// Each main conversation owns one panel. The next panel may mount while Main
// is still destroying the previous session's native pages.
let pagesReleased = Promise.resolve(true);
const releasePages = () => window.harness.browser.action('dispose').then(() => true, () => false);

export function Panel({ state, sessionId, model, locked, visible, hidden, onReveal, onHide, onDraw, onOpenDiagram, onPlugins,
  onWorkspace, onDraft, fileRequest, onFileOpened, onFileNavigationCheck, onFileDirtyChange }: Props) {
  const t = labels[i18nService.getLanguage()];
  const { shortcuts, browserTabLimit } = usePreferences();
  const browser = useBrowser();
  const revealedBrowserTab = useRef<string>(undefined);
  const [active, setActive] = useState<Tab | 'home' | 'file'>('home');
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [file, selectFile] = useState<{ path: string }>();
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
  const closeFileApp = useCallback(() => setUiTool(''), []);
  const browse = tabs.includes('files');
  const page = active === 'file' && !selectedFile ? browse ? 'files' : 'home' : active;
  const launcher = page === 'home' || (page === 'files' && !!model.workspace && !treeVisible);
  const recentFiles = useRecentFiles(model.workspace);
  useLayoutEffect(() => {
    if (!fileRequest) return;
    selectFile(fileRequest);
    onFileOpened();
  }, [fileRequest, onFileOpened]);
  useLayoutEffect(() => {
    if (model.workspace && sessionId) return;
    changeFileTabs([], '');
    selectFile(undefined);
  }, [model.workspace, sessionId, changeFileTabs]);
  const [appId, setAppId] = useState('');
  const [uiTool, setUiTool] = useState('');
  const [viewSeq, setViewSeq] = useState<number>();
  useLayoutEffect(() => {
    if (state.sessionId) return;
    // Local files and browser tabs stay with the conversation across Host reloads.
    setTabs(current => current.filter(tab => tab === 'browser' || tab === 'files'));
    setActive(tab => tab === 'browser' || tab === 'files' || tab === 'file' ? tab : 'home');
    setAppId('');
    setUiTool('');
  }, [state.sessionId]);
  const [maximized, maximize] = useState(false);
  const [width, setWidth] = useState(520);
  const [workbenchWidth, setWorkbenchWidth] = useState(0);
  const root = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  const [browserFailed, setBrowserFailed] = useState(false);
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
  const current = state.apps?.find(item => item.id === appId);
  const firstView = current?.tools.find(item => item.ui);
  const open = (tab: Tab) => {
    setTabs(list => list.includes(tab) ? list : [...list, tab]);
    if (tab === 'files') setBrowseRevision(revision => revision + 1);
    setActive(tab);
  };
  useLayoutEffect(() => {
    const tab = browser?.approvedTab;
    if (!visible || !tab || tab.sessionId !== sessionId || tab.tabId !== browser.activeId ||
        tab.tabId === revealedBrowserTab.current) return;
    revealedBrowserTab.current = tab.tabId;
    setTabs(current => current.includes('browser') ? current : [...current, 'browser']);
    setActive('browser');
    onReveal();
  }, [browser, onReveal, sessionId, visible]);
  useEffect(() => {
    if (locked || !visible || state.status !== Status.Ready || !state.apps?.length) return;
    function launch(event: Event) {
      const row = state.messages.find(item => item.id === (event as CustomEvent).detail);
      if (!row?.mcpView || !row.toolName) return;
      const app = state.apps?.find(item => item.tools.some(tool =>
        tool.name === row.toolName && tool.viewKey === row.mcpView?.key));
      if (!app) return;
      setAppId(app.id);
      setUiTool(row.toolName);
      setViewSeq(row.mcpView.seq);
      onReveal();
      open('app');
    }
    window.addEventListener('open-message-app', launch);
    return () => window.removeEventListener('open-message-app', launch);
  }, [locked, visible, state.status, state.apps, state.messages, onReveal]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!visible || event.defaultPrevented || event.repeat || event.isComposing ||
          document.querySelector('dialog[open]') || (event.target instanceof Element && event.target.closest('#file-editor'))) return;
      const key = keyBinding(event);
      if (!key) return;
      if (key === (shortcuts.home ?? defaultShortcuts.home)) {
        event.preventDefault();
        onReveal();
        setActive('home');
        requestAnimationFrame(() => root.current?.querySelector<HTMLInputElement>('#launch-url')?.focus());
        return;
      }
      const tab = (Object.keys(tools) as (keyof typeof tools)[]).find(id => (shortcuts[id] ?? defaultShortcuts[id]) === key);
      if (!tab || (tab === 'chat' && !model.model)) return;
      event.preventDefault();
      onReveal();
      open(tab);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [visible, model.model, onReveal, shortcuts]);
  const navigate = async (url: string) => {
    setBrowserFailed(false);
    const previous = pagesReleased;
    if (!await previous && mounted.current) {
      if (pagesReleased === previous) pagesReleased = releasePages();
      if (!await pagesReleased) { if (mounted.current) setBrowserFailed(true); return; }
    }
    if (!mounted.current) return;
    try {
      if (await window.harness.browser.open(url) && mounted.current) open('browser');
    } catch {
      if (mounted.current) setBrowserFailed(true);
    }
  };
  const close = (tab: Tab) => {
    if (tab === 'app') setUiTool('');
    setTabs(list => list.filter(item => item !== tab));
    if (tab === page) setActive('home');
  };
  const requiresFolder = (tab: Tab) => tab === 'files' || tab === 'review' || tab === 'terminal';
  const minWidth = Math.min(360, Math.floor(workbenchWidth * 0.52) || 360);
  const maxWidth = Math.max(minWidth, workbenchWidth - 360);
  const clamp = (pixels: number) => Math.max(minWidth, Math.min(maxWidth, Math.round(pixels)));
  const panelWidth = clamp(width);
  const full = maximized && !hidden && !state.approval && !state.question && !locked;
  const selected = page === 'file' ? 'file:' + selectedFile : page === 'browser' ? 'browser:' + browser?.activeId : page;
  const displayTabs: WorkspaceTab[] = [];
  for (const tab of tabs) {
    if (tab === 'browser') {
      for (const site of browser?.tabs ?? []) {
        const title = site.title || new URL(site.url).host || t.browser;
        displayTabs.push({
          id: 'browser:' + site.id, browserId: site.id, tool: tab, icon: <GlobeAltIcon />,
          title, detail: title + '\n' + site.url,
          select: () => { void window.harness.browser.action('select', site.id); setActive(tab); },
          close: () => {
            void window.harness.browser.action('close', site.id);
            if (browser?.tabs.length === 1) close(tab);
          },
        });
      }
      continue;
    }
    const Icon = tab === 'files' ? DocumentPlusIcon : tab === 'app' ? Squares2X2Icon : tools[tab];
    displayTabs.push({
      id: tab, tool: tab, icon: <Icon />,
      title: tab === 'files' ? t.browse : tab === 'app' ? current?.name ?? t.app : t[tab],
      select: () => open(tab), close: () => close(tab),
    });
  }
  for (const tab of fileTabs) {
    displayTabs.push({
      id: 'file:' + tab.key, title: tab.label, detail: tab.path, filePath: tab.path, icon: tab.icon,
      select: tab.onSelect, close: tab.onClose,
    });
  }
  return <aside ref={root} className="workspace panel" hidden={hidden} data-testid={hidden ? undefined : 'right-workspace'} data-full={full}
    aria-label={t.tools} style={{ flexBasis: panelWidth }}>
    {!full && <div role="separator" aria-label={t.resize} aria-orientation="vertical" tabIndex={0}
      aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={panelWidth} className="panel-grip"
      onPointerDown={event => {
        if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const rect = root.current?.parentElement?.getBoundingClientRect();
        if (rect && event.currentTarget.hasPointerCapture(event.pointerId))
          setWidth(clamp(rect.right - event.clientX));
      }} onKeyDown={event => {
        const steps = { ArrowLeft: panelWidth + 24, ArrowRight: panelWidth - 24, Home: minWidth, End: maxWidth };
        if (!Object.hasOwn(steps, event.key)) return;
        event.preventDefault();
        setWidth(clamp(steps[event.key as keyof typeof steps]));
      }} />}
    <WorkspaceTabs tabs={displayTabs} selected={selected} expanded={full} toggle={() => maximize(!full)}
      disabled={locked || !!state.approval || !!state.question} hide={() => { maximize(false); onHide(); }}
      newTab={{ title: t.home, select: () => setActive('home') }} />
    <div ref={setToolbarTarget} className="panel-file-toolbar" />
    {(page === 'browser' || page === 'home') && browser?.capacity && browser.tabs.length >= browserTabLimit &&
      <p className="web-warning" id="browser-capacity" role="alert">{t.capacity(browserTabLimit)}</p>}
    <div className="panel-content">
      <div className="panel-pages">
        {!hidden && launcher && <div className="panel-launcher">
          <AddressBar onOpen={navigate} />
          {browserFailed && <p className="web-warning" role="alert">{t.browserFailed}</p>}
          <div className="panel-launcher-content">
            <section aria-label={t.tools}><h2>{t.tools}</h2>
              <div className="panel-tools">
                {(Object.keys(tools) as (keyof typeof tools)[]).map(key => {
                  const Icon = tools[key];
                  const binding = shortcuts[key] ?? defaultShortcuts[key];
                  return <button key={key} id={'tool-' + key} disabled={key === 'chat' && !model.model}
                    title={t[key] + (binding ? ' (' + binding + ')' : '')} aria-label={t[key]} onClick={() => open(key)}>
                    <Icon /><span>{t[key]}</span>{binding && <kbd aria-hidden="true">{binding}</kbd>}
                  </button>;
                })}
              </div>
            </section>
            <Apps state={state} model={model} locked={locked} onDraw={onDraw} onPlugins={onPlugins} open={app => {
              if (app.id !== appId) setUiTool('');
              setAppId(app.id);
              open('app');
            }} />
            <RecentSites onOpen={navigate} recent={browser?.recent} files={{
              paths: recentFiles.paths,
              remove: recentFiles.forget,
              open: path => {
                selectFile({ path });
              },
            }} />
          </div>
        </div>}
        {tabs.filter(tab => tab !== 'files' || !model.workspace).map(tab => <div key={tab}
          hidden={tab !== page} className="panel-page" data-tool={tab}>
          {requiresFolder(tab) && !model.workspace ? page === tab && <div className="panel-prompt">
            <p>{t.folder}</p>
            <button type="button" className="panel-workspace-picker" aria-haspopup="dialog" disabled={locked}
              onClick={event => onWorkspace(event.currentTarget)}>{t.chooseFolder}</button>
          </div> :
            tab === 'browser' ? <BrowserPanel state={browser} active={visible && !hidden && page === tab}
              enabled={!!state.registeredTools?.includes('browser_snapshot')} sessionId={state.sessionId} onPlugins={onPlugins} onDraft={(value, images) => {
                maximize(false);
                onDraft(value, images);
              }} /> :
            tab === 'review' ? <Review workspace={model.workspace} /> :
            tab === 'terminal' ? <Terminal sessionId={state.sessionId} workspace={model.workspace} /> :
            tab === 'chat' ? <SideChat model={model.model} active={visible && !hidden && page === tab} /> :
            current && uiTool ? <>
              <button id="back-to-app" onClick={() => setUiTool('')}>‹ {t.back} · {current.name}</button>
              <McpUi target={{ sessionId: state.sessionId, appId, tool: uiTool, seq: viewSeq }}
                active={visible && !hidden && page === tab} />
            </> :
            <section className="panel-prompt"><h2>{current?.name}</h2><p>{t.explain}</p>
              {current?.tools.map(tool => <article key={tool.name}>
                <strong>{tool.label}</strong>
                {tool.description && <p>{tool.description}</p>}
                <div>
                  {tool.ui && <button id={tool === firstView ? 'open-mcp-ui' : undefined}
                    disabled={locked} onClick={() => { setViewSeq(undefined); setUiTool(tool.name); }}>{t.launch}</button>}
                  <button disabled={locked} data-app-tool={tool.name}
                    onClick={() => { maximize(false); onDraft(t.use + ' ' + tool.name + ' '); }}>{t.draft}</button>
                </div>
              </article>)}
            </section>}
        </div>)}
        {model.workspace && sessionId && <div hidden={launcher || (page !== 'file' && page !== 'files')}
          className="panel-page" data-tool="files">
          <Files workspace={model.workspace} sessionId={sessionId} panelVisible={visible && !hidden}
            active={visible && !hidden && (page === 'file' || page === 'files')} browse={page === 'files'}
            browseOpen={browse} browseRevision={browseRevision} onTreeVisibilityChange={setTreeVisible}
            request={file} apps={state.apps} onOpenUrl={navigate}
            onOpenDiagram={model.drawEnabled ? onOpenDiagram : undefined} onOpenFileApp={closeFileApp}
            viewed={recentFiles.viewed} forget={recentFiles.forget} onFileTabsChange={changeFileTabs} onActivateFile={activateFile}
            toolbarTarget={toolbarTarget} treeTarget={treeTarget} onNavigationCheck={onFileNavigationCheck}
            onDirtyChange={onFileDirtyChange} />
        </div>}
      </div>
      <div className="panel-file-tree" ref={setTreeTarget} />
    </div>
  </aside>;
}
