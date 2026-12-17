import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '../..');

async function loadOperations(shell) {
  const bundle = await build({ entryPoints: [resolve(root, 'src/main/chrome/conversation-operations.ts')],
    format: 'cjs', platform: 'node', bundle: true, external: ['electron'], write: false });
  const compiled = { exports: {} };
  const require = createRequire(import.meta.url);
  new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(name => name === 'electron'
    ? { shell } : require(name), compiled, compiled.exports);
  return compiled.exports.chromeConversationOperations;
}

test('Chrome preview and passive file opening require a native reference on the exact subscribed message', async () => {
  const builds = resolve(root, 'build');
  await mkdir(builds, { recursive: true });
  const scratch = await mkdtemp(join(builds, 'chrome-conversation-files-'));
  assert.equal(dirname(scratch), builds);
  const workspace = join(scratch, 'workspace');
  const outside = join(scratch, 'outside');
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6tmAAAAAASUVORK5CYII=', 'base64');
  const opened = [];
  try {
    await Promise.all([mkdir(workspace), mkdir(outside)]);
    await symlink(outside, join(workspace, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
    await Promise.all([
      writeFile(join(workspace, '图表.png'), pixel),
      writeFile(join(workspace, 'broken.png'), 'not an image'),
      writeFile(join(workspace, 'large.png'), pixel),
      writeFile(join(outside, 'external.png'), pixel),
      writeFile(join(outside, 'report.yaml'), 'content from another workspace'),
      writeFile(join(workspace, 'report.yaml'), 'ready: true'),
      writeFile(join(workspace, 'program.exe'), 'executable fixture'),
    ]);
    await truncate(join(workspace, 'large.png'), 8 * 1024 * 1024 + 1);
    const fileUrl = pathToFileURL(join(workspace, 'report.yaml')).href;
    const messages = [{ id: 'one', role: 'assistant',
      text: `![Report](./图表.png) [Open](${fileUrl}) [Program](./program.exe)` },
    { id: 'two', role: 'assistant', text: '![Broken](./broken.png) ![Large](./large.png) ![Redirect](./redirect/external.png) ![Outside](../outside/external.png)',
      delivery: { files: [{ path: 'report.yaml' }] } }];
    const operations = await loadOperations({ async openPath(path) { opened.push(path); return ''; } });
    let subscribed = true;
    let reading;
    let host = {};
    const app = operations({ window: () => undefined, workspace: () => outside,
      hostProcess: () => host });
    const ops = app.operations({ clientId: 'client', context: { isClosed: () => false },
      isSubscribed: id => subscribed && id === 'conversation',
      owner: id => subscribed && id === 'conversation' ? { scope: 'original', generation: 'one' } : undefined,
      async request(action) {
        assert.equal(action.kind, 'file-message');
        if (reading) {
          if (++reading.count === 2) reading.started.resolve();
          await reading.release.promise;
        }
        const message = messages.find(row => row.id === action.messageId);
        return { fileMessage: message && { cwd: workspace, message } };
      } });
    const params = { threadId: 'conversation', sourceId: 'one' };
    const image = (source, sourceId = 'one') => ops['chrome/thread/image']({ ...params, sourceId, source });
    const open = (sourceKind, target) => ops['chrome/thread/openMessageFile']({ ...params, link: { sourceKind, target } });

    assert.equal((await image('./%E5%9B%BE%E8%A1%A8.png')).dataUrl, 'data:image/png;base64,' + pixel.toString('base64'));
    await assert.rejects(image('./%E5%9B%BE%E8%A1%A8.png', 'two'), /no longer available/u);
    for (const source of ['./broken.png', './large.png', './redirect/external.png', '../outside/external.png'])
      await assert.rejects(image(source, 'two'), /no longer available/u);
    assert.deepEqual(await open('file-url', fileUrl), { opened: true });
    assert.deepEqual(await open('markdown-uri', './program.exe'), { opened: false });
    assert.deepEqual(await ops['chrome/thread/openDelivery']({ ...params, source: 'report.yaml' }), { opened: false });
    assert.deepEqual(await ops['chrome/thread/openDelivery']({ ...params, sourceId: 'two', source: 'report.yaml' }), { opened: true });

    reading = { count: 0, started: Promise.withResolvers(), release: Promise.withResolvers() };
    const stalePreview = assert.rejects(image('./%E5%9B%BE%E8%A1%A8.png'), /no longer available/u);
    const staleOpen = open('file-url', fileUrl);
    await reading.started.promise;
    app.observeWorkspace({ externalWorkspaceEvent: true, source: 'chrome', sessionId: 'conversation', cwd: outside });
    reading.release.resolve();
    await stalePreview;
    assert.deepEqual(await staleOpen, { opened: false });

    reading = { count: 0, started: Promise.withResolvers(), release: Promise.withResolvers() };
    const retiredPreview = assert.rejects(image('./%E5%9B%BE%E8%A1%A8.png'), /no longer available/u);
    const retiredOpen = open('file-url', fileUrl);
    await reading.started.promise;
    host = {};
    reading.release.resolve();
    await retiredPreview;
    assert.deepEqual(await retiredOpen, { opened: false });

    subscribed = false;
    assert.deepEqual(await open('file-url', fileUrl), { opened: false });
    assert.deepEqual(opened, [join(workspace, 'report.yaml'), join(workspace, 'report.yaml')]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('Chrome revokes a lost Host browser grant and accepts the recovered generation on the same connection', async () => {
  const operations = await loadOperations();
  const thread = 'recovered-chrome-conversation';
  const previousOwner = { scope: 'original', generation: 'first' };
  const nextOwner = { scope: 'original', generation: 'second' };
  const grants = [];
  function child() {
    const replies = [];
    return { replies, connected: true, send(message) { replies.push(message); } };
  }
  const previousHost = child();
  const nextHost = child();
  let bound = previousOwner;
  const app = operations({ window: () => undefined, workspace: () => undefined,
    hostProcess: owner => owner.generation === 'first' ? previousHost : nextHost });
  const peer = { clientId: 'same-chrome-peer', owner: () => bound, context: { isClosed: () => false,
    async request(_method, params) { grants.push(params.grant); return { ok: true, result: 'Chrome page observed' }; } } };
  const event = (clientTurnId, runId) => ({ source: 'chrome', clientId: peer.clientId, sessionId: thread, clientTurnId, runId });
  app.prepare(peer, { browserGrant: 'original-browser-grant' }, { sessionId: thread, clientTurnId: 'first-turn' });
  app.observe(event('first-turn', 'first-native'), previousOwner);
  await app.browserJob(previousHost, { sessionId: thread, runId: 'first-native', deviceJob: 'old-proposal', step: 'prepare',
    callId: 'browser-call', input: { action: 'open' } });
  const { id: oldTicket } = previousHost.replies[0].proposal;

  previousHost.connected = false;
  app.hostLost(previousHost);
  bound = nextOwner;
  app.prepare(peer, { browserGrant: 'recovered-browser-grant' }, { sessionId: thread, clientTurnId: 'second-turn' });
  app.observe(event('second-turn', 'late-old-native'), previousOwner);
  app.observe(event('second-turn', 'second-native'), nextOwner);
  await app.browserJob(nextHost, { sessionId: thread, runId: 'second-native', deviceJob: 'rejected-ticket', step: 'execute',
    ticket: oldTicket, callId: 'browser-call' });
  assert.equal(nextHost.replies.at(-1).error.code, 'BROWSER_NOT_DISPATCHED');
  await app.browserJob(nextHost, { sessionId: thread, runId: 'second-native', deviceJob: 'fresh-view', step: 'prepare',
    callId: 'browser-call', input: { action: 'status' } });
  assert.deepEqual(grants, ['recovered-browser-grant']);
  assert.match(nextHost.replies.at(-1).result.text, /Chrome page observed/u);
  app.hostLost(nextHost);
});
