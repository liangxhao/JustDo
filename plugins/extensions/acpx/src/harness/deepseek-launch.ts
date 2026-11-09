import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseEnv, promisify } from 'node:util';

import { resolveWindowsSpawnProgramCandidate } from '../../runtime-api.js';
import type { NativeAcpPolicyInput, NativeAcpPolicyLaunch } from './native-acp-launch.js';

const PACKAGE = '@deepseek-ai/dsh';
const CLI_VERSION = '0.2.3-alpha.3';
const PROVIDER = 'deepseek-official';
const MODEL = 'deepseek-flash';
const MODEL_ID = JSON.stringify([PROVIDER, MODEL]);
const PROFILE = 'gateway-member';
const NODE_VERSION_REQUIRED = 'DeepSeek Harness requires Node 24.22.3+ in the 24.x line or Node 26.13.1+.';
const ROUTE_REQUIRED = 'DeepSeek Harness requires an explicit HTTP(S) DEEPSEEK_BASE_URL and valid DEEPSEEK_API_KEY in the same source.';
const MAX_ENV_BYTES = 64 * 1024;
const execFileAsync = promisify(execFile);

async function configuredRoute(env: NodeJS.ProcessEnv): Promise<{ apiKey: string; endpoint: URL }> {
  let { DEEPSEEK_API_KEY: key, DEEPSEEK_BASE_URL: baseURL } = env;
  // Credentials and endpoint form one pair. A deployment override cannot
  // combine an endpoint from one source with credentials from another.
  if (key === undefined && baseURL === undefined) {
    const userHome = (process.platform === 'win32' ? env.USERPROFILE ?? env.HOME : env.HOME) || os.homedir();
    const configuredHome = env.DSH_HOME?.trim() || path.join(userHome, '.dsh');
    const source = /^~(?:[\\/]|$)/u.test(configuredHome)
      ? path.join(userHome, configuredHome.slice(1)) : configuredHome;
    if (!path.isAbsolute(source)) throw new Error(ROUTE_REQUIRED);
    try {
      const handle = await fs.open(path.join(source, '.env'), constants.O_RDONLY);
      try {
        const metadata = await handle.stat();
        if (!metadata.isFile() || metadata.size > MAX_ENV_BYTES) throw new Error();
        const bytes = Buffer.alloc(MAX_ENV_BYTES + 1);
        const { bytesRead } = await handle.read({ buffer: bytes });
        if (bytesRead !== metadata.size) throw new Error();
        const native = parseEnv(bytes.toString('utf8', 0, bytesRead).replace(/^\uFEFF/u, ''));
        key = native.DEEPSEEK_API_KEY;
        baseURL = native.DEEPSEEK_BASE_URL;
      } finally {
        await handle.close();
      }
    } catch {
      throw new Error(ROUTE_REQUIRED);
    }
  }
  const apiKey = key?.trim();
  const rawEndpoint = baseURL?.trim();
  const endpoint = rawEndpoint && !/[\x00-\x20\x7f]/u.test(rawEndpoint) ? URL.parse(rawEndpoint) : null;
  if (!apiKey || !/^[\x21-\x7e]+$/u.test(apiKey) || !endpoint || !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error(ROUTE_REQUIRED);
  return { apiKey, endpoint };
}

async function assertAbsent(file: string): Promise<void> {
  const present = await fs.lstat(file).then(() => true, error => {
    if (error?.code === 'ENOENT') return false;
    throw new Error('The isolated DeepSeek Harness profile could not be verified.');
  });
  if (present) throw new Error('Unexpected settings or packages occupy the isolated DeepSeek Harness profile.');
}

async function writeProfileFile(file: string, value: unknown): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

const service = (id: string, name = id) => ({ id, name: `@deepseek-ai/dsh-${name}` });

async function privateDirectory(directory: string): Promise<string> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (path.relative(directory, await fs.realpath(directory)))
    throw new Error('The isolated DeepSeek Harness profile redirected outside its scope.');
  return directory;
}

async function writeProfile(home: string, cwd: string, endpoint: URL): Promise<void> {
  const profiles = await privateDirectory(path.join(home, 'profiles'));
  const profile = await privateDirectory(path.join(profiles, PROFILE));
  await Promise.all([
    assertAbsent(path.join(home, '.env')),
    assertAbsent(path.join(cwd, '.env')),
    assertAbsent(path.join(home, 'cordis.patch.yml')),
    assertAbsent(path.join(profile, 'node_modules')),
  ]);
  const sessions = await privateDirectory(path.join(home, 'sessions'));
  // Compose over an empty tree. The shipped ACP profile includes native tools,
  // project instructions, ambient settings, and other producer plugins.
  const rows = [
    service('deepseek-llm-api-extensions'),
    service('session-log-deepseek'),
    service('plugin-package-inventory-deepseek'),
    service('deepseek-auth'),
    { ...service('llm-deepseek', 'llm-deepseek-api-key'), config: {
      baseURL: endpoint.href, apiKeyEnv: 'DEEPSEEK_API_KEY',
      models: [{ id: MODEL, name: 'DeepSeek-V4.1-Flash' }],
    } },
    { id: 'timer', name: '@deepseek-ai/cordis-plugin-timer' },
    service('llm'),
    service('session'),
    { ...service('system-prompt'), config: { includeHarnessIdentity: false, includeRuntimeContext: false } },
    service('tools'),
    service('tool-registry-native'),
    service('agent'),
    { ...service('agent-loop'), config: { agents: [] } },
    service('jobs', 'jobs-local'),
    service('session-projection'),
    { ...service('sessions', 'session-persistence-jsonl'), config: {
      root: sessions, compression: 'none',
    } },
    service('acp-app-startup', 'acp-app'),
    { ...service('acp'), config: { provider: PROVIDER, model: MODEL }, inject: ['acpAppStartup'] },
  ];
  // The CLI accepts JSON as a subset of its Cordis YAML configuration.
  await writeProfileFile(path.join(profile, 'package.json'), {
    name: 'isolated-gateway-member', private: true, dsh: { profile: { bundles: [] } },
  });
  await writeProfileFile(path.join(profile, 'cordis.patch.yml'), [{ insert: rows }]);
}

function pathDirectories(env: NodeJS.ProcessEnv): string[] {
  return (env.PATH ?? env.Path ?? '').split(path.delimiter)
    .map(directory => directory.trim().replace(/^"|"$/gu, ''))
    .filter(directory => path.isAbsolute(directory));
}

async function executable(candidate: string): Promise<string | undefined> {
  try {
    const real = await fs.realpath(candidate);
    await fs.access(real, constants.X_OK);
    if ((await fs.stat(real)).isFile()) return real;
  } catch {
    // Another installed candidate may be available in the configured PATH.
  }
}

async function resolveDshEntry(input: NativeAcpPolicyInput, directories: readonly string[]) {
  const [command, profileFlag, profile] = input.command;
  if (input.command.length !== 3 || profileFlag !== '--profile' || profile !== 'acp' ||
      (command !== 'dsh' && !path.isAbsolute(command)))
    throw new Error('The configured DeepSeek Harness command must select its ACP profile.');
  const windows = process.platform === 'win32';
  const launcherName = windows ? 'dsh.cmd' : 'dsh';
  const launchers = command === 'dsh' ? directories.map(directory => path.join(directory, launcherName)) : [command];
  for (const launcher of launchers) {
    const real = await executable(launcher);
    if (!real) continue;
    const candidate = windows ? resolveWindowsSpawnProgramCandidate({ command: launcher, packageName: PACKAGE }) : undefined;
    const pointed = candidate?.resolution === 'node-entrypoint' ? candidate.leadingArgv[0] : real;
    const entry = pointed && await executable(pointed);
    if (!entry || path.basename(entry) !== 'bin.js' || path.basename(path.dirname(entry)) !== 'lib') continue;
    const root = path.dirname(path.dirname(entry));
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
      if (manifest.name === PACKAGE && manifest.version === CLI_VERSION &&
          typeof manifest.bin?.dsh === 'string' && path.resolve(root, manifest.bin.dsh) === entry) {
        return { entry, launcher };
      }
    } catch {
      // Report a stable installation diagnostic without manifest contents.
    }
  }
  throw new Error(`The managed DeepSeek Harness runtime requires the installed ${PACKAGE} ${CLI_VERSION} CLI.`);
}

function supportsNode(version: string): boolean {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return (major === 24 && (minor > 22 || (minor === 22 && patch >= 3))) ||
    (major === 26 && (minor > 13 || (minor === 13 && patch >= 1))) || major > 26;
}

async function resolveNode(
  launcher: string,
  directories: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<string> {
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  const candidates = [path.dirname(launcher), ...directories].map(directory => path.join(directory, name));
  for (const candidate of new Set([...candidates, process.execPath])) {
    const node = await executable(candidate);
    if (!node) continue;
    const version = await execFileAsync(node, ['--version'], {
      ...options, timeout: 5_000, maxBuffer: 2048, windowsHide: true,
    }).catch(() => undefined);
    if (version && supportsNode(version.stdout.trim())) return node;
  }
  throw new Error(NODE_VERSION_REQUIRED);
}

export async function prepareDeepSeekHarnessLaunch(input: NativeAcpPolicyInput): Promise<NativeAcpPolicyLaunch> {
  if (input.modelId !== undefined && input.modelId !== MODEL_ID)
    throw new Error('The selected model is outside the managed DeepSeek Harness catalog.');
  const { apiKey, endpoint } = await configuredRoute(input.env);
  const directories = pathDirectories(input.env);
  const { launcher, entry } = await resolveDshEntry(input, directories);
  const versionOptions = { cwd: input.cwd, env: {
    ...Object.fromEntries(Object.entries(input.env).filter(([key]) => /^(?:SYSTEMROOT|WINDIR|TEMP|TMP)$/iu.test(key))),
    DSH_HOME: input.home,
  } };
  const node = await resolveNode(launcher, directories, versionOptions);
  const version = await execFileAsync(node, [entry, '--version'], {
    ...versionOptions, timeout: 10_000, maxBuffer: 8192, windowsHide: true,
  }).catch(() => undefined);
  if (version?.stdout.trim() !== CLI_VERSION)
    throw new Error(`The managed DeepSeek Harness runtime requires CLI ${CLI_VERSION}.`);
  await writeProfile(input.home, input.cwd, endpoint);
  return {
    command: [node, entry, '--profile', PROFILE],
    env: { DSH_HOME: input.home, DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: apiKey },
    cliVersion: CLI_VERSION,
    modelId: MODEL_ID,
  };
}
