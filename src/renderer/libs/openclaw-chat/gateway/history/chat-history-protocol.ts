import {
  OPENCLAW_HISTORY_DETAIL_MAX_IDS,
  readHistoryFailurePartial,
} from '@shared/openclaw/historyIpc';
import { isNativeFailedRunMessage } from '@shared/openclaw/runFailureDisplay';

import { isTruncatedHistoryMessage } from '../../model/history/transcript-identity';
import { withNativeFailureSummary, withProviderFailureDetail } from '../../model/turn/failed-run-message';
import {
  isPersistedFailedAssistantMessage,
  readCollapsedDeliveryArtifacts,
  retainCollapsedDeliveryProjection,
} from '../../pipeline/history-display-normalizer';
import { extractText } from '../../pipeline/message-extract';
import { readCollapsedAssistantMediaFailures } from '../../pipeline/message-normalizer';
import type { GatewayClient } from '../client';

export const CHAT_HISTORY_INITIAL_LIMIT = 250;
export const CHAT_HISTORY_OLDER_PAGE_LIMIT = 250;
export const CHAT_HISTORY_MAX_CHARS = 500_000;

const CHAT_MESSAGE_GET_MAX_CHARS = 2_000_000;
const HISTORY_MESSAGE_CHUNK_CHARS = 512 * 1024;
const HISTORY_MESSAGE_HYDRATION_CONCURRENCY = 4;
const OFFSET_CURSOR_PREFIX = 'offset:';

type UnknownRecord = Record<string, unknown>;

export type ChatHistoryPage = {
  messages: unknown[];
  hasMore: boolean;
  nextCursor: string | null;
};

const asRecord = (value: unknown): UnknownRecord | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;

const readNonNegativeSafeInteger = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export const encodeHistoryOffsetCursor = (offset: number): string =>
  `${OFFSET_CURSOR_PREFIX}${offset}`;

export const decodeHistoryOffsetCursor = (cursor: string): number => {
  if (!cursor.startsWith(OFFSET_CURSOR_PREFIX)) throw new Error('Invalid history cursor');
  const offset = Number(cursor.slice(OFFSET_CURSOR_PREFIX.length));
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid history cursor');
  return offset;
};

export const parseChatHistoryPage = (value: unknown): ChatHistoryPage => {
  const result = asRecord(value);
  if (!result || !Array.isArray(result.messages)) {
    throw new Error('OpenClaw chat.history returned an invalid payload');
  }
  if (result.hasMore !== undefined && typeof result.hasMore !== 'boolean') {
    throw new Error('OpenClaw chat.history returned invalid pagination');
  }
  const hasMore = result.hasMore === true;
  const nextOffset = readNonNegativeSafeInteger(result.nextOffset);
  if (hasMore && nextOffset === null) {
    throw new Error('OpenClaw chat.history omitted nextOffset for a partial page');
  }
  return {
    messages: result.messages.map(message => {
      const raw = asRecord(message);
      const id = asRecord(raw?.__openclaw)?.id;
      const prepared =
        typeof id === 'string' && Array.isArray(result.activity)
          ? result.activity.map(asRecord).find(entry => entry?.messageId === id)
          : null;
      return raw && prepared && Array.isArray(prepared.items)
        ? { ...raw, activity: prepared.items }
        : message;
    }),
    hasMore,
    nextCursor: hasMore ? encodeHistoryOffsetCursor(nextOffset!) : null,
  };
};

export { isTruncatedHistoryMessage } from '../../model/history/transcript-identity';

const readHistoryMessageId = (message: unknown): string | null => {
  const metadata = asRecord(asRecord(message)?.__openclaw);
  return typeof metadata?.id === 'string' && metadata.id.trim() ? metadata.id.trim() : null;
};

const isCommentaryProjection = (message: unknown): boolean =>
  asRecord(asRecord(message)?.openclawStreamFallback)?.source === 'segment';

const hasMixedAssistantTextAndTools = (message: unknown): boolean => {
  const record = asRecord(message);
  if (record?.role !== 'assistant' || !Array.isArray(record.content)) return false;
  const types = record.content.map(block =>
    String(asRecord(block)?.type ?? '')
      .toLowerCase()
      .replace(/_/g, ''),
  );
  return (
    types.some(type => type === 'text' || type === 'outputtext') &&
    types.some(type => ['toolcall', 'tooluse', 'toolresult', 'functioncall'].includes(type))
  );
};

const needsFailureDetail = (message: unknown): boolean => {
  const raw = asRecord(message);
  return (
    raw !== null &&
    (isPersistedFailedAssistantMessage(raw) ||
      (raw.role === 'assistant' && (raw.stopReason ?? raw.stop_reason) === 'error')) &&
    !(typeof raw.errorMessage === 'string' && raw.errorMessage.trim())
  );
};

function canRestoreFailureText(message: UnknownRecord): boolean {
  if (
    message.openclawDisplayContent !== undefined ||
    readCollapsedDeliveryArtifacts(message).length > 0 ||
    readCollapsedAssistantMediaFailures(message).length > 0
  )
    return false;
  if (
    [message.activity, message.__justdoAttachedToolMessages].some(
      value => Array.isArray(value) && value.length > 0,
    )
  )
    return false;
  return (
    typeof message.content === 'string' ||
    (Array.isArray(message.content) &&
      message.content.every(value => {
        const block = asRecord(value);
        return (
          (block?.type === 'text' && typeof block.text === 'string') ||
          (block?.type === 'thinking' && typeof block.thinking === 'string')
        );
      }))
  );
}

async function hydrateFailureReceiptDetails(
  client: GatewayClient,
  messages: unknown[],
  sessionKey: string,
  sessionId: string,
  isCurrent: () => boolean,
): Promise<unknown[]> {
  const receipts = new Map<string, { index: number; message: UnknownRecord; runId: string }>();
  messages.forEach((value, index) => {
    const message = asRecord(value);
    if (!message || !isNativeFailedRunMessage(message)) return;
    const notice = asRecord(message.openclawRunError);
    const id = readHistoryMessageId(message);
    const runId = asRecord(message.__openclaw)?.runId;
    if (
      id && typeof runId === 'string' && runId.trim() && notice?.runId === runId &&
      typeof asRecord(notice.cause)?.provider === 'string'
    ) receipts.set(id, { index, message, runId });
  });
  if (receipts.size === 0) return messages;

  const ids = [...receipts.keys()];
  let hydrated: unknown[] | undefined;
  for (let offset = 0; offset < ids.length; offset += OPENCLAW_HISTORY_DETAIL_MAX_IDS) {
    if (!isCurrent()) return messages;
    const batch = ids.slice(offset, offset + OPENCLAW_HISTORY_DETAIL_MAX_IDS);
    try {
      const response = asRecord(await client.request('runtimeServices.historyDetails', {
        sessionKey, sessionId, failureReceiptIds: batch,
      }));
      if (!isCurrent()) return messages;
      if (response?.sessionId !== sessionId) continue;
      const details = asRecord(response.failureReceiptDetails);
      for (const id of batch) {
        const receipt = receipts.get(id)!;
        const detail = asRecord(details?.[id]);
        const { httpStatus, providerMessage } = detail ?? {};
        if (
          detail?.runId !== receipt.runId || typeof httpStatus !== 'number' ||
          !Number.isInteger(httpStatus) || httpStatus < 400 || httpStatus > 599 ||
          typeof providerMessage !== 'string' || !providerMessage.trim()
        ) continue;

        (hydrated ??= messages.slice())[receipt.index] = withProviderFailureDetail(receipt.message, {
          httpStatus, providerMessage: providerMessage.trim(),
        });
      }
    } catch {
      // Keep the native receipt when optional detail retrieval fails.
    }
  }
  return hydrated ?? messages;
}

async function hydrateFailureDetails(
  client: GatewayClient,
  messages: unknown[],
  sessionKey: string,
  isCurrent: () => boolean,
  sessionId?: string | null,
): Promise<unknown[]> {
  if (sessionId) messages = await hydrateFailureReceiptDetails(client, messages, sessionKey, sessionId, isCurrent);
  const ids = [
    ...new Set(
      messages
        .filter(needsFailureDetail)
        .map(readHistoryMessageId)
        .filter((id): id is string => id !== null),
    ),
  ];
  if (ids.length === 0) return messages;
  const errors = new Map<
    string,
    { errorMessage: string; emptyContent: boolean; partialContent: unknown }
  >();
  for (let offset = 0; offset < ids.length; offset += OPENCLAW_HISTORY_DETAIL_MAX_IDS) {
    if (!isCurrent()) return messages;
    const batch = ids.slice(offset, offset + OPENCLAW_HISTORY_DETAIL_MAX_IDS);
    try {
      // Fetch only selected display-safe errors, in one visible-transcript read
      // per batch. Do not transfer raw provider diagnostics or response bodies.
      const response = asRecord(
        await client.request('runtimeServices.historyDetails', {
          sessionKey,
          failureMessageIds: batch,
          includeFailurePartialContent: true,
        }),
      );
      if (!isCurrent()) return messages;
      const details = asRecord(response?.failureDetails);
      for (const id of batch) {
        const detail = asRecord(details?.[id]);
        if (typeof detail?.errorMessage === 'string' && detail.errorMessage.trim()) {
          errors.set(id, {
            errorMessage: detail.errorMessage.trim(),
            emptyContent: detail.emptyContent === true,
            partialContent: detail.partialContent,
          });
        }
      }
    } catch {
      // Detail lookup is optional; keep the original history on failure.
    }
  }
  if (errors.size === 0) return messages;
  const partialOwners = new Map<string, number>();
  const blockedPartials = new Set<string>();
  messages.forEach((message, index) => {
    const raw = asRecord(message);
    const id = readHistoryMessageId(message);
    if (!raw || !id) return;
    if (!readHistoryFailurePartial(errors.get(id)?.partialContent, asRecord(raw.__openclaw)?.runId))
      return;
    // Native display carriers, activity and retained delivery artifacts keep
    // their existing projection; text-only recovery cannot replace them.
    if (!needsFailureDetail(message) || !canRestoreFailureText(raw)) {
      blockedPartials.add(id);
      return;
    }
    // One source can have multiple admitted commentary projections. A complete
    // text/reasoning recovery replaces those siblings exactly once.
    partialOwners.set(id, index);
  });
  return messages.flatMap((message, index) => {
    if (!needsFailureDetail(message)) return [message];
    const id = readHistoryMessageId(message);
    const detail = id ? errors.get(id) : undefined;
    if (!detail) return [message];
    const raw = asRecord(message)!;
    const partial = readHistoryFailurePartial(
      detail.partialContent,
      asRecord(raw.__openclaw)?.runId,
    );
    if (partial && id && !blockedPartials.has(id)) {
      if (partialOwners.get(id) !== index) return [];
      const { truncated: _truncated, reason: _reason, ...metadata } = asRecord(raw.__openclaw)!;
      return [
        {
          ...raw,
          content: partial.content,
          errorMessage: detail.errorMessage,
          __openclaw: {
            ...metadata,
            ...(partial.truncated ? { truncated: true, reason: 'display-cap' } : {}),
          },
        },
      ];
    }
    // Restore only the display copy's source shape. The durable transcript stays
    // untouched; normalization will render this as one run failure, not a reply.
    if (detail.emptyContent) {
      return [
        withNativeFailureSummary(
          { ...raw, content: [], errorMessage: detail.errorMessage },
          extractText(raw)?.trim() || '',
        ),
      ];
    }
    return [{ ...raw, errorMessage: detail.errorMessage }];
  });
}

const retainHistoryIdentity = (message: unknown, placeholder: unknown): unknown => {
  const full = asRecord(message);
  const original = asRecord(placeholder);
  if (!full || !asRecord(original?.__openclaw)) return message;
  const { truncated: _truncated, reason: _reason, ...identity } = asRecord(original?.__openclaw)!;
  const {
    truncated: _fullTruncated,
    reason: _fullReason,
    ...fullMetadata
  } = asRecord(full.__openclaw) ?? {};
  return retainCollapsedDeliveryProjection(
    {
      ...full,
      ...(original?.activity ? { activity: original.activity } : {}),
      __openclaw: { ...fullMetadata, ...identity },
    },
    placeholder,
  );
};

export async function readChunkedHistoryMessage(
  client: GatewayClient,
  sessionKey: string,
  messageId: string,
  isCurrent: () => boolean,
  sessionId?: string | null,
): Promise<unknown | null> {
  let cursor = 0;
  let transferId: string | undefined;
  const chunks: string[] = [];
  for (;;) {
    if (!isCurrent()) return null;
    const result = await client.request<{
      ok?: boolean;
      chunk?: string;
      nextCursor?: number;
      complete?: boolean;
      transferId?: string;
    }>('runtimeServices.historyMessage', {
      sessionKey,
      ...(sessionId ? { sessionId } : {}),
      messageId,
      cursor,
      maxChars: HISTORY_MESSAGE_CHUNK_CHARS,
      ...(transferId ? { transferId } : {}),
    });
    if (!isCurrent() || !result?.ok || typeof result.chunk !== 'string') return null;
    chunks.push(result.chunk);
    if (typeof result.transferId === 'string') transferId = result.transferId;
    if (result.complete === true) break;
    const nextCursor = readNonNegativeSafeInteger(result.nextCursor);
    if (nextCursor === null || nextCursor <= cursor) {
      throw new Error('OpenClaw history message cursor did not advance');
    }
    cursor = nextCursor;
  }
  return JSON.parse(chunks.join('')) as unknown;
}

export async function readCompleteHistoryMessage(
  client: GatewayClient,
  sessionKey: string,
  messageId: string,
  isCurrent: () => boolean,
  allowSourceFallback = true,
  sessionId?: string | null,
): Promise<unknown | null> {
  let native: { ok?: boolean; message?: unknown; unavailableReason?: string } | undefined;
  try {
    native = await client.request('chat.message.get', {
      sessionKey,
      ...(sessionId ? { sessionId } : {}),
      messageId,
      maxChars: CHAT_MESSAGE_GET_MAX_CHARS,
    });
  } catch {
    // A response can exceed the WebSocket frame budget before OpenClaw is able
    // to return its explicit `oversized` result. The bounded bridge is also the
    // recovery path for that transport failure.
    return allowSourceFallback
      ? readChunkedHistoryMessage(client, sessionKey, messageId, isCurrent, sessionId)
      : null;
  }
  if (!isCurrent()) return null;
  if (native?.ok && native.message !== undefined && !isTruncatedHistoryMessage(native.message)) {
    return native.message;
  }
  if (native?.unavailableReason !== 'oversized' && native?.ok !== true) return null;
  return allowSourceFallback
    ? readChunkedHistoryMessage(client, sessionKey, messageId, isCurrent, sessionId)
    : null;
}

export async function hydrateTruncatedHistoryMessages(
  client: GatewayClient,
  messages: unknown[],
  sessionKey: string,
  isCurrent: () => boolean = () => true,
  sessionId?: string | null,
): Promise<unknown[]> {
  if (!isCurrent()) return messages;
  const candidates = new Map<string, number[]>();
  const commentarySourceIds = new Set<string>();
  const mixedSourceIds = new Set<string>();
  for (const message of messages) {
    const messageId = readHistoryMessageId(message);
    if (!messageId) continue;
    if (isCommentaryProjection(message)) {
      commentarySourceIds.add(messageId);
      continue;
    }
    if (hasMixedAssistantTextAndTools(message)) mixedSourceIds.add(messageId);
    if (isTruncatedHistoryMessage(message)) candidates.set(messageId, []);
  }
  // Patch 018 admits commentary in place among tools and removes its original
  // phase signatures. chat.message.get uses a different projection and may
  // omit that text. Without block identity, retain the admitted capped row.
  for (const messageId of mixedSourceIds) candidates.delete(messageId);
  // The native single-message projection covers main siblings, but not the
  // separate commentary projections admitted by history. Never consume those.
  messages.forEach((message, index) => {
    if (isCommentaryProjection(message)) return;
    const messageId = readHistoryMessageId(message);
    if (!messageId) return;
    candidates.get(messageId)?.push(index);
  });
  if (candidates.size === 0) return hydrateFailureDetails(client, messages, sessionKey, isCurrent, sessionId);

  const replacements = new Map<number, unknown>();
  const duplicateProjectionIndices = new Set<number>();
  const pending = [...candidates];
  await Promise.all(
    Array.from(
      { length: Math.min(HISTORY_MESSAGE_HYDRATION_CONCURRENCY, pending.length) },
      async () => {
        for (;;) {
          if (!isCurrent()) return;
          const candidate = pending.shift();
          if (!candidate) return;
          const [messageId, indices] = candidate;
          try {
            const fullMessage = await readCompleteHistoryMessage(
              client,
              sessionKey,
              messageId,
              isCurrent,
              // A raw source can contain phased text suppressed by the native
              // display policy. It cannot safely replace a main projection
              // while its separately admitted commentary siblings remain.
              !commentarySourceIds.has(messageId),
              sessionId,
            );
            if (fullMessage === null) continue;
            const firstIndex = indices[0];
            if (firstIndex !== undefined) {
              replacements.set(
                firstIndex,
                retainHistoryIdentity(fullMessage, messages[firstIndex]),
              );
              for (const duplicateIndex of indices.slice(1)) {
                duplicateProjectionIndices.add(duplicateIndex);
              }
            }
          } catch {
            // Keep the explicit OpenClaw placeholder. A later history refresh can
            // retry without making every other transcript row unavailable.
          }
        }
      },
    ),
  );
  const hydrated =
    replacements.size === 0
      ? messages
      : messages.flatMap((message, index) =>
          duplicateProjectionIndices.has(index) ? [] : [replacements.get(index) ?? message],
        );
  return hydrateFailureDetails(client, hydrated, sessionKey, isCurrent, sessionId);
}
