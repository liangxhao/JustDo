import { createDeferred } from 'openclaw/plugin-sdk/extension-shared';
import { describe, expect, it, vi } from 'vitest';

import type { AcpRuntimeEvent } from '../runtime-api.js';
import { type CompleteAcpxRuntime, createLazyAcpRuntimeProxy } from './runtime-proxy.js';

const handle = {
  sessionKey: 'agent:main:acp:test',
  backend: 'acpx',
  runtimeSessionName: 'acp:test',
};

function createCompleteRuntime(promptStarted: Promise<void> = Promise.resolve()) {
  const startTurn = vi.fn((input: { requestId: string }) => ({
    requestId: input.requestId,
    promptStarted,
    events: (async function* (): AsyncGenerator<AcpRuntimeEvent> {})(),
    result: Promise.resolve({ status: 'completed' as const, stopReason: 'end_turn' }),
    cancel: vi.fn(async () => {}),
    closeStream: vi.fn(async () => {}),
  }));
  const prepareFreshSession = vi.fn(async () => {});
  const runtime: CompleteAcpxRuntime = {
    findSession: vi.fn(async () => undefined),
    setModel: vi.fn(async () => {}),
    shutdown: vi.fn(async () => {}),
    ensureSession: vi.fn(async () => handle),
    startTurn,
    async *runTurn() {},
    getCapabilities: vi.fn(async () => ({ controls: ['session/status' as const] })),
    getStatus: vi.fn(async () => ({ summary: 'live' })),
    setMode: vi.fn(async () => {}),
    setConfigOption: vi.fn(async () => {}),
    doctorAgent: vi.fn(async () => ({ ok: true, message: 'ready' })),
    doctor: vi.fn(async () => ({ ok: false, code: 'MISSING_CLI', message: 'acpx not installed' })),
    prepareFreshSession,
    cancel: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  return { runtime, startTurn, prepareFreshSession };
}

describe('createLazyAcpRuntimeProxy', () => {
  it('waits for the resolved runtime to report prompt start', async () => {
    const promptStarted = createDeferred<void>();
    const { runtime, startTurn } = createCompleteRuntime(promptStarted.promise);
    const proxy = createLazyAcpRuntimeProxy(async () => runtime);
    const turn = proxy.startTurn({
      handle,
      text: 'hello',
      mode: 'prompt',
      requestId: 'turn-1',
    });
    expect(turn.promptStarted).toBeDefined();
    let submitted = false;
    const observedPromptStarted = turn.promptStarted.then(() => {
      submitted = true;
    });
    await expect(turn.result).resolves.toEqual({ status: 'completed', stopReason: 'end_turn' });
    expect(submitted).toBe(false);
    promptStarted.resolve();
    await observedPromptStarted;
    expect(submitted).toBe(true);
    expect(startTurn).toHaveBeenCalledTimes(1);
  });

  it('observes structured turn events on the published proxy without intercepting their delivery', async () => {
    const { runtime, startTurn } = createCompleteRuntime();
    runtime.readProgressAgent = vi.fn(() => 'claude');
    const thought = { type: 'text_delta', stream: 'thought', text: 'Read the project.' } as const;
    const tool = { type: 'tool_call', text: 'Read', toolCallId: 'read-id' } as const;
    async function* events(): AsyncGenerator<AcpRuntimeEvent> {
      yield thought;
      yield tool;
    }
    runtime.runTurn = events;
    startTurn.mockImplementationOnce(({ requestId }) => ({
      requestId, promptStarted: Promise.resolve(), events: events(),
      result: Promise.resolve({ status: 'completed', stopReason: 'end_turn' }),
      cancel: vi.fn(async () => {}), closeStream: vi.fn(async () => {}),
    }));
    const observe = vi.fn().mockImplementationOnce(() => { throw new Error('Observation unavailable'); });
    const close = vi.fn().mockImplementationOnce(() => { throw new Error('Observation close unavailable'); });
    const capture = vi.fn(() => ({ observe, close }));
    const proxy = createLazyAcpRuntimeProxy(async () => runtime, capture);
    const turn = { handle, text: 'hello', mode: 'prompt' as const, requestId: 'exact-turn' };
    const collect = async (source: AsyncIterable<AcpRuntimeEvent>) => {
      const received: AcpRuntimeEvent[] = [];
      for await (const event of source) received.push(event);
      return received;
    };

    expect(await collect(proxy.startTurn(turn).events)).toEqual([thought, tool]);
    expect(close).toHaveBeenCalledOnce();
    expect(await collect(proxy.runTurn(turn))).toEqual([thought, tool]);
    expect(close).toHaveBeenCalledTimes(2);
    expect(capture.mock.calls).toEqual([[proxy, turn, 'claude'], [proxy, turn, 'claude']]);
    expect(runtime.readProgressAgent).toHaveBeenCalledWith(handle);
    expect(observe.mock.calls).toEqual([[thought], [tool], [thought], [tool]]);
    expect(startTurn).toHaveBeenCalledExactlyOnceWith(turn);
  });
});
