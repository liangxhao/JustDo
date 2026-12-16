import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';

import { app, type BrowserWindow } from 'electron';

import { TerminalChannel, type TerminalOutput, type TerminalSize, type TerminalTicket } from '../../../shared/app/terminal.js';
import { isAgentTerminalAction, type AgentTerminalAction, type AgentTerminalResult } from '../../../shared/app/agent-terminal.js';
import { pythonRuntime } from '../../core/runtime/python-runtime.js';

const windows = process.platform === 'win32';
const system = windows ? join(process.env.SystemRoot!, 'System32') : '';

type Listen = (channel: string, handler: (value: unknown, extra: unknown) => unknown) => void;

interface Shell extends TerminalTicket {
  child: ChildProcessWithoutNullStreams;
  folder: string;
  output: string;
  failed: boolean;
  drained?: boolean;
  pending?: (batch: TerminalOutput) => void;
}

const disconnected: TerminalOutput = { text: '', exited: true, code: null };

function environment() {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['PATH', 'PATHEXT', 'SystemRoot', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

function release(child: ChildProcessWithoutNullStreams) {
  const pid = child.pid;
  if (pid && child.exitCode === null && child.signalCode === null) {
    if (windows) {
      // Close the shell tree before the parent can exit and orphan its foreground command.
      spawnSync(join(system, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], {
        env: environment(), stdio: 'ignore', windowsHide: true, timeout: 2000,
      });
    } else {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* The process group may have exited. */ }
    }
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  child.stdin.destroy();
  child.stdout.destroy();
  child.stderr.destroy();
}

export function connectTerminal(win: BrowserWindow, listen: Listen, workspace: () => string | undefined,
  agentTerminal: (sessionId: string, action: AgentTerminalAction) => Promise<AgentTerminalResult>) {
  let session = '';
  let active: Shell | undefined;
  let agentAttachment: (TerminalTicket & { attachment: string }) | undefined;

  function detachAgent() {
    const ticket = agentAttachment;
    agentAttachment = undefined;
    if (ticket) void agentTerminal(ticket.sessionId, { type: 'detach', id: ticket.id, attachment: ticket.attachment }).catch(() => {});
  }

  function close() {
    const shell = active;
    active = undefined;
    if (!shell) return;
    const pending = shell.pending;
    shell.pending = undefined;
    pending?.(disconnected);
    release(shell.child);
  }

  function flush(shell: Shell) {
    const { child, output, pending } = shell;
    const exited = shell.failed || !!shell.drained;
    if (active !== shell || !pending || (!output && !exited)) return;
    shell.pending = undefined;
    shell.output = '';
    if (exited) close();
    else child.stdout.resume();
    pending({ text: output, exited, code: shell.failed ? null : child.exitCode });
  }

  function owned(value: unknown) {
    const ticket = value as Partial<TerminalTicket> | null;
    return active && ticket?.sessionId === session && active.sessionId === session && ticket.id === active.id
      ? active : undefined;
  }

  listen(TerminalChannel.Start, sessionId => {
    const folder = workspace();
    if (active || !session || sessionId !== session || !folder) return null;
    try {
      if (realpathSync.native(folder) !== folder) return null;
    } catch { return null; }
    const node = app.isPackaged ? join(process.resourcesPath, 'node/node.exe') : process.env.HARNESS_NODE;
    if (!node) return null;
    const env = environment();
    const python = pythonRuntime(app.isPackaged, env);
    if (python) Object.assign(env, python.shellEnv);
    const child = spawn(node, [join(__dirname, 'terminal.cjs')], {
      cwd: folder, env, shell: false, windowsHide: true, detached: !windows, stdio: 'pipe',
    });
    const id = randomUUID();
    const shell: Shell = { child, folder, sessionId: session, id, output: '', failed: false };
    active = shell;
    const failed = () => {
      shell.failed = true;
      flush(shell);
    };
    child.on('error', failed);
    // The exit event may precede the last buffered bytes from a paused output pipe.
    child.once('close', () => {
      shell.drained = true;
      flush(shell);
    });
    child.stdin.on('error', failed);
    child.stderr.on('error', failed).resume();
    child.stdout.on('error', failed).setEncoding('utf8').on('data', (text: string) => {
      shell.output += text;
      // A slow renderer backpressures the helper and, in turn, the native PTY.
      if (shell.output.length >= 65536) child.stdout.pause();
      flush(shell);
    });
    return { sessionId: session, id, shell: windows ? 'Windows PowerShell' : '/bin/sh' };
  });

  listen(TerminalChannel.Read, (ticket) => {
    const shell = owned(ticket);
    if (!shell) return disconnected;
    if (shell.pending) throw new Error('Terminal read already pending');
    return new Promise<TerminalOutput>(resolve => {
      shell.pending = resolve;
      flush(shell);
    });
  });

  function send(ticket: unknown, input: string | TerminalSize) {
    const shell = owned(ticket);
    if (!shell || shell.failed || shell.folder !== workspace() || !shell.child.stdin.writable ||
        shell.child.stdin.writableNeedDrain) {
      return false;
    }
    return new Promise<boolean>(resolve => {
      shell.child.stdin.write(JSON.stringify(input) + '\n', 'utf8', error => resolve(!error));
    });
  }

  listen(TerminalChannel.Write, (ticket, data) =>
    typeof data === 'string' && data.length <= 1024 * 1024 && send(ticket, data));
  listen(TerminalChannel.Resize, (ticket, value) => {
    const { cols, rows } = (value ?? {}) as TerminalSize;
    if (![cols, rows].every(n => Number.isSafeInteger(n) && n > 0 && n <= 1000)) return false;
    return send(ticket, { cols, rows });
  });

  listen(TerminalChannel.Close, ticket => { if (owned(ticket)) close(); });
  listen(TerminalChannel.Agent, async (action, sessionId) => {
    if (!session || session !== sessionId || !isAgentTerminalAction(action)) throw new Error('Invalid Agent terminal request');
    if (action.type !== 'attach') {
      if (action.id === agentAttachment?.id &&
          (action.type === 'close' || (action.type === 'detach' && action.attachment === agentAttachment.attachment))) {
        agentAttachment = undefined;
      }
      return agentTerminal(session, action);
    }
    detachAgent();
    const ticket = { sessionId: session, id: action.id, attachment: action.attachment };
    agentAttachment = ticket;
    try {
      const result = await agentTerminal(ticket.sessionId, action);
      if (agentAttachment !== ticket) return { type: 'closed' };
      if (result.type !== 'accepted') agentAttachment = undefined;
      return result;
    } catch (error) {
      if (agentAttachment === ticket) detachAgent();
      throw error;
    }
  });
  function closeRenderer() { detachAgent(); close(); }
  win.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) closeRenderer();
  });
  win.webContents.on('render-process-gone', closeRenderer);
  win.once('closed', closeRenderer);

  return {
    sync(sessionId: string) {
      if (session !== sessionId) detachAgent();
      session = sessionId;
      if (active && (active.sessionId !== session || active.folder !== workspace())) close();
    },
    close() { closeRenderer(); session = ''; },
  };
}
