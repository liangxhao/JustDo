import { webAddress } from './browser.js';

export const BrowserLinkChannel = 'browser:open-system-link';
export const ChromeBrowserLinkChannel = 'browser:open-chrome-link';

export function browserLinkAddress(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return;
  const address = webAddress(value);
  return address && address.length <= 2048 ? address : undefined;
}
