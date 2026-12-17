import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Context } from '@deepseek-ai/cordis';
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl';

import { assembleChromeExtension } from '../../plugins/chrome-extensions/browser-control/scripts/build.mjs';
import { replyToFixtureTitle } from '../tooling/fixture-model-title.mjs';
import { extensionIdentity, startTestChromium, waitFor } from './chrome-test-fixture.mjs';

const root = resolve(import.meta.dirname, '../..');
const chromium = process.env.HARNESS_TEST_CHROMIUM;
const build = resolve(root, process.env.HARNESS_TEST_BUILD ?? 'dist');
const main = resolve(build, 'main.cjs');
const nativeHost = resolve(build, 'chrome-native/BrowserControlHost.exe');
const electronMarker = resolve(root, 'node_modules/electron/path.txt');
const model = 'website-smoke';
const prompt = 'Answer the isolated website request.';
const answer = 'The isolated website received this result.';
const directPrompt = 'Answer the authorized direct website request.';
const directAnswer = 'The same page received the direct result.';
const draftPrivatePrompt = 'Draft a reply with no website result.';
const directPrivatePrompt = 'Send a reply with no website result.';
const resumedPrompt = 'Continue on the original Chrome workspace after changing the desktop workspace.';
const resumedAnswer = 'The original Chrome scope continued the native thread.';
const throttlePrompt = 'Recover the Chrome request after explicit throttling.';
const throttleStopPrompt = 'Stop the Chrome request during its throttle wait.';
const throttleAnswer = 'The same Chrome turn completed after throttling.';
const replacementPrompt = 'Continue this exact Chrome session with a different provider.';
const replacementAnswer = 'The selected replacement provider continued the original Chrome history.';
const primaryModelId = 'browser-smoke-primary';
const replacementModelId = 'browser-smoke-alternate';
const replacementModelRef = 'catalog:' + replacementModelId;
const developmentNativeHost = 'com.browser_control.harness_dev';
const registryRoot = 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\';
const run = promisify(execFile);
const cliMessage = 'Read the saved native CLI history.';
const appServerMessage = 'Read the app-server thread from another product profile.';

async function seedHistory(home, id, compression, title) {
  await mkdir(home, { recursive: true });
  const context = new Context();
  const persistence = new JsonlSessionPersistence(context, { root: resolve(home, 'sessions'), compression });
  const time = Date.now();
  await using session = await persistence.create({ version: 4, id, cwd: home, createdAt: time, isSeeded: false });
  await session.append([
    { type: 'user/message', seq: 0, time, surfaceOp: 'append',
      data: { role: 'user', id: id + '-message', source: { kind: 'user' }, content: [{ type: 'text', text: title }] } },
    { type: 'session/title', seq: 1, time, data: { title, messageSeqs: [], source: { kind: 'user' } } },
  ]);
}

async function prepareNativeAlias(directory, alias) {
  // The test leaves existing DeepDesk and JustDo registrations in place.
  const background = resolve(directory, 'background.js');
  await writeFile(background, "import './test-native-messaging.js';\n" + await readFile(background, 'utf8'));
  await writeFile(resolve(directory, 'test-native-messaging.js'), `
const original = chrome.runtime.connectNative.bind(chrome.runtime);
chrome.runtime.connectNative = name => {
  if (name !== ${JSON.stringify(developmentNativeHost)}) throw new Error('Unexpected native host');
  return original(${JSON.stringify(alias)});
};\n`);
}

async function startDesktop({ scratch, modelUrl, replacementProvider }) {
  const home = resolve(scratch, 'home');
  const data = resolve(scratch, 'app-data');
  await Promise.all([mkdir(home), mkdir(data)]);
  const { productName } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const officialProfile = resolve(home, '.dsh');
  const workspace = resolve(scratch, 'moved 工作区');
  const settings = resolve(data, productName, 'settings');
  const inactiveProfile = resolve(data, productName, 'harness/profiles', 'f'.repeat(64));
  const appServerId = 'b2fae8e2-ab5e-44d9-ae64-dfa71015dbfa';
  const historicalChromeId = 'd74f96f2-b29e-4d7c-bb97-20fa30ed152d';
  const historicalChromeMessage = 'Chrome history retained from another runtime profile';
  await Promise.all([
    mkdir(workspace),
    mkdir(settings, { recursive: true }),
    seedHistory(officialProfile, 'session-79d11f16-141e-47cf-85b5-64322fb96460', 'zstd', cliMessage),
    seedHistory(inactiveProfile, appServerId, 'none', appServerMessage),
  ]);
  await seedHistory(inactiveProfile, historicalChromeId, 'none', historicalChromeMessage);
  await writeFile(resolve(inactiveProfile, 'active.json'), JSON.stringify({
    sessionId: appServerId,
    sessions: [
      { id: appServerId, source: 'external', title: appServerMessage, updatedAt: Date.now(), hasMessages: true },
      { id: historicalChromeId, source: 'chrome', title: historicalChromeMessage, updatedAt: Date.now(), hasMessages: true },
    ],
  }));
  await writeFile(resolve(settings, 'chrome-workspaces.json'), JSON.stringify([workspace]));
  await writeFile(resolve(settings, 'model.json'), JSON.stringify({
    activeId: primaryModelId, providers: [{
      id: 'browser-smoke-primary-provider', name: 'Original provider', enabled: true,
      baseURL: modelUrl, headerNames: [], models: [{ id: primaryModelId, name: model, model, enabled: true }],
    }, replacementProvider],
  }));
  await writeFile(resolve(workspace, 'moved-session-root.txt'), 'Workspace fixture for the moved Chrome session.');
  const entry = resolve(scratch, 'desktop.cjs');
  const registryPath = registryRoot + developmentNativeHost;
  // The harness registers a temporary alias for the actual native manifest.
  await writeFile(entry, `
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { isAbsolute, relative, sep, win32 } = require('node:path');
const subprocess = require('node:child_process');
const original = subprocess.execFile;
subprocess.execFile = function(program, ...options) {
  if (!/^reg(?:\\.exe)?$/i.test(win32.basename(program))) return original.call(this, program, ...options);
  const [args, _settings, done] = options;
  assert.equal(args[0], 'add');
  assert.equal(args[1], ${JSON.stringify(registryPath)});
  const manifest = args[args.indexOf('/d') + 1];
  const within = relative(${JSON.stringify(data)}, manifest);
  assert.ok(within && !isAbsolute(within) && within !== '..' && !within.startsWith('..' + sep));
  queueMicrotask(() => done(null, '', ''));
  process.send({ manifest });
};
app.setPath('home', ${JSON.stringify(home)});
app.setPath('appData', ${JSON.stringify(data)});
process.on('message', message => {
  if (message === 'close') { app.quit(); return; }
  const { sequence, source } = message;
  const contents = BrowserWindow.getAllWindows()[0]?.webContents;
  if (!contents) { process.send({ sequence }); return; }
  void contents.executeJavaScript(source).then(value => process.send({ sequence, value }),
    error => process.send({ sequence, error: error.message }));
});
require(${JSON.stringify(main)});
`);
  const electron = resolve(dirname(electronMarker), 'dist', (await readFile(electronMarker, 'utf8')).trim());
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: data, LOCALAPPDATA: data,
    DSH_HOME: officialProfile, HARNESS_NODE: process.execPath };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'HARNESS_API_KEY', 'HARNESS_MODEL', 'HARNESS_BASE_URL', 'HARNESS_BROWSER'])
    delete env[key];
  const desktop = spawn(electron, [entry, '--headless', '--disable-background-networking'],
    { env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const native = new Promise((done, fail) => {
    desktop.once('message', message => {
      void readFile(message.manifest, 'utf8').then(JSON.parse).then(done, fail);
    });
    desktop.once('error', fail);
    desktop.once('exit', code => fail(new Error('The isolated Electron fixture exited: ' + code)));
  });
  let lastRequest = 0;
  function evaluate(source) {
    return new Promise((done, fail) => {
      const sequence = ++lastRequest;
      const timeout = setTimeout(() => {
        desktop.off('message', response);
        fail(new Error('Timed out waiting for the desktop renderer.'));
      }, 8000);
      function response(message) {
        if (message.sequence !== sequence) return;
        clearTimeout(timeout);
        desktop.off('message', response);
        if (message.error) fail(new Error(message.error));
        else done(message.value);
      }
      desktop.on('message', response);
      desktop.send({ sequence, source });
    });
  }
  return { native, evaluate, workspace, historicalChromeId, historicalChromeMessage, async close() {
    if (desktop.connected) desktop.send('close');
    if (desktop.pid && desktop.exitCode === null && desktop.signalCode === null) {
      await Promise.race([once(desktop, 'exit'), delay(2500)]);
      if (desktop.exitCode === null && desktop.signalCode === null) desktop.kill();
    }
  } };
}

test('Chrome preserves website draft and direct modes, result privacy and native session history', {
  skip: !chromium || process.platform !== 'win32' ? 'Set HARNESS_TEST_CHROMIUM to an isolated Windows Chromium executable' : false,
  timeout: 90000,
}, async t => {
  assert.ok([main, nativeHost, electronMarker].every(existsSync), 'Build DeepDesk before running the Chrome website smoke test');
  const parent = resolve(root, 'build');
  await mkdir(parent, { recursive: true });
  const scratch = await mkdtemp(resolve(parent, 'chrome-website-test-'));
  assert.equal(dirname(scratch), parent);
  const extension = resolve(scratch, 'extension');
  let desktop, browser, origin, fixtureFailure;
  let registered = false;
  const alias = 'com.browser_control.test_' + randomUUID().replaceAll('-', '');
  const registryKey = registryRoot + alias;
  const requests = [];
  const throttles = new Map();
  const routes = [];
  const finishDirect = Promise.withResolvers();
  const html = `<button type="button" id="launch">Launch website fixture</button>
<button type="button" id="direct">Launch direct website fixture</button>
<button type="button" id="draftPrivate">Launch draft without result</button>
<button type="button" id="directPrivate">Launch direct without result</button>
<script src="/chrome-assistant.js"></script><script>
  function bindWebsiteRequest(id, prompt, mode, result = 'final') {
    const state = window.websiteTest[id] = {};
    const button = document.getElementById(id);
    button.addEventListener('click', event => { state.trusted = event.isTrusted; });
    return chromeAssistant.bind(button, { prompt, mode, result }, {
      onRequest: value => { state.handle = value; state.requestId = value.requestId; },
      onStatus: value => { state.receipt = value; },
      onResult: value => { state.result = value; },
      onError: error => { state.error = error.code; },
      onActionRequired: error => { state.error = error.code; },
    }).then(() => { state.bound = true; }, error => { state.error = error.code; });
  }
  window.websiteTest = {};
  void bindWebsiteRequest('launch', ${JSON.stringify(prompt)}, 'draft');
  window.bindDirect = () => bindWebsiteRequest('direct', ${JSON.stringify(directPrompt)}, 'send');
  window.bindPrivate = () => Promise.all([
    bindWebsiteRequest('draftPrivate', ${JSON.stringify(draftPrivatePrompt)}, 'draft', 'none'),
    bindWebsiteRequest('directPrivate', ${JSON.stringify(directPrivatePrompt)}, 'send', 'none'),
  ]);
</script>`;
  const fixture = createServer((request, response) => {
    void (async () => {
      if (request.url === '/chrome-assistant.js') {
        routes.push(request.url);
        const sdk = await readFile(resolve(extension, 'chrome-assistant.js'));
        response.writeHead(200, { 'content-type': 'text/javascript' }).end(sdk);
      } else if (request.url === '/v1/chat/completions' || request.url === '/replacement/v1/chat/completions') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (replyToFixtureTitle(response, message)) return;
        routes.push(request.url);
        requests.push(message.messages);
        if (request.url.startsWith('/replacement/')) {
          assert.ok(message.messages.some(value => value.role === 'user' && JSON.stringify(value.content).includes(prompt)));
          assert.ok(JSON.stringify(message.messages.findLast(value => value.role === 'user')?.content).includes(replacementPrompt));
          const chunk = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ id: 'website-smoke-replacement',
            object: 'chat.completion.chunk', model, created: 1, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
          response.writeHead(200, { 'content-type': 'text/event-stream' }).end(
            chunk({ role: 'assistant', content: replacementAnswer }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
          return;
        }
        const newestUser = message.messages.findLast(value => value.role === 'user');
        const latestThrottle = newestUser &&
          [throttlePrompt, throttleStopPrompt].some(text => JSON.stringify(newestUser.content).includes(text)) && newestUser;
        const throttle = latestThrottle && (JSON.stringify(latestThrottle.content).includes(throttleStopPrompt) ?
          throttleStopPrompt : throttlePrompt);
        if (throttle) {
          const attempts = (throttles.get(throttle) ?? 0) + 1;
          throttles.set(throttle, attempts);
          if (attempts === 1 || throttle === throttleStopPrompt) {
            response.writeHead(429, { 'content-type': 'application/json',
              'retry-after': throttle === throttleStopPrompt ? '5' : '2' }).end(JSON.stringify({
              error: { message: 'Rate limit exceeded', type: 'rate_limit_error', code: 'rate_limit_exceeded' },
            }));
            return;
          }
        }
        const direct = message.messages.some(value => value.role === 'user' && JSON.stringify(value.content).includes(directPrompt));
        if (direct) await finishDirect.promise;
        const resumed = message.messages.some(value => value.role === 'user' && JSON.stringify(value.content).includes(resumedPrompt));
        const text = throttle ? throttleAnswer : resumed ? resumedAnswer : direct ? directAnswer : answer;
        const browserResult = resumed && message.messages.findLast(value => value.role === 'tool');
        const requestBrowser = resumed && !browserResult;
        if (requestBrowser) assert.ok(message.tools.some(tool => tool.function?.name === 'browser'));
        if (browserResult) {
          const content = typeof browserResult.content === 'string' ? browserResult.content :
            browserResult.content.map(part => part.text ?? '').join('');
          assert.match(content, /"connection":"extension"/u);
        }
        const delta = requestBrowser ? { role: 'assistant', tool_calls: [{ index: 0, id: 'resumed-browser-status', type: 'function',
          function: { name: 'browser', arguments: '{"action":"status"}' } }] } : { role: 'assistant', content: text };
        const chunk = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ id: 'website-smoke-' + requests.length,
          object: 'chat.completion.chunk', model, created: 1, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
        response.writeHead(200, { 'content-type': 'text/event-stream' })
          .end(chunk(delta) + chunk({}, requestBrowser ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
      } else {
        routes.push(request.url);
        response.writeHead(request.url === '/' ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(html);
      }
    })().catch(error => { fixtureFailure = error; response.end(); });
  });

  try {
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const site = 'http://127.0.0.1:' + fixture.address().port;
    const replacementProvider = {
      id: 'browser-smoke-alternate-provider', name: 'Replacement provider', enabled: true,
      baseURL: site + '/replacement/v1', headerNames: [],
      models: [{ id: replacementModelId, name: 'Replacement model', model, enabled: true }],
    };
    await assembleChromeExtension(extension);
    const manifest = JSON.parse(await readFile(resolve(extension, 'manifest.json'), 'utf8'));
    const extensionId = extensionIdentity(manifest.key);
    let companionExtension, companionExtensionId;
    if (process.env.HARNESS_TEST_JUSTDO_EXTENSION) {
      companionExtension = resolve(scratch, 'companion-extension');
      await cp(resolve(process.env.HARNESS_TEST_JUSTDO_EXTENSION), companionExtension, { recursive: true });
      const companionManifestPath = resolve(companionExtension, 'manifest.json');
      const companionManifest = JSON.parse(await readFile(companionManifestPath, 'utf8'));
      companionExtensionId = extensionIdentity(companionManifest.key);
      assert.notEqual(companionExtensionId, extensionId);
      // Never connect the companion copy to an existing JustDo installation.
      companionManifest.permissions = companionManifest.permissions.filter(permission => permission !== 'nativeMessaging');
      await writeFile(companionManifestPath, JSON.stringify(companionManifest));
    }
    origin = 'chrome-extension://' + extensionId;
    await prepareNativeAlias(extension, alias);
    desktop = await startDesktop({ scratch, modelUrl: site + '/v1', replacementProvider });
    const nativeManifest = await Promise.race([desktop.native,
      delay(15000, undefined, { ref: false }).then(() => { throw new Error('No isolated Native Host manifest'); })]);
    assert.equal(nativeManifest.name, developmentNativeHost);
    assert.deepEqual(nativeManifest.allowed_origins, [origin + '/']);
    const aliasManifest = resolve(scratch, 'host-alias.json');
    await writeFile(aliasManifest, JSON.stringify({ ...nativeManifest, name: alias }));
    await run('reg.exe', ['add', registryKey, '/ve', '/t', 'REG_SZ', '/d', aliasManifest, '/f', '/reg:32'], { windowsHide: true });
    registered = true;
    t.diagnostic('Isolated Electron started the Native Messaging rendezvous');

    browser = await startTestChromium({ chromium, profile: resolve(scratch, 'chrome'), extension, companionExtension, initialUrl: site + '/' });
    assert.equal(browser.extensionId, extensionId);
    assert.equal(browser.companionExtensionId, companionExtensionId);
    const { call, locate, attach, evaluate } = browser;
    const optionsUrl = origin + '/options.html';
    await call('Target.createTarget', { url: optionsUrl, background: true });
    const options = await attach(await waitFor(() => locate([{ type: 'page' }], optionsUrl), 'Chrome extension options'));
    await waitFor(() => evaluate(options, 'document.querySelector("#pairingString")?.disabled === false'), 'extension background initialization');
    const page = await waitFor(() => locate([{ type: 'page' }], site + '/'), 'originating website');
    const tab = await waitFor(() => locate([{ type: 'tab' }], site + '/'), 'originating tab');
    const pageSession = await attach(page);
    const inspect = async (session, expression) => {
      if (fixtureFailure) throw fixtureFailure;
      const error = await evaluate(pageSession, 'Object.values(window.websiteTest ?? {}).find(state => state.error)?.error');
      assert.equal(error, undefined);
      return evaluate(session, expression);
    };
    const click = async (session, expression) => {
      const point = await evaluate(session, `(() => {
        const button = ${expression};
        if (button?.disabled || !button?.getClientRects().length) return;
        const box = button.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      })()`);
      assert.ok(point, 'Expected a visible enabled button');
      await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 }, session);
      await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 }, session);
    };

    try {
      await waitFor(() => inspect(pageSession, 'window.websiteTest?.launch?.bound'), 'website SDK binding');
    } catch (error) {
      const load = await evaluate(pageSession, `({ ready: document.readyState, sdk: typeof window.chromeAssistant,
        state: window.websiteTest })`);
      t.diagnostic(JSON.stringify({ load, routes }));
      throw error;
    }
    t.diagnostic('The originating page bound the Chrome website SDK');
    await call('Target.activateTarget', { targetId: tab.targetId });
    await call('Extensions.triggerAction', { id: extensionId, targetId: tab.targetId });
    const panel = await waitFor(() => locate(undefined, target => target.url.startsWith(origin + '/sidepanel.html?tabId=')), 'website side panel');
    const pane = await attach(panel);
    await waitFor(() => inspect(pane, `document.querySelector('#model')?.value === ${JSON.stringify(model)}`), 'Chrome model catalog');
    await click(pageSession, 'document.querySelector("#launch")');
    const allow = 'Array.from(document.querySelectorAll("#webConnectionCard button")).find(button => /Allow connection|允许连接/.test(button.textContent))';
    try {
      await waitFor(() => inspect(pane, `document.querySelector('#decisionDialog')?.open &&
        (${allow})?.disabled === false`), 'first-site connection consent');
    } catch (error) {
      throw new Error(await evaluate(pane, 'document.querySelector("#webConnectionCard")?.innerText') || error.message,
        { cause: error });
    }
    t.diagnostic('Chrome displayed the first-site consent');
    assert.equal(requests.length, 0);
    await click(pane, allow);
    await waitFor(() => inspect(pane, `document.querySelector('#prompt')?.value === ${JSON.stringify(prompt)} &&
      document.querySelector('#send')?.disabled === false`), 'website draft ready for manual send');
    assert.equal(requests.length, 0);
    await click(pane, 'document.querySelector("#send")');
    const verifyResult = async (id, count, input, text) => {
      const state = await waitFor(async () => {
        const value = await inspect(pageSession, `window.websiteTest.${id}`);
        return value?.result && value;
      }, 'settled ' + id + ' result on the originating website', 20000);
      assert.equal(requests.length, count);
      assert.ok(requests.at(-1).some(message => message.role === 'user' && JSON.stringify(message.content).includes(input)));
      assert.equal(state.trusted, true);
      assert.equal(state.result.requestId, state.requestId);
      assert.deepEqual(state.result.execution, { status: 'completed', executionSettled: true });
      assert.deepEqual(state.result.output, { status: 'available', text, format: 'text' });
      return state.requestId;
    };
    const firstRequest = await verifyResult('launch', 1, prompt, answer);
    const selectedThread = 'document.querySelector("#session")?.value';
    const retainedThread = await waitFor(() => inspect(pane, selectedThread), 'the original Chrome thread identity');

    const externalGroup = 'document.querySelector(\'[data-source-group="external"]\')';
    const chromeGroup = 'document.querySelector(\'[data-source-group="chrome"]\')';
    const viewer = 'document.querySelector(".external-conversations")';
    await evaluate(pageSession, 'window.bindDirect()');
    assert.equal(await inspect(pageSession, 'window.websiteTest.direct.bound'), true);
    await click(pageSession, 'document.querySelector("#direct")');
    await desktop.evaluate(`${chromeGroup}.querySelector('button').click()`);
    const directThread = await waitFor(() => desktop.evaluate(`[...${chromeGroup}.querySelectorAll('[data-session-id]')]
      .find(row => row.dataset.sessionId !== ${JSON.stringify(retainedThread)} && row.querySelector('i'))?.dataset.sessionId`),
    'a running Chrome thread is visible on the desktop');
    const liveRow = `[...${chromeGroup}.querySelectorAll('[data-session-id]')]
      .find(row => row.dataset.sessionId === ${JSON.stringify(directThread)})`;
    await desktop.evaluate(`(${liveRow}).click()`);
    await waitFor(() => desktop.evaluate(`${viewer}?.querySelector('.chat-message-text')?.textContent === ${JSON.stringify(directPrompt)} &&
      !${viewer}.querySelector('textarea, .external-continue')`), 'a running Chrome thread opens without write controls');
    finishDirect.resolve();
    const directRequest = await verifyResult('direct', 2, directPrompt, directAnswer);
    assert.notEqual(directRequest, firstRequest);
    await waitFor(() => desktop.evaluate(`${viewer}?.textContent.includes(${JSON.stringify(directAnswer)}) &&
      ${viewer}.querySelector('.external-continue')?.checkVisibility()`), 'the read-only desktop viewer follows native Chrome completion');

    await waitFor(() => desktop.evaluate(`${externalGroup}?.querySelector('small')?.textContent === '2' &&
      ${chromeGroup}?.querySelector('small')?.textContent === '3'`), 'separate desktop groups with their own native sessions');
    await desktop.evaluate(`${externalGroup}.querySelector('button').click()`);
    for (const text of [cliMessage, appServerMessage]) {
      await desktop.evaluate(`[...${externalGroup}.querySelectorAll('[data-external-session]')]
        .find(row => row.textContent === ${JSON.stringify(text)}).click()`);
      await waitFor(() => desktop.evaluate(`${viewer}?.querySelector('.chat-message-text')?.textContent === ${JSON.stringify(text)}`),
        'read-only native history in the External conversations group');
      assert.equal(await desktop.evaluate(`!${viewer}.querySelector('textarea')`), true);
    }
    await desktop.evaluate(`${chromeGroup}.querySelector('[data-external-session]').click()`);
    await waitFor(() => desktop.evaluate(`${viewer}?.querySelector('.chat-message-text')?.textContent ===
      ${JSON.stringify(desktop.historicalChromeMessage)}`), 'read-only history in the desktop Chrome group');
    await desktop.evaluate(`(${liveRow}).click()`);
    await waitFor(() => desktop.evaluate(`document.querySelector('main.workbench:not([hidden])')?.textContent.includes(${JSON.stringify(directAnswer)})`),
      'Chrome native history in the desktop Chrome group');

    await evaluate(pane, `(() => {
      const select = document.querySelector('#session');
      select.value = ${JSON.stringify(retainedThread)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(() => inspect(pane, 'document.querySelector("#workspace .workspace-button")?.disabled === false'),
      'workspace picker on a settled Chrome conversation');
    await click(pane, 'document.querySelector("#attach")');
    await click(pane, 'document.querySelector("#workspace .workspace-button")');
    await click(pane, `[...document.querySelectorAll('.workspace-popover button')]
      .find(button => button.title === ${JSON.stringify(desktop.workspace)})`);
    await waitFor(() => inspect(pane, `document.querySelector('#workspace .workspace-button')?.title.endsWith(${JSON.stringify(desktop.workspace)}) &&
      document.querySelector('#session').value === ${JSON.stringify(retainedThread)} &&
      document.body.textContent.includes(${JSON.stringify(answer)})`), 'same Chrome thread and history after selecting another workspace');
    await desktop.evaluate(`[...${chromeGroup}.querySelectorAll('[data-session-id]')]
      .find(row => row.dataset.sessionId === ${JSON.stringify(retainedThread)}).click()`);
    await waitFor(() => desktop.evaluate(`document.querySelector('#workspace-badge')?.title === ${JSON.stringify(desktop.workspace)} &&
      document.querySelector('main.workbench:not([hidden])')?.textContent.includes(${JSON.stringify(answer)})`),
    'desktop continues the moved Chrome conversation with its native workspace');
    assert.equal(await desktop.evaluate(`window.harness.files.list(${JSON.stringify(desktop.workspace)}, '')
      .then(page => page?.entries.some(entry => entry.name === 'moved-session-root.txt'))`), true);

    await evaluate(pageSession, 'window.bindPrivate()');
    for (const [id, input, manual] of [['draftPrivate', draftPrivatePrompt, true], ['directPrivate', directPrivatePrompt, false]]) {
      assert.equal(await inspect(pageSession, `window.websiteTest.${id}.bound`), true);
      const count = requests.length;
      await click(pageSession, `document.getElementById(${JSON.stringify(id)})`);
      if (manual) {
        await waitFor(() => inspect(pane, `document.querySelector('#prompt')?.value === ${JSON.stringify(input)} &&
          document.querySelector('#send')?.disabled === false`), 'private website draft is ready before sending');
        assert.equal(requests.length, count);
        await click(pane, 'document.querySelector("#send")');
      }
      const state = await waitFor(async () => {
        const value = await inspect(pageSession, `window.websiteTest.${id}`);
        return value?.receipt?.execution?.executionSettled && value;
      }, 'private website receipt without a result');
      assert.equal(requests.length, count + 1);
      assert.deepEqual(state.receipt.execution, { status: 'completed', executionSettled: true });
      assert.deepEqual(state.receipt.output, { status: 'not-requested' });
      assert.equal(state.result, undefined);
      const latest = await inspect(pageSession, `window.websiteTest.${id}.handle.read()`);
      assert.deepEqual(latest.receipt.output, { status: 'not-requested' });
    }

    await evaluate(pane, `(() => {
      const select = document.querySelector('#session');
      select.value = ${JSON.stringify(desktop.historicalChromeId)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(() => inspect(pane, `document.querySelector('#messages')?.textContent.includes(${JSON.stringify(desktop.historicalChromeMessage)}) &&
      document.querySelector('#composerFooter')?.classList.contains('hidden') &&
      !document.querySelector('#readOnlyNotice')?.classList.contains('hidden')`), 'Chrome can inspect an inactive profile as read-only');

    await desktop.evaluate('window.harness.workspace(false)');
    await waitFor(() => desktop.evaluate(`(async () => (await window.harness.modelInfo()).workspace === undefined &&
      (await window.harness.state()).status === 'ready')()`),
    'desktop changes the default runtime without changing Chrome history');
    await evaluate(pane, `(() => {
      const select = document.querySelector('#session');
      select.value = ${JSON.stringify(retainedThread)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(() => inspect(pane, `document.querySelector('#session')?.value === ${JSON.stringify(retainedThread)} &&
      document.querySelector('#prompt')?.readOnly === false &&
      document.querySelector('#model')?.value === ${JSON.stringify(model)} &&
      document.querySelector('#workspace .workspace-button')?.title.endsWith(${JSON.stringify(desktop.workspace)})`),
    'opening a retained Chrome thread reactivates its authorized workspace and model');
    await evaluate(pane, `(() => {
      const input = document.querySelector('#prompt');
      input.value = ${JSON.stringify(resumedPrompt)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(() => inspect(pane, 'document.querySelector("#send")?.disabled === false'), 'retained Chrome thread can send');
    await click(pane, 'document.querySelector("#send")');
    await waitFor(() => inspect(pane, `document.querySelector('#messages')?.textContent.includes(${JSON.stringify(resumedAnswer)})`),
      'native Chrome completion with another desktop runtime active');
    assert.equal(requests.length, 6);
    const resumedRow = `[...${chromeGroup}.querySelectorAll('[data-external-session]')]
      .find(row => row.textContent.includes(${JSON.stringify(prompt)}))`;
    await desktop.evaluate(`(${resumedRow}).click()`);
    await waitFor(() => desktop.evaluate(`${viewer}?.textContent.includes(${JSON.stringify(resumedAnswer)}) && !${viewer}.querySelector('textarea')`),
      'the desktop reads the continued Chrome thread in its original scope');

    const retryActivity = 'document.querySelector("#runActivity .run-activity-label")';
    const retryVisible = `(${retryActivity})?.textContent.match(/Retrying model request|正在重试模型请求/)`;
    const chromeSend = async text => {
      await evaluate(pane, `(() => {
        const input = document.querySelector('#prompt');
        input.value = ${JSON.stringify(text)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitFor(() => inspect(pane, 'document.querySelector("#send:not(.stop)")?.disabled === false'), 'Chrome can send');
      await click(pane, 'document.querySelector("#send")');
      await waitFor(() => inspect(pane, `Boolean(${retryVisible})`), 'Chrome shows a native provider-throttle retry wait');
    };
    await chromeSend(throttlePrompt);
    assert.equal(throttles.get(throttlePrompt), 1);
    await waitFor(() => inspect(pane, `document.querySelector('#messages')?.textContent.includes(${JSON.stringify(throttleAnswer)}) &&
      !document.querySelector('#send').classList.contains('stop')`), 'same native Chrome turn completes after retry');
    assert.equal(throttles.get(throttlePrompt), 2);
    assert.equal(await inspect(pane, `document.querySelector('#messages').textContent.split(${JSON.stringify(throttlePrompt)}).length - 1`), 1);

    await chromeSend(throttleStopPrompt);
    assert.equal(throttles.get(throttleStopPrompt), 1);
    await click(pane, 'document.querySelector("#send.stop:not(:disabled)")');
    await waitFor(() => inspect(pane, `!document.querySelector('#send').classList.contains('stop') &&
      document.querySelector('#runActivity')?.classList.contains('hidden')`), 'Stop cancels the native throttle wait');
    await delay(5000);
    assert.equal(throttles.get(throttleStopPrompt), 1, 'Stop cannot leave a delayed model request behind');

    await desktop.evaluate(`window.harness.configure(${JSON.stringify({
      type: 'languageCatalog', providers: [replacementProvider], activeId: replacementModelId,
    })})`);
    const selectChromeThread = id => evaluate(pane, `(() => {
      const select = document.querySelector('#session');
      select.value = ${JSON.stringify(id)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await selectChromeThread(retainedThread);
    const availableReplacement = `document.querySelector('#replacementModel option[value="${replacementModelRef}"]')`;
    await waitFor(() => inspect(pane, `document.querySelector('#replacementModelForm')?.checkVisibility() &&
      Boolean(${availableReplacement}) && document.querySelector('#prompt')?.readOnly &&
      document.querySelector('#continueWithModel')?.disabled`), 'read-only Chrome history offers an explicit compatible replacement model');
    const beforeReplacement = requests.length;
    await evaluate(pane, `(() => {
      const select = document.querySelector('#replacementModel');
      select.value = ${JSON.stringify(replacementModelRef)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click(pane, 'document.querySelector("#continueWithModel:not(:disabled)")');
    await waitFor(() => inspect(pane, `document.querySelector('#session')?.value === ${JSON.stringify(retainedThread)} &&
      document.querySelector('#prompt')?.readOnly === false && document.querySelector('#model')?.value === ${JSON.stringify(replacementModelRef)} &&
      document.querySelector('#workspace .workspace-button')?.title.endsWith(${JSON.stringify(desktop.workspace)}) &&
      document.querySelector('#messages')?.textContent.includes(${JSON.stringify(resumedAnswer)})`),
    'explicit model selection retains the same Chrome session, native history and work directory');
    assert.equal(requests.length, beforeReplacement);
    await evaluate(pane, `(() => {
      const input = document.querySelector('#prompt');
      input.value = ${JSON.stringify(replacementPrompt)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(() => inspect(pane, 'document.querySelector("#send:not(.stop)")?.disabled === false'), 'the selected replacement can send');
    await click(pane, 'document.querySelector("#send")');
    await waitFor(() => inspect(pane, `document.querySelector('#messages')?.textContent.includes(${JSON.stringify(replacementAnswer)})`),
      'actual replacement provider replies on the original Chrome session');
    assert.equal(requests.length, beforeReplacement + 1);
    assert.equal(routes.filter(route => route === '/replacement/v1/chat/completions').length, 1);
    if (fixtureFailure) throw fixtureFailure;
  } finally {
    finishDirect.resolve();
    await browser?.close();
    await desktop?.close();
    fixture.closeAllConnections();
    if (fixture.listening) await new Promise(done => fixture.close(done));
    if (registered) await run('reg.exe', ['delete', registryKey, '/f', '/reg:32'], { windowsHide: true });
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
