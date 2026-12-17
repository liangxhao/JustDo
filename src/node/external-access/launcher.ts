import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { externalBridgeFile, externalBridgeVersion, type ExternalBridgeDescriptor } from './bridge.js';

const usage = 'Usage: app-server --listen stdio:// | ws://127.0.0.1:PORT';

async function connect(path: string, port: number | undefined): Promise<{ socket: Socket; config?: unknown } | undefined> {
  let descriptor: ExternalBridgeDescriptor;
  try { descriptor = JSON.parse(await readFile(path, 'utf8')); } catch { return; }
  if (!descriptor || descriptor.version !== externalBridgeVersion ||
      typeof descriptor.token !== 'string' || !/^[0-9a-f]{64}$/.test(descriptor.token) ||
      typeof descriptor.address !== 'string' || !descriptor.address) return;
  if (process.platform === 'win32' && !/^\\\\\.\\pipe\\app-server-[0-9a-f]{48}$/.test(descriptor.address)) return;
  return new Promise((done, reject) => {
    const socket = createConnection(descriptor.address);
    const fail = () => { socket.destroy(); done(undefined); };
    socket.once('error', fail);
    socket.once('close', fail);
    socket.setTimeout(2500, fail);
    socket.once('connect', () => socket.write(descriptor.token + (port === undefined ? '' : ' listen:' + port) + '\n'));
    let pending = Buffer.alloc(0);
    socket.on('data', function handshake(data: Buffer) {
      pending = Buffer.concat([pending, data]);
      const end = pending.indexOf(10);
      if (end < 0) {
        if (pending.length > 4096) fail();
        return;
      }
      socket.removeListener('data', handshake);
      let response: { ready?: boolean; config?: unknown };
      try { response = JSON.parse(pending.subarray(0, end).toString('utf8')); } catch { fail(); return; }
      if (!response?.ready) {
        if (port !== undefined) reject(new Error('The local app-server WebSocket listener is unavailable on that port.'));
        fail();
        return;
      }
      if (port !== undefined && !response.config) { fail(); return; }
      socket.pause();
      const remainder = pending.subarray(end + 1);
      if (remainder.length) socket.unshift(remainder);
      socket.removeListener('timeout', fail);
      socket.setTimeout(0);
      done({ socket, config: response.config });
    });
  });
}

async function main() {
  const [appRoot, executable, entry, method, listen, target, profileMode] = process.argv.slice(2);
  if (method === '--help' || method === '-h') {
    process.stdout.write(usage + '\n');
    return;
  }
  const address = /^ws:\/\/127\.0\.0\.1:(\d{1,5})\/?$/.exec(target ?? '');
  const port = address ? Number(address[1]) : undefined;
  if (!appRoot || !executable || method !== 'app-server' || listen !== '--listen' ||
      target !== 'stdio://' && (port === undefined || port > 65535)) throw new Error(usage);
  const path = resolve(appRoot, 'settings', externalBridgeFile);
  let connection = await connect(path, port);
  if (!connection) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const appData = dirname(appRoot);
    const defaultAppData = process.platform === 'win32' && env.APPDATA && resolve(env.APPDATA).toLowerCase() === resolve(appData).toLowerCase();
    const profile = profileMode === 'isolated-profile' || !defaultAppData ? ['--user-data-dir=' + appData] : [];
    const child = spawn(executable, [...(entry ? [entry] : []), '--app-server-host', ...profile], {
      detached: true, stdio: 'ignore', windowsHide: true, env,
    });
    let startupFailed = false;
    child.once('error', () => { startupFailed = true; });
    child.unref();
    const deadline = Date.now() + 15000;
    while (!connection && !startupFailed && Date.now() < deadline) {
      await delay(150);
      connection = await connect(path, port);
    }
    if (!connection) throw new Error('DeepDesk app-server could not start.');
  }
  const { socket: peer, config } = connection;
  if (port !== undefined) {
    process.stdout.write(JSON.stringify(config) + '\n');
    await new Promise<void>((accept, reject) => {
      const stop = () => peer.destroy();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      peer.once('error', reject);
      peer.once('close', () => {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        accept();
      });
      peer.resume();
    });
    return;
  }
  await new Promise<void>((accept, reject) => {
    peer.once('error', reject);
    peer.once('close', () => {
      process.stdin.unpipe(peer);
      process.stdin.pause();
      accept();
    });
    process.stdout.once('error', () => peer.destroy());
    process.stdin.pipe(peer);
    peer.pipe(process.stdout, { end: false });
  });
}

void main().catch((error: Error) => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
