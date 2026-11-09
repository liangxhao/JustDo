import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type AgentExecutionSelection,
  AgentExecutionSelectionOrigin,
  type ExecutionBindingConfirmation,
  SessionExecutionPreparationState as State,
} from '../../shared/agents/agentExecutionSelection';
import { AgentExecutionStore } from './agentExecutionStore';

const selection: AgentExecutionSelection = {
  runtimeId: 'acp-claude', model: { kind: 'native', id: 'Vendor/Model' },
};
const confirmation: ExecutionBindingConfirmation = {
  sessionKey: 'agent:reviewer:justdo:conversation-1', sessionId: 'native-1',
  lifecycleRevision: 'incarnation-1', runtimeId: 'acp-claude',
  modelRef: 'acp-claude/Vendor/Model',
};

describe('AgentExecutionStore', () => {
  let db: Database.Database;
  let store: AgentExecutionStore;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, deleted_at INTEGER);
      CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL);
      INSERT INTO agents (id, name) VALUES ('reviewer', 'Reviewer');
      INSERT INTO cowork_sessions VALUES ('conversation-1', 'reviewer');
    `);
    store = new AgentExecutionStore(db);
  });
  afterEach(() => db.close());

  const createBinding = () => store.createSessionBinding({
    sessionId: 'conversation-1', agentId: 'reviewer', selection,
    expectedSessionKey: confirmation.sessionKey,
    origin: AgentExecutionSelectionOrigin.MemberOverride, sourceRevision: 3,
  });

  it('keeps the required policy owner immutable across confirmation and reopening', () => {
    const input = { sessionId: 'conversation-1', agentId: 'reviewer', selection,
      expectedSessionKey: confirmation.sessionKey, origin: AgentExecutionSelectionOrigin.MemberOverride,
      requiredPolicyOwnerId: 'fixture-policy', preparedModelRef: confirmation.modelRef };
    expect(() => store.createSessionBinding({ ...input, preparedModelRef: 'acp-claude/other' }))
      .toThrow('BindingConflict');
    const created = store.createSessionBinding(input);
    expect(created.preparedModelRef).toBe(confirmation.modelRef);
    const beforeRepeat = db.prepare('SELECT total_changes() AS count').get();
    expect(store.createSessionBinding(input)).toEqual(created);
    expect(db.prepare('SELECT total_changes() AS count').get()).toEqual(beforeRepeat);
    const confirmed = store.updateSessionBinding({ sessionId: created.sessionId,
      expectedRevision: created.revision, state: State.Confirmed, nativeBinding: confirmation });
    expect(new AgentExecutionStore(db).getSessionBinding(created.sessionId)?.requiredPolicyOwnerId).toBe('fixture-policy');
    expect(confirmed.requiredPolicyOwnerId).toBe('fixture-policy');
    expect(() => store.createSessionBinding({ ...input, requiredPolicyOwnerId: undefined })).toThrow('BindingConflict');
    expect(() => store.createSessionBinding({ ...input, requiredPolicyOwnerId: 'foreign-policy' })).toThrow('BindingConflict');
  });

  it('adds optional tables without changing existing core schema or rows', () => {
    const coreSchema = db.prepare("SELECT sql FROM sqlite_master WHERE name='agents'").get();
    expect(store.getPreference('reviewer')).toBeNull();
    expect(store.getSessionBinding('conversation-1')).toBeNull();
    const preference = store.savePreference({ agentId: 'reviewer', selection, expectedRevision: 0 });

    const reopened = new AgentExecutionStore(db);

    expect(reopened.getPreference('reviewer')).toEqual(preference);
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE name='agents'").get()).toEqual(coreSchema);
    expect(db.prepare('SELECT name FROM agents').get()).toEqual({ name: 'Reviewer' });
  });

  it('requires revision CAS while omission preserves the existing preference', () => {
    const first = store.savePreference({ agentId: 'reviewer', selection, expectedRevision: 0 })!;
    expect(store.savePreference({ agentId: 'reviewer' })).toEqual(first);
    expect(store.savePreference({ agentId: 'reviewer', selection, expectedRevision: first.revision }))
      .toEqual(first);
    expect(() => store.savePreference({ agentId: 'reviewer', selection })).toThrow('RevisionConflict');
    expect(() => store.savePreference({ agentId: 'reviewer', selection, expectedRevision: 0 }))
      .toThrow('RevisionConflict');

    const reset = store.savePreference({ agentId: 'reviewer', expectedRevision: first.revision,
      selection: { runtimeId: 'openclaw', model: { kind: 'runtime-default' } } });

    expect(reset?.revision).toBe(2);
    expect(store.getPreference('reviewer')).toEqual(reset);
  });

  it('can combine profile changes and preference CAS in one rollback-safe transaction', () => {
    store.savePreference({ agentId: 'reviewer', selection, expectedRevision: 0 });

    expect(() => store.transaction(() => {
      db.prepare('UPDATE agents SET name=? WHERE id=?').run('Changed', 'reviewer');
      store.savePreference({ agentId: 'reviewer', selection, expectedRevision: 0 });
    })).toThrow('RevisionConflict');

    expect(db.prepare('SELECT name FROM agents').get()).toEqual({ name: 'Reviewer' });
    expect(store.getPreference('reviewer')?.revision).toBe(1);
  });

  it('rejects unavailable owners and malformed choices before persistence', () => {
    expect(() => store.savePreference({ agentId: 'missing', selection, expectedRevision: 0 }))
      .toThrow('agentUnavailable');
    db.prepare('UPDATE agents SET deleted_at=1 WHERE id=?').run('reviewer');
    expect(() => store.savePreference({ agentId: 'reviewer', selection, expectedRevision: 0 }))
      .toThrow('agentUnavailable');
    expect(store.getPreference('reviewer')).toBeNull();
  });

  it('preserves corrupted stored records and fails closed instead of restoring defaults', () => {
    store.savePreference({ agentId: 'reviewer', selection, expectedRevision: 0 });
    db.prepare('UPDATE agent_execution_preferences SET selection_json=?').run('{"token":"secret"}');

    expect(() => store.getPreference('reviewer')).toThrow();
    expect(() => store.savePreference({ agentId: 'reviewer' })).toThrow();
    expect(db.prepare('SELECT selection_json FROM agent_execution_preferences').get())
      .toEqual({ selection_json: '{"token":"secret"}' });
  });

  it('rejects unknown row versions without overwriting their content', () => {
    store.savePreference({ agentId: 'reviewer', selection, expectedRevision: 0 });
    db.pragma('ignore_check_constraints = ON');
    db.exec('UPDATE agent_execution_preferences SET schema_version=2');

    expect(() => store.getPreference('reviewer')).toThrow('StateInvalid');
    expect(db.prepare('SELECT schema_version FROM agent_execution_preferences').get())
      .toEqual({ schema_version: 2 });
  });

  it('rejects incompatible optional schemas without repairing or deleting existing data', () => {
    db.exec('DROP TABLE session_execution_bindings');
    db.exec("CREATE TABLE session_execution_bindings (preserved TEXT); INSERT INTO session_execution_bindings VALUES ('keep')");

    expect(() => new AgentExecutionStore(db)).toThrow('SchemaInvalid');
    expect(db.prepare('SELECT * FROM session_execution_bindings').get()).toEqual({ preserved: 'keep' });
    expect(db.prepare('SELECT name FROM agents').get()).toEqual({ name: 'Reviewer' });
  });

  it('keeps a single immutable preparation intent after uncertain native acceptance', () => {
    const initial = createBinding();
    const unknown = store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: initial.revision, state: State.Unknown });

    expect(createBinding()).toEqual(unknown);
    expect(() => store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: unknown.revision, state: State.Preparing })).toThrow('StateInvalid');
    expect(() => store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: unknown.revision, state: State.Blocked })).toThrow('StateInvalid');
    expect(() => store.createSessionBinding({ sessionId: initial.sessionId, agentId: 'reviewer',
      expectedSessionKey: confirmation.sessionKey,
      selection: { runtimeId: 'acp-codex', model: { kind: 'runtime-default' } },
      origin: AgentExecutionSelectionOrigin.MemberOverride, sourceRevision: 3 }))
      .toThrow('BindingConflict');
    expect(db.prepare('SELECT COUNT(*) AS count FROM session_execution_bindings').get()).toEqual({ count: 1 });
  });

  it('confirms only matching native identity and route metadata with revision CAS', () => {
    const initial = createBinding();
    expect(() => store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: initial.revision, state: State.Confirmed })).toThrow('StateInvalid');
    expect(() => store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: initial.revision, state: State.Confirmed,
      nativeBinding: { ...confirmation, modelRef: 'acp-claude/other' } })).toThrow('BindingConflict');
    expect(() => store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: initial.revision, state: State.Confirmed,
      nativeBinding: { ...confirmation, sessionKey: 'agent:other:justdo:conversation-1' } }))
      .toThrow('BindingConflict');
    expect(() => store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: initial.revision, state: State.Confirmed,
      nativeBinding: { ...confirmation, sessionKey: 'agent:reviewer:justdo:another-conversation' } }))
      .toThrow('BindingConflict');
    expect(() => store.createSessionBinding({ sessionId: initial.sessionId, agentId: 'reviewer',
      expectedSessionKey: 'agent:reviewer:justdo:another-conversation', selection,
      origin: AgentExecutionSelectionOrigin.MemberOverride, sourceRevision: 3 })).toThrow('BindingConflict');

    const confirmed = store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: initial.revision, state: State.Confirmed, nativeBinding: confirmation });

    expect(confirmed.nativeBinding).toEqual(confirmation);
    expect(() => store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: initial.revision, state: State.Unknown })).toThrow('RevisionConflict');
    expect(() => store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: confirmed.revision, state: State.Confirmed,
      nativeBinding: { ...confirmation, sessionId: 'replacement' } })).toThrow('BindingConflict');
  });

  it('does not reinterpret an existing binding when the assistant default changes', () => {
    const initial = createBinding();
    store.savePreference({ agentId: 'reviewer', expectedRevision: 0,
      selection: { runtimeId: 'acp-codex', model: { kind: 'runtime-default' } } });

    expect(store.getSessionBinding(initial.sessionId)).toEqual(initial);
  });

  it('does not allow two product conversations of one assistant to claim the same native key', () => {
    createBinding();
    db.prepare('INSERT INTO cowork_sessions VALUES (?, ?)').run('conversation-2', 'reviewer');

    expect(() => store.createSessionBinding({ sessionId: 'conversation-2', agentId: 'reviewer',
      expectedSessionKey: confirmation.sessionKey, selection,
      origin: AgentExecutionSelectionOrigin.MemberOverride })).toThrow('BindingConflict');
    const second = store.createSessionBinding({ sessionId: 'conversation-2', agentId: 'reviewer',
      expectedSessionKey: 'agent:reviewer:justdo:conversation-2', selection,
      origin: AgentExecutionSelectionOrigin.MemberOverride });
    expect(() => store.updateSessionBinding({ sessionId: second.sessionId,
      expectedRevision: second.revision, state: State.Confirmed, nativeBinding: confirmation }))
      .toThrow('BindingConflict');
    expect(store.getSessionBinding('conversation-1')?.nativeBinding).toBeNull();
  });

  it('cannot persist arbitrary native payloads or a native-only group as a product binding', () => {
    const initial = createBinding();
    expect(() => store.updateSessionBinding({ sessionId: initial.sessionId,
      expectedRevision: initial.revision, state: State.Confirmed,
      nativeBinding: { ...confirmation, token: 'secret' } as ExecutionBindingConfirmation }))
      .toThrow();
    expect(() => store.createSessionBinding({ sessionId: 'group-native-id', agentId: 'reviewer',
      expectedSessionKey: 'agent:reviewer:justdo:group-native-id',
      selection, origin: AgentExecutionSelectionOrigin.MemberOverride })).toThrow('sessionUnavailable');
    expect(store.getSessionBinding(initial.sessionId)?.nativeBinding).toBeNull();
  });
});
