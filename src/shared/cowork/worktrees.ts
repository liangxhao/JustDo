import type { ModelInfo } from '../protocol.js';

export const WorktreeChannel = {
  Inspect: 'worktrees:inspect', Root: 'worktrees:root', Apply: 'worktrees:apply',
} as const;

export interface Worktree {
  path: string;
  commit: string;
  branch?: string;
  unavailable: boolean;
}

export interface WorktreeState {
  workspace?: string;
  root: string;
  custom: boolean;
  problem?: 'noFolder' | 'noRepository' | 'noGit' | 'unavailable';
  rows: Worktree[];
}

export type WorktreeAction = { workspace: string; commit: string } & (
  | { type: 'create'; name: string; root: string }
  | { type: 'switch'; path: string }
);

export interface WorktreeBridge {
  inspect(): Promise<WorktreeState>;
  root(custom: boolean): Promise<WorktreeState>;
  apply(request: WorktreeAction): Promise<ModelInfo>;
}

export function validTreeName(input: unknown): input is string {
  return typeof input === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,47}$/u.test(input) &&
    !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i.test(input);
}
