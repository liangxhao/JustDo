import type { AgentRuntimeSettings } from '../../../../shared/agents/agentRuntimeSettings';
import { isRecord } from '../configShape';

/** Project the product App host choice while preserving unrelated native options. */
export function buildManagedMcpConfig(
  existing: unknown,
  servers: unknown,
  settings: AgentRuntimeSettings['mcp'],
): Record<string, unknown> {
  const previous = isRecord(existing) ? existing : {};
  return {
    ...previous,
    servers,
    apps: {
      ...(isRecord(previous.apps) ? previous.apps : {}),
      enabled: settings.appsEnabled,
    },
  };
}
