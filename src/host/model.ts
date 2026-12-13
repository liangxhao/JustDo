import type { Context } from '@deepseek-ai/cordis';
import type { LlmFailure } from '@deepseek-ai/dsh-llm';
import * as PiAI from '@deepseek-ai/dsh-llm-pi-ai';

import type { SessionView } from '../protocol.js';

export const COMPLETIONS_PROVIDER = 'desktop-internal';

const THINK_END = '</think>';

// A few compatible servers stream a short answer twice with an extra closing
// line between copies. Only interpret this immediately after a reasoning header.
function answerRange(text: string, offset: number, streaming: boolean) {
  let body = text.slice(offset);
  while (body.trimStart().startsWith(THINK_END)) body = body.trimStart().slice(THINK_END.length);
  const from = text.length - body.length;
  const answer = body.trimStart();
  if (streaming && THINK_END.startsWith(answer)) return { role: 'assistant' as const, from, to: from };

  const line = answer.indexOf('\n');
  if (line > 0) {
    const first = answer.slice(0, line).trim();
    const rest = answer.slice(line + 1).trimStart();
    const suffix = rest.slice(THINK_END.length);
    const marker = rest.startsWith(THINK_END) && /^(?:[ \t]*\r?\n|$)/.test(suffix);
    const repeats = marker && (suffix.trim() === first || (streaming && first.startsWith(suffix.trim())));
    if (!/[<>~\x60]/.test(first) && (repeats || (streaming && rest && THINK_END.startsWith(rest)))) {
      return { role: 'assistant' as const, from, to: text.length - answer.length + line };
    }
  }
  return { role: 'assistant' as const, from, to: text.length };
}

// Qwen may put public reasoning in a leading tag instead of a separate
// Completions reasoning field. Markup inside the answer stays literal.
export function responseRanges(text: string, streaming: boolean, afterReasoning: boolean) {
  const start = text.trimStart();
  const opening = '<think>';
  const closing = THINK_END;
  if (streaming && opening.startsWith(start) && start.length < opening.length) return [];
  if (!start.startsWith(opening)) return afterReasoning
    ? [answerRange(text, 0, streaming)] : [{ role: 'assistant' as const, from: 0, to: text.length }];
  const from = text.length - start.length + opening.length;
  const end = text.indexOf(closing, from);
  if (end >= 0) return [
    { role: 'thinking' as const, from, to: end, closed: true },
    answerRange(text, end + closing.length, streaming),
  ];
  const suffix = text.lastIndexOf('<');
  const to = suffix >= from && closing.startsWith(text.slice(suffix)) ? suffix : text.length;
  return [{ role: 'thinking' as const, from, to, closed: false }];
}

// Provider messages and response bodies can include credentials or prompts.
export function modelFailure({ code, status }: LlmFailure): SessionView['failure'] {
  if (code === 'AUTH' || status === 401 || status === 403) return 'auth';
  if (['QUOTA', 'RATE_LIMIT', 'CONTEXT_WINDOW_EXCEEDED'].includes(code) || status === 429) return 'limit';
  if (['TIMEOUT', 'TRANSPORT', 'SERVER', 'STREAM_CLOSED'].includes(code)) return 'connection';
  if (['INVALID_REQUEST', 'UNKNOWN_MODEL', 'MODEL_UNSUPPORTED'].includes(code) || status === 404) return 'model';
  return 'unknown';
}

function customHeaders(url: URL) {
  const raw = process.env.HARNESS_MODEL_HEADERS;
  delete process.env.HARNESS_MODEL_HEADERS;
  if (!raw) return;
  let headers: Record<string, string>;
  try { headers = JSON.parse(raw); } catch { throw new Error('Invalid model headers'); }

  // Pi's adapter uses global fetch. Preserve the installed proxy dispatcher and
  // forbid redirects on this route so custom credentials stay at this endpoint.
  const completionURL = new URL(url.href.replace(/\/+$/, '') + '/chat/completions').href;
  const dispatch = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    const destination = typeof input === 'string' || input instanceof URL ? new URL(input).href : input.url;
    return dispatch(input, destination === completionURL ? { ...options, redirect: 'error' } : options);
  };
  return headers;
}

export async function installModel(ctx: Context, options: import('../model-probe.js').ExecutionOptions) {
  const { HARNESS_BASE_URL: base, HARNESS_API_KEY: key, HARNESS_MODEL: modelId } = process.env;
  const model = modelId?.trim();
  const url = base && URL.parse(base);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || !key?.trim() || !model) {
    throw new Error('Set HARNESS_BASE_URL, HARNESS_API_KEY and HARNESS_MODEL to configure an internal model.');
  }
  const provider = COMPLETIONS_PROVIDER;
  await ctx.plugin(PiAI, {
    providers: {
      [provider]: {
        api: 'openai-completions',
        apiKeyEnv: 'HARNESS_API_KEY',
        baseURL: url.href,
        headers: customHeaders(url),
        models: [{ id: model, input: ['text', 'image'], contextWindow: options.contextWindow }],
        timeoutMs: options.timeoutSeconds && options.timeoutSeconds * 1000,
        retryPolicy: { mode: 'normal', maxRetries: 0 },
      },
    },
  });
  await ctx.llm.resolveModelInfo(provider, model);
  return { provider, model };
}
