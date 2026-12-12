export const MemoryLibrary = {
  Knowledge: 'knowledge',
  Wiki: 'wiki',
} as const;

export type MemoryLibrary = (typeof MemoryLibrary)[keyof typeof MemoryLibrary];

interface MemoryLibraryRequest {
  library: MemoryLibrary;
  agentId: string;
  scope?: string;
  offset?: number;
}

export interface MemoryLibraryBrowseRequest extends MemoryLibraryRequest {
  query?: string;
  snapshot?: string;
}

export interface MemoryLibraryReadRequest extends MemoryLibraryRequest {
  id: string;
  recordHash?: string;
}

export interface MemoryLibraryEntry {
  id: string;
  title: string;
  kind: string;
  updatedAt?: string;
  lifecycle?: string;
}

export interface MemoryLibraryBrowse {
  entries: MemoryLibraryEntry[];
  scope?: string;
  snapshot?: string;
  nextOffset?: number;
  limited?: boolean;
  overviewHasPages?: boolean;
}

export interface MemoryLibrarySource {
  label: string;
  excerpt?: string;
  verified?: boolean;
  truncated?: boolean;
  startLine?: number;
  endLine?: number;
}

export interface MemoryLibraryRevision {
  revision: number;
  timestamp?: string;
  action?: string;
}

export interface MemoryLibraryDetail {
  entry: MemoryLibraryEntry;
  body: string;
  recordHash?: string;
  nextOffset?: number;
  partial?: boolean;
  sources?: MemoryLibrarySource[];
  evidencePartial?: boolean;
  history?: MemoryLibraryRevision[];
  historyPartial?: boolean;
  historyUnavailable?: boolean;
  related?: MemoryLibraryEntry[];
}

export const MemoryLibraryStatus = {
  Ready: 'ready',
  Offline: 'offline',
  Unavailable: 'unavailable',
  Changed: 'changed',
  Missing: 'missing',
  Failed: 'failed',
} as const;

export type MemoryLibraryFailureStatus = Exclude<
  (typeof MemoryLibraryStatus)[keyof typeof MemoryLibraryStatus],
  typeof MemoryLibraryStatus.Ready
>;

export type MemoryLibraryResult<T> =
  { status: typeof MemoryLibraryStatus.Ready; data: T } | { status: MemoryLibraryFailureStatus };
