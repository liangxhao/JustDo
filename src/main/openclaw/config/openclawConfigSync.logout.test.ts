import { createHash } from 'node:crypto';

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { appNativePolicies } from '../../../../tests/plugins/host/nativePolicies';
import {
  AgentRuntimeCodeMode,
  AgentRuntimeThinkingLevel,
  createDefaultAgentRuntimeSettings,
} from '../../../shared/agents/agentRuntimeSettings';
import type { Agent } from '../../../shared/agents/agents';
import { runtimeAgentId } from '../../../shared/agents/runtimeAgents';
import { BrowserMode, type BrowserMode as BrowserModeValue } from '../../../shared/browser/browser';
import { createDefaultExternalAgentSettings } from '../../../shared/integrations/externalAgents';
import { BuiltinModelSyncReason } from '../../../shared/providers/builtinModels';
import { type ConfiguredProviderModel, OMIT_MODEL_THINKING } from '../../../shared/providers/modelDiscovery';
import { type NativeMcpDataBinding,nativeMcpDataDirectory, prepareNativeMcpData } from '../../plugins/data/nativeMcpData';
import { EXTENSION_SECRET_PROVIDER } from '../../plugins/extensions/extensionSecretFile';
import { inspectBundledOpenClawExtensions, inspectLocalOpenClawExtensions } from '../../plugins/extensions/openclawLocalExtensions';
import type { McpServerRecord } from '../../plugins/mcp';
import {
  BUILTIN_TOKEN_MIN_REMAINING_SECONDS,
  clearActiveBuiltinModelCredential,
  getActiveBuiltinModelCredential,
  inspectBuiltinModelCredential,
  setActiveBuiltinModelCredential,
} from '../../providers/builtinModelCredential';
import { setStoreGetter } from '../../providers/providerApiConfig';
import * as credentialRuntime from '../runtime/launch/electronNodeRuntime';
import { type OpenClawConfigSyncResult } from './configVerification';
import { buildBuiltinModelSecretRef } from './models/builtinSecretProjection';
import * as providerSecretFile from './models/providerSecretFile';
import { OpenClawConfigSync } from './openclawConfigSync';
import { listAvailableOpenClawExtensionIds } from './plugins/extensionInventory';
import { listManagedOpenClawPluginIds } from './plugins/pluginProjection';
import { OPENCLAW_MANAGED_TOOL_DENY } from './policies/executionPolicyProjection';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd(),
  },
}));
vi.mock('../runtime/launch/electronNodeRuntime', () => ({
  getBuiltinCredentialNodeRuntimeSource: () => ({
    executable: process.execPath, sha256: createHash('sha256').update(fs.readFileSync(process.execPath)).digest('hex'),
  }),
}));

// Config projection tests must not depend on the developer runtime being installed or
// replaced concurrently. Inventory discovery has its own filesystem tests.
const optionalInventory = vi.hoisted(() => ({
  browserAvailable: true,
  browserControlAvailable: true,
  computerAvailable: false,
  memoryAvailable: false,
}));
vi.mock('../../plugins/extensions/openclawLocalExtensions', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../plugins/extensions/openclawLocalExtensions')>();
  // Source plugins remain fixed in this file; fixture installation paths stay real.
  const localInventory = actual.inspectLocalOpenClawExtensions();
  const localIds = () => localInventory.ids.filter(id =>
    id !== 'browser-control' || optionalInventory.browserControlAvailable,
  );
  const bundledIds = [
    'workboard',
    'skill-workshop',
    'memory-core',
    'code-mode-quickjs',
    'openai',
    'mxc',
    'document-extract',
    'optional-editor',
    'web-readability',
    'tts-local-cli',
  ];
  const inventory = () => [
    ...bundledIds,
    ...(optionalInventory.browserAvailable ? ['browser'] : []),
    ...(optionalInventory.browserControlAvailable ? ['browser-control'] : []),
    ...(optionalInventory.computerAvailable ? ['cua-computer'] : []),
    ...(optionalInventory.memoryAvailable ? ['knowledge', 'memory-wiki'] : []),
  ];
  return {
    ...actual,
    listBundledOpenClawExtensionIds: () => inventory(),
    inspectBundledOpenClawExtensions: vi.fn(() => ({ complete: true, ids: inventory() })),
    listLocalOpenClawExtensionIds: localIds,
    inspectLocalOpenClawExtensions: vi.fn(() => ({ ...localInventory, ids: localIds() })),
    hasBundledOpenClawExtension: (id: string) =>
      inventory().includes(id) || localIds().includes(id),
  };
});

// Exercise credential publication and its failure handling without launching
// Windows ACL utilities repeatedly in every configuration lifecycle scenario.
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFileSync: (file: string, ...args: unknown[]) => {
      if (path.basename(file).toLowerCase() === 'whoami.exe') return '"test-user","S-1-5-21-1000"';
      if (path.basename(file).toLowerCase() === 'icacls.exe') return '';
      return Reflect.apply(actual.execFileSync, actual, [file, ...args]);
    },
  };
});

const temporaryDirectories: string[] = [];

const createConfigurationFixture = (
  configured: boolean,
  executionMode: 'local' | 'auto' | 'sandbox' = 'local',
  existing?: Record<string, unknown>,
  bindings: NativeMcpDataBinding[] = [],
  agents: Agent[] = [],
  externalSettings = createDefaultExternalAgentSettings(),
  getEmbeddingModelCategory?: () => unknown,
  mcpServers: McpServerRecord[] = [],
) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-config-contract-'));
  temporaryDirectories.push(stateDir);
  const configPath = path.join(stateDir, 'openclaw.json');
  if (existing) fs.writeFileSync(configPath, JSON.stringify(existing));
  const appConfig = {
    model: { defaultModel: 'internal-model', defaultModelProvider: 'internal' },
    providers: { internal: {
      enabled: true,
      apiKey: 'fixture-key',
      baseUrl: 'http://models.example.test/v1',
      apiFormat: 'openai',
      models: [{ id: 'internal-model' }],
    } },
  };
  setStoreGetter(() => ({ get: () => configured ? appConfig : {} }) as never);
  const getRuntimeRoot = vi.fn<() => string | null>(() => null);
  const sync = new OpenClawConfigSync({
    getAppPluginDefaults: externalIds => Object.fromEntries(
      Object.entries({
        ...appNativePolicies,
        ...(optionalInventory.memoryAvailable ? {
          knowledge: { defaultEnabled: true, userToggleable: true },
          'memory-wiki': { defaultEnabled: true, userToggleable: true },
        } : {}),
      }).filter(([id]) =>
        !['optional-editor', 'knowledge', 'memory-wiki'].includes(id) ||
        (externalIds !== null && !externalIds.includes(id)),
      ),
    ),
    getAppPluginPolicy: () => ({
      sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'],
    }),
    engineManager: {
      getConfigPath: () => configPath,
      getStateDir: () => stateDir,
      getDesiredVersion: () => '2026.10.6',
      getRuntimeRoot,
    },
    getCoworkConfig: () => ({
      workingDirectory: path.join(stateDir, 'workspace'), executionMode, agentEngine: 'openclaw',
    }),
    getBrowserMode: () => BrowserMode.User,
    getAgents: () => agents,
    getExternalAgentSettings: () => externalSettings,
    getEmbeddingModelCategory,
    getMcpServers: () => mcpServers,
    getNativeMcpData: () => ({ bindings }),
  } as never);
  return { appConfig, configPath, stateDir, sync, getRuntimeRoot, read: () => JSON.parse(fs.readFileSync(configPath, 'utf8')) };
};

test('startup replaces the installed main rules once per application version', () => {
  const { stateDir, sync, getRuntimeRoot } = createConfigurationFixture(false);
  const role = path.join(stateDir, 'agent-workspaces', 'main');
  const runtime = path.join(stateDir, 'runtime');
  const templates = path.join(runtime, 'docs', 'reference', 'templates');
  const target = path.join(role, 'AGENTS.md');
  const replacement = fs.readFileSync(
    path.resolve('resources/openclaw/docs/reference/templates/AGENTS.md'), 'utf8',
  );
  fs.mkdirSync(role, { recursive: true });
  fs.mkdirSync(templates, { recursive: true });
  fs.writeFileSync(path.join(role, '.justdo-main-role-seeded'), '');
  fs.writeFileSync(target, 'Customized rules from the previous version');
  fs.writeFileSync(path.join(role, 'SOUL.md'), 'Personal style');
  fs.writeFileSync(path.join(templates, 'AGENTS.md'), replacement);
  fs.writeFileSync(path.join(templates, 'SOUL.md'), 'Bundled style');
  getRuntimeRoot.mockReturnValue(runtime);

  expect(sync.sync('startup').ok).toBe(true);

  expect(fs.readFileSync(target, 'utf8')).toBe(replacement);
  expect(fs.readFileSync(path.join(role, 'SOUL.md'), 'utf8')).toBe('Personal style');

  fs.writeFileSync(target, 'Rules edited after the update');
  expect(sync.sync('startup').ok).toBe(true);
  expect(fs.readFileSync(target, 'utf8')).toBe('Rules edited after the update');
});

test.each([true, false])('keeps runtime role identities consistent across configured=%s startup, auth and target withdrawal', configured => {
  const settings = createDefaultExternalAgentSettings();
  settings.agents.codex.enabled = true;
  const f = createConfigurationFixture(configured, 'local', undefined, [], [], settings);
  const id = runtimeAgentId('codex');
  const workspace = path.join(f.stateDir, 'workspace');
  const codex = { workspace, runtime: { type: 'acp', acp: { agent: 'codex', backend: 'acpx', cwd: workspace } } };
  const claude = { identity: { name: 'Research' }, workspace };
  fs.writeFileSync(f.configPath, JSON.stringify({ agents: { entries: { codex, claude } } }));
  for (const reason of ['startup', BuiltinModelSyncReason.AuthLogin, BuiltinModelSyncReason.AuthLogout]) {
    expect(f.sync.sync(reason).ok).toBe(true);
    const config = f.read();
    expect(config.agents.entries[id]).toEqual({ identity: { name: 'Codex' },
      workspace: path.join(f.stateDir, 'agent-workspaces', id) });
    expect(config.agents.defaults.skipBootstrap).toBe(true);
    expect(config.agents.entries).not.toHaveProperty('codex');
    expect(config.agents.entries.claude).toEqual(claude);
    expect(config.acp.allowedAgents).toContain('codex');
  }
  const historyFile = path.join(f.stateDir, 'history-metadata-preserved');
  fs.writeFileSync(historyFile, 'native ownership stays outside config');
  settings.agents.codex.enabled = false;
  expect(f.sync.sync('external-agent-settings').ok).toBe(true);
  expect(f.read().agents.entries).not.toHaveProperty(id);
  expect(fs.readFileSync(historyFile, 'utf8')).toBe('native ownership stays outside config');
});

test.each([
  { configured: true, inventoryComplete: true },
  { configured: false, inventoryComplete: true },
  { configured: true, inventoryComplete: false },
  { configured: false, inventoryComplete: false },
])(
  'keeps bundled defaults out of a configured plugin shadow (model=$configured, inventory complete=$inventoryComplete)',
  ({ configured, inventoryComplete }) => {
    const f = createConfigurationFixture(configured);
    const externalPackage = path.join(f.stateDir, 'configured', 'editor-replacement');
    fs.mkdirSync(externalPackage, { recursive: true });
    fs.writeFileSync(
      path.join(externalPackage, 'openclaw.plugin.json'),
      JSON.stringify({ id: 'optional-editor' }),
    );
    expect(f.sync.sync('startup').ok).toBe(true);
    const existing = f.read();
    delete existing.plugins.entries['optional-editor'];
    existing.plugins.allow = existing.plugins.allow.filter((id: string) => id !== 'optional-editor');
    existing.plugins.load = { paths: [externalPackage] };
    fs.writeFileSync(f.configPath, JSON.stringify(existing));

    const context = inventoryComplete
      ? undefined
      : { workspaceInventory: { workspace: new Map(), configured: new Map() } };
    expect(f.sync.sync('startup', undefined, undefined, context).ok).toBe(true);
    const config = f.read();
    expect(config.plugins.load.paths).toEqual([externalPackage]);
    expect(config.plugins.entries['optional-editor']).toBeUndefined();
    expect(config.plugins.allow).not.toContain('optional-editor');

    config.plugins.entries['optional-editor'] = { enabled: false };
    fs.writeFileSync(f.configPath, JSON.stringify(config));
    expect(f.sync.sync('startup', undefined, undefined, context).ok).toBe(true);
    expect(f.read().plugins.entries['optional-editor']).toEqual({ enabled: false });
  },
);

test.each([true, false])('applies the memory defaults on configured=%s startup and retains later choices', configured => {
  optionalInventory.memoryAvailable = true;
  const f = createConfigurationFixture(configured);
  expect(f.sync.sync('startup').ok).toBe(true);
  const config = f.read();
  expect(config.plugins).toMatchObject({
    slots: { memory: 'knowledge' },
    entries: { knowledge: { enabled: true }, 'memory-wiki': { enabled: true } },
    allow: expect.arrayContaining(['knowledge', 'memory-wiki']),
  });

  // Persist the native results of selecting Memory Core and turning off Wiki.
  delete config.plugins.slots.memory;
  config.plugins.entries['memory-wiki'].enabled = false;
  fs.writeFileSync(f.configPath, JSON.stringify(config));
  expect(f.sync.sync('startup').ok).toBe(true);
  const updated = f.read();
  expect(updated.plugins.slots?.memory).toBeUndefined();
  expect(updated.plugins.entries['memory-wiki'].enabled).toBe(false);
});

test.each(['none', 'memory-core'])('preserves an explicit %s slot in a minimal existing config', memory => {
  optionalInventory.memoryAvailable = true;
  const f = createConfigurationFixture(false, 'local', { plugins: { slots: { memory } } });
  expect(f.sync.sync('startup').ok).toBe(true);
  expect(f.read().plugins.slots.memory).toBe(memory);
});

test.each([true, false])('projects SDK data consistently through configured=%s startup, auth and withdrawal', async configured => {
  const bindings: NativeMcpDataBinding[] = [{ pluginId: 'data-fixture',
    servers: { data: { command: 'node', args: ['synthetic.cjs'], env: { PLUGIN_DATA: '${PLUGIN_DATA}' } } } }];
  const f = createConfigurationFixture(configured, 'local', {
    plugins: { allow: ['data-fixture'], entries: { 'data-fixture': { enabled: true } } },
  }, bindings);
  const extension = path.join(f.stateDir, 'extensions', 'data-fixture');
  fs.mkdirSync(extension, { recursive: true });
  fs.writeFileSync(path.join(extension, 'openclaw.plugin.json'), JSON.stringify({ id: 'data-fixture' }));
  await prepareNativeMcpData(f.stateDir, ['data-fixture']);
  const directory = nativeMcpDataDirectory(f.stateDir, 'data-fixture');
  for (const reason of ['startup', BuiltinModelSyncReason.AuthLogin, BuiltinModelSyncReason.AuthLogout]) {
    expect(f.sync.sync(reason).ok).toBe(true);
    const value = f.read();
    expect(value.plugins.entries['data-fixture'].config.dataDirectory).toBe(directory);
    expect(value.mcp.servers.data.env.PLUGIN_DATA).toBe(directory);
  }
  bindings.length = 0;
  expect(f.sync.sync('extension-disable').ok).toBe(true);
  expect(f.read().mcp.servers.data).toBeUndefined();
  expect(f.read().plugins.entries['data-fixture'].config.dataDirectory).toBeUndefined();
});

describe('native configuration execution policy contracts', () => {
  test.each(
    [true, false].flatMap(configured =>
      (['local', 'auto', 'sandbox'] as const).map(executionMode => ({ configured, executionMode })),
    ),
  )('keeps source ownership for configured=$configured and execution=$executionMode', ({ configured, executionMode }) => {
    const fixture = createConfigurationFixture(configured, executionMode);
    const expectedHost = executionMode === 'sandbox' ? 'sandbox' : 'gateway';
    const expectedSandboxTools = {
      tools: { alsoAllow: [
        'task_assistants', 'assistants_create', 'team_discussion', 'decision_evaluate',
        ...(executionMode === 'sandbox' ? [] : ['bundle-mcp']),
      ] },
    };
    const assertFallback = (config: ReturnType<typeof fixture.read>) => {
      expect(config.tools.fs.workspaceOnly).toBe(true);
      expect(config.tools.exec).toMatchObject({ host: expectedHost, mode: 'ask', notifyOnExit: false });
      expect(config.tools.sandbox).toEqual(expectedSandboxTools);
    };

    expect(fixture.sync.sync('startup').ok).toBe(true);
    assertFallback(fixture.read());
    const existing = fixture.read();
    existing.tools.fs = { workspaceOnly: false, fixtureOption: 'native-fs' };
    existing.tools.exec = { host: 'node', mode: 'full', timeoutSec: 37 };
    existing.tools.sandbox = { tools: { deny: ['exec'] } };
    fs.writeFileSync(fixture.configPath, JSON.stringify(existing));

    expect(fixture.sync.sync('agent-runtime-settings-change').ok).toBe(true);
    const updated = fixture.read();
    assertFallback(updated);
    expect(updated.tools.fs.fixtureOption).toBe(configured ? undefined : 'native-fs');
    expect(updated.tools.exec.timeoutSec).toBe(configured ? undefined : 37);

    const malformed = fixture.read();
    malformed.tools.fs = ['invalid'];
    malformed.tools.exec = 'invalid';
    fs.writeFileSync(fixture.configPath, JSON.stringify(malformed));
    expect(fixture.sync.sync('agent-runtime-settings-change').ok).toBe(true);
    const normalized = fixture.read();
    assertFallback(normalized);
    expect(normalized.tools.fs).toEqual({ workspaceOnly: true });
    expect(normalized.tools.exec).toEqual({ host: expectedHost, mode: 'ask', notifyOnExit: false });

    const authExisting = fixture.read();
    authExisting.tools.fs.workspaceOnly = false;
    authExisting.tools.fs.fixtureOption = 'auth-fs';
    authExisting.tools.exec.host = 'node';
    authExisting.tools.exec.mode = 'full';
    authExisting.tools.exec.timeoutSec = 41;
    authExisting.tools.sandbox = { tools: { deny: ['write'] } };
    fs.writeFileSync(fixture.configPath, JSON.stringify(authExisting));
    expect(fixture.sync.sync(BuiltinModelSyncReason.AuthLogout).ok).toBe(true);
    const authenticated = fixture.read();
    expect(authenticated.tools.fs).toEqual(authExisting.tools.fs);
    expect(authenticated.tools.exec).toEqual(authExisting.tools.exec);
    expect(authenticated.tools.sandbox).toEqual(authExisting.tools.sandbox);
  }, 20_000);
});

describe('native configuration publication contracts', () => {
  const paths = [
    { name: 'full', configured: true, existing: true, reason: 'settings' },
    { name: 'fresh minimal', configured: false, existing: false, reason: 'startup' },
    { name: 'auth logout', configured: false, existing: true, reason: BuiltinModelSyncReason.AuthLogout },
    { name: 'preserved minimal', configured: false, existing: true, reason: 'settings' },
  ];

  test.each(paths)('$name restricts before writing and skips an unchanged publication', contract => {
    const fixture = createConfigurationFixture(contract.configured, 'local',
      contract.existing ? {
        gateway: { mode: 'local', bind: 'loopback' },
        transcripts: { enabled: false },
        ...(contract.reason === BuiltinModelSyncReason.AuthLogout && {
          models: { providers: { builtin_models: { models: [{ id: 'builtin-chat' }] } } },
        }),
      } : undefined);
    const events: string[] = [];
    const write = fs.writeFileSync;
    const rename = fs.renameSync;
    const restrict = providerSecretFile.restrictCredentialFile;
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, content, options) => {
      if (String(file).startsWith(`${fixture.configPath}.tmp-`)) {
        events.push(content === '' ? 'create' : 'write');
      }
      write(file, content, options);
    });
    vi.spyOn(providerSecretFile, 'restrictCredentialFile').mockImplementation(file => {
      if (file.startsWith(`${fixture.configPath}.tmp-`)) {
        expect(fs.readFileSync(file, 'utf8')).toBe('');
        events.push('restrict');
      }
      restrict(file);
    });
    vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (String(target) === fixture.configPath) events.push('rename');
      rename(source, target);
    });

    expect(fixture.sync.sync(contract.reason)).toMatchObject({ ok: true, configChanged: true });
    expect(events).toEqual(['create', 'restrict', 'write', 'rename']);
    const published = fs.readFileSync(fixture.configPath, 'utf8');
    expect(published.endsWith('\n')).toBe(true);
    expect(fixture.read().transcripts).toEqual({ enabled: false });
    expect(fixture.read().gateway.bind).toBe('loopback');
    // A formatter may change whitespace without changing the minimal projection.
    const existing = contract.existing ? published : JSON.stringify(fixture.read());
    if (!contract.existing) fs.writeFileSync(fixture.configPath, existing);
    events.length = 0;

    expect(fixture.sync.sync(contract.reason)).toMatchObject({ ok: true, configChanged: false });
    expect(events).toEqual([]);
    expect(fs.readFileSync(fixture.configPath, 'utf8')).toBe(existing);
  }, 20_000);

  test.each([true, false])('scans each plugin inventory once per projection (model configured: %s)', configured => {
    const fixture = createConfigurationFixture(configured, 'local', {
      gateway: { mode: 'local', bind: 'loopback' },
    });
    vi.mocked(inspectBundledOpenClawExtensions).mockClear();
    vi.mocked(inspectLocalOpenClawExtensions).mockClear();

    expect(fixture.sync.sync('settings').ok).toBe(true);
    expect(inspectBundledOpenClawExtensions).toHaveBeenCalledTimes(1);
    expect(inspectLocalOpenClawExtensions).toHaveBeenCalledTimes(1);

    expect(fixture.sync.sync('settings').ok).toBe(true);
    expect(inspectBundledOpenClawExtensions).toHaveBeenCalledTimes(2);
    expect(inspectLocalOpenClawExtensions).toHaveBeenCalledTimes(2);
  });

  test.each(paths.flatMap(contract =>
    (['permission', 'rename', 'readback'] as const).map(failure => ({ ...contract, failure })),
  ))('$name reports $failure failure without claiming a successful publication', contract => {
    const fixture = createConfigurationFixture(contract.configured, 'local',
      contract.existing ? {
        gateway: { mode: 'local', bind: 'loopback' },
        transcripts: { enabled: false },
        ...(contract.reason === BuiltinModelSyncReason.AuthLogout && {
          models: { providers: { builtin_models: { models: [{ id: 'builtin-chat' }] } } },
        }),
      } : undefined);
    const original = contract.existing ? fs.readFileSync(fixture.configPath, 'utf8') : undefined;
    const rename = fs.renameSync;
    const restrict = providerSecretFile.restrictCredentialFile;
    const failureMessage = `Synthetic configuration ${contract.failure} failure`;
    vi.spyOn(providerSecretFile, 'restrictCredentialFile').mockImplementation(file => {
      if (contract.failure === 'permission' && file.startsWith(`${fixture.configPath}.tmp-`)) {
        throw new Error(failureMessage);
      }
      restrict(file);
    });
    vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (String(target) === fixture.configPath && contract.failure === 'rename') {
        throw new Error(failureMessage);
      }
      rename(source, target);
      if (String(target) === fixture.configPath && contract.failure === 'readback') {
        fs.writeFileSync(fixture.configPath, '{}');
      }
    });

    expect(fixture.sync.sync(contract.reason)).toMatchObject({
      ok: false, changed: false, configChanged: false,
      error: contract.failure === 'readback' ? expect.stringContaining('verification failed') : failureMessage,
    });
    if (contract.failure !== 'readback') {
      expect(fs.existsSync(fixture.configPath)).toBe(contract.existing);
      if (original !== undefined) expect(fs.readFileSync(fixture.configPath, 'utf8')).toBe(original);
    }
  }, 20_000);
});

test('keeps Gateway listener configuration stable when the first custom model is added and restored', () => {
  const fixture = createConfigurationFixture(false, 'local', {
    gateway: {
      mode: 'local',
      controlUi: { basePath: '/console', allowedOrigins: ['http://console.test'] },
    },
  });
  const modelConfig = {
    model: { defaultModel: 'internal-model', defaultModelProvider: 'internal' },
    providers: {
      internal: {
        enabled: true,
        apiKey: 'fixture-key',
        baseUrl: 'http://models.example.test/v1',
        apiFormat: 'openai',
        models: [{ id: 'internal-model' }],
      },
    },
  };
  let configured = false;
  setStoreGetter(() => ({ get: () => configured ? modelConfig : {} }) as never);

  expect(fixture.sync.sync('startup').ok).toBe(true);
  const initialGateway = fixture.read().gateway;
  expect(initialGateway).toMatchObject({
    mode: 'local',
    bind: 'loopback',
    controlUi: { basePath: '/console', allowedOrigins: ['http://console.test'] },
  });
  const launchEnvironment = fixture.sync.collectGatewayLaunchEnvVars();

  configured = true;
  expect(fixture.sync.sync('app-config-change')).toMatchObject({
    ok: true, configChanged: true, secretsChanged: true,
  });
  expect(fixture.read().models.providers.internal.models).toEqual([
    expect.objectContaining({ id: 'internal-model' }),
  ]);
  expect(fixture.read().models.providers.internal.request).toEqual({ allowPrivateNetwork: true });
  expect(fixture.read().gateway).toEqual(initialGateway);
  expect(fixture.sync.collectGatewayLaunchEnvVars()).toEqual(launchEnvironment);

  configured = false;
  const customProviders = fixture.read().models.providers;
  expect(fixture.sync.sync(BuiltinModelSyncReason.AuthLogout).ok).toBe(true);
  expect(fixture.read().models.providers).toEqual(customProviders);
  expect(fixture.read().gateway).toEqual(initialGateway);

  configured = true;
  expect(fixture.sync.sync('app-config-change').ok).toBe(true);
  expect(fixture.read().gateway).toEqual(initialGateway);
  expect(fixture.sync.sync('app-config-change')).toMatchObject({ ok: true, configChanged: false });
});

describe('language model catalog publication', () => {
  const addedModel = { id: 'deployment/model-b', name: 'Second Model', supportsImage: true };
  const additions = [{ providerKey: 'internal', modelIds: [addedModel.id] }];

  const prepareAddition = (options?: Partial<ConfiguredProviderModel>) => {
    const fixture = createConfigurationFixture(true);
    expect(fixture.sync.sync('startup')).toMatchObject({ ok: true });
    const existing = fixture.appConfig.providers.internal;
    const next = {
      ...fixture.appConfig,
      providers: { internal: { ...existing, models: [...existing.models, { ...addedModel, ...options }] } },
    };
    setStoreGetter(() => ({ get: () => next }) as never);
    return fixture;
  };

  test('appends the projected model while preserving all other config and credentials', () => {
    const fixture = prepareAddition();
    const source = fs.readFileSync(fixture.configPath, 'utf8');
    const before = fixture.read();
    const beforeProvider = before.models.providers.internal;
    const secretsPath = path.join(fixture.stateDir, 'model-provider-secrets.json');
    const credentials = fs.readFileSync(secretsPath, 'utf8');

    const result = fixture.sync.syncModelCatalogAdditions(additions, source);

    expect(result).toMatchObject({ ok: true, configChanged: true });
    expect(result?.publication?.isCurrent()).toBe(true);
    expect(fixture.read()).toEqual({
      ...before,
      models: {
        ...before.models,
        providers: {
          ...before.models.providers,
          internal: {
            ...beforeProvider,
            models: [
              ...beforeProvider.models,
              expect.objectContaining({
                id: addedModel.id,
                name: addedModel.name,
                input: ['text', 'image'],
                compat: { supportsUsageInStreaming: true, supportsReasoningEffort: false },
              }),
            ],
          },
        },
      },
    });
    expect(fs.readFileSync(secretsPath, 'utf8')).toBe(credentials);
  });

  test('updates request options for the exact managed model without creating a model allowlist', () => {
    const fixture = createConfigurationFixture(true);
    const provider = fixture.appConfig.providers.internal;
    const selectedModel = { id: 'lab/production', name: 'Lab Chat' };
    const firstBody = { temperature: 0.2 };
    let hasRequestOptions = true;
    setStoreGetter(() => ({ get: () => ({
      model: { ...fixture.appConfig.model, defaultModel: selectedModel.id },
      providers: { internal: { ...provider, models: [
        ...provider.models.map(model => ({ ...model, requestBody: firstBody })),
        { ...selectedModel, ...(hasRequestOptions ? {
          thinking: AgentRuntimeThinkingLevel.XHigh,
          requestBody: { chat_template_kwargs: { reasoning_effort: 25 } },
        } : {}) },
      ] } },
    }) }) as never);

    expect(fixture.sync.sync('startup').ok).toBe(true);
    const initialConfig = fixture.read();
    expect(initialConfig.agents.defaults.model.primary).toBe(`internal/${selectedModel.id}`);
    const models = initialConfig.models.providers.internal.models;
    expect(initialConfig.agents.defaults).toMatchObject({
      modelPolicy: {},
      models: {
        'internal/internal-model': { params: { extra_body: firstBody } },
        [`internal/${selectedModel.id}`]: {
          params: { thinking: 'xhigh', extra_body: { chat_template_kwargs: { reasoning_effort: 25 } } },
        },
      },
    });
    expect(models[0].compat.supportsReasoningEffort).toBe(false);
    expect(models[1]).toMatchObject({
      id: selectedModel.id,
      thinkingLevelMap: { xhigh: 'xhigh' },
      compat: { supportsUsageInStreaming: true },
    });
    expect(models[1].compat).not.toHaveProperty('supportsReasoningEffort');

    initialConfig.agents.defaults.models[`internal/${selectedModel.id}`].params.thinking = 'low';
    fs.writeFileSync(fixture.configPath, JSON.stringify(initialConfig));
    hasRequestOptions = false;
    expect(fixture.sync.sync('app-config-change')).toMatchObject({ ok: true, configChanged: true });
    const updated = fixture.read();
    const updatedModels = updated.models.providers.internal.models;
    expect(updatedModels[0]).toEqual(models[0]);
    expect(updated.agents.defaults.models).toEqual({
      'internal/internal-model': { params: { extra_body: firstBody } },
      [`internal/${selectedModel.id}`]: { params: { thinking: 'low' } },
    });
    expect(updatedModels[1]).not.toHaveProperty('params');
    expect(updatedModels[1]).not.toHaveProperty('thinkingLevelMap');
  });

  test('updates request options on an existing legacy allowlist row without creating an allow entry', () => {
    const requestBody = { chat_template_kwargs: { reasoning_effort: 25 } };
    const fixture = prepareAddition({ thinking: OMIT_MODEL_THINKING, requestBody });
    const config = fixture.read();
    const ref = `internal/${addedModel.id}`;
    const legacyRows = {
      'Internal / deployment / *': {},
      'team/other-model': { alias: 'Previous', params: { temperature: 0.2 } },
    };
    config.agents.defaults.models = legacyRows;
    delete config.meta.migrations.modelPolicyAllowlist;
    const source = JSON.stringify(config);
    fs.writeFileSync(fixture.configPath, source);

    expect(fixture.sync.syncModelCatalogAdditions(additions, source)).toBeUndefined();
    expect(fixture.sync.sync('app-config-change')).toMatchObject({ ok: false, error: expect.stringContaining(ref) });
    expect(fs.readFileSync(fixture.configPath, 'utf8')).toBe(source);

    config.agents.defaults.models[ref] = { alias: 'Second' };
    fs.writeFileSync(fixture.configPath, JSON.stringify(config));
    expect(fixture.sync.sync('app-config-change').ok).toBe(true);

    const defaults = fixture.read().agents.defaults;
    expect(defaults.models).toEqual({
      ...legacyRows,
      [ref]: { alias: 'Second', params: { extra_body: requestBody } },
    });
    expect(defaults.modelPolicy).toBeUndefined();
  });

  test('preserves active literal-row params and rejects publishing into a shared fallback key', () => {
    const id = ' internal/fixture ';
    const literalRef = 'internal/internal/fixture';
    const model = { ...addedModel, id, thinking: AgentRuntimeThinkingLevel.High };
    const fixture = prepareAddition(model);
    const config = fixture.read();
    const nativeRow = { params: { temperature: 0.2, extra_body: { seed: 17 } } };
    config.agents.defaults.modelPolicy = {};
    config.agents.defaults.models = { [literalRef]: nativeRow };
    fs.writeFileSync(fixture.configPath, JSON.stringify(config));

    expect(fixture.sync.sync('app-config-change').ok).toBe(true);
    expect(fixture.read().agents.defaults.models).toEqual({
      [literalRef]: { params: { ...nativeRow.params, thinking: 'high' } },
    });

    const provider = fixture.appConfig.providers.internal;
    const setModels = (models: ConfiguredProviderModel[]) => setStoreGetter(() => ({ get: () => ({
      ...fixture.appConfig,
      providers: { internal: { ...provider, models: [...provider.models, ...models] } },
    }) }) as never);
    setModels([model, { ...addedModel, id: literalRef }]);
    expect(fixture.sync.sync('app-config-change')).toMatchObject({
      ok: false, error: expect.stringContaining(literalRef),
    });

    setModels([{ ...addedModel, id }]);
    expect(fixture.sync.sync('app-config-change').ok).toBe(true);
    expect(fixture.read().agents.defaults.models).toEqual({ [literalRef]: nativeRow });
  });

  test('uses the model append path for JSON5 with an external default', () => {
    const fixture = prepareAddition();
    const config = fixture.read();
    const external = {
      api: 'openai-completions', baseUrl: 'https://example.test/v1', apiKey: 'external-fixture-key',
      models: [{ id: 'family/chat', name: 'External model' }],
    };
    const modified = {
      ...config,
      agents: { ...config.agents, defaults: { ...config.agents.defaults, model: 'team/family/chat' } },
      models: { ...config.models, providers: { ...config.models.providers, team: external } },
    };
    const source = `// Third-party provider configuration\n${JSON.stringify(modified)}`;
    fs.writeFileSync(fixture.configPath, source);

    const result = fixture.sync.syncModelCatalogAdditions(additions, source);

    expect(result).toMatchObject({ ok: true, configChanged: true });
    expect(fixture.read().agents.defaults.model).toBe('team/family/chat');
    expect(fixture.read().models.providers.team).toEqual(external);
    expect(fixture.read().models.providers.internal.models).toContainEqual(expect.objectContaining({ id: addedModel.id }));
  });

  test.each(['route drift', 'missing secret'] as const)('leaves the native file unchanged on %s', problem => {
    const fixture = prepareAddition();
    const secretsPath = path.join(fixture.stateDir, 'model-provider-secrets.json');
    if (problem === 'route drift') {
      const config = fixture.read();
      config.models.providers.internal.baseUrl = 'http://other.example.test/v1';
      fs.writeFileSync(fixture.configPath, JSON.stringify(config));
    } else {
      fs.unlinkSync(secretsPath);
    }
    const existing = fs.readFileSync(fixture.configPath, 'utf8');

    const result = fixture.sync.syncModelCatalogAdditions(additions, existing);

    expect(result).toBeUndefined();
    expect(fs.readFileSync(fixture.configPath, 'utf8')).toBe(existing);
    expect(fs.existsSync(secretsPath)).toBe(problem !== 'missing secret');
  });

  test('preserves a concurrent native edit made while staging the model append', () => {
    const fixture = prepareAddition();
    const source = fs.readFileSync(fixture.configPath, 'utf8');
    const existing = fixture.read();
    const concurrentEdit = JSON.stringify({ ...existing, worktreeRoot: 'updated-worktree-root' });
    const restrict = providerSecretFile.restrictCredentialFile;
    vi.spyOn(providerSecretFile, 'restrictCredentialFile').mockImplementationOnce(file => {
      restrict(file);
      fs.writeFileSync(fixture.configPath, concurrentEdit);
    });

    const result = fixture.sync.syncModelCatalogAdditions(additions, source);

    expect(result).toBeUndefined();
    expect(fs.readFileSync(fixture.configPath, 'utf8')).toBe(concurrentEdit);
  });
});

test.each(['full', 'minimal'])(
  '%s sync preserves Gateway-owned worktree and extension MCP settings across startup and auth changes',
  mode => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-worktree-sync-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    const root = path.join(stateDir, '工作目录 with spaces');
    const nativeMcp = {
      'extension-server': { command: 'node', args: ['native.mjs'], env: { TOKEN: 'fixture' }, requestTimeoutMs: 12000 },
      'disabled-server': { enabled: false },
    };
    fs.writeFileSync(
      configPath,
      JSON.stringify({ worktreeRoot: root, worktreeAcceleration: false, mcp: { servers: nativeMcp } }),
    );
    const appConfig =
      mode === 'full'
        ? {
            model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
            providers: {
              'custom-provider': {
                enabled: true,
                apiKey: 'chat-test-key',
                baseUrl: 'https://custom.example.test/v1',
                apiFormat: 'openai',
                models: [{ id: 'custom-model' }],
              },
            },
          }
        : {};
    setStoreGetter(() => ({ get: () => appConfig }) as never);
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.9.6',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [],
    } as never);
    for (const reason of [
      'startup',
      'app-config-change',
      BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      expect(sync.sync(reason, new Set(['extension-server', 'disabled-server'])).ok).toBe(true);
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toMatchObject({
        worktreeRoot: root,
        worktreeAcceleration: false,
        mcp: { servers: nativeMcp },
      });
    }
    expect(sync.sync(
      'mcp-server-changed',
      new Set(['extension-server', 'disabled-server']),
      new Set(['extension-server']),
    ).ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).mcp.servers).toEqual({
      'disabled-server': { enabled: false },
    });
    expect(sync.sync('app-config-change', new Set(['extension-server', 'disabled-server'])).ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).mcp.servers).not.toHaveProperty('extension-server');
  },
  // Six real filesystem projections need headroom under concurrent Windows test load.
  15_000,
);

test.each([true, false])('keeps an isolated MCP server out of startup and ACPX when models are configured=%s', configured => {
  const settings = createDefaultExternalAgentSettings();
  settings.shareConfiguredMcpServers = true;
  const isolated = { enabled: false };
  const record = (name: string): McpServerRecord => ({
    id: name, name, enabled: true, transportType: 'stdio', command: 'node', args: [`${name}.mjs`],
    createdAt: 1, updatedAt: 1,
  });
  const f = createConfigurationFixture(configured, 'local', {
    mcp: { servers: { broken: isolated, extension: isolated } },
  }, [], [], settings, undefined, [record('broken'), record('working')]);
  const checkIsolation = () => {
    const config = f.read();
    expect(config.mcp.servers).toMatchObject({ broken: isolated, extension: isolated, working: { command: 'node' } });
    expect(config.plugins.entries.acpx.config.mcpServers).toEqual({ working: { command: 'node', args: ['working.mjs'] } });
  };

  expect(f.sync.sync('startup').ok).toBe(true);
  checkIsolation();

  const published = vi.fn();
  expect(f.sync.sync('mcp-server-changed', undefined, undefined, {
    mcpDisabledMarkerChange: { kind: 'replace', name: 'broken', recordPublication: published },
  }).ok).toBe(true);
  expect(f.read().mcp.servers.broken).toMatchObject({ command: 'node', enabled: true });
  expect(f.read().mcp.servers.extension).toEqual(isolated);
  expect(published).toHaveBeenCalledOnce();

  expect(f.sync.sync('mcp-server-changed', undefined, undefined, {
    mcpDisabledMarkerChange: { kind: 'restore', name: 'broken', isCurrent: published.mock.calls[0][0] },
  }).ok).toBe(true);
  checkIsolation();
});

test('allows users to toggle agent-team independently of required extensions', () => {
  expect(listManagedOpenClawPluginIds()).not.toContain('agent-team');
});

test('locks required adapters while keeping document and web extraction user-toggleable', () => {
  const managedIds = listManagedOpenClawPluginIds();
  expect(managedIds).toEqual(expect.arrayContaining(['openai', 'code-mode-quickjs']));
  expect(managedIds).not.toContain('document-extract');
  expect(managedIds).not.toContain('web-readability');
  expect(managedIds).toContain('openai');
  expect(managedIds).not.toContain('video-openai');
});

test.each([
  ['full', AgentRuntimeCodeMode.Off],
  ['full', AgentRuntimeCodeMode.On],
  ['minimal', AgentRuntimeCodeMode.Off],
  ['minimal', AgentRuntimeCodeMode.On],
] as const)('%s sync keeps required adapters available while Code Mode is %s', (mode, codeMode) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-required-adapters-'));
  temporaryDirectories.push(stateDir);
  const configPath = path.join(stateDir, 'openclaw.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      surfaces: {
        webchat: { silentReply: { group: 'disallow' } },
        'agent-team': { silentReply: { group: 'disallow' } },
      },
      plugins: {
        allow: ['browser'],
        deny: ['openai', 'code-mode-quickjs', 'document-extract'],
        entries: {
          openai: { enabled: false, config: { personality: 'friendly' } },
          'code-mode-quickjs': { enabled: false },
          'document-extract': { enabled: false },
          'web-readability': { enabled: false },
          'agent-team': { enabled: false },
          'stt-local-cli': { enabled: false },
          'tts-local-cli': { enabled: false },
        },
      },
    }),
  );
  const appConfig =
    mode === 'full'
      ? {
          model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
          providers: {
            'custom-provider': {
              enabled: true,
              apiKey: 'chat-test-key',
              baseUrl: 'https://custom.example.test/v1',
              apiFormat: 'openai',
              models: [{ id: 'custom-model' }],
            },
          },
        }
      : {};
  setStoreGetter(() => ({ get: () => appConfig }) as never);
  const settings = createDefaultAgentRuntimeSettings();
  settings.codeMode.mode = codeMode;
  const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
    engineManager: {
      getConfigPath: () => configPath,
      getStateDir: () => stateDir,
      getDesiredVersion: () => '2026.9.8',
    },
    getCoworkConfig: () => ({
      workingDirectory: '',
      executionMode: 'local',
      agentEngine: 'openclaw',
    }),
    getAgentRuntimeSettings: () => settings,
    getAgents: () => [],
  } as never);
  for (const reason of [
    'startup',
    'app-config-change',
    BuiltinModelSyncReason.AuthLogin,
    BuiltinModelSyncReason.AuthLogout,
  ]) {
    expect(sync.sync(reason).ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.surfaces).toMatchObject({
      webchat: { silentReply: { group: 'disallow' } },
      'agent-team': { silentReply: { group: 'allow' } },
    });
    expect(config.plugins.entries.openai).toEqual({
      enabled: true,
      config: { personality: 'friendly' },
    });
    expect(config.plugins.entries['code-mode-quickjs']).toEqual({ enabled: true });
    expect(config.plugins.allow).toEqual(expect.arrayContaining(['openai', 'code-mode-quickjs']));
    expect(config.plugins.deny).toEqual(['document-extract']);
    for (const id of [
      'document-extract',
      'web-readability',
      'agent-team',
      'stt-local-cli',
      'tts-local-cli',
    ]) {
      expect(config.plugins.entries[id].enabled).toBe(false);
    }
    expect(config.tools.codeMode).toMatchObject({
      enabled: codeMode === AgentRuntimeCodeMode.On,
      executor: 'quickjs',
    });
  }
});

const setActiveJwt = (): string => {
  const nowSeconds = Math.floor(Date.now() / 1_000);
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const accessToken = [
    encode({ alg: 'RS256', kid: 'login-key-1' }),
    encode({
      iss: 'https://login.example.test',
      aud: 'justdo-litellm',
      sub: 'user@example.com',
      iat: nowSeconds,
      exp: nowSeconds + 300,
      jti: 'token-1',
    }),
    'test-signature',
  ].join('.');
  setActiveBuiltinModelCredential(inspectBuiltinModelCredential(accessToken, 'user@example.com').credential!);
  return accessToken;
};

test.each([true, false])('projects the independently selected memory model with language models configured=%s', configured => {
  const apiKey = 'synthetic-memory-credential';
  const providers = { lan: {
    baseUrl: 'http://vectors.example.test/v1/embeddings',
    apiKey,
    models: [{ id: 'team/vector' }],
  } };
  let defaultSelection: { providerId: string; modelId: string } | null = { providerId: 'lan', modelId: 'team/vector' };
  const fixture = createConfigurationFixture(configured, 'local', undefined, [], [], undefined,
    () => ({ providers, defaultSelection }));

  expect(fixture.sync.sync('startup')).toMatchObject({ ok: true, configChanged: true, secretsChanged: true });
  const config = fixture.read();
  const search = config.memory.search;
  expect(search).toMatchObject({
    enabled: true,
    provider: 'runtime-services',
    model: 'team/vector',
    remote: {
      baseUrl: 'http://vectors.example.test/v1',
      apiKey: { source: 'file', provider: EXTENSION_SECRET_PROVIDER },
    },
  });
  expect(config.models.providers?.lan).toBeUndefined();
  expect(JSON.stringify(config)).not.toContain(apiKey);
  const credentials = JSON.parse(fs.readFileSync(config.secrets.providers[EXTENSION_SECRET_PROVIDER].path, 'utf8'));
  expect(credentials[search.remote.apiKey.id.slice(1)]).toBe(apiKey);
  expect(fixture.sync.sync(BuiltinModelSyncReason.AuthLogin).ok).toBe(true);
  expect(fixture.read().memory.search).toEqual(search);
  expect(fixture.sync.sync(BuiltinModelSyncReason.AuthLogout).ok).toBe(true);
  expect(fixture.read().memory.search).toEqual(search);

  defaultSelection = null;
  expect(fixture.sync.sync('app-config-change')).toMatchObject({ ok: true, configChanged: true });
  expect(fixture.read().memory.search).toEqual({ enabled: false });
});

test.each([
  { language: 'none', primary: undefined },
  { language: 'separate provider', primary: 'internal/internal-model' },
  { language: 'shared built-in provider', primary: 'builtin_models/chat' },
])('keeps the built-in embedding model out of the language catalog with $language language models', ({
  language, primary,
}) => {
  setActiveJwt();
  let embeddingModels = [{ id: 'embedding-a' }, { id: 'embedding-z' }];
  const defaultSelection = { providerId: 'builtin_models', modelId: 'embedding-z' };
  const builtinLanguageModels = language === 'shared built-in provider' ? [{ id: 'chat' }] : [];
  const otherLanguageProvider = language === 'separate provider';
  const previousLanguageReference = { primary: 'builtin_models/embedding-a' };
  const existing = otherLanguageProvider ? {
    agents: {
      defaults: { model: previousLanguageReference },
      entries: { reviewer: { model: previousLanguageReference } },
    },
  } : undefined;
  const fixture = createConfigurationFixture(false, 'local', existing, [], [], undefined,
    () => ({ providers: {}, defaultSelection }));
  const otherLanguage = otherLanguageProvider ? fixture.appConfig : undefined;
  setStoreGetter(() => ({ get: () => ({
    ...otherLanguage,
    providers: {
      ...otherLanguage?.providers,
      builtin_models: {
        enabled: true, apiKey: '', baseUrl: 'https://builtin.example.test/v1',
        models: builtinLanguageModels, embeddingModels,
      },
    },
  }) }) as never);

  expect(fixture.sync.sync(BuiltinModelSyncReason.AuthLogin)).toMatchObject({ ok: true, configChanged: true });
  const config = fixture.read();
  expect(config.agents.defaults.model?.primary).toBe(primary);
  if (otherLanguageProvider) expect(config.agents.entries.reviewer.model?.primary).toBe(primary);
  expect(config.models.providers.builtin_models).toMatchObject({
    baseUrl: 'https://builtin.example.test/v1',
    apiKey: buildBuiltinModelSecretRef('X-ACCESS-JWT'),
    models: builtinLanguageModels,
  });
  expect(config.memory.search).toMatchObject({
    enabled: true,
    model: 'embedding-z',
    remote: { apiKey: buildBuiltinModelSecretRef('X-ACCESS-JWT') },
  });

  embeddingModels = [{ id: 'embedding-a' }];
  expect(fixture.sync.sync(BuiltinModelSyncReason.ManualRefresh)).toMatchObject({ ok: true, configChanged: true });
  expect(fixture.read().memory.search).toEqual({ enabled: false });
});

test('rejects a selected embedding endpoint with credentials in its URL', () => {
  const fixture = createConfigurationFixture(false, 'local', undefined, [], [], undefined, () => ({
    providers: { lan: { baseUrl: 'https://user:password@vectors.example.test/v1', models: [{ id: 'vector' }] } },
    defaultSelection: { providerId: 'lan', modelId: 'vector' },
  }));

  expect(fixture.sync.sync('app-config-change')).toMatchObject({ ok: false, configChanged: false });
  expect(fs.existsSync(fixture.configPath)).toBe(false);
});

test('lets users toggle Browser Control while keeping the upstream browser plugin managed', () => {
  const managed = listManagedOpenClawPluginIds(appNativePolicies);
  expect(managed).toContain('browser');
  expect(managed).not.toContain('browser-control');
});

afterEach(() => {
  optionalInventory.browserAvailable = true;
  optionalInventory.browserControlAvailable = true;
  optionalInventory.computerAvailable = false;
  optionalInventory.memoryAvailable = false;
  vi.restoreAllMocks();
  clearActiveBuiltinModelCredential();
  setStoreGetter(() => null);
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each(['full', 'minimal'])('%s config applies live Control UI preferences across settings and auth changes', mode => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-control-ui-'));
  temporaryDirectories.push(directory);
  const configPath = path.join(directory, 'openclaw.json');
  const appConfig = mode === 'full' ? {
    model: { defaultModel: 'model', defaultModelProvider: 'internal' },
    providers: {
      internal: {
        enabled: true, apiKey: 'test-key', baseUrl: 'http://model.test/v1',
        apiFormat: 'openai', models: [{ id: 'model' }],
      },
    },
  } : {};
  setStoreGetter(() => ({ get: () => appConfig }) as never);
  const deps = {
    engineManager: {
      getConfigPath: () => configPath,
      getStateDir: () => directory,
      getDesiredVersion: () => '2026.10.6',
    },
    getCoworkConfig: () => ({ workingDirectory: '', executionMode: 'local', agentEngine: 'openclaw' }),
    getAgents: () => [],
    getBrowserMode: () => BrowserMode.User,
  };
  const defaultSync = new OpenClawConfigSync(deps as never);
  const readConfig = () => JSON.parse(fs.readFileSync(configPath, 'utf8'));
  expect(defaultSync.sync('startup').ok).toBe(true);
  expect(readConfig().gateway.controlUi.enabled).toBe(false);
  expect(readConfig().gateway.controlUi.allowExternalEmbedUrls).toBe(true);
  const preferences = { developerMode: false, controlUiEnabled: false };
  const sync = new OpenClawConfigSync({
    ...deps,
    getControlUiEnabled: () => preferences.developerMode === true && preferences.controlUiEnabled === true,
  } as never);
  for (const update of [
    { reason: 'startup', developerMode: true, controlUiEnabled: true, enabled: true },
    { reason: 'app-config-change', developerMode: true, controlUiEnabled: false, enabled: false },
    { reason: BuiltinModelSyncReason.AuthLogin, developerMode: true, controlUiEnabled: true, enabled: true },
    { reason: BuiltinModelSyncReason.AuthLogout, developerMode: false, controlUiEnabled: true, enabled: false },
  ]) {
    Object.assign(preferences, update);
    const existing = readConfig();
    existing.gateway.controlUi = {
      ...existing.gateway.controlUi,
      enabled: !update.enabled,
      basePath: '/console',
      allowedOrigins: ['http://custom.test'],
      allowExternalEmbedUrls: update.enabled,
    };
    existing.gateway.customSetting = 'preserve-me';
    fs.writeFileSync(configPath, JSON.stringify(existing));
    const result = sync.sync(update.reason);
    const next = readConfig();
    if (update.reason === BuiltinModelSyncReason.AuthLogout) {
      expect(result).toMatchObject({ ok: true, configChanged: false });
      expect(next).toEqual(existing);
      continue;
    }
    expect(result).toMatchObject({ ok: true, configChanged: true });
    expect(next.gateway.controlUi.enabled).toBe(update.enabled);
    expect(next.gateway.controlUi.allowExternalEmbedUrls).toBe(update.enabled);
    expect(next.gateway.controlUi.basePath).toBe('/console');
    expect(next.gateway.controlUi.allowedOrigins).toEqual(['http://custom.test']);
    if (mode === 'minimal' || update.reason === BuiltinModelSyncReason.AuthLogin) {
      expect(next.gateway.customSetting).toBe('preserve-me');
    }
  }
}, 30_000);

test.each([true, false])('minimal fallback preserves a native-only Control UI policy %s', allowed => {
  const fixture = createConfigurationFixture(false, 'local', {
    gateway: { controlUi: { allowExternalEmbedUrls: allowed, basePath: '/native-console',
      allowedOrigins: ['http://internal.test'] } },
  });
  expect(fixture.sync.sync('startup').ok).toBe(true);
  const config = JSON.parse(fs.readFileSync(fixture.configPath, 'utf8'));
  expect(config.gateway.controlUi).toMatchObject({
    allowExternalEmbedUrls: allowed, basePath: '/native-console',
    allowedOrigins: ['http://internal.test'], enabled: false,
  });
});

test.each(['full', 'minimal'])(
  '%s sync disables unmanaged native tools and meeting capture across startup and auth changes',
  mode => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-tool-policy-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    const appConfig =
      mode === 'full'
        ? {
            model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
            providers: {
              'custom-provider': {
                enabled: true,
                apiKey: 'chat-test-key',
                baseUrl: 'https://custom.example.test/v1',
                apiFormat: 'openai',
                models: [{ id: 'custom-model' }],
              },
            },
          }
        : {};
    setStoreGetter(() => ({ get: () => appConfig }) as never);
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.9.8',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [],
    } as never);

    const deniedTools = [
      'ask_user',
      'web_search',
      'message',
      'nodes',
      'gateway',
      'openclaw',
      'file_fetch',
      'dir_list',
      'dir_fetch',
      'file_write',
      'portal',
      'dashboard',
      'github_identity_status',
      'presence',
      'theme',
      'transcripts',
      'mobile_ui',
      'intent',
      'secrets',
      'conversations_send',
      'conversations_list',
      'conversations_turn',
    ];
    const expectedDeny = [...deniedTools, 'computer'];
    expect(sync.sync('startup').ok).toBe(true);
    const initial = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(initial.tools.deny).toEqual(expectedDeny);
    expect(initial.transcripts).toEqual({ enabled: false });
    const autoStart = [{ providerId: 'discord-voice', guildId: 'guild', channelId: 'voice' }];

    for (const reason of [
      'startup',
      'app-config-change',
      BuiltinModelSyncReason.AuthLogin,
    ]) {
      const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      existing.tools.allow = ['read', ...deniedTools];
      delete existing.tools.alsoAllow;
      existing.tools.deny = ['custom-denied-tool', 'tts', 'skill_workshop', 'decision_evaluate', 'theme'];
      existing.transcripts = { enabled: true, autoStart };
      fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');

      expect(sync.sync(reason).ok).toBe(true);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.tools.deny).toEqual(expectedDeny);
      expect(config.tools.allow).toEqual(['read', ...deniedTools, 'decision_evaluate']);
      expect(config.transcripts).toEqual({ enabled: false });
    }
  },
  // Five real filesystem projections include startup and four policy updates.
  15_000,
);

test.each(['full', 'minimal'])(
  '%s sync disables native public cyber fallback across startup and authentication changes',
  mode => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyber-fallback-policy-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    setStoreGetter(() => ({
      get: () => mode === 'full' ? {
        model: { defaultModel: 'internal-model', defaultModelProvider: 'internal' },
        providers: { internal: {
          enabled: true,
          baseUrl: 'http://model.test/v1',
          apiFormat: 'openai',
          models: [{ id: 'internal-model' }],
        } },
      } : {},
    }) as never);
    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.10.6',
      },
      getCoworkConfig: () => ({
        workingDirectory: '', executionMode: 'local', agentEngine: 'openclaw',
      }),
      getAgents: () => [],
    } as never);

    expect(sync.sync('startup').ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).agents.defaults.embeddedAgent)
      .toMatchObject({ cyberFailover: { mode: 'off' } });
    for (const reason of [
      'startup', 'app-config-change',
      BuiltinModelSyncReason.AuthLogin,
    ]) {
      const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      existing.agents.defaults.embeddedAgent = {
        projectSettingsPolicy: 'sanitize',
        executionContract: 'strict-agentic',
        cyberFailover: { mode: 'auto', model: 'internal/review', cooloffMs: 1000 },
      };
      fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');

      expect(sync.sync(reason).ok).toBe(true);

      const embedded = JSON.parse(fs.readFileSync(configPath, 'utf8')).agents.defaults.embeddedAgent;
      expect(embedded.cyberFailover.mode).toBe('off');
      expect(embedded.projectSettingsPolicy).toBe('sanitize');
      expect(embedded.executionContract).toBe('strict-agentic');
      expect(embedded.cyberFailover).not.toHaveProperty('model');
      expect(embedded.cyberFailover.cooloffMs).toBe(1000);
    }
  },
  15_000,
);

test.each([
  ['full', undefined],
  ['full', false],
  ['full', true],
  ['minimal', undefined],
  ['minimal', false],
  ['minimal', true],
] as const)(
  '%s sync preserves desktop-control opt-in (%s) across startup and auth changes',
  (mode, enabled) => {
    optionalInventory.computerAvailable = true;
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-computer-sync-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        plugins: {
          allow: ['browser'],
          ...(enabled === undefined ? {} : { entries: { 'cua-computer': { enabled } } }),
        },
      }),
    );
    const appConfig =
      mode === 'full'
        ? {
            model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
            providers: {
              'custom-provider': {
                enabled: true,
                apiKey: 'chat-test-key',
                baseUrl: 'https://custom.example.test/v1',
                apiFormat: 'openai',
                models: [{ id: 'custom-model' }],
              },
            },
          }
        : {};
    setStoreGetter(() => ({ get: () => appConfig }) as never);
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.9.8',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [],
    } as never);

    for (const reason of [
      'startup',
      'app-config-change',
      BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      expect(sync.sync(reason).ok).toBe(true);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.plugins.entries['cua-computer']).toEqual({ enabled: enabled ?? false });
      expect(config.plugins.allow).toContain('cua-computer');
      expect(config.tools.deny.includes('computer')).toBe(enabled !== true);
      if (enabled === true)
        expect(config.tools.allow ?? config.tools.alsoAllow).toContain('computer');
      expect(config.tools.sandbox.tools.alsoAllow).not.toContain('computer');
    }
    expect(listManagedOpenClawPluginIds()).toContain('cua-computer');
  },
  // Four real filesystem projections, including extension inventory on Windows.
  15_000,
);

const writeExistingBuiltinConfig = (): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-auth-logout-config-'));
  temporaryDirectories.push(directory);
  const configPath = path.join(directory, 'openclaw.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      gateway: { mode: 'local' },
      customFeature: {
        enabled: true,
        nested: { value: 'preserve-me' },
      },
      secrets: {
        providers: {
          justdo_login: {
            source: 'exec',
            command: 'credential-reader',
          },
          operator_secrets: {
            source: 'file',
            path: path.join(directory, 'operator-secrets.json'),
            mode: 'json',
          },
        },
      },
      models: {
        providers: {
          builtin_models: {
            apiKey: buildBuiltinModelSecretRef('X-ACCESS-JWT'),
            baseUrl: 'http://127.0.0.1:4000/v1',
          },
        },
      },
      agents: {
        defaults: {
          model: { primary: 'builtin_models/chat-model' },
          modelSelectionScope: 'global',
          timeoutSeconds: 120,
          subagents: {
            allowAgents: ['worker'],
            announceTimeoutMs: 90_000,
            requireAgentId: true,
          },
          compaction: {
            mode: 'safeguard',
            keepRecentTokens: 20_000,
          },
        },
        ownership: 'explicit',
        entries: {
          main: {
            model: { primary: 'builtin_models/chat-model' },
            reasoningDefault: 'stream',
          },
        },
      },
      plugins: {
        entries: {
          custom_plugin: {
            enabled: true,
            config: { mode: 'keep-me' },
          },
        },
      },
      skills: {
        entries: {
          docx: { enabled: false },
        },
      },
    }),
    'utf8',
  );
  return configPath;
};

const writeExistingMixedProviderConfig = (): string => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-auth-mixed-config-'));
  temporaryDirectories.push(directory);
  const configPath = path.join(directory, 'openclaw.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      gateway: { mode: 'local', customSetting: 'keep-me' },
      customFeature: { enabled: true },
      secrets: {
        providers: {
          justdo_login: {
            source: 'exec',
            command: 'credential-reader',
          },
          operator_secrets: {
            source: 'file',
            path: path.join(directory, 'operator-secrets.json'),
            mode: 'json',
          },
        },
      },
      models: {
        mode: 'replace',
        providers: {
          builtin_models: {
            apiKey: buildBuiltinModelSecretRef('X-ACCESS-JWT'),
            models: [{ id: 'builtin-model' }],
          },
          'custom-provider': {
            apiKey: providerSecretFile.managedProviderSecretRef('custom-provider'),
            models: [{ id: 'custom-model' }],
          },
        },
      },
      agents: {
        defaults: {
          model: { primary: 'custom-provider/custom-model' },
          timeoutSeconds: 120,
        },
        ownership: 'explicit',
        entries: {
          main: {
            model: { primary: 'custom-provider/custom-model' },
          },
          worker: {
            model: { primary: 'builtin_models/builtin-model' },
          },
        },
      },
    }),
    'utf8',
  );
  return configPath;
};

const writeMinimalConfig = (
  configPath: string,
  reason: string,
  permissionMode: 'ask' | 'auto' | 'full' = 'ask',
  browserMode: BrowserModeValue = BrowserMode.Isolated,
  agents: Array<{ id: string; enabled: boolean }> = [],
  runtimeSettings = createDefaultAgentRuntimeSettings(),
  localTtsConfig: Record<string, unknown> | null = null,
  executionMode: 'local' | 'sandbox' = 'local',
): OpenClawConfigSyncResult => {
  const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
    engineManager: {
      getDesiredVersion: () => '2026.6.11',
      getConfigPath: () => configPath,
      getStateDir: () => path.dirname(configPath),
    },
    getCoworkConfig: () => ({
      workingDirectory: '',
      executionMode,
      agentEngine: 'openclaw',
      permissionMode,
    }),
    getBrowserMode: () => browserMode,
    getAgents: () => agents.map(agent => ({ model: '', ...agent })),
    getAgentRuntimeSettings: () => runtimeSettings,
    getLocalTtsConfig: () => localTtsConfig,
    getSpeechOutputState: () => ({
      enabled: true,
      mode: localTtsConfig ? 'local' : 'online',
    }),
  } as never);
  return sync.sync(reason);
};

test.each(
  (['full', 'minimal'] as const).map(mode => ({ mode, reason: BuiltinModelSyncReason.AuthLogin })),
)(
  '$mode $reason leaves a missing browser root for native defaults',
  ({ mode, reason }) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-auth-projection-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    fs.writeFileSync(configPath, JSON.stringify({ gateway: { mode: 'local' } }));
    const appConfig =
      mode === 'full'
        ? {
            model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
            providers: {
              'custom-provider': {
                enabled: true,
                apiKey: 'fixture-key',
                baseUrl: 'https://custom.example.test/v1',
                apiFormat: 'openai',
                models: [{ id: 'custom-model' }],
              },
            },
          }
        : {};
    setStoreGetter(() => ({ get: () => appConfig }) as never);
    const sync = new OpenClawConfigSync({
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => directory,
        getDesiredVersion: () => '2026.9.8',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [],
      getBrowserMode: () => BrowserMode.Extension,
    } as never);
    expect(sync.sync(reason).ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config).not.toHaveProperty('browser');
  },
);

test('withdraws expired built-in access without failing sync for the custom provider', () => {
  setActiveJwt();
  const expiresAt = getActiveBuiltinModelCredential()!.expiresAt;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'credential-expiry-sync-'));
  temporaryDirectories.push(stateDir);
  const configPath = path.join(stateDir, 'openclaw.json');
  const snapshotPath = path.join(stateDir, 'credentials', 'credentials.json');
  const appConfig = {
    model: { defaultModel: 'builtin-model', defaultModelProvider: 'builtin_models' },
    providers: {
      builtin_models: {
        enabled: true, apiKey: '', baseUrl: 'http://127.0.0.1:4000/v1', apiFormat: 'openai',
        models: [{ id: 'builtin-model', name: 'Built-in Model' }],
      },
      'custom-provider': {
        enabled: true, apiKey: 'custom-secret', baseUrl: 'https://custom.example/v1', apiFormat: 'openai',
        displayName: 'Custom-Provider', identity: 'custom-provider-identity',
        models: [{ id: 'custom-model', name: 'Custom Model' }],
      },
    },
  };
  setStoreGetter(() => ({ get: () => appConfig }) as never);
  const sync = new OpenClawConfigSync({
    engineManager: {
      getConfigPath: () => configPath,
      getStateDir: () => stateDir,
      getDesiredVersion: () => '2026.6.11',
    },
    getCoworkConfig: () => ({ workingDirectory: '', executionMode: 'local', agentEngine: 'openclaw' }),
    getAgents: () => [],
  } as never);
  expect(sync.sync('settings').ok).toBe(true);
  const before = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  expect(before.agents.defaults.model.primary).toBe('builtin_models/builtin-model');
  expect(fs.existsSync(snapshotPath)).toBe(true);
  const resolveRuntime = credentialRuntime.getBuiltinCredentialNodeRuntimeSource;
  const runtime = vi.spyOn(credentialRuntime, 'getBuiltinCredentialNodeRuntimeSource').mockImplementationOnce(() => {
    vi.spyOn(Date, 'now').mockReturnValue((expiresAt - BUILTIN_TOKEN_MIN_REMAINING_SECONDS) * 1000);
    return resolveRuntime();
  });

  expect(sync.sync('settings')).toMatchObject({ ok: true, configChanged: true, secretsChanged: true });

  expect(runtime).toHaveBeenCalledOnce();
  const after = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  expect(after.models.providers).toEqual({ 'custom-provider': before.models.providers['custom-provider'] });
  expect(after.agents.defaults.model.primary).toBe('custom-provider/custom-model');
  expect(after.secrets.providers).not.toHaveProperty('justdo_login');
  expect(fs.existsSync(snapshotPath)).toBe(false);
});

test.each([true, false])('reports an actual built-in provider withdrawal during startup (configured=%s)', configured => {
  const { sync, configPath } = createConfigurationFixture(configured, 'local', {
    models: { providers: { builtin_models: { models: [{ id: 'old-model' }] } } },
  });

  expect(sync.sync('startup')).toMatchObject({ ok: true, builtinProviderWithdrawn: true });
  expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).models?.providers ?? {}).not.toHaveProperty('builtin_models');
  expect(sync.sync('startup')).not.toHaveProperty('builtinProviderWithdrawn');
});

test.each([true, false])('preserves disjoint literal native chat routes and their default (configured=%s)', configured => {
  const provider = {
    api: 'openai-completions',
    baseUrl: 'http://native.example.test/v1',
    apiKey: 'test-native-key',
    request: { allowPrivateNetwork: false },
    models: [{ id: 'team/selected', name: 'Native Model', input: ['text', 'image'] }],
  };
  const defaultModel = { primary: 'native/team/selected', fallbacks: ['second/team/selected'] };
  const native = { native: provider, second: { ...provider, baseUrl: 'http://second.example.test/v1' } };
  const fixture = createConfigurationFixture(configured, 'local', {
    models: { providers: native },
    agents: {
      defaults: { model: defaultModel },
      entries: { main: { model: { primary: 'internal/internal-model' } } },
    },
  });
  const original = fs.readFileSync(fixture.configPath, 'utf8');
  fs.writeFileSync(fixture.configPath, `// Edited by a native configuration client.\n${original}`);

  for (const reason of ['startup', 'app-config-change', BuiltinModelSyncReason.AuthLogin, BuiltinModelSyncReason.AuthLogout]) {
    expect(fixture.sync.sync(reason)).toMatchObject({ ok: true });
    const config = fixture.read();
    expect(config.models.providers.native).toEqual(native.native);
    expect(config.models.providers.second).toEqual(native.second);
    expect(config.agents.defaults.model).toEqual(defaultModel);
    expect(config.agents.entries.main.model).toEqual(defaultModel);
    const secretsPath = path.join(fixture.stateDir, 'model-provider-secrets.json');
    if (configured) {
      expect(config.models.providers.internal.apiKey).toEqual(providerSecretFile.managedProviderSecretRef('internal'));
      expect(JSON.parse(fs.readFileSync(secretsPath, 'utf8'))).toEqual({ internal: 'fixture-key' });
    } else {
      expect(fs.existsSync(secretsPath)).toBe(false);
    }
  }
});

test('projects an explicit assistant model from the external catalog without an application provider', () => {
  const baseAgent: Agent = {
    id: 'research', name: 'Research', description: '', systemPrompt: '', identity: '', model: 'native/team/research',
    icon: '', skillIds: [], enabled: true, isDefault: false, createdAt: 1, updatedAt: 1,
  };
  const fixture = createConfigurationFixture(false, 'local', {
    models: { providers: { native: {
      api: 'openai-completions', baseUrl: 'http://native.example.test/v1', apiKey: 'test-native-key',
      models: [{ id: 'chat', name: 'Chat' }, { id: 'team/research', name: 'Research' }],
    } } },
    agents: { defaults: { model: 'native/chat' } },
  }, [], [baseAgent, { ...baseAgent, id: 'stale', model: 'retired/missing' }]);

  expect(fixture.sync.sync('startup')).toMatchObject({ ok: true });
  const { agents } = fixture.read();
  expect(agents.entries.research.model).toEqual({ primary: 'native/team/research' });
  expect(agents.entries.stale).not.toHaveProperty('model');
  expect(agents.entries.main.model).toBe('native/chat');
});

test('does not overwrite an external edit during full native configuration publication', () => {
  const externalProvider = {
    api: 'openai-completions', baseUrl: 'http://native.example.test/v1', apiKey: 'test-native-key',
    models: [{ id: 'team/model', name: 'Native Model' }],
  };
  const fixture = createConfigurationFixture(true, 'local', { models: { providers: { native: externalProvider } } });
  const nextSource = JSON.stringify({
    models: { providers: { native: { ...externalProvider, baseUrl: 'http://updated.example.test/v1' } } },
  });
  const restrict = providerSecretFile.restrictCredentialFile;
  vi.spyOn(providerSecretFile, 'restrictCredentialFile').mockImplementation(file => {
    restrict(file);
    if (file.startsWith(`${fixture.configPath}.tmp-`)) fs.writeFileSync(fixture.configPath, nextSource);
  });

  expect(fixture.sync.sync('startup')).toMatchObject({
    ok: false, error: 'The native configuration changed before publication.',
  });
  expect(fs.readFileSync(fixture.configPath, 'utf8')).toBe(nextSource);
});

test('preserves an external same-name provider that appears before settings publication', () => {
  const external = {
    api: 'openai-completions', baseUrl: 'http://native.example.test/v1', apiKey: 'test-native-key',
    models: [{ id: 'chat', name: 'Native Model' }],
  };
  const fixture = createConfigurationFixture(true, 'local', { models: { providers: { Internal: external } } });
  const previous = fs.readFileSync(fixture.configPath, 'utf8');

  expect(fixture.sync.sync('app-config-change')).toMatchObject({
    ok: false,
    changed: false,
    error: expect.stringContaining('internal'),
  });
  expect(fs.readFileSync(fixture.configPath, 'utf8')).toBe(previous);
  expect(fs.existsSync(path.join(fixture.stateDir, 'model-provider-secrets.json'))).toBe(false);
});

test.each([true, false])(
  'preserves cold storage through minimal startup and subsequent runtime saves (enabled=%s)',
  enabled => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-storage-config-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const maintenance = { coldStorage: { enabled, afterDays: 47 }, maxDiskBytes: 104857600 };
    fs.writeFileSync(configPath, JSON.stringify({ session: { maintenance } }));
    for (const reason of [
      'startup',
      'agent-runtime-settings-change',
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      const result = writeMinimalConfig(configPath, reason);
      expect(result.ok).toBe(true);
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).session.maintenance).toMatchObject(
        maintenance,
      );
    }
  },
);

test.each([
  ['root', 'current', true],
  ['nested', 'current', false],
  ['root', 'stale root', true],
  ['nested', 'include edited during staging', false],
  ['root', 'root edited during include verification', true],
  ['nested', 'unavailable', true],
] as const)('uses native proof of cold storage absence at the %s include (%s)', (scope, proof, withModel) => {
  const source = scope === 'root' ? { $include: 'policy.json' }
    : { session: { maintenance: { $include: 'policy.json' } } };
  const fixture = createConfigurationFixture(withModel, 'local', source);
  const policyFile = path.join(path.dirname(fixture.configPath), 'policy.json');
  const maintenance = { coldStorage: { afterDays: 47 } };
  const policy = (value: { coldStorage: { afterDays: number; enabled?: boolean } }) =>
    JSON.stringify(scope === 'root' ? { session: { maintenance: value } } : value);
  const policyContent = policy(maintenance);
  fs.writeFileSync(policyFile, policyContent);
  const coldStorageDefaultSource = {
    rootPath: fixture.configPath,
    rootTarget: fs.realpathSync.native(fixture.configPath),
    rootSha256: createHash('sha256').update(fs.readFileSync(fixture.configPath, 'utf8')).digest('hex'),
    includes: [{ file: policyFile, target: fs.realpathSync.native(policyFile),
      sha256: createHash('sha256').update('present\0').update(policyContent).digest('hex') }],
  };
  if (proof === 'stale root') fs.appendFileSync(fixture.configPath, '\n');
  if (proof === 'include edited during staging') {
    const restrict = providerSecretFile.restrictCredentialFile;
    const updated = { coldStorage: { afterDays: 47, enabled: true } };
    vi.spyOn(providerSecretFile, 'restrictCredentialFile').mockImplementation(file => {
      restrict(file);
      if (file.startsWith(`${fixture.configPath}.tmp-`)) fs.writeFileSync(policyFile, policy(updated));
    });
  }
  const updatedRoot = JSON.stringify({ ...source, logging: { level: 'debug' } });
  if (proof === 'root edited during include verification') {
    const read = fs.readFileSync;
    let includeReads = 0;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((file, options) => {
      const result = read(file, options);
      if (file === coldStorageDefaultSource.includes[0].target && ++includeReads === 2) {
        fs.writeFileSync(fixture.configPath, updatedRoot);
      }
      return result;
    }) as typeof fs.readFileSync);
  }

  const result = fixture.sync.sync('startup', undefined, undefined,
    proof === 'unavailable' ? undefined : { coldStorageDefaultSource });
  if (proof === 'root edited during include verification') {
    expect(result).toMatchObject({ ok: false, error: 'The native configuration changed before publication.' });
    expect(fs.readFileSync(fixture.configPath, 'utf8')).toBe(updatedRoot);
    return;
  }
  expect(result).toMatchObject({ ok: true });

  const config = fixture.read();
  const expectedEnabled = proof === 'current' ? false : undefined;
  expect(config.session?.maintenance?.coldStorage?.enabled).toBe(expectedEnabled);
  expect(scope === 'root' ? config.$include : config.session?.maintenance?.$include).toBe('policy.json');
  expect(JSON.parse(fs.readFileSync(policyFile, 'utf8'))).toEqual(JSON.parse(policy(
    proof === 'include edited during staging' ? { coldStorage: { afterDays: 47, enabled: true } } : maintenance,
  )));
});

test('removes stale independent Hook entries from no-model config while retaining webhook settings', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-empty-hook-config-'));
  temporaryDirectories.push(directory);
  const configPath = path.join(directory, 'openclaw.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      gateway: { mode: 'local' },
      hooks: {
        enabled: true,
        path: '/webhooks',
        token: 'fixture-webhook-token',
        internal: { enabled: true, entries: { removed: { enabled: true } } },
      },
    }),
  );

  expect(writeMinimalConfig(configPath, 'hook-config-changed')).toMatchObject({
    ok: true,
    configChanged: true,
  });
  expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).hooks).toEqual({
    enabled: true,
    path: '/webhooks',
    token: 'fixture-webhook-token',
  });
});

describe('OpenClaw auth logout config sync', () => {
  test.each(['startup', BuiltinModelSyncReason.AuthLogin, BuiltinModelSyncReason.AuthLogout])(
    '%s sync preserves the original config when restricting file permissions fails',
    reason => {
      const configPath = writeExistingBuiltinConfig();
      const original = fs.readFileSync(configPath, 'utf8');
      setStoreGetter(() => ({ get: () => ({}) }) as never);
      const restrict = providerSecretFile.restrictCredentialFile;
      let attempts = 0;
      vi.spyOn(providerSecretFile, 'restrictCredentialFile').mockImplementation(filePath => {
        if (filePath.startsWith(`${configPath}.tmp-`)) {
          attempts += 1;
          if (attempts === 1) throw new Error('Synthetic permission failure');
        }
        restrict(filePath);
      });
      const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
        engineManager: {
          getConfigPath: () => configPath,
          getStateDir: () => path.dirname(configPath),
          getDesiredVersion: () => '2026.9.6',
        },
        getCoworkConfig: () => ({
          workingDirectory: '',
          executionMode: 'local',
          agentEngine: 'openclaw',
        }),
        getAgents: () => [],
      } as never);

      expect(sync.sync(reason)).toMatchObject({
        ok: false,
        changed: false,
        error: 'Synthetic permission failure',
      });
      expect(attempts).toBe(1);
      expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
      expect(
        fs
          .readdirSync(path.dirname(configPath))
          .filter(name => name.startsWith('openclaw.json.tmp-')),
      ).toEqual([]);
    },
  );

  test.each(['full', 'minimal'])(
    '%s sync preserves native provider environment credentials across lifecycle changes',
    mode => {
      const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-extension-env-sync-'));
      temporaryDirectories.push(stateDir);
      const configPath = path.join(stateDir, 'openclaw.json');
      const appConfig =
        mode === 'full'
          ? {
              model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
              providers: {
                'custom-provider': {
                  enabled: true,
                  apiKey: 'test-secret',
                  baseUrl: 'https://custom.example.test/v1',
                  apiFormat: 'openai',
                  models: [{ id: 'custom-model' }],
                },
              },
            }
          : {};
      setStoreGetter(() => ({ get: () => appConfig }) as never);
      const env = {
        vars: { ELEVENLABS_API_KEY: 'synthetic-provider-secret' },
        shellEnv: { enabled: false },
      };
      fs.writeFileSync(configPath, JSON.stringify({ env }));
      const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
        engineManager: {
          getConfigPath: () => configPath,
          getStateDir: () => stateDir,
          getDesiredVersion: () => '2026.9.6',
        },
        getCoworkConfig: () => ({
          workingDirectory: '',
          executionMode: 'local',
          agentEngine: 'openclaw',
        }),
        getAgents: () => [],
      } as never);
      for (const reason of [
        'startup',
        'settings',
        BuiltinModelSyncReason.AuthLogin,
        BuiltinModelSyncReason.AuthLogout,
      ]) {
        expect(sync.sync(reason).ok).toBe(true);
        expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).env).toEqual(env);
        if (process.platform !== 'win32') expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
      }
    },
    // Four real filesystem projections across startup, settings and authentication.
    15_000,
  );

  test.each(['full', 'minimal'] as const)(
    '%s sync separates all native role homes from changing project directories',
    mode => {
      const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-role-homes-'));
      temporaryDirectories.push(stateDir);
      const configPath = path.join(stateDir, 'openclaw.json');
      const projects = ['项目 A', '项目 B', '项目 C'].map(name => path.join(stateDir, name));
      for (const project of projects) fs.mkdirSync(project);
      let projectDir = projects[0];
      const projectRules = path.join(projectDir, 'AGENTS.md');
      const projectSoul = path.join(projectDir, 'SOUL.md');
      fs.writeFileSync(projectRules, 'Shared project rules');
      fs.writeFileSync(projectSoul, 'Existing main persona must not be moved or deleted');
      const roleRoot = path.join(stateDir, 'agent-workspaces');
      const mainHome = path.join(roleRoot, 'main');
      fs.mkdirSync(mainHome, { recursive: true });
      fs.writeFileSync(path.join(mainHome, 'SOUL.md'), 'Independent main persona');
      const appConfig =
        mode === 'full'
          ? {
              model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
              providers: {
                'custom-provider': {
                  enabled: true,
                  apiKey: 'test-secret',
                  baseUrl: 'https://custom.example.test/v1',
                  apiFormat: 'openai',
                  models: [{ id: 'custom-model' }],
                },
              },
            }
          : {};
      setStoreGetter(() => ({ get: () => appConfig }) as never);
      const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
        engineManager: {
          getConfigPath: () => configPath,
          getStateDir: () => stateDir,
          getDesiredVersion: () => '2026.9.6',
        },
        getCoworkConfig: () => ({
          workingDirectory: projectDir,
          executionMode: 'local',
          agentEngine: 'openclaw',
        }),
        getAgents: () =>
          ['main', 'research'].map(id => ({
            id,
            name: id,
            enabled: true,
            model: '',
            isDefault: id === 'main',
          })),
      } as never);
      const reasons = [
        'startup',
        'settings',
        BuiltinModelSyncReason.AuthLogin,
      ];
      const managedAgentIds = ['main', 'research'];
      const staleCwd = path.join(stateDir, 'legacy-project');
      const nativeCwd = path.join(stateDir, 'native-project');
      let previousEntries: unknown;
      for (const [index, reason] of reasons.entries()) {
        projectDir = projects[index];
        const existing = fs.existsSync(configPath)
          ? JSON.parse(fs.readFileSync(configPath, 'utf8'))
          : { gateway: { mode: 'local' }, agents: { defaults: {} } };
        existing.agents.defaults.skipBootstrap = false;
        if (reason !== 'settings') {
          existing.agents.entries ??= {};
          for (const id of managedAgentIds) {
            existing.agents.entries[id] = { ...existing.agents.entries[id], cwd: staleCwd };
          }
          existing.agents.entries.native = { cwd: nativeCwd };
        }
        fs.writeFileSync(configPath, JSON.stringify(existing));
        expect(sync.sync(reason).ok).toBe(true);
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        expect(config.agents.defaults.workspace).toBe(roleRoot);
        expect(config.agents.defaults.cwd).toBe(projectDir);
        expect(config.agents.defaults.skipBootstrap).toBe(true);
        for (const id of managedAgentIds) {
          expect(config.agents.entries[id]).toMatchObject({
            workspace: path.join(roleRoot, id),
          });
          expect(config.agents.entries[id]).not.toHaveProperty('cwd');
        }
        if (mode === 'minimal' || reason === BuiltinModelSyncReason.AuthLogin) {
          expect(config.agents.entries.native.cwd).toBe(nativeCwd);
        }
        if (reason === 'settings') {
          expect(config.agents.entries).toEqual(previousEntries);
        }
        previousEntries = config.agents.entries;
      }
      expect(fs.readFileSync(projectRules, 'utf8')).toBe('Shared project rules');
      expect(fs.readFileSync(projectSoul, 'utf8')).toBe(
        'Existing main persona must not be moved or deleted',
      );
      expect(fs.readFileSync(path.join(mainHome, 'SOUL.md'), 'utf8')).toBe(
        'Independent main persona',
      );
      expect(fs.existsSync(path.join(mainHome, 'AGENTS.md'))).toBe(false);
    },
  );

  test.each(
    ['full', 'minimal'].flatMap(mode =>
      ['allow', 'alsoAllow', 'emptyAllow'].map(policy => ({ mode, policy })),
    ),
  )(
    '$mode sync preserves Jev opt-in, SecretRefs and $policy across lifecycle changes',
    ({ mode, policy }) => {
      const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-jev-sync-'));
      temporaryDirectories.push(stateDir);
      const configPath = path.join(stateDir, 'openclaw.json');
      const appConfig =
        mode === 'full'
          ? {
              model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
              providers: {
                'custom-provider': {
                  enabled: true,
                  apiKey: 'test-secret',
                  baseUrl: 'https://custom.example.test/v1',
                  apiFormat: 'openai',
                  models: [{ id: 'custom-model' }],
                },
              },
            }
          : {};
      setStoreGetter(() => ({ get: () => appConfig }) as never);
      const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
        engineManager: {
          getConfigPath: () => configPath,
          getStateDir: () => stateDir,
          getDesiredVersion: () => '2026.9.6',
        },
        getCoworkConfig: () => ({
          workingDirectory: '',
          executionMode: 'local',
          agentEngine: 'openclaw',
        }),
        getAgents: () => [],
      } as never);
      expect(sync.sync('startup').ok).toBe(true);
      const readConfig = () => JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(readConfig().plugins.entries.typesafe).toEqual({ enabled: false });
      const source = {
        source: 'file',
        path: path.join(stateDir, 'extension-secrets.json'),
        mode: 'json',
      };
      const apiKey = { source: 'file', provider: 'justdo-extension-secrets', id: '/test-key' };
      for (const enabled of [true, false]) {
        const config = readConfig();
        config.plugins.entries.typesafe = {
          enabled,
          config: { apiKey, serviceUrl: 'http://localhost:8009' },
        };
        config.secrets = {
          ...(config.secrets ?? {}),
          providers: {
            ...(config.secrets?.providers ?? {}),
            'justdo-extension-secrets': source,
          },
        };
        delete config.tools.allow;
        delete config.tools.alsoAllow;
        config.tools[policy === 'emptyAllow' ? 'allow' : policy] =
          policy === 'emptyAllow' ? [] : ['operator-tool'];
        config.tools.deny = ['operator-denied-tool', 'decision_evaluate', 'skill_workshop', 'tts'];
        fs.writeFileSync(configPath, JSON.stringify(config));
        for (const reason of [
          'startup',
          'settings',
          BuiltinModelSyncReason.AuthLogin,
          BuiltinModelSyncReason.AuthLogout,
        ]) {
          expect(sync.sync(reason).ok).toBe(true);
          const saved = readConfig();
          expect(saved.plugins.entries.typesafe).toEqual({
            enabled,
            config: { apiKey, serviceUrl: 'http://localhost:8009' },
          });
          expect(saved.secrets.providers['justdo-extension-secrets']).toEqual(source);
          expect(saved.tools[policy === 'emptyAllow' ? 'alsoAllow' : policy]).toEqual(
            policy === 'emptyAllow'
              ? ['decision_evaluate']
              : ['operator-tool', 'decision_evaluate'],
          );
          expect(saved.tools[policy === 'allow' ? 'alsoAllow' : 'allow']).toBeUndefined();
          expect(saved.tools.deny).toEqual([...OPENCLAW_MANAGED_TOOL_DENY, 'computer']);
        }
      }
    },
    // Nine real filesystem projections exercise both opt-in states across the lifecycle.
    30_000,
  );

  test.each(['full', 'minimal'] as const)(
    '%s sync applies Code Mode changes across startup and auth refresh',
    mode => {
      const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-code-mode-sync-'));
      temporaryDirectories.push(stateDir);
      const configPath = path.join(stateDir, 'openclaw.json');
      const appConfig =
        mode === 'full'
          ? {
              model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
              providers: {
                'custom-provider': {
                  enabled: true,
                  apiKey: 'test-secret',
                  baseUrl: 'https://custom.example.test/v1',
                  apiFormat: 'openai',
                  models: [{ id: 'custom-model' }],
                },
              },
            }
          : {};
      setStoreGetter(() => ({ get: () => appConfig }) as never);
      const settings = createDefaultAgentRuntimeSettings();
      const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
        engineManager: {
          getConfigPath: () => configPath,
          getStateDir: () => stateDir,
          getDesiredVersion: () => '2026.9.6',
        },
        getCoworkConfig: () => ({
          workingDirectory: '',
          executionMode: 'local',
          agentEngine: 'openclaw',
        }),
        getAgentRuntimeSettings: () => settings,
        getAgents: () => [],
      } as never);
      fs.writeFileSync(
        configPath,
        JSON.stringify({ tools: { codeMode: { executor: 'node', timeoutMs: 20000 } } }),
      );
      for (const [activation, enabled] of [
        ['auto', 'auto'],
        ['on', true],
        ['off', false],
      ] as const) {
        settings.codeMode.mode = activation;
        for (const reason of [
          'startup',
          'agent-runtime-settings-change',
          BuiltinModelSyncReason.AuthLogin,
          BuiltinModelSyncReason.AuthLogout,
        ]) {
          expect(sync.sync(reason).ok).toBe(true);
          const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
          expect(config.tools.codeMode).toEqual({ enabled, executor: 'quickjs', timeoutMs: 20000 });
          expect(config.tools.exec.mode).toBe('ask');
          expect(config.tools.fs.workspaceOnly).toBe(true);
        }
      }
      expect(sync.sync('settings')).toMatchObject({ ok: true, configChanged: false });
    },
    // Thirteen real filesystem projections cover every activation and lifecycle combination.
    30_000,
  );

  test.each(['full', 'minimal'] as const)(
    '%s sync retains Gateway migration receipts across startup and auth changes',
    mode => {
      const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-migration-receipts-'));
      temporaryDirectories.push(stateDir);
      const configPath = path.join(stateDir, 'openclaw.json');
      const appConfig =
        mode === 'full'
          ? {
              model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
              providers: {
                'custom-provider': {
                  enabled: true,
                  apiKey: 'test-secret',
                  baseUrl: 'https://custom.example.test/v1',
                  apiFormat: 'openai',
                  models: [{ id: 'custom-model' }],
                },
              },
            }
          : {};
      setStoreGetter(() => ({ get: () => appConfig }) as never);
      const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
        engineManager: {
          getConfigPath: () => configPath,
          getStateDir: () => stateDir,
          getDesiredVersion: () => '2026.9.6',
        },
        getCoworkConfig: () => ({
          workingDirectory: '',
          executionMode: 'local',
          agentEngine: 'openclaw',
        }),
        getAgents: () => [],
      } as never);
      expect(sync.sync('startup').ok).toBe(true);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(Boolean(config.models.providers?.['custom-provider'])).toBe(mode === 'full');
      expect(config.meta.migrations.webhookListeners).toBe(true);
      const migrations = { modelPolicyAllowlist: true, utilityModelSeparation: true, webhookListeners: true,
        skillWorkshopPlugin: true };
      config.meta.migrations = migrations;
      fs.writeFileSync(configPath, JSON.stringify(config));

      for (const reason of [
        'startup',
        BuiltinModelSyncReason.AuthLogin,
        BuiltinModelSyncReason.AuthLogout,
        'settings',
      ]) {
        expect(sync.sync(reason).ok).toBe(true);
        expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).meta).toEqual({
          lastTouchedVersion: '2026.9.6',
          migrations,
        });
      }
      expect(sync.sync('settings')).toMatchObject({ ok: true, configChanged: false });
    },
    // Six real filesystem projections include the final idempotency check.
    15_000,
  );

  test.each(['full', 'minimal'] as const)(
    '%s sync refreshes local STT configuration without overriding speech extension toggles',
    mode => {
      const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-speech-toggle-sync-'));
      temporaryDirectories.push(stateDir);
      const configPath = path.join(stateDir, 'openclaw.json');
      const appConfig =
        mode === 'full'
          ? {
              model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
              providers: {
                'custom-provider': {
                  enabled: true,
                  apiKey: 'test-secret',
                  baseUrl: 'https://custom.example.test/v1',
                  apiFormat: 'openai',
                  models: [{ id: 'custom-model' }],
                },
              },
            }
          : {};
      setStoreGetter(() => ({ get: () => appConfig }) as never);
      let sttConfig = { command: 'sherpa.exe', args: ['--model=first.onnx'], modelId: 'first' };
      const outputState: { enabled: boolean; mode: 'local' | 'online' } = {
        enabled: true, mode: 'local',
      };
      const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
        engineManager: {
          getConfigPath: () => configPath,
          getStateDir: () => stateDir,
          getDesiredVersion: () => '2026.9.2',
        },
        getCoworkConfig: () => ({
          workingDirectory: '',
          executionMode: 'local',
          agentEngine: 'openclaw',
        }),
        getAgents: () => [],
        getLocalSttConfig: () => sttConfig,
        getLocalSpeechExtensionTtsConfig: () => ({
          providers: { 'tts-local-cli': { command: 'extension-tts.exe' } },
        }),
        getLocalTtsConfig: () => ({
          auto: 'off',
          provider: 'tts-local-cli',
          providers: { 'tts-local-cli': { command: 'sherpa-tts.exe' } },
        }),
        getSpeechOutputState: () => outputState,
      } as never);
      const readConfig = () => JSON.parse(fs.readFileSync(configPath, 'utf8'));

      fs.writeFileSync(configPath, JSON.stringify({
        plugins: { allow: ['openai'] },
        tts: {
          auto: 'off', provider: 'openai',
          providers: { openai: { baseUrl: 'https://speech.example.test/v1', model: 'online', speakerVoice: 'test-voice' } },
        },
      }));
      outputState.enabled = false;
      expect(sync.sync('settings').ok).toBe(true);
      expect(readConfig().tts).toMatchObject({
        provider: 'openai',
        providers: {
          openai: { model: 'online', speakerVoice: 'test-voice' },
          'tts-local-cli': { command: 'extension-tts.exe' },
        },
      });
      outputState.enabled = true;
      expect(sync.sync('settings').ok).toBe(true);
      let config = readConfig();
      // Assert that the public entry point exercised the intended provider branch.
      expect(Boolean(config.models.providers?.['custom-provider'])).toBe(mode === 'full');
      expect(config.plugins.entries['tts-local-cli']).toEqual({});
      expect(config.plugins.allow).not.toContain('tts-local-cli');
      expect(config.plugins.allow).not.toContain('stt-local-cli');
      for (const pluginId of ['tts-local-cli', 'stt-local-cli']) {
        expect(config.plugins.entries[pluginId] ?? {}).not.toHaveProperty('enabled');
        config.plugins.entries[pluginId] ??= {};
        config.plugins.entries[pluginId].enabled = false;
      }
      fs.writeFileSync(configPath, JSON.stringify(config));
      sttConfig = { command: 'new-sherpa.exe', args: ['--model=second.onnx'], modelId: 'second' };

      expect(sync.sync('local-speech-model-installed').ok).toBe(true);
      config = readConfig();
      expect(config.plugins.entries['stt-local-cli']).toEqual({
        enabled: false,
        config: sttConfig,
      });
      expect(config.plugins.entries['tts-local-cli'].enabled).toBe(false);
      for (const pluginId of ['tts-local-cli', 'stt-local-cli']) {
        config.plugins.entries[pluginId].enabled = true;
      }
      config.plugins.allow.push('tts-local-cli', 'stt-local-cli');
      fs.writeFileSync(configPath, JSON.stringify(config));

      expect(sync.sync('settings').ok).toBe(true);
      config = readConfig();
      expect(config.plugins.entries['stt-local-cli']).toEqual({ enabled: true, config: sttConfig });
      expect(config.plugins.entries['tts-local-cli'].enabled).toBe(true);

      for (const enabled of [false, true]) {
        for (const reason of [
          'settings', 'startup', 'local-speech-model-installed',
          BuiltinModelSyncReason.AuthLogin, BuiltinModelSyncReason.AuthLogout,
        ]) {
          outputState.enabled = enabled;
          outputState.mode = enabled ? 'local' : 'online';
          expect(sync.sync(reason).ok).toBe(true);
          config = readConfig();
          expect(config.tts).not.toHaveProperty('enabled');
          expect(config.tts.auto).toBe('off');
          expect(config.tts.providers['tts-local-cli']).toEqual({ command: 'extension-tts.exe' });
          for (const pluginId of ['tts-local-cli', 'stt-local-cli']) {
            expect(config.plugins.entries[pluginId].enabled).toBe(true);
          }
        }
      }
    },
    // Full/minimal projections exercise settings, model install and auth transitions.
    15_000,
  );

  test.each([
    BuiltinModelSyncReason.ManualRefresh,
    BuiltinModelSyncReason.AuthLogin,
  ])('removes old managed heartbeat fields in the no-model config for %s', reason => {
    const configPath = writeExistingBuiltinConfig();
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    existing.agents.defaults.heartbeat = { every: '0m' };
    existing.agents.entries.main.heartbeat = { every: '0m' };
    fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');

    expect(writeMinimalConfig(configPath, reason)).toMatchObject({ ok: true });

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults).not.toHaveProperty('heartbeat');
    expect(config.agents.entries.main).not.toHaveProperty('heartbeat');
  });

  test('writes a fail-closed native sandbox minimal config before model setup', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-sandbox-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');

    expect(
      writeMinimalConfig(
        configPath,
        'startup',
        'ask',
        BrowserMode.Isolated,
        [],
        createDefaultAgentRuntimeSettings(),
        null,
        'sandbox',
      ).ok,
    ).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults.sandbox).toEqual({
      mode: 'all',
      backend: 'mxc',
      scope: 'session',
      workspaceAccess: 'rw',
    });
    expect(config.tools.exec.host).toBe('sandbox');
    expect(config.tools.fs.workspaceOnly).toBe(true);
    expect(config.tools.sandbox).toEqual({
      tools: {
        alsoAllow: ['task_assistants', 'assistants_create', 'team_discussion', 'decision_evaluate'],
      },
    });
  });

  test('creates and updates independent roles before model setup', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-agents-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const agents = [
      { id: 'main', enabled: true, name: 'Main', isDefault: true },
      { id: 'research', enabled: true, name: 'Research', isDefault: false },
    ];
    expect(
      writeMinimalConfig(configPath, 'agent-profile-change', 'ask', BrowserMode.Isolated, agents)
        .ok,
    ).toBe(true);
    let config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.entries.research.workspace).toBe(
      path.join(directory, 'agent-workspaces', 'research'),
    );
    expect(config.agents.entries.research.model).toBeUndefined();
    agents[0].isDefault = false;
    agents[1].isDefault = true;
    agents[1].name = 'Reviewer';
    expect(
      writeMinimalConfig(configPath, 'agent-profile-change', 'ask', BrowserMode.Isolated, agents)
        .ok,
    ).toBe(true);
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.entries.research).toMatchObject({ identity: { name: 'Reviewer' } });
    expect(config.agents.entries.main.identity.name).toBe('Main');
  });

  test('writes the managed checkpoint compaction policy before model setup', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-compaction-config-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    fs.writeFileSync(configPath, JSON.stringify({ agents: { defaults: { compaction: {
      mode: 'safeguard', recentTurnsPreserve: 1, midTurnPrecheck: { enabled: true }, maxSummaryChars: 4000,
    } } } }));

    const result = writeMinimalConfig(configPath, BuiltinModelSyncReason.ManualRefresh);

    expect(result.ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.agents.defaults.compaction).toEqual({
      timeoutSeconds: 30 * 60,
      keepRecentTokens: 8_000,
      memoryFlush: {
        enabled: false,
      },
    });
    expect(config.agents.defaults.modelSelectionScope).toBe('session');
  });

  test('projects offline TTS assets without enabling the local speech extension', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-tts-config-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const tts = {
      auto: 'off',
      provider: 'tts-local-cli',
      providers: { 'tts-local-cli': { command: 'sherpa-onnx-offline-tts' } },
    };

    expect(
      writeMinimalConfig(
        configPath,
        BuiltinModelSyncReason.ManualRefresh,
        'ask',
        BrowserMode.Isolated,
        [],
        createDefaultAgentRuntimeSettings(),
        tts,
      ),
    ).toMatchObject({ ok: true });

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.tts).toEqual({
      auto: 'off', provider: tts.provider, providers: tts.providers,
    });
    expect(config.plugins.entries['tts-local-cli']).toEqual({});
    expect(config.plugins.allow).toContain('tts-local-cli');
  });

  test('projects Agent and SubAgent runtime controls before model setup', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-runtime-config-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const runtimeSettings = createDefaultAgentRuntimeSettings();
    runtimeSettings.swarm = {
      enabled: false,
      maxConcurrent: 12,
      maxChildrenPerGroup: 25,
      maxTotalPerGroup: 100,
    };
    runtimeSettings.agent.runTimeoutSeconds = 5400;
    runtimeSettings.agent.maxConcurrent = 6;
    runtimeSettings.subagents.archiveAfterMinutes = 1440;
    runtimeSettings.subagents.maxSpawnDepth = 5;

    expect(
      writeMinimalConfig(
        configPath,
        BuiltinModelSyncReason.ManualRefresh,
        'ask',
        BrowserMode.Isolated,
        [],
        runtimeSettings,
      ),
    ).toMatchObject({ ok: true });

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.tools.swarm).toEqual(runtimeSettings.swarm);
    expect(config.agents.defaults.timeoutSeconds).toBe(5400);
    expect(config.agents.defaults.maxConcurrent).toBe(6);
    expect(config.agents.defaults.subagents).toMatchObject({
      archiveAfterMinutes: 1440,
      maxSpawnDepth: 5,
    });
    expect(config.agents.defaults.subagents).not.toHaveProperty('delegationMode');
  });

  test('writes the configured MCP request timeout before model setup', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-mcp-config-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const runtimeSettings = createDefaultAgentRuntimeSettings();
    runtimeSettings.mcp.requestTimeoutSeconds = 300;
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getDesiredVersion: () => '2026.6.11',
        getStateDir: () => directory,
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'ask',
      }),
      getAgentRuntimeSettings: () => runtimeSettings,
      getMcpServers: () => [
        {
          id: 'docs-id',
          name: 'docs',
          description: '',
          enabled: true,
          transportType: 'http',
          url: 'https://example.com/mcp',
          isBuiltIn: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    } as never);

    const result = (
      sync as unknown as {
        writeMinimalConfig: (path: string, reason: string) => OpenClawConfigSyncResult;
      }
    ).writeMinimalConfig(configPath, BuiltinModelSyncReason.ManualRefresh);

    expect(result.ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.mcp.servers.docs).toMatchObject({
      requestTimeoutMs: 300_000,
      url: 'https://example.com/mcp',
    });
  });

  test('updates and removes the main Agent thinking default in an existing minimal config', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-thinking-config-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const configured = createDefaultAgentRuntimeSettings();
    configured.agent.thinking = 'high';

    expect(
      writeMinimalConfig(
        configPath,
        BuiltinModelSyncReason.ManualRefresh,
        'ask',
        BrowserMode.Isolated,
        [],
        configured,
      ).ok,
    ).toBe(true);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).agents.defaults.thinkingDefault).toBe(
      'high',
    );

    expect(writeMinimalConfig(configPath, BuiltinModelSyncReason.ManualRefresh).ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).agents.defaults).not.toHaveProperty(
      'thinkingDefault',
    );
  });

  test('withdraws the final application model while preserving native routes and fallbacks', () => {
    const external = {
      api: 'openai-completions', apiKey: 'fixture-native-key', baseUrl: 'https://native.example.test/v1',
      models: [{ id: 'native-model' }],
    };
    const managed = {
      ...external,
      apiKey: { source: 'file', provider: providerSecretFile.MANAGED_PROVIDER_SECRET_SOURCE, id: '/internal' },
    };
    const { configPath, sync } = createConfigurationFixture(false, 'local', {
      models: { providers: { internal: managed, native: external } },
      agents: {
        defaults: { model: { primary: 'internal/native-model' } },
        entries: {
          main: { model: 'internal/native-model' },
          reviewer: { model: { primary: ' Internal /native-model ', fallbacks: ['native/native-model'] } },
          acp: { runtime: { type: 'acp' }, model: 'internal/native-model' },
        },
      },
    });

    expect(sync.sync('app-config-change', undefined, undefined, {
      retiredLanguageProviderIds: new Set(['internal', 'native']),
    })).toMatchObject({ ok: true, configChanged: true });

    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(saved.models.providers).toEqual({ native: external });
    expect(saved.agents.defaults).not.toHaveProperty('model');
    expect(saved.agents.entries.main).not.toHaveProperty('model');
    expect(saved.agents.entries.reviewer.model.primary).toBe('native/native-model');
    expect(saved.agents.entries.acp.model).toBe('internal/native-model');
  });

  test('minimal config uses a restricted fallback before model setup', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-policy-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');

    const result = writeMinimalConfig(configPath, 'startup');

    expect(result.ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.tools.fs.mode).toBeUndefined();
    expect(config.tools.fs.workspaceOnly).toBe(true);
    expect(config.tools.exec.mode).toBe('ask');
    expect(config.tools.sessions).toEqual({ visibility: 'tree' });
    expect(config.agents.defaults.systemAgent).toEqual({ agentId: 'main' });
    expect(config.agents.defaults.modelSelectionScope).toBe('session');
    expect(config.session).toEqual({
      dmScope: 'per-account-channel-peer',
      reset: { mode: 'none' },
      maintenance: {
        mode: 'enforce',
        pruneAfter: '365d',
        maxEntries: 500,
        coldStorage: { enabled: false },
      },
    });
  });

  test('writes the selected session visibility before model setup', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-session-visibility-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const runtimeSettings = createDefaultAgentRuntimeSettings();
    runtimeSettings.sessions.visibility = 'agent';

    const result = writeMinimalConfig(
      configPath,
      BuiltinModelSyncReason.ManualRefresh,
      'ask',
      BrowserMode.Isolated,
      [],
      runtimeSettings,
    );

    expect(result.ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).tools.sessions).toEqual({
      visibility: 'agent',
    });
  });

  test('updates the selected session visibility in an existing minimal config', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'justdo-minimal-session-visibility-update-'),
    );
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const runtimeSettings = createDefaultAgentRuntimeSettings();

    expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).tools.sessions).toEqual({
      visibility: 'tree',
    });

    runtimeSettings.sessions.visibility = 'self';
    expect(
      writeMinimalConfig(
        configPath,
        BuiltinModelSyncReason.CoworkConfigChange,
        'ask',
        BrowserMode.Isolated,
        [],
        runtimeSettings,
      ).ok,
    ).toBe(true);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).tools.sessions).toEqual({
      visibility: 'self',
    });
  });

  test('writes the AskUserQuestion timeout without callback transport and disables native ask_user', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-ask-user-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const runtimeSettings = createDefaultAgentRuntimeSettings();
    runtimeSettings.askUserQuestion.timeoutMinutes = 45;
    runtimeSettings.automation.approvalTimeoutMinutes = 10;

    expect(
      writeMinimalConfig(
        configPath,
        BuiltinModelSyncReason.CoworkConfigChange,
        'ask',
        BrowserMode.Isolated,
        [],
        runtimeSettings,
      ).ok,
    ).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries['ask-user-question']).toEqual({
      enabled: true,
      config: { timeoutMinutes: 45 },
    });
    expect(config.plugins.entries['automation-permission']).toEqual({
      enabled: true,
      config: {
        approvalTimeoutMinutes: 10,
      },
    });
    expect(config.tools.deny).toContain('ask_user');
    expect(JSON.stringify(config.plugins.entries['ask-user-question'])).not.toContain('callback');
    expect(JSON.stringify(config.plugins.entries['ask-user-question'])).not.toContain('secret');
  });

  test('publishes retry limits and preserves Runtime Services settings and hook denial', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-retry-projection-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const runtimeServices = existing.plugins.entries['runtime-services'];
    expect(runtimeServices.hooks).toMatchObject({ allowConversationAccess: true, allowModelRequest: true });
    expect(runtimeServices.config.modelRequestMaxRetries).toBe(20);
    expect(runtimeServices.config.toolCallRecoveryMaxRetries).toBe(5);
    const replySpeech = { baseUrl: 'http://127.0.0.1:8800/v1', model: 'test-voice', speakerVoice: 'fixture' };
    runtimeServices.config.replySpeech = replySpeech;
    runtimeServices.hooks.allowModelRequest = false;
    fs.writeFileSync(configPath, JSON.stringify(existing));

    const settings = createDefaultAgentRuntimeSettings();
    settings.automaticErrorRetry.maxContinuations = 50;
    settings.toolCallRecovery.maxRetries = 0;
    expect(writeMinimalConfig(configPath, 'agent-runtime-settings-change', 'ask', BrowserMode.Isolated, [], settings).ok)
      .toBe(true);

    const updated = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(updated.plugins.entries['runtime-services']).toEqual({
      ...runtimeServices,
      config: { modelRequestMaxRetries: 50, toolCallRecoveryMaxRetries: 0, replySpeech },
    });
  });

  test('a second no-model sync restores AskUserQuestion and removes unavailable plugins', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-policy-switch-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const installedExtensionDir = path.join(directory, 'extensions', 'ask-user-question');
    fs.mkdirSync(installedExtensionDir, { recursive: true });
    fs.writeFileSync(
      path.join(installedExtensionDir, 'openclaw.plugin.json'),
      JSON.stringify({ id: 'ask-user-question' }),
      'utf8',
    );

    expect(writeMinimalConfig(configPath, 'startup', 'ask').ok).toBe(true);
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    existing.plugins.enabled = false;
    existing.plugins.entries['unavailable-extension'] = { enabled: true };
    existing.plugins.entries['ask-user-question'] = { enabled: true };
    existing.plugins.allow = ['custom-plugin', 'ask-user-question', 'unavailable-extension'];
    existing.plugins.deny = ['other-unavailable-extension'];
    fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');

    const result = writeMinimalConfig(configPath, 'cowork-config-change', 'full');

    expect(result.ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.tools.exec.mode).toBe('ask');
    expect(config.tools.fs.workspaceOnly).toBe(true);
    expect(config.plugins.enabled).toBe(true);
    expect([...config.plugins.allow].sort()).toEqual([
      'ask-user-question',
      'workboard',
      'agent-team',
      'smart-canvas',
      'optional-editor',
      'swarm-workflow',
      'typesafe',
      'memory-core',
      'browser',
      'openai',
      'code-mode-quickjs',
      'acpx',
      'automation-permission',
      'runtime-services',
      'mxc',
    ].sort());
    expect(config.plugins.deny).toBeUndefined();
    expect(config.plugins.entries['ask-user-question']).toEqual({
      enabled: true,
      config: { timeoutMinutes: 10 },
    });
    expect(config.plugins.entries['unavailable-extension']).toBeUndefined();
    expect(config.plugins.entries.browser).toEqual({ enabled: false });
    expect(config.plugins.entries['browser-control']).toMatchObject({ enabled: true });
  });

  test('preserves discoverable custom plugins while removing stale registrations', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-plugin-inventory-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const externalPluginDir = path.join(directory, 'external-plugin');
    const workspacePluginDir = path.join(
      directory,
      'workspace',
      '.openclaw',
      'extensions',
      'workspace-plugin',
    );
    const agentWorkspacePluginDir = path.join(
      directory,
      'workspace',
      'worker_one',
      '.openclaw',
      'extensions',
      'agent-workspace-plugin',
    );
    fs.mkdirSync(externalPluginDir);
    fs.mkdirSync(workspacePluginDir, { recursive: true });
    fs.mkdirSync(agentWorkspacePluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(externalPluginDir, 'openclaw.plugin.json'),
      JSON.stringify({ id: 'external-plugin' }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(workspacePluginDir, 'openclaw.plugin.json'),
      JSON.stringify({ id: 'workspace-plugin' }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(agentWorkspacePluginDir, 'openclaw.plugin.json'),
      JSON.stringify({ id: 'agent-workspace-plugin' }),
      'utf8',
    );

    const agents = [{ id: 'Worker_ONE', enabled: true }];
    expect(writeMinimalConfig(configPath, 'startup', 'ask', BrowserMode.Isolated, agents).ok).toBe(
      true,
    );
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    existing.plugins.load = { paths: [externalPluginDir] };
    existing.plugins.entries['external-plugin'] = { enabled: false };
    existing.plugins.entries['workspace-plugin'] = { enabled: true };
    existing.plugins.entries['agent-workspace-plugin'] = { enabled: true };
    existing.plugins.entries['removed-plugin'] = { enabled: true };
    existing.plugins.allow = [
      'external-plugin',
      'workspace-plugin',
      'agent-workspace-plugin',
      'removed-plugin',
    ];
    existing.plugins.deny = ['removed-plugin'];
    fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');

    setStoreGetter(() => ({ get: () => ({}) }) as never);
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => directory,
        getDesiredVersion: () => '2026.6.11',
      },
      getCoworkConfig: () => ({
        workingDirectory: path.join(directory, 'workspace'),
        executionMode: 'local',
        agentEngine: 'openclaw',
        permissionMode: 'ask',
      }),
      getBrowserMode: () => BrowserMode.Isolated,
      getAgents: () => agents.map(agent => ({ ...agent, model: '' })),
    } as never);
    const workspaceInventory = await sync.prepareWorkspaceExtensionInventory();
    expect(sync.sync('cowork-config-change', new Set(), new Set(), {
      workspaceInventory,
    }).ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.load).toEqual({ paths: [externalPluginDir] });
    expect(config.plugins.entries['external-plugin']).toEqual({ enabled: false });
    expect(config.plugins.entries['workspace-plugin']).toEqual({ enabled: true });
    expect(config.plugins.entries['agent-workspace-plugin']).toEqual({ enabled: true });
    expect(config.plugins.entries['removed-plugin']).toBeUndefined();
    expect([...config.plugins.allow].sort()).toEqual([
      'external-plugin',
      'workspace-plugin',
      'agent-workspace-plugin',
      'workboard',
      'agent-team',
      'smart-canvas',
      'optional-editor',
      'swarm-workflow',
      'typesafe',
      'memory-core',
      'browser',
      'openai',
      'code-mode-quickjs',
      'acpx',
      'ask-user-question',
      'automation-permission',
      'runtime-services',
      'mxc',
    ].sort());
    expect(config.plugins.deny).toBeUndefined();
  });

  test('skips cleanup when an installed extension candidate cannot be inventoried', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-plugin-fail-safe-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');

    expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);
    const opaqueExtensionDir = path.join(directory, 'extensions', 'opaque-extension');
    fs.mkdirSync(opaqueExtensionDir, { recursive: true });
    fs.writeFileSync(path.join(opaqueExtensionDir, 'package.json'), '{}', 'utf8');
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    existing.plugins.entries['unverified-plugin'] = { enabled: false };
    existing.plugins.allow = ['unverified-plugin'];
    fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');

    expect(writeMinimalConfig(configPath, 'cowork-config-change').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries['unverified-plugin']).toEqual({ enabled: false });
    expect(config.plugins.allow).toContain('unverified-plugin');
  });

  test('preserves a native extension using a direct load path', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-compatible-plugin-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const bundleDir = path.join(directory, 'compatible-bundle');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(
      path.join(bundleDir, 'openclaw.plugin.json'),
      JSON.stringify({ id: 'compatible-plugin' }),
      'utf8',
    );

    expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    existing.plugins.load = { paths: [bundleDir] };
    existing.plugins.entries['compatible-plugin'] = { enabled: true };
    existing.plugins.allow = ['compatible-plugin'];
    fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');

    expect(writeMinimalConfig(configPath, 'cowork-config-change').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries['compatible-plugin']).toEqual({ enabled: true });
    expect(config.plugins.allow).toContain('compatible-plugin');
  });

  test.each(['missing', 'malformed'] as const)(
    'minimal startup enables the app provider while keeping the legacy Chrome profile from %s config',
    prior => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-startup-projection-'));
      temporaryDirectories.push(directory);
      const configPath = path.join(directory, 'openclaw.json');
      if (prior === 'malformed') fs.writeFileSync(configPath, '{invalid');
      expect(writeMinimalConfig(configPath, 'startup', 'ask', BrowserMode.Extension).ok).toBe(true);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.browser.defaultProfile).toBe('chrome');
      expect(config.browser.profiles.chrome.driver).toBe('extension');
      expect(config.browser.profiles.user).toBeUndefined();
      expect(config.plugins.entries.browser).toEqual({ enabled: false });
      expect(config.plugins.entries['browser-control']).toEqual({ enabled: true });
      expect(config.tools.deny).not.toContain('browser');
    },
  );

  test('keeps a custom Chrome profile while replacing incompatible settings on the managed relay', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-profile-startup-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const work = { cdpPort: 19001 };
    fs.writeFileSync(configPath, JSON.stringify({
      browser: { profiles: { work, chrome: { cdpUrl: 'http://127.0.0.1:19002' } } },
    }));

    expect(writeMinimalConfig(configPath, 'startup', 'ask', BrowserMode.Extension).ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.browser.profiles.work).toEqual(work);
    expect(config.browser.profiles.chrome).toEqual({ driver: 'extension' });
  });

  test.each([
    { configured: true, legacyBrowserPolicy: 'browser' },
    { configured: false, legacyBrowserPolicy: 'group:openclaw' },
    { configured: false, legacyBrowserPolicy: undefined },
  ])(
    'preserves the browser control toggle and native profiles on startup and auth sync (configured=$configured, policy=$legacyBrowserPolicy)',
    ({ configured, legacyBrowserPolicy }) => {
      const customProfiles = {
        work: { cdpPort: 19001 },
        user: {
          driver: 'existing-session',
          attachOnly: true,
          mcpCommand: 'company-browser-launcher',
          mcpArgs: ['--autoConnect'],
        },
      };
      const fixture = createConfigurationFixture(configured, 'local', {
        browser: { defaultProfile: 'user', profiles: customProfiles },
        plugins: { entries: { browser: { enabled: true }, 'browser-control': { enabled: false } } },
        tools: legacyBrowserPolicy
          ? { allow: ['read', legacyBrowserPolicy], deny: [legacyBrowserPolicy] }
          : { allow: ['read'] },
      });
      for (const enabled of [false, true]) {
        const edited = fixture.read();
        edited.plugins.entries['browser-control'].enabled = enabled;
        fs.writeFileSync(fixture.configPath, JSON.stringify(edited));

        for (const reason of ['startup', BuiltinModelSyncReason.AuthLogin]) {
          expect(fixture.sync.sync(reason).ok).toBe(true);
          const config = fixture.read();
          expect(config.browser).toMatchObject({
            enabled: true,
            defaultProfile: 'user',
            extensionRelay: { allowLegacyAuth: false },
            profiles: customProfiles,
          });
          expect(config.plugins.entries.browser).toEqual({ enabled: false });
          expect(config.plugins.entries['browser-control']).toEqual({ enabled });
          const originalBrowserRules = legacyBrowserPolicy ? [legacyBrowserPolicy] : [];
          expect(config.tools.allow).toEqual(['read', ...originalBrowserRules, 'decision_evaluate']);
          expect(config.tools.deny).toEqual([
            ...OPENCLAW_MANAGED_TOOL_DENY, ...originalBrowserRules, 'computer',
          ]);
        }
      }
    },
  );

  test.each([true, false])(
    'carries the retired app browser grant to Browser Control (configured=%s)',
    configured => {
      for (const reason of ['startup', BuiltinModelSyncReason.AuthLogin]) {
        const fixture = createConfigurationFixture(configured, 'local', {
          plugins: {
            allow: ['browser', 'embedded-browser', 'agent-team'],
            deny: ['agent-team'],
            entries: { browser: { enabled: false }, 'embedded-browser': { enabled: true } },
          },
        });

        expect(fixture.sync.sync(reason).ok).toBe(true);
        const { plugins } = fixture.read();
        expect(plugins.allow).toEqual(expect.arrayContaining(['browser-control', 'agent-team']));
        expect(plugins.allow).not.toContain('embedded-browser');
        expect(plugins.entries).not.toHaveProperty('embedded-browser');
        expect(plugins.entries['browser-control']).toEqual({ enabled: true });
        expect(plugins.entries.browser).toEqual({ enabled: false });
        expect(plugins.deny).toEqual(['agent-team']);
      }
    },
  );

  test.each([['agent-team', true], ['browser', false]] as const)(
    'keeps Browser Control excluded by an existing allowlist for %s',
    (id, browserAvailable) => {
      optionalInventory.browserAvailable = browserAvailable;
      for (const configured of [true, false]) {
        const fixture = createConfigurationFixture(configured, 'local', { plugins: { allow: [id] } });
        for (const reason of ['startup', BuiltinModelSyncReason.AuthLogin]) {
          expect(fixture.sync.sync(reason).ok).toBe(true);
          const { plugins } = fixture.read();
          if (browserAvailable) expect(plugins.allow).toContain(id);
          else expect(plugins.allow).not.toContain(id);
          expect(plugins.allow).not.toContain('browser-control');
        }
      }
    },
  );

  test('keeps a legacy browser deny effective after replacing the app plugin', () => {
    const fixture = createConfigurationFixture(true, 'local', {
      plugins: { deny: ['embedded-browser', 'agent-team'] },
    });

    expect(fixture.sync.sync('startup').ok).toBe(true);

    expect(fixture.read().plugins.deny).toEqual(['agent-team', 'browser-control']);
  });

  test('keeps the replacement disabled when the old app browser was explicitly disabled', () => {
    const fixture = createConfigurationFixture(true, 'local', {
      plugins: { entries: { 'embedded-browser': { enabled: false } } },
    });

    expect(fixture.sync.sync(BuiltinModelSyncReason.AuthLogin).ok).toBe(true);

    expect(fixture.read().plugins.entries['browser-control']).toEqual({ enabled: false });
  });

  test('preserves Browser Control policy written with a noncanonical plugin ID', () => {
    const browserPolicyId = ' Browser-Control ';
    const fixture = createConfigurationFixture(true, 'local', {
      plugins: {
        allow: ['agent-team', browserPolicyId],
        deny: [browserPolicyId],
        entries: { [browserPolicyId]: { enabled: false } },
      },
    });

    for (const reason of ['startup', BuiltinModelSyncReason.AuthLogin]) {
      expect(fixture.sync.sync(reason).ok).toBe(true);
      const { plugins } = fixture.read();
      expect(plugins.allow).toContain(browserPolicyId);
      expect(plugins.allow).not.toContain('browser-control');
      expect(plugins.deny).toContain(browserPolicyId);
      expect(plugins.entries[browserPolicyId]).toEqual({ enabled: false });
      expect(plugins.entries['browser-control']).toBeUndefined();
    }
  });

  test.each([true, false])(
    'lets included configuration own the browser control toggle (configured=%s)',
    configured => {
      const fixture = createConfigurationFixture(configured, 'local', {
        plugins: { entries: { $include: 'extensions.json' } },
      });
      const includedPath = path.join(fixture.stateDir, 'extensions.json');
      fs.writeFileSync(includedPath, JSON.stringify({ 'browser-control': { enabled: false } }));

      for (const reason of ['startup', BuiltinModelSyncReason.AuthLogin]) {
        expect(fixture.sync.sync(reason).ok).toBe(true);
        const { plugins } = fixture.read();
        expect(plugins.entries.$include).toBe('extensions.json');
        expect(plugins.entries['browser-control']).toBeUndefined();
        expect(plugins.entries.browser).toEqual({ enabled: false });
      }
      expect(JSON.parse(fs.readFileSync(includedPath, 'utf8'))).toEqual({
        'browser-control': { enabled: false },
      });
    },
  );

  test.each([true, false])(
    'publishes ordinary Gateway config when Browser Control is unavailable (configured=%s)',
    configured => {
      optionalInventory.browserAvailable = false;
      optionalInventory.browserControlAvailable = false;
      const fixture = createConfigurationFixture(configured);

      for (const reason of ['startup', BuiltinModelSyncReason.AuthLogin]) {
        expect(fixture.sync.sync(reason).ok).toBe(true);
        const config = fixture.read();
        expect(config.gateway.mode).toBe('local');
        expect(config.plugins.entries).toMatchObject({ 'runtime-services': { enabled: true } });
        expect(config.plugins.entries).not.toHaveProperty('browser-control');
        expect(config.plugins.entries).not.toHaveProperty('browser');
        if (configured) expect(config.agents.defaults.model.primary).toBe('internal/internal-model');
      }
    },
  );

  test.each([true, false])(
    'keeps the Browser Control policy when a missing bundle is restored (configured=%s)',
    configured => {
      const fixture = createConfigurationFixture(configured, 'local', {
        plugins: {
          entries: { 'browser-control': { enabled: false } },
          allow: ['agent-team', 'browser-control'],
          deny: ['browser-control'],
        },
      });

      for (const available of [true, false, true]) {
        optionalInventory.browserControlAvailable = available;
        for (const reason of ['startup', BuiltinModelSyncReason.AuthLogin]) {
          expect(fixture.sync.sync(reason).ok).toBe(true);
          const { plugins } = fixture.read();
          expect(plugins.entries['browser-control']).toEqual({ enabled: false });
          expect(plugins.allow).toContain('browser-control');
          expect(plugins.deny).toContain('browser-control');
        }
      }
    },
  );

  test.each([true, false])(
    'removes stale upstream browser plugin policy when the runtime omits it (configured=%s)',
    configured => {
      optionalInventory.browserAvailable = false;
      const existing = {
        browser: { profiles: { custom: { cdpPort: 19001 } } },
        plugins: {
          allow: ['Browser ', 'browser-control', 'agent-team'],
          deny: [' BROWSER', 'agent-team'],
          entries: {
            'Browser ': { enabled: false },
            'browser-control': { enabled: false },
            'agent-team': { enabled: false },
          },
        },
      };
      const fixture = createConfigurationFixture(configured, 'local', existing);

      for (const reason of [BuiltinModelSyncReason.AuthLogin, 'startup']) {
        expect(fixture.sync.sync(reason).ok).toBe(true);
        const config = fixture.read();
        expect(config.plugins.allow).toContain('agent-team');
        expect(config.plugins.allow).toContain('browser-control');
        expect(config.plugins.allow.some((id: string) => id.trim().toLowerCase() === 'browser')).toBe(false);
        expect(config.plugins.deny).toEqual(['agent-team']);
        expect(config.plugins.entries).toMatchObject({
          'browser-control': { enabled: false },
          'agent-team': { enabled: false },
        });
        expect(config.plugins.entries).not.toHaveProperty('Browser ');
        expect(config.plugins.entries).not.toHaveProperty('browser');
        expect(config.browser.profiles.custom).toEqual({ cdpPort: 19001 });
      }
    },
  );

  test('minimal startup defaults skill automation off and preserves an explicit opt-in on subsequent sync', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-skill-default-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.skills).not.toHaveProperty('workshop');
    const workshop = config.plugins.entries['skill-workshop'].config;
    expect(workshop.autonomous.mode).toBe('off');
    workshop.autonomous.mode = 'auto';
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf8');
    expect(writeMinimalConfig(configPath, BuiltinModelSyncReason.ManualRefresh).ok).toBe(true);
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(saved.plugins.entries['skill-workshop'].config.autonomous.mode).toBe('auto');
  });

  test.each([undefined, 'off', 'auto', 'propose'])(
    'logout preserves the explicitly authored skill mode (%s)',
    mode => {
      const configPath = writeExistingBuiltinConfig();
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      config.skills = { workshop: { autonomous: mode ? { mode } : {} } };
      fs.writeFileSync(configPath, JSON.stringify(config), 'utf8');
      expect(writeMinimalConfig(configPath, BuiltinModelSyncReason.AuthLogout).ok).toBe(true);
      const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(saved.skills).not.toHaveProperty('workshop');
      expect(saved.plugins.entries['skill-workshop'].config.autonomous.mode).toBe(mode ?? 'off');
    },
  );

  test('minimal config explicitly trusts extensions installed in app-managed state', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-minimal-plugin-trust-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    const extensionDir = path.join(directory, 'extensions', 'justdo-skill-only-example');
    fs.mkdirSync(extensionDir, { recursive: true });
    fs.writeFileSync(
      path.join(extensionDir, 'openclaw.plugin.json'),
      "{ id: 'justdo-skill-only-example', // JSON5 manifest\n}",
      'utf8',
    );

    expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect([...config.plugins.allow].sort()).toEqual([
      'justdo-skill-only-example',
      'skill-workshop',
      'workboard',
      'agent-team',
      'smart-canvas',
      'optional-editor',
      'swarm-workflow',
      'typesafe',
      'memory-core',
      'browser',
      'openai',
      'code-mode-quickjs',
      'acpx',
      'ask-user-question',
      'automation-permission',
      'runtime-services',
      'browser-control',
      'mxc',
      'stt-local-cli',
      'tts-local-cli',
    ].sort());
    expect(config.plugins.entries.browser).toEqual({ enabled: false });
    expect(config.plugins.bundledDiscovery).toBeUndefined();
  });

  test.each([false, true])(
    'a no-model sync defaults Workboard off and preserves explicit enabled=%s',
    enabled => {
      const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'justdo-minimal-workboard-disabled-'),
      );
      temporaryDirectories.push(directory);
      const configPath = path.join(directory, 'openclaw.json');
      expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);
      const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(existing.plugins.entries.workboard).toEqual({ enabled: false });
      existing.plugins.entries.workboard = { enabled };
      fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');

      expect(writeMinimalConfig(configPath, BuiltinModelSyncReason.CoworkConfigChange).ok).toBe(
        true,
      );
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).plugins.entries.workboard).toEqual({
        enabled,
      });
      expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).plugins.entries.workboard).toEqual({
        enabled,
      });
    },
  );

  test('logout removes only built-in authentication and model references', () => {
    const configPath = writeExistingBuiltinConfig();
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    existing.memory = {
      citations: 'off',
      search: {
        enabled: true, provider: 'runtime-services',
        remote: { apiKey: buildBuiltinModelSecretRef('X-ACCESS-JWT') },
      },
    };
    existing.mcp = { servers: { custom: { command: 'node', args: ['server.cjs'] } } };
    existing.tools = { exec: { mode: 'ask', host: 'gateway' } };
    existing.session = { maintenance: { maxEntries: 20 } };
    existing.plugins.entries['runtime-services'] = { enabled: true, config: { replySpeech: { enabled: true } } };
    existing.plugins.entries.custom_plugin.config.label = 'Example mentioning justdo_login';
    existing.agents.defaults.subagents.model = 'builtin_models/chat-model';
    existing.agents.defaults.models = {
      'builtin_models/chat-model': {},
      'custom-provider/custom-model': { alias: 'custom' },
    };
    fs.writeFileSync(configPath, JSON.stringify(existing));

    const result = writeMinimalConfig(configPath, BuiltinModelSyncReason.AuthLogout);

    expect(result).toMatchObject({ ok: true, configChanged: true });
    const expected = structuredClone(existing);
    delete expected.models.providers;
    delete expected.agents.defaults.model;
    delete expected.agents.entries.main.model;
    delete expected.agents.defaults.models['builtin_models/chat-model'];
    delete expected.agents.defaults.subagents.model;
    delete expected.secrets.providers.justdo_login;
    expected.memory.search = { enabled: false };
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(expected);
    expect(writeMinimalConfig(configPath, BuiltinModelSyncReason.AuthLogout)).toMatchObject({
      ok: true, configChanged: false,
    });
  });

  test('withdraws the built-in configuration even when the credential snapshot is locked', () => {
    const configPath = writeExistingBuiltinConfig();
    const credentials = path.join(path.dirname(configPath), 'credentials');
    fs.mkdirSync(credentials);
    const snapshot = path.join(credentials, 'credentials.json');
    fs.writeFileSync(snapshot, 'synthetic snapshot');
    const unlink = fs.unlinkSync;
    vi.spyOn(fs, 'unlinkSync').mockImplementation(file => {
      if (file === snapshot) throw Object.assign(new Error('fixture lock'), { code: 'EPERM' });
      unlink(file);
    });

    expect(writeMinimalConfig(configPath, BuiltinModelSyncReason.AuthLogout)).toMatchObject({
      ok: false, configChanged: true, error: 'Failed to revoke the built-in model credential snapshot.',
    });
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers).toBeUndefined();
    expect(config.secrets.providers).not.toHaveProperty('justdo_login');
  });

  test('withdraws expired access on a built-in-only minimal sync and preserves unrelated configuration', () => {
    setActiveJwt();
    const { expiresAt } = getActiveBuiltinModelCredential()!;
    const configPath = writeExistingBuiltinConfig();
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    existing.models.providers.builtin_models.apiKey = { source: 'exec', provider: 'justdo_login', id: 'X-ACCESS-JWT' };
    existing.models.catalogRefresh = { enabled: true };
    fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');
    vi.spyOn(Date, 'now').mockReturnValue((expiresAt - BUILTIN_TOKEN_MIN_REMAINING_SECONDS) * 1000);

    const result = writeMinimalConfig(configPath, BuiltinModelSyncReason.ManualRefresh);

    expect(result.ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers).toBeUndefined();
    expect(config.secrets.providers).not.toHaveProperty('justdo_login');
    expect(config.customFeature).toEqual(existing.customFeature);
    expect(config.models.catalogRefresh).toEqual({ enabled: false });
    expect(config.agents.defaults.compaction).toMatchObject({ keepRecentTokens: 8_000 });
    expect(config.agents.defaults.modelSelectionScope).toBe('session');
    expect(config.agents.defaults.subagents).toMatchObject({
      allowAgents: ['worker'],
      announceTimeoutMs: 90_000,
      requireAgentId: true,
    });
  });

  test('logout preserves custom providers and removes only built-in fallback routes', () => {
    const configPath = writeExistingMixedProviderConfig();
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    existing.agents.defaults.model.fallbacks = ['builtin_models/builtin-model', 'other/model'];
    fs.writeFileSync(configPath, JSON.stringify(existing));

    expect(writeMinimalConfig(configPath, BuiltinModelSyncReason.AuthLogout).ok).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers).toEqual({ 'custom-provider': existing.models.providers['custom-provider'] });
    expect(config.agents.defaults.model).toEqual({
      primary: 'custom-provider/custom-model', fallbacks: ['other/model'],
    });
    expect(config.agents.entries.main).toEqual(existing.agents.entries.main);
    expect(config.agents.entries.worker.model).toBeUndefined();
  });

  test.each([null, 'b'.repeat(32)])('checks the latest cold-start route with active binding %s', activeSession => {
    const configPath = writeExistingMixedProviderConfig();
    const stateDir = path.dirname(configPath);
    const previousSession = 'a'.repeat(32);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.models.providers.builtin_models.apiKey = { source: 'exec', provider: 'justdo_login', id: 'X-ACCESS-JWT' };
    config.secrets.providers.justdo_login = {
      source: 'exec', command: 'credential-reader', env: { MODEL_AUTH_SESSION_ID: previousSession },
    };
    config.mcp = { servers: { custom: { command: 'node' } } };
    fs.writeFileSync(configPath, JSON.stringify(config));
    fs.mkdirSync(path.join(stateDir, 'credentials'), { recursive: true });
    const snapshot = path.join(stateDir, 'credentials', 'credentials.json');
    fs.writeFileSync(snapshot, 'synthetic snapshot');
    const sync = new OpenClawConfigSync({
      engineManager: { getConfigPath: () => configPath, getStateDir: () => stateDir },
      getCoworkConfig: () => ({}),
    } as ConstructorParameters<typeof OpenClawConfigSync>[0]);

    expect(sync.withdrawStaleBuiltinBeforeLaunch(previousSession)).toBeUndefined();
    expect(sync.withdrawStaleBuiltinBeforeLaunch(activeSession)).toMatchObject({ ok: true, configChanged: true });
    const published = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(published.models.providers).toEqual({ 'custom-provider': config.models.providers['custom-provider'] });
    expect(published.secrets.providers).not.toHaveProperty('justdo_login');
    expect(published.mcp).toEqual(config.mcp);
    expect(fs.existsSync(snapshot)).toBe(activeSession !== null);
  });

  test('minimal login without fetched models removes obsolete provider refs', () => {
    const configPath = writeExistingMixedProviderConfig();
    const existing = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    existing.agents.defaults.model = { primary: 'builtin_models/builtin-model' };
    fs.writeFileSync(configPath, JSON.stringify(existing), 'utf8');

    const result = writeMinimalConfig(configPath, BuiltinModelSyncReason.AuthLogin);

    expect(result.ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers).toBeUndefined();
    expect(config.agents.defaults.model).toBeUndefined();
    expect(config.agents.entries.main.model).toBeUndefined();
    expect(config.agents.entries.worker.model).toBeUndefined();
    expect(config.gateway).toEqual({ mode: 'local', bind: 'loopback', customSetting: 'keep-me',
      controlUi: { allowExternalEmbedUrls: true, enabled: false, experimental: { customPlugins: false } } });
    expect(config.customFeature).toEqual({ enabled: true });
  });

  test('preserves the published config when an external field still needs the built-in SecretRef', () => {
    const configPath = writeExistingBuiltinConfig();
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.plugins.entries.custom_plugin.config.apiKey = {
      source: 'exec', provider: 'justdo_login', id: 'X-ACCESS-JWT',
    };
    const original = JSON.stringify(config);
    fs.writeFileSync(configPath, original);

    expect(writeMinimalConfig(configPath, BuiltinModelSyncReason.AuthLogout)).toMatchObject({
      ok: false, configChanged: false, error: expect.stringContaining('references the built-in model credential'),
    });
    expect(fs.readFileSync(configPath, 'utf8')).toBe(original);
  });

  test('builds canonical Agent entries with a custom fallback', () => {
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getStateDir: () => '/state',
        getDesiredVersion: () => '2026.6.11',
      },
      getCoworkConfig: () => ({}),
      getAgents: () => [
        {
          id: 'main',
          name: 'Main',
          description: '',
          systemPrompt: '',
          identity: '',
          model: 'builtin_models/chat-model',
          icon: '',
          skillIds: [],
          enabled: true,
          isDefault: true,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    } as never);

    const result = sync['buildAgentsEntries'](
      'custom-provider/custom-model',
      new Set(['custom-provider/custom-model']),
    );

    expect(result.ownership).toBe('explicit');
    expect(result.entries.main).toMatchObject({
      workspace: path.join('/state', 'agent-workspaces', 'main'),
      model: {
        primary: 'custom-provider/custom-model',
      },
    });
    expect(Object.keys(result.entries)).toEqual(['main']);
  });

  test.each([
    { displayName: 'JustDo', providerId: 'opencode', fallback: undefined },
    { displayName: 'Company-Models', providerId: 'company-models', fallback: 'company-models/custom-model' },
  ])('withdraws a built-in default while preserving $displayName', ({ displayName, providerId, fallback }) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-full-auth-logout-'));
    temporaryDirectories.push(directory);
    const stateDir = path.join(directory, 'state');
    const configPath = path.join(stateDir, 'openclaw.json');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        gateway: { mode: 'local' },
        customFeature: {
          enabled: true,
          nested: { value: 'preserve-me' },
        },
        models: {
          mode: 'replace',
          providers: {
            builtin_models: {
              apiKey: buildBuiltinModelSecretRef('X-ACCESS-JWT'),
              models: [{ id: 'chat-model' }],
            },
            [providerId]: {
              apiKey: providerSecretFile.managedProviderSecretRef(providerId),
              models: [{ id: 'custom-model' }],
            },
          },
        },
        agents: {
          defaults: {
            model: { primary: 'builtin_models/chat-model' },
          },
          ownership: 'explicit',
          entries: {
            main: {
              model: { primary: 'builtin_models/chat-model' },
            },
          },
        },
      }),
      'utf8',
    );
    const appConfig = {
      model: {
        defaultModel: 'custom-model',
        defaultModelProvider: 'custom_1',
      },
      providers: {
        custom_1: {
          enabled: true,
          apiKey: 'custom-secret',
          baseUrl: 'https://custom.example/v1',
          apiFormat: 'openai' as const,
          displayName,
          models: [{ id: 'custom-model', name: 'Custom Model' }],
        },
      },
    };
    setStoreGetter(
      () =>
        ({
          get: () => appConfig,
        }) as never,
    );
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.6.11',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [
        {
          id: 'main',
          name: 'Main',
          description: '',
          systemPrompt: '',
          identity: '',
          model: 'builtin_models/chat-model',
          icon: '',
          skillIds: [],
          enabled: true,
          isDefault: true,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    } as never);

    const result = sync.sync(BuiltinModelSyncReason.AuthLogout);

    expect(result).toMatchObject({ ok: true, configChanged: true });
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.mode).toBe('replace');
    expect(config.models.providers.builtin_models).toBeUndefined();
    expect(config.models.providers[providerId]).toBeDefined();
    expect(config.agents.defaults.model?.primary).toBe(fallback);
    expect(config.customFeature).toEqual({
      enabled: true,
      nested: { value: 'preserve-me' },
    });
  });

  test('never places the built-in JWT in the Gateway launch environment', () => {
    const accessToken = setActiveJwt();
    setStoreGetter(
      () =>
        ({
          get: () => ({
            providers: {
              builtin_models: {
                enabled: true,
                apiKey: '',
                baseUrl: 'https://models.example.test/v1',
                models: [{ id: 'builtin-model' }],
              },
              custom_1: {
                enabled: true,
                apiKey: 'custom-secret',
                baseUrl: 'https://custom.example.test/v1',
                models: [{ id: 'custom-model' }],
              },
            },
          }),
        }) as never,
    );
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {},
      getCoworkConfig: () => ({}),
      getAgentRuntimeSettings: createDefaultAgentRuntimeSettings,
    } as never);

    const environment = sync.collectGatewayLaunchEnvVars();

    expect(JSON.stringify(environment)).not.toContain(accessToken);
  });

  test('login adds the built-in provider and preserves validated custom provider ids', () => {
    const accessToken = setActiveJwt();
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-auth-login-sync-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        gateway: { mode: 'local', customSetting: 'keep-me' },
        customFeature: { enabled: true },
        models: {
          mode: 'replace',
          providers: {
            builtin_models: {
              apiKey: buildBuiltinModelSecretRef('X-ACCESS-JWT'),
              models: [{ id: 'builtin-model' }],
            },
            'custom-provider': {
              apiKey: providerSecretFile.managedProviderSecretRef('custom-provider'),
              models: [{ id: 'custom-model' }],
            },
          },
        },
        agents: {
          defaults: {
            model: { primary: 'custom-provider/custom-model' },
            thinkingDefault: 'high',
            compaction: {
              mode: 'safeguard',
              keepRecentTokens: 20_000,
            },
          },
        },
      }),
      'utf8',
    );
    const appConfig = {
      model: {
        defaultModel: 'custom-model',
        defaultModelProvider: 'custom-provider',
      },
      providers: {
        builtin_models: {
          enabled: true,
          apiKey: '',
          baseUrl: 'http://127.0.0.1:4000/v1',
          apiFormat: 'openai' as const,
          models: [{ id: 'builtin-model', name: 'Built-in Model' }],
        },
        'custom-provider': {
          enabled: true,
          apiKey: 'custom-secret',
          baseUrl: 'https://custom.example/v1',
          apiFormat: 'openai' as const,
          displayName: 'Custom-Provider',
          identity: 'custom-provider-identity',
          models: [{ id: 'custom-model', name: 'Custom Model' }],
        },
      },
    };
    setStoreGetter(
      () =>
        ({
          get: () => appConfig,
        }) as never,
    );
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.6.11',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [],
    } as never);

    const result = sync.sync(BuiltinModelSyncReason.AuthLogin);

    expect(result.ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.models.providers.builtin_models.apiKey).toEqual({
      source: 'exec',
      provider: 'justdo_login',
      id: 'X-ACCESS-JWT',
    });
    expect(config.models.providers.builtin_models.headers).toEqual({
      'X-ACCESS-JWT': {
        source: 'exec',
        provider: 'justdo_login',
        id: 'X-ACCESS-JWT',
      },
    });
    expect(config.secrets.providers.justdo_login).toMatchObject({ source: 'exec' });
    expect(fs.readFileSync(configPath, 'utf8')).not.toContain(accessToken);
    expect(config.models.providers['custom-provider'].apiKey).toEqual({
      source: 'file',
      provider: 'justdo-model-providers',
      id: '/custom-provider',
    });
    expect(config.models.providers.custom_1).toBeUndefined();
    expect(config.models.providers['custom-provider'].request).toEqual({ allowPrivateNetwork: true });
    expect(config.models.providers.builtin_models.request).toEqual({ allowPrivateNetwork: true });
    expect(config.agents.defaults.model.primary).toBe('custom-provider/custom-model');
    expect(config.agents.defaults).not.toHaveProperty('thinkingDefault');
    expect(config.agents.defaults.compaction.memoryFlush).toEqual({ enabled: false });
    expect(config.agents.defaults.compaction).toMatchObject({ keepRecentTokens: 8_000 });
    expect(config.gateway).toEqual({ mode: 'local', bind: 'loopback', customSetting: 'keep-me',
      controlUi: { allowExternalEmbedUrls: true, enabled: false, experimental: { customPlugins: false } } });
    expect(config.customFeature).toEqual({ enabled: true });

    // Ordinary sync establishes the steady-state config. Adding another
    // supplier must change only the native config/secret file, not launch env.
    expect(sync.sync('settings').ok).toBe(true);
    const launchEnvironment = sync.collectGatewayLaunchEnvVars();
    const providersWithSecond = {
      ...appConfig.providers,
      'second-provider': {
        ...appConfig.providers['custom-provider'],
        displayName: 'Second-Provider',
        identity: 'second-provider-identity',
        apiKey: 'second-provider-fixture-key',
        baseUrl: 'https://second.example/v1',
      },
    };
    setStoreGetter(
      () => ({ get: () => ({ ...appConfig, providers: providersWithSecond }) }) as never,
    );
    expect(sync.sync('provider-add')).toMatchObject({
      ok: true,
      configChanged: true,
      secretsChanged: true,
    });
    expect(sync.collectGatewayLaunchEnvVars()).toEqual(launchEnvironment);

    const multipleProviders = JSON.parse(fs.readFileSync(configPath, 'utf8')).models.providers;
    expect(multipleProviders['custom-provider'].request).toEqual({ allowPrivateNetwork: true });
    expect(multipleProviders['second-provider'].request).toEqual({ allowPrivateNetwork: true });
    expect(multipleProviders.builtin_models.request).toEqual({ allowPrivateNetwork: true });

    providersWithSecond['second-provider'].apiKey = 'rotated-provider-fixture-key';
    expect(sync.sync('provider-key-change')).toMatchObject({
      ok: true,
      changed: true,
      configChanged: false,
      secretsChanged: true,
    });
    expect(sync.collectGatewayLaunchEnvVars()).toEqual(launchEnvironment);

    const beforeRename = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    // A previously saved provider may not have the new managed network opt-in.
    delete beforeRename.models.providers['custom-provider'].request;
    beforeRename.agents.entries.worker = {
      id: 'worker',
      model: { primary: 'custom-provider/custom-model' },
    };
    fs.writeFileSync(configPath, JSON.stringify(beforeRename), 'utf8');
    const { ['custom-provider']: renamedProvider, ...providersWithoutRenamed } =
      providersWithSecond;
    const renamedProviders = {
      ...providersWithoutRenamed,
      'renamed-provider': { ...renamedProvider, displayName: 'Renamed-Provider' },
    };
    setStoreGetter(
      () =>
        ({
          get: () => ({
            ...appConfig,
            model: { ...appConfig.model, defaultModelProvider: 'renamed-provider' },
            providers: renamedProviders,
          }),
        }) as never,
    );
    expect(sync.sync(BuiltinModelSyncReason.AuthLogin).ok).toBe(true);
    const renamed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(renamed.models.providers['custom-provider']).toBeUndefined();
    expect(renamed.models.providers['renamed-provider'].apiKey).toEqual({
      source: 'file',
      provider: 'justdo-model-providers',
      id: '/renamed-provider',
    });
    expect(renamed.agents.defaults.model.primary).toBe('renamed-provider/custom-model');
    expect(renamed.agents.entries.worker.model.primary).toBe('renamed-provider/custom-model');

    setStoreGetter(
      () =>
        ({
          get: () => ({
            ...appConfig,
            model: { defaultModel: 'builtin-model', defaultModelProvider: 'builtin_models' },
            providers: { builtin_models: appConfig.providers.builtin_models },
          }),
        }) as never,
    );
    expect(sync.sync(BuiltinModelSyncReason.AuthLogin).ok).toBe(true);
    const customProvidersRemoved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(Object.keys(customProvidersRemoved.models.providers)).toEqual(['builtin_models']);
    expect(
      JSON.parse(fs.readFileSync(path.join(stateDir, 'model-provider-secrets.json'), 'utf8')),
    ).toEqual({});
  });
});

test.each([true, false])(
  'keeps the optional agent-team enabled=%s across full minimal config synchronization',
  enabled => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-team-config-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries['agent-team']).toEqual({ enabled: false });
    config.plugins.entries['agent-team'] = { enabled };
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf8');
    expect(writeMinimalConfig(configPath, 'cowork-config-change').ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).plugins.entries['agent-team']).toEqual({
      enabled,
    });
  },
);

test.each([true, false])(
  'keeps Smart Canvas enabled=%s across startup and auth sync',
  enabled => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-canvas-config-'));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, 'openclaw.json');
    expect(writeMinimalConfig(configPath, 'startup').ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(config.plugins.entries['smart-canvas']).toEqual({ enabled: true });
    config.plugins.entries['smart-canvas'] = { enabled };
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf8');
    for (const reason of [
      'cowork-config-change',
      BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      expect(writeMinimalConfig(configPath, reason).ok).toBe(true);
      expect(
        JSON.parse(fs.readFileSync(configPath, 'utf8')).plugins.entries['smart-canvas'],
      ).toEqual({ enabled });
    }
  },
);

test.each(['full', 'minimal'])(
  '%s decision settings release manual control and preserve it across auth sync and restarts',
  mode => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-decision-sync-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    const appConfig =
      mode === 'full'
        ? {
            model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
            providers: {
              'custom-provider': {
                enabled: true,
                apiKey: 'chat-test-key',
                baseUrl: 'https://custom.example.test/v1',
                apiFormat: 'openai',
                models: [{ id: 'custom-model' }],
              },
            },
          }
        : {};
    setStoreGetter(() => ({ get: () => appConfig }) as never);
    let category: unknown = {
      defaultProviderId: 'lan',
      providers: {
        lan: {
          displayName: 'LAN',
          baseUrl: 'http://10.1.2.3:8009/v1',
          apiKey: 'decision-test-key',
          defaultModel: 'kev-latest',
          models: [{ id: 'kev-latest' }],
        },
      },
    };
    const createSync = () => new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.9.6',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [],
      getDecisionModelCategory: () => category,
    } as never);
    const sync = createSync();
    const read = () => JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const configuredCategory = category;
    category = undefined;
    expect(sync.sync('startup').ok).toBe(true);
    category = configuredCategory;
    for (const reason of [
      'startup',
      'app-config-change',
      BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      expect(sync.sync(reason).ok).toBe(true);
      expect(read().agents.defaults.decisionModel).toBe('typesafe/kev-latest');
      expect(read().plugins.entries.typesafe).toMatchObject({
        enabled: true,
        config: { serviceUrl: 'http://10.1.2.3:8009/v1', apiKey: { source: 'file' } },
      });
      expect(JSON.stringify(read())).not.toContain('decision-test-key');
    }
    sync.sync('app-config-change');
    (category as { providers: { lan: { apiKey: string } } }).providers.lan.apiKey =
      'rotated-decision-key';
    const rotated = sync.sync('app-config-change');
    expect(rotated.ok).toBe(true);
    expect(rotated.secretsChanged).toBe(true);
    expect(sync.sync('app-config-change').secretsChanged).toBe(false);
    const retainedProviders = structuredClone(
      (category as { providers: Record<string, unknown> }).providers,
    );
    const disabledCategory = { providers: retainedProviders };
    const expectedCategory = structuredClone(disabledCategory);
    const toolsBeforeDisable = read().tools;
    const secretPath = path.join(stateDir, 'extension-secrets.json');
    const secretsBeforeDisable = fs.readFileSync(secretPath, 'utf8');
    category = disabledCategory;
    for (const reason of [
      'startup',
      'app-config-change',
      BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      expect(sync.sync(reason).ok).toBe(true);
      const saved = read();
      expect(saved.plugins.entries.typesafe).toMatchObject({
        enabled: true,
        config: { serviceUrl: 'http://10.1.2.3:8009/v1', apiKey: { source: 'file' } },
      });
      expect(saved.agents.defaults.decisionModel).toBeUndefined();
      expect(saved.tools).toEqual(toolsBeforeDisable);
      expect(category).toEqual(expectedCategory);
      expect(fs.readFileSync(secretPath, 'utf8')).toBe(secretsBeforeDisable);
    }
    category = { ...disabledCategory, defaultProviderId: 'lan' };
    for (const reason of [
      'startup',
      'app-config-change',
      BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      expect(sync.sync(reason).ok).toBe(true);
      const saved = read();
      expect(saved.agents.defaults.decisionModel).toBe('typesafe/kev-latest');
      expect(saved.plugins.entries.typesafe).toMatchObject({
        enabled: true,
        config: { serviceUrl: 'http://10.1.2.3:8009/v1', apiKey: { source: 'file' } },
      });
      expect(saved.tools).toEqual(toolsBeforeDisable);
      expect(fs.readFileSync(secretPath, 'utf8')).toBe(secretsBeforeDisable);
    }
    category = undefined;
    expect(sync.sync('app-config-change').ok).toBe(true);
    expect(read().plugins.entries.typesafe).toMatchObject({ enabled: true,
      config: { serviceUrl: 'http://10.1.2.3:8009/v1', apiKey: { source: 'file' } } });
    expect(read().agents.defaults.decisionModel).toBeUndefined();
    category = { providers: {} };
    expect(sync.sync('app-config-change').ok).toBe(true);
    expect(read().plugins.entries.typesafe.enabled).toBe(true);
    expect(read().agents.defaults.decisionModel).toBeUndefined();
  },
  // Lifecycle projections include rotation, retained disabled catalogs and re-enablement.
  30_000,
);

test.each([
  { mode: 'full', enabled: true }, { mode: 'full', enabled: false },
  { mode: 'minimal', enabled: true }, { mode: 'minimal', enabled: false },
])('$mode decision sync preserves manual enabled=$enabled across auth changes and restarts', ({ mode, enabled }) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-decision-sync-'));
  temporaryDirectories.push(stateDir);
  const configPath = path.join(stateDir, 'openclaw.json');
  setStoreGetter(() => ({ get: () => mode === 'full' ? {
    model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
    providers: { 'custom-provider': { enabled: true, apiKey: 'chat-test-key',
      baseUrl: 'https://custom.example.test/v1', apiFormat: 'openai', models: [{ id: 'custom-model' }] } },
  } : {} }) as never);
  const manualEntry = { enabled, config: { serviceUrl: 'http://manual.corp:9000/v1',
    apiKey: { source: 'env', provider: 'default', id: 'MANUAL_DECISION_KEY' }, timeoutMs: 3500 } };
  fs.writeFileSync(configPath, JSON.stringify({
    agents: { defaults: { decisionModel: 'typesafe/manual-model' } },
    plugins: { entries: { typesafe: manualEntry } },
  }));
  const createSync = () => new OpenClawConfigSync({
    engineManager: { getConfigPath: () => configPath, getStateDir: () => stateDir,
      getDesiredVersion: () => '2026.10.7' },
    getCoworkConfig: () => ({ workingDirectory: '', executionMode: 'local', agentEngine: 'openclaw' }),
    getAgents: () => [], getDecisionModelCategory: () => ({ providers: {} }),
  } as never);
  for (const owner of [createSync(), createSync()]) {
    for (const reason of ['startup', 'app-config-change', BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout]) {
      expect(owner.sync(reason).ok).toBe(true);
      const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(saved.plugins.entries.typesafe).toEqual(manualEntry);
      expect(saved.agents.defaults.decisionModel).toBe('typesafe/manual-model');
    }
  }
}, 30_000);

test.each(['full', 'minimal'])(
  '%s decision ownership rollback restores the latest manual configuration with or without a catalog',
  mode => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-ownership-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    setStoreGetter(() => ({ get: () => mode === 'full' ? {
      model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
      providers: { 'custom-provider': { enabled: true, apiKey: 'chat-test-key',
        baseUrl: 'https://custom.example.test/v1', apiFormat: 'openai', models: [{ id: 'custom-model' }] } },
    } : {} }) as never);
    const selectedCategory = { defaultProviderId: 'lan', providers: { lan: {
      baseUrl: 'http://selected.corp/v1', apiKey: 'synthetic-managed-key', defaultModel: 'kev-latest',
      models: [{ id: 'kev-latest' }],
    } } };
    for (const unselected of [undefined, { providers: selectedCategory.providers }]) {
      let category: unknown = unselected;
      const sync = new OpenClawConfigSync({
        engineManager: { getConfigPath: () => configPath, getStateDir: () => stateDir,
          getDesiredVersion: () => '2026.10.7' },
        getCoworkConfig: () => ({ workingDirectory: '', executionMode: 'local', agentEngine: 'openclaw' }),
        getAgents: () => [], getDecisionModelCategory: () => category,
      } as never);
      for (const label of ['first', 'latest']) {
        const manualEntry = { enabled: label === 'latest', config: {
          serviceUrl: `http://${label}.corp/v1`, timeoutMs: 4000,
          apiKey: { source: 'env', provider: 'default', id: 'MANUAL_DECISION_KEY' },
        } };
        fs.writeFileSync(configPath, JSON.stringify({
          agents: { defaults: { decisionModel: `typesafe/manual-${label}` } },
          plugins: { entries: { typesafe: manualEntry } },
        }));
        expect(sync.sync('startup').ok).toBe(true);
        expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).plugins.entries.typesafe).toEqual(manualEntry);
        category = selectedCategory;
        expect(sync.sync('app-config-change').ok).toBe(true);
        expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).agents.defaults.decisionModel).toBe('typesafe/kev-latest');
        category = unselected;
        expect(sync.sync('app-config-change', new Set(), new Set(), {
          restoreDecisionModelSnapshot: true,
        }).ok).toBe(true);
        const restored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        expect(restored.plugins.entries.typesafe).toEqual(manualEntry);
        expect(restored.agents.defaults.decisionModel).toBe(`typesafe/manual-${label}`);
        expect(sync.sync(BuiltinModelSyncReason.AuthLogout).ok).toBe(true);
        expect(JSON.parse(fs.readFileSync(configPath, 'utf8')).plugins.entries.typesafe).toEqual(manualEntry);
      }
    }
  },
  30_000,
);

test.each(['full', 'minimal'])(
  '%s sync maintains isolated intranet video configuration across startup and auth changes',
  mode => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'intranet-video-sync-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    const appConfig =
      mode === 'full'
        ? {
            model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
            providers: {
              'custom-provider': {
                enabled: true,
                apiKey: 'chat-test-key',
                baseUrl: 'http://chat.lan/v1',
                apiFormat: 'openai',
                models: [{ id: 'custom-model' }],
              },
            },
          }
        : {};
    setStoreGetter(() => ({ get: () => appConfig }) as never);
    let category: unknown = {
      defaultProviderId: 'lan',
      providers: {
        lan: {
          nativeVideoProvider: 'video-openai',
          displayName: 'OpenAI-compatible',
          baseUrl: 'http://video.lan:8091/v1',
          apiKey: 'isolated-video-key',
          defaultModel: 'Wan-AI/internal-video',
          models: [{ id: 'Wan-AI/internal-video' }],
        },
      },
    };
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.9.8',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [],
      getNativeVideoCategory: () => category,
    } as never);
    for (const reason of [
      'startup',
      'app-config-change',
      BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      expect(sync.sync(reason).ok).toBe(true);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.agents.defaults.mediaModels.video.primary).toBe(
        'video-openai/Wan-AI/internal-video',
      );
      expect(config.models.providers['video-openai']).toMatchObject({
        baseUrl: 'http://video.lan:8091/v1',
        apiKey: { source: 'file' },
        request: { allowPrivateNetwork: true },
      });
      expect(config.plugins.entries.openai.enabled).toBe(true);
      expect(JSON.stringify(config)).not.toContain('isolated-video-key');
    }
    const before = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(sync.sync('cowork-config-change', new Set(), new Set(), {
      workspaceInventory: { workspace: new Map(), configured: new Map() },
    }).ok).toBe(true);
    const withIncompleteInventory = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(withIncompleteInventory.agents.defaults.mediaModels.video).toEqual(
      before.agents.defaults.mediaModels.video,
    );
    expect(withIncompleteInventory.models.providers['video-openai']).toEqual(
      before.models.providers['video-openai'],
    );
    category = {
      defaultProviderId: undefined,
      providers: (category as { providers: unknown }).providers,
    };
    expect(sync.sync('app-config-change').ok).toBe(true);
    const cleared = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(cleared.agents.defaults.mediaModels.video).toBeUndefined();
    expect(cleared.plugins.entries.openai.enabled).toBe(true);
    for (const reason of [
      'startup',
      BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      expect(sync.sync(reason).ok).toBe(true);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.agents.defaults.mediaModels.video).toBeUndefined();
      expect(config.plugins.entries.openai.enabled).toBe(true);
    }
    category = {
      defaultProviderId: 'lan',
      providers: (category as { providers: unknown }).providers,
    };
    expect(sync.sync('app-config-change').ok).toBe(true);
    const restored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    expect(restored.agents.defaults.mediaModels.video.primary).toBe(
      'video-openai/Wan-AI/internal-video',
    );
    expect(restored.plugins.entries.openai.enabled).toBe(true);
  },
  // Nine real filesystem projections cover activation, clearing and restoration.
  30_000,
);

test.each(['full', 'minimal'])(
  '%s sync clears video use across lifecycle changes even with a standalone plugin inventory',
  mode => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uncertain-video-sync-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    const pluginPath = path.join(stateDir, 'standalone-plugin.js');
    fs.writeFileSync(pluginPath, 'export default { id: "standalone-plugin" };');
    const existingPlugins = {
      load: { paths: [pluginPath] },
      allow: ['openai', 'standalone-plugin'],
      deny: ['standalone-plugin'],
      entries: { openai: { enabled: true }, 'standalone-plugin': { enabled: false } },
    };
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        agents: { defaults: { mediaModels: { video: 'video-openai/old' } } },
        plugins: existingPlugins,
      }),
    );
    expect(listAvailableOpenClawExtensionIds(stateDir, existingPlugins)).toBeNull();
    const appConfig =
      mode === 'full'
        ? {
            model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
            providers: {
              'custom-provider': {
                enabled: true,
                apiKey: 'chat-test-key',
                baseUrl: 'http://chat.lan/v1',
                apiFormat: 'openai',
                models: [{ id: 'custom-model' }],
              },
            },
          }
        : {};
    setStoreGetter(() => ({ get: () => appConfig }) as never);
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.9.8',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [],
      getNativeVideoCategory: () => ({ providers: {} }),
    } as never);

    for (const reason of [
      'app-config-change',
      'startup',
      BuiltinModelSyncReason.AuthLogin,
      BuiltinModelSyncReason.AuthLogout,
    ]) {
      expect(sync.sync(reason).ok).toBe(true);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config.agents.defaults.mediaModels.video).toBeUndefined();
      expect(config.plugins.entries.openai.enabled).toBe(true);
      expect(config.plugins.entries['standalone-plugin']).toEqual({ enabled: false });
      expect(config.plugins.allow).toContain('standalone-plugin');
      expect(config.plugins.deny).toEqual(['standalone-plugin']);
      expect(config.plugins.load).toEqual({ paths: [pluginPath] });
    }
  },
);

test.each(['full', 'minimal'])(
  '%s sync rejects unsupported video catalogs before changing runtime configuration',
  mode => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justdo-native-video-sync-'));
    temporaryDirectories.push(stateDir);
    const configPath = path.join(stateDir, 'openclaw.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        agents: {
          defaults: { mediaModels: { video: { primary: 'kie/kling-2.6/text-to-video' } } },
        },
        plugins: { allow: ['kie'], entries: { kie: { enabled: true } } },
      }),
    );
    const appConfig =
      mode === 'full'
        ? {
            model: { defaultModel: 'custom-model', defaultModelProvider: 'custom-provider' },
            providers: {
              'custom-provider': {
                enabled: true,
                apiKey: 'chat-test-key',
                baseUrl: 'https://custom.example.test/v1',
                apiFormat: 'openai',
                models: [{ id: 'custom-model' }],
              },
            },
          }
        : {};
    setStoreGetter(() => ({ get: () => appConfig }) as never);
    const category = {
      defaultProviderId: 'native',
      providers: {
        native: {
          nativeVideoProvider: 'kie',
          displayName: 'Kie AI',
          baseUrl: 'https://api.kie.ai',
          apiKey: 'video-test-key',
          defaultModel: 'kling-2.6/text-to-video',
          models: [{ id: 'kling-2.6/text-to-video' }],
        },
      },
    };
    const sync = new OpenClawConfigSync({
      getAppPluginDefaults: () => appNativePolicies,
      getAppPluginPolicy: () => ({ skills: ['agent-team'], sandboxTools: ['task_assistants', 'assistants_create', 'team_discussion'], surfaces: { 'agent-team': { silentReply: { group: 'allow' } } } }),
      engineManager: {
        getConfigPath: () => configPath,
        getStateDir: () => stateDir,
        getDesiredVersion: () => '2026.9.8',
      },
      getCoworkConfig: () => ({
        workingDirectory: '',
        executionMode: 'local',
        agentEngine: 'openclaw',
      }),
      getAgents: () => [],
      getNativeVideoCategory: () => category,
    } as never);
    for (const reason of [
      'startup',
      'app-config-change',
      BuiltinModelSyncReason.AuthLogin,
    ]) {
      expect(sync.sync(reason).ok).toBe(false);
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(config).toEqual({
        agents: {
          defaults: { mediaModels: { video: { primary: 'kie/kling-2.6/text-to-video' } } },
        },
        plugins: { allow: ['kie'], entries: { kie: { enabled: true } } },
      });
      expect(fs.existsSync(path.join(stateDir, 'extension-secrets.json'))).toBe(false);
      expect(JSON.stringify(config)).not.toContain('video-test-key');
    }
  },
);
