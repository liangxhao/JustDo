import type { Context } from '@deepseek-ai/cordis';
import type { AgentOptions } from '@deepseek-ai/dsh-agent';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';

const childTools = new Set(['read', 'read_image', 'glob', 'grep']);
const boundedText = {
  description: 120,
  prompt: 8000,
  result: 16000,
};

export function installSubtaskTool(ctx: Context, agentOptions?: Pick<AgentOptions, 'provider' | 'model'>) {
  const subagents = ctx.get('subagents');
  if (!subagents) throw new Error('Subagent service unavailable');
  const maxDepth = subagents.resolveMaxDepth() ?? 1;
  ctx.on('agent/created', ({ agent }) => {
    if (agent.session.header.origin === 'subagent') {
      const canDelegate = delegationDepthOf(agent) < maxDepth;
      const allow = ctx.tools.getAll(agent).map(tool => tool.name)
        .filter(name => childTools.has(name) || (canDelegate && name === 'subagent'));
      agent.ctx.tools.restrict({ allow });
    }
    return undefined;
  }, { global: true });
  ctx.tools.register(defineTool({
    name: 'subagent',
    description: 'Delegate one self-contained investigation to a read-only child agent in the same working directory. Wait for and return its findings. '
      + `The conversation can have up to ${subagents.maxActiveSubagents} active children across ${maxDepth} delegation levels.`,
    parameters: {
      description: { type: 'string', required: true, description: 'Short label identifying the investigation.' },
      prompt: { type: 'string', required: true, description: 'The independent task and the findings to report.' },
    },
    output: { schema: { type: 'string' }, render: (_args, text: string) => [{ type: 'text', text }] },
    isConcurrencySafe: () => subagents.maxActiveSubagents > 1,
    async execute(args, exec) {
      const parent = exec.agent;
      if (!parent || delegationDepthOf(parent) >= maxDepth)
        throw new HarnessError('Delegation is unavailable at this level.', 'SUBTASK_UNAVAILABLE');
      const description = args.description.trim();
      const prompt = args.prompt.trim();
      if (!description || description.length > boundedText.description || !prompt || prompt.length > boundedText.prompt)
        throw new ToolArgsError(['Provide a short description and an independent task within the text limits.']);
      const task = await subagents.startActivation({
        provider: 'spawn', parent,
        label: description,
        prompt: [{ type: 'text', text: prompt }],
        delivery: 'caller',
        signal: exec.signal,
        maxDepth,
        agentOptions,
      });
      let teardown: Promise<void> | undefined;
      const dispose = () => teardown ??= task.dispose();
      const abort = () => void dispose().catch(() => {});
      exec.signal.addEventListener('abort', abort, { once: true });
      if (exec.signal.aborted) abort();
      const result = await task.result.finally(() => {
        exec.signal.removeEventListener('abort', abort);
        return dispose().catch(() => {
          throw new HarnessError('The delegated agent could not finish cleanup.', 'SUBTASK_CLEANUP_FAILED');
        });
      });
      exec.signal.throwIfAborted();
      if (result.stopReason !== 'completed')
        throw new HarnessError('The delegated agent did not complete the task.', 'SUBTASK_INCOMPLETE');
      return result.output.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').slice(0, boundedText.result);
    },
  }));
}
