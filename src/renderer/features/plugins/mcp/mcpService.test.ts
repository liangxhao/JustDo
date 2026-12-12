// @vitest-environment jsdom
import { PluginOperationStage } from '@shared/plugins/pluginOperation';
import { expect, test, vi } from 'vitest';

import type { ExtensionProvidedMcpServer, McpProbeResult, McpServerConfig } from './mcp';

const mutationFailureFixture = async () => {
  vi.resetModules();
  const api = {
    list: vi.fn<() => Promise<{ success: boolean; servers: McpServerConfig[] }>>(async () => ({
      success: true,
      servers: [],
    })),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    setEnabled: vi.fn(),
    syncConfig: vi.fn(),
    setExtensionEnabled: vi.fn(),
    listExtensionServers: vi.fn(),
    commitImport: vi.fn(),
    readImportResult: vi.fn(),
  };
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: { mcp: api, extensions: { onChanged: () => () => undefined } },
  });
  const { mcpService } = await import('./mcpService');
  const { getPluginOperationOwner } = await import('../shared/pluginOperationService');
  return { service: mcpService, api, owner: getPluginOperationOwner() };
};

test.each([
  { recorded: true, readable: true, error: undefined },
  { recorded: false, readable: true, error: 'import-connection-lost' },
  { recorded: false, readable: false, error: 'import-store-read-failed' },
])('reads the import receipt and local inventory after a lost response ($recorded, $readable)', async ({
  recorded,
  readable,
  error,
}) => {
  const { service, api } = await mutationFailureFixture();
  const server = {
    id: 'imported', name: 'Imported MCP', enabled: false, transportType: 'stdio', command: 'node',
  } as const;
  const input = { token: 'preview-token', selection: [{ index: 0 }] };
  const saved = { success: true, value: { imported: [{ id: server.id, name: server.name }], skipped: 0 } };
  api.commitImport.mockRejectedValue(new Error('IPC response lost'));
  api.readImportResult.mockResolvedValue({
    success: true,
    value: { result: recorded ? saved : undefined, servers: readable ? [server] : undefined },
  });

  await expect(service.commitImport(input)).resolves.toEqual(
    recorded ? saved : { success: false, code: error },
  );

  expect(api.readImportResult).toHaveBeenCalledExactlyOnceWith({
    token: input.token, requestId: api.commitImport.mock.calls[0][1].requestId,
  });
  expect(api.commitImport).toHaveBeenCalledOnce();
  expect(api.list).not.toHaveBeenCalled();
  expect(service.getServers()).toEqual(readable ? [server] : []);
});

test.each(['create', 'update', 'delete', 'setEnabled', 'syncConfig'] as const)(
  'delivers one %s failure and its native phase outside a mounted MCP page',
  async method => {
    const { service, api, owner } = await mutationFailureFixture();
    api[method].mockResolvedValue({
      success: false,
      error: 'Native mutation rejected',
      failedStage: PluginOperationStage.APPLYING_CONFIGURATION,
    });
    const config = { name: 'Example MCP', transportType: 'stdio' as const, command: 'node' };
    if (method === 'setEnabled')
      await expect(service.setServerEnabled('example', true)).rejects.toThrow(
        'Native mutation rejected',
      );
    else {
      const result =
        method === 'create'
          ? await service.createServer(config)
          : method === 'update'
            ? await service.updateServer('example', config)
            : method === 'delete'
              ? await service.deleteServer('example')
              : await service.syncConfig();
      expect(result.success).toBe(false);
    }
    expect(owner.snapshot()).toEqual([]);
    expect(owner.failureSnapshot()).toEqual([
      expect.objectContaining({
        message: 'Native mutation rejected',
        failedStage: PluginOperationStage.APPLYING_CONFIGURATION,
      }),
    ]);
  },
);

test('keeps confirmed MCP inventory when a completed mutation cannot refresh its list', async () => {
  const { service, api, owner } = await mutationFailureFixture();
  const server = {
    id: 'example',
    name: 'Example MCP',
    enabled: false,
    transportType: 'stdio',
    command: 'node',
  } as McpServerConfig;
  api.list.mockResolvedValue({ success: true, servers: [server] });
  await service.loadServers();
  api.setEnabled.mockResolvedValue({ success: true, refreshWarning: true });

  await expect(service.setServerEnabled(server.id, true)).resolves.toEqual([server]);

  expect(service.getServers()).toEqual([server]);
  const reports = owner.failureSnapshot();
  expect(reports).toEqual([
    expect.objectContaining({
      state: 'refresh_failed',
      failedStage: PluginOperationStage.REFRESHING_INVENTORY,
      inventoryRefreshOnly: true,
    }),
  ]);
});

test('reports an extension MCP timeout with its actual cause and refreshes the inventory', async () => {
  const { service, api, owner } = await mutationFailureFixture();
  api.setExtensionEnabled.mockResolvedValue({
    success: false,
    code: 'timed-out',
    operationUnconfirmed: true,
    failedStage: PluginOperationStage.SAVING_CONFIGURATION,
  });
  api.listExtensionServers.mockResolvedValue({ success: true, extensionServers: [] });

  await expect(
    service.setExtensionServerEnabled('extension:provider:example', true),
  ).rejects.toThrow('mcpExtensionMutation.timed-out');
  expect(api.listExtensionServers).toHaveBeenCalledOnce();
  expect(owner.failureSnapshot()).toEqual([
    expect.objectContaining({
      state: 'unconfirmed',
      message: expect.stringMatching(/超时|timed out/i),
      failedStage: PluginOperationStage.SAVING_CONFIGURATION,
    }),
  ]);
});

const appProbeResult = (app = true): McpProbeResult => ({
  available: true,
  tools: [{ name: 'open', ...(app ? { uiResourceUri: 'ui://example/app' } : {}) }],
  resources: [],
  prompts: [],
  latencyMs: 5,
});

const appSupportFixture = async (extension = false) => {
  vi.resetModules();
  let changed!: () => void;
  const server = extension
    ? ({
        id: 'extension:provider:example',
        name: 'Example',
        providerId: 'provider',
        enabled: true,
        supported: true,
        connectionSummary: 'node app.cjs',
      } as ExtensionProvidedMcpServer)
    : ({
        id: 'example',
        name: 'Example',
        enabled: true,
        transportType: 'stdio',
        command: 'node',
        args: ['app.cjs'],
        updatedAt: 1,
      } as McpServerConfig);
  const api = {
    list: vi.fn(async () => ({ success: true, servers: extension ? [] : [{ ...server }] })),
    listExtensionServers: vi.fn(async () => ({
      success: true,
      extensionServers: extension ? [{ ...server }] : [],
    })),
    probe: vi.fn(async () => ({ success: true, result: appProbeResult() })),
    update: vi.fn(async () => ({ success: true, servers: [{ ...server }] })),
  };
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      extensions: { onChanged: (listener: () => void) => ((changed = listener), () => undefined) },
      mcp: api,
    },
  });
  const { mcpService } = await import('./mcpService');
  await Promise.all([mcpService.loadServers(), mcpService.loadExtensionServers()]);
  return { service: mcpService, api, server, changed: () => changed() };
};

test.each([false, true])(
  'retains discovered App capability across inventory reloads (extension=%s)',
  async extension => {
    const { service, api, server } = await appSupportFixture(extension);
    expect(service.getAppSupport(server)).toBeUndefined();
    expect(api.probe).not.toHaveBeenCalled();
    await service.probeServer(server.id);
    await Promise.all([service.loadServers(), service.loadExtensionServers()]);
    expect(service.getAppSupport({ ...server })).toBe(true);

    api.probe.mockResolvedValue({
      success: true,
      result: { ...appProbeResult(), available: false },
    });
    await service.probeServer(server.id);
    expect(service.getAppSupport(server)).toBe(true);

    api.probe.mockResolvedValue({ success: true, result: appProbeResult(false) });
    await service.probeServer(server.id);
    expect(service.getAppSupport(server)).toBe(false);
  },
);

test('configuration changes discard App hints and fence delayed probes', async () => {
  const { service, api, server } = await appSupportFixture();
  await service.probeServer(server.id);
  expect(service.getAppSupport(server)).toBe(true);
  expect(service.getAppSupport({ ...server, name: 'Another connection' })).toBeUndefined();
  let finish!: (result: { success: boolean; result: McpProbeResult }) => void;
  api.probe.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
  const pending = service.probeServer(server.id);
  await service.updateServer(server.id, { command: 'other' });
  finish({ success: true, result: appProbeResult() });
  await pending;
  expect(service.getAppSupport(server)).toBeUndefined();
});

test('extension changes discard App hints and fence delayed probes', async () => {
  const { service, api, server, changed } = await appSupportFixture(true);
  await service.probeServer(server.id);
  let finish!: (result: { success: boolean; result: McpProbeResult }) => void;
  api.probe.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
  const pending = service.probeServer(server.id);
  changed();
  await service.loadExtensionServers();
  finish({ success: true, result: appProbeResult() });
  await pending;
  expect(service.getAppSupport(server)).toBeUndefined();
});

test('a superseded probe cannot overwrite the newer capability result', async () => {
  const { service, api, server } = await appSupportFixture();
  let finish!: (result: { success: boolean; result: McpProbeResult }) => void;
  api.probe.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
  const pending = service.probeServer(server.id);
  api.probe.mockResolvedValueOnce({ success: true, result: appProbeResult(false) });
  await service.probeServer(server.id);
  finish({ success: true, result: appProbeResult() });
  await pending;
  expect(service.getAppSupport(server)).toBe(false);
});

test('an old extension inventory read cannot restore state after a native switch', async () => {
  vi.resetModules();
  let finishInitial!: (result: unknown) => void;
  const disabled = { id: 'extension:plugin:server', name: 'server', enabled: false };
  const listExtensionServers = vi
    .fn()
    .mockReturnValueOnce(
      new Promise(resolve => {
        finishInitial = resolve;
      }),
    )
    .mockResolvedValue({ success: true, extensionServers: [disabled] });
  const setExtensionEnabled = vi.fn(async () => ({ success: true, extensionServers: [disabled] }));
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      extensions: { onChanged: () => () => undefined },
      mcp: { listExtensionServers, setExtensionEnabled },
    },
  });
  const { mcpService } = await import('./mcpService');
  const initial = mcpService.loadExtensionServers();
  await mcpService.setExtensionServerEnabled(disabled.id, false);
  finishInitial({ success: true, extensionServers: [{ ...disabled, enabled: true }] });
  expect(await initial).toEqual([disabled]);
  expect(mcpService.getExtensionServers()).toEqual([disabled]);
  expect(setExtensionEnabled).toHaveBeenCalledTimes(1);
});

test.each(['create', 'update', 'delete', 'setEnabled'])(
  'a list started before MCP %s cannot overwrite its confirmed inventory',
  async operation => {
    vi.resetModules();
    let finishOld!: (result: { success: boolean; servers: McpServerConfig[] }) => void;
    const current = { id: 'current', name: 'Current server' } as McpServerConfig;
    const list = vi.fn(
      () =>
        new Promise(resolve => {
          finishOld = resolve;
        }),
    );
    const mutate = vi.fn(async () => ({ success: true, servers: [current] }));
    Object.defineProperty(window, 'electron', {
      configurable: true,
      value: { mcp: { list, [operation]: mutate } },
    });
    const { mcpService } = await import('./mcpService');
    const oldLoad = mcpService.loadServers();

    if (operation === 'create')
      await mcpService.createServer({
        name: 'Current server',
        transportType: 'stdio',
        command: 'node',
      });
    if (operation === 'update')
      await mcpService.updateServer('current', { name: 'Current server' });
    if (operation === 'delete') await mcpService.deleteServer('removed');
    if (operation === 'setEnabled') await mcpService.setServerEnabled('current', true);
    finishOld({ success: true, servers: [] });

    expect(await oldLoad).toEqual([current]);
    expect(mcpService.getServers()).toEqual([current]);
  },
);

test('a delayed MCP mutation reply cannot overwrite a newer confirmed deletion', async () => {
  vi.resetModules();
  let finishUpdate!: (result: { success: boolean; servers: McpServerConfig[] }) => void;
  const removed = { id: 'removed' } as McpServerConfig;
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      mcp: {
        list: vi.fn(async () => ({ success: true, servers: [] })),
        update: vi.fn(
          () =>
            new Promise(resolve => {
              finishUpdate = resolve;
            }),
        ),
        delete: vi.fn(async () => ({ success: true, servers: [] })),
      },
    },
  });
  const { mcpService } = await import('./mcpService');
  const updating = mcpService.updateServer('removed', { name: 'Updated server' });

  await mcpService.deleteServer('removed');
  finishUpdate({ success: true, servers: [removed] });

  expect(await updating).toMatchObject({ success: true, servers: [] });
  expect(mcpService.getServers()).toEqual([]);
});

test('a superseded failed MCP list preserves the confirmed inventory', async () => {
  vi.resetModules();
  let rejectOld!: (error: Error) => void;
  const current = { id: 'current' } as McpServerConfig;
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      mcp: {
        list: vi.fn(
          () =>
            new Promise((_resolve, reject) => {
              rejectOld = reject;
            }),
        ),
        create: vi.fn(async () => ({ success: true, servers: [current] })),
      },
    },
  });
  const { mcpService } = await import('./mcpService');
  const oldLoad = mcpService.loadServers();

  await mcpService.createServer({ name: 'Current', transportType: 'stdio', command: 'node' });
  rejectOld(new Error('IPC failed'));

  expect(await oldLoad).toEqual([current]);
  expect(mcpService.getServers()).toEqual([current]);
});

test('deduplicates inventory requests, keeps a snapshot, and refreshes after extension changes', async () => {
  vi.resetModules();
  let changed!: () => void;
  const listExtensionServers = vi.fn(async () => ({
    success: true,
    extensionServers: [{ id: 'initial' }],
  }));
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      extensions: {
        onChanged: (callback: () => void) => {
          changed = callback;
          return () => undefined;
        },
      },
      mcp: { listExtensionServers },
    },
  });
  const { mcpService } = await import('./mcpService');
  await Promise.all([mcpService.loadExtensionServers(), mcpService.loadExtensionServers()]);
  expect(listExtensionServers).toHaveBeenCalledOnce();
  expect(mcpService.getExtensionServers()).toEqual([{ id: 'initial' }]);
  changed();
  expect(mcpService.getExtensionServers()).toBeNull();
  listExtensionServers.mockResolvedValue({ success: true, extensionServers: [{ id: 'updated' }] });
  await mcpService.loadExtensionServers();
  expect(mcpService.getExtensionServers()).toEqual([{ id: 'updated' }]);
});

test('does not publish an inventory response overtaken by an extension change', async () => {
  vi.resetModules();
  let changed!: () => void;
  let finish!: (result: { success: boolean; extensionServers: { id: string }[] }) => void;
  const listExtensionServers = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({ success: true, extensionServers: [{ id: 'current' }] });
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      extensions: {
        onChanged: (callback: () => void) => {
          changed = callback;
          return () => undefined;
        },
      },
      mcp: { listExtensionServers },
    },
  });
  const { mcpService } = await import('./mcpService');
  const pending = mcpService.loadExtensionServers();
  changed();
  finish({ success: true, extensionServers: [{ id: 'stale' }] });
  expect(await pending).toEqual([{ id: 'current' }]);
  expect(mcpService.getExtensionServers()).toEqual([{ id: 'current' }]);
});

test('a list consumed after a same-turn mutation cannot restore the prior MCP switch state', async () => {
  vi.resetModules();
  let finishRead!: (result: { success: boolean; servers: McpServerConfig[] }) => void;
  let finishSwitch!: (result: { success: boolean; servers: McpServerConfig[] }) => void;
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      mcp: {
        list: vi.fn(() => new Promise(resolve => (finishRead = resolve))),
        setEnabled: vi.fn(() => new Promise(resolve => (finishSwitch = resolve))),
      },
    },
  });
  const server = { id: 'example', enabled: true } as McpServerConfig;
  const { mcpService } = await import('./mcpService');
  const consumed: boolean[] = [];
  const reading = mcpService.loadServers().then(servers => consumed.push(servers[0].enabled));
  const switching = mcpService
    .setServerEnabled(server.id, false)
    .then(servers => consumed.push(servers[0].enabled));
  finishRead({ success: true, servers: [server] });
  finishSwitch({ success: true, servers: [{ ...server, enabled: false }] });
  await Promise.all([reading, switching]);

  expect(consumed[consumed.length - 1]).toBe(false);
  expect(mcpService.getServers()[0].enabled).toBe(false);
});

test('preserves the confirmed MCP inventory and read failure after a supplementary query fails', async () => {
  vi.resetModules();
  let finishUpdate!: (result: { success: boolean; servers: McpServerConfig[] }) => void;
  const newer = { id: 'newer', name: 'Newer native server' } as McpServerConfig;
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      mcp: {
        list: vi.fn(async () => ({ success: false, error: 'Native inventory unavailable' })),
        update: vi.fn(() => new Promise(resolve => (finishUpdate = resolve))),
        create: vi.fn(async () => ({ success: true, servers: [newer] })),
      },
    },
  });
  const { mcpService } = await import('./mcpService');
  const updating = mcpService.updateServer('example', { name: 'Updated' });
  await mcpService.createServer({ name: newer.name, transportType: 'stdio', command: 'node' });
  finishUpdate({ success: true, servers: [] });

  expect(await updating).toMatchObject({ success: true, servers: [newer] });
  expect(mcpService.getServers()).toEqual([newer]);
  expect(mcpService.hasServerLoadFailed()).toBe(true);
});

test('an extension change after normalization still supersedes the pending provider-list consumer', async () => {
  vi.resetModules();
  let changed!: () => void;
  let finish!: (result: { success: boolean; extensionServers: { id: string }[] }) => void;
  const listExtensionServers = vi
    .fn()
    .mockReturnValueOnce(new Promise(resolve => (finish = resolve)))
    .mockResolvedValue({ success: true, extensionServers: [{ id: 'newer-provider' }] });
  Object.defineProperty(window, 'electron', {
    configurable: true,
    value: {
      extensions: { onChanged: (listener: () => void) => ((changed = listener), () => undefined) },
      mcp: { listExtensionServers },
    },
  });
  const { mcpService } = await import('./mcpService');
  const oldRead = mcpService.loadExtensionServers();
  finish({ success: true, extensionServers: [{ id: 'old-provider' }] });
  await Promise.resolve();
  await Promise.resolve();
  changed();
  await mcpService.loadExtensionServers();

  expect(await oldRead).toEqual([{ id: 'newer-provider' }]);
  expect(mcpService.getExtensionServers()).toEqual([{ id: 'newer-provider' }]);
  expect(listExtensionServers).toHaveBeenCalledTimes(2);
});
