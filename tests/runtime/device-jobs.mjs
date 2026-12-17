import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const output = await build({
  stdin: {
    contents: `
      export * from './src/main/engine/cowork/device-jobs.ts';
      export * from './src/main/browser-control/browser-router.ts';
    `,
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
});
const { browserRouter, deviceJobs } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));

test('a browser ticket requires the matching run and approval, expires on stop and cannot be replayed', async () => {
  const replies = [], calls = [];
  const child = { connected: true, send: reply => replies.push(reply) };
  const proposal = { id: 'ticket', path: 'https://example.test', content: 'Navigate to the test page' };
  const job = { runId: 'current', sessionId: 'one', callId: 'call', kind: 'browser' };
  const session = { ...job, status: 'running' };
  const manager = deviceJobs({
    async prepare() { return proposal; },
    async execute(id) { calls.push(id); return { text: 'Approved' }; },
    cancel() {},
    finishRun() {},
  }, { reset() {} });
  const prepare = async (edits = {}) => {
    manager.sync(child, session);
    await manager.handle(child, { ...job, deviceJob: 'first', step: 'prepare', input: {} });
    assert.deepEqual(replies.at(-1).proposal, proposal);
    manager.sync(child, { ...session, approval: { ...proposal, kind: job.kind, ...edits } });
  };
  const execute = (callId = job.callId) =>
    manager.handle(child, { ...job, callId, deviceJob: 'next', step: 'execute', ticket: proposal.id });

  await prepare();
  manager.decide('previous', proposal.id, true);
  await execute();
  manager.decide(job.runId, proposal.id, false);
  await execute();
  for (const changed of [{ content: 'Click a button' }, { path: 'https://elsewhere.test' }]) {
    await prepare(changed);
    manager.decide(job.runId, proposal.id, true);
    await execute();
  }
  await prepare();
  manager.decide(job.runId, proposal.id, true);
  manager.stop(job.runId);
  await execute();
  assert.deepEqual(calls, []);

  await prepare();
  manager.decide(job.runId, proposal.id, true);
  await execute('different-call');
  assert.equal(replies.at(-1).error.code, 'BROWSER_NOT_DISPATCHED');
  await execute();
  assert.equal(replies.at(-1).result.text, 'Approved');
  await execute();
  assert.equal(replies.at(-1).result, undefined);
  assert.deepEqual(calls, [proposal.id]);
});

test('changing the built-in browser setting waits for dispatched actions and withdraws old proposals', async () => {
  const calls = [], withdrawn = [];
  let complete;
  let embeddedAllowed = true;
  const driver = target => ({
    async prepare({ action }) { return { id: target + action, path: target, content: action }; },
    execute(ticket) {
      calls.push(ticket);
      return new Promise(resolve => { complete = resolve; });
    },
    cancel() {},
    invalidate() {},
  });
  const router = browserRouter({
    embedded: driver('embedded'),
    chrome: { ...driver('chrome'), state: () => ({ connected: true, page: { url: 'https://example.test', title: 'Test page' } }) },
    embeddedAllowed: () => embeddedAllowed,
    enabled: () => true,
    changed() {},
    withdraw: id => withdrawn.push(id),
  });
  const job = { sessionId: 'first', runId: 'one' };
  router.sync(job.sessionId);
  const ask = (action, browser) => router.prepare({ action, browser }, job);
  assert.equal(JSON.parse((await ask('status', 'chrome')).text).browser, 'chrome');
  const executing = router.execute((await ask('click')).id);
  embeddedAllowed = false;
  router.embeddedPolicyChanged();
  assert.equal(router.view().switching, true);
  await assert.rejects(ask('snapshot'), { code: 'BROWSER_BUSY' });
  complete('First operation finished');
  assert.deepEqual(await executing, { text: 'First operation finished' });
  assert.equal(router.view().effective, 'chrome');
  await assert.rejects(ask('snapshot', 'embedded'), { code: 'BROWSER_EMBEDDED_DISABLED' });

  const pending = await ask('snapshot');
  embeddedAllowed = true;
  router.embeddedPolicyChanged();
  assert.deepEqual(withdrawn, [pending.id]);
  await assert.rejects(router.execute(pending.id), { code: 'BROWSER_NOT_DISPATCHED' });
  assert.deepEqual(calls, ['embeddedclick']);

  router.sync('other');
  assert.equal(router.view().chrome.connected, true);
  await assert.rejects(router.prepare({ action: 'snapshot' }, job), { code: 'BROWSER_NOT_DISPATCHED' });
  const next = await router.prepare({ action: 'snapshot', browser: 'chrome' }, { ...job, sessionId: 'other' });
  assert.equal(next.path, 'chrome');
});

test('disabled built-in browser control does not look up or disclose private browser profiles', async () => {
  const lookups = [];
  let allowed = false;
  const router = browserRouter({
    embedded: {
      profileNames() { lookups.push('profiles'); return ['embedded', 'personal']; },
      tabStatus(profile) { lookups.push(profile); return { tabCount: 2, running: true }; },
      invalidate() {},
    },
    chrome: { state: () => ({ connected: true }), invalidate() {} },
    enabled: () => true, embeddedAllowed: () => allowed, changed() {}, withdraw() {},
  });
  const job = { sessionId: 'chat', runId: 'run' };
  router.sync(job.sessionId);
  const ask = (action, profile) => router.prepare({ browser: 'embedded', action, profile }, job);

  for (const action of ['status', 'doctor']) {
    for (const profile of ['personal', 'unknown']) {
      const { text } = await ask(action, profile);
      assert.deepEqual(JSON.parse(text), { browser: 'embedded', switching: false, available: false });
    }
  }
  await assert.rejects(ask('profiles'), { code: 'BROWSER_EMBEDDED_DISABLED' });
  await assert.rejects(ask('open', 'unknown'), { code: 'BROWSER_EMBEDDED_DISABLED' });
  await router.prepare({ browser: 'chrome', action: 'status' }, job);
  assert.deepEqual(lookups, []);

  allowed = true;
  router.embeddedPolicyChanged();
  const { text } = await ask('profiles');
  assert.deepEqual(JSON.parse(text).profiles, [
    { name: 'embedded', isDefault: true, tabCount: 2, running: true },
    { name: 'personal', isDefault: false, tabCount: 2, running: true },
  ]);
});

test('Chrome starts with the extension and uses CDP only for a new unbound run', async () => {
  let connected = true;
  const calls = [];
  const driver = path => ({
    async prepare({ action }) { return { id: path + action, path, content: action }; },
    async execute(id) { calls.push(id); return id; },
    cancel() {},
    invalidate() {},
    finishRun(runId) { calls.push(path + ':' + runId); },
  });
  const router = browserRouter({
    embedded: driver('embedded'),
    chrome: { ...driver('extension'), state: () => ({ connected, page: connected ? { url: 'https://example.test', title: 'Page' } : undefined }) },
    daily: { ...driver('cdp'), state: () => ({ connected: false }) },
    embeddedAllowed: () => true, enabled: () => true, changed() {}, withdraw() {},
  });
  const job = { sessionId: 'chat', runId: 'first' };
  router.sync(job.sessionId);
  const open = { action: 'open', browser: 'chrome', url: 'https://example.test' };
  const first = await router.prepare(open, job);
  assert.equal(first.path, 'extension');
  const extension = JSON.parse((await router.prepare({ action: 'status', browser: 'chrome' }, job)).text);
  assert.ok(extension.capabilities.actions.includes('focus'));
  await router.execute(first.id);

  connected = false;
  router.chromeChanged();
  assert.equal((await router.prepare(open, job)).path, 'extension');
  router.finishRun(job.runId);

  const next = { ...job, runId: 'second' };
  const status = await router.prepare({ action: 'status', browser: 'chrome' }, next);
  assert.equal(JSON.parse(status.text).connection, 'cdp');
  assert.equal((await router.prepare(open, next)).path, 'cdp');
  assert.deepEqual(calls, ['extensionopen', 'embedded:first', 'extension:first', 'cdp:first']);
});

test('listing a shared Chrome tab binds the browser for the run while an empty tab list does not', async () => {
  let tabs = [];
  const driver = path => ({
    async prepare() { return { id: path, path, content: 'List tabs' }; },
    async execute() { return { text: JSON.stringify({ tabs }) }; },
    cancel() {}, invalidate() {},
  });
  const router = browserRouter({
    embedded: driver('embedded'), chrome: { ...driver('chrome'), state: () => ({ connected: true }) },
    embeddedAllowed: () => true, enabled: () => true, changed() {}, withdraw() {},
  });
  const job = { sessionId: 'chat', runId: 'first' };
  router.sync(job.sessionId);
  const list = async () => router.execute((await router.prepare({ action: 'tabs', browser: 'chrome' }, job)).id);
  const useEmbedded = () => router.prepare({ action: 'snapshot', browser: 'embedded' }, job);
  await list();
  assert.equal((await useEmbedded()).path, 'embedded');
  tabs = [{ targetId: 'shared' }];
  await list();
  await assert.rejects(useEmbedded(), { code: 'BROWSER_TARGET_SELECTED' });
});

test('scheduled browser runs use offscreen tabs even when foreground mode is requested', async () => {
  const calls = [];
  const driver = path => ({
    async prepare({ action }, job) {
      calls.push({ path, action, id: job.runId, source: job.source });
      return { id: path + action, path, content: action };
    },
    async execute(id) { return id; },
    cancel() {},
    invalidate() {},
    finishRun(runId) { calls.push({ path, finished: runId }); },
  });
  const router = browserRouter({
    embedded: driver('embedded'),
    background: driver('private'),
    chrome: { ...driver('extension'), state: () => ({ connected: true }) },
    embeddedAllowed: () => true, enabled: () => true, changed() {}, withdraw() {},
  });
  const job = { sessionId: 'chat', runId: 'schedule', source: 'schedule' };
  router.sync(job.sessionId);
  const status = await router.prepare({ action: 'status' }, job);
  assert.equal(JSON.parse(status.text).headless, true);
  const open = await router.prepare({ action: 'open', url: 'https://example.test', headless: false }, job);
  assert.equal(open.path, 'private');
  await router.execute(open.id);
  assert.equal((await router.prepare({ action: 'snapshot' }, job)).path, 'private');
  router.finishRun(job.runId);
  const manual = { sessionId: job.sessionId, runId: 'manual' };
  assert.equal((await router.prepare({ action: 'snapshot', headless: true }, manual)).path, 'private');
  assert.equal((await router.prepare({ action: 'snapshot' }, manual)).path, 'embedded');
  assert.deepEqual(calls, [
    { path: 'private', action: 'open', id: job.runId, source: job.source },
    { path: 'private', action: 'snapshot', id: job.runId, source: job.source },
    { path: 'embedded', finished: job.runId },
    { path: 'private', finished: job.runId },
    { path: 'extension', finished: job.runId },
    { path: 'private', action: 'snapshot', id: manual.runId, source: undefined },
    { path: 'embedded', action: 'snapshot', id: manual.runId, source: undefined },
  ]);
});
