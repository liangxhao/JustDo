import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ExclamationTriangleIcon,
  FolderOpenIcon,
  GlobeAltIcon,
  PuzzlePieceIcon,
  WindowIcon,
} from '@heroicons/react/24/outline';
import { useState } from 'react';

import { browserSearchPresets, browserSearchTemplateLimit, browserTabLimit, validBrowserSearchTemplate } from '@shared/browser/browser.js';
import { BrowserLinkTarget } from '@shared/app/preferences.js';
import { BrowserControlFeedback, ChromeConnection, type BrowserControl } from '@/features/browser/BrowserControl';
import { BrowserDownloadLocationSettings } from './browser-downloads';
import { BrowserProfileSettings } from './browser-profiles';
import { BrowserSettingsSelect, BrowserSettingsSwitch } from './browser-settings-controls';
import { useLanguage } from '@/services/i18n';
import { savePreferences, usePreferences } from '@/services/rendererPreferences';
import './browser-settings.css';

const labels = {
  zh: {
    control: '允许助手控制内置浏览器', controlDescription: '开启后默认使用内置浏览器，关闭后使用 Chrome。也可以在对话中明确指定 Chrome。',
    chromeInstall: '安装 Chrome 扩展', extensionPage: '打开扩展管理页', extensionFolder: '打开扩展文件夹',
    extensionVersion: '随包扩展版本', versionUnavailable: '暂不可用',
    versionHelp: '已安装版本可在 Chrome 扩展管理页的「详情」中查看。',
    extensionPurpose: 'Chrome 扩展用于将当前网页共享给助手。',
    installSteps: '安装与更新步骤',
    openManagement: '点击「打开扩展管理页」，将复制的地址粘贴到 Chrome 地址栏并打开，再开启「开发者模式」。',
    loadUnpacked: '点击「打开扩展文件夹」，在 Chrome 扩展管理页选择「加载已解压的扩展程序」，并选中打开的扩展文件夹。',
    pinExtension: '点击 Chrome 右上角的扩展程序图标找到此扩展，可点击图钉将它固定到工具栏。',
    reloadExtension: '应用更新后若无法连接，请在 Chrome 扩展管理页重新加载扩展。仍无法连接时，请移除后重新安装。',
    copied: '管理页地址已复制，请粘贴到 Chrome 地址栏并回车。',
    revealFailed: '无法打开随应用提供的扩展文件夹。', copyFailed: '无法复制 Chrome 扩展管理页地址。',
    chromeControl: 'Chrome 网页控制', chromeControlDescription: '可通过扩展共享标签页，或使用 Chrome 远程调试打开本轮专用网页。',
    cdpConnection: 'Chrome 远程调试连接（CDP）', testCdp: '测试连接（Chrome 远程调试）',
    cdpConnected: '远程调试连接成功', cdpDisconnected: '未连接。请检查 Chrome 中的远程调试设置并确认授权。',
    cdpHelp: '扩展未连接时，助手可以通过远程调试打开本轮专用标签页。',
    cdpEnable: '在 Chrome 144 或以上版本中打开以下地址并启用远程调试。',
    cdpAuthorize: '点击「测试连接」，并在 Chrome 弹窗中允许连接。',
    automaticPairing: '允许自动配对', automaticHelp: '开启后，可在 Chrome 扩展中使用本地连接，无需复制配对信息。',
    automaticFailed: '无法更新自动配对设置。请检查扩展安装或使用手动配对。',
    extensionConnection: 'Chrome 扩展连接', recommended: '推荐', testConnection: '测试连接', testExtension: '测试连接（Chrome 扩展）',
    connected: '扩展已连接', disconnected: '扩展未连接，请打开 Chrome 扩展并完成配对。',
    connectionFailed: '无法读取 Chrome 扩展连接状态，请重试。',
    linkTargets: '消息链接打开位置', web: '网页链接', html: '本地 HTML 文件',
    embedded: '内置浏览器', chrome: 'Google Chrome', system: '系统默认浏览器', systemHtml: '系统默认应用',
    webHelp: '点击消息中的网页地址时使用。', htmlHelp: '点击消息中的本地 HTML 文件时使用。',
    builtIn: '内置浏览器设置', history: '浏览历史', downloads: '下载历史记录', manage: '管理',
    limit: '浏览器标签页上限',
    limitHelp: '每个会话最多可打开的内置浏览器标签页数量。默认 20，可设置为 1–50，调低上限会保留已打开的网页。',
    search: '搜索引擎', searchHelp: '地址栏内容不是网址时，使用所选搜索引擎搜索。',
    unset: '选择搜索引擎', off: '关闭搜索', custom: '自定义', address: '搜索服务地址', save: '保存搜索服务',
    template: '在搜索地址中使用 {query} 作为查询参数的值。',
    invalid: '请输入不带账号或密码的 HTTP 或 HTTPS 地址，并在查询参数中使用 {query}。',
    failure: '保存失败，请重试。',
  },
  en: {
    control: 'Allow the assistant to control the built-in browser',
    controlDescription: 'Use the built-in browser by default when enabled, or Chrome when disabled. You can also request Chrome in chat.',
    chromeInstall: 'Install the Chrome extension', extensionPage: 'Open Extensions Page', extensionFolder: 'Open Extension Folder',
    extensionVersion: 'Bundled extension version', versionUnavailable: 'Unavailable',
    versionHelp: 'See the installed version under Details on the Chrome extensions page.',
    extensionPurpose: 'Use the Chrome extension to share the current web page with the assistant.',
    installSteps: 'Installation and update steps',
    openManagement: 'Choose Open Extensions Page, paste the copied address into Chrome, then turn on Developer mode.',
    loadUnpacked: 'Choose Open Extension Folder, select “Load unpacked” on the Chrome extensions page, and select the folder that opened.',
    pinExtension: 'Find the extension in the Chrome Extensions menu. Use the pin icon to keep it in the toolbar.',
    reloadExtension: 'If you cannot connect after updating the app, reload the extension on the Chrome extensions page. If the problem persists, remove and reinstall it.',
    copied: 'Extensions page address copied. Paste it into the Chrome address bar and press Enter.',
    revealFailed: 'Could not open the bundled extension folder.', copyFailed: 'Could not copy the Chrome extensions page address.',
    chromeControl: 'Chrome Web Control', chromeControlDescription: 'Share tabs with the extension or use Chrome remote debugging to open task-specific pages.',
    extensionConnection: 'Chrome Extension Connection', recommended: 'Recommended', testConnection: 'Test Connection',
    cdpConnection: 'Chrome Remote Debugging (CDP)', testCdp: 'Test Connection (Chrome remote debugging)',
    cdpConnected: 'Remote debugging connected', cdpDisconnected: 'Disconnected. Check Chrome’s remote debugging settings and allow the connection.',
    cdpHelp: 'If the extension is disconnected, the assistant can use remote debugging to open a tab for the current task.',
    cdpEnable: 'In Chrome 144 or later, open this address and turn on remote debugging.',
    cdpAuthorize: 'Choose Test Connection, then allow the connection in Chrome.',
    automaticPairing: 'Allow automatic pairing', automaticHelp: 'Connect from the Chrome extension without copying pairing information.',
    automaticFailed: 'Could not update automatic pairing. Check the extension installation or pair manually.',
    testExtension: 'Test Connection (Chrome extension)', connected: 'Extension connected',
    disconnected: 'Extension disconnected. Open the Chrome extension and complete pairing.',
    connectionFailed: 'Could not read the Chrome extension connection status. Try again.',
    linkTargets: 'Open links from messages in', web: 'Web links', html: 'Local HTML files',
    embedded: 'Built-in browser', chrome: 'Google Chrome', system: 'System default browser', systemHtml: 'System default app',
    webHelp: 'Where to open web links from messages.', htmlHelp: 'Where to open local HTML files from messages.',
    builtIn: 'Built-in browser settings', history: 'Browsing history', downloads: 'Download history', manage: 'Manage',
    limit: 'Browser tab limit',
    limitHelp: 'Maximum number of built-in browser tabs per chat. Defaults to 20, with a range of 1–50. Lowering the limit keeps existing pages open.',
    search: 'Search engine', searchHelp: 'Use this search engine when the address bar contains a search term.',
    unset: 'Choose a search engine', off: 'Search off', custom: 'Custom', address: 'Search provider URL', save: 'Save search provider',
    template: 'Use {query} as a query parameter value.',
    invalid: 'Enter an HTTP or HTTPS URL without credentials and include {query} as a query parameter value.',
    failure: 'Could not save your changes. Try again.',
  },
};

const chromeExtensionsPage = 'chrome://extensions';

function ChromeExtensionInstall({ version }: { version?: string }) {
  const t = labels[useLanguage()];
  const [feedback, report] = useState<'copied' | 'revealFailed' | 'copyFailed'>();
  const [copying, setCopying] = useState(false);
  const [revealing, setRevealing] = useState(false);

  async function copyPageAddress() {
    setCopying(true);
    report(undefined);
    try {
      await navigator.clipboard.writeText(chromeExtensionsPage);
      report('copied');
    } catch { report('copyFailed'); }
    finally { setCopying(false); }
  }

  async function revealFolder() {
    report(undefined);
    setRevealing(true);
    try {
      if (!await window.harness.browser.control.revealExtension()) report('revealFailed');
    } catch { report('revealFailed'); }
    finally { setRevealing(false); }
  }

  return <section className="browser-settings-card" id="browser-chrome-install" aria-labelledby="chrome-extension-install-title">
    <header className="browser-settings-heading browser-chrome-install-heading">
      <div className="browser-chrome-install-title">
        <h2 id="chrome-extension-install-title"><PuzzlePieceIcon aria-hidden="true" />{t.chromeInstall}</h2>
        <span id="chrome-extension-bundled-version" className="browser-chrome-install-version" title={t.versionHelp}>
          {t.extensionVersion} {version ?? t.versionUnavailable}
        </span>
      </div>
      <div className="browser-settings-actions">
        <button type="button" id="copy-chrome-extension-page" className="browser-settings-action"
          disabled={copying} onClick={() => void copyPageAddress()}>
          <ArrowTopRightOnSquareIcon aria-hidden="true" />{t.extensionPage}
        </button>
        <button type="button" id="open-chrome-extension-folder" className="browser-settings-action"
          disabled={revealing} onClick={() => void revealFolder()}>
          <FolderOpenIcon aria-hidden="true" />{t.extensionFolder}
        </button>
      </div>
    </header>
    <div className="browser-chrome-install-body">
      {feedback === 'copied' && <p className="browser-chrome-test-success" role="status">
        {t.copied} <code>{chromeExtensionsPage}</code>
      </p>}
      {feedback && feedback !== 'copied' && <p role="alert">{t[feedback]}</p>}
      <p>{t.extensionPurpose}</p>
      <p>{t.reloadExtension}</p>
      <details id="chrome-extension-install-steps">
        <summary className="browser-chrome-install-summary">
          <ChevronDownIcon aria-hidden="true" />{t.installSteps}
        </summary>
        <ol className="browser-chrome-install-steps">
          <li>{t.openManagement}</li>
          <li>{t.loadUnpacked}</li>
          <li>{t.pinExtension}</li>
        </ol>
      </details>
    </div>
  </section>;
}

type ConnectionResult = 'connected' | 'disconnected' | 'connectionFailed';

function ChromeConnectionRow({ variant, control, children }: {
  variant: 'extension' | 'cdp';
  control: BrowserControl;
  children: React.ReactNode;
}) {
  const t = labels[useLanguage()];
  const isCdp = variant === 'cdp';
  const id = 'chrome-' + variant + '-connection';
  const [expanded, setExpanded] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ConnectionResult>();
  const connected = isCdp ? result === 'connected' : control.view?.chrome.connected;
  const verified = result === 'connected' && connected;
  const error = result === 'connectionFailed' || (result === 'disconnected' && !connected) ? result : undefined;
  const title = isCdp ? t.cdpConnection : t.extensionConnection;
  const testTitle = isCdp ? t.testCdp : t.testExtension;

  async function testConnection() {
    setTesting(true);
    setResult(undefined);
    try {
      if (isCdp) {
        await window.harness.browser.control.testCdp();
        setResult('connected');
      } else {
        const next = await control.refresh({ reportFailure: false });
        setResult(next ? next.chrome.connected ? 'connected' : 'disconnected' : 'connectionFailed');
      }
    } catch { setResult(isCdp ? 'disconnected' : 'connectionFailed'); }
    finally { setTesting(false); }
  }

  return <div className="browser-chrome-connection-group" role="group" aria-label={title}
    data-result={verified ? 'connected' : error}>
    <div className="browser-chrome-connection-row">
      <button type="button" id={id + '-toggle'} className="browser-chrome-connection-toggle"
        aria-expanded={expanded} aria-controls={id + '-details'} onClick={() => setExpanded(value => !value)}>
        <ChevronDownIcon aria-hidden="true" />
        <span>{title}</span>
        {!isCdp && <span className="browser-chrome-recommended">{t.recommended}</span>}
      </button>
      <div className="browser-settings-actions">
        <span className="browser-chrome-test-success" role="status">
          {verified && <><CheckCircleIcon aria-hidden="true" />{isCdp ? t.cdpConnected : t.connected}</>}
        </span>
        <button id={'test-' + id} type="button" className="browser-settings-action"
          aria-label={testTitle} title={testTitle} aria-busy={testing} disabled={(!isCdp && control.pending) || testing}
          onClick={() => void testConnection()}>
          <ArrowPathIcon aria-hidden="true" />{t.testConnection}
        </button>
      </div>
    </div>
    {error && <p className="browser-chrome-test-error" role="alert">
      <ExclamationTriangleIcon aria-hidden="true" />{isCdp ? t.cdpDisconnected : t[error]}
    </p>}
    <div id={id + '-details'} hidden={!expanded}>{children}</div>
  </div>;
}

function ChromeConnectionSettings({ control }: { control: BrowserControl }) {
  const t = labels[useLanguage()];
  const automatic = control.view?.automaticPairing;
  const [failure, setFailure] = useState(false);

  return <section className="browser-settings-card" id="browser-chrome-connections" aria-labelledby="chrome-connections-title">
    <header className="browser-settings-heading">
      <div>
        <h2 id="chrome-connections-title"><WindowIcon aria-hidden="true" />{t.chromeControl}</h2>
        <p>{t.chromeControlDescription}</p>
      </div>
    </header>
    <ChromeConnectionRow variant="extension" control={control}>
      {automatic?.available && <div className="browser-chrome-extra-settings">
        <div className="browser-settings-row">
          <div><span id="chrome-automatic-pairing-label">{t.automaticPairing}</span><p>{t.automaticHelp}</p></div>
          <BrowserSettingsSwitch id="chrome-automatic-pairing" aria-labelledby="chrome-automatic-pairing-label"
            aria-checked={automatic.enabled} disabled={control.pending} onClick={async () => {
              setFailure(false);
              if (await control.setAutomaticPairing(!automatic.enabled) === false) setFailure(true);
            }} />
        </div>
        {failure && <p role="alert" className="browser-chrome-test-error">{t.automaticFailed}</p>}
      </div>}
      <ChromeConnection control={control} presentation="settings" />
    </ChromeConnectionRow>
    <ChromeConnectionRow variant="cdp" control={control}>
      <div className="browser-chrome-extra-settings browser-chrome-cdp-details">
        <p>{t.cdpHelp}</p>
        <ol>
          <li>{t.cdpEnable} <code>chrome://inspect/#remote-debugging</code></li>
          <li>{t.cdpAuthorize}</li>
        </ol>
      </div>
    </ChromeConnectionRow>
  </section>;
}

function SearchSettings() {
  const language = useLanguage();
  const t = labels[language];
  const { browserSearchTemplate } = usePreferences();
  const preset = browserSearchPresets.find(item => item.template === browserSearchTemplate);
  const storedMode = preset?.id ?? (browserSearchTemplate ? 'custom' : browserSearchTemplate === '' ? 'off' : '');
  const [editing, edit] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, lock] = useState(false);
  const [error, report] = useState<'invalid' | 'failure'>();
  const mode = editing ? 'custom' : storedMode;
  const value = editing ? draft : browserSearchTemplate ?? '';
  async function save(template: string) {
    if (saving) return;
    lock(true);
    report(undefined);
    try {
      await savePreferences({ browserSearchTemplate: template });
      edit(false);
    } catch {
      report('failure');
    } finally {
      lock(false);
    }
  }

  return <form id="browser-search-settings" noValidate onSubmit={event => {
    event.preventDefault();
    const template = value.trim();
    if (!template || !validBrowserSearchTemplate(template)) { report('invalid'); return; }
    void save(template);
  }}>
    <div className="browser-settings-row">
      <label htmlFor="browser-search-engine" title={t.searchHelp}>{t.search}</label>
      <BrowserSettingsSelect id="browser-search-engine" value={mode} disabled={saving} onChange={event => {
        const selected = event.target.value;
        report(undefined);
        if (selected === 'custom') {
          setDraft(storedMode === 'custom' ? browserSearchTemplate ?? '' : '');
          edit(true);
        } else {
          const next = selected === 'off' ? '' : browserSearchPresets.find(item => item.id === selected)?.template;
          if (next === browserSearchTemplate) edit(false);
          else if (next !== undefined) void save(next);
        }
      }}>
        <option value="" disabled>{t.unset}</option>
        {browserSearchPresets.map(item => <option key={item.id} value={item.id}>{item.name[language]}</option>)}
        <option value="custom">{t.custom}</option>
        <option value="off">{t.off}</option>
      </BrowserSettingsSelect>
    </div>
    {mode === 'custom' && <div className="browser-settings-row browser-custom-search">
      <div>
        <label htmlFor="browser-search-template">{t.address}</label>
        <p id="browser-search-note">{t.template}</p>
      </div>
      <div className="browser-settings-actions">
        <input id="browser-search-template" type="url" value={value} autoComplete="off" spellCheck={false}
          maxLength={browserSearchTemplateLimit} disabled={saving} placeholder="https://search.lan/search?q={query}"
          aria-describedby="browser-search-note" aria-invalid={error === 'invalid'}
          onChange={event => { edit(true); setDraft(event.target.value); report(undefined); }} />
        <button id="browser-search-save" type="submit" disabled={saving || value.trim() === browserSearchTemplate}>{t.save}</button>
      </div>
    </div>}
    {error && <p className="browser-settings-feedback" role="alert">{t[error]}</p>}
  </form>;
}

export function BrowserSettings({ control, disabled, onManage }: {
  control: BrowserControl; disabled: boolean;
  onManage(view: 'history' | 'downloads'): void;
}) {
  const t = labels[useLanguage()];
  const preferences = usePreferences();
  const [toggleBusy, lockToggle] = useState(false);
  const [linkBusy, lockLinks] = useState(false);
  const [limitBusy, lockLimit] = useState(false);
  const [draft, editLimit] = useState<string>();
  const [error, report] = useState<'control' | 'links' | 'limit'>();
  const limit = preferences.browserTabLimit;
  async function saveLimit() {
    if (draft === undefined || limitBusy) return;
    const parsed = draft.trim() ? Number(draft) : limit;
    const next = Number.isFinite(parsed) ? Math.max(browserTabLimit.min, Math.min(browserTabLimit.max, Math.round(parsed))) : limit;
    editLimit(undefined);
    if (next === limit) return;
    lockLimit(true);
    report(undefined);
    try { await savePreferences({ browserTabLimit: next }); }
    catch { report('limit'); }
    finally { lockLimit(false); }
  }
  const links = [
    { key: 'browserWebLinkTarget', label: t.web, hint: t.webHelp, system: t.system },
    { key: 'browserHtmlLinkTarget', label: t.html, hint: t.htmlHelp, system: t.systemHtml },
  ] as const;

  return <>
    <section className="browser-settings-card" id="browser-assistant-control">
      <header className="browser-settings-heading browser-settings-heading-control">
        <div>
          <h2 id="browser-embedded-control-title"><GlobeAltIcon aria-hidden="true" />{t.control}</h2>
          <p id="browser-embedded-control-description">{t.controlDescription}</p>
        </div>
        <BrowserSettingsSwitch id="browser-control-toggle" aria-labelledby="browser-embedded-control-title"
          aria-describedby="browser-embedded-control-description" aria-checked={!!control.view?.embeddedAllowed}
          aria-busy={toggleBusy || control.pending}
          disabled={disabled || toggleBusy || control.pending || !control.view} onClick={async () => {
            if (!control.view) return;
            lockToggle(true);
            report(undefined);
            try { if (!await control.setEmbeddedAllowed(!control.view.embeddedAllowed)) report('control'); }
            catch { report('control'); }
            finally { lockToggle(false); }
          }} />
      </header>
      {error === 'control' && <p className="browser-settings-feedback" role="alert">{t.failure}</p>}
      {(control.view?.switching || !control.view) && <BrowserControlFeedback control={control} />}
    </section>
    <ChromeExtensionInstall version={control.view?.bundledExtensionVersion} />
    <ChromeConnectionSettings key={control.sessionId} control={control} />
    <section className="browser-settings-card" id="browser-link-settings">
      <header className="browser-settings-heading"><h2><ArrowTopRightOnSquareIcon aria-hidden="true" />{t.linkTargets}</h2></header>
      <div className="browser-settings-card-body">
        {links.map(item => <div className="browser-settings-row" key={item.key}>
          <label htmlFor={item.key} title={item.hint}>{item.label}</label>
          <BrowserSettingsSelect id={item.key} value={preferences[item.key]} disabled={linkBusy} onChange={async event => {
            const value = event.target.value;
            if (value !== BrowserLinkTarget.Embedded && value !== BrowserLinkTarget.Chrome && value !== BrowserLinkTarget.System) return;
            lockLinks(true);
            report(undefined);
            try { await savePreferences({ [item.key]: value }); }
            catch { report('links'); }
            finally { lockLinks(false); }
          }}>
            <option value={BrowserLinkTarget.Embedded}>{t.embedded}</option>
            <option value={BrowserLinkTarget.Chrome}>{t.chrome}</option>
            <option value={BrowserLinkTarget.System}>{item.system}</option>
          </BrowserSettingsSelect>
        </div>)}
        {error === 'links' && <p className="browser-settings-feedback" role="alert">{t.failure}</p>}
      </div>
    </section>
    <section className="browser-settings-card" id="browser-embedded-settings">
      <header className="browser-settings-heading"><h2><WindowIcon aria-hidden="true" />{t.builtIn}</h2></header>
      <div className="browser-settings-card-body">
        <SearchSettings />
        <BrowserProfileSettings />
        <div className="browser-settings-row">
          <div><label htmlFor="browser-tab-limit">{t.limit}</label><p id="browser-tab-limit-description">{t.limitHelp}</p>
            {error === 'limit' && <p role="alert">{t.failure}</p>}</div>
          <input id="browser-tab-limit" type="number" min={browserTabLimit.min} max={browserTabLimit.max} step={1}
            value={draft ?? String(limit)} aria-describedby="browser-tab-limit-description" disabled={limitBusy}
            onChange={event => editLimit(event.target.value)} onBlur={() => void saveLimit()}
            onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
        </div>
        <div className="browser-settings-row">
          <span id="browser-history-label">{t.history}</span>
          <button id="manage-browser-history" type="button" aria-describedby="browser-history-label"
            onClick={() => onManage('history')}>{t.manage}</button>
        </div>
        <BrowserDownloadLocationSettings />
        <div className="browser-settings-row">
          <span id="browser-downloads-label">{t.downloads}</span>
          <button id="manage-browser-downloads" type="button" aria-describedby="browser-downloads-label"
            onClick={() => onManage('downloads')}>{t.manage}</button>
        </div>
      </div>
    </section>
  </>;
}
