import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { repairFileStat } from './repairFiles';

type WithFileLock = <T>(
  file: string,
  options: {
    retries: { retries: number; factor: number; minTimeout: number; maxTimeout: number };
    stale: number;
    staleRecovery: 'remove-if-definitely-stale';
  },
  operation: () => Promise<T>,
) => Promise<T>;

const importRuntimeModule = new Function('url', 'return import(url)') as
  (url: string) => Promise<{ withFileLock?: WithFileLock; runWithLocalStateOwner?: RunWithLocalStateOwner }>;

type RunWithLocalStateOwner = <T>(options: {
  method: string;
  target: string;
  params: Record<string, never>;
  databaseAccess: 'none';
  onForeignOwner: 'refuse';
  runLocal: (scope: { env: NodeJS.ProcessEnv; assertCurrent: () => void }) => Promise<T>;
}) => Promise<T>;

function repairSdkEntry(runtimeRoot: string, name: 'file-lock' | 'cli-state-owner'): string {
  const root = fs.realpathSync(runtimeRoot);
  const entry = path.join(root, 'dist', 'plugin-sdk', `${name}.js`);
  if (!repairFileStat(entry) || fs.realpathSync(entry) !== entry) {
    throw new Error('The runtime configuration lock is unavailable.');
  }
  return pathToFileURL(entry).href;
}

export async function loadRepairConfigLock(runtimeRoot: string): Promise<WithFileLock> {
  const sdk = await importRuntimeModule(repairSdkEntry(runtimeRoot, 'file-lock'));
  if (typeof sdk.withFileLock !== 'function') throw new Error('The runtime configuration lock is unavailable.');
  return sdk.withFileLock;
}

/** Runs in the independent maintenance process after application and Gateway retirement. */
export async function withRepairGatewayConfigOwner<T>(
  runtimeRoot: string,
  filename: string,
  operation: (assertCurrent: () => void) => Promise<T>,
): Promise<T> {
  const previousStateDir = process.env.OPENCLAW_STATE_DIR;
  const previousConfigPath = process.env.OPENCLAW_CONFIG_PATH;
  process.env.OPENCLAW_STATE_DIR = path.dirname(filename);
  process.env.OPENCLAW_CONFIG_PATH = filename;
  try {
    const sdk = await importRuntimeModule(repairSdkEntry(runtimeRoot, 'cli-state-owner'));
    if (typeof sdk.runWithLocalStateOwner !== 'function') {
      throw new Error('Offline Gateway ownership is unavailable.');
    }
    return await sdk.runWithLocalStateOwner({
      method: 'config.recover',
      target: filename,
      params: {},
      databaseAccess: 'none',
      onForeignOwner: 'refuse',
      runLocal: ({ env, assertCurrent }) => {
        if (env.OPENCLAW_CONFIG_PATH !== filename) throw new Error('Configuration ownership changed.');
        assertCurrent();
        return operation(assertCurrent);
      },
    });
  } finally {
    if (previousStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = previousStateDir;
    if (previousConfigPath === undefined) delete process.env.OPENCLAW_CONFIG_PATH;
    else process.env.OPENCLAW_CONFIG_PATH = previousConfigPath;
  }
}

export async function canLockRepairConfiguration(runtimeRoot: string): Promise<boolean> {
  try {
    await loadRepairConfigLock(runtimeRoot);
    return true;
  } catch {
    return false;
  }
}
