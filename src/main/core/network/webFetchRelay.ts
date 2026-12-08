import type { LookupAddress } from 'dns';
import { lookup } from 'dns/promises';
import { isIP, type LookupFunction } from 'net';

import {
  applyMainProcessOutboundHeaderPolicy,
  MainProcessOutboundHeaderSource,
  mainProcessStreamingFetch,
} from './mainProcessFetch';
import { resolveOutboundHeaderEntriesForRequest, resolveOutboundHeaderProxyConfig } from './outboundHeaderProxy';

export function needsWebFetchRelay(url: string): boolean {
  const entries = resolveOutboundHeaderEntriesForRequest(resolveOutboundHeaderProxyConfig(), url);
  return (entries?.length ?? 0) > 0;
}

const normalizedHost = (hostname: string): string => hostname.toLowerCase().replace(/^\[|\]$|\.$/gu, '');
const canonicalAddress = (address: string): string => isIP(address) === 6
  ? normalizedHost(new URL(`http://[${address}]`).hostname)
  : address;
const CONNECT_FAILURES = new Set(['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT']);
const DNS_FAILURES = new Set(['ENOTFOUND', 'EAI_AGAIN']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isConnectionEstablishmentFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof AggregateError) {
    return error.errors.length > 0 && error.errors.every(isConnectionEstablishmentFailure);
  }
  const { syscall, code } = error as NodeJS.ErrnoException;
  return typeof code === 'string' && (
    (syscall === 'connect' && CONNECT_FAILURES.has(code)) ||
    (syscall === 'getaddrinfo' && DNS_FAILURES.has(code))
  );
}

async function createWebFetchPinnedLookup(
  url: string,
  addresses: readonly string[] = [],
): Promise<LookupFunction> {
  const expectedHost = normalizedHost(new URL(url).hostname);
  if (!addresses.length || addresses.some(address => !isIP(address))) {
    throw new Error('Web fetch relay is missing its validated direct addresses.');
  }
  // The child checks its pins against the native network policy. Main also binds
  // the pins to DNS before it can send credentials owned by the application.
  const resolved = isIP(expectedHost)
    ? [{ address: expectedHost, family: isIP(expectedHost) }]
    : await lookup(expectedHost, { all: true });
  const allowed = new Set(resolved.map(result => canonicalAddress(result.address)));
  const pinned: LookupAddress[] = addresses
    .filter(address => allowed.has(canonicalAddress(address)))
    .map(address => ({ address, family: isIP(address) }));
  if (!pinned.length) throw new Error('Web fetch relay could not confirm a pinned address for its target.');

  return (hostname, options, callback) => {
    const candidates = options.family ? pinned.filter(result => result.family === options.family) : pinned;
    const address = candidates[0];
    if (normalizedHost(hostname) !== expectedHost || !address) {
      callback(new Error('Web fetch relay refused an unpinned hostname or address family.'), '', 0);
    } else if (options.all) {
      callback(null, candidates);
    } else {
      callback(null, address.address, address.family);
    }
  };
}

async function readRelayBody(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Buffer[] = [];
  let bytes = 0;
  let done = false;
  try {
    while (bytes < limit) {
      const next = await reader.read();
      if (next.done) {
        done = true;
        break;
      }
      const chunk = next.value.subarray(0, limit - bytes);
      chunks.push(Buffer.from(chunk));
      bytes += chunk.byteLength;
    }
    return Buffer.concat(chunks, bytes).toString('base64');
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Relays one admitted GET, keeping proxy credentials and injected headers in Main. */
export async function relayWebFetchHop(input: {
  url: string;
  proxyUrl: string | null;
  headers: Record<string, string>;
  addresses?: readonly string[];
  maxBytes: number;
  signal: AbortSignal;
  beforeDispatch?: () => void;
}): Promise<{ status: number; statusText: string; headers: [string, string][]; body: string }> {
  const { url, proxyUrl, addresses, maxBytes, signal } = input;
  let response: Response;
  try {
    const route = proxyUrl ?? { lookup: await createWebFetchPinnedLookup(url, addresses) };
    signal.throwIfAborted();
    input.beforeDispatch?.();
    const headers = new Headers(applyMainProcessOutboundHeaderPolicy(
      url,
      input.headers,
      MainProcessOutboundHeaderSource.WebFetch,
    ));
    for (const name of ['proxy-authorization', 'host', 'content-length', 'transfer-encoding']) {
      headers.delete(name);
    }
    response = await mainProcessStreamingFetch(url, { method: 'GET', headers, redirect: 'manual', signal }, route);
  } catch (error) {
    if (isConnectionEstablishmentFailure(error)) {
      throw Object.assign(new Error('Web fetch relay could not establish a connection.'), { retryable: true });
    }
    throw error;
  }
  const redirect = REDIRECT_STATUSES.has(response.status);
  if (redirect) await response.body?.cancel().catch(() => {});
  return {
    status: response.status,
    statusText: response.statusText,
    headers: Array.from(response.headers),
    // The native reader needs one extra byte to distinguish truncation from an exact-length response.
    body: redirect ? '' : await readRelayBody(response, maxBytes + 1),
  };
}
