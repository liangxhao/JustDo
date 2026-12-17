import { join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local';

import { runtimeSettingsDefaults } from '../../shared/agents/runtime-settings.js';
import { workspaceSearch, workspaceSearchCommand } from './workspace-paths.js';

const windows = process.platform === 'win32';
export const workspaceCommandTool = windows ? 'pwsh' : 'bash';

// The official provider also scrubs credential-shaped environment names. App
// configuration belongs to the Host and is never supplied to its subprocesses.
export class HostSubprocess extends LocalSubprocess {
  override spawn(spec: Parameters<LocalSubprocess['spawn']>[0]) {
    const env = subprocessEnv(spec.env, undefined);
    const search = workspaceSearch.getStore();
    return super.spawn(search ? { ...spec, cwd: search.root, argv: workspaceSearchCommand(spec.argv, search.target), env }
      : { ...spec, env });
  }

  override spawnTerminal(spec: Parameters<LocalSubprocess['spawnTerminal']>[0]) {
    // The PTY seam accepts only strings and layers them over the ambient environment.
    return super.spawnTerminal({ ...spec, env: subprocessEnv(spec.env, '') });
  }
}

function subprocessEnv<T extends string | undefined>(input: Record<string, T> | undefined,
  replacement: T): Record<string, T> {
  const env = { ...input };
  for (const name of new Set([...Object.keys(process.env), ...Object.keys(env)])) {
    if (name.toUpperCase().startsWith('HARNESS_')) env[name] = replacement;
  }
  return env;
}

export async function mountWorkspaceShell(ctx: Context, cwd: string, sandbox: boolean,
  timeoutMs = runtimeSettingsDefaults.workspaceCommandTimeoutSeconds * 1000,
  maxOutputBytes = runtimeSettingsDefaults.workspaceCommandOutputBytes) {
  const limits = { cwd, timeoutMs, maxTimeoutMs: timeoutMs, maxOutputBytes, maxSpillBytes: 16 * 1024 };
  if (sandbox && !ctx.get('sandbox')) {
    const { default: Sandbox } = await import('@deepseek-ai/dsh-sandbox-local');
    await ctx.plugin(Sandbox);
  }
  if (!windows) {
    const { default: Bash } = sandbox ? await import('@deepseek-ai/dsh-bash-sandbox') : await import('@deepseek-ai/dsh-bash-local');
    return (await ctx.plugin(Bash, limits)).ctx.shell;
  }
  const pwshPath = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const config = { ...limits, pwshPath };
  if (sandbox) {
    const { default: PowerShell } = await import('@deepseek-ai/dsh-pwsh-sandbox');
    return (await ctx.plugin(PowerShell, config)).ctx.shell;
  }
  const { default: PowerShell } = await import('@deepseek-ai/dsh-pwsh-local');
  return (await ctx.plugin(PowerShell, config)).ctx.shell;
}
