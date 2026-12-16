import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context } from '@deepseek-ai/cordis';
import type { LlmFailure } from '@deepseek-ai/dsh-llm';
import * as PiAI from '@deepseek-ai/dsh-llm-pi-ai';

import type { SessionView } from '../../shared/protocol.js';
import type { OutboundHeaderRule } from '../../shared/network/outbound-headers.js';
import type { RuntimeSettings } from '../../shared/agents/runtime-settings.js';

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

function customHeaders(): Record<string, string> | undefined {
  const raw = process.env.HARNESS_MODEL_HEADERS;
  delete process.env.HARNESS_MODEL_HEADERS;
  if (!raw) return;
  try { return JSON.parse(raw); } catch { throw new Error('Invalid model headers'); }
}

function installRequestHeaders(ctx: Context, url: URL, rules: readonly OutboundHeaderRule[], hasCustomHeaders: boolean) {
  const completionURL = new URL(url.href.replace(/\/$/, '') + '/chat/completions').href;
  const outboundHeaders = rules.find(rule => rule.target === completionURL)?.headers ?? [];
  if (!hasCustomHeaders && !outboundHeaders.length) return;

  // Harness exposes a request-header event, but does not pass a custom fetch
  // to Pi. Scope redirect protection to the marked inference call and preserve
  // the installed proxy dispatcher for every request.
  const guarded = new AsyncLocalStorage<boolean>();
  const dispatch = globalThis.fetch;
  const fetchWithoutRedirect: typeof fetch = (input, options) => {
    if (!guarded.getStore()) return dispatch(input, options);
    const destination = typeof input === 'string' || input instanceof URL ? URL.parse(input)?.href : input.url;
    return dispatch(input, destination === completionURL ? { ...options, redirect: 'error' } : options);
  };
  globalThis.fetch = fetchWithoutRedirect;
  ctx.effect(() => () => {
    if (globalThis.fetch === fetchWithoutRedirect) globalThis.fetch = dispatch;
    guarded.disable();
  });
  ctx.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    const headers = next();
    if (request.provider === COMPLETIONS_PROVIDER && URL.parse(request.baseURL)?.href === url.href) {
      for (const { name, value } of outboundHeaders) if (!headers.has(name)) headers.set(name, value);
      guarded.enterWith(true);
    }
    return headers;
  });
}

export async function installModel(ctx: Context, options: import('../../shared/providers/model-probe.js').ExecutionOptions,
  runtime: RuntimeSettings, rules: readonly OutboundHeaderRule[]) {
  const { HARNESS_BASE_URL: base, HARNESS_API_KEY: key, HARNESS_MODEL: modelId } = process.env;
  const model = modelId?.trim();
  const url = base && URL.parse(base);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || !key?.trim() || !model) {
    throw new Error('Set HARNESS_BASE_URL, HARNESS_API_KEY and HARNESS_MODEL to configure an internal model.');
  }
  const subagentSelection = process.env.HARNESS_SUBAGENT_MODEL;
  delete process.env.HARNESS_SUBAGENT_MODEL;
  const subagent = subagentSelection
    ? JSON.parse(subagentSelection) as { model: string; contextWindow?: number; imageInput?: boolean } : undefined;
  const models: PiAI.PiAiModelProfile[] = [{
    id: model, input: options.imageInput === true ? ['text', 'image'] : ['text'], contextWindow: options.contextWindow,
  }];
  if (subagent) models.push({
    id: subagent.model, input: subagent.imageInput === true ? ['text', 'image'] : ['text'], contextWindow: subagent.contextWindow,
  });
  const provider = COMPLETIONS_PROVIDER;
  const headers = customHeaders();
  installRequestHeaders(ctx, url, rules, !!headers);
  await ctx.plugin(PiAI, {
    providers: {
      [provider]: {
        api: 'openai-completions',
        apiKeyEnv: 'HARNESS_API_KEY',
        baseURL: url.href,
        headers,
        models,
        timeoutMs: options.timeoutSeconds && options.timeoutSeconds * 1000,
        streamIdleTimeoutMs: runtime.streamIdleSeconds * 1000,
        retryPolicy: { mode: 'normal', maxRetries: 0 },
      },
    },
  });
  const info = await ctx.llm.resolveModelInfo(provider, model);
  return {
    agentOptions: { provider, model, maxTokens: runtime.maxOutputTokens ?? undefined },
    subagentOptions: subagent ? { provider, model: subagent.model } : undefined,
    contextModel: {
      provider, model, contextWindow: info.context?.contextWindow,
      estimatedWindow: options.contextWindow === undefined,
    },
  };
}
