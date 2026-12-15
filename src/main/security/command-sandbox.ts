import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { CommandMode, type CommandSandboxSettings, isCommandMode, SandboxStatus } from '../../shared/security/command-sandbox.js';
import { writeDocument } from '../storage/replace-file.js';

export async function loadCommandSandbox(root: string, node: string | undefined, script: string) {
  const file = resolve(root, 'sandbox.json');
  let mode: CommandMode = CommandMode.Local;
  try {
    const settings = JSON.parse(await readFile(file, 'utf8'));
    mode = isCommandMode(settings?.mode) ? settings.mode : CommandMode.Sandbox;
  } catch (error) {
    // Treat an unreadable setting as restricted until the user explicitly changes it.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') mode = CommandMode.Sandbox;
  }

  let status: SandboxStatus | undefined;
  let pending: Promise<SandboxStatus> | undefined;
  async function inspect(refresh = false): Promise<CommandSandboxSettings> {
    if (refresh) status = undefined;
    if (status === undefined) {
      pending ??= probe(node, script).then(result => {
        status = result;
        pending = undefined;
        return result;
      });
      await pending;
    }
    return { mode, status: status ?? SandboxStatus.Unavailable };
  }

  return {
    get mode() { return mode; },
    inspect,
    async select(next: CommandMode) {
      if (next === mode) return false;
      if (next === CommandMode.Sandbox && (await inspect()).status !== SandboxStatus.Ready) {
        throw new Error('Command sandbox unavailable');
      }
      await writeDocument(file, JSON.stringify({ mode: next }));
      mode = next;
      return true;
    },
  };
}

function probe(node: string | undefined, script: string): Promise<SandboxStatus> {
  if (process.platform !== 'win32') return Promise.resolve(SandboxStatus.Unsupported);
  if (!node) return Promise.resolve(SandboxStatus.Unavailable);
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'SystemDrive', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return new Promise(resolve => {
    execFile(node, [script], { cwd: dirname(script), env, timeout: 40_000, windowsHide: true, maxBuffer: 64 * 1024 },
      error => resolve(error ? SandboxStatus.Unavailable : SandboxStatus.Ready));
  });
}
