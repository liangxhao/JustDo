import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';

import { app, BrowserWindow } from 'electron';

import { acquireBrowserDebugger } from '../../src/main/browser/agent/browser-debugger.js';
import { createBrowserDialogs } from '../../src/main/browser/agent/browser-dialog.js';
import { createBrowserEmulation } from '../../src/main/browser/agent/browser-emulation.js';

async function verify() {
  await app.whenReady();
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><button id="fixture">Test</button>',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, disableDialogs: true } });
  const unrelated = new BrowserWindow({ show: false, webPreferences: { sandbox: true, disableDialogs: true } });
  const page = win.webContents;
  const dialogs = createBrowserDialogs();
  const emulation = createBrowserEmulation();
  try {
    await page.loadURL(url);
    await unrelated.webContents.loadURL(url);
    const context = { page, current: () => !page.isDestroyed() };
    const arm = await dialogs.respond(context, { accept: true, promptText: 'approved text' });
    assert.equal(arm.armed, true);
    assert.equal(page.debugger.isAttached(), false);
    assert.equal(await page.executeJavaScript('try { window.confirm("outside the approved action") } catch { false }', true), false);
    const confirmed = await dialogs.around(context, () => page.executeJavaScriptInIsolatedWorld(1002, [{ code: 'window.prompt("Fixture prompt", "default")' }], true));
    assert.equal(confirmed, 'approved text');
    assert.equal(dialogs.pending(page), undefined);
    assert.equal(page.debugger.isAttached(), false);

    const confirmation = await dialogs.around(context, () => page.executeJavaScript('globalThis.choice = window.confirm("Delete fixture?")', true));
    assert.ok(confirmation && typeof confirmation === 'object' && confirmation.blockedByDialog);
    const pending = confirmation.browserState.dialogs.pending[0];
    assert.equal(pending.type, 'confirm');
    assert.equal(pending.message, 'Delete fixture?');
    assert.equal(dialogs.pending(unrelated.webContents), undefined);
    await assert.rejects(dialogs.respond(context, { dialogId: 'old approval', accept: true }), {
      code: 'BROWSER_NOT_DISPATCHED',
    });
    await assert.rejects(dialogs.respond(context, { accept: true }), { code: 'BROWSER_NOT_DISPATCHED' });
    const answer = await dialogs.respond(context, { dialogId: pending.id, accept: true });
    assert.equal(answer.dialogId, pending.id);
    assert.equal(await page.executeJavaScript('globalThis.choice'), true);
    assert.equal(dialogs.pending(page), undefined);

    const controller = new AbortController();
    const blocked = await dialogs.around({ ...context, signal: controller.signal },
      () => page.executeJavaScript('globalThis.abortedChoice = window.confirm("Pending on abort")', true));
    assert.ok(blocked && typeof blocked === 'object' && blocked.blockedByDialog);
    controller.abort();
    assert.equal(await page.executeJavaScript('globalThis.abortedChoice'), false);
    assert.equal(dialogs.pending(page), undefined);

    const baseline = await page.executeJavaScript('[Intl.DateTimeFormat().resolvedOptions().timeZone, matchMedia("(prefers-color-scheme: dark)").matches]');
    const timezoneId = baseline[0] === 'America/New_York' ? 'Asia/Tokyo' : 'America/New_York';
    const colorScheme = baseline[1] ? 'light' : 'dark';
    const applied = await emulation.apply(context, { timezoneId, colorScheme, locale: 'fr-FR', device: 'Pixel 7' });
    assert.deepEqual(applied.applied, ['device', 'colorScheme', 'timezoneId', 'locale']);
    const readMode = () => page.executeJavaScript(
      '[Intl.DateTimeFormat().resolvedOptions().timeZone, matchMedia("(prefers-color-scheme: dark)").matches, navigator.userAgent]',
    );
    const changed = await readMode();
    assert.equal(changed[0], timezoneId);
    assert.equal(changed[1], colorScheme === 'dark');
    assert.match(changed[2], /Pixel 7/);

    const borrower = acquireBrowserDebugger(page);
    await borrower.session.sendCommand('Page.getLayoutMetrics');
    borrower.release();
    assert.deepEqual(await readMode(), changed);
    const combined = await dialogs.around(context, () => page.executeJavaScript('globalThis.emulatedChoice = window.confirm("Continue emulating?")', true));
    assert.ok(combined && typeof combined === 'object' && combined.blockedByDialog);
    await dialogs.respond(context, { dialogId: combined.browserState.dialogs.pending[0].id, accept: true });
    assert.deepEqual(await readMode(), changed);
    await page.loadURL(url + '/next');
    assert.deepEqual(await readMode(), changed);

    await emulation.dispose();
    assert.equal(page.debugger.isAttached(), false);
    assert.deepEqual((await readMode()).slice(0, 2), baseline);

    const readViewport = () => page.executeJavaScript('[innerWidth, innerHeight, devicePixelRatio]');
    const originalViewport = await readViewport();
    await assert.rejects(emulation.apply(context, { viewport: { width: 8193, height: 380 } }), {
      code: 'BROWSER_NOT_DISPATCHED',
    });
    assert.deepEqual(await readViewport(), originalViewport);
    assert.deepEqual(await emulation.apply(context, { viewport: { width: 641, height: 379 } }), {
      ok: true, applied: ['viewport'],
    });
    assert.deepEqual(await readViewport(), [641, 379, 1]);
    await page.loadURL(url + '/resized');
    assert.deepEqual(await readViewport(), [641, 379, 1]);
    await emulation.dispose();
    assert.deepEqual(await readViewport(), originalViewport);
    assert.equal(page.debugger.isAttached(), false);
  } finally {
    await dialogs.dispose();
    await emulation.dispose();
    win.destroy();
    unrelated.destroy();
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

app.on('window-all-closed', () => {});
void verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
