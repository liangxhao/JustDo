// Manual Chromium smoke: node this-file <path-to-playwright-core>.
// The temporary extension loads production browser actions on loopback pages only.
const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const plugin = path.resolve(__dirname, '..');
const repo = path.resolve(plugin, '../../..');
const pageHtml = [
  '<!doctype html><title>Browser action fixture</title><style>body{min-height:2400px}</style>',
  '<button id="first">First action</button><button id="second">Second action</button>',
  '<input id="name" aria-label="Name"><input id="quantity" type="number" value="17" aria-label="Quantity">',
  '<input id="focus-gate" aria-label="Opens dialog on focus">',
  '<section id="choices"><input type="radio" name="shipping" aria-label="Standard" checked>' +
    '<input type="radio" name="shipping" aria-label="Express"></section>',
  '<select id="region" aria-label="Region"><option value="ca">Canada</option><option value="au">Australia</option></select>',
  '<button id="popup">Open report</button><output id="state"></output>',
  '<span id="accessible-label">Accessible action</span><button id="accessible-action" aria-labelledby="accessible-label"></button>',
  '<div id="editor" contenteditable="plaintext-only" aria-label="Notes">old draft</div>',
  '<iframe id="child" srcdoc="<p>child page</p>"></iframe>',
  '<div style="position:fixed;left:0;top:0;clip-path:inset(100%)"><button id="clipped">Clipped</button></div>',
  '<button id="unreachable" style="position:fixed;left:-4000px">Off-screen</button>',
  '<dialog id="dialog"><button id="inside">Inside dialog</button></dialog>',
  '<section>' + '<button>Feed item</button>'.repeat(155) + '</section>',
  '<aside id="submission"><a href="#submission"><span>去投稿</span></a></aside>',
  '<aside id="delegated"><div class="custom" style="cursor:pointer"><span>去</span><span hidden>提示</span><span>投稿</span></div></aside>',
  '<button style="display:none">去投稿</button><p>普通正文</p>',
  '<div id="controlled-form" style="position:relative"></div><script defer src="/controlled-form.js"></script>',
  '<script>',
  'const state = document.querySelector("#state");',
  'document.querySelector("#first").onclick = () => state.textContent = "first";',
  'document.querySelector("#second").onclick = () => state.textContent = "second";',
  'document.querySelector("#inside").onclick = () => document.body.dataset.modalClick = "yes";',
  'document.querySelector("#focus-gate").addEventListener("focus", () => document.querySelector("#dialog").showModal(), {once:true});',
  'document.querySelector("#popup").addEventListener("pointerdown", event => { document.body.dataset.pointerDown = String(event.isTrusted); });',
  'document.querySelector("#popup").onclick = event => { if (event.isTrusted && document.body.dataset.pointerDown === "true") window.open("/report", "_blank", "noopener"); };',
  'document.querySelector("#accessible-action").onclick = () => document.body.dataset.accessible = "yes";',
  'document.querySelector("#submission a").onclick = event => { event.preventDefault(); document.body.dataset.submission = (Number(document.body.dataset.submission)||0)+1; };',
  'document.querySelector("#delegated").addEventListener("click", event => { if (event.target.closest(".custom")) document.body.dataset.delegated = (Number(document.body.dataset.delegated)||0)+1; });',
  '</script>',
].join('\n');

async function runScenario({ url, shared }) {
  const [tab] = await chrome.tabs.query({ url });
  let replacePreparedControl = false;
  let controlPrepared = false;
  const chromeApi = {
    tabs: chrome.tabs,
    scripting: {
      async executeScript(request) {
        const result = await chrome.scripting.executeScript(request);
        if (replacePreparedControl && request.args?.[1]?.preparePointer && result[0]?.result?.pointerToken)
          controlPrepared = true;
        return result;
      },
    },
    debugger: {
      attach: (...args) => chrome.debugger.attach(...args),
      detach: (...args) => chrome.debugger.detach(...args),
      onDetach: chrome.debugger.onDetach,
      async sendCommand(target, method, params) {
        if (replacePreparedControl && controlPrepared && method === 'Page.getFrameTree') {
          replacePreparedControl = false;
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => {
              const button = document.querySelector('#first');
              const replacement = button.cloneNode(true);
              replacement.onclick = () => { document.body.dataset.clickedReplacement = 'yes'; };
              button.replaceWith(replacement);
              document.body.dataset.replacedControl = 'yes';
            },
          });
        }
        const result = await chrome.debugger.sendCommand(target, method, params);
        if (replacePreparedControl && method === 'Runtime.evaluate' &&
            params.expression?.includes('"preparePointer":true') && result.result?.value?.pointerToken)
          controlPrepared = true;
        return result;
      },
    },
  };
  const policy = {
    capture: () => ({ tabRevision: 0, documentRevision: 0 }),
    epochIsCurrent: () => true,
    isDenied: () => false,
    requireTab: id => chrome.tabs.get(id),
    retireTabDocument() {},
  };
  const relayDebugger = coordinateBrowserDebugger(
    createRelayDebugger({ policy, requireAutomationAllowed: async () => {} }), policy,
  );
  const owner = relayDebugger.createOwner(() => true);
  const broker = createBrowserActionBroker({
    chromeApi,
    policy,
    accessReady: Promise.resolve(),
    desktopDocuments: createDesktopBrowserDocumentTransport({ chromeApi, relayDebugger, getRelayOwner: () => owner }),
  });
  try {
    const current = () => {};
    const grant = await broker.reserve({ tabId: tab.id, windowId: tab.windowId, sidePanel: !shared }, current);
    const invoke = command => broker.execute(grant, command, current);
    const act = request => invoke({ action: 'act', request });
    const refsFor = async selector => {
      const response = await invoke({ action: 'snapshot', selector });
      if (!response.ok) throw new Error(response.error);
      const refs = Array.from(response.result.snapshot.matchAll(/\[ref=([^\]]+)\]/gu), match => match[1]);
      if (!refs.length) throw new Error('Snapshot missed ' + selector);
      return refs;
    };
    const refFor = async selector => (await refsFor(selector))[0];
    const [page] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => location.href,
    });
    const inDocument = func => chrome.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [page.documentId] }, func,
    });

    const status = await invoke({ action: 'status' });
    const crowded = await invoke({ action: 'snapshot' });
    const filtered = await invoke({ action: 'snapshot', query: '投稿' });
    const submissionRef = /^\[ref=([^\]]+)\] a 去投稿$/mu.exec(filtered.result?.snapshot ?? '')?.[1];
    const ambiguousText = await act({ kind: 'click', text: '去投稿' });
    const inexactText = await act({ kind: 'click', text: '投稿', selector: '#submission' });
    const staticText = await act({ kind: 'click', text: '普通正文' });
    const submission = await act({ kind: 'click', ref: submissionRef });
    const delegated = await act({ kind: 'click', text: '去投稿', selector: '#delegated' });
    const oldRef = await refFor('#first');
    const newRef = await refFor('#second');
    const staleClick = await act({ kind: 'click', ref: oldRef });
    const [afterStale] = await inDocument(() => document.querySelector('#state').value);
    const clicked = await act({ kind: 'click', ref: newRef });
    const typed = await act({ kind: 'type', ref: await refFor('#name'), text: '陈小明' });
    const badNumber = await act({ kind: 'type', ref: await refFor('#quantity'), text: 'eleven' });
    const selected = await act({ kind: 'select', ref: await refFor('#region'), values: ['au'] });
    const [standard, express] = await refsFor('#choices');
    const radioClear = await act({ kind: 'fill', fields: [{ ref: standard, type: 'radio', value: false }] });
    const replacementRadio = await act({ kind: 'fill', fields: [
      { ref: standard, type: 'radio', value: false },
      { ref: express, type: 'radio', value: true },
    ] });
    const radio = await act({ kind: 'fill', fields: [
      { ref: standard, type: 'radio', value: true },
      { ref: express, type: 'radio', value: true },
    ] });
    const unreachable = await act({ kind: 'scrollIntoView', ref: await refFor('#unreachable') });
    const scrolled = await act({ kind: 'press', key: 'PageDown' });
    const [scrollPosition] = await inDocument(() => window.scrollY);
    const hiddenRef = await refFor('#first');
    await inDocument(() => { document.querySelector('#first').style.visibility = 'hidden'; });
    const hiddenClick = await act({ kind: 'click', ref: hiddenRef });
    await inDocument(() => { document.querySelector('#first').style.visibility = 'visible'; });
    const backgroundRef = await refFor('#first');
    await inDocument(() => document.querySelector('#dialog').showModal());
    const behindModal = await act({ kind: 'click', ref: backgroundRef });
    const insideModal = await act({ kind: 'click', ref: await refFor('#inside') });
    await inDocument(() => document.querySelector('#dialog').close());
    const focusBlocked = await act({ kind: 'type', ref: await refFor('#focus-gate'), text: 'unstable' });
    await inDocument(() => document.querySelector('#dialog').close());
    const [observed] = await inDocument(() => ({
      name: document.querySelector('#name').value,
      region: document.querySelector('#region').value,
      quantity: document.querySelector('#quantity').value,
      focusGate: document.querySelector('#focus-gate').value,
      checkedRadio: document.querySelector('input[name=shipping]:checked')?.getAttribute('aria-label'),
      click: document.querySelector('#state').value,
      modalClick: document.body.dataset.modalClick,
      submission: document.body.dataset.submission,
      delegated: document.body.dataset.delegated,
    }));
    const screenshot = await invoke({ action: 'screenshot', type: 'png' });
    const accessible = await act({ kind: 'click', text: 'Accessible action' });
    const [accessibleOutcome] = await inDocument(() => document.body.dataset.accessible);
    const editor = await act({ kind: 'type', ref: await refFor('#editor'), text: '新笔记' });
    const [editorOutcome] = await inDocument(() => document.querySelector('#editor').innerText);
    const scoped = await invoke({ action: 'act', frame: '#child', request: {
      kind: 'type', ref: await refFor('#name'), text: 'must not write main page',
    } });
    const [scopedOutcome] = await inDocument(() => document.querySelector('#name').value);
    const recycled = await refFor('#second');
    await inDocument(() => {
      const current = document.querySelector('#second');
      current.textContent = 'Replacement action';
      current.onclick = null;
    });
    const staleControl = await act({ kind: 'click', ref: recycled });
    const clipped = await act({ kind: 'scrollIntoView', ref: await refFor('#clipped') });
    await inDocument(() => {
      const scroller = document.createElement('section');
      scroller.id = 'nested-feed';
      scroller.tabIndex = 0;
      scroller.style.cssText = 'position:fixed;inset:10px;overflow:auto;background:white';
      scroller.innerHTML = '<div style="height:3000px">Nested feed</div>';
      document.body.append(scroller);
      scroller.focus();
    });
    const nestedScroll = await act({ kind: 'press', key: 'PageDown' });
    const [nestedOutcome] = await inDocument(() => {
      const scroller = document.querySelector('#nested-feed');
      const position = scroller.scrollTop;
      scroller.remove();
      return position;
    });
    const agreementRef = await refFor('#controlled-checkbox');
    const fillAgreement = () => act({ kind: 'fill', fields: [{ ref: agreementRef, type: 'checkbox', value: true }] });
    await inDocument(() => {
      const cover = document.createElement('div');
      cover.id = 'form-cover';
      cover.style.cssText = 'position:absolute;inset:0;z-index:1';
      document.querySelector('#controlled-form').append(cover);
    });
    const coveredFill = await fillAgreement();
    await inDocument(() => document.querySelector('#form-cover').remove());
    const controlledFill = await fillAgreement();
    const repeatedFill = await fillAgreement();
    const [controlledState] = await inDocument(() => document.querySelector('#controlled-state').textContent);
    const invalidWait = await act({
      kind: 'wait', text: 'Text not yet shown', selector: '[', timeoutMs: 500,
    });
    const raceReference = await refFor('#first');
    replacePreparedControl = true;
    const replacement = await act(shared ? { kind: 'click', text: 'First action' } : { kind: 'click', ref: raceReference });
    const [replacementOutcome] = await inDocument(() => ({
      installed: document.body.dataset.replacedControl === 'yes',
      clicked: document.body.dataset.clickedReplacement === 'yes',
    }));
    const popup = await act({ kind: 'click', text: 'Open report' });
    const tabs = await invoke({ action: 'tabs' });
    const attached = await chrome.debugger.sendCommand({ tabId: tab.id }, 'Page.getFrameTree')
      .then(() => true, () => false);
    const navigation = await invoke({ action: 'navigate', url: url + '&same-origin=1' });
    return {
      status, crowded, filtered, ambiguousText, inexactText, staticText, submission, delegated, oldRef, newRef, staleClick, afterStale: afterStale.result, clicked, typed, badNumber, selected,
      express, radio, radioClear, replacementRadio, unreachable, scrolled, scrollY: scrollPosition.result, hiddenClick, behindModal,
      coveredFill, controlledFill, repeatedFill, controlledState: controlledState.result, invalidWait,
      insideModal, focusBlocked,
      observed: observed.result,
      accessible, accessibleOutcome: accessibleOutcome.result, editor, editorOutcome: editorOutcome.result,
      scoped, scopedOutcome: scopedOutcome.result, staleControl, clipped, nestedScroll, nestedOutcome: nestedOutcome.result,
      replacement, replacementOutcome: replacementOutcome.result,
      screenshot, popup,
      tabs, attached, navigation,
    };
  } finally {
    await owner.retire();
  }
}

async function listenOnLoopback(server) {
  // OS-assigned ports can overlap Chromium's restricted service ports.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      server.listen(randomInt(49_152, 65_536), '127.0.0.1');
      await once(server, 'listening');
      return;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error('Could not bind an available loopback port for the browser fixture.');
}

async function main() {
  const playwrightPath = process.argv[2];
  if (!playwrightPath) throw new Error('Pass an installed playwright-core path. No download is performed.');
  const { chromium } = require(path.resolve(playwrightPath));
  const fixtureRoot = path.join(repo, 'build', 'chrome-actions');
  fs.mkdirSync(fixtureRoot, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(fixtureRoot, 'run-'));
  const extension = path.join(fixture, 'ext');
  fs.mkdirSync(extension);
  for (const file of [
    'sidepanel-browser-background.js',
    'sidepanel-browser-client.js',
    'tab-side-panel.js',
    'desktop-browser-document.js',
  ]) {
    fs.copyFileSync(path.join(plugin, 'conversation-overlay', 'modules', file), path.join(extension, file));
  }
  fs.copyFileSync(
    path.join(plugin, 'openclaw', 'modules', 'relay-debugger.js'), path.join(extension, 'relay-debugger.js'),
  );
  fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name: 'Browser action fixture',
    version: '1.0',
    permissions: ['scripting', 'debugger', 'tabs'],
    host_permissions: ['http://127.0.0.1/*'],
    background: { service_worker: 'worker.js', type: 'module' },
  }));
  fs.writeFileSync(path.join(extension, 'worker.js'), [
    "import { createBrowserActionBroker } from './sidepanel-browser-background.js';",
    "import { createDesktopBrowserDocumentTransport, coordinateBrowserDebugger } from './desktop-browser-document.js';",
    "import { createRelayDebugger } from './relay-debugger.js';",
    'globalThis.runScenario = ' + runScenario.toString() + ';',
  ].join('\n'));

  const controlledForm = require('esbuild').buildSync({
    stdin: {
      contents: `
        import React, { useState } from 'react';
        import { flushSync } from 'react-dom';
        import { createRoot } from 'react-dom/client';

        function ControlledForm() {
          const [checked, setChecked] = useState(false);
          const [clicks, setClicks] = useState(0);
          return <>
            <label>Agreement <input id="controlled-checkbox" type="checkbox" checked={checked} style={{ pointerEvents: 'none' }}
              onClick={() => setClicks(clicks + 1)} onChange={event => setChecked(event.target.checked)} /></label>
            <output id="controlled-state">{String(checked)}:{clicks}</output>
          </>;
        }

        flushSync(() => createRoot(document.querySelector('#controlled-form')).render(<ControlledForm />));
      `,
      loader: 'jsx',
      resolveDir: repo,
    },
    bundle: true,
    minify: true,
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text;
  const server = http.createServer((request, response) => {
    if (request.url === '/controlled-form.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(controlledForm);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(request.url === '/report' ? '<h1>Report opened</h1>' : pageHtml);
  });
  let context;
  try {
    await listenOnLoopback(server);
    const origin = 'http://127.0.0.1:' + server.address().port;
    context = await chromium.launchPersistentContext(path.join(fixture, 'profile'), {
      headless: true,
      ...(process.env.CHROME_EXTENSION_CHROMIUM
        ? { executablePath: process.env.CHROME_EXTENSION_CHROMIUM }
        : {}),
      ignoreDefaultArgs: ['--disable-popup-blocking'],
      args: [
        '--disable-extensions-except=' + extension, '--load-extension=' + extension,
        '--disable-background-networking', '--no-first-run',
      ],
    });
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 10000 });
    for (const shared of [false, true]) {
      const mode = shared ? 'shared relay' : 'ordinary side panel';
      const page = await context.newPage();
      const url = origin + '/?shared=' + shared;
      await page.goto(url);
      const opened = page.waitForEvent('popup', { timeout: 10000 }).catch(() => null);
      const result = await worker.evaluate(input => globalThis.runScenario(input), { url, shared });
      assert.equal(result.status.result?.connection, 'extension');
      assert.equal(result.crowded.result?.truncated, true);
      assert.doesNotMatch(result.crowded.result.snapshot, /去投稿/u);
      assert.match(result.filtered.result?.snapshot, /\[ref=[^\]]+\] a 去投稿/u);
      assert.equal(result.filtered.result.snapshot.split('\n').length, 2);
      assert.equal(result.ambiguousText.ok, false);
      assert.match(result.ambiguousText.error, /More than one/u);
      assert.equal(result.inexactText.ok, false);
      assert.equal(result.staticText.ok, false);
      assert.equal(result.submission.result?.clicked, true, JSON.stringify(result.submission));
      assert.equal(result.delegated.result?.clicked, true, JSON.stringify(result.delegated));
      assert.equal(result.afterStale, '', mode + ': stale reference changed the page');
      assert.notEqual(result.oldRef, result.newRef, mode + ': snapshots reused a reference');
      assert.equal(result.staleClick.ok, false, mode + ': stale reference clicked');
      assert.equal(result.clicked.result?.clicked, true, JSON.stringify(result.clicked));
      assert.equal(result.typed.result?.typed, true, JSON.stringify(result.typed));
      assert.ok(
        result.badNumber.ok === false || result.badNumber.result?.typed === false,
        mode + ': invalid number was reported as typed',
      );
      assert.deepEqual(result.selected.result?.selected, ['au']);
      assert.equal(result.radioClear.result?.completed, false);
      assert.equal(result.replacementRadio.result?.completed, true);
      assert.equal(result.radio.result?.completed, false);
      assert.equal(result.coveredFill.result?.completed, false);
      assert.equal(result.controlledFill.result?.completed, true);
      assert.equal(result.repeatedFill.result?.completed, true);
      assert.equal(result.controlledState, 'true:1');
      assert.deepEqual(result.invalidWait, { ok: false, error: 'Invalid CSS selector for the Chrome page wait.' });
      assert.deepEqual(result.radio.result?.filled, [result.express]);
      assert.equal(result.unreachable.result?.inViewport, false);
      assert.equal(result.scrolled.result?.scrolled, true);
      assert.equal(result.scrollY, result.scrolled.result.deltaY);
      assert.equal(result.hiddenClick.ok, false, mode + ': hidden button was clicked');
      assert.equal(result.behindModal.ok, false, mode + ': background button was clicked through a modal');
      assert.equal(result.insideModal.result?.clicked, true, mode + ': modal control was blocked');
      assert.equal(result.focusBlocked.ok, false, mode + ': typed outside the modal opened on focus');
      assert.deepEqual(result.observed, {
        name: '陈小明', region: 'au', quantity: '17', focusGate: '', checkedRadio: 'Express',
        click: 'second', modalClick: 'yes', submission: '1', delegated: '1',
      });
      const png = result.screenshot.result?.content?.[0];
      assert.equal(png?.mimeType, 'image/png', JSON.stringify(result.screenshot));
      assert.equal(Buffer.from(png.data, 'base64').subarray(0, 4).toString('hex'), '89504e47');
      assert.equal(result.accessible.result?.clicked, true, JSON.stringify(result.accessible));
      assert.equal(result.accessibleOutcome, 'yes');
      assert.equal(result.editor.result?.typed, true, JSON.stringify(result.editor));
      assert.equal(result.editorOutcome, '新笔记');
      assert.equal(result.scoped.ok, false, mode + ': unexpectedly wrote to the main frame');
      assert.equal(result.scopedOutcome, '陈小明');
      assert.equal(result.staleControl.ok, false, mode + ': clicked a recycled control');
      assert.equal(result.clipped.result?.inViewport, false, mode + ': a clipped control was visible');
      assert.equal(result.nestedScroll.result?.scrolled, true, JSON.stringify(result.nestedScroll));
      assert.equal(result.nestedScroll.result.deltaY, result.nestedOutcome);
      assert.deepEqual(result.replacementOutcome, { installed: true, clicked: false });
      assert.equal(result.replacement.ok, false, mode + ': clicked a replacement after locating the original control');
      assert.equal(result.popup.result?.trustedInput, true, JSON.stringify(result.popup));
      assert.equal(result.popup.result?.clicked, true, JSON.stringify(result.popup));
      const popup = await opened;
      assert.ok(popup, mode + ': popup was blocked by Chromium');
      await popup.getByRole('heading', { name: 'Report opened' }).waitFor();
      assert.equal(result.popup.result?.openedTabs?.length, 1, JSON.stringify(result.popup));
      assert.equal(result.popup.result.openedTabs[0].url, origin + '/report');
      assert.equal(result.tabs.result?.tabs?.length, 1);
      assert.equal(result.tabs.result.tabs[0].url, url);
      assert.equal(result.attached, shared, mode + ': debugger ownership changed');
      assert.equal(result.navigation.result?.navigationRequested, true, JSON.stringify(result.navigation));
      await page.waitForURL(url + '&same-origin=1');
      await popup.close();
      await page.close();
      console.log(mode + ': text lookup, input values, safe references, modal, screenshot, popup and navigation verified');
    }
  } finally {
    await context?.close();
    await new Promise(resolve => server.close(resolve));
    const verifiedFixture = fs.realpathSync(fixture);
    if (path.dirname(verifiedFixture) !== fs.realpathSync(fixtureRoot))
      throw new Error('Browser fixture resolved outside its output directory.');
    fs.rmSync(verifiedFixture, { recursive: true, maxRetries: 3, retryDelay: 100 });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
