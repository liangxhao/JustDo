import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { restrictCredentialDirectory, restrictCredentialFile } from '../openclaw/config/models/providerSecretFile';
import { assertCanonicalDirectory } from '../storage/relocationState';

export const repairDigest = (content: Buffer | string): string =>
  createHash('sha256').update(content).digest('hex');

export function repairFileStat(file: string): fs.BigIntStats | undefined {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n)) {
    throw new Error('Repair target is not an owned regular file.');
  }
  return stat;
}

export function repairFileIdentity(stat: fs.BigIntStats): string {
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

export function createPrivateRepairDirectory(parent: string, prefix: string): string {
  const directory = fs.mkdtempSync(path.join(assertCanonicalDirectory(parent), prefix));
  restrictCredentialDirectory(directory);
  return directory;
}

export function readRepairFile(file: string, maximum: number): Buffer {
  assertCanonicalDirectory(path.dirname(file));
  const stat = repairFileStat(file);
  if (!stat || stat.size > BigInt(maximum)) throw new Error('Repair file is unavailable or too large.');
  const fd = fs.openSync(file, 'r');
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (repairFileIdentity(opened) !== repairFileIdentity(stat) || opened.nlink !== 1n || opened.size !== stat.size) {
      throw new Error('Repair file changed.');
    }
    const bytes = Buffer.alloc(Number(stat.size));
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) {
      throw new Error('Repair file changed.');
    }
    const current = repairFileStat(file);
    if (!current || repairFileIdentity(current) !== repairFileIdentity(stat) ||
        current.mtimeNs !== stat.mtimeNs || current.ctimeNs !== stat.ctimeNs || current.size !== stat.size) {
      throw new Error('Repair file changed.');
    }
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

/** The caller owns exclusion for the destination and can recheck it before publication. */
export function publishRepairFile(file: string, content: Buffer, assertCurrent?: () => void): void {
  const directory = assertCanonicalDirectory(path.dirname(file));
  const temporary = path.join(directory, `.repair-${randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try {
      restrictCredentialFile(temporary);
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    assertCanonicalDirectory(directory);
    repairFileStat(file);
    assertCurrent?.();
    fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); } catch { /* The candidate was renamed or failed to publish. */ }
  }
}
