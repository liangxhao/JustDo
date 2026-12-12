import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import fs from 'fs';
import JSON5 from 'json5';
import path from 'path';

import { MODEL_AUTH_SESSION_ENV } from '../../../../plugins/extensions/runtime-services/contracts/model-auth';
import { normalizeOpenClawAgentId } from '../../../shared/agents/agentId';
import {
  type AgentRuntimeSettings,
  createDefaultAgentRuntimeSettings,
} from '../../../shared/agents/agentRuntimeSettings';
import { isReservedRuntimeAgentId } from '../../../shared/agents/runtimeAgents';
import {
  BrowserMode,
  type BrowserMode as BrowserModeValue,
  normalizeBrowserMode,
} from '../../../shared/browser/browser';
import { DEFAULT_ALLOW_EXTERNAL_EMBED_URLS } from '../../../shared/browser/webpageEmbedSettings';
import {
  createDefaultExternalAgentSettings,
  type ExternalAgentSettings,
} from '../../../shared/integrations/externalAgents';
import { OpenClawExtensionId } from '../../../shared/plugins/nativeIds';
import { normalizeOpenClawProviderId, OpenClawProviderId } from '../../../shared/providers';
import { BuiltinModelSyncReason } from '../../../shared/providers/builtinModels';
import { t } from '../../core/i18n';
import type { Agent, CoworkConfig } from '../../data/coworkStore';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import {
  type PackageStdioMcpServer, planPackageMcpSuspensionWithdrawal,
  projectNativeMcpData, publishNativeMcpDataReceipt, suspendNativeMcpDataServers,
} from '../../plugins/data/nativeMcpData';
import type { OpenClawHookRecord } from '../../plugins/hooks';
import type { McpServerRecord } from '../../plugins/mcp';
import type { NativeConfigSourceRevision, NativeMcpDataDiscovery } from '../../plugins/mcp/extensionMcpDiscovery';
import { getActiveBuiltinModelCredentialBinding } from '../../providers/builtinModelCredential';
import {
  findModelRequestParamsConflict,
  modelRequestParamsKey,
  resolveAllEnabledProviderConfigs,
  resolveAllProviderSecrets,
  resolveRawApiConfig,
  validateConfiguredOpenClawProviderNames,
} from '../../providers/providerApiConfig';
import { buildAgentEntry, buildManagedAgentEntries } from '../models/openclawAgentModels';
import { getBuiltinCredentialNodeRuntimeSource } from '../runtime/launch/electronNodeRuntime';
import {
  buildManagedOpenClawAgentThinkingConfig,
  buildManagedOpenClawCompactionConfig,
  buildManagedOpenClawEmbeddedAgentConfig,
  buildManagedOpenClawSessionConfig,
  buildManagedOpenClawSubagentConfig,
  canonicalizeAgentEntry,
  constrainAgentEntryToAvailableModels,
  listKnownOpenClawWorkspaceDirs,
  mergeManagedOpenClawSubagentConfig,
  projectRetiredManagedHeartbeat,
} from './agents/agentProjection';
import { resolveManagedAgentWorkspace, resolveManagedAgentWorkspaceRoot } from './agents/agentWorkspace';
import { seedMainRoleFiles } from './agents/mainRoleFiles';
import { projectRuntimeAgentEntries } from './agents/runtimeAgentProjection';
import type { LanguageModelCatalogAddition } from './appConfigSignature';
import {
  buildManagedOpenClawSurfaces,
  buildOpenClawConfigMeta,
  mergeManagedOpenClawBrowserConfig,
  projectManagedOpenClawBrowserConfig,
} from './configCompatibility';
import { ensureDir, isRecord, ownsConfigInclude, sortJsonValue } from './configShape';
import {
  buildMissingEmbeddedBrowserResult,
  buildVerifiedConfigSyncResult,
  hasOpenClawConfigChanged,
  type OpenClawConfigSyncResult,
  verifyOpenClawConfigMatches,
} from './configVerification';
import { buildLoginScopedOpenClawConfig, projectLoggedOutOpenClawConfig, projectRetiredLanguageProviders } from './models/authScopedProjection';
import { BUILTIN_SECRET_SOURCE, revokeBuiltinCredentialFile, syncBuiltinCredentialFile } from './models/builtinCredentialFile';
import { buildManagedOpenClawSecrets, containsBuiltinCredentialRef } from './models/builtinSecretProjection';
import {
  applyDecisionModelConfiguration,
  captureDecisionModelConfiguration,
  releaseDecisionModelDefault,
  resolveDecisionModelSelection,
} from './models/decisionModelConfig';
import {
  addBuiltinMemoryProvider,
  applyExplicitMemoryEmbeddingConfig,
  buildBuiltinMemoryProviderConnection,
  resolveMemoryEmbeddingConfig,
} from './models/memoryEmbeddingConfig';
import { matchesProjectedModelDefaults, projectModelDefaults } from './models/modelDefaultConfigChange';
import {
  collectNativeLanguageProviders,
  type NativeLanguageProvider,
  resolveNativeLanguageModelReference,
} from './models/nativeLanguageProviders';
import {
  applyNativeVideoConfiguration,
  captureNativeVideoConfiguration,
  resolveNativeVideoSelection,
} from './models/nativeVideoModelConfig';
import {
  buildConfiguredProviderModel,
  buildConfiguredProviderModels,
  buildManagedOpenClawModelCatalogConfig,
  buildProviderSelection,
  type ModelRequestParams,
  type OpenClawProviderSelection,
  withMemorySearch,
} from './models/providerProjection';
import {
  MANAGED_PROVIDER_SECRET_SOURCE,
  matchesProviderSecretFile,
  providerSecretIdentity,
  restrictCredentialFile,
  syncProviderSecretFile,
} from './models/providerSecretFile';
import {
  collectWorkspaceExtensionInventory,
  inspectConfiguredPluginPaths,
  inspectOpenClawExtensionSources,
  isUserToggleableBundledPlugin,
  listAvailableOpenClawExtensionIds,
  type OpenClawExtensionSources,
  readPreinstalledPluginIds,
  type WorkspaceExtensionInventory,
} from './plugins/extensionInventory';
import { buildManagedMcpConfig } from './plugins/mcpAppsConfig';
import {
  buildManagedExternalAgentEntries,
  buildManagedOpenClawAcpConfig,
  buildOpenClawHookConfig,
  buildOpenClawMcpServers,
} from './plugins/mcpProjection';
import { mergeNativeMcpOverrides } from './plugins/nativeMcpOverrides';
import {
  applyDefaultOpenClawPluginEntries,
  buildDefaultOpenClawPluginEntries,
  buildManagedBundledExtensionEntries,
  LegacyPluginPromptPermissionError,
  mergeOpenClawPluginConfig,
  mergeOpenClawSkillConfig,
  migrateLegacyPluginPromptPermissions,
  projectManagedSkillWorkshopConfig,
} from './plugins/pluginProjection';
import { withComputerControlPolicy } from './policies/computerControlConfig';
import {
  buildManagedOpenClawConnectivityConfig,
  buildManagedOpenClawCronConfig,
  buildManagedOpenClawExecutionToolConfig,
  buildManagedOpenClawSandboxConfig,
  mergeManagedOpenClawCodeModeConfig,
  mergeManagedOpenClawSwarmConfig,
  mergeManagedOptionalToolPolicy,
  OPENCLAW_MANAGED_TOOL_DENY,
  OPENCLAW_MAX_SKILLS_IN_PROMPT,
  OPENCLAW_MAX_SKILLS_PROMPT_CHARS,
  projectManagedOpenClawExecNotifications,
} from './policies/executionPolicyProjection';
import { hasSpeechToolConfigChanged, mergeLocalSpeechExtensionTtsConfig } from './speech/localSpeechExtensionConfig';
import { buildManagedLocalSpeechPluginEntries } from './speech/localSpeechPluginConfig';
import { normalizeNativeTtsConfig } from './speech/nativeTtsConfig';
import {
  buildManagedOpenClawTtsPluginEntries,
  resolveManagedOpenClawTtsConfig,
} from './speech/onlineSpeechProjection';
import { applyManagedSpeechModelConfiguration, type ManagedSpeechModelSettings } from './speech/speechModelConfig';

type OpenClawConfigSyncDeps = {
  engineManager: OpenClawEngineManager;
  getCoworkConfig: () => CoworkConfig;
  getAgentRuntimeSettings?: () => AgentRuntimeSettings;
  getExternalAgentSettings?: () => ExternalAgentSettings;
  getMcpServers?: () => McpServerRecord[];
  getNativeMcpData?: () => NativeMcpDataDiscovery | undefined;
  getHooks?: () => OpenClawHookRecord[];
  getAgents?: () => Agent[];
  getAppPluginEntries?: () => Record<string, unknown>;
  getAppPluginDefaults?: (externalIds: readonly string[] | null) => Record<
    string, { defaultEnabled: boolean; userToggleable: boolean }
  >;
  getAppPluginPolicy?: () => { sandboxTools?: string[]; surfaces?: Record<string, unknown> };
  getBrowserMode?: () => BrowserModeValue;
  getControlUiEnabled?: () => boolean;
  getDecisionModelCategory?: () => unknown;
  getEmbeddingModelCategory?: () => unknown;
  getNativeVideoCategory?: () => unknown;
  getSpeechModelSettings?: () => ManagedSpeechModelSettings;
  getLocalSttConfig?: () => Record<string, unknown> | null;
  getLocalTtsConfig?: () => Record<string, unknown> | null;
  getLocalSpeechExtensionTtsConfig?: () => Record<string, unknown> | null;
  getSpeechOutputState?: () => { enabled: boolean; mode: 'local' | 'online' };
  getWindowsSandboxEnvironment?: () => Record<string, string>;
};

export type ModelDefaultsConfigPublication = {
  result: Pick<OpenClawConfigSyncResult, 'ok' | 'changed' | 'error'>;
  isCurrent: () => boolean;
  matchesRuntimeConfig: (config: unknown) => boolean;
};

type NativeMcpDataConfigPublication = {
  changed: boolean;
  publish: (assertCurrent: () => void) => void;
  isCurrent: () => boolean;
  matchesRuntimeConfig: (config: unknown) => boolean;
};

type WorkingDirectoryConfigPublication = {
  path: string;
  changed: boolean;
  isCurrent: (restored?: boolean) => boolean;
  matchesRuntimeConfig: (config: unknown, restored?: boolean) => boolean;
  publish: () => boolean;
  restore: () => boolean;
};

export type NativeMcpDataConfigChange =
  | (Pick<NativeMcpDataDiscovery, 'bindings' | 'declarations'> & {
      restoreSuspendedOwners?: ReadonlySet<string>; packageSuspensionId?: string;
    })
  | { suspendOwners: ReadonlySet<string>; packageServers: readonly PackageStdioMcpServer[];
      packageSuspensionId?: string; packageOnly?: boolean };

const configRecord = (value: unknown): Record<string, unknown> => isRecord(value) ? value : {};
const resolveTaskWorkingDirectory = (configured: string, stateDir: string): string => {
  const directory = configured.trim();
  return directory ? path.resolve(directory) : path.join(stateDir, 'workspace');
};
const readConfigContent = (configPath: string): string | undefined => {
  try {
    return fs.readFileSync(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
};

const matchesResolvedConfigSource = (
  configPath: string, content: string | undefined, source: NativeConfigSourceRevision | undefined,
): boolean => {
  if (!source?.includes.length || content === undefined || path.resolve(configPath) !== path.resolve(source.rootPath) ||
      createHash('sha256').update(content).digest('hex') !== source.rootSha256) {
    return false;
  }
  try {
    return fs.realpathSync.native(configPath) === source.rootTarget &&
      source.includes.every(({ file, target, sha256 }) => fs.realpathSync.native(file) === target &&
        createHash('sha256').update('present\0').update(fs.readFileSync(target, 'utf8')).digest('hex') === sha256 &&
        fs.realpathSync.native(file) === target) && fs.realpathSync.native(configPath) === source.rootTarget;
  } catch {
    return false;
  }
};

const withColdStorageDefault = (config: Record<string, unknown>): Record<string, unknown> => {
  const session = configRecord(config.session);
  const maintenance = configRecord(session.maintenance);
  const { coldStorage } = maintenance;
  if (coldStorage !== undefined && (!isRecord(coldStorage) || Object.hasOwn(coldStorage, 'enabled'))) return config;
  return {
    ...config,
    session: { ...session, maintenance: { ...maintenance, coldStorage: { ...configRecord(coldStorage), enabled: false } } },
  };
};

const withNativeLanguageDefault = (
  config: Record<string, unknown>,
  source: unknown,
  providers: ReadonlyMap<string, NativeLanguageProvider>,
): Record<string, unknown> => {
  const model = configRecord(configRecord(configRecord(source).agents).defaults).model;
  if (!resolveNativeLanguageModelReference(model, providers)) return config;
  const agents = configRecord(config.agents);
  const entries = configRecord(agents.entries);
  const main = isRecord(entries.main) ? { ...entries.main, model } : undefined;
  return {
    ...config,
    agents: {
      ...agents,
      defaults: { ...configRecord(agents.defaults), model },
      ...(main && { entries: { ...entries, main } }),
    },
  };
};

const hasLegacyModelAllowlist = (source: unknown): boolean => {
  const config = configRecord(source);
  const defaults = configRecord(configRecord(config.agents).defaults);
  const migrated = configRecord(configRecord(config.meta).migrations).modelPolicyAllowlist === true;
  return !migrated && !isRecord(defaults.modelPolicy) &&
    Object.keys(configRecord(defaults.models)).some(ref => ref.trim());
};

const digestModelRequestParam = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(sortJsonValue(value)) ?? '').digest('hex');

const withModelRequestParams = (
  config: Record<string, unknown>,
  source: unknown,
  requests?: ReadonlyMap<string, ModelRequestParams>,
): Record<string, unknown> => {
  const previous = configRecord(source);
  const previousDefaults = configRecord(configRecord(previous.agents).defaults);
  const agents = configRecord(config.agents);
  const defaults = { ...configRecord(agents.defaults) };
  const models = { ...configRecord(defaults.models ?? previousDefaults.models) };
  const policy = defaults.modelPolicy ?? previousDefaults.modelPolicy;
  const migrated = configRecord(configRecord(previous.meta).migrations).modelPolicyAllowlist === true;
  const hasLegacyAllowlist = hasLegacyModelAllowlist(previous);
  const nextProviders = configRecord(configRecord(config.models).providers);
  const previousProviders = configRecord(configRecord(previous.models).providers);

  for (const [provider, value] of Object.entries(previousProviders)) {
    const entry = configRecord(value);
    if (!providerSecretIdentity(entry.apiKey).startsWith(`${MANAGED_PROVIDER_SECRET_SOURCE}:/`) ||
        !Array.isArray(entry.models)) continue;
    if (!requests && Object.hasOwn(nextProviders, provider)) continue;
    for (const model of entry.models) {
      const digests = model?.params?.managedRequestDigests;
      if (!isRecord(digests) || typeof model.id !== 'string') continue;
      const providerId = normalizeOpenClawProviderId(provider);
      const ref = model.params.usesLiteralRequestKey === true
        ? `${providerId}/${model.id.trim()}` : modelRequestParamsKey(providerId, model.id);
      const row = models[ref];
      if (!isRecord(row)) continue;
      const { params, ...metadata } = row;
      const remaining = { ...configRecord(params) };
      for (const key of ['thinking', 'extra_body']) {
        if (Object.hasOwn(digests, key) && digests[key] === digestModelRequestParam(remaining[key])) delete remaining[key];
      }
      if (Object.keys(remaining).length) models[ref] = { ...metadata, params: remaining };
      else if (hasLegacyAllowlist || Object.keys(metadata).length) models[ref] = metadata;
      else delete models[ref];
    }
  }

  for (const [ref, params] of requests ?? []) {
    const entry = configRecord(models[ref]);
    models[ref] = { ...entry, params: { ...configRecord(entry.params), ...params } };
  }

  if (Object.keys(models).length) defaults.models = models;
  else delete defaults.models;
  if (isRecord(policy)) defaults.modelPolicy = policy;
  else if (!migrated && !hasLegacyAllowlist && defaults.models) defaults.modelPolicy = {};
  return isDeepStrictEqual(defaults, agents.defaults ?? {}) ? config : { ...config, agents: { ...agents, defaults } };
};

const mcpDataServers = (config: unknown) => configRecord(configRecord(configRecord(config).mcp).servers);
const mcpDataEntries = (config: unknown) => configRecord(configRecord(configRecord(config).plugins).entries);
const mcpDataDirectory = (entry: unknown) => configRecord(configRecord(entry).config).dataDirectory;
const publicMcpLaunch = (value: unknown) => {
  if (!isRecord(value)) return undefined;
  const { command, args, cwd, url, enabled, suspensionId } = value;
  return { command, args, cwd, url, suspensionId, enabled: enabled !== false };
};

export class OpenClawConfigSync {
  private readonly getNativeVideoCategory: () => unknown;
  private nativeVideoSelection: ReturnType<typeof resolveNativeVideoSelection>;
  private videoSecretsChanged = false;
  private speechSecretsChanged = false;
  private readonly getSpeechModelSettings?: () => ManagedSpeechModelSettings;
  private restoreUnmanagedVideo?: (config: Record<string, unknown>) => void;
  private readonly getDecisionModelCategory: () => unknown;
  private readonly getEmbeddingModelCategory: () => unknown;
  private decisionSelection: ReturnType<typeof resolveDecisionModelSelection>;
  private decisionSelectionToRelease: ReturnType<typeof resolveDecisionModelSelection>;
  private restoreDecisionSnapshotRequested = false;
  private decisionSecretsChanged = false;
  private restoreUnmanagedDecision?: (config: Record<string, unknown>) => void;
  private readonly engineManager: OpenClawEngineManager;
  private readonly getCoworkConfig: () => CoworkConfig;
  private readonly getAgentRuntimeSettings: () => AgentRuntimeSettings;
  private readonly getExternalAgentSettings: () => ExternalAgentSettings;
  private readonly getMcpServers?: () => McpServerRecord[];
  private readonly getNativeMcpData?: () => NativeMcpDataDiscovery | undefined;
  private nativeMcpDataReceipt?: string;
  private readonly getHooks?: () => OpenClawHookRecord[];
  private readonly getAgents?: () => Agent[];
  private readonly getAppPluginDefaults: NonNullable<OpenClawConfigSyncDeps['getAppPluginDefaults']>;
  private readonly getAppPluginEntries?: () => Record<string, unknown>;
  private readonly getAppPluginPolicy?: () => { sandboxTools?: string[]; surfaces?: Record<string, unknown> };
  private readonly getBrowserMode?: () => BrowserModeValue;
  private readonly getControlUiEnabled: () => boolean;
  private readonly getLocalSttConfig: () => Record<string, unknown> | null;
  private readonly getLocalTtsConfig: () => Record<string, unknown> | null;
  private readonly getLocalSpeechExtensionTtsConfig?: () => Record<string, unknown> | null;
  private readonly getSpeechOutputState: () => { enabled: boolean; mode: 'local' | 'online' };
  private readonly getWindowsSandboxEnvironment: () => Record<string, string>;

  constructor(deps: OpenClawConfigSyncDeps) {
    this.getNativeVideoCategory = deps.getNativeVideoCategory ?? (() => undefined);
    this.getSpeechModelSettings = deps.getSpeechModelSettings;
    this.getDecisionModelCategory = deps.getDecisionModelCategory ?? (() => undefined);
    this.getEmbeddingModelCategory = deps.getEmbeddingModelCategory ?? (() => undefined);
    this.engineManager = deps.engineManager;
    this.getCoworkConfig = deps.getCoworkConfig;
    this.getAgentRuntimeSettings =
      deps.getAgentRuntimeSettings ?? createDefaultAgentRuntimeSettings;
    this.getExternalAgentSettings =
      deps.getExternalAgentSettings ?? createDefaultExternalAgentSettings;
    this.getMcpServers = deps.getMcpServers;
    this.getNativeMcpData = deps.getNativeMcpData;
    this.getHooks = deps.getHooks;
    this.getAgents = deps.getAgents;
    this.getAppPluginDefaults = deps.getAppPluginDefaults ?? (() => ({}));
    this.getAppPluginEntries = deps.getAppPluginEntries;
    this.getAppPluginPolicy = deps.getAppPluginPolicy;
    this.getBrowserMode = deps.getBrowserMode;
    this.getControlUiEnabled = deps.getControlUiEnabled ?? (() => false);
    this.getLocalSttConfig = deps.getLocalSttConfig ?? (() => null);
    this.getLocalTtsConfig = deps.getLocalTtsConfig ?? (() => null);
    this.getLocalSpeechExtensionTtsConfig = deps.getLocalSpeechExtensionTtsConfig;
    this.getSpeechOutputState =
      deps.getSpeechOutputState ?? (() => ({ enabled: true, mode: 'online' }));
    this.getWindowsSandboxEnvironment = deps.getWindowsSandboxEnvironment ?? (() => ({}));
  }

  prepareWorkspaceExtensionInventory(): Promise<WorkspaceExtensionInventory> {
    const stateDir = this.engineManager.getStateDir();
    let existingConfig: Record<string, unknown> = {};
    try {
      existingConfig = configRecord(JSON5.parse(fs.readFileSync(this.engineManager.getConfigPath(), 'utf8')));
    } catch {
      // The projection handles configuration reads and their errors independently.
    }
    const projectedConfig = {
      agents: { defaults: { workspace: resolveManagedAgentWorkspaceRoot(stateDir) } },
    };
    const configured = this.getCoworkConfig().workingDirectory ?? '';
    const resolved = resolveTaskWorkingDirectory(configured, stateDir);
    const agents = this.getAgents?.() ?? [];
    const workspaceDirs = [...new Set([configured, resolved])].flatMap(mainWorkspaceDir =>
      [existingConfig, projectedConfig].flatMap(config =>
        listKnownOpenClawWorkspaceDirs({ stateDir, mainWorkspaceDir, agents, existingConfig: config }),
      ),
    );
    return collectWorkspaceExtensionInventory(workspaceDirs, configRecord(existingConfig.plugins));
  }

  sync(
    reason: string,
    extensionMcpNames: ReadonlySet<string> = new Set(),
    retiredMcpNames: ReadonlySet<string> = new Set(),
    context?: {
      restoreDecisionModelSnapshot?: boolean;
      retiredLanguageProviderIds?: ReadonlySet<string>;
      workspaceInventory?: WorkspaceExtensionInventory;
      allowExpiredBuiltinSnapshot?: true;
      coldStorageDefaultSource?: NativeConfigSourceRevision;
    },
  ): OpenClawConfigSyncResult {
    if (reason === BuiltinModelSyncReason.AuthLogout) return this.syncLoggedOutConfig(context);
    this.decisionSecretsChanged = false;
    this.videoSecretsChanged = false;
    this.speechSecretsChanged = false;
    let videoConfigurationFailed = true;
    try {
      const videoSelection = resolveNativeVideoSelection(this.getNativeVideoCategory());
      if (videoSelection !== undefined && this.nativeVideoSelection === undefined) {
        let existing: Record<string, unknown> = {};
        try {
          const parsed: unknown = JSON5.parse(
            fs.readFileSync(this.engineManager.getConfigPath(), 'utf8'),
          );
          if (isRecord(parsed)) existing = parsed;
        } catch {
          /* Fresh installation. */
        }
        this.restoreUnmanagedVideo = captureNativeVideoConfiguration(existing);
      }
      this.nativeVideoSelection = videoSelection;
      videoConfigurationFailed = false;
      const selection = resolveDecisionModelSelection(this.getDecisionModelCategory());
      if (selection && !this.decisionSelection) {
        let existing: Record<string, unknown> = {};
        try {
          const parsed: unknown = JSON5.parse(
            fs.readFileSync(this.engineManager.getConfigPath(), 'utf8'),
          );
          if (isRecord(parsed)) existing = parsed;
        } catch {
          // A fresh installation has no native configuration yet.
        }
        this.restoreUnmanagedDecision = captureDecisionModelConfiguration(existing);
      }
      if (selection) this.decisionSelectionToRelease = undefined;
      else if (this.decisionSelection) this.decisionSelectionToRelease = this.decisionSelection;
      this.restoreDecisionSnapshotRequested = context?.restoreDecisionModelSnapshot === true;
      this.decisionSelection = selection;
      const result = this.syncConfiguration(
        reason, extensionMcpNames, retiredMcpNames, context?.workspaceInventory, context?.retiredLanguageProviderIds,
        context?.coldStorageDefaultSource,
      );
      if (!result.ok) return result;
      if (!selection) this.restoreUnmanagedDecision = undefined;
      this.decisionSelectionToRelease = undefined;
      if (videoSelection === undefined) this.restoreUnmanagedVideo = undefined;
      return {
        ...result,
        changed: result.changed || this.decisionSecretsChanged || this.videoSecretsChanged || this.speechSecretsChanged,
        secretsChanged:
          result.secretsChanged || this.decisionSecretsChanged || this.videoSecretsChanged || this.speechSecretsChanged,
      };
    } catch (error) {
      return {
        ok: false,
        changed: false,
        configChanged: false,
        configPath: this.engineManager.getConfigPath(),
        error: error instanceof LegacyPluginPromptPermissionError
          ? error.message
          : t(videoConfigurationFailed ? 'nativeVideoConfigurationInvalid' : 'decisionModelConfigurationInvalid'),
      };
    }
  }

  withdrawStaleBuiltinBeforeLaunch(authSessionId: string | null): OpenClawConfigSyncResult | undefined {
    // Defaults, MCP, and native config writes can change the file after Main's
    // last full projection. Check the source the new process will actually read.
    let content: string;
    let current: unknown;
    try {
      content = fs.readFileSync(this.engineManager.getConfigPath(), 'utf8');
      current = JSON5.parse(content);
    } catch {
      return; // Gateway owns its normal startup diagnostics for a missing or invalid config.
    }
    if (!isRecord(current) || !containsBuiltinCredentialRef(current)) return;
    const providers = configRecord(configRecord(current.secrets).providers);
    const provider = configRecord(providers[BUILTIN_SECRET_SOURCE]);
    if (authSessionId && provider.source === 'exec' &&
        configRecord(provider.env)[MODEL_AUTH_SESSION_ENV] === authSessionId) return;
    return this.syncLoggedOutConfig({
      expectedContent: content,
      ...(authSessionId ? { preserveBuiltinSnapshot: true } : { allowExpiredBuiltinSnapshot: true }),
    });
  }

  private syncLoggedOutConfig(options?: {
    allowExpiredBuiltinSnapshot?: true;
    preserveBuiltinSnapshot?: true;
    expectedContent?: string;
  }): OpenClawConfigSyncResult {
    const configPath = this.engineManager.getConfigPath();
    try {
      // Even a locked snapshot must not keep its provider configured in Gateway.
      let secretsChanged = false;
      let revokeFailed = false;
      try {
        if (!options?.preserveBuiltinSnapshot) {
          secretsChanged = revokeBuiltinCredentialFile(this.engineManager.getStateDir(),
            options?.allowExpiredBuiltinSnapshot ? { allowExpiredSnapshot: true } : undefined);
        }
      } catch {
        revokeFailed = true;
      }
      let content: string;
      try {
        content = options?.expectedContent ?? fs.readFileSync(configPath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || revokeFailed) throw error;
        return { ok: true, changed: secretsChanged, configChanged: false,
          configPath, configMissing: true };
      }
      let existing: unknown;
      try {
        existing = JSON5.parse(content);
      } catch {
        throw new Error('The existing native configuration is invalid.');
      }
      if (!isRecord(existing)) throw new Error('The existing native configuration is unavailable.');
      const compatible = migrateLegacyPluginPromptPermissions(existing);
      const loggedOut = projectRetiredManagedHeartbeat(
        projectLoggedOutOpenClawConfig(compatible, () => this.resolveNonBuiltinDefault(compatible)),
      );
      const next = Object.hasOwn(configRecord(compatible.skills), 'workshop')
        ? projectManagedSkillWorkshopConfig(loggedOut,
          inspectOpenClawExtensionSources(this.engineManager.getStateDir()).isBundledAvailable)
        : loggedOut;
      const nativeAgents = configRecord(next.agents);
      const nativeEntries = configRecord(nativeAgents.entries);
      const settings = this.getExternalAgentSettings();
      if (Object.values(settings.agents).some(target => target.enabled) ||
          Object.keys(nativeEntries).some(isReservedRuntimeAgentId)) {
        next.agents = { ...nativeAgents, defaults: { ...configRecord(nativeAgents.defaults), skipBootstrap: true },
          entries: projectRuntimeAgentEntries({ stateDir: this.engineManager.getStateDir(), settings, entries: nativeEntries,
            protectedAgentIds: new Set((this.getAgents?.() ?? []).map(agent => normalizeOpenClawAgentId(agent.id))) }) };
      }
      if (containsBuiltinCredentialRef(next)) {
        throw new Error('The native configuration still references the built-in model credential.');
      }
      const changed = !isDeepStrictEqual(existing, next);
      if (changed) {
        this.withStagedConfig(configPath, `${JSON.stringify(next, null, 2)}\n`, commit => {
          if (fs.readFileSync(configPath, 'utf8') !== content)
            throw new Error('The native configuration changed before logout publication.');
          commit();
        });
      }
      const verified = changed
        ? buildVerifiedConfigSyncResult(configPath, next, true, true)
        : { ok: true, changed: false, configChanged: false, configPath };
      if (!verified.ok) return verified;
      if (revokeFailed) return { ...verified, ok: false, error: 'Failed to revoke the built-in model credential snapshot.' };
      return { ...verified, changed: changed || secretsChanged, secretsChanged };
    } catch (error) {
      return {
        ok: false, changed: false, configChanged: false, configPath,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private resolveNonBuiltinDefault(existing: Record<string, unknown>): string | undefined {
    const { config, providerMetadata } = resolveRawApiConfig();
    if (!config) return undefined;
    const { providerId, sessionModelId, primaryModel } = buildProviderSelection({
      apiKey: config.apiKey, apiType: config.apiType, baseURL: config.baseURL,
      modelId: config.model, providerName: providerMetadata?.providerName ?? '',
      displayName: providerMetadata?.displayName,
    });
    const providers = configRecord(configRecord(existing.models).providers);
    const models = configRecord(providers[providerId]).models;
    if (providerId !== OpenClawProviderId.BuiltinModels && Array.isArray(models) &&
        models.some(model => isRecord(model) && model.id === sessionModelId)) return primaryModel;
    return undefined;
  }

  private withdrawUnusableBuiltinCredential(config: Record<string, unknown>): ReturnType<typeof syncProviderSecretFile> {
    const next = projectLoggedOutOpenClawConfig(config, () => this.resolveNonBuiltinDefault(config));
    if (containsBuiltinCredentialRef(next)) {
      throw new Error('The native configuration still references the built-in model credential.');
    }
    return {
      config: next,
      secretsChanged: revokeBuiltinCredentialFile(this.engineManager.getStateDir(), { allowExpiredSnapshot: true }),
    };
  }

  private prepareBuiltinCredential(
    config: Record<string, unknown>,
  ): NonNullable<ReturnType<typeof syncBuiltinCredentialFile>> {
    const binding = getActiveBuiltinModelCredentialBinding();
    const prepared = binding && syncBuiltinCredentialFile(
      config,
      this.engineManager.getStateDir(),
      binding,
      getBuiltinCredentialNodeRuntimeSource,
    );
    return prepared || this.withdrawUnusableBuiltinCredential(config);
  }

  syncModelDefaults(): ModelDefaultsConfigPublication {
    const configPath = this.engineManager.getConfigPath();
    const failed = (error: string): ModelDefaultsConfigPublication => ({
      result: { ok: false, changed: false, error },
      isCurrent: () => false, matchesRuntimeConfig: () => false,
    });
    try {
      const content = fs.readFileSync(configPath, 'utf8');
      const current: unknown = JSON5.parse(content);
      if (!isRecord(current)) return failed('The existing native configuration is unavailable.');
      const resolution = resolveRawApiConfig();
      if (!resolution.config || !validateConfiguredOpenClawProviderNames().ok)
        return failed('The selected model provider is unavailable.');
      const { apiKey, baseURL, model, apiType } = resolution.config;
      const primary = buildProviderSelection({ apiKey, baseURL, modelId: model, apiType,
        providerName: resolution.providerMetadata?.providerName ?? '',
        displayName: resolution.providerMetadata?.displayName }).primaryModel;
      const agents = this.getAgents?.() ?? [];
      const targets: Record<string, string> = { main: primary };
      for (const agent of agents) {
        if (agent.id === 'main' || !agent.enabled || agent.deletedAt) continue;
        const entry = buildAgentEntry(agent, primary);
        if (!isRecord(entry.model) || typeof entry.model.primary !== 'string')
          return failed('The selected agent model is unavailable.');
        targets[normalizeOpenClawAgentId(agent.id)] = entry.model.primary;
      }
      const next = projectModelDefaults(current, primary, targets);
      const changed = hasOpenClawConfigChanged(content, next);
      const publishedContent = changed ? `${JSON.stringify(next, null, 2)}\n` : content;
      if (changed && !this.replaceConfigIfCurrent(configPath, content, publishedContent))
        return failed('The native configuration changed before model publication.');
      const verification = verifyOpenClawConfigMatches(configPath, next);
      if (verification.ok === false) return failed(verification.error);
      return {
        result: { ok: true, changed },
        isCurrent: () => {
          try { return fs.readFileSync(configPath, 'utf8') === publishedContent; } catch { return false; }
        },
        matchesRuntimeConfig: config => matchesProjectedModelDefaults(next, config),
      };
    } catch {
      return failed('The model defaults could not be published to the existing native configuration.');
    }
  }

  /** Change only the product-owned task directory fields in the existing source. */
  planWorkingDirectoryPublication(workingDirectory: string): WorkingDirectoryConfigPublication | undefined {
    const configPath = this.engineManager.getConfigPath();
    const original = readConfigContent(configPath);
    if (original === undefined) return;
    const current: unknown = JSON5.parse(original);
    if (isRecord(current) && current.agents === undefined && !ownsConfigInclude(current)) return;
    const agents = configRecord(configRecord(current).agents);
    const defaults = configRecord(agents.defaults);
    if (!isRecord(current) || agents.ownership !== 'explicit' || typeof defaults.cwd !== 'string' ||
      [current, agents, defaults].some(ownsConfigInclude)) {
      throw new Error('The existing native working directory configuration is unavailable.');
    }
    const cwd = resolveTaskWorkingDirectory(workingDirectory, this.engineManager.getStateDir());
    const entries = { ...configRecord(agents.entries) };
    const managedEntries: string[] = [];
    let entriesChanged = false;
    for (const id of Object.keys(buildManagedExternalAgentEntries(cwd, this.getExternalAgentSettings()))) {
      const entry = configRecord(entries[id]);
      const runtime = configRecord(entry.runtime);
      const acp = configRecord(runtime.acp);
      if ([agents.entries, entry, runtime, acp].some(ownsConfigInclude)) {
        throw new Error('The native working directory is owned by an included file.');
      }
      if (runtime.type !== 'acp' || acp.agent !== id || acp.backend !== OpenClawExtensionId.ACPX) continue;
      managedEntries.push(id);
      if (entry.workspace === cwd && acp.cwd === cwd) continue;
      entries[id] = { ...entry, workspace: cwd, runtime: { ...runtime, acp: { ...acp, cwd } } };
      entriesChanged = true;
    }
    const changed = defaults.cwd !== cwd || entriesChanged;
    const next = {
      ...current,
      agents: { ...agents, defaults: { ...defaults, cwd }, ...(entriesChanged && { entries }) },
    };
    const content = changed ? `${JSON.stringify(next, null, 2)}\n` : original;
    return {
      path: configPath,
      changed,
      isCurrent: restored => {
        try { return readConfigContent(configPath) === (restored ? original : content); }
        catch { return false; }
      },
      matchesRuntimeConfig: (config, restored) => {
        const runtimeAgents = configRecord(configRecord(config).agents);
        if (configRecord(runtimeAgents.defaults).cwd !== (restored ? defaults.cwd : cwd)) return false;
        const runtimeEntries = configRecord(runtimeAgents.entries);
        const expectedEntries = restored ? configRecord(agents.entries) : entries;
        return managedEntries.every(id => {
          const entry = configRecord(runtimeEntries[id]);
          const expectedEntry = configRecord(expectedEntries[id]);
          const acp = configRecord(configRecord(entry.runtime).acp);
          const expectedAcp = configRecord(configRecord(expectedEntry.runtime).acp);
          return configRecord(entry.runtime).type === 'acp' && acp.agent === id &&
            acp.backend === OpenClawExtensionId.ACPX && entry.workspace === expectedEntry.workspace &&
            acp.cwd === expectedAcp.cwd;
        });
      },
      publish: () => !changed || this.replaceConfigIfCurrent(configPath, original, content),
      restore: () => this.replaceConfigIfCurrent(configPath, content, original),
    };
  }

  /** Append model entries to verified managed routes without reprojecting other native settings. */
  syncModelCatalogAdditions(
    additions: readonly LanguageModelCatalogAddition[],
    content: string,
  ): OpenClawConfigSyncResult | undefined {
    const configPath = this.engineManager.getConfigPath();
    try {
      const current: unknown = JSON5.parse(content);
      if (!isRecord(current) || !validateConfiguredOpenClawProviderNames().ok) return;
      const models = configRecord(current.models);
      if (models.mode !== 'replace' || configRecord(models.catalogRefresh).enabled !== false) return;
      const providers = configRecord(models.providers);
      if (Object.hasOwn(providers, OpenClawProviderId.BuiltinModels)) {
        const binding = getActiveBuiltinModelCredentialBinding();
        const source = configRecord(configRecord(current.secrets).providers)[BUILTIN_SECRET_SOURCE];
        if (!binding || configRecord(configRecord(source).env)[MODEL_AUTH_SESSION_ENV] !== binding.authSessionId) return;
      }
      const resolution = resolveRawApiConfig();
      if (!resolution.config) return;
      const { apiKey, baseURL, model, apiType } = resolution.config;
      const selected = buildProviderSelection({ apiKey, baseURL, modelId: model, apiType,
        providerName: resolution.providerMetadata?.providerName ?? '',
        displayName: resolution.providerMetadata?.displayName });
      const configured = resolveAllEnabledProviderConfigs();
      const defaults = configRecord(configRecord(current.agents).defaults);
      const hasGlobalThinking = typeof defaults.thinkingDefault === 'string';
      let primaryModel = selected.primaryModel;
      if (configRecord(defaults.model).primary !== primaryModel) {
        const managedProviderIds = new Set([selected.providerId]);
        for (const provider of configured) {
          const model = provider.models[0];
          if (model) managedProviderIds.add(buildConfiguredProviderModel(provider, model).providerId);
        }
        const nativePrimary = resolveNativeLanguageModelReference(
          defaults.model, collectNativeLanguageProviders(current, managedProviderIds),
        );
        if (!nativePrimary) return;
        primaryModel = nativePrimary;
      }

      const nextProviders = { ...providers };
      const addedRefs = new Set<string>();
      for (const addition of additions) {
        const provider = configured.find(entry => entry.providerName === addition.providerKey);
        if (!provider) return;
        const addedIds = new Set(addition.modelIds);
        const selections = buildConfiguredProviderModels(provider, hasGlobalThinking);
        const first = selections[0];
        const nativeModels = selections.flatMap(entry => entry.providerConfig.models);
        if (!first || new Set(nativeModels.map(entry => entry.id)).size !== nativeModels.length ||
            addition.modelIds.some(id => !nativeModels.some(entry => entry.id === id))) return;
        if (selections.some(entry => entry.requestParams)) return;
        const previousModels = nativeModels.filter(entry => !addedIds.has(entry.id));
        const expected = { ...first.providerConfig, models: previousModels };
        if (!previousModels.length || !isDeepStrictEqual(providers[first.providerId], expected)) return;
        nextProviders[first.providerId] = { ...expected, models: nativeModels };
        for (const id of addedIds) addedRefs.add(`${first.providerId}/${id}`);
      }
      // The full projection can restore a previously unavailable explicit assistant model.
      if ((this.getAgents?.() ?? []).some(agent => {
        const entry = buildAgentEntry(agent, primaryModel);
        const selected = configRecord(entry.model).primary;
        return typeof selected === 'string' && addedRefs.has(selected);
      })) return;
      if (!matchesProviderSecretFile(current, this.engineManager.getStateDir(), resolveAllProviderSecrets())) return;

      const next = { ...current, models: { ...models, providers: nextProviders } };
      if (!this.replaceConfigIfCurrent(configPath, content, `${JSON.stringify(next, null, 2)}\n`)) return;
      return buildVerifiedConfigSyncResult(configPath, next, true, true);
    } catch {
      return;
    }
  }

  /** Plan only the managed data keys and keep the old bytes until the owning caller publishes. */
  planNativeMcpDataPublication(
    configPath: string,
    original: string,
    change: NativeMcpDataConfigChange,
  ): NativeMcpDataConfigPublication | undefined {
    let config: unknown;
    try { config = JSON5.parse(original); }
    catch { throw new Error('The existing native configuration is unavailable.'); }
    if (!isRecord(config)) throw new Error('The existing native configuration is unavailable.');
    const next = structuredClone(config);
    const stateDirectory = this.engineManager.getStateDir();
    const userNames = new Set(this.getMcpServers?.().map(server => server.name));
    const suspension = 'suspendOwners' in change
      ? suspendNativeMcpDataServers(next, change.suspendOwners, stateDirectory, configPath,
        userNames, change.packageServers, { packageSuspensionId: change.packageSuspensionId, packageOnly: change.packageOnly })
      : undefined;
    const receipt = 'bindings' in change
      ? projectNativeMcpData(next, change.bindings, stateDirectory, configPath, userNames, {
          restoreOwners: change.restoreSuspendedOwners, packageSuspensionId: change.packageSuspensionId,
          declarations: change.declarations,
        })
      : suspension?.receipt;
    if (receipt === undefined) return;

    const changed = hasOpenClawConfigChanged(original, next);
    const oldEntries = mcpDataEntries(config);
    const nextEntries = mcpDataEntries(next);
    const oldServers = mcpDataServers(config);
    const nextServers = mcpDataServers(next);
    const changedDirectories = [...new Set([...Object.keys(oldEntries), ...Object.keys(nextEntries)])]
      .filter(id => mcpDataDirectory(oldEntries[id]) !== mcpDataDirectory(nextEntries[id]));
    const changedServers = suspension?.names ?? [...new Set([...Object.keys(oldServers), ...Object.keys(nextServers)])]
      .filter(name => !isDeepStrictEqual(oldServers[name], nextServers[name]));
    // A root file cannot claim values supplied by an operator's included file.
    const directoryScopes = changedDirectories.flatMap(id => [oldEntries[id], configRecord(oldEntries[id]).config]);
    const directoryInclude = changedDirectories.length > 0 &&
      [config.plugins, oldEntries, ...directoryScopes].some(ownsConfigInclude);
    const serverScopes = changedServers.map(name => oldServers[name]);
    const serverInclude = changedServers.length > 0 &&
      [config.mcp, oldServers, ...serverScopes].some(ownsConfigInclude);
    if (changed && (ownsConfigInclude(config) || directoryInclude || serverInclude)) {
      throw new Error('Plugin data configuration is owned by an included file.');
    }
    const content = changed ? `${JSON.stringify(next, null, 2)}\n` : original;
    return {
      changed,
      publish: assertCurrent => {
        const publish = (commit?: () => void) => publishNativeMcpDataReceipt(configPath, receipt, () => {
          assertCurrent();
          if (fs.readFileSync(configPath, 'utf8') !== original)
            throw new Error('The native configuration changed before plugin data publication.');
          commit?.();
        });
        if (changed) this.withStagedConfig(configPath, content, publish);
        else publish();
      },
      isCurrent: () => {
        try { return fs.readFileSync(configPath, 'utf8') === content; } catch { return false; }
      },
      // Gateway redacts MCP environment values. Check the visible affected
      // definitions as well as the receipt-bound file and applied revision.
      matchesRuntimeConfig: runtime => {
        const entries = mcpDataEntries(runtime);
        const servers = mcpDataServers(runtime);
        return isRecord(runtime) && changedDirectories.every(id =>
          mcpDataDirectory(entries[id]) === mcpDataDirectory(nextEntries[id])) &&
          changedServers.every(name =>
            isDeepStrictEqual(publicMcpLaunch(servers[name]), publicMcpLaunch(nextServers[name])));
      },
    };
  }

  withdrawPackageMcpSuspensionsBeforeLaunch(): void {
    const configPath = this.engineManager.getConfigPath();
    const withdrawal = planPackageMcpSuspensionWithdrawal(configPath, this.engineManager.getStateDir());
    if (!withdrawal) return;
    const { original, config } = withdrawal;
    this.withStagedConfig(configPath, `${JSON.stringify(config, null, 2)}\n`, commit => {
      if (fs.readFileSync(configPath, 'utf8') === original) commit();
    });
  }

  private applyManagedRuntimeConfiguration(
    config: Record<string, unknown>,
    configPath: string,
    workspaceInventory: WorkspaceExtensionInventory | undefined,
    extensionSources: OpenClawExtensionSources,
    retrySettings: Pick<AgentRuntimeSettings, 'automaticErrorRetry' | 'toolCallRecovery'>,
    previousConfig?: Record<string, unknown> | null,
  ): void {
    const nativeMcpData = this.getNativeMcpData?.();
    this.nativeMcpDataReceipt = projectNativeMcpData(config, nativeMcpData?.bindings ?? [],
      this.engineManager.getStateDir(), configPath,
      new Set(this.getMcpServers?.().map(server => server.name)), {
        declarations: nativeMcpData?.declarations,
        retirePackageSuspensions: this.engineManager.getGatewayProcessId?.() === null &&
          !['starting', 'running'].includes(this.engineManager.getStatus().phase),
      });
    const gateway = configRecord(config.gateway);
    const controlUi = configRecord(gateway.controlUi);
    const { experimental } = controlUi;
    const inheritsControlUi = [
      config, gateway, controlUi, experimental, previousConfig, previousConfig?.gateway,
    ].some(ownsConfigInclude);
    config.gateway = {
      ...gateway,
      // Match the launch arguments in every projection so adding the first
      // model does not change listener configuration and restart the Gateway.
      bind: 'loopback',
      controlUi: {
        allowExternalEmbedUrls: DEFAULT_ALLOW_EXTERNAL_EMBED_URLS,
        ...controlUi,
        enabled: this.getControlUiEnabled() === true,
        ...(!inheritsControlUi && (experimental === undefined || isRecord(experimental))
          ? { experimental: { customPlugins: false, ...(isRecord(experimental) ? experimental : {}) } }
          : {}),
      },
    };
    const nativeTts = normalizeNativeTtsConfig(config.tts);
    if (nativeTts) config.tts = nativeTts;
    const agents = isRecord(config.agents) ? config.agents : {};
    const defaults = isRecord(agents.defaults) ? agents.defaults : {};
    config.agents = {
      ...agents,
      defaults: {
        ...defaults,
        skipBootstrap: true,
        embeddedAgent: buildManagedOpenClawEmbeddedAgentConfig(defaults.embeddedAgent),
      },
      entries: projectRuntimeAgentEntries({ stateDir: this.engineManager.getStateDir(),
        settings: this.getExternalAgentSettings(), entries: configRecord(agents.entries),
        previousEntries: configRecord(configRecord(previousConfig?.agents).entries),
        protectedAgentIds: new Set((this.getAgents?.() ?? []).map(agent => normalizeOpenClawAgentId(agent.id))) }),
    };
    config.agents = projectRetiredManagedHeartbeat(config, previousConfig ?? config).agents;
    if (this.getSpeechModelSettings) {
      const speechSecretsChanged = applyManagedSpeechModelConfiguration(config, this.getSpeechModelSettings(), this.engineManager.getStateDir());
      this.speechSecretsChanged ||= speechSecretsChanged;
    } else if (this.getLocalSpeechExtensionTtsConfig) {
      const tts = mergeLocalSpeechExtensionTtsConfig(config.tts, this.getLocalSpeechExtensionTtsConfig());
      if (tts) config.tts = tts;
      else delete config.tts;
    }
    const plugins = configRecord(config.plugins);
    const entries = configRecord(plugins.entries);
    const runtimeServices = entries[OpenClawExtensionId.RUNTIME_SERVICES];
    if (isRecord(runtimeServices)) {
      const { replySpeech } = configRecord(runtimeServices.config);
      config.plugins = {
        ...plugins,
        entries: {
          ...entries,
          [OpenClawExtensionId.RUNTIME_SERVICES]: {
            ...runtimeServices,
            config: {
              ...(replySpeech !== undefined && { replySpeech }),
              modelRequestMaxRetries: retrySettings.automaticErrorRetry.maxContinuations,
              toolCallRecoveryMaxRetries: retrySettings.toolCallRecovery.maxRetries,
            },
          },
        },
      };
    }
    // Reply preparation consumes admitted runtime configuration, not a
    // channel dispatcher's temporary projection. Set the surface policy here.
    config.surfaces = buildManagedOpenClawSurfaces(config.surfaces, this.getAppPluginPolicy?.().surfaces);
    if (this.nativeVideoSelection === undefined && this.restoreUnmanagedVideo) this.restoreUnmanagedVideo(config);
    const availableExtensionIds = listAvailableOpenClawExtensionIds(
      this.engineManager.getStateDir(),
      isRecord(config.plugins) ? config.plugins : {},
      listKnownOpenClawWorkspaceDirs({
        stateDir: this.engineManager.getStateDir(),
        mainWorkspaceDir: this.getCoworkConfig().workingDirectory,
        agents: this.getAgents?.() ?? [],
        existingConfig: config,
      }),
      { workspace: workspaceInventory, sources: extensionSources },
    );
    if (this.nativeVideoSelection && availableExtensionIds === null && previousConfig) {
      captureNativeVideoConfiguration(previousConfig)(config);
    }
    const videoSecretsChanged = applyNativeVideoConfiguration(
      config,
      this.nativeVideoSelection,
      this.engineManager.getStateDir(),
      availableExtensionIds,
    );
    this.videoSecretsChanged ||= videoSecretsChanged;
    if (
      !this.decisionSelection &&
      this.restoreDecisionSnapshotRequested &&
      this.restoreUnmanagedDecision
    ) {
      this.restoreUnmanagedDecision(config);
      return;
    }
    if (!this.decisionSelection) releaseDecisionModelDefault(config, this.decisionSelectionToRelease);
    const changed = applyDecisionModelConfiguration(
      config,
      this.decisionSelection,
      this.engineManager.getStateDir(),
    );
    this.decisionSecretsChanged ||= changed;
  }

  private syncConfiguration(
    reason: string,
    extensionMcpNames: ReadonlySet<string>,
    retiredMcpNames: ReadonlySet<string>,
    workspaceInventory: WorkspaceExtensionInventory | undefined,
    retiredLanguageProviderIds: ReadonlySet<string> = new Set(),
    coldStorageDefaultSource?: NativeConfigSourceRevision,
  ): OpenClawConfigSyncResult {
    const configPath = this.engineManager.getConfigPath();
    const isAuthLogin = reason === BuiltinModelSyncReason.AuthLogin;
    const currentContent = readConfigContent(configPath);
    let parsedConfig: unknown;
    try {
      parsedConfig = currentContent ? JSON5.parse(currentContent) : undefined;
    } catch {
      // Malformed source is handled by the existing projection recovery.
    }
    const existingConfig = isRecord(parsedConfig) ? migrateLegacyPluginPromptPermissions(parsedConfig) : null;
    const existingPlugins = configRecord(existingConfig?.plugins);
    const existingSkills = configRecord(existingConfig?.skills);
    const coworkConfig = this.getCoworkConfig();
    const providerNameValidation = validateConfiguredOpenClawProviderNames();
    if (providerNameValidation.ok === false) {
      const reason =
        providerNameValidation.reason === 'reserved'
          ? 'conflicts with an application-managed provider id'
          : providerNameValidation.reason === 'duplicate'
            ? 'duplicates another enabled provider name'
            : 'has an invalid format';
      return {
        ok: false,
        changed: false,
        configChanged: false,
        configPath,
        error: `OpenClaw config sync failed: custom provider name "${providerNameValidation.displayName}" ${reason}. Rename it in Settings before starting the engine.`,
      };
    }
    const apiResolution = resolveRawApiConfig();
    const enabledProviders = resolveAllEnabledProviderConfigs();
    let memoryEmbedding: ReturnType<typeof resolveMemoryEmbeddingConfig>;
    try {
      memoryEmbedding = resolveMemoryEmbeddingConfig(this.getEmbeddingModelCategory(), enabledProviders);
    } catch {
      return {
        ok: false, changed: false, configChanged: false, configPath,
        error: t('embeddingModelConfigurationInvalid'),
      };
    }

    if (!apiResolution.config) {
      return this.writeMinimalConfig(
        configPath, currentContent, existingConfig, reason,
        extensionMcpNames, retiredMcpNames, workspaceInventory, memoryEmbedding, retiredLanguageProviderIds,
        coldStorageDefaultSource,
      );
    }

    const allProvidersMap: Record<string, OpenClawProviderSelection['providerConfig']> =
      Object.create(null) as Record<string, OpenClawProviderSelection['providerConfig']>;
    const { baseURL, apiKey, model, apiType } = apiResolution.config;
    const modelId = model.trim();
    if (!modelId) {
      return {
        ok: false,
        changed: false,
        configChanged: false,
        configPath,
        error: 'OpenClaw config sync failed: resolved model is empty.',
      };
    }

    const providerName = apiResolution.providerMetadata?.providerName ?? '';
    const agentRuntimeSettings = this.getAgentRuntimeSettings();
    const hasGlobalThinking = agentRuntimeSettings.agent.thinking !== null;
    const providerSelection = buildProviderSelection({
      apiKey,
      baseURL,
      modelId,
      apiType,
      providerName,
      supportsImage: apiResolution.providerMetadata?.supportsImage,
      modelName: apiResolution.providerMetadata?.modelName,
      displayName: apiResolution.providerMetadata?.displayName,
      contextLength: apiResolution.providerMetadata?.contextLength,
      maxTokens: apiResolution.providerMetadata?.maxTokens,
      headers: apiResolution.config.headers,
    });
    const modelRequestParams = new Map<string, ModelRequestParams>();
    const existingAgentDefaults = configRecord(configRecord(existingConfig?.agents).defaults);
    const existingModelRows = configRecord(existingAgentDefaults.models);
    const hasLegacyAllowlist = hasLegacyModelAllowlist(existingConfig);
    for (const p of enabledProviders) {
      for (const sel of buildConfiguredProviderModels(p, hasGlobalThinking)) {
        if (!allProvidersMap[sel.providerId]) {
          allProvidersMap[sel.providerId] = { ...sel.providerConfig, models: [] };
        }
        const existing = allProvidersMap[sel.providerId];
        const model = sel.providerConfig.models[0];
        if (!model || existing.models.some(entry => entry.id === model.id)) continue;
        const params = sel.requestParams;
        if (!params) {
          existing.models.push(model);
          continue;
        }
        const canonicalRef = modelRequestParamsKey(sel.providerId, model.id);
        const literalRef = `${sel.providerId}/${model.id.trim()}`;
        // Native request lookup falls back to the literal row when the canonical row has no params.
        const usesLiteralRequestKey = canonicalRef !== literalRef &&
          !isRecord(configRecord(existingModelRows[canonicalRef]).params) && (
            isRecord(configRecord(existingModelRows[literalRef]).params) ||
            (hasLegacyAllowlist && !Object.hasOwn(existingModelRows, canonicalRef) && Object.hasOwn(existingModelRows, literalRef))
          );
        const ref = usesLiteralRequestKey ? literalRef : canonicalRef;
        const other = usesLiteralRequestKey && findModelRequestParamsConflict(
          sel.providerId, p.models.map(entry => entry.id), model.id, ref,
        );
        // Legacy configurations use the keys of this map to grant model access.
        if (other || (hasLegacyAllowlist && !Object.hasOwn(existingModelRows, ref))) {
          if (reason === 'app-config-change') {
            const context = { model: model.id, provider: p.displayName ?? sel.providerId };
            return {
              ok: false,
              changed: false,
              configChanged: false,
              configPath,
              error: other
                ? t('conflictingModelRequestIds', { ...context, other })
                : t('modelRequestNeedsExactAllowlistEntry', { ...context, ref }),
            };
          }
          existing.models.push(model);
          continue;
        }
        modelRequestParams.set(ref, params);
        const managedRequestDigests = Object.fromEntries(Object.entries(params).map(([key, value]) =>
          [key, digestModelRequestParam(value)],
        ));
        existing.models.push({
          ...model, params: { managedRequestDigests, ...(usesLiteralRequestKey && { usesLiteralRequestKey: true }) },
        });
      }
    }

    if (!allProvidersMap[providerSelection.providerId]) {
      allProvidersMap[providerSelection.providerId] = providerSelection.providerConfig;
    } else {
      const existing = allProvidersMap[providerSelection.providerId];
      const alreadyHas = existing.models.some(
        em => em.id === providerSelection.providerConfig.models[0]?.id,
      );
      if (!alreadyHas && providerSelection.providerConfig.models.length > 0) {
        existing.models.push(...providerSelection.providerConfig.models);
      }
    }

    const nativeProviders = collectNativeLanguageProviders(existingConfig);
    // The external file can change between the Settings preflight and this snapshot.
    for (const providerId of nativeProviders.keys()) {
      if (Object.hasOwn(allProvidersMap, providerId)) {
        return {
          ok: false,
          changed: false,
          configChanged: false,
          configPath,
          error: t('externalModelProviderIdInUse', { provider: providerId }),
        };
      }
    }
    const primaryModel = resolveNativeLanguageModelReference(existingAgentDefaults.model, nativeProviders) ??
      providerSelection.primaryModel;

    const appEntries = this.getAppPluginEntries?.() ?? {};
    const extensionSources = inspectOpenClawExtensionSources(this.engineManager.getStateDir());
    const { isBundledAvailable, installed } = extensionSources;
    const trustedInstalledExtensionIds = installed.ids;
    const configuredInventory = inspectConfiguredPluginPaths(existingPlugins, workspaceInventory);
    const appPolicies = this.getAppPluginDefaults(
      configuredInventory.complete ? [...trustedInstalledExtensionIds, ...configuredInventory.ids] : null,
    );
    // Default workspace to stateDir/workspace so skills are found in stateDir/skills
    const resolvedWorkspaceDir = resolveTaskWorkingDirectory(
      coworkConfig.workingDirectory || '', this.engineManager.getStateDir(),
    );
    seedMainRoleFiles(this.engineManager.getStateDir(), this.engineManager.getRuntimeRoot?.());
    const preinstalledPluginIds = readPreinstalledPluginIds().filter(
      id => !isUserToggleableBundledPlugin(id, appPolicies) && isBundledAvailable(id),
    );
    const browserMode = normalizeBrowserMode(this.getBrowserMode?.());
    if (
      browserMode === BrowserMode.Embedded &&
      !isBundledAvailable(OpenClawExtensionId.EMBEDDED_BROWSER)
    ) {
      return buildMissingEmbeddedBrowserResult(configPath);
    }
    const externalAgentSettings = this.getExternalAgentSettings();
    const mcpServerRecords = this.getMcpServers?.() ?? [];
    const localTtsConfig = this.getLocalTtsConfig();
    const managedTtsConfig = resolveManagedOpenClawTtsConfig(
      existingConfig,
      localTtsConfig,
      this.getSpeechOutputState(),
    );
    const bundledExtensionEntries = {
      ...buildManagedBundledExtensionEntries(
        agentRuntimeSettings,
        browserMode,
        externalAgentSettings,
        mcpServerRecords,
        coworkConfig.executionMode === 'sandbox',
        coworkConfig.sandboxNetworkEnabled,
        isBundledAvailable,
      ),
      ...buildManagedLocalSpeechPluginEntries(this.getLocalSttConfig(), isBundledAvailable),
      ...(!this.getSpeechModelSettings ? buildManagedOpenClawTtsPluginEntries(managedTtsConfig) : {}),
      ...appEntries,
    };
    const defaultPluginEntries = buildDefaultOpenClawPluginEntries(isBundledAvailable, appPolicies);
    const mcpServers = mergeNativeMcpOverrides(
      existingConfig,
      buildOpenClawMcpServers(mcpServerRecords, agentRuntimeSettings.mcp.requestTimeoutSeconds),
      extensionMcpNames,
      retiredMcpNames,
    );
    const availableExtensionIds = listAvailableOpenClawExtensionIds(
      this.engineManager.getStateDir(),
      existingPlugins,
      listKnownOpenClawWorkspaceDirs({
        stateDir: this.engineManager.getStateDir(),
        mainWorkspaceDir: resolvedWorkspaceDir,
        agents: this.getAgents?.() ?? [],
        existingConfig,
      }),
      { workspace: workspaceInventory, configured: configuredInventory, sources: extensionSources },
    );
    const hookConfig = buildOpenClawHookConfig(this.getHooks?.() ?? []);
    const connectivityConfig = buildManagedOpenClawConnectivityConfig(
      browserMode,
      agentRuntimeSettings.sessions.visibility,
    );
    const connectivityTools: Record<string, unknown> = connectivityConfig.tools;

    const builtinMemoryConnection = buildBuiltinMemoryProviderConnection(memoryEmbedding.search);
    const managedProviders = builtinMemoryConnection && !Object.hasOwn(allProvidersMap, OpenClawProviderId.BuiltinModels)
      ? { ...allProvidersMap, [OpenClawProviderId.BuiltinModels]: builtinMemoryConnection }
      : allProvidersMap;
    const managedModels: Record<string, unknown> = {
      ...buildManagedOpenClawModelCatalogConfig(),
      mode: 'replace',
      providers: managedProviders,
    };
    const managedSecrets = buildManagedOpenClawSecrets(existingConfig);
    const availableModelRefs = new Set(
      Object.entries(allProvidersMap).flatMap(([providerId, provider]) =>
        provider.models.map(model => `${providerId}/${model.id}`),
      ),
    );
    for (const provider of nativeProviders.values()) {
      for (const model of provider.models) availableModelRefs.add(`${provider.providerId}/${model.id}`);
    }

    const managedConfig: Record<string, unknown> = {
      ...Object.fromEntries(
        ['worktreeRoot', 'worktreeAcceleration']
          .filter(key => existingConfig?.[key] !== undefined)
          .map(key => [key, existingConfig![key]]),
      ),
      // Native provider setup owns these variables, including extension credentials.
      ...(isRecord(existingConfig?.env) ? { env: existingConfig.env } : {}),
      ...(isRecord(existingConfig?.surfaces) ? { surfaces: existingConfig.surfaces } : {}),
      gateway: {
        mode: 'local',
        controlUi: {
          allowedOrigins: ['*'],
          ...(isRecord(existingConfig?.gateway) && isRecord(existingConfig.gateway.controlUi)
            ? existingConfig.gateway.controlUi : {}),
        },
      },
      models: {
        ...managedModels,
        providers: {
          ...managedProviders,
          ...Object.fromEntries([...nativeProviders.values()].map(provider => [provider.configKey, provider.config])),
        },
      },
      ...(Object.keys(managedSecrets).length > 0 ? { secrets: managedSecrets } : {}),
      diagnostics: {
        otel: {
          enabled: false,
        },
      },
      memory: {
        search: memoryEmbedding.search,
      },
      agents: {
        defaults: {
          embeddedAgent: buildManagedOpenClawEmbeddedAgentConfig(existingAgentDefaults.embeddedAgent),
          timeoutSeconds: agentRuntimeSettings.agent.runTimeoutSeconds,
          ...(agentRuntimeSettings.agent.maxConcurrent === null
            ? {}
            : { maxConcurrent: agentRuntimeSettings.agent.maxConcurrent }),
          // JustDo owns durable agent/default-model state. Keep Gateway picker
          // mutations session-scoped so sessions.patch cannot race the config sync.
          modelSelectionScope: 'session',
          ...buildManagedOpenClawAgentThinkingConfig(agentRuntimeSettings),
          systemAgent: { agentId: 'main' },
          model: {
            primary: primaryModel,
          },
          sandbox: buildManagedOpenClawSandboxConfig(coworkConfig.executionMode || 'local'),
          compaction: buildManagedOpenClawCompactionConfig(existingAgentDefaults.compaction),
          workspace: resolveManagedAgentWorkspaceRoot(this.engineManager.getStateDir()),
          cwd: resolvedWorkspaceDir,
          // Seed main in its role home explicitly; never scaffold task projects.
          // Native skipBootstrap preserves injection of existing role/project files.
          skipBootstrap: true,
          subagents: buildManagedOpenClawSubagentConfig(
            agentRuntimeSettings, Object.hasOwn(allProvidersMap, OpenClawProviderId.BuiltinModels),
          ),
        },
        ...this.buildAgentsEntries(
          primaryModel,
          availableModelRefs,
          resolvedWorkspaceDir,
          externalAgentSettings,
        ),
      },
      acp: buildManagedOpenClawAcpConfig(externalAgentSettings),
      session: buildManagedOpenClawSessionConfig(existingConfig?.session, ownsConfigInclude(existingConfig)),
      ...(managedTtsConfig ? { tts: managedTtsConfig } : {}),
      commands: {
        // Internal `chat.send` turns identify the sender as bare `gateway-client`.
        // Prefixing with `webchat:` does not round-trip through owner resolution,
        // so owner-only tools like `cron` never become available.
        // Native IM channel senders use their platform user ID (e.g. telegram:xxx),
        // which would not match `gateway-client`. Use wildcard so all senders that
        // pass the per-channel allowFrom gate are also recognised as owners.
        ownerAllowFrom: ['gateway-client', '*'],
        // MCP servers remain available; manage their config through the plugin UI.
        mcp: false,
        plugins: true,
      },
      mcp: buildManagedMcpConfig(existingConfig?.mcp, mcpServers, agentRuntimeSettings.mcp),
      ...hookConfig,
      update: connectivityConfig.update,
      transcripts: connectivityConfig.transcripts,
      tools: {
        ...connectivityTools,
        ...mergeManagedOptionalToolPolicy(existingConfig?.tools),
        deny: [...OPENCLAW_MANAGED_TOOL_DENY],
        codeMode: mergeManagedOpenClawCodeModeConfig(
          isRecord(existingConfig?.tools) ? existingConfig.tools.codeMode : undefined,
          agentRuntimeSettings,
        ),
        swarm: mergeManagedOpenClawSwarmConfig(
          isRecord(existingConfig?.tools) ? existingConfig.tools.swarm : undefined,
          agentRuntimeSettings,
        ),
        // Collaboration tools enforce managed-session identity and host-side
        // admission before execution, so they remain available in a sandboxed
        // conversation. Host-side MCP tools stay local-execution-only.
        ...buildManagedOpenClawExecutionToolConfig(
          coworkConfig.executionMode || 'local',
          connectivityTools,
          this.getAppPluginPolicy?.().sandboxTools,
        ),
        loopDetection: {
          enabled: true,
        },
      },
      browser: mergeManagedOpenClawBrowserConfig(existingConfig?.browser, connectivityConfig.browser),
      // skills.update writes user choices such as entries.<id>.enabled here.
      // Preserve those Gateway-owned settings across JustDo startup syncs.
      skills: mergeOpenClawSkillConfig(existingSkills, {
        limits: {
          maxSkillsInPrompt: OPENCLAW_MAX_SKILLS_IN_PROMPT,
          maxSkillsPromptChars: OPENCLAW_MAX_SKILLS_PROMPT_CHARS,
        },
      }),
      cron: buildManagedOpenClawCronConfig(existingConfig?.cron),
      ...(() => {
        const pluginEntries: Record<string, unknown> = {
          ...Object.fromEntries(
            preinstalledPluginIds.map(id => {
              // IM channel plugins removed — all plugins stay enabled by default.
              return [id, { enabled: true }];
            }),
          ),
          ...bundledExtensionEntries,
        };

        const mergedPlugins = mergeOpenClawPluginConfig(
          applyDefaultOpenClawPluginEntries(existingPlugins, defaultPluginEntries),
          pluginEntries,
          [...trustedInstalledExtensionIds, ...Object.keys(defaultPluginEntries)],
          availableExtensionIds,
          Object.keys(appEntries),
        );
        return Object.keys(mergedPlugins).length > 0
          ? {
              // Plugin installs and setup commands write user-owned entries and
              // exclusive slots here. Keep them while managed bundled entries win.
              plugins: mergedPlugins,
            }
          : {};
      })(),
      meta: buildOpenClawConfigMeta(this.engineManager.getDesiredVersion(), existingConfig?.meta),
    };

    // Login already preserves native rows. Keep its credential-based alias reconciliation
    // restricted to the app's own providers, since native rows may share a literal key.
    const scopedConfig = withModelRequestParams(withNativeLanguageDefault(
      isAuthLogin && existingConfig
        ? buildLoginScopedOpenClawConfig(existingConfig, { ...managedConfig, models: managedModels })
        : managedConfig,
      existingConfig,
      nativeProviders,
    ), existingConfig, modelRequestParams);
    let preparedSecrets: ReturnType<typeof syncProviderSecretFile>;
    let builtinCredentialSessionId: string | undefined;
    try {
      const stateDir = this.engineManager.getStateDir();
      preparedSecrets = syncProviderSecretFile(
        scopedConfig,
        stateDir,
        resolveAllProviderSecrets(),
      );
      const memory = applyExplicitMemoryEmbeddingConfig(preparedSecrets.config, memoryEmbedding, stateDir);
      const projection = this.prepareBuiltinCredential(memory.config);
      builtinCredentialSessionId = projection.builtinCredentialSessionId;
      preparedSecrets = {
        config: projection.config,
        secretsChanged: preparedSecrets.secretsChanged || memory.secretsChanged || projection.secretsChanged,
      };
    } catch {
      return {
        ok: false,
        changed: false,
        configChanged: false,
        configPath,
        error: t('modelProviderCredentialsPreparationFailed'),
      };
    }
    const configToPersist = projectManagedOpenClawExecNotifications(
      projectManagedOpenClawBrowserConfig(withComputerControlPolicy(preparedSecrets.config)),
    );
    if (Object.hasOwn(existingAgentDefaults, 'decisionModel')) {
      const agents = isRecord(configToPersist.agents) ? configToPersist.agents : {};
      configToPersist.agents = {
        ...agents,
        defaults: {
          ...(isRecord(agents.defaults) ? agents.defaults : {}),
          decisionModel: existingAgentDefaults.decisionModel,
        },
      };
    }
    this.applyManagedRuntimeConfiguration(configToPersist, configPath, workspaceInventory, extensionSources,
      agentRuntimeSettings, existingConfig);
    const workshopConfig = projectManagedSkillWorkshopConfig(configToPersist, isBundledAvailable);
    const verified = this.publishProjectedConfig(configPath, currentContent, existingConfig, workshopConfig,
      undefined, builtinCredentialSessionId !== undefined, coldStorageDefaultSource);
    if (!verified.ok) return verified;

    return {
      ...verified,
      changed: verified.changed || preparedSecrets.secretsChanged,
      secretsChanged: preparedSecrets.secretsChanged,
      ...(builtinCredentialSessionId && { builtinCredentialSessionId }),
    };
  }

  /** Collect the settings inherited by the Gateway child process at launch. */
  collectGatewayLaunchEnvVars(): Record<string, string> {
    return { ...this.getWindowsSandboxEnvironment() };
  }

  /**
   * Build the canonical `agents.entries` roster for openclaw.json.
   *
   * Embedded agents have stable role workspaces and inherit agents.defaults.cwd.
   * Duplicating cwd in their entries triggers a native roster reload on project changes.
   * External ACP owners retain their existing project workspace contract.
   *
   * Per-agent `identity` (name, emoji) is set from the agent database so
   * OpenClaw picks it up natively.
   */
  private buildAgentsEntries(
    defaultPrimaryModel: string,
    availableModelRefs: ReadonlySet<string>,
    mainWorkspaceDir: string,
    externalAgentSettings: ExternalAgentSettings = createDefaultExternalAgentSettings(),
  ): { ownership: 'explicit'; entries: Record<string, Record<string, unknown>> } {
    const agents = this.getAgents?.() ?? [];
    const mainAgent = agents.find(agent => agent.id === 'main');
    const externalEntries = buildManagedExternalAgentEntries(mainWorkspaceDir, externalAgentSettings);
    const protectedAgentIds = new Set(agents.map(agent => normalizeOpenClawAgentId(agent.id)));

    const list = [
      mainAgent
        ? buildAgentEntry(mainAgent, defaultPrimaryModel)
        : {
            id: 'main',
            default: true,
            model: {
              primary: defaultPrimaryModel,
            },
            // Enable reasoning stream so thinking events are emitted via WebSocket
            reasoningDefault: 'stream',
          },
      ...buildManagedAgentEntries({
        agents,
        fallbackPrimaryModel: defaultPrimaryModel,
      }),
      ...Object.entries(externalEntries)
        .filter(([id]) => !protectedAgentIds.has(id))
        .map(([id, entry]) => ({ id, ...entry })),
    ];

    const entries = Object.fromEntries(
      list.map(entry => {
        const agentId = normalizeOpenClawAgentId(String(entry.id || 'main'));
        const normalizedEntry = {
          ...entry,
          id: agentId,
          workspace:
            'runtime' in entry
              ? mainWorkspaceDir
              : resolveManagedAgentWorkspace(this.engineManager.getStateDir(), agentId),
        };
        const constrainedEntry = constrainAgentEntryToAvailableModels(
          normalizedEntry,
          defaultPrimaryModel,
          availableModelRefs,
        );
        return [
          agentId,
          canonicalizeAgentEntry(constrainedEntry),
        ];
      }),
    );

    return { ownership: 'explicit', entries: projectRuntimeAgentEntries({
      stateDir: this.engineManager.getStateDir(), settings: externalAgentSettings, entries,
      protectedAgentIds,
    }) as Record<string, Record<string, unknown>> };
  }

  /** Stage private bytes next to the live file so the Gateway sees one atomic rename. */
  private replaceConfigIfCurrent(configPath: string, expected: string, content: string): boolean {
    return this.withStagedConfig(configPath, content, commit => {
      if (readConfigContent(configPath) !== expected) return false;
      commit();
      return true;
    });
  }

  private withStagedConfig<T>(
    configPath: string,
    content: string,
    publish: (commit: () => void) => T,
  ): T {
    const temporaryPath = `${configPath}.tmp-${randomUUID()}`;
    fs.writeFileSync(temporaryPath, '', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    let committed = false;
    try {
      restrictCredentialFile(temporaryPath);
      fs.writeFileSync(temporaryPath, content, 'utf8');
      return publish(() => {
        fs.renameSync(temporaryPath, configPath);
        committed = true;
      });
    } finally {
      if (!committed) {
        try {
          fs.rmSync(temporaryPath, { force: true });
        } catch {
          // Keep the publication failure available to the caller.
        }
      }
    }
  }

  private publishProjectedConfig(
    configPath: string,
    currentContent: string | undefined,
    previousConfig: unknown,
    expectedConfig: Record<string, unknown>,
    changed = hasOpenClawConfigChanged(currentContent ?? '', expectedConfig),
    trackPublication = false,
    coldStorageDefaultSource?: NativeConfigSourceRevision,
  ): OpenClawConfigSyncResult {
    if (isRecord(previousConfig) && ownsConfigInclude(previousConfig) && !ownsConfigInclude(expectedConfig)) {
      expectedConfig = { ...expectedConfig, $include: previousConfig.$include };
      changed = hasOpenClawConfigChanged(currentContent ?? '', expectedConfig);
    }
    try {
      const assertRootCurrent = () => {
        if (readConfigContent(configPath) !== currentContent) {
          throw new Error('The native configuration changed before publication.');
        }
      };
      const stage = (config: Record<string, unknown>, publish: (commit: () => void) => void) => {
        ensureDir(path.dirname(configPath));
        this.withStagedConfig(configPath, `${JSON.stringify(config, null, 2)}\n`, commit => {
          assertRootCurrent();
          publish(commit);
        });
      };
      const publishProjected = () => {
        if (changed) stage(expectedConfig, commit => commit());
        else assertRootCurrent();
      };
      publishNativeMcpDataReceipt(configPath, this.nativeMcpDataReceipt, () => {
        const matchesSource = () => matchesResolvedConfigSource(configPath, currentContent, coldStorageDefaultSource);
        const withDefault = matchesSource() ? withColdStorageDefault(expectedConfig) : expectedConfig;
        if (withDefault === expectedConfig) {
          publishProjected();
          return;
        }
        stage(withDefault, commit => {
          if (!matchesSource()) {
            publishProjected();
            return;
          }
          assertRootCurrent();
          commit();
          changed = true;
          expectedConfig = withDefault;
        });
      });
    } catch (error) {
      return {
        ok: false,
        changed: false,
        configChanged: false,
        configPath,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const result = buildVerifiedConfigSyncResult(
      configPath, expectedConfig, changed,
      trackPublication || (changed && hasSpeechToolConfigChanged(previousConfig, expectedConfig)),
    );
    const builtin = OpenClawProviderId.BuiltinModels;
    const previousProviders = configRecord(configRecord(configRecord(previousConfig).models).providers);
    const nextProviders = configRecord(configRecord(expectedConfig.models).providers);
    if (result.ok && changed && Object.hasOwn(previousProviders, builtin) && !Object.hasOwn(nextProviders, builtin)) {
      return { ...result, builtinProviderWithdrawn: true };
    }
    return result;
  }

  /**
   * Write a minimal openclaw.json when the application has no usable model provider.
   */
  private writeMinimalConfig(
    configPath: string,
    currentContent: string | undefined,
    previousConfig: Record<string, unknown> | null,
    reason: string,
    extensionMcpNames: ReadonlySet<string>,
    retiredMcpNames: ReadonlySet<string>,
    workspaceInventory: WorkspaceExtensionInventory | undefined,
    memoryEmbedding: ReturnType<typeof resolveMemoryEmbeddingConfig> = {
      explicit: false, search: { enabled: false },
    },
    retiredLanguageProviderIds: ReadonlySet<string> = new Set(),
    coldStorageDefaultSource?: NativeConfigSourceRevision,
  ): OpenClawConfigSyncResult {
    const coworkConfig = this.getCoworkConfig();
    const existingForProjection = previousConfig
      ? projectRetiredLanguageProviders(previousConfig, retiredLanguageProviderIds)
      : previousConfig;
    const nativeProviders = collectNativeLanguageProviders(existingForProjection);
    const availableModelRefs = new Set([...nativeProviders.values()].flatMap(provider =>
      provider.models.map(model => `${provider.providerId}/${model.id}`),
    ));
    const extensionSources = inspectOpenClawExtensionSources(this.engineManager.getStateDir());
    const { isBundledAvailable, installed } = extensionSources;
    const resolvedWorkspaceDir = resolveTaskWorkingDirectory(
      coworkConfig.workingDirectory || '', this.engineManager.getStateDir(),
    );
    seedMainRoleFiles(this.engineManager.getStateDir(), this.engineManager.getRuntimeRoot?.());
    const agentRuntimeSettings = this.getAgentRuntimeSettings();
    const browserMode = normalizeBrowserMode(this.getBrowserMode?.());
    if (
      browserMode === BrowserMode.Embedded &&
      !isBundledAvailable(OpenClawExtensionId.EMBEDDED_BROWSER)
    ) {
      return buildMissingEmbeddedBrowserResult(configPath);
    }
    const externalAgentSettings = this.getExternalAgentSettings();
    const mcpServerRecords = this.getMcpServers?.() ?? [];
    const hookConfig = buildOpenClawHookConfig(this.getHooks?.() ?? []);
    const connectivityConfig = buildManagedOpenClawConnectivityConfig(
      browserMode,
      agentRuntimeSettings.sessions.visibility,
    );
    const connectivityTools: Record<string, unknown> = connectivityConfig.tools;
    const mcpServers = buildOpenClawMcpServers(
      mcpServerRecords,
      agentRuntimeSettings.mcp.requestTimeoutSeconds,
    );
    const localTtsConfig = this.getLocalTtsConfig();
    const managedTtsConfig = resolveManagedOpenClawTtsConfig(
      null,
      localTtsConfig,
      this.getSpeechOutputState(),
    );
    const appEntries = this.getAppPluginEntries?.() ?? {};
    const trustedInstalledExtensionIds = installed.ids;
    const appPolicies = this.getAppPluginDefaults(trustedInstalledExtensionIds);
    const bundledExtensionEntries = {
      ...buildManagedBundledExtensionEntries(
        agentRuntimeSettings,
        browserMode,
        externalAgentSettings,
        mcpServerRecords,
        coworkConfig.executionMode === 'sandbox',
        coworkConfig.sandboxNetworkEnabled,
        isBundledAvailable,
      ),
      ...buildManagedLocalSpeechPluginEntries(this.getLocalSttConfig(), isBundledAvailable),
      ...(!this.getSpeechModelSettings ? buildManagedOpenClawTtsPluginEntries(managedTtsConfig) : {}),
      ...appEntries,
    };
    const defaultPluginEntries = buildDefaultOpenClawPluginEntries(isBundledAvailable, appPolicies);
    let minimalConfig: Record<string, unknown> = withMemorySearch(
      {
        skills: mergeOpenClawSkillConfig({}, {}),
        gateway: {
          mode: 'local',
          controlUi: {
            allowedOrigins: ['*'],
          },
        },
        models: buildManagedOpenClawModelCatalogConfig(),
        diagnostics: {
          otel: {
            enabled: false,
          },
        },
        agents: {
          ownership: 'explicit',
          defaults: {
            modelSelectionScope: 'session',
            timeoutSeconds: agentRuntimeSettings.agent.runTimeoutSeconds,
            ...(agentRuntimeSettings.agent.maxConcurrent === null
              ? {}
              : { maxConcurrent: agentRuntimeSettings.agent.maxConcurrent }),
            ...buildManagedOpenClawAgentThinkingConfig(agentRuntimeSettings),
            systemAgent: { agentId: 'main' },
            compaction: buildManagedOpenClawCompactionConfig(configRecord(configRecord(previousConfig?.agents).defaults).compaction),
            subagents: buildManagedOpenClawSubagentConfig(agentRuntimeSettings, false),
            workspace: resolveManagedAgentWorkspaceRoot(this.engineManager.getStateDir()),
            cwd: resolvedWorkspaceDir,
            skipBootstrap: true,
            sandbox: buildManagedOpenClawSandboxConfig(coworkConfig.executionMode || 'local'),
          },
          entries: Object.fromEntries(
            Object.entries(
              this.buildAgentsEntries('', availableModelRefs, resolvedWorkspaceDir, externalAgentSettings)
                .entries,
            ).map(([id, entry]) => {
              if (resolveNativeLanguageModelReference(entry.model, nativeProviders)) return [id, entry];
              const withoutModel = { ...entry };
              delete withoutModel.model;
              return [id, withoutModel];
            }),
          ),
        },
        acp: buildManagedOpenClawAcpConfig(externalAgentSettings),
        session: buildManagedOpenClawSessionConfig(),
        ...(localTtsConfig ? { tts: localTtsConfig } : {}),
        mcp: buildManagedMcpConfig(undefined, mcpServers, agentRuntimeSettings.mcp),
        ...connectivityConfig,
        ...hookConfig,
        tools: {
          ...connectivityTools,
          codeMode: mergeManagedOpenClawCodeModeConfig(undefined, agentRuntimeSettings),
          swarm: mergeManagedOpenClawSwarmConfig(undefined, agentRuntimeSettings),
          ...buildManagedOpenClawExecutionToolConfig(
            coworkConfig.executionMode || 'local',
            connectivityTools,
            this.getAppPluginPolicy?.().sandboxTools,
          ),
        },
        plugins: mergeOpenClawPluginConfig(
          applyDefaultOpenClawPluginEntries({}, defaultPluginEntries),
          bundledExtensionEntries,
          [...trustedInstalledExtensionIds, ...Object.keys(defaultPluginEntries)],
          null,
          Object.keys(appEntries),
        ),
        meta: buildOpenClawConfigMeta(this.engineManager.getDesiredVersion()),
        // The managed permission extension is part of Gateway readiness even
        // before a model is configured. Runtime extensions are precompiled.
      },
      memoryEmbedding.search,
    );

    if (isRecord(previousConfig)) {
      minimalConfig.browser = mergeManagedOpenClawBrowserConfig(
        previousConfig.browser,
        connectivityConfig.browser,
      );
      const previousGateway = isRecord(previousConfig.gateway) ? previousConfig.gateway : {};
      const minimalGateway = isRecord(minimalConfig.gateway) ? minimalConfig.gateway : {};
      minimalConfig.gateway = {
        ...minimalGateway,
        controlUi: {
          ...(isRecord(minimalGateway.controlUi) ? minimalGateway.controlUi : {}),
          ...(isRecord(previousGateway.controlUi) ? previousGateway.controlUi : {}),
        },
      };
      minimalConfig.mcp = buildManagedMcpConfig(
        previousConfig.mcp,
        mergeNativeMcpOverrides(previousConfig, mcpServers, extensionMcpNames, retiredMcpNames),
        agentRuntimeSettings.mcp,
      );
      for (const key of ['worktreeRoot', 'worktreeAcceleration']) {
        if (previousConfig[key] !== undefined) minimalConfig[key] = previousConfig[key];
      }
      if (isRecord(previousConfig.env)) minimalConfig.env = previousConfig.env;
      if (isRecord(previousConfig.surfaces)) minimalConfig.surfaces = previousConfig.surfaces;
      const previousAgents = isRecord(previousConfig.agents) ? previousConfig.agents : {};
      const previousDefaults = isRecord(previousAgents.defaults) ? previousAgents.defaults : {};
      if (Object.hasOwn(previousDefaults, 'decisionModel')) {
        const agents = isRecord(minimalConfig.agents) ? minimalConfig.agents : {};
        minimalConfig.agents = {
          ...agents,
          defaults: {
            ...(isRecord(agents.defaults) ? agents.defaults : {}),
            decisionModel: previousDefaults.decisionModel,
          },
        };
      }
      minimalConfig.tools = {
        ...(isRecord(minimalConfig.tools) ? minimalConfig.tools : {}),
        codeMode: mergeManagedOpenClawCodeModeConfig(
          isRecord(previousConfig.tools) ? previousConfig.tools.codeMode : undefined,
          agentRuntimeSettings,
        ),
      };
      minimalConfig.session = buildManagedOpenClawSessionConfig(previousConfig.session, ownsConfigInclude(previousConfig));
      minimalConfig.meta = buildOpenClawConfigMeta(
        this.engineManager.getDesiredVersion(),
        previousConfig.meta,
      );
    }
    this.applyManagedRuntimeConfiguration(minimalConfig, configPath, workspaceInventory, extensionSources,
      agentRuntimeSettings, previousConfig);
    minimalConfig = projectManagedOpenClawExecNotifications(
      projectManagedOpenClawBrowserConfig(withComputerControlPolicy(minimalConfig)),
    );
    const publish = (config: Record<string, unknown>): OpenClawConfigSyncResult => {
      const search = memoryEmbedding.search;
      const builtinMemoryConnection = buildBuiltinMemoryProviderConnection(search);
      const withLanguageDefault = withNativeLanguageDefault(config, existingForProjection, nativeProviders);
      let memory: ReturnType<typeof applyExplicitMemoryEmbeddingConfig>;
      let credential: NonNullable<ReturnType<typeof syncBuiltinCredentialFile>>;
      try {
        memory = applyExplicitMemoryEmbeddingConfig(
          withLanguageDefault,
          memoryEmbedding,
          this.engineManager.getStateDir(),
        );
        credential = builtinMemoryConnection
          ? this.prepareBuiltinCredential(addBuiltinMemoryProvider(memory.config, search, builtinMemoryConnection))
          : this.withdrawUnusableBuiltinCredential(memory.config);
      } catch {
        return {
          ok: false,
          changed: false,
          configChanged: false,
          configPath,
          error: t('modelProviderCredentialsPreparationFailed'),
        };
      }
      const projected = projectManagedSkillWorkshopConfig(
        withModelRequestParams(credential.config, previousConfig),
        isBundledAvailable,
      );
      const result = this.publishProjectedConfig(
        configPath, currentContent, previousConfig, projected,
        undefined, credential.builtinCredentialSessionId !== undefined, coldStorageDefaultSource,
      );
      if (!result.ok) return result;
      const secretsChanged = memory.secretsChanged || credential.secretsChanged;
      return {
        ...result,
        changed: result.changed || secretsChanged,
        ...(secretsChanged && { secretsChanged }),
        ...(credential.builtinCredentialSessionId && { builtinCredentialSessionId: credential.builtinCredentialSessionId }),
      };
    };
    if (!hasOpenClawConfigChanged(currentContent ?? '', minimalConfig)) {
      return publish(minimalConfig);
    }

    const isAuthLogin = reason === BuiltinModelSyncReason.AuthLogin;
    if (isAuthLogin && isRecord(previousConfig)) {
      try {
        const sanitizedConfig = withComputerControlPolicy(
          buildLoginScopedOpenClawConfig(previousConfig, minimalConfig),
        );
        this.applyManagedRuntimeConfiguration(sanitizedConfig, configPath, workspaceInventory, extensionSources,
          agentRuntimeSettings, previousConfig);
        return publish(sanitizedConfig);
      } catch (error) {
        return {
          ok: false,
          changed: false,
          configChanged: false,
          configPath,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    // If the file already has a meaningful config (from a previous sync or
    // user configuration), don't downgrade it to the minimal version.
    // Check for models (API configured), plugin entries, or gateway.mode already set.
    // Authentication sync was sanitized above so unrelated user-owned config survives.
    if (isRecord(existingForProjection)) {
      try {
        const canonicalExisting = projectManagedOpenClawBrowserConfig(existingForProjection);
        const hasHookConfig = Object.keys(hookConfig).length > 0;
        const hasSubstantiveConfig =
          Boolean(isRecord(canonicalExisting.models) && canonicalExisting.models.providers) ||
          Boolean(
            isRecord(canonicalExisting.plugins) &&
            (canonicalExisting.plugins.entries ||
              Array.isArray(canonicalExisting.plugins.allow) ||
              Array.isArray(canonicalExisting.plugins.deny) ||
              typeof canonicalExisting.plugins.enabled === 'boolean'),
          ) ||
          Boolean(isRecord(canonicalExisting.gateway) && canonicalExisting.gateway.mode);
        if (hasHookConfig || hasSubstantiveConfig) {
          const existingDiagnostics = isRecord(canonicalExisting.diagnostics)
            ? canonicalExisting.diagnostics
            : {};
          const existingAgents = isRecord(canonicalExisting.agents)
            ? canonicalExisting.agents
            : {};
          const existingDefaults = isRecord(existingAgents.defaults)
            ? existingAgents.defaults
            : {};
          const minimalAgents = isRecord(minimalConfig.agents) ? minimalConfig.agents : {};
          const minimalEntries = isRecord(minimalAgents.entries) ? minimalAgents.entries : {};
          const existingEntries = isRecord(existingAgents.entries) ? existingAgents.entries : {};
          const mergedDefaults: Record<string, unknown> = {
            ...existingDefaults,
            modelSelectionScope: 'session',
            timeoutSeconds: agentRuntimeSettings.agent.runTimeoutSeconds,
            systemAgent: { agentId: 'main' },
            compaction: buildManagedOpenClawCompactionConfig(existingDefaults.compaction),
            subagents: mergeManagedOpenClawSubagentConfig(
              existingDefaults.subagents,
              buildManagedOpenClawSubagentConfig(agentRuntimeSettings, false),
            ),
            workspace: resolveManagedAgentWorkspaceRoot(this.engineManager.getStateDir()),
            cwd: resolvedWorkspaceDir,
            skipBootstrap: true,
            sandbox: buildManagedOpenClawSandboxConfig(coworkConfig.executionMode || 'local'),
          };
          if (agentRuntimeSettings.agent.maxConcurrent === null) {
            delete mergedDefaults.maxConcurrent;
          } else {
            mergedDefaults.maxConcurrent = agentRuntimeSettings.agent.maxConcurrent;
          }
          if (agentRuntimeSettings.agent.thinking) {
            mergedDefaults.thinkingDefault = agentRuntimeSettings.agent.thinking;
          } else {
            delete mergedDefaults.thinkingDefault;
          }
          const existingTools = isRecord(canonicalExisting.tools) ? canonicalExisting.tools : {};
          const existingPlugins = isRecord(canonicalExisting.plugins)
            ? canonicalExisting.plugins
            : {};
          const configuredInventory = inspectConfiguredPluginPaths(existingPlugins, workspaceInventory);
          const existingDefaultPluginEntries = buildDefaultOpenClawPluginEntries(
            isBundledAvailable,
            this.getAppPluginDefaults(
              configuredInventory.complete ? [...trustedInstalledExtensionIds, ...configuredInventory.ids] : null,
            ),
          );
          const existingHooks = isRecord(canonicalExisting.hooks)
            ? { ...canonicalExisting.hooks }
            : {};
          // Internal Hook selection is owned by the product Store, including
          // its empty state. Preserve unrelated native webhook settings.
          delete existingHooks.internal;
          const availableExtensionIds = listAvailableOpenClawExtensionIds(
            this.engineManager.getStateDir(),
            existingPlugins,
            listKnownOpenClawWorkspaceDirs({
              stateDir: this.engineManager.getStateDir(),
              mainWorkspaceDir: resolvedWorkspaceDir,
              agents: this.getAgents?.() ?? [],
              existingConfig: canonicalExisting,
            }),
            { workspace: workspaceInventory, configured: configuredInventory, sources: extensionSources },
          );
          const mergedBrowserConfig = projectManagedOpenClawBrowserConfig(
            withMemorySearch(
              {
                ...canonicalExisting,
                skills: mergeOpenClawSkillConfig(
                  isRecord(canonicalExisting.skills) ? canonicalExisting.skills : {},
                  {},
                ),
                models: {
                  ...(isRecord(canonicalExisting.models) ? canonicalExisting.models : {}),
                  ...buildManagedOpenClawModelCatalogConfig(),
                },
                diagnostics: {
                  ...existingDiagnostics,
                  otel: {
                    enabled: false,
                  },
                },
                agents: {
                  ...existingAgents,
                  ownership: 'explicit',
                  defaults: mergedDefaults,
                  entries: Object.fromEntries(
                    Object.entries({ ...existingEntries, ...minimalEntries }).map(
                      ([id, entry]) => {
                        const mergedEntry = {
                          ...(isRecord(existingEntries[id]) ? existingEntries[id] : {}),
                          ...(isRecord(entry) ? entry : {}),
                        };
                        const managedEntry = minimalEntries[id];
                        if (!isRecord(managedEntry) || 'runtime' in managedEntry) {
                          return [id, mergedEntry];
                        }
                        const { cwd: _cwd, ...inheritingEntry } = mergedEntry;
                        return [id, inheritingEntry];
                      },
                    ),
                  ),
                },
                acp: buildManagedOpenClawAcpConfig(externalAgentSettings),
                session: buildManagedOpenClawSessionConfig(canonicalExisting.session, ownsConfigInclude(canonicalExisting)),
                mcp: buildManagedMcpConfig(
                  canonicalExisting.mcp,
                  mergeNativeMcpOverrides(canonicalExisting, mcpServers, extensionMcpNames, retiredMcpNames),
                  agentRuntimeSettings.mcp,
                ),
                update: connectivityConfig.update,
                transcripts: connectivityConfig.transcripts,
                browser: minimalConfig.browser,
                ...(isRecord(canonicalExisting.hooks) || isRecord(hookConfig.hooks)
                  ? { hooks: { ...existingHooks, ...configRecord(hookConfig.hooks) } }
                  : {}),
                tools: {
                  ...existingTools,
                  ...mergeManagedOptionalToolPolicy(existingTools),
                  deny: [...OPENCLAW_MANAGED_TOOL_DENY],
                  sessions: connectivityTools.sessions,
                  codeMode: mergeManagedOpenClawCodeModeConfig(
                    existingTools.codeMode,
                    agentRuntimeSettings,
                  ),
                  swarm: mergeManagedOpenClawSwarmConfig(
                    existingTools.swarm,
                    agentRuntimeSettings,
                  ),
                  ...buildManagedOpenClawExecutionToolConfig(
                    coworkConfig.executionMode || 'local',
                    existingTools,
                    this.getAppPluginPolicy?.().sandboxTools,
                  ),
                },
                plugins: mergeOpenClawPluginConfig(
                  applyDefaultOpenClawPluginEntries(existingPlugins, existingDefaultPluginEntries),
                  bundledExtensionEntries,
                  [...trustedInstalledExtensionIds, ...Object.keys(existingDefaultPluginEntries)],
                  availableExtensionIds,
                  Object.keys(appEntries),
                ),
                meta: minimalConfig.meta,
              },
              memoryEmbedding.search,
            ),
          );
          const mergedConfig = projectManagedOpenClawExecNotifications(mergedBrowserConfig);
          this.applyManagedRuntimeConfiguration(mergedConfig, configPath, workspaceInventory, extensionSources,
            agentRuntimeSettings, previousConfig);
          const configToWrite = withComputerControlPolicy(mergedConfig);
          return publish(configToWrite);
        }
      } catch (error) {
        return {
          ok: false,
          changed: false,
          configChanged: false,
          configPath,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    return publish(minimalConfig);
  }
}
