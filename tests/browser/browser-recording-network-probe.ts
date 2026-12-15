import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

import { app, BaseWindow, session, WebContentsView } from 'electron';

import { exchanges } from '../../src/main/browser/recording/browser-evidence.js';

async function fixture(listener: RequestListener) {
  const server = createServer(listener).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { server, origin: 'http://127.0.0.1:' + address.port };
}

async function run() {
  let releaseRequest: (() => void) | undefined;
  let notifyRequest: (() => void) | undefined;
  const delayedStarted = new Promise<void>(resolve => { notifyRequest = resolve; });
  const site = await fixture((req, res) => {
    if (req.url === '/submit') {
      assert.equal(req.method, 'POST');
      res.writeHead(303, { Location: '/complete' }).end();
    } else if (req.url === '/unavailable') {
      res.writeHead(503, { 'Content-Type': 'text/html' }).end('Offline');
    } else if (req.url === '/delayed') {
      releaseRequest = () => { res.end('Delayed response'); };
      notifyRequest?.();
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Recording fixture</title>');
    }
  });
  const api = await fixture((_req, res) => {
    res.writeHead(200, { 'Access-Control-Allow-Origin': site.origin }).end('API response');
  });
  const host = new BaseWindow({ show: false });
  const storage = session.fromPartition('recording-network');
  const view = new WebContentsView({ webPreferences: { session: storage, sandbox: true } });
  const background = new WebContentsView({ webPreferences: { session: storage, sandbox: true } });
  host.contentView.addChildView(view);
  host.contentView.addChildView(background);
  const web = view.webContents;
  let current: Electron.WebContents | undefined = web;
  let sequence = 0;
  const observer = exchanges(() => current, () => {}, () => ++sequence);
  storage.webRequest.onBeforeRequest((details, callback) => {
    observer.begin(details, 42);
    callback({ cancel: false });
  });
  storage.webRequest.onCompleted(details => observer.finish(details));
  storage.webRequest.onBeforeRedirect(details => observer.finish(details));
  storage.webRequest.onErrorOccurred(details => observer.finish(details));
  web.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) observer.navigate(web);
  });
  const fetch = (page: Electron.WebContents, url: string) =>
    page.executeJavaScript('fetch(' + JSON.stringify(url) + ').then(response => response.text())');

  try {
    await web.loadURL(site.origin);
    await background.webContents.loadURL(site.origin);
    await fetch(background.webContents, site.origin + '/background-only');
    assert.equal(observer.rows.length, 0);

    await web.executeJavaScript(`new Promise(resolve => {
      const iframe = document.createElement('iframe');
      iframe.src = '/child';
      iframe.onload = () => iframe.contentWindow.fetch('/iframe-only').then(response => response.text()).then(resolve);
      document.body.append(iframe);
    })`);
    assert.equal(observer.rows.length, 0);

    await fetch(web, api.origin + '/api/users/alice/orders?token=fixture-query-value#fixture-fragment');
    await web.executeJavaScript(`fetch('/api/session/fixture-secret', {
      method: 'POST', headers: { 'X-Local-Marker': 'fixture-header-value' }, body: 'fixture-request-value',
    }).then(response => response.text())`);
    await web.loadURL(site.origin + '/unavailable');
    await web.executeJavaScript(`(() => {
      const form = document.createElement('form');
      form.method = 'POST'; form.action = '/submit';
      document.body.append(form); form.submit();
    })()`);
    const deadline = Date.now() + 5000;
    while (!web.getURL().endsWith('/complete') && Date.now() < deadline) await delay(25);
    assert.ok(web.getURL().endsWith('/complete'));
    assert.deepEqual(observer.rows.map(row => [row.resource, row.address, row.method, row.status, row.outcome]), [
      ['api', api.origin + '/api/users/…/orders', 'GET', 200, 'complete'],
      ['api', site.origin + '/api/…', 'POST', 200, 'complete'],
      ['document', site.origin + '/unavailable', 'GET', 503, 'complete'],
      ['document', site.origin + '/submit', 'POST', 303, 'redirected'],
    ]);
    assert.equal(observer.rows[0].crossOrigin, true);
    assert.ok(observer.rows.every(row => row.step === 42 && row.milliseconds >= 0));
    assert.doesNotMatch(JSON.stringify(observer.rows), /alice|fixture-query-value|fixture-fragment|fixture-secret|fixture-header-value|fixture-request-value/);

    const delayed = fetch(web, site.origin + '/delayed');
    await delayedStarted;
    observer.reset();
    releaseRequest?.();
    await delayed;
    assert.equal(observer.rows.length, 4);

    current = undefined;
    await fetch(web, site.origin + '/hidden');
    assert.equal(observer.rows.length, 4);
  } finally {
    for (const server of [site.server, api.server]) {
      server.close();
      server.closeAllConnections();
    }
    web.close();
    background.webContents.close();
    host.destroy();
  }
}

void app.whenReady().then(run).then(() => app.exit(0), (error: unknown) => {
  console.error(error);
  app.exit(1);
});
