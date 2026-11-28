import { createHash } from 'node:crypto';

import { normalizeExecutionFailureCopy } from '../../../../../plugins/extensions/runtime-services/contracts/execution-failure-copy';
import { AUTOMATIC_ERROR_RETRY_MAX_CONTINUATIONS } from '../../../../shared/cowork/automaticErrorRetry';
import type { GatewayClientLike, NativeRunTerminalReceipt } from '../../gateway/types';
import type { AutomaticErrorRetryBinding, AutomaticErrorRetrySettledReceipt } from './coordinator';
import {
  CONTEXT_OVERFLOW_ERROR_CODE, REPLY_GENERATION_EXHAUSTED_CODE, SESSION_READER_FAILURE_CODE,
  TRANSCRIPT_PROJECTION_REBUILDING_CODE,
} from './rules';
import { logSessionReaderRecovery } from './sessionReaderRecoveryLog';

export const AUTOMATIC_ERROR_RETRY_FAILURE_METHOD = 'runtimeServices.executionFailure';
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

const SESSION_READER_ERROR = 'Session reader operation is no longer current';
const SESSION_READER_CAUSES = [
  SESSION_READER_ERROR,
  `SessionWorkStartChangedError: ${SESSION_READER_ERROR}`,
  `Error: ${SESSION_READER_ERROR}`,
];
const SESSION_READER_REPORTS = SESSION_READER_CAUSES.map(cause => `Your request couldn't be completed: ${cause}`);
const SESSION_READER_HISTORY_LIMIT = AUTOMATIC_ERROR_RETRY_MAX_CONTINUATIONS + 8;
const PROVIDER_CONTEXT_LENGTH_ERROR_CODE = 'context_length_exceeded';
const PREFLIGHT_COMPACTION_FAILURE_COPY = 'Auto-compaction failed before the next model request. Try again or run /compact.';
const PREFLIGHT_COMPACTION_FAILURE_WITH_TOOLS_COPY =
  `${PREFLIGHT_COMPACTION_FAILURE_COPY} Completed tool actions were not replayed; verify their effects before retrying.`;

export function isPreflightCompactionFailureHint(copy: string | undefined): boolean {
  return copy === PREFLIGHT_COMPACTION_FAILURE_COPY || copy === PREFLIGHT_COMPACTION_FAILURE_WITH_TOOLS_COPY;
}

/** A native chat error can request verification, but does not establish a failure or authorize a send. */
export function isSessionReaderErrorHint(error: unknown): error is string {
  return typeof error === 'string' &&
    (SESSION_READER_CAUSES.includes(error) || SESSION_READER_REPORTS.includes(error));
}

/** Read failure signals from the admitted native whole-run event. */
export function readNativeRetryFailureCode(
  data: Record<string, unknown>,
  nativeSessionId: string,
): NativeRunTerminalReceipt['observedFailureCode'] {
  if (data.phase !== 'error' || data.executionSettled !== true || data.aborted === true ||
    data.yielded === true || data.timeoutPhase || data.status === 'timeout' || data.status === 'timed_out' ||
    (data.stopReason !== undefined && data.stopReason !== 'error')) return undefined;
  if (
    data.replyGenerationExhausted === true && data.stopReason === 'error' && data.executionStarted !== false
  ) {
    return REPLY_GENERATION_EXHAUSTED_CODE;
  }
  if (
    data.error === `Session transcript projection is rebuilding: ${nativeSessionId}`
  ) {
    return TRANSCRIPT_PROJECTION_REBUILDING_CODE;
  }
  if (
    data.livenessState === 'blocked' &&
    record(data.errorObservation)?.failoverReason === CONTEXT_OVERFLOW_ERROR_CODE
  ) {
    return CONTEXT_OVERFLOW_ERROR_CODE;
  }
  return undefined;
}

/** Uses a settled run and native evidence; an error hint alone never selects a rule. */
export async function readAutomaticErrorRetryFailureCode(
  client: Pick<GatewayClientLike, 'request'>,
  binding: AutomaticErrorRetryBinding,
  receipt: AutomaticErrorRetrySettledReceipt,
  signal?: AbortSignal,
  options?: { userInputRunId?: string },
): Promise<string | null> {
  signal?.throwIfAborted();
  if (receipt.status !== 'failed' || receipt.executionSettled !== true || receipt.runId === '' ||
      receipt.sessionKey !== binding.sessionKey || receipt.sessionId !== binding.nativeSessionId ||
      receipt.clientGeneration !== binding.clientGeneration) return null;
  if ('source' in receipt && (receipt.stopReason === 'timeout' || receipt.stopReason === 'restart' ||
      receipt.stopReason === 'superseded')) return null;
  const waitEndedAt = 'source' in receipt && typeof receipt.endedAt === 'number' &&
    Number.isFinite(receipt.endedAt) && receipt.endedAt > 0 &&
    (receipt.stopReason === undefined || receipt.stopReason === 'error') ? receipt.endedAt : undefined;
  const terminalEndedAt = !('source' in receipt) && receipt.observedFailureCode === CONTEXT_OVERFLOW_ERROR_CODE &&
    Number.isFinite(receipt.endedAt) && receipt.endedAt > 0 ? receipt.endedAt : waitEndedAt;
  const waitErrorCopy = waitEndedAt !== undefined && 'source' in receipt && receipt.stopReason === undefined
    ? normalizeExecutionFailureCopy(receipt.error)
    : undefined;
  if (!('source' in receipt) && (receipt.observedFailureCode === TRANSCRIPT_PROJECTION_REBUILDING_CODE ||
      receipt.observedFailureCode === REPLY_GENERATION_EXHAUSTED_CODE)) {
    return receipt.observedFailureCode;
  }
  const sessionReaderError = isSessionReaderErrorHint(receipt.error);
  const log = (check: Parameters<typeof logSessionReaderRecovery>[1]) => {
    if (sessionReaderError) logSessionReaderRecovery({ sessionId: binding.sessionId, runId: receipt.runId }, check);
  };
  let response: Record<string, unknown> | null;
  try {
    response = record(await client.request(AUTOMATIC_ERROR_RETRY_FAILURE_METHOD, {
      sessionKey: binding.sessionKey, sessionId: binding.nativeSessionId,
      lifecycleRevision: binding.lifecycleRevision, runId: receipt.runId,
      ...(terminalEndedAt === undefined ? {} : { endedAt: terminalEndedAt }),
      ...(waitEndedAt !== undefined && 'source' in receipt && receipt.stopReason === 'error' ? { stopReason: 'error' } : {}),
      ...(waitErrorCopy ? { errorFingerprint: createHash('sha256').update(waitErrorCopy).digest('hex') } : {}),
    }, { signal, timeoutMs: 10_000 }));
    signal?.throwIfAborted();
  } catch (error) {
    log({ stage: 'execution_failure', outcome: signal?.aborted ? 'cancelled' : 'request_failed' });
    throw error;
  }
  if (!response || response.sessionKey !== binding.sessionKey || response.sessionId !== binding.nativeSessionId ||
      response.lifecycleRevision !== binding.lifecycleRevision || response.runId !== receipt.runId ||
      response.identityMatched !== true) {
    log({ stage: 'execution_failure', outcome: 'identity_unconfirmed' });
    return null;
  }
  if (!('source' in receipt) && response.terminalFailureCode !== undefined &&
      response.terminalFailureCode !== receipt.observedFailureCode) return null;
  const observedFailureCode = 'source' in receipt
    ? waitEndedAt === undefined ? undefined : response.terminalFailureCode
    : receipt.observedFailureCode;
  if (observedFailureCode === REPLY_GENERATION_EXHAUSTED_CODE &&
    (response.errorCode === null || response.errorCode === REPLY_GENERATION_EXHAUSTED_CODE))
    return REPLY_GENERATION_EXHAUSTED_CODE;
  // The exact whole-run evidence reports OpenClaw's normalized blocked reason.
  if ((response.errorCode === null || response.errorCode === CONTEXT_OVERFLOW_ERROR_CODE ||
      response.errorCode === PROVIDER_CONTEXT_LENGTH_ERROR_CODE) && observedFailureCode === CONTEXT_OVERFLOW_ERROR_CODE) {
    return CONTEXT_OVERFLOW_ERROR_CODE;
  }
  if (typeof response.errorCode === 'string' && response.errorCode !== CONTEXT_OVERFLOW_ERROR_CODE &&
      response.errorCode !== SESSION_READER_FAILURE_CODE &&
      response.errorCode !== TRANSCRIPT_PROJECTION_REBUILDING_CODE &&
      response.errorCode !== REPLY_GENERATION_EXHAUSTED_CODE &&
      /^[A-Za-z0-9_.:-]{1,128}$/u.test(response.errorCode)) {
    log({ stage: 'execution_failure', outcome: 'different_failure' });
    return response.errorCode;
  }
  if (!sessionReaderError) return null;
  if (response.errorCode !== null) {
    log({ stage: 'execution_failure', outcome: 'failure_unconfirmed' });
    return null;
  }
  if ('source' in receipt && (typeof receipt.endedAt !== 'number' || !Number.isFinite(receipt.endedAt) ||
      (receipt.stopReason !== undefined && receipt.stopReason !== 'error'))) return null;
  let history: Record<string, unknown> | null;
  try {
    // Each failed successor can append a report ahead of the already-saved user input.
    history = record(await client.request('chat.history', {
      sessionKey: binding.sessionKey, limit: SESSION_READER_HISTORY_LIMIT, maxBytes: 128 * 1024, maxChars: 1024,
    }, { signal, timeoutMs: 5_000 }));
    signal?.throwIfAborted();
  } catch (error) {
    log({ stage: 'chat.history', outcome: signal?.aborted ? 'cancelled' : 'request_failed' });
    throw error;
  }
  if (history?.sessionKey !== binding.sessionKey || history.sessionId !== binding.nativeSessionId ||
      record(history.sessionInfo)?.sessionId !== binding.nativeSessionId || !Array.isArray(history.messages)) {
    log({ stage: 'chat.history', outcome: 'identity_unconfirmed' });
    return null;
  }
  const userIndex = history.messages.findLastIndex((value: unknown) => record(value)?.role === 'user');
  const user = record(history.messages[userIndex]);
  const userMetadata = record(user?.__openclaw);
  // The native chat.send recorder binds the saved input to the exact client run ID.
  if (!user || (user.idempotencyKey ?? userMetadata?.idempotencyKey) !== `${options?.userInputRunId ?? receipt.runId}:user` ||
      user.display === false || user.excludeFromContext === true || userMetadata?.contextFreeCommand === true ||
      userMetadata?.steerTargetRunId) {
    log({ stage: 'chat.history', outcome: 'saved_input_mismatch' });
    return null;
  }
  const matched = history.messages.slice(userIndex + 1).some((value: unknown) => {
    const report = record(value);
    return report?.role === 'custom' && report.customType === 'run-failed-before-reply' &&
      record(report.__openclaw)?.runId === receipt.runId &&
      typeof report.content === 'string' && SESSION_READER_REPORTS.includes(report.content);
  });
  log({ stage: 'chat.history', outcome: matched ? 'verified' : 'failure_receipt_missing' });
  return matched ? SESSION_READER_FAILURE_CODE : null;
}
