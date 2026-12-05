const MAX_FAILURE_COPY_LENGTH = 4_096;
const NATIVE_ERROR_PREFIXES = /^(?:Error: |Your request couldn't be completed: |⚠️ ){1,3}/u;
const CONTEXT_OVERFLOW_COPY =
  'Context overflow: prompt too large for the model. Try /reset (or /new) to start a fresh session, or use a larger-context model.';
// The locked native auto-reply context-overflow recovery has this alternate display copy.
const CONTEXT_OVERFLOW_RECOVERY_COPY =
  'Auto-compaction could not recover this turn. I kept this conversation mapped to the current session. Please try again, use /compact, or use /new to start a fresh session.' +
  '\n\nTry starting a fresh session or using a model with a larger context window.';
export const PREFLIGHT_COMPACTION_FAILURE_COPIES: readonly string[] = [
  'Auto-compaction failed before the next model request. Try again or run /compact.',
  'Auto-compaction timed out before the next model request. Try again or run /compact.',
].flatMap(copy => [copy, `${copy} Completed tool actions were not replayed; verify their effects before retrying.`]);

export function normalizeExecutionFailureCopy(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_FAILURE_COPY_LENGTH) return;
  const copy = value.trim().replace(NATIVE_ERROR_PREFIXES, '');
  return copy === CONTEXT_OVERFLOW_RECOVERY_COPY ? CONTEXT_OVERFLOW_COPY : copy || undefined;
}

/** Keep the native failure label while withholding its provider-defined payload from chat. */
export function formatProviderFailureForDisplay(value: string): string {
  const text = value.trim();
  const prefix = text.match(NATIVE_ERROR_PREFIXES)?.[0] ?? '';
  const cause = text.slice(prefix.length);
  const status = /^(?:HTTP )?([45]\d{2})(?=$|[:\s])/u.exec(cause)?.[1];
  if (status) return `${prefix}HTTP ${status}`;
  const label = /^(LLM request rejected|LLM error)(?: [^:\r\n]+)?:/u.exec(cause)?.[1];
  return label ? prefix + label : value;
}

export type TerminalFailureCode = 'context_overflow' | 'reply_generation_exhausted';

export function readSettledRunFailureCode(data: Record<string, unknown>): TerminalFailureCode | undefined;
export function readSettledRunFailureCode(data: Record<string, unknown>, nativeSessionId: string):
  TerminalFailureCode | 'session_transcript_projection_rebuilding' | undefined;
/** Shared semantics for authenticated whole-run events. Callers verify event ownership. */
export function readSettledRunFailureCode(data: Record<string, unknown>, nativeSessionId?: string):
  TerminalFailureCode | 'session_transcript_projection_rebuilding' | undefined {
  if (data.phase !== 'error' || data.executionSettled !== true || data.aborted === true ||
      data.yielded === true || data.timeoutPhase || data.status === 'timeout' || data.status === 'timed_out' ||
      (data.stopReason !== undefined && data.stopReason !== 'error')) return;
  if (data.replyGenerationExhausted === true && data.stopReason === 'error' && data.executionStarted !== false) {
    return 'reply_generation_exhausted';
  }
  if (nativeSessionId !== undefined && data.error === `Session transcript projection is rebuilding: ${nativeSessionId}`) {
    return 'session_transcript_projection_rebuilding';
  }
  if (data.livenessState !== 'blocked') return;
  const observation = data.errorObservation;
  const failoverReason = observation !== null && typeof observation === 'object' && !Array.isArray(observation)
    ? (observation as Record<string, unknown>).failoverReason
    : undefined;
  if (failoverReason === 'context_overflow') return 'context_overflow';
  const copy = failoverReason == null ? normalizeExecutionFailureCopy(data.error) : undefined;
  if (copy && PREFLIGHT_COMPACTION_FAILURE_COPIES.includes(copy)) return 'context_overflow';
}
