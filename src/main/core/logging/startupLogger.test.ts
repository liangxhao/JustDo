import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { PRODUCT_NAME } from '../../../shared/productMetadata';

const appState = vi.hoisted(() => ({
  userData: '',
  installation: '',
  packaged: false,
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return appState.packaged;
    },
    getPath: (name: string) =>
      name === 'logs' ? path.join(appState.userData, 'logs') : appState.userData,
    getAppPath: () => appState.installation,
  },
}));

vi.mock('electron-log/main', async () => {
  // Exercise the real electron-log routing while keeping Electron and all
  // filesystem paths isolated from the user's application data.
  const { createRequire } = await import('module');
  const nodeLog = createRequire(import.meta.url)('electron-log/node');
  return { default: nodeLog.create({ logId: 'startup-logger-behavior-test' }) };
});

const consoleMethods = {
  log: console.log,
  error: console.error,
  warn: console.warn,
  info: console.info,
  debug: console.debug,
};
const actualExecPath = process.execPath;
let root: string;

beforeEach(() => {
  vi.resetModules();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-startup-logs-'));
  appState.userData = path.join(root, '用户 数据');
  appState.installation = path.join(root, '安装 目录');
  appState.packaged = false;
  for (const method of Object.keys(consoleMethods) as Array<keyof typeof consoleMethods>) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

afterEach(async () => {
  const { managedLogs } = await import('./logMaintenance');
  managedLogs.stop();
  vi.restoreAllMocks();
  Object.assign(console, consoleMethods);
  process.execPath = actualExecPath;
  fs.rmSync(root, { recursive: true, force: true });
});

test('writes real daily logs to user data with the complete startup error and dynamic product name', async () => {
  const logger = await import('./logger');
  logger.initLogger();
  const error = Object.assign(new Error('Cannot create the application database'), {
    code: 'EACCES',
    syscall: 'open',
    path: path.join(appState.userData, 'justdo.sqlite'),
    cause: new Error('Underlying filesystem write failed'),
  });
  console.error('[AppInitialization] Startup failed:', error);

  const file = logger.getLogFilePath();
  const content = fs.readFileSync(file, 'utf8');
  expect(path.dirname(file)).toBe(path.join(appState.userData, 'logs'));
  expect(content).toContain(`${PRODUCT_NAME} started`);
  expect(content).toContain(error.stack);
  for (const frame of error.cause.stack?.split('\n') ?? []) {
    expect(content).toContain(frame.trim());
  }
  expect(content).toContain('EACCES');
  expect(content).toContain('justdo.sqlite');
  expect(fs.existsSync(path.join(appState.installation, 'logs'))).toBe(false);
});

test('keeps packaged startup errors in the console until the user log directory becomes writable', async () => {
  fs.writeFileSync(appState.userData, 'preserve this file');
  appState.packaged = true;
  process.execPath = path.join(appState.installation, `${PRODUCT_NAME}.exe`);
  const output = vi.mocked(console.error);
  const logger = await import('./logger');
  expect(() => logger.initLogger()).not.toThrow();
  const error = new Error('Failed to initialize user data');
  logger.log.error('[AppInitialization] Startup failed:', error);
  const consoleOutput = output.mock.calls.flat().join('\n');
  expect(consoleOutput).toContain('Unable to persist logs');
  expect(consoleOutput).toMatch(/ENOTDIR|EEXIST/);
  expect(consoleOutput).toContain(error.stack);
  expect(fs.readFileSync(appState.userData, 'utf8')).toBe('preserve this file');
  expect(fs.existsSync(path.join(appState.installation, 'logs'))).toBe(false);

  fs.unlinkSync(appState.userData);
  logger.log.error('[AppInitialization] Retrying the real operation:', error);
  expect(fs.readFileSync(logger.getLogFilePath(), 'utf8')).toContain(error.stack);
  expect(path.dirname(logger.getLogFilePath())).toBe(path.join(appState.userData, 'logs'));
});

test('a retention directory read failure is logged and never interrupts initialization', async () => {
  const warnings = vi.mocked(console.warn);
  const actualReadDirectory = fs.readdirSync.bind(fs);
  vi.spyOn(fs, 'readdirSync').mockImplementation((...args: Parameters<typeof fs.readdirSync>) => {
    if (String(args[0]) === path.join(appState.userData, 'logs')) {
      throw Object.assign(new Error('Permission denied enumerating logs'), { code: 'EACCES' });
    }
    return actualReadDirectory(...args);
  });
  const logger = await import('./logger');
  expect(() => logger.initLogger()).not.toThrow();

  expect(warnings.mock.calls.some(call =>
    call.some(value => value instanceof Error && value.message === 'Permission denied enumerating logs'),
  )).toBe(true);
  expect(() => logger.getRecentMainLogEntries()).not.toThrow();
});

test('keeps installation logs untouched when all user log files fail during runtime', async () => {
  const output = vi.mocked(console.error);
  const logger = await import('./logger');
  logger.initLogger();
  const primaryFile = logger.getLogFilePath();
  const installDirectory = path.join(appState.installation, 'logs');
  const installLog = path.join(installDirectory, 'main-2000-01-01.log');
  fs.mkdirSync(installDirectory, { recursive: true });
  fs.writeFileSync(installLog, 'Existing installation log');
  fs.utimesSync(installLog, new Date(0), new Date(0));
  const actualAppend = fs.appendFileSync.bind(fs);
  vi.spyOn(fs, 'appendFileSync').mockImplementation(
    (...args: Parameters<typeof fs.appendFileSync>) => {
      if (path.dirname(String(args[0])) === path.dirname(primaryFile)) {
        throw Object.assign(new Error('Disk became full'), { code: 'ENOSPC' });
      }
      return actualAppend(...args);
    },
  );
  logger.log.error('[AppInitialization] Disk write failed:', new Error('Real operation failed'));

  const consoleOutput = output.mock.calls.flat().join('\n');
  expect(consoleOutput).toContain('Real operation failed');
  expect(consoleOutput).toContain('ENOSPC');
  expect(consoleOutput).toContain(primaryFile.replace(/\.log$/, '.3.log'));
  expect(fs.readdirSync(installDirectory)).toEqual([path.basename(installLog)]);
  expect(fs.readFileSync(installLog, 'utf8')).toBe('Existing installation log');
  expect(logger.getRecentMainLogEntries(true).map(entry => entry.filePath)).toEqual([primaryFile]);
});

test('moves past locked numbered files and returns to the daily file on the next UTC day', async () => {
  const today = new Date();
  const now = vi.spyOn(Date, 'now').mockReturnValue(today.getTime());
  const logger = await import('./logger');
  logger.initLogger();
  const primaryFile = logger.getLogFilePath();
  const numberedFiles = [1, 2, 3].map(number => primaryFile.replace(/\.log$/, `.${number}.log`));
  const lastNumberedFile = numberedFiles[2];
  const lockedFiles = new Set([primaryFile]);
  const originalContents = fs.readFileSync(primaryFile, 'utf8');
  const actualAppend = fs.appendFileSync.bind(fs);
  vi.spyOn(fs, 'appendFileSync').mockImplementation(
    (...args: Parameters<typeof fs.appendFileSync>) => {
      if (lockedFiles.has(String(args[0]))) {
        throw Object.assign(new Error('Log is open in another application'), { code: 'EBUSY' });
      }
      return actualAppend(...args);
    },
  );

  for (const [index, file] of numberedFiles.entries()) {
    const record = `Record written after lock ${index + 1}`;
    console.log(`[OpenClaw stdout] ${record}`);
    expect(logger.getLogFilePath()).toBe(file);
    const content = fs.readFileSync(file, 'utf8');
    expect(content).toMatch(/Log write failed[^\r\n]+EBUSY/);
    expect(content).toContain(record);
    if (file !== lastNumberedFile) lockedFiles.add(file);
  }
  console.log('[OpenClaw stdout] Next record while still locked');

  expect(fs.readFileSync(primaryFile, 'utf8')).toBe(originalContents);
  const numberedContents = fs.readFileSync(lastNumberedFile, 'utf8');
  expect(numberedContents.match(/Log write failed/g)).toHaveLength(1);
  expect(numberedContents).toContain('Next record while still locked');
  expect(fs.existsSync(path.join(appState.installation, 'logs'))).toBe(false);
  const legacyBackup = primaryFile.replace(/\.log$/, '.recovery.old.log');
  fs.writeFileSync(legacyBackup, 'Previous recovery record');
  expect(logger.getRecentMainLogEntries()).toEqual(
    expect.arrayContaining([...numberedFiles, legacyBackup].map(filePath => ({
      archiveName: path.basename(filePath),
      filePath,
    }))),
  );

  const actualStat = fs.lstatSync.bind(fs);
  const stat = vi.spyOn(fs, 'lstatSync').mockImplementation(
    (...args: Parameters<typeof fs.lstatSync>) => {
      if (String(args[0]) === primaryFile) {
        throw Object.assign(new Error('Cannot read daily log metadata'), { code: 'EACCES' });
      }
      return actualStat(...args);
    },
  );
  expect(logger.getRecentMainLogEntries(true).map(entry => entry.filePath)).toEqual([
    ...numberedFiles,
    legacyBackup,
  ]);
  stat.mockRestore();
  const beforeRollover = fs.readFileSync(lastNumberedFile, 'utf8');

  const tomorrow = new Date(today);
  tomorrow.setUTCHours(24, 0, 0, 0);
  now.mockReturnValue(tomorrow.getTime());
  console.log('[OpenClaw stdout] First record on the next UTC day');

  const nextFile = path.join(
    path.dirname(primaryFile),
    `main-${tomorrow.toISOString().slice(0, 10)}.log`,
  );
  expect(logger.getLogFilePath()).toBe(nextFile);
  expect(fs.readFileSync(nextFile, 'utf8')).toContain('First record on the next UTC day');
  expect(fs.readFileSync(lastNumberedFile, 'utf8')).toBe(beforeRollover);
});

test('masks credentials in persisted failures while retaining their diagnostic stack frames', async () => {
  const logger = await import('./logger');
  logger.initLogger();
  const error = new Error('Gateway refused authorization: Bearer credential-value');
  console.error('[AppInitialization] Startup failed:', error);
  const content = fs.readFileSync(logger.getLogFilePath(), 'utf8');

  expect(content).toContain('[REDACTED]');
  expect(content).not.toContain('credential-value');
  expect(content).toContain('startupLogger.test.ts');
});

test('preserves the original failure in a numbered log when rotation is locked, without growing the full file', async () => {
  const directory = path.join(appState.userData, 'logs');
  fs.mkdirSync(directory, { recursive: true });
  const primary = path.join(directory, `main-${new Date().toISOString().slice(0, 10)}.log`);
  fs.writeFileSync(primary, '');
  fs.truncateSync(primary, 81 * 1024 * 1024);
  const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
    throw Object.assign(new Error('Log is open in another application'), { code: 'EBUSY' });
  });
  const logger = await import('./logger');
  expect(() => logger.initLogger()).not.toThrow();
  const error = new Error('Original startup failure must survive rotation');
  console.error('[AppInitialization] Startup failed:', error);

  const content = fs.readFileSync(logger.getLogFilePath(), 'utf8');
  expect(logger.getLogFilePath()).toBe(primary.replace(/\.log$/, '.1.log'));
  expect(content).toContain('Log is open in another application');
  expect(content).toContain('EBUSY');
  expect(content).toContain(error.stack);
  expect(fs.statSync(primary).size).toBe(81 * 1024 * 1024);
  expect(rename).toHaveBeenCalledTimes(1);
});
