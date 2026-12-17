import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { BrowserWindow, WebContentsView } from 'electron';
import type { ModelInfo } from '../../src/shared/protocol.js';
import { showLauncher } from '../workspace-window/panel.js';
import { listenOnFetchPort } from '../tooling/loopback.js';

interface Harness {
  assets: string[];
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
}

interface DesktopControls extends Omit<Harness, 'assets'> {
  directory: string;
  send(text: string): Promise<void>;
  reply(turn: number): Promise<string>;
}

export const mcpHtml = `<!doctype html><html lang="zh">
<link rel="stylesheet" href="/demo.css">
<script src="/demo.js"></script>
<script src="/redirect.js"></script>
<script src="/forbidden.js?token=blocked"></script>
<script src="http://127.0.0.1:1/other.js"></script>
<style>
body { font: 14px system-ui; color: #283447; padding: 18px; margin: 0; background: white }
h2 { font-size: 18px; margin: 0 0 8px } p { color: #687385; margin: 0 0 16px }
input, button { padding: 8px 12px; border-radius: 7px; font: inherit; border: 1px solid #dce1ea }
button { color: white; background: #496fd1; border-color: transparent; cursor: pointer }
button:disabled { opacity: .5 } output { display: block; margin-top: 15px; color: #16764a }
</style>
<body><h2>本地回显</h2><p>输入内容，确认调用后查看服务返回值。</p>
<input id="word" value="ui-test" size="12"><button id="call" disabled>发送</button><output id="result"></output>
<script>
const post = message => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
const sharedHeader = 'ui/shared-header';
const call = document.querySelector('#call');
const result = document.querySelector('#result');
let id = 1;
function layout(context) {
  const value = context?.[sharedHeader];
  if (value !== undefined) document.body.dataset.sharedHeader = JSON.stringify(value);
}
addEventListener('message', ({ data, source }) => {
  if (source !== parent) return;
  if (data.id === 1 && data.result?.hostCapabilities?.serverTools) {
    layout(data.result.hostContext);
    post({ method: 'ui/notifications/initialized' });
  } else if (data.method === 'ui/notifications/host-context-changed') {
    layout(data.params);
  } else if (data.method === 'ui/notifications/tool-input') {
    call.disabled = false;
    if (data.params?.arguments?.word) document.querySelector('#word').value = data.params.arguments.word;
  } else if (data.method === 'ui/notifications/tool-result') {
    result.textContent = data.params.content[0].text;
  } else if (data.id === id) {
    result.textContent = data.error ? '已拒绝' : data.result.content[0].text;
  }
});
call.onclick = () => post({ id: ++id, method: 'tools/call',
  params: { name: 'echo', arguments: { word: document.querySelector('#word').value } } });
post({ id, method: 'ui/initialize', params: {
  protocolVersion: '2026-01-26', appInfo: { name: 'form', version: '1' },
  appCapabilities: { experimental: { [sharedHeader]: { version: 1 } } }
} });
</script></body></html>`;

export const fileAppHtml = `<!doctype html><meta charset="utf-8"><output id="result"></output><script>
const post = message => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
const method = 'ui/read-opened-file';
let file;
addEventListener('message', ({ source, data }) => {
  if (source !== parent) return;
  if (data.id === 1) {
    file = data.result?.hostCapabilities?.experimental?.[method];
    if (file) post({ method: 'ui/notifications/initialized' });
  } else if (data.method === 'ui/notifications/tool-input') {
    post({ id: 2, method, params: { offset: 1, length: 3 } });
  } else if (data.id === 2 && data.result?.bytes instanceof Uint8Array) {
    document.querySelector('#result').textContent = file.name + ':' + [...data.result.bytes].join(',');
    post({ id: 3, method, params: { offset: file.byteLength, length: 1 } });
  } else if (data.id === 3 && data.error) {
    document.body.dataset.rangeRejected = 'true';
  }
});
post({ id: 1, method: 'ui/initialize', params: { protocolVersion: '2026-01-26', appInfo: { name: 'file-test', version: '1' } } });
</script>`;

export async function verifyMcpFile({ run, click, check }: Pick<Harness, 'run' | 'click' | 'check'>,
  verifyAppIcon: (selector: string) => Promise<void>) {
  const views = () => BrowserWindow.getAllWindows().flatMap(win => win.contentView.children);
  const known = new Set(views());
  const before = await run<string>('(await window.harness.state()).sessionId');
  await click('#chat-workspace, #home-project');
  await check('choose the file app workspace', "q('#workspace-picker #choose-workspace:enabled')");
  await click('#choose-workspace');
  await check('connect the file app to a workspace',
    "q('#workspace-badge') && q('#prompt:enabled') && (await window.harness.state()).status === 'ready'", 60_000);
  if (!await run<boolean>("q('#tool-files')?.checkVisibility() === true")) await click('[data-testid=toggle-workspace]');
  await check('file tree launcher with file app', "q('#tool-files:enabled')");
  await click('#tool-files');
  await verifyAppIcon('[data-file="文件应用.xlsx"]');
  await check('ambiguous file handlers keep the ordinary spreadsheet icon', `
    q('[data-file="多个处理器.csv"] [data-file-icon-kind=excel]')?.checkVisibility() &&
    !q('[data-file="多个处理器.csv"] [data-app-icon]')
  `);
  await click('[data-file="文件应用.xlsx"]');
  await check('file extension matched the MCP app', "q('[data-file-tab=\"文件应用.xlsx\"][data-selected=true]') && q('#mcp-ui-viewport[data-status=ready]')?.checkVisibility()");
  await verifyAppIcon('[data-file-tab="文件应用.xlsx"]');
  const view = views().find((item): item is WebContentsView => item instanceof WebContentsView && !known.has(item));
  assert.ok(view);
  const page = view.webContents;
  await waitFor('sandbox reads only the selected file range', async () => {
    const frame = page.mainFrame.frames[0];
    return !!frame && await frame.executeJavaScript(
      "document.querySelector('#result')?.textContent === '文件应用.xlsx:75,3,4' && document.body.dataset.rangeRejected === 'true'") === true;
  });
  await click('#panel-close');
  await waitFor('file viewer lease closes with its tab', () => page.isDestroyed());
  await click('#chat-workspace, #home-project');
  await check('disconnect file app workspace', "q('#workspace-picker #disconnect-workspace:enabled')");
  await click('#disconnect-workspace');
  await check('return after file app preview',
    "(await window.harness.state()).sessionId === " + JSON.stringify(before) + " && q('#prompt:enabled')", 60_000);
}

async function waitFor(step: string, ready: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 6000;
  while (!await ready()) {
    if (Date.now() > deadline) throw new Error('Timeout during ' + step);
    await delay(40);
  }
}

export async function verifyMcpUi({ run, click, check, capture, assets }: Harness,
  running?: { start(): Promise<void>; stop(): Promise<void> }) {
  const windows = BrowserWindow.getAllWindows();
  const views = () => windows.flatMap(win => win.contentView.children);
  const existing = new Set(views());
  const previous = await run('window.harness.state().then(state => state.messages.length)');
  await check('MCP app entry', "q('#open-mcp-ui:enabled')");
  await click('#open-mcp-ui');
  await check('MCP sandbox opened', "q('#mcp-ui-viewport[data-status=ready]')?.checkVisibility()");
  const view = views().find((v): v is WebContentsView => !existing.has(v) && v instanceof WebContentsView);
  assert.ok(view);
  const page = view.webContents;
  await waitFor('MCP frame', () => view.getVisible() && page.mainFrame.frames.length === 1);
  const frame = page.mainFrame.frames[0];
  await waitFor('MCP handshake and tool input', async () =>
    await frame.executeJavaScript("!!document.querySelector('#call:enabled')") === true);
  assert.equal(await frame.executeJavaScript('self.origin'), 'null');
  assert.equal(await frame.executeJavaScript('typeof window.harness + typeof require + typeof process'), 'undefinedundefinedundefined');
  assert.equal(await frame.executeJavaScript('(() => { try { return !parent.document; } catch { return true; } })()'), true);
  assert.equal(await page.executeJavaScript('typeof window.harness'), 'undefined');
  assert.equal(await frame.executeJavaScript(`new Promise(resolve => {
    const timeout = setTimeout(() => {
      removeEventListener('message', listener);
      resolve('timeout');
    }, 3000);
    const listener = ({ source, data }) => {
      if (source === parent && data.id === 501) {
        clearTimeout(timeout);
        removeEventListener('message', listener);
        resolve(data.result?.isError);
      }
    };
    addEventListener('message', listener);
    post({ id: 501, method: 'ui/open-link', params: { url: 'javascript:window.untrusted = true' } });
  })`), true);

  let outbound = 0;
  const server = createServer((_request, response) => { outbound++; response.end(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/blocked';
    assert.equal(await frame.executeJavaScript("fetch('" + url + "', {mode:'no-cors'}).then(()=>true,()=>false)"), false);
    await frame.executeJavaScript("window.open('" + url + "');void 0", true);
    await click('#nav-settings');
    await check('MCP settings overlay', "q('#model-settings[open]')");
    await waitFor('hide MCP behind settings', () => !view.getVisible());
    await click('#close-settings');
    await waitFor('restore MCP after settings', () => view.getVisible());
    assert.equal(BrowserWindow.getAllWindows().length, windows.length);
    for (const allow of [false, true]) {
      await frame.executeJavaScript("document.querySelector('#call').click()", true);
      await check('MCP app approval', "q('#app-allow')?.checkVisibility() && q('dialog[open] pre')?.textContent.includes('ui-test')");
      assert.equal(view.getVisible(), false);
      if (allow) await capture('desktop-mcp-ui-approval.png');
      await click(allow ? '#app-allow' : '#app-deny');
      const response = allow ? 'echo-ui-test' : '已拒绝';
      await waitFor('MCP app response', async () => view.getVisible() &&
        await frame.executeJavaScript("document.querySelector('#result').textContent") === response);
    }
    // A native view is not part of the renderer bitmap.
    const bitmap = await page.capturePage(undefined, { stayHidden: true, stayAwake: true }).catch(() => undefined);
    if (bitmap) writeFileSync(resolve(__dirname, '../build/tests/desktop-mcp-ui.png'), bitmap.toPNG());
    assert.equal(await run('window.harness.state().then(state => state.messages.length)'), previous);
    if (running) {
      await running.start();
      await frame.executeJavaScript("document.querySelector('#result').textContent = ''; document.querySelector('#call').click();void 0", true);
      await waitFor('MCP tool request declines without a running-session approval', async () =>
        view.getVisible() && await frame.executeJavaScript("document.querySelector('#result').textContent === '已拒绝'") === true);
      assert.ok(!await run<boolean>("q('#app-allow')?.checkVisibility() === true"));
      await running.stop();
    }
    await frame.executeJavaScript("setTimeout(() => location.href='" + url + "', 40);void 0");
    await check('blocked navigation offers reload', "q('#mcp-ui-viewport[data-status=failed]')");
    await waitFor('revoke failed view', () => page.isDestroyed() && !views().includes(view));
    assert.equal(outbound, 0);
  } finally { server.close(); }
  await click('#mcp-ui-reload');
  await check('offer declared resources offline', "q('#mcp-ui-viewport[data-status=ready]') && q('#mcp-resources')");
  await click('#mcp-resources');
  await check('trusted exact resource confirmation', "q('#mcp-resource-dialog[open]') && document.querySelectorAll('#mcp-resource-dialog li').length === 3");
  assert.equal(await run("q('#mcp-resource-dialog').textContent.includes('forbidden') || q('#mcp-resource-dialog').textContent.includes('other.js')"), false);
  await click('#mcp-offline');
  assert.deepEqual(assets, []);
  await click('#mcp-resources');
  await capture('desktop-mcp-resources.png');
  await click('#mcp-allow-resources');
  await check('load resources once', "q('#mcp-ui-viewport[data-status=ready]') && !q('#mcp-resources')");
  assert.deepEqual(assets, ['/demo.css', '/demo.js', '/redirect.js']);
  const loaded = views().find((v): v is WebContentsView => !existing.has(v) && v instanceof WebContentsView);
  assert.ok(loaded);
  await waitFor('approved files in isolated view', async () => {
    const guest = loaded.webContents.mainFrame.frames[0];
    return !!guest && await guest.executeJavaScript(
      "window.scriptCheck && getComputedStyle(document.body).getPropertyValue('--theme-check') === 'loaded'") === true;
  });
  const loadedPage = loaded.webContents;
  await click('#mcp-ui-reload');
  await waitFor('revoke old resources', () => loadedPage.isDestroyed());
  await check('reloaded undeclared resources stay offline', "q('#mcp-ui-viewport[data-status=ready]') && !q('#mcp-resources')");
  assert.deepEqual(assets, ['/demo.css', '/demo.js', '/redirect.js']);
  const reopened = views().find((v): v is WebContentsView => !existing.has(v) && v instanceof WebContentsView);
  assert.ok(reopened);
  const reopenedPage = reopened.webContents;
  await click('#back-to-app');
  await check('MCP app actions restored', "q('#open-mcp-ui')");
  await waitFor('MCP view destroyed', () => reopenedPage.isDestroyed() && !views().includes(reopened));
}

export async function verifyMcpMessage({ run, click, check }: Pick<Harness, 'run' | 'click' | 'check'>) {
  const views = () => BrowserWindow.getAllWindows().flatMap(win => win.contentView.children);
  await check('message app anchor', "q('[data-message-app]')");
  await run("void q('[data-message-app]').scrollIntoView({block:'center'})");
  await check('MCP App loads directly in the message',
    "q('[data-message-app] .mcp-ui-viewport[data-status=ready]')?.checkVisibility()");
  let view: WebContentsView | undefined;
  await waitFor('live message application', async () => {
    for (const candidate of views()) {
      if (!(candidate instanceof WebContentsView) || !candidate.getVisible()) continue;
      const frame = candidate.webContents.mainFrame.frames[0];
      if (frame && await frame.executeJavaScript(
        "document.querySelector('#word')?.value === 'sample' && document.querySelector('#result')?.textContent === 'echo-sample'",
      ).catch(() => false)) {
        view = candidate;
        return true;
      }
    }
    return false;
  });
  assert.ok(view);
  const page = view.webContents;
  const frame = page.mainFrame.frames[0];
  await waitFor('opted-in shared header reserves a 44 pixel row', async () =>
    await frame.executeJavaScript(`(() => {
      const value = JSON.parse(document.body.dataset.sharedHeader ?? 'null');
      return value?.height === 44 && value.left > 0 && value.right > 0;
    })()`) === true);
  const nativeAction = async (action: 'expand' | 'pin' | 'close') => {
    await waitFor('trusted header control ' + action, async () => view?.getVisible() === true && await page.executeJavaScript(
      `document.querySelector('#header:not([hidden]) button[data-action=${action}]')?.checkVisibility() === true`));
    const point = await page.executeJavaScript(`(() => {
      const r = document.querySelector('#header button[data-action=${action}]').getBoundingClientRect();
      return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)};
    })()`);
    const input = page.debugger;
    input.attach('1.3');
    try {
      await input.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
      await input.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
    } finally {
      input.detach();
    }
  };
  await frame.executeJavaScript("document.querySelector('#word').value = 'keep-on-move'; void 0");
  const stillEditing = () => {
    assert.equal(page.mainFrame.frames[0], frame);
    return frame.executeJavaScript("document.querySelector('#word')?.value === 'keep-on-move'");
  };
  await nativeAction('expand');
  await check('message app expands', "q('.mcp-ui-expanded .mcp-ui-viewport[data-status=ready]')?.checkVisibility()");
  assert.equal(await stillEditing(), true);
  await check('expanded title bar has only the return button',
    "q('.mcp-ui-expanded-heading').querySelectorAll('button').length === 1 && q('.mcp-ui-expanded-heading [data-mcp-restore]')");
  await click('[data-mcp-restore]');
  await check('message app returns from expansion', "q('[data-message-app] .mcp-ui-viewport[data-status=ready]')?.checkVisibility()");
  await run("void q('[data-message-app]').scrollIntoView({block:'center'})");
  await nativeAction('pin');
  await check('message app is pinned in the sidebar',
    "q('[data-panel-tab=message-app]') && q('[data-tool=message-app] .mcp-ui-viewport[data-status=ready]')?.checkVisibility()");
  await waitFor('sidebar tab owns the title bar', async () =>
    await frame.executeJavaScript("document.body.dataset.sharedHeader === 'null'") === true);
  assert.equal(await stillEditing(), true);
  await click('#panel-close');
  await check('closing the tab returns the original message app', "q('[data-message-app] .mcp-ui-viewport')?.checkVisibility()");
  await run("void q('[data-message-app]').scrollIntoView({block:'center'})");
  assert.equal(await stillEditing(), true);
  await frame.executeJavaScript("document.querySelector('#call').click()", true);
  await check('message app uses the trusted tool approval', "q('#app-allow')?.checkVisibility() && q('dialog[open] pre')?.textContent.includes('keep-on-move')");
  assert.equal(view.getVisible(), false);
  await click('#app-allow');
  await waitFor('confirmed message app calls its scoped server', async () =>
    view!.getVisible() && await frame.executeJavaScript("document.querySelector('#result')?.textContent === 'echo-keep-on-move'") === true);
  await nativeAction('close');
  await check('closed message card offers reopen', "q('[data-message-app] [data-mcp-reopen]')");
  await waitFor('explicit close releases the message app', () => page.isDestroyed());
  await click('[data-message-app] [data-mcp-reopen]');
  await check('the message app can be reopened from the result',
    "q('[data-message-app] .mcp-ui-viewport[data-status=ready]')");
}

export async function createMcpFixture(token = '') {
  let calls = 0;
  let reads = 0;
  let promptGets = 0;
  let timedCalls = 0;
  let rejectBatchProbe = false;
  let rejectGuide = false;
  let guideWait: Promise<void> | undefined;
  const guidanceUri = 'resource://local/report-guide';
  const assets: string[] = [];
  let nestedField: Record<string, unknown> = { type: 'string' };
  for (let level = 0; level < 13; level++) nestedField = { type: 'array', items: nestedField };
  const icon = 'data:image/svg+xml;base64,' + Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="7" fill="#258970"/></svg>'
  ).toString('base64');
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url !== '/mcp' && req.url !== '/updated' && req.url !== '/batch') {
      assets.push(req.headers.cookie || req.headers.authorization || req.headers.referer ? 'credential' : req.url ?? '');
      if (req.url === '/demo.css') {
        res.writeHead(200, { 'content-type': 'text/css', 'set-cookie': 'test=1' }).end('body{--theme-check:loaded}');
      } else if (req.url === '/demo.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' }).end('window.scriptCheck = true;');
      } else if (req.url === '/redirect.js') {
        res.writeHead(302, { location: '/unexpected.js' }).end();
      } else res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    if (req.url === '/updated' && token && req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (body.id == null) { res.writeHead(202).end(); return; }
    if (rejectBatchProbe && req.url === '/batch' && body.method === 'tools/list') {
      res.writeHead(503).end();
      return;
    }
    if (body.method === 'tools/call' && body.params?.arguments?.word === 'timeout') {
      timedCalls++;
      return;
    }
    if (body.method === 'resources/read') reads++;
    if (body.method === 'resources/read' && body.params?.uri === guidanceUri) {
      await guideWait;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0', id: body.id,
        ...(rejectGuide ? { error: { code: -32603, message: 'internal report service details' } } : {
          result: { contents: [
            { uri: guidanceUri, mimeType: 'text/markdown', text: '# Report\n<b id="mcp-probe-literal">Report Guide</b>' },
            { uri: guidanceUri + '/fields', mimeType: 'application/json; charset=utf-8', text: '{"required":["date"]}' },
            { uri: guidanceUri + '/invalid', mimeType: 'application/json', text: '{incorrect json' },
            { uri: guidanceUri + '/file', mimeType: 'application/octet-stream', blob: 'AQI=' },
          ] },
        }),
      }));
      return;
    }
    const result = body.method === 'initialize' ? {
      protocolVersion: body.params.protocolVersion, capabilities: { tools: {}, prompts: {}, resources: {} },
      serverInfo: { name: 'reports-service', version: '1', icons: [{ src: icon }] },
      instructions: 'Use the report guide.',
    } : body.method === 'tools/list' ? {
      tools: [{ name: 'echo', inputSchema: { type: 'object', properties: { word: { type: 'string' } } },
        _meta: { ui: { resourceUri: 'ui://local/form.html' } } },
        { name: 'form', description: '打开报告表单',
          inputSchema: { type: 'object', properties: { layout: { type: 'string' }, nestedField } },
          outputSchema: { type: 'object', properties: { reply: { type: 'string' } } }, _meta: {
          ui: { resourceUri: 'ui://local/form.html' },
          'openai/ui': { entrypoints: [{ type: 'file', extensions: ['.csv'] }] },
        } },
        { name: 'spreadsheet_file', title: '文件查看器', inputSchema: { type: 'object' }, _meta: {
          ui: { resourceUri: 'ui://local/file.html', visibility: ['app'] },
          'openai/ui': { entrypoints: [{ type: 'file', extensions: ['.xlsx', '.csv'] }] },
        } }],
    } : body.method === 'prompts/list' ? {
      prompts: [{ name: 'report-brief', title: '报告摘要', description: '准备摘要模板',
        arguments: [{ name: 'date', description: '报告日期', required: true }] }],
    } : body.method === 'resources/list' ? {
      resources: [{ name: 'report-guide', title: '报告指南', description: '编辑报告时参考',
        uri: guidanceUri, mimeType: 'text/markdown', size: 64 }],
    } : body.method === 'resources/read' && body.params?.uri === 'ui://local/file.html' ? {
      contents: [{ uri: 'ui://local/file.html', mimeType: 'text/html;profile=mcp-app', text: fileAppHtml }],
    } : body.method === 'resources/read' ? {
      contents: [{ uri: 'ui://local/form.html', mimeType: 'text/html;profile=mcp-app', text: mcpHtml,
        _meta: { ui: { csp: { resourceDomains: assets.length ? [] : ['http://' + req.headers.host, 'http://127.0.0.1:1'] } } } }],
    } : { content: [{ type: 'text', text: 'echo-' + body.params?.arguments?.word }],
      ...(body.params?.name === 'form' ? { structuredContent: { reply: 'echo-' + body.params?.arguments?.word } } : {}) };
    if (body.method === 'tools/call') calls++;
    if (body.method === 'prompts/get') promptGets++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
  });
  const address = await listenOnFetchPort(server, '/mcp');
  return {
    url: 'http://127.0.0.1:' + address.port + '/mcp',
    assets,
    icon,
    get calls() { return calls; },
    get reads() { return reads; },
    get promptGets() { return promptGets; },
    get timedCalls() { return timedCalls; },
    resetCalls() { calls = 0; },
    pauseGuide() {
      let resume!: () => void;
      guideWait = new Promise<void>(resolve => { resume = resolve; });
      return () => { guideWait = undefined; resume(); };
    },
    rejectGuide(value: boolean) { rejectGuide = value; },
    rejectBatchProbe(value: boolean) { rejectBatchProbe = value; },
    async close() {
      await new Promise<void>(done => {
        server.close(() => done());
        server.closeAllConnections();
      });
    },
  };
}

export async function verifyMcpApps(controls: DesktopControls) {
  const { run, click, check, send, reply, directory } = controls;
  await click('#new-session');
  await check('fresh conversation for MCP Apps', "q('#prompt:enabled') && !root");
  if ((await run<ModelInfo>('window.harness.modelInfo()')).workspace) {
    await click('#home-project');
    await check('leave the default workspace for the MCP fixture', "q('#disconnect-workspace:enabled')");
    await click('#disconnect-workspace');
    await check('unscoped MCP conversation is ready', "!(await window.harness.modelInfo()).workspace && q('#prompt:enabled')");
  }

  const fixture = await createMcpFixture();
  const { assets, url: endpoint } = fixture;

  try {
    await click('#nav-plugins');
    await click('#plugin-tab-mcp');
    await click('#add-mcp');
    await check('connection form shows both native transports', `
      [...q('#mcp-transport').options].map(option => option.value).join('|') === 'http|stdio' &&
      q('#mcp-url')?.checkVisibility()
    `);
    await run("(() => {const select=q('#mcp-transport');select.value='stdio';select.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await check('stdio shows command and multiline arguments', "q('#mcp-command')?.checkVisibility() && q('textarea#mcp-args')?.checkVisibility() && !q('#mcp-url')");
    await click('#cancel-mcp-form');
    await click('#transfer-mcp');
    await check('import offers a file picker and a JSON example', `
      q('.mcp-transfer [role=tab][aria-selected=true]')?.textContent.trim() === '导入' &&
      q('.mcp-transfer input[type=file]')?.accept.includes('.jsonc') &&
      q('#mcp-import-example')?.textContent.includes('"mcpServers"')
    `);
    const imports = '// MCP fixture\n' + JSON.stringify({ servers: {
      local: { type: 'http', url: endpoint, headers: { 'X-Key': 'imported-value-must-not-be-saved' } },
      script: { type: 'stdio', command: 'node', args: [resolve(directory, 'server.mjs')] },
    } });
    await run(`input('#mcp-import-input', ${JSON.stringify(imports)})`);
    await click('#preview-mcp-import');
    await check('JSONC preview identifies both transports', `
      q('.mcp-transfer-results header code')?.textContent === 'servers' &&
      q('[aria-label="检查并添加 · script"]')?.closest('li')?.querySelector('code')?.textContent === 'stdio' &&
      q('[aria-label="检查并添加 · local"]')?.closest('li')?.querySelector('code')?.textContent === 'Streamable HTTP'
    `);
    await click('[aria-label="检查并添加 · local"]');
    await check('import opens the form for review without copying credentials', `
      q('#mcp-name')?.value === 'local' && q('#mcp-url')?.value === ${JSON.stringify(endpoint)} &&
      q('#mcp-auth')?.value === '' && !q('#mcp-secret')
    `);
    await click('#connect-mcp');
    await check('saving the reviewed form loads the service', `
      !q('#mcp-connection-form') && q('[data-extension=mcp] .probe-mcp:enabled') && q('#test-all-mcp:enabled') &&
      !q('[data-extension=mcp] [role=note]')
    `, 60_000);
    const installed = await run<Array<{ id: string; name: string }>>('window.harness.extensions()');
    const service = installed.find(entry => entry.name === 'local');
    assert.ok(service);
    const cardTest = `[data-extension-id="${service.id}"] .probe-mcp`;
    await click(cardTest);
    await check('the imported MCP card displays the actual server version and tools', `
      q('${cardTest}[data-probe=ok]') && q('.mcp-probe-detail[open] h2')?.textContent.includes('local') &&
      q('.mcp-probe-detail [data-probe-field=version]')?.textContent.includes('1') &&
      q('.mcp-probe-detail [data-probe-field=server] dd')?.textContent === 'reports-service' &&
      q('.mcp-probe-detail .mcp-probe-instructions p')?.textContent === 'Use the report guide.' &&
      q('.mcp-probe-detail .mcp-probe-tools li')?.textContent.includes('echo')
    `);
    await check('Chinese MCP results use the JustDo catalog headings and controls', `
      [...document.querySelectorAll('.mcp-probe-detail .mcp-probe-catalog-heading h3')]
        .map(heading => heading.textContent.trim()).join('|') === 'Tools|Prompts|Resources' &&
      q('.mcp-probe-detail header > button')?.textContent.trim() === '关闭' &&
      q('.mcp-probe-detail [data-probe-field=latency] dt')?.textContent === '延迟' &&
      q('.mcp-probe-detail [data-probe-field=latency] dd')?.textContent.endsWith('ms') &&
      q('.mcp-probe-detail [data-probe-entry=prompt] .mcp-probe-entry-toggle')?.textContent === '+' &&
      q('.mcp-probe-detail [data-probe-entry=resource] .mcp-probe-resource-toggle')?.textContent === 'Show'
    `);
    await run(`void [...document.querySelectorAll('.mcp-probe-detail [data-probe-entry=tool] summary')]
      .find(row => row.textContent.includes('form')).click()`);
    await click('.mcp-probe-detail [data-probe-entry=prompt] summary');
    await check('MCP result expands actual tool schemas and prompt arguments', `
      q('.mcp-probe-detail [data-probe-metadata=input-schema]')?.textContent.includes('"layout"') &&
      q('.mcp-probe-detail [data-probe-metadata=input-schema] pre')?.textContent.split(String.fromCharCode(10)).length === 1 &&
      q('.mcp-probe-detail [data-probe-metadata=output-schema]')?.textContent.includes('"reply"') &&
      q('.mcp-probe-detail [data-probe-metadata=arguments]')?.textContent.includes('报告日期') &&
      q('.mcp-probe-detail [data-probe-metadata=input-schema] h4')?.textContent === '入参结构' &&
      q('.mcp-probe-detail [data-probe-metadata=output-schema] h4')?.textContent === '返回结构' &&
      q('.mcp-probe-detail [data-probe-entry=prompt] .mcp-probe-entry-toggle')?.textContent === '-'
    `);
    assert.deepEqual([fixture.calls, fixture.promptGets, fixture.reads], [0, 0, 0]);
    const showResource = '.mcp-probe-detail [data-probe-entry=resource] .mcp-probe-resource-toggle';
    const resourceMetadata = '.mcp-probe-detail [data-probe-metadata=resource]';
    const resourceContent = '.mcp-probe-detail [data-probe-metadata=resource-content]';
    const resumeGuide = fixture.pauseGuide();
    try {
      await click(showResource);
      await check('Show opens resource metadata and displays a loading state', `
        q('${showResource}:disabled')?.textContent === 'Reading...' &&
        q('${resourceMetadata} h4')?.textContent === 'Metadata' &&
        q('${resourceMetadata} pre')?.textContent.includes('resource://local/report-guide') &&
        q('${resourceMetadata} pre')?.textContent.includes('text/markdown') &&
        !q('${resourceMetadata} pre')?.textContent.includes('readGrant') &&
        q('${resourceContent} h4')?.textContent === 'Content'
      `);
    } finally {
      resumeGuide();
    }
    await check('resource contents are available as escaped text', `
      q('${showResource}')?.textContent === 'Hide' && q('${resourceContent} pre') &&
      !q('#mcp-probe-literal')
    `);
    assert.deepEqual(JSON.parse(await run<string>(`q('${resourceContent} pre').textContent`)), [
      '# Report\n<b id="mcp-probe-literal">Report Guide</b>',
      { required: ['date'] }, '{incorrect json', { mimeType: 'application/octet-stream', blob: 'AQI=' },
    ]);
    assert.deepEqual([fixture.calls, fixture.promptGets, fixture.reads], [0, 0, 1]);
    await run(`void q('${resourceContent}').scrollIntoView({ block: 'end' })`);
    await controls.capture('desktop-mcp-probe-resource.png');
    await click(showResource);
    await check('Hide collapses resource metadata and content', `q('${showResource}')?.textContent === 'Show' &&
      !q('${resourceMetadata}') && !q('${resourceContent}')`);
    fixture.rejectGuide(true);
    await click(showResource);
    await check('a second Show reads again and keeps metadata when the read fails', `
      q('${showResource}')?.textContent === 'Hide' && q('${resourceMetadata} pre') &&
      q('${resourceContent} [role=alert]')?.textContent &&
      !q('${resourceContent}')?.textContent.includes('internal report service details') && !q('${resourceContent} pre')
    `);
    fixture.rejectGuide(false);
    assert.equal(fixture.reads, 2);
    await click('.mcp-probe-detail header > button');
    await click('#test-all-mcp');
    await check('all tests include the imported server and the built-in', `
      q('.mcp-bulk-probe[open] [role=status]')?.textContent.trim() === '已测试 2/2 个 MCP' &&
      document.querySelectorAll('.mcp-bulk-probe li [data-result=ok]').length === 2
    `);
    await click(`.mcp-bulk-probe li[data-probe-id="${service.id}"] .mcp-probe-row-detail`);
    await check('batch results open a single result over the batch', `
      q('.mcp-bulk-probe[open]') && q('.mcp-probe-detail[open] h2')?.textContent.includes('local')
    `);
    await click('.mcp-probe-detail header > button');
    await check('closing a result returns to the completed batch', "q('.mcp-bulk-probe[open]') && !q('.mcp-probe-detail')");
    await click('.mcp-bulk-probe header > button');
    await click(`[data-extension-id="${service.id}"] .edit-mcp`);
    await run("input('#mcp-name', 'unsaved-local')");
    await run("q('#test-mcp').focus()");
    await click('#test-mcp');
    await check('testing the editor probes the saved connection', `
      q('.mcp-connection-dialog[open]') && q('.mcp-probe-detail[open] h2')?.textContent.includes('local') &&
      !q('.mcp-probe-detail h2')?.textContent.includes('unsaved-local') && q('.mcp-probe-detail .mcp-probe-tools li')
    `);
    await run("q('.mcp-probe-detail').dispatchEvent(new Event('cancel', {cancelable:true}))");
    await check('closing the test result leaves the unsaved connection form intact',
      "q('.mcp-connection-dialog[open] #mcp-name').value === 'unsaved-local' && !q('.mcp-probe-detail') && document.activeElement === q('#test-mcp')");
    await click('#cancel-mcp-form');
    await click('#transfer-mcp');
    await click('.mcp-transfer [role=tab]:last-child');
    await check('export previews a selectable MCP JSON file', "q('#export-mcp:enabled') && q('#copy-mcp-export:enabled') && q('#mcp-export-preview')");
    assert.deepEqual(JSON.parse(await run<string>("q('#mcp-export-preview').textContent")), { mcpServers: { local: { type: 'http', url: endpoint } } });
    await click('.mcp-transfer-export-row input');
    await check('unchecking the connection disables export', "q('#export-mcp:disabled') && q('#copy-mcp-export:disabled')");
    await click('.mcp-transfer header > button');
    await click('#nav-home');
    await showLauncher({ run, click, check });
    await check('MCP entry and tools', "q('[data-panel-app=local]') && (await window.harness.state()).registeredTools?.includes('mcp_local_echo')");
    await click('[data-panel-app=local]');
    await verifyMcpUi({ ...controls, assets }, {
      async start() {
        await send('测试进行中引导随后停止');
        await check('model runs while the MCP sidebar is open', "q('#stop button:enabled') && (await window.harness.state()).status === 'running'");
      },
      async stop() {
        await click('#stop button');
        await check('the model turn has stopped', "q('#prompt:enabled') && (await window.harness.state()).outcome === 'aborted'");
      },
    });
    assert.equal(fixture.calls, 1);
    await click('#panel-close');
    await click('#new-session');
    await check('fresh conversation for a message app', "q('#prompt:enabled') && !root");
    await send('调用外部服务');
    await reply(1);
    assert.equal(fixture.calls, 2);
    await verifyMcpMessage({ run, click, check });
    assert.equal(fixture.calls, 3);

    const workspace = resolve(directory, 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(resolve(workspace, '文件应用.xlsx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
    writeFileSync(resolve(workspace, '多个处理器.csv'), 'a,b\n1,2');
    await verifyMcpFile({ run, click, check }, parent => check('file app icon ' + parent,
      'q(' + JSON.stringify(parent + ' [data-app-icon="' + service.id + '"]') + ')?.checkVisibility()'));

    const runtime = await run<Record<string, unknown>>('window.harness.runtimeSettings()');
    await run('window.harness.runtimeSettings(' + JSON.stringify({ ...runtime, mcpAppsEnabled: false }) + ')');
    await check('MCP Apps are withdrawn while ordinary MCP tools stay registered', `
      q('#prompt:enabled') && !q('[data-message-app]') && ((await window.harness.state()).apps?.length ?? 0) === 0 &&
      (await window.harness.state()).registeredTools?.includes('mcp_local_echo') &&
      (await window.harness.state()).registeredTools?.includes('create_diagram') &&
      !(await window.harness.state()).registeredTools?.some(name => ['read_diagram', 'update_diagram'].includes(name))
    `);
    await run('window.harness.runtimeSettings(' + JSON.stringify(runtime) + ')');
    await check('re-enabling Apps restores the canvas tools', "q('#prompt:enabled') && (await window.harness.state()).registeredTools?.includes('update_diagram')");
    await run('window.harness.install({type:"remove", id:' + JSON.stringify(service.id) + '})');
    await check('connection removed from live Host', "q('#prompt:enabled') && !(await window.harness.state()).registeredTools?.includes('mcp_local_echo')");
  } finally {
    await fixture.close();
  }
}
