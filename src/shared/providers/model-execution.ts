export const modelExecutionLimits = {
  contextWindow: { min: 1024, max: 10_000_000 },
  maxOutputTokens: { min: 1, max: 1_000_000 },
} as const;

export type ModelRequestBody = Record<string, unknown>;

export interface ModelExecution {
  contextWindow?: number;
  maxOutputTokens?: number;
  imageInput?: boolean;
  requestBody?: ModelRequestBody;
}

const protectedBodyFields = new Set(['model', 'messages', 'stream', 'tools', 'tool_choice', 'functions', 'function_call']);
const invalidJsonKeys = new Set(['__proto__', 'prototype', 'constructor', '$include']);
const maxRequestBodyLength = 8192;

function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

type ParsedModelBody = { ok: true; value?: ModelRequestBody } | { ok: false; field?: string };

function validateModelRequestBody(value: unknown): ParsedModelBody {
  if (!record(value)) return { ok: false };
  const protectedField = Object.keys(value).find(key => protectedBodyFields.has(key));
  if (protectedField !== undefined) return { ok: false, field: protectedField };
  let invalidKey: string | undefined;
  try {
    const json = JSON.stringify(value, (key, entry) => {
      if (invalidJsonKeys.has(key)) { invalidKey = key; throw new TypeError(); }
      if (typeof entry === 'number' && !Number.isFinite(entry)) throw new TypeError();
      return entry;
    });
    if (json.length <= maxRequestBodyLength) return { ok: true, value: json === '{}' ? undefined : JSON.parse(json) };
  } catch {
    return { ok: false, field: invalidKey };
  }
  return { ok: false };
}

export function parseModelRequestBody(text: string): ParsedModelBody {
  if (!text.trim()) return { ok: true };
  try { return validateModelRequestBody(JSON.parse(text)); }
  catch { return { ok: false }; }
}

export function applyModelRequestOptions(body: Record<string, unknown>, options: ModelExecution,
  preserveOutputLimit = options.maxOutputTokens !== undefined): Record<string, unknown> {
  const updated = { ...body };
  for (const [key, value] of Object.entries(options.requestBody ?? {})) {
    if (key === 'max_tokens' || key === 'max_completion_tokens') {
      if (preserveOutputLimit) continue;
      delete updated[key === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens'];
    }
    updated[key] = value;
  }
  return updated;
}

function optionalInteger(value: unknown, { min, max }: { min: number; max: number }) {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new Error('Invalid model token limit');
  return value;
}

export function parseModelExecution(value: unknown): ModelExecution | undefined {
  if (value === undefined) return;
  if (!record(value)) throw new Error('Invalid model execution settings');
  const contextWindow = optionalInteger(value.contextWindow, modelExecutionLimits.contextWindow);
  const maxOutputTokens = optionalInteger(value.maxOutputTokens, modelExecutionLimits.maxOutputTokens);
  const { imageInput } = value;
  const body = value.requestBody === undefined ? { ok: true, value: undefined } : validateModelRequestBody(value.requestBody);
  if (!body.ok || (imageInput !== undefined && typeof imageInput !== 'boolean') ||
      (contextWindow !== undefined && maxOutputTokens !== undefined && maxOutputTokens >= contextWindow))
    throw new Error('Invalid model execution settings');
  return projectModelExecution({ contextWindow, maxOutputTokens, imageInput, requestBody: body.value });
}

export function projectModelExecution(value?: ModelExecution): ModelExecution | undefined {
  const { contextWindow, maxOutputTokens, imageInput, requestBody } = value ?? {};
  const execution: ModelExecution = {
    ...(contextWindow !== undefined && { contextWindow }),
    ...(maxOutputTokens !== undefined && { maxOutputTokens }),
    ...(imageInput !== undefined && { imageInput }),
    ...(requestBody !== undefined && { requestBody }),
  };
  return Object.keys(execution).length ? execution : undefined;
}
