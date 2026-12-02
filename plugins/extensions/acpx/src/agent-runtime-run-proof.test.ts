import type { AgentHarnessAttemptParamsV2, AgentHarnessV2 } from 'openclaw/plugin-sdk/agent-harness-runtime';
import { expect, it, vi } from 'vitest';

import { registerManagedAgentHarnesses } from './agent-runtime-registration.js';
import { runManagedAcpHarnessAttempt } from './harness/managed-harness-attempt.js';
import { readRetiredRunToolProgress } from './run-tool-progress.js';

vi.mock('openclaw/plugin-sdk/agent-harness-runtime', () => ({
  AgentHarnessPreflightError: Error,
  AgentHarnessSessionCleanupError: Error,
}));
vi.mock('./harness/managed-harness-attempt.js', () => ({ runManagedAcpHarnessAttempt: vi.fn() }));
vi.mock('./harness/run-tool-bridge.js', () => ({
  startRunToolBridge: async () => ({ mcpServer: {}, stop: async () => {} }),
}));
vi.mock('./harness/host-tool-bridge.js', async () => {
  const { createRunToolGrant } = await import('./harness/run-tool-grant.js');
  return {
    prepareHostToolBridge: async (
      input: AgentHarnessAttemptParamsV2,
      generation: string,
      registerCleanup: (cleanup: () => Promise<void>) => void,
      assertCurrent: () => void,
    ) => {
      const grant = createRunToolGrant({
        identity: { sessionKey: input.sessionKey!, sessionId: input.sessionId, runId: input.runId!,
          lifecycleRevision: 'revision', generation },
        tools: [], signal: input.abortSignal!, assertCurrent,
        invoke: async () => { throw new Error('Unexpected tool invocation.'); },
      });
      registerCleanup(grant.drain);
      return { mcpServer: {}, delivery: {}, assertCurrent, grant };
    },
  };
});

it('describes the first submitted tool call from a separate ACPX registration on the same backend', async () => {
  const runtimeId = 'acp-claude';
  const modelId = 'sonnet';
  const identity = { runtimeId, sessionKey: 'agent:claude:agent-team:group:room', sessionId: 'sid', runId: 'run' };
  const backend = {};
  let activeBackend = backend;
  let enabled = true;
  const setup = (getBackend: () => object, register = registerManagedAgentHarnesses) => {
    const config = () => ({ acp: { allowedAgents: enabled ? ['claude'] : [] },
      plugins: { entries: { acpx: { config: { permissionMode: 'approve-all' } } } } });
    const harnesses = new Map<string, AgentHarnessV2>();
    const registry = register({
      registerAgentHarness: (harness: AgentHarnessV2) => harnesses.set(harness.id, harness),
      lifecycle: {},
      runtime: { config: { current: config }, state: { resolveStateDir: () => 'unused-state' } },
    } as never, async () => ({ createHarnessRuntime: async () => ({
      managedHarnessPolicy: { target: 'claude', adapterVersion: '0.85.1',
        cliVersion: '2.1.259 (Claude Code)', policyVersion: 1 },
      ensureSession: async () => ({ sessionKey: 'catalog' }),
      getStatus: async () => ({ models: { currentModelId: modelId,
        availableModels: [{ modelId, name: 'Sonnet' }] } }),
      close: async () => {}, shutdown: async () => {},
    }) }) as never, getBackend);
    return { registry, harness: harnesses.get(runtimeId)! };
  };
  const gateway = setup(() => activeBackend);
  vi.resetModules();
  const { registerManagedAgentHarnesses: registerExecutor } = await import('./agent-runtime-registration.js');
  const executor = setup(() => activeBackend, registerExecutor);
  const otherBackend = {};
  const anotherBackend = setup(() => otherBackend);
  const previousBackend = setup(() => backend);
  const qualify = () => gateway.registry.resolve({ runtimeId, model: { kind: 'native', id: modelId } });
  await qualify();
  const input = { ...identity, chatType: 'group', provider: runtimeId,
    modelId, permissionMode: 'full' } as never;
  const replacementStarted = Promise.withResolvers<void>();
  const finishReplacement = Promise.withResolvers<void>();
  let replacement: ReturnType<AgentHarnessV2['runAttempt']> | undefined;
  let originalGeneration: string | undefined;
  const readRevision = vi.fn(() => 'revision');
  const readRetired = (owner: object) => readRetiredRunToolProgress(owner, identity,
    source => Boolean(source.runtimeId && gateway.registry.isProgressEnabled(source.runtimeId)), () => 'revision');

  vi.mocked(runManagedAcpHarnessAttempt).mockImplementationOnce(async ({ onSubmissionStarted, toolProgress }) => {
    expect(gateway.registry.describeRun(identity).verifiedUseCases ?? []).not.toContain('discussion');
    onSubmissionStarted?.();
    const update = { type: 'tool_call' as const, toolCallId: 'adapter-private-id', text: 'raw output',
      kind: 'read' as const, status: 'in_progress', title: 'Read project instructions',
      rawInput: { path: 'project/AGENTS.md' } };
    toolProgress?.observe(update);
    expect(gateway.registry.readRunToolProgress({ sessionKey: identity.sessionKey, sessionId: identity.sessionId }, readRevision))
      .toEqual([{ sessionKey: identity.sessionKey, sessionId: identity.sessionId, runId: identity.runId,
        tools: [{ id: 1, kind: 'read', status: 'in_progress', title: 'Read project instructions',
          target: 'project/AGENTS.md', toolCallId: expect.stringMatching(/^acp-tool:/u),
          input: '{"path":"project/AGENTS.md"}', inputRevision: 1 }] }]);
    expect(gateway.registry.readRunToolProgress({ ...identity, sessionId: 'other' }, readRevision)).toEqual([]);
    expect(gateway.registry.readRunToolProgress(identity, () => 'stale-revision')).toEqual([]);
    const submitting = executor.registry.describeRun(identity);
    expect(submitting).toMatchObject({ active: true, proven: true, lifecycleRevision: 'revision',
      modelRef: 'acp-claude/sonnet', verifiedUseCases: ['conversation', 'collaboration', 'discussion'] });
    expect(gateway.registry.describeRun(identity)).toEqual(submitting);
    originalGeneration = submitting.ownerGeneration;
    expect(anotherBackend.registry.describeRun(identity)).toMatchObject({ active: false, proven: false });
    expect(gateway.registry.describeRun({ ...identity, runId: 'different' })).toMatchObject({ active: false });
    await expect(gateway.harness.runAttempt(input)).rejects.toThrow('exact managed ACP run is already registered');
    const successorBackend = {};
    activeBackend = successorBackend;
    expect(gateway.registry.describeRun(identity)).toMatchObject({ active: false, proven: false });
    expect(gateway.registry.readRunToolProgress(identity, readRevision)).toEqual([]);
    expect(previousBackend.registry.describeRun(identity)).toMatchObject({ active: false, proven: false });
    activeBackend = backend;
    enabled = false;
    expect(gateway.registry.readRunToolProgress(identity, readRevision)).toEqual([]);
    enabled = true;
    expect(gateway.registry.readRunToolProgress(identity, readRevision)).toHaveLength(1);

    toolProgress?.observe({ ...update, status: 'completed' });
    enabled = false;
    expect(gateway.registry.describeRun(identity)).toMatchObject({ active: false, proven: false });
    enabled = true;
    expect(gateway.registry.describeRun(identity)).toMatchObject({ active: false, proven: false });
    expect(gateway.registry.readRunToolProgress(identity, readRevision)).toEqual([]);
    expect(toolProgress?.isCurrent()).toBe(false);

    activeBackend = successorBackend;
    await qualify();
    vi.mocked(runManagedAcpHarnessAttempt).mockImplementationOnce(async ({ onSubmissionStarted: started, toolProgress: progress }) => {
      started?.();
      progress?.observe({ ...update, title: 'Read confirmed tool', status: 'completed' });
      replacementStarted.resolve();
      await finishReplacement.promise;
      return { terminal: { kind: 'ok' } } as never;
    });
    replacement = gateway.harness.runAttempt(input);
    await Promise.race([replacementStarted.promise, replacement]);
    return { terminal: { kind: 'ok' } } as never;
  });

  try {
    await executor.harness.runAttempt(input);
    const current = gateway.registry.describeRun(identity);
    expect(current).toMatchObject({ active: true, proven: true });
    expect(current.ownerGeneration).not.toBe(originalGeneration);
    expect(previousBackend.registry.describeRun(identity)).toMatchObject({ active: false, proven: false });
    expect(readRetired(backend)).toBeUndefined();
    expect(readRetired(activeBackend)).toBeUndefined();
  } finally {
    finishReplacement.resolve();
    await replacement;
  }
  expect(gateway.registry.describeRun(identity)).toMatchObject({ active: false, proven: false });
  expect(gateway.registry.readRunToolProgress(identity, readRevision)).toEqual([]);
  expect(readRevision).toHaveBeenCalledTimes(2);
  expect(readRetired(activeBackend)).toEqual({ sessionKey: identity.sessionKey, sessionId: identity.sessionId,
    runId: identity.runId, tools: [{ id: 1, kind: 'read', status: 'completed',
      title: 'Read confirmed tool', target: 'project/AGENTS.md',
      toolCallId: expect.stringMatching(/^acp-tool:/u), inputRevision: 1 }] });
  await gateway.harness.dispose?.();
  expect(readRetired(activeBackend)).toBeUndefined();
});
