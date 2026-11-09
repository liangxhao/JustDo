import { describe, expect, it } from 'vitest';

import {
  AGENT_EXECUTION_RUNTIME_CATALOG,
  createDefaultAgentExecutionSelection,
  getAgentExecutionRuntimeDefinition,
  parseAgentExecutionSelection,
} from './agentExecutionSelection';

describe('agent execution selection', () => {
  it('keeps existing OpenClaw defaults and provider model references', () => {
    expect(createDefaultAgentExecutionSelection()).toEqual({
      runtimeId: 'openclaw', model: { kind: 'runtime-default' },
    });
    expect(createDefaultAgentExecutionSelection(' internal/MyModel ')).toEqual({
      runtimeId: 'openclaw', model: { kind: 'provider', ref: 'internal/MyModel' },
    });
  });

  it('maps runtime targets separately from assistant identities without claiming readiness', () => {
    expect(getAgentExecutionRuntimeDefinition('acp-claude')).toMatchObject({
      runtimeId: 'acp-claude', targetId: 'claude', ownerPluginId: 'acpx', kind: 'acp',
    });
    expect(getAgentExecutionRuntimeDefinition('claude')).toBeUndefined();
    expect(AGENT_EXECUTION_RUNTIME_CATALOG.every(runtime => !('ready' in runtime))).toBe(true);
  });

  it('preserves opaque native model IDs including slashes and casing', () => {
    const selection = { runtimeId: 'acp-claude', model: { kind: 'native', id: 'Vendor/Model/XHigh' } };
    expect(parseAgentExecutionSelection(selection)).toEqual(selection);
  });

  it.each([
    { runtimeId: 'acp-unknown', model: { kind: 'runtime-default' } },
    { runtimeId: 'openclaw', model: { kind: 'native', id: 'sonnet' } },
    { runtimeId: 'acp-codex', model: { kind: 'provider', ref: 'openai/model' } },
    { runtimeId: 'openclaw', model: { kind: 'provider', ref: 'unqualified' } },
    { runtimeId: 'acp-codex', model: { kind: 'native', id: 'model\nsecret' } },
    { runtimeId: 'acp-codex', model: { kind: 'runtime-default' }, command: 'arbitrary' },
    { runtimeId: 'acp-codex', model: { kind: 'runtime-default' }, token: 'secret' },
    { runtimeId: 'acp-codex', model: { kind: 'runtime-default' }, authProfileRef: '../../secrets' },
    { runtimeId: 'acp-codex', model: { kind: 'native', id: 'x'.repeat(1025) } },
  ])('rejects unsupported or malformed choices %j', input => {
    expect(() => parseAgentExecutionSelection(input)).toThrow();
  });
});
