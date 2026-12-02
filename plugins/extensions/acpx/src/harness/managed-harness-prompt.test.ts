import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { emitAgentEvent } from 'openclaw/plugin-sdk/agent-harness-runtime';
import {
  initializeGlobalHookRunner,
  resetGlobalHookRunner,
} from 'openclaw/plugin-sdk/hook-runtime';
import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ continueAfterPrompt: false, writeFails: false,
  entries: [] as Array<{ id: string; type: 'message'; message: Record<string, unknown> }> }));

vi.mock('openclaw/plugin-sdk/agent-sessions', () => ({
  SessionManager: {
    openModelContextAsync: async () => ({
      getBranch: () => fixture.entries,
      buildSessionContext: () => ({ messages: fixture.entries.map(entry => entry.message) }),
    }),
  },
  buildSessionContext: (entries: typeof fixture.entries) => ({ messages: entries.map(entry => entry.message) }),
}));
vi.mock('openclaw/plugin-sdk/session-transcript-runtime', () => ({
  appendSessionTranscriptMessageByIdentityStrict: async (params: { message: Record<string, unknown> }) => {
    if (fixture.writeFails) throw new Error('Synthetic native marker write failure.');
    fixture.entries.push({ id: `marker-${fixture.entries.length}`, type: 'message', message: params.message });
    return { kind: 'result', result: { message: params.message, anchor: {} } };
  },
}));
vi.mock('openclaw/plugin-sdk/agent-runtime', () => ({ resolveAgentWorkspaceDir: () => '/role' }));
vi.mock('openclaw/plugin-sdk/session-store-runtime', () => ({
  resolveStorePath: () => '/synthetic/store',
}));
vi.mock('openclaw/plugin-sdk/agent-harness-runtime', async original => {
  const actual = await original<typeof import('openclaw/plugin-sdk/agent-harness-runtime')>();
  return {
    ...actual,
    emitAgentEvent: vi.fn(actual.emitAgentEvent),
    setActiveEmbeddedRun: () => {},
    clearActiveEmbeddedRun: () => {},
    resolveBootstrapFilesForRun: async () => [],
    resolveAgentHarnessBeforePromptBuildResult: async (
      params: Parameters<typeof actual.resolveAgentHarnessBeforePromptBuildResult>[0],
    ) => {
      const result = await actual.resolveAgentHarnessBeforePromptBuildResult(params);
      if (fixture.continueAfterPrompt) return result;
      throw new Error('Synthetic stop after the actual prompt hook.');
    },
  };
});

import { createRunToolProgress } from '../run-tool-progress.js';
import { createManagedInputDisposition } from './input-disposition.js';
import { runManagedAcpHarnessAttempt } from './managed-harness-attempt.js';

afterEach(() => { fixture.continueAfterPrompt = false; fixture.writeFails = false; fixture.entries = []; resetGlobalHookRunner(); });

it('gives native prompt hooks the exact admitted user message and original provenance', async () => {
  const user = {
    role: 'user',
    content: 'Approved input',
    timestamp: 1,
    idempotencyKey: 'admitted-user-message',
  };
  const hook = vi.fn();
  initializeGlobalHookRunner({
    hooks: [],
    plugins: [{ id: 'prompt-fixture', status: 'loaded' }],
    typedHooks: [{ pluginId: 'prompt-fixture', hookName: 'before_prompt_build', handler: hook }],
  } as never);
  const result = await runManagedAcpHarnessAttempt({
    input: {
      agentId: 'member',
      sessionKey: 'agent:member:chat:prompt',
      sessionId: 'native-id',
      runId: 'actual-run',
      sessionFile: '/synthetic/session',
      workspaceDir: '/project',
      provider: 'acp-claude',
      modelId: 'sonnet',
      model: { api: 'anthropic-messages' },
      prompt: 'Approved input',
      timeoutMs: 10_000,
      hostCapabilities: { assertActive: () => {} },
      inputProvenance: {
        kind: 'inter_session',
        sourceSessionKey: 'agent:source:chat:source',
        sourceTool: 'sessions_send',
      },
      userTurnTranscriptRecorder: {
        persistApproved: async () => {},
        getAdmissionReceipt: () => ({ entryId: 'admitted-user-message' }),
        isBlocked: () => false,
        hasPersisted: () => true,
        getPersistedMessage: () => user,
      },
    } as never,
    runtime: {
      ensureSession: async () => ({ sessionKey: 'owned-acp' }),
      getStatus: async () => ({ models: { currentModelId: 'sonnet' } }),
    } as never,
    agent: 'claude',
    harnessId: 'acp-claude',
    label: 'Claude',
    assertCurrent: () => {},
  });
  expect(result.terminal.kind).toBe('failed');
  expect(hook).toHaveBeenCalledOnce();
  expect(hook.mock.calls[0][0]).toMatchObject({ currentUserMessageId: 'admitted-user-message' });
  expect(hook.mock.calls[0][1]).toMatchObject({
    runId: 'actual-run',
    sessionId: 'native-id',
    sessionKey: 'agent:member:chat:prompt',
    inputProvenance: { kind: 'inter_session', sourceTool: 'sessions_send' },
  });
});

it('publishes native execution activity after prompt admission and before the first external tool request', async () => {
  fixture.continueAfterPrompt = true;
  const order: string[] = [];
  initializeGlobalHookRunner({
    hooks: [], plugins: [{ id: 'prompt-fixture', status: 'loaded' }],
    typedHooks: [{ pluginId: 'prompt-fixture', hookName: 'before_prompt_build',
      handler: () => { order.push('ingress-captured'); } }],
  } as never);
  const phase = vi.fn(() => { order.push('native-start-published'); });
  const onToolResult = vi.fn();
  const observeToolProgress = vi.fn(() => { throw new Error('Presentation observer failed'); });
  const runTurn = vi.fn(async function* () {
    expect(order).toEqual(['ingress-captured', 'native-start-prepared', 'native-start-published']);
    yield { type: 'text_delta', stream: 'thought', text: 'Inspect' };
    yield { type: 'text_delta', stream: 'thought', text: ' the fixture' };
    yield { type: 'text_delta', stream: 'output', text: 'I will read it.' };
    yield { type: 'text_delta', stream: 'thought', text: 'Locate the file' };
    yield { type: 'tool_call', toolCallId: 'tool-id', title: 'Read', status: 'in_progress', text: 'Reading' };
    throw new Error('Synthetic stop at first native transport execution.');
  });
  const result = await runManagedAcpHarnessAttempt({
    input: {
      agentId: 'member', sessionKey: 'agent:member:agent-team:group:room', sessionId: 'native-id', runId: 'group-run',
      sessionFile: '/synthetic/session', workspaceDir: '/project', provider: 'acp-claude', modelId: 'sonnet',
      model: { api: 'anthropic-messages' }, prompt: 'Group input', timeoutMs: 10_000,
      hostCapabilities: { assertActive: () => {} },
      onExecutionStarted: async () => { await Promise.resolve(); order.push('native-start-prepared'); },
      onExecutionPhase: phase,
      onToolResult,
      userTurnTranscriptRecorder: {
        persistApproved: async () => {}, getAdmissionReceipt: () => ({ entryId: 'group-input' }),
        isBlocked: () => false, hasPersisted: () => true,
        getPersistedMessage: () => ({ role: 'user', content: 'Group input', idempotencyKey: 'group-input' }),
      },
    } as never,
    runtime: { ensureSession: async () => ({ sessionKey: 'owned-acp' }),
      getStatus: async () => ({ models: { currentModelId: 'sonnet' } }), runTurn } as never,
    agent: 'claude', harnessId: 'acp-claude', label: 'Claude',
    assertCurrent: () => {},
    toolProgress: { observe: observeToolProgress, history: () => [], isCurrent: () => true },
  });
  expect(result.terminal.kind).toBe('failed');
  expect(runTurn).toHaveBeenCalledOnce();
  expect(phase).toHaveBeenCalledExactlyOnceWith({ phase: 'model_call_started',
    provider: 'acp-claude', model: 'sonnet', backend: 'acp-claude' });
  // The ordinary native command does not supply a channel reasoning hook.
  const frames = vi.mocked(emitAgentEvent).mock.calls.map(([frame]) => frame)
    .filter(frame => frame.runId === 'group-run');
  const identity = { runId: 'group-run', sessionKey: 'agent:member:agent-team:group:room', sessionId: 'native-id' };
  expect(frames).toMatchObject([
    { ...identity, stream: 'thinking', data: { text: 'Inspect', delta: 'Inspect', itemId: expect.any(String) } },
    { ...identity, stream: 'thinking', data: { text: 'Inspect the fixture', delta: ' the fixture' } },
    { ...identity, stream: 'assistant', data: { text: 'I will read it.' } },
    { ...identity, stream: 'thinking', data: { text: 'Locate the file', delta: 'Locate the file', itemId: expect.any(String) } },
  ]);
  expect(frames[1].data.itemId).toBe(frames[0].data.itemId);
  expect(frames[3].data.itemId).not.toBe(frames[0].data.itemId);
  expect(observeToolProgress).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ toolCallId: 'tool-id', status: 'in_progress' }), frames[3].data.itemId,
  );
  expect(onToolResult).toHaveBeenCalledExactlyOnceWith({ text: 'Reading' });
});

it.each(['completed', 'cancelled'] as const)('splits ACP Thinking when the attempt is %s', async status => {
  fixture.continueAfterPrompt = true;
  initializeGlobalHookRunner({ hooks: [], plugins: [] } as never);
  const runId = `managed-thinking-phases-${status}`;
  const sessionKey = 'agent:main:chat:fixture';
  const sessionId = 'native-id';
  const toolProgress = createRunToolProgress(runId);
  const onReasoningStream = vi.fn();
  const onPartialReply = vi.fn();
  const runTurn = async function* () {
    yield { type: 'text_delta', stream: 'thought', text: 'First' };
    yield { type: 'text_delta', stream: 'thought', text: ' pass' };
    yield { type: 'tool_call', toolCallId: 'one', kind: 'read', status: 'in_progress', text: 'Reading' };
    yield { type: 'tool_call', toolCallId: 'two', kind: 'read', status: 'in_progress', text: 'Reading again' };
    yield { type: 'text_delta', stream: 'thought', text: 'Second' };
    yield { type: 'tool_call', toolCallId: 'one', status: 'completed', text: 'Read' };
    yield { type: 'text_delta', stream: 'thought', text: ' pass' };
    yield { type: 'text_delta', stream: 'output', text: 'Visible reply' };
    yield { type: 'tool_call', toolCallId: 'three', kind: 'read', status: 'pending', text: 'Reading again' };
    yield { type: 'text_delta', stream: 'thought', text: 'Last pass' };
    yield { type: 'done', status };
  };

  const result = await runManagedAcpHarnessAttempt({
    input: { agentId: 'main', sessionKey, sessionId, runId, sessionFile: '/synthetic/session',
      workspaceDir: '/project', provider: 'acp-claude', modelId: 'sonnet', model: { api: 'anthropic-messages' },
      prompt: 'Inspect the fixture.', timeoutMs: 10_000, hostCapabilities: { assertActive: () => {} },
      onReasoningStream, onPartialReply, userTurnTranscriptRecorder: {
        persistApproved: async () => {}, getAdmissionReceipt: () => ({ entryId: 'phase-input' }),
        isBlocked: () => false, hasPersisted: () => true,
        getPersistedMessage: () => ({ role: 'user', content: 'Inspect the fixture.', idempotencyKey: 'phase-input' }),
      } } as never,
    runtime: { ensureSession: async () => ({ sessionKey: 'owned-acp' }),
      getStatus: async () => ({ models: { currentModelId: 'sonnet' } }), runTurn } as never,
    agent: 'claude', harnessId: 'acp-claude', label: 'Claude',
    assertCurrent: () => {},
    toolProgress: { ...toolProgress, isCurrent: () => true },
  });

  const published = vi.mocked(emitAgentEvent).mock.calls.map(([frame]) => frame).filter(frame => frame.runId === runId);
  const frames = published.filter(frame => frame.stream === 'thinking').map(frame => frame.data);
  const ended = status === 'completed';
  expect(frames.every(frame => frame.thinkingSegment === true)).toBe(true);
  expect(frames.map(frame => frame.text ?? frame.phase)).toEqual([
    'First', 'First pass', 'end', 'Second', 'Second pass', 'Last pass', ...(ended ? ['end'] : []),
  ]);
  expect(frames.map(frame => frame.itemId)).toEqual([
    frames[0].itemId, frames[0].itemId, frames[0].itemId, frames[3].itemId, frames[3].itemId,
    frames[5].itemId, ...(ended ? [frames[5].itemId] : []),
  ]);
  expect(new Set(frames.map(frame => frame.itemId)).size).toBe(3);
  expect(toolProgress.snapshot({ runId, sessionId, sessionKey }).tools.map(tool => tool.afterThinkingItemId))
    .toEqual([frames[0].itemId, frames[0].itemId, undefined]);
  expect(result.terminal.kind).toBe(ended ? 'ok' : 'aborted');
  const reply = fixture.entries.at(-1)?.message;
  expect(reply?.idempotencyKey).toEqual(expect.any(String));
  expect(published.find(frame => frame.stream === 'assistant')?.data).toMatchObject({
    itemId: reply?.idempotencyKey, replyHistoryRunId: runId,
  });
  expect(reply?.content).toEqual([
    { type: 'thinking', thinking: 'First pass' },
    { type: 'thinking', thinking: 'Second pass' },
    { type: 'thinking', thinking: 'Last pass' },
    { type: 'text', text: 'Visible reply' },
  ]);
  expect(onReasoningStream).toHaveBeenLastCalledWith({ text: 'First passSecond passLast pass' });
  expect(onPartialReply).toHaveBeenCalledExactlyOnceWith({ text: 'Visible reply' });
});

it.each(['block', 'throw', 'invalid', 'write-failure'])('does not submit or replay a native %s gate rejection', async mode => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'runtime-input-'));
  fixture.continueAfterPrompt = true;
  const install = (handler: () => unknown) => initializeGlobalHookRunner({ hooks: [],
    plugins: [{ id: 'input-policy', status: 'loaded' }],
    typedHooks: [{ pluginId: 'input-policy', hookName: 'before_agent_run', handler }],
  } as never);
  const ensureSession = vi.fn(async () => ({ sessionKey: 'owned-acp' }));
  const runTurn = vi.fn(async function* (turn: { text: string }) {
    expect(turn.text).not.toContain('rejected-private-input-canary');
    yield { type: 'text_delta', stream: 'output', text: '' };
    throw new Error('Stop after observing the actual ACP turn.');
  });
  const attempt = (id: string) => runManagedAcpHarnessAttempt({
    input: { agentId: 'member', sessionKey: 'agent:member:chat:input', sessionId: 'native-id', runId: id,
      sessionFile: '/synthetic/session', workspaceDir: '/project', provider: 'acp-claude', modelId: 'sonnet',
      model: { api: 'anthropic-messages' }, prompt: id, timeoutMs: 10_000,
      hostCapabilities: { assertActive: () => {} }, userTurnTranscriptRecorder: {
        persistApproved: async () => {}, getAdmissionReceipt: () => ({ entryId: id }),
        isBlocked: () => false, hasPersisted: () => true, getPersistedMessage: () => fixture.entries.at(-1)?.message,
      } } as never,
    runtime: { ensureSession, getStatus: async () => ({ models: { currentModelId: 'sonnet' } }), runTurn } as never,
    agent: 'claude', harnessId: 'acp-claude', label: 'Claude',
    assertCurrent: () => {},
    inputDispositions: createManagedInputDisposition(directory),
  });
  try {
    fixture.writeFails = mode === 'write-failure';
    fixture.entries.push({ type: 'message', id: 'blocked', message: { role: 'user', content: 'rejected-private-input-canary' } });
    install(() => { if (mode === 'throw') throw new Error('private-policy-reason');
      return mode === 'block' || mode === 'write-failure'
        ? { outcome: 'block', reason: 'private-policy-reason' } : { outcome: 'ask' }; });
    const blocked = await attempt('blocked');
    expect(blocked.terminal).toMatchObject({ kind: 'failed', source: 'hook:before_agent_run' });
    expect(ensureSession).not.toHaveBeenCalled(); expect(runTurn).not.toHaveBeenCalled();
    expect(fixture.entries[0].message.content).toBe('rejected-private-input-canary');
    expect(JSON.stringify(fixture.entries.at(-1))).not.toContain('private-policy-reason');
    resetGlobalHookRunner();
    install(() => ({ outcome: 'pass' }));
    fixture.writeFails = false;
    fixture.entries.push({ type: 'message', id: 'fresh', message: { role: 'user', content: 'fresh-input' } });
    const next = await attempt('fresh');
    if (mode === 'write-failure') {
      expect(next.terminal).toMatchObject({ kind: 'failed', source: 'hook:before_agent_run' });
      expect(ensureSession).not.toHaveBeenCalled(); expect(runTurn).not.toHaveBeenCalled();
    } else expect(runTurn).toHaveBeenCalledOnce();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it.each(['before-backend', 'backend-cancelled', 'uncertain-dispatch'] as const)('protects a DeepSeek native session after %s', async mode => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'runtime-input-'));
  fixture.continueAfterPrompt = true;
  const modelId = '["deepseek-official","deepseek-flash"]';
  const session = { agentId: 'member', sessionKey: 'agent:member:chat:input', sessionId: 'native-id' };
  const controller = new AbortController();
  const inputDispositions = createManagedInputDisposition(directory);
  const ensureSession = vi.fn(async () => ({ sessionKey: 'owned-acp' }));
  const startTurn = vi.fn(() => {
    if (mode !== 'backend-cancelled') throw new Error('Uncertain dispatch');
    return {
      promptStarted: Promise.resolve(),
      events: (async function* () {})(),
      result: Promise.resolve({ status: 'cancelled', stopReason: 'cancelled' }),
      closeStream: async () => {},
    };
  });
  const settled = vi.fn<(clear: () => void) => void>();
  const attempt = (runId: string, abortSignal?: AbortSignal) => runManagedAcpHarnessAttempt({
    input: {
      ...session, runId, abortSignal,
      sessionFile: '/synthetic/session', workspaceDir: '/project', provider: 'acp-deepseek-harness',
      modelId, model: { api: 'anthropic-messages' }, prompt: 'Fresh user input', timeoutMs: 10_000,
      hostCapabilities: { assertActive: () => {} }, userTurnTranscriptRecorder: {
        persistApproved: async () => {}, getAdmissionReceipt: () => ({ entryId: runId }),
        isBlocked: () => false, hasPersisted: () => true,
      },
    } as never,
    runtime: { ensureSession, getStatus: async () => ({ models: { currentModelId: modelId } }), startTurn } as never,
    agent: 'deepseek-harness', harnessId: 'acp-deepseek-harness', label: 'DeepSeek Harness',
    assertCurrent: () => {},
    inputDispositions: {
      ...inputDispositions,
      prepare: identity => {
        const clear = inputDispositions.prepare(identity);
        if (mode === 'before-backend') controller.abort();
        return clear;
      },
    },
    onNativeSubmissionSettled: settled,
  });
  try {
    expect(await attempt('first', controller.signal)).toMatchObject({
      terminal: { kind: mode === 'uncertain-dispatch' ? 'failed' : 'aborted' },
      replayMetadata: { replaySafe: false },
    });
    const verifyDisposition = () => inputDispositions.assertClear({ ...session, runId: 'first' });
    expect(verifyDisposition).toThrow('uncertain');
    if (mode === 'before-backend') {
      expect(startTurn).not.toHaveBeenCalled();
      expect(settled).toHaveBeenCalledOnce();
      const [clear] = settled.mock.calls[0];
      clear();
      expect(verifyDisposition).not.toThrow();
    } else {
      expect(await attempt('new-input')).toMatchObject({ terminal: { kind: 'failed', source: 'hook:before_agent_run' } });
      expect(startTurn).toHaveBeenCalledOnce();
      expect(settled).not.toHaveBeenCalled();
    }
    expect(ensureSession).toHaveBeenCalledOnce();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
