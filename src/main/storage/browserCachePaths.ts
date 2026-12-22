import fs from 'node:fs';
import path from 'node:path';

import { browserProfileFromPartition } from '../../shared/browser/browser';

export const BROWSER_CACHE_DIRECTORIES: ReadonlySet<string> = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
]);

export function isManagedBrowserPartitionDirectory(name: string): boolean {
  return browserProfileFromPartition(`persist:${name}`) !== null;
}

export function isBrowserCacheRelativePath(relativePath: string, dataRoot?: string): boolean {
  const [root, partition, directory] = relativePath.split(path.sep);
  if (BROWSER_CACHE_DIRECTORIES.has(root) ||
    (root === 'Partitions' && isManagedBrowserPartitionDirectory(partition ?? '') &&
      BROWSER_CACHE_DIRECTORIES.has(directory))) return true;
  if (process.platform !== 'win32' || !dataRoot) return false;
  const managedPartition = root.toLowerCase() === 'partitions' && partition &&
    isManagedBrowserPartitionDirectory(partition.toLowerCase());
  const cacheName = partition ? (managedPartition ? directory : undefined) : root;
  if (!cacheName) return false;
  const cache = [...BROWSER_CACHE_DIRECTORIES].find(name => name.toLowerCase() === cacheName.toLowerCase());
  if (!cache) return false;
  const actualPath = partition ? path.join(root, partition, cacheName) : root;
  const cachePath = partition ? path.join('Partitions', partition.toLowerCase(), cache) : cache;
  // Windows can also host case-sensitive directories. Skip only an alias of the managed cache.
  try {
    const actual = fs.lstatSync(path.join(dataRoot, actualPath), { bigint: true });
    const canonical = fs.lstatSync(path.join(dataRoot, cachePath), { bigint: true });
    return actual.dev === canonical.dev && actual.ino === canonical.ino;
  } catch {
    return false;
  }
}
