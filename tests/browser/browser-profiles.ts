import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { app, BrowserWindow, dialog, WebContentsView } from 'electron';

import { createBackgroundBrowser } from '../../src/main/browser/agent/background-browser.js';
import { acquireBrowserDebugger } from '../../src/main/browser/agent/browser-debugger.js';
import { applyBrowserProxy, connectBrowser } from '../../src/main/browser/browser.js';
import { flushFileWrites } from '../../src/main/storage/replace-file.js';
import { BrowserImportChannel, BrowserImportKind } from '../../src/shared/browser/browser-import.js';
import { BrowserChannel, type BrowserState } from '../../src/shared/browser/browser.js';
import type { DeviceJob } from '../../src/shared/protocol.js';

async function verify() {
  await app.whenReady();
  const owner = new BrowserWindow({ show: false });
  const server = createServer((request, response) => {
    const form = '<form method="post" action="/signed"><input name="account" autocomplete="username">' +
      '<input name="password" type="password" autocomplete="current-password"><button>Sign in</button></form>';
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Profile fixture</title>' +
      (request.url === '/login' ? form : ''));
  });
  const originalPicker = dialog.showOpenDialog;
  const originalPrompt = dialog.showMessageBox;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/';
    const directory = resolve(app.getPath('userData'), 'browser');
    await applyBrowserProxy({ mode: 'direct', url: '', bypass: '' }, directory);
    const handlers = new Map<string, (input: unknown, extra: unknown) => unknown>();
    const browser = connectBrowser(owner, (channel, handler) => { handlers.set(channel, handler); },
      directory, true, () => 'en', () => 8, async () => undefined, () => {});
    browser.sync('profile-fixture');
    const invoke = (channel: string, input?: unknown, extra?: unknown) => handlers.get(channel)!(input, extra);
    const state = () => invoke(BrowserChannel.State) as BrowserState;
    const profile = (name: string, create?: true) => invoke(BrowserChannel.Profile, name, create);

    async function loaded(channel: string, input: unknown) {
      const id = invoke(channel, input);
      assert.equal(typeof id, 'string');
      const view = owner.contentView.children.filter(child => child instanceof WebContentsView).at(-1);
      assert.ok(view instanceof WebContentsView);
      const page = view.webContents;
      const finished = once(page, 'did-finish-load');
      invoke(BrowserChannel.Layout, id, { x: 0, y: 0, width: 320, height: 300 });
      await finished;
      return { id: id as string, page };
    }

    if (app.commandLine.hasSwitch('browser-profile-restart')) {
      assert.deepEqual(state().profiles, ['embedded', 'imported', 'team-test']);
      assert.equal(state().newTabProfile, 'team-test');
      const restored = await loaded(BrowserChannel.Open, url);
      assert.equal(await restored.page.executeJavaScript('document.cookie'), 'profile=named');
      assert.equal(state().tabs[0].profile, 'team-test');
      return;
    }
    const normal = await loaded(BrowserChannel.Open, url);
    await normal.page.session.cookies.set({ url, name: 'profile', value: 'original' });
    assert.equal(await profile('../escape', true), false);
    assert.equal(await profile('imported'), true);
    const imported = await loaded(BrowserChannel.Open, url);
    assert.notEqual(imported.page.session, normal.page.session);
    assert.equal(await imported.page.executeJavaScript('document.cookie'), '');
    const file = resolve(directory, 'fixture-export.json');
    writeFileSync(file, JSON.stringify([{ name: 'profile', domain: '127.0.0.1', value: 'imported', path: '/' }]));
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    assert.deepEqual(await invoke(BrowserImportChannel.Import, {
      tabId: imported.id, url, revision: state().documentRevision, kind: BrowserImportKind.Cookies,
    }), { status: 'complete', imported: 1, skipped: 0 });
    assert.equal(await imported.page.executeJavaScript('document.cookie'), 'profile=imported');
    assert.equal(await normal.page.executeJavaScript('document.cookie'), 'profile=original');
    const historyFile = resolve(directory, 'fixture-History');
    const history = new DatabaseSync(historyFile);
    try {
      history.exec('CREATE TABLE urls (url TEXT, title TEXT, last_visit_time INTEGER)');
      const insert = history.prepare('INSERT INTO urls VALUES (?, ?, ?)');
      const visitTime = BigInt(Date.now()) * 1000n + 11644473600000000n;
      insert.run('https://profile.example/report?access_token=fixture-value#auth-code', 'Report', visitTime);
      insert.run('https://profile.example/report?q=fixture-value', 'Duplicate', visitTime - 1000n);
      insert.run('file:///fixture.html', 'Local fixture', visitTime - 2000n);
    } finally { history.close(); }
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [historyFile] });
    assert.deepEqual(await invoke(BrowserImportChannel.Import, {
      tabId: imported.id, url, revision: state().documentRevision, kind: BrowserImportKind.History,
    }), { status: 'complete', imported: 1, skipped: 2 });
    assert.deepEqual(state().recent.filter(visit => visit.url.includes('profile.example')).map(visit => [visit.url, visit.title]),
      [['https://profile.example/report', 'Report']]);

    if (app.commandLine.hasSwitch('browser-installed-history')) {
      const originalLocal = process.env.LOCALAPPDATA;
      const local = resolve(app.getPath('userData'), 'local-fixture');
      const chrome = resolve(local, 'Google', 'Chrome', 'User Data');
      const selectedProfile = resolve(chrome, 'Profile 2');
      mkdirSync(selectedProfile, { recursive: true });
      mkdirSync(resolve(chrome, 'Profile 3'), { recursive: true });
      writeFileSync(resolve(chrome, 'Profile 3', 'Login Data'), 'ignored fixture');
      const live = new DatabaseSync(resolve(selectedProfile, 'History'));
      process.env.LOCALAPPDATA = local;
      try {
        live.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE urls (url TEXT, title TEXT, last_visit_time INTEGER)');
        live.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        live.prepare('INSERT INTO urls VALUES (?, ?, ?)').run('https://installed.fixture/orders?filter=synthetic#selection',
          'Installed browser visit', BigInt(Date.now()) * 1000n + 11644473600000000n);
        const target = { tabId: imported.id, url, revision: state().documentRevision };
        assert.deepEqual(await invoke(BrowserImportChannel.HistorySources, { ...target, revision: target.revision - 1 }), []);
        assert.deepEqual(await invoke(BrowserImportChannel.HistorySources, target),
          [{ id: 'chrome:Profile 2', browser: 'Google Chrome', profile: 'Profile 2' }]);
        dialog.showOpenDialog = async () => { throw new Error('Installed history must not open a picker'); };
        const importSource = { ...target, kind: BrowserImportKind.History, sourceId: 'chrome:Profile 2' };
        assert.equal((await invoke(BrowserImportChannel.Import, { ...importSource, sourceId: 'chrome:../Default' }) as { status: string }).status,
          'unavailable');
        assert.deepEqual(await invoke(BrowserImportChannel.Import, importSource), { status: 'complete', imported: 1, skipped: 0 });
        assert.ok(state().recent.some(visit => visit.url === 'https://installed.fixture/orders' && visit.title === 'Installed browser visit'));
        assert.equal(live.prepare('SELECT COUNT(*) AS count FROM urls').get()?.count, 1);
      } finally {
        live.close();
        if (originalLocal === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = originalLocal;
      }
      return;
    }

    assert.equal(await profile('team-test', true), true);
    const named = await loaded(BrowserChannel.Open, url);
    assert.equal((await named.page.session.cookies.get({ url, name: 'profile' })).length, 0);
    await named.page.session.cookies.set({ url, name: 'profile', value: 'named', expirationDate: Date.now() / 1000 + 3600 });
    assert.equal(await profile('embedded'), true);
    const duplicate = await loaded(BrowserChannel.Duplicate, named.id);
    assert.equal(duplicate.page.session, named.page.session);
    assert.deepEqual(state().tabs.map(tab => tab.profile), ['embedded', 'imported', 'team-test', 'team-test']);
    assert.equal(await duplicate.page.executeJavaScript('document.cookie'), 'profile=named');
    assert.equal(state().newTabProfile, 'embedded');

    const job: DeviceJob = { kind: 'browser', step: 'prepare', sessionId: 'profile-fixture', runId: 'profile-run',
      deviceJob: 'fixture-job', callId: 'fixture-call', input: {} };
    const list = await browser.prepare({ action: 'tabs', profile: 'team-test' }, job);
    const result = await browser.execute(list.id);
    assert.equal(typeof result, 'string');
    assert.deepEqual(JSON.parse(result as string).tabs.map((tab: { targetId: string }) => tab.targetId), [named.id, duplicate.id]);
    await assert.rejects(browser.prepare({ action: 'close', profile: 'embedded', targetId: named.id }, job),
      { code: 'BROWSER_NOT_DISPATCHED' });

    const background = createBackgroundBrowser({ profile: browser.prepareProfile, language: () => 'en', maxTabs: () => 2 });
    try {
      const proposal = await background.prepare({ action: 'open', profile: 'team-test', url }, job);
      const result = await background.execute(proposal.id);
      assert.equal(typeof result, 'string');
      const opened = JSON.parse(result as string);
      assert.equal(opened.profile, 'team-test');
      const backgroundPage = BrowserWindow.getAllWindows().find(window => window !== owner)?.webContents;
      assert.ok(backgroundPage);
      assert.equal(backgroundPage.session, named.page.session);
      assert.equal(await backgroundPage.executeJavaScript('document.cookie'), 'profile=named');
      await assert.rejects(background.prepare({ action: 'snapshot', profile: 'embedded', targetId: opened.targetId }, job),
        { code: 'BROWSER_NOT_DISPATCHED' });
    } finally {
      background.dispose();
    }

    assert.equal(await profile('team-test'), true);
    owner.setOpacity(0);
    owner.setSkipTaskbar(true);
    owner.showInactive();
    let prompts = 0;
    let accept = false;
    dialog.showMessageBox = async () => {
      prompts++;
      return { response: accept ? 0 : 1, checkboxChecked: false };
    };
    async function login() {
      const form = await loaded(BrowserChannel.Open, url + 'login');
      await form.page.executeJavaScript(`document.querySelector('[name=account]').value = 'fixture-user';
        document.querySelector('[name=password]').value = 'fixture-password';`);
      await form.page.executeJavaScript(`document.querySelector('form').dispatchEvent(
        new SubmitEvent('submit', { bubbles: true, cancelable: true }))`);
      return form;
    }
    async function submitLogin(page: Electron.WebContents) {
      page.focus();
      await page.executeJavaScript('document.querySelector("[name=password]").focus()');
      const keyboard = acquireBrowserDebugger(page);
      try {
        await Promise.all([
          once(page, 'did-finish-load', { signal: AbortSignal.timeout(6000) }),
          keyboard.session.sendCommand('Input.dispatchKeyEvent', {
            type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
          }),
        ]);
      } finally { keyboard.release(); }
      assert.equal(page.getURL(), url + 'signed');
      await flushFileWrites();
    }
    const refused = await login();
    assert.equal(prompts, 0);
    await submitLogin(refused.page);
    assert.equal(prompts, 1);
    const accounts = (tabId: string, address: string) => invoke(BrowserImportChannel.Accounts, {
      tabId, url: address, revision: state().documentRevision,
    });
    assert.deepEqual(await accounts(refused.id, url + 'signed'), []);
    accept = true;
    const approved = await login();
    await submitLogin(approved.page);
    assert.equal(prompts, 2);
    const saved = await accounts(approved.id, url + 'signed') as Array<{ id: string; username: string }>;
    assert.equal(saved[0]?.username, 'fixture-user');
    const entry = await loaded(BrowserChannel.Open, url + 'login');
    const fill = () => invoke(BrowserImportChannel.Fill, {
      tabId: entry.id, url: url + 'login', revision: state().documentRevision, id: saved[0].id,
    });
    await entry.page.executeJavaScript("document.querySelector('[name=account]').value = 'manually-entered'");
    assert.equal(await fill(), false);
    assert.equal(await entry.page.executeJavaScript("document.querySelector('[name=account]').value"), 'manually-entered');
    await entry.page.executeJavaScript("document.querySelector('[name=account]').value = ''");
    assert.equal(await fill(), true);
    assert.equal(await entry.page.executeJavaScript("document.querySelector('[name=password]').value"), 'fixture-password');
    assert.equal(await profile('embedded'), true);
    const anotherProfile = await loaded(BrowserChannel.Open, url + 'login');
    assert.deepEqual(await accounts(anotherProfile.id, url + 'login'), []);
    assert.equal(await profile('team-test'), true);
    await browser.flushProfile();
  } finally {
    dialog.showOpenDialog = originalPicker;
    dialog.showMessageBox = originalPrompt;
    owner.destroy();
    server.closeAllConnections();
    server.close();
  }
}

void verify().then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
