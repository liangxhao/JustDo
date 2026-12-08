import { session } from 'electron';

import {
  BrowserProxyStatus,
  getBrowserProxyCredentials,
  getBrowserProxySessionState,
  registerBrowserProxySession,
} from './systemProxyPreference';

export const WebFetchRouteError = {
  InvalidRequest: 'invalid-request',
  Changed: 'route-changed',
  Unavailable: 'route-unavailable',
  Unsupported: 'unsupported-proxy-route',
  RelayFailed: 'relay-failed',
} as const;

export type WebFetchRouteError = (typeof WebFetchRouteError)[keyof typeof WebFetchRouteError];

type WebFetchBrowserRoute = { kind: 'direct' } | { kind: 'proxy'; url: string } | { kind: 'unsupported' };

type BrowserRouteResolution = {
  generation: number;
  routes: WebFetchBrowserRoute[];
  authenticatedProxyUrls: ReadonlyMap<number, string>;
};

const PROXY_SCHEMES = {
  PROXY: 'http',
  HTTP: 'http',
  HTTPS: 'https',
  SOCKS5: 'socks5',
} as const;

export function getWebFetchBrowserProxySession(): Electron.Session {
  return session.fromPartition('web-fetch-proxy-resolver', { cache: false });
}

function parseProxyRoutes(value: string): WebFetchBrowserRoute[] {
  const entries = value.split(';').map(entry => entry.trim()).filter(Boolean);
  if (!entries.length) throw new Error(WebFetchRouteError.Unavailable);
  return entries.map((route): WebFetchBrowserRoute => {
    if (route === 'DIRECT') return { kind: 'direct' };
    const match = /^(PROXY|HTTP|HTTPS|SOCKS5) ([a-zA-Z0-9._-]+|\[[\da-fA-F:.]+\]):(\d{1,5})$/u.exec(route);
    if (!match) return { kind: 'unsupported' };
    const [, type, host, portText] = match;
    if (Number(portText) === 0) return { kind: 'unsupported' };
    const url = URL.parse(`${PROXY_SCHEMES[type as keyof typeof PROXY_SCHEMES]}://${host}:${portText}`);
    return url ? { kind: 'proxy', url: url.href } : { kind: 'unsupported' };
  });
}

const proxyHostname = (url: URL): string => url.hostname.replace(/^\[|\]$/gu, '').toLowerCase();

export async function resolveWebFetchBrowserRoutes(
  target: Electron.Session,
  url: string,
  signal: AbortSignal,
): Promise<BrowserRouteResolution> {
  while (!signal.aborted) {
    await registerBrowserProxySession(target);
    signal.throwIfAborted();
    const before = getBrowserProxySessionState(target);
    if (before.status !== BrowserProxyStatus.READY) continue;
    const result = await target.resolveProxy(url).then(proxyResult => ({ proxyResult }), error => ({ error }));
    signal.throwIfAborted();
    const after = getBrowserProxySessionState(target);
    // A settings save can change the session while Chromium is resolving PAC.
    // Re-resolve the route without replaying any request to the target.
    if (after.generation !== before.generation || after.status !== BrowserProxyStatus.READY) continue;
    if ('error' in result) throw result.error;
    const routes = parseProxyRoutes(result.proxyResult);
    const credentials = getBrowserProxyCredentials();
    const authenticatedProxyUrls = new Map<number, string>();
    if (credentials) {
      routes.forEach((route, index) => {
        if (route.kind !== 'proxy') return;
        const proxy = new URL(route.url);
        if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') return;
        const port = Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80));
        if (proxyHostname(proxy) !== credentials.host || port !== credentials.port) return;
        proxy.username = encodeURIComponent(credentials.username);
        proxy.password = encodeURIComponent(credentials.password);
        authenticatedProxyUrls.set(index, proxy.href);
      });
    }
    return { generation: after.generation, routes, authenticatedProxyUrls };
  }
  throw signal.reason;
}
