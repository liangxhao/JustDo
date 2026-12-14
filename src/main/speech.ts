import { resolve } from 'node:path';
import { safeStorage, type WebContents } from 'electron';

import { Channel } from '../protocol.js';
import { withJsonFile } from './replace-file.js';
import { speechTextLimit, type SpeechKind } from '../speech.js';
import { speechEndpointPath } from '../speech-url.js';
import {
  editSpeechCatalog, readSpeechCatalog, resolveSpeechService, speechCatalogView,
  speechRouteChanged, type SpeechService,
} from './speech-catalog.js';

async function request(service: SpeechService, controller: AbortController, data: unknown, kind: SpeechKind, fetcher: typeof fetch) {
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
    if (service.language) body.append('language', service.language);
  } else {
    if (typeof data !== 'string' || !data.trim() || data.length > speechTextLimit) throw new Error('Invalid text');
    body = JSON.stringify({ input: data, model: service.model, voice: service.voice, response_format: 'mp3' });
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetcher(service.baseURL + speechEndpointPath[kind],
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
  let catalog: ReturnType<typeof readSpeechCatalog> | undefined;
  try { catalog = readSpeechCatalog(file); }
  catch { /* Keep an unreadable file intact and surface the error in settings. */ }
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
  listen(Channel.SpeechCatalog, raw => withJsonFile(file, async save => {
    if (!catalog) {
      try { catalog = readSpeechCatalog(file); }
      catch { throw new Error('Speech configuration could not be read'); }
    }
    if (raw !== undefined) {
      const previous = catalog;
      const next = editSpeechCatalog(previous, raw);
      await save(next);
      catalog = next;
      for (const kind of ['input', 'output'] as const) {
        if (speechRouteChanged(previous, next, kind)) cancel(kind);
      }
    }
    return speechCatalogView(catalog);
  }));
  listen(Channel.Microphone, scope => {
    if (scope !== undefined && scope !== 'diagnostic') throw new Error('Invalid microphone scope');
    if (scope !== 'diagnostic' && (!catalog || !resolveSpeechService(catalog, 'input'))) throw new Error('Speech input disabled');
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
    const service = catalog && resolveSpeechService(catalog, kind);
    if (!service || jobs.has(kind)) throw new Error('Speech not ready');
    const controller = new AbortController();
    jobs.set(kind, controller);
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const result = await request(service, controller, payload, kind, fetcher);
      if (jobs.get(kind) !== controller) return;
      controller.signal.throwIfAborted();
      return result;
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
