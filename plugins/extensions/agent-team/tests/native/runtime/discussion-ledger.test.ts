import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { DiscussionLedger } from '../../../runtime/discussion/ledger';

const roots: string[] = [];

it('keeps missing or malformed managed-room classification closed', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'team-ledger-'));
  roots.push(root);
  const directory = path.join(root, 'receipts');
  const ledger = new DiscussionLedger(directory);
  expect(ledger.isManagedRoom('managed')).toBe(false);
  expect(existsSync(directory)).toBe(false);
  ledger.markManagedRoom('managed');
  expect(ledger.isManagedRoom('managed')).toBe(true);
  unlinkSync(path.join(directory, 'managed.json.managed'));
  expect(() => ledger.isManagedRoom('managed')).toThrow('teamDiscussionExecutionConflict');
  writeFileSync(path.join(directory, 'corrupt.json.managed'), 'unexpected');
  expect(() => ledger.isManagedRoom('corrupt')).toThrow('teamDiscussionExecutionConflict');
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
it('consumes admission across restarts and preserves exact native run identities', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'team-ledger-'));
  roots.push(root);
  const receiptDirectory = path.join(root, 'receipts');
  const first = new DiscussionLedger(receiptDirectory);
  expect(first.read('discussion')).toBeUndefined();
  expect(existsSync(receiptDirectory)).toBe(false);
  const executions = [
    {
      discussionId: 'discussion',
      agentId: 'alice',
      sessionKey: 'agent:alice:agent-team:group:room',
      sessionId: 'physical-session',
      lifecycleRevision: 'revision',
      runId: 'native-run',
    },
  ];
  first.write({
    roomId: 'room',
    discussionId: 'discussion',
    fingerprint: 'sha256-only',
    owner: first.owner,
    state: 'running',
    executions,
  });
  expect(first.read('discussion')?.state).toBe('running');
  const restarted = new DiscussionLedger(receiptDirectory);
  expect(restarted.read('discussion')).toMatchObject({
    state: 'unknown',
    fingerprint: 'sha256-only',
    executions,
  });
  expect(readdirSync(receiptDirectory)).toEqual(['discussion.json']);
  expect(readFileSync(path.join(receiptDirectory, 'discussion.json'), 'utf8')).not.toMatch(
    /message|prompt|content/,
  );
});
it('rejects path traversal in receipt identities', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'team-ledger-'));
  roots.push(root);
  expect(() => new DiscussionLedger(root).read('../escape')).toThrow('teamDiscussionInvalidInput');
});

it.each(['predecessor-running', 'unsupported-terminal'] as const)(
  'projects %s as unknown without writing or publishing from a snapshot',
  scenario => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'team-ledger-'));
    roots.push(root);
    const writer = new DiscussionLedger(root);
    const publish = vi.fn();
    const reader = new DiscussionLedger(root, true, publish);
    writer.write({
      roomId: 'room',
      discussionId: 'discussion',
      fingerprint: 'sha256-only',
      owner: scenario === 'predecessor-running' ? writer.owner : reader.owner,
      state: scenario === 'predecessor-running' ? 'running' : 'completed',
      executions: [],
      cleanupComplete: false,
    });
    const file = path.join(root, 'discussion.json');
    const before = readFileSync(file, 'utf8');
    expect(reader.snapshot('discussion')).toMatchObject({ state: 'unknown', interrupted: true });
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(publish).not.toHaveBeenCalled();
    expect(reader.read('discussion', false)?.state).toBe(
      scenario === 'predecessor-running' ? 'running' : 'completed',
    );
  },
);

it('retains the accepted native identity when generic receipt publication fails', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'team-ledger-'));
  roots.push(root);
  const ledger = new DiscussionLedger(root, false, () => {
    throw new Error('writer retired');
  });
  const executions = [
    {
      discussionId: 'discussion',
      agentId: 'alice',
      sessionKey: 'agent:alice:group',
      sessionId: 'accepted-session',
      lifecycleRevision: 'accepted-revision',
      runId: 'accepted-run',
    },
  ];
  expect(() =>
    ledger.write({
      roomId: 'room',
      discussionId: 'discussion',
      fingerprint: 'sha256-only',
      owner: ledger.owner,
      state: 'running',
      executions,
      cleanupComplete: false,
    }),
  ).toThrow('writer retired');
  expect(ledger.read('discussion', false)).toMatchObject({ executions, cleanupComplete: false });
  expect(new DiscussionLedger(root).read('discussion')).toMatchObject({
    state: 'unknown',
    executions,
    cleanupComplete: false,
  });
});

it('keeps room deletion closed across native service restarts', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'team-ledger-'));
  roots.push(root);
  const receiptDirectory = path.join(root, 'receipts');
  const ledger = new DiscussionLedger(receiptDirectory);
  expect(ledger.isRoomClosed('deleted-room')).toBe(false);
  expect(existsSync(receiptDirectory)).toBe(false);
  ledger.closeRoom('deleted-room');
  expect(new DiscussionLedger(receiptDirectory).isRoomClosed('deleted-room')).toBe(true);
});

it('retains managed subject classification across restart without granting a run or storing choices', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'team-ledger-'));
  roots.push(root);
  new DiscussionLedger(root).markManagedRoom('managed-room');
  const restarted = new DiscussionLedger(root);
  expect(restarted.isManagedRoom('managed-room')).toBe(true);
  expect(restarted.isManagedRoom('legacy-room')).toBe(false);
  expect(restarted.read('managed-room')).toBeUndefined();
  expect(readFileSync(path.join(root, 'managed-room.json.managed'), 'utf8')).toBe('');
});

it('does not invent a terminal for an explicitly uncertain execution after restarting', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'team-ledger-'));
  roots.push(root);
  const ledger = new DiscussionLedger(root);
  ledger.write({
    roomId: 'room',
    discussionId: 'uncertain',
    fingerprint: 'sha256',
    owner: ledger.owner,
    state: 'unknown',
    executions: [
      {
        discussionId: 'uncertain',
        agentId: 'alice',
        sessionKey: 'agent:alice:agent-team:group:room',
        sessionId: 'physical',
        lifecycleRevision: 'rev',
        runId: 'native',
        outcome: 'running',
      },
    ],
  });
  expect(new DiscussionLedger(root).read('uncertain')).toMatchObject({
    state: 'unknown',
    executions: [{ outcome: 'running' }],
  });
});

it('rejects terminal states without whole-run and cleanup evidence', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'team-ledger-'));
  roots.push(root);
  const ledger = new DiscussionLedger(root);
  const executions = [
    {
      discussionId: 'uncertain',
      agentId: 'alice',
      sessionKey: 'agent:alice:agent-team:group:room',
      sessionId: 'physical',
      lifecycleRevision: 'rev',
      runId: 'native',
      outcome: 'failed' as const,
    },
  ];
  ledger.write({
    roomId: 'room',
    discussionId: 'uncertain',
    fingerprint: 'sha256',
    owner: ledger.owner,
    state: 'failed',
    executions,
  });
  expect(new DiscussionLedger(root).read('uncertain')).toMatchObject({
    state: 'unknown',
    executions,
  });
  ledger.write({
    roomId: 'room',
    discussionId: 'uncertain',
    fingerprint: 'sha256',
    owner: ledger.owner,
    state: 'failed',
    executions,
    cleanupComplete: true,
    settledRunIds: ['native'],
  });
  expect(new DiscussionLedger(root).read('uncertain')?.state).toBe('failed');
});
