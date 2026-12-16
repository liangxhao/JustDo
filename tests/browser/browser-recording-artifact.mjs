import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const repo = resolve(import.meta.dirname, '../..');
const output = await build({
  stdin: {
    contents: `export * from './src/main/browser/agent/browser-workspace-files.ts';
      export * from './src/main/browser/recording/browser-recording-artifact.ts';
      export * from './src/main/browser/recording/browser-recording-dev-format.ts';
      export * from './src/main/browser/recording/browser-recording-origins.ts';
      export { mentionsBrowserRecording } from './src/shared/browser/recording-reference.ts';
      export { buildWindow, READ_MAX_BYTES, READ_MAX_LINE_LENGTH } from '@deepseek-ai/dsh-tool-fs/src/read-render.ts';`,
    resolveDir: repo,
  },
  write: false, platform: 'node', format: 'esm', bundle: true,
});
const {
  createBrowserWorkspaceFiles, openBrowserRecording, publishBrowserRecording, openDevBrowserRecording, publishDevBrowserRecording,
  browserRecordingOrigins, browserRecordingRoot, mentionsBrowserRecording, selectedBrowserRecording,
  buildWindow, READ_MAX_BYTES, READ_MAX_LINE_LENGTH,
} =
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

const hash = value => createHash('sha256').update(value).digest('hex');
const devJson = value => JSON.stringify(value, null, 2) + '\n';
const noProtectedOrigins = () => false;

function writeArtifact(workspace, file, content) {
  const absolute = join(workspace, file);
  mkdirSync(resolve(absolute, '..'), { recursive: true });
  writeFileSync(absolute, content);
}

test('imports the selected split Dev revision, checks file integrity, and re-sanitizes its network evidence', async t => {
  const { workspace, files } = fixture(t);
  const recordingId = 'rec-m7h8r9p0s1';
  const stem = '.agent-tasks/browser-recordings/' + recordingId + '/';
  const bodyText = '{"number":9007199254740993,"password":"fixture-sensitive"}';
  const bodyFile = stem + 'network/bodies/req-000001.response.json';
  const steps = devJson({ steps: [
    { id: 'recorded-step', action: 'click', pageId: 'page-1', at: 1, url: 'https://example.test/home', title: 'Click review' },
  ] });
  const row = {
    id: 'req-000001', pageId: 'page-1', stepId: 'recorded-step', group: 'action', type: 'fetch',
    method: 'POST', outcome: 'complete', status: 503, url: 'https://example.test/api/review?ordinary=4',
    requestBody: { state: 'empty' },
    responseBody: { state: 'saved', format: 'json', sha256: hash(bodyText), file: bodyFile },
  };
  const firstLine = JSON.stringify(row);
  const secondLine = JSON.stringify({
    ...row, id: 'req-000002', url: 'https://example.test/api/other?code=fixture-auth-query',
    responseBody: { ...row.responseBody, file: stem + 'network/bodies/req-000002.response.json' },
  });
  const firstLength = Buffer.byteLength(firstLine);
  const requestData = firstLine + '\n' + secondLine + '\n';
  const index = devJson({ byStep: { 'recorded-step': { firstLine: 1, count: 2 } }, byLoad: {}, other: [], byRequest: {
    'req-000001': { line: 1, offset: 0, length: firstLength, sha256: hash(firstLine) },
    'req-000002': { line: 2, offset: firstLength + 1, length: Buffer.byteLength(secondLine), sha256: hash(secondLine) },
  } });
  const checks = { steps: hash(steps), requests: hash(requestData), index: hash(index) };
  const manifest = devJson({
    schemaVersion: 1, recordingId, title: 'Original', startedAt: 1, finishedAt: 2, stepCount: 1, requestCount: 2,
    stepCounts: { 'recorded-step': 2 }, otherCount: 0, omittedCount: 0, files: checks,
  });
  const material = {
    schemaVersion: 1, recordingId, manifestSha256: hash(manifest), title: 'Selected revision', note: 'Revision note',
    stepCount: 1, requestCount: 2, files: checks,
  };
  const revision = 'rev-' + hash(devJson(material)).slice(0, 12);
  const entry = stem + 'revisions/' + revision;
  const versions = {
    ...material, revision, steps: entry + '.steps.json',
    network: { requests: entry + '.requests.jsonl', index: entry + '.index.json' },
  };
  for (const [file, contents] of [
    [stem + 'manifest.json', manifest], [entry + '.steps.json', steps], [entry + '.requests.jsonl', requestData],
    [entry + '.index.json', index], [entry + '.json', devJson(versions)], [bodyFile, bodyText],
  ]) writeArtifact(workspace, file, contents);

  const imported = await openDevBrowserRecording(files, entry + '.json', noProtectedOrigins);
  assert.equal(imported.title, 'Selected revision');
  assert.equal(imported.note, 'Revision note');
  assert.equal(imported.requests[0].status, 503);
  assert.equal(imported.requests[0].address, 'https://example.test/api/review');
  assert.equal(imported.requests[0].step, imported.steps[0].id);
  assert.equal(imported.bodies.get(imported.requests[1].id).response.state, 'protected');
  const clean = imported.bodies.get(imported.requests[0].id).response.text;
  assert.match(clean, /9007199254740993/u);
  assert.match(clean, /\[redacted\]/u);
  assert.doesNotMatch(clean, /fixture-sensitive/u);
  const native = await publishBrowserRecording(files, imported);
  assert.equal((await openBrowserRecording(files, native)).title, 'Selected revision');

  writeArtifact(workspace, bodyFile, '{"tampered":true}');
  const changed = await openDevBrowserRecording(files, entry + '.json', noProtectedOrigins);
  assert.equal(changed.bodies.get(changed.requests[0].id).response.state, 'unavailable');
  writeArtifact(workspace, entry + '.json', devJson({ ...versions, network: { ...versions.network, requests: '../private.jsonl' } }));
  assert.equal(await openDevBrowserRecording(files, entry + '.json', noProtectedOrigins), undefined);
});

test('exports a Dev revision with independently indexed and sanitized split request and body files', async t => {
  const { workspace, files } = fixture(t);
  const path = await publishDevBrowserRecording(files, {
    ...recording,
    requests: recording.requests.map(row => ({ ...row, address: 'http://127.0.0.1/api/review?ordinary=4' })),
    bodies: new Map([[9, {
      request: { state: 'saved', format: 'form', text: 'part=one&token%5B0%5D=private-secret&part=two' },
      response: { state: 'saved', format: 'json', text: '{"结果":"reviewed"}' },
    }]]),
  }, noProtectedOrigins);
  assert.match(path, /rec-[a-z0-9]{10}\/revisions\/rev-[a-f0-9]{12}\.json$/u);
  const version = JSON.parse(readFileSync(join(workspace, path), 'utf8'));
  const { revision, steps, network, ...material } = version;
  assert.equal(revision, 'rev-' + hash(devJson(material)).slice(0, 12));
  assert.equal(hash(readFileSync(join(workspace, steps))), version.files.steps);
  const requests = readFileSync(join(workspace, network.requests));
  assert.equal(hash(requests), version.files.requests);
  const index = JSON.parse(readFileSync(join(workspace, network.index), 'utf8'));
  const position = index.byRequest['req-000001'];
  assert.deepEqual(index.byStep['step-000001'], { firstLine: 1, count: 1 });
  const bytes = requests.subarray(position.offset, position.offset + position.length);
  const row = JSON.parse(bytes);
  assert.equal(hash(bytes), position.sha256);
  assert.equal(row.url, 'http://127.0.0.1/api/review');
  const body = readFileSync(join(workspace, row.requestBody.file), 'utf8');
  assert.equal(hash(body), row.requestBody.sha256);
  assert.equal(body, 'part=one&token%5B0%5D=%5Bredacted%5D&part=two');
  const imported = await openDevBrowserRecording(files, path, noProtectedOrigins);
  assert.equal(imported.title, 'Review');
  assert.equal(imported.bodies.get(imported.requests[0].id).response.state, 'saved');
});

test('revoking a Dev export before its first write leaves no recording directory', async t => {
  const { workspace, files, revoke } = fixture(t);
  const pending = publishDevBrowserRecording(files, recording, noProtectedOrigins);
  revoke();
  await assert.rejects(pending, { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
  const directory = join(workspace, '.agent-tasks/browser-recordings');
  assert.ok(!existsSync(directory) || readdirSync(directory).length === 0);
});

test('reviewed browser recording publishes a workspace file containing only approved evidence', async t => {
  const { workspace, files } = fixture(t);
  const artifact = await publishBrowserRecording(files, recording);
  assert.match(artifact, /^\.agent-tasks\/browser-recordings\/rec-[a-f0-9-]{36}\/revisions\/rev-[a-f0-9]{64}\.json$/);
  const text = readFileSync(join(workspace, artifact), 'utf8');
  assert.doesNotMatch(text, /private-/);
  const saved = JSON.parse(text);
  assert.equal(saved.title, 'Review');
  assert.equal(saved.steps[0].target.selector, '#confirm');
  assert.equal(saved.steps[0].note, 'Check the result');
  assert.deepEqual(saved.steps[1].target, { tag: 'input' });
  assert.equal(saved.requests[0].record.address, 'http://127.0.0.1/api/review');
  assert.equal(saved.requests[0].record.step, 1);
  assert.equal(readdirSync(join(workspace, '.agent-tasks/browser-recordings')).length, 1);
});

test('an admitted history message can reopen the exact native revision in its original workspace', async t => {
  const local = fixture(t);
  const original = join(local.workspace, 'original');
  const active = join(local.workspace, 'active');
  mkdirSync(original);
  mkdirSync(active);
  let current = true;
  const valid = () => current;
  const pathFiles = workspace => createBrowserWorkspaceFiles({ workspace, current: valid, canWrite: true });
  const reference = await publishBrowserRecording(pathFiles(original), recording);
  const key = { profile: 'model-and-assistant', sessionId: 'source-conversation', reference };
  const data = join(local.workspace, 'browser');
  await browserRecordingOrigins(data).remember(key, browserRecordingRoot(original), valid);
  const restored = browserRecordingOrigins(data);
  await restored.remember(key, browserRecordingRoot(active), valid);
  const message = 'My recording\n[View recording](./' + reference + ')';
  const admit = async () => mentionsBrowserRecording(message, reference);

  assert.equal((await openBrowserRecording(pathFiles(original), reference))?.title, 'Review');
  assert.equal(await openBrowserRecording(pathFiles(active), reference), undefined);
  const origin = await restored.original(key, valid, admit);
  assert.equal(origin.workspace, original);
  const history = createBrowserWorkspaceFiles({ workspace: origin.workspace, current: origin.current, canWrite: false });
  assert.equal((await openBrowserRecording(history, reference))?.note, 'Selected steps');
  assert.equal(await restored.original({ ...key, sessionId: 'another-conversation' }, valid, admit), undefined);
  assert.equal(await restored.original({ ...key, profile: 'another-model' }, valid, admit), undefined);
  assert.equal(await restored.original(key, valid, async () => mentionsBrowserRecording(reference, reference)), null);
  assert.equal(await restored.original(key, valid, async () => { current = false; return true; }), null);
  assert.equal(await openBrowserRecording(history, reference), undefined);

  current = true;
  renameSync(original, join(local.workspace, 'moved'));
  mkdirSync(original);
  assert.equal(await restored.original(key, valid, admit), null);
});

test('a native picker file grants only its recognized recording root for the current session', async t => {
  const { workspace, files } = fixture(t);
  const reference = await publishBrowserRecording(files, recording);
  let active = true;
  const current = () => active;
  const selected = selectedBrowserRecording(resolve(workspace, reference), current);
  assert.equal(selected.workspace, workspace);
  assert.equal(selected.reference, reference);
  assert.equal(selected.current(), true);
  const portable = '.agent-tasks/browser-recordings/rec-0123456789/revisions/rev-abcdef012345.json';
  assert.equal(selectedBrowserRecording(resolve(workspace, portable), current).reference, portable);
  assert.equal(selectedBrowserRecording(reference, current), undefined);
  assert.equal(selectedBrowserRecording(resolve(workspace, 'recording.json'), current), undefined);
  active = false;
  assert.equal(selected.current(), false);
  assert.equal(selectedBrowserRecording(resolve(workspace, reference), current), undefined);
});

test('Harness read can jump from the recording index to late requests and escaped body text', async t => {
  const { workspace, files } = fixture(t);
  const requests = Array.from({ length: 180 }, (_, index) => ({
    ...recording.requests[0], id: index + 9,
    address: 'http://127.0.0.1/api/review/item-' + (index + 1),
  }));
  const last = requests.at(-1);
  const body = {
    message: '中文🗺"\\slash\\n'.repeat(330),
    title: 'Last request',
    details: { quote: 'a"b', actualLayout: 'separate JSON lines' },
  };
  const note = '保留完整笔记"'.repeat(220);
  const path = await publishBrowserRecording(files, {
    ...recording, steps: [{ ...recording.steps[0], note }], requests,
    bodies: new Map([[last.id, { response: { state: 'saved', format: 'json', text: JSON.stringify(body) } }]]),
  });
  const source = readFileSync(join(workspace, path), 'utf8');
  // Use the installed Harness file tool's actual line-window implementation and caps.
  const read = async range => {
    const result = await buildWindow([source], {
      ...range, maxLineLength: READ_MAX_LINE_LENGTH, maxBytes: READ_MAX_BYTES,
    }, path);
    assert.equal(result.truncatedByBytes, false);
    const text = result.lines.map(line => line.text).join('\n').trim().replace(/,$/u, '');
    assert.doesNotMatch(text, /line truncated/u);
    return text;
  };
  const field = text => JSON.parse('{' + text + '}');
  const firstPage = await read({ offset: 1, limit: 8 });
  const header = firstPage.split('\n').find(line => line.trimStart().startsWith('"index"'));
  assert.ok(header);
  const { index } = field(header.trim().replace(/,$/u, ''));
  assert.equal(index.requests.limit, requests.length);
  const request = JSON.parse(await read({ offset: index.requests.offset + requests.length - 1, limit: 1 }));
  assert.equal(request.id, last.id);
  assert.equal(request.address, last.address);
  assert.equal(field(await read(request.record)).record.status, 200);
  const { response } = field(await read(request.responseBody));
  assert.ok(response.text.length > 1);
  assert.deepEqual(JSON.parse(response.text.join('')), body);
  const step = JSON.parse(await read(index.steps));
  const detailChunks = JSON.parse(await read(step.record));
  assert.equal(JSON.parse(detailChunks.join('')).note, note);
  const reopened = await openBrowserRecording(files, path);
  assert.equal(reopened.steps[0].note, note);
  assert.deepEqual(reopened.bodies.get(last.id).response, {
    state: 'saved', format: 'json', text: JSON.stringify(body, null, 2),
  });
});

test('a pending recording cannot publish after its workspace lease changes', async t => {
  const { workspace, files, revoke } = fixture(t);
  const pending = publishBrowserRecording(files, recording);
  revoke();
  await assert.rejects(pending, { code: 'BROWSER_FILE_CONTEXT_CHANGED' });
  assert.equal(existsSync(join(workspace, '.agent-tasks/browser-recordings')), false);
});

test('a saved workspace revision reopens for editing without replacing the original', async t => {
  const { workspace, files } = fixture(t);
  const reference = await publishBrowserRecording(files, {
    ...recording,
    bodies: new Map([[9, {
      request: { state: 'saved', format: 'form', text: 'token%5B0%5D=credential-one&session%5Bdata%5D=credential-two&part=one&part=two' },
      response: { state: 'saved', format: 'json', text: '{"result":"fixed body","password":"credential-three"}' },
    }]]),
  });
  const source = readFileSync(join(workspace, reference), 'utf8');
  assert.doesNotMatch(source, /credential-|private-/u);
  const reviewed = await openBrowserRecording(files, reference);
  assert.ok(reviewed);
  assert.equal(reviewed.requests[0].bodies.response, 'saved');
  assert.deepEqual(reviewed.bodies.get(9), {
    request: { state: 'saved', format: 'form',
      text: 'token%5B0%5D=%5Bredacted%5D&session%5Bdata%5D=%5Bredacted%5D&part=one&part=two' },
    response: { state: 'saved', format: 'json', text: '{\n  "result": "fixed body",\n  "password": "[redacted]"\n}' },
  });
  const revision = await publishBrowserRecording(files, { ...reviewed, title: 'Edited Review' });
  assert.notEqual(revision, reference);
  assert.equal(revision.split('/').at(-3), reference.split('/').at(-3));
  assert.equal(readFileSync(join(workspace, reference), 'utf8'), source);
  assert.equal((await openBrowserRecording(files, revision)).title, 'Edited Review');
  assert.equal(await openBrowserRecording(files, '../' + revision), undefined);
  writeFileSync(join(workspace, reference), source.replace('Selected steps', 'Modified steps'));
  assert.equal(await openBrowserRecording(files, reference), undefined);
});

test('read-only workspaces cannot publish recording evidence', async t => {
  const { workspace } = fixture(t);
  const files = createBrowserWorkspaceFiles({ workspace, canWrite: false, current: () => true });
  await assert.rejects(publishBrowserRecording(files, recording), { code: 'BROWSER_FILE_READ_ONLY' });
  assert.equal(existsSync(join(workspace, '.agent-tasks/browser-recordings')), false);
});
