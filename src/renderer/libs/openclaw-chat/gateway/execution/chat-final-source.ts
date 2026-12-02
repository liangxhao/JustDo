import type { NormalizedChatEvent } from '@shared/openclaw/agentEvent';

import type { AssistantTurn } from '../../model/chat-transcript-state';
import {
  hasReplyHistoryOwner,
  isNativeAssistantFinal,
  readAssistantReplyKey,
  readLiveReplyTail,
  readNativeAssistantIdentity,
  readReplyHistoryOwner,
} from '../../model/history/assistant-history-handoff';
import { isLocallyOptimisticHistoryTail } from '../../model/history/transcript-identity';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** Select only the durable row belonging to this terminal's actual message. */
export function findPersistedChatFinal(
  event: NormalizedChatEvent,
  messages: readonly unknown[],
  turn: AssistantTurn | null,
): unknown | null {
  if (event.state !== 'final' || !event.runId) return null;
  const eventIdentity = readNativeAssistantIdentity(event.message);
  const eventInputKey = readAssistantReplyKey(event.message);
  const liveReply = turn?.runId === event.runId ? readLiveReplyTail(turn) : undefined;
  const owner = readReplyHistoryOwner(liveReply);
  const liveScope = liveReply?.assistantTextScopeId;
  let latestNativeRunRow = -1;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const record = asRecord(message);
    const metadata = asRecord(record?.__openclaw);
    const identity = readNativeAssistantIdentity(message);
    const sameRun = (metadata?.runId ?? record?.runId) === event.runId;
    if (latestNativeRunRow < 0 && identity && sameRun && !isLocallyOptimisticHistoryTail(message)) {
      latestNativeRunRow = index;
    }
    const ownedReply = owner && hasReplyHistoryOwner(message, owner);
    if ((!sameRun && !ownedReply) || !identity || !isNativeAssistantFinal(message)) continue;

    // Explicit message identity takes precedence over a run or text resemblance.
    const inputKey = readAssistantReplyKey(message);
    if (eventIdentity) {
      if (eventIdentity.kind !== identity.kind || eventIdentity.value !== identity.value) continue;
      if (eventInputKey && inputKey && eventInputKey !== inputKey) continue;
    } else if (eventInputKey) {
      if (eventInputKey !== inputKey) continue;
    } else if (!ownedReply &&
      (index !== latestNativeRunRow || !liveScope || asRecord(record?.openclawDelivery)?.messageScopeId !== liveScope)
    ) continue;
    return message;
  }
  return null;
}
