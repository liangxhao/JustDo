import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveNativeSmokeTarget } from './native-smoke-target.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const { runtimeRoot, executable } = resolveNativeSmokeTarget();
const fixtureServer = String.raw`
import readline from 'node:readline';
if (process.cwd() !== process.env.EXPECTED_CWD) throw new Error('Wrong native working directory');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  if (request.method === process.env.FIXTURE_LIST_FAILURE) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: {
      code: -32000, message: 'Error POSTing to endpoint: private fixture response',
    } }) + '\n');
    continue;
  }
  let result;
  switch (request.method) {
    case 'initialize': result = { protocolVersion: request.params.protocolVersion,
      capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: 'fixture', version: '1' } }; break;
    case 'ping': result = {}; break;
    case 'tools/list': result = { tools: [{ name: process.env.FIXTURE_TOOL_NAME || 'echo', description: 'Fixture echo', inputSchema: { type: 'object' } }] }; break;
    case 'resources/list': result = { resources: [{ name: 'fixture', uri: 'fixture://data' }] }; break;
    case 'prompts/list': result = { prompts: [{ name: 'fixture-prompt' }] }; break;
    case 'resources/read': result = { contents: [{ uri: request.params.uri, text: 'native resource content' }] }; break;
    default: process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } }) + '\n'); continue;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
}
`;

test('native extension MCP inventory, targeted connection, resources, and parent disable', async () => {
  const stateDir = mkdtempSync(path.join(os.tmpdir(), 'justdo-extension-mcp-'));
  const configPath = path.join(stateDir, 'openclaw.json');
  const config = { agents: { ownership: 'explicit', entries: { main: {} }, defaults: { embeddedAgent: { cyberFailover: { mode: 'off' } } } },
    plugins: { allow: ['native-fixture', 'bundle-fixture'], load: { paths: [] }, entries: {
    'native-fixture': { enabled: true }, 'bundle-fixture': { enabled: true },
  } }, mcp: { servers: {} } };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.toUpperCase().startsWith('OPENCLAW_') &&
    !['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'].includes(key.toUpperCase())));
  Object.assign(env, { OPENCLAW_HOME: stateDir,
    OPENCLAW_STATE_DIR: stateDir, OPENCLAW_CONFIG_PATH: configPath, JUSTDO_ELECTRON_PATH: executable });
  const manager = { getConfigPath: () => configPath,
    buildCliEnvironment: async () => ({ runtimeRoot, env }), buildOutboundProxyEnvironment: inherited => inherited };
  try {
    const adapterFile = path.join(stateDir, 'mcp-adapter.cjs');
    const discoveryFile = path.join(stateDir, 'mcp-discovery.cjs');
    require('esbuild').buildSync({
      entryPoints: {
        'mcp-adapter': path.join(root, 'src/main/plugins/mcp/extensionMcpRuntime.ts'),
        'mcp-discovery': path.join(root, 'src/main/plugins/mcp/extensionMcpDiscovery.ts'),
      },
      bundle: true, platform: 'node', format: 'cjs', outExtension: { '.js': '.cjs' }, outdir: stateDir,
    });
    const { runExtensionMcpOperation } = require(adapterFile);
    const { discoverExtensionMcpOverrideNamesForConfigSync, discoverNativeMcpDataBindings } = require(discoveryFile);
    for (const format of ['native', 'bundle']) {
      const pluginDir = path.join(stateDir, `${format}-fixture`);
      mkdirSync(pluginDir);
      writeFileSync(path.join(pluginDir, 'server.mjs'), fixtureServer);
      const mcpServers = { [`${format}-echo`]: { command: process.execPath, args: ['./server.mjs'], cwd: '.', env: { EXPECTED_CWD: pluginDir, MCP_TOKEN: 'private-fixture-token' } },
        [`${format}-untested`]: { command: 'must-never-be-launched-by-targeted-probe' } };
      if (format === 'native') {
        mcpServers['outside-cwd'] = { command: process.execPath, cwd: stateDir };
        mcpServers.remote = { url: 'https://mcp.example.invalid/' };
      }
      if (format === 'native') {
        writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ name: 'native-fixture', type: 'module', openclaw: { extensions: ['./index.js'] } }));
        writeFileSync(path.join(pluginDir, 'index.js'), 'throw new Error("Plugin code must not execute during MCP metadata or testing");');
        writeFileSync(path.join(pluginDir, 'openclaw.plugin.json'), JSON.stringify({ id: 'native-fixture', mcpServers, configSchema: { type: 'object', properties: {} } }));
      } else {
        mkdirSync(path.join(pluginDir, '.claude-plugin'));
        writeFileSync(path.join(pluginDir, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'bundle-fixture' }));
        writeFileSync(path.join(pluginDir, '.mcp.json'), JSON.stringify({ mcpServers }));
      }
      config.plugins.load.paths.push(pluginDir);
    }
    writeFileSync(configPath, JSON.stringify(config));
    const packageStdio = () => runExtensionMcpOperation(manager, 'package-stdio', JSON.stringify({
      pluginIds: ['native-fixture'], installPath: path.join(stateDir, 'native-fixture'), workspaceDirs: [],
    }));
    assert.deepEqual(await packageStdio(), [
      { name: 'native-echo', owner: 'native-fixture' },
      { name: 'native-untested', owner: 'native-fixture' },
    ]);
    const inventory = await runExtensionMcpOperation(manager, 'list');
    assert.deepEqual(inventory.filter(entry => ['bundle-fixture', 'native-fixture'].includes(entry.plugin.id))
      .map(entry => entry.plugin.id).sort(), ['bundle-fixture', 'native-fixture']);
    assert.ok(inventory.filter(entry => !['bundle-fixture', 'native-fixture'].includes(entry.plugin.id))
      .every(entry => entry.mcpServers.every(server => server.enabled === false)),
    'Other bundled metadata does not enable MCP outside the fixture allowlist');
    for (const format of ['native', 'bundle']) {
      const entry = inventory.find(entry => entry.plugin.id === `${format}-fixture`);
      assert.equal(entry.mcpServers.find(server => server.name === `${format}-echo`).enabled, true);
      assert.equal(entry.mcpServers.find(server => server.name === `${format}-echo`).toggleable, true);
      assert.equal(entry.mcpServers.find(server => server.name === `${format}-echo`).configurable, true);
      const id = `extension:${format}-fixture:${format}-echo`;
      const definition = await runExtensionMcpOperation(manager, 'settings', id);
      assert.equal(definition.command, process.execPath);
      assert.ok(path.isAbsolute(definition.args[0]));
      assert.equal(definition.env.MCP_TOKEN, '__OPENCLAW_REDACTED__');
      assert.ok(!JSON.stringify(definition).includes('private-fixture-token'));
      const result = await runExtensionMcpOperation(manager, 'probe', id);
      assert.equal(result.available, true, JSON.stringify(result));
      assert.deepEqual(result.tools.map(tool => tool.name), ['echo']);
      assert.deepEqual(result.resources.map(resource => resource.uri), ['fixture://data']);
      assert.deepEqual(result.prompts.map(prompt => prompt.name), ['fixture-prompt']);
      const content = await runExtensionMcpOperation(manager, 'read', id, 'fixture://data');
      assert.equal(content.contents[0].text, 'native resource content');
    }
    config.mcp.servers['native-echo'] = { enabled: false };
    writeFileSync(configPath, JSON.stringify(config));
    const serverDisabled = await runExtensionMcpOperation(manager, 'list');
    assert.equal(serverDisabled.find(entry => entry.plugin.id === 'native-fixture').mcpServers.find(server => server.name === 'native-echo').enabled, false);
    const disabledMetadata = serverDisabled.find(entry => entry.plugin.id === 'native-fixture').mcpServers.find(server => server.name === 'native-echo');
    assert.equal(disabledMetadata.toggleable, true);
    assert.equal(disabledMetadata.transportType, 'stdio');
    assert.equal(disabledMetadata.requestTimeoutMs, 60000);
    for (const format of ['native', 'bundle']) {
      config.mcp.servers[`${format}-echo`] = { enabled: false };
      writeFileSync(configPath, JSON.stringify(config));
      const before = readFileSync(configPath, 'utf8');
      const id = `extension:${format}-fixture:${format}-echo`;
      const definition = await runExtensionMcpOperation(manager, 'settings', id);
      assert.equal(definition.command, process.execPath);
      assert.ok(definition.args.length > 0);
      const probe = await runExtensionMcpOperation(manager, 'probe', id);
      assert.equal(probe.available, true, JSON.stringify(probe));
      assert.deepEqual(probe.tools.map(tool => tool.name), ['echo']);
      const content = await runExtensionMcpOperation(manager, 'read', id, 'fixture://data');
      assert.equal(content.contents[0].text, 'native resource content');
      assert.equal(readFileSync(configPath, 'utf8'), before);
      const after = await runExtensionMcpOperation(manager, 'list');
      assert.equal(after.find(entry => entry.plugin.id === `${format}-fixture`).mcpServers.find(server => server.name === `${format}-echo`).enabled, false);
    }

    const nativeDir = path.join(stateDir, 'native-fixture');
    config.mcp.servers['native-echo'] = { enabled: false, suspensionId: '9d687742-1bbc-4194-a348-e76594aa104d' };
    writeFileSync(configPath, JSON.stringify(config));
    assert.deepEqual(await packageStdio(), [{ name: 'native-untested', owner: 'native-fixture' }]);
    const suspendedInventory = await runExtensionMcpOperation(manager, 'list');
    const suspended = suspendedInventory.find(entry => entry.plugin.id === 'native-fixture')
      .mcpServers.find(server => server.name === 'native-echo');
    assert.equal(suspended.enabled, false);
    assert.equal(suspended.toggleable, false);

    config.mcp.servers['native-echo'] = { command: process.execPath,
      args: [path.join(nativeDir, 'server.mjs')], cwd: nativeDir,
      enabled: false, env: { EXPECTED_CWD: nativeDir, FIXTURE_TOOL_NAME: 'configured_echo' } };
    writeFileSync(configPath, JSON.stringify(config));
    const disabledOverrideConfig = readFileSync(configPath, 'utf8');
    const configured = await runExtensionMcpOperation(manager, 'probe', 'extension:native-fixture:native-echo');
    assert.equal(configured.available, true);
    assert.deepEqual(configured.tools.map(tool => tool.name), ['configured_echo']);
    assert.equal(readFileSync(configPath, 'utf8'), disabledOverrideConfig);
    delete config.mcp.servers['native-echo'].enabled;
    config.plugins.entries['native-fixture'].enabled = false;
    writeFileSync(configPath, JSON.stringify(config));
    const independent = await runExtensionMcpOperation(manager, 'list');
    assert.equal(independent.find(entry => entry.plugin.id === 'native-fixture').mcpServers.find(server => server.name === 'native-echo').enabled, true);
    const independentProbe = await runExtensionMcpOperation(manager, 'probe', 'extension:native-fixture:native-echo');
    assert.deepEqual(independentProbe.tools.map(tool => tool.name), ['configured_echo']);
    config.plugins.entries['native-fixture'].enabled = true;
    for (const method of ['resources/list', 'prompts/list']) {
      config.mcp.servers['native-echo'].env.FIXTURE_LIST_FAILURE = method;
      writeFileSync(configPath, JSON.stringify(config));
      const failure = await runExtensionMcpOperation(manager, 'probe', 'extension:native-fixture:native-echo');
      assert.equal(failure.available, false);
      assert.ok(failure.error.includes('[redacted response body]'));
      assert.ok(!failure.error.includes('private fixture response'));
    }
    delete config.mcp.servers['native-echo'];
    writeFileSync(configPath, JSON.stringify(config));
    const restored = await runExtensionMcpOperation(manager, 'probe', 'extension:native-fixture:native-echo');
    assert.deepEqual(restored.tools.map(tool => tool.name), ['echo']);
    config.plugins.entries['native-fixture'].enabled = false;
    writeFileSync(configPath, JSON.stringify(config));
    const disabled = await runExtensionMcpOperation(manager, 'list');
    assert.equal(disabled.find(entry => entry.plugin.id === 'native-fixture').mcpServers[0].enabled, false);
    assert.equal(disabled.find(entry => entry.plugin.id === 'native-fixture').mcpServers[0].configurable, true);
    await assert.rejects(runExtensionMcpOperation(manager, 'probe', 'extension:native-fixture:native-echo'));
    await assert.rejects(runExtensionMcpOperation(manager, 'probe', 'extension:wrong-owner:bundle-echo'));

    const manifestPath = path.join(nativeDir, 'openclaw.plugin.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.mcpServers['managed-data'] = { command: process.execPath, env: { PLUGIN_DATA: '${PLUGIN_DATA}' } };
    writeFileSync(manifestPath, JSON.stringify(manifest));
    config.plugins.allow.push('runtime-services');
    config.plugins.entries['runtime-services'] = { enabled: true, hooks: { allowPromptInjection: false },
      config: { settledFinalizationMaxRetries: 4 } };
    config.agents.defaults.heartbeat = { every: '0m' };
    config.skills = { workshop: { autonomous: { mode: 'off' } } };
    config.plugins.entries['native-fixture'].enabled = true;
    config.mcp.servers['native-echo'] = { enabled: false };
    const priorConfig = JSON.stringify(config);
    writeFileSync(configPath, priorConfig);

    await assert.rejects(runExtensionMcpOperation(manager, 'list'), /Native extension MCP operation failed/);
    const preSyncInventory = await runExtensionMcpOperation(manager, 'config-sync-list');
    const extensionServers = preSyncInventory.find(entry => entry.plugin.id === 'native-fixture').mcpServers;
    assert.equal(extensionServers.find(server => server.name === 'native-echo').enabled, false);
    const ownedNames = await discoverExtensionMcpOverrideNamesForConfigSync(manager, new Set());
    assert.ok(ownedNames.has('native-echo'));
    const { bindings } = await discoverNativeMcpDataBindings(manager, 'config-sync');
    const managedBinding = bindings.find(entry => entry.pluginId === 'native-fixture');
    assert.deepEqual(Object.keys(managedBinding.servers), ['managed-data']);
    assert.equal(readFileSync(configPath, 'utf8'), priorConfig);

    const policyFile = path.join(stateDir, 'policy.json');
    for (const enabled of [true, false, undefined]) {
      const coldStorage = { enabled, afterDays: 47 };
      const source = enabled !== false
        ? { ...config, $include: 'policy.json' }
        : { ...config, session: { maintenance: { $include: 'policy.json' } } };
      writeFileSync(configPath, JSON.stringify(source));
      writeFileSync(policyFile, JSON.stringify(enabled !== false
        ? { session: { maintenance: { coldStorage } } }
        : { coldStorage }));
      const { coldStorageDefaultSource } = await discoverNativeMcpDataBindings(manager, 'config-sync');
      if (enabled === undefined) {
        assert.equal(path.resolve(coldStorageDefaultSource.rootPath), path.resolve(configPath));
        assert.deepEqual(coldStorageDefaultSource.includes.map(include => include.file), [policyFile]);
      } else {
        assert.equal(coldStorageDefaultSource, undefined);
      }
    }

    const invalidSettings = [
      { ...config, plugins: { ...config.plugins, enabled: 'false' } },
      { ...config, agents: { ...config.agents, defaults: { ...config.agents.defaults, unknownOption: true } } },
    ];
    for (const invalid of invalidSettings) {
      writeFileSync(configPath, JSON.stringify(invalid));
      await assert.rejects(discoverNativeMcpDataBindings(manager, 'config-sync'),
        /Native extension MCP operation failed/);
    }

    const brokenIncludeConfig = JSON.stringify({ ...config, $include: 'missing.json' });
    writeFileSync(configPath, brokenIncludeConfig);
    await assert.rejects(discoverExtensionMcpOverrideNamesForConfigSync(manager, new Set()),
      /Native extension MCP operation failed/);
    await assert.rejects(discoverNativeMcpDataBindings(manager, 'config-sync'),
      /Native extension MCP operation failed/);
    assert.equal(readFileSync(configPath, 'utf8'), brokenIncludeConfig);
  } finally {
    assert.equal(path.dirname(path.resolve(stateDir)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(stateDir).startsWith('justdo-extension-mcp-'));
    rmSync(stateDir, { recursive: true, force: true });
  }
});
