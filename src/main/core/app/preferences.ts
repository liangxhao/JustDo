import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { writeDocument } from '../../storage/replace-file.js';

import { app, powerSaveBlocker } from 'electron';

import { BrowserLinkTarget, type Language, type Preferences, type PreferenceState, preferenceDefaults } from '../../../shared/app/preferences.js';
import { browserTabLimit, validBrowserSearchTemplate } from '../../../shared/browser/browser.js';
import { APP_USER_MODEL_ID, PRODUCT_NAME } from '../../../shared/productMetadata.js';
import { isAppearanceThemeId } from '../../../shared/theme/presets/appearance-themes.js';
import { validShortcuts } from '../../../shared/app/shortcuts.js';

// Keep the value name and installation receipt in sync with installer.nsi.
const loginName = APP_USER_MODEL_ID;

function installedWindowsApp() {
  try {
    const receipt = readFileSync(resolve(process.resourcesPath, 'install.path'), 'utf16le').replace(/^\uFEFF/, '');
    return receipt.toLowerCase() === (PRODUCT_NAME + '|' + dirname(process.execPath)).toLowerCase();
  } catch { return false; }
}

function windowsLoginItem() {
  // openAtLogin only checks Electron's default AppUserModelID. Custom entries
  // are under launchItems, and the path lookup parses a Windows command line.
  const { launchItems } = app.getLoginItemSettings({ path: '"' + process.execPath + '"' });
  return launchItems.find(item => item.scope === 'user' && item.name === loginName &&
    item.path.toLowerCase() === process.execPath.toLowerCase() && !item.args.length);
}

const oneOf = (...options: string[]) => (value: unknown) => typeof value === 'string' && options.includes(value);
const flag = (value: unknown) => typeof value === 'boolean';

const valid: Record<keyof Preferences, (value: unknown) => boolean> = {
  allowExternalEmbedUrls: flag,
  browserTabLimit: value => typeof value === 'number' && Number.isInteger(value) &&
    value >= browserTabLimit.min && value <= browserTabLimit.max,
  browserSearchTemplate: value => value === null || validBrowserSearchTemplate(value),
  browserWebLinkTarget: oneOf(...Object.values(BrowserLinkTarget)),
  browserHtmlLinkTarget: oneOf(...Object.values(BrowserLinkTarget)),
  language: oneOf('system', 'zh', 'en'),
  theme: oneOf('system', 'light', 'dark'),
  themeId: value => value === null || isAppearanceThemeId(value),
  accent: oneOf('blue', 'violet', 'teal', 'orange'),
  layout: oneOf('document', 'bubble'),
  density: oneOf('compact', 'comfortable', 'spacious'),
  fontFamily: oneOf('system', 'sans', 'serif', 'monospace'),
  fontSize: value => typeof value === 'number' && Number.isInteger(value) && value >= 13 && value <= 20,
  contentWidth: value => typeof value === 'number' && Number.isInteger(value) && value >= 60 && value <= 100,
  wrapCode: flag,
  preventSleep: flag,
  showArchivedSessions: flag,
  showWorktreeCheckbox: flag,
  shortcuts: validShortcuts,
};

function validated(input: unknown, loading = false): Partial<Preferences> {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype)
    throw new Error('Invalid preferences');
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => {
    if (Object.hasOwn(valid, key) && valid[key as keyof Preferences](value)) return true;
    if (!loading) throw new Error('Invalid preference');
    return false;
  }));
}

export class PreferenceStore {
  private readonly filename: string;
  private readonly canAutoLaunch: boolean;
  private current: Preferences = preferenceDefaults;
  private pending = Promise.resolve();
  private blocker?: number;

  constructor(root: string, testing: boolean) {
    this.filename = resolve(root, 'preferences.json');
    this.canAutoLaunch = app.isPackaged && !testing &&
      (process.platform === 'darwin' || (process.platform === 'win32' && installedWindowsApp()));
    try {
      this.current = { ...preferenceDefaults, ...validated(JSON.parse(readFileSync(this.filename, 'utf8')), true) };
    } catch { /* Missing or unreadable preferences use the defaults. */ }
    if (this.current.preventSleep) {
      try { this.preventSleep(); }
      catch { this.current = { ...this.current, preventSleep: false }; }
    }
  }

  browserTabLimit() { return this.current.browserTabLimit; }
  externalEmbedsAllowed() { return this.current.allowExternalEmbedUrls; }

  language(): Language {
    const { language } = this.current;
    return language === 'system' ? (app.getLocale().startsWith('en') ? 'en' : 'zh') : language;
  }

  private state(): PreferenceState {
    let autoLaunch = false;
    let canAutoLaunch = this.canAutoLaunch;
    if (canAutoLaunch) {
      try { autoLaunch = process.platform === 'win32' ? !!windowsLoginItem()?.enabled : app.getLoginItemSettings().openAtLogin; }
      catch { canAutoLaunch = false; }
    }
    return { ...this.current, resolvedLanguage: this.language(), autoLaunch, canAutoLaunch };
  }

  private enqueue(action: () => Promise<PreferenceState> | PreferenceState) {
    const result = this.pending.then(action);
    this.pending = result.then(() => {}, () => {});
    return result;
  }

  read() {
    return this.pending.then(() => this.state());
  }

  setAutoLaunch(enabled: unknown) {
    if (!this.canAutoLaunch || typeof enabled !== 'boolean') throw new Error('Login item unavailable');
    return this.enqueue(() => {
      if (process.platform === 'win32') {
        if (enabled || windowsLoginItem()) {
          app.setLoginItemSettings({ name: loginName, openAtLogin: enabled, path: process.execPath });
        }
      } else app.setLoginItemSettings({ openAtLogin: enabled });
      const state = this.state();
      if (!state.canAutoLaunch || state.autoLaunch !== enabled) throw new Error('Login setting was not applied');
      return state;
    });
  }

  update(input: unknown) {
    const patch = validated(input);
    return this.enqueue(() => this.save(patch));
  }

  private async save(patch: Partial<Preferences>) {
    const next = { ...this.current, ...patch };
    const start = next.preventSleep && !this.current.preventSleep;
    if (start) this.preventSleep();
    try {
      await writeDocument(this.filename, JSON.stringify(next));
    } catch (error) {
      if (start) this.stop();
      throw error;
    }
    if (!next.preventSleep) this.stop();
    this.current = next;
    return this.state();
  }

  private preventSleep() {
    const id = powerSaveBlocker.start('prevent-app-suspension');
    if (!powerSaveBlocker.isStarted(id)) throw new Error('Sleep prevention unavailable');
    this.blocker = id;
  }

  async close() {
    await this.pending;
    this.stop();
  }

  private stop() {
    if (this.blocker === undefined) return;
    powerSaveBlocker.stop(this.blocker);
    this.blocker = undefined;
  }
}
