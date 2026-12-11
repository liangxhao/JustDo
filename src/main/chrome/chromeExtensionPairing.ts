import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { requireOpenClawCliExecutable } from '../openclaw/runtime/launch/cliNodeRuntime';
import type { OpenClawCliEnvironment } from '../openclaw/runtime/openclawEngineManager';

const execFileAsync = promisify(execFile);

export const buildChromePairingCommandEnvironment = (
  cli: OpenClawCliEnvironment,
): NodeJS.ProcessEnv => ({
  ...cli.env,
  ELECTRON_RUN_AS_NODE: '1',
  // The supported Electron Node runtime must not be respawned as electron.exe.
  OPENCLAW_NO_RESPAWN: '1',
});

const OPENCLAW_ELECTRON_CLI_BOOTSTRAP =
  "process.argv[0]='node';import(require('node:url').pathToFileURL(process.argv[1]).href)";

export const buildChromeExtensionPairingCommandArgs = (
  openclawEntry: string,
): string[] => [
  '-e',
  OPENCLAW_ELECTRON_CLI_BOOTSTRAP,
  openclawEntry,
  'browser',
  'extension',
  'pair',
  '--json',
];

export async function readChromeExtensionPairing(
  buildCliEnvironment: () => Promise<OpenClawCliEnvironment>,
  runPairCommand?: (cli: OpenClawCliEnvironment) => Promise<string>,
  signal?: AbortSignal,
): Promise<{ pairingString: string; relayPort: number }> {
  const invalid = () => new Error('OpenClaw returned an invalid Chrome extension pairing result.');
  const cli = await buildCliEnvironment();
  let raw: string;
  if (runPairCommand) {
    raw = await runPairCommand(cli);
  } else {
    // A child-process error may contain stdout (the pairing secret). Never
    // forward that error to the extension, Renderer or application logs.
    try {
      const result = await execFileAsync(
        requireOpenClawCliExecutable(cli.env),
        buildChromeExtensionPairingCommandArgs(cli.openclawEntry),
        {
          cwd: cli.runtimeRoot,
          env: buildChromePairingCommandEnvironment(cli),
          timeout: 15_000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
          signal,
        },
      );
      raw = result.stdout;
    } catch {
      signal?.throwIfAborted();
      throw new Error('Chrome extension pairing is unavailable.');
    }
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
