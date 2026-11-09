import type { AgentHarnessV2 } from 'openclaw/plugin-sdk/agent-harness-runtime';

// Version-qualified adapters expose only the run-bound Gateway tool surface.
export const managedHarnessToolPolicy = {
  executionEnvironment: 'host-only',
  conversationToolPolicySupport: 'exact',
  workspaceOnlyFileAccessSupport: 'exact',
} as const;

/** Check eligibility for the registered managed harness. */
export function managedHarnessSupport(
  context: Parameters<AgentHarnessV2['supports']>[0],
  runtimeId: string,
  enabled: boolean,
  qualification: { supported: boolean; reason?: string },
) {
  if (context.requestedRuntime !== runtimeId || context.provider !== runtimeId)
    return { supported: false, reason: 'Select the managed runtime explicitly.' };
  if (!enabled) return { supported: false, reason: 'The managed ACP target is disabled.' };
  const provider = context.modelProvider;
  if (
    provider?.endpointOverrides === undefined ||
    provider.requestTransportOverrides === 'present' ||
    provider.endpointOverrides === 'present' ||
    provider.preparedAuth?.source === 'profile' ||
    provider.preparedAuth?.source === 'direct' ||
    (provider.runtimePolicy && !provider.runtimePolicy.compatibleIds.includes(runtimeId))
  )
    return {
      supported: false,
      reason: 'The managed ACP target owns its model transport and authentication.',
    };
  return qualification.supported
    ? { supported: true, priority: 100 }
    : {
        supported: false,
        reason: qualification.reason ?? 'The managed ACP runtime is not verified.',
      };
}
