import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Context } from '@deepseek-ai/cordis';
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl';
import WebSocket from 'ws';
import { replyToFixtureTitle } from '../tooling/fixture-model-title.mjs';

const main = resolve('dist/main.cjs');
const launcher = resolve('dist/app-server-launcher.mjs');
const electronMarker = resolve('node_modules/electron/path.txt');
const fixtureModel = 'external-smoke';
const fixtureAlternate = 'external-smoke-alternate';
const fixtureKey = 'external-test-key';
const secondaryKey = 'secondary-test-key';
const secondaryRef = 'catalog:external-secondary-model';
const secondaryPrompt = 'Reply using the other saved provider.';
const redirectPrompt = 'Do not follow the provider redirect.';
const firstPrompt = 'Reply with the external smoke marker.';
const heldPrompt = 'Hold the external smoke request until cancellation.';
const goalObjective = 'Observe the native Goal smoke request until cancellation.';
const budgetObjective = goalObjective + ' Enforce its exact 10-token budget.';
const unreportedObjective = goalObjective + ' Reject continuation when provider counters are missing.';
const replyMarker = 'External app-server replied';

function goalPrompt(messages) {
  // A runtime reminder can follow the native Goal prompt before the first inference.
  const lastOutput = messages.findLastIndex(message => message.role === 'assistant' || message.role === 'tool');
  return messages.slice(lastOutput + 1).filter(message => message.role === 'user')
    .map(message => JSON.stringify(message.content))
    .findLast(content => content?.includes(goalObjective) && content.includes('<goal_round>'));
}

function childExit(child) {
  return new Promise((done, fail) => {
    child.once('error', fail);
    child.once('exit', (code, signal) => done({ code, signal }));
  });
}

async function deadline(promise, milliseconds, message) {
  const timer = new globalThis.AbortController();
  try {
    return await Promise.race([
      promise,
      delay(milliseconds, undefined, { signal: timer.signal }).then(() => { throw new Error(message); }),
    ]);
  } finally {
    timer.abort();
  }
}

async function until(read, message) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const value = await read();
    if (value !== undefined && value !== false) return value;
    await delay(40);
  }
  throw new Error(message);
}

function client(appRoot, isolatedEntry, env, listen = 'stdio://', native) {
  // An attach-only invocation must not spawn a desktop if the test bridge is missing.
  const command = native?.executable ?? process.execPath;
  const args = native
    ? ['app-server', '--listen', listen, '--user-data-dir=' + native.appData]
    : [launcher, appRoot, join(appRoot, 'unavailable-electron.exe'), isolatedEntry, 'app-server', '--listen', listen];
  const child = spawn(command, args, { cwd: process.cwd(), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const exited = childExit(child);
  const inbox = [];
  let sequence = 0;
  let failure;
  let diagnostics = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1800); });
  child.stdin.on('error', error => { failure = error; });
  createInterface({ input: child.stdout }).on('line', line => {
    try { inbox.push(JSON.parse(line)); }
    catch { failure = new Error('The stdio launcher wrote a non-JSON line to stdout.'); }
  });

  const send = payload => child.stdin.write(JSON.stringify(payload) + '\n');
  const wait = async (matches, message) => until(() => {
    if (failure) throw failure;
    const found = inbox.find(matches);
    if (found) return found;
    if (child.exitCode !== null || child.signalCode) throw new Error('Stdio launcher exited. ' + diagnostics);
  }, message);
  const request = (method, params = {}) => {
    const id = ++sequence;
    send({ id, method, params });
    return wait(value => value.id === id, 'No reply to ' + method);
  };
  return {
    request,
    async call(method, params) {
      const response = await request(method, params);
      assert.equal(response.error, undefined, JSON.stringify(response.error));
      assert.ok('result' in response);
      return response.result;
    },
    notify: (method, params) => send({ method, params }),
    wait,
    arrivals: () => inbox.length,
    index: message => inbox.indexOf(message),
    since: index => inbox.slice(index),
    async terminate() {
      if (child.exitCode === null && !child.signalCode) child.kill();
      await deadline(exited, 8000, 'Listener launcher did not terminate.');
    },
    async close() {
      child.stdin.end();
      try { return await deadline(exited, 8000, 'Stdio launcher did not exit at EOF.'); }
      catch (error) { child.kill(); throw error; }
    },
  };
}

test('headless Electron entry serves Codex stdio and WebSocket without a desktop window', { timeout: 95000 }, async t => {
  assert.ok(existsSync(main) && existsSync(launcher), 'Run npm run build before the app-server desktop probe.');
  assert.ok(existsSync(electronMarker), 'Install the pinned Electron binary before the app-server desktop probe.');
  const executable = resolve('node_modules/electron/dist', (await readFile(electronMarker, 'utf8')).trim());
  const buildDirectory = resolve('build/tests');
  await mkdir(buildDirectory, { recursive: true });
  const builds = await realpath(buildDirectory);
  const { productName } = JSON.parse(await readFile('package.json', 'utf8'));
  const nativeLauncher = process.platform === 'win32' ? resolve('dist', productName.toLowerCase() + '-cli.exe') : undefined;
  if (nativeLauncher) {
    const help = spawnSync(nativeLauncher, ['--help'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(help.error, undefined);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /app-server --listen stdio:\/\//u);
    assert.equal(help.stderr.trim(), '');
  }
  const fixture = await mkdtemp(join(builds, 'external-electron-'));
  const appData = join(fixture, 'app data');
  const home = join(fixture, 'home');
  const project = join(fixture, 'app-server 工作区');
  const appRoot = join(appData, productName);
  const bridge = join(appRoot, 'settings', 'app-server-bridge.json');
  const isolatedEntry = join(fixture, 'isolated-entry.cjs');
  const clients = [];
  let desktop;
  let listener;
  let webSocket;
  let closed;
  let desktopDiagnostics = '';

  const observed = [];
  const credentials = [];
  const policies = [];
  const held = Promise.withResolvers();
  const heldClosed = Promise.withResolvers();
  const goalHeld = Promise.withResolvers();
  const handle = secondary => async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const credential = { key: request.headers.authorization, header: request.headers['x-app-server-smoke'] };
    const policy = request.headers['x-app-server-route'];
    if (credential.key !== 'Bearer ' + (secondary ? secondaryKey : fixtureKey) ||
        credential.header !== (secondary ? 'separate' : 'stored') || policy !== (secondary ? 'alternate-only' : undefined)) {
      response.writeHead(401);
      response.end();
      return;
    }
    if (replyToFixtureTitle(response, body)) return;
    observed.push(body);
    credentials.push(credential);
    policies.push(policy);
    const input = JSON.stringify(body.messages.at(-1)?.content);
    if (secondary && input.includes(redirectPrompt)) {
      response.writeHead(307, { location: 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions' });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const tag = body.messages.length + '-' + observed.length;
    const send = (delta, finish_reason = null) => response.write('data: ' + JSON.stringify({
      id: tag, object: 'chat.completion.chunk', created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n');
    send({ role: 'assistant' });
    if (input.includes(heldPrompt)) {
      send({ content: 'Holding active execution' });
      held.resolve();
      response.once('close', heldClosed.resolve);
      return;
    }
    const goalInput = goalPrompt(body.messages);
    if (goalInput) {
      if (goalInput.includes('Round: 1/')) {
        send({ content: 'Completed the first native Goal round' });
        send({}, 'stop');
        if (!goalInput.includes(unreportedObjective)) response.write('data: ' + JSON.stringify({
          id: tag, object: 'chat.completion.chunk', model: body.model, choices: [],
          usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
        }) + '\n\n');
        response.end('data: [DONE]\n\n');
        return;
      }
      send({ content: 'Holding an admitted Goal round' });
      goalHeld.resolve();
      return;
    }
    send({ content: replyMarker });
    send({}, 'stop');
    response.end('data: [DONE]\n\n');
  };
  const server = createServer(handle(false));
  const secondaryServer = createServer(handle(true));
  t.after(async () => {
    webSocket?.terminate();
    await listener?.terminate().catch(() => {});
    await Promise.allSettled(clients.map(active => active.close()));
    if (desktop && desktop.exitCode === null && !desktop.signalCode) {
      desktop.kill();
      await deadline(closed, 8000, 'Isolated Electron process did not terminate.').catch(() => {});
    }
    await Promise.all([server, secondaryServer].filter(service => service.listening).map(service => {
      service.closeAllConnections();
      return new Promise(done => service.close(done));
    }));
    const target = await realpath(fixture);
    const within = relative(builds, target);
    if (within && !isAbsolute(within) && !within.startsWith('..' + sep) && within !== '..')
      await rm(target, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
  });
  await mkdir(appData);
  await mkdir(home);
  await mkdir(project);
  await mkdir(join(appRoot, 'settings'), { recursive: true });
  await mkdir(join(appRoot, 'desktop'), { recursive: true });
  // Keep the production entry intact while preventing Electron's platform home lookup from touching the user's project.
  await writeFile(isolatedEntry, [
    "const { app } = require('electron');",
    'app.setPath("home", ' + JSON.stringify(home) + ');',
    'app.setPath("appData", ' + JSON.stringify(appData) + ');',
    'require(' + JSON.stringify(main) + ');',
  ].join('\n'));
  server.listen(0, '127.0.0.1');
  secondaryServer.listen(0, '127.0.0.1');
  await Promise.all([once(server, 'listening'), once(secondaryServer, 'listening')]);

  const env = {
    ...process.env, HARNESS_NODE: process.execPath, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: appData,
  };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'HARNESS_API_KEY', 'HARNESS_MODEL', 'HARNESS_BASE_URL', 'HARNESS_IMAGE_INPUT']) delete env[key];
  // Seed the same product profile the app will read. Exercise safeStorage through Electron instead of substituting environment credentials.
  const seed = join(fixture, 'seed-model.cjs');
  const secondaryBaseURL = 'http://127.0.0.1:' + secondaryServer.address().port + '/v1';
  const target = secondaryBaseURL + '/chat/completions';
  const policyBinding = ['outbound-header', '88d60143-5eff-4334-8d9a-aad713b1da9e', target, 'x-app-server-route'];
  const seedModel = {
    activeId: 'external-smoke-model', providers: [{
      id: 'external-smoke-provider', name: 'Fixture model', enabled: true,
      baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', headerNames: ['x-app-server-smoke'],
      models: [
        { id: 'external-smoke-model', name: fixtureModel, model: fixtureModel, enabled: true, execution: { imageInput: true } },
        { id: 'external-smoke-alternate', name: fixtureAlternate, model: fixtureAlternate, enabled: true,
          execution: { imageInput: true } },
      ],
    }, {
      id: 'external-secondary-provider', name: 'Secondary fixture', enabled: true,
      baseURL: secondaryBaseURL, headerNames: ['x-app-server-smoke'],
      models: [
        { id: 'external-secondary-model', name: 'Secondary model', model: fixtureModel, enabled: true,
          execution: { contextWindow: 65_536, maxOutputTokens: 512, requestBody: { temperature: 0.3 } } },
        { id: 'external-incompatible-model', name: 'Incompatible policy', model: 'other-policy', enabled: true,
          execution: { workspaceAccess: 'read' } },
      ],
    }],
  };
  await writeFile(seed, [
    "const { app, safeStorage } = require('electron');",
    "const { writeFileSync } = require('node:fs');",
    'app.setName(' + JSON.stringify(productName) + ');',
    'app.setPath("home", ' + JSON.stringify(home) + ');',
    'app.setPath("appData", ' + JSON.stringify(appData) + ');',
    'app.setPath("userData", ' + JSON.stringify(join(appRoot, 'desktop')) + ');',
    'app.setPath("sessionData", ' + JSON.stringify(join(appRoot, 'desktop')) + ');',
    'void app.whenReady().then(() => {',
    '  const profile = ' + JSON.stringify(seedModel) + ';',
    '  if (!safeStorage.isEncryptionAvailable()) throw new Error("Credential storage unavailable");',
    '  profile.providers[0].encryptedKey = safeStorage.encryptString(' + JSON.stringify(fixtureKey) + ').toString("base64");',
    '  profile.providers[0].encryptedHeaders = safeStorage.encryptString(JSON.stringify({"x-app-server-smoke":"stored"})).toString("base64");',
    '  profile.providers[1].encryptedKey = safeStorage.encryptString(' + JSON.stringify(secondaryKey) + ').toString("base64");',
    '  profile.providers[1].encryptedHeaders = safeStorage.encryptString(JSON.stringify({"x-app-server-smoke":"separate"})).toString("base64");',
    '  writeFileSync(' + JSON.stringify(join(appRoot, 'settings', 'model.json')) + ', JSON.stringify(profile));',
    '  const [kind, id, target, name] = ' + JSON.stringify(policyBinding) + ';',
    '  const encrypted = safeStorage.encryptString(JSON.stringify([kind,id,target,name]) + "alternate-only").toString("base64");',
    '  writeFileSync(' + JSON.stringify(join(appRoot, 'settings', 'outbound-headers.json')) +
      ', JSON.stringify({ enabled:true, rules:[{ id, target, name:"Secondary policy", enabled:true, headers:[{name, encrypted}] }] }));',
    '  app.quit();',
    '}).catch(() => app.exit(1));',
  ].join('\n'));
  const seeder = spawn(executable, [seed, '--user-data-dir=' + appData], {
    cwd: process.cwd(), env, stdio: 'ignore', windowsHide: true,
  });
  try {
    assert.deepEqual(await deadline(childExit(seeder), 12000, 'Could not seed encrypted model settings.'), { code: 0, signal: null });
  } catch (error) {
    seeder.kill();
    throw error;
  }
  async function launchHeadless() {
    desktop = spawn(executable, [isolatedEntry, '--app-server-host', '--user-data-dir=' + appData],
      { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    closed = childExit(desktop);
    desktopDiagnostics = '';
    desktop.stdout.resume();
    desktop.stderr.setEncoding('utf8');
    desktop.stderr.on('data', chunk => { desktopDiagnostics = (desktopDiagnostics + chunk).slice(-1800); });
    await until(() => {
      if (desktop.exitCode !== null || desktop.signalCode) throw new Error('Isolated Electron exited. ' + desktopDiagnostics);
      return existsSync(bridge);
    }, 'Headless Electron did not publish its isolated app-server bridge.');
  }
  await launchHeadless();

  const owner = client(appRoot, isolatedEntry, env);
  clients.push(owner);
  const initialized = await owner.call('initialize', { clientInfo: { name: 'app-server smoke', version: '1' } });
  assert.equal(initialized.codexHome, home);
  owner.notify('initialized');
  const models = await owner.call('model/list');
  assert.deepEqual(new Set(models.data.map(model => model.id)), new Set([fixtureModel, fixtureAlternate, secondaryRef]));
  assert.equal(models.data.find(model => model.id === fixtureModel).isDefault, true);
  assert.equal((await owner.request('thread/start', { cwd: 'relative-project' })).error?.code, -32602);
  const { thread } = await owner.call('thread/start', { model: fixtureModel, cwd: project });
  assert.ok(thread.id);
  assert.equal(thread.cwd, await realpath(project));
  const input = text => [{ type: 'text', text, text_elements: [] }];
  const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const sent = await owner.request('turn/start', { threadId: thread.id,
    model: fixtureAlternate, input: [...input(firstPrompt), { type: 'image', url: 'data:image/gif;base64,' + gif }] });
  assert.ok(sent.result?.turn.id, JSON.stringify(sent.error));
  const turnId = sent.result.turn.id;
  const started = await owner.wait(message => message.method === 'turn/started' && message.params.turn.id === turnId,
    'No started notification for the accepted turn.');
  assert(owner.index(started) > owner.index(sent));
  const complete = await owner.wait(message => message.method === 'turn/completed' && message.params.turn.id === turnId,
    'The DSH turn did not reach its native terminal.');
  assert.equal(complete.params.threadId, thread.id);
  assert.equal(complete.params.turn.status, 'completed');
  const deltas = owner.since(owner.index(started)).filter(message => message.method === 'item/agentMessage/delta');
  assert.equal(deltas.map(message => message.params.delta).join(''), replyMarker);
  assert(observed[0].messages.some(message => Array.isArray(message.content) &&
    message.content.some(part => part.type === 'image_url')));

  let native;
  if (nativeLauncher) {
    // Exercise the actual wrapper without letting its development fallback reach a real Electron install.
    const nativeDirectory = join(fixture, 'native console');
    await mkdir(nativeDirectory);
    const executable = join(nativeDirectory, productName.toLowerCase() + '-cli.exe');
    await copyFile(nativeLauncher, executable);
    await copyFile(launcher, join(nativeDirectory, 'app-server-launcher.mjs'));
    native = { executable, appData };
  }
  const observer = client(appRoot, isolatedEntry, env, 'stdio://', native);
  clients.push(observer);
  await observer.call('initialize', { clientInfo: { name: 'second app-server peer', version: '1' } });
  observer.notify('initialized');
  const loaded = await observer.call('thread/loaded/list');
  assert.deepEqual(loaded.data, []);
  const opened = await observer.call('thread/read', { threadId: thread.id, includeTurns: true });
  assert.equal(opened.thread.id, thread.id);
  assert.equal(opened.thread.cwd, thread.cwd);
  assert(JSON.stringify(opened.thread.turns).includes(replyMarker));
  const unbound = await observer.request('turn/start', { threadId: thread.id, input: input('This must stay unsent.') });
  assert.equal(unbound.error?.code, -32602);
  const resumed = await observer.call('thread/resume', { threadId: thread.id });
  assert.equal(resumed.thread.id, thread.id);
  assert.equal(resumed.thread.model, fixtureAlternate);
  assert(JSON.stringify(resumed.thread.turns).includes(firstPrompt));
  const wrongDirectory = await observer.request('thread/resume', { threadId: thread.id, cwd: home, model: fixtureModel });
  assert.equal(wrongDirectory.error?.data?.code, 'workspace-unavailable');
  assert.equal((await observer.call('thread/read', { threadId: thread.id })).thread.model, fixtureAlternate);
  const invalidModel = await observer.request('thread/resume', { threadId: thread.id, cwd: project, model: 'unconfigured-model' });
  assert.equal(invalidModel.error?.data?.code, 'model-unavailable');
  const selected = await observer.call('thread/resume', { threadId: thread.id, cwd: project, model: fixtureModel });
  assert.equal(selected.thread.cwd, thread.cwd);
  assert.equal(selected.thread.model, fixtureModel);

  const beforeHold = observer.arrivals();
  const active = await owner.call('turn/start', { threadId: thread.id, input: input(heldPrompt) });
  await deadline(held.promise, 10000, 'The second accepted prompt did not reach the loopback model.');
  await observer.wait(message => message.method === 'turn/started' && message.params.turn.id === active.turn.id,
    'The subscribed peer did not observe the owner turn.');
  const activeRetarget = await observer.request('thread/resume', { threadId: thread.id, cwd: project, model: fixtureAlternate });
  assert.equal(activeRetarget.error?.data?.code, 'busy');
  const activeObservation = await observer.call('thread/resume', { threadId: thread.id, cwd: project, model: fixtureModel });
  assert.equal(activeObservation.thread.model, fixtureModel);
  const intruder = await observer.request('turn/interrupt', { threadId: thread.id, turnId: active.turn.id });
  assert.equal(intruder.error?.code, -32602);
  assert(!observer.since(beforeHold).some(message => message.method === 'turn/completed'));
  await owner.call('turn/interrupt', { threadId: thread.id, turnId: active.turn.id });
  const interrupted = await observer.wait(message => message.method === 'turn/completed' && message.params.turn.id === active.turn.id,
    'The authorized interrupt did not settle the observed native turn.');
  assert.equal(interrupted.params.turn.status, 'interrupted');
  await deadline(heldClosed.promise, 10000, 'The model stream was not cancelled.');
  assert.deepEqual(observed.map(request => request.model), [fixtureAlternate, fixtureModel]);
  assert.deepEqual(credentials, observed.map(() => ({ key: 'Bearer ' + fixtureKey, header: 'stored' })));

  const alternate = await observer.call('thread/resume', { threadId: thread.id, cwd: project, model: secondaryRef });
  assert.equal(alternate.thread.model, secondaryRef);
  const switched = await owner.call('turn/start', { threadId: thread.id, input: input(secondaryPrompt) });
  const alternateEnd = await observer.wait(message => message.method === 'turn/completed' && message.params.turn.id === switched.turn.id,
    'The second configured provider did not settle the same thread.');
  assert.equal(alternateEnd.params.turn.status, 'completed');
  assert.equal(observed.at(-1).model, fixtureModel);
  assert.equal(observed.at(-1).max_completion_tokens ?? observed.at(-1).max_tokens, 512);
  assert.equal(observed.at(-1).temperature, 0.3);
  assert(JSON.stringify(observed.at(-1).messages).includes(firstPrompt));
  assert.deepEqual(credentials.at(-1), { key: 'Bearer ' + secondaryKey, header: 'separate' });
  assert.deepEqual(policies, [undefined, undefined, 'alternate-only']);
  const switchedHistory = await observer.call('thread/read', { threadId: thread.id, includeTurns: true });
  assert.equal(switchedHistory.thread.model, secondaryRef);
  assert(JSON.stringify(switchedHistory.thread.turns).includes(secondaryPrompt));
  const beforeRedirect = observed.length;
  const redirected = await owner.call('turn/start', { threadId: thread.id, input: input(redirectPrompt) });
  const redirectEnd = await observer.wait(message => message.method === 'turn/completed' && message.params.turn.id === redirected.turn.id,
    'The redirected provider request did not settle.');
  assert.equal(redirectEnd.params.turn.status, 'failed');
  assert.equal(observed.length, beforeRedirect + 1);
  assert.deepEqual(credentials.at(-1), { key: 'Bearer ' + secondaryKey, header: 'separate' });

  const { thread: goalThread } = await owner.call('thread/start', { model: fixtureModel });
  const goalParams = { threadId: goalThread.id };
  assert.deepEqual(await observer.call('thread/goal/get', goalParams), { goal: null });
  assert.equal((await observer.request('thread/goal/set', { ...goalParams, objective: goalObjective })).error?.code, -32602);
  const paused = await owner.request('thread/goal/set', { ...goalParams, objective: goalObjective, status: 'paused' });
  assert.equal(paused.error, undefined, JSON.stringify(paused.error));
  assert.equal(paused.result.goal.status, 'paused');
  const pausedNotice = await owner.wait(message => message.method === 'thread/goal/updated' &&
    message.params.threadId === goalThread.id && message.params.goal.status === 'paused', 'Goal pause write did not publish its verified snapshot.');
  assert(owner.index(pausedNotice) > owner.index(paused));
  assert.deepEqual(await observer.call('thread/goal/get', goalParams), paused.result);
  assert.equal((await owner.request('thread/goal/set', { ...goalParams, tokenBudget: 0 })).error?.code, -32602);
  await observer.call('thread/resume', goalParams);
  const activation = await owner.request('thread/goal/set', { ...goalParams, status: 'active' });
  assert.equal(activation.error, undefined, JSON.stringify(activation.error));
  assert.equal(activation.result.goal.status, 'active');
  const activeNotice = await owner.wait(message => message.method === 'thread/goal/updated' && message.params.threadId === goalThread.id &&
    message.params.goal.status === 'active' && message.params.turnId === null, 'Goal activation did not publish its verified snapshot.');
  const goalStart = await owner.wait(message => message.method === 'turn/started' && message.params.threadId === goalThread.id,
    'The approved Goal did not produce a native turn.');
  assert(owner.index(activation) < owner.index(activeNotice) && owner.index(activeNotice) < owner.index(goalStart));
  const firstGoalEnd = await observer.wait(message => message.method === 'turn/completed' && message.params.turn.id === goalStart.params.turn.id,
    'The first native Goal round did not settle.');
  assert.equal(firstGoalEnd.params.turn.status, 'completed');
  await deadline(goalHeld.promise, 10000, 'The loopback model did not receive the native Goal argument.');
  const continuation = await owner.wait(message => message.method === 'turn/started' && message.params.threadId === goalThread.id &&
    message.params.turn.id !== goalStart.params.turn.id, 'The native Goal continuation was not published as its own run.');
  const goalTurnId = continuation.params.turn.id;
  const currentGoal = await observer.call('thread/goal/get', goalParams);
  assert.equal(currentGoal.goal.tokensUsed, 10);
  assert.equal((await observer.request('turn/interrupt', { ...goalParams, turnId: goalTurnId })).error?.code, -32602);
  await owner.call('turn/interrupt', { ...goalParams, turnId: goalTurnId });
  const goalEnd = await observer.wait(message => message.method === 'turn/completed' && message.params.turn.id === goalTurnId,
    'Authorized Goal interrupt lacked a native terminal.');
  assert.equal(goalEnd.params.turn.status, 'interrupted');
  assert.equal((await observer.call('thread/goal/get', goalParams)).goal.status, 'paused');
  assert.deepEqual(await owner.call('thread/goal/clear', goalParams), { cleared: true });
  await observer.wait(message => message.method === 'thread/goal/cleared' && message.params.threadId === goalThread.id,
    'The subscribed peer did not receive the durable clear.');
  assert.deepEqual(await observer.call('thread/goal/get', goalParams), { goal: null });
  assert.deepEqual(await observer.call('thread/goal/clear', goalParams), { cleared: false });

  const { thread: budgetThread } = await owner.call('thread/start', { model: fixtureModel });
  const budgetParams = { threadId: budgetThread.id };
  const budget = await owner.call('thread/goal/set', { ...budgetParams, objective: budgetObjective, tokenBudget: 10 });
  assert.equal(budget.goal.status, 'active');
  assert.equal(budget.goal.tokenBudget, 10);
  assert.equal(budget.goal.tokensUsed, 0);
  const budgetStart = await owner.wait(message => message.method === 'turn/started' && message.params.threadId === budgetThread.id,
    'The budgeted Goal did not start.');
  await owner.wait(message => message.method === 'turn/completed' && message.params.turn.id === budgetStart.params.turn.id,
    'The budgeted Goal round did not settle.');
  const limited = await owner.wait(message => message.method === 'thread/goal/updated' && message.params.threadId === budgetThread.id &&
    message.params.goal.status === 'budgetLimited', 'Verified token usage did not block Goal continuation.');
  assert.equal(limited.params.goal.tokensUsed, 10);
  assert.deepEqual(await observer.call('thread/goal/get', budgetParams), { goal: limited.params.goal });
  const limitedHistory = await owner.call('thread/read', { ...budgetParams, includeTurns: true });
  assert.equal(limitedHistory.thread.turns.length, 1);
  assert.equal(limitedHistory.thread.status.type, 'idle');
  assert.equal(observed.filter(request => goalPrompt(request.messages)?.includes(budgetObjective)).length, 1);

  const reset = await owner.call('thread/goal/set', { ...budgetParams, status: 'active', tokenBudget: null });
  assert.equal(reset.goal.tokenBudget, null);
  assert.equal(reset.goal.tokensUsed, 0);
  const resetStart = await owner.wait(message => message.method === 'turn/started' && message.params.threadId === budgetThread.id &&
    message.params.turn.id !== budgetStart.params.turn.id, 'Clearing the budget did not admit the next native Goal round.');
  await owner.call('turn/interrupt', { ...budgetParams, turnId: resetStart.params.turn.id });
  await owner.wait(message => message.method === 'turn/completed' && message.params.turn.id === resetStart.params.turn.id,
    'The resumed budget Goal round did not stop.');

  const { thread: unknownThread } = await owner.call('thread/start', { model: fixtureModel });
  const unknownParams = { threadId: unknownThread.id };
  await owner.call('thread/goal/set', { ...unknownParams, objective: unreportedObjective, tokenBudget: 100 });
  const unreported = await owner.wait(message => message.method === 'thread/goal/updated' && message.params.threadId === unknownThread.id &&
    message.params.goal.status === 'usageLimited', 'The Goal continued without sufficient provider usage.');
  assert.equal(unreported.params.goal.tokensUsed, 0);

  listener = client(appRoot, isolatedEntry, env, 'ws://127.0.0.1:0', native);
  const connection = await listener.wait(message => typeof message.url === 'string' && typeof message.headers?.Authorization === 'string',
    'The standalone launcher did not publish its WebSocket connection.');
  assert.match(connection.url, /^ws:\/\/127\.0\.0\.1:[1-9][0-9]*$/u);
  assert.match(connection.headers.Authorization, /^Bearer [0-9a-f]{64}$/u);
  const unauthorized = new WebSocket(connection.url);
  try {
    const [, denial] = await deadline(once(unauthorized, 'unexpected-response'), 5000, 'The WebSocket accepted an unauthenticated peer.');
    denial.resume();
    assert.equal(denial.statusCode, 401);
  } finally {
    unauthorized.on('error', () => {});
    unauthorized.terminate();
  }

  webSocket = new WebSocket(connection.url, { headers: connection.headers });
  const messages = [];
  webSocket.on('message', bytes => messages.push(JSON.parse(bytes.toString('utf8'))));
  await deadline(once(webSocket, 'open'), 5000, 'The configured WebSocket could not connect.');
  webSocket.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'websocket smoke', version: '1' } } }));
  const initializedOnWebSocket = await until(() => messages.find(message => message.id === 1), 'No WebSocket initialize response.');
  assert.equal(initializedOnWebSocket.result.codexHome, home);
  webSocket.send(JSON.stringify({ method: 'initialized' }));
  webSocket.send(JSON.stringify({ id: 2, method: 'thread/read', params: { threadId: thread.id, includeTurns: true } }));
  const readOnWebSocket = await until(() => messages.find(message => message.id === 2), 'No WebSocket history response.');
  assert.equal(readOnWebSocket.result.thread.id, thread.id);
  assert(JSON.stringify(readOnWebSocket.result.thread.turns).includes(replyMarker));

  if (process.env.HARNESS_TEST_CODEX) {
    const codexHome = join(fixture, 'codex-home');
    await mkdir(codexHome);
    const execution = promisify(execFile)(process.env.HARNESS_TEST_CODEX,
      ['exec', '--remote', connection.url, '--remote-auth-token-env', 'TEST_REMOTE_TOKEN',
        '--skip-git-repo-check', '--json', 'Reply through the installed Codex client.'], {
        cwd: project, windowsHide: true, timeout: 16000,
        env: { ...env, CODEX_HOME: codexHome, TEST_REMOTE_TOKEN: connection.headers.Authorization.slice('Bearer '.length) },
      });
    execution.child.stdin.end();
    const result = await execution;
    const events = result.stdout.trim().split(/\r?\n/u).map(line => JSON.parse(line));
    assert.ok(events.some(event => event.type === 'turn.completed'));
    assert.ok(events.some(event => event.item?.text === replyMarker));
    t.diagnostic('The installed Codex CLI received the reply and completion over WebSocket.');
  }

  const socketClosed = once(webSocket, 'close');
  webSocket.close();
  await deadline(socketClosed, 5000, 'WebSocket did not close.');
  await listener.terminate();
  await until(() => new Promise(done => {
    const check = new WebSocket(connection.url, { headers: connection.headers });
    check.once('error', error => done(error.code === 'ECONNREFUSED'));
    check.once('open', () => { check.terminate(); done(false); });
  }), 'The transient WebSocket kept listening after its launcher ended.');

  assert.deepEqual(await observer.close(), { code: 0, signal: null });
  assert.deepEqual(await owner.close(), { code: 0, signal: null });
  assert.deepEqual(await deadline(closed, 22000, 'Idle headless Electron did not shut down after stdio EOF.'), { code: 0, signal: null });
  assert.equal(existsSync(bridge), false);

  await t.test('continues the original provider after changing the default provider', async () => {
    const profileHome = join(appRoot, 'harness', 'profiles');
    const scope = (await readdir(profileHome)).find(name => /^[a-f0-9]{64}$/u.test(name));
    assert.ok(scope);
    const profilePath = join(profileHome, scope);
    const cursor = join(profilePath, 'active.json');
    const saved = JSON.parse(await readFile(cursor, 'utf8'));
    const goalEntry = saved.sessions.find(entry => entry.id === unknownThread.id);
    assert.equal(goalEntry.externalTurn.outcome, 'completed');
    const storage = new JsonlSessionPersistence(new Context(), { root: join(profilePath, 'sessions'), compression: 'none' });
    {
      await using nativeGoal = await storage.open(unknownThread.id, 'read');
      const { events } = await nativeGoal.read();
      const queuedAt = events.findIndex(event => event.type === 'agent/inbox/spliced' &&
        event.data.inserted.some(input => input.id === goalEntry.externalTurn.runId));
      const turnOffset = events.findIndex(event => event.type === 'turn/start');
      assert.ok(queuedAt >= 0 && queuedAt < turnOffset);
      goalEntry.pending = goalEntry.externalTurn.runId;
      goalEntry.offset = turnOffset;
      delete goalEntry.externalTurn.outcome;
    }
    // Recreate the persisted index left by interruption after the native
    // terminal was written but before the receipt was finalized.
    await writeFile(cursor, JSON.stringify(saved));

    const modelSettings = join(appRoot, 'settings', 'model.json');
    const profile = JSON.parse(await readFile(modelSettings, 'utf8'));
    profile.activeId = 'external-secondary-model';
    await writeFile(modelSettings, JSON.stringify(profile));
    await launchHeadless();

    const restarted = client(appRoot, isolatedEntry, env, 'stdio://', native);
    clients.push(restarted);
    await restarted.call('initialize', { clientInfo: { name: 'changed default fixture', version: '1' } });
    restarted.notify('initialized');
    const catalog = await restarted.call('model/list');
    assert.equal(catalog.data.find(model => model.isDefault)?.displayName, 'Secondary model');

    const original = await restarted.call('thread/resume', { threadId: thread.id, cwd: project, model: fixtureModel });
    assert.equal(original.thread.id, thread.id);
    assert.equal(original.thread.cwd, thread.cwd);
    assert(JSON.stringify(original.thread.turns).includes(firstPrompt));
    const { thread: newThread } = await restarted.call('thread/start');
    assert.notEqual(newThread.id, thread.id);
    assert.deepEqual(new Set((await restarted.call('thread/loaded/list')).data), new Set([thread.id, newThread.id]));

    const observedBefore = observed.length;
    const first = await restarted.call('turn/start', { threadId: thread.id, input: input('Continue the saved original-provider conversation.') });
    const firstEnd = await restarted.wait(message => message.method === 'turn/completed' && message.params.turn.id === first.turn.id,
      'The original profile did not complete the continued turn.');
    assert.equal(firstEnd.params.turn.status, 'completed');
    assert.equal(firstEnd.params.threadId, thread.id);
    const next = await restarted.call('turn/start', { threadId: newThread.id, input: input('Start an independent task with the new default.') });
    const nextEnd = await restarted.wait(message => message.method === 'turn/completed' && message.params.turn.id === next.turn.id,
      'The current profile did not complete the new turn.');
    assert.equal(nextEnd.params.turn.status, 'completed');
    assert.equal(nextEnd.params.threadId, newThread.id);
    assert.deepEqual(credentials.slice(observedBefore), [
      { key: 'Bearer ' + fixtureKey, header: 'stored' }, { key: 'Bearer ' + secondaryKey, header: 'separate' },
    ]);
    assert.deepEqual(policies.slice(observedBefore), [undefined, 'alternate-only']);
    assert(JSON.stringify(observed[observedBefore].messages).includes(firstPrompt));
    assert(!JSON.stringify(observed[observedBefore + 1].messages).includes(firstPrompt));

    const beforeRecoveredGoal = observed.length;
    const recoveredGoal = await restarted.call('thread/resume', { threadId: unknownThread.id, model: fixtureAlternate });
    assert.equal(recoveredGoal.thread.status.type, 'idle');
    assert.equal(observed.length, beforeRecoveredGoal);
    const continuedGoal = await restarted.call('turn/start', { threadId: unknownThread.id, input: input('Continue after the settled Goal.') });
    const continuedEnd = await restarted.wait(message =>
      message.method === 'turn/completed' && message.params.turn.id === continuedGoal.turn.id,
      'The recovered Goal thread did not accept a new input.');
    assert.equal(continuedEnd.params.turn.status, 'completed');
    assert.equal(observed.length, beforeRecoveredGoal + 1);
    assert.deepEqual(await restarted.close(), { code: 0, signal: null });
  });

  await t.test('an explicitly selected replacement model can continue only the authorized old thread', async () => {
    await deadline(closed, 22000, 'The earlier app-server owner did not exit.');
    const modelSettings = join(appRoot, 'settings', 'model.json');
    const profile = JSON.parse(await readFile(modelSettings, 'utf8'));
    profile.providers = profile.providers.filter(provider => provider.id !== 'external-smoke-provider');
    await writeFile(modelSettings, JSON.stringify(profile));
    await launchHeadless();

    const replacement = client(appRoot, isolatedEntry, env, 'stdio://', native);
    clients.push(replacement);
    await replacement.call('initialize', { clientInfo: { name: 'replacement-model fixture', version: '1' } });
    replacement.notify('initialized');
    const before = observed.length;
    const history = await replacement.call('thread/read', { threadId: thread.id, includeTurns: true });
    assert(JSON.stringify(history.thread.turns).includes(firstPrompt));
    assert.equal((await replacement.request('thread/resume', { threadId: thread.id })).error?.data?.code, 'PROFILE_INACTIVE');
    const rejected = await replacement.request('thread/resume', { threadId: thread.id, model: 'catalog:external-incompatible-model' });
    assert.equal(rejected.error?.data?.code, 'model-unavailable');
    const recovered = await replacement.call('thread/resume', { threadId: thread.id, cwd: project, model: fixtureModel });
    assert.equal(recovered.thread.id, thread.id);
    assert.equal(recovered.thread.cwd, thread.cwd);
    assert.equal(recovered.thread.model, secondaryRef);
    assert(JSON.stringify(recovered.thread.turns).includes(firstPrompt));

    const sibling = await replacement.call('thread/read', { threadId: budgetThread.id, includeTurns: true });
    assert.equal(sibling.thread.id, budgetThread.id);
    assert.equal((await replacement.request('thread/resume', { threadId: budgetThread.id })).error?.data?.code, 'PROFILE_INACTIVE');
    assert.equal((await replacement.request('turn/start', { threadId: budgetThread.id, input: input('Unauthorized sibling') })).error?.code, -32602);
    assert.equal(observed.length, before);
    const turn = await replacement.call('turn/start', { threadId: thread.id, input: input('Continue with the explicitly approved replacement.') });
    const end = await replacement.wait(message => message.method === 'turn/completed' && message.params.turn.id === turn.turn.id,
      'The explicitly reauthorized native thread did not settle.');
    assert.equal(end.params.turn.status, 'completed');
    assert.equal(end.params.threadId, thread.id);
    assert.deepEqual(credentials.slice(before), [{ key: 'Bearer ' + secondaryKey, header: 'separate' }]);
    assert.deepEqual(policies.slice(before), ['alternate-only']);
    assert(JSON.stringify(observed[before].messages).includes(firstPrompt));
    await replacement.call('thread/unsubscribe', { threadId: thread.id });
    const reopened = await replacement.call('thread/resume', { threadId: thread.id });
    assert.equal(reopened.thread.model, secondaryRef);
    assert.equal(reopened.thread.id, thread.id);

    const defaultThread = await replacement.call('thread/resume', { threadId: budgetThread.id, model: fixtureModel });
    const defaultFolder = defaultThread.thread.cwd;
    const withinHome = relative(home, defaultFolder);
    assert(withinHome && withinHome !== '..' && !withinHome.startsWith('..' + sep) && !isAbsolute(withinHome));
    const savedFolder = join(fixture, 'original workspace');
    await rename(defaultFolder, savedFolder);
    await mkdir(defaultFolder);
    try {
      const count = observed.length;
      const request = await replacement.request('turn/start', {
        threadId: defaultThread.thread.id, input: input('Do not open the replacement directory.'),
      });
      assert.equal(request.error?.data?.code, 'workspace-unavailable');
      assert.equal(observed.length, count);
    } finally {
      await rename(defaultFolder, join(fixture, 'unrelated workspace'));
      await rename(savedFolder, defaultFolder);
    }
    assert.deepEqual(await replacement.close(), { code: 0, signal: null });
  });
});
