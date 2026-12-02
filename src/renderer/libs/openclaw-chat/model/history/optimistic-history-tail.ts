import { QUEUED_INPUT_RUN_ID_PREFIX } from '@shared/openclaw/pendingInputs';

import { cleanFailureDisplayText } from '../../pipeline/system-message-display';
import type { AssistantTurn, ChatTranscriptState } from '../chat-transcript-state';
import { isAcpToolActivityMessage } from '../tools/acp-tool-activity';
import { isTurnCompactionMessage, matchesCompactionHistory } from '../turn/compaction-item';
import {
  isFailedRunMessage,
  isNativeOutputCutoffNotice,
  isPureOutputCutoffFailure,
  readFailedRunMessageText,
  readNativeFailureDetails,
  readNativeFailureSummary,
  shouldRetainCutoffDisplay,
  withFailureDetailsForDisplay,
} from '../turn/failed-run-message';
import {
  hasReplyHistoryOwner,
  readLatestLiveAssistantReply,
  readReplyHistoryOwner,
  type ReplyHistoryOwner,
  shouldRetainOwnedReply,
} from './assistant-history-handoff';
import { isLocallyOptimisticHistoryTail, readTranscriptIdentity } from './transcript-identity';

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

/** An input becomes a steer only after OpenClaw stamps its durable user entry. */
export function readCommittedSteerTargetRunId(message: unknown): string | null {
  const outer = asRecord(message);
  const record = asRecord(outer?.message) ?? outer;
  const marker = asRecord(record?.__openclaw) ?? asRecord(outer?.__openclaw);
  const key = marker?.idempotencyKey ?? record?.idempotencyKey ?? outer?.idempotencyKey;
  if (messageRole(message) !== 'user' || isLocallyOptimisticHistoryTail(message) ||
      marker?.importedFrom || marker?.cliSessionId || marker?.externalId ||
      typeof marker?.id !== 'string' || !marker.id.trim() ||
      typeof marker.seq !== 'number' || !Number.isSafeInteger(marker.seq) || marker.seq <= 0 ||
      typeof key !== 'string' || !key.trim() || typeof marker.steerTargetRunId !== 'string') return null;
  return marker.steerTargetRunId.trim() || null;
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

/** Bootstrap the durable prefix without taking ownership of a live run's output. */
export function projectInitialHistoryForActiveTurn(
  messages: unknown[],
  turn: AssistantTurn,
  startedAt = turn.startedAt,
): unknown[] | null {
  const withCommittedSteers = (end: number) => [
    ...messages.slice(0, end),
    ...messages.slice(end).filter(message => readCommittedSteerTargetRunId(message) === turn.runId),
  ];
  const runIndex = messages.findIndex(
    message => readActiveTurnMessageRunId(message) === turn.runId,
  );
  if (runIndex >= 0) {
    return withCommittedSteers(runIndex + (messageRole(messages[runIndex]) === 'user' ? 1 : 0));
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
    return withCommittedSteers(activeIndex + (messageRole(messages[activeIndex]) === 'user' ? 1 : 0));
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
): T[] {
  if (!activeTurn) return messages;
  const displayTerminal = displayTurn?.items.find(item => item.type === 'terminal');
  const displayedCutoffSummary = displayTurn?.runId === activeTurn.runId && !displayTerminal &&
    activeTurn.items.some(item => item.type === 'terminal' && item.status === 'error' &&
      isNativeOutputCutoffNotice(item.message));
  const displayed =
    displayTerminal?.type === 'terminal'
      ? cleanFailureDisplayText(displayTerminal.message)
      : '';
  // session.message can publish the producer-owned durable assistant row
  // before its Agent stream ends. Keep it in the authoritative transcript,
  // but leave the active turn as the sole visible owner until that projection
  // retires so Content/Tool output is never rendered twice.
  let projected = messages.filter(message => {
    const role = messageRole(message);
    if (role === 'user') return true;
    // Followup inputs can be persisted while this run still owns its output.
    // Exact run ownership must survive a later user row in the same transcript.
    if (isTurnCompactionMessage(activeTurn, message)) return false;
    if (readActiveTurnMessageRunId(message) !== activeTurn.runId) {
      return !replyOwner || !hasReplyHistoryOwner(message, replyOwner);
    }
    // Display-only observations complement the live reply and have independent call IDs.
    const outer = asRecord(message);
    if (isAcpToolActivityMessage(asRecord(outer?.message) ?? outer)) return true;
    if (displayedCutoffSummary && isPureOutputCutoffFailure(message)) return false;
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
      if (index <= lastUserIndex || !referencesActiveToolCall(message, activeToolCallIds)) {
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
  if (shouldRetainCutoffDisplay(turn, messages, Date.now())) return false;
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
