import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test, vi } from 'vitest';

import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import { EXTENSION_MCP_SCRIPT, runExtensionMcpOperation } from './extensionMcpRuntime';

function writeRuntimeConfigSdk(dist: string, config: unknown = {}): void {
  const sdk = path.join(dist, 'plugin-sdk');
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(path.join(sdk, 'runtime-config-snapshot.js'),
    `export const captureRuntimeConfigAsyncReader = () => async () => (${JSON.stringify(config)});`);
}

test('passes a server identity as data and projects only the native result', async () => {
  const manager = {
    buildCliEnvironment: vi.fn(async () => ({
      runtimeRoot: 'runtime',
      env: {
        JUSTDO_ELECTRON_PATH: '/bundled/node.exe',
        HTTP_PROXY: 'http://upstream.test:3128',
        mcp_probe_proxy_env: 'inherited value',
      },
    })),
    buildOutboundProxyEnvironment: vi.fn(() => ({
      HTTP_PROXY: 'http://local-proxy.test:8000',
      NODE_EXTRA_CA_CERTS: '/bundle.pem',
      UNRELATED_VALUE: 'ignored',
    })),
  } as unknown as OpenClawEngineManager;
  const runner = vi.fn(async () => ({
    stdout: 'diagnostic line\nJUSTDO_EXTENSION_MCP={"available":true}',
  }));
  const id = 'extension:plugin:name with spaces';
  expect(await runExtensionMcpOperation(manager, 'probe', id, '', runner)).toEqual({
    available: true,
  });
  expect(runner).toHaveBeenCalledWith(
    '/bundled/node.exe',
    ['--input-type=module', '-e', expect.any(String)],
    {
      cwd: 'runtime',
      env: {
        JUSTDO_ELECTRON_PATH: '/bundled/node.exe',
        HTTP_PROXY: 'http://upstream.test:3128',
        MCP_PROBE_PROXY_ENV: JSON.stringify({
          HTTP_PROXY: 'http://local-proxy.test:8000',
          NODE_EXTRA_CA_CERTS: '/bundle.pem',
        }),
        ELECTRON_RUN_AS_NODE: '1',
        JUSTDO_EXTENSION_MCP_MODE: 'probe',
        JUSTDO_EXTENSION_MCP_ID: id,
        JUSTDO_EXTENSION_MCP_URI: '',
      },
    },
  );
});

test.each([
  { mode: 'data', managed: false },
  { mode: 'data', managed: true },
  { mode: 'config-sync-data', managed: true },
])('$mode loads only the required native modules (managed declarations: $managed)', ({ mode, managed }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-mcp-data-'));
  try {
    const dist = path.join(root, 'dist');
    fs.mkdirSync(dist);
    const writeModule = (name: string, source: string) => fs.writeFileSync(path.join(dist, `${name}.mjs`), source);
    let coldStorageDefaultSource;
    if (mode === 'config-sync-data') {
      const rootPath = path.join(root, 'openclaw.json');
      const include = path.join(root, 'session.json');
      const raw = JSON.stringify({ session: { $include: 'session.json' } });
      const includedRaw = '{}';
      const hash = (content: string) => createHash('sha256').update(content).digest('hex');
      const includeSha256 = hash(`present\0${includedRaw}`);
      fs.writeFileSync(rootPath, raw);
      fs.writeFileSync(include, includedRaw);
      const target = fs.realpathSync.native(include);
      fs.writeFileSync(path.join(dist, 'io.runtime.js'), `export async function readConfigFileSnapshotForWrite() {
        return ${JSON.stringify({
          snapshot: { valid: true, config: {}, authoredConfig: { session: {} }, raw, path: rootPath },
          writeOptions: { includeFileHashesForWrite: { [include]: includeSha256 }, includeFileTargetsForWrite: { [include]: target } },
        })};
      }`);
      coldStorageDefaultSource = {
        rootPath, rootTarget: fs.realpathSync.native(rootPath), rootSha256: hash(raw),
        includes: [{ file: include, target, sha256: includeSha256 }],
      };
    } else {
      writeRuntimeConfigSdk(dist);
    }
    writeModule('control-plane-workspace-test', 'export const resolvePluginControlPlaneWorkspace = () => ({});');
    const declaration = { command: 'node', env: { PLUGIN_DATA: '${PLUGIN_DATA}' } };
    const nativePlugins = managed ? [
      { id: 'selected', format: 'openclaw', mcpServers: { shared: declaration, disabled: declaration } },
      { id: 'unselected', format: 'openclaw', mcpServers: { shared: declaration, inactive: declaration } },
    ] : [{ id: 'ordinary', format: 'openclaw', mcpServers: { plain: { command: 'node' } } }];
    writeModule('manifest-registry-test', `export const loadPluginManifestRegistryCore = () => ({ plugins: ${JSON.stringify(nativePlugins)} });`);
    if (managed) writeModule('bundle-mcp-test', `export function loadEnabledBundleMcpConfig({ manifestRegistry }) {
      if (manifestRegistry.plugins.length !== 2) throw new Error('Expected the full registry');
      return { pluginIdsByServer: { shared: 'selected' }, config: { mcpServers: { shared: { command: 'node', args: ['resolved'] } } } };
    }`);

    const output = execFileSync(process.execPath, ['--input-type=module', '-e', EXTENSION_MCP_SCRIPT], {
      cwd: root, env: { ...process.env, JUSTDO_EXTENSION_MCP_MODE: mode }, encoding: 'utf8', windowsHide: true,
    });

    expect(output).toBe(`JUSTDO_EXTENSION_MCP=${JSON.stringify({
      bindings: managed ? [{ pluginId: 'selected', servers: { shared: { command: 'node', args: ['resolved'] } } }] : [],
      declarations: managed ? [
        { pluginId: 'selected', names: ['shared', 'disabled'] },
        { pluginId: 'unselected', names: ['inactive'] },
      ] : [],
      coldStorageDefaultSource,
    })}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lists only OpenClaw extension MCP servers while preserving native shared-name ownership', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-mcp-native-only-'));
  try {
    const dist = path.join(root, 'dist');
    const server = { command: 'node' };
    const authoredConfig = { mcp: { servers: { dormant: server } } };
    writeRuntimeConfigSdk(dist, authoredConfig);
    const plugins = [
      { id: 'native', format: 'openclaw', mcpServers: { nativeOnly: server, shared: server, dormant: server } },
      { id: 'foreign', format: 'bundle', mcpServers: { foreignOnly: server, shared: server, dormant: server } },
    ];
    const writeModule = (name: string, source: string) => fs.writeFileSync(path.join(dist, `${name}.mjs`), source);
    writeModule('control-plane-workspace-test', 'export const resolvePluginControlPlaneWorkspace = () => ({});');
    writeModule('manifest-registry-test', `export const loadPluginManifestRegistryCore = () => ({ plugins: ${JSON.stringify(plugins)} });`);
    writeModule('bundle-mcp-test', `
      export const loadPluginDeclaredMcpServers = plugin => plugin.mcpServers;
      export function loadEnabledBundleMcpConfig({ manifestRegistry }) {
        if (manifestRegistry.plugins.length !== 2) throw new Error('Expected the full registry');
        return {
          pluginIdsByServer: { nativeOnly: 'native', shared: 'foreign', foreignOnly: 'foreign' },
          config: { mcpServers: { nativeOnly: { command: 'node' }, shared: { command: 'node' }, foreignOnly: { command: 'node' } } },
        };
      }
    `);
    writeModule('bundle-mcp-config-test', `
      export const mergeConfiguredBundleMcpServers = (active, { cfg }) => ({
        config: { mcpServers: { ...active.config.mcpServers, ...cfg.mcp.servers } },
      });
    `);
    writeModule('mcp-transport-config-test', 'export const resolveMcpTransportConfig = () => ({ kind: "stdio" });');
    const run = (mode: string, id = '') => execFileSync(
      process.execPath,
      ['--input-type=module', '-e', EXTENSION_MCP_SCRIPT],
      {
        cwd: root, env: { ...process.env, JUSTDO_EXTENSION_MCP_MODE: mode, JUSTDO_EXTENSION_MCP_ID: id },
        encoding: 'utf8', stdio: 'pipe', windowsHide: true,
      },
    );
    const result = (mode: string) => JSON.parse(run(mode).slice('JUSTDO_EXTENSION_MCP='.length));

    expect(result('list')).toEqual([
      {
        plugin: { id: 'native', format: 'openclaw' },
        mcpServers: [
          expect.objectContaining({ name: 'nativeOnly', enabled: true, toggleable: true }),
          expect.objectContaining({ name: 'shared', enabled: false, toggleable: false }),
          expect.objectContaining({ name: 'dormant', enabled: false, configurable: false }),
        ],
      },
    ]);
    expect(result('override-names')).toEqual(['nativeOnly', 'shared', 'dormant', 'foreignOnly']);
    expect(() => run('settings', 'extension:foreign:foreignOnly')).toThrow('Extension MCP server is unavailable');
    expect(() => run('settings', 'extension:native:dormant')).toThrow('Extension MCP server is unavailable');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a workspace with a different active owner excludes a shared MCP name from package suspension', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-mcp-scope-'));
  try {
    const dist = path.join(root, 'dist');
    const installPath = path.join(root, 'installed');
    const workspace = path.join(root, 'project');
    const alternate = path.join(workspace, '.openclaw', 'extensions', 'alternate');
    for (const directory of [dist, installPath, alternate]) fs.mkdirSync(directory, { recursive: true });
    writeRuntimeConfigSdk(dist);
    const writeModule = (name: string, source: string) => fs.writeFileSync(path.join(dist, `${name}.mjs`), source);
    writeModule('control-plane-workspace-test', 'export const resolvePluginControlPlaneWorkspace = () => ({});');
    writeModule('manifest-registry-test', `
      export function loadPluginManifestRegistryCore({ workspaceDir }) {
        return { plugins: [{ id: 'provider', rootDir: workspaceDir ? ${JSON.stringify(alternate)} : ${JSON.stringify(installPath)} }] };
      }
    `);
    writeModule('bundle-mcp-test', `
      export function loadEnabledBundleMcpConfig({ manifestRegistry, workspaceDir }) {
        const launch = { command: 'npx', cwd: manifestRegistry.plugins[0].rootDir };
        return workspaceDir
          ? { pluginIdsByServer: { shared: 'provider' }, config: { mcpServers: { shared: launch } } }
          : { pluginIdsByServer: { shared: 'provider', distinct: 'provider' },
              config: { mcpServers: { shared: launch, distinct: launch } } };
      }
    `);
    writeModule('mcp-transport-config-test', 'export const resolveMcpTransportConfig = (_, raw) => ({ kind: "stdio", ...raw });');

    const output = execFileSync(process.execPath, ['--input-type=module', '-e', EXTENSION_MCP_SCRIPT], {
      cwd: root, encoding: 'utf8', windowsHide: true, env: {
        ...process.env, JUSTDO_EXTENSION_MCP_MODE: 'package-stdio',
        JUSTDO_EXTENSION_MCP_ID: JSON.stringify({ pluginIds: ['provider'], installPath, workspaceDirs: [workspace] }),
      },
    });

    expect(output).toBe('JUSTDO_EXTENSION_MCP=[{"name":"distinct","owner":"provider"}]');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
