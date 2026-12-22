import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { StartupStage } from '../../shared/app/startup/routing';
import { DB_FILENAME } from '../core/appConstants';
import { inspectStartupNativeHistory } from '../startup/routing/classifyInstallation';
import { readStartupJournal, STARTUP_STATE_FILE } from '../startup/routing/startupState';
import { assertCanonicalDirectory } from '../storage/relocationState';
import { publishRepairFile, readRepairFile, repairDigest, repairFileIdentity, repairFileStat } from './repairFiles';

export type ProductDatabaseInspection = { finding?: RepairFindingCode; fingerprint?: string };

export type ProductDatabaseRepairResult =
  | { applied: true }
  | { applied: false; finding: RepairFindingCode };

const INDEX_DEFINITIONS = {
  idx_cowork_sessions_agent_order:
    'create index idx_cowork_sessions_agent_order on cowork_sessions(agent_id,pinned desc,updated_at desc)',
  idx_cowork_sessions_order:
    'create index idx_cowork_sessions_order on cowork_sessions(pinned desc,updated_at desc)',
} as const;
type ProductIndex = keyof typeof INDEX_DEFINITIONS;

const databaseSuffixes = ['', '-wal'] as const;
const MAX_LEGACY_INDEX_BYTES = 16 * 1024 * 1024;
const integrityFailure = /^(?:row \d+ missing from index|wrong # of entries in index) (\w+)$/u;
const FILE_CHUNK_BYTES = 1024 * 1024;

class ProductDatabaseChanged extends Error {}
class ProductIndexVerificationFailed extends Error {}

type FileSnapshot = { identity: string; digest: string };
type DatabaseSnapshot = [FileSnapshot, FileSnapshot | undefined];

function stableFileDigest(file: string, copy?: string): FileSnapshot | undefined {
  const stat = repairFileStat(file);
  if (!stat || (file.endsWith('-wal') && stat.size === 0n)) return undefined;
  const fd = fs.openSync(file, 'r');
  let destination: number | undefined;
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (repairFileIdentity(opened) !== repairFileIdentity(stat) || opened.nlink !== 1n || opened.size !== stat.size) {
      throw new ProductDatabaseChanged();
    }
    if (copy) destination = fs.openSync(copy, 'wx', 0o600);
    const digest = createHash('sha256');
    const buffer = Buffer.allocUnsafe(FILE_CHUNK_BYTES);
    let remaining = stat.size;
    while (remaining > 0n) {
      const length = Math.min(buffer.length, Number(remaining));
      const read = fs.readSync(fd, buffer, 0, length, null);
      if (!read) throw new ProductDatabaseChanged();
      const chunk = buffer.subarray(0, read);
      digest.update(chunk);
      if (destination !== undefined) {
        let offset = 0;
        while (offset < read) {
          const written = fs.writeSync(destination, chunk, offset, read - offset);
          if (!written) throw new Error('Product database snapshot could not be written.');
          offset += written;
        }
      }
      remaining -= BigInt(read);
    }
    const after = repairFileStat(file);
    if (!after || repairFileIdentity(stat) !== repairFileIdentity(after) ||
        stat.mtimeNs !== after.mtimeNs || stat.ctimeNs !== after.ctimeNs || stat.size !== after.size) {
      throw new ProductDatabaseChanged();
    }
    if (destination !== undefined) fs.fsyncSync(destination);
    return { identity: repairFileIdentity(stat), digest: digest.digest('hex') };
  } finally {
    if (destination !== undefined) fs.closeSync(destination);
    fs.closeSync(fd);
  }
}

function inspectFileFamily(database: string, copy?: string): DatabaseSnapshot {
  assertCanonicalDirectory(path.dirname(database));
  if (repairFileStat(`${database}-journal`)?.size) throw new ProductDatabaseChanged();
  repairFileStat(`${database}-shm`);
  const main = stableFileDigest(database, copy);
  if (!main) throw new ProductDatabaseChanged();
  const wal = stableFileDigest(`${database}-wal`, copy && `${copy}-wal`);
  if (repairFileStat(`${database}-journal`)?.size) throw new ProductDatabaseChanged();
  return [main, wal];
}

function sameSnapshot(left: DatabaseSnapshot, right: DatabaseSnapshot): boolean {
  return databaseSuffixes.every((_, index) =>
    left[index]?.identity === right[index]?.identity && left[index]?.digest === right[index]?.digest);
}

function captureProductSnapshot(database: string, copy: string): DatabaseSnapshot {
  const copied = inspectFileFamily(database, copy);
  if (!sameSnapshot(copied, inspectFileFamily(database))) throw new ProductDatabaseChanged();
  return copied;
}

function publishProductBackup(backup: string, snapshot: DatabaseSnapshot): void {
  const written = inspectFileFamily(backup);
  if (!databaseSuffixes.every((_, index) => snapshot[index]?.digest === written[index]?.digest)) {
    throw new Error('The product database backup did not match its source.');
  }
  publishRepairFile(path.join(path.dirname(backup), 'snapshot.json'), Buffer.from(JSON.stringify({
    version: 1,
    database: snapshot[0].digest,
    wal: snapshot[1]?.digest,
  })));
}

function removeUnpublishedProductBackup(directory: string): void {
  try {
    assertCanonicalDirectory(directory);
    if (repairFileStat(path.join(directory, 'snapshot.json'))) return;
    for (const suffix of databaseSuffixes) {
      const file = path.join(directory, DB_FILENAME + suffix);
      if (repairFileStat(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(directory);
  } catch {
    // An unpublished directory is never a recovery source.
  }
}

function getIndexIssues(db: Database.Database): ProductIndex[] | null {
  const issues = db.pragma('integrity_check(100)') as { integrity_check: string }[];
  if (issues.length === 1 && issues[0].integrity_check === 'ok') return [];
  if (!issues.length || issues.length === 100) return null;
  const indexes = new Set<ProductIndex>();
  for (const { integrity_check } of issues) {
    const match = integrityFailure.exec(integrity_check);
    const name = match?.[1] as ProductIndex | undefined;
    if (!name || !Object.prototype.hasOwnProperty.call(INDEX_DEFINITIONS, name)) return null;
    indexes.add(name);
  }

  const knownTables = db.prepare(
    "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('kv','cowork_sessions','cowork_session_runs','cowork_messages')",
  ).all() as { name: string }[];
  if (knownTables.length !== 3 || knownTables.some(({ name }) => name === 'cowork_messages')) return null;
  const indexDefinition = db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND name=? AND tbl_name='cowork_sessions'");
  for (const index of indexes) {
    const row = indexDefinition.get(index) as { sql: string | null } | undefined;
    const sql = row?.sql?.toLowerCase().replace(/\s+/gu, ' ').replace(/\s*([(),])\s*/gu, '$1').trim();
    if (sql !== INDEX_DEFINITIONS[index]) return null;
  }
  return [...indexes].sort();
}

function openProductCopy(database: string): Database.Database {
  const db = new Database(database, { fileMustExist: true, timeout: 500 });
  try {
    db.pragma('trusted_schema = OFF');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function readProductIndexIssues(database: string): ProductIndex[] | null {
  const db = openProductCopy(database);
  try {
    return getIndexIssues(db);
  } finally {
    db.close();
  }
}

// Normal shutdown may checkpoint the WAL. Approval covers only the same derived indexes
// on the same physical product database. Its live bytes are pinned separately before writing.
function selectionFingerprint(snapshot: DatabaseSnapshot, indexes: ProductIndex[]): string {
  return repairDigest(JSON.stringify([snapshot[0].identity, indexes]));
}

function productDatabaseFailure(error: unknown): RepairFindingCode {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (error instanceof ProductDatabaseChanged || /^(SQLITE_BUSY|SQLITE_LOCKED|EBUSY)/u.test(code ?? '')) {
    return RepairFindingCode.ProductDatabaseBusy;
  }
  if (error instanceof ProductIndexVerificationFailed) return RepairFindingCode.RepairFailed;
  if (/^(SQLITE_CORRUPT|SQLITE_NOTADB)/u.test(code ?? '')) return RepairFindingCode.ProductDatabaseCorrupt;
  return RepairFindingCode.ProductDatabaseUnreadable;
}

export function inspectProductDatabase(dataRoot: string, temporaryDirectory: string): ProductDatabaseInspection {
  try {
    const database = path.join(assertCanonicalDirectory(dataRoot), DB_FILENAME);
    if (!repairFileStat(database)) {
      const journal = repairFileStat(path.join(dataRoot, STARTUP_STATE_FILE)) ? readStartupJournal(dataRoot) : null;
      if (journal?.stage === StartupStage.Complete) {
        return { finding: RepairFindingCode.ProductDatabaseMissing };
      }
      if (!journal) {
        const history = inspectStartupNativeHistory(path.join(dataRoot, 'openclaw', 'state'),
          index => readRepairFile(index, MAX_LEGACY_INDEX_BYTES).toString('utf8'));
        if (history.sqlite || history.jsonl) return { finding: RepairFindingCode.ProductDatabaseMissing };
      }
      return {};
    }
    const copy = path.join(temporaryDirectory, DB_FILENAME);
    const snapshot = captureProductSnapshot(database, copy);
    const indexes = readProductIndexIssues(copy);
    if (!indexes) return { finding: RepairFindingCode.ProductDatabaseCorrupt };
    if (!indexes.length) return {};
    return { finding: RepairFindingCode.ProductIndexes, fingerprint: selectionFingerprint(snapshot, indexes) };
  } catch (error) {
    return { finding: productDatabaseFailure(error) };
  }
}

export function repairProductIndexes(
  dataRoot: string,
  temporaryDirectory: string,
  backupDirectory: string,
  expected: string,
  onRepairing: () => void,
  onRechecking: () => void,
): ProductDatabaseRepairResult {
  try {
    const database = path.join(assertCanonicalDirectory(dataRoot), DB_FILENAME);
    const backup = path.join(backupDirectory, DB_FILENAME);
    const copy = path.join(temporaryDirectory, DB_FILENAME);
    // The private raw snapshot retains the committed WAL even when SQLite cannot verify an index.
    const snapshot = captureProductSnapshot(database, backup);
    for (const suffix of databaseSuffixes) {
      if (repairFileStat(`${backup}${suffix}`)) fs.copyFileSync(`${backup}${suffix}`, `${copy}${suffix}`);
    }
    const indexes = readProductIndexIssues(copy);
    if (!indexes?.length || selectionFingerprint(snapshot, indexes) !== expected) {
      return { applied: false, finding: RepairFindingCode.PlanChanged };
    }
    publishProductBackup(backup, snapshot);
    onRepairing();

    // Commit through SQLite's own transaction protocol. The writer lock prevents another
    // SQLite connection from altering the verified baseline between recheck and write.
    const target = openProductCopy(database);
    try {
      target.transaction(() => {
        if (!sameSnapshot(snapshot, inspectFileFamily(database))) throw new ProductDatabaseChanged();
        for (const index of indexes) target.exec(`REINDEX "${index}";`);
        onRechecking();
        const remaining = getIndexIssues(target);
        const current = repairFileStat(database);
        if (!remaining || remaining.length || !current || repairFileIdentity(current) !== snapshot[0].identity) {
          throw new ProductIndexVerificationFailed();
        }
      }).immediate();
    } finally {
      target.close();
    }
    return { applied: true };
  } catch (error) {
    return { applied: false, finding: productDatabaseFailure(error) };
  } finally {
    removeUnpublishedProductBackup(backupDirectory);
  }
}
