import type { AnswerItem, InlineAttachment, PermissionMode, RunStatus, SessionView } from './protocol.js';

export type ExternalConversationSource = 'external' | 'chrome';

/** Main-issued ownership, never accepted as a public app-server parameter. */
export type ExternalConversationBinding = { scope: string; generation: string } | { scope: string; readOnly: true };

export function sameConversationBinding(first?: ExternalConversationBinding, second?: ExternalConversationBinding): boolean {
  if (!first || !second) return first === second;
  if (first.scope !== second.scope) return false;
  return 'generation' in first ? 'generation' in second && first.generation === second.generation : 'readOnly' in second;
}

export const ExternalGoalStatus = {
  Active: 'active', Paused: 'paused', Blocked: 'blocked', UsageLimited: 'usageLimited', BudgetLimited: 'budgetLimited', Complete: 'complete',
} as const;
export type ExternalGoalStatus = typeof ExternalGoalStatus[keyof typeof ExternalGoalStatus];

export interface ExternalGoal {
  threadId: string;
  objective: string;
  status: ExternalGoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export const ChromePermissionMode = { Ask: 'ask', Smart: 'auto', Full: 'full' } as const;
export type ChromePermissionMode = typeof ChromePermissionMode[keyof typeof ChromePermissionMode];

export function isChromePermissionMode(value: unknown): value is ChromePermissionMode {
  return value === ChromePermissionMode.Ask || value === ChromePermissionMode.Smart || value === ChromePermissionMode.Full;
}

export interface ExternalThread {
  id: string;
  source: ExternalConversationSource;
  title: string;
  createdAt: number;
  updatedAt: number;
  cwd?: string;
  model: string;
  permissionMode: PermissionMode;
  chromePermission?: ChromePermissionMode;
  hasMessages: boolean;
  status: RunStatus;
  binding?: ExternalConversationBinding;
  activeRunId?: string;
  activeClientTurnId?: string;
  lastTurn?: { clientTurnId: string; runId: string; outcome: NonNullable<SessionView['outcome']>; executionSettled: true };
}

export type ExternalConversationAction =
  | { kind: 'list' }
  | { kind: 'create'; title?: string; cwd?: string; workspaceSelected?: true; model?: string;
      permissionMode?: PermissionMode; chromePermission?: ChromePermissionMode }
  | { kind: 'read'; sessionId: string }
  | { kind: 'resume'; sessionId: string; cwd?: string; model?: string }
  | { kind: 'rename'; sessionId: string; title: string }
  | { kind: 'setWorkspace'; sessionId: string; cwd: string; expectedCwd?: string }
  | { kind: 'file-message'; sessionId: string; messageId: string }
  | { kind: 'preview'; sessionId: string; messageId: string | number; index: number }
  | { kind: 'send'; sessionId: string; clientTurnId: string; text: string; uploads?: InlineAttachment[];
      expectedCwd?: string | null; model?: string; permissionMode?: PermissionMode; chromePermission?: ChromePermissionMode;
      websiteAdmission?: true;
      pageContext?: { title?: string; url?: string; text?: string } }
  | { kind: 'stop'; sessionId: string; runId: string }
  | { kind: 'approve'; sessionId: string; runId: string; id: string; allow: boolean }
  | { kind: 'answer'; sessionId: string; runId: string; questionId: string; answers: AnswerItem[] | null }
  | { kind: 'goal-get'; sessionId: string }
  | { kind: 'goal-set'; sessionId: string; mutationId: string; objective?: string; status?: ExternalGoalStatus; tokenBudget?: number | null }
  | { kind: 'goal-clear'; sessionId: string; mutationId: string }
  | { kind: 'disconnect'; cancel: boolean };

export interface ExternalConversationCommand {
  type: 'externalConversation';
  source: ExternalConversationSource;
  // The authenticated transport supplies this identity, never the remote request.
  clientId: string;
  binding?: ExternalConversationBinding;
  action: ExternalConversationAction;
}

type ExternalConversationFailure = 'invalid' | 'unavailable' | 'not-found' | 'busy' | 'unknown' |
  'invalid-attachments' | 'workspace-unavailable' | 'model-unavailable' | 'duplicate' | 'forbidden' | 'goal-outcome-unknown' | 'profile-inactive';

export type ExternalConversationReply =
  | { ok: true; threads?: ExternalThread[]; thread?: ExternalThread; view?: SessionView; runId?: string; preview?: InlineAttachment;
      fileMessage?: { cwd: string; message: SessionView['messages'][number] };
      goal?: ExternalGoal | null; cleared?: boolean }
  | { ok: false; code: ExternalConversationFailure; runId?: string };

export interface ExternalConversationEvent {
  externalConversationEvent: true;
  source: ExternalConversationSource;
  sessionId: string;
  runId: string;
  clientTurnId: string;
  clientId: string;
  view: SessionView;
  executionSettled?: true;
}

export interface ExternalGoalEvent {
  externalGoalEvent: true;
  source: 'external';
  sessionId: string;
  goal: ExternalGoal | null;
  mutationId?: string;
  clientId?: string;
  clientTurnId?: string;
}

export interface ExternalWorkspaceEvent {
  externalWorkspaceEvent: true;
  source: 'chrome';
  sessionId: string;
  cwd: string;
}

export type ExternalConversationNotification = ExternalConversationEvent | ExternalGoalEvent | ExternalWorkspaceEvent;

export interface WebsiteAdmissionRequest {
  websiteAdmission: string;
  clientId: string;
  sessionId: string;
  clientTurnId: string;
}

export type WebsiteAdmissionDecision = { type: 'websiteAdmission'; id: string; allowed: boolean };
