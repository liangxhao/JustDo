import type { GatewayMessage } from '../../types';
import type { ChatTranscriptState, HistorySource } from '../chat-transcript-state';
import { isPendingUserMessageMatch } from '../input/optimistic-user-message';
import {
  isLocallyOptimisticHistoryTail,
  lastCommittedSteerIndex,
  projectInitialHistoryForActiveTurn,
  readActiveTurnMessageRunId,
  readCommittedSteerTargetRunId,
  retireSettledActiveTurn,
} from './optimistic-history-tail';
import { preserveCommittedSteerTarget, readCommittedUserInputKey } from './session-message-apply';
import { readNativeHistorySlot as nativeHistorySlot, readTranscriptIdentity } from './transcript-identity';

export interface HistoryRequestIdentity {
  sessionKey: string;
  sessionId: string | null;
  historyGeneration: number;
}

export interface HistoryReconciliationResult {
  accepted: boolean;
  messages: unknown[];
  preservedOptimisticTailCount: number;
  activeTurnTakeover: 'retained' | 'retired';
  catchUp: 'none' | 'deferred';
  reason?:
    | 'stale-request'
    | 'lower-authority'
    | 'active-run'
    | 'materialized-fallback'
    | 'stale-concurrent-update'
    | 'regressive-tail';
}

const SOURCE_AUTHORITY: Record<HistorySource, number> = {
  optimistic: 0,
  gateway: 1,
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function messageRole(message: unknown): string {
  const record = asRecord(message);
  return typeof record?.role === 'string' ? record.role.toLowerCase() : '';
}

function messageText(message: unknown): string {
  const record = asRecord(message);
  if (!record) return typeof message === 'string' ? message : '';
  if (typeof record.content === 'string') return record.content.trim();
  if (typeof record.text === 'string') return record.text.trim();
  if (!Array.isArray(record.content)) return '';
  return record.content
    .map(block => {
      const value = asRecord(block);
      return typeof value?.text === 'string' ? value.text : '';
    })
    .join('')
    .trim();
}

function messageTimestampMs(message: unknown): number | null {
  const record = asRecord(message);
  const timestamp = record?.timestamp ?? record?.ts;
  return typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : null;
}

function messageDisplaySignature(message: unknown): string | null {
  const role = messageRole(message);
  if (!role) return null;
  const text = messageText(message);
  if (text) return `${role}:text:${text}`;
  const record = asRecord(message);
  try {
    return `${role}:content:${JSON.stringify(record?.content ?? record?.text ?? null)}`;
  } catch {
    return null;
  }
}

function normalizeComparableText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function hasSimilarDisplayText(left: string, right: string): boolean {
  const normalizedLeft = normalizeComparableText(left);
  const normalizedRight = normalizeComparableText(right);
  if (!normalizedLeft || !normalizedRight) return false;
  if (normalizedLeft === normalizedRight) return true;
  if (normalizedLeft.includes(normalizedRight) || normalizedRight.includes(normalizedLeft)) {
    return true;
  }
  const shorterLength = Math.min(normalizedLeft.length, normalizedRight.length);
  if (shorterLength < 60) return false;
  let prefixLength = 0;
  while (
    prefixLength < shorterLength &&
    normalizedLeft[prefixLength] === normalizedRight[prefixLength]
  ) {
    prefixLength += 1;
  }
  return prefixLength / shorterLength >= 0.8 || prefixLength >= 160;
}

function messagesDisplayEquivalent(left: unknown, right: unknown): boolean {
  const leftIdentity = readTranscriptIdentity(left);
  const rightIdentity = readTranscriptIdentity(right);
  if (leftIdentity && rightIdentity) {
    return leftIdentity.kind === rightIdentity.kind && leftIdentity.value === rightIdentity.value;
  }
  if (messageRole(left) !== messageRole(right)) return false;
  if (messageRole(left) === 'user') {
    return isPendingUserMessageMatch(left as GatewayMessage, right as GatewayMessage);
  }
  return hasSimilarDisplayText(messageText(left), messageText(right));
}

function isLikelyPersistedOptimisticReplacement(
  historyMessage: unknown,
  localMessage: unknown,
): boolean {
  if (!messagesDisplayEquivalent(historyMessage, localMessage)) return false;
  const historyTimestamp = messageTimestampMs(historyMessage);
  const localTimestamp = messageTimestampMs(localMessage);
  if (historyTimestamp == null || localTimestamp == null) return true;
  return Math.abs(historyTimestamp - localTimestamp) <= 10 * 60 * 1000;
}

function historyHasSameOrNewerMessage(historyMessages: unknown[], localMessage: unknown): boolean {
  const localTimestamp = messageTimestampMs(localMessage);
  const localIdentity = readTranscriptIdentity(localMessage);
  return historyMessages.some(historyMessage => {
    if (!messagesDisplayEquivalent(historyMessage, localMessage)) return false;
    const historyIdentity = readTranscriptIdentity(historyMessage);
    if (
      localIdentity &&
      historyIdentity &&
      localIdentity.kind === historyIdentity.kind &&
      localIdentity.value === historyIdentity.value
    ) {
      return true;
    }
    const historyTimestamp = messageTimestampMs(historyMessage);
    if (
      localTimestamp != null &&
      historyTimestamp != null &&
      historyTimestamp >=
        localTimestamp - (isLocallyOptimisticHistoryTail(localMessage) ? 60_000 : 10_000)
    ) {
      return true;
    }
    return (
      isLocallyOptimisticHistoryTail(localMessage) &&
      isLikelyPersistedOptimisticReplacement(historyMessage, localMessage)
    );
  });
}

function latestMessageTimestampMs(messages: unknown[]): number | null {
  let latest: number | null = null;
  for (const message of messages) {
    const timestamp = messageTimestampMs(message);
    if (timestamp == null) continue;
    latest = latest == null ? timestamp : Math.max(latest, timestamp);
  }
  return latest;
}

function isNewerThanHistoryTail(message: unknown, latestHistoryTimestamp: number | null): boolean {
  if (latestHistoryTimestamp == null) return true;
  const timestamp = messageTimestampMs(message);
  return timestamp != null && timestamp >= latestHistoryTimestamp - 10_000;
}

function isProtectableOptimisticMessage(
  message: unknown,
  isVisibleMessage: (message: unknown) => boolean,
): boolean {
  return (
    isLocallyOptimisticHistoryTail(message) &&
    Boolean(messageDisplaySignature(message)) &&
    isVisibleMessage(message)
  );
}

function preserveOptimisticTailMessages(
  historyMessages: unknown[],
  previousMessages: unknown[],
  isVisibleMessage: (message: unknown) => boolean,
): unknown[] {
  if (previousMessages.length === 0) return historyMessages;
  if (historyMessages.length === 0) {
    const optimisticMessages = previousMessages.filter(message =>
      isProtectableOptimisticMessage(message, isVisibleMessage),
    );
    // An empty Gateway snapshot can be observed between chat.send and the
    // transcript append. Keep the whole locally known prefix when it owns any
    // optimistic tail; dropping the prefix would also detach that tail from
    // the conversation it belongs to.
    return optimisticMessages.length > 0 ? previousMessages : historyMessages;
  }

  let sharedPreviousIndex = -1;
  let sharedHistoryIndex = -1;
  for (let previousIndex = previousMessages.length - 1; previousIndex >= 0; previousIndex -= 1) {
    const historyIndex = historyMessages.findIndex(historyMessage =>
      messagesDisplayEquivalent(historyMessage, previousMessages[previousIndex]),
    );
    if (historyIndex >= 0) {
      sharedPreviousIndex = previousIndex;
      sharedHistoryIndex = historyIndex;
      break;
    }
  }

  const latestHistoryTimestamp = latestMessageTimestampMs(historyMessages);
  if (sharedPreviousIndex < 0 || sharedHistoryIndex < historyMessages.length - 1) {
    const optimisticTail = previousMessages.filter(
      message =>
        isProtectableOptimisticMessage(message, isVisibleMessage) &&
        isNewerThanHistoryTail(message, latestHistoryTimestamp) &&
        !historyHasSameOrNewerMessage(historyMessages, message),
    );
    return optimisticTail.length > 0 ? [...historyMessages, ...optimisticTail] : historyMessages;
  }

  const optimisticTail: unknown[] = [];
  for (const message of previousMessages.slice(sharedPreviousIndex + 1)) {
    if (!isProtectableOptimisticMessage(message, isVisibleMessage)) return historyMessages;
    if (!isNewerThanHistoryTail(message, latestHistoryTimestamp)) return historyMessages;
    if (historyHasSameOrNewerMessage(historyMessages, message)) return historyMessages;
    optimisticTail.push(message);
  }
  return optimisticTail.length > 0 ? [...historyMessages, ...optimisticTail] : historyMessages;
}

function matchesUserRun(message: unknown, runId: string): boolean {
  if (messageRole(message) !== 'user') return false;
  const value = asRecord(message);
  return readActiveTurnMessageRunId(message) === runId ||
    (asRecord(value?.__openclaw)?.idempotencyKey ?? value?.idempotencyKey) === `${runId}:user`;
}

function restoreMissingOptimisticMessages(
  historyMessages: unknown[],
  previousMessages: unknown[],
  isVisibleMessage: (message: unknown) => boolean,
  unconfirmedRunId?: string | null,
): unknown[] {
  const latestHistoryTimestamp = latestMessageTimestampMs(historyMessages);
  const missing = previousMessages.flatMap((message, previousIndex) => {
    if (!isProtectableOptimisticMessage(message, isVisibleMessage)) return [];
    const missingInput = unconfirmedRunId && matchesUserRun(message, unconfirmedRunId)
      ? !historyMessages.some(candidate => matchesUserRun(candidate, unconfirmedRunId))
      : isNewerThanHistoryTail(message, latestHistoryTimestamp) &&
        !historyHasSameOrNewerMessage(historyMessages, message);
    return missingInput ? [{ message, previousIndex }] : [];
  });
  if (missing.length === 0) return historyMessages;

  const restored = [...historyMessages];
  for (const { message, previousIndex } of missing) {
    const nextKnownMessage = previousMessages
      .slice(previousIndex + 1)
      .find(candidate => historyHasSameOrNewerMessage(restored, candidate));
    const nextKnownIndex = nextKnownMessage
      ? restored.findIndex(candidate => messagesDisplayEquivalent(candidate, nextKnownMessage))
      : -1;
    const timestamp = messageTimestampMs(message);
    const insertAt =
      nextKnownIndex >= 0
        ? nextKnownIndex
        : timestamp == null
          ? -1
          : restored.findIndex(candidate => {
              const candidateTimestamp = messageTimestampMs(candidate);
              return candidateTimestamp != null && candidateTimestamp > timestamp;
            });
    if (insertAt < 0) restored.push(message);
    else restored.splice(insertAt, 0, message);
  }
  return restored;
}

function collectLateOptimisticTailMessages(
  previousMessages: unknown[],
  currentMessages: unknown[],
  historyMessages: unknown[],
  isVisibleMessage: (message: unknown) => boolean,
): unknown[] {
  if (currentMessages === previousMessages || currentMessages.length <= previousMessages.length) {
    return [];
  }
  if (previousMessages.some((message, index) => currentMessages[index] !== message)) return [];

  const latestHistoryTimestamp = latestMessageTimestampMs(historyMessages);
  const lateTail: unknown[] = [];
  for (const message of currentMessages.slice(previousMessages.length)) {
    if (!isProtectableOptimisticMessage(message, isVisibleMessage)) return [];
    if (!isNewerThanHistoryTail(message, latestHistoryTimestamp)) return [];
    if (!historyHasSameOrNewerMessage(historyMessages, message)) lateTail.push(message);
  }
  return lateTail;
}

function hasConcurrentVisibleUpdate(
  historyMessages: unknown[],
  previousMessages: unknown[],
  currentMessages: unknown[],
  isVisibleMessage: (message: unknown) => boolean,
): boolean {
  if (currentMessages === previousMessages || currentMessages.length <= previousMessages.length) {
    return false;
  }
  if (previousMessages.some((message, index) => currentMessages[index] !== message)) return false;
  return currentMessages
    .slice(previousMessages.length)
    .some(
      message =>
        isVisibleMessage(message) && !historyHasSameOrNewerMessage(historyMessages, message),
    );
}

function isDisplayPrefixOfCurrent(historyMessages: unknown[], currentMessages: unknown[]): boolean {
  if (historyMessages.length === 0 || historyMessages.length >= currentMessages.length) {
    return false;
  }
  return historyMessages.every((message, index) =>
    messagesDisplayEquivalent(message, currentMessages[index]),
  );
}

function isStableIdentityPrefix(historyMessages: unknown[], currentMessages: unknown[]): boolean {
  return historyMessages.every((message, index) => {
    const historyIdentity = readTranscriptIdentity(message);
    const currentIdentity = readTranscriptIdentity(currentMessages[index]);
    return Boolean(
      historyIdentity &&
      currentIdentity &&
      historyIdentity.kind === currentIdentity.kind &&
      historyIdentity.value === currentIdentity.value,
    );
  });
}

function hasMissingProtectableTail(
  historyMessages: unknown[],
  currentMessages: unknown[],
  isVisibleMessage: (message: unknown) => boolean,
): boolean {
  return currentMessages.slice(historyMessages.length).some(message => {
    if (!isVisibleMessage(message)) return false;
    const record = asRecord(message);
    if (!isLocallyOptimisticHistoryTail(message) && !record?.__openclawStreamFallback) {
      return false;
    }
    return !historyHasSameOrNewerMessage(historyMessages, message);
  });
}

export function deterministicHistoryKey(message: unknown, index: number): string {
  const identity = readTranscriptIdentity(message);
  if (identity) return `history:${identity.kind}:${identity.value}`;
  const text = messageText(message);
  let hash = 2166136261;
  const source = `${messageRole(message)}\0${text}`;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `history:fallback:${(hash >>> 0).toString(36)}:${index}`;
}

/** Fill the committed prefix without replacing newer live appends or changing live ownership. */
export function mergeActiveSteeringHistory(current: unknown[], incoming: unknown[], runId: string): unknown[] | null {
  const end = lastCommittedSteerIndex(incoming, runId);
  if (end < 0) return null;
  const guideSlot = nativeHistorySlot(incoming[end]);
  if (!guideSlot) return null;
  const start = incoming.findIndex(message =>
    !isLocallyOptimisticHistoryTail(message) &&
    (readActiveTurnMessageRunId(message) === runId || readCommittedSteerTargetRunId(message) === runId),
  );
  const groups = new Map<string, { seq: number; messages: unknown[] }>();
  const idsBySequence = new Map<number, string>();
  for (const message of incoming.slice(start, end + 1)) {
    const identity = nativeHistorySlot(message);
    if (!identity) continue;
    const group = groups.get(identity.id);
    const idAtSequence = idsBySequence.get(identity.seq);
    if ((group && group.seq !== identity.seq) || (idAtSequence && idAtSequence !== identity.id)) return null;
    idsBySequence.set(identity.seq, identity.id);
    if (group) group.messages.push(message);
    else groups.set(identity.id, { seq: identity.seq, messages: [message] });
  }
  const currentSlots = current.map(nativeHistorySlot);
  const anchors = new Map<string, number[]>();
  for (const [index, identity] of currentSlots.entries()) {
    if (!identity) continue;
    const group = groups.get(identity.id);
    const idAtSequence = idsBySequence.get(identity.seq);
    if ((group && group.seq !== identity.seq) || (idAtSequence && idAtSequence !== identity.id)) return null;
    if (!group) continue;
    const indices = anchors.get(identity.id) ?? [];
    indices.push(index);
    anchors.set(identity.id, indices);
  }
  const firstAnchor = anchors.values().next().value?.[0] ?? -1;
  const following = currentSlots.findIndex((slot, index) => index > firstAnchor &&
    (slot ? slot.seq > guideSlot.seq && !groups.has(slot.id) : isLocallyOptimisticHistoryTail(current[index])));
  let insertBefore = following < 0 ? current.length : following;
  const additions = new Map<number, unknown[][]>();
  const updates = new Map<number, unknown[]>();
  // Native history may position tool activity independently of its sequence.
  // Insert each batch in the returned order, before the next shared message.
  for (const [id, group] of [...groups].reverse()) {
    const indices = anchors.get(id) ?? [];
    const anchor = indices[0];
    const existing = current[anchor];
    const guide = group.messages.find(message => readCommittedSteerTargetRunId(message) === runId);
    const acceptGuide = guide && !readCommittedSteerTargetRunId(existing) &&
      readCommittedUserInputKey(guide) === readCommittedUserInputKey(existing);
    const rows = acceptGuide || group.messages.length > indices.length ? group.messages : indices.map(index => current[index]);
    if (anchor === undefined || (following >= 0 && anchor >= following)) {
      const before = additions.get(insertBefore) ?? [];
      before.push(rows);
      additions.set(insertBefore, before);
      for (const index of indices) updates.set(index, []);
      continue;
    }
    if (anchor > insertBefore) return null;
    insertBefore = anchor;
    if (acceptGuide || group.messages.length > indices.length) {
      for (const index of indices) updates.set(index, []);
      updates.set(anchor, rows);
    }
  }
  if (!additions.size && !updates.size) return null;
  const before = (index: number) => additions.get(index)?.reverse().flat() ?? [];
  return [...current.flatMap((message, index) => [...before(index), ...(updates.get(index) ?? [message])]), ...before(current.length)];
}

function isRegressive(
  previous: unknown[],
  next: unknown[],
  isVisibleMessage: (message: unknown) => boolean,
): boolean {
  if (next.length >= previous.length || next.length === 0) return false;
  if (!isDisplayPrefixOfCurrent(next, previous)) return false;
  if (isStableIdentityPrefix(next, previous)) return true;
  if (hasMissingProtectableTail(next, previous, isVisibleMessage)) return true;

  const latestNextTimestamp = latestMessageTimestampMs(next);
  const latestPreviousTimestamp = latestMessageTimestampMs(previous);
  if (
    latestNextTimestamp == null ||
    latestPreviousTimestamp == null ||
    latestPreviousTimestamp <= latestNextTimestamp + 10_000
  ) {
    return false;
  }
  return previous
    .slice(next.length)
    .some(message => isVisibleMessage(message) && !historyHasSameOrNewerMessage(next, message));
}

export function reconcileHistory(
  state: ChatTranscriptState,
  params: {
    request: HistoryRequestIdentity;
    source: HistorySource;
    messages: unknown[];
    requestStartMessages?: unknown[];
    currentMessages?: unknown[];
    activeRun?: boolean;
    bootstrapActiveRun?: { runId: string; startedAt?: number };
    unconfirmedRunId?: string | null;
    isVisibleMessage?: (message: unknown) => boolean;
  },
): HistoryReconciliationResult {
  const currentMessages = params.currentMessages ?? state.persistedMessages;
  const requestStartMessages = params.requestStartMessages ?? currentMessages;
  const isVisibleMessage = params.isVisibleMessage ?? (() => true);
  const rejected = (
    reason: Exclude<HistoryReconciliationResult['reason'], undefined>,
    catchUp: HistoryReconciliationResult['catchUp'] = 'none',
  ): HistoryReconciliationResult => ({
    accepted: false,
    messages: currentMessages,
    preservedOptimisticTailCount: 0,
    activeTurnTakeover: 'retained',
    catchUp,
    reason,
  });

  if (
    params.request.sessionKey !== state.sessionKey ||
    params.request.historyGeneration !== state.historyGeneration ||
    (params.request.sessionId && state.sessionId && params.request.sessionId !== state.sessionId)
  ) {
    return rejected('stale-request');
  }
  if (SOURCE_AUTHORITY[params.source] < SOURCE_AUTHORITY[state.historySource]) {
    return rejected('lower-authority');
  }
  let incomingMessages = params.messages;
  if (params.source === 'gateway' && currentMessages !== requestStartMessages) {
    // A snapshot can predate the annotation without losing any transcript rows.
    let atRequest: Set<unknown> | undefined;
    const newSteers = new Map<string, unknown>();
    for (const [index, message] of currentMessages.entries()) {
      if (message === requestStartMessages[index] || !readCommittedSteerTargetRunId(message)) continue;
      atRequest ??= new Set(requestStartMessages);
      if (atRequest.has(message)) continue;
      const slot = nativeHistorySlot(message);
      if (slot) newSteers.set(slot.id, message);
    }
    if (newSteers.size) incomingMessages = incomingMessages.map(message => {
      const slot = nativeHistorySlot(message);
      const confirmed = slot && newSteers.get(slot.id);
      const record = confirmed ? asRecord(message) : null;
      return record ? preserveCommittedSteerTarget(confirmed, record) : message;
    });
  }
  if (params.activeRun) {
    const turn = state.activeTurn;
    const prefix =
      turn?.status === 'running' && params.bootstrapActiveRun?.runId === turn.runId
        ? projectInitialHistoryForActiveTurn(
            incomingMessages,
            turn,
            params.bootstrapActiveRun.startedAt,
          )
        : null;
    if (!prefix) return rejected('active-run');
    incomingMessages = prefix;
    // Producer-owned appends may have arrived while this initial snapshot
    // was loading. Keep those exact native rows instead of either dropping
    // them or rejecting the older prefix as a concurrent timeline rewind.
    // One native row can have several admitted display projections. Replace
    // each source group together, rather than overwriting its siblings by ID.
    const activeGroups = new Map<string, { kind: string; value: string; messages: unknown[] }>();
    for (const message of currentMessages) {
      const identity = readTranscriptIdentity(message);
      if (
        (readCommittedSteerTargetRunId(message) ?? readActiveTurnMessageRunId(message)) !== turn?.runId ||
        !identity?.kind.startsWith('openclaw-') ||
        isLocallyOptimisticHistoryTail(message)
      )
        continue;
      const key = `${identity.kind}\0${identity.value}`;
      const group = activeGroups.get(key);
      if (group) group.messages.push(message);
      else activeGroups.set(key, { ...identity, messages: [message] });
    }
    const steerIndex = turn ? lastCommittedSteerIndex(incomingMessages, turn.runId) : -1;
    const guideSeq = nativeHistorySlot(incomingMessages[steerIndex])?.seq;
    for (const group of activeGroups.values()) {
      const matchesGroup = (candidate: unknown): boolean => {
        const candidateIdentity = readTranscriptIdentity(candidate);
        return candidateIdentity?.kind === group.kind && candidateIdentity.value === group.value;
      };
      const index = incomingMessages.findIndex(matchesGroup);
      if (guideSeq !== undefined && index >= 0 && incomingMessages.filter(matchesGroup).length > group.messages.length) continue;
      const groupSeq = nativeHistorySlot(group.messages[0])?.seq;
      const insertionIndex = index < 0 && groupSeq !== undefined && guideSeq !== undefined &&
        groupSeq < guideSeq ? incomingMessages.findIndex(message => {
          const slot = nativeHistorySlot(message);
          return slot !== null && slot.seq > groupSeq;
        }) : -1;
      incomingMessages =
        index < 0
          ? insertionIndex < 0
            ? [...incomingMessages, ...group.messages]
            : [...incomingMessages.slice(0, insertionIndex), ...group.messages, ...incomingMessages.slice(insertionIndex)]
          : incomingMessages.flatMap((candidate, candidateIndex) =>
              candidateIndex === index
                ? group.messages
                : matchesGroup(candidate)
                  ? []
                  : [candidate],
            );
    }
  }
  if (
    params.messages.length === 0 &&
    currentMessages.some(message => Boolean(asRecord(message)?.__openclawStreamFallback))
  ) {
    return rejected('materialized-fallback', 'deferred');
  }

  const unconfirmedRunId = params.unconfirmedRunId;
  const ordinaryPreviousMessages = unconfirmedRunId ? requestStartMessages.filter(message =>
    !isLocallyOptimisticHistoryTail(message) || !matchesUserRun(message, unconfirmedRunId),
  ) : requestStartMessages;
  let messages = preserveOptimisticTailMessages(
    incomingMessages,
    ordinaryPreviousMessages,
    isVisibleMessage,
  );
  // Interrupted overlays can already be present while the immediately
  // preceding user prompt is still missing from Gateway history. Restore that
  // protected prompt at its chronological position instead of accepting a
  // transcript whose assistant result has lost its user turn.
  messages = restoreMissingOptimisticMessages(messages, requestStartMessages, isVisibleMessage, unconfirmedRunId);
  const lateOptimisticTail = collectLateOptimisticTailMessages(
    requestStartMessages,
    currentMessages,
    messages,
    isVisibleMessage,
  );
  if (lateOptimisticTail.length > 0) messages = [...messages, ...lateOptimisticTail];

  if (
    hasConcurrentVisibleUpdate(messages, requestStartMessages, currentMessages, isVisibleMessage)
  ) {
    return rejected('stale-concurrent-update', 'deferred');
  }
  if (params.source === 'gateway' && isRegressive(currentMessages, messages, isVisibleMessage)) {
    return rejected('regressive-tail', 'deferred');
  }

  state.persistedMessages = messages;
  state.historySource = params.source;
  state.revision += 1;
  const activeTurnTakeover = retireSettledActiveTurn(state, messages) ? 'retired' : 'retained';
  return {
    accepted: true,
    messages,
    preservedOptimisticTailCount: messages.length - incomingMessages.length,
    activeTurnTakeover,
    catchUp: 'none',
  };
}
