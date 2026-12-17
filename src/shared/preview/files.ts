import type { FileTreeBridge } from './file-tree.js';

export const FileChannel = {
  List: 'workspace:list',
  Preview: 'workspace:preview',
  PreviewImage: 'workspace:preview-image',
  PreviewMessageMedia: 'workspace:preview-message-media',
  ReleaseMessageMedia: 'workspace:release-message-media',
  PreviewLayout: 'workspace:preview-layout',
  Open: 'workspace:open-file',
  DragDelivery: 'workspace:drag-delivery',
  Review: 'workspace:review',
  Change: 'workspace:change',
} as const;

export interface FolderPage {
  entries: { name: string; directory: boolean }[];
  limited: boolean;
}

export type FilePreview = { version: string } & (
  | { type: 'text'; text: string; format?: 'markdown' }
  | { type: 'image'; url: string }
  | { type: 'pdf'; url: string }
  | { type: 'audio' | 'video'; url: string }
  | { type: 'html'; url: string; text?: string; encoding?: 'invalid' | 'large' }
  | { type: 'drawio'; diagram: { title: string; xml: string } }
  | { type: 'binary' | 'large' | 'invalid-text' });

export interface FilePreviewBounds { x: number; y: number; width: number; height: number }
export type MessageMediaKind = 'image' | 'audio' | 'video';
export interface MessageMediaPreview { type: MessageMediaKind; url: string }
export type FileOpenAction = 'default' | 'reveal' | 'choose' | 'chrome';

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
  tree: FileTreeBridge;
  list(workspace: string, path: string): Promise<FolderPage | null>;
  preview(workspace: string, path: string): Promise<FilePreview | null>;
  previewImage(workspace: string, path: string, source: string): Promise<string | null>;
  previewMessageMedia(sessionId: string, workspace: string, path: string): Promise<MessageMediaPreview | null>;
  releaseMessageMedia(url: string): Promise<void>;
  layout(workspace: string, url: string, bounds: FilePreviewBounds | null): Promise<boolean>;
  open(workspace: string, path: string, action: FileOpenAction, navigationSuffix?: string): Promise<boolean>;
  dragDelivery(sessionId: string, workspace: string, path: string): Promise<boolean>;
  review(workspace: string): Promise<FileReview | null>;
  change(workspace: string, edit: FileEdit): Promise<boolean>;
}
