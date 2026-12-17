import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { verifyPythonRuntime } from '../runtime/python.mjs';
import { browserAuthenticationAlias, browserAuthenticationRelay, verifyBrowserAuthenticationBuild } from './browser-authentication.mjs';
import { probeComputerAnimator, verifyComputerAnimator } from './computer-animations.mjs';
import { installer, product, root, sha256 } from './product.mjs';

async function wait(label, probe, timeout = 40000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await probe();
    if (result) return result;
    await delay(200);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function verifyTerminal(node, app, cwd, env) {
  const helper = spawn(node, [join(app, 'dist/terminal.cjs')], {
    cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 20000,
  });
  let output = '';
  helper.stdout.setEncoding('utf8').on('data', text => { output += text; });
  helper.stdin.on('error', () => { /* A missing native runtime is reported by the exit check. */ });
  const exited = once(helper, 'close');
  helper.stdin.write(JSON.stringify({ cols: 86, rows: 17 }) + '\n');
  helper.stdin.write(JSON.stringify(
    "Write-Output ('终端-'+[Console]::WindowWidth+'-'+[Console]::WindowHeight+'-'+[Console]::IsOutputRedirected); exit\r",
  ) + '\n');
  const [code] = await exited;
  assert.equal(code, 0, 'Installed terminal helper failed');
  assert.ok(output.includes('终端-86-17-False'), 'Expected a resized native console in the installed runtime');
  console.info('[PackagingVerify] Bundled terminal and native console resize passed');
}

async function verifyAppServer(executable, cwd, profile, env) {
  const child = spawn(executable, ['app-server', '--listen', 'stdio://', '--user-data-dir=' + profile],
    { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: 45000 });
  const exited = once(child, 'exit');
  const messages = [];
  let failure;
  let serial = 0;
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', text => { diagnostics = (diagnostics + text).slice(-1000); });
  child.stdin.on('error', error => { failure = error; });
  createInterface({ input: child.stdout }).on('line', line => {
    try { messages.push(JSON.parse(line)); }
    catch { failure = new Error('The installed app-server wrote non-JSON output to stdout.'); }
  });
  const receive = (method, matches) => wait(method, () => {
    if (failure) throw failure;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('The installed app-server exited early. ' + diagnostics.trim());
    return messages.find(matches);
  });
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  async function call(method, params) {
    const id = ++serial;
    send({ id, method, params });
    const reply = await receive('installed ' + method, message => message.id === id);
    assert.equal(reply.error, undefined);
    return reply.result;
  }
  try {
    await call('initialize', { clientInfo: { name: 'Installed smoke test', version: '1' } });
    send({ method: 'initialized' });
    const { thread } = await call('thread/start', { model: 'local' });
    const { turn } = await call('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Installed stdio smoke check' }] });
    const terminal = await receive('installed native turn completion', message => message.method === 'turn/completed' &&
      message.params.threadId === thread.id && message.params.turn.id === turn.id);
    assert.equal(terminal.params.turn.status, 'completed');
    const saved = await call('thread/read', { threadId: thread.id, includeTurns: true });
    assert.ok(JSON.stringify(saved.thread.turns).includes('Offline check complete'));
    const ownerProcessIds = JSON.parse(execFileSync(join(env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-Command',
      'ConvertTo-Json -InputObject @(Get-CimInstance Win32_Process | Where-Object { ' +
        '$_.ExecutablePath -eq $env:VERIFY_APP_SERVER_EXECUTABLE } | Select-Object -ExpandProperty ProcessId) -Compress',
    ], {
      env: { ...env, VERIFY_APP_SERVER_EXECUTABLE: join(cwd, product + '.exe') },
      encoding: 'utf8', windowsHide: true, timeout: 10000,
    }));
    assert.ok(ownerProcessIds.length > 0, 'Expected the installed app-server owner');
    child.stdin.end();
    assert.deepEqual(await exited, [0, null]);
    await wait('installed headless application shutdown', () => !existsSync(join(profile, product, 'settings', 'app-server-bridge.json')), 25000);
    await wait('installed Electron process exit', () => ownerProcessIds.every(pid => {
      try { process.kill(pid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    }), 20000);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  console.info('[PackagingVerify] Installed stdio app-server executed and reloaded a native turn');
}

// Runs in the real installed window, using its normal preload and composer.
async function exercise(baseURL, restore) {
  const until = async (label, probe) => {
    const deadline = Date.now() + 35000;
    do {
      if (await probe()) return;
      await new Promise(resolve => setTimeout(resolve, 150));
    } while (Date.now() < deadline);
    throw new Error('Timed out: ' + label);
  };
  const query = selector => document.querySelector(selector);
  function enter(selector, value) {
    const input = query(selector);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  if (!restore) {
    await until('first-run settings', () => query('#model-settings[open] #model-url:enabled'));
    enter('#model-url', baseURL);
    query('#manual-add-model').click();
    await until('manual model dialog', () => query('#model-name:enabled'));
    enter('#model-name', 'local');
    query('#confirm-model-entry').click();
    await until('save connection', () => !query('#model-name') && query('#save-model:enabled'));
    query('#save-model').click();
  }
  await until('composer', () => query('#prompt:enabled') && !query('#model-settings'));
  const model = await window.harness.modelInfo();
  if ((await window.harness.preferences()).canAutoLaunch) throw new Error('Extract-only build exposed login settings');
  if (model.fromEnv || model.model !== 'local' || model.baseURL !== baseURL || model.providers.reduce((count, provider) => count + provider.models.length, 0) !== 1)
    throw new Error('Connection was not saved');
  if (restore) {
    await until('bundled checklist registration restored', async () =>
      (await window.harness.state()).registeredTools?.includes('todo_write'));
    await until('restored native history', () => query('[data-chat]')?.textContent.includes('Offline check complete') &&
      query('[data-chat]')?.textContent.includes('Smoke check'));
    query('#nav-settings').click();
    await until('settings navigation', () => query('#settings-general[aria-current=page]'));
    query('#settings-integrations').click();
    await until('installed plugin controls', () => query('#import-plugin:enabled') && query('#add-mcp:enabled'));
    query('#close-settings').click();
    query('#nav-schedules').click();
    await until('dedicated schedule page', () => query('#nav-schedules[aria-current=page]') &&
      query('#schedule-task-list')?.checkVisibility() && query('#schedule-new:enabled'));
    query('#schedule-new').click();
    await until('scheduled task editor', () => query('#schedule-editor[open] #schedule-time'));
    query('#schedule-editor').dispatchEvent(new window.Event('cancel', { cancelable: true }));
    await until('close task editor', () => !query('#schedule-editor[open]'));
    query('#schedule-close').click();
    return (await window.harness.state()).sessionId;
  }
  enter('#prompt', 'Smoke check');
  await until('send', () => query('#send button:enabled'));
  query('#send button').click();
  await until('answer', async () => query('[data-chat]')?.textContent.includes('Offline check complete') &&
    (await window.harness.state()).outcome === 'completed');
  query('[data-testid=toggle-workspace]').click();
  await until('Draw.io app entry', () => query('#open-drawio')?.checkVisibility());
  query('#open-drawio').click();
  await until('Draw.io offline editor', () => query('#mcp-ui-viewport[data-editor-ready=true]')?.checkVisibility());
  query('#panel-close').click();
  await until('canvas closed', () => !query('[data-panel-tab=app]') && !query('#mcp-ui-viewport'));
  if (!query('[data-testid=right-workspace]')) query('[data-testid=toggle-workspace]').click();
  await until('workspace toolbar', () => query('#panel-home'));
  if (!query('#open-drawio')?.checkVisibility()) query('#panel-home').click();
  await until('Draw.io launcher after closing', () => query('#open-drawio')?.checkVisibility());
  query('#nav-plugins').click();
  await until('built-in plugin group', () => query('.plugin-hub-group-header button[aria-expanded=false]')?.checkVisibility());
  query('.plugin-hub-group-header button[aria-expanded=false]').click();
  const taskChecklist = '[data-plugin-id=task-checklist] [role=switch]';
  await until('official checklist switch', () => query(taskChecklist + ':enabled[aria-checked=false]')?.checkVisibility());
  query(taskChecklist).click();
  await until('bundled official checklist', async () => query(taskChecklist + ':enabled[aria-checked=true]') &&
    (await window.harness.state()).registeredTools?.includes('todo_write'));
  query('#nav-home').click();
  return (await window.harness.state()).sessionId;
}

async function exerciseWindow(child, port, page, baseURL, restore) {
  const url = await wait('installed renderer', async () => {
    if (child.exitCode !== null) throw new Error('Installed app exited before startup');
    const targets = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: globalThis.AbortSignal.timeout(2000) })
      .then(response => response.json()).catch(() => []);
    // Chromium advertises the target URL while its initial blank context is
    // still being replaced. Desktop sets this title only after hydration.
    return targets.find(target => target.type === 'page' && target.url === page &&
      target.title === product)?.webSocketDebuggerUrl;
  });
  const socket = new globalThis.WebSocket(url);
  await once(socket, 'open');
  let sessionId;
  try {
    const reply = new Promise((resolve, reject) => {
      socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.id !== 1) return;
        const problem = message.result?.exceptionDetails?.exception?.description ?? message.error?.message;
        if (problem) reject(new Error(problem));
        else resolve(message.result.result.value);
      };
      socket.onclose = () => reject(new Error('Window closed during verification'));
    });
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
      expression: '(' + exercise.toString() + ')(' + JSON.stringify(baseURL) + ',' + restore + ')',
      awaitPromise: true, returnByValue: true, timeout: 110000,
    } }));
    sessionId = await reply;
    assert.ok(typeof sessionId === 'string' && sessionId.length > 0);
    console.info(restore ? '[PackagingVerify] Restored saved model, conversation and integration controls' :
      '[PackagingVerify] Configured model through first-run settings, verified conversation and canvas');
    socket.send(JSON.stringify({ id: 2, method: 'Page.close' }));
    await wait('application exit', () => child.exitCode !== null || child.signalCode !== null, 35000);
  } finally {
    socket.close();
  }
  assert.equal(child.exitCode, 0);
  return sessionId;
}

async function verify() {
  const digest = readFileSync(installer + '.sha256', 'utf8').split(' ')[0];
  assert.equal(sha256(readFileSync(installer)), digest);
  // Install outside the checkout so Node cannot find dependencies in the build tree.
  const temp = mkdtempSync(join(tmpdir(), '离线验证 '));
  const target = join(temp, '桌面 应用');
  const app = join(target, 'resources/app');
  const build = resolve(root, 'build/tests');
  mkdirSync(build, { recursive: true });
  const profile = mkdtempSync(join(build, '安装验收 '));
  const { SystemRoot, SystemDrive, ComSpec } = process.env;
  const env = {
    SystemRoot, SystemDrive, ComSpec, WINDIR: SystemRoot, PATH: join(SystemRoot, 'System32'),
    TEMP: temp, TMP: temp, APPDATA: profile, LOCALAPPDATA: profile, USERPROFILE: profile,
  };
  console.info('[PackagingVerify] Extracting to ' + target);
  const options = { env, windowsVerbatimArguments: true, windowsHide: true, timeout: 240000 };
  const args = ['/S', '/EXTRACT', '/D=' + target];
  execFileSync(installer, args, options);
  verifyBrowserAuthenticationBuild(join(app, 'dist'));
  assert.equal(existsSync(join(target, browserAuthenticationRelay)), !!browserAuthenticationAlias);
  if (browserAuthenticationAlias) {
    assert.equal(sha256(readFileSync(join(target, browserAuthenticationRelay))),
      sha256(readFileSync(join(root, 'src/main/browser/authentication/browserTransportRelay.cjs'))),
      'Browser authentication relay must match the source shipped by the installer');
    assert.equal(sha256(readFileSync(join(target, browserAuthenticationAlias))), sha256(readFileSync(join(target, product + '.exe'))),
      'Browser authentication executable must match the installed desktop executable');
  }
  assert.ok(!existsSync(join(app, 'dist/verify.cjs')));
  const chromeDevTools = 'resources/app/node_modules/chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js';
  for (const file of ['LICENSE', 'LICENSES.chromium.html', 'resources/node/LICENSE', 'resources/python-win/LICENSE.txt',
    'resources/app/LICENSE', 'resources/app/THIRD-PARTY-NOTICES.txt', 'resources/app/dist/drawio/LICENSE',
    'resources/app/dist/chrome-extension/manifest.json', 'resources/app/dist/chrome-extension/background.js',
    'resources/app/dist/chrome-extension/options.html', 'resources/app/dist/chrome-extension/options.js',
    'resources/app/dist/chrome-extension/sidepanel.html', 'resources/app/dist/chrome-extension/sidepanel.js',
    'resources/app/dist/chrome-extension/chrome-assistant.js', 'resources/app/dist/app-server-launcher.mjs', 'resources/app/dist/official-sessions.mjs',
    'resources/app/dist/chrome-document-parser.py', product.toLowerCase() + '-cli.exe',
    'resources/app/dist/chrome-extension/icon.png',
    'resources/app/dist/chrome-native/BrowserControlHost.exe', 'resources/app/dist/browser-recording-guest.cjs',
    'resources/app/dist/browser-script-worker.mjs', chromeDevTools]) {
    assert.ok(existsSync(join(target, file)), 'Missing ' + file);
  }
  const launcher = join(target, product.toLowerCase() + '-cli.exe');
  const launcherHelp = execFileSync(launcher, ['--help'], { cwd: target, env, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  assert.match(launcherHelp, /app-server --listen stdio:\/\//u);
  const cua = join(app, 'node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64');
  const helper = JSON.parse(readFileSync(join(cua, 'cua-helper.json'), 'utf8'));
  for (const file of Object.keys(helper.files)) assert.ok(existsSync(join(cua, file)), 'Missing Windows CUA helper file ' + file);
  await probeComputerAnimator(verifyComputerAnimator(app), env);
  assert.ok(readFileSync(join(app, 'dist/main.cjs'), 'utf8').includes('user-data-dir'),
    'This package does not support an isolated profile');
  const probe = [
    "import sharp from 'sharp';",
    "import '@modelcontextprotocol/sdk/client/index.js';",
    "import '@deepseek-ai/dsh-attachment-local';",
    "import '@deepseek-ai/dsh-cua-windows';",
    "import '@deepseek-ai/dsh-cua-animations';",
    "import { resolveRgPath } from '@deepseek-ai/dsh-util-ripgrep';",
    "import { execFileSync } from 'node:child_process';",
    "import { once } from 'node:events';",
    "import { Worker } from 'node:worker_threads';",
    "const icon = await sharp('resources/icons/logo.png').resize(16).png().toBuffer();",
    "if (!icon.length) throw new Error('Missing native image support');",
    "if (!execFileSync(await resolveRgPath(), ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }).startsWith('ripgrep ')) throw new Error('Missing bundled file search');",
    "const worker = new Worker('./dist/browser-script-worker.mjs', { env: {}, execArgv: [], workerData: { source: '({ number }) => number * 2', input: '{\"number\":21}' } });",
    "const [result] = await once(worker, 'message');",
    "if (result.status !== 'ok' || result.json !== '42') throw new Error('Missing bundled browser script runtime');",
  ].join('\n');
  execFileSync(join(target, 'resources/node/node.exe'), ['--input-type=module', '-e', probe], {
    cwd: app, env, windowsHide: true, timeout: 30000,
  });
  assert.match(execFileSync(join(target, 'resources/node/node.exe'), [join(target, chromeDevTools), '--help'], {
    cwd: app, env: { ...env, CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1' },
    windowsHide: true, timeout: 10000, encoding: 'utf8',
  }), /--autoConnect/);
  console.info('[PackagingVerify] Bundled Node, native image codec, Windows CUA provider and animator, MCP, ripgrep and browser script runtime loaded');
  verifyPythonRuntime(join(target, 'resources/python-win'), env);
  console.info('[PackagingVerify] Bundled Python commands, pip and document libraries loaded');
  execFileSync(join(target, 'resources/node/node.exe'), [join(app, 'dist/sandbox-check.mjs')], {
    cwd: app, env, windowsHide: true, timeout: 40_000,
  });
  console.info('[PackagingVerify] Bundled sandbox allowed workspace writes and denied writes outside');
  await verifyTerminal(join(target, 'resources/node/node.exe'), app, temp, env);

  let requests = 0;
  const model = createServer((req, res) => {
    req.resume();
    requests++;
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[{ role: 'assistant', content: 'Offline check complete' }, null], [{}, 'stop']]) {
      res.write('data: ' + JSON.stringify({
        id: 'check', model: 'local', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000),
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  const modelPort = await listen(model);
  async function launch(restore) {
    const reserve = createServer();
    const port = await listen(reserve);
    reserve.close();
    await once(reserve, 'close');
    const child = spawn(join(target, product + '.exe'), [
      '--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port,
    ], { cwd: target, windowsHide: true, stdio: 'ignore', env });
    try {
      return await exerciseWindow(child, port, pathToFileURL(join(app, 'dist/renderer/index.html')).href,
        'http://127.0.0.1:' + modelPort + '/v1', restore);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  }
  try {
    const original = await launch(false);
    assert.ok(existsSync(join(profile, product, 'settings', 'model.json')));
    assert.equal(await launch(true), original, 'Installed app opened a different conversation after restart');
    assert.equal(requests, 1);
    assert.ok(existsSync(join(profile, product, 'harness', 'profiles')));
    await verifyAppServer(launcher, target, profile, env);
    assert.equal(requests, 2);
  } finally {
    model.closeAllConnections();
    model.close();
  }
  console.info('[PackagingVerify] Installed conversation and offline Draw.io passed');

  const sentinel = join(target, 'user-note.txt');
  writeFileSync(sentinel, 'keep');
  const repeated = spawnSync(installer, args, options);
  assert.ok(repeated.status !== null && repeated.status !== 0, 'A non-empty folder must be rejected');
  const uninstaller = join(target, 'Uninstall.exe');
  execFileSync(uninstaller, ['/S'], { env, windowsHide: true, timeout: 180000 });
  await wait('manifest uninstall', () => !existsSync(uninstaller) && !existsSync(join(target, 'resources')), 360000);
  if (browserAuthenticationAlias) assert.ok(!existsSync(join(target, browserAuthenticationAlias)));
  assert.equal(readFileSync(sentinel, 'utf8'), 'keep');
  unlinkSync(sentinel);
  rmdirSync(target);
  console.info('[PackagingVerify] Uninstaller preserved the extra file. Verified ' + digest);
}

await verify();
