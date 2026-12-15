import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    contents: "export { browserDemonstration } from './src/main/browser/recording/browser-demonstration.ts';\n" +
      "export { BrowserRecordingGuestChannel as Guest } from './src/shared/browser/browser-recording-guest.ts';",
    resolveDir: resolve(import.meta.dirname, '../..'),
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
  plugins: [{
    name: 'electron-stub',
    setup(build) {
      build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const Menu = {};' }));
    },
  }],
});
const { browserDemonstration, Guest } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

function guest(path, documentId) {
  const address = 'http://127.0.0.1/' + path;
  let epoch;
  let throws = false;
  const frame = {
    send(channel, control) {
      assert.equal(channel, Guest.Control);
      if (throws) throw new Error('Renderer is gone');
      epoch = control.epoch;
    },
  };
  const web = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(), mainFrame: frame,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => address,
    getTitle: () => path,
  });
  return {
    web, address,
    ready: active => web.ipc.emit(Guest.Ready, { senderFrame: frame }, { epoch, documentId, active }),
    emit(sequence, action, value, senderFrame = frame) {
      web.ipc.emit(Guest.Event, { senderFrame }, { epoch, documentId, sequence, action, value });
    },
    failSend: value => { throws = value; },
  };
}

function fixture() {
  const first = guest('first', '1'.repeat(32));
  const second = guest('second', '2'.repeat(32));
  let current = first.web;
  const recorder = browserDemonstration({ current: () => current, address: url => url, publish: () => {} });
  return { first, second, recorder, select: item => { current = item.web; } };
}

const start = { type: 'start', pictures: false, network: false };

test('a retired guest drains bounded input under its old document without accepting later events', async () => {
  const { first, second, recorder, select } = fixture();
  recorder.bind(first.web);
  recorder.bind(second.web);
  assert.equal(await recorder.act(start), true);
  first.ready(true);

  recorder.invalidate();
  select(second);
  recorder.selectPage('switchTab');
  recorder.page(second.web);
  second.ready(true);

  first.emit(1, 'input', 'other frame', {});
  first.emit(1, 'click', 'unexpected click');
  first.emit(2, 'input', 'saved in old document');
  first.ready(false);
  first.emit(3, 'input', 'too late');
  second.emit(1, 'input', 'current document');

  assert.deepEqual(recorder.state().steps.filter(step => step.value).map(step => [step.address, step.value]), [
    [first.address, 'saved in old document'],
    [second.address, 'current document'],
  ]);
  recorder.clear();
});

test('failed native control sends leave activation retriable and never strand a stopping recorder', async () => {
  const { first, recorder } = fixture();
  recorder.bind(first.web);
  first.failSend(true);
  assert.equal(await recorder.act(start), true);
  first.failSend(false);
  recorder.page(first.web);
  first.ready(true);
  assert.equal(recorder.state().steps.length, 1);

  first.failSend(true);
  assert.equal(await recorder.act('stop'), true);
  assert.equal(recorder.state().recording, false);
  assert.equal(await recorder.act(start), true);
  recorder.clear();
});

test('editing or discarding evidence revokes publication of its old review revision', async () => {
  const { first, recorder } = fixture();
  recorder.bind(first.web);
  await recorder.act(start);
  first.ready(true);
  first.emit(1, 'input', 'reviewed value');
  const stopping = recorder.act('stop');
  first.ready(false);
  assert.equal(await stopping, true);

  const { id, steps } = recorder.state();
  const revision = recorder.reviewRevision();
  assert.ok(recorder.exportSelection({ title: 'Recorded steps', steps: steps.map(step => ({ id: step.id })), requests: [] }));
  assert.equal(recorder.review({ type: 'remove', id: steps.at(-1).id }), true);
  assert.equal(recorder.isReview(id), true);
  assert.notEqual(recorder.reviewRevision(), revision);

  const updated = recorder.reviewRevision();
  recorder.review('clear');
  assert.notEqual(recorder.reviewRevision(), updated);
});
