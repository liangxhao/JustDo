import { type BigIntStats, lstatSync } from 'node:fs';

export type ExportOutputFileSnapshot = { identity: string; version?: string };

export function entryIdentity(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`;
}

export function fileSnapshot(stats: BigIntStats): ExportOutputFileSnapshot {
  return { identity: entryIdentity(stats), version: `${stats.size}:${stats.mtimeNs}` };
}

export function readOutputFileSnapshot(file: string): ExportOutputFileSnapshot | undefined {
  const stats = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stats?.isFile() ? fileSnapshot(stats) : undefined;
}

export function matchesFile(
  current: ExportOutputFileSnapshot | undefined,
  expected: ExportOutputFileSnapshot,
): boolean {
  return current?.identity === expected.identity &&
    (expected.version === undefined || current.version === expected.version);
}
