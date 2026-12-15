import type { Context } from '@deepseek-ai/cordis';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import { SandboxPreparationError } from '@deepseek-ai/dsh-sandbox';

import { type CommandSandbox, sandboxUnavailable } from '../../../plugins/extensions/workspace/command.js';

export function commandSandbox(ctx: Context): CommandSandbox {
  let mount: Promise<void> | undefined;
  return async (argv, workspaceRoot, signal, sessionId) => {
    if (process.platform !== 'win32') throw sandboxUnavailable();
    signal.throwIfAborted();
    try {
      mount ??= import('@deepseek-ai/dsh-sandbox-local').then(async ({ default: LocalSandboxProvider }) => {
        await ctx.plugin(LocalSandboxProvider);
      }).catch(error => {
        mount = undefined;
        throw error;
      });
      await mount;
      signal.throwIfAborted();
      return await ctx.sandbox.confine(argv, { mode: 'workspace-write', workspaceRoot, sessionId }, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SandboxPreparationError) {
        if (error.code === 'SANDBOX_INVALID_TEMP_ROOT') {
          throw new HarnessError('The command sandbox requires a temporary directory outside the workspace. Choose a different workspace.', error.code);
        }
        throw new HarnessError('Could not prepare the command sandbox. Windows requires permission to change the workspace and temporary folder security settings. Choose a workspace you have full control over.', error.code);
      }
      throw sandboxUnavailable();
    }
  };
}
