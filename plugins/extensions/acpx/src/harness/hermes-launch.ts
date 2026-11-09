import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import type { NativeAcpPolicyInput, NativeAcpPolicyLaunch } from './native-acp-launch.js';

const run = promisify(execFile);
const HERMES_REVISION = 'dce1e9b37581dd62e480a9064dc04a709c2940d3';
const HERMES_ADAPTER = 'hermes-harness.py';
const HERMES_SETUP_ERROR = 'Hermes requires the supported Python/ACP installation and an explicit custom model route.';

async function resolveHermesPython(input: NativeAcpPolicyInput, sourceHome: string): Promise<string> {
  const [launcher, subcommand, ...rest] = input.command;
  if (!launcher || subcommand !== 'acp' || rest.length || !/^hermes(?:\.exe|\.cmd)?$/iu.test(path.basename(launcher)))
    throw new Error('The configured Hermes command must be hermes acp.');
  const configured = input.env.HERMES_PYTHON_EXECUTABLE?.trim() || input.env.HERMES_PYTHON?.trim();
  const executable = process.platform === 'win32' ? 'python.exe' : 'python';
  const bin = process.platform === 'win32' ? 'Scripts' : 'bin';
  const candidates = configured ? [configured] : [
    ...[path.isAbsolute(launcher) ? launcher : undefined,
      ...(input.env.PATH ?? input.env.Path ?? '').split(path.delimiter)
        .filter(entry => path.isAbsolute(entry))
        .map(entry => path.join(entry, process.platform === 'win32' ? 'hermes.exe' : 'hermes')),
    ].filter((item): item is string => !!item),
    path.join(sourceHome, 'hermes-agent', 'venv', bin, executable),
    path.join(sourceHome, 'hermes-agent', '.venv', bin, executable),
  ];
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue;
    const installed = await fs.realpath(candidate).catch(() => undefined);
    if (!installed) continue;
    const file = /^hermes(?:\.exe|\.cmd)?$/iu.test(path.basename(candidate))
      ? path.join(path.dirname(installed), executable) : candidate;
    if (/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/iu.test(path.basename(file)) &&
        (await fs.stat(file).catch(() => undefined))?.isFile()) return file;
  }
  throw new Error(HERMES_SETUP_ERROR);
}

export async function prepareHermesHarnessLaunch(
  input: NativeAcpPolicyInput,
): Promise<NativeAcpPolicyLaunch> {
  const userHome = process.platform === 'win32' ? input.env.USERPROFILE : input.env.HOME;
  const sourceHome = input.env.HERMES_HOME?.trim() || path.join(userHome || os.homedir(), '.hermes');
  if (!path.isAbsolute(sourceHome)) throw new Error(HERMES_SETUP_ERROR);
  const python = await resolveHermesPython(input, sourceHome);
  const adapter = path.join(input.pluginRoot, 'scripts', HERMES_ADAPTER);
  const mcp = input.env.AGENT_RUNTIME_MCP_SERVER;
  if (!mcp) throw new Error('The Hermes ACP launch has no managed tool bridge.');
  const command = [python, '-I', '-B', adapter];
  const env: Record<string, string> = {
    HERMES_HOME: input.home,
    AGENT_RUNTIME_HERMES_CONFIG_HOME: sourceHome,
    AGENT_RUNTIME_HERMES_WORKSPACE: input.cwd,
    AGENT_RUNTIME_HERMES_CATALOG_ONLY: input.catalogOnly ? '1' : '0',
    ...(input.env.OPENAI_BASE_URL && input.env.OPENAI_API_KEY
      ? { OPENAI_BASE_URL: input.env.OPENAI_BASE_URL, OPENAI_API_KEY: input.env.OPENAI_API_KEY } : {}),
  };
  let description: { revision?: unknown; modelId?: unknown; route?: unknown };
  try {
    const result = await run(python, [...command.slice(1), '--inspect'], {
      cwd: input.cwd,
      env: {
        ...Object.fromEntries(Object.entries(input.env).flatMap(([key, value]) =>
          value !== undefined && /^(?:PATH|SYSTEMROOT|WINDIR)$/iu.test(key) ? [[key, value]] : [],
        )),
        HOME: input.home, USERPROFILE: input.home, ...env,
      },
      timeout: 20_000,
      maxBuffer: 16 * 1024,
      windowsHide: true,
    });
    description = JSON.parse(result.stdout);
  } catch {
    throw new Error(HERMES_SETUP_ERROR);
  }
  if (description?.revision !== HERMES_REVISION || typeof description.modelId !== 'string' ||
      !/^custom:[^\s\0]{1,480}$/u.test(description.modelId) ||
      (input.modelId !== undefined && input.modelId !== description.modelId) ||
      typeof description.route !== 'string' || !/^[0-9a-f]{64}$/u.test(description.route))
    throw new Error('The selected Hermes model or installation did not match its native policy.');
  return {
    command,
    env: { ...env, AGENT_RUNTIME_HERMES_ROUTE_PIN: description.route, AGENT_RUNTIME_MCP_SERVER: mcp },
    cliVersion: HERMES_REVISION,
    modelId: description.modelId,
  };
}
