import fs from 'node:fs/promises';
import path from 'node:path';

import {
  assertClaudeHarnessAdapter,
  CLAUDE_HARNESS_ADAPTER_VERSION,
  CLAUDE_HARNESS_POLICY_VERSION,
} from './claude-policy.js';
import type { ManagedAcpLaunch, ManagedAcpLaunchInput } from './managed-targets.js';

export async function prepareManagedClaudeLaunch(input: ManagedAcpLaunchInput): Promise<ManagedAcpLaunch> {
  const adapterRoot = path.join(input.pluginRoot, 'node_modules/@agentclientprotocol/claude-agent-acp');
  assertClaudeHarnessAdapter(
    JSON.parse(await fs.readFile(path.join(adapterRoot, 'package.json'), 'utf8')),
  );
  return {
    command: [
      process.execPath,
      path.join(input.pluginRoot, 'scripts/claude-harness-shim.mjs'),
      adapterRoot,
      '--',
      ...input.command,
    ],
    env: {
      ...input.env,
      AGENT_RUNTIME_CLAUDE_POLICY_VERSION: String(CLAUDE_HARNESS_POLICY_VERSION),
      AGENT_RUNTIME_CLAUDE_CATALOG_ONLY: input.scopeKey ? '0' : '1',
    },
    // The wrapper verifies the CLI version at every launch. Catalog publication
    // waits for that actual startup.
    policy: {
      target: 'claude',
      cliVersion: '2.1.259 (Claude Code)',
      adapterVersion: CLAUDE_HARNESS_ADAPTER_VERSION,
      policyVersion: CLAUDE_HARNESS_POLICY_VERSION,
    },
  };
}
