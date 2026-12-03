import { OPENCLAW_NESTED_TOOL_CUSTOM_TYPE } from '@shared/openclaw/constants';
import { toolResultHasErrorFields } from '@shared/openclaw/messageDomain';

import { isToolErrorOutput } from '@/libs/openclaw-chat/pipeline/tool-cards';

export function asToolRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function unwrapToolMessage(value: unknown): Record<string, unknown> | null {
  const record = asToolRecord(value);
  if (!record) return null;
  return asToolRecord(record.message) ?? record;
}

export function isNativeToolResultMessage(value: unknown): boolean {
  const message = unwrapToolMessage(value);
  if (!message) return false;
  const role = typeof message.role === 'string' ? message.role.toLowerCase() : '';
  return ['tool', 'toolresult', 'tool_result', 'function'].includes(role) || (
    role === 'custom' && message.customType === OPENCLAW_NESTED_TOOL_CUSTOM_TYPE &&
    message.display === true && message.excludeFromContext === true && Array.isArray(message.content) &&
    message.content.some(block => isToolResultType(asToolRecord(block)?.type))
  );
}

function metadataOf(value: Record<string, unknown>): Record<string, unknown> | null {
  return asToolRecord(value.metadata);
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function coerceToolInput(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function hasMeaningfulToolInput(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0 && value.trim() !== '{}';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

export function readToolCallId(
  value: Record<string, unknown>,
  fallback: string | null = null,
): string | null {
  const metadata = metadataOf(value);
  return (
    firstString(
      value.toolCallId,
      value.tool_call_id,
      value.toolUseId,
      value.tool_use_id,
      value.callId,
      value.id,
      metadata?.toolCallId,
      metadata?.tool_call_id,
      metadata?.toolUseId,
      metadata?.tool_use_id,
    ) ?? fallback
  );
}

export function readToolName(value: Record<string, unknown>, fallback = 'tool'): string {
  const metadata = metadataOf(value);
  return (
    firstString(
      value.name,
      value.toolName,
      value.tool_name,
      metadata?.toolName,
      metadata?.tool_name,
    ) ?? fallback
  );
}

export function readToolInput(value: Record<string, unknown>): unknown {
  const metadata = metadataOf(value);
  for (const candidate of [
    value.toolInput,
    value.tool_input,
    value.arguments,
    value.args,
    value.input,
    metadata?.toolInput,
    metadata?.tool_input,
    metadata?.arguments,
    metadata?.args,
    metadata?.input,
  ]) {
    const coerced = coerceToolInput(candidate);
    if (hasMeaningfulToolInput(coerced)) return coerced;
  }
  return coerceToolInput(value.partialArgs ?? metadata?.partialArgs);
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

function toolOutputValue(value: Record<string, unknown>): unknown {
  const metadata = metadataOf(value);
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
  const output = toolOutputValue(value);
  const projected = exec ? projectExecToolOutput(output, value.details) : undefined;
  return projected ?? (output === undefined ? null : readableOutput(output));
}

export function isExecToolCall(name: string, input: unknown): boolean {
  const normalized = name.toLowerCase();
  return normalized === 'exec' || normalized === 'bash' || (
    normalized === 'tool_call' && asToolRecord(input)?.id === 'openclaw:core:exec'
  );
}

/** Read native command text while the result still has separate content and details fields. */
export function projectExecToolOutput(output: unknown, messageDetails: unknown): string | undefined {
  const result = asToolRecord(output);
  const details = asToolRecord(result ? result.details : messageDetails);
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
  const raw = toolOutputValue(value);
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
  const status = firstString(value.status)?.toLowerCase() ?? '';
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

export function isToolCallType(value: unknown): boolean {
  const type = typeof value === 'string' ? value.toLowerCase() : '';
  return type === 'toolcall' || type === 'tool_call' || type === 'tooluse' || type === 'tool_use';
}

export function isToolCallRecord(value: Record<string, unknown>): boolean {
  return (
    isToolCallType(value.type) ||
    (typeof value.name === 'string' &&
      (value.arguments !== undefined ||
        value.args !== undefined ||
        value.input !== undefined ||
        value.partialArgs !== undefined))
  );
}

export function isToolResultType(value: unknown): boolean {
  const type = typeof value === 'string' ? value.toLowerCase() : '';
  return type === 'toolresult' || type === 'tool_result';
}

export function attachedToolMessages(value: Record<string, unknown>): unknown[] {
  return Array.isArray(value.__justdoAttachedToolMessages)
    ? value.__justdoAttachedToolMessages
    : [];
}
