// Deliberately small MCP stdio proxy. Tool execution stays in the owning run.
import readline from 'node:readline';

const endpoint = process.env.AGENT_RUNTIME_TOOL_ENDPOINT;
const grant = process.env.AGENT_RUNTIME_TOOL_GRANT;
const parsed = endpoint ? new URL(endpoint) : undefined;
if (
  !parsed ||
  parsed.protocol !== 'http:' ||
  parsed.hostname !== '127.0.0.1' ||
  parsed.username ||
  parsed.password ||
  !grant
) {
  throw new Error('The run tool proxy requires its private loopback authority.');
}
const controllers = new Map();
const send = value => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
const request = async (route, options = {}) => {
  const response = await fetch(new URL(route, parsed), {
    ...options,
    headers: { authorization: `Bearer ${grant}`, 'content-type': 'application/json' },
  });
  if (!response.ok) throw new Error('Run tool authority is unavailable.');
  return response.json();
};
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', async line => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ id: null, error: { code: -32700, message: 'Invalid JSON.' } });
    return;
  }
  if (
    !message ||
    typeof message !== 'object' ||
    Array.isArray(message) ||
    message.jsonrpc !== '2.0' ||
    typeof message.method !== 'string' ||
    (message.id !== undefined && typeof message.id !== 'string' && typeof message.id !== 'number')
  ) {
    send({ id: null, error: { code: -32600, message: 'Invalid JSON-RPC request.' } });
    return;
  }
  if (message.method === 'notifications/cancelled') {
    controllers.get(message.params?.requestId)?.abort();
    return;
  }
  if (message.id === undefined) return;
  try {
    switch (message.method) {
      case 'initialize':
        send({
          id: message.id,
          result: {
            protocolVersion: message.params?.protocolVersion ?? '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'runtime-tools', version: '1' },
          },
        });
        break;
      case 'ping':
        send({ id: message.id, result: {} });
        break;
      case 'tools/list':
        send({ id: message.id, result: await request('/tools') });
        break;
      case 'tools/call': {
        if (controllers.has(message.id)) throw new Error('Duplicate active request.');
        const controller = new AbortController();
        controllers.set(message.id, controller);
        try {
          const response = await request('/call', {
            method: 'POST',
            signal: controller.signal,
            body: JSON.stringify({
              requestId: String(message.id),
              toolName: message.params?.name,
              arguments: message.params?.arguments ?? {},
            }),
          });
          send({ id: message.id, result: response.result });
        } finally {
          controllers.delete(message.id);
        }
        break;
      }
      default:
        send({ id: message.id, error: { code: -32601, message: 'Unknown MCP method.' } });
    }
  } catch {
    send({
      id: message.id,
      error: { code: -32000, message: 'Run tool authority is unavailable or execution failed.' },
    });
  }
});
input.on('close', () => {
  for (const controller of controllers.values()) controller.abort();
  process.exit(0);
});
