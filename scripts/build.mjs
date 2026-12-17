import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build as bundle } from 'esbuild';
import { build } from 'vite';
import { buildChromeAssets } from './chrome/build.mjs';
import { buildAppServerLauncher } from './packaging/app-server-launcher.mjs';
import { product as PRODUCT_NAME } from './packaging/product.mjs';
import { BROWSER_AUTHENTICATION_CONFIG } from '../src/config/browserAuthentication.ts';
import { BROWSER_AUTHENTICATION_BUILD_FILE, resolveBrowserAuthenticationConfig } from '../src/shared/browser/browserAuthentication.ts';

const { executableName, localEndpoint } = resolveBrowserAuthenticationConfig(BROWSER_AUTHENTICATION_CONFIG);
await Promise.all([
  buildChromeAssets(),
  buildAppServerLauncher(resolve('dist', PRODUCT_NAME.toLowerCase() + '-cli.exe'), true),
  bundle({
    entryPoints: {
      main: 'src/main/main.ts',
      preload: 'src/main/preload/index.ts',
      'browser-recording-guest': 'src/main/preload/browser-recording-guest.ts',
    },
    bundle: true, platform: 'node', external: ['electron', '@deepseek-ai/*'], outdir: 'dist', outExtension: { '.js': '.cjs' },
  }),
  bundle({
    entryPoints: ['src/main/ipc/app/terminal-pty.ts'], platform: 'node', bundle: true,
    external: ['node-pty'], format: 'cjs', outfile: 'dist/terminal.cjs',
  }),
  bundle({
    entryPoints: {
      host: 'src/host/index.ts',
      'official-sessions': 'src/host/session/official-sessions.ts',
      'app-server-launcher': 'src/node/external-access/launcher.ts',
      'sandbox-check': 'src/host/execution/sandbox-check.ts',
      'browser-script-worker': 'src/main/browser/agent/browser-script-worker.ts',
    },
    platform: 'node', bundle: true, packages: 'external', format: 'esm', outdir: 'dist', outExtension: { '.js': '.mjs' },
  }),
  build({
    root: 'src/renderer', base: './', publicDir: false, envDir: false,
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('../src/renderer', import.meta.url)),
        '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)),
        mermaid: 'mermaid/dist/mermaid.core.mjs',
      },
    },
    build: {
      outDir: '../../dist/renderer', emptyOutDir: true, reportCompressedSize: false,
      target: 'es2023', chunkSizeWarningLimit: 2500,
      rolldownOptions: { input: [resolve('src/renderer/index.html'), resolve('src/renderer/session-diagram.html')] },
    },
  }),
]);
await writeFile(resolve('dist', BROWSER_AUTHENTICATION_BUILD_FILE),
  JSON.stringify({ executableName, localEndpoint: localEndpoint.href }));
