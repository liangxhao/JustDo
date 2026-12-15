import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Context, Fiber } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import type { Installed } from '../../node/plugins/store.js';
import { bundleComponents, bundlePath } from '../../node/plugins/bundle.js';
import { connection, environment, scope } from '../../node/plugins/mcp.js';
import { readView } from './mcp-history.js';
import { fileAppExtensions } from '../../shared/preview/file-apps.js';
import { oauthFetch } from './mcp-access.js';
import type { OutboundHeaderRule } from '../../shared/network/outbound-headers.js';
import type { PanelApp, SessionView } from '../../shared/protocol.js';
import { readMcpAppIcons } from '../../shared/plugins/mcp-app-icons.js';
import { runtimeSettingsDefaults } from '../../shared/agents/runtime-settings.js';
import { type BundledSkill, installSkillTools, type LocalSkills } from './local-skills.js';

export type Approve = (path: string, content: string, signal: AbortSignal,
  kind?: NonNullable<SessionView['approval']>['kind'], before?: string) => Promise<boolean>;

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, text: string) => [{ type: 'text' as const, text }],
};

export type Credentials = Record<string, { scope: string; value: string }>;

function createTransport(entry: Installed, credentials: Credentials, signal: AbortSignal, rules: readonly OutboundHeaderRule[]) {
  const { source, stdio, auth } = connection({ type: 'connect', name: entry.name, url: entry.source,
    stdio: entry.stdio, auth: entry.auth, oauth: entry.oauth });
  if (entry.source !== source) throw new Error('Invalid MCP connection');
  const saved = credentials[entry.id];
  const secret = auth && saved?.scope === scope(entry) ? saved.value : undefined;
  const authorized = auth === 'OAuth' && entry.grant ? oauthFetch(entry) : undefined;
  if (auth && !authorized && !secret) throw new Error('Missing MCP credentials');
  if (stdio) {
    const node = stdio.command === 'node';
    const python = stdio.command === 'python';
    const command = node ? process.execPath : python ? process.env.HARNESS_PYTHON : stdio.command;
    if (!command) throw new Error('Bundled Python is unavailable');
    return new StdioClientTransport({
      command, args: python ? ['-B', '-X', 'utf8', '-u', ...stdio.args] : stdio.args, stderr: 'ignore',
      cwd: stdio.cwd || dirname(node || python ? stdio.args[0] : command),
      env: secret ? environment(secret) : undefined, maxBufferSize: 4 * 1024 * 1024,
    });
  }
  const outboundHeaders = rules.find(rule => rule.target === source)?.headers ?? [];
  return new StreamableHTTPClientTransport(new URL(source), {
    fetch: (url, init) => {
      const target = url instanceof Request ? url.url : String(url);
      if (target !== source) throw new Error('Unexpected MCP endpoint');
      const live = AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]);
      const headers = new Headers(init?.headers);
      if (auth && secret) {
        if (auth === 'Bearer') headers.set('Authorization', 'Bearer ' + secret);
        else headers.set(auth, secret);
      }
      for (const { name, value } of outboundHeaders) if (!headers.has(name)) headers.set(name, value);
      if (authorized) return authorized({ ...init, headers }, live);
      return fetch(url, { ...init, headers, redirect: 'error', signal: live });
    },
  });
}

// Reuse the current client and the same catalog limits for discovery and the
// user-triggered connection check. The check never calls a tool or starts a server.
async function listMcpTools(client: Client, signal: AbortSignal) {
  const tools: Awaited<ReturnType<Client['listTools']>>['tools'] = [];
  let cursor: string | undefined;
  let budget = 65536;
  for (let page = 0; page < 16; page++) {
    const response = await client.listTools({ cursor }, { timeout: 8000, signal });
    for (const tool of response.tools) {
      budget -= Buffer.byteLength(JSON.stringify(tool));
      if (budget < 0 || tools.length >= 64) throw new Error('MCP catalog limit');
      tools.push(tool);
    }
    cursor = response.nextCursor;
    if (!cursor) return tools;
  }
  throw new Error('MCP pagination limit');
}

async function connect(ctx: Context, entry: Installed, approve: Approve, timeout: number, credentials: Credentials,
  rules: readonly OutboundHeaderRule[], disconnected: (id: string) => void) {
  const client = new Client({ name: 'desktop-client', version: '1.0.0' }, {
    capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
  });
  const startup = new AbortController();
  const timer = setTimeout(() => startup.abort(), 8000);
  const disposers: (() => void)[] = [];
  const app: PanelApp = { id: entry.id, name: entry.name, tools: [] };
  const views = new Map<string, string>();
  const callable = new Set<string>();
  let connected = false;
  let closed = false;
  function release() {
    if (closed) return false;
    closed = true;
    for (const dispose of disposers) dispose();
    return true;
  }
  const close = async () => {
    release();
    await client.close().catch(() => {});
  };
  client.onclose = () => {
    if (release() && connected) disconnected(entry.id);
  };
  try {
    const transport = createTransport(entry, credentials, startup.signal, rules);
    await client.connect(transport, { timeout: 8000, signal: startup.signal });
    app.icons = readMcpAppIcons(client.getServerVersion()?.icons);
    let uiIcons: PanelApp['icons'];
    let toolIcons: PanelApp['icons'];
    const seen = new Set<string>();
    for (const tool of await listMcpTools(client, startup.signal)) {
      const name = ('mcp_' + entry.name + '_' + tool.name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
      if (seen.has(name) || ctx.tools.get(name)) throw new Error('Duplicate tool');
      seen.add(name);
      const ui = tool._meta?.ui as { resourceUri?: unknown; visibility?: unknown } | undefined;
      const uri = ui?.resourceUri ?? tool._meta?.['ui/resourceUri'];
      const visible = (role: string) => ui?.visibility === undefined ||
        (Array.isArray(ui.visibility) && ui.visibility.includes(role));
      const fileTypes = visible('app') ? fileAppExtensions(tool._meta?.['openai/ui']) : [];
      if (visible('app')) callable.add(tool.name);
      if (typeof uri === 'string' && uri.startsWith('ui://') && uri.length <= 2048 && (visible('model') || fileTypes.length)) {
        views.set(name, uri);
        if (fileTypes.length) {
          app.fileTools ??= [];
          app.fileTools.push({ name, label: tool.title || entry.name, extensions: fileTypes });
        }
      }
      if (!app.icons && !uiIcons) {
        if (views.has(name)) uiIcons = readMcpAppIcons(tool.icons);
        else if (visible('model')) toolIcons ??= readMcpAppIcons(tool.icons);
      }
      if (!visible('model')) continue;
      const viewKey = views.has(name) ? createHash('sha256')
        .update(JSON.stringify([scope(entry), entry.encrypted, tool.name, uri])).digest('hex') : undefined;
      app.tools.push({ name, label: tool.title || tool.name, description: tool.description?.slice(0, 500) ?? '', ui: !!viewKey, viewKey });
      disposers.push(ctx.tools.register(defineTool({
        name,
        description: (tool.description || tool.name).slice(0, 1000),
        parameters: { arguments: { type: 'object', additionalProperties: true, required: true,
          description: 'Tool input JSON matching ' + JSON.stringify(tool.inputSchema) } },
        output: viewKey ? {
          schema: output.schema,
          render: (_, value: string) => [{ type: 'text', text: JSON.parse(value).text }],
          presentationMeta: (_, value: string) => {
            const result = JSON.parse(value).result;
            return result ? { mcpView: viewKey, result } : null;
          },
        } : output,
        async execute(args, { signal }) {
          const input = args.arguments;
          if (!await approve(entry.name + ' · ' + tool.name + '\n' + entry.source, JSON.stringify(input, null, 2), signal, 'mcp'))
            throw new Error('MCP call declined');
          signal.throwIfAborted();
          const result = await client.callTool({ name: tool.name, arguments: input }, undefined, { signal, timeout });
          if (result.isError) throw new Error('MCP tool failed');
          const text = JSON.stringify(result.structuredContent ?? result.content ?? []).slice(0, 65536);
          if (!viewKey) return text;
          const bounded = Buffer.byteLength(JSON.stringify([input, result])) <= 65536;
          return JSON.stringify({ text, result: bounded ? result : undefined });
        },
      })));
    }
    app.icons ??= uiIcons ?? toolIcons;
    startup.signal.throwIfAborted();
    if (closed) throw new Error('MCP connection closed during startup');
    connected = true;
    ctx.effect(() => close, 'desktop.mcp');
    return {
      app,
      async probe() {
        const tools = await listMcpTools(client, AbortSignal.timeout(8000));
        return [...new Set(tools.map(tool => tool.name.slice(0, 128)))];
      },
      async load(tool: string, history?: { seq: number; events: Promise<readonly SessionEvent[]> }, fileExtension?: string) {
        const uri = views.get(tool);
        const key = app.tools.find(item => item.name === tool)?.viewKey;
        const fileAllowed = fileExtension && app.fileTools?.some(item => item.name === tool && item.extensions.includes(fileExtension));
        if (!uri || (fileExtension ? !fileAllowed || !!history : !key)) throw new Error('Unknown app');
        const restored = history && key ? readView(await history.events, history.seq, tool, key) : undefined;
        const response = await client.readResource({ uri }, { timeout: 12000 });
        const resource = response.contents.find(item => item.uri === uri);
        if (!resource || !/^text\/html(?:\s*;|$)/i.test(resource.mimeType ?? '')) throw new Error('Invalid resource');
        const html = 'text' in resource ? resource.text : Buffer.from(resource.blob, 'base64').toString('utf8');
        if (!html || Buffer.byteLength(html) > 2 * 1024 * 1024) throw new Error('Invalid document');
        const ui = resource._meta?.ui as { csp?: { resourceDomains?: unknown } } | undefined;
        const domains = ui?.csp?.resourceDomains;
        const origin = entry.stdio ? undefined : new URL(entry.source).origin;
        const declared = Array.isArray(domains) && domains.some(value => value === origin || value === origin + '/');
        return { ...restored, html, server: entry.source, callable: [...callable], resourceOrigin: declared ? origin : undefined };
      },
      async call(tool: string, name: string, args: Record<string, unknown>) {
        if (!views.has(tool) || !callable.has(name)) throw new Error('Tool unavailable to app');
        const result = await client.callTool({ name, arguments: args }, undefined, { timeout });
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

async function importPlugin(location: string) {
  const module = await import(location);
  const plugin = module.default ?? module;
  if (typeof plugin !== 'function' && typeof plugin?.apply !== 'function') throw new Error('Missing plugin entry');
  return plugin;
}

async function disposeBundle(fibers: Fiber[]) {
  for (const fiber of fibers.toReversed()) {
    try { await fiber.dispose(); }
    catch { console.warn('[Extensions] Could not release a failed component'); }
  }
}

export async function registerExtensions(ctx: Context, entries: Installed[], approve: Approve,
  credentials: Credentials = {}, rules: readonly OutboundHeaderRule[] = [],
  timeout = runtimeSettingsDefaults.mcpToolTimeoutSeconds * 1000, localSkills?: LocalSkills,
  bundled: readonly BundledSkill[] = []) {
  const errors: string[] = [];
  const skills = entries.filter(row => row.kind === 'skill');
  const { listDiscoveredSkills, invalidSkills } = await installSkillTools(ctx, skills, localSkills, bundled);
  errors.push(...invalidSkills);

  const roots: string[] = [];
  if (entries.some(entry => entry.kind === 'plugin')) {
    // Installed plugins share the Host's Harness packages, even in a packaged app.
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        const parent = context.parentURL ?? '';
        return next(specifier, (parent.startsWith('data:') || roots.some(prefix => parent.startsWith(prefix))) &&
          specifier.startsWith('@deepseek-ai/')
          ? { ...context, parentURL: import.meta.url } : context);
      },
    });
    ctx.effect(() => () => hooks.deregister(), 'desktop.pluginImports');
  }
  const plugins = new Map<string, Fiber[]>();
  for (const item of entries.filter(entry => entry.kind === 'plugin')) {
    const fibers: Fiber[] = [];
    try {
      if (item.bundle) {
        const root = dirname(process.env.HARNESS_EXTENSIONS!);
        roots.push(pathToFileURL(bundlePath(root, item.bundle)).href + '/');
        const file = (source: string) => bundlePath(root, item.bundle!, source);
        if (item.source === 'package.json') {
          const manifest = JSON.parse(readFileSync(file('package.json'), 'utf8'));
          const rows = bundleComponents(manifest, source => readFileSync(file(source)));
          for (const row of rows) {
            if (!row.enabled) continue;
            const location = row.path ? pathToFileURL(file(row.path)).href : row.name;
            fibers.push(ctx.plugin(await importPlugin(location), row.config));
          }
        } else {
          fibers.push(ctx.plugin(await importPlugin(pathToFileURL(file(item.source)).href)));
        }
      } else {
        const location = 'data:text/javascript;base64,' + Buffer.from(item.source).toString('base64');
        fibers.push(ctx.plugin(await importPlugin(location)));
      }
      plugins.set(item.id, fibers);
    } catch {
      errors.push(item.id);
      await disposeBundle(fibers);
    }
  }
  // A component can remain pending until a later component provides its services.
  for (const [id, fibers] of plugins) {
    try {
      for (const fiber of fibers) {
        await fiber.await();
        if (fiber.state !== ctx.fiber.state) throw new Error('Extension component did not activate');
      }
    } catch {
      errors.push(id);
      await disposeBundle(fibers);
    }
  }
  const appServices = new Map<string, Awaited<ReturnType<typeof connect>>>();
  const apps: PanelApp[] = [];
  const disconnectListeners = new Set<() => void>();
  function disconnected(id: string) {
    errors.push(id);
    appServices.delete(id);
    const index = apps.findIndex(app => app.id === id);
    if (index !== -1) apps.splice(index, 1);
    for (const listener of disconnectListeners) listener();
  }
  const connections = await Promise.all(entries.filter(entry => entry.kind === 'mcp').map(async entry => {
    try {
      return await connect(ctx, entry, approve, timeout, credentials, rules, disconnected);
    } catch {
      errors.push(entry.id);
    }
  }));
  for (const service of connections) {
    if (!service || errors.includes(service.app.id)) continue;
    appServices.set(service.app.id, service);
    if (service.app.tools.length || service.app.fileTools?.length) apps.push(service.app);
  }
  return { extensionErrors: errors, appServices, listDiscoveredSkills, apps,
    onMcpDisconnect(listener: () => void) {
      disconnectListeners.add(listener);
      return () => { disconnectListeners.delete(listener); };
    },
  };
}
