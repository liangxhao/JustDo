import { appendFileSync, lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

const retentionMs = 7 * 24 * 60 * 60 * 1000;
const maxFileBytes = 80 * 1024 * 1024;
const managedFilename = /^main-\d{4}-\d{2}-\d{2}(?:\.[1-3])?(?:\.old)?\.log$/;

export function mainLogPaths(directory: string, utcDate: string) {
  const stem = join(directory, `main-${utcDate}`);
  return [`${stem}.log`, ...[1, 2, 3].map(number => `${stem}.${number}.log`)];
}

function assertLogDirectory(directory: string) {
  for (let current = directory; ; current = dirname(current)) {
    if (!lstatSync(current).isDirectory()) throw new Error('Unsafe log directory');
    if (dirname(current) === current) return;
  }
}

function regularFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error('Unsafe log file');
  return stat;
}

export function appendMainLog(file: string, record: string) {
  const directory = dirname(file);
  assertLogDirectory(dirname(directory));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertLogDirectory(directory);
  const bytes = Buffer.byteLength(record);
  if (bytes > maxFileBytes) throw new Error('Oversized log record');
  const stat = regularFile(file);
  if (stat && stat.size + bytes > maxFileBytes) {
    const backup = file.replace(/\.log$/, '.old.log');
    regularFile(backup);
    renameSync(file, backup);
  }
  appendFileSync(file, record, { mode: 0o600 });
}

/** Prune only files in the app-owned Main log namespace. */
export function pruneMainLogs(directory: string, now: number) {
  assertLogDirectory(directory);
  const cutoff = now - retentionMs;
  for (const name of readdirSync(directory)) {
    if (!managedFilename.test(name)) continue;
    const file = join(directory, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.mtimeMs < cutoff) unlinkSync(file);
  }
}
