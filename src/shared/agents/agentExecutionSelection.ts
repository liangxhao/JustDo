import {
  AgentExecutionRuntimeId,
  type AgentExecutionSelection,
  parseAgentExecutionSelectionShape,
  RuntimeModelKind,
} from '../../../plugins/sdk/app-plugin-sdk/agent-execution';
import {
  EXTERNAL_AGENT_CATALOG,
  type ExternalAgentId,
  externalAgentRuntimeId,
} from '../integrations/externalAgentCatalog';

export type {
  AgentExecutionSelection,
  ExecutionBindingConfirmation,
  RuntimeModelSelection,
  SessionExecutionBindingMetadata,
} from '../../../plugins/sdk/app-plugin-sdk/agent-execution';
export {
  AgentExecutionRuntimeId,
  AgentExecutionSelectionOrigin,
  parseExecutionBindingConfirmationShape,
  readSessionExecutionEvidence,
  RuntimeModelKind,
  SessionExecutionPreparationState,
} from '../../../plugins/sdk/app-plugin-sdk/agent-execution';

export const AgentExecutionSelectionError = {
  InvalidSelection: 'agentExecutionSelectionInvalid',
  UnknownRuntime: 'agentExecutionRuntimeUnknown',
  InvalidModel: 'agentExecutionModelInvalid',
  InvalidState: 'agentExecutionStateInvalid',
  RevisionConflict: 'agentExecutionRevisionConflict',
  BindingConflict: 'agentExecutionBindingConflict',
  InvalidSchema: 'agentExecutionSchemaInvalid',
  AgentUnavailable: 'agentUnavailable',
  SessionUnavailable: 'sessionUnavailable',
} as const;

export interface AssistantRuntimeModelOverride {
  runtimeId: string;
  modelId: string;
}

export interface AgentExecutionRuntimeDefinition {
  runtimeId: string;
  name: string;
  kind: 'openclaw' | 'acp';
  ownerPluginId?: string;
  targetId?: ExternalAgentId;
}

/** Configurable targets only; this catalog does not advertise execution readiness. */
export const AGENT_EXECUTION_RUNTIME_CATALOG: readonly AgentExecutionRuntimeDefinition[] = [
  { runtimeId: AgentExecutionRuntimeId.OpenClaw, name: 'OpenClaw', kind: 'openclaw' },
  ...EXTERNAL_AGENT_CATALOG.map(target => ({
    runtimeId: externalAgentRuntimeId(target.id),
    name: target.name,
    kind: 'acp' as const,
    ownerPluginId: 'acpx',
    targetId: target.id,
  })),
];

export const getAgentExecutionRuntimeDefinition = (
  runtimeId: string,
): AgentExecutionRuntimeDefinition | undefined =>
  AGENT_EXECUTION_RUNTIME_CATALOG.find(definition => definition.runtimeId === runtimeId);

/** Strictly validates product-owned choices after the pure public SDK parser. */
export function parseAgentExecutionSelection(value: unknown): AgentExecutionSelection {
  const selection = parseAgentExecutionSelectionShape(value);
  const runtime = getAgentExecutionRuntimeDefinition(selection.runtimeId);
  if (!runtime) throw new Error(AgentExecutionSelectionError.UnknownRuntime);
  if (
    (runtime.kind === 'openclaw' && selection.model.kind === RuntimeModelKind.Native) ||
    (runtime.kind === 'acp' && selection.model.kind === RuntimeModelKind.Provider)
  ) {
    throw new Error(AgentExecutionSelectionError.InvalidModel);
  }
  return selection;
}

export function createDefaultAgentExecutionSelection(modelRef?: string): AgentExecutionSelection {
  return parseAgentExecutionSelection({
    runtimeId: AgentExecutionRuntimeId.OpenClaw,
    model: modelRef?.trim()
      ? { kind: RuntimeModelKind.Provider, ref: modelRef.trim() }
      : { kind: RuntimeModelKind.RuntimeDefault },
  });
}
