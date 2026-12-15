import type { SpeechKind } from './speech.js';

export const speechEndpointPath = { input: '/audio/transcriptions', output: '/audio/speech' } as const;

export function normalizeSpeechBaseURL(kind: SpeechKind, value: unknown) {
  if (typeof value !== 'string' || value.length > 4096 || /\p{Cc}/u.test(value)) return;
  const url = URL.parse(value.trim());
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || /[?#]/.test(url.href)) return;
  let path = url.pathname.replace(/\/+$/, '');
  const suffix = speechEndpointPath[kind];
  while (path.toLowerCase().endsWith(suffix)) path = path.slice(0, -suffix.length).replace(/\/+$/, '');
  url.pathname = path;
  return url.href.replace(/\/+$/, '');
}
