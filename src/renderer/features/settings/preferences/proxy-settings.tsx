import { GlobeAltIcon } from '@heroicons/react/24/outline';
import { useEffect, useState } from 'react';

import { normalizeProxy, type ProxyConfig, type ProxyScope } from '@shared/network/proxy.js';
import { BrowserSettingsSelect } from '@/features/settings/browser/browser-settings-controls';
import { i18nService } from '@/services/i18n';
import { useToast } from '@/app/shell/toast-context';

const labels = {
  zh: {
    application: '代理设置', browser: '浏览器代理', system: '跟随系统', direct: '直接连接', manual: '手动设置',
    appModes: {
      direct: { label: '不使用代理', hint: '网络请求将直接连接，不使用系统或自定义代理。' },
      system: { label: '使用系统代理', hint: '网络请求跟随系统代理。' },
      manual: { label: '自定义代理', hint: '填写代理连接所需的信息。' },
    },
    appHint: '用于模型、侧边聊天、语音和 MCP 请求。更改设置会重连模型服务，并关闭临时侧聊和终端。',
    browserMode: '代理模式', browserSave: '保存',
    browserHint: '仅用于内置网页。保存后会断开旧连接，必要时请刷新网页。本机回环地址默认直连。',
    address: '代理地址', format: '填写 HTTP 或 HTTPS 代理地址，账号和密码请在下方单独填写。',
    username: '代理账号', password: '代理密码', auth: '可选。支持 Basic 认证。清空账号并保存可移除凭据。',
    passwordHint: '密码由系统加密保存。HTTP 代理无法保护传输中的密码，建议使用 HTTPS 代理。',
    required: '新增或更改代理地址、账号后，请输入对应的密码。', keep: '留空保留已保存的密码',
    risk: '代理能看到明文 HTTP 请求中的内容和密钥。请只使用可信代理。',
    systemHint: '使用系统规则返回的首选直连或 HTTP、HTTPS 代理。其他代理类型不可用。',
    local: '默认也代理本机请求。要直连本地服务，请填入对应的主机名或地址。',
    bypass: '直连列表', bypassHint: '可选。用英文逗号分隔域名、通配符域名或 IP 地址。',
    invalid: '请检查代理地址、端口和直连列表。', unavailable: '无法读取代理设置，请重新打开设置。',
    error: '未能应用代理设置。请检查配置后重试。', saved: '代理设置已保存。', save: '保存代理', cancel: '撤销更改',
    busy: '请先等待当前操作结束，或处理其他页面尚未保存的更改。',
  },
  en: {
    application: 'Proxy settings', browser: 'Browser proxy', system: 'Use system settings', direct: 'Direct', manual: 'Manual',
    appModes: {
      direct: { label: 'No proxy', hint: 'Connect directly without system or custom proxy settings.' },
      system: { label: 'Use system proxy', hint: 'Network requests follow the system proxy.' },
      manual: { label: 'Custom proxy', hint: 'Enter the proxy connection details.' },
    },
    appHint: 'For model, side chat, speech and MCP requests. Changes reconnect the model service and close the temporary chat and terminal.',
    browserMode: 'Proxy mode', browserSave: 'Save',
    browserHint: 'For built-in web pages only. Saving closes existing connections. Reload pages if needed. Loopback addresses bypass the proxy by default.',
    address: 'Proxy URL', format: 'Enter an HTTP or HTTPS proxy address. Use the separate fields below for credentials.',
    username: 'Proxy username', password: 'Proxy password', auth: 'Optional Basic authentication. Clear the username and save to remove credentials.',
    passwordHint: 'The system encrypts the stored password. Use an HTTPS proxy to protect it in transit.',
    required: 'Enter the password for this proxy address and username.', keep: 'Leave blank to keep the saved password',
    risk: 'A proxy can read plain HTTP requests, including API keys. Only use a trusted proxy.',
    systemHint: 'Uses the first system route. Direct, HTTP and HTTPS routes are supported.',
    local: 'Local requests also use the proxy. Add local host names or IP addresses here to connect directly.',
    bypass: 'Bypass list', bypassHint: 'Optional. Separate domains, wildcard domains or IP addresses with commas.',
    invalid: 'Check the proxy address, port and bypass list.', unavailable: 'Could not load proxy settings. Reopen Settings to try again.',
    error: 'Could not apply the proxy settings. Check the values and try again.', saved: 'Proxy settings saved.', save: 'Save proxy', cancel: 'Discard changes',
    busy: 'Wait for the current operation to finish or resolve unsaved changes on other pages.',
  },
};

const proxyModes = ['direct', 'system', 'manual'] as const;

export function ProxySettings({ scope, active, busy, lock, edit }: {
  scope: ProxyScope; active: boolean; busy: boolean; lock(value: boolean): void; edit(value: boolean): void;
}) {
  const t = labels[i18nService.getLanguage()];
  const showToast = useToast();
  const browser = scope === 'browser';
  const id = browser ? 'browser-proxy' : 'app-proxy';
  const [stored, setStored] = useState<ProxyConfig>();
  const [draft, setDraft] = useState<ProxyConfig>();
  const [feedback, report] = useState<'invalid' | 'required' | 'unavailable' | 'error'>();
  useEffect(() => {
    if (!active || stored) return;
    let current = true;
    void window.harness.proxy().then(settings => {
      if (current) { setStored(settings[scope]); report(undefined); }
    }, () => { if (current) report('unavailable'); });
    return () => { current = false; };
  }, [active, scope, stored]);
  if (!active) return null;
  const value = draft ?? stored;
  if (!value) return feedback && <p role="alert">{t[feedback]}</p>;
  const keep = stored?.hasPassword && stored.username === value.username?.trim() && stored.url === URL.parse(value.url)?.origin;
  function change(next?: ProxyConfig) {
    if (next && stored && next.mode === stored.mode &&
        (next.mode !== 'manual' || (next.url === stored.url && next.bypass === stored.bypass &&
          (next.username ?? '') === (stored.username ?? '') && !next.password))) next = undefined;
    setDraft(next);
    edit(!!next);
    report(undefined);
  }
  async function apply() {
    if (!draft || busy) return;
    let input: ProxyConfig;
    try { input = normalizeProxy(scope, { ...draft, hasPassword: undefined }); }
    catch { report('invalid'); return; }
    if (input.username && !input.password && !keep) { report('required'); return; }
    lock(true);
    try {
      setStored((await window.harness.proxy(scope, input))[scope]);
      change();
      showToast(t.saved, 'success');
    } catch {
      report('error');
    } finally {
      lock(false);
    }
  }
  const row = browser ? 'browser-settings-row' : 'settings-row';
  const fields = <>
    {browser ? <div className={row}>
      <div><label htmlFor={id + '-mode'}>{t.browserMode}</label><p id={id + '-description'}>{t.browserHint}</p>
        {value.mode === 'manual' && <p>{t.risk}</p>}
      </div>
      <BrowserSettingsSelect id={id + '-mode'} aria-describedby={id + '-description'} value={value.mode} disabled={busy}
        onChange={event => change({ ...value, mode: event.target.value as ProxyConfig['mode'] })}>
        {proxyModes.map(mode => <option key={mode} value={mode}>{t.appModes[mode].label}</option>)}
      </BrowserSettingsSelect>
    </div> : <>
      <h3 id={id + '-heading'}>{t.application}</h3>
      <p>{t.appHint}</p>
      <fieldset id={id + '-mode'} aria-labelledby={id + '-heading'} className="developer-proxy-options" disabled={busy}>
        {proxyModes.map(mode => <label key={mode}>
          <input type="radio" name={id} id={id + '-mode-' + mode} value={mode} checked={value.mode === mode}
            onChange={() => change({ ...value, mode })} />
          <span><strong>{t.appModes[mode].label}</strong><small>{t.appModes[mode].hint}</small></span>
        </label>)}
      </fieldset>
      {value.mode === 'system' && <p>{t.systemHint}</p>}
      {value.mode !== 'direct' && <p>{t.risk}</p>}
    </>}
    {value.mode === 'manual' && <div className={browser ? 'browser-proxy-fields' : 'proxy-manual-fields'}>
      <div className={row}>
        <div><strong><label htmlFor={id + '-url'}>{t.address}</label></strong><p>{t.format}</p></div>
        <input type="url" autoComplete="off" spellCheck={false} maxLength={512} id={id + '-url'} disabled={busy}
          placeholder="http://proxy.lan:8080" value={value.url}
          onChange={event => change({ ...value, url: event.target.value, password: undefined })} />
      </div>
      <div className={row}>
        <div><strong><label htmlFor={id + '-username'}>{t.username}</label></strong><p>{t.auth}</p></div>
        <input autoComplete="off" spellCheck={false} maxLength={128} id={id + '-username'} disabled={busy}
          value={value.username ?? ''} onChange={event => change({ ...value, username: event.target.value, password: undefined })} />
      </div>
      <div className={row}>
        <div><strong><label htmlFor={id + '-password'}>{t.password}</label></strong><p>{t.passwordHint}</p>
          {keep && <p>{t.keep}</p>}
        </div>
        <input type="password" autoComplete="new-password" maxLength={512} id={id + '-password'}
          disabled={busy || !value.username?.trim()} value={value.password ?? ''}
          onChange={event => change({ ...value, password: event.target.value })} />
      </div>
      <div className={row}>
        <div><strong><label htmlFor={id + '-bypass'}>{t.bypass}</label></strong><p>{t.bypassHint}</p>
          {!browser && <p>{t.local}</p>}
        </div>
        <input autoComplete="off" spellCheck={false} maxLength={2048} id={id + '-bypass'} disabled={busy}
          placeholder="*.lan, 10.0.0.1" value={value.bypass} onChange={event => change({ ...value, bypass: event.target.value })} />
      </div>
    </div>}
    <div className={browser ? 'browser-proxy-actions' : row}>
      <div>{feedback ? <p id={id + '-' + feedback} role="alert">{t[feedback]}</p>
        : busy && <p>{t.busy}</p>}</div>
      <div className="assistant-actions">
        {draft && <button type="button" disabled={busy} onClick={() => change()}>{t.cancel}</button>}
        <button className="primary-action" id={id + '-save'} disabled={!draft || busy}>{browser ? t.browserSave : t.save}</button>
      </div>
    </div>
  </>;
  return <form className={browser ? 'browser-settings-card proxy-settings' : 'proxy-settings developer-proxy-settings'}
    id={id} aria-label={t[scope]} noValidate onSubmit={event => { event.preventDefault(); void apply(); }}>
    {browser ? <>
      <header className="browser-settings-heading"><h2><GlobeAltIcon aria-hidden="true" />{t.browser}</h2></header>
      <div className="browser-settings-card-body">{fields}</div>
    </> : fields}
  </form>;
}
