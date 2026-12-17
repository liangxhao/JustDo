import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { Context } from '@deepseek-ai/cordis';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import Projections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import * as NativeTools from '@deepseek-ai/dsh-tool-registry-native';
import Tools from '@deepseek-ai/dsh-tools';
import { build } from 'esbuild';

const repo = resolve(import.meta.dirname, '../..');
const bundle = await build({
  stdin: { contents: ['execution/workspace', 'execution/workspace-shell', 'session/turn-changes']
    .map(path => `export * from './src/host/${path}.ts';`).join('\n'), resolveDir: repo },
  bundle: true, packages: 'external', write: false, format: 'esm', platform: 'node',
});
const url = new URL('?workspace', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: bundle.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { HostSubprocess, mountWorkspace, mountWorkspaceReview, workspaceCommandTool } = await import(url);
hook.deregister();

async function fixture(t, approve, timeoutMs, outputBytes, sessionApprovals) {
  const testRoot = join(repo, 'build/tests');
  await mkdir(testRoot, { recursive: true });
  const directory = await mkdtemp(join(testRoot, 'native-workspace-'));
  const folder = join(directory, 'workspace 目录');
  await mkdir(folder);
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  await ctx.plugin(SessionData);
  await ctx.plugin(Projections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  await ctx.plugin(NativeTools);
  await ctx.plugin(HostSubprocess);
  await ctx.plugin({
    name: 'workspace-fixture',
    inject: ['tools'],
    async apply(scope) {
      const workspace = await mountWorkspace(scope, folder, 'command', false, approve, false, timeoutMs, outputBytes, sessionApprovals);
      scope.on('tools/execute', workspace.execute, { global: true });
    },
  });
  async function call(name, args) {
    const outcome = await ctx.tools.execute({ signal: globalThis.AbortSignal.timeout(5000),
      calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }],
    });
    return outcome.results[0].result;
  }
  return { directory, folder, call };
}

test('the official recorder reviews shell changes in a linked Git worktree without touching either index', async t => {
  if (spawnSync('git', ['--version'], { windowsHide: true }).error?.code === 'ENOENT') return t.skip('Git is unavailable');
  const directory = await mkdtemp(join(resolve(tmpdir()), 'workspace-review-'));
  const source = join(directory, 'source');
  const worktree = join(directory, 'linked checkout');
  const file = 'project.txt';
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, encoding: 'utf8', windowsHide: true }).trim();
  await mkdir(source);
  git(source, 'init', '-q');
  await writeFile(join(source, file), 'original\n');
  git(source, 'add', '--', file);
  git(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@testing.invalid', 'commit', '-qm', 'fixture');
  git(source, 'worktree', 'add', '-qb', 'fixture-worktree', worktree);
  const indexes = [source, worktree].map(path => resolve(path, git(path, 'rev-parse', '--git-path', 'index')));
  const originalIndexes = await Promise.all(indexes.map(path => readFile(path)));

  // Simulate the native lifecycle of an approved shell tool, whose filesystem
  // writes do not pass through the official file tools' intent listeners.
  ctx.provide('fs', { processPath() { throw new Error('No file tool runs in this fixture'); } });
  const changes = await mountWorkspaceReview(ctx);
  const events = [];
  const session = { id: 'worktree-review', header: { cwd: worktree }, append(type, data) {
    const event = { type, seq: events.length, data };
    events.push(event);
    ctx.emit('session/event', session, event);
    return event;
  } };
  const agent = { session };
  session.append('turn/start', { turn: 1 });
  await ctx.waterfall('tools/pre-execute', { agent }, () => writeFile(join(worktree, file), 'updated\n'));
  session.append('tool/result', { turn: 1 });
  await ctx.parallel('agent/turn-stopping', { agent, turn: 1 });

  const record = events.find(event => event.type === 'workspace/changes');
  assert.ok(changes.summary(session.id, record.seq).snapshot);
  assert.deepEqual(changes.summary(session.id, record.seq).files.map(entry => entry.path), [file]);
  const diff = await changes.diff(session.id, record.seq, 0, globalThis.AbortSignal.timeout(10_000));
  assert.equal(diff.kind, 'text');
  assert.deepEqual(diff.hunks[0].lines, ['-original', '+updated']);
  assert.deepEqual(await Promise.all(indexes.map(path => readFile(path))), originalIndexes);
});

test('a native foreground command fingerprint changes with timeout and ambient environment', async t => {
  const fingerprints = [];
  let changeDuringApproval = false;
  const { call } = await fixture(t, async (_path, _content, _signal, kind, _before, _replace, _background, fingerprint) => {
    assert.equal(kind, 'command');
    assert.match(fingerprint, /^[a-f0-9]{64}$/u);
    fingerprints.push(fingerprint);
    if (changeDuringApproval) process.env.WORKSPACE_APPROVAL_FIXTURE_ENV = 'different during review';
    return true;
  }, undefined, undefined, () => true);
  const command = process.platform === 'win32' ? "Write-Output 'approval-fixture'" : "printf 'approval-fixture'";
  const run = async (timeoutMs = 2000) => {
    const outcome = await call(workspaceCommandTool, { command, description: 'Print the fixture marker', timeoutMs });
    assert.equal(outcome.isError, false, JSON.stringify(outcome));
    assert.match(JSON.stringify(outcome.content), /approval-fixture/u);
  };
  const saved = process.env.WORKSPACE_APPROVAL_FIXTURE_ENV;
  try {
    await run();
    await run();
    await run(2500);
    process.env.WORKSPACE_APPROVAL_FIXTURE_ENV = (saved ?? '') + ' changed';
    await run();
    changeDuringApproval = true;
    const changed = await call(workspaceCommandTool, { command, description: 'Print the fixture marker', timeoutMs: 2000 });
    assert.equal(changed.isError, true);
    assert.match(JSON.stringify(changed.content), /plan changed during approval/u);
  } finally {
    if (saved === undefined) delete process.env.WORKSPACE_APPROVAL_FIXTURE_ENV;
    else process.env.WORKSPACE_APPROVAL_FIXTURE_ENV = saved;
  }
  assert.equal(fingerprints[0], fingerprints[1]);
  assert.notEqual(fingerprints[0], fingerprints[2]);
  assert.notEqual(fingerprints[0], fingerprints[3]);
});

test('native write applies only to the file version shown in the approval', async t => {
  const { folder, call } = await fixture(t, async (path, after, _signal, kind, before) => {
    assert.deepEqual({ path, after, kind, before }, { path: 'report.txt', after: 'model', kind: 'edit', before: 'reviewed' });
    await writeFile(join(folder, path), 'new user changes');
    return true;
  });
  const file = join(folder, 'report.txt');
  await writeFile(file, 'reviewed');
  const result = await call('write', { file_path: 'report.txt', content: 'model' });
  assert.equal(result.error?.info.code, 'FS_STALE_VERSION', JSON.stringify(result));
  assert.equal(await readFile(file, 'utf8'), 'new user changes');
});

test('native file, search and patch calls stay within the selected directory', async t => {
  const { directory, folder, call } = await fixture(t, async () => true);
  const outside = join(directory, 'outside.txt');
  const inside = join(folder, 'inside.txt');
  await writeFile(inside, 'term within workspace');
  await writeFile(join(folder, 'credentials.txt'), 'term credential sentinel');
  await writeFile(outside, 'term outside workspace');
  await symlink(directory, join(folder, 'external'), process.platform === 'win32' ? 'junction' : 'dir');

  const read = await call('read', { file_path: 'external/outside.txt' });
  assert.equal(read.error?.info.code, 'WORKSPACE_PATH_DENIED', JSON.stringify(read));
  const search = await call('grep', { pattern: 'term', path: outside });
  assert.equal(search.error?.info.code, 'WORKSPACE_PATH_DENIED', JSON.stringify(search));
  const matches = JSON.stringify(await call('grep', { pattern: 'term', path: folder }));
  assert.match(matches, /term within workspace/);
  assert.doesNotMatch(matches, /credential sentinel|term outside workspace/);
  assert.doesNotMatch(JSON.stringify(await call('glob', { pattern: '*.txt', path: folder })), /credentials\.txt/);
  const input = '*** Begin Patch\n*** Add File: staged.txt\n+staged\n*** Add File: ../outside-change.txt\n+blocked\n*** End Patch';
  assert.equal((await call('apply_patch', { input })).isError, true);
  await assert.rejects(readFile(join(folder, 'staged.txt')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(directory, 'outside-change.txt')), { code: 'ENOENT' });
});

test('a patch leaves a file alone when it changed during approval', async t => {
  const { folder, call } = await fixture(t, async (_path, _content, _signal, kind) => {
    assert.equal(kind, 'patch');
    await writeFile(join(folder, 'reviewed.txt'), 'updated after approval opened');
    return true;
  });
  const path = join(folder, 'reviewed.txt');
  await writeFile(path, 'original');
  await call('apply_patch', { input: '*** Begin Patch\n*** Delete File: reviewed.txt\n*** End Patch' });
  assert.equal(await readFile(path, 'utf8'), 'updated after approval opened');
});

test('a patch cannot create a file in a replaced destination directory', async t => {
  const { folder, call } = await fixture(t, async () => {
    await rename(join(folder, 'destination'), join(folder, 'former'));
    await mkdir(join(folder, 'destination'));
    return true;
  });
  await mkdir(join(folder, 'destination'));
  await call('apply_patch', { input: '*** Begin Patch\n*** Add File: destination/new.txt\n+new\n*** End Patch' });
  await assert.rejects(readFile(join(folder, 'destination/new.txt')), { code: 'ENOENT' });
});

test('native commands do not inherit application configuration', async t => {
  const { folder, call } = await fixture(t, async () => true);
  const variable = 'HARNESS_WORKSPACE_TEST_CONFIG';
  process.env[variable] = 'private-host-setting';
  t.after(() => { delete process.env[variable]; });
  const command = workspaceCommandTool === 'pwsh'
    ? `if (Test-Path env:${variable}) { exit 1 }; Write-Output 'ready'`
    : `test -z "$${variable}" && printf ready`;
  const result = await call(workspaceCommandTool, { description: 'Check command environment', command, workdir: folder });
  assert.equal(result.value?.exitCode, 0);
  assert.equal(result.value?.stdout?.text.trim(), 'ready');
});

test('the desktop command time limit caps a longer native shell request', async t => {
  const { call } = await fixture(t, async () => true, 1000);
  const command = workspaceCommandTool === 'pwsh' ? 'Start-Sleep -Seconds 4' : 'sleep 4';
  const result = await call(workspaceCommandTool, { description: 'Check elapsed time limit', command, timeoutMs: 12000 });
  assert.equal(result.value?.timedOut, true);
  assert.equal(result.value?.timeoutMs, 1000);
});

test('the configured output limit applies independently to each native command stream', async t => {
  const outputLimit = 1024;
  const { call } = await fixture(t, async () => true, undefined, outputLimit);
  const command = workspaceCommandTool === 'pwsh'
    ? "[Console]::Out.Write('x' * 2048); [Console]::Error.Write('y' * 2048)"
    : "printf '%2048s' '' | tr ' ' x; printf '%2048s' '' | tr ' ' y >&2";
  const { value } = await call(workspaceCommandTool, { description: 'Check stream output limits', command });
  assert.equal(value.exitCode, 0);
  assert.equal(value.stdout.text, 'x'.repeat(outputLimit));
  assert.equal(value.stderr.text, 'y'.repeat(outputLimit));
  assert.equal(value.stdout.truncated, true);
  assert.equal(value.stderr.truncated, true);
});
