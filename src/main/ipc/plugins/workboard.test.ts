import { beforeEach, describe, expect, test, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

import {
  canStartWorkboardCard,
  WORKBOARD_STATUSES,
  type WorkboardCard,
  WorkboardErrorCode,
  WorkboardIpc,
} from '../../../shared/openclaw/workboard';
import {
  normalizeWorkboardCardInput,
  normalizeWorkboardCardPatch,
  registerOpenClawWorkboardHandlers,
} from './workboard';

describe('Workboard IPC input normalization', () => {
  test('normalizes a bounded card input and de-duplicates labels', () => {
    expect(
      normalizeWorkboardCardInput({
        title: ' Fix startup ',
        notes: ' Notes ',
        status: 'todo',
        priority: 'high',
        labels: ['runtime', 'runtime'],
        agentId: ' main ',
        boardId: ' default ',
      }),
    ).toEqual({
      title: 'Fix startup',
      notes: 'Notes',
      status: 'todo',
      priority: 'high',
      labels: ['runtime'],
      agentId: 'main',
      boardId: 'default',
    });
  });

  test('rejects unknown patch keys and protocol discriminants', () => {
    expect(normalizeWorkboardCardPatch({ metadata: { claim: { token: 'unsafe' } } })).toBeNull();
    expect(normalizeWorkboardCardPatch({ status: 'finished' })).toBeNull();
  });

  test('allows the card editor to clear an existing session link', () => {
    expect(normalizeWorkboardCardPatch({ sessionKey: '   ' })).toEqual({ sessionKey: '' });
  });

  test('enforces the canonical card bounds and board id format', () => {
    const base = {
      title: 'Card',
      status: 'todo',
      priority: 'normal',
      labels: [],
    };

    expect(normalizeWorkboardCardInput({ ...base, title: 'x'.repeat(181) })).toBeNull();
    expect(normalizeWorkboardCardInput({ ...base, notes: 'x'.repeat(4_001) })).toBeNull();
    expect(normalizeWorkboardCardInput({ ...base, labels: ['x'.repeat(41)] })).toBeNull();
    expect(normalizeWorkboardCardInput({ ...base, boardId: '../unsafe' })).toBeNull();
  });
});

describe('Workboard IPC gateway routing', () => {
  const request = vi.fn();
  const client = { request };
  let generation = 0;
  const runtime = {
    getGatewayClient: () => client,
    getGatewayClientGeneration: () => generation,
  };

  beforeEach(() => {
    handlers.clear();
    request.mockReset();
    generation = 0;
    registerOpenClawWorkboardHandlers({ getRuntime: () => runtime as never });
  });

  const card = (position: number, extras: Partial<WorkboardCard> = {}): WorkboardCard => ({
    id: `card-${position}`,
    title: `Card ${position}`,
    status: 'todo',
    priority: 'normal',
    labels: [],
    agentId: 'main',
    position,
    createdAt: 1,
    updatedAt: 1,
    ...extras,
  });
  const revision = { epoch: 'epoch-1', revision: 4 };

  test('loads all 101 cards, keeping archives and canonical status order', async () => {
    const archived = card(0, { status: 'done', metadata: { archivedAt: 2 } });
    const firstPage = Array.from({ length: 99 }, (_, index) => card(index + 1));
    const last = card(100, { status: 'backlog' });
    const nextCursor = { position: 99, createdAt: 1, id: 'card-99' };
    const boards = [{ id: 'default', total: 101 }];

    request
      .mockResolvedValueOnce({
        cards: [...firstPage, archived],
        statuses: WORKBOARD_STATUSES,
        boards,
        revision,
        nextCursor,
      })
      .mockResolvedValueOnce({ cards: [last], revision });

    const result = await handlers.get(WorkboardIpc.GetSnapshot)?.({});

    expect(request.mock.calls).toEqual([
      ['workboard.cards.list', {}],
      ['workboard.cards.list', { after: nextCursor }],
    ]);
    expect(result).toEqual({
      success: true,
      data: { cards: [last, ...firstPage, archived], statuses: WORKBOARD_STATUSES, boards },
    });
  });

  test('finds a card on a later page before submitting its versioned move', async () => {
    const item = card(2);
    const nextCursor = { position: 1, createdAt: 1, id: 'card-1' };
    request
      .mockResolvedValueOnce({ cards: [card(1)], revision, nextCursor })
      .mockResolvedValueOnce({ cards: [item], revision })
      .mockResolvedValueOnce({ card: { ...item, status: 'ready' } });

    const result = await handlers.get(WorkboardIpc.MoveCard)?.({}, item.id, 'ready', 3, 1);

    expect(request.mock.calls).toEqual([
      ['workboard.cards.list', {}],
      ['workboard.cards.list', { after: nextCursor }],
      ['workboard.cards.move', { id: item.id, status: 'ready', position: 3, expectedUpdatedAt: 1 }],
    ]);
    expect(result).toMatchObject({ success: true, data: { id: item.id, status: 'ready' } });
  });

  test.each([
    ['revision', revision, { ...revision, revision: 5 }],
    ['references', { ...revision, references: 'set-a' }, { ...revision, references: 'set-b' }],
  ])('restarts only the read when the card-list %s changes across pages', async (_field, before, after) => {
    const latest = card(1, { title: 'Updated' });
    const nextCursor = { position: 1, createdAt: 1, id: 'card-1' };

    request
      .mockResolvedValueOnce({ cards: [card(1)], revision: before, nextCursor })
      .mockResolvedValueOnce({ cards: [card(2)], revision: after })
      .mockResolvedValueOnce({ cards: [latest], revision: after });

    const result = await handlers.get(WorkboardIpc.GetSnapshot)?.({});

    expect(request.mock.calls).toEqual([
      ['workboard.cards.list', {}],
      ['workboard.cards.list', { after: nextCursor }],
      ['workboard.cards.list', {}],
    ]);
    expect(result).toMatchObject({ success: true, data: { cards: [latest] } });
  });

  test('refuses to merge an invalid page with a repeated card or a cursor outside the page', async () => {
    const item = card(1);
    const nextCursor = { position: 1, createdAt: 1, id: item.id };
    request
      .mockResolvedValueOnce({ cards: [item], revision, nextCursor })
      .mockResolvedValueOnce({ cards: [item], revision })
      .mockResolvedValueOnce({
        cards: [item],
        revision,
        nextCursor: { ...nextCursor, id: 'missing' },
      });

    await expect(handlers.get(WorkboardIpc.GetSnapshot)?.({})).resolves.toEqual({
      success: false,
      error: WorkboardErrorCode.INVALID_CARD_PAGE,
    });
    await expect(handlers.get(WorkboardIpc.GetSnapshot)?.({})).resolves.toEqual({
      success: false,
      error: WorkboardErrorCode.INVALID_CARD_PAGE,
    });
    expect(request).toHaveBeenCalledTimes(3);
  });

  test('does not dispatch from a response for a different board scope', async () => {
    request.mockResolvedValueOnce({
      cards: [card(1)],
      revision: { ...revision, boardId: 'other' },
    });

    const result = await handlers.get(WorkboardIpc.Dispatch)?.({}, 'default');

    expect(result).toEqual({ success: false, error: WorkboardErrorCode.INVALID_CARD_PAGE });
    expect(request).toHaveBeenCalledExactlyOnceWith('workboard.cards.list', { boardId: 'default' });
  });

  test('does not continue pagination or write after the Gateway generation changes', async () => {
    request.mockImplementationOnce(async () => {
      generation += 1;
      return {
        cards: [card(1)],
        revision,
        nextCursor: { position: 1, createdAt: 1, id: 'card-1' },
      };
    });

    const result = await handlers.get(WorkboardIpc.MoveCard)?.({}, 'card-2', 'ready', 3, 1);

    expect(result).toMatchObject({ success: false });
    expect(request).toHaveBeenCalledExactlyOnceWith('workboard.cards.list', {});
  });

  test('refuses a status change when an execution started after the view loaded', async () => {
    request.mockResolvedValue({ cards: [{ id: 'card-1', status: 'running', updatedAt: 3 }] });
    const result = await handlers.get(WorkboardIpc.MoveCard)?.({}, 'card-1', 'done', 1024, 2);
    expect(result).toMatchObject({
      success: false,
      error: WorkboardErrorCode.ACTIVE_EXECUTION,
    });
    expect(request).not.toHaveBeenCalledWith('workboard.cards.move', expect.anything());
  });

  test('rejects an old review action after a newer execution has already finished', async () => {
    request.mockResolvedValue({ cards: [{ id: 'card-1', status: 'review', updatedAt: 4 }] });
    const result = await handlers.get(WorkboardIpc.MoveCard)?.({}, 'card-1', 'done', 1024, 2);
    expect(result).toMatchObject({ success: false, error: WorkboardErrorCode.STALE_CARD });
    expect(request).not.toHaveBeenCalledWith('workboard.cards.move', expect.anything());
  });

  test('uses the displayed version for the native status mutation', async () => {
    request.mockImplementation((method: string) =>
      method === 'workboard.cards.list'
        ? { cards: [{ id: 'card-1', status: 'review', updatedAt: 4 }] }
        : { card: { id: 'card-1', status: 'done', updatedAt: 5 } },
    );
    const result = await handlers.get(WorkboardIpc.MoveCard)?.({}, 'card-1', 'done', 1024, 4);
    expect(result).toMatchObject({ success: true });
    expect(request).toHaveBeenCalledWith('workboard.cards.move', {
      id: 'card-1',
      status: 'done',
      position: 1024,
      expectedUpdatedAt: 4,
    });
  });

  test('uses optimistic concurrency for card edits', async () => {
    request.mockResolvedValue({
      card: {
        id: 'card-1',
        title: 'Updated',
        status: 'todo',
        priority: 'normal',
        labels: [],
        position: 1,
        createdAt: 1,
        updatedAt: 3,
      },
    });

    const result = await handlers.get(WorkboardIpc.UpdateCard)?.(
      {},
      'card-1',
      { title: ' Updated ' },
      2,
    );

    expect(request).toHaveBeenCalledWith('workboard.cards.update', {
      id: 'card-1',
      patch: { title: 'Updated' },
      expectedUpdatedAt: 2,
    });
    expect(result).toMatchObject({ success: true, data: { id: 'card-1', updatedAt: 3 } });
  });

  test('returns the canonical card and session after starting', async () => {
    request.mockImplementation((method: string) => {
      if (method === 'workboard.cards.list') {
        return {
          cards: [
            {
              id: 'card-1',
              title: 'Ready',
              status: 'ready',
              priority: 'normal',
              labels: [],
              agentId: 'main',
              position: 1,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        };
      }
      if (method === 'workboard.cards.start') {
        return {
          cardId: 'card-1',
          sessionKey: 'agent:main:subagent:workboard-default-card-1',
          runId: 'run-1',
          card: {
            id: 'card-1',
            title: 'Started',
            status: 'running',
            priority: 'normal',
            labels: [],
            position: 1,
            createdAt: 1,
            updatedAt: 2,
          },
        };
      }
      throw new Error(`unexpected method: ${method}`);
    });

    const result = await handlers.get(WorkboardIpc.StartCard)?.({}, 'card-1');

    expect(request).toHaveBeenCalledWith('workboard.cards.start', { id: 'card-1' });
    expect(result).toMatchObject({
      success: true,
      data: {
        sessionKey: 'agent:main:subagent:workboard-default-card-1',
        runId: 'run-1',
        card: { id: 'card-1', status: 'running' },
      },
    });
  });

  test('assigns an agentless card to the gateway default before starting', async () => {
    request.mockImplementation((method: string) => {
      if (method === 'workboard.cards.list') {
        return {
          cards: [
            {
              id: 'card-1',
              title: 'Unassigned',
              status: 'backlog',
              priority: 'normal',
              labels: [],
              position: 1,
              createdAt: 1,
              updatedAt: 2,
            },
          ],
        };
      }
      if (method === 'agents.list') {
        return { defaultId: 'main', agents: [{ id: 'main' }, { id: 'writer' }] };
      }
      if (method === 'workboard.cards.update') {
        return {
          card: {
            id: 'card-1',
            title: 'Unassigned',
            status: 'backlog',
            priority: 'normal',
            labels: [],
            agentId: 'main',
            position: 1,
            createdAt: 1,
            updatedAt: 3,
          },
        };
      }
      if (method === 'workboard.cards.start') {
        return {
          cardId: 'card-1',
          sessionKey: 'agent:main:subagent:workboard-default-card-1',
          card: {
            id: 'card-1',
            title: 'Unassigned',
            status: 'running',
            priority: 'normal',
            labels: [],
            agentId: 'main',
            position: 1,
            createdAt: 1,
            updatedAt: 4,
          },
        };
      }
      throw new Error(`unexpected method: ${method}`);
    });

    const result = await handlers.get(WorkboardIpc.StartCard)?.({}, 'card-1');

    expect(request).toHaveBeenNthCalledWith(2, 'agents.list', {});
    expect(request).toHaveBeenNthCalledWith(3, 'workboard.cards.update', {
      id: 'card-1',
      expectedUpdatedAt: 2,
      patch: { agentId: 'main' },
    });
    expect(request).toHaveBeenNthCalledWith(4, 'workboard.cards.start', { id: 'card-1' });
    expect(result).toMatchObject({
      success: true,
      data: { card: { id: 'card-1', status: 'running', agentId: 'main' } },
    });
  });

  test('assigns the default agent before dispatching unassigned runnable cards', async () => {
    request.mockImplementation((method: string) => {
      if (method === 'workboard.cards.list') {
        return {
          cards: [
            {
              id: 'card-1',
              title: 'Queued',
              status: 'todo',
              priority: 'normal',
              labels: [],
              position: 1,
              createdAt: 1,
              updatedAt: 2,
              metadata: { automation: { boardId: 'default' } },
            },
          ],
        };
      }
      if (method === 'agents.list') return { defaultId: 'writer', agents: [{ id: 'writer' }] };
      if (method === 'workboard.cards.update')
        return { card: { id: 'card-1', status: 'todo', position: 1, updatedAt: 3 } };
      if (method === 'workboard.cards.move') return { card: { id: 'card-1', status: 'ready' } };
      if (method === 'workboard.cards.dispatch') {
        return { started: [], promoted: [], blocked: [], startFailures: [] };
      }
      throw new Error(`unexpected method: ${method}`);
    });

    const result = await handlers.get(WorkboardIpc.Dispatch)?.({}, 'default');

    expect(request).toHaveBeenNthCalledWith(1, 'workboard.cards.list', { boardId: 'default' });
    expect(request).toHaveBeenNthCalledWith(3, 'workboard.cards.update', {
      id: 'card-1',
      expectedUpdatedAt: 2,
      patch: { agentId: 'writer' },
    });
    expect(request).toHaveBeenNthCalledWith(4, 'workboard.cards.move', {
      id: 'card-1',
      status: 'ready',
      position: 1,
      expectedUpdatedAt: 3,
    });
    expect(request).toHaveBeenNthCalledWith(5, 'workboard.cards.dispatch', {
      boardId: 'default',
    });
    expect(result).toMatchObject({ success: true, data: { started: 0, failures: 0 } });
  });

  test.each(['todo', 'backlog'])(
    'prepares a %s card with an elapsed schedule for batch dispatch',
    async status => {
      const card = {
        id: 'card-1',
        status,
        agentId: 'main',
        position: 1,
        updatedAt: 2,
        metadata: { automation: { scheduledAt: Date.now() - 1_000 } },
      };
      request.mockImplementation((method: string) => {
        if (method === 'workboard.cards.list') return { cards: [card] };
        if (method === 'workboard.cards.move') return { card: { ...card, status: 'ready' } };
        if (method === 'workboard.cards.dispatch') return { started: [{ cardId: card.id }] };
        throw new Error(`unexpected method: ${method}`);
      });

      const result = await handlers.get(WorkboardIpc.Dispatch)?.({}, 'default');

      expect(request).toHaveBeenNthCalledWith(2, 'workboard.cards.move', {
        id: card.id,
        status: 'ready',
        position: card.position,
        expectedUpdatedAt: card.updatedAt,
      });
      expect(result).toMatchObject({ success: true, data: { started: 1 } });
    },
  );

  test('resolves an agentless Workboard session link to one canonical session', async () => {
    request.mockResolvedValue({
      sessions: [
        { key: 'agent:main:subagent:workboard-default-card-1' },
        { key: 'agent:main:justdo:unrelated' },
      ],
      hasMore: false,
      totalCount: 2,
    });

    const result = await handlers.get(WorkboardIpc.ResolveSession)?.(
      {},
      'subagent:workboard-default-card-1',
    );

    expect(request).toHaveBeenCalledWith(
      'sessions.list',
      expect.objectContaining({
        search: 'subagent:workboard-default-card-1',
        archived: 'all',
        configuredAgentsOnly: false,
      }),
    );
    expect(result).toEqual({
      success: true,
      data: { sessionKey: 'agent:main:subagent:workboard-default-card-1' },
    });
  });

  test('aborts a linked execution and moves the card to blocked', async () => {
    request.mockImplementation((method: string) => {
      if (method === 'workboard.cards.list') {
        return {
          cards: [
            {
              id: 'card-1',
              title: 'Running',
              status: 'running',
              priority: 'normal',
              labels: [],
              sessionKey: 'agent:main:subagent:workboard-default-card-1',
              runId: 'run-1',
              position: 1,
              createdAt: 1,
              updatedAt: 2,
              metadata: {
                claim: {
                  ownerId: 'main',
                  token: '[redacted]',
                  claimedAt: 1,
                  lastHeartbeatAt: 2,
                  expiresAt: 10_000,
                },
              },
            },
          ],
        };
      }
      if (method === 'sessions.list') {
        return {
          sessions: [{ key: 'agent:main:subagent:workboard-default-card-1' }],
          hasMore: false,
        };
      }
      if (method === 'chat.abort') return { aborted: true, runIds: ['run-1'] };
      if (method === 'workboard.cards.update') {
        return {
          card: {
            id: 'card-1',
            title: 'Running',
            status: 'blocked',
            priority: 'normal',
            labels: [],
            position: 1,
            createdAt: 1,
            updatedAt: 3,
          },
        };
      }
      throw new Error(`unexpected method: ${method}`);
    });

    const result = await handlers.get(WorkboardIpc.StopCard)?.({}, 'card-1');

    expect(request).toHaveBeenCalledWith('chat.abort', {
      sessionKey: 'agent:main:subagent:workboard-default-card-1',
      runId: 'run-1',
    });
    expect(request).toHaveBeenCalledWith('workboard.cards.update', {
      id: 'card-1',
      expectedUpdatedAt: 2,
      patch: { status: 'blocked', metadata: { claim: null } },
    });
    expect(result).toMatchObject({ success: true, data: { status: 'blocked' } });
  });

  test('reconciles a stale running card after restart when its task and session are inactive', async () => {
    request.mockImplementation((method: string) => {
      if (method === 'workboard.cards.list') {
        return {
          cards: [
            {
              id: 'card-1',
              title: 'Interrupted by restart',
              status: 'running',
              priority: 'normal',
              labels: [],
              sessionKey: 'agent:main:subagent:workboard-default-card-1',
              runId: 'run-before-restart',
              taskId: 'task-before-restart',
              position: 1,
              createdAt: 1,
              updatedAt: 2,
            },
          ],
        };
      }
      if (method === 'tasks.cancel') return { found: false, cancelled: false };
      if (method === 'sessions.list') {
        return {
          sessions: [
            {
              key: 'agent:main:subagent:workboard-default-card-1',
              hasActiveRun: false,
            },
          ],
          hasMore: false,
        };
      }
      if (method === 'workboard.cards.update') {
        return {
          card: {
            id: 'card-1',
            title: 'Interrupted by restart',
            status: 'blocked',
            priority: 'normal',
            labels: [],
            position: 1,
            createdAt: 1,
            updatedAt: 3,
          },
        };
      }
      throw new Error(`unexpected method: ${method}`);
    });

    const result = await handlers.get(WorkboardIpc.StopCard)?.({}, 'card-1');

    expect(request).not.toHaveBeenCalledWith('chat.abort', expect.anything());
    expect(request).toHaveBeenCalledWith('workboard.cards.update', {
      id: 'card-1',
      expectedUpdatedAt: 2,
      patch: { status: 'blocked', metadata: { claim: null } },
    });
    expect(result).toMatchObject({ success: true, data: { status: 'blocked' } });
  });

  test('does not rewrite a running card when the linked session still reports an active run', async () => {
    request.mockImplementation((method: string) => {
      if (method === 'workboard.cards.list') {
        return {
          cards: [
            {
              id: 'card-1',
              title: 'Still running',
              status: 'running',
              priority: 'normal',
              labels: [],
              sessionKey: 'agent:main:subagent:workboard-default-card-1',
              runId: 'run-1',
              position: 1,
              createdAt: 1,
              updatedAt: 2,
            },
          ],
        };
      }
      if (method === 'sessions.list') {
        return {
          sessions: [
            {
              key: 'agent:main:subagent:workboard-default-card-1',
              hasActiveRun: true,
            },
          ],
          hasMore: false,
        };
      }
      if (method === 'chat.abort') return { aborted: false, runIds: [] };
      throw new Error(`unexpected method: ${method}`);
    });

    const result = await handlers.get(WorkboardIpc.StopCard)?.({}, 'card-1');

    expect(request.mock.calls.filter(([method]) => method === 'chat.abort')).toEqual([
      [
        'chat.abort',
        { sessionKey: 'agent:main:subagent:workboard-default-card-1', runId: 'run-1' },
      ],
    ]);
    expect(request).not.toHaveBeenCalledWith('workboard.cards.update', expect.anything());
    expect(result).toEqual({
      success: false,
      error: 'Gateway did not stop the linked Workboard execution',
    });
  });

  test('does not expose arbitrary gateway methods through the IPC surface', () => {
    expect([...handlers.keys()].sort()).toEqual(
      [
        WorkboardIpc.ArchiveCard,
        WorkboardIpc.CommentCard,
        WorkboardIpc.CreateCard,
        WorkboardIpc.DeleteCard,
        WorkboardIpc.Dispatch,
        WorkboardIpc.GetSnapshot,
        WorkboardIpc.MoveCard,
        WorkboardIpc.ResolveSession,
        WorkboardIpc.StartCard,
        WorkboardIpc.StopCard,
        WorkboardIpc.UpdateCard,
      ].sort(),
    );
  });

  test('does not resolve a suffix from an incomplete session page', async () => {
    request.mockResolvedValue({
      sessions: [{ key: 'agent:main:subagent:card-1' }],
      hasMore: true,
    });
    expect(await handlers.get(WorkboardIpc.ResolveSession)?.({}, 'subagent:card-1')).toMatchObject({
      success: false,
    });
  });

  test('a stale stop click preserves an already completed card', async () => {
    const card = { id: 'card-1', status: 'done', sessionKey: 'agent:main:card-1' };
    request.mockResolvedValue({ cards: [card] });
    expect(await handlers.get(WorkboardIpc.StopCard)?.({}, 'card-1')).toEqual({
      success: true,
      data: card,
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  test('does not mark stopped when the native session abort remains unconfirmed', async () => {
    request.mockImplementation((method: string) => {
      if (method === 'workboard.cards.list')
        return {
          cards: [
            { id: 'card-1', status: 'running', sessionKey: 'agent:main:card-1', updatedAt: 2 },
          ],
        };
      if (method === 'sessions.list')
        return { sessions: [{ key: 'agent:main:card-1', hasActiveRun: true }] };
      if (method === 'chat.abort') return { aborted: false };
      throw new Error('unexpected method: ' + method);
    });
    expect(await handlers.get(WorkboardIpc.StopCard)?.({}, 'card-1')).toMatchObject({
      success: false,
    });
    expect(request).not.toHaveBeenCalledWith('workboard.cards.update', expect.anything());
    expect(request).not.toHaveBeenCalledWith('tasks.cancel', expect.anything());
  });

  test('rejects a stop from a drawer showing an older linked execution before side effects', async () => {
    request.mockImplementation((method: string) => {
      if (method === 'workboard.cards.list')
        return {
          cards: [
            {
              id: 'card-1',
              status: 'running',
              sessionKey: 'agent:main:new',
              runId: 'new-run',
              taskId: 'task-1',
            },
          ],
        };
      throw new Error(`unexpected method: ${method}`);
    });
    expect(
      await handlers.get(WorkboardIpc.StopCard)?.({}, 'card-1', {
        sessionKey: 'agent:main:old',
        runId: 'old-run',
      }),
    ).toMatchObject({ success: false, error: expect.stringContaining('execution changed') });
    expect(request).toHaveBeenCalledTimes(1);
  });

  test.each(['agent:main:new', 'new', 'agent:main:old'])(
    'checks the resolved session identity before cancelling a linked task (%s)',
    async expectedSessionKey => {
      request.mockImplementation((method: string) => {
        if (method === 'workboard.cards.list')
          return {
            cards: [
              {
                id: 'card-1',
                status: 'running',
                sessionKey: 'new',
                taskId: 'task-1',
                updatedAt: 2,
              },
            ],
          };
        if (method === 'sessions.list')
          return { sessions: [{ key: 'agent:main:new', hasActiveRun: false }] };
        if (method === 'tasks.cancel') return { cancelled: true };
        if (method === 'workboard.cards.update')
          return { card: { id: 'card-1', status: 'blocked' } };
        throw new Error(`unexpected method: ${method}`);
      });
      const result = await handlers.get(WorkboardIpc.StopCard)?.({}, 'card-1', {
        sessionKey: expectedSessionKey,
        taskId: 'task-1',
      });
      expect(result).toMatchObject({ success: expectedSessionKey !== 'agent:main:old' });
      if (expectedSessionKey === 'agent:main:old') {
        expect(request).not.toHaveBeenCalledWith('tasks.cancel', expect.anything());
      }
    },
  );

  test.each(['blocked', 'done', 'review', 'replacement', 'targeted-miss', 'conflict'])(
    'reconciles %s lifecycle changes during abort without touching a replacement run',
    async outcome => {
      let card = {
        id: 'card-1',
        status: 'running',
        updatedAt: 2,
        sessionKey: 'agent:main:workboard-card-1',
        runId: 'run-1',
        execution: { status: 'running', runId: 'run-1' },
        metadata: { claim: { ownerId: 'main', expiresAt: Date.now() + 60_000 } },
      };
      let updates = 0;
      request.mockImplementation(
        (method: string, params: { expectedUpdatedAt?: number; patch?: { status: string } }) => {
          if (method === 'workboard.cards.list') return { cards: [card] };
          if (method === 'sessions.list')
            return { sessions: [{ key: card.sessionKey, hasActiveRun: true }] };
          if (method === 'chat.abort') {
            const status = ['done', 'review'].includes(outcome) ? outcome : 'blocked';
            card = { ...card, status, updatedAt: 3, execution: { ...card.execution, status } };
            if (outcome === 'replacement' || outcome === 'targeted-miss')
              card = { ...card, status: 'running', runId: 'run-2' };
            return { aborted: outcome !== 'targeted-miss' };
          }
          if (method === 'workboard.cards.update') {
            updates += 1;
            expect(params.expectedUpdatedAt).toBe(card.updatedAt);
            if (outcome === 'conflict' && updates === 1) {
              card = { ...card, updatedAt: 4 };
              throw new Error(
                'Card changed while you were editing. Review the latest values and retry.',
              );
            }
            return { card: { ...card, metadata: {}, status: params.patch?.status } };
          }
          throw new Error(`unexpected method: ${method}`);
        },
      );

      const result = await handlers.get(WorkboardIpc.StopCard)?.({}, card.id);

      expect(result).toMatchObject({
        success: !['replacement', 'targeted-miss'].includes(outcome),
      });
      expect(request.mock.calls.filter(([method]) => method === 'chat.abort')).toEqual([
        ['chat.abort', { sessionKey: card.sessionKey, runId: 'run-1' }],
      ]);
      if (outcome === 'replacement' || outcome === 'targeted-miss') expect(updates).toBe(0);
      else {
        expect(updates).toBe(outcome === 'conflict' ? 2 : 1);
        expect(request).toHaveBeenCalledWith(
          'workboard.cards.update',
          expect.objectContaining({
            patch: expect.objectContaining({ metadata: { claim: null } }),
          }),
        );
        if (outcome === 'done' || outcome === 'review') {
          expect(result).toMatchObject({
            data: { status: outcome, execution: { status: outcome } },
          });
          const stopped = result as { data: WorkboardCard };
          expect(canStartWorkboardCard({ ...stopped.data, status: 'todo' })).toBe(true);
        }
      }
    },
  );

  test.each(['task-1', 'old-task'])('checks task-only execution identity (%s)', async taskId => {
    request.mockImplementation((method: string) => {
      if (method === 'workboard.cards.list')
        return { cards: [{ id: 'card-1', status: 'running', taskId: 'task-1', updatedAt: 2 }] };
      if (method === 'tasks.cancel') return { cancelled: true };
      if (method === 'workboard.cards.update') return { card: { id: 'card-1', status: 'blocked' } };
      throw new Error(`unexpected method: ${method}`);
    });
    expect(await handlers.get(WorkboardIpc.StopCard)?.({}, 'card-1', { taskId })).toMatchObject({
      success: false,
    });
    if (taskId !== 'task-1') expect(request).toHaveBeenCalledTimes(1);
  });
});
