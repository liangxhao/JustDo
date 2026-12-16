import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';

import { app, BrowserWindow } from 'electron';

import { createBackgroundBrowser } from '../../src/main/browser/agent/background-browser.js';
import { browserProfile } from '../../src/main/browser/browser-profile.js';

app.commandLine.appendSwitch('site-per-process');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP main.example 127.0.0.1, MAP frame.example 127.0.0.1');

async function verify() {
  await app.whenReady();
  let origin = '';
  const endpoint = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (request.url === '/main') {
      return response.end('<title>Main browser</title><h1>Main browsing text</h1>' +
        '<iframe id="readable" src="' + origin + '/readable"></iframe>' +
        '<iframe id="sensitive" src="' + origin + '/protected"></iframe>' +
        '<iframe id="hidden" hidden src="' + origin + '/hidden"></iframe>');
    }
    if (request.url === '/protected')
      return response.end('<h1>Protected fixture</h1><input type="password" value="password-fixture">');
    const heading = request.url === '/readable' ? 'Shipping status' : 'Replacement document';
    response.end('<title>Frame browser</title><h1>' + heading + '</h1>' +
      '<button type="button" id="view" onclick="this.dataset.clicks = String(Number(this.dataset.clicks || 0) + 1)">View order</button>' +
      '<input id="filter" aria-label="Filter orders" oninput="this.dataset.updated = this.value">' +
      '<form method="post"><button>Submit report</button></form><a href="/details?private=fixture">Open order</a>');
  }).listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  const address = endpoint.address();
  assert.ok(address && typeof address !== 'string');
  origin = 'http://frame.example:' + address.port;
  const main = 'http://main.example:' + address.port + '/main';
  const profile = browserProfile(app.getPath('userData'));
  await profile.setProxy({ mode: 'direct' });
  const driver = createBackgroundBrowser({ profile: () => profile, language: () => 'en', maxTabs: () => 2 });
  let next = 0;
  const ask = (input: object) => driver.prepare(input, { kind: 'browser', step: 'prepare', sessionId: 'conversation',
    runId: 'run-frame-test', deviceJob: 'device-frame-test', callId: 'call-' + ++next, input });
  try {
    await driver.execute((await ask({ action: 'open', url: main })).id);
    const window = BrowserWindow.getAllWindows().find(candidate => candidate.webContents.getURL() === main);
    assert.ok(window && !window.isVisible());
    const frame = window.webContents.mainFrame.frames.find(candidate => candidate.url === origin + '/readable');
    assert.ok(frame);
    assert.notEqual(frame.processId, window.webContents.mainFrame.processId, 'test requires a site-isolated iframe');
    const discovery = await driver.execute((await ask({ action: 'snapshot' })).id);
    assert.ok(typeof discovery === 'string');
    const hints = JSON.parse(discovery).crossOriginFrames;
    assert.deepEqual(hints, [
      { selector: 'body > iframe:nth-child(2)', originHint: origin },
      { selector: 'body > iframe:nth-child(3)', originHint: origin },
    ]);
    assert.doesNotMatch(discovery, /Shipping status|Protected fixture|password-fixture|\/readable/);
    const request = { action: 'snapshot', frame: hints[0].selector, frameOrigin: hints[0].originHint };
    const attempts = await Promise.allSettled([ask(request), ask(request)]);
    const [proposal, ...otherProposals] = attempts.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    assert.ok(proposal, 'a competing proposal must never detach another frame inspection');
    for (const other of otherProposals) driver.cancel(other.id);
    assert.match(proposal.content, /accessibility names and roles/);
    assert.ok(proposal.content.includes(origin) && proposal.content.includes(hints[0].selector));
    assert.doesNotMatch(proposal.content, /Shipping status/);
    const snapshot = await driver.execute(proposal.id);
    assert.equal(typeof snapshot, 'string');
    const observed = JSON.parse(snapshot as string);
    assert.equal(observed.origin, origin);
    assert.ok(observed.accessibility.some((item: { role: string; name: string }) => item.role === 'heading' && item.name === 'Shipping status'));
    assert.ok(observed.accessibility.some((item: { role: string; name: string }) => item.role === 'textbox' && item.name === 'Filter orders'));
    const frameTarget = { frame: request.frame, frameOrigin: request.frameOrigin };
    const click = { ...frameTarget, action: 'frameClick', label: 'View order' };
    const fill = { ...frameTarget, action: 'frameFill', label: 'Filter orders', text: 'Order 42' };
    const rejected = await ask(click);
    driver.cancel(rejected.id);
    await assert.rejects(driver.execute(rejected.id), { code: 'BROWSER_NOT_DISPATCHED' });
    assert.equal(await frame.executeJavaScript('document.querySelector("#view").getAttribute("data-clicks")'), null);
    const clickProposal = await ask(click);
    assert.ok(clickProposal.content.includes(origin) && clickProposal.content.includes('View order'));
    assert.deepEqual(JSON.parse(String(await driver.execute(clickProposal.id))), { action: 'click', status: 'dispatched' });
    assert.equal(await frame.executeJavaScript('document.querySelector("#view").dataset.clicks'), '1');
    await assert.rejects(driver.execute(clickProposal.id), { code: 'BROWSER_NOT_DISPATCHED' });

    const fillProposal = await ask(fill);
    assert.ok(fillProposal.content.includes('Filter orders') && fillProposal.content.includes('Order 42'));
    assert.deepEqual(JSON.parse(String(await driver.execute(fillProposal.id))), { action: 'fill', status: 'dispatched' });
    assert.equal(await frame.executeJavaScript('document.querySelector("#filter").value'), 'Order 42');
    assert.equal(await frame.executeJavaScript('document.querySelector("#filter").dataset.updated'), 'Order 42');
    await assert.rejects(ask({ ...click, label: 'Submit report' }));
    await assert.rejects(ask({ ...frameTarget, action: 'frameFill', frame: '#sensitive', selector: 'input', text: 'example' }));
    await assert.rejects(ask({ ...click, submit: true }), { code: 'BROWSER_UNSUPPORTED_ACTION' });
    await assert.rejects(ask({ ...frameTarget, action: 'frameClick', selector: 'button[name^=fixture]' }),
      { code: 'BROWSER_UNSUPPORTED_ACTION' });
    await assert.rejects(ask({ ...click, frame: 'iframe[src]' }), { code: 'BROWSER_UNSUPPORTED_ACTION' });

    const covered = await ask(click);
    const center = await frame.executeJavaScript(`(() => {
      const box = document.querySelector('#view').getBoundingClientRect();
      return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    })()`);
    const coveredTarget = await window.webContents.executeJavaScript(`(() => {
      const iframe = document.querySelector('#readable');
      const box = iframe.getBoundingClientRect();
      const point = ${JSON.stringify(center)};
      const x = box.left + iframe.clientLeft + point.x;
      const y = box.top + iframe.clientTop + point.y;
      const overlay = document.createElement('div');
      overlay.id = 'obstruct-frame-control';
      overlay.style.cssText = 'position:fixed;z-index:99;width:12px;height:12px;background:white;left:' +
        (x - 6) + 'px;top:' + (y - 6) + 'px';
      document.body.append(overlay);
      return document.elementFromPoint(x, y)?.id;
    })()`);
    assert.equal(coveredTarget, 'obstruct-frame-control');
    await assert.rejects(driver.execute(covered.id), { code: 'BROWSER_NOT_DISPATCHED' });
    assert.equal(await frame.executeJavaScript('document.querySelector("#view").dataset.clicks'), '1');
    await window.webContents.executeJavaScript('document.querySelector("#obstruct-frame-control").remove()');

    const replaced = await ask(click);
    await frame.executeJavaScript('document.querySelector("#view").replaceWith(document.querySelector("#view").cloneNode(true))');
    await assert.rejects(driver.execute(replaced.id), { code: 'BROWSER_NOT_DISPATCHED' });
    assert.equal(await frame.executeJavaScript('document.querySelector("#view").dataset.clicks'), '1');
    await assert.rejects(ask({ ...request, frameOrigin: 'http://main.example:' + address.port }), { code: 'BROWSER_NOT_DISPATCHED' });
    await assert.rejects(ask({ ...request, frame: 'iframe' }), { code: 'BROWSER_NOT_DISPATCHED' });
    await assert.rejects(ask({ ...request, frame: '#hidden' }), { code: 'BROWSER_NOT_DISPATCHED' });
    const sensitive = await ask({ ...request, frame: '#sensitive' });
    await assert.rejects(driver.execute(sensitive.id), { code: 'BROWSER_UNSUPPORTED_ACTION' });

    const old = await ask(request);
    const staleClick = await ask(click);
    await window.webContents.executeJavaScript(`new Promise(resolve => {
      const frame = document.querySelector('#readable');
      frame.addEventListener('load', resolve, { once: true });
      frame.src = ${JSON.stringify(origin + '/replacement')};
    })`);
    await assert.rejects(driver.execute(old.id), { code: 'BROWSER_NOT_DISPATCHED' });
    await assert.rejects(driver.execute(staleClick.id), { code: 'BROWSER_NOT_DISPATCHED' });
  } finally {
    driver.dispose();
    endpoint.closeAllConnections();
    await new Promise<void>(resolve => endpoint.close(() => resolve()));
  }
}

app.on('window-all-closed', () => {});
void verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
