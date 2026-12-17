import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

import type { BrowserCdpStatus } from '../../shared/browser/browser.js';
import { resolveChromeExecutable } from './chrome-launch.js';

const run = promisify(execFile);
const commandOptions = { timeout: 2_000, windowsHide: true, encoding: 'utf8' } as const;
const chromeProcess = /^(?:chrome(?:\.exe)?|google chrome|google-chrome(?:-stable)?|chromium(?:-browser)?)$/i;

function userDataDirectory() {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA;
    return local && isAbsolute(local) ? join(local, 'Google', 'Chrome', 'User Data') : undefined;
  }
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  if (process.platform === 'linux') {
    const config = process.env.XDG_CONFIG_HOME;
    return join(config && isAbsolute(config) ? config : join(homedir(), '.config'), 'google-chrome');
  }
  return undefined;
}

function readChromeStatus(directory: string) {
  return Promise.all([
    readFile(join(directory, 'Local State'), 'utf8').then(source => {
      const state = JSON.parse(source) as { devtools?: { remote_debugging?: { 'user-enabled'?: unknown } } };
      return state.devtools?.remote_debugging?.['user-enabled'] === true;
    }).catch(() => false),
    readFile(join(directory, 'DevToolsActivePort'), 'utf8').then(source => {
      const firstLine = source.split(/\r?\n/, 1)[0]?.trim() ?? '';
      const port = /^\d{1,5}$/.test(firstLine) ? Number(firstLine) : 0;
      return { exists: true, port: port > 0 && port <= 65_535 ? port : null };
    }).catch(() => ({ exists: false, port: null })),
  ]);
}

function probeLoopback(port: number) {
  return new Promise<boolean>(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    function finish(reachable: boolean) {
      socket.destroy();
      resolve(reachable);
    }
    socket.setTimeout(700);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function listeningProcess(port: number): Promise<BrowserCdpStatus['activePortOwner']> {
  if (process.platform === 'win32') {
    const { stdout } = await run('netstat.exe', ['-ano', '-p', 'tcp'], commandOptions);
    const listener = stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/)).find(fields =>
      fields[0]?.toUpperCase() === 'TCP' && fields[3]?.toUpperCase() === 'LISTENING' &&
      (fields[1] === '127.0.0.1:' + port || fields[1] === '0.0.0.0:' + port));
    const pid = Number(listener?.[4]);
    if (!Number.isInteger(pid) || pid < 1) return null;
    const processName = await run('tasklist.exe', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], commandOptions)
      .then(result => result.stdout.trim().match(/^"((?:[^"]|"")+)"/)?.[1]?.replace(/""/g, '"').trim() || null)
      .catch(() => null);
    return { pid, processName };
  }
  const { stdout } = await run('lsof', ['-nP', '-i4TCP:' + port, '-sTCP:LISTEN', '-Fp', '-Fc'], commandOptions);
  const pid = Number(stdout.match(/^p(\d+)$/m)?.[1]);
  if (!Number.isInteger(pid) || pid < 1) return null;
  return { pid, processName: stdout.match(/^c(.+)$/m)?.[1]?.trim() || null };
}

export async function inspectChromeCdp(): Promise<BrowserCdpStatus> {
  const directory = userDataDirectory();
  const chromeFound = !!resolveChromeExecutable();
  const [remoteDebuggingEnabled, { exists, port }] = directory ? await readChromeStatus(directory)
    : [false, { exists: false, port: null }];
  const listening = port !== null && await probeLoopback(port);
  const activePortOwner = port !== null && listening ? await listeningProcess(port).catch(() => null) : null;
  const occupied = !!activePortOwner?.processName && !chromeProcess.test(activePortOwner.processName);
  const endpointReachable = listening && !occupied;
  let issue: BrowserCdpStatus['issue'] = null;
  if (!directory) issue = 'unsupported-platform';
  else if (!chromeFound) issue = 'chrome-not-found';
  else if (!remoteDebuggingEnabled) issue = 'remote-debugging-disabled';
  else if (occupied) issue = 'port-occupied-by-other-process';
  else if (!endpointReachable) issue = exists ? 'chrome-restart-required' : 'not-running';
  return { chromeFound, remoteDebuggingEnabled, activePort: port, activePortOwner, endpointReachable, issue };
}
