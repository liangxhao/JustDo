import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const repo = resolve(import.meta.dirname, '../..');

test('pathless file capture publishes exact bytes and cancels incomplete inputs', async () => {
  const root = join(repo, 'build', 'tests');
  mkdirSync(root, { recursive: true });
  using folder = mkdtempDisposableSync(join(root, 'captured-attachment-'));
  const bundle = join(folder.path, 'fixture.mjs');
  await build({
    stdin: { contents: "export { AttachmentCaptureStore } from './src/main/cowork/attachment-capture.ts';", resolveDir: repo },
    platform: 'node', format: 'esm', bundle: true, outfile: bundle, external: ['@deepseek-ai/*'],
  });
  const { AttachmentCaptureStore } = await import(pathToFileURL(bundle).href);
  const original = join(folder.path, 'capture');
  const store = new AttachmentCaptureStore(original);
  const id = await store.begin('owner', 'archive.unique', 1024 * 1024 + 1, () => true);
  const bytes = new Uint8Array(1024 * 1024).fill(255);
  await store.append(id, bytes.buffer);
  await assert.rejects(store.finish(id, () => assert.fail('Incomplete file was published')), /Incomplete/);
  await store.append(id, Uint8Array.of(42).buffer);
  const selected = await store.finish(id, async (owner, file, current) => {
    assert.equal(owner, 'owner');
    assert.ok(current());
    return file;
  });
  assert.equal(selected.name, 'archive.unique');
  assert.deepEqual(readFileSync(selected.path), Buffer.concat([bytes, Uint8Array.of(42)]));
  assert.equal(readFileSync(selected.path).length, bytes.length + 1);

  const canceled = await store.begin('owner', 'empty', 0, () => true);
  await store.cancel(canceled);
  assert.deepEqual(readdirSync(join(original, 'partials')), []);
  await assert.rejects(store.finish(canceled, () => assert.fail('Canceled file was published')), /unavailable/);

  const redirected = join(folder.path, 'redirected');
  const marker = join(original, 'partials', 'marker');
  writeFileSync(marker, 'keep');
  symlinkSync(original, redirected, process.platform === 'win32' ? 'junction' : 'dir');
  const external = new AttachmentCaptureStore(redirected);
  await assert.rejects(external.begin('owner', 'archive.unique', 0, () => true), /redirected/);
  assert.ok(existsSync(marker));
});

test('a user-selected local attachment is readable in bounded pages by its owning agent', async () => {
  const root = join(repo, 'build', 'tests');
  mkdirSync(root, { recursive: true });
  using folder = mkdtempDisposableSync(join(root, 'local-attachment-'));
  const bundle = join(folder.path, 'fixture.mjs');
  await build({
    stdin: {
      contents: "export { mountAttachmentReader } from './src/host/execution/attachment-reader.ts';" +
        "export { identifyLocalFile } from './src/node/attachments/local-file.ts';",
      resolveDir: repo,
    },
    platform: 'node', format: 'esm', bundle: true, outfile: bundle, external: ['@deepseek-ai/*'],
  });
  const { mountAttachmentReader, identifyLocalFile } = await import(pathToFileURL(bundle).href);
  const path = join(folder.path, 'large.txt');
  const input = '甲乙丙'.repeat(7281) + 'xxxxx' + 'needle' + '日志'.repeat(2000);
  writeFileSync(path, input);
  const binary = join(folder.path, 'image.png');
  writeFileSync(binary, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const grants = new Map([['text', await identifyLocalFile(path)], ['binary', await identifyLocalFile(binary)]]);
  let tool;
  const agent = { ctx: { tools: { register(value) { tool = value; } } } };
  mountAttachmentReader(agent, id => grants.get(id));
  const execute = (args, owner = agent) => tool.execute(args, { agent: owner, signal: new globalThis.AbortController().signal });

  const first = JSON.parse(await execute({ attachment_id: 'text', byte_length: 4 }));
  const next = JSON.parse(await execute({ attachment_id: 'text', byte_offset: first.next_byte_offset, byte_length: 4 }));
  assert.deepEqual(first, { name: 'large.txt', size_bytes: Buffer.byteLength(input), byte_offset: 0,
    next_byte_offset: 6, eof: false, text: '甲乙' });
  assert.equal(next.text, '丙甲');
  const match = JSON.parse(await execute({ attachment_id: 'text', find_text: 'needle' }));
  assert.equal(match.match_byte_offset, 65534);
  assert.equal(JSON.parse(await execute({ attachment_id: 'text', byte_offset: match.match_byte_offset, byte_length: 6 })).text,
    'needle');
  assert.deepEqual(JSON.parse(await execute({ attachment_id: 'binary' })),
    { name: 'image.png', size_bytes: 8, status: 'not_utf8_text' });
  await assert.rejects(execute({ attachment_id: 'text', byte_length: 32769 }), /byte_length/);
  await assert.rejects(execute({ path, attachment_id: 'text' }), /path/);
  await assert.rejects(execute({ attachment_id: 'text' }, {}), /unavailable/);

  renameSync(path, join(folder.path, 'original.txt'));
  writeFileSync(path, 'replacement');
  await assert.rejects(execute({ attachment_id: 'text' }), /replaced/);
  grants.delete('binary');
  await assert.rejects(execute({ attachment_id: 'binary' }), /unavailable/);
});
