import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, it, vi } from 'vitest';

const version = vi.hoisted(() => ({ result: '', calls: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: Object.assign(() => {}, {
    [Symbol.for('nodejs.util.promisify.custom')]: async (...args: unknown[]) => {
      version.calls(...args);
      return { stdout: version.result, stderr: '' };
    },
  }),
}));

import { OPENCODE_HARNESS_CLI_VERSION, prepareOpenCodeHarnessLaunch } from './opencode-launch.js';

const config = {
  model: 'fixture/anthropic/managed-model',
  provider: {
    fixture: {
      npm: '@ai-sdk/openai-compatible',
      options: { baseURL: 'http://127.0.0.1:1/v1', apiKey: '{env:FIXTURE_API_KEY}', setCacheKey: false },
      models: {
        'anthropic/managed-model': { name: 'Prepared model', limit: { context: 8192, output: 512 } },
        'other-model': { name: 'Unselected configured model' },
      },
    },
  },
  plugin: ['ambient-plugin'],
  mcp: { ambient: { command: ['unapproved'] } },
  permissions: [{ action: '*', resource: '*', effect: 'allow' }],
  agents: { other: { system: 'ambient role' } },
};

async function withOpenCodeFixture(work: (fixture: {
  root: string;
  input: Parameters<typeof prepareOpenCodeHarnessLaunch>[0];
}) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opencode-launch-test-'));
  try {
    const home = path.join(root, 'home Ω');
    const cwd = path.join(root, 'private workspace');
    const executable = path.join(root, process.platform === 'win32' ? 'opencode.exe' : 'opencode');
    await Promise.all([fs.mkdir(home), fs.mkdir(cwd), fs.writeFile(executable, '')]);
    version.result = `opencode v${OPENCODE_HARNESS_CLI_VERSION}`;
    version.calls.mockClear();
    await work({ root, input: {
      command: [executable, 'acp'], home, cwd, pluginRoot: root, catalogOnly: false,
      env: {
        ProgramData: path.join(root, 'machine'),
        OPENCODE_CONFIG_DIR: path.join(root, 'user-config'),
        OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
        FIXTURE_API_KEY: 'fixture-{file:not-read}',
        AMBIENT_TOKEN: 'not-inherited',
      },
    } });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

it('projects just the explicit route and Gateway MCP tools into the private native profile', async () => {
  await withOpenCodeFixture(async ({ input }) => {
    const result = await prepareOpenCodeHarnessLaunch(input);
    expect(result).toMatchObject({
      command: input.command,
      modelId: config.model,
      cliVersion: OPENCODE_HARNESS_CLI_VERSION,
      env: {
        USERPROFILE: input.home,
        XDG_DATA_HOME: path.join(input.home, 'data'),
        OPENCODE_CONFIG_PROJECT_DISABLE: '1',
        OPENCODE_DISABLE_MODELS_FETCH: '1',
      },
    });
    expect(Object.hasOwn(result.env, 'AMBIENT_TOKEN')).toBe(false);
    expect(result.env.OPENCODE_CONFIG_CONTENT).not.toContain('{file:');
    const projected = JSON.parse(result.env.OPENCODE_CONFIG_CONTENT);
    expect(projected.provider).toBeUndefined();
    expect(projected.plugin).toBeUndefined();
    expect(projected.mcp).toBeUndefined();
    expect(projected.agents).not.toHaveProperty('other');
    expect(projected.agents.title).toEqual({ disabled: true });
    expect(projected.plugins).toContain('-opencode.tool.skill');
    expect(projected.permissions).toEqual([
      { action: '*', resource: '*', effect: 'deny' },
      { action: 'runtime-tools_*', resource: '*', effect: 'allow' },
    ]);
    expect(projected.providers).toEqual({ fixture: {
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: 'http://127.0.0.1:1/v1', apiKey: 'fixture-{file:not-read}', setCacheKey: false },
      models: { 'anthropic/managed-model': {
        name: 'Prepared model', limit: { context: 8192, output: 512 }, capabilities: { tools: true },
      } },
    } });
    expect(version.calls).toHaveBeenCalledExactlyOnceWith(
      input.command[0], ['--version'], expect.objectContaining({
        cwd: input.cwd,
        env: expect.objectContaining({ OPENCODE_CONFIG_CONTENT: '' }),
      }),
    );
    expect(version.calls.mock.calls[0][2].env).not.toHaveProperty('FIXTURE_API_KEY');
  });
});

it('projects the native JSONC route and applies explicit route settings over the global files', async () => {
  await withOpenCodeFixture(async ({ root, input }) => {
    const directory = input.env.OPENCODE_CONFIG_DIR!;
    const filename = path.join(directory, 'opencode.jsonc');
    const explicit = path.join(root, 'endpoint-override.json');
    const model = 'other-model';
    await fs.mkdir(directory);
    await fs.writeFile(filename, `// Global OpenCode config
      { "model": { "providerID": "fixture", "model": "${model}" },
        "provider": ${JSON.stringify(config.provider)}, }`);
    const env = { ...input.env, OPENCODE_CONFIG_CONTENT: undefined };
    await expect(prepareOpenCodeHarnessLaunch({ ...input, env })).resolves.toMatchObject({
      modelId: `fixture/${model}`,
    });

    await fs.writeFile(path.join(directory, 'opencode.json'), JSON.stringify(config));
    await fs.writeFile(explicit, JSON.stringify({ providers: { fixture: {
      settings: { baseURL: 'http://127.0.0.1:2/v1', apiKey: 'override-key' },
    } } }));
    const launch = await prepareOpenCodeHarnessLaunch({ ...input, env: { ...env, OPENCODE_CONFIG: explicit } });
    expect(launch.modelId).toBe(`fixture/${model}`);
    expect(JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT).providers.fixture).toMatchObject({
      settings: { baseURL: 'http://127.0.0.1:2/v1', apiKey: 'override-key' },
      models: { [model]: { name: 'Unselected configured model' } },
    });
  });
});

it('keeps the Gateway credential outside the provider projection', async () => {
  await withOpenCodeFixture(async ({ input }) => {
    const source = structuredClone(config);
    source.provider.fixture.options.apiKey = '{env:OPENCLAW_GATEWAY_TOKEN}';
    await expect(prepareOpenCodeHarnessLaunch({
      ...input, env: {
        ...input.env,
        OPENCODE_CONFIG_CONTENT: JSON.stringify(source), OPENCLAW_GATEWAY_TOKEN: 'fixture-unrelated-token',
      },
    })).rejects.toThrow('provider-owned environment variable');
    source.provider.fixture.options.apiKey = '{file:unrelated-secret}';
    await expect(prepareOpenCodeHarnessLaunch({ ...input, env: {
      ...input.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(source),
    } })).rejects.toThrow('literal route or a provider-owned environment variable');
    expect(version.calls).not.toHaveBeenCalled();
  });
});

it('binds the selected credential to the endpoint active when it was configured', async () => {
  await withOpenCodeFixture(async ({ root, input }) => {
    const directory = input.env.OPENCODE_CONFIG_DIR!;
    const settings = (options: Record<string, string>) => JSON.stringify({ providers: { fixture: { settings: options } } });
    const override = path.join(directory, 'opencode.jsonc');
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, 'opencode.json'), JSON.stringify(config));
    const env = { ...input.env, OPENCODE_CONFIG_CONTENT: undefined };
    await fs.writeFile(override, settings({ baseURL: 'http://127.0.0.1:1/../v1' }));
    await expect(prepareOpenCodeHarnessLaunch({ ...input, env })).resolves.toMatchObject({ modelId: config.model });

    await fs.writeFile(override, settings({ apiKey: 'rotated-fixture-key' }));
    const rotated = await prepareOpenCodeHarnessLaunch({ ...input, env });
    expect(JSON.parse(rotated.env.OPENCODE_CONFIG_CONTENT).providers.fixture.settings.apiKey).toBe('rotated-fixture-key');

    const laterEndpoint = 'http://127.0.0.1:2/v1';
    await fs.writeFile(override, settings({ baseURL: laterEndpoint }));
    await expect(prepareOpenCodeHarnessLaunch({ ...input, env })).rejects.toThrow('credential for its configured endpoint');
    const explicit = path.join(root, 'credential-override.json');
    await fs.writeFile(explicit, settings({ apiKey: 'new-route-fixture-key' }));
    const updated = await prepareOpenCodeHarnessLaunch({ ...input, env: { ...env, OPENCODE_CONFIG: explicit } });
    expect(JSON.parse(updated.env.OPENCODE_CONFIG_CONTENT).providers.fixture.settings).toMatchObject({
      baseURL: laterEndpoint, apiKey: 'new-route-fixture-key',
    });
  });
});

it('keeps the higher-priority provider denial in the sibling global JSONC file', async () => {
  await withOpenCodeFixture(async ({ input }) => {
    const directory = input.env.OPENCODE_CONFIG_DIR!;
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, 'opencode.jsonc'), `{
      // A global policy outranks inline configuration.
      "policies": [{ "action": "provider.use", "resource": "fixture", "effect": "deny" }],
    }`);
    const env = { ...input.env, OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...config, policies: [{ action: 'provider.use', resource: 'fixture', effect: 'allow' }],
    }) };
    await expect(prepareOpenCodeHarnessLaunch({ ...input, env })).rejects.toThrow('provider is disabled');
    expect(version.calls).not.toHaveBeenCalled();
  });
});

it('respects a provider restriction from the selected user profile', async () => {
  await withOpenCodeFixture(async ({ input }) => {
    const env = { ...input.env, OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...config, enabled_providers: ['fixture'], disabled_providers: ['fixture'],
    }) };
    await expect(prepareOpenCodeHarnessLaunch({ ...input, env })).rejects.toThrow('provider is disabled');
    expect(version.calls).not.toHaveBeenCalled();
  });
});

it.each([
  ['azure-cognitive-services', 'azure'],
  ['google-vertex-anthropic', 'google-vertex'],
])('matches the retired %s name only in legacy provider lists', async (retired, provider) => {
  await withOpenCodeFixture(async ({ input }) => {
    const source = { ...config, model: `${provider}/other-model`, provider: { [provider]: {
      ...config.provider.fixture, options: { ...config.provider.fixture.options, apiKey: 'route-fixture-key' },
    } } };
    const load = (overrides: Record<string, unknown>) => prepareOpenCodeHarnessLaunch({ ...input, env: {
      ...input.env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...source, ...overrides }),
    } });
    await expect(load({ disabled_providers: [retired] })).rejects.toThrow('provider is disabled');
    await expect(load({ model: `${retired}/other-model` })).rejects.toThrow('current provider ID');
    expect(version.calls).not.toHaveBeenCalled();
    await expect(load({ enabled_providers: [retired],
      policies: [{ action: 'provider.use', resource: retired, effect: 'deny' }],
    })).resolves.toMatchObject({ modelId: source.model });
  });
});

it('requires an exact configured model and the attested native executable', async () => {
  await withOpenCodeFixture(async ({ input }) => {
    const selected = await prepareOpenCodeHarnessLaunch({ ...input, modelId: config.model });
    expect(selected.modelId).toBe(config.model);
    expect(Object.keys(JSON.parse(selected.env.OPENCODE_CONFIG_CONTENT).providers.fixture.models))
      .toEqual(['anthropic/managed-model']);
    await expect(prepareOpenCodeHarnessLaunch({ ...input, modelId: 'fixture/other-model' }))
      .rejects.toThrow('match its configured Team default');
    await expect(prepareOpenCodeHarnessLaunch({ ...input, command: [...input.command, '--unapproved'] }))
      .rejects.toThrow('native OpenCode executable');
    version.result = 'opencode v99.0.0';
    await expect(prepareOpenCodeHarnessLaunch(input)).rejects.toThrow(OPENCODE_HARNESS_CLI_VERSION);
  });
});

it.runIf(process.platform === 'win32')('refuses to replace an installed machine configuration', async () => {
  await withOpenCodeFixture(async ({ root, input }) => {
    const systemConfig = path.join(root, 'machine', 'opencode');
    await fs.mkdir(systemConfig, { recursive: true });
    await fs.writeFile(path.join(systemConfig, 'opencode.json'), '{}');
    await expect(prepareOpenCodeHarnessLaunch(input)).rejects.toThrow('cannot isolate this machine configuration');
    expect(version.calls).not.toHaveBeenCalled();
  });
});
