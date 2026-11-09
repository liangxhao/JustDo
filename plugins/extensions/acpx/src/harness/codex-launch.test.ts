import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ version: '', calls: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: Object.assign(() => {}, {
    [Symbol.for('nodejs.util.promisify.custom')]: async (...args: unknown[]) => {
      native.calls(...args);
      return { stdout: native.version, stderr: '' };
    },
  }),
}));

import { prepareCodexHarnessLaunch } from './codex-launch.js';
import { CODEX_HARNESS_CLI_VERSION } from './codex-policy.js';

it('binds prepared routing and auth incarnation while preserving same-source native refreshes', async () => {
  vi.stubEnv('CODEX_CONFIG', undefined);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-launch-probe-'));
  try {
    const pluginRoot = path.join(root, '插件 plugin space');
    const wrapperRoot = path.join(root, 'wrappers');
    const cwd = path.join(root, 'project 中文 space');
    const adapter = path.join(pluginRoot, 'node_modules/@agentclientprotocol/codex-acp');
    await Promise.all([
      fs.mkdir(path.join(adapter, 'dist'), { recursive: true }),
      fs.mkdir(path.join(pluginRoot, 'scripts'), { recursive: true }),
      fs.mkdir(path.join(wrapperRoot, 'codex-home'), { recursive: true }),
      fs.mkdir(cwd),
    ]);
    await fs.writeFile(
      path.join(adapter, 'package.json'),
      JSON.stringify({
        name: '@agentclientprotocol/codex-acp',
        version: '2.1.1',
      }),
    );
    await fs.writeFile(path.join(adapter, 'dist/index.js'), '');
    await fs.writeFile(path.join(pluginRoot, 'scripts/codex-harness-policy.mjs'), '');
    await fs.writeFile(path.join(wrapperRoot, 'codex-home/auth.json'), 'dummy-not-json');
    const executable = path.join(root, 'codex.exe');
    await fs.writeFile(executable, 'dummy-native-executable');
    native.version = CODEX_HARNESS_CLI_VERSION;
    const input = {
      pluginRoot,
      wrapperRoot,
      cwd,
      scopeKey: 'agent:member:session-one/native-one',
      agentProcessEnv: {
        CODEX_PATH: executable,
        AGENT_RUNTIME_MCP_SERVER: 'opaque-bridge-descriptor',
        CODEX_CONFIG: JSON.stringify({
          model_provider: 'company',
          model_providers: {
            company: { name: 'Fixture', base_url: 'http://127.0.0.1:1/v1', wire_api: 'responses' },
          },
          features: { plugins: true },
          mcp_servers: { ambient: { command: 'unapproved' } },
        }),
      },
    };
    const first = await prepareCodexHarnessLaunch(input);
    expect(first.modelId).toBe('gpt-5.4');
    expect(first.cliVersion).toBe(CODEX_HARNESS_CLI_VERSION);
    expect(JSON.parse(first.env.CODEX_CONFIG)).toEqual({
      model: 'gpt-5.4',
      model_provider: 'company',
      model_providers: {
        company: { name: 'Fixture', base_url: 'http://127.0.0.1:1/v1', wire_api: 'responses' },
      },
    });
    expect(first.env).toMatchObject({
      CODEX_HOME: first.home,
      AGENT_RUNTIME_CODEX_HOME: first.home,
      AGENT_RUNTIME_CODEX_POLICY_VERSION: '1',
      AGENT_RUNTIME_CODEX_REQUIRED_CLI_VERSION: CODEX_HARNESS_CLI_VERSION,
      AGENT_RUNTIME_CODEX_EXECUTABLE: executable,
      AGENT_RUNTIME_MCP_SERVER: 'opaque-bridge-descriptor',
    });
    expect(path.dirname(first.home)).toBe(path.join(wrapperRoot, 'agent-runtimes/codex'));
    expect(await fs.readFile(path.join(first.home, 'auth.json'), 'utf8')).toBe('dummy-not-json');
    const launcherSource = await fs.readFile(first.env.CODEX_PATH, 'utf8');
    if (process.platform === 'win32') {
      expect([...launcherSource].every(character => character.charCodeAt(0) < 128)).toBe(true);
      expect(launcherSource).toContain('"%AGENT_RUNTIME_NODE_EXECUTABLE%" "%AGENT_RUNTIME_CODEX_POLICY_SCRIPT%"');
      expect(launcherSource).toContain('DisableDelayedExpansion');
      expect(launcherSource).not.toContain(pluginRoot);
      await fs.writeFile(first.env.AGENT_RUNTIME_CODEX_POLICY_SCRIPT,
        'process.stdout.write(JSON.stringify({args:process.argv.slice(2),script:process.argv[1]}));');
      const launched = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c',
        '"%AGENT_RUNTIME_TEST_LAUNCHER%" app-server'], {
        env: { ...process.env, ...first.env, AGENT_RUNTIME_TEST_LAUNCHER: first.env.CODEX_PATH },
        windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf8', timeout: 5000,
      });
      expect(launched.status).toBe(0);
      expect(JSON.parse(launched.stdout)).toEqual({ args: ['app-server'], script: first.env.AGENT_RUNTIME_CODEX_POLICY_SCRIPT });
    } else expect(launcherSource).toContain('codex-harness-policy.mjs');
    expect(first.env.AGENT_RUNTIME_NODE_EXECUTABLE).toBe(process.execPath);
    expect(first.env.AGENT_RUNTIME_CODEX_POLICY_SCRIPT).toBe(path.join(pluginRoot, 'scripts/codex-harness-policy.mjs'));
    await fs.writeFile(path.join(first.home, 'auth.json'), 'dummy-native-refreshed');
    const second = await prepareCodexHarnessLaunch(input);
    expect(second.home).toBe(first.home);
    const otherMember = await prepareCodexHarnessLaunch({ ...input, scopeKey: 'agent:other:session-two/native-two' });
    expect(otherMember.home).not.toBe(first.home);
    await expect(prepareCodexHarnessLaunch({ ...input, scopeKey: '' })).rejects.toThrow('exact native subject scope');
    expect(await fs.readFile(path.join(second.home, 'auth.json'), 'utf8')).toBe(
      'dummy-native-refreshed',
    );
    await fs.writeFile(path.join(wrapperRoot, 'codex-home/auth.json'), 'dummy-account-changed');
    await prepareCodexHarnessLaunch(input);
    expect(await fs.readFile(path.join(first.home, 'auth.json'), 'utf8')).toBe(
      'dummy-account-changed',
    );
    expect(native.calls.mock.calls.at(-1)?.slice(0, 2)).toEqual([executable, ['--version']]);
    const versionHome = (native.calls.mock.calls.at(-1)?.[2] as { env: { CODEX_HOME: string } }).env.CODEX_HOME;
    expect(versionHome).not.toBe(first.home);
    expect(path.dirname(versionHome)).toBe(path.dirname(first.home));
    expect(await fs.stat(versionHome).then(() => true, () => false)).toBe(false);
    await expect(prepareCodexHarnessLaunch({ ...input, modelId: 'gpt-6.1-sol' })).rejects.toThrow(
      'gpt-5.4',
    );
    await expect(
      prepareCodexHarnessLaunch({
        ...input,
        agentProcessEnv: {
          ...input.agentProcessEnv,
          CODEX_CONFIG: '{}',
        },
      }),
    ).rejects.toThrow('custom model provider');
    vi.stubEnv('CODEX_CONFIG', input.agentProcessEnv.CODEX_CONFIG);
    const fromOwnerEnvironment = await prepareCodexHarnessLaunch({
      ...input,
      agentProcessEnv: { CODEX_PATH: executable },
    });
    expect(JSON.parse(fromOwnerEnvironment.env.CODEX_CONFIG).model_provider).toBe('company');
    vi.stubEnv('CODEX_CONFIG', undefined);
    await fs.writeFile(
      path.join(wrapperRoot, 'codex-home/config.toml'),
      [
        'model_provider = "prepared"',
        'model_reasoning_effort = "high"',
        '[model_providers.prepared]',
        'name = "Prepared fixture"',
        'base_url = "http://127.0.0.1:1/internal"',
        'wire_api = "responses"',
        '[model_providers.prepared.http_headers]',
        '"x-internal-fixture" = "dummy"',
        '[features]',
        'plugins = true',
        '[mcp_servers.ambient]',
        'command = "unapproved"',
      ].join('\n'),
    );
    const fromFile = await prepareCodexHarnessLaunch({
      ...input,
      agentProcessEnv: { CODEX_PATH: executable },
    });
    expect(JSON.parse(fromFile.env.CODEX_CONFIG)).toMatchObject({
      model: 'gpt-5.4',
      model_provider: 'prepared',
      model_reasoning_effort: 'high',
      model_providers: { prepared: { http_headers: { 'x-internal-fixture': 'dummy' } } },
    });
    expect(fromFile.env.CODEX_CONFIG).not.toContain('unapproved');
    await fs.rm(path.join(wrapperRoot, 'codex-home/auth.json'));
    await expect(prepareCodexHarnessLaunch(input)).rejects.toThrow(
      'explicitly configured provider credential',
    );
    const explicit = await prepareCodexHarnessLaunch({
      ...input,
      agentProcessEnv: {
        CODEX_PATH: executable,
        INTERNAL_MODEL_API_KEY: 'dummy-provider-credential',
        CODEX_CONFIG: JSON.stringify({
          model_provider: 'company',
          model_providers: {
            company: {
              name: 'Fixture',
              base_url: 'http://127.0.0.1:1/v1',
              env_key: 'INTERNAL_MODEL_API_KEY',
            },
          },
        }),
      },
    });
    expect(explicit.env.AGENT_RUNTIME_CODEX_AUTH_SOURCE_MODE).toBe('provider-env');
    expect(
      await fs.stat(path.join(first.home, 'auth.json')).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    await fs.writeFile(path.join(wrapperRoot, 'codex-home/auth.json'), 'dummy-account-restored');
    native.version = 'codex-cli unsupported';
    await expect(prepareCodexHarnessLaunch(input)).rejects.toThrow('requires adapter');
  } finally {
    vi.unstubAllEnvs();
    expect(path.dirname(root)).toBe(path.resolve(os.tmpdir()));
    await fs.rm(root, { recursive: true, force: true });
  }
});
