import {
  ArrowTopRightOnSquareIcon,
  ChevronDownIcon,
  FolderOpenIcon,
  GlobeAltIcon,
  PuzzlePieceIcon,
  WindowIcon,
} from '@heroicons/react/24/outline';
import { useState } from 'react';

import { browserSearchPresets, browserSearchTemplateLimit, browserTabLimit, chromeSetupAddresses, validBrowserSearchTemplate } from '@shared/browser/browser.js';
import { BrowserLinkTarget } from '@shared/app/preferences.js';
import { PRODUCT_NAME } from '@shared/productMetadata.js';
import { BrowserControlFeedback, type BrowserControl } from '@/features/browser/BrowserControl';
import { BrowserDownloadLocationSettings } from './browser-downloads';
import { BrowserProfileSettings } from './browser-profiles';
import { BrowserSettingsSelect, BrowserSettingsSwitch } from './browser-settings-controls';
import { ChromeConnectionSettings } from './chrome-connections';
import { WebpageEmbedSettingsRow } from './WebpageEmbedSettingsRow';
import { useLanguage } from '@/services/i18n';
import { useToast } from '@/app/shell/toast-context';
import { savePreferences, usePreferences } from '@/services/rendererPreferences';
import './browser-settings.css';

const labels = {
  zh: {
    control: '允许助手控制内置浏览器', controlDescription: '开启后默认使用内置浏览器，关闭后使用 Chrome。也可以在对话中明确指定 Chrome。',
    chromeInstall: '安装 Chrome 扩展', extensionPage: '打开扩展管理页', extensionFolder: '打开扩展文件夹',
    extensionVersion: '随包扩展版本', versionUnavailable: '暂不可用',
    versionHelp: '已安装版本可在 Chrome 扩展管理页的「详情」中查看。',
    extensionPurpose: '保持桌面应用运行，点击 Chrome 工具栏中的扩展图标即可在侧栏对话。如果只想聊天，无需配置下方的网页控制。',
    installSteps: '安装与更新步骤',
    installInstructions: '首次安装：\n（1）点击“打开扩展管理页”，将复制的地址粘贴到 Chrome 地址栏并打开，再开启“开发者模式”。\n（2）点击“打开扩展文件夹”，在 Chrome 扩展管理页选择“加载已解压的扩展程序”，并选中打开的扩展文件夹。\n（3）点击 Chrome 右上角的“扩展程序”找到此扩展。可点击图钉将它固定到工具栏。\n\n核对版本与更新：\n在扩展管理页找到此扩展，点击“详情”查看“版本”，与本页的扩展版本核对。升级后若无法连接，先重新加载扩展。仍无法连接时，移除旧扩展，再按上述步骤从当前扩展文件夹安装。',
    reloadExtension: '应用升级后若无法连接，请先重新加载扩展，仍无法连接时再重装。可在 Chrome 扩展管理页的“详情”中核对版本。',
    copied: '管理页地址已复制，请粘贴到 Chrome 地址栏并回车。',
    copiedChromeClosed: '管理页地址已复制。请手动打开 Chrome，再将地址粘贴到地址栏。',
    revealFailed: '无法打开随应用提供的扩展文件夹。', copyFailed: '无法复制 Chrome 扩展管理页地址。',
    linkTargets: '消息链接打开位置', web: '网页链接', html: '本地 HTML 文件',
    chrome: 'Google Chrome', system: '系统默认浏览器', systemHtml: '系统默认应用',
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
    chromeInstall: 'Install the Chrome extension', extensionPage: 'Open extensions page', extensionFolder: 'Open extension folder',
    extensionVersion: 'Bundled extension version', versionUnavailable: 'Unavailable',
    versionHelp: 'See the installed version under Details on the Chrome extensions page.',
    extensionPurpose: 'Keep the desktop app running and click the extension icon in the Chrome toolbar to chat in the side panel. Chat works without setting up page control.',
    installSteps: 'Installation and update instructions',
    installInstructions: 'First-time installation:\n(1) Select Open extensions page, paste the copied address into Chrome’s address bar and open it, then enable Developer mode.\n(2) Select Open extension folder, select “Load unpacked” on the Chrome extensions page, and select the folder that opened.\n(3) Select “Extensions” at the top right of Chrome to find this extension. Use the pin icon to keep it in the toolbar.\n\nChecking the version and updating:\nFind this extension on the extensions page and select Details → Version to compare it with the extension version shown here. If it cannot connect after an app upgrade, reload it first. If it still cannot connect, remove it, then follow the installation steps above using the current extension folder.',
    reloadExtension: 'If the extension cannot connect after an app update, reload it first. Reinstall it if the issue persists. Check the version under Details on Chrome’s extensions page.',
    copied: 'Extensions page address copied. Paste it into the Chrome address bar and press Enter.',
    copiedChromeClosed: 'Extensions page address copied. Open Chrome, then paste it into the address bar.',
    revealFailed: 'Could not open the bundled extension folder.', copyFailed: 'Could not copy the Chrome extensions page address.',
    linkTargets: 'Open links from messages in', web: 'Web links', html: 'Local HTML files',
    chrome: 'Google Chrome', system: 'System default browser', systemHtml: 'System default app',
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

function ChromeExtensionInstall({ version }: { version?: string }) {
  const t = labels[useLanguage()];
  const showToast = useToast();
  const [copying, setCopying] = useState(false);
  const [revealing, setRevealing] = useState(false);

  async function copyPageAddress() {
    setCopying(true);
    try {
      const opened = await window.harness.browser.control.openChromeSetup('extensions');
      showToast(`${opened ? t.copied : t.copiedChromeClosed} ${chromeSetupAddresses.extensions}`, 'success');
    } catch { showToast(t.copyFailed, 'error'); }
    finally { setCopying(false); }
  }

  async function revealFolder() {
    setRevealing(true);
    if (!await window.harness.browser.control.revealExtension().catch(() => false)) showToast(t.revealFailed, 'error');
    setRevealing(false);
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
      <p>{t.extensionPurpose}</p>
      <p>{t.reloadExtension}</p>
      <details id="chrome-extension-install-steps">
        <summary className="browser-chrome-install-summary">
          <ChevronDownIcon aria-hidden="true" />{t.installSteps}
        </summary>
        <p className="browser-chrome-install-steps">{t.installInstructions}</p>
      </details>
    </div>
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
    <ChromeConnectionSettings control={control} />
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
            <option value={BrowserLinkTarget.Embedded}>{PRODUCT_NAME}</option>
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
        <WebpageEmbedSettingsRow />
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
