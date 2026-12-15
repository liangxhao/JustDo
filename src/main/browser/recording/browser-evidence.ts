import type { WebContents } from 'electron';
import { demoLimit, type BrowserExchange } from '../../../shared/browser/browser.js';

// This fixed function returns a boolean from an isolated world. Field data stays there.
function safeViewport() {
  let budget = 15000;
  function safe(root: Document | ShadowRoot): boolean {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let element = walk.nextNode() as Element | null; element; element = walk.nextNode() as Element | null) {
      if (--budget < 0) return false;
      if (element.shadowRoot && !safe(element.shadowRoot)) return false;
      if (!element.matches('iframe, frame, embed, object, input, textarea, select, [contenteditable], [role="textbox"]')) continue;
      if (element instanceof HTMLInputElement && ['button', 'checkbox', 'radio', 'reset', 'submit'].includes(element.type)) continue;
      if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
          element.type !== 'password' && !element.matches(':autofill') && !element.value.length) continue;
      for (const rect of element.getClientRects()) {
        if (rect.width && rect.height && rect.left < innerWidth && rect.top < innerHeight && rect.right > 0 && rect.bottom > 0)
          return false;
      }
    }
    return true;
  }
  return safe(document);
}

export async function screenshot(web: WebContents, current: () => boolean) {
  const check = () => web.executeJavaScriptInIsolatedWorld(1003, [{ code: '(' + safeViewport.toString() + ')()' }], false);
  if (!await check() || !current()) return;
  let image = await web.capturePage();
  if (!current() || image.isEmpty() || !await check() || !current()) return;
  const { width, height } = image.getSize();
  const scale = Math.min(1, 1280 / Math.max(width, height));
  if (scale < 1) image = image.resize({ width: Math.round(width * scale), height: Math.round(height * scale) });
  const jpeg = image.toJPEG(82);
  if (jpeg.length && jpeg.length <= 1024 * 1024) return jpeg;
}

// Collect only enumerated methods and measurements. Page numbers are local to
// this review, not hostnames, URLs or Chromium request identifiers.
export function exchanges(current: () => WebContents | undefined, publish: () => void, next: () => number) {
  const pending = new Map<number, { start: number; method: string; step?: number }>();
  const rows: BrowserExchange[] = [];
  const methods = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
  let site = 1;
  function valid(details: Electron.OnBeforeRequestListenerDetails | Electron.OnCompletedListenerDetails |
    Electron.OnErrorOccurredListenerDetails) {
    const web = current();
    if (!web || details.resourceType !== 'xhr' || web.id !== details.webContentsId || details.frame !== web.mainFrame) return false;
    const url = URL.parse(details.url);
    return !!url && !url.username && !url.password && url.origin === URL.parse(web.getURL())?.origin;
  }
  return {
    rows,
    begin(details: Electron.OnBeforeRequestListenerDetails, step?: number) {
      pending.delete(details.id);
      if (rows.length + pending.size >= demoLimit.requests || !methods.has(details.method) || !valid(details)) return;
      pending.set(details.id, { start: performance.now(), method: details.method, step });
    },
    finish(details: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails) {
      const item = pending.get(details.id);
      pending.delete(details.id);
      if (!item || !valid(details)) return;
      const status = 'statusCode' in details && details.statusCode >= 100 && details.statusCode < 600 ? details.statusCode : 0;
      rows.push({ id: next(), site, method: item.method, status, step: item.step,
        milliseconds: Math.round(performance.now() - item.start) });
      publish();
    },
    reset() { pending.clear(); site++; },
    clear() { pending.clear(); rows.length = 0; site = 1; },
  };
}
