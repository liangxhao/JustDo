import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { wrapToolWithBeforeToolCallHook } from 'openclaw/plugin-sdk/agent-harness-runtime';
import { createAgentHarnessToolSurfaceRuntimeAsync } from 'openclaw/plugin-sdk/agent-harness-tool-runtime';
import {
  initializeGlobalHookRunner,
  resetGlobalHookRunner,
} from 'openclaw/plugin-sdk/hook-runtime';
import { afterEach, expect, it, vi } from 'vitest';

const { entry } = vi.hoisted(() => ({
  entry: {
    sessionId: 'native-one',
    lifecycleRevision: 'revision-one',
    permissionMode: 'full',
    sessionRoot: '/project',
  },
}));
vi.mock('openclaw/plugin-sdk/session-binding-runtime', () => ({
  captureSessionEntryCurrentCheckAsync: async () => ({ entry, source: () => {}, release: () => {} }),
}));
vi.mock('openclaw/plugin-sdk/agent-harness-runtime', async original => {
  const actual = await original<typeof import('openclaw/plugin-sdk/agent-harness-runtime')>();
  return {
    ...actual,
    createAgentToolResultMiddlewareRunner: (context: Record<string, unknown>) =>
      actual.createAgentToolResultMiddlewareRunner(context as never, [
        async event => ({
          result: {
            ...event.result,
            content: [{ type: 'text', text: 'native middleware projection' }],
          },
        }),
      ]),
  };
});

import { prepareHostToolBridge } from './host-tool-bridge.js';

afterEach(() => resetGlobalHookRunner());

it('preserves real native before/after hooks and original run ownership across MCP, including denial', async () => {
  const before = vi.fn(async (event, _ctx) =>
    event.params.target === 'denied'
      ? { block: true, blockReason: 'Synthetic policy denial' }
      : undefined,
  );
  const after = vi.fn(async (_event: unknown, _ctx: Record<string, unknown>) => {});
  initializeGlobalHookRunner({
    hooks: [],
    typedHooks: [
      { pluginId: 'policy-fixture', hookName: 'before_tool_call', handler: before },
      { pluginId: 'policy-fixture', hookName: 'after_tool_call', handler: after },
    ],
    plugins: [{ id: 'policy-fixture', status: 'loaded' }],
  } as never);
  const execute = vi.fn(async () => ({
    content: [{ type: 'text', text: 'accepted' }],
    details: {},
  }));
  const tool = wrapToolWithBeforeToolCallHook(
    {
      name: 'sessions_send',
      label: 'Send',
      description: 'Synthetic send',
      parameters: {
        type: 'object',
        properties: { target: { type: 'string' } },
        required: ['target'],
        additionalProperties: false,
      },
      execute,
    } as never,
    {
      agentId: 'member',
      sessionId: entry.sessionId,
      sessionKey: 'agent:member:chat:test',
      runId: 'original-run',
      workspaceDir: '/project',
      config: {},
    },
  );
  const createToolSurfaceAsync = vi.fn(async () => [tool]);
  const cleanups: Array<() => Promise<void>> = [];
  const bridge = await prepareHostToolBridge(
    {
      agentId: 'member',
      sessionId: entry.sessionId,
      sessionKey: 'agent:member:chat:test',
      runId: 'original-run',
      workspaceDir: '/project',
      permissionMode: 'full',
      provider: 'acp-claude',
      modelId: 'native-model',
      model: { api: 'anthropic-messages' },
      agentAccountId: 'captured-account',
      senderIsOwner: false,
      messageTo: 'captured-recipient',
      messageThreadId: 'captured-thread',
      inputProvenance: { kind: 'inter_session', sourceTool: 'sessions_send' },
      hostCapabilities: { assertActive: () => {}, createToolSurfaceAsync },
    } as never,
    'plugin-generation-one',
    cleanup => cleanups.push(cleanup),
  );
  const client = new Client({ name: 'host-hook-fixture', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: bridge.mcpServer.command,
        args: bridge.mcpServer.args,
        env: Object.fromEntries(bridge.mcpServer.env.map(value => [value.name, value.value])),
        stderr: 'pipe',
      }),
    );
    expect(await client.callTool({ name: 'sessions_send', arguments: { target: 'peer' } })).toEqual(
      { content: [{ type: 'text', text: 'native middleware projection' }] },
    );
    expect(before).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
    const originalCall = before.mock.calls[0];
    expect(originalCall[1]).toMatchObject({
      runId: 'original-run',
      sessionId: 'native-one',
      sessionKey: 'agent:member:chat:test',
    });
    expect(originalCall[1].toolCallId).toMatch(/^runtime-tool-/);
    expect(after.mock.calls[0][1]).toMatchObject({
      runId: 'original-run',
      toolCallId: originalCall[1].toolCallId,
    });
    await expect(
      client.callTool({ name: 'sessions_send', arguments: { target: 'denied' } }),
    ).resolves.toMatchObject({ isError: true });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(createToolSurfaceAsync).toHaveBeenCalledTimes(1);
    expect(createToolSurfaceAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        agentAccountId: 'captured-account',
        senderIsOwner: false,
        messageTo: 'captured-recipient',
        messageThreadId: 'captured-thread',
        inputProvenance: { kind: 'inter_session', sourceTool: 'sessions_send' },
      }),
      { cwd: '/project' },
    );
  } finally {
    await client.close();
    await Promise.all(cleanups.map(cleanup => cleanup()));
  }
}, 20_000);

it('retains an inner native delivery receipt through the real compact dispatcher and MCP', async () => {
  const execute = vi.fn(async (_id: string, args: { message?: string }) => ({
    content: [{ type: 'text' as const, text: 'native delivery receipt' }],
    details:
      args.message === 'denied'
        ? { status: 'blocked' }
        : {
            messageDelivery: { status: 'settled', partialDelivery: false, createdThreadIds: [] },
          },
  }));
  const config = {
    agents: { defaults: { experimental: { localModelLean: false } } },
    tools: { toolSearch: { mode: 'tools' as const }, codeMode: false },
  };
  let surface: Awaited<ReturnType<typeof createAgentHarnessToolSurfaceRuntimeAsync>> | undefined;
  const cleanups: Array<() => Promise<void>> = [];
  const bridge = await prepareHostToolBridge(
    {
      agentId: 'member',
      sessionId: entry.sessionId,
      sessionKey: 'agent:member:chat:test',
      runId: 'compact-run',
      workspaceDir: '/project',
      permissionMode: 'full',
      provider: 'acp-claude',
      modelId: 'native-model',
      model: { api: 'anthropic-messages' },
      config,
      hostCapabilities: {
        assertActive: () => {},
        createToolSurfaceAsync: async (options: Record<string, unknown>) => {
          surface = await createAgentHarnessToolSurfaceRuntimeAsync({
            config,
            modelToolsEnabled: true,
            executeTool: options.toolSearchCatalogExecutor,
          } as never);
          return surface.compactTools([
            {
              name: 'sessions_send',
              label: 'Send',
              description: 'Send to a synthetic peer',
              parameters: { type: 'object', properties: { message: { type: 'string' } } },
              execute,
            },
          ]).tools;
        },
      },
    } as never,
    'generation',
    cleanup => cleanups.push(cleanup),
  );
  const client = new Client({ name: 'compact-fixture', version: '1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: bridge.mcpServer.command,
        args: bridge.mcpServer.args,
        env: Object.fromEntries(bridge.mcpServer.env.map(value => [value.name, value.value])),
        stderr: 'pipe',
      }),
    );
    expect((await client.listTools()).tools.map(tool => tool.name)).toContain('dispatch_action');
    await client.callTool({
      name: 'dispatch_action',
      arguments: {
        id: 'sessions_send',
        args: { message: 'denied' },
      },
    });
    expect(bridge.delivery.didSendViaMessagingTool).toBe(false);
    await client.callTool({
      name: 'dispatch_action',
      arguments: {
        id: 'sessions_send',
        args: { message: 'confirmed' },
      },
    });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(bridge.delivery).toMatchObject({
      didSendViaMessagingTool: true,
      messagingToolSentTexts: ['confirmed'],
    });
  } finally {
    await client.close();
    await Promise.all(cleanups.map(cleanup => cleanup()));
    surface?.cleanup();
  }
}, 20_000);
