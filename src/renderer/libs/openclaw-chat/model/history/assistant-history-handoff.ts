import { shouldHideMessage } from '../../pipeline/history-display-normalizer';
import type { AssistantTurn, ContentItem } from '../chat-transcript-state';
import { isLocallyOptimisticHistoryTail, readTranscriptIdentity } from './transcript-identity';

const FINAL_STOP_REASONS = new Set(['stop', 'length', 'end_turn']);
const TOOL_CONTENT_TYPES = new Set(['toolcall', 'tooluse', 'functioncall']);
const MEDIA_CONTENT_TYPES = new Set(['image', 'audio', 'video', 'attachment']);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export interface ReplyHistoryOwner {
  runId: string;
  idempotencyKey: string;
}

export function readReplyHistoryOwner(reply: ContentItem | undefined): ReplyHistoryOwner | undefined {
  return reply?.replyHistoryRunId && reply.assistantItemId
    ? { runId: reply.replyHistoryRunId, idempotencyKey: reply.assistantItemId }
    : undefined;
}

export function readAssistantReplyKey(message: unknown): string | null {
  const record = asRecord(message);
  return readString(asRecord(record?.__openclaw)?.idempotencyKey) ?? readString(record?.idempotencyKey);
}

export function readNativeAssistantIdentity(message: unknown) {
  const identity = readTranscriptIdentity(message);
  return identity?.kind.startsWith('openclaw-') ? identity : null;
}

export function readLatestLiveAssistantReply(turn: AssistantTurn | null): ContentItem | undefined {
  if (!turn) return undefined;
  for (let index = turn.items.length - 1; index >= 0; index -= 1) {
    const item = turn.items[index];
    if (
      item.type === 'content' && item.preambleItemId === undefined &&
      !item.assistantTextScopeSuppressed && !item.assistantTextSourcePending && item.text.trim()
    ) return item;
  }
  return undefined;
}

export function readLiveReplyTail(turn: AssistantTurn | null): ContentItem | undefined {
  const reply = readLatestLiveAssistantReply(turn);
  return reply && turn && !turn.items.slice(turn.items.indexOf(reply) + 1)
    .some(item => item.type === 'tool' || item.type === 'compaction') ? reply : undefined;
}

/** Only a visible native final can take over a reply, regardless of run settlement. */
export function isNativeAssistantFinal(message: unknown): boolean {
  const record = asRecord(message);
  if (
    record?.role !== 'assistant' || !readNativeAssistantIdentity(message) ||
    isLocallyOptimisticHistoryTail(message) || asRecord(record.__openclaw)?.truncated === true ||
    shouldHideMessage(message) || record.phase === 'commentary' || record.channel === 'commentary' ||
    asRecord(record.openclawStreamFallback)?.source === 'segment' ||
    !FINAL_STOP_REASONS.has(String(record.stopReason ?? record.stop_reason).toLowerCase())
  ) return false;

  if (Array.isArray(record.content) && record.content.some(block =>
    TOOL_CONTENT_TYPES.has(String(asRecord(block)?.type ?? '').toLowerCase().replace(/_/g, '')),
  )) return false;
  if (typeof record.content === 'string') return Boolean(record.content.trim());
  if (typeof record.text === 'string') return Boolean(record.text.trim());
  return Array.isArray(record.content) && record.content.some(block => {
    const value = asRecord(block);
    return (typeof value?.text === 'string' && Boolean(value.text.trim())) ||
      MEDIA_CONTENT_TYPES.has(String(value?.type));
  });
}

export function hasReplyHistoryOwner(message: unknown, owner: ReplyHistoryOwner): boolean {
  const record = asRecord(message);
  const metadata = asRecord(record?.__openclaw);
  return record?.role === 'assistant' &&
    metadata?.runId === owner.runId && metadata.idempotencyKey === owner.idempotencyKey;
}

export function hasCommittedReply(messages: readonly unknown[], owner: ReplyHistoryOwner): boolean {
  return messages.some(message =>
    hasReplyHistoryOwner(message, owner) && isNativeAssistantFinal(message),
  );
}

/** History can catch up after the live buffer was released or the connection changed. */
export function shouldRetainOwnedReply(turn: AssistantTurn, messages: readonly unknown[]): boolean {
  if (turn.status !== 'final') return false;
  const reply = readLatestLiveAssistantReply(turn);
  const owner = readReplyHistoryOwner(reply);
  return Boolean(reply && owner &&
    !shouldHideMessage({ role: 'assistant', content: reply.text }) &&
    !hasCommittedReply(messages, owner));
}

export function readOwnedLiveReply(
  turn: AssistantTurn | null,
  displayRunId: string | null,
) {
  if (!displayRunId || turn?.runId !== displayRunId) return undefined;
  const reply = readLiveReplyTail(turn);
  const owner = readReplyHistoryOwner(reply);
  return reply && owner ? { id: reply.id, owner } : undefined;
}

/** An empty Chat update may release the buffer after the same Agent reply was committed. */
export function readCommittedLiveReplyId(
  turn: AssistantTurn | null,
  displayRunId: string | null,
  messages: readonly unknown[],
): string | undefined {
  const reply = readOwnedLiveReply(turn, displayRunId);
  return reply && hasCommittedReply(messages, reply.owner) ? reply.id : undefined;
}
