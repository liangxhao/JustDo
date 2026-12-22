import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { StartupRoute, StartupStage } from '../../shared/app/startup/routing';
import { DB_FILENAME } from '../core/appConstants';
import { newStartupJournal, STARTUP_STATE_FILE, writeStartupJson } from '../startup/routing/startupState';
import { inspectProductDatabase, repairProductIndexes } from './repairProductDatabase';

let sandbox: string;
let profile: string;
let database: string;

function directory(name: string): string {
  const child = path.join(sandbox, name);
  fs.mkdirSync(child);
  return child;
}

function seedProductDatabase(index: 'product' | 'unowned'): void {
  const indexName = index === 'product' ? 'idx_cowork_sessions_order' : 'idx_unowned';
  const definition = 'CREATE INDEX ' + indexName + ' ON cowork_sessions (pinned DESC, updated_at DESC)';
  const db = new Database(database);
  try {
    db.exec([
      'CREATE TABLE kv (key TEXT, value TEXT);',
      'CREATE TABLE cowork_session_runs (id TEXT);',
      'CREATE TABLE cowork_sessions (id TEXT, pinned INTEGER, updated_at INTEGER);',
      "INSERT INTO cowork_sessions VALUES ('a', 0, 1), ('b', 1, 2), ('c', 0, 3);",
      definition + ' WHERE pinned = 1;',
    ].join('\n'));
    // Construct a well-formed btree with missing entries in a disposable fixture.
    db.unsafeMode(true);
    db.pragma('writable_schema = ON');
    db.prepare("UPDATE sqlite_schema SET sql = ? WHERE name = ? AND type = 'index'").run(definition, indexName);
  } finally {
    db.close();
  }
}

describe('isolated product SQLite repair', () => {
  beforeEach(() => {
    sandbox = fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()), 'product-repair-test-'));
    profile = directory('profile');
    database = path.join(profile, DB_FILENAME);
  });

  afterEach(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  it('reports a missing database after completed startup while allowing a fresh profile', () => {
    const scan = directory('scan');
    const journal = newStartupJournal(StartupRoute.Fresh);

    expect(inspectProductDatabase(profile, scan)).toEqual({});
    writeStartupJson(path.join(profile, STARTUP_STATE_FILE), { ...journal, stage: StartupStage.Complete });

    expect(inspectProductDatabase(profile, scan)).toEqual({ finding: RepairFindingCode.ProductDatabaseMissing });
    expect(fs.existsSync(database)).toBe(false);
  });

  it.each([
    ['agent/openclaw-agent.sqlite', 'opaque native database'],
    ['sessions/sessions.json', '{"session":{}}'],
  ])('reports a missing product database when historical %s exists without a startup journal', (relative, content) => {
    const history = path.join(profile, 'openclaw', 'state', 'agents', 'main', relative);
    fs.mkdirSync(path.dirname(history), { recursive: true });
    fs.writeFileSync(history, content);

    expect(inspectProductDatabase(profile, directory('scan')))
      .toEqual({ finding: RepairFindingCode.ProductDatabaseMissing });
    expect(fs.readFileSync(history, 'utf8')).toBe(content);
    expect(fs.existsSync(database)).toBe(false);
  });

  it('rebuilds a supported derived index after a byte-verified backup, preserving session rows', () => {
    seedProductDatabase('product');
    const original = fs.readFileSync(database);
    const check = inspectProductDatabase(profile, directory('scan'));
    const backup = directory('backup');
    const rechecking = vi.fn();

    expect(check).toMatchObject({ finding: RepairFindingCode.ProductIndexes, fingerprint: expect.any(String) });
    expect(fs.readFileSync(database)).toEqual(original);
    const result = repairProductIndexes(profile, directory('repair'), backup, check.fingerprint!, vi.fn(), rechecking);

    expect(result).toEqual({ applied: true });
    expect(rechecking).toHaveBeenCalledOnce();
    expect(fs.readFileSync(path.join(backup, DB_FILENAME))).toEqual(original);
    const db = new Database(database, { readonly: true });
    try {
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
      expect(db.prepare('SELECT id FROM cowork_sessions ORDER BY pinned DESC, updated_at DESC').pluck().all())
        .toEqual(['b', 'c', 'a']);
    } finally {
      db.close();
    }
  });

  it('offers no write plan when an unrelated index or the database format is damaged', () => {
    seedProductDatabase('unowned');
    const original = fs.readFileSync(database);
    expect(inspectProductDatabase(profile, directory('scan'))).toEqual({ finding: RepairFindingCode.ProductDatabaseCorrupt });
    expect(fs.readFileSync(database)).toEqual(original);
    fs.writeFileSync(database, 'Unreadable fixture');
    expect(inspectProductDatabase(profile, directory('scan-invalid')))
      .toEqual({ finding: RepairFindingCode.ProductDatabaseCorrupt });
  });

  it('rolls back a failed integrity check and reports it as a repair failure', () => {
    seedProductDatabase('product');
    const original = fs.readFileSync(database);
    const plan = inspectProductDatabase(profile, directory('scan'));
    let verificationStarted = false;
    const pragma = Database.prototype.pragma;
    const mock = vi.spyOn(Database.prototype, 'pragma').mockImplementation(function (
      this: Database.Database, statement, options,
    ) {
      if (verificationStarted && statement === 'integrity_check(100)') return [{ integrity_check: 'fixture failure' }];
      return pragma.call(this, statement, options);
    });

    try {
      const result = repairProductIndexes(
        profile, directory('repair'), directory('backup'), plan.fingerprint!, vi.fn(),
        () => { verificationStarted = true; },
      );
      expect(result).toEqual({ applied: false, finding: RepairFindingCode.RepairFailed });
      expect(fs.readFileSync(database)).toEqual(original);
    } finally {
      mock.mockRestore();
    }
  });

  it('keeps committed WAL rows in the backup and waits for SQLite writer exclusivity', () => {
    seedProductDatabase('product');
    const writer = new Database(database);
    try {
      writer.pragma('journal_mode = WAL');
      writer.pragma('wal_autocheckpoint = 0');
      writer.prepare('INSERT INTO cowork_sessions VALUES (?, ?, ?)').run('in-wal', 0, 4);
      const wal = fs.readFileSync(database + '-wal');
      expect(wal.length).toBeGreaterThan(32);
      const plan = inspectProductDatabase(profile, directory('scan'));
      expect(plan.finding).toBe(RepairFindingCode.ProductIndexes);

      writer.transaction(() => {
        const blocked = repairProductIndexes(
          profile, directory('repair-busy'), directory('backup-busy'), plan.fingerprint!, vi.fn(), vi.fn(),
        );
        expect(blocked).toEqual({ applied: false, finding: RepairFindingCode.ProductDatabaseBusy });
        expect(fs.readFileSync(database + '-wal')).toEqual(wal);
      }).immediate();

      const backup = directory('backup');
      const result = repairProductIndexes(profile, directory('repair'), backup, plan.fingerprint!, vi.fn(), vi.fn());
      expect(result).toEqual({ applied: true });
      expect(fs.readFileSync(path.join(backup, DB_FILENAME + '-wal'))).toEqual(wal);
      expect(fs.existsSync(path.join(backup, 'snapshot.json'))).toBe(true);
      expect(writer.pragma('integrity_check', { simple: true })).toBe('ok');
      expect(writer.prepare('SELECT id FROM cowork_sessions ORDER BY pinned DESC, updated_at DESC').pluck().all())
        .toEqual(['b', 'in-wal', 'c', 'a']);
    } finally {
      writer.close();
    }
  });
});
