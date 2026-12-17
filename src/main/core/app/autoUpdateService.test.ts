import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { APP_UPDATE_CONFIG } from '../../../config/appUpdate.js';
import { AppUpdateCheckFrequency as Frequency, type AppUpdateState } from '../../../shared/app/appUpdate.js';
import { updateConfiguration } from '../../../shared/app/update-release.js';
import { AutoUpdateService, nextAutomaticCheckAt } from './autoUpdateService.js';

const update = Buffer.from('fixture installer');
const endpoint = 'https://updates.example.test/desktop/';
const configuration = updateConfiguration(endpoint);
const release = {
  version: '1.1.0', size: update.byteLength, sha512: createHash('sha512').update(update).digest('base64'),
  releaseNotes: 'Release notes',
};

test('runs automatic checks once per local daily or weekly slot', () => {
  const monday = new Date(2026, 11, 14, 11).getTime();
  assert.equal(nextAutomaticCheckAt(Frequency.Never, monday), undefined);
  assert.equal(nextAutomaticCheckAt(Frequency.Daily, monday), monday + 10_000);
  assert.equal(nextAutomaticCheckAt(Frequency.Daily, monday, monday), new Date(2026, 11, 15, 10).getTime());
  assert.equal(nextAutomaticCheckAt(Frequency.Weekly, monday, monday), new Date(2026, 11, 21, 10).getTime());
});

test('unconfigured installs never connect to an update server', async () => {
  let requests = 0;
  const service = new AutoUpdateService({
    currentVersion: '1.0.0', product: 'Desktop', settings: '', cache: '', unavailableReason: 'unconfigured',
    emit() {}, requestInstall: () => false,
    async fetch() { requests++; throw new Error('unexpected request'); },
  });
  try {
    assert.equal((await service.check()).phase, 'unsupported');
    assert.equal((await service.download()).success, false);
    assert.equal((await service.install()).success, false);
    assert.equal(await service.releaseHistory(), null);
    assert.equal(service.preferences().unavailableReason, 'unconfigured');
    assert.equal(requests, 0);
  } finally { await service.close(false); }
});

test('persists the check preference, verifies the release and keeps the download after restart cancellation', async () => {
  assert.ok(configuration);
  const root = await mkdtemp(join(tmpdir(), 'updates-'));
  const states: AppUpdateState[] = [];
  const requests: string[] = [];
  let installed: string | undefined;
  let confirmed = false;
  const options: ConstructorParameters<typeof AutoUpdateService>[0] = {
    currentVersion: '1.0.0', product: 'Desktop', settings: root, cache: join(root, 'cache'), configuration,
    emit: state => states.push(state),
    requestInstall: () => confirmed,
    async prepareInstaller(file) {
      installed = file;
      return { launch: async () => {}, cancel() {} };
    },
    async fetch(url, options) {
      assert.equal(options?.credentials, 'omit');
      requests.push(String(url));
      return requests.length === 1 ? Response.json(release) : new Response(update);
    },
  };
  const service = new AutoUpdateService(options);
  try {
    await service.setCheckFrequency(Frequency.Never);
    assert.equal(service.preferences().nextCheckAt, undefined);
    const check = service.check();
    assert.equal(check, service.check());
    assert.equal((await check).availableVersion, release.version);
    const download = service.download();
    assert.equal(download, service.download());
    assert.equal((await download).state.phase, 'downloaded');
    assert.deepEqual(requests, [endpoint + 'latest.json', endpoint + 'Desktop-Setup-1.1.0-x64.exe']);
    assert.equal((await service.install()).state.phase, 'downloaded');
    confirmed = true;
    assert.equal((await service.install()).success, true);
    assert.equal(installed, join(options.cache, 'pending.exe'));
    assert.ok(states.some(state => state.phase === 'downloading' && state.downloadPercent === 100));
    const restored = new AutoUpdateService(options);
    assert.equal(restored.preferences().checkFrequency, Frequency.Never);
    await restored.close(true);
  } finally {
    await service.close(false);
    await rm(root, { recursive: true, force: true });
  }
});

test('rejects an installer with a mismatched digest and removes the download', async () => {
  assert.ok(configuration);
  const root = await mkdtemp(join(tmpdir(), 'updates-'));
  const cache = join(root, 'cache');
  const service = new AutoUpdateService({
    currentVersion: '1.0.0', product: 'Desktop', settings: root, cache, configuration, emit() {}, requestInstall: () => false,
    async fetch(url) {
      return String(url).endsWith('latest.json') ? Response.json(release) : new Response(Buffer.alloc(update.length));
    },
  });
  try {
    await service.check();
    assert.equal((await service.download()).errorCode, 'DOWNLOAD_FAILED');
    await writeFile(join(cache, 'pending.exe'), 'unused', { flag: 'wx' });
  } finally {
    await service.close(false);
    await rm(root, { recursive: true, force: true });
  }
});

test('loads release history on demand from an HTTP feed and retries after malformed responses', async () => {
  const history = {
    schemaVersion: 1, latestVersion: '1.1.0',
    releases: [
      { version: '1.1.0', releaseDate: '2026-12-17T10:00:00.000Z', releaseNotes: 'New release' },
      { version: '1.0.0', releaseDate: '2026-12-09T10:00:00.000Z', releaseNotes: 'First release' },
    ],
  };
  const paths: (string | undefined)[] = [];
  let responses = 0;
  const server = createServer((request, reply) => {
    paths.push(request.url);
    if (request.url === '/desktop/release-history.json') {
      reply.writeHead(302, { Location: '/releases/release-history.json' }).end();
      return;
    }
    responses += 1;
    reply.writeHead(200, { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' });
    if (responses === 1) {
      reply.end(Buffer.alloc(APP_UPDATE_CONFIG.releaseHistory.maxBytes + 1, ' '));
    } else {
      reply.end(JSON.stringify(responses === 2 ? { ...history, releases: history.releases.toReversed() } : history));
    }
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const config = updateConfiguration(`http://127.0.0.1:${address.port}/desktop`);
    assert.ok(config);
    const service = new AutoUpdateService({
      currentVersion: '1.0.0', product: 'Desktop', settings: '', cache: '', configuration: config,
      emit() {}, requestInstall: () => false,
    });
    try {
      assert.deepEqual(paths, []);
      const first = service.releaseHistory();
      assert.equal(service.releaseHistory(), first);
      await assert.rejects(first, /Release history unavailable/);
      await assert.rejects(service.releaseHistory(), /Release history unavailable/);
      assert.deepEqual(await service.releaseHistory(), history);
      assert.deepEqual(paths, [
        '/desktop/release-history.json', '/releases/release-history.json',
        '/desktop/release-history.json', '/releases/release-history.json',
        '/desktop/release-history.json', '/releases/release-history.json',
      ]);
      assert.equal(service.state().phase, 'idle');
    } finally { await service.close(false); }
  } finally { await new Promise<void>(resolve => { server.close(() => resolve()); }); }
});
