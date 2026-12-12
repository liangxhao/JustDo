import { isUtf8 } from 'node:buffer';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { HarnessError } from '@deepseek-ai/dsh-llm';

const WINDOWS = process.platform === 'win32';
const SYSTEM = WINDOWS ? join(process.env.SystemRoot!, 'System32') : '';
const SHELL = WINDOWS ? join(SYSTEM, 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/sh';
const SWITCHES = WINDOWS ? ['-NoProfile', '-NonInteractive', '-Command'] : ['-c'];
const TIMEOUT = 30_000;
const OUTPUT_LIMIT = 16 * 1024;
export const interpreter = WINDOWS ? 'Windows PowerShell' : '/bin/sh';

function decode(bytes: Buffer) {
  // Windows PowerShell 5.1 can use the Simplified Chinese OEM code page
  // for redirected pipes. Leave an explicit UTF-8 stream unchanged.
  if (WINDOWS && !isUtf8(bytes) && Intl.DateTimeFormat().resolvedOptions().locale === 'zh-CN') {
    return new TextDecoder('gb18030').decode(bytes);
  }
  return bytes.toString('utf8');
}

// Never pass the Host's model credentials, DSH profile or Node startup flags.
function environment() {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['PATH', 'PATHEXT', 'SystemRoot', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

export function executeCommand(cwd: string, command: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const env = environment();
    const child = spawn(SHELL, [...SWITCHES, command], {
      cwd, env, shell: false, windowsHide: true, detached: !WINDOWS, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let failure: HarnessError | undefined;

    function stop(error: HarnessError) {
      if (failure) return;
      failure = error;
      const pid = child.pid;
      if (pid && child.exitCode === null && child.signalCode === null) {
        if (WINDOWS) {
          spawnSync(join(SYSTEM, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], {
            env, windowsHide: true, timeout: 2000, stdio: 'ignore',
          });
        } else {
          try { process.kill(-pid, 'SIGKILL'); } catch { /* The process group may have exited. */ }
        }
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      // A detached descendant may keep a pipe open after the interpreter exits.
      child.stdout.destroy();
      child.stderr.destroy();
    }

    function collect(chunk: Buffer) {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > OUTPUT_LIMIT) {
        stop(new HarnessError('Command exceeded the 16 KiB output limit. Do not retry.', 'COMMAND_OUTPUT_LIMIT'));
      } else chunks.push(chunk);
    }

    const abort = () => stop(new HarnessError('Command stopped. Do not retry.', 'ABORTED'));
    const timer = setTimeout(() => {
      stop(new HarnessError('Command exceeded 30 seconds. Do not retry.', 'COMMAND_TIMEOUT'));
    }, TIMEOUT);
    signal.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', () => {
      failure ??= new HarnessError('Unable to launch command. Do not retry.', 'COMMAND_START_FAILED');
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (failure) return reject(failure);
      const text = decode(Buffer.concat(chunks));
      if (code !== 0) {
        reject(new HarnessError('Command failed (exit ' + code + '). Do not retry.\n' + text, 'COMMAND_EXIT'));
      } else resolve('Exit 0\n' + text);
    });
  });
}
