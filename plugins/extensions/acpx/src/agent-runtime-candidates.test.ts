import { expect, it, vi } from 'vitest';

import { registerAgentRuntimeCandidates } from './agent-runtime-candidates.js';
import { registerManagedAgentHarnesses } from './agent-runtime-registration.js';

it('reports only unverified candidates without starting or diagnosing an executor', () => {
  const registerGatewayMethod = vi.fn();
  const runtime = vi.fn();
  const api = { registerGatewayMethod, registerAgentHarness: vi.fn(), lifecycle: {},
    runtime: { config: { current: () => ({ acp: { allowedAgents: ['codex'] },
      plugins: { entries: { acpx: { config: { permissionMode: 'approve-all' } } } } }) } } };
  const registry = registerManagedAgentHarnesses(api as never, runtime);
  registerAgentRuntimeCandidates(api as never, registry);
  expect(registerGatewayMethod).toHaveBeenCalledWith(
    'acpx.agentRuntimes.list',
    expect.any(Function),
    { scope: 'operator.read' },
  );
  const handler = registerGatewayMethod.mock.calls[0][1];
  const respond = vi.fn();
  handler({ params: {}, respond });
  expect(respond).toHaveBeenCalledExactlyOnceWith(true, { runtimes: expect.arrayContaining([
    expect.objectContaining({ runtimeId: 'acp-codex', registered: true,
      verifiedUseCases: [], permissionModes: [], reason: 'runtime-policy-check-required' }),
  ]) });
  expect(runtime).not.toHaveBeenCalled();
  handler({ params: { runtimeId: 'acp-codex', trust: true }, respond });
  expect(respond).toHaveBeenLastCalledWith(
    false,
    undefined,
    expect.objectContaining({ code: 'INVALID_REQUEST' }),
  );
});

it('shares on-demand native discovery, retires a stalled client and allows a fresh lookup', async () => {
  const registerGatewayMethod = vi.fn();
  const api = {
    registerGatewayMethod,
    registerAgentHarness: vi.fn(),
    lifecycle: {},
    runtime: { config: { current: () => ({
      acp: { allowedAgents: ['claude', 'codex'] },
      plugins: { entries: { acpx: { config: { permissionMode: 'approve-all' } } } },
    }) } },
  };
  const models = [{ id: 'sonnet[1m]', name: 'Sonnet (1M context)' }, { id: 'opus', name: 'Opus' }];
  const started = Promise.withResolvers<void>();
  const stalled = Promise.withResolvers<never>();
  const ensureSession = vi.fn(async () => ({ sessionKey: 'catalog' })).mockImplementationOnce(() => {
    started.resolve();
    return stalled.promise;
  });
  const close = vi.fn(async () => {});
  const shutdown = vi.fn(async () => {}).mockImplementationOnce(async () => {
    stalled.reject(new Error('Transport closed'));
  });
  const createHarnessRuntime = vi.fn(async () => ({
    ensureSession,
    getStatus: async () => ({ models: {
      currentModelId: 'default',
      availableModels: [{ modelId: 'default', name: 'Default' },
        ...models.map(({ id, name }) => ({ modelId: id, name }))],
    } }),
    close,
    shutdown,
  }));
  const registry = registerManagedAgentHarnesses(
    api as never,
    async () => ({ createHarnessRuntime }) as never,
  );
  registerAgentRuntimeCandidates(api as never, registry);

  const method = 'acpx.agentRuntimes.models';
  expect(registerGatewayMethod).toHaveBeenCalledWith(method, expect.any(Function), { scope: 'operator.read' });
  const handler = registerGatewayMethod.mock.calls.find(([name]) => name === method)![1];
  const respond = vi.fn();
  const request = () => handler({ params: { runtimeId: 'acp-claude' }, respond });
  expect(createHarnessRuntime).not.toHaveBeenCalled();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const pending = Promise.all([request(), request()]);
    await started.promise;
    await vi.advanceTimersByTimeAsync(60_000);
    await pending;
  } finally {
    vi.useRealTimers();
  }
  expect(shutdown).toHaveBeenCalledOnce();
  const unavailable = expect.objectContaining({ code: 'UNAVAILABLE' });
  expect(respond.mock.calls).toEqual([[false, undefined, unavailable], [false, undefined, unavailable]]);
  respond.mockClear();

  await Promise.all([request(), request()]);
  expect(respond.mock.calls).toEqual([[true, { models }], [true, { models }]]);
  expect(close).toHaveBeenCalledOnce();
  expect(shutdown).toHaveBeenCalledTimes(2);
  expect(registry.list().find(runtime => runtime.runtimeId === 'acp-claude')).toMatchObject({
    verifiedUseCases: [],
  });
  await expect(registry.resolve({
    runtimeId: 'acp-claude', model: { kind: 'native', id: 'opus' },
  })).resolves.toMatchObject({ modelRef: 'acp-claude/opus' });
  await request();
  expect(respond).toHaveBeenLastCalledWith(true, { models });
  expect(createHarnessRuntime).toHaveBeenCalledTimes(3);
  expect(createHarnessRuntime).toHaveBeenNthCalledWith(2, expect.objectContaining({ target: 'claude', modelId: undefined }));
});
