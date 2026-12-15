import { CodeBracketSquareIcon, PlusIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useEffect, useRef, useState } from 'react';
import {
  MAX_OUTBOUND_HEADERS, MAX_OUTBOUND_NAME, MAX_OUTBOUND_RULES, MAX_OUTBOUND_TARGET,
  normalizeOutboundHeaderName, normalizeOutboundHeaderValue, normalizeOutboundTarget,
  type OutboundHeaderSettings as StoredSettings, type OutboundHeaderUpdate,
} from '@shared/network/outbound-headers.js';
import { MAX_LANGUAGE_HEADER_VALUE } from '@shared/providers/language-models.js';
import { i18nService } from '@/services/i18n';
import { OutboundHeaderPolicyDialog, policyCopy } from './outbound-header-policy';
import './outbound-header-settings.css';

const copy = {
  zh: {
    title: '出站请求头规则', manage: '管理规则', saved: '出站请求头规则已保存。',
    summary: '为匹配的模型、语音和已启用的 HTTP MCP 请求添加自定义请求头。',
    targetHint: '请输入带协议的 HTTP 或 HTTPS 地址，可加路径前缀。同源且路径匹配的请求才会使用这些请求头。',
    enabled: '启用出站请求头规则', ruleEnabled: '启用此规则', addRule: '添加规则', removeRule: '删除规则', rule: '规则',
    ruleName: '规则名称', target: '目标地址', headers: '请求头', headerName: '请求头名称', headerValue: '请求头值',
    savedValue: '•••••• 留空保留已保存的值', addHeader: '添加请求头', removeHeader: '删除请求头',
    empty: '尚未配置出站请求头规则。', loading: '正在读取规则…', loadError: '无法读取出站请求头规则。', retry: '重试',
    save: '保存规则', saving: '正在保存…', close: '关闭', cancel: '取消', discard: '放弃尚未保存的规则变更？',
    busy: '请先等待当前操作结束，或处理其他页面尚未保存的更改。',
    invalidName: '请输入规则名称。', invalidTarget: '请输入有效的 HTTP 或 HTTPS 地址。地址不能包含凭据、查询参数或片段。',
    invalidHeaders: '请输入有效且不重复的请求头名称。认证和连接控制请求头不可设置。',
    invalidValue: '请输入有效的请求头值。新增或更改目标地址、请求头名称后，需要重新输入对应的值。',
    noHeaders: '请至少添加一个请求头。', saveError: '无法保存出站请求头规则。请检查配置后重试。',
  },
  en: {
    title: 'Outbound request header rules', manage: 'Manage rules', saved: 'Outbound header rules saved.',
    summary: 'Add custom headers to matching model, speech, and enabled HTTP MCP requests.',
    targetHint: 'Use an absolute HTTP or HTTPS URL with an optional path prefix. Headers apply to requests with the same origin and a matching path.',
    enabled: 'Enable outbound header rules', ruleEnabled: 'Enable this rule', addRule: 'Add rule', removeRule: 'Delete rule', rule: 'Rule',
    ruleName: 'Rule name', target: 'Target URL', headers: 'Headers', headerName: 'Header name', headerValue: 'Header value',
    savedValue: '•••••• Leave blank to keep the saved value', addHeader: 'Add header', removeHeader: 'Delete header',
    empty: 'No outbound header rules configured.', loading: 'Loading rules…', loadError: 'Could not load outbound header rules.', retry: 'Retry',
    save: 'Save rules', saving: 'Saving…', close: 'Close', cancel: 'Cancel', discard: 'Discard unsaved rule changes?',
    busy: 'Wait for the current operation to finish or resolve unsaved changes on other pages.',
    invalidName: 'Enter a rule name.', invalidTarget: 'Enter a valid HTTP or HTTPS URL without credentials, a query or a fragment.',
    invalidHeaders: 'Enter valid, unique header names. Authentication and connection-control headers are reserved.',
    invalidValue: 'Enter a valid header value. Reenter the value when adding a header or changing a target URL or header name.',
    noHeaders: 'Add at least one header.', saveError: 'Could not save the outbound header rules. Check the configuration and try again.',
  },
};

interface DraftHeader { key: string; name: string; value: string }
interface DraftRule { key: string; id?: string; name: string; target: string; enabled: boolean; headers: DraftHeader[] }
interface Draft { enabled: boolean; rules: DraftRule[] }

function header(name = ''): DraftHeader {
  return { key: crypto.randomUUID(), name, value: '' };
}

function createDraft(settings: StoredSettings): Draft {
  return {
    enabled: settings.enabled,
    rules: settings.rules.map(({ headerNames, ...rule }) => ({
      ...rule, key: rule.id, headers: headerNames.map(name => header(name)),
    })),
  };
}

function savedHeaderNames(settings: StoredSettings | undefined, rule: DraftRule, target: string | undefined) {
  return settings?.rules.find(item => item.id === rule.id && item.target === target)?.headerNames ?? [];
}

type RuleError = 'invalidName' | 'invalidTarget' | 'invalidHeaders' | 'invalidValue' | 'noHeaders';

function toRule(rule: DraftRule, stored: StoredSettings): OutboundHeaderUpdate['rules'][number] | RuleError {
  const name = rule.name.trim();
  const target = normalizeOutboundTarget(rule.target);
  if (!name) return 'invalidName';
  if (!target) return 'invalidTarget';
  if (!rule.headers.length) return 'noHeaders';
  const saved = savedHeaderNames(stored, rule, target);
  const headers: OutboundHeaderUpdate['rules'][number]['headers'] = [];
  for (const row of rule.headers) {
    const key = normalizeOutboundHeaderName(row.name);
    if (!key || headers.some(entry => entry.name === key)) return 'invalidHeaders';
    const value = row.value && normalizeOutboundHeaderValue(row.value);
    if (!value && (row.value || !saved.includes(key))) return 'invalidValue';
    headers.push(value ? { name: key, value } : { name: key });
  }
  return { id: rule.id, name, target, enabled: rule.enabled, headers };
}

interface SettingsProps { busy: boolean; lock(value: boolean): void; edit(value: boolean): void }

export function OutboundHeaderSettings({ busy, lock, edit }: SettingsProps) {
  const language = i18nService.getLanguage();
  const t = copy[language];
  const policy = policyCopy[language];
  const [open, setOpen] = useState<'policy' | 'rules'>();
  const [saved, setSaved] = useState(false);
  return <section id="outbound-header-settings" className="outbound-header-settings" aria-labelledby="outbound-header-heading">
    <div className="settings-row">
      <div><strong id="outbound-header-heading">{policy.title}</strong><p>{t.summary}</p>
        {saved ? <p role="status">{t.saved}</p> : busy && !open && <p>{t.busy}</p>}</div>
      <div className="outbound-header-actions">
        <button type="button" id="view-outbound-header-policy" aria-haspopup="dialog" onClick={() => setOpen('policy')}>
          <CodeBracketSquareIcon aria-hidden="true" />{policy.view}
        </button>
        <button type="button" id="open-outbound-header-rules" aria-haspopup="dialog" disabled={busy}
          onClick={() => { setSaved(false); setOpen('rules'); }}>
          {t.manage}
        </button>
      </div>
    </div>
    {open === 'policy' && <OutboundHeaderPolicyDialog onClose={() => setOpen(undefined)} />}
    {open === 'rules' && <OutboundHeaderRulesDialog busy={busy} edit={edit} lock={lock}
      onClose={() => setOpen(undefined)} onSaved={() => { setSaved(true); setOpen(undefined); }} />}
  </section>;
}

function OutboundHeaderRulesDialog({ busy, lock, edit, onClose, onSaved }: SettingsProps & { onClose(): void; onSaved(): void }) {
  const t = copy[i18nService.getLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [stored, setStored] = useState<StoredSettings>();
  const [draft, setDraft] = useState<Draft>();
  const [dirty, setDirty] = useState(false);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let current = true;
    void window.harness.outboundHeaders().then(settings => {
      if (!current) return;
      setStored(settings);
      setDraft(createDraft(settings));
    }, () => { if (current) setLoadError(true); });
    return () => { current = false; };
  }, [attempt]);

  function change(next: Draft) {
    setDraft(next);
    setDirty(true);
    edit(true);
    setError('');
  }

  function close() {
    if (pending.current || (dirty && !window.confirm(t.discard))) return;
    edit(false);
    onClose();
  }

  async function save() {
    if (!stored || !draft || !dirty || busy || pending.current) return;
    const rules: OutboundHeaderUpdate['rules'] = [];
    for (const [index, rule] of draft.rules.entries()) {
      const checked = toRule(rule, stored);
      if (typeof checked === 'string') {
        setError(`${t.rule} ${index + 1} · ${t[checked]}`);
        return;
      }
      rules.push(checked);
    }
    pending.current = true;
    lock(true);
    try {
      await window.harness.outboundHeaders({ enabled: draft.enabled, rules });
      edit(false);
      onSaved();
    } catch {
      setError(t.saveError);
    } finally {
      pending.current = false;
      lock(false);
    }
  }

  function updateRule(rule: DraftRule) {
    if (draft) change({ ...draft, rules: draft.rules.map(current => current.key === rule.key ? rule : current) });
  }

  return <dialog ref={dialog} id="outbound-header-rules" aria-labelledby="outbound-header-rules-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <form noValidate onSubmit={event => { event.preventDefault(); void save(); }}>
      <header><h2 id="outbound-header-rules-title">{t.title}</h2><p>{t.targetHint}</p></header>
      {!draft ? <div className="outbound-rules-content">
        {loadError ? <><p role="alert">{t.loadError}</p><button type="button" onClick={() => { setLoadError(false); retry(attempt + 1); }}>{t.retry}</button></>
          : <p role="status">{t.loading}</p>}
      </div> : <fieldset className="outbound-rules-content" disabled={busy}>
        <label className="outbound-rule-toggle"><input id="enable-outbound-header-rules" type="checkbox" checked={draft.enabled}
          onChange={event => change({ ...draft, enabled: event.target.checked })} />{t.enabled}</label>
        {!draft.rules.length && <p className="outbound-rules-empty">{t.empty}</p>}
        {draft.rules.map((rule, index) => <OutboundRuleEditor key={rule.key} rule={rule} index={index} update={updateRule}
          saved={savedHeaderNames(stored, rule, normalizeOutboundTarget(rule.target))}
          remove={() => change({ ...draft, rules: draft.rules.filter(current => current.key !== rule.key) })} />)}
        <button type="button" id="add-outbound-header-rule" className="outbound-add-button" disabled={draft.rules.length >= MAX_OUTBOUND_RULES}
          onClick={() => change({ ...draft, rules: [...draft.rules, { key: crypto.randomUUID(), name: '', target: '', enabled: true, headers: [header()] }] })}>
          <PlusIcon aria-hidden="true" />{t.addRule}
        </button>
      </fieldset>}
      <footer>
        {error ? <p role="alert">{error}</p> : busy && !pending.current && <p>{t.busy}</p>}
        <div>
          <button type="button" id="close-outbound-header-rules" disabled={pending.current} onClick={close}>{dirty ? t.cancel : t.close}</button>
          {draft && <button id="save-outbound-header-rules" className="primary-action" disabled={busy || !dirty}>
            {pending.current ? t.saving : t.save}
          </button>}
        </div>
      </footer>
    </form>
  </dialog>;
}

function OutboundRuleEditor({ rule, index, saved, update, remove }: {
  rule: DraftRule; index: number; saved: string[]; update(rule: DraftRule): void; remove(): void;
}) {
  const t = copy[i18nService.getLanguage()];
  return <div className="outbound-rule-card" role="group" aria-label={`${t.rule} ${index + 1}`}>
    <header>
      <strong>{t.rule} {index + 1}</strong>
      <div>
        <label className="outbound-rule-toggle"><input type="checkbox" data-field="rule-enabled" checked={rule.enabled}
          onChange={event => update({ ...rule, enabled: event.target.checked })} />{t.ruleEnabled}</label>
        <button type="button" className="outbound-icon-button" data-action="delete-rule" aria-label={t.removeRule} title={t.removeRule}
          onClick={remove}><TrashIcon aria-hidden="true" /></button>
      </div>
    </header>
    <div className="outbound-rule-fields">
      <label>{t.ruleName}<input data-field="rule-name" maxLength={MAX_OUTBOUND_NAME} value={rule.name}
        onChange={event => update({ ...rule, name: event.target.value })} /></label>
      <label>{t.target}<input data-field="rule-target" type="url" autoComplete="off" spellCheck={false} maxLength={MAX_OUTBOUND_TARGET}
        value={rule.target} placeholder="https://api.example.com/v1" onChange={event => update({ ...rule, target: event.target.value })} /></label>
    </div>
    <strong className="outbound-headers-label">{t.headers}</strong>
    {rule.headers.map(row => {
      const updateHeader = (patch: Partial<DraftHeader>) => update({ ...rule,
        headers: rule.headers.map(current => current.key === row.key ? { ...current, ...patch } : current),
      });
      const name = normalizeOutboundHeaderName(row.name);
      const keep = !!name && saved.includes(name);
      return <div className="outbound-header-fields" key={row.key}>
        <input data-field="header-name" aria-label={t.headerName} placeholder={t.headerName} maxLength={128}
          autoComplete="off" spellCheck={false} value={row.name} onChange={event => updateHeader({ name: event.target.value })} />
        <input data-field="header-value" type="password" aria-label={t.headerValue} placeholder={keep ? t.savedValue : t.headerValue}
          maxLength={MAX_LANGUAGE_HEADER_VALUE} autoComplete="new-password" value={row.value}
          onChange={event => updateHeader({ value: event.target.value })} />
        <button type="button" className="outbound-icon-button" data-action="delete-header" aria-label={t.removeHeader} title={t.removeHeader}
          onClick={() => update({ ...rule, headers: rule.headers.filter(current => current.key !== row.key) })}><TrashIcon aria-hidden="true" /></button>
      </div>;
    })}
    <button type="button" className="outbound-add-button" data-action="add-header" disabled={rule.headers.length >= MAX_OUTBOUND_HEADERS}
      onClick={() => update({ ...rule, headers: [...rule.headers, header()] })}><PlusIcon aria-hidden="true" />{t.addHeader}</button>
  </div>;
}
