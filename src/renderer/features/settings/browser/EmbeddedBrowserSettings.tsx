import { WindowIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';

import { browserSearchPresets, browserSearchTemplateLimit, browserTabLimit, validBrowserSearchTemplate } from '@shared/browser/browser.js';
import { savePreferences, usePreferences } from '@/services/rendererPreferences';
import { useLanguage } from '@/services/i18n';
import { BrowserSettingsSelect } from '../browser-settings-controls';
import { BrowserDownloadLocationSettings } from './browser-downloads';
import { BrowserProfileSettings } from './browser-profiles';
import { WebpageEmbedSettingsRow } from './WebpageEmbedSettingsRow';
import './embedded-browser-settings.css';

const labels = {
  zh: {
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

export function EmbeddedBrowserSettings({ onManage, limitError, onLimitError }: {
  onManage(view: 'history' | 'downloads'): void;
  limitError: boolean;
  onLimitError(failed: boolean): void;
}) {
  const t = labels[useLanguage()];
  const [limitBusy, lockLimit] = useState(false);
  const [draft, editLimit] = useState<string>();
  const limit = usePreferences().browserTabLimit;
  async function saveLimit() {
    if (draft === undefined || limitBusy) return;
    const parsed = draft.trim() ? Number(draft) : limit;
    const next = Number.isFinite(parsed) ? Math.max(browserTabLimit.min, Math.min(browserTabLimit.max, Math.round(parsed))) : limit;
    editLimit(undefined);
    if (next === limit) return;
    lockLimit(true);
    onLimitError(false);
    try { await savePreferences({ browserTabLimit: next }); }
    catch { onLimitError(true); }
    finally { lockLimit(false); }
  }

  return <section className="browser-settings-card" id="browser-embedded-settings">
    <header className="browser-settings-heading"><h2><WindowIcon aria-hidden="true" />{t.builtIn}</h2></header>
    <div className="browser-settings-card-body">
      <WebpageEmbedSettingsRow />
      <SearchSettings />
      <BrowserProfileSettings />
      <div className="browser-settings-row">
        <div><label htmlFor="browser-tab-limit">{t.limit}</label><p id="browser-tab-limit-description">{t.limitHelp}</p>
          {limitError && <p role="alert">{t.failure}</p>}</div>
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
  </section>;
}
