import { Agent, ProxyAgent, type Dispatcher } from 'undici';

import { type ProxyConfig, normalizeProxy } from '../proxy.js';

// null requests the credential once, before the Host loads runtime extensions.
export interface ProxyLookup { proxyLookup: number; origin: string | null }
export interface ProxyRoute { proxyRoute: number; route?: string }

function firstRoute(rule: string) {
  const first = rule.split(';', 1)[0].trim();
  if (first === 'DIRECT') return '';
  const match = /^(PROXY|HTTP|HTTPS)\s+(\S+)$/.exec(first);
  if (!match) throw new Error('Unsupported system proxy');
  const url = (match[1] === 'HTTPS' ? 'https://' : 'http://') + match[2];
  return normalizeProxy('application', { mode: 'manual', url, bypass: '' }).url;
}

const nativeFetch = globalThis.fetch;
let agents = new Map<string, Dispatcher>();

// Pi obtains fetch from globalThis when it creates an OpenAI client. Keep Request,
// Response, FormData and AbortSignal native so streaming and speech uploads are intact.
export function applyApplicationProxy(config: ProxyConfig, resolve: (origin: string) => Promise<string>, token?: string) {
  const current = new Map<string, Dispatcher>();
  const rules = config.bypass ? config.bypass.split(',') : [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    let proxy = '';
    if (config.mode === 'manual') {
      const host = url.hostname.replace(/\.$/, '');
      if (!rules.some(rule => rule.startsWith('*.') ? host.endsWith(rule.slice(1)) : host === rule))
        proxy = config.url;
    } else if (config.mode === 'system') {
      proxy = firstRoute(await resolve(url.origin));
    }
    if (current !== agents) throw new Error('Proxy changed before dispatch');
    let dispatcher = current.get(proxy);
    if (!dispatcher) {
      dispatcher = proxy ? new ProxyAgent({ uri: proxy, proxyTunnel: false,
        token: config.mode === 'manual' ? token : undefined }) : new Agent();
      current.set(proxy, dispatcher);
    }
    // A redirect could send an authenticated body to a different origin while
    // reusing the first origin's bypass decision and dispatcher.
    const options: RequestInit & { dispatcher: Dispatcher } = { ...init, dispatcher };
    if (config.mode !== 'direct' && init?.redirect !== 'manual') options.redirect = 'error';
    return nativeFetch(input, options);
  };
  // Gracefully drain requests already submitted before the setting changed.
  for (const agent of agents.values()) void agent.close().catch(() => {});
  agents = current;
}
