import { app, webContents, type WebContents } from 'electron';

import {
  BROWSER_AUTHENTICATION_EXECUTABLE,
  BROWSER_AUTHENTICATION_LOCAL_ENDPOINT as AUTHENTICATION_URL,
  BROWSER_AUTHENTICATION_LOCAL_PORT,
} from './browserAuthenticationConfig.js';

const networkSchemes = new Set(['http:', 'https:', 'ws:', 'wss:']);
let guard: { relayPort?: number; pages: WeakMap<WebContents, () => boolean> } | undefined;

type Details = Electron.OnBeforeSendHeadersListenerDetails;

function hostname(url: URL) {
  return url.hostname.replace(/\.+$/u, '');
}

function targetPort(url: URL) {
  return Number(url.port || (url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80));
}

function localHostname(host: string) {
  if (host === 'localhost' || host.endsWith('.localhost') || /^127(?:\.\d{1,3}){3}$/.test(host) ||
      ['[::1]', '[::]', '0.0.0.0', 'loopback', 'localhost.localdomain', 'localhost6', 'localhost6.localdomain6'].includes(host))
    return true;
  const mapped = /^\[::ffff:([\da-f]+):([\da-f]+)\]$/u.exec(host);
  if (!mapped) return false;
  const upper = Number.parseInt(mapped[1], 16);
  return upper >> 8 === 127 || (upper === 0 && Number.parseInt(mapped[2], 16) === 0);
}

/** Managed pages keep their own lifecycle. A session or origin alone does not grant access. */
export function registerBrowserAuthenticationPage(page: WebContents, isCurrent: () => boolean) {
  if (guard?.relayPort !== undefined) guard.pages.set(page, isCurrent);
}

/** Keep the service and relay out of browser recordings, history, and agent diagnostics. */
export function isBrowserAuthenticationAuthority(value: string) {
  if (!guard && !BROWSER_AUTHENTICATION_EXECUTABLE) return false;
  const url = URL.parse(value);
  if (!url || !networkSchemes.has(url.protocol)) return false;
  const host = hostname(url);
  const port = targetPort(url);
  return (host === AUTHENTICATION_URL.hostname && port === BROWSER_AUTHENTICATION_LOCAL_PORT) ||
    (port === guard?.relayPort && localHostname(host));
}

function header(headers: Record<string, string>, name: string): string | undefined {
  const matches = Object.entries(headers).filter(([key]) => key.toLowerCase() === name);
  return matches.length === 1 ? matches[0][1].trim() : undefined;
}

function permitsAuthentication(browserSession: Electron.Session, details: Details): boolean {
  if (details.url !== AUTHENTICATION_URL.href || details.resourceType === 'mainFrame' ||
      details.resourceType === 'subFrame' || (details.method !== 'POST' && details.method !== 'OPTIONS'))
    return false;
  const origin = header(details.requestHeaders, 'origin');
  const source = origin ? URL.parse(origin) : null;
  if (source?.protocol !== 'https:' || source.origin !== origin || localHostname(hostname(source)) ||
      (details.frame && details.frame.origin !== origin)) return false;
  if (details.method === 'OPTIONS' && header(details.requestHeaders, 'access-control-request-method') !== 'POST')
    return false;
  const id = details.webContentsId ?? details.webContents?.id;
  if (id === undefined || id <= 0) return false;
  const page = details.webContents ?? webContents.fromId(id);
  return !!page && page.id === id && !page.isDestroyed() && page.session === browserSession &&
    guard?.pages.get(page)?.() === true;
}

function blocked(browserSession: Electron.Session, details: Details): boolean {
  if (!guard) return false;
  const target = URL.parse(details.url);
  if (!target || !networkSchemes.has(target.protocol)) return false;
  const host = hostname(target);
  const port = targetPort(target);
  if (port === guard.relayPort && localHostname(host)) return true;
  if (host !== AUTHENTICATION_URL.hostname || port !== BROWSER_AUTHENTICATION_LOCAL_PORT) return false;
  if (guard.relayPort === undefined) return true;
  try {
    return !permitsAuthentication(browserSession, details);
  } catch {
    // A frame or window may retire while Chromium is resolving the request.
    return true;
  }
}

/** Without a relay, the configured service is blocked while ordinary sites keep their route. */
export function installBrowserTransportRequestGuard(port?: number): () => void {
  if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65_535 ||
      port === BROWSER_AUTHENTICATION_LOCAL_PORT))
    throw new Error('Invalid browser authentication relay port.');
  if (guard) throw new Error('Browser authentication request guard is already installed.');
  const current = { relayPort: port, pages: new WeakMap<WebContents, () => boolean>() };
  guard = current;
  const filter = {
    urls: [...networkSchemes].flatMap(scheme => {
      const authority = `${scheme}//${AUTHENTICATION_URL.hostname}:${BROWSER_AUTHENTICATION_LOCAL_PORT}/*`;
      return port === undefined ? [authority] : [
        authority, `${scheme}//${AUTHENTICATION_URL.hostname}:${port}/*`, `${scheme}//127.0.0.1:${port}/*`,
      ];
    }),
  };
  const install = (browserSession: Electron.Session) => {
    browserSession.webRequest.onBeforeSendHeaders(filter, (details, callback) =>
      callback(blocked(browserSession, details) ? { cancel: true } : {}));
  };
  app.on('session-created', install);
  return () => {
    if (guard !== current) return;
    guard = undefined;
    app.removeListener('session-created', install);
  };
}
