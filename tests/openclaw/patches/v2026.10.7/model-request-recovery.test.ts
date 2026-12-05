import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';

import retryPolicy from '../../../../plugins/extensions/runtime-services/contracts/automatic-error-retry-policy.json';
import {
  createModelTransportRegistry, modelResponsePolicies, type TransportDiagnostic, type TransportHeaderEditor,
} from '../../../../plugins/extensions/runtime-services/model-transport/registry.mjs';

const {
  withModelTransportCall, dispatchModelTransport, requiresManagedModelTransport: requiresModelRequestRetryTransport,
  bindModelTransportActivity: bindModelRequestRetryActivity,
} = require(
  '../../../../src/main/openclaw/runtime/native-support/model-transport-bridge.mjs',
) as {
  withModelTransportCall: <T>(
    registry: unknown,
    native: {
      config?: unknown; signal?: AbortSignal; eligible?: () => boolean;
      readAdmittingGatewayRegistry?: () => unknown;
      recordDiagnostic?: (event: TransportDiagnostic) => void; publishProgress?: (event: { phase: string }) => void;
      refreshProgress?: () => void;
    },
    invoke: () => T,
  ) => T;
  dispatchModelTransport: (model: { api: string; provider: string }, input: string, init: RequestInit, send: Send) => Promise<Response>;
  bindModelRequestRetryActivity: (onActivity: (progress?: boolean) => void) => void;
  requiresModelRequestRetryTransport: (api: string) => boolean;
};

type Send = (url: string, init: RequestInit, inspect?: (response: Response) => Promise<Response>) => Promise<Response>;
const url = 'http://localhost/v1/chat/completions';
const init = { method: 'POST', body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'original' }] }) };
const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const stop = sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
const done = 'data: [DONE]\n\n';
const choiceEvent = (delta: unknown, finishReason: string | null = null) =>
  sse({ choices: [{ index: 0, delta, finish_reason: finishReason }] });
const writeTool = { type: 'function', function: { name: 'write' } };
const writeRequest = (settings: Record<string, unknown> = {}) => ({
  ...init, body: JSON.stringify({ ...JSON.parse(init.body), tools: [writeTool], ...settings }),
});
const writeCall = { index: 0, id: 'call_write', type: 'function', function: { name: 'write', arguments: '{"path":"test"}' } };
const comment = choiceEvent({ content: '正在准备写入。' });
const mixed = comment + choiceEvent({ tool_calls: [writeCall] });
const malformedSibling = { ...writeCall, index: 1, id: 'bad_call', function: { name: 'write', arguments: '{' } };
const malformedBatch = choiceEvent({ tool_calls: [writeCall, malformedSibling] });
const response = (body: BodyInit | null) => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
const immediatePolicy = { ...retryPolicy, delayScheduleMs: [0] };
const settings = (maxRetries: number, policy = immediatePolicy) => ({ ...policy, maxRetries });
const managedProvider = { id: 'builtin_models', label: 'Fixture', auth: [] };
const owner = { id: 'runtime-services', source: '/extensions/runtime-services/index.js', rootDir: '/extensions/runtime-services' };
const nativeRegistry = (modelTransport: object, origin = 'bundled') => ({
  plugins: [{ ...owner, origin, enabled: true, status: 'loaded' }],
  providers: [{ ...owner, pluginId: owner.id, provider: { ...managedProvider, modelTransport } }],
});
const managedModel = { provider: managedProvider.id, api: 'openai-completions' };

vi.mock('node:timers/promises', async importOriginal => {
  const timers = await importOriginal<typeof import('node:timers/promises')>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});

function withModelRequestRetry<T>(
  { maxRetries, ...policy }: ReturnType<typeof settings>,
  request: {
    signal?: AbortSignal;
    eligible?: () => boolean;
    onEvent?: (event: { phase: string }) => void;
    onProgress?: (event: { phase: string }) => void;
  },
  invoke: () => T,
  readReplayPreparation?: () => ((input: string | URL, signal?: AbortSignal) => Promise<TransportHeaderEditor>) | undefined,
): T {
  const transport = createModelTransportRegistry({
    policy,
    providerPolicies: readReplayPreparation ? [{ provider: managedProvider, readReplayPreparation }] : [],
    responsePolicies: modelResponsePolicies,
  });
  return withModelTransportCall(nativeRegistry(transport), {
    config: { plugins: { entries: { 'runtime-services': { config: { modelRequestMaxRetries: maxRetries } } } } },
    signal: request.signal,
    eligible: request.eligible,
    recordDiagnostic: request.onEvent,
    publishProgress: event => {
      request.onProgress?.(event);
      if (event.phase === 'starting_model') request.onEvent?.({ phase: 'requesting' });
    },
  }, invoke);
}

function recoverModelResponse(api: string, input: string, init: RequestInit, send: Send) {
  return dispatchModelTransport({ provider: 'custom', api }, input, init, send);
}

function dispatch(...bodies: (BodyInit | null)[]) {
  const send: Send = async (_url, _init, inspect) => {
    const upstream = response(bodies.shift() ?? null);
    return inspect ? inspect(upstream) : upstream;
  };
  return vi.fn(send);
}

describe('model request recovery', () => {
  it('admits response policy only from the bundled Runtime Services registration', async () => {
    const open = vi.fn(() => createModelTransportRegistry({ responsePolicies: modelResponsePolicies }).open(undefined));
    const send = dispatch(stop);
    const result = await withModelTransportCall(nativeRegistry({ open }, 'global'), {}, () =>
      recoverModelResponse('openai-completions', url, init, send));

    expect(open).not.toHaveBeenCalled();
    expect(await result.text()).toBe(stop);
    expect(send).toHaveBeenCalledOnce();
  });

  it('uses the admitted Gateway policy for an isolated registry that lacks startup plugins', async () => {
    const transport = createModelTransportRegistry({ policy: immediatePolicy, responsePolicies: modelResponsePolicies });
    const scopedConfig = { plugins: { entries: { 'runtime-services': { config: { modelRequestMaxRetries: 1 } } } } };
    const open = vi.fn(transport.open);
    const readAdmittingGatewayRegistry = vi.fn(() => nativeRegistry({ open }));
    const reply = choiceEvent({ content: 'isolated answer' });
    const send = dispatch(stop, reply);
    const result = await withModelTransportCall({ plugins: [], providers: [] }, { config: scopedConfig, readAdmittingGatewayRegistry }, () =>
      recoverModelResponse('openai-completions', url, init, send));

    expect(readAdmittingGatewayRegistry).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledExactlyOnceWith(scopedConfig);
    expect(await result.text()).toBe(reply);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('delivers the recovered model response even if progress and diagnostics throw', async () => {
    const transport = createModelTransportRegistry({ policy: immediatePolicy, responsePolicies: modelResponsePolicies });
    const config = { plugins: { entries: { 'runtime-services': { config: { modelRequestMaxRetries: 1 } } } } };
    const unavailable = () => { throw new Error('Observer unavailable'); };
    const recordDiagnostic = vi.fn(unavailable);
    const publishProgress = vi.fn(unavailable);
    const refreshProgress = vi.fn(unavailable);
    const onActivity = vi.fn(unavailable);
    const reply = choiceEvent({ content: 'recovered answer' }) + done;
    const send = dispatch(stop, reply);

    const result = await withModelTransportCall(nativeRegistry(transport), {
      config, recordDiagnostic, publishProgress, refreshProgress,
    }, () => {
      bindModelRequestRetryActivity(onActivity);
      return recoverModelResponse('openai-completions', url, init, send);
    });

    expect(await result.text()).toBe(reply);
    expect(send).toHaveBeenCalledTimes(2);
    expect(recordDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ phase: 'waiting' }));
    expect(recordDiagnostic).toHaveBeenCalledWith(expect.objectContaining({ phase: 'finished', outcome: 'forwarded' }));
    expect(publishProgress).toHaveBeenCalledWith(expect.objectContaining({ phase: 'retrying' }));
    expect(refreshProgress).toHaveBeenCalled();
    expect(onActivity).toHaveBeenCalled();
  });

  it('runs guarded dispatch and observers with native ownership and the inspector with policy ownership', async () => {
    const authority = new AsyncLocalStorage<string>();
    const nativeActivity = vi.fn(() => expect(authority.getStore()).toBe('native'));
    const send: Send = vi.fn(async (_input, _init, inspect) => {
      expect(authority.getStore()).toBe('native');
      return inspect!(response(done));
    });
    const registry = nativeRegistry({ open: () => ({
      handleRequest: (_request: unknown, context: { onActivity: () => void }, next: (inspect: (response: Response) => Promise<Response>) => Promise<Response>) =>
        authority.run('policy', () => {
          context.onActivity();
          return next(async response => {
            expect(authority.getStore()).toBe('policy');
            return response;
          });
        }),
    }) });

    const output = await authority.run('native', () => withModelTransportCall(registry, {}, () => {
      bindModelRequestRetryActivity(nativeActivity);
      return recoverModelResponse('openai-completions', url, init, send);
    }));

    expect(await output.text()).toBe(done);
    expect(nativeActivity).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });

  it('uses a detached refreshed header set on a physical retry and preserves the request body', async () => {
    const original = new Headers({ authorization: 'Bearer old-fixture', 'x-client': 'preserved' });
    const request = { ...init, headers: original };
    const send = dispatch(stop, done);
    const prepare = vi.fn(async (): Promise<TransportHeaderEditor> => headers => {
      headers.set('Authorization', 'Bearer renewed-fixture');
    });

    await withModelRequestRetry(settings(1), {}, () =>
      dispatchModelTransport(managedModel, url, request, send), () => prepare);

    expect(prepare).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
    const [first, second] = send.mock.calls.map(([, options]) => options);
    expect(first).toBe(request);
    expect(second.body).toBe(request.body);
    expect(new Headers(second.headers).get('authorization')).toBe('Bearer renewed-fixture');
    expect(new Headers(second.headers).get('x-client')).toBe('preserved');
    expect(original.get('authorization')).toBe('Bearer old-fixture');
  });

  it('reports a denied credential recheck without dispatching or counting another request', async () => {
    const send = dispatch(stop);
    const onEvent = vi.fn();
    const prepare = vi.fn(async () => { throw new Error('Login session retired'); });

    await expect(withModelRequestRetry(settings(2), { onEvent }, () =>
      dispatchModelTransport(managedModel, url, init, send), () => prepare)).rejects.toThrow('Login session retired');

    expect(prepare).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'finished', outcome: 'failed', resendCalls: 0 }));
  });

  it('also checks credentials for a subsequent SDK fetch in the same logical call with local retry disabled', async () => {
    const send = dispatch(done, done);
    const prepare = vi.fn(async (): Promise<TransportHeaderEditor> => headers => { headers.set('Authorization', 'Bearer new'); });
    await withModelRequestRetry(settings(0), {}, async () => {
      await dispatchModelTransport(managedModel, url, init, send);
      await dispatchModelTransport(managedModel, url, init, send);
    }, () => prepare);

    expect(prepare).toHaveBeenCalledOnce();
    expect(new Headers(send.mock.calls[1][1].headers).get('authorization')).toBe('Bearer new');
  });

  it('does not use a pending credential refresh once Stop cancels the original call', async () => {
    const controller = new AbortController();
    let grant: (edit: TransportHeaderEditor) => void = () => {};
    const prepare = vi.fn(() => new Promise<TransportHeaderEditor>(resolve => { grant = resolve; }));
    const send = dispatch(stop);
    const result = withModelRequestRetry(settings(1), { signal: controller.signal }, () =>
      dispatchModelTransport(managedModel, url, init, send), () => prepare);
    const rejection = expect(result).rejects.toThrow('cancelled');

    await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    controller.abort(new Error('cancelled'));
    grant(() => {});

    await rejection;
    expect(send).toHaveBeenCalledOnce();
  });

  it('requires managed Gemini transport only inside eligible retry scopes and preserves native Vertex selection', () => {
    const needsManagedTransport = () => requiresModelRequestRetryTransport('google-generative-ai');
    expect(needsManagedTransport()).toBe(false);
    expect(withModelRequestRetry(settings(0, retryPolicy), {}, needsManagedTransport)).toBe(false);
    expect(withModelRequestRetry(settings(2, retryPolicy), { eligible: () => false }, needsManagedTransport)).toBe(false);
    expect(withModelRequestRetry(settings(2, retryPolicy), {}, () => [
      needsManagedTransport(),
      requiresModelRequestRetryTransport('google-vertex'),
      requiresModelRequestRetryTransport('openai-completions'),
    ])).toEqual([true, false, false]);
    expect(needsManagedTransport()).toBe(false);
  });

  it.each([0, 2, 20])('uses %i extra attempts per native call and keeps the original request', async maxRetries => {
    const send = dispatch(...Array<BodyInit>(2 * (maxRetries + 1)).fill(stop));
    const call = () => withModelRequestRetry(settings(maxRetries), {}, () =>
      recoverModelResponse('openai-completions', url, init, send));

    expect(await (await call()).text()).toBe(stop);
    expect(await (await call()).text()).toBe(stop);
    expect(send).toHaveBeenCalledTimes(2 * (maxRetries + 1));
    expect(send.mock.calls.every(([input, options]) => input === url && options === init)).toBe(true);
  });

  it.each([stop, stop.trimEnd(), 'data: [DONE]\n\n', sse({ choices: [], usage: { total_tokens: 8 } }), ''])(
    'resends a verified blank stream and returns the first real response', async body => {
      const reply = sse({ choices: [{ delta: { content: 'real output' } }] });
      const send = dispatch(body, reply);
      const result = await withModelRequestRetry(settings(2), {}, () =>
        recoverModelResponse('openai-completions', url, init, send));

      expect(await result.text()).toBe(reply);
      expect(send).toHaveBeenCalledTimes(2);
    },
  );

  it('forwards a native HTTP failure even when its body looks like an empty stream', async () => {
    const upstream = new Response(stop, { status: 503, headers: { 'content-type': 'text/event-stream' } });
    const send = vi.fn<Send>(async (_url, _init, inspect) => inspect ? inspect(upstream) : upstream);
    const onEvent = vi.fn();

    const result = await withModelRequestRetry(settings(2), { onEvent }, () =>
      recoverModelResponse('openai-completions', url, init, send));

    expect(result).toBe(upstream);
    expect(await result.text()).toBe(stop);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it.each([
    { reasoning_content: 'private reasoning' },
    { refusal: 'refused' },
    { tool_calls: [{ function: { arguments: '{' } }] },
    { future_provider_state: { retained: true } },
  ])('delivers meaningful or unclassified deltas before the body ends', async delta => {
    let upstream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const first = `id: 1\nretry: 1000\n${sse({ choices: [{ index: 0, delta, finish_reason: 'stop' }] })}`;
    const body = new ReadableStream<Uint8Array>({ start(controller) { upstream = controller; } });
    upstream!.enqueue(new TextEncoder().encode(first));
    const send = dispatch(body);
    const result = await withModelRequestRetry(settings(2), {}, () =>
      recoverModelResponse('openai-completions', url, init, send));

    const stream = result.body!.getReader();
    expect(new TextDecoder().decode((await stream.read()).value)).toBe(first);
    upstream!.close();
    expect((await stream.read()).done).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Completions with SSE metadata', 'openai-completions', url, init,
      `id: 1\nretry: 1000\n${stop}${done}`, ''],
    ['Completions with a trailing heartbeat', 'openai-completions', url, init,
      `event: message\n${sse({ choices: [{ delta: {}, finish_reason: 'stop' }], obfuscation: 'padding' })}event: message\ndata: [DONE]\n\n`,
      ': trailing heartbeat\n'],
    ['Completions with a named sentinel and trailing data', 'openai-completions', url, init,
      'event: done\ndata: [DONE]\n\n', sse({ choices: [{ delta: { content: 'after terminal' } }] })],
    ['Responses with trailing data', 'openai-responses', 'http://localhost/v1/responses',
      { ...init, body: JSON.stringify({ stream: true, store: false }) },
      `id: 2\nretry: 1000\n${sse({ type: 'response.completed', response: { output: [], status: 'completed' } })}`,
      sse({ type: 'response.output_text.delta', delta: 'after terminal' })],
  ] as const)('honors the %s terminal before the open socket ends', async (_label, api, endpoint, request, end, tail) => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(end + tail));
      },
      cancel,
    });
    const send = dispatch(body, end);
    await withModelRequestRetry(settings(1), {}, () =>
      recoverModelResponse(api, endpoint, request, send));

    expect(cancel).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('passes a malformed Completions completion sentinel to the native decoder', async () => {
    const malformed = 'data: [DONE] \n\n';
    const send = dispatch(malformed);

    const result = await withModelRequestRetry(settings(2), {}, () =>
      recoverModelResponse('openai-completions', url, init, send));

    expect(await result.text()).toBe(malformed);
    expect(send).toHaveBeenCalledOnce();
  });

  it('reports heartbeat activity while waiting for the first data frame', async () => {
    let upstream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({ start(controller) { upstream = controller; } });
    const heartbeat = vi.fn();
    const send = dispatch(body);
    const result = withModelRequestRetry(settings(2), {}, () => {
      bindModelRequestRetryActivity(heartbeat);
      return recoverModelResponse('openai-completions', url, init, send);
    });
    upstream!.enqueue(new TextEncoder().encode(': heartbeat\n\n'));
    const usage = sse({ choices: [], usage: { completion_tokens: 8 } });
    upstream!.enqueue(new TextEncoder().encode(usage + usage));
    await vi.waitFor(() => expect(heartbeat.mock.calls).toEqual([[false], [true], [false]]));

    const reply = sse({ choices: [{ delta: { content: 'available' } }] });
    upstream!.enqueue(new TextEncoder().encode(reply));
    upstream!.close();
    expect(await (await result).text()).toContain(reply);
    expect(send).toHaveBeenCalledOnce();
  });

  it('returns the last response to the native caller at budget exhaustion', async () => {
    const final = sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], id: 'last-response' });
    const send = dispatch(stop, final);
    const onEvent = vi.fn();
    const result = await withModelRequestRetry(settings(1), { onEvent }, () =>
      recoverModelResponse('openai-completions', url, init, send));

    expect(await result.text()).toBe(final);
    expect(send).toHaveBeenCalledTimes(2);
    expect(onEvent.mock.calls.map(([event]) => event)).toEqual([
      { phase: 'waiting', reason: 'empty_response', evidence: 'metadata_only', retryAttempt: 1, maxRetries: 1, delayMs: 0 },
      { phase: 'requesting' },
      { phase: 'finished', reason: 'empty_response', outcome: 'exhausted', resendCalls: 1, maxRetries: 1, status: 200 },
    ]);
  });

  it.each([
    ['openai-responses', 'responses', { stream: true, store: false },
      sse({ type: 'response.completed', response: { output: [], status: 'completed' } }).trimEnd(),
      sse({ type: 'response.completed', response: { output: [{ type: 'web_search_call' }], status: 'completed' } })],
    ['anthropic-messages', 'messages', { stream: true }, sse({ type: 'message_stop' }),
      sse({ type: 'content_block_start', content_block: { type: 'server_tool_use' } })],
    ['google-generative-ai', 'models/probe:streamGenerateContent', {},
      sse({ candidates: [{ finishReason: 'STOP', content: { parts: [] } }] }),
      sse({ candidates: [{ finishReason: 'STOP', groundingMetadata: { searchEntryPoint: {} } }] })],
  ] as const)('uses raw %s evidence and preserves provider-side actions', async (api, route, payload, blank, action) => {
    const send = dispatch(blank, action);
    const result = await withModelRequestRetry(settings(2), {}, () =>
      recoverModelResponse(api, `http://localhost/v1/${route}`, { method: 'POST', body: JSON.stringify(payload) }, send));

    expect(await result.text()).toBe(action);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('retains a stream error as a native transport failure and does not resend it', async () => {
    const failure = new Error('socket closed');
    const body = new ReadableStream({ start(controller) { controller.error(failure); } });
    const send = dispatch(body);
    const result = await withModelRequestRetry(settings(20), {}, () =>
      recoverModelResponse('openai-completions', url, init, send));

    await expect(result.text()).rejects.toBe(failure);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('leaves a provider-owned tool request with the native decoder even if its body is empty', async () => {
    const request = { ...init, body: JSON.stringify({ stream: true, web_search_options: {} }) };
    const send = dispatch(stop);
    const result = await withModelRequestRetry(settings(20), {}, () =>
      recoverModelResponse('openai-completions', url, request, send));

    expect(await result.text()).toBe(stop);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('cancels backoff before making the next physical request', async () => {
    const controller = new AbortController();
    const onEvent = vi.fn((event: { phase: string }) => { if (event.phase === 'waiting') controller.abort(); });
    const send = dispatch(stop);
    const result = withModelRequestRetry(settings(20, retryPolicy), { signal: controller.signal, onEvent }, () =>
      recoverModelResponse('openai-completions', url, init, send));

    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ phase: 'waiting', delayMs: 5000, retryAttempt: 1 }));
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ phase: 'finished', outcome: 'aborted', resendCalls: 0 }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('waits 5, 5, 10 and 10 seconds before resending one logical model request', async () => {
    const controller = new AbortController();
    const onProgress = vi.fn();
    const answer = choiceEvent({ content: 'Recovered answer' }) + done;
    const send = dispatch(stop, stop, stop, stop, answer);
    const waits = [5_000, 5_000, 10_000, 10_000].map(delayMs => ({
      delayMs, ...Promise.withResolvers<void>(),
    }));
    const timer = vi.mocked(delay);
    timer.mockClear();
    for (const wait of waits) timer.mockReturnValueOnce(wait.promise);
    const result = withModelRequestRetry(settings(20, retryPolicy), { signal: controller.signal, onProgress }, () =>
      recoverModelResponse('openai-completions', url, init, send));
    try {
      for (const [index, wait] of waits.entries()) {
        const retryAttempt = index + 1;
        await vi.waitFor(() => expect(timer).toHaveBeenNthCalledWith(
          retryAttempt, wait.delayMs, undefined, { signal: controller.signal },
        ), { interval: 1 });
        expect(send).toHaveBeenCalledTimes(retryAttempt);
        expect(onProgress).toHaveBeenLastCalledWith({
          phase: 'retrying', retryAttempt, maxRetries: 20, delayMs: wait.delayMs,
        });
        wait.resolve();
      }
      expect(await (await result).text()).toBe(answer);
      expect(send).toHaveBeenCalledTimes(5);
    } finally {
      controller.abort();
      for (const wait of waits) wait.resolve();
      timer.mockReset();
      await result.catch(() => {});
    }
  });

  it('cancels an active metadata read without a new request', async () => {
    const controller = new AbortController();
    const activity = vi.fn();
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode(': waiting\n\n')); },
      cancel,
    });
    const send = dispatch(body);
    const pending = withModelRequestRetry(settings(20), { signal: controller.signal }, () => {
      bindModelRequestRetryActivity(activity);
      return recoverModelResponse('openai-completions', url, init, send);
    });
    const aborted = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(activity).toHaveBeenCalledWith(false));

    controller.abort();
    await aborted;
    expect(cancel).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });
});

describe('Completions tool finish-reason correction', () => {
  it.each([0, 2])('forwards live text and split tool arguments with %i retries configured, then repairs only the terminal token', async maxRetries => {
    let upstream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({ start(controller) { upstream = controller; } });
    const send = dispatch(body);
    const onEvent = vi.fn();
    const activity = vi.fn();
    const output = withModelRequestRetry(settings(maxRetries), { onEvent }, () => {
      bindModelRequestRetryActivity(activity);
      return recoverModelResponse('openai-completions', url, writeRequest(), send);
    });
    const textBytes = Buffer.from(comment);
    const split = textBytes.findIndex(value => value >= 128) + 1;
    upstream!.enqueue(textBytes.subarray(0, split));
    upstream!.enqueue(textBytes.subarray(split));
    const reader = (await output).body!.getReader();
    const receive = async () => Buffer.from((await reader.read()).value!).toString();
    expect(await receive()).toBe(comment);

    const heartbeat = ': standalone heartbeat\n';
    upstream!.enqueue(Buffer.from(heartbeat));
    expect(await receive()).toBe(heartbeat);
    const first = choiceEvent({ tool_calls: [{ ...writeCall, function: { name: 'write', arguments: '{"pa' } }] });
    const second = choiceEvent({ tool_calls: [{ index: 0, function: { arguments: 'th":"test"}' } }], content: '已生成工具参数。' });
    upstream!.enqueue(Buffer.from(first + second));
    expect(await receive()).toBe(first);
    expect(await receive()).toBe(second);

    const terminal = 'data: {"choices":[{"index":0,"delta":{},"finish_reason" :\r\ndata: "stop"}]}\r\n\r';
    const readTerminal = receive();
    upstream!.enqueue(Buffer.from(terminal));
    await vi.waitFor(() => expect(activity).toHaveBeenCalledWith(true));
    expect(onEvent).not.toHaveBeenCalled();
    const tail = '\n: trailing heartbeat\n';
    upstream!.enqueue(Buffer.from(tail));
    await vi.waitFor(() => expect(activity).toHaveBeenCalledWith(false));
    const emptyChoice = choiceEvent({});
    upstream!.enqueue(Buffer.from(emptyChoice + 'event: done\n' + done));
    expect(await readTerminal).toBe(terminal.replace('"stop"', '"tool_calls"'));
    expect(await receive()).toBe(tail);
    expect(await receive()).toBe(emptyChoice);
    expect(await receive()).toBe('event: done\n' + done);
    upstream!.close();
    expect((await reader.read()).done).toBe(true);
    expect(send).toHaveBeenCalledOnce();
    expect(onEvent.mock.calls).toEqual([[{ phase: 'corrected', reason: 'tool_finish_reason' }]]);
  });

  it.each(['[DONE]', 'clean EOF'])('streams a terminal delta and its usage before %s', async ending => {
    let upstream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({ start(controller) { upstream = controller; } });
    const send = dispatch(body);
    const onEvent = vi.fn();
    const result = await withModelRequestRetry(settings(0), { onEvent }, () =>
      recoverModelResponse('openai-completions', url, writeRequest(), send));
    const reader = result.body!.getReader();
    const receive = async () => Buffer.from((await reader.read()).value!).toString();
    const terminal = sse({
      choices: [{ index: 0, delta: { content: 'Preparing to write.', tool_calls: [writeCall] }, finish_reason: 'stop' }],
      usage: { completion_tokens: 3 },
    });

    upstream!.enqueue(Buffer.from(terminal));
    expect(await receive()).toBe(terminal);
    expect(onEvent).not.toHaveBeenCalled();
    if (ending === '[DONE]') upstream!.enqueue(Buffer.from(done));
    upstream!.close();

    expect(await receive()).toBe('\n\n' + choiceEvent({}, 'tool_calls'));
    if (ending === '[DONE]') expect(await receive()).toBe(done);
    expect((await reader.read()).done).toBe(true);
    expect(send).toHaveBeenCalledOnce();
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ phase: 'corrected', reason: 'tool_finish_reason' });
  });

  it('corrects a verified response followed by a clean EOF after an earlier empty attempt', async () => {
    const send = dispatch(stop, mixed + stop.trimEnd());
    const onEvent = vi.fn();
    const result = await withModelRequestRetry(settings(2), { onEvent }, () =>
      recoverModelResponse('openai-completions', url, writeRequest(), send));

    expect(await result.text()).toBe(mixed + stop.trimEnd().replace('"stop"', '"tool_calls"'));
    expect(send).toHaveBeenCalledTimes(2);
    expect(onEvent.mock.calls.map(([event]) => event.phase)).toEqual(['waiting', 'requesting', 'finished', 'corrected']);
  });

  it('lets native validation reject a completed malformed batch after an earlier empty attempt', async () => {
    const send = dispatch(stop, comment + malformedBatch + stop + done);
    const onEvent = vi.fn();
    const onProgress = vi.fn();
    const request = writeRequest();
    const result = await withModelRequestRetry(settings(1), { onEvent, onProgress }, () =>
      recoverModelResponse('openai-completions', url, request, send));

    expect(await result.text()).toBe(comment + malformedBatch + choiceEvent({}, 'tool_calls') + done);
    expect(send.mock.calls.map(([, init]) => init.body)).toEqual([request.body, request.body]);
    expect(onEvent.mock.calls.map(([event]) => event.phase)).toEqual(['waiting', 'requesting', 'finished', 'corrected']);
    expect(onProgress.mock.calls).toEqual([
      [{ phase: 'retrying', retryAttempt: 1, maxRetries: 1, delayMs: 0 }],
      [{ phase: 'starting_model' }],
    ]);
  });

  it('also recognizes standard structured text in the mixed response', async () => {
    const chunks = choiceEvent({ content: [{ type: 'text', text: 'Preparing to write.' }] }) +
      choiceEvent({ tool_calls: [writeCall] });
    const send = dispatch(chunks + stop + done);
    const result = await withModelRequestRetry(settings(0), {}, () =>
      recoverModelResponse('openai-completions', url, writeRequest(), send));

    expect(await result.text()).toBe(chunks + choiceEvent({}, 'tool_calls') + done);
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([
    ['text only', comment, {}, stop, done],
    ['tool only', choiceEvent({ tool_calls: [writeCall] }), {}, stop, done],
    ['explicit tool completion', mixed, {}, choiceEvent({}, 'tool_calls'), done],
    ['malformed batch followed by visible text', malformedBatch + comment, {}, stop, done],
    ['malformed batch combined with visible text', choiceEvent({ content: 'Visible text', tool_calls: [writeCall, malformedSibling] }), {}, stop, done],
    ['malformed batch ending at EOF', comment + malformedBatch, {}, stop, ''],
    ['malformed batch containing a potentially recoverable unsafe integer', comment + choiceEvent({ tool_calls: [writeCall,
      { ...malformedSibling, function: { name: 'write', arguments: '{9007199254740993:0}' } }] }), {}, stop, done],
    ['malformed batch with unclassified reasoning', choiceEvent({ reasoning_details: [{ type: 'custom', text: 'Unclassified' }] }) +
      comment + malformedBatch, {}, stop, done],
    ['malformed batch with text that native marker handling can defer', choiceEvent({ content: 'Prepared output <' }) +
      malformedBatch, {}, stop, done],
    ['malformed batch followed by a provider error', comment + malformedBatch, {}, stop,
      'event: error\ndata: {"error":{"message":"fixture failure"}}\n\n' + done],
    ['malformed batch followed by an error event named around a sentinel', comment + malformedBatch, {}, stop,
      'event: error\ndata: [DONE]\n\n'],
    ['unadvertised tool', comment + choiceEvent({ tool_calls: [{ ...writeCall, function: { name: 'other', arguments: '{}' } }] }), {}, stop, done],
    ['disabled tools', mixed, { tool_choice: 'none' }, stop, done],
    ['refusal', mixed + choiceEvent({ refusal: 'Declined' }), {}, stop, done],
    ['structured refusal', mixed + choiceEvent({ content: [{ type: 'refusal', refusal: 'Declined' }] }), {}, stop, done],
    ['multiple choices', mixed + sse({ choices: [{ index: 0, delta: {} }, { index: 1, delta: {} }] }), {}, stop, done],
    ['content after stop', mixed, {}, stop, choiceEvent({ content: 'unexpected tail' }) + done],
    ['malformed sentinel', mixed, {}, stop, 'data: [DONE] \n\n'],
    ['content-bearing terminal followed by ambiguous data', '', {},
      choiceEvent({ content: 'Live text', tool_calls: [writeCall] }, 'stop'), choiceEvent({ content: 'unexpected tail' }) + done],
  ] as const)('passes through %s byte for byte', async (_label, prefix, payload, ending, tail) => {
    const original = prefix + ending + tail;
    const send = dispatch(original);
    const onEvent = vi.fn();
    const result = await withModelRequestRetry(settings(2), { onEvent }, () =>
      recoverModelResponse('openai-completions', url, writeRequest(payload), send));

    expect(await result.text()).toBe(original);
    expect(send).toHaveBeenCalledOnce();
    expect(onEvent).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'error'] as const)('preserves native stream %s while holding a candidate terminal', async kind => {
    let upstream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(controller) { upstream = controller; }, cancel });
    const send = dispatch(body);
    const activity = vi.fn(() => { throw new Error('logging unavailable'); });
    const onEvent = vi.fn();
    const result = await withModelRequestRetry(settings(0), { onEvent }, () => {
      bindModelRequestRetryActivity(activity);
      return recoverModelResponse('openai-completions', url, writeRequest(), send);
    });
    const reader = result.body!.getReader();
    upstream!.enqueue(Buffer.from(mixed));
    expect((await reader.read()).done).toBe(false);
    expect((await reader.read()).done).toBe(false);
    const ending = choiceEvent({ content: 'last visible delta' }, 'stop');
    upstream!.enqueue(Buffer.from(ending));
    expect(Buffer.from((await reader.read()).value!).toString()).toBe(ending);
    const pending = reader.read();
    await vi.waitFor(() => expect(activity).toHaveBeenCalledOnce());

    const failure = new Error(kind === 'cancel' ? 'Stop' : 'network failure');
    if (kind === 'cancel') {
      await reader.cancel(failure);
      expect(await pending).toEqual({ value: undefined, done: true });
      expect(cancel).toHaveBeenCalledExactlyOnceWith(failure);
    } else {
      upstream!.error(failure);
      await expect(pending).rejects.toBe(failure);
    }
    expect(send).toHaveBeenCalledOnce();
    expect(onEvent).not.toHaveBeenCalled();
  });
});
