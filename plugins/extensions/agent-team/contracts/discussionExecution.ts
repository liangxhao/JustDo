import {
  type ExecutionBindingConfirmation,
  parseExecutionBindingConfirmationShape,
} from '@app-plugin/sdk/agent-execution';

import { parseTeamMemberExecutionSelections, type TeamMemberExecutionSelection } from './memberExecutionSelections';

/** Trusted Main-to-native preparation contract, never model-supplied tool arguments. */
export interface DiscussionMemberExecution extends TeamMemberExecutionSelection {
  modelRef: string;
  create: boolean;
  confirmation?: ExecutionBindingConfirmation;
}

export function parseDiscussionMemberExecutions(value: unknown): DiscussionMemberExecution[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64)
    throw new Error('teamExecutionSelectionInvalid');
  const choices = parseTeamMemberExecutionSelections(value.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        Object.keys(row).some(key => !['agentId', 'selection', 'selectionRevision', 'origin', 'modelRef', 'create', 'confirmation'].includes(key)))
      throw new Error('teamExecutionSelectionInvalid');
    return { agentId: row.agentId, selection: row.selection, selectionRevision: row.selectionRevision, origin: row.origin };
  }));
  return choices.map((choice, index) => {
    const row = value[index] as Record<string, unknown>;
    if (typeof row.modelRef !== 'string' || row.modelRef.length > 1024 ||
        !/^[^\s/\0]+\/[^\s\0]+$/u.test(row.modelRef) || typeof row.create !== 'boolean')
      throw new Error('teamExecutionSelectionInvalid');
    if ((choice.selection.model.kind === 'native' && row.modelRef !== `${choice.selection.runtimeId}/${choice.selection.model.id}`) ||
        (choice.selection.model.kind === 'provider' && row.modelRef !== choice.selection.model.ref) ||
        (choice.selection.runtimeId !== 'openclaw' && !row.modelRef.startsWith(`${choice.selection.runtimeId}/`)))
      throw new Error('teamExecutionSelectionInvalid');
    const confirmation = row.confirmation === undefined ? undefined : parseExecutionBindingConfirmationShape(row.confirmation);
    if (confirmation && (confirmation.runtimeId !== choice.selection.runtimeId || confirmation.modelRef !== row.modelRef || row.create))
      throw new Error('teamExecutionSelectionInvalid');
    return { ...choice, modelRef: row.modelRef, create: row.create, ...(confirmation ? { confirmation } : {}) };
  });
}
