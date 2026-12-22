import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, it, vi } from 'vitest';

import { PluginOperationStage } from '../../../shared/plugins/pluginOperation';
import { t } from '../../core/i18n';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import type { CommandOptions } from './extensionCommand';
import { OpenClawExtensionImportService } from './openclawExtensionImportService';

function fixture() {
  const manager = {
    getStatus: vi.fn(() => ({ phase: 'running' })),
    getGatewayProcessId: vi.fn<() => number | null>(() => 123),
    getGatewayProcessGeneration: vi.fn(() => 1),
    getGatewayConfigReloadGeneration: vi.fn(() => 4),
    waitForGatewayConfigReload: vi.fn(),
    withStoppedGatewayForMutation: vi.fn(),
    restartGateway: vi.fn(),
  };

  let enabled = false;
  const requestGateway = vi.fn(async (method: string, params?: { enabled?: boolean }): Promise<unknown> => {
    if (method === 'skills.update') enabled = params?.enabled === true;
    return method === 'config.get'
      ? {
          valid: true,
          configRevisionHash: 'revision',
          appliedConfigHash: 'revision',
          config: { skills: { entries: { 'agent-team': { enabled } } } },
        }
      : { ok: true, restartRequired: false };
  });
  const runCommand = vi.fn();
  const ordinaryRequest = vi.fn(async () => { throw new Error('Hot toggles must not ensure/restart the runtime'); });
  const restartGatewayAfterMutation = vi.fn();
  const client = { request: requestGateway };
  const deps = {
    getOpenClawEngineManager: () => manager as unknown as OpenClawEngineManager,
    requiresHotToggle: () => true,
    getNativeSkillIds: (id: string) => (id === 'agent-team' ? [id] : []),
    requestGateway: ordinaryRequest,
    getConnectedGatewayClient: () => client,
    runCommand,
    restartGatewayAfterMutation,
  };
  return { manager, requestGateway, ordinaryRequest, runCommand, restartGatewayAfterMutation, deps };
}

it.each([
  { name: 'enable an unrelated bundled extension', enabled: true, skip: true },
  { name: 'disable an unrelated bundled extension', enabled: false, skip: true },
  { name: 'a conflicting MCP declaration', mcpServers: { shared: { command: 'node' } } },
  { name: 'a previous managed projection', projected: true, enabled: false },
  { name: 'a broken ownership receipt', badReceipt: true },
  { name: 'a slot-owning extension', kind: 'memory' },
  { name: 'a package with another entry', multiple: true },
  { name: 'another affected runtime owner', affectsAnother: true },
  { name: 'a user-installed extension without a matching local package', origin: 'global' },
  { name: 'a global receipt that does not identify its matching local folder', origin: 'global', local: true },
  { name: 'an enabled global package selected in a different folder', origin: 'global', local: true, selectEntry: true, skip: true },
  { name: 'a selected global folder with its own MCP declaration', origin: 'global', local: true, selectEntry: true, mcpServers: {} },
  { name: 'a selected global folder with an existing projection', origin: 'global', local: true, selectEntry: true, projected: true },
  { name: 'a selected global folder on a superseded connection', origin: 'global', local: true, selectEntry: true, superseded: true },
  { name: 'an incomplete native receipt', incomplete: true },
])('skips managed data sync only with confirmed negative evidence ($name)', async scenario => {
  const f = fixture();
  const id = 'sample-plugin';
  const enabled = scenario.enabled ?? true;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-toggle-'));
  try {
    const directory = scenario.local
      ? path.join(root, 'extensions', 'actual-package-folder') : path.join(root, 'dist', 'extensions', id);
    const configPath = path.join(root, 'openclaw.json');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'openclaw.plugin.json'), JSON.stringify({
      id, configSchema: {}, kind: scenario.kind, mcpServers: scenario.mcpServers,
    }));
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
      openclaw: { extensions: scenario.multiple ? ['./index.js', './other.js'] : ['./index.js'] },
    }));
    fs.writeFileSync(`${configPath}.plugin-data.json`, scenario.badReceipt ? '{' : JSON.stringify({
      version: 1,
      stateDirectory: root,
      configPath,
      entries: [{ kind: 'config', owner: scenario.projected ? id : 'another-plugin',
        name: 'dataDirectory', dataId: 'same-data', hash: 'a'.repeat(64) }],
    }));
    f.requestGateway.mockImplementationOnce(async () => {
      if (scenario.superseded) f.manager.getGatewayProcessGeneration.mockReturnValue(2);
      return {
        ok: true, restartRequired: false,
        plugin: { id, origin: scenario.origin ?? 'bundled' },
        ...(scenario.incomplete ? {} : { runtime: {
          pluginIds: scenario.affectsAnother ? [id, 'other'] : [id],
          ...(scenario.selectEntry ? { selectedEntries: { [id]: path.join(directory, 'index.js') } } : {}),
        } }),
      };
    });
    const manager = { ...f.manager, getRuntimeRoot: () => root, getStateDir: () => root, getConfigPath: () => configPath };
    const service = new OpenClawExtensionImportService({
      ...f.deps, getOpenClawEngineManager: () => manager as unknown as OpenClawEngineManager,
    });

    const result = await service.setEnabled(id, enabled);

    expect(result.success).toBe(true);
    expect(result.skipNativeMcpDataSync).toBe(scenario.skip);
    expect(f.requestGateway).toHaveBeenCalledExactlyOnceWith('plugins.setEnabled', { pluginId: id, enabled }, { timeoutMs: 90_000 });
    expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  { receipt: 'Disabled plugin "sample.plugin". Saved for the next Gateway start.', confirmed: true },
  { receipt: 'Disabled plugin "sample.plugin".', confirmed: true, exitCode: 1 },
  { receipt: 'Disabled plugin "other.plugin". Saved for the next Gateway start.', confirmed: false },
  { receipt: 'Enabled plugin "sample.plugin". Saved for the next Gateway start.', confirmed: false },
])('uses only the exact native CLI outcome: $receipt', async ({ receipt, confirmed, exitCode = 0 }) => {
  const id = 'sample.plugin';
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-toggle-cli-'));
  try {
    const directory = path.join(state, 'extensions', id);
    const configPath = path.join(state, 'openclaw.json');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'openclaw.plugin.json'), JSON.stringify({ id }));
    const writeEnabled = (enabled: boolean) => fs.writeFileSync(configPath,
      JSON.stringify({ plugins: { entries: { [id]: { enabled } } } }));
    writeEnabled(true);
    const manager = {
      getStatus: () => ({ phase: 'stopped' }),
      getStateDir: () => state,
      getBaseDir: () => state,
      getConfigPath: () => configPath,
      buildCliEnvironment: async () => ({
        env: { JUSTDO_ELECTRON_PATH: process.execPath }, runtimeRoot: state, openclawEntry: 'openclaw.mjs',
      }),
    } as unknown as OpenClawEngineManager;
    const runCommand = vi.fn(async (_executable: string, _args: string[], options: CommandOptions) => {
      writeEnabled(false);
      return { exitCode, stdout: receipt, stderr: exitCode ? 'Native finalization failed' : '',
        ...(options.successPattern?.test(receipt) ? { nativeReceiptObserved: true as const } : {}) };
    });
    const progress = vi.fn();
    const service = new OpenClawExtensionImportService({ getOpenClawEngineManager: () => manager, runCommand });

    const result = await service.setEnabled(id, false, progress);
    expect(result).toMatchObject(exitCode ? {
      success: false, settingSaved: true, error: expect.stringContaining('Native finalization failed'),
    } : { success: true });
    expect(progress.mock.calls.flat().includes(PluginOperationStage.CONFIRMING)).toBe(exitCode === 0 && !confirmed);
    expect(runCommand).toHaveBeenCalledOnce();
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
});
it.each([
  ['agent-team', true],
  ['agent-team', false],
  ['swarm-workflow', true],
  ['swarm-workflow', false],
] as const)(
  'hot-toggles %s to %s without stopping Gateway or using the CLI',
  async (id, enabled) => {
    const f = fixture();
    expect(await new OpenClawExtensionImportService(f.deps).setEnabled(id, enabled)).toEqual({
      success: true,
      warnings: undefined,
    });
    expect(f.requestGateway.mock.calls).toEqual([
      ['plugins.setEnabled', { pluginId: id, enabled }, { timeoutMs: 90_000 }],
      ...(id === 'agent-team'
        ? [
            ['skills.update', { skillKey: id, enabled }],
            ['config.get', {}],
          ]
        : []),
    ]);
    expect(f.manager.withStoppedGatewayForMutation).not.toHaveBeenCalled();
    expect(f.manager.restartGateway).not.toHaveBeenCalled();
    expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(f.ordinaryRequest).not.toHaveBeenCalled();
  },
);

it('does not silently replace hot reload with a restart when Native requests one', async () => {
  const f = fixture();
  f.requestGateway.mockResolvedValueOnce({ ok: true, restartRequired: true });
  expect(await new OpenClawExtensionImportService(f.deps).setEnabled('agent-team', true)).toEqual({
    success: false,
    settingSaved: true,
    failedStage: PluginOperationStage.APPLYING_CONFIGURATION,
    error: t('extensionHotToggleRestartRequired'),
  });
  expect(f.requestGateway).toHaveBeenCalledOnce();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
});

it('does not confirm or synchronize skills after an incomplete ordinary toggle receipt', async () => {
  const f = fixture();
  const requestGateway = vi.fn().mockResolvedValue({ ok: true });
  const service = new OpenClawExtensionImportService({
    ...f.deps, requiresHotToggle: () => false, requestGateway,
  });

  await expect(service.setEnabled('agent-team', true)).resolves.toMatchObject({
    success: false, operationUnconfirmed: true,
  });
  expect(requestGateway).toHaveBeenCalledOnce();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
});

it('preserves a native toggle restart requirement when the outbound policy also changes', async () => {
  const requestGateway = vi.fn(async () => ({ ok: true, restartRequired: true }));
  const restartGatewayAfterMutation = vi.fn(async () => ({ phase: 'running' }));
  const reconcile = vi.fn()
    .mockReturnValueOnce({ enabled: true, groups: [], digest: 'before' })
    .mockReturnValue({ enabled: true, groups: [], digest: 'after' });
  const service = new OpenClawExtensionImportService({
    getOpenClawEngineManager: () => ({ getStatus: () => ({ phase: 'running' }) }) as OpenClawEngineManager,
    requestGateway,
    restartGatewayAfterMutation,
    outboundHeaderPolicy: { inspectExtension: vi.fn(), reconcile },
  });

  await expect(service.setEnabled('sample-plugin', true)).resolves.toMatchObject({ success: true });

  expect(restartGatewayAfterMutation).toHaveBeenCalledExactlyOnceWith('extension-status-change', {
    networkPolicyChanged: true,
  });
});

it('reports a saved setting when Gateway restart fails after a native toggle receipt', async () => {
  const requestGateway = vi.fn(async () => ({ ok: true, restartRequired: true }));
  const restartGatewayAfterMutation = vi.fn().mockRejectedValue(new Error('Gateway did not restart'));
  const service = new OpenClawExtensionImportService({
    getOpenClawEngineManager: () => ({ getStatus: () => ({ phase: 'running' }) }) as OpenClawEngineManager,
    requestGateway,
    restartGatewayAfterMutation,
  });

  await expect(service.setEnabled('sample-plugin', false)).resolves.toEqual({
    success: false,
    settingSaved: true,
    failedStage: PluginOperationStage.RESTARTING_GATEWAY,
    error: 'Gateway did not restart',
  });
  expect(requestGateway).toHaveBeenCalledOnce();
  expect(restartGatewayAfterMutation).toHaveBeenCalledOnce();
});

it.each([true, false])('hot-applies an App policy change on enable=%s through its existing network route', async enabled => {
  const f = fixture();
  const canReuseGatewayNetworkEnvironment = vi.fn(() => true);
  const manager = { ...f.manager, canReuseGatewayNetworkEnvironment };
  const reconcile = vi.fn()
    .mockReturnValueOnce({ enabled: true, groups: [], digest: 'before' })
    .mockReturnValue({ enabled: true, groups: [], digest: 'after' });
  const service = new OpenClawExtensionImportService({
    ...f.deps,
    getOpenClawEngineManager: () => manager as unknown as OpenClawEngineManager,
    outboundHeaderPolicy: { inspectExtension: vi.fn(), reconcile },
  });

  await expect(service.setEnabled('swarm-workflow', enabled)).resolves.toMatchObject({ success: true });

  expect(f.requestGateway).toHaveBeenCalledExactlyOnceWith('plugins.setEnabled', {
    pluginId: 'swarm-workflow', enabled,
  }, { timeoutMs: 90_000 });
  expect(canReuseGatewayNetworkEnvironment).toHaveBeenCalledOnce();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.ordinaryRequest).not.toHaveBeenCalled();
});

it('converges a confirmed App policy change through the safe Gateway restart coordinator', async () => {
  const f = fixture();
  const manager = { ...f.manager, canReuseGatewayNetworkEnvironment: vi.fn(() => false) };
  f.restartGatewayAfterMutation.mockResolvedValue({ phase: 'running', deferred: true });
  const reconcile = vi.fn()
    .mockReturnValueOnce({ enabled: true, groups: [], digest: 'before' })
    .mockReturnValue({ enabled: true, groups: [], digest: 'after' });
  const service = new OpenClawExtensionImportService({
    ...f.deps,
    getOpenClawEngineManager: () => manager as unknown as OpenClawEngineManager,
    outboundHeaderPolicy: { inspectExtension: vi.fn(), reconcile },
  });

  await expect(service.setEnabled('swarm-workflow', true)).resolves.toMatchObject({
    success: true, warnings: [t('extensionNetworkPolicyRecoveryPending')],
  });

  expect(f.requestGateway).toHaveBeenCalledOnce();
  expect(f.restartGatewayAfterMutation).toHaveBeenCalledExactlyOnceWith('extension-network-policy-change');
  expect(f.manager.withStoppedGatewayForMutation).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
});

it('does not converge the Gateway network when the Native hot toggle receipt is unconfirmed', async () => {
  const f = fixture();
  f.requestGateway.mockResolvedValueOnce({ ok: false, restartRequired: false });
  const reconcile = vi.fn()
    .mockReturnValueOnce({ enabled: true, groups: [], digest: 'before' })
    .mockReturnValue({ enabled: true, groups: [], digest: 'after' });
  const service = new OpenClawExtensionImportService({
    ...f.deps,
    outboundHeaderPolicy: { inspectExtension: vi.fn(), reconcile },
  });

  await expect(service.setEnabled('swarm-workflow', true)).resolves.toMatchObject({
    success: false, operationUnconfirmed: true,
  });
  expect(f.requestGateway.mock.calls.map(([method]) => method)).toEqual([
    'plugins.setEnabled', 'plugins.list',
  ]);
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

it.each([true, false])('verifies effective runtime state after a lost toggle response (enabled=%s)', async enabled => {
  const f = fixture();
  f.requestGateway
    .mockRejectedValueOnce(Object.assign(new Error('Request timed out'), {
      code: 'CLIENT_TIMEOUT', requestSent: true,
    }))
    .mockResolvedValueOnce({
      plugins: [{ id: 'swarm-workflow', installed: true, enabled, runtime: { state: enabled ? 'active' : 'disabled' } }],
    });

  await expect(new OpenClawExtensionImportService(f.deps).setEnabled('swarm-workflow', enabled))
    .resolves.toMatchObject({ success: true });
  expect(f.requestGateway.mock.calls.map(([method]) => method)).toEqual([
    'plugins.setEnabled', 'plugins.list',
  ]);
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
});

it('rejects matching runtime state from a superseded Gateway generation', async () => {
  const f = fixture();
  f.requestGateway
    .mockResolvedValueOnce({ ok: true })
    .mockImplementationOnce(async () => {
      f.manager.getGatewayProcessGeneration.mockReturnValue(2);
      return {
        plugins: [{ id: 'swarm-workflow', installed: true, enabled: true, runtime: { state: 'active' } }],
      };
    });

  await expect(new OpenClawExtensionImportService(f.deps).setEnabled('swarm-workflow', true))
    .resolves.toMatchObject({ success: false, error: t('extensionToggleReceiptInvalid') });
  expect(f.requestGateway.mock.calls.map(([method]) => method)).toEqual([
    'plugins.setEnabled', 'plugins.list',
  ]);
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
});

it.each([
  { name: 'lost response with retirement complete', retired: true },
  { name: 'lost response with an instance still retiring', retired: false },
  { name: 'explicit hot toggle restart requirement', restartRequired: true },
])('resumes paused MCP only after confirmed disable ($name)', async ({ retired, restartRequired }) => {
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-toggle-mcp-'));
  try {
    const f = fixture();
    const id = 'swarm-workflow';
    const installedDir = path.join(stateDir, 'extensions', id);
    fs.mkdirSync(installedDir, { recursive: true });
    fs.writeFileSync(path.join(installedDir, 'openclaw.plugin.json'), JSON.stringify({ id }));
    const manager = {
      ...f.manager,
      getStateDir: () => stateDir,
      getConfigPath: () => path.join(stateDir, 'openclaw.json'),
    } as unknown as OpenClawEngineManager;
    const suspendNativeMcpData = vi.fn().mockResolvedValue(true);
    const restoreNativeMcpData = vi.fn().mockResolvedValue(true);
    f.requestGateway
      .mockResolvedValueOnce({ ok: true, ...(restartRequired ? { restartRequired: true } : {}) })
      .mockResolvedValueOnce({
        plugins: [{ id, installed: true, enabled: false, runtime: { state: 'disabled' } }],
      })
      .mockResolvedValueOnce({
        plugin: { id },
        runtimeRetention: retired ? null : { predecessors: [{ generation: 1 }] },
      });
    const service = new OpenClawExtensionImportService({
      ...f.deps,
      getOpenClawEngineManager: () => manager,
      runConfigMutationExclusive: operation => operation({ suspendNativeMcpData, restoreNativeMcpData }),
    });

    const result = await service.setEnabled(id, false);
    if (restartRequired) {
      expect(result).toEqual({
        success: false,
        settingSaved: true,
        failedStage: PluginOperationStage.APPLYING_CONFIGURATION,
        error: t('extensionHotToggleRestartRequired'),
      });
    } else {
      expect(result).toMatchObject(retired
        ? { success: true, skipNativeMcpDataSync: true }
        : { success: false, error: t('extensionToggleReceiptInvalid'), operationUnconfirmed: true });
    }
    expect(suspendNativeMcpData).toHaveBeenCalledOnce();
    expect(f.requestGateway.mock.calls.map(([method]) => method)).toEqual(restartRequired
      ? ['plugins.setEnabled'] : ['plugins.setEnabled', 'plugins.list', 'plugins.inspect']);
    expect(restoreNativeMcpData).toHaveBeenCalledTimes(retired ? 1 : 0);
    expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
    expect(f.runCommand).not.toHaveBeenCalled();
  } finally {
    platform.mockRestore();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

it('does not use a cold mutation when the hot-reload bridge is unavailable', async () => {
  const f = fixture();
  expect(
    await new OpenClawExtensionImportService({ ...f.deps, getConnectedGatewayClient: undefined }).setEnabled(
      'agent-team',
      true,
    ),
  ).toEqual({ success: false, error: t('extensionHotToggleUnavailable') });
  expect(f.manager.withStoppedGatewayForMutation).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
});

it.each([
  { code: 'CLIENT_CLOSED', requestSent: false, message: 'extensionHotToggleUnavailable' },
  { code: 'CLIENT_CLOSED', requestSent: true, message: 'extensionGatewayConnectionLost' },
  { code: 'CLIENT_CLOSED', requestSent: undefined, message: 'extensionGatewayConnectionLost' },
  { code: 'CLIENT_TIMEOUT', requestSent: true, message: 'extensionGatewayResponseTimedOut' },
])(
  'reports and does not retry $code with requestSent=$requestSent',
  async ({ code, requestSent, message }) => {
    const f = fixture();
    f.requestGateway.mockRejectedValueOnce(
      Object.assign(new Error('Gateway response lost'), { code, requestSent }),
    );
    expect(await new OpenClawExtensionImportService(f.deps).setEnabled('agent-team', true)).toEqual(
      {
        success: false,
        error: t(message),
        ...(requestSent !== false ? { operationUnconfirmed: true } : {}),
      },
    );
    expect(f.requestGateway.mock.calls.map(([method]) => method)).toEqual(
      requestSent === false ? ['plugins.setEnabled'] : ['plugins.setEnabled', 'plugins.list'],
    );
    expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
    expect(f.runCommand).not.toHaveBeenCalled();
  },
);

it('keeps native capability consent authoritative during hot enablement', async () => {
  const f = fixture();
  f.requestGateway.mockRejectedValueOnce(
    Object.assign(new Error('Plugin capability policy rejected the mutation'), {
      gatewayCode: 'UNAVAILABLE',
      code: 'CLIENT_CLOSED',
      requestSent: false,
    }),
  );
  expect(await new OpenClawExtensionImportService(f.deps).setEnabled('agent-team', true)).toEqual({
    success: false,
    error: 'Plugin capability policy rejected the mutation',
  });
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

it.each(['ready', 'starting', 'error'])('does not start or recover a %s Gateway for a hot toggle', async phase => {
  const f = fixture();
  f.manager.getStatus.mockReturnValue({ phase });
  expect(await new OpenClawExtensionImportService(f.deps).setEnabled('agent-team', true))
    .toEqual({ success: false, error: t('extensionHotToggleUnavailable') });
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(f.ordinaryRequest).not.toHaveBeenCalled();
  expect(f.manager.withStoppedGatewayForMutation).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

it.each(['process-generation', 'connection'])('does not continue the mutation in a replacement %s', async replacement => {
  const f = fixture();
  const otherRequest = vi.fn();
  const request = f.requestGateway.getMockImplementation()!;
  f.requestGateway.mockImplementation(async (method, params) => {
    const result = await request(method, params);
    if (method === 'plugins.setEnabled') {
      if (replacement === 'process-generation') f.manager.getGatewayProcessGeneration.mockReturnValue(2);
      else f.deps.getConnectedGatewayClient = () => ({ request: otherRequest });
    }
    return result;
  });
  expect(await new OpenClawExtensionImportService(f.deps).setEnabled('agent-team', true))
    .toEqual({
      success: false,
      settingSaved: true,
      failedStage: PluginOperationStage.APPLYING_CONFIGURATION,
      error: t('extensionSkillSyncFailed'),
    });
  expect(f.requestGateway).toHaveBeenCalledOnce();
  expect(otherRequest).not.toHaveBeenCalled();
  expect(f.ordinaryRequest).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

it('reports skill-update failure without restarting or replaying plugin enablement', async () => {
  const f = fixture();
  f.requestGateway.mockResolvedValueOnce({ ok: true, restartRequired: false });
  f.requestGateway.mockRejectedValueOnce(new Error('Skill update failed'));
  expect(await new OpenClawExtensionImportService(f.deps).setEnabled('agent-team', true)).toEqual({
    success: false,
    settingSaved: true,
    failedStage: PluginOperationStage.APPLYING_CONFIGURATION,
    error: t('extensionSkillSyncFailed'),
  });
  expect(f.requestGateway).toHaveBeenCalledTimes(2);
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
});

it('uses the native reload event to verify the skill update without polling or repeating writes', async () => {
  const f = fixture();
  const reload = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  let reads = 0;
  const request = f.requestGateway.getMockImplementation()!;
  f.requestGateway.mockImplementation(async (method, params) => {
    const result = await request(method, params);
    if (method === 'config.get' && ++reads === 1)
      return { ...result, configRevisionHash: 'new', appliedConfigHash: 'old' };
    return result;
  });
  f.manager.waitForGatewayConfigReload.mockImplementation(async () => {
    waiting.resolve();
    await reload.promise;
    return true;
  });
  const operation = new OpenClawExtensionImportService(f.deps).setEnabled('agent-team', true);
  await waiting.promise;
  expect(reads).toBe(1);
  reload.resolve();

  await expect(operation).resolves.toMatchObject({ success: true });
  expect(f.manager.waitForGatewayConfigReload).toHaveBeenCalledExactlyOnceWith(4, 9_000);
  expect(f.requestGateway.mock.calls.map(([method]) => method)).toEqual([
    'plugins.setEnabled', 'skills.update', 'config.get', 'config.get',
  ]);
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});


it('rejects a replaced client while waiting for hot native admission without using recovery', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const f = fixture();
    let client = f.deps.getConnectedGatewayClient();
    const replacement = { request: vi.fn() };
    f.requestGateway.mockRejectedValueOnce(Object.assign(
      new Error('Another plugin or config operation is already running; retry when it completes.'),
      { gatewayCode: 'UNAVAILABLE', retryable: true, retryAfterMs: 1000 },
    ));
    const service = new OpenClawExtensionImportService({
      ...f.deps, getConnectedGatewayClient: () => client,
    });
    const pending = service.setEnabled('swarm-workflow', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.requestGateway).toHaveBeenCalledOnce();
    client = replacement;
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toEqual({
      success: false, error: t('extensionHotToggleUnavailable'),
    });
    expect(f.requestGateway).toHaveBeenCalledOnce();
    expect(replacement.request).not.toHaveBeenCalled();
    expect(f.ordinaryRequest).not.toHaveBeenCalled();
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
    expect(f.manager.withStoppedGatewayForMutation).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
