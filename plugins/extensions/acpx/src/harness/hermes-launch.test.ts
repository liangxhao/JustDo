import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, it, vi } from 'vitest';

const inspect = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: Object.assign(() => {}, { [Symbol.for('nodejs.util.promisify.custom')]: inspect }),
}));

import { prepareHermesHarnessLaunch } from './hermes-launch.js';

it('requires an exact configured Hermes route and limits the environment to the scoped launch', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hermes-launch-'));
  try {
    const python = path.join(root, process.platform === 'win32' ? 'python.exe' : 'python');
    await fs.writeFile(python, '');
    const profile = path.join(root, 'source profile');
    const home = path.join(root, 'managed home');
    const modelId = 'custom:gpt-4.1-mini';
    const revision = 'dce1e9b37581dd62e480a9064dc04a709c2940d3';
    const route = 'a'.repeat(64);
    inspect.mockResolvedValue({ stdout: JSON.stringify({ modelId, revision, route }) });
    const input = {
      command: ['hermes', 'acp'],
      home,
      cwd: path.join(root, 'project 中文'),
      pluginRoot: path.join(root, 'plugin'),
      catalogOnly: true,
      env: {
        HERMES_HOME: profile,
        HERMES_PYTHON_EXECUTABLE: python,
        HERMES_ENABLE_PROJECT_PLUGINS: '1',
        ANTHROPIC_AUTH_TOKEN: 'ambient-credential',
        OPENAI_BASE_URL: 'https://explicit-model.local/v1',
        OPENAI_API_KEY: 'explicit-model-key',
        AGENT_RUNTIME_MCP_SERVER: 'managed-tool-bridge',
      },
    };
    const launch = await prepareHermesHarnessLaunch(input);
    const script = path.join(input.pluginRoot, 'scripts/hermes-harness.py');
    expect(inspect).toHaveBeenCalledWith(
      python,
      ['-I', '-B', script, '--inspect'],
      expect.objectContaining({ cwd: input.cwd, env: {
        HOME: home,
        USERPROFILE: home,
        HERMES_HOME: home,
        AGENT_RUNTIME_HERMES_CONFIG_HOME: profile,
        AGENT_RUNTIME_HERMES_WORKSPACE: input.cwd,
        AGENT_RUNTIME_HERMES_CATALOG_ONLY: '1',
        OPENAI_BASE_URL: input.env.OPENAI_BASE_URL,
        OPENAI_API_KEY: 'explicit-model-key',
      } }),
    );
    expect(launch).toEqual({
      modelId,
      cliVersion: revision,
      command: [python, '-I', '-B', script],
      env: {
        HERMES_HOME: home,
        AGENT_RUNTIME_HERMES_CONFIG_HOME: profile,
        AGENT_RUNTIME_HERMES_WORKSPACE: input.cwd,
        AGENT_RUNTIME_HERMES_CATALOG_ONLY: '1',
        AGENT_RUNTIME_HERMES_ROUTE_PIN: route,
        OPENAI_BASE_URL: input.env.OPENAI_BASE_URL,
        OPENAI_API_KEY: 'explicit-model-key',
        AGENT_RUNTIME_MCP_SERVER: 'managed-tool-bridge',
      },
    });
    await expect(prepareHermesHarnessLaunch({ ...input, modelId: 'custom:a-different-model' }))
      .rejects.toThrow('did not match its native policy');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
