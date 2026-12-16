import type { Context } from '@deepseek-ai/cordis';
import * as ToolWeb from '@deepseek-ai/dsh-tool-web';
import WebRuntime, { WebError, type WebSearchSource } from '@deepseek-ai/dsh-web';
import * as WebFetchHttp from '@deepseek-ai/dsh-web-fetch-http';

type Endpoint = { url: string; apiKey?: string; headers: readonly { name: string; value: string }[] };
type Providers = { search?: Endpoint; fetch?: { kind: 'direct' } | { kind: 'service'; endpoint: Endpoint } };

const providerId = 'configured-web-service';
export const webToolTimeoutMs = 30_000;
const maxResponseBytes = 1024 * 1024;
const maxSearchResults = 10;

function webUrl(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 2048) return;
  // eslint-disable-next-line no-control-regex -- URL parsing discards some control characters.
  if (/[\u0000-\u0020\u007f]/.test(raw)) return;
  const url = URL.parse(raw);
  if (url && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) return url;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function invalidResponse() {
  return new WebError('The configured web service returned an invalid response', 'WEB_PROVIDER_ERROR');
}

async function post(endpoint: Endpoint, payload: object, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const deadline = AbortSignal.timeout(webToolTimeoutMs);
  const live = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const headers = new Headers({ 'content-type': 'application/json', accept: 'application/json' });
  if (endpoint.apiKey) headers.set('authorization', 'Bearer ' + endpoint.apiKey);
  for (const { name, value } of endpoint.headers) if (!headers.has(name)) headers.set(name, value);
  const response = await fetch(endpoint.url, {
    method: 'POST', body: JSON.stringify(payload), headers, redirect: 'error', signal: live,
  }).catch(() => {
    if (signal?.aborted) throw new WebError('The web request was cancelled', 'WEB_ABORTED');
    throw new WebError('Cannot reach the configured web service', 'WEB_PROVIDER_ERROR');
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new WebError(`The configured web service returned HTTP ${response.status}`, 'WEB_PROVIDER_ERROR');
  }
  let bytes = 0;
  const bounded = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxResponseBytes) throw invalidResponse();
      controller.enqueue(chunk);
    },
  }));
  const value = await new Response(bounded).json().catch(() => {
    if (signal?.aborted) throw new WebError('The web request was cancelled', 'WEB_ABORTED');
    throw invalidResponse();
  });
  const body = record(value);
  if (!body) throw invalidResponse();
  return body;
}

function searchSource(raw: unknown): WebSearchSource[] {
  const source = record(raw);
  const url = webUrl(source?.url);
  if (!source || !url) return [];
  const text = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : undefined;
  return [{ url: url.href, title: text(source.title, 300), snippet: text(source.snippet, 800),
    summary: text(source.summary, 800), publishedAt: text(source.date, 80) }];
}

/** Mount the official Harness tools with the selected search and page retrieval providers. */
export async function mountWebTools(ctx: Context, { search, fetch: lookup }: Providers) {
  if (!search && !lookup) return;
  await ctx.plugin(WebRuntime, { searchProvider: search && providerId,
    fetchProvider: lookup && (lookup.kind === 'direct' ? WebFetchHttp.LOCAL_FETCH_PROVIDER_ID : providerId) });
  if (search) ctx.web.registerSearchProvider({
    id: providerId,
    available: () => true,
    async search(request, signal) {
      const count = Math.min(request.maxResults ?? maxSearchResults, maxSearchResults);
      const { results } = await post(search, { query: request.query, count, need_content: false }, signal);
      if (!Array.isArray(results)) throw invalidResponse();
      return { sources: results.slice(0, count).flatMap(searchSource), truncated: results.length > count };
    },
  });
  if (lookup?.kind === 'direct') await ctx.plugin(WebFetchHttp, { timeoutMs: webToolTimeoutMs });
  else if (lookup) ctx.web.registerFetchProvider({
    id: providerId,
    available: () => true,
    async fetch({ url }, signal) {
      const page = webUrl(url);
      if (!page) throw new WebError('Use an HTTP(S) page address without credentials', 'WEB_INVALID_URL');
      page.hash = '';
      const body = await post(lookup.endpoint, { url: page.href }, signal);
      if (typeof body.content !== 'string') throw invalidResponse();
      return { url: page.href, statusCode: 200, body: { kind: 'text', content: body.content }, truncated: false };
    },
  });
  await ctx.plugin(ToolWeb, { search: !!search, fetch: !!lookup,
    searchTimeoutMs: webToolTimeoutMs, fetchTimeoutMs: webToolTimeoutMs });
}
