import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { type BigIntStats,constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import JSON5 from 'json5';
import { findNodeAtLocation, type Node, type ParseError,parseTree } from 'jsonc-parser';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { restrictCredentialDirectory } from '../openclaw/config/models/providerSecretFile';
import { resolveBundledNodeRuntimePaths } from '../openclaw/runtime/launch/bundledNodeRuntime';
import { assertCanonicalDirectory } from '../storage/relocationState';

const CONFIG_FILENAME = 'openclaw.json';
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_PREFIX_LENGTH = 4096;

export type ConfigurationRepairCandidate = {
  filename: string;
  source: Buffer;
  replacement: Buffer;
  fingerprint: string;
  code: RepairFindingCode;
};

type ConfigurationInspection = {
  finding?: RepairFindingCode;
  candidate?: ConfigurationRepairCandidate;
};
type ConfigurationRoot = Record<string, unknown>;
type NativeValidation = 'valid' | 'invalid' | 'unavailable';

function isRecord(value: unknown): value is ConfigurationRoot {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseConfig(text: string): ConfigurationRoot | undefined {
  try {
    const result: unknown = JSON5.parse(text);
    return isRecord(result) ? result : undefined;
  } catch {
    return undefined;
  }
}

function hasInclude(root: ConfigurationRoot): boolean {
  const pending: unknown[] = [root];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item);
    } else if (isRecord(value)) {
      if (Object.hasOwn(value, '$include')) return true;
      for (const item of Object.values(value)) pending.push(item);
    }
  }
  return false;
}

function hasSingleProperty(node: Node | undefined, name: string): boolean {
  return node?.children?.filter(property => property.children?.[0]?.value === name).length === 1;
}

function replaceLegacyBinding(text: string, config: ConfigurationRoot): string | undefined {
  if (!isRecord(config.gateway) || config.gateway.bind !== 'localhost') return undefined;
  const bom = text.startsWith('\uFEFF') ? 1 : 0;
  const errors: ParseError[] = [];
  const tree = parseTree(text.slice(bom), errors, { allowTrailingComma: true });
  const gateway = tree && findNodeAtLocation(tree, ['gateway']);
  const binding = gateway && findNodeAtLocation(gateway, ['bind']);
  if (
    errors.length || !hasSingleProperty(tree, 'gateway') || !hasSingleProperty(gateway, 'bind') ||
    binding?.type !== 'string' || binding.value !== 'localhost'
  ) {
    return undefined;
  }
  const start = binding.offset + bom;
  const replacement = `${text.slice(0, start)}"loopback"${text.slice(start + binding.length)}`;
  const expected = { ...config, gateway: { ...config.gateway, bind: 'loopback' } };
  return isDeepStrictEqual(parseConfig(replacement), expected) ? replacement : undefined;
}

function recoverObjectSuffix(text: string): string | undefined {
  // Use only a complete root on its own line after plain-text contamination.
  // A leading JSON fragment or configuration syntax is evidence of lost authored data.
  const offset = text.search(/^[\t ]*\{/m);
  if (offset < 1 || offset > MAX_PREFIX_LENGTH) return undefined;
  const prefix = text.slice(0, offset).trim();
  if (!/^[\p{L}\p{M}\p{N}._\- \t\r\n]+$/u.test(prefix)) return undefined;
  return text.slice(offset);
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.nlink === 1n && right.nlink === 1n &&
    left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

async function readConfiguration(filename: string): Promise<Buffer> {
  const directory = path.dirname(filename);
  assertCanonicalDirectory(directory);
  const before = await lstat(filename, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > MAX_CONFIG_BYTES) {
    throw new Error('Unsupported configuration file identity.');
  }
  const file = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let cursor = 0;
    while (cursor < buffer.length) {
      const { bytesRead } = await file.read(buffer, cursor, buffer.length - cursor, cursor);
      if (bytesRead === 0) break;
      cursor += bytesRead;
    }
    const opened = await file.stat({ bigint: true });
    assertCanonicalDirectory(directory);
    const after = await lstat(filename, { bigint: true });
    if (cursor !== Number(before.size) || !sameFile(before, opened) || !sameFile(opened, after)) {
      throw new Error('Configuration file changed during inspection.');
    }
    return buffer.subarray(0, cursor);
  } finally {
    await file.close();
  }
}

function runNativeValidation(
  executable: string,
  entry: string,
  runtimeRoot: string,
  directory: string,
  filename: string,
): Promise<NativeValidation> {
  return new Promise(resolve => {
    execFile(executable, [
      '--permission',
      `--allow-fs-read=${runtimeRoot}`,
      `--allow-fs-read=${directory}`,
      entry,
      'config',
      'validate',
      '--json',
    ], {
      cwd: directory,
      env: {
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        USERPROFILE: directory,
        APPDATA: directory,
        LOCALAPPDATA: directory,
        TEMP: directory,
        TMP: directory,
        PATH: path.dirname(executable),
        NODE_DISABLE_COMPILE_CACHE: '1',
        NO_COLOR: '1',
        OPENCLAW_HOME: directory,
        OPENCLAW_STATE_DIR: directory,
        OPENCLAW_CONFIG_PATH: filename,
        OPENCLAW_CONFIG_READONLY: '1',
        OPENCLAW_NO_RESPAWN: '1',
        OPENCLAW_NO_AUTO_UPDATE: '1',
        OPENCLAW_SUPERVISOR_MODE: 'external',
      },
      windowsHide: true,
      timeout: 20_000,
      maxBuffer: 2 ** 20,
      encoding: 'utf8',
    }, (error, stdout) => {
      if (error && error.code !== 1) return resolve('unavailable');
      try {
        const report: unknown = JSON.parse(stdout);
        if (!isRecord(report) || report.path !== filename) return resolve('unavailable');
        if (!error && report.valid === true) return resolve('valid');
        if (error && report.valid === false && Array.isArray(report.issues) && report.issues.length) {
          const [issue] = report.issues;
          // The CLI reports snapshot read failures as one root issue, even when the file parses.
          if (report.issues.length === 1 && isRecord(issue) && issue.path === '<root>' &&
              typeof issue.message === 'string' && issue.message.startsWith(`read failed at ${filename}:`)) {
            return resolve('unavailable');
          }
          return resolve('invalid');
        }
      } catch {
        // CLI output can contain configuration data. Only the closed verdict leaves this scope.
      }
      return resolve('unavailable');
    });
  });
}

async function validateConfiguration(
  runtimeRoot: string | undefined,
  config: string,
): Promise<NativeValidation> {
  if (!runtimeRoot || !path.isAbsolute(runtimeRoot)) return 'unavailable';
  let directory: string | undefined;
  let filename: string | undefined;
  try {
    const runtime = await realpath(runtimeRoot);
    // The Windows installer extracts the verified bare CLI and SDK into cfmind.
    // Use the same bundled Node identity check as regular installed startup.
    const executable = process.platform === 'win32' && path.basename(runtime).toLowerCase() === 'cfmind'
      ? resolveBundledNodeRuntimePaths({
          packaged: true,
          resourcesPath: path.dirname(runtime),
          appPath: '',
          platform: process.platform,
          arch: process.arch,
        }).executable
      : path.join(runtime, 'node-runtime', process.platform === 'win32' ? 'node.exe' : 'bin/node');
    const entry = path.join(runtime, 'openclaw.mjs');
    if (
      !(await lstat(executable)).isFile() || !(await lstat(entry)).isFile() ||
      await realpath(executable) !== executable || await realpath(entry) !== entry
    ) {
      return 'unavailable';
    }

    directory = await mkdtemp(path.join(await realpath(tmpdir()), 'repair-config-'));
    restrictCredentialDirectory(directory, { replaceWindowsAccess: true });
    filename = path.join(directory, CONFIG_FILENAME);
    await writeFile(filename, config, { flag: 'wx', mode: 0o600 });
    return await runNativeValidation(executable, entry, runtime, directory, filename);
  } catch {
    return 'unavailable';
  } finally {
    if (filename) await unlink(filename).catch((): void => {});
    if (directory) await rmdir(directory).catch((): void => {});
  }
}

export async function inspectRepairConfiguration(
  dataRoot: string,
  runtimeRoot?: string,
): Promise<ConfigurationInspection> {
  const filename = path.join(dataRoot, 'openclaw', 'state', CONFIG_FILENAME);
  let source: Buffer;
  try {
    source = await readConfiguration(filename);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? {}
      : { finding: RepairFindingCode.ConfigUnreadable };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source);
  } catch {
    return { finding: RepairFindingCode.ConfigInvalid };
  }

  const parsed = parseConfig(text);
  const replacementText = parsed ? replaceLegacyBinding(text, parsed) : recoverObjectSuffix(text);
  const selected = parsed ?? (replacementText ? parseConfig(replacementText) : undefined);
  if (!selected) return { finding: RepairFindingCode.ConfigInvalid };
  if (hasInclude(selected)) return { finding: RepairFindingCode.CheckUnavailable };

  const validation = await validateConfiguration(runtimeRoot, replacementText ?? text);
  if (validation === 'invalid') return { finding: RepairFindingCode.ConfigInvalid };
  if (!replacementText) {
    return validation === 'valid' ? {} : { finding: RepairFindingCode.CheckUnavailable };
  }
  const code = parsed ? RepairFindingCode.ConfigLegacyBinding : RepairFindingCode.ConfigRecoverablePrefix;
  if (validation !== 'valid') return { finding: code };
  const replacement = Buffer.from(replacementText);
  const fingerprint = createHash('sha256').update(code).update('\0').update(source)
    .update('\0').update(replacement).digest('hex');
  return { finding: code, candidate: { filename, source, replacement, fingerprint, code } };
}
