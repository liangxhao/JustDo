import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { connect } from 'node:net';

import { app, BrowserWindow, WebContentsView } from 'electron';

import { createBackgroundBrowser } from '../../src/main/browser/agent/background-browser.js';
import {
  prepareBrowserAuthenticationTransport,
  stopBrowserAuthenticationTransport,
} from '../../src/main/browser/authentication/browserAuthenticationTransport.js';
import { applyBrowserProxy, connectBrowser } from '../../src/main/browser/browser.js';
import { BrowserChannel } from '../../src/shared/browser/browser.js';

async function verify() {
  const settings = process.env.BROWSER_AUTHENTICATION_FIXTURE;
  assert.ok(settings);
  const { profile, aliasName, mapped, endpoint, fingerprint, portal, provider } = JSON.parse(settings) as {
    profile: string; aliasName: string; mapped: boolean; endpoint: string; fingerprint: string; portal: string; provider: string;
  };
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  await prepareBrowserAuthenticationTransport();
  assert.equal(app.isReady(), false);
  const rule = app.commandLine.getSwitchValue('host-resolver-rules');
  assert.equal(!!rule, mapped);
  app.commandLine.appendSwitch('host-resolver-rules',
    [rule, 'MAP portal.example 127.0.0.1', 'MAP provider.example 127.0.0.1'].filter(Boolean).join(', '));
  await app.whenReady();
  await applyBrowserProxy({ mode: 'direct', url: '', bypass: '' }, profile);

  const host = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  const channels = new Map<string, (value: unknown, extra: unknown) => unknown>();
  const browser = connectBrowser(host, (channel, handler) => { channels.set(channel, handler); },
    profile, true, () => 'en', () => 4, () => Promise.resolve(undefined), () => {});
  browser.sync('fixture-session');
  const partition = browser.profile();
  partition.setCertificateVerifyProc((request, reply) => {
    const cert = new X509Certificate(request.certificate.data);
    reply(cert.fingerprint256 === fingerprint ? 0 : -3);
  });
  const driver = createBackgroundBrowser({ profile: browser.profile, language: () => 'en', maxTabs: () => 1 });
  const authRequest = (url = endpoint) => `fetch(${JSON.stringify(url)}, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{"challenge":"fixture"}'
  }).then(res => res.text())`;
  async function authenticate(page: Pick<Electron.WebContents, 'executeJavaScript'>) {
    const result = page.executeJavaScript(authRequest());
    if (aliasName && !mapped) await assert.rejects(result);
    else assert.equal(await result, 'fixture-ok');
  }

  try {
    assert.ok(channels.get(BrowserChannel.Open)?.(portal + '/redirect', undefined));
    const sidebar = host.contentView.children.filter(child => child instanceof WebContentsView)
      .find(child => child.webContents.session === partition)?.webContents;
    assert.ok(sidebar);
    await once(sidebar, 'did-finish-load');
    assert.equal(new URL(sidebar.getURL()).origin, provider);
    await authenticate(sidebar);

    await sidebar.loadURL(portal + '/frame');
    const loginFrame = sidebar.mainFrame.frames.find(frame => frame.origin === provider);
    assert.ok(loginFrame);
    await authenticate(loginFrame);
    assert.equal(await loginFrame.executeJavaScript('document.cookie'), 'existing=fixture');
    assert.equal(new URL(sidebar.getURL()).origin, portal);

    const input = { action: 'open', url: provider };
    const ticket = await driver.prepare(input, {
      runId: 'fixture-run', sessionId: 'fixture-session', kind: 'browser', step: 'prepare',
      deviceJob: 'fixture-job', callId: 'fixture-call', input,
    });
    await driver.execute(ticket.id);
    const background = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === provider + '/');
    assert.ok(background);
    await authenticate(background.webContents);

    if (mapped) {
      const unrelated = new BrowserWindow({ show: false, webPreferences: { session: partition, sandbox: true } });
      try {
        await unrelated.loadURL(provider);
        await assert.rejects(unrelated.webContents.executeJavaScript(authRequest()));
      } finally {
        unrelated.destroy();
      }
      await assert.rejects(loginFrame.executeJavaScript(authRequest(endpoint + '?different=1')));
      const relayPort = Number(rule.split(':').at(-1));
      await assert.rejects(loginFrame.executeJavaScript(authRequest('https://localhost:' + relayPort + '/')));
      const unrelatedSocket = connect(relayPort, '127.0.0.1');
      unrelatedSocket.on('error', () => {});
      await once(unrelatedSocket, 'close');
    }
  } finally {
    driver.dispose();
    host.destroy();
    await stopBrowserAuthenticationTransport();
  }
}

void verify().then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
