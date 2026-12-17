import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, BrowserWindow, WebContentsView } from 'electron';

import { connectBrowser } from '../../src/main/browser/browser.js';
import { BrowserChannel, type BrowserState } from '../../src/shared/browser/browser.js';
import { BrowserOption, BrowserOptionChannel } from '../../src/shared/browser/browser-options.js';
import { verifyPdfPage } from './browser-pdf.js';

async function verify() {
  await app.whenReady();
  const owner = new BrowserWindow({ show: false, opacity: 0, skipTaskbar: true });
  let pdf: Buffer | undefined;
  const server = createServer((request, response) => {
    if (request.url === '/preview' && pdf) {
      response.writeHead(200, { 'Content-Type': 'application/pdf' }).end(pdf);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Inspector fixture</title>');
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const handlers = new Map<string, (value: unknown, extra: unknown) => unknown>();
    const browserDirectory = resolve(app.getPath('userData'), 'browser');
    const browser = connectBrowser(owner, (channel, handler) => { handlers.set(channel, handler); },
      browserDirectory, true, () => 'en', () => 4, async () => undefined, () => {});
    browser.sync('inspector-fixture');
    await browser.profile().setProxy({ mode: 'direct' });
    const url = 'http://127.0.0.1:' + address.port;
    const id = await handlers.get(BrowserChannel.Open)?.(url, undefined);
    assert.ok(id);
    const view = owner.contentView.children.find(child => child instanceof WebContentsView) as WebContentsView | undefined;
    assert.ok(view);
    const page = view.webContents;
    const loaded = once(page, 'did-finish-load');
    const snapshot = () => handlers.get(BrowserChannel.State)?.(undefined, undefined) as BrowserState;
    handlers.get(BrowserChannel.Layout)?.(id, { revision: snapshot().viewportRevision, bounds: { x: 0, y: 0, width: 320, height: 300 } });
    await loaded;
    owner.showInactive();

    pdf = await page.printToPDF({});
    assert.equal(handlers.get(BrowserChannel.Navigate)?.(url + '/preview', id), true);
    await once(page, 'did-finish-load');
    await verifyPdfPage(page);
    const options = handlers.get(BrowserOptionChannel.Command);
    const print = page.print;
    let printRequests = 0;
    page.print = (_options, callback) => { printRequests++; callback?.(true, ''); };
    const printActive = async () => {
      const state = snapshot();
      return options?.({ type: BrowserOption.Print, tabId: id, url: state.url, revision: state.documentRevision }, undefined);
    };
    assert.deepEqual(await printActive(), { ok: true, printFromPdfToolbar: true });
    assert.equal(printRequests, 0);
    const normalLoaded = once(page, 'did-stop-loading');
    assert.equal(handlers.get(BrowserChannel.Navigate)?.(url, id), true);
    await normalLoaded;
    assert.deepEqual(await printActive(), { ok: true });
    assert.equal(printRequests, 1);
    page.print = print;

    const opened = once(page, 'devtools-opened');
    page.openDevTools({ mode: 'detach', activate: false });
    await opened;
    const inspector = page.devToolsWebContents;
    assert.ok(inspector);
    assert.equal(inspector.getType(), 'remote');
    assert.equal(inspector.session, browser.profile());
    assert.match(inspector.getURL(), /^devtools:\/\/devtools\/bundled\//);
    assert.ok(await inspector.executeJavaScript('document.body.innerText.trim()'));

    page.closeDevTools();
    await assert.rejects(page.loadURL('devtools://devtools/bundled/devtools_app.html'), /ERR_BLOCKED_BY_CLIENT/);
    await assert.rejects(page.loadURL('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'), /ERR_BLOCKED_BY_CLIENT/);

    const project = resolve(browserDirectory, 'local workspace');
    mkdirSync(resolve(project, 'sub'), { recursive: true });
    const file = resolve(project, 'sub', 'app #100%.html');
    writeFileSync(resolve(project, 'asset.js'), 'document.getElementById("content").textContent = "native asset";');
    writeFileSync(file, '<meta charset="utf-8"><title>Local workspace page</title><p id="content"></p><script src="../asset.js"></script>');
    const local = pathToFileURL(file);
    await assert.rejects(page.loadURL(local.href), /ERR_BLOCKED_BY_CLIENT/);
    local.search = '?mode=local';
    local.hash = '#ready';
    assert.equal(handlers.get(BrowserChannel.Navigate)?.(local.href, id), true);
    await once(page, 'did-finish-load');
    assert.equal(await page.executeJavaScript('document.getElementById("content").textContent'), 'native asset');
    assert.equal(page.getURL(), local.href);
    assert.equal(await page.executeJavaScript('typeof require'), 'undefined');
  } finally {
    server.closeAllConnections();
    server.close();
    owner.destroy();
  }
}

void verify().then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
