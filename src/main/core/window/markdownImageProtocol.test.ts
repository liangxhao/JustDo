import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  imageSession: {},
  fromPartition: vi.fn(),
  registerBrowserProxySession: vi.fn(),
  getBrowserProxyCredentials: vi.fn(),
  request: vi.fn(),
}));

vi.mock('electron', () => ({
  net: { request: mocks.request },
  session: { fromPartition: mocks.fromPartition },
}));
vi.mock('../network/systemProxyPreference', () => ({
  getBrowserProxyCredentials: mocks.getBrowserProxyCredentials,
  registerBrowserProxySession: mocks.registerBrowserProxySession,
}));

import { handleMarkdownImageRequest } from './markdownImageProtocol';

const requestFor = (target: string) => new Request(
  `markdown-image://remote/?url=${encodeURIComponent(target)}`,
  { headers: { Accept: 'image/avif,image/webp,*/*;q=0.8' } },
);

function createUpstream() {
  const upstream = Object.assign(new EventEmitter(), {
    abort: vi.fn(),
    end: vi.fn(),
    followRedirect: vi.fn(),
    setHeader: vi.fn(),
  });
  mocks.request.mockReturnValue(upstream);
  return upstream;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.fromPartition.mockReturnValue(mocks.imageSession);
  mocks.registerBrowserProxySession.mockResolvedValue(undefined);
});

test('waits for the isolated browser proxy session and streams the response as an image', async () => {
  const target = 'https://assets.example.test/figure.png?download=1&theme=dark';
  const upstream = createUpstream();
  const { promise, resolve } = Promise.withResolvers<void>();
  mocks.registerBrowserProxySession.mockReturnValueOnce(promise);

  const pending = handleMarkdownImageRequest(requestFor(target));
  expect(mocks.fromPartition).toHaveBeenCalledWith('markdown-image', { cache: false });
  expect(mocks.registerBrowserProxySession).toHaveBeenCalledWith(mocks.imageSession, {
    clearAuthCacheOnApply: true,
  });
  expect(mocks.request).not.toHaveBeenCalled();

  resolve();
  await vi.waitFor(() => expect(upstream.end).toHaveBeenCalledOnce());
  upstream.emit('response', Object.assign(Readable.from([Buffer.from('image')]), {
    statusCode: 200,
    headers: { 'content-type': 'image/png', 'set-cookie': 'discard' },
  }));

  expect(mocks.request).toHaveBeenCalledWith({
    url: target, session: mocks.imageSession, credentials: 'omit', redirect: 'manual',
  });
  expect(upstream.setHeader).toHaveBeenCalledExactlyOnceWith('Accept', 'image/avif,image/webp,*/*;q=0.8');
  const response = await pending;
  expect(await response.text()).toBe('image');
  expect(response.headers.get('content-type')).toBe('image/png');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.has('set-cookie')).toBe(false);
});

test('fails before requesting the image when the browser proxy cannot be applied', async () => {
  mocks.registerBrowserProxySession.mockRejectedValueOnce(new Error('proxy unavailable'));

  const response = await handleMarkdownImageRequest(requestFor('http://assets.example.test/image.png'));

  expect(response.status).toBe(502);
  expect(mocks.request).not.toHaveBeenCalled();
});

test('answers only a matching proxy challenge and validates redirect destinations', async () => {
  const upstream = createUpstream();
  mocks.getBrowserProxyCredentials.mockReturnValue({
    host: 'proxy.example.test', port: 8080, username: 'user', password: 'secret',
  });
  const pending = handleMarkdownImageRequest(requestFor('https://assets.example.test/redirect'));
  await vi.waitFor(() => expect(upstream.end).toHaveBeenCalledOnce());

  const challenge = { host: 'PROXY.EXAMPLE.TEST', port: 8080 };
  const other = vi.fn();
  const proxy = vi.fn();
  upstream.emit('login', { ...challenge, isProxy: false }, other);
  upstream.emit('login', { ...challenge, isProxy: true, port: 8081 }, other);
  upstream.emit('login', { ...challenge, isProxy: true }, proxy);
  upstream.emit('login', { ...challenge, isProxy: true }, other);
  upstream.emit('redirect', 302, 'GET', 'https://cdn.example.test/image.png');
  upstream.emit('redirect', 302, 'GET', 'http://169.254.169.254/image');

  expect(other.mock.calls).toEqual([[], [], []]);
  expect(proxy).toHaveBeenCalledExactlyOnceWith('user', 'secret');
  expect(upstream.followRedirect).toHaveBeenCalledOnce();
  expect(upstream.abort).toHaveBeenCalledOnce();
  expect((await pending).status).toBe(502);
});
