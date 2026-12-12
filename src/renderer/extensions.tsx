import { useEffect, useState } from 'react';
import type { ExtensionChange, ExtensionInfo } from '../protocol.js';
import { i18nService } from './i18n';
import './extensions.css';

const copy = {
  zh: {
    title: '已安装的扩展', add: '安装插件', skill: '导入技能', mcp: '添加 MCP 服务', cancel: '取消',
    edit: '编辑连接', apply: '保存连接', all: '全部类型', search: '搜索名称、描述或地址', none: '没有匹配的扩展',
    pluginType: '插件', skillType: '技能', keep: '保存后仍保持停用。', reconnect: '重新连接',
    name: '服务名称', url: 'Streamable HTTP 地址', save: '连接', active: '启用', update: '更新', remove: '移除',
    empty: '选择可信的 Harness 单文件插件 (.mjs)、SKILL.md 或 MCP 服务。连接配置会在本机保存。',
    confirm: '确认从本机移除此扩展？', failed: '操作失败，请检查文件、服务地址或是否已安装同名项目。',
    unavailable: '加载失败，请检查扩展或服务连接。', enabled: '已加载', disabled: '已停用', waiting: '等待连接',
    hint: '请输入英文字母开头的名称，可包含数字、连字符和下划线。地址请勿包含密钥。',
  },
  en: {
    title: 'Installed extensions', add: 'Install plugin', skill: 'Import skill', mcp: 'Add MCP server', cancel: 'Cancel',
    edit: 'Edit connection', apply: 'Save connection', all: 'All types', search: 'Search names, descriptions or URLs',
    none: 'No matching extensions', pluginType: 'Plugins', skillType: 'Skills', keep: 'This connection will stay disabled.', reconnect: 'Reconnect',
    name: 'Server name', url: 'Streamable HTTP URL', save: 'Connect', active: 'Enable', update: 'Update', remove: 'Remove',
    empty: 'Choose a trusted single-file Harness plugin (.mjs), SKILL.md or MCP server. Settings are stored locally.',
    confirm: 'Remove this extension from this device?', failed: 'Check the file, server URL or duplicate name.',
    unavailable: 'Load failed. Check this extension or server.', enabled: 'Loaded', disabled: 'Disabled', waiting: 'Waiting for connection',
    hint: 'Start with a letter. Letters, numbers, hyphens and underscores are allowed. Keep credentials out of URLs.',
  },
};

export function ExtensionManager({ state, locked }: {state: Snapshot; locked: boolean}) {
  const t = copy[i18nService.getLanguage()];
  const [items, setItems] = useState<ExtensionInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [connecting, setConnecting] = useState<ExtensionInfo | 'new'>();
  const [query, search] = useState('');
  const [category, filter] = useState('');
  const editing = connecting === 'new' ? undefined : connecting;
  const visible = items.filter(item => (!category || item.kind === category) &&
    (item.name + ' ' + item.description).toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    let current = true;
    void window.harness.extensions().then(list => { if (current) setItems(list); }, () => setFailed(true));
    return () => { current = false; };
  }, []);
  async function change(input: ExtensionChange) {
    if (locked || busy) return;
    setFailed(false);
    setBusy(true);
    try {
      setItems(await window.harness.install(input));
      setConnecting(undefined);
      if (input.type === 'connect' || input.type === 'import') { search(''); filter(''); }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <fieldset className="extension-manager" disabled={locked || busy}>
    <legend>{t.title}</legend>
    <div className="extension-buttons">
      <button id="import-plugin" disabled={!!connecting} onClick={() => void change({ type: 'import', kind: 'plugin' })}>{t.add}</button>
      <button id="import-skill" disabled={!!connecting} onClick={() => void change({ type: 'import', kind: 'skill' })}>{t.skill}</button>
      <button id="add-mcp" onClick={() => { setFailed(false); setConnecting(connecting ? undefined : 'new'); }}>{connecting ? t.cancel : t.mcp}</button>
    </div>
    {connecting && <form onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      void change({ type: 'connect', id: editing?.id, name: String(data.get('server')), url: String(data.get('url')).trim() });
    }}>
      <label>{t.name}<input id="mcp-name" name="server" defaultValue={editing?.name} required maxLength={24} pattern="[a-zA-Z]([a-zA-Z0-9_]|-)*" /></label>
      <label>{t.url}<input id="mcp-url" type="url" defaultValue={editing?.description} name="url" required /></label>
      <button id="connect-mcp">{editing ? t.apply : t.save}</button>
      <p>{t.hint} {editing && !editing.enabled && t.keep}</p>
    </form>}
    {failed && <p role="alert">{t.failed}</p>}
    {!items.length && <p>{t.empty}</p>}
    {!!items.length && <div className="extension-filters">
      <input id="extension-query" type="search" placeholder={t.search} aria-label={t.search}
        value={query} onChange={event => search(event.target.value)} />
      <select aria-label={t.all} value={category} onChange={event => filter(event.target.value)}>
        <option value="">{t.all}</option><option value="plugin">{t.pluginType}</option>
        <option value="skill">{t.skillType}</option><option value="mcp">MCP</option>
      </select>
    </div>}
    {!!items.length && !visible.length && <p role="status">{t.none}</p>}
    {visible.map(({ id, name, kind, description, enabled }) => <article key={id} data-extension={kind}>
      <div><strong>{name}</strong> <small>{kind.toUpperCase()} · {!enabled ? t.disabled :
        state.extensionErrors?.includes(id) ? t.unavailable : state.registeredTools ? t.enabled : t.waiting}</small>
        <p>{description}</p></div>
      <label><input type="checkbox" role="switch" checked={enabled} disabled={!!connecting}
        onChange={() => void change({ type: 'toggle', id })} /> {t.active}</label>
      {kind === 'mcp' ? <>
        {enabled && state.extensionErrors?.includes(id) && <button disabled={!!connecting}
          onClick={() => void change({ type: 'connect', id, name, url: description })}>{t.reconnect}</button>}
        <button className="edit-mcp" disabled={!!connecting} onClick={() => {
          setFailed(false);
          setConnecting({ id, name, kind, description, enabled });
          requestAnimationFrame(() => document.getElementById('mcp-name')?.focus());
        }}>{t.edit}</button>
      </> : <button className="update-extension" disabled={!!connecting} onClick={() => void change({ type: 'import', kind, id })}>{t.update}</button>}
      <button className="remove-extension" disabled={!!connecting} onClick={() => {
        if (window.confirm(t.confirm)) void change({ type: 'remove', id });
      }}>{t.remove}</button>
    </article>)}
  </fieldset>;
}
