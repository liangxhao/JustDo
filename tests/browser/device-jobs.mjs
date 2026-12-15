import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const output = await build({
  stdin: {
    contents: "export * from './src/main/engine/cowork/device-jobs.ts';",
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
});
const { deviceJobs } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));

test('a browser ticket requires the matching run and approval, expires on stop and cannot be replayed', async () => {
  const replies = [], calls = [];
  const child = { connected: true, send: reply => replies.push(reply) };
  const proposal = { id: 'ticket', path: 'https://example.test', content: 'Navigate to the test page' };
  const job = { runId: 'current', sessionId: 'one', kind: 'browser' };
  const session = { ...job, status: 'running' };
  const manager = deviceJobs({
    async prepare() { return proposal; },
    async execute(id) { calls.push(id); return 'Approved'; },
    cancel() {},
  }, { reset() {} });
  const prepare = async (edits = {}) => {
    manager.sync(child, session);
    await manager.handle(child, { ...job, deviceJob: 'first', step: 'prepare', input: {} });
    assert.deepEqual(replies.at(-1).proposal, proposal);
    manager.sync(child, { ...session, approval: { ...proposal, kind: job.kind, ...edits } });
  };
  const execute = () => manager.handle(child, { ...job, deviceJob: 'next', step: 'execute', ticket: proposal.id });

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
  await execute();
  assert.equal(replies.at(-1).result.text, 'Approved');
  await execute();
  assert.equal(replies.at(-1).result, undefined);
  assert.deepEqual(calls, [proposal.id]);
});
