import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { build } from 'esbuild';

test('background browser scopes real Electron pages to one approved run', { timeout: 40_000 }, async () => {
  const temp = resolve(tmpdir());
  const scratch = await mkdtemp(join(temp, 'background-browser-'));
  try {
    const electron = createRequire(import.meta.url)('electron');
    const probe = join(scratch, 'probe.cjs');
    await build({ entryPoints: [resolve(import.meta.dirname, 'background-browser.ts')],
      bundle: true, platform: 'node', format: 'cjs', outfile: probe, external: ['electron'] });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    await promisify(execFile)(electron, [probe, '--user-data-dir=' + join(scratch, 'profile'), '--disable-background-networking'],
      { env, windowsHide: true, timeout: 30_000 });
  } finally {
    if (dirname(scratch) === temp) await rm(scratch, { recursive: true, force: true, maxRetries: 4 });
  }
});
