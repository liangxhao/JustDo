import { describe, expect, it } from 'vitest';

import { createAgentExecutionAvailability, projectAgentExecutionAvailability } from './agentExecutionAvailability';

describe('runtime inventory projection', () => {
  const candidate = { runtimeId: 'acp-claude', target: 'claude', registered: false,
    verifiedUseCases: [], permissionModes: [], reason: 'runtime-not-verified' };
  it('keeps configuration targets distinct from execution qualification', () => {
    expect(createAgentExecutionAvailability().find(item => item.runtimeId === 'acp-claude'))
      .toMatchObject({ registered: false, verifiedUseCases: [] });
    expect(projectAgentExecutionAvailability({ runtimes: [candidate] }).find(item => item.runtimeId === 'acp-claude'))
      .toMatchObject({ reason: 'runtime-not-verified', verifiedUseCases: [] });
  });
  it.each([
    { ...candidate, target: 'codex' },
    { ...candidate, verifiedUseCases: ['conversation'] },
    { ...candidate, runtimeId: 'unknown' },
  ])('rejects inconsistent owning-plugin evidence', row => {
    expect(() => projectAgentExecutionAvailability({ runtimes: [row] })).toThrow('agentRuntimeUnknown');
  });
  it('rejects duplicate runtime registrations', () => {
    expect(() => projectAgentExecutionAvailability({ runtimes: [candidate, candidate] })).toThrow();
  });
});
