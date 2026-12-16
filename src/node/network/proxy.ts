import { addAbortListener } from 'node:events';
import { Agent, ProxyAgent, type Dispatcher } from 'undici';

import { type ProxyConfig, normalizeProxy } from '../../shared/network/proxy.js';

// null requests the credential once, before the Host loads runtime extensions.
export interface ProxyLookup { proxyLookup: number; target: string | null }
export interface ProxyRoute { proxyRoute: number; route?: string }

// Chromium evaluates HTTP paths but strips HTTPS paths before calling PAC.
// Never forward URL credentials, fragments or query parameters, even over IPC.
export function proxyTarget(url: URL) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Invalid proxy lookup');
  return url.origin + (url.protocol === 'http:' ? url.pathname : '/');
}

function firstRoute(rule: string) {
  for (const [index, entry] of rule.split(';').entries()) {
    const route = entry.trim();
    if (/^DIRECT$/i.test(route)) {
      if (index === 0) return '';
      // An unsupported or malformed proxy must not become permission to go direct.
      continue;
    }
    const match = /^(PROXY|HTTP|HTTPS)\s+(\S+)$/i.exec(route);
    if (!match) continue;
    const url = (match[1].toUpperCase() === 'HTTPS' ? 'https://' : 'http://') + match[2];
    try {
      return normalizeProxy('application', { mode: 'manual', url, bypass: '' }).url;
    } catch { /* Consider another explicit proxy before any request is sent. */ }
  }
  throw new Error('Unsupported system proxy');
}

const nativeFetch = globalThis.fetch;
let agents = new Map<string, Dispatcher>();

// Pi obtains fetch from globalThis when it creates an OpenAI client. Keep Request,
// Response, FormData and AbortSignal native so streaming and speech uploads are intact.
export function applyApplicationProxy(config: ProxyConfig, resolve: (target: string, signal?: AbortSignal) => Promise<string>, token?: string) {
  const current = new Map<string, Dispatcher>();
  const rules = config.bypass ? config.bypass.split(',') : [];
  async function dispatcherFor(url: URL, signal?: AbortSignal | null) {
    signal?.throwIfAborted();
    let proxy = '';
    if (config.mode === 'manual') {
      const host = url.hostname.replace(/\.$/, '');
      if (!rules.some(rule => rule.startsWith('*.') ? host.endsWith(rule.slice(1)) : host === rule))
        proxy = config.url;
    } else if (config.mode === 'system') {
      const target = proxyTarget(url);
      if (!signal) proxy = firstRoute(await resolve(target));
      else {
        let subscription: Disposable | undefined;
        try {
          const cancelled = new Promise<never>((_, reject) => {
            subscription = addAbortListener(signal, () => reject(signal.reason));
          });
          proxy = firstRoute(await Promise.race([resolve(target, signal), cancelled]));
        } finally {
          subscription?.[Symbol.dispose]();
        }
      }
    }
    signal?.throwIfAborted();
    if (current !== agents) throw new Error('Proxy changed before dispatch');
    let dispatcher = current.get(proxy);
    if (!dispatcher) {
      dispatcher = proxy ? new ProxyAgent({ uri: proxy, proxyTunnel: false,
        token: config.mode === 'manual' ? token : undefined }) : new Agent();
      current.set(proxy, dispatcher);
    }
    return dispatcher;
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const dispatcher = await dispatcherFor(url, signal);
    if (current !== agents) throw new Error('Proxy changed before dispatch');
    // A redirect could send an authenticated body to a different origin while
    // reusing the first origin's bypass decision and dispatcher.
    const options: RequestInit & { dispatcher: Dispatcher } = { ...init, dispatcher };
    if (config.mode !== 'direct' && init?.redirect !== 'manual') options.redirect = 'error';
    return nativeFetch(input, options);
  };
  // Gracefully drain requests already submitted before the setting changed.
  for (const agent of agents.values()) void agent.close().catch(() => {});
  agents = current;
  return dispatcherFor;
}
