import { webAddress } from '../../shared/network/web-address.js';
import { embeddedBrowserAddress } from './browser-network-policy.js';

const pdfViewer = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html';
const pdfStream = /^chrome-extension:\/\/mhjfbmdgcfjbbpaeojofohoefgiehjai\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const pdfDocuments = new WeakMap<Electron.WebContents, string>();
const withoutFragment = (url?: string) => url?.split('#', 1)[0];

export function isBrowserPdf(page: Electron.WebContents) {
  const address = pdfDocuments.get(page);
  return !!address && !page.isDestroyed() && address === withoutFragment(page.getURL());
}

export function browserFrameNavigation(url: string, main: boolean, frame?: Electron.WebFrameMain | null): boolean {
  if (embeddedBrowserAddress(url)) return true;
  if (main) return false;
  if (url === 'about:blank' || url === 'about:srcdoc') return true;
  try {
    return pdfStream.test(url) && frame?.parent?.url === pdfViewer;
  } catch {
    return false;
  }
}

export function browserPdfViewers(profile: Electron.Session) {
  profile.webRequest.onHeadersReceived((details, next) => {
    const page = details.webContents;
    if (details.resourceType === 'mainFrame' && page && !page.isDestroyed()) {
      const address = withoutFragment(webAddress(details.url));
      const mediaType = Object.entries(details.responseHeaders ?? {})
        .find(([name]) => name.toLowerCase() === 'content-type')?.[1][0];
      if (address && mediaType && /^application\/pdf(?:\s*;|\s*$)/i.test(mediaType))
        pdfDocuments.set(page, address);
    }
    next({});
  });
  return (details: Electron.OnBeforeRequestListenerDetails) => {
    const page = details.webContents;
    if (!page) return false;
    if (details.resourceType === 'mainFrame') pdfDocuments.delete(page);
    if (details.resourceType !== 'subFrame' || details.url !== pdfViewer) return false;
    const address = pdfDocuments.get(page);
    // The native viewer can open only as a child of the doc served as PDF.
    try { return !!address && address === withoutFragment(details.frame?.parent?.url); }
    catch { return false; }
  };
}

/** The real Chromium inspector shares the page's Session. Its first load has no devToolsWebContents yet. */
export function browserDevToolsRequest(details: Electron.OnBeforeRequestListenerDetails, profile: Electron.Session): boolean {
  const url = URL.parse(details.url);
  if (url?.protocol !== 'devtools:' || url.hostname !== 'devtools' || !url.pathname.startsWith('/bundled/') ||
      url.username || url.password || url.port) return false;
  try {
    const page = details.webContents;
    const id = details.webContentsId ?? page?.id;
    return !!page && typeof id === 'number' && id > 0 && page.id === id && !page.isDestroyed() &&
      page.getType() === 'remote' && page.session === profile;
  } catch {
    // Chromium can destroy the inspector as the browser closes its tab.
    return false;
  }
}
