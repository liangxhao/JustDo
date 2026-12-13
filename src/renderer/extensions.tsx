import { useEffect, useRef, useState } from 'react';
import type { ExtensionChange, ExtensionInfo } from '../protocol.js';
import { i18nService } from './i18n';
import './extensions.css';

const copy = {
  zh: {
    issuer: '授权服务器（Issuer URL）', client: '公共客户端 ID', scopes: '权限范围（空格分隔，可选）',
    port: '回调端口（留空随机）', authorize: '在浏览器授权并保存', revoke: '撤销授权', forget: '清除本机授权',
    oauthHint: '请先注册公共客户端，允许回调到 http://127.0.0.1:端口/oauth/callback。核对授权服务器和服务地址后再继续。',
    authenticating: '请在系统浏览器中完成授权，2 分钟后超时。', cancelAuth: '取消授权',
    authFailed: '未完成授权。请核对资源地址、授权服务器、客户端 ID、回调地址和 S256 支持。',
    revokeFailed: '未确认撤销，本机连接仍保留。请到授权服务检查，或移除本机连接。',
    missing: '需要授权', removeLocal: '仅删除本机连接和凭据。要撤销服务端授权，请先撤销授权或访问授权服务器。',
    disconnect: '清除本机令牌并停用连接？服务未声明撤销地址，请另行在授权服务中撤销。',
    revokeConfirm: '向授权服务器撤销令牌并停用连接？重新使用需要再次授权。',
    pluginFolder: '安装插件目录', skillFolder: '导入技能目录', type: '连接方式', program: '程序绝对路径或 node',
    args: '参数数组（JSON）', cwd: '工作目录（可选）', auth: '认证', noneAuth: '无', custom: '自定义 X- 请求头',
    header: '请求头名称', token: '凭据', env: '环境变量（JSON）',
    saved: '同一连接留空沿用已保存值。更改地址、命令或认证方式需重新输入。',
    commandHint: '仅启动可信的本机程序。node 的首个参数须为脚本绝对路径。参数会明文保存，密钥请放在环境变量中。',
    badArgs: '参数应为字符串数组，环境变量应为 JSON 对象。',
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
    issuer: 'Authorization server (issuer URL)', client: 'Public client ID', scopes: 'Scopes (space-separated, optional)',
    port: 'Callback port (blank for random)', authorize: 'Authorize in browser and save', revoke: 'Revoke access', forget: 'Clear local authorization',
    oauthHint: 'Register a public client with http://127.0.0.1:PORT/oauth/callback. Verify the issuer and server address before continuing.',
    authenticating: 'Finish authorization in your browser within two minutes.', cancelAuth: 'Cancel authorization',
    authFailed: 'Authorization did not complete. Check the resource, issuer, client ID, callback URL and S256 support.',
    revokeFailed: 'Revocation was not confirmed. Check your account at the provider or remove the local connection.',
    missing: 'Authorization required', removeLocal: 'This removes only the local connection and credentials. To revoke server access, revoke first or visit the authorization server.',
    disconnect: 'Clear local tokens and disable the connection? No revocation endpoint was advertised. Revoke access at your provider separately.',
    revokeConfirm: 'Revoke tokens and disable this connection? A new authorization will be required.',
    pluginFolder: 'Install plugin folder', skillFolder: 'Import skill folder', type: 'Transport', program: 'Program path or node',
    args: 'Arguments (JSON array)', cwd: 'Working directory (optional)', auth: 'Authentication', noneAuth: 'None',
    custom: 'Custom X- header', header: 'Header name', token: 'Credential', env: 'Environment variables (JSON)',
    saved: 'Leave blank to reuse the saved credential for the same connection. Re-enter it for a new endpoint, command or authentication method.',
    commandHint: 'Run only trusted local programs. For node, start with an absolute script path. Arguments are saved as plain text. Put secrets in environment variables.',
    badArgs: 'Use an array of strings for arguments and a JSON object for environment variables.',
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

function ConnectionForm({ editing, submit }: { editing?: ExtensionInfo; submit(change: ExtensionChange): void }) {
  const t = copy[i18nService.getLanguage()];
  const [local, setLocal] = useState(!!editing?.stdio);
  const [auth, setAuth] = useState(editing?.auth?.toLowerCase().startsWith('x-') ? 'custom' : editing?.auth ?? '');
  const [bad, setBad] = useState(false);
  return <form onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    setBad(false);
    try {
      const args = local ? JSON.parse(value('args') || '[]') : [];
      if (!Array.isArray(args) || args.some(item => typeof item !== 'string')) throw new Error();
      if (local && value('secret')) {
        const env = JSON.parse(value('secret'));
        if (!env || typeof env !== 'object' || Array.isArray(env)) throw new Error();
      }
      submit({ type: 'connect', id: editing?.id, name: value('server'), url: value('url'),
        stdio: local ? { command: value('command'), args, cwd: value('cwd') || undefined } : undefined,
        oauth: auth === 'OAuth' ? { issuer: value('issuer'), clientId: value('client'),
          scopes: value('scopes').replace(/\s+/g, ' ') || undefined, port: Number(value('port')) || undefined } : undefined,
        auth: auth === 'custom' ? value('header') : auth || undefined, secret: value('secret') || undefined });
    } catch { setBad(true); }
  }}>
    <label>{t.name}<input id="mcp-name" name="server" defaultValue={editing?.name} required maxLength={24} pattern="[a-zA-Z]([a-zA-Z0-9_]|-)*" /></label>
    <label>{t.type}<select id="mcp-transport" value={local ? 'stdio' : 'http'} onChange={event => {
      setLocal(event.target.value === 'stdio'); setAuth(''); setBad(false);
    }}>
      <option value="http">Streamable HTTP</option><option value="stdio">stdio</option>
    </select></label>
    {local ? <>
      <label>{t.program}<input id="mcp-command" name="command" defaultValue={editing?.stdio?.command ?? 'node'} required /></label>
      <label>{t.args}<input id="mcp-args" name="args" defaultValue={JSON.stringify(editing?.stdio?.args ?? [])} /></label>
      <label>{t.cwd}<input id="mcp-cwd" name="cwd" defaultValue={editing?.stdio?.cwd} /></label>
    </> : <label>{t.url}<input id="mcp-url" type="url" defaultValue={editing?.stdio ? '' : editing?.description} name="url" required /></label>}
    <label>{t.auth}<select id="mcp-auth" value={auth} onChange={event => setAuth(event.target.value)}>
      <option value="">{t.noneAuth}</option>
      {local ? <option value="env">{t.env}</option> : <>
        <option value="OAuth">OAuth 2.1 · PKCE</option>
        <option value="Bearer">Bearer</option><option value="Authorization">Authorization</option><option value="custom">{t.custom}</option>
      </>}
    </select></label>
    {auth === 'custom' && <label>{t.header}<input id="mcp-header" name="header" required
      defaultValue={editing?.auth?.toLowerCase().startsWith('x-') ? editing.auth : 'X-API-Key'} /></label>}
    {auth === 'OAuth' ? <>
      <label>{t.issuer}<input id="mcp-issuer" name="issuer" type="url" required defaultValue={editing?.oauth?.issuer} /></label>
      <label>{t.client}<input id="mcp-client" name="client" required maxLength={256} defaultValue={editing?.oauth?.clientId} /></label>
      <label>{t.scopes}<input id="mcp-scopes" name="scopes" defaultValue={editing?.oauth?.scopes} /></label>
      <label>{t.port}<input id="mcp-port" name="port" type="number" min={1024} max={65535} defaultValue={editing?.oauth?.port} /></label>
    </> : !!auth && <label>{local ? t.env : t.token}<input key={auth} id="mcp-secret" type="password" name="secret"
      required={!editing?.auth} autoComplete="new-password" /></label>}
    <button id="connect-mcp">{auth === 'OAuth' ? t.authorize : editing ? t.apply : t.save}</button>
    <p>{t.hint} {local && t.commandHint} {auth === 'OAuth' ? t.oauthHint : auth && editing?.auth === auth && t.saved} {editing && !editing.enabled && t.keep}</p>
    {bad && <p role="alert">{t.badArgs}</p>}
  </form>;
}

export function ExtensionManager({ state, locked }: {state: Snapshot; locked: boolean}) {
  const t = copy[i18nService.getLanguage()];
  const [items, setItems] = useState<ExtensionInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [authorizing, authorize] = useState(false);
  const pending = useRef(false);
  const [authFailure, report] = useState<'revokeFailed' | 'authFailed'>();
  const [failed, setFailed] = useState(false);
  const [connecting, setConnecting] = useState<ExtensionInfo | 'new'>();
  const [query, search] = useState('');
  const [category, filter] = useState('');
  const editing = connecting === 'new' ? undefined : connecting;
  useEffect(() => () => {
    if (pending.current) void window.harness.install({ type: 'cancelAuthorization' }).catch(() => {});
  }, []);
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
    const oauth = input.type === 'connect' && input.auth === 'OAuth';
    pending.current = oauth;
    report(undefined);
    authorize(oauth);
    setBusy(true);
    try {
      setItems(await window.harness.install(input));
      setConnecting(undefined);
      if (input.type === 'connect' || input.type === 'import') { search(''); filter(''); }
    } catch {
      if (oauth || input.type === 'revoke') report(oauth ? 'authFailed' : 'revokeFailed');
      else setFailed(true);
    } finally {
      setBusy(false);
      pending.current = false;
      authorize(false);
    }
  }
  return <>{authorizing && <aside role="status" className="mcp-auth-status">
    <span>{t.authenticating}</span>
    <button id="cancel-mcp-auth" onClick={() => void window.harness.install({ type: 'cancelAuthorization' }).catch(() => {})}>{t.cancelAuth}</button>
  </aside>}<fieldset className="extension-manager" disabled={locked || busy}>
    <legend>{t.title}</legend>
    <div className="extension-buttons">
      <button id="import-plugin" disabled={!!connecting} onClick={() => void change({ type: 'import', kind: 'plugin' })}>{t.add}</button>
      <button id="import-plugin-dir" disabled={!!connecting} onClick={() => void change({ type: 'import', kind: 'plugin', directory: true })}>{t.pluginFolder}</button>
      <button id="import-skill" disabled={!!connecting} onClick={() => void change({ type: 'import', kind: 'skill' })}>{t.skill}</button>
      <button id="import-skill-dir" disabled={!!connecting} onClick={() => void change({ type: 'import', kind: 'skill', directory: true })}>{t.skillFolder}</button>
      <button id="add-mcp" onClick={() => { setFailed(false); report(undefined); setConnecting(connecting ? undefined : 'new'); }}>{connecting ? t.cancel : t.mcp}</button>
    </div>
    {connecting && <ConnectionForm editing={editing} submit={input => void change(input)} />}
    {failed && <p role="alert">{t.failed}</p>}
    {authFailure && <p role="alert">{t[authFailure]}</p>}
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
    {visible.map(({ id, name, kind, description, enabled, stdio, auth, directory, oauth, authorized, revocable }) => <article key={id} data-extension={kind}>
      <div><strong>{name}</strong> <small>{kind.toUpperCase()} · {oauth && !authorized ? t.missing : !enabled ? t.disabled :
        state.extensionErrors?.includes(id) ? t.unavailable : state.registeredTools ? t.enabled : t.waiting}</small>
        <p>{description}</p></div>
      <label><input type="checkbox" role="switch" checked={enabled} disabled={!!connecting || (!!oauth && !authorized)}
        onChange={() => void change({ type: 'toggle', id })} /> {t.active}</label>
      {kind === 'mcp' ? <>
        {enabled && state.extensionErrors?.includes(id) && <button disabled={!!connecting}
          onClick={() => void change({ type: 'reconnect', id })}>{t.reconnect}</button>}
        <button className="edit-mcp" disabled={!!connecting} onClick={() => {
          setFailed(false);
          report(undefined);
          setConnecting({ id, name, kind, description, enabled, stdio, auth, oauth });
          requestAnimationFrame(() => document.getElementById('mcp-name')?.focus());
        }}>{t.edit}</button>
        {oauth && authorized && <button className="revoke-mcp" disabled={!!connecting} onClick={() => {
          if (window.confirm(revocable ? t.revokeConfirm : t.disconnect)) void change({ type: 'revoke', id });
        }}>{revocable ? t.revoke : t.forget}</button>}
      </> : <button className="update-extension" disabled={!!connecting} onClick={() => void change({ type: 'import', kind, id, directory })}>{t.update}</button>}
      <button className="remove-extension" disabled={!!connecting} onClick={() => {
        if (window.confirm(authorized ? t.removeLocal : t.confirm)) void change({ type: 'remove', id });
      }}>{t.remove}</button>
    </article>)}
  </fieldset></>;
}
