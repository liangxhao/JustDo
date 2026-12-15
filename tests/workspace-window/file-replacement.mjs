import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { build } from 'esbuild';

const repo = resolve(import.meta.dirname, '../..');
const output = await build({
  stdin: {
    contents: "export * from './src/main/storage/replace-file.ts'; export {replaceFileSync} from './src/node/storage/replacement.ts';",
    resolveDir: repo,
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
});
const { writeDocument, withJsonFile, flushFileWrites, replaceFileSync } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));

function fixture(t) {
  const root = join(repo, 'build', 'tests');
  mkdirSync(root, { recursive: true });
  const scratch = mkdtempDisposableSync(join(root, 'file-replacement-'));
  t.after(() => scratch.remove());
  const file = join(scratch.path, '本机 data.json');
  writeFileSync(file, 'previous');
  return file;
}

test('same-file changes observe previous commits, survive a rejected update and drain on shutdown', async t => {
  const file = fixture(t);
  let state = [];
  function append(value, path = file) {
    return withJsonFile(path, async save => {
      const next = [...state, value];
      if (value === 1) await delay(30);
      await save(next);
      state = next;
    });
  }
  const first = append(1);
  const invalid = assert.rejects(writeDocument(file, 'invalid', () => false), /context changed/);
  const second = append(2, process.platform === 'win32' ? file.toUpperCase() : file);
  await flushFileWrites();
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), [1, 2]);
  await Promise.all([first, invalid, second]);
});

// Hold a real Windows handle without FILE_SHARE_DELETE. The helper touches only
// this test's private file and releases it independently of the Node event loop.
async function locked(file, run) {
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    '$stream = [IO.File]::Open($env:LOCK_TEST_FILE, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)',
    "try { [Console]::WriteLine('locked'); [Threading.Thread]::Sleep(350) } finally { $stream.Dispose() }",
  ].join('\n')], {
    env: { ...process.env, LOCK_TEST_FILE: file }, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'close');
  try {
    const [ready] = await Promise.race([once(child.stdout, 'data'), exit]);
    assert.equal(String(ready).trim(), 'locked');
    await run();
  } finally {
    const [code] = await exit;
    assert.equal(code, 0);
  }
}

test('Windows temporarily locked destinations recover in Main and Host', { skip: process.platform !== 'win32' }, async t => {
  const file = fixture(t);
  await locked(file, () => writeDocument(file, 'main'));
  assert.equal(readFileSync(file, 'utf8'), 'main');
  const pending = file + '.tmp';
  writeFileSync(pending, 'host');
  await locked(file, () => replaceFileSync(pending, file));
  assert.equal(readFileSync(file, 'utf8'), 'host');
});

test('an export invalidated during Windows backoff preserves the original', { skip: process.platform !== 'win32' }, async t => {
  const file = fixture(t);
  await locked(file, async () => {
    let current = true;
    const write = writeDocument(file, 'stale', () => current);
    const rejected = assert.rejects(write, /context changed/);
    await delay(50);
    current = false;
    await rejected;
  });
  assert.equal(readFileSync(file, 'utf8'), 'previous');
  assert.equal(readdirSync(dirname(file)).length, 1);
});
