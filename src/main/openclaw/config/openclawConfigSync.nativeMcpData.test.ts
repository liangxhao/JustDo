import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { EnginePhase } from '../../../shared/openclaw/engineStatus';
import type { NativeMcpDataBinding } from '../../plugins/data/nativeMcpData';
import {
  hasPackageMcpSuspension, nativeMcpDataDirectory, ownedNativeMcpDataServerNames, publishNativeMcpDataReceipt, suspendNativeMcpDataServers,
} from '../../plugins/data/nativeMcpData';
import type { NativeMcpDataDiscovery } from '../../plugins/mcp/extensionMcpDiscovery';
import { OpenClawConfigSyncService } from './openclawConfigSyncService';

const roots: string[] = [];
const binding = {
  pluginId: 'documents-app',
  servers: {
    documents: { command: 'node', args: ['./server.cjs'], env: { PLUGIN_DATA: '${PLUGIN_DATA}' } },
  },
} satisfies NativeMcpDataBinding;

afterEach(() => {
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('native-mcp-change-'))
      throw new Error('Unexpected test profile location');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function fixture({ offline = false, unavailable = false } = {}) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'native-mcp-change-'));
  roots.push(state);
  const configPath = path.join(state, 'openclaw.json');
  const original = {
    plugins: { entries: { [binding.pluginId]: { enabled: true } } },
    mcp: {
      apps: { enabled: true },
      servers: { independent: { command: 'node', args: ['custom.cjs'] } },
    },
  };
  const write = (config: unknown) => fs.writeFileSync(configPath, JSON.stringify(config));
  const read = () => JSON.parse(fs.readFileSync(configPath, 'utf8'));
  write(original);
  let processGeneration = 4;
  const waitForReload = vi.fn(async () => true);
  const request = vi.fn(async () => {
    const content = fs.readFileSync(configPath, 'utf8');
    const revision = createHash('sha256').update(content).digest('hex');
    const projection = JSON.parse(content);
    if (projection.mcp.servers.documents?.env)
      projection.mcp.servers.documents.env.PLUGIN_DATA = '__OPENCLAW_REDACTED__';
    return { valid: true, configRevisionHash: revision, appliedConfigHash: revision, sourceConfig: projection };
  });
  const client = offline || unavailable ? null : { request };
  const discover = vi.fn<() => Promise<NativeMcpDataDiscovery>>(async () => ({ bindings: [binding] }));
  const discoverPackageServers = vi.fn(async () => [
    { name: 'workbench', owner: 'plain-extension' },
    { name: 'independent', owner: 'plain-extension' },
  ]);
  const manager = {
    getConfigPath: () => configPath,
    getStateDir: () => state,
    getStatus: () => ({ phase: offline ? EnginePhase.Ready : EnginePhase.Running }),
    getGatewayProcessId: () => offline ? null : 808,
    getGatewayProcessGeneration: () => processGeneration,
    getGatewayLifecycleGeneration: () => 2,
    getGatewayConfigReloadGeneration: () => 7,
    waitForGatewayConfigReload: waitForReload,
    startGateway: vi.fn(async () => ({ phase: EnginePhase.Ready })),
    stopGateway: vi.fn(),
    restartGateway: vi.fn(),
  };
  const connectGatewayClient = vi.fn();
  const service = new OpenClawConfigSyncService({
    getOpenClawEngineManager: () => manager,
    getGatewayClient: () => client,
    getMcpStore: () => ({ listServers: () => [] }),
    getCoworkStore: () => ({
      listReferencedWorkspaceDirectories: () => [path.join(state, 'project')],
      listAgents: () => [],
      getConfig: () => ({ workingDirectory: '' }),
    }),
    discoverPackageStdioMcpServers: discoverPackageServers,
    getNativeMcpDataBindings: discover,
    connectGatewayClient,
  } as never);
  const expectNoRuntimeMutation = () => {
    expect(manager.startGateway).not.toHaveBeenCalled();
    expect(manager.stopGateway).not.toHaveBeenCalled();
    expect(manager.restartGateway).not.toHaveBeenCalled();
    expect(connectGatewayClient).not.toHaveBeenCalled();
  };
  return {
    service, manager, state, configPath, original, read, write, discover, discoverPackageServers, request, waitForReload,
    expectNoRuntimeMutation,
    replaceProcess: () => { processGeneration += 1; },
  };
}

const writeNativePackage = (state: string, pluginId: string, mcpServers?: Record<string, unknown>) => {
  const installPath = path.join(state, 'extensions', pluginId);
  fs.mkdirSync(installPath, { recursive: true });
  fs.writeFileSync(path.join(installPath, 'package.json'), JSON.stringify({
    name: pluginId, openclaw: { extensions: ['./index.mjs'] },
  }));
  fs.writeFileSync(path.join(installPath, 'openclaw.plugin.json'), JSON.stringify({
    id: pluginId, configSchema: { type: 'object' }, ...(mcpServers ? { mcpServers } : {}),
  }));
  return installPath;
};

it.skipIf(process.platform !== 'win32')('skips workspace discovery for a single native package without an MCP declaration', async () => {
  const f = fixture();
  const installPath = writeNativePackage(f.state, 'plain-extension');

  await expect(f.service.runConfigMutationExclusive(({ suspendNativeMcpData }) =>
    suspendNativeMcpData(['plain-extension'], () => true, { installPath, suspensionId: 'attempt' }),
  )).resolves.toBe(false);

  expect(f.discoverPackageServers).not.toHaveBeenCalled();
  expect(f.waitForReload).not.toHaveBeenCalled();
  expect(f.read()).toEqual(f.original);
});

it.skipIf(process.platform !== 'win32')('pauses a plain package launch and preserves the operator override', async () => {
  const f = fixture();
  f.discover.mockResolvedValue({ bindings: [] });
  const installPath = writeNativePackage(f.state, 'plain-extension', {
    workbench: { command: 'node', cwd: '.' },
  });
  const owners = ['plain-extension'];
  const first = { installPath, suspensionId: 'prior-attempt' };

  await expect(f.service.runConfigMutationExclusive(({ suspendNativeMcpData }) =>
    suspendNativeMcpData(owners, () => true, first))).resolves.toBe(true);
  expect(f.discoverPackageServers).toHaveBeenCalledWith(expect.anything(), {
    pluginIds: owners, installPath, workspaceDirs: expect.arrayContaining([path.join(f.state, 'project')]),
  });
  const suspended = f.read();
  expect(suspended.mcp.servers).toEqual({
    ...f.original.mcp.servers,
    workbench: { enabled: false, suspensionId: first.suspensionId },
  });
  expect(f.waitForReload).toHaveBeenCalledOnce();
  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(false);
  const second = { installPath, suspensionId: 'later-attempt' };
  await f.service.runConfigMutationExclusive(async ({ suspendNativeMcpData, restoreNativeMcpData }) => {
    await expect(suspendNativeMcpData(owners, () => true, second)).resolves.toBe(true);
    await expect(restoreNativeMcpData(owners, () => true, second.suspensionId)).resolves.toBe(false);
  });
  expect(f.read()).toEqual(suspended);
  await expect(f.service.runConfigMutationExclusive(({ restoreNativeMcpData }) =>
    restoreNativeMcpData(owners, () => true))).resolves.toBe(true);
  expect(f.read()).toEqual(f.original);

  await f.service.runConfigMutationExclusive(({ suspendNativeMcpData }) =>
    suspendNativeMcpData(owners, () => true, second));
  f.write({ ...f.read(), mcp: { ...suspended.mcp,
    servers: { ...suspended.mcp.servers, workbench: { enabled: false } } } });
  await expect(f.service.runConfigMutationExclusive(({ restoreNativeMcpData }) =>
    restoreNativeMcpData(owners, () => true))).resolves.toBe(false);
  expect(f.read().mcp.servers.workbench).toEqual({ enabled: false });
  f.expectNoRuntimeMutation();
});

it('withdraws a matching marker before starting a previously stopped Gateway', async () => {
  const f = fixture({ offline: true });
  const config = f.read();
  const suspension = suspendNativeMcpDataServers(config, new Set(['plain-extension']), f.state, f.configPath,
    new Set(), [{ name: 'workbench', owner: 'plain-extension' }]);
  publishNativeMcpDataReceipt(f.configPath, suspension?.receipt, () => f.write(config));

  const before = JSON.stringify(config);
  fs.writeFileSync(f.configPath, `// User comment\n${before.slice(0, -1)},}\n`);
  expect(ownedNativeMcpDataServerNames(f.configPath, f.state)).toEqual(new Set(['workbench']));

  f.service.withdrawPackageMcpSuspensionsBeforeLaunch(f.manager as never);

  expect(f.read()).toEqual(f.original);
  expect(hasPackageMcpSuspension(f.configPath, f.state, 'plain-extension')).toBe(false);
  expect(f.request).not.toHaveBeenCalled();
  expect(f.waitForReload).not.toHaveBeenCalled();
});

it.skipIf(process.platform !== 'win32').each(['changed configuration', 'unavailable snapshot'])(
  'lets Native handle the mutation when suspension could not begin (%s)',
  async failure => {
    const f = fixture();
    const config = failure === 'changed configuration' ? { ...f.original, logging: { level: 'debug' } } : f.original;
    if (failure === 'changed configuration') {
      f.discoverPackageServers.mockImplementationOnce(async () => {
        f.write(config);
        return [{ name: 'workbench', owner: 'plain-extension' }];
      });
    } else {
      f.request.mockRejectedValueOnce(new Error('Gateway snapshot unavailable'));
    }

    await expect(f.service.runConfigMutationExclusive(({ suspendNativeMcpData }) =>
      suspendNativeMcpData(['plain-extension'], () => true, {
        installPath: path.join(f.state, 'extensions', 'plain-extension'), suspensionId: 'attempt',
      }))).resolves.toBe(false);

    expect(f.read()).toEqual(config);
    expect(fs.existsSync(`${f.configPath}.plugin-data.json`)).toBe(false);
    expect(f.waitForReload).not.toHaveBeenCalled();
  },
);

it('suspends only the package-owned launch and keeps it suspended across ordinary sync', async () => {
  const f = fixture();
  await f.service.syncNativeMcpDataAfterMutation();
  const installPath = writeNativePackage(f.state, binding.pluginId);
  const original = f.read();
  f.request.mockClear();
  f.discover.mockClear();

  await f.service.runConfigMutationExclusive(async ({ suspendNativeMcpData }) => {
    await expect(suspendNativeMcpData(['unrelated-app'], () => true)).resolves.toBe(false);
    expect(f.request).not.toHaveBeenCalled();
    await expect(suspendNativeMcpData([binding.pluginId], () => true, { installPath, suspensionId: 'retire-generated' })).resolves.toBe(true);
  });
  expect(f.discover).not.toHaveBeenCalled();
  expect(f.discoverPackageServers).not.toHaveBeenCalled();
  expect(f.read()).toEqual({
    ...original,
    mcp: { ...original.mcp, servers: { ...original.mcp.servers, documents: { enabled: false, suspensionId: 'retire-generated' } } },
  });

  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(false);
  expect(f.read().mcp.servers.documents).toEqual({ enabled: false, suspensionId: 'retire-generated' });
  await expect(f.service.runConfigMutationExclusive(({ restoreNativeMcpData }) =>
    restoreNativeMcpData([binding.pluginId], () => true))).resolves.toBe(true);
  expect(f.read()).toEqual(original);
  f.expectNoRuntimeMutation();
});

it.each([undefined, { suspensionId: 'prior-attempt' }])(
  'keeps an older managed suspension when a later attempt fails (%j)',
  async first => {
    const f = fixture();
    const owners = [binding.pluginId];
    await f.service.syncNativeMcpDataAfterMutation();
    const original = f.read();
    const later = { suspensionId: 'later-attempt' };

    await f.service.runConfigMutationExclusive(async ({ suspendNativeMcpData, restoreNativeMcpData }) => {
      await expect(suspendNativeMcpData(owners, () => true, { ...later, packageOnly: true })).resolves.toBe(false);
      await expect(suspendNativeMcpData(owners, () => true, first)).resolves.toBe(true);
      const previous = f.read();
      await expect(suspendNativeMcpData(owners, () => true, later)).resolves.toBe(true);
      await expect(restoreNativeMcpData(owners, () => true, later.suspensionId)).resolves.toBe(false);
      expect(f.read()).toEqual(previous);
      await expect(restoreNativeMcpData(owners, () => true)).resolves.toBe(true);
    });

    expect(f.read()).toEqual(original);
  },
);

it('preserves an edited connection and withdraws an owned suspension when its plugin is absent', async () => {
  const f = fixture();
  await f.service.syncNativeMcpDataAfterMutation();
  const original = f.read();
  const edited = structuredClone(original);
  edited.mcp.servers.documents.command = 'operator-command';
  f.write(edited);

  const suspend = () => f.service.runConfigMutationExclusive(({ suspendNativeMcpData }) =>
    suspendNativeMcpData([binding.pluginId], () => true));
  await expect(suspend()).resolves.toBe(false);
  expect(f.read()).toEqual(edited);

  f.write(original);
  await expect(suspend()).resolves.toBe(true);
  f.discover.mockResolvedValue({ bindings: [] });
  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(true);
  expect(f.read().mcp.servers).toEqual(f.original.mcp.servers);
  f.expectNoRuntimeMutation();
});

it('applies the owned data directory online and withdraws the same projection after disable', async () => {
  const f = fixture();
  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(true);
  const directory = nativeMcpDataDirectory(f.state, binding.pluginId);
  expect(f.read()).toEqual({
    plugins: { entries: { [binding.pluginId]: { enabled: true, config: { dataDirectory: directory } } } },
    mcp: {
      ...f.original.mcp,
      servers: { ...f.original.mcp.servers, documents: { ...binding.servers.documents, env: { PLUGIN_DATA: directory } } },
    },
  });
  expect(f.request.mock.calls).toEqual([
    ['config.get', {}, { timeoutMs: 5_000 }],
    ['config.get', {}, { timeoutMs: 5_000 }],
  ]);
  expect(f.waitForReload).toHaveBeenCalledOnce();
  f.request.mockClear();
  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(false);
  expect(f.request).not.toHaveBeenCalled();

  const disabled = f.read();
  disabled.plugins.entries[binding.pluginId].enabled = false;
  f.write(disabled);
  f.discover.mockResolvedValue({ bindings: [] });
  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(true);
  expect(f.read().mcp).toEqual(f.original.mcp);
  expect(f.read().plugins.entries[binding.pluginId]).toEqual({ enabled: false, config: {} });
  expect(nativeMcpDataDirectory(f.state, binding.pluginId)).toBe(directory);
  f.expectNoRuntimeMutation();
});

it('does not touch configuration or Gateway for a catalog without managed data', async () => {
  const f = fixture({ unavailable: true });
  f.discover.mockResolvedValue({ bindings: [] });

  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(false);
  expect(f.read()).toEqual(f.original);
  expect(fs.existsSync(`${f.configPath}.plugin-data.json`)).toBe(false);
  expect(f.request).not.toHaveBeenCalled();
  expect(f.waitForReload).not.toHaveBeenCalled();
  f.expectNoRuntimeMutation();
});

it('publishes a JSON5 configuration while the engine is proven offline', async () => {
  const f = fixture({ offline: true });
  const externalProvider = {
    api: 'openai-completions', baseUrl: 'https://external.example.test/v1', apiKey: 'fixture-api-key',
    models: [{ id: 'chat', name: 'External Chat' }],
  };
  const config = { ...f.original, models: { providers: { external: externalProvider } } };
  fs.writeFileSync(f.configPath, `// External provider settings\n${JSON.stringify(config)}`);

  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(true);
  expect(f.read().mcp.servers.documents.env.PLUGIN_DATA).toBe(nativeMcpDataDirectory(f.state, binding.pluginId));
  expect(f.read().models.providers.external).toEqual(externalProvider);
  expect(f.request).not.toHaveBeenCalled();
  expect(f.waitForReload).not.toHaveBeenCalled();
  f.expectNoRuntimeMutation();
});

it('preserves an operator-modified server and removes only matching generated settings', async () => {
  const f = fixture({ offline: true });
  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(true);
  const modified = f.read();
  modified.mcp.servers.documents.args = ['edited.cjs'];
  f.write(modified);
  f.discover.mockResolvedValue({ bindings: [] });

  await expect(f.service.syncNativeMcpDataAfterMutation()).resolves.toBe(true);
  expect(f.read().mcp.servers.documents).toEqual(modified.mcp.servers.documents);
  expect(f.read().plugins.entries[binding.pluginId].config).toEqual({});
  f.expectNoRuntimeMutation();
});

it('does not publish a generated definition over an operator-owned MCP include', async () => {
  const f = fixture({ offline: true });
  const included = { documents: { command: 'node', args: ['user-owned.cjs'] } };
  const includePath = path.join(f.state, 'servers.json');
  fs.writeFileSync(includePath, JSON.stringify(included));
  const config = { ...f.original, mcp: { ...f.original.mcp, servers: { $include: 'servers.json' } } };
  f.write(config);

  await expect(f.service.syncNativeMcpDataAfterMutation()).rejects.toThrow('owned by an included file');
  expect(f.read()).toEqual(config);
  expect(JSON.parse(fs.readFileSync(includePath, 'utf8'))).toEqual(included);
  expect(fs.existsSync(`${f.configPath}.plugin-data.json`)).toBe(false);
  f.expectNoRuntimeMutation();
});

it('leaves a newer configuration untouched if the source changes during discovery', async () => {
  const f = fixture();
  const newest = { ...f.original, logging: { level: 'debug' } };
  f.discover.mockImplementationOnce(async () => {
    f.write(newest);
    return { bindings: [binding] };
  });

  await expect(f.service.syncNativeMcpDataAfterMutation()).rejects.toThrow('could not be confirmed');
  expect(f.read()).toEqual(newest);
  expect(fs.existsSync(`${f.configPath}.plugin-data.json`)).toBe(false);
  expect(f.request).not.toHaveBeenCalled();
  f.expectNoRuntimeMutation();
});

it('refuses a stale applied revision and keeps the published configuration without restarting', async () => {
  const f = fixture();
  const before = { valid: true, configRevisionHash: 'old', appliedConfigHash: 'old', sourceConfig: f.original };
  f.request.mockResolvedValue(before);

  await expect(f.service.syncNativeMcpDataAfterMutation()).rejects.toThrow('could not be confirmed');
  expect(f.read().mcp.servers.documents.env.PLUGIN_DATA).toBe(nativeMcpDataDirectory(f.state, binding.pluginId));
  expect(f.request).toHaveBeenCalledTimes(2);
  f.expectNoRuntimeMutation();
});

it('does not verify the published revision through a replacement engine', async () => {
  const f = fixture();
  f.waitForReload.mockImplementationOnce(async () => {
    f.replaceProcess();
    return true;
  });

  await expect(f.service.syncNativeMcpDataAfterMutation()).rejects.toThrow('could not be confirmed');
  expect(f.request).toHaveBeenCalledOnce();
  f.expectNoRuntimeMutation();
});
