import { QUEUED_INPUT_RUN_ID_PREFIX } from '@shared/openclaw/pendingInputs';

import { getTranscriptMedia } from '../../attachments';
import { cleanFailureDisplayText } from '../../pipeline/system-message-display';
import type { AssistantTurn, ChatTranscriptState } from '../chat-transcript-state';
import type { PersistedTimelineItem } from '../timeline/project-history-timeline';
import { isAcpToolActivityMessage } from '../tools/acp-tool-activity';
import {
  isNativeToolResultMessage, isToolCallRecord, isToolResultType, readToolCallId as readNativeToolCallId,
  unwrapToolMessage,
} from '../tools/tool-message-adapter';
import { isTurnCompactionMessage, matchesCompactionHistory } from '../turn/compaction-item';
import {
  isFailedRunMessage,
  readFailedRunMessageText,
  readNativeFailureDetails,
  readNativeFailureSummary,
  withFailureDetailsForDisplay,
} from '../turn/failed-run-message';
import {
  hasReplyHistoryOwner,
  readAssistantReplyKey,
  readLatestLiveAssistantReply,
  readReplyHistoryOwner,
  type ReplyHistoryOwner,
  shouldRetainOwnedReply,
} from './assistant-history-handoff';
import { readCommittedSteerTargetRunId, readCommittedUserInputKey } from './session-message-apply';
import { isLocallyOptimisticHistoryTail, isTruncatedHistoryMessage, readNativeHistorySlot, readTranscriptIdentity } from './transcript-identity';

export { readCommittedSteerTargetRunId } from './session-message-apply';
export { isLocallyOptimisticHistoryTail, markOptimisticHistoryTail } from './transcript-identity';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readToolCallId(value: Record<string, unknown>): string | null {
  const direct = value.toolCallId ?? value.tool_call_id;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const type = typeof value.type === 'string' ? value.type.toLowerCase() : '';
  if (!['toolcall', 'tool_call', 'tooluse', 'tool_use'].includes(type)) return null;
  return typeof value.id === 'string' && value.id.trim() ? value.id.trim() : null;
}

function referencesActiveToolCall(message: unknown, activeToolCallIds: Set<string>): boolean {
  const record = asRecord(message);
  if (!record) return false;
  const directId = readToolCallId(record);
  if (directId && activeToolCallIds.has(directId)) return true;
  if (!Array.isArray(record.content)) return false;
  return record.content.some(block => {
    const blockRecord = asRecord(block);
    if (!blockRecord) return false;
    const blockId = readToolCallId(blockRecord);
    return Boolean(blockId && activeToolCallIds.has(blockId));
  });
}

function messageRole(message: unknown): string {
  const record = asRecord(message);
  const nested = asRecord(record?.message);
  const role = nested?.role ?? record?.role;
  return typeof role === 'string' ? role.toLowerCase() : '';
}

export function readActiveTurnMessageRunId(message: unknown): string | null {
  const record = asRecord(message);
  const nested = asRecord(record?.message);
  const nestedOpenClaw = asRecord(nested?.__openclaw);
  const openClaw = asRecord(record?.__openclaw);
  for (const candidate of [
    nested?.runId,
    nested?.run_id,
    nestedOpenClaw?.runId,
    nestedOpenClaw?.run_id,
    record?.runId,
    record?.run_id,
    openClaw?.runId,
    openClaw?.run_id,
  ]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

export function lastCommittedSteerIndex(messages: readonly unknown[], runId: string): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (readCommittedSteerTargetRunId(messages[index]) === runId) return index;
  }
  return -1;
}

function toolResultIds(message: unknown): string[] {
  const row = unwrapToolMessage(message);
  if (!row) return [];
  const id = messageRole(message) !== 'custom' && isNativeToolResultMessage(row) ? readNativeToolCallId(row) : null;
  if (id) return [id];
  return Array.isArray(row.content) ? row.content.flatMap(value => {
    const block = asRecord(value);
    const id = block && isToolResultType(block.type) ? readNativeToolCallId(block) : null;
    return id ? [id] : [];
  }) : [];
}

export function readSteeringHistoryOwners(messages: readonly unknown[], runId: string) {
  const end = lastCommittedSteerIndex(messages, runId);
  if (end < 0) return null;

  let start = end;
  while (start > 0) {
    const preceding = messages[start - 1];
    if (messageRole(preceding) === 'user' && !readCommittedSteerTargetRunId(preceding)) break;
    start -= 1;
  }
  const isNative = (message: unknown) =>
    !isLocallyOptimisticHistoryTail(message) && !isTruncatedHistoryMessage(message) &&
    readTranscriptIdentity(message)?.kind.startsWith('openclaw-');
  const compactions: unknown[] = [];
  const guidePositions = new Map<string, number>();
  const assistantPositions = new Map<string, { seq: number; index: number }>();
  const toolCallPositions = new Map<string, { id: string; seq: number; index: number } | null>();
  const replies = new Set<string>();
  const toolCalls = new Set<string>();
  const toolResults = new Map<string, boolean>();
  const rememberToolResult = (id: string, owner: string | null) => {
    toolResults.set(id, owner === null || toolResults.get(id) === true);
  };
  const lateToolResults = new Set<unknown>();
  for (let index = start; index < messages.length; index += 1) {
    const message = messages[index];
    const role = messageRole(message);
    const owner = readActiveTurnMessageRunId(message);
    if (index > end && (!toolCalls.size || role === 'user' ||
        (role === 'assistant' && owner !== null && owner !== runId))) break;
    if (role === 'user' && readCommittedSteerTargetRunId(message) === runId) {
      const inputKey = readCommittedUserInputKey(message);
      if (inputKey) guidePositions.set(inputKey, index);
    }
    if (index === end || !isNative(message)) continue;
    if (index < end && asRecord(asRecord(message)?.__openclaw)?.kind === 'compaction') compactions.push(message);
    const row = unwrapToolMessage(message);
    if (!row || (owner !== null && owner !== runId)) continue;
    const slot = role === 'assistant' && owner === runId ? readNativeHistorySlot(message) : null;
    if (index < end && role === 'assistant' && owner === runId) {
      if (slot) assistantPositions.set(slot.id, { seq: slot.seq, index });
      const key = readAssistantReplyKey(message) ?? readAssistantReplyKey(row);
      if (key) replies.add(key);
    }
    if (index < end) {
      toolResultIds(message).forEach(id => rememberToolResult(id, owner));
    } else if (isNativeToolResultMessage(message)) {
      const ids = toolResultIds(message);
      if (ids.length && ids.every(id => toolCalls.has(id))) {
        lateToolResults.add(message);
        ids.forEach(id => rememberToolResult(id, owner));
      }
    }
    if (role === 'assistant' && Array.isArray(row.content)) {
      for (const value of row.content) {
        const block = asRecord(value);
        const id = block && isToolCallRecord(block) ? readNativeToolCallId(block) : null;
        if (!id) continue;
        if (index < end) toolCalls.add(id);
        if (slot && (index < end || toolCallPositions.has(id))) {
          const previous = toolCallPositions.get(id);
          if (previous === undefined) toolCallPositions.set(id, { ...slot, index });
          else if (previous && (previous.id !== slot.id || previous.seq !== slot.seq)) toolCallPositions.set(id, null);
        }
      }
    }
  }
  return {
    runId, compactions, replies, toolCalls, toolResults, lateToolResults, end,
    guidePositions, assistantPositions, toolCallPositions,
  };
}

type SteeringHistoryOwners = NonNullable<ReturnType<typeof readSteeringHistoryOwners>>;
const publishedSteeringTools = new WeakMap<readonly PersistedTimelineItem[], {
  owners: SteeringHistoryOwners;
  ids: ReadonlySet<string>;
}>();

function readPublishedSteeringTools(
  history: readonly PersistedTimelineItem[],
  owners: SteeringHistoryOwners,
): ReadonlySet<string> {
  const cached = publishedSteeringTools.get(history);
  if (cached?.owners === owners) return cached.ids;
  const publishedTools = new Set<string>();
  // A later turn may reuse provider call IDs. Only inspect the displayed
  // user turn containing this run's steer, including its durable later results.
  let foundGuide = false;
  let end = history.length;
  let start = 0;
  for (let index = end - 1; index >= 0; index -= 1) {
    const row = history[index];
    if (row.kind !== 'history-message' || messageRole(row.message) !== 'user') continue;
    const target = readCommittedSteerTargetRunId(row.message);
    if (target === owners.runId) foundGuide = true;
    else if (target === null && !foundGuide) end = index;
    else if (target === null) {
      start = index + 1;
      break;
    }
  }
  if (foundGuide) {
    for (let index = start; index < end; index += 1) {
      const row = history[index];
      const items = row.kind === 'process-summary' ? row.items :
        row.kind === 'live-process' || row.kind === 'plan-presentation' || row.kind === 'progress-receipt' ||
        row.kind === 'question-presentation' ? [row.item] : [];
      for (const item of items) {
        const ownerlessResult = item.type === 'tool' ? owners.toolResults.get(item.toolCallId) : undefined;
        if (item.type === 'tool' && ownerlessResult !== undefined && item.status !== 'running' &&
            (item.runId === owners.runId || ownerlessResult)) {
          publishedTools.add(item.toolCallId);
        }
      }
    }
  }
  publishedSteeringTools.set(history, { owners, ids: publishedTools });
  return publishedTools;
}

/** Keep the unsaved tail live after the committed prefix has taken its native position. */
export function projectLiveTurnAfterSteering(
  turn: AssistantTurn | null,
  owners: ReturnType<typeof readSteeringHistoryOwners>,
  history: readonly PersistedTimelineItem[],
): AssistantTurn | null {
  if (!turn || owners?.runId !== turn.runId) return turn;
  const publishedTools = owners.toolResults.size ? readPublishedSteeringTools(history, owners) : null;
  const items = turn.items.filter(item => {
    if (item.type === 'tool') return !publishedTools?.has(item.toolCallId);
    if ((item.type === 'thinking' || item.type === 'content') && item.historyToolCallId &&
        owners.toolCalls.has(item.historyToolCallId)) return false;
    if (item.type === 'content') {
      const owner = readReplyHistoryOwner(item);
      return !owner || owner.runId !== turn.runId || !owners.replies.has(owner.idempotencyKey);
    }
    if (item.type === 'compaction') return !owners.compactions.some(message => matchesCompactionHistory(item, message));
    return true;
  });
  return items.length === turn.items.length ? turn : { ...turn, items };
}

/** Anchor live output above a later committed input or successor response. */
export function readMessageFollowingActiveTurn(
  messages: readonly unknown[],
  runId: string,
  replyOwner?: ReplyHistoryOwner,
): string | null {
  let lastOwnedSequence = 0;
  let followingId: string | null = null;
  for (const message of messages) {
    const record = asRecord(message);
    const marker = asRecord(record?.__openclaw);
    const sequence = marker?.seq;
    if (typeof marker?.id !== 'string' || typeof sequence !== 'number' ||
        !Number.isSafeInteger(sequence) || sequence <= 0 || isLocallyOptimisticHistoryTail(message)) continue;
    const role = messageRole(message);
    // A committed steer has its own input identity but belongs to the run the
    // Gateway stamped after injection, not a successor turn.
    const steerTarget = readCommittedSteerTargetRunId(message);
    const owner = steerTarget ?? readActiveTurnMessageRunId(message);
    const ownsReply = replyOwner && hasReplyHistoryOwner(message, replyOwner);
    if ((role === 'user' || role === 'assistant') && (owner === runId || ownsReply)) {
      lastOwnedSequence = sequence;
      followingId = null;
    } else if (!followingId && lastOwnedSequence > 0 && sequence > lastOwnedSequence && (
      (role === 'assistant' && owner !== null) ||
      (role === 'user' && typeof marker.idempotencyKey === 'string' &&
        marker.idempotencyKey.startsWith(QUEUED_INPUT_RUN_ID_PREFIX) && marker.idempotencyKey.endsWith(':user'))
    )) {
      followingId = marker.id;
    }
  }
  return followingId;
}

/** Bootstrap the saved prefix while leaving the unsaved output live. */
export function projectInitialHistoryForActiveTurn(
  messages: unknown[],
  turn: AssistantTurn,
  startedAt = turn.startedAt,
): unknown[] | null {
  const steerIndex = lastCommittedSteerIndex(messages, turn.runId);
  if (steerIndex >= 0) return messages.slice(0, steerIndex + 1);
  const runIndex = messages.findIndex(
    message => readActiveTurnMessageRunId(message) === turn.runId,
  );
  if (runIndex >= 0) {
    return messages.slice(0, runIndex + (messageRole(messages[runIndex]) === 'user' ? 1 : 0));
  }
  const timestamp = (message: unknown): number | null => {
    const outer = asRecord(message);
    const record = asRecord(outer?.message) ?? outer;
    const marker = asRecord(record?.__openclaw) ?? asRecord(outer?.__openclaw);
    const value = marker?.recordTimestampMs ?? record?.timestamp ?? record?.ts;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const activeIndex = messages.findIndex(message => (timestamp(message) ?? -1) >= startedAt);
  if (activeIndex >= 0) {
    return messages.slice(0, activeIndex + (messageRole(messages[activeIndex]) === 'user' ? 1 : 0));
  }
  // An unscoped, undated row cannot be proven older than the executing turn.
  return messages.every(message => timestamp(message) !== null) ? messages : null;
}

/**
 * A completed active turn owns the live projection until Gateway history
 * replaces its optimistic fallback. Never render both sources at once.
 */
export function projectPersistedMessagesForActiveTurn<T>(
  messages: T[],
  activeTurn: AssistantTurn | null,
  pendingUserMessage: unknown = null,
  displayTurn = withFailureDetailsForDisplay(activeTurn, messages),
  replyOwner = readReplyHistoryOwner(readLatestLiveAssistantReply(activeTurn)),
  steering = activeTurn ? readSteeringHistoryOwners(messages, activeTurn.runId) : null,
): T[] {
  if (!activeTurn) return messages;
  const displayTerminal = displayTurn?.items.find(item => item.type === 'terminal');
  const displayed =
    displayTerminal?.type === 'terminal'
      ? cleanFailureDisplayText(displayTerminal.message)
      : '';
  const steerIndex = steering?.end ?? -1;
  const latestLiveReply = steerIndex >= 0 ? readLatestLiveAssistantReply(activeTurn) : undefined;
  const chatFallback = !replyOwner && latestLiveReply?.chatFallback;
  const ownedReplyKeys = chatFallback ? new Set(activeTurn.items.flatMap(item => {
    const owner = item.type === 'content' ? readReplyHistoryOwner(item) : undefined;
    return owner?.runId === activeTurn.runId ? [owner.idempotencyKey] : [];
  })) : null;
  // session.message can publish the producer-owned durable assistant row
  // before its Agent stream ends. Keep it in the authoritative transcript,
  // but leave the active turn as the sole visible owner until that projection
  // retires so Content/Tool output is never rendered twice.
  let projected = messages.filter((message, index) => {
    const role = messageRole(message);
    if (role === 'user' || steering?.lateToolResults.has(message)) return true;
    const owner = readActiveTurnMessageRunId(message);
    if (steerIndex >= 0 && isTruncatedHistoryMessage(message) && (owner === null || owner === activeTurn.runId) &&
        (toolResultIds(message).some(id => activeTurn.toolById.has(id)) ||
          (role === 'assistant' && owner === activeTurn.runId && latestLiveReply))) return false;
    const beforeSteer = index < steerIndex && !isLocallyOptimisticHistoryTail(message) &&
      readTranscriptIdentity(message)?.kind.startsWith('openclaw-');
    if (beforeSteer && isTurnCompactionMessage(activeTurn, message)) return true;
    // Followup inputs can be persisted while this run still owns its output.
    // Exact run ownership must survive a later user row in the same transcript.
    if (isTurnCompactionMessage(activeTurn, message)) return false;
    if (owner !== activeTurn.runId) {
      return !replyOwner || !hasReplyHistoryOwner(message, replyOwner);
    }
    // Display-only observations complement the live reply and have independent call IDs.
    const outer = asRecord(message);
    if (isAcpToolActivityMessage(asRecord(outer?.message) ?? outer)) return true;
    // Persisted diagnostics can describe a model attempt rather than the
    // whole-run failure. Show the native diagnostic alongside the retained
    // terminal explanation without allowing it to replace that explanation.
    // Only normalized error rows and native failure receipts are admitted here;
    // assistant partial text remains owned by the live turn.
    const identity = readTranscriptIdentity(message);
    const detail = readNativeFailureDetails([message], activeTurn.runId);
    const summary = cleanFailureDisplayText(readNativeFailureSummary(message));
    // Group exact native sources only when their actual summary and cause are
    // fully represented. Different explanations remain in the display copy;
    // no wording can establish equivalence between failures or attempts.
    if (
      activeTurn.status === 'error' &&
      identity?.kind.startsWith('openclaw-') === true &&
      !isLocallyOptimisticHistoryTail(message) &&
      detail &&
      (!summary || displayed.includes(summary)) &&
      displayed.includes(cleanFailureDisplayText(detail))
    )
      return false;
    if (beforeSteer) {
      const assistant = unwrapToolMessage(message);
      const content = assistant?.content;
      // Chat snapshots without a producer key still own their live text lane.
      // Tool and rich rows have independent native presentation.
      const plainReply = role === 'assistant' && assistant?.phase !== 'commentary' &&
        !getTranscriptMedia(assistant).length && (typeof content === 'string' || (Array.isArray(content) &&
          content.every(block => ['text', 'thinking', 'reasoning'].includes(String(asRecord(block)?.type)))));
      const key = readAssistantReplyKey(message) ?? readAssistantReplyKey(assistant);
      if (!(chatFallback && plainReply && !(key && ownedReplyKeys?.has(key)))) return true;
    }
    return (
      activeTurn.status === 'error' &&
      identity?.kind.startsWith('openclaw-') === true &&
      !isLocallyOptimisticHistoryTail(message) &&
      (role === 'system' || role === 'custom') &&
      isRunFailureMessage(message)
    );
  });
  if (activeTurn.toolById.size > 0) {
    const activeToolCallIds = new Set(activeTurn.toolById.keys());
    let lastUserIndex = -1;
    projected.forEach((message, index) => {
      if (messageRole(message) === 'user') lastUserIndex = index;
    });
    projected = projected.filter((message, index) => {
      if (index <= lastUserIndex || steering?.lateToolResults.has(message) || !referencesActiveToolCall(message, activeToolCallIds)) {
        return true;
      }
      const persistedRunId = readActiveTurnMessageRunId(message);
      if (persistedRunId !== null) return persistedRunId !== activeTurn.runId;
      // Until the optimistic user prompt appears in chat.history, no
      // unscoped persisted Tool can be proven to belong to the active turn.
      return pendingUserMessage !== null;
    });
  }
  if (activeTurn.status === 'running') return projected;
  return isLocallyOptimisticHistoryTail(projected[projected.length - 1])
    ? projected.slice(0, -1)
    : projected;
}

/**
 * OpenClaw WebChat replaces live state with authoritative chat.history.
 * Wait for explicitly owned replies to reach history before retiring their live body.
 */
export function retireSettledActiveTurn(
  state: ChatTranscriptState,
  messages: unknown[],
  preserveCompactionPositions = false,
): boolean {
  const turn = state.activeTurn;
  if (!turn || turn.status === 'running') return false;
  if (isLocallyOptimisticHistoryTail(messages[messages.length - 1])) return false;
  if (shouldRetainOwnedReply(turn, messages)) return false;
  // A durable final append can precede its compaction marker. Keep the live
  // position until that marker arrives or a reconciled full snapshot takes over.
  if (
    preserveCompactionPositions &&
    turn.items.some(
      item =>
        item.type === 'compaction' &&
        item.message &&
        !messages.some(message => matchesCompactionHistory(item, message)),
    )
  )
    return false;
  const terminal = turn.items.find(item => item.type === 'terminal');
  const normalizeError = (value: string): string => value.replace(/\s+/g, ' ').trim();
  if (
    turn.status === 'error' &&
    !messages.some(message => {
      if (isLocallyOptimisticHistoryTail(message)) return false;
      if (readActiveTurnMessageRunId(message) !== turn.runId) return false;
      const outer = asRecord(message);
      const record = asRecord(outer?.message) ?? outer;
      const error = record?.errorMessage ?? outer?.errorMessage;
      const failureText = (
        typeof error === 'string' && error.trim() ? error : readFailedRunMessageText(message)
      )
        .replace(/\s+/g, ' ')
        .trim();
      // A recoverable model attempt can leave an error row under the same run
      // before a different whole-run failure. It must not erase that diagnosis.
      if (
        !failureText ||
        (terminal?.type === 'terminal' && !failureText.includes(normalizeError(terminal.message)))
      )
        return false;
      return isRunFailureMessage(message);
    })
  ) {
    return false;
  }
  state.activeTurn = null;
  state.revision += 1;
  return true;
}

function isRunFailureMessage(message: unknown): boolean {
  const outer = asRecord(message);
  const record = asRecord(outer?.message) ?? outer;
  return (
    isFailedRunMessage(message) ||
    (messageRole(message) === 'assistant' &&
      (record?.stopReason ?? record?.stop_reason) === 'error') ||
    (messageRole(message) === 'system' && record?.isError === true)
  );
}
