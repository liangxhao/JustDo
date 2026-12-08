import { app } from 'electron';
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from 'fs';
import { join, win32 } from 'path';

import { buildTrustedCertificatePreload } from '../../../core/network/trustedCertificates';
import { coworkLog } from '../../../cowork/coworkLogger';
import { resolveBundledNodeRuntimePaths } from './bundledNodeRuntime';
import type { CredentialNodeRuntimeSource } from './credentialNodeRuntime';

let cachedNodeRuntimePaths: ReturnType<typeof resolveBundledNodeRuntimePaths> | null = null;
const WINDOWS_PACKAGE_SHIM_DIR = 'package-runners';

const assertSafeShimPath = (value: string): string => {
  if (/\r|\n/.test(value)) throw new Error('Runtime shim paths cannot contain line breaks.');
  return value;
};

const quotePosixLiteral = (value: string): string => {
  return `'${assertSafeShimPath(value).replace(/'/g, `'"'"'`)}'`;
};

const quoteWindowsBatchArgument = (value: string): string => {
  return `"${assertSafeShimPath(value).replace(/%/g, '%%').replace(/"/g, '""')}"`;
};

export const buildWindowsChildProcessPreload = (npmBinDir?: string): string =>
  [
    "'use strict';",
    buildTrustedCertificatePreload(),
    // npm package bins can invoke bare node. Keep the trusted Node shim first
    // for those subprocesses without changing Gateway's own Node resolution.
    ...(npmBinDir ? [
      'if (process.argv[1]) {',
      '  const { delimiter, join, normalize } = require("node:path").win32;',
      `  const npmEntries = ${JSON.stringify(['npm-cli.js', 'npx-cli.js'].map(name => win32.join(npmBinDir, name).toLowerCase()))};`,
      '  if (npmEntries.includes(normalize(process.argv[1]).toLowerCase())) {',
      `    const shimDirs = [join(__dirname, '${WINDOWS_PACKAGE_SHIM_DIR}'), __dirname];`,
      '    const managed = shimDirs.map(dir => dir.toLowerCase());',
      '    const inherited = process.env.PATH?.split(delimiter) ?? [];',
      '    const remaining = inherited.filter(dir => !managed.includes(dir.toLowerCase()));',
      '    process.env.PATH = [...shimDirs, ...remaining].join(delimiter);',
      '  }',
      '}',
    ] : []),
    '// TLS default CA stores are per thread; native MCP can clear NODE_OPTIONS',
    '// and workers can pass execArgv: []. Retain this trusted preload explicitly.',
    "if (typeof __filename === 'string' && require('node:path').isAbsolute(__filename)) {",
    "  const threads = require('node:worker_threads');",
    "  const installed = Symbol.for('runtime.trustedCaWorkerPreload');",
    '  if (!threads[installed]) {',
    '    const NativeWorker = threads.Worker;',
    '    const preload = `--require=${__filename}`;',
    '    threads.Worker = class Worker extends NativeWorker {',
    '      constructor(filename, options = {}) {',
    '        const execArgv = options?.execArgv;',
    '        if (!Array.isArray(execArgv)) { super(filename, options); return; }',
    '        super(filename, { ...options, execArgv: [preload, ...execArgv.filter(arg => arg !== preload)] });',
    '      }',
    '    };',
    '    Object.defineProperty(threads, installed, { value: true });',
    '  }',
    '}',
    "const childProcess = require('node:child_process');",
    "const { syncBuiltinESMExports } = require('node:module');",
    "const { promisify } = require('node:util');",
    'const withWindowsHide = options => ({ ...(options || {}), windowsHide: true });',
    'const originalSpawn = childProcess.spawn;',
    'childProcess.spawn = function hiddenWindowsSpawn(command, args, options) {',
    '  return Array.isArray(args)',
    '    ? originalSpawn.call(this, command, args, withWindowsHide(options))',
    '    : originalSpawn.call(this, command, withWindowsHide(args));',
    '};',
    'const originalSpawnSync = childProcess.spawnSync;',
    'childProcess.spawnSync = function hiddenWindowsSpawnSync(command, args, options) {',
    '  return Array.isArray(args)',
    '    ? originalSpawnSync.call(this, command, args, withWindowsHide(options))',
    '    : originalSpawnSync.call(this, command, withWindowsHide(args));',
    '};',
    'const originalExec = childProcess.exec;',
    'childProcess.exec = function hiddenWindowsExec(command, options, callback) {',
    "  return typeof options === 'function'",
    '    ? originalExec.call(this, command, withWindowsHide(), options)',
    '    : originalExec.call(this, command, withWindowsHide(options), callback);',
    '};',
    'const originalExecSync = childProcess.execSync;',
    'childProcess.execSync = function hiddenWindowsExecSync(command, options) {',
    '  return originalExecSync.call(this, command, withWindowsHide(options));',
    '};',
    'const originalExecFile = childProcess.execFile;',
    'childProcess.execFile = function hiddenWindowsExecFile(file, args, options, callback) {',
    '  if (Array.isArray(args)) {',
    "    return typeof options === 'function'",
    '      ? originalExecFile.call(this, file, args, withWindowsHide(), options)',
    '      : originalExecFile.call(this, file, args, withWindowsHide(options), callback);',
    '  }',
    "  return typeof args === 'function'",
    '    ? originalExecFile.call(this, file, withWindowsHide(), args)',
    '    : originalExecFile.call(this, file, withWindowsHide(args), options);',
    '};',
    'const originalExecFileSync = childProcess.execFileSync;',
    'childProcess.execFileSync = function hiddenWindowsExecFileSync(file, args, options) {',
    '  return Array.isArray(args)',
    '    ? originalExecFileSync.call(this, file, args, withWindowsHide(options))',
    '    : originalExecFileSync.call(this, file, withWindowsHide(args));',
    '};',
    'const originalFork = childProcess.fork;',
    'childProcess.fork = function hiddenWindowsFork(modulePath, args, options) {',
    '  return Array.isArray(args)',
    '    ? originalFork.call(this, modulePath, args, withWindowsHide(options))',
    '    : originalFork.call(this, modulePath, withWindowsHide(args));',
    '};',
    '// Preserve Node exec/execFile promisify semantics without bypassing windowsHide.',
    "for (const method of ['exec', 'execFile']) {",
    '  const wrapped = childProcess[method];',
    '  Object.defineProperty(wrapped, promisify.custom, { value: function (...args) {',
    '    let child;',
    '    const promise = new Promise((resolve, reject) => {',
    '      child = wrapped.call(this, ...args, (error, stdout, stderr) => {',
    '        if (error) {',
    '          error.stdout = stdout;',
    '          error.stderr = stderr;',
    '          reject(error);',
    '        } else resolve({ stdout, stderr });',
    '      });',
    '    });',
    '    promise.child = child;',
    '    return promise;',
    '  }, configurable: true });',
    '}',
    '// Keep ESM named imports in sync with the patched CommonJS builtin exports.',
    'syncBuiltinESMExports();',
    '',
  ].join('\r\n');

export const appendNodeRequireOption = (
  nodeOptions: string | undefined,
  filePath: string,
): string => {
  const safePath = assertSafeShimPath(filePath).replace(/\\/g, '/').replace(/"/g, '\\"');
  const requireOption = `--require="${safePath}"`;
  if (nodeOptions?.includes(requireOption)) return nodeOptions;
  return [nodeOptions?.trim(), requireOption].filter(Boolean).join(' ');
};

export const buildElectronNodeShimScripts = (
  electronPath: string,
  shimDir: string,
  npmBinDir?: string,
  chromeMcpServerPath?: string,
  npmUserConfigPath?: string,
): {
  nodeSh: string;
  nodeCmd: string;
  packageSh: (command: 'npm' | 'npx') => string;
  packageCmd: (command: 'npm' | 'npx') => string;
  chromeMcpCmd?: string;
} => {
  const quotedElectronSh = quotePosixLiteral(electronPath);
  const quotedElectronCmd = quoteWindowsBatchArgument(electronPath);
  // npm bin wrappers can invoke bare `node` from inside another .cmd. In that
  // case %~dp0 can resolve to the caller's cwd rather than this shim's directory.
  const quotedNodeCmd = quoteWindowsBatchArgument(win32.join(shimDir, 'node.cmd'));
  const quotedPreload = quoteWindowsBatchArgument(
    win32.join(shimDir, 'hide-child-process-windows.cjs'),
  );
  const posixPreload = process.platform === 'win32'
    ? ` --require ${quotePosixLiteral(join(shimDir, 'hide-child-process-windows.cjs'))}`
    : '';
  // Native MCP inherits only an allowlist of environment variables. Restore the
  // application default at the package runner, while honoring explicit npm config.
  const packageConfig = npmUserConfigPath
    ? {
        sh: [
          'if ! (',
          '  LC_ALL=C',
          '  shopt -s nocasematch',
          '  for key in $(compgen -e); do',
          '    [[ $key == npm_config_userconfig && -n ${!key} ]] && exit 0',
          '  done',
          '  exit 1',
          '); then',
          `  export NPM_CONFIG_USERCONFIG=${quotePosixLiteral(npmUserConfigPath)}`,
          'fi',
        ],
        cmd: [
          'setlocal DisableDelayedExpansion',
          `if not defined NPM_CONFIG_USERCONFIG set ${quoteWindowsBatchArgument(`NPM_CONFIG_USERCONFIG=${npmUserConfigPath}`)}`,
        ],
      }
    : { sh: [], cmd: [] };
  const resolveCliPath = (command: 'npm' | 'npx'): string => {
    if (!npmBinDir) throw new Error('npm bin directory is required for package runner shims.');
    return join(npmBinDir, `${command}-cli.js`);
  };

  return {
    nodeSh: [
      '#!/usr/bin/env bash',
      `exec env ELECTRON_RUN_AS_NODE=1 ${quotedElectronSh}${posixPreload} "$@"`,
      '',
    ].join('\n'),
    nodeCmd: [
      '@echo off',
      'chcp 65001 >nul',
      'set ELECTRON_RUN_AS_NODE=1',
      `${quotedElectronCmd} --require ${quotedPreload} %*`,
      '',
    ].join('\r\n'),
    packageSh: command =>
      [
        '#!/usr/bin/env bash',
        'SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"',
        ...packageConfig.sh,
        `exec "$SCRIPT_DIR/node" ${quotePosixLiteral(resolveCliPath(command))} "$@"`,
        '',
      ].join('\n'),
    packageCmd: command =>
      [
        '@echo off',
        'chcp 65001 >nul',
        ...packageConfig.cmd,
        `${quotedNodeCmd} ${quoteWindowsBatchArgument(resolveCliPath(command))} %*`,
        '',
      ].join('\r\n'),
    chromeMcpCmd: chromeMcpServerPath
      ? [
          '@echo off',
          'chcp 65001 >nul',
          'set ELECTRON_RUN_AS_NODE=1',
          'set CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS=1',
          `${quotedElectronCmd} --require ${quotedPreload} ${quoteWindowsBatchArgument(chromeMcpServerPath)} --experimentalVision %*`,
          '',
        ].join('\r\n')
      : undefined,
  };
};

function bundledNodePaths() {
  // Runtime replacement is admitted only while the owning app is stopped.
  // Validate once; repeated CLI queries must not hash the large executable on Main.
  cachedNodeRuntimePaths ??= resolveBundledNodeRuntimePaths({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    platform: process.platform,
    arch: process.arch,
  });
  return cachedNodeRuntimePaths;
}

// Preserve the existing public helper name for callers. OpenClaw executes with
// the independently bundled Node distribution, whose SQLite fixes are required.
export function getElectronNodeRuntimePath(): string {
  return bundledNodePaths().executable;
}

export function getBuiltinCredentialNodeRuntimeSource(): CredentialNodeRuntimeSource {
  const { executable, executableSha256 } = bundledNodePaths();
  return { executable, sha256: executableSha256 };
}

export function resolvePackagedNpmBinDir(resourcesPath: string): string {
  return resolveBundledNodeRuntimePaths({
    packaged: true, resourcesPath, appPath: '', platform: process.platform, arch: process.arch,
  }).npmBin;
}

export function resolveElectronNpmBinDir(): string {
  return bundledNodePaths().npmBin;
}

export function ensureElectronNodeShim(
  electronPath: string,
  npmBinDir?: string,
  chromeMcpServerPath?: string,
  npmUserConfigPath?: string,
): { binDir: string; windowsPackageBinDir?: string } | null {
  try {
    const shimDir = join(app.getPath('userData'), 'cowork', 'bin');
    mkdirSync(shimDir, { recursive: true });
    const shimScripts = buildElectronNodeShimScripts(
      electronPath,
      shimDir,
      npmBinDir,
      chromeMcpServerPath,
      npmUserConfigPath,
    );

    const nodeSh = join(shimDir, 'node');
    writeFileSync(nodeSh, shimScripts.nodeSh, 'utf8');
    try {
      chmodSync(nodeSh, 0o755);
    } catch {
      // Some file systems do not support POSIX modes.
    }

    if (process.platform === 'win32') {
      const hideChildProcessPreload = join(shimDir, 'hide-child-process-windows.cjs');
      writeFileSync(hideChildProcessPreload, buildWindowsChildProcessPreload(npmBinDir), 'utf8');

      writeFileSync(join(shimDir, 'node.cmd'), shimScripts.nodeCmd, 'utf8');
      if (shimScripts.chromeMcpCmd) {
        writeFileSync(join(shimDir, 'chrome-mcp.cmd'), shimScripts.chromeMcpCmd, 'utf8');
      }
    }

    let windowsPackageBinDir: string | undefined;
    if (npmBinDir && existsSync(npmBinDir)) {
      if (process.platform === 'win32') {
        // Let Gateway prioritize npm and npx while retaining direct node.exe launches.
        windowsPackageBinDir = join(shimDir, WINDOWS_PACKAGE_SHIM_DIR);
        mkdirSync(windowsPackageBinDir, { recursive: true });
      }
      for (const command of ['npm', 'npx'] as const) {
        const cliPath = join(npmBinDir, `${command}-cli.js`);
        if (!existsSync(cliPath)) continue;

        const shellShim = join(shimDir, command);
        writeFileSync(shellShim, shimScripts.packageSh(command), 'utf8');
        try {
          chmodSync(shellShim, 0o755);
        } catch {
          // Some file systems do not support POSIX modes.
        }

        if (windowsPackageBinDir) {
          writeFileSync(join(windowsPackageBinDir, `${command}.cmd`), shimScripts.packageCmd(command), 'utf8');
        }
      }
    }

    for (const name of ['node', 'npx', 'npm']) {
      const shimPath = join(shimDir, name);
      if (existsSync(shimPath)) {
        const stat = statSync(shimPath);
        coworkLog('INFO', 'resolveNodeShim', `Prepared ${name} shim (${stat.size} bytes)`);
      }
    }
    return { binDir: shimDir, windowsPackageBinDir };
  } catch (error) {
    coworkLog(
      'WARN',
      'resolveNodeShim',
      `Failed to prepare Electron Node shim: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}
