import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChromeExtensionStreamEvent } from '../../shared/chrome/chromeExtensionStream';
import type {
  AppServerBinding,
  AppServerConnectionContext,
} from '../clients/appServer/protocol/appServerProtocol';
import { AppServerErrorCode, AppServerNotificationMethod } from '../clients/appServer/protocol/appServerProtocol';
import { ChromeAppServerHub } from './chromeAppServerBinding';
import { ChromeAppServerMethod, ChromeAppServerNotificationMethod } from './chromeAppServerProtocol';
import type { ChromeExtensionChatApi, ChromeExtensionTurnState } from './chromeAppServerTypes';
import { ChromeBrowserTargetUnavailableError } from './chromeBrowserTurns';

const hubs: ChromeAppServerHub[] = [];
afterEach(async () => {
  for (const hub of hubs.splice(0)) await hub.stop();
  vi.useRealTimers();
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => {
    resolve = accept;
  });
  return { promise, resolve };
};
const microtasks = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
};

function fixture() {
  vi.useFakeTimers();
  const thread = {
    id: 'one',
    title: 'Browser',
    cwd: '/workspace',
    permissionMode: 'ask' as const,
    modelRef: 'provider/default',
    status: 'running',
    createdAt: 1,
    updatedAt: 1,
  };
  const turn = { id: '11111111-1111-4111-8111-111111111111', status: 'unknown' as const, executionSettled: false };
  const api: ChromeExtensionChatApi = {
    listSessions: vi.fn(() => [thread]),
    readThreadStatus: vi.fn(id => id === thread.id ? thread.status : undefined),
    startThread: vi.fn(async () => thread),
    subscribeThreadEvents: vi.fn(async () => vi.fn()),
    getMessages: vi.fn(async () => [{ role: 'user', text: 'Input' }]),
    getComposerOptions: vi.fn(async () => ({ models: [], permissionMode: 'ask' })),
    getComposerCatalog: vi.fn(async () => [{ key: 'help', name: 'help', description: 'List commands.' }]),
    compactThread: vi.fn(async (_threadId, operationId) => ({ operationId, status: 'pending' })),
    readThreadCompaction: vi.fn(async (_threadId, operationId) => ({ operationId, status: 'completed' })),
    getModels: vi.fn(async () => [{ id: 'provider/default', name: 'Default', isDefault: true }]),
    getThreadRuntimeStatus: vi.fn(async () => ({ known: true, running: true })),
    consumeTurnError: vi.fn(),
    getTurnState: vi.fn(async () => turn),
    sendMessage: vi.fn(async () => ({ sessionId: thread.id, runId: turn.id })),
    interruptThread: vi.fn(async () => {}),
  };
  const hub = new ChromeAppServerHub(api, 'test');
  hub.activate();
  hubs.push(hub);
  const connect = (request?: AppServerConnectionContext['request'], clientName?: string) => {
    let closed = false;
    const notify = vi.fn();
    const context: AppServerConnectionContext = {
      isClosed: () => closed, notify, ...(request ? { request } : {}),
      ...(clientName ? { getClientName: () => clientName } : {}),
    };
    const binding = hub.connect(context);
    return {
      binding,
      notify,
      context,
      detach: async () => {
        closed = true;
        await binding.onDisconnect();
      },
    };
  };
  const createDailyTarget = vi.fn(() => ({ execute: vi.fn() }));
  return { api, hub, thread, turn, connect, createDailyTarget };
}

describe('Chrome composer catalog', () => {
  it('reads a new draft or an existing Chrome thread without starting a conversation', async () => {
    const { api, connect, thread } = fixture();
    const { binding } = connect();
    const readCatalog = binding.extensions![ChromeAppServerMethod.ComposerCatalog];

    await expect(readCatalog({})).resolves.toMatchObject({ commands: [{ name: 'help' }] });
    await expect(readCatalog({ threadId: thread.id })).rejects.toThrow('Subscribe to the conversation');
    await binding.threads.resume!({ threadId: thread.id, excludeTurns: true });
    await expect(readCatalog({ threadId: thread.id })).resolves.toMatchObject({ commands: [{ name: 'help' }] });

    expect(api.getComposerCatalog).toHaveBeenNthCalledWith(1, undefined, expect.any(Function));
    expect(api.getComposerCatalog).toHaveBeenNthCalledWith(2, thread.id, expect.any(Function));
    expect(api.startThread).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it.each([{ threadId: null }, { threadId: ' ' }, { threadId: 8 }, { sessionKey: 'agent:main:session' }])(
    'rejects unexpected or invalid catalog scope %j',
    async input => {
      const { api, connect } = fixture();
      const readCatalog = connect().binding.extensions![ChromeAppServerMethod.ComposerCatalog];

      await expect(readCatalog(input)).rejects.toMatchObject({ code: AppServerErrorCode.InvalidParams });
      expect(api.getComposerCatalog).not.toHaveBeenCalled();
    },
  );

  it('drops a late catalog reply after the conversation subscription leaves', async () => {
    const { api, connect, thread } = fixture();
    const { binding } = connect();
    await binding.threads.resume!({ threadId: thread.id, excludeTurns: true });
    const reply = deferred<[]>();
    vi.mocked(api.getComposerCatalog!).mockReturnValueOnce(reply.promise);
    const pending = binding.extensions![ChromeAppServerMethod.ComposerCatalog]({ threadId: thread.id });
    await binding.threads.unsubscribe!({ threadId: thread.id });
    reply.resolve([]);

    await expect(pending).rejects.toThrow('Subscribe to the conversation');
  });

  it('drops a late new-draft catalog reply after disconnect', async () => {
    const { api, connect } = fixture();
    const original = connect();
    const reply = deferred<[]>();
    vi.mocked(api.getComposerCatalog!).mockReturnValueOnce(reply.promise);
    const pending = original.binding.extensions![ChromeAppServerMethod.ComposerCatalog]({});
    await original.detach();
    const replacement = connect();
    reply.resolve([]);

    await expect(pending).rejects.toThrow('Connection closed.');
    await expect(replacement.binding.extensions![ChromeAppServerMethod.ComposerCatalog]({}))
      .resolves.toMatchObject({ commands: [{ name: 'help' }] });
  });
});

describe('Chrome thread compaction', () => {
  const operationId = '11111111-1111-4111-8111-111111111111';

  it('requires a subscription and only admits a thread plus operation UUID', async () => {
    const { api, connect, thread } = fixture();
    const { binding } = connect();
    const start = binding.extensions![ChromeAppServerMethod.ThreadCompact];
    const read = binding.extensions![ChromeAppServerMethod.ThreadCompactionStatus];
    const target = { threadId: thread.id, operationId };
    await expect(start(target)).rejects.toMatchObject({ data: { requestSent: false } });
    await binding.threads.resume!({ threadId: thread.id, excludeTurns: true });
    await expect(start({ ...target, maxLines: 1 })).rejects.toMatchObject({ data: { requestSent: false } });
    expect(api.compactThread).not.toHaveBeenCalled();

    await expect(start(target)).resolves.toEqual({ operationId, status: 'pending' });
    await expect(read(target)).resolves.toEqual({ operationId, status: 'completed' });
    expect(api.compactThread).toHaveBeenCalledWith(thread.id, operationId, expect.any(Function));
    expect(api.readThreadCompaction).toHaveBeenCalledWith(thread.id, operationId, expect.any(Function));
  });

  it('preserves ambiguous start errors and only offers recovery to a subscribed peer', async () => {
    const { api, connect, thread } = fixture();
    const { binding } = connect();
    const options = binding.extensions![ChromeAppServerMethod.ComposerOptions];
    const target = { threadId: thread.id, operationId };
    const pendingCompaction = { operationId, status: 'unknown' as const };
    vi.mocked(api.getComposerOptions).mockResolvedValue({ models: [], permissionMode: 'ask', pendingCompaction });

    await expect(options(target)).resolves.not.toHaveProperty('pendingCompaction');
    await binding.threads.resume!({ threadId: thread.id, excludeTurns: true });
    await expect(options(target)).resolves.toMatchObject({ pendingCompaction });

    const ambiguous = new Error('Connection lost');
    vi.mocked(api.compactThread!).mockRejectedValueOnce(ambiguous);
    await expect(binding.extensions![ChromeAppServerMethod.ThreadCompact](target)).rejects.toBe(ambiguous);
  });
});

const pendingOperation = async (
  f: ReturnType<typeof fixture>,
  binding: AppServerBinding,
  kind: string,
) => {
  const gate = deferred<never>();
  let running: ReturnType<NonNullable<AppServerBinding['threads']['read']>>;
  if (kind === 'start') {
    vi.mocked(f.api.sendMessage).mockReturnValueOnce(gate.promise);
    running = binding.turns.start({ threadId: 'one', input: [{ type: 'text', text: 'Input' }], chrome: { clientTurnId: f.turn.id } });
  } else if (kind === 'read') {
    vi.mocked(f.api.getTurnState).mockReturnValueOnce(gate.promise);
    running = binding.threads.read!({ threadId: 'one', chrome: { turnId: f.turn.id } });
  } else {
    vi.mocked(f.api.interruptThread).mockReturnValueOnce(gate.promise);
    running = binding.turns.interrupt({ threadId: 'one', turnId: f.turn.id });
  }
  await microtasks();
  if (kind === 'start') expect(f.api.sendMessage).toHaveBeenCalledOnce();
  else if (kind === 'read') expect(f.api.getTurnState).toHaveBeenCalledOnce();
  else expect(f.api.interruptThread).toHaveBeenCalledOnce();
  return {
    running,
    release: () =>
      gate.resolve(
        (kind === 'start'
          ? { sessionId: 'one', runId: f.turn.id }
          : kind === 'read'
            ? f.turn
            : undefined) as never,
      ),
  };
};

describe('browser app-server observation lifecycle', () => {
  it('resolves a selected Chrome conversation independently of its page while respecting the draft filter', async () => {
    const f = fixture();
    const older = { ...f.thread, id: 'older', title: 'Archive', updatedAt: 1000 };
    const recent = { ...f.thread, id: 'recent', updatedAt: 2000 };
    const draft = { ...f.thread, id: 'draft' };
    vi.mocked(f.api.listSessions).mockImplementation(options => options?.excludePendingFirstSend
      ? [older, recent] : [older, recent, draft]);
    const { binding } = f.connect();
    const list = (selectedThreadId: string) => binding.threads.list!({
      limit: 1, sortKey: 'updated_at', chrome: { excludePendingFirstSend: true, selectedThreadId },
    });

    await expect(list(older.id)).resolves.toMatchObject({
      data: [{ id: recent.id }], nextCursor: expect.any(String),
      chrome: { selectedThread: { id: older.id, name: older.title, cwd: older.cwd } },
    });
    await expect(list(draft.id)).resolves.toMatchObject({ chrome: { selectedThread: null } });
    await expect(list('other-source-or-deleted')).resolves.toMatchObject({ chrome: { selectedThread: null } });
    expect(f.api.getMessages).not.toHaveBeenCalled();
  });

  it('waits for the exact side-panel send receipt and sends browser actions only to its sending peer', async () => {
    const f = fixture();
    const native = {
      sessionKey: 'agent:main:chrome:one', nativeSessionId: 'physical-session',
      lifecycleRevision: 'revision-one', clientGeneration: 1,
    };
    const nativeRunId = 'native-run-alias';
    const accepted = deferred<void>();
    vi.mocked(f.api.sendMessage).mockImplementation(async (_request, hooks) => {
      hooks?.finalSyncAdmission?.(native);
      await accepted.promise;
      hooks?.onNativeAccepted?.({ ...native, clientTurnId: f.turn.id, nativeRunId });
      return { sessionId: 'one', runId: f.turn.id, nativeRunId };
    });
    const request = vi.fn(async () => ({
      ok: true, result: {
        text: 'shared page',
        url: 'https://example.test/page?access_token=private&view=compact',
        requestedUrl: 'https://example.test/#/return?code=private',
        tabs: [{ url: 'https://example.test/?ticket=private' }],
      },
    }));
    const peer = f.connect(request);
    const unrelated = vi.fn(async () => ({ ok: true, result: {} }));
    f.connect(unrelated);
    const start = peer.binding.turns.start({
      threadId: 'one',
      input: [{ type: 'text', text: 'Read the current Chrome tab' }],
      chrome: { clientTurnId: f.turn.id, browserGrant: '11111111-1111-4111-8111-111111111111' },
    });
    await microtasks();
    const run = {
      sessionKey: native.sessionKey, sessionId: native.nativeSessionId, runId: nativeRunId,
      lifecycleRevision: native.lifecycleRevision, trigger: 'user' as const, workspaceDir: '/workspace',
    };
    expect(f.hub.resolveBrowserTurn({ ...run, lifecycleRevision: 'different' })).toBeUndefined();
    const signal = new AbortController().signal;
    const action = f.hub.resolveBrowserTurn(run)!({ action: 'text' }, signal);
    const guessedRun = { ...run, runId: f.turn.id };
    const rejected = expect(f.hub.resolveBrowserTurn(guessedRun)!({ action: 'text' }, signal))
      .rejects.toThrow('did not confirm this browser turn');
    expect(request).not.toHaveBeenCalled();
    accepted.resolve();
    await start;
    await rejected;
    expect(f.hub.resolveBrowserTurn(guessedRun)).toBeUndefined();
    await expect(action).resolves.toEqual({
      text: 'shared page',
      url: 'https://example.test/page?access_token=%5BREDACTED%5D&view=compact',
      requestedUrl: 'https://example.test/#/return?code=%5BREDACTED%5D',
      tabs: [{ url: 'https://example.test/?ticket=%5BREDACTED%5D' }],
    });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      ChromeAppServerMethod.BrowserAction,
      { threadId: 'one', grant: '11111111-1111-4111-8111-111111111111', command: { action: 'text' } },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(unrelated).not.toHaveBeenCalled();
    await peer.detach();
    expect(f.hub.resolveBrowserTurn(run)).toBeUndefined();
  });

  it('moves the same Chrome grant only to a verified retry successor after its receipt', async () => {
    const f = fixture();
    const native = {
      sessionKey: 'agent:main:chrome:one', nativeSessionId: 'physical-session',
      lifecycleRevision: 'revision-one', clientGeneration: 1,
    };
    vi.mocked(f.api.sendMessage).mockImplementation(async (_request, hooks) => {
      hooks?.finalSyncAdmission?.(native);
      hooks?.onNativeAccepted?.({ ...native, clientTurnId: f.turn.id, nativeRunId: f.turn.id });
      return { sessionId: 'one', runId: f.turn.id };
    });
    const request = vi.fn(async () => ({ ok: true, result: { text: 'current page' } }));
    const peer = f.connect(request);
    const grant = '11111111-1111-4111-8111-111111111111';
    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Read the current tab' }],
      chrome: { clientTurnId: f.turn.id, browserGrant: grant },
    });
    const retry = vi.mocked(f.api.sendMessage).mock.calls[0][1]!.browserRetry!;
    const initialRun = {
      sessionKey: native.sessionKey, sessionId: native.nativeSessionId, runId: f.turn.id,
      lifecycleRevision: native.lifecycleRevision, trigger: 'user' as const, workspaceDir: '/workspace',
    };
    const next = { ...native, predecessorRunId: f.turn.id, runId: 'native-retry', attempt: 1 };
    const nextRun = { ...initialRun, runId: next.runId };
    const initialExecution = f.hub.resolveBrowserTurn(initialRun)!;
    const signal = new AbortController().signal;
    const command = { action: 'text' };
    retry.prepareSuccessor({ ...next, clientGeneration: 2 });
    expect(f.hub.resolveBrowserTurn(nextRun)).toBeUndefined();
    retry.prepareSuccessor(next);
    expect(f.hub.resolveBrowserTurn(initialRun)).toBeUndefined();
    await expect(initialExecution(command, signal)).rejects.toThrow('grant expired');
    const operation = f.hub.resolveBrowserTurn(nextRun)!(command, signal);
    retry.confirmSuccessor('different-native-run');
    await microtasks();
    expect(request).not.toHaveBeenCalled();
    retry.confirmSuccessor(next.runId);
    await expect(operation).resolves.toEqual({ text: 'current page' });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      ChromeAppServerMethod.BrowserAction, { threadId: 'one', grant, command },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const rejected = { ...native, predecessorRunId: next.runId, runId: 'rejected-retry', attempt: 2 };
    retry.prepareSuccessor(rejected);
    retry.rejectSuccessor(rejected.runId);
    expect(f.hub.resolveBrowserTurn({ ...initialRun, runId: rejected.runId })).toBeUndefined();
  });

  it('uses a paired extension background peer for a desktop task and closes its single-tab grant', async () => {
    const f = fixture();
    const request = vi.fn(async (method: string) => method === ChromeAppServerMethod.BrowserClaim
      ? { ok: true, grant: 'desktop-grant' }
      : { ok: true, result: { snapshot: 'granted page' } });
    const peer = f.connect(request, 'browser-web-launch-background');
    const registration = peer.binding.extensions![ChromeAppServerMethod.BrowserRegister];
    await registration({ connected: true });
    const target = await f.hub.claimDesktopBrowser('one', new AbortController().signal, f.createDailyTarget);
    expect(target).toBeDefined();
    await expect(target!.execute({ action: 'snapshot' }, new AbortController().signal))
      .resolves.toEqual({ snapshot: 'granted page' });
    await target!.close?.();
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      ChromeAppServerMethod.BrowserClaim, ChromeAppServerMethod.BrowserAction, ChromeAppServerMethod.BrowserRelease,
    ]);
  });

  it('distinguishes a lost Chrome write reply from an explicit rejection without replaying it', async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    const request = vi.fn()
      .mockResolvedValueOnce({ ok: true, grant: 'desktop-grant' })
      .mockResolvedValueOnce({ ok: false, error: 'The reference expired.' })
      .mockRejectedValueOnce(new Error('Client request timed out.'));
    const peer = f.connect(request, 'browser-web-launch-background');
    await peer.binding.extensions![ChromeAppServerMethod.BrowserRegister]({ connected: true });
    const target = await f.hub.claimDesktopBrowser('one', signal, f.createDailyTarget);
    const click = { action: 'act', request: { kind: 'click', ref: 'e1' } };
    await expect(target!.execute(click, signal)).rejects.toThrow('The reference expired.');
    await expect(target!.execute(click, signal)).rejects.toThrow('Check the page before trying again.');
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('permits daily Chrome fallback on a lost connection while enforcing the extension tab decision', async () => {
    const f = fixture();
    const signal = new AbortController().signal;
    const request = vi.fn<NonNullable<AppServerConnectionContext['request']>>()
      .mockResolvedValueOnce({ ok: false, error: 'Share a tab in Chrome.' })
      .mockResolvedValueOnce({ ok: false, code: 'connection-unavailable', error: 'Connection expired.' });
    await expect(f.hub.claimDesktopBrowser('one', signal, f.createDailyTarget)).resolves.toBeUndefined();

    const peer = f.connect(request, 'browser-web-launch-background');
    await peer.binding.extensions![ChromeAppServerMethod.BrowserRegister]({ connected: true });
    await expect(f.hub.claimDesktopBrowser('one', signal, f.createDailyTarget)).rejects.toThrow('Share a tab in Chrome.');
    await expect(f.hub.claimDesktopBrowser('one', signal, f.createDailyTarget)).resolves.toBeUndefined();
  });

  it.each([
    { action: 'status', result: { enabled: true, running: true, browser: 'chrome', connection: 'extension' } },
    { action: 'tabs', result: { ok: true, tabs: [], tabCount: 0 } },
  ])('falls back before dispatch when the desktop extension disconnects after unbound $action', async ({ action, result }) => {
    const f = fixture();
    const request = vi.fn<NonNullable<AppServerConnectionContext['request']>>()
      .mockResolvedValueOnce({ ok: true, grant: 'desktop-grant' })
      .mockResolvedValueOnce({ ok: true, result });
    const peer = f.connect(request, 'browser-web-launch-background');
    await peer.binding.extensions![ChromeAppServerMethod.BrowserRegister]({ connected: true });
    const open = { action: 'open', url: 'https://example.test/' };
    const daily = {
      execute: vi.fn(async () => ({ ok: true, targetId: 'daily-tab' })),
      close: vi.fn(),
    };
    const createDailyTarget = vi.fn(() => daily);
    const signal = new AbortController().signal;
    const target = await f.hub.claimDesktopBrowser('one', signal, createDailyTarget);

    await expect(target!.execute({ action }, signal)).resolves.toEqual(result);
    expect(createDailyTarget).not.toHaveBeenCalled();
    await peer.detach();
    await expect(target!.execute(open, AbortSignal.abort())).rejects.toThrow();
    expect(createDailyTarget).not.toHaveBeenCalled();
    await expect(target!.execute(open, signal)).resolves.toEqual({ ok: true, targetId: 'daily-tab' });
    expect(daily.execute).toHaveBeenCalledWith(open, signal);
    expect(createDailyTarget).toHaveBeenCalledOnce();
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      ChromeAppServerMethod.BrowserClaim,
      ChromeAppServerMethod.BrowserAction,
    ]);
    await target!.close?.();
    expect(daily.close).toHaveBeenCalledOnce();
  });

  it('keeps the extension route after listing a shared Chrome tab', async () => {
    const f = fixture();
    const list = { ok: true, tabs: [{ targetId: 'shared-tab' }] };
    const request = vi.fn<NonNullable<AppServerConnectionContext['request']>>()
      .mockResolvedValueOnce({ ok: true, grant: 'desktop-grant' })
      .mockResolvedValueOnce({ ok: true, result: list });
    const peer = f.connect(request, 'browser-web-launch-background');
    await peer.binding.extensions![ChromeAppServerMethod.BrowserRegister]({ connected: true });
    const signal = new AbortController().signal;
    const target = await f.hub.claimDesktopBrowser('one', signal, f.createDailyTarget);
    await expect(target!.execute({ action: 'tabs' }, signal)).resolves.toEqual(list);

    await peer.detach();
    await expect(target!.execute({ action: 'snapshot', targetId: 'shared-tab' }, signal)).rejects.toThrow();
    expect(f.createDailyTarget).not.toHaveBeenCalled();
  });

  it('keeps the desktop extension route after an unconfirmed page request', async () => {
    const f = fixture();
    const request = vi.fn<NonNullable<AppServerConnectionContext['request']>>()
      .mockResolvedValueOnce({ ok: true, grant: 'desktop-grant' })
      .mockRejectedValueOnce(new Error('Client request timed out.'))
      .mockResolvedValueOnce({ ok: false, code: 'connection-unavailable', error: 'Reconnect Chrome.' });
    const peer = f.connect(request, 'browser-web-launch-background');
    const register = peer.binding.extensions![ChromeAppServerMethod.BrowserRegister];
    await register({ connected: true });
    const signal = new AbortController().signal;
    const target = await f.hub.claimDesktopBrowser('one', signal, f.createDailyTarget);
    const open = { action: 'open', url: 'https://example.test/' };

    await expect(target!.execute(open, signal)).rejects.toThrow('Check the page before trying again.');
    await expect(target!.execute({ action: 'tabs' }, signal)).rejects.toThrow('Reconnect Chrome.');
    await register({ connected: false });
    await expect(target!.execute({ action: 'tabs' }, signal)).rejects.toThrow('connection changed');
    expect(f.createDailyTarget).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('uses daily Chrome when the relay explicitly rejects the first page action before dispatch', async () => {
    const f = fixture();
    const relayReply = deferred<{ ok: false; code: string }>();
    const request = vi.fn<NonNullable<AppServerConnectionContext['request']>>()
      .mockResolvedValueOnce({ ok: true, grant: 'desktop-grant' })
      .mockResolvedValueOnce({ ok: false, code: 'target-unavailable', error: 'Share an eligible Chrome tab.' })
      .mockReturnValueOnce(relayReply.promise);
    const peer = f.connect(request, 'browser-web-launch-background');
    const register = peer.binding.extensions![ChromeAppServerMethod.BrowserRegister];
    await register({ connected: true });
    const signal = new AbortController().signal;
    const daily = { execute: vi.fn(async () => ({ ok: true, targetId: 'daily-tab' })) };
    const createDailyTarget = vi.fn(() => daily);
    const target = await f.hub.claimDesktopBrowser('one', signal, createDailyTarget);
    const open = { action: 'open', url: 'https://example.test/' };

    await expect(target!.execute({ action: 'snapshot' }, signal)).rejects.toBeInstanceOf(ChromeBrowserTargetUnavailableError);
    expect(createDailyTarget).not.toHaveBeenCalled();
    const result = target!.execute(open, signal);
    expect(createDailyTarget).not.toHaveBeenCalled();
    await register({ connected: false });
    relayReply.resolve({ ok: false, code: 'connection-unavailable' });

    await expect(result).resolves.toEqual({ ok: true, targetId: 'daily-tab' });
    expect(daily.execute).toHaveBeenCalledExactlyOnceWith(open, signal);
    expect(createDailyTarget).toHaveBeenCalledOnce();
  });

  it('sends detached website draft text with slash command interpretation disabled', async () => {
    const f = fixture();
    const peer = f.connect();
    await peer.binding.turns.start({
      threadId: 'one',
      input: [{ type: 'text', text: '/compact' }],
      chrome: { clientTurnId: f.turn.id, interpretSlashCommands: false },
    });
    expect(f.api.sendMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: '/compact' }),
      expect.objectContaining({ interpretSlashCommands: false }),
    );
  });

  it('prepares standard image-only input and withdraws only its sender approval scope on unsubscribe', async () => {
    const f = fixture();
    Object.assign(f.api, { supportsClientApprovals: true });
    const peer = f.connect(vi.fn(async () => ({ decision: 'decline' })));
    const created = await peer.binding.threads.start({});
    expect(created).toHaveProperty('approvalPolicy', 'on-request');
    const url = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6tmAAAAAASUVORK5CYII=';
    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'image', url }], chrome: { clientTurnId: f.turn.id },
    });
    const [sent, trusted] = vi.mocked(f.api.sendMessage).mock.calls[0];
    expect(sent.message).toBe('');
    expect(sent.attachments).toEqual([{ name: 'image-1.png', mimeType: 'image/png', base64Data: url.split(',')[1] }]);
    expect(trusted?.approvals?.context).toBe(peer.context);
    expect(trusted?.approvals?.signal.aborted).toBe(false);
    expect(trusted?.approvals?.scope).toBeDefined();
    trusted?.assertCurrent();
    await peer.binding.threads.unsubscribe!({ threadId: 'one' });
    expect(trusted?.approvals?.signal.aborted).toBe(true);
    expect(() => trusted?.assertCurrent()).toThrow('ownership changed');
    expect(f.api.interruptThread).not.toHaveBeenCalled();
  });

  it('preserves document-only browser input without adding text and keeps standard local paths disabled', async () => {
    const f = fixture();
    const peer = f.connect();
    const file = { name: 'note.txt', mimeType: 'text/plain', base64Data: 'bm90ZQ==' };
    await peer.binding.turns.start({ threadId: 'one', input: [], chrome: { attachments: [file], clientTurnId: f.turn.id } });
    expect(f.api.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ message: '', attachments: [file] }),
      expect.objectContaining({ assertCurrent: expect.any(Function) }));
    vi.mocked(f.api.sendMessage).mockClear();
    for (const input of [[], [{ type: 'localImage', path: 'local.png' }], [{ type: 'text', text: 'a'.repeat(32_001) }]])
      await expect(peer.binding.turns.start({ threadId: 'one', input })).rejects.toMatchObject({ code: -32602, requestSent: false });
    expect(f.api.sendMessage).not.toHaveBeenCalled();
  });

  it.each(['start', 'interrupt'])(
    'does not restart observation from a late %s receipt after full stop and reactivation',
    async kind => {
      const f = fixture();
      const old = f.connect();
      const pending = await pendingOperation(f, old.binding, kind);
      await old.detach();
      await f.hub.stop();
      const historyReads = vi.mocked(f.api.getMessages).mock.calls.length;
      f.hub.activate();
      const replacement = f.connect();
      pending.release();
      const result = await pending.running;
      await microtasks();
      if (kind === 'start')
        expect(result).toMatchObject({
          turn: { id: f.turn.id, status: 'inProgress' }, chrome: { activeTurn: { executionSettled: false } },
        });
      expect(f.api.getMessages).toHaveBeenCalledTimes(historyReads);
      expect(vi.getTimerCount()).toBe(0);
      expect(replacement.notify).not.toHaveBeenCalled();
      expect(old.notify).not.toHaveBeenCalled();
      expect(f.api.interruptThread).toHaveBeenCalledTimes(kind === 'interrupt' ? 1 : 0);
      expect(() => old.binding.threads.list!({})).toThrow('Connection closed.');
    },
  );

  it.each(['start', 'interrupt'])(
    'registers a late %s receipt while paused and resumes observation exactly once',
    async kind => {
      const f = fixture();
      const peer = f.connect();
      const pending = await pendingOperation(f, peer.binding, kind);
      await peer.detach();
      await f.hub.stop({ preserveActiveTurns: true });
      const historyReads = vi.mocked(f.api.getMessages).mock.calls.length;
      pending.release();
      await pending.running;
      await microtasks();
      expect(f.api.getMessages).toHaveBeenCalledTimes(historyReads);
      expect(vi.getTimerCount()).toBe(0);
      f.hub.activate();
      await microtasks();
      expect(f.api.getMessages).toHaveBeenCalledTimes(historyReads + 1);
      expect(vi.getTimerCount()).toBe(1);
      f.hub.activate();
      await microtasks();
      expect(f.api.getMessages).toHaveBeenCalledTimes(historyReads + 1);
      expect(vi.getTimerCount()).toBe(1);
      expect(peer.notify).not.toHaveBeenCalled();
    },
  );

  it('keeps observing an accepted turn after an ordinary peer detach without cancelling it', async () => {
    const f = fixture();
    const peer = f.connect();
    const pending = await pendingOperation(f, peer.binding, 'start');
    const historyReads = vi.mocked(f.api.getMessages).mock.calls.length;
    await peer.detach();
    pending.release();
    await pending.running;
    await microtasks();
    expect(f.api.getMessages).toHaveBeenCalledTimes(historyReads + 1);
    expect(vi.getTimerCount()).toBe(1);
    expect(f.api.interruptThread).not.toHaveBeenCalled();
    expect(peer.notify).not.toHaveBeenCalled();
  });

  it('checks only the observed thread and keeps read errors distinct from a removed thread', async () => {
    const { api, connect, turn } = fixture();
    const peer = connect();
    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Input' }], chrome: { clientTurnId: turn.id },
    });
    vi.mocked(api.listSessions).mockClear();
    await microtasks();
    expect(api.readThreadStatus).toHaveBeenCalledExactlyOnceWith('one');
    expect(api.getTurnState).toHaveBeenCalledWith('one', turn.id);

    vi.mocked(api.readThreadStatus).mockImplementationOnce(() => { throw new Error('Database unavailable'); });
    vi.mocked(api.readThreadStatus).mockReturnValue(undefined);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(vi.getTimerCount()).toBe(0);
    expect(api.listSessions).not.toHaveBeenCalled();
    expect(peer.notify.mock.calls.some(([method]) => method === AppServerNotificationMethod.TurnCompleted)).toBe(false);
  });

  it('keeps observed items and completion behind the original start response, including a rejected duplicate', async () => {
    const f = fixture();
    let listener: Parameters<ChromeExtensionChatApi['subscribeThreadEvents']>[1] | undefined;
    vi.mocked(f.api.subscribeThreadEvents).mockImplementation(async (_id, accept) => {
      listener = accept;
      return vi.fn();
    });
    const owner = f.connect();
    const pending = await pendingOperation(f, owner.binding, 'start');
    listener!({ kind: 'agent', turnId: f.turn.id, event: {
      agentSeq: 1, stream: 'lifecycle', data: { phase: 'start' }, runId: 'native-run', sessionId: 'physical-session',
    } } as never);
    listener!({ kind: 'agent', turnId: f.turn.id, event: {
      agentSeq: 2, stream: 'assistant', data: { text: 'Answer' }, runId: 'native-run', sessionId: 'physical-session',
    } } as never);
    const viewer = f.connect();
    await viewer.binding.threads.resume!({ threadId: 'one', excludeTurns: true });
    await microtasks();
    vi.mocked(f.api.getTurnState).mockResolvedValue({
      id: f.turn.id, status: 'completed', executionSettled: true, startedAt: 1_000, completedAt: 2_000,
    });
    vi.mocked(f.api.getThreadRuntimeStatus).mockResolvedValue({ known: true, running: false });
    vi.mocked(f.api.getMessages).mockResolvedValue([{ role: 'assistant', text: 'Answer' }]);
    await expect(owner.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Duplicate' }], chrome: { clientTurnId: f.turn.id },
    })).rejects.toMatchObject({ code: -32602, requestSent: false });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f.api.sendMessage).toHaveBeenCalledOnce();
    for (const peer of [owner, viewer])
      expect(peer.notify.mock.calls.some(([method]) => [AppServerNotificationMethod.TurnStarted,
        AppServerNotificationMethod.ItemStarted, AppServerNotificationMethod.TurnCompleted].includes(method)))
        .toBe(false);

    pending.release();
    await pending.running;
    await microtasks();
    await vi.advanceTimersByTimeAsync(500);
    for (const peer of [owner, viewer]) {
      const methods = peer.notify.mock.calls.map(([method]) => method);
      expect(methods.indexOf(AppServerNotificationMethod.TurnStarted)).toBeLessThan(methods.indexOf(AppServerNotificationMethod.ItemStarted));
      expect(methods.indexOf(AppServerNotificationMethod.ItemStarted)).toBeLessThan(methods.indexOf(AppServerNotificationMethod.TurnCompleted));
      expect(peer.notify.mock.calls.filter(([method]) => method === AppServerNotificationMethod.TurnCompleted)).toHaveLength(1);
      expect(peer.notify).toHaveBeenCalledWith(AppServerNotificationMethod.AgentMessageDelta,
        expect.objectContaining({ turnId: f.turn.id, delta: 'Answer' }));
    }
  });

  it('does not dispatch a turn whose baseline read finishes after a full stop', async () => {
    const f = fixture();
    const peer = f.connect();
    const gate = deferred<[]>();
    vi.mocked(f.api.getMessages).mockReturnValueOnce(gate.promise);
    const running = peer.binding.turns.start({ threadId: 'one', input: [{ type: 'text', text: 'Input' }] });
    const rejected = expect(running).rejects.toMatchObject({ requestSent: false });
    await microtasks();
    expect(f.api.getMessages).toHaveBeenCalledOnce();
    await peer.detach();
    await f.hub.stop();
    f.hub.activate();
    gate.resolve([]);
    await rejected;
    expect(f.api.sendMessage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('discards an old in-flight poll after pause/resume instead of scheduling a second timer', async () => {
    const f = fixture();
    const peer = f.connect();
    const oldHistory = deferred<[]>();
    vi.mocked(f.api.getMessages).mockResolvedValueOnce([]).mockReturnValueOnce(oldHistory.promise);
    await peer.binding.turns.start({ threadId: 'one', input: [{ type: 'text', text: 'Input' }], chrome: { clientTurnId: f.turn.id } });
    await microtasks();
    expect(f.api.getMessages).toHaveBeenCalledTimes(2);
    await peer.detach();
    await f.hub.stop({ preserveActiveTurns: true });
    f.hub.activate();
    await microtasks();
    expect(f.api.getMessages).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
    oldHistory.resolve([]);
    await microtasks();
    expect(f.api.getMessages).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('never forwards an old native stream into a new same-ID subscription after full stop', async () => {
    const f = fixture();
    vi.mocked(f.api.getTurnState).mockResolvedValue(null);
    const listeners: Array<(event: ChromeExtensionStreamEvent) => void> = [];
    vi.mocked(f.api.subscribeThreadEvents).mockImplementation(async (_id, listener) => {
      listeners.push(listener);
      return vi.fn();
    });
    const first = f.connect();
    await first.binding.threads.resume!({ threadId: 'one', excludeTurns: true });
    await first.detach();
    await f.hub.stop();
    f.hub.activate();
    const replacement = f.connect();
    await replacement.binding.threads.resume!({ threadId: 'one', excludeTurns: true });
    const event = { kind: 'agent', event: { text: 'Own stream' } } as never;
    listeners[0](event);
    expect(replacement.notify).not.toHaveBeenCalled();
    listeners[1](event);
    expect(replacement.notify).toHaveBeenCalledOnce();
  });

  it('keeps metadata reads pure and rejects late results without installing observation', async () => {
    const f = fixture();
    const peer = f.connect();
    await peer.binding.threads.read!({ threadId: 'one' });
    expect(f.api.subscribeThreadEvents).not.toHaveBeenCalled();
    expect(f.api.getMessages).not.toHaveBeenCalled();
    const gate = deferred<never>();
    vi.mocked(f.api.getTurnState).mockReturnValueOnce(gate.promise);
    const reading = peer.binding.threads.read!({ threadId: 'one' });
    const rejected = expect(reading).rejects.toThrow('Connection closed.');
    await microtasks();
    await peer.detach();
    gate.resolve(f.turn as never);
    await rejected;
    expect(f.api.subscribeThreadEvents).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('isolates a broken viewer while other subscribers and native observation continue', async () => {
    const f = fixture();
    vi.mocked(f.api.getTurnState).mockResolvedValue(null);
    const broken = f.connect();
    const healthy = f.connect();
    await broken.binding.threads.resume!({ threadId: 'one', excludeTurns: true });
    await healthy.binding.threads.resume!({ threadId: 'one', excludeTurns: true });
    broken.notify.mockImplementation(() => { throw new Error('Viewer output failed'); });

    await healthy.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Independent output' }], chrome: { clientTurnId: f.turn.id },
    });
    await microtasks();

    expect(healthy.notify).toHaveBeenCalledWith(AppServerNotificationMethod.TurnStarted,
      expect.objectContaining({ threadId: 'one', turnId: f.turn.id }));
    expect(f.api.getMessages).toHaveBeenCalledTimes(2);
    expect(f.api.interruptThread).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    expect(() => broken.binding.threads.list!({})).toThrow('Connection closed');
  });

  it('publishes exact turn-state changes even when the display message body has not changed', async () => {
    const f = fixture();
    const peer = f.connect();
    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Input' }], chrome: { clientTurnId: f.turn.id },
    });
    await microtasks();
    vi.mocked(f.api.getTurnState).mockResolvedValue({ id: f.turn.id, status: 'inProgress', executionSettled: false });

    await vi.advanceTimersByTimeAsync(500);

    const updates = peer.notify.mock.calls.filter(([method]) => method === ChromeAppServerNotificationMethod.ThreadUpdated);
    expect(updates).toHaveLength(2);
    expect(updates[1][1]).toMatchObject({ threadId: 'one', activeTurn: { status: 'inProgress', executionSettled: false } });
    expect(peer.notify.mock.calls.some(([method]) => method === AppServerNotificationMethod.TurnCompleted)).toBe(false);
  });

  it('publishes a confirmed interruption while display history is still loading', async () => {
    const f = fixture();
    const peer = f.connect();
    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Input' }], chrome: { clientTurnId: f.turn.id },
    });
    await microtasks();
    peer.notify.mockClear();
    const history = deferred<Awaited<ReturnType<ChromeExtensionChatApi['getMessages']>>>();
    vi.mocked(f.api.getMessages).mockReturnValueOnce(history.promise);
    const interrupted: ChromeExtensionTurnState = { id: f.turn.id, status: 'interrupted', executionSettled: true };
    vi.mocked(f.api.getTurnState).mockResolvedValue(interrupted);

    await vi.advanceTimersByTimeAsync(500);

    expect(peer.notify).toHaveBeenCalledWith(ChromeAppServerNotificationMethod.ThreadUpdated, {
      threadId: 'one', activeTurn: interrupted,
    });
    expect(f.api.interruptThread).not.toHaveBeenCalled();
    history.resolve([{ role: 'user', text: 'Input' }]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(peer.notify).toHaveBeenCalledWith(AppServerNotificationMethod.TurnCompleted,
      expect.objectContaining({ turn: expect.objectContaining({ id: f.turn.id, status: 'interrupted' }) }));
  });

  it('continues observing final media after exact settlement with only historical commentary', async () => {
    const f = fixture();
    const commentary = { role: 'assistant', text: 'Only commentary', display: { phase: 'commentary', sourceSegmentId: 'commentary' } };
    vi.mocked(f.api.getMessages).mockResolvedValue([commentary]).mockResolvedValueOnce([]);
    let listener!: Parameters<ChromeExtensionChatApi['subscribeThreadEvents']>[1];
    vi.mocked(f.api.subscribeThreadEvents).mockImplementation(async (_id, callback) => {
      listener = callback;
      return vi.fn();
    });
    vi.mocked(f.api.getTurnState).mockResolvedValue({
      id: f.turn.id, status: 'completed', executionSettled: true, startedAt: 1_000, completedAt: 2_000,
    });
    f.api.getHistory = vi.fn(async () => ({
      threadId: 'one', runs: [{ id: 'receipt', sessionId: 'one', clientTurnId: f.turn.id,
        rootRunId: 'native-run', startedAt: 1_000, endedAt: 2_000, state: 'completed' }],
      messages: [{ role: 'assistant', content: 'Only commentary', phase: 'commentary', __openclaw: { id: 'commentary', runId: 'native-run' } }],
    }));
    vi.mocked(f.api.sendMessage).mockImplementation(async request => {
      listener({ kind: 'agent', turnId: request.clientTurnId, event: {
        runId: 'native-run', sessionKey: 'native-key', sessionId: 'physical', lifecycleGeneration: null,
        agentId: 'main', spawnedBy: null, agentSeq: 1, frameSeq: 1, deliveryEvent: 'agent',
        stream: 'assistant', timestamp: 1_000, data: { text: 'Only commentary' },
      } });
      return { sessionId: 'one', runId: f.turn.id };
    });
    const peer = f.connect();

    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Input' }], chrome: { clientTurnId: f.turn.id },
    });
    await microtasks();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(peer.notify).not.toHaveBeenCalledWith(AppServerNotificationMethod.TurnCompleted, expect.anything());

    const image = { type: 'image', url: '/api/chat/media/outgoing/agent%3Amain/11111111-1111-4111-8111-111111111111/full' };
    vi.mocked(f.api.getMessages).mockResolvedValue([
      commentary,
      { role: 'assistant', text: '', rawMessage: { role: 'assistant', content: [image] } },
    ]);
    await vi.advanceTimersByTimeAsync(1_500);

    expect(peer.notify).toHaveBeenCalledWith(ChromeAppServerNotificationMethod.ThreadUpdated, expect.objectContaining({
      display: expect.objectContaining({
        turns: [expect.objectContaining({ items: expect.arrayContaining([
          expect.objectContaining({ rawMessage: expect.objectContaining({ content: [image] }) }),
        ]) })],
      }),
    }));
    expect(peer.notify).toHaveBeenCalledWith(AppServerNotificationMethod.TurnCompleted,
      expect.objectContaining({ turn: expect.objectContaining({ status: 'completed', completedAt: 2 }) }));
    const completed = peer.notify.mock.calls.filter(([method]) => method === AppServerNotificationMethod.ItemCompleted);
    expect(completed).toContainEqual([AppServerNotificationMethod.ItemCompleted,
      expect.objectContaining({ item: expect.objectContaining({ type: 'agentMessage', text: 'Only commentary', phase: 'commentary' }) })]);
    expect(completed.some(([, params]) => (params.item as { phase?: string })?.phase === 'final_answer')).toBe(false);
  });

  it('invalidates subscribed history when native media arrive after final text and execution settlement', async () => {
    const f = fixture();
    const final = { role: 'assistant', text: 'Screenshot follows', display: { phase: 'final_answer' } };
    vi.mocked(f.api.getMessages).mockResolvedValue([final]).mockResolvedValueOnce([]);
    vi.mocked(f.api.getTurnState).mockResolvedValue({ id: f.turn.id, status: 'completed', executionSettled: true });
    let onDelivery: (() => void) | undefined;
    vi.mocked(f.api.subscribeThreadEvents).mockImplementation(async (_id, _listener, callback) => {
      onDelivery = callback;
      return vi.fn();
    });
    const peer = f.connect();
    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Screenshot' }], chrome: { clientTurnId: f.turn.id },
    });
    await microtasks();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(peer.notify).toHaveBeenCalledWith(AppServerNotificationMethod.TurnCompleted, expect.anything());
    expect(onDelivery).toBeTypeOf('function');

    peer.notify.mockClear();
    const reads = vi.mocked(f.api.getMessages).mock.calls.length;
    const image = { type: 'image', url: '/api/chat/media/outgoing/agent%3Amain/11111111-1111-4111-8111-111111111111/full' };
    vi.mocked(f.api.getMessages).mockResolvedValue([
      final,
      { role: 'assistant', text: '', rawMessage: { role: 'assistant', content: [image] } },
    ]);
    onDelivery?.();
    expect(peer.notify.mock.calls).toEqual([
      [ChromeAppServerNotificationMethod.ThreadUpdated, { threadId: 'one', historyChanged: true }],
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.api.getMessages).toHaveBeenCalledTimes(reads);
    const read = await peer.binding.threads.read!({ threadId: 'one', chrome: { includeDisplay: true } });
    expect(read).toMatchObject({
      thread: { chrome: { display: { turns: [{ items: [
        { phase: 'final_answer', text: 'Screenshot follows' },
        { rawMessage: { content: [image] } },
      ] }] } } },
    });

    await peer.detach();
    await microtasks();
    peer.notify.mockClear();
    onDelivery?.();
    expect(peer.notify).not.toHaveBeenCalled();
  });

  it('publishes a passive desktop terminal while a browser history read stalls and fails', async () => {
    const f = fixture();
    f.thread.status = 'idle';
    vi.mocked(f.api.getTurnState).mockResolvedValue(null);
    vi.mocked(f.api.getThreadRuntimeStatus).mockResolvedValue({ known: true, running: false });
    let onHistoryChanged: Parameters<ChromeExtensionChatApi['subscribeThreadEvents']>[2];
    vi.mocked(f.api.subscribeThreadEvents).mockImplementation(async (_id, _listener, callback) => {
      onHistoryChanged = callback;
      return vi.fn();
    });
    const peer = f.connect();
    await peer.binding.threads.resume!({ threadId: f.thread.id, excludeTurns: true });
    await microtasks();
    peer.notify.mockClear();
    const history = deferred<void>();
    vi.mocked(f.api.getMessages).mockReturnValueOnce(history.promise.then(() => {
      throw new Error('Native history unavailable');
    }));
    const refreshing = peer.binding.threads.resume!({
      threadId: f.thread.id, excludeTurns: true, chrome: { includeDisplay: true },
    });
    const failed = expect(refreshing).rejects.toThrow('Native history unavailable');
    await microtasks();
    expect(f.api.getMessages).toHaveBeenCalledOnce();

    const activeTurn: ChromeExtensionTurnState = {
      id: f.turn.id, nativeRunId: 'native-run', status: 'failed', executionSettled: true,
    };
    onHistoryChanged?.(activeTurn);

    expect(peer.notify).toHaveBeenCalledExactlyOnceWith(ChromeAppServerNotificationMethod.ThreadUpdated, {
      threadId: f.thread.id, historyChanged: true, activeTurn,
    });
    history.resolve();
    await failed;
  });

  it('rejects unsupported execution overrides and malformed browser input before dispatch with explicit proof', async () => {
    const f = fixture();
    const peer = f.connect();
    await expect(peer.binding.turns.start({ threadId: 'one', input: [{ type: 'text', text: 'Input' }], effort: 'high' }))
      .rejects.toMatchObject({ code: -32602, requestSent: false });
    await expect(peer.binding.turns.start({ threadId: 'one', input: [{ type: 'text', text: 'Input' }], chrome: [] }))
      .rejects.toMatchObject({ code: -32602, requestSent: false });
    await expect(peer.binding.threads.start({ sandbox: 'read-only' })).rejects.toMatchObject({ code: -32602 });
    await expect(peer.binding.threads.resume!({ threadId: 'one', config: { unsafe: true } })).rejects.toMatchObject({ code: -32602 });
    expect(f.api.sendMessage).not.toHaveBeenCalled();
    expect(f.api.startThread).not.toHaveBeenCalled();
  });

  it('preserves an uncertain native dispatch failure rather than adding a false unsent marker', async () => {
    const f = fixture();
    const failure = new Error('Native admission response unavailable');
    vi.mocked(f.api.sendMessage).mockRejectedValueOnce(failure);
    const peer = f.connect();

    await expect(peer.binding.turns.start({ threadId: 'one', input: [{ type: 'text', text: 'Input' }] })).rejects.toBe(failure);
    expect(failure).not.toHaveProperty('requestSent');
  });

  it('does not let a late unsubscribed resume remove a newer same-thread subscription', async () => {
    const f = fixture();
    const setup = deferred<() => void>();
    const dispose = vi.fn();
    vi.mocked(f.api.subscribeThreadEvents).mockReturnValueOnce(setup.promise);
    const peer = f.connect();
    const first = peer.binding.threads.resume!({ threadId: 'one', excludeTurns: true });
    const rejected = expect(first).rejects.toThrow('Connection closed');
    await microtasks();
    await peer.binding.threads.unsubscribe!({ threadId: 'one' });
    const replacement = peer.binding.threads.resume!({ threadId: 'one', excludeTurns: true });
    await microtasks();

    setup.resolve(dispose);
    await rejected;
    await replacement;

    expect(await peer.binding.threads.loadedList!({})).toMatchObject({ data: ['one'] });
    expect(dispose).not.toHaveBeenCalled();
    expect(f.api.interruptThread).not.toHaveBeenCalled();
  });

  it('bounds simultaneous thread openings before creating additional product metadata', async () => {
    const f = fixture();
    const setup = deferred<Awaited<ReturnType<ChromeExtensionChatApi['startThread']>>>();
    vi.mocked(f.api.startThread).mockReturnValue(setup.promise);
    const peer = f.connect();
    const openings = Array.from({ length: 32 }, () => peer.binding.threads.start({}));
    const drained = Promise.allSettled(openings);
    await microtasks();
    await expect(peer.binding.threads.start({})).rejects.toMatchObject({ code: -32602 });
    expect(f.api.startThread).toHaveBeenCalledTimes(32);
    await f.hub.stop();
    setup.resolve({
      id: 'late-thread', title: 'Late', status: 'idle', cwd: '/workspace',
      createdAt: 1, updatedAt: 1, permissionMode: 'ask', modelRef: 'provider/default',
    });
    expect((await drained).every(result => result.status === 'rejected')).toBe(true);
    expect(f.api.subscribeThreadEvents).not.toHaveBeenCalled();
  });

  it('advances retained display history on resume and keeps explicit reads on a full snapshot', async () => {
    const { api, connect } = fixture();
    vi.mocked(api.getTurnState).mockResolvedValue(null);
    const { binding } = connect();
    const params = { threadId: 'one', chrome: { includeDisplay: true } };

    await binding.threads.resume!({ ...params, excludeTurns: true });
    await binding.threads.read!({ ...params, includeTurns: false });

    expect(api.getMessages).toHaveBeenNthCalledWith(1, 'one', { forceFullSnapshot: false });
    expect(api.getMessages).toHaveBeenNthCalledWith(2, 'one', { forceFullSnapshot: true });
  });

  it('returns loaded metadata after first resume and publishes the observed idle status after its response', async () => {
    const f = fixture();
    (await f.api.listSessions())[0].status = 'idle';
    vi.mocked(f.api.getTurnState).mockResolvedValue(null);
    vi.mocked(f.api.getThreadRuntimeStatus).mockResolvedValue({ known: true, running: false });
    const peer = f.connect();

    const result = await peer.binding.threads.resume!({ threadId: 'one', excludeTurns: true });

    expect(result).toMatchObject({ thread: { status: { type: 'idle' } } });
    expect(await peer.binding.threads.loadedList!({})).toMatchObject({ data: ['one'] });
    expect(peer.notify).not.toHaveBeenCalled();
    await microtasks();
    expect(peer.notify).toHaveBeenCalledWith(AppServerNotificationMethod.ThreadStatusChanged,
      { threadId: 'one', status: { type: 'idle' } });
  });

  it('closes only the final idle unsubscriber and leaves other viewers loaded', async () => {
    const f = fixture();
    vi.mocked(f.api.getTurnState).mockResolvedValue(null);
    vi.mocked(f.api.getThreadRuntimeStatus).mockResolvedValue({ known: true, running: false });
    const first = f.connect();
    const second = f.connect();
    await first.binding.threads.resume!({ threadId: 'one', excludeTurns: true });
    await second.binding.threads.resume!({ threadId: 'one', excludeTurns: true });
    await microtasks();
    await first.binding.threads.unsubscribe!({ threadId: 'one' });
    await microtasks();
    expect(first.notify.mock.calls.some(([method]) => method === AppServerNotificationMethod.ThreadClosed)).toBe(false);
    expect(second.notify.mock.calls.some(([method]) => method === AppServerNotificationMethod.ThreadClosed)).toBe(false);
    expect(await second.binding.threads.loadedList!({})).toMatchObject({ data: ['one'] });

    await second.binding.threads.unsubscribe!({ threadId: 'one' });
    expect(second.notify.mock.calls.some(([method]) => method === AppServerNotificationMethod.ThreadClosed)).toBe(false);
    await microtasks();

    expect(second.notify).toHaveBeenCalledWith(AppServerNotificationMethod.ThreadClosed, { threadId: 'one' });
    expect(first.notify.mock.calls.some(([method]) => method === AppServerNotificationMethod.ThreadClosed)).toBe(false);
    expect(await second.binding.threads.loadedList!({})).toMatchObject({ data: [] });
  });

  it('keeps a background execution loaded after its final viewer unsubscribes', async () => {
    const f = fixture();
    const peer = f.connect();
    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Input' }], chrome: { clientTurnId: f.turn.id },
    });
    await microtasks();

    await peer.binding.threads.unsubscribe!({ threadId: 'one' });
    await microtasks();

    expect(await peer.binding.threads.loadedList!({})).toMatchObject({ data: ['one'] });
    expect(peer.notify.mock.calls.some(([method]) => method === AppServerNotificationMethod.ThreadClosed)).toBe(false);
    expect(f.api.interruptThread).not.toHaveBeenCalled();
  });

  it('keeps a pending native admission loaded when its viewer unsubscribes before the ACK', async () => {
    const f = fixture();
    const peer = f.connect();
    const pending = await pendingOperation(f, peer.binding, 'start');

    await peer.binding.threads.unsubscribe!({ threadId: 'one' });
    await microtasks();

    expect(await peer.binding.threads.loadedList!({})).toMatchObject({ data: ['one'] });
    expect(peer.notify.mock.calls.some(([method]) => method === AppServerNotificationMethod.ThreadClosed)).toBe(false);
    pending.release();
    await pending.running;
    await microtasks();
    expect(await peer.binding.threads.loadedList!({})).toMatchObject({ data: ['one'] });
    expect(f.api.interruptThread).not.toHaveBeenCalled();
  });

  it('reserves observation capacity before resume, interrupt or a native send can succeed', async () => {
    const f = fixture();
    vi.mocked(f.api.getTurnState).mockImplementation(async (_id, turnId) => ({
      id: turnId ?? f.turn.id, status: 'unknown', executionSettled: false,
    }));
    const peer = f.connect();
    // Queued response callbacks have not run yet: these are all reserved slots.
    for (let index = 0; index < 256; index += 1)
      await peer.binding.threads.resume!({ threadId: 'one', excludeTurns: true, chrome: { turnId: `observed-${index}` } });

    await expect(peer.binding.threads.resume!({ threadId: 'one', excludeTurns: true, chrome: { turnId: 'overflow' } }))
      .rejects.toMatchObject({ code: -32602 });
    await expect(peer.binding.turns.interrupt({ threadId: 'one', turnId: f.turn.id })).rejects.toMatchObject({ code: -32602 });
    await expect(peer.binding.turns.start({ threadId: 'one', input: [{ type: 'text', text: 'Not sent' }] }))
      .rejects.toMatchObject({ code: -32602, requestSent: false });
    expect(f.api.interruptThread).not.toHaveBeenCalled();
    expect(f.api.sendMessage).not.toHaveBeenCalled();
  });

  it('settles the previous turn without publishing idle over a newer admitted turn', async () => {
    const f = fixture();
    const nextTurn = '22222222-2222-4222-8222-222222222222';
    const states = new Map<string, ChromeExtensionTurnState>([
      [f.turn.id, { id: f.turn.id, status: 'completed', executionSettled: true, startedAt: 1_000, completedAt: 2_000 }],
      [nextTurn, { id: nextTurn, status: 'inProgress', executionSettled: false, startedAt: 2_100 }],
    ]);
    let currentTurn = f.turn.id;
    let body = '';
    vi.mocked(f.api.getTurnState).mockImplementation(async (_id, turnId) => states.get(turnId ?? currentTurn) ?? null);
    vi.mocked(f.api.getThreadRuntimeStatus).mockImplementation(async () => ({
      known: true, running: states.get(currentTurn)?.executionSettled !== true,
    }));
    vi.mocked(f.api.getMessages).mockImplementation(async () => body ? [{ role: 'assistant', text: body }] : []);
    vi.mocked(f.api.sendMessage).mockImplementation(async request => {
      currentTurn = request.clientTurnId!;
      body = currentTurn === f.turn.id ? 'First answer' : 'Second turn commentary';
      return { sessionId: 'one', runId: currentTurn };
    });
    const peer = f.connect();
    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'First' }], chrome: { clientTurnId: f.turn.id },
    });
    await microtasks();
    await peer.binding.turns.start({
      threadId: 'one', input: [{ type: 'text', text: 'Second' }], chrome: { clientTurnId: nextTurn },
    });
    await microtasks();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(peer.notify).toHaveBeenCalledWith(AppServerNotificationMethod.TurnCompleted,
      expect.objectContaining({ turn: expect.objectContaining({ id: f.turn.id, status: 'completed' }) }));
    const statuses = peer.notify.mock.calls.filter(([method]) => method === AppServerNotificationMethod.ThreadStatusChanged);
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every(([, params]) => (params.status as { type: string }).type === 'active')).toBe(true);
    expect(peer.notify.mock.calls.some(([method, params]) => method === AppServerNotificationMethod.TurnCompleted &&
      (params.turn as { id: string }).id === nextTurn)).toBe(false);
    await expect(peer.binding.turns.interrupt({ threadId: 'one', turnId: f.turn.id })).rejects.toThrow('active turn has changed');
    expect(f.api.interruptThread).not.toHaveBeenCalled();
    states.set(nextTurn, { id: nextTurn, status: 'unknown', executionSettled: false, startedAt: 2_100 });
    await peer.binding.turns.interrupt({ threadId: 'one', turnId: nextTurn });
    expect(f.api.interruptThread).toHaveBeenCalledExactlyOnceWith('one', nextTurn);
    expect(peer.notify.mock.calls.some(([method, params]) => method === AppServerNotificationMethod.TurnCompleted &&
      (params.turn as { id: string }).id === nextTurn)).toBe(false);

    states.set(nextTurn, { id: nextTurn, status: 'completed', executionSettled: true, startedAt: 2_100, completedAt: 4_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(peer.notify).toHaveBeenCalledWith(AppServerNotificationMethod.TurnCompleted,
      expect.objectContaining({ turn: expect.objectContaining({ id: nextTurn, status: 'completed' }) }));
    expect(peer.notify.mock.calls.filter(([method]) => method === AppServerNotificationMethod.ThreadStatusChanged).at(-1))
      .toEqual([AppServerNotificationMethod.ThreadStatusChanged, { threadId: 'one', status: { type: 'idle' } }]);
  });
});
