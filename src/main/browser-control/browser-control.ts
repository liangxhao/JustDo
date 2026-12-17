import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { BrowserWindow } from 'electron';

import { BrowserControlChannel } from '../../shared/browser-control/browser-control.js';
import { createBackgroundBrowser } from '../browser/agent/background-browser.js';
import type { BrowserWorkspaceFor } from '../browser/agent/browser-tools.js';
import type { connectBrowser } from '../browser/browser.js';
import { createChromeControl } from '../chrome/chrome-control.js';
import { mainLog } from '../core/logging/logger.js';
import { writeDocument } from '../storage/replace-file.js';
import { browserRouter } from './browser-router.js';

export function connectBrowserControl(options: {
  win: BrowserWindow;
  listen(channel: string, handler: (value: unknown, sessionId: unknown) => unknown): void;
  embedded: ReturnType<typeof connectBrowser>;
  browserDirectory: string;
  workspaceFor?: BrowserWorkspaceFor;
  chrome: Omit<Parameters<typeof createChromeControl>[0], 'changed' | 'closing' | 'dataDirectory' | 'language'>;
  language(): string;
  maxTabs(): number;
  enabled(): boolean;
  withdraw(ticket: string): void;
}) {
  const { win, listen } = options;
  const preference = resolve(options.browserDirectory, 'browser-control.json');
  let allowEmbedded = true;
  let preferAutoPair = true;
  let disposed = false;
  try {
    const stored = JSON.parse(readFileSync(preference, 'utf8')) as Record<string, unknown>;
    allowEmbedded = stored.embeddedAllowed !== false;
    preferAutoPair = stored.autoPair !== false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      allowEmbedded = false;
      mainLog.warn('BrowserControl', 'Could not read browser control preferences');
    }
  }

  const background = createBackgroundBrowser({
    profile: options.embedded.prepareProfile, language: options.language, maxTabs: options.maxTabs, workspaceFor: options.workspaceFor,
    address: options.embedded.safeTarget, proxyCredentials: options.embedded.proxyCredentials,
  });
  const chrome = createChromeControl({
    ...options.chrome,
    dataDirectory: options.browserDirectory,
    language: options.language,
    closing: () => disposed,
    changed(documentChanged) { router.chromeChanged(documentChanged); },
  });
  const router = browserRouter({
    embedded: options.embedded,
    enabled: options.enabled,
    withdraw: options.withdraw,
    background,
    bundledExtensionVersion: chrome.bundledExtensionVersion,
    chrome: chrome.extension,
    daily: chrome.daily,
    launchChrome: chrome.launch,
    launchDescription: chrome.launchDescription,
    embeddedAllowed: () => allowEmbedded,
    changed,
  });

  function state() {
    return { ...router.view(), automaticPairing: chrome.automaticPairing() };
  }

  function changed() {
    if (!win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send(BrowserControlChannel.Update, state());
  }

  let settings = chrome.startDiscovery(preferAutoPair, changed);

  function configure(change: () => Promise<void>) {
    const request = settings.then(async () => {
      if (disposed) throw new Error('Browser Control is shutting down.');
      await change();
      return state();
    });
    settings = request.then(() => {}, () => {});
    return request;
  }

  function current(id: unknown) {
    if (typeof id !== 'string' || !id || router.view().sessionId !== id) throw new Error('Inactive browser conversation');
  }

  function save(embeddedAllowed: boolean, autoPair: boolean) {
    return writeDocument(preference, JSON.stringify({ embeddedAllowed, autoPair }));
  }

  listen(BrowserControlChannel.State, value => {
    if (value !== '') current(value);
    return state();
  });
  listen(BrowserControlChannel.Embedded, value => {
    if (typeof value !== 'boolean') throw new Error('Invalid browser control preference');
    return configure(async () => {
      if (allowEmbedded === value) return;
      await save(value, preferAutoPair);
      allowEmbedded = value;
      router.embeddedPolicyChanged();
    });
  });

  chrome.connectSettings({
    listen,
    state,
    current,
    configureAutomatic: value => configure(async () => {
      await chrome.setAutomaticPairing(value, () => save(allowEmbedded, value));
      preferAutoPair = value;
      changed();
    }),
  });

  return {
    ...router,
    view: state,
    pairForExtension: chrome.pairForExtension,
    backgroundNetwork: { started: background.requestStarted, finished: background.requestFinished },
    async dispose() {
      disposed = true;
      await settings;
      await Promise.all([chrome.dispose(), background.dispose()]);
    },
  };
}
