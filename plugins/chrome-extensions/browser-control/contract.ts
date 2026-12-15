import type { PageTask } from '../../extensions/browser-control/browserPage.js';

export const chromeProtocol = 2;
export const chromeSocketPath = '/browser-control';
export const chromeMessageLimit = 192 * 1024;
export const chromeImageLimit = 1536 * 1024;
export const chromeFrameLimit = chromeImageLimit + 1024;
export const chromeOperationTimeout = 15_000;
export const chromeOpenedTabLimit = 10;
export const chromeNativeHost = 'com.browser_control.harness';
export const chromeDevNativeHost = 'com.browser_control.harness_dev';
export type ChromeAccessMode = 'selected' | 'all';

export interface ChromeDocument {
  grant: string;
  document: string;
  url: string;
  title: string;
  taskRun?: string;
}

export interface ChromeImage { data: string; mimeType: 'image/jpeg' | 'image/png' }

export type ChromeRequest = { id: string; run?: string } & (
  | { type: 'focus'; target: ChromeDocument }
  | { type: 'page'; target: ChromeDocument; task: PageTask; requireActive?: true }
  | { type: 'screenshot'; target: ChromeDocument; format: 'png' | 'jpeg'; expires: number; requireActive?: true }
  | { type: 'tabs'; candidates: (Pick<ChromeDocument, 'grant' | 'document'> & { requireActive?: true })[]; expires: number }
  | { type: 'open'; url: string; run: string; expires: number }
);

export type ChromeReply = {
  type: 'reply';
  id: string;
} & ({ result: string; image?: ChromeImage } | { failure: 'stale' | 'unknown' });

export type ChromeClientMessage =
  | { type: 'pair'; code: string; version: number }
  | { type: 'pages'; pages: ChromeDocument[]; active?: string; accessMode: ChromeAccessMode }
  | { type: 'keepalive' }
  | ChromeReply;

export type ChromeHostMessage = { type: 'paired'; version: number } | { type: 'release'; run: string } | ChromeRequest;

export function chromeAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\/[^/?#\s]+(?:[/?#]|$)/iu.test(value) ||
      /[\p{Cc}\\]/u.test(value)) return;
  const address = URL.parse(value);
  if (!address || address.username || address.password) return;
  const sensitive = /^(?:(?:access[_-]?|id[_-]?|refresh[_-]?)?token|password|secret|code|api[_-]?key|(?:x-amz-|x-goog-)?signature|sig)$/i;
  const fragment = new URLSearchParams(address.hash.slice(1).replace(/\?/g, '&'));
  if ([...address.searchParams.keys(), ...fragment.keys()].some(key => sensitive.test(key))) return;
  return address.href;
}

export function chromeOpenedTabs(value: unknown): { url?: string; title?: string }[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, chromeOpenedTabLimit).flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const { url, title } = item as Record<string, unknown>;
    const address = chromeAddress(url);
    if (!address) return [{}];
    return [{ url: address, ...(typeof title === 'string' && title.trim() && { title: chromeTitle(title, address) }) }];
  });
}

export function chromeTitle(value: unknown, address: string) {
  return (typeof value === 'string' && value.slice(0, 360).replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 180)) || new URL(address).host;
}
