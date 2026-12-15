import assert from 'node:assert/strict';
import {
  existsSync, lstatSync, mkdirSync, mkdtempDisposableSync, readdirSync, renameSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const repo = resolve(import.meta.dirname, '../..');
const output = await build({
  stdin: {
    contents: "export { WorkspaceTreeOperations } from './src/main/ipc/app/file-tree.ts'; export { WindowsFileClipboard } from './src/main/core/filesystem/windows-file-clipboard.ts';",
    resolveDir: repo,
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
  plugins: [{
    name: 'tree-clipboard-fixture',
    setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const clipboard = {};', loader: 'js' }));
    },
  }],
});
const { WorkspaceTreeOperations, WindowsFileClipboard } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));

function fixture(t) {
  const parent = join(repo, 'build', 'tests');
  mkdirSync(parent, { recursive: true });
  const folder = mkdtempDisposableSync(join(parent, 'tree-operations-'));
  t.after(() => folder.remove());
  const workspace = join(folder.path, '工作目录');
  mkdirSync(workspace);
  const scope = { root: { path: workspace, key: 'connection-id', identity: lstatSync(workspace, { bigint: true }) },
    session: 'session-a', current: () => true };
  return { parent: folder.path, workspace, scope };
}

test('tree mutations preserve the authorized root, session and final item identity', async t => {
  const { workspace, scope } = fixture(t);
  const backend = { rename: (source, name) => renameSync(source, join(dirname(source), name)) };
  const operations = new WorkspaceTreeOperations(() => true, backend);
  mkdirSync(join(workspace, '原始 文件夹'));
  const rename = { kind: 'rename', path: '原始 文件夹', name: '新 文件夹' };
  const prepared = await operations.prepare(scope, rename);
  assert.deepEqual(prepared.value.affected, ['原始 文件夹']);
  const differentSession = { ...scope, session: 'session-b' };
  assert.deepEqual(await operations.apply(differentSession, rename, prepared.value.revision, () => '0'),
    { ok: false, error: 'changed' });
  assert.equal(existsSync(join(workspace, rename.path)), true);
  assert.deepEqual(await operations.apply(scope, rename, prepared.value.revision, () => '0'),
    { ok: true, value: { path: '新 文件夹', removed: ['原始 文件夹'] } });
  const nested = { kind: 'create-directory', path: '新 文件夹', name: '下级' };
  const create = await operations.prepare(scope, nested);
  assert.deepEqual(await operations.apply(scope, nested, create.value.revision, () => '0'),
    { ok: true, value: { path: '新 文件夹/下级', removed: [] } });
  assert.equal(existsSync(join(workspace, '新 文件夹', '下级')), true);
  await assert.rejects(operations.prepare(scope, { kind: 'create-directory', path: '..', name: 'outside' }));
  await assert.rejects(operations.prepare(scope, { kind: 'trash', path: '' }));
});

test('native paste admits the prepared file-drop sources and refuses replaced sources or a linked destination', async t => {
  const { parent, workspace, scope } = fixture(t);
  const original = join(parent, '输入');
  const target = join(workspace, '目标');
  mkdirSync(original);
  mkdirSync(target);
  const stale = join(parent, '已移动');
  let copies = 0;
  const snapshot = { mode: 'copy', paths: [original, stale], revision: '14' };
  const backend = {
    read: async () => snapshot,
    paste: async (seen, folder, _owner, identity, sources) => {
      copies++;
      assert.equal(folder, target);
      assert.equal(seen, snapshot);
      assert.equal(identity.ino, lstatSync(target, { bigint: true }).ino.toString());
      assert.equal(sources[0].ino, lstatSync(original, { bigint: true }).ino.toString());
      assert.equal(sources[1], null);
      return { clipboard: snapshot, cancelled: false };
    },
  };
  const operations = new WorkspaceTreeOperations(() => true, backend);
  const paste = { kind: 'paste', path: '目标' };
  const outdated = await operations.prepare(scope, paste);
  renameSync(original, original + '之前');
  mkdirSync(original);
  assert.deepEqual(await operations.apply(scope, paste, outdated.value.revision, () => '0'), { ok: false, error: 'changed' });
  assert.equal(copies, 0);
  const prepared = await operations.prepare(scope, paste);
  assert.deepEqual(await operations.apply(scope, paste, prepared.value.revision, () => '0'),
    { ok: true, value: { removed: [], cancelled: false } });
  assert.equal(copies, 1);
  symlinkSync(join(parent, '输入之前'), join(target, '输入'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(operations.prepare(scope, paste));
  assert.equal(copies, 1);
});

test('the Windows backend renames a directory and refuses a stale source identity', { skip: process.platform !== 'win32' }, async t => {
  const { workspace } = fixture(t);
  const original = join(workspace, '中文 Folder');
  mkdirSync(original);
  writeFileSync(join(original, '保留.txt'), 'fixture');
  const stamp = path => lstatSync(path, { bigint: true });
  const parent = stamp(workspace);
  const source = stamp(original);
  const identity = { dev: source.dev.toString(), ino: source.ino.toString(),
    parentDev: parent.dev.toString(), parentIno: parent.ino.toString() };
  const clipboard = new WindowsFileClipboard();
  await assert.rejects(clipboard.rename(original, '拒绝', { ...identity, ino: '0' }));
  assert.deepEqual(readdirSync(workspace), ['中文 Folder']);
  await clipboard.rename(original, '中文 folder', identity);
  assert.deepEqual(readdirSync(workspace), ['中文 folder']);
  assert.equal(existsSync(join(workspace, '中文 folder', '保留.txt')), true);
});
