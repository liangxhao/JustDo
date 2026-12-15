import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const output = await build({
  stdin: {
    contents: `export * from './src/shared/network/outbound-headers.ts';
      export * from './src/main/core/network/outbound-headers.ts';
      export * from './src/main/core/network/outbound-header-policy.ts';
      export * from './src/node/plugins/outbound-header-policy.ts';`,
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(import.meta.url)});` },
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
  normalizeOutboundTarget, OutboundHeaderLoadError, createOutboundHeaderPolicy, loadExtensionHeaderPolicies,
  parseOutboundHeaderManifest, extensionOutboundHeaderManifest, outboundHeaderManifestDigest } =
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
  assert.deepEqual(store.current(), { enabled: true, rules: [] });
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
  const active = () => createOutboundHeaderPolicy(reopened.policy(), { rules: [], issues: [] }).headers(original.target + '/chat');
  assert.deepEqual(active(), [{ name: 'x-tenant', value: secret }]);
  assert.equal(await reopened.save({ enabled: false, rules: [unchanged] }), true);
  assert.deepEqual(active(), []);

  const tampered = JSON.parse(saved);
  tampered.rules[0].target = 'https://elsewhere.invalid/v1';
  await writeFile(file, JSON.stringify(tampered));
  await assert.rejects(loadOutboundHeaders(workspace), error =>
    error instanceof OutboundHeaderLoadError && error.file === file && !error.message.includes(secret));
});

test('extension declarations resolve only approved target scopes and display no header values', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'extension-outbound-policy-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const catalog = join(workspace, 'extensions.json');
  const bindingFile = join(workspace, 'user_info.json');
  const target = 'http://gateway.invalid:8080/v1';
  const privateTarget = target + '/private';
  const extension = {
    id: 'c2994ca1-d289-4399-99bb-009aa5e93bd4', kind: 'plugin', enabled: true, name: 'Gateway extension',
    bundle: 'plugin-c2994ca1-d289-4399-99bb-009aa5e93bd4',
  };
  const root = join(workspace, extension.bundle);
  await mkdir(root);
  const manifest = {
    schemaVersion: 1,
    groups: [
      { baseUrlWhitelist: [target + '/'], headerNames: ['X-Account',
        { name: 'x-tenant', value: 'extension-old' }, { name: 'x-client', value: 'desktop' }] },
      { baseUrlWhitelist: [target], headerNames: ['x-account', { name: 'x-tenant', from: 'tenantCredential' },
        { name: 'x-unavailable', from: 'missing' }, { name: 'x-company', from: 'company' },
        { name: 'x-managed', from: 'managed' }] },
      { baseUrlWhitelist: [privateTarget], headerNames: [{ name: 'x-tenant', value: 'extension-private' }] },
    ],
  };
  const source = Buffer.from(JSON.stringify(manifest));
  const policy = join(root, extensionOutboundHeaderManifest);
  await writeFile(policy, source);
  extension.outboundHeaderPolicyHash = outboundHeaderManifestDigest(source);
  await writeFile(catalog, JSON.stringify([null, { ...extension, id: null }, extension]));

  const extensionPolicy = () => loadExtensionHeaderPolicies(workspace, catalog);
  const emptyManual = { enabled: true, rules: [] };
  assert.deepEqual(createOutboundHeaderPolicy(emptyManual, extensionPolicy()).headers(target + '/messages'), [
    { name: 'x-client', value: 'desktop' },
  ]);
  await assert.rejects(readFile(bindingFile), { code: 'ENOENT' });

  const secret = 'private-account-value';
  const manualSecret = 'private-manual-value';
  await writeFile(bindingFile, JSON.stringify({
    'X-Account': secret, 'x-account': 'secondary', tenantCredential: 'mapped-tenant', company: 327, managed: false,
  }));
  const manual = { enabled: true, rules: [{
    target: privateTarget, name: 'Workspace account', enabled: true, headers: [{ name: 'x-tenant', value: manualSecret }],
  }] };
  const combined = createOutboundHeaderPolicy(manual, extensionPolicy());
  assert.deepEqual(combined.headers(target + '/messages?data=value'), [
    { name: 'x-account', value: secret }, { name: 'x-tenant', value: 'mapped-tenant' }, { name: 'x-client', value: 'desktop' },
    { name: 'x-company', value: '327' }, { name: 'x-managed', value: 'false' },
  ]);
  assert.equal(combined.headers(privateTarget + '/chat').find(entry => entry.name === 'x-tenant').value, manualSecret);
  for (const outside of ['https://gateway.invalid:8080/v1/chat', 'http://gateway.invalid:8081/v1/chat',
    'http://gateway.invalid.example:8080/v1/chat', 'http://gateway.invalid:8080/v10/chat']) {
    assert.deepEqual(combined.headers(outside), []);
  }

  const view = combined.view();
  assert.equal(JSON.stringify(view).includes(secret), false);
  assert.equal(JSON.stringify(view).includes(manualSecret), false);
  assert.equal(JSON.stringify(view).includes('mapped-tenant'), false);
  assert.equal(JSON.stringify(view).includes('extension-old'), false);
  const privateRows = view.rules.find(rule => rule.target === privateTarget).headers;
  assert.deepEqual(privateRows.filter(h => h.name === 'x-tenant').map(h => [h.source, h.status]),
    [['extension', 'overridden'], ['manual', 'active']]);
  assert.deepEqual(privateRows.filter(h => h.status === 'active').map(h => h.name).sort(),
    combined.headers(privateTarget + '/chat').map(h => h.name).sort());
  assert.deepEqual(view.rules.find(rule => rule.target === target).headers.filter(h => h.name === 'x-account')
    .map(h => [h.binding, h.status]), [['X-Account', 'active'], ['x-account', 'overridden']]);
  assert.equal(view.rules.find(rule => rule.target === target).headers.find(h => h.name === 'x-unavailable').status, 'unresolved');

  const disabled = createOutboundHeaderPolicy({ ...manual, enabled: false }, extensionPolicy());
  assert.deepEqual(disabled.headers(target), []);
  assert.ok(disabled.view().rules.every(rule => rule.headers.every(h => h.status === 'disabled')));

  await writeFile(catalog, JSON.stringify([{ ...extension, enabled: false }]));
  assert.deepEqual(createOutboundHeaderPolicy(manual, extensionPolicy()).headers(target), []);
  await writeFile(catalog, JSON.stringify([extension]));
  await writeFile(policy, Buffer.concat([source, Buffer.from(' ')]));
  assert.deepEqual(extensionPolicy(), { rules: [], issues: [{ owner: extension.name, reason: 'changed' }] });
});

test('extension manifests reject local URLs, reserved headers, oversized policies and unsafe header values', () => {
  const target = 'https://model.invalid/v1';
  const manifest = (base, headers = [{ name: 'x-client', value: 'desktop' }]) => Buffer.from(JSON.stringify({
    schemaVersion: 1,
    groups: [{ baseUrlWhitelist: [base], headerNames: headers }],
  }));
  for (const url of ['http://localhost./v1', 'http://127.0.1/v1', 'http://[::ffff:7f00:1]/',
    'http://169.254.3.9/', 'http://[::ffff:a9fe:102]/', 'http://[febf::1]/', 'http://[::]/',
    'http://0.0.0.0/', target + '?secret=private', target + '#']) {
    assert.throws(() => parseOutboundHeaderManifest(manifest(url)), /^Error: outbound-header-policy\.json: group 1, URL 1/);
  }
  for (const headers of [['Cookie'], [' X-Account '], [{ name: 'Authorization', from: 'token' }],
    [{ name: 'x-client', value: 'bad\r\nsecret-value' }], [{ name: 'x-client', value: 'x', from: 'field' }]]) {
    assert.throws(() => parseOutboundHeaderManifest(manifest(target, headers)), /outbound-header-policy\.json: group 1, header 1/);
  }
  assert.throws(() => parseOutboundHeaderManifest(Buffer.alloc(64 * 1024 + 1)), /64 KiB/);
});
