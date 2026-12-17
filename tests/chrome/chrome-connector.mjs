import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';
import WebSocket from 'ws';

const root = resolve(import.meta.dirname, '../..');
const manifest = JSON.parse(await readFile(resolve(root, 'plugins/chrome-extensions/browser-control/manifest.json'), 'utf8'));
const origin = 'chrome-extension://' + createHash('sha256').update(Buffer.from(manifest.key, 'base64'))
  .digest('hex').slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
const built = await build({
  entryPoints: [resolve(root, 'src/main/chrome/chromeConnector.ts')],
  platform: 'node', format: 'cjs', bundle: true, write: false, packages: 'external',
});
const compiled = { exports: {} };
new Function('require', 'module', 'exports', built.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { createChromeConnector } = compiled.exports;

function socket(pairing, extensionOrigin = origin) {
  return new WebSocket(pairing.endpoint.replace('http:', 'ws:') + '/browser-control', { origin: extensionOrigin });
}

const send = (peer, message) => peer.send(JSON.stringify(message));
const receive = async peer => JSON.parse((await once(peer, 'message'))[0].toString());

async function setup(t) {
  let change;
  const connector = createChromeConnector({ changed() { change?.(); } });
  t.after(() => connector.dispose());
  const pairing = await connector.startPairing();
  const peer = socket(pairing);
  await once(peer, 'open');
  const ready = receive(peer);
  send(peer, { type: 'pair', version: 2, code: pairing.code });
  assert.deepEqual(await ready, { type: 'paired', version: 2 });
  let published = [];
  let active;
  const revokePage = grant => { published = published.filter(page => page.grant !== grant); };
  peer.on('message', frame => {
    const request = JSON.parse(frame.toString());
    if (request.type !== 'tabs') return;
    const grants = request.candidates.filter(candidate => published.some(page => page.grant === candidate.grant &&
      page.document === candidate.document && (!candidate.requireActive || active === page.grant))).map(candidate => candidate.grant);
    send(peer, { type: 'reply', id: request.id, result: JSON.stringify(grants) });
  });
  const publish = async (page, pages = page ? [page] : []) => {
    const event = new Promise(resolveEvent => { change = resolveEvent; });
    published = pages;
    active = page?.grant;
    send(peer, { type: 'pages', pages, active, accessMode: 'selected' });
    await event;
    change = undefined;
  };
  return { connector, peer, publish, pairing, revokePage };
}

test('Chrome grants require the extension origin and consume the pairing code', { timeout: 5000 }, async t => {
  const connector = createChromeConnector();
  t.after(() => connector.dispose());
  const pairing = await connector.startPairing();
  assert.equal(await connector.startPairing(true), pairing);
  const intruder = socket(pairing, 'https://unrelated.example');
  await assert.rejects(once(intruder, 'open'));
  const wrong = socket(pairing);
  await once(wrong, 'open');
  const wrongClosed = once(wrong, 'close');
  send(wrong, { type: 'pair', version: 2, code: randomUUID().replaceAll('-', '') });
  await wrongClosed;
  assert.equal(connector.state().connected, false);

  const peer = socket(pairing);
  await once(peer, 'open');
  const ready = receive(peer);
  send(peer, { type: 'pair', version: 2, code: pairing.code });
  assert.equal((await ready).type, 'paired');
  assert.equal(connector.state().connected, true);
  await assert.rejects(once(socket(pairing), 'open'));
  const detached = once(peer, 'close');
  connector.revoke();
  assert.equal((await detached)[0], 4001);
  assert.equal(connector.state().connected, false);
  await assert.rejects(once(socket(pairing), 'open'));
});

test('Chrome approval binds to the shared document and gates text and navigation', { timeout: 5000 }, async t => {
  const { connector, peer, publish } = await setup(t);
  const initial = { grant: randomUUID(), document: randomUUID().replaceAll('-', '').toUpperCase(), url: 'https://example.test/start', title: 'First' };
  await publish(initial);
  await assert.rejects(connector.prepare({ action: 'navigate', url: 'https://example.test/?token=redacted' }));
  const input = { action: 'fill', ref: randomUUID() + '.1', text: 'Approve this content' };
  const prepared = connector.prepare(input);
  const probe = await receive(peer);
  assert.equal(probe.task.approved, false);
  assert.equal(probe.task.request.text, '');
  send(peer, { type: 'reply', id: probe.id, result: JSON.stringify({ label: 'Search', kind: 'field' }) });
  const initialTicket = await prepared;
  assert.ok(initialTicket.content.includes(input.text));

  const next = { ...initial, document: randomUUID(), url: 'https://example.test/new' };
  await publish(next);
  await assert.rejects(connector.execute(initialTicket.id), { code: 'BROWSER_NOT_DISPATCHED' });
  const snapshot = connector.prepare({ action: 'snapshot' });
  const snapshotProbe = await receive(peer);
  assert.equal(snapshotProbe.target.document, next.document);
  send(peer, { type: 'reply', id: snapshotProbe.id, result: 'ready' });
  const snapshotTicket = await snapshot;
  const executed = connector.execute(snapshotTicket.id);
  const approved = await receive(peer);
  assert.equal(approved.task.approved, true);
  send(peer, { type: 'reply', id: approved.id, result: 'Approved snapshot' });
  assert.deepEqual(JSON.parse(await executed), { text: 'Approved snapshot', targetId: next.grant, url: next.url, title: next.title });
  await assert.rejects(connector.execute(snapshotTicket.id), { code: 'BROWSER_NOT_DISPATCHED' });
});

test('Chrome creates a task tab only after approval and restricts its target to the same run', { timeout: 5000 }, async t => {
  const { connector, peer, publish, revokePage } = await setup(t);
  const runId = randomUUID();
  const url = 'https://example.test/new';
  const initial = { grant: randomUUID(), document: randomUUID(), url: 'https://example.test/start', title: 'First' };
  await publish(initial);
  const ticket = await connector.prepare({ action: 'open', url }, false, { runId });
  const request = receive(peer);
  const executing = connector.execute(ticket.id);
  const opening = await request;
  assert.equal(opening.type, 'open');
  assert.equal(opening.run, runId);
  const opened = { grant: randomUUID(), document: randomUUID(), url, title: 'New tab', taskRun: runId };
  await publish(opened, [initial, opened]);
  send(peer, { type: 'reply', id: opening.id, result: JSON.stringify({ targetId: opened.grant, url }) });
  assert.equal(JSON.parse(await executing).targetId, opened.grant);
  const outside = await connector.prepare({ action: 'tabs' }, false, { runId: randomUUID() });
  assert.deepEqual(JSON.parse(await connector.execute(outside.id)).tabs.map(tab => tab.targetId), [initial.grant]);
  const inside = await connector.prepare({ action: 'tabs' }, false, { runId });
  assert.deepEqual(JSON.parse(await connector.execute(inside.id)).tabs.map(tab => tab.targetId), [opened.grant]);
  const scheduled = { runId: randomUUID(), source: 'schedule' };
  const isolated = await connector.prepare({ action: 'tabs' }, false, scheduled);
  assert.deepEqual(JSON.parse(await connector.execute(isolated.id)).tabs, []);
  await assert.rejects(connector.prepare({ action: 'snapshot', targetId: initial.grant }, false, scheduled), { code: 'BROWSER_TARGET_UNAVAILABLE' });
  const acrossRevocation = await connector.prepare({ action: 'tabs' }, false, { runId });
  revokePage(initial.grant);
  assert.deepEqual(JSON.parse(await connector.execute(acrossRevocation.id)).tabs.map(tab => tab.targetId), [opened.grant]);
  const released = receive(peer);
  connector.finishRun(runId);
  assert.deepEqual(await released, { type: 'release', run: runId });
});

test('disconnecting after a writable Chrome request reports unknown and cannot replay it', { timeout: 5000 }, async t => {
  const { connector, peer, publish } = await setup(t);
  await publish({ grant: randomUUID(), document: randomUUID(), url: 'https://example.test/', title: 'Example' });
  const prepared = connector.prepare({ action: 'scroll', direction: 'down' });
  const probe = await receive(peer);
  send(peer, { type: 'reply', id: probe.id, result: 'ready' });
  const ticket = await prepared;
  const executed = connector.execute(ticket.id);
  const approved = await receive(peer);
  assert.equal(approved.task.approved, true);
  peer.terminate();
  await assert.rejects(executed, { code: 'TOOL_OUTCOME_UNKNOWN' });
  await assert.rejects(connector.execute(ticket.id), { code: 'BROWSER_NOT_DISPATCHED' });
});

test('a Chrome click receipt reports observed tabs without returning sensitive destinations or target grants', { timeout: 5000 }, async t => {
  const { connector, peer, publish } = await setup(t);
  const page = { grant: randomUUID(), document: randomUUID(), url: 'https://example.test/start', title: 'First' };
  await publish(page);
  const reply = receive(peer);
  const prepared = connector.prepare({ action: 'click', text: 'View report' });
  const probe = await reply;
  send(peer, { type: 'reply', id: probe.id, result: JSON.stringify({ label: 'View report', kind: 'button' }) });
  const ticket = await prepared;
  const click = receive(peer);
  const executed = connector.execute(ticket.id);
  const request = await click;
  assert.equal(request.task.approved, true);
  send(peer, { type: 'reply', id: request.id, result: JSON.stringify({
    clicked: true, trustedInput: true, openedTabs: [
      { url: 'https://example.test/report', title: 'Report', targetId: randomUUID() },
      { url: 'https://example.test/?token=private-fixture', title: 'Private' },
    ],
  }) });
  assert.deepEqual(JSON.parse(await executed), {
    clicked: true, trustedInput: true, openedTabs: [{ url: 'https://example.test/report', title: 'Report' }, {}],
  });
});

test('a Chrome turn keeps its chosen shared document when the active tab changes', { timeout: 5000 }, async t => {
  const { connector, publish } = await setup(t);
  const page = (name) => ({ grant: randomUUID(), document: randomUUID(), url: 'https://example.test/' + name, title: name });
  const first = page('first');
  const second = page('second');
  const job = { runId: randomUUID() };
  const list = async context => {
    const proposal = await connector.prepare({ action: 'tabs' }, false, context);
    return JSON.parse(await connector.execute(proposal.id)).tabs.map(tab => tab.targetId);
  };
  await publish(first, [first, second]);
  assert.deepEqual(await list(job), [first.grant]);
  await assert.rejects(connector.prepare({ action: 'snapshot', targetId: second.grant }, false, job),
    { code: 'BROWSER_TARGET_UNAVAILABLE' });
  await publish(second, [first, second]);
  assert.equal(connector.state().page.url, second.url);
  assert.deepEqual(await list(job), []);
  assert.deepEqual(await list({ runId: randomUUID() }), [second.grant]);
});
