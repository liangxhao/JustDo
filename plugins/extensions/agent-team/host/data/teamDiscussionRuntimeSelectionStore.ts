import {
  type AgentExecutionSelection,
  AgentExecutionSelectionOrigin,
  type ExecutionBindingConfirmation,
  parseAgentExecutionSelectionShape,
  parseExecutionBindingConfirmationShape,
  SessionExecutionPreparationState,
} from '@app-plugin/sdk/agent-execution';
import type Database from 'better-sqlite3';

import { type TeamDiscussionMember, teamDiscussionSessionKey } from '../../contracts/teamDiscussion';

export const DiscussionExecutionPreparationState = SessionExecutionPreparationState;
export type DiscussionExecutionPreparationState =
  typeof DiscussionExecutionPreparationState[keyof typeof DiscussionExecutionPreparationState];

export interface DiscussionRuntimeSelectionIntent {
  roomId: string;
  agentId: string;
  selection: AgentExecutionSelection;
  selectionRevision: number;
  origin: AgentExecutionSelectionOrigin;
  /** Resolved by the trusted runtime resolver before reserving the native subject. */
  expectedModelRef: string | null;
}

export interface DiscussionRuntimeSelection extends DiscussionRuntimeSelectionIntent {
  sessionKey: string;
  state: DiscussionExecutionPreparationState;
  confirmation?: ExecutionBindingConfirmation;
}

interface SelectionRow {
  room_id: string;
  agent_id: string;
  session_key: string;
  selection_json: string;
  selection_revision: number;
  origin: AgentExecutionSelectionOrigin;
  expected_model_ref: string | null;
  state: DiscussionExecutionPreparationState;
  native_session_id: string | null;
  lifecycle_revision: string | null;
  actual_runtime_id: string | null;
  actual_model_ref: string | null;
}

const TABLE = 'team_discussion_runtime_selections';
const columns = [
  'room_id', 'agent_id', 'session_key', 'selection_json', 'selection_revision',
  'origin', 'expected_model_ref', 'state', 'native_session_id', 'lifecycle_revision',
  'actual_runtime_id', 'actual_model_ref', 'updated_at',
];
const fail = (): never => { throw new Error('teamExecutionSelectionInvalid'); };
const bounded = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 1024 && !value.includes('\0');

/** New owning table only. Never rewrites an existing schema or any native database. */
export function initializeTeamDiscussionRuntimeSelectionTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    room_id TEXT NOT NULL REFERENCES team_discussion_rooms(id),
    agent_id TEXT NOT NULL,
    session_key TEXT NOT NULL UNIQUE,
    selection_json TEXT NOT NULL,
    selection_revision INTEGER NOT NULL CHECK(selection_revision >= 0),
    origin TEXT NOT NULL CHECK(origin IN ('assistant-default','member-override','legacy')),
    expected_model_ref TEXT,
    state TEXT NOT NULL CHECK(state IN ('preparing','confirmed','unknown','blocked')),
    native_session_id TEXT,
    lifecycle_revision TEXT,
    actual_runtime_id TEXT,
    actual_model_ref TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(room_id,agent_id)
  );`);
  const schema = db.prepare(`PRAGMA table_info(${TABLE})`).all() as { name: string; type: string; pk: number; notnull: number }[];
  if (schema.length !== columns.length || schema.some((column, index) =>
    column.name !== columns[index] ||
    column.type !== (['selection_revision', 'updated_at'].includes(column.name) ? 'INTEGER' : 'TEXT') ||
    column.pk !== (column.name === 'room_id' ? 1 : column.name === 'agent_id' ? 2 : 0) ||
    column.notnull !== (['expected_model_ref', 'native_session_id', 'lifecycle_revision', 'actual_runtime_id', 'actual_model_ref'].includes(column.name) ? 0 : 1)))
    throw new Error('teamExecutionSelectionSchemaUnsupported');
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as {
    seq: number; table: string; from: string; to: string; on_update: string; on_delete: string; match: string;
  }[];
  if (foreignKeys.length !== 1 || foreignKeys[0].seq !== 0 ||
      foreignKeys[0].table !== 'team_discussion_rooms' || foreignKeys[0].from !== 'room_id' ||
      foreignKeys[0].to !== 'id' || foreignKeys[0].on_update !== 'NO ACTION' ||
      foreignKeys[0].on_delete !== 'NO ACTION' || foreignKeys[0].match !== 'NONE')
    throw new Error('teamExecutionSelectionSchemaUnsupported');
  const indexes = db.prepare(`PRAGMA index_list(${TABLE})`).all() as { name: string; unique: number; partial: number }[];
  const uniqueColumns = indexes.filter(index => index.unique === 1).map(index => {
    if (index.partial !== 0) throw new Error('teamExecutionSelectionSchemaUnsupported');
    const quotedName = index.name.replace(/"/gu, '""');
    const indexColumns = db.prepare(`PRAGMA index_info("${quotedName}")`).all() as { name: string | null }[];
    return indexColumns.map(column => column.name).join(',');
  }).sort();
  if (JSON.stringify(uniqueColumns) !== JSON.stringify(['room_id,agent_id', 'session_key']))
    throw new Error('teamExecutionSelectionSchemaUnsupported');
}

function parseIntent(value: DiscussionRuntimeSelectionIntent): DiscussionRuntimeSelectionIntent {
  const sessionKey = teamDiscussionSessionKey(value.roomId, value.agentId);
  const selection = parseAgentExecutionSelectionShape(value.selection);
  if (!Number.isSafeInteger(value.selectionRevision) || value.selectionRevision < 0 ||
      !Object.values(AgentExecutionSelectionOrigin).includes(value.origin) ||
      (value.origin !== AgentExecutionSelectionOrigin.Legacy && value.selectionRevision < 1) ||
      (value.expectedModelRef !== null && !bounded(value.expectedModelRef)) || !sessionKey) fail();
  // Reuse the shared canonical-ref shape check; this is not adapter/catalog approval.
  if (value.expectedModelRef !== null)
    parseAgentExecutionSelectionShape({ runtimeId: selection.runtimeId, model: { kind: 'provider', ref: value.expectedModelRef } });
  if (value.expectedModelRef !== null &&
      ((selection.model.kind === 'native' && value.expectedModelRef !== `${selection.runtimeId}/${selection.model.id}`) ||
        (selection.model.kind === 'provider' && value.expectedModelRef !== selection.model.ref) ||
        (selection.runtimeId !== 'openclaw' && !value.expectedModelRef.startsWith(`${selection.runtimeId}/`)))) fail();
  return {
    roomId: value.roomId,
    agentId: value.agentId,
    selection,
    selectionRevision: value.selectionRevision,
    origin: value.origin,
    expectedModelRef: value.expectedModelRef,
  };
}

function project(row: SelectionRow): DiscussionRuntimeSelection {
  const intent = parseIntent({
    roomId: row.room_id,
    agentId: row.agent_id,
    selection: parseAgentExecutionSelectionShape(JSON.parse(row.selection_json)),
    selectionRevision: row.selection_revision,
    origin: row.origin,
    expectedModelRef: row.expected_model_ref,
  });
  if (row.session_key !== teamDiscussionSessionKey(intent.roomId, intent.agentId) ||
      !Object.values(DiscussionExecutionPreparationState).includes(row.state)) fail();
  const confirmation = row.native_session_id === null ? undefined : parseExecutionBindingConfirmationShape({
    sessionKey: row.session_key,
    sessionId: row.native_session_id,
    lifecycleRevision: row.lifecycle_revision,
    runtimeId: row.actual_runtime_id,
    modelRef: row.actual_model_ref,
  });
  if ((row.state === DiscussionExecutionPreparationState.Confirmed) !== !!confirmation ||
      (!confirmation && [row.lifecycle_revision, row.actual_runtime_id, row.actual_model_ref].some(value => value !== null)) ||
      (confirmation && (confirmation.runtimeId !== intent.selection.runtimeId || confirmation.modelRef !== intent.expectedModelRef))) fail();
  return { ...intent, sessionKey: row.session_key, state: row.state, ...(confirmation ? { confirmation } : {}) };
}

function sameIntent(left: DiscussionRuntimeSelectionIntent, right: DiscussionRuntimeSelectionIntent): boolean {
  return left.roomId === right.roomId && left.agentId === right.agentId &&
    left.selectionRevision === right.selectionRevision && left.origin === right.origin && left.expectedModelRef === right.expectedModelRef &&
    JSON.stringify(left.selection) === JSON.stringify(right.selection);
}

/** Metadata for Team-owned native subjects, never product session placeholders or run results. */
export class TeamDiscussionRuntimeSelectionStore {
  constructor(private readonly db: Database.Database) {}

  private assertOwnedMember(roomId: string, agentId: string): TeamDiscussionMember {
    const row = this.db.prepare('SELECT members_json, state FROM team_discussion_rooms WHERE id = ?').get(roomId) as
      { members_json: string; state: string } | undefined;
    if (!row || row.state === 'deleting') return fail();
    const members = JSON.parse(row.members_json) as TeamDiscussionMember[];
    const member = Array.isArray(members) && members.find(candidate => candidate.agentId === agentId);
    if (!member || member.ownership === 'source' || member.deleted) return fail();
    return member;
  }

  get(roomId: string, agentId: string): DiscussionRuntimeSelection | undefined {
    const row = this.db.prepare(`SELECT * FROM ${TABLE} WHERE room_id = ? AND agent_id = ?`).get(roomId, agentId) as
      SelectionRow | undefined;
    return row && project(row);
  }

  reserve(value: DiscussionRuntimeSelectionIntent): DiscussionRuntimeSelection {
    const intent = parseIntent(value);
    return this.db.transaction(() => {
      const member = this.assertOwnedMember(intent.roomId, intent.agentId);
      const previous = this.get(intent.roomId, intent.agentId);
      if (previous) {
        if (!sameIntent(previous, intent) ||
            (previous.confirmation && ((member.sessionId !== undefined && member.sessionId !== previous.confirmation.sessionId) ||
              (member.lifecycleRevision !== undefined && member.lifecycleRevision !== previous.confirmation.lifecycleRevision)))) return fail();
        return previous;
      }
      // Existing legacy subjects cannot silently acquire a different execution binding.
      if (member.sessionId) return fail();
      this.db.prepare(`INSERT INTO ${TABLE}
        (room_id,agent_id,session_key,selection_json,selection_revision,origin,expected_model_ref,state,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(intent.roomId, intent.agentId,
        teamDiscussionSessionKey(intent.roomId, intent.agentId), JSON.stringify(intent.selection),
        intent.selectionRevision, intent.origin, intent.expectedModelRef, DiscussionExecutionPreparationState.Preparing, Date.now());
      return this.get(intent.roomId, intent.agentId)!;
    })();
  }

  /** Resolve once before native creation; retries never consult a new runtime default. */
  bindModel(value: DiscussionRuntimeSelectionIntent, modelRef: string): DiscussionRuntimeSelection {
    const intent = parseIntent(value);
    const resolved = parseIntent({ ...intent, expectedModelRef: modelRef });
    return this.db.transaction(() => {
      this.assertOwnedMember(intent.roomId, intent.agentId);
      const previous = this.get(intent.roomId, intent.agentId);
      if (!previous || !sameIntent(previous, intent) ||
          (previous.expectedModelRef !== null && previous.expectedModelRef !== modelRef) ||
          (previous.expectedModelRef === null && previous.state !== DiscussionExecutionPreparationState.Preparing)) return fail();
      if (previous.expectedModelRef !== null) return previous;
      this.db.prepare(`UPDATE ${TABLE} SET expected_model_ref=?,updated_at=? WHERE room_id=? AND agent_id=?`).run(
        resolved.expectedModelRef, Date.now(), intent.roomId, intent.agentId);
      return this.get(intent.roomId, intent.agentId)!;
    })();
  }

  confirm(value: DiscussionRuntimeSelectionIntent, raw: ExecutionBindingConfirmation): DiscussionRuntimeSelection {
    const intent = parseIntent(value);
    const confirmation = parseExecutionBindingConfirmationShape(raw);
    return this.db.transaction(() => {
      const member = this.assertOwnedMember(intent.roomId, intent.agentId);
      const previous = this.get(intent.roomId, intent.agentId);
      if (!previous || !sameIntent(previous, intent) ||
          !previous.expectedModelRef ||
          previous.state === DiscussionExecutionPreparationState.Blocked ||
          confirmation.sessionKey !== previous.sessionKey ||
          confirmation.runtimeId !== intent.selection.runtimeId || confirmation.modelRef !== intent.expectedModelRef ||
          (member.sessionId !== undefined && member.sessionId !== confirmation.sessionId) ||
          (member.lifecycleRevision !== undefined && member.lifecycleRevision !== confirmation.lifecycleRevision)) return fail();
      if (previous.confirmation) {
        if (JSON.stringify(previous.confirmation) !== JSON.stringify(confirmation)) return fail();
        return previous;
      }
      this.db.prepare(`UPDATE ${TABLE} SET state = ?,native_session_id = ?,lifecycle_revision = ?,
        actual_runtime_id = ?,actual_model_ref = ?,updated_at = ? WHERE room_id = ? AND agent_id = ?`).run(
        DiscussionExecutionPreparationState.Confirmed, confirmation.sessionId, confirmation.lifecycleRevision,
        confirmation.runtimeId, confirmation.modelRef, Date.now(), intent.roomId, intent.agentId);
      return this.get(intent.roomId, intent.agentId)!;
    })();
  }

  recordPreparationFailure(value: DiscussionRuntimeSelectionIntent, acceptance: 'not-accepted' | 'unknown'): DiscussionRuntimeSelection {
    const intent = parseIntent(value);
    if (!['not-accepted', 'unknown'].includes(acceptance)) return fail();
    return this.db.transaction(() => {
      this.assertOwnedMember(intent.roomId, intent.agentId);
      const previous = this.get(intent.roomId, intent.agentId);
      if (!previous || !sameIntent(previous, intent)) return fail();
      if (acceptance === 'unknown' && previous.expectedModelRef === null) return fail();
      if (previous.state !== DiscussionExecutionPreparationState.Preparing) return previous;
      this.db.prepare(`UPDATE ${TABLE} SET state = ?,updated_at = ? WHERE room_id = ? AND agent_id = ?`).run(
        acceptance === 'not-accepted' ? DiscussionExecutionPreparationState.Blocked : DiscussionExecutionPreparationState.Unknown,
        Date.now(), intent.roomId, intent.agentId);
      return this.get(intent.roomId, intent.agentId)!;
    })();
  }

  removeRoom(roomId: string): void {
    this.db.prepare(`DELETE FROM ${TABLE} WHERE room_id = ?`).run(roomId);
  }
}
