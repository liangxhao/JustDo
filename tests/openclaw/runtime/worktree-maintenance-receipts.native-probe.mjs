// Executes the native maintenance owner; only scheduling and filesystem work are injected.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';

import { resolveNativeSmokeTarget } from './native-smoke-target.mjs';

const { runtimeRoot, identity } = resolveNativeSmokeTarget();
const artifacts = path.resolve('.agent-tasks/runtime/worktree-maintenance');
await fs.mkdir(artifacts, { recursive: true });
const state = await fs.mkdtemp(path.join(artifacts, 'receipt-'));
const temporaryDirectory = path.join(state, 'os-temp');
await fs.mkdir(temporaryDirectory);
// Native scratch maintenance also enumerates the OS temporary directory.
const scopeTemporaryDirectory = mock.method(os, 'tmpdir', () => temporaryDirectory);
for (const name of Object.keys(process.env)) {
  const upper = name.toUpperCase();
  if (
    upper.startsWith('OPENCLAW_') ||
    ['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE'].includes(upper)
  ) {
    delete process.env[name];
  }
}
Object.assign(process.env, {
  OPENCLAW_HOME: state,
  OPENCLAW_STATE_DIR: state,
  OPENCLAW_CONFIG_PATH: path.join(state, 'openclaw.json'),
  OPENCLAW_NO_RESPAWN: '1',
});
const config = {
  worktreeRoot: path.join(state, 'worktrees'),
  agents: {
    ownership: 'explicit',
    entries: { main: {} },
    defaults: {
      workspace: path.join(state, 'workspace'),
      embeddedAgent: { cyberFailover: { mode: 'off' } },
    },
  },
  plugins: { enabled: false, allow: [], entries: {} },
  update: { checkOnStart: false, auto: { enabled: false } },
};
await fs.writeFile(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(config));
const dist = path.join(runtimeRoot, 'dist');
function exportedBinding(source, name) {
  const specifiers = /\bexport\s*\{([^{}]*)\}\s*;?\s*$/u.exec(source)?.[1] ?? '';
  const binding = specifiers.match(new RegExp(`(?:^|,)\\s*${name}(?:\\s+as\\s+([\\w$]+))?\\s*(?:,|$)`, 'u'));
  return binding && (binding[1] ?? name);
}
const owners = [];
const files = await fs.readdir(dist);
for (const file of files.filter(name =>
  /^worktree-maintenance-.*\.mjs$/.test(name),
)) {
  const source = await fs.readFile(path.join(dist, file), 'utf8');
  if (!source.includes('function startWorktreeMaintenance(')) continue;
  const start = exportedBinding(source, 'startWorktreeMaintenance');
  const request = exportedBinding(source, 'requestGatewayWorktreeMaintenance');
  if (start && request) {
    owners.push({
      file,
      start,
      request,
    });
  }
}
assert.equal(owners.length, 1);
const selected = owners[0];
const native = await import(pathToFileURL(path.join(dist, selected.file)).href);
const start = native[selected.start];
const request = native[selected.request];
assert.equal(typeof start, 'function');
assert.equal(typeof request, 'function');
const services = [];
for (const file of files.filter(name => /^service-.*\.mjs$/u.test(name))) {
  const source = await fs.readFile(path.join(dist, file), 'utf8');
  if (!/\bconst managedWorktrees\s*=/u.test(source)) continue;
  const binding = exportedBinding(source, 'managedWorktrees');
  if (binding) services.push({ file, binding });
}
assert.equal(services.length, 1, 'one native worktree service owner');
const [service] = services;
const managedWorktrees = (await import(pathToFileURL(path.join(dist, service.file)).href))[service.binding];
const nativeGc = managedWorktrees.gc;
const cases = [];
for (const mode of ['completed', 'failed']) {
  const controller = new AbortController();
  const jobs = new Map();
  let executions = 0;
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  let markStarted;
  const started = new Promise(resolve => {
    markStarted = resolve;
  });
  const scheduler = {
    scope() {
      return this;
    },
    signal: controller.signal,
    now: () => Date.now(),
    schedule(job) {
      jobs.set(job.id, job);
    },
    async stop() {
      controller.abort();
    },
  };
  const getRuntimeConfig = () => config;
  managedWorktrees.gc = async options => {
    options.commitGuard();
    executions += 1;
    markStarted();
    await gate;
    options.commitGuard();
    if (mode === 'failed') throw new Error('Native fixture maintenance rejected');
    return { removed: ['native-fixture-tree'], orphansDeleted: 1, snapshotsPruned: 2 };
  };
  const owner = start({
    scheduler,
    getRuntimeConfig,
    onComplete() {},
    onError() {},
  });
  try {
    const queued = request(getRuntimeConfig, {});
    assert.equal(queued.state, 'queued');
    assert.equal(request(getRuntimeConfig, {}).jobId, queued.jobId);
    assert.equal(executions, 0);
    const runningTask = jobs.get('maintenance:worktrees:run').run();
    await Promise.race([started, runningTask]);
    assert.equal(executions, 1);
    const running = request(getRuntimeConfig, { jobId: queued.jobId });
    assert.equal(running.state, 'running');
    assert.throws(() => request(getRuntimeConfig, { jobId: 'wrong-native-job' }), /latest job/);
    release();
    await runningTask;
    const terminal = request(getRuntimeConfig, { jobId: queued.jobId });
    assert.equal(terminal.state, mode);
    assert.equal(terminal.jobId, queued.jobId);
    assert.equal(executions, 1);
    const changedCopy = request(getRuntimeConfig, { jobId: queued.jobId });
    changedCopy.state = 'forged';
    assert.equal(request(getRuntimeConfig, { jobId: queued.jobId }).state, mode);
    cases.push({ mode, queued, running, terminal, executions });
  } finally {
    release();
    await owner.stop();
    managedWorktrees.gc = nativeGc;
  }
}
scopeTemporaryDirectory.mock.restore();
const result = {
  identity,
  owner: selected.file,
  cases,
  limits:
    'Isolated scratch paths; scheduling and the worktree GC operation are controlled.',
};
await fs.writeFile(path.join(state, 'result.json'), JSON.stringify(result, null, 2));
console.log(`NATIVE_WORKTREE_RECEIPTS=${JSON.stringify(result)}`);
