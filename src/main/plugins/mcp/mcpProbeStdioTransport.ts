import { type ChildProcess, spawn } from 'node:child_process';

import { getDefaultEnvironment, type StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

import { SHUTDOWN_BUDGET_MS } from '../../../shared/app/shutdownPolicy';
import { t } from '../../core/i18n';
import { getElectronNodeRuntimePath } from '../../openclaw/runtime/launch/electronNodeRuntime';

const HELPER_STOP_TIMEOUT_MS = 12_000;
const HelperMessage = { Booted: 'booted', Ready: 'ready', Retired: 'retired' } as const;

// Keep the SDK's launch resolution and command-line semantics inside the Job
// when the target is not already an explicit Windows executable.
const MCP_PROBE_COMMAND_SHIM = String.raw`
import { createReadStream } from 'node:fs';
const chunks = [];
for await (const chunk of createReadStream(null, { fd: 3 })) chunks.push(chunk);
const { argv, crossSpawnUrl, comspec, env } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const { default: crossSpawn } = await import(crossSpawnUrl);
if (comspec) process.env.ComSpec = comspec;
else delete process.env.ComSpec;
const child = crossSpawn(argv[0], argv.slice(1), { env, stdio: 'inherit', windowsHide: true });
child.once('error', () => { process.exitCode = 1; });
child.once('close', code => { process.exitCode = code ?? 1; });
`;

// Run the native supervisor under bundled Node. Its Windows Job launcher uses
// process.execPath and must never relaunch Electron with the server's environment.
const MCP_PROBE_STDIO_HELPER = String.raw`
import path from 'node:path';
import { Writable } from 'node:stream';
import { STDIO_DEFAULT_MAX_BUFFER_SIZE } from '@modelcontextprotocol/client';
import { closeOwnedStdioProcess, createBoundedLineFramer, createOwnedStdioProcess, OwnedStdioCleanupError }
  from './dist/plugin-sdk/process-runtime.js';

const lifetime = new AbortController();
process.once('disconnect', () => lifetime.abort());
process.stdout.on('error', () => lifetime.abort());
const disconnected = new Promise(resolve => lifetime.signal.addEventListener('abort', resolve, { once: true }));
if (!process.connected) lifetime.abort();
const publish = message => new Promise(resolve => {
  if (!process.connected) { resolve(); return; }
  try { process.send(message, () => resolve()); }
  catch { resolve(); }
});
const write = (stream, data) => new Promise((resolve, reject) => {
  stream.write(data, error => error ? reject(error) : resolve());
});
const resolveLaunch = launch => {
  const command = launch.argv[0];
  if (path.isAbsolute(command) && /\.(?:exe|com)$/i.test(command)) {
    return { argv: launch.argv, env: launch.env };
  }
  const crossSpawnUrl = import.meta.resolve('cross-spawn');
  return {
    argv: [process.execPath, '--input-type=module', '-e', ${JSON.stringify(MCP_PROBE_COMMAND_SHIM)}],
    // The target's Node options belong to the MCP command, even if it is another Node process.
    env: process.env,
    secretInput: {
      fd: 3,
      createData: () => Buffer.from(JSON.stringify({
        argv: launch.argv, crossSpawnUrl, comspec: launch.comspec, env: launch.env ?? { ...process.env },
      })),
    },
  };
};

const launchRequest = new Promise(resolve => process.once('message', resolve));
void publish('${HelperMessage.Booted}');
const launch = await Promise.race([launchRequest, disconnected]);
let owner;
let retirementConfirmed = true;
try {
  if (launch) {
    // Drive-rooted paths need the caller's current drive during native resolution.
    process.chdir(launch.cwd);
    owner = await createOwnedStdioProcess({
      ...resolveLaunch(launch), cwd: launch.cwd, exactEnv: true,
      abortSignal: lifetime.signal, stdoutConsumption: 'awaited',
      stderrDestination: new Writable({ write(_chunk, _encoding, done) { done(); } }),
    });
    const frames = createBoundedLineFramer(STDIO_DEFAULT_MAX_BUFFER_SIZE, 'MCP stdio frame exceeds the size limit');
    const newline = Buffer.from([10]);
    const output = owner.consumeStdout(async text => {
      for (const line of frames.push(Buffer.from(text))) {
        await write(process.stdout, Buffer.concat([line, newline]));
      }
    });
    void publish('${HelperMessage.Ready}');
    const input = async () => {
      for await (const chunk of process.stdin) await write(owner.stdin, chunk);
    };
    await Promise.race([input(), output, disconnected]);
  }
} catch (error) {
  if (error instanceof OwnedStdioCleanupError) retirementConfirmed = false;
  process.exitCode = 1;
} finally {
  process.stdin.destroy();
  if (owner) {
    const extinction = owner.waitForExtinction();
    try {
      await closeOwnedStdioProcess(owner, { force: lifetime.signal.aborted || process.exitCode === 1 });
      retirementConfirmed = (await extinction)?.status === 'confirmed';
    } catch {
      retirementConfirmed = false;
    }
  }
  if (retirementConfirmed) await publish('${HelperMessage.Retired}');
  if (process.connected) process.disconnect();
}
`;

function disconnectChild(child: ChildProcess): void {
  if (!child.connected) return;
  try { child.disconnect(); } catch { /* The child may have already closed the IPC channel. */ }
}

/** One Windows manual MCP connection, with the server process tree owned by bundled Node. */
export class WindowsMcpProbeStdioTransport implements Transport {
  onclose?: Transport['onclose'];
  onerror?: Transport['onerror'];
  onmessage?: Transport['onmessage'];
  private readonly buffer = new ReadBuffer();
  private launch?: { child: ChildProcess; exited: Promise<void> };
  private launchSent = false;
  private closing?: Promise<void>;
  private retired = false;

  constructor(
    private readonly runtimeRoot: string,
    private readonly server: StdioServerParameters,
  ) {}

  start(): Promise<void> {
    if (this.launch || this.closing) throw new Error('MCP stdio connection has already started or closed');
    const child = spawn(getElectronNodeRuntimePath(), ['--input-type=module', '-e', MCP_PROBE_STDIO_HELPER], {
      cwd: this.runtimeRoot,
      env: getDefaultEnvironment(),
      stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
      windowsHide: true,
    });
    const exited = new Promise<void>(resolve => {
      child.once('close', () => {
        this.buffer.clear();
        resolve();
        this.onclose?.();
      });
    });
    this.launch = { child, exited };
    child.stdout?.on('data', (chunk: Buffer) => {
      this.buffer.append(chunk);
      for (;;) {
        try {
          const message = this.buffer.readMessage();
          if (message === null) break;
          this.onmessage?.(message);
        } catch {
          this.onerror?.(new Error(t('mcpProbeStdioInvalidMessage')));
        }
      }
    });
    child.stdin?.on('error', () => this.onerror?.(new Error(t('mcpProbeStdioClosed'))));
    child.stdout?.on('error', () => this.onerror?.(new Error(t('mcpProbeStdioClosed'))));

    return new Promise<void>((resolve, reject) => {
      const fails = () => reject(new Error(t('mcpProbeStdioStartFailed')));
      child.on('message', message => {
        if (message === HelperMessage.Booted && !this.launchSent) {
          if (this.closing) {
            disconnectChild(child);
            return;
          }
          if (!child.connected) {
            fails();
            return;
          }
          this.launchSent = true;
          try {
            child.send({
              argv: [this.server.command, ...(this.server.args ?? [])],
              cwd: this.server.cwd ?? process.cwd(),
              env: this.server.env,
              comspec: process.env.comspec,
            }, error => {
              if (error) {
                fails();
                disconnectChild(child);
              }
            });
          } catch {
            fails();
            disconnectChild(child);
          }
        }
        if (message === HelperMessage.Ready) resolve();
        if (message === HelperMessage.Retired) this.retired = true;
      });
      child.once('error', fails);
      child.once('close', fails);
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const input = this.launch?.child.stdin;
    if (!input || this.closing || input.destroyed) return Promise.reject(new Error(t('mcpProbeStdioClosed')));
    return new Promise<void>((resolve, reject) => {
      input.write(serializeMessage(message), error => error ? reject(error) : resolve());
    });
  }

  close(): Promise<void> {
    return this.closing ??= this.retire();
  }

  private async retire(): Promise<void> {
    if (!this.launch) return;
    const { child, exited } = this.launch;
    if (this.launchSent) child.stdin?.end();
    else disconnectChild(child);
    let force: NodeJS.Timeout | undefined;
    let observation: NodeJS.Timeout | undefined;
    const stopDeadline = new Promise<never>((_resolve, reject) => {
      force = setTimeout(() => {
        disconnectChild(child);
        try { child.kill(); } catch { /* Require actual exit or report unconfirmed retirement. */ }
        observation = setTimeout(() => reject(new Error(t('mcpProbeStdioRetirementUnconfirmed'))),
          SHUTDOWN_BUDGET_MS.forceExitObservation).unref();
      }, HELPER_STOP_TIMEOUT_MS).unref();
    });
    try {
      await Promise.race([exited, stopDeadline]);
      if (this.launchSent && !this.retired) throw new Error(t('mcpProbeStdioRetirementUnconfirmed'));
    } finally {
      clearTimeout(force);
      clearTimeout(observation);
    }
  }
}
