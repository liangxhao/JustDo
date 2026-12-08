import type { ChildProcess } from 'node:child_process';

import { BrowserProxyStatus, getBrowserProxySessionState } from '../../../core/network/systemProxyPreference';
import {
  getWebFetchBrowserProxySession,
  resolveWebFetchBrowserRoutes,
  WebFetchRouteError,
} from '../../../core/network/webFetchBrowserRoutes';
import { needsWebFetchRelay, relayWebFetchHop } from '../../../core/network/webFetchRelay';

const WebFetchRouteMessage = {
  Resolve: 'web-fetch-route:resolve',
  Request: 'web-fetch-route:request',
  Cancel: 'web-fetch-route:cancel',
  Result: 'web-fetch-route:result',
} as const;

type Resolution = Awaited<ReturnType<typeof resolveWebFetchBrowserRoutes>>;
type RelayReceipt = Resolution & { url: string; nextIndex: number };
type RelayRequest = Pick<Parameters<typeof relayWebFetchHop>[0], 'headers' | 'addresses' | 'maxBytes'>;

const MAX_RESPONSE_BYTES = 10_000_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isHeaderRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every(header => typeof header === 'string');

function validateUrl(value: unknown): string {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(WebFetchRouteError.InvalidRequest);
  }
  return url.href;
}

function parseRelayRequest(message: Record<string, unknown>): RelayRequest {
  const { maxBytes, headers, addresses } = message;
  if (typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 ||
      maxBytes > MAX_RESPONSE_BYTES || !isHeaderRecord(headers)) {
    throw new Error(WebFetchRouteError.InvalidRequest);
  }
  let pinnedAddresses: string[] | undefined;
  if (addresses !== undefined) {
    if (!Array.isArray(addresses) || !addresses.every(address => typeof address === 'string')) {
      throw new Error(WebFetchRouteError.InvalidRequest);
    }
    pinnedAddresses = addresses;
  }
  return { maxBytes, headers, addresses: pinnedAddresses };
}

function serializeError(error: unknown, fallback: WebFetchRouteError): WebFetchRouteError {
  return error instanceof Error
    ? Object.values(WebFetchRouteError).find(code => code === error.message) ?? fallback
    : fallback;
}

/** Binds the route resolver to the existing private IPC of one managed Gateway child. */
export function attachWebFetchRouteBridge(child: ChildProcess, isCurrent: () => boolean): void {
  const pending = new Map<string, AbortController>();
  const receipts = new Map<string, RelayReceipt>();
  let targetSession: Electron.Session | undefined;
  const getSession = () => targetSession ??= getWebFetchBrowserProxySession();

  function send(id: string, value: object): void {
    if (child.connected && isCurrent()) {
      child.send({ type: WebFetchRouteMessage.Result, id, ...value }, () => {});
    }
  }

  function checkGeneration(generation: number): void {
    const state = getBrowserProxySessionState(getSession());
    if (!child.connected || !isCurrent() || state.generation !== generation || state.status !== BrowserProxyStatus.READY) {
      throw new Error(WebFetchRouteError.Changed);
    }
  }

  async function resolve(id: string, url: string, signal: AbortSignal): Promise<object> {
    const result = await resolveWebFetchBrowserRoutes(getSession(), url, signal);
    const { generation, routes, authenticatedProxyUrls } = result;
    const relay = authenticatedProxyUrls.size > 0 || needsWebFetchRelay(url);
    if (relay) receipts.set(id, { ...result, url, nextIndex: 0 });
    return { generation, routes, relay };
  }

  async function relay(
    id: string,
    message: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<object> {
    const receipt = receipts.get(id);
    if (!receipt || receipt.url !== message.url || receipt.generation !== message.generation ||
        receipt.nextIndex !== message.routeIndex) {
      throw new Error(WebFetchRouteError.InvalidRequest);
    }
    const { generation, url, nextIndex: routeIndex } = receipt;
    const request = parseRelayRequest(message);
    const route = receipt.routes[routeIndex];
    receipts.delete(id);
    if (route.kind === 'unsupported') throw new Error(WebFetchRouteError.Unsupported);
    const proxyUrl = route.kind === 'proxy'
      ? (receipt.authenticatedProxyUrls.get(routeIndex) ?? route.url).replace(/^socks5:/u, 'socks5h:')
      : null;
    try {
      const response = await relayWebFetchHop({
        ...request, url, proxyUrl, signal,
        beforeDispatch: () => checkGeneration(generation),
      });
      return { response };
    } catch (error) {
      if (!signal.aborted && error instanceof Error && 'retryable' in error && error.retryable === true &&
          receipt.routes[routeIndex + 1]) {
        checkGeneration(generation);
        receipts.set(id, { ...receipt, nextIndex: routeIndex + 1 });
        return { error: WebFetchRouteError.RelayFailed, retryable: true };
      }
      throw error;
    }
  }

  async function handleRequest(id: string, message: Record<string, unknown>): Promise<void> {
    const isRelay = message.type === WebFetchRouteMessage.Request;
    if (pending.has(id)) return;
    if (!isRelay && receipts.has(id)) {
      send(id, { error: WebFetchRouteError.Unavailable });
      return;
    }
    const operation = new AbortController();
    pending.set(id, operation);
    try {
      const result = isRelay
        ? await relay(id, message, operation.signal)
        : await resolve(id, validateUrl(message.url), operation.signal);
      if (pending.get(id) === operation) send(id, result);
    } catch (error) {
      if (pending.get(id) === operation) {
        send(id, { error: serializeError(error, isRelay ? WebFetchRouteError.RelayFailed : WebFetchRouteError.Unavailable) });
      }
    } finally {
      if (pending.get(id) === operation) pending.delete(id);
    }
  }

  function onMessage(message: unknown): void {
    if (!isCurrent() || !isRecord(message) || typeof message.id !== 'string' || !message.id) return;
    const { id } = message;
    if (message.type === WebFetchRouteMessage.Cancel) {
      const operation = pending.get(id);
      pending.delete(id);
      receipts.delete(id);
      operation?.abort();
    } else if (message.type === WebFetchRouteMessage.Resolve || message.type === WebFetchRouteMessage.Request) {
      void handleRequest(id, message);
    }
  }

  function retire(): void {
    child.removeListener('message', onMessage);
    child.removeListener('exit', retire);
    child.removeListener('disconnect', retire);
    const operations = [...pending.values()];
    pending.clear();
    receipts.clear();
    for (const operation of operations) operation.abort();
  }

  child.on('message', onMessage);
  child.once('exit', retire);
  child.once('disconnect', retire);
}
