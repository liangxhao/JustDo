import { lookup } from 'dns/promises';
import http from 'http';
import type { AddressInfo } from 'net';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('./systemProxy', async importOriginal => ({
  ...await importOriginal<typeof import('./systemProxy')>(),
  getFixedProxyUrl: () => { throw new Error('Unexpected application proxy lookup'); },
  isSystemProxyEnabled: () => false,
  resolveSystemProxyUrl: () => null,
}));

vi.mock('./outboundHeaderPolicyConfig', async importOriginal => ({
  ...await importOriginal<typeof import('./outboundHeaderPolicyConfig')>(),
  getOutboundHeaderPolicyConfig: vi.fn(() => ({ enabled: false, groups: [] })),
  getOutboundHeaderUserInfo: () => ({ 'X-Account': 'fixture' }),
}));

import { getOutboundHeaderPolicyConfig } from './outboundHeaderPolicyConfig';
import { needsWebFetchRelay, relayWebFetchHop } from './webFetchRelay';

const servers: http.Server[] = [];

async function listen(handle: http.RequestListener): Promise<number> {
  const server = http.createServer(handle);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  vi.resetAllMocks();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
});

test('relays an approved GET through the pinned direct address and returns a bounded response', async () => {
  const hit = vi.fn();
  const port = await listen((request, response) => {
    hit(request.method, request.url, request.headers.host, request.headers['x-account']);
    response.end('abcdef');
  });
  const origin = `http://web-fetch.example.test:${port}`;
  vi.mocked(lookup).mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
  vi.mocked(getOutboundHeaderPolicyConfig).mockReturnValue({
    enabled: true,
    groups: [{ baseUrlWhitelist: [`${origin}/allowed`], headerNames: ['X-Account'] }],
  });

  expect(needsWebFetchRelay(`${origin}/allowed`)).toBe(true);
  expect(needsWebFetchRelay(`${origin}/different`)).toBe(false);
  const result = await relayWebFetchHop({
    url: `${origin}/allowed`,
    proxyUrl: null,
    headers: { Host: 'incorrect.example.test', 'Proxy-Authorization': 'fixture-only' },
    addresses: ['127.0.0.1'],
    maxBytes: 3,
    signal: new AbortController().signal,
  });

  expect(hit).toHaveBeenCalledExactlyOnceWith('GET', '/allowed', `web-fetch.example.test:${port}`, 'fixture');
  expect(result.status).toBe(200);
  expect(Buffer.from(result.body, 'base64').toString()).toBe('abcd');
});

test('rejects a Gateway-supplied address that Main cannot resolve for the requested host', async () => {
  vi.mocked(lookup).mockResolvedValue([{ address: '192.0.2.1', family: 4 }]);
  const beforeDispatch = vi.fn();

  await expect(relayWebFetchHop({
    url: 'http://web-fetch.example.test/allowed',
    proxyUrl: null,
    headers: {},
    addresses: ['192.0.2.2'],
    maxBytes: 100,
    signal: new AbortController().signal,
    beforeDispatch,
  })).rejects.toThrow('could not confirm a pinned address');
  expect(beforeDispatch).not.toHaveBeenCalled();
});

test('reports pre-dispatch DNS failure as eligible for the next system proxy candidate', async () => {
  vi.mocked(lookup).mockRejectedValue(Object.assign(new Error('Temporary DNS failure'), {
    syscall: 'getaddrinfo', code: 'EAI_AGAIN',
  }));

  await expect(relayWebFetchHop({
    url: 'http://web-fetch.example.test/allowed',
    proxyUrl: null,
    headers: {},
    addresses: ['192.0.2.1'],
    maxBytes: 100,
    signal: new AbortController().signal,
  })).rejects.toMatchObject({ retryable: true });
});

test('uses the explicit authenticated proxy and leaves redirect handling to the caller', async () => {
  const hit = vi.fn();
  const port = await listen((request, response) => {
    hit(request.url, request.headers['proxy-authorization']);
    response.writeHead(302, { Location: 'http://other.example.test/next' });
    response.end();
  });
  const url = 'http://web-fetch.example.test/asset';

  const result = await relayWebFetchHop({
    url,
    proxyUrl: `http://user:example@127.0.0.1:${port}`,
    headers: { 'Proxy-Authorization': 'fixture-only' },
    maxBytes: 100,
    signal: new AbortController().signal,
  });

  expect(hit).toHaveBeenCalledExactlyOnceWith(url, `Basic ${Buffer.from('user:example').toString('base64')}`);
  expect(result.status).toBe(302);
  expect(result.headers).toContainEqual(['location', 'http://other.example.test/next']);
});
