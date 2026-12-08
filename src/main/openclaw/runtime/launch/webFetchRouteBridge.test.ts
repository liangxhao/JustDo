import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fromPartition: vi.fn(),
  resolveProxy: vi.fn(),
  register: vi.fn(),
  state: vi.fn(),
  getCredentials: vi.fn(),
  needsRelay: vi.fn(),
  relay: vi.fn(),
}));

vi.mock('electron', () => ({ session: { fromPartition: mocks.fromPartition } }));
vi.mock('../../../core/network/systemProxyPreference', () => ({
  BrowserProxyStatus: { READY: 'ready' },
  getBrowserProxySessionState: mocks.state,
  getBrowserProxyCredentials: mocks.getCredentials,
  registerBrowserProxySession: mocks.register,
}));
vi.mock('../../../core/network/webFetchRelay', () => ({
  needsWebFetchRelay: mocks.needsRelay,
  relayWebFetchHop: mocks.relay,
}));

import { attachWebFetchRouteBridge } from './webFetchRouteBridge';

const url = 'https://example.test/page?version=3';
const id = 'active-request';
const response = { status: 200, statusText: 'OK', headers: [], body: 'b2s=' };

const relayRequest = {
  type: 'web-fetch-route:request', id, url, generation: 2, routeIndex: 0,
  headers: { Accept: 'text/plain' }, maxBytes: 250_000,
};

function fixture() {
  const send = vi.fn();
  const child = Object.assign(new EventEmitter(), { connected: true, send });
  const isCurrent = vi.fn(() => true);
  attachWebFetchRouteBridge(child as unknown as ChildProcess, isCurrent);
  const emit = (message: unknown) => child.emit('message', message);
  const resolve = (requestId = id) => emit({ type: 'web-fetch-route:resolve', id: requestId, url });
  const result = async (call = 1) => {
    await vi.waitFor(() => expect(send.mock.calls.length).toBeGreaterThanOrEqual(call));
    return send.mock.calls[call - 1][0];
  };
  return { child, send, isCurrent, emit, resolve, result };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.fromPartition.mockReturnValue({ resolveProxy: mocks.resolveProxy });
  mocks.register.mockResolvedValue(undefined);
  mocks.state.mockReturnValue({ status: 'ready', generation: 2 });
  mocks.getCredentials.mockReturnValue(null);
  mocks.needsRelay.mockReturnValue(false);
  mocks.relay.mockResolvedValue(response);
});

test('shares browser proxy policy and resolves the full target with ordered PAC candidates', async () => {
  mocks.resolveProxy.mockResolvedValue('PROXY 127.0.0.1:3128; SOCKS5 [::1]:1080; DIRECT');
  const f = fixture();

  f.resolve();

  await expect(f.result()).resolves.toEqual({
    type: 'web-fetch-route:result', id, generation: 2, relay: false,
    routes: [
      { kind: 'proxy', url: 'http://127.0.0.1:3128/' },
      { kind: 'proxy', url: 'socks5://[::1]:1080' },
      { kind: 'direct' },
    ],
  });
  expect(mocks.fromPartition).toHaveBeenCalledWith('web-fetch-proxy-resolver', { cache: false });
  expect(mocks.register).toHaveBeenCalledWith({ resolveProxy: mocks.resolveProxy });
  expect(mocks.resolveProxy).toHaveBeenCalledWith(url);
});

test('relays an authenticated proxy for the exact URL and uses its main-held credentials once', async () => {
  mocks.resolveProxy.mockResolvedValue('HTTPS proxy.example.test:443');
  mocks.getCredentials.mockReturnValue({
    host: 'proxy.example.test', port: 443, username: 'someone@example.test', password: 'literal%20:password',
  });
  const f = fixture();

  f.resolve();
  await expect(f.result()).resolves.toMatchObject({
    relay: true, routes: [{ kind: 'proxy', url: 'https://proxy.example.test/' }],
  });
  f.emit({ ...relayRequest, url: 'https://other.example.test/page' });
  await expect(f.result(2)).resolves.toMatchObject({ error: 'invalid-request' });
  expect(mocks.relay).not.toHaveBeenCalled();
  f.emit(relayRequest);
  await expect(f.result(3)).resolves.toMatchObject({ response });
  expect(mocks.relay).toHaveBeenCalledWith(expect.objectContaining({
    url, proxyUrl: 'https://someone%40example.test:literal%2520%3Apassword@proxy.example.test/',
  }));
  f.emit(relayRequest);
  await expect(f.result(4)).resolves.toMatchObject({ error: 'invalid-request' });
  expect(mocks.relay).toHaveBeenCalledTimes(1);
});

test('uses guarded direct addresses only after an admitted proxy failure', async () => {
  mocks.resolveProxy.mockResolvedValue('PROXY proxy.example.test:3128; DIRECT');
  mocks.needsRelay.mockReturnValue(true);
  mocks.relay.mockRejectedValueOnce(Object.assign(new Error('proxy establishment failed'), { retryable: true }));
  const f = fixture();

  f.resolve();
  await f.result();
  const direct = { ...relayRequest, routeIndex: 1, addresses: ['203.0.113.1'] };
  f.emit(direct);
  await expect(f.result(2)).resolves.toMatchObject({ error: 'invalid-request' });
  f.emit(relayRequest);
  await expect(f.result(3)).resolves.toMatchObject({ error: 'relay-failed', retryable: true });
  f.emit(direct);
  await expect(f.result(4)).resolves.toMatchObject({ response });
  expect(mocks.relay).toHaveBeenLastCalledWith(expect.objectContaining({
    url, proxyUrl: null, addresses: ['203.0.113.1'],
  }));
});

test('keeps a valid leading proxy and an unsupported candidate in their PAC order', async () => {
  mocks.resolveProxy.mockResolvedValue('PROXY proxy.example.test:3128; SOCKS4 proxy.example.test:1080; DIRECT;');
  const f = fixture();

  f.resolve();

  await expect(f.result()).resolves.toMatchObject({
    relay: false, routes: [
      { kind: 'proxy', url: 'http://proxy.example.test:3128/' },
      { kind: 'unsupported' },
      { kind: 'direct' },
    ],
  });
});

test('uses remote DNS when relaying a SOCKS5 PAC candidate', async () => {
  mocks.resolveProxy.mockResolvedValue('PROXY proxy.example.test:3128; SOCKS5 proxy.example.test:1080');
  mocks.needsRelay.mockReturnValue(true);
  mocks.relay.mockRejectedValueOnce(Object.assign(new Error('proxy establishment failed'), { retryable: true }));
  const f = fixture();

  f.resolve();
  await expect(f.result()).resolves.toMatchObject({
    relay: true, routes: [
      { kind: 'proxy', url: 'http://proxy.example.test:3128/' },
      { kind: 'proxy', url: 'socks5://proxy.example.test:1080' },
    ],
  });
  f.emit(relayRequest);
  await expect(f.result(2)).resolves.toMatchObject({ retryable: true });
  f.emit({ ...relayRequest, routeIndex: 1 });
  await expect(f.result(3)).resolves.toMatchObject({ response });
  expect(mocks.relay).toHaveBeenLastCalledWith(expect.objectContaining({
    url, proxyUrl: 'socks5h://proxy.example.test:1080',
  }));
});

test('re-resolves against the current browser preference when an earlier lookup becomes stale', async () => {
  const resolution = Promise.withResolvers<string>();
  mocks.resolveProxy.mockReturnValueOnce(resolution.promise).mockResolvedValue('PROXY 127.0.0.1:3128');
  const f = fixture();

  f.resolve();
  await vi.waitFor(() => expect(mocks.resolveProxy).toHaveBeenCalledOnce());
  mocks.state.mockReturnValue({ status: 'ready', generation: 3 });
  resolution.resolve('DIRECT');

  await expect(f.result()).resolves.toMatchObject({
    generation: 3, routes: [{ kind: 'proxy', url: 'http://127.0.0.1:3128/' }],
  });
  expect(mocks.resolveProxy.mock.calls).toEqual([[url], [url]]);
});

test('rechecks the browser preference after relay preparation and before sending', async () => {
  const prepared = Promise.withResolvers<void>();
  const dispatch = vi.fn();
  mocks.resolveProxy.mockResolvedValue('PROXY 127.0.0.1:3128');
  mocks.needsRelay.mockReturnValue(true);
  mocks.relay.mockImplementation(async ({ beforeDispatch }: { beforeDispatch: () => void }) => {
    await prepared.promise;
    beforeDispatch();
    dispatch();
    return response;
  });
  const f = fixture();

  f.resolve();
  await f.result();
  f.emit(relayRequest);
  mocks.state.mockReturnValue({ status: 'ready', generation: 3 });
  prepared.resolve();

  await expect(f.result(2)).resolves.toMatchObject({ error: 'route-changed' });
  expect(dispatch).not.toHaveBeenCalled();
});

test('cancels a relay via the private child channel and discards the late reply', async () => {
  const relayed = Promise.withResolvers<typeof response>();
  mocks.resolveProxy.mockResolvedValue('PROXY 127.0.0.1:3128');
  mocks.needsRelay.mockReturnValue(true);
  mocks.relay.mockReturnValue(relayed.promise);
  const f = fixture();

  f.resolve();
  await f.result();
  f.emit(relayRequest);
  const signal = mocks.relay.mock.calls[0][0].signal as AbortSignal;
  f.emit({ type: 'web-fetch-route:cancel', id });
  relayed.resolve(response);
  await relayed.promise;

  expect(signal.aborted).toBe(true);
  expect(f.send).toHaveBeenCalledTimes(1);
});
