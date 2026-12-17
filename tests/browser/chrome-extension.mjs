import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

import { assembleChromeExtension } from '../../plugins/chrome-extensions/browser-control/scripts/build.mjs';
import { extensionIdentity, startTestChromium, waitFor } from './chrome-test-fixture.mjs';

const chromium = process.env.HARNESS_TEST_CHROMIUM;
const root = resolve(import.meta.dirname, '../..');

test('isolated Chromium controls shared desktop tabs and keeps task pages scoped to their runs', {
  skip: chromium ? false : 'Set HARNESS_TEST_CHROMIUM to an isolated-test Chrome executable', timeout: 65000,
}, async () => {
  await mkdir(resolve(root, 'build'), { recursive: true });
  const scratch = await mkdtemp(resolve(root, 'build/chrome-extension-test-'));
  assert.equal(dirname(scratch), resolve(root, 'build'));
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
  const connectors = new Set();
  let debug;
  try {
    await assembleChromeExtension(out);
    const background = resolve(out, 'background.js');
    await writeFile(background, "import './test-local-pairing.js';\n" + await readFile(background, 'utf8'));
    // The isolated browser must not auto-start pairing with a user's registered desktop instance.
    await writeFile(resolve(out, 'test-local-pairing.js'), `
const sendNativeMessage = chrome.runtime.sendNativeMessage.bind(chrome.runtime);
chrome.runtime.sendNativeMessage = async (host, message) => {
  if (message?.type !== 'pair') return sendNativeMessage(host, message);
  if (host !== 'com.browser_control.harness_dev') throw new Error('Unexpected native host');
  const { testLocalPairing } = await chrome.storage.session.get('testLocalPairing');
  return testLocalPairing ? { pairing: testLocalPairing } : { error: 'unavailable' };
};
`);
    const { key } = JSON.parse(await readFile(resolve(out, 'manifest.json'), 'utf8'));
    const extensionId = extensionIdentity(key);
    const bundled = await build({ entryPoints: [resolve(root, 'src/main/chrome/chromeConnector.ts')], bundle: true,
      format: 'cjs', platform: 'node', packages: 'external', write: false });
    const compiled = { exports: {} };
    new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
    const createConnector = () => {
      const connector = compiled.exports.createChromeConnector();
      connectors.add(connector);
      return connector;
    };
    const connector = createConnector();

    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const fixtureUrl = 'http://127.0.0.1:' + fixture.address().port;
    debug = await startTestChromium({ chromium, profile, extension: out, initialUrl: fixtureUrl });
    assert.equal(debug.extensionId, extensionId);
    const { call, locate, attach, evaluate } = debug;
    const tab = await waitFor(() => locate([{ type: 'tab' }], fixtureUrl + '/'), 'fixture tab');
    const optionsUrl = 'chrome-extension://' + extensionId + '/options.html';
    await call('Target.createTarget', { url: optionsUrl, background: true });
    const optionPage = await waitFor(() => locate([{ type: 'page' }], optionsUrl), 'extension options');
    const optionsSession = await attach(optionPage);
    await waitFor(() => evaluate(optionsSession, 'document.querySelector("#pairingString")?.disabled === false'), 'options initialization');
    const readStatus = () => evaluate(optionsSession, 'document.querySelector("#connectionStatus").textContent');
    const readMessage = () => evaluate(optionsSession, 'document.querySelector("#message").textContent');
    const enterPairing = text => evaluate(optionsSession, 'document.querySelector("#pairingString").value=' + JSON.stringify(text) +
      ';document.querySelector("#pairingString").dispatchEvent(new Event("input"));document.querySelector("#pair").click()');
    const pairManually = async host => {
      const offer = await host.startPairing();
      await enterPairing(offer.endpoint + '/' + offer.code);
      await waitFor(async () => host.state().connected && await readStatus() === 'Connected' &&
        await evaluate(optionsSession, 'document.querySelector("#pairingString").value === ""'), 'confirmed manual pairing');
    };
    await evaluate(optionsSession, 'document.querySelector("#disconnectAutomatic").click()');
    await waitFor(() => evaluate(optionsSession, 'document.querySelector("#accessMode").disabled &&' +
      'document.querySelector("#disconnectManual").disabled && document.querySelector("#disconnectAutomatic").disabled &&' +
      'document.querySelector("#bootstrapStatus").textContent === "Automatic setup disabled"'), 'unpaired controls');
    assert.equal(await readStatus(), 'Not paired');
    await enterPairing('invalid');
    await waitFor(async () => (await readMessage()).includes('Invalid pairing string'), 'invalid pairing feedback');
    const automaticPairing = await connector.startPairing();
    await evaluate(optionsSession, 'chrome.storage.session.set({testLocalPairing:' +
      JSON.stringify(automaticPairing.endpoint + '/' + automaticPairing.code) +
      '}).then(() => document.querySelector("#useLocal").click())');
    await waitFor(async () => connector.state().connected && await readStatus() === 'Connected', 'native discovery pairs the relay');
    await evaluate(optionsSession, 'chrome.storage.session.remove("testLocalPairing").then(() => document.querySelector("#disconnectAutomatic").click())');
    await waitFor(async () => !connector.state().connected && await readStatus() === 'Not paired', 'close the native relay');
    assert.deepEqual(await evaluate(optionsSession, `(async () => {
      const { renderRichContent, formatGroupTimestamp } = await import('./modules/sidepanel-rich-content.js');
      const host = document.createElement('div');
      document.body.append(host);
      const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN2sAAAAASUVORK5CYII=';
      renderRichContent(host, { role: 'assistant', rawMessage: { content: [
        { type: 'attachment', attachment: { kind: 'image', name: 'Capture', url: pixel } },
      ], delivery: { mediaUrls: ['report.xlsx'] } } }, () => undefined, async () => { throw new Error('unavailable'); });
      host.querySelector('img').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
      const preview = document.querySelector('dialog.image-preview[open]');
      if (!preview) throw new Error('No keyboard-accessible image preview');
      const magnified = preview.querySelector('img');
      magnified.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, cancelable: true }));
      const zoomed = magnified.style.transform;
      preview.querySelector('.image-preview-reset').click();
      const reset = magnified.style.transform;
      preview.close();
      host.querySelector('button.chrome-delivery-card').click();
      await new Promise(done => setTimeout(done, 0));
      const result = { zoomed, reset, icon: host.querySelector('[data-file-icon-kind]').dataset.fileIconKind,
        openFailure: Boolean(host.querySelector('.chrome-delivery-card__status').textContent),
        time: formatGroupTimestamp(new Date(2026, 11, 7, 13, 8)) };
      host.remove();
      return result;
    })()`), { zoomed: 'translate(0px, 0px) scale(1.15)', reset: 'translate(0px, 0px) scale(1)',
      icon: 'excel', openFailure: true, time: '2026-12-07 13:08' });
    await pairManually(connector);
    await evaluate(optionsSession, 'document.querySelector("#useLocal").click()');
    await waitFor(async () => await readMessage() === 'Pairing saved.' &&
      await evaluate(optionsSession, '!document.querySelector("#useLocal").disabled'), 'existing manual pairing reused');
    assert.equal(connector.state().connected, true);
    const share = async current => {
      await call('Target.activateTarget', { targetId: current.targetId });
      await call('Extensions.triggerAction', { id: extensionId, targetId: current.targetId });
      const panelUrl = 'chrome-extension://' + extensionId + '/sidepanel.html';
      const panel = await waitFor(async () => (await call('Target.getTargets')).targetInfos.find(
        target => target.url.startsWith(panelUrl + '?tabId='),
      ), 'Chrome Assistant side panel');
      const session = await attach(panel);
      await waitFor(() => evaluate(session, '(() => { const button = document.querySelector("#attach");' +
        ' if (button?.getAttribute("aria-expanded") !== "true") button?.click();' +
        ' return button?.getAttribute("aria-expanded") === "true"; })()'), 'side panel controls');
      await waitFor(() => evaluate(session, '!document.querySelector("#tabSharing")?.hidden'), 'paired Chrome tab action');
      await evaluate(session, 'document.querySelector("#tabSharing").click()');
      await waitFor(async () => {
        const { tabs } = JSON.parse(await connector.execute((await connector.prepare({ action: 'tabs' })).id));
        return tabs.some(tab => tab.url === current.url);
      }, 'shared Chrome tab');
      await call('Target.closeTarget', { targetId: panel.targetId }).catch(error => {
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
    const up = await pageScroll('PageUp');
    const afterUp = await evaluate(pageSession, 'document.querySelector("#scroll-fixture").scrollTop');
    assert.ok(up.scrolled && up.deltaY < 0);
    assert.equal(up.deltaY, afterUp - down.deltaY);
    assert.equal(await evaluate(pageSession, 'window.scrollY'), 0);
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
    await evaluate(optionsSession, 'document.querySelector("#accessMode").value="all";document.querySelector("#accessMode").dispatchEvent(new Event("change"))');
    await waitFor(async () => connector.state().accessMode === 'all', 'all eligible tabs mode');
    await evaluate(optionsSession, 'chrome.tabs.query({}).then(tabs => chrome.runtime.sendMessage({ action: "pause", tabId: tabs.find(tab => tab.url === ' +
      JSON.stringify(secondUrl) + ').id }))');
    await waitFor(async () => {
      const { tabs } = JSON.parse(await connector.execute((await connector.prepare({ action: 'tabs' })).id));
      return tabs.length === 1 && tabs[0].url === fixtureUrl + '/next';
    }, 'paused tab and released task excluded from all-tabs mode');
    await call('Target.activateTarget', { targetId: optionPage.targetId });
    const replacement = createConnector();
    await pairManually(replacement);
    await waitFor(() => !connector.state().connected, 'manual re-pair releases previous relay');
    await replacement.dispose();
    connectors.delete(replacement);
    await waitFor(async () => await readStatus() === 'Paired · relay unavailable', 'saved pairing with unavailable relay');
    assert.equal(await evaluate(optionsSession, '!document.querySelector("#accessMode").disabled &&' +
      '!document.querySelector("#disconnectManual").disabled && !document.querySelector("#disconnectAutomatic").disabled'), true);
    await evaluate(optionsSession, 'document.querySelector("#disconnectManual").click()');
    await waitFor(async () => await readStatus() === 'Not paired', 'forget unavailable manual relay');
    const reconnected = createConnector();
    await pairManually(reconnected);
    reconnected.revoke();
    await waitFor(() => evaluate(optionsSession, 'Promise.all([chrome.storage.local.get("browserControlAutomatic"), chrome.alarms.getAll()]).then(([state, alarms]) => state.browserControlAutomatic === false && !alarms.length)'),
      'explicit disconnect disables automatic pairing');
  } finally {
    await debug?.close();
    await Promise.all([...connectors].map(connector => connector.dispose()));
    await new Promise(done => fixture.close(done));
    await rm(scratch, { recursive: true, force: true, maxRetries: 4 });
  }
});
