import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { app, session } from 'electron';
import { browserProfile } from '../../src/main/browser/browser-profile.js';
import { loadProxySettings } from '../../src/main/core/network/proxy.js';
import type { ProxyLookup } from '../../src/node/network/proxy.js';

// No BrowserWindow, shared user profile or machine proxy configuration.
app.setPath('userData', __dirname);
app.setPath('sessionData', __dirname);
async function check() {
  await app.whenReady();
  const browserDirectory = join(__dirname, 'browser');
  const profile = browserProfile(browserDirectory);
  const cookieUrl = 'https://browser-profile.invalid/';
  if (process.argv.includes('--check-browser-profile')) {
    const stored = await profile.cookies.get({ url: cookieUrl, name: 'fixture' });
    assert.equal(stored[0]?.value, 'retained');
    assert.deepEqual(await session.defaultSession.cookies.get({ url: cookieUrl, name: 'fixture' }), []);
    return;
  }
  assert.equal(profile.getStoragePath(), join(browserDirectory, 'profile'));
  assert.match(profile.getUserAgent(), /Chrome\/[\d.]+/);
  assert.doesNotMatch(profile.getUserAgent(), /Electron\//);
  const partition = session.fromPartition('application-proxy');
  const visited: string[] = [];
  const servers = ['first', 'second'].map(name => createServer((req, res) => {
    visited.push(req.url ?? '');
    res.end(name);
  }));
  const [first, second] = await Promise.all(servers.map(async server => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return 'PROXY 127.0.0.1:' + (server.address() as AddressInfo).port;
  }));
  try {
    const service = 'http://routing.invalid';
    const script = [
      'function FindProxyForURL(url, host) {',
      ' if (url === "http://routing.invalid/models") return "' + first + '";',
      ' if (url === "http://routing.invalid/chat" || url === "https://routing.invalid/") return "' + second + '";',
      ' return "SOCKS5 127.0.0.1:1";',
      '}',
    ].join('\n');
    await partition.setProxy({ mode: 'pac_script',
      pacScript: 'data:application/x-ns-proxy-autoconfig;base64,' + Buffer.from(script).toString('base64') });
    assert.equal(await partition.resolveProxy(service + '/models'), first);
    assert.equal(await partition.resolveProxy(service + '/chat'), second);
    assert.match(await partition.resolveProxy(service + '/models?query'), /^SOCKS5 /);
    // Chromium suppresses paths for HTTPS regardless of our own sanitization.
    assert.equal(await partition.resolveProxy('https://routing.invalid/other?query'), second);

    writeFileSync(join(__dirname, 'proxy.json'), JSON.stringify({ application: { mode: 'system' }, browser: { mode: 'direct' } }));
    const proxies = await loadProxySettings(__dirname, browserDirectory);
    assert.equal(await (await fetch(service + '/models?query#ignored')).text(), 'first');
    const targets: unknown[] = [];
    const child = fork(join(__dirname, 'host.cjs'), [], {
      execPath: process.env.NETWORK_TEST_NODE, execArgv: [], cwd: __dirname, windowsHide: true,
      env: { HARNESS_PROXY: proxies.application(), SystemRoot: process.env.SystemRoot, LANG: process.env.LANG },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 10000,
    });
    proxies.connectHost(child);
    child.on('message', (value: ProxyLookup) => targets.push(value.target));
    const [status] = await once(child, 'close');
    assert.equal(status, 0);
    assert.deepEqual(targets, [service + '/chat']);
    assert.deepEqual(visited, [service + '/models?query', service + '/chat?request=1']);
    await profile.cookies.set({ url: cookieUrl, name: 'fixture', value: 'retained',
      expirationDate: Date.now() / 1000 + 3600, secure: true });
    await profile.cookies.flushStore();
  } finally {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  }
}

void check().then(() => app.exit(0), error => {
  console.error('[PAC] ' + JSON.stringify(String(error)));
  app.exit(1);
});
