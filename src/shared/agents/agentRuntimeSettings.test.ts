import { describe, expect, test } from 'vitest';

import {
  AgentRuntimeDelegationMode,
  AgentRuntimeSessionVisibility,
  createDefaultAgentRuntimeSettings,
  parseAgentRuntimeSettings,
  validateAgentRuntimeSettings,
} from './agentRuntimeSettings';

describe('Agent runtime settings', () => {
  test('keeps the JustDo managed defaults stable', () => {
    expect(createDefaultAgentRuntimeSettings()).toEqual({
      version: 1,
      codeMode: { mode: 'off' },
      swarm: { enabled: true, maxConcurrent: 8, maxChildrenPerGroup: 50, maxTotalPerGroup: 200 },
      agent: {
        thinking: null,
        runTimeoutSeconds: 0,
        maxConcurrent: null,
      },
      askUserQuestion: {
        timeoutMinutes: 10,
      },
      automation: {
        approvalTimeoutMinutes: 2,
      },
      automaticErrorRetry: {
        maxContinuations: 20,
      },
      toolCallRecovery: { maxRetries: 5 },
      mcp: {
        requestTimeoutSeconds: 60,
        appsEnabled: true,
      },
      sessions: {
        visibility: 'tree',
      },
      subagents: {
        delegationMode: null,
        model: null,
        thinking: null,
        maxConcurrent: 3,
        maxChildrenPerAgent: 5,
        runTimeoutSeconds: 7200,
        maxSpawnDepth: 1,
        archiveAfterMinutes: 0,
      },
    });
  });

  test('normalizes model whitespace and accepts bounded advanced settings', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.subagents = {
      ...input.subagents,
      delegationMode: AgentRuntimeDelegationMode.Prefer,
      model: '  provider/model  ',
      thinking: 'high',
      maxConcurrent: 16,
      maxChildrenPerAgent: 20,
      runTimeoutSeconds: 0,
      maxSpawnDepth: 5,
      archiveAfterMinutes: 10_080,
    };

    expect(validateAgentRuntimeSettings(input)).toEqual({
      ok: true,
      settings: {
        ...input,
        subagents: { ...input.subagents, model: 'provider/model' },
      },
    });
  });

  test('defaults only the new retry preference when loading an existing profile', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.agent.thinking = 'high';
    input.askUserQuestion.timeoutMinutes = 45;
    input.subagents.model = 'internal/model';
    input.subagents.maxConcurrent = 7;
    const { automaticErrorRetry: _removed, ...existing } = input;

    expect(parseAgentRuntimeSettings(existing)).toEqual(input);
    expect(validateAgentRuntimeSettings(existing)).toEqual({ ok: true, settings: input });
  });

  test.each([0, 1, 3, 10, 50])('preserves an additional error retry budget of %s', maxContinuations => {
    const input = createDefaultAgentRuntimeSettings();
    input.automaticErrorRetry.maxContinuations = maxContinuations;

    expect(validateAgentRuntimeSettings(input)).toEqual({ ok: true, settings: input });
    expect(parseAgentRuntimeSettings(input)).toEqual(input);
  });

  test.each([-1, 51, 1.5, '1', null, undefined])(
    'rejects an invalid error retry budget (%s)',
    maxContinuations => {
      const input = createDefaultAgentRuntimeSettings();
      expect(
        validateAgentRuntimeSettings({
          ...input,
          automaticErrorRetry: { maxContinuations },
        }).ok,
      ).toBe(false);
    },
  );

  test.each([null, undefined, false])(
    'rejects malformed retry settings (%s)',
    automaticErrorRetry => {
      const input = createDefaultAgentRuntimeSettings();
      expect(validateAgentRuntimeSettings({ ...input, automaticErrorRetry }).ok).toBe(false);
    },
  );

  test('defaults tool call corrections without changing an existing general retry budget', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.automaticErrorRetry.maxContinuations = 7;
    const { toolCallRecovery: _removed, ...existing } = input;

    expect(parseAgentRuntimeSettings(existing)).toEqual(input);
  });

  test.each([0, 3, 10])('preserves a tool call correction limit of %s', maxRetries => {
    const settings = createDefaultAgentRuntimeSettings();
    settings.toolCallRecovery.maxRetries = maxRetries;

    expect(validateAgentRuntimeSettings(settings)).toEqual({ ok: true, settings });
    expect(parseAgentRuntimeSettings(settings)?.toolCallRecovery.maxRetries).toBe(maxRetries);
  });

  test.each([{ maxRetries: 11 }, { maxRetries: 1.5 }, { maxRetries: '1' }, undefined])(
    'rejects an invalid tool call correction preference (%s)',
    toolCallRecovery => {
      expect(validateAgentRuntimeSettings({
        ...createDefaultAgentRuntimeSettings(),
        toolCallRecovery,
      }).ok).toBe(false);
    },
  );

  test.each([
    ['concurrency', { maxConcurrent: 0 }],
    ['children', { maxChildrenPerAgent: 21 }],
    ['nesting', { maxSpawnDepth: 6 }],
    ['timeout', { runTimeoutSeconds: 59 }],
    ['thinking', { thinking: 'unbounded' }],
  ])('rejects invalid %s values', (_name, update) => {
    const input = createDefaultAgentRuntimeSettings();
    Object.assign(input.subagents, update);

    expect(validateAgentRuntimeSettings(input).ok).toBe(false);
  });

  test('rejects an existing profile without current main Agent settings', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.subagents.maxConcurrent = 7;
    const { agent: _removed, ...incomplete } = input;

    expect(validateAgentRuntimeSettings(incomplete).ok).toBe(false);
  });

  test('rejects missing current runtime controls in an existing profile', () => {
    const input = createDefaultAgentRuntimeSettings();
    const incomplete = {
      ...input,
      agent: { thinking: input.agent.thinking },
      subagents: {
        ...input.subagents,
        delegationMode: undefined,
        archiveAfterMinutes: undefined,
      },
    };

    expect(validateAgentRuntimeSettings(incomplete).ok).toBe(false);
  });

  test('rejects an existing profile without current MCP preferences', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.subagents.maxConcurrent = 7;
    const { mcp: _removed, ...incomplete } = input;

    expect(validateAgentRuntimeSettings(incomplete).ok).toBe(false);
  });

  test.each([true, false])('preserves the current MCP Apps preference (%s)', appsEnabled => {
    const input = createDefaultAgentRuntimeSettings();
    expect(parseAgentRuntimeSettings({ ...input, mcp: { ...input.mcp, appsEnabled } })).toEqual({
      ...input,
      mcp: { ...input.mcp, appsEnabled },
    });
  });

  test.each([null, undefined, 'true'])(
    'rejects an invalid MCP Apps preference (%s)',
    appsEnabled => {
      const input = createDefaultAgentRuntimeSettings();
      expect(
        validateAgentRuntimeSettings({
          ...input,
          mcp: { ...input.mcp, appsEnabled },
        }).ok,
      ).toBe(false);
    },
  );

  test('rejects an existing profile without current session visibility preferences', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.subagents.maxConcurrent = 7;
    const { sessions: _removed, ...incomplete } = input;

    expect(validateAgentRuntimeSettings(incomplete).ok).toBe(false);
  });

  test('preserves AskUserQuestion timeout preferences', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.askUserQuestion.timeoutMinutes = 45;

    expect(parseAgentRuntimeSettings(input)).toEqual(input);
  });

  test('rejects an existing profile without AskUserQuestion preferences', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.subagents.maxConcurrent = 7;
    const { askUserQuestion: _removed, ...incomplete } = input;

    expect(validateAgentRuntimeSettings(incomplete).ok).toBe(false);
  });

  test('rejects an existing profile without scheduled task approval preferences', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.subagents.maxConcurrent = 7;
    const { automation: _removed, ...incomplete } = input;

    expect(validateAgentRuntimeSettings(incomplete).ok).toBe(false);
  });

  test.each([2, 5, 10])(
    'accepts scheduled task approval timeout %s minutes',
    approvalTimeoutMinutes => {
      const input = createDefaultAgentRuntimeSettings();
      input.automation.approvalTimeoutMinutes = approvalTimeoutMinutes as 2 | 5 | 10;

      expect(validateAgentRuntimeSettings(input)).toEqual({ ok: true, settings: input });
    },
  );

  test.each([0, 1, 3, 11])(
    'rejects unsupported scheduled task approval timeout %s',
    approvalTimeoutMinutes => {
      const input = createDefaultAgentRuntimeSettings();
      input.automation.approvalTimeoutMinutes = approvalTimeoutMinutes as 2;

      expect(validateAgentRuntimeSettings(input).ok).toBe(false);
    },
  );

  test.each(Object.values(AgentRuntimeSessionVisibility))(
    'accepts session visibility %s',
    visibility => {
      const input = createDefaultAgentRuntimeSettings();
      input.sessions.visibility = visibility;

      expect(validateAgentRuntimeSettings(input)).toEqual({ ok: true, settings: input });
    },
  );

  test('rejects an unsupported session visibility', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.sessions.visibility = 'siblings' as never;

    expect(validateAgentRuntimeSettings(input).ok).toBe(false);
  });

  test('accepts and validates the main Agent thinking preference', () => {
    const input = createDefaultAgentRuntimeSettings();
    input.agent.thinking = 'high';

    expect(validateAgentRuntimeSettings(input)).toEqual({ ok: true, settings: input });

    const invalid = createDefaultAgentRuntimeSettings();
    invalid.agent.thinking = 'unbounded' as never;
    expect(validateAgentRuntimeSettings(invalid).ok).toBe(false);
  });

  test.each([
    ['timeout', { runTimeoutSeconds: 59 }],
    ['timeout ceiling', { runTimeoutSeconds: 86_401 }],
    ['concurrency', { maxConcurrent: 0 }],
    ['concurrency ceiling', { maxConcurrent: 17 }],
  ])('rejects invalid main Agent %s', (_name, update) => {
    const input = createDefaultAgentRuntimeSettings();
    Object.assign(input.agent, update);

    expect(validateAgentRuntimeSettings(input).ok).toBe(false);
  });

  test.each([-1, 525_601, 1.5])('rejects invalid archive delay %s', archiveAfterMinutes => {
    const input = createDefaultAgentRuntimeSettings();
    input.subagents.archiveAfterMinutes = archiveAfterMinutes;

    expect(validateAgentRuntimeSettings(input).ok).toBe(false);
  });

  test.each([0, 86_401, 1.5])('rejects invalid MCP request timeout %s', timeoutSeconds => {
    const input = createDefaultAgentRuntimeSettings();
    input.mcp.requestTimeoutSeconds = timeoutSeconds;

    expect(validateAgentRuntimeSettings(input).ok).toBe(false);
  });

  test('falls back as a unit when persisted data is corrupt', () => {
    expect(parseAgentRuntimeSettings({ version: 1, subagents: { maxConcurrent: 999 } })).toEqual(
      createDefaultAgentRuntimeSettings(),
    );
  });
});

test('requires current Swarm settings and rejects invalid capacities', () => {
  const settings = createDefaultAgentRuntimeSettings();
  const { swarm, ...incomplete } = settings;
  expect(validateAgentRuntimeSettings(incomplete).ok).toBe(false);
  for (const value of [0, -1, 1.5, 65]) {
    expect(
      validateAgentRuntimeSettings({ ...settings, swarm: { ...swarm, maxConcurrent: value } }).ok,
    ).toBe(false);
  }
  settings.swarm.enabled = false;
  settings.swarm.maxConcurrent = 12;
  expect(parseAgentRuntimeSettings(settings).swarm).toEqual(settings.swarm);
  expect(parseAgentRuntimeSettings(settings).subagents.maxConcurrent).toBe(3);
});
