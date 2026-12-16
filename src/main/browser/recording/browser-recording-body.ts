import { type RecordingBody, recordingNetworkBodyLimit as bodyLimit } from '../../../shared/browser/recording-network.js';
import { isSensitiveRecordingField, sanitizeRecordingLocation, sanitizeRecordingText } from '../../../shared/browser/recording-privacy.js';

type JsonObject = Record<string, unknown>;
export type RecordingBodyFormat = Extract<RecordingBody, { state: 'saved' }>['format'];

export const recordingNetworkBuffers = {
  maxPostDataSize: bodyLimit, maxResourceBufferSize: bodyLimit, maxTotalBufferSize: 4 * 1024 * 1024,
};

const decoder = new TextDecoder('utf-8', { fatal: true });
const redacted = '[redacted]';
const protectedFields = /^(?:pass|code|state|header|headers|cookie|setcookie|csrf|csrftoken|xsrf|xsrftoken|jwt|session|signedurl|privatekey|idtoken|assertion|securityanswer)$/i;

function protectedField(value: string) {
  return value.split(/[.[\]]/u).some(name => isSensitiveRecordingField(name) ||
    protectedFields.test(name.replace(/[\s_-]/gu, '')));
}

function cleanString(value: string): string {
  const url = URL.parse(value);
  if (url?.protocol === 'http:' || url?.protocol === 'https:') {
    const clean = !!url.username || !!url.password ? '' : sanitizeRecordingLocation(value);
    if (!clean) return redacted;
    return clean.split(/[?#]/u, 1)[0];
  }
  return sanitizeRecordingText(value, bodyLimit);
}

const json = JSON as typeof JSON & {
  parse(text: string, reviver: (key: string, value: unknown, context?: { source?: string }) => unknown): unknown;
  rawJSON?(text: string): unknown;
};

function cleanJson(text: string): string {
  let fields = 0;
  const value: unknown = json.parse(text, (key: string, field: unknown, context?: { source?: string }) => {
    if (++fields > 4096 || cleanString(key) !== key) throw new Error('Unsupported recording body');
    if (protectedField(key)) return redacted;
    if (typeof field === 'string') return cleanString(field);
    if (typeof field === 'number') {
      if (context?.source && json.rawJSON) return json.rawJSON(context.source);
      if (!Number.isFinite(field) || (Number.isInteger(field) && !Number.isSafeInteger(field)))
        throw new Error('Lossless recording body parsing is unavailable');
    }
    return field;
  });
  if (!value || typeof value !== 'object') throw new Error('Recording body requires a structured object or array');
  return JSON.stringify(value, null, 2);
}

function cleanForm(text: string) {
  return text.split('&').map(field => {
    const equals = field.indexOf('=');
    if (equals < 1) throw new Error('Malformed recording form field');
    const raw = field.slice(0, equals);
    const key = decodeURIComponent(raw.replace(/\+/gu, ' '));
    const value = decodeURIComponent(field.slice(equals + 1).replace(/\+/gu, ' '));
    if (cleanString(key) !== key) throw new Error('Unsupported recording form field');
    const clean = protectedField(key) ? redacted : cleanString(value);
    return clean === value ? field : raw + '=' + encodeURIComponent(clean);
  }).join('&');
}

export function recordingBodyFormat(contentType: unknown): RecordingBodyFormat | undefined {
  if (typeof contentType !== 'string') return;
  const type = contentType.split(';', 1)[0].trim().toLowerCase();
  if (type === 'application/json' || /^application\/[\w.+-]+\+json$/u.test(type)) return 'json';
  if (type === 'application/x-www-form-urlencoded') return 'form';
}

export function recordingBodyHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return;
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
  return typeof entry === 'string' ? entry : undefined;
}

export function sanitizeRecordingBody(text: string, format: RecordingBodyFormat): RecordingBody {
  if (text.length > bodyLimit || Buffer.byteLength(text, 'utf8') > bodyLimit) return { state: 'too-large' };
  if (!text.trim()) return { state: 'empty' };
  try {
    const clean = format === 'json' ? cleanJson(text) : cleanForm(text);
    return Buffer.byteLength(clean, 'utf8') > bodyLimit ? { state: 'too-large' } : { state: 'saved', format, text: clean };
  } catch { return { state: 'unavailable' }; }
}

function bodyEntry(value: unknown): Buffer | undefined {
  if (typeof value !== 'string' || value.length > Math.ceil(bodyLimit / 3) * 4 ||
      value.length % 4 !== 0 || !/^[a-z\d+/]*={0,2}$/iu.test(value)) return;
  return Buffer.from(value, 'base64');
}

export function recordingRequestBody(request: JsonObject): RecordingBody {
  const entries: unknown[] = Array.isArray(request.postDataEntries) ? request.postDataEntries : [];
  if (typeof request.postData !== 'string' && !entries.length && request.hasPostData !== true) return { state: 'empty' };
  const format = recordingBodyFormat(recordingBodyHeader(request.headers, 'content-type'));
  if (!format) return { state: 'unsupported' };
  const contentLength = recordingBodyHeader(request.headers, 'content-length');
  if (contentLength && Number(contentLength) > bodyLimit) return { state: 'too-large' };
  if (typeof request.postData === 'string') {
    if (contentLength && Number(contentLength) > Buffer.byteLength(request.postData, 'utf8')) return { state: 'unavailable' };
    return sanitizeRecordingBody(request.postData, format);
  }
  if (!entries.length || entries.length > 128) return { state: 'unavailable' };
  const chunks: Buffer[] = [];
  let size = 0;
  for (const entry of entries) {
    const bytes = (entry as { bytes?: unknown } | null)?.bytes;
    if (typeof bytes === 'string' && bytes.length > Math.ceil(bodyLimit / 3) * 4) return { state: 'too-large' };
    const decoded = bodyEntry(bytes);
    if (!decoded) return { state: 'unavailable' };
    size += decoded.length;
    if (size > bodyLimit) return { state: 'too-large' };
    chunks.push(decoded);
  }
  if (contentLength && Number(contentLength) > size) return { state: 'unavailable' };
  try { return sanitizeRecordingBody(decoder.decode(Buffer.concat(chunks, size)), format); }
  catch { return { state: 'unavailable' }; }
}

export function recordingResponseBody(result: unknown, format: RecordingBodyFormat): RecordingBody {
  const { body, base64Encoded } = (result ?? {}) as { body?: unknown; base64Encoded?: unknown };
  if (typeof body !== 'string') return { state: 'unavailable' };
  if (!base64Encoded) return sanitizeRecordingBody(body, format);
  if (body.length > Math.ceil(bodyLimit / 3) * 4) return { state: 'too-large' };
  const decoded = bodyEntry(body);
  if (!decoded) return { state: 'unavailable' };
  try { return sanitizeRecordingBody(decoder.decode(decoded), format); }
  catch { return { state: 'unavailable' }; }
}
