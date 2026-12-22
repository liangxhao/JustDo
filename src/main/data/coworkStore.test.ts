/** Unit tests for CoworkStore product metadata. */
import { beforeEach, expect, test, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mock electron so the import of coworkStore.ts succeeds in Node
// ---------------------------------------------------------------------------
vi.mock('electron', () => ({
  app: { getAppPath: () => '/mock' },
}));

// ---------------------------------------------------------------------------
// Now import the class under test
// ---------------------------------------------------------------------------
import BetterSqlite3 from 'better-sqlite3';
import path from 'path';

import { createDefaultAgentRuntimeSettings } from '../../shared/agents/agentRuntimeSettings';
import { runtimeAgentId, runtimeAgentRowIdentity } from '../../shared/agents/runtimeAgents';
import { SESSION_SUMMARY_BATCH_LIMIT } from '../../shared/cowork/sessionDirectory';
import { createDefaultExternalAgentSettings } from '../../shared/integrations/externalAgents';
import { CoworkStore } from './coworkStore';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let db: BetterSqlite3.Database;
let store: CoworkStore;

/** Initialise a fresh in-memory database with the minimum schema. */
function setupDb(): void {
  db = new BetterSqlite3(':memory:');

  db.exec(`
    CREATE TABLE IF NOT EXISTS cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      pinned INTEGER NOT NULL DEFAULT 0,
      cwd TEXT NOT NULL,
      execution_mode TEXT NOT NULL DEFAULT 'local',
      permission_mode TEXT,
      model_ref TEXT,
      source TEXT,
      native_session_key TEXT,
      native_parent_session_id TEXT,
      forked_from_session_id TEXT REFERENCES cowork_sessions(id) ON DELETE SET NULL,
      forked_from_session_title TEXT,
      forked_from_entry_id TEXT,
      handoff_from_session_id TEXT REFERENCES cowork_sessions(id) ON DELETE SET NULL,
      handoff_from_session_title TEXT,
      handoff_request_id TEXT UNIQUE,
      active_skill_ids TEXT,
      agent_id TEXT NOT NULL DEFAULT 'main',
      group_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS cowork_config (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS cowork_session_runs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      client_turn_id TEXT NOT NULL UNIQUE,
      root_run_id TEXT,
      model_ref TEXT,
      state TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      accepted_at INTEGER,
      ended_at INTEGER,
      execution_outcome TEXT,
      execution_started_at INTEGER,
      execution_ended_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      identity TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      skill_ids TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      deleted_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  // CoworkStore only needs (db)
  store = new CoworkStore(db);
}

/** Insert a session row directly. */
function insertSession(id: string, updatedAt: number = Date.now()): void {
  const createdAt = updatedAt;
  db.prepare(
    `INSERT INTO cowork_sessions (id, title, status, pinned, cwd, execution_mode, active_skill_ids, agent_id, created_at, updated_at)
     VALUES (?, 'test', 'idle', 0, '/tmp', 'local', '[]', 'main', ?, ?)`,
  ).run(id, createdAt, updatedAt);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  setupDb();
});

test('reads a lightweight complete directory and only requested summaries without session detail reads', () => {
  for (let index = 0; index < 205; index += 1) insertSession(`session-${index}`, index);
  const workspace = 'E:\\workspace\\product';
  db.prepare('UPDATE cowork_sessions SET group_id = ?, pinned = 1, cwd = ? WHERE id = ?').run(
    'manual',
    workspace,
    'session-0',
  );
  const details = vi.spyOn(store, 'getSession').mockImplementation(() => {
    throw new Error('Navigation projections must not read full session details.');
  });

  const directory = store.listSessionDirectory();
  const page = store.readSessionSummaries(['session-0', 'session-3', 'session-3', 'missing']);

  expect(directory).toHaveLength(205);
  expect(directory[0]).toMatchObject({
    id: 'session-0',
    groupId: 'manual',
    pinned: true,
    cwd: workspace,
  });
  expect(directory[0]).not.toHaveProperty('title');
  expect(directory[0]).not.toHaveProperty('historyBinding');
  expect(page.map(session => session.id)).toEqual(['session-0', 'session-3']);
  expect(page[0]).toMatchObject({ title: 'test', groupId: 'manual', cwd: workspace });
  expect(store.readSessionSummaries([])).toEqual([]);
  expect(() =>
    store.readSessionSummaries(
      Array.from({ length: SESSION_SUMMARY_BATCH_LIMIT + 1 }, (_, index) => `session-${index}`),
    ),
  ).toThrow('At most');
  expect(store.listSessionSearchSummaries()).toHaveLength(205);
  expect(details).not.toHaveBeenCalled();
});

test('projects external origins and historical identities and hides holding sessions from every navigation read', () => {
  db.exec(`CREATE TABLE cowork_external_sessions (
    cowork_session_id TEXT PRIMARY KEY, source TEXT, status TEXT, openclaw_session_key TEXT,
    client_kind TEXT
  );
  CREATE TABLE history_session_bindings (
    session_id TEXT PRIMARY KEY, session_key TEXT, native_session_id TEXT, availability TEXT
  );`);
  insertSession('cli', 5);
  insertSession('chrome', 4);
  insertSession('historical', 3);
  insertSession('holding', 2);
  insertSession('other-agent', 1);
  db.prepare('UPDATE cowork_sessions SET source = ? WHERE id = ?').run(
    'chrome-extension',
    'chrome',
  );
  db.prepare('UPDATE cowork_sessions SET agent_id = ? WHERE id = ?').run(
    'specialist',
    'other-agent',
  );
  db.prepare(`INSERT INTO cowork_external_sessions
    (cowork_session_id, source, status, openclaw_session_key) VALUES (?, ?, ?, ?)`).run(
    'cli',
    'cli',
    'completed',
    'agent:main:cli:one',
  );
  const history = db.prepare('INSERT INTO history_session_bindings VALUES (?, ?, ?, ?)');
  history.run('historical', 'agent:main:historical', 'native-history', 'native');
  history.run('holding', 'agent:main:harness:inert-custody:one', 'native-holding', 'native');

  const directory = store.listSessionDirectory('main');
  const preparePage = vi.spyOn(db, 'prepare');
  const summaries = store.readSessionSummaries(['historical', 'holding']);

  expect(preparePage).toHaveBeenCalledTimes(1);
  preparePage.mockRestore();
  expect(directory.map(session => session.id)).toEqual(['cli', 'chrome', 'historical']);
  expect(directory[0].external).toEqual({
    origin: 'cli',
    status: 'completed',
    readOnly: true,
    sessionKey: 'agent:main:cli:one',
  });
  expect(directory[1]).toMatchObject({ source: 'chrome-extension' });
  expect(directory[2]).toMatchObject({ nativeSessionKey: 'agent:main:historical' });
  expect(store.getSession('historical')?.historyBinding).not.toHaveProperty('workspaceUnavailable');
  expect(summaries).toEqual([
    expect.objectContaining({
      id: 'historical',
      nativeSessionKey: 'agent:main:historical',
      historyBinding: {
        sessionKey: 'agent:main:historical',
        nativeSessionId: 'native-history',
        availability: 'native',
      },
    }),
  ]);
  expect(store.listSessionSearchSummaries().map(session => session.id)).not.toContain('holding');
});

test('preserves manual group metadata when a full conversation is opened', () => {
  insertSession('grouped');
  db.prepare('UPDATE cowork_sessions SET group_id = ? WHERE id = ?').run('manual', 'grouped');
  expect(store.getSession('grouped')).toMatchObject({ groupId: 'manual' });
});

test('keeps unsupported session sources out of desktop detail and navigation reads without changing rows', () => {
  const sources = [null, 'chrome-extension', 'retired-client', 'unknown-origin', ''];
  const update = db.prepare(
    'UPDATE cowork_sessions SET source = ?, native_session_key = ? WHERE id = ?',
  );
  sources.forEach((source, index) => {
    const id = `source-${index}`;
    insertSession(id, index);
    update.run(source, `agent:main:source-${index}`, id);
  });

  expect(store.getSession('source-0')).not.toHaveProperty('source');
  expect(store.getSession('source-1')).toMatchObject({ source: 'chrome-extension' });
  for (let index = 2; index < sources.length; index += 1) {
    expect(store.getSession(`source-${index}`)).toBeNull();
    expect(() => store.getSessionByNativeKey(`agent:main:source-${index}`)).toThrow(
      'Unsupported session source.',
    );
  }
  expect(() =>
    store.adoptNativeSession(
      'agent:main:source-2',
      store.getSession('source-0')!,
      'adopted',
      '/tmp',
    ),
  ).toThrow('Unsupported session source.');
  const ids = ['source-1', 'source-0'];
  expect(store.listSessionDirectory().map(entry => entry.id)).toEqual(ids);
  expect(store.listSessions().map(entry => entry.id)).toEqual(ids);
  expect(store.listSessionSearchSummaries().map(entry => entry.id)).toEqual(ids);
  expect(
    store.readSessionSummaries(sources.map((_, index) => `source-${index}`)).map(entry => entry.id),
  ).toEqual(ids);
  expect(db.prepare('SELECT source FROM cowork_sessions ORDER BY created_at').all()).toEqual(
    sources.map(source => ({ source })),
  );
});

test('sessions do not expose a local transcript cache', () => {
  const sid = 'sess-1';
  insertSession(sid);

  expect(store.getSession(sid)).not.toHaveProperty('messages');
  expect(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cowork_messages'")
      .get(),
  ).toBeUndefined();
});

test('groups Swarm and browser artifact workspaces under their parent project in recent directories', () => {
  const project = path.resolve('测试项目');
  const other = path.resolve('other-project');
  const lookalike = path.join(project, '.agent-tasks-extra', 'notes');
  const entries = [
    { cwd: project, updatedAt: 1000 },
    { cwd: other, updatedAt: 2000 },
    {
      cwd: path.join(project, '.agent-tasks', 'swarm', 'flow', 'batch', 'item', 'attempt-1'),
      updatedAt: 3000,
    },
    { cwd: path.join(project, '.agent-tasks', 'browser-artifacts'), updatedAt: 4000 },
    { cwd: lookalike, updatedAt: 5000 },
  ];
  for (const entry of entries) {
    const session = store.createSession('Workspace', entry.cwd);
    db.prepare('UPDATE cowork_sessions SET updated_at=? WHERE id=?').run(
      entry.updatedAt,
      session.id,
    );
  }

  expect(store.listRecentCwds()).toEqual([lookalike, project, other]);
});

test('persists fork provenance, follows a live source title, and keeps a snapshot after deletion', () => {
  const source = store.createSession('Original', '/tmp');
  const fork = store.createSession('Fork', '/tmp', 'local', [], 'main', 'full', undefined, {
    sessionId: source.id,
    title: source.title,
    entryId: 'entry-1',
  });

  expect(store.getSession(fork.id)?.forkSource).toEqual({
    sessionId: source.id,
    title: 'Original',
    entryId: 'entry-1',
  });

  store.updateSession(source.id, { title: 'Renamed original' });
  expect(store.getSession(fork.id)?.forkSource).toEqual({
    sessionId: source.id,
    title: 'Renamed original',
    entryId: 'entry-1',
  });

  store.deleteSession(source.id);
  expect(store.getSession(fork.id)?.forkSource).toEqual({
    title: 'Original',
    entryId: 'entry-1',
  });
});

test('finds an unsettled receipt even when the clock puts it before an older completed run', () => {
  const session = store.createSession('Workspace', '/tmp');
  const completed = store.beginSessionRun({
    sessionId: session.id,
    clientTurnId: 'completed-input',
    startedAt: 200,
  });
  store.finishSessionRun(completed.id, 'completed', 300);
  const active = store.beginSessionRun({
    sessionId: session.id,
    clientTurnId: 'active-input',
    startedAt: 100,
  });
  expect(store.getLatestSessionRun(session.id)?.id).toBe(completed.id);
  expect(store.getActiveSessionRun(session.id)?.id).toBe(active.id);
  store.finishSessionRun(active.id, 'failed', 400);
  expect(store.getActiveSessionRun(session.id)).toBeUndefined();
});

test('copies terminal run metadata with stable transcript run ids', () => {
  const source = store.createSession('Source', '/tmp');
  const target = store.createSession('Target', '/tmp');
  const completed = store.beginSessionRun({
    sessionId: source.id,
    clientTurnId: 'justdo-1700000000000-source',
    startedAt: 1_700_000_000_000,
    modelRef: 'provider/model',
  });
  store.bindSessionRunRootRun(completed.id, 'gateway-run-1');
  store.finishSessionRun(completed.id, 'completed', 1_700_000_002_000);
  const waitTiming = { startedAt: 1_700_000_000_100, endedAt: 1_700_000_001_600 };
  store.recordSessionRunExecutionResult(source.id, 'gateway-run-1', undefined, waitTiming);
  expect(store.getSessionRun(completed.id)?.executionTiming).toEqual(waitTiming);

  store.recordSessionRunExecutionResult(source.id, 'gateway-run-1', 'failed');
  store.recordSessionRunExecutionResult(source.id, 'gateway-run-1', undefined, waitTiming);
  expect(store.getSessionRun(completed.id)).toMatchObject({ state: 'completed', executionOutcome: 'failed' });
  expect(store.getSessionRun(completed.id)?.executionTiming).toBeUndefined();

  const executionTiming = { startedAt: 1_700_000_000_100, endedAt: 1_700_000_001_800 };
  store.recordSessionRunExecutionResult(source.id, 'gateway-run-1', 'failed', executionTiming);
  expect(store.bindSessionRunRootRun(completed.id, 'gateway-run-1')).toMatchObject({
    executionOutcome: 'failed', executionTiming,
  });

  expect(store.copyTerminalSessionRuns(source.id, target.id)).toBe(1);
  expect(store.getSessionRuns(target.id)).toEqual([
    expect.objectContaining({
      sessionId: target.id,
      rootRunId: 'gateway-run-1',
      modelRef: 'provider/model',
      state: 'completed',
      startedAt: 1_700_000_000_000,
      endedAt: 1_700_000_002_000,
      executionOutcome: 'failed',
      executionTiming,
    }),
  ]);
  expect(store.getSessionRuns(target.id)[0]?.clientTurnId).not.toBe('justdo-1700000000000-source');
  const rebound = store.bindSessionRunRootRun(completed.id, 'different-run');
  expect(rebound?.executionOutcome).toBeUndefined();
  expect(rebound?.executionTiming).toBeUndefined();
});

test('copies branch timing only through the exact native cut run', () => {
  const source = store.createSession('Source', '/tmp');
  const target = store.createSession('Branch', '/tmp');
  for (const [index, state] of ['completed', 'completed', 'failed'].entries()) {
    const timing = store.beginSessionRun({
      sessionId: source.id,
      clientTurnId: `input-${index}`,
      startedAt: 100 + index,
    });
    store.bindSessionRunRootRun(timing.id, `native-${index}`);
    store.finishSessionRun(timing.id, state as 'completed' | 'failed', 200 + index);
  }
  expect(
    store.copyTerminalSessionRuns(source.id, target.id, new Set(['native-0', 'native-1'])),
  ).toBe(2);
  expect(store.getSessionRuns(target.id).map(run => run.rootRunId)).toEqual([
    'native-0',
    'native-1',
  ]);
  expect(store.getLatestSessionRun(target.id)?.state).toBe('completed');
});

test('does not guess a timing cutoff when the native run is absent from product receipts', () => {
  const source = store.createSession('Source', '/tmp');
  const target = store.createSession('Branch', '/tmp');
  const timing = store.beginSessionRun({
    sessionId: source.id,
    clientTurnId: 'input',
    startedAt: 1,
  });
  store.finishSessionRun(timing.id, 'completed', 2);
  expect(store.copyTerminalSessionRuns(source.id, target.id, new Set(['unknown']))).toBe(0);
  expect(store.getSessionRuns(target.id)).toEqual([]);
});

test('does not copy later run timing when start times tie and receipt UUID order differs', () => {
  const source = store.createSession('Source', '/tmp');
  const target = store.createSession('Branch', '/tmp');
  const first = store.beginSessionRun({
    sessionId: source.id,
    clientTurnId: 'first',
    startedAt: 1,
  });
  store.bindSessionRunRootRun(first.id, 'cut-run');
  store.finishSessionRun(first.id, 'completed', 2);
  const later = store.beginSessionRun({
    sessionId: source.id,
    clientTurnId: 'later',
    startedAt: 1,
  });
  store.bindSessionRunRootRun(later.id, 'later-run');
  store.finishSessionRun(later.id, 'failed', 3);
  db.prepare('UPDATE cowork_session_runs SET id = ? WHERE id = ?').run('z-cut', first.id);
  db.prepare('UPDATE cowork_session_runs SET id = ? WHERE id = ?').run('a-later', later.id);

  expect(store.copyTerminalSessionRuns(source.id, target.id, new Set(['cut-run']))).toBe(1);
  expect(store.getSessionRuns(target.id).map(run => run.rootRunId)).toEqual(['cut-run']);
});

test('filters receipts abandoned by native rewind even when their timing precedes the cut', () => {
  const source = store.createSession('Source', '/tmp');
  const target = store.createSession('Copy', '/tmp');
  for (const [index, root] of ['kept', 'abandoned', 'cut'].entries()) {
    const timing = store.beginSessionRun({
      sessionId: source.id,
      clientTurnId: root,
      startedAt: index,
    });
    store.bindSessionRunRootRun(timing.id, root);
    store.finishSessionRun(timing.id, 'completed', index + 1);
  }
  expect(store.copyTerminalSessionRuns(source.id, target.id, new Set(['kept', 'cut']))).toBe(2);
  expect(store.getSessionRuns(target.id).map(run => run.rootRunId)).toEqual(['kept', 'cut']);
});

test('persists unfinished branch fences across store instances and list refreshes, then clears on deletion', () => {
  const target = store.createSession('Unconfirmed copy', '/tmp');
  store.markSessionBranchPending(target.id);
  const reopened = new CoworkStore(db);
  expect(reopened.getSession(target.id)?.branchCreationPending).toBe(true);
  expect(reopened.listSessions().find(item => item.id === target.id)?.branchCreationPending).toBe(
    true,
  );
  reopened.clearSessionBranchPending(target.id);
  expect(store.getSession(target.id)?.branchCreationPending).toBeUndefined();
  store.markSessionBranchPending(target.id);
  store.deleteSession(target.id);
  expect(reopened.isSessionBranchPending(target.id)).toBe(false);
  const batch = store.createSession('Batch', '/tmp');
  store.markSessionBranchPending(batch.id);
  store.deleteSessions([batch.id]);
  expect(reopened.isSessionBranchPending(batch.id)).toBe(false);
  store.markSessionBranchPending('missing');
  expect(reopened.isSessionBranchPending('missing')).toBe(false);
});

test.each([false, true])(
  'rolls back product deletion if branch-fence cleanup fails (batch: %s)',
  batch => {
    const target = store.createSession('Unfinished', '/tmp');
    store.markSessionBranchPending(target.id);
    db.exec(`CREATE TRIGGER prevent_branch_fence_removal BEFORE DELETE ON cowork_config
    WHEN OLD.key LIKE 'sessionBranchPending:%' BEGIN SELECT RAISE(ABORT, 'cleanup failed'); END;`);
    expect(() =>
      batch ? store.deleteSessions([target.id]) : store.deleteSession(target.id),
    ).toThrow('cleanup failed');
    const reopened = new CoworkStore(db);
    expect(reopened.getSession(target.id)?.branchCreationPending).toBe(true);
  },
);

test('persists recent conversation activity across store instances and list reads', () => {
  insertSession('history', 1_700_000_000_000);
  insertSession('other', 1_700_100_000_000);
  const activityTime = 1_700_200_000_000;

  store.recordSessionActivity('history', activityTime);

  const reloaded = new CoworkStore(db);
  expect(reloaded.getSession('history')).toMatchObject({
    createdAt: 1_700_000_000_000,
    updatedAt: activityTime,
  });
  expect(reloaded.listSessions().map(session => session.id)).toEqual(['history', 'other']);
  expect(reloaded.getSession('other')?.updatedAt).toBe(1_700_100_000_000);
});

test('ignores older or invalid activity and never recreates a deleted session', () => {
  const activityTime = 1_700_200_000_000;
  insertSession('history', activityTime);

  for (const timestamp of [activityTime - 1, activityTime, NaN, Infinity, -1]) {
    store.recordSessionActivity('history', timestamp);
  }
  store.recordSessionActivity('deleted', activityTime);

  expect(store.getSession('history')?.updatedAt).toBe(activityTime);
  expect(store.listSessions().map(session => session.id)).toEqual(['history']);
});

test('session metadata updates do not change recent activity time', () => {
  const sid = 'sess-metadata';
  const activityTime = 1_700_000_000_000;
  insertSession(sid, activityTime);

  store.updateSession(sid, {
    title: 'renamed',
    status: 'running',
    cwd: '/other',
    executionMode: 'sandbox',
    permissionMode: 'ask',
    modelRef: 'provider/model',
  });

  const session = store.getSession(sid);
  expect(session).toMatchObject({
    title: 'renamed',
    status: 'running',
    cwd: '/other',
    executionMode: 'sandbox',
    permissionMode: 'ask',
    modelRef: 'provider/model',
    updatedAt: activityTime,
  });
});

test('persists terminal goal execution snapshots and removes them with the session', () => {
  const sid = 'sess-goal-execution';
  insertSession(sid);
  store.setGoalExecutionSnapshot({
    sessionId: sid,
    goalId: 'goal-1',
    phase: 'awaiting_confirmation',
    continuationCount: 2,
    updatedAt: 123,
  });

  expect(store.getGoalExecutionSnapshot(sid)).toMatchObject({
    goalId: 'goal-1',
    phase: 'awaiting_confirmation',
  });

  store.deleteSession(sid);
  expect(store.getGoalExecutionSnapshot(sid)).toBeNull();
});

test('resetting stale running sessions does not change recent activity time', () => {
  const sid = 'sess-running';
  const activityTime = 1_700_000_000_000;
  insertSession(sid, activityTime);
  db.prepare("UPDATE cowork_sessions SET status = 'running' WHERE id = ?").run(sid);

  expect(store.resetRunningSessions()).toBe(1);
  expect(store.getSession(sid)).toMatchObject({ status: 'idle', updatedAt: activityTime });
});

test('persists versioned Agent runtime settings and recovers from corrupt data', () => {
  const defaults = createDefaultAgentRuntimeSettings();
  expect(store.getAgentRuntimeSettings()).toEqual(defaults);

  const configured = {
    ...defaults,
    subagents: {
      ...defaults.subagents,
      delegationMode: 'prefer' as const,
      maxConcurrent: 6,
      runTimeoutSeconds: 1800,
      maxSpawnDepth: 2,
    },
  };
  store.setAgentRuntimeSettings(configured);
  expect(store.getAgentRuntimeSettings()).toEqual(configured);

  db.prepare("UPDATE cowork_config SET value = 'not-json' WHERE key = ?").run(
    'agentRuntimeSettings:v1',
  );
  expect(store.getAgentRuntimeSettings()).toEqual(defaults);
});

test('persists versioned external Agent settings and recovers from corrupt data', () => {
  const defaults = createDefaultExternalAgentSettings();
  expect(store.getExternalAgentSettings()).toEqual(defaults);

  const configured = {
    ...defaults,
    permissionMode: 'read-only' as const,
    agents: {
      ...defaults.agents,
      codex: { ...defaults.agents.codex, enabled: false },
      claude: { enabled: true },
    },
  };
  store.setExternalAgentSettings(configured);
  expect(store.getExternalAgentSettings()).toEqual(configured);

  db.prepare("UPDATE cowork_config SET value = 'not-json' WHERE key = ?").run(
    'externalAgentSettings:v1',
  );
  expect(store.getExternalAgentSettings()).toEqual(defaults);
});

test('renames current provider refs across agents, sessions, and runtime settings', () => {
  const now = Date.now();
  db.prepare(
    `INSERT INTO agents
      (id, name, model, created_at, updated_at)
     VALUES ('main', 'Main', 'acmeproxy/model-a', ?, ?)`,
  ).run(now, now);
  insertSession('session-rename', now);
  db.prepare('UPDATE cowork_sessions SET model_ref = ? WHERE id = ?').run(
    'AcmeProxy/model-b',
    'session-rename',
  );
  const runtimeSettings = createDefaultAgentRuntimeSettings();
  runtimeSettings.subagents.model = 'acmeproxy/model-c';
  store.setAgentRuntimeSettings(runtimeSettings);

  expect(store.renameCurrentModelProviderRefs({ acmeproxy: 'newproxy' })).toEqual({
    agents: 1,
    sessions: 1,
    runtimeSettings: 1,
  });
  expect(store.getAgent('main')?.model).toBe('newproxy/model-a');
  expect(store.getSessionModelRef('session-rename')).toBe('newproxy/model-b');
  expect(store.getSession('session-rename')?.modelRef).toBe('newproxy/model-b');
  expect(store.getAgentRuntimeSettings().subagents.model).toBe('newproxy/model-c');
});

test('renames an OpenClaw preference atomically without changing external model IDs or fixed bindings', () => {
  const profile = { id: 'review', name: 'Review', description: '', icon: '', model: 'acmeproxy/stale',
    enabled: true, isDefault: false };
  store.saveAgentProfile({ ...profile, executionRevision: 0, executionSelection: {
    runtimeId: 'openclaw', model: { kind: 'provider', ref: 'acmeproxy/selected' } } });
  store.saveAgentProfile({ ...profile, id: 'external', executionRevision: 0, executionSelection: {
    runtimeId: 'acp-codex', model: { kind: 'native', id: 'acmeproxy/native/model' } } });
  const nativeSession = store.createSession('External', '/tmp', 'local', [], 'external', 'full');
  const binding = store.executionSelections.getSessionBinding(nativeSession.id);
  const external = store.executionSelections.getPreference('external');

  expect(store.renameCurrentModelProviderRefs({ acmeproxy: 'newproxy' }).agents).toBe(2);
  expect(store.getAgent('review')).toMatchObject({ model: 'newproxy/selected', executionRevision: 2,
    executionSelection: { runtimeId: 'openclaw', model: { kind: 'provider', ref: 'newproxy/selected' } } });
  expect(store.executionSelections.getPreference('external')).toEqual(external);
  expect(store.executionSelections.getSessionBinding(nativeSession.id)).toEqual(binding);
  expect(store.renameCurrentModelProviderRefs({ acmeproxy: 'newproxy' }).agents).toBe(0);
  expect(store.getAgent('review')?.executionRevision).toBe(2);

  vi.spyOn(store.executionSelections, 'savePreference').mockImplementationOnce(() => {
    throw new Error('agentExecutionRevisionConflict');
  });
  expect(() => store.renameCurrentModelProviderRefs({ newproxy: 'later' }))
    .toThrow('agentExecutionRevisionConflict');
  expect(store.getAgent('review')?.model).toBe('newproxy/selected');
  expect(store.getAgent('external')?.model).toBe('newproxy/stale');
});

test('agent profiles keep exactly one default and preserve inherited models and role files', () => {
  const base = {
    name: 'Research',
    description: '',
    icon: '',
    model: '',
    enabled: true,
    isDefault: true,
  };
  store.saveAgentProfile({ ...base, id: 'research' });
  store.updateAgent('research', { systemPrompt: 'legacy rules' });
  store.saveAgentProfile({ ...base, id: 'review' });
  expect(
    store
      .listAgents()
      .filter(agent => agent.isDefault)
      .map(agent => agent.id),
  ).toEqual(['review']);
  expect(store.getAgent('research')).toMatchObject({
    model: '',
    systemPrompt: 'legacy rules',
    isDefault: false,
  });
  store.saveAgentProfile({ ...base, id: 'research', enabled: false, isDefault: false });
  expect(store.getAgent('research')?.enabled).toBe(false);
});

test('deleting an assistant retains identity and sessions but prevents reactivation', () => {
  const profile = {
    id: 'review',
    name: 'Reviewer',
    description: 'Review code',
    icon: '',
    model: '',
    enabled: true,
    isDefault: false,
  };
  store.saveAgentProfile(profile);
  const session = store.createSession('Review history', '/tmp', 'local', [], 'review');
  store.deleteAgent('review');
  expect(store.getAgent('review')).toMatchObject({
    name: 'Reviewer',
    enabled: false,
    deletedAt: expect.any(Number),
  });
  expect(store.getSession(session.id)?.agentId).toBe('review');
  expect(store.listAgents().find(agent => agent.id === 'review')?.name).toBe('Reviewer');
  expect(() => store.saveAgentProfile(profile)).toThrow('agentUnavailable');
  expect(() => store.updateAgent('review', { enabled: true })).toThrow('agentUnavailable');
  expect(() => store.deleteAgent('review')).not.toThrow();
});

test('assistant deletion refuses a running local session and main', () => {
  const profile = {
    id: 'review',
    name: 'Reviewer',
    description: '',
    icon: '',
    model: '',
    enabled: true,
    isDefault: false,
  };
  store.saveAgentProfile(profile);
  store.saveAgentProfile({ ...profile, id: 'main', isDefault: true });
  const session = store.createSession('Running', '/tmp', 'local', [], 'review');
  store.updateSession(session.id, { status: 'running' });
  expect(() => store.deleteAgent('review')).toThrow('agentBusy');
  expect(() => store.deleteAgent('main')).toThrow('agentMainRequired');
  expect(store.getAgent('review')?.enabled).toBe(true);
});

test('assistant switching is opt-in and persists without changing existing session ownership', () => {
  expect(store.getConfig().allowMainAgentSwitch).toBe(false);
  store.setConfig({ allowMainAgentSwitch: true });
  expect(store.getConfig().allowMainAgentSwitch).toBe(true);
  const chat = store.createSession('Research', 'C:/project', 'local', [], 'research');
  store.setConfig({ allowMainAgentSwitch: false });
  expect(store.getConfig().allowMainAgentSwitch).toBe(false);
  expect(store.getSession(chat.id)?.agentId).toBe('research');
});

test('saves typed execution preferences with the profile and preserves them for older clients', () => {
  const profile = { id: 'review', name: 'Review', description: '', icon: '', model: '',
    enabled: true, isDefault: false };
  const selection = { runtimeId: 'acp-claude', model: { kind: 'native' as const, id: 'Vendor/Model' } };
  store.saveAgentProfile(profile);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('agent_execution_preferences', 'session_execution_bindings')").all())
    .toEqual([]);
  const saved = store.saveAgentProfile({ ...profile, executionSelection: selection, executionRevision: 0 });

  expect(saved).toMatchObject({ executionSelection: selection, executionRevision: 1 });
  expect(store.listAgents()).toContainEqual(saved);
  expect(new CoworkStore(db).saveAgentProfile({ ...profile, name: 'Renamed' }))
    .toMatchObject({ name: 'Renamed', executionSelection: selection, executionRevision: 1 });
  expect(() => store.saveAgentProfile({ ...profile, name: 'Stale', executionSelection: selection,
    executionRevision: 0 })).toThrow('agentExecutionRevisionConflict');
  expect(store.getAgent('review')?.name).toBe('Renamed');
});

test('rolls back a new profile when its execution selection cannot be saved', () => {
  expect(() => store.saveAgentProfile({ id: 'review', name: 'Review', description: '', icon: '',
    model: '', enabled: true, isDefault: false, executionRevision: 1,
    executionSelection: { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } } }))
    .toThrow('agentExecutionRevisionConflict');
  expect(store.getAgent('review')).toBeNull();
  expect(store.executionSelections.getPreference('review')).toBeNull();
});

test('keeps explicit OpenClaw models consistent and rejects an older client conflict atomically', () => {
  const profile = { id: 'review', name: 'Review', description: '', icon: '', model: 'provider/stale',
    enabled: true, isDefault: false };
  const selection = { runtimeId: 'openclaw', model: { kind: 'provider' as const, ref: 'provider/selected' } };
  const saved = store.saveAgentProfile({ ...profile, executionSelection: selection, executionRevision: 0 });
  expect(saved).toMatchObject({ model: 'provider/selected', executionSelection: selection, executionRevision: 1 });
  expect(db.prepare('SELECT model FROM agents WHERE id = ?').get('review')).toEqual({ model: 'provider/selected' });
  expect(() => store.saveAgentProfile({ ...profile, name: 'Conflicting rename', isDefault: true }))
    .toThrow('agentExecutionRevisionRequired');
  expect(store.getAgent('review')).toEqual(saved);
  expect(store.saveAgentProfile({ ...profile, model: saved.model, name: 'Renamed' }))
    .toMatchObject({ name: 'Renamed', executionRevision: 1, executionSelection: selection });
  const inherited = store.saveAgentProfile({ ...profile, executionRevision: 1,
    executionSelection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' } } });
  expect(inherited).toMatchObject({ model: '', executionRevision: 2 });
  expect(() => store.saveAgentProfile({ ...profile, executionRevision: 1, executionSelection: selection }))
    .toThrow('agentExecutionRevisionConflict');
  expect(store.getAgent('review')).toEqual(inherited);
});

test('preserves legacy and external model fields while main inherits the global OpenClaw model', () => {
  const profile = { id: 'review', name: 'Review', description: '', icon: '', model: 'provider/legacy',
    enabled: true, isDefault: false };
  store.saveAgentProfile(profile);
  expect(store.saveAgentProfile({ ...profile, model: 'provider/changed' })).toMatchObject({ model: 'provider/changed' });
  expect(store.executionSelections.getPreference('review')).toBeNull();
  const external = { runtimeId: 'acp-codex', model: { kind: 'native' as const, id: 'native/model' } };
  store.saveAgentProfile({ ...profile, executionSelection: external, executionRevision: 0 });
  expect(store.saveAgentProfile({ ...profile, model: 'provider/later' }))
    .toMatchObject({ model: 'provider/later', executionSelection: external, executionRevision: 1 });
  const main = store.saveAgentProfile({ ...profile, id: 'main' });
  expect(() => store.saveAgentProfile({ ...main, executionRevision: 0, executionSelection: {
    runtimeId: 'openclaw', model: { kind: 'provider', ref: 'provider/forbidden' } } }))
    .toThrow('agentExecutionModelInvalid');
  expect(store.getAgent('main')).toEqual(main);
  expect(store.saveAgentProfile({ ...main, executionRevision: 0, executionSelection: {
    runtimeId: 'openclaw', model: { kind: 'runtime-default' } } }))
    .toMatchObject({ model: '', executionRevision: 1 });
});

test('projected execution preferences do not invalidate disable and rollback profile writes', () => {
  const original = store.saveAgentProfile({ id: 'review', name: 'Review', description: '', icon: '',
    model: '', enabled: true, isDefault: false, executionRevision: 0,
    executionSelection: { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } } });

  const disabled = store.saveAgentProfile({ ...original, enabled: false });
  const restored = store.saveAgentProfile(original);

  expect(disabled.executionRevision).toBe(original.executionRevision);
  expect(restored).toMatchObject({ enabled: true, executionSelection: original.executionSelection,
    executionRevision: original.executionRevision });
});

test('freezes external defaults only for genuinely new product conversations', () => {
  const profile = { id: 'review', name: 'Review', description: '', icon: '', model: '',
    enabled: true, isDefault: false };
  store.saveAgentProfile(profile);
  const old = store.createSession('Existing', '/tmp', 'local', [], 'review');
  store.saveAgentProfile({ ...profile, executionRevision: 0,
    executionSelection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'Vendor/Model' } } });

  const created = store.createSession('New', '/tmp', 'local', [], 'review');
  const bound = store.executionSelections.getSessionBinding(created.id);
  store.saveAgentProfile({ ...profile, executionRevision: 1,
    executionSelection: { runtimeId: 'acp-codex', model: { kind: 'runtime-default' } } });

  expect(store.executionSelections.getSessionBinding(old.id)).toBeNull();
  expect(bound).toMatchObject({ sessionId: created.id, agentId: 'review',
    expectedSessionKey: `agent:review:justdo:${created.id}`, sourceRevision: 1,
    origin: 'assistant-default', state: 'preparing',
    selection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'Vendor/Model' } } });
  expect(store.executionSelections.getSessionBinding(created.id)).toEqual(bound);
});

test('native adoption, forks and external-owner creation do not capture current role defaults', () => {
  store.saveAgentProfile({ id: 'review', name: 'Review', description: '', icon: '', model: '',
    enabled: true, isDefault: false });
  const source = store.createSession('Existing', '/tmp', 'local', [], 'review');
  store.saveAgentProfile({ id: 'review', name: 'Review', description: '', icon: '', model: '',
    enabled: true, isDefault: false, executionRevision: 0,
    executionSelection: { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } } });

  const adopted = store.adoptNativeSession('agent:review:subagent:native-child', source, 'Child', '/child');
  const forked = store.createSession('Fork', '/tmp', 'local', [], 'review', 'full', undefined,
    { sessionId: source.id, title: source.title, entryId: 'entry-1' });
  const external = store.createSession('External', '/tmp', 'local', [], 'review', 'full',
    undefined, undefined, undefined, undefined, { captureExecutionDefault: false });

  expect(store.executionSelections.getSessionBinding(adopted.id)).toBeNull();
  expect(store.executionSelections.getSessionBinding(forked.id)).toBeNull();
  expect(store.executionSelections.getSessionBinding(external.id)).toBeNull();
});

test('rolls back new conversation creation when its saved default preference is corrupt', () => {
  store.saveAgentProfile({ id: 'review', name: 'Review', description: '', icon: '', model: '',
    enabled: true, isDefault: false, executionRevision: 0,
    executionSelection: { runtimeId: 'acp-claude', model: { kind: 'runtime-default' } } });
  db.exec("UPDATE agent_execution_preferences SET selection_json='{}'");

  expect(() => store.createSession('Rejected', '/tmp', 'local', [], 'review')).toThrow();
  expect(db.prepare('SELECT COUNT(*) AS count FROM cowork_sessions').get()).toEqual({ count: 0 });
});

test('retains native worktree identity and its own permissions across metadata reloads', () => {
  const parent = store.createSession('Parent', '/source', 'local', [], 'main', 'full');
  const key = 'agent:main:subagent:child';
  const child = store.adoptNativeSession(key, parent, 'Child', '/worktree', 'ask');
  const reloaded = new CoworkStore(db);

  expect(reloaded.getSessionByNativeKey(key)).toMatchObject({
    id: child.id,
    cwd: '/worktree',
    permissionMode: 'ask',
    nativeSessionKey: key,
    nativeParentSessionId: parent.id,
  });
  expect(reloaded.listSessions().find(summary => summary.id === child.id)).toMatchObject({
    nativeSessionKey: key,
  });
  expect(reloaded.adoptNativeSession(key, parent, 'Duplicate', '/other', 'full').id).toBe(child.id);
  expect(reloaded.listSessions()).toHaveLength(2);
});

test('excludes existing child bindings from desktop lists and keeps them addressable internally', () => {
  const parent = store.createSession('Parent', '/project', 'local', [], 'main', 'ask');
  const childKey = 'agent:main:dashboard:child';
  const child = store.adoptNativeSession(childKey, parent, 'Child', '/project', 'ask');
  const reloaded = new CoworkStore(db);
  const desktop = { excludeNativeChildren: true };
  const ids = [parent.id, child.id];

  expect(reloaded.listSessionDirectory('main', desktop).map(entry => entry.id)).toEqual([parent.id]);
  expect(reloaded.listSessions('main', desktop).map(entry => entry.id)).toEqual([parent.id]);
  expect(reloaded.readSessionSummaries(ids, desktop).map(entry => entry.id)).toEqual([parent.id]);
  expect(reloaded.listSessionSearchSummaries().map(entry => entry.id)).toEqual([parent.id]);
  expect(reloaded.listSessionDirectory().map(entry => entry.id)).toEqual(expect.arrayContaining(ids));
  expect(reloaded.getSessionByNativeKey(childKey)).toMatchObject({
    id: child.id,
    nativeParentSessionId: parent.id,
  });
  expect(reloaded.listNativeChildBindings(parent.id)).toEqual([{ id: child.id, sessionKey: childKey }]);
});

test('projects collaboration peer visibility from existing tables without loading Agent Team', () => {
  insertSession('source', 3);
  insertSession('peer', 2);
  insertSession('independent', 1);
  db.exec("UPDATE cowork_sessions SET agent_id = 'reviewer' WHERE id IN ('peer', 'independent')");

  expect(store.listSessionDirectory('reviewer').map(entry => entry.hiddenFromSessionList))
    .toEqual([undefined, undefined]);

  db.exec(`
    CREATE TABLE collaboration_rooms (id TEXT PRIMARY KEY, anchor_session_id TEXT);
    CREATE TABLE collaboration_members (room_id TEXT, session_id TEXT UNIQUE);
    INSERT INTO collaboration_rooms VALUES ('room', 'source');
    INSERT INTO collaboration_members VALUES ('room', 'source'), ('room', 'peer');
  `);

  const directory = store.listSessionDirectory();
  expect(directory.map(entry => entry.id)).toEqual(['source', 'peer', 'independent']);
  expect(directory.filter(entry => entry.hiddenFromSessionList).map(entry => entry.id))
    .toEqual(['peer']);
  expect(store.getSession('peer')?.id).toBe('peer');
});

test('keeps the prepared Chrome draft out of desktop lists and search until it is published', () => {
  insertSession('chrome-draft', 2);
  insertSession('desktop', 1);
  db.prepare("UPDATE cowork_sessions SET source = 'chrome-extension' WHERE id = ?").run('chrome-draft');
  expect(store.markSessionPendingFirstSend('chrome-draft')).toBe(true);
  store.beginSessionRun({ sessionId: 'chrome-draft', clientTurnId: 'turn-1', startedAt: 3 });
  const reloaded = new CoworkStore(db);
  const desktop = { excludePendingFirstSend: true };
  const ids = ['chrome-draft', 'desktop'];

  expect(reloaded.getSession('chrome-draft')).toMatchObject({ source: 'chrome-extension' });
  expect(reloaded.listSessions().map(row => row.id)).toEqual(ids);
  expect(reloaded.listSessions('main', desktop).map(row => row.id)).toEqual(['desktop']);
  expect(reloaded.listSessionDirectory('main', desktop).map(row => row.id)).toEqual(['desktop']);
  expect(reloaded.readSessionSummaries(ids, desktop).map(row => row.id)).toEqual(['desktop']);
  expect(reloaded.listSessionSearchSummaries().map(row => row.id)).toEqual(['desktop']);

  expect(reloaded.clearSessionPendingFirstSend('chrome-draft')).toBe(true);
  expect(reloaded.listSessionDirectory('main', desktop).map(row => row.id)).toEqual(ids);
  expect(reloaded.listSessionSearchSummaries().map(row => row.id)).toEqual(ids);
});

test('hides the worktree checkbox by default and persists only its visibility preference', () => {
  expect(store.getConfig().showWorktreeCheckbox).toBe(false);
  store.setConfig({ showWorktreeCheckbox: true });
  const reloaded = new CoworkStore(db);
  expect(reloaded.getConfig().showWorktreeCheckbox).toBe(true);
  reloaded.setConfig({ showWorktreeCheckbox: false });
  expect(store.getConfig().showWorktreeCheckbox).toBe(false);
});

test('rejects pending-input native adoption and omits reserved rows from user conversations', () => {
  const parent = store.createSession('Parent', '/source', 'local');
  const key = 'agent:main:harness:inert-custody:room:1';
  expect(() => store.adoptNativeSession(key, parent, 'Pending', '/source')).toThrow(
    'coworkReservedSession',
  );
  expect(() => store.bindNativeSession(parent.id, key, null)).toThrow('coworkReservedSession');
  expect(store.listSessions()).toHaveLength(1);
  db.prepare('UPDATE cowork_sessions SET native_session_key = ? WHERE id = ?').run(key, parent.id);
  expect(store.listSessions()).toEqual([]);
  expect(store.listSessions('main')).toEqual([]);
});

test('creates a product conversation with the Main-reserved preview identity atomically', () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const created = store.createSession(
    'Adopted canvas',
    '/tmp',
    'local',
    [],
    'main',
    'auto',
    undefined,
    undefined,
    undefined,
    id,
  );
  expect(created.id).toBe(id);
  expect(store.getSession(id)?.title).toBe('Adopted canvas');
  expect(() =>
    store.createSession(
      'Duplicate',
      '/tmp',
      'local',
      [],
      'main',
      'auto',
      undefined,
      undefined,
      undefined,
      id,
    ),
  ).toThrow();
  expect(store.getSession(id)?.title).toBe('Adopted canvas');
  expect(() =>
    store.createSession(
      'Invalid',
      '/tmp',
      'local',
      [],
      'main',
      'auto',
      undefined,
      undefined,
      undefined,
      '../other',
    ),
  ).toThrow('Invalid reserved session identity');
});

test('creates a fresh member from a fixed selection instead of the latest assistant default', () => {
  store.saveAgentProfile({ id: 'main', name: 'Main', description: '', model: '', icon: '',
    enabled: true, isDefault: true });
  const choice = { runtimeId: 'acp-claude', model: { kind: 'native' as const, id: 'Vendor/Original' } };
  const member = store.createSessionWithExecution({ title: 'Member', cwd: '/tmp', agentId: 'main',
    execution: { selection: choice, sourceRevision: 7, origin: 'assistant-default' } });
  expect(store.executionSelections.getSessionBinding(member.id)).toMatchObject({
    selection: choice, sourceRevision: 7, agentId: 'main',
  });
  expect(member.modelRef).toBe('acp-claude/Vendor/Original');
  const before = store.listSessions().length;
  expect(() => store.createSessionWithExecution({ title: 'Invalid', cwd: '/tmp', agentId: 'main',
    execution: { selection: { runtimeId: 'openclaw', model: { kind: 'native', id: 'invalid' } },
      sourceRevision: 7, origin: 'assistant-default' } })).toThrow();
  expect(store.listSessions()).toHaveLength(before);
});

test('keeps optional execution tables out of builtin member creation and recovers from outer transaction rollback', () => {
  store.saveAgentProfile({ id: 'main', name: 'Main', description: '', model: '', icon: '',
    enabled: true, isDefault: true });
  const intent = { title: 'Member', cwd: '/tmp', agentId: 'main', execution: {
    selection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' as const } },
    sourceRevision: null, origin: 'assistant-default' as const,
  } };
  const optionalTables = db.prepare("SELECT name FROM sqlite_master WHERE name IN ('agent_execution_preferences', 'session_execution_bindings')");
  const builtin = store.createSessionWithExecution(intent);
  expect(optionalTables.all()).toEqual([]);

  const external = { ...intent, execution: { ...intent.execution,
    selection: { ...intent.execution.selection, runtimeId: 'acp-claude' },
  } };
  expect(() => db.transaction(() => {
    store.createSessionWithExecution(external);
    throw new Error('Abort member creation');
  })()).toThrow('Abort member creation');

  expect(optionalTables.all()).toEqual([]);
  expect(store.getSessionExecutionBinding(builtin.id)).toBeNull();
  const member = store.createSessionWithExecution(external);
  expect(store.getSessionExecutionBinding(member.id)?.selection).toEqual(external.execution.selection);
});

test('atomically retains a plugin policy requirement and its resolved default model', () => {
  store.saveAgentProfile({ id: 'main', name: 'Main', description: '', model: '', icon: '',
    enabled: true, isDefault: true });
  const input = { title: 'Owned member', cwd: '/tmp', agentId: 'main', requirePolicyOwner: true,
    execution: { selection: { runtimeId: 'acp-claude', model: { kind: 'runtime-default' as const } },
      sourceRevision: null, origin: 'assistant-default' as const, preparedModelRef: 'acp-claude/Vendor/Model' } };
  const before = store.listSessions().length;
  expect(() => store.createSessionWithExecution(input)).toThrow('agentExecutionSelectionInvalid');
  expect(() => store.createSessionWithExecution({ ...input, requirePolicyOwner: false }))
    .toThrow('agentExecutionSelectionInvalid');
  expect(() => store.createSessionWithExecution({
    ...input, execution: { ...input.execution, preparedModelRef: 'acp-codex/Vendor/Model' },
  }, 'fixture-policy')).toThrow('agentExecutionBindingConflict');
  expect(store.listSessions()).toHaveLength(before);
  const member = store.createSessionWithExecution(input, 'fixture-policy');
  expect(new CoworkStore(db).getSessionExecutionBinding(member.id)).toMatchObject({
    requiredPolicyOwnerId: 'fixture-policy', state: 'preparing', nativeBinding: null, revision: 1,
    selection: input.execution.selection, preparedModelRef: input.execution.preparedModelRef,
  });
});

test('backs runtime members with protected rows while keeping profile and runtime discovery separate and read-only', () => {
  db.pragma('foreign_keys = ON');
  const settings = createDefaultExternalAgentSettings();
  settings.agents.codex.enabled = true;
  settings.agents.opencode.enabled = true;
  store.setExternalAgentSettings(settings);
  const id = runtimeAgentId('codex');
  expect(store.listAgents()).toEqual([]);
  expect(store.listRuntimeAgents().map(agent => agent.runtimeTargetId)).toEqual(['codex', 'opencode']);
  expect(db.prepare('SELECT identity FROM agents WHERE id = ?').get(id)).toEqual({ identity: runtimeAgentRowIdentity('codex') });
  expect(store.getAgent(id)).toMatchObject({ id, enabled: true, executionRevision: 1,
    executionSelection: { runtimeId: 'acp-codex', model: { kind: 'runtime-default' } } });
  const before = db.prepare('SELECT total_changes() AS count').get();
  store.listRuntimeAgents(); store.getAgent(id); store.listAgents();
  expect(db.prepare('SELECT total_changes() AS count').get()).toEqual(before);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'agent_execution_preferences'").get()).toBeUndefined();
  const session = store.createSessionWithExecution({ title: 'Runtime member', cwd: '/tmp', agentId: id,
    execution: { selection: { runtimeId: 'acp-codex', model: { kind: 'native', id: 'gpt-5.4' } },
      sourceRevision: 1, origin: 'assistant-default' } });
  expect(store.getSessionExecutionBinding(session.id)).toMatchObject({ agentId: id, preparedModelRef: null,
    selection: { runtimeId: 'acp-codex', model: { kind: 'native', id: 'gpt-5.4' } } });
  expect(db.pragma('foreign_key_check')).toEqual([]);
  settings.agents.codex.enabled = false;
  store.setExternalAgentSettings(settings);
  expect(store.listRuntimeAgents().map(agent => agent.runtimeTargetId)).toEqual(['opencode']);
  expect(store.getAgent(id)).toMatchObject({ id, enabled: false, name: 'Codex' });
  expect(store.getSession(session.id)?.agentId).toBe(id);
  expect(db.prepare('SELECT enabled FROM agents WHERE id = ?').get(id)).toEqual({ enabled: 0 });
  expect(() => store.createSession('Disabled', '/tmp', 'local', [], id)).toThrow('agentUnavailable');
  const adopted = store.adoptNativeSession(`agent:${id}:subagent:historic`, session, 'History', '/tmp');
  expect(store.getSessionExecutionBinding(adopted.id)).toBeNull();
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

test('prevents runtime backing identities from profile mutation or execution fallback', () => {
  const settings = createDefaultExternalAgentSettings(); settings.agents.codex.enabled = true;
  store.setExternalAgentSettings(settings);
  const id = runtimeAgentId('codex');
  const runtime = store.getAgent(id)!;
  expect(() => store.saveAgentProfile(runtime)).toThrow('agentExecutionTargetConflict');
  expect(() => store.updateAgent(id, { enabled: false })).toThrow('agentExecutionTargetConflict');
  expect(() => store.deleteAgent(id)).toThrow('agentExecutionTargetConflict');
  expect(() => store.removeUnstartedAgent(id)).toThrow('agentExecutionTargetConflict');
  expect(() => store.executionSelections.savePreference({ agentId: id,
    selection: runtime.executionSelection, expectedRevision: 0 })).toThrow('agentUnavailable');
  for (const selection of [
    { runtimeId: 'openclaw', model: { kind: 'runtime-default' as const } },
    { runtimeId: 'acp-claude', model: { kind: 'runtime-default' as const } },
    { ...runtime.executionSelection!, authProfileRef: 'other-account' },
  ]) expect(() => store.createSessionWithExecution({ title: 'Invalid', cwd: '/tmp', agentId: id,
    execution: { selection, sourceRevision: 1, origin: 'member-override' } })).toThrow('agentExecutionSelectionInvalid');
  expect(store.listSessions()).toEqual([]);
  const direct = store.createSession('Exact default', '/tmp', 'local', [], id);
  expect(store.getSessionExecutionBinding(direct.id)?.selection.runtimeId).toBe('acp-codex');
});

test('reconciles existing enabled settings while preserving colliding profiles and independent legacy ACP settings', () => {
  const settings = createDefaultExternalAgentSettings(); settings.agents.codex.enabled = true;
  store.setExternalAgentSettings(settings);
  const id = runtimeAgentId('codex');
  db.prepare('DELETE FROM agents WHERE id = ?').run(id);
  const restarted = new CoworkStore(db);
  expect(restarted.getAgent(id)?.enabled).toBe(true);
  const row = db.prepare('SELECT created_at FROM agents WHERE id = ?').get(id);
  settings.agents.codex.enabled = false; restarted.setExternalAgentSettings(settings);
  settings.agents.codex.enabled = true; restarted.setExternalAgentSettings(settings);
  expect(db.prepare('SELECT created_at FROM agents WHERE id = ?').get(id)).toEqual(row);
  db.prepare('UPDATE agents SET identity = ?, name = ? WHERE id = ?').run('user role', 'User role', id);
  settings.agents.codex.enabled = false;
  restarted.setExternalAgentSettings(settings);
  expect(new CoworkStore(db).getAgent(id)?.name).toBe('User role');
  expect(restarted.listAgents().map(agent => agent.id)).toContain(id);
  expect(restarted.listRuntimeAgents()).toEqual([]);
  expect(restarted.updateAgent(id, { description: 'Existing user profile' })?.description).toBe('Existing user profile');
  settings.agents.codex.enabled = true;
  restarted.setExternalAgentSettings(settings);
  expect(restarted.getExternalAgentSettings().agents.codex.enabled).toBe(true);
  expect(restarted.listRuntimeAgents()).toEqual([]);
  expect(db.prepare('SELECT name FROM agents WHERE id = ?').get(id)).toEqual({ name: 'User role' });
  expect(() => restarted.saveAgentProfile({ ...restarted.getAgent(id)!, id: 'runtime-agent-new-user' })).toThrow('agentExecutionTargetConflict');
});

test('keeps runtime metadata visible but rejects candidates and new sessions when its actual native role guard is false or unknown', () => {
  const settings = createDefaultExternalAgentSettings(); settings.agents.codex.enabled = true;
  store.setExternalAgentSettings(settings);
  let admitted = true;
  const guarded = new CoworkStore(db, () => admitted);
  const id = runtimeAgentId('codex');
  expect(guarded.listRuntimeAgents().map(agent => agent.id)).toEqual([id]);
  admitted = false;
  expect(guarded.listRuntimeAgents()).toEqual([]);
  expect(guarded.getAgent(id)).toMatchObject({ id, name: 'Codex', enabled: false });
  const input = { title: 'Foreign role', cwd: '/tmp', agentId: id,
    execution: { selection: { runtimeId: 'acp-codex', model: { kind: 'runtime-default' as const } },
      sourceRevision: 1, origin: 'assistant-default' as const } };
  expect(() => guarded.createSessionWithExecution(input)).toThrow('agentUnavailable');
  expect(new CoworkStore(db, () => { throw new Error('Unknown native configuration.'); }).listRuntimeAgents()).toEqual([]);
  expect(guarded.listSessions()).toEqual([]);
});

test('preserves a legacy profile whose ID normalizes to a runtime identity and does not provision a competing owner', () => {
  const id = runtimeAgentId('codex');
  db.prepare(`INSERT INTO agents (id,name,identity,created_at,updated_at) VALUES (?, 'Legacy', '', 1, 1)`)
    .run(id.toUpperCase());
  const settings = createDefaultExternalAgentSettings(); settings.agents.codex.enabled = true;
  store.setExternalAgentSettings(settings);
  expect(store.listRuntimeAgents()).toEqual([]);
  expect(store.getAgent(id)).toBeNull();
  expect(store.getAgent(id.toUpperCase())?.name).toBe('Legacy');
  expect(store.listAgents().map(agent => agent.id)).toEqual([id.toUpperCase()]);
  expect(new CoworkStore(db).listRuntimeAgents()).toEqual([]);
});
