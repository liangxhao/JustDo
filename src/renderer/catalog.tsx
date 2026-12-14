import {
  ChatBubbleLeftRightIcon, CircleStackIcon, ClipboardDocumentListIcon, ComputerDesktopIcon, Cog6ToothIcon, FolderOpenIcon,
  GlobeAltIcon, MagnifyingGlassIcon, PlusIcon, PuzzlePieceIcon, SparklesIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';

import { Status, type ModelInfo } from '../protocol.js';
import { PRODUCT_NAME } from '../shared/productMetadata';
import { DrawioIcon } from './drawio-icon';
import { i18nService } from './i18n';
import { ExtensionManager } from './extensions';
import { PluginCard, PluginDetail, PluginGroup, PluginState, type PluginTone } from './plugin-hub';

const copy = {
  zh: {
    title: '插件', overview: '管理内置插件、已安装扩展、技能和 MCP 服务。', categories: '插件类型',
    plugin: '扩展', skill: '技能', mcp: 'MCP', search: { plugin: '搜索扩展', skill: '搜索技能', mcp: '搜索 MCP 服务' },
    builtin: '系统内置', source: '来源', registered: '当前会话已注册', disabled: '已关闭',
    unavailable: '当前会话未注册', selectFolder: '选择工作目录', setup: '设置', tools: '已注册工具',
    browser: '浏览器操作', web: '在右侧可见网页上读取、导航、滚动、点击、填写、按键或选择下拉项。每次操作都需确认。',
    drawing: '新建图表，或让助手读取并修改当前画布。读取和替换需分别确认。', open: '新建画布',
    computer: '电脑操控', control: '按次确认 Windows 窗口截图、键盘和鼠标操作。',
    workspace: '工作目录工具', fileTools: '在所选工作目录中列出、读取和搜索文件。写入和命令遵循会话权限模式。',
    interactive: '交互问答', questions: '需要补充信息时，助手可以在对话中提问。选择答案或补充文字后继续。',
    checklist: '任务清单', tasks: '助手可以建立任务清单，并随工作进展更新每项任务的状态。',
    configure: '先连接模型以管理工具', answer: '正在等待你的回答，返回对话', approve: '有操作等待你确认，返回对话',
    busy: '执行结束后可调整插件。', env: '当前模型的开关由启动环境管理。', applying: '正在连接…',
    more: '其他已注册工具', none: '没有匹配的内置插件。',
  },
  en: {
    title: 'Plugins', overview: 'Manage built-in plugins, installed extensions, skills, and MCP servers.', categories: 'Plugin type',
    plugin: 'Extensions', skill: 'Skills', mcp: 'MCP', search: { plugin: 'Search extensions', skill: 'Search skills', mcp: 'Search MCP servers' },
    builtin: 'Built in', source: 'Source', registered: 'Registered in this session', disabled: 'Off',
    unavailable: 'Unregistered in this session', selectFolder: 'Choose workspace folder', setup: 'Settings', tools: 'Registered tools',
    browser: 'Browser actions', web: 'Read, navigate, scroll, click, fill, press keys or select options on the visible page. Each action requires approval.',
    drawing: 'Create diagrams or ask the assistant to edit the open canvas. Reading and replacing require separate approval.', open: 'New canvas',
    computer: 'Computer control', control: 'Approve Windows screenshots, keyboard and pointer actions individually.',
    workspace: 'Workspace tools', fileTools: 'List, read and search files in the selected folder. Writes and commands follow the session permission mode.',
    interactive: 'Interactive questions', questions: 'When the assistant needs details, choose an answer or add a note to continue in the chat.',
    checklist: 'Task checklist', tasks: 'The assistant can create a checklist and update the status of each task as it works.',
    configure: 'Connect a model to manage tools', answer: 'Return to chat to answer', approve: 'Return to chat to review an action',
    busy: 'Wait for the current run to finish before editing plugins.', env: 'The launch environment manages switches for this model.', applying: 'Connecting…',
    more: 'Other registered tools', none: 'No matching built-in plugins.',
  },
};

const categories = [
  { key: 'plugin', Icon: PuzzlePieceIcon, tone: 'violet' },
  { key: 'skill', Icon: SparklesIcon, tone: 'amber' },
  { key: 'mcp', Icon: CircleStackIcon, tone: 'sky' },
] as const;
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

type ToggleKey = 'drawEnabled' | 'askEnabled' | 'browserEnabled' | 'todoEnabled';
type Category = typeof categories[number]['key'];
type Card = {
  id: string; source: 'harness' | 'desktop'; title: string; description: string;
  names: readonly string[]; tone: PluginTone; Icon: typeof PuzzlePieceIcon; toggle?: ToggleKey;
  action?: { id?: string; label: string; Icon: typeof PuzzlePieceIcon; disabled?: boolean; invoke(): void };
};

export function Catalog({ model, state, waiting, onReturn, onToggle, onDraw, onComputer, onSettings, onWorkspace }: {
  model: ModelInfo; state: Snapshot; waiting: boolean;
  onReturn(): void; onToggle(key: ToggleKey): void; onDraw(): void; onComputer(): void; onSettings(): void;
  onWorkspace?(anchor: HTMLButtonElement): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const workspaceButton = useRef<HTMLButtonElement>(null);
  const [category, setCategory] = useState<Category>('plugin');
  const [query, setQuery] = useState('');
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [selectedId, setSelectedId] = useState<string>();
  const [openingWorkspace, openWorkspace] = useState(false);
  useEffect(() => {
    if (!openingWorkspace || selectedId) return;
    openWorkspace(false);
    // The detail dialog restores focus when it closes.
    if (workspaceButton.current) onWorkspace?.(workspaceButton.current);
  }, [openingWorkspace, onWorkspace, selectedId]);
  const applying = waiting || state.status === Status.Starting;
  const active = !!state.runId;
  const runtimeLocked = !model.model || applying || active;
  const note = !model.model ? t.configure : applying ? t.applying : active ? t.busy : model.fromEnv ? t.env : '';
  const registered = new Set(state.registeredTools ?? []);
  const cards: Card[] = [
    {
      id: 'ask-user-question', source: 'harness', names: ['ask_user_question'], title: t.interactive, description: t.questions,
      Icon: ChatBubbleLeftRightIcon, tone: 'violet', toggle: 'askEnabled',
    },
    {
      id: 'task-checklist', source: 'harness', names: ['todo_write'], title: t.checklist, description: t.tasks,
      Icon: ClipboardDocumentListIcon, tone: 'emerald', toggle: 'todoEnabled',
    },
    {
      id: 'browser', source: 'desktop', names: ['browser_snapshot', 'browser_navigate', 'browser_click', 'browser_fill', 'browser_scroll', 'browser_press', 'browser_select'],
      title: t.browser, description: t.web, Icon: GlobeAltIcon, tone: 'sky', toggle: 'browserEnabled',
    },
    {
      id: 'drawio', source: 'desktop', names: ['create_diagram', 'read_diagram', 'update_diagram'],
      title: 'Draw.io', description: t.drawing, Icon: DrawioIcon, tone: 'amber', toggle: 'drawEnabled',
      action: model.drawEnabled ? { id: 'draw-plugin', label: t.open, Icon: PlusIcon, disabled: waiting, invoke: onDraw } : undefined,
    },
    {
      id: 'computer', source: 'desktop', names: ['computer'], title: t.computer, description: t.control,
      Icon: ComputerDesktopIcon, tone: 'rose', action: { id: 'computer-settings', label: t.setup, Icon: Cog6ToothIcon, invoke: onComputer },
    },
    {
      id: 'workspace', source: 'desktop', names: ['list_files', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_command'],
      title: t.workspace, description: t.fileTools, Icon: FolderOpenIcon, tone: 'slate',
      action: onWorkspace ? { label: t.selectFolder, Icon: FolderOpenIcon, disabled: runtimeLocked,
        invoke: () => openWorkspace(true) } : undefined,
    },
  ];
  const sourceLabel = (card: Card) => card.source === 'harness' ? 'DeepSeek Harness' : PRODUCT_NAME;
  const tokens = query.toLowerCase().trim().split(/\s+/);
  const visible = cards.filter(card => {
    const index = [card.title, card.id, card.description, sourceLabel(card), ...card.names].join(' ').toLowerCase();
    return tokens.every(token => index.includes(token));
  }).sort((a, b) => Number(!a.toggle) - Number(!b.toggle) || collator.compare(a.title, b.title) || collator.compare(a.id, b.id));
  const selected = category === 'plugin' ? cards.find(card => card.id === selectedId) : undefined;
  const selectedTools = selected?.names.filter(name => registered.has(name)) ?? [];
  const extra = [...registered].filter(name => !cards.some(card => card.names.includes(name)))
    .filter(name => tokens.every(token => name.toLowerCase().includes(token))).sort(collator.compare);
  const pending = active && (state.approval || state.question);
  function runAction(action: NonNullable<Card['action']>) {
    setSelectedId(undefined);
    action.invoke();
  }
  return <main className="catalog plugin-hub">
    <div className="plugin-hub-scroll">
      <div className="plugin-hub-content">
        <header className="plugin-hub-header"><h1>{t.title}</h1><p>{t.overview}</p></header>
        <div className="plugin-hub-toolbar">
          <label className="plugin-hub-search">
            <MagnifyingGlassIcon aria-hidden="true" />
            <input id="plugin-hub-search" type="search" value={query} onChange={event => setQuery(event.target.value)}
              placeholder={t.search[category]} aria-label={t.search[category]} />
          </label>
          <div className="plugin-hub-toolbar-row">
            <nav className="plugin-hub-tabs" aria-label={t.categories}>
              {categories.map(({ key, Icon, tone }) => <button type="button" key={key} id={'plugin-tab-' + key}
                data-tone={tone} aria-pressed={category === key} onClick={() => { setSelectedId(undefined); setCategory(key); }}>
                <Icon aria-hidden="true" />{t[key]}
              </button>)}
            </nav>
            <div className="plugin-hub-toolbar-actions" ref={setToolbar} />
          </div>
        </div>
        <div className="plugin-hub-body">
          {pending ? <div className="plugin-hub-note" role="status">
            <button type="button" id={state.approval ? 'return-to-approval' : 'return-to-question'} className="plugin-hub-action"
              data-primary="true" onClick={onReturn}>{state.approval ? t.approve : t.answer}</button>
          </div> : note && <div className="plugin-hub-note" role="status">
            {model.model ? note : <button type="button" className="plugin-hub-action" onClick={onSettings}>{note}</button>}
          </div>}
          <ExtensionManager state={state} locked={applying || active} category={category} searchQuery={query} toolbar={toolbar} />
          {category === 'plugin' && <PluginGroup title={t.builtin} count={visible.length} collapsible forceExpanded={!!query.trim()}>
            {visible.length === 0 ? <p className="plugin-hub-empty" role="status">{t.none}</p> :
              <div className="plugin-hub-grid">
                {visible.map(card => {
                  const { id, source, title, description, Icon, tone, toggle, action } = card;
                  const loaded = card.names.some(name => registered.has(name));
                  const configured = toggle ? !!model[toggle] : loaded;
                  const status = applying ? t.applying : loaded ? t.registered : !toggle || configured ? t.unavailable : t.disabled;
                  return <PluginCard key={id} id={id} source={source} registered={loaded} title={title}
                    description={description} icon={<Icon aria-hidden="true" />} tone={tone} onOpen={() => setSelectedId(id)}
                    footer={source === 'harness' ? sourceLabel(card) : undefined}
                    actions={<>
                      {action && <button type="button" id={action.id} className="plugin-hub-icon-button"
                        ref={id === 'workspace' ? workspaceButton : undefined}
                        aria-haspopup={id === 'workspace' ? 'dialog' : undefined}
                        aria-label={action.label} title={action.label} disabled={action.disabled} onClick={() => runAction(action)}>
                        <action.Icon aria-hidden="true" />
                      </button>}
                      <PluginState label={title + ' · ' + status} checked={configured} disabled={runtimeLocked}
                        locked={!toggle || model.fromEnv} onToggle={toggle ? () => onToggle(toggle) : undefined} />
                    </>} />;
                })}
              </div>}
          </PluginGroup>}
          {category === 'plugin' && extra.length > 0 && <details className="plugin-hub-extra">
            <summary>{t.more}</summary>
            <ul className="plugin-hub-tool-list">{extra.map(name => <li key={name}><code>{name}</code></li>)}</ul>
          </details>}
        </div>
      </div>
    </div>
    {selected && <PluginDetail title={selected.title} icon={<selected.Icon aria-hidden="true" />} tone={selected.tone}
      onClose={() => setSelectedId(undefined)} actions={selected.action &&
        <button type="button" className="plugin-hub-action" disabled={selected.action.disabled}
          onClick={() => { if (selected.action) runAction(selected.action); }}>{selected.action.label}</button>}>
      <p>{selected.description}</p>
      <div className="plugin-hub-detail-meta">
        <span>{t.source}</span><strong>{sourceLabel(selected)}</strong>
        <span>·</span><span>{selectedTools.length ? t.registered : t.unavailable}</span>
      </div>
      {!!selectedTools.length && <ul className="plugin-hub-tool-list" aria-label={t.tools}>
        {selectedTools.map(name => <li key={name}><code>{name}</code></li>)}
      </ul>}
    </PluginDetail>}
  </main>;
}
