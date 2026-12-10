import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { TaskStatus } from '../../shared/scheduledTask/constants';
import type { ScheduledTaskRun } from '../../shared/scheduledTask/types';
import { initializeScheduledTaskInbox, ScheduledTaskResultStore } from './scheduledTaskResultStore';

function run(
  id: string,
  status: ScheduledTaskRun['status'] = TaskStatus.Success,
  startedAt = '2026-07-28T08:00:00.000Z',
): ScheduledTaskRun {
  return {
    id,
    taskId: 'task-1',
    sessionId: `session-${id}`,
    sessionKey: `cron:task-1:${id}`,
    status,
    summary: `summary ${id}`,
    startedAt,
    finishedAt: status === TaskStatus.Running ? null : startedAt,
    durationMs: status === TaskStatus.Running ? null : 1000,
    error: status === TaskStatus.Error ? 'execution failed' : null,
    deliveryStatus: 'not-requested',
    deliveryError: null,
  };
}

describe('ScheduledTaskResultStore', () => {
  let db: Database.Database;
  let store: ScheduledTaskResultStore;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE scheduled_task_run_receipts (
        run_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, task_name TEXT NOT NULL,
        system_managed INTEGER NOT NULL DEFAULT 0,
        session_id TEXT, session_key TEXT, status TEXT NOT NULL, summary TEXT, error TEXT,
        delivery_status TEXT, delivery_error TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', started_at INTEGER NOT NULL,
        finished_at INTEGER, duration_ms INTEGER, observed_at INTEGER NOT NULL,
        read_at INTEGER, updated_at INTEGER NOT NULL
      );
      CREATE TABLE scheduled_task_result_tombstones (
        run_id TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL
      );
    `);
    store = new ScheduledTaskResultStore(db);
  });

  afterEach(() => db.close());

  test('imports the baseline atomically as read', () => {
    store.initializeBaseline([{ run: run('baseline'), taskName: 'Daily report' }], 1000, [
      { taskId: 'task-1', lastRunAtMs: 900 },
    ]);

    expect(store.hasInitializedBaseline()).toBe(true);
    expect(store.getBaselineAt()).toBe(1000);
    expect(store.getBaselineWatermark('task-1')).toEqual({ lastRunAtMs: 900 });
    expect(store.countUnread()).toBe(0);
    expect(store.getResult('baseline')?.readAt).toBe(new Date(1000).toISOString());
  });

  test('persists and clears a catch-up checkpoint', () => {
    const catchUp = {
      boundaryRunId: 'run-100',
      boundaryStartedAt: 100,
      stopAt: 10,
      ignoreKnown: true,
      resumeOffset: 50,
    };

    store.setCatchUp('task-1', catchUp);
    expect(store.getCatchUp('task-1')).toEqual(catchUp);

    store.setCatchUp('task-1', null);
    expect(store.getCatchUp('task-1')).toBeNull();
  });

  test('advances the durable completed-through watermark monotonically', () => {
    store.advanceCompletedThrough('task-1', 2000, 3000);
    store.advanceCompletedThrough('task-1', 1500, 4000);

    expect(store.getBaselineWatermark('task-1')).toEqual({ lastRunAtMs: 2000 });
  });

  test('marks a new terminal result unread exactly once and preserves a read receipt', () => {
    store.initializeBaseline([], 1000);

    const first = store.upsertResult(run('new'), 'Daily report', { observedAt: 2000 });
    const duplicate = store.upsertResult(run('new'), 'Daily report', { observedAt: 3000 });
    expect(first?.isNewUnread).toBe(true);
    expect(duplicate?.isNewUnread).toBe(false);
    expect(store.countUnread()).toBe(1);

    store.markRead('new', 4000);
    store.upsertResult({ ...run('new'), summary: 'updated' }, 'Renamed task');
    expect(store.getResult('new')).toMatchObject({
      taskName: 'Daily report',
      summary: 'updated',
      readAt: new Date(4000).toISOString(),
    });
    expect(store.countUnread()).toBe(0);
  });

  test('marks existing results read at upgrade and skips reimporting older runs with new IDs', () => {
    const cutoff = Date.parse('2026-07-29T08:00:00.000Z');
    const readAt = new Date(cutoff).toISOString();
    const previous = run('task-1:1785225600000');
    const read = run('already-read');
    const deleted = run('deleted-timestamp-id');
    store.initializeBaseline([], cutoff - 1000);
    store.upsertResult(previous, 'Task');
    store.upsertResult(read, 'Task');
    store.markRead(read.id, cutoff - 300);
    store.upsertResult(deleted, 'Task');
    store.deleteResult(deleted.id);

    initializeScheduledTaskInbox(db, cutoff);
    store = new ScheduledTaskResultStore(db);
    const outcomes = store.upsertResults([
      { run: { ...previous, id: 'new-native-id' }, taskName: 'Task' },
      { run: { ...deleted, id: 'native-id-for-deleted-result' }, taskName: 'Task' },
    ]);

    expect(outcomes).toEqual([]);
    expect(store.getResult(previous.id)).toMatchObject({ readAt, summary: previous.summary });
    expect(store.getResult(read.id)?.readAt).toBe(new Date(cutoff - 300).toISOString());
    expect(store.isResultDeleted(deleted.id)).toBe(true);
    expect(store.countUnread()).toBe(0);
  });

  test('keeps a result completed after the upgrade unread across subsequent starts', () => {
    const cutoff = Date.parse('2026-07-29T08:00:00.000Z');
    const finishedAt = new Date(cutoff + 1000).toISOString();
    const pending = run('pending', TaskStatus.Running);
    // A finished event can have initialized a receipt before the first global baseline.
    store.upsertResult(run('existing'), 'Task');
    store.upsertResult(pending, 'Task');

    initializeScheduledTaskInbox(db, cutoff);
    store = new ScheduledTaskResultStore(db);

    expect(store.hasInitializedBaseline()).toBe(true);
    expect(store.getBaselineAt()).toBeLessThan(Date.parse(pending.startedAt));
    expect(store.getResult('pending')?.readAt).toBeNull();
    expect(
      store.upsertResult({ ...run('finished-after-upgrade'), finishedAt }, 'Task'),
    ).toMatchObject({ result: { readAt: null }, isNewUnread: true });
    expect(store.upsertResult(run('pending'), 'Task')).toMatchObject({
      result: { readAt: new Date(cutoff).toISOString() },
      isNewUnread: false,
    });

    initializeScheduledTaskInbox(db, cutoff + 2000);
    store = new ScheduledTaskResultStore(db);
    expect(store.getResult('finished-after-upgrade')?.readAt).toBeNull();
    expect(store.countUnread()).toBe(1);
  });

  test('leaves the first baseline and subsequent unread results intact on a new installation', () => {
    initializeScheduledTaskInbox(db, 1000);
    store = new ScheduledTaskResultStore(db);
    expect(store.hasInitializedBaseline()).toBe(false);

    store.initializeBaseline([{ run: run('first-baseline'), taskName: 'Task' }], 2000);
    const subsequent = store.upsertResult(run('new-result'), 'Task');
    expect(subsequent?.isNewUnread).toBe(true);

    initializeScheduledTaskInbox(db, 3000);
    store = new ScheduledTaskResultStore(db);
    expect(store.getResult('first-baseline')?.readAt).toBe(new Date(2000).toISOString());
    expect(store.getResult('new-result')?.readAt).toBeNull();
  });

  test('repairs a job ID placeholder without overwriting a real historical title', () => {
    store.initializeBaseline([], 1000);
    store.upsertResult(run('repair-title'), 'task-1');

    store.upsertResult(run('repair-title'), 'Daily report');
    expect(store.getResult('repair-title')?.taskName).toBe('Daily report');

    store.upsertResult(run('repair-title'), 'task-1');
    expect(store.getResult('repair-title')?.taskName).toBe('Daily report');
  });

  test('creates unread only when a running result becomes terminal', () => {
    store.initializeBaseline([], 1000);
    expect(store.upsertResult(run('transition', TaskStatus.Running), 'Task')?.isNewUnread).toBe(
      false,
    );
    expect(store.countUnread()).toBe(0);
    expect(store.listResults({ unreadOnly: true }).results).toHaveLength(0);

    const terminal = store.upsertResult(run('transition'), 'Task');
    expect(terminal?.isNewUnread).toBe(true);
    expect(store.upsertResult(run('transition'), 'Task')?.isNewUnread).toBe(false);
  });

  test('keeps routine OpenClaw results out of the focused inbox and unread count', () => {
    store.initializeBaseline([], 1000);
    const heartbeat = store.upsertResult(
      {
        ...run('heartbeat', TaskStatus.Skipped),
        summary: null,
        error: 'heartbeat skipped: no-route',
      },
      'Heartbeat (main)',
      { systemManaged: true },
    );
    const silent = store.upsertResult(
      { ...run('silent'), summary: 'NO_REPLY' },
      'Memory Dreaming Promotion',
    );

    expect(heartbeat?.isNewUnread).toBe(false);
    expect(silent?.isNewUnread).toBe(false);
    expect(heartbeat?.result.readAt).not.toBeNull();
    expect(silent?.result.readAt).not.toBeNull();
    expect(store.countUnread()).toBe(0);
    expect(store.listResults().results).toEqual([]);
    expect(store.listResults({ includeRoutine: true }).results.map(result => result.id)).toEqual([
      'silent',
    ]);
    expect(
      store
        .listResults({ includeRoutine: true, includeSystem: true })
        .results.map(result => result.id),
    ).toEqual(['silent', 'heartbeat']);
  });

  test('does not hide user results merely because their error resembles a heartbeat skip', () => {
    store.initializeBaseline([], 1000);
    const outcome = store.upsertResult(
      {
        ...run('user-heartbeat-text', TaskStatus.Skipped),
        summary: null,
        error: 'heartbeat skipped:',
      },
      'User task',
      { systemManaged: false },
    );

    expect(outcome?.isNewUnread).toBe(true);
    expect(store.countUnread()).toBe(1);
    expect(store.listResults().results.map(result => result.id)).toEqual(['user-heartbeat-text']);
  });

  test('keeps system-managed runs available without treating them as inbox messages', () => {
    store.initializeBaseline([], 1000);
    const initial = store.upsertResult(run('system'), 'Heartbeat (main)');
    expect(initial?.isNewUnread).toBe(true);

    store.updateTaskManagement([{ taskId: 'task-1', systemManaged: true }], 2000);
    const outcome = store.getResult('system');

    expect(outcome?.systemManaged).toBe(true);
    expect(outcome?.readAt).toBe(new Date(2000).toISOString());
    expect(store.countUnread()).toBe(0);
    expect(store.listResults().results).toEqual([]);
    expect(store.listResults({ includeSystem: true }).results.map(result => result.id)).toEqual([
      'system',
    ]);
  });

  test('shows reclassified custom task results in the default inbox with their existing read state', () => {
    store.initializeBaseline([], 1000);
    store.upsertResult(run('custom-run'), 'Daily report', {
      systemManaged: true,
      observedAt: 2000,
    });
    expect(store.listResults().results).toEqual([]);

    store.updateTaskManagement([{ taskId: 'task-1', systemManaged: false }]);

    expect(store.listResults().results).toMatchObject([
      { id: 'custom-run', systemManaged: false, readAt: new Date(2000).toISOString() },
    ]);
    expect(store.countUnread()).toBe(0);
  });

  test('preserves system management when a later global refresh cannot classify the task', () => {
    store.initializeBaseline([], 1000);
    store.upsertResult(run('historical-system'), 'System task', { systemManaged: true });

    store.upsertResult({ ...run('historical-system'), summary: 'refreshed' }, 'System task');

    expect(store.getResult('historical-system')).toMatchObject({
      systemManaged: true,
      summary: 'refreshed',
    });
  });

  test('paginates deterministically and rejects malformed cursors', () => {
    store.initializeBaseline([], 1000);
    store.upsertResult(run('a'), 'Task');
    store.upsertResult(run('b'), 'Task');
    store.upsertResult(run('c'), 'Task');

    const first = store.listResults({ limit: 2 });
    expect(first.results.map(result => result.id)).toEqual(['c', 'b']);
    expect(first.nextCursor).not.toBeNull();
    expect(
      store
        .listResults({ limit: 2, cursor: first.nextCursor ?? undefined })
        .results.map(result => result.id),
    ).toEqual(['a']);
    expect(() => store.listResults({ cursor: 'bad' })).toThrow('Invalid result cursor');
  });

  test('retains native run metadata after reopening the receipt store and later partial synchronization', () => {
    store.initializeBaseline([], 1000);
    const receipt = store.upsertResult({
      ...run('metadata'), completionStatus: 'unknown', model: 'actual-model', provider: 'internal',
      usage: { input_tokens: 0 }, errorReason: 'timeout',
      diagnostics: { entries: [{ ts: 1, source: 'delivery', severity: 'warn', message: 'Unconfirmed' }] },
    }, 'Task')?.result;
    expect(receipt?.readAt).toBeNull();
    store.markRead('metadata', 2000);
    store = new ScheduledTaskResultStore(db);
    store.upsertResult(run('metadata'), 'Task');
    expect(store.getResult('metadata')).toMatchObject({
      completionStatus: 'unknown', model: 'actual-model', provider: 'internal', usage: { input_tokens: 0 },
      errorReason: 'timeout', readAt: new Date(2000).toISOString(),
      diagnostics: { entries: [{ ts: 1, source: 'delivery', severity: 'warn', message: 'Unconfirmed' }] },
    });
    expect(store.countUnread()).toBe(0);
  });

  test('keeps silent failures, unknown completions, and diagnostic warnings visible and unread', () => {
    store.initializeBaseline([], 1000);
    store.upsertResult({ ...run('quiet'), summary: 'NO_REPLY', completionStatus: 'succeeded' }, 'Task');
    store.upsertResult({ ...run('failed'), summary: 'NO_REPLY', completionStatus: 'failed' }, 'Task');
    store.upsertResult({ ...run('unknown'), summary: 'NO_REPLY', completionStatus: 'unknown' }, 'Task');
    store.upsertResult({ ...run('warning'), summary: 'NO_REPLY', diagnostics: {
      entries: [{ ts: 1, source: 'agent-run', severity: 'warn', message: 'Incomplete' }],
    } }, 'Task');
    expect(store.listResults().results.map(result => result.id).sort()).toEqual(['failed', 'unknown', 'warning']);
    expect(store.countUnread()).toBe(3);
    expect(store.getResult('quiet')?.readAt).not.toBeNull();
    db.prepare('UPDATE scheduled_task_run_receipts SET metadata_json = ? WHERE run_id = ?').run('invalid JSON', 'quiet');
    expect(store.getResult('quiet')?.completionStatus).toBeUndefined();
    expect(() => store.listResults()).not.toThrow();
  });

  test('deletes one result and prevents bulk reconciliation from restoring it', () => {
    store.initializeBaseline([], 1000);
    store.upsertResult(run('deleted'), 'Task');
    expect(store.countUnread()).toBe(1);

    expect(store.deleteResult('deleted')).toBe(true);
    expect(store.isResultDeleted('deleted')).toBe(true);
    expect(store.getBaselineWatermark('task-1')).toEqual({
      lastRunAtMs: Date.parse(run('deleted').startedAt),
    });
    expect(store.listResults().results).toHaveLength(0);
    expect(store.countUnread()).toBe(0);
    expect(store.getResult('deleted')).toBeNull();

    store = new ScheduledTaskResultStore(db);
    expect(store.upsertResults([{ run: run('deleted'), taskName: 'Task' }])).toEqual([]);
    expect(store.getResult('deleted')).toBeNull();
  });
});
