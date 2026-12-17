import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { MAX_OUTBOUND_TARGET, normalizeOutboundTarget } from '@shared/network/outbound-headers.js';
import { isWebFetchMode, maxWebSearchApiKeyLength, normalizeWebSearchApiKey, WebFetchMode, type WebSearchEndpoints,
  type WebSearchSettings } from '@shared/plugins/web-search.js';
import { useLanguage } from '@/services/i18n';
import type { WebSearchSettingsControl } from './useWebSearchSettings';
import './web-search-settings.css';

const copy = {
  zh: {
    searchEndpoint: '网页搜索提供方', fetchEndpoint: '网页获取提供方',
    disabled: '停用', direct: '本机直接获取', endpoint: 'DeepSeek 兼容服务', address: '服务地址',
    hint: '使用兼容服务时，填写完整的操作端点。可为每个地址单独保存 API Key。停用服务或更改地址会移除该密钥。',
    searchHint: '向服务发送搜索词并获取来源。', fetchHint: '获取 HTTP(S) 网页正文。',
    directHint: '从本机获取网页正文，无需 API Key。',
    apiKey: 'API Key', optionalKey: '选填', keepKey: '留空保留已保存的密钥', clearKey: '移除已保存的密钥',
    invalidKey: '请输入不含空格的 API Key。',
    loading: '正在读取网页工具设置…', loadFailed: '无法读取网页工具设置。', retry: '重试',
    invalid: '请输入不含凭据、查询参数或片段的 HTTP(S) 地址。',
    cancel: '取消更改', save: '保存', saving: '正在保存…', saved: '网页工具设置已保存。',
    failed: '无法保存网页工具设置，请稍后重试。', busy: '当前操作结束后可修改网页工具设置。',
  },
  en: {
    searchEndpoint: 'Web search provider', fetchEndpoint: 'Web fetch provider',
    disabled: 'Off', direct: 'Direct fetch', endpoint: 'DeepSeek-compatible service', address: 'Service endpoint',
    hint: 'For a compatible service, enter the full endpoint. You can save a separate API key for each endpoint. Turning a service off or changing its endpoint clears the key.',
    searchHint: 'Send search terms to the service and receive sources.', fetchHint: 'Retrieve content from HTTP(S) pages.',
    directHint: 'Fetch pages from this device without an API key.',
    apiKey: 'API key', optionalKey: 'Optional', keepKey: 'Leave blank to keep the saved key', clearKey: 'Remove the saved key',
    invalidKey: 'Enter an API key without spaces.',
    loading: 'Loading web tool settings…', loadFailed: 'Could not load web tool settings.', retry: 'Retry',
    invalid: 'Enter an HTTP(S) endpoint without credentials, a query, or a fragment.',
    cancel: 'Discard changes', save: 'Save', saving: 'Saving…', saved: 'Web tool settings saved.',
    failed: 'Could not save web tool settings. Try again.', busy: 'Wait for the current operation to finish before editing web tools.',
  },
};

type Field = keyof WebSearchEndpoints;
type EndpointDraft = { mode: WebFetchMode; url: string; apiKey: string; clearKey: boolean };
type Draft = Record<Field, EndpointDraft>;
const fields: readonly Field[] = ['searchEndpoint', 'fetchEndpoint'];
const editableEndpoint = (url: string, mode: WebFetchMode = url ? WebFetchMode.Service : WebFetchMode.Off): EndpointDraft =>
  ({ mode, url, apiKey: '', clearKey: false });
const draftFrom = ({ searchEndpoint, fetchEndpoint, fetchMode }: WebSearchSettings): Draft => ({
  searchEndpoint: editableEndpoint(searchEndpoint), fetchEndpoint: editableEndpoint(fetchEndpoint, fetchMode),
});
const endpointFrom = ({ mode, url }: EndpointDraft) => mode === WebFetchMode.Service
  ? (normalizeOutboundTarget(url) ? new URL(url.trim()).href : undefined) : '';

export function WebSearchSettingsPanel({ busy, footer, editing, control }: {
  busy: boolean; footer?: HTMLElement | null; editing(value: boolean): void; control: WebSearchSettingsControl;
}) {
  const t = copy[useLanguage()];
  const { settings: saved, saving, loadFailed, retry, save: saveSettings } = control;
  const [edits, setEdits] = useState<Draft>();
  const [status, setStatus] = useState<'saved' | 'failed'>();
  const firstField = useRef<HTMLSelectElement>(null);
  const savedDraft = saved && draftFrom(saved);
  const draft = edits ?? savedDraft;
  const endpoints = draft && { searchEndpoint: endpointFrom(draft.searchEndpoint), fetchEndpoint: endpointFrom(draft.fetchEndpoint) };
  const dirty = !!edits && !!savedDraft && !!endpoints && fields.some(key =>
    edits[key].mode !== savedDraft[key].mode || (edits[key].mode === WebFetchMode.Service &&
      (endpoints[key] !== savedDraft[key].url || !!edits[key].apiKey.trim() || edits[key].clearKey)));
  const loaded = saved !== undefined;
  useEffect(() => { editing(dirty); }, [dirty, editing]);
  useEffect(() => { if (loaded) firstField.current?.focus({ preventScroll: true }); }, [loaded]);

  if (loadFailed) return <div className="settings-card">
    <p role="alert">{t.loadFailed}</p><button type="button" className="secondary-action" onClick={retry}>{t.retry}</button>
  </div>;
  if (!draft || !saved || !endpoints) return <p role="status">{t.loading}</p>;

  const disabled = busy || saving;
  const invalid = fields.some(key => endpoints[key] === undefined);
  const invalidKey = fields.some(key => draft[key].mode === WebFetchMode.Service && normalizeWebSearchApiKey(draft[key].apiKey) === undefined);
  const update = (next?: Draft) => { setEdits(next); setStatus(undefined); };
  async function save(value: Draft) {
    if (!dirty || disabled || invalid || invalidKey) return;
    const updateKey = ({ mode, apiKey, clearKey }: EndpointDraft) =>
      mode === WebFetchMode.Service ? (clearKey ? '' : apiKey.trim() || undefined) : undefined;
    setStatus(undefined);
    try {
      await saveSettings({
        searchEndpoint: value.searchEndpoint.mode === WebFetchMode.Service ? value.searchEndpoint.url : '',
        fetchEndpoint: value.fetchEndpoint.mode === WebFetchMode.Service ? value.fetchEndpoint.url : '',
        fetchMode: value.fetchEndpoint.mode,
        searchApiKey: updateKey(value.searchEndpoint),
        fetchApiKey: updateKey(value.fetchEndpoint),
      });
      setEdits(undefined);
      setStatus('saved');
    } catch {
      setStatus('failed');
    }
  }

  const actions = <div className="language-model-footer">
    <button type="button" disabled={!edits || saving} onClick={() => update()}>{t.cancel}</button>
    <button id="save-web-search-settings" type="submit" form="web-search-settings" disabled={!dirty || disabled || invalid || invalidKey}
      aria-busy={saving}>
      {saving ? t.saving : t.save}
    </button>
  </div>;
  return <>
    <form id="web-search-settings" onSubmit={event => { event.preventDefault(); void save(draft); }}>
      <p>{t.hint}</p>
      {fields.map(key => {
        const { mode, url, apiKey, clearKey } = draft[key];
        const search = key === 'searchEndpoint';
        const service = mode === WebFetchMode.Service;
        const id = search ? 'web-search-provider' : 'web-fetch-provider';
        const hint = search ? t.searchHint : mode === WebFetchMode.Direct ? t.directHint : t.fetchHint;
        const hasKey = (search ? saved.hasSearchApiKey : saved.hasFetchApiKey) &&
          endpoints[key] === saved[key];
        return <section className="settings-card" key={key}>
          <div className="settings-row">
            <div><label htmlFor={id}>{t[key]}</label><p id={id + '-hint'}>{hint}</p></div>
            <select id={id} ref={search ? firstField : undefined} value={mode} disabled={disabled} aria-describedby={id + '-hint'}
              data-dialog-focus={search ? '' : undefined}
              onChange={event => {
                const next = event.currentTarget.value;
                if (isWebFetchMode(next) && (!search || next !== WebFetchMode.Direct))
                  update({ ...draft, [key]: editableEndpoint(url, next) });
              }}>
              <option value={WebFetchMode.Off}>{t.disabled}</option>
              {!search && <option value={WebFetchMode.Direct}>{t.direct}</option>}
              <option value={WebFetchMode.Service}>{t.endpoint}</option>
            </select>
          </div>
          {service && <div className="settings-row">
            <label htmlFor={id + '-endpoint'}>{t.address}</label>
            <input id={id + '-endpoint'} type="url" maxLength={MAX_OUTBOUND_TARGET} value={url} disabled={disabled} required
              onChange={event => update({ ...draft, [key]: editableEndpoint(event.currentTarget.value, mode) })} />
          </div>}
          {service && <div className="settings-row">
            <label htmlFor={id + '-key'}>{t.apiKey}</label>
            <input id={id + '-key'} type="password" autoComplete="new-password" maxLength={maxWebSearchApiKeyLength}
              value={apiKey} disabled={disabled || clearKey} placeholder={hasKey ? t.keepKey : t.optionalKey}
              onChange={event => update({ ...draft, [key]: { ...draft[key], apiKey: event.currentTarget.value } })} />
          </div>}
          {service && hasKey && <div className="settings-row">
            <label htmlFor={id + '-clear-key'}>{t.clearKey}</label>
            <input id={id + '-clear-key'} type="checkbox" role="switch" className="pref-switch" checked={clearKey} disabled={disabled}
              onChange={event => update({ ...draft, [key]: { ...draft[key], apiKey: '', clearKey: event.currentTarget.checked } })} />
          </div>}
        </section>;
      })}
      {dirty && invalid && <p>{t.invalid}</p>}
      {dirty && invalidKey && <p>{t.invalidKey}</p>}
      {busy && <p role="status">{t.busy}</p>}
      {status === 'saved' && <p role="status">{t.saved}</p>}
      {status === 'failed' && <p role="alert">{t.failed}</p>}
    </form>
    {footer ? createPortal(actions, footer) : actions}
  </>;
}
