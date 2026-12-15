import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { build } from 'esbuild';

const output = await build({
  stdin: {
    contents: "export * from './src/shared/network/proxy.ts'; export * from './src/node/network/proxy.ts'; export * from './src/node/network/trust.ts';",
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
  plugins: [{ name: 'installed', setup(builder) {
    builder.onResolve({ filter: /^undici$/ }, () => ({ path: import.meta.resolve('undici'), external: true }));
  } }],
});
const { normalizeProxy, applyApplicationProxy, proxyTarget, trustSystemCertificates } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));

test('proxy settings accept one HTTP(S) endpoint and literal, comma-separated hosts', () => {
  const manual = (url, bypass = '') => normalizeProxy('browser', { mode: 'manual', url, bypass });
  assert.deepEqual(manual('https://PROXY:443/', 'localhost, *.LAN, [::1]'),
    { mode: 'manual', url: 'https://proxy', bypass: 'localhost,*.lan,[::1]' });
  for (const url of ['socks://local', 'http://user@proxy', 'http://proxy%3bother', 'http://proxy:0',
    'http://proxy;other', 'http://proxy/pac', 'http://proxy?query'])
    assert.throws(() => manual(url));
  for (const rule of ['*', 'example.invalid;other', '10.0.0.0/8', '<local>', 'a.*'])
    assert.throws(() => manual('https://proxy', rule));
});

test('PAC requests preserve only HTTP paths and never include credentials, search or fragments', () => {
  assert.equal(proxyTarget(new URL('http://user:private@internal.invalid:8080/path/%23tag?q=private#fragment')),
    'http://internal.invalid:8080/path/%23tag');
  assert.equal(proxyTarget(new URL('https://user:private@internal.invalid:8443/private?q=private#fragment')),
    'https://internal.invalid:8443/');
  assert.throws(() => proxyTarget(new URL('file:///local')));
});

test('manual bypass and system routing do not follow redirects or retry directly on failure', async t => {
  const hits = [];
  const authenticated = [];
  const token = 'Basic ' + Buffer.from('test:local').toString('base64');
  const local = createServer((req, res) => {
    hits.push(req.url);
    authenticated.push(req.headers['proxy-authorization'] === token);
    if (req.url.endsWith('/redirect')) res.writeHead(307, { Location: '/secret' });
    res.end(req.url.startsWith('http:') ? 'proxy' : 'direct');
  });
  local.listen(0, '127.0.0.1');
  await once(local, 'listening');
  const endpoint = 'http://127.0.0.1:' + local.address().port;
  const direct = normalizeProxy('application', { mode: 'direct' });
  t.after(() => {
    applyApplicationProxy(direct);
    local.close();
    local.closeAllConnections();
  });
  const request = async url => (await fetch(url)).text();
  const manual = bypass => applyApplicationProxy(normalizeProxy('application', { mode: 'manual', url: endpoint, bypass }), undefined, token);
  manual('127.0.0.1, *.internal.invalid');
  assert.equal(await request(endpoint + '/direct'), 'direct');
  assert.equal(await request('http://external.invalid/proxy'), 'proxy');
  manual('');
  assert.equal(await request(endpoint + '/proxy'), 'proxy');
  await assert.rejects(request(endpoint + '/redirect'));
  assert.equal(hits.length, 4);

  const system = normalizeProxy('application', { mode: 'system' });
  const routes = ['SOCKS5 localhost:1; PROXY ' + new URL(endpoint).host, 'DIRECT', 'SOCKS5 localhost:1; DIRECT'];
  const targets = [];
  applyApplicationProxy(system, async target => {
    targets.push(target);
    return routes.shift();
  });
  assert.equal(await request(endpoint + '/path?query'), 'proxy');
  assert.equal(await request(endpoint + '/path'), 'direct');
  await assert.rejects(request(endpoint + '/unavailable'), /Unsupported system proxy/);
  assert.deepEqual(targets, ['/path', '/path', '/unavailable'].map(path => endpoint + path));
  assert.equal(hits.length, 6);
  assert.deepEqual(authenticated, [false, true, true, true, false, false]);
});

test('a PAC proxy dropping an accepted POST never replays it on a backup or direct route', async t => {
  const delivered = [];
  const start = async first => {
    const server = createServer((req, res) => {
      req.on('end', () => {
        delivered.push(req.url);
        if (first) res.destroy();
        else res.end();
      });
      req.resume();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    return '127.0.0.1:' + server.address().port;
  };
  const primary = await start(true);
  const backup = await start(false);
  const url = 'http://' + backup + '/tool';
  applyApplicationProxy(normalizeProxy('application', { mode: 'system' }),
    async () => 'PROXY ' + primary + '; PROXY ' + backup + '; DIRECT');
  t.after(() => applyApplicationProxy(normalizeProxy('application', { mode: 'direct' })));
  await assert.rejects(fetch(url, { method: 'POST', body: 'once', signal: globalThis.AbortSignal.timeout(5000) }));
  assert.deepEqual(delivered, [url]);
});

test('cancelling during system proxy resolution rejects before dispatch', async t => {
  t.after(() => applyApplicationProxy(normalizeProxy('application', { mode: 'direct' })));
  const controller = new globalThis.AbortController();
  let complete;
  applyApplicationProxy(normalizeProxy('application', { mode: 'system' }), () =>
    new Promise(resolve => { complete = resolve; }));
  const request = fetch(new globalThis.Request('http://never-resolved.invalid', { signal: controller.signal }));
  controller.abort();
  try {
    await assert.rejects(Promise.race([request, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Cancellation timed out')), 200);
      timer.unref();
    })]), { name: 'AbortError' });
  } finally {
    complete('DIRECT');
  }
});

test('Windows system roots augment the existing Node certificate trust', { skip: process.platform !== 'win32' }, () => {
  const original = getCACertificates('default');
  const fingerprint = pem => new X509Certificate(pem).fingerprint256;
  try {
    trustSystemCertificates();
    const trusted = new Set(getCACertificates('default').map(fingerprint));
    for (const pem of [...original, ...getCACertificates('system')]) assert.ok(trusted.has(fingerprint(pem)));
  } finally {
    setDefaultCACertificates(original);
  }
});
