import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { Context } from '@deepseek-ai/cordis';
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { build } from 'esbuild';
import { parse } from 'yaml';

const output = await build({
  stdin: {
    contents: [
      './src/host/plugins/profile.ts', './src/host/plugins/catalog.ts', './src/node/plugins/dsh-profile.ts',
      './src/node/plugins/mcp-profile.ts', './src/node/plugins/extension-profile.ts',
    ].map(path => 'export * from ' + JSON.stringify(path) + ';').join('\n'),
    resolveDir: resolve(import.meta.dirname, '../../..'),
  },
  write: false, bundle: true, platform: 'node', format: 'esm', packages: 'external',
});
const url = new URL('?extension-profile', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: output.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { mountPluginProfile, setCatalogEntryEnabled, readDesktopProfileEntries, readMcpEntries,
  installedExtensionModule, readExtensionProfile, writeExtensionProfile } = await import(url);
hook.deregister();

const extension = {
  id: 'offline-notes', name: 'notes', kind: 'plugin', enabled: true, description: 'Offline notes tools',
  source: 'package.json', bundle: 'plugin-35c4828d-e03b-4a76-a1e6-e4013aabe277', directory: true, version: '1.0.0',
  bundleComponents: [{ id: 'notes-tool', name: './index.mjs', enabled: true }],
};

async function write(filename, content, current) {
  assert.ok(current());
  await writeFileAtomic(filename, content, { mode: 0o600 });
}

test('offline extension imports are Loader rows that share the native patch with MCP and exclude credentials', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'extension-profile-'));
  const filename = join(scratch.path, 'cordis.patch.yml');
  writeFileSync(filename, `# Existing installed service
- insert:
    - id: search
      name: '@deepseek-ai/dsh-mcp-manager/server'
      config:
        serverName: search
        url: http://127.0.0.1:8123/mcp
`);
  const item = { ...extension, encrypted: 'ciphertext-must-not-leak', grant: 'grant-must-not-leak' };

  await writeExtensionProfile(filename, [item], write);

  const text = readFileSync(filename, 'utf8');
  assert.ok(text.startsWith('# Existing installed service\n'));
  assert.doesNotMatch(text, /must-not-leak/);
  const [service, installed] = parse(text).flatMap(row => row.insert ?? []);
  assert.equal(service.config.url, 'http://127.0.0.1:8123/mcp');
  assert.equal(installed.name, installedExtensionModule);
  assert.equal(installed.config.source, 'package.json');
  assert.deepEqual(JSON.parse(JSON.stringify(readExtensionProfile(filename))), [extension]);
});

test('editing a native offline extension respects its current Loader override and preserves concurrent additions', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'extension-profile-'));
  const filename = join(scratch.path, 'cordis.patch.yml');
  await writeExtensionProfile(filename, [extension], write);
  writeFileSync(filename, readFileSync(filename, 'utf8') + '- id: offline-notes\n  disabled: true\n');
  const before = readExtensionProfile(filename);
  assert.equal(before[0].enabled, false);
  const added = { ...extension, id: 'offline-archive', name: 'archive' };
  await writeExtensionProfile(filename, [...before, added], write);
  await writeExtensionProfile(filename, [{ ...before[0], enabled: true }], write, before);
  assert.deepEqual(readExtensionProfile(filename).map(({ name, enabled }) => [name, enabled]), [['notes', true], ['archive', true]]);

  await assert.rejects(writeExtensionProfile(filename, [{ ...before[0], version: '2.0.0' }], write, before),
    /DSH extension configuration changed/);
  const fresh = readExtensionProfile(filename);
  await writeExtensionProfile(filename, [fresh[1]], write, fresh);
  assert.deepEqual(readExtensionProfile(filename).map(({ name }) => name), ['archive']);
  assert.doesNotMatch(readFileSync(filename, 'utf8'), /offline-notes/);
});

test('profile reconciliation retains native MCP server rows while their desktop bridge owns activation', async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), 'delegated-mcp-profile-'));
  const directory = join(scratch.path, 'desktop');
  const installAnchor = resolve(import.meta.dirname, '../../../package.json');
  writeFileSync(join(scratch.path, 'cordis.patch.yml'), `
- id: dismissed
  disabled: true
- insert:
    - id: inherited
      name: '@deepseek-ai/dsh-mcp-manager/server'
      config:
        serverName: inherited
        transport: streamable-http
        url: https://mcp.example.test/tools
- insert:
    - id: group
      name: 'cordis:group'
      group: true
      config:
        - id: grouped
          name: '@deepseek-ai/dsh-mcp-manager/server'
          config:
            serverName: grouped
            transport: streamable-http
            url: https://mcp.example.test/groups
`);
  const ctx = new Context();
  try {
    const profile = await mountPluginProfile(ctx, {
      name: 'desktop', home: scratch.path, directory, installAnchor,
      delegateMcpServers: true,
      builtins: { sample: { apply(scope) { scope.provide('sampleActivated', true); } } },
      defaultEntries: [
        { id: 'recording', name: '@deepseek-ai/dsh-mcp-manager/server', config: { serverName: 'recording' } },
        { id: 'dismissed', name: '@deepseek-ai/dsh-mcp-manager/server', config: { serverName: 'dismissed' } },
        { id: 'sample', name: 'cordis:sample' },
      ],
    });
    const editor = ctx.configEditor;
    const entry = editor.entries().find(row => row.options.id === 'recording');
    assert.ok(entry);
    assert.equal(ctx.get('sampleActivated'), true);
    assert.equal(await setCatalogEntryEnabled(ctx, entry.id, false), false);
    const delegated = () => profile.delegatedMcpEntries().map(row => [row.id, row.config.serverName]).sort();
    assert.deepEqual(delegated(), [['grouped', 'grouped'], ['inherited', 'inherited'], ['recording', 'recording']]);
    assert.equal(readMcpEntries(readDesktopProfileEntries(directory, installAnchor))
      .find(row => row.id === delegated()[0][0])?.readOnly, true);

    await editor.editRow(entry, () => ({ serverName: 'renamed' }));

    assert.match(readFileSync(join(directory, 'cordis.patch.yml'), 'utf8'), /serverName: renamed/);
    assert.deepEqual(delegated(), [['grouped', 'grouped'], ['inherited', 'inherited'], ['recording', 'renamed']]);
  } finally {
    await ctx.fiber.dispose();
  }
});
