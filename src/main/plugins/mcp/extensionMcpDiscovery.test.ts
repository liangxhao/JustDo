import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';

import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import {
  discoverExtensionMcpOverrideNames,
  discoverExtensionMcpServers,
  parseExtensionMcpInventory,
  readNativeMcpServerNames,
} from './extensionMcpDiscovery';

it('does not prepare or inspect the native runtime when there are no extension overrides to retain', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ownership-'));
  try {
    const configPath = path.join(directory, 'openclaw.json');
    const manager = { getConfigPath: () => configPath } as OpenClawEngineManager;
    const discover = vi.fn();
    expect(await discoverExtensionMcpOverrideNames(manager, new Set(), discover)).toEqual(
      new Set(),
    );
    fs.writeFileSync(
      configPath,
      JSON.stringify({ mcp: { servers: { user: { command: 'node' } } } }),
    );
    expect(await discoverExtensionMcpOverrideNames(manager, new Set(['user']), discover)).toEqual(
      new Set(),
    );
    expect(discover).not.toHaveBeenCalled();
    fs.writeFileSync(configPath, '{ /* authored configuration */ mcp: { servers: { user: { command: \'node\', }, }, }, }');
    expect(readNativeMcpServerNames(configPath, true)).toEqual(new Set(['user']));
    fs.writeFileSync(configPath, '{ damaged JSON');
    expect(await discoverExtensionMcpOverrideNames(manager, new Set(), discover)).toEqual(
      new Set(),
    );
    expect(discover).not.toHaveBeenCalled();
    fs.writeFileSync(
      configPath,
      JSON.stringify({ mcp: { servers: { user: { command: 'node' } } } }),
    );
    discover.mockResolvedValue(['plugin-server']);
    expect(await discoverExtensionMcpOverrideNames(manager, new Set(), discover)).toEqual(
      new Set(['plugin-server']),
    );
    discover.mockRejectedValue(new Error('metadata unavailable'));
    await expect(discoverExtensionMcpOverrideNames(manager, new Set(), discover)).rejects.toThrow(
      'metadata unavailable',
    );
  } finally {
    expect(path.dirname(path.resolve(directory))).toBe(path.resolve(os.tmpdir()));
    expect(path.basename(directory).startsWith('mcp-ownership-')).toBe(true);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('parseExtensionMcpInventory', () => {
  it('does not project MCP servers from foreign plugin formats', () => {
    expect(
      parseExtensionMcpInventory([
        {
          plugin: {
            id: 'calendar-bundle',
            format: 'bundle',
          },
          mcpServers: [{ name: 'calendar', enabled: true }],
        },
      ]),
    ).toEqual([]);
  });

  it('projects native transport support and effective enablement', () => {
    expect(parseExtensionMcpInventory([
      {
        plugin: { id: 'transport-demo', format: 'openclaw', origin: 'global' },
        mcpServers: [
          { name: 'stdio', enabled: true, unsupported: false },
          { name: 'http', enabled: false, unsupported: false },
          { name: 'invalid', enabled: false, unsupported: true },
        ],
      },
    ])).toMatchObject([
      { name: 'stdio', enabled: true, supported: true },
      { name: 'http', enabled: false, supported: true },
      { name: 'invalid', enabled: false, supported: false },
    ]);
  });

  it('returns exported native extension MCP metadata with its origin', () => {
    const makeEntry = (enabled: boolean) => ({
      plugin: {
        id: 'plugin-smoke-demo',
        name: 'Plugin Smoke Demo',
        format: 'openclaw',
        origin: 'global',
      },
      mcpServers: [{ name: 'plugin-smoke-demo', enabled, unsupported: false }],
    });

    expect(parseExtensionMcpInventory([makeEntry(true)])).toEqual([
      {
        id: 'extension:plugin-smoke-demo:plugin-smoke-demo',
        name: 'plugin-smoke-demo',
        providerId: 'plugin-smoke-demo',
        providerName: 'Plugin Smoke Demo',
        providerDescription: '',
        enabled: true,
        supported: true,
        scope: 'personal',
      },
    ]);
    expect(parseExtensionMcpInventory([makeEntry(false)])).toMatchObject([{ enabled: false }]);
  });

  it('keeps workspace extension MCP servers out of the system scope', () => {
    expect(
      parseExtensionMcpInventory([
        {
          plugin: { id: 'workspace-plugin', format: 'openclaw', origin: 'workspace' },
          mcpServers: [{ name: 'echo', enabled: true }],
        },
      ]),
    ).toMatchObject([{ scope: 'personal', enabled: true }]);
  });

  it('reads native MCP metadata without loading the plugin CLI or entry modules', async () => {
    const manager = {
      buildCliEnvironment: vi.fn(async () => ({
        env: {
          OPENCLAW_STATE_DIR: 'state',
          JUSTDO_ELECTRON_PATH: process.execPath,
        },
        runtimeRoot: 'runtime',
        openclawEntry: 'openclaw.mjs',
      })),
    } as unknown as OpenClawEngineManager;
    const commandRunner = vi.fn(async () => ({ stdout: 'JUSTDO_EXTENSION_MCP=[]' }));

    await expect(discoverExtensionMcpServers(manager, commandRunner)).resolves.toEqual([]);
    expect(commandRunner).toHaveBeenCalledWith(
      process.execPath,
      ['--input-type=module', '-e', expect.stringContaining('loadPluginManifestRegistryCore')],
      {
        cwd: 'runtime',
        env: {
          OPENCLAW_STATE_DIR: 'state',
          JUSTDO_ELECTRON_PATH: process.execPath,
          ELECTRON_RUN_AS_NODE: '1',
          JUSTDO_EXTENSION_MCP_MODE: 'list',
          JUSTDO_EXTENSION_MCP_ID: '',
          JUSTDO_EXTENSION_MCP_URI: '',
        },
      },
    );
  });
});
