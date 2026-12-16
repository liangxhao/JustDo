import { AsyncLocalStorage } from 'node:async_hooks';

import { getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from 'undici';

import { normalizeProxy } from '../../shared/network/proxy.js';
import { type ProxyLookup, type ProxyRoute, applyApplicationProxy } from '../../node/network/proxy.js';
import { trustSystemCertificates } from '../../node/network/trust.js';

const nativeRequest = new AsyncLocalStorage<AbortSignal>();

/** Apply desktop routing to a native plugin's Undici requests within this execution. */
export function withApplicationProxy<T>(signal: AbortSignal, run: () => T): T {
  return nativeRequest.run(signal, run);
}

function dispatchUrl({ origin, path }: Dispatcher.DispatchOptions) {
  const base = origin && URL.parse(origin);
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash || !path.startsWith('/')) throw new Error('Invalid native request origin');
  // Prepend the verified origin directly so even a path starting with // keeps that origin.
  const url = URL.parse(base.origin + path);
  if (!url || url.origin !== base.origin || url.hash) throw new Error('Invalid native request target');
  return url;
}

function installNativeRouting(dispatcherFor: ReturnType<typeof applyApplicationProxy>) {
  const previous = getGlobalDispatcher();
  setGlobalDispatcher(previous.compose(next => (options, handler) => {
    const signal = nativeRequest.getStore();
    if (!signal) return next(options, handler);
    void (async () => {
      const dispatcher = await dispatcherFor(dispatchUrl(options), signal);
      signal.throwIfAborted();
      dispatcher.dispatch(options, handler);
    })().catch((failure: unknown) => {
      const error = failure instanceof Error ? failure : new Error('Could not route the native request');
      // Undici uses null for a response error that occurs before a connection exists.
      if (handler.onResponseError) Reflect.apply(handler.onResponseError, handler, [null, error]);
      else handler.onError?.(error);
    });
    return true;
  }));
}

export async function configureProxy() {
  trustSystemCertificates();
  const raw = process.env.HARNESS_PROXY;
  delete process.env.HARNESS_PROXY;
  const config = normalizeProxy('application', raw ? JSON.parse(raw) : { mode: 'direct' });
  let serial = 0;
  const pending = new Map<number, (route?: string) => void>();
  function receive(message: ProxyRoute) {
    if ('proxyRoute' in message) pending.get(message.proxyRoute)?.(message.route);
  }
  const lookup = (target: string | null, signal?: AbortSignal) => new Promise<string>((resolve, reject) => {
    signal?.throwIfAborted();
    const id = ++serial;
    const timer = setTimeout(() => finish(), 12000);
    const abort = () => finish();
    function finish(route?: string) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      pending.delete(id);
      if (signal?.aborted) reject(signal.reason);
      else if (route) resolve(route);
      else reject(new Error('Proxy lookup failed'));
    }
    signal?.addEventListener('abort', abort, { once: true });
    pending.set(id, finish);
    if (!process.connected) return finish();
    process.send?.({ proxyLookup: id, target } satisfies ProxyLookup, error => { if (error) finish(); });
  });
  let token: string | undefined;
  if (config.mode === 'system') process.on('message', receive);
  else if (config.username) {
    process.on('message', receive);
    try { token = await lookup(null); }
    finally { process.off('message', receive); }
  }
  installNativeRouting(applyApplicationProxy(config, lookup, token));
}
