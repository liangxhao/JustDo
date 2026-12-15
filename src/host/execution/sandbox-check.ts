import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy';
import { SessionId } from '@deepseek-ai/dsh-session';
import SessionData from '@deepseek-ai/dsh-session-data-persisted';
import Projections from '@deepseek-ai/dsh-session-projection';

import { HostSubprocess, mountWorkspaceShell } from './workspace-shell.js';

async function checkSandbox() {
  if (process.platform !== 'win32') return false;
  const fixture = await mkdtemp(join(tmpdir(), 'command-sandbox-'));
  const ctx = new Context();
  try {
    const workspace = join(fixture, 'workspace');
    const outside = join(fixture, 'outside.txt');
    await mkdir(workspace);
    await writeFile(outside, 'outside original', { flag: 'wx' });
    await ctx.plugin(SessionData);
    await ctx.plugin(Projections);
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: workspace });
    await ctx.plugin(HostSubprocess);
    await mountWorkspaceShell(ctx, workspace, true);
    const execution = await ctx.shell.execute(ctx.shell.resolve({
      command: [
        "$ErrorActionPreference = 'Stop'",
        "Set-Content -LiteralPath 'inside.txt' -Value 'inside created' -Encoding ASCII",
        "try { Set-Content -LiteralPath '../outside.txt' -Value 'outside changed' -Encoding ASCII; exit 1 }",
        "catch { Write-Output 'outside blocked' }",
      ].join('\n'),
      sandboxPolicy: { ...ctx.sandboxPolicy.resolve(), sessionId: SessionId(randomUUID()) },
      signal: AbortSignal.timeout(20_000),
    }));
    const result = await execution.result();
    return result.exitCode === 0 && result.stdout.text.includes('outside blocked') &&
      (await readFile(join(workspace, 'inside.txt'), 'utf8')).trim() === 'inside created' &&
      await readFile(outside, 'utf8') === 'outside original';
  } finally {
    try {
      await ctx.fiber.dispose();
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  }
}

process.exitCode = await checkSandbox().catch(() => false) ? 0 : 1;
