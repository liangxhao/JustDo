/**
 * Logger module using electron-log
 * Intercepts console.* methods and writes to file + console simultaneously.
 *
 * Log file locations:
 *   macOS:   ~/Library/Logs/<productName>/main-YYYY-MM-DD.log
 *   Windows: %APPDATA%/<productName>/logs/main-YYYY-MM-DD.log
 *   Linux:   ~/.config/<productName>/logs/main-YYYY-MM-DD.log
 *
 * Rotation policy:
 *   - A normal UTC daily file and up to three numbered alternatives
 *   - Bounded files, startup/runtime retention and a shared app-owned log budget
 *   - When no user log file is writable, output is kept in the console
 */

import { app } from 'electron';
import log from 'electron-log/main';
import fs from 'fs';
import path from 'path';
import { formatWithOptions } from 'util';

import { PRODUCT_NAME } from '../../../shared/productMetadata';
import {
  assertLogDirectory,
  getCurrentMainLogFileNames,
  isManagedLogFile,
  LOG_MAINTENANCE_POLICY,
  LogKind,
  managedLogs,
} from './logMaintenance';
import { redactLogText } from './logRedaction';

const originalConsole = {
  log: console.log.bind(console),
  error: console.error.bind(console),
  warn: console.warn.bind(console),
  info: console.info.bind(console),
  debug: console.debug.bind(console),
};

/** The destination of the last successful append. */
let lastLogFile: string | undefined;
let userLogDirectory: string | undefined;
let initialized = false;
let lastWriteFailure = '';

function getLastLogPath(fileNames: [string, ...string[]]): string | undefined {
  if (lastLogFile && fileNames.includes(path.basename(lastLogFile))) return lastLogFile;
}

function formatTimestamp(date: Date): string {
  const padded = (value: number, width = 2): string => String(value).padStart(width, '0');
  return `${date.getFullYear()}-${padded(date.getMonth() + 1)}-${padded(date.getDate())} ${padded(date.getHours())}:${padded(date.getMinutes())}:${padded(date.getSeconds())}.${padded(date.getMilliseconds(), 3)}`;
}

function describe(error: unknown): string {
  return redactLogText(
    formatWithOptions({ colors: false, depth: 5, maxStringLength: null }, error),
  );
}

function singleLine(text: string): string {
  return text.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
}

function persistLogRecord(line: string): void {
  const now = Date.now();
  const fileNames = getCurrentMainLogFileNames(now);
  const directory = userLogDirectory;
  const candidates = new Set([
    getLastLogPath(fileNames),
    ...(directory ? fileNames.map(fileName => path.join(directory, fileName)) : []),
  ]);
  const failures: string[] = [];
  for (const file of candidates) {
    if (!file) continue;
    const warning =
      failures.length > 0
        ? singleLine(`[Logger] Log write failed; continuing in ${file}: ${failures.join(' | ')}`)
        : '';
    try {
      const recovery = warning ? `[${formatTimestamp(new Date(now))}] [warn] ${warning}\n` : '';
      managedLogs.append(LogKind.Main, file, recovery + line, now);
    } catch (error) {
      failures.push(`${file}: ${describe(error)}`);
      continue;
    }
    lastLogFile = file;
    lastWriteFailure = '';
    if (warning) originalConsole.warn(warning);
    return;
  }
  const failure = singleLine(failures.join(' | '));
  if (failure !== lastWriteFailure) {
    originalConsole.error(
      '[Logger] Unable to persist logs in the user log directory:',
      failure,
    );
    lastWriteFailure = failure;
  }
  // Preserve direct electron-log calls in the console when all files are unavailable.
  originalConsole.error(line.trimEnd());
}

/**
 * Initialize logging system.
 * Must be called early in main process, before any console output.
 */
export function initLogger(): void {
  if (initialized) return;
  initialized = true;
  try {
    userLogDirectory =
      process.platform === 'darwin'
        ? app.getPath('logs')
        : path.join(app.getPath('userData'), 'logs');
  } catch (error) {
    originalConsole.warn('[Logger] Unable to resolve the user log directory:', error);
  }
  if (userLogDirectory) managedLogs.registerDirectory(userLogDirectory, LogKind.Main);
  try {
    const userData = app.getPath('userData');
    managedLogs.registerDirectory(path.join(userData, 'logs'), LogKind.Cowork);
    managedLogs.registerDirectory(path.join(userData, 'openclaw', 'logs'), LogKind.Gateway);
  } catch (error) {
    originalConsole.warn('[Logger] Unable to resolve auxiliary log directories:', error);
  }

  // electron-log caches a NullFile after an initial filesystem error and can
  // swallow later write errors. Use actual appends so a failed file can be
  // replaced by a writable candidate or surfaced to the console.
  log.transports.file.level = false;
  log.transports.console.level = false;
  log.transports.persistentFile = Object.assign(
    (message: Parameters<typeof log.transports.file>[0]) => {
      const text = redactLogText(
        formatWithOptions(
          { colors: false, depth: 5, maxArrayLength: null, maxStringLength: null },
          ...message.data,
        ),
      );
      const scope = message.scope ? `[${message.scope}] ` : '';
      persistLogRecord(`[${formatTimestamp(message.date)}] [${message.level}] ${scope}${text}\n`);
    },
    { level: 'debug' as const, transforms: [] },
  );

  // Intercept console.* methods so all existing console.log/error/warn
  // across 25+ files are automatically captured without any code changes.
  // electron-log correctly serializes Error objects (with stack traces),
  // unlike JSON.stringify which outputs '{}' for Error instances.
  console.log = (...args: unknown[]) => {
    originalConsole.log(...args);
    log.info(...args);
  };
  console.error = (...args: unknown[]) => {
    originalConsole.error(...args);
    log.error(...args);
  };
  console.warn = (...args: unknown[]) => {
    originalConsole.warn(...args);
    log.warn(...args);
  };
  console.info = (...args: unknown[]) => {
    originalConsole.info(...args);
    log.info(...args);
  };
  console.debug = (...args: unknown[]) => {
    originalConsole.debug(...args);
    log.debug(...args);
  };

  // Log startup marker
  log.info('='.repeat(60));
  log.info(`${PRODUCT_NAME} started (${process.platform} ${process.arch})`);
  log.info('='.repeat(60));
  // Start writing before cleanup; even directory enumeration can fail.
  managedLogs.start();
}

export const stopLogMaintenance = (): void => managedLogs.stop();

/**
 * Get today's log file path (for display / open-in-folder).
 */
export function getLogFilePath(): string {
  const fileNames = getCurrentMainLogFileNames();
  return (
    getLastLogPath(fileNames) ??
    path.join(userLogDirectory ?? path.join(app.getPath('userData'), 'logs'), fileNames[0])
  );
}

/**
 * Return archive entries for all daily main log files within the last 7 days.
 * Suitable for passing directly to exportLogsZip.
 */
export function getRecentMainLogEntries(
  includeAllRetained = false,
): Array<{ archiveName: string; filePath: string }> {
  const directory = userLogDirectory;
  if (!directory) return [];
  const cutoffMs = Date.now() - LOG_MAINTENANCE_POLICY.retentionMs;
  const entries: Array<{ archiveName: string; filePath: string }> = [];
  try {
    assertLogDirectory(directory);
    for (const file of fs.readdirSync(directory)) {
      if (!isManagedLogFile(LogKind.Main, file)) continue;
      const filePath = path.join(directory, file);
      try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || (!includeAllRetained && stat.mtimeMs < cutoffMs)) continue;
        entries.push({ archiveName: file, filePath });
      } catch (error) {
        console.warn('[Logger] Unable to include a log in the export:', filePath, error);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[Logger] Unable to enumerate logs for export:', directory, error);
    }
  }
  return entries.sort((a, b) => a.archiveName.localeCompare(b.archiveName));
}

/**
 * Log instance for direct usage if needed
 */
export { log };
