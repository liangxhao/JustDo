import { AgentExecutionUseCase } from '../../../plugins/sdk/app-plugin-sdk/agent-execution';
import {
  AGENT_EXECUTION_RUNTIME_CATALOG,
  AgentExecutionRuntimeId,
  getAgentExecutionRuntimeDefinition,
} from './agentExecutionSelection';
export { AgentExecutionUseCase } from '../../../plugins/sdk/app-plugin-sdk/agent-execution';
export const AgentExecutionAvailabilityReason = {
  NotVerified: 'runtime-not-verified',
  Unavailable: 'runtime-unavailable',
  PolicyCheckRequired: 'runtime-policy-check-required',
  TargetPermissionRestriction: 'target-permission-restriction',
} as const;
export interface AgentExecutionAvailability {
  runtimeId: string;
  name: string;
  registered: boolean;
  verifiedUseCases: AgentExecutionUseCase[];
  permissionModes: Array<'ask' | 'auto' | 'full'>;
  reason?: string;
}

export const createAgentExecutionAvailability = (): AgentExecutionAvailability[] =>
  AGENT_EXECUTION_RUNTIME_CATALOG.map((runtime): AgentExecutionAvailability => runtime.runtimeId === AgentExecutionRuntimeId.OpenClaw
    ? { runtimeId: runtime.runtimeId, name: runtime.name, registered: true,
        verifiedUseCases: Object.values(AgentExecutionUseCase), permissionModes: ['ask', 'auto', 'full'] }
    : { runtimeId: runtime.runtimeId, name: runtime.name, registered: false,
        verifiedUseCases: [], permissionModes: [], reason: AgentExecutionAvailabilityReason.Unavailable });

/** An owning-plugin inventory is display/preparation evidence, never an execution grant. */
export function projectAgentExecutionAvailability(value: unknown): AgentExecutionAvailability[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('agentRuntimeUnknown');
  const runtimes = (value as { runtimes?: unknown }).runtimes;
  if (!Array.isArray(runtimes) || runtimes.length > 32) throw new Error('agentRuntimeUnknown');
  const result = createAgentExecutionAvailability();
  const seen = new Set<string>();
  for (const candidate of runtimes) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new Error('agentRuntimeUnknown');
    const item = candidate as Record<string, unknown>;
    const runtime = typeof item.runtimeId === 'string' ? getAgentExecutionRuntimeDefinition(item.runtimeId) : undefined;
    if (!runtime || runtime.kind !== 'acp' || item.target !== runtime.targetId || seen.has(runtime.runtimeId) ||
      typeof item.registered !== 'boolean' || !Array.isArray(item.verifiedUseCases) ||
      !Array.isArray(item.permissionModes) ||
      item.verifiedUseCases.some(kind => !Object.values(AgentExecutionUseCase).includes(kind as AgentExecutionUseCase)) ||
      item.permissionModes.some(mode => !['ask', 'auto', 'full'].includes(String(mode))) ||
      (item.registered === false && (item.verifiedUseCases.length || item.permissionModes.length)) ||
      (item.reason !== undefined && (typeof item.reason !== 'string' || !/^[a-z][a-z0-9-]{0,127}$/u.test(item.reason)))) {
      throw new Error('agentRuntimeUnknown');
    }
    seen.add(runtime.runtimeId);
    result[result.findIndex(row => row.runtimeId === runtime.runtimeId)] = {
      runtimeId: runtime.runtimeId, name: runtime.name, registered: item.registered,
      verifiedUseCases: [...new Set(item.verifiedUseCases)] as AgentExecutionUseCase[],
      permissionModes: [...new Set(item.permissionModes)] as AgentExecutionAvailability['permissionModes'],
      ...(item.reason ? { reason: item.reason as string } : {}),
    };
  }
  return result;
}
