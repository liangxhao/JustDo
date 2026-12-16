import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, cp, link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { build } from 'esbuild';
import { findOpenSSL } from '../tooling/openssl.mjs';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const repo = resolve(import.meta.dirname, '../..');
const { productName } = require('../../package.json');
const body = '{"challenge":"fixture"}';

async function listen(server, host) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

async function createCertificate(openssl, directory) {
  await writeFile(join(directory, 'openssl.cnf'), '[req]\ndistinguished_name = dn\n[dn]\n');
  await run(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', 'fixture.key', '-out', 'fixture.pem', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,DNS:provider.example'], {
    cwd: directory, windowsHide: true, env: { ...process.env, OPENSSL_CONF: 'openssl.cnf' },
  });
  const cert = await readFile(join(directory, 'fixture.pem'));
  return { cert, key: await readFile(join(directory, 'fixture.key')) };
}

async function socketOwner(socket) {
  const powerShell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = `$connection = Get-NetTCPConnection -LocalPort ${socket.remotePort} -RemotePort ${socket.localPort} -State Established | Select-Object -First 1
    if (!$connection) { throw 'The test connection closed before inspection.' }
    (Get-Process -Id $connection.OwningProcess).Path`;
  const { stdout } = await run(powerShell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    timeout: 10_000, windowsHide: true,
  });
  return basename(stdout.trim()).toLowerCase();
}

async function stage(directory, aliasName) {
  const electron = require('electron');
  const runtime = join(directory, 'runtime');
  await cp(dirname(electron), runtime, { recursive: true, filter: file => basename(file) !== 'default_app.asar' });
  const branded = join(runtime, productName + '.exe');
  await rename(join(runtime, basename(electron)), branded);
  await link(branded, join(runtime, aliasName));
  const app = join(runtime, 'resources/app');
  await mkdir(join(runtime, 'resources/browser-transport'), { recursive: true });
  await mkdir(app, { recursive: true });
  await writeFile(join(app, 'package.json'), '{"name":"browser-authentication-fixture","main":"main.cjs"}');
  await copyFile(join(repo, 'src/main/browser/authentication/browserTransportRelay.cjs'),
    join(runtime, 'resources/browser-transport/relay.cjs'));
  await build({
    absWorkingDir: repo, entryPoints: { 'browser-recording-guest': 'src/main/preload/browser-recording-guest.ts' },
    outdir: app, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', external: ['electron'],
  });
  return { branded, app };
}

test('packaged sidebar and background browser use the configured Windows authentication transport', { timeout: 155_000 }, async t => {
  if (process.platform !== 'win32') return t.skip('Windows enterprise browser authentication.');
  const openssl = findOpenSSL();
  if (!openssl) return t.skip('OpenSSL CLI is required for temporary fixture TLS.');
  const buildRoot = join(repo, 'build');
  await mkdir(buildRoot, { recursive: true });
  const directory = await mkdtemp(join(buildRoot, 'browser-authentication-'));
  t.after(async () => {
    assert.equal(dirname(directory), buildRoot);
    await rm(directory, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
  });
  const alias = 'authfixture.exe';
  const { branded, app } = await stage(directory, alias);
  const tls = await createCertificate(openssl, directory);
  const fingerprint = new X509Certificate(tls.cert).fingerprint256;
  const providerServer = createSecureServer(tls, (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'existing=fixture; Secure; SameSite=None; Path=/' })
      .end('<title>Sign-in fixture</title>');
  });
  const provider = 'https://provider.example:' + await listen(providerServer, '127.0.0.1');
  const portalServer = createServer((request, response) => {
    if (request.url === '/redirect') return response.writeHead(302, { location: provider }).end();
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<iframe src="${provider}"></iframe>`);
  });
  const portal = 'http://portal.example:' + await listen(portalServer, '127.0.0.1');
  const authRequests = [];
  const authServer = createSecureServer(tls, async (request, response) => {
    try {
      let payload = '';
      for await (const chunk of request) payload += chunk;
      authRequests.push({ owner: await socketOwner(request.socket), url: request.url, method: request.method,
        host: request.headers.host, origin: request.headers.origin, sni: request.socket.servername, payload });
      response.writeHead(request.method === 'OPTIONS' ? 204 : 200, {
        'access-control-allow-origin': provider,
        'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '0',
      }).end(request.method === 'OPTIONS' ? undefined : 'fixture-ok');
    } catch (error) {
      console.error(error);
      response.writeHead(500).end();
    }
  });
  const endpoint = new URL('https://localhost:' + await listen(authServer, '127.0.0.1') + '/auth/info');
  for (const server of [providerServer, portalServer, authServer]) {
    t.after(() => {
      server.closeAllConnections();
      return new Promise(done => server.close(done));
    });
  }

  for (const [name, aliasName, mapped] of [['disabled', '', false], ['enabled', alias, true], ['missing', 'missingfixture.exe', false]]) {
    authRequests.length = 0;
    const profile = join(directory, name);
    await mkdir(profile);
    await build({
      absWorkingDir: repo, entryPoints: ['tests/browser/browser-authentication-smoke.ts'], outfile: join(app, 'main.cjs'),
      bundle: true, platform: 'node', external: ['electron'],
      plugins: [{ name: 'local-auth-fixture', setup(plugin) {
        plugin.onLoad({ filter: /[\\/]config[\\/]browserAuthentication\.ts$/ }, () => ({
          contents: 'export const BROWSER_AUTHENTICATION_CONFIG = ' +
            JSON.stringify({ executableName: aliasName, localEndpoint: endpoint.href }),
          loader: 'ts',
        }));
      } }],
    });
    const env = { ...process.env, BROWSER_AUTHENTICATION_FIXTURE: JSON.stringify({
      profile, aliasName, mapped, endpoint: endpoint.href, fingerprint, portal, provider,
    }) };
    delete env.ELECTRON_RUN_AS_NODE;
    await run(branded, ['--disable-background-networking'], { env, windowsHide: true, timeout: 65_000 })
      .catch(error => assert.fail(error.stderr || error.stdout || error.message));
    if (aliasName && !mapped) {
      assert.deepEqual(authRequests, [], 'a missing configured relay must not route authentication directly');
      continue;
    }
    assert.equal(authRequests.filter(request => request.method === 'POST').length, 3);
    assert.ok(authRequests.some(request => request.method === 'OPTIONS'));
    for (const request of authRequests) {
      assert.deepEqual(request, {
        owner: aliasName || basename(branded).toLowerCase(), url: endpoint.pathname, method: request.method,
        host: endpoint.host, origin: provider, sni: 'localhost', payload: request.method === 'POST' ? body : '',
      });
    }
  }
});
