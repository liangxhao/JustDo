import {
  AgentExecutionRuntimeId,
  type AgentExecutionSelection,
  AgentExecutionUseCase,
  RuntimeModelKind,
  type RuntimeModelSelection,
} from '@app-plugin/sdk/agent-execution';

export interface TeamRuntimeEvidence {
  runtimeId: string;
  verifiedUseCases: AgentExecutionUseCase[];
  /** Exact model returned by a live, qualified resolution. Inventory alone cannot pin it. */
  modelRef?: string;
}

/** Owning-plugin inventory check only; native run provenance is checked separately. */
export function assertTeamRuntimeUseCase(
  value: unknown,
  runtimeId: string,
  useCase: AgentExecutionUseCase,
  permissionMode: string,
): TeamRuntimeEvidence {
  if (runtimeId === AgentExecutionRuntimeId.OpenClaw)
    return { runtimeId, verifiedUseCases: Object.values(AgentExecutionUseCase) };
  const rows = (value as { runtimes?: unknown } | null)?.runtimes;
  if (!Array.isArray(rows) || rows.length > 32) throw new Error('teamExecutionRuntimeNotVerified');
  const matches = rows.filter(row => row && typeof row === 'object' && row.runtimeId === runtimeId);
  const runtime = matches.length === 1 ? matches[0] : undefined;
  if (!runtime || runtime.registered !== true || !Array.isArray(runtime.verifiedUseCases) ||
      !runtime.verifiedUseCases.includes(AgentExecutionUseCase.Conversation) ||
      !runtime.verifiedUseCases.includes(useCase) || !Array.isArray(runtime.permissionModes) ||
      !runtime.permissionModes.includes(permissionMode)) throw new Error('teamExecutionRuntimeNotVerified');
  return { runtimeId, verifiedUseCases: runtime.verifiedUseCases.filter((kind: unknown) =>
    Object.values(AgentExecutionUseCase).includes(kind as AgentExecutionUseCase)) };
}

/** Ready inventory is not selected-model qualification for discussion. */
export async function verifyTeamRuntimeUseCase(input: {
  inventory: unknown;
  selection: AgentExecutionSelection;
  expectedModelRef?: string;
  useCase: AgentExecutionUseCase;
  permissionMode: string;
  requireModelResolution?: boolean;
  resolve(request: { runtimeId: string; model: RuntimeModelSelection }): Promise<unknown>;
}): Promise<TeamRuntimeEvidence> {
  const { selection } = input;
  if (selection.authProfileRef) throw new Error('teamExecutionRuntimeNotVerified');
  const rows = (input.inventory as { runtimes?: unknown } | null)?.runtimes;
  const matches = Array.isArray(rows) && rows.length <= 32
    ? rows.filter(row => row && typeof row === 'object' && row.runtimeId === selection.runtimeId) : [];
  const runtime = matches.length === 1 ? matches[0] : undefined;
  const verifiedConversation = runtime?.registered === true &&
    Array.isArray(runtime.verifiedUseCases) && runtime.verifiedUseCases.includes(AgentExecutionUseCase.Conversation);
  const resolveDiscussion = verifiedConversation && input.useCase === AgentExecutionUseCase.Discussion;
  const resolveSupportedSelection = verifiedConversation && input.requireModelResolution &&
    runtime.verifiedUseCases.includes(input.useCase) && Array.isArray(runtime.permissionModes) &&
    runtime.permissionModes.includes(input.permissionMode);
  if (selection.runtimeId === AgentExecutionRuntimeId.OpenClaw || runtime?.registered !== true ||
      runtime.reason !== 'runtime-policy-check-required' && !resolveDiscussion && !resolveSupportedSelection)
    return assertTeamRuntimeUseCase(input.inventory, selection.runtimeId, input.useCase, input.permissionMode);
  const expected = input.expectedModelRef;
  if (expected !== undefined && !expected.startsWith(`${selection.runtimeId}/`))
    throw new Error('teamExecutionSelectionInvalid');
  const model = expected === undefined ? selection.model :
    { kind: RuntimeModelKind.Native, id: expected.slice(selection.runtimeId.length + 1) } as const;
  const resolved = await input.resolve({ runtimeId: selection.runtimeId, model });
  const value = resolved as Record<string, unknown> | null;
  if (!value || value.runtimeId !== selection.runtimeId || typeof value.modelRef !== 'string' ||
      value.modelRef.length > 1024 || !/^[^\s/\0]+\/[^\s\0]+$/u.test(value.modelRef) ||
      !value.modelRef.startsWith(`${selection.runtimeId}/`) ||
      (expected !== undefined && value.modelRef !== expected) ||
      (selection.model.kind === RuntimeModelKind.Native &&
        value.modelRef !== `${selection.runtimeId}/${selection.model.id}`))
    throw new Error('teamExecutionSelectionInvalid');
  return {
    ...assertTeamRuntimeUseCase({ runtimes: [value] }, selection.runtimeId, input.useCase, input.permissionMode),
    modelRef: value.modelRef,
  };
}
