import { type ChildProcess, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

import JSON5 from 'json5';

import { isRecord } from '../openclaw/config/configShape';
import { requireOpenClawCliExecutable } from '../openclaw/runtime/launch/cliNodeRuntime';
import type { OpenClawCliEnvironment } from '../openclaw/runtime/openclawEngineManager';
import {
  buildChromeRelayEnvironment,
  chromeRelayRuntimeDirectory,
  readChromeExtensionPairing,
} from './chromeExtensionPairing';

type RelayPairing = Awaited<ReturnType<typeof readChromeExtensionPairing>>;

const RELAY_START_TIMEOUT_MS = 8_000;
const RELAY_STOP_GRACE_MS = 2_000;
const RELAY_STOP_TIMEOUT_MS = 3_000;

// Bind only the Main-owned launch to its IPC lifetime. The bundled relay still
// manages its own listener, native idle exit and installation supersession.
const relayParentLifetime = `data:text/javascript,${encodeURIComponent(`
  if (process.send) {
    if (!process.connected) process.exit(0);
    process.once('disconnect', () => {
      if (process.listenerCount('SIGTERM') === 0) process.exit(0);
      setTimeout(() => process.exit(1), ${RELAY_STOP_GRACE_MS}).unref();
      process.emit('SIGTERM', 'SIGTERM');
    });
    process.channel?.unref();
  }
`)}`;

interface OwnedRelay {
  child: ChildProcess;
  exited: Promise<void>;
  port: number;
  stopping?: Promise<void>;
}

const portUrl = (value: unknown): string | undefined => {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  return url && ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) ? url.origin : undefined;
};

function projectPairingBrowserConfig(browser: Record<string, unknown>) {
  const profiles = isRecord(browser.profiles) ? browser.profiles : {};
  return {
    cdpUrl: portUrl(browser.cdpUrl),
    profiles: Object.fromEntries(Object.entries(profiles).filter((entry): entry is [string, Record<string, unknown>] =>
      isRecord(entry[1]),
    ).map(([name, profile]) => [name, {
      driver: profile.driver,
      cdpPort: profile.cdpPort,
      cdpUrl: portUrl(profile.cdpUrl),
    }])),
  };
}

/** Owns the local Chrome relay process independently of Gateway plugin activation. */
export class ChromeExtensionRelay {
  private readonly lifetime = new AbortController();
  private pending: Promise<RelayPairing> | undefined;
  private owned: OwnedRelay | undefined;

  constructor(private readonly buildCliEnvironment: () => Promise<OpenClawCliEnvironment>) {}

  pair(): Promise<RelayPairing> {
    const signal = this.lifetime.signal;
    if (signal.aborted) return Promise.reject(signal.reason);
    this.pending ??= this.prepare(signal).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  async dispose(): Promise<void> {
    this.lifetime.abort();
    await this.stopOwned();
    if (this.pending) {
      const wait = new AbortController();
      try {
        await Promise.race([
          this.pending.catch((): void => {}),
          delay(RELAY_STOP_TIMEOUT_MS, undefined, { ref: false, signal: wait.signal }),
        ]);
      } finally {
        wait.abort();
      }
    }
  }

  private async prepare(signal: AbortSignal): Promise<RelayPairing> {
    const cli = await this.buildCliEnvironment();
    signal.throwIfAborted();
    const configPath = cli.env.OPENCLAW_CONFIG_PATH;
    const stateDir = cli.env.OPENCLAW_STATE_DIR;
    if (!configPath || !stateDir) throw new Error('The local Chrome extension relay configuration is unavailable.');
    const source: unknown = JSON5.parse(await readFile(configPath, 'utf8'));
    signal.throwIfAborted();
    const browser = isRecord(source) && isRecord(source.browser) ? source.browser : {};
    if (browser.enabled === false) throw new Error('The local Chrome extension relay is disabled.');

    const pairing = await readChromeExtensionPairing(cli, projectPairingBrowserConfig(browser), signal);
    signal.throwIfAborted();
    await this.ensureRelay(cli, pairing.relayPort, signal);
    return pairing;
  }

  private async ensureRelay(cli: OpenClawCliEnvironment, port: number, signal: AbortSignal): Promise<void> {
    if (this.owned && (this.owned.stopping || this.owned.port !== port)) await this.stopOwned();
    signal.throwIfAborted();
    if (this.owned) return;
    const child = spawn(requireOpenClawCliExecutable(cli.env), [
      '--import', relayParentLifetime,
      path.join(chromeRelayRuntimeDirectory(cli.runtimeRoot), 'relay-daemon-entry.js'),
      '--port', String(port),
    ], {
      cwd: cli.runtimeRoot,
      env: {
        ...buildChromeRelayEnvironment(cli),
        OPENCLAW_LOG_LEVEL: 'info',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
      },
      stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
      windowsHide: true,
    });
    // A failed signal can emit 'error' against an existing child. The child
    // still belongs to Main until exit or a failed spawn's close.
    child.on('error', () => {});
    const exited = new Promise<void>(resolve => {
      child.once('exit', () => resolve());
      child.once('close', () => resolve());
    });
    const instance = { child, exited, port };
    this.owned = instance;
    void exited.then(() => {
      if (this.owned === instance) this.owned = undefined;
    });
    const output = createInterface({ input: child.stdout });
    const listening = new Promise<boolean>(resolve => {
      // The pinned relay emits this only after it successfully owns the socket.
      const marker = `standalone extension relay listening on 127.0.0.1:${port}`;
      output.on('line', line => {
        if (line.includes(marker)) resolve(true);
      });
      output.once('close', () => resolve(false));
    });
    const wait = new AbortController();
    try {
      const ready = await Promise.race([
        listening,
        exited.then(() => false),
        delay(RELAY_START_TIMEOUT_MS, false, { signal: AbortSignal.any([signal, wait.signal]) }),
      ]);
      if (ready && this.owned === instance && child.exitCode === null && child.signalCode === null) return;
      throw new Error('The local Chrome extension relay could not start.');
    } catch (error) {
      await this.stopOwned();
      signal.throwIfAborted();
      throw error;
    } finally {
      wait.abort();
      output.close();
      child.stdout.resume();
    }
  }

  private async stopOwned(): Promise<void> {
    const instance = this.owned;
    if (!instance) return;
    instance.stopping ??= this.retireRelay(instance);
    await instance.stopping;
  }

  private async retireRelay({ child, exited }: OwnedRelay): Promise<void> {
    if (child.connected) {
      try { child.disconnect(); }
      catch { /* The fallback still waits for the owned child to exit. */ }
    }
    const force = setTimeout(() => {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      try { child.kill('SIGKILL'); }
      catch { /* A failed request does not retire the child. */ }
    }, RELAY_STOP_GRACE_MS);
    force.unref();
    const wait = new AbortController();
    try {
      const retired = await Promise.race([
        exited.then(() => true),
        delay(RELAY_STOP_TIMEOUT_MS, false, { ref: false, signal: wait.signal }),
      ]);
      if (!retired) throw new Error('The local Chrome extension relay has not exited.');
    } finally {
      clearTimeout(force);
      wait.abort();
    }
  }
}
