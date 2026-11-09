import { AgentExecutionRuntimeId } from '@shared/agents/agentExecutionSelection';

import type { CoworkStartOptions } from '@/features/cowork/coworkTypes';
import { toOpenClawModelRef } from '@/features/models/openclawModelRef';
import type { RootState } from '@/store';

import { resolveAgentModelSelection } from './agentModelSelection';

/** Freeze the visible home choice before any asynchronous session preparation. */
export function captureHomeComposerModelSelection(
  state: RootState,
  agentId: string,
  displayedExternalModelRef?: string,
): Pick<CoworkStartOptions, 'modelRef' | 'requireExternalModel'> {
  const agent = state.agent.agents.find(agent => agent.id === agentId);
  if (
    agent?.executionSelection &&
    agent.executionSelection.runtimeId !== AgentExecutionRuntimeId.OpenClaw
  ) {
    return {};
  }
  const contextKey = `__home__\0${agentId}`;
  const hasManualSelection = Object.prototype.hasOwnProperty.call(state.cowork.manualModelSelections, contextKey);
  if (!hasManualSelection && displayedExternalModelRef) {
    return { modelRef: displayedExternalModelRef, requireExternalModel: true };
  }
  const model = hasManualSelection
    ? state.cowork.manualModelSelections[contextKey]
    : resolveAgentModelSelection({
        agentId,
        agentModel: agent?.model ?? '',
        availableModels: state.model.availableModels,
        fallbackModel: state.model.selectedModel,
      }).selectedModel;
  return {
    modelRef: model ? toOpenClawModelRef(model) : undefined,
    ...(model?.isExternal ? { requireExternalModel: true } : {}),
  };
}
