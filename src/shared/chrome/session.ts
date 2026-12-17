import type { TaskProgressItem } from '../cowork/task-progress.js';

export type ChromeActivityMarker = { id: string; afterMessageId?: string } & (
  { kind: 'compaction'; status?: 'completed' | 'failed'; summary?: string; shadowedTokens?: number;
    usage?: { inputTokens: number; outputTokens: number } } |
  { kind: 'todo'; tasks: readonly TaskProgressItem[] });

export interface ChromeActivity {
  markers: readonly ChromeActivityMarker[];
  compacting?: { id: string; startedAt: number };
}

export interface ChromeRequestRetry {
  attempt: number;
  wait?: { startedAt: number; retryAt: number };
}
