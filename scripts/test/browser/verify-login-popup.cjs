'use strict';

// node scripts/test/browser/verify-login-popup.cjs
// Synthetic, distinct loopback origins on the same host so cookies span both ports.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

if (!process.versions.electron) {
  const output = path.resolve(__dirname, '../../../build/browser-login-popup');
  fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'run-'));
  require('esbuild').buildSync({
    entryPoints: [path.resolve(__dirname, '../../../src/main/core/window/browserPopup.ts')],
    outfile: path.join(fixture, 'popup.cjs'),
    bundle: true,
    platform: 'node',
    external: ['electron'],
  });
  fs.writeFileSync(path.join(fixture, 'opener.cjs'),
    "require('electron').contextBridge.exposeInMainWorld('openerBridge', true);");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = require('node:child_process').spawnSync(require('electron'), [__filename, fixture], {
    env, windowsHide: true, stdio: 'inherit', timeout: 30000,
  });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}

const { app, BaseWindow, BrowserWindow } = require('electron');
app.setPath('userData', process.argv[2]);
const deadline = setTimeout(() => {
  console.error('Timed out waiting for the login popup probe');
  app.exit(1);
}, 20000);

async function serve(html) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function verify() {
  const site = await serve('<title>Site</title>');
  const provider = await serve(`<script>
    const shared = document.cookie.includes('site=ready');
    document.cookie = 'provider=done; SameSite=Lax; Path=/';
    window.opener.postMessage({ shared, node: typeof require, bridge: !!window.openerBridge }, '${site}');
    window.close();
  </script>`);
  const host = new BrowserWindow({
    show: false,
    webPreferences: { webviewTag: true, sandbox: true, contextIsolation: true },
  });
  await host.loadURL('data:text/html,<body></body>');
  host.webContents.on('will-attach-webview', (_event, preferences) => {
    preferences.preload = path.join(process.argv[2], 'opener.cjs');
  });
  const attached = once(host.webContents, 'did-attach-webview');
  await host.webContents.executeJavaScript(`
    document.body.innerHTML = '<webview partition="login-popup" allowpopups src="${site}/"></webview>';
    void 0;
  `);
  const [, guest] = await attached;
  if (guest.isLoading()) await once(guest, 'did-stop-loading');
  assert.equal(guest.getURL(), site + '/');
  assert.equal(await guest.executeJavaScript('window.openerBridge'), true);
  const { createBrowserPopupHandler } = require(path.join(process.argv[2], 'popup.cjs'));
  let automating = false;
  const handle = createBrowserPopupHandler(guest, () => host, () => automating);
  guest.setWindowOpenHandler(details => handle(details) ?? { action: 'deny' });
  const open = `window.open('${provider}/', '_blank', 'popup,width=450,height=500')`;
  const click = async () => {
    const down = once(guest, 'before-mouse-event');
    guest.sendInputEvent({ type: 'mouseDown', x: 12, y: 12, button: 'left', clickCount: 1 });
    guest.sendInputEvent({ type: 'mouseUp', x: 12, y: 12, button: 'left', clickCount: 1 });
    const [, mouse] = await down;
    assert.equal(mouse.type, 'mouseDown');
  };
  await click();
  assert.equal(await guest.executeJavaScript(open + ' === null', true), true);

  // Keep the host hidden. Only its focus and the guest focus are simulated.
  host.isFocused = () => true;
  guest.isFocused = () => true;
  assert.equal(await guest.executeJavaScript(open + ' === null', true), true);
  automating = true;
  await click();
  assert.equal(await guest.executeJavaScript(open + ' === null', true), true);
  automating = false;
  await click();
  assert.equal(await guest.executeJavaScript(`window.open('${provider}/') === null`, true), true);
  await click();
  let child;
  let closed;
  app.once('web-contents-created', (_event, window) => {
    child = window;
    closed = once(child, 'destroyed');
  });
  const result = await guest.executeJavaScript(`
    new Promise((resolve, reject) => {
      document.cookie = 'site=ready; SameSite=Lax; Path=/';
      const child = ${open};
      if (!child) return reject(new Error('Missing popup handle'));
      window.addEventListener('message', event => {
        if (event.origin === '${provider}' && event.source === child) resolve(event.data);
      }, { once: true });
    })
  `, true);
  assert.deepEqual(result, { shared: true, node: 'undefined', bridge: false });
  await closed;
  assert.ok(child.isDestroyed());
  assert.deepEqual(BaseWindow.getAllWindows().map(window => window.id), [host.id]);
  assert.equal(await guest.executeJavaScript("document.cookie.includes('provider=done')"), true);
  assert.deepEqual(await host.webContents.session.cookies.get({ url: site }), []);
  assert.equal(await guest.executeJavaScript(open + ' === null', true), true);
  // A provider that does not close itself must go away with its opener.
  for (const remove of [false, true]) {
    await click();
    const created = once(app, 'web-contents-created');
    assert.equal(await guest.executeJavaScript(
      `window.open('${site}/', '_blank', 'popup,width=450,height=500') !== null`, true,
    ), true);
    const [, pending] = await created;
    if (pending.isLoading()) await once(pending, 'did-stop-loading');
    const destroyed = once(pending, 'destroyed');
    if (remove) await host.webContents.executeJavaScript("document.querySelector('webview').remove()");
    else await guest.loadURL(site + '/next');
    await destroyed;
    assert.deepEqual(BaseWindow.getAllWindows().map(window => window.id), [host.id]);
  }
  clearTimeout(deadline);
  console.log('Login popup verified: denied handle, cross-origin opener message, shared isolated cookies, native close.');
  app.exit(0);
}

app.whenReady().then(verify).catch(error => {
  console.error(error);
  app.exit(1);
});
