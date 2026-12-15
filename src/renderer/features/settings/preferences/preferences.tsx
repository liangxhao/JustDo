import { useState, type ReactNode } from 'react';

import type { Preferences } from '@shared/app/preferences';
import { savePreferences, setAutoLaunch, usePreferences } from '@/services/rendererPreferences';
import './preferences.css';

const copy = {
  zh: {
    language: '界面语言', system: '跟随系统', autoLaunch: '开机自动启动',
    login: '登录系统后自动打开应用。', unavailable: '仅已安装的桌面版支持此功能。',
    sleep: '防止自动休眠', awake: '应用运行时保持系统唤醒，屏幕仍可自动关闭。',
    showArchived: '显示已归档会话', archivedHint: '在左侧会话列表中显示已归档的对话。',
    error: '未能保存更改，请检查系统设置和文件权限后重试。',
  },
  en: {
    language: 'Interface language', system: 'System', autoLaunch: 'Launch at login',
    login: 'Open the app when you sign in.', unavailable: 'Available in the installed desktop app.',
    sleep: 'Prevent automatic sleep', awake: 'Keep the system awake while the app is open. The display can still turn off.',
    showArchived: 'Show archived conversations', archivedHint: 'Show archived conversations in the sidebar.',
    error: 'Could not save changes. Check system settings and file permissions, then try again.',
  },
};

function Row({ name, hint, children }: { name: string; hint?: string; children: ReactNode }) {
  return <div className="settings-row">
    <div><strong>{name}</strong>{hint && <p>{hint}</p>}</div>
    {children}
  </div>;
}

function useEditor() {
  const prefs = usePreferences();
  const t = copy[prefs.resolvedLanguage];
  const [failed, setFailed] = useState(false);
  const update = (patch: Partial<Preferences>) => {
    setFailed(false);
    void savePreferences(patch).catch(() => setFailed(true));
  };
  return { prefs, t, update, setFailed, error: failed && <p role="alert">{t.error}</p> };
}

export function GeneralSettings() {
  const { prefs, t, update, setFailed, error } = useEditor();
  const [pending, setPending] = useState(false);

  async function login(enabled: boolean) {
    setPending(true);
    setFailed(false);
    try { await setAutoLaunch(enabled); }
    catch { setFailed(true); }
    finally { setPending(false); }
  }

  return <>
    <section className="settings-card">
      <Row name={t.language}>
        <select id="language" aria-label={t.language} value={prefs.language}
          onChange={e => update({ language: e.target.value as Preferences['language'] })}>
          <option value="system">{t.system}</option>
          <option value="zh">简体中文</option>
          <option value="en">English</option>
        </select>
      </Row>
    </section>
    <section className="settings-card">
      <Row name={t.autoLaunch} hint={prefs.canAutoLaunch ? t.login : t.unavailable}>
        <input type="checkbox" role="switch" className="pref-switch" id="auto-launch" aria-label={t.autoLaunch}
          disabled={pending || !prefs.canAutoLaunch} checked={prefs.autoLaunch} onChange={e => void login(e.target.checked)} />
      </Row>
      <Row name={t.sleep} hint={t.awake}>
        <input type="checkbox" role="switch" className="pref-switch" id="prevent-sleep" aria-label={t.sleep}
          checked={prefs.preventSleep} onChange={e => update({ preventSleep: e.target.checked })} />
      </Row>
    </section>
    {error}
  </>;
}

export function ConversationSettings() {
  const { prefs, t, update, error } = useEditor();
  return <>
    <section className="settings-card">
      <Row name={t.showArchived} hint={t.archivedHint}>
        <input type="checkbox" role="switch" className="pref-switch" id="show-archived-sessions" aria-label={t.showArchived}
          checked={prefs.showArchivedSessions} onChange={e => update({ showArchivedSessions: e.target.checked })} />
      </Row>
    </section>
    {error}
  </>;
}
