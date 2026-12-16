import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type BrowserWindow, dialog, safeStorage, type WebContents } from 'electron';

import { BrowserImportChannel, BrowserImportKind, type BrowserHistorySource, type BrowserImportResult, type BrowserSavedLogin } from '../../../shared/browser/browser-import.js';
import { webAddress } from '../../../shared/browser/browser.js';
import { launchChrome } from '../../chrome/chrome-launch.js';
import { isLoopback } from '../../providers/profile.js';
import { writeDocument } from '../../storage/replace-file.js';
import { readChromiumHistory } from './browser-history-import.js';
import { listBrowserHistorySources, readInstalledBrowserHistory } from './browser-history-sources.js';

type HistoryRows = Awaited<ReturnType<typeof readChromiumHistory>>;

interface Target { id: string; profile: string; web: WebContents; document: string; revision: number }
interface Context {
  win: BrowserWindow;
  listen(channel: string, handler: (input: unknown) => unknown): void;
  credentialDirectory(profile: string): string;
  profiles(): string[];
  importHistory(rows: HistoryRows, current: () => boolean): Promise<number>;
  current(): Target | undefined;
  language(): string;
}

interface Credential { origin: string; username: string; password: string }
interface SavedCredential { id: string; origin: string; encrypted: string }

const maxInputBytes = 1024 * 1024;
const maxHistoryBytes = 64 * maxInputBytes;
const maxVaultBytes = 4 * maxInputBytes;
const maxRows = 500;
const storageFile = 'browser-logins.json';
const fillWorld = 1005;

function empty(status: BrowserImportResult['status']): BrowserImportResult {
  return { status, imported: 0, skipped: 0 };
}

function object(value: unknown) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

async function readBytes(filename: string, limit: number) {
  const file = await open(filename, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error('Invalid browser import file');
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > stat.size) throw new Error('Browser import file changed while reading');
    return buffer.subarray(0, offset);
  } finally {
    await file.close();
  }
}

async function readText(filename: string, limit: number) {
  return new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(filename, limit));
}

function csv(input: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let closed = false;
  for (let index = 0; index < input.length; index++) {
    const ch = input[index];
    if (quoted) {
      if (ch === '"' && input[index + 1] === '"') { field += '"'; index++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else field += ch;
    } else if (ch === ',' || ch === '\r' || ch === '\n') {
      row.push(field);
      field = '';
      closed = false;
      if (row.length > 32) throw new Error('Too many browser import columns');
      if (ch !== ',') {
        if (ch === '\r' && input[index + 1] === '\n') index++;
        if (row.some(Boolean)) rows.push(row);
        if (rows.length > maxRows + 1) throw new Error('Too many browser import rows');
        row = [];
      }
    } else if (closed) throw new Error('Invalid browser import CSV');
    else if (ch === '"') {
      if (field) throw new Error('Invalid browser import CSV');
      quoted = true;
    } else field += ch;
  }
  if (quoted || row.length > 31) throw new Error('Invalid browser import CSV');
  if (row.length || field || closed) rows.push([...row, field]);
  if (rows.length > maxRows + 1) throw new Error('Too many browser import rows');
  return rows;
}

function loginOrigin(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return;
  const address = webAddress(value);
  if (address && (address.startsWith('https:') || isLoopback(address))) return new URL(address).origin;
}

function parseCredential(value: unknown): Credential | undefined {
  const input = object(value);
  if (!input) return;
  const origin = loginOrigin(input.origin);
  const { username, password } = input;
  if (!origin || typeof username !== 'string' || username.length > 512 || /[\p{Cc}]/u.test(username) ||
    typeof password !== 'string' || !password.length || password.length > 4096 || /[\p{Cc}]/u.test(password)) return;
  return { origin, username, password };
}

export function parseBrowserPasswords(input: string) {
  const [header = [], ...records] = csv(input);
  const names = header.map(name => name.trim().toLowerCase());
  const indexes = ['url', 'username', 'password'].map(name => names.indexOf(name));
  if (indexes.some(index => index < 0) || new Set(names).size !== names.length)
    throw new Error('Expected a Chromium password export');
  const [url, username, password] = indexes;
  const entries = records.flatMap(row => {
    const entry = parseCredential({ origin: row[url], username: row[username], password: row[password] });
    return entry ? [entry] : [];
  });
  return { entries, skipped: records.length - entries.length };
}

function cookieRows(input: string): unknown[] {
  const raw: unknown = JSON.parse(input);
  const rows: unknown = Array.isArray(raw) ? raw : object(raw)?.cookies;
  if (!Array.isArray(rows) || rows.length > maxRows) throw new Error('Expected a cookie export');
  return rows;
}

function cookieDetails(raw: unknown, location: URL): Electron.CookiesSetDetails | undefined {
  const cookie = object(raw);
  if (!cookie) return;
  const { name, value, domain, path = '/', secure, httpOnly, partitionKey, partitioned, hostOnly, session } = cookie;
  if (typeof name !== 'string' || !/^[!#$%&'*+\-.^_\u0060|~0-9A-Za-z]+$/.test(name) ||
      typeof value !== 'string' || /[\p{Cc};]/u.test(value) || Buffer.byteLength(name + value) > 4096 ||
      typeof domain !== 'string' || domain.replace(/^\./, '').toLowerCase() !== location.hostname ||
      typeof path !== 'string' || !path.startsWith('/') || path.length > 1024 || /[\\\p{Cc};]/u.test(path) ||
      (secure !== undefined && typeof secure !== 'boolean') || (httpOnly !== undefined && typeof httpOnly !== 'boolean') ||
      (hostOnly !== undefined && typeof hostOnly !== 'boolean') || (session !== undefined && typeof session !== 'boolean') ||
      partitionKey != null || partitioned === true) return;
  const rawSameSite = cookie.sameSite == null ? 'unspecified' :
    typeof cookie.sameSite === 'string' ? cookie.sameSite.toLowerCase() : '';
  const sameSite = rawSameSite === 'none' ? 'no_restriction' : rawSameSite;
  if (sameSite !== 'unspecified' && sameSite !== 'no_restriction' && sameSite !== 'lax' && sameSite !== 'strict') return;
  if (secure && location.protocol !== 'https:' && !isLoopback(location.href)) return;
  const rawExpiry = cookie.expirationDate ?? cookie.expires;
  if (rawExpiry !== undefined && (typeof rawExpiry !== 'number' || !Number.isFinite(rawExpiry))) return;
  const expiry = session !== true && typeof rawExpiry === 'number' && rawExpiry !== -1 ? rawExpiry : undefined;
  if (expiry !== undefined && expiry <= Date.now() / 1000) return;
  return {
    url: location.origin + '/', name, value, path, secure: secure === true, httpOnly: httpOnly === true, sameSite,
    ...(hostOnly !== true && domain.startsWith('.') && { domain: '.' + location.hostname }),
    ...(expiry !== undefined && { expirationDate: expiry }),
  };
}

export function parseBrowserCookies(input: string, url: string) {
  const rows = cookieRows(input);
  const location = new URL(url);
  const entries = rows.flatMap(row => {
    const entry = cookieDetails(row, location);
    return entry ? [entry] : [];
  });
  return { entries, skipped: rows.length - entries.length };
}

function secureStorage() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
}

async function loadCredentials(filename: string) {
  let raw: unknown;
  try { raw = JSON.parse(await readText(filename, maxVaultBytes)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (!Array.isArray(raw) || raw.length > maxRows) throw new Error('Invalid saved browser logins');
  const identities = new Set<string>();
  return raw.map((item: unknown): SavedCredential => {
    const entry = object(item);
    const id = entry?.id;
    const origin = entry?.origin;
    const encrypted = entry?.encrypted;
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/u.test(id) || identities.has(id) ||
        typeof origin !== 'string' || loginOrigin(origin) !== origin || typeof encrypted !== 'string' ||
        encrypted.length > 36000 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encrypted))
      throw new Error('Invalid saved browser login');
    identities.add(id);
    return { id, origin, encrypted };
  });
}

function decrypt(entry: SavedCredential) {
  try {
    const value = object(JSON.parse(safeStorage.decryptString(Buffer.from(entry.encrypted, 'base64'))));
    if (value?.id !== entry.id || value.origin !== entry.origin || value.kind !== storageFile) return;
    return parseCredential(value);
  } catch { return; }
}

function updateRecords(source: readonly SavedCredential[], credentials: readonly Credential[]) {
  const indexed = new Map<string, SavedCredential>();
  for (const row of source) {
    const login = decrypt(row);
    if (!login) throw new Error('Could not decrypt a saved browser login');
    indexed.set(JSON.stringify([login.origin, login.username]), row);
  }
  const updated = new Set<string>();
  for (const login of credentials) {
    const key = JSON.stringify([login.origin, login.username]);
    if (!indexed.has(key) && indexed.size >= maxRows) continue;
    const id = indexed.get(key)?.id ?? randomUUID();
    const encrypted = safeStorage.encryptString(JSON.stringify({ ...login, id, kind: storageFile })).toString('base64');
    indexed.set(key, { id, origin: login.origin, encrypted });
    updated.add(key);
  }
  return { records: [...indexed.values()], imported: updated.size };
}

// This function executes in Chromium's isolated world, without any preload or IPC.
function fillFields(locationHref: string, timeOrigin: number, origin: string, username: string, password: string) {
  if (location.href !== locationHref || location.origin !== origin || performance.timeOrigin !== timeOrigin) return false;
  const visible = (field: HTMLInputElement) => {
    const rect = field.getBoundingClientRect();
    return !field.disabled && !field.readOnly && rect.width > 0 && rect.height > 0 && rect.left < innerWidth &&
      rect.top < innerHeight && rect.right > 0 && rect.bottom > 0 && getComputedStyle(field).visibility === 'visible';
  };
  const passwords = [...document.querySelectorAll<HTMLInputElement>('input[type=password]')]
    .filter(field => visible(field) && field.autocomplete !== 'new-password');
  if (passwords.length !== 1 || passwords[0].value) return false;
  const [field] = passwords;
  const form = field.form;
  if (!form || new URL(form.action, location.href).origin !== origin) return false;
  const candidates = [...form.querySelectorAll<HTMLInputElement>('input')]
    .filter(input => ['text', 'email', 'tel'].includes(input.type) && visible(input) &&
      !!(input.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING));
  const account = candidates.find(input => input.autocomplete === 'username') ?? candidates.at(-1);
  if ((username && !account) || (account?.value && account.value !== username)) return false;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!set) return false;
  const fillAccount = account && username && !account.value ? account : undefined;
  if (fillAccount) set.call(fillAccount, username);
  set.call(field, password);
  for (const input of [fillAccount, field]) {
    if (input) input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return true;
}

export function connectBrowserImport({ win, listen, credentialDirectory, profiles, importHistory, current, language }: Context) {
  const vault = (profile: string) => resolve(credentialDirectory(profile), storageFile);
  let picking = false;
  let filling = false;
  let saving = false;

  function claim(input: unknown) {
    const data = object(input);
    const url = webAddress(data?.url);
    const target = current();
    if (!data || !url || !target || data.tabId !== target.id || data.revision !== target.revision ||
      win.isDestroyed() || target.web.isDestroyed() || target.web.getURL() !== url) return;
    const valid = () => {
      const now = current();
      return !!now && now.id === target.id && now.web === target.web && now.document === target.document &&
        now.revision === target.revision && !win.isDestroyed() && !target.web.isDestroyed() && target.web.getURL() === url;
    };
    return { data, url, target, valid, file: vault(target.profile) };
  }

  async function savePasswords(file: string, input: string, valid: () => boolean): Promise<BrowserImportResult> {
    if (!secureStorage() || saving) return empty('unavailable');
    saving = true;
    try {
      const source = parseBrowserPasswords(input);
      const { records, imported } = updateRecords(await loadCredentials(file), source.entries);
      const skipped = source.skipped + source.entries.length - imported;
      if (imported) {
        const content = JSON.stringify(records);
        if (Buffer.byteLength(content) > maxVaultBytes) return empty('invalid');
        await writeDocument(file, content, valid);
      }
      return { status: 'complete', imported, skipped };
    } finally {
      saving = false;
    }
  }

  async function importHistorySnapshot(data: Uint8Array, valid: () => boolean, journal?: Uint8Array): Promise<BrowserImportResult> {
    const rows = await readChromiumHistory(data, journal);
    if (!valid()) return empty('unavailable');
    const imported = await importHistory(rows, valid);
    return { status: 'complete', imported, skipped: rows.length - imported };
  }

  listen(BrowserImportChannel.HistorySources, async (input): Promise<BrowserHistorySource[]> => {
    const owner = claim(input);
    if (!owner) return [];
    const sources = await listBrowserHistorySources();
    return owner.valid() ? sources : [];
  });
  listen(BrowserImportChannel.OpenPasswordManager, input => {
    const owner = claim(input);
    return owner ? launchChrome('chrome://password-manager/settings') : false;
  });

  listen(BrowserImportChannel.Import, async (input): Promise<BrowserImportResult> => {
    const owner = claim(input);
    const kind = owner?.data.kind;
    if (!owner || picking || (kind !== BrowserImportKind.Passwords && kind !== BrowserImportKind.Cookies &&
      kind !== BrowserImportKind.History))
      return empty('unavailable');
    const { sourceId } = owner.data;
    const history = kind === BrowserImportKind.History;
    if (sourceId !== undefined && (!history || typeof sourceId !== 'string' || sourceId.length > 64))
      return empty('invalid');
    picking = true;
    try {
      const passwords = kind === BrowserImportKind.Passwords;
      if (typeof sourceId === 'string') {
        const source = await readInstalledBrowserHistory(sourceId);
        if (!source || !owner.valid()) return empty('unavailable');
        return await importHistorySnapshot(source.data, owner.valid, source.journal);
      }
      if (passwords && !secureStorage()) return empty('unavailable');
      const selected = await dialog.showOpenDialog(win, {
        title: language() === 'zh' ?
          (history ? '选择 Chromium History 文件' : passwords ? '选择密码导出文件' : '选择 Cookie 导出文件') :
          (history ? 'Choose the Chromium History file' : passwords ? 'Choose a password export' : 'Choose a cookie export'),
        ...(history ? {} : { filters: passwords ? [{ name: 'CSV', extensions: ['csv'] }] : [{ name: 'JSON', extensions: ['json'] }] }),
        properties: ['openFile', 'dontAddToRecent'],
      });
      if (selected.canceled) return empty('canceled');
      const [selectedFile] = selected.filePaths;
      if (!selectedFile || !owner.valid()) return empty('unavailable');
      if (history) return await importHistorySnapshot(await readBytes(selectedFile, maxHistoryBytes), owner.valid);
      const source = await readText(selectedFile, maxInputBytes);
      if (!owner.valid()) return empty('unavailable');
      if (passwords) return await savePasswords(owner.file, source, owner.valid);
      const { entries, skipped } = parseBrowserCookies(source, owner.url);
      const browserSession = owner.target.web.session;
      let imported = 0;
      for (const cookie of entries) {
        if (!owner.valid()) break;
        try { await browserSession.cookies.set(cookie); imported++; } catch { /* Chromium rejected this cookie. */ }
      }
      return { status: 'complete', imported, skipped: skipped + entries.length - imported };
    } catch {
      return empty(sourceId === undefined ? 'invalid' : 'unavailable');
    } finally {
      picking = false;
    }
  });
  listen(BrowserImportChannel.Accounts, async input => {
    const owner = claim(input);
    const origin = loginOrigin(owner?.url);
    if (!owner || !origin || !secureStorage()) return [];
    try {
      const records = await loadCredentials(owner.file);
      if (!owner.valid()) return [];
      return records.flatMap((row): BrowserSavedLogin[] => {
        const login = row.origin === origin ? decrypt(row) : undefined;
        return login ? [{ id: row.id, username: login.username }] : [];
      });
    } catch { return []; }
  });
  listen(BrowserImportChannel.Fill, async input => {
    const owner = claim(input);
    const origin = loginOrigin(owner?.url);
    if (!owner || !origin || typeof owner.data.id !== 'string' || !secureStorage() || saving || filling) return false;
    filling = true;
    try {
      const records = await loadCredentials(owner.file);
      const row = records.find(record => record.origin === origin && record.id === owner.data.id);
      const login = row && decrypt(row);
      const web = owner.target.web;
      if (!login || !owner.valid()) return false;
      const timeOrigin: unknown = await web.executeJavaScriptInIsolatedWorld(fillWorld, [{ code: 'performance.timeOrigin' }]);
      if (typeof timeOrigin !== 'number' || !owner.valid()) return false;
      const args = [owner.url, timeOrigin, origin, login.username, login.password].map(value => JSON.stringify(value)).join(',');
      return await web.executeJavaScriptInIsolatedWorld(fillWorld, [{ code: '(' + fillFields.toString() + ')(' + args + ')' }]) === true &&
        owner.valid();
    } catch { return false; }
    finally { filling = false; }
  });
  return {
    async offerPassword(profile: string, data: unknown, current: () => boolean, signal: AbortSignal) {
      const login = parseCredential(data);
      if (!login || !secureStorage() || saving || picking || filling || !current() || signal.aborted) return;
      saving = true;
      try {
        const file = vault(profile);
        const records = await loadCredentials(file);
        if (!current() || signal.aborted) return;
        const unchanged = records.some(entry => {
          if (entry.origin !== login.origin) return false;
          const existing = decrypt(entry);
          return existing?.username === login.username && existing.password === login.password;
        });
        if (unchanged) return;
        const zh = language() === 'zh';
        const { response } = await dialog.showMessageBox(win, {
          type: 'question', title: zh ? '浏览器登录资料' : 'Browser sign-in',
          message: zh ? '保存此网站的登录密码？' : 'Save the password for this website?',
          detail: login.origin, buttons: zh ? ['保存', '取消'] : ['Save', 'Cancel'],
          defaultId: 1, cancelId: 1, noLink: true, signal,
        });
        if (response !== 0 || !current() || signal.aborted) return;
        const result = updateRecords(records, [login]);
        const content = JSON.stringify(result.records);
        if (result.imported && Buffer.byteLength(content) <= maxVaultBytes)
          await writeDocument(file, content, () => current() && !signal.aborted);
      } catch {
        // A failed browser credential offer must not expose form data or interrupt sign-in.
      } finally {
        saving = false;
      }
    },
    async clearPasswords() {
      if (saving || picking || filling) throw new Error('Browser logins are in use');
      saving = true;
      try {
        for (const file of new Set(profiles().map(vault))) await writeDocument(file, '[]');
      }
      finally { saving = false; }
    },
  };
}
