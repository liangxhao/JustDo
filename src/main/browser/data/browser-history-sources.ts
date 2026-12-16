import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';

export type BrowserHistoryRoot = { id: string; browser: string; directory: string };

const browsers = [
  { id: 'chrome', browser: 'Google Chrome', win: ['Google', 'Chrome'], mac: ['Google', 'Chrome'], linux: ['google-chrome'] },
  { id: 'edge', browser: 'Microsoft Edge', win: ['Microsoft', 'Edge'], mac: ['Microsoft Edge'], linux: ['microsoft-edge'] },
  { id: 'brave', browser: 'Brave', win: ['BraveSoftware', 'Brave-Browser'], mac: ['BraveSoftware', 'Brave-Browser'],
    linux: ['BraveSoftware', 'Brave-Browser'] },
  { id: 'chromium', browser: 'Chromium', win: ['Chromium'], mac: ['Chromium'], linux: ['chromium'] },
] as const;
const profileName = /^(?:Default|Profile [1-9][0-9]{0,5})$/u;
const historyLimit = 64 * 1024 * 1024;
const walLimit = 16 * 1024 * 1024;

function sameVersion(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.nlink === b.nlink &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && b.isFile();
}

function browserHistoryRoots(): BrowserHistoryRoot[] {
  const home = homedir();
  const platform = process.platform;
  const local = process.env.LOCALAPPDATA;
  const config = process.env.XDG_CONFIG_HOME;
  if (platform === 'win32' && local && isAbsolute(local)) return browsers.map(({ id, browser, win }) =>
    ({ id, browser, directory: join(local, ...win, 'User Data') }));
  if (platform === 'darwin') return browsers.map(({ id, browser, mac }) =>
    ({ id, browser, directory: join(home, 'Library', 'Application Support', ...mac) }));
  if (platform === 'linux') return browsers.map(({ id, browser, linux }) =>
    ({ id, browser, directory: join(config && isAbsolute(config) ? config : join(home, '.config'), ...linux) }));
  return [];
}

async function profileDirectory(root: BrowserHistoryRoot, name: string) {
  const directory = join(await realpath(root.directory), name);
  if (!(await lstat(directory)).isDirectory() || relative(directory, await realpath(directory)))
    throw new Error('Browser history profile moved');
  return directory;
}

async function historyFile(directory: string, name: 'History' | 'History-wal') {
  const filename = join(directory, name);
  try {
    const info = await lstat(filename, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || relative(filename, await realpath(filename)))
      throw new Error('Invalid browser history source');
    return { filename, info };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

export async function listBrowserHistorySources(roots = browserHistoryRoots()) {
  return (await Promise.all(roots.map(async root => {
    const dir = await realpath(root.directory).catch(() => undefined);
    if (!dir) return [];
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const profiles = entries.filter(entry => entry.isDirectory() && profileName.test(entry.name))
      .map(entry => entry.name).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).slice(0, 50);
    return (await Promise.all(profiles.map(async profile => {
      try {
        const directory = await profileDirectory({ ...root, directory: dir }, profile);
        if (await historyFile(directory, 'History')) return { id: root.id + ':' + profile, browser: root.browser, profile };
      } catch { /* A source may be moved or closed while the list is built. */ }
    }))).flatMap(source => source ? [source] : []);
  }))).flat();
}

type HistoryFile = NonNullable<Awaited<ReturnType<typeof historyFile>>>;

async function readHistoryFile(source: HistoryFile, maxBytes: number) {
  if (source.info.size > BigInt(maxBytes)) throw new Error('Browser history file is too large');
  const handle = await open(source.filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameVersion(source.info, await handle.stat({ bigint: true }))) throw new Error('Browser history changed');
    const bytes = Buffer.alloc(Number(source.info.size));
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) throw new Error('Browser history changed');
      offset += result.bytesRead;
    }
    if (!sameVersion(source.info, await handle.stat({ bigint: true }))) throw new Error('Browser history changed');
    return bytes;
  } finally {
    await handle.close();
  }
}

/** Read SQLite history and its own WAL, without opening Chromium's live database. */
export async function readInstalledBrowserHistory(id: string, roots = browserHistoryRoots()) {
  const separator = id.indexOf(':');
  if (separator < 0) return;
  const root = roots.find(entry => entry.id === id.slice(0, separator));
  const name = id.slice(separator + 1);
  if (!root || !profileName.test(name)) return;
  const directory = await profileDirectory(root, name);
  const primary = await historyFile(directory, 'History');
  if (!primary) return;
  const wal = await historyFile(directory, 'History-wal');
  const data = await readHistoryFile(primary, historyLimit);
  const journal = wal && await readHistoryFile(wal, walLimit);
  const after = await historyFile(directory, 'History');
  const afterWal = await historyFile(directory, 'History-wal');
  if (!after || !sameVersion(primary.info, after.info) ||
      (wal ? !afterWal || !sameVersion(wal.info, afterWal.info) : !!afterWal))
    throw new Error('Browser history changed');
  return { data, journal };
}
