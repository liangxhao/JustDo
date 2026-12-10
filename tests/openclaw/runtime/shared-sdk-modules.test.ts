import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as esbuild from 'esbuild';
import { afterEach, expect, test } from 'vitest';

const {
  createSharedSdkModulesPlugin,
} = require('../../../scripts/openclaw/openclaw-shared-sdk-modules.cjs');
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));

test('Gateway and separately loaded SDK share activation, rotation, revocation and transitive state', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-native-sdk-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'dist/plugin-sdk'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(
    path.join(root, 'dist/plugin-sdk/plugin-runtime.js'),
    "export * from '../execution-frame.js'; export * from '../request-scope.js';",
  );
  fs.writeFileSync(
    path.join(root, 'dist/plugin-sdk/gateway-method-runtime.js'),
    "export * from '../request-scope.js';",
  );
  fs.writeFileSync(
    path.join(root, 'dist/plugin-sdk/agent-harness-runtime.js'),
    `import { getGatewayToolCallerIdentity } from '../caller-context.js';
    export function attachHarnessRun() {
      const caller = getGatewayToolCallerIdentity();
      if (!caller) throw new Error('Harness run must be admitted by its host');
      return caller.attach();
    }`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/caller-context.js'),
    `import { AsyncLocalStorage } from 'node:async_hooks';
    import { wrapAgentToolExecutionContext } from './tool-metadata.js';
    const callers = new AsyncLocalStorage();
    export function getGatewayToolCallerIdentity() { return callers.getStore(); }
    export const withAdmittedCaller = (caller, run) => callers.run(caller, run);
    export const wrapCallerTool = tool => wrapAgentToolExecutionContext(tool);`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/tool-metadata.js'),
    `const toolPolicies = new WeakMap();
    export const bindToolPolicy = (tool, policy) => toolPolicies.set(tool, policy);
    export const readToolPolicy = tool => toolPolicies.get(tool);
    export function wrapAgentToolExecutionContext(tool) {
      const wrapped = { ...tool };
      bindToolPolicy(wrapped, readToolPolicy(tool));
      return wrapped;
    }
    export function copyPluginToolMeta() {}
    export function copyAgentToolAvailability() {}
    export function copyChannelAgentToolMeta() {}
    export function copyCodeModeControlToolIdentity() {}
    export function copyToolTerminalPresentation() {}
    export function readToolExecutionRefusal() {}
    export function getInternalToolExecutionPreparer() {}
    export function composeSessionSourceAssertion() {}`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/execution-frame.js'),
    `import { AsyncLocalStorage } from 'node:async_hooks';
    class RuntimeFrame { constructor(gatewayScope) { this.gatewayScope = gatewayScope; } }
    const frames = new AsyncLocalStorage();
    export function createPluginExecutionFrame(scope) { return new RuntimeFrame(scope); }
    export function getPluginRuntimeExecutionFrame() {
      const frame = frames.getStore(); return frame instanceof RuntimeFrame ? frame : undefined;
    }
    export const withPluginRuntimeFrame = (frame, run) => frames.run(frame, run);`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/request-scope.js'),
    `import { getPluginRuntimeExecutionFrame } from './execution-frame.js';
    export function getPluginRuntimeGatewayRequestScope() { return getPluginRuntimeExecutionFrame()?.gatewayScope; }`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/owners.js'),
    `import { isSecretResolutionError } from './errors.js';
    export const revoked = new Set();
    export function isSecretOwnerAvailable(owner) { return !revoked.has(owner); }
    export const classify = error => isSecretResolutionError(error) ? 'unavailable' : 'unknown';`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/errors.js'),
    `export class SecretResolutionError extends Error {}
    export function isSecretResolutionError(value) { return value instanceof SecretResolutionError; }
    export const createError = () => new SecretResolutionError('synthetic');`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/state.js'),
    `
    import { revoked } from './owners.js';
    let snapshot;
    export function getActiveSecretsRuntimeConfigSnapshot() { return snapshot; }
    export const activate = value => { snapshot = value; };
    export const read = owner => revoked.has(owner) ? undefined : snapshot?.[owner];
  `,
  );
  fs.writeFileSync(
    path.join(root, 'dist/plugin-sdk/secret-input-runtime.js'),
    `
    export { read } from '../state.js';
    export * from '../config.js';
    export * from '../auth.js';
    export * from '../config-capture-state.js';
    export * from '../config-publication.js';
    export * from '../config-state.js';
    export * from '../auth-owners.js';
  `,
  );
  const accessSource = `const providers = new Map();
    export function registerScopedSessionAccessProvider(provider) {
      const registration = { provider };
      providers.set(provider, registration);
      return () => { if (providers.get(provider) === registration) providers.delete(provider); };
    }
    export function resolveAccess(request) {
      for (const provider of providers.keys()) { const grant = provider(request); if (grant) return grant; }
    }`;
  fs.writeFileSync(path.join(root, 'dist/session-access.js'), accessSource);
  fs.writeFileSync(
    path.join(root, 'dist/plugin-sdk/session-visibility.js'),
    `export * from '../session-access.js';`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/config.js'),
    'export function getRuntimeConfigSnapshot() {} export function getAuthoredConfigSecretRef() {}',
  );
  fs.writeFileSync(
    path.join(root, 'dist/auth.js'),
    `let runtimeAuthStoreCredentialsRevision = 0;
    export const getRuntimeAuthProfileStoreCredentialsRevision=()=>runtimeAuthStoreCredentialsRevision;
    export const rotateAuthRevision = () => { runtimeAuthStoreCredentialsRevision++; };`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/config-capture-state.js'),
    `const captures = new WeakMap();
    export function getRuntimeConfigCapture(config) { return captures.get(config); }
    export const recordConfigCapture = (config, source) => captures.set(config, source);`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/config-publication.js'),
    'export const runtimeConfigPublication={};',
  );
  fs.writeFileSync(
    path.join(root, 'dist/config-state.js'),
    `const retained = new WeakMap();
    let published;
    const paths = new Map();
    export function getRetainedLegacyDefaultAgentId(config) { return retained.get(config); }
    export const retain = (config, id) => retained.set(config, id);
    export function getPublishedConfigRuntimeEnvState() { return published; }
    export const publish = value => { published = value; };
    export function clearExecutablePathCache() { paths.clear(); }
    export const rememberPath = (key, value) => paths.set(key, value);
    export const readPath = key => paths.get(key);`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/auth-owners.js'),
    `const owners = new Map();
    const pool = new Set();
    const handoffs = new Set();
    const migration = new Map();
    export class AuthStoreError extends Error {}
    export function closeAuthProfileReadPool() { pool.clear(); }
    export const openRead = handle => pool.add(handle);
    export const hasRead = handle => pool.has(handle);
    export function resolveSharedAuthStoreOwnership(key) { return owners.get(key); }
    export const setOwner = (key, value) => owners.set(key, value);
    export function registerFreshSharedAuthStoreHandoff(value) { handoffs.add(value); }
    export const hasHandoff = value => handoffs.has(value);
    export function markAuthProfileMigrationRequired(key, error) { migration.set(key, error); }
    export function loadPersistedAuthProfileStoreAtDatabasePath(key) { throw migration.get(key) || new AuthStoreError(); }`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/plugin-sdk/reply-runtime.js'),
    "export * from '../admitted-run-context.js'; export * from '../gateway-context-binding-owner.js'; export * from '../transcript-write-context.js'; export * from '../transcript-write-context-store.js';",
  );
  fs.writeFileSync(
    path.join(root, 'dist/transcript-write-context-store.js'),
    `import { AsyncLocalStorage } from 'node:async_hooks';
    const writers = new AsyncLocalStorage();
    export const getWriter = () => writers.getStore();
    export const withWriter = (writer, run) => writers.run(writer, run);
    export function runWithoutOwnedSessionTranscriptWrites(run) { return writers.exit(run); }`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/transcript-write-context.js'),
    `import { getWriter } from './transcript-write-context-store.js';
    export function captureOwnedTranscriptWriteAssertion(target) {
      const writer = getWriter();
      return () => {
        if (writer && (writer.target !== target || writer.revoked)) throw new Error('writer rebound');
      };
    }`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/peer-dispatch.js'),
      `import { AsyncLocalStorage } from 'node:async_hooks';
    import { runWithoutOwnedSessionTranscriptWrites } from './transcript-write-context-store.js';
    const runBoundInProcessGatewayCall = run => run();
    const withInProcessAgentRuntimeIdentity = () => undefined;
    // 10.4 separates writers in native server dispatch, after caller restoration.
    const dispatchGatewayMethodInProcess = (method, params) => method === 'agent'
      ? runWithoutOwnedSessionTranscriptWrites(() => params.run()) : params.run();
    async function callAgentToolGatewayRequestBound(request, resolver, identity, assertCaller, forceTransport = false, revalidate = true) {
      const signal = request.signal;
      const guard = request.sessionMutationCommitGuard;
      request.assertDispatchCurrent?.();
      assertCaller?.();
      guard?.();
      signal?.throwIfAborted();
      return runBoundInProcessGatewayCall(() => dispatchGatewayMethodInProcess(request.method, request.params, withInProcessAgentRuntimeIdentity()));
    }
    export function bindPeerDispatcher() {
      const snapshot = AsyncLocalStorage.snapshot();
      return request => snapshot(() => callAgentToolGatewayRequestBound(request, {}, {}, () => undefined));
    }`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/gateway-context-binding-owner.js'),
    `function resolveGlobalSingleton(key, factory) { return globalThis[key] ??= factory(); }
    const{gatewayContextBindingOwnerKey,GatewayContextBindingOwner}=resolveGlobalSingleton(Symbol.for(\`openclaw.gatewayContextBindingOwner\`), () => {
      class Owner {
        #owner;
        constructor(owner) { this.#owner = owner; }
        static read(value, owner) { return typeof value === 'object' && value !== null && #owner in value && value.#owner === owner ? value : undefined; }
      }
      return { gatewayContextBindingOwnerKey: Symbol('gatewayContextBindingOwner'), GatewayContextBindingOwner: Owner };
    });
    export function getGatewayContextBindingSlot(owner) {
      return GatewayContextBindingOwner.read(Object.getOwnPropertyDescriptor(owner, gatewayContextBindingOwnerKey)?.value, owner);
    }
    export function prepareGatewayContextBindingOwner(owner) {
      if (!getGatewayContextBindingSlot(owner)) Object.defineProperty(owner, gatewayContextBindingOwnerKey, { value: new GatewayContextBindingOwner(owner) });
      return owner;
    }`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/admitted-run-context.js'),
    `const issued = new WeakSet();
    export function createAdmittedRunOperatorAuthority(source) {
      const authority = Object.freeze({ assertCurrent: source.assertCurrent });
      issued.add(authority);
      return authority;
    }
    export function assertAdmittedRunOperatorAuthority(authority) {
      if (!issued.has(authority)) throw new Error('operator run authority must be issued by the host');
      authority.assertCurrent();
    }`,
  );
  fs.writeFileSync(
    path.join(root, 'dist/gateway.js'),
    `
    export { activate } from './state.js';
    export { revoked } from './owners.js';
    import { classify } from './owners.js';
    import { createError } from './errors.js';
    export const classifyCreatedError = () => classify(createError());
    export { createError };
    export { classify };
    export * from './auth.js';
    export * from './config-capture-state.js';
    export * from './config-publication.js';
    export * from './config-state.js';
    export * from './auth-owners.js';
    export * from './admitted-run-context.js';
    export * from './gateway-context-binding-owner.js';
    export * from './transcript-write-context.js';
    export * from './transcript-write-context-store.js';
    export * from './peer-dispatch.js';
    export * from './session-access.js';
    export * from './request-scope.js';
    export * from './execution-frame.js';
    export * from './caller-context.js';
    export * from './tool-metadata.js';
  `,
  );
  const original = fs.readFileSync(path.join(root, 'dist/state.js'), 'utf8');
  for (const shared of [false, true]) {
    await esbuild.build({
      entryPoints: [path.join(root, 'dist/gateway.js')],
      outfile: path.join(root, shared ? 'gateway-bundle.mjs' : 'broken-bundle.mjs'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      plugins: shared ? [createSharedSdkModulesPlugin(root, esbuild)] : [],
    });
  }
  fs.writeFileSync(
    path.join(root, 'verify.mjs'),
    `
    import assert from 'node:assert/strict';
    import * as sdk from './dist/plugin-sdk/secret-input-runtime.js';
    import * as replySdk from './dist/plugin-sdk/reply-runtime.js';
    import * as accessSdk from './dist/plugin-sdk/session-visibility.js';
    import * as broken from './broken-bundle.mjs';
    import * as host from './gateway-bundle.mjs';
    import * as appSdk from './dist/plugin-sdk/plugin-runtime.js';
    import { attachHarnessRun } from './dist/plugin-sdk/agent-harness-runtime.js';
    import { wrapCallerTool } from './dist/caller-context.js';
    import * as nativeOwners from './dist/owners.js';
    import * as nativeErrors from './dist/errors.js';
    const admittedRun = {};
    const caller = { attach: () => admittedRun };
    assert.throws(() => broken.withAdmittedCaller(caller, attachHarnessRun), /admitted by its host/);
    await host.withAdmittedCaller(caller, async () => {
      await Promise.resolve();
      assert.equal(attachHarnessRun(), admittedRun);
    });
    assert.throws(attachHarnessRun, /admitted by its host/);
    const taggedTool = { name: 'synthetic-tool' };
    const toolPolicy = { executionLocation: 'gateway' };
    broken.bindToolPolicy(taggedTool, toolPolicy);
    assert.equal(broken.readToolPolicy(wrapCallerTool(taggedTool)), undefined);
    host.bindToolPolicy(taggedTool, toolPolicy);
    assert.equal(host.readToolPolicy(host.wrapCallerTool(taggedTool)), toolPolicy);
    const requestScope = { pluginId: 'synthetic-plugin' };
    const frame = appSdk.createPluginExecutionFrame(requestScope);
    await appSdk.withPluginRuntimeFrame(frame, async () => {
      await Promise.resolve();
      assert.equal(appSdk.getPluginRuntimeGatewayRequestScope(), requestScope);
      assert.equal(host.getPluginRuntimeGatewayRequestScope(), requestScope);
      assert.equal(host.getPluginRuntimeExecutionFrame(), frame);
      assert.equal(broken.getPluginRuntimeGatewayRequestScope(), undefined);
    });
    assert.equal(host.getPluginRuntimeGatewayRequestScope(), undefined);
    const revokeAccess = accessSdk.registerScopedSessionAccessProvider(request =>
      request.target === 'peer' ? { expectedSessionId: 'exact-peer-sid' } : undefined);
    assert.equal(broken.resolveAccess({ target: 'peer' }), undefined);
    assert.deepEqual(host.resolveAccess({ target: 'peer' }), { expectedSessionId: 'exact-peer-sid' });
    assert.equal(host.resolveAccess({ target: 'other' }), undefined);
    revokeAccess();
    assert.equal(host.resolveAccess({ target: 'peer' }), undefined);
    const peerWriter = { target: 'peer' };
    const scopedSourceWriter = { target: 'organizer' };
    let releasePeer;
    let peerTail;
    await host.withWriter(scopedSourceWriter, async () => {
      const call = host.bindPeerDispatcher();
      await call({ method:'sessions.patch', params:{ run:async () => {
        await Promise.resolve();
        assert.equal(host.getWriter(), scopedSourceWriter);
      } } });
      await call({ method:'agent', params:{ run:async () => {
        await Promise.resolve();
        assert.equal(host.getWriter(), undefined);
        await replySdk.withWriter(peerWriter, async () => {
          assert.equal(host.getWriter(), peerWriter);
          peerTail = (async () => {
            await new Promise(resolve => { releasePeer = resolve; });
            assert.equal(host.getWriter(), peerWriter);
            replySdk.captureOwnedTranscriptWriteAssertion('peer')();
          })();
        });
        assert.equal(host.getWriter(), undefined);
      } } });
      assert.equal(host.getWriter(), scopedSourceWriter);
      scopedSourceWriter.revoked = true;
      assert.throws(replySdk.captureOwnedTranscriptWriteAssertion('organizer'), /writer rebound/);
    });
    releasePeer();
    await peerTail;
    assert.equal(host.getWriter(), undefined);
    const sourceWriter = { target: 'organizer' };
    await broken.withWriter(sourceWriter, async () => {
      await replySdk.runWithoutOwnedSessionTranscriptWrites(async () => {
        await Promise.resolve();
        assert.equal(broken.getWriter(), sourceWriter);
        assert.throws(broken.captureOwnedTranscriptWriteAssertion('peer'), /writer rebound/);
      });
    });
    await host.withWriter(sourceWriter, async () => {
      await replySdk.runWithoutOwnedSessionTranscriptWrites(async () => {
        await Promise.resolve();
        assert.equal(host.getWriter(), undefined);
        host.captureOwnedTranscriptWriteAssertion('peer')();
      });
      assert.equal(replySdk.getWriter(), sourceWriter);
      assert.throws(replySdk.captureOwnedTranscriptWriteAssertion('peer'), /writer rebound/);
      const assertOriginalWriter = replySdk.captureOwnedTranscriptWriteAssertion('organizer');
      assertOriginalWriter();
      sourceWriter.revoked = true;
      assert.throws(assertOriginalWriter, /writer rebound/);
    });
    assert.equal(host.getWriter(), undefined);
    const foreignContext = Object.freeze({});
    assert.throws(() => replySdk.prepareGatewayContextBindingOwner(foreignContext), /not extensible/);
    const context = Object.freeze(host.prepareGatewayContextBindingOwner({}));
    assert.equal(replySdk.prepareGatewayContextBindingOwner(context), context);
    assert.equal(host.prepareGatewayContextBindingOwner, replySdk.prepareGatewayContextBindingOwner);
    const brokenAuthority = broken.createAdmittedRunOperatorAuthority({ assertCurrent() {} });
    assert.throws(() => replySdk.assertAdmittedRunOperatorAuthority(brokenAuthority), /issued by the host/);
    let revoked = false;
    const authority = host.createAdmittedRunOperatorAuthority({ assertCurrent() { if (revoked) throw new Error('revoked'); } });
    replySdk.assertAdmittedRunOperatorAuthority(authority);
    host.assertAdmittedRunOperatorAuthority(replySdk.createAdmittedRunOperatorAuthority({ assertCurrent() {} }));
    assert.throws(() => replySdk.assertAdmittedRunOperatorAuthority({ ...authority }), /issued by the host/);
    revoked = true;
    assert.throws(() => replySdk.assertAdmittedRunOperatorAuthority(authority), /revoked/);
    assert.equal(nativeOwners.classify(broken.createError()), 'unknown');
    assert.equal(host.classifyCreatedError(), 'unavailable');
    assert.equal(nativeOwners.classify(host.createError()), 'unavailable');
    assert.equal(host.classify(nativeErrors.createError()), 'unavailable');
    const initial = { marker: 'initial' };
    const successor = { marker: 'successor' };
    host.recordConfigCapture(initial, 'first-source');
    host.runtimeConfigPublication.current = initial;
    assert.equal(sdk.runtimeConfigPublication.current, initial);
    assert.equal(sdk.getRuntimeConfigCapture(initial), 'first-source');
    assert.equal(sdk.getRuntimeConfigCapture({ ...initial }), undefined);
    sdk.recordConfigCapture(successor, 'next-source');
    sdk.runtimeConfigPublication.current = successor;
    assert.equal(host.runtimeConfigPublication.current, successor);
    assert.equal(host.getRuntimeConfigCapture(successor), 'next-source');
    assert.equal(sdk.getRuntimeConfigCapture(initial), 'first-source');
    host.rotateAuthRevision();
    assert.equal(sdk.getRuntimeAuthProfileStoreCredentialsRevision(), 1);
    assert.equal(broken.getRuntimeAuthProfileStoreCredentialsRevision(), 0);
    sdk.rotateAuthRevision();
    assert.equal(host.getRuntimeAuthProfileStoreCredentialsRevision(), 2);
    const config = {};
    host.retain(config, 'main');
    assert.equal(sdk.getRetainedLegacyDefaultAgentId(config), 'main');
    host.publish('first');
    assert.equal(sdk.getPublishedConfigRuntimeEnvState(), 'first');
    sdk.publish('rotated');
    assert.equal(host.getPublishedConfigRuntimeEnvState(), 'rotated');
    host.rememberPath('python', 'cached');
    sdk.clearExecutablePathCache();
    assert.equal(host.readPath('python'), undefined);
    host.openRead('db');
    sdk.closeAuthProfileReadPool();
    assert.equal(host.hasRead('db'), false);
    host.setOwner('db', 'main');
    assert.equal(sdk.resolveSharedAuthStoreOwnership('db'), 'main');
    host.registerFreshSharedAuthStoreHandoff('db');
    assert.equal(sdk.hasHandoff('db'), true);
    const authError = new host.AuthStoreError();
    host.markAuthProfileMigrationRequired('db', authError);
    assert.throws(() => sdk.loadPersistedAuthProfileStoreAtDatabasePath('db'), error => error === authError && error instanceof sdk.AuthStoreError);
    broken.activate({ typesafe: 'test-old' });
    assert.equal(sdk.read('typesafe'), undefined);
    host.activate({ typesafe: 'test-first' });
    assert.equal(sdk.read('typesafe'), 'test-first');
    host.activate({ typesafe: 'test-rotated' });
    assert.equal(sdk.read('typesafe'), 'test-rotated');
    host.revoked.add('typesafe');
    assert.equal(sdk.read('typesafe'), undefined);
    host.revoked.clear();
    host.activate(undefined);
    assert.equal(sdk.read('typesafe'), undefined);
  `,
  );
  execFileSync(process.execPath, [path.join(root, 'verify.mjs')], { windowsHide: true });
  expect(fs.readFileSync(path.join(root, 'dist/state.js'), 'utf8')).toBe(original);
  expect(fs.readFileSync(path.join(root, 'dist/session-access.js'), 'utf8')).toBe(accessSource);
  expect(fs.readFileSync(path.join(root, 'gateway-bundle.mjs'), 'utf8')).not.toContain(
    'let snapshot',
  );
  expect(fs.readFileSync(path.join(root, 'gateway-bundle.mjs'), 'utf8')).toContain(
    'function getPluginRuntimeGatewayRequestScope(',
  );
});

test.each([
  'secret-input-runtime',
  'reply-runtime',
  'session-visibility',
  'plugin-runtime',
  'gateway-method-runtime',
  'agent-harness-runtime',
])(
  'fails clearly when the pinned %s SDK entry is missing',
  missing => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-native-sdk-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'dist/plugin-sdk'), { recursive: true });
    for (const name of [
      'secret-input-runtime',
      'reply-runtime',
      'session-visibility',
      'plugin-runtime',
      'gateway-method-runtime',
      'agent-harness-runtime',
    ])
      if (name !== missing) fs.writeFileSync(path.join(root, 'dist/plugin-sdk', `${name}.js`), '');
    expect(() => createSharedSdkModulesPlugin(root, esbuild)).toThrow(`Missing native ${missing}`);
  },
);
