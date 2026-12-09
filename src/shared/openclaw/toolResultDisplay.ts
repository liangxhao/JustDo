import { isNativeToolDispatcherName } from '../plugins/nativeIds';
import { toolResultHasErrorFields } from './messageDomain';

const EXEC_CATALOG_ID = 'openclaw:core:exec';

export function asToolRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readToolErrorFlag(value: Record<string, unknown>): boolean | undefined {
  const raw = value.isError ?? value.is_error;
  return typeof raw === 'boolean' ? raw : undefined;
}

const TOOL_NOT_FOUND_PATTERN = /^tool not found\.?$/i;
const MAX_ERROR_DETECT_CHARS = 20_000;
const TOOL_ERROR_STATUSES = new Set(['error', 'failed', 'timeout']);

function hasToolErrorStatus(value: unknown): boolean {
  return typeof value === 'string' && TOOL_ERROR_STATUSES.has(value.trim().toLowerCase());
}

export function isToolErrorOutput(outputText: string | undefined): boolean {
  if (!outputText) {
    return false;
  }
  const trimmed = outputText.trim();
  if (!trimmed) {
    return false;
  }
  if (TOOL_NOT_FOUND_PATTERN.test(trimmed)) {
    return true;
  }
  if (trimmed.length > MAX_ERROR_DETECT_CHARS) {
    return false;
  }
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }
  const obj = parsed as Record<string, unknown>;
  const explicitErrorFlag = readToolErrorFlag(obj);
  if (explicitErrorFlag !== undefined) {
    return explicitErrorFlag;
  }
  if ('error' in obj) {
    const value = obj.error;
    if (typeof value === 'string') {
      return value.trim().length > 0;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (value && typeof value === 'object') {
      return true;
    }
  }
  return hasToolErrorStatus(obj.status);
}

function readableOutput(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = value.flatMap(entry => {
      const record = asToolRecord(entry);
      if (!record) return typeof entry === 'string' ? [entry] : [];
      const text = typeof record.text === 'string' ? record.text : null;
      if (text !== null) return [text];
      if (record.content !== undefined) return [readableOutput(record.content)];
      return [];
    });
    if (parts.length > 0) return parts.join('\n');
  }
  if (value === undefined || value === null) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function readToolOutputValue(value: Record<string, unknown>): unknown {
  const metadata = asToolRecord(value.metadata);
  for (const candidate of [
    value.result,
    value.partialResult,
    value.output,
    value.content,
    value.text,
    value.toolResult,
    metadata?.toolResult,
  ]) {
    if (candidate !== undefined && candidate !== null) return candidate;
  }
}

export function readToolOutput(value: Record<string, unknown>, exec = false): string | null {
  const output = readToolOutputValue(value);
  const projected = exec ? projectExecToolOutput(output, value.details) : undefined;
  return projected ?? (output === undefined ? null : readableOutput(output));
}

export function isExecToolCall(name: string, input: unknown): boolean {
  const normalized = name.toLowerCase();
  return normalized === 'exec' || normalized === 'bash' || (
    isNativeToolDispatcherName(normalized) && asToolRecord(input)?.id === EXEC_CATALOG_ID
  );
}

/** Read native command text while the result still has separate content and details fields. */
export function projectExecToolOutput(output: unknown, messageDetails: unknown): string | undefined {
  const result = asToolRecord(output);
  const resultDetails = asToolRecord(result ? result.details : messageDetails);
  const tool = asToolRecord(resultDetails?.tool);
  const dispatched = tool?.id === EXEC_CATALOG_ID ? asToolRecord(resultDetails?.result) : null;
  const details = dispatched ? asToolRecord(dispatched.details) : resultDetails;
  const fallback = typeof details?.aggregated === 'string' ? details.aggregated
    : details?.status === 'running' && typeof details.tail === 'string' ? details.tail : undefined;
  // Plain messages already use the ordinary text reader unless details can supply missing text.
  if (!result && fallback === undefined) return undefined;
  const content = result ? result.content : output;
  const blocks = Array.isArray(content) ? content.flatMap(block => {
    if (!result && typeof block === 'string') return [block];
    const part = asToolRecord(block);
    return typeof part?.text === 'string' && (!result || part.type === 'text') ? [part.text] : [];
  }) : [];
  const text = typeof content === 'string' ? content : blocks.length ? blocks.join('\n') : undefined;
  if (text) return result ? text : undefined;
  return fallback ?? (result ? text : undefined);
}

export function readToolResult(value: Record<string, unknown>, exec: boolean) {
  const raw = readToolOutputValue(value);
  const projected = exec ? projectExecToolOutput(raw, value.details) : undefined;
  const record = asToolRecord(raw);
  const usesNativeOutcome = exec && Array.isArray(value.content) && raw === value.content &&
    (value.isError === false || value.is_error === false);
  const rawText = raw === undefined || (projected !== undefined && record && !toolResultHasErrorFields(record))
    ? null : readableOutput(raw);
  return { output: projected ?? rawText, error: readToolError(value, usesNativeOutcome ? null : rawText) };
}

export function readToolError(
  value: Record<string, unknown>,
  output: string | null = readToolOutput(value),
): { failed: boolean; message: string | null } {
  const explicitFlag = value.isError ?? value.is_error;
  const status = typeof value.status === 'string' ? value.status.trim().toLowerCase() : '';
  const rawError = value.error;
  const failed =
    explicitFlag === true ||
    rawError === true ||
    (typeof rawError === 'string' && rawError.trim().length > 0) ||
    (Boolean(rawError) && typeof rawError === 'object') ||
    status === 'error' ||
    status === 'failed' ||
    status === 'timeout' ||
    isToolErrorOutput(output ?? undefined);
  const message =
    rawError === undefined || rawError === null || rawError === false
      ? null
      : readableOutput(rawError);
  return { failed, message };
}
