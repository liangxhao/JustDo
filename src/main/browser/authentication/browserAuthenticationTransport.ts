import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import path from 'node:path';

import { app } from 'electron';

import { mainLog } from '../../core/logging/logger.js';
import {
  BROWSER_AUTHENTICATION_EXECUTABLE,
  BROWSER_AUTHENTICATION_LOCAL_ENDPOINT,
  BROWSER_AUTHENTICATION_LOCAL_PORT,
} from './browserAuthenticationConfig.js';
import { BrowserTransportOwner } from './browserTransportOwner.js';
import { installBrowserTransportRequestGuard } from './browserTransportRequests.js';

const LOOPBACK = '127.0.0.1';
const HOST_RULES = 'host-resolver-rules';
const CONNECT = 'connect';
const MAX_PENDING_CONNECTIONS = 32;
const HANDOFF_TIMEOUT_MS = 12_000;
const CHILD_START_TIMEOUT_MS = 5_000;

type RelayProcess = { child: ChildProcess; exited: Promise<void>; stop?: Promise<void> };

async function digest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function matchesApplication(executable: string): Promise<boolean> {
  try {
    const original = lstatSync(process.execPath);
    const alias = lstatSync(executable);
    if (!alias.isFile() || alias.size !== original.size) return false;
    const [left, right] = await Promise.all([digest(process.execPath), digest(executable)]);
    return left === right;
  } catch {
    return false;
  }
}

class BrowserAuthenticationTransport {
  private readonly owner = new BrowserTransportOwner();
  private readonly server: Server;
  private readonly pending = new Set<Socket>();
  private child?: RelayProcess;
  private starting?: Promise<RelayProcess | undefined>;
  private stopped?: Promise<void>;
  private retired = false;
  private mapped = false;
  private reportedFailure = false;

  constructor(private readonly executable: string, private readonly relayPath: string) {
    this.server = createServer({ pauseOnConnect: true, allowHalfOpen: true }, socket => {
      socket.on('error', () => {});
      if (this.retired || this.pending.size >= MAX_PENDING_CONNECTIONS) {
        socket.destroy();
        return;
      }
      this.pending.add(socket);
      socket.once('close', () => this.pending.delete(socket));
      const timer = setTimeout(() => socket.destroy(), HANDOFF_TIMEOUT_MS);
      socket.once('close', () => clearTimeout(timer));
      void this.forward(socket).catch(() => socket.destroy()).finally(() => clearTimeout(timer));
    });
  }

  /** The synchronous bootstrap reaches listen before Chromium starts the network service. */
  bind(): Promise<boolean> {
    return new Promise(resolve => {
      const failed = () => resolve(false);
      this.server.once('error', failed);
      this.server.listen(0, LOOPBACK, () => {
        this.server.removeListener('error', failed);
        this.server.on('error', () => this.reportFailure());
        const address = this.server.address();
        if (!address || typeof address === 'string' ||
            address.port === BROWSER_AUTHENTICATION_LOCAL_PORT || app.isReady()) {
          resolve(false);
          return;
        }
        let rollback: (() => void) | undefined;
        try {
          rollback = installBrowserTransportRequestGuard(address.port);
          const { hostname } = BROWSER_AUTHENTICATION_LOCAL_ENDPOINT;
          app.commandLine.appendSwitch(
            HOST_RULES,
            `MAP ${hostname}:${BROWSER_AUTHENTICATION_LOCAL_PORT} ${LOOPBACK}:${address.port}`,
          );
          this.mapped = true;
          this.server.unref();
          resolve(true);
        } catch {
          rollback?.();
          resolve(false);
        }
      });
    });
  }

  warmUp(): void {
    // First-use connections share the startup already in progress for each helper.
    void Promise.all([this.owner.prepare(), this.getRelay()]).then(([ownerReady, relay]) => {
      if (!ownerReady || !relay) this.reportFailure();
    }, () => this.reportFailure());
  }

  private reportFailure(): void {
    if (this.retired || this.reportedFailure) return;
    this.reportedFailure = true;
    mainLog.warn('BrowserAuthentication', 'Local authentication transport unavailable');
  }

  private async forward(socket: Socket): Promise<void> {
    if (!(await this.owner.authorize(socket)) || socket.destroyed || this.retired) {
      socket.destroy();
      return;
    }
    const relay = await this.getRelay();
    if (!relay || !relay.child.connected || this.retired || socket.destroyed) {
      socket.destroy();
      return;
    }
    await new Promise<void>(resolve => {
      relay.child.send(CONNECT, socket, error => {
        this.pending.delete(socket);
        if (error) socket.destroy();
        resolve();
      });
    });
  }

  private getRelay(): Promise<RelayProcess | undefined> {
    if (this.starting) return this.starting;
    if (this.child?.child.connected) return Promise.resolve(this.child);
    this.starting = this.start().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async start(): Promise<RelayProcess | undefined> {
    if (this.child) await this.stopChild(this.child);
    if (this.retired) return;
    if (!(await matchesApplication(this.executable))) {
      this.reportFailure();
      return;
    }
    if (this.retired) return;

    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^(?:ELECTRON_RUN_AS_NODE|NODE_OPTIONS|NODE_PATH)$/i.test(key)),
    );
    const child = spawn(this.executable, [this.relayPath, String(BROWSER_AUTHENTICATION_LOCAL_PORT)], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      cwd: path.dirname(this.executable),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    });
    let finishStartup!: (ready: boolean) => void;
    const started = new Promise<boolean>(resolve => { finishStartup = resolve; });
    const exited = new Promise<void>(resolve => {
      child.once('exit', () => resolve());
      child.once('close', () => resolve());
    });
    const relay: RelayProcess = { child, exited };
    this.child = relay;
    void exited.then(() => {
      finishStartup(false);
      if (this.child === relay) this.child = undefined;
    });
    child.once('message', value => finishStartup(value === 'ready'));
    child.once('disconnect', () => finishStartup(false));
    child.on('error', () => finishStartup(false));

    const timer = setTimeout(() => finishStartup(false), CHILD_START_TIMEOUT_MS);
    try {
      if (await started && child.connected && !this.retired) {
        this.reportedFailure = false;
        mainLog.info('BrowserAuthentication', 'Local authentication transport ready', { executable: path.basename(this.executable) });
        return relay;
      }
      this.reportFailure();
      await this.stopChild(relay);
    } finally {
      clearTimeout(timer);
    }
  }

  private stopChild(relay: RelayProcess): Promise<void> {
    relay.stop ??= (async () => {
      const { child, exited } = relay;
      if (child.connected) child.disconnect();
      const timer = setTimeout(() => child.kill(), 1_000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    })();
    return relay.stop;
  }

  stop(): Promise<void> {
    if (!this.stopped) {
      this.retired = true;
      for (const socket of this.pending) socket.destroy();
      // Chromium keeps the mapping until it exits. Never free the mapped port
      // while a late request could reach a different listener.
      if (!this.mapped) this.server.close();
      this.stopped = Promise.all([
        this.owner.stop(),
        this.child && this.stopChild(this.child),
        this.starting,
      ]).then(() => {});
    }
    return this.stopped;
  }
}

let transport: BrowserAuthenticationTransport | undefined;

function blockAuthenticationWithoutTransport(reason: string) {
  installBrowserTransportRequestGuard();
  mainLog.warn('BrowserAuthentication', 'Local authentication transport unavailable', { reason });
}

/** Call from the packaged desktop startup after the singleton lock and before app readiness. */
export async function prepareBrowserAuthenticationTransport(): Promise<void> {
  if (
    !BROWSER_AUTHENTICATION_EXECUTABLE || process.platform !== 'win32' ||
    !app.isPackaged || transport ||
    path.basename(process.execPath).toLowerCase() === BROWSER_AUTHENTICATION_EXECUTABLE
  ) return;
  if (app.isReady() || app.commandLine.hasSwitch(HOST_RULES) || app.commandLine.hasSwitch('host-rules')) {
    blockAuthenticationWithoutTransport('resolver-unavailable');
    return;
  }

  const executable = path.join(path.dirname(process.execPath), BROWSER_AUTHENTICATION_EXECUTABLE);
  const relayPath = path.join(process.resourcesPath, 'browser-transport', 'relay.cjs');
  let runtimeReady: boolean;
  try {
    const alias = lstatSync(executable);
    runtimeReady = alias.isFile() && alias.size === lstatSync(process.execPath).size && lstatSync(relayPath).isFile();
  } catch {
    runtimeReady = false;
  }
  if (!runtimeReady) {
    blockAuthenticationWithoutTransport('runtime-files');
    return;
  }
  const candidate = new BrowserAuthenticationTransport(executable, relayPath);
  if (await candidate.bind().catch(() => false)) {
    transport = candidate;
    // Also covers early exits before the full application cleanup is registered.
    process.once('exit', () => { void candidate.stop(); });
    candidate.warmUp();
  } else {
    blockAuthenticationWithoutTransport('relay-bind');
    await candidate.stop();
  }
}

export async function stopBrowserAuthenticationTransport(): Promise<void> {
  await transport?.stop();
}
