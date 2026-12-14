import type { AssistantRuntimeModelOverride } from '@shared/agents/agentExecutionSelection';
import type { CoworkAttachmentPayload } from '@shared/cowork/attachments';
import type { CoworkInteractionKind } from '@shared/cowork/interactions/interactions';
import type { SessionRunTiming } from '@shared/cowork/sessionRun';
import type { CoworkSessionSource } from '@shared/cowork/sessionSource';
import type { ExternalSessionMetadata } from '@shared/integrations/externalSession';

export type { CoworkAttachmentPayload } from '@shared/cowork/attachments';

// Cowork session status
export type CoworkSessionStatus = 'idle' | 'running' | 'completed' | 'error';

// Session Group types
export interface SessionGroup {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  createdAt: number;
}

export interface CreateGroupInput {
  name: string;
  color?: string;
}

export interface UpdateGroupInput {
  name?: string;
  color?: string;
  sortOrder?: number;
}

// Group color presets — balanced accents that remain distinct in light and dark themes
export const GROUP_COLORS = [
  '#ef6a6a', // coral
  '#e9894a', // amber
  '#d6a51d', // ochre
  '#84b83f', // leaf
  '#3daf7d', // emerald
  '#359daf', // cyan
  '#4f8edc', // blue
  '#6f7ed8', // indigo
  '#956fd1', // violet
  '#bf68bd', // orchid
  '#d96893', // rose
  '#8b72ca', // amethyst
  '#52a96a', // green
  '#74839a', // slate
  '#81766f', // stone
  '#9297a3', // gray
];

// Cowork execution mode
export type CoworkExecutionMode = 'local' | 'sandbox';
export type CoworkAgentEngine = 'openclaw';

// Cowork session
export interface CoworkSession {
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
  executionSelection?: import('@shared/agents/agentExecutionSelection').AgentExecutionSelection;
  branchCreationPending?: boolean;
  handoffSource?: import('../../../shared/agents/agents').AgentHandoffSource;
  forkSource?: {
    sessionId?: string;
    title: string;
    entryId: string;
  };
  external?: ExternalSessionMetadata;
  source?: CoworkSessionSource;
  historyBinding?: import('@shared/app/startup/history').HistorySessionBinding;
  nativeSessionKey?: string;
  nativeParentSessionId?: string;
  createdAt: number;
  updatedAt: number;
}

// Cowork configuration
export interface CoworkConfig {
  showWorktreeCheckbox?: boolean;
  allowMainAgentSwitch?: boolean;
  workingDirectory: string;
  executionMode: CoworkExecutionMode;
  agentEngine: CoworkAgentEngine;
  permissionMode: PermissionMode;
  maxGoalContinuationTurns?: number;
  maxRetainedDisplayTabs?: number;
}

export type CoworkConfigUpdate = Partial<
  Pick<
    CoworkConfig,
    | 'showWorktreeCheckbox'
    | 'workingDirectory'
    | 'allowMainAgentSwitch'
    | 'executionMode'
    | 'agentEngine'
    | 'permissionMode'
    | 'maxGoalContinuationTurns'
    | 'maxRetainedDisplayTabs'
  >
>;

export interface CoworkApiConfig {
  apiKey: string;
  baseURL: string;
  model: string;
  headers?: Record<string, string>;
  apiType?: 'openai';
}

export type { OpenClawEnginePhase, OpenClawEngineStatus } from '@shared/openclaw/engineStatus';

// Cowork pending extension interaction request
export interface CoworkInteractionRequest {
  sessionId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  requestId: string;
  toolUseId?: string | null;
  interactionKind?: CoworkInteractionKind;
  origin?: import('@shared/cowork/interactions/interactions').CoworkInteractionOrigin;
}

export type CoworkInteractionPresentation = 'modal' | 'floating';

export type CoworkInteractionResult =
  | {
      behavior: 'submit';
      updatedInput?: Record<string, unknown>;
      toolUseID?: string;
    }
  | {
      behavior: 'cancel';
      message: string;
      interrupt?: boolean;
      toolUseID?: string;
    };

// Cowork extension interaction response
export interface CoworkInteractionResponse {
  requestId: string;
  result: CoworkInteractionResult;
}

// Session summary for list display (without full messages)
export interface CoworkSessionSummary {
  branchCreationPending?: boolean;
  historyBinding?: import('@shared/app/startup/history').HistorySessionBinding;
  nativeSessionKey?: string;
  collaboration?: { memberCount: number; deleting: boolean };
  id: string;
  title: string;
  status: CoworkSessionStatus;
  pinned: boolean;
  groupId?: string | null;
  cwd?: string;
  agentId?: string;
  external?: ExternalSessionMetadata;
  source?: CoworkSessionSource;
  createdAt: number;
  updatedAt: number;
}

// Start session options
export interface CoworkStartOptions {
  appWorkspaceRequestId?: string;
  worktree?: boolean;
  prompt: string;
  /** Runtime-only prompt; the visible optimistic message and title still use prompt. */
  gatewayPrompt?: string;
  cwd?: string;
  title?: string;
  activeSkillIds?: string[];
  agentId?: string;
  /** Qualified model choice captured before first-turn preparation. */
  modelRef?: string;
  requireExternalModel?: true;
  externalRuntimeModel?: AssistantRuntimeModelOverride;
  attachments?: CoworkAttachmentPayload[];
  clientTurnId?: string;
  startedAt?: number;
}

export type { SessionRunTiming };

// IPC result types
export interface CoworkSessionResult {
  success: boolean;
  session?: CoworkSession;
  error?: string;
}

export interface CoworkSessionListResult {
  success: boolean;
  sessions?: CoworkSessionSummary[];
  error?: string;
}

export interface CoworkConfigResult {
  success: boolean;
  config?: CoworkConfig;
  error?: string;
}

import type { PermissionMode } from '@shared/security/approvals';
