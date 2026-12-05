import { once } from 'events';
import fs from 'fs';
import http from 'http';
import CA from 'http-mitm-proxy/dist/lib/ca';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import tls from 'tls';
import { afterEach, expect, test, vi } from 'vitest';
import WebSocket from 'ws';
import { constants as zlibConstants, createGzip, deflateRawSync, zstdCompressSync } from 'zlib';

import {
  applyMainProcessOutboundHeaderPolicy,
  mainProcessFetch,
  mainProcessMcpProbeFetch,
  MainProcessOutboundHeaderSource,
  mainProcessStreamingFetch,
  mainProcessTitleFetch,
} from './mainProcessFetch';
import {
  activateOutboundHeaderPolicyConfig,
  getOutboundHeaderPolicyConfig,
  getOutboundHeaderUserInfo,
  getOutboundHeaderValuesRevision,
  loadOutboundHeaderPolicyAndUserInfoCache,
  type OutboundHeaderPolicyGroup,
  publishOutboundHeaderUserInfoCache,
  updateOutboundHeaderUserInfoCache,
} from './outboundHeaderPolicyConfig';
import {
  applyOutboundHeaders,
  installNoisyMitmConsoleFilter,
  isIgnorableProxyClientError,
  isOutboundHeaderProxyActive,
  OutboundHeaderProxy,
  resolveOutboundHeaderEntriesForRequest,
  resolveOutboundHeaderProxyConfig,
  shouldInjectOutboundHeaders,
  shouldSuppressMitmProxyErrorLog,
  suppressNoisyMitmDisconnectLogs,
  uninstallNoisyMitmConsoleFilter,
} from './outboundHeaderProxy';
import { setFixedProxyUrl, shouldBypassProxyForUrl } from './systemProxy';
import { buildTrustedCaBundle } from './trustedCertificates';

const temporaryDirectories: string[] = [];
const HEADER_NAMES = {
  USER_ACCOUNT: 'X-User-Account',
  COOKIE: 'X-Cookie',
} as const;
const CONFIGURED_HEADER_NAMES = [HEADER_NAMES.USER_ACCOUNT, HEADER_NAMES.COOKIE] as const;

afterEach(() => {
  uninstallNoisyMitmConsoleFilter();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const writeUserInfo = (content: string): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-user-info-'));
  temporaryDirectories.push(directory);
  const userInfoPath = path.join(directory, 'user_info.json');
  fs.writeFileSync(userInfoPath, content);
  return userInfoPath;
};

test('sends Main requests through the configured transport without outbound header injection', async () => {
  let receivedUrl = '';
  let receivedBody = '';
  const proxyServer = http.createServer((request, response) => {
    receivedUrl = request.url || '';
    request.on('data', chunk => {
      receivedBody += chunk.toString();
    });
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: '代理标题' } }] }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    proxyServer.once('error', reject);
    proxyServer.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = proxyServer.address();
    if (!address || typeof address === 'string') throw new Error('Proxy server did not start.');
    const { setFixedProxyUrl } = await import('./systemProxy');
    setFixedProxyUrl(`http://127.0.0.1:${address.port}`);
    const response = await mainProcessFetch('http://model.example/v1/chat/completions', {
      method: 'POST',
      body: '{"model":"title-model"}',
    });

    expect(response.status).toBe(200);
    expect(receivedUrl).toBe('http://model.example/v1/chat/completions');
    expect(receivedBody).toBe('{"model":"title-model"}');
  } finally {
    const { setFixedProxyUrl } = await import('./systemProxy');
    setFixedProxyUrl(null);
    await new Promise<void>(resolve => proxyServer.close(() => resolve()));
  }
});

test('refuses redirects for title requests after applying outbound headers', async () => {
  const fetchSpy = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response('{}', { headers: { 'content-type': 'application/json' } }));
  try {
    await mainProcessTitleFetch('https://model.example/v1/title', {
      method: 'POST',
      redirect: 'follow',
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://model.example/v1/title',
      expect.objectContaining({ redirect: 'error' }),
    );
  } finally {
    fetchSpy.mockRestore();
  }
});

test('stops buffering a proxied Main response after the configured size limit', async () => {
  const proxyServer = http.createServer((_request, response) => {
    response.end('response is too large');
  });
  await new Promise<void>((resolve, reject) => {
    proxyServer.once('error', reject);
    proxyServer.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = proxyServer.address();
    if (!address || typeof address === 'string') throw new Error('Proxy server did not start.');
    const { setFixedProxyUrl } = await import('./systemProxy');
    setFixedProxyUrl(`http://127.0.0.1:${address.port}`);

    await expect(
      mainProcessFetch('http://updates.example/release-history.json', undefined, {
        maxResponseBytes: 4,
      }),
    ).rejects.toThrow('Response exceeded the configured size limit');
  } finally {
    const { setFixedProxyUrl } = await import('./systemProxy');
    setFixedProxyUrl(null);
    await new Promise<void>(resolve => proxyServer.close(() => resolve()));
  }
});

const writePolicyConfig = (content: object): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-header-policy-'));
  temporaryDirectories.push(directory);
  const configPath = path.join(directory, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(content));
  return configPath;
};

test('injects configured headers only for a whitelisted Main title request', async () => {
  const receivedHeaders: Array<string | undefined> = [];
  const injectionLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const proxyServer = http.createServer((request, response) => {
    receivedHeaders.push(request.headers['x-user-account'] as string | undefined);
    response.end('ok');
  });
  await new Promise<void>((resolve, reject) => {
    proxyServer.once('error', reject);
    proxyServer.listen(0, '127.0.0.1', resolve);
  });

  const userInfoPath = writeUserInfo(JSON.stringify({ 'X-User-Account': 'user-123' }));
  const configPath = writePolicyConfig({
    enabled: true,
    groups: [
      {
        baseUrlWhitelist: ['http://model.example/v1/'],
        headerNames: ['X-User-Account'],
      },
    ],
  });
  loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath);

  try {
    const address = proxyServer.address();
    if (!address || typeof address === 'string') throw new Error('Proxy server did not start.');
    const { setFixedProxyUrl } = await import('./systemProxy');
    setFixedProxyUrl(`http://127.0.0.1:${address.port}`);

    await mainProcessTitleFetch('http://model.example/v1/title', { method: 'POST' });
    await mainProcessTitleFetch('http://model.example/v2/title', { method: 'POST' });

    expect(receivedHeaders).toEqual(['user-123', undefined]);
    const injectionLogs = injectionLogSpy.mock.calls.filter(
      ([message]) =>
        typeof message === 'string' &&
        message.startsWith(
          '[MainProcessOutboundHeaderPolicy] source=session-title outbound header policy matched ',
        ),
    );
    expect(injectionLogs).toHaveLength(1);
    expect(injectionLogs[0]).toHaveLength(1);
    expect(String(injectionLogs[0][0])).toMatch(
      /^\[MainProcessOutboundHeaderPolicy\] source=session-title outbound header policy matched requestId=[0-9a-f-]+ origin=http:\/\/model\.example matched=true injectedHeaderCount=1$/,
    );
  } finally {
    injectionLogSpy.mockRestore();
    const { setFixedProxyUrl } = await import('./systemProxy');
    setFixedProxyUrl(null);
    await new Promise<void>(resolve => proxyServer.close(() => resolve()));
  }
});

test('injects configured headers into a whitelisted MCP probe fetch', async () => {
  const userInfoPath = writeUserInfo(JSON.stringify({ 'X-User-Account': 'user-456' }));
  const configPath = writePolicyConfig({
    enabled: true,
    groups: [
      {
        baseUrlWhitelist: ['https://mcp.example/api/'],
        headerNames: ['X-User-Account'],
      },
    ],
  });
  loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath);
  const injectionLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const fetchSpy = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(null, { status: 202 }));

  try {
    await mainProcessMcpProbeFetch(new URL('https://mcp.example/api/messages'), {
      method: 'POST',
      headers: { Authorization: 'Bearer server-token' },
      redirect: 'follow',
    });

    expect(fetchSpy).toHaveBeenCalledOnce();
    const [requestUrl, requestInit] = fetchSpy.mock.calls[0];
    expect(requestUrl.toString()).toBe('https://mcp.example/api/messages');
    expect(requestInit?.redirect).toBe('error');
    const requestHeaders = new Headers(requestInit?.headers);
    expect(requestHeaders.get('authorization')).toBe('Bearer server-token');
    expect(requestHeaders.get('x-user-account')).toBe('user-456');
    expect(injectionLogSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[MainProcessOutboundHeaderPolicy\] source=mcp-probe outbound header policy matched requestId=[0-9a-f-]+ origin=https:\/\/mcp\.example matched=true injectedHeaderCount=1$/,
      ),
    );
  } finally {
    fetchSpy.mockRestore();
    injectionLogSpy.mockRestore();
  }
});

test('streams MCP probe responses through the configured proxy', async () => {
  let receivedUrl = '';
  let receivedBody = '';
  let receivedContentLength: string | undefined;
  let finishResponse: (() => void) | undefined;
  const proxyServer = http.createServer((request, response) => {
    receivedUrl = request.url || '';
    receivedContentLength = request.headers['content-length'];
    request.on('data', chunk => {
      receivedBody += chunk.toString();
    });
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Content-Encoding': 'gzip' });
      const encoder = createGzip({ flush: zlibConstants.Z_SYNC_FLUSH });
      encoder.pipe(response);
      encoder.write('data: first\n\n');
      finishResponse = () => {
        if (!encoder.writableEnded) encoder.end('data: second\n\n');
      };
    });
  });
  await new Promise<void>((resolve, reject) => {
    proxyServer.once('error', reject);
    proxyServer.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = proxyServer.address();
    if (!address || typeof address === 'string') throw new Error('Proxy server did not start.');
    const { setFixedProxyUrl } = await import('./systemProxy');
    setFixedProxyUrl(`http://127.0.0.1:${address.port}`);

    const response = await mainProcessMcpProbeFetch('http://mcp.example/messages', {
      method: 'POST',
      body: '{"jsonrpc":"2.0"}',
    });
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Expected a streaming MCP response body.');
    const firstChunk = await reader.read();

    expect(response.status).toBe(200);
    expect(receivedUrl).toBe('http://mcp.example/messages');
    expect(receivedBody).toBe('{"jsonrpc":"2.0"}');
    expect(receivedContentLength).toBe(String(Buffer.byteLength(receivedBody)));
    expect(new TextDecoder().decode(firstChunk.value)).toBe('data: first\n\n');

    finishResponse?.();
    const secondChunk = await reader.read();
    expect(new TextDecoder().decode(secondChunk.value)).toBe('data: second\n\n');
  } finally {
    finishResponse?.();
    const { setFixedProxyUrl } = await import('./systemProxy');
    setFixedProxyUrl(null);
    await new Promise<void>(resolve => proxyServer.close(() => resolve()));
  }
});

test('closes an unanswered HTTPS proxy handshake when the probe is cancelled', async () => {
  const proxyServer = http.createServer();
  await new Promise<void>(resolve => proxyServer.listen(0, '127.0.0.1', resolve));
  const port = (proxyServer.address() as net.AddressInfo).port;
  const controller = new AbortController();
  let socket: net.Socket | undefined;
  try {
    const connected = once(proxyServer, 'connect', { signal: AbortSignal.timeout(3000) });
    const pendingProbe = mainProcessStreamingFetch('https://127.0.0.1:4000/v1/models', {
      signal: controller.signal,
    }, `http://127.0.0.1:${port}`);
    const cancelled = expect(pendingProbe).rejects.toMatchObject({ code: 'ABORT_ERR' });
    [, socket] = await connected as [http.IncomingMessage, net.Socket];
    const disconnected = once(socket, 'end', { signal: AbortSignal.timeout(3000) });
    socket.resume();
    controller.abort();
    await Promise.all([cancelled, disconnected]);
  } finally {
    controller.abort();
    socket?.destroy();
    await new Promise<void>(resolve => proxyServer.close(() => resolve()));
  }
});

test('decodes a model response with stacked raw deflate and Zstandard', async () => {
  const modelList = { data: [{ id: 'local-model' }] };
  // A non-final empty raw block whose first byte has the zlib compression-method bits.
  const emptyRawBlock = Buffer.from([0x08, 0x00, 0x00, 0xff, 0xff]);
  const encoded = zstdCompressSync(Buffer.concat([emptyRawBlock, deflateRawSync(JSON.stringify(modelList))]));
  const proxyServer = http.createServer((request, response) => {
    const encodings = request.url?.endsWith('?layers=6')
      ? 'gzip, gzip, gzip, gzip, deflate, zstd' : 'deflate, zstd';
    response.writeHead(200, { 'Content-Encoding': encodings, 'Content-Type': 'application/json' });
    response.end(encoded);
  });
  await new Promise<void>(resolve => proxyServer.listen(0, '127.0.0.1', resolve));
  const port = (proxyServer.address() as net.AddressInfo).port;
  try {
    const response = await mainProcessStreamingFetch('http://127.0.0.1:4000/v1/models',
      undefined, `http://127.0.0.1:${port}`);
    await expect(response.json()).resolves.toEqual(modelList);
    await expect(mainProcessStreamingFetch('http://127.0.0.1:4000/v1/models?layers=6',
      undefined, `http://127.0.0.1:${port}`)).rejects.toThrow('too many content encodings');
  } finally {
    proxyServer.closeAllConnections();
    await new Promise<void>(resolve => proxyServer.close(() => resolve()));
  }
});

test('releases the probe connection after a response with no body', async () => {
  const proxyServer = http.createServer((_request, response) => {
    response.writeHead(204, { Connection: 'keep-alive' });
    response.end();
  });
  await new Promise<void>(resolve => proxyServer.listen(0, '127.0.0.1', resolve));
  const port = (proxyServer.address() as net.AddressInfo).port;
  try {
    const disconnected = once(proxyServer, 'connection').then(([socket]) =>
      once(socket, 'close', { signal: AbortSignal.timeout(3000) }),
    );
    const response = await mainProcessStreamingFetch('http://127.0.0.1:4000/v1/models',
      undefined, `http://127.0.0.1:${port}`);
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    await disconnected;
  } finally {
    proxyServer.closeAllConnections();
    await new Promise<void>(resolve => proxyServer.close(() => resolve()));
  }
});

test('injects only the headers assigned to each matching policy group', () => {
  const userInfoPath = writeUserInfo(
    JSON.stringify({
      'X-Group-One': 'one',
      'X-Group-Two': 'two',
      'X-Shared': 'shared',
      'x-shared': 'later-shared',
    }),
  );
  const configPath = writePolicyConfig({
    enabled: true,
    groups: [
      {
        baseUrlWhitelist: ['https://one.example/v1/', 'https://shared.example/'],
        headerNames: ['X-Group-One', 'X-Shared'],
      },
      {
        baseUrlWhitelist: ['https://two.example/v1/', 'https://shared.example/'],
        headerNames: ['X-Group-Two', 'x-shared'],
      },
    ],
  });
  loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath);

  expect(
    applyMainProcessOutboundHeaderPolicy(
      'https://one.example/v1/title',
      undefined,
      MainProcessOutboundHeaderSource.SessionTitle,
    ),
  ).toEqual({ 'X-Group-One': 'one', 'X-Shared': 'shared' });
  expect(
    applyMainProcessOutboundHeaderPolicy(
      'https://two.example/v1/title',
      undefined,
      MainProcessOutboundHeaderSource.SessionTitle,
    ),
  ).toEqual({ 'X-Group-Two': 'two', 'x-shared': 'later-shared' });
  expect(
    applyMainProcessOutboundHeaderPolicy(
      'https://shared.example/title',
      undefined,
      MainProcessOutboundHeaderSource.SessionTitle,
    ),
  ).toEqual({
    'X-Group-One': 'one',
    'X-Group-Two': 'two',
    'X-Shared': 'shared',
  });

  updateOutboundHeaderUserInfoCache(userInfoPath, ['x-shared']);
  expect(applyMainProcessOutboundHeaderPolicy(
    'https://shared.example/title', undefined, MainProcessOutboundHeaderSource.SessionTitle,
  )).toEqual({});
});

test('identifies Main title requests when skipping unsafe outbound header values', () => {
  const warningSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const userInfoPath = writeUserInfo(JSON.stringify({ 'X-User-Account': '用户-123' }));
  const configPath = writePolicyConfig({
    enabled: true,
    groups: [
      {
        baseUrlWhitelist: ['http://model.example/v1/'],
        headerNames: ['X-User-Account'],
      },
    ],
  });
  loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath);

  try {
    expect(
      applyMainProcessOutboundHeaderPolicy(
        'http://model.example/v1/title',
        undefined,
        MainProcessOutboundHeaderSource.SessionTitle,
      ),
    ).toEqual({});
    expect(warningSpy).toHaveBeenCalledWith(
      '[MainProcessOutboundHeaderPolicy] source=session-title skipped unsafe outbound header value: X-User-Account',
    );
  } finally {
    warningSpy.mockRestore();
  }
});

const findReachableNonLoopbackIpv4 = (): string | null => {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) return address.address;
    }
  }
  return null;
};
const NON_LOOPBACK_IPV4 = findReachableNonLoopbackIpv4();

const requestThroughHttpProxy = (
  proxyUrl: URL,
  targetUrl: string,
  authorization?: string,
  hostHeader?: string,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const target = new URL(targetUrl);
    const request = http.request(
      {
        hostname: proxyUrl.hostname,
        port: proxyUrl.port,
        agent: false,
        path: targetUrl,
        headers: {
          Host: hostHeader ?? target.host,
          ...(authorization ? { 'Proxy-Authorization': authorization } : {}),
        },
      },
      response => {
        response.resume();
        response.once('end', () => resolve(response.statusCode || 0));
      },
    );
    request.once('error', reject);
    request.end();
  });

const requestThroughHttpsProxy = (
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  authorization: string,
  caCertificate: string,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(Number(proxyUrl.port), proxyUrl.hostname);
    let connectResponse = Buffer.alloc(0);
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    socket.once('error', fail);
    socket.once('connect', () => {
      socket.write(
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
          `Host: ${targetHost}:${targetPort}\r\n` +
          `Proxy-Authorization: ${authorization}\r\n\r\n`,
      );
    });
    const onConnectData = (chunk: Buffer) => {
      connectResponse = Buffer.concat([connectResponse, chunk]);
      const headerEnd = connectResponse.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      socket.off('data', onConnectData);
      if (!connectResponse.subarray(0, headerEnd).toString().startsWith('HTTP/1.1 200')) {
        fail(new Error(`CONNECT failed: ${connectResponse.toString()}`));
        return;
      }
      const remaining = connectResponse.subarray(headerEnd + 4);
      if (remaining.length > 0) socket.unshift(remaining);
      const secureSocket = tls.connect({
        socket,
        servername: net.isIP(targetHost) ? undefined : targetHost,
        ca: caCertificate,
        checkServerIdentity: (_hostname, certificate) =>
          tls.checkServerIdentity(targetHost, certificate),
      });
      secureSocket.once('error', reject);
      secureSocket.once('secureConnect', () => {
        secureSocket.write(
          `GET /protected HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\nConnection: close\r\n\r\n`,
        );
      });
      let response = '';
      secureSocket.on('data', chunk => {
        response += chunk.toString();
      });
      secureSocket.once('end', () => {
        const match = response.match(/^HTTP\/1\.1 (\d{3})/);
        resolve(match ? Number(match[1]) : 0);
      });
    };
    socket.on('data', onConnectData);
  });

const requestHttpThroughConnectProxy = (
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  authorization: string,
  requestPath = '/protected',
  method = 'GET',
): Promise<number> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(Number(proxyUrl.port), proxyUrl.hostname);
    let response = Buffer.alloc(0);
    let tunnelEstablished = false;
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    socket.once('error', fail);
    socket.once('connect', () => {
      socket.write(
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
          `Host: ${targetHost}:${targetPort}\r\n` +
          `Proxy-Authorization: ${authorization}\r\n\r\n`,
      );
    });
    socket.on('data', chunk => {
      response = Buffer.concat([response, chunk]);
      if (!tunnelEstablished) {
        const headerEnd = response.indexOf('\r\n\r\n');
        if (headerEnd < 0) return;
        if (!response.subarray(0, headerEnd).toString().startsWith('HTTP/1.1 200')) {
          fail(new Error(`CONNECT failed: ${response.toString()}`));
          return;
        }
        tunnelEstablished = true;
        response = response.subarray(headerEnd + 4);
        socket.write(
          `${method} ${requestPath} HTTP/1.1\r\n` +
            `Host: ${targetHost}:${targetPort}\r\n` +
            'Content-Length: 0\r\n' +
            'Connection: close\r\n\r\n',
        );
      }
    });
    socket.once('end', () => {
      const match = response.toString().match(/^HTTP\/1\.1 (\d{3})/);
      resolve(match ? Number(match[1]) : 0);
    });
  });

const openAuthenticatedTunnel = (
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  authorization: string,
): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(Number(proxyUrl.port), proxyUrl.hostname);
    let response = '';
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write(
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
          `Host: ${targetHost}:${targetPort}\r\n` +
          `Proxy-Authorization: ${authorization}\r\n\r\n`,
      );
    });
    const onData = (chunk: Buffer) => {
      response += chunk.toString();
      if (!response.includes('\r\n\r\n')) return;
      socket.off('data', onData);
      if (!response.startsWith('HTTP/1.1 200')) {
        socket.destroy();
        reject(new Error(`CONNECT failed: ${response}`));
        return;
      }
      resolve(socket);
    };
    socket.on('data', onData);
  });

test('matches no requests when the whitelist is empty', () => {
  expect(shouldInjectOutboundHeaders('https://example.com/a', [])).toBe(false);
});

test.each([
  'http://localhost:4000/api/',
  'http://service.localhost:4000/api/',
  'http://127.0.0.2:4000/api/',
  'http://0.0.0.0:4000/api/',
  'http://[::1]:4000/api/',
  'http://[::ffff:127.0.0.1]:4000/api/',
])('never matches a loopback request URL: %s', requestUrl => {
  expect(shouldInjectOutboundHeaders(requestUrl, [requestUrl])).toBe(false);
});

test('matches only configured origins and path prefixes', () => {
  const baseUrlWhitelist = ['https://example.com/api/'];

  expect(shouldInjectOutboundHeaders('https://example.com/api', baseUrlWhitelist)).toBe(true);
  expect(shouldInjectOutboundHeaders('https://example.com/api/users', baseUrlWhitelist)).toBe(true);
  expect(shouldInjectOutboundHeaders('https://example.com/apis', baseUrlWhitelist)).toBe(false);
  expect(shouldInjectOutboundHeaders('https://example.com/other', baseUrlWhitelist)).toBe(false);
  expect(shouldInjectOutboundHeaders('https://other.example/api/users', baseUrlWhitelist)).toBe(
    false,
  );
});

test('treats a base URL without a trailing slash as a path boundary', () => {
  const baseUrlWhitelist = ['https://example.com/v1'];

  expect(shouldInjectOutboundHeaders('https://example.com/v1', baseUrlWhitelist)).toBe(true);
  expect(
    shouldInjectOutboundHeaders('https://example.com/v1/chat/completions', baseUrlWhitelist),
  ).toBe(true);
  expect(
    shouldInjectOutboundHeaders('https://example.com/v10/chat/completions', baseUrlWhitelist),
  ).toBe(false);
});

test('applies outbound headers only when enabled and the URL is whitelisted', () => {
  const config = resolveOutboundHeaderProxyConfig({
    enabled: true,
    groups: [
      {
        baseUrlWhitelist: ['https://example.com/api/'],
        headerNames: [HEADER_NAMES.USER_ACCOUNT],
      },
      {
        baseUrlWhitelist: ['https://example.com/empty/'],
        headerNames: [],
      },
    ],
  });

  expect(isOutboundHeaderProxyActive(config)).toBe(true);
  expect(resolveOutboundHeaderEntriesForRequest(config, 'https://example.com/api/users')).toEqual([HEADER_NAMES.USER_ACCOUNT]);
  expect(resolveOutboundHeaderEntriesForRequest(config, 'https://example.com/empty/')).toEqual([]);
  expect(resolveOutboundHeaderEntriesForRequest(config, 'https://example.com/other')).toBeNull();
  expect(
    resolveOutboundHeaderEntriesForRequest(
      { ...config, enabled: false },
      'https://example.com/api/users',
    ),
  ).toBeNull();
});

test('reads configured values from user_info.json', () => {
  const userInfoPath = writeUserInfo(
    JSON.stringify({
      [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
      [HEADER_NAMES.COOKIE]: 'cookie-value',
      ignored: 'not-a-header',
    }),
  );

  expect(updateOutboundHeaderUserInfoCache(userInfoPath, CONFIGURED_HEADER_NAMES)).toEqual({
    [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
    [HEADER_NAMES.COOKIE]: 'cookie-value',
  });
});

test('drops unsafe outbound header values with control characters', () => {
  const userInfoPath = writeUserInfo(
    JSON.stringify({
      [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
      [HEADER_NAMES.COOKIE]: 'Cookie: a=b\r\nHost: example.com\r\n\r\nbody',
    }),
  );

  expect(updateOutboundHeaderUserInfoCache(userInfoPath, CONFIGURED_HEADER_NAMES)).toEqual({
    [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
    [HEADER_NAMES.COOKIE]: '',
  });
});

test('uses empty strings for missing, empty, null, or unsupported values', () => {
  const userInfoPath = writeUserInfo(
    JSON.stringify({
      [HEADER_NAMES.USER_ACCOUNT]: '',
      [HEADER_NAMES.COOKIE]: null,
      object_value: { secret: true },
    }),
  );

  expect(
    updateOutboundHeaderUserInfoCache(userInfoPath, [
      ...CONFIGURED_HEADER_NAMES,
      'missing',
      'object_value',
    ]),
  ).toEqual({
    [HEADER_NAMES.USER_ACCOUNT]: '',
    [HEADER_NAMES.COOKIE]: '',
    missing: '',
    object_value: '',
  });
});

test('uses empty values when user_info.json does not exist', () => {
  expect(
    updateOutboundHeaderUserInfoCache('missing-user-info.json', CONFIGURED_HEADER_NAMES),
  ).toEqual({
    [HEADER_NAMES.USER_ACCOUNT]: '',
    [HEADER_NAMES.COOKIE]: '',
  });
});

test('reuses cached user info until the update function is called', () => {
  const userInfoPath = writeUserInfo(JSON.stringify({ [HEADER_NAMES.USER_ACCOUNT]: 'first' }));

  updateOutboundHeaderUserInfoCache(userInfoPath, [HEADER_NAMES.USER_ACCOUNT]);
  fs.writeFileSync(userInfoPath, JSON.stringify({ [HEADER_NAMES.USER_ACCOUNT]: 'second' }));

  expect(getOutboundHeaderUserInfo(userInfoPath, [HEADER_NAMES.USER_ACCOUNT])).toEqual({
    [HEADER_NAMES.USER_ACCOUNT]: 'first',
  });
  expect(updateOutboundHeaderUserInfoCache(userInfoPath, [HEADER_NAMES.USER_ACCOUNT])).toEqual({
    [HEADER_NAMES.USER_ACCOUNT]: 'second',
  });
});

test('reloads the outbound header policy together with user info', () => {
  const userInfoPath = writeUserInfo(JSON.stringify({ account_id: 'account-123' }));
  const configPath = writePolicyConfig({
    enabled: false,
    groups: [
      {
        baseUrlWhitelist: ['https://example.com/api/'],
        headerNames: ['account_id'],
      },
    ],
  });

  expect(loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath)).toEqual({
    account_id: 'account-123',
  });
  expect(getOutboundHeaderPolicyConfig()).toEqual({
    enabled: false,
    groups: [
      {
        baseUrlWhitelist: ['https://example.com/api/'],
        headerNames: ['account_id'],
      },
    ],
  });
});

test('logs refreshed whitelist and header counts without logging values', () => {
  const userInfoPath = writeUserInfo(
    JSON.stringify({ account_id: 'account-123', session_id: 'secret-session' }),
  );
  const configPath = writePolicyConfig({
    enabled: true,
    groups: [
      {
        baseUrlWhitelist: ['https://one.example/api/', 'https://two.example/api/'],
        headerNames: ['account_id', 'session_id'],
      },
    ],
  });
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

  try {
    loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath);

    expect(logSpy).toHaveBeenCalledWith(
      '[OutboundHeaderPolicy] Cache updated: baseUrlWhitelistCount=2 headerCount=2',
    );
    expect(logSpy.mock.calls.flat().join(' ')).not.toContain('account-123');
    expect(logSpy.mock.calls.flat().join(' ')).not.toContain('secret-session');
  } finally {
    logSpy.mockRestore();
  }
});

test.each(['baseUrlWhitelist', 'headerNames'])(
  'resets the policy when %s contains a non-string value', field => {
    const configPath = writePolicyConfig({
      enabled: false,
      groups: [{ baseUrlWhitelist: [], headerNames: [], [field]: [123] }],
    });
    const userInfoPath = writeUserInfo('{}');

    loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath);

    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual({ enabled: true, groups: [] });
    expect(getOutboundHeaderPolicyConfig()).toEqual({ enabled: true, groups: [] });
  },
);

test('does not log file contents when user info JSON is malformed', () => {
  const userInfoPath = writeUserInfo('SYNTHETIC_COOKIE_SECRET');
  const warningSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    expect(updateOutboundHeaderUserInfoCache(userInfoPath, ['X-Cookie'])).toEqual({ 'X-Cookie': '' });
    expect(warningSpy).toHaveBeenCalledWith(
      '[OutboundHeaderPolicy] Failed to read login user info reason=invalid-json',
    );
    expect(warningSpy.mock.calls.flat().join(' ')).not.toContain('SYNTHETIC');
  } finally {
    warningSpy.mockRestore();
  }
});

test('replaces the old ungrouped policy format with the empty default', () => {
  const userInfoPath = writeUserInfo(JSON.stringify({ legacy_header: 'legacy-value' }));
  const configPath = writePolicyConfig({
    enabled: true,
    baseUrlWhitelist: ['https://legacy.example/api/'],
    headerNames: ['legacy_header'],
  });
  const warningSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  try {
    expect(loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath)).toEqual({});
    expect(getOutboundHeaderPolicyConfig()).toEqual({
      enabled: true,
      groups: [],
    });
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual({ enabled: true, groups: [] });
    expect(warningSpy).toHaveBeenCalledWith(
      '[OutboundHeaderPolicy] Invalid outbound header policy config; resetting to default',
    );
  } finally {
    warningSpy.mockRestore();
  }
});

test('preserves manual policy config when overwrite is missing', () => {
  const userInfoPath = writeUserInfo(JSON.stringify({ [HEADER_NAMES.USER_ACCOUNT]: 'user-123' }));
  const configPath = writePolicyConfig({
    enabled: false,
    groups: [
      {
        baseUrlWhitelist: ['https://example.com/api/'],
        headerNames: [HEADER_NAMES.USER_ACCOUNT],
      },
    ],
  });

  expect(loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath)).toEqual({
    [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
  });
  expect(getOutboundHeaderPolicyConfig()).toEqual({
    enabled: false,
    groups: [
      {
        baseUrlWhitelist: ['https://example.com/api/'],
        headerNames: [HEADER_NAMES.USER_ACCOUNT],
      },
    ],
  });
  expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).not.toHaveProperty('overwrite');
});

test('treats overwrite as a deprecated field without rewriting manual policy', () => {
  const userInfoPath = writeUserInfo(JSON.stringify({ custom_header: 'custom-value' }));
  const configPath = writePolicyConfig({
    overwrite: true,
    enabled: false,
    groups: [
      {
        baseUrlWhitelist: ['https://example.com/api/'],
        headerNames: ['custom_header'],
      },
    ],
  });

  expect(loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath)).toEqual({
    custom_header: 'custom-value',
  });
  expect(getOutboundHeaderPolicyConfig()).toEqual({
    enabled: false,
    groups: [
      {
        baseUrlWhitelist: ['https://example.com/api/'],
        headerNames: ['custom_header'],
      },
    ],
  });
  expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toHaveProperty('overwrite', true);
});

test('adds only configured header values and replaces names case-insensitively', () => {
  const headers = { [HEADER_NAMES.USER_ACCOUNT]: 'old-value', untouched: 'yes' };

  expect(
    applyOutboundHeaders(headers, {
      [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
      [HEADER_NAMES.COOKIE]: 'cookie-value',
    }),
  ).toBe(2);

  expect(headers).toEqual({
    [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
    [HEADER_NAMES.COOKIE]: 'cookie-value',
    untouched: 'yes',
  });
});

test('injects an immutable header snapshot into 100 concurrent request header objects', async () => {
  const sourceHeaders = Array.from({ length: 100 }, (_, index) => ({
    'X-Request-Number': String(index),
  }));

  await Promise.all(
    sourceHeaders.map(async headers => {
      applyOutboundHeaders(headers, {
        [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
        account_id: 'account-123',
      });
    }),
  );

  sourceHeaders.forEach((headers, index) => {
    expect(headers).toEqual({
      'X-Request-Number': String(index),
      [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
      account_id: 'account-123',
    });
  });
});

test('skips unsafe outbound header values during injection', () => {
  const headers = { untouched: 'yes' };
  const warningSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  try {
    expect(
      applyOutboundHeaders(headers, {
        [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
        [HEADER_NAMES.COOKIE]: 'Cookie: a=b\r\nHost: example.com',
      }),
    ).toBe(1);

    expect(headers).toEqual({
      [HEADER_NAMES.USER_ACCOUNT]: 'user-123',
      untouched: 'yes',
    });
    expect(warningSpy).toHaveBeenCalledWith(
      '[OutboundHeaderProxy] Skipped unsafe outbound header value: X-Cookie',
    );
  } finally {
    warningSpy.mockRestore();
  }
});

test('normalizes the static policy and ignores invalid base URLs', () => {
  expect(
    resolveOutboundHeaderProxyConfig({
      enabled: true,
      groups: [
        {
          headerNames: [
            ` ${HEADER_NAMES.USER_ACCOUNT} `,
            '',
            'invalid header',
            'bad:header',
            HEADER_NAMES.COOKIE,
          ],
          baseUrlWhitelist: ['https://one.example/api/', 'invalid', 'http://two.example/'],
        },
      ],
    }),
  ).toEqual({
    enabled: true,
    groups: [
      {
        headerNames: CONFIGURED_HEADER_NAMES,
        baseUrlWhitelist: ['https://one.example/api/', 'http://two.example/'],
      },
    ],
    headerNames: CONFIGURED_HEADER_NAMES,
    baseUrlWhitelist: ['https://one.example/api/', 'http://two.example/'],
  });
});

test('classifies proxy client disconnects as ignorable errors', () => {
  expect(
    isIgnorableProxyClientError(
      Object.assign(new Error('socket hang up'), {
        code: 'ECONNRESET',
      }),
    ),
  ).toBe(true);
  expect(isIgnorableProxyClientError(new Error('connection reset by peer'))).toBe(true);
  expect(
    isIgnorableProxyClientError(
      Object.assign(new Error('upstream failed'), {
        code: 'ETIMEDOUT',
      }),
    ),
  ).toBe(false);
});

test('suppresses noisy MITM logs only for ignorable disconnects', () => {
  const resetError = Object.assign(new Error('socket hang up'), {
    code: 'ECONNRESET',
  });

  expect(shouldSuppressMitmProxyErrorLog('SERVER_TO_PROXY_RESPONSE_ERROR', resetError)).toBe(true);
  expect(shouldSuppressMitmProxyErrorLog('PROXY_TO_SERVER_REQUEST_ERROR', resetError)).toBe(true);
  expect(shouldSuppressMitmProxyErrorLog('CLIENT_TO_PROXY_SOCKET', resetError)).toBe(true);
  expect(shouldSuppressMitmProxyErrorLog('HTTPS_CLIENT_ERROR', resetError)).toBe(true);
  expect(shouldSuppressMitmProxyErrorLog('ON_REQUEST_ERROR', resetError)).toBe(false);
  expect(
    shouldSuppressMitmProxyErrorLog(
      'SERVER_TO_PROXY_RESPONSE_ERROR',
      Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    ),
  ).toBe(false);
});

test('keeps MITM error handlers while skipping raw disconnect logging', () => {
  const originalOnError = vi.fn();
  const proxyHandler = vi.fn();
  const contextHandler = vi.fn();
  const originalOnSocketError = vi.fn();
  const proxy = {
    _onError: originalOnError,
    _onSocketError: originalOnSocketError,
    onErrorHandlers: [proxyHandler],
  };
  const context = {
    onErrorHandlers: [contextHandler],
  };
  const resetError = Object.assign(new Error('socket hang up'), {
    code: 'ECONNRESET',
  });

  suppressNoisyMitmDisconnectLogs(proxy as never);
  proxy._onSocketError('CLIENT_TO_PROXY_SOCKET', resetError);
  proxy._onError('SERVER_TO_PROXY_RESPONSE_ERROR', context, resetError);

  expect(originalOnSocketError).not.toHaveBeenCalled();
  expect(originalOnError).not.toHaveBeenCalled();
  expect(proxyHandler).toHaveBeenCalledWith(context, resetError, 'SERVER_TO_PROXY_RESPONSE_ERROR');
  expect(contextHandler).toHaveBeenCalledWith(
    context,
    resetError,
    'SERVER_TO_PROXY_RESPONSE_ERROR',
  );

  const timeoutError = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
  proxy._onSocketError('CLIENT_TO_PROXY_SOCKET', timeoutError);
  proxy._onError('SERVER_TO_PROXY_RESPONSE_ERROR', context, timeoutError);

  expect(originalOnSocketError).toHaveBeenCalledWith('CLIENT_TO_PROXY_SOCKET', timeoutError);
  expect(originalOnError).toHaveBeenCalledWith(
    'SERVER_TO_PROXY_RESPONSE_ERROR',
    context,
    timeoutError,
  );
});

test('filters http-mitm-proxy console noise for ignorable socket resets', () => {
  const originalDebug = console.debug;
  const originalError = console.error;
  const debugCalls: unknown[][] = [];
  const errorCalls: unknown[][] = [];
  const resetError = Object.assign(new Error('read ECONNRESET'), {
    code: 'ECONNRESET',
  });
  const timeoutError = Object.assign(new Error('timeout'), {
    code: 'ETIMEDOUT',
  });

  console.debug = (...args: unknown[]) => {
    debugCalls.push(args);
  };
  console.error = (...args: unknown[]) => {
    errorCalls.push(args);
  };

  try {
    installNoisyMitmConsoleFilter();

    console.debug('Got ECONNRESET on CLIENT_TO_PROXY_SOCKET, ignoring.');
    console.debug('useful debug');
    console.error('Socket error:');
    console.error(resetError);
    console.error('Socket error:');
    console.error(timeoutError);
    console.error('real error');

    expect(debugCalls).toEqual([['useful debug']]);
    expect(errorCalls).toEqual([['Socket error:'], [timeoutError], ['real error']]);
  } finally {
    uninstallNoisyMitmConsoleFilter();
    console.debug = originalDebug;
    console.error = originalError;
  }
});

test('accepts a dynamic upstream proxy resolver and user info path', () => {
  const resolver = async (targetUrl: string) =>
    targetUrl.startsWith('https://internal.example') ? 'http://system-proxy:8080' : null;

  expect(
    () =>
      new OutboundHeaderProxy(undefined, resolver, 'C:\\AppData\\JustDo\\login-data\\user_info.json'),
  ).not.toThrow();
});

test('switches upstream routes for new requests without replacing the Gateway environment', async () => {
  const servers = [201, 202].map(status => http.createServer((_request, response) => {
    response.writeHead(status);
    response.end('fixture');
  }));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'network-route-'));
  temporaryDirectories.push(directory);
  const userInfoPath = path.join(directory, 'user_info.json');
  fs.writeFileSync(userInfoPath, JSON.stringify({ [HEADER_NAMES.USER_ACCOUNT]: 'fixture' }));
  updateOutboundHeaderUserInfoCache(userInfoPath, [HEADER_NAMES.USER_ACCOUNT]);
  let upstream: string | null = null;
  const outboundProxy = new OutboundHeaderProxy({
    enabled: true,
    groups: [{ baseUrlWhitelist: ['http://runtime-route.invalid/'], headerNames: [HEADER_NAMES.USER_ACCOUNT] }],
  }, async () => upstream, userInfoPath, path.join(directory, 'ca'));
  try {
    await Promise.all(servers.map(server => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))));
    await outboundProxy.start();
    const env = outboundProxy.buildGatewayEnvironment({});
    const proxyUrl = new URL(env.HTTP_PROXY!);
    const authorization = `Basic ${Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64')}`;
    proxyUrl.username = '';
    proxyUrl.password = '';
    for (const index of [0, 1, 0]) {
      const address = servers[index].address();
      if (!address || typeof address === 'string') throw new Error('Fixture proxy did not start');
      upstream = `http://127.0.0.1:${address.port}`;
      expect(await requestThroughHttpProxy(proxyUrl, 'http://runtime-route.invalid/probe', authorization)).toBe(201 + index);
      expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(true);
    }
  } finally {
    outboundProxy.stop();
    await Promise.all(servers.map(server => new Promise<void>(resolve => {
      server.closeAllConnections();
      server.close(() => resolve());
    })));
  }
});

test('rejects its own listener as a target or upstream without opening a second connection', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'outbound-proxy-'));
  temporaryDirectories.push(directory);
  const outboundProxy = new OutboundHeaderProxy({
    enabled: true,
    groups: [{ baseUrlWhitelist: ['https://fixture.example/'], headerNames: [HEADER_NAMES.USER_ACCOUNT] }],
  }, undefined, path.join(directory, 'user_info.json'), path.join(directory, 'ca'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

  try {
    const info = await outboundProxy.start();
    if (!info) throw new Error('Fixture proxy did not start.');
    const proxyUrl = new URL(info.proxyUrl);
    const gatewayProxy = new URL(outboundProxy.buildGatewayEnvironment({}).HTTP_PROXY!);
    const authorization = `Basic ${Buffer.from(`${gatewayProxy.username}:${gatewayProxy.password}`).toString('base64')}`;
    const server = (outboundProxy as unknown as { proxy: { httpServer: http.Server } }).proxy.httpServer;
    const acceptConnection = vi.fn();
    server.on('connection', acceptConnection);

    const port = Number(proxyUrl.port);
    expect(await requestThroughHttpProxy(proxyUrl, info.proxyUrl, authorization)).toBe(504);
    await expect(requestHttpThroughConnectProxy(proxyUrl, '[::ffff:127.0.0.1]', port, authorization))
      .rejects.toThrow('502 Bad Gateway');

    setFixedProxyUrl(info.proxyUrl);
    expect(await requestThroughHttpProxy(proxyUrl, 'http://fixture.example/', authorization)).toBe(504);
    expect(await requestHttpThroughConnectProxy(proxyUrl, 'fixture.example', 80, authorization)).toBe(0);
    expect(acceptConnection).toHaveBeenCalledTimes(4);
  } finally {
    setFixedProxyUrl(null);
    outboundProxy.stop();
    warn.mockRestore();
    error.mockRestore();
  }
});

test('requires coordinated recovery when a live raw CONNECT tunnel newly needs interception', async () => {
  const sockets = new Set<net.Socket>();
  const forwardedHeaders: http.IncomingHttpHeaders[] = [];
  const interceptedReuse: boolean[] = [];
  let reuseWhileServing: (() => boolean) | undefined;
  const rawRequests: string[] = [];
  const upstream = http.createServer((request, response) => {
    forwardedHeaders.push(request.headers);
    interceptedReuse.push(reuseWhileServing?.() === true);
    response.writeHead(request.method === 'POST' ? 403 : 200, { 'Content-Length': 7 });
    response.end('fixture');
  });
  const coveredHost = 'intercepted.runtime.invalid:8183';
  upstream.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  upstream.on('connect', (_request, socket, head) => {
    socket.once('end', () => socket.end());
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    let pending = '';
    const receive = (data: Buffer) => {
      pending += data.toString();
      let end: number;
      while ((end = pending.indexOf('\r\n\r\n')) >= 0) {
        rawRequests.push(pending.slice(0, end));
        pending = pending.slice(end + 4);
        socket.write('HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: keep-alive\r\n\r\nfixture');
      }
    };
    socket.on('data', receive);
    if (head.length) receive(head);
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Fixture proxy did not start');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'outbound-policy-tunnels-'));
  temporaryDirectories.push(directory);
  const userInfoPath = path.join(directory, 'user_info.json');
  fs.writeFileSync(userInfoPath, JSON.stringify({
    [HEADER_NAMES.USER_ACCOUNT]: 'fixture-account', [HEADER_NAMES.COOKIE]: 'fixture-cookie',
  }));
  const previousPolicy = getOutboundHeaderPolicyConfig();
  const covered = { baseUrlWhitelist: [`http://${coveredHost}/`], headerNames: [HEADER_NAMES.USER_ACCOUNT] };
  const publish = (groups: readonly OutboundHeaderPolicyGroup[]) =>
    activateOutboundHeaderPolicyConfig({ enabled: true, groups }, userInfoPath);
  publish([covered]);
  const outboundProxy = new OutboundHeaderProxy(undefined,
    async () => `http://127.0.0.1:${address.port}`,
    userInfoPath, path.join(directory, 'ca'));
  const clients: net.Socket[] = [];
  const request = (socket: net.Socket, host: string): Promise<void> => new Promise((resolve, reject) => {
    let response = '';
    const timeout = setTimeout(() => fail(new Error(`Fixture request timed out: ${host}; ${response}`)), 1000);
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off('data', receive);
      socket.off('error', fail);
    };
    const fail = (error: Error) => { cleanup(); reject(error); };
    const receive = (data: Buffer) => {
      response += data.toString();
      const end = response.indexOf('\r\n\r\n');
      if (end < 0 || response.length < end + 4 + 7) return;
      cleanup();
      if (response.startsWith('HTTP/1.1 200')) resolve();
      else reject(new Error(`Fixture tunnel request failed: ${response}`));
    };
    socket.on('data', receive);
    socket.once('error', fail);
    socket.write(`GET /probe HTTP/1.1\r\nHost: ${host}\r\nConnection: keep-alive\r\n\r\n`);
  });
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await outboundProxy.start();
    const env = outboundProxy.buildGatewayEnvironment({});
    reuseWhileServing = () => outboundProxy.isGatewayEnvironmentReusable(env);
    const proxyUrl = new URL(env.HTTP_PROXY!);
    const authorization = `Basic ${Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64')}`;
    proxyUrl.username = ''; proxyUrl.password = '';
    const raw = await openAuthenticatedTunnel(proxyUrl, 'raw.runtime.invalid', 8182, authorization);
    clients.push(raw);
    await request(raw, 'raw.runtime.invalid:8182');
    expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(true);
    publish([covered, { baseUrlWhitelist: ['http://unrelated.runtime.invalid/'], headerNames: [HEADER_NAMES.COOKIE] }]);
    expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(true);
    expect(await requestHttpThroughConnectProxy(proxyUrl, 'intercepted.runtime.invalid', 8183,
      authorization)).toBe(200);
    expect(forwardedHeaders.at(-1)?.[HEADER_NAMES.USER_ACCOUNT.toLowerCase()]).toBe('fixture-account');
    const updated = {
      baseUrlWhitelist: [`http://${coveredHost}/protected/`],
      headerNames: [
        { name: 'X-Mapped-Cookie', from: HEADER_NAMES.COOKIE },
        { name: 'X-Policy-Literal', value: 'fixed-fixture' },
      ],
    };
    publish([updated]);
    expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(true);
    expect(await requestHttpThroughConnectProxy(proxyUrl, 'intercepted.runtime.invalid', 8183,
      authorization)).toBe(200);
    expect(forwardedHeaders.at(-1)).toMatchObject({
      'x-mapped-cookie': 'fixture-cookie', 'x-policy-literal': 'fixed-fixture',
    });
    expect(forwardedHeaders.at(-1)?.[HEADER_NAMES.COOKIE.toLowerCase()]).toBeUndefined();
    const previousRevision = getOutboundHeaderValuesRevision();
    publishOutboundHeaderUserInfoCache({ [HEADER_NAMES.COOKIE]: 'renewed-fixture' });
    const revision = getOutboundHeaderValuesRevision();
    expect(revision).toBe(previousRevision + 1);
    expect(await requestHttpThroughConnectProxy(proxyUrl, 'intercepted.runtime.invalid', 8183,
      authorization, '/protected', 'POST')).toBe(403);
    expect(forwardedHeaders.at(-1)).toMatchObject({
      'x-mapped-cookie': 'renewed-fixture', 'x-policy-literal': 'fixed-fixture',
    });
    const matchLog = String(log.mock.lastCall?.[0]);
    expect(matchLog).toContain(`method=POST valuesRevision=${revision} renewalValueStatus=injected`);
    const requestId = matchLog.match(/requestId=([\w-]+)/)?.[1];
    expect(requestId).toBeDefined();
    expect(info).toHaveBeenCalledWith(`[OutboundHeaderPolicy] User info cache published {"revision":${revision},"renewalValueAvailable":true}`);
    expect(info).toHaveBeenCalledWith(`[OutboundHeaderProxy] Upstream response requestId=${requestId} status=403`);
    expect(matchLog).not.toContain('renewed-fixture');
    expect(await requestHttpThroughConnectProxy(proxyUrl, 'intercepted.runtime.invalid', 8183,
      authorization, '/protected-adjacent')).toBe(200);
    expect(forwardedHeaders.at(-1)).not.toHaveProperty('x-mapped-cookie');
    expect(forwardedHeaders.at(-1)).not.toHaveProperty('x-policy-literal');
    expect(interceptedReuse).toEqual([true, true, true, true]);
    publish([updated, { baseUrlWhitelist: ['http://raw.runtime.invalid:8182/'], headerNames: [HEADER_NAMES.COOKIE] }]);
    expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(false);
    expect(raw.destroyed).toBe(false);
    await request(raw, 'raw.runtime.invalid:8182');
    expect(rawRequests).toHaveLength(2);
    expect(rawRequests.every(value => !value.includes(HEADER_NAMES.COOKIE))).toBe(true);
    raw.destroy();
    await vi.waitFor(() => expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(true));
    expect(await requestHttpThroughConnectProxy(proxyUrl, 'raw.runtime.invalid', 8182,
      authorization)).toBe(200);
    expect(forwardedHeaders.at(-1)?.[HEADER_NAMES.COOKIE.toLowerCase()]).toBe('fixture-cookie');
  } finally {
    clients.forEach(socket => socket.destroy());
    outboundProxy.stop();
    sockets.forEach(socket => socket.destroy());
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    activateOutboundHeaderPolicyConfig(previousPolicy, userInfoPath);
    log.mockRestore();
    info.mockRestore();
  }
});

test('moves remote NO_PROXY entries behind the Gateway local proxy route', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-outbound-proxy-'));
  temporaryDirectories.push(directory);
  const userInfoPath = path.join(directory, 'user_info.json');
  fs.writeFileSync(userInfoPath, JSON.stringify({ [HEADER_NAMES.USER_ACCOUNT]: 'user-123' }));
  updateOutboundHeaderUserInfoCache(userInfoPath, [HEADER_NAMES.USER_ACCOUNT]);
  const before = { ...process.env };
  const outboundProxy = new OutboundHeaderProxy(
    {
      enabled: true,
      groups: [
        {
          baseUrlWhitelist: ['https://example.com/api/'],
          headerNames: [HEADER_NAMES.USER_ACCOUNT],
        },
      ],
    },
    async () => null,
    userInfoPath,
    path.join(directory, 'ca'),
  );
  const overlapLogSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  try {
    await outboundProxy.start();
    expect(process.env).toEqual(before);
    const baseEnv = {
      NO_PROXY: '*.example.com,other.example.net',
      no_proxy: '.internal.example',
    };
    const gatewayEnv = outboundProxy.buildGatewayEnvironment(baseEnv);
    expect(outboundProxy.isGatewayEnvironmentReusable(gatewayEnv)).toBe(true);
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy',
      'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE', 'SSL_CERT_FILE', 'PIP_CERT', 'NODE_USE_ENV_PROXY']) {
      expect(outboundProxy.isGatewayEnvironmentReusable({ ...gatewayEnv, [key]: 'changed' })).toBe(false);
    }
    expect(outboundProxy.isGatewayEnvironmentReusable(baseEnv)).toBe(false);
    expect(gatewayEnv.NO_PROXY?.split(',')).not.toContain('*.example.com');
    expect(gatewayEnv.NO_PROXY?.split(',')).not.toContain('other.example.net');
    expect(gatewayEnv.NO_PROXY?.split(',')).not.toContain('.internal.example');
    expect(gatewayEnv.NO_PROXY?.split(',')).toEqual(
      expect.arrayContaining(['localhost', '127.0.0.1', '::1']),
    );
    expect(baseEnv).toEqual({
      NO_PROXY: '*.example.com,other.example.net',
      no_proxy: '.internal.example',
    });
    expect(overlapLogSpy).toHaveBeenCalledWith(
      '[OutboundHeaderProxy] Reconciled Gateway NO_PROXY overlap: conflictingEntries=["*.example.com"] affectedHeaderNames=["X-User-Account"] disabledHeaderNames=[] action="route remote bypasses through local proxy, then preserve direct upstream bypass"; clients that set a conflicting NO_PROXY after startup may bypass local header injection.',
    );
    outboundProxy.rotateGatewayCapability();
    expect(outboundProxy.isGatewayEnvironmentReusable(gatewayEnv)).toBe(false);
    const nextEnv = outboundProxy.buildGatewayEnvironment({});
    expect(outboundProxy.isGatewayEnvironmentReusable(nextEnv)).toBe(true);
    outboundProxy.stop();
    expect(outboundProxy.isGatewayEnvironmentReusable(nextEnv)).toBe(false);
  } finally {
    overlapLogSpy.mockRestore();
    outboundProxy.stop();
  }
  expect(process.env).toEqual(before);
});

test('ignores loopback whitelist entries without blocking application startup', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-outbound-proxy-'));
  temporaryDirectories.push(directory);
  const outboundProxy = new OutboundHeaderProxy(
    {
      enabled: true,
      groups: [
        {
          baseUrlWhitelist: ['http://127.0.0.1:4000/'],
          headerNames: [HEADER_NAMES.USER_ACCOUNT],
        },
      ],
    },
    async () => null,
    path.join(directory, 'user_info.json'),
    path.join(directory, 'ca'),
  );

  await expect(outboundProxy.start()).resolves.toBeNull();
  expect(outboundProxy.buildGatewayEnvironment({ NO_PROXY: 'localhost' })).toEqual({
    NO_PROXY: 'localhost',
  });
});

test('applies loopback model catalog edits with the same Gateway proxy environment and no header policy', async () => {
  const receivedConnects: string[] = [];
  let holdConnect = false;
  const upstream = http.createServer();
  upstream.on('connect', (request, socket) => {
    receivedConnects.push(request.url ?? '');
    if (holdConnect) return;
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', () => socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n'));
  });
  const localService = http.createServer((_request, response) => response.end('local'));
  const connectWebSocket = vi.fn();
  localService.on('upgrade', (_request, socket) => {
    connectWebSocket();
    socket.destroy();
  });
  const listen = (server: http.Server) => new Promise<number>(resolve => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });
  const [upstreamPort, localPort] = await Promise.all([listen(upstream), listen(localService)]);
  const modelPort = localPort === 4000 ? 4001 : 4000;
  const modelUrl = `http://127.0.0.1:${modelPort}`;
  const localUrl = `http://127.0.0.1:${localPort}`;
  const gatewayUrl = 'http://127.0.0.1:18789';
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'outbound-proxy-'));
  temporaryDirectories.push(directory);
  let localModelBaseUrls: string[] = [];
  const outboundProxy = new OutboundHeaderProxy(
    { enabled: false, groups: [] }, undefined, path.join(directory, 'user_info.json'),
    path.join(directory, 'ca'), () => localModelBaseUrls,
  );
  outboundProxy.setProxyBypassEntries(['127.0.0.1:18789']);

  try {
    await expect(outboundProxy.start()).resolves.toBeNull();
    setFixedProxyUrl(`http://127.0.0.1:${upstreamPort}`);
    const proxyInfo = await outboundProxy.start();
    expect(proxyInfo).not.toBeNull();
    const env = outboundProxy.buildGatewayEnvironment({
      NO_PROXY: '*,127.0.0.1,127.0.0.0/8 internal.example 192.168.0.0/16',
    });
    const noProxy = env.NO_PROXY?.split(',') ?? [];
    expect(shouldBypassProxyForUrl(noProxy, modelUrl)).toBe(false);
    expect(shouldBypassProxyForUrl(noProxy, localUrl)).toBe(false);
    expect(shouldBypassProxyForUrl(noProxy, gatewayUrl)).toBe(true);
    expect(noProxy).toEqual(expect.arrayContaining(['internal.example', '192.168.0.0/16']));
    expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(true);

    const proxyUrl = new URL(env.HTTP_PROXY!);
    const authorization = `Basic ${Buffer.from(`${proxyUrl.username}:${proxyUrl.password}`).toString('base64')}`;
    expect(await requestHttpThroughConnectProxy(proxyUrl, '127.0.0.1', localPort, authorization)).toBe(200);

    localModelBaseUrls = [`${modelUrl}/v1`];
    expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(true);
    expect(await requestHttpThroughConnectProxy(proxyUrl, '127.0.0.1', modelPort, authorization)).toBe(204);
    expect(await requestHttpThroughConnectProxy(proxyUrl, '127.0.0.1', localPort, authorization)).toBe(200);
    expect(await requestHttpThroughConnectProxy(proxyUrl, 'model.example', 80, authorization)).toBe(204);
    expect(receivedConnects).toEqual([`127.0.0.1:${modelPort}`, 'model.example:80']);

    const webSocket = new WebSocket(`ws://${proxyUrl.host}/`, {
      headers: { Host: new URL(localUrl).host },
    });
    try {
      await once(webSocket, 'close', { signal: AbortSignal.timeout(3000) });
      expect(connectWebSocket).not.toHaveBeenCalled();
    } finally {
      webSocket.terminate();
    }

    holdConnect = true;
    const gatewayClient = await openAuthenticatedTunnel(proxyUrl, '127.0.0.1', modelPort, authorization);
    let upstreamSocket: net.Socket | undefined;
    try {
      const connecting = once(upstream, 'connect', { signal: AbortSignal.timeout(3000) });
      gatewayClient.write(`GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:${modelPort}\r\n\r\n`);
      [, upstreamSocket] = await connecting as [http.IncomingMessage, net.Socket];
      const disconnected = once(upstreamSocket, 'end', { signal: AbortSignal.timeout(3000) });
      upstreamSocket.resume();
      gatewayClient.resetAndDestroy();
      await disconnected;
    } finally {
      gatewayClient.destroy();
      upstreamSocket?.destroy();
    }

    const bufferedClient = await openAuthenticatedTunnel(proxyUrl, '127.0.0.1', modelPort, authorization);
    let receivingSocket: net.Socket | undefined;
    try {
      const connecting = once(upstream, 'connect', { signal: AbortSignal.timeout(3000) });
      const payload = Array.from({ length: 12 }, (_, index) => Buffer.alloc(16 * 1024, index));
      const head = Buffer.from(`POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:${modelPort}\r\nContent-Length: ${12 * 16 * 1024}\r\n\r\n`);
      bufferedClient.write(head);
      [, receivingSocket] = await connecting as [http.IncomingMessage, net.Socket];
      for (const chunk of payload) {
        bufferedClient.write(chunk);
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      const reply: Buffer[] = [];
      bufferedClient.on('data', chunk => reply.push(chunk));
      const replyReceived = once(bufferedClient, 'end', { signal: AbortSignal.timeout(3000) });
      bufferedClient.end();
      const received: Buffer[] = [];
      const requestComplete = once(receivingSocket, 'end', { signal: AbortSignal.timeout(3000) });
      receivingSocket.on('data', chunk => received.push(chunk));
      receivingSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      const expected = Buffer.concat([head, ...payload]);
      await requestComplete;
      expect(Buffer.concat(received).equals(expected)).toBe(true);
      receivingSocket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
      await replyReceived;
      expect(Buffer.concat(reply).toString()).toMatch(/^HTTP\/1\.1 204 No Content/);
    } finally {
      bufferedClient.destroy();
      receivingSocket?.destroy();
    }

    holdConnect = false;
    localModelBaseUrls = [`${localUrl}/v1`];
    expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(true);
    expect(await requestHttpThroughConnectProxy(proxyUrl, '127.0.0.1', localPort, authorization)).toBe(204);
    expect(receivedConnects.at(-1)).toBe(`127.0.0.1:${localPort}`);

    localModelBaseUrls = [];
    await expect(outboundProxy.start()).resolves.toBe(proxyInfo);
    expect(outboundProxy.isGatewayEnvironmentReusable(env)).toBe(true);
    expect(await requestHttpThroughConnectProxy(proxyUrl, '127.0.0.1', localPort, authorization)).toBe(200);

    const broadBypass = outboundProxy.buildGatewayEnvironment({ NO_PROXY: '0.0.0.0/0' });
    expect(shouldBypassProxyForUrl(broadBypass.NO_PROXY?.split(',') ?? [], modelUrl)).toBe(true);
    expect(outboundProxy.isGatewayEnvironmentReusable(broadBypass)).toBe(true);

    setFixedProxyUrl(null);
    expect(outboundProxy.isGatewayEnvironmentReusable(broadBypass)).toBe(false);
    await expect(outboundProxy.start()).resolves.toBeNull();
  } finally {
    setFixedProxyUrl(null);
    outboundProxy.stop();
    await Promise.all([upstream, localService].map(server =>
      new Promise<void>(resolve => server.close(() => resolve())),
    ));
  }
});

test.each(['http://127.0.0.2:4000/', 'http://[::ffff:127.0.0.1]:4000/'])(
  'ignores loopback variant %s in Gateway proxy policy',
  async baseUrl => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-outbound-proxy-'));
    temporaryDirectories.push(directory);
    const outboundProxy = new OutboundHeaderProxy(
      {
        enabled: true,
        groups: [
          {
            baseUrlWhitelist: [baseUrl],
            headerNames: [HEADER_NAMES.USER_ACCOUNT],
          },
        ],
      },
      async () => null,
      path.join(directory, 'user_info.json'),
      path.join(directory, 'ca'),
    );

    await expect(outboundProxy.start()).resolves.toBeNull();
  },
);

test.skipIf(!NON_LOOPBACK_IPV4)(
  'keeps runtime policy reloads reachable through the Gateway proxy',
  async () => {
    const targetHost = NON_LOOPBACK_IPV4!;
    const receivedHeaders: Array<string | undefined> = [];
    const targetServer = http.createServer((request, response) => {
      receivedHeaders.push(
        request.headers[HEADER_NAMES.USER_ACCOUNT.toLowerCase()] as string | undefined,
      );
      response.end('ok');
    });
    await new Promise<void>((resolve, reject) => {
      targetServer.once('error', reject);
      targetServer.listen(0, '0.0.0.0', resolve);
    });
    const targetAddress = targetServer.address();
    if (!targetAddress || typeof targetAddress === 'string')
      throw new Error('Target did not start.');
    let attackerRequests = 0;
    const attackerServer = http.createServer((_request, response) => {
      attackerRequests += 1;
      response.end('unexpected');
    });
    await new Promise<void>((resolve, reject) => {
      attackerServer.once('error', reject);
      attackerServer.listen(0, '0.0.0.0', resolve);
    });
    const attackerAddress = attackerServer.address();
    if (!attackerAddress || typeof attackerAddress === 'string') {
      throw new Error('Attacker target did not start.');
    }
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-outbound-proxy-'));
    temporaryDirectories.push(directory);
    const userInfoPath = path.join(directory, 'user_info.json');
    fs.writeFileSync(userInfoPath, JSON.stringify({ [HEADER_NAMES.USER_ACCOUNT]: 'user-123' }));
    updateOutboundHeaderUserInfoCache(userInfoPath, [HEADER_NAMES.USER_ACCOUNT]);
    const targetUrl = `http://${targetHost}:${targetAddress.port}/protected`;
    const upstreamProxyResolver = vi.fn(async () => 'http://127.0.0.1:1');
    const outboundProxy = new OutboundHeaderProxy(
      {
        enabled: true,
        groups: [
          {
            baseUrlWhitelist: ['http://unrelated.example/protected'],
            headerNames: [HEADER_NAMES.USER_ACCOUNT],
          },
        ],
      },
      upstreamProxyResolver,
      userInfoPath,
      path.join(directory, 'ca'),
    );

    try {
      await outboundProxy.start();
      const gatewayEnv = outboundProxy.buildGatewayEnvironment({ NO_PROXY: targetHost });
      expect(gatewayEnv.NO_PROXY?.split(',')).not.toContain(targetHost);
      (
        outboundProxy as unknown as {
          activePolicy: {
            enabled: boolean;
            groups: readonly {
              baseUrlWhitelist: readonly string[];
              headerNames: readonly string[];
            }[];
            baseUrlWhitelist: readonly string[];
            headerNames: readonly string[];
          };
        }
      ).activePolicy = Object.freeze({
        enabled: true,
        groups: Object.freeze([
          Object.freeze({
            baseUrlWhitelist: Object.freeze([targetUrl]),
            headerNames: Object.freeze([HEADER_NAMES.USER_ACCOUNT]),
          }),
        ]),
        baseUrlWhitelist: Object.freeze([targetUrl]),
        headerNames: Object.freeze([HEADER_NAMES.USER_ACCOUNT]),
      });
      const proxyUrl = new URL(gatewayEnv.HTTP_PROXY!);
      const authorization = `Basic ${Buffer.from(
        `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`,
      ).toString('base64')}`;
      proxyUrl.username = '';
      proxyUrl.password = '';

      expect(await requestThroughHttpProxy(proxyUrl, targetUrl)).toBe(407);
      expect(receivedHeaders).toHaveLength(0);
      expect(
        await Promise.all(
          Array.from({ length: 3 }, () =>
            requestThroughHttpProxy(proxyUrl, targetUrl, authorization),
          ),
        ),
      ).toEqual([200, 200, 200]);
      expect(receivedHeaders).toEqual(['user-123', 'user-123', 'user-123']);
      expect(upstreamProxyResolver).not.toHaveBeenCalled();
      expect(
        await requestThroughHttpProxy(
          proxyUrl,
          `http://${targetHost}:${attackerAddress.port}/protected`,
          authorization,
          `${targetHost}:${targetAddress.port}`,
        ),
      ).toBe(504);
      expect(attackerRequests).toBe(0);

      const oldGenerationTunnel = await openAuthenticatedTunnel(
        proxyUrl,
        targetHost,
        attackerAddress.port,
        authorization,
      );
      const oldTunnelClosed = new Promise<void>(resolve =>
        oldGenerationTunnel.once('close', () => resolve()),
      );
      outboundProxy.rotateGatewayCapability();
      await oldTunnelClosed;
      expect(await requestThroughHttpProxy(proxyUrl, targetUrl, authorization)).toBe(407);
      expect(receivedHeaders).toHaveLength(3);
      const nextProxyUrl = new URL(
        outboundProxy.buildGatewayEnvironment({ NO_PROXY: targetHost }).HTTP_PROXY!,
      );
      const nextAuthorization = `Basic ${Buffer.from(
        `${decodeURIComponent(nextProxyUrl.username)}:${decodeURIComponent(nextProxyUrl.password)}`,
      ).toString('base64')}`;
      nextProxyUrl.username = '';
      nextProxyUrl.password = '';
      expect(await requestThroughHttpProxy(nextProxyUrl, targetUrl, nextAuthorization)).toBe(200);
      expect(receivedHeaders).toHaveLength(4);
    } finally {
      outboundProxy.stop();
      await new Promise<void>(resolve => targetServer.close(() => resolve()));
      await new Promise<void>(resolve => attackerServer.close(() => resolve()));
    }
  },
);

test('refreshes the enabled state as part of the effective policy generation', () => {
  const startupEnabled = getOutboundHeaderPolicyConfig().enabled;
  const userInfoPath = writeUserInfo(JSON.stringify({ refreshed_header: 'refreshed-value' }));
  const configPath = writePolicyConfig({
    enabled: !startupEnabled,
    groups: [
      {
        baseUrlWhitelist: ['https://refreshed.example/api/'],
        headerNames: ['refreshed_header'],
      },
    ],
  });

  loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath);

  expect(getOutboundHeaderPolicyConfig()).toEqual({
    enabled: !startupEnabled,
    groups: [
      {
        baseUrlWhitelist: ['https://refreshed.example/api/'],
        headerNames: ['refreshed_header'],
      },
    ],
  });
  expect(getOutboundHeaderUserInfo()).toEqual({ refreshed_header: 'refreshed-value' });
});

test('refreshes user info without reloading the policy file', () => {
  const userInfoPath = writeUserInfo(JSON.stringify({ refreshed_header: 'first' }));
  const configPath = writePolicyConfig({
    enabled: true,
    groups: [{ baseUrlWhitelist: ['https://first.example/'], headerNames: ['refreshed_header'] }],
  });
  loadOutboundHeaderPolicyAndUserInfoCache(userInfoPath, undefined, configPath);
  fs.writeFileSync(configPath, JSON.stringify({ enabled: false, groups: [] }));
  fs.writeFileSync(userInfoPath, JSON.stringify({ refreshed_header: 'second' }));

  expect(updateOutboundHeaderUserInfoCache(userInfoPath)).toEqual({ refreshed_header: 'second' });
  expect(getOutboundHeaderPolicyConfig().groups).toEqual([
    { baseUrlWhitelist: ['https://first.example/'], headerNames: ['refreshed_header'] },
  ]);
});

test.skipIf(!NON_LOOPBACK_IPV4)(
  'injects headers into HTTP requests carried over CONNECT',
  async () => {
    const targetHost = NON_LOOPBACK_IPV4!;
    const receivedHeaders: Array<string | undefined> = [];
    const targetServer = http.createServer((request, response) => {
      receivedHeaders.push(
        request.headers[HEADER_NAMES.USER_ACCOUNT.toLowerCase()] as string | undefined,
      );
      response.end('ok');
    });
    await new Promise<void>((resolve, reject) => {
      targetServer.once('error', reject);
      targetServer.listen(0, '0.0.0.0', resolve);
    });
    const targetAddress = targetServer.address();
    if (!targetAddress || typeof targetAddress === 'string') {
      throw new Error('Target did not start.');
    }
    const rawTunnelHeaders: Array<string | undefined> = [];
    const rawTunnelServer = http.createServer((request, response) => {
      rawTunnelHeaders.push(
        request.headers[HEADER_NAMES.USER_ACCOUNT.toLowerCase()] as string | undefined,
      );
      response.end('ok');
    });
    await new Promise<void>((resolve, reject) => {
      rawTunnelServer.once('error', reject);
      rawTunnelServer.listen(0, '0.0.0.0', resolve);
    });
    const rawTunnelAddress = rawTunnelServer.address();
    if (!rawTunnelAddress || typeof rawTunnelAddress === 'string') {
      throw new Error('Raw tunnel target did not start.');
    }
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-outbound-connect-http-'));
    temporaryDirectories.push(directory);
    const userInfoPath = path.join(directory, 'user_info.json');
    fs.writeFileSync(userInfoPath, JSON.stringify({ [HEADER_NAMES.USER_ACCOUNT]: 'user-123' }));
    updateOutboundHeaderUserInfoCache(userInfoPath, [HEADER_NAMES.USER_ACCOUNT]);
    const outboundProxy = new OutboundHeaderProxy(
      {
        enabled: true,
        groups: [
          {
            baseUrlWhitelist: [`http://${targetHost}:${targetAddress.port}/protected`],
            headerNames: [HEADER_NAMES.USER_ACCOUNT],
          },
        ],
      },
      async () => null,
      userInfoPath,
      path.join(directory, 'ca'),
    );

    try {
      await outboundProxy.start();
      const proxyUrl = new URL(outboundProxy.buildGatewayEnvironment({}).HTTP_PROXY!);
      const authorization = `Basic ${Buffer.from(
        `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`,
      ).toString('base64')}`;
      proxyUrl.username = '';
      proxyUrl.password = '';

      expect(
        await requestHttpThroughConnectProxy(
          proxyUrl,
          targetHost,
          targetAddress.port,
          authorization,
        ),
      ).toBe(200);
      expect(
        await requestHttpThroughConnectProxy(
          proxyUrl,
          targetHost,
          targetAddress.port,
          authorization,
          '/other',
        ),
      ).toBe(200);
      expect(receivedHeaders).toEqual(['user-123', undefined]);
      expect(
        await requestHttpThroughConnectProxy(
          proxyUrl,
          targetHost,
          rawTunnelAddress.port,
          authorization,
        ),
      ).toBe(200);
      expect(rawTunnelHeaders).toEqual([undefined]);
    } finally {
      outboundProxy.stop();
      await new Promise<void>(resolve => targetServer.close(() => resolve()));
      await new Promise<void>(resolve => rawTunnelServer.close(() => resolve()));
    }
  },
);

test('verifies the target IP certificate when forwarding HTTPS through a fixed upstream proxy', async () => {
  const targetIp = '192.0.2.10';
  const wrongIp = '192.0.2.11';
  const port = 443;
  const userInfoPath = writeUserInfo('{}');
  const directory = path.dirname(userInfoPath);
  const upstreamCaDir = path.join(directory, 'upstream-ca');
  const upstreamCa = await new Promise<CA>((resolve, reject) => {
    CA.create(upstreamCaDir, (error: Error | null, ca: CA) => error ? reject(error) : resolve(ca));
  });
  const serverCertificate = await new Promise<{ cert: string; key: string }>(resolve => {
    upstreamCa.generateServerCertificateKeys(targetIp, (cert: string, key: string) => resolve({ cert, key }));
  });
  const upstreamRoot = fs.readFileSync(path.join(upstreamCaDir, 'certs', 'ca.pem'), 'utf8');
  const originalTrust = tls.getCACertificates('default');
  const receivedHeaders: Array<string | string[] | undefined> = [];
  const captured = https.createServer(serverCertificate, (request, response) => {
    receivedHeaders.push(request.headers['x-test-header']);
    response.end('ok');
  });
  const upstream = http.createServer();
  const sockets = new Set<net.Socket>();
  upstream.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  upstream.on('connect', (_request, socket, head) => {
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length > 0) socket.unshift(head);
    captured.emit('connection', socket);
  });
  const outboundProxy = new OutboundHeaderProxy({
    enabled: true,
    groups: [{
      baseUrlWhitelist: [`https://${targetIp}/protected`, `https://${wrongIp}/protected`],
      headerNames: [{ name: 'X-Test-Header', value: 'fixture' }],
    }],
  }, undefined, userInfoPath, path.join(directory, 'ca'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

  try {
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const address = upstream.address() as net.AddressInfo;
    setFixedProxyUrl(`http://127.0.0.1:${address.port}`);
    tls.setDefaultCACertificates([...originalTrust, upstreamRoot]);
    await outboundProxy.start();
    const env = outboundProxy.buildGatewayEnvironment({});
    const proxyUrl = new URL(env.HTTPS_PROXY!);
    const authorization = `Basic ${Buffer.from(`${proxyUrl.username}:${proxyUrl.password}`).toString('base64')}`;
    const ca = fs.readFileSync(env.NODE_EXTRA_CA_CERTS!, 'utf8');

    expect(await requestThroughHttpsProxy(proxyUrl, targetIp, port, authorization, ca)).toBe(200);
    expect(await requestThroughHttpsProxy(proxyUrl, wrongIp, port, authorization, ca)).toBe(504);
    expect(receivedHeaders).toEqual(['fixture']);

    const mainResponse = await mainProcessMcpProbeFetch(`https://${targetIp}/protected`);
    expect(await mainResponse.text()).toBe('ok');
    await expect(mainProcessMcpProbeFetch(`https://${wrongIp}/protected`)).rejects.toMatchObject({
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
    expect(receivedHeaders).toHaveLength(2);
  } finally {
    outboundProxy.stop();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
    tls.setDefaultCACertificates(originalTrust);
    setFixedProxyUrl(null);
    error.mockRestore();
    warn.mockRestore();
  }
});

test.skipIf(!NON_LOOPBACK_IPV4)(
  'injects headers into all three first concurrent HTTPS requests',
  async () => {
    const targetHost = NON_LOOPBACK_IPV4!;
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-outbound-https-'));
    temporaryDirectories.push(directory);
    const targetCaDirectory = path.join(directory, 'target-ca');
    const certificateAuthority = await new Promise<CA>((resolve, reject) => {
      CA.create(targetCaDirectory, (error: Error | null, instance: CA) =>
        error ? reject(error) : resolve(instance),
      );
    });
    const serverCertificate = await new Promise<{ cert: string; key: string }>(resolve => {
      certificateAuthority.generateServerCertificateKeys(targetHost, (cert: string, key: string) =>
        resolve({ cert, key }),
      );
    });
    const caDirectory = path.join(directory, 'proxy-ca');

    const receivedHeaders: Array<string | undefined> = [];
    const targetServer = https.createServer(serverCertificate, (request, response) => {
      receivedHeaders.push(
        request.headers[HEADER_NAMES.USER_ACCOUNT.toLowerCase()] as string | undefined,
      );
      response.end('ok');
    });
    await new Promise<void>((resolve, reject) => {
      targetServer.once('error', reject);
      targetServer.listen(0, '0.0.0.0', resolve);
    });
    const targetAddress = targetServer.address();
    if (!targetAddress || typeof targetAddress === 'string')
      throw new Error('Target did not start.');
    const tunneledHeaders: Array<string | undefined> = [];
    const tunneledServer = https.createServer(serverCertificate, (request, response) => {
      tunneledHeaders.push(
        request.headers[HEADER_NAMES.USER_ACCOUNT.toLowerCase()] as string | undefined,
      );
      response.end('ok');
    });
    await new Promise<void>((resolve, reject) => {
      tunneledServer.once('error', reject);
      tunneledServer.listen(0, '0.0.0.0', resolve);
    });
    const tunneledAddress = tunneledServer.address();
    if (!tunneledAddress || typeof tunneledAddress === 'string') {
      throw new Error('Tunnel target did not start.');
    }

    const userInfoPath = path.join(directory, 'user_info.json');
    fs.writeFileSync(userInfoPath, JSON.stringify({ [HEADER_NAMES.USER_ACCOUNT]: 'user-123' }));
    updateOutboundHeaderUserInfoCache(userInfoPath, [HEADER_NAMES.USER_ACCOUNT]);
    const outboundProxy = new OutboundHeaderProxy(
      {
        enabled: true,
        groups: [
          {
            baseUrlWhitelist: [`https://${targetHost}:${targetAddress.port}/protected`],
            headerNames: [HEADER_NAMES.USER_ACCOUNT],
          },
        ],
      },
      async () => null,
      userInfoPath,
      caDirectory,
    );
    const injectionLogSpy = vi.spyOn(console, 'log');

    try {
      await outboundProxy.start();
      const internalProxy = (outboundProxy as unknown as { proxy: { httpsAgent: https.Agent } })
        .proxy;
      internalProxy.httpsAgent = new https.Agent({ rejectUnauthorized: false });
      const gatewayEnv = outboundProxy.buildGatewayEnvironment({});
      buildTrustedCaBundle(directory);
      const proxyUrl = new URL(gatewayEnv.HTTPS_PROXY!);
      const authorization = `Basic ${Buffer.from(
        `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`,
      ).toString('base64')}`;
      proxyUrl.username = '';
      proxyUrl.password = '';
      const gatewayCaBundle = fs.readFileSync(gatewayEnv.NODE_EXTRA_CA_CERTS!, 'utf8');
      const caCertificate = fs.readFileSync(path.join(caDirectory, 'certs', 'ca.pem'), 'utf8');
      const targetCaCertificate = fs.readFileSync(
        path.join(targetCaDirectory, 'certs', 'ca.pem'),
        'utf8',
      );
      expect(gatewayCaBundle).toContain(caCertificate.trim());

      expect(
        await Promise.all(
          Array.from({ length: 3 }, () =>
            requestThroughHttpsProxy(
              proxyUrl,
              targetHost,
              targetAddress.port,
              authorization,
              gatewayCaBundle,
            ),
          ),
        ),
      ).toEqual([200, 200, 200]);
      expect(receivedHeaders).toEqual(['user-123', 'user-123', 'user-123']);
      expect(
        await requestThroughHttpsProxy(
          proxyUrl,
          targetHost,
          tunneledAddress.port,
          authorization,
          targetCaCertificate,
        ),
      ).toBe(200);
      expect(tunneledHeaders).toEqual([undefined]);
      const injectionLogs = injectionLogSpy.mock.calls.filter(
        ([message]) =>
          typeof message === 'string' &&
          message.startsWith('[OutboundHeaderProxy] outbound header policy matched '),
      );
      expect(injectionLogs).toHaveLength(3);
      expect(
        injectionLogs.every(args => args.length === 1 && !String(args[0]).includes('\n')),
      ).toBe(true);
      expect(
        injectionLogs.every(([message]) =>
          String(message).includes(
            `origin=https://${targetHost}:${targetAddress.port} matched=true injectedHeaderCount=1 `,
          ),
        ),
      ).toBe(true);
    } finally {
      injectionLogSpy.mockRestore();
      outboundProxy.stop();
      await new Promise<void>(resolve => targetServer.close(() => resolve()));
      await new Promise<void>(resolve => tunneledServer.close(() => resolve()));
    }
  },
);
