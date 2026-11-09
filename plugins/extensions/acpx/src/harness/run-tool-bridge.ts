import http from 'node:http';
import path from 'node:path';

import { resolveAcpxPluginRoot } from '../plugin-root.mjs';
import type { createRunToolGrant } from './run-tool-grant.js';

type RunToolGrant = Pick<
  ReturnType<typeof createRunToolGrant>,
  'grantId' | 'listTools' | 'call' | 'revoke' | 'drain'
>;
const MAX_REQUEST_BYTES = 64 * 1024;

/** A loopback transport for one immutable run grant; it is never rebound. */
export async function startRunToolBridge(grant: RunToolGrant) {
  let closing = false;
  const server = http.createServer(async (request, response) => {
    const send = (status: number, value: unknown) => {
      response.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify(value));
    };
    if (closing || request.headers.authorization !== `Bearer ${grant.grantId}`) {
      send(403, { error: 'Run tool authority is unavailable.' });
      return;
    }
    try {
      if (request.method === 'GET' && request.url === '/tools') {
        send(200, { tools: grant.listTools(grant.grantId) });
        return;
      }
      if (request.method !== 'POST' || request.url !== '/call') {
        send(404, { error: 'Unknown run tool operation.' });
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        const buffer = Buffer.from(chunk);
        size += buffer.byteLength;
        if (size > MAX_REQUEST_BYTES) {
          send(413, { error: 'Run tool request is too large.' });
          return;
        }
        chunks.push(buffer);
      }
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid request.');
      const call = value as Record<string, unknown>;
      if (typeof call.requestId !== 'string' || typeof call.toolName !== 'string')
        throw new Error('Invalid request.');
      const result = await grant.call({
        grantId: grant.grantId,
        requestId: call.requestId,
        toolName: call.toolName,
        arguments: call.arguments as Record<string, unknown>,
      });
      send(200, { result });
    } catch {
      // A tool exception may contain task content or credentials. The native
      // invoker owns detailed errors; this transport reports only its boundary.
      send(409, { error: 'Run tool execution is unavailable or failed.' });
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 1_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Run tool bridge has no loopback address.');
  const endpoint = `http://127.0.0.1:${address.port}`;
  let stopping: Promise<void> | undefined;
  return {
    endpoint,
    mcpServer: {
      name: 'runtime-tools',
      command: process.execPath,
      args: [path.join(resolveAcpxPluginRoot(), 'scripts/stdio-run-tools.mjs')],
      env: [
        { name: 'AGENT_RUNTIME_TOOL_ENDPOINT', value: endpoint },
        { name: 'AGENT_RUNTIME_TOOL_GRANT', value: grant.grantId },
      ],
    },
    stop(): Promise<void> {
      return (stopping ??= (async () => {
        closing = true;
        grant.revoke();
        // closeAllConnections retires retained MCP HTTP clients. It does not
        // claim that an invoked tool has stopped: drain still joins its owner.
        server.closeAllConnections();
        const closed = new Promise<void>((resolve, reject) =>
          server.close(error => (error ? reject(error) : resolve())),
        );
        await Promise.all([closed, grant.drain()]);
      })());
    },
  };
}
