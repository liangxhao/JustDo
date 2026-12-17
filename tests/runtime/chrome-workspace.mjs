import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { replyToFixtureTitle } from '../tooling/fixture-model-title.mjs';

const model = 'scoped-workspace-model';
const shellTool = process.platform === 'win32' ? 'pwsh' : 'bash';
const shellMarker = 'persistent-approval-output';
const shellCommand = process.platform === 'win32' ? "Write-Output '" + shellMarker + "'" : "printf '%s\\n' '" + shellMarker + "'";

test('Chrome binds native threads and shell approvals to their own workspaces', { timeout: 90_000 }, async t => {
  const build = resolve('build/tests');
  await mkdir(build, { recursive: true });
  const buildRoot = await realpath(build);
  const fixture = await mkdtemp(join(buildRoot, 'chrome-workspace-'));
  const first = join(fixture, 'first 项目');
  const second = join(fixture, 'second 项目');
  const profile = join(fixture, 'profile');
  await Promise.all([mkdir(first), mkdir(second), mkdir(profile)]);
  const filename = 'scoped.txt';
  const replies = [];
  const server = createServer(async (request, response) => {
    const data = [];
    for await (const bytes of request) data.push(bytes);
    const input = JSON.parse(Buffer.concat(data).toString());
    if (replyToFixtureTitle(response, input)) return;
    const userInput = row => row.role === 'user' && !JSON.stringify(row.content).includes('<system-reminder>');
    const tail = input.messages.findLast(row => row.role === 'tool' || userInput(row));
    const seen = tail.role === 'tool';
    const prompt = input.messages.findLast(userInput)?.content;
    const text = JSON.stringify(prompt);
    const useShell = text.includes('shell-approval-fixture');
    const command = { command: shellCommand, ...(text.includes('shell-approval-fixture-standard') &&
      { description: 'Print the command approval fixture' }) };
    const file = JSON.stringify(prompt).includes('denied-attempt') ? join(first, 'denied.txt') : filename;
    const useSkill = text.includes('workspace-free-prompt');
    if (seen) replies.push(tail.content);
    const complete = seen;
    const delta = complete ? { role: 'assistant', content: 'Scoped operation settled.' } : {
      role: 'assistant', tool_calls: [{ index: 0, id: 'call-' + replies.length, type: 'function', function: {
        name: useSkill ? 'skill' : useShell ? shellTool : 'write',
        arguments: JSON.stringify(useSkill ? { name: 'browser-automation' } : useShell ? command : { file_path: file, content: text }),
      } }],
    };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ id: 'scoped', object: 'chat.completion.chunk', model, created: 1,
      choices: [{ index: 0, delta, finish_reason: complete ? 'stop' : 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');

  let host, ended;
  const changes = [];
  let diagnostics = '';
  let serial = 0;
  function startHost(directory = profile, workspace = first, desktop = false, preset = 'standard') {
    changes.length = 0;
    diagnostics = '';
    host = fork(resolve('dist/host.mjs'), [], {
      cwd: directory, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, HARNESS_WORKSPACE: workspace,
        HARNESS_PLUGIN_PROFILE: desktop ? join(directory, 'extension-profile') : undefined,
        HARNESS_AGENTS_SKILLS: desktop ? join(directory, 'agents-skills') : undefined,
        HARNESS_COMMAND_SANDBOX: '0', HARNESS_RUNTIME: JSON.stringify({
          defaultSessionPreset: preset, streamIdleSeconds: 30, maxOutputTokens: null, maxParallelToolCalls: 2,
          mcpToolTimeoutSeconds: 30, workspaceCommandTimeoutSeconds: 30, developerTools: preset === 'minimal',
        }),
        HARNESS_API_KEY: 'fixture', HARNESS_MODEL: model, HARNESS_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1' },
    });
    ended = once(host, 'exit');
    host.on('message', message => changes.push(message));
    host.stderr.setEncoding('utf8').on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-2000); });
  }
  async function closeHost() {
    if (host.connected) {
      host.send({ type: 'close' }, () => {});
      await Promise.race([ended, delay(4000)]);
    }
    if (host.exitCode === null && host.signalCode === null) { host.kill(); await ended; }
  }
  startHost();
  t.after(async () => {
    await closeHost();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    const target = await realpath(fixture);
    const location = relative(buildRoot, target);
    assert.ok(location && !isAbsolute(location) && location !== '..' && !location.startsWith('..' + sep));
    await rm(target, { recursive: true, force: true, maxRetries: 6 });
  });
  async function until(predicate, reason) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && host.connected) {
      const result = changes.find(predicate);
      if (result) return result;
      await delay(25);
    }
    assert.fail(reason + ' ' + diagnostics);
  }
  async function request(action) {
    const requestId = ++serial;
    host.send({ type: 'externalConversation', source: 'chrome', clientId: 'workspace-test', requestId, action });
    return (await until(message => message.requestId === requestId && message.externalConversation,
      'No typed response for ' + action.kind)).externalConversation;
  }
  async function desktopCommand(command) {
    const requestId = ++serial;
    host.send({ ...command, requestId });
    const response = await until(message => message.requestId === requestId, 'No response for ' + command.type);
    assert.equal(response.accepted, true, JSON.stringify(response));
    return response.state;
  }
  async function turn(sessionId, marker, expectedCwd) {
    const result = await request({ kind: 'send', sessionId, clientTurnId: marker, text: marker, chromePermission: 'full', expectedCwd });
    assert.ok(result.ok && result.runId, JSON.stringify(result));
    const done = await until(message => message.externalConversationEvent && message.runId === result.runId &&
      message.executionSettled, 'No exact native completion for ' + marker);
    assert.equal(done.view.outcome, 'completed', JSON.stringify(done.view));
  }
  async function approveShell(sessionId, name, allow, reusable, chromePermission = 'ask') {
    const text = 'shell-approval-fixture-' + name;
    const started = await request({ kind: 'send', sessionId, clientTurnId: text, text,
      expectedCwd: first, chromePermission });
    assert.ok(started.ok && started.runId, JSON.stringify(started));
    const pending = await until(message => message.externalConversationEvent && message.runId === started.runId &&
      (message.view.approval || message.executionSettled), 'No approval or terminal for the shell command');
    assert.equal(pending.view.approval?.kind, 'command', 'The shell command must stop for approval before dispatch');
    if (reusable) assert.match(pending.view.approval.commandFingerprint ?? '', /^[a-f\d]{64}$/u);
    else assert.equal(pending.view.approval.commandFingerprint, undefined);
    assert.equal((await request({ kind: 'approve', sessionId, runId: started.runId,
      id: pending.view.approval.id, allow })).ok, true);
    const settled = await until(message => message.externalConversationEvent && message.runId === started.runId &&
      message.executionSettled, 'No completion after the shell command decision');
    assert.equal(settled.view.outcome, 'completed');
    const output = JSON.stringify(replies.at(-1));
    if (allow) assert.match(output, new RegExp(shellMarker, 'u'));
    else assert.doesNotMatch(output, new RegExp(shellMarker, 'u'));
  }

  await until(message => message.status === 'ready', 'The DSH workspace Host did not start');
  const { thread } = await request({ kind: 'create' });
  const sibling = (await request({ kind: 'create' })).thread;
  assert.equal(thread.cwd, first);
  await turn(thread.id, 'initial-write');
  assert.match(await readFile(join(first, filename), 'utf8'), /initial-write/u);

  const moved = await request({ kind: 'setWorkspace', sessionId: thread.id, expectedCwd: first, cwd: second });
  assert.equal(moved.thread?.id, thread.id, JSON.stringify(moved));
  assert.equal(moved.thread?.cwd, second);
  assert.equal((await request({ kind: 'setWorkspace', sessionId: thread.id, expectedCwd: first, cwd: first })).ok, false);
  await turn(thread.id, 'moved-write');
  await turn(sibling.id, 'sibling-write');
  assert.match(await readFile(join(second, filename), 'utf8'), /moved-write/u);
  assert.match(await readFile(join(first, filename), 'utf8'), /sibling-write/u);
  await approveShell(sibling.id, 'standard', true, true);

  await turn(thread.id, 'denied-attempt');
  await assert.rejects(readFile(join(first, 'denied.txt')), { code: 'ENOENT' });
  assert.match(JSON.stringify(replies.at(-1)), /inside the working directory/u);
  const reopened = await request({ kind: 'read', sessionId: thread.id });
  assert.equal(reopened.thread?.cwd, second);
  const initialInput = reopened.view.messages.find(row => row.role === 'user' && row.text === 'initial-write');
  const movedInput = reopened.view.messages.find(row => row.role === 'user' && row.text === 'moved-write');
  assert.ok(initialInput && movedInput);
  assert.equal((await request({ kind: 'file-message', sessionId: thread.id, messageId: initialInput.id })).fileMessage.cwd, first);
  assert.equal((await request({ kind: 'file-message', sessionId: thread.id, messageId: movedInput.id })).fileMessage.cwd, second);

  await closeHost();
  // Simulate interruption after the native move committed but before the directory mirror was replaced.
  const indexPath = join(profile, 'active.json');
  const index = JSON.parse(await readFile(indexPath, 'utf8'));
  const indexed = index.sessions.find(row => row.id === thread.id);
  indexed.externalWorkspace = first;
  await writeFile(indexPath, JSON.stringify(index));
  startHost();
  const foreground = await until(message => message.status === 'ready', 'The DSH workspace Host did not restart');
  const recovered = await request({ kind: 'read', sessionId: thread.id });
  assert.equal(recovered.thread?.cwd, second);
  const repaired = JSON.parse(await readFile(indexPath, 'utf8')).sessions.find(row => row.id === thread.id);
  assert.equal(repaired.externalWorkspace, second);
  assert.equal(recovered.thread.chromePermission, 'full');
  await desktopCommand({ type: 'select', sessionId: foreground.sessionId, targetId: thread.id });
  await until(message => message.status === 'ready' && message.sessionId === thread.id, 'Desktop did not open the Chrome thread');
  await desktopCommand({ type: 'permissionMode', sessionId: thread.id, mode: 'read-only' });
  const readOnly = await request({ kind: 'read', sessionId: thread.id });
  assert.equal(readOnly.thread.permissionMode, 'read-only');
  assert.equal(readOnly.thread.chromePermission, undefined);
  const beforeWrite = await readFile(join(second, filename), 'utf8');
  const attempted = await request({ kind: 'send', sessionId: thread.id, clientTurnId: 'read-only-after-desktop',
    text: 'read-only-after-desktop', expectedCwd: second });
  assert.equal(attempted.ok, true);
  assert.equal(attempted.view.permissionMode, 'read-only');
  await until(message => message.externalConversationEvent && message.runId === attempted.runId &&
    message.executionSettled, 'No terminal for the read-only turn');
  assert.equal(await readFile(join(second, filename), 'utf8'), beforeWrite);
  const editable = await desktopCommand({ type: 'permissionMode', sessionId: thread.id, mode: 'workspace-write' });
  assert.ok(editable.registeredTools.includes('write'), 'Changing permission must release the exact read-only restriction');
  const afterDesktopEdit = changes.length;
  await turn(thread.id, 'explicit-chrome-permission', second);
  const synced = await until((message, index) => index >= afterDesktopEdit && message.status === 'ready' &&
    message.sessionId === thread.id && message.permissionMode === 'danger-full-access',
  'Desktop did not reflect the explicit permission selected in Chrome');
  assert.ok(synced.registeredTools.includes('write'));

  await closeHost();
  const withoutDefault = join(fixture, 'without default workspace');
  await mkdir(withoutDefault);
  startHost(withoutDefault, '', true);
  const desktop = await until(message => message.status === 'ready', 'The Host without a default workspace did not start');
  assert.equal(desktop.workspacePath, null);
  assert.equal(desktop.registeredTools.includes('write'), false);
  assert.ok(desktop.registeredTools.includes('skill'));
  const withoutRoot = (await request({ kind: 'create' })).thread;
  assert.equal(withoutRoot.cwd, undefined);
  await turn(withoutRoot.id, 'workspace-free-prompt', null);
  assert.match(JSON.stringify(replies.at(-1)), /Use the browser tool for webpage tasks/u);
  assert.equal((await request({ kind: 'read', sessionId: withoutRoot.id })).thread.cwd, undefined);
  const chosen = await request({ kind: 'setWorkspace', sessionId: withoutRoot.id, cwd: second });
  assert.equal(chosen.thread?.cwd, second, JSON.stringify(chosen));
  const stale = await request({ kind: 'send', sessionId: withoutRoot.id, clientTurnId: 'stale-root',
    text: 'must not use the newly selected workspace', expectedCwd: null, chromePermission: 'full' });
  assert.deepEqual(stale, { ok: false, code: 'workspace-unavailable' });
  await turn(withoutRoot.id, 'workspace-chosen-without-desktop-default', second);
  assert.match(await readFile(join(second, filename), 'utf8'), /workspace-chosen-without-desktop-default/u);
  assert.equal(changes.filter(message => message.sessionId === desktop.sessionId).at(-1)?.registeredTools.includes('write'), false);

  await closeHost();
  const minimal = join(fixture, 'minimal profile');
  await mkdir(minimal);
  startHost(minimal, first, true, 'minimal');
  const persistent = await until(message => message.status === 'ready', 'The persistent shell preset did not start');
  assert.equal(persistent.preset?.id, 'minimal');
  assert.ok(persistent.registeredTools.includes(shellTool));
  const shell = (await request({ kind: 'create', chromePermission: 'ask' })).thread;
  await approveShell(shell.id, 'persistent-declined', false, false);
  await approveShell(shell.id, 'persistent-allowed', true, false, 'auto');
});
