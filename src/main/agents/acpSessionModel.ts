import {
  type AgentExecutionUseCase,
  projectAgentExecutionAvailability,
} from '../../shared/agents/agentExecutionAvailability';
import { type AgentExecutionSelection, RuntimeModelKind } from '../../shared/agents/agentExecutionSelection';

// Native discovery may need to start the adapter and read its catalog.
const MODEL_RESOLVE_TIMEOUT_MS = 60_000;
type Request = <T>(method: string, params: Record<string, unknown>, options?: { timeoutMs: number }) => Promise<T>;

export async function prepareAcpSessionModel(input: {
  request: Request;
  selection: AgentExecutionSelection;
  preparedModelRef: string | null;
  permissionMode: 'ask' | 'auto' | 'full';
  useCase: AgentExecutionUseCase;
  assertCurrent(): void;
  markBlocked(): void;
}): Promise<{ modelRef: string; freshlyResolved: boolean }> {
  const { request, selection, preparedModelRef, useCase, assertCurrent } = input;
  const { runtimeId } = selection;
  const reject = (): never => {
    input.markBlocked();
    throw new Error('agentExecutionRuntimeNotVerified');
  };
  // Managed ACP adapters currently admit only full mode and their own native account.
  if (input.permissionMode !== 'full' || selection.authProfileRef) return reject();
  const resolved = await request<{ runtimeId?: unknown; modelRef?: unknown; reused?: unknown }>('acpx.agentRuntimes.resolve', {
    runtimeId,
    ...(preparedModelRef ? {
      model: { kind: RuntimeModelKind.Native, id: preparedModelRef.slice(runtimeId.length + 1) },
      reuseVerifiedModelFor: useCase,
    } : { model: selection.model }),
  }, { timeoutMs: MODEL_RESOLVE_TIMEOUT_MS }).catch(() => {
    assertCurrent();
    return reject();
  });
  assertCurrent();
  if (resolved?.runtimeId !== runtimeId || typeof resolved.modelRef !== 'string' ||
    (preparedModelRef && resolved.modelRef !== preparedModelRef) ||
    (selection.model.kind === RuntimeModelKind.Native && resolved.modelRef !== `${runtimeId}/${selection.model.id}`))
    throw new Error('agentExecutionModelUnresolved');
  const runtime = projectAgentExecutionAvailability({ runtimes: [resolved] }).find(item => item.runtimeId === runtimeId);
  if (!runtime?.registered || !runtime.verifiedUseCases.includes(useCase) || !runtime.permissionModes.includes('full'))
    return reject();
  return { modelRef: resolved.modelRef, freshlyResolved: resolved.reused !== true };
}
