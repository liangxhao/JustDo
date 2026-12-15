import type { Context } from '@deepseek-ai/cordis';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';

const childTools = new Set(['read', 'read_image', 'glob', 'grep']);
const boundedText = {
  description: 120,
  prompt: 8000,
  result: 16000,
};

export function installSubtaskTool(ctx: Context) {
  ctx.on('agent/created', ({ agent }) => {
    if (agent.session.header.origin === 'subagent') {
      const allow = ctx.tools.getAll(agent).map(tool => tool.name).filter(name => childTools.has(name));
      agent.ctx.tools.restrict({ allow });
    }
    return undefined;
  }, { global: true });
  ctx.tools.register(defineTool({
    name: 'subagent',
    description: 'Delegate one self-contained investigation to a read-only child agent in the same working directory. Wait for and return its findings.',
    parameters: {
      description: { type: 'string', required: true, description: 'Short label identifying the investigation.' },
      prompt: { type: 'string', required: true, description: 'The independent task and the findings to report.' },
    },
    output: { schema: { type: 'string' }, render: (_args, text: string) => [{ type: 'text', text }] },
    async execute(args, exec) {
      const parent = exec.agent;
      if (!parent || parent.session.header.origin === 'subagent')
        throw new HarnessError('Delegation requires a main conversation.', 'SUBTASK_UNAVAILABLE');
      const description = args.description.trim();
      const prompt = args.prompt.trim();
      if (!description || description.length > boundedText.description || !prompt || prompt.length > boundedText.prompt)
        throw new ToolArgsError(['Provide a short description and an independent task within the text limits.']);
      const task = await ctx.subagents.startActivation({
        provider: 'spawn', parent,
        label: description,
        prompt: [{ type: 'text', text: prompt }],
        delivery: 'caller',
        signal: exec.signal,
        maxDepth: 1,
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
