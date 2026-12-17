import { net, type Session } from 'electron';

import { browserFaviconBytes, isBrowserFaviconDataUrl } from '../../../shared/browser/browser.js';
import { webAddress } from '../../../shared/network/web-address.js';
import { detectedImageMime, remoteImageTarget } from '../../core/network/remote-image.js';

type ProxyAuthentication = (details: Electron.AuthInfo) => { username: string; password: string } | undefined;
type Resource = { icon: string } | { redirect: string };

export function normalizeBrowserFavicon(value: unknown) {
  if (isBrowserFaviconDataUrl(value)) return imageData(Buffer.from(value.slice(value.indexOf(',') + 1), 'base64'));
  if (typeof value !== 'string' || value.length > browserFaviconBytes * 3 + 64 ||
      !/^data:image\/svg\+xml(?:;charset=utf-8)?,/i.test(value)) return;
  try {
    return imageData(Buffer.from(decodeURIComponent(value.slice(value.indexOf(',') + 1))));
  } catch {
    return;
  }
}

function imageData(bytes: Buffer) {
  if (bytes.length > browserFaviconBytes) return;
  const mime = detectedImageMime(bytes);
  if (mime) return 'data:' + mime + ';base64,' + bytes.toString('base64');
}

function readResource(browser: Session, url: URL, signal: AbortSignal, sendCookies: boolean,
  authenticate: ProxyAuthentication): Promise<Resource | undefined> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(undefined);
    const request = net.request({
      url: url.href, session: browser, credentials: sendCookies ? 'include' : 'omit', redirect: 'manual',
    });
    request.setHeader('Accept', 'image/*');
    let settled = false;
    let answered = false;
    function finish(result?: Resource) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', stop);
      resolve(result);
    }
    function stop() {
      finish();
      request.abort();
    }
    signal.addEventListener('abort', stop, { once: true });
    request.on('login', (info, reply) => {
      const credential = !settled && !answered && authenticate(info);
      if (!credential) { reply(); return; }
      answered = true;
      reply(credential.username, credential.password);
    });
    request.on('redirect', (_code, _method, redirect) => {
      finish({ redirect });
      request.abort();
    });
    request.on('error', () => finish());
    request.on('abort', () => finish());
    request.on('response', response => {
      const header = response.headers['content-type'];
      const mime = (Array.isArray(header) ? header[0] : header)?.split(';')[0].trim().toLowerCase();
      if (response.statusCode < 200 || response.statusCode >= 300 || Number(response.headers['content-length']) > browserFaviconBytes ||
          (mime && !mime.startsWith('image/') && mime !== 'application/octet-stream' && mime !== 'binary/octet-stream')) {
        stop();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (bytes: Buffer) => {
        if (settled) return;
        size += bytes.length;
        if (size > browserFaviconBytes) stop();
        else chunks.push(bytes);
      });
      response.on('end', () => {
        if (settled) return;
        const icon = imageData(Buffer.concat(chunks, size));
        finish(icon ? { icon } : undefined);
      });
      response.on('error', () => finish());
      response.on('aborted', () => finish());
    });
    request.end();
  });
}

export async function loadBrowserFavicon(browser: Session, page: string, candidates: readonly string[],
  controller: AbortSignal, authenticate: ProxyAuthentication, useSiteCookies = false) {
  const pageUrl = remoteImageTarget(page);
  if (!pageUrl || controller.aborted) return;
  const signal = AbortSignal.any([controller, AbortSignal.timeout(10000)]);
  const fallback = new URL('/favicon.ico', pageUrl).href;
  for (const candidate of new Set([...candidates, fallback])) {
    if (signal.aborted) return;
    const embedded = normalizeBrowserFavicon(candidate);
    if (embedded) return embedded;
    let address = candidate;
    for (let redirects = 0; redirects <= 3 && !signal.aborted; redirects++) {
      const safe = address.length <= 4096 && webAddress(address);
      const url = safe && remoteImageTarget(safe);
      if (!url || (pageUrl.protocol === 'https:' && url.protocol !== 'https:')) break;
      try {
        const result = await readResource(browser, url, signal, useSiteCookies && url.origin === pageUrl.origin, authenticate);
        if (!result || signal.aborted) break;
        if ('icon' in result) return result.icon;
        address = result.redirect;
      } catch {
        break;
      }
    }
  }
}
