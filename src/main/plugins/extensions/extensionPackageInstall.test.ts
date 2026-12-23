import fs from 'fs';
import os from 'os';
import path from 'path';
import * as tar from 'tar';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { PluginOperationStage } from '../../../shared/plugins/pluginOperation';
import { ManagedDirectoryOperationCoordinator } from '../../core/filesystem/managedDirectoryOperations';
import { t } from '../../core/i18n';
import type { OpenClawConfigMutationContext } from '../../openclaw/config/openclawConfigSyncService';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import { publishNativeMcpDataReceipt, suspendNativeMcpDataServers } from '../data/nativeMcpData';
import type { ExtensionFileLockTarget } from './extensionFileLocks';
import {
  type ApplyExtensionPackageMutation,
  ExtensionPackageLifecycleMode,
  type ExtensionPackageMutationTarget,
} from './extensionPackageLifecycle';
import * as extensionPackageOwnership from './extensionPackageOwnership';
import { OpenClawExtensionImportService } from './openclawExtensionImportService';

vi.mock('../../core/filesystem/windowsFileLockDiagnostics', () => ({
  findWindowsLockingProcesses: vi.fn(async () => ({ available: true, processes: [] })),
}));

let fixtureRoot: string;
beforeEach(() => {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-package-install-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
});

function writeNativePackage(directory: string): void {
  fs.writeFileSync(path.join(directory, 'openclaw.plugin.json'), '{"id":"package-plugin"}');
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
    name: 'package-plugin',
    openclaw: { extensions: ['./index.mjs'] },
  }));
  fs.writeFileSync(path.join(directory, 'index.mjs'), 'export default { register() {} };');
}

function fixture(
  options: {
    companion?: boolean;
    activationTimeout?: boolean;
    leased?: boolean;
    cleanupFailure?: boolean;
    policyRecoveryFailure?: boolean;
  } = {},
) {
  const source = path.join(fixtureRoot, 'source');
  const state = path.join(fixtureRoot, 'state');
  const installed = path.join(state, 'extensions', 'package-plugin');
  const configPath = path.join(state, 'openclaw.json');
  fs.mkdirSync(source);
  fs.mkdirSync(state);
  writeNativePackage(source);
  if (options.companion) {
    fs.mkdirSync(path.join(source, 'app'));
    fs.writeFileSync(path.join(source, 'app', 'app.artifact.json'), '{}');
  }
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      plugins: { allow: ['package-plugin'], entries: { 'package-plugin': { enabled: false } } },
    }),
  );
  const manager = {
    getStatus: () => ({
      phase: 'ready',
      message: 'OpenClaw runtime is ready. Gateway is stopped.',
    }),
    isGatewayMutationInProgress: () => options.leased !== false,
    getBaseDir: () => fixtureRoot,
    getStateDir: () => state,
    getConfigPath: () => configPath,
    getGatewayProcessId: () => null,
    getGatewayProcessGeneration: () => 1,
    buildCliEnvironment: async () => ({
      env: { JUSTDO_ELECTRON_PATH: process.execPath, OPENCLAW_STATE_DIR: state },
      runtimeRoot: fixtureRoot,
      openclawEntry: path.join(fixtureRoot, 'openclaw.mjs'),
    }),
  } as unknown as OpenClawEngineManager;
  const requestGateway = vi.fn(async () => {
    throw new Error('RPC must not start a leased Gateway');
  });
  const runCommand = vi.fn(async (
    _executable: string,
    args: string[],
    _commandOptions?: { successPattern?: RegExp },
  ) => {
    if (args[2] === 'install') {
      fs.cpSync(args[3], installed, { recursive: true });
      return {
        exitCode: options.cleanupFailure ? 1 : 0,
        stdout: 'Installed plugin: package-plugin\nSaved for the next Gateway start.',
        stderr: options.cleanupFailure ? 'Native command finalization failed' : '',
        ...(options.cleanupFailure ? { nativeReceiptObserved: true as const } : {}),
      };
    }
    expect(args.slice(1)).toEqual(['plugins', 'enable', 'package-plugin', '--accept-capabilities']);
    if (options.activationTimeout) return { exitCode: 124, timedOut: true, stdout: '', stderr: '' };
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.plugins.entries['package-plugin'].enabled = true;
    fs.writeFileSync(configPath, JSON.stringify(config));
    return { exitCode: 0, stdout: 'Enabled plugin "package-plugin"', stderr: '' };
  });
  const reconcilePolicy = vi.fn(() => ({ enabled: false, groups: [], digest: 'stable' }));
  if (options.policyRecoveryFailure) {
    reconcilePolicy
      .mockReturnValueOnce({ enabled: false, groups: [], digest: 'stable' })
      .mockImplementation(() => {
        throw new Error('Outbound policy recovery denied');
      });
  }
  const service = new OpenClawExtensionImportService({
    getOpenClawEngineManager: () => manager,
    requestGateway,
    getConnectedGatewayClient: () => null,
    requiresHotToggle: () => options.companion === true,
    runCommand,
    ...(options.policyRecoveryFailure ? {
      outboundHeaderPolicy: {
        inspectExtension: vi.fn(() => null),
        reconcile: reconcilePolicy,
      },
    } : {}),
  });
  return {
    service,
    source,
    installed,
    configPath,
    manager,
    runCommand,
    requestGateway,
    reconcilePolicy,
  };
}

test('installs once without manual review while holding the stopped package lease', async () => {
  const f = fixture();

  const result = await f.service.importPath(f.source);

  expect(result).toMatchObject({
    success: true,
    extensionId: 'package-plugin',
    installPath: f.installed,
  });
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(f.runCommand).toHaveBeenCalledOnce();
  const args = f.runCommand.mock.calls[0][1];
  expect(args).toContain('--accept-capabilities');
});

test('does not start an automatic install without the stopped package owner', async () => {
  const f = fixture({ leased: false });

  const result = await f.service.importPath(f.source, undefined, {
    applyPackageMutation: (_target, operation) => operation(ExtensionPackageLifecycleMode.STOPPED),
  });

  expect(result).toMatchObject({ success: false, error: t('extensionInstallMutationUnavailable') });
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(fs.existsSync(f.installed)).toBe(false);
});

function writeUnrelatedMultiEntryPackage(installed: string): void {
  const unrelated = path.join(path.dirname(installed), 'unrelated');
  fs.mkdirSync(unrelated, { recursive: true });
  fs.writeFileSync(path.join(unrelated, 'openclaw.plugin.json'), '{"id":"unrelated"}');
  fs.writeFileSync(path.join(unrelated, 'package.json'), JSON.stringify({
    name: 'unrelated',
    openclaw: { extensions: ['./alpha.js', './beta.js'] },
  }));
}

test('updates a single-entry package without resolving unrelated multi-entry ownership', async () => {
  const f = fixture();
  writeUnrelatedMultiEntryPackage(f.installed);
  fs.cpSync(f.source, f.installed, { recursive: true });
  const packageOwnership = vi.spyOn(extensionPackageOwnership, 'readExtensionPackageOwnership')
    .mockRejectedValue(new Error('Unrelated package ownership unavailable'));

  const result = await f.service.importPath(f.source, undefined, {
    applyPackageMutation: (_target, operation) => operation(ExtensionPackageLifecycleMode.STOPPED),
  });

  expect(result).toMatchObject({ success: true, extensionId: 'package-plugin', installPath: f.installed });
  expect(packageOwnership).not.toHaveBeenCalled();
  expect(f.runCommand).toHaveBeenCalledOnce();
});

test('matches a custom multi-entry install receipt by its native child while retaining the canonical package path', async () => {
  const f = fixture();
  writeUnrelatedMultiEntryPackage(f.installed);
  const childIds = ['package-plugin/alpha', 'package-plugin/beta'];
  fs.writeFileSync(path.join(f.source, 'package.json'), JSON.stringify({
    name: 'package-plugin',
    type: 'module',
    openclaw: { extensions: ['./alpha.js', './beta.js'] },
  }));
  for (const entry of ['alpha.js', 'beta.js']) {
    fs.writeFileSync(path.join(f.source, entry), 'export default {};');
  }
  const artifactIds = vi.spyOn(extensionPackageOwnership, 'readExtensionArtifactPluginIds')
    .mockResolvedValue(childIds);
  const packageOwnership = vi.spyOn(extensionPackageOwnership, 'readExtensionPackageOwnership')
    .mockResolvedValue([{
      ownerId: 'package-plugin',
      pluginIds: childIds,
      installPath: f.installed,
    }]);
  const receipt = `Installed plugin: ${childIds[0]}\nSaved for the next Gateway start.`;
  f.runCommand.mockImplementationOnce(async (_executable, args, commandOptions) => {
    expect(args.slice(1, 3)).toEqual(['plugins', 'install']);
    expect(commandOptions?.successPattern?.test(receipt)).toBe(true);
    expect(commandOptions?.successPattern?.test(
      'Installed plugin: package-plugin\nSaved for the next Gateway start.',
    )).toBe(false);
    fs.cpSync(args[3], f.installed, { recursive: true });
    return { exitCode: 0, stdout: receipt, stderr: '', nativeReceiptObserved: true as const };
  });

  const result = await f.service.importPath(f.source);

  expect(result).toMatchObject({
    success: true,
    extensionId: childIds[0],
    installPath: f.installed,
  });
  expect(artifactIds).toHaveBeenCalledExactlyOnceWith(f.manager, f.source);
  expect(packageOwnership).toHaveBeenCalledExactlyOnceWith(f.manager);
  expect(f.runCommand).toHaveBeenCalledOnce();
  expect(f.requestGateway).not.toHaveBeenCalled();
});

test('retains acknowledged installation after the CLI exits with a later cleanup error', async () => {
  const f = fixture({ cleanupFailure: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const result = await f.service.importPath(f.source);

  expect(result).toMatchObject({
    success: false,
    installationCommitted: true,
    installPath: f.installed,
  });
  expect(result.error).toContain('Native command finalization failed');
  expect(result.installSourceInUse).not.toBe(true);
  expect(f.runCommand).toHaveBeenCalledOnce();
  expect(f.requestGateway).not.toHaveBeenCalled();
});

test('keeps the native installation failure ahead of a later outbound policy recovery failure', async () => {
  const f = fixture({ cleanupFailure: true, policyRecoveryFailure: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const result = await f.service.importPath(f.source);

  expect(result).toMatchObject({
    success: false,
    installationCommitted: true,
    installPath: f.installed,
    failedStage: 'installing',
  });
  expect(result.error).toContain('Native command finalization failed');
  expect(result.error).toContain('Outbound policy recovery denied');
  expect(result.error!.indexOf('Native command finalization failed')).toBeLessThan(
    result.error!.indexOf('Outbound policy recovery denied'),
  );
  expect(result.installSourceInUse).not.toBe(true);
  expect(result.operationUnconfirmed).not.toBe(true);
  expect(f.reconcilePolicy).toHaveBeenCalledTimes(2);
  expect(f.runCommand).toHaveBeenCalledOnce();
  expect(f.requestGateway).not.toHaveBeenCalled();
});

test('finishes a trusted marketplace plain-plugin activation through one cold enable command', async () => {
  const f = fixture();

  const result = await f.service.importPath(f.source, undefined, {
    enableOnFirstInstall: true,
  });

  expect(result).toMatchObject({ success: true, extensionId: 'package-plugin' });
  expect(f.runCommand).toHaveBeenCalledTimes(2);
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(
    JSON.parse(fs.readFileSync(f.configPath, 'utf8')).plugins.entries['package-plugin'].enabled,
  ).toBe(true);
});

test('keeps an app companion disabled for separate hash approval and preserves hot-only public toggles', async () => {
  const f = fixture({ companion: true });

  const result = await f.service.importPath(f.source, undefined, {
    enableOnFirstInstall: true,
  });

  expect(result).toMatchObject({ success: true, extensionId: 'package-plugin' });
  expect(f.runCommand).toHaveBeenCalledOnce();
  expect(f.runCommand.mock.calls[0][1]).toContain('--no-enable');
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(
    JSON.parse(fs.readFileSync(f.configPath, 'utf8')).plugins.entries['package-plugin'].enabled,
  ).toBe(false);
  await expect(f.service.setEnabled('package-plugin', true)).resolves.toMatchObject({
    success: false,
  });
  expect(f.runCommand).toHaveBeenCalledOnce();
});

test('preserves the saved installation and unknown activation outcome after a cold CLI timeout', async () => {
  const f = fixture({ activationTimeout: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const result = await f.service.importPath(f.source, undefined, {
    enableOnFirstInstall: true,
  });

  expect(result).toMatchObject({
    success: false,
    installationCommitted: true,
    operationUnconfirmed: true,
    operationFailedStage: PluginOperationStage.ENABLING,
    error: t('extensionCommandTimedOutUnconfirmed'),
  });
  expect(f.runCommand).toHaveBeenCalledTimes(2);
  expect(f.requestGateway).not.toHaveBeenCalled();
});

function routedFixture(options: {
  companion?: boolean;
  stopped?: boolean;
  outcome?: 'unknown' | 'persisted-error' | 'incomplete' | 'not-sent';
  restartRequired?: boolean;
  policyChanged?: boolean;
  marketplaceDisabled?: boolean;
  disconnectAfterInstall?: boolean;
  activationRestartRequired?: boolean;
  policyChangedOnActivation?: boolean;
  activationUnknown?: boolean;
  reusableNetwork?: boolean;
  nativeSkillIds?: string[];
  selectedEntry?: boolean;
  directoryOperations?: ManagedDirectoryOperationCoordinator;
  releaseInstallFileLocks?: (target: ExtensionFileLockTarget) => Promise<boolean>;
  managedMcp?: Pick<OpenClawConfigMutationContext, 'suspendNativeMcpData' | 'restoreNativeMcpData'>;
} = {}) {
  const source = path.join(fixtureRoot, 'managed-source');
  const state = path.join(fixtureRoot, 'managed-state');
  const installed = path.join(state, 'extensions', 'package-plugin');
  const configPath = path.join(state, 'openclaw.json');
  fs.mkdirSync(source);
  fs.mkdirSync(state);
  writeNativePackage(source);
  fs.writeFileSync(configPath, JSON.stringify({
    plugins: options.marketplaceDisabled ? {
      entries: { 'package-plugin': { enabled: false } },
    } : {},
  }));
  if (options.companion) {
    fs.mkdirSync(path.join(source, 'app'));
    fs.writeFileSync(path.join(source, 'app', 'app.artifact.json'), '{}');
  }
  let stopped = false;
  let configMutation = false;
  let committed = false;
  let activated = false;
  let connected = true;
  const sources: string[] = [];
  const targets: ExtensionPackageMutationTarget[] = [];
  const publishSource = async (installSource: string) => {
    if (fs.statSync(installSource).isDirectory()) {
      fs.cpSync(installSource, installed, { recursive: true });
    } else {
      fs.mkdirSync(installed, { recursive: true });
      await tar.extract({ file: installSource, cwd: installed, strip: 1 });
    }
  };
  const manager = {
    getStatus: () => ({ phase: stopped ? 'ready' : 'running' }),
    isGatewayMutationInProgress: () => stopped,
    getBaseDir: () => fixtureRoot,
    getStateDir: () => state,
    getConfigPath: () => configPath,
    getGatewayProcessId: () => stopped ? null : 123,
    getGatewayProcessGeneration: () => 1,
    canReuseGatewayNetworkEnvironment: () => options.reusableNetwork === true,
    buildCliEnvironment: async () => ({
      env: { JUSTDO_ELECTRON_PATH: process.execPath, OPENCLAW_STATE_DIR: state },
      runtimeRoot: fixtureRoot,
      openclawEntry: path.join(fixtureRoot, 'openclaw.mjs'),
    }),
  } as unknown as OpenClawEngineManager;
  const connectedRequest = vi.fn(async (method: string, params: {
    path: string; enable?: boolean; enabled?: boolean; acknowledgeCapabilities?: unknown;
  }) => {
    expect(configMutation).toBe(true);
    if (method === 'plugins.setEnabled') {
      if (options.activationUnknown) throw new Error('Gateway request timed out during activation');
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      config.plugins.entries['package-plugin'].enabled = params.enabled;
      fs.writeFileSync(configPath, JSON.stringify(config));
      activated = true;
      return { ok: true, restartRequired: options.activationRestartRequired === true };
    }
    expect(method).toBe('plugins.install');
    sources.push(params.path);
    if (options.outcome === 'unknown') throw new Error('Native install response lost');
    if (options.outcome === 'not-sent')
      throw Object.assign(new Error('Connection retired'), { code: 'CLIENT_CLOSED', requestSent: false });
    await publishSource(params.path);
    committed = true;
    if (options.disconnectAfterInstall) connected = false;
    if (options.outcome === 'persisted-error')
      throw Object.assign(new Error('Native application failed after persistence'), {
        details: { persistence: { operation: 'install', pluginId: 'package-plugin' } },
      });
    return {
      ok: true,
      plugin: { id: 'package-plugin' },
      restartRequired: options.restartRequired === true,
      ...(options.outcome === 'incomplete' ? {} : {
        runtime: {
          generation: 2,
          pluginIds: ['package-plugin'],
          ...(options.selectedEntry ? {
            selectedEntries: { 'package-plugin': path.join(installed, 'entry.mjs') },
          } : {}),
        },
      }),
    };
  });
  const client = { request: connectedRequest };
  const requestGateway = vi.fn(async () => {
    throw new Error('Managed installs must not start or recover Gateway through an ordinary request');
  });
  const runCommand = vi.fn(async (_executable: string, args: string[]) => {
    expect(stopped).toBe(true);
    expect(configMutation).toBe(true);
    expect(args.slice(1, 3)).toEqual(['plugins', 'install']);
    sources.push(args[3]);
    await publishSource(args[3]);
    committed = true;
    return {
      exitCode: 0, stdout: 'Installed plugin: package-plugin\nSaved for the next Gateway start.', stderr: '',
    };
  });
  const restartGatewayAfterMutation = vi.fn(async () => ({ phase: 'running' }));
  const inspectNetworkPolicy = vi.fn((_directory: string) => null);
  const service = new OpenClawExtensionImportService({
    getOpenClawEngineManager: () => manager,
    getConnectedGatewayClient: () => connected ? client : null,
    getNativeSkillIds: () => options.nativeSkillIds ?? [],
    requestGateway,
    runCommand,
    restartGatewayAfterMutation,
    ...(options.directoryOperations ? { directoryOperations: options.directoryOperations } : {}),
    releaseInstallFileLocks: options.releaseInstallFileLocks,
    runConfigMutationExclusive: async operation => {
      expect(configMutation).toBe(false);
      configMutation = true;
      try { return await operation(options.managedMcp); }
      finally { configMutation = false; }
    },
    outboundHeaderPolicy: {
      inspectExtension: inspectNetworkPolicy,
      reconcile: () => ({
        enabled: false, groups: [], digest:
          (committed && options.policyChanged) || (activated && options.policyChangedOnActivation)
            ? 'changed' : 'stable',
      }),
    },
  });
  const applyPackageMutation: ApplyExtensionPackageMutation = vi.fn(async (target, operation) => {
    expect(configMutation).toBe(false);
    targets.push(target);
    stopped = options.stopped === true;
    try {
      return await operation(stopped ? ExtensionPackageLifecycleMode.STOPPED : ExtensionPackageLifecycleMode.HOT);
    } finally {
      // Recovery can enter the same config queue only after the write releases it.
      expect(configMutation).toBe(false);
      stopped = false;
    }
  });
  return {
    service, source, installed, configPath, manager, sources, targets, applyPackageMutation,
    connectedRequest, requestGateway, runCommand, restartGatewayAfterMutation, inspectNetworkPolicy,
    disconnect: () => { connected = false; },
    inConfigMutation: () => configMutation,
  };
}

test.each([
  { enableOnFirstInstall: false, preserveActivation: false },
  { enableOnFirstInstall: true, preserveActivation: true },
])('installs a managed plain package through one live native request: %o', async intent => {
  const f = routedFixture();
  const onInstalled = vi.fn(async result => result);
  const result = await f.service.importPath(f.source, undefined, {
    ...intent,
    applyPackageMutation: f.applyPackageMutation, onInstalled,
  });
  expect(result).toMatchObject({ success: true, extensionId: 'package-plugin', installPath: f.installed });
  expect(f.connectedRequest).toHaveBeenCalledExactlyOnceWith('plugins.install', {
    source: 'local', path: f.sources[0], mode: 'update',
    ...(intent.preserveActivation ? { enable: false } : {}),
  }, { timeoutMs: 600_000 });
  expect(f.sources[0]).not.toBe(f.source);
  expect(f.inspectNetworkPolicy.mock.calls.filter(([directory]) => directory !== f.installed))
    .toEqual([[f.sources[0]]]);
  expect(f.targets[0]).toMatchObject({
    nativePluginIds: ['package-plugin'], sourceDirectory: f.sources[0], installPath: f.installed,
  });
  expect(onInstalled).toHaveBeenCalledExactlyOnceWith(result);
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  expect(fs.existsSync(f.sources[0])).toBe(false);
});

test.each([
  { selectedEntry: true, declaresMcp: false, skipsSync: true },
  { selectedEntry: true, declaresMcp: true, skipsSync: false },
  { selectedEntry: false, declaresMcp: false, skipsSync: false },
])('uses the exact native install receipt to avoid unrelated MCP discovery: %o', async spec => {
  const f = routedFixture({ selectedEntry: spec.selectedEntry });
  fs.writeFileSync(path.join(f.source, 'package.json'), JSON.stringify({
    name: 'package-plugin', openclaw: { extensions: ['./entry.mjs'] },
  }));
  fs.writeFileSync(path.join(f.source, 'entry.mjs'), 'export default {};');
  fs.writeFileSync(path.join(f.source, 'openclaw.plugin.json'), JSON.stringify({
    id: 'package-plugin',
    configSchema: { type: 'object' },
    ...(spec.declaresMcp ? { mcpServers: {} } : {}),
  }));

  const result = await f.service.importPath(f.source, undefined, { applyPackageMutation: f.applyPackageMutation });

  expect(result.success).toBe(true);
  expect(result.nativeMcpDataSyncAttempted).toBe(spec.skipsSync ? true : undefined);
  expect(f.connectedRequest).toHaveBeenCalledOnce();
});

test.each([
  { input: 'directory', enabled: true },
  { input: 'archive', enabled: false },
])('updates a companion from a frozen $input preserving enabled=$enabled', async ({ input, enabled }) => {
  const f = routedFixture({ companion: true });
  fs.cpSync(f.source, f.installed, { recursive: true });
  const config = { plugins: {
    allow: ['package-plugin'], entries: { 'package-plugin': { enabled, config: { label: 'saved' } } },
  } };
  fs.writeFileSync(f.configPath, JSON.stringify(config));
  let selectedSource = f.source;
  if (input === 'archive') {
    selectedSource = path.join(fixtureRoot, 'companion.tgz');
    await tar.create({ cwd: fixtureRoot, file: selectedSource, gzip: true }, [path.basename(f.source)]);
  }

  const result = await f.service.importPath(selectedSource, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result).toMatchObject({ success: true, extensionId: 'package-plugin' });
  expect(f.connectedRequest).toHaveBeenCalledExactlyOnceWith('plugins.install', {
    source: 'local', path: f.sources[0], mode: 'update', enable: false,
  }, { timeoutMs: 600_000 });
  if (input === 'archive') expect(f.sources[0]).toMatch(/\.tgz$/);
  expect(f.sources[0]).not.toBe(selectedSource);
  expect(JSON.parse(fs.readFileSync(f.configPath, 'utf8'))).toEqual(config);
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test('does not retry an explicitly not-entered companion install on a retired connection', async () => {
  const f = routedFixture({ companion: true });
  f.connectedRequest.mockImplementationOnce(async () => {
    f.disconnect();
    throw Object.assign(new Error(
      'Another plugin or config operation is already running; retry when it completes.',
    ), { code: 'UNAVAILABLE', gatewayCode: 'UNAVAILABLE', retryable: true, retryAfterMs: 1 });
  });

  const result = await f.service.importPath(f.source, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result).toMatchObject({ success: false, error: 'OpenClaw gateway client is unavailable.' });
  expect(result.installSourceInUse).not.toBe(true);
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test.each([{ restartRequired: true }, { policyChanged: true }])(
  'uses the existing convergence when Native or the network requires a companion restart: %j', async outcome => {
    const f = routedFixture({ companion: true, ...outcome });
    const result = await f.service.importPath(f.source, undefined, {
      applyPackageMutation: f.applyPackageMutation,
    });
    expect(result).toMatchObject({ success: true, extensionId: 'package-plugin' });
    expect(f.connectedRequest).toHaveBeenCalledOnce();
    expect(f.restartGatewayAfterMutation).toHaveBeenCalledOnce();
    expect(f.runCommand).not.toHaveBeenCalled();
  },
);

test('retains the companion source after an unknown reply without a restart or replay', async () => {
  const f = routedFixture({ companion: true, outcome: 'unknown' });
  const result = await f.service.importPath(f.source, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  });
  expect(result).toMatchObject({ success: false, installSourceInUse: true });
  expect(fs.existsSync(f.targets[0].sourceDirectory!)).toBe(true);
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test('updates once despite an advisory Explorer handle and preserves the disabled state', async () => {
  const findLockingProcesses = vi.fn(async () => ({
    available: true, processes: [{ name: 'explorer', pid: 12996 }],
  }));
  const f = routedFixture({
    marketplaceDisabled: true,
    directoryOperations: new ManagedDirectoryOperationCoordinator({ findLockingProcesses }),
  });
  fs.mkdirSync(f.installed, { recursive: true });
  fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'),
    JSON.stringify({ id: 'package-plugin', version: '1.0.0' }));
  fs.writeFileSync(path.join(f.source, 'openclaw.plugin.json'),
    JSON.stringify({ id: 'package-plugin', version: '2.0.0' }));
  const originalConfig = fs.readFileSync(f.configPath, 'utf8');

  const result = await f.service.importPath(f.source, undefined, {
    enableOnFirstInstall: true,
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result).toMatchObject({ success: true, extensionId: 'package-plugin' });
  expect(f.connectedRequest).toHaveBeenCalledExactlyOnceWith('plugins.install', {
    source: 'local', path: f.sources[0], mode: 'update', enable: false,
  }, { timeoutMs: 600_000 });
  expect(findLockingProcesses).not.toHaveBeenCalled();
  expect(JSON.parse(fs.readFileSync(path.join(f.installed, 'openclaw.plugin.json'), 'utf8')).version)
    .toBe('2.0.0');
  expect(fs.readFileSync(f.configPath, 'utf8')).toBe(originalConfig);
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test('diagnoses an explicit native update rejection after dispatch and keeps its recovery details', async () => {
  const findLockingProcesses = vi.fn(async () => {
    expect(f.connectedRequest).toHaveBeenCalledOnce();
    return { available: true, processes: [{ name: 'explorer', pid: 12996 }] };
  });
  const f = routedFixture({
    marketplaceDisabled: true,
    directoryOperations: new ManagedDirectoryOperationCoordinator({ findLockingProcesses }),
  });
  fs.mkdirSync(f.installed, { recursive: true });
  const oldManifest = JSON.stringify({ id: 'package-plugin', version: '1.0.0' });
  fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'), oldManifest);
  const backupPath = path.join(fixtureRoot, 'native-retained-backup');
  fs.cpSync(f.installed, backupPath, { recursive: true });
  const nativeReason = `EPERM: operation not permitted, rename; could not restore existing install; backup recovery path: ${backupPath}`;
  f.connectedRequest.mockRejectedValueOnce(Object.assign(new Error(nativeReason), {
    gatewayCode: 'UNAVAILABLE',
  }));
  const originalConfig = fs.readFileSync(f.configPath, 'utf8');

  const result = await f.service.importPath(f.source, undefined, {
    preserveActivation: true,
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result).toMatchObject({
    success: false, failedStage: 'installing', error: expect.stringContaining(nativeReason),
  });
  expect(result.error).toContain('explorer (PID 12996)');
  expect(result.installationCommitted).not.toBe(true);
  expect(result.installSourceInUse).not.toBe(true);
  expect(result.fileLockTarget).toBeUndefined();
  expect(findLockingProcesses).toHaveBeenCalledExactlyOnceWith(f.installed, { includeProcessIdentity: true });
  expect(fs.readFileSync(path.join(f.installed, 'openclaw.plugin.json'), 'utf8')).toBe(oldManifest);
  expect(fs.readFileSync(path.join(backupPath, 'openclaw.plugin.json'), 'utf8')).toBe(oldManifest);
  expect(fs.readFileSync(f.configPath, 'utf8')).toBe(originalConfig);
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test.skipIf(process.platform !== 'win32').each([
  'released', 'junction', 'rollback incomplete', 'directory changed', 'changed before refusal',
  'release failed', 'still locked', 'changed during admission',
] as const)('handles a locked old package backup within the update (%s)', async outcome => {
  const owner = { name: 'node', pid: 12996, creationTime: '134385000000000001' };
  const releaseInstallFileLocks = vi.fn(async (_target: ExtensionFileLockTarget) => {
    expect(f.inConfigMutation()).toBe(true);
    return outcome !== 'release failed';
  });
  const findLockingProcesses = vi.fn(async () => {
    if (outcome === 'directory changed') {
      fs.renameSync(f.installed, `${f.installed}-original`);
      fs.mkdirSync(f.installed);
    }
    return { available: true, processes: [{ ...owner, path: path.join(f.installed, 'skills') }] };
  });
  const f = routedFixture({
    directoryOperations: new ManagedDirectoryOperationCoordinator({ findLockingProcesses }),
    releaseInstallFileLocks,
  });
  fs.mkdirSync(f.installed, { recursive: true });
  writeNativePackage(f.installed);
  if (outcome === 'junction') {
    const logicalState = path.dirname(path.dirname(f.installed));
    const physicalState = path.join(fixtureRoot, "physical 'state'");
    fs.renameSync(logicalState, physicalState);
    fs.symlinkSync(physicalState, logicalState, 'junction');
  }
  const nativePath = fs.realpathSync.native(f.installed);
  const backup = path.join(path.dirname(nativePath), '.openclaw-install-backups', 'package-plugin-fixture');
  const message = `failed to copy plugin: Error: Windows package plugin backup rename failed after 16 attempts: ${nativePath} -> ${backup}: EPERM: operation not permitted, rename '${nativePath}' -> '${backup}'. Close processes holding this installation and check its permissions before retrying.. Files may be held by another process; stop the Gateway and retry this update.`;
  const rejection = Object.assign(new Error(message + (outcome === 'rollback incomplete'
    ? `; backup recovery path: ${backup}` : '')), {
    gatewayCode: 'UNAVAILABLE', details: { pluginInstallRejected: true },
  });
  f.connectedRequest.mockImplementationOnce(async () => {
    if (outcome === 'changed before refusal') {
      fs.renameSync(f.installed, `${f.installed}-original`);
      fs.mkdirSync(f.installed);
    }
    throw rejection;
  });
  if (outcome === 'still locked') f.connectedRequest.mockRejectedValueOnce(rejection);
  if (outcome === 'changed during admission') f.connectedRequest.mockImplementationOnce(async () => {
    fs.renameSync(f.installed, `${f.installed}-original`);
    fs.mkdirSync(f.installed);
    throw Object.assign(new Error('Another plugin or config operation is already running; retry when it completes.'), {
      gatewayCode: 'UNAVAILABLE', retryable: true, retryAfterMs: 1,
    });
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const result = await f.service.importPath(f.source, undefined, {
    preserveActivation: true,
    applyPackageMutation: f.applyPackageMutation,
  });

  const success = outcome === 'released' || outcome === 'junction';
  const retried = success || outcome === 'still locked' || outcome === 'changed during admission';
  expect(result.success).toBe(success);
  expect(f.connectedRequest).toHaveBeenCalledTimes(retried ? 2 : 1);
  if (retried) expect(f.connectedRequest.mock.calls[0]).toEqual(f.connectedRequest.mock.calls[1]);
  const canRelease = outcome !== 'rollback incomplete' && outcome !== 'directory changed' && outcome !== 'changed before refusal';
  expect(releaseInstallFileLocks).toHaveBeenCalledTimes(canRelease ? 1 : 0);
  if (canRelease) expect(releaseInstallFileLocks.mock.calls[0][0]).toMatchObject({
    directory: f.installed, processes: [expect.objectContaining(owner)],
  });
  if (outcome === 'still locked') expect(result.fileLockTarget).toBeDefined();
  if (outcome === 'directory changed' || outcome === 'changed before refusal') expect(result.fileLockTarget).toBeUndefined();
  if (outcome === 'changed during admission') {
    expect(result.error).toBe(t('extensionPackageOwnershipUnconfirmed'));
    expect(result.installSourceInUse).toBeUndefined();
  }
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test('retains both ends of a long native update failure while redacting credentials before logging', async () => {
  const findLockingProcesses = vi.fn(async () => ({
    available: true, processes: [{ name: 'explorer', pid: 12996 }],
  }));
  const f = routedFixture({
    directoryOperations: new ManagedDirectoryOperationCoordinator({ findLockingProcesses }),
  });
  fs.mkdirSync(f.installed, { recursive: true });
  fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'), '{"id":"package-plugin"}');
  const backupPath = path.join(fixtureRoot, 'native-retained-backup');
  const nativeReason = [
    '\u001b[31mEPERM: original update rename failure\u001b[0m',
    'Authorization: Bearer fixture-sensitive-authorization',
    '_authToken=fixture-sensitive-npm-token',
    String.raw`--token "C:\credential-private\私密 目录\fixture-sensitive-path-secret"`,
    String.raw`password="C:\credential-private\私密 目录\config"`,
    'native diagnostic context '.repeat(90),
    `Could not restore existing install; backup recovery path: ${backupPath}`,
  ].join('\n');
  f.connectedRequest.mockRejectedValueOnce(Object.assign(new Error(nativeReason), {
    gatewayCode: 'UNAVAILABLE',
  }));
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

  const result = await f.service.importPath(f.source, undefined, {
    preserveActivation: true,
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result).toMatchObject({ success: false, failedStage: 'installing' });
  expect(result.error).toContain('EPERM: original update rename failure');
  expect(result.error).toContain('Could not restore existing install; backup recovery path:');
  expect(result.error).toContain(backupPath);
  expect(result.error).toContain('explorer (PID 12996)');
  const logged = errorLog.mock.calls.flat().join('\n');
  for (const output of [result.error!, logged]) {
    expect(output).not.toContain('fixture-sensitive-authorization');
    expect(output).not.toContain('fixture-sensitive-npm-token');
    expect(output).not.toContain('credential-private');
    expect(output).not.toContain('fixture-sensitive-path-secret');
    expect(output).not.toContain('\u001b[31m');
  }
  expect(errorLog).toHaveBeenCalledOnce();
  expect(findLockingProcesses).toHaveBeenCalledExactlyOnceWith(f.installed, { includeProcessIdentity: true });
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test.each([false, true])('redacts credentials and pins the directory before the update diagnostic (directory replaced: %s)', async replaceDirectory => {
  const findLockingProcesses = vi.fn(async () => {
    if (replaceDirectory) {
      fs.renameSync(f.installed, `${f.installed}-original`);
      fs.mkdirSync(f.installed);
    }
    return { available: true, processes: [{ name: 'explorer', pid: 12996 }] };
  });
  const f = routedFixture({
    directoryOperations: new ManagedDirectoryOperationCoordinator({ findLockingProcesses }),
  });
  fs.mkdirSync(f.installed, { recursive: true });
  fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'), '{"id":"package-plugin"}');
  const original = fs.lstatSync(f.installed, { bigint: true });
  const message = `EPERM: ${JSON.stringify({
    message: String.raw`--token "C:\fixture-private\私密 credential-tail\secret"`,
    directory: f.installed,
  })}`;
  f.connectedRequest.mockRejectedValueOnce(Object.assign(new Error(message), { gatewayCode: 'UNAVAILABLE' }));
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

  const result = await f.service.importPath(f.source, undefined, {
    preserveActivation: true,
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result).toMatchObject({ success: false, failedStage: 'installing' });
  expect(result.error).toContain('EPERM:');
  expect(result.error).toContain(JSON.stringify(f.installed));
  if (process.platform === 'win32') {
    expect(result.error).not.toContain('explorer (PID 12996)');
    expect(result.fileLockTarget).toMatchObject({
      directory: f.installed,
      device: original.dev,
      inode: original.ino,
      processes: [{ name: 'explorer', pid: 12996 }],
    });
    if (replaceDirectory) expect(fs.lstatSync(f.installed, { bigint: true }).ino).not.toBe(original.ino);
  }
  for (const text of [result.error!, errorLog.mock.calls.flat().join('\n')]) {
    expect(text).not.toContain('fixture-private');
    expect(text).not.toContain('credential-tail');
  }
  expect(findLockingProcesses).toHaveBeenCalledExactlyOnceWith(f.installed, { includeProcessIdentity: true });
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test('keeps a lost update reply unknown when its transport message includes filesystem wording', async () => {
  const findLockingProcesses = vi.fn(async () => ({
    available: true, processes: [{ name: 'explorer', pid: 12996 }],
  }));
  const restoreNativeMcpData = vi.fn(async () => true);
  const f = routedFixture({
    marketplaceDisabled: true,
    managedMcp: {
      suspendNativeMcpData: vi.fn(async () => true),
      restoreNativeMcpData,
    },
    directoryOperations: new ManagedDirectoryOperationCoordinator({ findLockingProcesses }),
  });
  fs.mkdirSync(f.installed, { recursive: true });
  const oldManifest = JSON.stringify({ id: 'package-plugin', version: '1.0.0' });
  fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'), oldManifest);
  f.connectedRequest.mockRejectedValueOnce(Object.assign(
    new Error('Native update response lost while reporting EPERM rename'),
    { code: 'CLIENT_TIMEOUT', requestSent: true },
  ));
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  const result = await f.service.importPath(f.source, undefined, {
    preserveActivation: true,
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result).toMatchObject({
    success: false, installSourceInUse: true,
    error: t('extensionGatewayResponseTimedOut'),
  });
  expect(result.installationCommitted).not.toBe(true);
  expect(result.fileLockTarget).toBeUndefined();
  expect(findLockingProcesses).not.toHaveBeenCalled();
  expect(restoreNativeMcpData).not.toHaveBeenCalled();
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  const installSource = f.connectedRequest.mock.calls[0][1].path;
  expect(fs.existsSync(installSource)).toBe(true);
  expect(fs.readFileSync(path.join(f.installed, 'openclaw.plugin.json'), 'utf8')).toBe(oldManifest);
  const retained = fs.realpathSync(path.dirname(installSource));
  expect(path.basename(retained).startsWith('extension-install-source-')).toBe(true);
  fs.rmSync(retained, { recursive: true, force: true });
});

test.each([false, true])('retires the old managed launch during a live replacement (marketplace: %s)', async marketplace => {
  const order: string[] = [];
  const managedMcp = {
    suspendNativeMcpData: vi.fn<OpenClawConfigMutationContext['suspendNativeMcpData']>(async (ids, isCurrent, target) => {
      expect(ids).toEqual(['package-plugin']);
      expect(target?.installPath).toBe(f.installed);
      expect(isCurrent()).toBe(true);
      expect(f.inConfigMutation()).toBe(true);
      expect(JSON.parse(fs.readFileSync(manifest, 'utf8')).version).toBe('1.0.0');
      order.push('suspend');
      return true;
    }),
    restoreNativeMcpData: vi.fn(async (_ids: readonly string[], isCurrent: () => boolean) => {
      expect(isCurrent()).toBe(true);
      expect(f.inConfigMutation()).toBe(true);
      expect(JSON.parse(fs.readFileSync(manifest, 'utf8')).version).toBe('2.0.0');
      order.push('restore');
      return true;
    }),
  };
  const f = routedFixture({ managedMcp, policyChanged: true, reusableNetwork: true });
  const manifest = path.join(f.installed, 'openclaw.plugin.json');
  fs.mkdirSync(f.installed, { recursive: true });
  fs.writeFileSync(manifest, '{"id":"package-plugin","version":"1.0.0"}');
  fs.writeFileSync(path.join(f.source, 'openclaw.plugin.json'), '{"id":"package-plugin","version":"2.0.0"}');
  fs.writeFileSync(f.configPath, '{"plugins":{"entries":{"package-plugin":{"enabled":true}}}}');
  const native = f.connectedRequest.getMockImplementation()!;
  f.connectedRequest.mockImplementationOnce(async (...args) => {
    expect(order).toEqual(['suspend']);
    order.push('replace');
    return native(...args);
  });

  const result = await f.service.importPath(f.source, undefined, {
    preserveActivation: marketplace,
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result).toMatchObject({ success: true, nativeMcpDataSyncAttempted: true });
  expect(order).toEqual(['suspend', 'replace', 'restore']);
  expect(f.connectedRequest).toHaveBeenCalledExactlyOnceWith('plugins.install', {
    source: 'local', path: f.sources[0], mode: 'update', enable: false,
  }, { timeoutMs: 600_000 });
  expect(JSON.parse(fs.readFileSync(f.configPath, 'utf8')).plugins.entries['package-plugin'].enabled).toBe(true);
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test.skipIf(process.platform !== 'win32').each([true, false])(
  'pauses extension MCP before disable and restores it only after a valid receipt (%s)',
  async acknowledged => {
    const order: string[] = [];
    const managedMcp = {
      suspendNativeMcpData: vi.fn<OpenClawConfigMutationContext['suspendNativeMcpData']>(async (ids, isCurrent, target) => {
        expect(ids).toEqual(['package-plugin']);
        expect(isCurrent()).toBe(true);
        expect(target?.installPath).toBe(f.installed);
        expect(f.inConfigMutation()).toBe(true);
        order.push('suspend');
        return true;
      }),
      restoreNativeMcpData: vi.fn(async () => {
        order.push('restore');
        return true;
      }),
    };
    const f = routedFixture({ managedMcp });
    fs.mkdirSync(f.installed, { recursive: true });
    fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'), '{"id":"package-plugin"}');
    f.connectedRequest.mockImplementationOnce(async () => {
      order.push('disable');
      return { ok: acknowledged, restartRequired: false };
    });

    await expect(f.service.setEnabled('package-plugin', false)).resolves.toMatchObject(acknowledged
      ? { success: true } : { success: false, operationUnconfirmed: true });
    expect(order).toEqual(acknowledged ? ['suspend', 'disable', 'restore'] : ['suspend', 'disable']);
    expect(f.connectedRequest).toHaveBeenCalledWith(
      'plugins.setEnabled', { pluginId: 'package-plugin', enabled: false }, { timeoutMs: 90_000 },
    );
    expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
  },
);

test.skipIf(process.platform !== 'win32').each([false, true])(
  'a later confirmed enable resumes an earlier suspension even if skill sync fails (%s)',
  async skillSyncFails => {
    const managedMcp = {
      suspendNativeMcpData: vi.fn(async () => false),
      restoreNativeMcpData: vi.fn(async () => true),
    };
    const f = routedFixture({ managedMcp, nativeSkillIds: skillSyncFails ? ['fixture-skill'] : [] });
    const config = { mcp: { servers: {} } };
    const publication = suspendNativeMcpDataServers(config, new Set(['package-plugin']), path.dirname(f.configPath),
      f.configPath, new Set(), [{ name: 'workbench', owner: 'package-plugin' }]);
    publishNativeMcpDataReceipt(f.configPath, publication?.receipt, () =>
      fs.writeFileSync(f.configPath, JSON.stringify(config)));
    f.connectedRequest.mockResolvedValueOnce({ ok: true, restartRequired: false });
    if (skillSyncFails) f.connectedRequest.mockResolvedValueOnce({ ok: false, restartRequired: false });

    await expect(f.service.setEnabled('package-plugin', true)).resolves.toMatchObject(skillSyncFails
      ? { success: false, error: t('extensionSkillSyncFailed') } : { success: true });
    expect(managedMcp.suspendNativeMcpData).not.toHaveBeenCalled();
    expect(managedMcp.restoreNativeMcpData).toHaveBeenCalledWith(['package-plugin'], expect.any(Function), undefined);
    expect(f.connectedRequest).toHaveBeenCalledTimes(skillSyncFails ? 2 : 1);
  },
);

test.each([false, true])('restores the old service after an unsent update (restore failure: %s)', async restoreFailed => {
  const managedMcp = {
    suspendNativeMcpData: vi.fn(async () => true),
    restoreNativeMcpData: vi.fn(async () => {
      if (restoreFailed) throw new Error('Could not apply MCP configuration');
      return true;
    }),
  };
  const f = routedFixture({ managedMcp, outcome: 'not-sent' });
  fs.mkdirSync(f.installed, { recursive: true });
  fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'), '{"id":"package-plugin","version":"1.0.0"}');

  const result = await f.service.importPath(f.source, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result.success).toBe(false);
  if (restoreFailed) {
    expect(result).toMatchObject({ refreshWarning: true });
    expect(result.operationFailedStage ?? result.failedStage).toBe('installing');
    expect(result.error).toEqual([
      'Connection retired', t('extensionNativeMcpServiceRestoreFailed'), 'Could not apply MCP configuration',
    ].join('\n'));
  } else {
    expect(result.error).toBe('Connection retired');
  }
  expect(managedMcp.restoreNativeMcpData).toHaveBeenCalledOnce();
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test('preserves the disabled state and reports a native restart requirement without restarting', async () => {
  const managedMcp = {
    suspendNativeMcpData: vi.fn(async () => false),
    restoreNativeMcpData: vi.fn(async () => true),
  };
  const f = routedFixture({ managedMcp, marketplaceDisabled: true, restartRequired: true });
  fs.mkdirSync(f.installed, { recursive: true });
  fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'), '{"id":"package-plugin"}');

  const result = await f.service.importPath(f.source, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  });

  expect(result).toMatchObject({
    success: false, installationCommitted: true, error: t('extensionOnlineUpdateRequiresRestart'),
  });
  expect(JSON.parse(fs.readFileSync(f.configPath, 'utf8')).plugins.entries['package-plugin'].enabled).toBe(false);
  expect(managedMcp.restoreNativeMcpData).not.toHaveBeenCalled();
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test('keeps the confirmed replacement and approval when background service restoration fails', async () => {
  const managedMcp = {
    suspendNativeMcpData: vi.fn(async () => true),
    restoreNativeMcpData: vi.fn(async () => { throw new Error('MCP reload did not finish'); }),
  };
  const f = routedFixture({ managedMcp });
  fs.mkdirSync(f.installed, { recursive: true });
  fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'), '{"id":"package-plugin"}');
  const onInstalled = vi.fn(async (result: Awaited<ReturnType<typeof f.service.importPath>>) => {
    expect(result).toEqual({ success: true, extensionId: 'package-plugin', installPath: f.installed });
    return result;
  });

  const result = await f.service.importPath(f.source, undefined, {
    applyPackageMutation: f.applyPackageMutation, onInstalled,
  });

  expect(onInstalled).toHaveBeenCalledOnce();
  expect(result).toMatchObject({
    success: true, refreshWarning: true,
    operationFailedStage: PluginOperationStage.APPLYING_CONFIGURATION,
    error: `${t('extensionNativeMcpServiceRestoreFailed')}\nMCP reload did not finish`,
  });
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test.each([
  { restartRequired: false, policyChanged: true, reason: 'extension-network-policy-change' },
  { restartRequired: true, policyChanged: false, reason: 'extension-import' },
  { restartRequired: true, policyChanged: true, reason: 'extension-import' },
])('preserves the precise required restart reason: $reason', async scenario => {
  const f = routedFixture(scenario);
  expect(await f.service.importPath(f.source, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  })).toMatchObject({ success: true });
  if (scenario.restartRequired && scenario.policyChanged) {
    expect(f.restartGatewayAfterMutation).toHaveBeenCalledExactlyOnceWith(scenario.reason, {
      networkPolicyChanged: true,
    });
  } else {
    expect(f.restartGatewayAfterMutation).toHaveBeenCalledExactlyOnceWith(scenario.reason);
  }
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.runCommand).not.toHaveBeenCalled();
});

test.each(['unknown', 'persisted-error', 'incomplete', 'not-sent'] as const)(
  'retains native evidence without replay after a managed %s outcome', async outcome => {
    const f = routedFixture({ outcome });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await f.service.importPath(f.source, undefined, {
      applyPackageMutation: f.applyPackageMutation,
    });
    expect(result.success).toBe(false);
    expect(result.installationCommitted).toBe(
      outcome === 'persisted-error' || outcome === 'incomplete' ? true : undefined);
    expect(result.installSourceInUse).toBe(outcome === 'unknown' ? true : undefined);
    expect(fs.existsSync(f.sources[0])).toBe(outcome === 'unknown');
    expect(f.connectedRequest).toHaveBeenCalledOnce();
    expect(f.requestGateway).not.toHaveBeenCalled();
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
    if (outcome === 'unknown') {
      const retained = fs.realpathSync(path.dirname(f.sources[0]));
      expect(path.basename(retained).startsWith('extension-install-source-')).toBe(true);
      fs.rmSync(retained, { recursive: true, force: true });
    }
  },
);

test('selects a stopped companion install before writes and approves before releasing the config lane', async () => {
  const f = routedFixture({ companion: true, stopped: true });
  const onInstalled = vi.fn(async result => {
    expect(f.inConfigMutation()).toBe(true);
    expect(f.manager.isGatewayMutationInProgress()).toBe(true);
    return result;
  });
  expect(await f.service.importPath(f.source, undefined, {
    applyPackageMutation: f.applyPackageMutation, onInstalled,
  })).toMatchObject({ success: true });
  expect(f.runCommand).toHaveBeenCalledOnce();
  expect(f.runCommand.mock.calls[0][1]).toContain('--no-enable');
  expect(f.connectedRequest).not.toHaveBeenCalled();
  expect(onInstalled).toHaveBeenCalledOnce();
});

test('passes the actual broken companion destination to the lifecycle owner before replacing it', async () => {
  const f = routedFixture();
  fs.mkdirSync(path.join(f.installed, 'app'), { recursive: true });
  fs.writeFileSync(path.join(f.installed, 'openclaw.plugin.json'), '{broken');
  fs.writeFileSync(path.join(f.installed, 'app', 'app.artifact.json'), '{}');
  expect(await f.service.importPath(f.source, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  })).toMatchObject({ success: true });
  expect(f.targets[0].installPath).toBe(f.installed);
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.connectedRequest).toHaveBeenCalledOnce();
});

test('uses the frozen source when the original changes after lifecycle classification', async () => {
  const f = routedFixture();
  const originalApply = f.applyPackageMutation;
  const applyPackageMutation: ApplyExtensionPackageMutation = (target, operation) => {
    fs.writeFileSync(path.join(f.source, 'openclaw.plugin.json'), '{"id":"other-app"}');
    fs.mkdirSync(path.join(f.source, 'app'));
    fs.writeFileSync(path.join(f.source, 'app', 'app.artifact.json'), '{}');
    return originalApply(target, operation);
  };
  expect(await f.service.importPath(f.source, undefined, {
    applyPackageMutation,
  })).toMatchObject({ success: true, extensionId: 'package-plugin' });
  expect(fs.readFileSync(path.join(f.installed, 'openclaw.plugin.json'), 'utf8'))
    .toBe('{"id":"package-plugin"}');
  expect(fs.existsSync(path.join(f.installed, 'app'))).toBe(false);
  expect(f.runCommand).not.toHaveBeenCalled();
});

test('retains the frozen archive and its inspection tree after an unknown native installation', async () => {
  const f = routedFixture({ outcome: 'unknown' });
  const archive = path.join(fixtureRoot, 'managed-package.tgz');
  await tar.create({ file: archive, cwd: fixtureRoot }, [path.basename(f.source)]);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const result = await f.service.importPath(archive, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  });
  expect(result).toMatchObject({ success: false, installSourceInUse: true });
  expect(f.sources[0]).not.toBe(archive);
  expect(f.sources[0]).toMatch(/\.tgz$/);
  expect(fs.statSync(f.sources[0]).isFile()).toBe(true);
  expect(fs.existsSync(path.join(f.targets[0].sourceDirectory!, 'openclaw.plugin.json'))).toBe(true);
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  const retainedArchive = fs.realpathSync(path.dirname(f.sources[0]));
  const retainedInspection = fs.realpathSync(path.dirname(f.targets[0].sourceDirectory!));
  expect(path.basename(retainedArchive).startsWith('extension-install-archive-')).toBe(true);
  expect(path.basename(retainedInspection).startsWith('justdo-extension-import-')).toBe(true);
  fs.rmSync(retainedArchive, { recursive: true, force: true });
  fs.rmSync(retainedInspection, { recursive: true, force: true });
});

test('installs the frozen archive when the user archive changes after inspection', async () => {
  const f = routedFixture();
  const archive = path.join(fixtureRoot, 'managed-package.tgz');
  await tar.create({ file: archive, cwd: fixtureRoot }, [path.basename(f.source)]);
  const frozenBytes = fs.readFileSync(archive);
  const applyPackageMutation: ApplyExtensionPackageMutation = (target, operation) => {
    fs.writeFileSync(archive, 'changed archive');
    return f.applyPackageMutation(target, operation);
  };
  const installedSourceBytes: Buffer[] = [];
  const nativeRequest = f.connectedRequest.getMockImplementation()!;
  f.connectedRequest.mockImplementation(async (method, params) => {
    installedSourceBytes.push(fs.readFileSync(params.path));
    return nativeRequest(method, params);
  });
  expect(await f.service.importPath(archive, undefined, {
    applyPackageMutation,
  })).toMatchObject({ success: true, extensionId: 'package-plugin' });
  expect(f.sources[0]).toMatch(/\.tgz$/);
  expect(installedSourceBytes).toEqual([frozenBytes]);
  expect(fs.readFileSync(path.join(f.installed, 'openclaw.plugin.json'), 'utf8'))
    .toBe('{"id":"package-plugin"}');
  expect(fs.existsSync(f.sources[0])).toBe(false);
  expect(fs.existsSync(f.targets[0].sourceDirectory!)).toBe(false);
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.runCommand).not.toHaveBeenCalled();
});

test('classifies the native package directory before a misleading archive root manifest', async () => {
  const f = routedFixture();
  const archiveRoot = path.join(fixtureRoot, 'mixed-archive');
  const packageRoot = path.join(archiveRoot, 'package');
  fs.mkdirSync(path.join(packageRoot, 'app'), { recursive: true });
  fs.writeFileSync(path.join(archiveRoot, 'openclaw.plugin.json'), '{"id":"misleading-root"}');
  writeNativePackage(packageRoot);
  fs.writeFileSync(path.join(packageRoot, 'app', 'app.artifact.json'), '{}');
  const archive = path.join(fixtureRoot, 'mixed-package.tgz');
  await tar.create({ file: archive, cwd: archiveRoot }, ['openclaw.plugin.json', 'package']);
  expect(await f.service.importPath(archive, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  })).toMatchObject({ success: true, extensionId: 'package-plugin' });
  expect(path.basename(f.targets[0].sourceDirectory!)).toBe('package');
  expect(f.targets[0].nativePluginIds).toEqual(['package-plugin']);
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.connectedRequest).toHaveBeenCalledOnce();
  expect(f.connectedRequest.mock.calls[0][1]).toMatchObject({ enable: false });
});

test.each([false, true])('rejects an unsupported archive root even with a native manifest marker (%s)', async decoyManifest => {
  const f = routedFixture();
  const root = path.join(fixtureRoot, 'mixed-archive');
  fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), '{"name":"foreign"}');
  fs.cpSync(f.source, path.join(root, 'extension'), { recursive: true });
  if (decoyManifest) {
    fs.writeFileSync(path.join(root, 'openclaw.plugin.json'), '{"id":"foreign"}');
    fs.writeFileSync(path.join(root, 'package.json'), '{"name":"foreign"}');
  }
  const archive = path.join(fixtureRoot, 'mixed-package.tgz');
  await tar.create({ file: archive, cwd: root }, fs.readdirSync(root));

  await expect(f.service.importPath(archive, undefined, { applyPackageMutation: f.applyPackageMutation }))
    .resolves.toMatchObject({ success: false, error: t('extensionNativeFormatRequired') });
  expect(f.applyPackageMutation).not.toHaveBeenCalled();
  expect(f.connectedRequest).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
});

test('does not start a disconnected Gateway during a managed hot installation', async () => {
  const f = routedFixture();
  f.disconnect();
  expect(await f.service.importPath(f.source, undefined, {
    applyPackageMutation: f.applyPackageMutation,
  })).toMatchObject({ success: false, error: t('extensionInstallMutationUnavailable') });
  expect(f.connectedRequest).not.toHaveBeenCalled();
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
});

test.each([false, true])('keeps marketplace activation on the captured connection (disconnect: %s)', async disconnect => {
  const f = routedFixture({ marketplaceDisabled: true, disconnectAfterInstall: disconnect });
  const result = await f.service.importPath(f.source, undefined, {
    enableOnFirstInstall: true,
    applyPackageMutation: f.applyPackageMutation,
  });
  expect(result.success).toBe(!disconnect);
  expect(f.connectedRequest.mock.calls.map(([method]) => method)).toEqual(disconnect
    ? ['plugins.install'] : ['plugins.install', 'plugins.setEnabled']);
  if (disconnect) expect(result.installationCommitted).toBe(true);
  expect(f.requestGateway).not.toHaveBeenCalled();
  expect(f.runCommand).not.toHaveBeenCalled();
  expect(f.restartGatewayAfterMutation).not.toHaveBeenCalled();
});

test.each([
  { restartRequired: true, activationRestartRequired: true },
  { restartRequired: false, activationRestartRequired: false },
])('converges the combined install and activation receipts once: %o', async native => {
  const f = routedFixture({
    ...native, marketplaceDisabled: true, policyChangedOnActivation: true,
  });
  expect(await f.service.importPath(f.source, undefined, {
    enableOnFirstInstall: true,
    applyPackageMutation: f.applyPackageMutation,
  })).toMatchObject({ success: true });
  expect(f.connectedRequest.mock.calls.map(([method]) => method))
    .toEqual(['plugins.install', 'plugins.setEnabled']);
  if (native.restartRequired) {
    expect(f.restartGatewayAfterMutation).toHaveBeenCalledExactlyOnceWith('extension-import', {
      networkPolicyChanged: true,
    });
  } else {
    expect(f.restartGatewayAfterMutation).toHaveBeenCalledExactlyOnceWith('extension-network-policy-change');
  }
  expect(f.runCommand).not.toHaveBeenCalled();
});

test('checks a missing activation receipt and still honors the installed package restart once', async () => {
  const f = routedFixture({ restartRequired: true, marketplaceDisabled: true, activationUnknown: true });
  const result = await f.service.importPath(f.source, undefined, {
    enableOnFirstInstall: true,
    applyPackageMutation: f.applyPackageMutation,
  });
  expect(result).toMatchObject({
    success: false, installationCommitted: true, operationUnconfirmed: true,
    operationFailedStage: PluginOperationStage.CONFIRMING,
  });
  expect(f.connectedRequest.mock.calls.map(([method]) => method))
    .toEqual(['plugins.install', 'plugins.setEnabled', 'plugins.list']);
  expect(f.restartGatewayAfterMutation).toHaveBeenCalledExactlyOnceWith('extension-import');
  expect(f.runCommand).not.toHaveBeenCalled();
});

test('keeps the committed receipt when selective lifecycle recovery fails after the write', async () => {
  const f = routedFixture({ companion: true, stopped: true });
  const applyPackageMutation: ApplyExtensionPackageMutation = async (target, operation) => {
    await f.applyPackageMutation(target, operation);
    throw new Error('Synthetic reconnection failure');
  };
  const result = await f.service.importPath(f.source, undefined, {
    applyPackageMutation,
  });
  expect(result).toMatchObject({
    success: false, installationCommitted: true, installPath: f.installed,
    operationFailedStage: PluginOperationStage.PREPARING_RUNTIME,
    error: expect.stringContaining('Synthetic reconnection failure'),
  });
  expect(f.runCommand).toHaveBeenCalledOnce();
  expect(f.connectedRequest).not.toHaveBeenCalled();
});
