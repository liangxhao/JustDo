import {
  CheckIcon, CodeBracketSquareIcon, ExclamationCircleIcon, GlobeAltIcon, MinusIcon, XMarkIcon,
} from '@heroicons/react/24/outline';
import { useEffect, useId, useRef, useState } from 'react';
import type { OutboundHeaderPolicyView } from '@shared/network/outbound-headers.js';
import { i18nService } from '@/services/i18n';
import './outbound-header-policy.css';

export const policyCopy = {
  zh: {
    title: '全局出站请求头策略', view: '查看策略', close: '关闭', retry: '重试', loading: '正在读取策略…',
    empty: '当前加载的策略没有可匹配的规则。', error: '无法读取当前的出站请求头策略。',
    enabled: '请求头注入已启用', inactive: '请求头注入已关闭', targets: '匹配地址',
    name: '键', value: '值', source: '来源', status: '状态', manual: '手动规则', extension: '扩展', literal: '策略固定值',
    hidden: '请求头值已隐藏', active: '可注入', disabled: '已停用', unresolved: '未取得本机值', overridden: '被其他规则覆盖',
    issues: '未加载的扩展策略', changed: '策略文件已更改', invalid: '策略文件无法加载',
    inheritanceLimit: '继承规则已达到显示上限。',
  },
  en: {
    title: 'Global outbound header policy', view: 'View policy', close: 'Close', retry: 'Retry', loading: 'Loading policy…',
    empty: 'The loaded policy has no matching rules.', error: 'Could not read the current outbound header policy.',
    enabled: 'Header injection enabled', inactive: 'Header injection disabled', targets: 'Matching targets',
    name: 'Key', value: 'Value', source: 'Source', status: 'Status', manual: 'Manual rule', extension: 'Extension', literal: 'Policy literal',
    hidden: 'Header value hidden', active: 'Ready to inject', disabled: 'Disabled', unresolved: 'Local value unavailable', overridden: 'Overridden',
    issues: 'Extension policies not loaded', changed: 'Policy file changed', invalid: 'Policy file could not be loaded',
    inheritanceLimit: 'The view has reached its limit for inherited headers.',
  },
};

type PolicyCopy = typeof policyCopy[keyof typeof policyCopy];
type PolicyRule = OutboundHeaderPolicyView['rules'][number];

function PolicyTarget({ rule, t }: { rule: PolicyRule; t: PolicyCopy }) {
  const address = useId();
  return <tbody data-policy-target={rule.target} aria-labelledby={address}>
    <tr><th scope="rowgroup" colSpan={4} className="outbound-policy-address">
      <GlobeAltIcon aria-hidden="true" /><code id={address} title={rule.target}>{rule.target}</code>
    </th></tr>
    {rule.headers.map(({ name, source, owner, binding, status }, index) => {
      const Icon = status === 'active' ? CheckIcon : MinusIcon;
      const masked = status === 'active' || status === 'overridden';
      return <tr key={index} data-policy-header={name} data-policy-state={status}>
        <th scope="row"><code title={name}>{name}</code></th>
        <td>{masked ? <code className="outbound-policy-masked" title={t.hidden}>••••••</code> : '—'}</td>
        <td><span className="outbound-policy-source">{t[source]} · {owner}
          {binding ? <> · <code>{binding}</code></> : source === 'extension' && <> · {t.literal}</>}
        </span></td>
        <td><span className="outbound-policy-status"><Icon aria-hidden="true" />{t[status]}</span></td>
      </tr>;
    })}
  </tbody>;
}

export function OutboundHeaderPolicyDialog({ onClose }: { onClose(): void }) {
  const t = policyCopy[i18nService.getLanguage()];
  const dialog = useRef<HTMLDialogElement>(null);
  const [policy, setPolicy] = useState<OutboundHeaderPolicyView | null>();
  const [attempt, retry] = useState(0);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let current = true;
    void window.harness.outboundHeaderPolicy().then(next => {
      if (current) setPolicy(next);
    }, () => {
      if (current) setPolicy(null);
    });
    return () => { current = false; };
  }, [attempt]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  const StatusIcon = policy?.enabled ? CheckIcon : MinusIcon;
  return <dialog ref={dialog} id="outbound-header-policy" aria-labelledby="outbound-header-policy-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="outbound-policy-shell">
      <header className="outbound-policy-heading">
        <span className="outbound-policy-heading-icon"><CodeBracketSquareIcon aria-hidden="true" /></span>
        <div>
          <h2 id="outbound-header-policy-title">{t.title}</h2>
          {policy && <div className="outbound-policy-summary">
            <p role="status" data-policy-enabled={policy.enabled}><StatusIcon aria-hidden="true" />{policy.enabled ? t.enabled : t.inactive}</p>
            {!!policy.rules.length && <span>{t.targets} {policy.rules.length}</span>}
            {policy.inheritedRowsOmitted && <span role="status">{t.inheritanceLimit}</span>}
          </div>}
        </div>
        <button type="button" id="close-outbound-header-policy" aria-label={t.close} title={t.close} onClick={close}>
          <XMarkIcon aria-hidden="true" />
        </button>
      </header>
      <div className="outbound-policy-scroll" role="region" aria-label={t.targets} tabIndex={0}>
        {policy === undefined && <p className="outbound-policy-message" role="status">{t.loading}</p>}
        {policy === null && <div className="outbound-policy-message">
          <p role="alert">{t.error}</p>
          <button type="button" onClick={() => { setPolicy(undefined); retry(attempt + 1); }}>{t.retry}</button>
        </div>}
        {!!policy?.issues.length && <div className="outbound-policy-issues" role="status">
          <strong><ExclamationCircleIcon aria-hidden="true" />{t.issues}</strong>
          <ul>{policy.issues.map((issue, index) => <li key={index}>{issue.owner} · {t[issue.reason]}</li>)}</ul>
        </div>}
        {policy && (policy.rules.length ? <table className="outbound-policy-table">
          <thead><tr>
            <th scope="col">{t.name}</th><th scope="col">{t.value}</th>
            <th scope="col">{t.source}</th><th scope="col">{t.status}</th>
          </tr></thead>
          {policy.rules.map(rule => <PolicyTarget key={rule.target} rule={rule} t={t} />)}
        </table> : <p className="outbound-policy-message" role="status">{t.empty}</p>)}
      </div>
    </div>
  </dialog>;
}
