import {
  ArrowLeftIcon, ComputerDesktopIcon, ChartBarIcon, CircleStackIcon, CodeBracketIcon, Cog6ToothIcon, CommandLineIcon, CpuChipIcon, CubeIcon,
  GlobeAltIcon, MagnifyingGlassIcon, PaintBrushIcon, PuzzlePieceIcon, QuestionMarkCircleIcon,
  ChatBubbleLeftRightIcon, MicrophoneIcon, ShieldCheckIcon, Squares2X2Icon,
} from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';
import type { ModelInfo, ModelChange } from '@shared/protocol.js';
import type { SpeechKind } from '@shared/speech/speech.js';
import { i18nService } from '@/services/i18n';
import { ConversationSettings, GeneralSettings } from '@/features/settings/preferences/preferences';
import { AppearanceSettings } from '@/features/settings/preferences/appearance-settings';
import { ProxySettings } from '@/features/settings/preferences/proxy-settings';
import { OutboundHeaderSettings } from '@/features/settings/preferences/outbound-header-settings';
import { ShortcutSettings, IntegrationSettings } from '@/features/settings/integrations/tool-settings';
import { ExternalAccessSettings } from '@/features/settings/integrations/external-access';
import { BrowserSettings } from '@/features/settings/browser/BrowserSettingsTab';
import { BrowserDownloadsPage, BrowserHistoryPage } from '@/features/settings/browser/browser-records';
import type { BrowserControl } from '@/features/browser/BrowserControl';
import type { BrowserSettingsTarget } from '@/features/browser/BrowserOverflowMenu';
import { StorageSettings, HelpSettings } from '@/features/settings/storage/application-settings';
import { UsageSettings } from '@/features/settings/usage/usage-settings';
import { ModelSettings } from '@/features/settings/models/ModelSettingsTab';
import { RuntimeSettings } from '@/features/settings/runtime/runtime-settings';
import { AssistantSettings } from '@/features/agents/assistants';
import { WorktreeSettings } from '@/features/settings/runtime/worktrees';
import { GitBranchIcon } from '@/shared/components/icons/git-branch-icon';
import { SpeechSettings } from '@/features/settings/speech/speech-settings';
import { SpeechModelSettings } from '@/features/settings/models/speech-model-settings';
import { ComputerSettings } from '@/features/plugins/settings/computer-settings';
import type { ComputerSettingsControl } from '@/features/plugins/settings/useComputerSettings';
import { SandboxSettings } from '@/features/settings/runtime/sandbox-settings';
import { WindowTitleBar } from '@/app/shell/window/WindowTitleBar';
import './settings.css';

const pages = [
  ['general', 0, Cog6ToothIcon, '通用', 'General', '语言 启动 休眠 代理设置 网络 language startup sleep application proxy network'],
  ['appearance', 0, PaintBrushIcon, '外观', 'Appearance', '主题色 外观模式 阅读体验 消息样式 深色 字体 字号 宽度 间距 代码 气泡 theme palette reading font dark bubble width density wrap'],
  ['conversations', 0, ChatBubbleLeftRightIcon, '会话', 'Conversations', '显示已归档会话 对话列表 归档 隐藏 show archived conversations sidebar hide'],
  ['shortcuts', 0, CommandLineIcon, '快捷键', 'Shortcuts', '键盘 发送 换行 keyboard send hotkey'],
  ['speech', 0, MicrophoneIcon, '语音', 'Speech', '识别 朗读 转写 录音 音色 合成 voice transcription speech audio tts stt'],
  ['model', 1, CubeIcon, '模型', 'Model', '语言模型 语音识别 语音合成 音色 供应商 地址 密钥 连接 language models speech recognition synthesis voices provider API key endpoint test'],
  ['agents', 1, CpuChipIcon, '助手', 'Assistants', '角色 归档 指令 管理 role archive agent'],
  ['runtime', 2, Squares2X2Icon, '运行设置', 'Runtime', '流式 空闲 超时 最大输出 token 工具 MCP 代码工作视图 会话预设 PTC stream idle timeout output tools session presets'],
  ['security', 2, ShieldCheckIcon, '沙箱与隔离', 'Sandbox & isolation', '权限与安全 沙箱模式 沙盒执行 本机执行 任务执行方式 security sandbox permissions'],
  ['worktrees', 2, GitBranchIcon, '工作树', 'Worktrees', '仓库 工作目录 存储目录 分支 检出 新建工作树 复选框 显示 Git branch checkout folder storage checkbox show'],
  ['computer', 2, ComputerDesktopIcon, '自动电脑操作', 'Computer use', '电脑操控 整机控制 截图 键盘 鼠标 computer control desktop screenshot keyboard mouse'],
  ['browser', 2, GlobeAltIcon, '浏览器', 'Browser', '最近访问 历史 固定 标签上限 浏览器代理 网络 地址栏 搜索引擎 搜索服务 下载 Chrome 扩展 配对 目标 history recent pin tab limit proxy network search engine provider downloads extension pairing target'],
  ['external-access', 3, PuzzlePieceIcon, '外部连接', 'External connections', '应用接入 application access CLI ACP Codex app-server WebSocket 工具集成 tool integrations 插件 技能 MCP 交互问答 绘图 浏览器操作 plugins skills ask draw drawio'],
  ['usage', 4, ChartBarIcon, '用量统计', 'Usage', '消耗 趋势 缓存 工具 活跃 token usage statistics cache trend tools'],
  ['storage', 4, CircleStackIcon, '会话存储', 'Storage', '数据 目录 磁盘 占用 会话 导出 data storage disk sessions export'],
  ['help', 4, QuestionMarkCircleIcon, '帮助与关于', 'Help & about', '版本 version'],
] as const;

type Page = typeof pages[number][0];
const modelCategories = [
  ['language', 'language-model-tab', 'language-model-panel', '语言模型', 'Language models'],
  ['input', 'speech-input-model-tab', 'speech-input-model-panel', '语音识别', 'Speech recognition'],
  ['output', 'speech-output-model-tab', 'speech-output-model-panel', '语音合成', 'Speech synthesis'],
] as const;
type ModelCategory = typeof modelCategories[number][0];
const externalConnectionTabs = [
  ['tool-integrations', '工具集成', 'Tool integrations'],
  ['app-access', '应用接入', 'Application access'],
] as const;
type ExternalConnectionTab = typeof externalConnectionTabs[number][0];
export type SettingsTarget = 'general' | 'model' | 'model-context' | 'computer' | BrowserSettingsTarget;
const developerClicks = 10;
const developerSearchTerms = /开发者|出站|请求头|策略|\b(?:developer|outbound|headers?|polic(?:y|ies))\b/i;
const proxySearchTerms = /代理|\bproxy\b/i;
const browserSearchTerms = /浏览器|\bbrowser\b/i;
const toolIntegrationSearchTerms = /工具集成|插件|技能|交互问答|绘图|\b(?:mcp|plugins?|skills?|drawio|tool integrations?)\b/i;
const copy = {
  zh: { back: '返回', settings: '设置', search: '搜索设置', empty: '没有匹配的设置', plugins: '返回插件管理',
    developer: '开发者模式', developerDescription: '开发与调试相关的高级设置',
    discard: '放弃尚未保存的配置更改？', discardAppearance: '继续后将放弃尚未保存的外观预览。确定继续？',
    externalConnectionsDescription: '管理外部应用接入与工具集成。',
    browserDescription: '管理浏览器连接、扩展、浏览记录与下载。',
    modelCategories: '模型类型', groups: ['个性化', '智能服务', '执行', '连接与集成', '应用'] },
  en: { back: 'Back', settings: 'Settings', search: 'Search settings', empty: 'No matching settings', plugins: 'Back to plugins',
    developer: 'Developer mode', developerDescription: 'Advanced settings for development and debugging',
    discard: 'Discard unsaved settings?', discardAppearance: 'Continuing will discard unsaved appearance changes. Continue?',
    externalConnectionsDescription: 'Manage external application access and tool integrations.',
    browserDescription: 'Manage browser connections, extensions, history, and downloads.',
    modelCategories: 'Model categories', groups: ['Personal', 'Intelligence', 'Execution', 'Connections', 'Application'] },
};

export function Settings({ initial, model, state, onSave, onClose, busy, plugins, computer, onPlugins, browserControl, onOpenHistory }: {
  initial: SettingsTarget; model: ModelInfo; state: Snapshot; busy: boolean; plugins: boolean;
  computer: ComputerSettingsControl;
  onSave(change: ModelChange): Promise<void>; onClose(): void; onPlugins(): void;
  browserControl: BrowserControl; onOpenHistory(url: string): void;
}) {
  const lang = i18nService.getLanguage();
  const t = copy[lang];
  const label = lang === 'zh' ? 3 : 4;
  const [page, select] = useState<Page>(initial === 'browser-history' || initial === 'browser-downloads' ? 'browser'
    : initial === 'model-context' ? 'model' : initial);
  const [browserView, setBrowserView] = useState<'main' | 'history' | 'downloads'>(
    initial === 'browser-history' ? 'history' : initial === 'browser-downloads' ? 'downloads' : 'main');
  const browserMain = page === 'browser' && browserView === 'main';
  const [query, search] = useState('');
  const [generalTitleClicks, setGeneralTitleClicks] = useState(0);
  const [dirty, edit] = useState(false);
  const [editingRole, setEditingRole] = useState(false);
  const [editingRuntime, setEditingRuntime] = useState(false);
  const [editingSpeech, setEditingSpeech] = useState(false);
  const [editingSpeechModels, setEditingSpeechModels] = useState(false);
  const [modelCategory, setModelCategory] = useState<ModelCategory>('language');
  const [externalConnectionTab, setExternalConnectionTab] = useState<ExternalConnectionTab>('app-access');
  const [speechProvider, setSpeechProvider] = useState<string>();
  const [languageDraft, resetLanguageDraft] = useState(0);
  const [editModelContext, setEditModelContext] = useState(false);
  const [appProxy, editAppProxy] = useState(false);
  const [browserProxy, editBrowserProxy] = useState(false);
  const [editingHeaders, editHeaders] = useState(false);
  const [editingAppearance, editAppearance] = useState(false);
  const editingProxy = appProxy || browserProxy;
  const unsaved = dirty || editingRole || editingSpeech || editingSpeechModels || editingProxy || editingHeaders || editingRuntime;
  const [saving, lock] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const developerSection = useRef<HTMLElement>(null);
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const terms = query.toLowerCase().trim().split(/\s+/);
  const developerSearch = developerSearchTerms.test(query) ||
    (proxySearchTerms.test(query) && !browserSearchTerms.test(query));
  const developerVisible = page === 'general' && (generalTitleClicks >= developerClicks || developerSearch);
  const filtered = pages.filter(row => terms.every(term => row.slice(3).join(' ').toLowerCase().includes(term)) ||
    (row[0] === 'general' && developerSearch));
  const selectPage = (next: Page) => {
    if (next !== page) {
      const discard = (page === 'agents' && editingRole) || (page === 'runtime' && editingRuntime) ||
        (page === 'speech' && editingSpeech) || (page === 'model' && editingSpeechModels);
      if (discard && !window.confirm(t.discard)) return;
      setEditingRole(false);
      setEditingRuntime(false);
      setEditingSpeech(false);
      setEditingSpeechModels(false);
    }
    if (next !== 'general') setGeneralTitleClicks(0);
    if (next === 'browser') setBrowserView('main');
    if (next === 'external-access' && query.trim()) {
      setExternalConnectionTab(toolIntegrationSearchTerms.test(query) ? 'tool-integrations' : 'app-access');
    }
    select(next);
  };
  const selectModelCategory = (kind: ModelCategory) => {
    if (kind === modelCategory) return true;
    if (saving || ((dirty || editingSpeechModels) && !window.confirm(t.discard))) return false;
    if (dirty) { edit(false); resetLanguageDraft(value => value + 1); }
    setEditingSpeechModels(false);
    setSpeechProvider(undefined);
    setModelCategory(kind);
    return true;
  };
  const openSpeechModels = (kind: SpeechKind, providerId?: string) => {
    if (saving || ((editingSpeech || dirty) && !window.confirm(t.discard))) return;
    if (dirty) { edit(false); resetLanguageDraft(value => value + 1); }
    setEditingSpeech(false);
    setSpeechProvider(providerId);
    setModelCategory(kind);
    select('model');
  };
  const leave = (action: () => void, discardAppearance = false) => {
    const pending = unsaved || (editingAppearance && !discardAppearance);
    if (!saving && (!pending || window.confirm(t.discard))) action();
  };
  const confirmAppearance = () => !editingAppearance || window.confirm(t.discardAppearance);
  async function saveModel(change: ModelChange) {
    if (confirmAppearance()) await onSave(change);
  }
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    if (window.harness.windowControls) node.querySelector<HTMLButtonElement>('#close-settings')?.focus();
    if (initial === 'model-context') setEditModelContext(true);
    return () => node.close();
  }, [initial]);
  useEffect(() => {
    const section = content.current;
    if (!section) return;
    section.scrollTo(0, 0);
    if (page === 'browser' && browserView !== 'main')
      section.querySelector<HTMLInputElement>(browserView === 'history' ? '#history-search' : '#download-search')
        ?.focus({ preventScroll: true });
  }, [browserView, page]);
  useEffect(() => {
    if (developerVisible) developerSection.current?.scrollIntoView({ block: 'start' });
  }, [developerVisible]);
  function backToBrowser() {
    const id = browserView === 'history' ? '#manage-browser-history' : '#manage-browser-downloads';
    setBrowserView('main');
    requestAnimationFrame(() => content.current?.querySelector<HTMLButtonElement>(id)?.focus({ preventScroll: true }));
  }
  const title = pages.find(row => row[0] === page)?.[label];
  const categoryTabs = <div className="language-model-tabs" role="tablist" aria-label={t.modelCategories}>
    {modelCategories.map(([kind, tabId, panelId, zh, en], index) => <button type="button" key={kind} id={tabId} role="tab"
      aria-selected={modelCategory === kind} aria-controls={panelId} tabIndex={modelCategory === kind ? 0 : -1} disabled={saving}
      onClick={() => selectModelCategory(kind)} onKeyDown={event => {
        const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? modelCategories.length - 1
          : offset ? (index + offset + modelCategories.length) % modelCategories.length : -1;
        if (next < 0) return;
        event.preventDefault();
        if (selectModelCategory(modelCategories[next][0])) {
          const id = modelCategories[next][1];
          requestAnimationFrame(() => document.getElementById(id)?.focus());
        }
      }}>{lang === 'zh' ? zh : en}</button>)}
  </div>;
  return <dialog ref={dialog} id="model-settings" aria-label={t.settings}
    onCancel={event => { if (event.target === event.currentTarget && !event.defaultPrevented) { event.preventDefault(); leave(onClose); } }}>
    <WindowTitleBar settings />
    <nav className="settings-nav" aria-label={t.settings}>
      <div className="settings-heading">
        <button type="button" id="close-settings" disabled={saving} aria-label={t.back} title={t.back}
          onClick={() => leave(onClose)}><ArrowLeftIcon /></button>
        <strong>{t.settings}</strong>
      </div>
      <div className="settings-search"><MagnifyingGlassIcon />
        <input id="settings-search" type="search" placeholder={t.search} aria-label={t.search}
          value={query} onChange={event => search(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && filtered.length && !event.nativeEvent.isComposing && !saving) selectPage(filtered[0][0]);
          }} />
      </div>
      <div className="settings-groups">
        {!filtered.length && <p role="status">{t.empty}</p>}
        {t.groups.map((name, group) => {
          const items = filtered.filter(row => row[1] === group);
          return !!items.length && <section key={group}><h2>{name}</h2>
            {items.map(row => {
              const [id, , Icon] = row;
              return <button key={id} id={'settings-' + id} aria-current={page === id ? 'page' : undefined}
                disabled={saving} onClick={() => selectPage(id)}><Icon />{row[label]}</button>;
            })}
          </section>;
        })}
      </div>
    </nav>
    <div className="settings-main">
      <div className="settings-scroll" data-page={page} ref={content} role="region"
        aria-labelledby={page === 'browser' && !browserMain ? 'browser-record-title' : 'settings-title'}>
        <div className="settings-body">
          {(page !== 'browser' || browserMain) && <h1 id="settings-title">{page === 'general' ? <button type="button" id="reveal-developer-settings"
            onClick={() => setGeneralTitleClicks(count => Math.min(count + 1, developerClicks))}>{title}</button> : title}</h1>}
          {page === 'general' && <GeneralSettings />}
          {page === 'conversations' && <ConversationSettings />}
          <section ref={developerSection} hidden={!developerVisible} id="developer-settings" className="settings-card settings-developer"
            aria-labelledby="settings-developer-heading">
            <header className="settings-developer-heading">
              <span><CodeBracketIcon aria-hidden="true" /></span>
              <div><h2 id="settings-developer-heading">{t.developer}</h2><p>{t.developerDescription}</p></div>
            </header>
            <div className="settings-developer-content">
              <ProxySettings active={developerVisible} scope="application" edit={editAppProxy}
                busy={busy || saving || dirty || editingRole || editingSpeech || editingHeaders} lock={lock} />
              {developerVisible && <OutboundHeaderSettings busy={busy || saving || dirty || editingRole || editingSpeech || editingProxy}
                edit={editHeaders} lock={lock} />}
            </div>
          </section>
          <AppearanceSettings active={page === 'appearance'} footer={footer}
            onCancel={() => leave(onClose, true)} onDirty={editAppearance} onSaving={lock} />
          {page === 'shortcuts' && <ShortcutSettings />}
          {page === 'speech' && <SpeechSettings editing={setEditingSpeech} lock={lock} onManage={openSpeechModels} footer={footer} />}
          {page === 'agents' && <AssistantSettings model={model} locked={busy || saving} dirty={dirty || editingSpeech || editingProxy || editingHeaders}
            editing={setEditingRole} lock={lock} apply={saveModel} />}
          <ModelSettings key={languageDraft} active={page === 'model' && modelCategory === 'language'}
            model={model} busy={busy || editingRole || editingSpeech || editingProxy || editingHeaders}
            onSave={saveModel} onSaving={lock} dirty={dirty} edit={edit} onCancel={() => leave(onClose)} footer={footer} tabs={categoryTabs}
            editContext={editModelContext} onEditContext={() => setEditModelContext(false)} />
          {page === 'model' && modelCategory !== 'language' && <div className="language-model-view">
            <div className="language-model-bar">{categoryTabs}</div>
            <div id={modelCategory === 'input' ? 'speech-input-model-panel' : 'speech-output-model-panel'}
              role="tabpanel" aria-labelledby={modelCategory === 'input' ? 'speech-input-model-tab' : 'speech-output-model-tab'}>
              <SpeechModelSettings kind={modelCategory} targetProviderId={speechProvider}
                lock={lock} editing={setEditingSpeechModels} footer={footer} />
            </div>
          </div>}
          {page === 'runtime' && <RuntimeSettings busy={busy} footer={footer} editing={setEditingRuntime} lock={lock} />}
          {page === 'security' && <SandboxSettings busy={busy || unsaved || saving} lock={lock} />}
          {browserMain && <p className="browser-settings-description">{t.browserDescription}</p>}
          <div className="browser-settings" hidden={!browserMain}>
            {browserMain && <BrowserSettings control={browserControl} disabled={saving || unsaved} onManage={setBrowserView} />}
            <ProxySettings active={browserMain} scope="browser" edit={editBrowserProxy}
              busy={busy || saving || editingHeaders} lock={lock} />
          </div>
          {page === 'browser' && browserView === 'history' &&
            <BrowserHistoryPage onBack={backToBrowser} onOpen={url => leave(() => { onOpenHistory(url); onClose(); })} />}
          {page === 'browser' && browserView === 'downloads' && <BrowserDownloadsPage onBack={backToBrowser} />}
          {page === 'computer' && <ComputerSettings busy={busy || unsaved || saving} control={computer} lock={lock}
            unavailable={state.computerUseUnavailable} />}
          {page === 'worktrees' && <WorktreeSettings busy={busy || unsaved || saving} lock={lock} />}
          {page === 'external-access' && <div className="external-connections">
            <p className="external-connections-description">{t.externalConnectionsDescription}</p>
            <div className="external-connection-tabs" role="tablist" aria-label={title}>
              {externalConnectionTabs.map(([id, zh, en]) => <button type="button" key={id}
                id={`integration-tab-${id}`} role="tab" aria-controls={`integration-panel-${id}`}
                aria-selected={externalConnectionTab === id} tabIndex={externalConnectionTab === id ? 0 : -1}
                onClick={() => setExternalConnectionTab(id)} onKeyDown={event => {
                  let next: ExternalConnectionTab;
                  if (event.key === 'Home') next = 'tool-integrations';
                  else if (event.key === 'End') next = 'app-access';
                  else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    next = id === 'app-access' ? 'tool-integrations' : 'app-access';
                  } else return;
                  event.preventDefault();
                  setExternalConnectionTab(next);
                  document.getElementById(`integration-tab-${next}`)?.focus();
                }}>{lang === 'zh' ? zh : en}</button>)}
            </div>
            {externalConnectionTabs.map(([id]) => <div key={id} id={`integration-panel-${id}`} role="tabpanel"
              hidden={externalConnectionTab !== id} aria-labelledby={`integration-tab-${id}`}>
              {externalConnectionTab === id && (id === 'app-access' ? <ExternalAccessSettings /> :
                plugins ? <button className="primary-action" onClick={() => leave(onClose)}>{t.plugins}</button> :
                  <IntegrationSettings state={state} busy={busy || unsaved} onPlugins={() => leave(onPlugins)} />)}
            </div>)}
          </div>}
          {page === 'usage' && <UsageSettings key={state.sessionId} state={state} />}
          {page === 'storage' && <StorageSettings state={state} />}
          {page === 'help' && <HelpSettings state={state} />}
        </div>
      </div>
      <div ref={setFooter} />
    </div>
  </dialog>;
}
