import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import type { ScheduledTaskResult } from '../../shared/scheduledTask/types';
import {
  type GatewayRequestClient,
  listPersistedGatewaySessions,
} from '../engine/openclaw/subagentGateway';

interface SessionDeleteResult {
  archived?: string[];
}

interface SessionDescribeResult {
  session?: Record<string, unknown> | null;
}

export interface OpenClawCronRunCleanupDeps {
  getGatewayClient: () => GatewayRequestClient | null;
  ensureGatewayReady: () => Promise<void>;
  getStateDir: () => string;
  getRuntimeRoot: () => string | null;
  getDatabase: () => Database.Database;
  clearSessionApprovalGrants?: (sessionKey: string) => void;
}

interface CronTaskRunRow {
  task_id: string;
  run_id: string | null;
  started_at: number | null;
  ended_at: number;
  detail_json: string | null;
}

interface CronTaskRunDetail {
  kind?: unknown;
  storeKey?: unknown;
  runId?: unknown;
  runAtMs?: unknown;
}

const MAX_SESSION_TREE_SIZE = 1000;

export class OpenClawCronRunCleanupService {
  constructor(private readonly deps: OpenClawCronRunCleanupDeps) {}

  async deleteResultArtifacts(result: ScheduledTaskResult): Promise<void> {
    this.deletePendingArchivedTranscripts(result.id);
    const runSession = this.getCronRunSessionIdentity(result);
    if (runSession) {
      const client = await this.client();
      await this.deletePersistedSessionTree(
        client,
        result.id,
        runSession.sessionKey,
        runSession.sessionId,
      );
    }
    this.deleteCronTaskRunHistory(result);
    this.clearPendingArchivedTranscripts(result.id);
  }

  private getCronRunSessionIdentity(
    result: ScheduledTaskResult,
  ): { sessionKey: string; sessionId: string } | null {
    const sessionKey = result.sessionKey?.trim();
    const sessionId = result.sessionId?.trim();
    const taskId = result.taskId.trim();
    if (!sessionKey || !sessionId || !taskId || sessionId.includes(':') || taskId.includes(':')) {
      return null;
    }

    const expectedSuffix = `:cron:${taskId}:run:${sessionId}`;
    if (!sessionKey.endsWith(expectedSuffix)) return null;
    const agentPrefix = sessionKey.slice(0, -expectedSuffix.length);
    if (!/^agent:[^:]+$/u.test(agentPrefix)) return null;
    return { sessionKey, sessionId };
  }

  private async client(): Promise<GatewayRequestClient> {
    let client = this.deps.getGatewayClient();
    if (!client) {
      await this.deps.ensureGatewayReady();
      client = this.deps.getGatewayClient();
    }
    if (!client) throw new Error('OpenClaw gateway is unavailable');
    return client;
  }

  private async deletePersistedSessionTree(
    client: GatewayRequestClient,
    runId: string,
    rootSessionKey: string,
    rootSessionId: string,
  ): Promise<void> {
    const root = await this.describeSession(client, rootSessionKey);
    if (!root || root.sessionId !== rootSessionId) return;

    const childrenByParent = new Map<string, Set<string>>();
    const discovered = new Map<string, { sessionId: string; parent: string }>();
    for (const row of await listPersistedGatewaySessions(client)) {
      const key = typeof row.key === 'string' ? row.key.trim() : '';
      // Native control lineage owns cleanup. parentSessionKey is navigation only
      // and may still reference this run after a child changes control owners.
      const parent = typeof row.spawnedBy === 'string' ? row.spawnedBy.trim() : '';
      if (!key || !parent) continue;
      discovered.set(key, {
        sessionId: typeof row.sessionId === 'string' ? row.sessionId.trim() : '',
        parent,
      });
      const children = childrenByParent.get(parent);
      if (children) children.add(key);
      else childrenByParent.set(parent, new Set([key]));
    }

    const deletionOrder: string[] = [];
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const visit = (sessionKey: string): void => {
      if (visited.has(sessionKey)) return;
      if (visiting.has(sessionKey)) throw new Error('OpenClaw session tree contains a cycle');
      if (visited.size + visiting.size >= MAX_SESSION_TREE_SIZE) {
        throw new Error('OpenClaw session tree is too large to delete safely');
      }
      visiting.add(sessionKey);
      for (const childKey of childrenByParent.get(sessionKey) ?? []) visit(childKey);
      visiting.delete(sessionKey);
      visited.add(sessionKey);
      deletionOrder.push(sessionKey);
    };
    visit(rootSessionKey);

    for (const sessionKey of deletionOrder) {
      const session = await this.describeSession(client, sessionKey);
      if (!session) continue;
      if (sessionKey === rootSessionKey && session.sessionId !== rootSessionId) return;
      if (sessionKey !== rootSessionKey) {
        const expected = discovered.get(sessionKey);
        if (
          !expected?.sessionId ||
          session.sessionId !== expected.sessionId ||
          session.spawnedBy !== expected.parent
        )
          throw new Error('OpenClaw descendant ownership changed during cleanup');
      }
      const deleted = await client.request<SessionDeleteResult>('sessions.delete', {
        key: sessionKey,
        deleteTranscript: true,
        expectedSessionId: session.sessionId,
        ...(session.lifecycleRevision
          ? { expectedLifecycleRevision: session.lifecycleRevision }
          : {}),
        ...(session.updatedAt !== undefined ? { expectedSessionUpdatedAt: session.updatedAt } : {}),
      });
      this.deps.clearSessionApprovalGrants?.(sessionKey);
      const archivedPaths = (deleted.archived ?? []).filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0,
      );
      if (archivedPaths.length > 0) {
        this.addPendingArchivedTranscripts(runId, archivedPaths);
        this.deletePendingArchivedTranscripts(runId);
      }
    }
  }

  private deleteArchivedTranscript(archivedPath: string): void {
    const stateDir = path.resolve(this.deps.getStateDir());
    const agentsDir = path.join(stateDir, 'agents');
    const resolvedPath = path.resolve(archivedPath);
    const relativePath = path.relative(agentsDir, resolvedPath);
    if (
      !relativePath ||
      relativePath.startsWith('..') ||
      path.isAbsolute(relativePath) ||
      !path.basename(resolvedPath).includes('.deleted.')
    ) {
      throw new Error('OpenClaw returned an unsafe archived transcript path');
    }
    fs.rmSync(resolvedPath, { force: true });
  }

  private readPendingArchivedTranscripts(runId: string): string[] {
    const row = this.deps
      .getDatabase()
      .prepare('SELECT archived_paths_json FROM scheduled_task_result_cleanup WHERE run_id = ?')
      .get(runId) as { archived_paths_json: string } | undefined;
    if (!row) return [];
    try {
      const parsed = JSON.parse(row.archived_paths_json) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter((value): value is string => typeof value === 'string' && !!value.trim())
        : [];
    } catch {
      throw new Error('Scheduled task cleanup state is invalid');
    }
  }

  private addPendingArchivedTranscripts(runId: string, archivedPaths: string[]): void {
    const paths = [...new Set([...this.readPendingArchivedTranscripts(runId), ...archivedPaths])];
    this.deps
      .getDatabase()
      .prepare(
        `INSERT INTO scheduled_task_result_cleanup (run_id, archived_paths_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           archived_paths_json = excluded.archived_paths_json,
           updated_at = excluded.updated_at`,
      )
      .run(runId, JSON.stringify(paths), Date.now());
  }

  private deletePendingArchivedTranscripts(runId: string): void {
    const pendingPaths = this.readPendingArchivedTranscripts(runId);
    for (let index = 0; index < pendingPaths.length; index += 1) {
      this.deleteArchivedTranscript(pendingPaths[index]);
      const remaining = pendingPaths.slice(index + 1);
      if (remaining.length === 0) this.clearPendingArchivedTranscripts(runId);
      else {
        this.deps
          .getDatabase()
          .prepare(
            'UPDATE scheduled_task_result_cleanup SET archived_paths_json = ?, updated_at = ? WHERE run_id = ?',
          )
          .run(JSON.stringify(remaining), Date.now(), runId);
      }
    }
  }

  private clearPendingArchivedTranscripts(runId: string): void {
    this.deps
      .getDatabase()
      .prepare('DELETE FROM scheduled_task_result_cleanup WHERE run_id = ?')
      .run(runId);
  }

  private deleteCronTaskRunHistory(result: ScheduledTaskResult): void {
    const stateDir = path.resolve(this.deps.getStateDir());
    const databasePath = path.join(stateDir, 'state', 'openclaw.sqlite');
    if (!fs.existsSync(databasePath)) {
      throw new Error('OpenClaw state database is unavailable');
    }
    const startedAt = Date.parse(result.startedAt);
    if (!Number.isFinite(startedAt)) {
      throw new Error('Scheduled task result has an invalid start timestamp');
    }

    const db = new Database(databasePath);
    try {
      db.pragma('busy_timeout = 5000');
      const candidates = this.findCronTaskRunRows(db, stateDir, result, startedAt);
      if (candidates.length === 0) return;
      if (candidates.length > 1) {
        throw new Error('OpenClaw cron task history is ambiguous');
      }

      const row = candidates[0];
      db.transaction(() => {
        db.prepare('DELETE FROM task_delivery_state WHERE task_id = ?').run(row.task_id);
        const deleted = db
          .prepare(
            `DELETE FROM task_runs
             WHERE task_id = ?
               AND runtime = 'cron'
               AND source_id = ?
               AND ended_at IS NOT NULL
               AND started_at IS ?
               AND ended_at IS ?
               AND run_id IS ?
               AND detail_json IS ?`,
          )
          .run(row.task_id, result.taskId, row.started_at, row.ended_at, row.run_id, row.detail_json);
        if (deleted.changes !== 1) {
          throw new Error('OpenClaw cron task history changed during deletion');
        }
        if (this.tableExists(db, 'execution_owner_lifecycle_bindings')) {
          db.prepare(
            "DELETE FROM execution_owner_lifecycle_bindings WHERE owner_kind = 'task' AND owner_id = ?",
          ).run(row.task_id);
        }
      })();
    } finally {
      db.close();
    }
  }

  private findCronTaskRunRows(
    db: Database.Database,
    stateDir: string,
    run: ScheduledTaskResult,
    startedAt: number,
  ): CronTaskRunRow[] {
    const storeKey = this.readCronStoreKey(db, stateDir);
    const finishedAt = Date.parse(run.finishedAt ?? '');
    const rows = db.prepare(
      `SELECT task_id, run_id, started_at, ended_at, detail_json
       FROM task_runs
       WHERE runtime = 'cron'
         AND source_id = ?
         AND ended_at IS NOT NULL`,
    ).all(run.taskId) as CronTaskRunRow[];
    const exact: CronTaskRunRow[] = [];
    const timestampMatches: CronTaskRunRow[] = [];
    const usesTimestampId = run.id === `${run.taskId}:${startedAt}`;
    for (const row of rows) {
      const detail = this.parseCronTaskRunDetail(row.detail_json);
      if (detail?.kind !== 'cron-run' || detail.storeKey !== storeKey) continue;
      // cron.runs reports detail.runAtMs when present, otherwise the receipt's end.
      const wireStart = typeof detail.runAtMs === 'number' ? detail.runAtMs : row.ended_at;
      if (wireStart !== startedAt) continue;
      if (Object.hasOwn(detail, 'runId')) {
        if (typeof detail.runId === 'string' && detail.runId.trim() === run.id) exact.push(row);
      } else if (row.run_id === run.id) {
        exact.push(row);
      } else if (usesTimestampId && row.ended_at === finishedAt) {
        timestampMatches.push(row);
      }
    }
    return exact.length > 0 ? exact : timestampMatches;
  }

  private readCronStoreKey(db: Database.Database, stateDir: string): string {
    const defaultKey = path.resolve(stateDir, 'cron', 'jobs.json');
    const settings = db.prepare(
      `SELECT state_key, value_json FROM config_machine_state
       WHERE state_key IN ('cron.store', 'cron.defaultStoreKey')`,
    ).all() as { state_key: string; value_json: string }[];
    const read = (name: string): string | undefined => {
      const row = settings.find(setting => setting.state_key === name);
      const value: unknown = row && JSON.parse(row.value_json);
      return typeof value === 'string' && value.length > 0 ? value : undefined;
    };
    const configured = read('cron.store')?.trim();
    if (configured) {
      const tilde = /^~(?=$|[\\/])/u;
      const expanded = configured.replace(tilde, () => {
        const home = process.env.HOME?.trim() || process.env.USERPROFILE?.trim() || os.homedir();
        return process.env.OPENCLAW_HOME?.trim().replace(tilde, () => home) || home;
      });
      const cwd = path.isAbsolute(expanded) ? '' : this.deps.getRuntimeRoot();
      if (cwd === null) throw new Error('OpenClaw cron store selection is unavailable');
      const selected = path.resolve(cwd, expanded);
      if (selected !== defaultKey) return selected;
    }
    // Native schema maintenance can bind a prior absolute key after state relocation.
    return read('cron.defaultStoreKey') ?? defaultKey;
  }

  private async describeSession(
    client: GatewayRequestClient,
    sessionKey: string,
  ): Promise<{
    sessionId: string;
    spawnedBy?: string;
    lifecycleRevision?: string;
    updatedAt?: number;
  } | null> {
    const described = await client.request<SessionDescribeResult>('sessions.describe', {
      key: sessionKey,
    });
    const session = described.session;
    if (!session) return null;
    const sessionId = typeof session.sessionId === 'string' ? session.sessionId.trim() : '';
    if (!sessionId) throw new Error('OpenClaw session identity is unavailable');
    const lifecycleRevision =
      typeof session.lifecycleRevision === 'string' ? session.lifecycleRevision.trim() : '';
    const updatedAt =
      typeof session.updatedAt === 'number' &&
      Number.isFinite(session.updatedAt) &&
      session.updatedAt >= 0
        ? session.updatedAt
        : undefined;
    return {
      sessionId,
      ...(typeof session.spawnedBy === 'string' ? { spawnedBy: session.spawnedBy.trim() } : {}),
      ...(lifecycleRevision ? { lifecycleRevision } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
  }

  private parseCronTaskRunDetail(value: string | null): CronTaskRunDetail | null {
    if (!value) return null;
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as CronTaskRunDetail)
        : null;
    } catch {
      return null;
    }
  }

  private tableExists(db: Database.Database, tableName: string): boolean {
    return Boolean(
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ? LIMIT 1")
        .get(tableName),
    );
  }
}
