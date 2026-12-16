import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { type BigIntStats, constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import JSON5 from 'json5';
import { findNodeAtLocation, type Node, type ParseError, parseTree } from 'jsonc-parser';

import { RepairFindingCode } from '../../shared/app/repairMode';
import { restrictCredentialDirectory } from '../openclaw/config/models/providerSecretFile';
import { resolveBundledNodeRuntimePaths } from '../openclaw/runtime/launch/bundledNodeRuntime';
import { assertCanonicalDirectory } from '../storage/relocationState';

const CONFIG_FILENAME = 'openclaw.json';
export const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_PREFIX_LENGTH = 4096;
const NATIVE_REDACTED_VALUE = '__OPENCLAW_REDACTED__';
const NATIVE_ENV_REFERENCE = /(?<!\$)\$\{[A-Z_][A-Z0-9_]*(?::-[^${}]*)?\}/u;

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
  mcpServerName?: string;
  mcpField?: string;
  backupAt?: number;
};
type GatewayConfigRecoveryOptions = {
  replacementFile?: string;
  /** A backup already authorized and privately staged by the maintenance handoff. */
  replacementCode?: typeof RepairFindingCode.ConfigRestoreBackup;
  isolateOnly?: true;
};
type ConfigurationRoot = Record<string, unknown>;
type NativeValidation = { kind: 'valid' } | { kind: 'unavailable' } | { kind: 'invalid'; issuePaths: string[] };

export function resolveRepairConfigPath(dataRoot: string): string {
  return path.join(dataRoot, 'openclaw', 'state', CONFIG_FILENAME);
}

export function resolveNativeConfigBackupPath(dataRoot: string): string {
  return `${resolveRepairConfigPath(dataRoot)}.last-good`;
}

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

function walkConfig(root: unknown, predicate: (value: unknown) => boolean): boolean {
  const pending: unknown[] = [root];
  while (pending.length) {
    const value = pending.pop();
    if (predicate(value)) return true;
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item);
    } else if (isRecord(value)) {
      for (const item of Object.values(value)) pending.push(item);
    }
  }
  return false;
}

function hasInclude(root: ConfigurationRoot): boolean {
  return walkConfig(root, value => isRecord(value) && Object.hasOwn(value, '$include'));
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

function isolateMcpDefinition(text: string, config: ConfigurationRoot, issuePaths: string[]) {
  if (!isRecord(config.mcp) || !isRecord(config.mcp.servers) || !issuePaths.length) return undefined;
  const servers = config.mcp.servers;
  const names = Object.keys(servers);
  const nativePath = (name: string) => `mcp.servers.${name}`;
  const matchesPath = (issuePath: string, name: string) =>
    issuePath === nativePath(name) || issuePath.startsWith(`${nativePath(name)}.`);
  const implicatedName = names.find(name => matchesPath(issuePaths[0], name));
  if (!implicatedName || !/^[A-Za-z0-9_-]{1,128}$/u.test(implicatedName) ||
      !issuePaths.every(issue => matchesPath(issue, implicatedName)) ||
      names.some(name => name !== implicatedName && issuePaths.some(issue => matchesPath(issue, name)))) {
    return undefined;
  }
  // Gateway startup can resolve references unavailable to this isolated check.
  if (walkConfig(servers[implicatedName], value => typeof value === 'string' && NATIVE_ENV_REFERENCE.test(value))) {
    return undefined;
  }

  // Limit the edit to one unique source value. The whole candidate is then parsed and validated.
  const bom = text.startsWith('\uFEFF') ? 1 : 0;
  const errors: ParseError[] = [];
  const root = parseTree(text.slice(bom), errors, { allowTrailingComma: true });
  const mcp = root && findNodeAtLocation(root, ['mcp']);
  const serverMap = mcp && findNodeAtLocation(mcp, ['servers']);
  const definition = serverMap && findNodeAtLocation(serverMap, [implicatedName]);
  if (errors.length || !hasSingleProperty(root, 'mcp') || !hasSingleProperty(mcp, 'servers') ||
      !hasSingleProperty(serverMap, implicatedName) || !definition) return undefined;

  // A disable-only override also keeps a same-name extension definition from becoming active.
  const disabled = { enabled: false };
  if (isDeepStrictEqual(servers[implicatedName], disabled)) return undefined;
  const start = definition.offset + bom;
  const replacement = `${text.slice(0, start)}${JSON.stringify(disabled)}${text.slice(start + definition.length)}`;
  const expected = { ...config, mcp: { ...config.mcp, servers: { ...servers, [implicatedName]: disabled } } };
  if (!isDeepStrictEqual(parseConfig(replacement), expected)) return undefined;

  const field = issuePaths[0].slice(nativePath(implicatedName).length + 1).split('.')[0];
  const mcpField = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(field) ? field : undefined;
  return { replacement, mcpServerName: implicatedName, ...(mcpField ? { mcpField } : {}) };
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

function decodeConfiguration(source: Buffer): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source);
  } catch {
    return undefined;
  }
}

function decodeStandaloneRecoveryConfig(source: Buffer): string | undefined {
  const text = decodeConfiguration(source);
  if (text === undefined) return undefined;
  const parsed = parseConfig(text);
  if (!parsed || walkConfig(parsed, value => (typeof value === 'string' && value.includes(NATIVE_REDACTED_VALUE)) ||
      (isRecord(value) && Object.hasOwn(value, '$include')))) return undefined;
  return text;
}

async function readConfiguration(filename: string): Promise<{ bytes: Buffer; modifiedAt: number }> {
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
    return { bytes: buffer.subarray(0, cursor), modifiedAt: Number(after.mtimeMs) };
  } finally {
    await file.close();
  }
}

const STARTUP_SNAPSHOT_VALIDATION = `
import { pathToFileURL } from 'node:url';

const { readConfigFileSnapshot } = await import(pathToFileURL(process.argv[1]).href);
const snapshot = await readConfigFileSnapshot({ observe: false, isolateEnv: true, suppressFutureVersionWarning: true });
if (!snapshot.exists || snapshot.issues.some(issue => issue.errorCode === 'CONFIG_READ_FAILED')) {
  process.exitCode = 2;
} else {
  process.stdout.write(JSON.stringify({
    path: snapshot.path,
    valid: snapshot.valid,
    issues: snapshot.issues.map(({ path }) => ({ path })),
  }));
  if (!snapshot.valid) process.exitCode = 1;
}
`;

function runNativeValidation(
  executable: string,
  validatorArgs: readonly string[],
  runtimeRoot: string,
  directory: string,
  filename: string,
): Promise<NativeValidation> {
  return new Promise(resolve => {
    execFile(executable, [
      '--permission',
      `--allow-fs-read=${runtimeRoot}`,
      `--allow-fs-read=${directory}`,
      ...validatorArgs,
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
      if (error && error.code !== 1) return resolve({ kind: 'unavailable' });
      try {
        const report: unknown = JSON.parse(stdout);
        if (!isRecord(report) || report.path !== filename) return resolve({ kind: 'unavailable' });
        if (!error && report.valid === true) return resolve({ kind: 'valid' });
        if (error && report.valid === false && Array.isArray(report.issues) && report.issues.length) {
          const [issue] = report.issues;
          // The CLI reports snapshot read failures as one root issue, even when the file parses.
          if (report.issues.length === 1 && isRecord(issue) && issue.path === '<root>' &&
              typeof issue.message === 'string' && issue.message.startsWith(`read failed at ${filename}:`)) {
            return resolve({ kind: 'unavailable' });
          }
          const issuePaths = report.issues.every(item => isRecord(item) && typeof item.path === 'string')
            ? report.issues.map(item => item.path as string)
            : [];
          return resolve({ kind: 'invalid', issuePaths });
        }
      } catch {
        // Only the closed verdict leaves this scope.
      }
      return resolve({ kind: 'unavailable' });
    });
  });
}

async function validateConfiguration(
  runtimeRoot: string | undefined,
  config: string,
  mode: 'cli' | 'startup' = 'cli',
): Promise<NativeValidation> {
  if (!runtimeRoot || !path.isAbsolute(runtimeRoot)) return { kind: 'unavailable' };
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
    const entry = mode === 'startup'
      ? path.join(runtime, 'dist', 'plugin-sdk', 'health.js')
      : path.join(runtime, 'openclaw.mjs');
    if (
      !(await lstat(executable)).isFile() || !(await lstat(entry)).isFile() ||
      await realpath(executable) !== executable || await realpath(entry) !== entry
    ) {
      return { kind: 'unavailable' };
    }

    directory = await mkdtemp(path.join(await realpath(tmpdir()), 'repair-config-'));
    restrictCredentialDirectory(directory, { replaceWindowsAccess: true });
    filename = path.join(directory, CONFIG_FILENAME);
    await writeFile(filename, config, { flag: 'wx', mode: 0o600 });
    // Gateway startup reads the native schema before activating trusted SecretRefs.
    // The strict CLI also probes exec command locations and Windows ACLs outside this sandbox.
    const validatorArgs = mode === 'startup'
      ? ['--input-type=module', '--eval', STARTUP_SNAPSHOT_VALIDATION, '--', entry]
      : [entry, 'config', 'validate', '--json'];
    return await runNativeValidation(executable, validatorArgs, runtime, directory, filename);
  } catch {
    return { kind: 'unavailable' };
  } finally {
    if (filename) await unlink(filename).catch((): void => {});
    if (directory) await rmdir(directory).catch((): void => {});
  }
}

function buildCandidate(
  filename: string,
  source: Buffer,
  replacement: Buffer,
  code: RepairFindingCode,
): ConfigurationRepairCandidate {
  const fingerprint = createHash('sha256').update(code).update('\0').update(source)
    .update('\0').update(replacement).digest('hex');
  return { filename, source, replacement, fingerprint, code };
}

async function readRecoveryReplacement(
  replacementFile: string,
  runtimeRoot: string | undefined,
  source: Buffer,
): Promise<Awaited<ReturnType<typeof readConfiguration>> | undefined> {
  if (!path.isAbsolute(replacementFile)) return undefined;
  let replacement: Awaited<ReturnType<typeof readConfiguration>>;
  try {
    replacement = await readConfiguration(replacementFile);
  } catch {
    return undefined;
  }
  if (source.equals(replacement.bytes)) return undefined;
  const replacementText = decodeStandaloneRecoveryConfig(replacement.bytes);
  if (replacementText === undefined) return undefined;
  const validation = await validateConfiguration(runtimeRoot, replacementText, 'startup');
  return validation.kind === 'valid' ? replacement : undefined;
}

/** Inspect a failed Gateway's authored config without editing files or starting the Gateway. */
export async function inspectGatewayConfigRecovery(
  dataRoot: string,
  runtimeRoot: string | undefined,
  options: GatewayConfigRecoveryOptions = {},
): Promise<ConfigurationInspection> {
  const filename = resolveRepairConfigPath(dataRoot);
  let source: Buffer;
  try {
    source = (await readConfiguration(filename)).bytes;
  } catch {
    return { finding: RepairFindingCode.ConfigUnreadable };
  }

  const text = decodeConfiguration(source);
  const parsed = text && parseConfig(text);
  if (parsed && hasInclude(parsed)) return { finding: RepairFindingCode.CheckUnavailable };
  if (options.replacementFile) {
    const replacement = await readRecoveryReplacement(options.replacementFile, runtimeRoot, source);
    if (!replacement) return { finding: RepairFindingCode.ConfigCandidateInvalid };
    const code = options.replacementCode ?? RepairFindingCode.ConfigReplaceFromFile;
    return { finding: code, candidate: buildCandidate(filename, source, replacement.bytes, code) };
  }

  if (text && parsed) {
    const validation = await validateConfiguration(runtimeRoot, text, 'startup');
    if (validation.kind === 'valid') return {};
    if (validation.kind === 'unavailable') return { finding: RepairFindingCode.CheckUnavailable };
    const isolated = isolateMcpDefinition(text, parsed, validation.issuePaths);
    if (isolated) {
      const { replacement, ...target } = isolated;
      if ((await validateConfiguration(runtimeRoot, replacement, 'startup')).kind === 'valid') {
        const code = RepairFindingCode.ConfigMcpIsolation;
        return { finding: code, candidate: buildCandidate(filename, source, Buffer.from(replacement), code), ...target };
      }
    }
  }

  if (!options.isolateOnly) {
    // The native runtime promotes this snapshot. Check its current schema on demand.
    const replacement = await readRecoveryReplacement(resolveNativeConfigBackupPath(dataRoot), runtimeRoot, source);
    if (replacement) {
      const code = RepairFindingCode.ConfigRestoreBackup;
      return {
        finding: code,
        candidate: buildCandidate(filename, source, replacement.bytes, code),
        backupAt: replacement.modifiedAt,
      };
    }
  }
  return { finding: RepairFindingCode.ConfigInvalid };
}

export async function inspectRepairConfiguration(
  dataRoot: string,
  runtimeRoot?: string,
): Promise<ConfigurationInspection> {
  const filename = resolveRepairConfigPath(dataRoot);
  let source: Buffer;
  try {
    source = (await readConfiguration(filename)).bytes;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? {}
      : { finding: RepairFindingCode.ConfigUnreadable };
  }
  const text = decodeConfiguration(source);
  if (text === undefined) return { finding: RepairFindingCode.ConfigInvalid };

  const parsed = parseConfig(text);
  const replacementText = parsed ? replaceLegacyBinding(text, parsed) : recoverObjectSuffix(text);
  const selected = parsed ?? (replacementText ? parseConfig(replacementText) : undefined);
  if (!selected) return { finding: RepairFindingCode.ConfigInvalid };
  if (hasInclude(selected)) return { finding: RepairFindingCode.CheckUnavailable };

  const validation = await validateConfiguration(runtimeRoot, replacementText ?? text);
  if (validation.kind === 'invalid') return { finding: RepairFindingCode.ConfigInvalid };
  if (!replacementText) {
    return validation.kind === 'valid' ? {} : { finding: RepairFindingCode.CheckUnavailable };
  }
  const code = parsed ? RepairFindingCode.ConfigLegacyBinding : RepairFindingCode.ConfigRecoverablePrefix;
  if (validation.kind !== 'valid') return { finding: code };
  return { finding: code, candidate: buildCandidate(filename, source, Buffer.from(replacementText), code) };
}
