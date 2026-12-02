import type Database from 'better-sqlite3';

import {
  AgentExecutionRuntimeId,
  type AgentExecutionSelection,
  AgentExecutionSelectionError as ErrorCode,
  AgentExecutionSelectionOrigin,
  type ExecutionBindingConfirmation,
  parseAgentExecutionSelection,
  parseExecutionBindingConfirmationShape,
  RuntimeModelKind,
  SessionExecutionPreparationState,
} from '../../shared/agents/agentExecutionSelection';
import { hasRuntimeAgentRowIdentity } from '../../shared/agents/runtimeAgents';
import { buildCoworkSessionKey } from '../../shared/cowork/sessionKey';

const SCHEMA_VERSION = 1;
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u;

type SelectionOrigin = (typeof AgentExecutionSelectionOrigin)[keyof typeof AgentExecutionSelectionOrigin];
type PreparationState = (typeof SessionExecutionPreparationState)[keyof typeof SessionExecutionPreparationState];

export interface AgentExecutionPreference {
  agentId: string;
  selection: AgentExecutionSelection;
  revision: number;
  updatedAt: number;
}

/** Preparation metadata only. Confirmation never authorizes a later native effect. */
export interface SessionExecutionBinding {
  sessionId: string;
  agentId: string;
  expectedSessionKey: string;
  selection: AgentExecutionSelection;
  origin: SelectionOrigin;
  sourceRevision: number | null;
  state: PreparationState;
  nativeBinding: ExecutionBindingConfirmation | null;
  preparedModelRef: string | null;
  requiredPolicyOwnerId?: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface SaveAgentExecutionPreferenceInput {
  agentId: string;
  selection?: AgentExecutionSelection;
  expectedRevision?: number;
}

export interface CreateSessionExecutionBindingInput {
  sessionId: string;
  agentId: string;
  expectedSessionKey: string;
  selection: AgentExecutionSelection;
  origin: SelectionOrigin;
  sourceRevision?: number | null;
  requiredPolicyOwnerId?: string;
  preparedModelRef?: string;
}

export interface UpdateSessionExecutionBindingInput {
  sessionId: string;
  expectedRevision: number;
  state: PreparationState;
  nativeBinding?: ExecutionBindingConfirmation;
  preparedModelRef?: string;
}

interface PreferenceRow {
  agent_id: string;
  schema_version: number;
  selection_json: string;
  revision: number;
  updated_at: number;
}

interface BindingRow {
  session_id: string;
  agent_id: string;
  expected_session_key: string;
  schema_version: number;
  selection_json: string;
  origin: string;
  source_revision: number | null;
  preparation_state: string;
  native_binding_json: string | null;
  prepared_model_ref: string | null;
  required_policy_owner_id: string | null;
  revision: number;
  created_at: number;
  updated_at: number;
}

const tableDefinitions = [
  {
    name: 'agent_execution_preferences',
    sql: `CREATE TABLE IF NOT EXISTS agent_execution_preferences (
      agent_id TEXT NOT NULL PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
      schema_version INTEGER NOT NULL CHECK (schema_version = 1),
      selection_json TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      updated_at INTEGER NOT NULL
    )`,
    columns: [
      ['agent_id', 'TEXT', 1, 1], ['schema_version', 'INTEGER', 1, 0],
      ['selection_json', 'TEXT', 1, 0], ['revision', 'INTEGER', 1, 0],
      ['updated_at', 'INTEGER', 1, 0],
    ],
    foreignKeys: [['agent_id', 'agents', 'id', 'CASCADE']],
  },
  {
    name: 'session_execution_bindings',
    sql: `CREATE TABLE IF NOT EXISTS session_execution_bindings (
      session_id TEXT NOT NULL PRIMARY KEY REFERENCES cowork_sessions(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id),
      expected_session_key TEXT NOT NULL,
      schema_version INTEGER NOT NULL CHECK (schema_version = 1),
      selection_json TEXT NOT NULL,
      origin TEXT NOT NULL,
      source_revision INTEGER,
      preparation_state TEXT NOT NULL,
      native_binding_json TEXT,
      prepared_model_ref TEXT,
      required_policy_owner_id TEXT,
      revision INTEGER NOT NULL CHECK (revision > 0),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    columns: [
      ['session_id', 'TEXT', 1, 1], ['agent_id', 'TEXT', 1, 0],
      ['expected_session_key', 'TEXT', 1, 0],
      ['schema_version', 'INTEGER', 1, 0], ['selection_json', 'TEXT', 1, 0],
      ['origin', 'TEXT', 1, 0], ['source_revision', 'INTEGER', 0, 0],
      ['preparation_state', 'TEXT', 1, 0], ['native_binding_json', 'TEXT', 0, 0],
      ['prepared_model_ref', 'TEXT', 0, 0],
      ['required_policy_owner_id', 'TEXT', 0, 0],
      ['revision', 'INTEGER', 1, 0], ['created_at', 'INTEGER', 1, 0],
      ['updated_at', 'INTEGER', 1, 0],
    ],
    foreignKeys: [
      ['agent_id', 'agents', 'id', 'NO ACTION'],
      ['session_id', 'cowork_sessions', 'id', 'CASCADE'],
    ],
  },
] as const;

const fail = (code: string = ErrorCode.InvalidState): never => { throw new Error(code); };
const integer = (value: unknown, minimum: number): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) return fail();
  return value;
};
const id = (value: unknown): string => {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) return fail();
  return value;
};
const policyOwnerId = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(value)) return fail();
  return value;
};
const sessionKey = (value: unknown, agentId: string): string => {
  if (typeof value !== 'string' || value.length > 1024 || /[\s\u0000-\u001f\u007f]/u.test(value) ||
    !value.startsWith(`agent:${agentId}:`) || value.length === `agent:${agentId}:`.length) return fail();
  return value;
};
const parseJson = (value: string): unknown => {
  if (typeof value !== 'string' || value.length > 8192) return fail();
  try { return JSON.parse(value); } catch { return fail(); }
};
const origin = (value: unknown): SelectionOrigin => {
  if (!Object.values(AgentExecutionSelectionOrigin).includes(value as SelectionOrigin)) return fail();
  return value as SelectionOrigin;
};
const state = (value: unknown): PreparationState => {
  if (!Object.values(SessionExecutionPreparationState).includes(value as PreparationState)) return fail();
  return value as PreparationState;
};
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** Creates only these optional tables; incompatible existing tables are never repaired. */
export function initializeAgentExecutionTables(db: Database.Database): void {
  db.transaction(() => {
    for (const definition of tableDefinitions) {
      const existing = db.prepare('SELECT type FROM sqlite_master WHERE name = ?').get(definition.name) as
        { type: string } | undefined;
      if (existing && existing.type !== 'table') fail(ErrorCode.InvalidSchema);
      db.exec(definition.sql);
      const columns = db.prepare(`PRAGMA table_info(${definition.name})`).all() as Array<{
        name: string; type: string; notnull: number; pk: number;
      }>;
      const actualColumns = columns.map(column => [column.name, column.type, column.notnull, column.pk]);
      const keys = db.prepare(`PRAGMA foreign_key_list(${definition.name})`).all() as Array<{
        from: string; table: string; to: string; on_delete: string;
      }>;
      const actualKeys = keys.map(key => [key.from, key.table, key.to, key.on_delete])
        .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
      if (!same(actualColumns, definition.columns) || !same(actualKeys, definition.foreignKeys)) {
        fail(ErrorCode.InvalidSchema);
      }
    }
  })();
}

export class AgentExecutionStore {
  static openExisting(db: Database.Database, includeSessionBindings: boolean): AgentExecutionStore | undefined {
    const [preferences, bindings] = tableDefinitions;
    const existing = db.prepare('SELECT 1 FROM sqlite_master WHERE name IN (?, ?) LIMIT 1')
      .get(preferences.name, includeSessionBindings ? bindings.name : null);
    return existing ? new AgentExecutionStore(db) : undefined;
  }

  constructor(private readonly db: Database.Database) {
    initializeAgentExecutionTables(db);
  }

  /** Allows the owning Main profile write and its preference to commit together. */
  transaction<T>(operation: () => T): T {
    return this.db.transaction(operation)();
  }

  getPreference(agentId: string): AgentExecutionPreference | null {
    const row = this.db.prepare('SELECT * FROM agent_execution_preferences WHERE agent_id = ?')
      .get(id(agentId)) as PreferenceRow | undefined;
    if (!row) return null;
    if (row.schema_version !== SCHEMA_VERSION) return fail();
    return {
      agentId: id(row.agent_id),
      selection: parseAgentExecutionSelection(parseJson(row.selection_json)),
      revision: integer(row.revision, 1),
      updatedAt: integer(row.updated_at, 0),
    };
  }

  savePreference(input: SaveAgentExecutionPreferenceInput): AgentExecutionPreference | null {
    return this.transaction(() => {
      const agentId = id(input.agentId);
      if (hasRuntimeAgentRowIdentity(this.db.prepare('SELECT * FROM agents WHERE id = ?')
        .get(agentId) as { id: string; identity: string } | undefined ?? {})) return fail(ErrorCode.AgentUnavailable);
      const previous = this.getPreference(agentId);
      if (input.expectedRevision !== undefined &&
        integer(input.expectedRevision, 0) !== (previous?.revision ?? 0)) {
        return fail(ErrorCode.RevisionConflict);
      }
      // Old clients may update the name without knowing this new preference.
      if (input.selection === undefined) return previous;
      if (input.expectedRevision === undefined) return fail(ErrorCode.RevisionConflict);
      const agent = this.db.prepare('SELECT deleted_at FROM agents WHERE id = ?').get(agentId) as
        { deleted_at: number | null } | undefined;
      if (!agent || agent.deleted_at !== null) return fail(ErrorCode.AgentUnavailable);
      const selection = parseAgentExecutionSelection(input.selection);
      if (previous && same(previous.selection, selection)) return previous;
      const revision = integer((previous?.revision ?? 0) + 1, 1);
      const now = Date.now();
      this.db.prepare(`INSERT INTO agent_execution_preferences
        (agent_id, schema_version, selection_json, revision, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(agent_id) DO UPDATE SET selection_json=excluded.selection_json,
          revision=excluded.revision, updated_at=excluded.updated_at`)
        .run(agentId, SCHEMA_VERSION, JSON.stringify(selection), revision, now);
      return { agentId, selection, revision, updatedAt: now };
    });
  }

  getSessionBinding(sessionId: string): SessionExecutionBinding | null {
    const row = this.db.prepare('SELECT * FROM session_execution_bindings WHERE session_id = ?')
      .get(id(sessionId)) as BindingRow | undefined;
    if (!row) return null;
    if (row.schema_version !== SCHEMA_VERSION) return fail();
    const selection = parseAgentExecutionSelection(parseJson(row.selection_json));
    const agentId = id(row.agent_id);
    const expectedSessionKey = sessionKey(row.expected_session_key, agentId);
    if (expectedSessionKey !== buildCoworkSessionKey(id(row.session_id), agentId)) {
      return fail(ErrorCode.BindingConflict);
    }
    const preparationState = state(row.preparation_state);
    const nativeBinding = row.native_binding_json === null ? null
      : this.parseConfirmation(parseJson(row.native_binding_json), selection, expectedSessionKey);
    const preparedModelRef = row.prepared_model_ref === null ? null
      : this.validatePreparedModelRef(row.prepared_model_ref, selection);
    if (nativeBinding && preparedModelRef !== null && nativeBinding.modelRef !== preparedModelRef)
      return fail(ErrorCode.BindingConflict);
    if (preparationState === SessionExecutionPreparationState.Confirmed && !nativeBinding) return fail();
    return {
      sessionId: id(row.session_id), agentId, expectedSessionKey, selection, origin: origin(row.origin),
      sourceRevision: row.source_revision === null ? null : integer(row.source_revision, 0),
      state: preparationState, nativeBinding, preparedModelRef,
      ...(row.required_policy_owner_id === null ? {} : { requiredPolicyOwnerId: policyOwnerId(row.required_policy_owner_id) }),
      revision: integer(row.revision, 1), createdAt: integer(row.created_at, 0),
      updatedAt: integer(row.updated_at, 0),
    };
  }

  createSessionBinding(input: CreateSessionExecutionBindingInput): SessionExecutionBinding {
    return this.transaction(() => {
      const sessionId = id(input.sessionId);
      const agentId = id(input.agentId);
      const expectedSessionKey = sessionKey(input.expectedSessionKey, agentId);
      if (expectedSessionKey !== buildCoworkSessionKey(sessionId, agentId)) {
        return fail(ErrorCode.BindingConflict);
      }
      const selection = parseAgentExecutionSelection(input.selection);
      const selectionOrigin = origin(input.origin);
      const sourceRevision = input.sourceRevision == null ? null : integer(input.sourceRevision, 0);
      const requiredPolicyOwnerId = input.requiredPolicyOwnerId === undefined ? undefined : policyOwnerId(input.requiredPolicyOwnerId);
      let preparedModelRef: string | null = null;
      if (input.preparedModelRef !== undefined) {
        if (!requiredPolicyOwnerId || selection.runtimeId === AgentExecutionRuntimeId.OpenClaw ||
            selection.authProfileRef) return fail(ErrorCode.BindingConflict);
        preparedModelRef = this.validatePreparedModelRef(input.preparedModelRef, selection);
      }
      const session = this.db.prepare('SELECT agent_id FROM cowork_sessions WHERE id = ?')
        .get(sessionId) as { agent_id: string } | undefined;
      if (!session || session.agent_id !== agentId) return fail(ErrorCode.SessionUnavailable);
      const existing = this.getSessionBinding(sessionId);
      if (existing) {
        if (existing.agentId !== agentId || existing.expectedSessionKey !== expectedSessionKey ||
          !same(existing.selection, selection) ||
          existing.origin !== selectionOrigin || existing.sourceRevision !== sourceRevision ||
          (preparedModelRef !== null && existing.preparedModelRef !== preparedModelRef) ||
          existing.requiredPolicyOwnerId !== requiredPolicyOwnerId) {
          return fail(ErrorCode.BindingConflict);
        }
        return existing;
      }
      const now = Date.now();
      this.db.prepare(`INSERT INTO session_execution_bindings
        (session_id, agent_id, expected_session_key, schema_version, selection_json, origin, source_revision,
          preparation_state, native_binding_json, prepared_model_ref, required_policy_owner_id, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 1, ?, ?)`).run(
        sessionId, agentId, expectedSessionKey, SCHEMA_VERSION, JSON.stringify(selection), selectionOrigin,
        sourceRevision, SessionExecutionPreparationState.Preparing, preparedModelRef, requiredPolicyOwnerId ?? null, now, now,
      );
      return this.getSessionBinding(sessionId)!;
    });
  }

  updateSessionBinding(input: UpdateSessionExecutionBindingInput): SessionExecutionBinding {
    return this.transaction(() => {
      const existing = this.getSessionBinding(input.sessionId);
      if (!existing) return fail(ErrorCode.SessionUnavailable);
      if (integer(input.expectedRevision, 1) !== existing.revision) return fail(ErrorCode.RevisionConflict);
      const nextState = state(input.state);
      const nativeBinding = input.nativeBinding === undefined ? existing.nativeBinding
        : this.parseConfirmation(input.nativeBinding, existing.selection, existing.expectedSessionKey);
      const preparedModelRef = input.preparedModelRef === undefined
        ? existing.preparedModelRef ?? nativeBinding?.modelRef ?? null
        : this.validatePreparedModelRef(input.preparedModelRef, existing.selection);
      if ((existing.preparedModelRef && existing.preparedModelRef !== preparedModelRef) ||
        (nativeBinding && nativeBinding.modelRef !== preparedModelRef)) return fail(ErrorCode.BindingConflict);
      if (existing.nativeBinding && !same(existing.nativeBinding, nativeBinding)) {
        return fail(ErrorCode.BindingConflict);
      }
      if ((nextState === SessionExecutionPreparationState.Confirmed && !nativeBinding) ||
        (existing.state === SessionExecutionPreparationState.Unknown &&
          nextState !== SessionExecutionPreparationState.Unknown &&
          nextState !== SessionExecutionPreparationState.Confirmed) ||
        (nextState === SessionExecutionPreparationState.Preparing &&
          (nativeBinding !== null || (existing.state !== SessionExecutionPreparationState.Preparing &&
            existing.state !== SessionExecutionPreparationState.Blocked)))) return fail();
      if (existing.state === nextState && same(existing.nativeBinding, nativeBinding) &&
        existing.preparedModelRef === preparedModelRef) return existing;
      const revision = integer(existing.revision + 1, 1);
      this.db.prepare(`UPDATE session_execution_bindings SET preparation_state=?,
        native_binding_json=?, prepared_model_ref=?, revision=?, updated_at=? WHERE session_id=? AND revision=?`).run(
        nextState, nativeBinding === null ? null : JSON.stringify(nativeBinding), preparedModelRef, revision,
        Date.now(), existing.sessionId, existing.revision,
      );
      return this.getSessionBinding(existing.sessionId)!;
    });
  }

  private parseConfirmation(
    value: unknown, selection: AgentExecutionSelection, expectedSessionKey: string,
  ): ExecutionBindingConfirmation {
    const binding = parseExecutionBindingConfirmationShape(value);
    if (binding.runtimeId !== selection.runtimeId || binding.sessionKey !== expectedSessionKey) {
      return fail(ErrorCode.BindingConflict);
    }
    this.validatePreparedModelRef(binding.modelRef, selection);
    return binding;
  }

  private validatePreparedModelRef(value: unknown, selection: AgentExecutionSelection): string {
    if (typeof value !== 'string' || value.length > 1024 || !/^[^\s/]+\/[^\s\u0000-\u001f\u007f]+$/u.test(value))
      return fail(ErrorCode.BindingConflict);
    const model = selection.model;
    if ((model.kind === RuntimeModelKind.Provider && value !== model.ref) ||
      (model.kind === RuntimeModelKind.Native && value !== `${selection.runtimeId}/${model.id}`) ||
      (selection.runtimeId !== AgentExecutionRuntimeId.OpenClaw &&
        !value.startsWith(`${selection.runtimeId}/`))) {
      return fail(ErrorCode.BindingConflict);
    }
    return value;
  }
}
