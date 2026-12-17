import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { Config as NativeServerConfig } from '@deepseek-ai/dsh-mcp-manager/server';
import { build } from 'esbuild';
import { parse } from 'yaml';

const output = await build({
  stdin: {
    contents: "export * from './src/node/plugins/mcp-profile.ts';export * from './src/main/storage/replace-file.ts';" +
      "export * from './src/main/plugins/mcp/mcp-credentials.ts';export * from './src/node/plugins/dsh-profile.ts';",
    resolveDir: join(import.meta.dirname, '../../..'),
  },
  write: false, bundle: true, platform: 'node', format: 'esm', packages: 'external',
});
const url = new URL('?mcp-profile', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: output.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { McpCredentials, readDesktopProfileEntries, readDesktopProfileInventory, readMcpEntries, readRuntimeMcpEntries,
  readMcpProfile, writeMcpProfile,
  mcpProfileFilename, writeDocument } = await import(url);
hook.deregister();

test('MCP endpoints are saved as native server rows and secrets stay out of the profile', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'mcp-profile-'));
  const filename = mcpProfileFilename(scratch.path);
  writeFileSync(filename, '# Desktop composition\n- id: task-checklist\n  disabled: true\n');
  const encrypted = 'local-ciphertext';
  const saved = id => id === 'docs-mcp' ? { encrypted } : undefined;
  await writeMcpProfile(filename, [
    { id: 'docs-mcp', kind: 'mcp', name: 'docs', source: 'https://mcp.example.test/tools', enabled: true, auth: 'Bearer', encrypted },
  ], writeDocument, saved);

  const document = readFileSync(filename, 'utf8');
  assert.ok(document.startsWith('# Desktop composition\n- id: task-checklist\n  disabled: true\n'));
  assert.ok(!document.includes(encrypted));
  const [entry] = parse(document)[1].insert;
  assert.equal(entry.name, '@deepseek-ai/dsh-mcp-manager/server');
  assert.equal(NativeServerConfig(entry.config).serverName, 'docs');
  assert.match(entry.config.headers.Authorization, /^Bearer \$\{credential:MCP_[a-f0-9]+\}$/);
  assert.deepEqual(readMcpProfile(filename, saved).map(({ id, auth, source, encrypted: protectedValue }) =>
    ({ id, auth, source, protectedValue })), [{
    id: 'docs-mcp', auth: 'Bearer', source: 'https://mcp.example.test/tools', protectedValue: encrypted,
  }]);
});

test('the native profile controls activation while edits preserve other server settings', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'mcp-profile-'));
  const filename = mcpProfileFilename(scratch.path);
  writeFileSync(filename, `- insert:
    - id: native-demo
      name: '@deepseek-ai/dsh-mcp-manager/server'
      config:
        serverName: docs
        transport: streamable-http
        url: https://mcp.example.test/tools
        toolLoading: on-demand
        headers:
          X-Profile: literal
- id: native-demo
  disabled: true
`);
  const [pending] = readMcpProfile(filename);
  assert.equal(pending.enabled, false);

  await writeMcpProfile(filename, [{ ...pending, enabled: true }], writeDocument);

  const [live] = readMcpProfile(filename);
  assert.equal(live.enabled, true);
  const document = parse(readFileSync(filename, 'utf8'));
  assert.equal(document.length, 1);
  assert.equal(document[0].insert[0].config.toolLoading, 'on-demand');
  assert.equal(document[0].insert[0].config.headers['X-Profile'], 'literal');
});

test('OAuth uses the native credential key and restores protected grant metadata', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'mcp-profile-'));
  const filename = mcpProfileFilename(scratch.path);
  const oauth = { issuer: 'https://identity.example.test/', port: 54321, clientId: 'native-client', scopes: 'read' };
  const credential = { oauth: { issuer: oauth.issuer, port: oauth.port }, grant: 'opaque-grant', revocable: true };
  await writeMcpProfile(filename, [
    { id: '8-starts-with-a-digit', kind: 'mcp', name: 'docs', source: 'https://mcp.example.test/tools', enabled: true, auth: 'OAuth', oauth },
  ], writeDocument, () => credential);

  const document = readFileSync(filename, 'utf8');
  assert.ok(!document.includes(oauth.issuer));
  assert.ok(!document.includes(credential.grant));
  const native = NativeServerConfig(parse(document)[0].insert[0].config);
  assert.match(native.oauth.credentialKey, /^mcp-client\/connection-[a-f0-9]+$/);
  const [record] = readMcpProfile(filename, () => credential);
  assert.deepEqual(record.oauth, oauth);
  assert.equal(record.grant, credential.grant);
});

test('a pending desktop edit preserves additions and refuses a changed native target', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'mcp-profile-'));
  const filename = mcpProfileFilename(scratch.path);
  const old = { id: 'docs', kind: 'mcp', name: 'docs', source: 'https://mcp.example.test/tools', enabled: true };
  const other = { id: 'second', kind: 'mcp', name: 'other', source: 'https://other.example.test/mcp', enabled: true };
  await writeMcpProfile(filename, [old], writeDocument);
  const expected = readMcpProfile(filename);
  await writeMcpProfile(filename, [old, other], writeDocument);
  await writeMcpProfile(filename, [{ ...old, enabled: false }], writeDocument, undefined, expected);
  assert.deepEqual(readMcpProfile(filename).map(({ id, enabled }) => ({ id, enabled })), [
    { id: 'docs', enabled: false }, { id: 'second', enabled: true },
  ]);

  await assert.rejects(writeMcpProfile(filename, [{ ...old, name: 'renamed' }], writeDocument, undefined, expected),
    /DSH MCP configuration changed/);
  assert.equal(readMcpProfile(filename)[0].name, 'docs');

  const pending = readMcpProfile(filename);
  const content = parse(readFileSync(filename, 'utf8'));
  content[0].insert[0].config.headers = { 'X-Profile': 'added-while-editing' };
  writeFileSync(filename, JSON.stringify(content));
  await assert.rejects(writeMcpProfile(filename, [{ ...pending[0], source: 'https://mcp.example.test/new-endpoint' }],
    writeDocument, undefined, pending), /DSH MCP configuration changed/);
  assert.equal(readMcpProfile(filename)[0].readOnly, true);
  assert.match(readFileSync(filename, 'utf8'), /added-while-editing/);
});

test('a native MCP row selects only its published credential after a failed rotation', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'mcp-profile-'));
  const filename = mcpProfileFilename(scratch.path);
  const store = new McpCredentials(scratch.path, {
    encrypt: value => Buffer.from(value).toString('base64'),
    decrypt: value => Buffer.from(value, 'base64').toString('utf8'),
  });
  const entry = { id: 'docs', kind: 'mcp', name: 'docs', source: 'https://mcp.example.test/tools', enabled: true, auth: 'Bearer' };
  const active = await store.prepare(entry.id, { encrypted: 'first' });
  const resolveCredential = (id, reference) => store.read(id, reference);
  await writeMcpProfile(filename, [entry], writeDocument, (id, ref) => ref ? resolveCredential(id, ref) : active);
  const expected = readMcpProfile(filename, resolveCredential);
  assert.equal(expected[0].encrypted, 'first');
  const replacement = await store.prepare(entry.id, { encrypted: 'rotated' });
  const resolveOrPrepare = (id, ref) => ref ? resolveCredential(id, ref) : replacement;

  await assert.rejects(writeMcpProfile(filename, [entry], async () => { throw new Error('refused'); }, resolveOrPrepare, expected), /refused/);
  assert.equal(readMcpProfile(filename, resolveCredential)[0].encrypted, 'first');
  await writeMcpProfile(filename, [entry], writeDocument, resolveOrPrepare, expected);

  assert.equal(readMcpProfile(filename, resolveCredential)[0].encrypted, 'rotated');
  assert.equal(readMcpProfile(filename, (_id, ref) => ref === active.reference ? active : undefined)[0].encrypted, undefined);
  assert.equal(store.read('different', replacement.reference), undefined);
  await assert.rejects(writeMcpProfile(filename, [{ ...entry, enabled: false }], writeDocument,
    (id, ref) => ref ? resolveCredential(id, ref) : active, expected), /DSH MCP configuration changed/);
  assert.equal(readMcpProfile(filename, resolveCredential)[0].encrypted, 'rotated');
});

test('MCP inventory applies the same Harness home override before and after profile initialization', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'mcp-profile-'));
  const directory = join(scratch.path, 'desktop-profile');
  mkdirSync(directory);
  const installAnchor = join(scratch.path, 'package.json');
  writeFileSync(installAnchor, '{}');
  const model = { id: 'docs', kind: 'mcp', name: 'docs', source: 'https://mcp.example.test/tools', enabled: true };
  await writeMcpProfile(mcpProfileFilename(directory), [model], writeDocument);
  assert.deepEqual([...readDesktopProfileInventory(directory, installAnchor).writable], ['docs']);
  writeFileSync(mcpProfileFilename(scratch.path), '- id: docs\n  disabled: false\n');
  assert.equal(readDesktopProfileInventory(directory, installAnchor).writable.has('docs'), false);
  writeFileSync(mcpProfileFilename(scratch.path), '- id: docs\n  disabled: true\n');

  assert.equal(readMcpEntries(readDesktopProfileEntries(directory, installAnchor))[0].enabled, false);
  writeFileSync(join(directory, 'package.json'), '{}');
  assert.equal(readMcpEntries(readDesktopProfileEntries(directory, installAnchor))[0].enabled, false);
});

test('one unsupported MCP row leaves other native servers available', () => {
  const name = '@deepseek-ai/dsh-mcp-manager/server';
  const invalid = [];
  const entries = readMcpEntries([
    { id: 'broken', name, config: { serverName: 'broken', transport: 'stdio', command: 'unknown-command' } },
    { id: 'docs', name, config: { serverName: 'docs', transport: 'streamable-http', url: 'https://mcp.example.test/tools' } },
  ], undefined, id => invalid.push(id));

  assert.deepEqual(invalid, ['broken']);
  assert.deepEqual(entries.map(entry => entry.id), ['docs']);
});

test('foreign credential expressions and unsafe native headers fail before connection', () => {
  const name = '@deepseek-ai/dsh-mcp-manager/server';
  const candidate = (id, settings) => ({ id, name, config: {
    serverName: id, transport: 'streamable-http', url: 'https://mcp.example.test/tools', ...settings,
  } });
  const rows = [
    candidate('external', { headers: { Authorization: 'Bearer ${credential:EXTERNAL_MCP_TOKEN}' } }),
    candidate('unsafe', { headers: { 'Content-Length': '0' } }),
    candidate('oauth', { oauth: { credentialKey: 'other-runtime', clientId: 'client' } }),
    candidate('ready', { headers: { 'X-Profile': 'literal' } }),
  ];
  const invalid = [];
  assert.deepEqual(readRuntimeMcpEntries(rows, undefined, id => invalid.push(id)).map(entry => entry.id), ['ready']);
  assert.deepEqual(invalid, ['external', 'unsafe', 'oauth']);
});

test('malformed profile errors exclude source lines from Main and desktop management', () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'mcp-profile-'));
  const filename = mcpProfileFilename(scratch.path);
  writeFileSync(filename, '- insert: [Authorization: private-fixture, ] unexpected\n');
  for (const read of [() => readDesktopProfileInventory(scratch.path, filename), () => readMcpProfile(filename)]) {
    assert.throws(read, error => /Harness plugin profile/.test(error.message) && !error.message.includes('private-fixture'));
  }
});
