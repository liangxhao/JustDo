import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';

import { executeCommand } from '../../../plugins/extensions/workspace/command.js';
import { commandSandbox } from './command-sandbox.js';

async function checkSandbox() {
  if (process.platform !== 'win32') return false;
  const fixture = await mkdtemp(join(tmpdir(), 'command-sandbox-'));
  const ctx = new Context();
  try {
    const workspace = join(fixture, 'workspace');
    const outside = join(fixture, 'outside.txt');
    await mkdir(workspace);
    await writeFile(outside, 'outside original', { flag: 'wx' });
    const sandbox = commandSandbox(ctx);
    const sessionId = SessionId(randomUUID());
    const result = await executeCommand(workspace, [
      "$ErrorActionPreference = 'Stop'",
      "Set-Content -LiteralPath 'inside.txt' -Value 'inside created' -Encoding ASCII",
      "try { Set-Content -LiteralPath '../outside.txt' -Value 'outside changed' -Encoding ASCII; exit 1 }",
      "catch { Write-Output 'outside blocked' }",
    ].join('\n'), AbortSignal.timeout(20_000), (argv, signal) => sandbox(argv, workspace, signal, sessionId));
    return result.includes('outside blocked') && (await readFile(join(workspace, 'inside.txt'), 'utf8')).trim() === 'inside created' &&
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
