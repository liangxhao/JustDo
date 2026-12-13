import {
  ArrowsPointingInIcon, ArrowsPointingOutIcon, ChatBubbleLeftEllipsisIcon, CommandLineIcon,
  ExclamationTriangleIcon, FolderIcon, PlusIcon, PuzzlePieceIcon, ShareIcon, Square2StackIcon, Squares2X2Icon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type ModelInfo, type PanelApp, type SelectedAttachment, Status } from '../protocol.js';
import { defaultShortcuts, keyBinding } from '../shortcuts.js';
import { usePreferences } from './preferences-store';
import { AddressBar, BrowserPanel, RecentSites, useBrowser } from './browser';
import { Files, Review } from './files';
import { i18nService } from './i18n';
import { SideChat } from './side-chat';
import { Terminal } from './terminal';
import { McpUi } from './mcp-ui';
import { useRecentFiles } from './recent-files';
import { WorkspaceControls } from './workspace';
import './panel.css';

const labels = {
  zh: {
    browserFailed: '无法打开网页，请重试。若仍无法打开，请重新启动应用。',
    capacity: (limit: number) => '网页标签已达上限（' + limit + '）。请关闭部分标签，或在浏览器设置中提高上限。',
    loading: '正在加载应用…', failed: '部分应用连接失败', check: '检查插件设置',
    count: (n: number) => n + ' 个工具', drawing: '新建图表', settings: '管理应用和工具',
    launch: '打开应用界面', back: '返回工具列表',
    home: '新标签页', close: '关闭标签页', browser: '浏览器', tools: '工具', review: '审阅', terminal: '终端',
    files: '文件', chat: '侧边聊天', apps: '应用', plugins: '插件', expand: '展开面板', shrink: '还原面板',
    resize: '调整右侧栏宽度', folder: '请先选择工作目录', app: '应用工具', draft: '添加到输入框',
    explain: '选择操作后补充要求并发送。调用服务前仍需确认。', use: '请调用工具',
  },
  en: {
    browserFailed: 'Cannot open this page. Try again or restart the app.',
    capacity: (limit: number) => 'Browser tab limit reached (' + limit + '). Close a tab or raise the limit in Browser settings.',
    loading: 'Loading apps…', failed: 'Some apps could not connect', check: 'Check plugin settings',
    count: (n: number) => n === 1 ? '1 tool' : n + ' tools', drawing: 'New diagram', settings: 'Manage apps and tools',
    launch: 'Open app view', back: 'Back to tools',
    home: 'New tab', close: 'Close tab', browser: 'Browser', tools: 'Tools', review: 'Review', terminal: 'Terminal',
    files: 'Files', chat: 'Side chat', apps: 'Apps', plugins: 'Plugins', expand: 'Expand panel', shrink: 'Restore panel',
    resize: 'Resize right panel', folder: 'Choose a working folder first', app: 'App tools', draft: 'Add to prompt',
    explain: 'Choose an action, add instructions and send. Calls require confirmation.', use: 'Use tool',
  },
};

const tools = { review: Square2StackIcon, terminal: CommandLineIcon, files: FolderIcon, chat: ChatBubbleLeftEllipsisIcon };
type Tab = keyof typeof tools | 'browser' | 'app';
interface Props {
  fileRequest?: { path: string };
  onFileOpened(): void;
  state: Snapshot;
  model: ModelInfo;
  locked: boolean;
  visible: boolean;
  hidden: boolean;
  onReveal(): void;
  onDraw(): void;
  onPlugins(): void;
  onWorkspace(enabled: boolean): void;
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
      {model.drawEnabled && <button id="open-drawio" onClick={onDraw} title={'Draw.io\n' + t.drawing}>
        <ShareIcon /><span>Draw.io</span><small>{t.drawing}</small>
      </button>}
      {state.apps?.map(app => {
        const summary = t.count(app.tools.length);
        return <button key={app.id} data-panel-app={app.name} aria-label={app.name} disabled={locked}
          title={app.name + '\n' + summary} onClick={() => open(app)}>
          <Squares2X2Icon /><span>{app.name}</span><small>{summary}</small>
        </button>;
      })}
      <button id="panel-plugins" onClick={onPlugins} title={t.settings}>
        <PuzzlePieceIcon /><span>{t.plugins}</span><small>{t.settings}</small>
      </button>
    </div>
  </section>;
}

// Each main conversation owns one panel. The next panel may mount while Main
// is still destroying the previous session's native pages.
let pagesReleased = Promise.resolve(true);
const releasePages = () => window.harness.browser.action('dispose').then(() => true, () => false);

export function Panel({ state, model, locked, visible, hidden, onReveal, onDraw, onPlugins, onWorkspace, onDraft,
  fileRequest, onFileOpened }: Props) {
  const t = labels[i18nService.getLanguage()];
  const { shortcuts, browserTabLimit } = usePreferences();
  const browser = useBrowser();
  const [active, setActive] = useState<Tab | 'home'>('home');
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [file, selectFile] = useState<{ path: string }>();
  const recentFiles = useRecentFiles(model.workspace);
  useLayoutEffect(() => {
    if (!fileRequest) return;
    selectFile(fileRequest);
    open('files');
    onFileOpened();
  }, [fileRequest, onFileOpened]);
  const [appId, setAppId] = useState('');
  const [uiTool, setUiTool] = useState('');
  const [viewSeq, setViewSeq] = useState<number>();
  useLayoutEffect(() => {
    if (state.sessionId) return;
    // Only the native browser survives a Host restart. Other tabs own closed resources.
    setTabs(current => current.filter(tab => tab === 'browser'));
    setActive(tab => tab === 'browser' ? tab : 'home');
    setAppId('');
    setUiTool('');
  }, [state.sessionId]);
  const [maximized, maximize] = useState(false);
  const [width, setWidth] = useState(46);
  const root = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  const [browserFailed, setBrowserFailed] = useState(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pagesReleased = releasePages();
    };
  }, []);
  useLayoutEffect(() => {
    if (active === 'browser') root.current?.querySelector('[data-browser-tab][data-selected=true]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, browser?.activeId, hidden]);
  const current = state.apps?.find(item => item.id === appId);
  const firstView = current?.tools.find(item => item.ui);
  const open = (tab: Tab) => {
    setTabs(list => list.includes(tab) ? list : [...list, tab]);
    setActive(tab);
  };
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
          document.querySelector('dialog[open]')) return;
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
    if (tab === 'files') selectFile(undefined);
    if (tab === 'app') setUiTool('');
    setTabs(list => list.filter(item => item !== tab));
    if (tab === active) setActive('home');
  };
  const requiresFolder = (tab: Tab) => tab === 'files' || tab === 'review' || tab === 'terminal';
  const controls = <WorkspaceControls model={model} disabled={locked} onChange={onWorkspace} />;
  const clamp = (percent: number) => Math.max(25, Math.min(80, Math.round(percent)));
  const full = maximized && !hidden && !state.approval && !state.question && !locked;
  return <aside ref={root} className="workspace panel" hidden={hidden} data-testid={hidden ? undefined : 'right-workspace'} data-full={full}
    aria-label={t.tools} style={{ flexBasis: 'clamp(315px, ' + width + '%, calc(100% - 320px))' }}>
    {!full && <div role="separator" aria-label={t.resize} aria-orientation="vertical" tabIndex={0}
      aria-valuemin={25} aria-valuemax={80} aria-valuenow={width} className="panel-grip"
      onPointerDown={event => {
        if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const rect = root.current?.parentElement?.getBoundingClientRect();
        if (rect && event.currentTarget.hasPointerCapture(event.pointerId))
          setWidth(clamp(100 * (rect.right - event.clientX) / rect.width));
      }} onKeyDown={event => {
        const steps = { ArrowLeft: width + 4, ArrowRight: width - 4, Home: 25, End: 80 };
        if (!Object.hasOwn(steps, event.key)) return;
        event.preventDefault();
        setWidth(clamp(steps[event.key as keyof typeof steps]));
      }} />}
    <header className="panel-tabs">
      <button id="panel-home" onClick={() => setActive('home')} title={t.home} aria-label={t.home}
        aria-pressed={active === 'home'}><PlusIcon /></button>
      <div>
        {tabs.map(tab => tab === 'browser' ? browser?.tabs.map(page => {
          const selected = active === tab && browser.activeId === page.id;
          const title = page.title || new URL(page.url).host || t.browser;
          return <span key={page.id} data-browser-tab={page.id} data-selected={selected}>
            <button data-panel-tab={tab} aria-pressed={selected} title={title + '\n' + page.url} onClick={() => {
              void window.harness.browser.action('select', page.id);
              setActive(tab);
            }}><bdi>{title}</bdi></button>
            <button id={selected ? 'panel-close' : undefined} aria-label={t.close + ' · ' + title} title={t.close}
              onClick={() => {
                void window.harness.browser.action('close', page.id);
                if (browser.tabs.length === 1) close(tab);
              }}><XMarkIcon /></button>
          </span>;
        }) : <span key={tab} data-selected={active === tab}>
          <button onClick={() => setActive(tab)} data-panel-tab={tab}>
            {tab === 'app' ? current?.name ?? t.app : t[tab]}</button>
          <button id={tab === active ? 'panel-close' : undefined} aria-label={t.close} title={t.close}
            onClick={() => close(tab)}><XMarkIcon /></button>
        </span>)}
      </div>
      <button id="panel-expand" aria-pressed={full} aria-label={full ? t.shrink : t.expand} title={full ? t.shrink : t.expand}
        disabled={locked || !!state.approval || !!state.question} onClick={() => maximize(!full)}>
        {full ? <ArrowsPointingInIcon /> : <ArrowsPointingOutIcon />}</button>
    </header>
    {(active === 'browser' || active === 'home') && browser?.capacity && browser.tabs.length >= browserTabLimit &&
      <p className="web-warning" id="browser-capacity" role="alert">{t.capacity(browserTabLimit)}</p>}
    {!hidden && active === 'home' && <div className="panel-launcher">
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
            open('files');
          },
        }} />
        {controls}
      </div>
    </div>}
    {tabs.map(tab => <div key={tab} hidden={tab !== active} className="panel-page" data-tool={tab}>
      {requiresFolder(tab) && !model.workspace ? active === tab && <div className="panel-prompt"><p>{t.folder}</p>{controls}</div> :
        tab === 'browser' ? <BrowserPanel state={browser} active={visible && !hidden && active === tab}
          enabled={!!state.registeredTools?.includes('browser_snapshot')} sessionId={state.sessionId} onPlugins={onPlugins} onDraft={(value, images) => {
            maximize(false);
            onDraft(value, images);
          }} /> :
        tab === 'files' ? <Files workspace={model.workspace} request={file}
          viewed={recentFiles.viewed} forget={recentFiles.forget} /> :
        tab === 'review' ? <Review workspace={model.workspace} /> :
        tab === 'terminal' ? <Terminal sessionId={state.sessionId} workspace={model.workspace} /> :
        tab === 'chat' ? <SideChat model={model.model} /> :
        current && uiTool ? <>
          <button id="back-to-app" onClick={() => setUiTool('')}>‹ {t.back} · {current.name}</button>
          <McpUi target={{ sessionId: state.sessionId, appId, tool: uiTool, seq: viewSeq }}
            active={visible && !hidden && active === tab} />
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
  </aside>;
}
