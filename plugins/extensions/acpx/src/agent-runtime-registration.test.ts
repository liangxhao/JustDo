import { expect, it, vi } from 'vitest';

import { registerManagedAgentHarnesses } from './agent-runtime-registration.js';

it.each([
  ['opencode', 'internal/tool-model'],
  ['deepseek-harness', '["deepseek-official","deepseek-flash"]'],
  ['hermes', 'custom:tool-model'],
] as const)('publishes the exact isolated model for %s in both Team modes', async (target, modelId) => {
  const config = { acp: { allowedAgents: [target] },
    plugins: { entries: { acpx: { config: { permissionMode: 'approve-all' } } } } };
  const registerAgentHarness = vi.fn();
  let currentModelId: string = modelId;
  const createHarnessRuntime = vi.fn(async () => ({
    managedHarnessPolicy: { target, modelId, cliVersion: 'verified', adapterVersion: 'native-acp', policyVersion: 1 },
    ensureSession: async () => ({ sessionKey: 'catalog-only' }),
    getStatus: async () => ({ models: { currentModelId, availableModels: [
      { modelId, name: 'Configured model' }, { modelId: 'unrelated-model', name: 'Unrelated model' },
    ] } }),
    close: async () => {}, shutdown: async () => {},
  }));
  const registry = registerManagedAgentHarnesses({
    registerAgentHarness, lifecycle: {}, runtime: { config: { current: () => config } },
  } as never, async () => ({ createHarnessRuntime }) as never);
  const runtimeId = `acp-${target}`;
  const row = () => registry.list().find(input => input.runtimeId === runtimeId);
  const harness = registerAgentHarness.mock.calls.find(([input]) => input.id === runtimeId)?.[0];
  expect(harness).toMatchObject({
    executionEnvironment: 'host-only', conversationToolPolicySupport: 'exact', workspaceOnlyFileAccessSupport: 'exact',
  });
  const catalog = () => harness.loadModelCatalog({ config });
  expect(row()).toMatchObject({
    registered: true, verifiedUseCases: [], potentialUseCases: ['conversation', 'collaboration', 'discussion'],
  });
  expect(row()).not.toHaveProperty('verifiedDiscussionModelIds');
  expect(createHarnessRuntime).not.toHaveBeenCalled();

  await expect(registry.resolve({ runtimeId, model: { kind: 'runtime-default' } })).resolves.toMatchObject({
    modelRef: `${runtimeId}/${modelId}`, verifiedUseCases: ['conversation', 'collaboration', 'discussion'],
  });
  expect(row()).toMatchObject({ permissionModes: ['full'], verifiedDiscussionModelIds: [modelId] });
  expect(row()).not.toHaveProperty('discussionDefaultModelId');
  expect((await catalog()).entries).toEqual([
    { provider: runtimeId, id: modelId, name: 'Configured model', nativeRuntime: runtimeId },
  ]);

  currentModelId = 'unrelated-model';
  await expect(registry.resolve({ runtimeId, model: { kind: 'runtime-default' } }))
    .rejects.toThrow('did not confirm its fixed model');
  expect((await catalog()).entries).toEqual([]);
  expect(row()).not.toHaveProperty('verifiedDiscussionModelIds');
});

it('returns discussion qualification for the selected attested model without promoting sibling models or older CLIs', async () => {
  let cliVersion = 'codex-cli 0.166.0-alpha.5.1';
  const registry = registerManagedAgentHarnesses({ registerAgentHarness: () => {}, lifecycle: {},
    runtime: { config: { current: () => ({ acp: { allowedAgents: ['codex', 'claude'] },
      plugins: { entries: { acpx: { config: { permissionMode: 'approve-all' } } } } }) } } } as never,
  async () => ({ createHarnessRuntime: async ({ target }: { target: 'codex' | 'claude' }) => ({
    managedHarnessPolicy: { target, policyVersion: 1, adapterVersion: target === 'codex' ? '2.1.1' : '0.85.1',
      cliVersion: target === 'codex' ? cliVersion : '2.1.259 (Claude Code)' },
    ensureSession: async () => ({ sessionKey: 'catalog' }),
    getStatus: async () => ({ models: { currentModelId: target === 'codex' ? 'gpt-5.4' : 'sonnet',
      availableModels: (target === 'codex' ? ['gpt-5.4'] : ['sonnet', 'opus']).map(modelId => ({ modelId, name: modelId })) } }),
    close: async () => {}, shutdown: async () => {},
  }) }) as never);
  expect((await registry.resolve({ runtimeId: 'acp-codex', model: { kind: 'native', id: 'gpt-5.4' } })).verifiedUseCases)
    .toEqual(['conversation', 'collaboration']);
  cliVersion = 'codex-cli 0.166.0-alpha.6';
  const discussion = { runtimeId: 'acp-codex', model: { kind: 'native', id: 'gpt-5.4' },
    reuseVerifiedModelFor: 'discussion' } as const;
  const upgraded = await registry.resolve(discussion);
  expect(upgraded.verifiedUseCases).toContain('discussion');
  expect(upgraded).not.toHaveProperty('reused');
  await expect(registry.resolve(discussion)).resolves.toMatchObject({ reused: true });
  expect((await registry.resolve({ runtimeId: 'acp-claude', model: { kind: 'native', id: 'sonnet' } })).verifiedUseCases)
    .toContain('discussion');
  expect((await registry.resolve({ runtimeId: 'acp-claude', model: { kind: 'native', id: 'opus' } })).verifiedUseCases)
    .toEqual(['conversation', 'collaboration']);
  expect(registry.list().find(runtime => runtime.runtimeId === 'acp-claude')).toMatchObject({
    verifiedUseCases: ['conversation', 'collaboration', 'discussion'],
    verifiedDiscussionModelIds: ['sonnet'],
  });
});

it('publishes qualification only after actual native policy transport and model resolution, then drops it on failure', async () => {
  const registerAgentHarness = vi.fn();
  let broken = false;
  let externalPermission = 'approve-all';
  let currentModelId = 'exact-default';
  const current = () => ({
    acp: { allowedAgents: ['claude'] },
    plugins: { entries: { acpx: { config: { permissionMode: externalPermission } } } },
  });
  const close = vi.fn(async () => {});
  const shutdown = vi.fn(async () => {});
  const createHarnessRuntime = vi.fn(async () => {
    if (broken) throw new Error('unverified CLI');
    return {
      ensureSession: async () => ({ sessionKey: 'catalog-owned' }),
      getStatus: async () => ({
        models: {
          currentModelId,
          availableModels: [{ modelId: 'exact-default', name: 'Internal Claude' }],
        },
      }),
      close,
      shutdown,
    };
  });
  const registry = registerManagedAgentHarnesses(
    {
      lifecycle: {},
      runtime: { config: { current } },
      registerAgentHarness,
    } as never,
    async () => ({ createHarnessRuntime }) as never,
  );
  expect(registry.list()[0]).toMatchObject({
    registered: true,
    verifiedUseCases: [],
    permissionModes: [],
    potentialUseCases: ['conversation', 'collaboration', 'discussion'],
    potentialPermissionModes: ['full'],
    discussionDefaultModelId: 'sonnet',
  });
  expect(registry.list()[1]).not.toHaveProperty('potentialUseCases');
  expect(createHarnessRuntime).not.toHaveBeenCalled();
  await expect(
    registry.resolve({ runtimeId: 'acp-claude', model: { kind: 'runtime-default' } }),
  ).resolves.toMatchObject({
    modelRef: 'acp-claude/exact-default',
    verifiedUseCases: ['conversation', 'collaboration'],
    permissionModes: ['full'],
  });
  expect(close).toHaveBeenCalledOnce();
  expect(shutdown).toHaveBeenCalledOnce();
  await expect(registry.resolve({ runtimeId: 'acp-claude',
    model: { kind: 'native', id: 'exact-default' }, reuseVerifiedModelFor: 'conversation',
  })).resolves.toMatchObject({ modelRef: 'acp-claude/exact-default', reused: true });
  expect(createHarnessRuntime).toHaveBeenCalledOnce();
  expect(
    registerAgentHarness.mock.calls[0][0].supports({
      requestedRuntime: 'acp-claude',
      provider: 'acp-claude',
      modelId: 'exact-default',
      modelProvider: { endpointOverrides: 'absent', requestTransportOverrides: 'absent' },
    }),
  ).toEqual({ supported: true, priority: 100 });
  await expect(
    registry.resolve({
      runtimeId: 'acp-claude',
      model: { kind: 'native', id: 'unknown-selection' },
      reuseVerifiedModelFor: 'conversation',
    }),
  ).rejects.toThrow('cannot be resolved');
  expect(createHarnessRuntime).toHaveBeenCalledTimes(2);
  currentModelId = 'default';
  await expect(
    registry.resolve({
      runtimeId: 'acp-claude',
      model: { kind: 'runtime-default' },
    }),
  ).rejects.toThrow('cannot be resolved');
  expect(registry.list()[0].verifiedUseCases).toContain('conversation');
  expect(
    registerAgentHarness.mock.calls[0][0].supports({
      requestedRuntime: 'acp-claude',
      provider: 'acp-claude',
      modelId: 'exact-default',
      modelProvider: { endpointOverrides: 'absent', requestTransportOverrides: 'absent' },
    }).supported,
  ).toBe(true);
  expect((await registerAgentHarness.mock.calls[0][0].loadModelCatalog({ config: current() })).entries).toMatchObject([
    { provider: 'acp-claude', id: 'exact-default' },
  ]);
  expect(
    registerAgentHarness.mock.calls[0][0].supports({
      requestedRuntime: 'acp-claude',
      provider: 'acp-claude',
      modelId: 'not-in-native-catalog',
      modelProvider: { endpointOverrides: 'absent', requestTransportOverrides: 'absent' },
    }).supported,
  ).toBe(false);
  expect(
    registerAgentHarness.mock.calls[0][0].supports({
      requestedRuntime: 'acp-claude',
      provider: 'acp-claude',
      modelId: 'exact-default',
      modelProvider: { endpointOverrides: 'present' },
    }).supported,
  ).toBe(false);
  broken = true;
  await expect(
    registry.resolve({ runtimeId: 'acp-claude', model: { kind: 'native', id: 'exact-default' } }),
  ).rejects.toThrow('unverified CLI');
  expect(registry.list()[0].verifiedUseCases).toEqual([]);
  expect(
    registry.describeRun({ runtimeId: 'acp-claude', sessionKey: 'a', sessionId: 'b', runId: 'c' }),
  ).toMatchObject({ active: false, proven: false });
  externalPermission = 'approve-reads';
  expect(registry.list()[0].reason).toBe('target-permission-restriction');
  expect(registry.list()[0]).not.toHaveProperty('potentialUseCases');
  await expect(
    registry.resolve({ runtimeId: 'acp-claude', model: { kind: 'native', id: 'exact-default' } }),
  ).rejects.toThrow('unavailable');
});

it('joins a pending native discovery factory when its registered harness is disposed', async () => {
  const registerAgentHarness = vi.fn();
  let release!: (runtime: unknown) => void;
  const runtimeReady = new Promise(resolve => {
    release = resolve;
  });
  const createHarnessRuntime = vi.fn(() => runtimeReady);
  const registry = registerManagedAgentHarnesses(
    {
      lifecycle: {},
      runtime: {
        config: {
          current: () => ({
            acp: { allowedAgents: ['claude'] },
            plugins: { entries: { acpx: { config: { permissionMode: 'approve-all' } } } },
          }),
        },
      },
      registerAgentHarness,
    } as never,
    async () => ({ createHarnessRuntime }) as never,
  );
  const resolving = registry.resolve({
    runtimeId: 'acp-claude',
    model: { kind: 'native', id: 'sonnet' },
  });
  const failed = expect(resolving).rejects.toThrow('retired');
  await vi.waitFor(() => expect(createHarnessRuntime).toHaveBeenCalledOnce());
  let disposed = false;
  const disposing = registerAgentHarness.mock.calls[0][0].dispose().then(() => {
    disposed = true;
  });
  await Promise.resolve();
  expect(disposed).toBe(false);
  const ensureSession = vi.fn();
  const shutdown = vi.fn(async () => {});
  release({ ensureSession, shutdown });
  await failed;
  await disposing;
  expect(ensureSession).not.toHaveBeenCalled();
  expect(shutdown).toHaveBeenCalled();
  expect(registry.list()[0].verifiedUseCases).toEqual([]);
});

it('rejects a Codex model outside the verified native policy without launching or revoking it', async () => {
  const createHarnessRuntime = vi.fn(async () => ({
    ensureSession: async () => ({ sessionKey: 'catalog-codex' }),
    getStatus: async () => ({
      models: {
        currentModelId: 'gpt-5.4',
        availableModels: [{ modelId: 'gpt-5.4', name: 'Native Codex' }],
      },
    }),
    close: async () => {},
    shutdown: async () => {},
  }));
  const registry = registerManagedAgentHarnesses(
    {
      lifecycle: {},
      runtime: {
        config: {
          current: () => ({
            acp: { allowedAgents: ['codex'] },
            plugins: { entries: { acpx: { config: { permissionMode: 'approve-all' } } } },
          }),
        },
      },
      registerAgentHarness: () => {},
    } as never,
    async () => ({ createHarnessRuntime }) as never,
  );
  await registry.resolve({ runtimeId: 'acp-codex', model: { kind: 'native', id: 'gpt-5.4' } });
  await expect(
    registry.resolve({ runtimeId: 'acp-codex', model: { kind: 'native', id: 'unsupported' } }),
  ).rejects.toThrow('cannot be resolved');
  expect(createHarnessRuntime).toHaveBeenCalledOnce();
  expect(registry.list().find(row => row.runtimeId === 'acp-codex')?.verifiedUseCases).toContain(
    'conversation',
  );
});

it('publishes settled native model evidence across registrations only for the current backend and policy', async () => {
  const runtimeId = 'acp-claude';
  const modelId = 'sonnet';
  const backend = {};
  let readerBackend = backend;
  const writerConfig = { permissionMode: 'approve-all', claudeExecutable: 'configured-claude' };
  let readerConfig = { claudeExecutable: 'configured-claude', permissionMode: 'approve-all' };
  const closed = Promise.withResolvers<void>();
  const close = vi.fn(() => closed.promise);
  const getWriterRuntime = vi.fn(async () => ({
    createHarnessRuntime: async () => ({
      managedHarnessPolicy: {
        target: 'claude', cliVersion: '2.1.259 (Claude Code)', adapterVersion: '0.85.1',
        policyVersion: 1,
      },
      ensureSession: async () => ({ sessionKey: 'native-catalog' }),
      getStatus: async () => ({
        models: {
          currentModelId: modelId,
          availableModels: [
            { modelId, name: 'Native Sonnet' },
            { modelId: 'default', name: 'Native default' },
          ],
        },
      }),
      close,
      shutdown: async () => {},
    }),
  }));
  const getReaderRuntime = vi.fn(async () => {
    throw new Error('The catalog reader has no discovery transport.');
  });
  const register = (
    config: () => typeof writerConfig,
    getRuntime: typeof getWriterRuntime | typeof getReaderRuntime,
    getBackend: () => object,
  ) => {
    const registerAgentHarness = vi.fn();
    const current = () => ({
      acp: { allowedAgents: ['claude'] },
      plugins: { entries: { acpx: { config: config() } } },
    });
    const registry = registerManagedAgentHarnesses({
      registerAgentHarness,
      lifecycle: {},
      runtime: { config: { current } },
    } as never, getRuntime as never, getBackend);
    const harness = registerAgentHarness.mock.calls.find(([candidate]) => candidate.id === runtimeId)![0];
    return { registry, harness, loadCatalog: () => harness.loadModelCatalog({ config: current() }) };
  };
  const writer = register(() => writerConfig, getWriterRuntime, () => backend);
  const reader = register(() => readerConfig, getReaderRuntime, () => readerBackend);
  const catalog = [{ provider: runtimeId, id: modelId, name: 'Native Sonnet', nativeRuntime: runtimeId }];
  const discussionModels = () => reader.registry.list().find(row => row.runtimeId === runtimeId)?.verifiedDiscussionModelIds;
  const context = {
    requestedRuntime: runtimeId,
    provider: runtimeId,
    modelId,
    modelProvider: { endpointOverrides: 'absent', requestTransportOverrides: 'absent' },
  };
  const resolving = writer.registry.resolve({ runtimeId, model: { kind: 'runtime-default' } });
  try {
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(await reader.loadCatalog()).toMatchObject({ entries: [] });
    expect(discussionModels()).toBeUndefined();
    expect(reader.harness.supports(context).supported).toBe(false);
  } finally {
    closed.resolve();
    await resolving;
  }

  expect(await reader.loadCatalog()).toMatchObject({ entries: catalog });
  expect(discussionModels()).toEqual([modelId]);
  expect(reader.harness.supports(context).supported).toBe(true);
  expect(reader.harness.supports({ ...context, modelId: 'another-model' }).supported).toBe(false);
  readerConfig = { ...readerConfig, claudeExecutable: 'changed-claude' };
  expect(await reader.loadCatalog()).toMatchObject({ entries: [] });
  expect(discussionModels()).toBeUndefined();
  expect(reader.harness.supports(context).supported).toBe(false);
  readerConfig = { ...readerConfig, claudeExecutable: writerConfig.claudeExecutable };
  readerBackend = {};
  expect(await reader.loadCatalog()).toMatchObject({ entries: [] });
  expect(discussionModels()).toBeUndefined();
  expect(reader.harness.supports(context).supported).toBe(false);

  readerBackend = backend;
  await expect(reader.registry.resolve({ runtimeId, model: { kind: 'runtime-default' } }))
    .rejects.toThrow('The catalog reader has no discovery transport.');
  expect(await reader.loadCatalog()).toMatchObject({ entries: [] });
  expect(await writer.loadCatalog()).toMatchObject({ entries: [] });
  expect(reader.harness.supports(context).supported).toBe(false);
  expect(writer.harness.supports(context).supported).toBe(false);
  await writer.registry.resolve({ runtimeId, model: { kind: 'runtime-default' } });
  expect(await reader.loadCatalog()).toMatchObject({ entries: catalog });

  const successor = register(() => readerConfig, getReaderRuntime, () => readerBackend);
  await reader.harness.dispose();
  expect(await successor.loadCatalog()).toMatchObject({ entries: catalog });
  await writer.harness.dispose();
  expect(await successor.loadCatalog()).toMatchObject({ entries: [] });
  expect(successor.harness.supports(context).supported).toBe(false);
  expect(getReaderRuntime).toHaveBeenCalledOnce();
  await successor.harness.dispose();
});
