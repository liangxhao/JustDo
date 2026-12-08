import { formatProviderFailureForDisplay } from '../../../plugins/extensions/runtime-services/contracts/execution-failure-copy';
import { PRODUCT_NAME } from '../productMetadata';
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

/** Presentation only: keep Gateway transcripts and diagnostic errors intact. */
const LOG_SENTENCES = [
  'For details, open Settings → Logs in the Control UI or run `openclaw logs --follow` in your terminal.',
  'For details, open Settings → Logs in the Control UI or run `openclaw logs --follow`.',
  'If it continues, open Settings → Logs in the Control UI or run `openclaw logs --follow`.',
  'Troubleshooting: run `openclaw logs --follow` in a terminal.',
];
const LOG_SENTENCE_PATTERNS = [
  /(^|\s+)For details, open Settings[\t ]+→[\t ]+Logs in the Control UI or run[\t ]+`?openclaw[\t ]+logs[\t ]+--follow`?(?:[\t ]+in your terminal)?\.(?=\s|$)/gi,
  /(^|\s+)If it continues, open Settings[\t ]+→[\t ]+Logs in the Control UI or run[\t ]+`?openclaw[\t ]+logs[\t ]+--follow`?\.(?=\s|$)/gi,
  /(^|\s+)Troubleshooting: run[\t ]+`?openclaw[\t ]+logs[\t ]+--follow`?[\t ]+in a terminal\.(?=\s|$)/gi,
];
const LEADING_WARNING = /^⚠[\uFE0E\uFE0F]?\s*/u;

export function cleanFailureDisplayText(text: string): string {
  return stripOpenClawLogHintText(text).trim().replace(LEADING_WARNING, '').trim();
}

export function stripOpenClawLogHintText(text: string, hidePartial = false): string {
  let result = text;
  for (const pattern of LOG_SENTENCE_PATTERNS) result = result.replace(pattern, '');
  if (hidePartial) {
    // Hold only a matching trailing prefix; release unrelated prose on divergence.
    const start = result.search(
      /\b(?:(?:For details|If it continues), open Settings|Troubleshooting: run)[^\n]*$/i,
    );
    if (start >= 0 && (start === 0 || /\s/.test(result[start - 1]))) {
      const tail = result
        .slice(start)
        .replace(/[\t ]+/g, ' ')
        .toLowerCase();
      if (
        LOG_SENTENCES.some(sentence => {
          const canonical = sentence.toLowerCase();
          return canonical.startsWith(tail) || canonical.replace(/`/g, '').startsWith(tail);
        })
      ) {
        result = result.slice(0, start).trimEnd();
      }
    }
  }
  return result;
}

export const TERMINAL_ERROR_PREVIEW_LINES = 3;
const NATIVE_REJECTION_PREFIX = 'LLM request rejected: ';

/** Format native terminal copy for the chat error row. */
export function formatTerminalErrorText(message: string): string {
  const text = message.trim().replace(LEADING_WARNING, '');
  const [firstLine = '', ...remainingLines] = text.split(/\r?\n/);
  let summary = firstLine;
  if (summary.startsWith(NATIVE_REJECTION_PREFIX)) {
    const payload = summary.slice(NATIVE_REJECTION_PREFIX.length);
    const decoded = payload.replace(/\\([!-/:-@[-`{-~])/g, '$1');
    if (decoded.replace(/[!-/:-@[-`{-~]/g, '\\$&') === payload) {
      summary = `${NATIVE_REJECTION_PREFIX}${decoded}`;
    }
  }
  const detail = remainingLines.join('\n').trim();
  if (!detail) return summary;
  summary = summary.replace(/[.。]$/u, '');
  return `${summary}${/[:：]$/u.test(summary) ? ' ' : ': '}${detail}`;
}

/** Match the diagnostic text of the desktop error row and its copy action. */
export function readTerminalErrorDiagnostic(message: string): string {
  return stripOpenClawLogHintText(message).trim().replace(/\bOpenClaw\b/g, PRODUCT_NAME);
}
