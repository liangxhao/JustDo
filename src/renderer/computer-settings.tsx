import { useEffect, useState } from 'react';
import { i18nService } from './i18n';

export function ComputerSettings({ busy, lock }: { busy: boolean; lock(value: boolean): void }) {
  const zh = i18nService.getLanguage() === 'zh';
  const label = zh ? '允许助手操控电脑' : 'Allow computer control';
  const [settings, setSettings] = useState<{ enabled: boolean; share: boolean }>();
  const enabled = settings?.enabled;
  const [failed, fail] = useState(false);
  const [saving, save] = useState(false);
  useEffect(() => {
    let current = true;
    window.harness.computer().then(value => { if (current) setSettings(value); }, () => { if (current) fail(true); });
    return () => { current = false; };
  }, []);
  async function update(value: boolean, share = settings?.share ?? false) {
    lock(true);
    save(true);
    fail(false);
    try { setSettings(await window.harness.computer({ enabled: value, share })); }
    catch { fail(true); }
    finally { lock(false); save(false); }
  }
  return <section className="settings-card">
    <div className="settings-row">
      <div><strong>{label}</strong><p>{zh ? '仅限 Windows 主对话，需要支持图片的模型。每次截图、点击、滚动和键盘输入均需确认。' :
        'Windows main chat only. Requires a vision model. Approve each screenshot, click, scroll and keystroke.'}</p></div>
      {enabled !== undefined && <input id="computer-enabled" aria-label={label} type="checkbox" role="switch"
        className="pref-switch" checked={enabled} disabled={busy || saving || !navigator.userAgent.includes('Windows')}
        onChange={event => void update(event.target.checked)} />}
    </div>
    {enabled && <div className="settings-row">
      <div><strong>{zh ? '远程效果预览' : 'Share activity indicator'}</strong>
        <p>{zh ? '允许录屏和屏幕共享捕获电脑操控提示层。' : 'Allow recording and screen sharing to capture the activity border.'}</p></div>
      <input type="checkbox" className="pref-switch" id="computer-share" role="switch" aria-label={zh ? '远程效果预览' : 'Share activity indicator'}
        disabled={busy || saving} checked={settings.share} onChange={event => void update(true, event.target.checked)} />
    </div>}
    {failed && <p role="alert">{zh ? '设置读写失败。' : 'Could not load or save settings.'}
      {enabled === undefined && <button disabled={busy} onClick={() => void update(false)}>{zh ? '重置为关闭' : 'Reset to off'}</button>}</p>}
    {(saving || (!failed && enabled === undefined)) && <p role="status">{saving ? (zh ? '正在保存…' : 'Saving…') : (zh ? '正在读取…' : 'Loading…')}</p>}
    <div className="settings-row"><div><strong>{zh ? '选择目标窗口' : 'Choose the target window'}</strong>
      <p>{zh ? '先激活目标窗口，再切回这里发起任务。应用会短暂最小化以识别目标。批准的窗口截图随会话保存并发给模型，请先关闭敏感内容。' :
        'Activate the target, then return here to start. This app briefly minimizes to identify it. Approved screenshots are saved with the session and sent to the model. Hide sensitive data first.'}</p>
    </div></div>
  </section>;
}
