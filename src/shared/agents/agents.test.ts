import { describe, expect, it } from 'vitest';

import { parseAgentProfile } from './agents';
const profile = {
  name: '研究',
  description: '',
  icon: '',
  model: '',
  enabled: true,
  isDefault: false,
};
describe('agent profile validation', () => {
  it('preserves an empty model as an inherited default', () =>
    expect(parseAgentProfile(profile).model).toBe(''));
  it.each([
    null,
    {},
    { ...profile, name: ' ' },
    { ...profile, id: '../main' },
    { ...profile, enabled: false, isDefault: true },
    { ...profile, model: 'unqualified' },
    { ...profile, name: 'x'.repeat(81) },
  ])('rejects malformed profile %j', input => {
    expect(() => parseAgentProfile(input)).toThrow();
  });

  it('projects an explicit OpenClaw choice into the same legacy model for every consumer', () => {
    const provider = { runtimeId: 'openclaw', model: { kind: 'provider', ref: 'provider/selected' } };
    expect(parseAgentProfile({ ...profile, model: 'provider/stale', executionSelection: provider,
      executionRevision: 0 })).toMatchObject({ model: 'provider/selected', executionSelection: provider });
    expect(parseAgentProfile({ ...profile, model: 'provider/stale', executionSelection: {
      runtimeId: 'openclaw', model: { kind: 'runtime-default' } }, executionRevision: 0 }).model).toBe('');
  });

  it('keeps main on the global OpenClaw default and preserves legacy model for external runtimes', () => {
    expect(() => parseAgentProfile({ ...profile, id: 'main', executionSelection: {
      runtimeId: 'openclaw', model: { kind: 'provider', ref: 'provider/selected' } },
    executionRevision: 0 })).toThrow('agentExecutionModelInvalid');
    expect(parseAgentProfile({ ...profile, id: 'main', model: 'provider/legacy', executionSelection: {
      runtimeId: 'openclaw', model: { kind: 'runtime-default' } }, executionRevision: 0 }).model).toBe('');
    expect(parseAgentProfile({ ...profile, model: 'provider/legacy', executionSelection: {
      runtimeId: 'acp-codex', model: { kind: 'native', id: 'native/model' } }, executionRevision: 0 }).model)
      .toBe('provider/legacy');
  });
});
