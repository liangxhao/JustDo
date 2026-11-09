import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { setLanguage } from '../../core/i18n';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const credential = vi.hoisted(() => vi.fn());
vi.mock('../../providers/builtinModelCredential', () => ({
  getActiveBuiltinModelCredential: credential,
}));

const providers = {
  custom_0: {
    enabled: true,
    apiKey: 'test-key',
    baseUrl: 'https://example.test',
    displayName: 'acme',
    models: [{ id: 'custom-model' }],
  },
  openai: {
    enabled: true,
    apiKey: 'test-key',
    baseUrl: 'https://example.test',
    models: [{ id: 'new-model' }, { id: 'review-model' }],
  },
};

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

import { registerDefaultModelHandlers } from './defaultModel';

describe('default model IPC', () => {
  const updateAgent = vi.fn();
  const syncOpenClawConfig = vi.fn();
  let appConfig: Record<string, unknown>;
  afterEach(() => setLanguage('zh'));

  beforeEach(() => {
    handlers.clear();
    setLanguage('zh');
    updateAgent.mockReset();
    syncOpenClawConfig.mockReset();
    syncOpenClawConfig.mockResolvedValue({ success: true });
    credential.mockReset();
    appConfig = { providers: structuredClone(providers) };

    registerDefaultModelHandlers({
      getStore: () =>
        ({
          get: () => appConfig,
          set: (_key: string, value: Record<string, unknown>) => {
            appConfig = value;
          },
        }) as never,
      getCoworkStore: () =>
        ({
          getAgent: () => ({ id: 'main', model: 'custom_0/old-model' }),
          updateAgent,
        }) as never,
      syncOpenClawConfig,
    });
  });

  test('persists main selection in app config and clears its legacy profile override', async () => {
    const result = await handlers.get('config:setDefaultModel')?.(
      {},
      {
        modelId: 'custom-model',
        providerKey: 'custom_0',
        modelRef: 'acme/custom-model',
        agentId: 'main',
      },
    );

    expect(result).toEqual({ success: true });
    expect(updateAgent).toHaveBeenCalledWith('main', { model: '' });
    expect(appConfig).toMatchObject({
      model: {
        defaultModel: 'custom-model',
        defaultModelProvider: 'custom_0',
      },
    });
  });

  test.each(['main', 'review'])('keeps the saved %s preference when runtime application is pending', async agentId => {
    appConfig = {
      providers,
      model: { defaultModel: 'old-model', defaultModelProvider: 'custom_0' },
    };
    syncOpenClawConfig.mockResolvedValueOnce({
      success: false, configSynced: false, modelDefaultsApplicationPending: true,
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await handlers.get('config:setDefaultModel')?.(
        {},
        { modelId: 'new-model', providerKey: 'openai', agentId },
      );
      expect(result).toEqual({ success: true });
      expect(appConfig.model).toEqual(agentId === 'main'
        ? { defaultModel: 'new-model', defaultModelProvider: 'openai' }
        : { defaultModel: 'old-model', defaultModelProvider: 'custom_0' });
      expect(updateAgent).toHaveBeenCalledExactlyOnceWith(agentId, {
        model: agentId === 'main' ? '' : 'openai/new-model',
      });
      expect(syncOpenClawConfig).toHaveBeenCalledExactlyOnceWith({ reason: 'default-model-change' });
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  test.each([false, true])('restores app selection and metadata on publication failure (rollback pending: %s)', async rollbackPending => {
    appConfig = {
      providers,
      model: { defaultModel: 'old-model', defaultModelProvider: 'custom_0' },
      theme: 'dark',
    };
    syncOpenClawConfig.mockResolvedValueOnce({ success: false, error: 'sync rejected' });
    if (rollbackPending) syncOpenClawConfig.mockResolvedValueOnce({
      success: false, modelDefaultsApplicationPending: true,
    });
    const result = await handlers.get('config:setDefaultModel')?.(
      {},
      { modelId: 'new-model', providerKey: 'openai', agentId: 'main' },
    );
    expect(result).toEqual({ success: false, error: 'sync rejected' });
    expect(appConfig).toEqual({
      providers,
      model: { defaultModel: 'old-model', defaultModelProvider: 'custom_0' },
      theme: 'dark',
    });
    expect(updateAgent).toHaveBeenNthCalledWith(1, 'main', { model: '' });
    expect(updateAgent).toHaveBeenNthCalledWith(2, 'main', { model: 'custom_0/old-model' });
    expect(syncOpenClawConfig).toHaveBeenLastCalledWith({
      reason: 'default-model-change-rollback',
    });
  });

  test('clears main profile overrides for callers without a canonical reference', async () => {
    await handlers.get('config:setDefaultModel')?.(
      {},
      {
        modelId: 'custom-model',
        providerKey: 'custom_0',
        agentId: 'main',
      },
    );

    expect(updateAgent).toHaveBeenCalledWith('main', { model: '' });
  });

  test.each(['disabled-provider', 'disabled-model', 'missing-credential', 'stale-route'])(
    'rejects %s without silently selecting a fallback',
    async failure => {
      const configured = (appConfig.providers as typeof providers).custom_0;
      if (failure === 'disabled-provider') configured.enabled = false;
      if (failure === 'disabled-model') Object.assign(configured.models[0], { enabled: false });
      if (failure === 'missing-credential') configured.apiKey = '';
      const before = structuredClone(appConfig);
      const result = await handlers.get('config:setDefaultModel')?.(
        {},
        {
          modelId: 'custom-model',
          providerKey: 'custom_0',
          modelRef: failure === 'stale-route' ? 'old/custom-model' : 'acme/custom-model',
        },
      );
      expect(result).toMatchObject({ success: false });
      expect(appConfig).toEqual(before);
      expect(updateAgent).not.toHaveBeenCalled();
      expect(syncOpenClawConfig).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['zh', '所选模型已停用或移除，请重新选择可用模型。'],
    ['en', 'The selected model is no longer enabled. Please select an available model.'],
  ] as const)('reports an unavailable selection in %s', async (language, error) => {
    setLanguage(language);
    expect(
      await handlers.get('config:setDefaultModel')?.(
        {},
        {
          modelId: 'removed',
          providerKey: 'custom_0',
        },
      ),
    ).toEqual({ success: false, error });
  });

  test('uses active built-in authentication instead of the provider API key', async () => {
    appConfig = {
      providers: {
        builtin_models: {
          enabled: true,
          baseUrl: 'https://example.test',
          models: [{ id: 'hdp/model' }],
        },
      },
    };
    const select = () =>
      handlers.get('config:setDefaultModel')?.(
        {},
        { modelId: 'hdp/model', providerKey: 'builtin_models', modelRef: 'hdp/model' },
      );
    expect(await select()).toMatchObject({ success: false });
    credential.mockReturnValue({ accessToken: 'test-token' });
    expect(await select()).toEqual({ success: true });
  });
});

test('changing a specialist model does not replace the application default', async () => {
  const set = vi.fn();
  const updateAgent = vi.fn();
  registerDefaultModelHandlers({
    getStore: () =>
      ({ get: () => ({ providers, model: { defaultModel: 'original' } }), set }) as never,
    getCoworkStore: () => ({ getAgent: () => ({ id: 'review', model: '' }), updateAgent }) as never,
    syncOpenClawConfig: async () => ({ success: true }),
  });
  await handlers.get('config:setDefaultModel')?.(
    {},
    { agentId: 'review', providerKey: 'openai', modelId: 'review-model' },
  );
  expect(set).not.toHaveBeenCalled();
  expect(updateAgent).toHaveBeenCalledWith('review', { model: 'openai/review-model' });
});

test('updates an OpenClaw specialist execution preference with its model using the current revision', async () => {
  const saveAgentProfile = vi.fn(input => ({ ...input, executionRevision: 5 }));
  const updateAgent = vi.fn();
  registerDefaultModelHandlers({
    getStore: () => ({ get: () => ({ providers }) }) as never,
    getCoworkStore: () => ({ getAgent: () => ({ id: 'review', model: '',
      executionSelection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' } }, executionRevision: 4,
    }), saveAgentProfile, updateAgent }) as never,
    syncOpenClawConfig: async () => ({ success: true }),
  });
  await expect(handlers.get('config:setDefaultModel')?.({},
    { agentId: 'review', providerKey: 'openai', modelId: 'review-model' })).resolves.toMatchObject({ success: true });
  expect(saveAgentProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'openai/review-model',
    executionSelection: { runtimeId: 'openclaw', model: { kind: 'provider', ref: 'openai/review-model' } }, executionRevision: 4 }));
  expect(updateAgent).not.toHaveBeenCalled();
});

test('cannot replace a specialist external runtime by changing an application model default', async () => {
  const updateAgent = vi.fn();
  const syncOpenClawConfig = vi.fn();
  registerDefaultModelHandlers({
    getStore: () => ({ get: () => ({ providers }) }) as never,
    getCoworkStore: () => ({ getAgent: () => ({ id: 'review', model: '',
      executionSelection: { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } },
    }), updateAgent }) as never,
    syncOpenClawConfig,
  });
  await expect(handlers.get('config:setDefaultModel')?.({},
    { agentId: 'review', providerKey: 'openai', modelId: 'review-model' })).resolves.toMatchObject({ success: false });
  expect(updateAgent).not.toHaveBeenCalled();
  expect(syncOpenClawConfig).not.toHaveBeenCalled();
});

test('a model preference rollback preserves a concurrent profile-name update', async () => {
  let agent = { id: 'review', name: 'Before', model: '', executionRevision: 4,
    executionSelection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' } },
  };
  const saveAgentProfile = vi.fn(input => { agent = { ...input, executionRevision: input.executionRevision + 1 }; return agent; });
  const syncOpenClawConfig = vi.fn().mockImplementationOnce(async () => {
    agent = { ...agent, name: 'Renamed while applying' };
    return { success: false, error: 'apply failed' };
  }).mockResolvedValue({ success: true });
  registerDefaultModelHandlers({
    getStore: () => ({ get: () => ({ providers }) }) as never,
    getCoworkStore: () => ({ getAgent: () => agent, saveAgentProfile }) as never,
    syncOpenClawConfig,
  });
  await expect(handlers.get('config:setDefaultModel')?.({},
    { agentId: 'review', providerKey: 'openai', modelId: 'review-model' })).resolves.toMatchObject({ success: false });
  expect(agent).toMatchObject({ name: 'Renamed while applying', model: '', executionRevision: 6,
    executionSelection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' } },
  });
});
