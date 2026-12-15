import { CheckIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import { type ReactNode, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { appearanceDefaults, type Appearance } from '@shared/app/preferences.js';
import { appearanceThemes, resolveAppearanceTheme } from '@shared/theme/presets/appearance-themes.js';
import { AppearanceModePreview, MessageLayoutPreview, ThemePalettePreview } from './appearance-previews';
import { useComposerMenu } from '@/features/cowork/components/composer/composer-menu';
import { getSavedPreferences, previewAppearance, savePreferences, usePreferences } from '@/services/rendererPreferences';
import './appearance-settings.css';

const labels = {
  zh: {
    intro: '调整主题、配色与界面显示。', layout: '消息样式', bubble: '气泡模式', document: '文档模式',
    reading: '阅读体验', readingHint: '调整后会立即预览，保存设置后长期生效', reset: '恢复默认值',
    width: '消息区域宽度', widthHint: '调整对话内容和输入框的宽度比例，窗口较窄时会自动适应',
    size: '界面字号', sizeHint: '同时调整界面和聊天正文的文字大小',
    font: '界面字体', fontHint: '使用系统已安装字体，未安装时自动回退',
    systemFont: '系统默认', sans: '现代无衬线', serif: '阅读衬线', monospace: '等宽字体',
    density: '消息间距', densityHint: '控制连续消息之间的留白', compact: '紧凑', comfortable: '舒适', spacious: '宽松',
    wrap: '长代码自动换行', wrapHint: '关闭时使用横向滚动，开启时在窗口内折行',
    mode: '外观模式', light: '浅色', dark: '深色', system: '跟随系统', palette: '主题色',
    cancel: '取消', save: '保存', saving: '保存中…', saved: '已保存', error: '外观设置保存失败，请重试。',
  },
  en: {
    intro: 'Adjust the theme, colors, and interface display.', layout: 'Message Style', bubble: 'Bubble', document: 'Document',
    reading: 'Reading Experience', readingHint: 'Preview changes immediately and save to keep them.', reset: 'Restore Defaults',
    width: 'Message Area Width', widthHint: 'Set the width of the conversation and composer. Narrow windows adapt automatically.',
    size: 'Interface Font Size', sizeHint: 'Adjust the text size in both the interface and conversations.',
    font: 'Interface Font', fontHint: 'Uses installed fonts and falls back automatically.',
    systemFont: 'System Default', sans: 'Modern Sans Serif', serif: 'Reading Serif', monospace: 'Monospace',
    density: 'Message Spacing', densityHint: 'Control the space between consecutive messages.',
    compact: 'Compact', comfortable: 'Comfortable', spacious: 'Spacious',
    wrap: 'Wrap Long Code', wrapHint: 'Use horizontal scrolling when off or wrap code within the window when on.',
    mode: 'Appearance Mode', light: 'Light', dark: 'Dark', system: 'System', palette: 'Theme Color',
    cancel: 'Cancel', save: 'Save', saving: 'Saving…', saved: 'Saved', error: 'Could not save appearance changes. Try again.',
  },
};

const systemScheme = window.matchMedia('(prefers-color-scheme: dark)');
const subscribeScheme = (notify: () => void) => {
  systemScheme.addEventListener('change', notify);
  return () => systemScheme.removeEventListener('change', notify);
};
const systemIsDark = () => systemScheme.matches;

const readingDefaults = {
  contentWidth: appearanceDefaults.contentWidth, fontSize: appearanceDefaults.fontSize,
  fontFamily: appearanceDefaults.fontFamily, density: appearanceDefaults.density, wrapCode: appearanceDefaults.wrapCode,
};

function ReadingRow({ name, hint, children }: { name: string; hint: string; children: ReactNode }) {
  return <div className="appearance-reading-row">
    <div><strong>{name}</strong><p>{hint}</p></div>
    <div className="appearance-reading-control">{children}</div>
  </div>;
}

function FontSelect({ labels: t, font, onChange, disabled }: {
  labels: typeof labels.en; font: Appearance['fontFamily']; onChange(value: Appearance['fontFamily']): void; disabled: boolean;
}) {
  const { trigger, menu, expanded, toggle, close, triggerKey, menuKey } = useComposerMenu(!disabled, 'left');
  const names = { system: t.systemFont, sans: t.sans, serif: t.serif, monospace: t.monospace };
  const dialog = trigger.current?.closest('dialog');
  return <>
    <button ref={trigger} type="button" id="font-family" aria-label={t.font + ' · ' + names[font]}
      aria-expanded={expanded} aria-haspopup="menu" aria-controls={expanded ? 'appearance-font-options' : undefined}
      onClick={toggle} onKeyDown={triggerKey} disabled={disabled}>
      <span>{names[font]}</span><ChevronDownIcon aria-hidden="true" />
    </button>
    {expanded && dialog && createPortal(<div ref={menu} className="composer-menu appearance-font-menu"
      id="appearance-font-options" role="menu" aria-label={t.font} onKeyDown={menuKey}
      style={{ width: trigger.current?.offsetWidth }}>
      {(Object.keys(names) as Appearance['fontFamily'][]).map(value =>
        <button key={value} type="button" role="menuitemradio" tabIndex={-1} aria-checked={font === value}
          data-font-option={value} onClick={() => { close(); if (font !== value) onChange(value); }}>
          {names[value]}{font === value && <CheckIcon aria-hidden="true" />}
        </button>)}
    </div>, dialog)}
  </>;
}

export function AppearanceSettings({ active, footer, onCancel, onDirty, onSaving }: {
  active: boolean; footer: HTMLElement | null; onCancel(): void; onDirty(value: boolean): void; onSaving(value: boolean): void;
}) {
  const prefs = usePreferences();
  const systemDark = useSyncExternalStore(subscribeScheme, systemIsDark);
  const t = labels[prefs.resolvedLanguage];
  const [draft, setDraft] = useState<Partial<Appearance>>({});
  const [status, setStatus] = useState<'saving' | 'saved' | 'failed'>();
  const saving = status === 'saving';
  const values = { ...prefs, ...draft };
  const currentTheme = resolveAppearanceTheme(values.theme, values.themeId, systemDark);
  useLayoutEffect(() => { previewAppearance(draft); }, [draft]);
  useLayoutEffect(() => () => previewAppearance(), []);

  function update(patch: Partial<Appearance>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    setStatus(undefined);
    const saved = getSavedPreferences();
    onDirty((Object.keys(next) as (keyof Appearance)[]).some(key => next[key] !== saved[key]));
  }

  async function save() {
    if (saving) return;
    setStatus('saving');
    onSaving(true);
    try {
      if (Object.keys(draft).length) await savePreferences(draft);
      setDraft({});
      onDirty(false);
      setStatus('saved');
    } catch {
      setStatus('failed');
    } finally {
      onSaving(false);
    }
  }

  return <div className="appearance-page" hidden={!active}>
    <p className="appearance-intro">{t.intro}</p>
    <fieldset disabled={saving}>
      <section aria-labelledby="appearance-message-style">
        <h2 id="appearance-message-style">{t.layout}</h2>
        <div className="appearance-card-grid appearance-layouts" role="group" aria-label={t.layout}>
          {(['bubble', 'document'] as const).map(layout =>
            <button type="button" className="appearance-card" key={layout} id={'layout-' + layout}
              aria-pressed={values.layout === layout} onClick={() => update({ layout })}>
              <MessageLayoutPreview layout={layout} /><span>{t[layout]}</span>
            </button>)}
        </div>
      </section>
      <section className="appearance-reading" aria-labelledby="appearance-reading-title">
        <header>
          <div><h2 id="appearance-reading-title">{t.reading}</h2><p>{t.readingHint}</p></div>
          <button type="button" id="reset-appearance" onClick={() => update(readingDefaults)}>{t.reset}</button>
        </header>
        <ReadingRow name={t.width} hint={t.widthHint}>
          <div className="appearance-range">
            <input type="range" id="content-width" min="60" max="100" step="2" aria-label={t.width}
              value={values.contentWidth} onChange={event => update({ contentWidth: event.target.valueAsNumber })} />
            <output htmlFor="content-width">{values.contentWidth}%</output>
          </div>
        </ReadingRow>
        <ReadingRow name={t.size} hint={t.sizeHint}>
          <div className="appearance-range">
            <input type="range" id="font-size" min="13" max="20" step="1" aria-label={t.size}
              value={values.fontSize} onChange={event => update({ fontSize: event.target.valueAsNumber })} />
            <output htmlFor="font-size">{values.fontSize}px</output>
          </div>
        </ReadingRow>
        <ReadingRow name={t.font} hint={t.fontHint}>
          <FontSelect labels={t} font={values.fontFamily} disabled={!active || saving} onChange={fontFamily => update({ fontFamily })} />
        </ReadingRow>
        <ReadingRow name={t.density} hint={t.densityHint}>
          <div className="appearance-densities" role="group" aria-label={t.density}>
            {(['compact', 'comfortable', 'spacious'] as const).map(density =>
              <button type="button" key={density} data-density-option={density} aria-pressed={values.density === density}
                onClick={() => update({ density })}>{t[density]}</button>)}
          </div>
        </ReadingRow>
        <ReadingRow name={t.wrap} hint={t.wrapHint}>
          <button type="button" id="wrap-code" role="switch" aria-label={t.wrap} aria-checked={values.wrapCode}
            onClick={() => update({ wrapCode: !values.wrapCode })}><span /></button>
        </ReadingRow>
      </section>
      <section aria-labelledby="appearance-mode">
        <h2 id="appearance-mode">{t.mode}</h2>
        <div className="appearance-card-grid appearance-modes" role="group" aria-label={t.mode}>
          {(['light', 'dark', 'system'] as const).map(theme =>
            <button type="button" className="appearance-card" key={theme} id={'theme-' + theme}
              aria-pressed={values.theme === theme} onClick={() => update({ theme })}>
              <AppearanceModePreview mode={theme} /><span>{t[theme]}</span>
            </button>)}
        </div>
        <h2 id="appearance-palette">{t.palette}</h2>
        <div className="appearance-gallery" role="group" aria-labelledby="appearance-palette">
          {appearanceThemes.map(theme =>
            <button type="button" className="appearance-card" key={theme.id} data-theme-id={theme.id}
              aria-pressed={currentTheme.id === theme.id}
              onClick={() => update({ theme: theme.appearance, themeId: theme.id })}>
              <ThemePalettePreview colors={theme.preview} /><span>{prefs.resolvedLanguage === 'zh' ? theme.name : theme.nameEn}</span>
            </button>)}
        </div>
      </section>
    </fieldset>
    {active && footer && createPortal(<footer className="appearance-footer">
      {status === 'failed' && <span role="alert">{t.error}</span>}
      <button type="button" id="cancel-appearance" disabled={saving} onClick={onCancel}>{t.cancel}</button>
      <button type="button" id="save-appearance" aria-busy={saving} disabled={saving} data-saved={status === 'saved'}
        onClick={() => void save()}>
        {status === 'saved' && <CheckIcon aria-hidden="true" />}
        <span aria-live="polite">{saving ? t.saving : status === 'saved' ? t.saved : t.save}</span>
      </button>
    </footer>, footer)}
  </div>;
}
