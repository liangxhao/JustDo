import { formatProviderFailureForDisplay } from '../../../plugins/extensions/runtime-services/contracts/execution-failure-copy';
import { isInternalManagedSubagentHandoffError } from './internalRunError';

const MAX_ERROR_DETAIL_CHARS = 2000;

/** Combine existing display-safe diagnostics without replacing the native failure summary. */
export function appendErrorDisplayDetail(summary: string, detail: unknown): string {
  const visibleSummary = formatProviderFailureForDisplay(summary);
  if (typeof detail !== 'string' || !detail.trim()) return visibleSummary;
  const text = formatProviderFailureForDisplay(detail.trim()).slice(0, MAX_ERROR_DETAIL_CHARS);
  if (!visibleSummary.trim()) return text;
  if (visibleSummary.includes(text)) return visibleSummary;
  return `${visibleSummary.trim()}\n${text}`;
}

/** Read the native HTTP status. Provider-supplied detail belongs in diagnostics. */
function readErrorDisplayDetail(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const { httpStatus, httpCode } = value as Record<string, unknown>;
  if (typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599) {
    return `HTTP ${httpStatus}`;
  }
  return typeof httpCode === 'string' && /^[45]\d{2}$/u.test(httpCode) ? `HTTP ${httpCode}` : '';
}

export function readErrorDisplayMessage(value: unknown, evidence?: unknown): string | undefined {
  const summary = typeof value === 'string' ? value : undefined;
  if (isInternalManagedSubagentHandoffError(summary)) return summary;
  return appendErrorDisplayDetail(summary ?? '', readErrorDisplayDetail(evidence)) || summary;
}
