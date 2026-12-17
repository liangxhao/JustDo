import { shell } from 'electron';

import { browserLinkAddress, mailLinkAddress } from '../../../shared/network/browser-link.js';

export async function openSystemBrowserLink(input: unknown) {
  const address = browserLinkAddress(input) ?? mailLinkAddress(input);
  if (!address) return false;
  try {
    await shell.openExternal(address);
    return true;
  } catch {
    return false;
  }
}
