import { useSyncExternalStore } from 'react';

import { type Appearance, type Preferences, type PreferenceState, preferenceDefaults } from '@shared/app/preferences';
import { appearanceThemes, resolveAppearanceTheme } from '@shared/theme/presets/appearance-themes';

let saved: PreferenceState = {
  ...preferenceDefaults, autoLaunch: false, canAutoLaunch: false,
  resolvedLanguage: navigator.language.toLowerCase().startsWith('en') ? 'en' : 'zh',
};
let state = saved;
let appearancePreview: Partial<Appearance> | undefined;

const listeners = new Set<() => void>();
const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');
const paletteTokens = Object.keys(appearanceThemes[0].tokens);
const fontStacks: Record<Appearance['fontFamily'], string> = {
  system: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Microsoft YaHei UI', 'PingFang SC', 'Segoe UI', sans-serif",
  sans: "Inter, 'Noto Sans SC', 'Microsoft YaHei UI', 'PingFang SC', Arial, sans-serif",
  serif: "'Noto Serif SC', 'Songti SC', SimSun, Georgia, serif",
  monospace: "'SF Mono', 'Cascadia Code', 'Fira Code', Consolas, monospace",
};

export function getPreferences() { return state; }
export function getSavedPreferences() { return saved; }

export function subscribePreferences(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function usePreferences() {
  return useSyncExternalStore(subscribePreferences, getPreferences);
}

function apply() {
  state = { ...saved, ...appearancePreview };
  const root = document.documentElement;
  const theme = resolveAppearanceTheme(state.theme, state.themeId, darkScheme.matches);
  root.lang = state.resolvedLanguage === 'zh' ? 'zh-CN' : 'en';
  root.dataset.theme = state.theme;
  root.dataset.themeId = theme.id;
  root.dataset.accent = state.accent;
  root.dataset.layout = state.layout;
  root.dataset.density = state.density;
  root.dataset.font = state.fontFamily;
  root.style.fontSize = state.fontSize + 'px';
  root.style.fontFamily = fontStacks[state.fontFamily];
  root.style.setProperty('--chat-width', state.contentWidth + 'cqi');
  root.style.setProperty('--chat-size', Math.max(12, state.fontSize - 2) + 'px');
  root.classList.toggle('dark', theme.appearance === 'dark');
  if (state.themeId || state.accent === 'blue') {
    for (const [token, value] of Object.entries(theme.tokens)) root.style.setProperty('--' + token, value);
  } else {
    for (const token of paletteTokens) root.style.removeProperty('--' + token);
  }
  listeners.forEach(notify => notify());
}

export function previewAppearance(patch?: Partial<Appearance>) {
  appearancePreview = patch;
  apply();
}

export async function hydratePreferences() {
  saved = await window.harness.preferences();
  apply();
  darkScheme.addEventListener('change', apply);
}

export async function savePreferences(patch: Partial<Preferences>) {
  saved = await window.harness.preferences(patch);
  apply();
  return saved;
}

export async function setAutoLaunch(enabled: boolean) {
  saved = await window.harness.autoLaunch(enabled);
  apply();
}
