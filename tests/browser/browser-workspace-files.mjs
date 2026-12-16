import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync,
  realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const repo = resolve(import.meta.dirname, '../..');
const output = await build({
  stdin: {
    contents: "export * from './src/main/browser/agent/browser-workspace-files.ts'",
    resolveDir: repo,
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
});
const { createBrowserWorkspaceFiles } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));

function fixture(t) {
  const base = join(repo, 'build', 'tests');
  mkdirSync(base, { recursive: true });
  const scratch = mkdtempDisposableSync(join(base, 'browser-file-authority-'));
  t.after(() => scratch.remove());
  const workspace = join(realpathSync.native(scratch.path), 'workspace');
  mkdirSync(workspace);
  let active = true;
  const context = { workspace, current: () => active, canWrite: true };
  const files = createBrowserWorkspaceFiles(context);
  return { files, context, workspace, revoke: () => { active = false; } };
}

test('browser artifact approval does not create files and completed data publishes exactly once', t => {
  const { files, workspace } = fixture(t);
  const approval = files.prepareOutput(undefined, 'report.pdf');
  assert.equal(approval.path, '.agent-tasks/browser-artifacts/report.pdf');
  assert.deepEqual(readdirSync(workspace), []);

  const stage = approval.stage();
  const target = join(workspace, approval.path);
  assert.equal(existsSync(target), false);
  assert.equal(existsSync(stage.file), false);
  writeFileSync(stage.file, 'actual PDF');
  writeFileSync(stage.file + '.crdownload', 'unfinished companion');
  assert.equal(existsSync(target), false);

  stage.publish();
  assert.equal(readFileSync(target, 'utf8'), 'actual PDF');
  assert.throws(() => stage.publish(), { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
  stage.dispose();
  stage.dispose();
  assert.deepEqual(readdirSync(join(workspace, '.agent-tasks/browser-artifacts')), ['report.pdf']);
});

test('browser artifacts preserve a later-created destination and discard cancelled staging', t => {
  const { files, workspace, revoke } = fixture(t);
  const approval = files.prepareOutput('reports\\data.csv', 'unused');
  assert.equal(approval.path, 'reports/data.csv');
  const stage = approval.stage();
  const target = join(workspace, approval.path);
  writeFileSync(stage.file, 'browser bytes');
  assert.equal(existsSync(join(workspace, 'reports')), false);
  mkdirSync(join(workspace, 'reports'));
  writeFileSync(target, 'another action');
  assert.throws(() => stage.publish(), { code: 'BROWSER_FILE_EXISTS' });
  stage.dispose();
  assert.equal(readFileSync(target, 'utf8'), 'another action');

  const later = files.prepareOutput('reports/later.csv', 'unused');
  const pending = later.stage();
  writeFileSync(pending.file + '.crdownload', 'partial');
  revoke();
  assert.throws(() => pending.publish(), { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
  assert.throws(() => later.stage(), { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
  pending.dispose();
  assert.deepEqual(readdirSync(join(workspace, 'reports')), ['data.csv']);
});

test('browser workspace leases reject traversal, link parents, and replaced approved files', t => {
  const { context, files, workspace } = fixture(t);
  const outside = join(workspace, '..', 'other');
  mkdirSync(outside);
  writeFileSync(join(outside, 'outside.txt'), 'outside');
  symlinkSync(outside, join(workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');

  assert.throws(() => files.prepareOutput('../other/file.txt', 'unused'), { code: 'BROWSER_FILE_BAD_PATH' });
  assert.throws(() => files.prepareOutput('C:\\outside.txt', 'unused'), { code: 'BROWSER_FILE_BAD_PATH' });
  assert.throws(() => files.prepareOutput('linked/file.txt', 'unused'), { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
  assert.throws(() => files.prepareInputs(['linked/outside.txt']), { code: 'BROWSER_FILE_CONTEXT_CHANGED' });

  mkdirSync(join(workspace, 'input'));
  const source = join(workspace, 'input', '中文.csv');
  writeFileSync(source, 'first version');
  const input = files.prepareInputs(['input\\中文.csv']);
  assert.deepEqual(input.paths, ['input/中文.csv']);
  assert.deepEqual(input.resolve(), [source]);
  const readOnly = createBrowserWorkspaceFiles({ ...context, canWrite: false });
  assert.deepEqual(readOnly.prepareInputs(['input/中文.csv']).resolve(), [source]);
  assert.throws(() => readOnly.prepareOutput('blocked.pdf', 'unused'), { code: 'BROWSER_FILE_READ_ONLY' });
  writeFileSync(source, 'replacement version');
  assert.throws(() => input.resolve(), { code: 'BROWSER_FILE_CONTEXT_CHANGED' });

  const output = files.prepareOutput('input/result.pdf', 'unused');
  renameSync(join(workspace, 'input'), join(workspace, 'renamed'));
  mkdirSync(join(workspace, 'input'));
  assert.throws(() => output.stage(), { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
  assert.equal(existsSync(join(workspace, 'input/result.pdf')), false);
});
