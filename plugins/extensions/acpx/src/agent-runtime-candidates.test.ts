import { expect, it, vi } from 'vitest';

import { registerAgentRuntimeCandidates } from './agent-runtime-candidates.js';
import { MANAGED_ACP_TARGETS } from './harness/managed-targets.js';

it('reports only unverified candidates without starting or diagnosing an executor', () => {
  const registerGatewayMethod = vi.fn();
  registerAgentRuntimeCandidates({ registerGatewayMethod } as never);
  expect(registerGatewayMethod).toHaveBeenCalledWith(
    'acpx.agentRuntimes.list',
    expect.any(Function),
    { scope: 'operator.read' },
  );
  const handler = registerGatewayMethod.mock.calls[0][1];
  const respond = vi.fn();
  handler({ params: {}, respond });
  expect(respond).toHaveBeenCalledExactlyOnceWith(true, {
    runtimes: MANAGED_ACP_TARGETS.map(target => ({
      runtimeId: `acp-${target}`,
      target,
      registered: false,
      verifiedUseCases: [],
      permissionModes: [],
      reason: 'runtime-not-verified',
    })),
  });
  handler({ params: { runtimeId: 'acp-codex', trust: true }, respond });
  expect(respond).toHaveBeenLastCalledWith(
    false,
    undefined,
    expect.objectContaining({ code: 'INVALID_REQUEST' }),
  );
});
