import {
  appendErrorDisplayDetail,
  formatTerminalErrorText,
  readTerminalErrorDiagnostic,
} from '../../../../shared/openclaw/errorDisplay';
import { isInternalManagedSubagentHandoffError } from '../../../../shared/openclaw/internalRunError';
import { isNativeFailedRunMessage, readFailedRunMessageText } from '../../../../shared/openclaw/runFailureDisplay';
import { isRecord } from '../messages';
import { readSessionExportFailure } from './historyFailures';

function publicDiagnostic(row: Record<string, unknown>): string {
  const failure = readSessionExportFailure(row);
  const diagnostic = isNativeFailedRunMessage(row)
    ? readFailedRunMessageText({ role: row.role, customType: row.customType, content: row.content, details: row.details })
    : failure ? appendErrorDisplayDetail(failure.summary ?? '', failure.detail) : '';
  if (!diagnostic || isInternalManagedSubagentHandoffError(diagnostic)) return '';
  return readTerminalErrorDiagnostic(diagnostic);
}

export function readSessionExportErrorText(row: Record<string, unknown>): string {
  return formatTerminalErrorText(publicDiagnostic(row));
}

function readRunId(row: Record<string, unknown>): string | undefined {
  const marker = isRecord(row.__openclaw) ? row.__openclaw : undefined;
  const id = marker?.runId ?? row.runId;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

function sourceKey(row: Record<string, unknown>, runId: string, diagnostic: string): string | undefined {
  const marker = isRecord(row.__openclaw) ? row.__openclaw : undefined;
  return typeof marker?.id === 'string' && marker.id.trim()
    ? JSON.stringify([runId, marker.id, diagnostic])
    : undefined;
}

export function hasIndexedSessionExportError(row: unknown): boolean {
  return isRecord(row) && readRunId(row) !== undefined && readSessionExportFailure(row) !== undefined;
}

/** Keep diagnostics with their last native source and reuse a same-run receipt that contains them. */
export function createSessionExportErrorIndex() {
  const lastBySource = new Map<string, number>();
  const receiptsByRun = new Map<string, string[]>();
  return {
    clear() {
      lastBySource.clear();
      receiptsByRun.clear();
    },
    add(row: Record<string, unknown>, index: number) {
      const runId = readRunId(row);
      if (!runId) return;
      const diagnostic = publicDiagnostic(row);
      if (!diagnostic) return;
      if (isNativeFailedRunMessage(row)) {
        const receipts = receiptsByRun.get(runId) ?? [];
        receipts.push(diagnostic);
        receiptsByRun.set(runId, receipts);
        return;
      }
      const source = sourceKey(row, runId, formatTerminalErrorText(diagnostic));
      if (source) lastBySource.set(source, index);
    },
    includes(row: Record<string, unknown>, index: number, diagnostic: string): boolean {
      const runId = readRunId(row);
      if (!runId || isNativeFailedRunMessage(row)) return true;
      const source = sourceKey(row, runId, diagnostic);
      if (!source) return true;
      const last = lastBySource.get(source);
      if (last !== undefined && last !== index) return false;
      const receipts = receiptsByRun.get(runId);
      if (!receipts) return true;
      const original = publicDiagnostic(row).replace(/\r\n/gu, '\n');
      return !receipts.some(receipt => {
        const text = receipt.replace(/\r\n/gu, '\n');
        return formatTerminalErrorText(text) === diagnostic || `\n${text}\n`.includes(`\n${original}\n`);
      });
    },
  };
}
