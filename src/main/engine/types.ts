import type { AgentExecutionUseCase } from '../../../plugins/sdk/app-plugin-sdk/agent-execution';
import { AskUserInteractionEvent } from '../../shared/cowork/interactions/askUserQuestion';
import type { SessionRuntimeActivity } from '../../shared/cowork/sessionRun';
import type { CoworkSubtaskChangedEvent } from '../../shared/cowork/subagentDetails';
import type { OpenClawSkillSource } from '../../shared/plugins/skills';
import type { PermissionMode } from '../../shared/security/approvals';

export type CoworkAgentEngine = 'openclaw';

export type GatewayRequestOptions = {
  timeoutMs?: number;
  /** Main-owned admission check. Runs before connection preparation and native dispatch. */
  assertBeforeSend?: () => void;
};

export type CoworkRuntimeStatusOptions = {
  includeSubagents?: boolean;
  forceRefresh?: boolean;
  fullScan?: boolean;
  /** Read native activity for this exact conversation without a global roster scan. */
  targeted?: boolean;
  /** Main-owned status refresh may reconcile exact disconnected runs; admission stays read-only. */
  reconcileDisconnected?: boolean;
  expectedSessionId?: string;
  expectedLifecycleRevision?: string | null;
};

// ============================================================
// Gateway Skill Types
// ============================================================

/**
 * Gateway skill status response from skills.status RPC.
 */
export interface GatewaySkillStatus {
  workspaceDir: string;
  managedSkillsDir: string;
  skills: GatewaySkillEntry[];
}

/**
 * Single skill entry in skills.status response.
 */
export interface GatewaySkillEntry {
  name: string;
  description: string;
  clawhub?:
    | { status: 'linked'; valid: true; installedVersion: string }
    | { status: 'invalid'; valid: false; installedVersion?: string };
  source: OpenClawSkillSource;
  bundled: boolean;
  filePath: string;
  baseDir: string;
  skillKey: string;
  primaryEnv?: string;
  emoji?: string;
  homepage?: string;
  always: boolean;
  eligible: boolean;
  disabled: boolean;
  blockedByAllowlist: boolean;
  missing: GatewaySkillMissing;
  install: GatewaySkillInstallOption[];
  configChecks: Array<{ path: string; satisfied: boolean }>;
}

/**
 * Missing requirements for a skill.
 */
export interface GatewaySkillMissing {
  bins: string[];
  anyBins?: string[];
  env: string[];
  config: string[];
  os: string[];
}

/**
 * Install option for a skill with missing requirements.
 */
export interface GatewaySkillInstallOption {
  id: string;
  kind: 'brew' | 'node' | 'go' | 'uv' | 'download' | 'script';
  label: string;
  bins?: string[];
  formula?: string;
  url?: string;
  hint?: string;
  optional?: boolean;
}

/**
 * Parameters for skills.update RPC (config mode).
 */
export interface SkillUpdateParams {
  skillKey: string;
  enabled?: boolean;
  apiKey?: string | { source: string; provider: string; id: string };
  env?: Record<string, string>;
}

/**
 * Result from the skills.update RPC.
 */
export interface SkillRpcResult {
  ok: boolean;
  error?: string;
  message?: string;
}

// ============================================================
// End Gateway Skill Types
// ============================================================

export interface CoworkRuntimeEvents {
  [AskUserInteractionEvent.Changed]: (event: { sessionId?: string; requestId?: string }) => void;
  gatewayReady: () => void;
  gatewayDisconnected: () => void;
  gatewayEvent: (event: import('./gateway/types').GatewayEventFrame) => void;
  diagnosticCancellation: (event: {
    sessionId: string;
    nativeRunId?: string;
    phase: 'requested' | 'acknowledged' | 'failed';
    userInitiated: boolean;
  }) => void;
  diagnosticConnection: (event: {
    connected: boolean;
    runs: Array<{ sessionId: string; nativeRunId: string }>;
  }) => void;
  activity: (sessionId: string, kind: 'user' | 'other', timestamp: number) => void;
  complete: (sessionId: string, finalStatus: 'idle' | 'running' | 'completed' | 'error') => void;
  error: (sessionId: string, error: string) => void;
  sessionStopped: (sessionId: string) => void;
  sessionDeleted: (sessionId: string) => void;
  cronChanged: (payload: unknown) => void;
  workboardChanged: (payload: unknown) => void;
  taskChanged: (event: CoworkSubtaskChangedEvent) => void;
}

import type { CoworkAttachmentPayload } from '../../shared/cowork/attachments';

/** Main-owned identity captured after all asynchronous preparation. */
export interface CoworkNativeSendBinding {
  sessionKey: string;
  nativeSessionId: string;
  lifecycleRevision: string;
  clientGeneration: number;
}

export interface CoworkNativeAcceptedBinding extends CoworkNativeSendBinding {
  nativeRunId: string;
  clientTurnId: string;
}

/** Main-owned continuation custody for an interactive client that owns the original send. */
export interface CoworkAutomaticErrorRetryOwner {
  isCurrent(): boolean;
  prepareSuccessor(binding: CoworkNativeSendBinding & {
    predecessorRunId: string;
    runId: string;
    attempt: number;
  }): void;
  confirmSuccessor(runId: string): void;
  rejectSuccessor(runId: string): void;
}

export type CoworkStartOptions = {
  /** Main-proven ordinary desktop send, never accepted as an IPC option. */
  automaticErrorRetry?: boolean;
  automaticErrorRetryOwner?: CoworkAutomaticErrorRetryOwner;
  /** Main-validated composer selection for the initial native admission. */
  initialModelRef?: string;
  /** Main-owned adoption of a prepared homepage App incarnation. Never accepted from IPC. */
  expectedInitialSessionId?: string;
  /** Main-owned preparation at the actual native send boundary. */
  beforeNativeSend?: () => Promise<void>;
  /** Synchronous Main-only wire admission; incompatible with dispatchChatSend. */
  finalSyncAdmission?: (binding: CoworkNativeSendBinding) => void;
  /** Observes an explicit raw native ACK; never a locally inferred run identity. */
  onNativeAccepted?: (binding: CoworkNativeAcceptedBinding) => void;
  /** Called only once the owning sender has closed without issuing native chat.send. */
  onNativeSendAbandoned?: () => Promise<void>;
  skillIds?: string[];
  workspaceRoot?: string;
  confirmationMode?: 'modal' | 'text';
  attachments?: CoworkAttachmentPayload[];
  agentId?: string;
  clientTurnId?: string;
  /** Main-owned prompt-only input policy, never accepted as an IPC option. */
  interpretSlashCommands?: boolean;
  planMode?: boolean;
  /** Ordinary desktop first turns may use native default-off after confirmed creation. */
  allowDefaultPlanModeOff?: true;
  /** Trusted local transport metadata supplied to the model but omitted from transcript history. */
  untrustedContext?: string;
  /** Main-process admission receipt; never supplied across IPC. */
  onAccepted?: (prepared?: CoworkPreparedSession) => void;
  /** Main-owned, one-shot delegate to the originating application Renderer. */
  dispatchChatSend?: (
    params: Record<string, unknown>,
    prepared: CoworkPreparedSession,
  ) => Promise<unknown>;
};

export type CoworkStopOptions = {
  /** Continue local cleanup when Gateway confirmation is unavailable. */
  bestEffort?: boolean;
  /** Set only by an explicit user stop/cancel action. */
  diagnosticUserInitiated?: boolean;
};

export type CoworkPrepareSessionOptions = {
  requiredUseCase?: AgentExecutionUseCase;
  /** Cancels read-only preparation before native creation or input admission. */
  signal?: AbortSignal;
  /** Explicit initial selection; ordinary continuation preparation preserves native choices. */
  modelRef?: string;
  allowDefaultPlanModeOff?: true;
  expectedSessionId?: string;
  /** Main's branch creation handler only; ordinary sends must respect the persistent fence. */
  pendingBranchPreparation?: true;
  permissionMode?: PermissionMode;
  workspaceRoot?: string;
  agentId?: string;
};

export type CoworkPreparedSession = {
  sessionKey: string;
  gatewaySessionId: string;
  lifecycleRevision?: string;
  defaultPlanModeOffGeneration?: number;
};

export interface CoworkGenerateTitleOptions {
  nativeSessionId?: string;
  timeoutMs?: number;
}

export interface CoworkRuntime {
  armAutomaticErrorRetry?(sessionId: string, clientTurnId: string): Promise<void>;
  cancelAutomaticErrorRetry?(sessionId: string): void;
  getAutomaticErrorRetry?(sessionId: string): import('../../shared/cowork/automaticErrorRetry').AutomaticErrorRetryPresentation | null;
  on<U extends keyof CoworkRuntimeEvents>(event: U, listener: CoworkRuntimeEvents[U]): this;
  off<U extends keyof CoworkRuntimeEvents>(event: U, listener: CoworkRuntimeEvents[U]): this;
  startSession(sessionId: string, prompt: string, options?: CoworkStartOptions): Promise<void>;
  prepareSession(
    sessionId: string,
    options?: CoworkPrepareSessionOptions,
  ): Promise<CoworkPreparedSession>;
  stopSession(sessionId: string, options?: CoworkStopOptions): Promise<void>;
  registerUnknownSessionRun?(
    sessionId: string,
    runId: string,
    options?: { cancelled?: boolean },
  ): void;
  stopAllSessions(): Promise<void>;
  isSessionActive(sessionId: string): boolean;
  isSessionPreparing?(sessionId: string): boolean;
  hasUnconfirmedSessionPreparation?(sessionId: string): boolean;
  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null;
  onSessionDeleted?(
    sessionId: string,
    agentId?: string,
    sessionKeys?: string[],
    workspaceRoots?: string[],
    nativeAlreadyDeleted?: boolean,
  ): void;
  /**
   * Generate a session title using the configured model.
   * Optional: only implemented by OpenClawRuntimeAdapter which has Gateway access.
   * @param userIntent The user's initial prompt to generate title from
   * @param options Local session context and timeout.
   * @returns Generated title, or fallback if generation fails
   */
  generateTitle?(userIntent: string | null, options?: CoworkGenerateTitleOptions): Promise<string>;
  /**
   * Patch the model for a session via OpenClaw gateway sessions.patch API.
   * Optional: only implemented by OpenClawRuntimeAdapter which has Gateway access.
   * @param sessionId The session ID to patch
   * @param model The qualified model reference (e.g. "provider/model-id")
   * @param agentId The agent ID (defaults to 'main')
   */
  patchSessionModel?(
    sessionId: string,
    model: string,
    agentId?: string,
  ): Promise<
    | {
        ok: true;
        modelRef: string;
        appliesTo: 'next-turn' | 'subsequent-calls';
        source: 'gateway' | 'local-cache' | 'agent-default';
      }
    | {
        ok: false;
        error: string;
        modelRef?: string;
        source?: 'gateway' | 'local-cache' | 'agent-default';
      }
  >;
  getSessionModel?(
    sessionId: string,
    agentId?: string,
  ): Promise<
    | {
        ok: true;
        modelRef: string;
        appliesTo: 'next-turn' | 'subsequent-calls';
        source: 'gateway' | 'local-cache' | 'agent-default';
      }
    | {
        ok: false;
        error: string;
        modelRef?: string;
        source?: 'gateway' | 'local-cache' | 'agent-default';
      }
  >;
  getSessionRuntimeStatus?(
    sessionId: string,
    options?: CoworkRuntimeStatusOptions,
  ): Promise<SessionRuntimeActivity>;
  getSessionRuntimeStatuses?(
    sessionIds: string[],
    options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
  ): Promise<Record<string, SessionRuntimeActivity>>;
}
