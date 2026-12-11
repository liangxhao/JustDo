import { clipboard, ipcMain } from 'electron';

import type { BrowserActionResult, BrowserConnectionTestResult } from '../../../shared/browser/browser';
import { ChromeIpc } from '../../../shared/chrome/chrome';
import {
  copyChromeExtensionPairing,
  launchOrFocusChrome,
  openChromeExtensionFolder,
  openChromeUrl,
  resolveChromeExtensionPath,
} from '../../chrome/chromeSettings';

interface ChromeHandlerDependencies {
  testExtensionConnection: () => Promise<BrowserConnectionTestResult>;
  pairExtension: () => Promise<{ pairingString: string }>;
}

/** Privileged Chrome actions are available only to the application's main frame. */
export const registerChromeHandlers = ({
  testExtensionConnection,
  pairExtension,
}: ChromeHandlerDependencies): void => {
  const handle = (
    channel: string,
    operation: (...args: unknown[]) => Promise<BrowserActionResult>,
  ) => {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (event.sender.getType() !== 'window' || event.senderFrame !== event.sender.mainFrame) {
        return { success: false, error: 'Access denied' } satisfies BrowserActionResult;
      }
      return operation(...args);
    });
  };

  handle(ChromeIpc.OpenUrl, url => openChromeUrl(url));
  handle(ChromeIpc.OpenRemoteDebugging, async () => {
    clipboard.writeText('chrome://inspect/#remote-debugging');
    return launchOrFocusChrome();
  });
  handle(ChromeIpc.OpenExtensionManagement, async () => {
    clipboard.writeText('chrome://extensions');
    return launchOrFocusChrome();
  });
  handle(ChromeIpc.RevealExtension, async () => {
    try {
      await openChromeExtensionFolder(resolveChromeExtensionPath());
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  handle(ChromeIpc.CopyExtensionPairing, async () => {
    try {
      await copyChromeExtensionPairing(pairExtension);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  handle(ChromeIpc.TestExtensionConnection, testExtensionConnection);
};
