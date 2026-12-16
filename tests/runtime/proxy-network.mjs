import assert from 'node:assert/strict';
import { execFileSync, fork, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { connect } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { findOpenSSL } from '../tooling/openssl.mjs';

const repo = resolve(import.meta.dirname, '../..');
function temporary(t) {
  mkdirSync(join(repo, 'build'), { recursive: true });
  const folder = mkdtempDisposableSync(join(repo, 'build/network-check-'));
  t.after(() => folder.remove());
  return folder.path;
}

test('Chromium PAC isolates Main and Host routes and the embedded browser retains its own site data', async t => {
  if (process.platform === 'linux' && (process.getuid() === 0 || !(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)))
    return t.skip('Run Electron as a non-root user with a display or xvfb-run.');
  const marker = join(repo, 'node_modules/electron/path.txt');
  const electron = existsSync(marker) && join(dirname(marker), 'dist', readFileSync(marker, 'utf8').trim());
  if (!electron || !existsSync(electron)) return t.skip('Prepare Electron with npm run setup:electron.');
  const outdir = temporary(t);
  await build({
    entryPoints: { main: 'tests/runtime/proxy-chromium.ts', host: 'tests/runtime/proxy-host.ts' },
    absWorkingDir: repo, outdir, outExtension: { '.js': '.cjs' }, platform: 'node', format: 'cjs', bundle: true,
    external: ['electron'],
  });
  const env = { ...process.env, NETWORK_TEST_NODE: process.execPath };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const extra of [[], ['--check-browser-profile']]) {
    const result = spawnSync(electron, [join(outdir, 'main.cjs'), '--user-data-dir=' + outdir,
      '--disable-background-networking', '--disable-gpu', ...extra], {
      env, encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  }
});

// Short-lived test roots live under build/ and are never imported into an OS store.
function issueCertificates(openssl, cwd) {
  writeFileSync(join(cwd, 'openssl.cnf'), '[req]\ndistinguished_name = dn\n[dn]\n');
  const run = (...args) => execFileSync(openssl, args, {
    cwd, windowsHide: true, stdio: 'pipe', env: { ...process.env, OPENSSL_CONF: 'openssl.cnf' },
  });
  const read = name => readFileSync(join(cwd, name), 'utf8');
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'];
  run('req', '-x509', ...key, '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '1',
    '-subj', '/CN=Temporary test root', '-addext', 'basicConstraints=critical,CA:TRUE');
  function server(name, san, serial) {
    run('req', '-new', ...key, '-keyout', name + '.key', '-out', name + '.csr', '-subj', '/CN=' + name);
    writeFileSync(join(cwd, name + '.ext'), 'subjectAltName=' + san + '\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n');
    run('x509', '-req', '-in', name + '.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key',
      '-set_serial', serial, '-days', '1', '-extfile', name + '.ext', '-out', name + '.pem');
    return { cert: read(name + '.pem'), key: read(name + '.key') };
  }
  return { ca: read('ca.pem'), target: server('origin', 'DNS:origin.invalid', '2'), proxy: server('proxy', 'DNS:localhost', '3') };
}

async function listen(t, server) {
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  return server.address().port;
}

test('The native HTTP provider resolves each scoped route, honors manual bypass, and cancels pending routing', async t => {
  const entry = join(temporary(t), 'host.cjs');
  await build({
    entryPoints: ['tests/runtime/proxy-host.ts'], absWorkingDir: repo, outfile: entry,
    platform: 'node', format: 'cjs', bundle: true, packages: 'external',
  });
  const visited = [];
  function fixture(name) {
    return createServer((req, res) => {
      visited.push({ name, url: req.url });
      if (req.url === 'http://routing.invalid/redirect?initial=1')
        res.writeHead(302, { Location: '/final?redirected=2' }).end();
      else res.writeHead(200, { 'Content-Type': 'text/plain' }).end(name);
    });
  }
  const [local, first, second] = await Promise.all(['local', 'first', 'second'].map(name => listen(t, fixture(name))));
  const origin = 'http://127.0.0.1:' + local;
  const forkHost = config => fork(entry, ['--check-native', config.mode, origin], {
    execArgv: [], env: { ...process.env, HARNESS_PROXY: JSON.stringify(config) }, windowsHide: true,
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 10000,
  });
  const system = forkHost({ mode: 'system' });
  const lookups = [];
  const routes = ['PROXY 127.0.0.1:' + first, 'PROXY 127.0.0.1:' + second];
  let delayed;
  system.on('message', ({ proxyLookup, target }) => {
    lookups.push(target);
    switch (target) {
      case 'http://routing.invalid/delayed':
        delayed = proxyLookup;
        system.send({ cancelNativeRouting: true });
        break;
      case 'http://routing.invalid/after-cancel':
        system.send({ proxyRoute: delayed, route: routes[0] });
        system.send({ proxyRoute: proxyLookup, route: routes[0] });
        break;
      case 'http://routing.invalid/redirect':
        system.send({ proxyRoute: proxyLookup, route: routes[0] });
        break;
      case 'http://routing.invalid/final':
        system.send({ proxyRoute: proxyLookup, route: routes[1] });
        break;
      default:
        system.send({ proxyRoute: proxyLookup, route: 'SOCKS5 127.0.0.1:1; DIRECT' });
    }
  });
  const [status] = await once(system, 'close');
  assert.equal(status, 0);
  assert.deepEqual(lookups, ['/redirect', '/final', '/unsupported', '/delayed', '/after-cancel']
    .map(path => 'http://routing.invalid' + path));

  const manual = forkHost({ mode: 'manual', url: 'http://127.0.0.1:' + first, bypass: '127.0.0.1' });
  assert.equal((await once(manual, 'close'))[0], 0);
  assert.deepEqual(visited, [
    { name: 'first', url: 'http://routing.invalid/redirect?initial=1' },
    { name: 'second', url: 'http://routing.invalid/final?redirected=2' },
    { name: 'local', url: '/unscoped' },
    { name: 'first', url: 'http://routing.invalid/after-cancel' },
    { name: 'local', url: '/bypassed' },
    { name: 'first', url: 'http://routing.invalid/manual' },
  ]);
});

test('HTTP and HTTPS CONNECT preserve proxy authentication and validate private CA and target identity', async t => {
  const openssl = findOpenSSL();
  if (!openssl) return t.skip('OpenSSL CLI is required to generate temporary certificates.');
  const cwd = temporary(t);
  const credentials = issueCertificates(openssl, cwd);
  const entry = join(cwd, 'network.mjs');
  await build({
    stdin: { contents: "export * from './src/node/network/proxy.ts'; export * from './src/node/network/trust.ts';", resolveDir: repo },
    platform: 'node', format: 'esm', bundle: true, packages: 'external', outfile: entry,
  });
  const { applyApplicationProxy, trustSystemCertificates } = await import(pathToFileURL(entry));
  const original = getCACertificates('default');
  t.after(() => {
    applyApplicationProxy({ mode: 'direct', bypass: '', url: '' });
    setDefaultCACertificates(original);
  });
  const proxyAuth = 'Basic ' + Buffer.from('fixture:' + randomUUID()).toString('base64');
  const originAuth = 'Bearer ' + randomUUID();
  const requests = [];
  const targetPort = await listen(t, createSecureServer(credentials.target, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, body: Buffer.concat(chunks).toString(),
      authenticated: req.headers.authorization === originAuth, leaked: !!req.headers['proxy-authorization'] });
    res.end('trusted origin');
  }));
  const tunnels = [];
  const proxies = [createServer(), createSecureServer(credentials.proxy)];
  const ports = [];
  for (const server of proxies) {
    server.on('connect', (req, client, head) => {
      tunnels.push({ target: req.url, authenticated: req.headers['proxy-authorization'] === proxyAuth,
        leaked: !!req.headers.authorization });
      // This fixture can only reach its own loopback server.
      const upstream = connect(targetPort, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
      client.on('error', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      client.on('close', () => upstream.destroy());
      upstream.on('close', () => client.destroy());
    });
    ports.push(await listen(t, server));
  }
  const use = index => applyApplicationProxy({
    mode: 'manual', url: (index ? 'https://localhost:' : 'http://127.0.0.1:') + ports[index], bypass: '',
  }, undefined, proxyAuth);
  const post = async (host = 'origin.invalid') => {
    const response = await fetch('https://' + host + '/models', { method: 'POST', body: 'private request',
      headers: { Authorization: originAuth }, signal: globalThis.AbortSignal.timeout(5000) });
    return response.text();
  };
  for (const index of [0, 1]) {
    use(index);
    await assert.rejects(post(), error => /UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(error.cause?.code));
  }
  assert.equal(tunnels.length, 1); // The untrusted HTTPS proxy must not receive credentials or CONNECT.
  assert.equal(requests.length, 0);
  setDefaultCACertificates([...original, credentials.ca]);
  trustSystemCertificates();
  for (const index of [0, 1]) {
    use(index);
    assert.equal(await post(), 'trusted origin');
    await assert.rejects(post('mismatch.invalid'), error => error.cause?.code === 'ERR_TLS_CERT_ALTNAME_INVALID');
  }
  assert.equal(requests.length, 2);
  for (const request of requests)
    assert.deepEqual(request, { path: '/models', body: 'private request', authenticated: true, leaked: false });
  assert.equal(tunnels.length, 5);
  assert.ok(tunnels.every(entry => entry.authenticated && !entry.leaked && /^(?:mismatch|origin)\.invalid:443$/.test(entry.target)));
});
