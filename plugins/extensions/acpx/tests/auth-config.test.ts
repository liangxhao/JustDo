import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parse } from 'smol-toml';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('openclaw/plugin-sdk/extension-shared', () => ({ formatPluginConfigIssue: String }));
vi.mock('openclaw/plugin-sdk/state-paths', () => ({ resolveStateDir: () => '/native-state' }));
vi.mock('openclaw/plugin-sdk/string-coerce-runtime', () => ({
  normalizeLowercaseStringOrEmpty: (value: unknown) =>
    typeof value === 'string' ? value.trim().toLowerCase() : '',
  normalizeOptionalLowercaseString: (value: unknown) =>
    typeof value === 'string' ? value.trim().toLowerCase() || undefined : undefined,
  normalizeOptionalString: (value: unknown) =>
    typeof value === 'string' ? value.trim() || undefined : undefined,
  asOptionalObjectRecord: (value: unknown) =>
    value && typeof value === 'object' ? value : undefined,
  asFiniteNumber: (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined,
  isRecord: (value: unknown) =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value),
}));

import { OPENCLAW_CODEX_CONFIG_ARG } from '../src/codex-adapter.js';
import { prepareAcpxCodexAuthConfig } from '../src/codex-auth-bridge.js';
import { resolveAcpxPluginConfig } from '../src/config.js';

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    directories.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true })),
  );
});

it('rejects an unverified Claude native CLI before an ordinary harness adapter can start', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-runtime-version-'));
  directories.push(root);
  const peer = path.join(root, 'peer.mjs');
  await fs.writeFile(peer, 'process.stdout.write("adapter-started");');
  const config = await prepareAcpxCodexAuthConfig({
    pluginConfig: resolveAcpxPluginConfig({
      rawConfig: { cwd: root, claudeExecutable: process.execPath },
      stateDir: root,
    }),
    stateDir: root,
    enabledAgents: new Set(['claude']),
    resolveInstalledClaudeAcpBinPath: async () => peer,
  });
  const [command, ...args] = config.agents.claude;
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      AGENT_RUNTIME_CLAUDE_POLICY_VERSION: '1',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
    },
  });
  expect(result.status).toBe(1);
  expect(result.stdout).not.toContain('adapter-started');
  expect(result.stderr).toContain('verified native CLI');
});

it('uses only the legacy Claude user route when the subprocess has no deployment route', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-legacy-auth-'));
  directories.push(root);
  const home = path.join(root, 'claude config');
  const packageRoot = path.join(root, 'claude-agent-acp');
  const adapter = path.join(packageRoot, 'dist', 'index.js');
  const executable = path.join(root, 'claude.mjs');
  const endpoint = 'http://127.0.0.1:12345/claude';
  await fs.mkdir(home);
  await fs.mkdir(path.dirname(adapter), { recursive: true });
  await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({
    name: '@agentclientprotocol/claude-agent-acp',
    version: '0.85.1',
    type: 'module',
    bin: { 'claude-agent-acp': 'dist/index.js' },
  }));
  await fs.writeFile(executable, 'console.log("2.1.259 (Claude Code)");');
  await fs.writeFile(adapter, String.raw`
    process.stderr.write('adapter diagnostic\n');
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const requests = Buffer.concat(chunks).toString('utf8').trim().split('\n').map(JSON.parse);
    console.log(JSON.stringify({
      endpoint: process.env.ANTHROPIC_BASE_URL ?? null,
      model: process.env.ANTHROPIC_MODEL ?? null,
      sonnet: process.env.ANTHROPIC_DEFAULT_SONNET_MODEL ?? null,
      authenticated: process.env.ANTHROPIC_AUTH_TOKEN === 'fixture-claude-auth',
      ambient: process.env.CLAUDE_CODE_AUTO_MODE_SERVER !== undefined ||
        process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME !== undefined,
      requests,
    }));
  `);
  const settings = { env: {
    ANTHROPIC_BASE_URL: endpoint,
    ANTHROPIC_AUTH_TOKEN: 'fixture-claude-auth',
    ANTHROPIC_MODEL: 'fixture-default-model',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'fixture-sonnet',
    ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'Ignored display name',
    CLAUDE_CODE_AUTO_MODE_SERVER: 'https://ignored.example',
  } };
  const configure = async (env: Record<string, string>) =>
    fs.writeFile(path.join(home, 'settings.json'), JSON.stringify({ env }));
  await configure(settings.env);
  const config = await prepareAcpxCodexAuthConfig({
    pluginConfig: resolveAcpxPluginConfig({
      rawConfig: { cwd: root, claudeExecutable: executable },
      stateDir: root,
    }),
    stateDir: root,
    enabledAgents: new Set(['claude']),
    resolveInstalledClaudeAcpBinPath: async () => adapter,
  });
  const [command, ...args] = config.agents.claude;
  const requests = ['session/new', 'session/load', 'session/resume'].map((method, id) => ({
    jsonrpc: '2.0', id, method, params: {
      cwd: root,
      mcpServers: [{ name: 'explicit', command: 'fixture', args: [], env: [] }],
      _meta: { claudeCode: { options: { model: 'sonnet', settingSources: ['project', 'local'] } } },
    },
  }));
  const launch = (env: NodeJS.ProcessEnv = {}) => spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    input: requests.map(request => JSON.stringify(request)).join('\n') + '\n',
    timeout: 20_000,
    windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      CLAUDE_CONFIG_DIR: home,
      ...env,
    },
  });

  const imported = launch();
  expect(imported.status).toBe(0);
  expect(imported.stderr).toBe('');
  expect(imported.stdout).not.toContain('fixture-claude-auth');
  expect(JSON.parse(imported.stdout)).toEqual({
    endpoint, model: 'fixture-default-model', sonnet: 'fixture-sonnet', authenticated: true, ambient: false,
    requests: requests.map(request => ({
      ...request, params: {
        ...request.params,
        _meta: { claudeCode: { options: { model: 'sonnet', settingSources: [], strictMcpConfig: true } } },
      },
    })),
  });

  const explicitEndpoint = 'https://deployment.example';
  const explicit = launch({ ANTHROPIC_BASE_URL: explicitEndpoint });
  expect(explicit.status).toBe(0);
  expect(JSON.parse(explicit.stdout)).toEqual({
    endpoint: explicitEndpoint, model: null, sonnet: null, authenticated: false, ambient: false, requests,
  });

  await configure({ ...settings.env, ANTHROPIC_API_KEY: 'ambiguous-fixture-key' });
  const ambiguous = launch();
  expect(ambiguous.status).toBe(0);
  expect(JSON.parse(ambiguous.stdout)).toEqual({
    endpoint: null, model: null, sonnet: null, authenticated: false, ambient: false, requests,
  });
});

it('preserves isolated TOML settings and merges generated config without changing argv', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'acpx-auth-config-'));
  directories.push(root);
  const sourceHome = path.join(root, 'source');
  const stateDir = path.join(root, 'state');
  const cwd = path.join(root, '中文 project');
  const peer = path.join(root, 'fixture adapter.mjs');
  await fs.mkdir(sourceHome);
  await fs.mkdir(cwd);
  await fs.writeFile(
    path.join(sourceHome, 'config.toml'),
    [
      'model = "fixture-model"',
      'model_provider = "fixture-provider"',
      'model_reasoning_effort = "high"',
      'large_setting = "' + 'value'.repeat(5_000) + '"',
      '[model_providers.fixture-provider]',
      'name = "Fixture"',
      'base_url = "http://127.0.0.1:1/unused"',
      'env_key_instructions = "' + 'value'.repeat(5_000) + '"',
    ].join('\n'),
  );
  await fs.writeFile(
    peer,
    'console.log(JSON.stringify({ config: JSON.parse(process.env.CODEX_CONFIG), args: process.argv.slice(2) }));',
  );
  vi.stubEnv('CODEX_HOME', sourceHome);
  vi.stubEnv('CODEX_API_KEY', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('CODEX_CONFIG', JSON.stringify({ model: 'before', nested: { inherited: true } }));
  vi.stubEnv('CODEX_PATH', process.execPath);
  const config = await prepareAcpxCodexAuthConfig({
    stateDir,
    enabledAgents: new Set(['codex']),
    pluginConfig: resolveAcpxPluginConfig({ rawConfig: {}, workspaceDir: cwd, stateDir }),
    resolveInstalledCodexAcpBinPath: async () => peer,
  });
  const isolated = parse(
    await fs.readFile(path.join(stateDir, 'acpx/codex-home/config.toml'), 'utf8'),
  );
  expect(isolated).toMatchObject({
    model: 'fixture-model',
    model_provider: 'fixture-provider',
    model_reasoning_effort: 'high',
  });
  expect(isolated.large_setting).toBeUndefined();
  expect(isolated.model_providers).toMatchObject({
    'fixture-provider': { env_key_instructions: 'value'.repeat(5_000) },
  });
  expect(isolated.projects).toEqual(expect.objectContaining({ [cwd]: { trust_level: 'trusted' } }));
  const [executable, ...argv] = config.agents.codex;
  const result = spawnSync(
    executable,
    [
      ...argv,
      OPENCLAW_CODEX_CONFIG_ARG,
      JSON.stringify({ model: 'after', nested: { generated: true } }),
      '',
      '  exact argv  ',
    ],
    { encoding: 'utf8', timeout: 10_000, windowsHide: true },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    config: { model: 'after', nested: { inherited: true, generated: true } },
    args: ['', '  exact argv  '],
  });
});

it.each(['codex', 'claude'] as const)(
  'rejects a missing local %s without launching its adapter',
  async agent => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'acpx-local-agent-'));
    directories.push(root);
    const peer = path.join(root, 'adapter.mjs');
    await fs.writeFile(peer, 'console.log("adapter must not launch");');
    vi.stubEnv('CODEX_HOME', path.join(root, 'source'));
    vi.stubEnv(
      agent === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE',
      path.join(root, 'missing-agent'),
    );
    const config = await prepareAcpxCodexAuthConfig({
      stateDir: root,
      enabledAgents: new Set([agent]),
      pluginConfig: resolveAcpxPluginConfig({ rawConfig: {}, workspaceDir: root, stateDir: root }),
      resolveInstalledCodexAcpBinPath: async () => peer,
      resolveInstalledClaudeAcpBinPath: async () => peer,
    });
    const [command, ...args] = config.agents[agent];
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('not installed or not available on PATH');
  },
);

it.each(['codex', 'claude'] as const)(
  'passes the user-installed %s path to its transport adapter',
  async agent => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'acpx-local-agent-'));
    directories.push(root);
    const peer = path.join(root, 'adapter.mjs');
    const envKey = agent === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE';
    await fs.writeFile(peer, `console.log(process.env[${JSON.stringify(envKey)}]);`);
    vi.stubEnv('CODEX_HOME', path.join(root, 'source'));
    vi.stubEnv(envKey, process.execPath);
    const config = await prepareAcpxCodexAuthConfig({
      stateDir: root,
      enabledAgents: new Set([agent]),
      pluginConfig: resolveAcpxPluginConfig({ rawConfig: {}, workspaceDir: root, stateDir: root }),
      resolveInstalledCodexAcpBinPath: async () => peer,
      resolveInstalledClaudeAcpBinPath: async () => peer,
    });
    const [command, ...args] = config.agents[agent];
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(process.execPath);
  },
);

it.each(['codex', 'claude'] as const)(
  'discovers local %s on PATH without an executable override',
  async agent => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'acpx local CLI-'));
    directories.push(root);
    const peer = path.join(root, 'adapter.mjs');
    const cli = path.join(root, agent + (process.platform === 'win32' ? '.exe' : ''));
    const envKey = agent === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE';
    await fs.writeFile(cli, 'fixture executable', { mode: 0o755 });
    await fs.writeFile(peer, `console.log(process.env[${JSON.stringify(envKey)}]);`);
    vi.stubEnv('PATH', root);
    vi.stubEnv('CODEX_HOME', path.join(root, 'source'));
    vi.stubEnv(envKey, '');
    const config = await prepareAcpxCodexAuthConfig({
      stateDir: root,
      enabledAgents: new Set([agent]),
      pluginConfig: resolveAcpxPluginConfig({ rawConfig: {}, workspaceDir: root, stateDir: root }),
      resolveInstalledCodexAcpBinPath: async () => peer,
      resolveInstalledClaudeAcpBinPath: async () => peer,
    });
    const [command, ...args] = config.agents[agent];
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(cli);
  },
);
