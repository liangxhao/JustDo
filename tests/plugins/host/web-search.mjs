import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { Context } from '@deepseek-ai/cordis';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import AgentLoop from '@deepseek-ai/dsh-agent-loop';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl';
import Projections from '@deepseek-ai/dsh-session-projection';
import SessionStore from '@deepseek-ai/dsh-session-store';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import * as NativeTools from '@deepseek-ai/dsh-tool-registry-native';
import Tools from '@deepseek-ai/dsh-tools';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [resolve(import.meta.dirname, '../../../plugins/extensions/web-search/index.ts')],
  bundle: true, packages: 'external', write: false, format: 'esm', platform: 'node',
});
const url = new URL('?web-search', import.meta.url).href;
const hook = registerHooks({
  load(id, context, next) {
    return id === url ? { source: bundle.outputFiles[0].text, shortCircuit: true, format: 'module' } : next(id, context);
  },
});
const { mountWebTools } = await import(url);
hook.deregister();

async function toolsFor(t, settings) {
  const directory = await mkdtemp(join(tmpdir(), 'web-tools-'));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  await ctx.plugin(LlmRuntime);
  await ctx.plugin(Jsonl, { root: directory, compression: 'none' });
  await ctx.plugin(SessionData);
  await ctx.plugin(SessionStore);
  await ctx.plugin(Projections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  await ctx.plugin(NativeTools);
  await ctx.plugin(AgentRegistry);
  await ctx.plugin(AgentLoop);
  await mountWebTools(ctx, settings);
  const { agent } = await ctx.agents.create({ sessionId: SessionId(randomUUID()),
    agentOptions: { provider: 'fixture', model: 'fixture', maxTokens: 64 } });
  return { agent, tools: ctx.tools };
}

test('web tools remain unavailable with both providers off', async t => {
  const { agent, tools } = await toolsFor(t, {});
  assert.ok(!tools.get('web_search', agent));
  assert.ok(!tools.get('web_fetch', agent));
});

test('native web tools use only configured endpoints, keep request headers scoped, and refuse redirects', async t => {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ path: request.url, authorization: request.headers.authorization, body });
    response.setHeader('content-type', 'application/json');
    if (request.url === '/search') {
      response.end(JSON.stringify({ results: [{ url: 'https://example.test/report', title: 'Report', snippet: 'Overview', date: null }] }));
    } else if (body.url === 'https://example.test/redirect') {
      response.writeHead(302, { location: '/unexpected' }).end();
    } else if (body.url === 'https://example.test/oversize') {
      response.end(JSON.stringify({ content: 'x'.repeat(1024 * 1024) }));
    } else {
      response.end(JSON.stringify({ content: '# Report\nFixture text' }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const search = { url: base + '/search', apiKey: 'search-fixture', headers: [] };
  const lookup = { url: base + '/fetch/', headers: [] };
  const searchOnly = await toolsFor(t, { search });
  assert.ok(searchOnly.tools.get('web_search', searchOnly.agent));
  assert.ok(!searchOnly.tools.get('web_fetch', searchOnly.agent));

  const { agent, tools } = await toolsFor(t, { search, fetch: { kind: 'service', endpoint: lookup } });
  const scope = { agent, signal: new globalThis.AbortController().signal };
  const searchTool = tools.get('web_search', agent);
  const fetchTool = tools.get('web_fetch', agent);
  const results = await searchTool.execute({ queries: ['fixture terms'] }, scope);
  assert.equal(results.sources[0].url, 'https://example.test/report');
  const page = await fetchTool.execute({ url: 'https://example.test/report?lang=en#overview' }, scope);
  assert.equal(page.body.content, '# Report\nFixture text');
  await assert.rejects(() => fetchTool.execute({ url: 'file:///temp/example.md' }, scope), /HTTP\(S\)/u);
  await assert.rejects(() => fetchTool.execute({ url: 'https://example.test/redirect' }, scope), /Cannot reach the configured web service/u);
  await assert.rejects(() => fetchTool.execute({ url: 'https://example.test/oversize' }, scope), /invalid response/u);

  assert.deepEqual(requests, [
    { path: '/search', authorization: 'Bearer search-fixture', body: { query: 'fixture terms', count: 10, need_content: false } },
    { path: '/fetch/', authorization: undefined, body: { url: 'https://example.test/report?lang=en' } },
    { path: '/fetch/', authorization: undefined, body: { url: 'https://example.test/redirect' } },
    { path: '/fetch/', authorization: undefined, body: { url: 'https://example.test/oversize' } },
  ]);
});

test('the official direct provider fetches and renders a page without service credentials', async t => {
  const requests = [];
  const page = createServer((request, response) => {
    requests.push({ path: request.url, method: request.method, authorization: request.headers.authorization, cookie: request.headers.cookie });
    if (request.url === '/page') return response.writeHead(302, { location: '/report?lang=en' }).end();
    response.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' });
    response.end(Buffer.from('<h1>Café</h1><script>script-fixture</script><p>Page contents.</p>', 'latin1'));
  });
  page.listen(0, '127.0.0.1');
  await once(page, 'listening');
  t.after(() => new Promise(resolve => { page.closeAllConnections(); page.close(resolve); }));
  const base = 'http://127.0.0.1:' + page.address().port;
  const { agent, tools } = await toolsFor(t, {
    search: { url: base + '/search', apiKey: 'isolated-search-key', headers: [{ name: 'cookie', value: 'session=fixture' }] },
    fetch: { kind: 'direct' },
  });
  const scope = { agent, signal: new globalThis.AbortController().signal };
  const tool = tools.get('web_fetch', agent);
  const input = { url: base + '/page#part' };
  const result = await tool.execute(input, scope);
  assert.equal(result.url, base + '/report?lang=en');
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.kind, 'html');
  assert.equal(result.truncated, false);
  const rendered = tool.output.render(input, result)[0].text;
  assert.match(rendered, /# Café/u);
  assert.match(rendered, /Page contents/u);
  assert.doesNotMatch(rendered, /script-fixture/u);
  assert.deepEqual(requests, ['/page', '/report?lang=en'].map(path => ({
    path, method: 'GET', authorization: undefined, cookie: undefined,
  })));
});
