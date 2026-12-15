import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

import { app, type BrowserWindow, dialog, safeStorage, type WebContentsView } from 'electron';

import type { BrowserImportResult, BrowserSavedLogin } from '../../src/shared/browser/browser-import.js';
import { BrowserClearCategory, BrowserOption } from '../../src/shared/browser/browser-options.js';
import type { BrowserState } from '../../src/shared/browser/browser.js';

interface Harness { run<T = void>(code: string): Promise<T> }

export async function verifyBrowserImport({ run }: Harness, owner: BrowserWindow, view: WebContentsView,
  bridge: string, browserDirectory: string) {
  const page = view.webContents;
  const state = await run<BrowserState>('window.harness.browser.state()');
  assert.ok(state.activeId);
  const revision = state.documentRevision;
  assert.ok(typeof revision === 'number');
  const target = [state.activeId, state.url].map(value => JSON.stringify(value)).join(', ');
  const key = 'importedFixture';
  const cookieFile = resolve(app.getPath('userData'), 'cookie-fixture.json');
  const passwordFile = resolve(app.getPath('userData'), 'password-fixture.csv');
  const vault = resolve(browserDirectory, 'browser-logins.json');
  const cookie = {
    name: key, value: 'local-cookie', domain: new URL(state.url).hostname, path: '/',
    secure: false, httpOnly: true, hostOnly: true, sameSite: 'lax', session: true,
  };
  const expected = randomUUID() + ',"quoted"';
  writeFileSync(cookieFile, JSON.stringify({ cookies: [cookie, { ...cookie, domain: 'other.invalid' }] }));
  writeFileSync(passwordFile, 'name,url,username,password,note\r\n"Fixture","' + state.url +
    '","fixture,title",' + JSON.stringify(expected).replace(/\\"/g, '""') + ',""\r\n');
  const picker = dialog.showOpenDialog;
  let picked = 0;
  let contents = cookieFile;
  dialog.showOpenDialog = async (win, options?: Electron.OpenDialogOptions) => {
    assert.equal(win, owner);
    assert.deepEqual(options?.filters?.[0].extensions, [basename(contents).split('.').at(-1)]);
    picked++;
    return { canceled: false, filePaths: [contents] };
  };
  try {
    const denied = await run<BrowserImportResult>(bridge + '.importFile("unknown-tab",' + JSON.stringify(state.url) + ', "cookies", ' + revision + ')');
    assert.equal(denied.status, 'unavailable');
    assert.equal(picked, 0, 'Invalid tab identity must not open the file selector');

    const stale = await run<BrowserImportResult>(bridge + '.importFile(' + target + ', "cookies", ' + (revision - 1) + ')');
    assert.equal(stale.status, 'unavailable');
    assert.equal(picked, 0, 'An outdated page revision must not open the file selector');

    const importCookies = await run<BrowserImportResult>(bridge + '.importFile(' + target + ', "cookies", ' + revision + ')');
    assert.deepEqual(importCookies, { status: 'complete', imported: 1, skipped: 1 });
    const [saved] = await page.session.cookies.get({ url: state.url, name: key });
    assert.equal(saved.value, cookie.value);
    assert.equal(saved.httpOnly, true);
    assert.equal(saved.hostOnly, true);
    assert.deepEqual(await page.session.cookies.get({ url: 'https://other.invalid/', name: key }), []);
    if (!safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) return;

    contents = passwordFile;
    assert.deepEqual(await run<BrowserImportResult>(bridge + '.importFile(' + target + ', "passwords", ' + revision + ')'),
      { status: 'complete', imported: 1, skipped: 0 });
    const records = readFileSync(vault, 'utf8');
    assert.equal(records.includes(expected), false);
    assert.equal(records.includes('fixture,title'), false);
    assert.match(records, /"encrypted":"[A-Za-z0-9+/]+=*"/);
    const logins = await run<BrowserSavedLogin[]>(bridge + '.savedLogins(' + target + ', ' + revision + ')');
    const [login] = logins;
    assert.equal(logins.length, 1);
    assert.deepEqual(Object.keys(login).toSorted(), ['id', 'username']);
    assert.equal(login.username, 'fixture,title');
    await page.executeJavaScript(`(() => {
      const form = document.createElement('form');
      form.id = 'login-import-fixture';
      form.action = location.href;
      form.innerHTML = '<input autocomplete="username"><input type="password"><button>Submit</button>';
      form.addEventListener('submit', event => { event.preventDefault(); form.dataset.submitted = 'true'; });
      document.body.prepend(form);
    })()`);
    const fillCall = bridge + '.fillLogin(' + target + ', ' + JSON.stringify(login.id) + ', ' + revision + ')';
    assert.equal(await run(fillCall), true);
    assert.deepEqual(await page.executeJavaScript(`(() => {
      const form = document.querySelector('#login-import-fixture');
      const [account, password] = form.querySelectorAll('input');
      return { username: account.value, matched: password.value === ${JSON.stringify(expected)}, submitted: form.dataset.submitted ?? null };
    })()`), { username: 'fixture,title', matched: true, submitted: null });
    await page.executeJavaScript("document.querySelector('#login-import-fixture').action = 'https://other.invalid/'");
    assert.equal(await run(fillCall), false);
    const erased = await run<{ ok: boolean }>('window.harness.browser.options.command(' + JSON.stringify({
      tabId: state.activeId, url: state.url, revision, type: BrowserOption.ClearData, categories: [BrowserClearCategory.Passwords],
    }) + ')');
    assert.equal(erased.ok, true);
    assert.deepEqual(await run(bridge + '.savedLogins(' + target + ', ' + revision + ')'), []);
    assert.equal((await page.session.cookies.get({ url: state.url, name: key })).length, 1,
      'Clearing saved passwords must not clear cookies');
  } finally {
    dialog.showOpenDialog = picker;
    await page.executeJavaScript("document.querySelector('#login-import-fixture')?.remove()").catch(() => {});
    await page.session.cookies.remove(state.url, key);
    for (const file of [cookieFile, passwordFile, vault]) rmSync(file, { force: true });
  }
}
