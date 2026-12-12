import { AsyncLocalStorage } from 'node:async_hooks';

import { captureSessionEntryCurrentCheckAsync } from 'openclaw/plugin-sdk/session-binding-runtime';
import { expect, test, vi } from 'vitest';

vi.mock('openclaw/plugin-sdk/session-binding-runtime', () => ({
  captureSessionEntryCurrentCheckAsync: vi.fn(),
}));

import plugin, { type AskUserInvocation, AskUserQuestionManager } from '../index';

const question = {
  id: 'choice',
  question: 'Which result?',
  options: [
    { id: 'one', label: 'First' },
    { id: 'two', label: 'Second' },
  ],
};
const logger = { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() };
const invocation = (toolCallId: string, guard = () => {}): AskUserInvocation => ({
  source: {
    sessionKey: 'agent:main:subagent:worker',
    nativeSessionId: 'exact-child-incarnation',
    agentId: 'main',
    toolCallId,
    runId: 'native-run',
  },
  assertCurrent: guard,
});

test('parallel child invocations retain exact origins and resolve only their own frozen request', async () => {
  const manager = new AskUserQuestionManager(logger);
  manager.setGatewayEventEmitter(vi.fn());
  const first = manager.request([question], { mode: 'required' }, invocation('call-one'));
  const second = manager.request([question], { mode: 'required' }, invocation('call-two'));
  const [one, two] = manager.list();
  expect(one.source.toolCallId).toBe('call-one');
  expect(two.source.toolCallId).toBe('call-two');
  expect(() => manager.resolve(one.requestId, 'cancel', undefined, two.source)).toThrow(
    'source changed',
  );
  expect(manager.list()).toHaveLength(2);
  manager.resolve(one.requestId, 'cancel', undefined, one.source);
  await expect(first).resolves.toEqual({ status: 'cancelled' });
  expect(manager.list()).toEqual([two]);
  manager.resolve(two.requestId, 'submit', { choice: { selected: ['one'] } }, two.source);
  await expect(second).resolves.toMatchObject({ status: 'answered' });
});

test('aborting one tool call in the same Native incarnation cannot cancel or late-answer its sibling', async () => {
  const manager = new AskUserQuestionManager(logger);
  const events = vi.fn();
  manager.setGatewayEventEmitter(events);
  const abort = new AbortController();
  const first = manager.request([question], { mode: 'required' }, invocation('call-aborted'), abort.signal);
  const second = manager.request([question], { mode: 'required' }, invocation('call-survives'));
  const [one, two] = manager.list();
  abort.abort();
  await expect(first).resolves.toEqual({ status: 'cancelled' });
  expect(manager.list()).toEqual([two]);
  expect(() => manager.resolve(one.requestId, 'submit', { choice: { selected: ['one'] } }, one.source))
    .toThrow('no longer waiting');
  expect(manager.list()).toEqual([two]);
  manager.resolve(two.requestId, 'submit', { choice: { selected: ['one'] } }, two.source);
  await expect(second).resolves.toMatchObject({ status: 'answered' });
  expect(() => manager.resolve(two.requestId, 'cancel', undefined, two.source))
    .toThrow('no longer waiting');
  expect(events.mock.calls.filter(([name]) => name === 'resolved').map(([, payload]) => payload))
    .toEqual([
      { requestId: one.requestId, status: 'cancelled' },
      { requestId: two.requestId, status: 'answered' },
    ]);
});

test('retired Native invocation cannot accept an answer or later select timeout defaults', async () => {
  vi.useFakeTimers();
  try {
    let current = true;
    const manager = new AskUserQuestionManager(logger);
    manager.setGatewayEventEmitter(vi.fn());
    const pending = manager.request(
      [{ ...question, defaultOptionIds: ['one'] }],
      {
        mode: 'timeout',
        timeoutMinutes: 1,
        onTimeout: 'use-defaults',
      },
      invocation('call', () => {
        if (!current) throw new Error('retired');
      }),
    );
    const request = manager.list()[0];
    current = false;
    expect(() =>
      manager.resolve(
        request.requestId,
        'submit',
        { choice: { selected: ['one'] } },
        request.source,
      ),
    ).toThrow('retired');
    await expect(pending).resolves.toEqual({ status: 'cancelled' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(manager.list()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test('a prepared tool registry publishes questions through the current Gateway service', async () => {
  const register = () => {
    const api = {
      pluginConfig: {},
      logger,
      registerService: vi.fn(),
      registerGatewayMethod: vi.fn(),
      registerTool: vi.fn(),
      on: vi.fn(),
    };
    plugin.register(api as never);
    return api;
  };
  const retired = register().registerService.mock.calls[0][0];
  const gateway = register();
  const gatewayService = gateway.registerService.mock.calls[0][0];
  const prepared = register();
  const emit = vi.fn();
  retired.start({ gatewayEvents: { emit: vi.fn() } });
  gatewayService.start({ gatewayEvents: { emit } });
  try {
    retired.stop();
    const sessionKey = 'agent:main:subagent:worker';
    const sessionId = 'native';
    const runId = 'native-run';
    const toolCallId = 'native-call';
    const nativeInvocation = new AsyncLocalStorage<string>();
    const assertInvocationCurrent = () => {
      if (nativeInvocation.getStore() !== toolCallId) throw new Error('not admitted');
    };
    const factory = prepared.registerTool.mock.calls[0][0];
    expect(factory.contextVersion).toBe(2);
    const tool = factory.create({ sessionKey, sessionId, assertInvocationCurrent });
    expect(tool.name).toBe('ask_user_question');

    const before = prepared.on.mock.calls.find(([name]) => name === 'before_tool_call')![1];
    const readSession = vi.mocked(captureSessionEntryCurrentCheckAsync);
    readSession.mockReturnValue(undefined);
    expect(
      before(
        { toolName: tool.name },
        { toolName: tool.name, sessionKey, sessionId, runId, toolCallId },
      ),
    ).toBeUndefined();
    expect(readSession).not.toHaveBeenCalled();
    const release = vi.fn();
    readSession.mockResolvedValue({
      entry: { sessionId, lifecycleRevision: 'revision' },
      source() {},
      release,
    } as never);

    const answer = nativeInvocation.run(toolCallId, () =>
      tool.execute(toolCallId, { questions: [question] }),
    );
    expect(readSession).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith('requested', expect.anything(), expect.anything()));
    const request = emit.mock.calls.find(([name]) => name === 'requested')?.[1];
    expect(request?.source).toEqual({
      sessionKey,
      nativeSessionId: sessionId,
      runId,
      toolCallId,
      lifecycleRevision: 'revision',
    });
    const resolve = gateway.registerGatewayMethod.mock.calls.find(
      ([method]) => method === 'askUserQuestion.resolve',
    )![1];
    const respond = vi.fn();
    resolve({
      params: {
        requestId: request.requestId,
        source: request.source,
        behavior: 'submit',
        answers: { choice: { selected: ['one'] } },
      },
      respond,
    });
    expect(respond).toHaveBeenCalledWith(true, expect.objectContaining({ status: 'answered' }));
    await expect(answer).resolves.toMatchObject({
      details: { askUserQuestion: { response: { status: 'answered' } } },
    });
    expect(release).toHaveBeenCalledOnce();
  } finally {
    gatewayService.stop();
  }
});
