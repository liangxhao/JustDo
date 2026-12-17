import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment';
import type { LlmFailure } from '@deepseek-ai/dsh-llm';
import * as PiAI from '@deepseek-ai/dsh-llm-pi-ai';

import type { SessionView } from '../../shared/protocol.js';
import type { OutboundHeaderRule } from '../../shared/network/outbound-headers.js';
import type { RuntimeSettings } from '../../shared/agents/runtime-settings.js';
import { applyModelRequestOptions, type ModelExecution } from '../../shared/providers/model-execution.js';
import type { ExecutionOptions } from '../../shared/providers/model-probe.js';
import { contextCompactionHeadroomTokens } from '../session/context-capacity.js';
import type { ExternalProviderBootstrap, NativeModelRoute } from '../../shared/providers/external-models.js';
import { MAX_LANGUAGE_MODELS, MAX_LANGUAGE_MODEL_ID, MAX_LANGUAGE_PROVIDERS } from '../../shared/providers/language-models.js';

export const COMPLETIONS_PROVIDER = 'desktop-internal';

export function isCompletionsProvider(provider: string) {
  return provider === COMPLETIONS_PROVIDER || /^desktop-provider-[a-f0-9]{64}$/u.test(provider);
}

const THINK_END = '</think>';
const fallbackContextWindow = 1_000_000;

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

type ModelRequestPolicy = {
  base: URL; endpoint: string; headers: OutboundHeaderRule['headers'];
  protectHeaders: boolean; models: ReadonlyMap<string, ModelExecution>;
};

function installModelRequests(ctx: Context, routes: ReadonlyMap<string, ModelRequestPolicy>, globalOutputLimit: boolean) {
  if (![...routes.values()].some(route =>
    route.protectHeaders || [...route.models.values()].some(model => model.requestBody))) return;

  // Bind request overrides to this exact inference and preserve the installed dispatcher.
  const guarded = new AsyncLocalStorage<{ route: ModelRequestPolicy; model: string }>();
  const dispatch = globalThis.fetch;
  const fetchModel: typeof fetch = (input, options) => {
    const active = guarded.getStore();
    if (!active) return dispatch(input, options);
    const { route, model } = active;
    const destination = typeof input === 'string' || input instanceof URL ? URL.parse(input)?.href : input.url;
    if (destination !== route.endpoint) return dispatch(input, options);
    const init = route.protectHeaders ? { ...options, redirect: 'error' as const } : options;
    const policy = route.models.get(model);
    if (!policy?.requestBody || init?.method?.toUpperCase() !== 'POST' || typeof init.body !== 'string') return dispatch(input, init);
    let body: Record<string, unknown> | null;
    try { body = JSON.parse(init.body); }
    catch { return dispatch(input, init); }
    if (body?.model !== model) return dispatch(input, init);
    const preserveLimit = globalOutputLimit || policy.maxOutputTokens !== undefined;
    return dispatch(input, { ...init, body: JSON.stringify(applyModelRequestOptions(body, policy, preserveLimit)) });
  };
  globalThis.fetch = fetchModel;
  ctx.effect(() => () => {
    if (globalThis.fetch === fetchModel) globalThis.fetch = dispatch;
    guarded.disable();
  });
  ctx.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    const headers = next();
    const route = routes.get(request.provider);
    if (route && route.models.has(request.model) && URL.parse(request.baseURL)?.href === route.base.href) {
      for (const { name, value } of route.headers) if (!headers.has(name)) headers.set(name, value);
      guarded.enterWith({ route, model: request.model });
    }
    return headers;
  });
}

function modelURL(base?: string) {
  const url = base && URL.parse(base);
  return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash ? url : undefined;
}

function modelName(name: unknown, limit = MAX_LANGUAGE_MODEL_ID): name is string {
  return typeof name === 'string' && name.length > 0 && name.trim() === name &&
    name.length <= limit && !/[\p{Cc}\p{Cf}]/u.test(name);
}

export async function installModel(ctx: Context, options: ExecutionOptions,
  runtime: RuntimeSettings, rules: readonly OutboundHeaderRule[], configured: readonly ExternalProviderBootstrap[] = []) {
  const { HARNESS_BASE_URL: base, HARNESS_API_KEY: key, HARNESS_MODEL: modelId } = process.env;
  const model = modelId?.trim();
  const url = modelURL(base);
  if (!url || !key?.trim() || !model) {
    throw new Error('Set HARNESS_BASE_URL, HARNESS_API_KEY and HARNESS_MODEL to configure an internal model.');
  }
  const subagentSelection = process.env.HARNESS_SUBAGENT_MODEL;
  delete process.env.HARNESS_SUBAGENT_MODEL;
  const alternate = subagentSelection ? JSON.parse(subagentSelection) as ModelExecution & { model: string } : undefined;
  const subagent = alternate?.model !== model ? alternate : undefined;
  function nativeModel(id: string, route: ModelExecution): PiAI.PiAiModelProfile {
    const requestedCap = route.maxOutputTokens ?? runtime.maxOutputTokens ?? undefined;
    const budget = (route.contextWindow ?? fallbackContextWindow) - contextCompactionHeadroomTokens - 1;
    const maxTokens = requestedCap === undefined ? undefined : Math.min(requestedCap, budget);
    return { id, input: route.imageInput ? ['text', 'image'] : ['text'], contextWindow: route.contextWindow, maxTokens };
  }
  const providers: readonly ExternalProviderBootstrap[] = configured.length ? configured : [{
    id: COMPLETIONS_PROVIDER, primary: true, baseURL: url.href,
    models: [{ ref: model, model, name: model, isDefault: true, imageInput: options.imageInput }],
  }];
  if (providers.length > MAX_LANGUAGE_PROVIDERS || providers.filter(config => config.primary).length !== 1) {
    throw new Error('Invalid compatible model catalog');
  }
  const headers = customHeaders();
  const modelRoutes = new Map<string, NativeModelRoute>();
  const providerPolicies = new Map<string, ModelRequestPolicy>();
  const credentials: Record<string, string> = {};
  const profiles: Record<string, PiAI.PiAiProviderProfile> = {};
  let externalDefaultModel: string | undefined;
  for (const config of providers) {
    const endpoint = modelURL(config.baseURL);
    const secret = config.primary ? key : config.apiKey;
    if (!endpoint || !secret?.trim() || (config.primary && endpoint.href !== url.href) ||
        !modelName(config.id, 128) || !config.models.length || config.models.length > MAX_LANGUAGE_MODELS)
      throw new Error('Invalid compatible provider');
    const provider = config.primary ? COMPLETIONS_PROVIDER : 'desktop-provider-' + createHash('sha256').update(config.id).digest('hex');
    if (providerPolicies.has(provider)) throw new Error('Duplicate compatible provider');
    const credential = 'HARNESS_MODEL_CREDENTIAL_' + createHash('sha256').update(provider).digest('hex');
    credentials[credential] = secret;
    const completionURL = new URL(endpoint.href.replace(/\/$/u, '') + '/chat/completions').href;
    const outboundHeaders = rules.find(rule => rule.target === completionURL)?.headers ?? [];
    const custom = config.primary ? headers : config.headers;
    const executionByModel = new Map<string, ModelExecution>();
    providerPolicies.set(provider, { base: endpoint, endpoint: completionURL, headers: outboundHeaders,
      protectHeaders: !!custom || outboundHeaders.length > 0, models: executionByModel });
    const models = config.models.map(({ ref, model: id, imageInput, isDefault, revision, execution }): PiAI.PiAiModelProfile => {
      if (!modelName(ref, MAX_LANGUAGE_MODEL_ID + 128) || !modelName(id) || modelRoutes.has(ref))
        throw new Error('Invalid compatible model route');
      if (revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/u.test(revision)))
        throw new Error('Invalid compatible model revision');
      const selected = { provider, model: id, ...(revision !== undefined && { revision }) };
      modelRoutes.set(ref, selected);
      if (isDefault) {
        if (!config.primary || externalDefaultModel !== undefined || id !== model) throw new Error('Invalid default model route');
        externalDefaultModel = ref;
      }
      const settings = isDefault ? options : config.primary && subagent?.model === id
        ? subagent : execution ?? { imageInput };
      executionByModel.set(id, settings);
      return nativeModel(id, settings);
    });
    if (config.primary && subagent && !executionByModel.has(subagent.model)) {
      executionByModel.set(subagent.model, subagent);
      models.push(nativeModel(subagent.model, subagent));
    }
    profiles[provider] = {
      api: 'openai-completions', apiKeyEnv: credential, baseURL: endpoint.href,
      headers: custom, models, defaultContextWindow: fallbackContextWindow,
      timeoutMs: options.timeoutSeconds && options.timeoutSeconds * 1000,
      streamIdleTimeoutMs: runtime.streamIdleSeconds * 1000,
      retryPolicy: { mode: 'normal', maxRetries: 0 },
    };
  }
  if (!externalDefaultModel) throw new Error('Missing default model route');
  installModelRequests(ctx, providerPolicies, runtime.maxOutputTokens !== null);
  const firstRequests = new WeakSet<Agent>();
  ctx.on('agent/request', async ({ agent }, next) => {
    const proposal = await next();
    if (firstRequests.has(agent) || !providerPolicies.get(proposal.provider)?.models.has(proposal.model)) return proposal;
    firstRequests.add(agent);
    if (proposal.maxTokens === undefined) return proposal;
    const previous = agent.session.requestHeader();
    // Older sessions logged the app cap as a concrete option. Resolve it
    // through the model profile so changes also reach resumed sessions.
    if (previous?.adapterDefaults?.maxTokens || previous?.config.maxTokens !== proposal.maxTokens) return proposal;
    const current = { ...proposal };
    delete current.maxTokens;
    return current;
  }, { global: true });
  await ctx.plugin(async scoped => {
    const transport = scoped.isolate('launchEnvironment').isolate('credentials');
    transport.provide('launchEnvironment', createLaunchEnvironmentSnapshot([{ source: 'process', values: credentials }]));
    await transport.plugin(PiAI, { providers: profiles });
  });
  const provider = COMPLETIONS_PROVIDER;
  const info = await ctx.llm.resolveModelInfo(provider, model);
  return {
    agentOptions: { provider, model },
    subagentOptions: subagent ? { provider, model: subagent.model } : undefined,
    modelRoutes, externalDefaultModel,
    contextModel: {
      provider, model, contextWindow: info.context?.contextWindow,
      estimatedWindow: options.contextWindow === undefined,
    },
  };
}
