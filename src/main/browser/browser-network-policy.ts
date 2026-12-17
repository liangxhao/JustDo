import { isIP } from 'node:net';

import { webAddress } from '../../shared/network/web-address.js';
import { isBrowserMetadataHost } from '../core/network/metadata-host.js';

const networkProtocols = new Set(['http:', 'https:', 'ws:', 'wss:']);

export function embeddedBrowserAddress(value: unknown) {
  const address = webAddress(value);
  if (address && !isBrowserMetadataHost(new URL(address).hostname)) return address;
}

export function browserNetworkPolicy(profile: Pick<Electron.Session, 'resolveHost' | 'resolveProxy'>,
  blockedHost = isBrowserMetadataHost) {
  const pending = new Map<string, Promise<boolean | undefined>>();

  function resolveHost(host: string) {
    const existing = pending.get(host);
    if (existing) return existing;
    // Use the profile's resolver cache and coalesce only concurrent requests.
    const request = profile.resolveHost(host).then(({ endpoints }) => endpoints.length
      ? endpoints.every(endpoint => !blockedHost(endpoint.address))
      : undefined, () => undefined).finally(() => pending.delete(host));
    pending.set(host, request);
    return request;
  }

  async function mayConnect(url: URL, host: string): Promise<boolean> {
    try {
      const verdict = await resolveHost(host);
      if (verdict !== undefined) return verdict;
      // Proxy-side DNS may know hosts unavailable to the local browser resolver.
      const route = (await profile.resolveProxy(url.href)).split(';', 1)[0].trim();
      return /^(?:PROXY|HTTPS?|SOCKS[45]?|QUIC)\s+\S/i.test(route);
    } catch {
      return false;
    }
  }

  return (value: string): boolean | Promise<boolean> => {
    const url = URL.parse(value);
    if (!url || !networkProtocols.has(url.protocol)) return true;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!host || blockedHost(host)) return false;
    return isIP(host) !== 0 || mayConnect(url, host);
  };
}
