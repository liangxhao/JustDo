import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { build } from 'esbuild';

const executable = resolve(import.meta.dirname, '../../dist/chrome-native/BrowserControlHost.exe');

test('Chrome native host admits only its configured origin and paired control request', {
  skip: process.platform === 'win32' && existsSync(executable) ? false : 'Requires the built Windows native host', timeout: 10000,
}, async () => {
  const origin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const endpoint = 'http://127.0.0.1:19482';
  const code = '0123456789abcdef0123456789abcdef';
  const registry = [];
  const compiled = { exports: {} };
  const require = createRequire(import.meta.url);
  const bundled = await build({ entryPoints: [resolve(import.meta.dirname, '../../src/main/chrome/native-messaging.ts')],
    bundle: true, format: 'cjs', platform: 'node', packages: 'external', write: false });
  new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(id => {
    if (id !== 'node:child_process') return require(id);
    return { execFile(program, args, _options, callback) {
      assert.equal(program, 'reg.exe');
      registry.push(args);
      callback(null, '', '');
    } };
  }, compiled, compiled.exports);
  const directory = await mkdtemp(join(tmpdir(), 'browser-control-native-'));
  let requests = 0;
  const appServerUrl = 'ws://127.0.0.1:19483/app-server?token=' + 'a'.repeat(64);
  const options = { directory, executable, origin, packaged: false, permitted: true, discoverAppServer: () => appServerUrl, async issuePairing() {
    requests++;
    return { endpoint, code };
  } };
  const { chromeNativeMessaging } = compiled.exports;
  const native = chromeNativeMessaging(options);
  async function request(bin, caller, message) {
    const child = spawn(bin, [caller], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const bytes = Buffer.from(JSON.stringify(message));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(bytes.length);
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stdin.end(Buffer.concat([length, bytes]));
    assert.equal((await once(child, 'close'))[0], 0);
    const response = Buffer.concat(chunks);
    assert.equal(response.readUInt32LE(), response.length - 4);
    return JSON.parse(response.subarray(4).toString('utf8'));
  }

  try {
    await assert.rejects(chromeNativeMessaging({ ...options, permitted: false }).enable(), /unavailable/);
    assert.equal(registry.length, 0);
    await native.enable();
    assert.equal(registry.length, 1);
    const [args] = registry;
    assert.match(args[1], /NativeMessagingHosts\\com\.browser_control\.harness_dev$/);
    assert.equal(args.at(-1), '/reg:32');
    const manifest = JSON.parse(await readFile(args[args.indexOf('/d') + 1], 'utf8'));
    assert.deepEqual(manifest.allowed_origins, [origin + '/']);
    const pair = { type: 'pair', version: 2 };
    const call = (message, sender = origin + '/') => request(manifest.path, sender, message);
    assert.deepEqual(await call(pair), { pairing: endpoint + '/' + code });
    assert.deepEqual(await call({ type: 'pair', version: 1 }), { error: 'unavailable' });
    assert.deepEqual(await call({ type: 'session/list', version: 2 }), { error: 'unavailable' });
    assert.deepEqual(await call(pair, 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/'), { error: 'unavailable' });
    assert.equal(requests, 1);
    const constraints = { manifestSchemaVersion: 2, requiredNativeHostProtocolVersion: 2,
      requiredAppServerProtocolVersion: 4, nativeHostName: manifest.name };
    const discover = method => ({ jsonrpc: '2.0', id: method, method: 'codexRuntime/' + method, params: { constraints } });
    assert.deepEqual((await call(discover('hello'))).result, {
      manifestSchemaVersion: 2, nativeHostProtocolVersion: 2, supportedProtocolVersions: [4],
    });
    assert.deepEqual((await call(discover('ensure'))).result,
      { localAppServerUrl: appServerUrl, runtimeConfig: { protocolVersion: 4 } });
    assert.equal((await call({ ...discover('ensure'),
      params: { constraints: { ...constraints, nativeHostName: 'other.host' } } })).error.data.code, 'UNSUPPORTED_PROTOCOL');
    assert.equal((await call(discover('restart'))).error.code, -32601);
    await native.disable();
    assert.equal((await call(discover('ensure'))).error.data.code, 'APP_NOT_RUNNING');
    assert.deepEqual(await call(pair), { error: 'unavailable' });
  } finally {
    await native.disable();
    await rm(directory, { recursive: true, force: true });
  }
});
