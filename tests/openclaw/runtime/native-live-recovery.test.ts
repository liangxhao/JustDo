import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test } from 'vitest';

import productPackage from '../../../package.json';

const runtime = process.env.JUSTDO_TEST_PATCHED_RUNTIME
  ?? path.resolve('vendor/openclaw-runtime/current');
const dist = path.join(runtime, 'dist');
const nativeOwner = (prefix: string, name: string) => fs.existsSync(dist) ? fs.readdirSync(dist)
  .filter(file => file.startsWith(prefix) && file.endsWith('.mjs'))
  .map(file => path.join(dist, file))
  .find(file => fs.readFileSync(file, 'utf8').includes(`function ${name}(`)) : undefined;
const moduleFile = nativeOwner('server-chat-state-', 'createChatRunState');
const progressFile = nativeOwner('server-chat-progress-snapshot-', 'readChatRunProgressEvents');
if (process.env.JUSTDO_TEST_PATCHED_RUNTIME && (!moduleFile || !progressFile)) {
  throw new Error(`Native progress module not found in requested runtime: ${runtime}`);
}

test('current patch inventory excludes the retired segmented recovery patch', () => {
  expect(fs.readdirSync(path.resolve('scripts/patches', productPackage.openclaw.version))
    .some(name => name.includes('segmented-live-progress'))).toBe(false);
});

test.skipIf(!moduleFile || !progressFile)('native runtime recovers buffered text and bounded tool progress', () => {
  for (const file of [moduleFile!, path.join(runtime, 'gateway-bundle.mjs')]) {
    expect(fs.readFileSync(file, 'utf8')).not.toContain('JUSTDO_SEGMENTED_LIVE_PROGRESS');
  }
  const result = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    const native = await import(process.argv[1]);
    const progress = await import(process.argv[2]);
    const create = Object.values(native).find(value => typeof value === 'function' && value.name === 'createChatRunState');
    const readEvents = Object.values(progress).find(value => typeof value === 'function' && value.name === 'readChatRunProgressEvents');
    assert.ok(create && readEvents);
    const state = create();
    const record = state.getOrCreate('test');
    record.buffer = '你好，原生恢复正文';
    let seq = 0;
    const send = (stream, data) => {
      state.recordProgressEvent('test', { runId: 'test', seq: ++seq, ts: seq, stream, data }, 'full');
      const snapshot = record.progressSnapshot;
      assert.ok(Number.isFinite(snapshot.byteLength));
      const bytes = snapshot.entries.reduce((sum, entry) => sum + Buffer.byteLength(entry.kind === 'output' ? entry.json : JSON.stringify(entry.event), 'utf8'), 0);
      assert.equal(snapshot.byteLength, bytes);
      const events = readEvents(snapshot);
      assert.ok(snapshot.byteLength <= 131072 && events.length <= 50);
      return events;
    };
    send('run_status', { phase: 'preparing_context' });
    send('assistant', { text: '你好，原生恢复正文' });
    assert.equal(state.resolveBuffer('test').text, record.buffer);
    assert.ok(!readEvents(record.progressSnapshot).some(event => event.data.text));
    send('tool', { phase: 'start', toolCallId: 'tool-1', name: 'read', args: {} });
    let events = send('item', { kind: 'tool', phase: 'update', itemId: 'tool-1', toolCallId: 'tool-1', title: 'Read file', progressText: 'reading' });
    assert.ok(events.some(event => event.stream === 'item'));
    send('tool', { phase: 'result', toolCallId: 'tool-1', result: 'done' });
    for (let index = 0; index < 55; index++) {
      events = send('tool', { phase: 'start', toolCallId: 'evict-' + index, name: 'read', args: {} });
    }
    assert.ok(!events.some(event => event.data.toolCallId === 'tool-1'));
    assert.equal(state.resolveBuffer('test').text, record.buffer);
    console.log('native recovery passed');
  `, pathToFileURL(moduleFile!).href, pathToFileURL(progressFile!).href], { encoding: 'utf8', timeout: 60000 });
  expect(result).toContain('native recovery passed');
}, 65000);
