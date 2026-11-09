import { DatabaseSync } from 'node:sqlite';

import type Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { TeamDiscussionState } from '../../contracts/teamDiscussion';
import { initializeTeamDiscussionTables, TeamDiscussionStore } from './teamDiscussionStore';
import {
  type DiscussionRuntimeSelectionIntent,
  initializeTeamDiscussionRuntimeSelectionTable,
} from './teamDiscussionRuntimeSelectionStore';

let native: DatabaseSync;
let db: Database.Database;
let metadata: TeamDiscussionStore;
const intent: DiscussionRuntimeSelectionIntent = {
  roomId: 'room', agentId: 'developer', selectionRevision: 1,
  origin: 'member-override',
  selection: { runtimeId: 'acp-claude', model: { kind: 'native', id: 'native/model' }, authProfileRef: 'account-ref' },
  expectedModelRef: 'acp-claude/native/model',
};
const confirmation = {
  sessionKey: 'agent:developer:agent-team:group:room', sessionId: 'native-member', lifecycleRevision: 'revision',
  runtimeId: 'acp-claude', modelRef: intent.expectedModelRef,
};

beforeEach(() => {
  native = new DatabaseSync(':memory:');
  native.exec('PRAGMA foreign_keys = ON');
  db = {
    exec: (sql: string) => native.exec(sql),
    prepare: (sql: string) => native.prepare(sql),
    transaction: <T>(operation: () => T) => () => {
      native.exec('BEGIN IMMEDIATE');
      try { const result = operation(); native.exec('COMMIT'); return result; }
      catch (error) { native.exec('ROLLBACK'); throw error; }
    },
  } as unknown as Database.Database;
  initializeTeamDiscussionTables(db);
  metadata = new TeamDiscussionStore(db);
  metadata.create({
    id: 'room', title: 'Runtime fixture', members: [
      { agentId: 'developer', name: 'Developer' },
      { agentId: 'main', name: 'Organizer', ownership: 'source', sessionId: 'native-source' },
    ], cwd: '/fixture', permissionMode: 'ask', rounds: 1, revision: 1, generation: 0,
    state: TeamDiscussionState.READY, createdAt: 1, updatedAt: 1,
  });
});
afterEach(() => native.close());

it('reserves a native group subject without a product session and reconciles an unknown creation', () => {
  const selections = metadata.runtimeSelections;
  expect(selections.reserve(intent)).toMatchObject({ state: 'preparing', sessionKey: confirmation.sessionKey });
  selections.recordPreparationFailure(intent, 'unknown');
  expect(selections.reserve(intent).state).toBe('unknown');
  expect(() => selections.reserve({ ...intent, selectionRevision: 2 })).toThrow('teamExecutionSelectionInvalid');
  expect(selections.confirm(intent, confirmation)).toMatchObject({ state: 'confirmed', confirmation });
  expect(selections.confirm(intent, confirmation).confirmation).toEqual(confirmation);
  expect(() => selections.confirm(intent, { ...confirmation, sessionId: 'replacement' }))
    .toThrow('teamExecutionSelectionInvalid');
  expect(native.prepare("SELECT name FROM sqlite_master WHERE name = 'cowork_sessions'").get()).toBeUndefined();
  expect(native.prepare('SELECT COUNT(*) AS count FROM team_discussion_runtime_selections').get())
    .toMatchObject({ count: 1 });
});

it('freezes an unresolved default and binds its canonical model only before the first creation', () => {
  const selections = metadata.runtimeSelections;
  const pending = { ...intent, selectionRevision: 0, origin: 'legacy' as const,
    selection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' as const } }, expectedModelRef: null };
  selections.reserve(pending);
  const fixed = selections.bindModel(pending, 'internal/fixed');
  selections.recordPreparationFailure(fixed, 'unknown');
  expect(() => selections.bindModel(fixed, 'internal/new-default')).toThrow('teamExecutionSelectionInvalid');
  expect(selections.get('room', 'developer')).toMatchObject({ state: 'unknown', expectedModelRef: 'internal/fixed', origin: 'legacy' });
});

it('rejects stale confirmations, borrowed sources, missing members and wrong runtime/model', () => {
  const selections = metadata.runtimeSelections;
  selections.reserve(intent);
  for (const invalid of [
    { ...confirmation, runtimeId: 'openclaw' },
    { ...confirmation, modelRef: 'acp-claude/other' },
    { ...confirmation, sessionKey: 'agent:developer:harness:inert-custody:holding' },
  ]) expect(() => selections.confirm(intent, invalid)).toThrow('teamExecutionSelectionInvalid');
  expect(() => selections.confirm({ ...intent, selectionRevision: 2 }, confirmation))
    .toThrow('teamExecutionSelectionInvalid');
  expect(() => selections.reserve({ ...intent, agentId: 'main' })).toThrow('teamExecutionSelectionInvalid');
  expect(() => selections.reserve({ ...intent, agentId: 'absent' })).toThrow('teamExecutionSelectionInvalid');
});

it('keeps a known nonacceptance blocked and preserves malformed stored data', () => {
  const selections = metadata.runtimeSelections;
  selections.reserve(intent);
  selections.recordPreparationFailure(intent, 'not-accepted');
  expect(() => selections.confirm(intent, confirmation)).toThrow('teamExecutionSelectionInvalid');
  native.prepare('UPDATE team_discussion_runtime_selections SET selection_json = ?').run('{"runtimeId":"unknown"}');
  expect(() => selections.get('room', 'developer')).toThrow();
  expect(native.prepare('SELECT selection_json FROM team_discussion_runtime_selections').get())
    .toMatchObject({ selection_json: '{"runtimeId":"unknown"}' });
});

it('rejects a late confirmation after the member becomes borrowed or its native identity changes', () => {
  const selections = metadata.runtimeSelections;
  selections.reserve(intent);
  const setMember = (value: object) => native.prepare('UPDATE team_discussion_rooms SET members_json = ? WHERE id = ?')
    .run(JSON.stringify([{ agentId: 'developer', name: 'Developer', ...value }]), 'room');
  setMember({ ownership: 'source', sessionId: 'native-source' });
  expect(() => selections.confirm(intent, confirmation)).toThrow('teamExecutionSelectionInvalid');
  setMember({ sessionId: 'replacement', lifecycleRevision: 'next-revision' });
  expect(() => selections.confirm(intent, confirmation)).toThrow('teamExecutionSelectionInvalid');
  expect(selections.get('room', 'developer')?.state).toBe('preparing');
});

it('initializes idempotently and removes owning metadata only with the deleted room', () => {
  initializeTeamDiscussionTables(db);
  metadata.runtimeSelections.reserve(intent);
  metadata.beginDelete('room');
  metadata.markMemberDeleted('room', 'developer');
  metadata.markMemberDeleted('room', 'main');
  metadata.remove('room');
  expect(metadata.runtimeSelections.get('room', 'developer')).toBeUndefined();
});

it('rejects an unsupported existing table without replacing it', () => {
  native.exec('DROP TABLE team_discussion_runtime_selections');
  native.exec('CREATE TABLE team_discussion_runtime_selections (sentinel TEXT)');
  expect(() => initializeTeamDiscussionRuntimeSelectionTable(db)).toThrow('teamExecutionSelectionSchemaUnsupported');
  expect(native.prepare('PRAGMA table_info(team_discussion_runtime_selections)').all())
    .toEqual([expect.objectContaining({ name: 'sentinel' })]);
});

it('rejects matching columns without the owning foreign key and unique native subject constraint', () => {
  const original = native.prepare("SELECT sql FROM sqlite_master WHERE name = 'team_discussion_runtime_selections'")
    .get() as { sql: string };
  const incompatible = original.sql.replace('REFERENCES team_discussion_rooms(id)', '')
    .replace('session_key TEXT NOT NULL UNIQUE', 'session_key TEXT NOT NULL');
  native.exec('DROP TABLE team_discussion_runtime_selections');
  native.exec(incompatible);
  expect(() => initializeTeamDiscussionRuntimeSelectionTable(db)).toThrow('teamExecutionSelectionSchemaUnsupported');
  expect(native.prepare("SELECT sql FROM sqlite_master WHERE name = 'team_discussion_runtime_selections'").get())
    .toMatchObject({ sql: incompatible });
});
