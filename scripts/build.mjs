import { fileURLToPath } from 'node:url';

import { build as bundle } from 'esbuild';
import { build } from 'vite';

await Promise.all([
  bundle({
    entryPoints: { main: 'src/main/main.ts', preload: 'src/main/preload/index.ts' },
    bundle: true, platform: 'node', external: ['electron'], outdir: 'dist', outExtension: { '.js': '.cjs' },
  }),
  bundle({
    entryPoints: ['src/main/ipc/app/terminal-pty.ts'], platform: 'node', bundle: true,
    external: ['node-pty'], format: 'cjs', outfile: 'dist/terminal.cjs',
  }),
  bundle({
    entryPoints: { host: 'src/host/index.ts', 'sandbox-check': 'src/host/execution/sandbox-check.ts' },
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
    },
  }),
]);
