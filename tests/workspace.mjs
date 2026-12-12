import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { Context } from '@deepseek-ai/cordis';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import Projections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import * as NativeTools from '@deepseek-ai/dsh-tool-registry-native';
import Tools from '@deepseek-ai/dsh-tools';
import { build } from 'esbuild';

const repo = dirname(import.meta.dirname);
const tests = join(repo, 'build', 'tests');
mkdirSync(tests, { recursive: true });
const scratch = mkdtempDisposableSync(join(realpathSync.native(tests), 'workspace-'));
const root = join(scratch.path, 'work folder');
const ctx = new Context();
after(async () => {
  await ctx.fiber.dispose();
  scratch.remove();
});
mkdirSync(root);
const bundle = join(scratch.path, 'workspace.mjs');
await build({
  entryPoints: [join(repo, 'plugins/workspace/tool.ts')], outfile: bundle,
  platform: 'node', bundle: true, packages: 'external', format: 'esm',
});
const { workspacePlugin } = await import(pathToFileURL(bundle).href);
test('workspace access limits the actual registered tools', async () => {
  for (const access of ['read', 'edit']) {
    const host = new Context();
    try {
      await host.plugin(Jsonl, { root: join(scratch.path, access), compression: 'none' });
      await host.plugin(SessionData);
      await host.plugin(Projections);
      await host.plugin(SystemPrompt);
      await host.plugin(Tools);
      await host.plugin(NativeTools);
      await host.plugin(workspacePlugin(root, async () => false, access));
      assert.ok(host.tools.get('read_file'));
      assert.equal(!!host.tools.get('edit_file'), access === 'edit');
      assert.equal(!!host.tools.get('write_file'), access === 'edit');
      assert.ok(!host.tools.get('run_command'));
    } finally {
      await host.fiber.dispose();
    }
  }
});
await ctx.plugin(Jsonl, { root: join(scratch.path, 'sessions'), compression: 'none' });
await ctx.plugin(SessionData);
await ctx.plugin(Projections);
await ctx.plugin(SystemPrompt);
await ctx.plugin(Tools);
await ctx.plugin(NativeTools);
const approvals = [];
let allow = () => false;
await ctx.plugin(workspacePlugin(root, async (path, content, signal, kind, before) => {
  approvals.push({ path, content, kind, before });
  signal.throwIfAborted();
  return allow();
}));

async function call(name, args, signal = new globalThis.AbortController().signal) {
  const calls = [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }];
  const { results } = await ctx.tools.execute({ calls, signal });
  return results[0].result;
}

test('edit requires an exact unique match, reviews the full file and respects intervening changes', async () => {
  const path = '项目.txt';
  const target = join(root, path);
  const before = '\ufefffirst\r\nsecond\r\nfirst';
  const after = '\ufefffirst\r\n$& changed\r\nfirst';
  const edit = old_text => call('edit_file', { path, old_text, new_text: '$& changed' });
  writeFileSync(target, before);
  approvals.length = 0;
  for (const text of ['', 'missing', 'first']) assert.equal((await edit(text)).error.info.code, 'EDIT_MISMATCH');
  assert.equal(approvals.length, 0);
  allow = () => false;
  assert.equal((await edit('second')).error.info.code, 'WORKSPACE_DECLINED');
  assert.equal(readFileSync(target, 'utf8'), before);
  assert.deepEqual(approvals, [{ kind: 'edit', path, before, content: after }]);
  allow = () => {
    writeFileSync(target, 'different content');
    return true;
  };
  assert.equal((await edit('second')).error.info.code, 'WORKSPACE_CHANGED');
  assert.equal(readFileSync(target, 'utf8'), 'different content');
  writeFileSync(target, before);
  allow = () => true;
  assert.equal((await edit('second')).isError, false);
  assert.equal(readFileSync(target, 'utf8'), after);
});

const windows = process.platform === 'win32';
test('commands require approval for each invocation and use a clean environment and the approved directory', async () => {
  const path = 'sub';
  mkdirSync(join(root, path));
  writeFileSync(join(root, path, 'marker'), '');
  const command = windows
    ? "if (Test-Path marker) { [Console]::Write('here') }; if ($env:HARNESS_WORKSPACE_TEST) { [Console]::Write('leaked') }"
    : 'test -e marker && printf here; if test -n "$HARNESS_WORKSPACE_TEST"; then printf leaked; fi';
  const previous = process.env.HARNESS_WORKSPACE_TEST;
  process.env.HARNESS_WORKSPACE_TEST = 'private';
  try {
    approvals.length = 0;
    allow = () => false;
    for (const dir of ['..', '/tmp', '.git']) assert.ok((await call('run_command', { path: dir, command })).isError);
    assert.equal(approvals.length, 0);
    assert.equal((await call('run_command', { path, command })).error.info.code, 'WORKSPACE_DECLINED');
    assert.deepEqual(approvals, [{ path, content: command, kind: 'command', before: undefined }]);
    allow = () => true;
    const result = await call('run_command', { path, command });
    assert.equal(result.value, 'Exit 0\nhere');
    assert.equal(approvals.length, 2);
    assert.equal((await call('run_command', { command: 'exit 7' })).error.info.code, 'COMMAND_EXIT');
    if (windows && Intl.DateTimeFormat().resolvedOptions().locale === 'zh-CN') {
      const chinese = await call('run_command', { command: "Write-Output '中文'" });
      assert.equal(chinese.value.trim(), 'Exit 0\n中文');
    }
  } finally {
    if (previous === undefined) delete process.env.HARNESS_WORKSPACE_TEST;
    else process.env.HARNESS_WORKSPACE_TEST = previous;
  }
});

test('commands stop on the output limit or cancellation after launch', async () => {
  allow = () => true;
  const command = windows ? "[Console]::Write('x' * 20000)" : "printf '%20000s' x";
  assert.equal((await call('run_command', { command })).error.info.code, 'COMMAND_OUTPUT_LIMIT');
  const controller = new globalThis.AbortController();
  const slow = windows ? 'Set-Content running ok; Start-Sleep -Seconds 60' : 'echo ok > running; sleep 60';
  const pending = call('run_command', { command: slow }, controller.signal);
  try {
    const start = Date.now();
    while (!existsSync(join(root, 'running')) && Date.now() - start < 8000) await delay(25);
    assert.ok(existsSync(join(root, 'running')));
  } finally {
    controller.abort();
  }
  assert.equal((await pending).error.info.code, 'ABORTED');
});

test('the command deadline stops a real process without retrying', async t => {
  approvals.length = 0;
  allow = () => true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const command = windows ? 'Start-Sleep -Seconds 60' : 'sleep 60';
  const pending = call('run_command', { command });
  await nextTurn();
  t.mock.timers.tick(30_000);
  assert.equal((await pending).error.info.code, 'COMMAND_TIMEOUT');
  assert.equal(approvals.length, 1);
});
