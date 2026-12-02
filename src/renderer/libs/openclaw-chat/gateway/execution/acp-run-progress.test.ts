import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ChatController } from '../chat-controller';
import type { GatewayClient, GatewayEventFrame } from '../client';
import { AcpRunProgress, type AcpRunToolProgress } from './acp-run-progress';

const METHOD = 'acpx.runProgress.read';
const SESSION_KEY = 'agent:worker:acp:one';
const SESSION_ID = 'physical-session';
const TOOL: AcpRunToolProgress = { id: 1, kind: 'execute', status: 'in_progress' };
const TOOL_CALL_ID = 'acp-tool:39e96982-12f5-46ec-ae89-76597e68c36e:1';
const document = Object.defineProperty(new EventTarget(), 'hidden', {
  configurable: true,
  get: () => false,
}) as Document;

function snapshot(
  tools: AcpRunToolProgress[],
  { sessionKey = SESSION_KEY, sessionId = SESSION_ID, runId = 'run-1' } = {},
) {
  return { snapshot: { sessionKey, sessionId, runId, tools } };
}

function setup(getAcknowledgedRunId: () => string | null = () => null) {
  const request = vi.fn().mockResolvedValue({ snapshot: null });
  const client = { generation: 1, request };
  const state = new ChatController().state;
  Object.assign(state, {
    connected: true,
    client: client as unknown as GatewayClient,
    hello: { type: 'hello-ok', protocol: 3, features: { methods: [METHOD] } },
    sessionKey: SESSION_KEY,
    currentSessionId: SESSION_ID,
  });
  const progress = new AcpRunProgress(() => state, getAcknowledgedRunId);
  cleanup = progress.observe(document, vi.fn());
  return { progress, state, client, request };
}

function lifecycle(
  phase: 'start' | 'end',
  executionSettled = false,
  runId = 'run-1',
): GatewayEventFrame {
  return {
    type: 'event',
    event: 'agent',
    payload: {
      sessionKey: SESSION_KEY,
      sessionId: SESSION_ID,
      runId,
      stream: 'lifecycle',
      data: { phase, executionSettled },
    },
  };
}

function runAlias(sessionId = SESSION_ID): GatewayEventFrame {
  return {
    type: 'event',
    event: 'sessions.changed',
    payload: {
      sessionKey: SESSION_KEY, sessionId, phase: 'model',
      runId: 'run-1', clientRunId: 'client-run',
    },
  };
}

let cleanup: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test.each([
  [undefined, 'agent:main:justdo:unknown', false],
  ['another-runtime', 'agent:main:justdo:non-acp', false],
  ['openclaw', 'agent:main:justdo:embedded', false],
  ['acp-opencode', 'agent:main:justdo:external', true],
  ['acpx', SESSION_KEY, true],
  ['openclaw', SESSION_KEY, true],
  ['acpx', 'acp:unscoped-child', true],
] as const)('uses the native %s history route on %s to decide whether ACP progress is needed', async (
  runtimeId, sessionKey, shouldReadProgress,
) => {
  const controller = new ChatController();
  const request = vi.fn(async (method: string) => method === 'chat.history'
    ? { messages: [], sessionId: SESSION_ID, sessionInfo: {
        key: sessionKey, sessionId: SESSION_ID, agentRuntime: { id: runtimeId },
      } }
    : { snapshot: null });
  Object.assign(controller.state, {
    client: { generation: 1, request, stop: vi.fn() } as unknown as GatewayClient,
    connected: true,
    hello: { type: 'hello-ok', protocol: 3, features: { methods: [METHOD] } },
    sessionKey,
  });
  cleanup = controller.observeAcpRunProgress(document, vi.fn());

  expect(await controller.loadHistory()).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  const transport = controller as unknown as { handleEvent(event: GatewayEventFrame): void };
  const start = lifecycle('start');
  transport.handleEvent({ ...start, payload: { ...start.payload as object, sessionKey } });
  transport.handleEvent({ type: 'event', event: 'session.tool', payload: {
    sessionKey, sessionId: SESSION_ID, stream: 'tool', data: { phase: 'start' },
  } });
  await vi.advanceTimersByTimeAsync(2_600);

  expect(request.mock.calls.some(([method]) => method === METHOD)).toBe(shouldReadProgress);
  controller.disconnect();
});

test('a matching tool start after quiet preparation recovers progress before assistant text', async () => {
  const { progress, request } = setup();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(request).toHaveBeenCalledTimes(1);

  request.mockResolvedValueOnce(snapshot([])).mockResolvedValueOnce(snapshot([TOOL]));
  progress.onGatewayEvent({
    type: 'event',
    event: 'session.tool',
    payload: {
      sessionKey: SESSION_KEY,
      stream: 'tool',
      data: { phase: 'start' },
    },
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.tools ?? []).toEqual([]);
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current?.tools ?? []).toEqual([TOOL]);
  expect(request).toHaveBeenLastCalledWith(
    METHOD,
    { sessionKey: SESSION_KEY, sessionId: SESSION_ID },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});

test('updates the output boundary even when live process rows have not changed', async () => {
  const { progress, request } = setup();
  const live = snapshot([TOOL]).snapshot;
  request
    .mockResolvedValueOnce({ snapshot: { ...live, outputThroughId: 0 } })
    .mockResolvedValueOnce({ snapshot: { ...live, outputThroughId: 1 } })
    .mockResolvedValueOnce({ snapshot: { ...live, outputThroughId: -1 } });

  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current).toEqual({ runId: live.runId, tools: [TOOL], outputThroughId: 0 });
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current).toEqual({ runId: live.runId, tools: [TOOL], outputThroughId: 1 });
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current).toBeNull();
});

test('updates live args and omits malformed or oversized values without dropping the tool', async () => {
  const { progress, request } = setup();
  const tool = { ...TOOL, toolCallId: TOOL_CALL_ID };
  request
    .mockResolvedValueOnce(snapshot([{ ...tool, input: '{"command":"first"}' }]))
    .mockResolvedValueOnce(snapshot([{ ...tool, input: '{"command":"second"}' }]))
    .mockResolvedValueOnce(snapshot([{ ...tool, input: JSON.stringify('界'.repeat(3_000)) }]))
    .mockResolvedValueOnce(snapshot([{ ...tool, input: '{"command":' }]))
    .mockResolvedValueOnce(snapshot([tool, { ...tool, id: 2 }]));

  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.tools).toEqual([{ ...tool, input: { command: 'first' } }]);
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current?.tools).toEqual([{ ...tool, input: { command: 'second' } }]);
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current?.tools).toEqual([tool]);
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current?.tools).toEqual([tool]);
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current).toBeNull();
});

test('preserves reported tool kinds alongside rows with unknown statuses', async () => {
  const { progress, request } = setup();
  const tools = [
    TOOL,
    { id: 2, kind: 'new_kind', status: 'completed', title: 'Process fixture' },
    { id: 3, kind: 'read', status: 'paused' },
  ];
  const live = snapshot([]).snapshot;
  request
    .mockResolvedValueOnce({ snapshot: { ...live, tools } })
    .mockResolvedValueOnce({ snapshot: { ...live, tools: [...tools, { ...TOOL, id: 3 }] } });

  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.tools).toEqual([
    TOOL,
    tools[1],
  ]);
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current).toBeNull();
});

test('a stale response on a replaced connection cannot restore a previous observation', async () => {
  const { progress, client, state, request } = setup();
  const late = Promise.withResolvers<unknown>();
  request.mockResolvedValueOnce(snapshot([TOOL])).mockReturnValueOnce(late.promise);
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current?.tools ?? []).toEqual([TOOL]);
  const signal = request.mock.calls[1][2].signal as AbortSignal;

  client.generation += 1;
  state.hello = { ...state.hello! };
  request.mockResolvedValueOnce(snapshot([{ ...TOOL, id: 2, kind: 'search' }]));
  progress.sync();
  expect(signal.aborted).toBe(true);
  expect(progress.current?.tools ?? []).toEqual([]);

  late.resolve(snapshot([{ ...TOOL, status: 'completed' }]));
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.tools ?? []).toEqual([{ ...TOOL, id: 2, kind: 'search' }]);
});

test('only the exact settled lifecycle retires a current tool snapshot immediately', async () => {
  const { progress, request } = setup();
  request.mockResolvedValue(snapshot([TOOL]));
  progress.onGatewayEvent(lifecycle('start'));
  await vi.advanceTimersByTimeAsync(1);
  expect(request).toHaveBeenCalledWith(
    METHOD,
    { sessionKey: SESSION_KEY, sessionId: SESSION_ID, runId: 'run-1' },
    expect.anything(),
  );
  expect(progress.current?.tools ?? []).toEqual([TOOL]);
  progress.onGatewayEvent(lifecycle('end'));
  expect(progress.current?.tools ?? []).toEqual([TOOL]);

  progress.onGatewayEvent(lifecycle('end', true));
  expect(progress.current?.tools ?? []).toEqual([]);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(progress.current?.tools ?? []).toEqual([]);
});

test('reads the exact retired tool once when the run settles before the first poll', async () => {
  const { progress, request } = setup();
  const completed = { ...TOOL, toolCallId: TOOL_CALL_ID, status: 'completed' as const };
  request.mockResolvedValue({
    snapshot: null,
    retired: snapshot([{ ...completed, input: '{"command":"omitted"}' }]).snapshot,
  });

  progress.onGatewayEvent(lifecycle('start'));
  progress.onGatewayEvent(lifecycle('end', true));
  await vi.advanceTimersByTimeAsync(1);

  expect(request).toHaveBeenCalledWith(
    METHOD,
    { sessionKey: SESSION_KEY, sessionId: SESSION_ID, runId: 'run-1', includeRetired: true },
    expect.anything(),
  );
  expect(progress.current).toEqual({ runId: 'run-1', tools: [completed], retired: true });
  progress.onGatewayEvent(lifecycle('end', true), 'run-1');
  await vi.advanceTimersByTimeAsync(3_000);
  expect(request).toHaveBeenCalledTimes(1);
  expect(progress.current?.retired).toBe(true);
});

test.each([
  ['same revision', 1, 'completed'],
  ['same revision before completion was observed', 1, 'in_progress'],
  ['changed revision', 2, 'completed'],
  ['unavailable receipt', undefined, 'completed'],
] as const)('hands off visible tool arguments with %s', async (_label, revision, status) => {
  const { progress, request } = setup();
  const tool = { ...TOOL, toolCallId: TOOL_CALL_ID, status: 'completed' as const };
  const input = { command: 'fixture' };
  const live = { ...tool, input, inputRevision: 1, status };
  const receipt = Promise.withResolvers<unknown>();
  request.mockResolvedValueOnce(snapshot([{ ...live, input: JSON.stringify(input) }])).mockReturnValueOnce(receipt.promise);
  progress.onGatewayEvent(lifecycle('start'));
  await vi.advanceTimersByTimeAsync(1);

  progress.onGatewayEvent(lifecycle('end', true));
  expect(progress.current).toEqual(status === 'completed' ? { runId: 'run-1', tools: [live], retired: true } : null);
  await vi.advanceTimersByTimeAsync(650);
  receipt.resolve({ snapshot: null, retired: revision === undefined ? undefined :
    snapshot([{ ...tool, inputRevision: revision }]).snapshot });
  await vi.advanceTimersByTimeAsync(1);

  expect(progress.current).toEqual(revision === undefined ? null : {
    runId: 'run-1', retired: true,
    tools: [revision === 1 ? { ...live, status: 'completed' } : { ...tool, inputRevision: revision }],
  });
});

test('reissues an aborted exact retired read after reattaching to the same binding', async () => {
  const { progress, request } = setup();
  const pending = Promise.withResolvers<unknown>();
  const completed = { ...TOOL, status: 'completed' as const };
  request.mockReturnValueOnce(pending.promise);
  progress.onGatewayEvent(lifecycle('start'));
  progress.onGatewayEvent(lifecycle('end', true));
  await vi.advanceTimersByTimeAsync(1);

  cleanup?.();
  expect(request.mock.lastCall?.[2].signal.aborted).toBe(true);
  request.mockResolvedValue({ snapshot: null, retired: snapshot([completed]).snapshot });
  cleanup = progress.observe(document, vi.fn());
  pending.resolve({ snapshot: null, retired: snapshot([{ ...completed, id: 2 }]).snapshot });
  await vi.advanceTimersByTimeAsync(1);

  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'run-1', includeRetired: true });
  expect(progress.current).toEqual({ runId: 'run-1', tools: [completed], retired: true });
});

test.each(['same run', 'successor'] as const)(
  'a terminal received while hidden only reads for a previously displayed %s',
  async display => {
    const { progress, request } = setup();
    request.mockResolvedValue(snapshot([TOOL]));
    progress.onGatewayEvent(lifecycle('start'));
    await vi.advanceTimersByTimeAsync(1);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    if (display === 'successor') progress.onGatewayEvent(lifecycle('start', false, 'next-run'));
    progress.onGatewayEvent(lifecycle('end', true), 'run-1');
    await vi.advanceTimersByTimeAsync(650);
    expect(request).toHaveBeenCalledTimes(1);

    const completed = { ...TOOL, status: 'completed' as const };
    request.mockResolvedValue({ snapshot: null, retired: snapshot([completed]).snapshot });
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(1);

    if (display === 'same run') {
      expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'run-1', includeRetired: true });
      expect(progress.current).toEqual({ runId: 'run-1', tools: [completed], retired: true });
    } else {
      expect(request.mock.lastCall?.[1]).not.toHaveProperty('includeRetired');
      expect(progress.current).toBeNull();
    }
  },
);

test('a terminal wire alias keeps its native run live when the active producer still exists', async () => {
  const { progress, request } = setup(() => 'client-run');
  request.mockResolvedValue(snapshot([TOOL]));
  progress.onGatewayEvent(runAlias());
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.clientRunId).toBe('client-run');

  progress.onGatewayEvent(lifecycle('end', true, 'client-run'));
  await vi.advanceTimersByTimeAsync(650);
  expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'run-1', includeRetired: true });
  expect(progress.current).toEqual({ runId: 'run-1', clientRunId: 'client-run', tools: [TOOL] });
});

test('another terminal alias can supersede an issued lookup that still sees the native run live', async () => {
  const { progress, request } = setup(() => 'client-run');
  request.mockResolvedValue(snapshot([TOOL]));
  progress.onGatewayEvent(runAlias());
  await vi.advanceTimersByTimeAsync(1);
  const pending = Promise.withResolvers<unknown>();
  request.mockReturnValueOnce(pending.promise);
  progress.onGatewayEvent(lifecycle('end', true, 'client-run'));
  await vi.advanceTimersByTimeAsync(650);
  expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'run-1', includeRetired: true });

  const completed = { ...TOOL, status: 'completed' as const };
  request.mockResolvedValue({ snapshot: null, retired: snapshot([completed]).snapshot });
  progress.onGatewayEvent(lifecycle('end', true, 'client-run'));
  pending.resolve(snapshot([TOOL]));
  await vi.advanceTimersByTimeAsync(650);

  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'run-1', includeRetired: true });
  expect(progress.current).toEqual({
    runId: 'run-1', clientRunId: 'client-run', tools: [completed], retired: true,
  });
});

test('a retired response after an alias terminal does not block a same-run native attempt', async () => {
  const { progress, request } = setup(() => 'client-run');
  const completed = { ...TOOL, status: 'completed' as const };
  request.mockResolvedValue({ snapshot: null, retired: snapshot([completed]).snapshot });
  progress.onGatewayEvent(runAlias());
  progress.onGatewayEvent(lifecycle('end', true, 'client-run'));
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.retired).toBe(true);

  request.mockResolvedValue(snapshot([TOOL]));
  progress.onGatewayEvent(lifecycle('start'));
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current).toEqual({ runId: 'run-1', clientRunId: 'client-run', tools: [TOOL] });
});

test.each(['visible', 'detached'] as const)(
  'a late exact alias recovers the retired tools from a previously observed terminal while %s',
  async visibility => {
    const { progress, request } = setup(() => 'client-run');
    const completed = { ...TOOL, status: 'completed' as const };

    progress.onGatewayEvent(lifecycle('start', false, 'client-run'));
    progress.onGatewayEvent(lifecycle('end', true, 'client-run'));
    await vi.advanceTimersByTimeAsync(1);
    expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'client-run', includeRetired: true });
    expect(progress.current).toBeNull();

    if (visibility === 'detached') cleanup?.();
    progress.onGatewayEvent(runAlias());
    request.mockResolvedValue({ snapshot: null, retired: snapshot([completed]).snapshot });
    if (visibility === 'detached') {
      await vi.advanceTimersByTimeAsync(650);
      expect(request).toHaveBeenCalledTimes(1);
      cleanup = progress.observe(document, vi.fn());
    }
    await vi.advanceTimersByTimeAsync(650);

    expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'run-1', includeRetired: true });
    expect(progress.current).toEqual({
      runId: 'run-1', clientRunId: 'client-run', tools: [completed], retired: true,
    });
  },
);

test('a late alias in a new connection cannot reuse the previous connection terminal', async () => {
  const { progress, request, state, client } = setup(() => 'client-run');
  progress.onGatewayEvent(lifecycle('start', false, 'client-run'));
  progress.onGatewayEvent(lifecycle('end', true, 'client-run'));
  await vi.advanceTimersByTimeAsync(1);
  cleanup?.();

  client.generation += 1;
  state.hello = { ...state.hello! };
  progress.onGatewayEvent(runAlias());
  request.mockResolvedValue(snapshot([TOOL]));
  cleanup = progress.observe(document, vi.fn());
  await vi.advanceTimersByTimeAsync(1);

  expect(request.mock.lastCall?.[1]).toEqual({ sessionKey: SESSION_KEY, sessionId: SESSION_ID, runId: 'run-1' });
  expect(progress.current).toEqual({ runId: 'run-1', clientRunId: 'client-run', tools: [TOOL] });
});

test('a retired response can no longer render after the successor starts', async () => {
  const { progress, request } = setup();
  const late = Promise.withResolvers<unknown>();
  request.mockReturnValueOnce(late.promise);
  progress.onGatewayEvent(lifecycle('start'));
  progress.onGatewayEvent(lifecycle('end', true));
  await vi.advanceTimersByTimeAsync(1);
  expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'run-1', includeRetired: true });

  progress.onGatewayEvent(lifecycle('start', false, 'new-run'));
  request.mockResolvedValue(snapshot([{ ...TOOL, id: 2 }], { runId: 'new-run' }));
  late.resolve({ snapshot: null, retired: snapshot([{ ...TOOL, status: 'completed' }]).snapshot });
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current).toBeNull();
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current).toEqual({ runId: 'new-run', tools: [{ ...TOOL, id: 2 }] });
});

test('deselecting the native incarnation removes progress and rejects a different session snapshot', async () => {
  const { progress, state, request } = setup();
  request.mockResolvedValue(snapshot([TOOL]));
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.tools ?? []).toEqual([TOOL]);

  state.currentSessionId = 'successor';
  progress.sync();
  expect(progress.current?.tools ?? []).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.tools ?? []).toEqual([]);
});

test('an active tool survives a transient read failure after the discovery reads end', async () => {
  const { progress, request } = setup();
  request
    .mockResolvedValueOnce(snapshot([TOOL]))
    .mockRejectedValueOnce(new Error('timed out'))
    .mockResolvedValueOnce(snapshot([{ ...TOOL, status: 'completed' }]));

  await vi.advanceTimersByTimeAsync(650);
  expect(request).toHaveBeenCalledTimes(2);
  expect(progress.current?.tools ?? []).toEqual([TOOL]);
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current?.tools ?? []).toEqual([{ ...TOOL, status: 'completed' }]);
});

test('adopts the native progress ID only from an alias published for the exact session', async () => {
  const { progress, request } = setup();
  request.mockImplementation(async (_, params: { runId?: string }) =>
    params.runId === 'run-1' ? snapshot([TOOL]) : { snapshot: null },
  );
  progress.onGatewayEvent(lifecycle('start', false, 'client-run'));
  progress.onGatewayEvent(runAlias('other-session'));
  await vi.advanceTimersByTimeAsync(1);
  expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'client-run' });
  expect(progress.current).toBeNull();

  progress.onGatewayEvent(runAlias());
  progress.onGatewayEvent(lifecycle('start', false, 'client-run'));
  await vi.advanceTimersByTimeAsync(650);
  expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'run-1' });
  expect(progress.current).toEqual({
    runId: 'run-1', clientRunId: 'client-run', tools: [TOOL],
  });

  progress.onGatewayEvent(lifecycle('end', true, 'client-run'));
  expect(progress.current?.runId).toBe('run-1');
  progress.onGatewayEvent(lifecycle('end', true));
  expect(progress.current).toBeNull();
});

test('keeps the exact run alias across visibility changes and view detachment', async () => {
  const { progress, request } = setup(() => 'client-run');
  request.mockImplementation(async (_, params: { runId?: string }) =>
    params.runId === 'run-1' ? snapshot([TOOL]) : { snapshot: null },
  );
  progress.onGatewayEvent(runAlias());
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.clientRunId).toBe('client-run');

  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);

  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(1);
  expect(progress.current?.clientRunId).toBe('client-run');
  cleanup?.();
  await vi.advanceTimersByTimeAsync(650);
  expect(progress.current).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);

  cleanup = progress.observe(document, vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  expect(request.mock.lastCall?.[1]).toMatchObject({ runId: 'run-1' });
  expect(progress.current?.clientRunId).toBe('client-run');
});

test.each(['authenticated connection', 'physical session', 'history incarnation'] as const)(
  'requires a new alias after replacing the %s while detached',
  async changed => {
    const { progress, state, client, request } = setup();
    request.mockResolvedValue(snapshot([TOOL]));
    progress.onGatewayEvent(runAlias());
    await vi.advanceTimersByTimeAsync(1);
    expect(progress.current?.clientRunId).toBe('client-run');

    cleanup?.();
    if (changed === 'authenticated connection') {
      client.generation += 1;
      state.hello = { ...state.hello! };
    } else if (changed === 'physical session') {
      state.currentSessionId = 'successor';
      request.mockResolvedValue(snapshot([TOOL], { sessionId: 'successor' }));
    } else {
      state.transcript.historyGeneration += 1;
    }
    cleanup = progress.observe(document, vi.fn());
    await vi.advanceTimersByTimeAsync(1);
    expect(progress.current).toEqual({ runId: 'run-1', tools: [TOOL] });
  },
);

test('an exhausted remapped run hint falls back once to the verified physical session', async () => {
  const { progress, request } = setup();
  request.mockImplementation(async (_, params: { runId?: string }) =>
    params.runId ? { snapshot: null } : snapshot([TOOL]),
  );

  progress.onGatewayEvent(lifecycle('start', false, 'remapped-client-run'));
  for (let read = 0; read < 5; read += 1) await vi.advanceTimersToNextTimerAsync();
  expect(request.mock.calls.map(([, params]) => params.runId)).toEqual([
    'remapped-client-run',
    'remapped-client-run',
    'remapped-client-run',
    'remapped-client-run',
    undefined,
  ]);
  expect(progress.current?.tools ?? []).toEqual([TOOL]);
});
