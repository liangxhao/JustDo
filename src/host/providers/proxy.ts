import { normalizeProxy } from '../../shared/network/proxy.js';
import { type ProxyLookup, type ProxyRoute, applyApplicationProxy } from '../../node/network/proxy.js';
import { trustSystemCertificates } from '../../node/network/trust.js';
import { withMcpProbeFetch } from '../plugins/mcp-probe.js';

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
  applyApplicationProxy(config, lookup, token);
  globalThis.fetch = withMcpProbeFetch(globalThis.fetch);
}
