import { registerHooks } from 'node:module';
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
import { bundlePath } from '../../node/plugins/bundle.js';
import { connection, environment, scope } from '../../node/plugins/mcp.js';
import { readView } from './mcp-history.js';
import { fileAppExtensions } from '../../shared/preview/file-apps.js';
import { oauthFetch } from './mcp-access.js';
import type { OutboundHeaderRule } from '../../shared/network/outbound-headers.js';
import type { DiscoveredSkill, PanelApp, SessionView } from '../../shared/protocol.js';
import { readMcpAppIcons } from '../../shared/plugins/mcp-app-icons.js';
import { runtimeSettingsDefaults } from '../../shared/agents/runtime-settings.js';
import type { LocalSkills } from './local-skills.js';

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

async function connect(ctx: Context, entry: Installed, approve: Approve, timeout: number, credentials: Credentials, rules: readonly OutboundHeaderRule[]) {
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

export async function registerExtensions(ctx: Context, entries: Installed[], approve: Approve,
  credentials: Credentials = {}, rules: readonly OutboundHeaderRule[] = [],
  timeout = runtimeSettingsDefaults.mcpToolTimeoutSeconds * 1000, localSkills?: LocalSkills,
  bundled: ReadonlyArray<{ name: string; description: string; content: string }> = []) {
  const errors: string[] = [];
  const bundledByName = new Map(bundled.map(skill => [skill.name, skill]));
  const bundledSummary = bundled.map(({ name, description }): DiscoveredSkill => ({ name, description, bundled: true }));
  const imported = new Map(entries.filter(row => row.kind === 'skill' && !bundledByName.has(row.name))
    .map(skill => [skill.name, skill]));
  const skills = [...bundledSummary, ...imported.values()];
  let skillDescription: string | undefined;
  let unregisterSkillTool: (() => void) | undefined;

  async function setSkillTool(available: DiscoveredSkill[]) {
    const description = available.length ? 'Read the instructions of an installed skill by name. Available skills: ' +
      available.map(row => row.name + ' — ' + row.description).join('\n') : undefined;
    if (description === skillDescription) return;
    await unregisterSkillTool?.();
    unregisterSkillTool = undefined;
    skillDescription = undefined;
    if (description === undefined) return;
    unregisterSkillTool = ctx.tools.register(defineTool({
      name: 'load_skill', description,
      parameters: { name: { type: 'string', required: true },
        file: { type: 'string', description: 'Optional exact relative path from the skill bundle.' } },
      output,
      async execute({ name, file }, { signal }) {
        const bundledSkill = bundledByName.get(name);
        if (bundledSkill) {
          if (file !== undefined && file !== 'SKILL.md') throw new Error('Unknown skill file');
          return bundledSkill.content;
        }
        const skill = imported.get(name);
        if (!skill) {
          const source = await localSkills?.load(name, file, signal);
          if (source === undefined) throw new Error('Unknown skill');
          return source;
        }
        if (file !== undefined && file !== 'SKILL.md') {
          if (!skill.materials || !Object.hasOwn(skill.materials, file)) throw new Error('Unknown skill file');
          return skill.materials[file];
        }
        const names = Object.keys(skill.materials ?? {});
        return names.length ? skill.source + '\n\nAvailable files (load_skill file): ' + JSON.stringify(names) : skill.source;
      },
    }));
    skillDescription = description;
  }

  await setSkillTool(skills);
  async function listDiscoveredSkills() {
    if (!localSkills) return bundledSummary;
    let found: DiscoveredSkill[];
    try {
      await localSkills.refresh();
      found = (await localSkills.list()).filter(skill => !imported.has(skill.name) && !bundledByName.has(skill.name));
    } catch (error) {
      await setSkillTool(skills);
      throw error;
    }
    await setSkillTool([...skills, ...found]);
    return [...bundledSummary, ...found];
  }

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
  const plugins = new Map<string, Fiber>();
  for (const item of entries.filter(entry => entry.kind === 'plugin')) {
    try {
      let location: string;
      if (item.bundle) {
        const root = dirname(process.env.HARNESS_EXTENSIONS!);
        roots.push(pathToFileURL(bundlePath(root, item.bundle)).href + '/');
        location = pathToFileURL(bundlePath(root, item.bundle, item.source)).href;
      } else location = 'data:text/javascript;base64,' + Buffer.from(item.source).toString('base64');
      const module = await import(location);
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
      return await connect(ctx, entry, approve, timeout, credentials, rules);
    } catch {
      errors.push(entry.id);
    }
  }));
  const appServices = new Map(apps.flatMap(service => service ? [[service.app.id, service] as const] : []));
  return { extensionErrors: errors, appServices, listDiscoveredSkills: (localSkills || bundledSummary.length) ? listDiscoveredSkills : undefined,
    apps: apps.flatMap(service => service && (service.app.tools.length || service.app.fileTools?.length) ? [service.app] : []) };
}
