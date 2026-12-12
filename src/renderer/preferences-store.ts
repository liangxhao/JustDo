import { useSyncExternalStore } from 'react';

import { type Preferences, type PreferenceState, preferenceDefaults } from '../preferences';

let state: PreferenceState = {
  ...preferenceDefaults, autoLaunch: false, canAutoLaunch: false,
  resolvedLanguage: navigator.language.toLowerCase().startsWith('en') ? 'en' : 'zh',
};

const listeners = new Set<() => void>();
const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');

export function getPreferences() { return state; }

export function subscribePreferences(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function usePreferences() {
  return useSyncExternalStore(subscribePreferences, getPreferences);
}

function applyTheme() {
  const dark = state.theme === 'system' ? darkScheme.matches : state.theme === 'dark';
  document.documentElement.classList.toggle('dark', dark);
}

function apply(next: PreferenceState) {
  state = next;
  const root = document.documentElement;
  root.lang = state.resolvedLanguage === 'zh' ? 'zh-CN' : 'en';
  root.dataset.theme = state.theme;
  root.dataset.accent = state.accent;
  root.dataset.layout = state.layout;
  root.dataset.density = state.density;
  root.dataset.font = state.fontFamily;
  root.style.setProperty('--chat-width', state.contentWidth + '%');
  root.style.setProperty('--chat-size', state.fontSize + 'px');
  applyTheme();
  listeners.forEach(notify => notify());
}

export async function hydratePreferences() {
  apply(await window.harness.preferences());
  darkScheme.addEventListener('change', applyTheme);
}

export async function savePreferences(patch: Partial<Preferences>) {
  apply(await window.harness.preferences(patch));
}

export async function setAutoLaunch(enabled: boolean) {
  apply(await window.harness.autoLaunch(enabled));
}
