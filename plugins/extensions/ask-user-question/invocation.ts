import { AsyncLocalStorage } from 'node:async_hooks';

import {
  APP_EXECUTION_SOURCE_BINDING,
  readAppExecutionSourceBinding,
} from '@app-plugin/sdk/execution-source';

import type { AskUserSource } from './contracts/result';

type NativeEntry = {
  sessionId?: string;
  lifecycleRevision?: string;
  pluginOwnerId?: string;
};
type PreparedEntry = {
  entry: NativeEntry | undefined;
  source(): void;
  release(): void;
};
type ToolContext = {
  sessionId?: string;
  runId?: string;
  toolCallId?: string;
  abortSignal?: AbortSignal;
};
type Call = {
  runId: string;
  signal?: AbortSignal;
  release(): void;
};
const key = (sessionId: string, toolCallId: string): string =>
  JSON.stringify([sessionId, toolCallId]);
const unavailable = (): Error => new Error('The question has no current native tool invocation.');

/** The pinned host supplies the run ID in the hook and invocation authority in the V2 tool. */
export class AskUserInvocationScopes {
  private readonly calls = new Map<string, Map<string, Call>>();

  clear(): void {
    for (const runs of this.calls.values()) {
      for (const call of runs.values()) call.release();
    }
  }

  observe({ sessionId, runId, toolCallId, abortSignal }: ToolContext): void {
    if (!sessionId || !runId || !toolCallId || abortSignal?.aborted) return;
    const callKey = key(sessionId, toolCallId);
    const runs = this.calls.get(callKey) ?? new Map<string, Call>();
    if (runs.has(runId)) return;
    const call: Call = {
      runId,
      signal: abortSignal,
      release: () => {
        abortSignal?.removeEventListener('abort', call.release);
        if (runs.get(runId) !== call) return;
        runs.delete(runId);
        if (!runs.size) this.calls.delete(callKey);
      },
    };
    runs.set(runId, call);
    this.calls.set(callKey, runs);
    abortSignal?.addEventListener('abort', call.release, { once: true });
  }

  finish(context: ToolContext): void {
    if (!context.sessionId || !context.toolCallId || !context.runId) return;
    this.calls.get(key(context.sessionId, context.toolCallId))?.get(context.runId)?.release();
  }

  async claim(
    context: {
      sessionKey: string;
      sessionId: string;
      agentId?: string;
      toolBindings?: unknown;
      assertInvocationCurrent(): void;
    },
    toolCallId: string,
    prepareEntry: () => Promise<PreparedEntry>,
  ): Promise<{ source: AskUserSource; signal?: AbortSignal; assertCurrent(): void; release(): void }> {
    const runs = this.calls.get(key(context.sessionId, toolCallId));
    if (runs?.size !== 1) throw unavailable();
    const [call] = runs.values();
    call.release();
    const { runId, signal } = call;
    const withinInvocation = AsyncLocalStorage.snapshot();
    context.assertInvocationCurrent();
    if (signal?.aborted) throw unavailable();
    const { entry, source: assertSourceCurrent, release } = await prepareEntry();
    try {
      if (entry?.sessionId !== context.sessionId) throw unavailable();
      const source = {
        sessionKey: context.sessionKey,
        nativeSessionId: context.sessionId,
        runId,
        toolCallId,
        lifecycleRevision: entry.lifecycleRevision ?? null,
      };
      const assertCurrent = (): void =>
        withinInvocation(() => {
          context.assertInvocationCurrent();
          if (signal?.aborted) throw unavailable();
          assertSourceCurrent();
        });
      assertCurrent();
      const binding = readAppExecutionSourceBinding(context.toolBindings, source);
      if (
        context.toolBindings &&
        typeof context.toolBindings === 'object' &&
        Object.hasOwn(context.toolBindings, APP_EXECUTION_SOURCE_BINDING) &&
        !binding
      )
        throw unavailable();
      const ownerPluginId = binding?.ownerPluginId ?? entry.pluginOwnerId;
      return {
        source: {
          ...source,
          ...(context.agentId ? { agentId: context.agentId } : {}),
          ...(ownerPluginId ? { ownerPluginId } : {}),
        },
        signal,
        assertCurrent,
        release,
      };
    } catch (error) {
      release();
      throw error;
    }
  }
}
