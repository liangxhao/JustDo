import path from 'node:path';

import { StartupCompatibilityErrorCode } from '../../shared/app/startup/versionPolicy';
import { STORAGE_SYSTEM_ERROR_CODES } from './storageStartupFailure';

const lockCodes = [
  'EBUSY', 'EAGAIN', 'ETXTBSY', 'EACCES', 'EPERM',
  'SQLITE_BUSY', 'SQLITE_BUSY_RECOVERY', 'SQLITE_BUSY_SNAPSHOT', 'SQLITE_BUSY_TIMEOUT',
  'SQLITE_LOCKED', 'SQLITE_LOCKED_SHAREDCACHE', 'SQLITE_LOCKED_VTAB',
] as const;

type RelocationLockCode = (typeof lockCodes)[number];

const fileCodes = new Set([
  ...lockCodes, ...STORAGE_SYSTEM_ERROR_CODES, 'SQLITE_FULL', 'SQLITE_READONLY', 'SQLITE_CANTOPEN',
]);
export const nativeRelocationSourceCodes = [
  'native-source-config', 'native-source-inventory', 'native-source-external',
  'native-source-changed',
  StartupCompatibilityErrorCode.NativeSchemaUnsupported,
];

export function isRelocationLockCode(code: unknown): code is RelocationLockCode {
  return typeof code === 'string' && lockCodes.includes(code as RelocationLockCode);
}

/** A worker can report an exact failing path, but cannot name a locking process. */
export const NATIVE_RELOCATION_FAILURE_DETAILS = String.raw`
const relocationFileCodes = new Set(${JSON.stringify([...fileCodes])});
function relocationNativeFailureDetails(error, roots, fallbackCode, fallbackPath) {
  const scoped = filename => typeof filename === 'string' && path.isAbsolute(filename) &&
    !/[\r\n\0]/u.test(filename) && roots.some(root => {
      const relative = path.relative(root, filename);
      return relative && !path.isAbsolute(relative) && relative !== '..' &&
        !relative.startsWith('..' + path.sep);
    });
  const pending = [error];
  const seen = new Set();
  let code = fallbackCode;
  while (pending.length && seen.size < 16) {
    const cause = pending.shift();
    if (!cause || typeof cause !== 'object' || seen.has(cause)) continue;
    seen.add(cause);
    const fileCode = relocationFileCodes.has(cause.code) ? cause.code
      : cause.code === 'ERR_SQLITE_ERROR' && Number.isSafeInteger(cause.errcode) &&
        cause.errcode > 0 && cause.errcode < 2 ** 31
        ? { 5: 'SQLITE_BUSY', 6: 'SQLITE_LOCKED', 8: 'SQLITE_READONLY', 13: 'SQLITE_FULL', 14: 'SQLITE_CANTOPEN' }[cause.errcode & 255] : undefined;
    if (fileCode) {
      code ??= fileCode;
      const filename = cause.path;
      if (scoped(filename)) return { code: fileCode, path: filename };
    }
    pending.push(cause.cause);
    if (Array.isArray(cause.errors)) pending.push(...cause.errors.slice(0, 16));
  }
  return code ? { code, ...(code === fallbackCode && scoped(fallbackPath) ? { path: fallbackPath } : {}) } : {};
}
`;

/** Recheck the IPC scope; the OS diagnostics owner separately admits the current file. */
export function decodeRelocationNativeFailure(
  message: string,
  receipt: Record<string, unknown>,
  roots: readonly string[],
  extraCodes: readonly string[] = [],
): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(message);
  if (typeof receipt.code !== 'string') return error;
  const isFileCode = fileCodes.has(receipt.code);
  if (!isFileCode && !extraCodes.includes(receipt.code)) return error;
  error.code = receipt.code;
  const filename = receipt.path;
  if (typeof filename === 'string' && path.isAbsolute(filename) && !/[\r\n\0]/u.test(filename) &&
      roots.some(root => {
        const relative = path.relative(root, filename);
        return relative && !path.isAbsolute(relative) &&
          relative !== '..' && !relative.startsWith(`..${path.sep}`);
      })) error.path = filename;
  return error;
}
