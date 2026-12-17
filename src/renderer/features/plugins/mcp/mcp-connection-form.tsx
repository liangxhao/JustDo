import { useId, useState } from 'react';
import type { ExtensionChange, ExtensionInfo } from '@shared/protocol.js';
import { i18nService } from '@/services/i18n';
import type { McpEndpoint } from './mcp-transfer';
import './mcp-connection-form.css';

const copy = {
  zh: {
    name: '服务名称', nameHint: '以英文字母开头，最多 24 个字符，可使用数字、连字符和下划线。',
    type: '连接方式', stdio: 'stdio（本地命令）', url: '服务地址',
    httpHint: '请勿在地址里填写凭据。',
    localHint: '仅启动可信的本机程序。使用 node 或内置 Python 时，首个参数填写脚本的绝对路径。',
    program: '命令', args: '命令参数', cwd: '工作目录（可选）',
    argsHint: '每行一个参数，也可粘贴 JSON 字符串数组。参数会明文保存，密钥请放在环境变量中。',
    auth: '认证方式', noneAuth: '无', custom: '自定义 X- 请求头',
    header: '请求头名称', token: '凭据', env: '环境变量（JSON）',
    envHint: '填写由变量名与字符串值组成的 JSON 对象。保存后会使用系统安全存储加密。',
    saved: '留空沿用同一连接的已保存值。更改地址、命令或认证方式时请重新输入。',
    reenter: '请核对服务地址及认证方式，并在这里填写要使用的凭据。',
    issuer: '授权服务器（Issuer URL）', client: '公共客户端 ID',
    scopes: '权限范围（可选）', port: '回调端口（可选）',
    oauthHint: '请先注册公共客户端，允许回调到 http://127.0.0.1:端口/oauth/callback。留空时使用随机端口。',
    keep: '保存后仍保持停用。', bad: '参数应为字符串数组或逐行文本，环境变量应为 JSON 对象。',
  },
  en: {
    name: 'Server name', nameHint: 'Start with a letter. Use up to 24 letters, numbers, hyphens or underscores.',
    type: 'Transport', stdio: 'stdio (local command)', url: 'Server URL',
    httpHint: 'Keep credentials out of the address.',
    localHint: 'Run only trusted local programs. With node or bundled Python, pass the absolute script path as the first argument.',
    program: 'Command', args: 'Arguments', cwd: 'Working directory (optional)',
    argsHint: 'Use one argument per line or paste a JSON string array. Arguments are saved as plain text. Put secrets in environment variables.',
    auth: 'Authentication', noneAuth: 'None', custom: 'Custom X- header',
    header: 'Header name', token: 'Credential', env: 'Environment variables (JSON)',
    envHint: 'Enter a JSON object with variable names and string values. The system’s secure storage encrypts the saved values.',
    saved: 'Leave blank to reuse the credential for the same connection. Re-enter it for a new endpoint, command or authentication method.',
    reenter: 'Review the server endpoint and authentication method, then enter any credentials here.',
    issuer: 'Authorization server (issuer URL)', client: 'Public client ID',
    scopes: 'Scopes (optional)', port: 'Callback port (optional)',
    oauthHint: 'Register a public client with http://127.0.0.1:PORT/oauth/callback. Leave the port blank to choose one automatically.',
    keep: 'This connection will stay disabled.', bad: 'Enter line-separated arguments or a JSON string array, and use a JSON object for environment variables.',
  },
};

export function McpConnectionForm({ editing, draft, disabled, submit, onAuthChange }: {
  editing?: ExtensionInfo; draft?: McpEndpoint; disabled: boolean;
  submit(change: Extract<ExtensionChange, { type: 'connect' }>): void; onAuthChange(auth: string): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const [local, setLocal] = useState(!!(editing?.stdio ?? draft?.stdio));
  const [auth, setAuth] = useState(editing?.auth?.toLowerCase().startsWith('x-') ? 'custom' : editing?.auth ?? '');
  const [bad, setBad] = useState(false);
  const hints = useId();
  const command = editing?.stdio ?? draft?.stdio;
  const url = editing && !editing.stdio ? editing.description : draft?.url;
  const originalHeader = editing?.auth?.toLowerCase().startsWith('x-') ? editing.auth : undefined;
  const hasCredential = !!editing?.auth && (auth === 'custom' ? !!originalHeader : auth === editing.auth);

  return <form id="mcp-connection-form" className="mcp-connection-form" onSubmit={event => {
    event.preventDefault();
    if (disabled) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    setBad(false);
    try {
      const argText = value('args');
      const args: unknown = argText.startsWith('[') ? JSON.parse(argText) : argText.split(/\r?\n/).map(arg => arg.trim()).filter(Boolean);
      if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error();
      const secret = value('secret');
      if (local && secret) {
        const env = JSON.parse(secret);
        if (!env || typeof env !== 'object' || Array.isArray(env) || Object.values(env).some(item => typeof item !== 'string')) throw new Error();
      }
      submit({ type: 'connect', id: editing?.id, name: value('server'), url: value('url'),
        stdio: local ? { command: value('command'), args, cwd: value('cwd') || undefined } : undefined,
        oauth: auth === 'OAuth' ? { issuer: value('issuer'), clientId: value('client'),
          scopes: value('scopes').replace(/\s+/g, ' ') || undefined, port: Number(value('port')) || undefined } : undefined,
        auth: auth === 'custom' ? value('header') : auth || undefined, secret: secret || undefined });
    } catch { setBad(true); }
  }}>
    <fieldset disabled={disabled}>
      <label>{t.name}
        <input id="mcp-name" name="server" placeholder="my-server" data-dialog-focus autoComplete="off"
          defaultValue={editing?.name ?? draft?.name} required maxLength={24} pattern="[a-zA-Z]([a-zA-Z0-9_]|-)*"
          aria-describedby={hints + '-name'} />
        <small id={hints + '-name'}>{t.nameHint}</small>
      </label>
      <label>{t.type}
        <select id="mcp-transport" value={local ? 'stdio' : 'http'} aria-describedby={hints + '-transport'}
          onChange={event => {
            setLocal(event.target.value === 'stdio'); setAuth(''); onAuthChange(''); setBad(false);
          }}>
          <option value="http">Streamable HTTP</option><option value="stdio">{t.stdio}</option>
        </select>
        <small id={hints + '-transport'}>{local ? t.localHint : t.httpHint}</small>
      </label>
      {local ? <>
        <label>{t.program}<input id="mcp-command" name="command" defaultValue={command?.command ?? 'node'} required /></label>
        <label>{t.args}
          <textarea id="mcp-args" name="args" rows={3} spellCheck={false} aria-describedby={hints + '-args'}
            defaultValue={command?.args.length ? JSON.stringify(command.args, null, 2) : undefined}
            placeholder={'C:/tools/server.mjs\n--stdio'} />
          <small id={hints + '-args'}>{t.argsHint}</small>
        </label>
        <label>{t.cwd}<input id="mcp-cwd" name="cwd" defaultValue={command?.cwd} placeholder="C:/tools" /></label>
      </> : <label>{t.url}
        <input id="mcp-url" type="url" defaultValue={url} name="url" required placeholder="https://example.org/mcp" />
      </label>}
      <div className="mcp-connection-auth">
        <label>{t.auth}
          <select id="mcp-auth" value={auth} onChange={event => {
            setAuth(event.target.value); onAuthChange(event.target.value); setBad(false);
          }}>
            <option value="">{t.noneAuth}</option>
            {local ? <option value="env">{t.env}</option> : <>
              <option value="OAuth">OAuth 2.1 · PKCE</option>
              <option value="Bearer">Bearer</option><option value="Authorization">Authorization</option><option value="custom">{t.custom}</option>
            </>}
          </select>
        </label>
        {auth === 'custom' && <label>{t.header}<input id="mcp-header" name="header" required defaultValue={originalHeader ?? 'X-API-Key'} /></label>}
        {auth === 'OAuth' ? <>
          <label>{t.issuer}<input id="mcp-issuer" name="issuer" type="url" required defaultValue={editing?.oauth?.issuer} /></label>
          <label>{t.client}<input id="mcp-client" name="client" required maxLength={256} defaultValue={editing?.oauth?.clientId} /></label>
          <div className="mcp-connection-optional">
            <label>{t.scopes}<input id="mcp-scopes" name="scopes" defaultValue={editing?.oauth?.scopes} /></label>
            <label>{t.port}<input id="mcp-port" name="port" type="number" min={1024} max={65535} defaultValue={editing?.oauth?.port} /></label>
          </div>
          <p>{t.oauthHint}</p>
        </> : !!auth && <label>{local ? t.env : t.token}
          <input key={auth} id="mcp-secret" type="password" name="secret" aria-describedby={hints + '-credential'}
            required={!hasCredential} autoComplete="new-password" placeholder={local ? '{"API_KEY":"…"}' : undefined} />
          <small id={hints + '-credential'}>{local && t.envHint} {hasCredential && t.saved}</small>
        </label>}
      </div>
      {draft?.needsCredentials && <p>{t.reenter}</p>}
      {editing && !editing.enabled && <p>{t.keep}</p>}
      {bad && <p role="alert">{t.bad}</p>}
    </fieldset>
  </form>;
}
