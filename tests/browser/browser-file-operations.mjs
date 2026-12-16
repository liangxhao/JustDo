import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { build } from 'esbuild';

async function runProbe(source, launches = [[]], recordingGuest = false) {
  const temp = resolve(tmpdir());
  const scratch = await mkdtemp(join(temp, 'browser-native-probe-'));
  try {
    const electron = createRequire(import.meta.url)('electron');
    const probe = join(scratch, 'probe.cjs');
    await build({
      entryPoints: {
        probe: resolve(import.meta.dirname, source),
        ...(recordingGuest && { 'browser-recording-guest': resolve(import.meta.dirname,
          '../../src/main/preload/browser-recording-guest.ts') }),
      },
      bundle: true, platform: 'node', format: 'cjs', outdir: scratch,
      outExtension: { '.js': '.cjs' }, external: ['electron'],
    });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    for (const flags of launches) await promisify(execFile)(
      electron, [probe, '--user-data-dir=' + join(scratch, 'profile'), '--disable-background-networking', ...flags],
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

test('Electron renders native PDFs and opens bundled DevTools only in its native inspector',
  { timeout: 40_000 }, () => runProbe('browser-devtools.ts'));

test('completed browser download history survives restart and removal preserves the file',
  { timeout: 40_000 }, () => runProbe('browser-download-history.ts', [[], ['--check-download-history']]));

test('Electron named profiles isolate imported browser state and scope approved targets',
  { timeout: 40_000 }, () => runProbe('browser-profiles.ts', [[], ['--browser-profile-restart']], true));

test('installed Chromium history imports committed visits from a private database and WAL copy',
  { timeout: 40_000, skip: process.platform !== 'win32' }, () => runProbe('browser-profiles.ts', [['--browser-installed-history']], true));

test('Electron binds cross-origin accessibility to the approved site-isolated iframe and document',
  { timeout: 40_000 }, () => runProbe('browser-frame-snapshot.ts'));

test('Electron opens approved workspace HTML in isolated foreground and background tabs',
  { timeout: 40_000 }, () => runProbe('browser-workspace-preview.ts', [[]], true));
