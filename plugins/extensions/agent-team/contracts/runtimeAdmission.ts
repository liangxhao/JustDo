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
  /** Exact model returned by the current runtime owner. Inventory alone cannot pin it. */
  modelRef?: string;
}

/** Owning-plugin inventory check only; native run provenance is checked separately. */
export function assertTeamRuntimeUseCase(
  value: unknown,
  runtimeId: string,
  useCase: AgentExecutionUseCase,
  permissionMode: string,
  discussionModelId?: string,
): TeamRuntimeEvidence {
  if (runtimeId === AgentExecutionRuntimeId.OpenClaw)
    return { runtimeId, verifiedUseCases: Object.values(AgentExecutionUseCase) };
  const rows = (value as { runtimes?: unknown } | null)?.runtimes;
  if (!Array.isArray(rows)) throw new Error('teamExecutionRuntimeNotVerified');
  const matches = rows.filter(row => row && typeof row === 'object' && row.runtimeId === runtimeId);
  const runtime = matches.length === 1 ? matches[0] : undefined;
  if (!runtime || runtime.registered !== true || !Array.isArray(runtime.verifiedUseCases) ||
      !runtime.verifiedUseCases.includes(AgentExecutionUseCase.Conversation) ||
      !runtime.verifiedUseCases.includes(useCase) || !Array.isArray(runtime.permissionModes) ||
      !runtime.permissionModes.includes(permissionMode) ||
      (discussionModelId !== undefined && (!Array.isArray(runtime.verifiedDiscussionModelIds) ||
        !runtime.verifiedDiscussionModelIds.includes(discussionModelId))))
    throw new Error('teamExecutionRuntimeNotVerified');
  return { runtimeId, verifiedUseCases: runtime.verifiedUseCases.filter((kind: unknown) =>
    Object.values(AgentExecutionUseCase).includes(kind as AgentExecutionUseCase)) };
}

interface TeamRuntimeResolution {
  selection: AgentExecutionSelection;
  expectedModelRef?: string;
  useCase: AgentExecutionUseCase;
  permissionMode: string;
  resolve(request: { runtimeId: string; model: RuntimeModelSelection; reuseVerifiedModelFor?: AgentExecutionUseCase }): Promise<unknown>;
}

/** Resolve through the owning runtime, which may reuse qualification for a fixed model. */
export async function resolveTeamRuntimeSelection(
  input: TeamRuntimeResolution,
): Promise<TeamRuntimeEvidence & { modelRef: string }> {
  const { selection } = input;
  if (selection.authProfileRef || selection.runtimeId === AgentExecutionRuntimeId.OpenClaw || input.permissionMode !== 'full')
    throw new Error('teamExecutionRuntimeNotVerified');
  if (selection.model.kind === RuntimeModelKind.Provider) throw new Error('teamExecutionSelectionInvalid');
  const expected = input.expectedModelRef;
  if (expected !== undefined && !expected.startsWith(`${selection.runtimeId}/`))
    throw new Error('teamExecutionSelectionInvalid');
  const model = expected === undefined ? selection.model :
    { kind: RuntimeModelKind.Native, id: expected.slice(selection.runtimeId.length + 1) } as const;
  const resolved = await input.resolve({ runtimeId: selection.runtimeId, model,
    ...(expected === undefined ? {} : { reuseVerifiedModelFor: input.useCase }) });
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
