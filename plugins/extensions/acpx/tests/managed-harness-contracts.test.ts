// These pure contracts always run in the application's ordinary test command.
import '../src/harness/claude-policy.test.js';
import '../src/harness/codex-policy.test.js';
import '../src/harness/run-tool-grant.test.js';
import '../src/harness/run-tool-bridge.test.js';

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';

const repo = path.resolve(import.meta.dirname, '../../../..');
const runtime = process.env.OPENCLAW_RUNTIME ?? path.join(repo, 'vendor/openclaw-runtime/current');
const prepared = existsSync(path.join(runtime, 'dist/plugin-sdk/agent-harness-runtime.js'));
const execute = promisify(execFile);
const nativeSdkSuiteTimeoutMs = 180_000;

it.skipIf(!prepared)(
  'runs the isolated public-SDK harness, hooks, catalog and cleanup contracts against the prepared runtime',
  async () => {
    const files = [
      'src/harness/host-tool-bridge.test.ts',
      'src/harness/managed-harness.test.ts',
      'src/harness/managed-harness-prompt.test.ts',
      'src/agent-runtime-registration.test.ts',
      'src/agent-runtime-candidates.test.ts',
      'src/agent-runtime-run-proof.test.ts',
    ];
    const result = await execute(
      process.execPath,
      [
        path.join(repo, 'node_modules/vitest/vitest.mjs'),
        'run',
        '--config',
        'scripts/test/openclaw/acpx.vitest.config.mts',
        ...files.map(file => `plugins/extensions/acpx/${file}`),
      ],
      {
        cwd: repo,
        windowsHide: true,
        timeout: nativeSdkSuiteTimeoutMs,
        maxBuffer: 64 * 1024,
        env: { ...process.env, OPENCLAW_RUNTIME: runtime },
      },
    );
    expect(result.stdout).toContain('passed');
  },
  nativeSdkSuiteTimeoutMs + 5_000,
);

it.skipIf(!prepared)(
  'proves the real admitted host factory, workspace scopes, and original run policy through MCP',
  async () => {
    const { stdout } = await execute(
      process.execPath,
      [path.join(repo, 'plugins/extensions/acpx/scripts/probe-host-tool-surface.mjs'), runtime],
      { cwd: repo, windowsHide: true, timeout: 65_000, maxBuffer: 32_768 },
    );
    expect(JSON.parse(stdout.trim())).toEqual({
      productionHostFactory: true,
      originalRunHooks: true,
      policyDenial: true,
      retiredSourceDenied: true,
      workspaceOnlyReadWrite: true,
      agentWorkspaceOnlyOverride: true,
      classifiedWorkspaceOnlyOverride: true,
    });
  },
  70_000,
);
