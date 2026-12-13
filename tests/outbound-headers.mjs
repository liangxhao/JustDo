import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const output = await build({
  stdin: {
    contents: "export * from './src/outbound-headers.ts'; export * from './src/main/outbound-headers.ts';",
    resolveDir: dirname(import.meta.dirname),
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
  plugins: [{ name: 'secure-storage', setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
    builder.onLoad({ filter: /./, namespace: 'test' }, () => ({ contents: `
      import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
      const key = randomBytes(32);
      export const safeStorage = {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'test',
        encryptString(value) {
          const iv = randomBytes(12);
          const cipher = createCipheriv('aes-256-gcm', key, iv);
          const data = Buffer.concat([cipher.update(value), cipher.final()]);
          return Buffer.concat([iv, cipher.getAuthTag(), data]);
        },
        decryptString(value) {
          const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
          decipher.setAuthTag(value.subarray(12, 28));
          return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString();
        },
      };`,
    }));
  } }],
});

const { loadOutboundHeaders, matchOutboundHeaders, normalizeOutboundHeaderName, normalizeOutboundHeaderValue,
  normalizeOutboundTarget, OutboundHeaderLoadError } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));

test('rules match the selected origin and whole pathname segments only', () => {
  const rules = [
    { target: normalizeOutboundTarget('https://PROXY.invalid:443/'), headers: [{ name: 'x-tenant', value: 'default' }] },
    { target: normalizeOutboundTarget('https://proxy.invalid/llm//'), headers: [{ name: 'x-tenant', value: 'specific' }] },
  ];
  assert.deepEqual(matchOutboundHeaders(rules, new URL('https://proxy.invalid/llm/chat?data=private')),
    [{ name: 'x-tenant', value: 'specific' }]);
  assert.deepEqual(matchOutboundHeaders(rules, 'https://proxy.invalid/llms'), [{ name: 'x-tenant', value: 'default' }]);
  const projected = [{ ...rules[1], target: 'https://proxy.invalid/llm/%c3%a9/chat' }];
  assert.deepEqual(matchOutboundHeaders(projected, 'https://proxy.invalid/llm/%C3%A9/chat'), rules[1].headers);
  for (const target of ['http://proxy.invalid/llm/chat', 'https://proxy.invalid:8443/llm/chat',
    'https://proxy.invalid.example/llm/chat', 'https://proxy.invalid/llm/%2foutside',
    'https://proxy.invalid/llm/%252foutside', 'https://proxy.invalid/llm/%2e%2E/outside',
    'https://proxy.invalid/llm/../outside', 'https://proxy.invalid/llm/..%3bfoo/outside',
    'https://proxy.invalid/llm/..;foo/outside', 'https://user@proxy.invalid/llm/chat']) {
    assert.deepEqual(matchOutboundHeaders(rules, target), []);
  }
  assert.equal(normalizeOutboundTarget('http://127.0.0.1:12000/v1/'), 'http://127.0.0.1:12000/v1');
  for (const target of ['https://proxy.invalid/llm?', 'https://proxy.invalid/llm#',
    'https://@proxy.invalid/', 'https://proxy.invalid\\llm', 'https://proxy.invalid/llm/%5c',
    'https://proxy.invalid/llm//chat', 'file:///tmp']) {
    assert.equal(normalizeOutboundTarget(target), undefined);
  }
  for (const name of ['Authorization', 'Cookie', 'Content-Length', 'Proxy-Authorization', 'X-Forwarded-For',
    'Mcp-Session-Id', 'MCP-Protocol-Version', 'Last-Event-ID']) {
    assert.equal(normalizeOutboundHeaderName(name), undefined);
  }
  assert.equal(normalizeOutboundHeaderValue('test\r\nX-Injected: true'), undefined);
});

test('outbound header values persist encrypted and can only be retained on the same rule target and header', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'outbound-headers-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const file = join(workspace, 'outbound-headers.json');
  const store = await loadOutboundHeaders(workspace);
  const secret = 'private-value-from-settings';
  const original = {
    name: 'Model gateway', target: 'https://api.internal.invalid/v1', enabled: true,
    headers: [{ name: 'X-Tenant', value: secret }],
  };
  assert.deepEqual(store.current(), { enabled: false, rules: [] });
  assert.equal(await store.save({ enabled: true, rules: [original] }), true);
  const { id } = store.current().rules[0];
  assert.deepEqual(store.current(), { enabled: true,
    rules: [{ id, name: original.name, target: original.target, enabled: true, headerNames: ['x-tenant'] }] });
  const saved = await readFile(file, 'utf8');
  assert.equal(saved.includes(secret), false);
  const reopened = await loadOutboundHeaders(workspace);
  const unchanged = { ...original, id, headers: [{ name: ' X-TENANT ' }] };
  assert.equal(await reopened.save({ enabled: true, rules: [{ ...unchanged, target: original.target + '/' }] }), false);

  for (const patch of [{ target: 'https://elsewhere.invalid/v1' }, { target: original.target + '/chat' },
    { headers: [{ name: 'X-Other' }] }, { id: undefined }]) {
    await assert.rejects(reopened.save({ enabled: true, rules: [{ ...unchanged, ...patch }] }), /new outbound header value/i);
    assert.equal(await readFile(file, 'utf8'), saved);
  }
  assert.deepEqual(matchOutboundHeaders(reopened.rules(), original.target + '/chat'), [{ name: 'x-tenant', value: secret }]);
  assert.equal(await reopened.save({ enabled: false, rules: [unchanged] }), true);
  assert.deepEqual(reopened.rules(), []);

  const tampered = JSON.parse(saved);
  tampered.rules[0].target = 'https://elsewhere.invalid/v1';
  await writeFile(file, JSON.stringify(tampered));
  await assert.rejects(loadOutboundHeaders(workspace), error =>
    error instanceof OutboundHeaderLoadError && error.file === file && !error.message.includes(secret));
});
