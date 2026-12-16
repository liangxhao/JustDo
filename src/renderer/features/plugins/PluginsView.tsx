import {
  ArrowPathRoundedSquareIcon, BoltIcon, CalendarDaysIcon, ChatBubbleLeftRightIcon, CircleStackIcon, ClipboardDocumentListIcon,
  CommandLineIcon, ComputerDesktopIcon, DocumentDuplicateIcon, FlagIcon, FolderOpenIcon, GlobeAltIcon, MagnifyingGlassIcon, PuzzlePieceIcon, SparklesIcon, Squares2X2Icon,
} from '@heroicons/react/24/outline';
import { useState } from 'react';

import { BundledExtensionFolder, Status, type ModelInfo } from '@shared/protocol.js';
import { PRODUCT_NAME } from '@shared/productMetadata';
import { DrawioIcon } from '../../../../plugins/extensions/drawio/icon';
import { i18nService } from '@/services/i18n';
import { ExtensionManager } from '@/features/plugins/extensions/ExtensionsManager';
import { PluginCard, PluginConfigureButton, PluginDetail, PluginGroup, PluginState, type PluginTone } from '@/features/plugins/shared/plugin-hub';
import { StaticMarkdown } from '@/features/cowork/components/chat/markdown';
import type { Reference } from '@/features/cowork/components/composer/references';
import type { ComputerSettingsControl } from '@/features/settings/computer/useComputerSettings';
import type { SettingsTarget } from '@/features/settings/Settings';

const copy = {
  zh: {
    title: '插件', overview: '管理已安装的扩展、技能和 MCP 服务。', categories: '插件类型',
    plugin: '扩展', skill: '技能', mcp: 'MCP', search: { plugin: '搜索扩展', skill: '搜索技能', mcp: '搜索 MCP 服务' },
    tabHints: { plugin: '组合能力', skill: '任务方法', mcp: '外部工具' },
    builtin: '系统内置', registered: '当前会话已注册', disabled: '已关闭',
    unavailable: '当前会话未注册',
    browser: 'Browser Control', web: '助手经确认后可操作内置浏览器、已共享的 Chrome 标签页和本轮任务标签页。',
    drawing: '离线绘图扩展，支持编辑 .drawio 文件。助手可生成图表，并在获得确认后读取或修改当前画布。',
    computer: '自动电脑操作', control: '允许助手在你确认后操作 Windows 应用程序。',
    computerWindows: '仅在 Windows 可用', computerLoadFailed: '无法读取自动电脑操作设置。', computerSaveFailed: '无法保存自动电脑操作设置。',
    subagent: '子智能体', subagentSettings: '配置只读子任务的运行限制和模型。',
    webTools: '网页搜索与获取', webSettings: '为助手配置网页搜索和网页正文获取服务。',
    agentLoop: 'Agent 循环', agentLoopSettings: '设置每一步最多可并行运行多少个工具调用。',
    shell: '终端', shellSettings: '设置助手执行命令的时间和输出上限。',
    workspace: '工作目录工具', fileTools: '使用 DeepSeek Harness 官方工具读取和搜索所选工作目录中的文件。写入、编辑和运行命令遵循会话权限模式。',
    interactive: '交互问答', questions: '需要补充信息时，助手可以在对话中提问。选择答案或补充文字后继续。',
    checklist: '任务清单', tasks: '助手可以建立任务清单，并随工作进展更新每项任务的状态。',
    localSkills: '本机技能发现', discovery: '使用 DSH 官方组件发现本机和工作目录中的技能，供助手按需读取。',
    scheduler: '定时任务', scheduleTools: '在对话中创建、查询或修改定时任务。',
    goal: '目标模式', goalTools: '管理当前标准会话的目标并继续执行。',
    jobs: '后台任务', jobTools: '查看工作目录命令的后台任务、输出和执行状态。',
    terminal: '助手终端', terminalTools: '助手可在工作目录中使用独立的持久终端。在右侧终端查看输出或接管。',
    present: '交付文件', prepareFiles: '把工作目录内的交付文件放到对话中，供用户预览或保存。',
    discovered: '本机发现', packages: '官方组件',
    configure: '先连接模型以管理工具', answer: '正在等待你的回答，返回对话', approve: '有操作等待你确认，返回对话',
    busy: '执行结束后可调整插件。', env: '当前模型的开关由启动环境管理。', applying: '正在连接…',
    more: '其他已注册工具',
  },
  en: {
    title: 'Plugins', overview: 'Manage installed extensions, skills, and MCP servers.', categories: 'Plugin type',
    plugin: 'Extensions', skill: 'Skills', mcp: 'MCP', search: { plugin: 'Search extensions', skill: 'Search skills', mcp: 'Search MCP servers' },
    tabHints: { plugin: 'Combined capabilities', skill: 'Task methods', mcp: 'External tools' },
    builtin: 'Built in', registered: 'Registered in this session', disabled: 'Off',
    unavailable: 'Unregistered in this session',
    browser: 'Browser Control', web: 'The assistant can use the built-in browser, a shared Chrome tab, or a task tab after approval.',
    drawing: 'An offline drawing extension for .drawio files. The assistant can create diagrams and, with approval, read or edit the open canvas.',
    computer: 'Computer use', control: 'Allow the assistant to operate Windows apps after your confirmation.',
    computerWindows: 'Available on Windows', computerLoadFailed: 'Could not load computer use settings.', computerSaveFailed: 'Could not save computer use settings.',
    subagent: 'Subagent', subagentSettings: 'Configure limits and the model for read-only subtasks.',
    webTools: 'Web search and fetch', webSettings: 'Configure services for web searches and page content.',
    agentLoop: 'Agent loop', agentLoopSettings: 'Set the maximum number of tool calls that can run in parallel per step.',
    shell: 'Shell', shellSettings: 'Set time and output limits for the assistant’s commands.',
    workspace: 'Workspace tools', fileTools: 'Read and search files in the selected folder with official DeepSeek Harness tools. Writes, edits and commands follow the session permission mode.',
    interactive: 'Interactive questions', questions: 'When the assistant needs details, choose an answer or add a note to continue in the chat.',
    checklist: 'Task checklist', tasks: 'The assistant can create a checklist and update the status of each task as it works.',
    localSkills: 'Local skill discovery', discovery: 'Use official DSH components to discover user and workspace skills and give the assistant access to them.',
    scheduler: 'Scheduled tasks', scheduleTools: 'Create, inspect or change scheduled tasks from a conversation.',
    goal: 'Goal mode', goalTools: 'Manage and continue the objective for a Standard conversation.',
    jobs: 'Background jobs', jobTools: 'List workspace command jobs and inspect their output and status.',
    terminal: 'Assistant terminal', terminalTools: 'The assistant can use its own persistent terminal in the working folder. View or take over the terminal in the right panel.',
    present: 'File delivery', prepareFiles: 'Present workspace files for previewing and saving from the conversation.',
    discovered: 'Discovered on this device', packages: 'Official components',
    configure: 'Connect a model to manage tools', answer: 'Return to chat to answer', approve: 'Return to chat to review an action',
    busy: 'Wait for the current run to finish before editing plugins.', env: 'The launch environment manages switches for this model.', applying: 'Connecting…',
    more: 'Other registered tools',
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
  names: readonly string[]; tone: PluginTone; Icon: typeof PuzzlePieceIcon;
  toggle?: ToggleKey; packages?: readonly string[]; setting?: SettingsTarget;
};

export function Catalog({ model, state, waiting, showBuiltins, reference, computer, onReturn, onToggle, onSettings }: {
  model: ModelInfo; state: Snapshot; waiting: boolean;
  showBuiltins: boolean;
  computer: ComputerSettingsControl;
  reference?: Reference;
  onReturn(): void; onToggle(key: ToggleKey): void; onSettings(target: SettingsTarget): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const [category, setCategory] = useState<Category>(reference?.kind === 'skill' ? 'skill' : 'plugin');
  const [query, setQuery] = useState(reference?.label ?? '');
  const [selectedId, setSelectedId] = useState<string | undefined>(reference?.kind === 'skill' ? reference.id : undefined);
  const applying = waiting || state.status === Status.Starting;
  const active = !!state.runId;
  const runtimeLocked = !model.model || applying || active;
  const note = !model.model ? t.configure : applying ? t.applying : active ? t.busy : model.fromEnv ? t.env : '';
  const registered = new Set(state.registeredTools ?? []);
  const settingCards: Card[] = [
    { id: 'subagent', source: 'harness', names: ['subagent'], title: t.subagent, description: t.subagentSettings,
      Icon: Squares2X2Icon, tone: 'violet', setting: 'subagent' },
    { id: 'web-search', source: 'harness', names: ['web_search', 'web_fetch'], title: t.webTools, description: t.webSettings,
      Icon: GlobeAltIcon, tone: 'violet', setting: 'web-search' },
    { id: 'agent-loop', source: 'harness', names: [], title: t.agentLoop, description: t.agentLoopSettings,
      Icon: ArrowPathRoundedSquareIcon, tone: 'violet', setting: 'agent-loop' },
    { id: 'terminal', source: 'harness', names: ['pwsh', 'bash'], title: t.shell, description: t.shellSettings,
      Icon: CommandLineIcon, tone: 'violet', setting: 'terminal' },
    { id: 'computer', source: 'harness', names: ['cua'], title: t.computer, description: t.control,
      Icon: ComputerDesktopIcon, tone: 'rose', setting: 'computer',
      packages: ['@deepseek-ai/dsh-computer-use', '@deepseek-ai/dsh-cua', '@deepseek-ai/dsh-cua-windows'] },
  ];
  const cards: Card[] = [
    {
      id: BundledExtensionFolder.AskUserQuestion, source: 'harness', names: ['ask_user_question'], title: t.interactive, description: t.questions,
      Icon: ChatBubbleLeftRightIcon, tone: 'violet', toggle: 'askEnabled',
    },
    {
      id: BundledExtensionFolder.TaskChecklist, source: 'harness', names: ['todo_write'], title: t.checklist, description: t.tasks,
      Icon: ClipboardDocumentListIcon, tone: 'emerald', toggle: 'todoEnabled',
    },
    {
      id: 'local-skills', source: 'harness', names: ['skill', 'read_skill_file'], title: t.localSkills, description: t.discovery,
      Icon: SparklesIcon, tone: 'amber', packages: ['@deepseek-ai/dsh-skill', '@deepseek-ai/dsh-skill-filesystem', '@deepseek-ai/dsh-tool-skill'],
    },
    {
      id: 'browser-control', source: 'desktop', names: ['browser'],
      title: t.browser, description: t.web, Icon: GlobeAltIcon, tone: 'sky', toggle: 'browserEnabled',
    },
    {
      id: BundledExtensionFolder.Drawio, source: 'desktop', names: ['create_diagram', 'read_diagram', 'update_diagram'],
      title: 'Draw.io', description: t.drawing, Icon: DrawioIcon, tone: 'amber', toggle: 'drawEnabled',
    },
    {
      id: 'workspace', source: 'harness', names: ['read', 'read_image', 'glob', 'grep', 'write', 'edit', 'apply_patch', 'pwsh', 'bash'],
      title: t.workspace, description: t.fileTools, Icon: FolderOpenIcon, tone: 'slate',
      packages: ['@deepseek-ai/dsh-tool-fs', '@deepseek-ai/dsh-tool-fs-search', '@deepseek-ai/dsh-tool-pwsh', '@deepseek-ai/dsh-tool-bash'],
    },
    {
      id: 'schedule', source: 'harness', names: ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'],
      title: t.scheduler, description: t.scheduleTools, Icon: CalendarDaysIcon, tone: 'sky',
      packages: ['@deepseek-ai/dsh-schedule', '@deepseek-ai/dsh-tool-schedule'],
    },
    {
      id: 'goal', source: 'harness', names: ['create_goal', 'get_goal', 'update_goal'],
      title: t.goal, description: t.goalTools, Icon: FlagIcon, tone: 'violet',
      packages: ['@deepseek-ai/dsh-goal', '@deepseek-ai/dsh-goal-round-driver', '@deepseek-ai/dsh-tool-goal'],
    },
    {
      id: 'agent-terminal', source: 'harness', names: [
        'terminal_open', 'terminal_send', 'terminal_read', 'terminal_signal', 'terminal_list', 'terminal_close',
      ],
      title: t.terminal, description: t.terminalTools, Icon: CommandLineIcon, tone: 'slate',
      packages: ['@deepseek-ai/dsh-api-terminal-controller', '@deepseek-ai/dsh-terminal-panel', '@deepseek-ai/dsh-tool-terminal'],
    },
    {
      id: 'jobs', source: 'harness', names: ['job_list', 'job_output', 'job_kill'],
      title: t.jobs, description: t.jobTools, Icon: BoltIcon, tone: 'amber',
      packages: ['@deepseek-ai/dsh-jobs-local', '@deepseek-ai/dsh-tool-jobs'],
    },
    {
      id: 'present', source: 'harness', names: ['present'],
      title: t.present, description: t.prepareFiles, Icon: DocumentDuplicateIcon, tone: 'emerald',
      packages: ['@deepseek-ai/dsh-tool-present', '@deepseek-ai/dsh-deliverable-file-references'],
    },
  ];
  const sourceLabel = (card: Card) => card.source === 'harness' ? 'DeepSeek Harness' : PRODUCT_NAME;
  const tokens = query.toLowerCase().trim().split(/\s+/);
  const matches = (fields: string[]) => {
    const index = fields.join(' ').toLowerCase();
    return tokens.every(token => index.includes(token));
  };
  const allCards = [...settingCards, ...cards.toSorted((a, b) =>
    Number(!a.toggle) - Number(!b.toggle) || collator.compare(a.title, b.title) || collator.compare(a.id, b.id))];
  const visible = allCards.filter(card => matches([card.title, card.id, card.description, sourceLabel(card), ...card.names,
    ...(card.packages ?? []), card.id === 'computer' ? '电脑操控 computer control' : '']));
  const drawioMcp = category === 'mcp' ? visible.find(card => card.id === BundledExtensionFolder.Drawio) : undefined;
  const discovered = state.discoveredSkills ?? [];
  const visibleSkills = discovered.filter(skill => matches([skill.name, skill.description]))
    .sort((a, b) => collator.compare(a.name, b.name));
  const selected = category !== 'skill' ? allCards.find(card => card.id === selectedId) : undefined;
  const selectedSkill = category === 'skill' ? discovered.find(skill => skill.name === selectedId) : undefined;
  const extra = [...registered].filter(name => !allCards.some(card => card.names.includes(name)))
    .filter(name => tokens.every(token => name.toLowerCase().includes(token))).sort(collator.compare);
  const pending = active && (state.approval || state.question);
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
                data-tone={tone} aria-pressed={category === key} title={t.tabHints[key]}
                onClick={() => { setSelectedId(undefined); setCategory(key); }}>
                <Icon aria-hidden="true" />{t[key]}
              </button>)}
            </nav>
          </div>
        </div>
        <div className="plugin-hub-body">
          {pending ? <div className="plugin-hub-note" role="status">
            <button type="button" id={state.approval ? 'return-to-approval' : 'return-to-question'} className="plugin-hub-action"
              data-primary="true" onClick={onReturn}>{state.approval ? t.approve : t.answer}</button>
          </div> : note && <div className="plugin-hub-note" role="status">
            {model.model ? note : <button type="button" className="plugin-hub-action" onClick={() => onSettings('model')}>{note}</button>}
          </div>}
          <ExtensionManager state={state} locked={applying || active} category={category} searchQuery={query}
            hasBuiltinMatches={!!drawioMcp || category === 'plugin' && (visible.length > 0 || extra.length > 0) ||
              category === 'skill' && visibleSkills.length > 0}
            builtinMcp={drawioMcp ? [{ id: drawioMcp.id, name: drawioMcp.title, enabled: !!model.drawEnabled }] : []}
            renderBuiltinMcp={probeButton => drawioMcp &&
              <PluginGroup title={t.builtin} count={1} searching={!!query.trim()}>
                <div className="plugin-hub-grid">
                  <PluginCard id={drawioMcp.id} source={drawioMcp.source} registered={registered.has('create_diagram')}
                    title={drawioMcp.title} description={drawioMcp.description} icon={<DrawioIcon aria-hidden="true" />}
                    tone={drawioMcp.tone} onOpen={() => setSelectedId(drawioMcp.id)} actions={<>{probeButton(drawioMcp.id)}
                      <PluginState label={drawioMcp.title} checked={!!model.drawEnabled} disabled={runtimeLocked}
                        locked={model.fromEnv} onToggle={() => onToggle('drawEnabled')} />
                    </>} />
                </div>
              </PluginGroup>} />
          {category === 'plugin' && visible.length > 0 &&
            <PluginGroup title={t.builtin} count={visible.length} collapsible defaultExpanded={showBuiltins} searching={!!query.trim()}>
              {computer.failure && visible.some(card => card.id === 'computer') && <div className="plugin-hub-note" role="alert">
                {computer.failure === 'load' ? t.computerLoadFailed : t.computerSaveFailed}
              </div>}
              <div className="plugin-hub-grid">
                {visible.map(card => {
                  const { id, source, title, description, Icon, tone, toggle, setting } = card;
                  const loaded = id === 'local-skills' ? state.discoveredSkills !== undefined : id === 'agent-loop'
                    ? !!state.sessionId && !applying : card.names.some(name => registered.has(name));
                  const computerStatus = !computer.supported ? t.computerWindows : applying || computer.saving ? t.applying
                    : loaded ? t.registered : computer.enabled ? t.unavailable : t.disabled;
                  const configured = toggle ? !!model[toggle] : loaded;
                  const status = applying ? t.applying : loaded ? t.registered : !toggle || configured ? t.unavailable : t.disabled;
                  return <PluginCard key={id} id={id} source={source} registered={loaded} title={title}
                    description={description} icon={<Icon aria-hidden="true" />} tone={tone} onOpen={() => setSelectedId(id)}
                    actions={setting ? <>
                      <PluginConfigureButton name={title} onOpen={() => onSettings(setting)} />
                      {id === 'computer' && <PluginState label={title + ' · ' + computerStatus} checked={computer.enabled === true}
                        busy={computer.saving} disabled={applying || active || computer.saving || computer.enabled === undefined}
                        onToggle={computer.supported ? () => void computer.update(!computer.enabled) : undefined} />}
                    </> : <PluginState label={title + ' · ' + status} checked={configured} disabled={toggle === 'browserEnabled' ? applying || active : runtimeLocked}
                      locked={!toggle || model.fromEnv} onToggle={toggle ? () => onToggle(toggle) : undefined} />} />;
                })}
              </div>
          </PluginGroup>}
          {category === 'skill' && [true, false].map(bundled => {
            const skills = visibleSkills.filter(skill => !!skill.bundled === bundled);
            return skills.length > 0 && <PluginGroup key={String(bundled)} title={bundled ? t.builtin : t.discovered}
              count={skills.length} searching={!!query.trim()}>
              <div className="plugin-hub-grid">
                {skills.map(skill => <PluginCard key={skill.name} id={(bundled ? 'bundled-skill-' : 'local-skill-') + skill.name}
                  source={bundled ? 'desktop' : 'local'} title={skill.name} description={skill.description}
                  icon={<SparklesIcon aria-hidden="true" />} tone="amber" registered={registered.has('skill')}
                  onOpen={() => setSelectedId(skill.name)} />)}
              </div>
            </PluginGroup>;
          })}
          {category === 'plugin' && extra.length > 0 && <details className="plugin-hub-extra">
            <summary>{t.more}</summary>
            <ul className="plugin-hub-tool-list">{extra.map(name => <li key={name}><code>{name}</code></li>)}</ul>
          </details>}
        </div>
      </div>
    </div>
    {selected && <PluginDetail title={selected.title} icon={<selected.Icon aria-hidden="true" />} tone={selected.tone}
      folderId={Object.values(BundledExtensionFolder).find(id => id === selected.id)}
      onClose={() => setSelectedId(undefined)}>
      <StaticMarkdown className="plugin-hub-detail-description" text={selected.description} />
      {selected.packages && <div className="extension-tools">
        <h3>{t.packages}</h3>
        <ul>{selected.packages.map(name => <li key={name}><code>{name}</code></li>)}</ul>
      </div>}
    </PluginDetail>}
    {selectedSkill && <PluginDetail title={selectedSkill.name} icon={<SparklesIcon aria-hidden="true" />} tone="amber"
      onClose={() => setSelectedId(undefined)}>
      <StaticMarkdown className="plugin-hub-detail-description" text={selectedSkill.description} />
    </PluginDetail>}
  </main>;
}
