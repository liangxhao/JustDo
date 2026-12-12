export const MemoryIpc = {
  GetOverview: 'openclaw:memory:getOverview',
  GetIndexStatus: 'openclaw:memory:getIndexStatus',
  GetDocument: 'openclaw:memory:getDocument',
  Search: 'openclaw:memory:search',
  BrowseLibrary: 'openclaw:memory:browseLibrary',
  ReadLibraryEntry: 'openclaw:memory:readLibraryEntry',
} as const;

export type MemoryDocumentKind = 'profile' | 'longTerm' | 'daily' | 'dream' | 'dreaming';

export const MemoryIndexHealth = {
  Ready: 'ready',
  Indexed: 'indexed',
  KeywordOnly: 'keyword-only',
  Stale: 'stale',
  ProviderReady: 'provider-ready',
  Degraded: 'degraded',
  Unavailable: 'unavailable',
  Unknown: 'unknown',
} as const;

export type MemoryIndexHealth = (typeof MemoryIndexHealth)[keyof typeof MemoryIndexHealth];

export interface MemoryDocumentSummary {
  id: string;
  relativePath: string;
  fileName: string;
  title: string;
  kind: MemoryDocumentKind;
  date?: string;
  modifiedAt: number;
  size: number;
  preview: string;
}

export interface MemoryDocument extends MemoryDocumentSummary {
  filePath: string;
  content: string;
}

export interface MemoryDocumentCounts {
  total: number;
  longTerm: number;
  daily: number;
}

export interface MemoryIndexStatus {
  health?: MemoryIndexHealth;
  warning?: string;
  available: boolean;
  chunks?: number;
  providerId?: string;
  dirty: boolean;
  loading?: boolean;
  error?: string;
}

export interface MemoryOverview {
  documents: MemoryDocumentSummary[];
  counts: MemoryDocumentCounts;
  index: MemoryIndexStatus;
}

export interface MemorySearchHit {
  source?: 'memory' | 'sessions';
  label: string;
  documentPath?: string;
  startLine?: number;
  endLine?: number;
  score?: number;
  snippet: string;
}

export interface MemoryOverviewResult {
  success: boolean;
  overview?: MemoryOverview;
  error?: string;
}

export interface MemoryIndexStatusResult {
  success: boolean;
  index?: MemoryIndexStatus;
  error?: string;
}

export interface MemoryDocumentResult {
  success: boolean;
  document?: MemoryDocument;
  error?: string;
}

export interface MemorySearchResult {
  coverage?: 'complete' | 'partial';
  warning?: string;
  success: boolean;
  hits?: MemorySearchHit[];
  error?: string;
}
