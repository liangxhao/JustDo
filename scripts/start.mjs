import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { product as PRODUCT_NAME } from './packaging/product.mjs';
import { BROWSER_AUTHENTICATION_BUILD_FILE } from '../src/shared/browser/browserAuthentication.ts';

const marker = 'node_modules/electron/path.txt';
const executable = existsSync(marker) && resolve('node_modules/electron/dist', readFileSync(marker, 'utf8').trim());
if (!executable || !existsSync(executable)) {
  console.error('[Desktop] Prepare Electron first. See README.md and run npm run setup:electron.');
  process.exit(1);
}
const env = { ...process.env, HARNESS_NODE: process.execPath };
delete env.ELECTRON_RUN_AS_NODE;
const live = process.argv.includes('--live-test');
const testing = live || process.argv.includes('--verify');
const assets = ['renderer/index.html', 'renderer/session-diagram.html', 'main.cjs', 'preload.cjs', 'browser-recording-guest.cjs', 'host.mjs', 'sandbox-check.mjs', 'terminal.cjs',
  'browser-script-worker.mjs', 'official-sessions.mjs', 'app-server-launcher.mjs', 'chrome-document-parser.py', BROWSER_AUTHENTICATION_BUILD_FILE, 'drawio/public.pack', 'drawio/integrity.json', 'chrome-extension/manifest.json'];
if (process.platform === 'win32') assets.push('chrome-native/BrowserControlHost.exe', PRODUCT_NAME.toLowerCase() + '-cli.exe');
const buildEnv = { ...env };
for (const key of ['HARNESS_API_KEY', 'HARNESS_MODEL', 'HARNESS_BASE_URL', 'HARNESS_IMAGE_INPUT']) delete buildEnv[key];
if (!assets.every(asset => existsSync(resolve('dist', asset)))) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
    env: buildEnv, stdio: 'inherit', windowsHide: true,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Keep the test runner and its controlled HTTP provider out of the app bundle.
if (testing) {
  const { build } = await import('esbuild');
  await build({
    entryPoints: ['tests/tooling/run.ts'], platform: 'node', bundle: true, external: ['electron', '@deepseek-ai/*'],
    outfile: 'dist/verify.cjs',
  });
}
const entry = resolve(testing ? 'dist/verify.cjs' : 'dist/main.cjs');
const flags = testing ? ['--lang=zh-CN', ...(live ? ['--live-test'] : [])] : [];
const child = spawn(executable, [entry, ...flags], {
  // Electron starts the test window hidden. The browser fixture must be able
  // to show and focus it later to deliver native input to the guest view.
  env: testing ? buildEnv : env, stdio: 'inherit',
});
child.on('exit', code => { process.exitCode = code ?? 1; });
