import { execFileSync, spawn } from 'child_process';
import { once } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { ensureOpenClawGatewayBundleLauncher } from '../openclawGatewayBundleLauncher.cjs';
import {
  ensureGatewayShutdownPreload,
  OPENCLAW_GATEWAY_SHUTDOWN_MESSAGE,
  OPENCLAW_LAUNCHER_KEEP_ALIVE_SOURCE,
} from './openclawLauncher';

const temporaryDirectories: string[] = [];

const createLauncherDirectory = (): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-openclaw-launcher-'));
  temporaryDirectories.push(directory);
  return directory;
};

const createLauncher = (): string => {
  const directory = createLauncherDirectory();
  const launcherPath = path.join(directory, 'launcher.cjs');
  fs.writeFileSync(
    launcherPath,
    `${OPENCLAW_LAUNCHER_KEEP_ALIVE_SOURCE}process.stdout.write('completed');\n`,
    'utf8',
  );
  return launcherPath;
};

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('OpenClaw launcher keep-alive', () => {
  it.each(['request', 'disconnect'])('runs native cleanup on parent %s', async mode => {
    const launcherPath = createLauncher();
    fs.appendFileSync(
      launcherPath,
      `process.on('SIGTERM', () => {\n` +
        `  setTimeout(() => { process.stdout.write('cleaned'); process.exit(0); }, 20);\n` +
        `});\nprocess.send('ready');\n`,
    );
    const child = spawn(
      process.execPath,
      [
        '--require',
        ensureGatewayShutdownPreload(path.dirname(launcherPath)),
        launcherPath,
        'gateway',
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    let output = '';
    child.stdout!.on('data', chunk => {
      output += chunk;
    });
    try {
      await once(child, 'message');
      const exited = once(child, 'exit');
      if (mode === 'request') child.send(OPENCLAW_GATEWAY_SHUTDOWN_MESSAGE);
      else child.disconnect();
      expect(await exited).toEqual([0, null]);
      expect(output).toBe('completedcleaned');
    } finally {
      if (child.exitCode === null) child.kill();
    }
  });

  it('lets the Windows bundle exit after the native Gateway loop returns', async () => {
    const directory = createLauncherDirectory();
    fs.writeFileSync(
      path.join(directory, 'gateway-bundle.mjs'),
      `const finished = new Promise(resolve => process.once('SIGTERM', resolve));\n` +
        `process.send('ready');\nawait finished;\nprocess.stdout.write('native cleanup completed');\n`,
      'utf8',
    );
    const { launcherPath } = ensureOpenClawGatewayBundleLauncher(directory);
    const child = spawn(
      process.execPath,
      ['--require', ensureGatewayShutdownPreload(directory), launcherPath, 'gateway'],
      { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
    );
    let output = '';
    child.stdout!.on('data', bytes => {
      output += bytes;
    });
    try {
      await once(child, 'message', { signal: AbortSignal.timeout(3_000) });
      const closed = once(child, 'close', { signal: AbortSignal.timeout(3_000) });
      child.send(OPENCLAW_GATEWAY_SHUTDOWN_MESSAGE);
      expect(await closed).toEqual([0, null]);
      expect(output).toBe('native cleanup completed');
    } finally {
      if (child.exitCode === null) child.kill();
    }
  });

  it('skips Gateway startup after its inherited IPC pipe has closed', async () => {
    const launcherPath = createLauncher();
    const directory = path.dirname(launcherPath);
    const disconnectPreload = path.join(directory, 'disconnect-parent.cjs');
    fs.writeFileSync(disconnectPreload, 'process.disconnect();\n');
    const child = spawn(process.execPath, [
      '--require', disconnectPreload, '--require', ensureGatewayShutdownPreload(directory),
      launcherPath, 'gateway',
    ], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let output = '';
    child.stdout!.on('data', chunk => { output += chunk; });

    try {
      await expect(once(child, 'close', { signal: AbortSignal.timeout(3_000) })).resolves.toEqual([0, null]);
      expect(output).toBe('');
    } finally {
      if (child.exitCode === null) child.kill();
    }
  });

  it('allows one-shot CLI commands to exit normally', () => {
    const launcherPath = createLauncher();

    const output = execFileSync(process.execPath, [launcherPath, 'memory', 'status'], {
      encoding: 'utf8',
      timeout: 2_000,
    });

    expect(output).toBe('completed');
  });

  it.each([
    ['gateway', true],
    ['memory', false],
  ] as const)('consumes the browser-proxy launch flag for %s', (command, enabled) => {
    const launcherPath = createLauncher();
    fs.appendFileSync(
      launcherPath,
      `process.stdout.write(JSON.stringify({\n` +
        `  enabled: process[Symbol.for('app.web-fetch-browser-proxy')] === true,\n` +
        `  inherited: process.env.OPENCLAW_WEB_FETCH_BROWSER_PROXY === '1',\n` +
        `}));\nprocess.exit(0);\n`,
    );

    const output = execFileSync(process.execPath, [
      '--require', ensureGatewayShutdownPreload(path.dirname(launcherPath)), launcherPath, command,
    ], {
      env: { ...process.env, OPENCLAW_WEB_FETCH_BROWSER_PROXY: '1' },
      encoding: 'utf8',
      timeout: 2_000,
    });

    expect(output).toBe(`completed${JSON.stringify({ enabled, inherited: false })}`);
  });

  it('keeps the gateway command alive', async () => {
    const launcherPath = createLauncher();
    const child = spawn(process.execPath, [launcherPath, 'gateway'], { stdio: 'ignore' });

    try {
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(child.exitCode).toBeNull();
    } finally {
      const exitPromise = child.exitCode === null ? once(child, 'exit') : null;
      child.kill();
      if (exitPromise) await exitPromise;
    }
  });
});
