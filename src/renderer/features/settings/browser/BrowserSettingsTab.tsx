import { ArrowTopRightOnSquareIcon, GlobeAltIcon, WindowIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';

import { browserSearchPresets, browserSearchTemplateLimit, browserTabLimit, validBrowserSearchTemplate } from '@shared/browser/browser.js';
import { BrowserLinkTarget } from '@shared/app/preferences.js';
import { BrowserDownloadLocationSettings } from './browser-downloads';
import { BrowserSettingsSelect, BrowserSettingsSwitch } from './browser-settings-controls';
import { useLanguage } from '@/services/i18n';
import { savePreferences, usePreferences } from '@/services/rendererPreferences';
import './browser-settings.css';

const labels = {
  zh: {
    control: '允许助手控制内置浏览器', controlDescription: '适用于当前语言模型。助手操作网页前需获得确认。',
    linkTargets: '消息链接打开位置', web: '网页链接', html: '本地 HTML 文件', embedded: '内置浏览器', system: '系统默认浏览器', systemHtml: '系统默认应用',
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
    controlDescription: 'Applies to the current language model. Browser actions require approval.',
    linkTargets: 'Open links from messages in', web: 'Web links', html: 'Local HTML files', embedded: 'Built-in browser', system: 'System default browser', systemHtml: 'System default app',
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

export function BrowserSettings({ enabled, disabled, onControl, onManage }: {
  enabled: boolean; disabled: boolean; onControl(enabled: boolean): Promise<void>;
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
          aria-describedby="browser-embedded-control-description" aria-checked={enabled} aria-busy={toggleBusy}
          disabled={disabled || toggleBusy} onClick={async () => {
            lockToggle(true);
            report(undefined);
            try { await onControl(!enabled); }
            catch { report('control'); }
            finally { lockToggle(false); }
          }} />
      </header>
      {error === 'control' && <p className="browser-settings-feedback" role="alert">{t.failure}</p>}
    </section>
    <section className="browser-settings-card" id="browser-link-settings">
      <header className="browser-settings-heading"><h2><ArrowTopRightOnSquareIcon aria-hidden="true" />{t.linkTargets}</h2></header>
      <div className="browser-settings-card-body">
        {links.map(item => <div className="browser-settings-row" key={item.key}>
          <label htmlFor={item.key} title={item.hint}>{item.label}</label>
          <BrowserSettingsSelect id={item.key} value={preferences[item.key]} disabled={linkBusy} onChange={async event => {
            const value = event.target.value;
            if (value !== BrowserLinkTarget.Embedded && value !== BrowserLinkTarget.System) return;
            lockLinks(true);
            report(undefined);
            try { await savePreferences({ [item.key]: value }); }
            catch { report('links'); }
            finally { lockLinks(false); }
          }}>
            <option value={BrowserLinkTarget.Embedded}>{t.embedded}</option>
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
