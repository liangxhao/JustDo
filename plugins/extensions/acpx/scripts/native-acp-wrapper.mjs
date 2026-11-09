import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';

const leaseFlags = ['--openclaw-acpx-lease-id', '--openclaw-gateway-instance-id'];
const argv = process.argv.slice(2);
const leased = argv.at(-4) === leaseFlags[0] && argv.at(-2) === leaseFlags[1];
const [executable, ...args] = leased ? argv.slice(0, -4) : argv;

try {
  const env = JSON.parse(process.env.ACP_MANAGED_CHILD_ENV ?? 'null');
  if (!path.isAbsolute(executable ?? '') || args.some(arg => leaseFlags.includes(arg)) ||
      !env || Array.isArray(env) || typeof env !== 'object' ||
      Object.entries(env).some(([key, value]) => /[=\0]/u.test(key) ||
        typeof value !== 'string' || value.includes('\0'))) {
    throw new Error('Invalid managed launch');
  }
  const child = spawn(executable, args, {
    cwd: process.cwd(), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  const stop = () => child.kill();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  process.stdout.once('error', stop);
  process.stdin.once('error', stop);
  child.stdin.on('error', () => process.stdin.unpipe(child.stdin));
  // Native diagnostics can contain provider request data or environment values.
  child.stderr.resume();
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout, { end: false });
  try {
    const [code] = await closed;
    process.exitCode = code ?? 1;
  } finally {
    process.stdin.unpipe(child.stdin);
    process.stdin.pause();
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    process.stdout.removeListener('error', stop);
    process.stdin.removeListener('error', stop);
  }
} catch {
  process.stderr.write('Managed native ACP could not start.\n');
  process.exitCode = 1;
}
