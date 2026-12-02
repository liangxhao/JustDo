import { describe, expect, it } from 'vitest';

import {
  isGoalClearCommand,
  isGoalEditCommand,
  parseGoalStartObjective,
  parseSlashCommand,
  resolveSlashInput,
  SlashCommandBeforeSendHook,
} from './slashCommands';

describe('slash command behavior', () => {
  it('parses command names and arguments consistently', () => {
    expect(parseSlashCommand('  /GOAL start a release  ')).toEqual({
      name: 'goal',
      argumentsText: 'start a release',
    });
    expect(parseSlashCommand('not a command')).toBeNull();
    expect(parseSlashCommand('/CONFIG: set tools.exec.host gateway')).toEqual({
      name: 'config',
      argumentsText: 'set tools.exec.host gateway',
    });
  });

  it('defaults new commands to Gateway delivery', () => {
    expect(resolveSlashInput('/future-command value').command).toMatchObject({
      name: 'future-command',
      argumentsText: 'value',
      execution: 'gateway',
    });
  });

  it.each(['/goal start ship it', '/compact', '/stop', '/config: show', '/future-command'])(
    'routes external input %s as literal text', value => {
      expect(resolveSlashInput(value, { executionRuntimeId: 'acp-claude' })).toEqual({
        command: null,
        suppressCommandInterpretation: true,
      });
    },
  );

  it('routes path-like inputs and explicit prompt-only inputs as literal text', () => {
    for (const input of [
      resolveSlashInput(' /usr/local/bin/node'),
      resolveSlashInput('/README.md'),
      resolveSlashInput('/compact', { interpretSlashCommands: false }),
    ]) {
      expect(input).toEqual({ command: null, suppressCommandInterpretation: true });
    }
    expect(resolveSlashInput('Open /usr/local/bin/node')).toEqual({
      command: null,
      suppressCommandInterpretation: false,
    });
  });

  it.each([
    '/help',
    '/commands',
    '/status',
    '/tasks',
    '/models',
    '/agents',
    '/subagents list',
    '/whoami',
    '/id',
    '/context',
  ])('allows read-only command %s to reach the Gateway', value => {
    expect(resolveSlashInput(value).command).toMatchObject({
      execution: 'gateway',
    });
  });

  it('describes special command behavior centrally', () => {
    expect(resolveSlashInput('/compact').command).toMatchObject({
      execution: 'local',
      clearComposerBeforeExecution: true,
    });
    expect(resolveSlashInput('/goal ship it').command?.beforeSend).toContain(
      SlashCommandBeforeSendHook.EnsureSessionEntry,
    );
  });

  it.each([
    'exec',
    'elevated',
    'elev',
    'bash',
    'config',
    'mcp',
    'plugin',
    'plugins',
    'debug',
    'allowlist',
    'approve',
    'login',
    'cron',
    'node',
    'nodes',
    'crestodian',
    'openclaw',
    'PLAN',
    'restart',
    'update',
  ])('sends app-managed /%s as text without executing the command', name => {
    expect(resolveSlashInput(`/${name} full`)).toEqual({
      command: null,
      suppressCommandInterpretation: true,
    });
  });

  it('treats colon syntax the same for app-managed commands', () => {
    expect(resolveSlashInput('/update: now')).toEqual({
      command: null,
      suppressCommandInterpretation: true,
    });
  });

  it('classifies input after the same control filtering as Gateway', () => {
    expect(resolveSlashInput('\u0001/con\u0007fig show')).toEqual({
      command: null,
      suppressCommandInterpretation: true,
    });
    expect(resolveSlashInput('\u0001/stop', { executionRuntimeId: 'acp-claude' })).toEqual({
      command: null,
      suppressCommandInterpretation: true,
    });
    expect(resolveSlashInput('/com\u0007pact').command?.execution).toBe('local');
  });
});

describe('parseGoalStartObjective', () => {
  it('extracts bare and explicit goal objectives', () => {
    expect(parseGoalStartObjective('/goal build a release dashboard')).toBe(
      'build a release dashboard',
    );
    expect(parseGoalStartObjective('/goal start ship the desktop app')).toBe(
      'ship the desktop app',
    );
    expect(parseGoalStartObjective('/goal --tokens 50K improve startup time')).toBe(
      '--tokens 50K improve startup time',
    );
    expect(parseGoalStartObjective('/goal start Cafe\u0301')).toBe('Café');
    expect(parseGoalStartObjective('/goal start line one\n\n  line two')).toBe(
      'line one\n\n  line two',
    );
  });

  it('does not treat lifecycle controls as new goals', () => {
    expect(parseGoalStartObjective('/goal')).toBeNull();
    expect(parseGoalStartObjective('/goal status')).toBeNull();
    expect(parseGoalStartObjective('/goal complete')).toBeNull();
    expect(parseGoalStartObjective('/goal edit refine the release dashboard')).toBeNull();
    expect(parseGoalStartObjective('  /GOAL EDIT refine the release dashboard  ')).toBeNull();
    expect(parseGoalStartObjective('write a goal')).toBeNull();
  });
});

describe('isGoalClearCommand', () => {
  it('matches only the clear lifecycle command', () => {
    expect(isGoalClearCommand('/goal clear')).toBe(true);
    expect(isGoalClearCommand('/GOAL CLEAR')).toBe(true);
    expect(isGoalClearCommand('/goal clear now')).toBe(false);
    expect(isGoalClearCommand('/goal write clear instructions')).toBe(false);
    expect(isGoalClearCommand('/goal complete')).toBe(false);
  });
});

describe('isGoalEditCommand', () => {
  it('matches edit commands without matching new-goal objectives', () => {
    expect(isGoalEditCommand('/goal edit refine the dashboard')).toBe(true);
    expect(isGoalEditCommand(' /GOAL EDIT refine the dashboard ')).toBe(true);
    expect(isGoalEditCommand('/goal edit')).toBe(true);
    expect(isGoalEditCommand('/goal write edit instructions')).toBe(false);
    expect(isGoalEditCommand('/goal status')).toBe(false);
  });
});
