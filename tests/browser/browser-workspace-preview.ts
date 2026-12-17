import assert from 'node:assert/strict';
import { once } from 'node:events';
import { linkSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { app, BrowserWindow, WebContentsView } from 'electron';

import { createBackgroundBrowser } from '../../src/main/browser/agent/background-browser.js';
import type { BrowserWorkspaceFor } from '../../src/main/browser/agent/browser-tools.js';
import { createBrowserWorkspaceFiles } from '../../src/main/browser/agent/browser-workspace-files.js';
import { applyBrowserProxy, connectBrowser } from '../../src/main/browser/browser.js';
import { registerFilePreviewScheme } from '../../src/main/ipc/app/file-preview-assets.js';
import { BrowserOption, BrowserOptionChannel } from '../../src/shared/browser/browser-options.js';
import { BrowserChannel, type BrowserState } from '../../src/shared/browser/browser.js';
import type { DeviceJob } from '../../src/shared/protocol.js';

registerFilePreviewScheme();

const job = { sessionId: 'preview-session', runId: 'preview-run', callId: 'preview-call' } as DeviceJob;
async function verify() {
  await app.whenReady();
  const userData = app.getPath('userData');
  const workspace = join(userData, 'workspace');
  const report = 'report/index.html';
  const directory = join(userData, 'browser');
  mkdirSync(join(workspace, 'report'), { recursive: true });
  const privateFile = join(userData, 'outside.js');
  writeFileSync(privateFile, "document.body.append('Outside workspace')");
  linkSync(privateFile, join(workspace, 'linked.js'));
  writeFileSync(join(workspace, 'report', 'report.js'), "document.querySelector('button').onclick = () => {" +
    " fetch('data.json').then(response => response.json()).then(data => document.querySelector('p').textContent = data.message); };");
  writeFileSync(join(workspace, 'report', 'data.json'), JSON.stringify({ message: 'Relative data loaded' }));
  writeFileSync(join(workspace, 'report', 'sheet.css'), 'button { color: rgb(11, 20, 30); }');
  const window = new BrowserWindow({ show: false });
  let siteHits = 0;
  const site = createServer((_request, response) => { siteHits++; response.end('fixture'); });
  const handlers = new Map<string, (value: unknown, extra: unknown) => unknown>();
  let workspaceSelected = true;
  let runActive = true;
  const workspaceFor: BrowserWorkspaceFor = (_job, current) => createBrowserWorkspaceFiles({
    workspace, canWrite: false, current: () => runActive && current(), workspaceCurrent: () => workspaceSelected,
  });
  const invoke = (channel: string, value?: unknown, extra?: unknown) => handlers.get(channel)!(value, extra);
  const state = () => invoke(BrowserChannel.State) as BrowserState;
  const layout = (id: string) => invoke(BrowserChannel.Layout, id, {
    revision: state().viewportRevision, bounds: { x: 0, y: 0, width: 640, height: 480 },
  });
  try {
    site.listen(0, '127.0.0.1');
    await once(site, 'listening');
    const address = site.address();
    assert.ok(address && typeof address === 'object');
    const source = pathToFileURL(privateFile).href;
    const markup = '<!doctype html><title>Workspace report</title><link rel="stylesheet" href="sheet.css">' +
      '<button>Inspect data</button><p>Ready for inspection</p><label><input id="result" type="checkbox" checked>Result</label>' +
      '<button id="pending" disabled>Pending</button><script src="report.js"></script>' +
      '<script src="../linked.js"></script><script src="' + source + '"></script>' +
      '<img src="http://127.0.0.1:' + address.port + '/unapproved-network">';
    const file = join(workspace, report);
    writeFileSync(file, markup);
    await applyBrowserProxy({ mode: 'direct', url: '', bypass: '' }, directory);
    const browser = connectBrowser(window, (channel, handler) => { handlers.set(channel, handler); }, directory,
      true, () => 'en', () => 10, async () => undefined, () => {}, undefined, workspaceFor);
    browser.sync(job.sessionId);

    const old = await browser.prepare({ action: 'openFile', path: report }, job);
    writeFileSync(file, markup + '<span>Updated revision</span>');
    await assert.rejects(browser.execute(old.id), { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
    await assert.rejects(browser.prepare({ action: 'openFile', path: '../outside.js' }, job),
      { code: 'BROWSER_FILE_BAD_PATH' });

    const cancelled = await browser.prepare({ action: 'openFile', path: report }, job);
    const pending = browser.execute(cancelled.id);
    runActive = false;
    await assert.rejects(pending, { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
    assert.equal(state().activeId, undefined);
    runActive = true;

    const permit = await browser.prepare({ action: 'openFile', path: report }, job);
    assert.equal(permit.path, report);
    const creating = browser.execute(permit.id);
    for (let attempt = 0; !state().activeId && attempt < 50; attempt++) await delay(20);
    const id = state().activeId;
    assert.ok(id);
    layout(id);
    const opened = JSON.parse(await creating as string);
    assert.equal(opened.ready, true);
    assert.equal(opened.path, report);
    assert.equal(opened.targetId, id);
    const view = window.contentView.children.find(child => child instanceof WebContentsView);
    assert.ok(view instanceof WebContentsView);
    assert.equal(await view.webContents.executeJavaScript('getComputedStyle(document.querySelector("button")).color'), 'rgb(11, 20, 30)');
    assert.deepEqual(await invoke(BrowserOptionChannel.Command, {
      type: BrowserOption.Zoom, factor: 1.2, tabId: id, revision: state().documentRevision, url: opened.url,
    }), { ok: true, zoomFactor: 1.2 });
    const snapshot = await browser.prepare({ action: 'snapshot', targetId: id }, job);
    const observed = JSON.parse(await browser.execute(snapshot.id) as string);
    assert.match(observed.text, /Ready for inspection/);
    assert.doesNotMatch(observed.text, /Outside workspace/);
    const click = await browser.prepare({ action: 'click', ref: observed.controls[0].ref, targetId: id }, job);
    await browser.execute(click.id);
    const wait = await browser.prepare({ action: 'wait', text: 'Relative data loaded', targetId: id }, job);
    assert.deepEqual(JSON.parse(await browser.execute(wait.id) as string), { matched: true });
    for (const [selector, selectorState, matched] of [
      ['#result', 'checked', true], ['#pending', 'enabled', false], ['#pending', 'disabled', true],
    ] as const) {
      const condition = await browser.prepare({ action: 'wait', selector, selectorState, timeoutMs: 200, targetId: id }, job);
      assert.deepEqual(JSON.parse(await browser.execute(condition.id) as string), { matched });
    }
    assert.equal(siteHits, 0);
    assert.equal(await view.webContents.executeJavaScript('document.body.innerText.includes("Outside workspace")'), false);
    await assert.rejects(browser.prepare({ action: 'open', url: opened.url }, job), { code: 'BROWSER_UNSUPPORTED_ACTION' });

    const background = createBackgroundBrowser({
      profile: browser.prepareProfile, language: () => 'en', maxTabs: () => 2, workspaceFor,
    });
    try {
      const prepared = await background.prepare({ action: 'openFile', path: report }, job);
      const offscreen = JSON.parse(await background.execute(prepared.id) as string);
      assert.equal(offscreen.ready, true);
      assert.notEqual(offscreen.url, opened.url);
      const snapshot = await background.prepare({ action: 'snapshot', targetId: offscreen.targetId }, job);
      assert.match(String(await background.execute(snapshot.id)), /Ready for inspection/);
      const stale = await browser.prepare({ action: 'snapshot', targetId: id }, job);
      workspaceSelected = false;
      await assert.rejects(browser.execute(stale.id), { code: 'BROWSER_NOT_DISPATCHED' });
      await assert.rejects(background.prepare({ action: 'snapshot', targetId: offscreen.targetId }, job));
    } finally {
      background.dispose();
    }
  } finally {
    window.destroy();
    site.closeAllConnections();
    await new Promise<void>(resolve => site.close(() => resolve()));
  }
}

void verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
