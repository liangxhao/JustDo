import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, utimes } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';

import { Context } from '@deepseek-ai/cordis';
import { LocalAttachmentStore } from '@deepseek-ai/dsh-attachment-local';
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl';

const reader = resolve('dist/official-sessions.mjs');
const id = 'session-21875824-56dd-4010-81a7-a4d3337c2ec8';
const otherId = 'session-c7a625d6-f996-4327-8224-fdd3fe2be8be';
const messageId = '31e7ea64-da62-42ea-b976-d83f09d5b30b';
const original = 'Native user prompt';
const note = 'Native UTF-8 附件\n';
const portable = 'DeepDesk encoded file\n';
const imageData = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

async function fixture(t) {
  const builds = resolve('build/tests');
  await mkdir(builds, { recursive: true });
  const root = await realpath(builds);
  const directory = await mkdtemp(join(root, 'native-profile-'));
  t.after(async () => {
    const target = await realpath(directory);
    const within = relative(root, target);
    assert.ok(within && !isAbsolute(within) && !within.startsWith('..' + sep) && within !== '..');
    for (const file of await readdir(target, { recursive: true, withFileTypes: true }))
      if (file.isFile()) await chmod(join(file.parentPath, file.name), 0o600);
    await rm(target, { recursive: true, force: true, maxRetries: 6 });
  });
  return directory;
}

async function save(home, encoding, withFiles, sessionId = id) {
  await mkdir(home, { recursive: true });
  const ctx = new Context();
  const local = new LocalAttachmentStore(ctx, { dshHome: home });
  const cwd = join(home, '项目');
  await mkdir(cwd, { recursive: true });
  let content = [{ type: 'text', text: original }];
  if (withFiles) {
    const image = await local.saveImage({ name: 'capture.gif', mediaType: 'image/gif', data: imageData });
    const file = await local.saveFile({ name: 'notes.txt', data: Buffer.from(note) });
    content = [
      { type: 'image', attachment: image }, { type: 'text', text: original },
      { type: 'file', attachment: file },
      { type: 'text', text: '\n\nAttached UTF-8 file: portable.txt\n' + portable },
    ];
  }
  const storage = new JsonlSessionPersistence(ctx, { root: join(home, 'sessions'), compression: encoding });
  {
    await using handle = await storage.create({ version: 4, id: sessionId, cwd, createdAt: 1000, isSeeded: false });
    await handle.append([
      { type: 'user/message', seq: 0, time: 1001, surfaceOp: 'append',
        data: { role: 'user', id: messageId, source: { kind: 'user' }, content } },
      { type: 'session/title', seq: 1, time: 1002, data: { title: 'Native saved title', messageSeqs: [], source: { kind: 'user' } } },
    ]);
  }
  const { location } = await storage.stat(sessionId);
  await utimes(location.path, 2, 2);
  return cwd;
}

function invoke(home, action, encoding = 'auto', expected = 0) {
  const child = spawnSync(process.execPath, [reader], {
    input: JSON.stringify({ home, encoding, ...action }), encoding: 'utf8', windowsHide: true, timeout: 15_000,
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, expected, child.stderr);
  assert.equal(child.stderr, '');
  if (expected === 0) return JSON.parse(child.stdout).result;
  assert.equal(child.stdout, '');
}

async function tree(path) {
  const files = await readdir(path, { recursive: true, withFileTypes: true });
  const names = files.filter(file => file.isFile()).map(file => join(file.parentPath, file.name)).sort();
  return Promise.all(names.map(async name => [relative(path, name), (await readFile(name)).toString('base64')]));
}

test('the shipped reader lists native compressed history and previews its exact attachments without modifying the profile', async t => {
  const fixtureRoot = await fixture(t);
  const home = join(fixtureRoot, 'profile');
  const cwd = await save(home, 'zstd', true);
  await save(home, 'zstd', false, otherId);
  const before = await tree(home);
  const first = invoke(home, { kind: 'catalog', limit: 1 });
  assert.deepEqual(first.threads.map(entry => ({ id: entry.id, cwd: entry.cwd, title: entry.title, hasMessages: entry.hasMessages })),
    [{ id, cwd, title: 'Native saved title', hasMessages: true }]);
  assert.deepEqual(first.next, { modifiedAt: 2000, id });
  const second = invoke(home, { kind: 'catalog', limit: 1, cursor: first.next });
  assert.deepEqual(second.threads.map(entry => entry.id), [otherId]);
  assert.equal(second.next, undefined);
  const { view } = invoke(home, { kind: 'read', id });
  assert.equal(view.sessionId, id);
  assert.equal(view.runId, undefined);
  assert.equal(view.messages[0].text, original);
  assert.deepEqual(view.messages[0].attachments.map(file => file.name), ['capture.gif', 'notes.txt', 'portable.txt']);
  const image = invoke(home, { kind: 'preview', id, messageId, index: 0 });
  assert.ok(image.mediaType.startsWith('image/') && Buffer.from(image.data, 'base64').length > 0);
  assert.equal(invoke(home, { kind: 'preview', id, messageId, index: 1 }).data, note);
  assert.equal(invoke(home, { kind: 'preview', id, messageId, index: 2 }).data, portable);
  assert.equal(invoke(home, { kind: 'preview', id, messageId: 'other-message', index: 0 }), undefined);
  assert.deepEqual(await tree(home), before);

  const attachmentPath = join(home, 'attachments');
  const outside = join(fixtureRoot, 'outside');
  await rename(attachmentPath, outside);
  await symlink(outside, attachmentPath, process.platform === 'win32' ? 'junction' : 'dir');
  invoke(home, { kind: 'preview', id, messageId, index: 0 }, 'zstd', 1);
});

test('the reader supports an exact inactive product session and refuses a redirected profile root', async t => {
  const fixtureRoot = await fixture(t);
  const home = join(fixtureRoot, 'profile');
  await save(home, 'none', false);
  assert.equal(invoke(home, { kind: 'read', id }, 'none').view.messages[0].text, original);
  assert.equal(invoke(home, { kind: 'read', id: 'unrelated' }, 'none'), undefined);
  invoke(home, { kind: 'read', id: '../other/sessions' }, 'none', 1);

  const redirected = join(fixtureRoot, 'redirected');
  await mkdir(redirected);
  await symlink(join(home, 'sessions'), join(redirected, 'sessions'), process.platform === 'win32' ? 'junction' : 'dir');
  invoke(redirected, { kind: 'catalog', limit: 1 }, 'none', 1);
});

test('official discovery can read a plaintext profile and its native attachments', async t => {
  const fixtureRoot = await fixture(t);
  const home = join(fixtureRoot, 'plaintext profile');
  await save(home, 'none', true);
  const before = await tree(home);
  assert.deepEqual(invoke(home, { kind: 'catalog', limit: 1 }).threads.map(entry => entry.id), [id]);
  assert.equal(invoke(home, { kind: 'read', id }).view.messages[0].text, original);
  assert.equal(invoke(home, { kind: 'preview', id, messageId, index: 1 }).data, note);
  invoke(home, { kind: 'catalog', limit: 1 }, 'zstd', 1);
  assert.deepEqual(await tree(home), before);
});
