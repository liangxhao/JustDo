import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';

const execute = promisify(execFile);

it('proves ACP MCP retention, same-session reload, permission denial and canonical cancellation', async () => {
  const script = path.resolve(import.meta.dirname, '../scripts/probe-harness-runtime.mjs');
  const { stdout } = await execute(process.execPath, [script], {
    timeout: 50_000,
    windowsHide: true,
    maxBuffer: 64 * 1024,
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH },
  });
  expect(JSON.parse(stdout.trim())).toEqual({
    retainedClientRefreshesMcp: false,
    shutdownReloadPreservesSession: true,
    shutdownReloadRefreshesMcp: true,
    permissionDenial: true,
    canonicalCancellation: true,
    teamQualified: false,
  });
}, 55_000);
