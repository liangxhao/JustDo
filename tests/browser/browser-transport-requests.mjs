import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    contents: "export * from './src/main/browser/authentication/browserTransportRequests.ts';\n" +
      "export { BROWSER_AUTHENTICATION_LOCAL_ENDPOINT as endpoint } from './src/main/browser/authentication/browserAuthenticationConfig.ts';\n" +
      "export { browserDiagnostics } from './src/main/browser/agent/browser-diagnostics.ts';\n" +
      "export { app, contents } from 'electron';",
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
  plugins: [{ name: 'browser-authentication-fixture', setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
    builder.onLoad({ filter: /^electron$/, namespace: 'test' }, () => ({ contents:
      "import { EventEmitter } from 'node:events'; export const app = new EventEmitter();" +
      " export const contents = new Map(); export const webContents = { fromId: id => contents.get(id) };",
    }));
  } }],
});
const { app, browserDiagnostics, contents, endpoint, isBrowserAuthenticationAuthority, installBrowserTransportRequestGuard,
  registerBrowserAuthenticationPage } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const provider = 'https://identity.invalid';
const relayPort = endpoint.port === '51234' ? 51235 : 51234;
const relay = `https://localhost:${relayPort}/`;

function fixture() {
  let beforeSendHeaders;
  const session = { webRequest: { onBeforeSendHeaders(_filter, listener) { beforeSendHeaders = listener; } } };
  app.emit('session-created', session);
  const page = { id: 42, session, isDestroyed: () => false };
  const request = (changes = {}) => new Promise(resolve => beforeSendHeaders({
    url: endpoint.href,
    method: 'POST',
    resourceType: 'xhr',
    webContentsId: page.id,
    frame: { origin: provider },
    requestHeaders: { Origin: provider },
    ...changes,
  }, resolve));
  return { page, request };
}

test('the exact managed page can send an HTTPS POST and its preflight until it retires', async () => {
  const rollback = installBrowserTransportRequestGuard(relayPort);
  try {
    const owned = fixture();
    const other = fixture();
    contents.set(owned.page.id, owned.page);
    let current = true;
    registerBrowserAuthenticationPage(owned.page, () => current);
    assert.deepEqual(await owned.request(), {});
    assert.deepEqual(await owned.request({
      webContents: owned.page, webContentsId: undefined, method: 'OPTIONS', frame: null,
      requestHeaders: { origin: provider, 'Access-Control-Request-Method': 'POST' },
    }), {});
    assert.deepEqual(await other.request({ webContents: owned.page }), { cancel: true });
    current = false;
    assert.deepEqual(await owned.request(), { cancel: true });
  } finally {
    contents.clear();
    rollback();
  }
});

test('the transport rejects mismatched requests and hides the isolated service from evidence', async () => {
  const rollback = installBrowserTransportRequestGuard(relayPort);
  try {
    const owned = fixture();
    registerBrowserAuthenticationPage(owned.page, () => true);
    const failures = [
      { webContents: { ...owned.page } },
      { webContentsId: owned.page.id + 1 },
      { resourceType: 'mainFrame' },
      { resourceType: 'subFrame' },
      { method: 'GET' },
      { method: 'OPTIONS' },
      { frame: { origin: 'https://other.invalid' } },
      { requestHeaders: { Origin: 'http://identity.invalid' } },
      { requestHeaders: { Origin: 'https://127.0.0.2' } },
      { requestHeaders: { Origin: 'https://localhost.' } },
      { requestHeaders: { Origin: 'https://site.localhost' } },
      { requestHeaders: { Origin: 'https://[::ffff:7f00:1]' } },
      { requestHeaders: { Origin: provider, origin: 'null' } },
      { url: endpoint.href + '?unexpected=1' },
      { url: new URL(endpoint.pathname + '-another-path', endpoint).href },
      { url: relay },
      { url: `https://127.0.0.1:${relayPort}/` },
    ];
    for (const change of failures) assert.deepEqual(await owned.request({ webContents: owned.page, ...change }), { cancel: true });
    const regularUrl = 'https://business.invalid/portal';
    assert.deepEqual(await owned.request({ url: regularUrl }), {});
    assert.equal(isBrowserAuthenticationAuthority(regularUrl), false);
    assert.equal(isBrowserAuthenticationAuthority(endpoint.href), true);
    assert.equal(isBrowserAuthenticationAuthority(relay), true);
    rollback();
    assert.deepEqual(await owned.request(), {});
    assert.equal(isBrowserAuthenticationAuthority(relay), false);
    assert.equal(app.listenerCount('session-created'), 0);
  } finally { rollback(); }
});

test('assistant browser diagnostics omit the service and retain normal requests', () => {
  const rollback = installBrowserTransportRequestGuard(relayPort);
  try {
    const page = new EventEmitter();
    const diagnostics = browserDiagnostics();
    diagnostics.bind(page);
    const regularUrl = 'https://business.invalid/portal';
    diagnostics.begin(page, { id: 1, method: 'POST', url: endpoint.href, resourceType: 'xhr' });
    diagnostics.finish({ id: 1, url: endpoint.href, statusCode: 200 });
    diagnostics.begin(page, { id: 2, method: 'GET', url: regularUrl, resourceType: 'xhr' });
    diagnostics.finish({ id: 2, url: regularUrl, statusCode: 200 });
    assert.deepEqual(diagnostics.read(page, 'requests', 10), [
      { method: 'GET', url: regularUrl, resourceType: 'xhr', status: 200 },
    ]);
  } finally { rollback(); }
});

test('a configured service cannot be reached directly when the relay could not start', async () => {
  const rollback = installBrowserTransportRequestGuard();
  try {
    const owned = fixture();
    registerBrowserAuthenticationPage(owned.page, () => true);
    assert.deepEqual(await owned.request({ webContents: owned.page }), { cancel: true });
    assert.deepEqual(await owned.request({ url: 'https://business.invalid/portal' }), {});
    assert.deepEqual(await owned.request({ url: relay }), {});
  } finally { rollback(); }
});
