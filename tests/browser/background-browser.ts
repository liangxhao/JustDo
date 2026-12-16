import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { app, BrowserWindow, nativeImage } from 'electron';

import { createBackgroundBrowser } from '../../src/main/browser/agent/background-browser.js';
import { createBrowserWorkspaceFiles } from '../../src/main/browser/agent/browser-workspace-files.js';
import { connectBrowserOptions } from '../../src/main/browser/browser-options.js';
import { browserProfile } from '../../src/main/browser/browser-profile.js';
import { BrowserClearCategory, BrowserOption, BrowserOptionChannel } from '../../src/shared/browser/browser-options.js';
import { verifyPdfPage } from './browser-pdf.js';

async function verify() {
  await app.whenReady();
  const hits = new Set<string>();
  let pdf: Buffer | undefined;
  const server = createServer((req, res) => {
    hits.add(req.url ?? '');
    if (req.url === '/preview' && pdf) {
      res.writeHead(200, { 'Content-Type': 'application/pdf' }).end(pdf);
      return;
    }
    if (req.url === '/asset') { res.writeHead(200).end('test asset'); return; }
    if (req.url === '/download') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename=fixture.txt' }).end('test');
      return;
    }
    if (req.url === '/evidence-frame') {
      res.end('<title>Frame fixture</title><button onclick="this.textContent=\'Frame clicked\'">Frame control</button>' +
        '<table id="frame-report"><caption>Stock report</caption><thead><tr><th colspan="2">Warehouse</th></tr></thead><tbody>' +
        '<tr><th scope="row">Widget</th><td>12<span hidden>hidden fixture</span><input hidden value="input fixture"></td></tr>' +
        '<tr hidden><td>hidden row fixture</td></tr><tr><th scope="row">Gadget</th><td>32</td></tr></tbody></table>');
      return;
    }
    if (req.url === '/pending-asset') {
      setTimeout(() => res.end('ready'), 450);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<body><h1>' + (req.url === '/one' ? 'First task fixture' : 'Second task fixture') + '</h1>' +
      '<p>' + (req.headers.cookie?.includes('profile=shared') ? 'Shares the browser profile' : 'Missing browser profile') + '</p>' +
      '<button onclick="this.textContent=\'Clicked fixture\'">Click fixture</button>' +
      '<button onclick="if (confirm(\'Confirm the fixture\')) this.textContent=\'Confirmed fixture\'">Open confirmation</button>' +
      '<a id="download" href="/download">Download fixture</a>' +
      '<button onclick="const link=document.createElement(\'a\');link.href=window.URL.createObjectURL(new Blob([\'export\'],{type:\'text/plain\'}));' +
      'link.download=\'fixture-export.txt\';document.body.append(link);link.click()">Export fixture</button>' +
      '<input id="picker" type="file" hidden onchange="document.querySelector(\'#picked\').textContent=this.files[0]?.name">' +
      '<button onclick="document.querySelector(\'#picker\').click()">Choose fixture file</button><span id="picked"></span>' +
      '<div id="shadow-evidence"></div><iframe id="task-frame" src="/evidence-frame"></iframe>' +
      '<img src="/asset">' + (req.url === '/two' ? '<div style="height:1600px">Below the viewport</div>' : '') +
      '<script>document.querySelector("#shadow-evidence").attachShadow({mode:"open"}).innerHTML=' +
      '\'<button onclick="this.textContent=&quot;Shadow clicked&quot;">Shadow control</button>\';window.open("/blocked-popup")</script>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address();
  assert.ok(port && typeof port !== 'string');
  const url = 'http://127.0.0.1:' + port.port;
  const profile = browserProfile(app.getPath('userData'));
  profile.setPermissionRequestHandler((_web, _permission, respond) => respond(false));
  profile.setPermissionCheckHandler(() => false);
  await profile.cookies.set({ url, name: 'profile', value: 'shared' });
  const unrelated = new BrowserWindow({ show: false, webPreferences: { session: profile, sandbox: true } });
  unrelated.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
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

    const exportControl = (await json({ action: 'snapshot' }, 'first')).controls.find(
      (control: { label: string }) => control.label === 'Export fixture',
    );
    assert.ok(exportControl);
    const implicitDownload = await prepare({ action: 'click', ref: exportControl.ref }, 'first');
    assert.match(implicitDownload.content, /browser-artifacts/);
    const downloadAction = await driver.execute(implicitDownload.id);
    assert.ok(typeof downloadAction === 'string');
    const implicitReceipt = JSON.parse(downloadAction).downloads[0];
    assert.equal(implicitReceipt.state, 'completed');
    assert.equal(implicitReceipt.suggestedFilename, 'fixture-export.txt');
    assert.equal(readFileSync(join(workspace, implicitReceipt.path), 'utf8'), 'export');

    const uploadButton = (await json({ action: 'snapshot' }, 'first')).controls.find(
      (control: { label: string }) => control.label === 'Choose fixture file',
    );
    assert.ok(uploadButton);
    const chooser = await json({ action: 'click', ref: uploadButton.ref }, 'first');
    assert.equal(chooser.blockedByFileChooser, true);
    assert.equal(chooser.fileChooser.mode, 'selectSingle');
    assert.equal((await json({ action: 'snapshot' }, 'first')).fileChooser.id, chooser.fileChooser.id);
    assert.equal(await owned.webContents.executeJavaScript('document.querySelector("#picker").files.length'), 0);
    await assert.rejects(prepare({ action: 'clickCoords', x: 1, y: 1 }, 'first'), { code: 'BROWSER_FILE_CHOOSER_PENDING' });
    const upload = await prepare({ action: 'upload', paths: ['fixture.txt'] }, 'first');
    assert.match(upload.content, /fixture\.txt/);
    const uploaded = await driver.execute(upload.id);
    assert.ok(typeof uploaded === 'string' && JSON.parse(uploaded).completed);
    assert.equal(await owned.webContents.executeJavaScript('document.querySelector("#picked").textContent'), 'fixture.txt');
    assert.equal((await json({ action: 'snapshot' }, 'first')).fileChooser, undefined);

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

    const shadow = await json({ action: 'snapshot', query: 'Shadow control', interactive: true }, 'first');
    assert.equal(shadow.text, '');
    const shadowButton = shadow.controls.find((entry: { label: string }) => entry.label === 'Shadow control');
    assert.ok(shadowButton);
    await execute({ action: 'click', ref: shadowButton.ref }, 'first');
    assert.match((await json({ action: 'text' }, 'first')).text, /Shadow clicked/);
    const frameSnapshot = await json({ action: 'snapshot', frame: 'iframe[id=task-frame]', interactive: true, limit: 2 }, 'first');
    const frameButton = frameSnapshot.controls.find((entry: { label: string }) => entry.label === 'Frame control');
    assert.ok(frameButton);
    assert.equal(frameButton.frame, url + '/evidence-frame');
    assert.equal((await json({ action: 'text', ref: frameButton.ref }, 'first')).text, 'Frame control');
    const tableRequest = { action: 'table', frame: '#task-frame', selector: 'table#frame-report', limit: 2 };
    const tableProposal = await prepare(tableRequest, 'first');
    assert.doesNotMatch(tableProposal.content, /Warehouse|Widget|Stock report/);
    const tableResult = await driver.execute(tableProposal.id);
    assert.equal(typeof tableResult, 'string');
    assert.deepEqual(JSON.parse(tableResult as string), { origin: url, tables: [{ caption: 'Stock report', rows: [
      [{ text: 'Warehouse', header: 'column', colSpan: 2 }],
      [{ text: 'Widget', header: 'row' }, { text: '12' }],
    ] }], truncated: true });
    await assert.rejects(prepare({ ...tableRequest, selector: '[data-private] table' }, 'first'), { code: 'BROWSER_UNSUPPORTED_ACTION' });
    await execute({ action: 'click', ref: frameButton.ref }, 'first');
    assert.match((await json({ action: 'text', frame: '#task-frame' }, 'first')).text, /Frame clicked/);
    const staleTable = await prepare(tableRequest, 'first');
    await owned.webContents.executeJavaScript(`new Promise(resolve => {
      const frame = document.querySelector('#task-frame');
      frame.addEventListener('load', resolve, { once: true });
      frame.contentWindow.location.reload();
    })`);
    await assert.rejects(driver.execute(staleTable.id), { code: 'BROWSER_NOT_DISPATCHED' });

    const condition = await prepare({ action: 'wait', url: '#task-ready', text: 'Workspace ready',
      selector: '[data-ready=true]', loadState: 'load', timeoutMs: 1600 }, 'first');
    const [waited] = await Promise.all([driver.execute(condition.id), owned.webContents.executeJavaScript(`
      new Promise(resolve => setTimeout(() => {
        history.pushState({}, '', '#task-ready');
        const result = document.createElement('div');
        result.dataset.ready = 'true';
        result.textContent = 'Workspace ready';
        document.body.prepend(result);
        resolve();
      }, 180))`)]);
    assert.ok(typeof waited === 'string' && JSON.parse(waited).matched);

    await owned.webContents.executeJavaScript('void fetch("/pending-asset")');
    const startedWaiting = Date.now();
    const idle = await json({ action: 'wait', loadState: 'networkidle', text: 'Workspace ready', timeoutMs: 2000 }, 'first');
    assert.equal(idle.matched, true);
    assert.ok(Date.now() - startedWaiting >= 750, 'network idle requires the active request to finish before the quiet period');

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
    const entirePage = await prepare({ action: 'screenshot', fullPage: true }, 'second');
    assert.match(entirePage.content, /entire web page/i);
    const fullScreenshot = await driver.execute(entirePage.id);
    assert.ok(typeof fullScreenshot !== 'string' && fullScreenshot.image && screenshot.image);
    assert.equal(JSON.parse(fullScreenshot.text).fullPage, true);
    const viewportSize = nativeImage.createFromBuffer(Buffer.from(screenshot.image.data, 'base64')).getSize();
    const fullSize = nativeImage.createFromBuffer(Buffer.from(fullScreenshot.image.data, 'base64')).getSize();
    assert.ok(fullSize.height > viewportSize.height && fullSize.height <= 4096);

    await unrelated.loadURL(url + '/clear-options');
    const handlers = new Map<string, (input: unknown) => unknown>();
    const independentClears: string[] = [];
    const optionTarget = { id: 'foreground', web: unrelated.webContents, document: 'clear-options', revision: 1, visible: false };
    connectBrowserOptions({
      win: unrelated, browserSession: profile, language: () => 'en', current: () => optionTarget,
      listen: (channel, callback) => { handlers.set(channel, callback); },
      clearHistory: () => { independentClears.push('history'); },
      clearDownloads: () => { independentClears.push('downloads'); },
      clearPasswords: () => { independentClears.push('passwords'); },
    });
    const clear = (categories: BrowserClearCategory[]) => handlers.get(BrowserOptionChannel.Command)?.({
      tabId: optionTarget.id, type: BrowserOption.ClearData, revision: optionTarget.revision,
      url: unrelated.webContents.getURL(), categories,
    });
    const storage = [BrowserClearCategory.Cache, BrowserClearCategory.SiteData];
    assert.deepEqual(await clear([...storage, BrowserClearCategory.History, BrowserClearCategory.Downloads, BrowserClearCategory.Passwords]),
      { ok: false, failedCategories: storage });
    assert.deepEqual(independentClears, ['history', 'downloads', 'passwords']);
    assert.equal((await profile.cookies.get({ url, name: 'profile' }))[0]?.value, 'shared');

    const secondWindow = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === second.url);
    assert.ok(secondWindow);
    const secondDestroyed = once(secondWindow.webContents, 'destroyed');
    driver.invalidate();
    await secondDestroyed;
    assert.deepEqual(BrowserWindow.getAllWindows(), [unrelated]);
    let reportClearEntered!: () => void;
    let releaseClear!: () => void;
    const clearEntered = new Promise<void>(resolve => { reportClearEntered = resolve; });
    const continueClear = new Promise<void>(resolve => { releaseClear = resolve; });
    const nativeClear = profile.clearStorageData;
    profile.clearStorageData = async options => {
      reportClearEntered();
      await continueClear;
      await nativeClear.call(profile, options);
    };
    const clearing = clear(storage);
    try {
      assert.equal(await Promise.race([clearEntered.then(() => 'clearing'), Promise.resolve(clearing)]), 'clearing');
      await assert.rejects(json({ action: 'open', url: url + '/one' }, 'during-clear'), { code: 'BROWSER_NOT_DISPATCHED' });
      assert.deepEqual(driver.tabStatus('during-clear'), { tabCount: 0, running: false });
    } finally {
      releaseClear();
      profile.clearStorageData = nativeClear;
    }
    assert.deepEqual(await clearing, { ok: true });
    assert.deepEqual(await profile.cookies.get({ url, name: 'profile' }), []);

    await unrelated.loadURL(url + '/pdf-source');
    pdf = await unrelated.webContents.printToPDF({});
    const preview = await json({ action: 'open', url: url + '/preview' }, 'preview');
    assert.equal(preview.ready, true);
    const pdfWindow = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === preview.url);
    assert.ok(pdfWindow);
    await verifyPdfPage(pdfWindow.webContents);
  } finally {
    driver.dispose();
    unrelated.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

app.on('window-all-closed', () => {});
void verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
