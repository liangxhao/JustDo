import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtempDisposable, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    contents: `export { ModelProfile } from './src/main/providers/profile.ts';
      export { ProductScopeLaunchStore } from './src/main/clients/shared/product-scope-launch.ts';
      export { safeStorage } from 'electron';`,
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
  plugins: [{ name: 'scope-secure-storage', setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
    builder.onLoad({ filter: /./, namespace: 'test' }, () => ({ contents: `
      import { randomUUID } from 'node:crypto';
      const values = new Map();
      export const safeStorage = {
        encryptString(value) {
          const id = randomUUID();
          values.set(id, value);
          return Buffer.from(id);
        },
        decryptString(bytes) {
          const result = values.get(bytes.toString());
          if (result === undefined) throw new Error('Fixture credential unavailable');
          return result;
        },
      };`,
    }));
  } }],
});

const { ModelProfile, ProductScopeLaunchStore, safeStorage } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const assistantId = '503b1339-a272-48bd-8bd5-669edfce1efb';
const originalModel = 'old-active';
const newModel = 'new-active';
const originalKey = 'old-fixture-credential';
const newKey = 'new-fixture-credential';
const rawModel = 'named-model';
const originalHeaders = { 'x-z': 'private-last-header', 'x-a': 'private-first-header' };
const sealed = value => safeStorage.encryptString(value).toString('base64');
const providerModel = (id, model = rawModel, more = {}) =>
  ({ id, model, name: model, assistantId, enabled: true, ...more });

function configuration(activeId) {
  return { activeId,
    assistants: [{ id: assistantId, name: 'Role', instructions: 'Original role', archived: false }],
    providers: [{
      id: 'old-provider', name: 'First', baseURL: 'http://127.0.0.1:10801/v1', enabled: true,
      encryptedKey: sealed(originalKey), encryptedHeaders: sealed(JSON.stringify(originalHeaders)),
      headerNames: Object.keys(originalHeaders),
      models: [
        providerModel(originalModel, rawModel, { execution: { imageInput: true } }),
        providerModel('similar-model', 'similar', { execution: { contextWindow: 8192, maxOutputTokens: 512 } }),
        providerModel('different-policy', 'different', { execution: { workspaceAccess: 'read' } }),
      ],
    }, {
      id: 'new-provider', name: 'Second', baseURL: 'http://127.0.0.1:10802/v1', enabled: true,
      encryptedKey: sealed(newKey), headerNames: [], models: [providerModel(newModel)],
    }],
  };
}

async function fixture(t) {
  const builds = resolve('build/tests');
  await mkdir(builds, { recursive: true });
  const buildRoot = await realpath(builds);
  const workspace = await mkdtempDisposable(join(buildRoot, 'scope-launch-'));
  t.after(async () => {
    const target = await realpath(workspace.path);
    const rel = relative(buildRoot, target);
    assert.ok(rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
    await workspace.remove();
  });
  const settings = join(workspace.path, 'settings');
  const first = join(workspace.path, '原始 项目');
  const second = join(workspace.path, 'next workspace');
  await Promise.all([mkdir(settings), mkdir(first), mkdir(second)]);
  return { root: workspace.path, settings, first, second,
    harness: join(workspace.path, 'harness'), store: new ProductScopeLaunchStore(settings),
    save: value => writeFile(join(settings, 'model.json'), JSON.stringify(value)) };
}

test('a dormant launch reconstructs the original provider and workspace without switching the foreground model', async t => {
  const f = await fixture(t);
  const saved = configuration(originalModel);
  await f.save(saved);
  const first = new ModelProfile(f.settings, {}, f.first);
  const scope = first.partition();
  assert.equal(scope, createHmac('sha256', originalKey).update(JSON.stringify([
    saved.providers[0].baseURL, rawModel, f.first, { assistantId },
    { headers: { 'x-a': originalHeaders['x-a'], 'x-z': originalHeaders['x-z'] } },
  ])).digest('hex'));
  const original = first.scopeSelection();
  assert.match(original.authorityHash, /^[a-f0-9]{64}$/u);
  assert.equal(await f.store.remember(scope, { ...original, apiKey: originalKey, headers: originalHeaders }), true);
  assert.equal(await f.store.remember(scope, { ...original, modelId: newModel }), false);
  const descriptor = await readFile(join(f.settings, 'scope-launches', scope + '.json'), 'utf8');
  assert.ok([originalKey, ...Object.values(originalHeaders), saved.providers[0].encryptedKey, assistantId,
    'Original role'].every(value => !descriptor.includes(value)));

  saved.activeId = newModel;
  await f.save(saved);
  const foreground = new ModelProfile(f.settings, {}, f.second);
  const selection = await f.store.read(scope);
  assert.deepEqual(selection, original);
  const resumed = foreground.launchForScope(f.harness, scope, selection, 'similar-model');
  assert.equal(resumed.directory, join(f.harness, 'profiles', scope));
  assert.equal(resumed.scope, scope);
  assert.equal(resumed.env.HARNESS_BASE_URL, saved.providers[0].baseURL);
  assert.equal(resumed.env.HARNESS_API_KEY, originalKey);
  assert.deepEqual(JSON.parse(resumed.env.HARNESS_MODEL_HEADERS), originalHeaders);
  assert.equal(resumed.env.HARNESS_WORKSPACE, f.first);
  assert.equal(resumed.env.HARNESS_ROLE, 'Original role');
  assert.deepEqual(JSON.parse(resumed.env.HARNESS_SUBAGENT_MODEL), {
    model: 'similar', contextWindow: 8192, maxOutputTokens: 512,
  });
  assert.deepEqual(resumed.externalModels.map(row => row.id), [rawModel, 'similar', 'catalog:' + newModel]);
  assert.deepEqual(resumed.externalModels.find(row => row.isDefault).inputModalities, ['text', 'image']);
  assert.equal(resumed.modelProviders.find(row => row.primary).id, 'old-provider');
  assert.deepEqual(resumed.modelProviders.find(row => row.primary).models.find(row => row.ref === 'similar').execution, {
    contextWindow: 8192, maxOutputTokens: 512,
  });
  assert.equal(resumed.modelProviders.find(row => !row.primary).apiKey, newKey);
  assert.ok(resumed.modelProviders.every(row => row.models.every(model => model.revision === undefined)));
  assert.equal(foreground.info().activeId, newModel);
  assert.equal(foreground.workspace, f.second);
  assert.notEqual(foreground.partition(), scope);

  saved.assistants[0].instructions = 'Current role';
  saved.providers[0].models[0].execution.workspaceAccess = 'edit';
  await f.save(saved);
  const updated = new ModelProfile(f.settings, {}, f.second).launchForScope(f.harness, scope, selection);
  assert.equal(updated.env.HARNESS_ROLE, 'Current role');
  assert.equal(JSON.parse(updated.env.HARNESS_EXECUTION).workspaceAccess, 'edit');
  assert.deepEqual(updated.externalModels.map(row => row.id), [rawModel]);
});

test('a dormant scope fails closed on removed authority or replacement of its selected workspace', async t => {
  const f = await fixture(t);
  const saved = configuration(originalModel);
  await f.save(saved);
  const first = new ModelProfile(f.settings, {}, f.first);
  const scope = first.partition();
  assert.equal(await f.store.remember(scope, first.scopeSelection()), true);
  assert.equal(await f.store.remember('../scope', first.scopeSelection()), false);
  const selection = await f.store.read(scope);
  saved.activeId = newModel;
  for (const change of [
    provider => ({ ...provider, enabled: false }),
    provider => ({ ...provider, models: provider.models.slice(1) }),
    provider => ({ ...provider, encryptedKey: sealed('rotated-credential') }),
    provider => ({ ...provider, encryptedHeaders: sealed(JSON.stringify({ ...originalHeaders, 'x-a': 'edited-header' })) }),
  ]) {
    await f.save({ ...saved, providers: [change(saved.providers[0]), saved.providers[1]] });
    const foreground = new ModelProfile(f.settings, {}, f.second);
    assert.equal(foreground.launchForScope(f.harness, scope, selection), undefined);
  }
  const from = await realpath(f.first);
  assert.equal(relative(await realpath(f.root), from), '原始 项目');
  await rename(from, join(f.root, 'moved original'));
  assert.equal(await f.store.read(scope), undefined);
  await mkdir(f.first);
  assert.equal(await f.store.read(scope), undefined);
  assert.equal(await f.store.remember(scope, selection), false);
});

test('a replacement launches the old scope with current compatible providers and stable catalog IDs', async t => {
  const f = await fixture(t);
  const saved = configuration(originalModel);
  saved.providers[0].models = [saved.providers[0].models[0]];
  saved.providers[1].models = [providerModel(newModel, rawModel, { execution: { instructions: '  ' } }),
    providerModel('broader', 'other', { execution: { workspaceAccess: 'command' } }),
    providerModel('off', 'disabled', { enabled: false })];
  saved.providers.push({ id: 'unavailable-provider', name: 'Unavailable', baseURL: 'http://127.0.0.1:10811/v1',
    enabled: true, encryptedKey: Buffer.from('unavailable').toString('base64'), headerNames: [],
    models: [providerModel('unavailable')] });
  await f.save(saved);
  const first = new ModelProfile(f.settings, {}, f.first);
  const scope = first.partition();
  assert.equal(await f.store.remember(scope, first.scopeSelection()), true);
  const selection = await f.store.read(scope);

  saved.activeId = newModel;
  saved.providers[0].encryptedKey = sealed('rotated-key');
  await f.save(saved);
  const foreground = new ModelProfile(f.settings, {}, f.second);
  assert.equal(foreground.launchForScope(f.harness, scope, selection), undefined);
  const replacement = foreground.launchForReplacement(f.harness, scope, selection);
  assert.equal(replacement.scope, scope);
  assert.equal(replacement.directory, join(f.harness, 'profiles', scope));
  assert.equal(replacement.env.HARNESS_REPLACEMENT_PROFILE, '1');
  assert.equal(replacement.env.HARNESS_WORKSPACE, f.first);
  assert.equal(replacement.env.HARNESS_ROLE, 'Original role');
  assert.equal(replacement.env.HARNESS_BASE_URL, saved.providers[1].baseURL);
  assert.equal(replacement.env.HARNESS_API_KEY, newKey);
  assert.equal(replacement.env.HARNESS_MODEL_HEADERS, undefined);
  assert.equal(replacement.modelProviders.find(row => !row.primary).apiKey, 'rotated-key');
  assert.equal(replacement.modelProviders.find(row => !row.primary).headers['x-a'], originalHeaders['x-a']);
  assert.ok(!JSON.stringify(replacement).includes(originalKey));
  assert.deepEqual(replacement.externalModels.map(row => row.id), ['catalog:' + originalModel, 'catalog:' + newModel]);
  assert.deepEqual(foreground.replacementModels(selection), replacement.externalModels);
  assert.equal(foreground.replacementModel(selection, rawModel), 'catalog:' + newModel);
  assert.equal(foreground.replacementModel(selection, 'catalog:' + originalModel), 'catalog:' + originalModel);
  assert.equal(foreground.replacementModel(selection, 'catalog:broader'), undefined);
  assert.equal(foreground.replacementModel(selection, 'catalog:unavailable'), undefined);
  assert.equal(foreground.workspace, f.second);
  assert.equal(foreground.info().activeId, newModel);

  saved.providers[0].enabled = false;
  await f.save(saved);
  const disabled = new ModelProfile(f.settings, {}, f.second);
  assert.equal(disabled.launchForScope(f.harness, scope, selection), undefined);
  assert.deepEqual(disabled.replacementModels(selection).map(row => row.id), ['catalog:' + newModel]);
  assert.equal(disabled.replacementModel(selection, 'catalog:' + originalModel), undefined);
  assert.equal(disabled.launchForReplacement(f.harness, '../scope', selection), undefined);
});

test('replacement model revisions pin the current endpoints and authentication behind stable catalog IDs', async t => {
  const f = await fixture(t);
  const saved = configuration(originalModel);
  await f.save(saved);
  const first = new ModelProfile(f.settings, {}, f.first);
  const scope = first.partition();
  assert.equal(await f.store.remember(scope, first.scopeSelection()), true);
  const selection = await f.store.read(scope);
  saved.activeId = newModel;
  saved.providers[0].enabled = false;
  const current = saved.providers[1];

  async function launched() {
    await f.save(saved);
    const model = new ModelProfile(f.settings, {}, f.second);
    const launch = model.launchForReplacement(f.harness, scope, selection);
    const route = launch.modelProviders[0].models[0];
    assert.equal(route.ref, 'catalog:' + newModel);
    assert.match(route.revision, /^[a-f0-9]{64}$/u);
    assert.equal(Object.hasOwn(model.replacementModels(selection)[0], 'revision'), false);
    return { revision: route.revision, envKey: launch.env.HARNESS_API_KEY };
  }

  const original = await launched();
  assert.equal((await launched()).revision, original.revision);
  current.encryptedKey = sealed('updated-key');
  const credentials = await launched();
  assert.notEqual(credentials.revision, original.revision);
  current.baseURL = 'http://127.0.0.1:10812/v1';
  const url = await launched();
  assert.notEqual(url.revision, credentials.revision);
  current.models[0].model = 'updated-raw-model';
  const model = await launched();
  assert.notEqual(model.revision, url.revision);
  current.models[0].execution = { contextWindow: 8192, maxOutputTokens: 512, requestBody: { temperature: 0.3 } };
  const capabilities = await launched();
  assert.notEqual(capabilities.revision, model.revision);
  current.headerNames = ['x-tenant', 'x-auth'];
  current.encryptedHeaders = sealed(JSON.stringify({ 'x-tenant': 'first', 'x-auth': 'token' }));
  const headers = await launched();
  assert.notEqual(headers.revision, capabilities.revision);
  current.encryptedHeaders = sealed(JSON.stringify({ 'x-auth': 'token', 'x-tenant': 'first' }));
  assert.equal((await launched()).revision, headers.revision);
  current.encryptedHeaders = sealed(JSON.stringify({ 'x-auth': 'changed-token', 'x-tenant': 'first' }));
  assert.notEqual((await launched()).revision, headers.revision);
  delete current.encryptedKey;
  const unauthenticated = await launched();
  const restarted = await launched();
  assert.notEqual(restarted.envKey, unauthenticated.envKey);
  assert.equal(restarted.revision, unauthenticated.revision);
});

test('replacement requires the original assistant and execution policy', async t => {
  const f = await fixture(t);
  const saved = configuration(originalModel);
  await f.save(saved);
  const first = new ModelProfile(f.settings, {}, f.first);
  const scope = first.partition();
  assert.equal(await f.store.remember(scope, first.scopeSelection()), true);
  const selection = await f.store.read(scope);
  saved.activeId = newModel;
  saved.providers[0].enabled = false;

  for (const change of [
    model => { model.providers[1].models[0].assistantId = undefined; },
    model => { model.assistants[0].instructions = 'Other instructions'; },
    model => { model.providers[1].models[0].execution = { instructions: 'Different instructions' }; },
    model => { model.providers[1].models[0].execution = { timeoutSeconds: 20 }; },
    model => { model.providers[1].models[0].execution = { workspaceAccess: 'command' }; },
  ]) {
    const current = globalThis.structuredClone(saved);
    change(current);
    await f.save(current);
    const foreground = new ModelProfile(f.settings, {}, f.second);
    assert.deepEqual(foreground.replacementModels(selection), []);
    assert.equal(foreground.launchForReplacement(f.harness, scope, selection), undefined);
  }
});

test('a conflicting or missing original authority leaves exact restoration available without a replacement', async t => {
  const f = await fixture(t);
  const saved = configuration(originalModel);
  await f.save(saved);
  const first = new ModelProfile(f.settings, {}, f.first);
  const scope = first.partition();
  const original = first.scopeSelection();
  const withoutAuthority = { kind: 'model', modelId: originalModel, cwd: f.first };
  assert.equal(await f.store.remember(scope, original), true);

  saved.assistants[0].instructions = 'Changed under the same partition';
  await f.save(saved);
  const changed = new ModelProfile(f.settings, {}, f.first);
  assert.equal(changed.partition(), scope);
  assert.equal(await f.store.remember(scope, changed.scopeSelection(), false), true);
  assert.equal(await f.store.remember(scope, original), true);
  const ambiguous = await f.store.read(scope);
  assert.deepEqual(ambiguous, withoutAuthority);
  assert.equal(changed.launchForScope(f.harness, scope, ambiguous).env.HARNESS_ROLE, saved.assistants[0].instructions);
  assert.equal(changed.launchForReplacement(f.harness, scope, ambiguous), undefined);

  const legacy = new ProductScopeLaunchStore(join(f.settings, 'legacy'));
  assert.equal(await legacy.remember(scope, original, false), true);
  assert.equal(await legacy.remember(scope, original), true);
  assert.deepEqual(await legacy.read(scope), withoutAuthority);
});

test('environment-only launch requires the same environment configuration and preserves an explicit no-workspace scope', async t => {
  const f = await fixture(t);
  const env = { HARNESS_BASE_URL: 'http://127.0.0.1:10805/v1', HARNESS_MODEL: 'local', HARNESS_API_KEY: 'env-fixture-key',
    HARNESS_IMAGE_INPUT: '1' };
  const first = new ModelProfile(f.settings, env);
  const scope = first.partition();
  assert.equal(await f.store.remember(scope, first.scopeSelection()), true);
  const selection = await f.store.read(scope);
  assert.deepEqual(selection, { kind: 'environment', cwd: null });
  const newerDefault = new ModelProfile(f.settings, env, f.second);
  const resumed = newerDefault.launchForScope(f.harness, scope, selection);
  assert.equal(resumed.env.HARNESS_WORKSPACE, '');
  assert.deepEqual(resumed.modelProviders, []);
  assert.deepEqual(resumed.externalModels.map(row => row.id), ['local']);
  assert.deepEqual(resumed.externalModels[0].inputModalities, ['text', 'image']);
  assert.equal(newerDefault.workspace, f.second);
  const changed = new ModelProfile(f.settings, { ...env, HARNESS_API_KEY: 'other-key' }, f.second);
  assert.equal(changed.launchForScope(f.harness, scope, selection), undefined);
  assert.equal(new ModelProfile(f.settings, {}).launchForScope(f.harness, scope, selection), undefined);
  assert.equal(changed.launchForReplacement(f.harness, scope, selection), undefined);
});
