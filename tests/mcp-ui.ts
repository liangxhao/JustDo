import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { BrowserWindow, WebContentsView } from 'electron';

interface Harness {
  assets: string[];
  run<T = void>(code: string): Promise<T>;
  click(selector: string): Promise<void>;
  check(step: string, expression: string, timeout?: number): Promise<void>;
  capture(name: string): Promise<void>;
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
const call = document.querySelector('#call');
const result = document.querySelector('#result');
let id = 1;
addEventListener('message', ({ data, source }) => {
  if (source !== parent) return;
  if (data.id === 1 && data.result?.hostCapabilities?.serverTools) {
    post({ method: 'ui/notifications/initialized' });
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
  protocolVersion: '2026-01-26', appInfo: { name: 'form', version: '1' }, appCapabilities: {}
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
  await click('#chat-workspace');
  await check('choose the file app workspace', "q('#workspace-picker #choose-workspace:enabled')");
  await click('#choose-workspace');
  await check('connect the file app to a workspace', "q('#workspace-badge') && q('#prompt:enabled') && (await window.harness.state()).status === 'ready'");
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
  await click('#chat-workspace');
  await check('disconnect file app workspace', "q('#workspace-picker #disconnect-workspace:enabled')");
  await click('#disconnect-workspace');
  await check('return after file app preview', "(await window.harness.state()).sessionId === " + JSON.stringify(before) + " && q('#prompt:enabled')");
}

async function waitFor(step: string, ready: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 6000;
  while (!await ready()) {
    if (Date.now() > deadline) throw new Error('Timeout during ' + step);
    await delay(40);
  }
}

export async function verifyMcpUi({ run, click, check, capture, assets }: Harness) {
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

export async function verifyMcpMessage({ click, check }: Pick<Harness, 'click' | 'check'>) {
  const views = () => BrowserWindow.getAllWindows().flatMap(win => win.contentView.children);
  const existing = new Set(views());
  await check('MCP message viewer', "q('[data-mcp-result]')?.checkVisibility()");
  await click('[data-mcp-result]');
  await check('message app opened', "q('#mcp-ui-viewport[data-status=ready]')?.checkVisibility()");
  const view = views().find((v): v is WebContentsView => !existing.has(v) && v instanceof WebContentsView);
  assert.ok(view);
  await waitFor('message application input and result', async () => {
    const frame = view.webContents.mainFrame.frames[0];
    return !!frame && await frame.executeJavaScript(
      "document.querySelector('#word')?.value === 'sample' && document.querySelector('#result')?.textContent === 'echo-sample'") === true;
  });
  await click('#panel-close');
}
