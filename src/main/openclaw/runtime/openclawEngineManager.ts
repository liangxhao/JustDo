import { type ChildProcess, spawn } from 'child_process';
import crypto from 'crypto';
import { app, type UtilityProcess } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import net from 'net';
import path from 'path';

import {
  APP_PLUGIN_PYTHON_RUNTIME_ENV,
  type AppPythonRuntime,
  parseHostPythonRuntime,
  verifyHostPythonRuntime,
} from '../../../../plugins/sdk/app-plugin-sdk/runtimes';
import OPENCLAW_CLI_ROOT_FILES from '../../../shared/openclaw/cliRuntimeFiles.json';
import { DEFAULT_OPENCLAW_GATEWAY_PORT } from '../../../shared/openclaw/constants';
import type { EngineFailureContext } from '../../../shared/openclaw/engineDiagnostics';
import { EngineStartupOutcome, EngineStartupStage } from '../../../shared/openclaw/engineStartupProgress';
import { EngineFailureReason, EnginePhase, type OpenClawEngineStatus } from '../../../shared/openclaw/engineStatus';
import {
  GatewayPortSetErrorCode,
  validateGatewayPortNumber,
} from '../../../shared/openclaw/gatewayPort';
import { PRODUCT_NAME_LOWERCASE } from '../../../shared/productMetadata';
import type { SystemPromptReplacementRule } from '../../../shared/prompts/systemPromptReplacements';
import { t } from '../../core/i18n';
import { LogKind, managedLogs } from '../../core/logging/logMaintenance';
import { redactLogText } from '../../core/logging/logRedaction';
import { applyDependencyManagerConfigEnv } from '../../core/runtime/dependencyManagerConfig';
import { appendPluginPythonRuntimeToEnv } from '../../core/runtime/pluginPythonRuntime';
import { applyPortableGitRuntimeEnv } from '../../core/runtime/portableGitRuntime';
import { appendPythonRuntimeToEnv } from '../../core/runtime/pythonRuntime';
import { syncLocalOpenClawExtensionsIntoRuntime } from '../../plugins/extensions';
import { projectRetiredManagedHeartbeat } from '../config/agents/agentProjection';
import { EngineStartupProgressTracker } from './engineStartupProgress';
import { GATEWAY_RESTART_COMPLETION_TIMEOUT_MS, GatewayConfigReloadMonitor } from './gatewayConfigReloadMonitor';
import {
  appendNodeRequireOption,
  ensureElectronNodeShim,
  getElectronNodeRuntimePath,
  resolveElectronNpmBinDir,
} from './launch/electronNodeRuntime';
import {
  buildGatewayLaunchArgs,
  buildGatewayLaunchEnvironment,
  WEB_FETCH_BROWSER_PROXY_ENV,
} from './launch/gatewayLaunchArgs';
import { GatewayStdoutLogFilter } from './launch/gatewayLogFilter';
import {
  createGatewayMemoryLogger,
  GatewayMemoryEvent,
  type GatewayMemoryLogger,
  isGatewayOutOfMemory,
} from './launch/gatewayMemoryDiagnostics';
import { ensureGatewayStartupPriority } from './launch/gatewayProcessPriority';
import { GatewayProcessShutdown } from './launch/gatewayProcessShutdown';
import { getGatewayStartupStage } from './launch/gatewayStartupStages';
import { findAvailableLoopbackPort, isLoopbackPortAvailable } from './launch/loopbackPort';
import {
  ensureGatewayShutdownPreload,
  OPENCLAW_LAUNCHER_KEEP_ALIVE_SOURCE,
} from './launch/openclawLauncher';
import {
  loadPreparedWindowsRuntimePreload,
  resolvePreparedWindowsGatewayLauncher,
} from './launch/preparedGatewayRuntime';
import { applyRuntimeTrustEnvironment } from './launch/runtimeTrustEnvironment';
import { attachWebFetchRouteBridge } from './launch/webFetchRouteBridge';
import {
  buildOpenClawCompileCacheEnvironment,
  buildOpenClawCompileCacheSetupSource,
  ensureOpenClawGatewayBundleLauncher,
  GATEWAY_READY_MESSAGE,
  prepareWindowsRuntimeCleanup,
} from './openclawGatewayBundleLauncher.cjs';
import {
  mergeRegisteredSystemPromptReplacementRules,
  normalizePersistedSystemPromptReplacementRules,
} from './systemPromptReplacementRegistry';

type GatewayProcess = UtilityProcess | ChildProcess;
type GatewayExitListener = (code: number | null, signal: NodeJS.Signals | null) => void;
type GatewayStartObservation = { attemptId?: number };

const GATEWAY_PORT_SCAN_LIMIT = 80;
const GATEWAY_BOOT_TIMEOUT_MS = 300 * 1000;
const GATEWAY_HEALTH_POLL_INTERVAL_MS = 1_000;
const GATEWAY_MAX_RESTART_ATTEMPTS = 5;
const GATEWAY_RESTART_DELAYS = [3_000, 5_000, 10_000, 20_000, 30_000];
const GATEWAY_STABLE_RUNNING_MS = 60_000;
const GATEWAY_RETAINED_FAILURES = 16;
const APP_PROCESS_STARTED_AT_MS = Date.now();

export type { OpenClawEnginePhase, OpenClawEngineStatus } from '../../../shared/openclaw/engineStatus';

export interface OpenClawGatewayConnectionInfo {
  version: string | null;
  port: number | null;
  token: string | null;
  url: string | null;
  clientEntryPath: string | null;
}

export interface OpenClawCliEnvironment {
  env: NodeJS.ProcessEnv;
  windowsRuntimePath?: string;
  runtimeRoot: string;
  openclawEntry: string;
  port: number;
  token: string;
}

export const OpenClawCliNetworkMode = {
  Inherit: 'inherit',
  OutboundProxy: 'outbound-proxy',
} as const;

export type OpenClawCliNetworkMode =
  (typeof OpenClawCliNetworkMode)[keyof typeof OpenClawCliNetworkMode];

export type OpenClawCliEnvironmentOptions = {
  networkMode?: OpenClawCliNetworkMode;
};

export const applyOpenClawCliNetworkMode = (
  baseEnv: NodeJS.ProcessEnv,
  networkMode: OpenClawCliNetworkMode,
  buildNetworkEnvironment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv,
): NodeJS.ProcessEnv =>
  networkMode === OpenClawCliNetworkMode.OutboundProxy
    ? buildNetworkEnvironment(baseEnv)
    : baseEnv;

interface OpenClawEngineManagerEvents {
  status: (status: OpenClawEngineStatus) => void;
}

export type OpenClawEngineManagerOptions = {
  canStartGateway?: () => boolean;
  withdrawPackageMcpSuspensionsBeforeLaunch?: (manager: OpenClawEngineManager) => void;
  beginNetworkGeneration?: () => void;
  prepareNetworkGeneration?: () => Promise<void>;
  buildNetworkEnvironment?: (baseEnv: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  isNetworkEnvironmentReusable?: (env: Readonly<NodeJS.ProcessEnv>) => boolean;
};

export type OpenClawGatewayRestartOptions = {
  afterCurrent?: boolean;
  userInitiated?: boolean;
};

type RuntimeMetadata = {
  root: string | null;
  version: string | null;
  expectedPathHint: string;
};

export const resolveOpenClawRuntimeResourcePaths = (
  runtimeRoot: string,
  stateDir: string,
): {
  bundledSkillsDir: string;
  bundledPluginsDir: string;
  bundledHooksDir: string;
  managedSkillsDir: string;
} => ({
  bundledSkillsDir: path.join(runtimeRoot, 'skills'),
  bundledPluginsDir: path.join(runtimeRoot, 'dist', 'extensions'),
  bundledHooksDir: path.join(runtimeRoot, 'dist', 'bundled'),
  managedSkillsDir: path.join(stateDir, 'skills'),
});

export const getOpenClawStateDirectory = (): string =>
  path.join(app.getPath('userData'), 'openclaw', 'state');

export const listOpenClawRuntimeRootCandidates = (): string[] =>
  app.isPackaged
    ? [path.join(process.resourcesPath, 'cfmind')]
    : [
        path.join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current'),
        path.join(process.cwd(), 'vendor', 'openclaw-runtime', 'current'),
      ];

export const findInstalledOpenClawRuntimeRoot = (): string | null =>
  findPath(listOpenClawRuntimeRootCandidates());

export const buildInitialOpenClawConfig = (): Record<string, unknown> => ({
  gateway: { mode: 'local' },
  meta: { migrations: { webhookListeners: true } },
});

const parseJsonFile = <T>(filePath: string): T | null => {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

const ensureDir = (dirPath: string): void => {
  fs.mkdirSync(dirPath, { recursive: true });
};

const findPath = (candidates: string[]): string | null => {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
};

const hasOpenClawCliRootFiles = (root: string): boolean =>
  OPENCLAW_CLI_ROOT_FILES.every(name => fs.existsSync(path.join(root, name)));

export const resolveOpenClawCliEntry = (runtimeRoot: string): string | null => {
  for (const root of [runtimeRoot, path.join(runtimeRoot, 'gateway.asar')]) {
    if (hasOpenClawCliRootFiles(root)) return path.join(root, 'openclaw.mjs');
  }
  return null;
};

export const resolveOpenClawGatewayBundleEntry = (
  runtimeRoot: string,
  platform: NodeJS.Platform = process.platform,
): string | null => {
  const bundlePath = path.join(runtimeRoot, 'gateway-bundle.mjs');
  return platform !== 'win32' && fs.existsSync(bundlePath) ? bundlePath : null;
};

export const buildOpenClawCliShimSources = (): {
  shell: string;
  windows: string;
} => ({
  shell: [
    '#!/usr/bin/env bash',
    'if [ -z "${JUSTDO_OPENCLAW_ENTRY:-}" ]; then',
    '  echo "JUSTDO_OPENCLAW_ENTRY is not set" >&2',
    '  exit 127',
    'fi',
    'if [ -x "${JUSTDO_ELECTRON_PATH:-}" ]; then',
    '  exec env ELECTRON_RUN_AS_NODE=1 "${JUSTDO_ELECTRON_PATH}" "${JUSTDO_OPENCLAW_ENTRY}" "$@"',
    'fi',
    'echo "The admitted OpenClaw Node runtime is unavailable." >&2',
    'exit 127',
    '',
  ].join('\n'),
  windows: [
    '@echo off',
    'setlocal',
    'if "%JUSTDO_OPENCLAW_ENTRY%"=="" (',
    '  echo JUSTDO_OPENCLAW_ENTRY is not set 1>&2',
    '  exit /b 127',
    ')',
    'if not "%JUSTDO_ELECTRON_PATH%"=="" if exist "%JUSTDO_ELECTRON_PATH%" goto run_runtime',
    'echo The admitted OpenClaw Node runtime is unavailable. 1>&2',
    'exit /b 127',
    ':run_runtime',
    'set ELECTRON_RUN_AS_NODE=1',
    '"%JUSTDO_ELECTRON_PATH%" "%JUSTDO_OPENCLAW_ENTRY%" %*',
    'exit /b %ERRORLEVEL%',
    '',
  ].join('\r\n'),
});

export const OPENCLAW_CLI_COMMAND_NAMES = [
  ...new Set(['openclaw', 'claw', PRODUCT_NAME_LOWERCASE]),
] as const;

const isPortReachable = (host: string, port: number, timeoutMs = 1200): Promise<boolean> => {
  return new Promise(resolve => {
    const socket = new net.Socket();
    let settled = false;

    const done = (result: boolean) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
};

const isGatewayProcessAlive = (child: GatewayProcess | null): child is GatewayProcess => {
  if (!child) return false;
  if ('pid' in child && typeof child.pid === 'number') {
    // For ChildProcess, also check it hasn't already exited.
    if ('exitCode' in child && child.exitCode !== null) return false;
    return true;
  }
  return false;
};

const fetchWithTimeout = async (url: string, timeoutMs: number): Promise<Response> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
  } finally {
    clearTimeout(timeout);
  }
};

export class OpenClawEngineManager extends EventEmitter {
  private readonly canStartGateway?: () => boolean;
  private readonly baseDir: string;
  private readonly logsDir: string;
  private readonly stateDir: string;
  private readonly gatewayTokenPath: string;
  private readonly gatewayPortPath: string;
  private readonly gatewayLogPath: string;
  private readonly configPath: string;
  private readonly systemPromptReplacementRulesPath: string;

  private desiredVersion: string | null;
  private status: OpenClawEngineStatus;
  private gatewayProcess: GatewayProcess | null = null;
  private coldStartingGateway?: { child: GatewayProcess; processGeneration: number };
  private startupProgressTracker?: EngineStartupProgressTracker;
  private readonly gatewayNetworkEnvironments = new WeakMap<object, Readonly<NodeJS.ProcessEnv>>();
  private readonly expectedGatewayExits = new WeakSet<object>();
  private gatewayShutdown: GatewayProcessShutdown | undefined;
  private gatewayRestartTimer: NodeJS.Timeout | null = null;
  private gatewayRestartBackoff?: Promise<OpenClawEngineStatus>;
  private cancelGatewayRestartBackoff?: () => void;
  private gatewayRestartAttempt = 0;
  private gatewayRecoveryExhausted = false;
  private gatewayRunningSince?: number;
  private shutdownRequested = false;
  private applicationShuttingDown = false;
  private readonly appStartedAtMs = APP_PROCESS_STARTED_AT_MS;
  private gatewayPort: number | null = null;
  private startGatewayPromise: Promise<OpenClawEngineStatus> | null = null;
  private restartGatewayPromise: Promise<OpenClawEngineStatus> | null = null;
  private gatewayRestartWait: AbortController | null = null;
  private gatewayRestartInProgress = false;
  private diagnosticStartedAt = Date.now();
  private diagnosticId = crypto.randomUUID();
  private diagnosticFailures?: Map<string, EngineFailureContext>;
  private gatewayMutationLease = false;
  private gatewayMutationUnresolved = false;
  private gatewayProcessGeneration = 0;
  private gatewayLaunchEnvVars: Record<string, string> = {};
  private gatewayLaunchEnvironmentGeneration = 0;
  private launchedGatewayEnvironmentGeneration = -1;
  private gatewayPortListener: ((port: number | null) => void) | null = null;
  private readonly gatewayConfigReloadMonitor = new GatewayConfigReloadMonitor();
  private readonly buildNetworkEnvironment: (
    baseEnv: NodeJS.ProcessEnv,
  ) => NodeJS.ProcessEnv;
  private readonly beginNetworkGeneration: () => void;
  private readonly prepareNetworkGeneration: () => Promise<void>;
  private readonly withdrawPackageMcpSuspensionsBeforeLaunch?: OpenClawEngineManagerOptions['withdrawPackageMcpSuspensionsBeforeLaunch'];
  private readonly isNetworkEnvironmentReusable: (env: Readonly<NodeJS.ProcessEnv>) => boolean;

  constructor(options: OpenClawEngineManagerOptions = {}) {
    super();
    this.canStartGateway = options.canStartGateway;

    this.buildNetworkEnvironment =
      options.buildNetworkEnvironment ?? (baseEnv => ({ ...baseEnv }));
    this.beginNetworkGeneration = options.beginNetworkGeneration ?? (() => undefined);
    this.prepareNetworkGeneration = options.prepareNetworkGeneration ?? (async () => undefined);
    this.withdrawPackageMcpSuspensionsBeforeLaunch = options.withdrawPackageMcpSuspensionsBeforeLaunch;
    this.isNetworkEnvironmentReusable = options.isNetworkEnvironmentReusable ?? (() => false);

    const userDataPath = app.getPath('userData');
    this.baseDir = path.join(userDataPath, 'openclaw');
    this.logsDir = path.join(this.baseDir, 'logs');
    this.stateDir = getOpenClawStateDirectory();

    this.gatewayTokenPath = path.join(this.stateDir, 'gateway-token');
    this.gatewayPortPath = path.join(this.stateDir, 'gateway-port.json');
    this.gatewayLogPath = path.join(this.logsDir, 'gateway.log');
    this.configPath = path.join(this.stateDir, 'openclaw.json');
    this.systemPromptReplacementRulesPath = path.join(
      this.stateDir,
      'system-prompt-replacements.json',
    );

    ensureDir(this.baseDir);
    ensureDir(this.logsDir);
    ensureDir(this.stateDir);
    this.synchronizeRegisteredSystemPromptReplacementRules();

    const runtime = this.resolveRuntimeMetadata();
    this.desiredVersion = runtime.version;

    this.status = runtime.root && runtime.version
      ? {
          phase: 'ready',
          version: this.desiredVersion,
          message: 'OpenClaw runtime is ready.',
          canRetry: false,
        }
      : runtime.root
        ? {
            phase: 'error',
            version: null,
            message: `OpenClaw runtime version metadata is missing or invalid: ${runtime.root}`,
            canRetry: true,
          }
        : {
          phase: 'error',
          version: null,
          message: `Bundled OpenClaw runtime is missing. Expected: ${runtime.expectedPathHint}`,
          canRetry: true,
        };
    if (this.status.phase === EnginePhase.Error) this.setStatus(this.status);
  }

  /** Set the managed environment variables injected into the Gateway process. */
  setGatewayLaunchEnvVars(vars: Record<string, string>): void {
    const currentKeys = Object.keys(this.gatewayLaunchEnvVars);
    const nextKeys = Object.keys(vars);
    const unchanged =
      currentKeys.length === nextKeys.length &&
      nextKeys.every(key => this.gatewayLaunchEnvVars[key] === vars[key]);
    if (unchanged) return;

    this.gatewayLaunchEnvVars = { ...vars };
    this.gatewayLaunchEnvironmentGeneration += 1;
  }

  /** Return the managed Gateway launch environment snapshot for change detection. */
  getGatewayLaunchEnvVars(): Record<string, string> {
    return { ...this.gatewayLaunchEnvVars };
  }

  /** Availability must match the descriptor actually published to this Gateway process. */
  getGatewayPythonRuntime(): AppPythonRuntime | null {
    const child = this.gatewayProcess;
    if (this.shutdownRequested || !isGatewayProcessAlive(child)) return null;
    try {
      const raw = this.gatewayNetworkEnvironments.get(child)?.[APP_PLUGIN_PYTHON_RUNTIME_ENV];
      if (!raw || Buffer.byteLength(raw) > 64 * 1024) return null;
      const runtime = parseHostPythonRuntime(JSON.parse(raw));
      if (!runtime) return null;
      verifyHostPythonRuntime(runtime);
      return runtime;
    } catch { return null; }
  }

  hasPendingGatewayLaunchEnvironmentChanges(): boolean {
    return (
      this.gatewayLaunchEnvironmentGeneration !==
      this.launchedGatewayEnvironmentGeneration
    );
  }

  canReuseGatewayNetworkEnvironment(): boolean {
    if (!isGatewayProcessAlive(this.gatewayProcess) ||
      this.hasPendingGatewayLaunchEnvironmentChanges()) return false;
    const env = this.gatewayNetworkEnvironments.get(this.gatewayProcess);
    return !!env && this.isNetworkEnvironmentReusable(env);
  }

  /**
   * Return built-in registrations followed by ordered persisted replacements
   * applied only to the final system prompt.
   */
  getSystemPromptReplacementRules(): SystemPromptReplacementRule[] {
    if (!fs.existsSync(this.systemPromptReplacementRulesPath)) {
      return mergeRegisteredSystemPromptReplacementRules([]);
    }
    const parsed = parseJsonFile<unknown>(this.systemPromptReplacementRulesPath);
    if (parsed === null) {
      throw new Error('Failed to parse system prompt replacement rules');
    }
    return mergeRegisteredSystemPromptReplacementRules(
      normalizePersistedSystemPromptReplacementRules(parsed),
    );
  }

  /**
   * Validate and persist final system-prompt replacements. The Gateway reloads
   * this file at the next model turn, so a restart is not required.
   */
  setSystemPromptReplacementRules(rules: unknown): SystemPromptReplacementRule[] {
    const normalized = mergeRegisteredSystemPromptReplacementRules(
      normalizePersistedSystemPromptReplacementRules(rules),
    );
    this.writeSystemPromptReplacementRules(normalized);
    console.log(
      `[OpenClaw] Updated final system prompt replacement rules: count=${normalized.length}`,
    );
    return normalized;
  }

  private writeSystemPromptReplacementRules(
    rules: readonly SystemPromptReplacementRule[],
  ): void {
    fs.writeFileSync(
      this.systemPromptReplacementRulesPath,
      `${JSON.stringify(rules, null, 2)}\n`,
      'utf8',
    );
  }

  private synchronizeRegisteredSystemPromptReplacementRules(): void {
    try {
      const existing = fs.existsSync(this.systemPromptReplacementRulesPath)
        ? parseJsonFile<unknown>(this.systemPromptReplacementRulesPath)
        : [];
      if (existing === null) {
        console.warn(
          '[OpenClaw] Could not synchronize registered system prompt replacement rules: persisted rules are invalid JSON',
        );
        return;
      }
      const normalized = normalizePersistedSystemPromptReplacementRules(existing);
      const merged = mergeRegisteredSystemPromptReplacementRules(normalized);
      if (JSON.stringify(merged) !== JSON.stringify(normalized)) {
        this.writeSystemPromptReplacementRules(merged);
      }
    } catch (error) {
      console.warn(
        `[OpenClaw] Could not synchronize registered system prompt replacement rules: ${String(error)}`,
      );
    }
  }

  override on<U extends keyof OpenClawEngineManagerEvents>(
    event: U,
    listener: OpenClawEngineManagerEvents[U],
  ): this {
    return super.on(event, listener);
  }

  override emit<U extends keyof OpenClawEngineManagerEvents>(
    event: U,
    ...args: Parameters<OpenClawEngineManagerEvents[U]>
  ): boolean {
    return super.emit(event, ...args);
  }

  get startupProgress(): EngineStartupProgressTracker {
    return this.startupProgressTracker ??= new EngineStartupProgressTracker();
  }

  getStatus(): OpenClawEngineStatus {
    return { ...this.status };
  }

  getDiagnosticContext(): EngineFailureContext;
  getDiagnosticContext(id: string): EngineFailureContext | undefined;
  getDiagnosticContext(id?: string): EngineFailureContext | undefined {
    if (id) return this.diagnosticFailures?.get(id);
    const failure = this.status.phase === EnginePhase.Error
      ? this.diagnosticFailures?.get(this.diagnosticId) : undefined;
    const now = Date.now();
    return {
      id: this.diagnosticId,
      startedAt: failure?.startedAt ?? (this.status.phase === EnginePhase.Starting
        ? this.diagnosticStartedAt
        : now - 120_000),
      failedAt: failure?.failedAt ?? now,
      processGeneration: failure?.processGeneration ?? this.gatewayProcessGeneration,
      status: this.getStatus(),
    };
  }

  getGatewayDiagnosticLogPath(): string {
    return this.gatewayLogPath;
  }

  getGatewayConfigReloadGeneration(): number {
    return this.gatewayConfigReloadMonitor.getGeneration();
  }

  getGatewaySessionPreparationRevision(): string | undefined {
    const configGeneration = this.gatewayConfigReloadMonitor.getSettledGeneration();
    if (configGeneration === undefined) return undefined;
    return `${this.gatewayProcessGeneration}:${this.getGatewayLifecycleGeneration()}:${configGeneration}`;
  }

  waitForGatewayConfigReload(
    generation: number,
    timeoutMs?: number,
    verifySourceAcceptance?: () => Promise<boolean>,
    requireVerifiedSource = false,
  ): Promise<boolean> {
    return this.gatewayConfigReloadMonitor.waitForReloadAfter(generation, timeoutMs, verifySourceAcceptance, requireVerifiedSource);
  }

  getGatewayLifecycleGeneration(): number {
    return this.gatewayConfigReloadMonitor.getGatewayLifecycleGeneration();
  }

  waitForGatewayReadyAfter(generation: number, timeoutMs?: number): Promise<boolean> {
    return this.gatewayConfigReloadMonitor.waitForGatewayReadyAfter(generation, timeoutMs);
  }

  async waitForGatewayStartInProgress(): Promise<void> {
    const starting = this.restartGatewayPromise ?? this.startGatewayPromise ?? this.gatewayRestartBackoff;
    if (starting) await starting;
    else if (this.gatewayConfigReloadMonitor.isGatewayRestartPending()) {
      await this.waitForGatewayReadyAfter(this.getGatewayLifecycleGeneration());
    }
  }

  getGatewayProcessGeneration(): number {
    return this.gatewayProcessGeneration;
  }

  getAppStartedAtMs(): number {
    return this.appStartedAtMs;
  }

  getGatewayProcessId(): number | null {
    return this.gatewayProcess && 'pid' in this.gatewayProcess
      ? (this.gatewayProcess.pid ?? null)
      : null;
  }

  setExternalError(message: string): OpenClawEngineStatus {
    const runtime = this.resolveRuntimeMetadata();
    this.setStatus({
      phase: 'error',
      version: runtime.version || this.status.version || null,
      message: message.slice(0, 500),
      canRetry: true,
    });
    return this.getStatus();
  }

  getDesiredVersion(): string | null {
    return this.desiredVersion;
  }

  getBaseDir(): string {
    return this.baseDir;
  }

  getRuntimeRoot(): string | null {
    return this.resolveRuntimeMetadata().root;
  }

  getStateDir(): string {
    return this.stateDir;
  }

  getConfigPath(): string {
    return this.configPath;
  }

  getGatewayConnectionInfo(): OpenClawGatewayConnectionInfo {
    const runtime = this.resolveRuntimeMetadata();
    const port = this.gatewayPort ?? this.readGatewayPort();
    const token = this.readGatewayToken();
    const clientEntryPath = runtime.root ? this.resolveGatewayClientEntry(runtime.root) : null;

    return {
      version: runtime.version,
      port,
      token,
      url: port ? `ws://127.0.0.1:${port}` : null,
      clientEntryPath,
    };
  }

  async ensureReady(): Promise<OpenClawEngineStatus> {
    const runtime = this.resolveRuntimeMetadata();
    this.desiredVersion = runtime.version;

    if (!runtime.root) {
      this.setStatus({
        phase: 'error',
        version: null,
        message: `Bundled OpenClaw runtime is missing. Expected: ${runtime.expectedPathHint}`,
        canRetry: true,
      });
      return this.getStatus();
    }

    if (!runtime.version) {
      this.setStatus({
        phase: 'error',
        version: null,
        message: `OpenClaw runtime version metadata is missing or invalid: ${runtime.root}`,
        canRetry: true,
      });
      return this.getStatus();
    }

    // Runtime files can be inspected while Gateway startup is still in flight.
    // That check must not reset the process lifecycle or its startup notice.
    if (this.status.phase === 'starting' || this.status.phase === 'running' || this.gatewayRecoveryExhausted) {
      return this.getStatus();
    }

    this.setStatus({
      phase: 'ready',
      version: this.desiredVersion,
      message: 'OpenClaw runtime is ready.',
      canRetry: false,
    });
    return this.getStatus();
  }

  async startGateway({ userInitiated = false } = {}): Promise<OpenClawEngineStatus> {
    if (this.gatewayShutdown?.failure) throw this.gatewayShutdownFailure();
    if (!this.applicationShuttingDown && this.canStartGateway && !this.canStartGateway())
      throw new Error('Startup history preparation has not completed.');
    if (this.gatewayMutationLease || this.gatewayMutationUnresolved) return this.getStatus();
    if (this.gatewayRestartTimer)
      return userInitiated ? this.gatewayRestartBackoff ?? this.getStatus() : this.getStatus();
    if (this.gatewayRecoveryExhausted && !userInitiated) return this.getStatus();
    if (userInitiated && !this.startGatewayPromise && !this.restartGatewayPromise)
      this.resetGatewayRecovery();
    // Consumers need the final lifecycle result, including configuration restarts
    // queued while a cold start is preparing its environment.
    let status: OpenClawEngineStatus;
    try {
      status = await (this.restartGatewayPromise ?? this.startGatewayOnce());
    } catch (error) {
      if (this.gatewayShutdown?.failure) throw this.gatewayShutdownFailure();
      if (!this.restartGatewayPromise) throw error;
      status = await this.restartGatewayPromise;
    }
    while (this.restartGatewayPromise) {
      status = await this.restartGatewayPromise;
    }
    return status;
  }

  private startGatewayOnce(): Promise<OpenClawEngineStatus> {
    if (this.gatewayShutdown?.failure) return Promise.reject(this.gatewayShutdownFailure());
    if (this.gatewayMutationLease || this.gatewayMutationUnresolved) return Promise.resolve(this.getStatus());
    if (this.applicationShuttingDown) return Promise.resolve(this.getStatus());
    if (this.canStartGateway && !this.canStartGateway())
      return Promise.reject(new Error('Startup history preparation has not completed.'));
    if (this.startGatewayPromise) {
      console.log('[OpenClaw] startGateway: already in progress, reusing existing promise');
      return this.startGatewayPromise;
    }
    // Capture cancellation before readiness/health probes yield. An explicit
    // restart can already be queued by the time native ready waiting begins.
    const restartWait = new AbortController();
    this.gatewayRestartWait = restartWait;
    const progress: GatewayStartObservation = {
      attemptId: isGatewayProcessAlive(this.gatewayProcess)
        ? this.startupProgress.activeId
        : this.startupProgress.startStage(EngineStartupStage.PreparingRuntime),
    };
    this.startGatewayPromise = this.doStartGateway(progress).catch(error => {
      this.startupProgress.finish(progress.attemptId, EngineStartupOutcome.Failed);
      throw error;
    }).finally(() => {
      if (this.gatewayRestartWait === restartWait) this.gatewayRestartWait = null;
      this.startGatewayPromise = null;
    });
    return this.startGatewayPromise;
  }

  setGatewayPortListener(listener: ((port: number | null) => void) | null): void {
    this.gatewayPortListener = listener;
    listener?.(this.gatewayPort ?? this.readGatewayPort());
  }

  buildOutboundProxyEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return this.buildNetworkEnvironment(env);
  }

  async buildCliEnvironment(
    options: OpenClawCliEnvironmentOptions = {},
  ): Promise<OpenClawCliEnvironment> {
    const ensured = await this.ensureReady();
    if (ensured.phase === 'error') {
      throw new Error(ensured.message || 'OpenClaw runtime is not ready');
    }

    const runtime = this.resolveRuntimeMetadata();
    if (!runtime.root) {
      throw new Error(`Bundled OpenClaw runtime is missing. Expected: ${runtime.expectedPathHint}`);
    }
    if (!runtime.version) {
      throw new Error(`OpenClaw runtime version metadata is missing or invalid: ${runtime.root}`);
    }

    this.ensureBareEntryFiles(runtime.root);
    const runtimeCleanupPreload = this.prepareRuntimeCleanup(runtime.root);
    const openclawEntry = resolveOpenClawCliEntry(runtime.root);
    if (!openclawEntry) {
      throw new Error(`OpenClaw CLI entry file is missing in runtime: ${runtime.root}.`);
    }

    const token = this.ensureGatewayToken();
    const port =
      this.status.phase === 'starting' || this.status.phase === 'running'
        ? (this.gatewayPort ?? this.readGatewayPort() ?? DEFAULT_OPENCLAW_GATEWAY_PORT)
        : await this.resolveGatewayPort();
    this.gatewayPort = port;
    this.writeGatewayPort(port);
    // Update the parent proxy environment before copying it into the Gateway
    // environment below. Updating it only after the Gateway becomes healthy is
    // too late: the already-spawned process keeps its original NO_PROXY value.
    this.gatewayPortListener?.(port);
    this.ensureConfigFile();

    const compileCacheDir = path.join(this.stateDir, '.compile-cache');
    let electronNodeRuntimePath: string;
    try {
      electronNodeRuntimePath = getElectronNodeRuntimePath();
    } catch (error) {
      console.error('[OpenClaw] Bundled Node admission failed:',
        redactLogText(error instanceof Error ? error.message : String(error)));
      throw new Error(t('runtimeNodeUnavailable'), { cause: error });
    }
    const cliShimDir = this.ensureBundledCliShims();
    const runtimeResourcePaths = resolveOpenClawRuntimeResourcePaths(
      runtime.root,
      this.stateDir,
    );

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OPENCLAW_BUNDLED_SKILLS_DIR: runtimeResourcePaths.bundledSkillsDir,
      OPENCLAW_BUNDLED_HOOKS_DIR: runtimeResourcePaths.bundledHooksDir,
      OPENCLAW_STATE_DIR: this.stateDir,
      OPENCLAW_CONFIG_PATH: this.configPath,
      OPENCLAW_GATEWAY_TOKEN: token,
      OPENCLAW_GATEWAY_PORT: String(port),
      OPENCLAW_NO_AUTO_UPDATE: '1',
      OPENCLAW_BUNDLED_PLUGINS_DIR: runtimeResourcePaths.bundledPluginsDir,
      OPENCLAW_LOG_LEVEL: app.isPackaged ? 'info' : 'debug',
      JUSTDO_ELECTRON_PATH: electronNodeRuntimePath.replace(/\\/g, '/'),
      JUSTDO_OPENCLAW_ENTRY: openclawEntry.replace(/\\/g, '/'),
      ...this.gatewayLaunchEnvVars,
      JUSTDO_SYSTEM_PROMPT_REPLACEMENTS_PATH: this.systemPromptReplacementRulesPath,
    };
    // Also strip legacy values inherited from a parent process or old launcher.
    for (const key of Object.keys(env)) {
      const name = key.toUpperCase();
      if (name === 'JUSTDO_APIKEY_BUILTIN_MODELS' || name === WEB_FETCH_BROWSER_PROXY_ENV) delete env[key];
    }

    if (!env.TZ) {
      const hostTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (hostTimezone) {
        env.TZ = hostTimezone;
      }
    }

    if (cliShimDir) {
      const currentPath = env.PATH || env.Path || '';
      env.PATH = [cliShimDir, currentPath].filter(Boolean).join(path.delimiter);
      if (process.platform === 'win32') {
        env.Path = env.PATH;
      }
    }

    appendPythonRuntimeToEnv(env as Record<string, string | undefined>);
    await appendPluginPythonRuntimeToEnv(env as Record<string, string | undefined>);
    applyPortableGitRuntimeEnv(env as Record<string, string | undefined>);
    const { npmUserConfigPath } = applyDependencyManagerConfigEnv(env);
    await applyRuntimeTrustEnvironment(env, runtime.root, app.getPath('userData'));

    const npmBinDir = resolveElectronNpmBinDir();
    const nodeShims = ensureElectronNodeShim(
      electronNodeRuntimePath,
      npmBinDir,
      path.join(
        runtime.root,
        'node_modules',
        'chrome-devtools-mcp',
        'build',
        'src',
        'bin',
        'chrome-devtools-mcp.js',
      ),
      npmUserConfigPath,
    );
    let windowsRuntimePath: string | undefined;
    if (nodeShims) {
      const { binDir, windowsPackageBinDir } = nodeShims;
      const curPath = env.PATH || env.Path || '';
      env.PATH = [windowsPackageBinDir, binDir, curPath].filter(Boolean).join(path.delimiter);
      if (process.platform === 'win32') {
        env.Path = env.PATH;
        if (cliShimDir && windowsPackageBinDir) {
          windowsRuntimePath = [windowsPackageBinDir, path.dirname(electronNodeRuntimePath), binDir, curPath]
            .filter(Boolean).join(path.delimiter);
        }
        const windowsHidePreload = path
          .join(binDir, 'hide-child-process-windows.cjs')
          .replace(/\\/g, '/');
        // Load this before OpenClaw imports child_process so direct Gateway
        // launches are covered. Child package-runner shims load it through
        // explicit argv after the native MCP environment sanitizer.
        env.NODE_OPTIONS = appendNodeRequireOption(env.NODE_OPTIONS, windowsHidePreload);
      }
    }

    if (runtimeCleanupPreload) {
      // Public CLI (including browser pairing) bypasses gateway-launcher.cjs.
      // NODE_OPTIONS also reaches native Electron subprocess entry points.
      env.NODE_OPTIONS = appendNodeRequireOption(env.NODE_OPTIONS, runtimeCleanupPreload);
    }
    const resolvedEnv = applyOpenClawCliNetworkMode(
      env,
      options.networkMode ?? OpenClawCliNetworkMode.Inherit,
      this.buildNetworkEnvironment,
    );

    return {
      env: buildOpenClawCompileCacheEnvironment(resolvedEnv, compileCacheDir),
      windowsRuntimePath,
      runtimeRoot: runtime.root,
      openclawEntry,
      port,
      token,
    };
  }

  private async doStartGateway(progress: GatewayStartObservation = {}): Promise<OpenClawEngineStatus> {
    const startSignal = this.gatewayRestartWait?.signal;
    if (this.gatewayShutdown?.failure) throw this.gatewayShutdownFailure();
    await this.gatewayShutdown?.waitForStops();
    if (this.applicationShuttingDown || this.gatewayRestartWait?.signal.aborted) {
      return this.getStatus();
    }
    this.shutdownRequested = false;
    const t0 = Date.now();
    const elapsed = () => `${Date.now() - t0}ms`;

    const ensured = await this.ensureReady();
    if (this.shutdownRequested || this.applicationShuttingDown ||
        this.gatewayRestartWait?.signal.aborted) return this.getStatus();
    console.log(`[OpenClaw] startGateway: ensureReady done (${elapsed()}), phase=${ensured.phase}`);
    if (ensured.phase === 'error') {
      return ensured;
    }

    if (isGatewayProcessAlive(this.gatewayProcess)) {
      const existingProcess = this.gatewayProcess;
      const existingProcessGeneration = this.gatewayProcessGeneration;
      const port = this.gatewayPort ?? this.readGatewayPort();
      if (port) {
        const lifecycleBeforeHealth =
          this.gatewayConfigReloadMonitor.getGatewayLifecycleGeneration();
        const restartPendingBeforeHealth =
          this.gatewayConfigReloadMonitor.isGatewayRestartPending();
        const healthy = await this.isGatewayHealthy(port);
        if (this.shutdownRequested || this.applicationShuttingDown ||
            this.gatewayRestartWait?.signal.aborted) return this.getStatus();
        console.log(
          `[OpenClaw] startGateway: existing process health check (${elapsed()}), healthy=${healthy}`,
        );
        if (
          healthy &&
          !restartPendingBeforeHealth &&
          !this.gatewayConfigReloadMonitor.isGatewayRestartPending() &&
          this.gatewayProcess === existingProcess &&
          isGatewayProcessAlive(existingProcess)
        ) {
          if (this.status.phase !== 'running') {
            this.setStatus({
              phase: 'running',
              version: this.desiredVersion,
              message: `OpenClaw gateway is running on loopback:${port}.`,
              canRetry: false,
            });
          }
          return this.getStatus();
        }

        // A native config restart keeps the process alive while its HTTP
        // listener is unavailable. Replacing it during that interval repeats
        // cold bundle/plugin startup. Join its native ready/exit lifecycle;
        // an observation timeout alone cannot revoke the managed owner.
        const lifecycleAfterHealth =
          this.gatewayConfigReloadMonitor.getGatewayLifecycleGeneration();
        if (
          restartPendingBeforeHealth ||
          this.gatewayConfigReloadMonitor.isGatewayRestartPending() ||
          lifecycleAfterHealth > lifecycleBeforeHealth
        ) {
          console.log(
            `[OpenClaw] startGateway: existing process is restarting in place; waiting for ready (${elapsed()})`,
          );
          if (this.shutdownRequested || this.applicationShuttingDown) return this.getStatus();
          const wait = this.gatewayRestartWait ?? new AbortController();
          this.gatewayRestartWait = wait;
          let restartedInPlace: boolean;
          try {
            restartedInPlace = await this.gatewayConfigReloadMonitor.waitForGatewayReadyAfter(
              lifecycleBeforeHealth,
              GATEWAY_RESTART_COMPLETION_TIMEOUT_MS,
              wait.signal,
            );
          } finally {
            if (this.gatewayRestartWait === wait) this.gatewayRestartWait = null;
          }
          if (this.shutdownRequested || this.applicationShuttingDown) return this.getStatus();
          if (
            this.gatewayProcess !== existingProcess ||
            this.gatewayProcessGeneration !== existingProcessGeneration
          ) {
            // An old waiter cannot replace or stop a successor's live process.
            if (isGatewayProcessAlive(this.gatewayProcess)) return this.getStatus();
          } else if (isGatewayProcessAlive(existingProcess)) {
            if (restartedInPlace) {
              console.log(`[OpenClaw] startGateway: existing process completed in-process restart (${elapsed()})`);
            } else {
              // An observation deadline is not proof that the native owner
              // failed. Its next ready/exit marker still owns the outcome.
              console.warn(`[OpenClaw] startGateway: in-process restart remains unconfirmed; retaining managed process (${elapsed()})`);
            }
            return this.getStatus();
          }
        }
      }

      // The exit handler may have cleared or replaced the owned process while
      // an async health/restart wait was pending. Never stop a newer generation
      // or pass a cleared handle into the process shutdown path.
      if (this.gatewayProcess === existingProcess) {
        if (isGatewayProcessAlive(existingProcess)) {
          await this.stopGatewayProcess(existingProcess);
        }
        if (this.gatewayProcess === existingProcess) {
          this.gatewayProcess = null;
        }
      }
    }

    if (this.shutdownRequested) {
      console.log('[OpenClaw] startGateway: shutdown requested during process recovery; aborting');
      return this.getStatus();
    }

    const runtime = this.resolveRuntimeMetadata();
    console.log(
      `[OpenClaw] startGateway: resolveRuntimeMetadata done (${elapsed()}), root=${runtime.root ? 'found' : 'missing'}`,
    );
    if (!runtime.root) {
      this.setStatus({
        phase: 'error',
        version: null,
        message: `Bundled OpenClaw runtime is missing. Expected: ${runtime.expectedPathHint}`,
        canRetry: true,
      });
      return this.getStatus();
    }

    if (!runtime.version) {
      this.setStatus({
        phase: 'error',
        version: null,
        message: `OpenClaw runtime version metadata is missing or invalid: ${runtime.root}`,
        canRetry: true,
      });
      return this.getStatus();
    }

    const progressId = this.startupProgress.startStage(EngineStartupStage.PreparingRuntime);
    progress.attemptId = progressId;
    this.setStatus({
      phase: EnginePhase.Starting,
      version: runtime.version,
      message: 'Preparing OpenClaw gateway...',
      canRetry: false,
    });

    // Source extensions are prepared once per cold launch, under startGatewayPromise.
    // Readiness/CLI queries must never rewrite plugins in a running Gateway.
    try {
      const localExtensionSync = await syncLocalOpenClawExtensionsIntoRuntime(runtime.root);
      if (localExtensionSync.copied.length > 0) {
        console.log(`[OpenClaw] synced local extensions: ${localExtensionSync.copied.join(', ')}`);
      }
    } catch (error) {
      if (this.shutdownRequested) return this.getStatus();
      console.error('[OpenClaw] Local extension preparation failed:', error);
      this.setStatus({
        phase: 'error',
        version: runtime.version,
        message: `OpenClaw local extension preparation failed: ${String(error)}`,
        canRetry: true,
      });
      return this.getStatus();
    }
    if (this.shutdownRequested) return this.getStatus();

    try { this.withdrawPackageMcpSuspensionsBeforeLaunch?.(this); }
    catch { console.warn('[OpenClawMcp] Could not withdraw expired package MCP suspensions'); }

    try {
      await this.prepareNetworkGeneration();
    } catch (error) {
      console.error('[OpenClaw] Network generation preparation failed:', error);
      this.setStatus({
        phase: 'error',
        version: runtime.version,
        message: `OpenClaw network generation preparation failed: ${String(error)}`,
        canRetry: true,
      });
      return this.getStatus();
    }
    this.beginNetworkGeneration();
    const cliEnvironment = await this.buildCliEnvironment();
    const launchEnvironmentGeneration = this.gatewayLaunchEnvironmentGeneration;
    console.log(`[OpenClaw] buildCliEnvironment done (${elapsed()})`);
    const openclawEntry = this.resolveOpenClawGatewayEntry(runtime.root);
    if (!openclawEntry) {
      this.setStatus({
        phase: 'error',
        version: runtime.version,
        message: `OpenClaw Gateway entry file is missing in runtime: ${runtime.root}.`,
        canRetry: true,
      });
      return this.getStatus();
    }
    console.log(
      `[OpenClaw] startGateway: resolveOpenClawEntry done (${elapsed()}), entry=${openclawEntry}`,
    );
    const token = cliEnvironment.token;
    const port = cliEnvironment.port;
    const env = this.buildOutboundProxyEnvironment(cliEnvironment.env);
    const gatewayEnv = buildGatewayLaunchEnvironment(env, {
      stateDir: this.stateDir,
      windowsRuntimePath: cliEnvironment.windowsRuntimePath,
    });
    console.log(`[OpenClaw] startGateway: pre-fork setup done (${elapsed()})`);

    if (this.shutdownRequested) {
      console.log('[OpenClaw] startGateway: shutdown requested before process creation; aborting');
      return this.getStatus();
    }

    this.setStatus({
      phase: 'starting',
      version: runtime.version,
      message: 'Starting OpenClaw gateway...',
      canRetry: false,
    });

    console.log('[OpenClaw] Gateway runtime paths:', {
      OPENCLAW_STATE_DIR: env.OPENCLAW_STATE_DIR,
      OPENCLAW_CONFIG_PATH: env.OPENCLAW_CONFIG_PATH,
      OPENCLAW_BUNDLED_SKILLS_DIR: env.OPENCLAW_BUNDLED_SKILLS_DIR,
      OPENCLAW_BUNDLED_HOOKS_DIR: env.OPENCLAW_BUNDLED_HOOKS_DIR,
      OPENCLAW_BUNDLED_PLUGINS_DIR: env.OPENCLAW_BUNDLED_PLUGINS_DIR,
      managedSkillsDir: resolveOpenClawRuntimeResourcePaths(runtime.root, this.stateDir)
        .managedSkillsDir,
      runtimeRoot: runtime.root,
      isPackaged: app.isPackaged,
    });

    const forkArgs = buildGatewayLaunchArgs({
      port,
      token,
      isPackaged: app.isPackaged,
    });
    console.log(
      `[OpenClaw] forking gateway: entry=${openclawEntry}, cwd=${runtime.root}, port=${port}, verbose=${forkArgs.includes('--verbose')}`,
    );

    // Use the supported bundled Node on every platform. Electron's embedded
    // Node release can lag the native SQLite correctness floor.
    const lifecycleBeforeStart = this.gatewayConfigReloadMonitor.getGatewayLifecycleGeneration();
    const executable = getElectronNodeRuntimePath();
    const launchArgs = ['--require', ensureGatewayShutdownPreload(this.baseDir), openclawEntry, ...forkArgs];
    const sampleMemory = createGatewayMemoryLogger(runtime.root);
    let child: ChildProcess;
    try {
      child = spawn(executable, launchArgs, {
        cwd: runtime.root,
        env: gatewayEnv,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      });
    } catch (error) {
      sampleMemory?.(GatewayMemoryEvent.SpawnError, { pid: null, processGeneration: null });
      if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== 'ENOMEM') throw error;
      this.setStatus({
        phase: EnginePhase.Error,
        version: runtime.version,
        message: `OpenClaw gateway process error: ${error.message}`,
        canRetry: true,
        failureReason: EngineFailureReason.MemoryAllocation,
      });
      return this.getStatus();
    }
    console.log(
      `[OpenClaw] startGateway: gateway process created (${elapsed()}), platform=${process.platform}`,
    );

    this.gatewayProcess = child;
    this.gatewayNetworkEnvironments.set(child, Object.freeze({ ...gatewayEnv }));
    const processGeneration = ++this.gatewayProcessGeneration;
    attachWebFetchRouteBridge(child, () => this.gatewayProcess === child &&
      this.gatewayProcessGeneration === processGeneration && !this.shutdownRequested && !this.applicationShuttingDown);
    this.coldStartingGateway = { child, processGeneration };
    this.launchedGatewayEnvironmentGeneration = launchEnvironmentGeneration;
    const logMemory: GatewayMemoryLogger = (event, exit) =>
      sampleMemory?.(event, { pid: child.pid ?? null, processGeneration }, exit);
    const observeStderr = this.attachGatewayExitHandlers(child, logMemory);
    this.attachGatewayProcessLogs(child, observeStderr);

    // Wait for the spawn event to confirm the process started (pid becomes available).
    child.once('spawn', () => {
      if (this.gatewayProcess === child && !this.shutdownRequested &&
          this.status.phase === EnginePhase.Starting && !startSignal?.aborted) {
        this.startupProgress.advance(progressId, EngineStartupStage.BootstrappingGateway);
      }
      logMemory?.(GatewayMemoryEvent.Spawn);
      const usesStartupPriority = ensureGatewayStartupPriority(child.pid);
      console.log(
        `[OpenClaw] gateway process spawned (${elapsed()}), pid=${child.pid}, startupPriority=normal, applied=${usesStartupPriority}`,
      );
    });

    return this.completeGatewayStart({
      child, processGeneration, lifecycleBeforeStart, port, version: runtime.version,
      startedAt: t0, signal: startSignal,
    });
  }

  private async completeGatewayStart({
    child, processGeneration, lifecycleBeforeStart, port, version, startedAt, signal,
    timeoutMs = GATEWAY_BOOT_TIMEOUT_MS,
  }: {
    child: GatewayProcess;
    processGeneration: number;
    lifecycleBeforeStart: number;
    port: number;
    version: string;
    startedAt: number;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<OpenClawEngineStatus> {
    const deadline = Date.now() + timeoutMs;
    const current = () => this.gatewayProcess === child &&
      this.gatewayProcessGeneration === processGeneration && isGatewayProcessAlive(child);
    const cancelled = () => this.shutdownRequested || this.applicationShuttingDown || signal?.aborted;
    const observation = new AbortController();
    const abort = () => observation.abort();
    const unavailable = () => cancelled() || observation.signal.aborted || !current() ||
      this.status.phase === EnginePhase.Error;
    signal?.addEventListener('abort', abort, { once: true });
    child.once('exit', abort);
    if (unavailable()) abort();
    try {
      const healthy = await this.waitForGatewayReady(port, timeoutMs, observation.signal);
      if (unavailable()) return this.getStatus();
      // The HTTP listener opens before native services publish their ready marker.
      // Publish Running only after that marker, so admission captures its lifecycle.
      let ready = healthy;
      let lifecycle = lifecycleBeforeStart;
      while (ready) {
        ready = await this.gatewayConfigReloadMonitor.waitForGatewayReadyAfter(
          lifecycle, Math.max(0, deadline - Date.now()), observation.signal,
        );
        if (unavailable()) return this.getStatus();
        if (!ready || !this.gatewayConfigReloadMonitor.isGatewayRestartPending()) break;
        lifecycle = this.gatewayConfigReloadMonitor.getGatewayLifecycleGeneration();
      }
      console.log(`[OpenClaw] startGateway: startup readiness returned (${Date.now() - startedAt}ms), ready=${ready}`);
      if (!ready) {
        this.setStatus({
          phase: EnginePhase.Error, version, message: t('gatewayStartupUnconfirmed'), canRetry: true,
        });
        void this.stopGatewayProcess(child).catch(error => {
          console.error('[OpenClaw] Failed startup process retirement remains unconfirmed:', error);
        });
        return this.getStatus();
      }
      if (this.coldStartingGateway?.child === child &&
          this.coldStartingGateway.processGeneration === processGeneration)
        this.coldStartingGateway = undefined;
      console.log(`[OpenClaw] startGateway: gateway is running, total startup time: ${Date.now() - startedAt}ms`);
      if ('send' in child && child.connected) {
        child.send(GATEWAY_READY_MESSAGE, () => {
          // Cache persistence is best-effort.
        });
      }
      this.setStatus({
        phase: EnginePhase.Running, version,
        message: `OpenClaw gateway is running on loopback:${port}.`, canRetry: false,
      });
      this.gatewayPortListener?.(port);
      return this.getStatus();
    } finally {
      observation.abort();
      signal?.removeEventListener('abort', abort);
      child.removeListener('exit', abort);
    }
  }

  beginApplicationShutdown(): void {
    this.applicationShuttingDown = true;
    this.shutdownRequested = true;
    this.startupProgress.finish(this.startupProgress.activeId, EngineStartupOutcome.Cancelled);
    this.cancelGatewayRestartBackoff?.();
    this.gatewayRestartWait?.abort();
  }

  async stopForApplicationShutdown(): Promise<void> {
    const pending = Promise.allSettled([this.startGatewayPromise, this.restartGatewayPromise]);
    await this.stopGateway();
    await pending;
  }

  async stopGateway(): Promise<void> {
    this.shutdownRequested = true;
    if (!this.gatewayRestartInProgress)
      this.startupProgress.finish(this.startupProgress.activeId, EngineStartupOutcome.Cancelled);
    this.gatewayRestartWait?.abort();

    this.cancelGatewayRestartBackoff?.();

    if (this.gatewayProcess) {
      const child = this.gatewayProcess;
      console.log('[OpenClaw] stopping gateway process...');
      await this.stopGatewayProcess(child).catch(error => {
        this.gatewayMutationUnresolved = true;
        throw this.gatewayShutdown?.failure ? this.gatewayShutdownFailure() : error;
      });
      this.gatewayMutationUnresolved = false;
      console.log('[OpenClaw] gateway process stopped');
      if (this.gatewayProcess === child) this.gatewayProcess = null;
    }
    await this.gatewayShutdown?.waitForStops().catch(error => {
      throw this.gatewayShutdown?.failure ? this.gatewayShutdownFailure() : error;
    });
    if (this.gatewayShutdown?.failure) throw this.gatewayShutdownFailure();

    const runtime = this.resolveRuntimeMetadata();
    this.setStatus({
      phase: runtime.root && runtime.version ? 'ready' : 'error',
      version: runtime.version,
      message:
        runtime.root && !runtime.version
          ? `OpenClaw runtime version metadata is missing or invalid: ${runtime.root}`
          : runtime.root
        ? 'OpenClaw runtime is ready. Gateway is stopped.'
        : `Bundled OpenClaw runtime is missing. Expected: ${runtime.expectedPathHint}`,
      canRetry: !runtime.root || !runtime.version,
    });
    this.gatewayPortListener?.(null);
  }
  /** Native package changes cannot race a live instance or an automatic restart. */
  async withStoppedGatewayForMutation<T>(operation: () => Promise<T>): Promise<T> {
    if (this.gatewayMutationLease) throw new Error('appPluginUnavailable');
    this.gatewayMutationLease = true;
    try {
      await this.stopGateway();
      await Promise.allSettled([this.startGatewayPromise, this.restartGatewayPromise].filter((promise): promise is Promise<OpenClawEngineStatus> => promise !== null));
      await this.stopGateway();
      if (this.gatewayProcess) throw new Error('appPluginCleanupUnresolved');
      this.gatewayMutationUnresolved = false;
      return await operation();
    } finally { this.gatewayMutationLease = false; }
  }
  isGatewayMutationInProgress(): boolean { return this.gatewayMutationLease; }

  async restartGateway(
    options: OpenClawGatewayRestartOptions = {},
  ): Promise<OpenClawEngineStatus> {
    if (this.gatewayShutdown?.failure) throw this.gatewayShutdownFailure();
    if (this.applicationShuttingDown || this.gatewayMutationLease || this.gatewayMutationUnresolved) return this.getStatus();
    if ((this.gatewayRestartTimer || this.gatewayRecoveryExhausted) && !options.userInitiated)
      return this.getStatus();
    if (options.userInitiated && !this.restartGatewayPromise) this.resetGatewayRecovery();
    if (this.restartGatewayPromise) {
      if (!options.afterCurrent) {
        console.log(
          '[OpenClaw] restartGateway: already in progress, reusing existing promise',
        );
        return this.restartGatewayPromise;
      }
      console.log(
        '[OpenClaw] restartGateway: queuing one restart after the current operation',
      );
      const activeRestart = this.restartGatewayPromise;
      const trailingRestart = activeRestart.then(
        () => this.performGatewayRestart(),
        () => this.performGatewayRestart(),
      );
      return this.trackGatewayRestart(trailingRestart);
    }
    if (this.startGatewayPromise) {
      this.gatewayRestartWait?.abort();
      console.log(
        '[OpenClaw] restartGateway: queuing one restart after the current start',
      );
      const activeStart = this.startGatewayPromise;
      const restartAfterStart = () =>
        this.shutdownRequested ? this.getStatus() : this.performGatewayRestart();
      const trailingRestart = activeStart.then(
        restartAfterStart,
        restartAfterStart,
      );
      return this.trackGatewayRestart(trailingRestart);
    }
    return this.trackGatewayRestart(this.performGatewayRestart());
  }

  private trackGatewayRestart(
    operation: Promise<OpenClawEngineStatus>,
  ): Promise<OpenClawEngineStatus> {
    const tracked = operation.finally(() => {
      if (this.restartGatewayPromise === tracked) {
        this.restartGatewayPromise = null;
      }
    });
    this.restartGatewayPromise = tracked;
    return tracked;
  }

  private async performGatewayRestart(): Promise<OpenClawEngineStatus> {
    if (this.gatewayShutdown?.failure) throw this.gatewayShutdownFailure();
    if (this.applicationShuttingDown || this.gatewayRecoveryExhausted) return this.getStatus();
    this.gatewayRestartInProgress = true;
    this.startupProgress.startAttempt(EngineStartupStage.StoppingGateway);
    this.setStatus({
      phase: EnginePhase.Starting,
      version: this.getStatus().version,
      message: 'Restarting OpenClaw gateway...',
      canRetry: false,
    });
    let result: OpenClawEngineStatus;
    try {
      console.log('[OpenClaw] restartGateway: stopping existing gateway...');
      await this.stopGateway();
      console.log('[OpenClaw] restartGateway: starting gateway with new env...');
      // Do not wait on the restart Promise owned by this very operation.
      result = await this.startGatewayOnce();
    } catch (error) {
      this.setStatus({
        phase: EnginePhase.Error,
        version: this.getStatus().version,
        message: this.gatewayShutdown?.failure ? t('gatewayShutdownUnconfirmed') :
          error instanceof Error ? error.message : String(error),
        canRetry: !this.gatewayShutdown?.failure,
      });
      if (this.gatewayShutdown?.failure) throw this.gatewayShutdownFailure();
      throw error;
    } finally {
      this.gatewayRestartInProgress = false;
    }
    if (this.shutdownRequested && result.phase === EnginePhase.Starting) {
      this.setStatus({ ...result, phase: EnginePhase.Ready, restarting: undefined });
      return this.getStatus();
    }
    return result;
  }

  private resolveRuntimeMetadata(): RuntimeMetadata {
    const runtimeRoot = findInstalledOpenClawRuntimeRoot();
    const expectedPathHint = app.isPackaged
      ? path.join(process.resourcesPath, 'cfmind')
      : path.join(app.getAppPath(), 'vendor', 'openclaw-runtime', 'current');

    if (!runtimeRoot) {
      return {
        root: null,
        version: null,
        expectedPathHint,
      };
    }

    return {
      root: runtimeRoot,
      version: this.readRuntimeVersion(runtimeRoot),
      expectedPathHint,
    };
  }

  private readRuntimeVersion(runtimeRoot: string): string | null {
    const fromRootPackage = parseJsonFile<{ version?: string }>(
      path.join(runtimeRoot, 'package.json'),
    )?.version;
    if (typeof fromRootPackage === 'string' && fromRootPackage.trim()) {
      return fromRootPackage.trim();
    }

    const fromOpenClawPackage = parseJsonFile<{ version?: string }>(
      path.join(runtimeRoot, 'node_modules', 'openclaw', 'package.json'),
    )?.version;
    if (typeof fromOpenClawPackage === 'string' && fromOpenClawPackage.trim()) {
      return fromOpenClawPackage.trim();
    }

    const fromBuildInfo = parseJsonFile<{ version?: string }>(
      path.join(runtimeRoot, 'runtime-build-info.json'),
    )?.version;
    if (typeof fromBuildInfo === 'string' && fromBuildInfo.trim()) {
      return fromBuildInfo.trim();
    }

    return null;
  }

  private ensureBareEntryFiles(runtimeRoot: string): void {
    if (app.isPackaged && process.platform === 'win32') {
      resolvePreparedWindowsGatewayLauncher(runtimeRoot);
      return;
    }
    const t0 = Date.now();

    // Fast path: if gateway-bundle.mjs exists, skip full dist extraction.
    // The bundle is the primary entry; dist/ modules are only needed as fallback.
    const bundlePath = path.join(runtimeRoot, 'gateway-bundle.mjs');
    if (fs.existsSync(bundlePath)) {
      console.log('[OpenClaw] ensureBareEntryFiles: bundle exists, skipping dist extraction');
      this.ensureControlUiFiles(runtimeRoot);
      console.log(`[OpenClaw] ensureBareEntryFiles: completed in ${Date.now() - t0}ms`);
      return;
    }

    console.log('[OpenClaw] ensureBareEntryFiles: no bundle found, checking bare files');
    const bareDistEntry = path.join(runtimeRoot, 'dist', 'entry.js');

    if (hasOpenClawCliRootFiles(runtimeRoot) && fs.existsSync(bareDistEntry)) {
      return;
    }

    const asarRoot = path.join(runtimeRoot, 'gateway.asar');
    const asarEntry = path.join(asarRoot, 'openclaw.mjs');
    if (!fs.existsSync(asarEntry)) {
      return;
    }
    if (!hasOpenClawCliRootFiles(asarRoot)) {
      throw new Error('OpenClaw public CLI archive is incomplete; rebuild the runtime.');
    }

    console.log('[OpenClaw] ensureBareEntryFiles: extracting from gateway.asar (no bundle)');

    try {
      for (const name of OPENCLAW_CLI_ROOT_FILES) {
        const bareFile = path.join(runtimeRoot, name);
        if (!fs.existsSync(bareFile)) {
          fs.writeFileSync(bareFile, fs.readFileSync(path.join(asarRoot, name)));
        }
      }

      const asarDist = path.join(asarRoot, 'dist');
      const bareDist = path.join(runtimeRoot, 'dist');
      if (fs.existsSync(asarDist) && !fs.existsSync(bareDistEntry)) {
        this.copyDirFromAsar(asarDist, bareDist);
        console.log('[OpenClaw] Extracted dist/');
      }

      console.log('[OpenClaw] Entry files extracted successfully.');
    } catch (err) {
      console.error('[OpenClaw] Failed to extract entry files from gateway.asar:', err);
    }
  }

  /**
   * Extract only dist/control-ui/ from gateway.asar if not already on disk.
   * The control-ui directory contains static HTML/CSS/JS assets served by the
   * gateway's admin UI and must exist as bare files on the filesystem.
   */
  private ensureControlUiFiles(runtimeRoot: string): void {
    const controlUiIndex = path.join(runtimeRoot, 'dist', 'control-ui', 'index.html');
    if (fs.existsSync(controlUiIndex)) {
      return;
    }

    const asarControlUi = path.join(runtimeRoot, 'gateway.asar', 'dist', 'control-ui');
    if (!fs.existsSync(asarControlUi)) {
      // control-ui may already exist as bare files from the runtime install (see install-openclaw-runtime.cjs)
      return;
    }

    console.log('[OpenClaw] Extracting dist/control-ui/ from gateway.asar...');
    try {
      this.copyDirFromAsar(asarControlUi, path.join(runtimeRoot, 'dist', 'control-ui'));
      console.log('[OpenClaw] Extracted dist/control-ui/');
    } catch (err) {
      console.error('[OpenClaw] Failed to extract dist/control-ui/ from gateway.asar:', err);
    }
  }

  private ensureBundledCliShims(): string | null {
    const shimDir = path.join(this.stateDir, 'bin');
    const { shell: shellWrapper, windows: windowsWrapper } =
      buildOpenClawCliShimSources();

    try {
      ensureDir(shimDir);
      for (const commandName of OPENCLAW_CLI_COMMAND_NAMES) {
        const shellPath = path.join(shimDir, commandName);
        const existingShell = fs.existsSync(shellPath) ? fs.readFileSync(shellPath, 'utf8') : '';
        if (existingShell !== shellWrapper) {
          fs.writeFileSync(shellPath, shellWrapper, 'utf8');
          fs.chmodSync(shellPath, 0o755);
        }

        if (process.platform === 'win32') {
          const cmdPath = path.join(shimDir, `${commandName}.cmd`);
          const existingCmd = fs.existsSync(cmdPath) ? fs.readFileSync(cmdPath, 'utf8') : '';
          if (existingCmd !== windowsWrapper) {
            fs.writeFileSync(cmdPath, windowsWrapper, 'utf8');
          }
        }
      }

      return shimDir;
    } catch (error) {
      console.error('[OpenClaw] Failed to prepare CLI shims:', error);
      return null;
    }
  }

  private copyDirFromAsar(srcDir: string, destDir: string): void {
    fs.mkdirSync(destDir, { recursive: true });
    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        this.copyDirFromAsar(srcPath, destPath);
      } else {
        fs.writeFileSync(destPath, fs.readFileSync(srcPath));
      }
    }
  }

  private resolveOpenClawGatewayEntry(runtimeRoot: string): string | null {
    if (app.isPackaged && process.platform === 'win32') {
      return resolvePreparedWindowsGatewayLauncher(runtimeRoot);
    }
    // Windows needs the CJS launcher because utilityProcess.fork() cannot load
    // the ESM bundle directly. macOS/Linux execute the dedicated ESM Gateway
    // bundle, while public CLI commands continue to use openclaw.mjs.
    const bundlePath = path.join(runtimeRoot, 'gateway-bundle.mjs');
    if (fs.existsSync(bundlePath)) {
      if (process.platform === 'win32') {
        console.log('[OpenClaw] resolveOpenClawEntry: using bundle fast path');
        return this.ensureGatewayLauncherCjsForBundle(runtimeRoot);
      }
      return resolveOpenClawGatewayBundleEntry(runtimeRoot);
    }

    const esmEntry = findPath([
      path.join(runtimeRoot, 'openclaw.mjs'),
      path.join(runtimeRoot, 'dist', 'entry.js'),
      path.join(runtimeRoot, 'dist', 'entry.mjs'),
      path.join(runtimeRoot, 'gateway.asar', 'openclaw.mjs'),
    ]);
    if (!esmEntry) return null;

    // On Windows, utilityProcess.fork() cannot load ESM modules directly because
    // the ESM loader misinterprets the drive letter (e.g. "D:") as a URL scheme.
    // Work around this by generating a CJS wrapper that imports the ESM entry via file:// URL.
    if (process.platform === 'win32') {
      return this.ensureGatewayLauncherCjs(runtimeRoot, esmEntry);
    }
    return esmEntry;
  }

  private ensureGatewayLauncherCjs(runtimeRoot: string, esmEntry: string): string {
    const launcherPath = path.join(runtimeRoot, 'gateway-launcher.cjs');
    const esmBasename = path.basename(esmEntry);
    const expectedContent =
      `// Auto-generated CJS wrapper for Windows ESM compatibility.\n` +
      `// On Windows, Electron utilityProcess.fork() cannot load ESM modules directly\n` +
      `// because the drive letter (e.g. "D:") is misinterpreted as a URL scheme.\n` +
      `const { pathToFileURL } = require('node:url');\n` +
      `const path = require('node:path');\n` +
      `const fs = require('node:fs');\n` +
      `// Enable V8 compile cache to speed up subsequent startups.\n` +
      `// Cache is stored per-user so it survives app restarts and reboots.\n` +
      buildOpenClawCompileCacheSetupSource() +
      `const esmEntry = path.join(__dirname, '${esmBasename}');\n` +
      `// Patch argv so openclaw's isMainModule() recognizes this as the main entry.\n` +
      `// In standard Node.js: process.argv = [execPath, scriptPath, ...args]\n` +
      `// In Electron utilityProcess: process.argv = [execPath, ...args] (no scriptPath)\n` +
      `// We must detect which layout we have to avoid overwriting the 'gateway' command arg.\n` +
      `// Use fs.realpathSync to resolve symlinks/junctions so that e.g.\n` +
      `// "...current/gateway-launcher.cjs" (junction) matches "...win-x64/gateway-launcher.cjs".\n` +
      `const _realpath = (p) => { try { return fs.realpathSync(path.resolve(p)); } catch { return path.resolve(p); } };\n` +
      `const _launcherInArgv = process.argv[1] &&\n` +
      `  _realpath(process.argv[1]).toLowerCase() === _realpath(__filename).toLowerCase();\n` +
      `if (_launcherInArgv) {\n` +
      `  process.argv[1] = esmEntry;\n` +
      `} else {\n` +
      `  process.argv.splice(1, 0, esmEntry);\n` +
      `}\n` +
      `// OpenClaw recognizes Node runtimes from argv[0]. Electron keeps its own\n` +
      `// executable path in that slot even with ELECTRON_RUN_AS_NODE=1.\n` +
      `process.argv[0] = 'node';\n` +
      `process.stderr.write('[openclaw-launcher] argv=' + JSON.stringify(process.argv) + '\\n');\n` +
      `process.stderr.write('[openclaw-launcher] node=' + process.versions.node + '\\n');\n` +
      `// Only the long-running gateway command needs an explicit event-loop handle.\n` +
      `// One-shot CLI commands (for example memory index/status) must be\n` +
      `// allowed to exit after their asynchronous work completes.\n` +
      OPENCLAW_LAUNCHER_KEEP_ALIVE_SOURCE +
      `const t0 = Date.now();\n` +
      `// Strategy 1: Try the esbuild single-file bundle via dynamic import().\n` +
      `// The bundle collapses ~1100 ESM modules into one file, eliminating the\n` +
      `// expensive ESM module resolution overhead in Electron's utilityProcess.\n` +
      `// We use import() (not require()) to avoid the ESM loader re-entrancy lock\n` +
      `// that causes microtask deadlocks when require(esm) is used.\n` +
      `const bundlePath = path.join(__dirname, 'gateway-bundle.mjs');\n` +
      `if (fs.existsSync(bundlePath)) {\n` +
      `  // Patch argv[1] to the bundle path so openclaw's isMainModule() matches.\n` +
      `  // isMainModule compares basename(import.meta.url) with basename(argv[1]);\n` +
      `  // both will be "gateway-bundle.mjs", satisfying the basename equality check.\n` +
      `  // argv[1] was already patched to esmEntry above; just overwrite it.\n` +
      `  process.argv[1] = bundlePath;\n` +
      `  process.stderr.write('[openclaw-launcher] argv(patched for bundle)=' + JSON.stringify(process.argv) + '\\n');\n` +
      `  const bundleUrl = pathToFileURL(bundlePath).href;\n` +
      `  process.stderr.write('[openclaw-launcher] loading bundle via import(): ' + bundleUrl + '\\n');\n` +
      `  import(bundleUrl).then(() => {\n` +
      `    process.stderr.write('[openclaw-launcher] import(gateway-bundle.mjs) ok (' + (Date.now() - t0) + 'ms)\\n');\n` +
      `    if (_keepAlive) clearInterval(_keepAlive);\n` +
      `    try { require('node:module').flushCompileCache(); } catch (_) {}\n` +
      `  }).catch((err) => {\n` +
      `    process.stderr.write('[openclaw-launcher] import(gateway-bundle.mjs) failed (' + (Date.now() - t0) + 'ms): ' + (err.stack || err) + '\\n');\n` +
      `    process.stderr.write('[openclaw-launcher] Falling back to multi-file dist...\\n');\n` +
      `    return _loadFallback();\n` +
      `  });\n` +
      `} else {\n` +
      `  _loadFallback();\n` +
      `}\n` +
      `// Fallback: load the original multi-file dist.\n` +
      `function _loadFallback() {\n` +
      `  try {\n` +
      `    try {\n` +
      `      const wf = require('./dist/warning-filter.js');\n` +
      `      if (typeof wf.installProcessWarningFilter === 'function') {\n` +
      `        wf.installProcessWarningFilter();\n` +
      `      }\n` +
      `    } catch (_) {}\n` +
      `    require('./dist/entry.js');\n` +
      `    process.stderr.write('[openclaw-launcher] require(entry.js) ok (' + (Date.now() - t0) + 'ms)\\n');\n` +
      `    if (_keepAlive) clearInterval(_keepAlive);\n` +
      `    try { require('node:module').flushCompileCache(); } catch (_) {}\n` +
      `  } catch (err) {\n` +
      `    process.stderr.write('[openclaw-launcher] require(entry.js) failed (' + (Date.now() - t0) + 'ms): ' + err.message + '\\n');\n` +
      `    const entryPath = path.join(__dirname, 'dist', 'entry.js');\n` +
      `    const importUrl = pathToFileURL(entryPath).href;\n` +
      `    process.stderr.write('[openclaw-launcher] falling back to import(): ' + importUrl + '\\n');\n` +
      `    import(importUrl).then(() => {\n` +
      `      process.stderr.write('[openclaw-launcher] import() ok (' + (Date.now() - t0) + 'ms)\\n');\n` +
      `      if (_keepAlive) clearInterval(_keepAlive);\n` +
      `    }).catch((err2) => {\n` +
      `      process.stderr.write('[openclaw-launcher] ERROR (' + (Date.now() - t0) + 'ms): ' + (err2.stack || err2) + '\\n');\n` +
      `      process.exit(1);\n` +
      `    });\n` +
      `  }\n` +
      `}\n`;

    try {
      const existing = fs.existsSync(launcherPath) ? fs.readFileSync(launcherPath, 'utf8') : '';
      if (existing !== expectedContent) {
        fs.writeFileSync(launcherPath, expectedContent, 'utf8');
        console.log(`[OpenClaw] Generated gateway-launcher.cjs for Windows ESM compat`);
      }
    } catch (err) {
      console.error('[OpenClaw] Failed to write gateway-launcher.cjs:', err);
      return esmEntry;
    }
    return launcherPath;
  }

  /**
   * Generate a simplified CJS launcher that loads gateway-bundle.mjs directly.
   * Unlike ensureGatewayLauncherCjs(), this version does not include a fallback
   * to dist/entry.js because the bundle is guaranteed to exist.
   */
  private ensureGatewayLauncherCjsForBundle(runtimeRoot: string): string {
    try {
      const result = ensureOpenClawGatewayBundleLauncher(runtimeRoot);
      if (result.changed) {
        if (result.replaced) {
          console.log(
            '[OpenClaw] Overwriting existing gateway-launcher.cjs (switching to bundle-only mode)',
          );
        }
        console.log('[OpenClaw] Generated gateway-launcher.cjs for bundle-only mode');
      }
      return result.launcherPath;
    } catch (err) {
      console.error('[OpenClaw] Failed to write gateway-launcher.cjs:', err);
      // Fall back to the legacy launcher generation
      const esmEntry = findPath([
        path.join(runtimeRoot, 'openclaw.mjs'),
        path.join(runtimeRoot, 'gateway.asar', 'openclaw.mjs'),
      ]);
      if (esmEntry) return this.ensureGatewayLauncherCjs(runtimeRoot, esmEntry);
      return path.join(runtimeRoot, 'gateway-launcher.cjs');
    }
  }

  private prepareRuntimeCleanup(runtimeRoot: string): string | null {
    if (app.isPackaged && process.platform === 'win32') {
      return loadPreparedWindowsRuntimePreload(runtimeRoot);
    }
    return prepareWindowsRuntimeCleanup(runtimeRoot);
  }

  private resolveGatewayClientEntry(runtimeRoot: string): string | null {
    this.prepareRuntimeCleanup(runtimeRoot);
    const distRoots = [
      path.join(runtimeRoot, 'dist'),
      path.join(runtimeRoot, 'gateway.asar', 'dist'),
    ];

    for (const distRoot of distRoots) {
      const clientEntry = this.findGatewayClientEntryFromDistRoot(distRoot);
      if (clientEntry) {
        return clientEntry;
      }
    }

    return null;
  }

  private findGatewayClientEntryFromDistRoot(distRoot: string): string | null {
    const gatewayClient = path.join(distRoot, 'gateway', 'client.js');
    if (fs.existsSync(gatewayClient)) {
      return gatewayClient;
    }

    const directClient = path.join(distRoot, 'client.js');
    if (fs.existsSync(directClient)) {
      return directClient;
    }

    try {
      if (!fs.existsSync(distRoot) || !fs.statSync(distRoot).isDirectory()) {
        return null;
      }

      const candidates = fs
        .readdirSync(distRoot)
        .filter(name => /^client(?:-.*)?\.m?js$/i.test(name))
        .sort();

      // v2026.4.11+ bundles multiple client modules (Slack, Gateway, etc.)
      // with hashed filenames. We need to find the one that actually exports
      // GatewayClient by checking each candidate's exports.
      for (const candidate of candidates) {
        const fullPath = path.join(distRoot, candidate);
        try {
           
          const loaded = require(fullPath) as Record<string, unknown>;
          // Check if GatewayClient is directly exported or exported as 't' (minified)
          if (typeof loaded.GatewayClient === 'function') {
            return fullPath;
          }
          // In minified builds, GatewayClient might be exported as 't'
          const ctor = loaded.t;
          if (typeof ctor === 'function' && ctor.name === 'GatewayClient') {
            return fullPath;
          }
          // Fallback: check prototype methods
          if (
            typeof ctor === 'function' &&
            ctor.prototype &&
            typeof ctor.prototype.start === 'function' &&
            typeof ctor.prototype.stop === 'function' &&
            typeof ctor.prototype.request === 'function'
          ) {
            return fullPath;
          }
        } catch {
          // Skip modules that fail to load
          continue;
        }
      }
    } catch {
      // ignore
    }

    return null;
  }

  private ensureGatewayToken(): string {
    try {
      const existing = fs.readFileSync(this.gatewayTokenPath, 'utf8').trim();
      if (existing) {
        return existing;
      }
    } catch {
      // ignore
    }

    const token = crypto.randomBytes(24).toString('hex');
    ensureDir(path.dirname(this.gatewayTokenPath));
    fs.writeFileSync(this.gatewayTokenPath, token, 'utf8');
    return token;
  }

  getGatewayToken(): string | null {
    return this.readGatewayToken();
  }

  getGatewayPort(): number {
    return this.gatewayPort ?? this.readGatewayPort() ?? DEFAULT_OPENCLAW_GATEWAY_PORT;
  }

  getConfiguredGatewayPort(): number {
    return this.readGatewayPort() ?? this.gatewayPort ?? DEFAULT_OPENCLAW_GATEWAY_PORT;
  }

  async setGatewayPort(port: number): Promise<{
    success: boolean;
    error?: string;
    errorCode?: GatewayPortSetErrorCode;
    requiresRestart?: boolean;
  }> {
    const validation = validateGatewayPortNumber(port);
    if (validation.valid === false) {
      return {
        success: false,
        errorCode: GatewayPortSetErrorCode.Invalid,
        error: validation.code,
      };
    }
    if (this.status.phase === 'starting') {
      return {
        success: false,
        errorCode: GatewayPortSetErrorCode.Busy,
        error: 'The gateway is starting. Try again after startup completes.',
      };
    }

    const activePort = this.gatewayPort;
    const isCurrentRunningPort = this.status.phase === 'running' && port === activePort;
    if (!isCurrentRunningPort && !(await isLoopbackPortAvailable(port))) {
      return {
        success: false,
        errorCode: GatewayPortSetErrorCode.Unavailable,
        error: `Loopback port ${port} is already in use or reserved.`,
      };
    }

    try {
      this.writeGatewayPort(port);
      const requiresRestart = this.status.phase === 'running' && port !== activePort;
      if (!requiresRestart) {
        this.gatewayPort = port;
        this.gatewayPortListener?.(port);
      }
      return { success: true, requiresRestart };
    } catch (err) {
      return {
        success: false,
        errorCode: GatewayPortSetErrorCode.SaveFailed,
        error: err instanceof Error ? err.message : 'Failed to save port setting',
      };
    }
  }

  private readGatewayToken(): string | null {
    try {
      const token = fs.readFileSync(this.gatewayTokenPath, 'utf8').trim();
      return token || null;
    } catch {
      return null;
    }
  }

  private ensureConfigFile(): void {
    ensureDir(path.dirname(this.configPath));

    if (!fs.existsSync(this.configPath)) {
      fs.writeFileSync(
        this.configPath,
        JSON.stringify(buildInitialOpenClawConfig(), null, 2) + '\n',
        'utf8',
      );
      return;
    }
    try {
      const raw = fs.readFileSync(this.configPath, 'utf8');
      const parsedConfig: unknown = JSON.parse(raw);
      if (!parsedConfig || typeof parsedConfig !== 'object' || Array.isArray(parsedConfig)) {
        return;
      }
      const authored = parsedConfig as Record<string, unknown>;
      let config = projectRetiredManagedHeartbeat(authored);
      let changed = config !== authored;
      const gateway = config.gateway;
      const gatewayRecord =
        gateway && typeof gateway === 'object' && !Array.isArray(gateway)
          ? (gateway as Record<string, unknown>)
          : {};
      if (!gatewayRecord.mode) {
        config = { ...config, gateway: { ...gatewayRecord, mode: 'local' } };
        changed = true;
      }

      if (changed) {
        fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
      }
    } catch {
      // ignore parse errors
    }
  }

  private writeGatewayPort(port: number): void {
    fs.writeFileSync(
      this.gatewayPortPath,
      JSON.stringify({ port, updatedAt: Date.now() }, null, 2),
      'utf8',
    );
  }

  private readGatewayPort(): number | null {
    const payload = parseJsonFile<{ port?: number }>(this.gatewayPortPath);
    if (!payload) return null;
    const validation = validateGatewayPortNumber(payload.port);
    return validation.valid === true ? validation.port : null;
  }

  private async resolveGatewayPort(): Promise<number> {
    const preferredPorts: number[] = [];

    const persisted = this.readGatewayPort();
    if (persisted) preferredPorts.push(persisted);
    if (this.gatewayPort) preferredPorts.push(this.gatewayPort);
    preferredPorts.push(DEFAULT_OPENCLAW_GATEWAY_PORT);
    preferredPorts.push(
      ...Array.from(
        { length: GATEWAY_PORT_SCAN_LIMIT },
        (_, index) => DEFAULT_OPENCLAW_GATEWAY_PORT + index + 1,
      ),
    );

    const availablePort = await findAvailableLoopbackPort(preferredPorts);
    if (availablePort !== null) return availablePort;

    throw new Error('No available loopback port for OpenClaw gateway.');
  }

  private async isGatewayHealthy(port: number, verbose = false): Promise<boolean> {
    const probeUrls = [
      `http://127.0.0.1:${port}/health`,
      `http://127.0.0.1:${port}/healthz`,
      `http://127.0.0.1:${port}/ready`,
      `http://127.0.0.1:${port}/`,
    ];

    // Run all HTTP probes in parallel and resolve as soon as any succeeds.
    // Previously these ran sequentially, costing up to 4*1200ms per tick.
    const httpResults: string[] = [];
    const httpProbes = probeUrls.map(async (url, i) => {
      try {
        const response = await fetchWithTimeout(url, 1500);
        if (verbose) httpResults[i] = `${url} -> ${response.status}`;
        if (response.status < 500) return true;
      } catch (err) {
        if (verbose) httpResults[i] = `${url} -> ${(err as Error).message || err}`;
      }
      return false;
    });

    const results = await Promise.all(httpProbes);
    const healthy = results.some(Boolean);
    if (verbose && !healthy) {
      const tcpResult = (await isPortReachable('127.0.0.1', port, 1500))
        ? 'reachable'
        : 'unreachable';
      console.log(`[OpenClaw] health probe details: http=not-ready, tcp=${tcpResult}, ${httpResults.join(', ')}`);
    }
    return healthy;
  }

  private waitForGatewayReady(port: number, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    const startedAt = Date.now();
    let pollCount = 0;
    return new Promise(resolve => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (ready: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(deadlineTimer);
        signal?.removeEventListener('abort', onAbort);
        resolve(ready);
      };
      const onAbort = () => finish(false);
      const tick = async () => {
        if (settled) return;
        if (this.shutdownRequested || this.applicationShuttingDown || signal?.aborted) {
          console.log('[OpenClaw] waitForGatewayReady: shutdown requested, giving up');
          finish(false);
          return;
        }

        if (!this.gatewayProcess) {
          console.log(
            '[OpenClaw] waitForGatewayReady: gateway process is gone (exited early), giving up',
          );
          finish(false);
          return;
        }

        pollCount += 1;
        const elapsedMs = Date.now() - startedAt;

        // Log verbose probe details every 10 polls to diagnose health check failures.
        const verboseProbe = pollCount % 10 === 0;
        const healthy = await this.isGatewayHealthy(port, verboseProbe);
        if (settled) return;
        if (this.shutdownRequested || this.applicationShuttingDown || signal?.aborted) {
          finish(false);
          return;
        }
        if (healthy) {
          console.log(
            `[OpenClaw] waitForGatewayReady: gateway healthy after ${elapsedMs}ms (${pollCount} polls)`,
          );
          finish(true);
          return;
        }

        if (elapsedMs >= timeoutMs) {
          console.log(
            `[OpenClaw] waitForGatewayReady: timed out after ${timeoutMs}ms (${pollCount} polls)`,
          );
          finish(false);
          return;
        }

        if (pollCount % 5 === 0) {
          console.log(
            `[OpenClaw] waitForGatewayReady: poll #${pollCount}, elapsed=${elapsedMs}ms`,
          );
        }

        timer = setTimeout(() => {
          void tick();
        }, GATEWAY_HEALTH_POLL_INTERVAL_MS);
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      deadlineTimer = setTimeout(() => finish(false), timeoutMs);
      void tick();
    });
  }

  private stopGatewayProcess(child: GatewayProcess): Promise<void> {
    this.expectedGatewayExits.add(child);
    return this.gatewayShutdownOwner().stop(child);
  }

  private gatewayShutdownOwner(): GatewayProcessShutdown {
    this.gatewayShutdown ??= new GatewayProcessShutdown(failure => {
      console.error('[OpenClaw] Gateway retirement failed:', failure);
      this.setStatus({
        phase: EnginePhase.Error,
        version: this.status?.version ?? null,
        message: t('gatewayShutdownUnconfirmed'),
        canRetry: false,
      });
    });
    return this.gatewayShutdown;
  }

  private gatewayShutdownFailure(): Error {
    return new Error(t('gatewayShutdownUnconfirmed'), { cause: this.gatewayShutdown?.failure });
  }

  // Workaround: Electron utilityProcess V8 isolate reports getTimezoneOffset()=0.
  private static rewriteUtcTimestamps(text: string): string {
    return text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, utc => {
      const d = new Date(utc);
      if (Number.isNaN(d.getTime())) return utc;
      const pad = (n: number) => String(n).padStart(2, '0');
      const ms = String(d.getMilliseconds()).padStart(3, '0');
      const offsetMin = -d.getTimezoneOffset();
      const sign = offsetMin >= 0 ? '+' : '-';
      const absH = Math.floor(Math.abs(offsetMin) / 60);
      const absM = Math.abs(offsetMin) % 60;
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${ms}${sign}${pad(absH)}:${pad(absM)}`;
    });
  }

  private attachGatewayProcessLogs(child: GatewayProcess, observeStderr?: (line: string) => void): void {
    try {
      ensureDir(path.dirname(this.gatewayLogPath));
    } catch (error) {
      console.warn(`[OpenClaw] Gateway log directory unavailable: ${JSON.stringify(redactLogText(String(error)))}`);
    }
    const stdoutLogFilter = new GatewayStdoutLogFilter();
    let stderrPartialLine = '';
    const appendLog = (chunk: Buffer | string, stream: 'stdout' | 'stderr') => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString();
      const line = `[${new Date().toISOString()}] [${stream}] ${text}`;
      try {
        managedLogs.append(LogKind.Gateway, this.gatewayLogPath, redactLogText(line));
      } catch {
        // Console forwarding below retains the record in Main's bounded fallback path.
      }
    };
    const emitLines = (text: string, stream: 'stdout' | 'stderr') => {
      for (const line of text.split(/\r?\n/)) {
        if (!line) continue;
        if (stream === 'stderr') observeStderr?.(line);
        this.observeGatewayProcessLine(child, line);
        appendLog(`${line}\n`, stream);
        const renderedLine = OpenClawEngineManager.rewriteUtcTimestamps(line);
        if (stream === 'stdout') {
          console.log(`[OpenClaw stdout] ${renderedLine}`);
        } else {
          console.error(`[OpenClaw stderr] ${renderedLine}`);
        }
      }
    };

    child.stdout?.on('data', chunk => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString();
      // OpenClaw's config.get schema walk logs one debug line for every path
      // whose name looks sensitive. These are schema classifications, not
      // leaked values or actionable warnings, and can produce hundreds of
      // lines whenever the Control UI connects. Thinking, assistant, and item
      // stream websocket events are similarly high-volume transport metadata,
      // so retain only the first and last event for each run and stream.
      // The filter also removes individual plugin loading lines while
      // preserving load summaries and websocket polling diagnostics.
      const filteredText = stdoutLogFilter.push(text);
      if (!filteredText) return;
      emitLines(filteredText, 'stdout');
    });
    child.stdout?.on('end', () => {
      const tail = stdoutLogFilter.flush();
      if (!tail) return;
      emitLines(tail, 'stdout');
    });
    child.stderr?.on('data', chunk => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString();
      const combined = stderrPartialLine + text;
      const lastNewlineIndex = combined.lastIndexOf('\n');
      if (lastNewlineIndex < 0) {
        stderrPartialLine = combined;
        return;
      }
      emitLines(combined.slice(0, lastNewlineIndex + 1), 'stderr');
      stderrPartialLine = combined.slice(lastNewlineIndex + 1);
    });
    child.stderr?.on('end', () => {
      if (!stderrPartialLine) return;
      emitLines(stderrPartialLine, 'stderr');
      stderrPartialLine = '';
    });
  }

  private attachGatewayExitHandlers(child: GatewayProcess, logMemory?: GatewayMemoryLogger) {
    const processGeneration = this.gatewayProcessGeneration;
    let failureReason: EngineFailureReason | undefined;
    let publishedExitStatus: OpenClawEngineStatus | undefined;
    this.gatewayShutdownOwner().observe(child);
    child.once('error', (...args: unknown[]) => {
      // UtilityProcess error: (type: string, location: string)
      // ChildProcess error: (err: Error)
      const errorMsg =
        args[0] instanceof Error ? args[0].message : `${args[0]}${args[1] ? ` (${args[1]})` : ''}`;
      console.error(`[OpenClaw] gateway process error event: ${errorMsg}`);
      // Let the exit handler consume the expected-exit marker if this child exits.
      // Consuming it here would let a later exit trigger a spurious restart.
      if (this.expectedGatewayExits.has(child)) return;
      if (this.gatewayProcess !== child) return;
      if (this.shutdownRequested) return;
      if (child.pid === undefined) {
        logMemory?.(GatewayMemoryEvent.SpawnError);
        if (args[0] instanceof Error && (args[0] as NodeJS.ErrnoException).code === 'ENOMEM') {
          failureReason = EngineFailureReason.MemoryAllocation;
        }
      }
      this.setStatus({
        phase: 'error',
        version: this.status.version,
        message: `OpenClaw gateway process error: ${errorMsg}`,
        canRetry: true,
        ...(failureReason ? { failureReason } : {}),
      });
    });

    const onExit: GatewayExitListener = (code, signal) => {
      console.log(`[OpenClaw] gateway process exited with code=${code}, signal=${signal ?? 'null'}`);
      const isCurrentProcess = this.gatewayProcess === child;
      if (isCurrentProcess) {
        this.gatewayConfigReloadMonitor.observeGatewayExit();
        this.gatewayProcess = null;
        if (this.coldStartingGateway?.child === child) this.coldStartingGateway = undefined;
        // A stop timeout retains this owner until its actual exit is observed.
        // A superseded process cannot release the current owner's fence.
        this.gatewayMutationUnresolved = false;
      }
      if (this.expectedGatewayExits.has(child)) {
        this.expectedGatewayExits.delete(child);
        return;
      }
      if (!isCurrentProcess) return;
      if (this.shutdownRequested) return;

      logMemory?.(GatewayMemoryEvent.UnexpectedExit, { code, signal });
      this.setStatus({
        phase: 'error',
        version: this.status.version,
        message: `OpenClaw gateway exited unexpectedly (code=${code ?? 'null'}).`,
        canRetry: true,
        ...(failureReason ? { failureReason } : {}),
      });
      this.scheduleGatewayRestart();
      publishedExitStatus = this.status;
    };
    (child as ChildProcess).once('exit', onExit);

    return (line: string): void => {
      if (failureReason || !isGatewayOutOfMemory(line) || this.shutdownRequested ||
          processGeneration !== this.gatewayProcessGeneration) return;
      if (this.gatewayProcess === child && !this.expectedGatewayExits.has(child)) {
        failureReason = EngineFailureReason.MemoryAllocation;
        logMemory?.(GatewayMemoryEvent.FatalStderr);
        return;
      }
      // Node may deliver the final stderr line after exit. Enrich only the status
      // published for this exit, without resetting its diagnostic window or retry.
      if (!publishedExitStatus || this.status !== publishedExitStatus) return;
      failureReason = EngineFailureReason.MemoryAllocation;
      this.status = { ...this.status, failureReason };
      const diagnosticId = this.status.diagnosticId;
      const failure = diagnosticId ? this.diagnosticFailures?.get(diagnosticId) : undefined;
      if (failure)
        this.diagnosticFailures?.set(failure.id, { ...failure, status: { ...failure.status, failureReason } });
      this.emit('status', this.getStatus());
    };
  }

  private observeGatewayProcessLine(child: GatewayProcess, line: string): void {
    if (this.gatewayProcess !== child) return;
    const coldStarting = this.coldStartingGateway?.child === child &&
      this.coldStartingGateway.processGeneration === this.gatewayProcessGeneration;
    const wasRestarting = this.gatewayConfigReloadMonitor.isGatewayRestartPending();
    const lifecycleBeforeLine = coldStarting
      ? this.gatewayConfigReloadMonitor.getGatewayLifecycleGeneration() : undefined;
    this.gatewayConfigReloadMonitor.observeLine(line);
    if (this.shutdownRequested || this.applicationShuttingDown) return;
    if (coldStarting && this.status.phase === EnginePhase.Error) return;
    const isRestarting = this.gatewayConfigReloadMonitor.isGatewayRestartPending();
    const observesStartup = !this.gatewayRestartWait?.signal.aborted && !this.expectedGatewayExits?.has(child);
    if (isRestarting && !wasRestarting) {
      if (observesStartup) this.startupProgress.startAttempt(EngineStartupStage.RestartingGateway);
      this.setStatus({
        phase: EnginePhase.Starting,
        version: this.status.version,
        message: 'Restarting OpenClaw gateway...',
        canRetry: false,
        restarting: true,
      });
    } else if (wasRestarting && !isRestarting && !coldStarting) {
      this.setStatus({
        phase: EnginePhase.Running,
        version: this.status.version,
        message: 'OpenClaw gateway is running.',
        canRetry: false,
      });
    }
    if (observesStartup && (coldStarting || isRestarting) && this.status.phase === EnginePhase.Starting) {
      const nativeReady = lifecycleBeforeLine !== undefined &&
        lifecycleBeforeLine !== this.gatewayConfigReloadMonitor.getGatewayLifecycleGeneration();
      const observation = nativeReady
        ? { stage: EngineStartupStage.ConfirmingGatewayReadiness, observedAt: undefined }
        : getGatewayStartupStage(line, this.startupProgress.activeStage);
      if (observation)
        this.startupProgress.advance(this.startupProgress.activeId, observation.stage, observation.observedAt);
    }
  }

  private scheduleGatewayRestart(): void {
    if (this.gatewayShutdown?.failure) return;
    if (this.shutdownRequested) return;
    if (this.gatewayRestartTimer) return;
    const { failureReason } = this.status;

    if (this.gatewayRestartAttempt >= GATEWAY_MAX_RESTART_ATTEMPTS) {
      this.gatewayRecoveryExhausted = true;
      console.error(
        `[OpenClaw] gateway auto-restart limit reached (${GATEWAY_MAX_RESTART_ATTEMPTS} attempts), giving up`,
      );
      return;
    }

    const delay =
      GATEWAY_RESTART_DELAYS[
        Math.min(this.gatewayRestartAttempt, GATEWAY_RESTART_DELAYS.length - 1)
      ];
    this.gatewayRestartAttempt++;
    const backoff = Promise.withResolvers<OpenClawEngineStatus>();
    this.gatewayRestartBackoff = backoff.promise;
    const settle = () => {
      if (this.gatewayRestartBackoff === backoff.promise) {
        this.gatewayRestartBackoff = undefined;
        this.cancelGatewayRestartBackoff = undefined;
      }
      backoff.resolve(this.getStatus());
    };
    console.log(
      `[OpenClaw] scheduling gateway restart attempt ${this.gatewayRestartAttempt}/${GATEWAY_MAX_RESTART_ATTEMPTS} in ${delay}ms`,
    );

    const timer = setTimeout(() => {
      this.gatewayRestartTimer = null;
      if (this.shutdownRequested) {
        settle();
        return;
      }
      const processGeneration = this.gatewayProcessGeneration;
      void this.startGateway().then(status => {
        if (status.phase === EnginePhase.Error && this.status.phase === EnginePhase.Error &&
            status.diagnosticId === this.status.diagnosticId &&
            !this.gatewayRestartTimer && this.gatewayRestartAttempt >= GATEWAY_MAX_RESTART_ATTEMPTS)
          this.gatewayRecoveryExhausted = true;
      }).catch(error => {
        console.error('[OpenClaw] Gateway automatic restart failed:', error);
        if (this.shutdownRequested || this.applicationShuttingDown || this.gatewayRestartTimer ||
            this.startGatewayPromise !== null || this.restartGatewayPromise ||
            this.gatewayProcessGeneration !== processGeneration ||
            this.status.phase !== EnginePhase.Starting) return;
        if (this.gatewayRestartAttempt >= GATEWAY_MAX_RESTART_ATTEMPTS)
          this.gatewayRecoveryExhausted = true;
        this.setStatus({
          phase: EnginePhase.Error,
          version: this.status.version,
          message: redactLogText(error instanceof Error ? error.message : String(error)),
          canRetry: !this.gatewayShutdown?.failure,
        });
      }).finally(settle);
    }, delay);
    this.gatewayRestartTimer = timer;
    this.cancelGatewayRestartBackoff = () => {
      clearTimeout(timer);
      this.gatewayRestartTimer = null;
      settle();
    };
    this.startupProgress.startStage(EngineStartupStage.WaitingToRestart);
    this.setStatus({
      phase: EnginePhase.Starting,
      version: this.status.version,
      message: 'Waiting to restart OpenClaw gateway...',
      canRetry: false,
      restarting: true,
      ...(failureReason ? { failureReason } : {}),
    });
  }

  private resetGatewayRecovery(): void {
    this.gatewayRestartAttempt = 0;
    this.gatewayRecoveryExhausted = false;
  }

  private setStatus(next: OpenClawEngineStatus): void {
    const { failureReason: nextFailureReason, ...nextStatus } = next;
    const previousPhase = this.status?.phase;
    if (next.phase === 'error') {
      console.error('[OpenClaw] Engine error:', next);
    }
    const restarting = this.gatewayRestartInProgress ||
      (this.status?.phase === EnginePhase.Starting && this.status.restarting === true);
    const phase = this.gatewayRestartInProgress && next.phase === EnginePhase.Ready
      ? EnginePhase.Starting
      : next.phase;
    if (previousPhase === EnginePhase.Running && phase !== EnginePhase.Running) {
      if (this.gatewayRunningSince !== undefined &&
          performance.now() - this.gatewayRunningSince >= GATEWAY_STABLE_RUNNING_MS)
        this.resetGatewayRecovery();
      this.gatewayRunningSince = undefined;
    } else if (phase === EnginePhase.Running && previousPhase !== EnginePhase.Running) {
      this.gatewayRunningSince = performance.now();
    }
    const failureReason = phase === EnginePhase.Error
      ? nextFailureReason
      : next.phase === EnginePhase.Starting
        ? nextFailureReason ?? (previousPhase === EnginePhase.Starting && this.status.restarting
          ? this.status.failureReason : undefined)
        : undefined;
    if (phase === EnginePhase.Starting && this.status?.phase !== EnginePhase.Starting) {
      this.diagnosticStartedAt = Date.now();
      this.diagnosticId = crypto.randomUUID();
    }
    if (phase === EnginePhase.Error) this.diagnosticId = crypto.randomUUID();
    this.status = {
      ...nextStatus,
      phase,
      ...(failureReason ? { failureReason } : {}),
      ...(phase === EnginePhase.Starting && (restarting || next.restarting)
        ? { restarting: true }
        : {}),
      message: next.message ? redactLogText(next.message).slice(0, 500) : undefined,
      diagnosticId: phase === EnginePhase.Error ? this.diagnosticId
        : phase === EnginePhase.Starting && (restarting || next.restarting)
          ? this.status.diagnosticId : undefined,
    };
    if (phase === EnginePhase.Error) {
      this.startupProgress.finish(this.startupProgress.activeId, EngineStartupOutcome.Failed);
      const failedAt = Date.now();
      const failures = this.diagnosticFailures ??= new Map();
      failures.set(this.diagnosticId, {
        id: this.diagnosticId,
        startedAt: previousPhase === EnginePhase.Starting
          ? this.diagnosticStartedAt ?? failedAt - 120_000
          : failedAt - 120_000,
        failedAt,
        processGeneration: this.gatewayProcessGeneration,
        status: this.getStatus(),
      });
      if (failures.size > GATEWAY_RETAINED_FAILURES) {
        const oldest = failures.keys().next().value;
        if (oldest !== undefined) failures.delete(oldest);
      }
    }
    if (phase === EnginePhase.Running && previousPhase !== EnginePhase.Running) {
      this.startupProgress.gatewayRunning();
    }
    this.emit('status', this.getStatus());
  }
}
