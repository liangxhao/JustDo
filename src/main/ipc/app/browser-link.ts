import { shell } from 'electron';

import { browserLinkAddress } from '../../../shared/browser/browser-link.js';
import { launchChrome } from '../../chrome/chrome-launch.js';

export async function openSystemBrowserLink(input: unknown) {
  const address = browserLinkAddress(input);
  if (!address) return false;
  try {
    await shell.openExternal(address);
    return true;
  } catch {
    return false;
  }
}

export async function openChromeBrowserLink(input: unknown) {
  const address = browserLinkAddress(input);
  return address ? launchChrome(address) : false;
}
