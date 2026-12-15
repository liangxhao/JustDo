import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { spawn } from 'node-pty';

import type { TerminalSize } from '../../../shared/app/terminal.js';

// Run native code under the bundled Node, outside Electron. Main supplies a
// trusted initial directory and a minimal environment with no model credentials.
const windows = process.platform === 'win32';
const file = windows ? join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe') : '/bin/sh';
const args = windows ? ['-NoLogo', '-NoProfile', '-NoExit', '-Command',
  'if (Get-Module PSReadLine) { Set-PSReadLineOption -HistorySaveStyle SaveNothing }'] : ['-i'];
const pty = spawn(file, args, {
  name: 'xterm-256color', cwd: process.cwd(), env: { ...process.env, TERM: 'xterm-256color' },
  useConptyDll: windows,
});

const input = createInterface({ input: process.stdin, terminal: false });
input.on('line', line => {
  const value: string | TerminalSize = JSON.parse(line);
  if (typeof value === 'string') pty.write(value);
  else pty.resize(value.cols, value.rows);
});
input.on('close', () => pty.kill());
process.on('SIGTERM', () => pty.kill());
pty.onData(data => {
  if (!process.stdout.write(data)) pty.pause();
});
process.stdout.on('drain', () => pty.resume());
pty.onExit(({ exitCode }) => {
  // Flush the last screen before dropping node-pty's worker and IPC handles.
  process.stdout.end(() => process.exit(exitCode));
});
