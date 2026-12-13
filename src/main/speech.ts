import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { safeStorage, type WebContents } from 'electron';

import { Channel } from '../protocol.js';
import { withJsonFile } from './replace-file.js';
import { speechTextLimit, type SpeechEndpoint, type SpeechKind, type SpeechUpdate, type SpeechSettings } from '../speech.js';

type Stored = SpeechEndpoint & { encrypted?: string };
type Services = Partial<Record<SpeechKind, Stored>>;

function field(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /\p{Cc}/u.test(value))
    throw new Error('Invalid speech field');
  return value.trim();
}

function validate(kind: SpeechKind, value: SpeechEndpoint): SpeechEndpoint {
  const url = typeof value?.baseURL === 'string' && URL.parse(value.baseURL);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      /[?#]/.test(url.href)) throw new Error('Invalid speech URL');
  return { baseURL: url.href.replace(/\/+$/, ''), model: field(value.model),
    voice: kind === 'output' ? field(value.voice) : undefined };
}

function updateServices(previous: Services, update: SpeechUpdate): Services {
  const next = { ...previous };
  if (!update || typeof update !== 'object' || Array.isArray(update)) throw new Error('Invalid speech settings');
  for (const kind of ['input', 'output'] as const) {
    const value = update[kind];
    if (value === undefined) continue;
    if (value === null) { delete next[kind]; continue; }
    const endpoint = validate(kind, value);
    const prior = previous[kind];
    let encrypted = prior?.baseURL === endpoint.baseURL ? prior.encrypted : undefined;
    if (value.apiKey !== undefined) {
      if (typeof value.apiKey !== 'string' || /[^\x20-\x7e]/.test(value.apiKey) || value.apiKey.length > 4096)
        throw new Error('Invalid speech credential');
      const key = value.apiKey.trim();
      if (key && (!safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')))
        throw new Error('Secure storage unavailable');
      encrypted = key ? safeStorage.encryptString(key).toString('base64') : undefined;
    }
    next[kind] = { ...endpoint, encrypted };
  }
  return next;
}

async function request(service: Stored, controller: AbortController, data: unknown, kind: SpeechKind, fetcher: typeof fetch) {
  const headers = new Headers();
  if (service.encrypted)
    headers.set('Authorization', 'Bearer ' + safeStorage.decryptString(Buffer.from(service.encrypted, 'base64')));
  let body: FormData | string;
  const input = kind === 'input';
  if (input) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 46 || data.byteLength > 4 * 1024 * 1024 ||
      Buffer.from(data, 0, 4).toString() !== 'RIFF' || Buffer.from(data, 8, 4).toString() !== 'WAVE')
      throw new Error('Invalid recording');
    body = new FormData();
    body.append('file', new Blob([data], { type: 'audio/wav' }), 'recording.wav');
    body.append('model', service.model);
  } else {
    if (typeof data !== 'string' || !data.trim() || data.length > speechTextLimit) throw new Error('Invalid text');
    body = JSON.stringify({ input: data, model: service.model, voice: service.voice, response_format: 'mp3' });
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetcher(service.baseURL + (input ? '/audio/transcriptions' : '/audio/speech'),
    { method: 'POST', headers, body, redirect: 'error', signal: controller.signal });
  if (!response.ok || !response.body) throw new Error('Speech service unavailable');
  const mime = response.headers.get('content-type') ?? '';
  if (!input && !/^(audio\/|application\/octet-stream\b)/i.test(mime)) throw new Error('No audio');
  const reader = response.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > (input ? 256 * 1024 : 16 * 1024 * 1024)) throw new Error('Oversized speech result');
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);
  if (!input && size) return bytes;
  const text = input && JSON.parse(bytes.toString('utf8')).text;
  if (typeof text !== 'string' || !text.trim() || text.length > 32000) throw new Error('Invalid transcript');
  return text.trim();
}

export function connectSpeech(contents: WebContents, page: string, directory: string,
  listen: (channel: string, handler: (input: unknown) => unknown) => void, fetcher: typeof fetch = fetch) {
  const file = resolve(directory, 'speech.json');
  let services: Services = {};
  if (existsSync(file)) {
    try {
      const saved: Services = JSON.parse(readFileSync(file, 'utf8'));
      for (const kind of ['input', 'output'] as const) {
        const item = saved[kind];
        if (item) services[kind] = { ...validate(kind, item), encrypted: item.encrypted };
      }
    } catch { services = {}; }
  }
  const jobs = new Map<SpeechKind, AbortController>();
  let grantUntil = 0;
  function cancel(kind: SpeechKind) {
    if (kind === 'input') grantUntil = 0;
    jobs.get(kind)?.abort();
    jobs.delete(kind);
  }
  const reset = () => { cancel('input'); cancel('output'); };
  contents.on('did-start-loading', reset);
  contents.on('render-process-gone', reset);
  contents.once('destroyed', reset);
  listen(Channel.SpeechSettings, raw => withJsonFile(file, async save => {
    if (raw !== undefined) {
      const next = updateServices(services, raw as SpeechUpdate);
      await save(next);
      reset();
      services = next;
    }
    const info: SpeechSettings = {};
    for (const kind of ['input', 'output'] as const) {
      const item = services[kind];
      if (item) info[kind] = { baseURL: item.baseURL, model: item.model, voice: item.voice, hasKey: !!item.encrypted };
    }
    return info;
  }));
  listen(Channel.Microphone, () => {
    if (!services.input) throw new Error('Speech input disabled');
    grantUntil = Date.now() + 5000;
  });
  contents.session.setPermissionCheckHandler((sender, permission, _origin, detail) =>
    permission === 'media' && sender === contents && detail.isMainFrame && detail.requestingUrl === page &&
      detail.mediaType === 'audio' && Date.now() < grantUntil);
  contents.session.setPermissionRequestHandler((sender, permission, respond, detail) => {
    const ok = permission === 'media' && sender === contents && detail.isMainFrame && detail.requestingUrl === page &&
      'mediaTypes' in detail && detail.mediaTypes?.length === 1 && detail.mediaTypes[0] === 'audio' && Date.now() < grantUntil;
    if (ok) grantUntil = 0;
    respond(ok);
  });
  async function run(kind: SpeechKind, payload: unknown) {
    const service = services[kind];
    if (!service || jobs.has(kind)) throw new Error('Speech not ready');
    const controller = new AbortController();
    jobs.set(kind, controller);
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      return await request(service, controller, payload, kind, fetcher);
    } catch {
      if (jobs.get(kind) !== controller) return;
      throw new Error('Speech request failed');
    } finally {
      clearTimeout(timer);
      controller.abort();
      if (jobs.get(kind) === controller) jobs.delete(kind);
    }
  }
  listen(Channel.Transcribe, data => run('input', data));
  listen(Channel.Synthesize, text => run('output', text));
  listen(Channel.SpeechStop, kind => {
    if (kind === 'input' || kind === 'output') cancel(kind);
  });
}
