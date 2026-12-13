export const TreeChannel = 'workspace:file-tree';

export type TreeMutation =
  | { kind: 'rename'; path: string; name: string }
  | { kind: 'create-directory'; path: string; name: string }
  | { kind: 'trash'; path: string }
  | { kind: 'paste'; path: string };

export type TreeRequest =
  | { action: 'clipboard' }
  | { action: 'transfer'; path: string; mode: 'copy' | 'move' }
  | { action: 'copy-path'; path: string }
  | { action: 'prepare'; mutation: TreeMutation }
  | { action: 'apply'; mutation: TreeMutation; revision: string };

export type TreeError = 'unavailable' | 'clipboard-changed' | 'already-exists' | 'changed' | 'failed';
export type TreeResult<T> = { ok: true; value: T } | { ok: false; error: TreeError };

export interface TreePreparation {
  revision: string;
  affected: string[];
}

export interface TreeCompletion {
  path?: string;
  removed: string[];
  cancelled?: boolean;
}

export interface FileTreeBridge {
  clipboard(workspace: string): Promise<{ available: boolean; canPaste: boolean } | null>;
  transfer(workspace: string, path: string, mode: 'copy' | 'move'): Promise<boolean>;
  copyPath(workspace: string, path: string): Promise<boolean>;
  prepare(workspace: string, mutation: TreeMutation): Promise<TreeResult<TreePreparation>>;
  apply(workspace: string, mutation: TreeMutation, revision: string): Promise<TreeResult<TreeCompletion>>;
}

export function workspaceParent(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}
