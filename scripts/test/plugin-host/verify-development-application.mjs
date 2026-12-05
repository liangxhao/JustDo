// Real Electron Main, preload, Vite transformation, UI, SQLite and Gateway.
// The optional main-runtime scenario adds a local model and a real external CLI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';

import { nativeFixtureEnvironment } from '../../../plugins/extensions/acpx/scripts/probe-native-acp-fixture.mjs';
import { prepareDevelopmentAppPlugins } from '../../plugins/prepare-development-app-plugins.mjs';
import { appPluginAssetsPlugin } from '../../plugins/vite-app-plugin-assets.mjs';
import { discoverAppPluginSources } from './source-discovery.mjs';
import { DEVELOPMENT_APPLICATION_BODY_COMPLETE, prepareDevelopmentProjectBaseline, projectDevelopmentRuntime,
  waitForDevelopmentApplication } from './project-development-runtime.mjs';

const repo = path.resolve(import.meta.dirname, '../../..');
const pluginManifests = (await discoverAppPluginSources()).map(source => source.manifest);
assert.equal(
  process.platform,
  'win32',
  'This probe currently validates Windows Gateway process ownership',
);
const require = createRequire(import.meta.url);
const electronShutdown = require('../../electron/electron-shutdown.cjs');
const { mainRuntimeReply, mainRuntimeTurns } = require('../openclaw/fixtures/main-agent-runtime-ui.cjs');
const args = process.argv.slice(2);
const modelSettingsHotReload = args.at(-1) === '--model-settings-hot-reload';
if (modelSettingsHotReload) args.pop();
const mainOpenCode = args.length === 4 && args[2] === '--main-runtime-opencode' ? args[3] : undefined;
assert.ok(args.length === 0 ||
  ((args.length === 2 || (mainOpenCode && !modelSettingsHotReload)) && args[0] === '--runtime' && args[1]),
  'Use [--runtime <prepared-runtime>] [--model-settings-hot-reload | --main-runtime-opencode <absolute path to opencode.exe>]');
if (mainOpenCode) assert.ok(
  path.isAbsolute(mainOpenCode) && path.basename(mainOpenCode).toLowerCase() === 'opencode.exe' &&
    fs.statSync(mainOpenCode).isFile(),
  'Pass the full path to the opencode.exe discovered first on the fixture PATH',
);
await mkdir(path.join(repo, '.work'), { recursive: true });
const root = await mkdtemp(path.join(repo, '.work', 'app-plugin-hot-'));
const profile = path.join(root, 'profile');
const resultFile = path.join(root, 'result.json');
const profileStore = path.join(root, 'profile-store.cjs');
const marker = path.join(repo, 'dist-electron/.electron-ready');
const net = createNetServer();
await new Promise(resolve => net.listen(0, '127.0.0.1', resolve));
const port = net.address().port;
const gatewayReservation = createNetServer();
await new Promise(resolve => gatewayReservation.listen(0, '127.0.0.1', resolve));
const gatewayPort = gatewayReservation.address().port;
await new Promise(resolve => net.close(resolve));
const runtime = args[1] ?? (modelSettingsHotReload
  ? path.join(repo, 'vendor', 'openclaw-runtime', 'current') : undefined);
const runtimeProjection = runtime
  ? await projectDevelopmentRuntime({ repo, root, runtime }) : undefined;
const appRoot = runtimeProjection?.appRoot ?? repo;
if (!runtimeProjection) prepareDevelopmentAppPlugins();
if (mainOpenCode) {
  const { bundleProductExtension } = require('../../openclaw/sync-openclaw-runtime-resources.cjs');
  const { precompileOpenClawExtensions } = require('../../openclaw/precompile-openclaw-extensions.cjs');
  const source = path.join(repo, 'plugins/extensions/acpx');
  const destination = path.join(runtimeProjection.runtimeRoot, 'dist/extensions/acpx');
  assert.equal(fs.realpathSync(destination), destination, 'ACPX extension is projected privately');
  await cp(path.join(source, 'openclaw.plugin.json'), path.join(destination, 'openclaw.plugin.json'));
  await cp(path.join(source, 'scripts'), path.join(destination, 'scripts'), { recursive: true });
  bundleProductExtension(source, destination, runtimeProjection.runtimeRoot);
  assert.equal((await precompileOpenClawExtensions(runtimeProjection.runtimeRoot, { required: true })).errors, 0);
}
await mkdir(path.join(profile, 'openclaw/state'), { recursive: true });
await mkdir(path.join(profile, 'project'), { recursive: true });
const projectBaseline = await prepareDevelopmentProjectBaseline({ repo, root });
// Seed a real current-generation store in Electron before Main classifies startup.
// A hand-made kv-only database is correctly rejected by the history admission gate.
await build({
  stdin: {
    contents: `export { SqliteStore } from './src/main/data/sqliteStore';
      export { CoworkStore } from './src/main/data/coworkStore';
      export { classifyInstallation } from './src/main/startup/routing/classifyInstallation';
      export { newStartupJournal, STARTUP_STATE_FILE, writeStartupJson } from './src/main/startup/routing/startupState';
      export { StartupRoute, StartupStage } from './src/shared/app/startup/routing';`,
    resolveDir: repo,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron', 'better-sqlite3'],
  outfile: profileStore,
});
await writeFile(
  path.join(profile, 'openclaw/state/openclaw.json'),
  JSON.stringify({
    update: { checkOnStart: false, auto: { enabled: false } },
    discovery: { mdns: { mode: 'off' } },
    models: { catalogRefresh: { enabled: false } },
    gateway: { mode: 'local', bind: 'loopback', ...(modelSettingsHotReload ? {} : { port: gatewayPort }) },
    plugins: { entries: Object.fromEntries(pluginManifests.map(({ id }) => [id, { enabled: true }])) },
  }),
);
// This is the existing Main setting used by the normal Gateway port controls.
await writeFile(path.join(profile, 'openclaw/state/gateway-port.json'),
  JSON.stringify({ port: gatewayPort, updatedAt: Date.now() }));
let model;
let mainAgentRuntime;
let completedIdentity;
if (mainOpenCode || modelSettingsHotReload) {
  const manifest = await readFile(path.join(runtimeProjection.runtimeRoot, 'runtime-patch-manifest.json'));
  const runtimeVersion = JSON.parse(manifest).openclawVersion;
  assert.equal(runtimeVersion, `v${runtimeProjection.runtimeVersion}`);
  const { version: appVersion } = JSON.parse(await readFile(path.join(appRoot, 'package.json'), 'utf8'));
  completedIdentity = { appVersion, runtimeVersion, runtimeBuildId: createHash('sha256').update(manifest).digest('hex') };
}
const modelCalls = { application: 0, external: 0 };
const expectedPrompts = {
  application: [mainRuntimeTurns.openClawFirst, mainRuntimeTurns.openClawFollowUp],
  external: [mainRuntimeTurns.openCodeFirst, mainRuntimeTurns.openCodeFollowUp, mainRuntimeTurns.openCodeAfterRestart],
};
if (mainOpenCode) {
  const home = path.join(profile, 'home');
  const appData = path.join(profile, 'appdata');
  const localAppData = path.join(profile, 'localappdata');
  await Promise.all([home, appData, localAppData].map(directory => mkdir(directory)));
  const modelId = 'main-runtime-fixture';
  const providerId = 'fixture-local';
  model = createHttpServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    const route = pathname.startsWith('/external/') ? 'external' : 'application';
    if (request.method !== 'POST' || !pathname.endsWith('/chat/completions')) {
      response.writeHead(404).end();
      return;
    }
    let body = '';
    request.setEncoding('utf8').on('data', chunk => { body += chunk; });
    request.on('end', () => {
      let payload;
      try { payload = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
      modelCalls[route]++;
      const userText = (payload.messages ?? []).filter(message => message.role === 'user')
        .map(({ content }) => Array.isArray(content)
          ? content.filter(part => part.type === 'text').map(part => part.text).join('\n')
          : typeof content === 'string' ? content : '').join('\n');
      // The CLI can append user-role context after the current prompt.
      const prompt = userText.match(/\bfixture-main-[a-z-]+\b/gu)?.at(-1);
      const content = expectedPrompts[route].includes(prompt) ? mainRuntimeReply(prompt) : 'fixture-unexpected-prompt';
      const fields = { id: `fixture-${route}-${modelCalls[route]}`, created: 1, model: payload.model };
      if (!payload.stream) {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ ...fields, object: 'chat.completion', choices: [
          { index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' },
        ] }));
        return;
      }
      response.setHeader('Content-Type', 'text/event-stream');
      const write = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({
        ...fields, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`);
      write({ role: 'assistant' });
      write({ content });
      write({}, 'stop');
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${model.address().port}`;
  mainAgentRuntime = {
    phase: 'initial', runtimeId: 'acp-opencode', home, appData, localAppData,
    configuredModel: {
      model: { defaultModel: modelId, defaultModelProvider: providerId, availableModels: [] },
      providers: { [providerId]: { enabled: true, identity: randomUUID(), displayName: 'Fixture OpenClaw',
        apiKey: 'desktop-main-runtime-fixture',
        baseUrl: endpoint + '/application/v1', apiFormat: 'openai',
        models: [{ id: modelId, name: 'Fixture OpenClaw', enabled: true, contextLength: 131072, maxTokens: 4096 }] } },
    },
    env: {
      ...await nativeFixtureEnvironment('opencode', home, endpoint + '/external'),
      PATH: path.dirname(mainOpenCode) + path.delimiter + process.env.PATH,
      APPDATA: appData, LOCALAPPDATA: localAppData, USERPROFILE: home,
    },
  };
}
const origin = `http://127.0.0.1:${port}`;
const context = path.join(root, 'context.json');
let modelSettingsProxy;
const writeContext = () => writeFile(context, JSON.stringify({
  repo, root, appRoot, profile, origin, gatewayPort, resultFile, profileStore,
  pluginManifests, projectBaseline, bodyCompleteSignal: DEVELOPMENT_APPLICATION_BODY_COMPLETE,
  runtimeProjection, mainAgentRuntime, completedIdentity, modelSettingsProxyPort: modelSettingsProxy?.address().port,
}));
const guard = path.join(import.meta.dirname, 'block-public-network.cjs');
Object.assign(process.env, {
  NODE_ENV: 'development',
  JUSTDO_DEV_SERVER_PORT: String(port),
  JUSTDO_DEV_USER_DATA_DIR: profile,
  ELECTRON_START_URL: origin,
  ELECTRON_RUN_AS_NODE: '1',
  OPENCLAW_SKIP_CHANNELS: '1',
  OPENCLAW_SKIP_CRON: '1',
  OPENCLAW_HOME: path.join(profile, 'home'),
  OPENCLAW_STATE_DIR: path.join(profile, 'openclaw/state'),
  OPENCLAW_CONFIG_PATH: path.join(profile, 'openclaw/state/openclaw.json'),
  OPENCLAW_PROFILE: 'default',
  NODE_COMPILE_CACHE: path.join(root, 'compile-cache'),
  APP_PLUGIN_OFFLINE_ATTEMPT_LOG: path.join(root, 'offline-attempts.jsonl'),
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${JSON.stringify(guard.replaceAll('\\', '/'))}`,
  APP_PLUGIN_TEST_CONTEXT: context,
});
await rm(marker, { force: true });
const { createServer } = await import('vite');
let server;
let child;
const output = fs.createWriteStream(path.join(root, 'console.log'));
try {
  if (modelSettingsHotReload) {
    await Promise.all(['appdata', 'localappdata', 'home'].map(directory => mkdir(path.join(root, directory))));
    // Keep the upstream local and never forward test or background requests.
    modelSettingsProxy = createHttpServer((_request, response) => response.writeHead(502).end());
    modelSettingsProxy.on('connect', (_request, socket) => {
      socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    });
    await new Promise(resolve => modelSettingsProxy.listen(0, '127.0.0.1', resolve));
  }
  await writeContext();
  server = await createServer({
    configFile: path.join(repo, 'vite.config.mts'),
    // Use the production asset proxy against the private Main descriptor before
    // the unchanged repository Vite plugin sees the request.
    plugins: runtimeProjection ? [{ ...appPluginAssetsPlugin(appRoot),
      name: 'probe-private-app-assets', enforce: 'pre' }] : [],
    server: { host: '127.0.0.1', port, strictPort: true },
  });
  await server.listen();
  const deadline = Date.now() + 120_000;
  while (!fs.existsSync(marker) && Date.now() < deadline) await delay(100);
  assert.ok(fs.existsSync(marker), 'Fresh development Main bundle is ready before launch');
  const env = mainAgentRuntime
    ? { ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|SYSTEMDRIVE|PROGRAMFILES(\(X86\))?|PROGRAMW6432|OS|TEMP|TMP|NODE_ENV|NODE_OPTIONS|NODE_COMPILE_CACHE|JUSTDO_DEV_SERVER_PORT|JUSTDO_DEV_USER_DATA_DIR|ELECTRON_START_URL|OPENCLAW_SKIP_CHANNELS|OPENCLAW_SKIP_CRON|OPENCLAW_HOME|OPENCLAW_STATE_DIR|OPENCLAW_CONFIG_PATH|OPENCLAW_PROFILE|APP_PLUGIN_OFFLINE_ATTEMPT_LOG|APP_PLUGIN_TEST_CONTEXT)$/iu.test(key))),
      ...mainAgentRuntime.env }
    : { ...process.env };
  if (modelSettingsHotReload) {
    Object.assign(env, {
      APPDATA: path.join(root, 'appdata'),
      LOCALAPPDATA: path.join(root, 'localappdata'),
      USERPROFILE: path.join(root, 'home'),
    });
  }
  delete env.ELECTRON_RUN_AS_NODE;
  await new Promise(resolve => gatewayReservation.close(resolve));
  const runs = [];
  for (const phase of mainAgentRuntime ? ['initial', 'resume'] : [undefined]) {
    if (mainAgentRuntime) {
      mainAgentRuntime.phase = phase;
      if (phase === 'resume') {
        mainAgentRuntime.externalSessionId = runs[0].evidence.externalSessionId;
        assert.ok(mainAgentRuntime.externalSessionId, 'Initial UI run recorded its native conversation');
      }
      await writeContext();
      await rm(resultFile, { force: true });
    }
    child = spawn(
      require('electron'),
      [
        path.join(import.meta.dirname, 'fixtures/development-application.cjs'),
        `--justdo-dev-server-url=${origin}`,
      ],
      { cwd: repo, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
    );
    electronShutdown.observeElectron(child);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => output.write(data));
    child.on('message', message => {
      if (message?.type === 'app-plugin-test-check') console.log(JSON.stringify(message));
    });
    const code = await waitForDevelopmentApplication(child, {
      bodyTimeoutMs: (mainAgentRuntime ? 16 : 5) * 60_000,
      finishShutdown: owned => electronShutdown.stopElectron(owned),
    });
    assert.ok(fs.existsSync(resultFile), `Application exited without a result; see ${root}`);
    const result = JSON.parse(await readFile(resultFile, 'utf8'));
    assert.equal(code, 0, JSON.stringify(result));
    assert.equal(result.success, true, JSON.stringify(result));
    runs.push(result);
  }
  if (mainAgentRuntime) {
    assert.notEqual(runs[1].gatewayPid, runs[0].gatewayPid, 'Resume launched a new Gateway process');
    assert.equal(runs[1].evidence.externalSessionId, runs[0].evidence.externalSessionId);
    console.log(JSON.stringify({ success: true, runs, modelCalls, evidence: root }));
  } else {
    console.log(JSON.stringify({ ...runs[0], evidence: root }));
  }
} finally {
  try {
    if (child?.exitCode === null && child.signalCode === null)
      await electronShutdown.stopElectron(child);
  } finally {
    if (gatewayReservation.listening)
      await new Promise(resolve => gatewayReservation.close(resolve));
    await Promise.race([server?.close(), delay(5000)]);
    if (model) {
      model.closeAllConnections();
      await new Promise(resolve => model.close(resolve));
    }
    if (modelSettingsProxy) {
      modelSettingsProxy.closeAllConnections();
      await new Promise(resolve => modelSettingsProxy.close(resolve));
    }
    output.end();
  }
}
// vite-plugin-electron can retain build watchers after its server has closed.
process.exit(0);
