import assert from 'node:assert/strict';
import { mkdtempDisposableSync, mkdirSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

import { readExtensionConfigurationManifest } from '../../../src/node/plugins/bundle.ts';

const output = await build({
  entryPoints: ['../../../src/node/plugins/extension-configuration.ts'],
  absWorkingDir: import.meta.dirname, write: false, bundle: true, platform: 'node', format: 'esm',
});
const url = new URL('?extension-configuration', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: output.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { extensionConfigurationFields, extensionConfigurationForMount, updateExtensionConfiguration } = await import(url);
hook.deregister();

test('unreadable optional configuration metadata leaves the installed directory usable', () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'extension-configuration-'));
  const bundle = 'plugin-00000000-0000-0000-0000-000000000001';
  const folder = join(root.path, bundle);
  mkdirSync(folder);
  writeFileSync(join(folder, 'package.json'), '{');
  assert.equal(readExtensionConfigurationManifest(root.path, { kind: 'plugin', directory: true, source: 'index.mjs', bundle }), undefined);
});

test('the installed manifest projects only an explicitly editable primitive configuration', () => {
  const manifest = {
    configSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', default: 'Notes' },
        unknown: { type: 'string', default: 'unpublished-value' },
        providers: {
          type: 'object',
          properties: {
            enabled: { type: 'boolean', default: true },
            modes: { type: 'integer', enum: [0, 2, 4], minimum: 0, maximum: 4 },
            token: { type: 'string', default: 'unpublished-token' },
            account: { type: 'object', properties: { credentialId: { type: 'string', default: 'unpublished-id' } } },
          },
        },
        ready: { type: 'boolean', readOnly: true, default: true },
        private: { type: 'string', writeOnly: true, default: 'unpublished-secret' },
        password: { type: 'string', format: 'password', default: 'unpublished-password' },
        permissions: { type: 'string', default: 'unpublished-permissions' },
        locked: { type: 'object', properties: { child: { type: 'string', default: 'unpublished-locked' } } },
        dynamic: { type: 'string', pattern: '^x$', default: 'x' },
      },
    },
    uiHints: {
      label: { configurable: true, label: 'Label', help: 'Name in the sidebar' },
      'providers.enabled': { configurable: true }, 'providers.modes': { configurable: true },
      'providers.token': { configurable: true }, 'providers.account.credentialId': { configurable: true },
      ready: { configurable: true }, private: { configurable: true }, password: { configurable: true },
      permissions: { configurable: true }, dynamic: { configurable: true },
      locked: { sensitive: true }, 'locked.child': { configurable: true },
      '__proto__.label': { configurable: true }, 'constructor.prototype.label': { configurable: true },
      unknown: { label: 'Display only' },
    },
    configContracts: {
      secretInputs: { paths: [{ path: 'providers.token' }, { path: 'providers.*.credentialId' }] },
      dangerousFlags: [{ path: 'permissions' }],
    },
  };
  const previous = {
    label: 'My notes',
    providers: { enabled: false, modes: 2, token: 'unpublished-saved-token' },
  };
  assert.deepEqual(extensionConfigurationFields(manifest, previous), [
    { path: 'label', label: 'Label', help: 'Name in the sidebar', type: 'string', value: 'My notes', defaultValue: 'Notes', maxLength: 4096 },
    { path: 'providers.enabled', label: 'providers.enabled', type: 'boolean', value: false, defaultValue: true },
    { path: 'providers.modes', label: 'providers.modes', type: 'integer', value: 2, choices: [0, 2, 4], minimum: 0, maximum: 4 },
  ]);
  assert.deepEqual(extensionConfigurationForMount(manifest, previous), {
    label: 'My notes', providers: { enabled: false, modes: 2 },
  });
  assert.deepEqual(extensionConfigurationForMount(undefined, previous), {});
});

test('generic configuration bounds apply to both the visible form and submitted values', () => {
  const options = Object.fromEntries(Array.from({ length: 128 }, (_, index) => ['option' + index, { type: 'boolean' }]));
  const manifest = {
    configSchema: { properties: {
      oversizedMenu: { type: 'integer', enum: Array.from({ length: 65 }, (_, index) => index) },
      plain: { type: 'string', default: 'safe' },
      ...options,
    } },
    uiHints: {
      oversizedMenu: { configurable: true },
      plain: { configurable: true, label: 'a'.repeat(130), help: 'b'.repeat(520) },
      ...Object.fromEntries(Object.keys(options).map(key => [key, { configurable: true }])),
    },
  };
  const fields = extensionConfigurationFields(manifest);
  assert.equal(fields.length, 128);
  assert.deepEqual(fields[0], {
    path: 'plain', label: 'a'.repeat(128), help: 'b'.repeat(512), type: 'string', defaultValue: 'safe', maxLength: 4096,
  });
  assert.equal(fields.at(-1).path, 'option126');
  assert.deepEqual(extensionConfigurationForMount(manifest, { option127: true }), { plain: 'safe' });
  assert.throws(() => updateExtensionConfiguration(manifest, {}, [{ path: 'plain', value: 'x'.repeat(4097) }]),
    /Invalid extension configuration/);
  assert.throws(() => updateExtensionConfiguration(manifest, {}, [{ path: 'option127', value: true }]),
    /Invalid extension configuration/);
});

test('optional objects with mandatory children do not impose required fields on unrelated edits', () => {
  const manifest = {
    configSchema: {
      required: ['title', 'output'],
      properties: {
        title: { type: 'string' },
        output: { type: 'object', required: ['enabled'], properties: { enabled: { type: 'boolean' } } },
        login: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, active: { type: 'boolean' } } },
        view: { type: 'object', properties: { pinned: { type: 'boolean' } } },
      },
    },
    uiHints: Object.fromEntries(['title', 'output.enabled', 'login.id', 'login.active', 'view.pinned']
      .map(path => [path, { configurable: true }])),
  };
  assert.deepEqual(extensionConfigurationFields(manifest).map(({ path, required }) => [path, !!required]), [
    ['title', true], ['output.enabled', true], ['view.pinned', false],
  ]);
  assert.deepEqual(updateExtensionConfiguration(manifest, {}, [{ path: 'title', value: 'Configured' }]), {
    title: 'Configured',
  });
  assert.throws(() => updateExtensionConfiguration(manifest, {}, [{ path: 'login.active', value: true }]),
    /Invalid extension configuration/);
});

test('configuration edits validate the declared field and preserve untouched profile values', () => {
  const manifest = {
    configSchema: {
      required: ['address', 'label'],
      properties: {
        address: { type: 'string', format: 'uri', default: 'http://localhost:8001/' },
        label: { type: 'string', minLength: 1, maxLength: 2, default: 'too long' },
        settings: {
          type: 'object',
          properties: { interval: { type: 'number', exclusiveMinimum: 0, maximum: 60 } },
        },
      },
    },
    uiHints: {
      address: { configurable: true }, label: { configurable: true }, 'settings.interval': { configurable: true },
    },
  };
  const previous = { address: 'http://localhost:8002/', settings: { interval: 100, metadata: 'retained' }, unrelated: 9 };
  const updated = updateExtensionConfiguration(manifest, previous, [
    { path: 'address', value: null },
    { path: 'settings.interval', value: 0.5 },
    { path: 'label', value: '笔记' },
  ]);
  assert.deepEqual(updated, { settings: { interval: 0.5, metadata: 'retained' }, unrelated: 9, label: '笔记' });
  assert.equal(previous.address, 'http://localhost:8002/');
  assert.equal(previous.settings.interval, 100);
  assert.deepEqual(extensionConfigurationForMount(manifest, updated), {
    address: 'http://localhost:8001/', settings: { interval: 0.5 }, label: '笔记',
  });
  assert.equal(extensionConfigurationFields(manifest, previous).find(field => field.path === 'settings.interval').value, undefined);
  assert.equal(extensionConfigurationFields(manifest).find(field => field.path === 'label').defaultValue, undefined);
  for (const change of [
    { path: 'unknown', value: 'forbidden' }, { path: 'settings.__proto__', value: true },
    { path: 'address', value: 'not a URL' }, { path: 'label', value: null }, { path: 'label', value: 'long' },
    { path: 'settings.interval', value: 0 }, { path: 'settings.interval', value: '15' }, { path: 'settings.interval', value: Infinity },
  ]) assert.throws(() => updateExtensionConfiguration(manifest, previous, [change]), /Invalid extension configuration/);
  assert.throws(() => updateExtensionConfiguration(manifest, previous, [
    { path: 'settings.interval', value: 10 }, { path: 'settings.interval', value: 11 },
  ]), /Invalid extension configuration/);
});
