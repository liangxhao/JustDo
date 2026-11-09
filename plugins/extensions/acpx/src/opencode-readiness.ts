import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { OPENCODE_ACP_WRAPPER_NAME } from './command-line.js';
import { resolveAcpxPluginRoot } from './config.js';
import type { ResolvedAcpxPluginConfig } from './config-schema.js';

const WINDOWS_NPM_COMMAND = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  String.raw`"%dp0%\node_modules\@opencode\cli\bin\opencode.exe"   %*`,
];

async function executableAt(file: string): Promise<string | undefined> {
  try {
    if (!(await fs.stat(file)).isFile()) return;
    await fs.access(file, constants.X_OK);
    return await fs.realpath(file);
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      ['EACCES', 'ENOENT', 'ENOTDIR', 'EPERM'].includes(String(error.code))
    )
      return;
    throw error;
  }
}

export async function findOpenCodeExecutable(
  executablePath = process.env.PATH ?? '',
): Promise<string | undefined> {
  for (const entry of executablePath.split(path.delimiter)) {
    const directory = entry.trim().replace(/^"(.*)"$/u, '$1');
    if (!path.isAbsolute(directory)) continue;
    const candidate = await executableAt(
      path.join(directory, process.platform === 'win32' ? 'opencode.exe' : 'opencode'),
    );
    if (candidate) return candidate;
    if (process.platform !== 'win32') continue;
    const shim = await executableAt(path.join(directory, 'opencode.cmd'));
    if (!shim) continue;
    const source = await fs.readFile(shim, 'utf8');
    const expected = WINDOWS_NPM_COMMAND.join('\n');
    if (source.replace(/\r\n/gu, '\n').trimEnd() !== expected) return;
    return executableAt(
      path.join(path.dirname(shim), 'node_modules/@opencode/cli/bin/opencode.exe'),
    );
  }
  return undefined;
}

/** Preserve custom commands and only wrap the product's native OpenCode launch. */
export async function prepareOpenCodeReadinessConfig(
  config: ResolvedAcpxPluginConfig,
  wrapperRoot: string,
): Promise<ResolvedAcpxPluginConfig> {
  const command = config.agents.opencode;
  if (command?.length !== 2 || command[0] !== 'opencode' || command[1] !== 'acp') return config;
  const executable = await findOpenCodeExecutable();
  if (!executable) return config;
  const wrapper = path.join(wrapperRoot, OPENCODE_ACP_WRAPPER_NAME);
  const script = path.join(resolveAcpxPluginRoot(), 'scripts/opencode-acp-readiness.mjs');
  const temporary = `${wrapper}.${randomUUID()}.tmp`;
  try {
    await fs.copyFile(script, temporary, constants.COPYFILE_EXCL);
    await fs.rename(temporary, wrapper);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return {
    ...config,
    agents: { ...config.agents, opencode: [process.execPath, wrapper, executable] },
  };
}
