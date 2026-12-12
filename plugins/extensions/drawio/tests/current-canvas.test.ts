import { afterEach, describe, expect, it, vi } from 'vitest';

import { connectCurrentDiagram } from '../browser/current-canvas';
import { DRAWIO_APPLY_TOOL, DRAWIO_CANVAS_EVENT, DRAWIO_SNAPSHOT_TOOL } from '../contracts';

const snapshot = {
  diagramId: 'diagram-one',
  xml: '<mxGraphModel/>',
  title: 'Canvas',
  contentStamp: 'base',
};
const operation = {
  operationId: 'old-operation',
  diagramId: snapshot.diagramId,
  baseContentStamp: 'base',
  xml: '<mxGraphModel/>',
  title: 'Updated',
};
const cleanups: Array<() => void> = [];
function fixture(background = false) {
  vi.useFakeTimers();
  let active = true;
  let ownerCurrent = true;
  let prepare!: () => Promise<unknown>;
  let suspend!: () => void;
  let notify!: (event: { event: string }) => void;
  let runActivity: ((active: boolean) => void) | undefined;
  const request = vi.fn(async (input: Record<string, unknown>): Promise<unknown> =>
    input.action === 'prepare' ? { token: 'first' } : { operation: null },
  );
  const release = vi.fn(async () => {
    throw new Error('lost detach');
  });
  const callTool = vi.fn(async () => ({ structuredContent: snapshot }));
  const host = {
    source: {
      serverName: 'drawio',
      toolName: 'open_editor',
      uiResourceUri: 'ui://drawio/editor',
      originSessionKey: 'agent:main:one',
    },
    viewId: () => 'mcp-app-original',
    diagramId: snapshot.diagramId,
    bridge: { callTool } as never,
    current: () => ownerCurrent && (active || background),
    canPrepare: () => active && ownerCurrent,
    priority: () => 2,
    request: request as never,
    release,
    register: (callback: typeof prepare) => {
      prepare = callback;
      return () => {};
    },
    onSuspend: (callback: () => void) => {
      suspend = callback;
      return () => {};
    },
    onPreparedRunActivity: (callback: (active: boolean) => void) => {
      runActivity = callback;
      callback(false);
      return () => { runActivity = undefined; };
    },
    subscribe: (callback: typeof notify) => {
      notify = callback;
      return () => {};
    },
  };
  const dispose = connectCurrentDiagram(host);
  cleanups.push(dispose);
  return {
    prepare: () => prepare(),
    suspend: () => {
      active = false;
      suspend();
      active = true;
    },
    navigateAway: () => {
      active = false;
      suspend();
    },
    resume: () => { active = true; },
    expireOwner: () => { ownerCurrent = false; },
    setRunActive: (active: boolean) => runActivity?.(active),
    notify: () => notify({ event: DRAWIO_CANVAS_EVENT }),
    request,
    release,
    callTool,
    dispose,
  };
}
afterEach(() => {
  cleanups.splice(0).forEach(dispose => dispose());
  vi.useRealTimers();
});

describe('diagram navigation lifecycle', () => {
  it('coalesces notifications received during a fetch without starting a timer', async () => {
    const f = fixture();
    await f.prepare();

    const held = Promise.withResolvers<unknown>();
    f.request.mockImplementationOnce(() => held.promise);
    f.notify();
    f.notify();
    f.notify();
    expect(f.request).toHaveBeenCalledTimes(2);

    held.resolve({ operation: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.request).toHaveBeenCalledTimes(3);
    expect(f.request).toHaveBeenLastCalledWith({ action: 'next', token: 'first' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('polls for missed canvas events only during active prepared runs, even while retained off-screen', async () => {
    const f = fixture(true);
    expect(vi.getTimerCount()).toBe(0);
    await f.prepare();
    await vi.advanceTimersByTimeAsync(9000);
    expect(f.request).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    f.setRunActive(true);
    f.navigateAway();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.request).toHaveBeenLastCalledWith({ action: 'next', token: 'first' });
    f.setRunActive(false);
    await vi.advanceTimersByTimeAsync(9000);
    expect(f.request).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);

    f.resume();
    await f.prepare();
    f.setRunActive(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.request).toHaveBeenCalledTimes(4);
    expect(f.request).toHaveBeenLastCalledWith({ action: 'next', token: 'first' });
    f.expireOwner();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.request).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
    f.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('finishes a pending take and acknowledgement in the hidden original editor without preparing another send', async () => {
    const f = fixture(true);
    await f.prepare();
    let finish!: (value: unknown) => void;
    f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    f.notify();
    f.navigateAway();
    await expect(f.prepare()).rejects.toThrow('unavailable');
    expect(f.release).not.toHaveBeenCalled();
    f.callTool.mockResolvedValueOnce({
      structuredContent: { operationId: operation.operationId, status: 'applied', snapshot },
    } as never);
    finish({ operation });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.callTool).toHaveBeenLastCalledWith({ name: DRAWIO_APPLY_TOOL, arguments: operation });
    expect(f.request).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'ack', token: 'first' }));
    f.resume();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.release).not.toHaveBeenCalled();
    f.expireOwner();
    const calls = f.request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.request).toHaveBeenCalledTimes(calls);
  });

  it('preserves an established run token when a refreshed preparation returns after navigation', async () => {
    const f = fixture(true);
    await f.prepare();
    let finish!: (value: unknown) => void;
    f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const preparing = f.prepare();
    const rejected = expect(preparing).rejects.toThrow('changed');
    await vi.advanceTimersByTimeAsync(0);
    f.navigateAway();
    finish({ token: 'first' });
    await rejected;
    expect(f.release).not.toHaveBeenCalled();
    f.request.mockResolvedValueOnce({ operation: null });
    f.notify();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.request).toHaveBeenLastCalledWith({ action: 'next', token: 'first' });
  });

  it('retires a suspended preparation and leaves source cleanup to the bound view', () => {
    const f = fixture();
    f.suspend();
    expect(f.release).toHaveBeenLastCalledWith('');
    f.dispose();
    expect(f.release).toHaveBeenCalledOnce();
  });
  it('drops a late take across A→B→A, stops old polling, and retires the token on the next explicit send', async () => {
    const { prepare, suspend, notify, request, release, callTool } = fixture();
    await prepare();
    let finish!: (value: unknown) => void;
    request.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    notify();
    suspend();
    expect(release).toHaveBeenCalledWith('');
    finish({ operation });
    await vi.advanceTimersByTimeAsync(3000);
    expect(callTool).toHaveBeenCalledExactlyOnceWith(
      { name: DRAWIO_SNAPSHOT_TOOL, arguments: {} },
      { signal: undefined },
    );
    expect(request).toHaveBeenCalledTimes(2);
    request.mockResolvedValueOnce({ token: 'second' });
    await prepare();
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'prepare', token: 'first', retire: true }),
      undefined,
    );
    request.mockResolvedValueOnce({ operation: { ...operation, operationId: 'new-operation' } });
    callTool.mockResolvedValueOnce({
      structuredContent: { operationId: 'new-operation', status: 'applied', snapshot },
    } as never);
    notify();
    await vi.advanceTimersByTimeAsync(0);
    expect(callTool).toHaveBeenLastCalledWith({
      name: DRAWIO_APPLY_TOOL,
      arguments: expect.objectContaining({ operationId: 'new-operation' }),
    });
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'ack', token: 'second' }),
    );
  });

  it('rejects delayed snapshot or prepare responses across a suspension even after the view is current again', async () => {
    const { prepare, suspend, request, release, callTool } = fixture();
    let finish!: (value: unknown) => void;
    callTool.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }) as never,
    );
    const snapshotPending = prepare();
    const snapshotRejected = expect(snapshotPending).rejects.toThrow('prepare');
    suspend();
    finish({ structuredContent: snapshot });
    await snapshotRejected;
    expect(request).not.toHaveBeenCalled();
    request.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const preparePending = prepare();
    const prepareRejected = expect(preparePending).rejects.toThrow('changed');
    await vi.advanceTimersByTimeAsync(0);
    suspend();
    finish({ token: 'late' });
    await prepareRejected;
    expect(release).toHaveBeenCalledWith('late');
  });
});
