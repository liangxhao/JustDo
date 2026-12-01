import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  attempt: vi.fn(),
  stop: vi.fn(),
  current: true,
  delivery: { didSendViaMessagingTool: false, messagingToolSentTexts: [] as string[] },
}));
vi.mock('./managed-harness-attempt.js', () => ({ runManagedAcpHarnessAttempt: state.attempt }));
vi.mock('./host-tool-bridge.js', () => ({
  prepareHostToolBridge: async (
    _input: unknown,
    _generation: string,
    register: (cleanup: () => Promise<void>) => void,
  ) => {
    register(state.stop);
    return {
      mcpServer: { name: 'runtime-tools', command: 'node', args: [], env: [] },
      delivery: state.delivery,
      assertCurrent: () => {
        if (!state.current) throw new Error('owner changed');
      },
      grant: {
        identity: {
          runId: 'run-one',
          sessionKey: 'session-one',
          sessionId: 'sid-one',
          lifecycleRevision: 'rev-one',
          generation: 'generation-one',
        },
        get aborted() { return !state.current; },
        isActive: () => state.current,
      },
    };
  },
}));
import { createManagedAcpHarness } from './managed-harness.js';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
};
const input = {
  sessionKey: 'session-one',
  sessionId: 'sid-one',
  runId: 'run-one',
  provider: 'acp-claude',
  permissionMode: 'full',
};

it('checks the current factory policy before a group attempt even if an earlier catalog qualified it', async () => {
  state.current = true; state.attempt.mockClear(); state.stop.mockResolvedValue(undefined);
  const shutdown = vi.fn(async () => {});
  const harness = createManagedAcpHarness({
    target: 'codex', generation: 'version-change', isEnabled: () => true,
    qualification: () => ({ supported: true }), isModelSupported: () => true,
    isDiscussionModelSupported: () => true,
    createRuntime: async () => ({ shutdown, managedHarnessPolicy: { target: 'codex',
      cliVersion: 'codex-cli 0.166.0-alpha.5.1', adapterVersion: '2.1.1', policyVersion: 1 } }) as never,
    onRun: () => () => {},
  });
  await expect(harness.runAttempt({ ...input, provider: 'acp-codex', modelId: 'gpt-5.4', chatType: 'group' } as never))
    .rejects.toThrow('current native CLI policy is not qualified');
  expect(state.attempt).not.toHaveBeenCalled();
  expect(shutdown).toHaveBeenCalledOnce();
});

it('rejects an unqualified scheduled policy before preparing tools, a producer or a CLI', async () => {
  state.stop.mockClear();
  state.attempt.mockClear();
  const createRuntime = vi.fn();
  const onRun = vi.fn();
  const harness = createManagedAcpHarness({
    target: 'claude',
    generation: 'scheduled-test',
    isEnabled: () => true,
    qualification: () => ({ supported: true }),
    createRuntime,
    onRun,
  });
  await expect(
    harness.runAttempt({ ...input, trigger: 'cron', jobId: 'only-this-job' } as never),
  ).rejects.toThrow('not qualified for scheduled or maintenance');
  expect(createRuntime).not.toHaveBeenCalled();
  expect(onRun).not.toHaveBeenCalled();
  expect(state.stop).not.toHaveBeenCalled();
  expect(state.attempt).not.toHaveBeenCalled();
});

it('withholds attempt completion until tool and owned transport cleanup settle, then removes exact producer', async () => {
  const barrier = deferred();
  const retire = vi.fn();
  const shutdown = vi.fn(async () => {});
  const clear = vi.fn();
  state.current = true;
  state.attempt.mockImplementation(async ({ onNativeSubmissionSettled }) => {
    onNativeSubmissionSettled(clear);
    return { terminal: { kind: 'ok' } };
  });
  state.stop.mockImplementation(() => barrier.promise);
  const onRun = vi.fn((_run: import('./managed-harness.js').ActiveHarnessRun) => retire);
  const harness = createManagedAcpHarness({
    target: 'claude',
    generation: 'generation-one',
    isEnabled: () => true,
    qualification: () => ({ supported: true }),
    createRuntime: async () => ({ shutdown }) as never,
    onRun,
  });
  let settled = false;
  const work = harness.runAttempt(input as never).then(value => {
    settled = true;
    return value;
  });
  await vi.waitFor(() => expect(state.stop).toHaveBeenCalled());
  expect(onRun.mock.calls.at(-1)?.[0]).toMatchObject({
    runtimeId: 'acp-claude',
    runId: 'run-one',
    lifecycleRevision: 'rev-one',
  });
  expect(retire).toHaveBeenCalledOnce();
  expect(settled).toBe(false);
  expect(clear).not.toHaveBeenCalled();
  await expect(harness.runAttempt(input as never)).rejects.toThrow('still owns');
  barrier.resolve();
  await expect(work).resolves.toMatchObject({ terminal: { kind: 'ok' } });
  expect(shutdown).toHaveBeenCalledOnce();
  expect(clear).toHaveBeenCalledOnce();
  await harness.dispose?.();
});

it('retains a late confirmed message after Stop without changing the aborted terminal', async () => {
  const barrier = deferred();
  state.delivery.didSendViaMessagingTool = false;
  state.delivery.messagingToolSentTexts = [];
  state.attempt.mockResolvedValue({
    terminal: { kind: 'aborted', source: 'external' },
    didSendViaMessagingTool: false,
  });
  state.stop.mockImplementation(async () => {
    await barrier.promise;
    state.delivery.didSendViaMessagingTool = true;
    state.delivery.messagingToolSentTexts.push('already dispatched message');
  });
  const harness = createManagedAcpHarness({
    target: 'claude',
    generation: 'late-message-generation',
    isEnabled: () => true,
    qualification: () => ({ supported: true }),
    createRuntime: async () => ({ shutdown: async () => {} }) as never,
    onRun: () => () => {},
  });
  const work = harness.runAttempt(input as never);
  await vi.waitFor(() => expect(state.stop).toHaveBeenCalled());
  barrier.resolve();
  await expect(work).resolves.toMatchObject({
    terminal: { kind: 'aborted' },
    didSendViaMessagingTool: true,
    messagingToolSentTexts: ['already dispatched message'],
  });
  await harness.dispose?.();
});

it('retains an uncertain cleanup owner and prevents a replacement native turn', async () => {
  state.attempt.mockResolvedValue({ terminal: { kind: 'ok' } });
  state.stop.mockRejectedValue(new Error('synthetic unresolved cleanup'));
  const createRuntime = vi.fn(async () => ({ shutdown: async () => {} }) as never);
  const harness = createManagedAcpHarness({
    target: 'claude',
    generation: 'generation-two',
    isEnabled: () => true,
    qualification: () => ({ supported: true }),
    createRuntime,
    onRun: () => () => {},
  });
  await expect(harness.runAttempt(input as never)).rejects.toThrow('cleanup did not settle');
  await expect(harness.runAttempt(input as never)).rejects.toThrow('still owns');
  expect(createRuntime).toHaveBeenCalledOnce();
  await expect(harness.dispose?.()).rejects.toThrow('disposal did not settle');
});
