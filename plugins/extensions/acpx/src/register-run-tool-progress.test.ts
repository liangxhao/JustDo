import { captureSessionEntryCurrentCheckAsync } from 'openclaw/plugin-sdk/session-binding-runtime';
import { expect, it, vi } from 'vitest';

import type { OpenClawPluginApi } from '../runtime-api.js';
import { registerRunToolProgress } from './register-run-tool-progress.js';
import { appendRunToolHistory } from './run-tool-history.js';

vi.mock('openclaw/plugin-sdk/session-binding-runtime', () => ({ captureSessionEntryCurrentCheckAsync: vi.fn() }));
vi.mock('./run-tool-history.js', () => ({ appendRunToolHistory: vi.fn() }));

const session = { sessionKey: 'agent:main:acp:child', sessionId: 'physical' };
const identity = { ...session, runId: 'run' };
const opaqueCallId = expect.stringMatching(/^acp-tool:/u);

function setup() {
  vi.mocked(appendRunToolHistory).mockReset().mockResolvedValue(undefined);
  const nativeEntry = { sessionId: session.sessionId, lifecycleRevision: 'revision' };
  const readEntry = vi.fn(async (_scope: { agentId: string; sessionKey?: string }) => ({ ...nativeEntry }));
  vi.mocked(captureSessionEntryCurrentCheckAsync).mockReset().mockImplementation(async ({ isActive, agentId, sessionKey, storePath }) => {
    const entry = storePath ? { ...nativeEntry } : await readEntry({ agentId, sessionKey });
    return {
      entry,
      source: () => {
        if (isActive?.() === false) throw new Error('Fixture transport changed');
        if (entry.sessionId !== nativeEntry.sessionId || entry.lifecycleRevision !== nativeEntry.lifecycleRevision)
          throw new Error('Fixture session changed');
      },
      release: vi.fn(),
    } as never;
  });
  const onAgentEvent = vi.fn<OpenClawPluginApi['runtime']['events']['onAgentEvent']>(() => () => {});
  const onDispose = vi.fn<NonNullable<OpenClawPluginApi['lifecycle']['onDispose']>>(() => () => {});
  const register = vi.fn<OpenClawPluginApi['registerGatewayMethod']>();
  const backendOwner = vi.fn(() => ({}));
  backendOwner.mockReturnValue({});
  const config = { acp: { enabled: true, allowedAgents: ['codex'] } };
  const readConfig = vi.fn(() => config);
  const capture = registerRunToolProgress({
    lifecycle: { onDispose },
    runtime: { agent: { session: { getSessionEntry: () => ({ ...nativeEntry }) } }, config: { current: readConfig },
      events: { onAgentEvent } },
    registerGatewayMethod: register,
  } as never, backendOwner, () => [], () => false);

  const [method, handler, options] = register.mock.calls[0];
  expect(method).toBe('acpx.runProgress.read');
  expect(options).toEqual({ scope: 'operator.admin', profileAccess: 'required' });
  const [emit] = onAgentEvent.mock.calls[0];
  const read = async (params: unknown = identity, hasCurrentClientAuthority?: () => boolean) => {
    const respond = vi.fn();
    await handler({ params, respond, hasCurrentClientAuthority } as never);
    return respond.mock.calls[0];
  };
  const event = (seq: number, stream: string, data: Record<string, unknown>,
    fields: { sessionId?: string; runId?: string; lifecycleGeneration?: string;
      controlUiVisible?: boolean; projectSessionMessages?: boolean } = {}) => {
    const { lifecycleGeneration = 'gateway', controlUiVisible, projectSessionMessages, ...rest } = fields;
    // The native SDK exposes this field in-process but omits it from ordinary wire frames.
    emit(Object.defineProperties({ runId: identity.runId, sessionKey: session.sessionKey, seq, stream,
      data, ts: 100, ...rest }, {
      lifecycleGeneration: { value: lifecycleGeneration },
      controlUiVisible: { value: controlUiVisible },
      projectSessionMessages: { value: projectSessionMessages },
    }));
  };
  const claimTransport = (runId = identity.runId, agent = 'codex') => capture(backendOwner(), {
    handle: { sessionKey: session.sessionKey, agentId: 'main', backend: 'acpx', runtimeSessionName: 'native' },
    requestId: runId,
    mode: 'prompt',
    text: 'Fixture',
  }, agent)?.observe;
  return { nativeEntry, read, readEntry, readConfig, event, backendOwner, capture, claimTransport, config,
    dispose: onDispose.mock.calls[0][0] };
}

it('reads compact in-flight ACP tools by verified run and stops exposing them after exact settlement', async () => {
  const { read, readEntry, readConfig, event, claimTransport } = setup();
  const command = 'printf "private fixture note"';
  const tool = { type: 'tool_call' as const, toolCallId: 'adapter-private-id',
    tag: 'tool_call', kind: 'execute' as const, title: command, status: 'in_progress' as const,
    text: 'private args and output', rawInput: { command } };
  expect(await read()).toEqual([true, { snapshot: null }]);
  expect(await read({ sessionKey: 'agent:main:chat:ordinary', sessionId: 'ordinary' }))
    .toEqual([true, { snapshot: null }]);
  expect(readEntry).not.toHaveBeenCalled();

  event(2, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId });
  readEntry.mockClear();
  expect(await read()).toEqual([true, { snapshot: null }]);
  expect(readEntry).not.toHaveBeenCalled();
  const observe = claimTransport()!;
  observe(tool);
  expect(await read()).toEqual([true, { snapshot: { ...identity,
    tools: [{ id: 1, kind: 'execute', status: 'in_progress', toolCallId: opaqueCallId,
      input: JSON.stringify({ command }), inputRevision: 1 }] } }]);
  observe({ type: 'tool_call', tag: 'tool_call_update', toolCallId: tool.toolCallId,
    title: 'Bash', status: 'completed', text: '' });
  observe({ ...tool, kind: undefined, rawInput: undefined });
  observe({ ...tool, toolCallId: 'another-adapter-id', kind: undefined,
    title: 'Search for private fixture note', rawInput: { query: 'private fixture note' } });
  observe({ type: 'tool_call', toolCallId: 'another-adapter-id', tag: 'tool_call_update',
    title: 'Search for private fixture note', text: '' });
  observe({ ...tool, toolCallId: 'web', kind: 'fetch',
    title: 'https://fixture.invalid/private-note', rawInput: undefined });
  const finished = { id: 1, kind: 'execute', status: 'completed', title: 'Bash', toolCallId: opaqueCallId,
    inputRevision: 1 };
  const tools = [{ ...finished, input: JSON.stringify({ command }) },
    { id: 2, kind: 'tool', status: 'in_progress', toolCallId: opaqueCallId,
      input: '{"query":"private fixture note"}', inputRevision: 2 },
    { id: 3, kind: 'fetch', status: 'in_progress', toolCallId: opaqueCallId }];
  readEntry.mockClear();
  readConfig.mockClear();
  expect(await read(session)).toEqual([true, { snapshot: { ...identity, tools } }]);
  expect(await read({ ...identity, sessionId: 'wrong' })).toEqual([true, { snapshot: null }]);
  expect(await read({ ...identity, runId: 'wrong' })).toEqual([true, { snapshot: null }]);
  expect(await read({ ...identity, agentId: 'main' })).toMatchObject([false, undefined, { code: 'INVALID_REQUEST' }]);
  expect(readEntry).toHaveBeenCalledExactlyOnceWith({ agentId: 'main', sessionKey: session.sessionKey });
  expect(readConfig).toHaveBeenCalledTimes(2);

  event(1, 'lifecycle', { phase: 'end', executionSettled: true }, { sessionId: session.sessionId });
  event(3, 'lifecycle', { phase: 'end' }, { sessionId: session.sessionId });
  event(4, 'lifecycle', { phase: 'end', executionSettled: true }, { sessionId: 'wrong' });
  event(5, 'lifecycle', { phase: 'end', executionSettled: true }, {
    sessionId: session.sessionId, lifecycleGeneration: 'old-gateway',
  });
  expect(await read()).toEqual([true, { snapshot: { ...identity, tools } }]);
  event(6, 'lifecycle', { phase: 'end', executionSettled: true }, { sessionId: session.sessionId });
  expect(await read()).toEqual([true, { snapshot: null }]);
  expect(await read({ ...identity, includeRetired: true })).toEqual([true, { snapshot: null,
    retired: { ...identity, tools: [finished] } }]);
});

it('captures adapter-published thought and tool details for the exact native transport', async () => {
  const { read, event, backendOwner, capture, config } = setup();
  const target = 'future-adapter';
  config.acp.allowedAgents = [target];
  const signal = new AbortController();
  const turn = {
    handle: { sessionKey: session.sessionKey, backend: 'acpx', runtimeSessionName: 'native' },
    requestId: identity.runId,
    mode: 'prompt' as const,
    text: 'User input excluded from progress',
    signal: signal.signal,
  };
  expect(capture(backendOwner(), turn, target)).toBeUndefined();
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId });
  expect(capture({}, turn, target)).toBeUndefined();
  expect(capture(backendOwner(), { ...turn, handle: { ...turn.handle, backend: 'different-backend' } }, target))
    .toBeUndefined();
  expect(capture(backendOwner(), { ...turn, handle: { ...turn.handle, sessionKey: 'agent:other:acp:child' } }, target))
    .toBeUndefined();

  const oldObserver = capture(backendOwner(), turn, target)!;
  const observer = capture(backendOwner(), turn, target)!;
  oldObserver.observe({ type: 'text_delta', stream: 'thought', text: 'Retired transport' });
  observer.observe({ type: 'text_delta', stream: 'output', text: 'Assistant output excluded from progress' });
  observer.observe({ type: 'text_delta', stream: 'thought', text: 'Plan fixture\r\n' });
  await oldObserver.close();
  observer.observe({ type: 'text_delta', stream: 'thought', text: 'then read' });
  const tool = {
    type: 'tool_call' as const, toolCallId: 'adapter-only', kind: 'read' as const, status: 'in_progress',
    title: '\u001b[31mRead fixture\nfile\u001b[0m', text: 'Tool output excluded from progress',
    locations: [{ path: 'project/fixture.md' }], rawInput: { path: 'ignored.md', encoding: 'ignored' },
    rawOutput: { content: 'ignored' }, content: [{ type: 'content', content: { text: 'ignored' } }],
  };
  observer.observe(tool);
  const completion = { type: tool.type, toolCallId: tool.toolCallId, title: 'tool call',
    status: 'completed', text: tool.text };
  observer.observe(completion);
  event(2, 'acp', { phase: 'runtime_event', eventType: 'tool_call', toolCallId: 'diagnostic-only',
    status: 'in_progress', title: 'Diagnostic duplicate' });
  const firstTool = { id: 2, kind: 'read', status: 'completed', title: 'Read fixture file', target: 'project/fixture.md',
    toolCallId: opaqueCallId, input: '{"path":"ignored.md","encoding":"ignored"}', inputRevision: 1 };
  expect(await read()).toEqual([true, { snapshot: { ...identity, outputThroughId: 0,
    thinking: [{ id: 1, text: 'Plan fixture\nthen read', active: false }], tools: [firstTool] } }]);

  observer.observe({ type: 'text_delta', stream: 'output', text: 'I found the file.' });
  observer.observe({ type: 'text_delta', stream: 'thought', text: 'Check the file next.' });
  observer.observe(completion);
  expect(await read()).toEqual([true, { snapshot: { ...identity, outputThroughId: 2, thinking: [
    { id: 1, text: 'Plan fixture\nthen read', active: false },
    { id: 3, text: 'Check the file next.', active: true },
  ], tools: [firstTool] } }]);

  const secret = 'sk-synthetic-very-long-credential-only-for-redaction';
  observer.observe({ type: 'text_delta', stream: 'thought', text: `\nAuthorization: Bearer ${secret}\n${'a'.repeat(16_001)}` });
  const fallback = { ...tool, toolCallId: 'second-adapter-id', locations: [], rawInput: { file_path: 'project/fallback.md' },
    title: `Authorization: Bearer ${secret}\n${'b'.repeat(241)}` };
  observer.observe(fallback);
  const snapshot = (await read())[1].snapshot;
  expect(snapshot.outputThroughId).toBe(2);
  expect(snapshot.thinking).toEqual([{ id: 3, text: expect.any(String), active: false }]);
  expect(snapshot.thinking[0].text.length).toBeLessThanOrEqual(16_000);
  expect(snapshot.thinking[0].text.length).toBeGreaterThan(15_000);
  expect(snapshot.thinking[0].text).not.toContain(secret);
  expect(snapshot.tools).toEqual([firstTool, expect.objectContaining({ id: 4, target: 'project/fallback.md' })]);
  expect(snapshot.tools[1].title).toHaveLength(240);
  expect(snapshot.tools[1].title).not.toContain(secret);
  expect(snapshot.tools[1].title).not.toMatch(/\r|\n/u);
  observer.observe({ type: 'text_delta', stream: 'output', text: 'I checked the file.' });
  expect((await read())[1].snapshot.outputThroughId).toBe(4);
  observer.observe({ type: 'text_delta', stream: 'thought', text: 'Checking whether anything remains.' });
  observer.observe({ type: 'text_delta', stream: 'output', text: '\n ' });
  const beforeClose = (await read())[1].snapshot;
  expect(beforeClose.outputThroughId).toBe(4);
  expect(beforeClose.thinking.at(-1)).toMatchObject({ id: 5, active: true });
  await observer.close();
  expect((await read())[1].snapshot.thinking.at(-1)).toMatchObject({ id: 5, active: false });
  const [write] = vi.mocked(appendRunToolHistory).mock.calls[0];
  expect(write).toMatchObject({ ...identity, agentId: 'main', tools: [
    { status: 'completed', toolCallId: snapshot.tools[0].toolCallId, input: firstTool.input },
  ] });
  expect(write.source).not.toThrow();

  signal.abort();
  expect(write.source).toThrow('Fixture transport changed');
  observer.observe({ ...tool, toolCallId: 'unowned-after-abort' });
  expect(await read()).toEqual([true, { snapshot: null }]);
  event(3, 'lifecycle', { phase: 'end', executionSettled: true }, { sessionId: session.sessionId });
  observer.observe(tool);
  expect(await read()).toEqual([true, { snapshot: null }]);
});

it('cannot append a completed Tool after the observed session changes during writer preparation', async () => {
  const { capture, backendOwner, event, nativeEntry } = setup();
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId });
  const observer = capture(backendOwner(), {
    handle: { sessionKey: session.sessionKey, backend: 'acpx', runtimeSessionName: 'native' },
    requestId: identity.runId, mode: 'prompt', text: 'Fixture',
  }, 'codex')!;
  const tool = { type: 'tool_call' as const, toolCallId: 'completed-read', kind: 'read' as const,
    status: 'completed', text: '', rawInput: { path: 'fixture.md' } };
  observer.observe(tool);
  const prepared = Promise.withResolvers<Awaited<ReturnType<typeof captureSessionEntryCurrentCheckAsync>>>();
  vi.mocked(captureSessionEntryCurrentCheckAsync).mockReturnValueOnce(prepared.promise);
  const closed = observer.close();
  await vi.waitFor(() => expect(captureSessionEntryCurrentCheckAsync).toHaveBeenCalledOnce());
  nativeEntry.lifecycleRevision = 'successor';
  prepared.resolve({ entry: { ...nativeEntry }, source: vi.fn(), release: vi.fn() } as never);
  await closed;
  expect(appendRunToolHistory).not.toHaveBeenCalled();
});

it('does not restore a tool observation whose owner denied history before settlement', async () => {
  const { capture, backendOwner, event, config, read } = setup();
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId });
  const observer = capture(backendOwner(), {
    handle: { sessionKey: session.sessionKey, backend: 'acpx', runtimeSessionName: 'native' },
    requestId: identity.runId, mode: 'prompt', text: 'Fixture',
  }, 'codex')!;
  const tool = { type: 'tool_call' as const, toolCallId: 'completed-read', kind: 'read' as const,
    status: 'completed', text: '', rawInput: { path: 'fixture.md' } };
  observer.observe(tool);
  config.acp.enabled = false;
  await observer.close();
  config.acp.enabled = true;
  event(2, 'lifecycle', { phase: 'end', executionSettled: true }, { sessionId: session.sessionId });

  expect(appendRunToolHistory).not.toHaveBeenCalled();
  expect(await read({ ...identity, includeRetired: true })).toEqual([true, { snapshot: null }]);
});

it.each(['caller', 'session', 'run set'] as const)('withholds progress when the %s changes during the worker read', async changed => {
  const { read, readEntry, event, claimTransport, nativeEntry } = setup();
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId });
  expect(claimTransport()).toBeDefined();
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<typeof nativeEntry>();
  readEntry.mockImplementationOnce(() => {
    started.resolve();
    return pending.promise;
  });
  let authorized = true;
  const response = read(session, () => authorized);
  await started.promise;
  const originalEntry = { ...nativeEntry };
  if (changed === 'caller') authorized = false;
  else if (changed === 'session') nativeEntry.lifecycleRevision = 'successor';
  else {
    event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId, runId: 'second' });
    expect(claimTransport('second')).toBeDefined();
  }
  pending.resolve(originalEntry);
  expect(await response).toEqual([true, { snapshot: null }]);
  expect(readEntry).toHaveBeenCalledOnce();
});

it('rejects ambiguous current runs and retires snapshots across revision, owner and plugin lifecycle changes', async () => {
  const { read, readEntry, event, nativeEntry, backendOwner, claimTransport, config, dispose } = setup();
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId });
  expect(claimTransport()).toBeDefined();
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId, runId: 'concurrent' });
  expect(await read(session)).toEqual([true, { snapshot: { ...identity, tools: [] } }]);
  expect(claimTransport('concurrent')).toBeDefined();
  readEntry.mockClear();
  expect(await read(session)).toEqual([true, { snapshot: null }]);
  expect(readEntry).toHaveBeenCalledTimes(1);
  expect(await read()).toEqual([true, { snapshot: { ...identity, tools: [] } }]);

  nativeEntry.lifecycleRevision = 'replacement';
  expect(await read()).toEqual([true, { snapshot: null }]);
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId, runId: 'replacement' });
  expect(claimTransport('replacement')).toBeDefined();
  expect(await read(session)).toEqual([true, { snapshot: { ...session, runId: 'replacement', tools: [] } }]);
  config.acp.enabled = false;
  expect(await read(session)).toEqual([true, { snapshot: null }]);

  config.acp.enabled = true;
  backendOwner.mockReturnValue({});
  expect(await read(session)).toEqual([true, { snapshot: null }]);
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId, runId: 'new-owner' });
  expect(claimTransport('new-owner')).toBeDefined();
  expect(await read(session)).toEqual([true, { snapshot: { ...session, runId: 'new-owner', tools: [] } }]);
  nativeEntry.sessionId = 'different-physical-session';
  expect(await read(session)).toEqual([true, { snapshot: null }]);
  dispose();
  expect(await read(session)).toEqual([true, { snapshot: null }]);
});

it('ignores explicitly hidden lifecycle starts even if the ACP transport requests capture', async () => {
  const { read, readEntry, event, claimTransport } = setup();
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId, controlUiVisible: false });
  expect(claimTransport()).toBeUndefined();
  event(2, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId, projectSessionMessages: false });
  expect(claimTransport()).toBeUndefined();
  expect(await read()).toEqual([true, { snapshot: null }]);
  expect(readEntry).not.toHaveBeenCalled();
});

it('retains only adapter-settled tools from a short run for an explicit, current post-run read', async () => {
  vi.useFakeTimers();
  try {
    const { event, read, nativeEntry, claimTransport } = setup();
    event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId });
    const observe = claimTransport()!;
    observe({ type: 'text_delta', stream: 'thought', text: 'Ephemeral fixture thought' });
    const finished = { type: 'tool_call' as const, toolCallId: 'fast-read', kind: 'read' as const,
      title: 'Read fixture', status: 'completed' as const };
    observe(finished);
    observe({ ...finished, toolCallId: 'incomplete', status: 'in_progress' });
    const explicit = { ...identity, includeRetired: true };
    expect(await read(explicit)).toMatchObject([true, { snapshot: { ...identity } }]);
    event(2, 'lifecycle', { phase: 'end', executionSettled: true }, { sessionId: session.sessionId });
    expect(await read(session)).toEqual([true, { snapshot: null }]);
    expect(await read()).toEqual([true, { snapshot: null }]);
    expect(await read({ ...session, includeRetired: true }))
      .toMatchObject([false, undefined, { code: 'INVALID_REQUEST' }]);
    expect(await read({ ...explicit, runId: 'different-run' })).toEqual([true, { snapshot: null }]);
    expect(await read(explicit)).toEqual([true, { snapshot: null, retired: { ...identity,
      tools: [{ id: 2, kind: 'read', title: 'Read fixture', status: 'completed', toolCallId: opaqueCallId }] } }]);
    nativeEntry.lifecycleRevision = 'successor';
    expect(await read(explicit)).toEqual([true, { snapshot: null }]);
    nativeEntry.lifecycleRevision = 'revision';
    vi.advanceTimersByTime(15_000);
    expect(await read(explicit)).toMatchObject([true, { retired: { ...identity } }]);
    vi.advanceTimersByTime(45_000);
    expect(await read(explicit)).toEqual([true, { snapshot: null }]);
  } finally {
    vi.useRealTimers();
  }
});

it('retires active and settled observations when their exact ACP target is removed from the hot allowlist', async () => {
  const { event, read, readEntry, claimTransport, config } = setup();
  const finished = { type: 'tool_call' as const, toolCallId: 'fast-read', kind: 'read' as const,
    status: 'completed' as const };
  config.acp.allowedAgents = ['Codex', 'Claude'];
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId });
  const observe = claimTransport(identity.runId, 'claude')!;
  observe(finished);
  event(1, 'lifecycle', { phase: 'start' }, { sessionId: session.sessionId, runId: 'settled' });
  claimTransport('settled', 'claude')!(finished);
  event(2, 'lifecycle', { phase: 'end', executionSettled: true }, { sessionId: session.sessionId, runId: 'settled' });
  const settledRequest = { ...identity, runId: 'settled', includeRetired: true };
  expect(await read()).toMatchObject([true, { snapshot: identity }]);
  expect(await read(settledRequest)).toMatchObject([true, { retired: { runId: 'settled' } }]);

  config.acp.allowedAgents = ['codex'];
  readEntry.mockClear();
  expect(await read()).toEqual([true, { snapshot: null }]);
  expect(await read(settledRequest)).toEqual([true, { snapshot: null }]);
  expect(readEntry).not.toHaveBeenCalled();

  config.acp.allowedAgents = ['codex', 'claude'];
  observe(finished);
  expect(await read()).toEqual([true, { snapshot: null }]);
  expect(await read(settledRequest)).toEqual([true, { snapshot: null }]);
});
