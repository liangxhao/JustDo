import {
  asToolRecord,
  attachedToolMessages,
  readToolName,
  unwrapToolMessage,
} from '@/libs/openclaw-chat/model/tools/tool-message-adapter';
import { FAILED_RUN_MESSAGE_ID } from '@/libs/openclaw-chat/model/turn/failed-run-message';
import { isPresentPlanToolName } from '@/libs/openclaw-chat/model/turn/plan-preview';

export interface TranscriptIdentity {
  kind: 'openclaw-id' | 'openclaw-seq' | 'durable-id';
  value: string;
}

const LOCAL_OPTIMISTIC_MESSAGE_FLAG = '__justdoOptimisticHistoryTail';
const historyToolInputSource = Symbol('history-tool-input-source');

type HistoryToolInputSource = { toolName: unknown; toolInput: unknown };
export type HydratedHistoryToolInput = { name?: string; input: unknown };

function readHistoryToolInputSource(message: unknown): HistoryToolInputSource | undefined {
  return (message as { [historyToolInputSource]?: HistoryToolInputSource } | null)?.[
    historyToolInputSource
  ];
}

export function readHydratedHistoryToolInput(message: unknown): HydratedHistoryToolInput | undefined {
  const record = asRecord(message);
  if (!record || !readHistoryToolInputSource(record)) return undefined;
  return {
    name: typeof record.toolName === 'string' ? record.toolName : undefined,
    input: record.toolInput,
  };
}

export function withHydratedHistoryToolInput(
  message: Record<string, unknown>,
  detail: HydratedHistoryToolInput,
): Record<string, unknown> {
  return {
    ...message,
    toolName: message.toolName ?? message.tool_name ?? detail.name,
    toolInput: detail.input,
    [historyToolInputSource]: { toolName: message.toolName, toolInput: message.toolInput },
  };
}

export function markOptimisticHistoryTail(message: unknown): unknown {
  const record = asRecord(message);
  return record ? { ...record, [LOCAL_OPTIMISTIC_MESSAGE_FLAG]: true } : message;
}

export function isLocallyOptimisticHistoryTail(message: unknown): boolean {
  return asRecord(message)?.[LOCAL_OPTIMISTIC_MESSAGE_FLAG] === true;
}

export function isTruncatedHistoryMessage(message: unknown): boolean {
  const outer = asRecord(message);
  return asRecord(outer?.__openclaw)?.truncated === true ||
    asRecord(asRecord(outer?.message)?.__openclaw)?.truncated === true;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readScalar(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return null;
}

/**
 * Reads the stable identity attached by OpenClaw's transcript/history APIs.
 * Envelope metadata wins over provider-specific top-level identifiers.
 */
export function readTranscriptIdentity(message: unknown): TranscriptIdentity | null {
  const record = asRecord(message);
  if (!record) return null;
  const interruptedOverlayId = readScalar(record.__justdoInterruptedOverlayId);
  if (interruptedOverlayId) {
    return { kind: 'durable-id', value: `interrupted:${interruptedOverlayId}` };
  }
  const failedRunMessageId = readScalar(record[FAILED_RUN_MESSAGE_ID]);
  if (failedRunMessageId) {
    return { kind: 'durable-id', value: `failed-run:${failedRunMessageId}` };
  }
  const marker = asRecord(record.__openclaw);
  const openClawId = readScalar(marker?.id);
  if (openClawId) return { kind: 'openclaw-id', value: openClawId };
  const openClawSeq = readScalar(marker?.seq);
  if (openClawSeq) return { kind: 'openclaw-seq', value: openClawSeq };

  for (const key of ['entryId', 'messageId', 'id', 'seq']) {
    const value = readScalar(record[key]);
    if (value) return { kind: 'durable-id', value: `${key}:${value}` };
  }
  return null;
}

export function readNativeHistorySlot(message: unknown): { id: string; seq: number } | null {
  const record = asRecord(message);
  const marker = asRecord(record?.__openclaw) ?? asRecord(asRecord(record?.message)?.__openclaw);
  const id = marker?.id;
  const seq = marker?.seq;
  return typeof id === 'string' && id && typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0 &&
    !isLocallyOptimisticHistoryTail(message) ? { id, seq } : null;
}

/**
 * Editing or withdrawing a message rewinds the active transcript branch. Once
 * Plan implementation has started, that rewind must stay on the implementation
 * side of the reset boundary; plugin and local workflow state do not rewind
 * with transcript entries.
 */
export function isEntryAfterLatestPlanImplementationReset(
  messages: readonly unknown[],
  entryId: string,
): boolean {
  const normalizedEntryId = entryId.trim();
  if (!normalizedEntryId) return false;
  return planImplementationEntryIds(messages).has(normalizedEntryId);
}

/** Build once for a history view instead of rescanning the branch per footer. */
export function planImplementationEntryIds(messages: readonly unknown[]): ReadonlySet<string> {
  const entries = new Set<string>();
  let planPresentedSinceLastReset = false;
  for (const message of messages) {
    const record = asRecord(message);
    const marker = asRecord(record?.__openclaw);
    let implementationReset = false;
    if (marker?.kind === 'reset') {
      implementationReset = marker.planImplementation === true || planPresentedSinceLastReset;
      if (implementationReset) entries.clear();
      planPresentedSinceLastReset = false;
    } else if (containsPresentPlanTool(message)) {
      planPresentedSinceLastReset = true;
    }
    const entryId = readScalar(marker?.id);
    if (entryId && !implementationReset) entries.add(entryId);
  }
  return entries;
}

function containsPresentPlanTool(value: unknown): boolean {
  const message = unwrapToolMessage(value);
  if (!message) return false;
  const candidates = [
    message,
    ...(Array.isArray(message.content)
      ? message.content.flatMap(block => {
          const record = asToolRecord(block);
          return record ? [record] : [];
        })
      : []),
    ...attachedToolMessages(message).flatMap(attached => {
      const record = unwrapToolMessage(attached);
      return record ? [record] : [];
    }),
  ];
  return candidates.some(candidate => isPresentPlanToolName(readToolName(candidate)));
}

/**
 * Identifies one displayed projection at a native history page seam.
 * OpenClaw may project sibling Thinking/Tool/Content rows from one transcript
 * event, so source id/seq alone is not unique. Use the native projection bytes
 * before optional detail hydration and omit history-read timing metadata.
 */
export function readHistoryProjectionIdentity(message: unknown): string | null {
  const identity = readTranscriptIdentity(message);
  const record = asRecord(message);
  if (!identity || !record) return null;
  const metadata = asRecord(record.__openclaw);
  let projection: Record<string, unknown> = record;
  if (metadata) {
    const { recordTimestampMs: _recordTimestampMs, ...stableMetadata } = metadata;
    projection = { ...record, __openclaw: stableMetadata };
  }
  const toolInputSource = readHistoryToolInputSource(record);
  if (toolInputSource) projection = { ...projection, ...toolInputSource };
  try {
    return `${identity.kind}:${identity.value}:${JSON.stringify(projection)}`;
  } catch {
    return `${identity.kind}:${identity.value}`;
  }
}
