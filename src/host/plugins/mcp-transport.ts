import { dirname } from 'node:path';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { connection, environment, scope } from '../../node/plugins/mcp.js';
import type { RuntimeMcpServer } from '../../node/plugins/mcp-profile.js';
import type { OutboundHeaderRule } from '../../shared/network/outbound-headers.js';
import { oauthFetch } from './mcp-access.js';

export type Credentials = Record<string, { scope: string; value: string; reference?: string }>;

function prepareMcpTransport(entry: RuntimeMcpServer, credentials: Credentials, signal: AbortSignal,
  rules: readonly OutboundHeaderRule[]) {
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
    const savedValues = secret ? environment(secret) : undefined;
    let credentialValues = savedValues;
    if (entry.credentialEnvironment) {
      credentialValues = Object.fromEntries(entry.credentialEnvironment.map(name => {
        if (!savedValues || !Object.hasOwn(savedValues, name)) throw new Error('Missing MCP credentials');
        return [name, savedValues[name]];
      }));
    }
    return {
      kind: 'stdio' as const,
      options: {
        command, args: python ? ['-B', '-X', 'utf8', '-u', ...stdio.args] : stdio.args,
        cwd: stdio.cwd || dirname(node || python ? stdio.args[0] : command),
        env: entry.profileEnvironment ? { ...entry.profileEnvironment, ...credentialValues } : credentialValues,
      },
    };
  }
  const outboundHeaders = rules.find(rule => rule.target === source)?.headers ?? [];
  const fetchEndpoint: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    if ((request?.url ?? String(input)) !== source) throw new Error('Unexpected MCP endpoint');
    const requestSignal = init?.signal ?? request?.signal;
    const live = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
    live.throwIfAborted();
    const headers = new Headers(init?.headers ?? request?.headers);
    if (auth && secret) {
      if (auth === 'Bearer') headers.set('Authorization', 'Bearer ' + secret);
      else headers.set(auth, secret);
    }
    for (const [name, value] of Object.entries(entry.profileHeaders ?? {})) if (!headers.has(name)) headers.set(name, value);
    for (const { name, value } of outboundHeaders) if (!headers.has(name)) headers.set(name, value);
    if (authorized) {
      const body = init?.body === undefined && request?.body ? await request.text() : init?.body;
      return authorized({ method: request?.method, ...init, body, headers }, live);
    }
    return fetch(input, { ...init, headers, redirect: 'error', signal: live });
  };
  return { kind: 'http' as const, url: source, fetch: fetchEndpoint };
}

export function mcpTransport(entry: RuntimeMcpServer, credentials: Credentials, signal: AbortSignal,
  rules: readonly OutboundHeaderRule[], responseBudget?: number) {
  const prepared = prepareMcpTransport(entry, credentials, signal, rules);
  return prepared.kind === 'stdio' ? new StdioClientTransport({
    ...prepared.options, stderr: 'ignore', maxBufferSize: 4 * 1024 * 1024,
  }) : new StreamableHTTPClientTransport(new URL(prepared.url), {
    fetch: responseBudget === undefined ? prepared.fetch : limitResponses(prepared.fetch, responseBudget),
  });
}

function limitResponses(fetchEndpoint: typeof fetch, budget: number): typeof fetch {
  let remaining = budget;
  return async (input, init) => {
    const response = await fetchEndpoint(input, init);
    if (!response.body) return response;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, output) {
        remaining -= chunk.byteLength;
        if (remaining < 0) throw new Error('MCP probe response limit');
        output.enqueue(chunk);
      },
    }));
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}
