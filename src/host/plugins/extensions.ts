import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Context, Fiber } from '@deepseek-ai/cordis';
import { defineTool, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

import type { Installed } from '../../node/plugins/store.js';
import { bundleComponents, bundlePath } from '../../node/plugins/bundle.js';
import { scope } from '../../node/plugins/mcp.js';
import { readView } from './mcp-history.js';
import { mcpAppLeases, type McpAppLaunch } from './mcp-app-lease.js';
import { fileAppExtensions, hasGlobalAppEntry } from '../../shared/preview/file-apps.js';
import { createMcpProbe } from './mcp-probe.js';
import { type Credentials, prepareMcpTransport } from './mcp-transport.js';
import type { OutboundHeaderRule } from '../../shared/network/outbound-headers.js';
import type { PanelApp } from '../../shared/protocol.js';
import { readMcpAppIcons } from '../../shared/plugins/mcp-app-icons.js';
import type { McpUiResourceRequest, McpUiTool } from '../../shared/plugins/mcp-ui.js';
import { runtimeSettingsDefaults } from '../../shared/agents/runtime-settings.js';
import { type BundledSkill, installSkillTools, type LocalSkills } from './local-skills.js';

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, text: string) => [{ type: 'text' as const, text }],
};
const appMime = 'text/html;profile=mcp-app';

export type { Credentials } from './mcp-transport.js';

export interface BundledMcpServer {
  entry: Installed;
  connect(): Promise<Transport>;
  nativeParameters: ReadonlyMap<string, ParameterSchemaSpec>;
  presentationBytes: number;
  nativeViews?: readonly { name: string; uri: string; viewKey: string; description: string }[];
  restoreView?(view: ReturnType<typeof readView>, events: readonly SessionEvent[], seq: number,
    read: (seq: number, tool: string, key: string) => ReturnType<typeof readView>): ReturnType<typeof readView>;
}

function externalTransport(entry: Installed, credentials: Credentials, signal: AbortSignal,
  rules: readonly OutboundHeaderRule[]) {
  const prepared = prepareMcpTransport(entry, credentials, signal, rules);
  return prepared.kind === 'stdio' ? new StdioClientTransport({
    ...prepared.options, stderr: 'ignore', maxBufferSize: 4 * 1024 * 1024,
  }) : new StreamableHTTPClientTransport(new URL(prepared.url), { fetch: prepared.fetch });
}

// Bound the catalog retained for the live tool registry.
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

async function connect(ctx: Context, entry: Installed, timeout: number, credentials: Credentials,
  rules: readonly OutboundHeaderRule[], disconnected: (id: string) => void, enableApps: boolean,
  bundled?: BundledMcpServer) {
  const client = new Client({ name: 'desktop-client', version: '1.0.0' }, {
    capabilities: enableApps ? { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [appMime] } } } : {},
  });
  const startup = new AbortController();
  const timer = setTimeout(() => startup.abort(), 8000);
  const disposers: (() => void)[] = [];
  const app: PanelApp = { id: entry.id, name: entry.name, tools: [] };
  const views = new Map<string, string>();
  const manual = new Map<string, string>();
  const callable = new Map<string, McpUiTool>();
  const leases = mcpAppLeases();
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
    const transport = bundled ? await bundled.connect() : externalTransport(entry, credentials, startup.signal, rules);
    await client.connect(transport, { timeout: 8000, signal: startup.signal });
    app.icons = readMcpAppIcons(client.getServerVersion()?.icons);
    let uiIcons: PanelApp['icons'];
    let toolIcons: PanelApp['icons'];
    const seen = new Set<string>();
    for (const tool of await listMcpTools(client, startup.signal)) {
      const nativeParameters = bundled?.nativeParameters.get(tool.name);
      const name = nativeParameters ? tool.name :
        ('mcp_' + (bundled ? entry.id : entry.name) + '_' + tool.name).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
      if (seen.has(name) || ctx.tools.get(name)) throw new Error('Duplicate tool');
      seen.add(name);
      const ui = tool._meta?.ui as { resourceUri?: unknown; visibility?: unknown } | undefined;
      const uri = ui?.resourceUri ?? tool._meta?.['ui/resourceUri'];
      const visible = (role: string) => ui?.visibility === undefined ||
        (Array.isArray(ui.visibility) && ui.visibility.includes(role));
      const fileTypes = visible('app') ? fileAppExtensions(tool._meta?.['openai/ui']) : [];
      const globalEntry = visible('app') && hasGlobalAppEntry(tool._meta?.['openai/ui']);
      const icons = readMcpAppIcons(tool.icons);
      if (enableApps && visible('app')) callable.set(tool.name, {
        name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations,
      });
      if (enableApps && typeof uri === 'string' && uri.startsWith('ui://') && uri.length <= 2048 &&
          (visible('model') || fileTypes.length || globalEntry)) {
        views.set(name, uri);
        if (globalEntry) {
          manual.set(name, tool.name);
          app.manualTools ??= [];
          app.manualTools.push({ name, label: tool.title || entry.name, description: tool.description?.slice(0, 500) ?? '', icons });
        }
        if (fileTypes.length) {
          app.fileTools ??= [];
          app.fileTools.push({ name, label: tool.title || entry.name, extensions: fileTypes, icons });
        }
      }
      if (!app.icons && !uiIcons) {
        if (views.has(name)) uiIcons = icons;
        else if (visible('model')) toolIcons ??= icons;
      }
      if (!visible('model')) continue;
      const viewKey = views.has(name) ? createHash('sha256')
        .update(JSON.stringify([scope(entry), entry.encrypted, tool.name, uri])).digest('hex') : undefined;
      app.tools.push({ name, label: tool.title || tool.name, description: tool.description?.slice(0, 500) ?? '',
        icons, ui: !!viewKey, viewKey });
      disposers.push(ctx.tools.register(defineTool({
        name,
        description: (tool.description || tool.name).slice(0, 1000),
        parameters: nativeParameters ?? { arguments: { type: 'object', additionalProperties: true, required: true,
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
          const input = nativeParameters ? args : args.arguments as Record<string, unknown>;
          signal.throwIfAborted();
          const result = await client.callTool({ name: tool.name, arguments: input }, undefined, { signal, timeout });
          if (result.isError) throw new Error('MCP tool failed');
          const first = Array.isArray(result.content) ? result.content[0] : undefined;
          const text = bundled && first?.type === 'text' && typeof first.text === 'string' ? first.text :
            JSON.stringify(result.structuredContent ?? result.content ?? []).slice(0, 65536);
          if (!viewKey) return text;
          const bounded = Buffer.byteLength(JSON.stringify([input, result])) <= (bundled?.presentationBytes ?? 65536);
          return JSON.stringify({ text, result: bounded ? result : undefined });
        },
      })));
    }
    app.icons ??= uiIcons ?? toolIcons;
    if (enableApps) for (const native of bundled?.nativeViews ?? []) {
      views.set(native.name, native.uri);
      app.tools.push({ name: native.name, viewKey: native.viewKey, description: native.description, label: entry.name, ui: true });
    }
    startup.signal.throwIfAborted();
    if (closed) throw new Error('MCP connection closed during startup');
    connected = true;
    ctx.effect(() => close, 'desktop.mcp');
    return {
      app,
      async load(launch: McpAppLaunch, events?: Promise<readonly SessionEvent[]>, readOnly = false, resultId?: string) {
        const { tool, seq, fileExtension } = launch;
        const uri = views.get(tool);
        const key = app.tools.find(item => item.name === tool)?.viewKey;
        const nativeView = bundled?.nativeViews?.some(item => item.name === tool);
        const fileAllowed = fileExtension && app.fileTools?.some(item => item.name === tool && item.extensions.includes(fileExtension));
        if (!uri || (fileExtension ? !fileAllowed || seq !== undefined :
          seq === undefined ? nativeView || !key && !manual.has(tool) : !key))
          throw new Error('Unknown app');
        let restored: ReturnType<typeof readView> | undefined;
        if (seq !== undefined && key && events) {
          const history = await events;
          restored = readView(history, seq, tool, key, nativeView || bundled?.nativeParameters.has(tool), resultId);
          if (bundled?.restoreView) restored = bundled.restoreView(restored, history, seq,
            (resultSeq, name, resultKey) => readView(history, resultSeq, name, resultKey, true));
        }
        if (seq !== undefined && !restored) throw new Error('Missing app result');
        const response = await client.readResource({ uri }, { timeout: 12000 });
        const resource = response.contents.find(item => item.uri === uri);
        if (!resource || resource.mimeType !== appMime) throw new Error('Invalid resource');
        const html = 'text' in resource ? resource.text : Buffer.from(resource.blob, 'base64').toString('utf8');
        if (!html || Buffer.byteLength(html) > 2 * 1024 * 1024) throw new Error('Invalid document');
        const launchName = !fileExtension && seq === undefined && bundled ? manual.get(tool) : undefined;
        if (launchName) {
          const result = await client.callTool({ name: launchName, arguments: {} }, undefined, { timeout });
          if (result.isError) throw new Error('MCP application launch failed');
          restored = { input: {}, result };
        }
        const ui = resource._meta?.ui as { csp?: { resourceDomains?: unknown } } | undefined;
        const domains = ui?.csp?.resourceDomains;
        const origin = bundled || entry.stdio ? undefined : new URL(entry.source).origin;
        const declared = Array.isArray(domains) && domains.some(value => value === origin || value === origin + '/');
        return { ...restored, html, server: entry.source, resourceUri: uri, readOnly,
          lease: readOnly ? undefined : leases.issue(launch),
          callable: readOnly ? [] : [...callable.keys()], tools: readOnly ? [] : [...callable.values()],
          resourceOrigin: declared ? origin : undefined };
      },
      async call(launch: McpAppLaunch, lease: string, name: string, args: Record<string, unknown>) {
        if (!views.has(launch.tool) || !callable.has(name) || !leases.accepts(launch, lease))
          throw new Error('Tool unavailable to app');
        const result = await client.callTool({ name, arguments: args }, undefined, { timeout });
        if (Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024) throw new Error('App result too large');
        return result;
      },
      async resource(launch: McpAppLaunch, lease: string, request: McpUiResourceRequest, resourceGrant?: string) {
        const uri = views.get(launch.tool);
        if (!uri || !leases.accepts(launch, lease)) throw new Error('Resource unavailable to app');
        if (request.method === 'resources/read') {
          if (typeof request.uri !== 'string' || !request.uri || request.uri.length > 2048 ||
              (request.uri !== uri && !leases.accepts(launch, resourceGrant, request.uri)))
            throw new Error('Resource unavailable to app');
          const response = await client.readResource({ uri: request.uri }, { timeout });
          const result = { contents: response.contents.filter(item => item.uri === request.uri) };
          if (Buffer.byteLength(JSON.stringify(result)) > 8 * 1024 * 1024) throw new Error('App resource too large');
          return { result };
        }
        if (request.cursor !== undefined && (typeof request.cursor !== 'string' || request.cursor.length > 2048))
          throw new Error('Invalid resource cursor');
        const params = request.cursor === undefined ? undefined : { cursor: request.cursor };
        const listable = !!client.getServerCapabilities()?.resources;
        if (request.method === 'resources/list') {
          const result = listable ? await client.listResources(params, { timeout }) : { resources: [] };
          if (Buffer.byteLength(JSON.stringify(result)) > 65536) throw new Error('App resource catalog too large');
          const grants = result.resources.filter(resource => resource.uri.length <= 2048)
            .map(resource => ({ uri: resource.uri, grant: leases.issue(launch, resource.uri) }));
          return { result, grants };
        }
        if (request.method !== 'resources/templates/list') throw new Error('Invalid resource request');
        const result = listable ? await client.listResourceTemplates(params, { timeout }) : { resourceTemplates: [] };
        if (Buffer.byteLength(JSON.stringify(result)) > 65536) throw new Error('App resource catalog too large');
        return { result };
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

export async function registerExtensions(ctx: Context, entries: Installed[],
  credentials: Credentials = {}, rules: readonly OutboundHeaderRule[] = [],
  timeout = runtimeSettingsDefaults.mcpToolTimeoutSeconds * 1000, localSkills?: LocalSkills,
  bundled: readonly BundledSkill[] = [], enableApps = true, bundledMcp?: BundledMcpServer) {
  const errors: string[] = [];
  const skills = entries.filter(row => row.kind === 'skill');
  const { listDiscoveredSkills, invalidSkills } = await installSkillTools(ctx, skills, localSkills, bundled);
  errors.push(...invalidSkills);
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
  async function mountMcp(entry: Installed, local?: BundledMcpServer) {
    try {
      return await connect(ctx, entry, timeout, credentials, rules, disconnected, enableApps, local);
    } catch {
      errors.push(entry.id);
    }
  }
  // Give built-in tools their stable public names before mounting importable bundles.
  const builtin = bundledMcp && await mountMcp(bundledMcp.entry, bundledMcp);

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
  const mcpEntries = entries.filter(entry => entry.kind === 'mcp');
  const connections = await Promise.all(mcpEntries.map(entry => mountMcp(entry)));
  for (const service of [builtin, ...connections]) {
    if (!service || errors.includes(service.app.id)) continue;
    appServices.set(service.app.id, service);
    if (enableApps && (service.app.tools.length || service.app.manualTools?.length || service.app.fileTools?.length))
      apps.push(service.app);
  }
  return { extensionErrors: errors, appServices, listDiscoveredSkills, apps,
    probeMcp: createMcpProbe(ctx, mcpEntries, credentials, rules),
    onMcpDisconnect(listener: () => void) {
      disconnectListeners.add(listener);
      return () => { disconnectListeners.delete(listener); };
    },
  };
}
