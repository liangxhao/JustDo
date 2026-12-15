import { join } from 'node:path';

import type { Context } from '@deepseek-ai/cordis';
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local';

import { workspaceSearch, workspaceSearchCommand } from './workspace-paths.js';

const windows = process.platform === 'win32';
export const workspaceCommandTool = windows ? 'pwsh' : 'bash';

// The official provider also scrubs credential-shaped environment names. App
// configuration belongs to the Host and is never supplied to its subprocesses.
export class HostSubprocess extends LocalSubprocess {
  override spawn(spec: Parameters<LocalSubprocess['spawn']>[0]) {
    const env = { ...spec.env };
    for (const name of Object.keys(process.env)) {
      if (name.toUpperCase().startsWith('HARNESS_')) env[name] = undefined;
    }
    const search = workspaceSearch.getStore();
    return super.spawn(search ? { ...spec, cwd: search.root, argv: workspaceSearchCommand(spec.argv, search.target), env }
      : { ...spec, env });
  }
}

export async function mountWorkspaceShell(ctx: Context, cwd: string, sandbox: boolean) {
  const limits = { cwd, timeoutMs: 30_000, maxTimeoutMs: 30_000, maxOutputBytes: 16 * 1024, maxSpillBytes: 16 * 1024 };
  if (!windows) {
    const { default: Bash } = await import('@deepseek-ai/dsh-bash-local');
    await ctx.plugin(Bash, limits);
    return;
  }
  const pwshPath = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const config = { ...limits, pwshPath };
  if (sandbox) {
    const [{ default: Sandbox }, { default: PowerShell }] = await Promise.all([
      import('@deepseek-ai/dsh-sandbox-local'), import('@deepseek-ai/dsh-pwsh-sandbox'),
    ]);
    await ctx.plugin(Sandbox);
    await ctx.plugin(PowerShell, config);
  } else {
    const { default: PowerShell } = await import('@deepseek-ai/dsh-pwsh-local');
    await ctx.plugin(PowerShell, config);
  }
}
