import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { CUSTODY_RPC } from '@runtime-services/sdk/custody';
import { custodyResourceId } from '@runtime-services/sdk/custody-client';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  TeamDiscussionGateway as Gateway,
  type TeamDiscussionRoom,
  teamDiscussionSessionKey,
} from '../../app/contracts/teamDiscussion';
import type { DiscussionMemberExecution } from '../../contracts/discussionExecution';
import { discussionOperationId } from '../../runtime/discussion/receipt';
import { initializeTeamDiscussionTables } from '../data/teamDiscussionStore';
import type { TeamHostAgent, TeamHostRuntimeAgent, TeamHostStore as CoworkStore } from '../ports';
import { TeamDiscussionCoordinator } from './teamDiscussionCoordinator';

let db: DatabaseSync;
let coordinator: TeamDiscussionCoordinator;
let root: string;
const request = vi.fn();
const connectedRequest = vi.fn();
const changed = vi.fn();
const ensureReady = vi.fn<() => Promise<void>>();
const createSession = vi.fn(() => ({ id: 'linked-task' }));
const isSourceDeleting = vi.fn<(sessionId: string) => boolean>();
const isExtensionEnabled = vi.fn<() => boolean>();
const disabledAgents = new Set<string>();
const executionPreferences = new Map<string, Partial<TeamHostAgent>>();
const runtimeAgents = new Map<string, TeamHostRuntimeAgent>();
let sourcePermissionMode: 'ask' | 'auto' | 'full';
let gatewayTimeoutCap: number | undefined;
const send = {
  roomId: 'room',
  requestId: 'request',
  expectedRevision: 1,
  message: 'Discuss this',
  selectedAgentIds: [],
  rounds: 2,
};
function preparedMembers(params: Record<string, unknown>, permissionMode = 'guarded') {
  if (params.executionSelections) permissionMode = ({ ask: 'guarded', auto: 'workspace', full: 'full' } as const)[
    params.permissionMode as 'ask' | 'auto' | 'full'];
  return {
    members: (params.agentIds as string[]).map(agentId => ({
      agentId,
      sessionId: `session-${agentId}`,
      lifecycleRevision: 'revision',
      sessionRoot: root,
      permissionMode,
      ...((params.executionSelections as DiscussionMemberExecution[] | undefined)?.find(member => member.agentId === agentId)
        ? (() => {
            const member = (params.executionSelections as DiscussionMemberExecution[]).find(item => item.agentId === agentId)!;
            return { executionBinding: { sessionKey: teamDiscussionSessionKey(String(params.roomId), agentId),
              sessionId: `session-${agentId}`, lifecycleRevision: 'revision',
              runtimeId: member.selection.runtimeId, modelRef: member.modelRef } };
          })() : {}),
    })),
  };
}
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'team-coordinator-'));
  db = new DatabaseSync(':memory:');
  let transactionId = 0;
  const adapter = {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare(sql),
    transaction:
      <T>(operation: () => T) =>
      () => {
        const savepoint = `team_transaction_${transactionId++}`;
        db.exec(`SAVEPOINT ${savepoint}`);
        try {
          const value = operation();
          db.exec(`RELEASE ${savepoint}`);
          return value;
        } catch (error) {
          db.exec(`ROLLBACK TO ${savepoint}`);
          db.exec(`RELEASE ${savepoint}`);
          throw error;
        }
      },
  } as unknown as Database.Database;
  initializeTeamDiscussionTables(adapter);
  request
    .mockReset()
    .mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === Gateway.ResolveExecution) {
        const selection = params.selection as DiscussionMemberExecution['selection'];
        return { runtimeId: selection.runtimeId, modelRef: selection.model.kind === 'provider'
          ? selection.model.ref : selection.model.kind === 'native'
            ? `${selection.runtimeId}/${selection.model.id}` : 'internal/default' };
      }
      if (method === 'acpx.agentRuntimes.list') return { runtimes: [{ runtimeId: 'acp-claude', registered: true,
        verifiedUseCases: ['conversation', 'discussion'], permissionModes: ['full'] }] };
      if (method === 'acpx.agentRuntimes.resolve') return { runtimeId: params.runtimeId, registered: true,
        modelRef: `${params.runtimeId}/${(params.model as { id: string }).id}`,
        verifiedUseCases: ['conversation', 'discussion'], permissionModes: ['full'] };
      if (method === Gateway.Prepare) return preparedMembers(params);
      if (method === Gateway.Validate) return { valid: true };
      if (method === Gateway.Start)
        return {
          roomId: (params.room as TeamDiscussionRoom).id,
          discussionId: params.discussionId,
          state: 'running',
          executions: [],
        };
      if (method === Gateway.History) return { messages: [] };
      if (method === Gateway.Summary && params.operation === 'source')
        return { source: { sessionId: 'native-source', lifecycleRevision: 'source-revision' } };
      return { state: 'unknown' };
    });
  createSession.mockClear();
  connectedRequest.mockReset().mockRejectedValue(new Error('offline'));
  changed.mockReset();
  ensureReady.mockReset().mockResolvedValue(undefined);
  isSourceDeleting.mockReset().mockReturnValue(false);
  isExtensionEnabled.mockReset().mockReturnValue(true);
  disabledAgents.clear();
  executionPreferences.clear();
  runtimeAgents.clear();
  sourcePermissionMode = 'ask';
  gatewayTimeoutCap = 300_000;
  coordinator = new TeamDiscussionCoordinator({
    isExtensionEnabled,
    isSourceDeleting,
    getDatabase: () => adapter,
    getStore: () =>
      ({
        getAgent: (id: string) => runtimeAgents.get(id) ??
          { id, name: id, enabled: !disabledAgents.has(id), ...executionPreferences.get(id) },
        listAgents: () => ['alice', 'bob', 'carol', 'dave', 'erin', 'frank'].map(id => ({
          id, name: id, enabled: !disabledAgents.has(id), ...executionPreferences.get(id),
        })),
        listRuntimeAgents: () => Array.from(runtimeAgents.values()),
        getSession: (id: string) =>
          ['source', 'other', 'linked-task'].includes(id)
            ? { id, agentId: 'main', cwd: root, permissionMode: sourcePermissionMode, executionMode: 'local' }
            : undefined,
        createSession,
      }) as unknown as CoworkStore,
    ensureReady,
    get gatewayRequestTimeoutMaxMs() { return gatewayTimeoutCap; },
    requestGateway: request,
    requestConnectedGateway: connectedRequest,
    onChanged: changed,
  });
  const room: TeamDiscussionRoom = {
    id: 'room',
    title: 'Discussion',
    cwd: root,
    permissionMode: 'ask',
    readOnly: true,
    members: ['alice', 'bob'].map(agentId => ({
      agentId,
      name: agentId,
      sessionId: `session-${agentId}`,
      lifecycleRevision: 'revision',
    })),
    rounds: 2,
    revision: 1,
    generation: 0,
    state: 'ready',
    createdAt: 1,
    updatedAt: 1,
  };
  coordinator.metadata.create(room);
});
afterEach(() => {
  coordinator.dispose();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function mockHolding() {
  const original = request.getMockImplementation()!;
  const entries = new Map<
    string,
    { send: typeof send; fingerprint: string; entryId: string; identity: Record<string, unknown> }
  >();
  request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === Gateway.Health) return { available: true };
    if (method === Gateway.HoldingPrepare)
      return {
        ...params,
        resourceId: custodyResourceId('agent-team', params.roomId as string),
        epoch: params.generation,
        sessionKey: `agent:${params.agentId}:harness:retired-holding:${params.roomId}:${params.generation}`,
        sessionId: 'holding-native',
        lifecycleRevision: 'holding-revision',
      };
    if (method === CUSTODY_RPC.cancel) return { cancelled: true };
    if (method === Gateway.HoldingSave) {
      const input = params.send as typeof send;
      const entry = {
        send: input,
        identity: params.identity as Record<string, unknown>,
        fingerprint: params.fingerprint as string,
        entryId: `entry-${input.requestId}`,
      };
      entries.set(input.requestId, entry);
      return { state: 'saved', requestId: input.requestId, ...entry };
    }
    if (method === Gateway.HoldingRead || method === Gateway.HoldingStatus) {
      const entry = entries.get(params.requestId as string);
      return entry
        ? { state: 'saved', requestId: params.requestId, ...entry }
        : { state: 'unknown' };
    }
    if (method === CUSTODY_RPC.inspect) {
      const entry = entries.get(params.operationId as string);
      return { ...params, state: entry ? 'saved' : 'unknown',
        ...(entry ? { entryId: entry.entryId } : {}) };
    }
    return original(method, params);
  });
  connectedRequest.mockImplementation((...args) => request(...args));
  return entries;
}

function deferGatewayRequest(target: string, operation?: string) {
  const original = request.getMockImplementation()!;
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => {
    resume = resolve;
  });
  let entered!: () => void;
  const reached = new Promise<void>(resolve => {
    entered = resolve;
  });
  request.mockImplementation(async (method, params) => {
    if (method === target && (operation === undefined || params.operation === operation)) {
      entered();
      await waiting;
    }
    return original(method, params);
  });
  return { reached, resume };
}

async function disableAndReenable(): Promise<void> {
  const release = await coordinator.cancelPendingForDisable();
  isExtensionEnabled.mockReturnValue(false);
  release();
  isExtensionEnabled.mockReturnValue(true);
}

it.each([
  ['send', 'stop'],
  ['enqueue', 'stop'],
  ['send', 'disable'],
  ['enqueue', 'disable'],
] as const)(
  'rejects an old %s continuation after %s completes during validation',
  async (action, cancel) => {
    mockHolding();
    const validation = deferGatewayRequest(Gateway.Validate);
    const pending = coordinator[action](send);
    await validation.reached;

    if (cancel === 'stop') await coordinator.stop('room');
    else await disableAndReenable();
    validation.resume();

    await expect(pending).rejects.toThrow('teamDiscussionSessionChanged');
    expect(coordinator.metadata.latestRun('room')).toBeUndefined();
    expect(coordinator.metadata.queue.list('room')).toHaveLength(0);
    expect(
      request.mock.calls.some(([method]) => [Gateway.Start, Gateway.HoldingSave].includes(method)),
    ).toBe(false);

    const fresh = await coordinator[action]({ ...send, requestId: 'fresh' });
    expect(action === 'send' ? fresh.state : fresh.pendingInputs?.[0].state).toBe(
      action === 'send' ? 'running' : 'queued',
    );
  },
);

it('keeps admission fenced until every overlapping Stop has completed', async () => {
  let resumeSecond!: () => void;
  const secondCancel = new Promise<void>(resolve => {
    resumeSecond = resolve;
  });
  let cancellationCount = 0;
  connectedRequest.mockImplementation(async method => {
    if (method === CUSTODY_RPC.cancel && ++cancellationCount === 2) await secondCancel;
    return { cancelled: true };
  });

  const first = coordinator.stop('room');
  const second = coordinator.stop('room');
  await first;
  await expect(coordinator.send(send)).rejects.toThrow('teamDiscussionBusy');
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);

  resumeSecond();
  await second;
  expect((await coordinator.send({ ...send, requestId: 'after-stops' })).state).toBe('running');
});

it('rejects a new direct send when a member is disabled during validation', async () => {
  const validation = deferGatewayRequest(Gateway.Validate);
  const pending = coordinator.send(send);
  await validation.reached;
  disabledAgents.add('alice');
  validation.resume();

  await expect(pending).rejects.toThrow('teamDiscussionInvalidMembers');
  expect(coordinator.metadata.latestRun('room')).toBeUndefined();
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('rechecks member admission after product reservation before starting the native batch', async () => {
  changed.mockImplementationOnce(() => disabledAgents.add('alice'));

  await expect(coordinator.send(send)).rejects.toThrow('teamDiscussionInvalidMembers');

  expect(coordinator.metadata.latestRun('room')?.state).toBe('failed');
  expect(coordinator.metadata.get('room')?.state).toBe('ready');
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('stores pending input in the native holding session without starting another active discussion', async () => {
  mockHolding();
  await coordinator.send({ ...send, requestId: 'active' });
  const room = await coordinator.enqueue(send);
  expect(room.pendingInputs).toEqual([
    expect.objectContaining({ requestId: 'request', state: 'queued' }),
  ]);
  expect(request.mock.calls.filter(([method]) => method === Gateway.Start)).toHaveLength(1);
  expect(
    JSON.stringify(db.prepare('SELECT * FROM team_discussion_pending_inputs').all()),
  ).not.toContain(send.message);
  expect((await coordinator.read('room')).room.pendingInputs?.[0].message).toBe(send.message);
});
it('continues checking an interrupted discussion with queued input until it can dispatch', async () => {
  mockHolding();
  const active = await coordinator.send({ ...send, requestId: 'active' });
  await coordinator.enqueue(send);
  coordinator.metadata.markUncertain('room', active.activeDiscussionId!, active.generation);
  await coordinator.reconcile();
  expect(coordinator.metadata.queue.get('room', 'request')?.state).toBe('queued');
  const implementation = request.getMockImplementation()!;
  request.mockImplementation(async (method: string, params: Record<string, unknown>) =>
    method === Gateway.Status
      ? {
          roomId: 'room',
          discussionId: active.activeDiscussionId,
          state: 'completed',
          executions: [],
        }
      : implementation(method, params),
  );
  ensureReady.mockClear();
  await coordinator.reconcile();
  expect(request.mock.calls.filter(([method]) => method === Gateway.Start)).toHaveLength(2);
  expect(coordinator.metadata.queue.get('room', 'request')?.state).toBe('dispatched');
  expect(ensureReady).not.toHaveBeenCalled();
});
it('does not dispatch pending input while any source summary remains uncertain', async () => {
  mockHolding();
  const active = await coordinator.send({ ...send, requestId: 'active' });
  await coordinator.enqueue(send);
  coordinator.metadata.transition(
    'room',
    active.activeDiscussionId!,
    active.generation,
    'completed',
  );
  db.prepare("INSERT INTO team_discussion_summaries VALUES (?,?,'unknown',NULL,1)").run(
    active.activeDiscussionId!,
    'room',
  );
  await coordinator.reconcile();
  expect(request.mock.calls.filter(([method]) => method === Gateway.Start)).toHaveLength(1);
  expect(coordinator.metadata.queue.get('room', 'request')?.state).toBe('queued');
});
it('keeps a saved input uncertain after lost ACK and reconciles only by native read', async () => {
  mockHolding();
  await coordinator.send({ ...send, requestId: 'active' });
  const implementation = request.getMockImplementation()!;
  request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    const result = await implementation(method, params);
    if (method === Gateway.HoldingSave) throw new Error('lost acknowledgement');
    return result;
  });
  await expect(coordinator.enqueue(send)).rejects.toThrow('teamDiscussionOutcomeUnknown');
  expect(coordinator.metadata.queue.get('room', 'request')?.state).toBe('receiving_unknown');
  await coordinator.enqueue(send);
  await coordinator.reconcile();
  expect(request.mock.calls.filter(([method]) => method === Gateway.HoldingSave)).toHaveLength(1);
  expect(coordinator.metadata.queue.get('room', 'request')?.state).toBe('queued');
});
it('cancels an in-flight save before a late native acknowledgement can confirm it', async () => {
  mockHolding();
  let completeSave!: (value: unknown) => void;
  let entered!: () => void;
  const saving = new Promise<void>(resolve => {
    entered = resolve;
  });
  const implementation = request.getMockImplementation()!;
  request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    const result = await implementation(method, params);
    if (method === Gateway.HoldingSave) {
      entered();
      return new Promise(resolve => {
        completeSave = resolve;
      });
    }
    return result;
  });
  const pending = coordinator.enqueue(send);
  await saving;
  await coordinator.stop('room');
  completeSave({
    state: 'saved',
    requestId: send.requestId,
    fingerprint: coordinator.metadata.queue.get('room', send.requestId)?.nativeFingerprint,
    entryId: 'late',
  });
  await pending;
  expect(coordinator.metadata.queue.get('room', send.requestId)?.state).toBe('cancelled');
  expect(request.mock.calls.filter(([method]) => method === Gateway.Start)).toHaveLength(0);
});
it('blocks a queued input if its stable attachment snapshot has changed', async () => {
  const entries = mockHolding();
  await coordinator.send({ ...send, requestId: 'active' });
  const attachment = path.join(root, 'chosen.txt');
  writeFileSync(attachment, 'Original selected attachment');
  await coordinator.enqueue({ ...send, attachmentPaths: [attachment] });
  const stored = entries.get(send.requestId)!.send as typeof send & { attachmentPaths: string[] };
  writeFileSync(stored.attachmentPaths[0], 'Changed after native save');
  const active = coordinator.metadata.get('room')!;
  coordinator.metadata.transition(
    'room',
    active.activeDiscussionId!,
    active.generation,
    'completed',
  );
  await coordinator.reconcile();
  expect(coordinator.metadata.queue.get('room', send.requestId)).toMatchObject({
    state: 'blocked',
    reason: 'teamDiscussionAttachmentChanged',
  });
  expect(request.mock.calls.filter(([method]) => method === Gateway.Start)).toHaveLength(1);
});

it('admits concurrent identical queue requests only once including attachment staging', async () => {
  mockHolding();
  const attachment = path.join(root, 'picked.txt');
  writeFileSync(attachment, 'Immutable input');
  await Promise.all([
    coordinator.enqueue({ ...send, attachmentPaths: [attachment] }),
    coordinator.enqueue({ ...send, attachmentPaths: [attachment] }),
  ]);
  expect(request.mock.calls.filter(([method]) => method === Gateway.HoldingSave)).toHaveLength(1);
  expect(coordinator.metadata.queue.list('room')).toHaveLength(1);
  expect(coordinator.metadata.queue.get('room', send.requestId)?.state).toBe('queued');
});

it('rejects queue admission if a summary becomes unknown during validation', async () => {
  mockHolding();
  const active = await coordinator.send({ ...send, requestId: 'active' });
  coordinator.metadata.transition('room', active.activeDiscussionId!, 0, 'completed');
  const implementation = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    const result = await implementation(method, params);
    if (method === Gateway.Validate)
      db.prepare("INSERT INTO team_discussion_summaries VALUES (?,?,'unknown',NULL,1)").run(
        active.activeDiscussionId!,
        'room',
      );
    return result;
  });
  await expect(coordinator.enqueue(send)).rejects.toThrow('teamDiscussionOutcomeUnknown');
  expect(coordinator.metadata.queue.list('room')).toHaveLength(0);
  expect(request.mock.calls.some(([method]) => method === Gateway.HoldingSave)).toBe(false);
});

it('blocks dispatch with an actionable reason when global resources tighten', async () => {
  mockHolding();
  await coordinator.enqueue(send);
  db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const { defaultAgentTeamSettings } = await import('../../app/contracts/agentTeamSettings');
  const settings = defaultAgentTeamSettings();
  settings.discussion.maxRounds = 1;
  settings.discussion.defaultRounds = 1;
  db.prepare('INSERT INTO kv VALUES (?,?,?)').run(
    'agentTeam.settings',
    JSON.stringify({ version: 1, revision: 1, value: settings }),
    1,
  );
  await coordinator.reconcile();
  expect(coordinator.metadata.queue.get('room', send.requestId)).toMatchObject({
    state: 'blocked',
    reason: 'teamDiscussionResourcesChanged',
  });
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('cleans holding sessions with public archive, owner unlock and exact archived delete', async () => {
  mockHolding();
  await coordinator.enqueue(send);
  let deleted = false;
  const identity = coordinator.metadata.queue.get('room', send.requestId)!.identity!;
  const implementation = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === Gateway.Close) return { members: [] };
    if (method === CUSTODY_RPC.close) return { closed: true, identities: deleted ? [] : [identity] };
    if (method === CUSTODY_RPC.unlock) return { identity };
    if (method === 'sessions.delete' && params.key === identity.sessionKey) deleted = true;
    return implementation(method, params);
  });
  await coordinator.delete('room');
  const calls = request.mock.calls;
  const archive = calls.findIndex(
    ([method, params]) => method === 'sessions.patch' && params.key === identity.sessionKey,
  );
  const unlock = calls.findIndex(
    ([method]) => method === CUSTODY_RPC.unlock,
  );
  const remove = calls.findIndex(
    ([method, params]) => method === 'sessions.delete' && params.key === identity.sessionKey,
  );
  expect(archive).toBeLessThan(unlock);
  expect(unlock).toBeLessThan(remove);
  expect(calls[remove][1]).toMatchObject({
    archivedOnly: true,
    expectedSessionId: identity.sessionId,
    expectedLifecycleRevision: identity.lifecycleRevision,
  });
  expect(coordinator.metadata.get('room')).toBeUndefined();
});

it('uses generic settled receipts for cleanup without calling disabled business RPCs or enqueueing summaries', async () => {
  bindSummarySource();
  const run = coordinator.metadata.reserve(send);
  const subject = { agentId: 'alice', sessionKey: teamDiscussionSessionKey('room', 'alice'),
    sessionId: 'session-alice', lifecycleRevision: 'revision', runId: 'actual-run', outcome: 'completed' };
  connectedRequest.mockResolvedValue({ receipt: {
    ownerId: 'agent-team', operationId: discussionOperationId('discussion', run.discussionId),
    writerRegistrationId: 'registration', inputSha256: '0'.repeat(64), state: 'settled',
    subjects: [subject], settledRunIds: [subject.runId], cleanupComplete: true, cancelRequested: false,
  } });
  await coordinator.reconcile({ cleanupOnly: true });
  expect(connectedRequest).toHaveBeenCalledExactlyOnceWith(CUSTODY_RPC.receiptInspect, {
    ownerId: 'agent-team', operationId: discussionOperationId('discussion', run.discussionId),
  });
  expect(coordinator.metadata.get('room')).toMatchObject({ state: 'ready' });
  expect(coordinator.metadata.latestRun('room')?.state).toBe('completed');
  expect(coordinator.metadata.summary(run.discussionId)).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

it('keeps an execution unknown until every native terminal, outcome and cleanup fact is confirmed', async () => {
  const run = coordinator.metadata.reserve(send);
  const subject = { agentId: 'alice', sessionKey: teamDiscussionSessionKey('room', 'alice'),
    sessionId: 'session-alice', lifecycleRevision: 'revision', runId: 'actual-run', outcome: 'completed' };
  const receipt = { ownerId: 'agent-team', operationId: discussionOperationId('discussion', run.discussionId),
    writerRegistrationId: 'registration', inputSha256: '0'.repeat(64), state: 'settled',
    subjects: [subject], settledRunIds: [subject.runId], cleanupComplete: true, cancelRequested: false };
  for (const incomplete of [null, { ...receipt, state: 'unknown' }, { ...receipt, cleanupComplete: false },
    { ...receipt, settledRunIds: [] }, { ...receipt, subjects: [{ ...subject, outcome: undefined }] },
    { ...receipt, ownerId: 'another-owner' }]) {
    connectedRequest.mockResolvedValue({ receipt: incomplete });
    await coordinator.reconcile({ cleanupOnly: true });
    expect(coordinator.metadata.get('room')?.activeDiscussionId).toBe(run.discussionId);
  }
  expect(request).not.toHaveBeenCalled();
});

it('permits ordinary source deletion preparation after settled cleanup when Native Team is absent', async () => {
  bindSummarySource();
  const run = coordinator.metadata.reserve(send);
  const subject = { agentId: 'alice', sessionKey: teamDiscussionSessionKey('room', 'alice'),
    sessionId: 'session-alice', lifecycleRevision: 'revision', runId: 'actual-run', outcome: 'completed' };
  isExtensionEnabled.mockReturnValue(false);
  request.mockImplementation(async (method: string) => {
    if (method === CUSTODY_RPC.receiptCancel) return { receipt: {
      ownerId: 'agent-team', operationId: discussionOperationId('discussion', run.discussionId),
      writerRegistrationId: 'retired-registration', inputSha256: '0'.repeat(64), state: 'settled',
      subjects: [subject], settledRunIds: [subject.runId], cleanupComplete: true, cancelRequested: true,
    } };
    throw new Error('Native Team is absent');
  });

  await expect(coordinator.stopForSource('source', true)).resolves.toBeUndefined();

  expect(coordinator.metadata.latestRun('room')?.state).toBe('completed');
  expect(request.mock.calls.some(([method]) => method === Gateway.Close || method === 'sessions.delete')).toBe(false);
  expect(coordinator.metadata.get('room')?.sourceSessionId).toBe('source');
});

it('does not treat a completed summary execution as proof that its output was delivered', async () => {
  bindSummarySource();
  const run = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', run.discussionId, run.generation, 'completed');
  connectedRequest.mockResolvedValue({ receipt: {
    ownerId: 'agent-team', operationId: discussionOperationId('summary', run.discussionId),
    writerRegistrationId: 'registration', inputSha256: '0'.repeat(64), state: 'settled',
    subjects: [{ ...summarySource, runId: 'summary-run', outcome: 'completed' }],
    settledRunIds: ['summary-run'], cleanupComplete: true, cancelRequested: true,
  } });
  await coordinator.reconcile({ cleanupOnly: true });
  expect(coordinator.metadata.summary(run.discussionId)?.state).toBe('unknown');
  expect(connectedRequest).toHaveBeenCalledWith(CUSTODY_RPC.receiptInspect, {
    ownerId: 'agent-team', operationId: discussionOperationId('summary', run.discussionId),
  });
  expect(request).not.toHaveBeenCalled();
});

it.each(['pending', 'unknown'] as const)(
  'preserves a %s summary on read-only proof loss without cancellation or a new send', async state => {
    bindSummarySource();
    const run = coordinator.metadata.reserve(send);
    coordinator.metadata.transition('room', run.discussionId, run.generation, 'completed');
    if (state === 'unknown') coordinator.metadata.updateSummary(run.discussionId, 'unknown', 'uncertain-run');
    connectedRequest.mockResolvedValue({ receipt: null });

    await coordinator.reconcile({ cleanupOnly: true });

    expect(coordinator.metadata.summary(run.discussionId)?.state).toBe(state);
    expect(connectedRequest).toHaveBeenCalledExactlyOnceWith(CUSTODY_RPC.receiptInspect, {
      ownerId: 'agent-team', operationId: discussionOperationId('summary', run.discussionId),
    });
    expect(request).not.toHaveBeenCalled();
  },
);

it('persists explicit-disable summary cancellation and requires complete native cleanup before settling it', async () => {
  bindSummarySource();
  const run = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', run.discussionId, run.generation, 'completed');
  const release = await coordinator.cancelPendingForDisable();
  release();
  expect(coordinator.metadata.summary(run.discussionId)?.state).toBe('stopping');
  const receipt = {
    ownerId: 'agent-team', operationId: discussionOperationId('summary', run.discussionId),
    writerRegistrationId: 'registration', inputSha256: '0'.repeat(64), state: 'settled',
    subjects: [{ ...summarySource, runId: 'summary-run', outcome: 'cancelled' }],
    settledRunIds: ['summary-run'], cleanupComplete: false, cancelRequested: true,
  };
  connectedRequest.mockResolvedValue({ receipt });
  await coordinator.reconcile({ cleanupOnly: true });
  expect(coordinator.metadata.summary(run.discussionId)?.state).toBe('stopping');
  receipt.cleanupComplete = true;
  await coordinator.reconcile({ cleanupOnly: true });
  expect(coordinator.metadata.summary(run.discussionId)?.state).toBe('cancelled');
  expect(connectedRequest).toHaveBeenCalledWith(CUSTODY_RPC.receiptCancel, {
    ownerId: 'agent-team', operationId: discussionOperationId('summary', run.discussionId),
  });
  expect(request).not.toHaveBeenCalled();
});

it('preserves an unenrolled historical holding identity without old RPC fallback or dispatch', async () => {
  mockHolding();
  await coordinator.enqueue(send);
  const input = coordinator.metadata.queue.get('room', send.requestId)!;
  const { resourceId: _resourceId, epoch: _epoch, ...historical } = input.identity!;
  db.prepare('UPDATE team_discussion_pending_inputs SET identity_json = ? WHERE room_id = ?')
    .run(JSON.stringify(historical), 'room');
  request.mockClear();
  connectedRequest.mockClear();
  await coordinator.reconcile();
  expect(coordinator.metadata.queue.get('room', send.requestId)?.state).toBe('queued');
  expect(request).not.toHaveBeenCalled();
  expect(connectedRequest).not.toHaveBeenCalled();
});

it('keeps admission closed throughout an explicit disable configuration lease', async () => {
  mockHolding();
  await coordinator.enqueue(send);
  const release = await coordinator.cancelPendingForDisable();
  expect(coordinator.metadata.queue.get('room', send.requestId)?.state).toBe('cancelled');
  await expect(coordinator.enqueue({ ...send, requestId: 'during-disable' })).rejects.toThrow(
    'teamDiscussionBusy',
  );
  await expect(coordinator.send({ ...send, requestId: 'during-disable' })).rejects.toThrow(
    'teamDiscussionBusy',
  );
  release();
  release();
  await expect(coordinator.enqueue({ ...send, requestId: 'after-enable' })).resolves.toMatchObject({
    id: 'room',
  });
});

it.each([false, true])(
  'fences a pre-disable validation after config lease release (enabled=%s)',
  async enabled => {
    mockHolding();
    const implementation = request.getMockImplementation()!;
    let complete!: () => void;
    let entered!: () => void;
    const validating = new Promise<void>(resolve => {
      entered = resolve;
    });
    request.mockImplementation(async (method, params) => {
      if (method === Gateway.Validate) {
        entered();
        await new Promise<void>(resolve => {
          complete = resolve;
        });
      }
      return implementation(method, params);
    });
    const pending = coordinator.enqueue(send);
    await validating;
    const release = await coordinator.cancelPendingForDisable();
    isExtensionEnabled.mockReturnValue(enabled);
    release();
    complete();
    await expect(pending).rejects.toThrow(
      enabled ? 'teamDiscussionSessionChanged' : 'teamDiscussionDisabled',
    );
    expect(coordinator.metadata.queue.list('room')).toHaveLength(0);
    expect(request.mock.calls.some(([method]) => method === Gateway.HoldingPrepare)).toBe(false);
  },
);

it('keeps the same request attachment snapshot isolated between rooms in one project', async () => {
  mockHolding();
  const second = { ...coordinator.metadata.get('room')!, id: 'second-room' };
  coordinator.metadata.create(second);
  const file = path.join(root, 'attachment.txt');
  writeFileSync(file, 'first content');
  await coordinator.enqueue({ ...send, attachmentPaths: [file] });
  writeFileSync(file, 'second content');
  await coordinator.enqueue({ ...send, roomId: second.id, attachmentPaths: [file] });
  const saves = request.mock.calls.filter(([method]) => method === Gateway.HoldingSave);
  const first = saves[0][1].send.attachmentPaths[0];
  const other = saves[1][1].send.attachmentPaths[0];
  expect(first).not.toBe(other);
  expect(readFileSync(first, 'utf8')).toBe('first content');
  expect(readFileSync(other, 'utf8')).toBe('second content');
  expect(saves[0][1].identity.generation).toBe(1);
});

it('settles a cancelled queue claim when Stop wins before native admission', async () => {
  mockHolding();
  await coordinator.enqueue(send);
  const implementation = request.getMockImplementation()!;
  let releaseRead!: () => void;
  let entered!: () => void;
  const reading = new Promise<void>(resolve => {
    entered = resolve;
  });
  request.mockImplementation(async (method, params) => {
    if (method === Gateway.HoldingRead) {
      entered();
      await new Promise<void>(resolve => {
        releaseRead = resolve;
      });
    }
    return implementation(method, params);
  });
  const dispatch = coordinator.reconcile();
  await reading;
  await coordinator.stop('room');
  releaseRead();
  await dispatch;
  expect(coordinator.metadata.queue.get('room', send.requestId)?.state).toBe('cancelled');
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('reads an exact older batch instead of substituting the latest twenty', async () => {
  for (let i = 0; i < 23; i++) {
    const run = coordinator.metadata.reserve({ ...send, requestId: `batch-${i}` });
    coordinator.metadata.transition('room', run.discussionId, run.generation, 'completed');
  }
  const oldest = coordinator.metadata.runIds('room')[0];
  expect((await coordinator.read('room')).discussionIds).not.toContain(oldest);
  request.mockClear();
  const result = await coordinator.read('room', undefined, [oldest]);
  expect(result.discussionIds).toEqual([oldest]);
  expect(result.runs).toEqual([
    expect.objectContaining({ discussionId: oldest, state: 'completed' }),
  ]);
  expect(result.previousCursor).toBeUndefined();
  expect(request).toHaveBeenCalledWith(
    Gateway.History,
    expect.objectContaining({ discussionIds: [oldest] }),
  );
});

it('rejects unknown, duplicate, and mixed paginated batch requests before reading native history', async () => {
  await expect(coordinator.read('room', undefined, ['foreign'])).rejects.toThrow(
    'teamDiscussionInvalidInput',
  );
  await expect(coordinator.read('room', undefined, ['a', 'a'])).rejects.toThrow(
    'teamDiscussionInvalidInput',
  );
  await expect(coordinator.read('room', 'cursor', ['a'])).rejects.toThrow(
    'teamDiscussionInvalidInput',
  );
  expect(request).not.toHaveBeenCalled();
});

it('reconciles completion without any panel or transcript read', async () => {
  const run = coordinator.metadata.reserve(send);
  connectedRequest.mockResolvedValue({
    roomId: 'room',
    discussionId: run.discussionId,
    state: 'completed',
    executions: [],
  });
  await coordinator.reconcile();
  expect(coordinator.metadata.get('room')?.latestRun?.state).toBe('completed');
  expect(changed).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expect(connectedRequest.mock.calls.every(([method]) => method === Gateway.Status)).toBe(true);
});

it('slows checks for an interrupted discussion while continuing to settle active work', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  try {
    coordinator.metadata.create({ ...coordinator.metadata.get('room')!, id: 'live' });
    const interrupted = coordinator.metadata.reserve(send);
    coordinator.metadata.markUncertain('room', interrupted.discussionId, interrupted.generation);
    const active = coordinator.metadata.reserve({ ...send, roomId: 'live' });
    coordinator.metadata.transition('live', active.discussionId, active.generation, 'running');
    let activeState = 'running';
    let interruptedState = 'unknown';
    const status = vi.fn(async (params: { roomId: string; discussionId: string }) => ({
      ...params,
      state: params.roomId === 'live' ? activeState : interruptedState,
    }));
    connectedRequest.mockImplementation((method, params) => {
      expect(method).toBe(Gateway.Status);
      return status(params);
    });
    const checksFor = (roomId: string) => status.mock.calls.filter(([params]) => params.roomId === roomId);

    coordinator.startReconciliation();
    await vi.advanceTimersByTimeAsync(0);
    expect(checksFor('room')).toHaveLength(1);
    expect(checksFor('live')).toHaveLength(1);

    activeState = 'completed';
    await vi.advanceTimersByTimeAsync(3_000);
    expect(checksFor('room')).toHaveLength(1);
    expect(checksFor('live')).toHaveLength(2);
    expect(coordinator.metadata.get('live')?.latestRun?.state).toBe('completed');

    await vi.advanceTimersByTimeAsync(3_000);
    expect(checksFor('room')).toHaveLength(2);
    expect(coordinator.metadata.get('room')).toMatchObject({
      activeDiscussionId: interrupted.discussionId,
      state: 'interrupted',
    });

    interruptedState = 'completed';
    await vi.advanceTimersByTimeAsync(9_000);
    expect(checksFor('room')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(checksFor('room')).toHaveLength(3);
    expect(coordinator.metadata.get('room')?.latestRun?.state).toBe('completed');
    expect(request).not.toHaveBeenCalled();
  } finally {
    coordinator.dispose();
    vi.useRealTimers();
  }
});

it('checks an interrupted discussion immediately on open or Gateway rebind', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  try {
    const run = coordinator.metadata.reserve(send);
    coordinator.metadata.markUncertain('room', run.discussionId, run.generation);
    connectedRequest.mockResolvedValue({ state: 'unknown' });
    coordinator.startReconciliation();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(connectedRequest).toHaveBeenCalledOnce();

    const view = await coordinator.read('room');
    expect(request).toHaveBeenCalledWith(Gateway.Status, { roomId: 'room', discussionId: run.discussionId });
    expect(view.room.state).toBe('interrupted');

    coordinator.dispose();
    coordinator.startReconciliation();
    await vi.advanceTimersByTimeAsync(0);
    expect(connectedRequest).toHaveBeenCalledTimes(2);
  } finally {
    coordinator.dispose();
    vi.useRealTimers();
  }
});

it('does not let a late completion override a newer stop generation', async () => {
  const run = coordinator.metadata.reserve(send);
  connectedRequest.mockImplementation(async () => {
    coordinator.metadata.freeze('room');
    return { roomId: 'room', discussionId: run.discussionId, state: 'completed' };
  });
  await coordinator.reconcile();
  expect(coordinator.metadata.get('room')?.state).toBe('stopping');
  expect(changed).not.toHaveBeenCalled();
});

it('retains an unknown batch while the Gateway is offline without restarting or resending', async () => {
  coordinator.metadata.reserve(send);
  await coordinator.reconcile();
  expect(coordinator.metadata.get('room')?.state).toBe('submitting');
  expect(request).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});

it('projects a bound uncertain receipt without releasing its slot and restores confirmed execution', async () => {
  bindSummarySource();
  const run = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', run.discussionId, 0, 'running');
  connectedRequest.mockResolvedValue({
    roomId: 'room',
    discussionId: run.discussionId,
    state: 'unknown',
    executions: [],
  });
  await coordinator.reconcile();
  expect(coordinator.metadata.get('room')).toMatchObject({
    state: 'interrupted',
    activeDiscussionId: run.discussionId,
    latestRun: { state: 'interrupted' },
  });
  expect(coordinator.metadata.summary(run.discussionId)).toBeUndefined();
  expect(() => coordinator.metadata.reserve({ ...send, requestId: 'second' })).toThrow(
    'teamDiscussionBusy',
  );
  connectedRequest.mockResolvedValue({
    roomId: 'room',
    discussionId: run.discussionId,
    state: 'running',
    executions: [],
  });
  await coordinator.reconcile();
  expect(coordinator.metadata.get('room')?.state).toBe('running');
  coordinator.metadata.freeze('room');
  connectedRequest.mockResolvedValue({
    roomId: 'room',
    discussionId: run.discussionId,
    state: 'unknown',
    executions: [],
  });
  await coordinator.reconcile();
  expect(coordinator.metadata.get('room')?.state).toBe('stopping');
  connectedRequest.mockResolvedValue({
    roomId: 'room',
    discussionId: run.discussionId,
    state: 'running',
    executions: [],
  });
  await coordinator.reconcile();
  expect(coordinator.metadata.get('room')?.state).toBe('stopping');
  connectedRequest.mockResolvedValue({
    roomId: 'room',
    discussionId: run.discussionId,
    state: 'cancelled',
    executions: [],
  });
  await coordinator.reconcile();
  expect(coordinator.metadata.get('room')).toMatchObject({
    state: 'ready',
    latestRun: { state: 'cancelled' },
  });
  expect(coordinator.metadata.summary(run.discussionId)).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

it('rejects native commands before acquiring the room slot', async () => {
  const implementation = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) =>
    method === Gateway.Validate
      ? { valid: false, error: 'teamDiscussionCommandsUnavailable' }
      : implementation(method, params),
  );
  await expect(coordinator.send({ ...send, message: '/reset' })).rejects.toThrow(
    'teamDiscussionCommandsUnavailable',
  );
  expect(coordinator.metadata.get('room')?.state).toBe('ready');
  expect(coordinator.metadata.runIds('room')).toHaveLength(0);
});

it('keeps one native submission when the renderer retries concurrently', async () => {
  await Promise.all([coordinator.send(send), coordinator.send(send)]);
  expect(request.mock.calls.filter(([method]) => method === Gateway.Start)).toHaveLength(1);
  await expect(coordinator.send({ ...send, requestId: 'another' })).rejects.toThrow(
    'teamDiscussionBusy',
  );
});

it('retains a lost acknowledgement and reconciles without resending', async () => {
  bindSummarySource();
  request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === Gateway.Prepare) return preparedMembers(params);
    if (method === Gateway.Validate) return { valid: true };
    if (method === Gateway.Start) throw new Error('Disconnected after admission');
    if (method === Gateway.Status)
      return {
        roomId: 'room',
        discussionId: params.discussionId,
        state: 'completed',
        executions: [],
      };
    return { messages: [] };
  });
  await expect(coordinator.send(send)).rejects.toThrow('teamDiscussionOutcomeUnknown');
  expect(coordinator.metadata.get('room')?.state).toBe('submitting');
  const discussionId = coordinator.metadata.latestRun('room')!.discussionId;
  expect(coordinator.metadata.summary(discussionId)).toBeUndefined();
  expect((await coordinator.read('room')).room.state).toBe('ready');
  expect(coordinator.metadata.summary(discussionId)?.state).toBe('pending');
  await coordinator.send(send);
  expect(request.mock.calls.filter(([method]) => method === Gateway.Start)).toHaveLength(1);
});

it('copies attachments and replaces a legacy room read-only policy with its configured permission', async () => {
  const source = path.join(root, '资料.txt');
  writeFileSync(source, 'Synthetic attachment');
  await coordinator.send({ ...send, attachmentPaths: [source] });
  const params = request.mock.calls.find(([method]) => method === Gateway.Start)![1];
  const staged = params.send.attachmentPaths[0];
  expect(path.relative(root, staged).startsWith('.agent-tasks')).toBe(true);
  expect(readFileSync(staged, 'utf8')).toBe('Synthetic attachment');
  expect(
    params.members.every(
      (member: { permissionMode: string }) => member.permissionMode === 'guarded',
    ),
  ).toBe(true);
});

it('releases admission if attachment staging fails before native dispatch', async () => {
  await expect(
    coordinator.send({ ...send, attachmentPaths: [path.join(root, 'missing')] }),
  ).rejects.toThrow();
  expect(coordinator.metadata.get('room')?.state).toBe('ready');
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('resumes partial deletion with compare-and-delete guards', async () => {
  let fail = true;
  request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === 'sessions.delete' && String(params.key).includes('bob') && fail)
      throw new Error('offline');
    return {};
  });
  await expect(coordinator.delete('room')).rejects.toThrow('offline');
  expect(coordinator.metadata.get('room')?.members[0].deleted).toBe(true);
  fail = false;
  await coordinator.delete('room');
  const calls = request.mock.calls.filter(([method]) => method === 'sessions.delete');
  expect(calls.filter(([, params]) => String(params.key).includes('alice'))).toHaveLength(1);
  expect(
    calls.every(
      ([, params]) => params.expectedLifecycleRevision === 'revision' && params.expectedSessionId,
    ),
  ).toBe(true);
  expect(coordinator.metadata.get('room')).toBeUndefined();
});

it('creates a linked task exactly once without executing a model', () => {
  expect(coordinator.createTask({ roomId: 'room', requestId: 'handoff' })).toBe('linked-task');
  expect(coordinator.createTask({ roomId: 'room', requestId: 'handoff' })).toBe('linked-task');
  expect(createSession).toHaveBeenCalledOnce();
  expect(coordinator.metadata.get('room')?.linkedTaskIds).toEqual(['linked-task']);
  expect(request).not.toHaveBeenCalled();
});

it('lets an explicitly linked task read its exact discussion reference without organizer privileges', async () => {
  const batch = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', batch.discussionId, batch.generation, 'completed');
  const input = { action: 'read', roomId: 'room', discussionIds: [batch.discussionId] };
  await expect(coordinator.fromAgent('linked-task', input, 'before-link', vi.fn())).rejects.toThrow(
    'teamDiscussionNotFound',
  );

  const taskId = coordinator.createTask({ roomId: 'room', requestId: 'reference' });
  await expect(
    coordinator.fromAgent(taskId, input, 'reference-read', vi.fn()),
  ).resolves.toMatchObject({
    discussionIds: [batch.discussionId],
    runs: [expect.objectContaining({ discussionId: batch.discussionId, state: 'completed' })],
  });
  expect(request).toHaveBeenCalledWith(
    Gateway.History,
    expect.objectContaining({ roomId: 'room', discussionIds: [batch.discussionId] }),
  );
  await expect(coordinator.fromAgent('other', input, 'unlinked-read', vi.fn())).rejects.toThrow(
    'teamDiscussionNotFound',
  );
  for (const action of ['send', 'stop', 'configure']) {
    await expect(
      coordinator.fromAgent(
        taskId,
        { action, roomId: 'room', message: 'Start another round', organizerParticipates: true },
        `linked-${action}`,
        vi.fn(),
      ),
    ).rejects.toThrow('teamDiscussionNotFound');
  }
  expect(coordinator.metadata.get('room')?.sourceSessionId).toBeUndefined();
  expect(coordinator.metadata.get('room')?.state).toBe('ready');
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('resumes deletion after a committed native delete loses its acknowledgement', async () => {
  const deleted = new Set<string>();
  let disconnected = true;
  request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    const key = String(params.key);
    if (method === 'sessions.delete') {
      if (deleted.has(key)) throw new Error('Session changed before deletion');
      deleted.add(key);
      if (disconnected) throw new Error('Acknowledgement lost');
    }
    if (method === 'sessions.describe') {
      if (disconnected) throw new Error('Disconnected');
      return { session: deleted.has(key) ? null : { sessionId: 'existing-session' } };
    }
    return {};
  });

  await expect(coordinator.delete('room')).rejects.toThrow('Acknowledgement lost');
  expect(coordinator.metadata.get('room')?.members[0].deleted).toBeUndefined();
  disconnected = false;
  await coordinator.delete('room');

  expect(deleted.size).toBe(2);
  expect(coordinator.metadata.get('room')).toBeUndefined();
  const calls = request.mock.calls.filter(([method]) => method === 'sessions.delete');
  expect(calls).toHaveLength(3);
  expect(calls.every(([, params]) => params.expectedLifecycleRevision === 'revision')).toBe(true);
});

it('keeps deletion pending when native history now belongs to a replacement session', async () => {
  request.mockImplementation(async (method: string) => {
    if (method === 'sessions.delete') throw new Error('Session changed before deletion');
    if (method === 'sessions.describe')
      return { session: { sessionId: 'replacement', lifecycleRevision: 'replacement-revision' } };
    return {};
  });

  await expect(coordinator.delete('room')).rejects.toThrow('Session changed before deletion');

  expect(coordinator.metadata.get('room')?.state).toBe('deleting');
  expect(coordinator.metadata.get('room')?.members.every(member => !member.deleted)).toBe(true);
  const calls = request.mock.calls.filter(([method]) => method === 'sessions.delete');
  expect(calls).toHaveLength(1);
  expect(calls[0][1]).toMatchObject({
    expectedSessionId: 'session-alice',
    expectedLifecycleRevision: 'revision',
  });
});

it('hydrates quotes only from matching native room entries before admission', async () => {
  const previous = coordinator.metadata.reserve({ ...send, requestId: 'previous' });
  coordinator.metadata.transition('room', previous.discussionId, 0, 'completed');
  request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === Gateway.Prepare) return preparedMembers(params);
    if (method === Gateway.Validate) return { valid: true };
    if (method === Gateway.History) return { messages: [] };
    return {};
  });
  await expect(
    coordinator.send({
      ...send,
      quotes: [{ messageId: 'forged', discussionId: previous.discussionId }],
    }),
  ).rejects.toThrow('teamDiscussionQuoteUnavailable');
  expect(coordinator.metadata.get('room')?.state).toBe('ready');
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});
it('paginates discussion runs without losing older history', async () => {
  for (let index = 0; index < 23; index++) {
    const run = coordinator.metadata.reserve({ ...send, requestId: `page-${index}` });
    coordinator.metadata.transition('room', run.discussionId, 0, 'completed');
  }
  const latest = await coordinator.read('room');
  expect(latest.discussionIds).toHaveLength(20);
  expect(latest.previousCursor).toBeTruthy();
  const earlier = await coordinator.read('room', latest.previousCursor);
  expect(earlier.discussionIds).toHaveLength(3);
  expect(earlier.previousCursor).toBeUndefined();
  expect(new Set([...earlier.discussionIds!, ...latest.discussionIds!]).size).toBe(23);
});

it('accepts exact member names in a room organized from the source project and attributes its message', async () => {
  const result = (await coordinator.fromAgent(
    'source',
    {
      action: 'create',
      title: 'Design discussion',
      agentIds: [' Alice ', 'bob'],
      message: 'Discuss architecture',
      cwd: '/untrusted',
      permissionMode: 'full',
      initiator: { kind: 'organizer', agentId: 'forged', name: 'Forged' },
    },
    'tool-identity',
    vi.fn(),
  )) as { roomId: string };
  expect(coordinator.metadata.get(result.roomId)).toMatchObject({
    sourceSessionId: 'source',
    cwd: root,
    readOnly: false,
    permissionMode: 'ask',
    members: [{ agentId: 'alice' }, { agentId: 'bob' }],
  });
  const discussionId = coordinator.metadata.runIds(result.roomId)[0];
  expect(coordinator.metadata.initiator(discussionId)).toBe('main');
  expect(request.mock.calls.find(([method]) => method === Gateway.Start)?.[1]).toMatchObject({
    initiator: { kind: 'organizer', agentId: 'main' },
  });
  request.mockImplementation(async (method: string) =>
    method === Gateway.History
      ? {
          messages: [
            {
              id: 'native-entry',
              discussionId,
              role: 'user',
              text: 'Discuss architecture',
              mediaUrls: [],
              timestamp: 1,
            },
          ],
        }
      : { state: 'unknown' },
  );
  expect((await coordinator.read(result.roomId)).messages[0]).toMatchObject({
    role: 'assistant',
    agentId: 'main',
    text: 'Discuss architecture',
  });
  await expect(
    coordinator.fromAgent(
      'other',
      { action: 'read', roomId: result.roomId },
      'other-tool',
      vi.fn(),
    ),
  ).rejects.toThrow('teamDiscussionNotFound');
});

it('rejects a native group request that refers to the same participant by ID and name', async () => {
  await expect(coordinator.fromAgent(
    'source',
    { action: 'create', title: 'Discussion', agentIds: ['alice', ' Alice '], message: 'Discuss' },
    'duplicate-members',
    vi.fn(),
  )).rejects.toThrow('teamDiscussionInvalidMembers');
  expect(request.mock.calls.some(([method]) => method === Gateway.Prepare)).toBe(false);
});

it('rejects a named roster if an enabled runtime member cannot join discussion', async () => {
  sourcePermissionMode = 'full';
  runtimeAgents.set('runtime-agent-opencode', {
    id: 'runtime-agent-opencode', runtimeTargetId: 'opencode', name: 'OpenCode', description: '',
    model: '', enabled: true, executionRevision: 1,
    executionSelection: { runtimeId: 'acp-opencode', model: { kind: 'runtime-default' } },
  });
  connectedRequest.mockResolvedValue({ runtimes: [] });

  await expect(coordinator.fromAgent(
    'source',
    { action: 'create', title: 'Group', agentIds: ['alice', 'bob', 'OpenCode'], message: 'Discuss' },
    'unavailable-roster',
    vi.fn(),
  )).rejects.toMatchObject({
    message: 'teamDiscussionInvalidMembers',
    unavailable: [{ target: 'opencode', name: 'OpenCode', reasons: { discussion: 'team-runtime-unregistered' } }],
  });
  expect(request).not.toHaveBeenCalled();
});

it('pins the discussion recommendation for automatic runtime identities while preserving explicit profiles', async () => {
  sourcePermissionMode = 'full';
  runtimeAgents.set('runtime-agent-claude', {
    id: 'runtime-agent-claude', runtimeTargetId: 'claude', name: 'Claude Code', description: '',
    model: '', enabled: true, executionRevision: 1,
    executionSelection: { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } },
  });
  executionPreferences.set('alice', {
    executionRevision: 4,
    executionSelection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'original-model' } },
  });
  connectedRequest.mockResolvedValue({ runtimes: [{
    runtimeId: 'acp-claude', target: 'claude', registered: true, reason: 'runtime-policy-check-required',
    potentialUseCases: ['conversation', 'discussion'], potentialPermissionModes: ['full'],
    discussionDefaultModelId: 'sonnet',
  }] });

  const result = (await coordinator.fromAgent(
    'source',
    { action: 'create', title: 'Runtime group', agentIds: [' CLAUDE ', 'alice'], message: 'Discuss' },
    'automatic-runtime-members',
    vi.fn(),
  )) as { roomId: string };

  expect(connectedRequest).toHaveBeenCalledExactlyOnceWith('acpx.agentRuntimes.list', {});
  expect(coordinator.metadata.runtimeSelections.get(result.roomId, 'runtime-agent-claude')).toMatchObject({
    selection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'sonnet' } },
    expectedModelRef: 'acp-claude/sonnet',
  });
  expect(coordinator.metadata.runtimeSelections.get(result.roomId, 'alice')).toMatchObject({
    selection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'original-model' } },
    expectedModelRef: 'acp-claude/original-model',
  });
  expect(request).toHaveBeenCalledWith(Gateway.ResolveExecution, expect.objectContaining({
    selection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'sonnet' } },
  }), { timeoutMs: 120_000 });
  expect(request.mock.calls.some(([method]) => method === 'acpx.agentRuntimes.resolve')).toBe(false);
});

it('qualifies every external member once on the first submission of a group from the source conversation', async () => {
  sourcePermissionMode = 'full';
  const runtimeTargets = ['claude', 'codex', 'opencode', 'deepseek-harness', 'hermes'];
  for (const target of runtimeTargets) {
    const id = `runtime-agent-${target}`;
    runtimeAgents.set(id, { id, runtimeTargetId: target, name: target, description: '', model: '', enabled: true,
      executionRevision: 1, executionSelection: { runtimeId: `acp-${target}`, model: { kind: 'native', id: 'exact-model' } } });
  }
  connectedRequest.mockResolvedValue({ runtimes: runtimeTargets.map(target => ({
    target, runtimeId: `acp-${target}`, registered: true, reason: 'runtime-policy-check-required',
    potentialUseCases: ['conversation', 'discussion'], potentialPermissionModes: ['full'],
  })) });
  const expiresAt = Date.now() + 120_000;

  await expect(coordinator.fromAgent(
    'source',
    { action: 'create', title: 'Group', agentIds: runtimeTargets, message: 'Discuss' },
    'five-external-members',
    () => {},
    expiresAt,
  )).resolves.toMatchObject({ accepted: true, members: runtimeTargets.map(target => expect.objectContaining({ name: target })) });

  expect(request.mock.calls.filter(([method]) => method === Gateway.ResolveExecution)
    .map(([, params]) => params.selection.runtimeId)).toEqual(runtimeTargets.map(target => `acp-${target}`));
  expect(request.mock.calls.some(([method]) => method === 'acpx.agentRuntimes.resolve')).toBe(false);
  const admissions = request.mock.calls.filter(([method]) => [Gateway.Prepare, Gateway.Start].includes(method));
  expect(admissions.map(([method, params]) => [method, params.organizerExpiresAt])).toEqual([
    [Gateway.Prepare, expiresAt], [Gateway.Prepare, expiresAt], [Gateway.Start, expiresAt],
  ]);
});

it('does not prepare native members after model resolution outlives the organizing request', async () => {
  sourcePermissionMode = 'full';
  executionPreferences.set('alice', { executionSelection: { runtimeId: 'acp-claude',
    model: { kind: 'native', id: 'original-model' } }, executionRevision: 1 });
  connectedRequest.mockResolvedValue({ runtimes: [{ runtimeId: 'acp-claude', registered: true,
    reason: 'runtime-policy-check-required', potentialUseCases: ['conversation', 'discussion'], potentialPermissionModes: ['full'] }] });
  const resolution = deferGatewayRequest(Gateway.ResolveExecution);
  let active = true;
  const create = coordinator.fromAgent('source',
    { action: 'create', title: 'Late group', agentIds: ['alice', 'bob'], message: 'Discuss' },
    'expired-group',
    () => { if (!active) throw new Error('organizer expired'); });

  await resolution.reached;
  active = false;
  resolution.resume();

  await expect(create).rejects.toThrow('organizer expired');
  expect(request.mock.calls.some(([method]) => [Gateway.Prepare, Gateway.Start].includes(method))).toBe(false);
  expect(coordinator.metadata.list().find(room => room.title === 'Late group')?.state).toBe('prepare_failed');
});

it('does not start members when the organizing native run stops during preparation', async () => {
  let active = true;
  const original = request.getMockImplementation()!;
  request.mockImplementation(async (...args) => {
    const result = await original(...args);
    if (args[0] === Gateway.Prepare) active = false;
    return result;
  });
  await expect(
    coordinator.fromAgent(
      'source',
      { action: 'create', title: 'Design', agentIds: ['alice', 'bob'], message: 'Discuss' },
      'stopped-tool',
      () => {
        if (!active) throw new Error('stopped');
      },
    ),
  ).rejects.toThrow('stopped');
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('stops only active discussions belonging to the stopped source task', async () => {
  db.prepare('UPDATE team_discussion_rooms SET source_session_id = ? WHERE id = ?').run(
    'source',
    'room',
  );
  const unrelated = {
    ...coordinator.metadata.get('room')!,
    id: 'unrelated',
    sourceSessionId: 'other',
  };
  coordinator.metadata.create(unrelated);
  coordinator.metadata.reserve(send);
  coordinator.metadata.reserve({ ...send, roomId: 'unrelated' });
  const stop = vi
    .spyOn(coordinator, 'stop')
    .mockImplementation(async id => coordinator.metadata.get(String(id))!);
  await coordinator.stopForSource('source');
  expect(stop).toHaveBeenCalledExactlyOnceWith('room');
});

it('waits for every linked discussion cancellation before reporting a partial failure', async () => {
  db.prepare('UPDATE team_discussion_rooms SET source_session_id = ? WHERE id = ?').run(
    'source',
    'room',
  );
  coordinator.metadata.create({ ...coordinator.metadata.get('room')!, id: 'second-room' });
  const failure = new Error('Cancellation unavailable');
  let finish!: (room: TeamDiscussionRoom) => void;
  const stop = vi.spyOn(coordinator, 'stop').mockImplementation(id =>
    id === 'room'
      ? Promise.reject(failure)
      : new Promise<TeamDiscussionRoom>(resolve => {
          finish = resolve;
        }),
  );
  const rejected = vi.fn();
  const stopping = coordinator.stopForSource('source').catch(rejected);
  await new Promise<void>(resolve => setImmediate(resolve));

  expect(stop.mock.calls.map(([id]) => id)).toEqual(['room', 'second-room']);
  expect(rejected).not.toHaveBeenCalled();
  finish(coordinator.metadata.get('second-room')!);
  await stopping;
  expect(rejected).toHaveBeenCalledExactlyOnceWith(failure);
});

const summarySource = {
  agentId: 'main',
  sessionKey: 'agent:main:justdo:source',
  sessionId: 'native-source',
  lifecycleRevision: 'source-revision',
};
function bindSummarySource(): void {
  db.prepare(
    'UPDATE team_discussion_rooms SET source_session_id = ?, summary_source_json = ? WHERE id = ?',
  ).run('source', JSON.stringify(summarySource), 'room');
}

it('persists summary cancellation before a holding cleanup acknowledgement arrives', async () => {
  bindSummarySource();
  mockHolding();
  const previous = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', previous.discussionId, previous.generation, 'completed');
  const cleanup = deferGatewayRequest(CUSTODY_RPC.cancel);
  const stopping = coordinator.stop('room');
  await cleanup.reached;

  expect(coordinator.metadata.summary(previous.discussionId)?.state).toBe('stopping');
  await coordinator.reconcile();
  expect(
    request.mock.calls.some(
      ([method, params]) => method === Gateway.Summary && params.operation === 'start',
    ),
  ).toBe(false);

  cleanup.resume();
  await stopping;
});

it('rechecks a later summary after Stop cancels it while an earlier summary request is awaiting', async () => {
  bindSummarySource();
  mockHolding();
  const first = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', first.discussionId, first.generation, 'completed');
  coordinator.metadata.create({ ...coordinator.metadata.get('room')!, id: 'second' });
  const second = coordinator.metadata.reserve({ ...send, roomId: 'second' });
  coordinator.metadata.transition('second', second.discussionId, second.generation, 'completed');
  db.prepare('UPDATE team_discussion_summaries SET updated_at = ? WHERE discussion_id = ?').run(
    1,
    first.discussionId,
  );
  db.prepare('UPDATE team_discussion_summaries SET updated_at = ? WHERE discussion_id = ?').run(
    2,
    second.discussionId,
  );
  let releaseFirst!: () => void;
  const firstWaiting = new Promise<void>(resolve => {
    releaseFirst = resolve;
  });
  let firstEntered!: () => void;
  const firstReached = new Promise<void>(resolve => {
    firstEntered = resolve;
  });
  let releaseCleanup!: () => void;
  const cleanupWaiting = new Promise<void>(resolve => {
    releaseCleanup = resolve;
  });
  let cleanupEntered!: () => void;
  const cleanupReached = new Promise<void>(resolve => {
    cleanupEntered = resolve;
  });
  const original = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (
      method === Gateway.Summary &&
      params.discussionId === first.discussionId &&
      params.operation === 'start'
    ) {
      firstEntered();
      await firstWaiting;
      return { state: 'delivered' };
    }
    if (method === CUSTODY_RPC.cancel && params.resourceId === custodyResourceId('agent-team', 'second')) {
      cleanupEntered();
      await cleanupWaiting;
      return { cancelled: true };
    }
    if (method === Gateway.Summary && params.discussionId === second.discussionId)
      return { state: 'cancelled' };
    return original(method, params);
  });

  const reconciling = coordinator.reconcile();
  await firstReached;
  const stopping = coordinator.stop('second');
  await cleanupReached;
  releaseFirst();
  await reconciling;

  expect(
    request.mock.calls.some(
      ([method, params]) =>
        method === Gateway.Summary &&
        params.discussionId === second.discussionId &&
        params.operation === 'start',
    ),
  ).toBe(false);
  expect(coordinator.metadata.summary(second.discussionId)?.state).toBe('cancelled');
  releaseCleanup();
  await stopping;
});

it('rejects a prepared room after explicit disable and re-enable invalidates its preparation', async () => {
  const preparation = deferGatewayRequest(Gateway.Prepare);
  const pending = coordinator.create({
    id: 'new-room',
    title: 'New discussion',
    agentIds: ['alice', 'bob'],
    rounds: 2,
    cwd: root,
    permissionMode: 'ask',
  });
  await preparation.reached;
  await disableAndReenable();
  preparation.resume();

  await expect(pending).rejects.toThrow('teamDiscussionSessionChanged');
  expect(coordinator.metadata.get('new-room')?.state).toBe('prepare_failed');
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('rejects a model create after disable and re-enable occurs during source description', async () => {
  const description = deferGatewayRequest(Gateway.Summary, 'source');
  const pending = coordinator.fromAgent(
    'source',
    { action: 'create', title: 'New discussion', agentIds: ['alice', 'bob'], message: 'Discuss' },
    'create-operation',
    () => {},
  );
  await description.reached;
  await disableAndReenable();
  description.resume();

  await expect(pending).rejects.toThrow('teamDiscussionSessionChanged');
  expect(coordinator.metadata.list()).toHaveLength(1);
  expect(
    request.mock.calls.some(([method]) => [Gateway.Prepare, Gateway.Start].includes(method)),
  ).toBe(false);
});

it.each(['stop', 'disable'] as const)(
  'rejects an old participation update after %s during native validation',
  async cancel => {
    bindSummarySource();
    mockHolding();
    const description = deferGatewayRequest(Gateway.Summary, 'source');
    const pending = coordinator.setParticipation({
      roomId: 'room',
      expectedRevision: 1,
      enabled: true,
    });
    await description.reached;
    if (cancel === 'stop') await coordinator.stop('room');
    else await disableAndReenable();
    description.resume();

    await expect(pending).rejects.toThrow('teamDiscussionSessionChanged');
    expect(coordinator.metadata.get('room')?.revision).toBe(1);
    expect(coordinator.metadata.get('room')?.members).toHaveLength(2);
  },
);

it('rechecks the current member cap when committing organizer participation after native validation', async () => {
  bindSummarySource();
  const description = deferGatewayRequest(Gateway.Summary, 'source');
  const pending = coordinator.setParticipation({
    roomId: 'room',
    expectedRevision: 1,
    enabled: true,
  });
  await description.reached;
  db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const { defaultAgentTeamSettings } = await import('../../app/contracts/agentTeamSettings');
  const settings = defaultAgentTeamSettings();
  settings.discussion.maxMembers = 2;
  db.prepare('INSERT INTO kv VALUES (?,?,?)').run(
    'agentTeam.settings',
    JSON.stringify({ version: 1, revision: 1, value: settings }),
    1,
  );
  description.resume();

  await expect(pending).rejects.toThrow('agentTeamSettingsMembersExceeded');
  expect(coordinator.metadata.get('room')?.revision).toBe(1);
  expect(coordinator.metadata.get('room')?.members).toHaveLength(2);
});

it('persists stopping both pending summaries and the current batch before Gateway readiness fails', async () => {
  bindSummarySource();
  const previous = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', previous.discussionId, previous.generation, 'completed');
  // Reproduce a persisted overlap admitted by the previous implementation.
  coordinator.metadata.updateSummary(previous.discussionId, 'delivered');
  const current = coordinator.metadata.reserve({ ...send, requestId: 'next' });
  db.prepare("UPDATE team_discussion_summaries SET state = 'pending' WHERE discussion_id = ?").run(
    previous.discussionId,
  );
  ensureReady.mockRejectedValueOnce(new Error('Gateway unavailable'));

  await expect(coordinator.stop('room')).rejects.toThrow('Gateway unavailable');

  expect(coordinator.metadata.summary(previous.discussionId)?.state).toBe('stopping');
  expect(coordinator.metadata.get('room')?.state).toBe('stopping');
  expect(
    db
      .prepare('SELECT summary_suppressed FROM team_discussion_runs WHERE id = ?')
      .get(current.discussionId),
  ).toMatchObject({ summary_suppressed: 1 });
  expect(request).not.toHaveBeenCalled();
});

it('retries native cancellation after restart instead of merely polling a stopped batch', async () => {
  bindSummarySource();
  const run = coordinator.metadata.reserve(send);
  coordinator.metadata.freeze('room');
  coordinator.metadata.recoverInterrupted();
  connectedRequest.mockResolvedValue({
    roomId: 'room',
    discussionId: run.discussionId,
    state: 'completed',
    executions: [],
  });

  await coordinator.reconcile();

  expect(connectedRequest).toHaveBeenCalledExactlyOnceWith(Gateway.Stop, {
    roomId: 'room',
    discussionId: run.discussionId,
  });
  expect(coordinator.metadata.get('room')?.state).toBe('ready');
  expect(coordinator.metadata.summary(run.discussionId)).toBeUndefined();
});

it('continues stopping current members when cancelling an earlier summary loses its acknowledgement', async () => {
  bindSummarySource();
  const previous = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', previous.discussionId, 0, 'completed');
  coordinator.metadata.updateSummary(previous.discussionId, 'delivered');
  const current = coordinator.metadata.reserve({ ...send, requestId: 'current' });
  db.prepare("UPDATE team_discussion_summaries SET state = 'pending' WHERE discussion_id = ?").run(
    previous.discussionId,
  );
  request.mockImplementation(async (method: string) => {
    if (method === Gateway.Stop)
      return {
        roomId: 'room',
        discussionId: current.discussionId,
        state: 'cancelled',
        executions: [],
      };
    throw new Error('Summary acknowledgement lost');
  });

  await expect(coordinator.stop('room')).rejects.toThrow('Summary acknowledgement lost');

  expect(request).toHaveBeenCalledWith(Gateway.Stop, {
    roomId: 'room',
    discussionId: current.discussionId,
  });
  expect(coordinator.metadata.summary(previous.discussionId)?.state).toBe('stopping');
  expect(coordinator.metadata.get('room')?.latestRun?.state).toBe('cancelled');
});

it('rejects participation after a competing send acquires the room during native identity validation', async () => {
  bindSummarySource();
  request.mockImplementation(async (method: string) => {
    if (method === Gateway.Summary) {
      coordinator.metadata.reserve(send);
      return { source: summarySource };
    }
    return {};
  });

  await expect(
    coordinator.setParticipation({ roomId: 'room', expectedRevision: 1, enabled: true }),
  ).rejects.toThrow('teamDiscussionStaleRevision');

  expect(coordinator.metadata.get('room')?.members.map(member => member.agentId)).toEqual([
    'alice',
    'bob',
  ]);
  expect(coordinator.metadata.get('room')?.revision).toBe(1);
});

it('allows one ordinary member plus the source and refuses removing the source below the minimum', async () => {
  const created = await coordinator.create(
    {
      id: 'pair',
      title: 'Pair',
      cwd: root,
      permissionMode: 'ask',
      readOnly: true,
      sourceSessionId: 'source',
      agentIds: ['alice'],
      rounds: 2,
    },
    summarySource,
    true,
  );

  expect(created.members).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ agentId: 'alice' }),
      expect.objectContaining({ agentId: 'main', ownership: 'source', sessionId: 'native-source' }),
    ]),
  );
  expect(created.members).toHaveLength(2);
  await expect(
    coordinator.setParticipation({
      roomId: 'pair',
      expectedRevision: created.revision,
      enabled: false,
    }),
  ).rejects.toThrow('teamDiscussionInvalidMembers');
  expect(coordinator.metadata.get('pair')?.members).toHaveLength(2);
});

it('rejects seven participants before creating metadata or preparing any native member', async () => {
  await expect(
    coordinator.create(
      {
        id: 'oversized',
        title: 'Too many',
        cwd: root,
        permissionMode: 'ask',
        readOnly: true,
        sourceSessionId: 'source',
        agentIds: ['alice', 'bob', 'carol', 'dave', 'erin', 'frank'],
        rounds: 2,
      },
      summarySource,
      true,
    ),
  ).rejects.toThrow('teamDiscussionInvalidMembers');
  expect(coordinator.metadata.get('oversized')).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

it('deletes room-owned native sessions while preserving the borrowed source session', async () => {
  bindSummarySource();
  coordinator.metadata.updateMembers('room', 1, [
    ...coordinator.metadata.get('room')!.members,
    { ...summarySource, name: 'Main', ownership: 'source' },
  ]);
  request.mockResolvedValue({});

  await coordinator.delete('room');

  const deletedKeys = request.mock.calls
    .filter(([method]) => method === 'sessions.delete')
    .map(([, params]) => params.key);
  expect(deletedKeys).toEqual([
    'agent:alice:agent-team:group:room',
    'agent:bob:agent-team:group:room',
  ]);
  expect(deletedKeys).not.toContain(summarySource.sessionKey);
  expect(coordinator.metadata.get('room')).toBeUndefined();
});

it('does not let repeated old summary transport failures starve newer summaries', async () => {
  bindSummarySource();
  for (let i = 0; i < 17; i++) {
    const run = coordinator.metadata.reserve({ ...send, requestId: 'audit-' + i });
    coordinator.metadata.transition('room', run.discussionId, run.generation, 'completed');
    coordinator.metadata.updateSummary(run.discussionId, 'delivered');
  }
  const last = coordinator.metadata.latestRun('room')!.discussionId;
  // Exercise the poller's bounded batch with historical overlapping outbox rows.
  db.prepare(
    "UPDATE team_discussion_summaries SET state = CASE WHEN discussion_id = ? THEN 'pending' ELSE 'unknown' END",
  ).run(last);
  db.prepare(
    "UPDATE team_discussion_summaries SET updated_at = CASE WHEN state = 'unknown' THEN 1 ELSE 2 END",
  ).run();
  for (let i = 0; i < 4; i++) await coordinator.reconcile();
  expect(connectedRequest.mock.calls.some(([, args]) => args.discussionId === last)).toBe(true);
});

it('blocks new admission, organizer changes and deletion while a source summary is unknown', async () => {
  bindSummarySource();
  const run = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', run.discussionId, run.generation, 'completed');
  coordinator.metadata.updateSummary(run.discussionId, 'unknown', 'summary-run');
  await expect(coordinator.send({ ...send, requestId: 'new' })).rejects.toThrow(
    'teamDiscussionBusy',
  );
  await expect(
    coordinator.setParticipation({ roomId: 'room', expectedRevision: 1, enabled: true }),
  ).rejects.toThrow('teamDiscussionBusy');
  await expect(coordinator.delete('room')).rejects.toThrow('teamDiscussionBusy');
  await expect(coordinator.stopForSource('source', true)).rejects.toThrow('teamDiscussionBusy');
  await expect(coordinator.stopForSource('source')).resolves.toBeUndefined();
  expect(
    request.mock.calls.some(([method]) => [Gateway.Close, 'sessions.delete'].includes(method)),
  ).toBe(false);
  expect(coordinator.metadata.get('room')).toBeDefined();
  expect(coordinator.metadata.summary(run.discussionId)?.state).toBe('stopping');
});

it('keeps a summary cancellation that wins while a failed poll is pending', async () => {
  bindSummarySource();
  const run = coordinator.metadata.reserve(send);
  coordinator.metadata.transition('room', run.discussionId, run.generation, 'completed');
  coordinator.metadata.updateSummary(run.discussionId, 'running');
  connectedRequest.mockImplementation(async () => {
    coordinator.metadata.cancelSummaries('room');
    throw new Error('Native transport unavailable');
  });

  await coordinator.reconcile();

  expect(coordinator.metadata.summary(run.discussionId)?.state).toBe('stopping');
});

it('does not enqueue a summary when source-bound attachment staging fails before admission', async () => {
  bindSummarySource();
  await expect(
    coordinator.send({ ...send, attachmentPaths: [path.join(root, 'missing')] }),
  ).rejects.toThrow();
  const run = coordinator.metadata.latestRun('room')!;
  expect(run.state).toBe('failed');
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
  expect(coordinator.metadata.summary(run.discussionId)).toBeUndefined();
});

it('freezes per-batch settings and applies tighter defaults only to the next distinct request', async () => {
  db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const { defaultAgentTeamSettings } = await import('../../app/contracts/agentTeamSettings');
  const settings = defaultAgentTeamSettings();
  settings.discussion.maxConcurrent = 1;
  settings.discussion.maxTurns = 3;
  db.prepare('INSERT INTO kv VALUES (?,?,?)').run(
    'agentTeam.settings',
    JSON.stringify({ version: 1, revision: 1, value: settings }),
    1,
  );
  await coordinator.send(send);
  expect(request).toHaveBeenCalledWith(
    Gateway.Start,
    expect.objectContaining({
      resources: { settingsRevision: 1, maxRounds: 4, maxTurns: 3, maxConcurrent: 1 },
    }),
  );
  settings.discussion.maxRounds = 1;
  settings.discussion.defaultRounds = 1;
  db.prepare('UPDATE kv SET value = ?').run(
    JSON.stringify({ version: 1, revision: 2, value: settings }),
  );
  request.mockClear();
  await coordinator.send(send);
  expect(request.mock.calls.filter(([method]) => method === Gateway.Start)).toHaveLength(0);
  const admitted = coordinator.metadata.latestRun('room')!;
  coordinator.metadata.transition('room', admitted.discussionId, 0, 'completed');
  await expect(coordinator.send({ ...send, requestId: 'new' })).rejects.toThrow(
    'agentTeamSettingsRoundsExceeded',
  );
  await coordinator.send({ ...send, requestId: 'new', rounds: 1 });
  expect(request).toHaveBeenCalledWith(
    Gateway.Start,
    expect.objectContaining({
      resources: { settingsRevision: 2, maxRounds: 1, maxTurns: 2, maxConcurrent: 1 },
    }),
  );
});

it('applies a reduced member cap to new direct sends while retaining accepted runs and retries', async () => {
  const room = coordinator.metadata.get('room')!;
  coordinator.metadata.updateMembers(room.id, room.revision, [
    ...room.members,
    { agentId: 'carol', name: 'Carol', sessionId: 'session-carol', lifecycleRevision: 'revision' },
  ]);
  const original = { ...send, expectedRevision: 2 };
  await coordinator.send(original);
  const active = coordinator.metadata.latestRun('room')!;
  const resources = coordinator.metadata.resources('room', original.requestId);
  db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const { defaultAgentTeamSettings } = await import('../../app/contracts/agentTeamSettings');
  const settings = defaultAgentTeamSettings();
  settings.discussion.maxMembers = 2;
  db.prepare('INSERT INTO kv VALUES (?,?,?)').run(
    'agentTeam.settings',
    JSON.stringify({ version: 1, revision: 1, value: settings }),
    1,
  );
  request.mockClear();

  expect((await coordinator.send(original)).activeDiscussionId).toBe(active.discussionId);
  expect(coordinator.metadata.resources('room', original.requestId)).toEqual(resources);
  coordinator.metadata.transition('room', active.discussionId, 0, 'completed');
  await expect(coordinator.send({ ...original, requestId: 'new' })).rejects.toThrow(
    'agentTeamSettingsMembersExceeded',
  );

  expect(coordinator.metadata.runs('room')).toHaveLength(1);
  expect(coordinator.metadata.get('room')?.members).toHaveLength(3);
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('rejects over-limit new rosters without changing old room members or launching Gateway', async () => {
  db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const { defaultAgentTeamSettings } = await import('../../app/contracts/agentTeamSettings');
  const settings = defaultAgentTeamSettings();
  settings.discussion.maxMembers = 2;
  db.prepare('INSERT INTO kv VALUES (?,?,?)').run(
    'agentTeam.settings',
    JSON.stringify({ version: 1, revision: 1, value: settings }),
    1,
  );
  request.mockClear();
  ensureReady.mockClear();
  await expect(
    coordinator.create({
      id: 'too-many',
      title: 'Too many',
      agentIds: ['alice', 'bob', 'carol'],
      rounds: 2,
      cwd: root,
      permissionMode: 'ask',
    }),
  ).rejects.toThrow('agentTeamSettingsMembersExceeded');
  expect(coordinator.metadata.get('room')?.members).toHaveLength(2);
  expect(coordinator.metadata.get('too-many')).toBeUndefined();
  expect(ensureReady).not.toHaveBeenCalled();
});

it('blocks creation, sends and organizer changes while the source deletion lease is held', async () => {
  bindSummarySource();
  isSourceDeleting.mockReturnValue(true);
  request.mockClear();

  await expect(coordinator.send(send)).rejects.toThrow('teamDiscussionBusy');
  await expect(
    coordinator.setParticipation({ roomId: 'room', expectedRevision: 1, enabled: true }),
  ).rejects.toThrow('teamDiscussionBusy');
  await expect(
    coordinator.create(
      {
        id: 'new-room',
        title: 'New discussion',
        agentIds: ['alice', 'bob'],
        rounds: 1,
        cwd: root,
        permissionMode: 'ask',
        sourceSessionId: 'source',
      },
      summarySource,
    ),
  ).rejects.toThrow('teamDiscussionBusy');

  expect(request).not.toHaveBeenCalled();
  expect(coordinator.metadata.latestRun('room')).toBeUndefined();
  expect(coordinator.metadata.get('new-room')).toBeUndefined();
  expect(coordinator.metadata.get('room')?.revision).toBe(1);
});

it('rejects a send when source deletion begins during native input validation', async () => {
  bindSummarySource();
  request.mockImplementation(async (method, params) => {
    if (method === Gateway.Prepare) return preparedMembers(params);
    if (method === Gateway.Validate) {
      isSourceDeleting.mockReturnValue(true);
      return { valid: true };
    }
    return {};
  });

  await expect(coordinator.send(send)).rejects.toThrow('teamDiscussionBusy');

  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
  expect(coordinator.metadata.latestRun('room')).toBeUndefined();
  expect(coordinator.metadata.get('room')?.state).toBe('ready');
});

it('refreshes legacy linked members from the exact source before sending without replacing identities', async () => {
  bindSummarySource();
  const original = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) =>
    method === Gateway.Prepare ? preparedMembers(params, 'full') : original(method, params),
  );

  await coordinator.send(send);

  expect(request).toHaveBeenCalledWith(
    Gateway.Prepare,
    expect.objectContaining({
      summarySource,
      sourceSessionId: 'source',
      members: ['alice', 'bob'].map(agentId => ({
        agentId,
        sessionId: `session-${agentId}`,
        lifecycleRevision: 'revision',
      })),
    }),
  );
  const start = request.mock.calls.find(([method]) => method === Gateway.Start)![1];
  expect(start.members.map((member: { permissionMode: string }) => member.permissionMode)).toEqual([
    'full',
    'full',
  ]);
  expect(coordinator.metadata.get('room')?.members.map(member => member.sessionId)).toEqual([
    'session-alice',
    'session-bob',
  ]);
  expect(request.mock.calls.findIndex(([method]) => method === Gateway.Prepare)).toBeLessThan(
    request.mock.calls.findIndex(([method]) => method === Gateway.Validate),
  );
});

it('rejects replacement member identities during policy refresh before reserving a discussion', async () => {
  const original = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method !== Gateway.Prepare) return original(method, params);
    const prepared = preparedMembers(params);
    prepared.members[0].sessionId = 'replacement';
    return prepared;
  });

  await expect(coordinator.send(send)).rejects.toThrow('teamDiscussionSessionChanged');

  expect(coordinator.metadata.latestRun('room')).toBeUndefined();
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('derives UI-created linked group configuration from the source session', async () => {
  const created = await coordinator.create({
    id: 'linked-group',
    title: 'Linked',
    cwd: path.join(root, 'untrusted'),
    permissionMode: 'full',
    readOnly: true,
    sourceSessionId: 'source',
    agentIds: ['alice', 'bob'],
    rounds: 2,
  });

  expect(created).toMatchObject({
    cwd: root,
    permissionMode: 'ask',
    readOnly: false,
    summarySource,
  });
  expect(request).toHaveBeenCalledWith(
    Gateway.Prepare,
    expect.objectContaining({ cwd: root, permissionMode: 'ask', summarySource }),
  );
});

it('freezes all owned member choices while an unknown heterogeneous group preparation only reconciles original subjects', async () => {
  sourcePermissionMode = 'full';
  executionPreferences.set('alice', { executionSelection: { runtimeId: 'acp-claude',
    model: { kind: 'native', id: 'original-model' } }, executionRevision: 4 });
  const input = { id: 'heterogeneous', title: 'Heterogeneous', cwd: root, permissionMode: 'full',
    sourceSessionId: 'source', agentIds: ['alice', 'bob'], rounds: 1 };
  const original = request.getMockImplementation()!;
  let first = true;
  request.mockImplementation(async (method, params) => {
    if (method === Gateway.Prepare && first) { first = false; throw new Error('Native response unknown'); }
    return original(method, params);
  });
  await expect(coordinator.create(input, summarySource, true)).rejects.toThrow('Native response unknown');
  expect(request.mock.calls.some(([method]) => method === 'acpx.agentRuntimes.resolve')).toBe(false);
  executionPreferences.set('alice', { executionSelection: { runtimeId: 'acp-codex',
    model: { kind: 'native', id: 'new-default' } }, executionRevision: 99 });
  const room = await coordinator.create(input, summarySource, true);
  expect(room.state).toBe('ready');
  const calls = request.mock.calls.filter(([method]) => method === Gateway.Prepare).map(([, params]) => params);
  expect(calls[0].executionSelections.map((choice: DiscussionMemberExecution) => choice.create)).toEqual([true, true]);
  expect(calls[1].executionSelections.map((choice: DiscussionMemberExecution) => choice.create)).toEqual([false, false]);
  expect(calls[1].executionSelections[0]).toMatchObject({ agentId: 'alice', modelRef: 'acp-claude/original-model',
    selection: { runtimeId: 'acp-claude' }, selectionRevision: 4 });
  expect(coordinator.metadata.runtimeSelections.get(room.id, 'bob')).toMatchObject({ origin: 'legacy', selectionRevision: 0 });
  expect(coordinator.metadata.runtimeSelections.get(room.id, 'main')).toBeUndefined();
  expect(request.mock.calls.filter(([method]) => method === Gateway.ResolveExecution)).toHaveLength(2);
  expect(request.mock.calls.some(([method]) => method.startsWith('acpx.agentRuntimes.'))).toBe(false);
});

it('allows slow model resolution for heterogeneous create and send without extending reads or Stop', async () => {
  executionPreferences.set('alice', { executionSelection: { runtimeId: 'acp-claude',
    model: { kind: 'native', id: 'original-model' } }, executionRevision: 1 });
  const implementation = request.getMockImplementation()!;
  request.mockImplementation(async (method, params, options) => {
    if (method === Gateway.ResolveExecution && (options?.timeoutMs ?? 30_000) <= 43_336)
      throw new Error('Model resolution timed out');
    return implementation(method, params, options);
  });

  const room = await coordinator.create({ id: 'heterogeneous', title: 'Heterogeneous', cwd: root,
    permissionMode: 'full', agentIds: ['alice', 'bob'], rounds: 1 });
  expect(room.state).toBe('ready');
  await expect(coordinator.send({ ...send, roomId: room.id, rounds: 1 })).resolves.toMatchObject({ state: 'running' });
  await coordinator.read(room.id);
  await coordinator.stop(room.id);

  const longRequests = request.mock.calls.filter(([, , options]) => options);
  expect(longRequests.map(([method]) => method)).toEqual([
    Gateway.ResolveExecution, Gateway.ResolveExecution, Gateway.Prepare,
    Gateway.Prepare, Gateway.Start,
  ]);
  expect(longRequests.every(([, , options]) => options.timeoutMs === 90_000)).toBe(true);
});

it.each([undefined, 30_000])('rejects an older host preparation deadline cap %s before metadata or native effects', async cap => {
  gatewayTimeoutCap = cap;
  executionPreferences.set('alice', { executionSelection: { runtimeId: 'acp-claude',
    model: { kind: 'native', id: 'original-model' } }, executionRevision: 1 });
  request.mockClear();
  await expect(coordinator.create({ id: 'unsupported', title: 'Unsupported', cwd: root,
    permissionMode: 'full', agentIds: ['alice', 'bob'], rounds: 1 })).rejects.toThrow('teamExecutionRuntimeNotVerified');
  expect(coordinator.metadata.get('unsupported')).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

it('keeps the legacy builtin transport unchanged on a host without an extended-deadline capability', async () => {
  gatewayTimeoutCap = undefined;
  await coordinator.send(send);
  expect(request.mock.calls.every(call => call[2] === undefined)).toBe(true);
});

it('preserves a longer preparation deadline through the connected FIFO path', async () => {
  executionPreferences.set('alice', { executionSelection: { runtimeId: 'acp-claude',
    model: { kind: 'native', id: 'original-model' } }, executionRevision: 1 });
  const room = await coordinator.create({ id: 'heterogeneous', title: 'Heterogeneous', cwd: root,
    permissionMode: 'full', agentIds: ['alice', 'bob'], rounds: 1 });
  mockHolding();
  const active = await coordinator.send({ ...send, roomId: room.id, requestId: 'active', rounds: 1 });
  await coordinator.enqueue({ ...send, roomId: room.id, requestId: 'queued', rounds: 1 });
  const implementation = request.getMockImplementation()!;
  request.mockImplementation(async (method, params, options) => method === Gateway.Status
    ? { roomId: room.id, discussionId: active.activeDiscussionId, state: 'completed', executions: [] }
    : implementation(method, params, options));
  connectedRequest.mockClear();
  await coordinator.reconcile();
  expect(connectedRequest.mock.calls.find(([method]) => method === Gateway.Prepare)?.[2]).toEqual({ timeoutMs: 90_000 });
  expect(connectedRequest.mock.calls.find(([method]) => method === Gateway.Start)?.[2]).toEqual({ timeoutMs: 90_000 });
  expect(coordinator.metadata.queue.get(room.id, 'queued')?.state).toBe('dispatched');
});

it('allows source participation in linked rooms without a read-only flag', async () => {
  bindSummarySource();
  db.prepare('UPDATE team_discussion_rooms SET read_only = 0 WHERE id = ?').run('room');

  const updated = await coordinator.setParticipation({
    roomId: 'room',
    expectedRevision: 1,
    enabled: true,
  });

  expect(updated.members).toContainEqual({ ...summarySource, name: 'main', ownership: 'source' });
});

it('retains an existing independent room policy when its legacy source link has no exact native binding', async () => {
  db.prepare(
    'UPDATE team_discussion_rooms SET permission_mode = ?, source_session_id = ? WHERE id = ?',
  ).run('full', 'source', 'room');
  const original = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) =>
    method === Gateway.Prepare ? preparedMembers(params, 'full') : original(method, params),
  );
  const existing = coordinator.metadata.get('room')!;

  const retried = await coordinator.create({
    ...existing,
    agentIds: existing.members.map(member => member.agentId),
  });
  await coordinator.send(send);

  expect(retried.summarySource).toBeUndefined();
  expect(retried.permissionMode).toBe('full');
  expect(request.mock.calls.some(([method]) => method === Gateway.Summary)).toBe(false);
  expect(request.mock.calls.find(([method]) => method === Gateway.Prepare)?.[1]).toMatchObject({
    permissionMode: 'full',
  });
  expect(request.mock.calls.find(([method]) => method === Gateway.Prepare)?.[1]).not.toHaveProperty(
    'summarySource',
  );
});

it('does not publish a prepared room as ready after its source begins deletion', async () => {
  const nativeRequest = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    const result = await nativeRequest(method, params);
    if (method === Gateway.Prepare) isSourceDeleting.mockReturnValue(true);
    return result;
  });

  await expect(
    coordinator.create(
      {
        id: 'late-room',
        title: 'Late discussion',
        agentIds: ['alice', 'bob'],
        rounds: 1,
        cwd: root,
        permissionMode: 'ask',
        sourceSessionId: 'source',
      },
      summarySource,
    ),
  ).rejects.toThrow('teamDiscussionBusy');

  expect(coordinator.metadata.get('late-room')?.state).toBe('prepare_failed');
  expect(coordinator.metadata.get('late-room')?.members.every(member => !member.sessionId)).toBe(
    true,
  );
  expect(request.mock.calls.some(([method]) => method === Gateway.Start)).toBe(false);
});

it('rejects a borrowed source update when deletion starts during native identity validation', async () => {
  bindSummarySource();
  request.mockImplementation(async method => {
    if (method === Gateway.Summary) {
      isSourceDeleting.mockReturnValue(true);
      return { source: summarySource };
    }
    return {};
  });

  await expect(
    coordinator.setParticipation({ roomId: 'room', expectedRevision: 1, enabled: true }),
  ).rejects.toThrow('teamDiscussionBusy');

  expect(coordinator.metadata.get('room')?.revision).toBe(1);
  expect(coordinator.metadata.get('room')?.members.map(member => member.agentId)).toEqual([
    'alice',
    'bob',
  ]);
});

it('checks rooms added after the initial source stop snapshot before confirming deletion', async () => {
  bindSummarySource();
  const stopping = coordinator.stopForSource('source', true);
  coordinator.metadata.create({
    ...coordinator.metadata.get('room')!,
    id: 'late-linked-room',
    summarySource: undefined,
  });
  coordinator.metadata.reserve({ ...send, roomId: 'late-linked-room' });

  await expect(stopping).rejects.toThrow('teamDiscussionBusy');
  expect(coordinator.metadata.get('late-linked-room')?.activeDiscussionId).toBeDefined();
});

it('replays exact accepted input after a roster revision without reading the Gateway or resetting its resources', async () => {
  await coordinator.send(send);
  const accepted = coordinator.metadata.latestRun('room')!;
  coordinator.metadata.transition('room', accepted.discussionId, 0, 'completed');
  db.prepare('UPDATE team_discussion_rooms SET revision = revision + 1 WHERE id = ?').run('room');
  request.mockClear();
  ensureReady.mockClear();
  await coordinator.send(send);
  expect(request).not.toHaveBeenCalled();
  expect(ensureReady).not.toHaveBeenCalled();
  await expect(coordinator.send({ ...send, message: 'Changed request' })).rejects.toThrow(
    'teamDiscussionRequestConflict',
  );
  expect(coordinator.metadata.resources('room', send.requestId)).toMatchObject({
    maxRounds: 4,
    maxTurns: 4,
    maxConcurrent: 2,
  });
});

it('uses configured model defaults, counts the source as a member and freezes omitted arguments on replay', async () => {
  db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const { defaultAgentTeamSettings } = await import('../../app/contracts/agentTeamSettings');
  const settings = defaultAgentTeamSettings();
  Object.assign(settings.discussion, {
    maxMembers: 2,
    defaultRounds: 1,
    maxConcurrent: 1,
    organizerParticipates: true,
  });
  const save = (revision: number) =>
    db
      .prepare('INSERT OR REPLACE INTO kv VALUES (?,?,?)')
      .run('agentTeam.settings', JSON.stringify({ version: 1, revision, value: settings }), 1);
  save(1);
  const input = { action: 'create', title: 'Defaults', agentIds: ['alice'], message: 'Discuss' };
  const result = (await coordinator.fromAgent('source', input, 'settings-defaults', vi.fn())) as {
    roomId: string;
  };
  const room = coordinator.metadata.get(result.roomId)!;
  expect(room.rounds).toBe(1);
  expect(room.members).toEqual([
    expect.objectContaining({ agentId: 'alice' }),
    expect.objectContaining({ agentId: 'main', ownership: 'source' }),
  ]);
  const run = coordinator.metadata.latestRun(room.id)!;
  expect(coordinator.metadata.resources(room.id, run.requestId)).toMatchObject({
    settingsRevision: 1,
    maxConcurrent: 1,
    maxTurns: 2,
  });
  await expect(
    coordinator.fromAgent(
      'source',
      { ...input, agentIds: ['alice', 'bob'] },
      'source-over-limit',
      vi.fn(),
    ),
  ).rejects.toThrow('agentTeamSettingsMembersExceeded');
  coordinator.metadata.transition(room.id, run.discussionId, 0, 'completed');
  Object.assign(settings.discussion, {
    defaultRounds: 4,
    organizerParticipates: false,
    maxTurns: 1,
  });
  save(2);
  request.mockClear();
  await coordinator.fromAgent('source', input, 'settings-defaults', vi.fn());
  expect(request).not.toHaveBeenCalled();
  expect(coordinator.metadata.resources(room.id, run.requestId)?.maxTurns).toBe(2);
});

it('legacy admitted model send retains its omitted rounds when defaults change', async () => {
  db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  db.prepare('UPDATE team_discussion_rooms SET source_session_id = ? WHERE id = ?').run(
    'source',
    'room',
  );
  const input = { action: 'send', roomId: 'room', message: 'Legacy send' };
  await coordinator.fromAgent('source', input, 'legacy-replay', vi.fn());
  const admitted = coordinator.metadata.latestRun('room')!;
  coordinator.metadata.transition('room', admitted.discussionId, 0, 'completed');
  db.prepare(
    'UPDATE team_discussion_runs SET requested_rounds = NULL, resources_json = NULL WHERE id = ?',
  ).run(admitted.discussionId);
  const { defaultAgentTeamSettings } = await import('../../app/contracts/agentTeamSettings');
  const settings = defaultAgentTeamSettings();
  settings.discussion.defaultRounds = 1;
  db.prepare('INSERT INTO kv VALUES (?,?,?)').run(
    'agentTeam.settings',
    JSON.stringify({ version: 1, revision: 1, value: settings }),
    1,
  );
  request.mockClear();
  await expect(
    coordinator.fromAgent('source', input, 'legacy-replay', vi.fn()),
  ).resolves.toMatchObject({ accepted: true });
  expect(request).not.toHaveBeenCalled();
});
