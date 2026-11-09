import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const sqliteModule = process.env.APP_PLUGIN_TEST_SQLITE_MODULE;
const nativeSdk = process.env.OPENCLAW_SDK_ROOT ?? (process.env.OPENCLAW_RUNTIME
  ? path.join(process.env.OPENCLAW_RUNTIME, 'dist/plugin-sdk')
  : fileURLToPath(new URL('../../../vendor/openclaw-runtime/current/dist/plugin-sdk', import.meta.url)));
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: {
    alias: [
      { find: /^openclaw\/plugin-sdk\/routing$/u, replacement: path.join(nativeSdk, 'routing.js') },
      { find: /^@app-plugin\/sdk\/agent-execution$/u, replacement: fileURLToPath(new URL('../../sdk/app-plugin-sdk/agent-execution.ts', import.meta.url)) },
      { find: /^@runtime-services\/sdk\/session-policy-owner-client$/u, replacement: fileURLToPath(new URL('../runtime-services/sdk/session-policy-owner-client.ts', import.meta.url)) },
      ...(sqliteModule ? [{ find: /^better-sqlite3$/u, replacement: sqliteModule }] : []),
    ],
  },
  test: {
    include: ['{app,host,tests}/**/*.test.{ts,tsx}'],
    exclude: ['tests/host/**'],
    setupFiles: ['tests/setup.ts'],
    env: { APP_PLUGIN_HOST_ROOT: '' },
    environment: 'node',
    maxWorkers: 2,
  },
});
