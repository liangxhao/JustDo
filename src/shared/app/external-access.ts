import type { ExternalConversationSource } from '../external-conversations.js';
import type { InlineAttachment, RunStatus, SessionView } from '../protocol.js';

export const ExternalAccessChannel = {
  Status: 'external-access:status',
  Configure: 'external-access:configure',
  Rotate: 'external-access:rotate',
  CopyConfiguration: 'external-access:copy-configuration',
  CopyWebSocket: 'external-access:copy-websocket',
  List: 'external-access:list',
  MoreOfficial: 'external-access:more-official',
  Read: 'external-access:read',
  Preview: 'external-access:preview',
  ReleaseView: 'external-access:release-view',
  Update: 'external-access:update',
  OfficialProfile: 'external-access:official-profile',
  SelectOfficialProfile: 'external-access:select-official-profile',
} as const;

export type ExternalViewerSource = ExternalConversationSource | 'official';
export type ExternalViewerRef = { source: ExternalViewerSource; id: string; scope: string };

export interface ExternalViewerThread extends ExternalViewerRef {
  title: string;
  updatedAt: number;
  cwd?: string;
  model?: string;
  status: RunStatus;
  archived?: boolean;
  inCurrentScope?: boolean;
  canContinue?: boolean;
}

export interface ExternalViewerCatalog {
  threads: ExternalViewerThread[];
  officialMore: boolean;
}

export type ExternalViewerUpdate =
  | { type: 'catalog' }
  | { type: 'view'; ref: ExternalViewerRef; view: SessionView }
  | { type: 'refresh'; ref: ExternalViewerRef };

export function externalViewerKey(ref: ExternalViewerRef) {
  return JSON.stringify([ref.source, ref.scope, ref.id]);
}

export interface ExternalAccessStatus {
  launcher?: string;
  bridgeReady: boolean;
  configuredPort?: number;
  webSocketUrl?: string;
  restartRequired: boolean;
  webSocketError?: 'port-in-use' | 'unavailable';
}

export interface ExternalAccessBridge {
  status(): Promise<ExternalAccessStatus>;
  configure(port?: number): Promise<ExternalAccessStatus>;
  rotate(): Promise<ExternalAccessStatus>;
  copyConfiguration(value: string): Promise<boolean>;
  copyWebSocket(): Promise<boolean>;
  list(): Promise<ExternalViewerCatalog>;
  moreOfficial(): Promise<ExternalViewerCatalog>;
  read(ref: ExternalViewerRef): Promise<SessionView | undefined>;
  releaseView(ref: ExternalViewerRef): void;
  subscribe(listener: (update: ExternalViewerUpdate) => void): () => void;
  preview(ref: ExternalViewerRef, messageId: string | number, index: number): Promise<InlineAttachment>;
  officialProfile(): Promise<string>;
  selectOfficialProfile(reset?: true): Promise<string | undefined>;
}
