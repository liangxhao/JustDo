import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import type { AgentHarnessAttemptParamsV2 } from 'openclaw/plugin-sdk/agent-harness-runtime';
import {
  createAgentToolResultMiddlewareRunner,
  extractMessagingToolSend,
  extractMessagingToolSendResult,
  extractMessagingToolSourceReplyPayload,
  isDeliveredMessageToolOnlySourceReplyResult,
  isDeliveredMessagingToolResult,
  isDeliveredMessagingToolSendToCurrentSource,
  isMessagingTool,
  readEmbeddedMessageDeliveryFact,
  resolveAttemptFsWorkspaceOnly,
  runAgentHarnessAfterToolCallHook,
} from 'openclaw/plugin-sdk/agent-harness-runtime';
import {
  type AgentHarnessMessagingDeliveryFacts,
  collectAgentHarnessMessagingMediaUrls,
  createAgentHarnessToolExecutionBoundaryRegistry,
  recordAgentHarnessMessagingDelivery,
  runAgentHarnessToolInvocation,
} from 'openclaw/plugin-sdk/agent-harness-tool-runtime';
import { resolveSessionAgentId } from 'openclaw/plugin-sdk/agent-scope-runtime';
import { captureSessionEntryCurrentCheckAsync } from 'openclaw/plugin-sdk/session-binding-runtime';

import { startRunToolBridge } from './run-tool-bridge.js';
import { createRunToolGrant } from './run-tool-grant.js';

type HostToolSurface = Awaited<
  ReturnType<NonNullable<AgentHarnessAttemptParamsV2['hostCapabilities']['createToolSurfaceAsync']>>
>;
type HostToolResult = Awaited<ReturnType<HostToolSurface[number]['execute']>>;

/** The first supported boundary is full host execution with all native tools disabled. */
export async function prepareHostToolBridge(
  input: AgentHarnessAttemptParamsV2,
  generation: string,
  registerCleanup: (cleanup: () => Promise<void>) => void,
  assertRuntimePolicy: () => void = () => {},
) {
  const createTools = input.hostCapabilities.createToolSurfaceAsync;
  if (!createTools || !input.agentId || !input.sessionKey || !input.runId)
    throw new Error('The native host cannot prepare exact run tools.');
  const controller = new AbortController();
  const signal = input.abortSignal
    ? AbortSignal.any([input.abortSignal, controller.signal])
    : controller.signal;
  const assertActive = () => {
    assertRuntimePolicy();
    input.hostCapabilities.assertActive();
    signal.throwIfAborted();
  };
  assertActive();
  const invalidPolicy = 'This ACP harness currently requires the exact full local session policy.';
  if (input.permissionMode !== 'full' || input.sandbox?.enabled || input.requireWorkspaceOnly)
    throw new Error(invalidPolicy);
  const prepared = await captureSessionEntryCurrentCheckAsync({
    agentId: input.agentId,
    sessionKey: input.sessionKey,
    fields: ['permissionMode', 'sessionRoot'],
  });
  const { entry } = prepared;
  if (
    !entry ||
    entry.sessionId !== input.sessionId ||
    !(entry.lifecycleRevision === null || typeof entry.lifecycleRevision === 'string') ||
    entry.permissionMode !== 'full' ||
    entry.sessionRoot !== input.workspaceDir
  ) {
    prepared.release();
    throw new Error(invalidPolicy);
  }
  const revision = entry.lifecycleRevision;
  const assertCurrent = () => {
    assertActive();
    try {
      prepared.source();
    } catch (cause) {
      controller.abort();
      throw new Error('The admitted harness session policy changed.', { cause });
    }
  };
  const cleanups: Array<() => Promise<void>> = [];
  let grant: ReturnType<typeof createRunToolGrant> | undefined;
  let bridge: Awaited<ReturnType<typeof startRunToolBridge>> | undefined;
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      grant?.revoke();
      controller.abort();
      const results = await Promise.allSettled([
        ...(bridge ? [bridge.stop()] : []),
        ...cleanups.map(cleanup => Promise.resolve().then(cleanup)),
      ]);
      prepared.release();
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    })());
  // The attempt owner retains this callback even if construction fails midway.
  registerCleanup(stop);
  assertCurrent();
  const sessionKey = input.sessionKey.trim();
  const classificationSessionKey = input.sandboxSessionKey?.trim() || sessionKey;
  const classificationAgentId = resolveSessionAgentId({
    config: input.config,
    sessionKey: classificationSessionKey,
    agentId: input.sandboxAgentId,
    fallbackAgentId: classificationSessionKey === sessionKey ? input.agentId : undefined,
  });
  const workspaceOnly = resolveAttemptFsWorkspaceOnly({ config: input.config, sessionAgentId: input.agentId }) ||
    (classificationAgentId !== input.agentId && resolveAttemptFsWorkspaceOnly({
      config: input.config, sessionAgentId: classificationAgentId,
    }));
  const tools: HostToolSurface = input.disableTools
    ? []
    : await createTools(
        {
          config: input.config,
          agentId: input.agentId,
          policyAgentId: input.agentId,
          agentDir: input.agentDir,
          workspaceDir: input.workspaceDir,
          cwd: input.workspaceDir,
          sessionKey: input.sessionKey,
          sessionId: input.sessionId,
          runId: input.runId,
          modelProvider: input.provider,
          modelId: input.modelId,
          modelApi: input.model.api,
          modelHasVision: input.model.input?.includes('image'),
          sessionPermissionPolicy: { mode: 'full', root: input.workspaceDir },
          // An explicit full session policy otherwise wins over tools.fs.workspaceOnly.
          requireWorkspaceOnly: workspaceOnly ? true : undefined,
          exec: {
            ...input.execOverrides,
            config: input.config,
            scopeKey: `agent-runtime:${input.runId}`,
          },
          skillsSnapshot: input.skillsSnapshot,
          authProfileStore: input.toolAuthProfileStore ?? input.authProfileStore,
          messageProvider: input.messageProvider ?? input.messageChannel,
          messageChannel: input.messageChannel,
          messageTo: input.messageTo,
          messageThreadId: input.messageThreadId,
          agentAccountId: input.agentAccountId,
          senderId: input.senderId ?? undefined,
          senderIsOwner: input.senderIsOwner,
          memberRoleIds: input.memberRoleIds,
          trigger: input.trigger,
          currentChannelId: input.currentChannelId,
          currentMessagingTarget: input.currentMessagingTarget,
          currentThreadTs: input.currentThreadTs,
          sourceReplyDeliveryMode: input.sourceReplyDeliveryMode,
          inputProvenance: input.inputProvenance,
          trustedInternalHandoff: input.trustedInternalHandoff,
          runtimeToolAllowlist: input.toolsAllow,
          abortSignal: signal,
          oneShotCliRun: true,
          registerRunCleanup: cleanup => {
            cleanups.push(() => cleanup('agent-runtime-complete'));
          },
          // Compact Tool Search and Code Mode invoke catalog targets through
          // this public executor. Capture the actual target's native execution
          // receipt before its result is projected into a control envelope.
          toolSearchCatalogExecutor: invocation =>
            invokeTool({
              tool: {
                ...invocation.tool,
                // Catalog extension tools accept a fifth native context slot;
                // match the public catalog's default executor contract.
                execute: (id, args, signal, onUpdate) =>
                  invocation.tool.execute(id, args, signal, onUpdate, undefined as never),
              },
              toolName: invocation.toolName,
              arguments: invocation.input,
              toolCallId: invocation.toolCallId,
              signal: invocation.signal ?? signal,
              project: invocation.acceptResultBeforeProjection,
            }),
          allowGatewaySubagentBinding: input.allowGatewaySubagentBinding,
          delegationCapability: input.delegationCapability,
          requireExplicitMessageTarget: input.requireExplicitMessageTarget,
          disableMessageTool: input.disableMessageTool,
          ...(input.onToolResult
            ? {
                questionPrompt: {
                  send: input.onToolResult,
                  messageChannel: input.messageProvider ?? input.messageChannel,
                },
              }
            : {}),
        },
        { cwd: input.workspaceDir },
      );
  assertCurrent();
  const schemas = new AjvJsonSchemaValidator();
  const entries = new Map(
    tools.map(tool => [tool.name, { tool, validate: schemas.getValidator(tool.parameters) }]),
  );
  const boundaries = createAgentHarnessToolExecutionBoundaryRegistry();
  const delivery: AgentHarnessMessagingDeliveryFacts & {
    didDeliverSourceReplyViaMessageTool: boolean;
    sourceReplyDelivered?: true;
  } = {
    didSendViaMessagingTool: false,
    messagingToolSentTexts: [],
    messagingToolSentMediaUrls: [],
    messagingToolSentTargets: [],
    messagingToolSourceReplyPayloads: [],
    didDeliverSourceReplyViaMessageTool: false,
  };
  // This bridge executes OpenClaw-owned tools exclusively. Use their native
  // middleware scope; the external model runtime never executes native tools.
  const middleware = createAgentToolResultMiddlewareRunner({
    runtime: 'openclaw',
    agentId: input.agentId,
    sessionId: input.sessionId,
    sessionKey: input.sessionKey,
    runId: input.runId,
  });
  async function invokeTool(call: {
    tool: HostToolSurface[number] | undefined;
    toolName: string;
    toolCallId: string;
    arguments: unknown;
    signal: AbortSignal;
    validate?: (value: unknown) => void;
    project?: (result: HostToolResult) => Promise<HostToolResult>;
  }) {
    return runAgentHarnessToolInvocation({
      tool: call.tool,
      call: {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        arguments: call.arguments,
        cwd: input.workspaceDir,
      },
      runId: input.runId,
      signal: call.signal,
      boundaries,
      assertCurrent,
      validateArguments: call.validate,
      beforeSnapshotResult: ({ rawResult, rawIsError, executedArguments: args }) => {
        if (!isMessagingTool(call.toolName)) return;
        const details =
          rawResult.details && typeof rawResult.details === 'object'
            ? (rawResult.details as Record<string, unknown>)
            : undefined;
        const fact = readEmbeddedMessageDeliveryFact(details?.messageDelivery);
        const delivered = fact
          ? fact.status === 'settled' && (!rawIsError || fact.partialDelivery)
          : isDeliveredMessagingToolResult({
              toolName: call.toolName,
              args,
              result: rawResult,
              isError: rawIsError,
            });
        if (!delivered) return;
        const target = extractMessagingToolSend(call.toolName, args, {
          config: input.config,
          currentChannelId: input.currentChannelId,
          currentMessagingTarget: input.currentMessagingTarget,
          currentThreadId: input.currentThreadTs,
        });
        const confirmed = target ? extractMessagingToolSendResult(target, rawResult) : undefined;
        const sourceReply = isDeliveredMessageToolOnlySourceReplyResult({
          sourceReplyDeliveryMode: input.sourceReplyDeliveryMode,
          toolName: call.toolName,
          args,
          result: rawResult,
          isError: rawIsError,
          deliveryConfirmed: true,
          allowExplicitSourceRoute: isDeliveredMessagingToolSendToCurrentSource({
            send: confirmed,
            config: input.config,
            currentProvider: input.messageChannel ?? input.messageProvider,
            currentAccountId: input.agentAccountId,
            currentChannelId: input.currentChannelId,
            currentMessagingTarget: input.currentMessagingTarget,
            currentThreadId: input.currentThreadTs,
            sessionKey: input.sessionKey,
            deliveredPayload: rawResult,
          }),
        });
        if (sourceReply) delivery.didDeliverSourceReplyViaMessageTool = true;
        if (call.toolName === 'message' && fact?.sourceReplyDelivered)
          delivery.sourceReplyDelivered = true;
        // Preserve confirmed delivery before presentation middleware can erase
        // or replace it. Model prose can never manufacture these facts.
        recordAgentHarnessMessagingDelivery({
          facts: delivery,
          target: confirmed,
          sourceReplyPayload: extractMessagingToolSourceReplyPayload(rawResult),
          text:
            typeof args.message === 'string'
              ? args.message
              : typeof args.text === 'string'
                ? args.text
                : undefined,
          mediaUrls: collectAgentHarnessMessagingMediaUrls(args),
          sourceReplyFinal: sourceReply,
        });
      },
      applyMiddleware: event => middleware.applyToolResultMiddleware(event),
      onResult: async result => {
        await runAgentHarnessAfterToolCallHook({
          toolName: call.toolName,
          toolCallId: call.toolCallId,
          runId: input.runId,
          agentId: input.agentId,
          sessionKey: input.sessionKey,
          sessionId: input.sessionId,
          startArgs: result.executedArguments,
          result: result.result,
          startedAt: result.startedAt,
        });
        return call.project
          ? call.project(result.observerResult)
          : { ...result.observerResult, isError: result.isError };
      },
      onError: async failure => {
        await runAgentHarnessAfterToolCallHook({
          toolName: call.toolName,
          toolCallId: call.toolCallId,
          runId: input.runId,
          agentId: input.agentId,
          sessionKey: input.sessionKey,
          sessionId: input.sessionId,
          startArgs: failure.executedArguments,
          error: 'Host tool execution failed.',
          startedAt: failure.startedAt,
        });
        throw failure.error;
      },
    });
  }
  grant = createRunToolGrant({
    identity: {
      runId: input.runId,
      sessionKey: input.sessionKey,
      sessionId: input.sessionId,
      lifecycleRevision: revision,
      generation,
    },
    tools: tools.map(tool => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.parameters as Record<string, unknown>,
    })),
    signal,
    assertCurrent,
    invoke: async call => {
      const target = entries.get(call.toolName);
      const result = await invokeTool({
        ...call,
        tool: target?.tool,
        validate: value => {
          if (!target?.validate(value).valid) throw new Error('Invalid host tool input.');
        },
      });
      return {
        content: result.content,
        ...('isError' in result && result.isError === true ? { isError: true } : {}),
      };
    },
  });
  bridge = await startRunToolBridge(grant);
  return {
    ...bridge,
    grant,
    delivery,
    assertCurrent,
    stop,
  };
}
