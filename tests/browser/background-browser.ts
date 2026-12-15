import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { app, BrowserWindow, session } from 'electron';

import { createBackgroundBrowser } from '../../src/main/browser/agent/background-browser.js';
import { createBrowserWorkspaceFiles } from '../../src/main/browser/agent/browser-workspace-files.js';

async function verify() {
  await app.whenReady();
  const hits = new Set<string>();
  const server = createServer((req, res) => {
    hits.add(req.url ?? '');
    if (req.url === '/asset') { res.writeHead(200).end('test asset'); return; }
    if (req.url === '/download') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename=fixture.txt' }).end('test');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<body><h1>' + (req.url === '/one' ? 'First task fixture' : 'Second task fixture') + '</h1>' +
      '<p>' + (req.headers.cookie?.includes('profile=shared') ? 'Shares the browser profile' : 'Missing browser profile') + '</p>' +
      '<button onclick="this.textContent=\'Clicked fixture\'">Click fixture</button>' +
      '<button onclick="if (confirm(\'Confirm the fixture\')) this.textContent=\'Confirmed fixture\'">Open confirmation</button>' +
      '<a id="download" href="/download">Download fixture</a>' +
      '<img src="/asset"><script>window.open("/blocked-popup")</script>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address();
  assert.ok(port && typeof port !== 'string');
  const url = 'http://127.0.0.1:' + port.port;
  const profile = session.fromPartition('background-probe');
  profile.setPermissionRequestHandler((_web, _permission, respond) => respond(false));
  profile.setPermissionCheckHandler(() => false);
  await profile.cookies.set({ url, name: 'profile', value: 'shared' });
  const unrelated = new BrowserWindow({ show: false, webPreferences: { session: profile, sandbox: true } });
  const workspace = app.getPath('userData');
  const driver = createBackgroundBrowser({ profile: () => profile, language: () => 'en', maxTabs: () => 1,
    workspaceFor: (_job, current) => createBrowserWorkspaceFiles({ workspace, current, canWrite: true }),
  });
  profile.webRequest.onBeforeRequest((details, proceed) => { driver.requestStarted(details); proceed({}); });
  profile.webRequest.onCompleted(driver.requestFinished);
  profile.webRequest.onErrorOccurred(driver.requestFinished);
  try {
    const prepare = (input: object, runId: string, sessionId = 'session') =>
      driver.prepare(input, { runId, sessionId, kind: 'browser', step: 'prepare', deviceJob: 'device', callId: 'call', input });
    async function execute(input: object, runId: string) {
      return driver.execute((await prepare(input, runId)).id);
    }
    async function json(input: object, runId: string) {
      const result = await execute(input, runId);
      assert.equal(typeof result, 'string');
      return JSON.parse(result as string);
    }
    await assert.rejects(prepare({ action: 'open', url: 'file:///private' }, 'first'), { code: 'BROWSER_UNSUPPORTED_ACTION' });
    const open = await prepare({ action: 'open', url: url + '/one' }, 'first');
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    assert.equal(hits.size, 0);
    assert.deepEqual(driver.tabStatus('first'), { tabCount: 0, running: false });
    const opened = await driver.execute(open.id);
    assert.equal(typeof opened, 'string');
    const first = JSON.parse(opened as string);
    assert.equal(first.ready, true);
    assert.equal(first.url, url + '/one');
    assert.deepEqual(driver.tabStatus('first'), { tabCount: 1, running: true });
    assert.equal(hits.has('/blocked-popup'), false);
    await assert.rejects(driver.execute(open.id), { code: 'BROWSER_NOT_DISPATCHED' });
    await assert.rejects(prepare({ action: 'tabs' }, 'first', 'another-session'), { code: 'BROWSER_NOT_DISPATCHED' });

    const owned = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === first.url);
    assert.ok(owned);
    assert.equal(owned.isVisible(), false);
    const download = once(profile, 'will-download');
    owned.webContents.downloadURL(url + '/download');
    assert.equal((await download)[0].defaultPrevented, true);
    const observed = await json({ action: 'snapshot' }, 'first');
    assert.match(observed.text, /First task fixture/);
    assert.match(observed.text, /Shares the browser profile/);
    const button = observed.controls.find((control: { label: string }) => control.label === 'Click fixture');
    assert.ok(button);
    await execute({ action: 'click', ref: button.ref }, 'first');
    assert.match((await json({ action: 'text' }, 'first')).text, /Clicked fixture/);
    assert.ok((await json({ action: 'requests' }, 'first')).requests.some((request: { url: string }) => request.url === url + '/asset'));
    await assert.rejects(execute({ action: 'open', url: url + '/one' }, 'first'), { code: 'BROWSER_NOT_DISPATCHED' });

    const control = (await json({ action: 'snapshot' }, 'first')).controls.find(
      (entry: { label: string }) => entry.label === 'Download fixture',
    );
    assert.ok(control);
    const staleDownload = await prepare({ action: 'download', ref: control.ref, path: 'changed.txt' }, 'first');
    assert.ok(staleDownload.content.includes(url + '/download'));
    await owned.webContents.executeJavaScript('document.querySelector("#download").href = "/other-download"');
    await assert.rejects(driver.execute(staleDownload.id), { code: 'BROWSER_NOT_DISPATCHED' });
    assert.equal(hits.has('/other-download'), false);
    assert.equal(existsSync(join(workspace, 'changed.txt')), false);
    await owned.webContents.executeJavaScript('document.querySelector("#download").href = "/download"');
    const saved = await json({ action: 'download', ref: control.ref, path: 'fixture.txt' }, 'first');
    assert.equal(saved.state, 'completed');
    assert.equal(readFileSync(join(workspace, 'fixture.txt'), 'utf8'), 'test');
    assert.equal(owned.webContents.getURL(), first.url);

    const resize = await prepare({ action: 'resize', width: 641, height: 379 }, 'first');
    assert.match(resize.content, /641 × 379/);
    await driver.execute(resize.id);
    assert.deepEqual(await owned.webContents.executeJavaScript('[innerWidth, innerHeight]'), [641, 379]);

    const dialogTrigger = (await json({ action: 'snapshot' }, 'first')).controls.find(
      (control: { label: string }) => control.label === 'Open confirmation',
    );
    assert.ok(dialogTrigger);
    const blocked = await json({ action: 'click', ref: dialogTrigger.ref }, 'first');
    assert.equal(blocked.blockedByDialog, true);
    const pending = blocked.browserState.dialogs.pending[0];
    assert.equal(pending.message, 'Confirm the fixture');
    await assert.rejects(prepare({ action: 'snapshot' }, 'first'), { code: 'BROWSER_DIALOG_PENDING' });
    await assert.rejects(prepare({ action: 'dialog', dialogId: 'stale', accept: true }, 'first'), { code: 'BROWSER_NOT_DISPATCHED' });
    const response = await prepare({ action: 'dialog', dialogId: pending.id, accept: true }, 'first');
    assert.match(response.content, /Confirm the fixture/);
    await driver.execute(response.id);
    assert.match((await json({ action: 'text' }, 'first')).text, /Confirmed fixture/);

    const stale = await prepare({ action: 'snapshot' }, 'first');
    await owned.webContents.loadURL(first.url);
    await assert.rejects(driver.execute(stale.id), { code: 'BROWSER_NOT_DISPATCHED' });

    const second = await json({ action: 'open', url: url + '/two' }, 'second');
    assert.equal(second.ready, true);
    assert.deepEqual((await json({ action: 'tabs' }, 'second')).tabs.map((tab: { targetId: string }) => tab.targetId), [second.targetId]);
    await assert.rejects(prepare({ action: 'snapshot', targetId: first.targetId }, 'second'), { code: 'BROWSER_NOT_DISPATCHED' });
    driver.finishRun('first');
    assert.equal(owned.isDestroyed(), true);
    assert.equal(unrelated.isDestroyed(), false);
    assert.deepEqual(driver.tabStatus('first'), { tabCount: 0, running: false });
    const screenshot = await execute({ action: 'screenshot' }, 'second');
    assert.ok(typeof screenshot !== 'string');
    assert.match(screenshot.image?.data ?? '', /^iVBORw0KGgo/);
    driver.invalidate();
    assert.deepEqual(BrowserWindow.getAllWindows(), [unrelated]);
  } finally {
    driver.dispose();
    unrelated.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

app.on('window-all-closed', () => {});
void verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
