import { registerHooks } from 'node:module';
import type { Context, Fiber } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type { Installed } from '../extensions/store.js';
import type { PanelApp, SessionView } from '../protocol.js';

export type Approve = (path: string, content: string, signal: AbortSignal,
  kind?: NonNullable<SessionView['approval']>['kind'], before?: string) => Promise<boolean>;

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, text: string) => [{ type: 'text' as const, text }],
};

async function connect(ctx: Context, entry: Installed, approve: Approve) {
  const client = new Client({ name: 'desktop-client', version: '1.0.0' }, {
    capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
  });
  const startup = new AbortController();
  const timer = setTimeout(() => startup.abort(), 8000);
  const disposers: (() => void)[] = [];
  const app: PanelApp = { id: entry.id, name: entry.name, tools: [] };
  const views = new Map<string, string>();
  const callable = new Set<string>();
  const close = async () => {
    for (const dispose of disposers) dispose();
    await client.close().catch(() => {});
  };
  try {
    const transport = new StreamableHTTPClientTransport(new URL(entry.source), {
      fetch: (url, init) => fetch(url, { ...init, redirect: 'error',
        signal: AbortSignal.any([startup.signal, ...(init?.signal ? [init.signal] : [])]) }),
    });
    await client.connect(transport, { timeout: 8000, signal: startup.signal });
    let cursor: string | undefined;
    let pages = 0;
    let budget = 65536;
    const seen = new Set<string>();
    do {
      if (++pages > 16) throw new Error('MCP pagination limit');
      const response = await client.listTools({ cursor }, { timeout: 8000, signal: startup.signal });
      for (const tool of response.tools) {
        budget -= Buffer.byteLength(JSON.stringify(tool));
        if (budget < 0 || seen.size >= 64) throw new Error('MCP catalog limit');
        const name = ('mcp_' + entry.name + '_' + tool.name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
        if (seen.has(name) || ctx.tools.get(name)) throw new Error('Duplicate tool');
        seen.add(name);
        const ui = tool._meta?.ui as { resourceUri?: unknown; visibility?: unknown } | undefined;
        const uri = ui?.resourceUri ?? tool._meta?.['ui/resourceUri'];
        const visible = (role: string) => ui?.visibility === undefined ||
          (Array.isArray(ui.visibility) && ui.visibility.includes(role));
        if (visible('app')) callable.add(tool.name);
        if (!visible('model')) continue;
        if (typeof uri === 'string' && uri.startsWith('ui://') && uri.length <= 2048) views.set(name, uri);
        app.tools.push({ name, label: tool.title || tool.name, description: tool.description?.slice(0, 500) ?? '', ui: views.has(name) });
        disposers.push(ctx.tools.register(defineTool({
          name,
          description: (tool.description || tool.name).slice(0, 1000),
          parameters: { arguments: { type: 'object', additionalProperties: true, required: true,
            description: 'Tool input JSON matching ' + JSON.stringify(tool.inputSchema) } },
          output,
          async execute(args, { signal }) {
            const input = args.arguments;
            if (!await approve(entry.name + ' · ' + tool.name + '\n' + entry.source, JSON.stringify(input, null, 2), signal, 'mcp'))
              throw new Error('MCP call declined');
            signal.throwIfAborted();
            const result = await client.callTool({ name: tool.name, arguments: input }, undefined, { signal, timeout: 30000 });
            if (result.isError) throw new Error('MCP tool failed');
            return JSON.stringify(result.structuredContent ?? result.content ?? result).slice(0, 65536);
          },
        })));
      }
      cursor = response.nextCursor;
    } while (cursor && !startup.signal.aborted);
    startup.signal.throwIfAborted();
    ctx.effect(() => close, 'desktop.mcp');
    return {
      app,
      async load(tool: string) {
        const uri = views.get(tool);
        if (!uri) throw new Error('Unknown app');
        const response = await client.readResource({ uri }, { timeout: 12000 });
        const resource = response.contents.find(item => item.uri === uri);
        if (!resource || !/^text\/html(?:\s*;|$)/i.test(resource.mimeType ?? '')) throw new Error('Invalid resource');
        const html = 'text' in resource ? resource.text : Buffer.from(resource.blob, 'base64').toString('utf8');
        if (!html || Buffer.byteLength(html) > 2 * 1024 * 1024) throw new Error('Invalid document');
        const ui = resource._meta?.ui as { csp?: { resourceDomains?: unknown } } | undefined;
        const domains = ui?.csp?.resourceDomains;
        const origin = new URL(entry.source).origin;
        const declared = Array.isArray(domains) && domains.some(value => value === origin || value === origin + '/');
        return { html, server: entry.source, callable: [...callable], resourceOrigin: declared ? origin : undefined };
      },
      async call(tool: string, name: string, args: Record<string, unknown>) {
        if (!views.has(tool) || !callable.has(name)) throw new Error('Tool unavailable to app');
        const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 30000 });
        if (Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024) throw new Error('App result too large');
        return result;
      },
    };
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function registerExtensions(ctx: Context, entries: Installed[], approve: Approve) {
  const errors: string[] = [];
  const skills = entries.filter(row => row.kind === 'skill');
  if (skills.length) ctx.tools.register(defineTool({
    name: 'load_skill',
    description: 'Read the instructions of an installed skill by name. Available skills: ' +
      skills.map(row => row.name + ' — ' + row.description).join('\n'),
    parameters: { name: { type: 'string', required: true } },
    output,
    async execute({ name }) {
      const skill = skills.find(row => row.name === name);
      if (!skill) throw new Error('Unknown skill');
      return skill.source;
    },
  }));

  if (entries.some(entry => entry.kind === 'plugin')) {
    // Single-file plugins share the Host's Harness packages, even in a packaged app.
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        return next(specifier, context.parentURL?.startsWith('data:') && specifier.startsWith('@deepseek-ai/')
          ? { ...context, parentURL: import.meta.url } : context);
      },
    });
    ctx.effect(() => () => hooks.deregister(), 'desktop.pluginImports');
  }
  const plugins = new Map<string, Fiber>();
  for (const item of entries.filter(entry => entry.kind === 'plugin')) {
    try {
      const module = await import('data:text/javascript;base64,' + Buffer.from(item.source).toString('base64'));
      const plugin = module.default ?? module;
      if (typeof plugin !== 'function' && typeof plugin?.apply !== 'function') throw new Error('Missing plugin entry');
      plugins.set(item.id, await ctx.plugin(plugin));
    } catch {
      errors.push(item.id);
    }
  }
  // A plugin can remain pending until a later module provides its dependencies.
  for (const [id, fiber] of plugins) {
    try {
      await fiber.await();
      if (fiber.state !== ctx.fiber.state) errors.push(id);
    } catch {
      errors.push(id);
    }
  }
  const apps = await Promise.all(entries.filter(entry => entry.kind === 'mcp').map(async entry => {
    try {
      return await connect(ctx, entry, approve);
    } catch {
      errors.push(entry.id);
    }
  }));
  const appServices = new Map(apps.flatMap(service => service ? [[service.app.id, service] as const] : []));
  return { extensionErrors: errors, appServices, apps: apps.flatMap(service => service?.app.tools.length ? [service.app] : []) };
}
