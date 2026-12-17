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
import { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools';

import { Preset, isPresetCommand, isPresetId, maxPlanReviewCharacters, type PresetCommandResult, type PresetId, type PresetSessionView } from '../../shared/cowork/presets.js';
import { HostStartupReason } from '../../shared/agents/host-startup.js';
import { contextCompactionHeadroomTokens } from '../session/context-capacity.js';
import { ATTACHMENT_READER } from '../execution/attachment-reader.js';
import { mountCreatorInspection } from './creator.js';
import { mountPtcRuntime, ptcRegistryPlugin } from './ptc.js';

const planSection = [
  'Inspect the workspace and clarify consequential choices before making a plan.',
  'Use tool calls only to read or search. Do not run commands, edit files, change settings, or operate applications.',
  'When the plan is ready, call exit_plan_mode with the complete plan in Markdown beginning with a # heading.',
  'Only approval through exit_plan_mode lets implementation begin. Revise the plan after feedback.',
].join('\n');

const planningTools = new Set([
  'read', 'read_image', ATTACHMENT_READER, 'glob', 'grep', 'skill', 'read_skill_file', 'ask_user_question', 'get_goal', 'exit_plan_mode',
  'cordis_inspect', 'read_dsh_doc_file',
]);
const isWindows = process.platform === 'win32';
const shellTool = isWindows ? 'pwsh' : 'bash';
type PersistentShellMode = 'local' | 'sandbox';

export interface PresetFeatures {
  setup: AgentSetup;
  view(agent: Agent): PresetSessionView;
  toolNames(agent: Agent): string[];
  select(agent: Agent, id: PresetId): Promise<void>;
  runCommand(agent: Agent, line: string, signal: AbortSignal): Promise<PresetCommandResult>;
  settlePlanExit(agent: Agent): void;
}

export async function mountPresetFeatures(ctx: Context,
  options: { persistentShell?: PersistentShellMode; shellTimeoutMs?: number; defaultPreset?: PresetId; developerTools?: boolean } = {}): Promise<PresetFeatures> {
  ctx.baseUrl = import.meta.url;
  if (!ctx.get('loader')) await ctx.plugin(Loader);
  ctx.loader.builtins.group = Group;
  ctx.loader.builtins.ptc = ptcRegistryPlugin;
  await mountPtcRuntime(ctx);
  await ctx.plugin(Commands);
  await ctx.plugin(TokenMeter);
  await ctx.plugin(ToolResultPruner, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 });
  // Reserve a bounded summary request on the configured model. A local
  // model may have a smaller entire window than the upstream default reserve.
  await ctx.plugin(Compaction, { auto: true, headroomTokens: contextCompactionHeadroomTokens, maxTokens: 2048 });
  await ctx.plugin(Compact);
  await ctx.plugin(Goals);
  const defaultPreset = options.defaultPreset ?? Preset.Standard;
  const requestedPlanExits = new WeakSet<Agent>();
  await ctx.plugin(AgentPresets, { default: defaultPreset });
  await mountCreatorInspection(ctx);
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
  const taskPlugins: PresetDefinition['plugins'] = [{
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
  }];
  const ptcPlugins: PresetDefinition['plugins'] = [{
    id: 'ptc-runtime', name: 'cordis:group', group: true,
    isolate: {
      desktopPtcRegistry: true,
      ...(!ctx.get('fs') && { fs: true }),
      ...(!ctx.get('workingDirectory') && { workingDirectory: true }),
    },
    config: [{ id: 'ptc-registry', name: 'cordis:ptc' }],
  }];
  await ctx.plugin({
    name: 'desktop-agent-presets',
    inject: ['agentPresets'],
    async* apply(scope: Context) {
      yield await scope.agentPresets.register({ id: Preset.Standard, order: 1, plugins: taskPlugins });
      yield await scope.agentPresets.register({ id: Preset.Chat, order: 2, plugins: [] });
      yield await scope.agentPresets.register({
        id: Preset.Ptc, order: 3,
        plugins: [...taskPlugins, ...ptcPlugins],
      });
      yield await scope.agentPresets.register({ id: Preset.Minimal, order: 4, plugins: terminalPlugins });
      yield await scope.agentPresets.register({
        id: Preset.Creator, order: 5,
        plugins: [
          ...taskPlugins,
          { id: 'creator-support', name: 'cordis:desktop-creator-support' },
          { id: 'tool-cordis', name: '@deepseek-ai/dsh-tool-cordis' },
        ],
      });
    },
  });

  const restrictions = new WeakMap<Agent, () => void>();
  const taskPreset = (id: PresetId) => id !== Preset.Chat && id !== Preset.Minimal;
  const planMode = (agent: Agent) => ctx.agentPresets.serviceFor(agent, 'planMode');

  function restrictPreset(agent: Agent, id: PresetId) {
    restrictions.get(agent)?.();
    restrictions.delete(agent);
    if (taskPreset(id)) return;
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
      // In PTC the isolated program is also the route to the read-only tools.
      // Each nested call re-enters this policy with its actual tool name.
      const registry = ctx.agentPresets.serviceFor(exec.agent, 'desktopPtcRegistry')?.registry;
      if (exec.name !== RUN_CODE_NAME || !registry || exec.definition !== registry.get(RUN_CODE_NAME))
        throw new HarnessError('Await plan approval before using this tool.', 'PLAN_TOOL_DENIED');
    }
    return next();
  }, { global: true, prepend: true });

  return {
    async setup(agentCtx, agent) {
      const id = ctx.agentPresets.presetForSession(agent.session) ?? defaultPreset;
      if (!isPresetId(id)) throw new HarnessError('Unknown session preset', HostStartupReason.PresetUnavailable);
      await ctx.agentPresets.mount(agentCtx, id);
      restrictPreset(agent, id);
    },
    view(agent) {
      const id = ctx.agentPresets.composedPreset(agent.ctx);
      if (!isPresetId(id)) throw new HarnessError('No active session preset', HostStartupReason.PresetUnavailable);
      const { values } = ctx.sessionProjections.getProjections(agent.session, ['agentPresetSelectable']);
      const plan = planMode(agent)?.get(agent);
      const goal = taskPreset(id) ? ctx.goals.get(agent) : undefined;
      return {
        id,
        selectable: values.agentPresetSelectable === true,
        developerTools: options.developerTools ?? false,
        ...(plan ? { plan } : {}),
        ...(goal ? { goal: {
          id: goal.id,
          objective: goal.objective,
          phase: goal.phase,
          activation: goal.activation,
          blockedReason: goal.blockedReason?.message,
          roundsStarted: goal.roundsStarted,
          maxGoalRounds: goal.maxGoalRounds,
        } } : {}),
      };
    },
    toolNames(agent) {
      const direct = ctx.tools.getAll(agent).map(tool => tool.name);
      const bindings = ctx.agentPresets.serviceFor(agent, 'desktopPtcRegistry')?.registry.bindings(agent);
      return bindings ? [...new Set([...direct, ...bindings.map(tool => tool.name)])] : direct;
    },
    async select(agent, id) {
      await ctx.agentPresets.select(agent, id);
      if (!taskPreset(id)) ctx.goals.disarm(agent);
      restrictPreset(agent, id);
    },
    async runCommand(agent, line, signal) {
      if (!isPresetCommand(line)) throw new HarnessError('This command is unavailable.', 'COMMAND_NOT_AVAILABLE');
      const exit = line === '/plan off';
      if (exit) requestedPlanExits.add(agent);
      try {
        const response = await ctx.commands.execute(agent, line, [], signal);
        if (!response) throw new HarnessError('This preset does not provide that command.', 'COMMAND_NOT_AVAILABLE');
        return response.result;
      } finally {
        if (exit && planMode(agent)?.get(agent).pending !== false) requestedPlanExits.delete(agent);
      }
    },
    settlePlanExit(agent) {
      if (!requestedPlanExits.delete(agent)) return;
      const controller = planMode(agent);
      const plan = controller?.get(agent);
      if (!controller || !plan?.active || plan.pending !== false) return;
      // If this was the final step, the native controller is still holding
      // the exit in memory. Clear the pending choice between turns and let
      // the controller commit the user's selection to the native session.
      if (controller.set(agent, true) === 'cancelled') controller.set(agent, false);
    },
  };
}
