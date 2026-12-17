import {
  AcademicCapIcon, ArrowPathIcon, ArrowsRightLeftIcon, ArrowUpTrayIcon, ClockIcon, DocumentIcon,
  ExclamationCircleIcon, FolderIcon, LinkIcon, PuzzlePieceIcon, TrashIcon,
} from '@heroicons/react/24/outline';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Status, type DiscoveredSkill, type ExtensionChange, type ExtensionInfo, type McpProbe } from '@shared/protocol.js';
import { i18nService } from '@/services/i18n';
import { StaticMarkdown } from '@/features/cowork/components/chat/markdown';
import { ExtensionConfigurationDialog } from './ExtensionConfigurationDialog';
import { McpConnectionForm } from '@/features/plugins/mcp/mcp-connection-form';
import { McpBulkProbeDialog, McpProbeDialog, type McpProbeTarget } from '@/features/plugins/mcp/mcp-probe-dialogs';
import { TransferDialog, type McpEndpoint } from '@/features/plugins/mcp/mcp-transfer';
import { SkillCard, SkillDetail } from '@/features/plugins/skills/skill-presentation';
import { PluginConfigureButton, PluginDetail, PluginGroup, PluginState } from '@/features/plugins/shared/plugin-hub';
import { AppIcon } from '@/shared/components/app-icon';
import './extensions.css';

const copy = {
  zh: {
    authorize: '在浏览器授权并保存', revoke: '撤销授权', forget: '清除本机授权',
    authenticating: '请在系统浏览器中完成授权，2 分钟后超时。', cancelAuth: '取消授权',
    authFailed: '未完成授权。请核对资源地址、授权服务器、客户端 ID、回调地址和 S256 支持。',
    revokeFailed: '未确认撤销，本机连接仍保留。请到授权服务检查，或移除本机连接。',
    missing: '需要授权', removeLocal: '仅删除本机连接和凭据。要撤销服务端授权，请先撤销授权或访问授权服务器。',
    disconnect: '清除本机令牌并停用连接？服务未声明撤销地址，请另行在授权服务中撤销。',
    revokeConfirm: '向授权服务器撤销令牌并停用连接？重新使用需要再次授权。',
    folder: '选择文件夹', file: '选择文件',
    extensionFolderHint: '包含 package.json 的扩展目录', skillFolderHint: '包含 SKILL.md 的技能目录',
    extensionFileHint: '自包含的 .mjs 扩展文件', skillFileHint: 'SKILL.md 技能文件',
    extensionSourceHint: '选择要导入的扩展来源。请仅选择可信来源的扩展。',
    skillSourceHint: '选择要导入的技能来源。',
    title: '用户安装', add: '导入扩展', skill: '导入技能', mcp: '+ 自定义', createMcp: '新建 MCP 服务', cancel: '取消',
    edit: '编辑 MCP 服务', all: '全部类型', search: '搜索名称、描述或地址', none: '没有找到匹配的插件',
    pluginType: '插件', skillType: '技能', reconnect: '重新连接',
    save: '保存', active: '启用', update: '更新', remove: '移除',
    empty: { all: '尚无安装项目。', plugin: '尚未导入扩展', skill: '尚未导入技能', mcp: '尚未添加自定义 MCP 服务' },
    turnOff: '停用', details: '查看详情', version: '版本', components: '组合包组件', included: '随组合包加载',
    tools: '可用工具', test: '测试 MCP 服务', testSaved: '测试已保存的配置', testShort: '测试', testing: '测试中',
    testPass: '可用', testFailed: '不可用', testAll: '全部测试',
    probeDisabled: '服务已停用', testTools: (count: number) => `${count} 个工具`,
    transfer: '导入 / 导出',
    confirm: '确认从本机移除此扩展？', failed: '操作失败，请检查文件、服务地址或是否已安装同名项目。',
    unavailable: '加载失败，请检查扩展或服务连接。', enabled: '已加载', disabled: '已停用', waiting: '等待连接',
    readOnly: '此项由 Harness 配置管理，无法在这里编辑。', builtinSkills: '系统内置技能', discoveredSkills: '本机发现的技能',
  },
  en: {
    authorize: 'Authorize in browser and save', revoke: 'Revoke access', forget: 'Clear local authorization',
    authenticating: 'Finish authorization in your browser within two minutes.', cancelAuth: 'Cancel authorization',
    authFailed: 'Authorization did not complete. Check the resource, issuer, client ID, callback URL and S256 support.',
    revokeFailed: 'Revocation was not confirmed. Check your account at the provider or remove the local connection.',
    missing: 'Authorization required', removeLocal: 'This removes only the local connection and credentials. To revoke server access, revoke first or visit the authorization server.',
    disconnect: 'Clear local tokens and disable the connection? No revocation endpoint was advertised. Revoke access at your provider separately.',
    revokeConfirm: 'Revoke tokens and disable this connection? A new authorization will be required.',
    folder: 'Choose folder', file: 'Choose file',
    extensionFolderHint: 'Extension folder containing package.json', skillFolderHint: 'Skill folder containing SKILL.md',
    extensionFileHint: 'Self-contained .mjs extension', skillFileHint: 'SKILL.md skill file',
    extensionSourceHint: 'Choose the source for the extension. Import only from sources you trust.',
    skillSourceHint: 'Choose the source for the skill.',
    title: 'User installed', add: 'Import extension', skill: 'Import skill', mcp: '+ Custom', createMcp: 'New MCP server', cancel: 'Cancel',
    edit: 'Edit MCP server', all: 'All types', search: 'Search names, descriptions or URLs',
    none: 'No matching plugins', pluginType: 'Extensions', skillType: 'Skills', reconnect: 'Reconnect',
    save: 'Save', active: 'Enable', update: 'Update', remove: 'Remove',
    empty: { all: 'Nothing installed yet.', plugin: 'No extensions imported', skill: 'No imported skills', mcp: 'No custom MCP servers added' },
    turnOff: 'Disable', details: 'View details', version: 'Version', components: 'Bundle components', included: 'Enabled in bundle',
    tools: 'Available tools', test: 'Test MCP server', testSaved: 'Test saved configuration', testShort: 'Test', testing: 'Testing',
    testPass: 'Available', testFailed: 'Unavailable', testAll: 'Test All',
    probeDisabled: 'Server is disabled', testTools: (count: number) => `${count} tools`,
    transfer: 'Import / Export',
    confirm: 'Remove this extension from this device?', failed: 'Check the file, server URL or duplicate name.',
    unavailable: 'Load failed. Check this extension or server.', enabled: 'Loaded', disabled: 'Disabled', waiting: 'Waiting for connection',
    readOnly: 'This item is managed by its Harness configuration.', builtinSkills: 'Built-in skills', discoveredSkills: 'Discovered skills',
  },
};

type Kind = ExtensionInfo['kind'];
type ImportKind = Exclude<Kind, 'mcp'>;
export type BuiltinMcpProbeTarget = Pick<ExtensionInfo, 'id' | 'name' | 'enabled'>;
type ProbeTarget = ExtensionInfo | BuiltinMcpProbeTarget;
type Overlay = { kind: 'connection'; id?: string; draft?: McpEndpoint } | { kind: 'details'; id: string } | { kind: 'transfer' }
  | { kind: 'skill'; name: string; managedId?: string }
  | { kind: 'configuration'; id: string; revision: string }
  | { kind: 'import'; source: ImportKind } | { kind: 'bulk'; servers: ProbeTarget[] };

const artwork = {
  plugin: { Icon: PuzzlePieceIcon, tone: 'violet' },
  skill: { Icon: AcademicCapIcon, tone: 'amber' },
  mcp: { Icon: LinkIcon, tone: 'sky' },
} as const;
const nameOrder = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

export function ExtensionManager({ state, locked, category, searchQuery, hasBuiltinMatches,
  builtinMcp = [], renderBuiltinMcp }: {
  state: Snapshot; locked: boolean; category?: Kind; searchQuery?: string; hasBuiltinMatches?: boolean;
  builtinMcp?: BuiltinMcpProbeTarget[]; renderBuiltinMcp?: (probeButton: (id: string) => ReactNode) => ReactNode;
}) {
  const t = copy[i18nService.getLanguage()];
  const [items, setItems] = useState<ExtensionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [authorizing, authorize] = useState(false);
  const pending = useRef(false);
  const [authFailure, report] = useState<'revokeFailed' | 'authFailed'>();
  const [failed, setFailed] = useState(false);
  const [overlay, open] = useState<Overlay>();
  const [formAuth, setFormAuth] = useState('');
  const [query, search] = useState('');
  const [kindFilter, filter] = useState<Kind | ''>('');
  const [probeResults, setProbeResults] = useState<Partial<Record<string, McpProbe | 'pending'>>>({});
  const [probeDetail, setProbeDetail] = useState<McpProbeTarget>();
  const requests = useRef(new Map<string, symbol>());
  const activeBatch = useRef<symbol>();
  const [probingAll, setProbingAll] = useState(false);
  const selected = overlay && 'id' in overlay ? items.find(item => item.id === overlay.id) : undefined;
  const busy = locked || working || loading || state.status === Status.Starting;
  const currentKind = category ?? kindFilter;
  const term = (searchQuery ?? query).trim().toLowerCase();
  const visible = items.filter(item => item.kind !== 'skill' && (!currentKind || item.kind === currentKind) &&
    [item.name, item.description, item.version, ...(item.bundleComponents ?? []).flatMap(row => [row.id, row.name])]
      .join(' ').toLowerCase().includes(term))
    .sort((a, b) => nameOrder.compare(a.name, b.name) || a.id.localeCompare(b.id));
  const activeSkills = new Map((state.discoveredSkills ?? []).flatMap(skill => skill.managedId ? [[skill.managedId, skill]] : []));
  const installedSkills = items.flatMap<DiscoveredSkill>(item => item.kind === 'skill'
    ? [{ name: item.name, description: item.description, managedId: item.id, modelInvocable: activeSkills.get(item.id)?.modelInvocable }]
    : []);
  const selectedSkill = overlay?.kind === 'skill' ? (overlay.managedId ? installedSkills : state.discoveredSkills ?? [])
    .find(skill => skill.name === overlay.name && skill.managedId === overlay.managedId) : undefined;
  const tokens = term.split(/\s+/);
  const skillMatches = (skill: DiscoveredSkill) => {
    const label = (skill.name + ' ' + skill.description).toLowerCase();
    return tokens.every(token => label.includes(token));
  };
  const importedSkills = !currentKind || currentKind === 'skill' ? installedSkills.filter(skillMatches)
    .sort((a, b) => nameOrder.compare(a.name, b.name)) : [];
  const settingsSkills = !category && (!currentKind || currentKind === 'skill') ? (state.discoveredSkills ?? [])
    .filter(skill => !skill.managedId && skillMatches(skill)).sort((a, b) => nameOrder.compare(a.name, b.name)) : [];
  const skillCard = (skill: DiscoveredSkill) => <SkillCard key={skill.managedId ?? skill.name} skill={skill}
    registered={!!state.registeredTools?.includes('skill') && (!skill.managedId || activeSkills.has(skill.managedId))}
    onOpen={() => { clearFeedback(); open({ kind: 'skill', name: skill.name, managedId: skill.managedId }); }} />;

  useEffect(() => {
    let mounted = true;
    const outstanding = requests.current;
    void window.harness.extensions().then(list => {
      if (mounted) setItems(list);
    }, () => {
      if (mounted) setFailed(true);
    }).finally(() => { if (mounted) setLoading(false); });
    return () => {
      mounted = false;
      outstanding.clear();
      activeBatch.current = undefined;
      if (pending.current) void window.harness.install({ type: 'cancelAuthorization' }).catch(() => {});
    };
  }, []);
  function clearFeedback() {
    setFailed(false);
    report(undefined);
  }
  function close() {
    if (working || activeBatch.current) return;
    open(undefined);
    clearFeedback();
  }
  function connect(id?: string, draft?: McpEndpoint) {
    clearFeedback();
    setFormAuth(items.find(item => item.id === id)?.auth ?? '');
    open({ kind: 'connection', id, draft });
  }
  async function change(input: ExtensionChange) {
    if (busy) return;
    clearFeedback();
    if ('id' in input && input.id) {
      const id = input.id;
      requests.current.delete(id);
      setProbeResults(previous => {
        const remaining = { ...previous };
        delete remaining[id];
        return remaining;
      });
    }
    const oauth = input.type === 'connect' && input.auth === 'OAuth';
    pending.current = oauth;
    authorize(oauth);
    setWorking(true);
    try {
      setItems(await window.harness.install(input));
      open(undefined);
      if (input.type === 'connect' || input.type === 'import') { search(''); filter(''); }
    } catch {
      if (oauth || input.type === 'revoke') report(oauth ? 'authFailed' : 'revokeFailed');
      else {
        setFailed(true);
        if (input.type === 'configure') {
          const current = await window.harness.extensions().catch(() => undefined);
          if (current) {
            setItems(current);
            if (!current.some(item => item.id === input.id && item.configurationFields?.length)) open(undefined);
          }
        }
      }
    } finally {
      setWorking(false);
      pending.current = false;
      authorize(false);
    }
  }
  function status(item: ExtensionInfo) {
    if (item.oauth && !item.authorized) return t.missing;
    if (!item.enabled) return t.disabled;
    if (state.extensionErrors?.includes(item.id)) return t.unavailable;
    return state.registeredTools ? t.enabled : t.waiting;
  }
  function canProbe(item: ProbeTarget) {
    return item.enabled && state.status === Status.Ready &&
      (!('kind' in item) || item.kind === 'mcp' && !(item.oauth && !item.authorized));
  }
  async function probe(item: ProbeTarget, showDetail = false) {
    if (busy || !canProbe(item) || requests.current.has(item.id)) return;
    const key = Symbol();
    requests.current.set(item.id, key);
    setProbeResults(previous => ({ ...previous, [item.id]: 'pending' }));
    if (showDetail) setProbeDetail(item);
    let result: McpProbe;
    try { result = await window.harness.probeMcp(item.id); }
    catch { result = { status: 'unavailable', tools: [] }; }
    if (requests.current.get(item.id) === key) {
      requests.current.delete(item.id);
      setProbeResults(previous => ({ ...previous, [item.id]: result }));
    }
  }
  function testButton(item: ProbeTarget, compact: boolean) {
    const checked = probeResults[item.id];
    const label = compact ? t.test + ' · ' + item.name : t.testSaved;
    const result = !item.enabled ? t.probeDisabled :
      checked === 'pending' ? t.testing : checked?.status === 'ok' ? t.testPass + ' · ' + t.testTools(checked.tools.length) :
      checked ? t.testFailed : '';
    const description = result ? label + ' · ' + result : label;
    const Icon = checked === 'pending' ? ArrowPathIcon : ClockIcon;
    const waitingWithoutDialog = checked === 'pending' && probeDetail?.id !== item.id;
    return <button type="button" id={compact ? undefined : 'test-mcp'}
      className={compact ? 'plugin-hub-state probe-mcp' : 'plugin-hub-action probe-mcp-detail'}
      title={description} aria-label={description} aria-haspopup="dialog"
      data-probe={checked === 'pending' ? checked : checked?.status}
      aria-busy={checked === 'pending' || undefined} disabled={busy || compact && !!overlay || !canProbe(item) || waitingWithoutDialog}
      onClick={() => void probe(item, true)}>{compact ? <Icon aria-hidden="true" /> : checked === 'pending' ? t.testing : t.testShort}</button>;
  }

  const testable = [...items, ...builtinMcp].filter(canProbe);
  async function probeAll() {
    if (busy || overlay || activeBatch.current || requests.current.size || !testable.length) return;
    const batch = Symbol();
    activeBatch.current = batch;
    const targets = new Set(testable.map(server => server.id));
    setProbeResults(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !targets.has(id))));
    setProbingAll(true);
    open({ kind: 'bulk', servers: testable });
    try {
      for (const server of testable) {
        if (activeBatch.current !== batch) break;
        await probe(server);
      }
    } finally {
      if (activeBatch.current === batch) {
        activeBatch.current = undefined;
        setProbingAll(false);
      }
    }
  }
  const transferAction = <button type="button" id="transfer-mcp" className="plugin-hub-group-action" data-accent aria-haspopup="dialog"
    disabled={busy || !!overlay} onClick={() => { clearFeedback(); open({ kind: 'transfer' }); }}>
    <ArrowsRightLeftIcon aria-hidden="true" />{t.transfer}
  </button>;
  const showActions = !category || !term;
  const controls = (showActions || category === 'mcp') && <div className="extension-buttons">
    {showActions && (['plugin', 'skill'] as const).filter(kind => !category || category === kind).map(kind =>
      <button key={kind} type="button" id={'import-' + kind} className="plugin-hub-group-action" aria-haspopup="dialog" disabled={busy || !!overlay}
        onClick={() => { clearFeedback(); open({ kind: 'import', source: kind }); }}>
        <ArrowUpTrayIcon aria-hidden="true" />{kind === 'plugin' ? t.add : t.skill}
      </button>)}
    {(!category || category === 'mcp') && <>
      {showActions && <button type="button" id="add-mcp" className="plugin-hub-group-action" aria-haspopup="dialog" disabled={busy || !!overlay}
        onClick={() => connect()}>{t.mcp}</button>}
      {transferAction}
      {showActions && <button type="button" id="test-all-mcp" className="plugin-hub-group-action" data-accent aria-haspopup="dialog"
        disabled={busy || !!overlay || !testable.length || requests.current.size > 0} onClick={() => void probeAll()}>
        <ClockIcon aria-hidden="true" />{t.testAll}
      </button>}
    </>}
  </div>;
  const feedback = <>{failed && <p role="alert">{t.failed}</p>}{authFailure && <p role="alert">{t[authFailure]}</p>}</>;
  const localKind = selected?.kind ?? 'mcp';
  const SelectedIcon = artwork[localKind].Icon;
  const selectedApp = state.apps?.find(app => app.id === selected?.id);
  const availableTools = selectedApp?.tools.map(tool => tool.label) ?? [];
  const canRevoke = selected?.oauth && selected.authorized && !selected.readOnly;
  const canReconnect = selected?.enabled && state.extensionErrors?.includes(selected.id);
  const count = visible.length + importedSkills.length;
  const showEmpty = !loading && count === 0 && !(term && (hasBuiltinMatches || settingsSkills.length > 0));
  const showGroup = !category || !term || controls || count > 0 || showEmpty;

  return <><section className="extension-manager" aria-label={t.title}>
    {!category && controls}
    {!category && <div className="extension-filters">
      <input id="extension-query" type="search" placeholder={t.search} aria-label={t.search}
        value={query} onChange={event => search(event.target.value)} />
      <select aria-label={t.all} value={kindFilter} onChange={event => filter(event.target.value as Kind | '')}>
        <option value="">{t.all}</option><option value="plugin">{t.pluginType}</option>
        <option value="skill">{t.skillType}</option><option value="mcp">MCP</option>
      </select>
    </div>}
    {!overlay && feedback}
    {showGroup && <PluginGroup title={t.title} count={count} actions={category && controls} searching={!!category && !!term}>
      {count > 0 && <div className="plugin-hub-grid">
        {importedSkills.map(skillCard)}
        {visible.map(item => {
          const { Icon, tone } = artwork[item.kind];
          const editableMcp = item.kind === 'mcp' && !item.readOnly;
          const openLabel = editableMcp ? t.edit : t.details;
          const app = state.apps?.find(entry => entry.id === item.id);
          const revision = item.configurationRevision;
          const warning = item.oauth && !item.authorized || item.enabled && !!state.extensionErrors?.includes(item.id);
          return <article key={item.id} className="plugin-hub-card" data-extension={item.kind} data-extension-id={item.id}>
            <button type="button" className={'plugin-hub-card-opener' + (editableMcp ? ' edit-mcp' : '')}
              aria-haspopup="dialog" onClick={() => {
                if (item.kind === 'mcp') connect(item.id);
                else {
                  clearFeedback();
                  open({ kind: 'details', id: item.id });
                }
              }}
              aria-label={openLabel + ' · ' + item.name} />
            <span className="plugin-hub-art" data-tone={tone}>{item.kind === 'mcp' ?
              <AppIcon app={app ?? item} /> : <Icon aria-hidden="true" />}</span>
            <div className="plugin-hub-meta">
              <div className="plugin-hub-card-header">
                <strong className="plugin-hub-card-title" title={item.name}>{item.name}</strong>
                {warning && <ExclamationCircleIcon className="extension-warning" role="img" aria-label={status(item)} />}
                <div className="plugin-hub-card-actions">
                  {item.kind === 'plugin' && !item.readOnly && !!item.configurationFields?.length && revision &&
                    <PluginConfigureButton name={item.name} disabled={working || loading} onOpen={() => {
                      clearFeedback();
                      open({ kind: 'configuration', id: item.id, revision });
                    }} />}
                  {item.kind === 'mcp' && <>
                    {item.enabled && state.extensionErrors?.includes(item.id) &&
                    <button type="button" className="plugin-hub-state reconnect-mcp" title={t.reconnect}
                      aria-label={t.reconnect + ' · ' + item.name} disabled={busy || !!overlay}
                      onClick={() => void change({ type: 'reconnect', id: item.id })}><ArrowPathIcon aria-hidden="true" /></button>}
                    {testButton(item, true)}
                  </>}
                  <PluginState checked={item.enabled} label={(item.readOnly ? status(item) : item.enabled ? t.turnOff : t.active) + ' · ' + item.name}
                    locked={item.readOnly || !!item.oauth && !item.authorized} disabled={busy || !!overlay}
                    onToggle={() => void change({ type: 'toggle', id: item.id })} />
                </div>
              </div>
              {item.description && <p className="plugin-hub-description" title={item.description}>{item.description}</p>}
            </div>
          </article>;
        })}
      </div>}
      {showEmpty && <p className="extension-empty" role="status">{term ? t.none : t.empty[currentKind || 'all']}</p>}
    </PluginGroup>}
    {!category && [
      { title: t.builtinSkills, skills: settingsSkills.filter(skill => skill.bundled) },
      { title: t.discoveredSkills, skills: settingsSkills.filter(skill => !skill.bundled) },
    ].map(({ title, skills }) => skills.length > 0 && <PluginGroup key={title} title={title} count={skills.length} searching={!!term}>
      <div className="plugin-hub-grid">{skills.map(skillCard)}</div>
    </PluginGroup>)}
    {overlay?.kind === 'import' &&
      <PluginDetail className="extension-import" title={overlay.source === 'plugin' ? t.add : t.skill}
        icon={<ArrowUpTrayIcon aria-hidden="true" />} tone={artwork[overlay.source].tone} onClose={close}>
        <p className="plugin-hub-detail-description">
          {overlay.source === 'plugin' ? t.extensionSourceHint : t.skillSourceHint}
        </p>
        <div className="extension-import-sources">
          {[true, false].map(directory => {
            const Icon = directory ? FolderIcon : DocumentIcon;
            const name = directory ? t.folder : t.file;
            const hint = overlay.source === 'plugin'
              ? directory ? t.extensionFolderHint : t.extensionFileHint
              : directory ? t.skillFolderHint : t.skillFileHint;
            return <button key={name} type="button" id={'import-' + overlay.source + (directory ? '-dir' : '-file')}
              disabled={busy} onClick={() => {
                close();
                void change({ type: 'import', kind: overlay.source, directory });
              }}>
              <Icon aria-hidden="true" />
              <strong>{name}</strong><span>{hint}</span>
            </button>;
          })}
        </div>
      </PluginDetail>}
    {overlay?.kind === 'bulk' && <McpBulkProbeDialog servers={overlay.servers} results={probeResults}
      active={probingAll} onSelect={setProbeDetail} onClose={close} />}
    {selectedSkill && <SkillDetail skill={selectedSkill} disabled={busy} saving={working}
      feedback={feedback} onClose={close} onChange={input => void change(input)} />}
    {overlay?.kind === 'connection' &&
      <PluginDetail className="mcp-connection-dialog"
        title={selected ? selected.readOnly ? selected.name : t.edit + ' · ' + selected.name : t.createMcp}
        icon={selected ? <AppIcon app={selectedApp ?? selected} /> : <LinkIcon />} tone="sky" onClose={close} busy={working}
        management={selected && !selected.readOnly && <button type="button" className="plugin-hub-icon-button remove-extension"
          disabled={busy} aria-label={t.remove} title={t.remove} onClick={() => {
            if (window.confirm(selected.authorized ? t.removeLocal : t.confirm)) void change({ type: 'remove', id: selected.id });
          }}><TrashIcon aria-hidden="true" /></button>}
        actions={<>
          {selected && testButton(selected, false)}
          {!selected?.readOnly && <>
            <button id="cancel-mcp-form" type="button" className="plugin-hub-action" disabled={working}
              onClick={close}>{t.cancel}</button>
            <button id="connect-mcp" type="submit" form="mcp-connection-form" className="plugin-hub-action" data-primary="true"
              disabled={busy}>{formAuth === 'OAuth' ? t.authorize : t.save}</button>
          </>}
        </>}>
        {selected && <p className="extension-connection-status" role="status">{status(selected)}</p>}
        {authorizing && <aside role="status" className="mcp-auth-status">
          <span>{t.authenticating}</span><button type="button" id="cancel-mcp-auth" onClick={() => {
            void window.harness.install({ type: 'cancelAuthorization' }).catch(() => {});
          }}>{t.cancelAuth}</button>
        </aside>}
        {feedback}
        {selected?.readOnly ? <>
          <p className="plugin-hub-detail-description">{t.readOnly}</p>
          <p className="plugin-hub-detail-description"><code>{selected.description}</code></p>
        </> : <McpConnectionForm editing={selected} draft={overlay.draft} disabled={busy} onAuthChange={setFormAuth}
          submit={input => void change(input)} />}
        {!!availableTools.length && <div className="extension-tools">
          <h3>{t.tools}</h3>
          <ul>{availableTools.map(name => <li key={name}><code>{name}</code></li>)}</ul>
        </div>}
        {selected && (canRevoke || canReconnect) && <div className="extension-detail-actions">
          {canRevoke && <button type="button" className="plugin-hub-action revoke-mcp" disabled={busy}
            onClick={() => {
              if (window.confirm(selected.revocable ? t.revokeConfirm : t.disconnect)) void change({ type: 'revoke', id: selected.id });
            }}>{selected.revocable ? t.revoke : t.forget}</button>}
          {canReconnect && <button type="button" className="plugin-hub-action"
            disabled={busy} onClick={() => void change({ type: 'reconnect', id: selected.id })}>{t.reconnect}</button>}
        </div>}
      </PluginDetail>}
    {overlay?.kind === 'configuration' && !selected?.readOnly && selected?.configurationFields &&
      <ExtensionConfigurationDialog key={overlay.revision} name={selected.name} fields={selected.configurationFields}
        busy={busy} saving={working} failed={failed} onClose={close}
        onSave={changes => void change({ type: 'configure', id: selected.id, revision: overlay.revision, changes })} />}
    {overlay?.kind === 'details' && selected?.kind === 'plugin' &&
      <PluginDetail title={selected.name} icon={<SelectedIcon />} tone={artwork[selected.kind].tone} onClose={close} busy={working}
        folderId={selected.canOpenFolder ? selected.id : undefined}
        management={!selected.readOnly &&
          <button type="button" className="plugin-hub-icon-button remove-extension" disabled={busy}
            aria-label={t.remove} title={t.remove}
            onClick={() => { if (window.confirm(t.confirm)) void change({ type: 'remove', id: selected.id }); }}>
            <TrashIcon aria-hidden="true" />
          </button>}
        actions={!selected.readOnly && selected.directory && <button type="button" className="plugin-hub-action update-extension" disabled={busy}
          onClick={() => void change({ type: 'import', kind: 'plugin', id: selected.id, directory: true })}>
          <ArrowPathIcon aria-hidden="true" />{t.update}
        </button>}>
        {selected.readOnly && <p className="plugin-hub-detail-description">{t.readOnly}</p>}
        {selected.description && <StaticMarkdown className="plugin-hub-detail-description" text={selected.description} />}
        {selected.version && <p className="plugin-hub-detail-description extension-version">
          {t.version} <code>{selected.version}</code>
        </p>}
        {!!selected.bundleComponents?.length && <div className="extension-tools extension-bundle-components">
          <h3>{t.components}</h3>
          <ul>{selected.bundleComponents.map(row => <li key={row.id}>
            <code>{row.name}</code><span>{row.enabled ? t.included : t.disabled}</span>
          </li>)}</ul>
        </div>}
        {selected.bundleComponents && <p role="status" className="extension-connection-status">{status(selected)}</p>}
        {selected.enabled && state.extensionErrors?.includes(selected.id) && <p role="alert">{t.unavailable}</p>}
        {feedback}
      </PluginDetail>}
    {overlay?.kind === 'transfer' && <TransferDialog items={items} onClose={close} onImport={draft => connect(undefined, draft)} />}
  </section>{renderBuiltinMcp?.(id => {
    const target = builtinMcp.find(item => item.id === id);
    return target && testButton(target, true);
  })}
    {probeDetail && <McpProbeDialog server={probeDetail} result={probeResults[probeDetail.id]}
      onClose={() => setProbeDetail(undefined)} />}
  </>;
}
