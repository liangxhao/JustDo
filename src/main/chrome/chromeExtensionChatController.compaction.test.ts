import { expect, it, vi } from 'vitest';

import { CoworkSessionSource } from '../../shared/cowork/sessionSource';
import { ChromeExtensionChatController } from './chromeExtensionChatController';

const key = 'agent:main:chrome-session';
const operationId = '11111111-1111-4111-8111-111111111111';
const assertCurrent = () => {};

function fixture() {
  const session = {
    id: 'chrome-thread',
    source: CoworkSessionSource.ChromeExtension,
    agentId: 'main',
    cwd: '/workspace',
    permissionMode: 'ask',
    nativeSessionKey: key as string | undefined,
  };
  const native = {
    key, sessionId: 'physical-1', lifecycleRevision: 'revision-1', hasActiveRun: false,
  };
  let generation = 1;
  let resolveCompact!: (value: unknown) => void;
  let rejectCompact!: (error: unknown) => void;
  const compact = new Promise<unknown>((resolve, reject) => {
    resolveCompact = resolve;
    rejectCompact = reject;
  });
  const request = vi.fn(async (method: string, _params: unknown, _options?: unknown): Promise<unknown> => {
    if (method === 'sessions.describe') return { session: native };
    if (method === 'models.list') return { models: [] };
    if (method === 'sessions.compact') return compact;
    throw new Error(`Unexpected method ${method}`);
  });
  const client = { request };
  const runtime = { getGatewayClient: () => client, getGatewayClientGeneration: () => generation };
  const getSessionRuntimeStatus = vi.fn(async () => ({ known: true, running: false }));
  const controller = new ChromeExtensionChatController({
    getStore: () => ({
      getSession: () => session,
      listAgents: () => [],
      getConfig: () => ({ workingDirectory: session.cwd }),
    }) as never,
    getRuntime: () => runtime as never,
    getRouter: () => ({ isSessionActive: () => false, getSessionRuntimeStatus }) as never,
    ensureEngineRunning: vi.fn(),
  });
  return {
    controller, native, session, request, resolveCompact, rejectCompact, getSessionRuntimeStatus,
    reconnect: () => { generation += 1; },
    calls: () => request.mock.calls.map(([method, params]) => [method, params]),
  };
}

it('starts the native operation once and exposes only the unsettled operation to the composer', async () => {
  const f = fixture();
  const start = () => f.controller.compactThread(f.session.id, operationId, assertCurrent);
  await expect(start()).resolves.toEqual({ operationId, status: 'pending' });
  await expect(start()).resolves.toEqual({ operationId, status: 'pending' });
  expect(f.calls()).toEqual([
    ['sessions.describe', { key, agentId: 'main' }],
    ['sessions.compact', { key, operationId }],
  ]);
  await expect(f.controller.sendMessage({ sessionId: f.session.id, message: 'Next message' }))
    .rejects.toThrow('pending submission');
  await expect(f.controller.getComposerOptions(f.session.id)).resolves.toMatchObject({
    pendingCompaction: { operationId, status: 'pending' },
  });

  f.resolveCompact({ key, operationId, outcome: 'completed' });
  await vi.waitFor(async () => {
    await expect(f.controller.readThreadCompaction(f.session.id, operationId, assertCurrent))
      .resolves.toEqual({ operationId, status: 'completed' });
  });
  await expect(f.controller.getComposerOptions(f.session.id)).resolves.not.toHaveProperty('pendingCompaction');
  expect(f.calls().filter(([method]) => method === 'sessions.compact')).toHaveLength(1);
});

it('requires a native binding and rechecks runtime activity just before dispatch', async () => {
  const f = fixture();
  f.session.nativeSessionKey = undefined;
  await expect(f.controller.compactThread(f.session.id, operationId, assertCurrent))
    .rejects.toMatchObject({ requestSent: false });
  expect(f.request).not.toHaveBeenCalled();

  f.session.nativeSessionKey = key;
  f.native.hasActiveRun = true;
  await expect(f.controller.compactThread(f.session.id, operationId, assertCurrent))
    .rejects.toMatchObject({ requestSent: false });
  expect(f.calls()).toEqual([['sessions.describe', { key, agentId: 'main' }]]);
});

it('requires the exact native receipt before settling a lost compaction response', async () => {
  const f = fixture();
  await f.controller.compactThread(f.session.id, operationId, assertCurrent);
  f.rejectCompact(new Error('Disconnected during compaction'));
  f.request.mockResolvedValueOnce({ key, operationId: 'another-operation', phase: 'settled', admitted: true, outcome: 'completed' });

  await expect(f.controller.readThreadCompaction(f.session.id, operationId, assertCurrent))
    .resolves.toEqual({ operationId, status: 'unknown' });
  await expect(f.controller.sendMessage({ sessionId: f.session.id, message: 'Wait for compaction' }))
    .rejects.toThrow('pending submission');

  f.request.mockResolvedValueOnce({ key, operationId, phase: 'settled', admitted: true, outcome: 'skipped' });
  await expect(f.controller.readThreadCompaction(f.session.id, operationId, assertCurrent))
    .resolves.toEqual({ operationId, status: 'skipped' });
  expect(f.calls().slice(-2)).toEqual([
    ['sessions.compaction.status', { key, operationId }],
    ['sessions.compaction.status', { key, operationId }],
  ]);
});

it('fences a retired owned request only after the native status is unknown', async () => {
  const f = fixture();
  await f.controller.compactThread(f.session.id, operationId, assertCurrent);
  f.reconnect();
  f.request.mockResolvedValueOnce({ key, operationId, admitted: true, phase: 'in-progress' });
  await expect(f.controller.readThreadCompaction(f.session.id, operationId, assertCurrent))
    .resolves.toEqual({ operationId, status: 'pending' });
  expect(f.calls().at(-1)).toEqual(['sessions.compaction.status', { key, operationId }]);

  f.request
    .mockResolvedValueOnce({ key, operationId, phase: 'unknown' })
    .mockResolvedValueOnce({ key, operationId, admitted: false, phase: 'settled', outcome: 'aborted' });
  await expect(f.controller.readThreadCompaction(f.session.id, operationId, assertCurrent))
    .resolves.toEqual({ operationId, status: 'unconfirmed' });
  expect(f.calls().at(-1)).toEqual(['sessions.compaction.abort', { key, operationId }]);
});

it('keeps a missing unowned compaction unknown and only reads native status', async () => {
  const f = fixture();
  f.request.mockResolvedValueOnce({ key, operationId, phase: 'unknown' });

  await expect(f.controller.readThreadCompaction(f.session.id, operationId, assertCurrent))
    .resolves.toEqual({ operationId, status: 'unknown' });
  expect(f.calls()).toEqual([['sessions.compaction.status', { key, operationId }]]);
});
