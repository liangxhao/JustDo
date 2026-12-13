export const FileChannel = {
  List: 'workspace:list',
  Preview: 'workspace:preview',
  Review: 'workspace:review',
  Change: 'workspace:change',
} as const;

export interface FolderPage {
  entries: { name: string; directory: boolean }[];
  limited: boolean;
}

export type FilePreview = { version: string } & (
  | { type: 'text'; text: string }
  | { type: 'image'; url: string }
  | { type: 'binary' | 'large' });

export type FileEdit = { path: string; version: string } & (
  | { type: 'save'; text: string }
  | { type: 'rename'; name: string }
  | { type: 'trash' });

export interface FileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  before?: string;
  after?: string;
}

export interface FileReview {
  changes: FileChange[];
  limited: boolean;
}

export interface FilesBridge {
  list(workspace: string, path: string): Promise<FolderPage | null>;
  preview(workspace: string, path: string): Promise<FilePreview | null>;
  review(workspace: string): Promise<FileReview | null>;
  change(workspace: string, edit: FileEdit): Promise<boolean>;
}
