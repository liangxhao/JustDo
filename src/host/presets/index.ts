import { join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import Group from '@deepseek-ai/cordis-plugin-group';
import Loader from '@deepseek-ai/cordis-plugin-loader';
import type { Agent, AgentSetup } from '@deepseek-ai/dsh-agent';
import AgentPresets, { type PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry';
import * as Compact from '@deepseek-ai/dsh-command-compact';
import Commands from '@deepseek-ai/dsh-commands';
import Compaction from '@deepseek-ai/dsh-compaction-basic';
import ToolResultPruner from '@deepseek-ai/dsh-compaction-tool-result-pruner';
import Goals from '@deepseek-ai/dsh-goal';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-plan-mode';
import TokenMeter from '@deepseek-ai/dsh-token-meter';

import { Preset, isPresetCommand, isPresetId, maxPlanReviewCharacters, type PresetId, type PresetSessionView } from '../../shared/cowork/presets.js';

const planSection = [
  'Inspect the workspace and clarify consequential choices before making a plan.',
  'Use tool calls only to read or search. Do not run commands, edit files, change settings, or operate applications.',
  'When the plan is ready, call exit_plan_mode with the complete plan in Markdown beginning with a # heading.',
  'Only approval through exit_plan_mode lets implementation begin. Revise the plan after feedback.',
].join('\n');

const planningTools = new Set([
  'read', 'read_image', 'glob', 'grep', 'skill', 'read_skill_file', 'ask_user_question', 'get_goal', 'exit_plan_mode',
]);
const isWindows = process.platform === 'win32';
const shellTool = isWindows ? 'pwsh' : 'bash';
type PersistentShellMode = 'local' | 'sandbox';

export interface PresetFeatures {
  setup: AgentSetup;
  view(agent: Agent): PresetSessionView;
  select(agent: Agent, id: PresetId): Promise<void>;
  runCommand(agent: Agent, line: string, signal: AbortSignal): Promise<string | undefined>;
}

export async function mountPresetFeatures(ctx: Context,
  options: { persistentShell?: PersistentShellMode; shellTimeoutMs?: number; defaultPreset?: PresetId } = {}): Promise<PresetFeatures> {
  ctx.baseUrl = import.meta.url;
  await ctx.plugin(Loader);
  ctx.loader.builtins.group = Group;
  await ctx.plugin(Commands);
  await ctx.plugin(TokenMeter);
  await ctx.plugin(ToolResultPruner, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 });
  // Reserve a bounded summary request on the configured model. A local
  // model may have a smaller entire window than the upstream default reserve.
  await ctx.plugin(Compaction, { auto: true, headroomTokens: 512, maxTokens: 2048 });
  await ctx.plugin(Compact);
  await ctx.plugin(Goals);
  const defaultPreset = options.defaultPreset ?? Preset.Standard;
  await ctx.plugin(AgentPresets, { default: defaultPreset });
  const workspacePolicy = ctx.get('sandboxPolicy');
  const terminalMode = options.persistentShell;
  const shellTimeoutMs = options.shellTimeoutMs ?? 30_000;
  const isolation: Record<string, true> = terminalMode === 'local' ? { terminals: true, sandboxPolicy: true } : { terminals: true };
  const terminalPlugins: PresetDefinition['plugins'] = terminalMode && workspacePolicy ? [{
    id: 'persistent-shell',
    name: 'cordis:group',
    group: true,
    isolate: isolation,
    config: [
      ...(terminalMode === 'local' ? [{
        id: 'terminal-local-policy',
        name: '@deepseek-ai/dsh-sandbox-policy',
        config: { mode: 'danger-full-access', workspaceRoot: workspacePolicy.workspaceRoot },
      }] : []),
      { id: 'terminals', name: '@deepseek-ai/dsh-terminal' },
      {
        id: 'terminal-backend',
        name: '@deepseek-ai/dsh-terminal-bash',
        config: {
          shellDialect: shellTool,
          ...(isWindows ? { shellPath: join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') } : {}),
          timeoutMs: shellTimeoutMs,
          scrollbackMaxBytes: 64 * 1024,
          maxReadBytes: 16 * 1024,
        },
      },
      {
        id: 'persistent-tool',
        name: isWindows ? '@deepseek-ai/dsh-tool-pwsh-persistent' : '@deepseek-ai/dsh-tool-bash-persistent',
        config: { timeoutMs: shellTimeoutMs },
      },
    ],
  }] : [];
  await ctx.plugin({
    name: 'desktop-agent-presets',
    inject: ['agentPresets'],
    async* apply(scope: Context) {
      yield await scope.agentPresets.register({
        id: Preset.Standard,
        order: 1,
        plugins: [{
          id: 'planning',
          name: 'cordis:group',
          group: true,
          isolate: { planMode: true },
          config: [{ id: 'plan-mode', name: '@deepseek-ai/dsh-plan-mode', config: { section: planSection } }],
        }, {
          id: 'tool-goal',
          name: '@deepseek-ai/dsh-tool-goal',
        }, {
          id: 'command-goal',
          name: '@deepseek-ai/dsh-command-goal',
        }],
      });
      yield await scope.agentPresets.register({ id: Preset.Chat, order: 2, plugins: [] });
      yield await scope.agentPresets.register({ id: Preset.Minimal, order: 3, plugins: terminalPlugins });
    },
  });

  const restrictions = new WeakMap<Agent, () => void>();
  const planMode = (agent: Agent) => ctx.agentPresets.serviceFor(agent, 'planMode');

  function restrictPreset(agent: Agent, id: PresetId) {
    restrictions.get(agent)?.();
    restrictions.delete(agent);
    if (id === Preset.Standard) return;
    const allow = id === Preset.Minimal ? ctx.tools.getAll(agent).map(tool => tool.name)
      .filter(name => name === 'read_image' || (terminalPlugins.length > 0 && name === shellTool)) : [];
    restrictions.set(agent, agent.ctx.tools.restrict({ allow }));
  }

  // Keep the official tool catalog stable while planning. Admission prevents
  // a tool in a parallel batch from operating before the plan is approved.
  ctx.on('tools/execute', (exec, next) => {
    if (exec.name === 'exit_plan_mode') {
      const plan = (exec.arguments as { plan?: unknown } | null)?.plan;
      if (typeof plan === 'string' && plan.length > maxPlanReviewCharacters) {
        throw new HarnessError('The plan is too long to review. Present a shorter plan.', 'PLAN_REVIEW_LIMIT');
      }
    }
    if (exec.agent && planMode(exec.agent)?.get(exec.agent).active && !planningTools.has(exec.name)) {
      throw new HarnessError('Await plan approval before using this tool.', 'PLAN_TOOL_DENIED');
    }
    return next();
  }, { global: true, prepend: true });

  return {
    async setup(agentCtx, agent) {
      const recorded = ctx.agentPresets.presetForSession(agent.session);
      const id = isPresetId(recorded) ? recorded : defaultPreset;
      await ctx.agentPresets.mount(agentCtx, id);
      restrictPreset(agent, id);
    },
    view(agent) {
      const composed = ctx.agentPresets.composedPreset(agent.ctx);
      const id = isPresetId(composed) ? composed : Preset.Standard;
      const { values } = ctx.sessionProjections.getProjections(agent.session, ['agentPresetSelectable']);
      const plan = planMode(agent)?.get(agent);
      const goal = id === Preset.Standard ? ctx.goals.get(agent) : undefined;
      return {
        id,
        selectable: values.agentPresetSelectable === true,
        ...(plan ? { plan } : {}),
        ...(goal ? { goal: {
          objective: goal.objective,
          phase: goal.phase,
          blockedReason: goal.blockedReason?.message,
          roundsStarted: goal.roundsStarted,
          maxGoalRounds: goal.maxGoalRounds,
        } } : {}),
      };
    },
    async select(agent, id) {
      await ctx.agentPresets.select(agent, id);
      if (id !== Preset.Standard) ctx.goals.disarm(agent);
      restrictPreset(agent, id);
    },
    async runCommand(agent, line, signal) {
      if (!isPresetCommand(line)) throw new HarnessError('This command is unavailable.', 'COMMAND_NOT_AVAILABLE');
      const response = await ctx.commands.execute(agent, line, [], signal);
      if (!response) throw new HarnessError('This preset does not provide that command.', 'COMMAND_NOT_AVAILABLE');
      return response.result.text;
    },
  };
}
