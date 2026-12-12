import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { buildSync } from 'esbuild';
import { Type } from 'typebox';
import { Check } from 'typebox/value';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { prepareTeamPluginData } from './fixtures/pluginData';
import { sessionBindingFixture } from './fixtures/sessionBinding';

const nativeRequire = createRequire(import.meta.url);
const pluginRoot = path.resolve(import.meta.dirname, '../..');
const temporaryRoots = new Set<string>();
afterAll(() => {
  for (const directory of temporaryRoots) {
    if (
      !directory.startsWith(path.resolve(os.tmpdir()) + path.sep) ||
      !path.basename(directory).startsWith('agent-team-collaboration-test-')
    )
      throw new Error('Unexpected collaboration test cleanup directory');
    rmSync(directory, { recursive: true, force: true });
  }
});
const code = buildSync({
  entryPoints: [path.join(pluginRoot, 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  supported: { 'dynamic-import': false },
  tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
  write: false,
  alias: { '@app-plugin/sdk/agent-execution': path.resolve(pluginRoot, '../../sdk/app-plugin-sdk/agent-execution.ts') },
  external: ['openclaw/plugin-sdk/*', 'typebox', '@runtime-services/sdk/admission-client', '@runtime-services/sdk/session-policy-owner-client'],
}).outputFiles[0].text;
async function fixture(teamEnabled = true, separateHooks = false, existingStateDir?: string,
  subjectOwners = new Map<string, any>(), autoStart = true) {
  const stateDir = existingStateDir ?? mkdtempSync(path.join(os.tmpdir(), 'agent-team-collaboration-test-'));
  prepareTeamPluginData(stateDir);
  temporaryRoots.add(stateDir);
  const warn = vi.fn();
  let nativeSessionId = 'native-target';
  let nativePolicy: Record<string, unknown> = {};
  let nativeConfig: Record<string, unknown> = {};
  const nativeEntries = new Map<string, Record<string, unknown> | null>();
  const readNative = ({ sessionKey }: { sessionKey: string }) => nativeEntries.has(sessionKey)
    ? nativeEntries.get(sessionKey) ?? undefined
    : { ...nativePolicy, sessionId: nativeSessionId };
  let pausedRead: { key: string; started(): void; released: Promise<void> } | undefined;
  const getSessionEntryAsync = async (input: { sessionKey: string }) => {
    if (pausedRead?.key === input.sessionKey) {
      const pause = pausedRead;
      pausedRead = undefined;
      pause.started();
      await pause.released;
    }
    return readNative(input);
  };
  const gatewayResponses = new Map<string, (params: any) => unknown>();
  const trustedPolicies = new Map<string, { evaluate(event: any, ctx: any): Promise<unknown> }>();
  let proofPublished = true;
  const policyOwnerBind = vi.fn(async () => proofPublished);
  const policyOwnerInspect = vi.fn(async (_subject: any) => undefined);
  const policyOwnerEnroll = vi.fn(async (_subject: any) => undefined);
  let transcriptEntries: any[] = [];
  const providers: Array<(request: any) => unknown> = [];
  const hooks = new Map<string, (...args: any[]) => any>();
  const methods = new Map<string, (...args: any[]) => any>();
  const methodDescriptors = new Map<string, Record<string, unknown>>();
  const registerGatewayMethod = (
    name: string,
    handler: (...args: any[]) => any,
    options: any = {},
  ) => {
    if (methods.has(name)) return;
    methods.set(name, handler);
    methodDescriptors.set(
      name,
      Object.freeze({
        name,
        handler,
        owner: { kind: 'plugin', pluginId: 'agent-team' },
        scope: options.scope ?? 'operator.admin',
        profileAccess: options.profileAccess ?? 'required',
        ...(options.sessionAccess ? { sessionAccess: options.sessionAccess } : {}),
      }),
    );
  };
  const factories = new Map<string, (...args: any[]) => any>();
  const toolOptions = new Map<string, Record<string, unknown>>();
  let service: any;
  const exports: Record<string, any> = {};
  const moduleBox = { exports };
  const context = {
    exports,
    module: moduleBox,
    setTimeout,
    clearTimeout,
    structuredClone,
    Date,
    process,
    require: (name: string) =>
      name === '@runtime-services/sdk/session-policy-owner-client' ? {
        createSessionPolicyOwnerClient: () => ({ bind: policyOwnerBind, isCurrent: () => proofPublished,
          inspect: async (subject: any) => {
            await policyOwnerInspect(subject);
            const row = subjectOwners.get(subject.sessionKey);
            return row ? row.receipt.sessionId === subject.sessionId && row.receipt.lifecycleRevision === subject.lifecycleRevision
              ? row : { state: 'unknown' } : { state: 'unmanaged', generation: 0 };
          },
          enroll: async (subject: any) => {
            await policyOwnerEnroll(subject);
            const row = subjectOwners.get(subject.sessionKey);
            if ((row?.generation ?? 0) !== subject.expectedGeneration) throw new Error('Stale policy generation');
            const receipt = { version: 1, id: `fixture-owner-${subject.sessionKey}`, generation: (row?.generation ?? 0) + 1,
              sessionKey: subject.sessionKey, sessionId: subject.sessionId, lifecycleRevision: subject.lifecycleRevision,
              owner: { pluginId: 'agent-team', registrationId: 'fixture-registration', providerScope: 'fixture-provider' } };
            subjectOwners.set(subject.sessionKey, { state: 'active', generation: receipt.generation, receipt });
            return receipt;
          },
        }),
      } : name === '@runtime-services/sdk/admission-client' ? { createExecutionAdmissionClient: () => ({ bind: async () => true, inspect: async () => ({ state: 'clear', generation: 0 }), reserve: async () => ({ id: 'admission-fixture', generation: 1 }), update: async () => ({}), dispose() {} }) }
        : name === 'openclaw/plugin-sdk/gateway-method-runtime'
        ? {
            dispatchGatewayMethod: async (method: string, params: unknown) => ({
              ok: true,
              payload: await runtime.gateway.request(method, params),
            }),
          }
        : name === 'typebox'
          ? { Type }
          : name === 'openclaw/plugin-sdk/routing'
            ? {
                isSubagentSessionKey: (key: string) =>
                  /^(?:agent:[^:]+:)?subagent:/i.test(key.trim()),
                isAcpSessionKey: (key: string) => /^(?:agent:[^:]+:)?acp:/i.test(key.trim()),
              }
            : name === 'openclaw/plugin-sdk/session-store-runtime'
              ? { getSessionEntryAsync }
              : name === 'openclaw/plugin-sdk/session-binding-runtime'
                ? sessionBindingFixture(readNative)
              : name === 'openclaw/plugin-sdk/codex-session-transcript-runtime'
                ? {
                    withCodexSessionTranscriptMirrorWrite: vi.fn(async (target, run) => {
                      if (target.sessionId !== nativeSessionId)
                        throw new Error('Incorrect physical transcript ID');
                      return run({
                        readMessageFacts: async ({
                          idempotencyKeys,
                        }: {
                          idempotencyKeys: string[];
                        }) => ({
                          anchorsByIdempotencyKey: new Map(
                            transcriptEntries.flatMap((entry, index) =>
                              idempotencyKeys.includes(entry.idempotencyKey)
                                ? [[entry.idempotencyKey, { entryId: `entry-${index}` }]]
                                : [],
                            ),
                          ),
                        }),
                      });
                    }),
                  }
                : name === 'openclaw/plugin-sdk/session-visibility'
                  ? {
                      createSessionVisibilityChecker: {
                        registerScopedAccessProvider: (provider: (request: any) => unknown) => {
                          providers.push(provider);
                          return () => {
                            const index = providers.indexOf(provider);
                            if (index >= 0) providers.splice(index, 1);
                          };
                        },
                      },
                    }
                  : [
                        'openclaw/plugin-sdk/reply-runtime',
                        'openclaw/plugin-sdk/channel-inbound',
                        'openclaw/plugin-sdk/session-transcript-runtime',
                      ].includes(name)
                    ? {}
                    : nativeRequire(name),
  };
  const nativeContext = vm.createContext(context);
  new vm.Script(code).runInContext(nativeContext);
  const runtime = {
    state: { resolveStateDir: () => stateDir },
    events: { onAgentEvent: () => () => undefined },
    config: {
      current: () => ({ ...nativeConfig, plugins: { entries: { 'agent-team': { enabled: teamEnabled } } } }),
    },
    gateway: {
      request: (name: string, params: unknown, _options?: unknown) =>
        new Promise((resolve, reject) => {
          if (gatewayResponses.has(name)) { resolve(gatewayResponses.get(name)!(params)); return; }
          if (name === 'chat.message.get') {
            const index = Number(
              String((params as { messageId: string }).messageId).replace('entry-', ''),
            );
            const message = transcriptEntries[index]?.message;
            resolve(
              message ? { ok: true, message } : { ok: false, unavailableReason: 'not_found' },
            );
            return;
          }
          methods.get(name)!({
            params,
            client: { connect: { client: { mode: 'backend' } } },
            req: { method: name },
            context: {
              isConfigReloadSettled: () => true,
              getGatewayMethodRegistry: () => ({
                descriptors: () => Object.freeze([...methodDescriptors.values()].filter(descriptor => proofPublished ||
                  !String(descriptor.name).startsWith('runtimeServices.ownerProof.'))),
              }),
            },
            hasCurrentClientAuthority: () => true,
            respond: (ok: boolean, result: unknown, error: { message: string }) =>
              ok ? resolve(result) : reject(new Error(error.message)),
          });
        }),
    },
  };
  const nativeApi = () => {
    const disposers = new Set<() => void | Promise<void>>();
    return {
      id: 'agent-team',
      source: path.join(pluginRoot, 'index.ts'),
      lifecycle: {
        signal: new AbortController().signal,
        onDispose: (dispose: () => void | Promise<void>) => {
          disposers.add(dispose);
          return () => disposers.delete(dispose);
        },
        runInBackgroundContext: <T>(run: () => T): T => run(),
      },
    };
  };
  if (teamEnabled)
    moduleBox.exports.default.register({
      ...nativeApi(),
      logger: { warn },
      runtime,
      registerChannel: () => undefined,
      registerAgentHarness: () => undefined,
      registerTrustedToolPolicy: (policy: any) => { trustedPolicies.set(policy.id, policy); },
      registerService: (value: any) => {
        service = value;
      },
      registerGatewayMethod,
      registerTool: () => undefined,
      on: (name: string, callback: (...args: any[]) => any) => {
        if (!separateHooks) hooks.set(name, callback);
      },
    });
  // Production can materialize tool factories in a separate registration instance.
  if (teamEnabled)
    moduleBox.exports.default.register({
      ...nativeApi(),
      logger: { warn },
      runtime,
      registerChannel: () => undefined,
      registerAgentHarness: () => undefined,
      registerTrustedToolPolicy: (policy: any) => { trustedPolicies.set(policy.id, policy); },
      registerService: () => undefined,
      registerGatewayMethod: () => undefined,
      on: (name: string, callback: (...args: any[]) => any) => {
        if (separateHooks) hooks.set(name, callback);
      },
      registerTool: (factory: (...args: any[]) => any, options: { name: string }) => {
        factories.set(options.name, factory);
        toolOptions.set(options.name, options);
      },
    });
  const emit = vi.fn((_event, payload) => {
    methods.get('collaboration.resolve')!({
      params: {
        requestId: payload.requestId,
        result:
          payload.operation === 'native-send'
            ? { deliveryId: 'receipt', sessionKey: payload.input.sessionKey, routing: {
                organizerSessionKey: 'agent:main:justdo:a',
                senderSessionKey: payload.sessionKey,
                recipientSessionKey: payload.input.sessionKey,
              } }
            : { state: 'queued', messageId: 'receipt' },
      },
      respond: vi.fn(),
    });
  });
  if (autoStart) await service?.start({ gatewayEvents: { emit } });
  return {
    runtime,
    warn,
    hooks,
    factories,
    toolOptions,
    emit,
    methods,
    providers,
    stateDir,
    subjectOwners,
    policyOwnerBind,
    policyOwnerInspect,
    policyOwnerEnroll,
    setProofPublished: (value: boolean) => { proofPublished = value; },
    trustedPolicies,
    setNativeConfig: (value: Record<string, unknown>) => { nativeConfig = value; },
    setNativeEntry: (key: string, entry: Record<string, unknown> | null) => { nativeEntries.set(key, entry); },
    pauseNextSessionRead(key: string) {
      const started = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      pausedRead = { key, started: started.resolve, released: released.promise };
      return { started: started.promise, resume: released.resolve };
    },
    setGatewayResponse: (name: string, response: (params: any) => unknown) => { gatewayResponses.set(name, response); },
    start: () => service?.start({ gatewayEvents: { emit } }),
    setTeamEnabled: (enabled: boolean) => {
      teamEnabled = enabled;
    },
    setNativeSessionId: (sessionId: string) => {
      nativeSessionId = sessionId;
    },
    setNativePolicy: (policy: Record<string, unknown>) => {
      nativePolicy = policy;
    },
    setTranscriptEntries: (entries: any[]) => {
      transcriptEntries = entries;
    },
    stop: () => service?.stop(),
  };
}

const ownedSourceKey = 'agent:main:justdo:source';
const ownedPeerKey = 'agent:peer:justdo:member';
const ownedSourceEntry = { sessionId: 'source-native', lifecycleRevision: 'source-revision',
  permissionMode: 'full', sessionRoot: '/workspace', agentRuntimeOverride: 'openclaw' };
const ownedPeerEntry = { sessionId: 'peer-native', lifecycleRevision: 'peer-revision', permissionMode: 'full',
  sessionRoot: '/workspace', agentRuntimeOverride: 'acp-claude', providerOverride: 'acp-claude', modelOverride: 'sonnet' };
function configureOwned(h: Awaited<ReturnType<typeof fixture>>) {
  h.setNativeConfig({ agents: { entries: { main: {}, peer: {} } } });
  h.setNativeEntry(ownedSourceKey, ownedSourceEntry); h.setNativeEntry(ownedPeerKey, ownedPeerEntry);
  h.setGatewayResponse('acpx.agentRuntimes.list', () => ({ runtimes: [{ runtimeId: 'acp-claude', registered: true,
    verifiedUseCases: ['conversation'], permissionModes: ['full'] }] }));
  h.setGatewayResponse('acpx.agentRuntimes.describeRun', params => ({ ...params, lifecycleRevision: 'peer-revision',
    active: true, proven: true, ownerGeneration: 'adapter-generation', modelRef: 'acp-claude/sonnet',
    verifiedUseCases: ['conversation'] }));
}
async function ownedFixture() {
  const h = await fixture(true, true);
  configureOwned(h);
  const sourceSafety = await h.runtime.gateway.request('collaboration.sourceSafety', { sessionKey: ownedSourceKey });
  await h.runtime.gateway.request('collaboration.reserveSubject', { sessionKey: ownedPeerKey,
    sessionId: ownedPeerEntry.sessionId, lifecycleRevision: ownedPeerEntry.lifecycleRevision,
    runtimeId: 'acp-claude', modelRef: 'acp-claude/sonnet', sessionRoot: '/workspace', sourceSafety, allowCreate: true });
  return h;
}

it('starts a hot candidate without attempting its unpublished policy proof RPC', async () => {
  const h = await fixture(true, true, undefined, undefined, false);
  h.setProofPublished(false);
  await h.start();
  expect(h.policyOwnerBind).not.toHaveBeenCalled();
  h.setProofPublished(true);
  await h.hooks.get('gateway_start')!({}, {});
  expect(h.policyOwnerBind).toHaveBeenCalledOnce();
});

it('runs ordinary builtin prompts and tools without depending on the Team policy owner', async () => {
  const h = await fixture(true, true);
  configureOwned(h);
  h.setProofPublished(false);
  const ctx = { sessionKey: ownedSourceKey, sessionId: ownedSourceEntry.sessionId, runId: 'ordinary-run' };
  const request = vi.spyOn(h.runtime.gateway, 'request');

  await h.hooks.get('before_prompt_build')!({}, ctx);
  expect(request).not.toHaveBeenCalled();
  expect(await h.trustedPolicies.get('collaboration-source-ceiling')!.evaluate({ toolName: 'read' }, ctx))
    .toBeUndefined();
  expect(h.policyOwnerBind).not.toHaveBeenCalled();
  expect(h.policyOwnerInspect).not.toHaveBeenCalled();
});

it('restores a cold native subject from its original anchor before a new human run captures ownership', async () => {
  const first = await ownedFixture();
  const old = first.subjectOwners.get(ownedPeerKey);
  first.stop(); old.state = 'retired';
  const cold = await fixture(true, true, first.stateDir, first.subjectOwners, false);
  configureOwned(cold);
  await cold.start();
  expect(cold.subjectOwners.get(ownedPeerKey).state).toBe('retired');
  await cold.hooks.get('gateway_start')!({}, {});
  expect(cold.subjectOwners.get(ownedPeerKey)).toMatchObject({ state: 'active', generation: old.generation + 1 });
  const policy = cold.trustedPolicies.get('collaboration-source-ceiling')!;
  const ctx = { sessionKey: ownedPeerKey, sessionId: ownedPeerEntry.sessionId, runId: 'cold-human-run' };
  expect(await policy.evaluate({ toolName: 'read' }, ctx)).toBeUndefined();
  cold.setNativeEntry(ownedSourceKey, { ...ownedSourceEntry, toolOverrides: { webSearch: false } });
  expect(await policy.evaluate({ toolName: 'web_search' }, ctx)).toMatchObject({ allow: false });
  cold.setNativeEntry(ownedSourceKey, ownedSourceEntry);
  expect(await policy.evaluate({ toolName: 'read' }, ctx)).toMatchObject({ allow: false });
});

it.each(['active', 'retired'])('does not reclassify missing Team anchor metadata as legacy with a %s Required owner receipt', async state => {
  const first = await ownedFixture();
  first.stop(); first.subjectOwners.get(ownedPeerKey).state = state;
  const file = path.join(first.stateDir, 'agent-team', 'collaboration-subjects',
    `${createHash('sha256').update(ownedPeerKey).digest('hex')}.json`);
  unlinkSync(file);
  const cold = await fixture(true, true, first.stateDir, first.subjectOwners, false);
  configureOwned(cold); await cold.start();
  await cold.hooks.get('gateway_start')!({}, {});
  expect(await cold.trustedPolicies.get('collaboration-source-ceiling')!.evaluate({ toolName: 'read' }, {
    sessionKey: ownedPeerKey, sessionId: ownedPeerEntry.sessionId, runId: 'missing-anchor-human',
  })).toMatchObject({ allow: false });
  const sourceSafety = await cold.runtime.gateway.request('collaboration.sourceSafety', { sessionKey: ownedSourceKey });
  await expect(cold.runtime.gateway.request('collaboration.reserveSubject', { sessionKey: ownedPeerKey,
    sessionId: ownedPeerEntry.sessionId, lifecycleRevision: ownedPeerEntry.lifecycleRevision,
    runtimeId: 'acp-claude', modelRef: 'acp-claude/sonnet', sessionRoot: '/workspace', sourceSafety, allowCreate: true }))
    .rejects.toThrow('teamCollaborationSourcePolicyUnsupported');
  expect(existsSync(file)).toBe(false);
});

it('does not assume a foreign policy owner is a Team subject without a Team marker', async () => {
  const h = await fixture(true, true); configureOwned(h);
  h.subjectOwners.set(ownedPeerKey, { state: 'active', generation: 1, receipt: {
    version: 1, id: 'foreign-receipt', generation: 1, sessionKey: ownedPeerKey,
    sessionId: ownedPeerEntry.sessionId, lifecycleRevision: ownedPeerEntry.lifecycleRevision,
    owner: { pluginId: 'other-plugin', registrationId: 'other-registration', providerScope: 'provider' },
  } });
  expect(await h.trustedPolicies.get('collaboration-source-ceiling')!.evaluate({ toolName: 'read' }, {
    sessionKey: ownedPeerKey, sessionId: ownedPeerEntry.sessionId, runId: 'foreign-human',
  })).toBeUndefined();
});

it('keeps a replaced native incarnation and stopped old runs fenced across service reenable', async () => {
  const h = await ownedFixture();
  const policy = h.trustedPolicies.get('collaboration-source-ceiling')!;
  const ctx = { sessionKey: ownedPeerKey, sessionId: ownedPeerEntry.sessionId, runId: 'old-human' };
  expect(await policy.evaluate({ toolName: 'read' }, ctx)).toBeUndefined();
  h.stop(); h.subjectOwners.get(ownedPeerKey).state = 'retired';
  expect(await policy.evaluate({ toolName: 'read' }, ctx)).toMatchObject({ allow: false });
  await h.start(); await h.hooks.get('gateway_start')!({}, {});
  expect(await policy.evaluate({ toolName: 'read' }, ctx)).toMatchObject({ allow: false });
  const fresh = { ...ctx, runId: 'new-human' };
  expect(await policy.evaluate({ toolName: 'read' }, fresh)).toBeUndefined();
  h.setNativeEntry(ownedPeerKey, { ...ownedPeerEntry, sessionId: 'replacement' });
  expect(await policy.evaluate({ toolName: 'read' }, { ...fresh, sessionId: 'replacement', runId: 'replacement-run' }))
    .toMatchObject({ allow: false });
});

it('merges concurrent published owner restoration for the same immutable subject', async () => {
  const h = await ownedFixture();
  h.stop(); h.subjectOwners.get(ownedPeerKey).state = 'retired'; await h.start();
  h.policyOwnerInspect.mockClear(); h.policyOwnerEnroll.mockClear();
  const input = { sessionKey: ownedPeerKey, sessionId: ownedPeerEntry.sessionId };
  await Promise.all([h.runtime.gateway.request('collaboration.reconcileSubject', input),
    h.runtime.gateway.request('collaboration.reconcileSubject', input)]);
  expect(h.policyOwnerInspect).toHaveBeenCalledOnce();
  expect(h.policyOwnerEnroll).toHaveBeenCalledOnce();
  expect(h.subjectOwners.get(ownedPeerKey)).toMatchObject({ state: 'active', generation: 2 });
});

it('does not complete a late owner restoration across service stop', async () => {
  const h = await ownedFixture();
  h.stop(); h.subjectOwners.get(ownedPeerKey).state = 'retired'; await h.start();
  h.policyOwnerInspect.mockClear(); h.policyOwnerEnroll.mockClear();
  let resume!: () => void;
  h.policyOwnerInspect.mockImplementationOnce(() => new Promise<undefined>(resolve => { resume = () => resolve(undefined); }));
  const request = h.runtime.gateway.request('collaboration.reconcileSubject', {
    sessionKey: ownedPeerKey, sessionId: ownedPeerEntry.sessionId,
  });
  const rejected = expect(request).rejects.toThrow('teamCollaborationSourcePolicyUnsupported');
  await vi.waitFor(() => expect(h.policyOwnerInspect).toHaveBeenCalledOnce());
  h.stop(); resume(); await rejected;
  expect(h.policyOwnerEnroll).not.toHaveBeenCalled();
  expect(h.subjectOwners.get(ownedPeerKey)).toMatchObject({ state: 'retired', generation: 1 });
});

it('does not repair an existing anchor whose Required receipt is missing', async () => {
  const h = await ownedFixture();
  h.subjectOwners.delete(ownedPeerKey); h.policyOwnerEnroll.mockClear();
  await h.hooks.get('gateway_start')!({}, {});
  const sourceSafety = await h.runtime.gateway.request('collaboration.sourceSafety', { sessionKey: ownedSourceKey });
  await expect(h.runtime.gateway.request('collaboration.reserveSubject', { sessionKey: ownedPeerKey,
    sessionId: ownedPeerEntry.sessionId, lifecycleRevision: ownedPeerEntry.lifecycleRevision,
    runtimeId: 'acp-claude', modelRef: 'acp-claude/sonnet', sessionRoot: '/workspace', sourceSafety, allowCreate: true }))
    .rejects.toThrow('teamCollaborationSourcePolicyUnsupported');
  expect(h.policyOwnerEnroll).not.toHaveBeenCalled();
  expect(h.subjectOwners.has(ownedPeerKey)).toBe(false);
});

it.each(['before-ack', 'release-window', 'during-ack', 'after-ack'])('fences a delegated run on source revocation: %s', async phase => {
  const h = await fixture(true, true);
  const sourceKey = 'agent:main:justdo:a';
  const peerKey = 'agent:peer:justdo:b';
  const source = { sessionId: 'source-native', lifecycleRevision: 'source-revision', permissionMode: 'full',
    sessionRoot: '/workspace', agentRuntimeOverride: 'openclaw' };
  const peer = { sessionId: 'peer-native', lifecycleRevision: 'peer-revision', permissionMode: 'full',
    sessionRoot: '/workspace', agentRuntimeOverride: 'acp-claude', providerOverride: 'acp-claude', modelOverride: 'sonnet' };
  h.setNativeConfig({ agents: { entries: { main: {}, peer: {} } } });
  h.setNativeEntry(sourceKey, source); h.setNativeEntry(peerKey, peer);
  h.setGatewayResponse('acpx.agentRuntimes.list', () => ({ runtimes: [{ runtimeId: 'acp-claude', registered: true,
    verifiedUseCases: ['conversation', 'collaboration'], permissionModes: ['full'] }] }));
  h.setGatewayResponse('acpx.agentRuntimes.describeRun', params => ({ ...params, lifecycleRevision: 'peer-revision',
    active: true, proven: true, ownerGeneration: 'real-adapter-generation', modelRef: 'acp-claude/sonnet',
    verifiedUseCases: ['conversation', 'collaboration'] }));
  const safety = await h.runtime.gateway.request('collaboration.sourceSafety', { sessionKey: sourceKey });
  await h.runtime.gateway.request('collaboration.reserveSubject', { sessionKey: peerKey, sessionId: peer.sessionId,
    lifecycleRevision: peer.lifecycleRevision, runtimeId: 'acp-claude', modelRef: 'acp-claude/sonnet',
    sessionRoot: '/workspace', sourceSafety: safety, allowCreate: true });
  h.emit.mockImplementation((_event, payload) => h.methods.get('collaboration.resolve')!({
    params: { requestId: payload.requestId, result: { deliveryId: 'source-receipt', sessionKey: peerKey,
      sourceSafety: safety, routing: { organizerSessionKey: sourceKey, senderSessionKey: sourceKey, recipientSessionKey: peerKey } } },
    respond: vi.fn(),
  }));
  const admitted = await h.hooks.get('before_tool_call')!({ toolName: 'sessions_send',
    params: { sessionKey: peerKey, message: 'Read the fixture' } },
  { sessionKey: sourceKey, sessionId: source.sessionId, runId: 'source-run', toolCallId: 'actual-source-tool' });
  expect(admitted).toMatchObject({ params: { sessionKey: peerKey } });
  const policy = h.trustedPolicies.get('collaboration-source-ceiling')!;
  const ctx = { sessionKey: peerKey, sessionId: peer.sessionId, runId: 'peer-run' };
  const report = () => h.hooks.get('after_tool_call')!({ toolName: 'sessions_send',
    result: { details: { status: 'accepted', runId: ctx.runId } } },
  { sessionKey: sourceKey, sessionId: source.sessionId, runId: 'source-run', toolCallId: 'actual-source-tool' });
  const capture = () => h.hooks.get('before_prompt_build')!({}, { ...ctx, inputProvenance: { kind: 'inter_session',
    sourceSessionKey: sourceKey, sourceTool: 'sessions_send' } });
  if (phase === 'during-ack') {
    const pause = h.pauseNextSessionRead(peerKey);
    const reporting = report();
    await pause.started;
    try {
      await capture();
      h.setGatewayResponse('acpx.agentRuntimes.describeRun', params => ({ ...params, lifecycleRevision: 'peer-revision',
        active: true, proven: true, ownerGeneration: 'real-adapter-generation', modelRef: 'acp-claude/sonnet',
        verifiedUseCases: ['conversation'] }));
      // A recipient that reached the prompt while the acknowledgement is
      // suspended still requires the delegated collaboration qualification.
      expect(await policy.evaluate({ toolName: 'read' }, ctx)).toMatchObject({ allow: false });
    } finally {
      pause.resume();
      await reporting;
    }
    return;
  }
  if (phase === 'after-ack') await report();
  else {
    // A native-admitted unrelated run gets the subject ceiling, not Team origin.
    expect(await policy.evaluate({ toolName: 'read' }, { ...ctx, runId: 'unbound-before-prompt' })).toBeUndefined();
    if (phase === 'release-window') await h.runtime.gateway.request('collaboration.release', {
      sessionKey: sourceKey, runId: 'source-run', toolCallId: 'actual-source-tool',
    });
  }
  await capture();
  expect(await policy.evaluate({ toolName: 'read' }, ctx)).toBeUndefined();
  h.setNativeEntry(sourceKey, { ...source, inheritedToolDeny: ['read'] });
  expect(await policy.evaluate({ toolName: 'read' }, ctx)).toMatchObject({ allow: false });
  h.setNativeEntry(sourceKey, source);
  expect(await policy.evaluate({ toolName: 'web_search' }, ctx)).toMatchObject({ allow: false });
});

describe('native peer tool authority', () => {
  it('publishes the regular Team schemas and leaves sessions_send to the native tool', async () => {
    const h = await fixture();
    const source = { sessionKey: 'agent:main:justdo:source', sessionId: 'native-target' };
    const discussion = h.factories.get('team_discussion')!(source);
    expect(Check(discussion.parameters, { action: 'send', message: 'Follow up' })).toBe(true);
    expect(Check(discussion.parameters, { action: 'configure' })).toBe(true);
    expect(Check(h.factories.get('task_assistants')!(source).parameters, { seal: true })).toBe(true);
    expect(h.factories.has('sessions_send')).toBe(false);
    h.stop();
  });
  it('registers the actual public Native bridge alongside collaboration handlers', async () => {
    const h = await fixture();
    try {
      const receipt = (await h.runtime.gateway.request('agent-team.app.handshake', {})) as any;
      expect(receipt).toMatchObject({ pluginId: 'agent-team', processId: process.pid });
      expect(
        await h.runtime.gateway.request('agent-team.app.dispatch', {
          registrationId: receipt.registrationId,
          processId: receipt.processId,
          method: 'chat.message.get',
          params: { messageId: 'entry-0' },
        }),
      ).toEqual({ ok: false, unavailableReason: 'not_found' });
      const history = receipt.gatewayMethods.find(
        (item: any) => item.method === 'collaboration.messages',
      );
      expect(history).toBeTruthy();
      const params = Object.freeze({ lookups: Object.freeze([]) });
      await expect(h.runtime.gateway.request(history.alias, params)).rejects.toThrow(
        'Invalid collaboration message lookup',
      );
      expect(Object.keys(params)).toEqual(['lookups']);
      expect(h.methods.has('collaboration.messages')).toBe(true);
    } finally {
      h.stop();
    }
  });
  it.each([
    [
      'collaboration.bind',
      'operator run authority must be issued by the host',
      'host-authority-owner-mismatch',
    ],
    [
      'collaboration.bind',
      'In-process gateway dispatch requires a gateway request scope or instance binding (method: collaboration.bind).',
      'gateway-context-unavailable',
    ],
    [
      'collaboration.dispatch',
      'agent tool caller authority is no longer active',
      'caller-authority-expired',
    ],
  ])('reports %s failure without reserving a delivery', async (method, message, reason) => {
    const h = await fixture();
    const request = h.runtime.gateway.request;
    vi.spyOn(h.runtime.gateway, 'request').mockImplementation((name, params) =>
      name === method ? Promise.reject(new Error(message)) : request(name, params),
    );

    const result = await h.hooks.get('before_tool_call')!(
      {
        toolName: 'sessions_send',
        params: { sessionKey: 'agent:review:justdo:b', message: 'Review' },
      },
      { sessionKey: 'agent:research:justdo:a', runId: 'peer-run', toolCallId: 'send' },
    );

    expect(result).toMatchObject({ block: true });
    expect(result.blockReason).toContain(method);
    expect(result.blockReason).toContain(reason);
    expect(result.blockReason).toContain('stop retrying within this run');
    expect(h.warn).toHaveBeenCalledWith(expect.stringContaining(`reason=${reason}`));
    expect(h.emit).not.toHaveBeenCalled();
    h.stop();
  });

  it('keeps arbitrary native exception content out of logs and model results', async () => {
    const h = await fixture();
    vi.spyOn(h.runtime.gateway, 'request').mockRejectedValue(
      new Error('private task content; Bearer private-token; password=private-password'),
    );
    const result = await h.hooks.get('before_tool_call')!(
      { toolName: 'task_assistants', params: { agentId: 'research' } },
      { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'ensure' },
    );
    expect(result).toMatchObject({ block: true });
    expect(result.blockReason).toContain('unexpected-failure');
    expect(JSON.stringify([result, h.warn.mock.calls])).not.toContain('private');
    expect(h.emit).not.toHaveBeenCalled();
    h.stop();
  });

  it.each(['notify', 'steer', 'resume'])(
    'rejects peer mode=%s before reserving a delivery',
    async mode => {
      const h = await fixture();
      expect(
        await h.hooks.get('before_tool_call')!(
          {
            toolName: 'sessions_send',
            params: {
              sessionKey: 'agent:review:justdo:b',
              message: 'Review',
              mode,
            },
          },
          { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'send' },
        ),
      ).toMatchObject({ block: true });
      expect(h.emit).not.toHaveBeenCalled();
      expect(
        h.providers[0]({
          action: 'send',
          requesterSessionKey: 'agent:main:justdo:a',
          targetSessionKey: 'agent:review:justdo:b',
        }),
      ).toBeUndefined();
      h.stop();
    },
  );
  it('admits explicit followup peer turns', async () => {
    const h = await fixture();
    expect(
      await h.hooks.get('before_tool_call')!(
        {
          toolName: 'sessions_send',
          params: {
            sessionKey: 'agent:review:justdo:b',
            message: 'Review',
            mode: 'followup',
          },
        },
        { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'send' },
      ),
    ).toHaveProperty('params.sessionKey', 'agent:review:justdo:b');
    expect(h.emit).toHaveBeenCalled();
    h.stop();
  });
  it.each(
    ['notify', 'steer', 'resume'].flatMap(mode =>
      ['agent:main:subagent:child', 'agent:main:acp:child'].map(sessionKey => [mode, sessionKey]),
    ),
  )('leaves native mode=%s to child %s untouched', async (mode, sessionKey) => {
    const h = await fixture();
    expect(
      await h.hooks.get('before_tool_call')!(
        {
          toolName: 'sessions_send',
          params: {
            sessionKey,
            message: 'Context',
            mode,
          },
        },
        { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'send' },
      ),
    ).toBeUndefined();
    expect(h.emit).not.toHaveBeenCalled();
    h.stop();
  });
  it.each(
    [true].flatMap(enabled =>
      [
        'agent:main:subagent:child',
        'subagent:child',
        ' AGENT:main:SUBAGENT:child ',
        'agent:main:acp:child',
        'acp:child',
      ].map(key => [enabled, key] as const),
    ),
  )('leaves native child sends untouched with team enabled=%s and key=%s', async (enabled, key) => {
    const h = await fixture(enabled);
    expect(
      await h.hooks.get('before_tool_call')!(
        {
          toolName: 'sessions_send',
          params: {
            sessionKey: key,
            message: 'Additional task context',
            timeoutSeconds: 30,
          },
        },
        { sessionKey: 'agent:main:justdo:a' },
      ),
    ).toBeUndefined();
    expect(h.emit).not.toHaveBeenCalled();
    h.stop();
  });
  it('restores scoped send access when the same service registration is restarted', async () => {
    const h = await fixture();
    const ctx = { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'first' };
    const event = {
      toolName: 'sessions_send',
      params: { sessionKey: 'agent:review:justdo:b', message: 'Review' },
    };
    const access = {
      action: 'send',
      requesterSessionKey: ctx.sessionKey,
      targetSessionKey: event.params.sessionKey,
    };
    expect(h.providers).toHaveLength(1);
    await h.hooks.get('before_tool_call')!(event, ctx);
    const previousProvider = h.providers[0];
    expect(previousProvider(access)).toEqual({ expectedSessionId: 'native-target' });
    h.stop();
    expect(h.providers).toHaveLength(0);
    expect(previousProvider(access)).toBeUndefined();
    await h.start();
    await h.start();
    expect(h.providers).toHaveLength(1);
    expect(h.providers[0](access)).toBeUndefined();
    await h.hooks.get('before_tool_call')!(event, { ...ctx, toolCallId: 'second' });
    expect(h.providers[0](access)).toEqual({ expectedSessionId: 'native-target' });
    h.stop();
    expect(h.providers).toHaveLength(0);
  });
  it('packages a discoverable skill without automatic prompt hooks', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(pluginRoot, 'openclaw.plugin.json'), 'utf8'),
    );
    expect(manifest.id).toBe('agent-team');
    expect(manifest.skills).toEqual(['./skills']);
    const skill = readFileSync(path.join(pluginRoot, 'skills/agent-team/SKILL.md'), 'utf8');
    expect(skill).toContain('name: agent-team');
    expect(skill).toContain('task_assistants');
    expect(skill).toContain('sessions_send');
  });
  it('does not inject team context into ordinary turns', async () => {
    const h = await fixture();
    expect(h.hooks.has('agent_turn_prepare')).toBe(false);
    const context = {
      sessionKey: 'agent:main:justdo:source',
      sessionId: 'native-target',
      runId: 'ordinary-run',
    };
    await expect(h.hooks.get('before_prompt_build')!({}, context)).resolves.toBeUndefined();
    await expect(h.trustedPolicies.get('collaboration-source-ceiling')!
      .evaluate({ toolName: 'read' }, context)).resolves.toBeUndefined();
    expect(h.emit).not.toHaveBeenCalled();
    h.stop();
  });
  it('omits optional Team history, tools and hooks when not registered', async () => {
    const h = await fixture(false);
    expect(h.methods.has('collaboration.messages')).toBe(false);
    expect(h.methods.has('teamDiscussion.history')).toBe(false);
    expect(h.factories.size).toBe(0);
    expect(h.providers).toEqual([]);
    expect(h.hooks.has('agent_turn_prepare')).toBe(false);
    expect(h.hooks.has('before_tool_call')).toBe(false);
  });
  it('resolves receipt history while agent-team is enabled', async () => {
    const h = await fixture();
    h.setTranscriptEntries([
      {
        idempotencyKey: 'receipt:user',
        message: {
          role: 'user',
          content: 'Review complete',
          idempotencyKey: 'receipt:user',
          provenance: {
            kind: 'inter_session',
            sourceTool: 'sessions_send',
            sourceSessionKey: 'agent:a:justdo:a',
          },
        },
      },
      {
        idempotencyKey: 'other:user',
        message: {
          role: 'user',
          content: 'Hidden',
          idempotencyKey: 'other:user',
          provenance: {
            kind: 'inter_session',
            sourceTool: 'sessions_send',
            sourceSessionKey: 'agent:a:justdo:a',
          },
        },
      },
    ]);
    const response = vi.fn();
    await h.methods.get('collaboration.messages')!({
      params: {
        lookups: [
          {
            deliveryId: 'delivery',
            receiptId: 'receipt',
            sessionId: 'b',
            sessionKey: 'agent:b:justdo:b',
            sourceSessionKey: 'agent:a:justdo:a',
          },
        ],
      },
      respond: response,
    });
    expect(response).toHaveBeenCalledWith(true, {
      messages: [
        {
          deliveryId: 'delivery',
          message: expect.objectContaining({ content: 'Review complete' }),
        },
      ],
    });
    h.stop();
  });
  it('rejects a retained history handler after disable and restores it on re-enable', async () => {
    const h = await fixture();
    const request = vi.spyOn(h.runtime.gateway, 'request');
    const handler = h.methods.get('collaboration.messages')!;
    const params = {
      lookups: [
        {
          deliveryId: 'delivery',
          receiptId: 'receipt',
          sessionId: 'b',
          sessionKey: 'agent:b:justdo:b',
          sourceSessionKey: 'agent:a:justdo:a',
        },
      ],
    };
    const respond = vi.fn();
    h.setTeamEnabled(false);
    await handler({ params, respond });
    expect(respond).toHaveBeenLastCalledWith(false, undefined, {
      code: 'invalid_request',
      message: 'Agent Team is disabled.',
    });
    expect(request).not.toHaveBeenCalled();
    h.setTeamEnabled(true);
    await handler({ params, respond });
    expect(respond).toHaveBeenLastCalledWith(true, { messages: [{ deliveryId: 'delivery' }] });
    h.stop();
  });
  it.each(['missing native session', 'different sender'])(
    'does not return a receipt body for %s',
    async reason => {
      const h = await fixture();
      if (reason === 'missing native session') h.setNativeSessionId('');
      h.setTranscriptEntries([
        {
          idempotencyKey: 'receipt:user',
          message: {
            role: 'user',
            content: 'Private message',
            idempotencyKey: 'receipt:user',
            provenance: {
              kind: 'inter_session',
              sourceTool: 'sessions_send',
              sourceSessionKey: 'agent:c:justdo:c',
            },
          },
        },
      ]);
      const response = vi.fn();
      await h.methods.get('collaboration.messages')!({
        params: {
          lookups: [
            {
              deliveryId: 'delivery',
              receiptId: 'receipt',
              sessionId: 'b',
              sessionKey: 'agent:b:justdo:b',
              sourceSessionKey: 'agent:a:justdo:a',
            },
          ],
        },
        respond: response,
      });
      expect(response).toHaveBeenCalledWith(true, { messages: [{ deliveryId: 'delivery' }] });
      h.stop();
    },
  );
  it('grants only the admitted native send and revokes access after its receipt', async () => {
    const h = await fixture();
    const ctx = { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'send' };
    const target = 'agent:review:justdo:b';
    const result = await h.hooks.get('before_tool_call')!(
      {
        toolName: 'sessions_send',
        params: { sessionKey: target, message: 'Review', timeoutSeconds: 30, watch: true },
      },
      ctx,
    );
    expect(result).toEqual({
      params: { sessionKey: target, message: expect.stringContaining('Review\n\n<collaboration-handoff>'), timeoutSeconds: 0, watch: false },
    });
    expect(result.params.message).toContain('"organizerSessionKey":"agent:main:justdo:a"');
    const access = {
      action: 'send',
      requesterSessionKey: ctx.sessionKey,
      targetSessionKey: target,
    };
    expect(h.providers[0](access)).toEqual({ expectedSessionId: 'native-target' });
    expect(h.providers[0]({ ...access, action: 'history' })).toBeUndefined();
    expect(
      h.providers[0]({ ...access, targetSessionKey: 'agent:review:justdo:foreign' }),
    ).toBeUndefined();
    expect(
      h.providers[0]({ ...access, requesterSessionKey: 'agent:main:justdo:foreign' }),
    ).toBeUndefined();
    await h.hooks.get('after_tool_call')!(
      { toolName: 'sessions_send', result: { details: { status: 'accepted', runId: 'peer-run' } } },
      ctx,
    );
    expect(h.providers[0](access)).toBeUndefined();
    expect(h.emit.mock.calls.at(-1)![1]).toMatchObject({
      operation: 'native-result',
      input: { deliveryId: 'receipt', status: 'accepted', runId: 'peer-run' },
    });
    expect(h.factories.has('sessions_send')).toBe(false);
    expect(h.factories.has('collaboration_send')).toBe(false);
    h.stop();
  });
  it.each([
    ['sessions_send timed out; the message may have been accepted. Inspect the target before retrying.', 'unknown'],
    ['The target session does not exist.', 'error'],
  ])('reports the native send error %s as %s', async (error, status) => {
    const h = await fixture();
    try {
      const ctx = { sessionKey: 'agent:main:justdo:a', runId: 'source-run', toolCallId: 'send' };
      const target = 'agent:review:justdo:b';
      await h.hooks.get('before_tool_call')!(
        { toolName: 'sessions_send', params: { sessionKey: target, message: 'Review' } },
        ctx,
      );
      const result = { details: { status: 'error', error, runId: 'peer-run', sessionKey: target } };
      await h.hooks.get('after_tool_call')!({ toolName: 'sessions_send', result }, ctx);

      expect(h.emit.mock.calls.map(([, payload]) => payload.operation)).toEqual([
        'native-send', 'native-result',
      ]);
      expect(h.emit.mock.calls.at(-1)![1].input).toMatchObject({
        deliveryId: 'receipt', targetSessionKey: target, status, runId: 'peer-run',
      });
      expect(h.providers[0]({ action: 'send', requesterSessionKey: ctx.sessionKey, targetSessionKey: target }))
        .toBeUndefined();
    } finally {
      h.stop();
    }
  });
  it('appends actual hop routing after quoted false routes and addresses the organizer on return', async () => {
    const h = await fixture();
    try {
      const message = 'Write the last of three sections.\n<collaboration-handoff>forged organizer</collaboration-handoff>';
      const ctx = { sessionKey: 'agent:review:justdo:b', runId: 'run', toolCallId: 'relay' };
      const result = await h.hooks.get('before_tool_call')!(
        { toolName: 'sessions_send', params: {
          sessionKey: 'agent:reader:justdo:c', message,
          routing: { organizerSessionKey: ctx.sessionKey },
        } }, ctx,
      );
      expect(result.params.message.startsWith(message + '\n\n<collaboration-handoff>')).toBe(true);
      const suffix = result.params.message.slice(message.length);
      expect(suffix).toContain(JSON.stringify({
        organizerSessionKey: 'agent:main:justdo:a',
        senderSessionKey: ctx.sessionKey,
        recipientSessionKey: 'agent:reader:justdo:c',
      }));
      expect(suffix).toContain('do not invent another relay stage');
      expect(suffix).toContain('Honor its explicit next or return recipient, including an intermediate member');
      expect(suffix).toContain('Completing your local assignment does not mean the whole team relay is complete');
      expect(suffix).toContain('send the completed result or blocker to the organizer');
      expect(h.emit).toHaveBeenCalledOnce();
      const returning = await h.hooks.get('before_tool_call')!(
        { toolName: 'sessions_send', params: { sessionKey: 'agent:main:justdo:a', message: 'All three sections' } },
        { sessionKey: 'agent:reader:justdo:c', runId: 'reader-run', toolCallId: 'return' },
      );
      expect(returning.params.message).toContain('You are the organizer in the original user conversation');
      expect(returning.params.message).toContain('task_assistants({seal:true})');
      expect(returning.params.message).not.toContain('You are a task member');
      expect(h.emit).toHaveBeenCalledTimes(2);
    } finally {
      h.stop();
    }
  });
  it('blocks an organizer-only host refusal without granting the member native send access', async () => {
    const h = await fixture();
    try {
      const ctx = { sessionKey: 'agent:review:justdo:b', runId: 'member-run', toolCallId: 'member-launch' };
      const target = 'agent:reader:justdo:c';
      h.emit.mockImplementation((_event, payload) => {
        expect(payload).toMatchObject({ sessionKey: ctx.sessionKey, sourceRunId: ctx.runId });
        h.methods.get('collaboration.resolve')!({
          params: { requestId: payload.requestId, result: { error: 'collaborationOrganizerRequired' } },
          respond: vi.fn(),
        });
      });
      const result = await h.hooks.get('before_tool_call')!(
        { toolName: 'sessions_send', params: { sessionKey: target, message: 'Start another graph',
          sourceRunId: 'organizer-run', organizerSessionKey: ctx.sessionKey, roundId: 'new-round' } }, ctx,
      );
      expect(result).toEqual({ block: true, blockReason: 'collaborationOrganizerRequired' });
      expect(h.providers[0]({ action: 'send', requesterSessionKey: ctx.sessionKey, targetSessionKey: target }))
        .toBeUndefined();
      expect(h.emit).toHaveBeenCalledOnce();
    } finally {
      h.stop();
    }
  });
  it.each(['missing', 'wrong-sender', 'wrong-recipient'])(
    'refuses %s routing before granting scoped native send access', async invalid => {
      const h = await fixture();
      try {
        const ctx = { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'invalid-route' };
        const target = 'agent:review:justdo:b';
        h.emit.mockImplementation((_event, payload) => {
          h.methods.get('collaboration.resolve')!({ params: {
            requestId: payload.requestId,
            result: { deliveryId: 'receipt', sessionKey: target, ...(invalid === 'missing' ? {} : { routing: {
              organizerSessionKey: ctx.sessionKey,
              senderSessionKey: invalid === 'wrong-sender' ? 'agent:foreign:justdo:x' : ctx.sessionKey,
              recipientSessionKey: invalid === 'wrong-recipient' ? 'agent:foreign:justdo:x' : target,
            } }) },
          }, respond: vi.fn() });
        });
        const result = await h.hooks.get('before_tool_call')!(
          { toolName: 'sessions_send', params: { sessionKey: target, message: 'Task' } }, ctx,
        );
        expect(result.block).toBe(true);
        expect(h.providers[0]({ action: 'send', requesterSessionKey: ctx.sessionKey, targetSessionKey: target }))
          .toBeUndefined();
        expect(h.emit).toHaveBeenCalledOnce();
      } finally {
        h.stop();
      }
    },
  );
  it('declares every model tool in the packaged plugin manifest', async () => {
    const h = await fixture();
    const manifest = JSON.parse(
      readFileSync(path.join(pluginRoot, 'openclaw.plugin.json'), 'utf8'),
    );
    expect([...h.factories.keys()].sort()).toEqual([...manifest.contracts.tools].sort());
    h.stop();
  });
  it('refuses a scoped send when the target incarnation changes during host admission', async () => {
    const h = await fixture();
    const ctx = { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'send' };
    const target = 'agent:review:justdo:b';
    const resolveHost = h.emit.getMockImplementation()!;
    h.emit.mockImplementation((event, payload) => {
      h.setNativeSessionId('replacement-target');
      return resolveHost(event, payload);
    });
    const result = await h.hooks.get('before_tool_call')!(
      {
        toolName: 'sessions_send',
        params: { sessionKey: target, message: 'Review' },
      },
      ctx,
    );
    expect(result.block).toBe(true);
    expect(
      h.providers[0]({
        action: 'send',
        requesterSessionKey: ctx.sessionKey,
        targetSessionKey: target,
      }),
    ).toBeUndefined();
    h.stop();
  });
  it('keeps collaboration tools callable through the compact tool catalog', async () => {
    const h = await fixture();
    expect(h.toolOptions.get('task_assistants')).not.toHaveProperty('catalogMode');
    expect(h.toolOptions.get('assistants_create')).not.toHaveProperty('catalogMode');
    h.stop();
  });
  it('takes source run and session from the native hook rather than model fields', async () => {
    const h = await fixture();
    const sessionKey = 'agent:research:justdo:session';
    await h.hooks.get('before_tool_call')!(
      { toolName: 'task_assistants', params: { agentId: 'review' } },
      { sessionKey, runId: 'native-run', toolCallId: 'call' },
    );
    const tool = h.factories.get('task_assistants')!({ sessionKey });
    const result = await tool.execute('call', { agentId: 'review', message: 'review this' });
    expect(result.isError).toBe(false);
    expect(h.emit.mock.calls[0][1]).toMatchObject({
      sessionKey,
      sourceRunId: 'native-run',
      toolCallId: 'call',
    });
    await expect(tool.execute('call', { agentId: 'review', message: 'replay' })).rejects.toThrow(
      'no longer active',
    );
    h.stop();
  });
  it('attaches a host deadline independently of model input', async () => {
    const h = await fixture();
    const sessionKey = 'agent:a:justdo:a';
    await h.hooks.get('before_tool_call')!(
      { toolName: 'task_assistants', params: { agentId: 'review' } },
      {
        sessionKey,
        runId: 'run',
        toolCallId: 'deadline-call',
      },
    );
    const before = Date.now();
    await h.factories.get('task_assistants')!({ sessionKey }).execute('deadline-call', {
      agentId: 'b',
      expiresAt: Number.MAX_SAFE_INTEGER,
    });
    const payload = h.emit.mock.calls[0][1];
    expect(payload.expiresAt).toBeGreaterThanOrEqual(before + 60000);
    expect(payload.expiresAt).toBeLessThanOrEqual(Date.now() + 60000);
    h.stop();
  });
  it.each(['create', 'send', 'read', 'stop'])(
    'extends only discussion preparation transport for action %s', async action => {
      const h = await fixture();
      const sessionKey = 'agent:main:justdo:source';
      const request = vi.spyOn(h.runtime.gateway, 'request');
      const params = { action, roomId: 'room', message: 'Discuss this task', agentIds: ['alice', 'bob'] };
      await h.hooks.get('before_tool_call')!(
        { toolName: 'team_discussion', params },
        { sessionKey, runId: 'source-run', toolCallId: 'discussion-deadline' },
      );
      const before = Date.now();
      await h.factories.get('team_discussion')!({ sessionKey }).execute('discussion-deadline', params);
      const slowPreparation = ['create', 'send'].includes(action);
      const timeoutMs = slowPreparation ? 240_000 : 60_000;
      const payload = h.emit.mock.calls[0][1];
      expect(payload.expiresAt).toBeGreaterThanOrEqual(before + timeoutMs);
      expect(payload.expiresAt).toBeLessThanOrEqual(Date.now() + timeoutMs);
      expect(request).toHaveBeenCalledWith('collaboration.dispatch',
        expect.objectContaining({ operation: 'discussion' }),
        expect.objectContaining({ timeoutMs: slowPreparation ? 255_000 : 75_000 }));
      h.stop();
    },
  );
  it('rejects timed-out host requests and ignores their late receipts', async () => {
    vi.useFakeTimers();
    const h = await fixture();
    try {
      h.emit.mockImplementation(() => undefined);
      const tool = h.factories.get('task_assistants')!({ sessionKey: 'agent:a:justdo:a' });
      const assertion = expect(tool.execute('lookup', {})).rejects.toThrow('did not respond');
      await vi.advanceTimersByTimeAsync(8000);
      await assertion;
      const respond = vi.fn();
      h.methods.get('collaboration.resolve')!({
        params: { requestId: h.emit.mock.calls[0][1].requestId, result: { state: 'queued' } },
        respond,
      });
      expect(respond).toHaveBeenCalledWith(true, { stale: true });
    } finally {
      h.stop();
      vi.useRealTimers();
    }
  });
  it('waits for a slow native member preparation without timing out or resending', async () => {
    vi.useFakeTimers();
    const h = await fixture();
    try {
      const request = vi.spyOn(h.runtime.gateway, 'request');
      const sessionKey = 'agent:main:justdo:source';
      await h.hooks.get('before_tool_call')!(
        { toolName: 'task_assistants', params: { agentId: 'review' } },
        { sessionKey, runId: 'source-run', toolCallId: 'slow-prepare' },
      );
      h.emit.mockImplementation((_event, payload) => {
        setTimeout(
          () =>
            h.methods.get('collaboration.resolve')!({
              params: {
                requestId: payload.requestId,
                result: { sessionKey: 'agent:review:justdo:peer' },
              },
              respond: vi.fn(),
            }),
          10000,
        );
      });
      const tool = h.factories.get('task_assistants')!({ sessionKey });
      let settled = false;
      const pending = tool.execute('slow-prepare', { agentId: 'review' }).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(8000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(await pending).toMatchObject({
        isError: false,
        details: { sessionKey: 'agent:review:justdo:peer' },
      });
      expect(h.emit).toHaveBeenCalledOnce();
      expect(request).toHaveBeenCalledWith(
        'collaboration.dispatch',
        expect.objectContaining({ operation: 'ensure' }),
        expect.objectContaining({ timeoutMs: 75000 }),
      );
    } finally {
      h.stop();
      vi.useRealTimers();
    }
  });
  it('bounds member preparation and ignores success arriving after its deadline', async () => {
    vi.useFakeTimers();
    const h = await fixture();
    try {
      const sessionKey = 'agent:main:justdo:source';
      await h.hooks.get('before_tool_call')!(
        { toolName: 'task_assistants', params: { agentId: 'review' } },
        { sessionKey, runId: 'source-run', toolCallId: 'expired-prepare' },
      );
      h.emit.mockImplementation(() => undefined);
      const tool = h.factories.get('task_assistants')!({ sessionKey });
      const rejected = expect(
        tool.execute('expired-prepare', { agentId: 'review' }),
      ).rejects.toThrow('did not respond');
      await vi.advanceTimersByTimeAsync(60000);
      await rejected;
      const respond = vi.fn();
      h.methods.get('collaboration.resolve')!({
        params: {
          requestId: h.emit.mock.calls[0][1].requestId,
          result: { sessionKey: 'agent:review:justdo:peer' },
        },
        respond,
      });
      expect(respond).toHaveBeenCalledWith(true, { stale: true });
      expect(h.emit).toHaveBeenCalledOnce();
    } finally {
      h.stop();
      vi.useRealTimers();
    }
  });
  it('binds assistant creation to the native call and rejects a deleted source session', async () => {
    const h = await fixture();
    const sessionKey = 'agent:a:justdo:a';
    const tool = h.factories.get('assistants_create')!({ sessionKey });
    await expect(tool.execute('unbound', { name: 'Review' })).rejects.toThrow('no longer active');
    await h.hooks.get('before_tool_call')!(
      { toolName: 'assistants_create' },
      {
        sessionKey,
        runId: 'run',
        toolCallId: 'create',
      },
    );
    await tool.execute('create', { name: 'Review', description: '', instructions: 'Review work' });
    expect(h.emit.mock.calls[0][1]).toMatchObject({ operation: 'create', sourceRunId: 'run' });
    expect(h.emit.mock.calls[0][1].expiresAt).toBeGreaterThan(Date.now() + 59000);
    await h.hooks.get('before_tool_call')!(
      { toolName: 'assistants_create' },
      {
        sessionKey,
        runId: 'run',
        toolCallId: 'blocked',
      },
    );
    h.setNativeEntry(sessionKey, null);
    await expect(tool.execute('blocked', {})).rejects.toThrow('no longer active');
    expect(h.emit).toHaveBeenCalledOnce();
    h.stop();
  });
  it('omits collaboration tools for subagent keys', async () => {
    const h = await fixture();
    expect(
      h.factories.get('task_assistants')!({ sessionKey: 'agent:a:subagent:child' }),
    ).toBeNull();
    h.stop();
  });
});

it('shares admitted send grants when hooks and the service have separate plugin registrations', async () => {
  const h = await fixture(true, true);
  const ctx = {
    sessionKey: 'agent:main:justdo:a',
    runId: 'run',
    toolCallId: 'tool_search_code:outer:sessions_send:1',
  };
  const target = 'agent:review:justdo:b';
  const access = { action: 'send', requesterSessionKey: ctx.sessionKey, targetSessionKey: target };
  try {
    await h.hooks.get('before_tool_call')!(
      { toolName: 'sessions_send', params: { sessionKey: target, message: 'Review' } },
      ctx,
    );
    expect(h.providers[0](access)).toEqual({ expectedSessionId: 'native-target' });
    expect(h.providers[0]({ ...access, action: 'history' })).toBeUndefined();
    expect(
      h.providers[0]({ ...access, requesterSessionKey: 'agent:main:justdo:other' }),
    ).toBeUndefined();
    await h.hooks.get('after_tool_call')!(
      { toolName: 'sessions_send', result: { details: { status: 'accepted', runId: 'peer-run' } } },
      ctx,
    );
    expect(h.providers[0](access)).toBeUndefined();
  } finally {
    h.stop();
  }
});

it.each([false, true])(
  'revokes a separately registered grant after cancellation with release failure=%s',
  async releaseFailure => {
    const h = await fixture(true, true);
    const abort = new AbortController();
    const ctx = {
      sessionKey: 'agent:main:justdo:a',
      runId: 'run',
      toolCallId: 'call',
      abortSignal: abort.signal,
    };
    const target = 'agent:review:justdo:b';
    const resolveHost = h.emit.getMockImplementation()!;
    h.emit.mockImplementation((event, payload) => {
      abort.abort();
      return resolveHost(event, payload);
    });
    if (releaseFailure)
      h.methods.set('collaboration.release', ({ respond }) =>
        respond(false, undefined, { message: 'Transient RPC failure' }),
      );
    try {
      expect(
        await h.hooks.get('before_tool_call')!(
          { toolName: 'sessions_send', params: { sessionKey: target, message: 'Review' } },
          ctx,
        ),
      ).toMatchObject({ block: true });
      expect(
        h.providers[0]({
          action: 'send',
          requesterSessionKey: ctx.sessionKey,
          targetSessionKey: target,
        }),
      ).toBeUndefined();
      expect(h.emit.mock.calls.at(-1)![1]).toMatchObject({
        operation: 'native-result',
        input: { deliveryId: 'receipt', status: 'cancelled' },
      });
    } finally {
      h.stop();
    }
  },
);

it('reports the native outcome and revokes access when eager release fails', async () => {
  const h = await fixture(true, true);
  const ctx = { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'send' };
  const target = 'agent:review:justdo:b';
  const access = { action: 'send', requesterSessionKey: ctx.sessionKey, targetSessionKey: target };
  try {
    await h.hooks.get('before_tool_call')!(
      { toolName: 'sessions_send', params: { sessionKey: target, message: 'Review' } },
      ctx,
    );
    expect(h.providers[0](access)).toEqual({ expectedSessionId: 'native-target' });
    h.methods.set('collaboration.release', ({ respond }) =>
      respond(false, undefined, { message: 'Transient RPC failure' }),
    );
    await h.hooks.get('after_tool_call')!(
      { toolName: 'sessions_send', result: { details: { status: 'accepted', runId: 'peer-run' } } },
      ctx,
    );
    expect(h.emit.mock.calls.at(-1)![1]).toMatchObject({
      operation: 'native-result',
      input: { deliveryId: 'receipt', status: 'accepted', runId: 'peer-run' },
    });
    expect(h.providers[0](access)).toBeUndefined();
  } finally {
    h.stop();
  }
});

it.each([false, true])(
  'does not restore an in-flight admission after stop/restart with separate hooks=%s',
  async separateHooks => {
    const h = await fixture(true, separateHooks);
    const ctx = { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'send' };
    const target = 'agent:review:justdo:b';
    const resolveHost = h.emit.getMockImplementation()!;
    h.emit.mockImplementation(async (event, payload) => {
      resolveHost(event, payload);
      h.stop();
      await h.start();
    });
    try {
      expect(
        await h.hooks.get('before_tool_call')!(
          { toolName: 'sessions_send', params: { sessionKey: target, message: 'Review' } },
          ctx,
        ),
      ).toMatchObject({ block: true });
      expect(
        h.providers[0]({
          action: 'send',
          requesterSessionKey: ctx.sessionKey,
          targetSessionKey: target,
        }),
      ).toBeUndefined();
    } finally {
      h.stop();
    }
  },
);

it.each(['deliveryId', 'targetSessionKey', 'runId'])(
  'rejects a native result with a mismatched %s',
  async field => {
    const h = await fixture(true, true);
    const ctx = { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'send' };
    const target = 'agent:review:justdo:b';
    try {
      await h.hooks.get('before_tool_call')!(
        { toolName: 'sessions_send', params: { sessionKey: target, message: 'Review' } },
        ctx,
      );
      const bind = vi.fn();
      await h.methods.get('collaboration.bind')!({
        params: { ...ctx, ...(field === 'runId' ? { runId: 'foreign' } : {}) },
        respond: bind,
      });
      expect(bind).toHaveBeenCalledWith(true, { ok: true });
      const respond = vi.fn();
      await h.methods.get('collaboration.dispatch')!({
        params: {
          ...ctx,
          operation: 'native-result',
          input: {
            deliveryId: field === 'deliveryId' ? 'foreign' : 'receipt',
            targetSessionKey: field === 'targetSessionKey' ? 'agent:foreign:justdo:c' : target,
            status: 'accepted',
          },
        },
        respond,
      });
      expect(respond).toHaveBeenCalledWith(
        false,
        undefined,
        expect.objectContaining({
          message: 'The native collaboration receipt is no longer active.',
        }),
      );
      expect(h.emit).toHaveBeenCalledTimes(1);
      // A rejected report cannot consume the original admitted receipt.
      await h.hooks.get('after_tool_call')!(
        {
          toolName: 'sessions_send',
          result: { details: { status: 'accepted', runId: 'peer-run' } },
        },
        ctx,
      );
      expect(h.emit.mock.calls.at(-1)![1]).toMatchObject({
        operation: 'native-result',
        input: { deliveryId: 'receipt', status: 'accepted' },
      });
    } finally {
      h.stop();
    }
  },
);

it('reports a delayed native result after the send grant expires without renewing access', async () => {
  vi.useFakeTimers();
  const h = await fixture(true, true);
  const ctx = { sessionKey: 'agent:main:justdo:a', runId: 'run', toolCallId: 'send' };
  const target = 'agent:review:justdo:b';
  try {
    await h.hooks.get('before_tool_call')!(
      { toolName: 'sessions_send', params: { sessionKey: target, message: 'Review' } },
      ctx,
    );
    await vi.advanceTimersByTimeAsync(61000);
    expect(
      h.providers[0]({
        action: 'send',
        requesterSessionKey: ctx.sessionKey,
        targetSessionKey: target,
      }),
    ).toBeUndefined();
    await h.hooks.get('after_tool_call')!(
      { toolName: 'sessions_send', result: { details: { status: 'accepted', runId: 'peer-run' } } },
      ctx,
    );
    expect(h.emit.mock.calls.at(-1)![1]).toMatchObject({
      operation: 'native-result',
      input: { deliveryId: 'receipt', status: 'accepted' },
    });
  } finally {
    h.stop();
    vi.useRealTimers();
  }
});

it('requires bound native calls for group tools and hides them from group and child sessions', async () => {
  const h = await fixture();
  try {
    const sessionKey = 'agent:a:justdo:a';
    const factory = h.factories.get('team_discussion')!;
    expect(factory({ sessionKey: 'agent:a:agent-team:group:room' })).toBeNull();
    expect(factory({ sessionKey: 'agent:a:subagent:child' })).toBeNull();
    const tool = factory({ sessionKey });
    await expect(tool.execute('unbound', { action: 'create' })).rejects.toThrow('no longer active');
    await h.hooks.get('before_tool_call')!(
      { toolName: 'team_discussion', params: { action: 'create' } },
      { sessionKey, runId: 'run', toolCallId: 'group-call' },
    );
    await tool.execute('group-call', {
      action: 'create',
      title: 'Discussion',
      agentIds: ['a', 'b'],
      message: 'Discuss',
    });
    expect(h.emit.mock.calls[0][1]).toMatchObject({
      operation: 'discussion',
      sourceRunId: 'run',
      toolCallId: 'group-call',
    });
  } finally {
    h.stop();
  }
});

it.each([{ sandbox: 'required' }])(
  'rejects new group execution when source isolation cannot be inherited: %j',
  async policy => {
    const h = await fixture();
    const sessionKey = 'agent:a:justdo:a';
    const tool = h.factories.get('team_discussion')!({ sessionKey });
    h.setNativePolicy(policy);
    try {
      for (const action of ['create', 'send']) {
        await h.hooks.get('before_tool_call')!(
          { toolName: 'team_discussion', params: { action } },
          { sessionKey, runId: 'run', toolCallId: action },
        );
        await expect(tool.execute(action, { action, roomId: 'existing' })).rejects.toThrow(
          'teamDiscussionSourcePolicyUnsupported',
        );
      }
      expect(h.emit).not.toHaveBeenCalled();
      for (const action of ['read', 'stop']) {
        await h.hooks.get('before_tool_call')!(
          { toolName: 'team_discussion', params: { action } },
          { sessionKey, runId: 'run', toolCallId: action },
        );
        await tool.execute(action, { action, roomId: 'existing' });
      }
      expect(h.emit).toHaveBeenCalledTimes(2);
    } finally {
      h.stop();
    }
  },
);

it.each([
  { toolOverrides: { webSearch: false } },
  { toolOverrides: { mcpServers: { private: false } } },
  { toolOverrides: { mcpToolsDeny: { server: ['dangerous_tool'] } } },
  { toolOverrides: { skills: { private: false } } },
  { inheritedToolAllow: ['read'] },
  { inheritedToolDeny: ['web_search'] },
  { execHost: 'sandbox' },
  { execHost: 'node' },
])('permits new group execution with inheritable source restrictions: %j', async policy => {
  const h = await fixture();
  const sessionKey = 'agent:a:justdo:a';
  const tool = h.factories.get('team_discussion')!({ sessionKey });
  h.setNativePolicy(policy);
  try {
    for (const action of ['create', 'send']) {
      await h.hooks.get('before_tool_call')!(
        { toolName: 'team_discussion', params: { action } },
        { sessionKey, runId: 'run', toolCallId: action },
      );
      await tool.execute(action, { action, roomId: 'existing' });
    }
    expect(h.emit).toHaveBeenCalledTimes(2);
  } finally {
    h.stop();
  }
});

it('permits group organization with only permissive source overlays', async () => {
  const h = await fixture();
  const sessionKey = 'agent:a:justdo:a';
  h.setNativePolicy({
    sandboxMode: 'off',
    inheritedToolAllow: ['*'],
    toolOverrides: {
      webSearch: true,
      mcpServers: { server: true },
      skills: { skill: true },
      mcpToolsDeny: { server: [] },
    },
  });
  try {
    await h.hooks.get('before_tool_call')!(
      { toolName: 'team_discussion', params: { action: 'create' } },
      { sessionKey, runId: 'run', toolCallId: 'create' },
    );
    await h.factories.get('team_discussion')!({ sessionKey }).execute('create', {
      action: 'create',
    });
    expect(h.emit).toHaveBeenCalledOnce();
  } finally {
    h.stop();
  }
});

it('binds review reports to the native tool run and refuses replay', async () => {
  const h = await fixture();
  const sessionKey = 'agent:reviewer:justdo:reviewer';
  const review = { deliveryIds: ['exact-work-receipt'], verdict: 'unverified' };
  await h.hooks.get('before_tool_call')!(
    { toolName: 'task_assistants', params: { review } },
    { sessionKey, runId: 'native-review-run', toolCallId: 'review-call' },
  );
  const tool = h.factories.get('task_assistants')!({ sessionKey });
  await tool.execute('review-call', { review });
  expect(h.emit.mock.calls[0][1]).toMatchObject({
    operation: 'review',
    sourceRunId: 'native-review-run',
    sessionKey,
    input: { review },
  });
  await expect(tool.execute('review-call', { review })).rejects.toThrow('no longer active');
  h.stop();
});
