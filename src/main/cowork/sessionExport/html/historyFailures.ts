import { readHistoryFailurePartial } from '../../../../shared/openclaw/historyIpc';
import { isInternalManagedSubagentHandoffError } from '../../../../shared/openclaw/internalRunError';
import { SessionExportHistoryError, type SessionExportHistoryPageProjection } from '../history';
import { isRecord } from '../messages';
import { assistantMediaUrls, getTranscriptMedia, splitExportMedia } from './transcriptMedia';

const failureKey = 'sessionExportFailure';
const maxDetailChars = 2_000;
const batchSize = 50;

type HistoryRow = Record<string, unknown>;
type FailureDisplay = { detail: string; summary?: string; emptyContent: boolean; restoredPartial?: true };
type NativeSource = { indexes: number[]; runId?: string; hasFailure: boolean; conflicting: boolean };

export function readSessionExportFailure(row: unknown): FailureDisplay | undefined {
  const display = isRecord(row) ? row[failureKey] : undefined;
  if (!isRecord(display) || typeof display.detail !== 'string' || !display.detail.trim() ||
    display.detail.length > maxDetailChars || typeof display.emptyContent !== 'boolean') return;
  return {
    detail: display.detail,
    emptyContent: display.emptyContent,
    ...(display.restoredPartial === true ? { restoredPartial: true } : {}),
    ...(display.emptyContent && typeof display.summary === 'string' && display.summary.length <= maxDetailChars
      ? { summary: display.summary }
      : {}),
  };
}

const readId = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value
    ? value
    : undefined;

function takeAdmittedRow(message: unknown): unknown {
  if (!isRecord(message) || !Object.hasOwn(message, failureKey)) return message;
  const { [failureKey]: _untrustedFailure, ...row } = message;
  return row;
}

function isFailure(row: HistoryRow): boolean {
  return (row.stopReason ?? row.stop_reason) === 'error';
}

function sourceGroups(messages: readonly unknown[]): Map<string, NativeSource> {
  const sources = new Map<string, NativeSource>();
  for (const [index, row] of messages.entries()) {
    if (!isRecord(row) || row.role !== 'assistant' || !isRecord(row.__openclaw)) continue;
    const id = readId(row.__openclaw.id);
    if (!id) continue;
    const runId = readId(row.__openclaw.runId);
    const source = sources.get(id) ?? { indexes: [], runId, hasFailure: false, conflicting: false };
    source.conflicting ||= source.runId !== runId || (runId !== undefined &&
      [row.runId, row.run_id, row.__openclaw.run_id].some(value => typeof value === 'string' && value !== runId));
    source.hasFailure ||= isFailure(row);
    source.indexes.push(index);
    sources.set(id, source);
  }
  return sources;
}

function visibleText(row: HistoryRow): string {
  if (Array.isArray(row.content)) {
    return row.content.flatMap(block =>
      isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
    ).join('\n');
  }
  if (typeof row.content === 'string' && row.content) return row.content;
  return typeof row.text === 'string' ? row.text : '';
}

function canRestoreText(row: HistoryRow, text: string): boolean {
  if (row.openclawDisplayContent !== undefined ||
    [row.activity, row.__justdoAttachedToolMessages, row.attachments].some(value => Array.isArray(value) && value.length > 0) ||
    getTranscriptMedia(row).length || assistantMediaUrls(row).length ||
    splitExportMedia(text).some(segment => segment.type === 'media')) return false;
  return row.content === undefined || row.content === null || typeof row.content === 'string' ||
    (Array.isArray(row.content) && row.content.every(block => isRecord(block) && (
      (block.type === 'text' && typeof block.text === 'string') ||
      (block.type === 'thinking' && typeof block.thinking === 'string')
    )));
}

/** Only optional, display-safe detail for already admitted, identity-bound HTML rows. */
export const enrichSessionExportFailures: SessionExportHistoryPageProjection = async (
  messages,
  { sessionId, request, signal },
) => {
  const projected = messages.map(takeAdmittedRow);
  const sources = sourceGroups(projected);
  const ids = [...sources.entries()].filter(([, source]) => source.hasFailure && !source.conflicting).map(([id]) => id);
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const failureMessageIds = ids.slice(offset, offset + batchSize);
    let result: unknown;
    try {
      result = await request('runtimeServices.historyDetails', {
        sessionId, failureMessageIds, includeFailurePartialContent: true,
      });
    } catch (error) {
      if (error instanceof SessionExportHistoryError || signal?.aborted) throw error;
      continue;
    }
    if (!isRecord(result)) continue;
    if (result.status === 'changed' || (result.sessionId !== undefined && result.sessionId !== sessionId))
      throw new SessionExportHistoryError('history_changed');
    const details = result.failureDetails;
    if (result.sessionId !== sessionId || !isRecord(details)) continue;
    // The scoped lookup may omit later entries to stay within its response budget.
    for (const id of failureMessageIds) {
      if (!Object.hasOwn(details, id)) continue;
      const evidence = details[id];
      const detail = isRecord(evidence) && typeof evidence.errorMessage === 'string'
        ? evidence.errorMessage.trim()
        : '';
      if (!isRecord(evidence) || !detail || detail.length > maxDetailChars ||
        isInternalManagedSubagentHandoffError(detail)) continue;
      const source = sources.get(id)!;
      const index = source.indexes.at(-1)!;
      const row = projected[index] as HistoryRow;
      const text = visibleText(row);
      const replaceText = source.indexes.length === 1 && canRestoreText(row, text);
      const emptyContent = replaceText && evidence.emptyContent === true;
      const partial = replaceText && evidence.emptyContent === false
        ? readHistoryFailurePartial(evidence.partialContent, source.runId)
        : null;
      const display: FailureDisplay = {
        detail,
        emptyContent,
        ...(emptyContent ? { summary: text.trim().slice(0, maxDetailChars) } : {}),
        ...(partial ? { restoredPartial: true } : {}),
      };
      projected[index] = {
        ...row,
        ...(partial ? { content: partial.content } : {}),
        [failureKey]: display,
      };
    }
  }
  return projected;
};
