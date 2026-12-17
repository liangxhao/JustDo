import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ListToolsResultSchema, type Tool, type Prompt, type Resource } from '@modelcontextprotocol/sdk/types.js';
import type { RuntimeMcpServer } from '../../node/plugins/mcp-profile.js';
import type { Installed } from '../../node/plugins/store.js';
import type { OutboundHeaderRule } from '../../shared/network/outbound-headers.js';
import {
  maxMcpProbeResourceUriLength, mcpProbeResourceGrantLength, type McpProbe, type McpProbePrompt,
  type McpProbeResource, type McpProbeResourceResult, type McpProbeSection, type McpProbeTool,
} from '../../shared/protocol.js';
import { listMcpCatalog } from './mcp-catalog.js';
import { type Credentials, mcpTransport } from './mcp-transport.js';

const probeTimeoutMs = 10_000;
const probeResponseBytes = 4 * 1024 * 1024;
const resourcePreviewBytes = 2 * 1024 * 1024;

function serverLabel(value?: string) {
  return value?.replace(/\p{C}/gu, '').slice(0, 128).trim() || undefined;
}

function heading(item: { title?: string; description?: string }) {
  return { title: item.title, description: item.description };
}

function toolDetails(tool: Tool): McpProbeTool {
  return { name: tool.name, ...heading(tool), inputSchema: tool.inputSchema, outputSchema: tool.outputSchema };
}

function promptDetails(prompt: Prompt): McpProbePrompt {
  return {
    name: prompt.name, ...heading(prompt),
    arguments: prompt.arguments?.map(arg => ({
      name: arg.name, description: arg.description, required: arg.required,
    })),
  };
}

function resourceDetails(resource: Resource): McpProbeResource {
  return {
    name: resource.name, uri: resource.uri, ...heading(resource),
    mimeType: resource.mimeType, size: resource.size,
  };
}

async function optionalCatalog<Item>(supported: boolean, read: () => Promise<{ items: Item[]; truncated: boolean }>) {
  if (supported) {
    try { return { ...await read(), failed: false }; }
    catch { return { items: [], truncated: false, failed: true }; }
  }
  return { items: [], truncated: false, failed: false };
}

async function probeCatalog(client: Client, signal: AbortSignal): Promise<Pick<McpProbe,
  'tools' | 'prompts' | 'resources' | 'partial' | 'listFailures'>> {
  const capabilities = client.getServerCapabilities();
  const request = { signal, timeout: probeTimeoutMs };
  const tools = capabilities?.tools === undefined ? { items: [], truncated: false } : await listMcpCatalog(async cursor => {
    // Read tool definitions without compiling server-provided validation schemas.
    const response = await client.request({ method: 'tools/list', ...(cursor && { params: { cursor } }) },
      ListToolsResultSchema, request);
    return { items: response.tools.map(toolDetails), nextCursor: response.nextCursor };
  }, tool => tool.name);
  const [prompts, resources] = await Promise.all([
    optionalCatalog(capabilities?.prompts !== undefined, () => listMcpCatalog(async cursor => {
      const response = await client.listPrompts({ cursor }, request);
      return { items: response.prompts.map(promptDetails), nextCursor: response.nextCursor };
    }, prompt => prompt.name)),
    optionalCatalog(capabilities?.resources !== undefined, () => listMcpCatalog(async cursor => {
      const response = await client.listResources({ cursor }, request);
      return { items: response.resources.map(resourceDetails), nextCursor: response.nextCursor };
    }, resource => resource.uri)),
  ]);
  const partial: McpProbeSection[] = [];
  const listFailures: Exclude<McpProbeSection, 'tools'>[] = [];
  if (tools.truncated) partial.push('tools');
  if (prompts.truncated) partial.push('prompts');
  if (resources.truncated) partial.push('resources');
  if (prompts.failed) listFailures.push('prompts');
  if (resources.failed) listFailures.push('resources');
  return {
    tools: tools.items, prompts: prompts.items, resources: resources.items,
    ...(partial.length && { partial }), ...(listFailures.length && { listFailures }),
  };
}

function ownClose(transport: Transport) {
  const close = transport.close.bind(transport);
  let observe!: () => void;
  const observed = new Promise<void>(resolve => { observe = resolve; });
  transport.onclose = observe;
  async function finish() {
    const childStarted = transport instanceof StdioClientTransport && transport.pid !== null;
    await close();
    if (!childStarted) return;
    // The SDK can return immediately after sending SIGKILL.
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([observed, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('MCP probe cleanup deadline')), 1000).unref();
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  let closing: Promise<boolean> | undefined;
  const closeOnce = () => closing ??= finish().then(() => true, () => false);
  transport.close = async () => { await closeOnce(); };
  return closeOnce;
}

type OpenProbe = (signal: AbortSignal) => Transport | Promise<Transport>;
type ProbeConnectionResult<T> = { value: T; latencyMs: number } |
  { failure: 'connect' | 'list' | 'cleanup'; latencyMs: number };

async function withProbeConnection<T>(open: OpenProbe, parentSignal: AbortSignal,
  operation: (client: Client, signal: AbortSignal) => Promise<T>): Promise<ProbeConnectionResult<T>> {
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(probeTimeoutMs)]);
  const client = new Client({ name: 'desktop-mcp-probe', version: '1.0.0' });
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let close: (() => Promise<boolean>) | undefined;
  const abort = () => { void close?.(); };
  let stage: 'connect' | 'list' = 'connect';
  let result: ProbeConnectionResult<T>;
  try {
    signal.throwIfAborted();
    const transport = await open(signal);
    close = ownClose(transport);
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    await client.connect(transport, { signal, timeout: probeTimeoutMs });
    stage = 'list';
    const value = await operation(client, signal);
    parentSignal.throwIfAborted();
    result = { value, latencyMs: elapsed() };
  } catch {
    result = { latencyMs: elapsed(), failure: stage };
  } finally {
    signal.removeEventListener('abort', abort);
  }
  if (close && !await close()) return { latencyMs: result.latencyMs, failure: 'cleanup' };
  return result;
}

export function createMcpProbe(servers: readonly RuntimeMcpServer[], credentials: Credentials,
  rules: readonly OutboundHeaderRule[], bundled?: { entry: Installed; connect(): Promise<Transport> }) {
  const entries = new Map(servers.map(entry => [entry.id, entry]));
  const grantKey = randomBytes(32);
  const sign = (id: string, sessionId: string, uri: string) =>
    createHmac('sha256', grantKey).update(JSON.stringify([id, sessionId, uri])).digest();

  function connection(id: string): OpenProbe {
    if (bundled?.entry.enabled && bundled.entry.id === id) return () => bundled.connect();
    const entry = entries.get(id);
    if (!entry) throw new Error('MCP connection unavailable');
    return live => mcpTransport(entry, credentials, live, rules, probeResponseBytes);
  }

  async function probeMcp(id: string, sessionId: string, signal: AbortSignal): Promise<McpProbe> {
    const result = await withProbeConnection(connection(id), signal, async (client, live) => {
      const catalog = await probeCatalog(client, live);
      const info = client.getServerVersion();
      return {
        ...catalog,
        serverName: serverLabel(info?.name),
        serverVersion: serverLabel(info?.version),
        instructions: client.getInstructions()?.slice(0, 16_384).trim() || undefined,
      };
    });
    if ('failure' in result) return { status: 'unavailable', tools: [], ...result };
    const { value, latencyMs } = result;
    const resources = value.resources?.map(resource => resource.uri && resource.uri.length <= maxMcpProbeResourceUriLength
      ? { ...resource, readGrant: sign(id, sessionId, resource.uri).toString('hex') } : resource);
    return { status: 'ok', latencyMs, ...value, resources };
  }

  async function readMcpProbeResource(id: string, sessionId: string, uri: string, grant: string,
    signal: AbortSignal): Promise<McpProbeResourceResult> {
    if (!uri || uri.length > maxMcpProbeResourceUriLength || grant.length !== mcpProbeResourceGrantLength ||
        !/^[a-f0-9]+$/.test(grant) ||
        !timingSafeEqual(sign(id, sessionId, uri), Buffer.from(grant, 'hex'))) return { status: 'unavailable' };
    const result = await withProbeConnection(connection(id), signal, async (client, live): Promise<McpProbeResourceResult> => {
      if (client.getServerCapabilities()?.resources === undefined) return { status: 'unavailable' };
      const response = await client.readResource({ uri }, { signal: live, timeout: probeTimeoutMs });
      const contents = response.contents.map(item => ({
        uri: item.uri, mimeType: item.mimeType,
        ...('text' in item ? { text: item.text } : { blob: item.blob }),
      }));
      const preview = { status: 'ok', contents } as const;
      return Buffer.byteLength(JSON.stringify(preview)) <= resourcePreviewBytes ? preview : { status: 'too-large' };
    });
    return 'value' in result ? result.value : { status: 'unavailable' };
  }

  return { probeMcp, readMcpProbeResource };
}
