import type {
  DeliveryMode,
  SessionTarget,
  TaskCompletionStatus,
  TaskStatus,
  WakeMode,
} from './constants';

export interface ScheduleAt {
  kind: 'at';
  at: string;
}

export interface ScheduleEvery {
  kind: 'every';
  everyMs: number;
  anchorMs?: number;
}

export interface ScheduleCron {
  kind: 'cron';
  expr: string;
  tz?: string;
  staggerMs?: number;
}

export interface ScheduleOnExit {
  kind: 'on-exit';
  command: string;
  cwd?: string;
}

export interface ScheduleStream {
  kind: 'stream';
  command: string[];
  cwd?: string;
  mode?: 'line' | 'match';
  match?: string;
  batchMs?: number;
  maxBatchBytes?: number;
}

export interface ScheduleEvent {
  kind: 'event';
  source: string;
}

export type EditableSchedule = ScheduleAt | ScheduleEvery | ScheduleCron;
export type Schedule = EditableSchedule | ScheduleOnExit | ScheduleStream | ScheduleEvent;

export interface AgentTurnPayload {
  kind: 'agentTurn';
  permissionMode?: 'read-only' | 'full';
  message: string;
  timeoutSeconds?: number;
  /** Empty string in an update input clears the native per-task model override. */
  model?: string;
  fallbacks?: string[];
  thinking?: string;
  allowUnsafeExternalContent?: boolean;
  lightContext?: boolean;
  toolsAllow?: string[];
}

export interface SystemEventPayload {
  kind: 'systemEvent';
  text: string;
  toolsAllow?: string[];
}

export interface CommandPayload {
  kind: 'command';
  argv: string[];
  cwd?: string;
  timeoutSeconds?: number;
  noOutputTimeoutSeconds?: number;
  outputMaxBytes?: number;
  toolsAllow?: string[];
}

export interface ScriptPayload {
  kind: 'script';
  script: string;
  timeoutSeconds?: number;
  toolBudget?: number;
  toolsAllow?: string[];
}

export interface GatewayManagedPayload {
  kind: 'heartbeat';
}

export type EditableScheduledTaskPayload = AgentTurnPayload | SystemEventPayload;
export type AgentTurnPayloadPatch = Omit<
  Partial<AgentTurnPayload>,
  'kind' | 'model' | 'fallbacks' | 'thinking' | 'timeoutSeconds'
> & {
  kind: 'agentTurn';
  model?: string | null;
  fallbacks?: string[] | null;
  thinking?: string | null;
  timeoutSeconds?: number | null;
};
export type SystemEventPayloadPatch = Partial<SystemEventPayload> & { kind: 'systemEvent' };
export type EditableScheduledTaskPayloadPatch = AgentTurnPayloadPatch | SystemEventPayloadPatch;
export type ScheduledTaskPayload =
  EditableScheduledTaskPayload | CommandPayload | ScriptPayload | GatewayManagedPayload;

export type ScheduledTaskSessionTarget = SessionTarget | 'current' | `session:${string}`;

export type ScheduledTaskManagement = 'editable' | 'advanced' | 'managed';
export type ScheduledTaskAdvancedFeature =
  | 'owner'
  | 'account-tool-policy'
  | 'pacing'
  | 'trigger'
  | 'failure-alert'
  | 'active-hours'
  | 'idle-only'
  | 'cyber-access-program'
  | 'plugin-command'
  | 'delete-after-run'
  | 'advanced-delivery'
  | 'command-environment'
  | 'command-input';

export interface ScheduledTaskDelivery {
  mode: DeliveryMode;
  channel?: string;
  to?: string;
  accountId?: string;
  bestEffort?: boolean;
}

export type TaskLastStatus = TaskStatus | null;

export interface ScheduledTaskRunDiagnostic {
  ts: number;
  source:
    | 'cron-preflight'
    | 'cron-setup'
    | 'model-preflight'
    | 'agent-run'
    | 'tool'
    | 'exec'
    | 'delivery';
  severity: 'info' | 'warn' | 'error';
  message: string;
  toolName?: string;
  exitCode?: number | null;
  truncated?: boolean;
}

export interface ScheduledTaskRunDiagnostics {
  summary?: string;
  entries: ScheduledTaskRunDiagnostic[];
}

export interface ScheduledTaskRunUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
}

export interface ScheduledTaskRunMetadata {
  completionStatus?: TaskCompletionStatus;
  errorReason?: string;
  diagnostics?: ScheduledTaskRunDiagnostics;
  deliverySuppressionReason?: string;
  model?: string;
  provider?: string;
  usage?: ScheduledTaskRunUsage;
}

export interface TaskState {
  nextRunAtMs: number | null;
  lastRunAtMs: number | null;
  lastStatus: TaskLastStatus;
  lastError: string | null;
  lastDurationMs: number | null;
  runningAtMs: number | null;
  consecutiveErrors: number;
  autoDisabled?: {
    reason: 'consecutive-failures' | 'schedule-errors';
    atMs: number;
    consecutiveErrors: number;
  };
  lastErrorReason?: string;
  lastDiagnostics?: ScheduledTaskRunDiagnostics;
  lastDiagnosticSummary?: string;
  consecutiveSkipped?: number;
  lastDeliveryStatus?: string;
  lastDeliveryError?: string;
}

export interface ScheduledTask {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  deleteAfterRun?: boolean;
  schedule: Schedule;
  sessionTarget: ScheduledTaskSessionTarget;
  wakeMode: WakeMode;
  payload: ScheduledTaskPayload;
  delivery: ScheduledTaskDelivery;
  agentId: string | null;
  sessionKey: string | null;
  /** Whether JustDo can safely round-trip edits for this native OpenClaw job. */
  management: ScheduledTaskManagement;
  /** Native declaration identity. Custom jobs can also have a declaration key. */
  declarationKey?: string | null;
  /** Native features intentionally preserved outside JustDo's basic editor. */
  advancedFeatures?: ScheduledTaskAdvancedFeature[];
  canSetExecutionPermission?: boolean;
  /** Opaque OpenClaw revision for operations that depend on the displayed configuration. */
  configRevision?: string | null;
  state: TaskState;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledTaskRun extends ScheduledTaskRunMetadata {
  id: string;
  taskId: string;
  sessionId: string | null;
  sessionKey: string | null;
  status: TaskStatus;
  summary: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
  deliveryStatus: string | null;
  deliveryError: string | null;
}

export interface ScheduledTaskRunWithName extends ScheduledTaskRun {
  taskName: string;
  systemManaged?: boolean;
}

export interface ScheduledTaskResult extends ScheduledTaskRun {
  taskName: string;
  systemManaged?: boolean;
  observedAt: string;
  readAt: string | null;
}

export interface ScheduledTaskSessionResolveContext {
  runId: string;
  status: TaskStatus;
  sessionId?: string | null;
  reason?: 'retry-exhausted';
}

export interface ScheduledTaskSessionHistory {
  sessionKey: string;
  messages: unknown[];
  unavailableReason?: 'not-found' | 'empty';
}

export interface ScheduledTaskResultQuery {
  taskId?: string;
  unreadOnly?: boolean;
  includeRoutine?: boolean;
  includeSystem?: boolean;
  limit?: number;
  cursor?: string;
}

export interface ScheduledTaskResultPage {
  results: ScheduledTaskResult[];
  nextCursor: string | null;
  unreadCount: number;
}

export interface ScheduledTaskInput {
  permissionMode?: import('./permissions').ScheduledTaskPermission;
  name: string;
  description: string;
  enabled: boolean;
  deleteAfterRun?: boolean;
  schedule: EditableSchedule;
  sessionTarget: SessionTarget;
  wakeMode: WakeMode;
  payload: EditableScheduledTaskPayload;
  delivery?: ScheduledTaskDelivery;
  agentId?: string | null;
  sessionKey?: string | null;
}

/** Native updates merge payload fields; null explicitly clears an override. */
export type ScheduledTaskUpdateInput = Omit<Partial<ScheduledTaskInput>, 'payload'> & {
  payload?: EditableScheduledTaskPayloadPatch;
  /** Changes the run's session mode while retaining the native tool scope. */
  executionPermission?: {
    mode: 'full' | null;
    expectedConfigRevision: string;
  };
};

export interface ScheduledTaskManualRunResult {
  enqueued: boolean;
  runId: string | null;
}

export interface ScheduledTaskRunPage {
  runs: ScheduledTaskRun[];
  hasMore: boolean;
  nextOffset: number | null;
}

export interface ScheduledTaskStatusEvent {
  taskId: string;
  state: TaskState;
  /** Full native projection also reconciles enabled and configuration changes. */
  task?: ScheduledTask;
}

export interface ScheduledTaskRunEvent {
  run: ScheduledTaskRunWithName;
}

export interface ScheduledTaskResultUpsertedEvent {
  result: ScheduledTaskResult;
  isNewUnread: boolean;
}

export interface ScheduledTaskUnreadCountEvent {
  unreadCount: number;
}

export interface ScheduledTaskChannelOption {
  value: string;
  label: string;
  /** Whether the channel is displayed as unavailable and cannot be selected. */
  disabled?: boolean;
  /** For multi-instance platforms, the account ID that
   *  identifies a specific bot instance.  Passed as `delivery.accountId` so the
   *  channel plugin can use the correct account instead of
   *  falling back to the `default` account. */
  accountId?: string;
}

export interface SystemTaskSettings {
  memoryDreamingEnabled: boolean;
  memoryAvailable: boolean;
}

export type SystemTaskSettingsPatch = Partial<Pick<SystemTaskSettings, 'memoryDreamingEnabled'>>;

export interface SchedulerSettings {
  enabled: boolean;
  skipMissedJobs: boolean;
  sessionRetention: string | false;
}

export interface SchedulerSettingsSnapshot {
  settings: SchedulerSettings;
  revision: string;
}

export interface SchedulerSettingsUpdate {
  patch: Partial<SchedulerSettings>;
  revision: string;
}
