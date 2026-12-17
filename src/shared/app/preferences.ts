import { browserTabLimit } from '../browser/browser.js';
import type { AppearanceMode, AppearanceThemeId } from '../theme/presets/appearance-themes.js';
import type { Shortcuts } from './shortcuts.js';

export type Language = 'zh' | 'en';

export const BrowserLinkTarget = { Embedded: 'embedded', System: 'system', Chrome: 'chrome' } as const;
export type BrowserLinkTarget = typeof BrowserLinkTarget[keyof typeof BrowserLinkTarget];

export interface Appearance {
  theme: AppearanceMode;
  themeId?: AppearanceThemeId | null;
  accent: 'blue' | 'violet' | 'teal' | 'orange';
  layout: 'document' | 'bubble';
  density: 'compact' | 'comfortable' | 'spacious';
  fontFamily: 'system' | 'sans' | 'serif' | 'monospace';
  fontSize: number;
  contentWidth: number;
  wrapCode: boolean;
}

export interface Preferences extends Appearance {
  allowExternalEmbedUrls: boolean;
  browserTabLimit: number;
  browserSearchTemplate: string | null;
  browserWebLinkTarget: BrowserLinkTarget;
  browserHtmlLinkTarget: BrowserLinkTarget;
  language: Language | 'system';
  preventSleep: boolean;
  showArchivedSessions: boolean;
  showWorktreeCheckbox: boolean;
  shortcuts: Shortcuts;
}

export interface PreferenceState extends Preferences {
  resolvedLanguage: Language;
  autoLaunch: boolean;
  canAutoLaunch: boolean;
}

export const appearanceDefaults: Appearance = {
  theme: 'system', themeId: null, accent: 'blue', layout: 'document', density: 'comfortable',
  fontFamily: 'system', fontSize: 16, contentWidth: 60, wrapCode: false,
};

export const preferenceDefaults: Preferences = {
  allowExternalEmbedUrls: true,
  browserTabLimit: browserTabLimit.initial,
  browserSearchTemplate: null,
  browserWebLinkTarget: BrowserLinkTarget.Embedded,
  browserHtmlLinkTarget: BrowserLinkTarget.Embedded,
  ...appearanceDefaults, language: 'system', preventSleep: false, showArchivedSessions: false, showWorktreeCheckbox: false, shortcuts: {},
};
