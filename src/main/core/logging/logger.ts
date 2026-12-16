import { appendMainLog, mainLogPaths, pruneMainLogs } from './log-maintenance.js';
import { redactLogText } from './log-redaction.js';

type Level = 'info' | 'warn' | 'error';
type Fields = Readonly<Record<string, string | number | boolean | null | undefined>>;

let directory: string | undefined;
let lastFile: string | undefined;
let cleanedDate: string | undefined;
let writeFailed = false;

export function initLogger(path: string) {
  directory ??= path;
}

function emit(level: Level, scope: string, message: string, fields?: Fields) {
  const now = new Date();
  const stamp = now.toISOString();
  const utcDate = stamp.slice(0, 10);
  const text = redactLogText(`[${scope}] ${message}${fields ? ' ' + JSON.stringify(fields) : ''}`)
    .replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const record = `[${stamp}] [${level}] ${text}`;
  if (directory) {
    const files = mainLogPaths(directory, utcDate);
    const candidates = lastFile && files.includes(lastFile) ? new Set([lastFile, ...files]) : files;
    for (const file of candidates) {
      try {
        appendMainLog(file, record + '\n');
      } catch {
        continue;
      }
      if (file !== files[0] && file !== lastFile) console.warn('[Logger] Writing to an alternate Main log');
      lastFile = file;
      writeFailed = false;
      if (cleanedDate !== utcDate) {
        cleanedDate = utcDate;
        try { pruneMainLogs(directory, now.getTime()); }
        catch { console.warn('[Logger] Could not prune expired Main logs'); }
      }
      if (level !== 'info') console[level](record);
      return;
    }
    if (!writeFailed) console.warn('[Logger] Main log files are unavailable');
    writeFailed = true;
  }
  console[level](record);
}

export const mainLog = {
  info: (scope: string, message: string, fields?: Fields) => emit('info', scope, message, fields),
  warn: (scope: string, message: string, fields?: Fields) => emit('warn', scope, message, fields),
  error: (scope: string, message: string, fields?: Fields) => emit('error', scope, message, fields),
};
