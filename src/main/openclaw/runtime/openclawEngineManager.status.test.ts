import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rootCertificates } from 'node:tls';

import { app } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

import cliRuntimeFiles from '../../../shared/openclaw/cliRuntimeFiles.json';
import { setLanguage, t } from '../../core/i18n';
import { GatewayConfigReloadMonitor } from './gatewayConfigReloadMonitor';
import { getElectronNodeRuntimePath } from './launch/electronNodeRuntime';
import { OpenClawEngineManager, type OpenClawEngineStatus } from './openclawEngineManager';

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: vi.fn() } }));
vi.mock('../../core/runtime/dependencyManagerConfig', () => ({
  applyDependencyManagerConfigEnv: vi.fn(() => ({})),
}));
vi.mock('../../core/runtime/portableGitRuntime', () => ({ applyPortableGitRuntimeEnv: vi.fn() }));
vi.mock('../../core/runtime/pythonRuntime', () => ({ appendPythonRuntimeToEnv: vi.fn() }));
vi.mock('./launch/electronNodeRuntime', async importOriginal => ({
  ...(await importOriginal<typeof import('./launch/electronNodeRuntime')>()),
  getElectronNodeRuntimePath: vi.fn(() => process.execPath),
  ensureElectronNodeShim: () => null,
  resolveElectronNpmBinDir: () => null,
}));

function createManager(phase: 'starting' | 'running' = 'starting') {
  const manager = Object.setPrototypeOf(
    new EventEmitter(),
    OpenClawEngineManager.prototype,
  ) as OpenClawEngineManager;
  const harness = manager as unknown as {
    status: OpenClawEngineStatus;
    stateDir: string;
    configPath: string;
    systemPromptReplacementRulesPath: string;
    gatewayPort: number;
    resolveRuntimeMetadata: () => { root: string | null; version: string | null };
    ensureBareEntryFiles: ReturnType<typeof vi.fn>;
    ensureGatewayToken: () => string;
    ensureBundledCliShims: () => null;
    readGatewayPort: () => number;
    writeGatewayPort: ReturnType<typeof vi.fn>;
    resolveGatewayPort: ReturnType<typeof vi.fn>;
  };
  harness.status = { phase, version: 'test', message: `Gateway ${phase}`, canRetry: false };
  harness.resolveRuntimeMetadata = () => ({ root: 'fixture-runtime', version: 'test' });
  const statuses: OpenClawEngineStatus[] = [];
  manager.on('status', status => statuses.push(status));
  return { manager, harness, statuses };
}

function createCliManager(directory: string, phase: 'starting' | 'running' = 'running') {
  for (const name of cliRuntimeFiles) fs.writeFileSync(path.join(directory, name), '');
  vi.mocked(app.getPath).mockReturnValue(directory);
  const { manager, harness, statuses } = createManager(phase);
  harness.resolveRuntimeMetadata = () => ({ root: directory, version: 'test' });
  harness.stateDir = directory;
  harness.configPath = path.join(directory, 'openclaw.json');
  harness.systemPromptReplacementRulesPath = path.join(directory, 'prompt-rules.json');
  harness.gatewayPort = 14041;
  harness.ensureBareEntryFiles = vi.fn();
  harness.ensureGatewayToken = () => 'fixture-token';
  harness.ensureBundledCliShims = () => null;
  harness.readGatewayPort = () => 14041;
  harness.writeGatewayPort = vi.fn();
  return { manager, harness, statuses };
}

afterEach(() => {
  vi.restoreAllMocks();
  setLanguage('zh');
});

describe('Gateway lifecycle during runtime environment reads', () => {
  it.each(['zh', 'en'] as const)('localizes bundled Node admission failures in %s and keeps diagnostic secrets redacted', async language => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-status-'));
    try {
      const { manager } = createCliManager(directory);
      const cause = new Error('Bundled Node damaged; token=private-fixture-token');
      vi.mocked(getElectronNodeRuntimePath).mockImplementationOnce(() => { throw cause; });
      const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
      setLanguage(language);

      await expect(manager.buildCliEnvironment()).rejects.toMatchObject({
        message: t('runtimeNodeUnavailable'), cause,
      });
      expect(JSON.stringify(diagnostic.mock.calls)).toContain('Bundled Node damaged');
      expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private-fixture-token');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('binds diagnostics to the failure attempt, masks credentials and advances identity on retry', () => {
    const { manager } = createManager('running');
    const internal = manager as unknown as { gatewayProcessGeneration: number; setStatus: (status: OpenClawEngineStatus) => void };
    internal.gatewayProcessGeneration = 7;
    const time = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    internal.setStatus({ phase: 'starting', version: 'test', canRetry: false });
    time.mockReturnValue(300_000);
    internal.setStatus({ phase: 'error', version: 'test', canRetry: true, message: 'api_key=private-secret EADDRINUSE' });
    const failure = manager.getDiagnosticContext();
    expect(failure).toMatchObject({ startedAt: 10_000, failedAt: 300_000, processGeneration: 7 });
    expect(failure.id).toBe(manager.getStatus().diagnosticId);
    expect(failure.status.message).not.toContain('private-secret');
    const again = manager.getDiagnosticContext();
    expect(again.failedAt).toBe(failure.failedAt);
    internal.setStatus({ phase: 'starting', version: 'test', canRetry: false });
    expect(manager.getDiagnosticContext().id).not.toBe(failure.id);
    expect(manager.getStatus().diagnosticId).toBeUndefined();
    expect(manager.getDiagnosticContext(failure.id)).toEqual(failure);
    expect(manager.getDiagnosticContext('unknown')).toBeUndefined();
  });

  it('publishes native in-process restart and completion only for the current process', () => {
    const { manager, statuses } = createManager('running');
    const child = {};
    const internals = manager as unknown as {
      gatewayProcess: object;
      gatewayConfigReloadMonitor: GatewayConfigReloadMonitor;
      observeGatewayProcessLine: (child: object, line: string) => void;
    };
    internals.gatewayProcess = child;
    internals.gatewayConfigReloadMonitor = new GatewayConfigReloadMonitor();

    internals.observeGatewayProcessLine({}, '[gateway] received SIGUSR1; restarting');
    expect(statuses).toEqual([]);
    internals.observeGatewayProcessLine(child, '[gateway] received SIGUSR1; restarting');
    expect(manager.getStatus()).toMatchObject({ phase: 'starting', restarting: true });
    internals.observeGatewayProcessLine({}, '[gateway] ready');
    expect(manager.getStatus().phase).toBe('starting');
    internals.observeGatewayProcessLine(child, '[gateway] ready');
    expect(manager.getStatus()).toMatchObject({ phase: 'running' });
    expect(manager.getStatus().restarting).toBeUndefined();
  });

  it('keeps a full restart visible through the intermediate stopped state', async () => {
    const { manager, statuses } = createManager('running');
    const internals = manager as unknown as {
      shutdownRequested: boolean;
      setStatus: (status: OpenClawEngineStatus) => void;
      startGatewayOnce: () => Promise<OpenClawEngineStatus>;
    };
    manager.stopGateway = vi.fn(async () => {
      internals.setStatus({ phase: 'ready', version: 'test', canRetry: false });
    });
    internals.startGatewayOnce = vi.fn(async () => {
      expect(manager.getStatus()).toMatchObject({ phase: 'starting', restarting: true });
      internals.setStatus({ phase: 'running', version: 'test', canRetry: false });
      return manager.getStatus();
    });

    await expect(manager.restartGateway()).resolves.toMatchObject({ phase: 'running' });

    expect(statuses.map(status => status.phase)).toEqual(['starting', 'starting', 'running']);
    expect(statuses.slice(0, 2).every(status => status.restarting)).toBe(true);
    expect(manager.getStatus().restarting).toBeUndefined();
  });

  it('clears the restarting notice when explicitly stopped during restart preparation', async () => {
    const { manager } = createManager('running');
    const internals = manager as unknown as {
      shutdownRequested: boolean;
      setStatus: (status: OpenClawEngineStatus) => void;
      startGatewayOnce: () => Promise<OpenClawEngineStatus>;
    };
    manager.stopGateway = vi.fn(async () => {});
    internals.startGatewayOnce = vi.fn(async () => {
      internals.shutdownRequested = true;
      internals.setStatus({ phase: 'ready', version: 'test', canRetry: false });
      return manager.getStatus();
    });

    await expect(manager.restartGateway()).resolves.toMatchObject({ phase: 'ready' });
    expect(manager.getStatus().restarting).toBeUndefined();
  });

  it.each(['starting', 'running'] as const)(
    'preserves %s status when a page checks runtime readiness',
    async phase => {
      const { manager, statuses } = createManager(phase);
      const before = manager.getStatus();

      await expect(manager.ensureReady()).resolves.toEqual(before);

      expect(manager.getStatus()).toEqual(before);
      expect(statuses).toEqual([]);
    },
  );

  it.each([
    { root: null, version: null },
    { root: 'fixture-runtime', version: null },
  ])('still reports invalid runtime metadata during startup: %j', async runtime => {
    const { manager, harness, statuses } = createManager();
    harness.resolveRuntimeMetadata = () => runtime;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(manager.ensureReady()).resolves.toMatchObject({ phase: 'error', canRetry: true });

    expect(statuses).toHaveLength(1);
    expect(statuses[0].phase).toBe('error');
  });

  it.each(['starting', 'running'] as const)(
    'allows CLI reads while %s without changing status or reallocating the Gateway port',
    async phase => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-status-'));
      try {
        const { manager, harness, statuses } = createCliManager(directory, phase);
        harness.resolveGatewayPort = vi.fn(async () => 14042);
        const before = manager.getStatus();

        const cli = await manager.buildCliEnvironment();

        expect(cli.port).toBe(14041);
        expect(cli.env.OPENCLAW_GATEWAY_PORT).toBe('14041');
        expect(cli.env.OPENCLAW_INCLUDE_PERSONAL_SKILLS).toBe('1');
        expect(manager.getStatus()).toEqual(before);
        expect(statuses).toEqual([]);
        expect(harness.resolveGatewayPort).not.toHaveBeenCalled();
        expect(harness.writeGatewayPort).toHaveBeenCalledWith(14041);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it('prepares the bundled CLI for maintenance after recovery is exhausted without changing Gateway files or status', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-terminal-'));
    try {
      const { manager, harness, statuses } = createCliManager(directory);
      const gatewayTokenPath = path.join(directory, 'gateway-token');
      Object.assign(manager, { gatewayRecoveryExhausted: true, gatewayTokenPath });
      harness.status = { phase: 'error', version: 'test', message: 'Invalid config', canRetry: true };
      Reflect.deleteProperty(manager, 'ensureBundledCliShims');
      const oldConfig = '{"gateway":{"bind":"localhost"}}\n';
      fs.writeFileSync(harness.configPath, oldConfig);
      const before = manager.getStatus();

      const { env } = await manager.buildCliEnvironment({ forSystemTerminal: true });

      expect(env).toMatchObject({
        OPENCLAW_CONFIG_PATH: harness.configPath,
        OPENCLAW_STATE_DIR: directory,
        OPENCLAW_GATEWAY_PORT: '14041',
        OPENCLAW_GATEWAY_TOKEN: undefined,
        JUSTDO_OPENCLAW_ENTRY: path.join(directory, 'openclaw.mjs').replace(/\\/g, '/'),
      });
      const shimDir = path.join(directory, 'bin');
      const shim = process.platform === 'win32' ? 'openclaw.cmd' : 'openclaw';
      expect(env.PATH?.split(path.delimiter)).toContain(shimDir);
      expect(fs.existsSync(path.join(shimDir, shim))).toBe(true);
      expect(manager.getStatus()).toEqual(before);
      expect(statuses).toEqual([]);
      expect(harness.writeGatewayPort).not.toHaveBeenCalled();
      expect(fs.readFileSync(harness.configPath, 'utf8')).toBe(oldConfig);
      expect(fs.existsSync(gatewayTokenPath)).toBe(false);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === 'win32').each(['missing', 'malformed', 'valid'] as const)(
    'projects usable certificate trust into the launch environment when the inherited PEM is %s',
    async kind => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-trust-'));
      const originalKey = Object.keys(process.env).find(key => key.toUpperCase() === 'NODE_EXTRA_CA_CERTS');
      const originalPath = process.env.NODE_EXTRA_CA_CERTS;
      try {
        const { manager } = createCliManager(directory);
        const name = '企业 根证书.pem';
        const filename = path.join(directory, name);
        if (kind === 'valid') fs.writeFileSync(filename, rootCertificates[0]);
        if (kind === 'malformed') {
          fs.writeFileSync(filename, '-----BEGIN CERTIFICATE-----\ninvalid\n-----END CERTIFICATE-----');
        }
        const envKey = kind === 'malformed' ? 'node_extra_ca_certs' : 'NODE_EXTRA_CA_CERTS';
        const inheritedPath = kind === 'valid' ? name : filename;
        delete process.env.NODE_EXTRA_CA_CERTS;
        process.env[envKey] = inheritedPath;

        const { env } = await manager.buildCliEnvironment();

        const expected = kind === 'valid'
          ? filename
          : path.join(directory, 'outbound-header-proxy', 'certs', 'trusted-ca-bundle.pem');
        expect(env.NODE_EXTRA_CA_CERTS).toBe(expected);
        expect(env.REQUESTS_CA_BUNDLE).toBe(expected);
        expect(env).not.toHaveProperty('node_extra_ca_certs');
        expect(fs.readFileSync(expected, 'utf8')).toContain('-----BEGIN CERTIFICATE-----');
        expect(process.env[envKey]).toBe(inheritedPath);
      } finally {
        delete process.env.NODE_EXTRA_CA_CERTS;
        if (originalKey && originalPath !== undefined) process.env[originalKey] = originalPath;
        fs.rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});
