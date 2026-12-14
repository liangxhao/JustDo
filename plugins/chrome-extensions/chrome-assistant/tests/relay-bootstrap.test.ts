import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  APP_NOT_RUNNING_CODE,
  ensureAppServer,
} from '../conversation-overlay/modules/app-server-background.js';
import {
  findLocalProductRelay,
  isLocalGatewayRelay,
  requestLocalBootstrap,
} from '../conversation-overlay/modules/relay-bootstrap.js';
import { parsePairingString } from '../openclaw/modules/relay-core.js';
import { hasExactKeys } from '../openclaw/modules/strict-json.js';

const { prepareChromeExtension } = require('../scripts/prepare.cjs');

vi.mock(
  '../conversation-overlay/modules/app-server-background.js',
  () => ({
    APP_NOT_RUNNING_CODE: 'APP_NOT_RUNNING',
    ensureAppServer: vi.fn(),
  }),
);

class FixtureSocket {
  static current: FixtureSocket;
  listeners = new Map<string, Array<(event: { data?: string }) => void>>();
  sent: Array<Record<string, unknown>> = [];
  close = vi.fn(() => this.emit('close'));
  constructor(readonly url: string) {
    FixtureSocket.current = this;
  }
  addEventListener(type: string, listener: (event: { data?: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  emit(type: string, response?: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(response === undefined ? {} : { data: JSON.stringify(response) });
    }
  }
}

const request = { v: 1, op: 'bootstrap', nonce: 'test-nonce' };
const begin = async () => {
  const result = requestLocalBootstrap({}, request);
  await Promise.resolve();
  return { result, socket: FixtureSocket.current };
};

it('recognizes local relay pairings without URL.parse and requires the same credential for a replacement', async () => {
  const legacyUrl = class extends URL {};
  Object.defineProperty(legacyUrl, 'parse', { value: undefined });
  vi.stubGlobal('URL', legacyUrl);
  const token = 'a'.repeat(64);
  const current = { relayUrl: 'ws://127.0.0.1:18789/browser/extension', token };
  const discover = (candidate: string) => findLocalProductRelay(
    {},
    current,
    parsePairingString,
    async (_chrome: object, { nonce }: { nonce: string }) => ({
      ok: true,
      nonce,
      pairingString: candidate,
    }),
  );
  try {
    expect(isLocalGatewayRelay(undefined)).toBe(false);
    expect(isLocalGatewayRelay(current.relayUrl)).toBe(true);
    await expect(discover(`ws://127.0.0.1:18792/extension#${token}`))
      .resolves.toMatchObject({ relayUrl: 'ws://127.0.0.1:18792/extension' });
    await expect(discover(`ws://127.0.0.1:18792/extension#${'b'.repeat(64)}`))
      .resolves.toBeUndefined();
    await expect(discover(`wss://relay.example.test/extension#${token}`))
      .resolves.toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('product relay bootstrap transport', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FixtureSocket);
    vi.stubGlobal('chrome', { runtime: { getManifest: () => ({ version: '2.3.0' }) } });
    vi.mocked(ensureAppServer).mockReset().mockResolvedValue({
      localAppServerUrl: 'ws://127.0.0.1:42870/app-server?token=fixture',
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('discovers the product host and returns native pairing after initializing its socket', async () => {
    const { result, socket } = await begin();
    expect(ensureAppServer).toHaveBeenCalledWith('browser-bootstrap');
    socket.emit('open');
    expect(socket.sent[0]).toMatchObject({ method: 'initialize' });
    expect(socket.sent).toHaveLength(1);
    socket.emit('message', { id: 'unrelated', result: {} });
    socket.emit('message', { id: 'relay:init:test-nonce', result: {} });
    expect(socket.sent.slice(1)).toEqual([
      { method: 'initialized' },
      { id: 'relay:pair:test-nonce', method: 'chrome/extension/pair', params: {} },
    ]);
    socket.emit('message', {
      id: 'relay:pair:test-nonce',
      result: { pairingString: 'private-pairing' },
    });
    expect(await result).toEqual({
      v: 1,
      ok: true,
      nonce: 'test-nonce',
      pairingString: 'private-pairing',
    });
    expect(socket.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['error', 'close'])('returns a retryable result and closes on %s', async type => {
    const { result, socket } = await begin();
    socket.emit(type);
    expect(await result).toEqual({ v: 1, ok: false, code: 'pairing_unavailable' });
    expect(socket.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out without retaining a live bootstrap socket', async () => {
    const { result, socket } = await begin();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await result).toMatchObject({ ok: false, code: 'pairing_unavailable' });
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('redacts server errors and rejects malformed pairing responses', async () => {
    for (const response of [
      { error: { message: 'private credential' } },
      { result: { pairingString: null } },
    ]) {
      const { result, socket } = await begin();
      socket.emit('message', { id: 'relay:pair:test-nonce', ...response });
      expect(await result).toEqual({ v: 1, ok: false, code: 'pairing_unavailable' });
    }
  });

  it.each([APP_NOT_RUNNING_CODE, 'NATIVE_HOST_UNAVAILABLE', 'NATIVE_HOST_TIMEOUT'])(
    'keeps discovery errors of type %s retryable',
    async code => {
      vi.mocked(ensureAppServer).mockRejectedValue(Object.assign(new Error('Discovery failed.'), { code }));
      await expect(requestLocalBootstrap({}, request)).resolves.toEqual({
        v: 1, ok: false, code: 'pairing_unavailable',
      });
    },
  );

  it('requires manual setup for incompatible native discovery', async () => {
    vi.mocked(ensureAppServer).mockRejectedValue(Object.assign(new Error('Incompatible host.'), {
      code: 'INCOMPATIBLE_VERSION',
    }));
    await expect(requestLocalBootstrap({}, request)).resolves.toEqual({
      v: 1, ok: false, code: 'manual_required',
    });
  });

  it('recovers a stored native host failure with selected tab access once the host responds', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-bootstrap-recovery-'));
    try {
      const projectRoot = path.resolve(__dirname, '../../../..');
      fs.cpSync(
        path.join(projectRoot, 'plugins/chrome-extensions/chrome-assistant'),
        path.join(directory, 'plugins/chrome-extensions/chrome-assistant'),
        { recursive: true },
      );
      fs.cpSync(
        path.join(projectRoot, 'resources/icons/png'),
        path.join(directory, 'resources/icons/png'),
        {
          recursive: true,
        },
      );
      fs.copyFileSync(path.join(projectRoot, 'package.json'), path.join(directory, 'package.json'));
      const prepared = prepareChromeExtension({
        repoRoot: directory,
      });
      const source = fs.readFileSync(
        path.join(prepared.outputDir, 'modules/native-bootstrap.js'),
        'utf8',
      );
      const stored: Record<string, unknown> = {
        nativeBootstrapState: 'manual_required',
        nativeBootstrapFailureCode: 'native_host_error',
      };
      const chrome = {
        storage: {
          local: {
            get: async () => ({ ...stored }),
            set: async (values: Record<string, unknown>) => Object.assign(stored, values),
            remove: async (keys: string[]) =>
              keys.forEach(key => {
                delete stored[key];
              }),
          },
        },
      };
      const createController = vm.runInNewContext(
        source.replace(/^import .*;$/gm, '').replace(/\bexport /g, '') +
          ';createNativeBootstrapController',
        {
          randomRelayBase64Url: () => request.nonce,
          parsePairingString,
          hasExactKeys,
          ACCESS_MODE_SELECTED: 'selected',
          chrome,
          crypto: {},
        },
      );
      const applyPairing = vi.fn(async () => ({ ok: true }));
      const controller = createController({
        getPairing: async () => undefined,
        applyPairing,
        requestBootstrap: requestLocalBootstrap,
      });
      vi.mocked(ensureAppServer).mockRejectedValueOnce(
        Object.assign(new Error('Native host pipe closed.'), { code: 'NATIVE_HOST_UNAVAILABLE' }),
      );

      expect(await controller.attempt()).toEqual({
        status: 'retrying',
        code: 'pairing_unavailable',
      });
      expect(applyPairing).not.toHaveBeenCalled();

      const previousSocket = FixtureSocket.current;
      const recovered = controller.attempt();
      for (let index = 0; index < 20 && FixtureSocket.current === previousSocket; index += 1)
        await Promise.resolve();
      const socket = FixtureSocket.current;
      expect(socket).not.toBe(previousSocket);
      socket.emit('open');
      socket.emit('message', { id: `relay:init:${request.nonce}`, result: {} });
      socket.emit('message', {
        id: `relay:pair:${request.nonce}`,
        result: { pairingString: `ws://127.0.0.1:42870/extension#${'c'.repeat(64)}` },
      });

      expect(await recovered).toEqual({ status: 'paired' });
      expect(applyPairing).toHaveBeenCalledOnce();
      expect(applyPairing).toHaveBeenCalledWith(expect.objectContaining({
        accessMode: 'selected', source: 'native',
      }));
      expect(await controller.status()).toEqual({ disabled: false, state: 'ready' });
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('ignores late responses after timing out and handles malformed frames', async () => {
    const { result, socket } = await begin();
    socket.emit('message', null);
    expect(await result).toMatchObject({ ok: false });
    socket.emit('open');
    socket.emit('message', { id: 'relay:init:test-nonce', result: {} });
    expect(socket.sent).toHaveLength(0);
  });
});
