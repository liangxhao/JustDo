import type {
  AgentExecutionSelection,
  AgentExecutionSelectionOrigin,
  SessionExecutionBindingMetadata,
} from '@app-plugin/sdk/agent-execution';
import type { AppMainHost } from '@app-plugin/sdk/main';
import type { PermissionMode } from '@runtime-services/sdk/permissions';

export type TeamHostGatewayRequest = AppMainHost['requestGateway'];

/** Live host capabilities. The plugin never imports or owns the application's controllers. */
export interface TeamHostSession {
  id: string;
  agentId: string;
  title: string;
  cwd: string;
  executionMode: 'local' | 'sandbox';
  permissionMode: PermissionMode;
  external?: unknown;
  nativeSessionKey?: string;
  nativeParentSessionId?: string;
  historyBinding?: { sessionKey: string; nativeSessionId: string };
}

export interface TeamHostAgent {
  id: string;
  name: string;
  description: string;
  model: string;
  enabled: boolean;
  deletedAt?: number | null;
  executionSelection?: AgentExecutionSelection;
  executionRevision?: number;
  runtimeTargetId?: string;
}

export interface TeamHostRuntimeAgent extends TeamHostAgent {
  runtimeTargetId: string;
}

export interface TeamHostRun {
  sessionId: string;
  clientTurnId: string;
  rootRunId?: string;
  acceptedAt?: number;
  state: 'running' | 'completed' | 'failed' | 'aborted';
}

export interface TeamHostStore {
  getSession(id: string): TeamHostSession | null;
  getSessionExecutionBinding?(id: string): SessionExecutionBindingMetadata | null;
  getSessionByNativeKey(key: string): TeamHostSession | null;
  getAgent(id: string): TeamHostAgent | null;
  listAgents(): TeamHostAgent[];
  listRuntimeAgents?(): TeamHostRuntimeAgent[];
  getSessionRuns(sessionId: string): TeamHostRun[];
  getSessionRunByClientTurnId(clientTurnId: string): TeamHostRun | null;
  getGoalExecutionSnapshot(sessionId: string): unknown;
  listPlanHandoffs(sessionId: string): { artifact: { workspaceRoot?: string } }[];
  createSession(
    title: string,
    cwd: string,
    executionMode?: TeamHostSession['executionMode'],
    skillIds?: string[],
    agentId?: string,
    permissionMode?: PermissionMode,
    modelRef?: string,
  ): TeamHostSession;
  createSessionWithExecution?(input: {
    title: string;
    cwd: string;
    executionMode?: TeamHostSession['executionMode'];
    skillIds?: string[];
    agentId: string;
    permissionMode?: PermissionMode;
    modelRef?: string;
    requirePolicyOwner?: boolean;
    execution: {
      selection: AgentExecutionSelection;
      sourceRevision: number | null;
      origin: AgentExecutionSelectionOrigin;
      preparedModelRef?: string;
    };
  }): TeamHostSession;
  deleteSession(sessionId: string): void;
}

export interface TeamHostRouter {
  prepareSession(sessionId: string, options?: {
    requiredUseCase?: 'conversation' | 'collaboration' | 'discussion' | 'organizer';
    modelRef?: string;
  }): Promise<{ sessionKey: string; gatewaySessionId: string }>;
  getSessionRuntimeStatus(
    sessionId: string,
    options?: {
      includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean;
      targeted?: boolean; expectedSessionId?: string; expectedLifecycleRevision?: string | null;
    },
  ): Promise<{ known: boolean; running: boolean; mainRunning: boolean; subagentRunning: boolean }>;
  stopSession(sessionId: string): Promise<void>;
  onSessionDeleted(
    sessionId: string,
    agentId?: string,
    sessionKeys?: string[],
    workspaceRoots?: string[],
  ): void;
}

export interface TeamHostRuntime {
  captureGatewayResponseContext(): { isCurrent(): boolean } | null;
  getPlanMode(sessionId: string): Promise<{ enabled: boolean }>;
  getGoalExecution(sessionId: string):
    | {
        goalId?: string;
        phase: string;
        identityPending?: boolean;
      }
    | null
    | undefined;
}
