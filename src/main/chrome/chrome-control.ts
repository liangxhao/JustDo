import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { clipboard, shell } from 'electron';

import type { BrowserControlView } from '../../shared/browser-control/browser-control.js';
import { ChromeBrowserLinkChannel, ChromeControlChannel, chromeSetupAddresses } from '../../shared/chrome/chrome.js';
import type { DeviceJob } from '../../shared/protocol.js';
import { mainLog } from '../core/logging/logger.js';
import { focusRunningChrome, launchChrome, openChromeBrowserLink } from './chrome-launch.js';
import { inspectChromeCdp } from './chrome-setup.js';
import { chromeExtensionOrigin, createChromeConnector } from './chromeConnector.js';
import { createDailyChromeBrowser } from './dailyChromeBrowser.js';
import { chromeNativeMessaging } from './native-messaging.js';

interface ChromeControlOptions {
  dataDirectory: string;
  extensionDirectory: string;
  chromeDevToolsEntry: string;
  nodePath(): string | undefined;
  packaged: boolean;
  registerNativeHost: boolean;
  discoverAppServer?(): string | undefined;
  language(): string;
  closing(): boolean;
  changed(documentChanged: boolean): void;
}

function readBundledExtensionVersion(manifest: string): string | undefined {
  try {
    const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown };
    if (typeof version === 'string' && /^\d+(\.\d+){0,3}$/.test(version)) return version;
  } catch { /* Connection settings are available before extension assembly. */ }
}

export function createChromeControl(options: ChromeControlOptions) {
  const { extensionDirectory, discoverAppServer } = options;
  const manifest = resolve(extensionDirectory, 'manifest.json');
  const zh = () => options.language() === 'zh';
  let autoPair = false;

  const chrome = createChromeConnector({ changed(_state, documentChanged) { options.changed(documentChanged); } });
  const daily = createDailyChromeBrowser({
    resolveRuntime: async () => {
      const nodePath = options.nodePath();
      if (!nodePath || !existsSync(options.chromeDevToolsEntry)) throw new Error('Chrome DevTools MCP is unavailable.');
      return { nodePath, entryPath: options.chromeDevToolsEntry };
    },
  });

  function pairForExtension() {
    if (!autoPair || options.closing()) throw new Error('Automatic Chrome pairing is off.');
    return chrome.startPairing(true);
  }

  const native = chromeNativeMessaging({
    directory: options.dataDirectory, executable: resolve(extensionDirectory, '../chrome-native/BrowserControlHost.exe'),
    origin: chromeExtensionOrigin, packaged: options.packaged, permitted: options.registerNativeHost,
    discoverAppServer, async issuePairing() { return pairForExtension(); },
  });

  async function startDiscovery(preferred: boolean, publish: () => void) {
    if (!native.supported || (!preferred && !discoverAppServer)) return;
    try {
      await native.enable();
      autoPair = preferred;
      publish();
    } catch {
      mainLog.warn('ChromeControl', 'Could not start Chrome discovery');
    }
  }

  async function setAutomaticPairing(value: boolean, save: () => Promise<void>) {
    const previous = autoPair;
    if (value) await native.enable();
    else if (!discoverAppServer) await native.disable();
    try { await save(); }
    catch (error) {
      if (value !== previous) {
        if (previous) await native.enable();
        else if (!discoverAppServer) await native.disable();
      }
      throw error;
    }
    autoPair = value;
  }

  function connectSettings({
    listen, state, current, configureAutomatic,
  }: {
    listen(channel: string, handler: (value: unknown, sessionId: unknown) => unknown): void;
    state(): BrowserControlView;
    current(sessionId: unknown): void;
    configureAutomatic(automatic: boolean): Promise<BrowserControlView>;
  }) {
    listen(ChromeBrowserLinkChannel, openChromeBrowserLink);
    listen(ChromeControlChannel.Automatic, value => {
      if (typeof value !== 'boolean') throw new Error('Invalid Chrome automatic pairing preference');
      return configureAutomatic(value);
    });
    listen(ChromeControlChannel.Pair, () => chrome.startPairing());
    listen(ChromeControlChannel.CopyPairing, async () => {
      const { endpoint, code } = await chrome.startPairing();
      clipboard.writeText(endpoint + '/' + code);
    });
    listen(ChromeControlChannel.Reveal, async () => {
      if (!existsSync(manifest)) return false;
      return await shell.openPath(extensionDirectory) === '';
    });
    listen(ChromeControlChannel.Disconnect, () => {
      chrome.revoke();
      return state();
    });
    listen(ChromeControlChannel.Focus, value => {
      current(value);
      return chrome.focus();
    });
    listen(ChromeControlChannel.InspectCdp, () => inspectChromeCdp());
    listen(ChromeControlChannel.OpenChromeSetup, page => {
      if (page !== 'extensions' && page !== 'remoteDebugging') throw new Error('Invalid Chrome setup page');
      clipboard.writeText(chromeSetupAddresses[page]);
      return launchChrome();
    });
    listen(ChromeControlChannel.TestCdp, async () => {
      const connection = daily.test();
      focusRunningChrome();
      // Chrome may show its authorization prompt after the connection starts.
      const refocus = setTimeout(focusRunningChrome, 1_500);
      refocus.unref();
      try { await connection; }
      finally { clearTimeout(refocus); }
    });
  }

  return {
    extension: { ...chrome, prepare: (input: unknown, job: DeviceJob) => chrome.prepare(input, zh(), job) },
    daily: { ...daily, prepare: (input: unknown, job: DeviceJob) => daily.prepare(input, zh(), job) },
    bundledExtensionVersion: readBundledExtensionVersion(manifest),
    automaticPairing: () => ({ available: native.supported, enabled: autoPair }),
    startDiscovery,
    setAutomaticPairing,
    connectSettings,
    launch: launchChrome,
    launchDescription(address?: string) {
      const action = zh() ? '启动 Google Chrome' : 'Start Google Chrome';
      return address ? action + '\n' + address : action;
    },
    pairForExtension,
    async dispose() { await Promise.all([chrome.dispose(), daily.dispose(), native.disable()]); },
  };
}
