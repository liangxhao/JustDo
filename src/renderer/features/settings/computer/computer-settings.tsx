import { useEffect, useState } from 'react';
import { i18nService } from '@/services/i18n';

export function ComputerSettings({ busy, unavailable, lock }: { busy: boolean; unavailable?: true; lock(value: boolean): void }) {
  const zh = i18nService.getLanguage() === 'zh';
  const label = zh ? '允许助手操控电脑' : 'Allow computer control';
  const [enabled, setEnabled] = useState<boolean>();
  const [failed, fail] = useState(false);
  const [saving, save] = useState(false);
  useEffect(() => {
    let current = true;
    window.harness.computer().then(value => { if (current) setEnabled(value.enabled); }, () => { if (current) fail(true); });
    return () => { current = false; };
  }, []);
  async function update(value: boolean) {
    lock(true);
    save(true);
    fail(false);
    try { setEnabled((await window.harness.computer({ enabled: value })).enabled); }
    catch { fail(true); }
    finally { lock(false); save(false); }
  }
  return <section className="settings-card">
    <div className="settings-row">
      <div><strong>{label}</strong><p>{zh ? '使用 DeepSeek Harness 官方电脑操控组件，仅在 Windows 主对话中可用。' :
        'Uses the official DeepSeek Harness computer control components. Available in the main chat on Windows.'}</p></div>
      {enabled !== undefined && <input id="computer-enabled" aria-label={label} type="checkbox" role="switch"
        className="pref-switch" checked={enabled} disabled={busy || saving || !navigator.userAgent.includes('Windows')}
        onChange={event => void update(event.target.checked)} />}
    </div>
    {failed && <p role="alert">{zh ? '设置读写失败。' : 'Could not load or save settings.'}
      {enabled === undefined && <button disabled={busy} onClick={() => void update(false)}>{zh ? '重置为关闭' : 'Reset to off'}</button>}</p>}
    {enabled && unavailable && <p role="alert">{zh ? '未能加载官方 Windows 电脑操控组件。' :
      'The official Windows computer control provider could not load.'}</p>}
    {(saving || (!failed && enabled === undefined)) && <p role="status">{saving ? (zh ? '正在保存…' : 'Saving…') : (zh ? '正在读取…' : 'Loading…')}</p>}
    <div className="settings-row"><div><strong>{zh ? '应用授权' : 'Application access'}</strong>
      <p>{zh ? '在对话中指定要操作的应用，首次访问时会请求授权。每次调用需确认。截图需要支持图片的模型，且会随会话保存。' :
        'Name the app in the chat. First access and each tool call require approval. Screenshots require a vision model and are stored with the session.'}</p>
    </div></div>
  </section>;
}
