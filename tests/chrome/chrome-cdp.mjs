import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { build } from 'esbuild';
import WebSocket from 'ws';

const chromium = process.env.HARNESS_TEST_CHROMIUM;
const root = resolve(import.meta.dirname, '../..');

async function waitForChrome(profile) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const version = await readFile(resolve(profile, 'DevToolsActivePort'), 'utf8').catch(() => undefined);
    if (version?.includes('/devtools/browser/')) return Number(version.split(/\r?\n/)[0]);
    await delay(100);
  }
  throw new Error('The isolated Chrome debugging endpoint did not start.');
}

async function changeTaskDocument(port, currentUrl, destination) {
  const pages = await new Promise((resolve, reject) => {
    get(`http://127.0.0.1:${port}/json/list`, { signal: globalThis.AbortSignal.timeout(10_000) }, response => {
      response.setEncoding('utf8');
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.once('error', reject);
      response.once('end', () => resolve(body));
    }).once('error', reject);
  }).then(JSON.parse);
  const page = pages.find(candidate => candidate.type === 'page' && candidate.url === currentUrl);
  assert.ok(page, 'Expected the isolated task page');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const waitFor = predicate => new Promise((resolve, reject) => {
    const signal = globalThis.AbortSignal.timeout(10_000);
    function onMessage(data) {
      const message = JSON.parse(data.toString());
      if (!predicate(message)) return;
      socket.off('message', onMessage);
      resolve(message);
    }
    signal.addEventListener('abort', () => {
      socket.off('message', onMessage);
      reject(signal.reason);
    }, { once: true });
    socket.on('message', onMessage);
  });
  try {
    await once(socket, 'open', { signal: globalThis.AbortSignal.timeout(10_000) });
    const enabled = waitFor(message => message.id === 1);
    socket.send(JSON.stringify({ id: 1, method: 'Page.enable' }));
    assert.ok(!(await enabled).error);
    const completed = Promise.all([waitFor(message => message.id === 2), waitFor(message => message.method === 'Page.loadEventFired')]);
    socket.send(JSON.stringify(destination
      ? { id: 2, method: 'Page.navigate', params: { url: destination } }
      : { id: 2, method: 'Page.reload' }));
    const [changed] = await completed;
    assert.ok(!changed.error);
  } finally {
    socket.close();
  }
}

test('Chrome DevTools connects to an isolated Chrome and owns only the approved task tab', {
  skip: chromium && process.platform === 'win32' ? false : 'Set HARNESS_TEST_CHROMIUM for an isolated Windows Chrome',
  timeout: 60_000,
}, async () => {
  const built = await build({ stdin: { resolveDir: root, contents: `
      export * from './src/main/chrome/dailyChromeBrowser.ts';
      export * from './src/main/browser-control/browser-router.ts';
    ` },
    platform: 'node', format: 'cjs', bundle: true, write: false, packages: 'external' });
  const compiled = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
  const { browserRouter, chromeDevToolsPackageEntry, createDailyChromeBrowser } = compiled.exports;
  let starts = 0;
  const browser = createDailyChromeBrowser({ async resolveRuntime() {
    starts++;
    return { nodePath: process.execPath, entryPath: resolve(root, 'node_modules', chromeDevToolsPackageEntry) };
  } });
  const unavailable = () => { throw new Error('Used the wrong browser route'); };
  const inactive = { prepare: unavailable, execute: unavailable, cancel() {}, invalidate() {} };
  let extensionOnline = false;
  let extensionOpen = 0;
  let embeddedAllowed = false;
  const router = browserRouter({
    daily: { ...browser, prepare: (input, job) => browser.prepare(input, false, job) },
    embedded: inactive,
    chrome: { ...inactive,
      state: () => ({ connected: extensionOnline }),
      async prepare(command) {
        assert.equal(command.action, 'open');
        return { id: 'extension-request', path: 'Chrome · extension', content: command.url };
      },
      async execute() {
        extensionOpen++;
        throw Object.assign(new Error('Extension disconnected before dispatch.'), { code: 'BROWSER_CONNECTION_UNAVAILABLE' });
      },
    },
    embeddedAllowed: () => embeddedAllowed, enabled: () => true, changed() {}, withdraw() {},
  });
  const output = resolve(root, 'build');
  await mkdir(output, { recursive: true });
  const scratch = await mkdtemp(resolve(output, 'chrome-cdp-test-'));
  const profile = resolve(scratch, 'Google/Chrome/User Data');
  const fixture = createServer((request, response) => {
    if (request.url === '/redirect') { response.writeHead(302, { Location: '/?token=private-token' }).end(); return; }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (request.url === '/personal') { response.end('<h1>Private fixture tab</h1>'); return; }
    response.end('<title>Chrome fixture title</title><h1>Chrome task fixture</h1><label>Task input <input value="private-input"></label>' +
      '<button onclick="this.textContent=\'Stored fixture\'">Save fixture</button>');
  });
  let chrome;
  const previous = process.env.LOCALAPPDATA;
  try {
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const address = 'http://127.0.0.1:' + fixture.address().port;
    chrome = spawn(chromium, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
      '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-sync',
      '--no-first-run', address + '/personal'], { windowsHide: true, stdio: 'ignore' });
    await once(chrome, 'spawn');
    const port = await waitForChrome(profile);
    process.env.LOCALAPPDATA = scratch;

    await browser.test();
    assert.equal(browser.state().connected, false);
    router.sync('session');
    const prepare = (input, runId = 'task-run') => router.prepare(input, {
      runId, sessionId: 'session', callId: 'call', step: 'prepare', deviceJob: 'job', kind: 'browser', input,
    });
    const run = async input => JSON.parse((await router.execute((await prepare(input)).id)).text);
    assert.deepEqual(await run({ action: 'tabs' }), { ok: true, tabs: [], tabCount: 0 });
    const canceled = await prepare({ action: 'open', url: address + '/canceled' });
    router.cancel(canceled.id);
    await assert.rejects(router.execute(canceled.id), { code: 'BROWSER_NOT_DISPATCHED' });
    assert.equal(starts, 1);

    const taskUrl = address + '/task?view=fixture#step';
    const opened = await run({ action: 'open', url: taskUrl });
    assert.equal(opened.url, taskUrl);
    assert.equal(browser.state().connected, true);
    extensionOnline = true;
    assert.deepEqual((await run({ action: 'tabs' })).tabs.map(tab => tab.url), [opened.url]);
    await assert.rejects(browser.prepare({ action: 'snapshot', targetId: opened.targetId }, false, { runId: 'another-run' }),
      { code: 'BROWSER_TARGET_UNAVAILABLE' });
    const { snapshot } = await run({ action: 'snapshot', targetId: opened.targetId });
    assert.match(snapshot, /Chrome task fixture/);
    assert.doesNotMatch(snapshot, /Private fixture tab|private-input/);
    const input = snapshot.match(/uid=(\w+) textbox "Task input *"/)?.[1];
    const button = snapshot.match(/uid=(\w+) button "Save fixture"/)?.[1];
    assert.ok(input && button, snapshot);
    await run({ action: 'act', request: { action: 'type', ref: input, text: 'test data' } });
    await run({ action: 'act', request: { action: 'click', ref: button } });
    const { snapshot: updated } = await run({ action: 'snapshot', query: 'Stored fixture' });
    assert.match(updated, /Stored fixture/);

    const navigated = await prepare({ action: 'snapshot', targetId: opened.targetId });
    assert.equal(navigated.path, address + '/task');
    assert.match(navigated.content, /Chrome fixture title/);
    assert.doesNotMatch(navigated.content, /view=fixture|#step/);
    const nextUrl = address + '/other-task';
    await changeTaskDocument(port, taskUrl, nextUrl);
    await assert.rejects(router.execute(navigated.id), { code: 'BROWSER_TARGET_UNAVAILABLE' });

    const reloaded = await prepare({ action: 'screenshot', targetId: opened.targetId, type: 'png' });
    assert.equal(reloaded.path, nextUrl);
    await changeTaskDocument(port, nextUrl);
    await assert.rejects(router.execute(reloaded.id), { code: 'BROWSER_TARGET_UNAVAILABLE' });

    await browser.test();
    assert.equal(browser.state().connected, true);
    const capture = router.execute((await prepare({ action: 'screenshot', type: 'png' })).id);
    embeddedAllowed = true;
    router.embeddedPolicyChanged();
    assert.equal(router.view().switching, true);
    const screenshot = await capture;
    assert.equal(screenshot.image.mimeType, 'image/png');
    assert.match(screenshot.image.data, /^iVBORw0KGgo/);
    assert.equal(router.view().effective, 'embedded');
    assert.equal(extensionOpen, 0);
    router.finishRun('task-run');
    await assert.rejects(browser.prepare({ action: 'snapshot', targetId: opened.targetId }, false, { runId: 'task-run' }),
      { code: 'BROWSER_TARGET_UNAVAILABLE' });
    assert.equal(browser.state().connected, false);

    const redirect = await prepare({ action: 'open', browser: 'chrome', url: address + '/redirect' }, 'redirect-run');
    assert.equal(redirect.path, 'Chrome · extension');
    await assert.rejects(router.execute(redirect.id), error =>
      error.code === 'TOOL_OUTCOME_UNKNOWN' && !error.message.includes('private-token'));
    assert.equal(extensionOpen, 1);
  } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    await browser.dispose();
    if (chrome?.pid && chrome.exitCode === null) {
      const exited = once(chrome, 'exit');
      chrome.kill();
      await Promise.race([exited, delay(2500)]);
    }
    await new Promise(done => fixture.close(done));
    await rm(scratch, { recursive: true, force: true, maxRetries: 4 });
  }
});
