import { parseBrowserAnnotationPrompt } from '@shared/browser/browserMessageContext';
import { unwrapAssistantDeliverableSource } from '@shared/openclaw/assistantDeliverables';
import { matchAssistantDocumentSupplement } from '@shared/openclaw/assistantMediaSupplement';
import { appendErrorDisplayDetail, readErrorDisplayMessage } from '@shared/openclaw/errorDisplay';
import { OPENCLAW_HISTORY_DETAIL_MAX_IDS } from '@shared/openclaw/historyIpc';
import { isInternalManagedSubagentHandoffError } from '@shared/openclaw/internalRunError';
import { isHiddenNativeMessage } from '@shared/openclaw/messageVisibility';
import { isGatewayInjectedModelRef } from '@shared/providers/modelRef';

import { normalizeTranscriptSessionKey } from '@/libs/openclaw-chat/model/chat-transcript-state';
import {
  type HydratedHistoryToolInput,
  withHydratedHistoryToolInput,
} from '@/libs/openclaw-chat/model/history/transcript-identity';
import { isSessionsYieldTool } from '@/libs/openclaw-chat/model/tools/tool-lifecycle';
import {
  isToolCallRecord,
  isToolCallType,
  readToolCallId,
} from '@/libs/openclaw-chat/model/tools/tool-message-adapter';
import {
  FAILED_RUN_MESSAGE_FLAG,
  FAILED_RUN_MESSAGE_ID,
  isFailedRunMessage,
  readNativeFailureDetails,
  readNativeFailureSummary,
} from '@/libs/openclaw-chat/model/turn/failed-run-message';
import { isAssistantHeartbeatAckForDisplay } from '@/libs/openclaw-chat/pipeline/heartbeat-display';
import {
  collapsedAssistantMediaFailures,
  normalizeMessage,
  readCollapsedAssistantMediaFailures,
  uniqueAssistantMediaUrlsByLabel,
  withAssistantMediaFailureSource,
} from '@/libs/openclaw-chat/pipeline/message-normalizer';
import {
  splitMediaFromOutput,
  stripInboundMetadata,
} from '@/libs/openclaw-chat/shims/backend-helpers';
import type { MessageContentItem } from '@/libs/openclaw-chat/types';

import { stripAppInput } from '../../../../../plugins/extensions/runtime-services/contracts/app-input';

const SILENT_REPLY_PATTERN = /^\s*NO_REPLY\s*$/;
const FAILED_RUN_STORAGE_KEY = 'justdo-openclaw-failed-runs';
const FAILED_RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const INTERRUPTED_MESSAGE_STORAGE_KEY = 'justdo-openclaw-interrupted-messages';
const INTERRUPTED_MESSAGE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const LEGACY_INTERRUPTED_STATUS_TEXTS = new Set(['运行已中断。', 'The run was interrupted.']);
const TOOL_RESULT_ROLES = new Set(['toolresult', 'tool_result', 'tool', 'function']);

const collapsedDeliveryArtifacts = Symbol('collapsed-delivery-artifacts');
type CollapsedDeliveryArtifact = {
  artifactId?: string;
  messageSeq?: number;
  path: string;
  title: string;
  mimeType?: string;
  /** Exact managed action for an adjacent native document supplement. */
  managedSource?: string;
};

/** Display-only identities survive hydration spreads but never serialize into history. */
export function readCollapsedDeliveryArtifacts(
  message: unknown,
): readonly CollapsedDeliveryArtifact[] {
  return (
    (message as { [collapsedDeliveryArtifacts]?: CollapsedDeliveryArtifact[] } | null)?.[
      collapsedDeliveryArtifacts
    ] ?? []
  );
}

export function retainCollapsedDeliveryProjection<T>(message: T, placeholder: unknown): T {
  const links = readCollapsedDeliveryArtifacts(placeholder);
  const failures = readCollapsedAssistantMediaFailures(messageRecord(placeholder));
  const full = asRecord(message);
  if (!full || (links.length === 0 && failures.length === 0)) return message;
  return {
    ...full,
    ...(links.length > 0 ? { [collapsedDeliveryArtifacts]: links } : {}),
    ...(failures.length > 0 ? { [collapsedAssistantMediaFailures]: failures } : {}),
  } as T;
}

type FailedRunRecord = {
  sessionKey: string;
  sessionId?: string | null;
  runId: string | null;
  error: string;
  timestamp: number;
  promptTimestamp?: number | null;
};

type InterruptedMessageRecord = {
  id: string;
  sessionKey: string;
  runId: string | null;
  message: unknown;
  timestamp: number;
};

type HistoryDisplayBridge = {
  getToolInputs?: (params: { sessionKey: string; toolCallIds: string[] }) => Promise<{
    success?: boolean;
    inputs?: Record<string, HydratedHistoryToolInput>;
  }>;
  getCompactionDetails?: (params: { sessionKey: string; entryIds: string[] }) => Promise<{
    success?: boolean;
    details?: Record<string, { summary?: string; tokensBefore?: number; tokensAfter?: number }>;
  }>;
};

export interface HistoryDisplayNormalizationOptions {
  sessionKey: string;
  sessionId?: string | null;
  lastError?: string | null;
  includeFailedRunOverlays?: boolean;
  includeInterruptedOverlays?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function historyDisplayBridge(): HistoryDisplayBridge | undefined {
  return (
    globalThis as {
      electron?: {
        openclaw?: {
          history?: HistoryDisplayBridge;
        };
      };
    }
  ).electron?.openclaw?.history;
}

function extractSnapshotText(message: unknown): string | null {
  const record = asRecord(message);
  if (!record) return null;
  if (typeof record.text === 'string') return record.text;
  if (typeof record.content === 'string') return record.content;
  if (!Array.isArray(record.content)) return null;
  const texts = record.content.flatMap(block => {
    const item = asRecord(block);
    return item?.type === 'text' && typeof item.text === 'string' ? [item.text] : [];
  });
  return texts.length > 0 ? texts.join('') : null;
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap(item => {
      const record = asRecord(item);
      return typeof record?.text === 'string' ? [record.text] : [];
    })
    .join('\n');
}

/** Remove status-only assistant bubbles created by older renderer builds. */
function isLegacyInterruptedStatusMessage(message: unknown): boolean {
  const record = asRecord(message);
  return (
    record?.role === 'assistant' &&
    record.interrupted === true &&
    LEGACY_INTERRUPTED_STATUS_TEXTS.has(messageText(record.content).trim())
  );
}

function readInterruptedMessages(): InterruptedMessageRecord[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const value = JSON.parse(localStorage.getItem(INTERRUPTED_MESSAGE_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    const cutoff = Date.now() - INTERRUPTED_MESSAGE_RETENTION_MS;
    return value.filter(
      (item): item is InterruptedMessageRecord =>
        typeof item?.id === 'string' &&
        typeof item.sessionKey === 'string' &&
        (typeof item.runId === 'string' || item.runId === null) &&
        typeof item.timestamp === 'number' &&
        item.timestamp >= cutoff &&
        Boolean(asRecord(item.message)) &&
        !isLegacyInterruptedStatusMessage(item.message),
    );
  } catch {
    return [];
  }
}

export function persistInterruptedMessage(
  sessionKey: string,
  runId: string | null,
  message: unknown,
): unknown {
  if (typeof localStorage === 'undefined') return message;
  const record = asRecord(message);
  if (!record || !sessionKey) return message;
  const timestamp = typeof record.timestamp === 'number' ? record.timestamp : Date.now();
  const id = runId ? `${sessionKey}:${runId}` : `${sessionKey}:${timestamp}:${timestamp}`;
  const persistedMessage = { ...record, __justdoInterruptedOverlayId: id };
  const existing = readInterruptedMessages().filter(
    item => !(item.sessionKey === sessionKey && item.id === id),
  );
  try {
    localStorage.setItem(
      INTERRUPTED_MESSAGE_STORAGE_KEY,
      JSON.stringify(
        [...existing, { id, sessionKey, runId, message: persistedMessage, timestamp }].slice(-100),
      ),
    );
  } catch {
    return message;
  }
  return persistedMessage;
}

function mergeInterruptedMessages(messages: unknown[], sessionKey: string): unknown[] {
  const overlays = readInterruptedMessages().filter(item => item.sessionKey === sessionKey);
  if (overlays.length === 0) return messages;
  const result = [...messages];
  for (const overlay of overlays) {
    const overlayRecord = asRecord(overlay.message);
    const overlayText = messageText(overlayRecord?.content);
    const alreadyPersisted = result.some(message => {
      const record = asRecord(message);
      const role = String(record?.role ?? '').toLowerCase();
      if (role !== 'assistant') return false;
      if (record?.__justdoInterruptedOverlayId === overlay.id) return true;
      if (overlay.runId && record?.runId === overlay.runId) return true;
      const timestamp = record?.timestamp;
      return (
        overlayText.length > 0 &&
        messageText(record?.content) === overlayText &&
        typeof timestamp === 'number' &&
        Math.abs(timestamp - overlay.timestamp) < 60_000
      );
    });
    if (alreadyPersisted) continue;
    const insertAt = result.findIndex(message => {
      const timestamp = asRecord(message)?.timestamp;
      return typeof timestamp === 'number' && timestamp > overlay.timestamp;
    });
    if (insertAt < 0) result.push(overlay.message);
    else result.splice(insertAt, 0, overlay.message);
  }
  return result;
}

export function stripSilentReplySuffixFromText(text: string): string {
  if (SILENT_REPLY_PATTERN.test(text.trim())) return text;
  return text.replace(/\s*NO_REPLY\s*$/i, '').trimEnd();
}

export function stripAssistantSilentReplySuffix(message: unknown): unknown {
  const record = asRecord(message);
  if (!record || String(record.role ?? '').toLowerCase() !== 'assistant') return message;

  if (typeof record.content === 'string') {
    const stripped = stripSilentReplySuffixFromText(record.content);
    return stripped === record.content ? message : { ...record, content: stripped };
  }

  if (typeof record.text === 'string') {
    const stripped = stripSilentReplySuffixFromText(record.text);
    return stripped === record.text ? message : { ...record, text: stripped };
  }

  const originalContent = record.content;
  if (!Array.isArray(originalContent)) return message;

  let changed = false;
  const content = originalContent.map((item, index) => {
    const block = asRecord(item);
    if (!block || block.type !== 'text' || typeof block.text !== 'string') return item;
    if (index !== originalContent.length - 1) return item;
    const stripped = stripSilentReplySuffixFromText(block.text);
    if (stripped === block.text) return item;
    changed = true;
    return { ...block, text: stripped };
  });

  return changed ? { ...record, content } : message;
}

function isPersistedSilentReplyArtifactText(text: string): boolean {
  const trimmed = text.trim();
  if (SILENT_REPLY_PATTERN.test(trimmed)) return true;
  const upper = trimmed.toUpperCase();
  return upper.startsWith('NO_') && 'NO_REPLY'.startsWith(upper);
}

export function shouldHideMessage(message: unknown): boolean {
  if (isHiddenNativeMessage(message)) return true;
  const record = asRecord(message);
  if (!record) return false;
  const role = typeof record.role === 'string' ? record.role.toLowerCase() : '';
  if (role !== 'assistant') return false;
  if (isPersistedFailedAssistantMessage(record)) return false;
  const text = extractSnapshotText(message);
  return (
    Boolean(text && isPersistedSilentReplyArtifactText(text)) ||
    isAssistantHeartbeatAckForDisplay(message)
  );
}

function projectProviderFailureSummary(message: unknown): unknown {
  const outer = asRecord(message);
  const record = asRecord(outer?.message) ?? outer;
  if (record?.role !== 'assistant' || (record.stopReason ?? record.stop_reason) !== 'error' ||
      (typeof record.errorMessage === 'string' && record.errorMessage.trim())) return message;

  const content = record.content;
  const blocks = Array.isArray(content) ? content : undefined;
  const firstText = blocks?.findIndex(block => {
    const entry = asRecord(block);
    return entry?.type === 'text' && typeof entry.text === 'string' && entry.text.trim();
  }) ?? -1;
  const block = asRecord(blocks?.[firstText]);
  const text = typeof content === 'string' ? content : block?.text;
  if (typeof text !== 'string') return message;

  // The native projection prepends its failure copy to any retained partial text.
  const boundary = /\r?\n\r?\n/u.exec(text)?.index ?? text.length;
  const summary = text.slice(0, boundary);
  const display = readErrorDisplayMessage(summary);
  if (!display || display === summary) return message;
  const replacement = display + text.slice(boundary);
  const projected = {
    ...record,
    content: blocks ? blocks.map((entry, index) => index === firstText ? { ...block, text: replacement } : entry) : replacement,
  };
  return record === outer ? projected : { ...outer, message: projected };
}

export function projectGatewayHistoryForDisplay(messages: unknown[]): unknown[] {
  return collapseAssistantMediaDeliveryCompanions(
    messages
      .map(projectBrowserAnnotationForDisplay)
      .map(stripAssistantSilentReplySuffix)
      .map(projectProviderFailureSummary)
      .filter(message => !shouldHideMessage(message))
      .filter(message => !isLegacyInterruptedStatusMessage(message))
      .filter(message => !asRecord(message)?.__openclawStreamFallback),
  );
}

function messageRecord(message: unknown): Record<string, unknown> | null {
  const outer = asRecord(message);
  return asRecord(outer?.message) ?? outer;
}

function isGatewayInjectedAssistantMessage(record: Record<string, unknown>): boolean {
  if (String(record.role ?? '').toLowerCase() !== 'assistant') return false;
  const metadata = asRecord(record.metadata);
  return [record.modelName, record.model, metadata?.modelName, metadata?.model].some(
    isGatewayInjectedModelRef,
  );
}

function assistantDeliveryMediaUrls(message: unknown): string[] {
  const outer = asRecord(message);
  const record = messageRecord(message);
  const delivery = asRecord(record?.openclawDelivery) ?? asRecord(outer?.openclawDelivery);
  return Array.isArray(delivery?.mediaUrls)
    ? delivery.mediaUrls.filter(
        (value): value is string => typeof value === 'string' && Boolean(value.trim()),
      )
    : [];
}

function fileNameFromMediaPath(value: string): string {
  return value.trim().split(/[\\/]/u).pop()?.trim().toLowerCase() ?? '';
}

function messageDisplayContent(message: unknown): unknown {
  const record = messageRecord(message);
  return Array.isArray(record?.openclawDisplayContent)
    ? record.openclawDisplayContent
    : record?.content;
}

function managedAttachmentOutcomes(message: unknown) {
  const content = messageDisplayContent(message);
  if (!Array.isArray(content)) return [];
  return normalizeMessage({ role: 'assistant', content }).content.filter(
    (item): item is Extract<MessageContentItem, { type: 'attachment' | 'attachment_error' }> => item.type === 'attachment_error' || (
      item.type === 'attachment' &&
      item.attachment.url.startsWith('/api/chat/media/outgoing/') &&
      item.attachment.label.trim().length > 0
    ),
  );
}

function displayTextWithoutMediaDirectives(message: unknown): string {
  const parsed = splitMediaFromOutput(messageText(messageDisplayContent(message)));
  if (!parsed.mediaUrls?.length) return parsed.text.trim();
  return (parsed.segments ?? [])
    .flatMap(segment => (segment.type === 'text' ? [segment.text] : []))
    .join('\n')
    .trim();
}

function canonicalCompanionText(message: unknown): string {
  return displayTextWithoutMediaDirectives(message).replace(/\s+/gu, ' ').trim();
}

export function matchDisplayedDocumentSupplement(message: unknown, preceding: readonly unknown[], end = preceding.length) {
  const supplement = matchAssistantDocumentSupplement(message, preceding, end);
  if (!supplement?.documents.length) return supplement;
  const visiblePaths = new Set(normalizeMessage(messageRecord(preceding[end - 1])).content.flatMap(item =>
    item.type === 'attachment' && item.attachment.kind === 'document'
      ? [unwrapAssistantDeliverableSource(item.attachment.url.trim())] : [],
  ));
  return supplement.documents.every(document => visiblePaths.has(document.path)) ? supplement : { documents: [] };
}

/**
 * OpenClaw persists a gateway-injected managed-media projection after the
 * producer assistant row. Keep the producer's original references and carry
 * delivery failures into the same display row.
 */
function collapseAssistantMediaDeliveryCompanions<T>(messages: T[]): T[] {
  const retained: T[] = [];
  for (const [index, message] of messages.entries()) {
    const previous = retained[retained.length - 1];
    const previousRecord = messageRecord(previous);
    const previousOuter = asRecord(previous);
    const companionOuter = asRecord(message);
    const companionRecord = messageRecord(message);
    if (
      !previousRecord || !previousOuter || !companionOuter || !companionRecord ||
      String(previousRecord.role ?? '').toLowerCase() !== 'assistant' ||
      !isGatewayInjectedAssistantMessage(companionRecord)
    ) {
      retained.push(message);
      continue;
    }
    const supplement = matchDisplayedDocumentSupplement(message, messages, index);
    if (supplement) {
      if (!supplement.documents.length) {
        retained.push(message);
      } else {
        retained[retained.length - 1] = {
          ...previousOuter,
          [collapsedDeliveryArtifacts]: [
            ...readCollapsedDeliveryArtifacts(previous),
            ...supplement.documents.map(document => ({ ...document, messageSeq: supplement.messageSeq })),
          ],
        } as T;
      }
      continue;
    }
    const outcomes = managedAttachmentOutcomes(message);
    const hasFailures = outcomes.some(item => item.type === 'attachment_error');
    const deliveryUrls = assistantDeliveryMediaUrls(previous);
    const body = canonicalCompanionText(previous);
    const sourceRunId = messageRunId(previousOuter, previousRecord);
    const companionRunId = messageRunId(companionOuter, companionRecord);
    if (hasFailures && !body && (!sourceRunId || sourceRunId !== companionRunId)) {
      retained.push(message);
      continue;
    }
    const mediaUrls = deliveryUrls.length === 0 && hasFailures
      ? [...new Set(splitMediaFromOutput(messageText(messageDisplayContent(previous))).mediaUrls)]
      : deliveryUrls;
    if (
      (sourceRunId && companionRunId && sourceRunId !== companionRunId) ||
      mediaUrls.length === 0 || mediaUrls.length !== outcomes.length ||
      body !== canonicalCompanionText(message)
    ) {
      retained.push(message);
      continue;
    }

    // Native WebChat can append failure blocks after successful media, regardless of source order.
    const urlsByLabel = hasFailures ? uniqueAssistantMediaUrlsByLabel(mediaUrls) : undefined;
    const matched = outcomes.flatMap((item, index) => {
      const label = item.attachment.label;
      const path = urlsByLabel ? urlsByLabel.get(label)
        : fileNameFromMediaPath(mediaUrls[index]) === label.toLowerCase() ? mediaUrls[index]
        : undefined;
      return path ? [{ item, path }] : [];
    });
    if (matched.length !== outcomes.length ||
        (hasFailures && new Set(matched.map(pair => pair.path)).size !== mediaUrls.length)) {
      retained.push(message);
      continue;
    }
    const seq = asRecord(companionOuter.__openclaw)?.seq ?? asRecord(companionRecord.__openclaw)?.seq;
    const links = matched.flatMap(({ item, path }) => {
      if (item.type !== 'attachment') return [];
      const { attachment } = item;
      const artifactId =
        typeof attachment.artifactId === 'string' && attachment.artifactId.trim()
          ? attachment.artifactId.trim()
          : undefined;
      const messageSeq = typeof seq === 'number' ? seq : undefined;
      if (!artifactId && messageSeq === undefined) return [];
      return [
        {
          artifactId,
          messageSeq,
          path,
          title: String(attachment.label).trim(),
          mimeType: typeof attachment.mimeType === 'string' ? attachment.mimeType : undefined,
        },
      ];
    });
    const failures = matched.flatMap(({ item, path }) => item.type === 'attachment_error'
      ? [withAssistantMediaFailureSource(item, path)]
      : []);
    if (links.length || failures.length) {
      const producer = failures.length > 0 ? {
        ...previousRecord,
        [collapsedAssistantMediaFailures]: [...readCollapsedAssistantMediaFailures(previousRecord), ...failures],
      } : previousRecord;
      retained[retained.length - 1] = {
        ...(previousOuter === previousRecord ? producer : { ...previousOuter, message: producer }),
        ...(links.length > 0 ? {
          [collapsedDeliveryArtifacts]: [...readCollapsedDeliveryArtifacts(previous), ...links],
        } : {}),
      } as T;
    }
  }
  return retained;
}

function projectBrowserAnnotationForDisplay(message: unknown): unknown {
  const record = asRecord(message);
  if (!record || String(record.role ?? '').toLowerCase() !== 'user') return message;
  const projectText = (value: string): unknown[] | null => {
    // Optional projections run at render time so a late installed presentation
    // can update already loaded native history, and uninstall restores raw text.
    const normalized = stripAppInput(stripInboundMetadata(value));
    const parsed = parseBrowserAnnotationPrompt(normalized);
    if (!parsed)
      return normalized !== stripInboundMetadata(value)
        ? [{ type: 'text', text: normalized }]
        : null;
    return [
      { type: 'text', text: parsed.userText },
      ...(parsed.recording ? [{ type: 'browser_recording', recording: parsed.recording }] : []),
      ...parsed.annotations.map(annotation => ({ type: 'browser_annotation', annotation })),
    ];
  };
  if (typeof record.content === 'string') {
    const content = projectText(record.content);
    return content === null ? message : { ...record, content };
  }
  if (typeof record.text === 'string') {
    const content = projectText(record.text);
    return content === null ? message : { ...record, text: undefined, content };
  }
  if (!Array.isArray(record.content)) return message;
  let changed = false;
  const content = record.content.flatMap(block => {
    const item = asRecord(block);
    if (item?.type !== 'text' || typeof item.text !== 'string') return [block];
    const projected = projectText(item.text);
    if (projected === null) return [block];
    changed = true;
    return projected;
  });
  return changed ? { ...record, content } : message;
}

function readFailedRuns(): FailedRunRecord[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const value = JSON.parse(localStorage.getItem(FAILED_RUN_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    const cutoff = Date.now() - FAILED_RUN_RETENTION_MS;
    return value.filter(
      (item): item is FailedRunRecord =>
        typeof item?.sessionKey === 'string' &&
        (item.sessionId === undefined ||
          typeof item.sessionId === 'string' ||
          item.sessionId === null) &&
        (typeof item.runId === 'string' || item.runId === null) &&
        typeof item.error === 'string' &&
        typeof item.timestamp === 'number' &&
        (item.promptTimestamp === undefined ||
          typeof item.promptTimestamp === 'number' ||
          item.promptTimestamp === null) &&
        item.timestamp >= cutoff,
    );
  } catch {
    return [];
  }
}

export function persistFailedRun(record: FailedRunRecord): void {
  if (typeof localStorage === 'undefined') return;
  const records = readFailedRuns().filter(
    item =>
      !(
        record.runId &&
        normalizeTranscriptSessionKey(item.sessionKey) ===
          normalizeTranscriptSessionKey(record.sessionKey) &&
        item.runId === record.runId
      ),
  );
  try {
    localStorage.setItem(FAILED_RUN_STORAGE_KEY, JSON.stringify([...records, record].slice(-100)));
  } catch {
    // A storage failure must not interfere with chat error handling.
  }
}

function findFailedRun(
  outer: Record<string, unknown>,
  message: Record<string, unknown>,
  options: HistoryDisplayNormalizationOptions,
): { record: FailedRunRecord | null; exactRunMatch: boolean } {
  const runId = messageRunId(outer, message);
  const timestamp = messageTimestamp(outer);
  const candidates = readFailedRuns()
    .filter(
      item =>
        normalizeTranscriptSessionKey(item.sessionKey) ===
        normalizeTranscriptSessionKey(options.sessionKey),
    )
    .filter(item => !options.sessionId || item.sessionId === options.sessionId);
  const exact = runId ? candidates.find(item => item.runId === runId) : null;
  if (exact) return { record: exact, exactRunMatch: true };
  if (runId || timestamp === null) return { record: null, exactRunMatch: false };
  // Nearby failures can belong to different turns; never infer run identity from proximity.
  const matches = candidates.filter(item => item.timestamp === timestamp);
  return { record: matches.length === 1 ? matches[0] : null, exactRunMatch: false };
}

function messageRunId(
  outer: Record<string, unknown>,
  message: Record<string, unknown>,
): string | null {
  const outerMetadata = asRecord(outer.__openclaw);
  const messageMetadata = asRecord(message.__openclaw);
  const outerEnvelopeMetadata = asRecord(outer.metadata);
  const messageEnvelopeMetadata = asRecord(message.metadata);
  for (const candidate of [
    message.runId,
    message.run_id,
    messageMetadata?.runId,
    messageMetadata?.run_id,
    messageEnvelopeMetadata?.runId,
    messageEnvelopeMetadata?.run_id,
    outer.runId,
    outer.run_id,
    outerMetadata?.runId,
    outerMetadata?.run_id,
    outerEnvelopeMetadata?.runId,
    outerEnvelopeMetadata?.run_id,
  ]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

function messageTimestamp(message: unknown): number | null {
  const outer = asRecord(message);
  const raw = asRecord(outer?.message) ?? outer;
  const value = raw?.timestamp ?? outer?.timestamp;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isEmptyMessageContent(content: unknown): boolean {
  return (
    content === null ||
    content === undefined ||
    (typeof content === 'string' && !content.trim()) ||
    (Array.isArray(content) &&
      content.every(block => {
        const item = asRecord(block);
        return item?.type === 'text' && typeof item.text === 'string' && !item.text.trim();
      }))
  );
}

export function isPersistedFailedAssistantMessage(message: Record<string, unknown>): boolean {
  if (String(message.role ?? '').toLowerCase() !== 'assistant') return false;
  const stopReason = message.stopReason ?? message.stop_reason;
  return stopReason === 'error' && isEmptyMessageContent(message.content);
}

function failedRunMessageId(record: FailedRunRecord): string {
  return record.runId ?? `${record.timestamp}`;
}

function failedRunPromptTimestamp(record: FailedRunRecord): number {
  if (typeof record.promptTimestamp === 'number' && Number.isFinite(record.promptTimestamp)) {
    return record.promptTimestamp;
  }
  const encodedTimestamp = /^justdo-(\d{10,16})-/.exec(record.runId ?? '')?.[1];
  return encodedTimestamp ? Number(encodedTimestamp) : record.timestamp;
}

function mergeMissingFailedRunMessages(
  messages: unknown[],
  options: HistoryDisplayNormalizationOptions,
): unknown[] {
  const records = readFailedRuns()
    .filter(
      record =>
        normalizeTranscriptSessionKey(record.sessionKey) ===
        normalizeTranscriptSessionKey(options.sessionKey),
    )
    .filter(record => !options.sessionId || record.sessionId === options.sessionId)
    .filter(record => !isInternalManagedSubagentHandoffError(record.error))
    .sort((left, right) => left.timestamp - right.timestamp);
  if (records.length === 0) return messages;

  const result = [...messages];
  for (const record of records) {
    const id = failedRunMessageId(record);
    const exactFailureIndex = result.findIndex(message => {
      const outer = asRecord(message);
      const raw = asRecord(outer?.message) ?? outer;
      if (!outer || !raw) return false;
      if (outer[FAILED_RUN_MESSAGE_ID] === id || raw[FAILED_RUN_MESSAGE_ID] === id) return true;
      if (record.runId) {
        return isFailedRunMessage(message) && messageRunId(outer, raw) === record.runId;
      }
      if (outer[FAILED_RUN_MESSAGE_FLAG] !== true && raw[FAILED_RUN_MESSAGE_FLAG] !== true) {
        return false;
      }
      const timestamp = messageTimestamp(message);
      return timestamp !== null && Math.abs(timestamp - record.timestamp) < 60_000;
    });
    if (exactFailureIndex >= 0) continue;

    const nearbyUserIndex = result.reduce<number>((latestIndex, message, index) => {
      const outer = asRecord(message);
      const raw = asRecord(outer?.message) ?? outer;
      if (String(raw?.role ?? '').toLowerCase() !== 'user') return latestIndex;
      const timestamp = messageTimestamp(message);
      if (timestamp === null) return latestIndex;
      const promptTimestamp = failedRunPromptTimestamp(record);
      const hasPrecisePromptTimestamp =
        record.promptTimestamp != null || /^justdo-\d{10,16}-/.test(record.runId ?? '');
      const toleranceMs = hasPrecisePromptTimestamp ? 10_000 : 60_000;
      return Math.abs(promptTimestamp - timestamp) < toleranceMs ? index : latestIndex;
    }, -1);
    if (nearbyUserIndex < 0) continue;

    const nextUserOffset = result.slice(nearbyUserIndex + 1).findIndex(message => {
      const outer = asRecord(message);
      const raw = asRecord(outer?.message) ?? outer;
      return String(raw?.role ?? '').toLowerCase() === 'user';
    });
    const turnEndIndex = nextUserOffset < 0 ? result.length : nearbyUserIndex + 1 + nextUserOffset;
    const anonymousFailureIndex = result.findIndex((message, index) => {
      if (index <= nearbyUserIndex || index >= turnEndIndex) return false;
      const outer = asRecord(message);
      const raw = asRecord(outer?.message) ?? outer;
      if (
        !outer ||
        !raw ||
        messageRunId(outer, raw) ||
        messageTimestamp(message) !== null ||
        outer[FAILED_RUN_MESSAGE_ID] ||
        raw[FAILED_RUN_MESSAGE_ID]
      ) {
        return false;
      }
      return outer[FAILED_RUN_MESSAGE_FLAG] === true || raw[FAILED_RUN_MESSAGE_FLAG] === true;
    });
    if (anonymousFailureIndex >= 0) {
      const message = result[anonymousFailureIndex];
      const outer = asRecord(message);
      const raw = asRecord(outer?.message) ?? outer;
      if (outer && raw) {
        const enriched = {
          ...raw,
          content:
            isEmptyMessageContent(raw.content)
              ? record.error
              : raw.content,
          [FAILED_RUN_MESSAGE_ID]: id,
        };
        result[anonymousFailureIndex] = raw === outer ? enriched : { ...outer, message: enriched };
      }
      continue;
    }

    const hasAlternateAssistantReply = result.some((message, index) => {
      if (index <= nearbyUserIndex || index >= turnEndIndex) return false;
      const outer = asRecord(message);
      const raw = asRecord(outer?.message) ?? outer;
      if (!outer || !raw || String(raw.role ?? '').toLowerCase() !== 'assistant') return false;
      if (outer[FAILED_RUN_MESSAGE_FLAG] === true || raw[FAILED_RUN_MESSAGE_FLAG] === true) {
        return false;
      }
      if (!messageText(raw.content).trim()) return false;
      const replyRunId = messageRunId(outer, raw);
      return Boolean(
        record.runId &&
        replyRunId &&
        !replyRunId.startsWith('announce:v1:') &&
        replyRunId !== record.runId,
      );
    });
    if (hasAlternateAssistantReply) continue;

    // Only exact native run identities can attach a model diagnostic to this
    // display overlay. Keep the persisted whole-run explanation unchanged.
    const detail = record.runId ? readNativeFailureDetails(result, record.runId) : '';
    const overlay = {
      role: 'system',
      content: appendErrorDisplayDetail(record.error, detail),
      isError: true,
      [FAILED_RUN_MESSAGE_FLAG]: true,
      [FAILED_RUN_MESSAGE_ID]: id,
      ...(record.runId ? { runId: record.runId } : {}),
      timestamp: record.timestamp,
    };
    const insertAt = result.findIndex(message => {
      const timestamp = messageTimestamp(message);
      return timestamp !== null && timestamp > record.timestamp;
    });
    if (insertAt < 0) result.push(overlay);
    else result.splice(insertAt, 0, overlay);
  }
  return result;
}

function normalizeFailedRunMessage(
  message: unknown,
  options: HistoryDisplayNormalizationOptions,
): unknown {
  const outer = asRecord(message);
  const raw = asRecord(outer?.message) ?? outer;
  if (!raw || !isPersistedFailedAssistantMessage(raw)) return message;
  const persistedFailure = findFailedRun(outer ?? raw, raw, options);
  const persistedError = persistedFailure.record?.error ?? null;
  const durableError =
    typeof raw.errorMessage === 'string' && raw.errorMessage.trim()
      ? raw.errorMessage.trim()
      : typeof outer?.errorMessage === 'string' && outer.errorMessage.trim()
        ? outer.errorMessage.trim()
        : null;
  if (
    (persistedFailure.exactRunMatch && isInternalManagedSubagentHandoffError(persistedError)) ||
    isInternalManagedSubagentHandoffError(durableError)
  ) {
    return null;
  }
  const error = durableError || persistedError || '';
  const summary = readNativeFailureSummary(message);
  const detail = appendErrorDisplayDetail('', error);
  const normalized = {
    ...raw,
    role: 'system',
    content: appendErrorDisplayDetail(summary, detail),
    ...(durableError ? { errorMessage: detail } : {}),
    isError: true,
    [FAILED_RUN_MESSAGE_FLAG]: true,
    ...(persistedFailure.record && !messageRunId(outer ?? raw, raw)
      ? { [FAILED_RUN_MESSAGE_ID]: failedRunMessageId(persistedFailure.record) }
      : {}),
  };
  return raw === outer ? normalized : { ...outer, message: normalized };
}

export function collapseRepeatedFailures<T>(messages: T[]): T[] {
  let hasUserBoundary = false;
  let previousFailure: { runId: string | null; error: string } | null = null;
  return messages.filter(message => {
    const outer = asRecord(message);
    const raw = asRecord(outer?.message) ?? outer;
    if (!outer || !raw) {
      previousFailure = null;
      return true;
    }
    if (String(raw.role ?? '').toLowerCase() === 'user') {
      hasUserBoundary = true;
      previousFailure = null;
      return true;
    }
    if (raw[FAILED_RUN_MESSAGE_FLAG] !== true && !isPersistedFailedAssistantMessage(raw)) {
      previousFailure = null;
      return true;
    }
    // A failure row can also own tool results. Never hide those with its text.
    if (
      [outer, raw].some(
        record =>
          Array.isArray(record.__justdoAttachedToolMessages) &&
          record.__justdoAttachedToolMessages.length > 0,
      )
    ) {
      previousFailure = null;
      return true;
    }
    const failureId = [raw[FAILED_RUN_MESSAGE_ID], outer[FAILED_RUN_MESSAGE_ID]].find(
      value => typeof value === 'string' && value.trim(),
    );
    const explicitRunId = messageRunId(outer, raw);
    const runId = explicitRunId
      ? `run:${explicitRunId}`
      : typeof failureId === 'string'
        ? `failure:${failureId.trim()}`
        : null;
    const displayText = messageText(raw.content).trim();
    const error =
      raw[FAILED_RUN_MESSAGE_FLAG] === true
        ? displayText
        : typeof raw.errorMessage === 'string' && raw.errorMessage.trim()
          ? raw.errorMessage.trim()
          : displayText;
    // Only collapse an uninterrupted block of identical failures. A user,
    // assistant reply or tool row always starts a new block. Without run IDs,
    // require a visible user boundary rather than guessing across history pages.
    const duplicate =
      Boolean(error) &&
      previousFailure?.error === error &&
      previousFailure.runId === runId &&
      (runId !== null || hasUserBoundary);
    previousFailure = { runId, error };
    return !duplicate;
  });
}

function hasMeaningfulToolInput(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0 && value.trim() !== '{}';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

function getToolResultId(message: unknown): string | null {
  const raw = asRecord(message);
  if (!raw) return null;
  const id = [raw.toolCallId, raw.tool_call_id, raw.toolUseId, raw.tool_use_id].find(
    value => typeof value === 'string' && value.trim(),
  );
  return typeof id === 'string' ? id : null;
}

function hasMessageToolInput(message: unknown): boolean {
  const raw = asRecord(message);
  if (!raw) return false;
  return [raw.toolInput, raw.tool_input, raw.arguments, raw.args, raw.input].some(
    hasMeaningfulToolInput,
  );
}

function readHistoryToolCalls(message: Record<string, unknown> | null) {
  const calls = new Map<string, HydratedHistoryToolInput | null>();
  if (
    message?.role !== 'assistant' ||
    !Array.isArray(message.content) ||
    typeof message.__justdoInterruptedOverlayId === 'string' ||
    asRecord(message.__openclaw)?.truncated === true ||
    isHiddenNativeMessage(message)
  ) {
    return calls;
  }
  for (const value of message.content) {
    const block = asRecord(value);
    if (!block || !isToolCallRecord(block)) continue;
    const displayId = readToolCallId(block);
    const id = readNonBlankString(block.id) ?? displayId;
    if (!id) continue;
    // Native history details look up the canonical block ID. Keep aliases,
    // partial arguments and tools with projected inputs on the native path.
    const input = asRecord(block.arguments);
    const name =
      id === block.id && id === displayId && isToolCallType(block.type)
        ? readNonBlankString(block.name)
        : undefined;
    calls.set(
      id,
      !calls.has(id) && name && !isSessionsYieldTool(name) && input && Object.keys(input).length > 0
        ? { name, input }
        : null,
    );
  }
  return calls;
}

async function hydrateMissingToolInputs(
  sessionKey: string,
  messages: unknown[],
): Promise<unknown[]> {
  const localInputs = new Map<number, HydratedHistoryToolInput>();
  const missingIds = new Set<string>();
  let previous: Record<string, unknown> | null = null;
  let calls: ReturnType<typeof readHistoryToolCalls> | undefined;
  messages.forEach((message, index) => {
    const raw = asRecord(message);
    if (typeof raw?.role !== 'string' || !TOOL_RESULT_ROLES.has(raw.role.toLowerCase())) {
      previous = raw;
      calls = undefined;
      return;
    }
    const id = getToolResultId(raw);
    if (!id) return;
    // Limit reuse to one assistant message and its following result batch.
    calls ??= readHistoryToolCalls(previous);
    const local = calls.get(id);
    calls.delete(id);
    if (hasMessageToolInput(raw)) return;
    const resultRunId = local ? messageRunId(raw, raw) : null;
    const callRunId = local && previous ? messageRunId(previous, previous) : null;
    if (local && (!callRunId || !resultRunId || callRunId === resultRunId)) {
      localInputs.set(index, local);
    } else {
      missingIds.add(id);
    }
  });

  if (localInputs.size === 0 && missingIds.size === 0) return messages;
  const bridge = missingIds.size > 0 ? historyDisplayBridge() : undefined;
  const inputs: Record<string, HydratedHistoryToolInput> = Object.create(null);
  if (bridge?.getToolInputs) {
    const ids = [...missingIds];
    for (let offset = 0; offset < ids.length; offset += OPENCLAW_HISTORY_DETAIL_MAX_IDS) {
      try {
        const result = await bridge.getToolInputs({
          sessionKey,
          toolCallIds: ids.slice(offset, offset + OPENCLAW_HISTORY_DETAIL_MAX_IDS),
        });
        if (result?.success && result.inputs) Object.assign(inputs, result.inputs);
      } catch {
        // Preserve the history and any successful batches if a detail lookup fails.
      }
    }
  }
  if (localInputs.size === 0 && Object.keys(inputs).length === 0) return messages;

  return messages.map((message, index) => {
    const raw = asRecord(message);
    const id = getToolResultId(raw);
    const hydrated = localInputs.get(index) ?? (id ? inputs[id] : undefined);
    if (!raw || !hydrated || hasMessageToolInput(raw) || !hasMeaningfulToolInput(hydrated.input)) {
      return message;
    }
    return withHydratedHistoryToolInput(raw, hydrated);
  });
}

function readNonBlankString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

async function hydrateMissingCompactionDetails(
  sessionKey: string,
  messages: unknown[],
): Promise<unknown[]> {
  const missingEntryIds = Array.from(
    new Set(
      messages.flatMap(message => {
        const raw = asRecord(message);
        const marker = asRecord(raw?.__openclaw);
        if (marker?.kind !== 'compaction' || typeof marker.id !== 'string') return [];
        return readNonBlankString(marker.summary) ? [] : [marker.id];
      }),
    ),
  );
  if (missingEntryIds.length === 0) return messages;

  const bridge = historyDisplayBridge();
  if (!bridge?.getCompactionDetails) return messages;
  const details: Record<string, { summary?: string; tokensBefore?: number; tokensAfter?: number }> =
    {};
  for (let offset = 0; offset < missingEntryIds.length; offset += OPENCLAW_HISTORY_DETAIL_MAX_IDS) {
    try {
      const result = await bridge.getCompactionDetails({
        sessionKey,
        entryIds: missingEntryIds.slice(offset, offset + OPENCLAW_HISTORY_DETAIL_MAX_IDS),
      });
      if (result?.success && result.details) Object.assign(details, result.details);
    } catch {
      // A failed batch must not discard details already fetched for other markers.
    }
  }
  if (Object.keys(details).length === 0) return messages;

  return messages.map(message => {
    const raw = asRecord(message);
    const marker = asRecord(raw?.__openclaw);
    const id = typeof marker?.id === 'string' ? marker.id : '';
    const detail = id ? details[id] : undefined;
    if (marker?.kind !== 'compaction' || !detail) return message;
    return {
      ...raw,
      __openclaw: {
        ...marker,
        summary: readNonBlankString(marker.summary) ?? readNonBlankString(detail.summary),
        tokensBefore: marker.tokensBefore ?? detail.tokensBefore,
        tokensAfter: marker.tokensAfter ?? detail.tokensAfter,
      },
    };
  });
}

export async function hydrateGatewayHistoryForDisplay(
  messages: unknown[],
  options: HistoryDisplayNormalizationOptions,
): Promise<unknown[]> {
  const messagesWithInterruptedOverlays =
    options.includeInterruptedOverlays === false
      ? messages
      : mergeInterruptedMessages(messages, options.sessionKey);
  const withLocalCompactionDetails = await hydrateMissingCompactionDetails(
    options.sessionKey,
    messagesWithInterruptedOverlays,
  );
  const withToolInputs = await hydrateMissingToolInputs(
    options.sessionKey,
    withLocalCompactionDetails,
  );
  const normalizedFailures = withToolInputs
    .map(message => normalizeFailedRunMessage(message, options))
    .filter(message => message !== null);
  return options.includeFailedRunOverlays === false
    ? normalizedFailures
    : mergeMissingFailedRunMessages(normalizedFailures, options);
}

export async function normalizeGatewayHistoryForDisplay(
  messages: unknown[],
  options: HistoryDisplayNormalizationOptions,
): Promise<unknown[]> {
  return hydrateGatewayHistoryForDisplay(projectGatewayHistoryForDisplay(messages), options);
}
