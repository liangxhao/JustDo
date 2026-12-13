import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { app, BrowserWindow, session, WebContentsView } from 'electron';

import type { BrowserState } from '../src/browser.js';
import type { ProxyConfig } from '../src/proxy.js';

interface Harness {
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
}

async function waitFor(label: string, ready: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error('Timeout during ' + label);
    await delay(40);
  }
}

export async function verifyBrowser({ run, click, check, capture }: Harness) {
  let visits = 0;
  const target = 'http://portal.invalid/proxy';
  const password = randomUUID();
  const basic = 'Basic ' + Buffer.from('browser:' + password).toString('base64');
  let challenges = 0;
  let siteChallenges = 0;
  let leaked = false;
  let proxied = 0;
  const server = createServer((req, res) => {
    if (req.url === '/2') visits++;
    if (req.url === '/site-login') {
      siteChallenges++;
      leaked ||= !!(req.headers.authorization || req.headers['proxy-authorization']);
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
    res.end('<!doctype html><title>项目资料 ' + req.url + '</title><a id="next" href="/2" target="_blank">下一页</a>');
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
      "q('#browser-url')?.value === '" + base + id + "' && (await window.harness.browser.state()).title === '项目资料 /" + id +
      "' && !(await window.harness.browser.state()).loading");
    const windows = BrowserWindow.getAllWindows();
    const network = session.fromPartition('embedded-browser');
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
      await check('saved browser proxy', "q('#browser-proxy-saved') && q('#close-settings:enabled')");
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
    assert.ok(!readFileSync(resolve(app.getPath('userData'), '..', 'proxy.json'), 'utf8').includes(password));
    assert.ok(await run("q('#browser-proxy-password').value === ''"));
    await capture('desktop-browser-proxy.png');
    await click('#close-settings');
    assert.equal(await network.resolveProxy(target), 'PROXY 127.0.0.1:' + endpoint.port);
    assert.equal(await network.resolveProxy(base), 'DIRECT');
    assert.equal(await network.resolveProxy('http://skip.invalid/'), 'DIRECT');
    assert.equal(await network.resolveProxy('https://host.lan.invalid/'), 'DIRECT');
    // The same host and port acting as a website must not receive proxy credentials.
    await run("input('#launch-url','" + base + "site-login')");
    await click('#launch-go');
    await waitFor('site challenges the browser', () => siteChallenges > 0);
    await check('site authentication declined', "q('#panel-close') && !(await window.harness.browser.state()).loading");
    assert.equal(siteChallenges, 1);
    assert.ok(!leaked);
    await click('#panel-close');
    await check('back to launcher after site challenge', "q('#launch-url')");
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
    await check('launcher restored after proxy', "q('#launch-url')");
    await run("input('#launch-url','" + base + "1')");
    await check('valid launcher address', "q('#launch-go:enabled')");
    await click('#launch-go');
    await loaded(1);
    await check('new connection browser tools enabled', "q('#browser-tools[data-enabled=true]')?.checkVisibility()");
    const view = windows.flatMap(win => win.contentView.children).find((child): child is WebContentsView =>
      child instanceof WebContentsView && child.webContents.getURL() === base + '1');
    assert.ok(view);
    const page = view.webContents;
    const firstId = (await state()).activeId;
    assert.ok(firstId);
    const firstTab = '[data-browser-tab="' + firstId + '"] [data-panel-tab]';
    const changeLimit = async (limit: number) => {
      await click('#nav-settings');
      await check('browser settings navigation', "q('#settings-browser')");
      await click('#settings-browser');
      await run("(() => {const select = q('#browser-tab-limit'); select.value = '" + limit +
        "'; select.dispatchEvent(new Event('change', {bubbles:true}));})()");
      await check('saved browser tab limit', "q('#browser-tab-limit:enabled')?.value === '" + limit +
        "' && (await window.harness.preferences()).browserTabLimit === " + limit);
      await click('#close-settings');
    };
    await waitFor('browser has a viewport', () => view.getVisible() && view.getBounds().width > 0 && view.getBounds().height > 0);
    assert.equal(await page.executeJavaScript('typeof window.harness + typeof require + typeof process'), 'undefinedundefinedundefined');
    for (const address of ['file:///local', 'javascript:void(0)', 'https://user:pass@localhost/']) {
      assert.equal(await run('window.harness.browser.navigate(' + JSON.stringify(address) + ', "' + firstId + '")'), false);
    }
    assert.equal(page.getURL(), base + '1');
    await page.executeJavaScript("document.body.dataset.marker='original';document.querySelector('#next').click()", true);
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
    await changeLimit(1);
    assert.equal((await state()).tabs.length, 2);
    await click(firstTab);
    await loaded(1);
    await waitFor('original page retained', () => view.getVisible() && !popup.getVisible() && popupPage.isAudioMuted());
    assert.equal(await page.executeJavaScript('document.body.dataset.marker'), 'original');
    await page.executeJavaScript("document.querySelector('#next').click()", true);
    await check('no popup over capacity', "q('#browser-capacity')?.checkVisibility() && document.querySelectorAll('[data-browser-tab]').length === 2");
    await click('[data-browser-tab][data-selected=false] button:last-child');
    await waitFor('background page closed', () => popupPage.isDestroyed() && view.getVisible());
    await click('#panel-home');
    await run("input('#launch-url','" + base + "2')");
    await click('#launch-go');
    await check('no extra tab over capacity', "q('#browser-capacity') && q('#launch-url') && (await window.harness.browser.state()).tabs.length === 1");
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
    await click('#browser-reload');
    await waitFor('browser refresh', () => visits > before);
    await loaded(2);
    assert.deepEqual((await state()).recent.filter(item => item.url.startsWith(base) && item.url !== base + 'site-login')
      .map(item => item.url), [base + '2', base + '1']);
    await click('#nav-settings');
    await check('browser settings overlay', "q('#model-settings[open]')");
    await waitFor('hide browser behind settings', () => !view.getVisible());
    await click('#close-settings');
    await waitFor('restore browser after settings', () => view.getVisible());
    await click('#nav-home');
    await click('#panel-expand');
    await check('browser fills collapsed shell', "!q('#session-list') && q('.panel[data-full=true]')");
    await click('#nav-more');
    await check('rail menu over browser', "q('#rail-menu')?.checkVisibility()");
    await waitFor('do not cover the menu', () => !view.getVisible() && page.isAudioMuted());
    await click('#nav-more');
    await waitFor('return to page after rail menu', () => view.getVisible());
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
      ['ask-user-question', false], ['ask-user-question', true], ['browser', false], ['browser', true],
    ] as const) {
      await click('#browser-tools');
      const toggle = '[data-plugin-id=' + plugin + '] input';
      await check('browser settings accessible', "q('" + toggle + ":enabled')?.checkVisibility()");
      await click(toggle);
      await check('plugin registration changed: ' + plugin, "q('" + toggle + ":enabled')?.checked === " + enabled +
        " && q('[data-plugin-id=" + plugin + "]')?.dataset.registered === '" + enabled + "'" +
        " && q('#browser-tools')?.dataset.enabled === '" + (plugin !== 'browser' || enabled) + "'");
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
    await click('#settings-security');
    await check('browser setting persisted', "q('#browser-enabled:enabled:checked')");
    await click('#save-model');
    await check('saved browser setting', "!q('#model-settings') && q('#prompt:enabled')");
    await waitFor('page survives same connection', () => !page.isDestroyed() && view.getVisible());
    await click('[data-testid=toggle-workspace]');
    await waitFor('hide collapsed browser', () => !view.getVisible() && page.isAudioMuted());
    await click('[data-testid=toggle-workspace]');
    await waitFor('restore existing browser tab', () => view.getVisible() && page.getURL() === base + '2');
    await click('#panel-home');
    await check('recent site', "q('" + first + " .recent-pin')");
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
    const persisted = () => JSON.parse(readFileSync(resolve(app.getPath('userData'), 'browser-visits.json'), 'utf8'));
    assert.deepEqual(persisted(), recent);
    await capture('desktop-browser-recent.png');
    await click(first + ' .recent-delete');
    await check('delete recent site', "!q('" + first + "')");
    assert.deepEqual(persisted(), recent.slice(1));
    await click('[data-panel-tab=browser]');
    await waitFor('restore background browser', () => view.getVisible());
    await click('#panel-close');
    await waitFor('destroy closed browser', () => page.isDestroyed());
    await check('launcher restored after browser', "q('#launch-url')");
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
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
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
    async function propose(name: string, args: object, expected = '') {
      await send('browser-test ' + JSON.stringify({ name, args }));
      await check('approval for ' + name, "q('#allow-once:enabled') && q('#approval-path').textContent.startsWith('" +
        site + "/') && q('#approval-content').textContent.includes(" + JSON.stringify(expected) + ')');
    }
    async function finish(allow: boolean, success = allow) {
      await click(allow ? '#allow-once' : '#deny-once');
      await reply(++turn);
      const result = (await run<Snapshot>('window.harness.state()')).messages.at(-2);
      assert.ok(result?.role === 'tool');
      assert.equal(!!result.isError, !success, 'Unexpected browser result at turn ' + turn);
      return result.text;
    }

    await run("input('#launch-url','" + site + "/first')");
    await check('browser tool launcher', "q('#launch-go:enabled')");
    await click('#launch-go');
    await pageReady('/first');
    await check('browser tools enabled', "q('#browser-tools[data-enabled=true]')?.checkVisibility()");
    const view = BrowserWindow.getAllWindows().flatMap(win => win.contentView.children).find((child): child is WebContentsView =>
      child instanceof WebContentsView && child.webContents.getURL() === site + '/first');
    assert.ok(view);
    const page = view.webContents;
    const value = () => page.executeJavaScript("document.querySelector('#q').value");
    await propose('browser_snapshot', {});
    const snapshot = await finish(true);
    assert.ok(snapshot.includes('核对库存'));
    assert.doesNotMatch(snapshot, /(?:hidden|private|restricted|unshared|disabled|opaque|offscreen)-marker|下方区域/);
    const controls: { ref: string; kind: string; label: string; options?: string[] }[] = JSON.parse(snapshot).controls;
    const field = controls.find(item => item.kind === 'field' && item.label === '检索词');
    const button = controls.find(item => item.kind === 'button' && item.label === '执行查询');
    const group = controls.find(item => item.kind === 'select' && item.label === '分组');
    assert.ok(field && button && group && controls.length === 3);
    assert.deepEqual(group.options, ['全部', '办公']);
    await propose('browser_fill', { ref: field.ref, text: '未批准' }, '未批准');
    await finish(false);
    assert.equal(await value(), 'unshared-marker');
    const text = '资料 "A" <b>核对</b>';
    await propose('browser_fill', { ref: field.ref, text }, '核对');
    assert.equal(await value(), 'unshared-marker');
    await capture('desktop-browser-approval.png');
    await finish(true);
    assert.equal(await value(), text);
    await propose('browser_press', { ref: field.ref, key: 'Enter' }, 'Enter');
    assert.equal(await page.executeJavaScript('document.body.dataset.key'), undefined);
    await finish(true);
    assert.equal(await page.executeJavaScript('document.body.dataset.key'), 'Enter');
    await propose('browser_select', { ref: group.ref, option: '办公' }, '办公');
    assert.equal(await page.executeJavaScript('document.body.dataset.choice'), undefined);
    await finish(true);
    assert.equal(await page.executeJavaScript('document.body.dataset.choice'), '办公');
    await propose('browser_select', { ref: group.ref, option: '全部' }, '全部');
    await page.executeJavaScript('document.querySelector("#group").options[0].value = "different"');
    await finish(true, false);
    assert.equal(await page.executeJavaScript('document.body.dataset.choice'), '办公');
    await propose('browser_click', { ref: button.ref }, '执行查询');
    await finish(true);
    assert.equal(await page.executeJavaScript("document.querySelector('#result').textContent"), text);
    await propose('browser_click', { ref: button.ref }, '执行查询');
    await page.executeJavaScript('(() => { const original = document.querySelector("#apply");' +
      'const replacement = original.cloneNode(true); replacement.onclick = () => document.body.dataset.replaced = "yes";' +
      'original.replaceWith(replacement); })()');
    await finish(true, false);
    assert.equal(await page.executeJavaScript('document.body.dataset.replaced'), undefined);
    await propose('browser_fill', { ref: field.ref, text: '过期请求' }, '过期请求');
    await page.loadURL(site + '/changed');
    await pageReady('/changed');
    await finish(true, false);
    assert.equal(await value(), 'unshared-marker');
    await propose('browser_navigate', { url: site + '/approved' }, '/approved');
    assert.equal(page.getURL(), site + '/changed');
    await finish(true);
    await pageReady('/approved');
    await propose('browser_scroll', { direction: 'down' });
    assert.equal(await page.executeJavaScript('scrollY'), 0);
    await finish(true);
    assert.ok(await page.executeJavaScript('scrollY > 0'));
    await propose('browser_scroll', { direction: 'up' });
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
    await propose('browser_navigate', { url: site + '/wrong' }, '/wrong');
    await click('[data-browser-tab][data-selected=false] [data-panel-tab]');
    await waitFor('switch away during approval', () => !view.getVisible());
    await click('[data-panel-tab=browser]');
    await waitFor('switch back during approval', () => view.getVisible());
    await finish(true, false);
    assert.equal(page.getURL(), site + '/approved');
    await click('[data-browser-tab][data-selected=false] button:last-child');
    await click('#panel-home');
    await waitFor('hidden browser before model request', () => !view.getVisible());
    await send('browser-test ' + JSON.stringify({ name: 'browser_snapshot', args: {} }));
    await reply(++turn);
    assert.equal((await run<Snapshot>('window.harness.state()')).messages.at(-2)?.isError, true);
    await click('[data-panel-tab=browser]');
    await check('tool browser visible', "q('#panel-close') && q('#new-session:enabled')");
    const previous = await run<string>('(await window.harness.state()).sessionId');
    await click('#new-session');
    await check('different conversation clears the old tabs', "q('#launch-url') && !q('[data-browser-tab]') && " +
      "(await window.harness.state()).sessionId !== " + JSON.stringify(previous));
    await run("input('#launch-url','" + site + "/fresh')");
    await click('#launch-go');
    await check('new page opened independently', "q('#prompt:enabled') && q('#browser-url')?.value === '" + site + "/fresh' && " +
      "(await window.harness.browser.state()).tabs.length === 1");
    await waitFor('previous conversation page destroyed', () => page.isDestroyed());
    await click('#panel-close');
    await check('new browser closed', "q('#launch-url') && !(await window.harness.browser.state()).tabs.length");
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
