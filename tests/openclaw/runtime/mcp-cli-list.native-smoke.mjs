import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { resolveNativeSmokeTarget } from './native-smoke-target.mjs';

const exec = promisify(execFile);
const { runtimeRoot, executable } = resolveNativeSmokeTarget();

test('native MCP list, show and status share extension declarations and preserve explicit overrides', async () => {
  const prefix = 'mcp-cli-list-';
  const state = mkdtempSync(path.join(os.tmpdir(), prefix));
  const workspace = path.join(state, 'workspace');
  const configPath = path.join(state, 'openclaw.json');
  const sideEffect = path.join(state, 'executed');
  const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value));
  let connectionAttempts = 0;
  const httpEndpoint = createServer(socket => {
    connectionAttempts += 1;
    socket.destroy();
  });
  try {
    mkdirSync(workspace);
    httpEndpoint.listen(0, '127.0.0.1');
    await once(httpEndpoint, 'listening');
    const { port } = httpEndpoint.address();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^OPENCLAW_|^NODE_OPTIONS$|^ELECTRON_RUN_AS_NODE$/iu.test(key),
    ));
    Object.assign(env, {
      OPENCLAW_HOME: state,
      OPENCLAW_STATE_DIR: state,
      OPENCLAW_CONFIG_PATH: configPath,
      OPENCLAW_NO_RESPAWN: '1',
      NODE_DISABLE_COMPILE_CACHE: '1',
    });
    const run = (entry, ...args) => exec(executable, [path.join(runtimeRoot, entry), 'mcp', ...args], {
      env, cwd: workspace, windowsHide: true, timeout: 30_000,
    });
    const flagExecution = `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(sideEffect)}, 'unexpected execution');`;
    const canaries = {
      argv: 'fixture-argv-secret',
      env: 'fixture-environment-secret',
      header: 'fixture-header-secret',
    };
    const statusCanary = 'fixture-unrecognized-status-value';
    const stdio = { command: executable, args: ['./server.mjs'], cwd: '.' };
    function nativePlugin(root, id, mcpServers) {
      const directory = path.join(root, id);
      mkdirSync(directory, { recursive: true });
      writeJson(path.join(directory, 'package.json'), {
        name: id, type: 'module', openclaw: { extensions: ['./index.js'] },
      });
      writeJson(path.join(directory, 'openclaw.plugin.json'), {
        id, configSchema: { type: 'object', additionalProperties: false }, mcpServers,
      });
      writeFileSync(path.join(directory, 'index.js'), flagExecution);
      writeFileSync(path.join(directory, 'server.mjs'), flagExecution);
      return directory;
    }

    const native = nativePlugin(state, 'list-native-fixture', {
      'native-only': {
        ...stdio,
        args: ['./server.mjs', '--api-key', canaries.argv],
        env: { MCP_TOKEN: canaries.env },
        auth: statusCanary,
        toolFilter: { include: ['diagram_*'], unrecognized: statusCanary },
        codex: { unrecognized: statusCanary },
        requestTimeoutMs: 1250,
      },
      'native-http': {
        url: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: `Bearer ${canaries.header}` },
        auth: 'oauth',
      },
      shadowed: stdio,
      'default-disabled': { ...stdio, enabled: false },
    });
    const disabled = nativePlugin(state, 'list-disabled-fixture', { 'parent-disabled': stdio });
    nativePlugin(path.join(workspace, '.openclaw', 'extensions'), 'list-workspace-fixture', { 'workspace-only': stdio });
    const bundle = path.join(state, 'list-bundle-fixture');
    mkdirSync(path.join(bundle, '.claude-plugin'), { recursive: true });
    writeJson(path.join(bundle, '.claude-plugin', 'plugin.json'), { name: 'list-bundle-fixture' });
    writeJson(path.join(bundle, '.mcp.json'), { mcpServers: { 'bundle-only': stdio } });
    writeFileSync(path.join(bundle, 'server.mjs'), flagExecution);
    const config = {
      agents: { ownership: 'explicit', entries: { main: {} }, defaults: { workspace } },
      plugins: {
        allow: ['list-native-fixture', 'list-bundle-fixture', 'list-disabled-fixture', 'list-workspace-fixture'],
        load: { paths: [native, bundle, disabled] },
        entries: {
          'list-native-fixture': { enabled: true },
          'list-bundle-fixture': { enabled: true },
          'list-disabled-fixture': { enabled: false },
          'list-workspace-fixture': { enabled: true },
        },
      },
      mcp: { servers: {
        configured: { command: executable, args: [path.join(native, 'server.mjs')] },
        shadowed: { enabled: false },
      } },
    };
    writeJson(configPath, config);
    const before = readFileSync(configPath, 'utf8');
    const publicCli = 'openclaw.mjs';
    const bundleCli = process.platform === 'win32' ? 'gateway-launcher.cjs' : 'gateway-bundle.mjs';
    // Native CLI startup can briefly hold a SQLite schema lock on fresh state.
    const plain = await run(bundleCli, 'list');
    const packaged = await run(publicCli, 'list', '--json');
    const bundled = await run(bundleCli, 'list', '--json');
    const listed = JSON.parse(packaged.stdout);
    assert.deepEqual(JSON.parse(bundled.stdout), listed);
    assert.deepEqual(Object.keys(listed).sort(), [
      'bundle-only', 'configured', 'native-http', 'native-only', 'shadowed', 'workspace-only',
    ]);
    assert.equal(listed['native-only'].args[0], path.join(native, 'server.mjs'));
    assert.deepEqual(listed.shadowed, { enabled: false });
    assert.deepEqual(listed.configured, config.mcp.servers.configured);
    assert.match(plain.stdout, /^- native-only \(extension: list-native-fixture\)$/mu);
    assert.match(plain.stdout, /^- shadowed \(disabled\)$/mu);

    const showAll = await run(publicCli, 'show', '--json');
    const showNative = await run(bundleCli, 'show', 'native-only', '--json');
    const showBundle = await run(publicCli, 'show', 'bundle-only');
    const showDisabled = await run(bundleCli, 'show', 'shadowed', '--json');
    assert.deepEqual(JSON.parse(showAll.stdout), listed);
    assert.deepEqual(JSON.parse(showNative.stdout), listed['native-only']);
    assert.match(showBundle.stdout, /^OpenClaw-managed MCP server "bundle-only" /u);
    assert.deepEqual(JSON.parse(showBundle.stdout.slice(showBundle.stdout.indexOf('\n') + 1)), listed['bundle-only']);
    assert.deepEqual(JSON.parse(showDisabled.stdout), { enabled: false });
    await assert.rejects(run(bundleCli, 'show', 'constructor', '--json'), error => {
      assert.equal(error.code, 1);
      const result = JSON.parse(error.stdout);
      assert.equal(result.ok, false);
      assert.equal(result.error.type, 'cli_error');
      assert.match(result.error.message, /No MCP server named "constructor"/u);
      return true;
    });
    const statusVerbose = await run(publicCli, 'status', '--verbose');
    assert.match(statusVerbose.stdout, /^- native-only: stdio tool-filtered\r?\n  launch: [^\r\n]+\r?\n  timeouts: [^\r\n]+ request=1250ms\r?\n  tools: \{"include":\["diagram_\*"\]\}$/mu);
    assert.match(statusVerbose.stdout, /^- bundle-only: stdio$/mu);
    assert.match(statusVerbose.stdout, /^- shadowed: disabled$/mu);
    const statusJson = await run(bundleCli, 'status', '--json');
    const status = JSON.parse(statusJson.stdout);
    assert.equal(status.path, configPath);
    assert.deepEqual(status.servers.map(server => server.name), Object.keys(listed).sort());
    const statusByName = Object.fromEntries(status.servers.map(server => [server.name, server]));
    assert.deepEqual(statusByName.shadowed, { name: 'shadowed', configured: true, enabled: false, ok: false });
    assert.equal(statusByName['native-http'].authStatus.hasTokens, false);
    for (const output of [plain, packaged, bundled, showAll, showNative, showBundle, showDisabled, statusVerbose, statusJson]) {
      for (const canary of Object.values(canaries)) {
        assert.equal((output.stdout + output.stderr).includes(canary), false);
      }
    }
    for (const output of [statusVerbose, statusJson]) {
      assert.equal((output.stdout + output.stderr).includes(statusCanary), false);
    }
    assert.equal(readFileSync(configPath, 'utf8'), before);

    config.agents.entries.other = {};
    writeJson(configPath, config);
    const shared = await run(bundleCli, 'list', '--json');
    assert.equal(Object.hasOwn(JSON.parse(shared.stdout), 'workspace-only'), false);
    assert.equal(Object.hasOwn(JSON.parse(shared.stdout), 'native-only'), true);
    assert.match(shared.stderr, /Workspace plugin discovery was skipped/u);
    const sharedShow = await run(bundleCli, 'show', '--json');
    assert.deepEqual(JSON.parse(sharedShow.stdout), JSON.parse(shared.stdout));
    assert.match(sharedShow.stderr, /Workspace plugin discovery was skipped/u);
    const sharedStatus = await run(bundleCli, 'status', '--json');
    assert.deepEqual(JSON.parse(sharedStatus.stdout).servers.map(server => server.name), Object.keys(JSON.parse(shared.stdout)).sort());
    assert.match(sharedStatus.stderr, /Workspace plugin discovery was skipped/u);
    const explicitShow = await run(bundleCli, 'show', 'configured', '--json');
    assert.deepEqual(JSON.parse(explicitShow.stdout), config.mcp.servers.configured);
    assert.doesNotMatch(explicitShow.stderr, /Workspace plugin discovery was skipped/u);
    assert.equal(existsSync(sideEffect), false);
    assert.equal(connectionAttempts, 0);
  } finally {
    if (httpEndpoint.listening) await new Promise(resolve => httpEndpoint.close(resolve));
    assert.equal(path.dirname(path.resolve(state)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(state).startsWith(prefix));
    rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
