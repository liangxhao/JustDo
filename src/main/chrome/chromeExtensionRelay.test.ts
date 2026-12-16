import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';

import { beforeEach, expect, it, vi } from 'vitest';

import { readChromeExtensionPairing } from './chromeExtensionPairing';
import { ChromeExtensionRelay } from './chromeExtensionRelay';

const spawn = vi.hoisted(() => vi.fn<(file: string, args: string[], options: SpawnOptions) => ChildProcess>());
vi.mock('node:child_process', async load => ({ ...await load<typeof import('node:child_process')>(), spawn }));
vi.mock('node:fs/promises', () => ({ readFile: async () => '{}' }));
vi.mock('./chromeExtensionPairing', async load => ({
  ...await load<typeof import('./chromeExtensionPairing')>(),
  readChromeExtensionPairing: vi.fn(),
}));

class RelayChild extends EventEmitter {
  readonly pid = 123;
  readonly stdout = new PassThrough();
  connected = true;
  exitCode: number | null = null;
  signalCode = null;
  stall = false;
  readonly disconnect = vi.fn(() => {
    this.connected = false;
    if (!this.stall) this.exit();
  });
  readonly kill = vi.fn(() => {
    this.emit('error', new Error('Termination failed'));
    return false;
  });

  exit(): void {
    this.exitCode = 0;
    this.connected = false;
    this.emit('exit', 0);
    this.stdout.end();
  }
}

function fixture() {
  let relayPort = 18899;
  const children: RelayChild[] = [];
  vi.mocked(readChromeExtensionPairing).mockImplementation(async () => ({ pairingString: 'fixture', relayPort }));
  spawn.mockImplementation(() => {
    const child = new RelayChild();
    children.push(child);
    queueMicrotask(() => child.stdout.write(`standalone extension relay listening on 127.0.0.1:${relayPort}\n`));
    return child as unknown as ChildProcess;
  });
  const relay = new ChromeExtensionRelay(async () => ({
    env: { OPENCLAW_CONFIG_PATH: 'config.json', OPENCLAW_STATE_DIR: '.', JUSTDO_ELECTRON_PATH: process.execPath },
    runtimeRoot: '.',
    openclawEntry: 'openclaw.mjs',
    port: 18789,
    token: '',
  }));
  return { relay, children, setPort: (port: number) => { relayPort = port; } };
}

beforeEach(() => { vi.resetAllMocks(); });

it('reuses same-port pairing and retains an unconfirmed prior relay through a port change', async () => {
  const { relay, children, setPort } = fixture();

  await relay.pair();
  await relay.pair();
  expect(children).toHaveLength(1);
  children[0].stall = true;
  setPort(18900);
  await expect(relay.pair()).rejects.toThrow('has not exited');
  expect(children[0].disconnect).toHaveBeenCalledOnce();
  expect(children[0].kill).toHaveBeenCalledWith('SIGKILL');
  expect(children).toHaveLength(1);

  setPort(18899);
  await expect(relay.pair()).rejects.toThrow('has not exited');
  expect(children).toHaveLength(1);

  children[0].exit();
  setPort(18900);
  await expect(relay.pair()).resolves.toMatchObject({ relayPort: 18900 });
  expect(children).toHaveLength(2);
  await relay.dispose();
  expect(children[1].disconnect).toHaveBeenCalledOnce();
  expect(children[1].kill).not.toHaveBeenCalled();
}, 10_000);

it('runs the native shutdown hook when the parent IPC channel closes', async () => {
  const { relay } = fixture();
  const { spawn: spawnReal } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  const child = Promise.withResolvers<ChildProcess>();
  spawn.mockImplementationOnce((executable, [importFlag, lifetime], options) => {
    const processHandle = spawnReal(executable, [importFlag, lifetime, '-e', `
      process.once('SIGTERM', () => process.exit(23));
      setInterval(() => {}, 60_000);
      console.log('standalone extension relay listening on 127.0.0.1:18899');
    `], options);
    child.resolve(processHandle);
    return processHandle;
  });

  try {
    await relay.pair();
    const processHandle = await child.promise;
    const exit = once(processHandle, 'exit', { signal: AbortSignal.timeout(5_000) });
    processHandle.disconnect();
    await expect(exit).resolves.toEqual([23, null]);
  } finally {
    await relay.dispose();
  }
}, 10_000);

it('does not run the relay entry when the parent has already disconnected', async () => {
  const { relay } = fixture();
  const { spawn: spawnReal } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  const child = Promise.withResolvers<ChildProcess>();
  const pauseBeforePreload = `data:text/javascript,${encodeURIComponent(`
    if (process.connected) await new Promise(resolve => process.once('disconnect', resolve));
  `)}`;
  spawn.mockImplementationOnce((executable, [importFlag, lifetime], options) => {
    const processHandle = spawnReal(executable, [
      '--import', pauseBeforePreload, importFlag, lifetime, '-e', 'process.exit(42)',
    ], options);
    child.resolve(processHandle);
    return processHandle;
  });

  try {
    const pairing = expect(relay.pair()).rejects.toThrow('could not start');
    const processHandle = await child.promise;
    const exit = once(processHandle, 'exit', { signal: AbortSignal.timeout(5_000) });
    processHandle.disconnect();
    await expect(exit).resolves.toEqual([0, null]);
    await pairing;
  } finally {
    await relay.dispose();
  }
}, 10_000);
