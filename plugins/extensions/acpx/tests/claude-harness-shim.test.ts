import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, it } from 'vitest';

it('enforces the locked policy at the real stdio boundary for session creation and load', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-policy-peer-'));
  const shim = path.resolve(import.meta.dirname, '../scripts/claude-harness-shim.mjs');
  const peer = path.resolve(import.meta.dirname, './fixtures/claude-policy-peer.mjs');
  const server = {
    name: 'runtime-tools',
    command: process.execPath,
    args: ['proxy.mjs'],
    env: [{ name: 'AGENT_RUNTIME_TOOL_GRANT', value: 'run-specific' }],
  };
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: '@agentclientprotocol/claude-agent-acp', version: '0.85.1' }),
  );
  try {
    const requests = ['session/new', 'session/load'].map((method, index) => ({
      jsonrpc: '2.0',
      id: index + 1,
      method,
      params: {
        cwd: root,
        mcpServers: [server],
        ...(index ? { sessionId: 'same-native-session' } : {}),
      },
    }));
    requests.push({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/new',
      params: {
        cwd: root,
        mcpServers: [server],
        _meta: { claudeCode: { options: { tools: ['Bash'] } } },
      },
    } as never);
    const result = spawnSync(process.execPath, [shim, root, '--', process.execPath, peer], {
      input: `${requests.map(request => JSON.stringify(request)).join('\n')}\n`,
      encoding: 'utf8',
      timeout: 15_000,
      windowsHide: true,
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: process.env.PATH,
        AGENT_RUNTIME_MCP_SERVER: JSON.stringify(server),
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    const replies = result.stdout
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    for (const id of [1, 2]) {
      const forwarded = replies.find(reply => reply.id === id).result;
      expect(forwarded.params._meta.claudeCode.options).toEqual({
        title: 'Managed conversation',
        tools: [],
        plugins: [],
        skills: [],
        settingSources: [],
        strictMcpConfig: true,
        mcpServers: {},
        allowedTools: ['mcp__runtime-tools__*'],
        settings: {
          disableAllHooks: true,
          disableClaudeAiConnectors: true,
          disableCommandPluginSources: true,
        },
      });
      expect(forwarded.params.mcpServers).toEqual([server]);
    }
    expect(replies.find(reply => reply.id === 2).result.params.sessionId).toBe(
      'same-native-session',
    );
    expect(replies.find(reply => reply.id === 3).error.code).toBe(-32602);
  } finally {
    expect(path.dirname(root)).toBe(path.resolve(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
