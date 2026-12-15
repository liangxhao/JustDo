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
const RELAY_STOP_TIMEOUT_MS = 3_000;

interface OwnedRelay {
  child: ChildProcess;
  exited: Promise<void>;
  port: number;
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
      await Promise.race([
        this.pending.catch((): void => {}),
        delay(RELAY_STOP_TIMEOUT_MS, undefined, { ref: false }),
      ]);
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
    if (this.owned && this.owned.port !== port) await this.stopOwned();
    signal.throwIfAborted();
    if (this.owned) return;
    const child = spawn(requireOpenClawCliExecutable(cli.env), [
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
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const exited = new Promise<void>(resolve => {
      child.once('error', () => resolve());
      child.once('exit', () => resolve());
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
    this.owned = undefined;
    if (instance.child.exitCode === null && instance.child.signalCode === null) instance.child.kill();
    await Promise.race([instance.exited, delay(RELAY_STOP_TIMEOUT_MS, undefined, { ref: false })]);
  }
}
