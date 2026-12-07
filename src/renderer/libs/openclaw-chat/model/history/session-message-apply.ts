import { QUEUED_INPUT_RUN_ID_PREFIX } from '@shared/openclaw/pendingInputs';

import { isLocallyOptimisticHistoryTail, readNativeHistorySlot } from './transcript-identity';

type SessionMessageEnvelope = Record<string, unknown>;

interface SessionMessageIdentity {
  role: string;
  id: string | null;
  sequence: number | null;
  idempotencyKey: string | null;
  runId: string | null;
  isImported: boolean;
  externalSource: string | null;
}

export type SessionMessageApplyResult =
  | {
      kind: 'applied';
      messages: unknown[];
      message: Record<string, unknown>;
      role: string;
      sequence: number | null;
    }
  | {
      kind: 'fallback';
      messages: unknown[];
      reason:
        'invalid' | 'missing-identity' | 'unowned-message' | 'unowned-assistant' | 'partial-import';
      sequence: number | null;
    };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readPositiveSafeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function normalizeRunId(value: unknown): string | null {
  const runId = readString(value);
  return runId?.endsWith(':user') ? runId.slice(0, -':user'.length) || null : runId;
}

function readIdentity(
  message: unknown,
  envelope: SessionMessageEnvelope,
): SessionMessageIdentity | null {
  const record = asRecord(message);
  const role = readString(record?.role)?.toLowerCase();
  if (!record || !role) return null;

  const metadata = asRecord(record.__openclaw);
  const importedFrom = readString(metadata?.importedFrom);
  const cliSessionId = readString(metadata?.cliSessionId);
  const externalId = readString(metadata?.externalId);
  const idempotencyKey =
    readString(metadata?.idempotencyKey) ??
    readString(record.idempotencyKey) ??
    readString(envelope.idempotencyKey) ??
    readString(envelope.clientRunId);
  const persistedRunId = normalizeRunId(idempotencyKey);
  const envelopeRunId = normalizeRunId(envelope.runId);
  const metadataRunId = normalizeRunId(metadata?.runId ?? metadata?.run_id ?? record.runId);
  const mirroredMessage = readString(metadata?.mirrorOrigin) !== null;
  const isCliAssistant = role === 'assistant' && readString(record.api)?.toLowerCase() === 'cli';
  const canonicalPersistedRunId =
    isCliAssistant && persistedRunId?.startsWith('cli-assistant:')
      ? readString(persistedRunId.slice('cli-assistant:'.length))
      : persistedRunId;
  const optimisticRunId =
    metadata && Object.keys(metadata).every(key => key === 'idempotencyKey')
      ? canonicalPersistedRunId
      : null;

  return {
    role,
    id: readString(metadata?.id) ?? readString(envelope.messageId),
    sequence:
      readPositiveSafeInteger(metadata?.seq) ?? readPositiveSafeInteger(envelope.messageSeq),
    idempotencyKey,
    runId:
      role === 'assistant'
        ? (metadataRunId ??
          envelopeRunId ??
          (isCliAssistant || !mirroredMessage ? canonicalPersistedRunId : null) ??
          optimisticRunId)
        : (metadataRunId ?? canonicalPersistedRunId ?? envelopeRunId),
    isImported: Boolean(importedFrom || cliSessionId || externalId),
    externalSource:
      importedFrom && cliSessionId && externalId
        ? JSON.stringify([importedFrom, cliSessionId, externalId])
        : null,
  };
}

export function readCommittedUserInputKey(message: unknown): string | null {
  const identity = readIdentity(message, {});
  return identity?.role === 'user' && identity.id && identity.sequence !== null && !identity.isImported
    ? identity.idempotencyKey : null;
}

/** An input becomes a steer only after OpenClaw stamps its durable user entry. */
export function readCommittedSteerTargetRunId(message: unknown): string | null {
  const outer = asRecord(message);
  const record = asRecord(outer?.message) ?? outer;
  const marker = asRecord(record?.__openclaw) ?? asRecord(outer?.__openclaw);
  const role = record?.role ?? outer?.role;
  const key = marker?.idempotencyKey ?? record?.idempotencyKey ?? outer?.idempotencyKey;
  if (typeof role !== 'string' || role.toLowerCase() !== 'user' || isLocallyOptimisticHistoryTail(message) ||
      marker?.importedFrom || marker?.cliSessionId || marker?.externalId ||
      !readString(marker?.id) || !readPositiveSafeInteger(marker?.seq) || !readString(key)) return null;
  return readString(marker?.steerTargetRunId);
}

/** A bare publication cannot undo the exact input's confirmed annotation. */
export function preserveCommittedSteerTarget(existing: unknown, incoming: Record<string, unknown>): Record<string, unknown> {
  const metadata = asRecord(incoming.__openclaw);
  if (!metadata || metadata.steerTargetRunId !== undefined) return incoming;
  const target = readCommittedSteerTargetRunId(existing);
  if (!target) return incoming;
  const previous = readNativeHistorySlot(existing);
  const current = readNativeHistorySlot(incoming);
  const input = readCommittedUserInputKey(incoming);
  return previous && current && previous.id === current.id && previous.seq === current.seq &&
    input && readCommittedUserInputKey(existing) === input
    ? { ...incoming, __openclaw: { ...metadata, steerTargetRunId: target } }
    : incoming;
}

function sameIdentity(left: SessionMessageIdentity | null, right: SessionMessageIdentity): boolean {
  if (!left || left.role !== right.role) return false;
  if (left.isImported || right.isImported) {
    if (!left.isImported || !right.isImported) return false;
    if (left.externalSource || right.externalSource) {
      return Boolean(left.externalSource && left.externalSource === right.externalSource);
    }
    return left.sequence !== null && right.sequence !== null && left.sequence === right.sequence;
  }
  if (left.id || right.id) return Boolean(left.id && right.id && left.id === right.id);
  if (left.sequence !== null || right.sequence !== null) {
    return left.sequence !== null && right.sequence !== null && left.sequence === right.sequence;
  }
  return Boolean(
    left.idempotencyKey && right.idempotencyKey && left.idempotencyKey === right.idempotencyKey,
  );
}

function mergeMessage(
  messages: readonly unknown[],
  incoming: Record<string, unknown>,
  identity: SessionMessageIdentity,
): { messages: unknown[]; message: Record<string, unknown> } {
  const existingIndex = messages.findIndex(message => {
    const existingIdentity = readIdentity(message, {});
    if (sameIdentity(existingIdentity, identity)) return true;
    return Boolean(
      isLocallyOptimisticHistoryTail(message) &&
      existingIdentity?.role === identity.role &&
      ((existingIdentity.idempotencyKey &&
        existingIdentity.idempotencyKey === identity.idempotencyKey) ||
        (existingIdentity.runId && existingIdentity.runId === identity.runId)),
    );
  });
  if (existingIndex >= 0) {
    const existing = asRecord(messages[existingIndex]);
    let replacement = incoming;
    if (identity.role === 'user') {
      replacement = isLocallyOptimisticHistoryTail(existing) && Array.isArray(existing?.content)
        ? { ...incoming, content: existing.content }
        : preserveCommittedSteerTarget(existing, incoming);
    }
    return { messages: messages.map((message, index) => index === existingIndex ? replacement : message), message: replacement };
  }

  if (identity.sequence !== null) {
    const insertionIndex = messages.findIndex(message => {
      const sequence = readIdentity(message, {})?.sequence;
      return sequence !== null && sequence !== undefined && sequence > identity.sequence!;
    });
    if (insertionIndex >= 0) {
      return { messages: [...messages.slice(0, insertionIndex), incoming, ...messages.slice(insertionIndex)], message: incoming };
    }
  }
  return { messages: [...messages, incoming], message: incoming };
}

/**
 * Applies a durable session.message row immediately when its identity and run
 * ownership are strong enough. Callers keep history reload as the fallback
 * for legacy rows and ambiguous assistant ownership.
 */
export function applySessionMessagePayload(
  messages: readonly unknown[],
  payload: unknown,
  options: {
    activeRunId: string | null;
    runActive: boolean | undefined;
    isRecentTerminalRun: (runId: string) => boolean;
    exactToolResult?: boolean;
  },
): SessionMessageApplyResult {
  const event = asRecord(payload);
  const sourceMessage = event?.message;
  if (!event || !asRecord(sourceMessage)) {
    return { kind: 'fallback', messages: [...messages], reason: 'invalid', sequence: null };
  }
  const identity = readIdentity(sourceMessage, event);
  if (!identity) {
    return { kind: 'fallback', messages: [...messages], reason: 'invalid', sequence: null };
  }
  if (!identity.id && !identity.idempotencyKey && identity.sequence === null) {
    return {
      kind: 'fallback',
      messages: [...messages],
      reason: 'missing-identity',
      sequence: null,
    };
  }
  if (identity.isImported && !identity.externalSource) {
    const persistedSequence = readPositiveSafeInteger(
      asRecord(asRecord(sourceMessage)?.__openclaw)?.seq,
    );
    if (persistedSequence === null) {
      return {
        kind: 'fallback',
        messages: [...messages],
        reason: 'partial-import',
        sequence: identity.sequence,
      };
    }
  }

  const matchesOptimisticMessage = messages.some(message => {
    if (!isLocallyOptimisticHistoryTail(message)) return false;
    const existingIdentity = readIdentity(message, {});
    return Boolean(
      existingIdentity?.role === identity.role &&
      ((existingIdentity.idempotencyKey &&
        existingIdentity.idempotencyKey === identity.idempotencyKey) ||
        (existingIdentity.runId && existingIdentity.runId === identity.runId)),
    );
  });
  if (identity.role === 'user') {
    // Native followups retain the admission key on the durable user row,
    // while execution uses a new run ID. A committed, sequenced queue row
    // is already transcript content, even before its execution start arrives.
    const committedQueuedUser = Boolean(
      identity.id &&
      identity.sequence !== null &&
      !identity.isImported &&
      identity.idempotencyKey?.startsWith(QUEUED_INPUT_RUN_ID_PREFIX) &&
      identity.idempotencyKey.endsWith(':user'),
    );
    if (
      options.activeRunId &&
      identity.runId !== options.activeRunId &&
      !matchesOptimisticMessage &&
      !committedQueuedUser &&
      options.runActive !== false
    ) {
      return {
        kind: 'fallback',
        messages: [...messages],
        reason: 'unowned-message',
        sequence: identity.sequence,
      };
    }
  } else {
    const eventRunId = normalizeRunId(event.runId);
    const previousRunAssistant = Boolean(
      identity.role === 'assistant' &&
      identity.sequence !== null &&
      identity.runId &&
      options.activeRunId &&
      identity.runId !== options.activeRunId,
    );
    const producerRunId = identity.runId && identity.runId === eventRunId ? identity.runId : null;
    const currentRunAssistant = Boolean(
      identity.role === 'assistant' &&
      identity.id &&
      !identity.isImported &&
      producerRunId &&
      (options.activeRunId === producerRunId ||
        (!options.activeRunId && options.isRecentTerminalRun(producerRunId))),
    );
    const ownedToolResult = options.exactToolResult === true && identity.id !== null &&
      identity.sequence !== null && !identity.isImported && producerRunId !== null &&
      (options.activeRunId === producerRunId || options.isRecentTerminalRun(producerRunId));
    if (!previousRunAssistant && !currentRunAssistant && !ownedToolResult) {
      return {
        kind: 'fallback',
        messages: [...messages],
        reason: 'unowned-assistant',
        sequence: identity.sequence,
      };
    }
  }

  const sourceRecord = asRecord(sourceMessage)!;
  const sourceMetadata = asRecord(sourceRecord.__openclaw);
  const message = {
    ...sourceRecord,
    __openclaw: {
      ...sourceMetadata,
      ...(identity.id ? { id: identity.id } : {}),
      ...(identity.idempotencyKey ? { idempotencyKey: identity.idempotencyKey } : {}),
      ...(identity.sequence !== null ? { seq: identity.sequence } : {}),
      ...(identity.runId ? { runId: identity.runId } : {}),
    },
  };
  return {
    kind: 'applied',
    ...mergeMessage(messages, message, identity),
    role: identity.role,
    sequence: identity.sequence,
  };
}
