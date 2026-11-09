import { expect, it } from 'vitest';

import { assertClaudeHarnessAdapter, enforceClaudeHarnessSessionPolicy } from './claude-policy.js';

const server = {
  name: 'runtime-tools',
  command: 'node',
  args: ['stdio-run-tools.mjs'],
  env: [{ name: 'AGENT_RUNTIME_TOOL_GRANT', value: 'opaque-run-grant' }],
};

it('restricts new and restored sessions to the same admitted MCP surface without native settings or tools', () => {
  for (const method of ['session/new', 'session/load', 'session/resume']) {
    const request = {
      cwd: '/project',
      mcpServers: [server],
      ...(method !== 'session/new' ? { sessionId: 'existing-thread' } : {}),
      _meta: {
        systemPrompt: 'role instructions',
        claudeCode: { options: { model: 'internal/model', settingSources: ['project', 'local'] } },
      },
    };
    const result = enforceClaudeHarnessSessionPolicy(method, request, server);
    expect(result._meta.claudeCode.options).toEqual({
      model: 'internal/model',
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
    expect(result._meta.disableBuiltInTools).toBe(true);
    expect(Reflect.get(result._meta, 'systemPrompt')).toBe('role instructions');
    expect(request._meta.claudeCode.options.settingSources).toEqual(['project', 'local']);
  }
});

it('rejects conflicting options, ambient credentials/hooks, and a different MCP grant', () => {
  for (const options of [
    { tools: ['Bash'] },
    { plugins: [{ path: '/other' }] },
    { settingSources: ['user'] },
    { strictMcpConfig: false },
    { env: { AUTH_TOKEN: 'secret' } },
    { hooks: {} },
    { allowedTools: ['Bash'] },
    { title: 'Uncontrolled title' },
    { settings: { disableAllHooks: false } },
  ]) {
    expect(() =>
      enforceClaudeHarnessSessionPolicy(
        'session/new',
        { cwd: '/project', mcpServers: [server], _meta: { claudeCode: { options } } },
        server,
      ),
    ).toThrow();
  }
  expect(() =>
    enforceClaudeHarnessSessionPolicy(
      'session/new',
      { cwd: '/project', mcpServers: [{ ...server, env: [] }] },
      server,
    ),
  ).toThrow('does not match');
  expect(() =>
    enforceClaudeHarnessSessionPolicy(
      'session/load',
      { cwd: '/project', mcpServers: [server] },
      server,
    ),
  ).toThrow('existing');
});

it('rejects an old or unknown adapter instead of applying a policy to another contract', () => {
  expect(() =>
    assertClaudeHarnessAdapter({
      name: '@agentclientprotocol/claude-agent-acp',
      version: '0.85.1',
    }),
  ).not.toThrow();
  for (const manifest of [
    { name: '@agentclientprotocol/claude-agent-acp', version: '0.79.0' },
    { name: 'unknown', version: '0.85.1' },
  ]) {
    expect(() => assertClaudeHarnessAdapter(manifest)).toThrow('locked ACP adapter');
  }
});
