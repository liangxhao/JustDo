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
