import type { ModelInfo } from '../protocol.js';

export const WorktreeChannel = {
  Inspect: 'worktrees:inspect', Root: 'worktrees:root', Start: 'worktrees:start',
} as const;

export interface Worktree {
  path: string;
  commit: string;
  branch?: string;
  unavailable: boolean;
}

export type WorktreeProblem =
  | 'noFolder' | 'noRepository' | 'noCommit' | 'noGit' | 'unavailable'
  | 'changed' | 'storage' | 'checkout' | 'runtimeUnavailable';

export interface WorktreeState {
  workspace?: string;
  root: string;
  custom: boolean;
  problem?: WorktreeProblem;
  rows: Worktree[];
}

export type WorktreeAction = { workspace: string; commit: string } & (
  | { type: 'create'; root: string }
  | { type: 'switch'; path: string }
);

export interface WorktreeStartRequest {
  sessionId: string;
  action: WorktreeAction;
  text: string;
  tokens: string[];
}

export interface WorktreeStartResult {
  model: ModelInfo;
  status: 'accepted' | 'notSent' | 'unknown' | 'invalidAttachments';
  problem?: WorktreeProblem;
  sessionId?: string;
}

export interface WorktreeBridge {
  inspect(): Promise<WorktreeState>;
  root(custom: boolean): Promise<WorktreeState>;
  start(request: WorktreeStartRequest): Promise<WorktreeStartResult>;
}
