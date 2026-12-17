import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  entryPoints: [resolve(import.meta.dirname, '../../src/main/clients/shared/external-profile-hosts.ts')],
  write: false, platform: 'node', format: 'esm', bundle: true,
});
const { externalProfileHosts } = await import('data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64'));

const scope = 'a'.repeat(64);
const idleGraceMs = 25;

class TestHost extends EventEmitter {
  connected = true;
  requests = [];
  stopped = Promise.withResolvers();
  closeRequested = Promise.withResolvers();

  constructor(holdClose) {
    super();
    this.holdClose = holdClose;
  }

  send(message, callback) {
    this.requests.push(message);
    callback?.();
    if (message.type === 'close') {
      this.closeRequested.resolve();
      if (!this.holdClose) globalThis.queueMicrotask(() => this.finish());
    }
    return this.connected;
  }

  finish() {
    if (!this.connected) return;
    this.connected = false;
    this.emit('disconnect');
    this.emit('close', 0, null);
    this.stopped.resolve();
  }

  kill() { this.finish(); }
}

function fixture(t, { canStop = () => true, holdClose = false } = {}) {
  const children = [];
  const checks = new EventEmitter();
  let enabled = true;
  const pool = externalProfileHosts({
    enabled: () => enabled,
    load: async scope => ({ scope, directory: scope, env: {}, externalModels: [], modelProviders: [] }),
    spawn() {
      const child = new TestHost(holdClose);
      children.push(child);
      globalThis.queueMicrotask(() => child.emit('message', { startupPhase: 'complete', initialStatus: 'ready' }));
      return child;
    },
    async barrier(child) {
      const accepted = canStop(child);
      checks.emit('barrier', child, accepted);
      return accepted;
    },
    message() {}, changed() {}, startupTimeout: 1000, idleGraceMs,
  });
  t.after(async () => {
    enabled = false;
    for (const child of children) child.finish();
    await pool.close();
  });
  return { children, checks, pool, setEnabled: value => { enabled = value; } };
}

test('a ready dormant profile opened by an unsuccessful resume retires without a subscriber', { timeout: 2500 }, async t => {
  const { children, pool } = fixture(t);
  const owner = await pool.open(scope);
  assert.ok(owner);
  await children[0].stopped.promise;
  assert.equal(pool.binding(scope), undefined);
  assert.deepEqual(children[0].requests, [{ type: 'close' }]);
});

test('a retained dormant profile survives the startup grace and retires after the last release', { timeout: 2500 }, async t => {
  const { children, pool } = fixture(t);
  const owner = await pool.open(scope);
  const release = pool.retain(owner);
  const releaseSecond = pool.retain(owner);
  await delay(idleGraceMs * 3);
  assert.deepEqual(pool.binding(scope), owner);
  assert.equal(children[0].requests.length, 0);
  release();
  release();
  await delay(idleGraceMs * 2);
  assert.deepEqual(pool.binding(scope), owner);
  releaseSecond();
  await children[0].stopped.promise;
  assert.equal(pool.binding(scope), undefined);
});

const background = status => ({ status: 'ready', sessionId: '', messages: [], jobs: [{ id: 'job-id', status }] });
for (const [name, finalEvent] of [
  ['background job completion', background('completed')],
  ['exact execution settlement', { externalConversationEvent: true, executionSettled: true }],
]) {
  test(`a busy dormant profile retires after ${name} when the last subscriber has left`, { timeout: 2500 }, async t => {
    let idle = false;
    const { children, checks, pool } = fixture(t, { canStop: () => idle });
    const owner = await pool.open(scope);
    const release = pool.retain(owner);
    if ('jobs' in finalEvent) children[0].emit('message', background('running'));
    const tried = once(checks, 'barrier');
    release();
    assert.deepEqual(await tried, [children[0], false]);
    // Let the original retirement attempt return before the native worker settles.
    await tick();
    assert.equal(children[0].connected, true);
    idle = true;
    children[0].emit('message', finalEvent);
    await children[0].stopped.promise;
    assert.equal(pool.binding(scope), undefined);
  });
}

test('a busy refusal cannot discard a native idle transition received while it was pending', { timeout: 2500 }, async t => {
  const refusal = Promise.withResolvers();
  let attempts = 0;
  const { children, checks, pool } = fixture(t, { canStop: () => ++attempts === 1 ? refusal.promise : true });
  const owner = await pool.open(scope);
  const release = pool.retain(owner);
  children[0].emit('message', background('running'));
  const tried = once(checks, 'barrier');
  release();
  await tried;
  children[0].emit('message', background('completed'));
  refusal.resolve(false);
  await children[0].stopped.promise;
  assert.equal(attempts, 2);
  assert.equal(pool.binding(scope), undefined);
});

test('concurrent reopens wait for the old dormant writer to close and join one successor', { timeout: 2500 }, async t => {
  const { children, pool } = fixture(t, { holdClose: true });
  const original = await pool.open(scope);
  pool.retain(original)();
  await children[0].closeRequested.promise;
  const first = pool.open(scope);
  const second = pool.open(scope);
  assert.equal(first, second);
  await tick();
  assert.equal(children.length, 1);
  children[0].finish();
  const successor = await first;
  assert.equal(children.length, 2);
  assert.equal(successor.scope, original.scope);
  assert.notEqual(successor.generation, original.generation);
  assert.equal(pool.owner(original), undefined);
  assert.equal(pool.owner(successor)?.child, children[1]);
});

test('the whole pool blocks reacquisition during close and opens a fresh owner afterward', { timeout: 2500 }, async t => {
  const { children, pool } = fixture(t, { holdClose: true });
  const owner = await pool.open(scope);
  const closing = pool.close();
  assert.equal(pool.close(), closing);
  await children[0].closeRequested.promise;
  assert.equal(await pool.open(scope), undefined);
  assert.equal(children.length, 1);
  children[0].finish();
  await closing;
  const reopened = await pool.open(scope);
  assert.equal(reopened.scope, owner.scope);
  assert.notEqual(reopened.generation, owner.generation);
  assert.equal(children.length, 2);
});

test('settings wait for an in-flight retirement and defer subsequent idle work until unlocked', { timeout: 2500 }, async t => {
  const { children, pool, setEnabled } = fixture(t, { holdClose: true });
  const original = await pool.open(scope);
  const other = await pool.open('b'.repeat(64));
  const releaseOther = pool.retain(other);
  pool.retain(original)();
  await children[0].closeRequested.promise;

  setEnabled(false);
  const configuration = pool.childrenForConfiguration();
  releaseOther();
  await tick();
  assert.equal(children[1].requests.length, 0);
  children[0].finish();
  assert.deepEqual(await configuration, [children[1]]);
  setEnabled(true);
  pool.resumeRetirement();
  await children[1].closeRequested.promise;
  children[1].finish();
  assert.equal(pool.binding(other.scope), undefined);
});
