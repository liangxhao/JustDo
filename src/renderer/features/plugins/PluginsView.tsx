import {
  ArrowPathRoundedSquareIcon, CircleStackIcon, CommandLineIcon, ComputerDesktopIcon, GlobeAltIcon, MagnifyingGlassIcon,
  PuzzlePieceIcon, SparklesIcon, Squares2X2Icon,
} from '@heroicons/react/24/outline';
import { type ReactNode, useEffect, useState } from 'react';

import { type DiscoveredSkill, Status, type ModelInfo } from '@shared/protocol.js';
import type { PluginCatalogEntry } from '@shared/plugins/catalog.js';
import { hasWebProvider } from '@shared/plugins/web-search.js';
import { i18nService } from '@/services/i18n';
import { ExtensionManager } from '@/features/plugins/extensions/ExtensionsManager';
import { BuiltinPluginSettingsDialog, type BuiltinPluginSettingsId } from '@/features/plugins/settings/BuiltinPluginSettingsDialog';
import type { ComputerSettingsControl } from '@/features/plugins/settings/useComputerSettings';
import type { WebSearchSettingsControl } from '@/features/plugins/settings/useWebSearchSettings';
import { SkillCard, SkillDetail } from '@/features/plugins/skills/skill-presentation';
import { PluginCard, PluginConfigureButton, PluginDetail, PluginGroup, PluginState } from '@/features/plugins/shared/plugin-hub';
import { StaticMarkdown } from '@/features/cowork/components/chat/markdown';
import { AppIcon } from '@/shared/components/app-icon';
import type { Reference } from '@/features/cowork/components/composer/references';

const copy = {
  zh: {
    title: '插件', overview: '管理已安装的扩展、技能和 MCP 服务。', categories: '插件类型',
    plugin: '扩展', skill: '技能', mcp: 'MCP', search: { plugin: '搜索扩展', skill: '搜索技能', mcp: '搜索 MCP 服务' },
    builtin: '系统内置', registered: '已加载', disabled: '已关闭', unavailable: '当前不可用',
    requiresWindows: '仅在 Windows 可用',
    computerLoadFailed: '无法读取自动电脑操作设置。', computerSaveFailed: '无法保存自动电脑操作设置。',
    needsWorkspace: '选择工作目录后可用。',
    discovered: '本机发现', configure: '先连接模型以加载 Harness 插件目录',
    answer: '正在等待你的回答，返回对话', approve: '有操作等待你确认，返回对话',
    busy: '执行结束后可调整插件。', applying: '正在连接…', failed: '无法读取 Harness 插件目录。',
    changeFailed: '插件设置未保存。',
  },
  en: {
    title: 'Plugins', overview: 'Manage installed extensions, skills, and MCP servers.', categories: 'Plugin type',
    plugin: 'Extensions', skill: 'Skills', mcp: 'MCP', search: { plugin: 'Search extensions', skill: 'Search skills', mcp: 'Search MCP servers' },
    builtin: 'Built in', registered: 'Loaded', disabled: 'Off', unavailable: 'Currently unavailable',
    requiresWindows: 'Available on Windows',
    computerLoadFailed: 'Could not load computer use settings.', computerSaveFailed: 'Could not save computer use settings.',
    needsWorkspace: 'Available after selecting a working folder.',
    discovered: 'Discovered on this device', configure: 'Connect a model to load the Harness plugin catalog',
    answer: 'Return to chat to answer', approve: 'Return to chat to review an action',
    busy: 'Wait for the current run to finish before editing plugins.', applying: 'Connecting…', failed: 'Could not load the Harness plugin catalog.',
    changeFailed: 'Could not save the plugin setting.',
  },
};

const categories = [
  { key: 'plugin', Icon: PuzzlePieceIcon, tone: 'violet' },
  { key: 'skill', Icon: SparklesIcon, tone: 'amber' },
  { key: 'mcp', Icon: CircleStackIcon, tone: 'sky' },
] as const;

const builtinSettings = [
  { id: 'subagent', Icon: Squares2X2Icon,
    zh: ['子智能体', '配置只读子任务的运行限制和模型。'], en: ['Subagent', 'Configure limits and the model for read-only subtasks.'] },
  { id: 'web-search', Icon: GlobeAltIcon,
    zh: ['网页搜索与获取', '为助手配置网页搜索和网页正文获取服务。'], en: ['Web search and fetch', 'Configure services for web searches and page content.'] },
  { id: 'agent-loop', Icon: ArrowPathRoundedSquareIcon,
    zh: ['Agent 循环', '设置每一步最多可并行运行多少个工具调用。'], en: ['Agent loop', 'Set the maximum number of tool calls that can run in parallel per step.'] },
  { id: 'terminal', Icon: CommandLineIcon,
    zh: ['终端', '设置助手执行命令的时间和输出上限。'], en: ['Shell', 'Set time and output limits for the assistant’s commands.'] },
  { id: 'computer', Icon: ComputerDesktopIcon,
    zh: ['自动电脑操作', '允许助手在你确认后操作 Windows 应用程序。'], en: ['Computer use', 'Allow the assistant to operate Windows apps after your confirmation.'] },
] as const;

function managedSettingId(entry: PluginCatalogEntry) {
  if (entry.entryId === 'computer' && entry.moduleName === 'cordis:@deepseek-ai/dsh-computer-use') return 'computer';
  if (entry.entryId === 'subagent' && entry.moduleName === 'cordis:@deepseek-ai/dsh-subagent') return 'subagent';
}

type Category = typeof categories[number]['key'];
type PluginSelection = { kind: 'entry'; id: PluginCatalogEntry['entryId'] }
  | { kind: 'setting'; id: typeof builtinSettings[number]['id'] }
  | { kind: 'configuration'; id: BuiltinPluginSettingsId }
  | { kind: 'skill'; id: string };
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function catalogId(entryId: string) {
  return entryId.split(':').at(-1) ?? entryId;
}

export function Catalog({ model, state, waiting, showBuiltins, computer, webSearch, reference, onReturn, onModelSettings }: {
  model: ModelInfo; state: Snapshot; waiting: boolean;
  showBuiltins: boolean; computer: ComputerSettingsControl; webSearch: WebSearchSettingsControl;
  reference?: Reference;
  onReturn(): void; onModelSettings(): void;
}) {
  const language = i18nService.getLanguage();
  const t = copy[language];
  const [category, setCategory] = useState<Category>(reference?.kind === 'skill' ? 'skill' : 'plugin');
  const [query, setQuery] = useState(reference?.label ?? '');
  const [selection, select] = useState<PluginSelection | undefined>(reference?.kind === 'skill' ? { kind: 'skill', id: reference.id } : undefined);
  const [catalog, setCatalog] = useState<PluginCatalogEntry[]>([]);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<'failed' | 'changeFailed'>();
  const applying = waiting || state.status === Status.Starting;
  const active = !!state.runId;
  const changing = editing || computer.saving || webSearch.saving;
  const busy = applying || active || changing;

  useEffect(() => {
    if (applying || !state.sessionId) return;
    let current = true;
    void window.harness.pluginCatalog({ type: 'list' }).then(entries => {
      if (!current) return;
      setCatalog(entries);
      setError(error => error === 'failed' ? undefined : error);
    }, () => { if (current) setError('failed'); });
    return () => { current = false; };
  }, [applying, state.sessionId]);

  async function change(action: () => Promise<unknown>, close = false) {
    setError(undefined);
    setEditing(true);
    try {
      await action();
      if (close) select(undefined);
    } catch {
      setError('changeFailed');
    } finally {
      setEditing(false);
    }
  }

  const note = !model.model ? t.configure : applying ? t.applying : active ? t.busy : '';
  const term = query.toLowerCase().trim();
  const tokens = term.split(/\s+/);
  const matches = (...fields: string[]) => {
    const index = fields.join(' ').toLowerCase();
    return tokens.every(token => index.includes(token));
  };
  const localize = (value: string | { readonly en: string; readonly [key: string]: string } | undefined) =>
    typeof value === 'string' ? value : value?.[language] ?? value?.en ?? '';
  const rows = catalog.map(entry => {
    const id = catalogId(entry.entryId);
    const app = state.apps?.find(candidate => candidate.id === id);
    const name = localize(entry.meta?.title) || entry.moduleName.replace(/^cordis:/, '');
    const description = [localize(entry.meta?.description), entry.needsWorkspace ? t.needsWorkspace : ''].filter(Boolean).join(' ');
    return { entry, id, app, name, description };
  });
  const settings = builtinSettings.map(({ id, Icon, [language]: [name, description] }) => ({
    id, Icon, name, description, entry: catalog.find(entry => managedSettingId(entry) === id),
  }));
  const visibleBuiltins = category === 'plugin' ? settings.filter(({ id, name, description, entry }) =>
    matches(id, name, description, entry?.moduleName ?? '', id === 'computer' ? '电脑操控 computer control' : '')) : [];
  const visible = rows.filter(row => (category === 'plugin' || category === 'mcp' && row.entry.mcpApp) && !managedSettingId(row.entry) &&
    matches(row.id, row.name, row.description, row.entry.moduleName))
    .sort((a, b) => Number(!a.entry.editable) - Number(!b.entry.editable) || collator.compare(a.name, b.name));
  const visibleSkills = (state.discoveredSkills ?? []).filter(skill => matches(skill.name, skill.description))
    .sort((a, b) => collator.compare(a.name, b.name));
  const selected = selection?.kind === 'entry' ? rows.find(row => row.entry.entryId === selection.id) : undefined;
  const selectedSetting = selection?.kind === 'setting' ? settings.find(row => row.id === selection.id) : undefined;
  const configurationId = selection?.kind === 'configuration' ? selection.id : undefined;
  const selectedConfiguration = configurationId && settings.find(row => row.id === configurationId);
  const selectedSkill = selection?.kind === 'skill' ? state.discoveredSkills?.find(skill => skill.name === selection.id) : undefined;
  const pending = active && (state.approval || state.question);
  const computerLoaded = computer.enabled === true && catalog.some(entry => managedSettingId(entry) === 'computer' && entry.fiberPhase === 'active');
  const computerStatus = !computer.supported ? t.requiresWindows : applying || computer.saving ? t.applying
    : computerLoaded ? t.registered : computer.enabled === false ? t.disabled : t.unavailable;
  const builtinRegistered = {
    subagent: catalog.some(entry => managedSettingId(entry) === 'subagent' && entry.fiberPhase === 'active'),
    'web-search': !!state.registeredTools?.some(name => name === 'web_search' || name === 'web_fetch'),
    'agent-loop': !!state.sessionId && !applying,
    terminal: catalog.some(entry => entry.entryId === 'agent-terminal' && entry.moduleName === 'cordis:@deepseek-ai/dsh-tool-terminal' &&
      entry.fiberPhase === 'active'),
    computer: computerLoaded,
  };

  const icon = (row: typeof rows[number]) => row.app ? <AppIcon app={row.app} /> :
    row.entry.meta?.icon ? <img alt="" data-app-icon={row.id} src={row.entry.meta.icon} referrerPolicy="no-referrer" /> : <PuzzlePieceIcon aria-hidden="true" />;
  const detail = selectedSetting ? {
    name: selectedSetting.name, description: selectedSetting.description,
    icon: <selectedSetting.Icon aria-hidden="true" />, entry: selectedSetting.entry,
  } : selected && { name: selected.name, description: selected.description, icon: icon(selected), entry: selected.entry };
  const skillCard = (skill: DiscoveredSkill) => <SkillCard key={skill.name} skill={skill} registered={!!state.registeredTools?.includes('skill')}
    onOpen={() => select({ kind: 'skill', id: skill.name })} />;

  const builtinMcp = category === 'mcp' ? rows.filter(({ entry }) => entry.mcpApp).map(({ entry, id, name }) =>
    ({ id, name, enabled: entry.enabled && entry.fiberPhase === 'active' })) : [];

  function nativeState(name: string, loaded: boolean, entry?: PluginCatalogEntry, unavailable?: string) {
    const disabled = entry?.enabled === false && (entry.editable || unavailable === undefined);
    const status = applying ? t.applying : loaded ? t.registered : disabled ? t.disabled : (unavailable ?? t.unavailable);
    return <PluginState label={name + ' · ' + status} checked={entry?.editable ? entry.enabled : loaded}
      locked={!entry?.editable} disabled={busy} onToggle={entry?.editable ? () => void change(() => window.harness.pluginCatalog({
        type: 'setEnabled', entryId: entry.entryId, enabled: !entry.enabled,
      })) : undefined} />;
  }

  function configuredState({ id, name, entry }: typeof settings[number]) {
    if (id === 'computer') return <PluginState label={name + ' · ' + computerStatus} checked={computer.enabled === true}
      busy={computer.saving} disabled={busy || computer.enabled === undefined}
      locked={!computer.supported} onToggle={() => void computer.update(!computer.enabled)} />;
    if (id === 'web-search') {
      const settings = webSearch.settings;
      const enabled = settings?.enabled;
      const status = applying || webSearch.saving ? t.applying : enabled === false ? t.disabled
        : builtinRegistered[id] ? t.registered : t.unavailable;
      return <PluginState label={name + ' · ' + status} checked={enabled ?? builtinRegistered[id]}
        busy={webSearch.saving} disabled={changing || !settings || ((active || applying) && hasWebProvider(settings))}
        onToggle={() => void change(() => webSearch.save({ type: 'setEnabled', enabled: !enabled }))} />;
    }
    const unavailable = (id === 'terminal' || id === 'subagent') && !model.workspace ? t.needsWorkspace : t.unavailable;
    return nativeState(name, builtinRegistered[id], entry, unavailable);
  }

  function builtins(probeButton?: (id: string) => ReactNode) {
    const count = visibleBuiltins.length + visible.length;
    if (!count) return null;
    return <PluginGroup title={t.builtin} count={count} collapsible
      defaultExpanded={category === 'plugin' && showBuiltins} searching={!!term}>
      {computer.failure && visibleBuiltins.some(item => item.id === 'computer') && <div className="plugin-hub-note" role="alert">
        {computer.failure === 'load' ? t.computerLoadFailed : t.computerSaveFailed}
      </div>}
      <div className="plugin-hub-grid">
        {visibleBuiltins.map(row => {
          const { id, Icon, name, description } = row;
          return <PluginCard key={'setting:' + id}
            id={id} source="harness" title={name} description={description} tone="violet"
            icon={<Icon aria-hidden="true" />} registered={builtinRegistered[id]} onOpen={() => select({ kind: 'setting', id })}
            actions={<>
              {id !== 'computer' && <PluginConfigureButton name={name} onOpen={() => select({ kind: 'configuration', id })} />}
              {configuredState(row)}
            </>} />;
        })}
        {visible.map(row => {
          const { entry, id, name, description } = row;
          const loaded = entry.fiberPhase === 'active';
          return <PluginCard key={entry.entryId} id={id} source={entry.moduleName.startsWith('cordis:@deepseek-ai/') ||
            entry.moduleName.startsWith('@deepseek-ai/') ? 'harness' : 'desktop'} registered={loaded} title={name}
            description={description} icon={icon(row)} tone="violet" onOpen={() => select({ kind: 'entry', id: entry.entryId })}
            actions={<>{probeButton?.(id)}{nativeState(name, loaded, entry)}</>} />;
        })}
      </div>
    </PluginGroup>;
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
                data-tone={tone} aria-pressed={category === key} onClick={() => { select(undefined); setCategory(key); }}>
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
            {model.model ? note : <button type="button" className="plugin-hub-action" onClick={onModelSettings}>{note}</button>}
          </div>}
          {error && !(selectedSkill && error === 'changeFailed') && <div className="plugin-hub-note" role="alert">{t[error]}</div>}
          <ExtensionManager state={state} locked={busy} category={category} searchQuery={query}
            hasBuiltinMatches={visibleBuiltins.length > 0 || visible.length > 0 ||
              category === 'skill' && visibleSkills.some(skill => !skill.managedId)}
            builtinMcp={builtinMcp} renderBuiltinMcp={category === 'mcp' ? builtins : undefined} />
          {category === 'plugin' && builtins()}
          {category === 'skill' && [
            { title: t.builtin, skills: visibleSkills.filter(skill => skill.bundled), collapsible: true },
            { title: t.discovered, skills: visibleSkills.filter(skill => !skill.bundled && !skill.managedId), collapsible: false },
          ].map(({ title, skills, collapsible }) => skills.length > 0 && <PluginGroup key={title} title={title}
            count={skills.length} collapsible={collapsible} defaultExpanded={!collapsible} searching={!!term}>
            <div className="plugin-hub-grid">
              {skills.map(skillCard)}
            </div>
          </PluginGroup>)}
        </div>
      </div>
    </div>
    {detail && <PluginDetail title={detail.name} icon={detail.icon} tone="violet"
      folderId={detail.entry?.hasFolder ? detail.entry.entryId : undefined} onClose={() => select(undefined)}>
      <StaticMarkdown className="plugin-hub-detail-description" text={detail.description} />
    </PluginDetail>}
    {configurationId && selectedConfiguration && <BuiltinPluginSettingsDialog key={configurationId} id={configurationId}
      title={selectedConfiguration.name} icon={<selectedConfiguration.Icon aria-hidden="true" />}
      busy={busy} model={model} webSearch={webSearch}
      onClose={() => select(undefined)} />}
    {selectedSkill && <SkillDetail skill={selectedSkill} disabled={busy} saving={editing}
      feedback={error === 'changeFailed' && <p role="alert">{t.changeFailed}</p>}
      onClose={() => { if (!editing) select(undefined); }}
      onChange={input => void change(() => window.harness.install(input), input.type === 'remove')} />}
  </main>;
}
