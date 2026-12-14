import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const output = await build({
  stdin: {
    contents: `
      export * from './plugins/extensions/computer/actions.ts';
      export * from './src/main/computer-executor.ts';
      export * from './src/main/computer-win32.ts';
      export * from './src/main/device-jobs.ts';
    `,
    resolveDir: dirname(import.meta.dirname),
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
});
const { parseComputerAction, createComputerExecutor, windowDriver, windowCommand, deviceJobs } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));
const { AbortController } = globalThis;
const { signal } = new AbortController();
const screenshot = { action: 'screenshot' };
const click = { action: 'click', x: 0, y: 0 };
const target = { token: 'window-1', label: 'Editor (1) 一', width: 1, height: 1 };
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('computer actions accept a single bounded gesture and literal Unicode text', () => {
  const scroll = { action: 'scroll', x: 0, y: 1599, direction: 'up' };
  assert.deepEqual(parseComputerAction(scroll), { ...scroll, steps: 3 });
  for (const action of [click, { action: 'press', key: 'ArrowLeft' }, { action: 'type', text: '表格😀 $() ^{A}' }]) {
    assert.deepEqual(parseComputerAction(action), action);
  }
  for (const input of [
    null, [click], { action: 'shell' }, { ...screenshot, text: 'extra' }, { ...click, x: -1 },
    { ...click, y: 1600 }, { ...click, x: 0.5 }, { ...click, expected: 'other' }, { ...scroll, steps: 11 },
    { ...scroll, direction: 'left' }, { action: 'press', key: 'Alt+Tab' },
    ...['', 'a'.repeat(501), 'ab\ncd', '\u001b', '\ud800', '\u202etest'].map(text => ({ action: 'type', text })),
  ]) assert.throws(() => parseComputerAction(input), /Invalid computer action/);
});

test('only a matching screenshot unlocks input within its bounds, never a second screenshot', async () => {
  const seen = [];
  const computer = createComputerExecutor(async input => {
    seen.push(input);
    return { ...target, image };
  });
  await assert.rejects(computer.execute(screenshot, signal));
  await computer.prepare(signal);
  await assert.rejects(computer.execute(click, signal));
  assert.deepEqual(seen, [{ action: 'prepare' }]);
  assert.equal(await computer.prepare(signal), target.label);
  assert.equal(computer.target(), undefined);
  assert.equal((await computer.execute(screenshot, signal)).image, image);
  assert.equal(computer.target(), target.label);
  assert.equal((await computer.execute(click, signal)).image, undefined);
  assert.deepEqual(seen.at(-1), { ...click, expected: target.token });
  await assert.rejects(computer.execute(screenshot, signal));
  await computer.prepare(signal);
  await computer.execute(screenshot, signal);
  await assert.rejects(computer.execute({ ...click, x: 1 }, signal));
  assert.equal(seen.filter(input => input.action === 'click').length, 1);
  assert.equal(computer.target(), undefined);
});

test('mismatched identity, screenshot size or failure invalidates the target without retrying', async () => {
  for (const change of [{ token: 'window-2' }, { label: 'different' }, { width: 2 }, { image: '' }]) {
    let count = 0;
    const computer = createComputerExecutor(async input => {
      assert.equal(++count <= 2, true);
      if (input.action === 'prepare') return target;
      assert.equal(input.expected, target.token);
      return { ...target, image, ...change };
    });
    await computer.prepare(signal);
    await assert.rejects(computer.execute(screenshot, signal));
    await assert.rejects(computer.execute(click, signal));
    assert.equal(count, 2);
    assert.equal(computer.target(), undefined);
  }
});

test('aborting or resetting a pending capture discards late pixels and prevents overlapping operations', async () => {
  for (const stop of ['abort', 'reset']) {
    const controller = new AbortController();
    let finish, running;
    const computer = createComputerExecutor(async (input, live) => {
      if (input.action === 'prepare') return target;
      running = live;
      return new Promise(resolve => { finish = () => resolve({ ...target, image }); });
    });
    await computer.prepare(signal);
    const pending = computer.execute(screenshot, controller.signal);
    await assert.rejects(computer.prepare(signal));
    if (stop === 'abort') controller.abort();
    else computer.reset();
    assert.ok(running.aborted);
    finish();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(computer.target(), undefined);
  }
});

test('a device ticket requires the matching run and approval, expires on stop and cannot be replayed', async () => {
  const replies = [], calls = [];
  const child = { connected: true, send: reply => replies.push(reply) };
  const manager = deviceJobs({ cancel() {} }, {
    async prepare() { return { id: 'ticket', path: target.label, content: JSON.stringify(screenshot) }; },
    async execute(id) { calls.push(id); return { text: 'Approved', image }; },
    reset() {}, cancel() {},
  }, { reset() {} });
  const owner = { runId: 'current', sessionId: 'one', kind: 'computer' };
  const session = { ...owner, status: 'running' };
  const prepare = async (edits = {}) => {
    manager.sync(child, session);
    await manager.handle(child, { ...owner, deviceJob: 'first', step: 'prepare', input: screenshot });
    const approval = { ...replies.at(-1).proposal, kind: 'computer', ...edits };
    manager.sync(child, { ...session, approval });
  };
  const execute = () => manager.handle(child, { ...owner, deviceJob: 'next', step: 'execute', ticket: 'ticket' });
  await prepare();
  manager.decide('previous', 'ticket', true);
  await execute();
  manager.decide('current', 'ticket', false);
  await execute();
  for (const changed of [{ content: JSON.stringify(click) }, { path: 'Another application' }]) {
    await prepare(changed);
    manager.decide('current', 'ticket', true);
    await execute();
  }
  await prepare();
  manager.decide('current', 'ticket', true);
  manager.stop('current');
  await execute();
  assert.deepEqual(calls, []);
  await prepare();
  manager.decide('current', 'ticket', true);
  await execute();
  assert.equal(replies.at(-1).result.image, image);
  await execute();
  assert.equal(replies.at(-1).result, undefined);
  assert.deepEqual(calls, ['ticket']);
});

test('Windows compiles the offline driver and passes UTF-8 data without invoking desktop APIs',
  { skip: process.platform !== 'win32' }, () => {
    // Keep only the compiler and payload reader. No driver method is called.
    const marker = windowCommand.indexOf('$result =');
    assert.ok(marker > 0);
    const command = windowCommand.slice(0, marker) + `
      $target = [WindowDriver+Target]::new()
      $target.label = $r.text
      [Console]::WriteLine(($target | ConvertTo-Json -Compress))
    `;
    const payload = { text: '编辑器 🐾 \'" $()' };
    const stdout = execFileSync(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
        input: [windowDriver, JSON.stringify(payload)].map(text => Buffer.from(text).toString('base64') + '\n').join(''),
        windowsHide: true, encoding: 'utf8', timeout: 12000,
      });
    assert.equal(JSON.parse(stdout).label, payload.text);
  });
