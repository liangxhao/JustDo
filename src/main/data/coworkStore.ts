import Database from 'better-sqlite3';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';

import type { AgentExecutionIntent } from '../../../plugins/sdk/app-plugin-sdk/agent-execution';
import {
  AgentExecutionRuntimeId,
  type AgentExecutionSelection,
  AgentExecutionSelectionOrigin,
  parseAgentExecutionSelection,
  RuntimeModelKind,
} from '../../shared/agents/agentExecutionSelection';
import { normalizeOpenClawAgentId } from '../../shared/agents/agentId';
import {
  type AgentRuntimeSettings,
  parseAgentRuntimeSettings,
  validateAgentRuntimeSettings,
} from '../../shared/agents/agentRuntimeSettings';
import {
  type Agent,
  type AgentProfileInput,
  MAIN_USER_AGENT_ID,
  normalizeAgentProfileExecutionSelection,
} from '../../shared/agents/agents';
import {
  getRuntimeAgentTarget,
  hasRuntimeAgentRowIdentity,
  isReservedRuntimeAgentId,
  projectRuntimeAgents,
  type RuntimeAgent,
  runtimeAgentRowIdentity,
} from '../../shared/agents/runtimeAgents';
import type { HistorySessionBinding } from '../../shared/app/startup/history';
import type { AutomaticErrorRetryRunMetadata } from '../../shared/cowork/automaticErrorRetry';
import {
  DEFAULT_MAX_RETAINED_DISPLAY_TABS,
  normalizeMaxRetainedDisplayTabs,
} from '../../shared/cowork/displayTabRetention';
import {
  type CoworkPlanHandoff,
  CoworkPlanHandoffState,
  type CreateCoworkPlanHandoffInput,
  type TransitionCoworkPlanHandoffInput,
} from '../../shared/cowork/interactions/planHandoff';
import {
  SESSION_SUMMARY_BATCH_LIMIT,
  type SessionDirectoryEntry,
} from '../../shared/cowork/sessionDirectory';
import {
  GoalExecutionPhase,
  type GoalExecutionSnapshot,
  normalizeMaxGoalContinuationTurns,
} from '../../shared/cowork/sessionGoal';
import { buildCoworkSessionKey } from '../../shared/cowork/sessionKey';
import type {
  BeginSessionRunInput,
  RunExecutionTiming,
  SessionRunState,
  SessionRunTiming,
} from '../../shared/cowork/sessionRun';
import { CoworkSessionSource, isSupportedSessionSource } from '../../shared/cowork/sessionSource';
import { TASK_WORKSPACE_DIRECTORY } from '../../shared/cowork/taskWorkspace';
import {
  type ExternalAgentSettings,
  parseExternalAgentSettings,
  validateExternalAgentSettings,
} from '../../shared/integrations/externalAgents';
import {
  type ExternalSessionMetadata,
  ExternalSessionSource,
  type ExternalSessionStatus,
} from '../../shared/integrations/externalSession';
import { DEFAULT_WORKSPACE_DIRECTORY_NAME } from '../../shared/productMetadata';
import { rewriteOpenClawModelProviderId } from '../../shared/providers';
import {
  DEFAULT_PERMISSION_MODE,
  isPermissionMode,
  type PermissionMode,
  resolvePermissionMode,
} from '../../shared/security/approvals';
import { AgentExecutionStore } from '../agents/agentExecutionStore';
import { isCustodySessionKey } from '../openclaw/sessions/openclawSessionKeys';
import {
  readSessionDirectory,
  readSessionSummaryProjection,
  SESSION_PENDING_FIRST_SEND_KEY_PREFIX,
  type SessionProjectionFilters,
} from './coworkSessionDirectory';

// Default working directory for new users
export const getDefaultWorkingDirectory = (): string => {
  const developmentWorkspace =
    process.env.NODE_ENV === 'development' ? process.env.JUSTDO_DEV_WORKSPACE_DIR : undefined;
  if (developmentWorkspace && path.isAbsolute(developmentWorkspace)) return developmentWorkspace;
  return path.join(os.homedir(), DEFAULT_WORKSPACE_DIRECTORY_NAME, 'project');
};

const GOAL_EXECUTION_CONFIG_PREFIX = 'goalExecution:';
const SESSION_BRANCH_PENDING_CONFIG_PREFIX = 'sessionBranchPending:';
const AGENT_RUNTIME_SETTINGS_CONFIG_KEY = 'agentRuntimeSettings:v1';
const EXTERNAL_AGENT_SETTINGS_CONFIG_KEY = 'externalAgentSettings:v1';

const normalizeRecentWorkspacePath = (cwd: string): string => {
  const resolved = path.resolve(cwd);
  const marker = `${path.sep}${TASK_WORKSPACE_DIRECTORY}${path.sep}`;
  const markerIndex = resolved.lastIndexOf(marker);
  if (markerIndex > 0) {
    return resolved.slice(0, markerIndex);
  }
  return resolved;
};

// Types mirroring src/types/cowork.ts for main process use
export type CoworkSessionStatus = 'idle' | 'running' | 'completed' | 'error';
export type CoworkExecutionMode = 'local' | 'sandbox';

const normalizeCoworkExecutionModeValue = (value: unknown): CoworkExecutionMode =>
  value === 'sandbox' ? 'sandbox' : 'local';
export type CoworkAgentEngine = 'openclaw';

export type { Agent } from '../../shared/agents/agents';

export interface UpdateAgentRequest {
  name?: string;
  description?: string;
  systemPrompt?: string;
  identity?: string;
  model?: string;
  icon?: string;
  skillIds?: string[];
  enabled?: boolean;
}

export interface ModelProviderRefRenameResult {
  agents: number;
  sessions: number;
  runtimeSettings: number;
}

const COWORK_AGENT_ENGINE = 'openclaw';

function normalizeCoworkAgentEngineValue(value?: string | null): CoworkAgentEngine {
  if (value === COWORK_AGENT_ENGINE || value === 'openclaw') {
    return value;
  }
  return COWORK_AGENT_ENGINE;
}

export interface CoworkSession {
  historyBinding?: HistorySessionBinding;
  id: string;
  title: string;
  status: CoworkSessionStatus;
  pinned: boolean;
  groupId?: string | null;
  cwd: string;
  executionMode: CoworkExecutionMode;
  permissionMode: PermissionMode;
  activeSkillIds: string[];
  agentId: string;
  modelRef?: string;
  executionSelection?: AgentExecutionSelection;
  branchCreationPending?: boolean;
  handoffSource?: import('../../shared/agents/agents').AgentHandoffSource;
  forkSource?: CoworkSessionForkSource;
  external?: ExternalSessionMetadata;
  source?: CoworkSessionSource;
  nativeSessionKey?: string;
  nativeParentSessionId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CoworkSessionForkSource {
  sessionId?: string;
  title: string;
  entryId: string;
}

export interface CoworkSessionSummary {
  historyBinding?: HistorySessionBinding;
  branchCreationPending?: boolean;
  nativeSessionKey?: string;
  id: string;
  title: string;
  status: CoworkSessionStatus;
  pinned: boolean;
  groupId: string | null;
  cwd?: string;
  agentId: string;
  external?: ExternalSessionMetadata;
  source?: CoworkSessionSource;
  createdAt: number;
  updatedAt: number;
}

export interface CoworkConfig {
  showWorktreeCheckbox?: boolean;
  allowMainAgentSwitch?: boolean;
  workingDirectory: string;
  executionMode: CoworkExecutionMode;
  sandboxNetworkEnabled: boolean;
  agentEngine: CoworkAgentEngine;
  permissionMode: PermissionMode;
  maxGoalContinuationTurns: number;
  maxRetainedDisplayTabs: number;
}

export type CoworkConfigUpdate = Partial<
  Pick<
    CoworkConfig,
    | 'showWorktreeCheckbox'
    | 'workingDirectory'
    | 'allowMainAgentSwitch'
    | 'executionMode'
    | 'sandboxNetworkEnabled'
    | 'agentEngine'
    | 'permissionMode'
    | 'maxGoalContinuationTurns'
    | 'maxRetainedDisplayTabs'
  >
>;

interface SessionRunRow {
  id: string;
  session_id: string;
  client_turn_id: string;
  root_run_id: string | null;
  model_ref: string | null;
  automatic_error_retry: string | null;
  state: SessionRunState;
  started_at: number;
  accepted_at: number | null;
  ended_at: number | null;
  execution_started_at: number | null;
  execution_ended_at: number | null;
}

interface PlanHandoffRow {
  plan_id: string;
  session_id: string;
  planning_session_key: string;
  artifact_workspace_root: string;
  artifact_relative_path: string;
  artifact_sha256: string;
  artifact_byte_length: number;
  state: CoworkPlanHandoffState;
  implementation_session_key: string | null;
  implementation_gateway_session_id: string | null;
  implementation_run_id: string | null;
  error: string | null;
  presented_at: number;
  dispatch_started_at: number | null;
  admitted_at: number | null;
  resolved_at: number | null;
  failed_at: number | null;
  created_at: number;
  updated_at: number;
}

const parseAutomaticErrorRetryMetadata = (value: string | null): AutomaticErrorRetryRunMetadata | undefined => {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as AutomaticErrorRetryRunMetadata;
    if (typeof parsed.chainId !== 'string' || typeof parsed.sessionKey !== 'string' ||
      typeof parsed.nativeSessionId !== 'string' || !Number.isInteger(parsed.attempt) ||
      !Number.isInteger(parsed.maxContinuations) ||
      !['candidate', 'pending', 'superseded', 'final'].includes(parsed.disposition) ||
      (parsed.chainPhase !== undefined && parsed.chainPhase !== 'cancelled')) return undefined;
    return parsed;
  } catch { return undefined; }
};

const mapSessionRun = (row: SessionRunRow): SessionRunTiming => ({
  id: row.id,
  sessionId: row.session_id,
  clientTurnId: row.client_turn_id,
  ...(row.root_run_id ? { rootRunId: row.root_run_id } : {}),
  ...(row.model_ref ? { modelRef: row.model_ref } : {}),
  startedAt: row.started_at,
  ...(row.accepted_at === null ? {} : { acceptedAt: row.accepted_at }),
  ...(row.ended_at === null ? {} : { endedAt: row.ended_at }),
  ...(row.execution_started_at != null && row.execution_ended_at != null
    ? { executionTiming: { startedAt: row.execution_started_at, endedAt: row.execution_ended_at } }
    : {}),
  state: row.state,
  ...(parseAutomaticErrorRetryMetadata(row.automatic_error_retry)
    ? { automaticErrorRetry: parseAutomaticErrorRetryMetadata(row.automatic_error_retry) }
    : {}),
});

const mapPlanHandoff = (row: PlanHandoffRow): CoworkPlanHandoff => ({
  planId: row.plan_id,
  sessionId: row.session_id,
  planningSessionKey: row.planning_session_key,
  artifact: {
    sessionId: row.session_id,
    planId: row.plan_id,
    workspaceRoot: row.artifact_workspace_root,
    relativePath: row.artifact_relative_path,
    sha256: row.artifact_sha256,
    byteLength: row.artifact_byte_length,
  },
  state: row.state,
  ...(row.implementation_session_key
    ? { implementationSessionKey: row.implementation_session_key }
    : {}),
  ...(row.implementation_gateway_session_id
    ? { implementationGatewaySessionId: row.implementation_gateway_session_id }
    : {}),
  ...(row.implementation_run_id ? { implementationRunId: row.implementation_run_id } : {}),
  ...(row.error ? { error: row.error } : {}),
  presentedAt: row.presented_at,
  ...(row.dispatch_started_at === null ? {} : { dispatchStartedAt: row.dispatch_started_at }),
  ...(row.admitted_at === null ? {} : { admittedAt: row.admitted_at }),
  ...(row.resolved_at === null ? {} : { resolvedAt: row.resolved_at }),
  ...(row.failed_at === null ? {} : { failedAt: row.failed_at }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class ActiveSessionRunError extends Error {
  constructor(readonly accepted: boolean) {
    super('This session already has an active user run.');
  }
}

export class CoworkStore {
  private db: Database.Database;
  private executionSelectionStore?: AgentExecutionStore;

  constructor(db: Database.Database, private readonly runtimeAgentAdmission?: (agentId: string) => boolean) {
    this.db = db;
    if (this.getOne('SELECT name FROM sqlite_master WHERE type = ? AND name = ?', ['table', 'agents']) &&
        this.getOne('SELECT name FROM sqlite_master WHERE type = ? AND name = ?', ['table', 'cowork_config']))
      this.reconcileRuntimeAgentRows(this.getExternalAgentSettings());
  }

  get executionSelections(): AgentExecutionStore {
    return this.executionSelectionStore ?? this.cacheExecutionSelections(new AgentExecutionStore(this.db));
  }

  private getExistingExecutionSelections(includeSessionBindings = false): AgentExecutionStore | undefined {
    return this.executionSelectionStore ?? this.cacheExecutionSelections(AgentExecutionStore.openExisting(this.db, includeSessionBindings));
  }

  private cacheExecutionSelections<T extends AgentExecutionStore | undefined>(store: T): T {
    // A caller's outer transaction can still roll back the newly created tables.
    if (store && !this.db.inTransaction) this.executionSelectionStore = store;
    return store;
  }

  beginSessionRun(input: BeginSessionRunInput): SessionRunTiming {
    const existing = this.getSessionRunByClientTurnId(input.clientTurnId);
    if (existing) {
      if (existing.sessionId !== input.sessionId) {
        throw new Error('This client turn already belongs to another session.');
      }
      return existing;
    }

    const open = this.getOne<SessionRunRow>(
      'SELECT * FROM cowork_session_runs WHERE session_id = ? AND ended_at IS NULL',
      [input.sessionId],
    );
    if (open) {
      throw new ActiveSessionRunError(open.accepted_at !== null);
    }

    const id = uuidv4();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO cowork_session_runs
          (id, session_id, client_turn_id, root_run_id, model_ref, state, started_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)`,
      )
      .run(
        id,
        input.sessionId,
        input.clientTurnId,
        input.clientTurnId,
        input.modelRef?.trim() || null,
        input.startedAt,
        now,
        now,
      );
    return this.getSessionRun(id)!;
  }

  getSessionRun(id: string): SessionRunTiming | undefined {
    const row = this.getOne<SessionRunRow>('SELECT * FROM cowork_session_runs WHERE id = ?', [id]);
    return row ? mapSessionRun(row) : undefined;
  }

  setSessionRunAutomaticErrorRetry(
    clientTurnId: string,
    metadata: AutomaticErrorRetryRunMetadata,
  ): void {
    this.db.prepare(
      'UPDATE cowork_session_runs SET automatic_error_retry = ?, updated_at = ? WHERE client_turn_id = ?',
    ).run(JSON.stringify(metadata), Date.now(), clientTurnId);
  }

  getSessionRunByClientTurnId(clientTurnId: string): SessionRunTiming | undefined {
    const row = this.getOne<SessionRunRow>(
      'SELECT * FROM cowork_session_runs WHERE client_turn_id = ?',
      [clientTurnId],
    );
    return row ? mapSessionRun(row) : undefined;
  }

  getSessionRuns(sessionId: string): SessionRunTiming[] {
    return this.getAll<SessionRunRow>(
      'SELECT * FROM cowork_session_runs WHERE session_id = ? ORDER BY started_at, id',
      [sessionId],
    ).map(mapSessionRun);
  }

  getLatestSessionRun(sessionId: string): SessionRunTiming | undefined {
    const row = this.getOne<SessionRunRow>(
      'SELECT * FROM cowork_session_runs WHERE session_id = ? ORDER BY started_at DESC, id DESC LIMIT 1',
      [sessionId],
    );
    return row ? mapSessionRun(row) : undefined;
  }

  getActiveSessionRun(sessionId: string): SessionRunTiming | undefined {
    const row = this.getOne<SessionRunRow>(
      'SELECT * FROM cowork_session_runs WHERE session_id = ? AND ended_at IS NULL LIMIT 1',
      [sessionId],
    );
    return row ? mapSessionRun(row) : undefined;
  }

  hasOtherSessionRunWithRoot(sessionId: string, receiptId: string, rootRunId: string): boolean {
    return this.getOne<{ found: number }>(
      `SELECT 1 AS found FROM cowork_session_runs
       WHERE session_id = ? AND id <> ? AND (root_run_id = ? OR client_turn_id = ?)
       LIMIT 1`,
      [sessionId, receiptId, rootRunId, rootRunId],
    ) !== undefined;
  }

  copyTerminalSessionRuns(
    sourceSessionId: string,
    targetSessionId: string,
    nativeRunIds?: ReadonlySet<string>,
  ): number {
    let sourceRuns = this.getAll<SessionRunRow>(
      `SELECT * FROM cowork_session_runs
       WHERE session_id = ? AND ended_at IS NOT NULL
       ORDER BY started_at, id`,
      [sourceSessionId],
    );
    if (nativeRunIds !== undefined) {
      sourceRuns = sourceRuns.filter(run =>
        nativeRunIds.has(run.root_run_id ?? run.client_turn_id),
      );
    }
    if (sourceRuns.length === 0) return 0;

    const insert = this.db.prepare(
      `INSERT INTO cowork_session_runs
        (id, session_id, client_turn_id, root_run_id, model_ref, state,
         started_at, accepted_at, ended_at, execution_started_at, execution_ended_at,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const copy = this.db.transaction(() => {
      const now = Date.now();
      for (const run of sourceRuns) {
        const id = uuidv4();
        insert.run(
          id,
          targetSessionId,
          `justdo-${run.started_at}-${id}`,
          run.root_run_id,
          run.model_ref,
          run.state,
          run.started_at,
          run.accepted_at,
          run.ended_at,
          run.execution_started_at,
          run.execution_ended_at,
          now,
          now,
        );
      }
    });
    copy();
    return sourceRuns.length;
  }

  bindSessionRunRootRun(id: string, rootRunId: string): SessionRunTiming | undefined {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE cowork_session_runs
         SET execution_started_at = CASE WHEN root_run_id = @rootRunId THEN execution_started_at END,
             execution_ended_at = CASE WHEN root_run_id = @rootRunId THEN execution_ended_at END,
             root_run_id = @rootRunId, accepted_at = COALESCE(accepted_at, @now), updated_at = @now
         WHERE id = @id`,
      )
      .run({ rootRunId, now, id });
    return this.getSessionRun(id);
  }

  recordSessionRunExecutionTiming(
    sessionId: string,
    rootRunId: string,
    timing: RunExecutionTiming,
  ): void {
    this.db.prepare(
      `UPDATE cowork_session_runs
       SET execution_started_at = @startedAt, execution_ended_at = @endedAt
       WHERE session_id = @sessionId AND root_run_id = @rootRunId AND execution_ended_at IS NULL
         AND (SELECT COUNT(*) FROM cowork_session_runs
              WHERE session_id = @sessionId AND root_run_id = @rootRunId) = 1`,
    ).run({ sessionId, rootRunId, ...timing });
  }

  finishSessionRun(
    id: string,
    state: Exclude<SessionRunState, 'running'>,
    endedAt: number,
  ): SessionRunTiming | undefined {
    this.db
      .prepare(
        `UPDATE cowork_session_runs
         SET state = ?, ended_at = ?, updated_at = ?
         WHERE id = ? AND ended_at IS NULL`,
      )
      .run(state, endedAt, endedAt, id);
    return this.getSessionRun(id);
  }

  reopenSessionRun(id: string): SessionRunTiming | undefined {
    this.db
      .prepare(
        `UPDATE cowork_session_runs
         SET state = 'running', ended_at = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(Date.now(), id);
    return this.getSessionRun(id);
  }

  interruptOpenSessionRuns(interruptedAt: number): number {
    const externalGuard = this.hasExternalSessionMappings()
      ? `AND NOT EXISTS (
           SELECT 1 FROM cowork_external_sessions AS external
           WHERE external.status = 'running'
             AND external.cowork_session_id = cowork_session_runs.session_id
         )`
      : '';
    const result = this.db
      .prepare(
        `UPDATE cowork_session_runs
         SET state = 'aborted', started_at = ?, accepted_at = ?, ended_at = ?, updated_at = ?
         WHERE ended_at IS NULL ${externalGuard}`,
      )
      .run(interruptedAt, interruptedAt, interruptedAt, interruptedAt);
    return result.changes;
  }

  createPlanHandoff(input: CreateCoworkPlanHandoffInput): CoworkPlanHandoff {
    const existing = this.getPlanHandoff(input.planId);
    if (existing) {
      if (
        existing.sessionId !== input.sessionId ||
        existing.planningSessionKey !== input.planningSessionKey ||
        existing.artifact.workspaceRoot !== input.artifact.workspaceRoot ||
        existing.artifact.relativePath !== input.artifact.relativePath ||
        existing.artifact.sha256 !== input.artifact.sha256 ||
        existing.artifact.byteLength !== input.artifact.byteLength
      ) {
        throw new Error('This plan handoff already refers to different immutable content.');
      }
      return existing;
    }
    if (
      input.artifact.sessionId !== input.sessionId ||
      input.artifact.planId !== input.planId ||
      !input.planningSessionKey.trim() ||
      !input.artifact.workspaceRoot?.trim() ||
      !path.isAbsolute(input.artifact.workspaceRoot) ||
      !input.artifact.relativePath.trim() ||
      !/^[a-f0-9]{64}$/.test(input.artifact.sha256) ||
      !Number.isSafeInteger(input.artifact.byteLength) ||
      input.artifact.byteLength <= 0
    ) {
      throw new Error('Invalid plan handoff artifact metadata.');
    }
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO cowork_plan_handoffs
          (plan_id, session_id, planning_session_key, artifact_workspace_root,
           artifact_relative_path, artifact_sha256, artifact_byte_length, state,
           presented_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'presented', ?, ?, ?)`,
      )
      .run(
        input.planId,
        input.sessionId,
        input.planningSessionKey.trim(),
        input.artifact.workspaceRoot,
        input.artifact.relativePath,
        input.artifact.sha256,
        input.artifact.byteLength,
        input.presentedAt,
        now,
        now,
      );
    return this.getPlanHandoff(input.planId)!;
  }

  getPlanHandoff(planId: string): CoworkPlanHandoff | undefined {
    const row = this.getOne<PlanHandoffRow>(
      'SELECT * FROM cowork_plan_handoffs WHERE plan_id = ?',
      [planId],
    );
    return row ? mapPlanHandoff(row) : undefined;
  }

  listPlanHandoffs(sessionId: string): CoworkPlanHandoff[] {
    return this.getAll<PlanHandoffRow>(
      `SELECT * FROM cowork_plan_handoffs
       WHERE session_id = ? ORDER BY presented_at, plan_id`,
      [sessionId],
    ).map(mapPlanHandoff);
  }

  hasRecoverableSessionPlan(sessionId: string): boolean {
    // Match the active-plan partial index so completed history is never loaded.
    const row = this.getOne<{ recoverable: number }>(
      `SELECT EXISTS (
         SELECT 1 FROM cowork_plan_handoffs
         WHERE session_id = ? AND state IN (
           '${CoworkPlanHandoffState.Presented}',
           '${CoworkPlanHandoffState.Dispatching}',
           '${CoworkPlanHandoffState.Admitted}'
         )
       ) OR COALESCE((
         SELECT state = ? FROM cowork_plan_handoffs WHERE session_id = ?
         ORDER BY presented_at DESC, plan_id DESC LIMIT 1
       ), 0) AS recoverable`,
      [sessionId, CoworkPlanHandoffState.Failed, sessionId],
    );
    return row?.recoverable === 1;
  }

  listRecoverablePlanHandoffs(): CoworkPlanHandoff[] {
    return this.getAll<PlanHandoffRow>(
      `SELECT handoff.* FROM cowork_plan_handoffs AS handoff
       WHERE handoff.state IN ('presented', 'dispatching', 'admitted')
          OR (
            handoff.state = 'failed'
            AND NOT EXISTS (
              SELECT 1 FROM cowork_plan_handoffs AS newer
              WHERE newer.session_id = handoff.session_id
                AND (
                  newer.presented_at > handoff.presented_at
                  OR (newer.presented_at = handoff.presented_at AND newer.plan_id > handoff.plan_id)
                )
            )
          )
       ORDER BY handoff.updated_at, handoff.plan_id`,
    ).map(mapPlanHandoff);
  }

  transitionPlanHandoff(input: TransitionCoworkPlanHandoffInput): CoworkPlanHandoff {
    const allowed: Record<CoworkPlanHandoffState, CoworkPlanHandoffState[]> = {
      [CoworkPlanHandoffState.Presented]: [
        CoworkPlanHandoffState.Dispatching,
        CoworkPlanHandoffState.Resolved,
        CoworkPlanHandoffState.Failed,
      ],
      [CoworkPlanHandoffState.Dispatching]: [
        CoworkPlanHandoffState.Admitted,
        CoworkPlanHandoffState.Failed,
      ],
      [CoworkPlanHandoffState.Admitted]: [
        CoworkPlanHandoffState.Resolved,
        CoworkPlanHandoffState.Failed,
      ],
      [CoworkPlanHandoffState.Resolved]: [],
      [CoworkPlanHandoffState.Failed]: [
        CoworkPlanHandoffState.Dispatching,
        CoworkPlanHandoffState.Resolved,
      ],
    };
    if (!allowed[input.expectedState]?.includes(input.nextState)) {
      throw new Error('Invalid plan handoff state transition.');
    }

    const implementationSessionKey = input.implementationSessionKey?.trim();
    const implementationGatewaySessionId = input.implementationGatewaySessionId?.trim();
    const implementationRunId = input.implementationRunId?.trim();
    const setClauses = ['state = ?', 'updated_at = ?'];
    const values: Array<string | number | null> = [input.nextState, input.transitionedAt];
    if (input.nextState === CoworkPlanHandoffState.Dispatching) {
      if (!implementationSessionKey) {
        throw new Error('Dispatching a plan handoff requires an implementation session key.');
      }
      setClauses.push(
        'implementation_session_key = ?',
        'dispatch_started_at = ?',
        'implementation_gateway_session_id = NULL',
        'implementation_run_id = NULL',
        'admitted_at = NULL',
        'resolved_at = NULL',
        'error = NULL',
        'failed_at = NULL',
      );
      values.push(implementationSessionKey, input.transitionedAt);
    } else if (input.nextState === CoworkPlanHandoffState.Admitted) {
      if (!implementationGatewaySessionId || !implementationRunId) {
        throw new Error('Admitting a plan handoff requires Gateway session and run identities.');
      }
      setClauses.push(
        'implementation_gateway_session_id = ?',
        'implementation_run_id = ?',
        'admitted_at = ?',
      );
      values.push(implementationGatewaySessionId, implementationRunId, input.transitionedAt);
    } else if (input.nextState === CoworkPlanHandoffState.Resolved) {
      setClauses.push('resolved_at = ?');
      values.push(input.transitionedAt);
    } else if (input.nextState === CoworkPlanHandoffState.Failed) {
      setClauses.push('error = ?', 'failed_at = ?');
      values.push(
        input.error?.trim().slice(0, 2_000) || 'Plan handoff failed',
        input.transitionedAt,
      );
    }
    values.push(input.planId, input.expectedState);
    const result = this.db
      .prepare(
        `UPDATE cowork_plan_handoffs SET ${setClauses.join(', ')}
         WHERE plan_id = ? AND state = ?`,
      )
      .run(...values);
    const handoff = this.getPlanHandoff(input.planId);
    if (!handoff) throw new Error('Plan handoff not found.');
    if (result.changes === 0) {
      const replayMatches =
        handoff.state === input.nextState &&
        (!implementationSessionKey ||
          handoff.implementationSessionKey === implementationSessionKey) &&
        (!implementationGatewaySessionId ||
          handoff.implementationGatewaySessionId === implementationGatewaySessionId) &&
        (!implementationRunId || handoff.implementationRunId === implementationRunId);
      if (replayMatches) return handoff;
      throw new Error(`Plan handoff state changed from ${input.expectedState}.`);
    }
    return handoff;
  }

  private getOne<T>(sql: string, params: (string | number | null)[] = []): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  private getAll<T>(sql: string, params: (string | number | null)[] = []): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  createSession(
    title: string,
    cwd: string,
    executionMode: CoworkExecutionMode = 'local',
    activeSkillIds: string[] = [],
    agentId: string = 'main',
    permissionMode: PermissionMode = DEFAULT_PERMISSION_MODE,
    modelRef?: string,
    forkSource?: { sessionId: string; title: string; entryId: string },
    source?: CoworkSessionSource,
    reservedSessionId?: string,
    options: { captureExecutionDefault?: boolean; executionDefault?: AgentExecutionIntent; requiredPolicyOwnerId?: string; nativeAdoption?: boolean } = {},
  ): CoworkSession {
    if (
      reservedSessionId !== undefined &&
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(reservedSessionId)
    )
      throw new Error('Invalid reserved session identity');
    const id = reservedSessionId ?? uuidv4();
    const now = Date.now();
    let executionDefault = options.executionDefault;
    const reservedRow = isReservedRuntimeAgentId(agentId)
      ? this.getOne<Record<string, unknown>>('SELECT * FROM agents WHERE id = ?', [agentId]) : undefined;
    if (isReservedRuntimeAgentId(agentId) && !reservedRow) throw new Error('agentUnavailable');
    if (reservedRow && hasRuntimeAgentRowIdentity(reservedRow) && !options.nativeAdoption) {
      const agent = this.getAgent(agentId);
      if (!agent?.enabled || forkSource || (options.captureExecutionDefault === false && !executionDefault))
        throw new Error('agentUnavailable');
      executionDefault ??= { selection: agent.executionSelection!, sourceRevision: agent.executionRevision!,
        origin: AgentExecutionSelectionOrigin.AssistantDefault };
      this.assertRuntimeAgentSelection(agentId, executionDefault.selection);
    }
    const captureDefault = !executionDefault && !forkSource && options.captureExecutionDefault !== false;
    const preferences = executionDefault && executionDefault.selection.runtimeId !== AgentExecutionRuntimeId.OpenClaw
      ? this.executionSelections
      : captureDefault ? this.getExistingExecutionSelections() : undefined;
    const create = (): CoworkSession => {
      const preference = executionDefault
        ? { selection: executionDefault.selection, revision: executionDefault.sourceRevision }
        : preferences?.getPreference(agentId);

      this.db
        .prepare(
          `
        INSERT INTO cowork_sessions (
          id, title, status, cwd, execution_mode, permission_mode, active_skill_ids, agent_id,
          model_ref, forked_from_session_id, forked_from_session_title, forked_from_entry_id,
          source, pinned, created_at, updated_at
        )
        VALUES (?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `,
        )
        .run(
          id,
          title,
          cwd,
          executionMode,
          permissionMode,
          JSON.stringify(activeSkillIds),
          agentId,
          modelRef?.trim() || null,
          forkSource?.sessionId ?? null,
          forkSource?.title ?? null,
          forkSource?.entryId ?? null,
          source ?? null,
          now,
          now,
        );

      if (preference && preference.selection.runtimeId !== AgentExecutionRuntimeId.OpenClaw) {
        preferences!.createSessionBinding({
          sessionId: id,
          agentId,
          expectedSessionKey: buildCoworkSessionKey(id, agentId),
          selection: preference.selection,
          origin: executionDefault?.origin ?? AgentExecutionSelectionOrigin.AssistantDefault,
          sourceRevision: preference.revision,
          preparedModelRef: executionDefault?.preparedModelRef,
          ...(options.requiredPolicyOwnerId ? { requiredPolicyOwnerId: options.requiredPolicyOwnerId } : {}),
        });
      }

      return {
        id,
        title,
        status: 'idle',
        pinned: false,
        cwd,
        executionMode,
        permissionMode,
        activeSkillIds,
        agentId,
        ...(modelRef?.trim() ? { modelRef: modelRef.trim() } : {}),
        ...(preference && preference.selection.runtimeId !== AgentExecutionRuntimeId.OpenClaw
          ? { executionSelection: preference.selection } : {}),
        ...(forkSource ? { forkSource: { ...forkSource } } : {}),
        ...(source ? { source } : {}),
        createdAt: now,
        updatedAt: now,
      };
    };
    return preferences ? preferences.transaction(create) : create();
  }

  /** Creates a fresh product subject from a caller's already-authorized fixed intent. */
  createSessionWithExecution(input: {
    title: string; cwd: string; agentId: string; executionMode?: CoworkExecutionMode;
    skillIds?: string[]; permissionMode?: PermissionMode; modelRef?: string; execution: AgentExecutionIntent;
    requirePolicyOwner?: boolean;
  }, requiredPolicyOwnerId?: string): CoworkSession {
    const agent = this.getAgent(input.agentId);
    if (!agent?.enabled || agent.deletedAt) throw new Error('agentUnavailable');
    const selection = parseAgentExecutionSelection(input.execution?.selection);
    this.assertRuntimeAgentSelection(input.agentId, selection);
    const preparedModelRef = input.execution.preparedModelRef;
    if ((input.requirePolicyOwner !== undefined && typeof input.requirePolicyOwner !== 'boolean') ||
        (input.requirePolicyOwner === true && (!requiredPolicyOwnerId || selection.runtimeId === AgentExecutionRuntimeId.OpenClaw)) ||
        (input.requirePolicyOwner !== true && (requiredPolicyOwnerId !== undefined || preparedModelRef !== undefined)))
      throw new Error('agentExecutionSelectionInvalid');
    const origin = input.execution.origin;
    const revision = input.execution.sourceRevision;
    if (!Object.values(AgentExecutionSelectionOrigin).includes(origin) ||
      (revision !== null && (!Number.isSafeInteger(revision) || revision < 0)))
      throw new Error('agentExecutionSelectionInvalid');
    const modelRef = selection.model.kind === RuntimeModelKind.Provider ? selection.model.ref :
      selection.model.kind === RuntimeModelKind.Native ? `${selection.runtimeId}/${selection.model.id}` :
        selection.runtimeId === AgentExecutionRuntimeId.OpenClaw ? input.modelRef : undefined;
    return this.createSession(input.title, input.cwd, input.executionMode, input.skillIds,
      input.agentId, input.permissionMode, modelRef, undefined, undefined, undefined,
      { captureExecutionDefault: false, executionDefault: { selection, origin, sourceRevision: revision, preparedModelRef },
        ...(requiredPolicyOwnerId ? { requiredPolicyOwnerId } : {}) });
  }

  getSessionExecutionBinding(id: string) {
    return this.getExistingExecutionSelections(true)?.getSessionBinding(id) ?? null;
  }

  getSession(id: string): CoworkSession | null {
    interface SessionRow {
      id: string;
      title: string;
      status: string;
      pinned?: number | null;
      cwd: string;
      execution_mode?: string | null;
      permission_mode?: string | null;
      active_skill_ids?: string | null;
      agent_id?: string | null;
      model_ref?: string | null;
      source?: string | null;
      native_session_key?: string | null;
      native_parent_session_id?: string | null;
      group_id?: string | null;
      forked_from_session_id?: string | null;
      forked_from_session_title?: string | null;
      forked_from_entry_id?: string | null;
      handoff_from_session_title?: string | null;
      live_handoff_source_id?: string | null;
      live_handoff_source_title?: string | null;
      live_fork_source_id?: string | null;
      live_fork_source_title?: string | null;
      created_at: number;
      updated_at: number;
    }

    const row = this.getOne<SessionRow>(
      `
      SELECT
        session.id, session.title, session.status, session.pinned, session.cwd, session.group_id,
        session.execution_mode, session.permission_mode, session.active_skill_ids,
        session.agent_id, session.model_ref, session.source, session.native_session_key,
        session.native_parent_session_id, session.forked_from_session_id,
        session.forked_from_session_title, session.forked_from_entry_id,
        session.handoff_from_session_title,
        handoff.id AS live_handoff_source_id, handoff.title AS live_handoff_source_title,
        source.id AS live_fork_source_id, source.title AS live_fork_source_title,
        session.created_at, session.updated_at
      FROM cowork_sessions AS session
      LEFT JOIN cowork_sessions AS source ON source.id = session.forked_from_session_id
      LEFT JOIN cowork_sessions AS handoff ON handoff.id = session.handoff_from_session_id
      WHERE session.id = ?
    `,
      [id],
    );

    if (!row || !isSupportedSessionSource(row.source)) return null;

    let activeSkillIds: string[] = [];
    if (row.active_skill_ids) {
      try {
        activeSkillIds = JSON.parse(row.active_skill_ids);
      } catch (e) {
        console.error('[CoworkStore] Failed to parse active_skill_ids for session', id, e);
        activeSkillIds = [];
      }
    }
    const forkSourceTitle =
      row.live_fork_source_title?.trim() || row.forked_from_session_title?.trim();

    const external = this.getExternalSessionMetadata(row.id);
    const executionBinding = this.getSessionExecutionBinding(row.id);
    return {
      id: row.id,
      title: row.title,
      status: row.status as CoworkSessionStatus,
      pinned: Boolean(row.pinned),
      groupId: row.group_id ?? null,
      cwd: row.cwd,
      executionMode: (row.execution_mode as CoworkExecutionMode) || 'local',
      permissionMode: resolvePermissionMode(row.permission_mode),
      activeSkillIds,
      agentId: row.agent_id || 'main',
      ...(row.model_ref?.trim() ? { modelRef: row.model_ref.trim() } : {}),
      ...(executionBinding ? { executionSelection: executionBinding.selection } : {}),
      ...(this.isSessionBranchPending(id) ? { branchCreationPending: true } : {}),
      ...this.getHistorySessionBinding(row.id),
      ...(row.native_session_key ? { nativeSessionKey: row.native_session_key } : {}),
      ...(row.native_parent_session_id
        ? { nativeParentSessionId: row.native_parent_session_id }
        : {}),
      ...(row.forked_from_entry_id?.trim() && forkSourceTitle
        ? {
            forkSource: {
              ...(row.live_fork_source_id?.trim()
                ? { sessionId: row.live_fork_source_id.trim() }
                : {}),
              title: forkSourceTitle,
              entryId: row.forked_from_entry_id.trim(),
            },
          }
        : {}),
      ...(row.handoff_from_session_title
        ? {
            handoffSource: {
              ...(row.live_handoff_source_id ? { sessionId: row.live_handoff_source_id } : {}),
              title: row.live_handoff_source_title || row.handoff_from_session_title,
            },
          }
        : {}),
      ...(external ? { external } : {}),
      ...(row.source === CoworkSessionSource.ChromeExtension ? { source: row.source } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getSessionByNativeKey(sessionKey: string): CoworkSession | null {
    const readMappedSession = (id: string): CoworkSession | null => {
      const source = this.getOne<{ source?: string | null }>(
        'SELECT source FROM cowork_sessions WHERE id = ?',
        [id],
      );
      if (source && !isSupportedSessionSource(source.source)) {
        throw new Error('Unsupported session source.');
      }
      return this.getSession(id);
    };
    const row = this.getOne<{ id: string }>(
      'SELECT id FROM cowork_sessions WHERE native_session_key = ?',
      [sessionKey],
    );
    if (row) return readMappedSession(row.id);
    try {
      const imported = this.getOne<{ session_id: string }>(
        'SELECT session_id FROM history_session_bindings WHERE session_key = ?',
        [sessionKey],
      );
      return imported ? readMappedSession(imported.session_id) : null;
    } catch (error) {
      if (error instanceof Error && error.message.includes('no such table')) return null;
      throw error;
    }
  }

  listNativeChildBindings(parentSessionId: string): { id: string; sessionKey: string | null }[] {
    return this.getAll<{ id: string; sessionKey: string | null }>(
      'SELECT id, native_session_key AS sessionKey FROM cowork_sessions WHERE native_parent_session_id = ?',
      [parentSessionId],
    );
  }

  bindNativeSession(sessionId: string, sessionKey: string, parentSessionId: string | null): void {
    if (isCustodySessionKey(sessionKey)) throw new Error('coworkReservedSession');
    this.db
      .prepare(
        'UPDATE cowork_sessions SET native_session_key = ?, native_parent_session_id = ? WHERE id = ?',
      )
      .run(sessionKey, parentSessionId, sessionId);
  }

  adoptNativeSession(
    sessionKey: string,
    parent: CoworkSession,
    title: string,
    cwd: string,
    permissionMode: PermissionMode = parent.permissionMode,
  ): CoworkSession {
    if (isCustodySessionKey(sessionKey)) throw new Error('coworkReservedSession');
    return this.db.transaction(() => {
      const existing = this.getSessionByNativeKey(sessionKey);
      if (existing) return existing;
      const created = this.createSession(
        title,
        cwd,
        parent.executionMode,
        [],
        parent.agentId,
        permissionMode,
        undefined,
        undefined,
        undefined,
        undefined,
        { captureExecutionDefault: false, nativeAdoption: true },
      );
      this.bindNativeSession(created.id, sessionKey, parent.id);
      return { ...created, nativeSessionKey: sessionKey, nativeParentSessionId: parent.id };
    })();
  }

  updateSession(
    id: string,
    updates: Partial<
      Pick<
        CoworkSession,
        'title' | 'status' | 'cwd' | 'executionMode' | 'permissionMode' | 'modelRef'
      >
    >,
  ): void {
    const setClauses: string[] = [];
    const values: (string | number | null)[] = [];

    if (updates.title !== undefined) {
      setClauses.push('title = ?');
      values.push(updates.title);
    }
    if (updates.status !== undefined) {
      setClauses.push('status = ?');
      values.push(updates.status);
    }
    if (updates.cwd !== undefined) {
      setClauses.push('cwd = ?');
      values.push(updates.cwd);
    }
    if (updates.executionMode !== undefined) {
      setClauses.push('execution_mode = ?');
      values.push(updates.executionMode);
    }
    if (updates.permissionMode !== undefined) {
      if (!isPermissionMode(updates.permissionMode)) {
        throw new Error(`Invalid permission mode: ${String(updates.permissionMode)}`);
      }
      setClauses.push('permission_mode = ?');
      values.push(updates.permissionMode);
    }
    if (updates.modelRef !== undefined) {
      setClauses.push('model_ref = ?');
      values.push(updates.modelRef.trim() || null);
    }

    if (setClauses.length === 0) return;

    values.push(id);
    this.db
      .prepare(
        `
      UPDATE cowork_sessions
      SET ${setClauses.join(', ')}
      WHERE id = ?
    `,
      )
      .run(...values);
  }

  recordSessionActivity(id: string, timestamp: number): void {
    if (!Number.isFinite(timestamp) || timestamp < 0) return;
    this.db
      .prepare('UPDATE cowork_sessions SET updated_at = MAX(updated_at, ?) WHERE id = ?')
      .run(timestamp, id);
  }

  deleteSession(id: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM cowork_sessions WHERE id = ?').run(id);
      this.clearGoalExecutionSnapshot(id);
      this.clearSessionBranchPending(id);
      this.clearSessionPendingFirstSend(id);
    })();
  }

  deleteSessions(ids: string[]): void {
    if (ids.length === 0) return;
    const placeholders = ids.map(() => '?').join(',');
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM cowork_sessions WHERE id IN (${placeholders})`).run(...ids);
      const goalKeys = ids.map(id => `${GOAL_EXECUTION_CONFIG_PREFIX}${id}`);
      this.db.prepare(`DELETE FROM cowork_config WHERE key IN (${placeholders})`).run(...goalKeys);
      const branchKeys = ids.map(id => `${SESSION_BRANCH_PENDING_CONFIG_PREFIX}${id}`);
      this.db
        .prepare(`DELETE FROM cowork_config WHERE key IN (${placeholders})`)
        .run(...branchKeys);
      const firstSendKeys = ids.map(id => `${SESSION_PENDING_FIRST_SEND_KEY_PREFIX}${id}`);
      this.db.prepare(`DELETE FROM cowork_config WHERE key IN (${placeholders})`).run(...firstSendKeys);
    })();
  }

  setSessionPinned(id: string, pinned: boolean): void {
    this.db.prepare('UPDATE cowork_sessions SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
  }

  listSessions(agentId?: string, options?: SessionProjectionFilters): CoworkSessionSummary[] {
    return readSessionSummaryProjection(this.db, { agentId, ...options });
  }

  /** Workspaces that product records still address, including historical plan artifacts. */
  listReferencedWorkspaceDirectories(): string[] {
    const rows = this.getAll<{ directory: string }>(`
      SELECT cwd AS directory FROM cowork_sessions
      UNION SELECT cwd FROM cowork_external_sessions
      UNION SELECT artifact_workspace_root FROM cowork_plan_handoffs
    `);
    return [...new Set([this.getConfig().workingDirectory, ...rows.map(row => row.directory)])];
  }

  listSessionDirectory(agentId?: string, options?: SessionProjectionFilters): SessionDirectoryEntry[] {
    return readSessionDirectory(this.db, agentId, options);
  }

  readSessionSummaries(
    sessionIds: string[],
    options?: SessionProjectionFilters,
  ): CoworkSessionSummary[] {
    if (sessionIds.length > SESSION_SUMMARY_BATCH_LIMIT) {
      throw new Error(
        `At most ${SESSION_SUMMARY_BATCH_LIMIT} session summaries can be read at once.`,
      );
    }
    return readSessionSummaryProjection(this.db, { sessionIds: [...new Set(sessionIds)], ...options });
  }

  listSessionSearchSummaries(): CoworkSessionSummary[] {
    return readSessionSummaryProjection(this.db, {
      excludeNativeChildren: true,
      excludePendingFirstSend: true,
    });
  }

  /** Adopt the same current defaults as a new conversation once, before first use. */
  applyHistorySessionDefaults(sessionId: string): boolean {
    return this.db.transaction(() => {
      const pending = this.db
        .prepare(
          'SELECT session_id FROM history_session_bindings WHERE session_id=? AND defaults_applied=0',
        )
        .get(sessionId);
      if (!pending) return false;
      this.db
        .prepare('UPDATE cowork_sessions SET permission_mode=?,model_ref=NULL WHERE id=?')
        .run(this.getConfig().permissionMode, sessionId);
      this.db
        .prepare('UPDATE history_session_bindings SET defaults_applied=1 WHERE session_id=?')
        .run(sessionId);
      return true;
    })();
  }

  private getHistorySessionBinding(sessionId: string): {
    nativeSessionKey?: string;
    historyBinding?: HistorySessionBinding;
  } {
    let row:
      | {
          session_key: string;
          native_session_id: string;
          availability: HistorySessionBinding['availability'];
        }
      | undefined;
    try {
      row = this.db
        .prepare(
          `SELECT session_key,native_session_id,availability
        FROM history_session_bindings WHERE session_id=?`,
        )
        .get(sessionId) as typeof row;
    } catch (error) {
      if (error instanceof Error && error.message.includes('no such table')) return {};
      throw error;
    }
    if (!row) return {};
    return {
      nativeSessionKey: row.session_key,
      historyBinding: {
        sessionKey: row.session_key,
        nativeSessionId: row.native_session_id,
        availability: row.availability,
      },
    };
  }

  resetRunningSessions(): number {
    const externalGuard = this.hasExternalSessionMappings()
      ? `AND NOT EXISTS (
        SELECT 1 FROM cowork_external_sessions AS external
        WHERE external.status = 'running'
          AND external.cowork_session_id = cowork_sessions.id
      )`
      : '';
    const result = this.db
      .prepare(
        `
      UPDATE cowork_sessions
      SET status = 'idle'
      WHERE status = 'running' ${externalGuard}
    `,
      )
      .run();
    return result.changes;
  }

  private hasExternalSessionMappings(): boolean {
    return Boolean(
      this.getOne<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cowork_external_sessions'",
      ),
    );
  }

  private getExternalSessionMetadata(sessionId: string): ExternalSessionMetadata | undefined {
    let row:
      | {
          source: ExternalSessionMetadata['origin'];
          status: ExternalSessionStatus;
          openclaw_session_key: string | null;
        }
      | undefined;
    try {
      row = this.getOne<{
        source: ExternalSessionMetadata['origin'];
        status: ExternalSessionStatus;
        openclaw_session_key: string | null;
      }>(
        `SELECT source, status, openclaw_session_key
         FROM cowork_external_sessions
         WHERE source IN (?, ?) AND cowork_session_id = ?`,
        [ExternalSessionSource.HistoricalAppServer, ExternalSessionSource.Cli, sessionId],
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes('no such table')) return undefined;
      throw error;
    }
    return row
      ? {
          origin: row.source,
          readOnly: true,
          status: row.status,
          sessionKey: row.openclaw_session_key ?? '',
        }
      : undefined;
  }

  listRecentCwds(limit: number = 8): string[] {
    interface CwdRow {
      cwd: string;
      updated_at: number;
    }

    const rows = this.getAll<CwdRow>(
      `
      SELECT cwd, updated_at
      FROM cowork_sessions
      WHERE cwd IS NOT NULL AND TRIM(cwd) != ''
      ORDER BY updated_at DESC
      LIMIT ?
    `,
      [Math.max(limit * 8, limit)],
    );

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const normalized = normalizeRecentWorkspacePath(row.cwd);
      if (!normalized || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      deduped.push(normalized);
      if (deduped.length >= limit) {
        break;
      }
    }

    return deduped;
  }

  // Config operations
  markSessionPendingFirstSend(sessionId: string): boolean {
    return this.db.prepare(`INSERT OR IGNORE INTO cowork_config (key, value, updated_at)
      SELECT ?, 'true', ? FROM cowork_sessions AS session
      WHERE session.id = ? AND session.source = ? AND session.native_session_key IS NULL
        AND NOT EXISTS (SELECT 1 FROM cowork_session_runs AS run WHERE run.session_id = session.id)`)
      .run(`${SESSION_PENDING_FIRST_SEND_KEY_PREFIX}${sessionId}`, Date.now(), sessionId, CoworkSessionSource.ChromeExtension)
      .changes > 0;
  }

  clearSessionPendingFirstSend(sessionId: string): boolean {
    return this.db.prepare('DELETE FROM cowork_config WHERE key = ?')
      .run(`${SESSION_PENDING_FIRST_SEND_KEY_PREFIX}${sessionId}`).changes > 0;
  }

  markSessionBranchPending(sessionId: string): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO cowork_config (key, value, updated_at)
      SELECT ?, 'true', ? WHERE EXISTS (SELECT 1 FROM cowork_sessions WHERE id = ?)`,
      )
      .run(`${SESSION_BRANCH_PENDING_CONFIG_PREFIX}${sessionId}`, Date.now(), sessionId);
  }

  isSessionBranchPending(sessionId: string): boolean {
    return Boolean(
      this.getOne('SELECT key FROM cowork_config WHERE key = ?', [
        `${SESSION_BRANCH_PENDING_CONFIG_PREFIX}${sessionId}`,
      ]),
    );
  }

  clearSessionBranchPending(sessionId: string): void {
    this.db
      .prepare('DELETE FROM cowork_config WHERE key = ?')
      .run(`${SESSION_BRANCH_PENDING_CONFIG_PREFIX}${sessionId}`);
  }

  getGoalExecutionSnapshot(sessionId: string): GoalExecutionSnapshot | null {
    const row = this.getOne<{ value: string }>('SELECT value FROM cowork_config WHERE key = ?', [
      `${GOAL_EXECUTION_CONFIG_PREFIX}${sessionId}`,
    ]);
    if (!row?.value) return null;
    try {
      const parsed = JSON.parse(row.value) as Partial<GoalExecutionSnapshot>;
      const phases = new Set<string>(Object.values(GoalExecutionPhase));
      if (
        parsed.sessionId !== sessionId ||
        typeof parsed.phase !== 'string' ||
        !phases.has(parsed.phase) ||
        typeof parsed.continuationCount !== 'number' ||
        typeof parsed.updatedAt !== 'number'
      ) {
        return null;
      }
      return parsed as GoalExecutionSnapshot;
    } catch {
      return null;
    }
  }

  setGoalExecutionSnapshot(snapshot: GoalExecutionSnapshot): void {
    this.db
      .prepare(
        `
        INSERT INTO cowork_config (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
      )
      .run(
        `${GOAL_EXECUTION_CONFIG_PREFIX}${snapshot.sessionId}`,
        JSON.stringify(snapshot),
        Date.now(),
      );
  }

  clearGoalExecutionSnapshot(sessionId: string): void {
    this.db
      .prepare('DELETE FROM cowork_config WHERE key = ?')
      .run(`${GOAL_EXECUTION_CONFIG_PREFIX}${sessionId}`);
  }

  getConfig(): CoworkConfig {
    const configKeys = [
      'showWorktreeCheckbox',
      'allowMainAgentSwitch',
      'workingDirectory',
      'executionMode',
      'sandboxNetworkEnabled',
      'agentEngine',
      'permissionMode',
      'maxGoalContinuationTurns',
      'maxRetainedDisplayTabs',
    ] as const;
    const configRows = this.getAll<{ key: string; value: string }>(
      `SELECT key, value FROM cowork_config WHERE key IN (${configKeys.map(() => '?').join(', ')})`,
      [...configKeys],
    );
    const cfg = new Map(configRows.map(r => [r.key, r.value]));

    return {
      showWorktreeCheckbox: cfg.get('showWorktreeCheckbox') === 'true',
      allowMainAgentSwitch: cfg.get('allowMainAgentSwitch') === 'true',
      workingDirectory: cfg.get('workingDirectory') || getDefaultWorkingDirectory(),
      executionMode: normalizeCoworkExecutionModeValue(cfg.get('executionMode')),
      sandboxNetworkEnabled: cfg.get('sandboxNetworkEnabled') === 'true',
      agentEngine: normalizeCoworkAgentEngineValue(cfg.get('agentEngine')),
      permissionMode: resolvePermissionMode(cfg.get('permissionMode')),
      maxGoalContinuationTurns: normalizeMaxGoalContinuationTurns(
        Number.parseInt(cfg.get('maxGoalContinuationTurns') || '', 10),
      ),
      maxRetainedDisplayTabs: normalizeMaxRetainedDisplayTabs(
        Number.parseInt(
          cfg.get('maxRetainedDisplayTabs') || String(DEFAULT_MAX_RETAINED_DISPLAY_TABS),
          10,
        ),
      ),
    };
  }

  setConfig(config: CoworkConfigUpdate): void {
    this.db.transaction(() => this.writeConfig(config))();
  }

  private writeConfig(config: CoworkConfigUpdate): void {
    const now = Date.now();
    if (config.showWorktreeCheckbox !== undefined) {
      if (typeof config.showWorktreeCheckbox !== 'boolean')
        throw new Error('Invalid worktree checkbox setting');
      this.db
        .prepare(
          `INSERT INTO cowork_config (key, value, updated_at)
           VALUES ('showWorktreeCheckbox', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(String(config.showWorktreeCheckbox), now);
    }
    if (config.allowMainAgentSwitch !== undefined) {
      if (typeof config.allowMainAgentSwitch !== 'boolean')
        throw new Error('Invalid assistant switching setting');
      this.db
        .prepare(
          `INSERT INTO cowork_config (key, value, updated_at)
        VALUES ('allowMainAgentSwitch', ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(String(config.allowMainAgentSwitch), now);
    }

    if (config.workingDirectory !== undefined) {
      this.db
        .prepare(
          `
        INSERT INTO cowork_config (key, value, updated_at)
        VALUES ('workingDirectory', ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
        )
        .run(config.workingDirectory, now);
    }

    if (config.executionMode !== undefined) {
      this.db
        .prepare(
          `
        INSERT INTO cowork_config (key, value, updated_at)
        VALUES ('executionMode', ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
        )
        .run(config.executionMode, now);
    }

    if (config.sandboxNetworkEnabled !== undefined) {
      this.db
        .prepare(
          `
        INSERT INTO cowork_config (key, value, updated_at)
        VALUES ('sandboxNetworkEnabled', ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
        )
        .run(String(config.sandboxNetworkEnabled), now);
    }

    if (config.agentEngine !== undefined) {
      const normalizedAgentEngine = normalizeCoworkAgentEngineValue(config.agentEngine);
      this.db
        .prepare(
          `
        INSERT INTO cowork_config (key, value, updated_at)
        VALUES ('agentEngine', ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
        )
        .run(normalizedAgentEngine, now);
    }

    if (config.permissionMode !== undefined) {
      if (!isPermissionMode(config.permissionMode)) {
        throw new Error('Invalid permission mode');
      }
      this.db
        .prepare(
          `
        INSERT INTO cowork_config (key, value, updated_at)
        VALUES ('permissionMode', ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
        )
        .run(config.permissionMode, now);
    }

    if (config.maxGoalContinuationTurns !== undefined) {
      const normalized = normalizeMaxGoalContinuationTurns(config.maxGoalContinuationTurns);
      this.db
        .prepare(
          `INSERT INTO cowork_config (key, value, updated_at)
           VALUES ('maxGoalContinuationTurns', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(String(normalized), now);
    }

    if (config.maxRetainedDisplayTabs !== undefined) {
      const normalized = normalizeMaxRetainedDisplayTabs(config.maxRetainedDisplayTabs);
      this.db
        .prepare(
          `INSERT INTO cowork_config (key, value, updated_at)
           VALUES ('maxRetainedDisplayTabs', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(String(normalized), now);
    }
  }

  getAgentRuntimeSettings(): AgentRuntimeSettings {
    const row = this.getOne<{ value: string }>('SELECT value FROM cowork_config WHERE key = ?', [
      AGENT_RUNTIME_SETTINGS_CONFIG_KEY,
    ]);
    if (!row?.value) {
      return parseAgentRuntimeSettings(null);
    }

    try {
      return parseAgentRuntimeSettings(JSON.parse(row.value));
    } catch {
      return parseAgentRuntimeSettings(null);
    }
  }

  getSessionModelRef(id: string): string | null {
    const row = this.getOne<{ model_ref: string | null }>(
      'SELECT model_ref FROM cowork_sessions WHERE id = ?',
      [id],
    );
    return row?.model_ref?.trim() || null;
  }

  setAgentRuntimeSettings(settings: AgentRuntimeSettings): void {
    const validation = validateAgentRuntimeSettings(settings);
    if (validation.ok === false) {
      throw new Error(validation.error);
    }

    this.db
      .prepare(
        `
        INSERT INTO cowork_config (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
      )
      .run(AGENT_RUNTIME_SETTINGS_CONFIG_KEY, JSON.stringify(validation.settings), Date.now());
  }

  getExternalAgentSettings(): ExternalAgentSettings {
    const row = this.getOne<{ value: string }>('SELECT value FROM cowork_config WHERE key = ?', [
      EXTERNAL_AGENT_SETTINGS_CONFIG_KEY,
    ]);
    if (!row?.value) return parseExternalAgentSettings(null);
    try {
      return parseExternalAgentSettings(JSON.parse(row.value));
    } catch {
      return parseExternalAgentSettings(null);
    }
  }

  setExternalAgentSettings(settings: ExternalAgentSettings): void {
    const validation = validateExternalAgentSettings(settings);
    if (validation.ok === false) throw new Error(validation.error);
    this.db.transaction(() => {
      this.db
      .prepare(
        `
        INSERT INTO cowork_config (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at
      `,
      )
      .run(EXTERNAL_AGENT_SETTINGS_CONFIG_KEY, JSON.stringify(validation.settings), Date.now());
      this.reconcileRuntimeAgentRows(validation.settings);
    })();
  }

  renameCurrentModelProviderRefs(
    aliases: Readonly<Record<string, string>>,
  ): ModelProviderRefRenameResult {
    if (Object.keys(aliases).length === 0) {
      return { agents: 0, sessions: 0, runtimeSettings: 0 };
    }
    const executionSelections = this.getExistingExecutionSelections();

    return this.db.transaction(() => {
      let agentChanges = 0;
      let sessionChanges = 0;
      let runtimeSettingsChanges = 0;
      const now = Date.now();

      const agents = this.getAll<{ id: string; model: string; deleted_at: number | null }>(
        "SELECT id, model, deleted_at FROM agents WHERE TRIM(COALESCE(model, '')) <> ''",
      );
      const updateAgentModel = this.db.prepare(
        'UPDATE agents SET model = ?, updated_at = ? WHERE id = ?',
      );
      for (const agent of agents) {
        const nextModel = rewriteOpenClawModelProviderId(agent.model, aliases);
        if (nextModel === agent.model) continue;
        const preference = executionSelections?.getPreference(agent.id);
        if (!agent.deleted_at && preference?.selection.runtimeId === AgentExecutionRuntimeId.OpenClaw &&
            preference.selection.model.kind === RuntimeModelKind.Provider) {
          if (preference.selection.model.ref !== agent.model)
            throw new Error('agentExecutionBindingConflict');
          executionSelections!.savePreference({ agentId: agent.id, expectedRevision: preference.revision,
            selection: { ...preference.selection, model: { kind: RuntimeModelKind.Provider, ref: nextModel } } });
        }
        agentChanges += updateAgentModel.run(nextModel, now, agent.id).changes;
      }

      const sessions = this.getAll<{ id: string; model_ref: string }>(
        "SELECT id, model_ref FROM cowork_sessions WHERE TRIM(COALESCE(model_ref, '')) <> ''",
      );
      const updateSessionModel = this.db.prepare(
        'UPDATE cowork_sessions SET model_ref = ? WHERE id = ?',
      );
      for (const session of sessions) {
        const nextModelRef = rewriteOpenClawModelProviderId(session.model_ref, aliases);
        if (nextModelRef === session.model_ref) continue;
        sessionChanges += updateSessionModel.run(nextModelRef, session.id).changes;
      }

      const runtimeSettings = this.getAgentRuntimeSettings();
      const currentSubagentModel = runtimeSettings.subagents.model;
      if (currentSubagentModel) {
        const nextSubagentModel = rewriteOpenClawModelProviderId(currentSubagentModel, aliases);
        if (nextSubagentModel !== currentSubagentModel) {
          this.setAgentRuntimeSettings({
            ...runtimeSettings,
            subagents: {
              ...runtimeSettings.subagents,
              model: nextSubagentModel,
            },
          });
          runtimeSettingsChanges = 1;
        }
      }

      return {
        agents: agentChanges,
        sessions: sessionChanges,
        runtimeSettings: runtimeSettingsChanges,
      };
    })();
  }

  getAppLanguage(): 'zh' | 'en' {
    interface KvRow {
      value: string;
    }

    const row = this.getOne<KvRow>('SELECT value FROM kv WHERE key = ?', ['app_config']);
    if (!row?.value) {
      return 'zh';
    }

    try {
      const config = JSON.parse(row.value) as { language?: string };
      return config.language === 'en' ? 'en' : 'zh';
    } catch {
      return 'zh';
    }
  }

  // ========== Agent state ==========

  saveAgentProfile(rawInput: AgentProfileInput & { id: string }): Agent {
    this.assertAgentProfileWritable(rawInput.id);
    const input = { ...normalizeAgentProfileExecutionSelection(rawInput), id: rawInput.id };
    const selection = input.executionSelection;
    // Reuse any existing store across the profile reads in this transaction.
    const executionSelections = selection ? this.executionSelections : this.getExistingExecutionSelections();
    return this.db.transaction(() => {
      const existing = this.getAgent(input.id);
      if (existing?.deletedAt) throw new Error('agentUnavailable');
      const retained = existing?.executionSelection;
      if (input.executionSelection === undefined && retained?.runtimeId === AgentExecutionRuntimeId.OpenClaw) {
        const model = retained.model.kind === RuntimeModelKind.Provider ? retained.model.ref : '';
        if ((input.id === MAIN_USER_AGENT_ID ? '' : input.model.trim()) !== model)
          throw new Error('agentExecutionRevisionRequired');
      }
      if (input.isDefault) this.db.prepare('UPDATE agents SET is_default = 0').run();
      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO agents
          (id, name, description, icon, model, enabled, is_default, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.id,
            input.name,
            input.description,
            input.icon,
            input.model,
            Number(input.enabled),
            Number(input.isDefault),
            Date.now(),
            Date.now(),
          );
      } else {
        this.updateAgent(input.id, input);
        this.db
          .prepare('UPDATE agents SET is_default = ? WHERE id = ?')
          .run(Number(input.isDefault), input.id);
      }
      if (selection) {
        executionSelections!.savePreference({
          agentId: input.id,
          selection,
          expectedRevision: input.executionRevision ?? 0,
        });
      }
      return this.getAgent(input.id)!;
    })();
  }

  /** Remove from product availability while retaining native history ownership. */
  deleteAgent(id: string): void {
    this.assertAgentProfileWritable(id);
    this.db.transaction(() => {
      const agent = this.getAgent(id);
      if (!agent) throw new Error('agentUnavailable');
      if (id === 'main' || agent.isDefault) throw new Error('agentMainRequired');
      if (agent.deletedAt) return;
      const running = this.db
        .prepare("SELECT 1 FROM cowork_sessions WHERE agent_id = ? AND status = 'running' LIMIT 1")
        .get(id);
      if (running) throw new Error('agentBusy');
      const now = Date.now();
      this.db
        .prepare('UPDATE agents SET enabled = 0, deleted_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now, id);
    })();
  }

  removeUnstartedAgent(id: string): void {
    this.assertAgentProfileWritable(id);
    this.db
      .prepare(
        `DELETE FROM agents WHERE id = ? AND NOT EXISTS
      (SELECT 1 FROM cowork_sessions WHERE agent_id = ?)`,
      )
      .run(id, id);
  }

  listAgents(): Agent[] {
    interface AgentRow {
      id: string;
      name: string;
      description: string;
      system_prompt: string;
      identity: string;
      model: string;
      icon: string;
      skill_ids: string;
      enabled: number;
      is_default: number;
      created_at: number;
      updated_at: number;
    }

    const rows = this.getAll<AgentRow>(`
      SELECT * FROM agents ORDER BY is_default DESC, created_at ASC
    `).filter(row => !hasRuntimeAgentRowIdentity(row));
    if (rows.length === 0) return [];

    const executionSelections = this.getExistingExecutionSelections();
    return rows.map(row => this.mapAgentRow(row, executionSelections));
  }

  /** Settings-owned runtime identities are candidates, not native qualification receipts. */
  listRuntimeAgents(): RuntimeAgent[] {
    return projectRuntimeAgents(this.getExternalAgentSettings()).flatMap(agent => {
      const row = this.getOne<Record<string, unknown>>('SELECT * FROM agents WHERE id = ?', [agent.id]);
      if (!row || !hasRuntimeAgentRowIdentity(row)) return [];
      try { this.assertRuntimeAgentRow(row); } catch { return []; }
      return agent.enabled && row.enabled === 1 && this.runtimeAgentAdmitted(agent.id)
        ? [{ ...agent, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) }] : [];
    });
  }

  private runtimeAgentAdmitted(agentId: string): boolean {
    try {
      if (this.getAll<{ id: string }>('SELECT id FROM agents').some(row =>
        row.id !== agentId && normalizeOpenClawAgentId(row.id) === agentId)) return false;
      return this.runtimeAgentAdmission?.(agentId) ?? true;
    } catch { return false; }
  }

  private assertAgentProfileWritable(id: string): void {
    if (!isReservedRuntimeAgentId(id)) return;
    const row = this.getOne<Record<string, unknown>>('SELECT * FROM agents WHERE id = ?', [id]);
    if (!row || hasRuntimeAgentRowIdentity(row)) throw new Error('agentExecutionTargetConflict');
  }

  private assertRuntimeAgentRow(row: { id: string } | Record<string, unknown>): void {
    const value = row as Record<string, unknown>;
    const target = typeof value.id === 'string' ? getRuntimeAgentTarget(value.id) : undefined;
    if (!target || value.identity !== runtimeAgentRowIdentity(target.id) || value.description !== '' ||
        value.system_prompt !== '' || value.model !== '' || value.icon !== '' || value.skill_ids !== '[]' ||
        value.is_default !== 0 || (value.deleted_at !== null && value.deleted_at !== undefined) ||
        ![0, 1].includes(Number(value.enabled)))
      throw new Error('agentExecutionTargetConflict');
  }

  /** Backing rows satisfy existing session/Team foreign keys; they are not user profiles. */
  private reconcileRuntimeAgentRows(settings: ExternalAgentSettings): void {
    this.db.transaction(() => {
      const existing = this.getAll<Record<string, unknown>>('SELECT * FROM agents')
        .filter(row => typeof row.id === 'string' && isReservedRuntimeAgentId(row.id));
      for (const agent of projectRuntimeAgents(settings)) {
        const row = existing.find(value => value.id === agent.id);
        const foreign = existing.some(value => normalizeOpenClawAgentId(String(value.id)) === agent.id &&
          !hasRuntimeAgentRowIdentity(value));
        if (foreign) {
          if (row && hasRuntimeAgentRowIdentity(row) && row.enabled !== 0)
            this.db.prepare('UPDATE agents SET enabled = 0, updated_at = ? WHERE id = ?').run(Date.now(), agent.id);
          continue;
        }
        if (row) {
          try { this.assertRuntimeAgentRow(row); } catch { continue; }
        }
        if (!row && !agent.enabled) continue;
        const now = Date.now();
        if (!row) {
          this.db.prepare(`INSERT INTO agents
            (id, name, description, system_prompt, identity, model, icon, skill_ids, enabled, is_default, created_at, updated_at)
            VALUES (?, ?, '', '', ?, '', '', '[]', ?, 0, ?, ?)`)
            .run(agent.id, agent.name, runtimeAgentRowIdentity(agent.runtimeTargetId), Number(agent.enabled), now, now);
        } else if (row.enabled !== Number(agent.enabled) || row.name !== agent.name) {
          this.db.prepare('UPDATE agents SET name = ?, enabled = ?, updated_at = ? WHERE id = ?')
            .run(agent.name, Number(agent.enabled), now, agent.id);
        }
      }
    })();
  }

  private assertRuntimeAgentSelection(agentId: string, selection: AgentExecutionSelection): void {
    if (!isReservedRuntimeAgentId(agentId) || !hasRuntimeAgentRowIdentity(
      this.getOne<Record<string, unknown>>('SELECT * FROM agents WHERE id = ?', [agentId]) ?? {})) return;
    const target = getRuntimeAgentTarget(agentId);
    const agent = this.getAgent(agentId);
    if (!target || !agent?.enabled || selection.runtimeId !== `acp-${target.id}` ||
        selection.model.kind === RuntimeModelKind.Provider || selection.authProfileRef !== undefined)
      throw new Error('agentExecutionSelectionInvalid');
  }

  getAgent(id: string): Agent | null {
    interface AgentRow {
      id: string;
      name: string;
      description: string;
      system_prompt: string;
      identity: string;
      model: string;
      icon: string;
      skill_ids: string;
      enabled: number;
      is_default: number;
      created_at: number;
      updated_at: number;
    }

    const row = this.getOne<AgentRow>(`SELECT * FROM agents WHERE id = ?`, [id]);
    if (row && hasRuntimeAgentRowIdentity(row)) {
      this.assertRuntimeAgentRow(row);
      const projected = projectRuntimeAgents(this.getExternalAgentSettings()).find(agent => agent.id === id)!;
      return { ...projected, enabled: projected.enabled && row.enabled === 1 && this.runtimeAgentAdmitted(id),
        createdAt: row.created_at, updatedAt: row.updated_at };
    }
    if (!row) return null;
    return this.mapAgentRow(row, this.getExistingExecutionSelections());
  }

  updateAgent(id: string, updates: UpdateAgentRequest): Agent | null {
    this.assertAgentProfileWritable(id);
    const existing = this.getAgent(id);
    if (!existing) return null;
    if (existing.deletedAt) throw new Error('agentUnavailable');

    const now = Date.now();
    const setClauses: string[] = ['updated_at = ?'];
    const values: (string | number | null)[] = [now];

    if (updates.name !== undefined) {
      setClauses.push('name = ?');
      values.push(updates.name);
    }
    if (updates.description !== undefined) {
      setClauses.push('description = ?');
      values.push(updates.description);
    }
    if (updates.systemPrompt !== undefined) {
      setClauses.push('system_prompt = ?');
      values.push(updates.systemPrompt);
    }
    if (updates.identity !== undefined) {
      setClauses.push('identity = ?');
      values.push(updates.identity);
    }
    if (updates.model !== undefined) {
      setClauses.push('model = ?');
      values.push(updates.model);
    }
    if (updates.icon !== undefined) {
      setClauses.push('icon = ?');
      values.push(updates.icon);
    }
    if (updates.skillIds !== undefined) {
      setClauses.push('skill_ids = ?');
      values.push(JSON.stringify(updates.skillIds));
    }
    if (updates.enabled !== undefined) {
      setClauses.push('enabled = ?');
      values.push(updates.enabled ? 1 : 0);
    }

    values.push(id);
    this.db.prepare(`UPDATE agents SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);
    return this.getAgent(id);
  }

  private mapAgentRow(row: {
    deleted_at?: number | null;
    id: string;
    name: string;
    description: string;
    system_prompt: string;
    identity: string;
    model: string;
    icon: string;
    skill_ids: string;
    enabled: number;
    is_default: number;
    created_at: number;
    updated_at: number;
  }, executionSelections: AgentExecutionStore | undefined): Agent {
    const executionPreference = executionSelections?.getPreference(row.id);
    let skillIds: string[] = [];
    try {
      skillIds = JSON.parse(row.skill_ids);
    } catch {
      skillIds = [];
    }
    return {
      id: row.id,
      ...(row.deleted_at ? { deletedAt: row.deleted_at } : {}),
      name: row.name,
      description: row.description,
      systemPrompt: row.system_prompt,
      identity: row.identity,
      model: row.model,
      ...(executionPreference ? {
        executionSelection: executionPreference.selection,
        executionRevision: executionPreference.revision,
      } : {}),
      icon: row.icon,
      skillIds,
      enabled: Boolean(row.enabled),
      isDefault: Boolean(row.is_default),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
