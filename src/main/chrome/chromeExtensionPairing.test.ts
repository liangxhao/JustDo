import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readChromeExtensionPairing } from './chromeExtensionPairing';

const cli = {
  openclawEntry: 'unused',
  port: 42871,
  token: 'unused',
  env: { ...process.env, JUSTDO_ELECTRON_PATH: process.execPath },
};
const relayPort = 42881;
const gateway = `ws://127.0.0.1:${cli.port}`;
const localPairing = `ws://127.0.0.1:${relayPort}/extension?gateway=${encodeURIComponent(gateway)}#${'a'.repeat(64)}`;

describe('native Chrome extension pairing', () => {
  let runtimeRoot: string;
  let entry: string;
  const browser = { profiles: { work: { driver: 'extension', cdpPort: relayPort } } };
  const pair = () => readChromeExtensionPairing({ ...cli, runtimeRoot }, browser);

  beforeEach(() => {
    runtimeRoot = mkdtempSync(path.join(tmpdir(), 'chrome-pair-'));
    const directory = path.join(runtimeRoot, 'dist', 'chrome', 'relay');
    mkdirSync(directory, { recursive: true });
    entry = path.join(directory, 'pair.mjs');
  });

  afterEach(() => rmSync(runtimeRoot, { recursive: true, force: true }));

  it('passes the local Gateway and browser profile over stdin and preserves the pairing hint', async () => {
    writeFileSync(entry, [
      "import assert from 'node:assert/strict';",
      "import { readFileSync } from 'node:fs';",
      "assert.equal(process.env.ELECTRON_RUN_AS_NODE, '1');",
      `assert.deepEqual(JSON.parse(readFileSync(0, 'utf8')), ${JSON.stringify({
        gateway: { mode: 'local', bind: 'loopback', port: cli.port },
        browser,
      })});`,
      `process.stdout.write(${JSON.stringify(JSON.stringify({ pairingString: localPairing, relayPort }))});`,
    ].join('\n'));
    await expect(pair()).resolves.toEqual({ pairingString: localPairing, relayPort });
  });

  it.each([
    localPairing.replace('127.0.0.1', 'remote.example'),
    localPairing.replace(`:${relayPort}/extension`, ':42882/extension'),
    localPairing.replace('/extension', '/browser/extension'),
    localPairing.replace('a'.repeat(64), 'invalid'),
    null,
  ])('rejects a non-local, mismatched or invalid relay endpoint', async pairingString => {
    writeFileSync(entry, `process.stdout.write(${JSON.stringify(JSON.stringify({ pairingString, relayPort }))});`);
    await expect(pair()).rejects.toThrow('invalid Chrome extension pairing result');
  });

  it('keeps pairing credentials out of failed process errors', async () => {
    writeFileSync(entry, `console.log(${JSON.stringify(localPairing)}); process.exitCode = 1;`);
    await expect(pair()).rejects.toThrow(/^Chrome extension pairing is unavailable\.$/);
  });
});
