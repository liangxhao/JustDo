import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { NATIVE_ACP_WRAPPER_NAME } from '../command-line.js';
import { type NativeAcpTarget } from './runtime-qualification.js';

export interface NativeAcpPolicyInput {
  command: readonly string[];
  home: string;
  cwd: string;
  pluginRoot: string;
  modelId?: string;
  env: NodeJS.ProcessEnv;
  catalogOnly: boolean;
}

export interface NativeAcpPolicyLaunch {
  command: string[];
  env: Record<string, string>;
  cliVersion: string;
  modelId: string;
}

type PreparePolicy = (input: NativeAcpPolicyInput) => Promise<NativeAcpPolicyLaunch>;

const preparePolicies: Record<NativeAcpTarget, PreparePolicy> = {
  opencode: async input => (await import('./opencode-launch.js')).prepareOpenCodeHarnessLaunch(input),
  'deepseek-harness': async input => (await import('./deepseek-launch.js')).prepareDeepSeekHarnessLaunch(input),
  hermes: async input => (await import('./hermes-launch.js')).prepareHermesHarnessLaunch(input),
};

const HOST_ENV = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'PROGRAMDATA', 'LANG', 'LC_ALL',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE',
  'TOKIO_WORKER_THREADS',
]);

async function privateDirectory(directory: string): Promise<string> {
  await fs.mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  if (!(await fs.lstat(directory)).isDirectory() || path.relative(directory, await fs.realpath(directory)))
    throw new Error('The native ACP policy directory redirected outside its scope.');
  return directory;
}

async function prepareWrapper(pluginRoot: string, wrapperRoot: string): Promise<string> {
  const source = await fs.readFile(path.join(pluginRoot, 'scripts', NATIVE_ACP_WRAPPER_NAME));
  const wrapper = path.join(wrapperRoot, NATIVE_ACP_WRAPPER_NAME);
  const temporary = `${wrapper}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, source, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, wrapper);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return wrapper;
}

/** Common transport, scope and environment for policy-qualified native ACP commands. */
export async function prepareNativeAcpHarnessLaunch(input: {
  target: NativeAcpTarget;
  command: readonly string[];
  pluginRoot: string;
  wrapperRoot: string;
  projectDir: string;
  scopeKey?: string;
  modelId?: string;
  agentProcessEnv?: Record<string, string>;
}) {
  const sourceEnv = { ...process.env, ...input.agentProcessEnv };
  const catalogOnly = input.scopeKey === undefined;
  const wrapperRoot = await fs.realpath(input.wrapperRoot);
  const runtimes = await privateDirectory(path.join(wrapperRoot, 'agent-runtimes'));
  const root = await privateDirectory(path.join(runtimes, input.target));
  const scope = catalogOnly
    ? await fs.mkdtemp(path.join(root, 'catalog-'))
    : await privateDirectory(path.join(root, createHash('sha256')
        .update(JSON.stringify([input.scopeKey, await fs.realpath(input.projectDir)])).digest('hex')));
  const retire = async () => {
    if (catalogOnly) await fs.rm(scope, { recursive: true, force: true });
  };
  try {
    const [home, cwd, temporary] = await Promise.all([
      privateDirectory(path.join(scope, 'home')),
      privateDirectory(path.join(scope, 'workspace')),
      privateDirectory(path.join(scope, 'tmp')),
    ]);
    const launch = await preparePolicies[input.target]({
      command: input.command, home, cwd, pluginRoot: input.pluginRoot,
      env: sourceEnv, modelId: input.modelId, catalogOnly,
    });
    if (!path.isAbsolute(launch.command[0] ?? '') ||
        launch.command.some(argument => /[\0\r\n]/u.test(argument)) ||
        !launch.cliVersion || launch.modelId.length > 512 ||
        !/^[^\s\0]+$/u.test(launch.modelId) || launch.modelId === 'default' ||
        (input.modelId !== undefined && input.modelId !== launch.modelId)) {
      throw new Error('The native ACP launch did not confirm its exact command and model.');
    }
    const wrapper = await prepareWrapper(input.pluginRoot, input.wrapperRoot);
    const runtimeEnv = Object.fromEntries(Object.entries(sourceEnv).flatMap(([key, value]) =>
      value !== undefined && HOST_ENV.has(key.toUpperCase()) ? [[key.toUpperCase(), value]] : [],
    ));
    const childEnv = {
      ...runtimeEnv,
      ...launch.env,
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'),
      XDG_CACHE_HOME: path.join(home, 'cache'), XDG_STATE_HOME: path.join(home, 'state'),
      TMPDIR: temporary, TEMP: temporary, TMP: temporary,
    };
    return {
      command: [process.execPath, wrapper, ...launch.command],
      env: { ACP_MANAGED_CHILD_ENV: JSON.stringify(childEnv) },
      cwd,
      policy: {
        target: input.target, cliVersion: launch.cliVersion, adapterVersion: 'native-acp',
        policyVersion: 1, modelId: launch.modelId,
      },
      ...(catalogOnly ? { retire } : {}),
    };
  } catch (error) {
    await retire();
    throw error;
  }
}
