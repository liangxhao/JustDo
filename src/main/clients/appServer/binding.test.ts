import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session';
import { ChromeActivityProjection } from '../../../host/chrome/chrome-activity.js';
import { rejectedChromeRequest, retryDelay } from '../../../host/chrome/chrome-request-retry.js';
import type { ExternalConversationCommand, ExternalConversationEvent, ExternalConversationNotification, ExternalThread } from '../../../shared/external-conversations.js';
import { PermissionMode, Status, type SessionView } from '../../../shared/protocol.js';
import type { NativeSessionSnapshot } from '../../../shared/native-session-reader.js';
import { partitionedConversations } from '../shared/partitioned-conversations.js';
import { ProductSessionCatalog } from '../shared/product-session-catalog.js';
import { createAppServerBinding, type AppServerBackend, type AppServerPeer } from './binding.js';
import { PeerApprovals } from './interactions.js';
import { createChromeAppServerBinding } from '../../chrome/chat-binding.js';
import { chromeDisplay } from '../../chrome/chat-projection.js';
import { historyTurns } from './projection.js';
import { AppServerConnection } from './protocol/appServerConnection.js';
import { isAppServerRecord } from './protocol/appServerProtocol.js';

test('historical product threads keep their source, exact receipts and profile ownership after a settings change', async t => {
  const root = await mkdtemp(join(tmpdir(), 'session-catalog-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = 'a'.repeat(64);
  const second = 'b'.repeat(64);
  const third = 'c'.repeat(64);
  const externalId = '10000000-1000-1000-1000-100000000001';
  const chromeId = '10000000-1000-1000-1000-100000000002';
  const ambiguousId = '10000000-1000-1000-1000-100000000003';
  const row = { source: 'external', title: 'Saved conversation', createdAt: 1, updatedAt: 2, hasMessages: true };
  const lastTurn = { clientTurnId: 'client-input', runId: 'native-input', outcome: 'completed' };
  const fixtures = [
    { scope: first, sessions: [{ ...row, id: externalId, externalTurn: lastTurn }, { ...row, id: ambiguousId }] },
    { scope: third, sessions: [{ ...row, id: chromeId, source: 'chrome' }, { ...row, id: ambiguousId }] },
  ];
  for (const profile of fixtures) {
    const home = join(root, profile.scope);
    await mkdir(home);
    await writeFile(join(home, 'active.json'), JSON.stringify({ sessions: profile.sessions }));
  }
  let owner = { scope: second, generation: 'live' };
  let busy = false;
  let onRead = () => {};
  const inspected: string[] = [];
  const commands: ExternalConversationCommand[] = [];
  const backend = partitionedConversations({
    catalog: new ProductSessionCatalog(root),
    binding: scope => scope && scope !== owner.scope ? undefined : owner,
    configuredScope: () => owner.scope,
    open: async () => undefined,
    command: async command => {
      commands.push(command);
      if (command.action.kind === 'list') return { ok: true, threads: [] };
      return { ok: false, code: busy ? 'busy' : 'not-found' };
    },
    native: () => ({
      async read(home, id, encoding, chrome) {
        inspected.push(basename(home));
        assert.equal(encoding, 'none');
        assert.equal(chrome, id === chromeId);
        onRead();
        const view: SessionView = { sessionId: id, status: Status.Ready, messages: [
          { id: 'native-input', role: 'user', text: 'Saved input' },
          { id: 'native-reply', role: 'assistant', text: 'Saved reply' },
        ] };
        return { thread: { ...row, id, model: 'previous-provider/model' }, view } satisfies NativeSessionSnapshot;
      },
      async preview(home, id) {
        assert.equal(basename(home), third);
        assert.equal(id, chromeId);
        return { name: 'original.png', mediaType: 'image/png', data: 'AA==' };
      },
    }),
  });
  function command(source: ExternalConversationCommand['source'], action: ExternalConversationCommand['action'],
    binding?: ExternalConversationCommand['binding']) {
    return backend.command({ type: 'externalConversation', source, clientId: 'test-owner', action, binding });
  }
  const listing = await command('external', { kind: 'list' });
  assert.ok(listing.ok);
  assert.deepEqual(listing.threads?.map(thread => thread.id), [externalId]);
  assert.deepEqual(inspected, []);
  const history = await command('external', { kind: 'read', sessionId: externalId });
  assert.ok(history.ok);
  assert.deepEqual(history.thread?.lastTurn, { ...lastTurn, executionSettled: true });
  assert.equal(history.view?.messages[1]?.text, 'Saved reply');
  assert.deepEqual(history.thread?.binding, { scope: first, readOnly: true });
  assert.deepEqual(await command('external', { kind: 'resume', sessionId: externalId }), { ok: false, code: 'profile-inactive' });
  assert.deepEqual(await command('external', { kind: 'read', sessionId: ambiguousId }), { ok: false, code: 'not-found' });
  assert.deepEqual(await command('chrome', { kind: 'read', sessionId: externalId }), { ok: false, code: 'not-found' });

  busy = true;
  assert.deepEqual(await command('external', { kind: 'read', sessionId: externalId }), { ok: false, code: 'busy' });
  assert.deepEqual(inspected, [first]);
  busy = false;
  const chrome = await command('chrome', { kind: 'resume', sessionId: chromeId });
  assert.ok(chrome.ok && chrome.thread?.binding);
  const preview = await command('chrome', { kind: 'preview', sessionId: chromeId, messageId: 'native-input', index: 0 }, chrome.thread.binding);
  assert.ok(preview.ok && preview.preview?.mediaType === 'image/png');
  assert.deepEqual(await command('chrome', { kind: 'resume', sessionId: chromeId, model: 'unowned-model' }, chrome.thread.binding),
    { ok: false, code: 'profile-inactive' });
  assert.deepEqual(await command('chrome', { kind: 'resume', sessionId: chromeId, cwd: root }, chrome.thread.binding),
    { ok: false, code: 'workspace-unavailable' });
  const previous = owner;
  owner = { ...owner, generation: 'restarted' };
  const before = commands.length;
  assert.deepEqual(await command('external', { kind: 'send', sessionId: externalId, text: 'Never submitted', clientTurnId: 'pending' }, previous),
    { ok: false, code: 'profile-inactive' });
  assert.equal(commands.length, before);
  onRead = () => { owner = { scope: first, generation: 'new-profile' }; };
  const stale = await command('external', { kind: 'read', sessionId: externalId });
  assert.equal(stale.ok, false);
});

test('scoped subscriptions retain only loaded owners and exact admissions release without stale cleanup', async () => {
  const primary = { scope: 'a'.repeat(64), generation: 'primary-generation' };
  const former = { scope: 'b'.repeat(64), generation: 'former-generation' };
  const primaryId = '10000000-1000-1000-1000-100000000001';
  const formerId = '10000000-1000-1000-1000-100000000002';
  const snapshot: NativeSessionSnapshot = { thread: {
    id: formerId, title: 'Former thread', hasMessages: true, createdAt: 1, updatedAt: 2,
  }, view: { sessionId: formerId, status: Status.Ready, messages: [{ id: 'old-input', role: 'user', text: 'Saved' }] } };
  const row = { ...snapshot.thread, scope: former.scope, source: 'chrome' as const, archived: false, home: 'C:/former' };
  const owners = new Map([[primary.scope, primary]]);
  const opens: string[] = [];
  const sends: string[] = [];
  const retained: string[] = [];
  const releases: string[] = [];
  const closed: string[] = [];
  const holds = new Set<string>();
  let retireFormer = false;
  const backend: AppServerBackend = {
    binding: (scope = primary.scope) => owners.get(scope),
    retain: owner => {
      assert(!holds.has(owner.scope));
      holds.add(owner.scope);
      retained.push(owner.scope);
      return () => {
        assert(holds.delete(owner.scope));
        releases.push(owner.scope);
        if (retireFormer && owner.scope === former.scope) owners.delete(owner.scope);
      };
    },
    models: owner => owner?.scope === former.scope ? [{ id: 'saved-model', name: 'Saved model', isDefault: true }] : [],
    subscribe: () => () => {},
    ...partitionedConversations({
      catalog: {
        list: async () => [row],
        get: async location => location.scope === row.scope && location.source === row.source && location.id === row.id ? row : undefined,
      },
      binding: (scope = primary.scope) => owners.get(scope),
      configuredScope: () => primary.scope,
      open: async scope => {
        opens.push(scope);
        if (scope === former.scope) owners.set(scope, former);
        return owners.get(scope);
      },
      native: () => ({ read: async () => snapshot, preview: async () => undefined }),
      command: async ({ action }, owner) => {
        const original = owner.scope === former.scope;
        const thread: ExternalThread = { ...snapshot.thread, id: original ? formerId : primaryId,
          source: 'chrome', model: original ? 'saved-model' : 'current-model', permissionMode: PermissionMode.Workspace,
          status: Status.Ready, title: original ? 'Live former thread' : 'Current thread' };
        if (action.kind === 'disconnect') {
          closed.push(owner.generation);
          return { ok: true };
        }
        if (action.kind === 'list') return { ok: true, threads: [thread] };
        if ('sessionId' in action && action.sessionId !== thread.id) return { ok: false, code: 'not-found' };
        if (action.kind === 'send') {
          assert(holds.has(owner.scope));
          assert.equal(action.model, 'saved-model');
          sends.push(owner.generation);
          return { ok: true, runId: 'native-run' };
        }
        return { ok: true, thread, view: snapshot.view };
      },
    }),
  };
  let peer: AppServerPeer | undefined;
  const frames: Record<string, unknown>[] = [];
  const connection = new AppServerConnection(context => createChromeAppServerBinding(backend, context, {
    home: 'C:/example', operations: value => { peer = value; return {}; },
  }), message => { if (isAppServerRecord(message)) frames.push(message); });
  try {
    await connection.receive({ id: 1, method: 'initialize', params: { clientInfo: { name: 'fixture', version: '1' } } });
    await connection.receive({ method: 'initialized' });
    await connection.receive({ id: 2, method: 'thread/read', params: { threadId: formerId } });
    assert.deepEqual((frames.at(-1)?.result as { thread: { chrome: object } }).thread.chrome,
      { activeTurn: null, readOnly: true });
    assert.deepEqual(opens, []);
    owners.set(former.scope, former);
    await connection.receive({ id: 9, method: 'thread/read', params: { threadId: formerId } });
    assert.deepEqual(retained, []);
    owners.delete(former.scope);
    await connection.receive({ id: 3, method: 'thread/resume', params: { threadId: formerId } });
    assert.equal(peer?.owner(formerId)?.generation, former.generation);
    assert.deepEqual(opens, [former.scope]);
    await connection.receive({ id: 7, method: 'model/list', params: { chrome: { threadId: formerId } } });
    assert.deepEqual((frames.at(-1)?.result as { data: { id: string }[] }).data.map(model => model.id), ['saved-model']);
    await connection.receive({ id: 8, method: 'model/list', params: {} });
    assert.deepEqual((frames.at(-1)?.result as { data: { id: string }[] }).data, []);
    await connection.receive({ id: 4, method: 'thread/list', params: {} });
    assert.ok((frames.at(-1)?.result as { data: { name: string }[] }).data.some(thread => thread.name === 'Live former thread'));
    await connection.receive({ id: 5, method: 'turn/start', params: {
      threadId: formerId, input: [{ type: 'text', text: 'Continue' }], model: 'saved-model',
    } });
    assert.deepEqual(sends, [former.generation]);
    await connection.receive({ id: 6, method: 'thread/resume', params: { threadId: primaryId } });
    assert.equal(peer?.owner(primaryId)?.generation, primary.generation);
    assert.deepEqual(retained, [former.scope, primary.scope]);
    await connection.receive({ id: 10, method: 'thread/unsubscribe', params: { threadId: formerId } });
    assert.equal(peer?.owner(formerId), undefined);
    assert.equal(peer?.owner(primaryId)?.generation, primary.generation);
    assert.deepEqual(releases, [former.scope]);
    retireFormer = true;
    assert.ok(peer);
    const boundPeer = peer;
    await boundPeer.withThreadOwner({ kind: 'resume', sessionId: formerId }, former.scope, async owner => {
      assert(holds.has(former.scope));
      const result = await boundPeer.request({ kind: 'send', sessionId: formerId, clientTurnId: 'direct-admission',
        model: 'saved-model', text: 'Direct admission without subscribing.' }, owner);
      assert.equal(result.runId, 'native-run');
      assert(holds.has(former.scope));
    });
    assert(!owners.has(former.scope));
    owners.set(former.scope, { ...former, generation: 'replacement-generation' });
    assert.deepEqual(sends, [former.generation, former.generation]);
    assert.deepEqual(retained, [former.scope, primary.scope, former.scope]);
    assert.deepEqual(releases, [former.scope, former.scope]);
    await connection.receive({ id: 11, method: 'thread/unsubscribe', params: { threadId: primaryId } });
    assert.deepEqual(releases, [former.scope, former.scope, primary.scope]);
    assert.deepEqual(closed, []);
  } finally { await connection.close(); }
  assert.deepEqual(closed, [primary.generation]);
  assert.deepEqual(releases, [former.scope, former.scope, primary.scope]);
});

test('routes authenticated Chrome app-server requests, publishes native deltas and waits for exact settlement', async () => {
  let observer: ((event: ExternalConversationNotification) => void) | undefined;
  const commands: ExternalConversationCommand[] = [];
  const thread: ExternalThread = {
    id: 'session', source: 'chrome', title: 'Session', cwd: 'C:/example', model: 'provider/model',
    permissionMode: PermissionMode.Workspace, createdAt: 1, updatedAt: 2, hasMessages: false, status: Status.Ready,
  };
  const backend: AppServerBackend = {
    command: async command => {
      assert.equal(command.source, 'chrome');
      commands.push(command);
      const { action } = command;
      if (action.kind === 'send') {
        assert.equal(action.text, 'Hello');
        return { ok: true, runId: 'native' };
      }
      return { ok: true, thread, view: { sessionId: thread.id, status: Status.Ready, messages: [] } };
    },
    models: () => [{ id: thread.model, name: 'Model', isDefault: true }],
    subscribe(listener) { observer = listener; return () => { observer = undefined; }; },
  };
  const sent: Record<string, unknown>[] = [];
  const connection = new AppServerConnection(context => createChromeAppServerBinding(backend, context, { home: 'C:/example' }), message => {
    if (isAppServerRecord(message)) sent.push(message);
  });
  try {
    await connection.receive({ id: 1, method: 'initialize', params: { clientInfo: { name: 'fixture', version: '1' } } });
    await connection.receive({ method: 'initialized' });
    await connection.receive({ id: 2, method: 'thread/start', params: {} });
    await connection.receive({ id: 3, method: 'turn/start',
      params: { threadId: thread.id, input: [{ type: 'text', text: 'Hello' }], chrome: { clientTurnId: 'public' } } });
    assert.ok(sent.find(message => message.id === 3)?.result);
    assert.ok(commands.some(command => command.action.kind === 'send'));
    assert.ok(!sent.some(message => message.method === 'turn/started'));
    await setImmediate();
    const owner = commands.find(command => command.action.kind === 'send')!.clientId;
    const event: ExternalConversationEvent = {
      externalConversationEvent: true, source: 'chrome', sessionId: thread.id, runId: 'native',
      clientTurnId: 'public', clientId: owner,
      view: { sessionId: thread.id, status: Status.Running, messages: [
        { id: 'native', role: 'user', text: 'Hello', timestamp: 1000 },
        { id: 'token', role: 'assistant', text: 'Good', timestamp: 2000, model: 'fixture-current-model' },
      ] },
    };
    observer?.(event);
    observer?.({ ...event, view: { ...event.view, status: Status.Ready, outcome: 'completed' } });
    assert.ok(sent.some(message => message.method === 'item/agentMessage/delta'));
    const stream = sent.find(message => message.method === 'chrome/thread/stream')?.params as
      { display?: ReturnType<typeof chromeDisplay> } | undefined;
    assert.deepEqual(stream?.display?.turns[0]?.items.map(item => item.display), [
      { timestampMs: 1000 }, { sourceId: 'token', timestampMs: 2000, modelName: 'fixture-current-model' },
    ]);
    assert.ok(!sent.some(message => message.method === 'turn/completed'));
    observer?.({ ...event, executionSettled: true, view: { ...event.view, status: Status.Ready, outcome: 'completed' } });
    assert.equal(sent.filter(message => message.method === 'turn/completed').length, 1);
    observer?.(event);
    assert.equal(sent.filter(message => message.method === 'turn/completed').length, 1);
  } finally {
    await connection.close();
  }
  assert.equal(observer, undefined);
  assert.deepEqual(commands.at(-1)?.action, { kind: 'disconnect', cancel: false });
});

test('Chrome projects native compaction brackets and todo receipts without changing app-server history', () => {
  const activity = new ChromeActivityProjection();
  const view: SessionView = { sessionId: 'session', status: Status.Running, messages: [
    { id: 'input', role: 'user', text: 'Continue' },
    { id: 'reply', role: 'assistant', text: 'Continuing' },
  ] };
  const display = (live: boolean) => chromeDisplay({ ...view, chromeActivity: activity.snapshot(live) });
  const lane = () => display(true).turns[0].items;
  const compactionId = 'compact-1' as SessionEvent<'compaction/start'>['data']['compactionId'];
  const start = { compactionId, turn: 4 };
  const seq = (value: number) => value as SessionSeq;
  activity.append({ type: 'compaction/start', seq: seq(10), time: 1200, data: start }, 'input');
  assert.deepEqual(display(true).activity, { stage: 'compacting', startedAt: 1200, lastAgentEventAt: 1200 });
  assert.deepEqual(lane().map(item => item.id), ['input', 'reply']);

  activity.append({ type: 'compaction/summary', seq: seq(11), time: 1201, data: {
    compactionId, provider: 'provider', model: 'summary-model', shadowedTokenCount: 40,
    shadowedRange: { start: seq(2), end: seq(3) }, shadowedSeqs: [seq(2), seq(3)],
    summary: [{ type: 'text', text: 'Safe checkpoint' }], rawOutput: [{ type: 'text', text: 'raw provider output' }],
    usage: { inputTokens: 12, outputTokens: 3 },
  } }, 'input');
  assert.equal(lane()[1].status, 'inProgress');
  assert.equal(display(false).turns[0].items[1].status, undefined);
  assert.deepEqual(lane()[1].rawMessage, { role: 'system', compaction: {
    kind: 'compaction', summary: 'Safe checkpoint', shadowedTokens: 40, usage: { inputTokens: 12, outputTokens: 3 },
  } });
  activity.append({ type: 'compaction/end', seq: seq(12), time: 1202, data: { ...start, turn: 5 } });
  assert.equal(display(true).activity?.stage, 'compacting');
  activity.append({ type: 'compaction/end', seq: seq(13), time: 1203, data: start });
  assert.equal(display(true).activity, undefined);
  assert.equal(lane()[1].status, 'completed');

  const tasks = [{ content: 'Investigate', status: 'in_progress' }, { content: 'Draft', status: 'pending' }] as const;
  activity.append({ type: 'todo/write', seq: seq(14), time: 1204, data: { todos: [...tasks] } }, 'input');
  activity.append({ type: 'todo/write', seq: seq(15), time: 1205, data: { todos: [] } }, 'reply');
  assert.deepEqual(lane().map(item => item.id), ['input', 'compaction:compact-1', 'todo:14', 'reply', 'todo:15']);
  assert.deepEqual(lane()[2].display, { kind: 'todo-progress', tasks });
  assert.deepEqual(lane()[4].display, { kind: 'todo-progress', tasks: [] });

  const failed = { compactionId: 'failed' as typeof compactionId, turn: null };
  activity.append({ type: 'compaction/start', seq: seq(16), time: 1206, data: failed }, 'reply');
  activity.append({ type: 'compaction/end', seq: seq(17), time: 1207, data: { ...failed, error: 'native error' } });
  assert.equal(display(true).activity, undefined);
  assert.equal(lane().at(-1)?.status, 'failed');
  assert.equal(JSON.stringify(lane()).includes('native error'), false);
  assert.deepEqual(historyTurns({ ...view, chromeActivity: activity.snapshot(false) }, []), historyTurns(view, []));
});

test('a Chrome retry requires a real provider rejection before any model output', () => {
  const rejection = { status: 429, code: 'RATE_LIMIT', message: 'Provider rejected the request' };
  const attempt = (data: SessionEvent<'assistant/attempt'>['data']['stream']): SessionEvent<'assistant/attempt'> =>
    ({ type: 'assistant/attempt', seq: 1 as SessionSeq, time: 100, data: { turn: 2, step: 1, stream: data } });
  const terminal = { type: 'chunk', time: 100, chunk: { type: 'finish', reason: { kind: 'error', failure: rejection } } } as const;
  assert.deepEqual(rejectedChromeRequest(attempt([terminal])), { turn: 2, step: 1 });
  assert.equal(rejectedChromeRequest(attempt([
    { type: 'chunk', time: 99, chunk: { type: 'block-start', index: 0, blockType: 'tool-call' } }, terminal,
  ])), undefined);
  assert.equal(retryDelay({ ...rejection, status: undefined }), undefined);
  assert.equal(retryDelay({ ...rejection, code: 'QUOTA' }), undefined);
  assert.equal(retryDelay({ ...rejection, providerRetryAfterMs: 31_000 }), undefined);
});

test('the native app-server cannot invoke or negotiate Chrome operations', async () => {
  const received: unknown[] = [];
  const backend: AppServerBackend = {
    command: async () => assert.fail('Unauthorized operation dispatched'),
    models: () => [],
    subscribe: () => () => {},
  };
  const connection = new AppServerConnection(context => createAppServerBinding({
    ...backend,
    command: async ({ action }) => action.kind === 'disconnect' ? { ok: true } : backend.command({
      action, type: 'externalConversation', source: 'external', clientId: 'test',
    }),
  }, context, { source: 'external', home: 'C:/example' }), message => received.push(message));
  try {
    await connection.receive({ id: 1, method: 'initialize', params: { clientInfo: { name: 'chrome-extension-sidepanel', version: '1' } } });
    await connection.receive({ method: 'initialized' });
    await connection.receive({ id: 2, method: 'chrome/workspace/select', params: {} });
    await connection.receive({ id: 3, method: 'thread/list', params: { chrome: {} } });
    assert.deepEqual(received.slice(1), [
      { id: 2, error: { code: -32601, message: 'Method not found.' } },
      { id: 3, error: { code: -32602, message: 'Chrome options are not available on this connection.' } },
    ]);
  } finally {
    await connection.close();
  }
});

test('thread display options are validated before creating or loading a thread', async () => {
  for (const source of ['external', 'chrome'] as const) {
    const actions: ExternalConversationCommand['action'][] = [];
    const thread: ExternalThread = {
      id: 'session', source, title: 'Session', model: 'provider/replacement',
      permissionMode: PermissionMode.Workspace, createdAt: 1, updatedAt: 2, hasMessages: true, status: Status.Ready,
    };
    const received: Record<string, unknown>[] = [];
    const backend: AppServerBackend = {
      command: async ({ action }) => {
        actions.push(action);
        return { ok: true, thread, view: { sessionId: thread.id, status: Status.Ready, messages: [] } };
      },
      models: () => [{ id: thread.model, name: 'Replacement', isDefault: true }],
      subscribe: () => () => {},
    };
    const home = 'C:/example';
    const connection = new AppServerConnection(context => source === 'chrome'
      ? createChromeAppServerBinding(backend, context, { home })
      : createAppServerBinding(backend, context, { source, home }), message => {
      if (isAppServerRecord(message)) received.push(message);
    });
    try {
      await connection.receive({ id: 1, method: 'initialize', params: { clientInfo: { name: 'fixture', version: '1' } } });
      await connection.receive({ method: 'initialized' });
      for (const [index, params] of [
        { includeTurns: 'yes' },
        { excludeTurns: 'yes' },
        { chrome: { includeDisplay: 'yes' } },
      ].entries()) {
        const id = 2 + index * 2;
        await connection.receive({ id, method: 'thread/start', params: { ...params, model: thread.model } });
        await connection.receive({ id: id + 1, method: 'thread/resume', params: { ...params, threadId: thread.id, model: thread.model } });
        for (const response of received.slice(-2)) {
          assert.ok(isAppServerRecord(response.error));
          assert.equal(response.error.code, -32602);
        }
      }
      await connection.receive({ id: 8, method: 'thread/loaded/list' });
      assert.deepEqual(received.at(-1)?.result, { data: [], nextCursor: null });
      assert.deepEqual(actions, []);
      await connection.receive({ id: 9, method: 'thread/resume', params: { threadId: thread.id, model: thread.model } });
      assert.deepEqual(actions, [{ kind: 'resume', sessionId: thread.id, model: thread.model }]);
      const opened = received.at(-1)?.result;
      assert.ok(isAppServerRecord(opened) && isAppServerRecord(opened.thread));
      assert.deepEqual(opened.thread.turns, []);
      if (source === 'chrome') {
        await connection.receive({ id: 10, method: 'chrome/composer/options', params: { threadId: thread.id } });
        const options = received.at(-1)?.result;
        assert.ok(isAppServerRecord(options));
        assert.equal(options.permissionMode, 'ask');
      }
    } finally {
      await connection.close();
    }
  }
});

test('concurrent opens reserve loaded-thread capacity before dispatch', async () => {
  let finishResume!: () => void;
  let markStarted!: () => void;
  const pendingResume = new Promise<void>(resolve => { finishResume = resolve; });
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const opened: string[] = [];
  const received: Record<string, unknown>[] = [];
  const connection = new AppServerConnection(context => createAppServerBinding({
    command: async ({ action }) => {
      if (action.kind === 'disconnect') return { ok: true };
      assert.equal(action.kind, 'resume');
      const { sessionId: id } = action;
      opened.push(id);
      if (id === 'waiting') {
        markStarted();
        await pendingResume;
      }
      return { ok: true, thread: { id, source: 'external', title: id, model: 'provider/model',
        permissionMode: PermissionMode.Workspace, createdAt: 1, updatedAt: 2, hasMessages: true, status: Status.Ready } };
    },
    models: () => [],
    subscribe: () => () => {},
  }, context, { source: 'external', home: 'C:/example' }), message => {
    if (isAppServerRecord(message)) received.push(message);
  });
  let opening: Promise<void> | undefined;
  try {
    await connection.receive({ id: 1, method: 'initialize', params: { clientInfo: { name: 'fixture', version: '1' } } });
    await connection.receive({ method: 'initialized' });
    for (let i = 0; i < 31; i++)
      await connection.receive({ id: i + 2, method: 'thread/resume', params: { threadId: 'session-' + i } });
    opening = connection.receive({ id: 33, method: 'thread/resume', params: { threadId: 'waiting' } });
    await started;
    await connection.receive({ id: 34, method: 'thread/resume', params: { threadId: 'extra', model: 'provider/replacement' } });
    await connection.receive({ id: 35, method: 'thread/start', params: {} });
    for (const response of received.slice(-2)) {
      assert.ok(isAppServerRecord(response.error));
      assert.equal(response.error.message, 'Too many loaded conversations.');
    }
    assert.equal(opened.length, 32);
    assert.equal(opened.at(-1), 'waiting');
    finishResume();
    await opening;
    assert.ok(received.find(response => response.id === 33)?.result);
  } finally {
    finishResume();
    await opening;
    await connection.close();
  }
});

test('Chrome reuses a session command only for the same verified plan after native approval', async () => {
  let decision = 'acceptForSession';
  let refuseNative = false;
  const requests: unknown[] = [];
  const prompts: Record<string, unknown>[] = [];
  const peer: AppServerPeer = {
    clientId: 'sending-sidepanel',
    context: { isClosed: () => false, getClientName: () => 'chrome-extension-sidepanel',
      isExperimentalApiEnabled: () => true, notify() {}, async request(_method, params) {
        prompts.push(params);
        return { decision };
      } },
    thread: async () => assert.fail('Opening a thread is unrelated to an approval'),
    observe: async () => assert.fail('Observing a thread is unrelated to an approval'),
    isSubscribed: () => true,
    isObserved: () => true,
    owner: () => undefined,
    withThreadOwner: async () => assert.fail('Opening a scoped owner is unrelated to an approval'),
    async request(action) {
      requests.push(action);
      if (refuseNative) throw new Error('Native request expired');
      return { ok: true };
    },
  };
  const approvals = new PeerApprovals(peer);
  const fingerprint = 'a'.repeat(64);
  const event = (run: string, hash = fingerprint, sessionId = 'conversation', clientId = peer.clientId): ExternalConversationEvent => ({
    externalConversationEvent: true, source: 'chrome', sessionId, runId: run, clientTurnId: 'turn-' + run, clientId,
    view: { sessionId, status: Status.Running, messages: [], approval: {
      id: 'approval-' + run, kind: 'command', content: 'Write-Output smoke', path: '.', commandFingerprint: hash,
    } },
  });

  await approvals.present(event('not-owner', fingerprint, 'conversation', 'observer'));
  assert.equal(prompts.length, 0);
  refuseNative = true;
  await assert.rejects(approvals.present(event('expired')), /expired/u);
  refuseNative = false;
  await approvals.present(event('approved'));
  assert.deepEqual(prompts.at(-1)?.availableDecisions, ['accept', 'acceptForSession', 'decline', 'cancel']);
  approvals.clearPending('conversation');
  await approvals.present(event('identical'));
  assert.equal(prompts.length, 2);
  assert.deepEqual(requests.at(-1), { kind: 'approve', sessionId: 'conversation', runId: 'identical', id: 'approval-identical', allow: true });

  decision = 'decline';
  await approvals.present(event('changed-plan', 'b'.repeat(64)));
  await approvals.present(event('different-conversation', fingerprint, 'elsewhere'));
  assert.equal(prompts.length, 4);
  approvals.revoke('conversation');
  decision = 'acceptForSession';
  await approvals.present(event('unverified', ''));
  assert.deepEqual(prompts.at(-1)?.availableDecisions, ['accept', 'decline', 'cancel']);
  assert.deepEqual(requests.at(-1), { kind: 'approve', sessionId: 'conversation', runId: 'unverified', id: 'approval-unverified', allow: false });
  await approvals.present(event('reopened'));
  assert.equal(prompts.length, 6);
  approvals.close();
});
