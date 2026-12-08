import { CompactionMarkerKind, readCompactionMarker } from '../../../../shared/openclaw/compactionDisplay';
import type { OpenClawCompactionDetail } from '../../../../shared/openclaw/historyIpc';
import { parseHistoryDetailsResultV2026_10_6 } from '../../../engine/openclaw/wire/v2026_10_6';
import { SessionExportHistoryError, type SessionExportHistoryPageProjection } from '../history';
import { isRecord } from '../messages';

const batchSize = 50;

function readCompactionSource(row: unknown) {
  if (!isRecord(row) || row.role !== 'system') return;
  const marker = readCompactionMarker(row.__openclaw);
  if (marker?.kind !== CompactionMarkerKind.Native) return;
  const { id } = marker;
  if (typeof id === 'string' && id.length > 0 && id.length <= 256 && id.trim() === id)
    return { row, marker, id };
}

function readSummary(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Read optional details only for visible native compaction markers without a summary. */
export const enrichSessionExportCompactions: SessionExportHistoryPageProjection = async (
  messages,
  { sessionId, request, signal },
) => {
  const missing = new Set(messages.flatMap(row => {
    const source = readCompactionSource(row);
    return source && !readSummary(source.marker.summary) ? [source.id] : [];
  }));
  if (!missing.size) return messages;

  const ids = [...missing];
  const details = new Map<string, OpenClawCompactionDetail>();
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const compactionEntryIds = ids.slice(offset, offset + batchSize);
    try {
      const result = await request('runtimeServices.historyDetails', { sessionId, compactionEntryIds });
      if (!isRecord(result)) continue;
      if (result.status === 'changed' || (result.sessionId !== undefined && result.sessionId !== sessionId))
        throw new SessionExportHistoryError('history_changed');
      if (result.sessionId !== sessionId) continue;
      const { compactionDetails } = parseHistoryDetailsResultV2026_10_6(result);
      for (const id of compactionEntryIds) {
        if (!Object.hasOwn(compactionDetails, id)) continue;
        details.set(id, compactionDetails[id]);
      }
    } catch (error) {
      if (error instanceof SessionExportHistoryError || signal?.aborted) throw error;
      // Missing, malformed, or unavailable detail never removes the base marker.
    }
  }
  if (!details.size) return messages;

  return messages.map(message => {
    const source = readCompactionSource(message);
    if (!source || readSummary(source.marker.summary)) return message;
    const { row, marker, id } = source;
    const detail = details.get(id);
    if (!detail) return message;
    return {
      ...row,
      __openclaw: {
        ...marker,
        ...(detail.summary ? { summary: detail.summary } : {}),
        ...(marker.tokensBefore == null && detail.tokensBefore !== undefined ? { tokensBefore: detail.tokensBefore } : {}),
        ...(marker.tokensAfter == null && detail.tokensAfter !== undefined ? { tokensAfter: detail.tokensAfter } : {}),
      },
    };
  });
};
