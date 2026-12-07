import { beforeEach, expect, test, vi } from 'vitest';

import { behaviorSessionParticipants, type BehaviorSubmissionParticipant } from '../../../../tests/plugins/host/mainBehaviorParticipants';
import { SessionRunBeginErrorCode, SessionRunIpc, type SessionRunTiming } from '../../../shared/cowork/sessionRun';
import type { CoworkStore } from '../../data/coworkStore';
import type { CoworkEngineRouter } from '../../engine';
import {
  getSessionRuntimeStatus,
  getSessionRuntimeStatuses,
  invalidateTargetedSessionStatusChecks,
  isRuntimeSessionRowActive,
  isRuntimeSessionRowMainActive,
  runtimeRowString,
  type RuntimeSessionStatusContext,
} from '../../engine/openclaw/runtimeSessionStatus';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, handler) } }));

import { registerCoworkSessionHandlers } from './sessions';

beforeEach(() => handlers.clear());

const workspaceEvent = {};

function fixture(
  getStartupEngineNotReadyResponse?: () => { success: boolean; code: string; error: string } | undefined,
  getSubmissionParticipant?: () => BehaviorSubmissionParticipant,
) {
  const sessionId = '43795fc3-437a-4f60-b731-1d115d2b8787';
  const key = `agent:main:justdo:${sessionId}`;
  const source = { id: sessionId, agentId: 'main', cwd: '/workspace', permissionMode: 'ask',
    status: 'idle', nativeSessionKey: key, historyBinding: { nativeSessionId: 'native-current' } };
  const checkpoint = { id: 'restart-checkpoint', sessionId, clientTurnId: 'old-run',
    state: 'aborted', startedAt: 100, acceptedAt: 100, endedAt: 100 };
  const next = { sessionId, clientTurnId: 'new-input', startedAt: 200, expectedWorkspaceRoot: source.cwd };
  const beginSessionRun = vi.fn(input => ({ ...input, id: 'new-receipt', state: 'running' }));
  const getLatestSessionRun = vi.fn<() => unknown>(() => checkpoint);
  const finishSessionRun = vi.fn();
  const reopenSessionRun = vi.fn(() => ({ ...checkpoint, state: 'running' }));
  const bindSessionRunRootRun = vi.fn((_id: string, rootRunId: string) => {
    const current = getLatestSessionRun() as SessionRunTiming;
    const timing = { ...current, rootRunId, acceptedAt: current.acceptedAt ?? 150 };
    getLatestSessionRun.mockReturnValue(timing);
    return timing;
  });
  const registerUnknownSessionRun = vi.fn();
  const stopSession = vi.fn().mockResolvedValue(undefined);
  const requestGateway = vi.fn();
  const store = {
    getSession: () => source, getAgent: () => ({ enabled: true }),
    getSessionRun: () => undefined,
    getSessionRuns: () => [checkpoint], getLatestSessionRun, beginSessionRun,
    reopenSessionRun, finishSessionRun, bindSessionRunRootRun,
  } as unknown as CoworkStore;
  const native = { key, agentId: 'main', sessionId: 'native-current', lifecycleRevision: 'revision', hasActiveRun: false };
  const request = vi.fn().mockResolvedValue({ session: native });
  const state = { active: false, generation: 1 };
  const unknownRuns = new Map<string, unknown>();
  const context = {
    store, ensureGatewayClientReady: async () => {}, gatewayClient: { request },
    get gatewayClientGeneration() { return state.generation; },
    targetedSessionStatusChecks: new Map(), unknownSessionRuns: unknownRuns,
    targetedSessionStatusWarnings: new Map(),
    disconnectedSessionIds: new Set(), disconnectedRecoveryPromises: new Map(),
    reconcileDisconnectedTurn: vi.fn(async () => {}),
    compactionInFlightSessionIds: new Set(), isSessionActive: () => state.active,
    getActiveRunId: () => undefined,
    goalContinuationCoordinator: { getSnapshot: () => undefined },
    getSessionKeysForSession: () => [key],
    runtimeRowString, isRuntimeSessionRowMainActive, isRuntimeSessionRowActive,
    // An unrelated publication can invalidate a full roster during pagination.
    // This is a genuine unknown snapshot, never permission to assume idle.
    getRuntimeSessionSnapshot: vi.fn(async () => ({ known: false, sessions: [], hasMore: false })),
    getSessionRuntimeStatuses: (ids: string[], options: Parameters<typeof getSessionRuntimeStatuses>[1]) =>
      getSessionRuntimeStatuses.call(context, ids, options),
    rootRunIdBySession: new Map(), subagentStatusCache: new Map(),
  } as unknown as RuntimeSessionStatusContext;
  registerCoworkSessionHandlers({ getCoworkStore: () => store,
    isAllowedWorkspaceSender: event => event === workspaceEvent,
    getStartupEngineNotReadyResponse,
    requestGateway,
    ...(getSubmissionParticipant ? {
      getSessionPlugins: () => behaviorSessionParticipants(undefined, getSubmissionParticipant()),
    } : {}),
    getCoworkEngineRouter: () => ({ registerUnknownSessionRun, stopSession, getSessionRuntimeStatus: (id: string, options: Parameters<typeof getSessionRuntimeStatus>[1]) =>
      getSessionRuntimeStatus.call(context, id, options) }) as CoworkEngineRouter,
    setSessionPermissionMode: vi.fn() });
  return { context, request, native, source, state, beginSessionRun, key, unknownRuns,
    checkpoint, getLatestSessionRun, finishSessionRun, reopenSessionRun, registerUnknownSessionRun,
    requestGateway,
    send: (pluginPrompt?: string, event = {}) => handlers.get('cowork:session:run:begin')!(event, {
      ...next, ...(pluginPrompt ? { pluginPrompt } : {}),
    }) };
}

test('authorizes a distinct native followup while retaining the tracked unknown primary send', async () => {
  const f = fixture();
  const { sessionId, id, clientTurnId: runId } = f.checkpoint;
  const input = { sessionId, id, runId, sessionKey: f.key, workspaceRoot: f.source.cwd };
  const authorize = handlers.get(SessionRunIpc.AuthorizeUnknownFollowup)!;
  const markUnknown = handlers.get(SessionRunIpc.Unknown)!;
  f.getLatestSessionRun.mockReturnValue({ id, sessionId, clientTurnId: runId, state: 'running', startedAt: 100 });

  expect(await authorize(workspaceEvent, input)).toEqual({ success: false });
  expect(await markUnknown(workspaceEvent, { sessionId, id })).toMatchObject({ success: true });
  expect(await authorize(workspaceEvent, input)).toEqual({ success: true, permissionMode: 'ask' });
  await expect(f.send()).resolves.toMatchObject({ success: false, errorCode: SessionRunBeginErrorCode.RuntimeActive });

  expect(f.registerUnknownSessionRun).toHaveBeenCalledExactlyOnceWith(sessionId, runId, { cancelled: false });
  expect(f.finishSessionRun).not.toHaveBeenCalled();
  expect(f.beginSessionRun).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
});

test('rejects unknown followup authorization for another sender, target, or cancelled send', async () => {
  const f = fixture();
  const { sessionId, id, clientTurnId: runId } = f.checkpoint;
  const input = { sessionId, id, runId, sessionKey: f.key, workspaceRoot: f.source.cwd };
  const authorize = handlers.get(SessionRunIpc.AuthorizeUnknownFollowup)!;
  const markUnknown = handlers.get(SessionRunIpc.Unknown)!;
  f.getLatestSessionRun.mockReturnValue({ id, sessionId, clientTurnId: runId, state: 'running', startedAt: 100 });
  expect(await markUnknown(workspaceEvent, { sessionId, id })).toMatchObject({ success: true });

  expect(await authorize({}, input)).toEqual({ success: false });
  expect(await authorize(workspaceEvent, { ...input, sessionKey: 'agent:main:another' }))
    .toEqual({ success: false });
  expect(await authorize(workspaceEvent, { ...input, runId: 'different-run' })).toEqual({ success: false });
  expect(await authorize(workspaceEvent, { ...input, workspaceRoot: '/previous-workspace' }))
    .toMatchObject({ success: false });
  expect(await markUnknown(workspaceEvent, { sessionId, id, cancelled: true })).toMatchObject({ success: true });
  expect(await authorize(workspaceEvent, input)).toEqual({ success: false });
  expect(f.beginSessionRun).not.toHaveBeenCalled();
});

test('continues to authorize distinct followups after native Yield confirms the original admission', async () => {
  const f = fixture();
  const { sessionId, id, clientTurnId: runId } = f.checkpoint;
  const input = { sessionId, id, runId, sessionKey: f.key, workspaceRoot: f.source.cwd };
  const authorize = handlers.get(SessionRunIpc.AuthorizeUnknownFollowup)!;
  const markUnknown = handlers.get(SessionRunIpc.Unknown)!;
  const status = handlers.get('cowork:session:runtimeStatus')!;
  const stop = handlers.get('cowork:session:stop')!;
  const waiting = { ...f.native, hasActiveSubagentRun: true };
  f.getLatestSessionRun.mockReturnValue({ id, sessionId, clientTurnId: runId, state: 'running', startedAt: 100 });
  f.request.mockResolvedValue({ session: waiting });
  vi.mocked(f.context.getRuntimeSessionSnapshot).mockResolvedValue({ known: true, sessions: [waiting], hasMore: false });
  f.requestGateway.mockResolvedValue({ runId, status: 'ok', yielded: true });

  expect(await markUnknown(workspaceEvent, { sessionId, id })).toMatchObject({ success: true });
  await expect(status(workspaceEvent, sessionId, { includeSubagents: true })).resolves.toMatchObject({
    known: true, mainRunning: false, subagentRunning: true,
    timing: { id, state: 'running', rootRunId: runId, acceptedAt: 150 },
  });
  expect(await authorize(workspaceEvent, input)).toEqual({ success: true, permissionMode: 'ask' });
  const admitted = f.getLatestSessionRun() as SessionRunTiming;
  f.getLatestSessionRun.mockReturnValue({ ...admitted, rootRunId: 'native-successor' });
  expect(await authorize(workspaceEvent, input)).toEqual({ success: true, permissionMode: 'ask' });
  expect(await authorize(workspaceEvent, { ...input, runId: 'different-run' })).toEqual({ success: false });
  expect(await stop(workspaceEvent, sessionId)).toMatchObject({ success: true });
  expect(await authorize(workspaceEvent, input)).toEqual({ success: false });
  expect(f.registerUnknownSessionRun).toHaveBeenCalledOnce();
  expect(f.finishSessionRun).not.toHaveBeenCalled();
});

test('keeps a settled first turn closed when unknown registration arrives late', async () => {
  const f = fixture();
  const { sessionId, id } = f.checkpoint;
  const markUnknown = handlers.get(SessionRunIpc.Unknown)!;
  f.getLatestSessionRun.mockReturnValue({ ...f.checkpoint, state: 'completed' });

  expect(await markUnknown(workspaceEvent, { sessionId, id, requireRunning: true }))
    .toMatchObject({ success: false });
  expect(f.reopenSessionRun).not.toHaveBeenCalled();
  expect(f.registerUnknownSessionRun).not.toHaveBeenCalled();
});

test('admits an existing main input from its current native row despite unrelated roster changes', async () => {
  const f = fixture();
  f.request.mockImplementation(async () => {
    invalidateTargetedSessionStatusChecks(f.context.targetedSessionStatusChecks, {
      session: { key: 'agent:other:independent-root', controlOwnerSessionKey: null },
    });
    return { session: f.native };
  });

  await expect(f.send()).resolves.toMatchObject({ success: true, timing: { id: 'new-receipt' } });
  expect(f.request).toHaveBeenCalledExactlyOnceWith('sessions.describe', { key: f.key, agentId: 'main' });
  expect(f.context.getRuntimeSessionSnapshot).not.toHaveBeenCalled();
  expect(f.beginSessionRun).toHaveBeenCalledOnce();
});

test('rejects input immediately during engine preparation without waiting for native runtime reads', async () => {
  let pending = true;
  const f = fixture(() => pending ? { success: false, code: 'ENGINE_NOT_READY', error: 'starting' } : undefined);
  await expect(f.send()).resolves.toMatchObject({ success: false, code: 'ENGINE_NOT_READY' });
  expect(f.request).not.toHaveBeenCalled();
  expect(f.beginSessionRun).not.toHaveBeenCalled();
  pending = false;
  await expect(f.send()).resolves.toMatchObject({ success: true });
});

test('rechecks startup admission after a native status read before creating a run receipt', async () => {
  let pending = false;
  const f = fixture(() => pending ? { success: false, code: 'ENGINE_NOT_READY', error: 'starting' } : undefined);
  f.request.mockImplementation(async () => { pending = true; return { session: f.native }; });
  await expect(f.send()).resolves.toMatchObject({ success: false, code: 'ENGINE_NOT_READY' });
  expect(f.beginSessionRun).not.toHaveBeenCalled();
});

test('rejects a send prepared before a completed workspace change', async () => {
  const f = fixture();
  f.source.cwd = '/new-workspace';
  await expect(f.send()).resolves.toMatchObject({ success: false, error: expect.any(String) });
  expect(f.beginSessionRun).not.toHaveBeenCalled();
});

test('rechecks the prepared workspace after asynchronous plugin admission', async () => {
  const launch = {
    releaseIfSettled: vi.fn().mockResolvedValue(true),
    register: vi.fn(async () => { f.source.cwd = '/new-workspace'; }),
    cancel: vi.fn().mockResolvedValue(undefined),
  };
  const f = fixture(undefined, () => launch);
  await expect(f.send('explicit-input')).resolves.toMatchObject({ success: false });
  expect(launch.cancel).toHaveBeenCalledWith(f.source.id, 'new-input');
  expect(f.beginSessionRun).not.toHaveBeenCalled();
});

test('retires the exact plugin reservation if startup admission changes while registration is in flight', async () => {
  let pending = false;
  const launch = {
    releaseIfSettled: vi.fn().mockResolvedValue(true),
    register: vi.fn(async () => { pending = true; }),
    cancel: vi.fn().mockResolvedValue(undefined),
  };
  const f = fixture(() => pending ? { success: false, code: 'ENGINE_NOT_READY', error: 'starting' } : undefined,
    () => launch as unknown as BehaviorSubmissionParticipant);
  await expect(f.send('Compare approaches')).resolves.toMatchObject({ success: false, code: 'ENGINE_NOT_READY' });
  expect(launch.cancel).toHaveBeenCalledExactlyOnceWith(f.source.id, 'new-input');
  expect(f.beginSessionRun).not.toHaveBeenCalled();
});

test.each(['accepted-run', 'replacement-checkpoint', 'removed'])(
  'does not reconcile or overwrite a %s that replaces the checkpoint during the exact read', async kind => {
    const f = fixture();
    f.request.mockImplementation(async () => {
      f.getLatestSessionRun.mockReturnValue(kind === 'removed' ? undefined : {
        ...f.checkpoint, id: 'replacement',
        ...(kind === 'accepted-run' ? { state: 'running', startedAt: 200, acceptedAt: 201, endedAt: undefined } : {}),
      });
      return { session: f.native };
    });
    await expect(f.send()).resolves.toMatchObject({ success: false, errorCode: SessionRunBeginErrorCode.RuntimeUnknown });
    expect(f.beginSessionRun).not.toHaveBeenCalled();
    expect(f.finishSessionRun).not.toHaveBeenCalled();
    expect(f.reopenSessionRun).not.toHaveBeenCalled();
    expect(f.context.getRuntimeSessionSnapshot).not.toHaveBeenCalled();
  },
);

test('admits a new turn in a restored workspace session while only its subagents are active', async () => {
  const f = fixture();
  f.request.mockResolvedValue({ session: { ...f.native, hasActiveSubagentRun: true } });

  await expect(f.send(undefined, workspaceEvent)).resolves.toMatchObject({
    success: true, timing: { id: 'new-receipt', clientTurnId: 'new-input' },
  });
  expect(f.reopenSessionRun).not.toHaveBeenCalled();
  expect(f.beginSessionRun).toHaveBeenCalledOnce();
  expect(f.finishSessionRun).not.toHaveBeenCalled();
});

test.each([
  { name: 'main still running', event: workspaceEvent, mainRunning: true },
  { name: 'explicit plugin input', event: workspaceEvent, pluginPrompt: 'explicit-input' },
  { name: 'non-workspace sender', event: {} },
])('retains the restart admission fence for $name', async ({ event, mainRunning, pluginPrompt }) => {
  const f = fixture();
  f.request.mockResolvedValue({ session: { ...f.native, hasActiveRun: mainRunning ?? false, hasActiveSubagentRun: true } });
  await expect(f.send(pluginPrompt, event)).resolves.toMatchObject({
    success: false, errorCode: SessionRunBeginErrorCode.RuntimeActive,
  });
  expect(f.beginSessionRun).not.toHaveBeenCalled();
});

test.each(['absent', 'unbound-absent', 'foreign', 'error', 'target-changed', 'ancestor-unknown', 'connection-changed'])(
  'retains the startup checkpoint without admitting input when native evidence is %s', async kind => {
    const f = fixture();
    if (kind === 'absent') f.request.mockResolvedValue({ session: null });
    if (kind === 'unbound-absent') {
      Reflect.deleteProperty(f.source, 'nativeSessionKey');
      Reflect.deleteProperty(f.source, 'historyBinding');
      f.request.mockResolvedValue({ session: null });
    }
    if (kind === 'foreign') f.request.mockResolvedValue({ session: { ...f.native, sessionId: 'replacement' } });
    if (kind === 'error') f.request.mockRejectedValue(new Error('UNAVAILABLE'));
    if (kind === 'target-changed' || kind === 'ancestor-unknown' || kind === 'connection-changed') {
      f.request.mockImplementation(async () => {
        if (kind === 'connection-changed') f.state.generation += 1;
        else invalidateTargetedSessionStatusChecks(f.context.targetedSessionStatusChecks,
          kind === 'target-changed' ? { session: { key: f.key, controlOwnerSessionKey: null } }
            : { session: { key: 'agent:other:child', spawnedBy: 'unknown-ancestor' } });
        return { session: f.native };
      });
    }
    await expect(f.send()).resolves.toMatchObject({ success: false, errorCode: SessionRunBeginErrorCode.RuntimeUnknown });
    expect(f.request).toHaveBeenCalledTimes(kind === 'target-changed' || kind === 'ancestor-unknown' ? 2 : 1);
    expect(f.beginSessionRun).not.toHaveBeenCalled();
  },
);

test.each(['unknown', 'disconnected', 'recovery-pending', 'local-active'])('retains existing %s custody before a native read', async kind => {
  const f = fixture();
  const sessionId = f.native.key.split(':').at(-1)!;
  if (kind === 'unknown') f.unknownRuns.set(sessionId, {});
  if (kind === 'disconnected') f.context.disconnectedSessionIds.add(sessionId);
  if (kind === 'recovery-pending') f.context.disconnectedRecoveryPromises.set(sessionId, Promise.resolve());
  if (kind === 'local-active') f.state.active = true;
  await expect(f.send()).resolves.toMatchObject({ success: false,
    errorCode: kind === 'local-active' ? SessionRunBeginErrorCode.RuntimeActive : SessionRunBeginErrorCode.RuntimeUnknown });
  expect(f.request).not.toHaveBeenCalled();
  expect(f.context.reconcileDisconnectedTurn).not.toHaveBeenCalled();
  expect(f.beginSessionRun).not.toHaveBeenCalled();
  if (kind === 'unknown') expect(f.unknownRuns.has(sessionId)).toBe(true);
  if (kind === 'disconnected') expect(f.context.disconnectedSessionIds.has(sessionId)).toBe(true);
  if (kind === 'recovery-pending') expect(f.context.disconnectedRecoveryPromises.has(sessionId)).toBe(true);
});
