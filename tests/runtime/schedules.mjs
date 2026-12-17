import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, realpath, stat, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';

const built = resolve('build/tests/harness-schedule-host.mjs');
await build({ entryPoints: ['src/host/index.ts'], bundle: true, packages: 'external', format: 'esm', platform: 'node', outfile: built });

function messageText(message) {
  const content = message?.content;
  return typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('\n');
}

async function hostTest(t, exercise, { jobs = false, holdReply = false } = {}) {
  const responseGate = holdReply ? Promise.withResolvers() : undefined;
  const folder = await mkdtemp(join(tmpdir(), 'harness-schedule-'));
  await writeFile(join(folder, 'cordis.patch.yml'), '- id: drawio\n  disabled: true\n- id: browser-control\n  disabled: true\n');
  const workspace = jobs ? join(folder, 'project') : undefined;
  if (workspace) {
    await mkdir(workspace);
    await writeFile(join(workspace, 'report.md'), '# Report\n');
  }
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString());
    const last = request.messages.findLast(message => message.role !== 'system' && message.role !== 'developer' &&
      !(message.role === 'user' && messageText(message).startsWith('<system-reminder>')));
    const text = messageText(last);
    const nested = last?.role === 'user' && /NESTED_SUBTASK_(ROOT|FIRST|SECOND)/u.exec(text)?.[1];
    const submitted = JSON.stringify(request.messages);
    const referenced = submitted.includes('Reference context evidence') && submitted.includes('Use @Source');
    const attached = /"scheduled-input\.txt"[^\n]*attachment_id "([\da-f-]{36})"/iu.exec(
      request.messages.map(messageText).join('\n'),
    );
    if (last?.role === 'user' && (text === 'Keep this reply in progress' ||
        (text.startsWith('<goal_round>\n') && /^Round: 2\//mu.test(text)))) await responseGate?.promise;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
      id: 'schedule-response', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n');
    send({ role: 'assistant' });
    if (jobs && last?.role === 'user' && text.includes('Start BACKGROUND_TEST')) {
      const windows = process.platform === 'win32';
      send({ role: 'assistant', tool_calls: [{ index: 0, id: 'test-job', type: 'function',
        function: { name: windows ? 'pwsh' : 'bash', arguments: JSON.stringify({
          description: 'Start a test background job',
          command: windows ? 'Write-Output background-marker; Start-Sleep -Seconds 20' : 'echo background-marker; sleep 20',
          run_in_background: true,
        }) } }] });
      send({}, 'tool_calls');
    } else if (jobs && last?.role === 'user' && text.includes('Open TERMINAL_TEST')) {
      send({ tool_calls: [{ index: 0, id: 'test-terminal', type: 'function',
        function: { name: 'terminal_open', arguments: JSON.stringify({ type: 'shell', name: 'Test terminal' }) } }] });
      send({}, 'tool_calls');
    } else if (jobs && last?.role === 'user' && text.includes('Present REPORT_TEST')) {
      send({ tool_calls: [{ index: 0, id: 'test-deliverable', type: 'function',
        function: { name: 'present', arguments: JSON.stringify({ files: [{ path: 'report.md', description: 'Report' }] }) } }] });
      send({}, 'tool_calls');
    } else if (jobs && nested) {
      const next = nested === 'ROOT' ? 'FIRST' : nested === 'FIRST' ? 'SECOND' : 'LEAF';
      send({ tool_calls: [{ index: 0, id: 'delegate-' + next, type: 'function',
        function: { name: 'subagent', arguments: JSON.stringify({ description: 'Nested review ' + next, prompt: 'NESTED_SUBTASK_' + next }) } }] });
      send({}, 'tool_calls');
    } else if (last?.role === 'user' && text.includes('Read the original scheduled attachment') && attached?.[1] &&
        request.tools?.some(tool => tool.function.name === 'read_attachment')) {
      send({ tool_calls: [{ index: 0, id: 'read-scheduled-attachment', type: 'function',
        function: { name: 'read_attachment', arguments: JSON.stringify({ attachment_id: attached[1] }) } }] });
      send({}, 'tool_calls');
    } else if (last?.role === 'tool' && last.tool_call_id === 'read-scheduled-attachment') {
      send({ content: text.includes('Scheduled attachment evidence') ? 'Native schedule read the attachment' : 'Missing attachment evidence' });
      send({}, 'stop');
    } else if (text.includes('Read the later unrelated reply')) {
      send({ content: 'An unrelated follow-up' });
      send({}, 'stop');
    } else {
      send({ role: 'assistant', content: referenced
        ? 'The model received the referenced conversation' : 'Native schedule response' });
      send({}, 'stop');
    }
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let child;
  let state;
  let seq = 0;
  const wait = async (ready, timeout = 8000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (state && ready(state)) return state;
      if (!child?.connected) throw new Error('Host exited');
      await delay(20);
    }
    assert.fail('Host state timed out: ' + JSON.stringify(state));
  };
  const stop = async () => {
    if (!child?.connected) return;
    const exit = once(child, 'exit');
    child.send({ type: 'close' });
    await exit;
  };
  const crash = async () => {
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  };
  t.after(async () => {
    responseGate?.resolve();
    await stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const start = async runtime => {
    state = undefined;
    child = fork(built, [], { cwd: folder, env: { ...process.env, HARNESS_PLUGIN_PROFILE: join(folder, 'extension-profile'),
      HARNESS_WORKSPACE: workspace ?? '', ...(runtime && { HARNESS_RUNTIME: JSON.stringify(runtime) }),
      HARNESS_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1', HARNESS_MODEL: 'test-model', HARNESS_API_KEY: 'test-key' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    child.on('message', message => { if ('status' in message) state = message; });
    return wait(view => view.status === 'ready' && view.scheduleRevision !== undefined, 30_000);
  };
  const request = command => new Promise((success, reject) => {
    const requestId = ++seq;
    const sessionId = state.sessionId;
    const finish = (error, reply) => {
      clearTimeout(timer);
      child.off('message', receive);
      if (error) reject(error);
      else success(reply);
    };
    const receive = reply => {
      if (reply.requestId !== requestId) return;
      finish(reply.accepted ? undefined : new Error('Host rejected ' + JSON.stringify(command)), reply);
    };
    const timer = setTimeout(() => finish(new Error('Host request timed out')), 10000);
    child.on('message', receive);
    child.send({ ...command, sessionId, requestId });
  });
  await exercise({ start, stop, crash, wait, request, workspace, folder, releaseReply: () => responseGate?.resolve() });
}

test('only a new conversation can change its preset, even after deleting the first turn', async t => {
  await hostTest(t, async ({ start, stop, wait, request }) => {
    const original = await start();
    assert.equal(original.preset.id, 'standard');
    assert.equal(original.preset.selectable, true);
    await request({ type: 'send', text: 'Start this conversation' });
    const completed = await wait(view => view.status === 'ready' && view.messages.some(message => message.role === 'assistant'));
    assert.equal(completed.preset.selectable, false);
    await assert.rejects(() => request({ type: 'selectPreset', preset: 'chat' }), /Host rejected/);

    await request({ type: 'manage', targetId: original.sessionId, language: 'en', action: { type: 'duplicate' } });
    const duplicate = await wait(view => view.status === 'ready' && view.sessionId !== original.sessionId);
    assert.equal(duplicate.preset.id, 'standard');
    assert.equal(duplicate.preset.selectable, false);
    await request({ type: 'select', targetId: original.sessionId });
    await wait(view => view.status === 'ready' && view.sessionId === original.sessionId);

    const message = completed.messages.find(row => row.role === 'user');
    await request({ type: 'manage', targetId: original.sessionId, language: 'en',
      action: { type: 'delete-message', messageId: message.id } });
    await wait(view => view.status === 'ready' && view.messages.length === 0);
    await stop();

    const reopened = await start({
      streamIdleSeconds: 60, maxOutputTokens: 4096, maxParallelToolCalls: 4, mcpToolTimeoutSeconds: 30,
      workspaceCommandTimeoutSeconds: 30, developerTools: false, defaultSessionPreset: 'chat',
    });
    assert.equal(reopened.sessionId, original.sessionId);
    assert.equal(reopened.preset.id, 'standard');
    assert.equal(reopened.preset.selectable, false);
    await assert.rejects(() => request({ type: 'selectPreset', preset: 'chat' }), /Host rejected/);

    await request({ type: 'new' });
    const blank = await wait(view => view.status === 'ready' && view.sessionId !== original.sessionId);
    assert.equal(blank.preset.id, 'chat');
    assert.equal(blank.preset.selectable, true);
    await request({ type: 'selectPreset', preset: 'standard' });
    await wait(view => view.status === 'ready' && view.preset?.id === 'standard');
  });
});

test('plan mode can be left while a response is in progress', async t => {
  await hostTest(t, async ({ start, wait, request, releaseReply }) => {
    await start();
    await request({ type: 'presetCommand', line: '/plan' });
    const planning = await wait(view => view.status === 'ready' && view.preset?.plan?.active);
    assert.equal(planning.messages.length, 0);
    await request({ type: 'send', text: 'Keep this reply in progress' });
    await wait(view => view.status === 'running' && view.steerAvailable);
    const exit = await request({ type: 'presetCommand', line: '/plan off' });
    assert.equal(exit.commandFeedback.kind, 'success');
    const next = await wait(view => !(view.preset?.plan?.pending ?? view.preset?.plan?.active));
    assert.equal(next.status, 'running');
    releaseReply();
    const settled = await wait(view => view.status === 'ready' && view.outcome === 'completed');
    assert.deepEqual(settled.preset.plan, { active: false });
    await request({ type: 'new' });
    await wait(view => view.status === 'ready' && view.sessionId !== planning.sessionId);
    await request({ type: 'select', targetId: planning.sessionId });
    const reopened = await wait(view => view.status === 'ready' && view.sessionId === planning.sessionId);
    assert.deepEqual(reopened.preset.plan, { active: false });
  }, { holdReply: true });
});

test('native schedules deliver to a background conversation and recover its reply and receipt after restart', async t => {
  await hostTest(t, async ({ start, stop, wait, request, folder }) => {
    const original = await start();
    const name = 'scheduled-input.txt';
    await writeFile(join(folder, name), 'Scheduled attachment evidence');
    const path = await realpath(join(folder, name));
    const info = await stat(path, { bigint: true });
    await request({ type: 'send', text: 'Keep this attachment for the next scheduled message', uploads: [{
      name, path, mediaType: 'application/x-local-file-reference',
      identity: { device: String(info.dev), inode: String(info.ino), birth: String(info.birthtimeNs) },
    }] });
    await wait(view => view.status === 'ready' && view.outcome === 'completed');
    const scheduled = await request({ type: 'schedule', action: { type: 'save', draft: {
      name: 'Native schedule', text: 'Read the original scheduled attachment', at: Date.now() + 60000,
      rule: { kind: 'once' }, target: 'session', sessionId: original.sessionId,
    } } });
    const id = scheduled.schedule.tasks[0].id;
    await request({ type: 'new' });
    const foreground = await wait(view => view.status === 'ready' && view.sessionId !== original.sessionId);
    await stop();
    assert.equal((await start()).sessionId, foreground.sessionId);
    const delivery = await request({ type: 'schedule', action: { type: 'run', id } });
    const [receipt] = delivery.schedule.results;
    assert.equal(receipt.sessionId, original.sessionId);
    assert.equal(receipt.trigger, 'manual');
    await wait(view => view.sessionId === foreground.sessionId && view.sessions.some(row => row.id === original.sessionId && row.unread && !row.running));
    const details = { type: 'scheduleResult', taskId: id, resultId: receipt.id };
    const result = await request(details);
    assert.equal(result.scheduleResult, 'Native schedule read the attachment');
    assert.equal(Object.hasOwn(result, 'state'), false);
    assert.equal((await request({ ...details, resultId: receipt.id + ':invalid' })).scheduleResult, undefined);
    await request({ type: 'select', targetId: original.sessionId });
    const visible = await wait(view => view.sessionId === original.sessionId && view.status === 'ready');
    assert.ok(visible.messages.some(row => row.role === 'assistant' && row.text === 'Native schedule read the attachment'));
    await request({ type: 'send', text: 'Read the later unrelated reply' });
    await wait(view => view.status === 'ready' && view.messages.at(-1)?.text === 'An unrelated follow-up');
    await request({ type: 'schedule', action: { type: 'remove', id } });
    await stop();
    const recovered = await start();
    assert.equal(recovered.sessionId, original.sessionId);
    assert.ok(recovered.messages.some(row => row.role === 'assistant' && row.text === 'Native schedule read the attachment'));
    const saved = await request({ type: 'schedule', action: { type: 'read' } });
    assert.equal(saved.schedule.results[0].sessionId, original.sessionId);
    assert.equal(saved.schedule.results[0].trigger, 'manual');
    assert.equal((await request(details)).scheduleResult, 'Native schedule read the attachment');
  });
});

test('the native scheduler can trigger the active conversation with a draft-first delivery', async t => {
  await hostTest(t, async ({ start, wait, request }) => {
    const current = await start();
    const created = await request({ type: 'schedule', action: { type: 'save', draft: {
      name: 'Automatic delivery', text: 'Reply when the native timer triggers', at: Date.now() + 1800,
      rule: { kind: 'once' }, target: 'session', sessionId: current.sessionId,
    } } });
    const settled = await wait(view => view.sessionId === current.sessionId && view.status === 'ready' &&
      view.messages.some(row => row.role === 'assistant'));
    assert.equal(settled.outcome, 'completed');
    const copy = settled.messages.find(row => row.role === 'user')?.text;
    assert.equal(copy, 'Reply when the native timer triggers');
    assert.equal(settled.sessions.find(row => row.id === current.sessionId).unread, false);
    await wait(view => view.scheduleRevision > created.state.scheduleRevision + 1);
    const saved = await request({ type: 'schedule', action: { type: 'read' } });
    assert.equal(saved.schedule.results[0].trigger, 'schedule');
  });
});

test('native goal turns display the objective in live and restored history', async t => {
  await hostTest(t, async ({ start, stop, wait, request, releaseReply }) => {
    const objective = '今天吃什么？\u2028选一道“素菜”，加上 "备选"';
    await start();
    const result = await request({ type: 'presetCommand', line: '/goal ' + objective });
    assert.equal(result.commandFeedback.kind, 'success');
    const view = await wait(state => state.goalPauseAvailable && state.messages.some(row => row.goalRound === 2));
    assert.equal(view.preset.goal.objective, objective);
    const rounds = view.messages.filter(row => row.goalRound !== undefined).slice(0, 2);
    assert.deepEqual(rounds.map(row => row.goalRound), [1, 2]);
    assert.deepEqual(rounds.map(row => row.text), [objective, objective]);
    const paused = await request({ type: 'presetCommand', line: '/goal pause' });
    assert.equal(paused.commandFeedback.kind, 'success');
    releaseReply();
    await wait(state => state.status === 'ready' && state.preset?.goal?.phase === 'paused');
    await stop();
    const restored = await start();
    assert.equal(restored.preset.goal.phase, 'paused');
    assert.deepEqual(restored.messages.filter(row => row.goalRound !== undefined).slice(0, 2), rounds);

    const example = '<goal_round>\nObjective: "示例"\nRound: 1/2\n</goal_round>';
    const sent = await request({ type: 'send', text: example });
    const manual = await wait(state => state.status === 'ready' && state.settledRunId === sent.state.runId);
    const message = manual.messages.find(row => row.id === sent.state.runId);
    assert.equal(message.text, example);
    assert.equal(message.goalRound, undefined);
  }, { holdReply: true });
});

test('a detached manual conversation can finish while another conversation is open', async t => {
  await hostTest(t, async ({ start, wait, request, releaseReply }) => {
    const current = await start();
    const sent = await request({ type: 'send', text: 'Keep this reply in progress' });
    await wait(view => view.status === 'running' && view.canSwitchSession);
    await request({ type: 'new' });
    const foreground = await wait(view => view.status === 'ready' && view.sessionId !== current.sessionId);
    await request({ type: 'select', targetId: current.sessionId });
    const reattached = await wait(view => view.sessionId === current.sessionId && view.status === 'running');
    assert.equal(reattached.runId, sent.state.runId);
    await request({ type: 'select', targetId: foreground.sessionId });
    await wait(view => view.sessionId === foreground.sessionId && view.status === 'ready');
    releaseReply();
    await wait(view => view.sessionId === foreground.sessionId &&
      view.sessions.some(row => row.id === current.sessionId && row.unread && !row.running));
    await request({ type: 'select', targetId: current.sessionId });
    const resumed = await wait(view => view.status === 'ready' && view.sessionId === current.sessionId);
    assert.equal(resumed.messages.find(row => row.role === 'assistant')?.text, 'Native schedule response');
  }, { holdReply: true });
});

test('editing a reusable schedule keeps its reserved and already used conversation', async t => {
  await hostTest(t, async ({ start, wait, request }) => {
    const foreground = await start();
    const created = await request({ type: 'schedule', action: { type: 'save', draft: {
      name: 'Reusable schedule', text: 'Keep this scheduled chat', at: Date.now() + 60000,
      rule: { kind: 'once' }, target: 'new_once',
    } } });
    const task = created.schedule.tasks[0];
    assert.ok(task.sessionId && task.sessionId !== foreground.sessionId);
    const delivery = await request({ type: 'schedule', action: { type: 'run', id: task.id } });
    assert.equal(delivery.schedule.results[0].sessionId, task.sessionId);
    await wait(state => state.sessions.some(row => row.id === task.sessionId && !row.running));
    const stored = (await request({ type: 'schedule', action: { type: 'read' } })).schedule.tasks[0];
    const updated = await request({ type: 'schedule', action: { type: 'save', draft: { ...stored, name: 'Renamed reusable schedule' } } });
    assert.equal(updated.schedule.tasks[0].sessionId, task.sessionId);
  });
});

test('the native scheduler persists a zoned cron and an RRULE for new conversations', async t => {
  await hostTest(t, async ({ start, request }) => {
    await start();
    const at = Date.now() + 48 * 60 * 60 * 1000;
    const from = new Date(at).toISOString().replace(/[-:]/gu, '').replace(/\.\d+Z$/u, 'Z');
    const rules = [
      { kind: 'cron', expression: '0 9 * * 1-5', timeZone: 'Asia/Shanghai' },
      { kind: 'rrule', expression: 'DTSTART:' + from + '\nRRULE:FREQ=DAILY' },
    ];
    for (const rule of rules) await request({ type: 'schedule', action: { type: 'save', draft: {
      name: rule.kind, text: 'Scheduled message', at, rule, target: 'new',
    } } });
    const { schedule } = await request({ type: 'schedule', action: { type: 'read' } });
    assert.equal(schedule.tasks.find(task => task.rule.kind === 'cron')?.rule.timeZone, 'Asia/Shanghai');
    assert.match(schedule.tasks.find(task => task.rule.kind === 'rrule')?.rule.expression ?? '', /FREQ=DAILY/u);
    assert.ok(schedule.tasks.every(task => task.target === 'new' && task.at > Date.now()));
  });
});

test('an unclean exit requires confirmation before the native scheduler resumes', async t => {
  await hostTest(t, async ({ start, crash, request }) => {
    const current = await start();
    await request({ type: 'schedule', action: { type: 'save', draft: {
      name: 'Review after crash', text: 'Check this task', at: Date.now() + 60000, rule: { kind: 'once' },
    } } });
    await crash();
    await start();
    const paused = await request({ type: 'schedule', action: { type: 'read' } });
    assert.equal(paused.schedule.autoEnabled, false);
    assert.equal(paused.schedule.confirmationRequired, true);
    await assert.rejects(request({ type: 'schedule', action: { type: 'run', id: paused.schedule.tasks[0].id } }));
    const resumed = await request({ type: 'schedule', action: { type: 'auto', enabled: true } });
    assert.equal(resumed.schedule.autoEnabled, true);
    assert.equal((await request({ type: 'read' })).state.sessionId, current.sessionId);
  });
});

test('the official command job survives a conversation switch and permits output and stop only by owner', async t => {
  await hostTest(t, async ({ start, wait, request, workspace }) => {
    const current = await start();
    await request({ type: 'permissionMode', mode: 'danger-full-access' });
    await request({ type: 'send', text: 'Start BACKGROUND_TEST' });
    const initial = await wait(state => state.status === 'ready' && state.jobs?.some(job => job.status === 'running'));
    const job = initial.jobs.find(row => row.status === 'running');
    assert.equal(job.sessionId, current.sessionId);
    await request({ type: 'new' });
    const foreground = await wait(state => state.status === 'ready' && state.sessionId !== current.sessionId);
    const action = { type: 'read', sessionId: current.sessionId, id: job.id, offset: 0 };
    await assert.rejects(request({ type: 'job', action: { ...action, sessionId: foreground.sessionId } }));
    let text = '';
    for (let count = 0; count < 24 && !text.includes('background-marker'); count++) {
      await delay(80);
      ({ jobOutput: { text } } = await request({ type: 'job', action }));
    }
    assert.match(text, /background-marker/u);
    await request({ type: 'job', action: { ...action, type: 'stop' } });
    await wait(state => state.jobs?.some(row => row.id === job.id && row.status === 'killed'));
    await request({ type: 'send', text: 'Present REPORT_TEST' });
    const delivered = await wait(state => state.status === 'ready' && state.messages.some(row => row.delivery?.files.length));
    const file = delivered.messages.find(row => row.toolName === 'present')?.delivery?.files[0];
    assert.equal(file?.path, join(workspace, 'report.md'));
    assert.equal(file?.label, 'Report');
  }, { jobs: true });
});

test('the native profile can turn off assistant tools while the desktop retains jobs, schedules and delivery history', async t => {
  await hostTest(t, async ({ start, stop, wait, request }) => {
    const tools = { present: 'present', jobs: 'job_list', schedule: 'schedule_list' };
    const catalog = async () => (await request({ type: 'pluginCatalog', action: { type: 'list' } })).pluginCatalog;
    const setTools = async enabled => {
      await request({ type: 'configurationBarrier', locked: true });
      for (const id of Object.keys(tools)) {
        await request({ type: 'pluginCatalog', action: { type: 'setEnabled', entryId: 'include:' + id, enabled } });
      }
      await stop();
      return start();
    };

    const original = await start();
    const rows = await catalog();
    assert.ok(!rows.some(row => row.entryId === 'include'));
    for (const [id, tool] of Object.entries(tools)) {
      assert.ok(rows.some(row => row.entryId === 'include:' + id && row.editable && row.fiberPhase === 'active' && row.meta?.title));
      assert.ok(original.registeredTools.includes(tool));
    }
    await request({ type: 'send', text: 'Present REPORT_TEST' });
    await wait(state => state.status === 'ready' && state.messages.some(row => row.delivery?.files.length));
    const { schedule } = await request({ type: 'schedule', action: { type: 'save', draft: {
      name: 'Keep this schedule', text: 'Run with assistant scheduling tools off', at: Date.now() + 3600000,
      rule: { kind: 'once' }, target: 'session', sessionId: original.sessionId,
    } } });

    const disabled = await setTools(false);
    assert.equal(disabled.sessionId, original.sessionId);
    assert.ok(disabled.messages.some(row => row.delivery?.files[0]?.label === 'Report'));
    assert.ok(Object.values(tools).every(tool => !disabled.registeredTools.includes(tool)));
    const disabledRows = await catalog();
    assert.ok(Object.keys(tools).every(id => disabledRows.some(row => row.entryId === 'include:' + id && row.editable && !row.enabled)));

    const task = (await request({ type: 'schedule', action: { type: 'read' } })).schedule.tasks[0];
    assert.equal(task.id, schedule.tasks[0].id);
    const delivery = await request({ type: 'schedule', action: { type: 'run', id: task.id } });
    const [receipt] = delivery.schedule.results;
    await wait(view => view.status === 'ready' && view.messages.at(-1)?.id !== disabled.messages.at(-1)?.id &&
      view.messages.at(-1)?.text === 'Native schedule response');
    assert.equal((await request({ type: 'scheduleResult', taskId: task.id, resultId: receipt.id })).scheduleResult,
      'Native schedule response');

    await request({ type: 'permissionMode', mode: 'danger-full-access' });
    await request({ type: 'send', text: 'Start BACKGROUND_TEST' });
    const running = await wait(view => view.status === 'ready' && view.jobs?.some(job => job.status === 'running'));
    const job = running.jobs.find(row => row.status === 'running');
    const action = { sessionId: original.sessionId, id: job.id };
    const { jobOutput } = await request({ type: 'job', action: { ...action, type: 'read', offset: 0 } });
    assert.equal(typeof jobOutput.text, 'string');
    await request({ type: 'job', action: { ...action, type: 'stop' } });
    await wait(view => view.jobs?.some(row => row.id === job.id && row.status === 'killed'));

    const enabled = await setTools(true);
    assert.ok(Object.values(tools).every(tool => enabled.registeredTools.includes(tool)));
  }, { jobs: true });
});

test('deleting a main conversation durably removes all nested delegated session files', async t => {
  await hostTest(t, async ({ start, stop, wait, request, folder }) => {
    const runtime = { streamIdleSeconds: 60, maxOutputTokens: 4096, maxParallelToolCalls: 10, mcpToolTimeoutSeconds: 30,
      workspaceCommandTimeoutSeconds: 30, developerTools: false, defaultSessionPreset: 'standard', subagentMaxDepth: 3 };
    const sessions = async () => new Set((await readdir(join(folder, 'sessions'), { recursive: true, withFileTypes: true }))
      .filter(entry => entry.isDirectory()).map(entry => entry.name));
    const original = await start(runtime);
    const before = await sessions();
    await request({ type: 'send', text: 'NESTED_SUBTASK_ROOT' });
    const finished = await wait(view => view.status === 'ready' && view.outcome === 'completed' &&
      view.subtasks?.some(row => row.status === 'completed'));
    assert.equal(finished.subtasks.length, 1);
    const descendants = [...await sessions()].filter(id => !before.has(id));
    assert.equal(descendants.length, 3);
    assert.ok(descendants.includes(finished.subtasks[0].id));

    await request({ type: 'new' });
    const retained = await wait(view => view.status === 'ready' && view.sessionId !== original.sessionId);
    await request({ type: 'manage', targetId: original.sessionId, language: 'en', action: { type: 'delete' } });
    const after = await sessions();
    assert.ok(after.has(retained.sessionId));
    assert.ok([original.sessionId, ...descendants].every(id => !after.has(id)));
    await stop();
    assert.equal((await start(runtime)).sessionId, retained.sessionId);
    assert.deepEqual(await sessions(), after);
  }, { jobs: true });
});

test('an official Agent terminal follows the session sandbox and reconnects with the same PTY after switching conversations', async t => {
  await hostTest(t, async ({ start, stop, wait, request }) => {
    const original = await start();
    assert.ok(original.registeredTools.includes('terminal_open'));
    await request({ type: 'permissionMode', mode: 'read-only' });
    const readOnly = await wait(view => view.permissionMode === 'read-only');
    assert.ok(readOnly.registeredTools.includes('terminal_open'));
    await request({ type: 'permissionMode', mode: 'workspace-write' });
    const open = async () => {
      const { state: sent } = await request({ type: 'send', text: 'Open TERMINAL_TEST' });
      const ready = await wait(view => view.approval || view.settledRunId === sent.runId);
      assert.equal(ready.approval, undefined);
      assert.equal(ready.outcome, 'completed');
      return ready;
    };
    const ready = await open();
    const [entry] = ready.agentTerminals;
    assert.equal(entry.title, 'Test terminal');
    assert.equal(entry.control, 'agent');
    const message = ready.messages.findLast(row => row.role === 'user');
    const deleteTurn = { type: 'manage', targetId: original.sessionId, language: 'en',
      action: { type: 'delete-message', messageId: message.id } };
    const archive = { type: 'manage', targetId: original.sessionId, language: 'en', action: { type: 'archive', archived: true } };
    await assert.rejects(request({ type: 'configurationBarrier', locked: true }), /Host rejected/);
    await assert.rejects(request({ type: 'permissionMode', mode: 'read-only' }), /Host rejected/);
    await assert.rejects(request(deleteTurn), /Host rejected/);
    await assert.rejects(request(archive), /Host rejected/);

    const terminal = async extra => {
      const reply = await request({ type: 'agentTerminal', action: { id: entry.id, ...extra } });
      assert.equal('state' in reply, false);
      return reply.agentTerminal;
    };
    const binding = { attachment: 'test-attachment' };
    assert.equal((await terminal({ ...binding, type: 'attach' })).type, 'accepted');
    assert.equal((await terminal({ ...binding, type: 'read' })).frame.type, 'snapshot');
    const data = process.platform === 'win32' ? "Write-Output ('terminal-' + 'takeover-evidence')\r"
      : "printf 'terminal-%s\\n' takeover-evidence\r";
    assert.equal((await terminal({ ...binding, type: 'write', data, typed: true })).type, 'accepted');
    const takeover = await wait(view => view.agentTerminals?.some(item => item.control === 'user'));
    assert.equal(takeover.agentTerminals[0].id, entry.id);
    let output = '';
    for (let frame = 0; frame < 150 && !output.includes('terminal-takeover-evidence'); frame++) {
      const result = await terminal({ ...binding, type: 'read' });
      if (result.frame?.type === 'output') output += result.frame.data;
    }
    assert.match(output, /terminal-takeover-evidence/u);

    await request({ type: 'new' });
    await wait(view => view.status === 'ready' && view.sessionId !== original.sessionId);
    assert.equal((await terminal({ ...binding, type: 'attach' })).type, 'closed');
    await assert.rejects(request(archive), /Host rejected/);
    await request({ type: 'select', targetId: original.sessionId });
    const reopened = await wait(view => view.status === 'ready' && view.sessionId === original.sessionId && view.agentTerminals?.length);
    assert.equal(reopened.agentTerminals[0].id, entry.id);
    assert.equal(reopened.agentTerminals[0].control, 'user');
    assert.equal((await terminal({ type: 'handBack', confirmed: true })).result, 'returned');
    await terminal({ type: 'close' });
    await wait(view => view.agentTerminals?.length === 0);
    await request({ type: 'configurationBarrier', locked: true });
    await request({ type: 'configurationBarrier', locked: false });
    await request(deleteTurn);
    await open();
    await stop();
    const restarted = await start();
    assert.equal(restarted.sessionId, original.sessionId);
    assert.deepEqual(restarted.agentTerminals, []);
  }, { jobs: true });
});

test('an explicit session citation reaches the model and keeps its original link in chat history', async t => {
  await hostTest(t, async ({ start, wait, request }) => {
    const source = await start();
    await request({ type: 'send', text: 'Reference context evidence' });
    await wait(state => state.status === 'ready' && state.outcome === 'completed');
    await request({ type: 'new' });
    await wait(state => state.status === 'ready' && state.sessionId !== source.sessionId);
    const uri = Buffer.from(JSON.stringify(source.sessionId)).toString('base64url');
    const mention = 'Use @[Source](dsh-session:' + uri + ')';
    await request({ type: 'send', text: mention });
    const settled = await wait(state => state.status === 'ready' && state.outcome === 'completed');
    assert.equal(settled.messages.find(row => row.role === 'user')?.text, mention);
    assert.equal(settled.messages.find(row => row.role === 'assistant')?.text, 'The model received the referenced conversation');
  });
});
