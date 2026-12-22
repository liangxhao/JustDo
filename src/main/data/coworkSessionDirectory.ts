import type Database from 'better-sqlite3';

import type { HistorySessionBinding } from '../../shared/app/startup/history';
import type { SessionDirectoryEntry } from '../../shared/cowork/sessionDirectory';
import { CoworkSessionSource, isSupportedSessionSource } from '../../shared/cowork/sessionSource';
import {
  type ExternalSessionClientKind,
  type ExternalSessionMetadata,
  ExternalSessionSource,
  type ExternalSessionStatus,
} from '../../shared/integrations/externalSession';
import { isCustodySessionKey } from '../openclaw/sessions/openclawSessionKeys';
import type { CoworkSessionSummary } from './coworkStore';

interface SessionProjectionRow {
  id: string;
  title?: string;
  status: SessionDirectoryEntry['status'];
  pinned: number;
  agent_id: string | null;
  group_id: string | null;
  cwd: string;
  source: string | null;
  native_session_key: string | null;
  created_at: number;
  updated_at: number;
  external_source: ExternalSessionMetadata['origin'] | null;
  external_client_kind: ExternalSessionClientKind | null;
  external_status: ExternalSessionStatus | null;
  external_session_key: string | null;
  history_session_key: string | null;
  history_native_session_id?: string;
  history_availability?: HistorySessionBinding['availability'];
  branch_pending?: number;
  hidden_from_session_list: number;
}

export const SESSION_PENDING_FIRST_SEND_KEY_PREFIX = 'sessionPendingFirstSend:';

export interface SessionProjectionFilters {
  excludeNativeChildren?: boolean;
  excludePendingFirstSend?: boolean;
}

interface ProjectionOptions extends SessionProjectionFilters {
  agentId?: string;
  sessionIds?: string[];
  summaries?: boolean;
}

const completeProjectionSchemas = new WeakSet<Database.Database>();

const readProjectionTables = (db: Database.Database) => {
  if (completeProjectionSchemas.has(db)) return { external: true, history: true };
  // The production schema owns both tables. Small store fixtures may omit them.
  const tables = new Set(
    (
      db
        .prepare(
          `SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN ('cowork_external_sessions', 'history_session_bindings')`,
        )
        .all() as { name: string }[]
    ).map(row => row.name),
  );
  const external = tables.has('cowork_external_sessions');
  const history = tables.has('history_session_bindings');
  if (external && history) completeProjectionSchemas.add(db);
  return { external, history };
};

/** A bounded number of SQL queries, independent of the number of sessions returned. */
const readProjection = (
  db: Database.Database,
  { agentId, sessionIds, summaries = false, excludeNativeChildren, excludePendingFirstSend }: ProjectionOptions,
): SessionProjectionRow[] => {
  if (sessionIds?.length === 0) return [];
  const { external, history } = readProjectionTables(db);
  // Agent Team owns these optional tables. Read existing membership even while
  // the plugin is inactive. A later directory read can see newly created tables.
  const hasCollaborationTables = !summaries && Boolean(db.prepare(
    `SELECT COUNT(*) FROM sqlite_master
    WHERE type = 'table' AND name IN ('collaboration_members', 'collaboration_rooms')
    HAVING COUNT(*) = 2`,
  ).get());
  const predicates: string[] = [];
  const parameters: string[] = [];
  if (excludeNativeChildren) predicates.push('session.native_parent_session_id IS NULL');
  if (excludePendingFirstSend)
    predicates.push(`NOT EXISTS (SELECT 1 FROM cowork_config AS config
      WHERE config.key = '${SESSION_PENDING_FIRST_SEND_KEY_PREFIX}' || session.id)`);
  if (agentId) {
    predicates.push('session.agent_id = ?');
    parameters.push(agentId);
  }
  if (sessionIds) {
    predicates.push(`session.id IN (${sessionIds.map(() => '?').join(',')})`);
    parameters.push(...sessionIds);
  }
  return db
    .prepare(
      `SELECT session.id, session.status, session.pinned, session.agent_id,
      session.group_id, session.cwd, session.source, session.native_session_key,
      session.created_at, session.updated_at,
      ${external ? 'external.source' : 'NULL'} AS external_source,
      ${external ? 'external.client_kind' : 'NULL'} AS external_client_kind,
      ${external ? 'external.status' : 'NULL'} AS external_status,
      ${external ? 'external.openclaw_session_key' : 'NULL'} AS external_session_key,
      ${history ? 'history.session_key' : 'NULL'} AS history_session_key,
      ${hasCollaborationTables ? `EXISTS (
        SELECT 1 FROM collaboration_members AS member
        JOIN collaboration_rooms AS room ON room.id = member.room_id
        WHERE member.session_id = session.id AND room.anchor_session_id <> session.id
      )` : '0'} AS hidden_from_session_list
      ${
        summaries
          ? `, session.title,
        ${history ? 'history.native_session_id' : 'NULL'} AS history_native_session_id,
        ${history ? 'history.availability' : 'NULL'} AS history_availability,
        EXISTS (SELECT 1 FROM cowork_config AS config
          WHERE config.key = 'sessionBranchPending:' || session.id) AS branch_pending`
          : ''
      }
    FROM cowork_sessions AS session
    ${
      external
        ? `LEFT JOIN cowork_external_sessions AS external
      ON external.cowork_session_id = session.id
      AND external.source IN ('${ExternalSessionSource.Cli}', '${ExternalSessionSource.HistoricalAppServer}')`
        : ''
    }
    ${history ? 'LEFT JOIN history_session_bindings AS history ON history.session_id = session.id' : ''}
    ${predicates.length ? `WHERE ${predicates.join(' AND ')}` : ''}
    ORDER BY session.pinned DESC, session.updated_at DESC, session.id ASC`,
    )
    .all(...parameters) as SessionProjectionRow[];
};

const isVisible = (row: SessionProjectionRow): boolean =>
  isSupportedSessionSource(row.source) &&
  ![row.native_session_key, row.history_session_key, row.external_session_key].some(
    isCustodySessionKey,
  );

const mapDirectoryEntry = (row: SessionProjectionRow): SessionDirectoryEntry => {
  const nativeSessionKey = row.native_session_key || row.history_session_key;
  return {
    id: row.id,
    status: row.status,
    pinned: Boolean(row.pinned),
    agentId: row.agent_id || 'main',
    groupId: row.group_id,
    cwd: row.cwd,
    ...(row.source === CoworkSessionSource.ChromeExtension ? { source: row.source } : {}),
    ...(nativeSessionKey ? { nativeSessionKey } : {}),
    ...(row.hidden_from_session_list ? { hiddenFromSessionList: true as const } : {}),
    ...(row.external_source && row.external_status
      ? {
          external: {
            origin: row.external_source,
            ...(row.external_client_kind ? { clientKind: row.external_client_kind } : {}),
            readOnly: true as const,
            status: row.external_status,
            sessionKey: row.external_session_key ?? '',
          },
        }
      : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

export const readSessionDirectory = (
  db: Database.Database,
  agentId?: string,
  options?: SessionProjectionFilters,
): SessionDirectoryEntry[] =>
  readProjection(db, { agentId, ...options }).filter(isVisible).map(mapDirectoryEntry);

export const readSessionSummaryProjection = (
  db: Database.Database,
  options: Omit<ProjectionOptions, 'summaries'> = {},
): CoworkSessionSummary[] =>
  readProjection(db, { ...options, summaries: true })
    .filter(isVisible)
    .map(row => ({
      ...mapDirectoryEntry(row),
      agentId: row.agent_id || 'main',
      groupId: row.group_id,
      title: row.title ?? '',
      ...(row.branch_pending ? { branchCreationPending: true } : {}),
      ...(row.history_session_key
        ? {
            historyBinding: {
              sessionKey: row.history_session_key,
              nativeSessionId: row.history_native_session_id!,
              availability: row.history_availability!,
            },
          }
        : {}),
    }));
