import http from 'node:http';

import { afterEach, expect, test, vi } from 'vitest';

import { SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT } from '../../../../shared/cowork/sessionExportHtmlPreview';
import type { HostedCanvasBinding } from '../../../chat/embed/hostedCanvasSurface';
import { createSessionExportHostedPageReader } from './readHostedPage';

const capability = 'canvas_test_capability_0000';
const scope = '/__openclaw__/canvas/documents/report/';
const upstreamPrefix = `/__openclaw__/cap/${capability}`;
const closers: Array<() => Promise<void>> = [];
afterEach(async () => Promise.all(closers.splice(0).map(close => close())));

async function openFixture(
  respond: (resource: string, response: http.ServerResponse) => void,
  getResourceUrl?: HostedCanvasBinding['getResourceUrl'],
) {
  const requested: string[] = [];
  const server = http.createServer((request, response) => {
    expect(request.method).toBe('GET');
    expect(request.headers).not.toHaveProperty('authorization');
    expect(request.headers).not.toHaveProperty('cookie');
    const url = request.url ?? '';
    requested.push(url);
    respond(url.slice(upstreamPrefix.length), response);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test server address');
  const origin = `http://127.0.0.1:${address.port}`;
  const listeners = new Set<() => void>();
  let current = true;
  const canvas: HostedCanvasBinding = {
    gatewayOrigin: origin, generation: 1, profileId: 'test-profile', isCurrent: () => current,
    getResourceUrl: getResourceUrl ?? (async resource => new URL(`${origin}${upstreamPrefix}${resource}`)),
    onRetired(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  const assertCurrent = vi.fn();
  const read = createSessionExportHostedPageReader({
    client: {} as never, gatewayOrigin: origin, isCurrent: () => current, canvas,
  }, assertCurrent);
  return {
    origin, requested, read, assertCurrent,
    retire() {
      current = false;
      for (const listener of listeners) listener();
    },
  };
}

const signal = () => new AbortController().signal;

test('reads an absolute current-Gateway document and linked stylesheet-relative assets from its canonical scope', async () => {
  const html = '<p>Saved report</p>';
  const css = '@font-face { src: url("../fonts/ui.woff2") }';
  const font = Buffer.alloc(48);
  font.write('wOF2');
  const captions = 'WEBVTT\n\n00:00.000 --> 00:01.000\nWeekly report\n';
  const svg = '<?xml version="1.0"?><?author-tool source="chart"?>' +
    '<svg xmlns="http://www.w3.org/2000/svg" onresize="layout()"><metadata>Saved chart</metadata>' +
    '<path d="M 0 0 L 1 1"/></svg>';
  const objects = new Map([
    [scope + 'pages/index.html', { mime: 'text/html; charset=utf-8', bytes: html }],
    [scope + 'css/main.css?v=1', { mime: 'text/css', bytes: css }],
    [scope + 'fonts/ui.woff2', { mime: 'application/octet-stream', bytes: font }],
    [scope + 'logo%20local.svg', { mime: 'image/svg+xml', bytes: svg }],
    [scope + 'captions.vtt', { mime: 'application/octet-stream', bytes: captions }],
  ]);
  const { origin, requested, read } = await openFixture((path, response) => {
    const object = objects.get(path);
    if (object) response.writeHead(200, { 'Content-Type': object.mime }).end(object.bytes);
    else response.writeHead(404).end();
  });

  const page = await read({ url: `${origin}${scope}pages/index.html`, ref: 'unused' }, signal());
  expect(page?.source).toBe(html);
  expect(await page?.readResource({ kind: 'asset', reference: '../fonts/ui.woff2', stylesheet: '../css/main.css?v=1' }, signal()))
    .toBeUndefined();
  expect(await page?.readResource({ kind: 'stylesheet', reference: '../css/main.css?v=1' }, signal())).toBe(css);
  expect(await page?.readResource({ kind: 'asset', reference: '../fonts/ui.woff2', stylesheet: '../css/main.css?v=1' }, signal()))
    .toBe(`data:font/woff2;base64,${font.toString('base64')}`);
  expect(await page?.readResource({ kind: 'asset', reference: '../logo local.svg' }, signal()))
    .toBe(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
  expect(await page?.readResource({ kind: 'asset', reference: '../captions.vtt' }, signal()))
    .toBe(`data:text/vtt;base64,${Buffer.from(captions).toString('base64')}`);
  expect(requested).toEqual([...objects.keys()].map(path => upstreamPrefix + path));
});

test('leaves foreign URLs, session control routes and cross-document resources unread', async () => {
  const { origin, requested, read } = await openFixture((_path, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>Report</p>');
  });
  expect(await read({ url: 'https://site.test' + scope + 'index.html', ref: 'report' }, signal())).toBeUndefined();
  expect(await read({ url: `${origin}/api/chat/media/outgoing/private` }, signal())).toBeUndefined();
  const page = await read({ ref: 'report' }, signal());
  expect(page?.source).toBe('<p>Report</p>');
  const references = [
    '../another/image.png', '/__openclaw__/canvas/documents/other/image.png', 'https://site.test' + scope + 'image.png',
    'file:///C:/private/image.png', `${upstreamPrefix}${scope}image.png`, './image.png?oc_cap=secret',
    './%2E%2E/report/image.png',
  ];
  for (const reference of references) {
    expect(await page?.readResource({ kind: 'asset', reference }, signal())).toBeUndefined();
  }
  expect(requested).toEqual([upstreamPrefix + scope + 'index.html']);
});

test('keeps HTML and JavaScript out of passive assets and checks signatures for generic media', async () => {
  const { read } = await openFixture((path, response) => {
    if (path.endsWith('/script.js')) response.writeHead(200, { 'Content-Type': 'text/javascript' }).end('const count = 1');
    else if (path.endsWith('/fallback.woff2') || path.endsWith('/fallback.vtt')) {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(Buffer.alloc(48));
    } else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>Report</p>');
  });
  const page = await read({ ref: 'report' }, signal());
  expect(page?.source).toBe('<p>Report</p>');
  for (const reference of ['other.html', 'script.js', 'fallback.woff2', 'fallback.vtt']) {
    expect(await page?.readResource({ kind: 'asset', reference }, signal())).toBeUndefined();
  }
});

test.each(['redirect', 'unavailable', 'wrong MIME', 'large', 'capability'])('falls back when the native document is %s', async reason => {
  const { requested, read } = await openFixture((_path, response) => {
    if (reason === 'redirect') response.writeHead(302, { Location: scope + 'another.html' }).end();
    else if (reason === 'unavailable') response.writeHead(404).end();
    else if (reason === 'wrong MIME') response.writeHead(200, { 'Content-Type': 'text/plain' }).end('<p>Report</p>');
    else if (reason === 'large') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(Buffer.alloc(SESSION_EXPORT_HTML_PREVIEW_SOURCE_LIMIT + 1));
    }
    else response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<p>${capability}</p>`);
  });
  expect(Boolean(await read({ ref: 'report' }, signal()))).toBe(false);
  expect(requested).toEqual([upstreamPrefix + scope + 'index.html']);
});

test('an export canceled during lease renewal starts no HTTP read', async () => {
  const renewal = Promise.withResolvers<URL>();
  const { origin, requested, read } = await openFixture((_path, response) => response.end(), () => renewal.promise);
  const controller = new AbortController();
  const result = read({ ref: 'report' }, controller.signal);
  controller.abort();
  expect(await result).toBeUndefined();
  renewal.resolve(new URL(`${origin}${upstreamPrefix}${scope}index.html`));
  expect(requested).toEqual([]);
});

test('discarding the Canvas lease cancels a live stream', async () => {
  const started = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const { read, retire } = await openFixture((_path, response) => {
    response.once('close', closed.resolve);
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.write('<p>Still loading');
    started.resolve();
  });
  const result = read({ ref: 'report' }, signal());
  await started.promise;
  retire();
  expect(await result).toBeUndefined();
  await closed.promise;
});
