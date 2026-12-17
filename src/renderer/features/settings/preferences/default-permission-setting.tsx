import { useEffect, useState } from 'react';

import { PermissionMode } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import { permissionCopy } from '@/features/cowork/components/approvals/permission-copy';
import { PermissionConfirmation } from '@/features/cowork/components/approvals/permission-confirmation';

const labels = {
  zh: { title: '会话默认权限', description: '适用于之后创建的会话。', loading: '加载中…', unavailable: '不可用', failed: '未能保存会话默认权限。' },
  en: { title: 'Default session permission', description: 'Applies to sessions created from now on.', loading: 'Loading…', unavailable: 'Unavailable',
    failed: 'Could not save the default session permission.' },
};

export function DefaultPermissionSetting({ disabled }: { disabled: boolean }) {
  const language = useLanguage();
  const t = labels[language];
  const names = permissionCopy[language];
  const [mode, setMode] = useState<PermissionMode>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirming, confirm] = useState(false);

  useEffect(() => {
    let current = true;
    void window.harness.defaultPermission().then(value => {
      if (current) setMode(value);
    }, () => { if (current) setMode(undefined); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, []);

  async function save(value: PermissionMode) {
    setSaving(true);
    setFailed(false);
    try { setMode(await window.harness.defaultPermission(value)); }
    catch { setFailed(true); }
    finally { setSaving(false); }
  }

  function choose(value: PermissionMode) {
    if (value === mode) return;
    if (value === PermissionMode.Full) confirm(true);
    else void save(value);
  }

  return <section className="settings-card">
    <div className="settings-row">
      <div><strong>{t.title}</strong><p>{t.description}</p>
        {failed && <p role="alert">{t.failed}</p>}
      </div>
      <select id="default-permission" aria-label={t.title} value={mode ?? ''} disabled={disabled || saving || !mode || confirming}
        onChange={event => choose(event.target.value as PermissionMode)}>
        {!mode && <option value="">{loading ? t.loading : t.unavailable}</option>}
        {Object.values(PermissionMode).map(value => <option key={value} value={value}>{names[value].name}</option>)}
      </select>
    </div>
    {confirming && <PermissionConfirmation forFutureSessions cancel={() => confirm(false)} confirm={() => {
      confirm(false);
      void save(PermissionMode.Full);
    }} />}
  </section>;
}
