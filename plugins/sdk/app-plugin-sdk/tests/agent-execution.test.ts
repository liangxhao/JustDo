import { describe, expect, it } from 'vitest';

import { parseAgentExecutionSelectionShape, parseExecutionBindingConfirmationShape, readSessionExecutionEvidence } from '../agent-execution';

describe('public execution contracts', () => {
  it('preserves native model identity while dropping no unrecognized fields silently', () => {
    const choice = { runtimeId: 'acp-claude', model: { kind: 'native', id: 'Vendor/Model' } };
    expect(parseAgentExecutionSelectionShape(choice)).toEqual(choice);
    expect(() => parseAgentExecutionSelectionShape({ ...choice, token: 'not-a-config-field' })).toThrow();
    expect(() => parseAgentExecutionSelectionShape({ ...choice, model: { ...choice.model, endpoint: 'unexpected' } })).toThrow();
  });
  it('requires an explicit native lifecycle revision and canonical model', () => {
    const binding = { sessionKey: 'agent:reviewer:conversation:one', sessionId: 'native-1',
      lifecycleRevision: null, runtimeId: 'acp-claude', modelRef: 'acp-claude/Vendor/Model' };
    expect(parseExecutionBindingConfirmationShape(binding)).toEqual(binding);
    expect(() => parseExecutionBindingConfirmationShape({ ...binding, lifecycleRevision: undefined })).toThrow();
    expect(() => parseExecutionBindingConfirmationShape({ ...binding, modelRef: 'model-only' })).toThrow();
  });
  it('reads raw mutations and public selection rows without promoting a historical harness', () => {
    const raw = { agentRuntimeOverride: 'acp-claude', providerOverride: 'acp-claude', modelOverride: 'Vendor/Model' };
    const projected = { agentRuntime: { id: 'acp-claude', source: 'session-key' }, modelProvider: 'acp-claude', model: 'Vendor/Model' };
    const evidence = { runtimeId: 'acp-claude', modelRef: 'acp-claude/Vendor/Model', explicitRuntime: true };
    expect(readSessionExecutionEvidence(raw)).toEqual(evidence);
    expect(readSessionExecutionEvidence(projected)).toEqual(evidence);
    expect(readSessionExecutionEvidence({ ...projected, agentRuntime: { id: 'acp-claude', source: 'model' }, agentHarnessId: 'acp-claude' }))
      .toMatchObject({ explicitRuntime: false });
    expect(readSessionExecutionEvidence({ agentHarnessId: 'acp-claude' })).toBeNull();
    expect(readSessionExecutionEvidence({ ...raw, agentRuntime: { id: 'acp-codex', source: 'session-key' } })).toBeNull();
    expect(readSessionExecutionEvidence({ ...projected, modelProvider: 'acp-claude/Vendor' })).toBeNull();
  });
});
