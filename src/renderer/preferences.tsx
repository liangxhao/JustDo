import { useEffect, useRef, useState, type ReactNode } from 'react';

import { appearanceDefaults, type Preferences } from '../preferences';
import { savePreferences, setAutoLaunch, usePreferences } from './preferences-store';
import './preferences.css';

const copy = {
  zh: {
    language: '界面语言', system: '跟随系统', autoLaunch: '开机自动启动',
    login: '登录系统后自动打开应用。', unavailable: '仅已安装的桌面版支持此功能。',
    sleep: '防止自动休眠', awake: '应用运行时保持系统唤醒，屏幕仍可自动关闭。',
    error: '未能保存更改，请检查系统设置和文件权限后重试。',
    theme: '主题', light: '浅色', dark: '深色', accent: '强调色',
    blue: '蓝色', teal: '青色', violet: '紫色', orange: '橙色',
    chat: '对话', layout: '消息布局', document: '文档', bubble: '气泡',
    contentWidth: '内容宽度', widthHint: '在较窄的窗口中自动适应可用空间。',
    fontFamily: '字体', sans: '无衬线', serif: '衬线', monospace: '等宽',
    fontSize: '字号', density: '消息密度', compact: '紧凑', comfortable: '舒适', spacious: '宽松',
    wrap: '代码自动换行', wrapHint: '也可以单独切换每个代码块的换行方式。',
    reset: '恢复默认外观',
  },
  en: {
    language: 'Interface language', system: 'System', autoLaunch: 'Launch at login',
    login: 'Open the app when you sign in.', unavailable: 'Available in the installed desktop app.',
    sleep: 'Prevent automatic sleep', awake: 'Keep the system awake while the app is open. The display can still turn off.',
    error: 'Could not save changes. Check system settings and file permissions, then try again.',
    theme: 'Theme', light: 'Light', dark: 'Dark', accent: 'Accent color',
    blue: 'Blue', teal: 'Teal', violet: 'Violet', orange: 'Orange',
    chat: 'Conversation', layout: 'Message layout', document: 'Document', bubble: 'Bubble',
    contentWidth: 'Content width', widthHint: 'Adapts to the available space in narrow windows.',
    fontFamily: 'Font', sans: 'Sans serif', serif: 'Serif', monospace: 'Monospace',
    fontSize: 'Font size', density: 'Message density', compact: 'Compact', comfortable: 'Comfortable', spacious: 'Spacious',
    wrap: 'Wrap code', wrapHint: 'You can also change wrapping for each code block.',
    reset: 'Restore default appearance',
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

export function AppearanceSettings() {
  const { prefs, t, update, error, setFailed } = useEditor();
  type Ranges = Partial<Pick<Preferences, 'fontSize' | 'contentWidth'>>;
  const pending = useRef<Ranges>({});
  const timer = useRef<number>();
  const [preview, display] = useState<Ranges>({});

  function flush() {
    window.clearTimeout(timer.current);
    const patch = pending.current;
    if (!Object.keys(patch).length) return;
    pending.current = {};
    setFailed(false);
    void savePreferences(patch).catch(() => setFailed(true)).finally(() => display(pending.current));
  }
  function adjust(values: Ranges) {
    pending.current = { ...pending.current, ...values };
    display(pending.current);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 180);
  }
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    if (Object.keys(pending.current).length) void savePreferences(pending.current).catch(() => {});
  }, []);
  const { fontSize, contentWidth } = { ...prefs, ...preview };
  return <>
    <section className="settings-card">
      <Row name={t.theme}>
        <div className="pref-themes" role="group" aria-label={t.theme}>
          {(['light', 'dark', 'system'] as const).map(theme =>
            <button type="button" key={theme} id={'theme-' + theme} aria-pressed={prefs.theme === theme}
              onClick={() => update({ theme })}>
              <span className="pref-sample" aria-hidden="true"><i /><i /><i /></span>{t[theme]}
            </button>)}
        </div>
      </Row>
      <Row name={t.accent}>
        <div className="pref-accents" role="group" aria-label={t.accent}>
          {(['blue', 'teal', 'violet', 'orange'] as const).map(accent =>
            <button type="button" key={accent} id={'accent-' + accent} data-accent={accent}
              title={t[accent]} aria-label={t[accent]} aria-pressed={prefs.accent === accent}
              onClick={() => update({ accent })} />)}
        </div>
      </Row>
    </section>
    <h2>{t.chat}</h2>
    <section className="settings-card">
      <Row name={t.layout}>
        <div className="pref-layouts" role="group" aria-label={t.layout}>
          {(['document', 'bubble'] as const).map(layout =>
            <button type="button" key={layout} id={'layout-' + layout} aria-pressed={prefs.layout === layout}
              onClick={() => update({ layout })}>{t[layout]}</button>)}
        </div>
      </Row>
      <Row name={t.contentWidth} hint={t.widthHint}>
        <div className="pref-range">
          <input type="range" id="content-width" min="60" max="100" step="2" aria-label={t.contentWidth}
            value={contentWidth} onChange={e => adjust({ contentWidth: e.target.valueAsNumber })} onPointerUp={flush} onBlur={flush} />
          <output htmlFor="content-width">{contentWidth}%</output>
        </div>
      </Row>
      <Row name={t.fontFamily}>
        <select id="font-family" aria-label={t.fontFamily} value={prefs.fontFamily}
          onChange={e => update({ fontFamily: e.target.value as Preferences['fontFamily'] })}>
          {(['system', 'sans', 'serif', 'monospace'] as const).map(font => <option key={font} value={font}>{t[font]}</option>)}
        </select>
      </Row>
      <Row name={t.fontSize}>
        <div className="pref-range">
          <input type="range" id="font-size" min="13" max="20" aria-label={t.fontSize}
            value={fontSize} onChange={e => adjust({ fontSize: e.target.valueAsNumber })} onPointerUp={flush} onBlur={flush} />
          <output htmlFor="font-size">{fontSize} px</output>
        </div>
      </Row>
      <Row name={t.density}>
        <select id="message-density" aria-label={t.density} value={prefs.density}
          onChange={e => update({ density: e.target.value as Preferences['density'] })}>
          {(['compact', 'comfortable', 'spacious'] as const).map(key => <option key={key} value={key}>{t[key]}</option>)}
        </select>
      </Row>
      <Row name={t.wrap} hint={t.wrapHint}>
        <input type="checkbox" role="switch" className="pref-switch" id="wrap-code" aria-label={t.wrap}
          checked={prefs.wrapCode} onChange={e => update({ wrapCode: e.target.checked })} />
      </Row>
    </section>
    {error}
    <button type="button" id="reset-appearance" onClick={() => {
      window.clearTimeout(timer.current);
      pending.current = {};
      display({});
      update(appearanceDefaults);
    }}>{t.reset}</button>
  </>;
}
