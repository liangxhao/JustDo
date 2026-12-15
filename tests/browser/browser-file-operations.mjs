import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { build } from 'esbuild';

async function runProbe(source) {
  const temp = resolve(tmpdir());
  const scratch = await mkdtemp(join(temp, 'browser-native-probe-'));
  try {
    const electron = createRequire(import.meta.url)('electron');
    const probe = join(scratch, 'probe.cjs');
    await build({
      entryPoints: [resolve(import.meta.dirname, source)],
      bundle: true, platform: 'node', format: 'cjs', outfile: probe, external: ['electron'],
    });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    await promisify(execFile)(electron, [probe, '--user-data-dir=' + join(scratch, 'profile'), '--disable-background-networking'],
      { env, windowsHide: true, timeout: 30_000 });
  } finally {
    if (dirname(scratch) === temp) await rm(scratch, { recursive: true, force: true, maxRetries: 4 });
  }
}

test('Electron browser file operations keep transfer results and upload selection in the approved workspace',
  { timeout: 40_000 }, () => runProbe('browser-file-operations.ts'));

test('Electron controls exact approved dialogs and retains task emulation across browser actions',
  { timeout: 40_000 }, () => runProbe('browser-page-modes.ts'));

test('Electron trusted pointer gestures remain bound to the approved viewport',
  { timeout: 40_000 }, () => runProbe('browser-pointer.ts'));
