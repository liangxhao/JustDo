import { describe, expect, it, vi } from 'vitest';

import { readChromeExtensionPairing } from './chromeExtensionPairing';

const cli = {
  openclawEntry: 'openclaw.mjs',
  runtimeRoot: 'runtime',
  port: 42871,
  token: 'unused',
  env: {},
};
const relayPort = 42881;
const gateway = `ws://127.0.0.1:${cli.port}`;
const localPairing = `ws://127.0.0.1:${relayPort}/extension?gateway=${encodeURIComponent(gateway)}#${'a'.repeat(64)}`;
const read = (pairingString: unknown = localPairing) =>
  readChromeExtensionPairing(
    async () => cli,
    async () => JSON.stringify({ pairingString, relayPort }),
  );

describe('native Chrome extension pairing', () => {
  it('returns the local relay endpoint and preserves the Gateway hint', async () => {
    const command = vi.fn(async () => JSON.stringify({ pairingString: localPairing, relayPort }));
    await expect(readChromeExtensionPairing(async () => cli, command))
      .resolves.toEqual({ pairingString: localPairing, relayPort });
    expect(command).toHaveBeenCalledWith(cli);
  });

  it.each([
    localPairing.replace('127.0.0.1', 'remote.example'),
    localPairing.replace(`:${relayPort}/extension`, ':42882/extension'),
    localPairing.replace('/extension', '/browser/extension'),
    localPairing.replace('a'.repeat(64), 'invalid'),
    null,
  ])('rejects a non-local, mismatched or invalid relay endpoint', async pairing => {
    await expect(read(pairing)).rejects.toThrow('invalid Chrome extension pairing result');
  });
});
