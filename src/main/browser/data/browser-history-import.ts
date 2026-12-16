import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** The selected Chromium History file is data only. SQLite operates on a private, read-only copy. */
export async function readChromiumHistory(data: Uint8Array, journal?: Uint8Array) {
  if (!Buffer.from(data.subarray(0, 16)).equals(Buffer.from('SQLite format 3\0')))
    throw new Error('Expected a Chromium History file');
  const directory = await mkdtemp(join(tmpdir(), 'browser-history-'));
  const filename = join(directory, 'History');
  try {
    await writeFile(filename, data, { flag: 'wx', mode: 0o600 });
    if (journal?.length) await writeFile(filename + '-wal', journal, { flag: 'wx', mode: 0o600 });
    const database = new DatabaseSync(filename, { readOnly: true });
    try {
      database.exec('PRAGMA trusted_schema = OFF');
      if (!database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'urls'").get())
        throw new Error('Missing Chromium history table');
      return database.prepare(`SELECT substr(url, 1, 4097) AS url, substr(title, 1, 180) AS title,
        CAST((last_visit_time - 11644473600000000) / 1000 AS INTEGER) AS lastVisitAt
        FROM urls WHERE last_visit_time > 11644473600000000
        ORDER BY last_visit_time DESC LIMIT 500`).all().flatMap(row =>
        typeof row.url === 'string' && typeof row.lastVisitAt === 'number' && Number.isSafeInteger(row.lastVisitAt)
          ? [{ url: row.url, title: typeof row.title === 'string' ? row.title : '', lastVisitAt: row.lastVisitAt }] : []);
    } finally {
      database.close();
    }
  } finally {
    await unlink(filename).catch(() => {});
    // SQLite may create WAL sidecars for a copied database, never for the selected file.
    await unlink(filename + '-shm').catch(() => {});
    await unlink(filename + '-wal').catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}
