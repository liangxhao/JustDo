import type {
  RecordingFileBody,
  RecordingFileBodyFormat,
} from '../../../shared/browser/browserRecordingFiles';
import {
  isRecordingCredentialName,
  isRecordingCredentialValue,
  sanitizeRecordingNetworkAddress,
} from '../../../shared/browser/browserRecordingNetwork';

export const RECORDING_BODY_MAX_BYTES = 64 * 1024;
export const RECORDING_BODY_TOTAL_BYTES = 16 * 1024 * 1024;
export const RECORDING_BODY_READS = 4;
export const RECORDING_NETWORK_BUFFER_OPTIONS = {
  maxPostDataSize: RECORDING_BODY_MAX_BYTES,
  maxResourceBufferSize: RECORDING_BODY_MAX_BYTES,
  maxTotalBufferSize: 4 * 1024 * 1024,
} as const;

type JsonObject = Record<string, unknown>;
const decoder = new TextDecoder('utf-8', { fatal: true });
const protectedValue = '[redacted]';
const bodyCredentialKeys = new Set([
  'cookie', 'setcookie', 'jwt', 'otp', 'onetimepassword', 'privatekey', 'passwordconfirmation',
  'oldpassword', 'newpassword', 'currentpassword', 'idtoken',
]);

function bodyCredentialKey(key: string, authentication: boolean): boolean {
  const leaf = key.split(/[.\[\]]/).filter(Boolean).at(-1)?.trim() ?? key;
  const compact = leaf.replace(/[\s_-]/g, '').toLowerCase();
  return isRecordingCredentialName(leaf) || bodyCredentialKeys.has(compact) ||
    (authentication && (compact === 'code' || compact === 'state' || compact === 'sessionid'));
}

function bodyString(value: string): string {
  if (isRecordingCredentialValue(value)) return protectedValue;
  if (!/^https?:\/\//i.test(value)) return value;
  if (sanitizeRecordingNetworkAddress(value)?.urlRedacted) return protectedValue;
  return value;
}

function isAuthenticationPath(url: string): boolean {
  try {
    return /(?:^|\/)(?:oauth2?|oidc|saml|login|signin|authorize|token)(?:\/|$)/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export function recordingBodyFormat(mimeType: unknown): RecordingFileBodyFormat | undefined {
  if (typeof mimeType !== 'string') return;
  const mediaType = mimeType.split(';', 1)[0].trim().toLowerCase();
  if (mediaType === 'application/json' || /^application\/[\w.+-]+\+json$/.test(mediaType)) return 'json';
  if (mediaType === 'application/x-www-form-urlencoded') return 'form';
}

export function recordingBodyContentType(headers: unknown): string | undefined {
  if (!headers || typeof headers !== 'object') return;
  const value = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
  return typeof value === 'string' ? value : undefined;
}

function formText(text: string, authentication: boolean): string {
  return text.split('&').map(field => {
    const equals = field.indexOf('=');
    if (equals === -1) return field;
    const key = decodeURIComponent(field.slice(0, equals).replace(/\+/g, ' '));
    const value = decodeURIComponent(field.slice(equals + 1).replace(/\+/g, ' '));
    return bodyCredentialKey(key, authentication) || bodyString(value) !== value
      ? `${field.slice(0, equals + 1)}${encodeURIComponent(protectedValue)}`
      : field;
  }).join('&');
}

const json = JSON as typeof JSON & {
  parse(text: string, reviver: (key: string, value: unknown, context?: { source?: string }) => unknown): unknown;
  rawJSON?(value: string): unknown;
};

function jsonText(text: string, authentication: boolean): string {
  const parsed = json.parse(text, (key: string, value: unknown, context?: { source?: string }) => {
    if (bodyCredentialKey(key, authentication)) return protectedValue;
    if (typeof value === 'string') return bodyString(value);
    if (typeof value === 'number') {
      if (context?.source && json.rawJSON) return json.rawJSON(context.source);
      if (!Number.isSafeInteger(value)) throw new RangeError('Lossless JSON number parsing unavailable');
    }
    return value;
  });
  return JSON.stringify(parsed, null, 2);
}

export function sanitizeRecordingBody(
  text: string,
  format: RecordingFileBodyFormat,
  url: string,
): RecordingFileBody {
  if (!text.trim()) return { state: 'empty' };
  if (Buffer.byteLength(text) > RECORDING_BODY_MAX_BYTES) return { state: 'too-large' };
  try {
    const authentication = isAuthenticationPath(url);
    const clean = format === 'form' ? formText(text, authentication) : jsonText(text, authentication);
    return Buffer.byteLength(clean) > RECORDING_BODY_MAX_BYTES
      ? { state: 'too-large' }
      : { state: 'saved', format, text: clean };
  } catch {
    return { state: 'unavailable' };
  }
}

function decodeBase64(data: string): Buffer | undefined {
  if (!/^[a-z\d+/]*={0,2}$/i.test(data) || data.length % 4 === 1) return;
  return Buffer.from(data, 'base64');
}

export function recordingRequestBody(request: JsonObject, url: string): RecordingFileBody {
  const entries = Array.isArray(request.postDataEntries) ? request.postDataEntries as unknown[] : [];
  if (typeof request.postData !== 'string' && !entries.length && request.hasPostData !== true)
    return { state: 'empty' };
  const format = recordingBodyFormat(recordingBodyContentType(request.headers));
  if (!format) return { state: 'unsupported' };
  if (typeof request.postData === 'string') return sanitizeRecordingBody(request.postData, format, url);
  if (!entries.length) return { state: 'unavailable' };
  const parts: Buffer[] = [];
  let size = 0;
  for (const entry of entries) {
    const base64 = (entry as { bytes?: unknown } | null)?.bytes;
    if (typeof base64 !== 'string') return { state: 'unavailable' };
    if (base64.length > Math.ceil(RECORDING_BODY_MAX_BYTES / 3) * 4) return { state: 'too-large' };
    const bytes = decodeBase64(base64);
    if (!bytes) return { state: 'unavailable' };
    size += bytes.length;
    if (size > RECORDING_BODY_MAX_BYTES) return { state: 'too-large' };
    parts.push(bytes);
  }
  try {
    return sanitizeRecordingBody(decoder.decode(Buffer.concat(parts, size)), format, url);
  } catch {
    return { state: 'unavailable' };
  }
}

export function recordingResponseBody(
  result: unknown,
  format: RecordingFileBodyFormat,
  url: string,
): RecordingFileBody {
  const { body, base64Encoded } = (result ?? {}) as { body?: unknown; base64Encoded?: unknown };
  if (typeof body !== 'string') return { state: 'unavailable' };
  if (!base64Encoded) return sanitizeRecordingBody(body, format, url);
  if (body.length > Math.ceil(RECORDING_BODY_MAX_BYTES / 3) * 4) return { state: 'too-large' };
  const bytes = decodeBase64(body);
  if (!bytes) return { state: 'unavailable' };
  try {
    return sanitizeRecordingBody(decoder.decode(bytes), format, url);
  } catch {
    return { state: 'unavailable' };
  }
}
