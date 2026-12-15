import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const repo = resolve(import.meta.dirname, '../..');
const output = await build({
  stdin: {
    contents: `export * from './src/main/browser/agent/browser-workspace-files.ts';
      export * from './src/main/browser/recording/browser-recording-artifact.ts';`,
    resolveDir: repo,
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
});
const { createBrowserWorkspaceFiles, publishBrowserRecording } =
  await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].contents).toString('base64'));

function fixture(t) {
  const base = join(repo, 'build', 'tests');
  mkdirSync(base, { recursive: true });
  const scratch = mkdtempDisposableSync(join(base, 'recording-workspace-'));
  t.after(() => scratch.remove());
  const workspace = realpathSync.native(scratch.path);
  let active = true;
  const files = createBrowserWorkspaceFiles({ workspace, current: () => active, canWrite: true });
  return { workspace, files, revoke: () => { active = false; } };
}

const recording = {
  title: 'Review', note: 'Selected steps',
  steps: [{
    id: 1, kind: 'click', address: 'http://127.0.0.1/review', text: 'Confirm', note: 'Check the result',
    target: { tag: 'button', role: 'button', name: 'Confirm', selector: '#confirm', private: 'private-target-data' },
    interaction: { pointer: { x: 10, y: 20, offsetX: 3, offsetY: 4, button: 0 } },
    imageBytes: 'private-image-bytes',
  }, {
    id: 2, kind: 'input', address: 'http://127.0.0.1/review', text: 'private-sensitive-text', sensitive: true,
    value: 'private-sensitive-value', target: { tag: 'input', selector: '#private-sensitive-selector', html: 'private-sensitive-html' },
  }],
  requests: [{
    id: 9, site: 1, method: 'POST', status: 200, milliseconds: 2, resource: 'api', outcome: 'complete', step: 1,
    address: 'http://127.0.0.1/api/review?raw=private-query-data#private-fragment-data',
    responseBody: 'private-body-data', headers: { 'x-private': 'private-header-data' },
  }],
};

test('reviewed browser recording publishes a workspace file containing only approved evidence', async t => {
  const { workspace, files } = fixture(t);
  const artifact = await publishBrowserRecording(files, recording);
  assert.match(artifact, /^\.agent-tasks\/browser-recordings\/rec-[a-f0-9-]+\.json$/);
  const text = readFileSync(join(workspace, artifact), 'utf8');
  assert.doesNotMatch(text, /private-/);
  const saved = JSON.parse(text);
  assert.equal(saved.title, 'Review');
  assert.equal(saved.steps[0].target.selector, '#confirm');
  assert.equal(saved.steps[0].note, 'Check the result');
  assert.deepEqual(saved.steps[1].target, { tag: 'input' });
  assert.equal(saved.requests[0].address, 'http://127.0.0.1/api/review');
  assert.equal(saved.requests[0].step, 1);
  assert.equal(readdirSync(join(workspace, '.agent-tasks/browser-recordings')).length, 1);
});

test('a pending recording cannot publish after its workspace lease changes', async t => {
  const { workspace, files, revoke } = fixture(t);
  const pending = publishBrowserRecording(files, recording);
  revoke();
  await assert.rejects(pending, { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
  assert.deepEqual(readdirSync(join(workspace, '.agent-tasks/browser-recordings')), []);
});
