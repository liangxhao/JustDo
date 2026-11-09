import { expect, it } from 'vitest';

import {
  assertCodexHarnessCredentialEnvKey,
  assertCodexHarnessMcpStatus,
  assertCodexHarnessVersions,
  CODEX_HARNESS_CLI_VERSION,
  CODEX_HARNESS_CLI_VERSIONS,
  codexHarnessMcpConfig,
  enforceCodexHarnessRequest,
  isCodexHarnessAuxiliaryTitleRequest,
} from './codex-policy.js';

const server = {
  name: 'runtime-tools',
  command: '/node',
  args: ['/stdio-run-tools.mjs'],
  env: [
    { name: 'AGENT_RUNTIME_TOOL_ENDPOINT', value: 'http://127.0.0.1:49152' },
    { name: 'AGENT_RUNTIME_TOOL_GRANT', value: '00000000-0000-4000-8000-000000000001' },
  ],
};
const config = {
  model: 'gpt-5.4',
  mcp_servers: { 'runtime-tools': codexHarnessMcpConfig(server) },
  projects: { '/project': { trust_level: 'trusted' } },
};
const request = (method: string, params: unknown) =>
  enforceCodexHarnessRequest(method, params, server, '/project');

it('requires the reviewed native CLI and ACP adapter together', () => {
  const manifest = { name: '@agentclientprotocol/codex-acp', version: '2.1.1' };
  expect(() => assertCodexHarnessVersions(manifest, CODEX_HARNESS_CLI_VERSION)).not.toThrow();
  for (const version of CODEX_HARNESS_CLI_VERSIONS)
    expect(() => assertCodexHarnessVersions(manifest, version)).not.toThrow();
  expect(() =>
    assertCodexHarnessVersions({ ...manifest, version: '1.12.0' }, CODEX_HARNESS_CLI_VERSION),
  ).toThrow();
  expect(() => assertCodexHarnessVersions(manifest, 'codex-cli future')).toThrow();
  expect(() => assertCodexHarnessVersions(manifest, 'codex-cli 0.166.0-alpha.7')).toThrow();
  expect(() => assertCodexHarnessVersions(manifest, 'codex-cli 0.167.0-alpha.3.3')).toThrow();
  expect(() => assertCodexHarnessVersions(manifest, 'codex-cli 0.167.0-alpha.4.2')).toThrow();
});

it('removes execution environments on creation, resume and every subsequent turn', () => {
  for (const method of ['thread/start', 'thread/resume']) {
    const result = request(method, {
      cwd: '/project',
      config,
      ...(method === 'thread/resume' ? { threadId: 'thread' } : {}),
    });
    if (method === 'thread/start') expect(result.environments).toEqual([]);
    else expect(result.environments).toBeUndefined();
    expect(result.sandbox).toBe('read-only');
    expect(result.config).toMatchObject({
      projects: { '/project': { trust_level: 'untrusted' } },
      agents: { enabled: false },
      features: {
        shell_tool: false,
        js_repl: false,
        multi_agent: false,
        plugins: false,
        apps: false,
        hooks: false,
        code_mode: false,
        skip_host_skill_discovery: true,
      },
      mcp_servers: { 'runtime-tools': { required: true } },
    });
  }
  const result = request('turn/start', {
    model: 'gpt-5.4',
    threadId: 'thread',
    input: [{ type: 'text', text: 'task', text_elements: [] }],
    sandboxPolicy: { type: 'dangerFullAccess' },
    approvalPolicy: 'on-request',
  });
  expect(result.environments).toEqual([]);
  expect(result.sandboxPolicy).toEqual({ type: 'readOnly', networkAccess: false });
  expect(result.approvalPolicy).toBe('never');
});

it('rejects execution RPC and future kwargs instead of forwarding another path', () => {
  for (const method of [
    'turn/steer',
    'review/start',
    'thread/fork',
    'thread/settings/update',
    'thread/compact/start',
    'thread/goal/set',
    'thread/guardianReview',
    'command/exec',
    'config/value/write',
    'modelProvider/list',
    'modelProvider/config/write',
    'account/login/start',
  ]) {
    expect(() => request(method, {})).toThrow();
  }
  expect(() =>
    request('turn/start', { input: [{ type: 'text', text: 'task' }], environments: [{}] }),
  ).toThrow();
  expect(() =>
    request('turn/start', { input: [{ type: 'localImage', path: '/user/file' }] }),
  ).toThrow();
  expect(() => request('turn/start', { model: 'gpt-5.4', input: [{ type: 'audio', fileId: 'file' }] })).toThrow();
  expect(() =>
    request('turn/start', { input: [{ type: 'text', text: 'task' }], futureExecution: {} }),
  ).toThrow();
});

it('requires exactly the admitted MCP process/grant and rejects inherited executors', () => {
  for (const badConfig of [
    { ...config, notify: ['shell'] },
    { ...config, model: 'gpt-6.1-sol' },
    { ...config, mcp_servers: { ...config.mcp_servers, extra: { command: '/tool' } } },
    { ...config, features: { plugins: true } },
    { ...config, features: { unknown_future_tool: false } },
    { ...config, model_providers: { internal: { name: 'internal', api_key_cmd: ['shell'] } } },
    { ...config, projects: { '/other': { trust_level: 'trusted' } } },
    {
      ...config,
      mcp_servers: { 'runtime-tools': { ...config.mcp_servers['runtime-tools'], env: {} } },
    },
  ]) {
    expect(() => request('thread/start', { config: badConfig })).toThrow();
  }
  expect(config.projects['/project'].trust_level).toBe('trusted');
});

it('requires the verified direct-tool model on every turn, including the first restored turn', () => {
  for (const model of [undefined, 'gpt-6.1-sol', 'provider/gpt-5.4', 'future-model']) {
    expect(() =>
      request('turn/start', { threadId: 'thread', model, input: [{ type: 'text', text: 'task' }] }),
    ).toThrow();
  }
  expect(
    request('turn/start', {
      threadId: 'thread',
      model: 'gpt-5.4',
      input: [{ type: 'text', text: 'task' }],
    }).environments,
  ).toEqual([]);
});

it('allows only a connected, resource-free, thread-scoped managed MCP inventory', () => {
  const status = {
    name: 'runtime-tools',
    runtimeStatus: 'connected',
    pluginId: null,
    toolsError: null,
    resources: [],
    resourceTemplates: [],
    tools: {},
  };
  expect(() => assertCodexHarnessMcpStatus({ data: [status], nextCursor: null })).not.toThrow();
  for (const data of [
    [],
    [status, status],
    [{ ...status, name: 'ambient' }],
    [{ ...status, runtimeStatus: 'starting' }],
    [{ ...status, resources: [{ uri: 'file:///user' }] }],
    [{ ...status, pluginId: 'plugin' }],
  ]) {
    expect(() => assertCodexHarnessMcpStatus({ data })).toThrow();
  }
});

it('enables the exact adapter initialize capabilities and prevents credential refresh', () => {
  expect(
    request('initialize', {
      clientInfo: { name: 'adapter', version: '2.1.1' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    }),
  ).toMatchObject({
    capabilities: { experimentalApi: true, requestAttestation: false },
  });
  expect(request('account/read', { refreshToken: true })).toEqual({ refreshToken: false });
});

it('recognizes only the exact optional title create for denial without running it', () => {
  expect(
    isCodexHarnessAuxiliaryTitleRequest(
      'thread/start',
      { cwd: '/project', ephemeral: true },
      '/project',
    ),
  ).toBe(true);
  for (const params of [
    { cwd: '/other', ephemeral: true },
    { cwd: '/project', ephemeral: false },
    { cwd: '/project', ephemeral: true, config: {} },
    {},
  ]) {
    expect(isCodexHarnessAuxiliaryTitleRequest('thread/start', params, '/project')).toBe(false);
  }
  expect(
    isCodexHarnessAuxiliaryTitleRequest(
      'turn/start',
      { cwd: '/project', ephemeral: true },
      '/project',
    ),
  ).toBe(false);
});

it('does not let provider credential aliases expose the run grant or internal process controls', () => {
  expect(() => assertCodexHarnessCredentialEnvKey('INTERNAL_MODEL_API_KEY')).not.toThrow();
  expect(() => assertCodexHarnessCredentialEnvKey('CODEX_API_KEY')).not.toThrow();
  for (const name of [
    'AGENT_RUNTIME_MCP_SERVER',
    'agent_runtime_tool_grant',
    'OPENCLAW_GATEWAY_TOKEN',
    'NODE_OPTIONS',
    'CODEX_CONFIG',
    'MODEL_PROVIDER',
    'DEFAULT_AUTH_REQUEST',
    'JUSTDO_API_KEY',
    'bad.name',
  ]) {
    expect(() => assertCodexHarnessCredentialEnvKey(name)).toThrow();
  }
});
