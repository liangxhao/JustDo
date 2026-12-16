import { webAddress } from './browser.js';

export const BrowserLinkChannel = 'browser:open-system-link';
export const ChromeBrowserLinkChannel = 'browser:open-chrome-link';

export function browserLinkAddress(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return;
  const address = webAddress(value);
  return address && address.length <= 2048 ? address : undefined;
}

export function localHtmlNavigationSuffix(value: unknown) {
  if (typeof value === 'string' && value.length <= 2048 && /^[?#]/u.test(value) && !/[\\\p{Cc}]/u.test(value))
    return value;
}

export function mailLinkAddress(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\p{Cc}]/u.test(value)) return;
  const url = URL.parse(value);
  if (url?.protocol !== 'mailto:' || url.host || url.hash) return;
  try {
    const address = decodeURIComponent(url.pathname);
    if (/^[^\s@,;:/?#]+@[^\s@,;:/?#]+(?:,[^\s@,;:/?#]+@[^\s@,;:/?#]+)*$/u.test(address) &&
        !/[\\\p{Cc}]/u.test(decodeURIComponent(url.href))) return url.href;
  } catch { /* Invalid encoding. */ }
}
