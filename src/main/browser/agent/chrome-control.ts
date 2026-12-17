import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { clipboard, shell, type BrowserWindow } from 'electron';

import { BrowserChannel, chromeSetupAddresses } from '../../../shared/browser/browser.js';
import { chromeExtensionOrigin, createChromeConnector } from '../../chrome/chromeConnector.js';
import { focusRunningChrome, launchChrome } from '../../chrome/chrome-launch.js';
import { inspectChromeCdp } from '../../chrome/chrome-setup.js';
import { createDailyChromeBrowser } from '../../chrome/dailyChromeBrowser.js';
import { chromeNativeMessaging } from '../../chrome/native-messaging.js';
import { mainLog } from '../../core/logging/logger.js';
import { writeDocument } from '../../storage/replace-file.js';
import type { connectBrowser } from '../browser.js';
import { browserRouter } from './browser-router.js';
import { createBackgroundBrowser } from './background-browser.js';
import type { BrowserWorkspaceFor } from './browser-tools.js';

function readBundledExtensionVersion(manifest: string): string | undefined {
  try {
    const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown };
    if (typeof version === 'string' && /^\d+(\.\d+){0,3}$/.test(version)) return version;
  } catch { /* Browser and connection settings are available before extension assembly. */ }
}

export function connectChromeControl(options: {
  win: BrowserWindow;
  listen(channel: string, handler: (value: unknown, sessionId: unknown) => unknown): void;
  embedded: ReturnType<typeof connectBrowser>;
  browserDirectory: string;
  workspaceFor?: BrowserWorkspaceFor;
  extensionDirectory: string;
  chromeDevToolsEntry: string;
  nodePath(): string | undefined;
  packaged: boolean;
  registerNativeHost: boolean;
  discoverAppServer?(): string | undefined;
  language(): string;
  maxTabs(): number;
  enabled(): boolean;
  withdraw(ticket: string): void;
}) {
  const { win, listen, extensionDirectory } = options;
  const manifest = resolve(extensionDirectory, 'manifest.json');
  const preference = resolve(options.browserDirectory, 'browser-control.json');
  let allowEmbedded = true;
  let autoPair = false;
  let preferAutoPair = true;
  let disposed = false;
  let settings = Promise.resolve();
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

  const zh = () => options.language() === 'zh';
  const chrome = createChromeConnector({ changed(_state, documentChanged) { router.chromeChanged(documentChanged); } });
  const daily = createDailyChromeBrowser({
    resolveRuntime: async () => {
      const nodePath = options.nodePath();
      if (!nodePath || !existsSync(options.chromeDevToolsEntry)) throw new Error('Chrome DevTools MCP is unavailable.');
      return { nodePath, entryPath: options.chromeDevToolsEntry };
    },
  });
  const native = chromeNativeMessaging({
    directory: options.browserDirectory, executable: resolve(extensionDirectory, '../chrome-native/BrowserControlHost.exe'),
    origin: chromeExtensionOrigin, packaged: options.packaged, permitted: options.registerNativeHost,
    discoverAppServer: options.discoverAppServer,
    async issuePairing() {
      if (!autoPair || disposed) throw new Error('Automatic Chrome pairing is off.');
      return chrome.startPairing(true);
    },
  });

  function state() {
    return { ...router.view(), automaticPairing: { available: native.supported, enabled: autoPair } };
  }

  function changed() {
    if (!win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send(BrowserChannel.ControlUpdate, state());
  }

  const background = createBackgroundBrowser({
    profile: options.embedded.prepareProfile, language: options.language, maxTabs: options.maxTabs, workspaceFor: options.workspaceFor,
    address: options.embedded.safeTarget, proxyCredentials: options.embedded.proxyCredentials,
  });

  const router = browserRouter({
    ...options,
    background,
    bundledExtensionVersion: readBundledExtensionVersion(manifest),
    chrome: { ...chrome, prepare: (input, job) => chrome.prepare(input, zh(), job) },
    daily: { ...daily, prepare: (input, job) => daily.prepare(input, zh(), job) },
    launchChrome,
        launchDescription: address => {
      const action = zh() ? '启动 Google Chrome' : 'Start Google Chrome';
      return address ? action + '\n' + address : action;
    },
    embeddedAllowed: () => allowEmbedded,
    changed,
  });

  if (native.supported && (preferAutoPair || options.discoverAppServer)) {
    settings = native.enable().then(() => { autoPair = preferAutoPair; changed(); }).catch(() => {
      mainLog.warn('BrowserControl', 'Could not start Chrome discovery');
    });
  }

  function configure(change: () => Promise<void>) {
    const request = settings.then(async () => {
      if (disposed) throw new Error('Browser Control is shutting down.');
      await change();
      return state();
    });
    settings = request.then(() => {}, () => {});
    return request;
  }

  const current = (id: unknown) => {
    if (typeof id !== 'string' || !id || router.view().sessionId !== id) throw new Error('Inactive browser conversation');
  };

  listen(BrowserChannel.ControlState, value => {
    if (value !== '') current(value);
    return state();
  });
  listen(BrowserChannel.ControlEmbedded, value => {
    if (typeof value !== 'boolean') throw new Error('Invalid browser control preference');
    return configure(async () => {
      if (allowEmbedded === value) return;
      await writeDocument(preference, JSON.stringify({ embeddedAllowed: value, autoPair: preferAutoPair }));
      allowEmbedded = value;
      router.embeddedPolicyChanged();
    });
  });
  listen(BrowserChannel.ControlAutomatic, value => {
    if (typeof value !== 'boolean') throw new Error('Invalid Chrome automatic pairing preference');
    return configure(async () => {
      const previous = autoPair;
      if (value) await native.enable();
      else if (!options.discoverAppServer) await native.disable();
      try {
        await writeDocument(preference, JSON.stringify({ embeddedAllowed: allowEmbedded, autoPair: value }));
      } catch (error) {
        if (value !== previous) {
          if (previous) await native.enable();
          else if (!options.discoverAppServer) await native.disable();
        }
        throw error;
      }
      autoPair = preferAutoPair = value;
        changed();
    });
  });
  listen(BrowserChannel.ControlPair, async () => {
    return chrome.startPairing();
  });
  listen(BrowserChannel.ControlCopyPairing, async () => {
    const { endpoint, code } = await chrome.startPairing();
    clipboard.writeText(endpoint + '/' + code);
  });
  listen(BrowserChannel.ControlReveal, async () => {
    if (!existsSync(manifest)) return false;
    return await shell.openPath(extensionDirectory) === '';
  });
  listen(BrowserChannel.ControlDisconnect, () => {
    chrome.revoke();
    return state();
  });
  listen(BrowserChannel.ControlFocus, value => {
    current(value);
    return chrome.focus();
  });
  listen(BrowserChannel.ControlInspectCdp, () => inspectChromeCdp());
  listen(BrowserChannel.ControlOpenChromeSetup, page => {
    if (page !== 'extensions' && page !== 'remoteDebugging') throw new Error('Invalid Chrome setup page');
    clipboard.writeText(chromeSetupAddresses[page]);
    return launchChrome();
  });
  listen(BrowserChannel.ControlTestCdp, async () => {
    const connection = daily.test();
    focusRunningChrome();
    // Chrome may show its authorization prompt after the connection starts.
    const refocus = setTimeout(focusRunningChrome, 1_500);
    refocus.unref();
    try { await connection; }
    finally { clearTimeout(refocus); }
  });

  return {
    ...router,
    view: state,
    pairForExtension: () => {
      if (!autoPair || disposed) throw new Error('Automatic Chrome pairing is off.');
      return chrome.startPairing(true);
    },
    backgroundNetwork: { started: background.requestStarted, finished: background.requestFinished },
    async dispose() {
      disposed = true;
      await settings;
      await Promise.all([chrome.dispose(), daily.dispose(), background.dispose(), native.disable()]);
    },
  };
}
