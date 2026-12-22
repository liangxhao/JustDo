import { AgentExecutionRuntimeId } from '../agents/agentExecutionSelection';
import { stripChatInputControls } from './messageInput';

export const SlashCommandIpc = {
  List: 'slashCommands:list',
} as const;

const SLASH_COMMAND_PATTERN = /^\/([a-z0-9_-]+)(?:(?:\s*:\s*|\s+)([\s\S]*))?$/i;

export const SlashCommandExecution = {
  Gateway: 'gateway',
  Local: 'local',
} as const;

export type SlashCommandExecution =
  (typeof SlashCommandExecution)[keyof typeof SlashCommandExecution];

export const SlashCommandBeforeSendHook = {
  EnsureSessionEntry: 'ensure-session-entry',
} as const;

export type SlashCommandBeforeSendHook =
  (typeof SlashCommandBeforeSendHook)[keyof typeof SlashCommandBeforeSendHook];

export interface ParsedSlashCommand {
  name: string;
  argumentsText: string;
}

export interface SlashCommandBehavior {
  execution: SlashCommandExecution;
  beforeSend?: readonly SlashCommandBeforeSendHook[];
  clearComposerBeforeExecution?: boolean;
}

const DEFAULT_SLASH_COMMAND_BEHAVIOR: Readonly<SlashCommandBehavior> = {
  execution: SlashCommandExecution.Gateway,
};

const MANAGED_SLASH_COMMANDS = new Set([
  'allowlist',
  'approve',
  'bash',
  'config',
  'cron',
  'crestodian',
  'debug',
  'elev',
  'elevated',
  'exec',
  'login',
  'mcp',
  'node',
  'nodes',
  'openclaw',
  'plan',
  'plugin',
  'plugins',
  'restart',
  'update',
]);

/**
 * Only commands whose transport differs from a normal Gateway chat message
 * belong here. New Gateway-native commands require no JustDo-side entry.
 */
const SPECIAL_SLASH_COMMAND_BEHAVIORS = new Map<string, SlashCommandBehavior>([
  ['compact', {
    execution: SlashCommandExecution.Local,
    clearComposerBeforeExecution: true,
  }],
  ['goal', {
    execution: SlashCommandExecution.Gateway,
    beforeSend: [SlashCommandBeforeSendHook.EnsureSessionEntry],
  }],
]);

export const parseSlashCommand = (value: string): ParsedSlashCommand | null => {
  const match = SLASH_COMMAND_PATTERN.exec(value.trim());
  if (!match) return null;
  return {
    name: match[1].toLowerCase(),
    argumentsText: match[2]?.trim() ?? '',
  };
};

export const supportsOpenClawSlashCommands = (executionRuntimeId?: string): boolean =>
  !executionRuntimeId || executionRuntimeId === AgentExecutionRuntimeId.OpenClaw;

/** Routes slash input independently of the optional completion catalog. */
export const resolveSlashInput = (
  value: string,
  options: { executionRuntimeId?: string; interpretSlashCommands?: boolean } = {},
): {
  command: (ParsedSlashCommand & SlashCommandBehavior) | null;
  suppressCommandInterpretation: boolean;
} => {
  const commandText = stripChatInputControls(value.normalize('NFC'));
  if (!commandText.trimStart().startsWith('/')) {
    return { command: null, suppressCommandInterpretation: false };
  }
  const command = options.interpretSlashCommands !== false &&
    supportsOpenClawSlashCommands(options.executionRuntimeId) ? parseSlashCommand(commandText) : null;
  // App settings have their own controls. Keep the typed text in the user turn.
  if (!command || MANAGED_SLASH_COMMANDS.has(command.name)) {
    return { command: null, suppressCommandInterpretation: true };
  }
  return {
    command: { ...command, ...(SPECIAL_SLASH_COMMAND_BEHAVIORS.get(command.name) ?? DEFAULT_SLASH_COMMAND_BEHAVIOR) },
    suppressCommandInterpretation: false,
  };
};

const GOAL_CONTROL_ACTIONS = new Set([
  'block',
  'blocked',
  'clear',
  'complete',
  'done',
  'edit',
  'pause',
  'resume',
  'status',
]);
const GOAL_CREATE_ACTIONS = new Set(['create', 'set', 'start']);

export const isGoalClearCommand = (value: string): boolean => {
  const { command } = resolveSlashInput(value);
  if (command?.name !== 'goal') return false;
  return command.argumentsText.toLowerCase() === 'clear';
};

export const isGoalEditCommand = (value: string): boolean => {
  const { command } = resolveSlashInput(value);
  if (command?.name !== 'goal') return false;
  const [action = ''] = command.argumentsText.split(/\s+/, 1);
  return action.toLowerCase() === 'edit';
};

/** Returns the objective only when the command starts a new goal. */
export const parseGoalStartObjective = (value: string): string | null => {
  const { command } = resolveSlashInput(value);
  if (command?.name !== 'goal') return null;
  const { argumentsText } = command;
  if (!argumentsText) return null;

  const actionMatch = /^(\S+)([\s\S]*)$/.exec(argumentsText);
  const action = (actionMatch?.[1] ?? '').toLowerCase();
  if (GOAL_CONTROL_ACTIONS.has(action)) return null;
  const objectiveText = GOAL_CREATE_ACTIONS.has(action) ? (actionMatch?.[2] ?? '') : argumentsText;
  const objective = objectiveText.trim().normalize('NFC');
  return objective || null;
};

export const SlashCommandBlacklist: ReadonlySet<string> = new Set([
  'help',
  'commands',
  'dashboard',
  'status',
  'tasks',
  'dreaming',
  'new',
  'reset',
  'stop',
  'name',
  'clear',
  'session',
  'fork',
  'plan',
  'model',
  'models',
  'think',
  'fast',
  'verbose',
  'reasoning',
  'usage',
  'trace',
  'elevated',
  'exec',
  'queue',
  'followup',
  'agents',
  'subagents',
  'steer',
  'redirect',
  'btw',
  'side',
  'acp',
  'diagnostics',
  'login',
  'export-session',
  'export-trajectory',
  'tts',
  'whoami',
  'bash',
  'config',
  'mcp',
  'plugins',
  'debug',
  'restart',
  'update',
  'allowlist',
  'approve',
  'activation',
  'send',
  'focus',
  'unfocus',
  'crestodian',
  'openclaw',
]);

export const shouldSuggestSlashCommand = (name: string): boolean =>
  !SlashCommandBlacklist.has(name) && resolveSlashInput(`/${name}`).command !== null;

export const SlashCommandCategory = {
  Session: 'session',
  Model: 'model',
  Agents: 'agents',
  Tools: 'tools',
} as const;

export type SlashCommandCategory = (typeof SlashCommandCategory)[keyof typeof SlashCommandCategory];

export const SlashCommandTier = {
  Essential: 'essential',
  Standard: 'standard',
  Power: 'power',
} as const;

export type SlashCommandTier = (typeof SlashCommandTier)[keyof typeof SlashCommandTier];

export const SlashCommandSource = {
  Native: 'native',
  Skill: 'skill',
  Plugin: 'plugin',
} as const;

export type SlashCommandSource = (typeof SlashCommandSource)[keyof typeof SlashCommandSource];

export interface SlashCommand {
  key: string;
  name: string;
  aliases?: string[];
  description: string;
  args?: string;
  category?: SlashCommandCategory;
  executeLocal?: boolean;
  argOptions?: string[];
  tier?: SlashCommandTier;
  source?: SlashCommandSource;
  skillDisplayName?: string;
  acceptsArgs?: boolean;
}

export interface ListSlashCommandsOptions {
  agentId?: string | null;
  sessionKey?: string | null;
  projectId?: string | null;
}

export interface ListSlashCommandsResult {
  success: boolean;
  commands?: SlashCommand[];
  error?: string;
  gatewayOffline?: boolean;
}
