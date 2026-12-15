import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { build } from 'esbuild';
import WebSocket from 'ws';

import { assembleChromeExtension } from '../../plugins/chrome-extensions/browser-control/scripts/build.mjs';

const chromium = process.env.HARNESS_TEST_CHROMIUM;
const root = resolve(import.meta.dirname, '../..');

async function waitFor(read, name) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await read();
    if (result) return result;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + name);
}

async function connectTestDebugger(port, path) {
  const socket = new WebSocket('ws://127.0.0.1:' + port + path);
  await once(socket, 'open');
  let sequence = 0;
  const requests = new Map();
  socket.on('message', data => {
    const message = JSON.parse(data.toString());
    requests.get(message.id)?.(message);
  });
  const call = (method, params = {}, sessionId) => new Promise((resolveCall, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      requests.delete(id);
      reject(new Error('Chromium did not answer ' + method));
    }, 5000);
    requests.set(id, message => {
      clearTimeout(timeout);
      requests.delete(id);
      if (message.error) reject(new Error(method + ': ' + message.error.message));
      else resolveCall(message.result);
    });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return { call, close: () => socket.terminate() };
}

test('isolated Chromium controls shared desktop tabs and keeps task pages scoped to their runs', {
  skip: chromium ? false : 'Set HARNESS_TEST_CHROMIUM to an isolated-test Chrome executable', timeout: 65000,
}, async () => {
  await mkdir(resolve(root, 'build'), { recursive: true });
  const scratch = await mkdtemp(resolve(root, 'build/chrome-extension-test-'));
  const out = resolve(scratch, 'extension');
  const profile = resolve(scratch, 'profile');
  const fixture = createServer((request, response) => response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
    '<title>Local browser fixture</title><body><h1>' + (['/next', '/task-next'].includes(request.url) ? 'Next local fixture' : 'First local fixture') +
    '</h1><label>Write test<input id="regular"></label><label>Password<input type="password" value="private-fixture"></label>' +
    '<div><label style="display:inline-block">Include summary<input id="summary" type="checkbox" style="pointer-events:none"></label>' +
    '<label>Daily<input id="daily" type="radio" name="schedule" checked></label>' +
    '<label>Weekly<input id="weekly" type="radio" name="schedule"></label></div>' +
    '<label>Region<select id="region" multiple size="2"><option value="north">North</option>' +
    '<option value="south">South</option><option hidden value="private-hidden-option">Hidden</option></select></label>' +
    '<div id="draft" role="textbox" contenteditable="true" aria-label="Draft note" style="border:1px solid">unshared initial draft</div>' +
    '<button onclick="document.body.dataset.clicked = event.isTrusted">Trust test</button>' +
    '<button onclick="window.open(&apos;/report&apos;, &apos;_blank&apos;, &apos;popup&apos;)">Open report</button></body>'));
  let chrome;
  let connector;
  let debug;
  try {
    await assembleChromeExtension(out);
    const { key } = JSON.parse(await readFile(resolve(out, 'manifest.json'), 'utf8'));
    const extensionId = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
      .replace(/./g, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
    const bundled = await build({ entryPoints: [resolve(root, 'src/main/chrome/chromeConnector.ts')], bundle: true,
      format: 'cjs', platform: 'node', packages: 'external', write: false });
    const compiled = { exports: {} };
    new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
    connector = compiled.exports.createChromeConnector();

    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const fixtureUrl = 'http://127.0.0.1:' + fixture.address().port;
    chrome = spawn(chromium, ['--headless=new', '--remote-debugging-port=0', '--enable-unsafe-extension-debugging',
      '--user-data-dir=' + profile, '--disable-extensions-except=' + out, '--load-extension=' + out,
      '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-sync',
      '--no-first-run', fixtureUrl], { windowsHide: true, stdio: 'ignore' });
    await once(chrome, 'spawn');
    const activePort = await waitFor(() => readFile(resolve(profile, 'DevToolsActivePort'), 'utf8').catch(() => undefined), 'Chromium');
    const [port, path] = activePort.trim().split(/\r?\n/);
    debug = await connectTestDebugger(port, path);
    const { call } = debug;
    const locate = async (filter, url) => (await call('Target.getTargets', { filter })).targetInfos.find(target => target.url === url);
    const tab = await waitFor(() => locate([{ type: 'tab' }], fixtureUrl + '/'), 'fixture tab');
    const attach = async target => (await call('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
    async function evaluate(session, expression) {
      const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, session).catch(error => {
        throw new Error(expression.slice(0, 30) + ': ' + error.message);
      });
      assert.equal(result.exceptionDetails, undefined);
      return result.result.value;
    }
    const pairing = await connector.startPairing();
    const optionsUrl = 'chrome-extension://' + extensionId + '/options.html';
    await call('Target.createTarget', { url: optionsUrl, background: true });
    const optionPage = await waitFor(() => locate([{ type: 'page' }], optionsUrl), 'extension options');
    const optionsSession = await attach(optionPage);
    await waitFor(() => evaluate(optionsSession, '!!document.querySelector("#status")?.textContent'), 'options initialization');
    await evaluate(optionsSession, 'document.querySelector("#pairing").value=' + JSON.stringify(pairing.endpoint + '/' + pairing.code) +
      ';document.querySelector("#pair-form").requestSubmit()');
    await waitFor(async () => connector.state().connected, 'paired extension');
    const share = async current => {
      await call('Target.activateTarget', { targetId: current.targetId });
      await call('Extensions.triggerAction', { id: extensionId, targetId: current.targetId });
      const popup = await waitFor(() => locate(undefined, 'chrome-extension://' + extensionId + '/popup.html'), 'extension popup');
      const session = await attach(popup);
      await waitFor(async () => (await evaluate(session, 'chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => tab?.url)')) === current.url,
        'matching Chrome tab');
      await waitFor(() => evaluate(session, '!document.querySelector("#commands")?.hidden && !document.querySelector("#share")?.hidden'), 'paired popup');
      await evaluate(session, 'document.querySelector("#share").click()');
      await waitFor(async () => {
        const { tabs } = JSON.parse(await connector.execute((await connector.prepare({ action: 'tabs' })).id));
        return tabs.some(tab => tab.url === current.url);
      }, 'shared Chrome tab');
      await call('Target.closeTarget', { targetId: popup.targetId }).catch(error => {
        if (!error.message.includes('No target')) throw error;
      });
    };
    await share(tab);
    await waitFor(async () => connector.state().page, 'shared document');

    const observe = async () => JSON.parse(await connector.execute((await connector.prepare({ action: 'snapshot' })).id));
    const observed = await observe();
    assert.match(observed.text, /First local fixture/);
    assert.doesNotMatch(JSON.stringify(observed), /private-fixture|unshared initial draft|private-hidden-option/);
    assert.equal(observed.controls.some(row => /password/i.test(row.label)), false);
    const regular = observed.controls.find(row => row.label === 'Write test');
    assert.ok(regular);
    await connector.execute((await connector.prepare({ action: 'fill', ref: regular.ref, text: 'fixture text' })).id);
    const page = await waitFor(() => locate([{ type: 'page' }], fixtureUrl + '/'), 'fixture document');
    const pageSession = await attach(page);
    assert.equal(await evaluate(pageSession, 'document.querySelector("#regular").value'), 'fixture text');

    const control = label => observed.controls.find(row => row.label === label);
    const region = control('Region');
    assert.deepEqual(region.optionValues, [{ label: 'North', value: 'north' }, { label: 'South', value: 'south' }]);
    const form = { action: 'fill', targetId: observed.targetId, fields: [
      { ref: regular.ref, type: 'text', value: 'updated text' },
      { ref: control('Include summary').ref, type: 'checkbox', value: true },
      { ref: control('Daily').ref, type: 'radio', value: false },
      { ref: control('Weekly').ref, type: 'radio', value: true },
      { ref: region.ref, type: 'select', value: ['north', 'south'] },
    ] };
    const approvedForm = await connector.prepare(form);
    assert.match(approvedForm.content, /Include summary/);
    assert.match(approvedForm.content, /North.+South/);
    assert.equal(await evaluate(pageSession, 'document.querySelector("#summary").checked'), false);
    assert.deepEqual(JSON.parse(await connector.execute(approvedForm.id)), {
      completed: true, filled: form.fields.map(field => field.ref),
    });
    assert.deepEqual(await evaluate(pageSession,
      'Array.from(document.querySelectorAll("#regular,#summary,#daily,#weekly"), field => field.type === "text" ? field.value : field.checked)'),
    ['updated text', true, false, true]);
    const prepareSelect = values => connector.prepare({ action: 'select', targetId: observed.targetId, ref: region.ref, values });
    await assert.rejects(prepareSelect(['private-hidden-option']), { code: 'BROWSER_NOT_DISPATCHED' });
    assert.deepEqual(JSON.parse(await connector.execute((await prepareSelect(['south'])).id)), { completed: true, selected: ['south'] });
    assert.deepEqual(await evaluate(pageSession, 'Array.from(document.querySelector("#region").selectedOptions, option => option.value)'), ['south']);
    const draft = await connector.prepare({ action: 'type', targetId: observed.targetId, ref: control('Draft note').ref, text: 'Replacement draft' });
    assert.deepEqual(JSON.parse(await connector.execute(draft.id)), { typed: true });
    assert.equal(await evaluate(pageSession, 'document.querySelector("#draft").innerText'), 'Replacement draft');

    await evaluate(pageSession, '(() => { const pane = document.createElement("section"); pane.id = "scroll-fixture"; pane.tabIndex = 0;' +
      'pane.style.cssText = "position:fixed;inset:10px;overflow:auto;background:white;z-index:1000";' +
      'pane.innerHTML = "<div style=height:2400px>Scrollable local fixture</div>"; document.body.append(pane); pane.focus(); })()');
    const pageScroll = async key => JSON.parse(await connector.execute((await connector.prepare({
      action: 'press', key, targetId: observed.targetId,
    })).id));
    const down = await pageScroll('PageDown');
    assert.ok(down.scrolled && down.deltaY > 0);
    assert.equal(await evaluate(pageSession, 'document.querySelector("#scroll-fixture").scrollTop'), down.deltaY);
    assert.equal(await evaluate(pageSession, 'window.scrollY'), 0);
    assert.deepEqual(await pageScroll('PageUp'), { scrolled: true, deltaY: -down.deltaY });
    await evaluate(pageSession, 'document.querySelector("#scroll-fixture").remove()');

    const trust = JSON.parse(await connector.execute((await connector.prepare({ action: 'click', text: 'Trust test' })).id));
    assert.deepEqual(trust, { clicked: true, trustedInput: true });
    assert.equal(await evaluate(pageSession, 'document.body.dataset.clicked'), 'true');
    const screenshot = await connector.execute((await connector.prepare({ action: 'screenshot', type: 'png' })).id);
    assert.equal(screenshot.image.mimeType, 'image/png');
    assert.equal(Buffer.from(screenshot.image.data, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');

    const popupClick = await connector.prepare({ action: 'click', text: 'Open report', targetId: observed.targetId });
    const report = JSON.parse(await connector.execute(popupClick.id));
    const reportUrl = fixtureUrl + '/report';
    assert.equal(report.clicked, true);
    assert.equal(report.trustedInput, true);
    assert.equal(report.openedTabs?.length, 1);
    assert.equal(report.openedTabs[0].url, reportUrl);
    assert.ok(!('targetId' in report.openedTabs[0]));
    const reportTab = await waitFor(() => locate([{ type: 'tab' }], reportUrl), 'unshared report tab');
    const visibleAfterClick = JSON.parse(await connector.execute((await connector.prepare({ action: 'tabs' })).id));
    assert.deepEqual(visibleAfterClick.tabs.map(item => item.url), [fixtureUrl + '/']);
    await call('Target.closeTarget', { targetId: reportTab.targetId });

    const secondUrl = fixtureUrl + '/second';
    await call('Target.createTarget', { url: secondUrl });
    const secondTab = await waitFor(() => evaluate(optionsSession, 'chrome.tabs.query({}).then(tabs => tabs.find(tab => tab.status === "complete" && tab.url === ' +
      JSON.stringify(secondUrl) + '))'), 'second committed fixture tab');
    const second = await evaluate(optionsSession, 'chrome.tabs.update(' + secondTab.id + ', {active: true}).then(tab => ' +
      'chrome.runtime.sendMessage({action:"share",tabId:tab.id,windowId:tab.windowId}))');
    assert.equal(second.shared, true);
    const listed = await waitFor(async () => {
      const result = JSON.parse(await connector.execute((await connector.prepare({ action: 'tabs' })).id)).tabs;
      return result.some(tab => tab.url === secondUrl) && result;
    }, 'shared second tab');
    assert.equal(listed.length, 2);
    assert.ok(listed.some(tab => tab.targetId === observed.targetId));

    const navigation = await connector.prepare({ action: 'navigate', targetId: observed.targetId, url: fixtureUrl + '/next' });
    await connector.execute(navigation.id).catch(error => assert.equal(error.code, 'TOOL_OUTCOME_UNKNOWN'));
    await waitFor(async () => {
      const { tabs } = JSON.parse(await connector.execute((await connector.prepare({ action: 'tabs' })).id));
      return tabs.some(tab => tab.targetId === observed.targetId && tab.url === fixtureUrl + '/next');
    }, 'next shared document');
    const next = JSON.parse(await connector.execute((await connector.prepare({ action: 'snapshot', targetId: observed.targetId })).id));
    assert.match(next.text, /Next local fixture/);
    await assert.rejects(connector.prepare({ action: 'fill', targetId: observed.targetId, ref: regular.ref, text: 'stale' }), { code: 'BROWSER_NOT_DISPATCHED' });

    const job = { runId: 'chrome-task-probe' };
    const opened = JSON.parse(await connector.execute((await connector.prepare({ action: 'open', url: fixtureUrl + '/task' }, false, job)).id));
    const task = { action: 'snapshot', targetId: opened.targetId };
    const initialTaskPage = JSON.parse(await connector.execute((await connector.prepare(task, false, job)).id));
    assert.match(initialTaskPage.text, /First local fixture/);
    await assert.rejects(connector.prepare(task), { code: 'BROWSER_TARGET_UNAVAILABLE' });
    const newTaskUrl = fixtureUrl + '/task-next';
    const taskNavigation = await connector.prepare({ action: 'navigate', targetId: opened.targetId, url: newTaskUrl }, false, job);
    await connector.execute(taskNavigation.id);
    await waitFor(async () => connector.state().page?.url === newTaskUrl, 'navigation in the original task tab');
    const nextTaskPage = JSON.parse(await connector.execute((await connector.prepare(task, false, job)).id));
    assert.match(nextTaskPage.text, /Next local fixture/);
    assert.equal(nextTaskPage.targetId, opened.targetId);
    const originalTaskRef = initialTaskPage.controls.find(item => item.label === 'Write test').ref;
    await assert.rejects(connector.prepare({ action: 'fill', ref: originalTaskRef, targetId: opened.targetId, text: 'stale' }, false, job),
      { code: 'BROWSER_NOT_DISPATCHED' });
    const movedWindow = await evaluate(optionsSession, 'Promise.all([chrome.tabs.query({}), chrome.windows.create({url:"about:blank"})])' +
      '.then(([tabs, window]) => chrome.tabs.move(tabs.find(tab => tab.url === ' + JSON.stringify(newTaskUrl) +
      ').id, {windowId:window.id,index:-1}).then(() => window.id))');
    await waitFor(async () => {
      const { tabs } = JSON.parse(await connector.execute((await connector.prepare({ action: 'tabs' }, false, job)).id));
      return tabs.length === 0;
    }, 'task tab moved outside its authorized window');
    await assert.rejects(connector.prepare(task, false, job), { code: 'BROWSER_TARGET_UNAVAILABLE' });
    await evaluate(optionsSession, 'chrome.windows.remove(' + movedWindow + ')');
    connector.finishRun(job.runId);
    await waitFor(async () => !connector.state().page || connector.state().page.url !== fixtureUrl + '/task', 'released task tab');
    await evaluate(optionsSession, 'document.querySelector("input[value=all]").click()');
    await waitFor(async () => connector.state().accessMode === 'all', 'all eligible tabs mode');
    await evaluate(optionsSession, 'chrome.tabs.query({}).then(tabs => chrome.runtime.sendMessage({ action: "pause", tabId: tabs.find(tab => tab.url === ' +
      JSON.stringify(secondUrl) + ').id }))');
    await waitFor(async () => {
      const { tabs } = JSON.parse(await connector.execute((await connector.prepare({ action: 'tabs' })).id));
      return tabs.length === 1 && tabs[0].url === fixtureUrl + '/next';
    }, 'paused tab and released task excluded from all-tabs mode');
    connector.revoke();
    await waitFor(() => evaluate(optionsSession, 'Promise.all([chrome.storage.local.get("browserControlAutomatic"), chrome.alarms.getAll()]).then(([state, alarms]) => state.browserControlAutomatic === false && !alarms.length)'),
      'explicit disconnect disables automatic pairing');
  } finally {
    if (debug) {
      await debug.call('Browser.close').catch(() => {});
      debug.close();
    }
    if (chrome?.pid && chrome.exitCode === null) {
      const exited = once(chrome, 'exit');
      chrome.kill();
      await Promise.race([exited, delay(2500)]);
    }
    await connector?.dispose();
    await new Promise(done => fixture.close(done));
    await rm(scratch, { recursive: true, force: true, maxRetries: 4 });
  }
});
