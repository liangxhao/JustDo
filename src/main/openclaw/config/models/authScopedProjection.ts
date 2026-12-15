import { OpenClawExtensionId } from '../../../../shared/plugins/nativeIds';
import { normalizeOpenClawProviderId, OpenClawProviderId } from '../../../../shared/providers';
import {
  buildManagedOpenClawEmbeddedAgentConfig,
  mergeAgentEntriesWithManagedMainSettings,
  mergeManagedOpenClawSubagentConfig,
} from '../agents/agentProjection';
import { projectManagedOpenClawBrowserConfig } from '../configCompatibility';
import { isRecord } from '../configShape';
import {
  applyDefaultOpenClawPluginEntries,
  mergeOpenClawPluginConfig,
  mergeOpenClawSkillConfig,
} from '../plugins/pluginProjection';
import {
  mergeManagedOpenClawToolDeny,
  mergeManagedOptionalToolPolicy,
  projectManagedOpenClawExecNotifications,
} from '../policies/executionPolicyProjection';
import {
  buildManagedOpenClawSecrets,
  BUILTIN_MODEL_SECRET_PROVIDER_ID,
  containsBuiltinMemorySearchRef,
  containsBuiltinModelRef,
} from './builtinSecretProjection';
import {
  getModelProviderId,
  providerRouteIdentity,
  rewriteProviderAliasInModel,
} from './providerProjection';
import { MANAGED_PROVIDER_SECRET_SOURCE, providerSecretIdentity } from './providerSecretFile';

/** Remove one provider without reprojecting the surrounding user configuration. */
export const projectLoggedOutOpenClawConfig = (
  existing: Record<string, unknown>,
  resolveFallback: () => string | undefined,
): Record<string, unknown> => {
  const result = { ...existing };
  const builtin = OpenClawProviderId.BuiltinModels;
  if (isRecord(existing.models) && isRecord(existing.models.providers) &&
      Object.hasOwn(existing.models.providers, builtin)) {
    const providers = { ...existing.models.providers };
    delete providers[builtin];
    const models: Record<string, unknown> = { ...existing.models, providers };
    if (Object.keys(providers).length === 0) delete models.providers;
    result.models = models;
  }
  const secretProviders = isRecord(existing.secrets) ? existing.secrets.providers : undefined;
  if (isRecord(secretProviders) && Object.hasOwn(secretProviders, BUILTIN_MODEL_SECRET_PROVIDER_ID)) {
    const secrets = buildManagedOpenClawSecrets(existing);
    if (Object.keys(secrets).length) result.secrets = secrets;
    else delete result.secrets;
  }
  if (isRecord(existing.memory) && containsBuiltinMemorySearchRef(existing.memory.search)) {
    result.memory = { ...existing.memory, search: { enabled: false } };
  }
  const projected = withoutLanguageModelReferences(result, containsBuiltinModelRef, { resolveFallback });
  const agents = isRecord(projected.agents) ? projected.agents : {};
  const defaults = isRecord(agents.defaults) ? agents.defaults : {};
  const models = isRecord(defaults.models) && Object.keys(defaults.models).some(containsBuiltinModelRef)
    ? Object.fromEntries(Object.entries(defaults.models).filter(([ref]) => !containsBuiltinModelRef(ref)))
    : undefined;
  const embeddedAgent = isRecord(defaults.embeddedAgent)
    ? buildManagedOpenClawEmbeddedAgentConfig(defaults.embeddedAgent)
    : undefined;
  if (!models && !embeddedAgent) return projected;
  return { ...projected, agents: { ...agents, defaults: {
    ...defaults, ...(models && { models }), ...(embeddedAgent && { embeddedAgent }),
  } } };
};

const withoutLanguageModelReferences = (
  config: Record<string, unknown>,
  matchesModel: (model: unknown) => boolean,
  options?: {
    resolveFallback?: () => string | undefined;
    ownsEntryModel?: (entry: Record<string, unknown>) => boolean;
  },
): Record<string, unknown> => {
  if (!isRecord(config.agents)) return config;
  const removeModel = (settings: Record<string, unknown>, fallback?: () => string | undefined) => {
    const model = settings.model;
    if (!matchesModel(model)) return settings;
    const next = { ...settings };
    if (isRecord(model)) {
      const fallbacks = Array.isArray(model.fallbacks)
        ? model.fallbacks.filter(value => typeof value === 'string' && !matchesModel(value))
        : undefined;
      if (!matchesModel(model.primary)) {
        next.model = { ...model, ...(fallbacks && { fallbacks }) };
        return next;
      }
      const [firstFallback, ...remainingFallbacks] = fallbacks ?? [];
      const primary = firstFallback ?? fallback?.();
      if (primary) {
        next.model = { ...model, primary, ...(fallbacks && { fallbacks: remainingFallbacks }) };
        return next;
      }
    } else {
      const primary = fallback?.();
      if (primary) {
        next.model = primary;
        return next;
      }
    }
    delete next.model;
    return next;
  };
  const removeAgentModels = (
    settings: Record<string, unknown>,
    fallback?: () => string | undefined,
  ) => {
    const next = removeModel(settings, fallback);
    if (!isRecord(next.subagents)) return next;
    const subagents = removeModel(next.subagents);
    return subagents === next.subagents ? next : { ...next, subagents };
  };
  const agents = { ...config.agents };
  if (isRecord(agents.defaults)) {
    agents.defaults = removeAgentModels(agents.defaults, options?.resolveFallback);
  }
  if (isRecord(agents.entries)) {
    agents.entries = Object.fromEntries(Object.entries(agents.entries).map(([id, entry]) =>
      [id, isRecord(entry) && options?.ownsEntryModel?.(entry) !== false ? removeAgentModels(entry) : entry],
    ));
  }
  return { ...config, agents };
};

export const projectRetiredLanguageProviders = (
  config: Record<string, unknown>,
  retiredIds: ReadonlySet<string>,
): Record<string, unknown> => {
  if (!retiredIds.size || !isRecord(config.models) || !isRecord(config.models.providers)) return config;
  const removedIds = new Set<string>();
  const providers = Object.fromEntries(Object.entries(config.models.providers).filter(([id, provider]) => {
    const normalized = normalizeOpenClawProviderId(id);
    if (normalized === OpenClawProviderId.BuiltinModels || !retiredIds.has(normalized) ||
        !isRecord(provider) || !providerSecretIdentity(provider.apiKey).startsWith(`${MANAGED_PROVIDER_SECRET_SOURCE}:/`)) {
      return true;
    }
    removedIds.add(normalized);
    return false;
  }));
  if (!removedIds.size) return config;
  const models: Record<string, unknown> = { ...config.models, providers };
  if (!Object.keys(providers).length) delete models.providers;
  const matchesModel = (model: unknown): boolean => typeof model === 'string'
    ? removedIds.has(normalizeOpenClawProviderId(getModelProviderId({ primary: model.trim() })))
    : isRecord(model) && (matchesModel(model.primary) ||
      (Array.isArray(model.fallbacks) && model.fallbacks.some(matchesModel)));
  return withoutLanguageModelReferences({ ...config, models }, matchesModel, {
    ownsEntryModel: entry => !isRecord(entry.runtime) || entry.runtime.type === 'embedded',
  });
};

export const buildLoginScopedOpenClawConfig = (
  existingConfig: Record<string, unknown>,
  managedConfig: Record<string, unknown>,
): Record<string, unknown> => {
  const canonicalExistingConfig = projectManagedOpenClawBrowserConfig(existingConfig);
  const existingModels = isRecord(canonicalExistingConfig.models)
    ? canonicalExistingConfig.models
    : {};
  const managedModels = isRecord(managedConfig.models) ? managedConfig.models : {};
  const managedSecrets = isRecord(managedConfig.secrets)
    ? managedConfig.secrets
    : buildManagedOpenClawSecrets(canonicalExistingConfig);
  const existingProviders = isRecord(existingModels.providers) ? existingModels.providers : {};
  const managedProviders = isRecord(managedModels.providers) ? managedModels.providers : {};
  const hasManagedBuiltinProvider = Object.prototype.hasOwnProperty.call(
    managedProviders,
    OpenClawProviderId.BuiltinModels,
  );
  const builtinProvider = managedProviders[OpenClawProviderId.BuiltinModels];
  const hasManagedBuiltinLanguageModels = isRecord(builtinProvider) &&
    Array.isArray(builtinProvider.models) && builtinProvider.models.length > 0;
  const providers = { ...existingProviders };
  delete providers[OpenClawProviderId.BuiltinModels];
  const providerAliases = new Map<string, string>();
  const matchedManagedProviderIds = new Set<string>();
  const removedManagedProviderIds = new Set<string>();
  const managedCustomProviders = Object.entries(managedProviders).filter(
    ([providerId]) => providerId !== OpenClawProviderId.BuiltinModels,
  );
  for (const [existingProviderId, existingProvider] of Object.entries(existingProviders)) {
    if (existingProviderId === OpenClawProviderId.BuiltinModels || !isRecord(existingProvider)) {
      continue;
    }
    const existingApiKey = providerSecretIdentity(existingProvider.apiKey);
    let managedMatch = managedCustomProviders.find(([managedProviderId, managedProvider]) => {
      if (matchedManagedProviderIds.has(managedProviderId)) return false;
      if (!isRecord(managedProvider)) return false;
      return providerSecretIdentity(managedProvider.apiKey) === existingApiKey;
    });
    if (!managedMatch && existingApiKey.startsWith(`${MANAGED_PROVIDER_SECRET_SOURCE}:/`)) {
      const routeIdentity = providerRouteIdentity(existingProvider);
      const routeMatches = managedCustomProviders.filter(
        ([managedProviderId, managedProvider]) =>
          !matchedManagedProviderIds.has(managedProviderId) &&
          providerRouteIdentity(managedProvider) === routeIdentity,
      );
      if (routeIdentity && routeMatches.length === 1) managedMatch = routeMatches[0];
    }
    if (!managedMatch) {
      if (existingApiKey.startsWith(`${MANAGED_PROVIDER_SECRET_SOURCE}:/`)) {
        delete providers[existingProviderId];
        removedManagedProviderIds.add(existingProviderId.toLowerCase());
      }
      continue;
    }
    const [canonicalProviderId] = managedMatch;
    matchedManagedProviderIds.add(canonicalProviderId);
    if (canonicalProviderId === existingProviderId) continue;
    delete providers[existingProviderId];
    providerAliases.set(existingProviderId.toLowerCase(), canonicalProviderId);
  }
  for (const [providerId, provider] of managedCustomProviders) {
    providers[providerId] = provider;
  }
  if (hasManagedBuiltinProvider) {
    providers[OpenClawProviderId.BuiltinModels] =
      managedProviders[OpenClawProviderId.BuiltinModels];
  }

  const existingAgents = isRecord(canonicalExistingConfig.agents)
    ? canonicalExistingConfig.agents
    : {};
  const managedAgents = isRecord(managedConfig.agents) ? managedConfig.agents : {};
  const existingSession = isRecord(canonicalExistingConfig.session)
    ? canonicalExistingConfig.session
    : {};
  const managedSession = isRecord(managedConfig.session) ? managedConfig.session : {};
  const existingTools = isRecord(canonicalExistingConfig.tools)
    ? canonicalExistingConfig.tools
    : null;
  const existingDefaults = isRecord(existingAgents.defaults) ? existingAgents.defaults : {};
  const managedDefaults = isRecord(managedAgents.defaults) ? managedAgents.defaults : {};
  const defaults: Record<string, unknown> = {
    ...existingDefaults,
    modelSelectionScope: managedDefaults.modelSelectionScope ?? 'session',
    ...(Object.prototype.hasOwnProperty.call(existingDefaults, 'model')
      ? { model: rewriteProviderAliasInModel(existingDefaults.model, providerAliases) }
      : {}),
  };
  for (const key of ['workspace', 'cwd'] as const) {
    if (typeof managedDefaults[key] === 'string') defaults[key] = managedDefaults[key];
  }
  if (Object.prototype.hasOwnProperty.call(managedDefaults, 'skipBootstrap')) {
    defaults.skipBootstrap = managedDefaults.skipBootstrap;
  }
  if (Object.prototype.hasOwnProperty.call(managedDefaults, 'thinkingDefault')) {
    defaults.thinkingDefault = managedDefaults.thinkingDefault;
  } else {
    // Main Agent thinking is JustDo-managed. Absence means the user selected
    // "Not specified", so an older explicit value must not survive the merge.
    delete defaults.thinkingDefault;
  }
  if (Object.prototype.hasOwnProperty.call(managedDefaults, 'timeoutSeconds')) {
    defaults.timeoutSeconds = managedDefaults.timeoutSeconds;
  }
  if (Object.prototype.hasOwnProperty.call(managedDefaults, 'maxConcurrent')) {
    defaults.maxConcurrent = managedDefaults.maxConcurrent;
  } else {
    delete defaults.maxConcurrent;
  }
  if (Object.prototype.hasOwnProperty.call(managedDefaults, 'subagents')) {
    defaults.subagents = mergeManagedOpenClawSubagentConfig(
      existingDefaults.subagents,
      managedDefaults.subagents,
    );
  }
  if (Object.prototype.hasOwnProperty.call(managedDefaults, 'compaction')) {
    // Compaction is application-managed. Apply the current policy on auth-only syncs.
    defaults.compaction = managedDefaults.compaction;
  }
  if (Object.prototype.hasOwnProperty.call(managedDefaults, 'systemAgent')) {
    // OpenClaw v2026.9.8 requires an explicit ambient owner when more than one
    // Agent exists. Keep native maintenance work (for example memory dreaming)
    // bound to the main Agent; JustDo user-created scheduled tasks set their
    // selected Agent explicitly.
    defaults.systemAgent = managedDefaults.systemAgent;
  }
  const managedDefaultModel = isRecord(managedDefaults.model) ? managedDefaults.model : undefined;
  const managedDefaultPrimary =
    typeof managedDefaultModel?.primary === 'string' ? managedDefaultModel.primary : '';
  const managedDefaultProviderId = managedDefaultPrimary.split('/', 1)[0];
  if (
    managedDefaultModel &&
    managedCustomProviders.some(([providerId]) => providerId === managedDefaultProviderId)
  ) {
    defaults.model = managedDefaultModel;
  }
  const existingFallbackModel =
    isRecord(defaults.model) && !containsBuiltinModelRef(defaults.model)
      ? defaults.model
      : undefined;

  if (hasManagedBuiltinLanguageModels) {
    if (
      managedDefaultPrimary.startsWith(`${OpenClawProviderId.BuiltinModels}/`) &&
      (!defaults.model || containsBuiltinModelRef(defaults.model))
    ) {
      defaults.model = managedDefaultModel;
    }
  } else {
    if (containsBuiltinModelRef(defaults.model)) {
      if (managedDefaultPrimary && !containsBuiltinModelRef(managedDefaultModel)) {
        defaults.model = managedDefaultModel;
      } else {
        delete defaults.model;
      }
    }
  }
  if (removedManagedProviderIds.has(getModelProviderId(defaults.model))) {
    if (
      managedDefaultModel &&
      Object.prototype.hasOwnProperty.call(providers, getModelProviderId(managedDefaultModel))
    ) {
      defaults.model = managedDefaultModel;
    } else {
      delete defaults.model;
    }
  }

  const existingEntries = isRecord(existingAgents.entries) ? existingAgents.entries : {};
  const managedEntries = isRecord(managedAgents.entries) ? managedAgents.entries : {};
  const agentEntries = mergeAgentEntriesWithManagedMainSettings(managedEntries, existingEntries);
  if (!hasManagedBuiltinLanguageModels) {
    for (const [id, entry] of Object.entries(agentEntries)) {
      if (!isRecord(entry) || !containsBuiltinModelRef(entry.model)) continue;
      const managedEntry = isRecord(managedEntries[id]) ? managedEntries[id] : undefined;
      const fallbackModel =
        managedEntry && isRecord(managedEntry.model) && !containsBuiltinModelRef(managedEntry.model)
          ? managedEntry.model
          : managedDefaultPrimary && !containsBuiltinModelRef(managedDefaultModel)
            ? managedDefaultModel
            : existingFallbackModel;
      const nextEntry = { ...entry };
      if (fallbackModel) {
        nextEntry.model = fallbackModel;
      } else {
        delete nextEntry.model;
      }
      agentEntries[id] = nextEntry;
    }
  }
  for (const [id, entry] of Object.entries(agentEntries)) {
    if (!isRecord(entry) || !Object.prototype.hasOwnProperty.call(entry, 'model')) continue;
    const rewrittenEntry = {
      ...entry,
      model: rewriteProviderAliasInModel(entry.model, providerAliases),
    };
    if (!removedManagedProviderIds.has(getModelProviderId(rewrittenEntry.model))) {
      agentEntries[id] = rewrittenEntry;
      continue;
    }
    const managedEntry = isRecord(managedEntries[id]) ? managedEntries[id] : undefined;
    const managedEntryModel = managedEntry?.model;
    const fallbackModel = Object.prototype.hasOwnProperty.call(
      providers,
      getModelProviderId(managedEntryModel),
    )
      ? managedEntryModel
      : Object.prototype.hasOwnProperty.call(providers, getModelProviderId(managedDefaultModel))
        ? managedDefaultModel
        : undefined;
    if (fallbackModel) {
      rewrittenEntry.model = fallbackModel;
    } else {
      delete rewrittenEntry.model;
    }
    agentEntries[id] = rewrittenEntry;
  }

  const existingMemory = isRecord(canonicalExistingConfig.memory)
    ? canonicalExistingConfig.memory
    : {};
  const managedMemory = isRecord(managedConfig.memory) ? managedConfig.memory : {};
  const existingMemorySearch = isRecord(existingMemory.search) ? existingMemory.search : undefined;
  const managedMemorySearch = isRecord(managedMemory.search) ? managedMemory.search : undefined;
  const memory = { ...existingMemory };
  if (hasManagedBuiltinProvider && managedMemorySearch) {
    memory.search = managedMemorySearch;
  } else if (
    containsBuiltinMemorySearchRef(existingMemorySearch) ||
    Object.keys(providers).length === 0
  ) {
    memory.search = { enabled: false };
  }

  const models: Record<string, unknown> = {
    ...existingModels,
    catalogRefresh: managedModels.catalogRefresh,
    ...(Object.prototype.hasOwnProperty.call(existingModels, 'mode')
      ? {}
      : { mode: managedModels.mode }),
    providers,
  };
  if (Object.keys(providers).length === 0) {
    delete models.providers;
  }

  const managedPluginEntries = isRecord(managedConfig.plugins) && isRecord(managedConfig.plugins.entries)
    ? managedConfig.plugins.entries
    : {};
  const browserProviderId = OpenClawExtensionId.BROWSER_CONTROL;
  const browserProviderEntry = managedPluginEntries[browserProviderId];
  const existingPlugins = isRecord(canonicalExistingConfig.plugins) ? canonicalExistingConfig.plugins : {};
  const pluginsWithDefaults = isRecord(browserProviderEntry)
    ? applyDefaultOpenClawPluginEntries(existingPlugins, { [browserProviderId]: browserProviderEntry })
    : existingPlugins;
  const authManagedPlugins = Object.fromEntries([
    OpenClawExtensionId.RUNTIME_SERVICES,
    OpenClawExtensionId.BROWSER,
  ].flatMap(id => {
    const entry = managedPluginEntries[id];
    return isRecord(entry) ? [[id, entry]] : [];
  }));

  const result: Record<string, unknown> = {
    ...canonicalExistingConfig,
    skills: mergeOpenClawSkillConfig(
      isRecord(canonicalExistingConfig.skills) ? canonicalExistingConfig.skills : {},
      {},
    ),
    secrets: managedSecrets,
    ...(Object.keys(authManagedPlugins).length
      ? {
          plugins: mergeOpenClawPluginConfig(
            pluginsWithDefaults,
            authManagedPlugins,
          ),
        }
      : {}),
    models,
    agents: {
      ...existingAgents,
      ownership: 'explicit',
      defaults,
      entries: agentEntries,
    },
    memory,
    transcripts: { enabled: false },
    session: {
      ...existingSession,
      ...managedSession,
    },
    tools: {
      ...existingTools,
      ...mergeManagedOptionalToolPolicy(existingTools),
      deny: mergeManagedOpenClawToolDeny(existingTools),
      ...(isRecord(managedConfig.tools) && isRecord(managedConfig.tools.codeMode)
        ? {
            codeMode: {
              ...(isRecord(existingTools?.codeMode) ? existingTools.codeMode : {}),
              ...managedConfig.tools.codeMode,
            },
          }
        : {}),
      swarm: {
        ...(isRecord(existingTools?.swarm) ? existingTools.swarm : {}),
        ...(isRecord(managedConfig.tools) && isRecord(managedConfig.tools.swarm)
          ? managedConfig.tools.swarm
          : {}),
      },
    },
    ...(isRecord(managedConfig.meta) ? { meta: managedConfig.meta } : {}),
  };
  if (Object.keys(managedSecrets).length === 0) {
    delete result.secrets;
  }
  return projectManagedOpenClawExecNotifications(result);
};
