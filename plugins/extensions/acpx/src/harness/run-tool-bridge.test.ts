import { spawnSync } from 'node:child_process';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it, vi } from 'vitest';

import { startRunToolBridge } from './run-tool-bridge.js';
import { createRunToolGrant, type RunToolInvocation } from './run-tool-grant.js';

it('executes MCP in its captured host run and rejects the old grant at a new bridge', async () => {
  const invoke = vi.fn(async (_call: RunToolInvocation) => ({
    content: [{ type: 'text', text: 'delivered' }],
  }));
  const identity = {
    runId: 'original-run',
    sessionKey: 'agent:member:chat:test',
    sessionId: 'physical-session',
    lifecycleRevision: 'rev-one',
    generation: 'gateway-one',
  };
  const scope = createRunToolGrant({
    identity,
    tools: [{ name: 'sessions_send', inputSchema: { type: 'object' } }],
    signal: new AbortController().signal,
    assertCurrent: () => {},
    invoke,
  });
  const bridge = await startRunToolBridge(scope);
  const client = new Client({ name: 'harness-probe', version: '1' });
  const transport = new StdioClientTransport({
    command: bridge.mcpServer.command,
    args: bridge.mcpServer.args,
    env: Object.fromEntries(bridge.mcpServer.env.map(entry => [entry.name, entry.value])),
    stderr: 'pipe',
  });
  try {
    await client.connect(transport);
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['sessions_send']);
    expect(await client.callTool({ name: 'sessions_send', arguments: { target: 'peer' } })).toEqual(
      { content: [{ type: 'text', text: 'delivered' }] },
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][0].identity).toEqual(identity);
    expect(invoke.mock.calls[0][0].toolCallId).toMatch(/^runtime-tool-/);
    const next = createRunToolGrant({
      identity: { ...identity, runId: 'next-run' },
      tools: [],
      signal: new AbortController().signal,
      assertCurrent: () => {},
      invoke,
    });
    const successor = await startRunToolBridge(next);
    try {
      const denied = await fetch(`${successor.endpoint}/tools`, {
        headers: { authorization: `Bearer ${scope.grantId}` },
      });
      expect(denied.status).toBe(403);
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      await successor.stop();
    }
  } finally {
    await client.close();
    await bridge.stop();
  }
}, 20_000);

it('keeps the stdio proxy alive after null and primitive JSON requests', async () => {
  const scope = createRunToolGrant({
    identity: {
      runId: 'run',
      sessionKey: 'key',
      sessionId: 'sid',
      lifecycleRevision: null,
      generation: 'gen',
    },
    tools: [],
    signal: new AbortController().signal,
    assertCurrent: () => {},
    invoke: async () => ({ content: [] }),
  });
  const bridge = await startRunToolBridge(scope);
  try {
    const requests = [
      null,
      1,
      'text',
      { jsonrpc: '2.0', id: {}, method: 'ping' },
      { jsonrpc: '2.0', id: 9, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    ];
    const child = spawnSync(bridge.mcpServer.command, bridge.mcpServer.args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5_000,
      input: `${requests.map(value => JSON.stringify(value)).join('\n')}\n`,
      env: Object.fromEntries(bridge.mcpServer.env.map(entry => [entry.name, entry.value])),
    });
    expect(child.status).toBe(0);
    const results = child.stdout
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(results.slice(0, 4).every(result => result.error.code === -32600)).toBe(true);
    expect(results[4].id).toBe(9);
    expect(results[4].result.serverInfo.name).toBe('runtime-tools');
  } finally {
    await bridge.stop();
  }
});
