import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';

import { mcpToolAppResourceUri } from '../../../shared/plugins/mcpAppCapabilities';
import { mainProcessMcpProbeFetch } from '../../core/network/mainProcessFetch';
import { applyDependencyManagerConfigEnv } from '../../core/runtime/dependencyManagerConfig';
import { appendPythonRuntimeToEnv } from '../../core/runtime/pythonRuntime';
import { WindowsMcpProbeStdioTransport } from './mcpProbeStdioTransport';
import type { McpServerRecord } from './mcpStore';

const MCP_PROBE_TIMEOUT_MS = 8_000;
const MCP_PROBE_REQUEST_TIMEOUT_MS = 3_000;
const MCP_PROBE_CATALOG_TIMEOUT_MS = 12_000;
const MCP_PROBE_CATALOG_MAX_PAGES = 128;
const MCP_PROBE_CATALOG_MAX_ITEMS = 16_384;
const MCP_PROBE_CATALOG_MAX_BYTES = 10 * 1024 * 1024;

export interface McpProbeTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  [key: string]: unknown;
}

export interface McpProbeResource {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
  [key: string]: unknown;
}

export interface McpResourceContent {
  uri?: string;
  mimeType?: string;
  text?: string;
  blob?: string;
  [key: string]: unknown;
}

export interface McpReadResourceResult {
  contents: McpResourceContent[];
}

export interface McpProbePrompt {
  name: string;
  title?: string;
  description?: string;
  arguments?: Array<{
    name: string;
    description?: string;
    required?: boolean;
  }>;
  [key: string]: unknown;
}

export interface McpProbeResult {
  available: boolean;
  serverName?: string;
  serverVersion?: string;
  instructions?: string;
  capabilities?: {
    tools: boolean;
    resources: boolean;
    prompts: boolean;
  };
  tools: McpProbeTool[];
  resources: McpProbeResource[];
  prompts: McpProbePrompt[];
  latencyMs: number;
  error?: string;
}

type McpProbeListKind = 'tools' | 'resources' | 'prompts';

const isMethodNotFoundError = (error: unknown): boolean => {
  if (error && typeof error === 'object' && 'code' in error) {
    return (error as { code?: unknown }).code === ErrorCode.MethodNotFound;
  }
  const message = String(error);
  return message.includes('-32601') || /method not found/i.test(message);
};

const toErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  return String(error);
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const listBestEffort = async <T>(
  listKind: McpProbeListKind,
  deadline: number,
  listPage: (cursor: string | undefined, timeout: number) => Promise<{ items: T[]; nextCursor?: string }>,
): Promise<T[]> => {
  const items: T[] = [];
  const seenCursors = new Set<string>();
  let bytes = 0;
  let cursor: string | undefined;
  try {
    for (let pageNumber = 0; pageNumber < MCP_PROBE_CATALOG_MAX_PAGES; pageNumber += 1) {
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) break;
      const page = await listPage(cursor, Math.min(remaining, MCP_PROBE_REQUEST_TIMEOUT_MS));
      if (performance.now() >= deadline || items.length + page.items.length > MCP_PROBE_CATALOG_MAX_ITEMS) break;
      bytes += Buffer.byteLength(JSON.stringify(page));
      if (bytes > MCP_PROBE_CATALOG_MAX_BYTES) break;
      items.push(...page.items);
      if (!page.nextCursor) return items;
      if (seenCursors.has(page.nextCursor)) break;
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  } catch (error) {
    if (!isMethodNotFoundError(error)) console.warn(`[McpProbe] ${listKind} listing request failed`);
    return [];
  }
  console.warn(`[McpProbe] ${listKind} listing reached its deadline or catalog limits`);
  return [];
};

class ProbeStdioTransport extends StdioClientTransport {
  private closePromise?: Promise<void>;

  override close(): Promise<void> {
    // The SDK can start closing on initialization failure before the probe's finally runs.
    return this.closePromise ??= super.close();
  }
}

class ProbeMcpClient extends Client {
  override close(): Promise<void> {
    const closing = super.close();
    // Client.connect starts a background close on initialization failure.
    void closing.catch(() => {});
    return closing;
  }
}

const createTransport = (
  server: McpServerRecord,
  transportFetch?: FetchLike,
  getRuntimeRoot?: () => string | null,
): Transport => {
  if (server.transportType === 'stdio') {
    if (!server.command) {
      throw new Error('stdio MCP server command is required');
    }
    const env = { ...getDefaultEnvironment() };
    appendPythonRuntimeToEnv(env);
    applyDependencyManagerConfigEnv(env);
    Object.assign(env, server.env ?? {});
    const parameters = { command: server.command, args: server.args ?? [], env, stderr: 'ignore' } as const;
    const runtimeRoot = process.platform === 'win32' ? getRuntimeRoot?.() : undefined;
    return runtimeRoot ? new WindowsMcpProbeStdioTransport(runtimeRoot, parameters) : new ProbeStdioTransport(parameters);
  }

  if (!server.url) {
    throw new Error('MCP server URL is required');
  }

  const requestInit = {
    headers: server.headers ?? {},
  };
  const url = new URL(server.url);
  if (server.transportType === 'sse') {
    return new SSEClientTransport(url, {
      eventSourceInit: {
        fetch: transportFetch ?? fetch,
      },
      requestInit,
      fetch: transportFetch,
    });
  }

  return new StreamableHTTPClientTransport(url, {
    requestInit,
    fetch: transportFetch,
  });
};

const compactImplementationVersion = (version: { name?: string; version?: string } | undefined) => {
  if (!version) return {};
  return {
    serverName: version.name,
    serverVersion: version.version,
  };
};

const withMcpConnection = async <T>(client: Client, transport: Transport, run: () => Promise<T>): Promise<T> => {
  try {
    await withTimeout(client.connect(transport), MCP_PROBE_TIMEOUT_MS, 'MCP connection');
    return await run();
  } finally {
    const closing = transport.close();
    if (transport instanceof WindowsMcpProbeStdioTransport) await closing;
    else await closing.catch(() => console.warn('[McpProbe] SDK transport close failed'));
  }
};

export const probeMcpServer = async (
  server: McpServerRecord,
  getRuntimeRoot?: () => string | null,
): Promise<McpProbeResult> => {
  const startedAt = Date.now();
  const client = new ProbeMcpClient({ name: 'justdo-mcp-probe', version: '1.0.0' });

  try {
    const transport = createTransport(server, mainProcessMcpProbeFetch, getRuntimeRoot);
    return await withMcpConnection(client, transport, async () => {
      await client.ping({ timeout: MCP_PROBE_REQUEST_TIMEOUT_MS });

      const deadline = performance.now() + MCP_PROBE_CATALOG_TIMEOUT_MS;
      const [tools, resources, prompts] = await Promise.all([
        listBestEffort('tools', deadline, async (cursor, timeout) => {
          // The probe only presents tool metadata. listTools() also compiles output validators.
          const page = await client.request({
            method: 'tools/list',
            params: cursor === undefined ? undefined : { cursor },
          }, ListToolsResultSchema, { timeout });
          return {
            items: page.tools.map(tool => ({
              name: tool.name,
              title: tool.title,
              description: tool.description,
              inputSchema: tool.inputSchema,
              outputSchema: tool.outputSchema,
              uiResourceUri: mcpToolAppResourceUri(tool),
            })),
            nextCursor: page.nextCursor,
          };
        }),
        listBestEffort('resources', deadline, async (cursor, timeout) => {
          const page = await client.listResources(cursor === undefined ? undefined : { cursor }, { timeout });
          return {
            items: page.resources.map(resource => ({ ...resource })),
            nextCursor: page.nextCursor,
          };
        }),
        listBestEffort('prompts', deadline, async (cursor, timeout) => {
          const page = await client.listPrompts(cursor === undefined ? undefined : { cursor }, { timeout });
          return {
            items: page.prompts.map(prompt => ({ ...prompt })),
            nextCursor: page.nextCursor,
          };
        }),
      ]);

      return {
        available: true,
        ...compactImplementationVersion(client.getServerVersion()),
        instructions: client.getInstructions(),
        capabilities: {
          tools: Boolean(client.getServerCapabilities()?.tools),
          resources: Boolean(client.getServerCapabilities()?.resources),
          prompts: Boolean(client.getServerCapabilities()?.prompts),
        },
        tools,
        resources,
        prompts,
        latencyMs: Date.now() - startedAt,
      };
    });
  } catch (error) {
    return {
      available: false,
      tools: [],
      resources: [],
      prompts: [],
      latencyMs: Date.now() - startedAt,
      error: toErrorMessage(error),
    };
  }
};

export const readMcpResource = async (
  server: McpServerRecord,
  uri: string,
  getRuntimeRoot?: () => string | null,
): Promise<McpReadResourceResult> => {
  const client = new ProbeMcpClient({ name: 'justdo-mcp-resource-reader', version: '1.0.0' });
  const transport = createTransport(server, undefined, getRuntimeRoot);
  return await withMcpConnection(client, transport, async () => {
    const result = await client.readResource({ uri }, { timeout: MCP_PROBE_REQUEST_TIMEOUT_MS });
    return {
      contents: result.contents.map(content => ({ ...content })),
    };
  });
};
