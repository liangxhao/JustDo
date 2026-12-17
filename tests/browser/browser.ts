import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, existsSync, mkdtempDisposableSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { app, BaseWindow, BrowserWindow, clipboard, dialog, nativeImage, session, shell, WebContentsView } from 'electron';

import { acquireBrowserDebugger } from '../../src/main/browser/agent/browser-debugger.js';
import { readBrowserDownloadHistory } from '../../src/main/browser/downloads/browser-download-history.js';
import { BrowserChannel, type BrowserState } from '../../src/shared/browser/browser.js';
import { BrowserRecordingGuestChannel, type BrowserRecordingGuestReady } from '../../src/shared/browser/browser-recording-guest.js';
import { browserRecordingDirectory } from '../../src/shared/browser/recording-reference.js';
import type { ScheduleDocument, ScheduleDraft } from '../../src/shared/cowork/schedules.js';
import type { ProxyConfig } from '../../src/shared/network/proxy.js';
import { dragPanel, showLauncher } from '../workspace-window/panel.js';
import { verifyBrowserAnnotation } from './browser-annotation.js';
import { verifyBrowserImport } from './browser-import.js';
import { activatePageButton, verifyMenuBesideBrowser } from './browser-input.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
}

async function waitFor(label: string, ready: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5000;
  while (!await ready()) {
    if (Date.now() > deadline) throw new Error('Timeout during ' + label);
    await delay(40);
  }
}

async function verifyCoalescedBrowserSelection(run: Harness['run'], alternate: WebContentsView, alternateId: string) {
  const owner = BrowserWindow.getAllWindows().find(window => window.contentView.children.includes(alternate));
  assert.ok(owner);
  const state = () => run<BrowserState>('window.harness.browser.state()');
  const before = await state();
  assert.ok(before.activeId && before.activeId !== alternateId);
  const currentView = () => owner.contentView.children.find((child): child is WebContentsView =>
    child instanceof WebContentsView && child !== alternate && child.getVisible() && child.webContents.getURL() === before.url);
  await waitFor('native browser page displayed before coalescing selection', () => !!currentView());
  const view = currentView()!;
  const bounds = view.getBounds();
  const { webContents } = owner;
  const send = webContents.send;
  const updates: BrowserState[] = [];
  try {
    // Deliver only the last selection to reproduce a renderer commit that skips the intermediate tab.
    webContents.send = (channel, ...args: unknown[]) => {
      if (channel === BrowserChannel.Update) updates.push(args[0] as BrowserState);
      else send.call(webContents, channel, ...args);
    };
    const select = (id: string) => run(`window.harness.browser.action('select', ${JSON.stringify(id)})`);
    await select(alternateId);
    assert.equal(updates.at(-1)?.activeId, alternateId);
    await select(before.activeId);
    assert.equal(view.getVisible(), false);
  } finally {
    webContents.send = send;
  }
  const latest = updates.at(-1);
  assert.equal(latest?.activeId, before.activeId);
  assert.ok(latest && latest.viewportRevision > before.viewportRevision);
  webContents.send(BrowserChannel.Update, latest);
  await waitFor('same browser page lays out again when the intermediate selection is skipped', () => view.getVisible());
  assert.deepEqual(view.getBounds(), bounds);
  for (const staleBounds of [null, { x: 40, y: 40, width: 200, height: 220 }]) {
    await run(`window.harness.browser.layout(${JSON.stringify(before.activeId)},
      ${JSON.stringify({ revision: before.viewportRevision, bounds: staleBounds })})`);
    assert.ok(view.getVisible());
    assert.deepEqual(view.getBounds(), bounds);
  }
}

async function verifyAddressBar({ run, click, check }: Harness, view: WebContentsView, url: string) {
  const host = new URL(url).host;
  const address = JSON.stringify(url);
  const title = '项目资料 /1';
  const revision = () => run<number>('window.harness.browser.state().then(state => state.documentRevision)');
  await check('the idle address displays its host', `q('#browser-url').value === ${JSON.stringify(host)}`);
  await check('the browser records the visited address and title',
    `(await window.harness.browser.suggestAddress(${JSON.stringify(title)})).some(entry => entry.url === ${address} &&
      entry.title === ${JSON.stringify(title)})`);
  await waitFor('browser page available for its address shortcut', () => view.getVisible());
  let captured = false;
  view.webContents.emit('before-input-event', { preventDefault() { captured = true; } }, {
    type: 'keyDown', key: 'l', control: true, alt: false, shift: false, meta: false, isAutoRepeat: false,
  });
  assert.equal(captured, true);
  await check('the browser address shortcut reveals and selects the complete address', `
    document.activeElement === q('#browser-url') && q('#browser-url').value === ${address} && q('#browser-url').selectionStart === 0 &&
      q('#browser-url').selectionEnd === ${url.length}`);
  const before = await revision();
  await run(`(() => {
    const field = q('#browser-url');
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    input('#browser-url', ${JSON.stringify(title)});
  })()`);
  await check('the address input reflects composition text',
    `q('#browser-url').value === ${JSON.stringify(title)} && document.activeElement === q('#browser-url')`);
  await run("q('#browser-url').form.requestSubmit()");
  assert.equal(await revision(), before);
  assert.ok(await run("!q('.browser-address-suggestions')"));
  await run(`q('#browser-url').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: ${JSON.stringify(title)} }))`);
  await check('history suggests the visited page by its title',
    `q('.browser-address-suggestions [role=option]')?.textContent.includes(${address})`);
  await waitFor('suggestions leave the browser visible below the list', () => view.getVisible() && view.getBounds().height > 0);
  await run("q('#browser-url').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))");
  await check('keyboard selects a history result', "q('.browser-address-suggestions [aria-selected=true]')");
  await run("q('#browser-url').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
  await check('history selection navigates without sending the words to a search engine',
    `q('#browser-url').title === ${address} && !q('.browser-address-suggestions') &&
      (await window.harness.browser.state()).documentRevision > ${before}`);
  await waitFor('native page returns after choosing a suggestion', () => view.getVisible());
  const beforePaste = await revision();
  await run(`(() => {
    const field = q('#browser-url');
    const bounds = field.getBoundingClientRect();
    field.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2,
      clientX: bounds.left + 6, clientY: bounds.bottom + 2 }));
  })()`);
  await check('address menu restores editing actions', "q('.browser-address-menu [data-address-action=paste-go]:enabled')");
  await verifyMenuBesideBrowser(run, view, '.browser-address-menu');
  const read = clipboard.readText;
  clipboard.readText = () => url;
  try {
    await click('[data-address-action=paste-go]');
    await check('paste-and-go navigates using the entered address', `!q('.browser-address-menu') &&
      (await window.harness.browser.state()).documentRevision > ${beforePaste}`);
  } finally {
    clipboard.readText = read;
  }
  await check('address returns to the compact host', `q('#browser-url').value === ${JSON.stringify(host)} &&
    q('#browser-url').title === ${address} && !(await window.harness.browser.state()).loading`);
  await waitFor('the same browser view is restored after using the address menu', () => view.getVisible());
}

async function verifyLoginPopup(page: Electron.WebContents, owner: BrowserWindow, origin: string) {
  const provider = createServer((req, res) => {
    if (req.url !== '/callback') return res.end('<title>Awaiting login</title>');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<script>document.cookie = "verifiedPopup=done; Path=/; SameSite=Lax";' +
      'window.opener.postMessage({shared:document.cookie.includes("verifyPage=ready"), node:typeof require,' +
      'bridge:typeof window.harness}, ' + JSON.stringify(origin) + ');window.close();</script>');
  }).listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const address = provider.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;
  const baseline = BaseWindow.getAllWindows().length;
  const open = (path: string) => 'window.open(' + JSON.stringify(base + path) + ', "_blank", "popup,width=450,height=500")';
  // The desktop fixture stays hidden and does not take the user's focus.
  const hostFocus = owner.isFocused;
  const pageFocus = page.isFocused;
  let focused = false;
  owner.isFocused = () => focused;
  page.isFocused = () => focused;
  async function input() {
    const event = once(page, 'before-mouse-event');
    // Exercise the gesture without activating the fixture's link to another tab.
    page.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: 32, y: 96 });
    page.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: 32, y: 96 });
    assert.equal((await event)[1].type, 'mouseDown');
  }
  async function openPending() {
    await input();
    assert.equal(await page.executeJavaScript(open('/pending') + ' !== null', true), true);
    await waitFor('login popup opens', () => BaseWindow.getAllWindows().length === baseline + 1);
  }
  try {
    await input();
    assert.equal(await page.executeJavaScript(open('/callback') + ' === null', true), true);
    focused = true;
    assert.equal(await page.executeJavaScript(open('/callback') + ' === null', true), true);
    await input();
    const reply = await page.executeJavaScript(`
      new Promise((accept, reject) => {
        document.cookie = 'verifyPage=ready; SameSite=Lax; Path=/';
        const child = ${open('/callback')};
        if (!child) return reject(new Error('Expected native login popup'));
        setTimeout(() => reject(new Error('Login callback timed out')), 3000);
        window.addEventListener('message', event => {
          if (event.origin === '${base}' && event.source === child) accept(event.data);
        }, { once: true });
      })
    `, true);
    assert.deepEqual(reply, { shared: true, node: 'undefined', bridge: 'undefined' });
    await waitFor('provider closes login popup', () => BaseWindow.getAllWindows().length === baseline);
    assert.equal(await page.executeJavaScript("document.cookie.includes('verifiedPopup=done')"), true);
    assert.equal(await page.executeJavaScript(open('/callback') + ' === null', true), true);
    await openPending();
    owner.emit('minimize');
    await waitFor('minimizing closes the browser login popup', () => BaseWindow.getAllWindows().length === baseline);
    await openPending();
  } finally {
    owner.isFocused = hostFocus;
    page.isFocused = pageFocus;
    provider.close();
    provider.closeAllConnections();
  }
  return () => waitFor('tab change closes login popup', () => BaseWindow.getAllWindows().length === baseline);
}

export async function verifyBrowser({ run, click, check, capture }: Harness) {
  const dataRoot = await run<string>('window.harness.application.info().then(info => info.directory)');
  const browserDirectory = resolve(dataRoot, 'browser');
  let visits = 0;
  const searches: (string | null)[] = [];
  let downloadRequests = 0;
  const target = 'http://portal.invalid/proxy';
  const password = randomUUID();
  const basic = 'Basic ' + Buffer.from('browser:' + password).toString('base64');
  const sitePassword = randomUUID();
  const siteBasic = 'Basic ' + Buffer.from('fixture-site:' + sitePassword).toString('base64');
  const sitePath = 'site-login/auth';
  let challenges = 0;
  let siteChallenges = 0;
  let siteAuthenticated = 0;
  let leaked = false;
  let proxied = 0;
  let interruptFirstVisit = false;
  let holdFirstVisit = false;
  let legacyIconAvailable = false;
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const favicon = 'data:image/png;base64,' + png;
  const server = createServer((req, res) => {
    if (interruptFirstVisit && req.url === '/1') return req.socket.destroy();
    if (holdFirstVisit && req.url === '/1') return;
    if (req.url?.startsWith('/search?')) searches.push(new URL(req.url, 'http://127.0.0.1').searchParams.get('q'));
    if (req.url === '/fixture-download') {
      downloadRequests++;
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="fixture.txt"' });
      res.end('browser download fixture');
      return;
    }
    if (req.url === '/2') visits++;
    if (req.url === '/favicon-redirect') {
      res.writeHead(302, { location: '/site-icon.png' }).end();
      return;
    }
    if (req.url === '/site-icon.png' || (req.url === '/favicon.ico' && legacyIconAvailable)) {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(Buffer.from(png, 'base64'));
      return;
    }
    if (req.url === '/site-auth-redirect') {
      res.writeHead(302, { location: '/' + sitePath }).end();
      return;
    }
    if (req.url === '/' + sitePath) {
      leaked ||= !!req.headers['proxy-authorization'] ||
        (!!req.headers.authorization && req.headers.authorization !== siteBasic);
      if (req.headers.authorization === siteBasic) {
        siteAuthenticated++;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          .end('<title>Site authentication accepted</title>');
        return;
      }
      siteChallenges++;
      res.writeHead(401, { 'www-authenticate': 'Basic realm="site"' }).end();
      return;
    }
    if (req.url === target) {
      if (req.headers['proxy-authorization'] !== basic) {
        challenges++;
        res.writeHead(407, { 'proxy-authenticate': 'Basic realm="browser"' }).end();
        return;
      }
      proxied++;
    }
    if (req.url === target + '/reset') leaked ||= !!req.headers['proxy-authorization'];
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#3879cd"/></svg>';
    const icon = req.url === '/1' ? '<link rel="icon" href="/favicon-redirect">' :
      req.url === '/inline-icon' ? '<link rel="icon" href="data:image/svg+xml,' + encodeURIComponent(svg) + '">' : '';
    res.end('<!doctype html><title>项目资料 ' + req.url + '</title>' + icon + '<a id="next" href="/2" target="_blank">下一页</a>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const endpoint = server.address();
    assert.ok(endpoint && typeof endpoint === 'object');
    const base = 'http://127.0.0.1:' + endpoint.port + '/';
    const first = '[data-recent-url="' + base + '1"]';
    const state = () => run<BrowserState>('window.harness.browser.state()');
    const loaded = (id: number) => check('browser page ' + id,
      "q('#browser-url')?.title === '" + base + id + "' && (await window.harness.browser.state()).title === '项目资料 /" + id +
      "' && !(await window.harness.browser.state()).loading");
    const windows = BrowserWindow.getAllWindows();
    const network = session.fromPath(resolve(browserDirectory, 'profile'));
    assert.equal(network.isPersistent(), true);
    const chooseMode = (mode: string) => run("(() => { const select=q('#browser-proxy-mode'); select.value='" + mode +
      "'; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
    const openProxy = async () => {
      await click('#nav-settings');
      await check('browser proxy settings', "q('#settings-browser')");
      await click('#settings-browser');
      await check('browser proxy loaded', "q('#browser-proxy-mode:enabled')");
    };
    const saveProxy = async () => {
      await click('#browser-proxy-save');
      await check('saved browser proxy', "q('#model-settings .app-toast [role=status]')?.textContent === '代理设置已保存。' && q('#close-settings:enabled')");
    };
    const application = await run<ProxyConfig>('(await window.harness.proxy()).application');
    await openProxy();
    await chooseMode('manual');
    await run("input('#browser-proxy-url','http://name@localhost:8080')");
    await click('#browser-proxy-save');
    await check('reject embedded proxy user', "q('#browser-proxy-invalid')");
    await run("input('#browser-proxy-url','" + base.slice(0, -1) + "')");
    await run("input('#browser-proxy-username','browser')");
    await run("input('#browser-proxy-password','" + password + "')");
    await run("input('#browser-proxy-bypass','skip.invalid, *.lan.invalid')");
    await saveProxy();
    const stored = await run<ProxyConfig>('(await window.harness.proxy()).browser');
    assert.ok(stored.hasPassword && !('password' in stored));
    assert.ok(!readFileSync(resolve(dataRoot, 'settings', 'proxy.json'), 'utf8').includes(password));
    assert.ok(await run("q('#browser-proxy-password').value === ''"));
    await capture('desktop-browser-proxy.png');
    await click('#close-settings');
    assert.equal(await network.resolveProxy(target), 'PROXY 127.0.0.1:' + endpoint.port);
    assert.equal(await network.resolveProxy(base), 'DIRECT');
    assert.equal(await network.resolveProxy('http://internal-host/'), 'DIRECT');
    assert.equal(await network.resolveProxy('http://skip.invalid/'), 'DIRECT');
    assert.equal(await network.resolveProxy('https://host.lan.invalid/'), 'DIRECT');
    // The same host and port acting as a website must not receive proxy credentials.
    await run("input('#launch-url','" + base + "site-auth-redirect')");
    await click('#launch-go');
    await check('redirected HTTP challenge opens website login', "q('#browser-http-auth[open] input[name=username]')");
    assert.equal(siteChallenges, 1);
    assert.ok(!leaked);
    const firstChallenge = await run<BrowserState>('window.harness.browser.state()');
    assert.ok(firstChallenge.httpAuth && firstChallenge.activeId);
    assert.equal(firstChallenge.httpAuth.origin, new URL(base).origin);
    assert.equal(firstChallenge.httpAuth.realm, 'site');
    const previousAuth = firstChallenge.httpAuth.id;
    await run(`window.harness.browser.navigate(${JSON.stringify(base + sitePath)}, ${JSON.stringify(firstChallenge.activeId)})`);
    await check('reloading invalidates the previous site authentication', `q('#browser-http-auth[open]') &&
      (await window.harness.browser.state()).httpAuth?.id !== ${JSON.stringify(previousAuth)}`);
    assert.equal(await run(`window.harness.browser.answerHttpAuth(${JSON.stringify({
      id: previousAuth, username: 'stale', password: randomUUID(),
    })})`), false);
    await run(`(input('#browser-http-auth input[name=username]', 'fixture-site'),
      input('#browser-http-auth input[name=password]', ${JSON.stringify(sitePassword)}))`);
    await click('#browser-http-auth-submit');
    await waitFor('site accepts only user-supplied credentials', () => siteAuthenticated === 1);
    await check('successful website sign-in dismisses the prompt', "!q('#browser-http-auth[open]') && " +
      "(await window.harness.browser.state()).title === 'Site authentication accepted'");
    assert.ok(!leaked);
    await click('#panel-close');
    await check('closing the only browser tab hides the workspace', "!q('[data-testid=right-workspace]')");
    await showLauncher({ run, click, check });
    await run("input('#launch-url','" + target + "')");
    await click('#launch-go');
    await check('web page through local proxy', "(await window.harness.browser.state()).title === '项目资料 " + target + "'");
    assert.equal(challenges, 1);
    assert.equal(proxied, 1);
    await openProxy();
    assert.equal(await run("q('#browser-proxy-mode').value"), 'manual');
    await run("input('#browser-proxy-username','')");
    await saveProxy();
    await click('#close-settings');
    await run("input('#browser-url','" + target + "/reset')");
    await click('#browser-go');
    await check('cleared browser credentials', "(await window.harness.browser.state()).title === '项目资料 " + target + "/reset'");
    assert.ok(!leaked);
    await openProxy();
    await chooseMode('direct');
    await saveProxy();
    assert.equal(await network.resolveProxy(target), 'DIRECT');
    assert.equal((await state()).url, target + '/reset');
    await chooseMode('system');
    await saveProxy();
    assert.deepEqual(await run('(await window.harness.proxy()).application'), application);
    await click('#close-settings');
    await click('#panel-close');
    await check('the proxy tab has closed and the workspace is collapsed', "!q('[data-testid=right-workspace]')");
    await showLauncher({ run, click, check });
    await run("input('#launch-url','" + base + "1')");
    await check('valid launcher address with no browser selector', "q('#launch-go:enabled') && !q('.panel-launcher select')");
    holdFirstVisit = true;
    await click('#launch-go');
    await check('can stop the first document before it is committed',
      "q('#browser-reload:enabled') && (await window.harness.browser.state()).loading");
    await click('#browser-reload');
    await check('stopping the first navigation offers reload instead of a blank page',
      "q('#browser-retry:enabled')?.checkVisibility() && (await window.harness.browser.state()).error === 'not-loaded'");
    holdFirstVisit = false;
    await click('#browser-retry');
    await loaded(1);
    const openOptions = async () => {
      await click('#browser-more');
      await check('browser options open', "q('#browser-options-menu')?.checkVisibility()");
    };
    const closeOptions = () => run("q('#browser-options-menu').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await check('browser toolbar restores the three groups in order', `
      q('#browser-demo-button[aria-label=录制操作]') && q('#browser-annotation-switch[aria-label=切换标注方式]') &&
      q('#browser-more[aria-label=更多浏览器选项]') &&
      q('.web-toolbar .web-location').nextElementSibling === q('.browser-record-tools') &&
      q('.browser-record-tools').nextElementSibling === q('.browser-annotation-tools') &&
      q('.browser-annotation-tools').nextElementSibling === q('#browser-more') &&
      q('.web-toolbar').lastElementChild === q('#browser-more')
    `);
    await openOptions();
    assert.deepEqual(await run(`[...q('#browser-options-menu').querySelectorAll('[role=menuitem]')].map(item=>item.id)`), [
      'browser-option-find', 'browser-option-print', 'browser-option-devtools', 'browser-option-screenshot',
      'browser-import-data', 'browser-download-button', 'browser-option-history', 'browser-option-clear', 'browser-option-settings',
      'browser-saved-logins', 'browser-option-recording',
    ]);
    await closeOptions();
    const view = windows.flatMap(win => win.contentView.children).find((child): child is WebContentsView =>
      child instanceof WebContentsView && child.webContents.getURL() === base + '1');
    assert.ok(view);
    const page = view.webContents;
    const firstId = (await state()).activeId;
    assert.ok(firstId);
    const firstTab = '[data-browser-tab="' + firstId + '"] [data-panel-tab]';
    await check('the web tab displays the site image', `q('${firstTab} .site-favicon')?.naturalWidth === 1 &&
      q('${firstTab} .site-favicon').src === ${JSON.stringify(favicon)}`);
    await verifyAddressBar({ run, click, check, capture }, view, base + '1');
    interruptFirstVisit = true;
    await click('#browser-reload');
    await check('load failure shows a safe Chromium error and retry', `
      q('#browser-retry:enabled') && /^ERR_[A-Z0-9_]+$/.test(q('.browser-load-error code')?.textContent) &&
      (await window.harness.browser.state()).error === 'load'
    `);
    assert.equal(view.getVisible(), false);
    interruptFirstVisit = false;
    await click('#browser-retry');
    await loaded(1);
    await check('retry clears the browser load error', "!q('.browser-load-error') && !(await window.harness.browser.state()).errorCode");
    const changeLimit = async (limit: number) => {
      await click('#nav-settings');
      await check('browser settings navigation', "q('#settings-browser')");
      await click('#settings-browser');
      await run("(() => {q('#browser-tab-limit').focus(); input('#browser-tab-limit', '" + limit + "');})()");
      await run("q('#browser-tab-limit').dispatchEvent(new FocusEvent('focusout', { bubbles: true }))");
      await check('saved browser tab limit', "q('#browser-tab-limit:enabled')?.value === '" + limit +
        "' && (await window.harness.preferences()).browserTabLimit === " + limit);
      await click('#close-settings');
    };
    await waitFor('browser has a viewport', () => view.getVisible() && view.getBounds().width > 0 && view.getBounds().height > 0);
    const sidebarWidth = view.getBounds().width;
    const openTabMenu = (selector: string) => run(`(() => {
      const tab = q(${JSON.stringify(selector)});
      const bounds = tab.getBoundingClientRect();
      tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
        clientX: bounds.left + 8, clientY: bounds.bottom - 4, button: 2 }));
    })()`);
    const menuBesidePage = `(() => {
      const menu = q('.panel-tab-context');
      if (!menu?.checkVisibility()) return false;
      const bounds = menu.getBoundingClientRect();
      const page = q('#browser-viewport').getBoundingClientRect();
      return bounds.right <= page.left || bounds.left >= page.right;
    })()`;
    const dismissTabMenu = () => run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
    await openTabMenu(firstTab);
    await check('browser tab menu opens', "q('.panel-tab-context [data-tab-action=close]')?.checkVisibility()");
    assert.deepEqual(await run(`[...q('.panel-tab-context').querySelectorAll('[data-tab-action]')].map(item => item.dataset.tabAction)`),
      ['new-right', 'reload', 'duplicate', 'copy-url', 'open-external', 'rename', 'toggle-mute', 'close', 'close-others', 'close-right']);
    await check('browser tab menu fits next to the live sidebar page', menuBesidePage);
    await capture('desktop-browser-tab-menu.png');
    assert.ok(view.getVisible());
    assert.equal(view.getBounds().width, sidebarWidth);
    await dismissTabMenu();
    await check('escape closes the browser tab menu', "!q('.panel-tab-context')");
    const sessionSidebar = await run<boolean>("!!q('#session-list')");
    if (sessionSidebar) await click('#nav-home');
    await check('no space beside the expanded workspace', "!q('#session-list')");
    await click('#panel-expand');
    await waitFor('browser fills the workspace', () => view.getVisible() && view.getBounds().width > sidebarWidth);
    const expandedWidth = view.getBounds().width;
    await openTabMenu(firstTab);
    await check('expanded workspace reserves room for the menu', menuBesidePage);
    await waitFor('same native page stays visible while the expanded menu is open', () =>
      view.getVisible() && view.webContents === page && view.getBounds().width < expandedWidth);
    await dismissTabMenu();
    await waitFor('expanded page regains its full width after dismissing the menu', () =>
      view.getVisible() && view.getBounds().width === expandedWidth);
    await click('#panel-expand');
    if (sessionSidebar) await click('#nav-home');
    await waitFor('browser returns to the sidebar width', () => view.getVisible() && view.getBounds().width === sidebarWidth);
    await openTabMenu(firstTab);
    await click('[data-tab-action=rename]');
    await check('browser tab can be renamed inline', "q('.panel-tab-rename') === document.activeElement");
    await run(`(() => {
      const title = q('.panel-tab-rename');
      title.value = '验收网页标签';
      title.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    })()`);
    await check('custom tab title is shown', `q(${JSON.stringify(firstTab)}).textContent.includes('验收网页标签')`);
    await openTabMenu(firstTab);
    await click('[data-tab-action=toggle-mute]');
    await waitFor('tab stays muted after menu closes', () => view.getVisible() && page.isAudioMuted());
    await openTabMenu(firstTab);
    await click('[data-tab-action=toggle-mute]');
    await waitFor('unmuting the selected tab restores audio', () => view.getVisible() && !page.isAudioMuted());
    await openTabMenu(firstTab);
    await click('[data-tab-action=new-right]');
    await check('blank tab is inserted to the right', `q(${JSON.stringify(firstTab)}).parentElement.nextElementSibling?.dataset.tabId.startsWith('home:') &&
      q('#launch-url') === document.activeElement`);
    await click('#panel-close');
    await check('closing blank tab restores original page', `q(${JSON.stringify(firstTab)})?.getAttribute('aria-selected') === 'true'`);
    await openTabMenu(firstTab);
    await click('[data-tab-action=duplicate]');
    await check('duplicated page opens on the right', `(() => {
      const original = q(${JSON.stringify(firstTab)}).parentElement;
      const copy = original.nextElementSibling;
      return copy?.dataset.browserTab && copy.querySelector('[aria-selected=true]');
    })()`);
    const duplicated = await state();
    assert.notEqual(duplicated.activeId, firstId);
    assert.equal(duplicated.url, base + '1');
    await verifyCoalescedBrowserSelection(run, view, firstId);
    let reloaded = false;
    page.once('did-finish-load', () => { reloaded = true; });
    await openTabMenu(firstTab);
    await click('[data-tab-action=reload]');
    await waitFor('reload targets the inactive original page', () => reloaded);
    assert.equal((await state()).activeId, duplicated.activeId);
    await click('#panel-close');
    await waitFor('original tab returns with its prior viewport', () => view.getVisible() && !page.isLoadingMainFrame());
    assert.equal(await page.executeJavaScript('typeof window.harness + typeof require + typeof process'), 'undefinedundefinedundefined');
    const owner = windows.find(item => item.contentView.children.includes(view));
    assert.ok(owner);
    const originalBounds = view.getBounds();
    await dragPanel(owner, { run, check }, 56, () => waitFor('browser stays visible at the reduced width during drag', () =>
      view.getVisible() && view.getBounds().width === originalBounds.width - 56 && page.getURL() === base + '1'));
    await dragPanel(owner, { run, check }, -56, () => waitFor('browser stays visible while expanding the viewport', () =>
      view.getVisible() && view.getBounds().width === originalBounds.width && page.getURL() === base + '1'));
    const downloadDirectory = mkdtempSync(resolve(app.getPath('userData'), '下载 位置-'));
    await openProxy();
    await check('browser settings restores the card order and default download prompt', `
      q('#choose-download-location:enabled') && !q('#reset-download-location') &&
      q('#browser-ask-download[aria-checked=true]') &&
      q('#browser-embedded-settings .browser-settings-card-body > :first-child #allow-external-webpages[aria-checked=true]') &&
      [...document.querySelectorAll('.browser-settings > .browser-settings-card')].map(card => card.id).join(',') ===
        'browser-assistant-control,browser-chrome-install,browser-chrome-connections,browser-link-settings,browser-embedded-settings,browser-proxy'
    `);
    const bundledVersion = JSON.parse(readFileSync(resolve(__dirname, 'chrome-extension', 'manifest.json'), 'utf8')).version;
    await check('extension setup shows the packaged version and starts collapsed', `
      q('#chrome-extension-bundled-version')?.textContent.includes(${JSON.stringify(bundledVersion)}) &&
      q('details#chrome-extension-install-steps:not([open])') &&
      q('#copy-chrome-extension-page:enabled') && q('#open-chrome-extension-folder:enabled') &&
      q('#chrome-extension-connection-toggle[aria-expanded=false]') &&
      q('#test-chrome-extension-connection:enabled')
    `);
    await capture('desktop-browser-settings.png');
    const openExtensionFolder = shell.openPath;
    let revealedExtensionFolder: string | undefined;
    try {
      shell.openPath = async path => { revealedExtensionFolder = path; return ''; };
      await click('#open-chrome-extension-folder');
      await waitFor('the installed Chrome extension folder opens', () => !!revealedExtensionFolder);
      assert.equal(revealedExtensionFolder, resolve(__dirname, 'chrome-extension'));
    } finally {
      shell.openPath = openExtensionFolder;
    }
    await click('#chrome-extension-install-steps summary');
    await check('Chrome install steps expand in place', "q('details#chrome-extension-install-steps[open]')");
    await click('#test-chrome-extension-connection');
    await check('Chrome connection test reports the live disconnected state',
      "q('#browser-chrome-connections [data-result=disconnected] [role=alert]')?.checkVisibility() && q('#chrome-extension-connection-toggle[aria-expanded=false]')");
    await click('#chrome-extension-connection-toggle');
    await check('Chrome connection row exposes collapsible manual pairing',
      "q('#chrome-extension-connection-toggle[aria-expanded=true]') && q('#chrome-manual-pairing:not([open])')?.checkVisibility()");
    await click('#chrome-manual-pairing summary');
    await check('Chrome manual pairing is a single copy action', "q('#copy-chrome-pairing:enabled')?.checkVisibility()");
    const writeClipboard = clipboard.writeText;
    let pairingText = '';
    try {
      clipboard.writeText = text => { pairingText = text; };
      await click('#copy-chrome-pairing');
      await waitFor('the Chrome manual pairing ticket is copied', () => /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/.test(pairingText));
      await check('Chrome pairing confirms the copied ticket', "q('#chrome-manual-pairing[open] [role=status]')?.checkVisibility()");
    } finally {
      clipboard.writeText = writeClipboard;
    }
    await click('#chrome-extension-connection-toggle');
    await check('Chrome connection row closes in place', "q('#chrome-extension-connection-toggle[aria-expanded=false]')");
    await check('CDP connection has its own collapsed row and test action',
      "q('#chrome-cdp-connection-toggle[aria-expanded=false]') && q('#test-chrome-cdp-connection')");
    await click('#chrome-cdp-connection-toggle');
    await click('#refresh-chrome-cdp-status:enabled');
    await check('CDP uses the detected readiness and provides all four setup steps',
      "q('#chrome-cdp-connection-toggle[aria-expanded=true]') && q('#refresh-chrome-cdp-status:enabled') && " +
      "document.querySelectorAll('#chrome-cdp-connection-details .browser-chrome-setup-step').length === 4 && " +
      "q('#copy-chrome-debugging-address')?.checkVisibility() && " +
      "q('#test-chrome-cdp-connection').disabled === (q('#chrome-cdp-connection-details .browser-chrome-cdp-status').dataset.ready !== 'true')");
    await capture('desktop-browser-settings-cdp.png');
    await click('#chrome-cdp-connection-toggle');
    for (const selector of ['#browserWebLinkTarget', '#browserHtmlLinkTarget']) {
      await check('explicit Google Chrome link choice', `q('${selector} option[value=chrome]')?.textContent === 'Google Chrome'`);
    }
    const otherTools = await run<string[]>("(await window.harness.state()).registeredTools.filter(name => name !== 'browser')");
    for (const enabled of [false, true]) {
      await check('browser control setting available', "q('#browser-control-toggle:enabled')");
      await click('#browser-control-toggle');
      await check('settings switch changes the default browser target', `await (async () => {
        const session = await window.harness.state();
        const browser = await window.harness.browser.control.state(session.sessionId);
        return q('#browser-control-toggle[aria-checked=${enabled}]:enabled') && session.registeredTools?.includes('browser') &&
          browser.embeddedAllowed === ${enabled} && browser.effective === '${enabled ? 'embedded' : 'chrome'}';
      })()`);
      const current = await run<string[]>("(await window.harness.state()).registeredTools.filter(name => name !== 'browser')");
      assert.deepEqual(current, otherTools);
    }
    await click('#browser-ask-download');
    await check('download prompt setting saved off', `q('#browser-ask-download[aria-checked=false]') &&
      !(await window.harness.browser.downloadLocation()).askEveryTime`);
    const downloadLocation = resolve(browserDirectory, 'browser-download-location.json');
    assert.equal(JSON.parse(readFileSync(downloadLocation, 'utf8')).askEveryTime, false);
    await click('#browser-ask-download');
    await check('download prompt setting saved on', `q('#browser-ask-download[aria-checked=true]') &&
      (await window.harness.browser.downloadLocation()).askEveryTime`);
    const openDialog = dialog.showOpenDialog;
    let cancelFolder = true;
    let pickerCalled = false;
    dialog.showOpenDialog = async (target, options?: Electron.OpenDialogOptions) => {
      assert.equal(target, owner);
      assert.ok(options?.properties?.includes('openDirectory'));
      pickerCalled = true;
      return { canceled: cancelFolder, filePaths: cancelFolder ? [] : [downloadDirectory] };
    };
    try {
      await click('#choose-download-location');
      await waitFor('download directory picker opened', () => pickerCalled);
      await check('cancel download location change',
        "q('#choose-download-location:enabled') && !q('#reset-download-location')");
      cancelFolder = false;
      await click('#choose-download-location');
      await check('selected download directory saved',
        "q('#reset-download-location:enabled') && q('#browser-download-location').textContent === " + JSON.stringify(downloadDirectory));
    } finally {
      dialog.showOpenDialog = openDialog;
    }
    await click('#close-settings');
    await waitFor('browser restored after folder selection', () => view.getVisible());
    const download = "(() => {const a=document.createElement('a');a.href='/fixture-download';a.download='fixture.txt';a.click();})()";
    await page.executeJavaScript(download, true);
    await waitFor('page requested a download without a trusted gesture', () => downloadRequests === 1);
    await check('unrequested download was not accepted', "!(await window.harness.browser.state()).downloads.length");
    const gesture = once(page, 'before-mouse-event');
    page.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: 2, y: 2 });
    page.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: 2, y: 2 });
    await gesture;
    // Observe the real Electron download item after Main sets the save dialog's default.
    const saveOptions = new Promise<Electron.SaveDialogOptions>(accept => {
      network.once('will-download', (_event, item) => accept(item.getSaveDialogOptions()));
    });
    await page.executeJavaScript(download, true);
    await check('file downloaded to isolated profile', "(await window.harness.browser.state()).downloads.some(item => item.filename === 'fixture.txt' && item.status === 'completed' && item.received === 24)");
    const downloadHistory = resolve(browserDirectory, 'browser-download-history.json');
    await waitFor('completed download is committed to history', () =>
      [...readBrowserDownloadHistory(downloadHistory).values()].some(entry =>
        entry.view.filename === 'fixture.txt' && entry.view.status === 'completed' && !!entry.path));
    assert.equal((await saveOptions).defaultPath, resolve(downloadDirectory, 'fixture.txt'));
    await openOptions();
    await click('#browser-download-button');
    await check('downloads opens the dedicated browser settings page', "q('#model-settings[open] #browser-downloads-page') && !q('#browser-embedded-settings') && document.activeElement === q('#download-search')");
    await waitFor('download settings hide the webpage', () => !view.getVisible());
    rmdirSync(downloadDirectory);
    await click('#browser-record-back');
    await check('unavailable download folder can be reset', "q('#browser-download-location-unavailable') && q('#reset-download-location:enabled')");
    await click('#reset-download-location');
    await check('system download folder restored',
      "q('#choose-download-location:enabled') && !q('#reset-download-location') && !q('#browser-download-location-unavailable')");
    await click('#manage-browser-downloads');
    const savedDownload = '#browser-download-settings-list [data-download-status=completed]';
    await check('settings show the same completed file',
      "q('" + savedDownload + "')?.checkVisibility() && q('" + savedDownload + " strong')?.textContent === 'fixture.txt'");
    const showItemInFolder = shell.showItemInFolder;
    let revealed = '';
    shell.showItemInFolder = path => { revealed = path; };
    try {
      await click(savedDownload + ' [data-record-action=reveal]');
      await waitFor('settings reveal the completed file', () => !!revealed);
      assert.match(revealed, /-fixture\.txt$/);
      assert.equal(readFileSync(revealed).length, 24);
      await click(savedDownload + ' [data-record-action=delete]');
      await check('deleting a download record removes it from the list', "!q('" + savedDownload + "') && !(await window.harness.browser.state()).downloads.length");
      assert.equal(readBrowserDownloadHistory(downloadHistory).size, 0);
      assert.equal(readFileSync(revealed).length, 24);
    } finally {
      shell.showItemInFolder = showItemInFolder;
    }
    await click('#close-settings');
    await waitFor('webpage restored after closing download settings', () => view.getVisible());
    await page.executeJavaScript(`(() => {
      const button = document.createElement('button');
      button.id = 'recording-sample';
      button.textContent = '演示按钮';
      button.style = 'position:fixed;top:0;left:0;width:140px;height:40px';
      button.addEventListener('click', event => { button.dataset.trustedClick = String(event.isTrusted); });
      document.body.append(button);
    })()`);
    owner.setOpacity(0.01);
    owner.setSkipTaskbar(true);
    owner.show();
    owner.focus();
    await waitFor('native browser window is shown and focused', () => owner.isVisible() && owner.isFocused());
    let guestEpoch = 0;
    const ready = (event: Electron.IpcMainEvent, reply: BrowserRecordingGuestReady) => {
      if (event.senderFrame === page.mainFrame && reply.active) guestEpoch = reply.epoch;
    };
    page.ipc.on(BrowserRecordingGuestChannel.Ready, ready);
    try {
      await click('#browser-demo-button');
      await check('direct recording starts with the three groups visible',
        "q('#browser-record-pause[aria-pressed=false]') && q('#browser-annotation-button:disabled') && q('#browser-more')");
      await waitFor('recorder guest starts on the active page', () => guestEpoch > 0);
      const firstEpoch = guestEpoch;
      await click('#browser-record-pause');
      await check('recording can pause', "q('#browser-record-pause[aria-pressed=true]')");
      await click('#browser-record-pause');
      await check('recording can resume', "q('#browser-record-pause[aria-pressed=false]')");
      await waitFor('recording leaves the webpage visible', () => view.getVisible());
      await waitFor('resumed recorder guest acknowledges its new epoch', () => guestEpoch > firstEpoch);
    } finally {
      page.ipc.off(BrowserRecordingGuestChannel.Ready, ready);
    }
    await check('recorded current page', "(await window.harness.browser.state()).demonstration.steps.some(step => step.kind === 'page')");
    assert.equal(await run("window.harness.browser.demonstration('" + firstId + "', 'capture')"), false);
    assert.equal(await page.executeJavaScript("document.elementFromPoint(12, 12)?.id"), 'recording-sample');
    await activatePageButton(page, '#recording-sample');
    await waitFor('page receives the trusted recording click', () => page.executeJavaScript(
      "document.getElementById('recording-sample').dataset.trustedClick === 'true'"));
    await check('recorded visible button', "(await window.harness.browser.state()).demonstration.steps.some(step => step.kind === 'click' && step.text === '演示按钮')");
    await page.executeJavaScript(`(() => {
      const fields = document.createElement('div');
      fields.id = 'recording-fields';
      fields.style = 'position:fixed;top:50px;left:0';
      fields.innerHTML = '<input id="ordinary-note" aria-label="演示文字" style="display:block;margin:0;width:140px;height:28px">' +
        '<input id="auth-fixture" type="password" aria-label="密码" style="display:block;margin:0;width:140px;height:28px">' +
        '<button id="script-only">程序触发按钮</button>';
      document.body.append(fields);
      document.querySelector('#script-only').click();
    })()`);
    const keyboard = acquireBrowserDebugger(page);
    try {
      for (const [id, text] of [['ordinary-note', 'office paper'], ['auth-fixture', 'fixture-private']] as const) {
        await page.executeJavaScript('document.getElementById(' + JSON.stringify(id) + ').focus()');
        await keyboard.session.sendCommand('Input.insertText', { text });
      }
    } finally {
      keyboard.release();
    }
    assert.equal(await page.executeJavaScript("document.getElementById('ordinary-note').value"), 'office paper');
    await click('#browser-demo-button');
    await check('stopping opens the recording editor in the sidebar', `
      q('[data-panel-tab=recording][aria-selected=true]') && q('#browser-recording-review [data-step=click]')?.textContent.includes('演示按钮') &&
      q('#browser-recording-title')?.checkVisibility() && !q('#browser-recording-settings[open]')
    `);
    const captured = (await state()).demonstration.steps;
    assert.ok(captured.some(step => step.kind === 'input' && step.value === 'office paper' && step.target?.selector));
    assert.ok(captured.some(step => step.kind === 'input' && step.sensitive && step.value === undefined));
    assert.doesNotMatch(JSON.stringify(captured), /fixture-private|程序触发按钮/);
    await run("input('#browser-recording-title','未保存的演示')");
    await click('[data-panel-tab=browser]');
    await waitFor('the browser is usable with an editor tab parked', () => view.getVisible());
    await openOptions();
    await click('#browser-option-recording');
    await check('settings can continue a pending recording', "q('#browser-recording-settings #browser-start-demonstration')?.textContent === '继续录制'");
    await click('#browser-start-demonstration');
    await check('continuing returns to recording controls', "q('#browser-record-pause:enabled') && !q('#browser-recording-settings[open]')");
    await click('#browser-demo-button');
    await check('continuing a recording retains its unsaved title', "q('[data-panel-tab=recording][aria-selected=true]') && q('#browser-recording-title')?.value === '未保存的演示'");
    await click('[data-panel-tab=browser]');
    await click('[data-panel-tab=recording]');
    await check('switching tabs preserves unsaved edits', "q('#browser-recording-title')?.value === '未保存的演示'");
    await click('#browser-close-recording-review');
    await check('closing the editor returns to the browser', "!q('[data-panel-tab=recording]') && q('#browser-demo-button')?.checkVisibility()");
    await click('#browser-demo-button');
    await check('reopening shows the recording without unsaved edits', "q('#browser-recording-title')?.value === ''");
    await run(`(() => {
      input('#browser-recording-title','已整理的演示');
      input('#browser-recording-note','演示整体说明');
      input('[data-step=click] [data-recording-step-note]','点击步骤备注');
      input('[data-step=input] [data-recording-step-value]','reviewed paper');
    })()`);
    await click('#browser-add-demo');
    await check('edited recording is added to the draft and closes its tab', `
      !q('[data-panel-tab=recording]') && ['已整理的演示', '演示整体说明', '演示按钮', '点击步骤备注', 'reviewed paper'].every(text => q('#prompt').value.includes(text)) &&
      !(await window.harness.browser.state()).demonstration.steps.length
    `);
    await run("input('#prompt','')");
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))');
    await waitFor('webpage restored after recording', () => view.getVisible());
    await page.executeJavaScript("document.getElementById('recording-sample').remove(); document.getElementById('recording-fields').remove(); void 0");
    page.focus();
    const popupClosed = await verifyLoginPopup(page, owner, new URL(base).origin);
    for (const address of ['file:///local', 'javascript:void(0)', 'https://user:pass@localhost/']) {
      assert.equal(await run('window.harness.browser.navigate(' + JSON.stringify(address) + ', "' + firstId + '")'), false);
    }
    assert.equal(page.getURL(), base + '1');
    await page.executeJavaScript("document.body.dataset.marker='original';document.querySelector('#next').click()", true);
    await popupClosed();
    await loaded(2);
    const popup = windows.flatMap(win => win.contentView.children).find((child): child is WebContentsView =>
      child instanceof WebContentsView && child.webContents.getURL() === base + '2');
    assert.ok(popup);
    const popupPage = popup.webContents;
    await waitFor('popup in separate tab', () => popup.getVisible() && !view.getVisible() && page.isAudioMuted());
    assert.equal(page.getURL(), base + '1');
    assert.equal(BrowserWindow.getAllWindows().length, windows.length);
    assert.equal(await run("window.harness.browser.navigate('" + base + "3', '" + firstId + "')"), false);
    await page.executeJavaScript("document.querySelector('#next').click()", true);
    assert.equal((await state()).tabs.length, 2);
    await capture('desktop-browser-tabs.png');
    // Keep a composited surface without taking over the visible desktop.
    popupPage.setBackgroundThrottling(false);
    owner.setOpacity(0.01);
    owner.setIgnoreMouseEvents(true);
    owner.setSkipTaskbar(true);
    owner.showInactive();
    try {
      await verifyEvidence({ run, click, check, capture }, popupPage, page, popup);
    } finally {
      popupPage.setBackgroundThrottling(true);
    }
    await changeLimit(1);
    assert.equal((await state()).tabs.length, 2);
    await click(firstTab);
    await loaded(1);
    await waitFor('original page retained', () => view.getVisible() && !popup.getVisible() && popupPage.isAudioMuted());
    assert.equal(await page.executeJavaScript('document.body.dataset.marker'), 'original');
    await verifyBrowserAnnotation({ run, click, check }, owner, view);
    await verifyBrowserImport({ run }, owner, view, 'window.harness.browser.imports', browserDirectory);
    await verifyBrowserOptions({ run, click, check }, view, openOptions, closeOptions);
    await page.executeJavaScript("document.querySelector('#next').click()", true);
    await check('no popup over capacity', "q('#browser-capacity')?.checkVisibility() && document.querySelectorAll('[data-browser-tab]').length === 2");
    await click('[data-browser-tab][data-selected=false] button:last-child');
    await waitFor('background page closed', () => popupPage.isDestroyed() && view.getVisible());
    await click('#panel-home');
    await check('no extra blank or browser tab over capacity', "q('#browser-capacity')?.checkVisibility() && !q('#launch-url') && " +
      "q('[data-browser-tab][data-selected=true]') && (await window.harness.browser.state()).tabs.length === 1");
    await changeLimit(20);
    await click(firstTab);
    await waitFor('return to original tab', () => view.getVisible());
    await run("input('#browser-url','" + base + "2')");
    await click('#browser-go');
    await loaded(2);
    await click('#browser-back');
    await loaded(1);
    await click('#browser-forward');
    await loaded(2);
    const before = visits;
    const beforeReload = await state();
    await click('#browser-reload');
    await waitFor('browser refresh', () => visits > before);
    await loaded(2);
    assert.equal(await run(`window.harness.browser.options.command(${JSON.stringify({ tabId: firstId,
      url: beforeReload.url, revision: beforeReload.documentRevision, type: 'zoom', factor: 1.4 })}).then(result => result.ok)`), false);
    await check('committed browser history follows navigation order', `
      JSON.stringify((await window.harness.browser.state()).recent.filter(item =>
        item.url.startsWith(${JSON.stringify(base)}) && item.url !== ${JSON.stringify(base + sitePath)}).map(item => item.url)) ===
        ${JSON.stringify(JSON.stringify([base + '2', base + '1']))}`);
    await click('#nav-settings');
    await check('browser settings overlay', "q('#model-settings[open]')");
    await waitFor('hide browser behind settings', () => !view.getVisible());
    await click('#close-settings');
    await waitFor('restore browser after settings', () => view.getVisible());
    await click('#nav-home');
    await click('#panel-expand');
    await check('browser fills collapsed shell', "!q('#session-list') && q('.panel[data-full=true]')");
    await waitFor('the same browser page is visible in the collapsed shell', () => view.getVisible() && !page.isAudioMuted());
    await click('#panel-expand');
    await click('#nav-home');
    await check('restore chat sidebar', "q('#session-list') && q('.panel[data-full=false]')");
    await click('#panel-home');
    await click('#tool-chat');
    await check('temporary chat before browser toggle', "q('#side-prompt:enabled')");
    await click('#panel-home');
    await click('#tool-terminal');
    await check('terminal tab before reconfiguration', "q('[data-panel-tab=terminal]')");
    await click('[data-panel-tab=browser]');
    await waitFor('return to original page', () => view.getVisible());
    const conversation = await run<string>('(await window.harness.state()).sessionId');
    await run("input('#prompt','保留未发送的内容')");
    await page.executeJavaScript("document.body.dataset.marker = 'keep-page'");
    for (const [plugin, enabled] of [
      ['ask-user-question', false], ['ask-user-question', true], ['browser-control', false], ['browser-control', true],
    ] as const) {
      await click('#nav-plugins');
      await check('Harness loaded the extension card', `q('[data-plugin-id=${plugin}]')`);
      const group = '.plugin-hub-group-header button[aria-expanded=false]';
      if (await run<boolean>(`!!q(${JSON.stringify(group)})?.checkVisibility()`)) await click(group);
      const toggle = '[data-plugin-id=' + plugin + '] [role=switch]';
      await check('browser settings accessible', "q('" + toggle + ":enabled')?.checkVisibility()");
      await click(toggle);
      await check('plugin registration changed: ' + plugin, "q('" + toggle + ":enabled')?.getAttribute('aria-checked') === '" + enabled + "'" +
        " && q('[data-plugin-id=" + plugin + "]')?.dataset.registered === '" + enabled + "'");
      await click('#nav-home');
      await check('host tools removed and draft retained',
        "!q('[data-panel-tab=chat], [data-panel-tab=terminal]') && q('#prompt:enabled')?.value === '保留未发送的内容'");
      assert.equal(await run('(await window.harness.state()).sessionId'), conversation);
      await waitFor('same browser page after plugin change', () => !page.isDestroyed() &&
        view.getVisible() && page.getURL() === base + '2');
      assert.equal(await page.executeJavaScript('document.body.dataset.marker'), 'keep-page');
    }
    await run("input('#prompt','')");
    await click('#nav-settings');
    await check('open model settings', "q('#settings-model')");
    await click('#settings-model');
    await click('#save-model');
    await check('model settings retain the browser plugin selection',
      "!q('#model-settings') && q('#prompt:enabled')");
    assert.ok(await run<boolean>("(await window.harness.state()).registeredTools?.includes('browser')"));
    await waitFor('page survives same connection', () => !page.isDestroyed() && view.getVisible());
    await click('[data-testid=toggle-workspace]');
    await waitFor('hide collapsed browser', () => !view.getVisible() && page.isAudioMuted());
    await click('[data-testid=toggle-workspace]');
    await waitFor('restore existing browser tab', () => view.getVisible() && page.getURL() === base + '2');
    await click('#panel-home');
    await check('recent site', "q('" + first + " .recent-pin')");
    await check('recent visit reuses its site image', `q('${first} .site-favicon')?.naturalWidth === 1 &&
      q('${first} .site-favicon').src === ${JSON.stringify(favicon)}`);
    await waitFor('background browser muted', () => !view.getVisible() && page.isAudioMuted());
    await run("q('" + first + " .recent-open').dispatchEvent(new MouseEvent('contextmenu'," +
      "{bubbles:true,cancelable:true,clientX:300,clientY:300,button:2}))");
    const pinItem = first + ' .recent-menu:popover-open button:nth-child(2)';
    await check('recent sites context menu', "q('" + pinItem + "')?.checkVisibility()");
    await click(pinItem);
    await check('pinned site', "q('" + first + ' .recent-pin[aria-pressed="true"]' + "')");
    await click(first + ' .recent-open');
    await loaded(1);
    assert.equal(page.getURL(), base + '2');
    assert.equal((await state()).tabs.length, 2);
    await click('#panel-close');
    await loaded(2);
    await waitFor('closing current returns to existing page', () => view.getVisible());
    for (const query of ['?X-Amz-Signature=example', '?s%69g=example', '#/login?X-Goog-Signature=example']) {
      const signed = base + 'login' + query;
      await run('window.harness.browser.navigate(' + JSON.stringify(signed) + ', "' + firstId + '")');
      await check('signed URL opens', "(await window.harness.browser.state()).url === '" + signed +
        "' && (await window.harness.browser.state()).title.startsWith('项目资料 /login') && !(await window.harness.browser.state()).loading");
      assert.equal((await state()).recent.some(item => item.url === signed), false);
    }
    for (let id = 3; id <= 10; id++) {
      await run("input('#browser-url','" + base + id + "')");
      await click('#browser-go');
      await loaded(id);
    }
    await click('#panel-home');
    await check('recent limit after final navigation commits', "document.querySelectorAll('[data-recent-url]').length === 8 && " +
      "q('[data-recent-url=\"" + base + "10\"]')");
    const recent = (await state()).recent;
    assert.deepEqual(recent.map(item => item.url), [1, 10, 9, 8, 7, 6, 5, 4].map(id => base + id));
    const persisted = () => JSON.parse(readFileSync(resolve(browserDirectory, 'browser-visits.json'), 'utf8'));
    const savedVisits = await run<BrowserState['recent']>('window.harness.browser.listHistory()');
    assert.deepEqual(persisted(), savedVisits);
    assert.ok(savedVisits.length > recent.length);
    assert.ok(savedVisits.some(item => item.url === base + '3' && item.lastVisitAt));
    await capture('desktop-browser-recent.png');
    await click(first + ' .recent-delete');
    await check('delete recent site and refill the launcher', "!q('" + first + "') && q('[data-recent-url=\"" + base + "3\"]')");
    assert.deepEqual((await state()).recent.map(item => item.url), [10, 9, 8, 7, 6, 5, 4, 3].map(id => base + id));
    assert.equal(persisted().some((item: BrowserState['recent'][number]) => item.url === base + '1'), false);
    await click('[data-panel-tab=browser]');
    await waitFor('restore background browser', () => view.getVisible());
    await click('#panel-close');
    await waitFor('destroy closed browser', () => page.isDestroyed());
    const launcherReady = "!q('[data-panel-tab=browser]') && (!q('[data-testid=right-workspace]') || q('#launch-url')?.checkVisibility())";
    await check('close the last browser before visiting icon fixtures', launcherReady);
    await showLauncher({ run, click, check });
    const oldVisit = base + 'older-visit';
    const inlineVisit = base + 'inline-icon';
    await run(`input('#launch-url', ${JSON.stringify(oldVisit)})`);
    await click('#launch-go');
    await check('record a visit without a site image', `(await window.harness.browser.state()).recent.some(item =>
      item.url === ${JSON.stringify(oldVisit)} && !item.faviconUrl)`);
    legacyIconAvailable = true;
    await click('#panel-close');
    await check('close the visit used for icon backfill', launcherReady);
    await showLauncher({ run, click, check });
    await check('launcher fills a missing image for an existing visit',
      `q('[data-recent-url="${oldVisit}"] .site-favicon')?.naturalWidth === 1`);
    assert.equal(persisted().find((item: BrowserState['recent'][number]) => item.url === oldVisit)?.faviconUrl, favicon);
    await run(`input('#launch-url', ${JSON.stringify(inlineVisit)})`);
    await click('#launch-go');
    await check('tab accepts a percent-encoded SVG website icon',
      "q('[data-panel-tab=browser] .site-favicon')?.naturalWidth === 24 && " +
      "q('[data-panel-tab=browser] .site-favicon').src.startsWith('data:image/svg+xml;base64,')");
    for (const fixture of [oldVisit, inlineVisit]) await run(`window.harness.browser.history(${JSON.stringify(fixture)}, 'delete')`);
    legacyIconAvailable = false;
    await click('#panel-close');
    await check('close the inline icon fixture', launcherReady);
    await showLauncher({ run, click, check });
    const chooseSearch = (provider: string) => run("(() => { const select = q('#browser-search-engine'); select.value = " +
      JSON.stringify(provider) + "; select.dispatchEvent(new Event('change', { bubbles: true })); })()");
    const presetRequests: URL[] = [];
    // Exercise the actual embedded navigation and result loading without going online.
    const resolveHost = network.resolveHost;
    network.resolveHost = (hostname, options) => /^(?:www\.baidu\.com|www\.google\.com)$/.test(hostname)
      ? Promise.resolve({ endpoints: [{ address: '127.0.0.1', family: 'ipv4' }] })
      : resolveHost.call(network, hostname, options);
    network.protocol.handle('https', request => {
      const url = new URL(request.url);
      if (url.pathname === '/favicon.ico')
        return new Response(new Uint8Array(Buffer.from(png, 'base64')), { headers: { 'content-type': 'image/png' } });
      if (url.pathname === '/s' || url.pathname === '/search') presetRequests.push(url);
      return new Response('<title>搜索结果</title>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    });
    try {
      assert.equal(await run('(await window.harness.preferences()).browserSearchTemplate'), null);
      await run("input('#launch-url','浏览器 查找')");
      await click('#launch-go');
      await check('first keyword offers search engines', "q('#launch-search-choices [data-search-provider=baidu]:enabled') && " +
        "q('#launch-search-choices [data-search-provider=google]:enabled') && !q('#launch-url[aria-invalid=true]')");
      assert.equal(presetRequests.length, 0);
      assert.deepEqual(searches, []);
      await capture('desktop-browser-search-engines.png');
      await click('#launch-search-choices [data-search-provider=baidu]');
      await check('Baidu results opened in the embedded browser', "q('#browser-url')?.title.startsWith('https://www.baidu.com/s?') && " +
        "(await window.harness.browser.state()).title === '搜索结果'");
      assert.equal(presetRequests.length, 1);
      assert.equal(presetRequests[0].origin, 'https://www.baidu.com');
      await check('Baidu fixture icon is stored locally', "(await window.harness.browser.state()).recent.some(item => item.url.startsWith('https://www.baidu.com/s?') && item.faviconUrl)");
      assert.equal(presetRequests[0].searchParams.get('wd'), '浏览器 查找');
      const presetTab = (await state()).activeId;

      await openProxy();
      await check('first search saved its provider', "q('#browser-search-engine')?.value === 'baidu' && !q('#browser-search-save')");
      await chooseSearch('google');
      await check('settings switched to Google', "q('#browser-search-engine:enabled')?.value === 'google' && " +
        "(await window.harness.preferences()).browserSearchTemplate === 'https://www.google.com/search?q={query}'");
      await click('#close-settings');
      await run("input('#browser-url','26')");
      await click('#browser-go');
      await check('Google search in existing tab', "q('#browser-url')?.title === 'https://www.google.com/search?q=26' && " +
        "(await window.harness.browser.state()).title === '搜索结果'");
      assert.equal(presetRequests.length, 2);
      assert.equal(presetRequests[1].href, 'https://www.google.com/search?q=26');
      assert.equal((await state()).activeId, presetTab);
      await check('Google fixture icon is stored locally', "(await window.harness.browser.state()).recent.some(item => item.url === 'https://www.google.com/search?q=26' && item.faviconUrl)");
      await click('#panel-close');
      await check('preset search tab closed', "!q('[data-panel-tab=browser]')");
      await showLauncher({ run, click, check });
    } finally {
      network.protocol.unhandle('https');
      network.resolveHost = resolveHost;
    }

    await openProxy();
    await chooseSearch('custom');
    await run(`input('#browser-search-template', ${JSON.stringify(base + '{query}')})`);
    await click('#browser-search-save');
    await check('reject search template without a query parameter', "q('#browser-search-template[aria-invalid=true]')");
    const template = base + 'search?source=fixture&q={query}';
    await run(`input('#browser-search-template', ${JSON.stringify(template)})`);
    await click('#browser-search-save');
    await check('saved browser search provider', "q('#browser-search-save:disabled') && " +
      `(await window.harness.preferences()).browserSearchTemplate === ${JSON.stringify(template)}`);
    await click('#close-settings');
    await run("input('#launch-url','http://fixture@127.0.0.1/')");
    await check('credential URL typed in the launcher', "q('#launch-go:enabled')");
    await click('#launch-go');
    await check('credential URL is not treated as a search', "q('#launch-url[aria-invalid=true]')");
    const term = '北 京 &符号+#';
    await run(`input('#launch-url', ${JSON.stringify(term)})`);
    await check('search query typed in the launcher', "q('#launch-go:enabled')");
    await click('#launch-go');
    await check('launcher search renders through embedded browser', "q('#browser-url')?.title.startsWith('" + base +
      "search?') && !(await window.harness.browser.state()).loading");
    const searchTab = (await state()).activeId;
    await run("input('#browser-url','138')");
    await check('number typed in the existing tab', "q('#browser-url').value === '138'");
    await click('#browser-go');
    await check('existing tab searches a bare number', "q('#browser-url')?.title.endsWith('q=138') && " +
      "!(await window.harness.browser.state()).loading");
    assert.equal((await state()).activeId, searchTab);
    assert.deepEqual(searches, [term, '138']);
    await run(`input('#browser-url', ${JSON.stringify(base + '2')})`);
    await click('#browser-go');
    await loaded(2);
    assert.deepEqual(searches, [term, '138']);
    await openProxy();
    assert.equal(await run("q('#browser-search-template').value"), template);
    await chooseSearch('off');
    await check('disable configured search provider', "q('#browser-search-engine:enabled')?.value === 'off' && " +
      "(await window.harness.preferences()).browserSearchTemplate === ''");
    await click('#close-settings');
    await click('#panel-close');
    await check('close the search tab', "!q('[data-panel-tab=browser]')");
    await showLauncher({ run, click, check });
    await run("input('#launch-url','暂停 搜索')");
    await click('#launch-go');
    await check('disabled search keeps only address navigation', "q('#launch-url[aria-invalid=true]') && !q('#launch-search-choices')");
    assert.deepEqual(searches, [term, '138']);

    await openProxy();
    await click('#manage-browser-history');
    await check('history management works without an open web tab',
      "q('#browser-history-page') && document.activeElement === q('#history-search') && q('#browser-history-clear:enabled')");
    await run("input('#history-search','项目资料 /10')");
    const historyRow = `[data-history-url="${base}10"]`;
    await check('history search only shows matching visits', `q('${historyRow}') && document.querySelectorAll('[data-history-url]').length === 1`);
    await click(historyRow + ' input[type=checkbox]');
    await click('#browser-history-delete-selected');
    await check('delete selected browsing record', `!q('${historyRow}') && !(await window.harness.browser.listHistory()).some(item => item.url === '${base}10')`);
    await run("input('#history-search','项目资料 /8')");
    const openHistoryRow = `[data-history-url="${base}8"] .browser-record-site`;
    await check('filtered history offers a page to reopen', `q('${openHistoryRow}:enabled')`);
    await click(openHistoryRow);
    await loaded(8);
    await check('history page opens in the sidebar after settings closes', "!q('#model-settings')");
    await click('#panel-close');
    await check('close page reopened from history', "!q('[data-panel-tab=browser]')");
    await showLauncher({ run, click, check });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

interface ToolHarness extends Harness {
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
}

export async function verifyBrowserTools({ run, click, check, send, reply, capture }: ToolHarness) {
  const requestedPaths = new Set<string>();
  const server = createServer(async (req, res) => {
    if (req.url) requestedPaths.add(req.url);
    if (req.url === '/first') await delay(1000);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    if (req.url === '/embedded-tool-review') {
      return res.end('<!doctype html><input id="text" aria-label="报表筛选" />' +
        '<button id="show" type="button" onclick="document.getElementById(&quot;result&quot;).textContent=' +
        'document.getElementById(&quot;text&quot;).value">查看报表</button><output id="result"></output>' +
        '<form action="/embedded-tool-review" onsubmit="event.preventDefault(); const out=event.target.querySelector(&quot;output&quot;);' +
        'out.value=event.target.stock.value + &quot;:&quot; + event.submitter.id;out.dataset.count=Number(out.dataset.count || 0)+1">' +
        '<input name="stock" size="8" aria-label="库存搜索" /><button id="submit-stock" type="submit">确认</button><output></output></form>' +
        '<table id="report-grid"><tr><th>项目</th><th>数量</th></tr><tr><td>样本</td><td>2</td></tr></table>' +
        '<button style="position:absolute;top:400px">下方控件</button>');
    }
    res.end('<!doctype html><title>工具验收</title><p>核对库存</p><p hidden>hidden-marker</p>' +
      '<label for="q">检索词</label><input id="q" value="unshared-marker">' +
      '<button id="apply">执行查询</button><output id="result"></output>' +
      '<p><input type="password" placeholder="restricted-marker" value="private-marker"></p>' +
      '<label for="group">分组</label><select id="group"><option>全部</option>' +
      '<option value="opaque-marker">办公</option><option disabled>disabled-marker</option>' +
      '<option hidden>hidden-marker</option><option>同名</option><option>同名</option></select>' +
      '<div style="position:absolute;right:0;transform:translateX(70%);white-space:nowrap">visible start offscreen-marker</div>' +
      '<div style="height:150vh"></div><p>下方区域</p>' +
      '<script>document.getElementById("q").onkeydown=e=>document.body.dataset.key=e.key;' +
      'document.getElementById("group").onchange=e=>document.body.dataset.choice=e.target.selectedOptions[0].label;' +
      'document.getElementById("apply").onclick=()=>document.getElementById("result").textContent=' +
      'document.getElementById("q").value</script>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const endpoint = server.address();
    assert.ok(endpoint && typeof endpoint === 'object');
    const site = 'http://127.0.0.1:' + endpoint.port;
    let turn = 0;
    const pageReady = (path: string) => check('browser at ' + path,
      "(await window.harness.browser.state()).url === '" + site + path +
      "' && (await window.harness.browser.state()).title === '工具验收' && !(await window.harness.browser.state()).loading");
    async function propose(kind: string, input: object, expected = '', thenSnapshot = false) {
      const args = kind === 'navigate' ? { action: kind, ...input } : { action: 'act', request: { kind, ...input } };
      await send('browser-test ' + JSON.stringify({ name: 'browser', args, thenSnapshot }));
      await check('approval for ' + kind, "q('#allow-once:enabled') && q('#approval-path').textContent.startsWith('" +
        site + "/') && q('#approval-content').textContent.includes(" + JSON.stringify(expected) + ')');
    }
    async function finish(allow: boolean, success = allow) {
      await click(allow ? '#allow-once' : '#deny-once');
      await reply(++turn);
      const result = (await run<Snapshot>('window.harness.state()')).messages.at(-2);
      assert.ok(result?.role === 'tool');
      assert.equal(!!result.isError, !success, 'Unexpected browser result at turn ' + turn + ': ' + result.text);
      return result.text;
    }
    async function revoked() {
      await reply(++turn);
      const result = (await run<Snapshot>('window.harness.state()')).messages.at(-2);
      assert.ok(result?.role === 'tool' && result.isError, result?.text);
    }

    const sidebar = "q('[data-testid=toggle-workspace][aria-expanded=true]')";
    const emptyBrowser = '(await window.harness.browser.state()).tabs.length === 0';
    if (await run<boolean>('!!' + sidebar)) await click('#panel-hide');
    await check('browser is closed before first use', '!' + sidebar + ' && ' + emptyBrowser);
    await propose('navigate', { url: site + '/denied-first' }, '/denied-first');
    await check('pending first navigation has no open tab', '!' + sidebar + ' && ' + emptyBrowser);
    assert.equal(requestedPaths.has('/denied-first'), false);
    const tool = `(() => {
      const calls = Array.from(document.querySelectorAll('.chat-tool > summary strong'));
      return calls.findLast(title => title.textContent === 'browser')?.closest('details');
    })()`;
    await run(`${tool}?.querySelector('summary[aria-expanded=false]')?.click()`);
    await check('browser tool card shows the recorded navigation arguments', `(() => {
      const code = ${tool}?.querySelector('.process-summary__tool-args pre');
      if (!code) return false;
      const args = JSON.parse(code.textContent);
      return args.action === 'navigate' && args.url === ${JSON.stringify(site + '/denied-first')};
    })()`);
    await finish(false);
    await check('denial leaves browser closed', '!' + sidebar + ' && ' + emptyBrowser);
    assert.equal(requestedPaths.has('/denied-first'), false);

    await propose('navigate', { url: site + '/superseded-first' }, '/superseded-first');
    await click('[data-testid=toggle-workspace]');
    await check('manual launcher remains available during approval', "q('#launch-url')?.checkVisibility()");
    await run(`input('#launch-url', ${JSON.stringify(site + '/manual')})`);
    await click('#launch-go');
    await pageReady('/manual');
    await check('manual browser tab is selected', "q('#panel-close')?.checkVisibility()");
    await click('#panel-close');
    await check('manual tab closed before resolving stale approval', emptyBrowser);
    await revoked();
    await check('stale approval cannot revive a first navigation', emptyBrowser);
    assert.equal(requestedPaths.has('/superseded-first'), false);

    if (await run<boolean>('!!' + sidebar)) await click('#panel-hide');
    await propose('navigate', { url: site + '/first' }, '/first', true);
    await check('first allowed navigation still waits for user consent', '!' + sidebar + ' && ' + emptyBrowser);
    assert.equal(requestedPaths.has('/first'), false);
    const navigation = await run<Snapshot>('window.harness.state()');
    assert.ok(navigation.runId && navigation.approval);
    await click('#allow-once');
    await check('model requests a separate snapshot approval in the same turn', `await (async () => {
      const next = await window.harness.state();
      return next.runId === ${JSON.stringify(navigation.runId)} && next.approval?.kind === 'browser' &&
        next.approval.id !== ${JSON.stringify(navigation.approval.id)} && next.approval.path === ${JSON.stringify(site + '/first')} &&
        q('#approval-content')?.textContent.includes('可见文字') && q('#allow-once:enabled');
    })()`);
    const pending = (await run<Snapshot>('window.harness.state()')).messages;
    const opened = pending.findLast(row => row.role === 'tool' && row.toolName === 'browser' && row.text);
    assert.ok(opened && !opened.isError);
    assert.match(opened.text, /first browser tab is ready/);
    assert.doesNotMatch(opened.text, /核对库存|执行查询/);
    assert.equal(requestedPaths.has('/first'), true);
    await check('approved first navigation reveals the browser', sidebar + " && q('#browser-more')?.checkVisibility()");
    const view = BrowserWindow.getAllWindows().flatMap(win => win.contentView.children).find((child): child is WebContentsView =>
      child instanceof WebContentsView && child.webContents.getURL() === site + '/first');
    assert.ok(view);
    await waitFor('native browser view revealed after first navigation', () => view.getVisible());
    const page = view.webContents;
    const value = () => page.executeJavaScript("document.querySelector('#q').value");
    const snapshot = await finish(true);
    assert.ok(snapshot.includes('核对库存'));
    assert.doesNotMatch(snapshot, /(?:hidden|private|restricted|unshared|disabled|opaque|offscreen)-marker|下方区域/);
    const controls: { ref: string; kind: string; label: string; options?: string[] }[] = JSON.parse(snapshot).controls;
    const field = controls.find(item => item.kind === 'field' && item.label === '检索词');
    const button = controls.find(item => item.kind === 'button' && item.label === '执行查询');
    const group = controls.find(item => item.kind === 'select' && item.label === '分组');
    assert.ok(field && button && group && controls.length === 3);
    assert.deepEqual(group.options, ['全部', '办公']);
    await propose('fill', { ref: field.ref, text: '未批准' }, '未批准');
    await finish(false);
    assert.equal(await value(), 'unshared-marker');
    const text = '资料 "A" <b>核对</b>';
    await propose('fill', { ref: field.ref, text }, '核对');
    assert.equal(await value(), 'unshared-marker');
    await capture('desktop-browser-approval.png');
    await finish(true);
    assert.equal(await value(), text);
    await propose('press', { ref: field.ref, key: 'Enter' }, 'Enter');
    assert.equal(await page.executeJavaScript('document.body.dataset.key'), undefined);
    await finish(true);
    assert.equal(await page.executeJavaScript('document.body.dataset.key'), 'Enter');
    await propose('select', { ref: group.ref, option: '办公' }, '办公');
    assert.equal(await page.executeJavaScript('document.body.dataset.choice'), undefined);
    await finish(true);
    assert.equal(await page.executeJavaScript('document.body.dataset.choice'), '办公');
    await propose('select', { ref: group.ref, option: '全部' }, '全部');
    await page.executeJavaScript('document.querySelector("#group").options[0].value = "different"');
    await finish(true, false);
    assert.equal(await page.executeJavaScript('document.body.dataset.choice'), '办公');
    await propose('click', { ref: button.ref }, '执行查询');
    await finish(true);
    assert.equal(await page.executeJavaScript("document.querySelector('#result').textContent"), text);
    await propose('click', { ref: button.ref }, '执行查询');
    await page.executeJavaScript('(() => { const original = document.querySelector("#apply");' +
      'const replacement = original.cloneNode(true); replacement.onclick = () => document.body.dataset.replaced = "yes";' +
      'original.replaceWith(replacement); })()');
    await finish(true, false);
    assert.equal(await page.executeJavaScript('document.body.dataset.replaced'), undefined);
    await propose('fill', { ref: field.ref, text: '过期请求' }, '过期请求');
    await page.loadURL(site + '/changed');
    await pageReady('/changed');
    await revoked();
    assert.equal(await value(), 'unshared-marker');
    await propose('navigate', { url: site + '/approved' }, '/approved');
    assert.equal(page.getURL(), site + '/changed');
    await finish(true);
    await pageReady('/approved');
    await propose('scroll', { direction: 'down' });
    assert.equal(await page.executeJavaScript('scrollY'), 0);
    await finish(true);
    assert.ok(await page.executeJavaScript('scrollY > 0'));
    await propose('scroll', { direction: 'up' });
    await finish(true);
    assert.equal(await page.executeJavaScript('scrollY'), 0);
    // Re-selecting even the same document after a tab switch must not revive its grant.
    await click('#panel-home');
    await run("input('#launch-url','" + site + "/approved')");
    await click('#launch-go');
    await check('second browser tab', "document.querySelectorAll('[data-browser-tab]').length === 2");
    await waitFor('second page active', () => !view.getVisible());
    await click('[data-panel-tab=browser]');
    await waitFor('first approved page restored', () => view.getVisible());
    await propose('navigate', { url: site + '/wrong' }, '/wrong');
    await click('[data-browser-tab][data-selected=false] [data-panel-tab]');
    await waitFor('switch away during approval', () => !view.getVisible());
    await click('[data-panel-tab=browser]');
    await waitFor('switch back during approval', () => view.getVisible());
    await revoked();
    assert.equal(page.getURL(), site + '/approved');
    await click('[data-browser-tab][data-selected=false] button:last-child');
    await click('#panel-home');
    await waitFor('hidden browser before model request', () => !view.getVisible());
    await send('browser-test ' + JSON.stringify({ name: 'browser', args: { action: 'snapshot' } }));
    await reply(++turn);
    assert.equal((await run<Snapshot>('window.harness.state()')).messages.at(-2)?.isError, true);
    await click('[data-panel-tab=browser]');
    await check('tool browser visible', "q('#panel-close') && q('#new-session:enabled')");
    const control = 'window.harness.browser.control';
    const previous = await run<string>('(await window.harness.state()).sessionId');
    await send('browser-test ' + JSON.stringify({ name: 'browser', args: { action: 'status' } }));
    await reply(++turn);
    const status = (await run<Snapshot>('window.harness.state()')).messages.at(-2);
    assert.equal(JSON.parse(status!.text).browser, 'embedded');
    await send('browser-test ' + JSON.stringify({ name: 'browser', args: { action: 'status', browser: 'chrome' } }));
    await reply(++turn);
    const chromeStatus = (await run<Snapshot>('window.harness.state()')).messages.at(-2);
    assert.equal(JSON.parse(chromeStatus!.text).browser, 'chrome');
    await propose('navigate', { url: site + '/cancel-on-switch' }, '/cancel-on-switch');
    await run(`${control}.setEmbeddedAllowed(false)`);
    await reply(++turn);
    await check('disabling built-in control defaults to Chrome and withdraws old approval', `
      !q('#pending-approval') && (await ${control}.state(${JSON.stringify(previous)})).effective === 'chrome'`);
    assert.equal(requestedPaths.has('/cancel-on-switch'), false);
    assert.equal(page.getURL(), site + '/approved');
    await send('browser-test ' + JSON.stringify({ name: 'browser', args: { action: 'act', browser: 'embedded',
      request: { kind: 'evaluate', fn: 'data => data.text' },
    } }));
    await revoked();
    await check('disabled embedded control rejects script evaluation before approval', "!q('#pending-approval')");
    await run(`${control}.setEmbeddedAllowed(true)`);
    await check('enabled built-in control restores the default route', `(await ${control}.state(${JSON.stringify(previous)})).effective === 'embedded'`);
    await waitFor('original native page retained after both target switches', () => view.getVisible() && view.webContents === page);
    async function toolRequest(args: Record<string, unknown>, approvalText: string) {
      await send('browser-test ' + JSON.stringify({ name: 'browser', args }));
      await check('approval for ' + String(args.action), 'q(\'#allow-once:enabled\') && q(\'#approval-content\').textContent.includes(' +
        JSON.stringify(approvalText) + ')');
      return finish(true);
    }
    const tabsResult = JSON.parse(await toolRequest({ action: 'tabs' }, '标签页')) as {
      tabs: { targetId: string; url: string }[];
    };
    assert.equal(tabsResult.tabs.length, 1);
    const first = tabsResult.tabs[0];
    assert.equal(first.url, site + '/approved');
    const scopedText = JSON.parse(await toolRequest({ action: 'text', selector: 'p', targetId: first.targetId }, '可见文字'));
    assert.equal(scopedText.text, '核对库存');
    await page.executeJavaScript(`{
      const pane = document.createElement('section');
      pane.id = 'tool-scroll-pane';
      pane.style.cssText = 'position:fixed;top:8px;right:8px;width:140px;height:64px;overflow:auto;background:white;z-index:20';
      pane.innerHTML = '<div style="height:250px"></div><button>定位库存</button>';
      document.body.append(pane);
      pane.scrollTop = pane.scrollHeight;
    }`);
    try {
      const scrolledSnapshot = JSON.parse(await toolRequest({ action: 'snapshot', query: '定位库存', targetId: first.targetId }, '定位库存'));
      const stockButton = scrolledSnapshot.controls.find((control: { label: string; ref: string }) => control.label === '定位库存');
      assert.ok(stockButton);
      await page.executeJavaScript('document.querySelector("#tool-scroll-pane").scrollTop = 0');
      const scrolled = JSON.parse(await toolRequest({ action: 'act', request: {
        kind: 'scrollIntoView', ref: stockButton.ref, targetId: first.targetId,
      } }, '定位库存'));
      assert.deepEqual(scrolled, { inViewport: true });
      assert.ok(await page.executeJavaScript('document.querySelector("#tool-scroll-pane").scrollTop > 0'));
    } finally {
      await page.executeJavaScript('document.querySelector("#tool-scroll-pane")?.remove()');
    }
    const queried = JSON.parse(await toolRequest({ action: 'snapshot', query: '检索词', targetId: first.targetId }, '检索词'));
    assert.equal(queried.controls.length, 1);
    assert.equal(queried.controls[0].label, '检索词');
    const typed = JSON.parse(await toolRequest({ action: 'act', request: {
      kind: 'type', ref: queried.controls[0].ref, text: '新的查询', targetId: first.targetId,
    } }, '新的查询'));
    assert.equal(typed.typed, true);
    await toolRequest({ action: 'act', request: { kind: 'click', text: '执行查询', targetId: first.targetId } }, '执行查询');
    const waited = JSON.parse(await toolRequest({ action: 'act', request: {
      kind: 'wait', text: '新的查询', timeoutMs: 200, targetId: first.targetId,
    } }, '新的查询'));
    assert.equal(waited.matched, true);
    const owner = BrowserWindow.getAllWindows().find(window => window.contentView.children.includes(view));
    assert.ok(owner);
    const wasVisible = owner.isVisible();
    if (!wasVisible) owner.showInactive();
    try {
      // Capture needs an allocated display surface. The verification window is
      // normally hidden, while the application’s interactive browser is visible.
      await owner.webContents.capturePage();
      const screenshot = JSON.parse(await toolRequest({ action: 'screenshot', targetId: first.targetId, deliver: true }, '截取网页'));
      assert.equal(screenshot.captured, true);
      await check('delivered screenshot belongs to the current reply', "q('[data-browser-screenshot]')");
      await run("q('[data-browser-screenshot]').scrollIntoView({ block: 'center' })");
      await check('deliver screenshot inline in the assistant reply',
        "q('[data-browser-screenshot] [data-preview]:enabled img')?.naturalWidth > 0");
      await click('[data-browser-screenshot] [data-preview="0"]');
      await check('the actual browser screenshot is previewable', 'q(\'.attachment-preview[open] img\')?.src.startsWith("data:image/png;base64,")');
      await click('.attachment-preview[open] button');
      await click('#chat-summary-toggle');
      await click('#chat-summary [aria-labelledby=chat-summary-deliverables] .session-summary-files li:first-child button');
      await check('the delivered screenshot also opens from the summary outputs',
        "q('#chat-summary .attachment-preview[open] img')?.src.startsWith('data:image/png;base64,')");
      await click('.attachment-preview[open] button');
      await click('#chat-summary button[aria-label=关闭摘要]');
    } finally { if (!wasVisible) owner.hide(); }
    await page.executeJavaScript("console.log('tool console fixture'); console.error('tool error fixture');" +
      "fetch('/tool-diagnostic?secret=fixture-private').then(response => response.text())");
    const messages = JSON.parse(await toolRequest({ action: 'console', targetId: first.targetId }, '控制台'));
    assert.ok(messages.console.some((row: { message: string }) => row.message === 'tool console fixture'));
    const errors = JSON.parse(await toolRequest({ action: 'errors', targetId: first.targetId }, '错误'));
    assert.ok(errors.errors.some((row: { message: string }) => row.message === 'tool error fixture'));
    assert.ok(errors.errors.every((row: { level: string }) => row.level === 'error'));
    const requests = await toolRequest({ action: 'requests', targetId: first.targetId }, '网络请求');
    assert.match(requests, /tool-diagnostic"/);
    assert.doesNotMatch(requests, /fixture-private/);

    const frameOrigin = 'http://localhost:' + endpoint.port;
    const frameUrl = frameOrigin + '/embedded-tool-review';
    await page.executeJavaScript(`new Promise(resolve => {
      const frame = document.createElement('iframe');
      frame.id = 'report-tool-frame';
      frame.style.cssText = 'position:fixed;left:8px;top:110px;width:250px;height:220px;z-index:8';
      frame.onload = resolve;
      frame.src = ${JSON.stringify(frameUrl)};
      document.body.append(frame);
    })`);
    const frame = page.mainFrame.frames.find(candidate => candidate.url === frameUrl);
    assert.ok(frame, 'Expected the separately targeted report frame');
    try {
      const frameTarget = { frame: '#report-tool-frame', frameOrigin, targetId: first.targetId };
      const filled = JSON.parse(await toolRequest({ action: 'act',
        request: { kind: 'frameFill', ...frameTarget, label: '报表筛选', text: '已核对' },
      }, '报表筛选'));
      assert.deepEqual(filled, { action: 'fill', status: 'dispatched' });
      const clicked = JSON.parse(await toolRequest({ action: 'act',
        request: { kind: 'frameClick', ...frameTarget, label: '查看报表' },
      }, '查看报表'));
      assert.deepEqual(clicked, { action: 'click', status: 'dispatched' });
      assert.equal(await frame.executeJavaScript('document.querySelector("#result").textContent'), '已核对');
      await page.executeJavaScript(`new Promise(resolve => {
        const sameOriginFrame = document.querySelector('#report-tool-frame');
        sameOriginFrame.onload = resolve;
        sameOriginFrame.src = ${JSON.stringify(site + '/embedded-tool-review')};
      })`);
      const table = JSON.parse(await toolRequest({ action: 'table', frame: '#report-tool-frame',
        selector: '#report-grid', targetId: first.targetId }, '表格'));
      assert.deepEqual(table.tables[0].rows, [
        [{ text: '项目', header: 'column' }, { text: '数量', header: 'column' }],
        [{ text: '样本' }, { text: '2' }],
      ]);
      const accessibleSource = 'data => data.accessibility.map(item => item.name)';
      const accessible = JSON.parse(await toolRequest({ action: 'act', request: {
        kind: 'evaluate', data: 'accessibility', fn: accessibleSource, frame: '#report-tool-frame', targetId: first.targetId,
      } }, accessibleSource));
      assert.ok(accessible.result.includes('查看报表'));
      assert.ok(!accessible.result.includes('下方控件'));
      const importedForm = page.mainFrame.frames.find(candidate => candidate.url === site + '/embedded-tool-review');
      assert.ok(importedForm);
      const scoped = JSON.parse(await toolRequest({ action: 'snapshot', frame: '#report-tool-frame', targetId: first.targetId }, '同源框架'));
      const stockField = scoped.controls.find((control: { label: string; ref: string }) => control.label === '库存搜索');
      assert.ok(stockField);
      const reported = JSON.parse(await toolRequest({ action: 'act', request: {
        kind: 'type', ref: stockField.ref, text: '42', submit: true, targetId: first.targetId,
      } }, '随后按 Enter'));
      assert.deepEqual(reported, { typed: true, enterDispatched: true, submitRequested: true });
      assert.equal(await importedForm.executeJavaScript('document.querySelector("form output").value'), '42:submit-stock');
      assert.equal(await importedForm.executeJavaScript('document.querySelector("form output").dataset.count'), '1');
      await propose('type', { ref: stockField.ref, text: 'changed', submit: true, targetId: first.targetId }, '随后按 Enter');
      await importedForm.executeJavaScript(`{
        const previous = document.getElementById('submit-stock');
        previous.replaceWith(previous.cloneNode(true));
      }`);
      await finish(true, false);
      assert.equal(await importedForm.executeJavaScript('document.querySelector("input[name=stock]").value'), '42');
      const dataScope = { data: 'table', frame: '#report-tool-frame', selector: '#report-grid', targetId: first.targetId };
      const source = 'data => {\n  const [, row] = data.tables[0].rows;\n  return { count: Number(row[1].text), dom: typeof document, network: typeof fetch };\n}';
      const computed = JSON.parse(await toolRequest({ action: 'act', request: {
        kind: 'evaluate', fn: source, ...dataScope,
      } }, source));
      assert.deepEqual(computed, { result: { count: 2, dom: 'undefined', network: 'undefined' } });
      const deniedSource = 'data => "denied evaluation sentinel"';
      await propose('evaluate', { fn: deniedSource, ...dataScope }, deniedSource);
      assert.doesNotMatch(await finish(false), /denied evaluation sentinel/);
    } finally {
      await page.executeJavaScript('document.querySelector("#report-tool-frame")?.remove()');
    }

    const openedTab = JSON.parse(await toolRequest({ action: 'open', targetUrl: site + '/new-tool-tab' }, '/new-tool-tab'));
    assert.equal(openedTab.opened, true);
    assert.notEqual(openedTab.targetId, first.targetId);
    await pageReady('/new-tool-tab');
    await toolRequest({ action: 'focus', targetId: first.targetId }, '切换到此标签页');
    await pageReady('/approved');
    await toolRequest({ action: 'close', targetId: openedTab.targetId }, '关闭此标签页');
    await check('managed close preserves the remaining page', '(await window.harness.browser.state()).tabs.length === 1');
    const scheduled = 'browser-test ' + JSON.stringify({ name: 'browser', args: { action: 'open', targetUrl: site + '/scheduled' } });
    const draft: ScheduleDraft = { name: 'Browser schedule verification', text: scheduled, at: Date.now() + 60_000,
      rule: { kind: 'once' }, target: 'session', sessionId: previous };
    const document = await run<ScheduleDocument>(`window.harness.schedules(${JSON.stringify(previous)}, {
      type: 'save', draft: ${JSON.stringify(draft)}
    })`);
    const task = document.tasks.find(task => task.name === draft.name);
    assert.ok(task);
    await run(`window.harness.schedules(${JSON.stringify(previous)}, { type: 'run', id: ${JSON.stringify(task.id)} })`);
    await check('scheduled browser requires an independent background approval',
      "q('#allow-once:enabled') && q('#approval-path')?.textContent.includes('后台浏览器')");
    assert.equal(requestedPaths.has('/scheduled'), false);
    const scheduledTab = JSON.parse(await finish(true));
    assert.equal(scheduledTab.url, site + '/scheduled');
    assert.equal(scheduledTab.ready, true);
    assert.equal(requestedPaths.has('/scheduled'), true);
    const foreground = await run<BrowserState>('window.harness.browser.state()');
    assert.equal(foreground.tabs.length, 1, 'A background task must leave the foreground tab list alone');
    assert.equal(foreground.url, site + '/approved');
    await run(`window.harness.schedules(${JSON.stringify(previous)}, { type: 'remove', id: ${JSON.stringify(task.id)} })`);
    await click('#new-session');
    await check('different conversation clears the old tabs', "q('#launch-url') && !q('[data-browser-tab]') && " +
      "(await window.harness.state()).sessionId !== " + JSON.stringify(previous));
    await run("input('#launch-url','" + site + "/fresh')");
    await click('#launch-go');
    await check('new page opened independently', "q('#prompt:enabled') && q('#browser-url')?.title === '" + site + "/fresh' && " +
      "(await window.harness.browser.state()).tabs.length === 1");
    await waitFor('previous conversation page destroyed', () => page.isDestroyed());
    await click('#panel-close');
    await check('new browser closed', "!(await window.harness.browser.state()).tabs.length && !q('[data-testid=right-workspace]')");
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
export async function verifyBrowserFileTools({ run, click, check, send, reply }: ToolHarness, workspace: string) {
  const outside = mkdtempDisposableSync(resolve(workspace, '..', 'external-recording-'));
  let externalRevision: string;
  let downloadRequests = 0;
  const offered = 'download from the approved browser page';
  const inputName = 'browser-upload-fixture.txt';
  const fileText = 'workspace file selected by the browser tool';
  const pdf = resolve(workspace, 'browser-tool-page.pdf');
  const downloaded = resolve(workspace, 'browser-tool-response.txt');
  const server = createServer((req, res) => {
    if (req.url === '/download') {
      downloadRequests++;
      res.setHeader('Content-Disposition', 'attachment; filename="offered.txt"');
      res.end(offered);
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>网页文件验收</title><p>PDF fixture</p>' +
      '<label for="document">上传资料</label><input id="document" type="file">' +
      '<a href="/download">下载资料</a>');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const bound = server.address();
    assert.ok(bound && typeof bound === 'object');
    const url = 'http://127.0.0.1:' + bound.port + '/files';
    writeFileSync(resolve(workspace, inputName), fileText, { flag: 'wx' });
    await click('#home-project');
    await check('browser file tools use the managed workspace picker', "q('#choose-workspace:enabled')");
    await click('#choose-workspace');
    await check('browser file workspace is active', "(await window.harness.modelInfo()).workspace === " +
      JSON.stringify(realpathSync.native(workspace)) + " && q('#prompt:enabled')");
    await click('#new-session');
    await check('browser file tools start in an empty workspace conversation', "q('#prompt:enabled') && !root");

    let turn = 0;
    async function approve(args: object, text: string, before?: () => void, allow = true) {
      await send('browser-test ' + JSON.stringify({ name: 'browser', args }));
      await check('browser file action awaits an exact approval',
        "q('#allow-once:enabled') && q('#approval-content')?.textContent.includes(" + JSON.stringify(text) + ')');
      before?.();
      await click(allow ? '#allow-once' : '#deny-once');
      await reply(++turn);
      const result = (await run<Snapshot>('window.harness.state()')).messages.at(-2);
      assert.ok(result?.role === 'tool' && result.toolName === 'browser');
      assert.equal(!!result.isError, !allow, result.text);
      return allow ? JSON.parse(result.text) : undefined;
    }

    const opened = await approve({ action: 'open', targetUrl: url }, '/files');
    const targetId = opened.targetId;
    await check('browser file tool page finishes loading', "(await window.harness.browser.state()).url === " +
      JSON.stringify(url) + " && !(await window.harness.browser.state()).loading");
    const page = BrowserWindow.getAllWindows().flatMap(window => window.contentView.children)
      .find((child): child is WebContentsView => child instanceof WebContentsView && child.webContents.getURL() === url)?.webContents;
    assert.ok(page);

    await approve({ action: 'pdf', targetId, path: 'browser-tool-page.pdf' }, 'browser-tool-page.pdf',
      () => assert.equal(existsSync(pdf), false));
    assert.equal(readFileSync(pdf).subarray(0, 5).toString(), '%PDF-');

    const snapshot = await approve({ action: 'snapshot', targetId }, '可见文字') as {
      controls: { kind: string; label: string; ref: string }[];
    };
    const download = snapshot.controls.find(control => control.kind === 'link' && control.label === '下载资料');
    const input = snapshot.controls.find(control => control.kind === 'file' && control.label === '上传资料');
    assert.ok(download && input, JSON.stringify(snapshot.controls));
    const downloadArgs = { action: 'download', targetId, path: 'browser-tool-response.txt', ref: download.ref };
    await approve(downloadArgs, 'browser-tool-response.txt', () => assert.equal(downloadRequests, 0), false);
    assert.equal(downloadRequests, 0);
    assert.equal(existsSync(downloaded), false);
    await approve(downloadArgs, 'browser-tool-response.txt');
    assert.equal(downloadRequests, 1);
    assert.equal(readFileSync(downloaded, 'utf8'), offered);

    await approve({ action: 'upload', targetId, paths: [inputName], inputRef: input.ref }, inputName);
    assert.equal(await page.executeJavaScript("document.getElementById('document').files[0].text()"), fileText);
    const batch = await approve({ action: 'act', targetId, request: { kind: 'batch', actions: [
      { kind: 'resize', width: 760, height: 540 },
      { kind: 'wait', selector: '#document', timeoutMs: 500 },
    ] } }, '760 × 540');
    assert.equal(batch.completed, true, JSON.stringify(batch));
    assert.equal(batch.results.length, 2);
    const stoppedBatch = await approve({ action: 'act', targetId, request: { kind: 'batch', actions: [
      { kind: 'wait', selector: '#missing-confirmation', timeoutMs: 100 },
      { kind: 'close' },
    ] } }, 'missing-confirmation');
    assert.equal(stoppedBatch.completed, false, JSON.stringify(stoppedBatch));
    assert.equal(stoppedBatch.stoppedAt, 1);
    assert.equal((await run<BrowserState>('window.harness.browser.state()')).activeId, targetId);

    await click('#browser-demo-button');
    await check('workspace recording starts on the open page', "(await window.harness.browser.state()).demonstration.steps.some(step => step.kind === 'page')");
    await click('#browser-demo-button');
    await check('workspace export is a separate opt-in', "q('#browser-save-details:not(:checked):enabled') && q('#browser-add-demo:enabled')");
    await run("input('#browser-recording-title','工作目录演示')");
    await click('#browser-save-details');
    await click('#browser-add-demo');
    await check('recording review yields a workspace file reference', "q('#prompt').value.includes('.agent-tasks/browser-recordings/rec-') && !q('#browser-recording-review')");
    const prompt = await run<string>("q('#prompt').value");
    const artifact = prompt.match(/\.agent-tasks\/browser-recordings\/rec-[a-f0-9-]{36}\/revisions\/rev-[a-f0-9]{64}\.json/)?.[0];
    assert.ok(artifact);
    const stored = JSON.parse(readFileSync(resolve(workspace, artifact), 'utf8'));
    assert.equal(stored.title, '工作目录演示');
    assert.deepEqual(stored.requests, []);
    assert.ok(stored.stepIndex.some((step: { kind: string }) => step.kind === 'page'));
    await click('#send button:enabled');
    await reply(++turn);
    const historyLink = '.chat-group--user button[data-file-path=' + JSON.stringify(artifact) + ']';
    await check('sent recording has an open link', `q(${JSON.stringify(historyLink)})?.textContent === '查看录制'`);

    const openDialog = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [resolve(workspace, artifact)] });
    let nextReference: string;
    try {
      await click('#browser-more');
      await check('browser recording settings available for opening revisions', "q('#browser-option-recording:enabled')");
      await click('#browser-option-recording');
      await click('#browser-open-recording');
      await check('saved workspace revision opens in the review editor', `
        q('#browser-recording-title')?.value === '工作目录演示' &&
        q('.recording-revision-reference code')?.textContent === ${JSON.stringify(artifact)}
      `);
      await run("input('#browser-recording-title','更新录制版本')");
      await click('#browser-save-recording-revision');
      await check('saved edits publish a new immutable revision',
        `q('.recording-revision-reference code')?.textContent !== ${JSON.stringify(artifact)} &&
          !q('#browser-recording-review [role=alert]')`);
      nextReference = await run<string>("q('.recording-revision-reference code')?.textContent");
      assert.equal(JSON.parse(readFileSync(resolve(workspace, nextReference), 'utf8')).title, '更新录制版本');
      assert.equal(JSON.parse(readFileSync(resolve(workspace, artifact), 'utf8')).title, '工作目录演示');
      await click('#browser-export-recording-dev:enabled');
      await check('review exports a JustDo revision beside the native revision',
        "Array.from(document.querySelectorAll('.recording-revision-reference code')).length === 2");
      const portable = await run<string>("Array.from(document.querySelectorAll('.recording-revision-reference code')).at(-1)?.textContent");
      assert.match(portable, /rec-[a-z0-9]{10}\/revisions\/rev-[a-f0-9]{12}\.json$/u);
      await click('#browser-close-recording-review');
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [resolve(workspace, portable)] });
      await click('#browser-more');
      await click('#browser-option-recording');
      await click('#browser-open-recording');
      await check('the picker opens the exported JustDo revision for review', `
        q('#browser-recording-title')?.value === '更新录制版本' &&
        q('#browser-save-recording-revision:enabled') &&
        q('.recording-revision-reference code')?.textContent === ${JSON.stringify(portable)}
      `);
      await click('#browser-close-recording-review');

      cpSync(resolve(workspace, browserRecordingDirectory), resolve(outside.path, browserRecordingDirectory), { recursive: true });
      externalRevision = resolve(outside.path, artifact);
      const direct = await run(`window.harness.state().then(({ sessionId }) =>
        window.harness.browser.openRecordingRevision(sessionId, ${JSON.stringify(externalRevision)}))`);
      assert.equal(direct, null);
      for (const [reference, title] of [[artifact, '工作目录演示'], [portable, '更新录制版本']]) {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [resolve(outside.path, reference)] });
        await click('#browser-more');
        await click('#browser-option-recording');
        await click('#browser-open-recording');
        await check('the picker opens an external revision without changing the current workspace', `
          (await window.harness.modelInfo()).workspace === ${JSON.stringify(workspace)} &&
          q('#browser-recording-title')?.value === ${JSON.stringify(title)} && q('#browser-recording-title')?.readOnly &&
          q('#browser-recording-review')?.textContent.includes('其他目录中的录制版本') &&
          !q('#browser-save-recording-revision, #browser-export-recording-dev, #browser-add-demo, [data-remove-evidence]')
        `);
        await click('#browser-close-recording-review');
      }
    } finally { dialog.showOpenDialog = openDialog; }

    const latest = await run<string>(`window.harness.state().then(async ({ sessionId }) => {
      const older = window.harness.browser.openRecordingRevision(sessionId, ${JSON.stringify(nextReference)});
      const newest = window.harness.browser.openRecordingRevision(sessionId, ${JSON.stringify(artifact)});
      return (await Promise.all([older, newest]))[1]?.reference;
    })`);
    assert.equal(latest, artifact);
    const copiedReference = await run(`window.harness.state().then(({ sessionId }) => {
      const messageId = q(${JSON.stringify(historyLink)})?.closest('[data-message-id]')?.dataset.messageId;
      return window.harness.browser.openRecordingRevision(sessionId, ${JSON.stringify(nextReference)}, messageId);
    })`);
    assert.equal(copiedReference, null);
    await click(historyLink);
    await check('the message opens its exact recording revision read-only', `
      q('#browser-recording-title')?.value === '工作目录演示' && q('#browser-recording-title')?.readOnly &&
      q('.recording-revision-reference code')?.textContent === ${JSON.stringify(artifact)} &&
      !q('#browser-save-recording-revision, #browser-add-demo, [data-remove-evidence]')
    `);
    const forged = await run(`window.harness.state().then(({ sessionId }) =>
      window.harness.browser.openRecordingRevision(sessionId, ${JSON.stringify('../' + artifact)}))`);
    assert.equal(forged, null);
    await click('#browser-close-recording-review');

    const report = 'browser-tool-report.html';
    writeFileSync(resolve(workspace, report), '<!doctype html><title>Workspace report</title>' +
      '<p>Report rendered from the current workspace</p><label><input id="ready" type="checkbox" checked>Ready</label>');
    await approve({ action: 'openFile', path: report }, report, () => assert.ok(!page.isDestroyed()), false);
    assert.equal((await run<BrowserState>('window.harness.browser.state()')).activeId, targetId);
    const preview = await approve({ action: 'openFile', path: report }, report);
    assert.equal(preview.ready, true);
    assert.equal(preview.path, report);
    const contents = await approve({ action: 'snapshot', targetId: preview.targetId }, '可见文字');
    assert.match(contents.text, /Report rendered from the current workspace/);
    const readiness = await approve({ action: 'act', targetId: preview.targetId,
      request: { kind: 'wait', selector: '#ready', selectorState: 'checked' } }, 'checked');
    assert.deepEqual(readiness, { matched: true });

    await click('#chat-workspace');
    await click('#disconnect-workspace');
    await check('browser file test releases the workspace and its page',
      "q('#prompt:enabled') && !(await window.harness.modelInfo()).workspace");
    await waitFor('previous browser workspace guest is released', () => page.isDestroyed());
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [externalRevision] });
    try {
      const selected = await run<{ title: string; readOnly?: true; external?: true }>(`window.harness.state().then(({ sessionId }) =>
        window.harness.browser.openRecordingRevision(sessionId))`);
      assert.deepEqual([selected.title, selected.readOnly, selected.external], ['工作目录演示', true, true]);
    } finally { dialog.showOpenDialog = openDialog; }
  } finally {
    server.close();
    server.closeAllConnections();
    outside.remove();
  }
}

async function verifyBrowserOptions({ run, click, check }: Pick<Harness, 'run' | 'click' | 'check'>,
  view: WebContentsView, openOptions: () => Promise<void>, closeOptions: () => Promise<void>) {
  const page = view.webContents;
  const backgroundThrottling = page.getBackgroundThrottling();
  page.setBackgroundThrottling(false);
  try {
    await page.executeJavaScript("document.documentElement.style.background = '#18795b'");
    const painted = await page.capturePage(undefined, { stayHidden: true, stayAwake: true });
    assert.equal(painted.isEmpty(), false, 'the test webpage must be composited for the menu snapshot');
  } finally {
    page.setBackgroundThrottling(backgroundThrottling);
  }
  await openOptions();
  await check('overflow menu shows the rendered webpage underneath', `(() => {
    const image = q('#browser-viewport .browser-menu-frame');
    if (!image?.naturalWidth || !image.checkVisibility()) return false;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.drawImage(image, image.naturalWidth / 2, image.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return Math.abs(r - 24) < 10 && Math.abs(g - 121) < 10 && Math.abs(b - 91) < 10;
  })()`);
  await waitFor('overflow menu does not get covered by the native view', () => !view.getVisible());
  await closeOptions();
  await check('temporary webpage image is removed after dismissing the menu', "!q('#browser-options-menu, .browser-menu-frame')");
  await waitFor('same native page is restored', () => view.getVisible() && view.webContents === page);
  await page.executeJavaScript("document.documentElement.style.background = ''");

  const liveBounds = view.getBounds();
  const capturePage = page.capturePage;
  try {
    page.capturePage = async () => nativeImage.createEmpty();
    await openOptions();
    await check('menu has room beside the live page if a preview is unavailable', `(() => {
      const browser = q('#browser-viewport');
      const menu = q('#browser-options-menu');
      return browser.getBoundingClientRect().right <= menu.getBoundingClientRect().left && !q('.browser-menu-frame');
    })()`);
    await waitFor('page remains drawn when using the menu without a preview', () => view.getVisible() && view.getBounds().width < liveBounds.width);
    await closeOptions();
    await waitFor('live browser returns to its original width', () => view.getVisible() && view.getBounds().width === liveBounds.width);
  } finally {
    page.capturePage = capturePage;
  }

  await page.executeJavaScript(`(() => {
    const text = document.createElement('div');
    text.id = 'browser-find-fixture';
    text.textContent = 'toolbar-search-match toolbar-search-match';
    document.body.prepend(text);
  })()`);
  await openOptions();
  await click('#browser-option-find');
  await check('page find input focuses', "document.activeElement === q('#browser-find-text')");
  await run("input('#browser-find-text','toolbar-search-match')");
  await check('native find has matching text', "q('#browser-find-matches')?.textContent === '1/2'");
  await click('#browser-find-bar [aria-label=下一个匹配项]');
  await check('native find moves to the next occurrence', "q('#browser-find-matches')?.textContent === '2/2'");
  await click('#browser-find-bar [aria-label=关闭查找]');
  await check('matching UI closes without changing tabs', "!q('#browser-find-bar')");
  await page.executeJavaScript("document.querySelector('#browser-find-fixture').remove()");

  await openOptions();
  await click('#browser-zoom-in');
  await check('browser zoom badge updates', "q('#browser-zoom-value')?.textContent === '110%'");
  await waitFor('zoom renders the same live webpage beside the open menu', () => view.getVisible() && view.webContents === page);
  await check('live zoom replaces the frozen menu preview', "q('#browser-options-menu') && !q('.browser-menu-frame')");
  assert.ok(Math.abs(page.getZoomFactor() - 1.1) < 0.001);
  await click('#browser-zoom-value');
  await check('browser zoom restored', "q('#browser-zoom-value')?.textContent === '100%'");
  await closeOptions();
  await waitFor('native page restored after closing options', () => view.getVisible());

  const pageURL = page.getURL();
  const cookie = 'toolbar-clear-fixture';
  await page.session.cookies.set({ url: pageURL, name: cookie, value: 'fixture' });
  await openOptions();
  await click('#browser-option-clear');
  await check('clear data awaits a selected category', "q('#browser-clear-dialog[open] #browser-clear-submit:disabled')");
  await click('#browser-clear-dialog input[name=site-data]');
  await click('#browser-clear-submit');
  await check('selected category cleared', "!q('#browser-clear-dialog') && q('.app-toast:popover-open [role=status]')?.textContent.includes('已清除')");
  assert.equal((await page.session.cookies.get({ url: pageURL, name: cookie })).length, 0);
  await waitFor('page restored after clearing data', () => view.getVisible());

  const path = resolve(app.getPath('userData'), 'browser-menu.png');
  const pick = dialog.showSaveDialog;
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  const throttled = page.getBackgroundThrottling();
  page.setBackgroundThrottling(false);
  const pageBounds = view.getBounds();
  try {
    await openOptions();
    await click('#browser-option-screenshot');
    await check('native page screenshot saved', "q('.app-toast:popover-open [role=status]')?.textContent.includes('网页截图已保存')");
    await waitFor('browser keeps its live bounds with a notification', () =>
      view.getVisible() && JSON.stringify(view.getBounds()) === JSON.stringify(pageBounds));
    assert.ok(await run<boolean>("q('.app-toast').getBoundingClientRect().bottom <= q('#browser-viewport').getBoundingClientRect().top"));
    assert.equal(readFileSync(path).subarray(1, 4).toString(), 'PNG');
  } finally {
    page.setBackgroundThrottling(throttled);
    dialog.showSaveDialog = pick;
  }

  await openOptions();
  await click('#browser-option-history');
  await check('history opens browser settings on its search field',
    "q('#model-settings[open] #history-search') && document.activeElement === q('#history-search')");
  await click('#close-settings');
  await waitFor('browser returns after history settings', () => view.getVisible());
}

async function verifyEvidence({ run, click, check, capture }: Harness, page: Electron.WebContents,
  background: Electron.WebContents, view: WebContentsView) {
  const state = () => run<BrowserState['demonstration']>('(await window.harness.browser.state()).demonstration');
  const sensitive = 'local-only-' + randomUUID();
  const request = (web: Electron.WebContents, method: string) => web.executeJavaScript(
    "fetch('/" + sensitive + "?code=" + sensitive + "', {method:'" + method + "', headers:{'X-Private':'" + sensitive +
    "'},body:'" + sensitive + "'}).then(response=>response.status)");
  await click('#browser-more');
  await check('recording preferences in browser options', "q('#browser-option-recording:enabled')");
  await click('#browser-option-recording');
  await check('recording settings only configure capture options', `
    q('#browser-recording-settings[open] #browser-allow-pictures:not(:checked)') &&
    q('#browser-recording-settings[open] #browser-allow-network:not(:checked)') && !q('#browser-add-demo, #browser-clear-demo')
  `);
  await click('#browser-allow-pictures');
  await click('#browser-allow-network');
  await click('#browser-start-demonstration');
  await waitFor('visible demonstration page', () => view.getVisible());
  await check('capture control after opt-in', "q('#browser-capture:enabled')");
  await check('recording guest is ready', "(await window.harness.browser.state()).demonstration.steps.some(step => step.kind === 'page')");
  await page.executeJavaScript(`(() => {
    const button = document.createElement('button');
    button.id = 'auto-capture';
    button.textContent = '关键步骤';
    button.style = 'position:fixed;top:90px;left:0;width:140px;height:30px';
    document.body.append(button);
    const ordinary = document.createElement('input');
    ordinary.id = 'ordinary-preview';
    ordinary.value = '3';
    ordinary.ariaLabel = '页码';
    document.body.append(ordinary);
  })()`);
  page.focus();
  page.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: 15, y: 100 });
  page.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: 15, y: 100 });
  await check('key actions automatically acquire an associated screenshot', `(await window.harness.browser.state()).demonstration.steps.some(step => step.kind === 'picture' && step.captureFor)`);
  await page.executeJavaScript("document.getElementById('auto-capture').remove(); document.getElementById('ordinary-preview').remove(); void 0");
  assert.equal(await request(background, 'PUT'), 200);
  assert.equal(await request(page, 'POST'), 200);
  await check('foreground request captured', "(await window.harness.browser.state()).demonstration.requests.some(row => row.method === 'POST')");
  const { requests } = await state();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].status, 200);
  assert.ok(!JSON.stringify(requests).includes(sensitive));
  assert.equal(await request(page, 'DELETE'), 200);
  await check('an extra request is recorded for review', "(await window.harness.browser.state()).demonstration.requests.some(row => row.method === 'DELETE')");
  await page.executeJavaScript("const passwordShell=document.createElement('div');passwordShell.inert=true;" +
    "passwordShell.setAttribute('aria-hidden','true');const password=document.createElement('input');" +
    "password.type='password';passwordShell.append(password);document.body.append(passwordShell);void 0");
  await click('#browser-capture');
  await check('sensitive view refused', "q('.app-toast [role=alert]')?.textContent.includes('截图失败')");
  assert.equal((await state()).steps.filter(row => row.kind === 'picture').length, 1);
  await page.executeJavaScript('passwordShell.remove()');
  await delay(250); // Allow the resized viewport to submit its first frame.
  for (let count = 2; count <= 6; count++) {
    await click('#browser-capture');
    await check('manual recording image ' + count,
      "(await window.harness.browser.state()).demonstration.steps.filter(row=>row.kind==='picture').length===" + count);
  }
  await click('#browser-demo-button');
  await check('review image and sanitized request', `
    q('[data-panel-tab=recording][aria-selected=true]') && q('[data-recording-requests]') && q('[data-step=picture] img')?.naturalWidth > 0 &&
    q('#browser-include-pictures:enabled') && !q('#browser-recording-settings[open]')
  `);
  const canSaveEvidence = await run<boolean>("!!q('#browser-save-details:enabled')");
  if (canSaveEvidence) {
    await check('network recording publishes an initial reviewable revision', "q('.recording-revision-reference code')?.textContent.includes('/revisions/rev-')");
  } else {
    await check('network recording without a writable workspace does not publish', "!q('.recording-revision-reference') && q('#browser-include-requests:disabled')");
  }
  await request(page, 'PUT');
  assert.equal((await state()).requests.length, 2);
  const extra = (await state()).requests.find(row => row.method === 'DELETE');
  assert.ok(extra);
  await run("document.querySelectorAll('[data-recording-requests]').forEach(node => { node.open = true; })");
  await click(`[data-remove-evidence="${extra.id}"]`);
  await check('review removed the selected request', `!q('[data-request="${extra.id}"]') && q('[data-request]')`);
  assert.equal(await run("q('#browser-include-pictures').checked || q('#browser-include-requests').checked"), false);
  const firstPicture = (await state()).steps.find(step => step.kind === 'picture');
  assert.ok(firstPicture);
  const removePicture = '[data-remove-evidence="' + firstPicture.id + '"]';
  await click(removePicture);
  await check('remove screenshot', '!q(' + JSON.stringify(removePicture) + ')');
  await check('retained image ready', "q('#browser-include-pictures:enabled')");
  await click('#browser-include-pictures');
  await check('five images require explicit individual selection',
    "document.querySelectorAll('[data-select-picture]').length === 5 && !q('[data-select-picture]:checked')");
  await click('[data-select-picture]');
  if (canSaveEvidence) await click('#browser-include-requests');
  await capture('desktop-browser-review.png');
  await click('#browser-add-demo');
  await check('attach only reviewed image and a workspace reference when available',
    `!q('#prompt')?.value.includes('POST') && q('[data-attachments=draft] img')?.naturalWidth > 0 &&
      q('#prompt')?.value.includes('/revisions/rev-') === ${canSaveEvidence}`);
  assert.equal(await run("document.querySelectorAll('[data-attachments=draft] img').length"), 1);
  assert.ok(!await run<boolean>("q('#prompt').value.includes('" + sensitive + "')"));
  await click('[data-attachments=draft] [data-remove]');
  await run("input('#prompt','')");
  await check('adding clears the pending recording', "!(await window.harness.browser.state()).demonstration.steps.length");
  await waitFor('return to browser after adding the recording', () => view.getVisible());
  const finishedId = (await state()).id;
  await click('#browser-demo-button');
  await check('recording can start again after adding a review', "q('#browser-record-pause:enabled')");
  await click('#browser-demo-button');
  await check('a new recording can be discarded in the sidebar', "q('#browser-recording-review #browser-clear-demo:enabled')");
  assert.equal(await run(`(async () => {
    const sessionId = (await window.harness.state()).sessionId;
    return window.harness.browser.reviewRecording({ sessionId, recordingId: ${finishedId} }, 'clear');
  })()`), false);
  await click('#browser-clear-demo');
  await check('discard clears the recording and closes its tab', "!q('[data-panel-tab=recording]') && !(await window.harness.browser.state()).demonstration.steps.length");
  await waitFor('return to browser after discarding', () => view.getVisible());
}
