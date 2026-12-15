import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { requireOpenClawCliExecutable } from '../openclaw/runtime/launch/cliNodeRuntime';
import type { OpenClawCliEnvironment } from '../openclaw/runtime/openclawEngineManager';

const execFileAsync = promisify(execFile);

export const chromeRelayRuntimeDirectory = (runtimeRoot: string): string =>
  path.join(runtimeRoot, 'dist', 'chrome', 'relay');

export const buildChromeRelayEnvironment = (
  cli: OpenClawCliEnvironment,
): NodeJS.ProcessEnv => ({
  ...cli.env,
  ELECTRON_RUN_AS_NODE: '1',
});

export async function readChromeExtensionPairing(
  cli: OpenClawCliEnvironment,
  browser: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ pairingString: string; relayPort: number }> {
  const invalid = () => new Error('OpenClaw returned an invalid Chrome extension pairing result.');
  let raw: string;
  try {
    const pairing = execFileAsync(
      requireOpenClawCliExecutable(cli.env),
      [path.join(chromeRelayRuntimeDirectory(cli.runtimeRoot), 'pair.mjs')],
      {
        cwd: cli.runtimeRoot,
        env: buildChromeRelayEnvironment(cli),
        timeout: 15_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        signal,
      },
    );
    // The child can exit before it reads the request. execFile reports that outcome.
    pairing.child.stdin?.on('error', () => {}).end(JSON.stringify({
      gateway: { mode: 'local', bind: 'loopback', port: cli.port },
      browser,
    }));
    raw = (await pairing).stdout;
  } catch {
    // Child-process errors may include the pairing secret in stdout.
    signal?.throwIfAborted();
    throw new Error('Chrome extension pairing is unavailable.');
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const { pairingString, relayPort } = value as {
    pairingString?: unknown;
    relayPort?: unknown;
  };
  if (
    typeof pairingString !== 'string' ||
    !Number.isInteger(relayPort) ||
    (relayPort as number) < 1 ||
    (relayPort as number) > 65_535
  )
    throw invalid();
  const fragmentAt = pairingString.lastIndexOf('#');
  let relayUrl: URL;
  try {
    relayUrl = new URL(pairingString.slice(0, fragmentAt));
  } catch {
    throw invalid();
  }
  if (
    fragmentAt <= 0 ||
    !/^[0-9a-f]{64}$/.test(pairingString.slice(fragmentAt + 1)) ||
    relayUrl.protocol !== 'ws:' ||
    relayUrl.hostname !== '127.0.0.1' ||
    relayUrl.pathname !== '/extension' ||
    Number(relayUrl.port) !== relayPort ||
    relayUrl.username ||
    relayUrl.password
  )
    throw invalid();
  return { pairingString, relayPort: relayPort as number };
}
