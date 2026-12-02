// Explicit ordinary-session acceptance probe. Uses a private test Gateway,
// private homes, locked adapter dependencies and a synthetic loopback model.
// node probe-ordinary-harness.mjs ABS_RUNTIME ABS_CLAUDE_EXECUTABLE
// Add --production-catalog to inspect an assembled runtime without test loader flags.
// Add --progress to verify live Tool progress and its native chat history on the ordinary chat route.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';

import { NATIVE_ACP_FIXTURES, nativeFixtureEnvironment, projectNativeFixtureRequest,
  replyToNativeChatFixture } from './probe-native-acp-fixture.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(import.meta.url);
const plugin = path.resolve(path.dirname(script), '..');
const repo = path.resolve(plugin, '../../..');
const [runtime, executable] = process.argv.slice(2);
const groupProbe = process.argv.includes('--group');
const verifyRunProgress = process.argv.includes('--progress');
const runProgressMethod = 'acpx.runProgress.read';
// Mixed discussions use the native 330-second Gateway stop budget plus process-exit time.
const gatewayStopWaitMs = groupProbe ? 335_000 : 60_000;
assert.ok(
  runtime && executable && path.isAbsolute(runtime) && path.isAbsolute(executable),
  'Pass locked runtime and native CLI paths.',
);
if (!process.argv.includes('--worker')) {
  const probeTimeoutMs = process.argv.includes('--group-lifecycle') ? 1_200_000
    : process.argv.includes('--all-runtime-team') ? 900_000 : groupProbe || verifyRunProgress ? 600_000 : 300_000;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [script, runtime, executable, ...process.argv.slice(4), '--worker'],
    {
      windowsHide: true,
      timeout: probeTimeoutMs + gatewayStopWaitMs - 60_000,
      maxBuffer: 128 * 1024,
      env: Object.fromEntries(
        ['SystemRoot', 'WINDIR', 'PATH', 'Path', 'TEMP', 'TMP']
          .filter(key => process.env[key])
          .map(key => [key, process.env[key]]),
      ),
    },
  );
  process.stdout.write(stdout);
} else await probe();

async function assertPublishedRuntimeModel(request, agentId, modelRef) {
  const slash = modelRef.indexOf('/');
  assert.ok(slash > 0 && slash < modelRef.length - 1);
  const provider = modelRef.slice(0, slash);
  const id = modelRef.slice(slash + 1);
  const catalog = await request('models.list', { agentId, provider, refresh: true });
  const rows = Array.isArray(catalog?.models) ? catalog.models : [];
  assert.ok(rows.some(model => model?.provider === provider && model.id === id),
    `The published catalog for ${agentId} omitted ${modelRef} (rows=${rows.length}, refreshFailed=${catalog?.refreshFailed === true}).`);
}

async function probe() {
  const nativeBundle = path.join(runtime, 'gateway-bundle.mjs');
  const nativeBundleSha256 = createHash('sha256').update(await fs.readFile(nativeBundle)).digest('hex');
  const nativeBuild = JSON.parse(await fs.readFile(path.join(runtime, 'runtime-build-info.json'), 'utf8'));
  const nativeIdentity = { openclawVersion: nativeBuild.openclawVersion,
    installMethod: nativeBuild.installMethod, npmTarballSha256: nativeBuild.npmTarballSha256,
    patchSetSha256: nativeBuild.patchSetSha256, nativeBundleSha256, nodeVersion: process.version };
  const nativeFlag = process.argv.indexOf('--native-acp');
  const nativeTarget = nativeFlag < 0 ? undefined : process.argv[nativeFlag + 1];
  const nativeFixture = Object.hasOwn(NATIVE_ACP_FIXTURES, nativeTarget)
    ? NATIVE_ACP_FIXTURES[nativeTarget] : undefined;
  const hermesPython = nativeTarget === 'hermes' && /^python(?:3(?:\.\d+)?)?(?:\.exe)?$/iu.test(path.basename(executable));
  assert.ok(nativeFlag < 0 || (nativeFixture && !process.argv.includes('--codex') &&
    !process.argv.includes('--codex-peer')), 'Select a native ACP target from the fixture catalog.');
  const target = nativeTarget ?? (process.argv.includes('--codex') ? 'codex' : 'claude');
  const threeMemberTeam = process.argv.includes('--three-member-team');
  const fourMemberTeam = process.argv.includes('--four-member-team');
  const allRuntimeTeam = process.argv.includes('--all-runtime-team');
  const automaticMembers = allRuntimeTeam || process.argv.includes('--automatic-members');
  const nativePeers = allRuntimeTeam ? Object.entries(NATIVE_ACP_FIXTURES).map(([id, fixture]) => {
    const flag = `--${id}-peer`;
    const index = process.argv.indexOf(flag);
    const file = index < 0 ? undefined : process.argv[index + 1];
    assert.ok(file && path.isAbsolute(file), `Pass an absolute installed CLI path after ${flag}.`);
    return { id, fixture, file };
  }) : nativeFixture ? [{ id: nativeTarget, fixture: nativeFixture, file: executable }] : [];
  const assembled = process.argv.includes('--assembled-acpx');
  const productionCatalog = process.argv.includes('--production-catalog');
  assert.ok(!productionCatalog || (!assembled && !process.argv.includes('--team')),
    'The production catalog probe uses the supplied assembled runtime and runs without the Team fixture.');
  assert.ok([threeMemberTeam, fourMemberTeam, allRuntimeTeam].filter(Boolean).length <= 1);
  assert.ok(!automaticMembers || fourMemberTeam || allRuntimeTeam || nativeFixture,
    'Automatic members require an external target scenario.');
  const scenario = allRuntimeTeam ? 'all-runtime-team' : fourMemberTeam ? 'four-member-team'
    : threeMemberTeam ? 'three-member-team' : undefined;
  const ordinaryProof = !productionCatalog && !process.argv.includes('--group-only') &&
    !scenario && !(nativeFixture && process.argv.includes('--team'));
  assert.ok(!verifyRunProgress || ordinaryProof, '--progress requires the ordinary chat route.');
  const codexPeerFlag = process.argv.indexOf('--codex-peer');
  const codexPeerExecutable = codexPeerFlag >= 0 ? process.argv[codexPeerFlag + 1] : undefined;
  assert.ok(!codexPeerExecutable || (target === 'claude' &&
    (process.argv.includes('--group') || fourMemberTeam || allRuntimeTeam) && path.isAbsolute(codexPeerExecutable)));
  assert.ok(!threeMemberTeam || (target === 'codex' && process.argv.includes('--team') && !codexPeerExecutable),
    'The three-member scenario requires the primary Codex runtime and no extra runtime peer.');
  assert.ok(!fourMemberTeam || (target === 'claude' && process.argv.includes('--team') && codexPeerExecutable),
    'The four-member scenario requires the primary Claude executable and --codex-peer.');
  assert.ok(!allRuntimeTeam || (target === 'claude' && process.argv.includes('--team') && codexPeerExecutable),
    'The all-runtime scenario requires the primary Claude executable and all four peer paths.');
  assert.ok(!scenario || !process.argv.includes('--group') || process.argv.includes('--group-only'),
    'Run team collaboration and group discussion in separate private processes.');
  assert.ok(!scenario || !process.argv.includes('--restore-owner'),
    'The team scenario has a separate entry from the ordinary-peer restore probe.');
  const runtimeId = `acp-${target}`;
  const nativeModelId = nativeFixture?.modelId ??
    (target === 'codex' ? 'gpt-5.4' : productionCatalog ? 'haiku' : 'sonnet');
  const productionAgentId = `runtime-agent-${target}`;
  const codex =
    target === 'codex' || codexPeerExecutable
      ? (await import('./probe-codex-gateway-runtime.mjs')).createCodexProbeFixture()
      : undefined;
  assert.ok(
    !process.argv.includes('--human-after-restore') ||
      (target === 'claude' &&
        process.argv.includes('--team') &&
        process.argv.includes('--restore-owner')),
  );
  const buildRoot = path.join(repo, 'build', 'agent-runtime-probes');
  await fs.mkdir(buildRoot, { recursive: true });
  const root = await fs.mkdtemp(path.join(buildRoot, 'ordinary-'));
  const progress = stage => fs.writeFile(path.join(root, 'progress.json'), JSON.stringify({ stage, time: new Date().toISOString() }));
  const state = path.join(root, 'state');
  const workspace = path.join(root, 'workspace');
  const roleHome = path.join(state, 'agent-workspaces/main');
  const assembledRoot = path.join(root, 'assembled');
  const overlay = productionCatalog ? path.join(runtime, 'dist/extensions/acpx')
    : path.join(assembled ? assembledRoot : root, assembled ? 'dist/extensions/acpx' : 'extensions/acpx');
  await Promise.all([fs.mkdir(state), fs.mkdir(workspace)]);
  await fs.mkdir(roleHome, { recursive: true });
  await fs.writeFile(
    path.join(workspace, 'AGENTS.md'),
    'Synthetic project rule: project-rules-marker.',
  );
  await fs.writeFile(path.join(workspace, 'MEMORY.md'), 'project-persona-must-not-load');
  await fs.writeFile(path.join(workspace, 'SOUL.md'), 'project-persona-must-not-load');
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'OPENCLAW_STATE_DIR'])
    process.env[key] = state;
  const sdk = name =>
    import(pathToFileURL(path.join(runtime, 'dist/plugin-sdk', `${name}.js`)).href);
  async function installFixtureOverlay() {
    await fs.mkdir(overlay, { recursive: true });
    const dependencies = path.join(runtime, 'dist/extensions/acpx/node_modules');
    await fs.mkdir(path.join(overlay, 'node_modules'));
    for (const name of await fs.readdir(dependencies)) {
      if (name === '.bin' || name === 'openclaw') continue;
      await fs.symlink(
        path.join(dependencies, name),
        path.join(overlay, 'node_modules', name),
        'junction',
      );
    }
    await fs.symlink(runtime, path.join(overlay, 'node_modules/openclaw'), 'junction');
    const require = createRequire(path.join(repo, 'package.json'));
    const sources = [];
    async function walk(dir) {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (
          entry.isDirectory() &&
          !['node_modules', 'tests', 'scripts', 'skills'].includes(entry.name)
        )
          await walk(path.join(dir, entry.name));
        if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
          sources.push(path.join(dir, entry.name));
      }
    }
    if (assembled) {
      await fs.cp(plugin, overlay, { recursive: true,
        filter: entry => path.relative(plugin, entry).split(path.sep)[0] !== 'node_modules' });
      const { bundleProductExtension } = require('./scripts/openclaw/sync-openclaw-runtime-resources.cjs');
      bundleProductExtension(plugin, overlay, runtime);
      const { precompileOpenClawExtensions } = require('./scripts/openclaw/precompile-openclaw-extensions.cjs');
      const result = await precompileOpenClawExtensions(assembledRoot, { required: true });
      assert.equal(result.errors, 0);
      await fs.access(path.join(overlay, 'index.js'));
    } else {
      await walk(plugin);
      await require('esbuild').build({
        entryPoints: sources,
        outdir: overlay,
        outbase: plugin,
        platform: 'node',
        format: 'esm',
        logLevel: 'silent',
      });
      await fs.cp(path.join(plugin, 'scripts'), path.join(overlay, 'scripts'), { recursive: true });
      await fs.copyFile(path.join(plugin, 'src/plugin-root.mjs'), path.join(overlay, 'src/plugin-root.mjs'));
      await fs.copyFile(path.join(plugin, 'openclaw.plugin.json'), path.join(overlay, 'openclaw.plugin.json'));
      const pkg = JSON.parse(await fs.readFile(path.join(plugin, 'package.json'), 'utf8'));
      pkg.openclaw.extensions = ['./index.js'];
      await fs.writeFile(path.join(overlay, 'package.json'), JSON.stringify(pkg));
    }
  }
  if (productionCatalog) await fs.access(path.join(overlay, 'index.js'));
  else await installFixtureOverlay();
  if (process.argv.includes('--group')) {
    assert.ok(process.argv.includes('--team'));
    // Exercise the production per-model/per-version qualification unchanged.
  }
  const team = process.argv.includes('--team')
    ? await (
        await import(
          pathToFileURL(
            path.join(repo, 'plugins/extensions/agent-team/scripts/team-runtime-smoke.mjs'),
          ).href
        )
      ).setup({
        runtime,
        workspace,
        state,
        overlay,
        assertPublishedRuntimeModel,
        memberRuntime: { runtimeId, modelId: nativeModelId },
        ...(threeMemberTeam ? { threeMemberTeam: true } : {}),
        ...(fourMemberTeam ? { fourMemberTeam: true } : {}),
        ...(allRuntimeTeam ? { allRuntimePeers: nativePeers.map(({ id, fixture }) => ({
          runtimeId: `acp-${id}`, modelId: fixture.modelId, name: fixture.name,
        })) } : {}),
        automaticMembers: automaticMembers || !!nativeFixture,
        ...(codexPeerExecutable ? { extraGroupRuntime: { runtimeId: 'acp-codex', modelId: 'gpt-5.4' } } : {}),
      })
    : undefined;
  const fixture = path.join(workspace, 'fixture.txt');
  const ordinaryToolResult = 'ordinary-host-tool-success';
  await fs.writeFile(fixture, ordinaryToolResult);
  let requests = 0;
  const modelRequestCounts = new Map();
  let toolResultObserved = false;
  let roleContextObserved = false;
  let editedRoleContextObserved = false;
  let projectContextObserved = false;
  let projectPersonaObserved = false;
  let stopMode = false;
  let stoppedRequest;
  const modelFailures = [];
  const restartOwnerChecks = [];
  let failed = false;
  let ordinaryProgressSubject;
  let observedOrdinaryTool;
  const stoppedModel = new Promise(resolve => {
    stoppedRequest = resolve;
  });
  const model = http.createServer(async (request, response) => {
    try {
      const codexResponse = !!codex && request.url === '/v1/responses';
      const chatResponse = nativePeers.some(({ fixture }) => fixture.protocol === 'chat') &&
        request.url === '/v1/chat/completions';
      if (!codexResponse && !chatResponse && !/^\/(?:v1\/)?messages(?:[/?]|$)/u.test(request.url ?? '')) {
        response.writeHead(403);
        response.end('{}');
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      if (request.url?.includes('count_tokens')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"input_tokens":1}');
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const activeFixture = nativePeers.find(({ fixture }) => fixture.wireModel === body.model)?.fixture;
      if (chatResponse) assert.equal(activeFixture?.protocol, 'chat');
      const requestModel = `${codexResponse ? 'responses' : chatResponse ? 'chat' : 'messages'}:${body.model}`;
      modelRequestCounts.set(requestModel, (modelRequestCounts.get(requestModel) ?? 0) + 1);
      requests++;
      if (JSON.stringify(body).includes('role-home-marker')) roleContextObserved = true;
      if (JSON.stringify(body).includes('role-edited-marker')) editedRoleContextObserved = true;
      if (JSON.stringify(body).includes('project-rules-marker')) projectContextObserved = true;
      if (JSON.stringify(body).includes('project-persona-must-not-load'))
        projectPersonaObserved = true;
      if (team && body.model === 'team-organizer')
        process.stderr.write(
          `[SyntheticSourceTools] ${JSON.stringify((body.tools ?? []).map(tool => tool.name))}\n`,
        );
      // The synthetic model router is protocol-neutral. The production CLI,
      // provider route, native tools and Gateway execution are never replaced.
      const teamBody = codexResponse
        ? {
            ...body,
            tools: (body.tools ?? [])
              .filter(tool => tool.type === 'namespace')
              .flatMap(namespace =>
                (namespace.tools ?? []).map(tool => ({ name: `mcp__runtime-tools__${tool.name}` })),
              ),
            messages: [
              {
                content: (body.input ?? [])
                  .filter(item => item.type?.endsWith('_output'))
                  .map(item => ({ type: 'tool_result', tool_use_id: item.call_id, content: item.output })),
              },
            ],
          }
        : activeFixture ? projectNativeFixtureRequest(activeFixture, body, request.headers) : body;
      const teamTurn = await team?.modelTurn(teamBody);
      if (teamTurn?.hold) return;
      if (codexResponse && teamTurn) {
        await codex.respond({
          request,
          response,
          body,
          fixture,
          sequence: requests,
          turn: teamTurn,
          markToolResult: () => {
            toolResultObserved = true;
          },
        });
        return;
      }
      if (teamTurn) {
        if (chatResponse) replyToNativeChatFixture(response, body, activeFixture, teamTurn, requests);
        else sendCompletion(response, body, teamTurn.content, teamTurn.stopReason, requests);
        return;
      }
      if (stopMode) {
        stoppedRequest();
        return;
      }
      const hasOrdinaryToolResult = (!codexResponse || ordinaryProgressSubject !== undefined) &&
        teamBody.messages.some(message => Array.isArray(message.content) && message.content.some(
          item => item.type === 'tool_result' && JSON.stringify(item).includes(ordinaryToolResult),
        ));
      if (ordinaryProgressSubject && hasOrdinaryToolResult) {
        // Keep the real ACP turn active until its Tool row can be read.
        await (observedOrdinaryTool ??= readLiveTool(ordinaryProgressSubject));
      }
      if (codexResponse) {
        await codex.respond({
          request,
          response,
          body,
          fixture,
          sequence: requests,
          markToolResult: () => {
            toolResultObserved = true;
          },
        });
        return;
      }
      const tools = (teamBody.tools ?? []).map(tool => tool.name);
      assert.ok(
        tools.every(name => name.startsWith('mcp__runtime-tools__')),
        'No native or ambient tool may enter the model surface.',
      );
      if (hasOrdinaryToolResult) toolResultObserved = true;
      const useTool = requests === 1;
      assert.ok(!useTool || tools.includes('mcp__runtime-tools__read'));
      const content = [
          useTool
            ? {
                type: 'tool_use',
                id: 'ordinary_read',
                name: 'mcp__runtime-tools__read',
                input: { path: fixture },
              }
            : { type: 'text', text: 'ordinary harness complete' },
        ];
      if (chatResponse) replyToNativeChatFixture(response, body, activeFixture, { content }, requests);
      else sendCompletion(response, body, content, useTool ? 'tool_use' : 'end_turn', requests);
    } catch (error) {
      if (error.code !== 'ECONNRESET') modelFailures.push(error.message);
      if (!response.destroyed) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error',
          message: `Synthetic acceptance assertion failed: ${error.message.slice(0, 800)}` } }));
      }
    }
  });
  model.on('connect', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${model.address().port}`;
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const token = randomUUID();
  const configFile = path.join(state, 'openclaw.json');
  const modelRef = `${runtimeId}/${nativeModelId}`;
  const allowedAgents = [...new Set([target, ...(codexPeerExecutable ? ['codex'] : []),
    ...nativePeers.map(({ id }) => id)])];
  const hermesInterpreter = allRuntimeTeam ? nativePeers.find(({ id }) => id === 'hermes').file
    : hermesPython ? executable : undefined;
  const config = {
    update: { checkOnStart: false, auto: { enabled: false } },
    discovery: { mdns: { mode: 'off' } },
    models: { mode: 'replace', catalogRefresh: { enabled: false } },
    logging: {
      file: path.join(state, 'gateway.log'),
      level: 'debug',
      consoleLevel: team ? 'warn' : 'error',
    },
    gateway: {
      mode: 'local',
      bind: 'loopback',
      port,
      auth: { mode: 'token', token },
      controlUi: { enabled: false },
    },
    agents: { defaults: { workspace: roleHome, model: { primary: modelRef }, heartbeat: { every: '0m' } } },
    tools: { allow: ['read'], fs: { workspaceOnly: true } },
    acp: { enabled: true, backend: 'acpx', allowedAgents },
    plugins: {
      allow: ['acpx'],
      entries: {
        acpx: {
          enabled: true,
          config: {
            cwd: workspace,
            ...(target === 'claude' ? { claudeExecutable: executable } : {}),
            ...(nativePeers.length ? { agents: Object.fromEntries(nativePeers.map(({ id, fixture, file }) =>
              [id, { command: id === 'hermes' && hermesInterpreter ? 'hermes' : file, args: fixture.args }])) } : {}),
            permissionMode: 'approve-all',
            startupProbe: false,
            diagnosticAgents: allRuntimeTeam ? allowedAgents : [target],
          },
        },
      },
    },
  };
  function merge(target, patch) {
    for (const [key, value] of Object.entries(patch)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        target[key] ??= {};
        merge(target[key], value);
      } else target[key] = value;
    }
    return target;
  }
  if (team) {
    merge(config, team.config(endpoint));
    config.agents.defaults.workspace = roleHome;
  }
  if (team) {
    config.agents.ownership = 'explicit';
    config.agents.defaults.systemAgent = { agentId: 'main' };
    delete config.agents.defaults.models;
    for (const [id, agent] of Object.entries(config.agents.entries)) {
      agent.workspace = path.join(state, 'agent-workspaces', id);
      await fs.mkdir(agent.workspace, { recursive: true });
    }
  }
  if (productionCatalog) {
    const peerHome = path.join(state, 'agent-workspaces', productionAgentId);
    await fs.mkdir(peerHome, { recursive: true });
    config.agents.ownership = 'explicit';
    config.agents.defaults.systemAgent = { agentId: 'main' };
    config.agents.defaults.model = { primary: 'loopback/catalog-probe' };
    config.agents.entries = {
      main: { workspace: roleHome },
      [productionAgentId]: {
        identity: { name: nativeFixture?.name ?? (target === 'claude' ? 'Claude Code' : 'Codex') }, workspace: peerHome,
      },
    };
    config.models.providers = { loopback: {
      baseUrl: endpoint, apiKey: 'synthetic-probe-key', api: 'anthropic-messages',
      models: [{ id: 'catalog-probe', name: 'Catalog probe', contextWindow: 8192, maxTokens: 512 }],
    } };
  }
  await fs.writeFile(configFile, JSON.stringify(config));
  const env = {
    ...process.env,
    OPENCLAW_CONFIG_PATH: configFile,
    OPENCLAW_BUNDLED_PLUGINS_DIR: path.dirname(overlay),
    ...(productionCatalog ? { NODE_ENV: 'production' } : {
      OPENCLAW_TEST_TRUST_BUNDLED_PLUGINS_DIR: '1',
      VITEST: 'true',
      OPENCLAW_TEST_MINIMAL_GATEWAY: '0',
      OPENCLAW_TEST_CONSOLE: '1',
      OPENCLAW_TEST_FILE_LOG: '1',
    }),
    OPENCLAW_NO_RESPAWN: '1',
    OPENCLAW_SKIP_CRON: '1',
    OPENCLAW_DISABLE_BONJOUR: '1',
    ANTHROPIC_BASE_URL: automaticMembers ? '' : endpoint,
    ANTHROPIC_API_KEY: automaticMembers ? '' : 'synthetic-probe-key',
    ...(productionCatalog && target === 'claude' ? { ANTHROPIC_MODEL: nativeModelId } : {}),
    ANTHROPIC_AUTH_TOKEN: '',
    CLAUDE_CODE_OAUTH_TOKEN: '',
    CLAUDE_CONFIG_DIR: path.join(state, 'claude'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    HTTP_PROXY: endpoint,
    HTTPS_PROXY: endpoint,
    NO_PROXY: '127.0.0.1,localhost',
    NODE_COMPILE_CACHE: path.join(state, '.compile-cache'),
    ...codex?.environment({ endpoint, executable: codexPeerExecutable ?? executable, state }),
    ...Object.assign({}, ...await Promise.all(nativePeers.map(({ id }) => nativeFixtureEnvironment(id, state, endpoint)))),
    ...(hermesInterpreter ? { HERMES_PYTHON_EXECUTABLE: hermesInterpreter } : {}),
  };
  if (automaticMembers && target === 'claude') {
    await fs.mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
    await fs.writeFile(path.join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify({ env: {
      ANTHROPIC_BASE_URL: endpoint,
      ANTHROPIC_AUTH_TOKEN: 'synthetic-probe-key',
      ...(process.argv.includes('--group-only') ? {} : { ANTHROPIC_MODEL: nativeModelId }),
    } }));
  }
  const shutdownPreload = path.join(state, 'probe-shutdown.cjs');
  await fs.writeFile(shutdownPreload, `let stopping = false;\nconst shutdown = () => {\n` +
    `  if (stopping) return; stopping = true;\n` +
    `  if (process.listenerCount('SIGTERM')) process.emit('SIGTERM', 'SIGTERM'); else process.exit(0);\n` +
    `};\nprocess.on('message', value => { if (value === 'agent-runtime-probe:shutdown') shutdown(); });\n` +
    `process.once('disconnect', shutdown); process.channel?.unref();\n`);
  let logs = '';
  const bounded = async (work, timeoutMs, message) => {
    let timer;
    try { return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    })]); } finally { clearTimeout(timer); }
  };
  function launchGateway() {
    const gateway = spawn(
      process.execPath,
      [
        '--require', shutdownPreload,
        path.join(runtime, 'gateway-launcher.cjs'),
        'gateway',
        'run',
        '--bind',
        'loopback',
        '--port',
        String(port),
      ],
      { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
    );
    gateway.stdout.on('data', observe);
    gateway.stderr.on('data', observe);
    return gateway;
  }
  const observe = chunk => {
    logs = (logs + chunk).slice(-64 * 1024);
  };
  let gateway = launchGateway();
  const events = [];
  let client;
  async function connectGateway() {
    const { GatewayClient } = await sdk('gateway-runtime');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(`Private Gateway startup failed: ${logs.replaceAll(token, '[redacted]')}`),
          ),
        verifyRunProgress ? 180_000 : productionCatalog ? 150_000 : 90_000,
      );
      client = new GatewayClient({
        url: `ws://127.0.0.1:${port}`,
        token,
        clientName: 'gateway-client',
        mode: 'backend',
        role: 'operator',
        scopes: ['operator.admin', 'operator.read', 'operator.write'],
        deviceIdentity: null,
        onEvent: event => {
          events.push(event);
          team?.onEvent(event);
        },
        onHelloOk: () => {
          clearTimeout(timer);
          resolve();
        },
        onConnectError: () => {},
      });
      client.start();
      gateway.once('exit', code => {
        clearTimeout(timer);
        reject(
          new Error(`Private Gateway exited ${code}: ${logs.replaceAll(token, '[redacted]')}`),
        );
      });
    });
  }
  async function stopGateway() {
    let clientFailure;
    try { await bounded(client?.stopAndWait(), 5_000, 'Private Gateway client shutdown is unknown.'); }
    catch (error) { clientFailure = error; }
    if (gateway.exitCode !== null || gateway.signalCode !== null) {
      if (clientFailure) throw clientFailure;
      return;
    }
    const stopped = new Promise(resolve => gateway.once('close', resolve));
    if (gateway.connected) {
      try { gateway.send('agent-runtime-probe:shutdown', error => { if (error) clientFailure ??= error; }); }
      catch (error) { clientFailure ??= error; }
    }
    let stopTimer;
    await Promise.race([stopped, new Promise(resolve => { stopTimer = setTimeout(resolve, gatewayStopWaitMs); })]);
    clearTimeout(stopTimer);
    if (gateway.exitCode === null && gateway.signalCode === null) {
      // This is the exact ChildProcess created with this private shutdown
      // preload and cwd, never a PID selected from a global process-name scan.
      gateway.kill();
      await bounded(stopped, 3_000, 'Private Gateway cleanup remains unknown after stopping its owned child.');
      throw new Error('The private Gateway did not settle its graceful shutdown.');
    }
    if (clientFailure) throw clientFailure;
  }
  async function terminal(runId) {
    const deadline = Date.now() + (verifyRunProgress ? 160_000 : 65_000);
    while (Date.now() < deadline) {
      const found = events.find(
        event =>
          event.event === 'agent' &&
          event.payload?.runId === runId &&
          event.payload.stream === 'lifecycle' &&
          event.payload.data?.executionSettled === true,
      );
      if (found) return found.payload;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(
      `No exact whole-run terminal: modelRequests=${requests}, failures=${JSON.stringify(modelFailures)} ${JSON.stringify(events).slice(-12000)} ${logs.replaceAll(token, '[redacted]').slice(-10000)}`,
    );
  }
  function assertProgressIdentity(view, subject) {
    assert.ok(view, 'Missing ACP Tool progress for the exact native run.');
    const { sessionKey, sessionId, runId } = view;
    assert.deepEqual({ sessionKey, sessionId, runId }, subject);
  }
  async function readLiveTool(subject) {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const { snapshot } = await client.request(runProgressMethod, subject, {
        timeoutMs: Math.max(1, deadline - Date.now()),
      });
      if (snapshot) {
        assertProgressIdentity(snapshot, subject);
        const tool = snapshot.tools.find(item => item.status === 'completed');
        if (tool) {
          assert.ok(Number.isSafeInteger(tool.id));
          return tool;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    throw new Error('No completed live ACP Tool while the synthetic model response was held.');
  }
  async function appliedConfig() {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const snapshot = await client.request('config.get', {});
      if (typeof snapshot.configRevisionHash === 'string' && snapshot.configRevisionHash === snapshot.appliedConfigHash) return snapshot;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('The private Gateway configuration did not publish its applied revision.');
  }
  let acceptanceOutput = '';
  let primaryFailure;
  try {
    await progress('gateway-start');
    await connectGateway();
    assert.equal((await appliedConfig()).config?.tools?.fs?.workspaceOnly, true,
      'The Gateway must apply the product-default workspace file restriction.');
    await team?.attach(client);
    let teamProof;
    let ownerRestoreProof;
    let humanAfterRestoreProof;
    let ordinaryTerminals;
    let runProgressProof;
    let productionCatalogProof;
    if (productionCatalog) {
      const request = (method, params) => client.request(method, params, { timeoutMs: 75_000 });
      await progress('production-default-resolution');
      const selected = await request('acpx.agentRuntimes.resolve', {
        runtimeId, model: { kind: 'runtime-default' },
      });
      assert.equal(selected.runtimeId, runtimeId);
      assert.equal(selected.modelRef, modelRef);
      assert.ok(selected.verifiedUseCases.includes('collaboration'));
      if (nativeFixture) assert.ok(selected.verifiedUseCases.includes('discussion'));
      await progress('production-catalog-publication');
      await assertPublishedRuntimeModel(request, productionAgentId, modelRef);
      await progress('production-catalog-subject');
      const key = `agent:${productionAgentId}:justdo:${randomUUID()}`;
      const created = await request('sessions.create', {
        key, agentId: productionAgentId, cwd: workspace, model: modelRef,
        agentRuntime: runtimeId, permissionMode: 'full',
      });
      assert.equal(created.key, key);
      assert.ok(created.sessionId);
      const { session } = await request('sessions.describe', { key, agentId: productionAgentId });
      assert.equal(session.key, key);
      assert.equal(session.sessionId, created.sessionId);
      assert.equal(session.agentRuntime?.id, runtimeId);
      assert.equal(session.agentRuntime?.source, 'session-key');
      assert.equal(`${session.modelProvider}/${session.model}`, modelRef);
      assert.equal(requests, 0, 'Catalog publication and native session preparation must not submit model input.');
      productionCatalogProof = { agentId: productionAgentId, modelRef, publishedBeforeCreate: true,
        nativeBindingConfirmed: true, modelInputSubmitted: false };
    } else if (process.argv.includes('--group-only')) {
      assert.ok(process.argv.includes('--group') && team);
      await team.prepareGroupSource();
    } else if (scenario || (nativeFixture && team)) {
      await progress('team-round-trip');
      teamProof = await team.run();
    } else {
      await progress('ordinary-runtime');
      const request = (method, params) => client.request(
        method, params, verifyRunProgress ? { timeoutMs: 75_000 } : undefined,
      );
      const selected = await request('acpx.agentRuntimes.resolve', {
        runtimeId,
        model: { kind: 'native', id: nativeModelId },
      });
      assert.equal(selected.modelRef, modelRef);
      const role = await request('agents.files.set', {
        agentId: 'main',
        name: 'AGENTS.md',
        content: 'Synthetic canonical role: role-home-marker.',
      });
      assert.equal(path.resolve(role.workspace), path.resolve(roleHome));
      await assertPublishedRuntimeModel(request, 'main', modelRef);
      const created = await request('sessions.create', {
        agentId: 'main',
        cwd: workspace,
        model: modelRef,
        agentRuntime: runtimeId,
        permissionMode: 'full',
      });
      const sessionKey =
        created.key ?? created.sessionKey ?? created.session?.key ?? created.session?.sessionKey;
      assert.ok(sessionKey, 'sessions.create must return the exact native session key.');
      const native = created.session?.sessionId ?? created.sessionId;
      const runId = randomUUID();
      const subject = { sessionKey, sessionId: native, runId };
      if (verifyRunProgress) ordinaryProgressSubject = subject;
      await client.request('chat.send', {
        sessionKey,
        message: 'Read the synthetic fixture once and finish.',
        idempotencyKey: runId,
      });
      const settled = await terminal(runId);
      ordinaryProgressSubject = undefined;
      assert.equal(settled.sessionKey, sessionKey);
      assert.equal(settled.sessionId, native);
      assert.equal(settled.data.phase, 'end');
      assert.notEqual(settled.data.aborted, true);
      if (verifyRunProgress) {
        assert.ok(observedOrdinaryTool, 'The synthetic model did not observe the ordinary tool result.');
        const liveTool = await observedOrdinaryTool;
        assert.deepEqual(await client.request(runProgressMethod, subject), { snapshot: null });
        const { snapshot, retired } = await client.request(runProgressMethod, { ...subject, includeRetired: true });
        assert.equal(snapshot, null);
        assertProgressIdentity(retired, subject);
        assert.ok(retired.tools.some(tool => tool.toolCallId === liveTool.toolCallId && tool.id === liveTool.id &&
          tool.status === 'completed' && tool.input === undefined),
          'The completed live Tool must appear in the exact retired observation.');
        runProgressProof = { liveTool: true, activeClearedAfterTerminal: true, retiredTool: true };
        await progress('ordinary-progress-verified');
      }
      assert.ok(
        toolResultObserved,
        `No actual Gateway tool result: ${JSON.stringify(modelFailures)}`,
      );
      const history = await client.request('chat.history', { sessionKey, limit: 20 });
      assert.ok(JSON.stringify(history).includes('Read the synthetic fixture once'));
      assert.ok(JSON.stringify(history).includes('ordinary harness complete'));
      if (runProgressProof) {
        const liveTool = await observedOrdinaryTool;
        if (target === 'claude') assert.equal(typeof liveTool.input, 'string', 'Claude must report the fixture arguments.');
        if (typeof liveTool.input === 'string') {
          const calls = history.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
            .filter(block => block?.type === 'toolCall' && block.id === liveTool.toolCallId);
          assert.equal(calls.length, 1, 'Native chat history must include exactly one matching Tool call.');
          assert.equal(calls[0].runId, runId);
          assert.deepEqual(calls[0].arguments, JSON.parse(liveTool.input));
          runProgressProof.nativeToolInput = true;
        }
      }
      assert.ok(
        roleContextObserved,
        'The ordinary harness must inject its canonical role home while tools use the project root.',
      );
      assert.ok(projectContextObserved);
      assert.equal(
        projectPersonaObserved,
        false,
        'Only project AGENTS instructions may layer over the canonical role.',
      );
      await client.request('agents.files.set', {
        agentId: 'main',
        name: 'AGENTS.md',
        content: 'Synthetic canonical role: role-edited-marker.',
      });
      stopMode = true;
      const stoppedId = randomUUID();
      await client.request('chat.send', {
        sessionKey,
        message: 'Wait for an explicit stop.',
        idempotencyKey: stoppedId,
      });
      await Promise.race([
        stoppedModel,
        terminal(stoppedId).then(value => {
          throw new Error(`The stop turn ended before model execution: ${JSON.stringify(value)}`);
        }),
      ]);
      await client.request('chat.abort', { sessionKey, runId: stoppedId });
      const stoppedTerminal = await terminal(stoppedId);
      assert.equal(stoppedTerminal.sessionKey, sessionKey);
      assert.equal(stoppedTerminal.sessionId, native);
      assert.equal(stoppedTerminal.data.aborted, true);
      assert.ok(
        editedRoleContextObserved,
        'Cold resume must receive current native role instructions.',
      );
      const proof = await client.request('acpx.agentRuntimes.describeRun', {
        runtimeId,
        sessionKey,
        sessionId: native,
        runId: stoppedId,
      });
      assert.equal(proof.active, false);
      const projection = value => ({ sessionKey: value.sessionKey, sessionId: value.sessionId, runId: value.runId,
        phase: value.data.phase, executionSettled: value.data.executionSettled, aborted: value.data.aborted === true });
      ordinaryTerminals = { completed: projection(settled), stopped: projection(stoppedTerminal), producerActiveAfterStop: proof.active };
      stopMode = false;
      await progress('team-round-trip');
      teamProof = team ? await team.run() : undefined;
      if (process.argv.includes('--restore-owner')) {
        assert.ok(team);
        const subject = team.getOwnedSubject();
        const before = await client.request('runtimeServices.sessionPolicyOwner', {
          operation: 'inspect',
          ...subject,
        });
        assert.equal(before.state, 'active');
        const requestsBeforeRestart = requests;
        await stopGateway();
        gateway = launchGateway();
        await connectGateway();
        await team.attach(client);
        // This is the same read-only published-metadata barrier used by Core.
        // One request waits for a real exact-subject enrollment; it never sends
        // a model input or manufactures readiness from a timer or an idle state.
        const restored = await client.request('runtimeServices.sessionPolicyOwner', {
          operation: 'inspect',
          ...subject,
          waitForActive: true,
        });
        const firstInspectActive = restored.state === 'active';
        assert.equal(
          restored.state,
          'active',
          'The published Gateway must restore its required policy owner before a new chat send.',
        );
        assert.equal(
          firstInspectActive,
          true,
          'The first exact owner inspection after Gateway hello must be active.',
        );
        assert.equal(restored.receipt.sessionId, subject.sessionId);
        assert.equal(restored.receipt.lifecycleRevision, subject.lifecycleRevision);
        assert.equal(restored.receipt.owner.pluginId, 'agent-team');
        assert.ok(restored.generation > before.generation);
        assert.equal(
          requests,
          requestsBeforeRestart,
          'Restoring policy metadata must not execute a model turn.',
        );
        ownerRestoreProof = {
          sameNativeSubject: true,
          publishedOwnerActiveBeforeSend: true,
          generationAdvanced: true,
          metadataOnly: true,
          firstInspectActive,
        };
        if (process.argv.includes('--human-after-restore')) {
          const selectedAgain = await client.request('acpx.agentRuntimes.resolve', {
            runtimeId,
            model: { kind: 'native', id: nativeModelId },
          });
          assert.equal(selectedAgain.modelRef, modelRef);
          const peerAgentId = subject.sessionKey.split(':')[1];
          const published = await client.request('models.list', {
            agentId: peerAgentId,
            provider: runtimeId,
            refresh: true,
          });
          assert.ok(
            published.models.some(
              model => model.provider === runtimeId && model.id === nativeModelId,
            ),
          );
          team.prepareOrdinaryMemberTurn();
          const message = 'Read fixture.txt once for this new human input and finish.';
          const accepted = await client.request('chat.send', {
            sessionKey: subject.sessionKey,
            sessionId: subject.sessionId,
            message,
            idempotencyKey: randomUUID(),
            justdoUserInitiated: true,
            deliver: false,
            timeoutMs: 0,
          });
          assert.equal(typeof accepted.runId, 'string');
          const completed = await terminal(accepted.runId);
          assert.equal(completed.sessionKey, subject.sessionKey);
          assert.equal(completed.sessionId, subject.sessionId);
          assert.equal(completed.data.phase, 'end');
          assert.equal(team.getOrdinaryMemberTurnProof().readConfirmed, true);
          const currentHistory = await client.request('chat.history', {
            sessionKey: subject.sessionKey,
            limit: 20,
          });
          assert.ok(JSON.stringify(currentHistory).includes(message));
          assert.ok(JSON.stringify(currentHistory).includes('human member turn complete'));
          humanAfterRestoreProof = {
            fixedModelPublishedForPeer: true,
            newExplicitHumanInput: true,
            currentRunGatewayRead: true,
            exactWholeRunSettled: true,
            nativeHistory: true,
          };
        }
      }
    }
    await progress('group-happy');
    const groupProof = process.argv.includes('--group') && !process.argv.includes('--group-source-ceiling-only')
      ? await team.runGroup() : undefined;
    let groupStopProof;
    let groupDisableProof;
    let groupRestartProof;
    let sourceCeilingProof;
    let activeBareInputProof;
    const verifySourceCeiling = async () => {
      await progress('source-ceiling');
      const currentConfig = await appliedConfig();
      const sourcePolicyWrite = await client.request('config.patch', { baseHash: currentConfig.hash,
        raw: JSON.stringify({ agents: { entries: { main: { tools: { profile: 'full', deny: ['read'] } } } } }) });
      assert.equal(sourcePolicyWrite.ok, true);
      await appliedConfig();
      await team.attach(client);
      return team.runGroup({ sourceDenied: true });
    };
    if (process.argv.includes('--group-source-ceiling-only')) {
      assert.ok(process.argv.includes('--group') && !process.argv.includes('--group-lifecycle'));
      sourceCeilingProof = await verifySourceCeiling();
    }
    if (process.argv.includes('--group-lifecycle')) {
      assert.ok(groupProof);
      await progress('group-active-bare-input');
      const activeSubject = team.getGroupSubjects()[0];
      const activeIdentity = { sessionKey: activeSubject.sessionKey, sessionId: activeSubject.sessionId,
        lifecycleRevision: activeSubject.lifecycleRevision };
      const beforeBareOwner = await client.request('runtimeServices.sessionPolicyOwner', { operation: 'inspect', ...activeIdentity });
      assert.equal(beforeBareOwner.state, 'active');
      const requestsBeforeBare = requests;
      const bare = await client.request('chat.send', { sessionKey: activeSubject.sessionKey, sessionId: activeSubject.sessionId,
        message: 'blocked-direct-input-canary: this bare group input must not reach a model.',
        idempotencyKey: randomUUID(), justdoUserInitiated: true, deliver: false, timeoutMs: 0 });
      const bareTerminal = await terminal(bare.runId);
      assert.equal(bareTerminal.sessionKey, activeSubject.sessionKey);
      assert.equal(bareTerminal.sessionId, activeSubject.sessionId);
      assert.equal(bareTerminal.data.phase, 'error');
      assert.equal(requests, requestsBeforeBare, 'An active bare group input must not submit a model request.');
      const afterBareOwner = await client.request('runtimeServices.sessionPolicyOwner', { operation: 'inspect', ...activeIdentity });
      assert.equal(afterBareOwner.state, 'active');
      assert.equal(afterBareOwner.generation, beforeBareOwner.generation);
      activeBareInputProof = { currentOwner: true, noParticipantEpoch: true, noModelInput: true, exactWholeRunSettled: true };
      await progress('group-stop');
      const pendingGroup = team.runGroup({ reuse: true, hold: true });
      void pendingGroup.catch(() => {}); // Keep failure owned while waiting for both real CLI requests.
      await team.waitForGroupHold();
      await team.stopGroup();
      groupStopProof = await pendingGroup;
      const subjects = team.getGroupSubjects();
      const nativeSubject = ({ sessionKey, sessionId, lifecycleRevision }) => ({ sessionKey, sessionId, lifecycleRevision });
      const readPhysicalSubject = async ({ agentId, sessionKey }) => {
        const row = (await client.request('sessions.describe', { key: sessionKey, agentId })).session;
        assert.ok(row);
        return { sessionKey, sessionId: row.sessionId, lifecycleRevision: row.lifecycleRevision,
          runtime: row.agentRuntime, modelProvider: row.modelProvider, model: row.model,
          permissionMode: row.permissionMode, sessionRoot: row.sessionRoot };
      };
      const physicalSubjects = await Promise.all(subjects.map(readPhysicalSubject));
      const owners = [];
      for (const currentSubject of subjects) {
        const subject = nativeSubject(currentSubject);
        const owner = await client.request('runtimeServices.sessionPolicyOwner', { operation: 'inspect', ...subject });
        assert.equal(owner.state, 'active');
        owners.push(owner);
      }
      await progress('group-disable');
      await appliedConfig();
      const disabled = await client.request('plugins.setEnabled', { pluginId: 'agent-team', enabled: false,
        allowlistPolicy: 'preserve' });
      assert.equal(disabled.ok, true); assert.notEqual(disabled.restartRequired, true);
      await appliedConfig();
      await progress('group-disable-retired-owner');
      const subject = nativeSubject(subjects[0]);
      const retired = await client.request('runtimeServices.sessionPolicyOwner', { operation: 'inspect', ...subject });
      assert.notEqual(retired.state, 'active');
      await progress('group-disable-catalog');
      const negativeModel = await client.request('acpx.agentRuntimes.resolve', {
        runtimeId, model: { kind: 'native', id: nativeModelId },
      });
      assert.equal(negativeModel.modelRef, modelRef);
      await client.request('models.list', { agentId: subjects[0].agentId, provider: runtimeId, refresh: true });
      await progress('group-disable-send');
      const requestsBeforeNegative = requests;
      let direct;
      try {
        direct = await client.request('chat.send', { sessionKey: subject.sessionKey, sessionId: subject.sessionId,
          message: 'blocked-direct-input-canary: read the synthetic fixture once in this new direct turn.', idempotencyKey: randomUUID(),
          justdoUserInitiated: true, deliver: false, timeoutMs: 0 });
      } catch (error) {
        assert.equal(error.code, 'UNAVAILABLE');
        assert.equal(error.message, 'The session policy owner or exact run is unavailable or retired.');
        assert.equal(requests, requestsBeforeNegative, 'An explicit policy-owner input rejection must not submit a model input.');
        groupDisableProof = { retainedRequiredFence: true, nativeSendRejected: true, noModelInput: true };
      }
      if (direct) {
        const blocked = await terminal(direct.runId);
        assert.equal(blocked.sessionKey, subject.sessionKey);
        assert.equal(blocked.sessionId, subject.sessionId);
        assert.equal(blocked.data.phase, 'error');
        assert.equal(requests, requestsBeforeNegative, 'A blocked input must never submit a model request.');
        const producer = await client.request('acpx.agentRuntimes.describeRun', { runtimeId,
          sessionKey: subject.sessionKey, sessionId: subject.sessionId, runId: direct.runId });
        assert.equal(producer.active, false);
        groupDisableProof = { retainedRequiredFence: true, nativeInputGateBlocked: true,
          exactWholeRunSettled: true, noModelInput: true, producerRetired: true };
      }
      assert.deepEqual(await Promise.all(subjects.map(readPhysicalSubject)), physicalSubjects,
        'A denied direct send must preserve each exact native subject and fixed route.');
      await progress('group-reenable');
      await appliedConfig();
      const enabled = await client.request('plugins.setEnabled', { pluginId: 'agent-team', enabled: true,
        allowlistPolicy: 'preserve' });
      assert.equal(enabled.ok, true); assert.notEqual(enabled.restartRequired, true);
      await appliedConfig();
      await team.attach(client);
      await progress('group-restart');
      const requestsBeforeRestart = requests;
      await stopGateway(); gateway = launchGateway(); await connectGateway(); await team.attach(client);
      for (let index = 0; index < subjects.length; index++) {
        const { agentId: agentId, ...identity } = subjects[index];
        const startedAt = Date.now();
        const initial = await client.request('runtimeServices.sessionPolicyOwner', { operation: 'inspect', ...identity });
        const physical = await readPhysicalSubject(subjects[index]);
        restartOwnerChecks.push({ identity, physical, initial, startedAt });
        assert.deepEqual(physical, physicalSubjects[index], 'Cold owner restoration must preserve the exact physical subject.');
        const restored = await client.request('runtimeServices.sessionPolicyOwner', {
          operation: 'inspect', ...identity, waitForActive: true,
        });
        restartOwnerChecks.at(-1).elapsedMs = Date.now() - startedAt;
        assert.equal(restored.state, 'active');
        assert.ok(restored.generation > owners[index].generation);
        assert.equal(restored.receipt.sessionId, identity.sessionId);
        assert.equal(restored.receipt.lifecycleRevision, identity.lifecycleRevision);
        assert.equal((await client.request('sessions.describe', { key: identity.sessionKey, agentId })).session.sessionId,
          identity.sessionId);
      }
      assert.equal(requests, requestsBeforeRestart, 'Owner restoration must not replay a model input.');
      const restoredGroup = await team.runGroup({ reuse: true });
      assert.equal(restoredGroup.groupWholeRunAndCleanupSettled, true);
      groupRestartProof = { sameNativeSubjects: true, metadataOnlyRestore: true,
        currentOwnerBeforeSend: true, newExplicitGroupTurnSettled: true };
      sourceCeilingProof = await verifySourceCeiling();
    }
    assert.deepEqual(modelFailures, [], 'Every synthetic protocol assertion must pass.');
    const externalClis = fourMemberTeam || allRuntimeTeam ? await Promise.all([
      { runtimeId: 'acp-claude', modelId: 'sonnet', file: executable, versionPattern: /^[\w.+-]+ \(Claude Code\)$/u },
      { runtimeId: 'acp-codex', modelId: 'gpt-5.4', file: codexPeerExecutable, versionPattern: /^codex-cli [\w.+-]+$/u },
    ].map(async ({ runtimeId, modelId, file, versionPattern }) => {
      const { stdout } = await promisify(execFile)(file, ['--version'], { cwd: workspace, env, timeout: 5000, windowsHide: true });
      const cliVersion = stdout.trim();
      assert.match(cliVersion, versionPattern);
      return { runtimeId, modelId, cliVersion };
    })) : undefined;
    const proof = {
      runtimeId, workspaceOnlyFileAccess: true, processCleanupSettled: true,
      ...(ordinaryTerminals ? { ordinaryTerminals } : {}),
      ...(runProgressProof ? { runProgress: runProgressProof } : {}),
      ...(scenario ? { scenario } : {}),
      ...(productionCatalogProof ? { productionCatalog: productionCatalogProof } : {}),
      ...(externalClis ? { externalClis } : {}),
      ...(externalClis || nativeFixture ? { modelRequestCounts: Object.fromEntries(modelRequestCounts) } : {}),
      ...(ordinaryProof ? { ordinaryNativeRoute: true, nativeUserAndAssistantHistory: true,
        runBoundHostTool: true, wholeRunSettled: true, stopCleanupSettled: true,
        canonicalRoleAndProjectRoots: true, restoredRoleRefresh: true } : {}),
      ...(teamProof ? { team: teamProof } : {}),
      ...(ownerRestoreProof ? { ownerRestore: ownerRestoreProof } : {}),
      ...(humanAfterRestoreProof ? { humanAfterRestore: humanAfterRestoreProof } : {}),
      ...(groupProof ? { group: groupProof } : {}),
      ...(activeBareInputProof ? { activeBareInput: activeBareInputProof } : {}),
      ...(groupStopProof ? { groupStop: groupStopProof } : {}),
      ...(groupDisableProof ? { groupDisable: groupDisableProof } : {}),
      ...(groupRestartProof ? { groupRestart: groupRestartProof } : {}),
    };
    acceptanceOutput = `${JSON.stringify({ nativeIdentity })}\n` +
      (sourceCeilingProof ? `${JSON.stringify({ sourceCeiling: sourceCeilingProof })}\n` : '') +
      `${JSON.stringify(proof)}\n`;
  } catch (error) {
    primaryFailure = error;
    failed = true;
    const failedProgress = JSON.parse(await fs.readFile(path.join(root, 'progress.json'), 'utf8').catch(() => '{}'));
    const runtimeCandidates = await bounded(client?.request('acpx.agentRuntimes.list', {}), 3_000,
      'Private runtime metadata read timed out.').catch(() => undefined);
    let scenarioDiagnostics;
    let preparationFailures;
    try {
      scenarioDiagnostics = team?.getScenarioDiagnostics?.();
      preparationFailures = team?.getPreparationFailures?.();
    } catch { /* Diagnostic reads cannot replace the primary native failure. */ }
    process.stderr.write(`${JSON.stringify({ failedStage: failedProgress.stage, nativeIdentity,
      primaryFailure: { code: error?.code ?? error?.gatewayCode, message: String(error?.message ?? error).replaceAll(token, '[redacted]') },
      runtimeCandidates: runtimeCandidates?.runtimes?.map(({ runtimeId, registered, verifiedUseCases, permissionModes, reason }) =>
        ({ runtimeId, registered, verifiedUseCases, permissionModes, reason })),
      modelRequestCounts: Object.fromEntries(modelRequestCounts), preparationFailures, scenarioDiagnostics, restartOwnerChecks,
      ...(restartOwnerChecks.length ? { restartFailureElapsedMs: Date.now() - restartOwnerChecks.at(-1).startedAt } : {}) })}\n`);
    if (modelFailures.length) process.stderr.write(`${JSON.stringify({ modelFailures })}\n`);
    const nativeLog = await fs.readFile(path.join(state, 'gateway.log'), 'utf8').catch(() => '');
    process.stderr.write(
      (
        logs +
        '\n' +
        nativeLog
          .split('\n')
          .filter(line =>
            /error|harness|prepar|fail|source.ceiling|source.policy|collaboration|fenced|reconcil/i.test(line),
          )
          .slice(-30)
          .join('\n')
      )
        .replaceAll(token, '[redacted]')
        .slice(-24000),
    );
  } finally {
    const cleanupErrors = [];
    const cleanup = async (name, operation) => {
      try { await operation(); }
      catch (error) { cleanupErrors.push(error); process.stderr.write(`${JSON.stringify({ cleanupFailure: name,
        message: String(error?.message ?? error).replaceAll(token, '[redacted]') })}\n`); }
    };
    await cleanup('team', () => bounded(team?.dispose(), 10_000, 'Private Team fixture cleanup is unknown.'));
    await cleanup('gateway', stopGateway);
    await cleanup('model', async () => {
      model.closeAllConnections();
      await bounded(new Promise(resolve => model.close(resolve)), 3_000, 'Private loopback model shutdown is unknown.');
    });
    await cleanup('native-bundle', async () => assert.equal(
      createHash('sha256').update(await fs.readFile(nativeBundle)).digest('hex'), nativeBundleSha256,
      'The shared frozen native bundle must not change during acceptance.'));
    // This directory is created beneath the repository's fixed ignored build root.
    assert.ok(path.resolve(root).startsWith(`${path.resolve(buildRoot)}${path.sep}`));
    if (cleanupErrors.length || failed && process.argv.includes('--keep-on-failure')) process.stderr.write(`Synthetic fixture retained: ${root}\n`);
    else await cleanup('private-state', () => fs.rm(root, { recursive: true, force: true }));
    if (cleanupErrors.length) primaryFailure = new AggregateError([...(primaryFailure ? [primaryFailure] : []), ...cleanupErrors], 'Private probe cleanup did not settle.');
    else process.stderr.write(`${JSON.stringify({ cleanupSettled: true, nativeBundleUnchanged: true })}\n`);
  }
  if (primaryFailure) throw primaryFailure;
  process.stdout.write(acceptanceOutput);
}

function sendCompletion(response, body, blocks, stopReason, sequence) {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const send = (event, data) =>
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('message_start', {
    type: 'message_start',
    message: {
      id: `synthetic_${sequence}`,
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  blocks.forEach((block, index) => {
    send('content_block_start', {
      type: 'content_block_start',
      index,
      content_block:
        block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' },
    });
    send('content_block_delta', {
      type: 'content_block_delta',
      index,
      delta:
        block.type === 'tool_use'
          ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
          : { type: 'text_delta', text: block.text },
    });
    send('content_block_stop', { type: 'content_block_stop', index });
  });
  send('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: 1 },
  });
  send('message_stop', { type: 'message_stop' });
  response.end();
}
