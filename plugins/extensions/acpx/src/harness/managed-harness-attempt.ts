// Ordinary-session ACP attempt projection, adapted from the locked OpenClaw
// 157d8c2bc3ea2fa183afdc11088e69690bf8e64e ACPX implementation. The caller owns
// the per-run transport, enforced native policy, host tools and their cleanup.
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import type {
  AcpPermissionHandler,
  AcpRuntimeTurnInput as AcpxRuntimeTurnInput,
} from 'acpx/runtime';
import { consumeAcpTurnStream } from 'openclaw/plugin-sdk/acp-runtime';
import {
  type AgentHarnessAttemptParamsV2,
  type AgentMessage,
  buildBootstrapContextForFiles,
  clearActiveEmbeddedRun,
  type EmbeddedRunAttemptResult,
  emitAgentEvent,
  getAgentHarnessHookRunner,
  resolveAgentHarnessBeforePromptBuildResult,
  resolveBootstrapFilesForRun,
  setActiveEmbeddedRun,
} from 'openclaw/plugin-sdk/agent-harness-runtime';
import { createNativeSessionBindingAuthority } from 'openclaw/plugin-sdk/agent-harness-session-runtime';
import type { AgentHarnessMessagingDeliveryFacts } from 'openclaw/plugin-sdk/agent-harness-tool-runtime';
import { resolveAgentWorkspaceDir } from 'openclaw/plugin-sdk/agent-runtime';
import { buildSessionContext, SessionManager } from 'openclaw/plugin-sdk/agent-sessions';
import { resolveStorePath } from 'openclaw/plugin-sdk/session-store-runtime';
import { appendSessionTranscriptMessageByIdentityStrict } from 'openclaw/plugin-sdk/session-transcript-runtime';

import type { AcpRuntimeHandle, AcpRuntimeTurnInput } from '../../runtime-api.js';
import { appendRunToolHistory } from '../run-tool-history.js';
import type { createRunToolProgress } from '../run-tool-progress.js';
import type { CompleteAcpxRuntime } from '../runtime-proxy.js';
import type { ManagedInputDisposition } from './input-disposition.js';
import { MANAGED_AGENT_DEFINITIONS, type ManagedAcpTarget } from './managed-targets.js';

export async function runManagedAcpHarnessAttempt(params: {
  input: AgentHarnessAttemptParamsV2;
  runtime: CompleteAcpxRuntime;
  agent: ManagedAcpTarget;
  harnessId: string;
  label: string;
  assertCurrent: () => void;
  toolProgress?: Pick<ReturnType<typeof createRunToolProgress>, 'observe' | 'history'> & {
    isCurrent: () => boolean;
  };
  onSubmissionStarted?: () => void;
  onNativeSubmissionSettled?: (clear: () => void) => void;
  inputDispositions?: ManagedInputDisposition;
}): Promise<Omit<EmbeddedRunAttemptResult, keyof AgentHarnessMessagingDeliveryFacts>> {
  const { input, runtime } = params;
  if (!input.agentId || !input.sessionKey) {
    throw new Error('ACP chat requires an owned OpenClaw session');
  }
  const agentId = input.agentId;
  const sessionKey = input.sessionKey;
  const controller = new AbortController();
  const signal = input.abortSignal
    ? AbortSignal.any([controller.signal, input.abortSignal])
    : controller.signal;
  const eventGate = { open: !signal.aborted };
  const stopDelivery = () => {
    eventGate.open = false;
  };
  const assertActive = () => {
    signal.throwIfAborted();
    params.assertCurrent();
  };
  const transcript = {
    agentId,
    sessionKey,
    sessionId: input.sessionId,
    storePath: resolveStorePath(input.config?.session?.store, { agentId }),
  };
  const recorder = input.userTurnTranscriptRecorder;
  if (!recorder) {
    throw new Error('ACP chat requires its admitted transcript recorder');
  }
  let handle: AcpRuntimeHandle | undefined;
  let text = '';
  let reasoning = '';
  let started = false;
  let settled = false;
  let timedOut = false;
  let denied = false;
  let failure: unknown;
  let cancelled = false;
  let terminalAnchor: EmbeddedRunAttemptResult['contextEngineTerminalAnchor'];
  let assistant: Extract<AgentMessage, { role: 'assistant' }> | undefined;
  let assistantIdempotencyKey: string | undefined;
  const toolMetas: EmbeddedRunAttemptResult['toolMetas'] = [];
  let messages: AgentMessage[] = [];
  let failureSource: 'prompt' | 'hook:before_agent_run' = 'prompt';
  const hooks = getAgentHarnessHookRunner();
  const inputIdentity = { agentId, sessionKey, sessionId: input.sessionId, runId: input.runId };
  let clearInputDisposition: (() => void) | undefined;
  let clearNativeSubmission: (() => void) | undefined;
  const activeRun = {
    kind: 'embedded' as const,
    runId: input.runId,
    toolAuthorityFingerprint: input.toolAuthorityFingerprint,
    queueMessage: async () => {
      throw new Error(`${params.label} does not support live message injection`);
    },
    isStreaming: () => started && !settled,
    isAborted: () => signal.aborted,
    isCompacting: () => false,
    cancel: () => controller.abort(),
    abort: () => controller.abort(),
    sourceReplyDeliveryMode: input.sourceReplyDeliveryMode,
  };
  let activeRegistered = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  assertActive();
  try {
    setActiveEmbeddedRun(input.sessionId, activeRun, sessionKey, input.sessionFile, agentId);
    activeRegistered = true;
    input.replyOperation?.attachBackend(activeRun);
    signal.addEventListener('abort', stopDelivery, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      input.onAttemptTimeout?.(new Error('ACP turn timed out'));
      controller.abort();
    }, input.timeoutMs);
    timer.unref();
    failureSource = 'hook:before_agent_run';
    params.inputDispositions?.assertClear(inputIdentity);
    if (hooks?.hasHooks('before_agent_run')) {
      if (!params.inputDispositions) throw new Error('Native input disposition custody is unavailable.');
      clearInputDisposition = params.inputDispositions.prepare(inputIdentity);
    }
    // This accepted turn owns its pending transcript fence. Commit it before
    // opening context so a reader cannot wait on the same uncommitted input.
    await recorder.persistApproved({ expectedSessionId: input.sessionId });
    assertActive();
    const admission = recorder.getAdmissionReceipt();
    if (recorder.isBlocked() || !recorder.hasPersisted() || !admission) {
      throw new Error('ACP input was not admitted to its transcript');
    }
    const sessionContext = await SessionManager.openModelContextAsync(transcript, {
      cwd: input.workspaceDir,
      signal,
    });
    const entries = sessionContext.getBranch();
    assertActive();
    const blockedAdmissionIds = new Set(entries.flatMap(entry => {
      if (entry.type !== 'message' || entry.message.role !== 'user') return [];
      const metadata = Reflect.get(entry.message, '__openclaw');
      if (!metadata || typeof metadata !== 'object') return [];
      const block = Reflect.get(metadata, 'beforeAgentRunBlocked');
      if (!block || typeof block !== 'object') return [];
      const id = Reflect.get(block, 'admittedUserEntryId');
      return typeof id === 'string' && id ? [id] : [];
    }));
    messages = buildSessionContext(entries.filter(entry => !blockedAdmissionIds.has(entry.id))).messages;
    // Native role files belong to the canonical agent home. Project rules and
    // tool custody still belong to this session's admitted project root. Reload
    // both each turn so a restored native conversation cannot freeze old rules.
    const roleHome = resolveAgentWorkspaceDir(input.config ?? {}, agentId);
    const injectionMode =
      input.config?.agents?.entries?.[agentId]?.contextInjection ??
      input.config?.agents?.defaults?.contextInjection;
    const bootstrap = await Promise.all(
      (injectionMode === 'never' ? [] : [...new Set([roleHome, input.workspaceDir])]).map(
        async workspaceDir => {
          const files = await resolveBootstrapFilesForRun({
            workspaceDir,
            config: input.config,
            sessionKey,
            sessionId: input.sessionId,
            agentId,
            bootstrapUserProfileId: input.bootstrapUserProfileId,
            chatType: input.chatType,
            contextMode: input.bootstrapContextMode,
            runKind: input.bootstrapContextRunKind,
          });
          // Match native layering: all filtered canonical role files, followed
          // only by the execution project's root AGENTS.md, never project memory
          // or another project-local persona.
          return workspaceDir === roleHome
            ? files
            : files.filter(
                file =>
                  !file.missing &&
                  path.resolve(file.path) === path.join(path.resolve(workspaceDir), 'AGENTS.md'),
              );
        },
      ),
    );
    const contextFiles = buildBootstrapContextForFiles(bootstrap.flat(), {
      config: input.config,
      agentId,
    });
    const hookContext = {
      runId: input.runId,
      agentId,
      sessionId: input.sessionId,
      sessionKey,
      workspaceDir: input.workspaceDir,
      config: input.config,
      trigger: input.trigger,
      modelProviderId: input.provider,
      modelId: input.modelId,
      inputProvenance: input.inputProvenance,
      messageProvider: input.messageProvider ?? input.messageChannel,
      channel: input.messageChannel,
      accountId: input.agentAccountId,
      channelId: input.currentChannelId,
      senderId: input.senderId ?? undefined,
    };
    const built = await resolveAgentHarnessBeforePromptBuildResult({
      prompt: input.prompt,
      currentUserMessage: recorder.getPersistedMessage?.(),
      currentInboundContext: input.currentInboundContext,
      messages,
      developerInstructions: [
        ...contextFiles.map(file => `${file.path}\n${file.content}`),
        input.extraSystemPrompt,
      ]
        .filter(Boolean)
        .join('\n\n'),
      ctx: hookContext,
      bootstrapContextRunKind: input.bootstrapContextRunKind,
    });
    if (hooks?.hasHooks('before_agent_run')) {
      assertActive();
      failureSource = 'hook:before_agent_run';
      const gate = await hooks.runBeforeAgentRun({
        prompt: built.prompt,
        systemPrompt: built.developerInstructions,
        messages: structuredClone(messages),
        channelId: input.currentChannelId,
        accountId: input.agentAccountId,
        senderId: input.senderId ?? undefined,
        senderIsOwner: input.senderIsOwner,
      }, hookContext).catch(() => ({ pluginId: 'before_agent_run', decision: { outcome: 'block' as const, reason: 'Hook failed.' } }));
      assertActive();
      if (gate !== undefined && (!gate || gate.decision?.outcome !== 'pass')) {
        // Native gate reasons are internal. Persist only the same public block
        // disposition used by the native runner, never external model input.
        const blockedBy = typeof gate?.pluginId === 'string' && gate.pluginId.trim()
          ? gate.pluginId.trim() : 'before_agent_run';
        const message = `Your message could not be sent: blocked by ${blockedBy}`;
        const disposition = await appendSessionTranscriptMessageByIdentityStrict({
          ...transcript, config: input.config, runId: input.runId, updateMode: 'inline',
          message: { role: 'user', content: [{ type: 'text', text: message }], timestamp: Date.now(),
            idempotencyKey: `hook-block:before_agent_run:user:${input.runId}`,
            __openclaw: { beforeAgentRunBlocked: { blockedBy, blockedAt: Date.now(),
              admittedUserEntryId: admission.entryId } } },
          preparation: { source: createNativeSessionBindingAuthority([], assertActive).assertLegacyCurrent },
        }).catch(() => undefined);
        if (disposition?.kind === 'result') {
          const committed = Reflect.get(disposition.result.message, '__openclaw');
          const block = committed && typeof committed === 'object' ? Reflect.get(committed, 'beforeAgentRunBlocked') : undefined;
          if (block && typeof block === 'object' && Reflect.get(block, 'admittedUserEntryId') === admission.entryId)
            clearInputDisposition?.();
        }
        throw new Error(message);
      }
      failureSource = 'prompt';
    }
    clearInputDisposition?.();
    failureSource = 'prompt';
    // A hook can narrow the policy after host tool construction. Until that
    // delta is bound into the already-prepared surface, preserve the upstream
    // refusal rather than treating native isolation as proof of this boundary.
    if (built.toolsAllow) {
      throw new Error('ACP cannot enforce this prompt-hook tool restriction');
    }
    const target = { agentId, sessionKey: `agent:${agentId}:harness:${params.harnessId}:${input.sessionId}`,
      agent: params.agent,
      mode: 'persistent' as const, bridgeSession: { agentId, sessionKey },
      cwd: runtime.managedHarnessCwd ?? input.workspaceDir };
    handle = await runtime.ensureSession(target);
    assertActive();
    const status = await runtime.getStatus({ handle });
    assertActive();
    const fixedModel = runtime.managedHarnessPolicy?.modelId;
    if (fixedModel && (fixedModel !== input.modelId || status.models?.currentModelId !== fixedModel))
      throw new Error('The native ACP session did not select its fixed model.');
    if (status.models?.currentModelId !== input.modelId) {
      await runtime.setModel({ handle, model: input.modelId, signal, assertActive });
      assertActive();
    }
    const lastRequestId = status.lastRequestId;
    const previousAssistantIndex = lastRequestId ? entries.findLastIndex(entry => entry.type === 'message' &&
      'idempotencyKey' in entry.message && entry.message.idempotencyKey === `${lastRequestId}:acp:assistant`) : -1;
    const previousUserIndex = lastRequestId && previousAssistantIndex < 0 ? entries.findLastIndex(entry =>
      entry.type === 'message' && entry.message.role === 'user' &&
      (entry.id === lastRequestId || lastRequestId.startsWith(`${entry.id}:acp:`))) : -1;
    if (lastRequestId && previousAssistantIndex < 0 && previousUserIndex < 0)
      throw new Error('ACP conversation history cannot be reconciled; reset this session before continuing');
    const previousIndex = previousAssistantIndex >= 0 ? previousAssistantIndex : previousUserIndex;
    const previous = buildSessionContext(entries.slice(previousIndex + 1).filter(entry =>
      entry.id !== admission.entryId && !blockedAdmissionIds.has(entry.id))).messages;
    // Native actions are never approved. Gateway MCP tools enforce their own
    // original run policy and approvals inside the captured host invoker.
    const onPermissionRequest: AcpPermissionHandler = async () => {
      denied = true;
      return { outcome: 'cancel' };
    };
    const requestId = `${admission.entryId}:acp:${randomUUID()}`;
    const assistantItemId = `${requestId}:acp:assistant`;
    const source = createNativeSessionBindingAuthority([], assertActive).assertLegacyCurrent;
    const thinkingBlocks: Array<{ type: 'thinking'; thinking: string }> = [];
    let liveReasoning = '';
    let reasoningSegment = 1;
    let lastThinkingItemId: string | undefined;
    const finishThinking = (publishEnd = false) => {
      if (liveReasoning.trim()) {
        thinkingBlocks.push({ type: 'thinking', thinking: liveReasoning });
        if (publishEnd && lastThinkingItemId) {
          emitAgentEvent({
            runId: input.runId,
            sessionKey,
            sessionId: input.sessionId,
            stream: 'thinking',
            data: { itemId: lastThinkingItemId, thinkingSegment: true, phase: 'end' },
          });
        }
        reasoningSegment += 1;
      }
      liveReasoning = '';
    };
    // Prose labels keep file paths and literal user text out of native slash-command dispatch.
    const turn: AcpRuntimeTurnInput &
      Pick<AcpxRuntimeTurnInput, 'onPermissionRequest' | 'assertActive'> = {
      handle,
      text: [
        built.developerInstructions
          ? `Current conversation instructions (replace prior instructions for these files):\n${built.developerInstructions}`
          : undefined,
        previous.length
          ? `Conversation context before this turn:\n${JSON.stringify(previous)}`
          : undefined,
        `Current turn:\n${built.prompt}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
      mode: 'prompt',
      requestId,
      signal,
      assertActive,
      onPermissionRequest,
      ...(input.images?.length
        ? {
            attachments: input.images.map(image => ({
              data: image.data,
              mediaType: image.mimeType,
            })),
          }
        : {}),
    };
    const outcome = await consumeAcpTurnStream({
      runtime,
      turn,
      eventGate,
      onBeforePrompt: async () => {
        assertActive();
        // Native reply dispatch may need an asynchronous transcript start
        // watermark. Prepare it before submission without publishing activity.
        await input.onExecutionStarted?.();
        assertActive();
        // A native queue can retain the prompt after a transport failure.
        // Keep a negative fence across restarts before submitting to such a target.
        if (MANAGED_AGENT_DEFINITIONS[params.agent].persistUnsettledInput) {
          if (!params.inputDispositions || !params.onNativeSubmissionSettled)
            throw new Error('Native input disposition custody is unavailable.');
          clearNativeSubmission = params.inputDispositions.prepare(inputIdentity);
        }
      },
      onCancellation: async () => {
        // The SDK calls this only before handing the turn to the ACP backend.
        // Leave the record in place until its owning transport cleanup settles.
        if (clearNativeSubmission) params.onNativeSubmissionSettled?.(clearNativeSubmission);
      },
      onPromptStarted: ({ authoritative }) => {
        started = true;
        recorder.markSentToProvider?.();
        assertActive();
        params.onSubmissionStarted?.();
        // Native reply dispatch prepares its start receipt first, then publishes
        // onAgentRunStart only on execution activity. Publish the real ACP
        // submission boundary before its first Gateway tool can execute.
        input.onExecutionPhase?.({ phase: authoritative ? 'turn_accepted' : 'model_call_started',
          provider: input.provider, model: input.modelId, backend: params.harnessId });
      },
      onOutputEvent: async event => {
        assertActive();
        if (event.type === 'text_delta') {
          if (event.stream === 'thought') {
            reasoning += event.text;
            liveReasoning += event.text;
            if (liveReasoning.trim()) {
              lastThinkingItemId = `${requestId}:acp:thinking:${reasoningSegment}`;
              emitAgentEvent({
                runId: input.runId,
                sessionKey,
                sessionId: input.sessionId,
                stream: 'thinking',
                data: { text: liveReasoning, delta: event.text, itemId: lastThinkingItemId, thinkingSegment: true },
              });
            }
            await input.onReasoningStream?.({ text: reasoning });
          } else {
            if (event.text.trim()) {
              finishThinking();
              lastThinkingItemId = undefined;
            }
            if (!text) {
              await input.onAssistantMessageStart?.();
              assertActive();
            }
            text += event.text;
            const update = {
              stream: 'assistant',
              data: { text, delta: event.text, itemId: assistantItemId, replyHistoryRunId: input.runId },
            };
            emitAgentEvent({
              runId: input.runId,
              sessionKey,
              sessionId: input.sessionId,
              ...update,
            });
            await input.onAgentEvent?.(update);
            assertActive();
            await input.onPartialReply?.({ text });
          }
        } else {
          let startsTool = false;
          try {
            startsTool = params.toolProgress?.observe(event, lastThinkingItemId) === true;
          } catch {
            // Presentation observations do not own delivery or execution.
          }
          if (startsTool) finishThinking(true);
          const existing = event.toolCallId
            ? toolMetas.find(tool => tool.toolCallId === event.toolCallId)
            : undefined;
          const metadata = {
            toolName: event.title ?? event.kind ?? 'tool',
            toolCallId: event.toolCallId,
            meta: event.text,
            isError: event.status === 'failed',
          };
          if (existing) {
            Object.assign(existing, metadata);
          } else {
            toolMetas.push(metadata);
          }
          await input.onToolResult?.({ text: event.text });
        }
      },
      onEvent: event => {
        if (event.type === 'done' && event.status === 'completed' && !signal.aborted) {
          assertActive();
          finishThinking(true);
        }
      },
    }).finally(async () => {
      const progress = params.toolProgress;
      if (!progress?.isCurrent()) return;
      const tools = progress.history();
      if (!tools.length) return;
      const toolSource = createNativeSessionBindingAuthority([], () => {
        assertActive();
        if (!progress.isCurrent()) throw new Error('The ACP tool observation is no longer current.');
      }).assertLegacyCurrent;
      await appendRunToolHistory({ ...transcript, config: input.config, runId: input.runId, source: toolSource, tools });
    });
    finishThinking();
    cancelled = outcome.terminalStatus === 'cancelled';
    if (!text.trim() && denied) {
      text = `${params.label} could not complete this turn because permission was not granted.`;
    } else if (!text.trim() && toolMetas.some(tool => tool.isError)) {
      text = `${params.label} reported a failed tool operation and did not return an answer.`;
    }
    const usage = (await runtime.getStatus({ handle })).usage?.perRequest?.[requestId];
    assistant = {
      role: 'assistant',
      provider: input.provider,
      model: input.modelId,
      api: input.model.api,
      content: [
        ...thinkingBlocks,
        ...(text ? [{ type: 'text' as const, text }] : []),
      ],
      stopReason: cancelled ? 'aborted' : 'stop',
      timestamp: Date.now(),
      usage: {
        input: usage?.inputTokens ?? 0,
        output: usage?.outputTokens ?? 0,
        cacheRead: usage?.cachedReadTokens ?? 0,
        cacheWrite: usage?.cachedWriteTokens ?? 0,
        totalTokens: usage?.totalTokens ?? 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
    const written = await appendSessionTranscriptMessageByIdentityStrict({
      ...transcript,
      config: input.config,
      runId: input.runId,
      updateMode: 'inline',
      message: { ...assistant, idempotencyKey: assistantItemId },
      preparation: { source },
    });
    if (written.kind !== 'result') {
      throw new Error('ACP assistant transcript was not committed');
    }
    assistant = written.result.message;
    assistantIdempotencyKey = assistantItemId;
    terminalAnchor = written.result.anchor;
    messages = (
      await SessionManager.openModelContextAsync(transcript, {
        cwd: input.workspaceDir,
        through: written.result.anchor,
      })
    ).buildSessionContext().messages;
    if (outcome.terminalStatus === 'completed' && !signal.aborted && clearNativeSubmission)
      params.onNativeSubmissionSettled?.(clearNativeSubmission);
  } catch (error) {
    failure = error;
  } finally {
    settled = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', stopDelivery);
    if (activeRegistered) {
      clearActiveEmbeddedRun(input.sessionId, activeRun, sessionKey, input.sessionFile);
    }
  }
  return {
    terminal: timedOut
      ? { kind: 'timeout', phase: 'prompt', source: 'runtime', aborted: true }
      : signal.aborted || cancelled
        ? { kind: 'aborted', source: 'external' }
        : failure
          ? { kind: 'failed', source: failureSource, error: failure }
          : { kind: 'ok' },
    sessionIdUsed: input.sessionId,
    sessionFileUsed: input.sessionFile,
    agentHarnessId: params.harnessId,
    runtimeModelSelection: { provider: input.provider, model: input.modelId },
    messagesSnapshot: messages,
    assistantTexts: text ? [text] : [],
    lastAssistant: assistant,
    currentAttemptAssistant: assistant,
    ...(assistantIdempotencyKey
      ? {
          assistantTranscriptOwned: true,
          assistantTranscriptIdempotencyKey: assistantIdempotencyKey,
          contextEngineTerminalAnchor: terminalAnchor,
        }
      : {}),
    toolMetas,
    cloudCodeAssistFormatError: false,
    replayMetadata: {
      hadPotentialSideEffects: toolMetas.length > 0 || !!clearNativeSubmission,
      replaySafe: !started && !clearNativeSubmission,
    },
    itemLifecycle: {
      startedCount: toolMetas.length,
      completedCount: failure ? 0 : toolMetas.length,
      activeCount: 0,
    },
  };
}
