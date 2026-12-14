import {
  ASK_USER_QUESTION_TOOL_NAME,
  readQuestionResult,
} from '../../../plugins/extensions/ask-user-question/contracts/result';
import {
  ChromeExtensionCompactionKind,
  type ChromeExtensionMessageDisplay,
} from '../../shared/chrome/chromeExtensionDisplay';
import { isFailedRunMessage } from '../../shared/openclaw/runFailureDisplay';
import { isGatewayInjectedModelRef, readModelRef } from '../../shared/providers/modelRef';
import { appServerNativeMessageRunIds } from '../clients/appServer/protocol/appServerHistory';

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const PROCESS_BLOCK_TYPES = new Set([
  'text',
  'thinking',
  'reasoning',
  'redacted_thinking',
  'tool_use',
  'tool_call',
  'toolcall',
  'tool_result',
  'toolresult',
]);
const COMPACTION_KINDS = new Set<string>(Object.values(ChromeExtensionCompactionKind));
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;
const MAX_MODEL_NAME_LENGTH = 500;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function messageTimestamp(value: unknown): number | undefined {
  const timestamp = typeof value === 'number'
    ? value
    : typeof value === 'string' && ISO_TIMESTAMP.test(value.trim())
      ? Date.parse(value.trim())
      : NaN;
  return Number.isFinite(timestamp) && timestamp > 0 && timestamp <= MAX_TIMESTAMP_MS
    ? timestamp
    : undefined;
}

/** Preserve only this tool's structured native result across the side chat DTO. */
export function readChromeQuestionResult(value: unknown, toolName: unknown, toolUseId: unknown) {
  if (toolName !== ASK_USER_QUESTION_TOOL_NAME || typeof toolUseId !== 'string') return null;
  const outer = record(value);
  const message = record(outer?.message) ?? outer;
  if (!message) return null;
  const role = String(message.role ?? '').toLowerCase();
  const candidates = ['tool', 'toolresult', 'tool_result', 'function'].includes(role)
    ? [message]
    : role === 'custom' && message.customType === 'openclaw.nested-tool.v1' && Array.isArray(message.content)
      ? message.content.flatMap(block => {
          const candidate = record(block);
          return candidate && ['toolresult', 'tool_result'].includes(String(candidate.type).toLowerCase()) ? [candidate] : [];
        })
      : [];
  const matches = candidates.filter(candidate =>
    (candidate.toolCallId ?? candidate.tool_call_id ?? candidate.toolUseId ?? candidate.tool_use_id ?? candidate.id) === toolUseId,
  );
  if (matches.length !== 1) return null;
  const source = matches[0];
  const result = record(source.result);
  if (source.isError === true || source.is_error === true || result?.isError === true) return null;
  return readQuestionResult(result) ?? readQuestionResult(source);
}

export function readChromeExtensionHistoryDisplay(value: unknown): {
  display?: ChromeExtensionMessageDisplay;
  compactionMessage?: Record<string, unknown>;
} {
  const outer = record(value);
  const message = record(outer?.message) ?? outer;
  if (!message || outer?.display === false || message.display === false) return {};
  const marker = record(message.__openclaw) ?? record(outer?.__openclaw);
  const display: ChromeExtensionMessageDisplay = {};
  const role = String(message.role ?? '').toLowerCase();
  if (role === 'assistant' || role === 'user') {
    const timestampMs = [message.timestamp, outer?.timestamp, marker?.recordTimestampMs]
      .map(messageTimestamp).find(timestamp => timestamp !== undefined);
    if (timestampMs !== undefined) display.timestampMs = timestampMs;
  }
  if (role === 'assistant') {
    const modelName = readModelRef(message);
    if (modelName && modelName.length <= MAX_MODEL_NAME_LENGTH && !isGatewayInjectedModelRef(modelName))
      display.modelName = modelName;
  }
  const sourceId = marker?.id ?? message.id ?? outer?.id;
  if (typeof sourceId === 'string' && sourceId.trim()) display.sourceId = sourceId;
  const fallback = record(message.openclawStreamFallback ?? outer?.openclawStreamFallback);
  if (
    fallback?.source === 'segment' &&
    typeof fallback.itemId === 'string' &&
    fallback.itemId.trim()
  )
    display.sourceSegmentId = fallback.itemId;
  if (isFailedRunMessage(value)) display.nativeFailure = true;
  const stopReason = message.stopReason ?? message.stop_reason;
  if (stopReason === 'error' || stopReason === 'aborted') display.stopReason = stopReason;
  if (role === 'assistant') {
    const runIds = appServerNativeMessageRunIds(value);
    if (message.phase === 'final_answer') {
      display.phase = message.phase;
    } else if (message.phase === 'commentary' || stopReason === 'toolUse') {
      display.phase = 'commentary';
    }
    const abort = record(message.openclawAbort);
    const abortRunId = abort?.aborted === true && typeof abort.runId === 'string' && abort.runId.trim()
      ? abort.runId : undefined;
    if (runIds.length || abortRunId) {
      const runId = abortRunId ?? runIds[0];
      display.sourceRunId = runIds.every(id => id === runId) ? runId : null;
    }
    if (abortRunId && display.sourceRunId === abortRunId) {
      display.stoppedPartial = true;
      display.stopReason = 'aborted';
    }
  }
  if (
    Array.isArray(message.content) &&
    message.content.some(block => {
      const type = record(block)?.type;
      return typeof type !== 'string' || !PROCESS_BLOCK_TYPES.has(type.toLowerCase());
    })
  )
    display.keepVisible = true;

  if (marker?.kind === 'reset') {
    display.kind = 'phase-boundary';
    return {
      display,
      compactionMessage: {
        role: 'system',
        content: '',
        __openclaw: {
          kind: 'reset',
        },
      },
    };
  }

  if (typeof marker?.kind === 'string' && COMPACTION_KINDS.has(marker.kind)) {
    display.kind = marker.kind as ChromeExtensionMessageDisplay['kind'];
    if (typeof marker.phase === 'string') display.phase = marker.phase;
    const safeMarker: Record<string, unknown> = { kind: marker.kind };
    for (const name of ['id', 'phase', 'summary', 'reason']) {
      if (typeof marker[name] === 'string') safeMarker[name] = marker[name];
    }
    for (const name of ['tokensBefore', 'tokensAfter']) {
      if (typeof marker[name] === 'number' && Number.isFinite(marker[name]) && marker[name] >= 0)
        safeMarker[name] = marker[name];
    }
    const timestamp = message.timestamp ?? outer?.timestamp;
    return {
      display,
      compactionMessage: {
        role: 'system',
        content: '',
        ...(typeof timestamp === 'number' || typeof timestamp === 'string' ? { timestamp } : {}),
        __openclaw: safeMarker,
      },
    };
  }
  return Object.keys(display).length ? { display } : {};
}
