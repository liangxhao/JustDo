/**
 * OpenClaw ACPX runtime adapter. It wraps the upstream acpx runtime with
 * OpenClaw session metadata, lease tracking, model scoping, and cleanup policy.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import {
  type AcpAgentRegistry,
  type AcpProcessLaunch,
  type AcpProcessStarted,
  type AcpRuntimeDoctorReport,
  type AcpRuntimeEvent,
  type AcpRuntimeOptions,
  type AcpRuntimeStatus,
  type AcpRuntimeTurnResult,
  AcpxRuntime as BaseAcpxRuntime,
  decodeAcpxRuntimeHandleState,
} from 'acpx/runtime';
import { redactSensitiveText } from 'openclaw/plugin-sdk/security-runtime';
import { normalizeOptionalLowercaseString as normalizeAgentName } from 'openclaw/plugin-sdk/string-coerce-runtime';
import { sliceUtf16Safe } from 'openclaw/plugin-sdk/text-utility-runtime';

import {
  type AcpRuntime,
  type AcpRuntimeCapabilities,
  AcpRuntimeError,
  type AcpRuntimeErrorCode,
} from '../runtime-api.js';
import { OPENCLAW_CODEX_CONFIG_ARG } from './codex-adapter.js';
import {
  type AcpxAgentCommand,
  isClaudeAcpCommand,
  isCodexAcpCommand,
  isOpenClawBridgeCommand,
  OPENCODE_ACP_WRAPPER_NAME,
  resolveAgentCommand,
  splitCommandParts,
} from './command-line.js';
import { assertClaudeHarnessAdapter, type HarnessMcpServer } from './harness/claude-policy.js';
import { isNativeAcpTarget, type ManagedAcpTarget, type ManagedHarnessPolicy } from './harness/runtime-qualification.js';
import {
  ensureSessionWithModelRef,
  withAcpxSessionOptions,
  withOpenClawModelRef,
} from './model-ref.js';
import { resolveAcpxPluginRoot } from './plugin-root.mjs';
import {
  ACPX_PROBE_LEASE_SESSION_KEY,
  type AcpxProcessLeaseStore,
  hashAcpxProcessCommand,
  readAcpxProcessLeaseIdentity,
  withAcpxLeaseArgs,
} from './process-lease.js';
import {
  cleanupOpenClawOwnedAcpxPendingLease,
  isOpenClawLeaseAwareAcpxProcessCommand,
} from './process-reaper.js';
import { AcpxGenerationRegistry } from './runtime-generations.js';
import { AcpxRuntimeProbe } from './runtime-probe.js';
import { prepareAcpxProcessCleanup } from './runtime-process-cleanup.js';
import type {
  CompleteAcpRuntime,
  CompleteAcpRuntimeTurn,
  CompleteAcpxRuntime,
} from './runtime-proxy.js';
import {
  type AcpLoadedSessionRecord,
  type AcpxGeneration,
  acpxGenerationKey,
  type AcpxLaunchLeaseContext,
  acpxOperationScope,
  captureGenerationRecord,
  createResetAwareSessionStore,
  extractGeneratedWrapperPath,
  type GenerationHandle,
  readOpenClawLeaseIdFromRecord,
  readRecordAgentCommand,
  readRecordCwd,
  readRecordResetOnNextEnsure,
  readSessionRecordName,
  type ResetAwareSessionStore,
} from './runtime-session-store.js';
import {
  assertAcpxSessionOwnerLocator,
  resolveAcpxSessionResource,
  toAcpxResourceInput,
} from './session-owner.js';

type BaseAcpxRuntimeTestOptions = ConstructorParameters<typeof BaseAcpxRuntime>[1];
type OpenClawAcpxRuntimeOptions = AcpRuntimeOptions & {
  getProbeAgent?: () => string | undefined;
  openclawLegacyBareSessionKeys?: ReadonlySet<string>;
  openclawWrapperRoot?: string;
  openclawGatewayInstanceId?: string;
  openclawProcessLeaseStore?: AcpxProcessLeaseStore;
  pluginToolsMcpBridgeEnabled?: boolean;
  openclawToolsMcpBridgeEnabled?: boolean;
};
type OpenClawRuntimeTurnInput = Parameters<NonNullable<AcpRuntime['startTurn']>>[0] &
  Pick<Parameters<BaseAcpxRuntime['startTurn']>[0], 'onPermissionRequest' | 'assertActive'>;
type BridgeSession = { sessionKey: string; agentId?: string; native?: boolean };
type OpenClawRuntimeEnsureInput = Parameters<AcpRuntime['ensureSession']>[0] & {
  agentCommand?: string[];
  bridgeSession?: BridgeSession | null;
};
type OpenClawRuntimeHandle = Awaited<ReturnType<AcpRuntime['ensureSession']>> & {
  bridgeSession?: BridgeSession | null;
};
type AcpxMcpServers = Extract<NonNullable<AcpRuntimeOptions['mcpServers']>, unknown[]>;
type AcpxMcpServer = AcpxMcpServers[number];

const ACPX_PLUGIN_TOOLS_MCP_SERVER_NAME = 'openclaw-plugin-tools';
const ACPX_OPENCLAW_TOOLS_MCP_SERVER_NAME = 'openclaw-tools';
const OPENCLAW_TOOLS_MCP_AGENT_SESSION_KEY_ENV = 'OPENCLAW_TOOLS_MCP_AGENT_SESSION_KEY';
type AcpxHandleOperationSnapshot = Readonly<{
  generation: AcpxGeneration;
  record: AcpLoadedSessionRecord;
  command: AcpxAgentCommand | undefined;
}>;

const CODEX_WRAPPER_STDERR_LOG_PREFIX = 'codex-acp-wrapper.stderr';
const CODEX_WRAPPER_ERROR_TAIL_MAX_CHARS = 6_000;

function safeDiagnosticFilePart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'unknown';
}

function codexWrapperStderrLogFileName(leaseId: string): string {
  return `${CODEX_WRAPPER_STDERR_LOG_PREFIX}.${safeDiagnosticFilePart(leaseId)}.log`;
}

function compactDiagnosticText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function isGenericInternalAcpErrorMessage(message: string): boolean {
  return message.trim() === 'Internal error';
}

function isGenericInternalAcpError(error: unknown): error is Error {
  return error instanceof Error && isGenericInternalAcpErrorMessage(error.message);
}

async function readCodexWrapperStderrTail(params: {
  wrapperRoot: string | undefined;
  leaseId: string | undefined;
}): Promise<string> {
  if (!params.wrapperRoot || !params.leaseId) {
    return '';
  }
  try {
    const text = await fs.readFile(
      path.join(params.wrapperRoot, codexWrapperStderrLogFileName(params.leaseId)),
      'utf8',
    );
    return compactDiagnosticText(
      redactSensitiveText(sliceUtf16Safe(text, -CODEX_WRAPPER_ERROR_TAIL_MAX_CHARS)),
    );
  } catch {
    return '';
  }
}

const CODEX_ACP_AGENT_ID = 'codex';
const CODEX_ACP_OPENCLAW_PREFIX = 'openai/';
// Documented OpenClaw provider prefixes the Claude Agent SDK does not understand.
// Strip only these; a generic first-slash split would corrupt native Bedrock
// inference-profile ids and ARNs the SDK accepts as-is.
const CLAUDE_ACP_OPENCLAW_PREFIX = /^(?:anthropic|amazon-bedrock)\//i;
const CODEX_ACP_THINKING_ALIASES = new Map<string, string | undefined>([
  ['off', undefined],
  ['minimal', 'low'],
  ['low', 'low'],
  ['medium', 'medium'],
  ['high', 'high'],
  ['x-high', 'xhigh'],
  ['x_high', 'xhigh'],
  ['extra-high', 'xhigh'],
  ['extra_high', 'xhigh'],
  ['extra high', 'xhigh'],
  ['xhigh', 'xhigh'],
]);

type CodexAcpModelOverride = {
  model?: string;
  reasoningEffort?: string;
};

type CodexAcpModelClassification =
  | { kind: 'override'; override: CodexAcpModelOverride }
  | { kind: 'unsupported'; thinkingOverride?: CodexAcpModelOverride };

function readAgentFromSessionKey(sessionKey: string | undefined): string | undefined {
  const normalized = sessionKey?.trim();
  if (!normalized) {
    return undefined;
  }
  const match = /^agent:(?<agent>[^:]+):/i.exec(normalized);
  return normalizeAgentName(match?.groups?.agent);
}

function readAgentFromHandle(handle: OpenClawRuntimeHandle): string | undefined {
  const decoded = decodeAcpxRuntimeHandleState(handle.runtimeSessionName);
  return normalizeAgentName(decoded?.agent) ?? readAgentFromSessionKey(handle.sessionKey);
}

function failUnsupportedCodexAcpModel(rawModel: string): never {
  throw new AcpRuntimeError(
    'ACP_INVALID_RUNTIME_OPTION',
    `Codex ACP model "${rawModel}" is not supported. Use openai/<model> or <model>/<reasoning-effort>.`,
  );
}

const WIRE_TIMEOUT_CONFIG_KEYS = new Set(['timeout', 'timeout_seconds']);

// The handle codec coerces unknown modes to persistent; reject them before encoding.
function assertSupportedRuntimeSessionMode(
  mode: unknown,
): asserts mode is 'persistent' | 'oneshot' {
  if (mode === 'persistent' || mode === 'oneshot') {
    return;
  }
  throw new AcpRuntimeError(
    'ACP_INVALID_RUNTIME_OPTION',
    `Unsupported ACP runtime session mode ${JSON.stringify(mode)}. Expected one of: persistent, oneshot.`,
  );
}

function failUnsupportedCodexAcpThinking(rawThinking: string): never {
  throw new AcpRuntimeError(
    'ACP_INVALID_RUNTIME_OPTION',
    `Codex ACP thinking level "${rawThinking}" is not supported. Use off, minimal, low, medium, high, or xhigh.`,
  );
}

function normalizeCodexAcpReasoningEffort(rawThinking: string | undefined): string | undefined {
  const normalized = rawThinking?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (!CODEX_ACP_THINKING_ALIASES.has(normalized)) {
    failUnsupportedCodexAcpThinking(rawThinking ?? '');
  }
  return CODEX_ACP_THINKING_ALIASES.get(normalized);
}

function isCodexAcpReasoningEffortAlias(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return Boolean(normalized && CODEX_ACP_THINKING_ALIASES.has(normalized));
}

function classifyCodexAcpModelRequest(
  rawModel: string | undefined,
  rawThinking?: string,
): CodexAcpModelClassification {
  const raw = rawModel?.trim();
  const thinkingReasoningEffort = normalizeCodexAcpReasoningEffort(rawThinking);
  const thinkingOnlyOverride = thinkingReasoningEffort
    ? { reasoningEffort: thinkingReasoningEffort }
    : undefined;
  if (!raw) {
    return { kind: 'override', override: thinkingOnlyOverride ?? {} };
  }

  let value = raw;
  let hadOpenAiQualifier = false;
  if (value.toLowerCase().startsWith(CODEX_ACP_OPENCLAW_PREFIX)) {
    value = value.slice(CODEX_ACP_OPENCLAW_PREFIX.length);
    hadOpenAiQualifier = true;
  }

  let model = value.trim();
  let modelReasoningEffort: string | undefined;
  const slashIndex = value.lastIndexOf('/');
  if (slashIndex >= 0 && isCodexAcpReasoningEffortAlias(value.slice(slashIndex + 1))) {
    modelReasoningEffort = normalizeCodexAcpReasoningEffort(value.slice(slashIndex + 1));
    model = value.slice(0, slashIndex).trim();
  }

  if (hadOpenAiQualifier && (!model || model.includes('/'))) {
    failUnsupportedCodexAcpModel(raw);
  }
  if (!model || model.includes('/')) {
    return thinkingOnlyOverride
      ? { kind: 'unsupported', thinkingOverride: thinkingOnlyOverride }
      : { kind: 'unsupported' };
  }

  // Explicit `off` omits the override even when the model carries an effort suffix.
  const reasoningEffort = rawThinking?.trim() ? thinkingReasoningEffort : modelReasoningEffort;
  return {
    kind: 'override',
    override: {
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    },
  };
}

function withCodexSessionModel<T extends { model?: string }>(
  input: T,
  override: CodexAcpModelOverride | undefined,
): T {
  const next = { ...input };
  if (override?.model) {
    next.model = override.model;
  } else {
    delete next.model;
  }
  return next;
}

function normalizeClaudeAcpModelOverride(rawModel: string | undefined): string | undefined {
  const raw = rawModel?.trim();
  if (!raw) {
    return undefined;
  }
  const prefix = raw.match(CLAUDE_ACP_OPENCLAW_PREFIX);
  if (!prefix) {
    return raw;
  }
  return raw.slice(prefix[0].length).trim() || undefined;
}

function appendCodexAcpConfigOverrides(
  command: AcpxAgentCommand,
  override: CodexAcpModelOverride,
): AcpxAgentCommand {
  const config = {
    ...(override.model ? { model: override.model } : {}),
    ...(override.reasoningEffort ? { model_reasoning_effort: override.reasoningEffort } : {}),
  };
  if (Object.keys(config).length === 0) {
    return command;
  }
  return [...splitCommandParts(command), OPENCLAW_CODEX_CONFIG_ARG, JSON.stringify(config)];
}

function withManagedToolsMcpSessionEnv(params: {
  pluginToolsEnabled: boolean;
  openclawToolsEnabled: boolean;
  mcpServers: AcpxMcpServers;
  sessionKey: string;
  agentId?: string;
}): AcpxMcpServers {
  const sessionKey = params.sessionKey.trim();
  if (
    (!params.pluginToolsEnabled && !params.openclawToolsEnabled) ||
    !sessionKey ||
    !params.mcpServers?.length
  ) {
    return params.mcpServers;
  }
  let changed = false;
  const nextServers = params.mcpServers.map((server): AcpxMcpServer => {
    const isManagedPluginTools =
      params.pluginToolsEnabled && server.name === ACPX_PLUGIN_TOOLS_MCP_SERVER_NAME;
    const isManagedOpenClawTools =
      params.openclawToolsEnabled && server.name === ACPX_OPENCLAW_TOOLS_MCP_SERVER_NAME;
    if ((!isManagedPluginTools && !isManagedOpenClawTools) || !('command' in server)) {
      return server;
    }
    changed = true;
    const env = [
      ...server.env.filter(entry => entry.name !== OPENCLAW_TOOLS_MCP_AGENT_SESSION_KEY_ENV),
      {
        name: OPENCLAW_TOOLS_MCP_AGENT_SESSION_KEY_ENV,
        value: sessionKey,
      },
    ];
    return {
      ...server,
      env,
      args: params.agentId ? [...server.args, '--openclaw-agent-id', params.agentId] : server.args,
    };
  });
  return changed ? nextServers : params.mcpServers;
}

function resolveBridgeSession(
  handle: BridgeSession & { bridgeSession?: BridgeSession | null },
): BridgeSession | null {
  return handle.bridgeSession === undefined ? handle : handle.bridgeSession;
}

/** OpenClaw-managed ACP runtime implementation backed by the upstream acpx runtime. */
export class AcpxRuntime implements CompleteAcpxRuntime {
  readonly ownerAwareSessions = 1 as const;
  private readonly legacyBareSessionKeys: Set<string>;
  private readonly sessionStore: ResetAwareSessionStore;
  private readonly agentRegistry: AcpAgentRegistry;
  private readonly scopedAgentRegistry: AcpAgentRegistry;
  private readonly launchCommandScope = new AsyncLocalStorage<{
    agent: string;
    command: AcpxAgentCommand | undefined;
  }>();
  private readonly delegate: BaseAcpxRuntime;
  private readonly generationRegistry: AcpxGenerationRegistry;
  private readonly sessionScope = new AsyncLocalStorage<BridgeSession | null>();
  private readonly probe: AcpxRuntimeProbe;
  private readonly pluginToolsMcpBridgeEnabled: boolean;
  private readonly openclawToolsMcpBridgeEnabled: boolean;
  private readonly managedToolsMcpBridgeEnabled: boolean;
  private readonly wrapperRoot: string | undefined;
  private readonly gatewayInstanceId: string | undefined;
  private readonly processLeaseStore: AcpxProcessLeaseStore | undefined;
  private readonly launchLeaseScope = new AsyncLocalStorage<AcpxLaunchLeaseContext | undefined>();
  private readonly cwd: string;
  private readonly harnessRuntimeFactory: (
    input: Parameters<NonNullable<CompleteAcpxRuntime['createHarnessRuntime']>>[0],
  ) => Promise<CompleteAcpxRuntime>;

  constructor(options: OpenClawAcpxRuntimeOptions, testOptions?: Record<string, unknown>) {
    this.harnessRuntimeFactory = async input => {
      this.generationRegistry.assertRunning();
      const pluginRoot = resolveAcpxPluginRoot();
      const managed = splitCommandParts(options.agentRegistry.resolve(input.target));
      const nativeTarget = isNativeAcpTarget(input.target);
      const wrapperName =
        input.target === 'claude' ? 'claude-agent-acp-wrapper.mjs' : 'codex-acp-wrapper.mjs';
      const wrapper = managed.find(part => path.basename(part) === wrapperName);
      if (
        !this.wrapperRoot ||
        (!nativeTarget && (
          !wrapper || path.dirname(path.resolve(wrapper)) !== path.resolve(this.wrapperRoot) ||
          !(await fs.readFile(wrapper, 'utf8')).includes(`agent-runtime-${input.target}-policy-v1`)
        ))
      )
        throw new Error('The ACP harness requires its current managed policy wrapper.');
      let command = managed;
      let cwd = input.cwd ?? options.cwd;
      let agentProcessEnv: Record<string, string> = {
        ...options.agentProcessEnv,
        AGENT_RUNTIME_MCP_SERVER: JSON.stringify(input.mcpServer),
      };
      let retireCatalogHome: (() => Promise<void>) | undefined;
      let nativePolicy: ManagedHarnessPolicy;
      if (input.target === 'claude') {
        const adapterRoot = path.join(
          pluginRoot,
          'node_modules/@agentclientprotocol/claude-agent-acp',
        );
        assertClaudeHarnessAdapter(
          JSON.parse(await fs.readFile(path.join(adapterRoot, 'package.json'), 'utf8')),
        );
        command = [
          process.execPath,
          path.join(pluginRoot, 'scripts/claude-harness-shim.mjs'),
          adapterRoot,
          '--',
          ...managed,
        ];
        agentProcessEnv.AGENT_RUNTIME_CLAUDE_POLICY_VERSION = '1';
        agentProcessEnv.AGENT_RUNTIME_CLAUDE_CATALOG_ONLY = input.scopeKey ? '0' : '1';
        // The managed wrapper verifies this exact CLI version before every
        // ensureSession; catalog publication waits for that actual startup.
        nativePolicy = { target: 'claude', cliVersion: '2.1.259 (Claude Code)',
          adapterVersion: '0.85.1', policyVersion: 1 };
      } else if (input.target === 'codex') {
        const { prepareCodexHarnessLaunch } = await import('./harness/codex-launch.js');
        const launch = await prepareCodexHarnessLaunch({
          pluginRoot,
          wrapperRoot: this.wrapperRoot,
          cwd: input.cwd ?? options.cwd,
          scopeKey: input.scopeKey ?? `catalog:${randomUUID()}`,
          modelId: input.modelId,
          agentProcessEnv,
        });
        agentProcessEnv = { ...launch.env, AGENT_RUNTIME_CODEX_MODEL_ID: launch.modelId };
        nativePolicy = { target: 'codex', cliVersion: launch.cliVersion,
          adapterVersion: '2.1.1', policyVersion: 1 };
        if (!input.scopeKey || input.scopeKey.startsWith('catalog:')) {
          const root = path.resolve(this.wrapperRoot, 'agent-runtimes/codex');
          const home = path.resolve(launch.home);
          if (
            !home.startsWith(`${root}${path.sep}`) ||
            !/^[a-f0-9]{32}$/u.test(path.basename(home))
          )
            throw new Error('The catalog runtime home escaped its owning scope.');
          retireCatalogHome = async () => {
            await fs.rm(home, { recursive: true, force: true });
            await fs.rm(`${home}.auth-source.json`, { force: true });
            await fs.rm(launch.env.CODEX_PATH, { force: true });
          };
        }
      } else {
        const { prepareNativeAcpHarnessLaunch } = await import('./harness/native-acp-launch.js');
        // The legacy OpenCode readiness wrapper already resolved its installed
        // executable. Managed sessions apply the private native launch policy instead.
        const nativeCommand = input.target === 'opencode' && managed.length === 3 &&
          managed[0] === process.execPath && managed[1] === path.join(this.wrapperRoot, OPENCODE_ACP_WRAPPER_NAME)
          ? [managed[2], 'acp'] : managed;
        const launch = await prepareNativeAcpHarnessLaunch({
          target: input.target, command: nativeCommand, pluginRoot,
          wrapperRoot: this.wrapperRoot, projectDir: cwd, scopeKey: input.scopeKey,
          modelId: input.modelId, agentProcessEnv,
        });
        command = launch.command;
        cwd = launch.cwd;
        agentProcessEnv = launch.env;
        nativePolicy = launch.policy;
        retireCatalogHome = launch.retire;
      }
      let isolated: AcpxRuntime;
      try {
        this.generationRegistry.assertRunning();
        isolated = new AcpxRuntime(
          {
            ...options,
            cwd,
            agentRegistry: {
              resolve: target => {
                if (target !== input.target)
                  throw new Error('The run transport cannot switch ACP targets.');
                return command;
              },
              list: () => [input.target],
            },
            agentProcessEnv,
            mcpServers: [structuredClone(input.mcpServer)],
            pluginToolsMcpBridgeEnabled: false,
            openclawToolsMcpBridgeEnabled: false,
            permissionMode: 'deny-all',
            nonInteractivePermissions: 'deny',
            fs: false,
            terminal: false,
            ...(nativeTarget ? { elicitationModes: [] } : {}),
          },
          testOptions,
        );
      } catch (error) {
        await retireCatalogHome?.();
        throw error;
      }
      if (retireCatalogHome) {
        const shutdown = isolated.shutdown.bind(isolated);
        const retire = retireCatalogHome;
        let retiring: Promise<void> | undefined;
        isolated.shutdown = async () => {
          await shutdown();
          await (retiring ??= retire());
        };
      }
      Object.defineProperty(isolated, 'managedHarnessPolicy', { value: Object.freeze(nativePolicy),
        enumerable: true, configurable: false, writable: false });
      if (nativeTarget) Object.defineProperty(isolated, 'managedHarnessCwd', { value: cwd });
      return isolated;
    };
    this.legacyBareSessionKeys = new Set(options.openclawLegacyBareSessionKeys);
    this.wrapperRoot = options.openclawWrapperRoot;
    this.gatewayInstanceId = options.openclawGatewayInstanceId;
    this.processLeaseStore = options.openclawProcessLeaseStore;
    this.pluginToolsMcpBridgeEnabled = options.pluginToolsMcpBridgeEnabled === true;
    this.openclawToolsMcpBridgeEnabled = options.openclawToolsMcpBridgeEnabled === true;
    this.managedToolsMcpBridgeEnabled =
      this.pluginToolsMcpBridgeEnabled || this.openclawToolsMcpBridgeEnabled;
    this.cwd = options.cwd;
    this.sessionStore = createResetAwareSessionStore(options.sessionStore, {
      gatewayInstanceId: this.gatewayInstanceId,
      leaseStore: this.processLeaseStore,
      launchScope: this.launchLeaseScope,
      wrapperRoot: this.wrapperRoot,
    });
    this.agentRegistry = options.agentRegistry;
    this.scopedAgentRegistry = {
      resolve: agentName => {
        const launch = this.launchCommandScope.getStore();
        return launch && launch.agent === normalizeAgentName(agentName) && launch.command
          ? launch.command
          : this.agentRegistry.resolve(agentName);
      },
      list: () => this.agentRegistry.list(),
    };
    const createBase = (overrides: Partial<Pick<AcpRuntimeOptions, 'cwd' | 'probeAgent'>> = {}) =>
      new BaseAcpxRuntime(
        {
          ...options,
          ...overrides,
          sessionStore: this.sessionStore,
          agentRegistry: this.scopedAgentRegistry,
          sessionPermissions: context => {
            const permissions = options.sessionPermissions?.(context);
            const session = this.sessionScope.getStore();
            return {
              ...permissions,
              // Admitted host-native harnesses own their tools. A live turn
              // approves ACP requests without a second TTY-only filesystem gate.
              ...(session?.native ? { permissionMode: 'approve-all' as const } : {}),
              ...(session === null || session?.native
                ? { onPermissionRequest: async () => ({ outcome: 'cancel' as const }) }
                : {}),
            };
          },
          mcpServers: context => {
            const servers =
              typeof options.mcpServers === 'function'
                ? options.mcpServers(context)
                : (options.mcpServers ?? []);
            if (isOpenClawBridgeCommand(context.agentArgv ?? context.agentCommand)) {
              return [];
            }
            const target = this.sessionScope.getStore();
            if (target === null) {
              return [];
            }
            if (!this.managedToolsMcpBridgeEnabled) {
              return servers;
            }
            if (!target) {
              throw new AcpRuntimeError(
                'ACP_SESSION_INIT_FAILED',
                'ACP tool bridge has no session owner',
              );
            }
            return withManagedToolsMcpSessionEnv({
              pluginToolsEnabled: this.pluginToolsMcpBridgeEnabled,
              openclawToolsEnabled: this.openclawToolsMcpBridgeEnabled,
              mcpServers: servers,
              ...target,
            });
          },
          processLifecycle: {
            onBeforeSpawn: async launch => {
              await options.processLifecycle?.onBeforeSpawn?.(launch);
              await this.recordProcessLaunch(launch);
            },
            onSpawned: async process => {
              await this.recordProcessLaunch(process);
              await options.processLifecycle?.onSpawned?.(process);
            },
            onSpawnFailed: options.processLifecycle?.onSpawnFailed,
            onExit: options.processLifecycle?.onExit,
          },
        },
        testOptions as BaseAcpxRuntimeTestOptions,
      );
    this.delegate = createBase();
    this.generationRegistry = new AcpxGenerationRegistry(
      this.sessionStore,
      this.delegate,
      createBase,
    );
    this.probe = new AcpxRuntimeProbe({
      getAgent: () =>
        normalizeAgentName(options.getProbeAgent?.() ?? options.probeAgent) ?? 'codex',
      // The service creates its wrapper directory; the default workspace may not exist.
      createRuntime: probeAgent => createBase({ probeAgent, cwd: this.wrapperRoot ?? this.cwd }),
      assertRunning: () => this.generationRegistry.assertRunning(),
      runWithLease: (agent, run) =>
        this.runWithLaunchLease({
          agent,
          sessionKey: ACPX_PROBE_LEASE_SESSION_KEY,
          command: resolveAgentCommand({ agentName: agent, agentRegistry: this.agentRegistry }),
          finalizeCompletedProbe: true,
          run,
        }),
    });
  }

  /** A new transport reloads the same persisted native session with a new run MCP grant. */
  createHarnessRuntime(input: {
    target: ManagedAcpTarget;
    mcpServer: HarnessMcpServer;
    modelId?: string;
    cwd?: string;
    scopeKey?: string;
  }): Promise<CompleteAcpxRuntime> {
    return this.harnessRuntimeFactory(input);
  }

  private async runInGeneration<T>(
    target: BridgeSession & { acpxRecordId?: string; bridgeSession?: BridgeSession | null },
    scope: { generation: AcpxGeneration; closeRecord?: AcpLoadedSessionRecord; recordId?: string },
    run: () => Promise<T>,
  ): Promise<T> {
    const release = this.generationRegistry.retainGenerationOperation(
      scope.generation,
      scope.recordId ?? target.acpxRecordId ?? scope.generation.resource,
    );
    try {
      return await this.sessionScope.run(resolveBridgeSession(target), () =>
        acpxOperationScope.run(scope, run),
      );
    } finally {
      release();
    }
  }

  private generationForHandle(handle: OpenClawRuntimeHandle): AcpxGeneration {
    const resource = assertAcpxSessionOwnerLocator(
      { ...handle, persistedHandle: handle },
      this.legacyBareSessionKeys,
    );
    const capturedGeneration = (handle as GenerationHandle)[acpxGenerationKey];
    return this.generationRegistry.fromCaptured(resource, capturedGeneration);
  }

  private async loadOperationSnapshotForHandle(
    handle: OpenClawRuntimeHandle,
    generation: AcpxGeneration,
    allowRetired = false,
  ): Promise<AcpxHandleOperationSnapshot> {
    const resource = generation.resource;
    if (!allowRetired) {
      this.generationRegistry.assertCurrentGeneration(generation);
    }
    const ownedRecord = generation.records.get(handle.acpxRecordId ?? resource);
    if (
      ownedRecord &&
      ((handle.acpxRecordId && ownedRecord.acpxRecordId !== handle.acpxRecordId) ||
        (handle.backendSessionId &&
          ownedRecord.acpSessionId &&
          ownedRecord.acpSessionId !== handle.backendSessionId))
    ) {
      throw new AcpRuntimeError(
        'ACP_TURN_FAILED',
        'ACP handle no longer owns this runtime generation.',
      );
    }
    let record = allowRetired
      ? generation.retired
        ? ownedRecord
        : await this.sessionStore.loadForClose(handle.acpxRecordId ?? resource)
      : await acpxOperationScope.run({ generation }, () =>
          this.sessionStore.load(handle.acpxRecordId ?? resource),
        );
    // A reset can retire this generation while the snapshot read is pending.
    // Prefer its captured record over any replacement now visible in storage.
    if (allowRetired && generation.retired && ownedRecord) {
      record = ownedRecord;
    }
    if (allowRetired && record) {
      captureGenerationRecord(generation, record);
    }
    if (!allowRetired) {
      this.generationRegistry.assertCurrentGeneration(generation);
    }
    if (
      record &&
      ((handle.acpxRecordId && handle.acpxRecordId !== record.acpxRecordId) ||
        (handle.backendSessionId &&
          record.acpSessionId &&
          handle.backendSessionId !== record.acpSessionId))
    ) {
      throw new AcpRuntimeError(
        'ACP_TURN_FAILED',
        'ACP handle no longer owns this runtime record.',
      );
    }
    const command =
      readRecordAgentCommand(record) ??
      resolveAgentCommand({
        agentName: readAgentFromHandle(handle),
        agentRegistry: this.agentRegistry,
      });
    const identity = readAcpxProcessLeaseIdentity(command);
    if (identity && this.processLeaseStore && this.gatewayInstanceId && this.wrapperRoot) {
      const lease = await this.processLeaseStore.load(identity.leaseId);
      if (identity.gatewayInstanceId !== this.gatewayInstanceId) {
        throw new AcpRuntimeError(
          'ACP_TURN_FAILED',
          `ACPX process lease ${identity.leaseId} belongs to another gateway`,
        );
      }
      if (
        lease &&
        (lease.gatewayInstanceId !== identity.gatewayInstanceId ||
          lease.sessionKey !== resolveAcpxSessionResource(handle) ||
          lease.wrapperRoot !== this.wrapperRoot)
      ) {
        throw new AcpRuntimeError(
          'ACP_TURN_FAILED',
          `ACPX process lease ${identity.leaseId} belongs to another session`,
        );
      }
    }
    if (!allowRetired) {
      this.generationRegistry.assertCurrentGeneration(generation);
    }
    return { record, command, generation };
  }

  private async runWithOperationSnapshot<T>(
    handle: OpenClawRuntimeHandle,
    run: (snapshot: AcpxHandleOperationSnapshot) => Promise<T>,
  ): Promise<T> {
    const generation = this.generationForHandle(handle);
    // Hold the owner before lookup can yield; the verified record gets its own
    // reservation without leaving a gap between snapshot and operation custody.
    return await this.runInGeneration(handle, { generation }, async () => {
      const snapshot = await this.loadOperationSnapshotForHandle(handle, generation);
      this.generationRegistry.assertCurrentGeneration(generation);
      return await this.runInGeneration(
        handle,
        { generation, recordId: snapshot.record?.acpxRecordId },
        () => run(snapshot),
      );
    });
  }

  private resolveDelegateForOperationSnapshot(
    handle: OpenClawRuntimeHandle,
    snapshot: AcpxHandleOperationSnapshot,
  ): BaseAcpxRuntime {
    return this.generationRegistry.resolveDelegate(
      snapshot.generation,
      snapshot.generation.nativeTools ?? resolveBridgeSession(handle)?.native === true,
    );
  }

  private async readReusableSession(
    input: OpenClawRuntimeEnsureInput,
    command: AcpxAgentCommand | undefined,
  ): Promise<{ reusableCommand?: AcpxAgentCommand; resumeSessionId?: string } | undefined> {
    const { persistedHandle, sessionKey, resumeSessionId } = input;
    const oneShot = input.mode === 'oneshot';
    const decoded =
      persistedHandle && decodeAcpxRuntimeHandleState(persistedHandle.runtimeSessionName);
    if (
      !command ||
      (oneShot &&
        (resumeSessionId ||
          persistedHandle?.backend !== 'acpx' ||
          !persistedHandle.acpxRecordId ||
          decoded?.mode !== 'oneshot' ||
          decoded.name !== sessionKey ||
          decoded.acpxRecordId !== persistedHandle.acpxRecordId ||
          decoded.agent !== normalizeAgentName(input.agent)))
    ) {
      return undefined;
    }
    const recordId = oneShot ? persistedHandle?.acpxRecordId : sessionKey;
    if (!recordId) {
      return undefined;
    }
    const record = await this.sessionStore.load(recordId);
    if (!record || readRecordResetOnNextEnsure(record)) {
      return undefined;
    }
    if (
      oneShot &&
      (record.acpxRecordId !== recordId ||
        readSessionRecordName(record) !== sessionKey ||
        record.acpSessionId !== (persistedHandle?.backendSessionId ?? decoded?.backendSessionId) ||
        (!record.agentCapabilities?.loadSession &&
          !record.agentCapabilities?.sessionCapabilities?.resume) ||
        record.lastPromptAt !== undefined ||
        record.messages.some(message => typeof message !== 'string' && 'User' in message))
    ) {
      return undefined;
    }
    const recordCwd = readRecordCwd(record);
    const recordCommand = readRecordAgentCommand(record);
    if (
      !recordCwd ||
      !recordCommand ||
      path.resolve(recordCwd) !== path.resolve(input.cwd?.trim() || this.cwd) ||
      (!oneShot && resumeSessionId && record.acpSessionId !== resumeSessionId)
    ) {
      return undefined;
    }
    const lease = readAcpxProcessLeaseIdentity(recordCommand);
    const ownLease = !lease || lease.gatewayInstanceId === this.gatewayInstanceId;
    if (!oneShot && !ownLease) {
      return undefined;
    }
    const expectedCommand = lease
      ? withAcpxLeaseArgs({
          command,
          leaseId: lease.leaseId,
          gatewayInstanceId: lease.gatewayInstanceId,
        })
      : command;
    if (!isDeepStrictEqual(splitCommandParts(recordCommand), splitCommandParts(expectedCommand))) {
      return undefined;
    }
    // Restore the conversation, not a previous Gateway's process lease.
    return {
      reusableCommand: ownLease ? recordCommand : undefined,
      resumeSessionId: oneShot ? record.acpSessionId : undefined,
    };
  }

  private async runWithLaunchLease<T>(params: {
    agent: string;
    sessionKey: string;
    command: AcpxAgentCommand | undefined;
    reusableCommand?: AcpxAgentCommand;
    finalizeCompletedProbe?: boolean;
    run: () => Promise<T>;
  }): Promise<T> {
    if (
      !params.command ||
      !this.wrapperRoot ||
      !this.gatewayInstanceId ||
      !this.processLeaseStore ||
      !isOpenClawLeaseAwareAcpxProcessCommand({
        command: params.command,
        wrapperRoot: this.wrapperRoot,
      })
    ) {
      return await this.launchCommandScope.run(
        {
          agent: normalizeAgentName(params.agent) ?? params.agent,
          command: params.reusableCommand ?? params.command,
        },
        params.run,
      );
    }
    const reusableIdentity = readAcpxProcessLeaseIdentity(params.reusableCommand);
    const canReuseLeaseIdentity = reusableIdentity?.gatewayInstanceId === this.gatewayInstanceId;
    // Repeated probes share one uncertainty row per Gateway and wrapper. Unique probe rows could
    // otherwise evict live session ownership from the bounded lease namespace.
    const leaseId = canReuseLeaseIdentity
      ? reusableIdentity.leaseId
      : params.finalizeCompletedProbe
        ? `probe-${hashAcpxProcessCommand(
            `${this.gatewayInstanceId}\0${extractGeneratedWrapperPath(params.command)}`,
          )}`
        : randomUUID();
    const leasedCommand = withAcpxLeaseArgs({
      command: params.command,
      leaseId,
      gatewayInstanceId: this.gatewayInstanceId,
    });
    const launch: AcpxLaunchLeaseContext = {
      leaseId,
      gatewayInstanceId: this.gatewayInstanceId,
      sessionKey: params.sessionKey,
      wrapperRoot: this.wrapperRoot,
      resolvedCommand: params.reusableCommand ?? leasedCommand,
      leasedCommand,
    };
    const result = await this.launchLeaseScope.run(launch, () =>
      this.launchCommandScope.run(
        {
          agent: normalizeAgentName(params.agent) ?? params.agent,
          command: launch.resolvedCommand,
        },
        params.run,
      ),
    );
    if (params.finalizeCompletedProbe) {
      await cleanupOpenClawOwnedAcpxPendingLease({
        leaseId,
        gatewayInstanceId: launch.gatewayInstanceId,
        wrapperRoot: launch.wrapperRoot,
        wrapperPath: extractGeneratedWrapperPath(leasedCommand),
      });
    }
    return result;
  }

  private async recordProcessLaunch(process: AcpProcessLaunch | AcpProcessStarted): Promise<void> {
    const command = [process.command, ...process.args];
    const identity = readAcpxProcessLeaseIdentity(command);
    if (!identity || !this.processLeaseStore || !this.wrapperRoot) {
      return;
    }
    const sessionKey =
      process.scope.kind === 'runtime-session'
        ? process.scope.sessionKey
        : ACPX_PROBE_LEASE_SESSION_KEY;
    const existing = await this.processLeaseStore.load(identity.leaseId);
    if (
      identity.gatewayInstanceId !== this.gatewayInstanceId ||
      (existing &&
        (existing.gatewayInstanceId !== identity.gatewayInstanceId ||
          existing.sessionKey !== sessionKey ||
          existing.wrapperRoot !== this.wrapperRoot))
    ) {
      throw new AcpRuntimeError(
        'ACP_SESSION_INIT_FAILED',
        'ACP process lease belongs to another owner',
      );
    }
    if (!isOpenClawLeaseAwareAcpxProcessCommand({ command, wrapperRoot: this.wrapperRoot })) {
      throw new AcpRuntimeError(
        'ACP_SESSION_INIT_FAILED',
        'ACP process lease has no owned wrapper',
      );
    }
    await this.processLeaseStore.save({
      ...identity,
      sessionKey,
      wrapperRoot: this.wrapperRoot,
      wrapperPath: extractGeneratedWrapperPath(command),
      rootPid: 'pid' in process ? process.pid : 0,
      commandHash: hashAcpxProcessCommand(command),
      startedAt: 'startedAt' in process ? Date.parse(process.startedAt) : Date.now(),
      state: 'open',
    });
  }

  private async withCodexWrapperDiagnostics<T>(params: {
    command: AcpxAgentCommand | undefined;
    fallbackCode: AcpRuntimeErrorCode;
    leaseId?: string;
    run: () => Promise<T>;
  }): Promise<T> {
    try {
      return await params.run();
    } catch (error) {
      if (!isCodexAcpCommand(params.command) || !isGenericInternalAcpError(error)) {
        throw error;
      }
      const stderrTail = await readCodexWrapperStderrTail({
        wrapperRoot: this.wrapperRoot,
        leaseId: Object.hasOwn(params, 'leaseId')
          ? params.leaseId
          : this.launchLeaseScope.getStore()?.leaseId,
      });
      if (!stderrTail) {
        throw error;
      }
      throw new AcpRuntimeError(params.fallbackCode, `Internal error: ${stderrTail}`, {
        cause: error,
      });
    }
  }

  async findSession(
    input: Parameters<CompleteAcpRuntime['findSession']>[0],
  ): Promise<OpenClawRuntimeHandle | undefined> {
    const resource = assertAcpxSessionOwnerLocator(input, this.legacyBareSessionKeys);
    const generation = this.generationRegistry.currentGeneration(resource);
    return this.runInGeneration(input, { generation }, async () => {
      const handle = await (generation.delegate ?? this.delegate).findSession({
        sessionKey: resource,
        agent: input.agent,
      });
      this.generationRegistry.assertCurrentGeneration(generation);
      // Returned handles keep their reset fence, including closed persisted history.
      generation.admitted ||= Boolean(handle);
      return handle
        ? {
            ...handle,
            sessionKey: input.sessionKey,
            agentId: input.agentId,
            [acpxGenerationKey]: generation,
          }
        : undefined;
    });
  }

  async shutdown(): Promise<void> {
    const results = await Promise.allSettled([
      this.generationRegistry.shutdown(),
      this.probe.shutdown(),
    ]);
    const errors = results.flatMap(result => (result.status === 'rejected' ? [result.reason] : []));
    if (errors.length) {
      throw new AggregateError(errors, 'ACP runtime shutdown failed.');
    }
  }

  isHealthy(): boolean {
    return this.probe.isHealthy();
  }

  async doctor(): Promise<AcpRuntimeDoctorReport> {
    return await this.probe.doctor();
  }

  /** Probe a catalog agent without changing task admission or the backend health policy. */
  async doctorAgent(agentName: string): Promise<AcpRuntimeDoctorReport> {
    const normalizedAgentName = normalizeAgentName(agentName);
    if (!normalizedAgentName) {
      return { ok: false, code: 'ACP_AGENT_INVALID', message: 'ACP agent id is required.' };
    }
    const report = await this.probe.doctorAgent(normalizedAgentName);
    const sanitize = (value: string) => redactSensitiveText(value).slice(0, 2_000);
    return {
      ok: report.ok,
      ...(report.code ? { code: report.code } : {}),
      message: sanitize(report.message),
      ...(report.details?.length ? { details: report.details.slice(0, 8).map(sanitize) } : {}),
    };
  }

  async ensureSession(input: OpenClawRuntimeEnsureInput): Promise<OpenClawRuntimeHandle> {
    const resource = assertAcpxSessionOwnerLocator(input, this.legacyBareSessionKeys);
    return await this.generationRegistry.runAdmission(resource, generation =>
      this.runInGeneration(input, { generation }, async () => {
        this.generationRegistry.assertCurrentGeneration(generation);
        const handle = {
          ...(await this.ensureSessionUnlocked(input, generation)),
          [acpxGenerationKey]: generation,
        };
        if (generation.retired && !this.generationRegistry.isStopping) {
          // ACPX can retain a live client before the reset fence observes this
          // result. Keep the exact handle reachable until its cleanup settles.
          await this.close({
            handle,
            reason: 'superseded-initialization',
            discardPersistentState: true,
          });
        }
        this.generationRegistry.assertCurrentGeneration(generation);
        return handle;
      }),
    );
  }

  private async ensureSessionUnlocked(
    logicalInput: OpenClawRuntimeEnsureInput,
    generation: AcpxGeneration,
  ): Promise<OpenClawRuntimeHandle> {
    assertSupportedRuntimeSessionMode(logicalInput.mode);
    const command =
      logicalInput.agentCommand ??
      resolveAgentCommand({
        agentName: logicalInput.agent,
        agentRegistry: this.agentRegistry,
      });
    const delegate = this.generationRegistry.resolveDelegate(
      generation,
      resolveBridgeSession(logicalInput)?.native === true,
    );
    const logicalTarget = {
      sessionKey: logicalInput.sessionKey,
      agentId: logicalInput.agentId,
      bridgeSession: logicalInput.bridgeSession,
    };
    const input = { ...logicalInput, sessionKey: resolveAcpxSessionResource(logicalInput) };
    const isCodexAcp =
      normalizeAgentName(input.agent) === CODEX_ACP_AGENT_ID && isCodexAcpCommand(command);
    const dropInheritedCodexMax =
      isCodexAcp && input.thinking === 'max' && input.thinkingExplicit === false;
    const effectiveInput = dropInheritedCodexMax ? { ...input } : input;
    if (dropInheritedCodexMax) {
      delete effectiveInput.thinking;
    }
    const claudeModelOverride = isClaudeAcpCommand(command)
      ? normalizeClaudeAcpModelOverride(input.model)
      : undefined;
    const codexClassification = isCodexAcp
      ? classifyCodexAcpModelRequest(effectiveInput.model, effectiveInput.thinking)
      : undefined;
    if (codexClassification?.kind === 'unsupported' && input.modelExplicit) {
      failUnsupportedCodexAcpModel(input.model ?? '');
    }
    const classifiedCodexOverride =
      codexClassification?.kind === 'override'
        ? codexClassification.override
        : codexClassification?.thinkingOverride;
    const codexModelOverride =
      classifiedCodexOverride && Object.keys(classifiedCodexOverride).length > 0
        ? classifiedCodexOverride
        : undefined;
    const requestedModel = effectiveInput.model?.trim();
    const appliedModel: OpenClawRuntimeHandle['appliedModel'] =
      isCodexAcp && requestedModel
        ? codexModelOverride?.model
          ? { kind: 'applied', model: requestedModel }
          : { kind: 'dropped' }
        : undefined;
    const ensureInput = isCodexAcp
      ? withCodexSessionModel(effectiveInput, codexModelOverride)
      : claudeModelOverride
        ? { ...effectiveInput, model: claudeModelOverride }
        : effectiveInput;
    const stableLaunchCommand =
      codexModelOverride && command
        ? appendCodexAcpConfigOverrides(command, codexModelOverride)
        : command;
    const restoration = await this.readReusableSession(input, stableLaunchCommand);

    this.generationRegistry.assertCurrentGeneration(generation);
    const restoredInput = restoration?.resumeSessionId
      ? { ...ensureInput, resumeSessionId: restoration.resumeSessionId }
      : ensureInput;
    const handle = await this.runWithLaunchLease({
      agent: restoredInput.agent,
      sessionKey: ensureInput.sessionKey,
      command: stableLaunchCommand,
      reusableCommand: restoration?.reusableCommand,
      run: () => {
        this.generationRegistry.assertCurrentGeneration(generation);
        return this.withCodexWrapperDiagnostics({
          command: stableLaunchCommand,
          fallbackCode: 'ACP_SESSION_INIT_FAILED',
          run: () => {
            this.generationRegistry.assertCurrentGeneration(generation);
            return codexModelOverride
              ? delegate.ensureSession(withAcpxSessionOptions(restoredInput))
              : ensureSessionWithModelRef(request => {
                  this.generationRegistry.assertCurrentGeneration(generation);
                  return delegate.ensureSession(request);
                }, restoredInput);
          },
        });
      },
    });
    return {
      ...handle,
      ...logicalTarget,
      ...(appliedModel ? { appliedModel } : {}),
      ...(dropInheritedCodexMax ? { appliedThinking: { kind: 'dropped' as const } } : {}),
    };
  }

  async *runTurn(input: Parameters<AcpRuntime['runTurn']>[0]): AsyncIterable<AcpRuntimeEvent> {
    const turn = this.startTurn(input);
    // Observe terminal rejection while the consumer is still reading events.
    void turn.result.catch(() => {});
    let completed = false;
    try {
      yield* turn.events;
      const result = await turn.result;
      completed = true;
      yield result.status === 'failed'
        ? { type: 'error', ...result.error }
        : { type: 'done', ...(result.stopReason ? { stopReason: result.stopReason } : {}) };
    } finally {
      if (!completed) {
        // Ending iteration closes only the consumer. The turn result owns lease cleanup.
        await turn.cancel({ reason: 'stream-closed' }).catch(() => {});
        await turn.closeStream({ reason: 'stream-closed' }).catch(() => {});
        await turn.result.catch(() => {});
      }
    }
  }

  startTurn(input: OpenClawRuntimeTurnInput): CompleteAcpRuntimeTurn {
    const withTurnDiagnostics = <T>(
      command: AcpxAgentCommand | undefined,
      leaseId: string | undefined,
      run: () => Promise<T>,
    ) =>
      this.withCodexWrapperDiagnostics({
        command,
        leaseId,
        fallbackCode: 'ACP_TURN_FAILED',
        run,
      });
    const turnPromise = this.runWithOperationSnapshot(input.handle, snapshot => {
      const { command, generation } = snapshot;
      // Diagnostic ownership is captured before reset can replace the physical
      // record at this logical locator. Late failures must never read a successor.
      const leaseId =
        readOpenClawLeaseIdFromRecord(snapshot.record) ??
        readAcpxProcessLeaseIdentity(command)?.leaseId;
      this.generationRegistry.assertCurrentGeneration(generation);
      const delegate = this.resolveDelegateForOperationSnapshot(input.handle, snapshot);
      return this.sessionScope.run(resolveBridgeSession(input.handle), () =>
        acpxOperationScope.run({ generation }, () =>
          withTurnDiagnostics(command, leaseId, async () => {
            const release = this.generationRegistry.retainGenerationOperation(
              generation,
              snapshot.record?.acpxRecordId ?? input.handle.acpxRecordId ?? generation.resource,
            );
            try {
              const turn = delegate.startTurn({
                ...toAcpxResourceInput(input),
                // OpenClaw owns deadlines; ACPX must not complete partial output.
                timeoutMs: 0,
              });
              void turn.result.then(release, release);
              return { command, turn, leaseId };
            } catch (error) {
              release();
              throw error;
            }
          }),
        ),
      );
    });

    return {
      requestId: input.requestId,
      get promptStarted() {
        return turnPromise.then(({ turn }) => turn.promptStarted);
      },
      events: {
        async *[Symbol.asyncIterator](): AsyncIterator<AcpRuntimeEvent> {
          const { command, turn, leaseId } = await turnPromise;
          try {
            yield* turn.events;
          } catch (error) {
            if (!isGenericInternalAcpError(error)) {
              throw error;
            }
            await withTurnDiagnostics(command, leaseId, () => Promise.reject(error));
          }
        },
      },
      result: turnPromise.then(({ command, turn, leaseId }) =>
        withTurnDiagnostics(command, leaseId, async (): Promise<AcpRuntimeTurnResult> => {
          const result = await turn.result;
          if (
            result.status !== 'failed' ||
            !isCodexAcpCommand(command) ||
            !isGenericInternalAcpErrorMessage(result.error.message)
          ) {
            return result;
          }
          const stderrTail = await readCodexWrapperStderrTail({
            wrapperRoot: this.wrapperRoot,
            leaseId,
          });
          if (!stderrTail) {
            return result;
          }
          return {
            status: 'failed',
            error: {
              ...result.error,
              code: 'ACP_TURN_FAILED',
              message: `Internal error: ${stderrTail}`,
            },
          };
        }),
      ),
      cancel(inputArgs?: { reason?: string }) {
        return turnPromise.then(({ turn }) => turn.cancel(inputArgs));
      },
      closeStream(inputArgs?: { reason?: string }) {
        return turnPromise.then(({ turn }) => turn.closeStream(inputArgs));
      },
    };
  }

  async getCapabilities(
    input?: Parameters<NonNullable<AcpRuntime['getCapabilities']>>[0],
  ): Promise<AcpRuntimeCapabilities> {
    const capabilities = await this.delegate.getCapabilities(
      input?.handle ? toAcpxResourceInput({ handle: input.handle }) : input,
    );
    return {
      ...capabilities,
      // Core exposes model control through config options; native harnesses call setModel directly.
      controls: capabilities.controls.filter(control => control !== 'session/set_model'),
    };
  }

  async getStatus(
    input: Parameters<NonNullable<AcpRuntime['getStatus']>>[0],
  ): Promise<AcpRuntimeStatus> {
    return this.runWithOperationSnapshot(input.handle, snapshot =>
      this.resolveDelegateForOperationSnapshot(input.handle, snapshot).getStatus(
        toAcpxResourceInput(input),
      ),
    );
  }

  async setModel(input: Parameters<BaseAcpxRuntime['setModel']>[0]): Promise<void> {
    await this.runWithOperationSnapshot(input.handle, snapshot => {
      input.signal?.throwIfAborted();
      input.assertActive?.();
      return this.resolveDelegateForOperationSnapshot(input.handle, snapshot).setModel(
        toAcpxResourceInput(input),
      );
    });
  }

  async setMode(input: Parameters<NonNullable<AcpRuntime['setMode']>>[0]): Promise<void> {
    await this.runWithOperationSnapshot(input.handle, snapshot =>
      this.resolveDelegateForOperationSnapshot(input.handle, snapshot).setMode(
        toAcpxResourceInput(input),
      ),
    );
  }

  async setConfigOption(
    input: Parameters<NonNullable<AcpRuntime['setConfigOption']>>[0],
  ): ReturnType<NonNullable<AcpRuntime['setConfigOption']>> {
    return await this.runWithOperationSnapshot(input.handle, snapshot =>
      this.setConfigOptionUnlocked(input, snapshot),
    );
  }

  private async setConfigOptionUnlocked(
    logicalInput: Parameters<NonNullable<AcpRuntime['setConfigOption']>>[0],
    snapshot: AcpxHandleOperationSnapshot,
  ): ReturnType<NonNullable<AcpRuntime['setConfigOption']>> {
    const { command } = snapshot;
    const delegate = this.resolveDelegateForOperationSnapshot(logicalInput.handle, snapshot);
    const input = toAcpxResourceInput(logicalInput);
    const key = input.key.trim().toLowerCase();
    const isCodexAcp = isCodexAcpCommand(command);
    if (WIRE_TIMEOUT_CONFIG_KEYS.has(key) && (isCodexAcp || isClaudeAcpCommand(command))) {
      return;
    }
    if (isCodexAcp) {
      if (key === 'model') {
        const classification = classifyCodexAcpModelRequest(input.value);
        if (classification.kind === 'unsupported') {
          failUnsupportedCodexAcpModel(input.value);
        }
        const { override } = classification;
        const modelResult = override.model
          ? await delegate.setConfigOption({ ...input, key: 'model', value: override.model })
          : undefined;
        this.generationRegistry.assertCurrentGeneration(snapshot.generation);
        if (override.reasoningEffort) {
          return await delegate.setConfigOption({
            ...input,
            key: 'reasoning_effort',
            value: override.reasoningEffort,
          });
        }
        return modelResult;
      }
      if (key === 'thinking' || key === 'thought_level' || key === 'reasoning_effort') {
        const classification = classifyCodexAcpModelRequest(undefined, input.value);
        const reasoningEffort =
          classification.kind === 'override' ? classification.override.reasoningEffort : undefined;
        if (!reasoningEffort) {
          // `off` omits the startup override; Codex has no live control to unset effort.
          throw new AcpRuntimeError(
            'ACP_BACKEND_UNSUPPORTED_CONTROL',
            'Clearing Codex reasoning effort on an existing session is unsupported. Choose a supported explicit effort; the current effort is unchanged.',
          );
        }
        return await delegate.setConfigOption({
          ...input,
          key: 'reasoning_effort',
          value: reasoningEffort,
        });
      }
    }
    if (isClaudeAcpCommand(command) && key === 'model') {
      return await delegate.setConfigOption({
        ...input,
        value: normalizeClaudeAcpModelOverride(input.value) ?? input.value,
      });
    }
    if (key === 'model') {
      return await withOpenClawModelRef(input.value, value => {
        this.generationRegistry.assertCurrentGeneration(snapshot.generation);
        return delegate.setConfigOption({ ...input, value });
      });
    }
    return await delegate.setConfigOption(input);
  }

  async cancel(input: Parameters<AcpRuntime['cancel']>[0]): Promise<void> {
    await this.runWithOperationSnapshot(input.handle, snapshot =>
      this.resolveDelegateForOperationSnapshot(input.handle, snapshot).cancel(
        toAcpxResourceInput(input),
      ),
    );
  }

  async prepareFreshSession(
    input: Parameters<CompleteAcpRuntime['prepareFreshSession']>[0],
  ): Promise<void> {
    if ('handle' in input) {
      await this.closeSession({ handle: input.handle, reason: 'prepare-fresh' }, 'prepare-fresh');
      return;
    }
    // Reset detaches the old lane immediately. Admitted operations retain its
    // cleanup custody until they settle; the successor owns an independent lane.
    const resource = assertAcpxSessionOwnerLocator(input, this.legacyBareSessionKeys);
    this.generationRegistry.prepareFresh(resource);
    // The validated reset retires this startup record before metadata is cleared.
    this.legacyBareSessionKeys.delete(resource);
  }

  async close(input: Parameters<AcpRuntime['close']>[0]): Promise<void> {
    await this.closeSession(input, 'close');
  }

  private async closeSession(
    input: Parameters<AcpRuntime['close']>[0],
    intent: 'close' | 'prepare-fresh',
  ): Promise<void> {
    const generation = this.generationForHandle(input.handle);
    // Snapshot reads can yield to reset. Retain cleanup custody before the first
    // await so retirement cannot shut down this close's private runtime.
    await this.runInGeneration(input.handle, { generation }, async () => {
      const snapshot = await this.loadOperationSnapshotForHandle(input.handle, generation, true);
      const delegate = this.resolveDelegateForOperationSnapshot(input.handle, snapshot);
      await acpxOperationScope.run({ generation, closeRecord: snapshot.record }, async () => {
        // Detach before a destructive backend close can stall. Only the captured
        // generation owns its cleanup; it cannot overwrite a successor.
        if (
          (intent === 'prepare-fresh' || input.discardPersistentState) &&
          decodeAcpxRuntimeHandleState(input.handle.runtimeSessionName)?.mode !== 'oneshot'
        ) {
          this.generationRegistry.retireGeneration(generation);
          this.legacyBareSessionKeys.delete(generation.resource);
        }
        // Freeze physical cleanup ownership before close can yield or mutate its
        // record. Preparation failures must not prevent the backend close attempt.
        const cleanup = await prepareAcpxProcessCleanup({
          record: snapshot.record,
          command: snapshot.command,
          sessionKey: resolveAcpxSessionResource(input.handle),
          gatewayInstanceId: this.gatewayInstanceId,
          wrapperRoot: this.wrapperRoot,
          leaseStore: this.processLeaseStore,
        }).catch((error: unknown) => async () => {
          throw error;
        });
        const [closed] = await Promise.allSettled([
          Promise.resolve().then(async () => {
            if (intent === 'prepare-fresh') {
              // Native reset retires local ownership without closing native history.
              await delegate.prepareFreshSession(toAcpxResourceInput(input));
            } else {
              await delegate.close(toAcpxResourceInput(input));
            }
          }),
        ]);
        const [cleaned] = await Promise.allSettled([cleanup()]);
        if (closed.status === 'rejected' && cleaned.status === 'rejected') {
          throw new AggregateError(
            [closed.reason, cleaned.reason],
            'ACP session close and cleanup failed.',
          );
        }
        if (closed.status === 'rejected') throw closed.reason;
        if (cleaned.status === 'rejected') throw cleaned.reason;
        // Oneshot sessions can share the logical key without sharing physical
        // records. Closing one handle cannot retire another record's live lane.
        const recordId =
          snapshot.record?.acpxRecordId ?? input.handle.acpxRecordId ?? generation.resource;
        const currentRecord = generation.records.get(recordId);
        if (
          !currentRecord ||
          (currentRecord.acpSessionId === snapshot.record?.acpSessionId &&
            currentRecord.createdAt === snapshot.record?.createdAt)
        ) {
          generation.records.delete(recordId);
          if (generation.activeRecordOperations.has(recordId)) {
            generation.closedRecordIds.add(recordId);
          }
        }
        generation.closeCompleted = true;
      });
    });
  }
}

/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
