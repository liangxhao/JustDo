import type { InlineAttachment, SessionView } from './protocol.js';

export type NativeSessionEncoding = 'auto' | 'zstd' | 'none';

export interface NativeSessionThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  cwd?: string;
  model?: string;
  hasMessages: boolean;
}

export type NativeSessionSnapshot = { thread: NativeSessionThread; view: SessionView };

export type NativeSessionCursor = { modifiedAt: number; id: string };
export type NativeSessionPage = { threads: NativeSessionThread[]; next?: NativeSessionCursor };

export type NativeSessionQuery = { home: string; encoding: NativeSessionEncoding } & (
  { kind: 'catalog'; cursor?: NativeSessionCursor; limit: number } | { kind: 'read'; id: string; chromeView?: true } |
  { kind: 'preview'; id: string; messageId: string | number; index: number }
);

export type NativeSessionReply = {
  catalog: NativeSessionPage;
  read: NativeSessionSnapshot | undefined;
  preview: InlineAttachment | undefined;
};
