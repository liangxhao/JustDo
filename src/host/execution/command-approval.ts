import { createHmac, randomBytes } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { ShellExecSpec, ShellExecutor } from '@deepseek-ai/dsh-shell';

const secret = randomBytes(32);
const sorted = (environment: Readonly<Record<string, string | undefined>> | undefined) =>
  Object.entries(environment ?? {}).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);

/** Only local foreground executors have a resolved plan before the provider runs. */
export async function commandFingerprint(shell: Pick<ShellExecutor, 'sandboxMode' | 'program'>,
  spec: ShellExecSpec, workspace: string, directory: string) {
  const program = shell.program;
  if (shell.sandboxMode !== undefined || !program || !isAbsolute(program.executable) ||
      spec.stdin !== undefined || spec.onExpiry !== 'kill') return;
  try {
    const executable = await realpath(program.executable);
    const info = await lstat(executable, { bigint: true });
    if (!info.isFile()) return;
    return createHmac('sha256', secret).update(JSON.stringify({
      workspace, directory, cwd: spec.workdir, dialect: program.dialect, program: program.executable,
      executable, identity: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String),
      command: spec.command, timeout: spec.timeoutMs, output: spec.stdoutMaxBytes, policy: spec.sandboxPolicy,
      env: sorted(spec.env), managed: sorted(spec.dshEnv), ambient: sorted(process.env),
    })).digest('hex');
  } catch { return; }
}
