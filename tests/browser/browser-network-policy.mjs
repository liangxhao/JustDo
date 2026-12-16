import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({
  absWorkingDir: resolve(import.meta.dirname, '../..'),
  entryPoints: ['src/main/browser/browser-network-policy.ts'],
  platform: 'node',
  format: 'esm',
  bundle: true,
  write: false,
});
const { browserNetworkPolicy, embeddedBrowserAddress } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
);

test('reject metadata hostnames and canonical IPv4 and IPv6 forms before navigation', async () => {
  const resolve = () => assert.fail('Literal and non-network addresses should not perform DNS or proxy lookups.');
  const allowed = browserNetworkPolicy({ resolveHost: resolve, resolveProxy: resolve });
  for (const endpoint of [
    'https://METADATA.GOOGLE.INTERNAL./', 'http://169.254.169.254/', 'http://0xa9fea9fe/',
    'http://100.100.100.200/', 'https://[::ffff:100.100.100.200]/', 'https://[fd00:ec2:0:0:0:0:0:254]/',
    'https://[fe80::1]/',
  ]) {
    assert.equal(embeddedBrowserAddress(endpoint), undefined);
    assert.equal(await allowed(endpoint), false);
  }
  assert.equal(await allowed('wss://metadata.azure.internal/'), false);
  assert.equal(await allowed('http://127.0.0.1:18080/'), true);
  assert.equal(await allowed('https://[::1]/'), true);
  assert.equal(await allowed('chrome-extension://fixture/index.html'), true);
});

test('reject every mixed metadata DNS answer and coalesce only active browser lookups', async () => {
  let queries = 0;
  const first = Promise.withResolvers();
  const profile = {
    resolveHost() {
      if (++queries === 1) return first.promise;
      return Promise.resolve({ endpoints: [{ address: '127.0.0.1', family: 'ipv4' }] });
    },
    resolveProxy() { return assert.fail('Resolved DNS answers must be checked before proxy consideration.'); },
  };
  const allowed = browserNetworkPolicy(profile);
  const page = allowed('https://site.example/');
  const asset = allowed('wss://site.example/stream');
  assert.equal(queries, 1);
  first.resolve({ endpoints: [{ address: '192.0.2.7', family: 'ipv4' }, { address: '::ffff:a9fe:1', family: 'ipv6' }] });
  assert.deepEqual(await Promise.all([page, asset]), [false, false]);
  assert.equal(await allowed('https://site.example/retry'), true);
  assert.equal(queries, 2);
});

test('unresolved hosts remain available through the active browser proxy only', async () => {
  const checked = [];
  const allowed = browserNetworkPolicy({
    resolveHost: async () => { throw new Error('Only the configured proxy resolves this host.'); },
    async resolveProxy(url) {
      checked.push(url);
      return url.endsWith('/proxy') ? 'PROXY 127.0.0.1:8080; DIRECT' : 'DIRECT';
    },
  });
  assert.equal(await allowed('https://proxy-only.example/proxy'), true);
  assert.equal(await allowed('https://proxy-only.example/bypass'), false);
  assert.equal(await allowed('https://metadata.azure.internal/proxy'), false);
  assert.deepEqual(checked, ['https://proxy-only.example/proxy', 'https://proxy-only.example/bypass']);
});
