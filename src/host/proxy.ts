import { normalizeProxy } from '../proxy.js';
import { type ProxyLookup, type ProxyRoute, applyApplicationProxy } from '../network/proxy.js';

export async function configureProxy() {
  const raw = process.env.HARNESS_PROXY;
  delete process.env.HARNESS_PROXY;
  const config = normalizeProxy('application', raw ? JSON.parse(raw) : { mode: 'direct' });
  let serial = 0;
  const pending = new Map<number, (route?: string) => void>();
  function receive(message: ProxyRoute) {
    if ('proxyRoute' in message) pending.get(message.proxyRoute)?.(message.route);
  }
  const lookup = (origin: string | null) => new Promise<string>((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => finish(), 12000);
    function finish(route?: string) {
      clearTimeout(timer);
      pending.delete(id);
      if (route) resolve(route);
      else reject(new Error('Proxy lookup failed'));
    }
    pending.set(id, finish);
    if (!process.connected) return finish();
    process.send?.({ proxyLookup: id, origin } satisfies ProxyLookup, error => { if (error) finish(); });
  });
  let token: string | undefined;
  if (config.mode === 'system') process.on('message', receive);
  else if (config.username) {
    process.on('message', receive);
    try { token = await lookup(null); }
    finally { process.off('message', receive); }
  }
  applyApplicationProxy(config, lookup, token);
}
