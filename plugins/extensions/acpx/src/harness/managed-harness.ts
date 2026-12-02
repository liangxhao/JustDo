import {
  AgentHarnessPreflightError,
  AgentHarnessSessionCleanupError,
  type AgentHarnessV2,
} from 'openclaw/plugin-sdk/agent-harness-runtime';

import { createRunToolProgress } from '../run-tool-progress.js';
import type { CompleteAcpxRuntime } from '../runtime-proxy.js';
import { prepareHostToolBridge } from './host-tool-bridge.js';
import type { ManagedInputDisposition } from './input-disposition.js';
import { runManagedAcpHarnessAttempt } from './managed-harness-attempt.js';
import {
  MANAGED_AGENT_DEFINITIONS,
  type ManagedAcpTarget,
  verifiedDiscussionModels,
} from './managed-targets.js';
import type { RunToolIdentity } from './run-tool-grant.js';

export interface ActiveHarnessRun extends RunToolIdentity {
  runtimeId: string;
  readonly modelRef: string;
  readonly verifiedUseCases: readonly ('conversation' | 'collaboration' | 'discussion')[];
  readonly toolProgress: ReturnType<typeof createRunToolProgress>;
  isCurrent(): boolean;
  isToolProgressCurrent(): boolean;
}

/** Normal OpenClaw session turns; this adapter never spawns a native subagent. */
export function createManagedAcpHarness(options: {
  target: ManagedAcpTarget;
  generation: string;
  inputDispositions?: ManagedInputDisposition;
  isEnabled: () => boolean;
  qualification: () => { supported: boolean; reason?: string };
  isModelSupported?: (modelId: string) => boolean;
  isDiscussionModelSupported?: (modelId: string) => boolean;
  createRuntime: (
    server: Awaited<ReturnType<typeof prepareHostToolBridge>>['mcpServer'],
    input: {
      modelId: string;
      workspaceDir: string;
      sessionId: string;
      sessionKey?: string;
      agentId?: string;
    },
  ) => Promise<CompleteAcpxRuntime>;
  onRun: (run: ActiveHarnessRun) => () => void;
}): Pick<AgentHarnessV2, 'runAttempt' | 'dispose'> {
  const runtimeId = `acp-${options.target}`;
  const { label } = MANAGED_AGENT_DEFINITIONS[options.target];
  const generation = new AbortController();
  const active = new Map<
    string,
    { work?: Promise<unknown>; cleanup?: () => Promise<void> }
  >();
  const assertQualified = () => {
    generation.signal.throwIfAborted();
    if (!options.isEnabled())
      throw new AgentHarnessPreflightError('The managed ACP target is disabled.');
    const qualification = options.qualification();
    if (!qualification.supported)
      throw new AgentHarnessPreflightError(
        qualification.reason ?? 'The managed ACP runtime is not verified.',
      );
  };
  return {
    async runAttempt(original) {
      assertQualified();
      if (
        ['cron', 'memory', 'heartbeat', 'overflow'].includes(original.trigger ?? '') ||
        original.scheduledRuntimeAuthority ||
        original.scheduledRuntimeAuthorityRecoveryRequired ||
        original.memoryFlushWritePath ||
        original.memoryFlushTools
      )
        throw new AgentHarnessPreflightError(
          'This managed runtime is not qualified for scheduled or maintenance execution policy.',
        );
      if (options.isModelSupported && !options.isModelSupported(original.modelId))
        throw new AgentHarnessPreflightError(
          'The model is not in this verified native runtime catalog.',
        );
      if (original.chatType === 'group' && !options.isDiscussionModelSupported?.(original.modelId))
        throw new AgentHarnessPreflightError('This managed runtime model is not qualified for discussion.');
      if (
        !original.sessionKey ||
        !original.runId ||
        original.provider !== runtimeId ||
        original.permissionMode !== 'full'
      )
        throw new AgentHarnessPreflightError(
          'The managed ACP runtime requires an exact full host session.',
        );
      if (active.has(original.sessionKey))
        throw new AgentHarnessPreflightError(
          'An earlier ACP execution or cleanup still owns this session.',
        );
      const key = original.sessionKey;
      const owned: { work?: Promise<unknown>; cleanup?: () => Promise<void> } = {};
      active.set(key, owned);
      const input = {
        ...original,
        abortSignal: original.abortSignal
          ? AbortSignal.any([original.abortSignal, generation.signal])
          : generation.signal,
      };
      const work = (async () => {
        const cleanups: Array<() => Promise<void>> = [];
        let retireRun: (() => void) | undefined;
        let runtime: CompleteAcpxRuntime | undefined;
        let submissionStarted = false;
        let clearNativeSubmission: (() => void) | undefined;
        let tools: Awaited<ReturnType<typeof prepareHostToolBridge>> | undefined;
        let result: Awaited<ReturnType<typeof runManagedAcpHarnessAttempt>> | undefined;
        let executionFailure: { reason: unknown } | undefined;
        owned.cleanup = async () => {
          retireRun?.();
          const results = await Promise.allSettled([
            ...cleanups.map(cleanup => Promise.resolve().then(cleanup)),
            ...(runtime ? [runtime.shutdown()] : []),
          ]);
          const failure = results.find(result => result.status === 'rejected');
          if (failure) throw failure.reason;
        };
        try {
          tools = await prepareHostToolBridge(
            input,
            options.generation,
            cleanup => cleanups.push(cleanup),
            assertQualified,
          );
          tools.assertCurrent();
          const capturedTools = tools;
          const toolProgress = createRunToolProgress(input.runId);
          const hasToolProgressSource = () => submissionStarted && !capturedTools.grant.aborted;
          retireRun = options.onRun({
            ...tools.grant.identity,
            runtimeId,
            modelRef: `${input.provider}/${input.modelId}`,
            toolProgress,
            get verifiedUseCases(): ActiveHarnessRun['verifiedUseCases'] {
              if (!submissionStarted) return [];
              const discussionModels = verifiedDiscussionModels(options.target, runtime?.managedHarnessPolicy);
              return ['conversation', 'collaboration',
                ...(discussionModels.includes(input.modelId) ? ['discussion' as const] : [])];
            },
            isCurrent: () => !generation.signal.aborted && capturedTools.grant.isActive(),
            isToolProgressCurrent: () => hasToolProgressSource() &&
              options.isEnabled() && options.qualification().supported,
          });
          runtime = await options.createRuntime(tools.mcpServer, input);
          tools.assertCurrent();
          if (input.chatType === 'group' &&
              !verifiedDiscussionModels(options.target, runtime.managedHarnessPolicy).includes(input.modelId))
            throw new AgentHarnessPreflightError('The current native CLI policy is not qualified for discussion.');
          result = await runManagedAcpHarnessAttempt({
            input,
            runtime,
            agent: options.target,
            harnessId: runtimeId,
            label,
            assertCurrent: tools.assertCurrent,
            toolProgress: { ...toolProgress, isCurrent: hasToolProgressSource },
            onSubmissionStarted: () => { submissionStarted = true; },
            onNativeSubmissionSettled: clear => { clearNativeSubmission = clear; },
            inputDispositions: options.inputDispositions,
          });
        } catch (error) {
          executionFailure = { reason: error };
        }
        try {
          await owned.cleanup();
          clearNativeSubmission?.();
          if (active.get(key) === owned) active.delete(key);
        } catch (error) {
          // Keep both the private runtime and tool cleanup owner. Another run
          // must never replace this binding after an uncertain shutdown.
          throw new AgentHarnessSessionCleanupError('Managed ACP cleanup did not settle.', {
            cause: error,
          });
        }
        if (executionFailure) throw executionFailure.reason;
        if (!result || !tools)
          throw new Error('The managed ACP attempt did not return its result.');
        // A tool already dispatched before Stop can finish during drain. Merge
        // its confirmed facts only after cleanup settles; preserve the attempt
        // terminal (including aborted/failed) independently from those effects.
        return { ...result, ...tools.delivery };
      })();
      owned.work = work;
      return await work;
    },
    async dispose() {
      generation.abort();
      await Promise.allSettled([...active.values()].map(owner => owner.work));
      const results = await Promise.allSettled(
        [...active.values()].map(owner => owner.cleanup?.()),
      );
      const failure = results.find(result => result.status === 'rejected');
      if (failure)
        throw new AgentHarnessSessionCleanupError('Managed ACP disposal did not settle.', {
          cause: failure.reason,
        });
    },
  };
}
