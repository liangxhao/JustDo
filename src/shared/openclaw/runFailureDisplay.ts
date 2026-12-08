import { appendErrorDisplayDetail, readErrorDisplayMessage } from './errorDisplay';
import { isInternalManagedSubagentHandoffError } from './internalRunError';

export const FAILED_RUN_MESSAGE_FLAG = '__justdoFailedRunMessage';
export const FAILED_RUN_MESSAGE_ID = '__justdoFailedRunMessageId';
const NATIVE_RUN_FAILURE_CUSTOM_TYPE = 'run-failed-before-reply';
const NATIVE_STATE_CONTENTION_ERROR_KIND = 'state_contention';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function unwrap(value: unknown) {
  const outer = asRecord(value);
  return { outer, message: asRecord(outer?.message) ?? outer };
}

function nativeFailure(message: Record<string, unknown> | null): boolean {
  return message?.role === 'custom' && message.customType === NATIVE_RUN_FAILURE_CUSTOM_TYPE;
}

/** Read native rows directly, without the Renderer-only historical overlay flag. */
export function isNativeFailedRunMessage(value: unknown): boolean {
  return nativeFailure(asRecord(value));
}

export function isFailedRunMessage(value: unknown): boolean {
  const { outer, message } = unwrap(value);
  return (
    message?.[FAILED_RUN_MESSAGE_FLAG] === true ||
    outer?.[FAILED_RUN_MESSAGE_FLAG] === true ||
    nativeFailure(message)
  );
}

/** Only the native public diagnostic is eligible for display, never its raw report. */
export function readFailedRunMessageText(value: unknown): string {
  const { outer, message } = unwrap(value);
  const content = message?.content ?? outer?.content;
  const details = nativeFailure(message) ? asRecord(message?.details) : null;
  const diagnostic =
    details?.errorKind === NATIVE_STATE_CONTENTION_ERROR_KIND ? details.diagnostic : undefined;
  if (typeof content === 'string') return appendErrorDisplayDetail(content.trim(), diagnostic);
  if (Array.isArray(content)) {
    const text = content
      .map(block => asRecord(block)?.text)
      .filter(item => typeof item === 'string' && item.trim())
      .join('\n')
      .trim();
    if (text) return appendErrorDisplayDetail(text, diagnostic);
  }
  for (const error of [message?.errorMessage, outer?.errorMessage]) {
    if (typeof error === 'string' && error.trim())
      return appendErrorDisplayDetail(error.trim(), diagnostic);
  }
  return appendErrorDisplayDetail('', diagnostic);
}

/** Read the public diagnostic attached to a native assistant error. */
export function readAssistantFailureDetail(value: unknown): string {
  const { message } = unwrap(value);
  const modelFailure =
    message?.role === 'assistant' ||
    (message?.role === 'system' && message[FAILED_RUN_MESSAGE_FLAG] === true);
  if (!(
    message &&
    modelFailure &&
    (message.stopReason ?? message.stop_reason) === 'error' &&
    typeof message.errorMessage === 'string' &&
    !isInternalManagedSubagentHandoffError(message.errorMessage)
  ))
    return '';
  return appendErrorDisplayDetail('', message.errorMessage);
}

/** Apply the provider-specific leading summary to a persisted assistant error. */
export function projectProviderFailureSummary(message: unknown): unknown {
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
  const replacement = projectProviderFailureText(text);
  if (replacement === text) return message;
  const projected = {
    ...record,
    content: blocks ? blocks.map((entry, index) => index === firstText ? { ...block, text: replacement } : entry) : replacement,
  };
  return record === outer ? projected : { ...outer, message: projected };
}

/** The native projection separates its leading failure copy from retained partial text. */
export function projectProviderFailureText(text: string): string {
  const boundary = /\r?\n\r?\n/u.exec(text)?.index ?? text.length;
  const summary = text.slice(0, boundary);
  const display = readErrorDisplayMessage(summary);
  return display && display !== summary ? display + text.slice(boundary) : text;
}
