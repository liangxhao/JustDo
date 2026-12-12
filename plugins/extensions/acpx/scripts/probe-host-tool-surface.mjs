// Hermetic production-host verification. Private artifact exports are read only
// in this explicit probe; production plugin code uses public SDK contracts.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(import.meta.url);
const plugin = path.resolve(path.dirname(script), '..');
const repo = path.resolve(plugin, '../../..');
const runtime = process.argv[2];
assert.ok(runtime && path.isAbsolute(runtime), 'Pass the prepared locked runtime directory.');
if (!process.argv.includes('--worker')) {
  const { stdout } = await promisify(execFile)(process.execPath, [script, runtime, '--worker'], {
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 32_768,
    env: Object.fromEntries(
      ['SystemRoot', 'WINDIR', 'PATH', 'Path', 'TEMP', 'TMP']
        .filter(key => process.env[key])
        .map(key => [key, process.env[key]]),
    ),
  });
  process.stdout.write(stdout);
} else {
  const tempRoot = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(tempRoot, 'agent-runtime-host-'));
  const workspace = path.join(root, 'project');
  await fs.mkdir(workspace);
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'OPENCLAW_STATE_DIR'])
    process.env[key] = root;
  process.env.OPENCLAW_CONFIG_PATH = path.join(root, 'openclaw.json');
  const dist = path.join(runtime, 'dist');
  const sdk = name => import(pathToFileURL(path.join(dist, 'plugin-sdk', `${name}.js`)).href);
  // Equivalent to the locked public plugin-test-runtime host constructor. Its
  // test-only entry is intentionally absent from the installer payload.
  async function exported(prefix, name) {
    for (const file of (await fs.readdir(dist)).filter(
      file => file.startsWith(prefix) && file.endsWith('.mjs'),
    )) {
      const source = await fs.readFile(path.join(dist, file), 'utf8');
      const binding = new RegExp(
        `\\bexport\\s*\\{[^}]*\\b${name}(?:\\s+as\\s+([\\w$]+))?\\s*[,}]`,
      ).exec(source);
      if (binding) {
        const exportedValue = (await import(pathToFileURL(path.join(dist, file)).href))[binding[1] ?? name];
        assert.equal(typeof exportedValue, 'function', `${file} must export ${name}.`);
        return exportedValue;
      }
    }
    throw new Error(`The locked host test contract is missing ${name}.`);
  }
  const require = createRequire(path.join(plugin, 'package.json'));
  const { build } = createRequire(path.join(repo, 'package.json'))('esbuild');
  const buildRoot = path.join(repo, 'build', 'agent-runtime-probes');
  await fs.mkdir(buildRoot, { recursive: true });
  const output = path.join(buildRoot, `host-tools-${process.pid}.mjs`);
  await build({
    entryPoints: [path.join(plugin, 'src/harness/host-tool-bridge.ts')],
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    define: {
      'import.meta.url': JSON.stringify(
        pathToFileURL(path.join(plugin, 'src/harness/host-tool-bridge.ts')).href,
      ),
    },
    plugins: [
      {
        name: 'locked-public-sdk',
        setup(builder) {
          builder.onResolve({ filter: /^openclaw\/plugin-sdk\/session-binding-runtime$/ }, () => ({
            path: 'isolated-session',
            namespace: 'fixture',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: `export const captureSessionEntryCurrentCheckAsync = async () => ({
              entry: ${JSON.stringify({ sessionId: 'native-host-fixture', lifecycleRevision: 'revision-one', permissionMode: 'full', sessionRoot: workspace })},
              source() {}, release() {},
            });`,
            loader: 'js',
          }));
          builder.onResolve({ filter: /^openclaw\/plugin-sdk\// }, args => ({
            path: pathToFileURL(
              path.join(dist, 'plugin-sdk', `${args.path.slice('openclaw/plugin-sdk/'.length)}.js`),
            ).href,
            external: true,
          }));
          builder.onResolve({ filter: /^[^./]/ }, args => {
            if (args.kind === 'entry-point' || path.isAbsolute(args.path)) return;
            if (args.path.startsWith('node:')) return { path: args.path, external: true };
            return { path: pathToFileURL(require.resolve(args.path)).href, external: true };
          });
        },
      },
    ],
  });
  let host;
  let client;
  const cleanups = [];
  let hooks;
  try {
    const { prepareHostToolBridge } = await import(pathToFileURL(output).href);
    hooks = await sdk('hook-runtime');
    const calls = { before: [], after: [] };
    hooks.initializeGlobalHookRunner({
      hooks: [],
      typedHooks: [
        {
          pluginId: 'runtime-fixture',
          hookName: 'before_tool_call',
          handler: async (event, ctx) => {
            calls.before.push({ event, ctx });
            return event.params.path?.endsWith('denied.txt')
              ? { block: true, blockReason: 'Synthetic policy denial' }
              : undefined;
          },
        },
        {
          pluginId: 'runtime-fixture',
          hookName: 'after_tool_call',
          handler: async (event, ctx) => {
            calls.after.push({ event, ctx });
          },
        },
      ],
      plugins: [{ id: 'runtime-fixture', status: 'loaded' }],
    });
    const prepare = await exported('admitted-run-context-', 'prepareAgentRunAdmission');
    const operational = await exported('admitted-run-context-', 'createOperationalRunInstanceRef');
    const createHost = await exported('host-capability-', 'createAgentHarnessHostCapabilities');
    const { Client } = await import(
      pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')).href
    );
    const { StdioClientTransport } = await import(
      pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')).href
    );
    const outside = path.join(root, 'sibling');
    const linked = path.join(workspace, 'outside-link');
    const outsideFile = path.join(outside, 'canary.txt');
    const allowedFile = path.join(workspace, 'allowed.txt');
    const deniedFile = path.join(workspace, 'denied.txt');
    const insideWrite = path.join(workspace, 'written.txt');
    await fs.mkdir(outside);
    await fs.symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await fs.writeFile(outsideFile, 'synthetic-outside-canary');
    await fs.writeFile(allowedFile, 'native-host-boundary');
    await fs.writeFile(deniedFile, 'must-not-read');

    const read = file => client.callTool({ name: 'read', arguments: { path: file } });
    const write = (file, content) => client.callTool({ name: 'write', arguments: { path: file, content } });
    const scopedAgent = { tools: { fs: { workspaceOnly: true } } };
    const workspacePolicies = [
      { name: 'global', workspaceOnly: true },
      { name: 'agent', workspaceOnly: false, entries: { member: scopedAgent } },
      { name: 'classified', workspaceOnly: false, entries: { source: scopedAgent },
        sandboxSessionKey: 'agent:source:chat:runtime-fixture' },
    ];
    for (const policy of workspacePolicies) {
      const attempt = {
        agentId: 'member',
        sessionId: 'native-host-fixture',
        sessionKey: 'agent:member:chat:runtime-fixture',
        runId: `original-native-run-${policy.name}`,
        sandboxSessionKey: policy.sandboxSessionKey,
        cwd: workspace,
        workspaceDir: workspace,
        permissionMode: 'full',
        config: {
          agents: {
            defaults: { workspace },
            ...(policy.entries ? { entries: policy.entries } : {}),
          },
          tools: {
            allow: ['read', 'write'],
            exec: { applyPatch: { enabled: false } },
            fs: { workspaceOnly: policy.workspaceOnly },
          },
        },
        provider: 'acp-claude',
        modelId: 'native-model',
        model: { api: 'anthropic-messages' },
      };
      const admission = prepare({
        cfg: attempt.config,
        facts: {
          runId: attempt.runId,
          agentId: attempt.agentId,
          ingress: { kind: 'system', boundary: 'runtime-host-probe', state: 'present' },
        },
        operationalRunInstance: operational(attempt.runId),
      });
      const admittedRunContext = await admission.admit('plugin-harness', 'acpx');
      const nativeHost = createHost({ attempt: { ...attempt, admittedRunContext }, pluginId: 'acpx' });
      host = {
        close() {
          nativeHost.close();
          admission.close();
        },
      };
      const bridge = await prepareHostToolBridge(
        { ...attempt, hostCapabilities: nativeHost.capabilities },
        'plugin-generation-one',
        cleanup => cleanups.push(cleanup),
      );
      client = new Client({ name: 'native-host-fixture', version: '1' });
      await client.connect(
        new StdioClientTransport({
          command: bridge.mcpServer.command,
          args: bridge.mcpServer.args,
          env: Object.fromEntries(bridge.mcpServer.env.map(value => [value.name, value.value])),
          stderr: 'pipe',
        }),
      );
      assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['read', 'write']);
      calls.before.length = 0;
      calls.after.length = 0;
      const result = await read(allowedFile);
      assert.ok(JSON.stringify(result).includes('native-host-boundary'));
      assert.equal(calls.before[0].ctx.runId, attempt.runId);
      assert.equal(calls.before[0].ctx.sessionId, attempt.sessionId);
      assert.equal(calls.before[0].ctx.sessionKey, attempt.sessionKey);
      assert.match(calls.before[0].ctx.toolCallId, /^runtime-tool-/);
      assert.equal(calls.after[0].ctx.toolCallId, calls.before[0].ctx.toolCallId);
      const denied = await read(deniedFile);
      assert.equal(denied.isError, true);
      assert.ok(!JSON.stringify(denied).includes('must-not-read'));

      const content = `allowed-write-${policy.name}`;
      await assert.doesNotReject(async () => {
        assert.notEqual((await write(insideWrite, content)).isError, true);
        assert.equal(await fs.readFile(insideWrite, 'utf8'), content);
      }, `${policy.name} policy must allow an in-workspace write`);
      for (const target of [outsideFile, path.join(linked, 'canary.txt')]) {
        // The real file tool throws on a path violation. The bridge projects a
        // sanitized MCP rejection and leaves the owned canary file intact.
        await assert.rejects(read(target), error => error?.code === -32000 &&
          !JSON.stringify(error).includes('synthetic-outside-canary'), `${policy.name} policy must deny an outside read`);
        await assert.rejects(write(target, 'must-not-write'), { code: -32000 }, `${policy.name} policy must deny an outside write`);
        assert.equal(await fs.readFile(outsideFile, 'utf8'), 'synthetic-outside-canary');
      }

      host.close();
      host = undefined;
      assert.equal(bridge.grant.isActive(), false);
      await assert.rejects(read(allowedFile));
      await client.close();
      client = undefined;
      await Promise.all(cleanups.splice(0).map(cleanup => cleanup()));
    }
    process.stdout.write(
      `${JSON.stringify({ productionHostFactory: true, originalRunHooks: true, policyDenial: true,
        retiredSourceDenied: true, workspaceOnlyReadWrite: true, agentWorkspaceOnlyOverride: true,
        classifiedWorkspaceOnlyOverride: true })}\n`,
    );
  } finally {
    await client?.close();
    host?.close();
    await Promise.all(cleanups.map(cleanup => cleanup()));
    hooks?.resetGlobalHookRunner();
    await fs.rm(output, { force: true });
    assert.equal(path.dirname(await fs.realpath(root)), tempRoot);
    await fs.rm(root, { recursive: true, force: true });
  }
}
