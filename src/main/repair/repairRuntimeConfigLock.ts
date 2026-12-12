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
  (url: string) => Promise<{ withFileLock?: WithFileLock }>;

export async function loadRepairConfigLock(runtimeRoot: string): Promise<WithFileLock> {
  const root = fs.realpathSync(runtimeRoot);
  const entry = path.join(root, 'dist', 'plugin-sdk', 'file-lock.js');
  if (!repairFileStat(entry) || fs.realpathSync(entry) !== entry) {
    throw new Error('The runtime configuration lock is unavailable.');
  }
  const sdk = await importRuntimeModule(pathToFileURL(entry).href);
  if (typeof sdk.withFileLock !== 'function') throw new Error('The runtime configuration lock is unavailable.');
  return sdk.withFileLock;
}

export async function canLockRepairConfiguration(runtimeRoot: string): Promise<boolean> {
  try {
    await loadRepairConfigLock(runtimeRoot);
    return true;
  } catch {
    return false;
  }
}
