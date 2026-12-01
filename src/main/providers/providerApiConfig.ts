import {
  getEffectiveCustomProviderDisplayName,
  isJustDoCustomProviderKey,
  normalizeOpenClawProviderId,
  ProviderName,
  validateCustomProviderDisplayName,
} from '../../shared/providers';
import {
  type ConfiguredProviderModel,
  isModelThinking,
  OMIT_MODEL_THINKING,
  validateModelRequestBody,
} from '../../shared/providers/modelDiscovery';
import { normalizeModelProviderHeaders } from '../../shared/providers/modelProviderHeaders';
import type { CoworkApiConfig } from '../cowork/coworkConfigStore';
import type { SqliteStore } from '../data/sqliteStore';
import {
  BUILTIN_MODEL_AUTHORIZATION_PLACEHOLDER,
  getActiveBuiltinModelCredential,
} from './builtinModelCredential';

type ProviderModel = Omit<ConfiguredProviderModel, 'name'> & { name?: string };

type ProviderConfig = {
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  headers?: Record<string, string>;
  apiFormat?: 'openai';
  models?: ProviderModel[];
  embeddingModels?: ProviderModel[];
  displayName?: unknown;
};

type AppConfig = {
  model?: {
    defaultModel?: string;
    defaultModelProvider?: string;
  };
  providers?: Record<string, ProviderConfig>;
};

const resolveCustomProviderHeaders = (
  providerName: string,
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined => {
  if (providerName === 'builtin_models') return undefined;
  const normalized = normalizeModelProviderHeaders(headers);
  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

export type ApiConfigResolution = {
  config: CoworkApiConfig | null;
  error?: string;
  providerMetadata?: {
    providerName: string;
    supportsImage?: boolean;
    modelName?: string;
    displayName?: string;
    contextLength?: number;
    maxTokens?: number;
  };
};

let storeGetter: (() => SqliteStore | null) | null = null;
let lastLoggedProviderSignature: string | null = null;

const isProviderModelEnabled = (model: ProviderModel): boolean => model.enabled !== false;

const trimOptionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

export function setStoreGetter(getter: () => SqliteStore | null): void {
  storeGetter = getter;
}

const getStore = (): SqliteStore | null => storeGetter?.() ?? null;

type MatchedProvider = {
  providerName: string;
  providerConfig: ProviderConfig;
  modelId: string;
  baseURL: string;
  supportsImage?: boolean;
  modelName?: string;
  contextLength?: number;
  maxTokens?: number;
};

const resolveProviderApiKey = (providerName: string, providerConfig: ProviderConfig): string =>
  providerName === ProviderName.BuiltinModels
    ? getActiveBuiltinModelCredential()
      ? BUILTIN_MODEL_AUTHORIZATION_PLACEHOLDER
      : ''
    : providerConfig.apiKey?.trim() || '';

const providerCredentialError = (providerName: string): string =>
  providerName === ProviderName.BuiltinModels
    ? 'Built-in model authentication is unavailable.'
    : `Provider ${providerName} requires API key.`;

function resolveMatchedProvider(appConfig: AppConfig): {
  matched: MatchedProvider | null;
  error?: string;
} {
  const providers = appConfig.providers ?? {};

  const resolveFallbackModel = (): {
    providerName: string;
    providerConfig: ProviderConfig;
    modelId: string;
  } | null => {
    for (const [providerName, providerConfig] of Object.entries(providers)) {
      if (
        !providerConfig?.enabled ||
        !providerConfig.models?.length ||
        !resolveProviderApiKey(providerName, providerConfig)
      ) {
        continue;
      }
      const fallbackModel = providerConfig.models.find(
        model => isProviderModelEnabled(model) && model.id?.trim(),
      );
      if (fallbackModel) {
        return {
          providerName,
          providerConfig,
          modelId: fallbackModel.id.trim(),
        };
      }
    }
    return null;
  };

  const configuredModelId = appConfig.model?.defaultModel?.trim();
  let modelId = configuredModelId || '';
  if (!modelId) {
    const fallback = resolveFallbackModel();
    if (!fallback) {
      return { matched: null, error: 'No available model configured in enabled providers.' };
    }
    modelId = fallback.modelId;
  }

  let providerEntry: [string, ProviderConfig] | undefined;
  const preferredProviderName = appConfig.model?.defaultModelProvider?.trim();

  if (preferredProviderName) {
    const preferredProvider = providers[preferredProviderName];
    if (
      preferredProvider?.enabled &&
      resolveProviderApiKey(preferredProviderName, preferredProvider) &&
      preferredProvider.models?.some(model => isProviderModelEnabled(model) && model.id === modelId)
    ) {
      providerEntry = [preferredProviderName, preferredProvider];
    }
  }

  providerEntry ??= Object.entries(providers).find(([providerName, provider]) => {
    return (
      !!provider?.enabled &&
      Boolean(resolveProviderApiKey(providerName, provider)) &&
      !!provider.models?.some(model => isProviderModelEnabled(model) && model.id === modelId)
    );
  });

  if (!providerEntry) {
    const fallback = resolveFallbackModel();
    if (!fallback) {
      const unavailableProviderName = Object.entries(providers).find(
        ([, provider]) =>
          provider?.enabled &&
          provider.models?.some(model => isProviderModelEnabled(model) && model.id === modelId),
      )?.[0];
      if (unavailableProviderName) {
        return {
          matched: null,
          error: providerCredentialError(unavailableProviderName),
        };
      }
      return { matched: null, error: `No enabled provider found for model: ${modelId}` };
    }
    modelId = fallback.modelId;
    providerEntry = [fallback.providerName, fallback.providerConfig];
  }

  const [providerName, providerConfig] = providerEntry;
  const baseURL = providerConfig.baseUrl?.trim();
  if (!baseURL) {
    return { matched: null, error: `Provider ${providerName} is missing base URL.` };
  }

  if (!resolveProviderApiKey(providerName, providerConfig)) {
    return { matched: null, error: providerCredentialError(providerName) };
  }

  const matchedModel = providerConfig.models?.find(
    model => isProviderModelEnabled(model) && model.id === modelId,
  );

  return {
    matched: {
      providerName,
      providerConfig,
      modelId,
      baseURL,
      supportsImage: matchedModel?.supportsImage,
      modelName: matchedModel?.name,
      contextLength: matchedModel?.contextLength,
      maxTokens: matchedModel?.maxTokens,
    },
  };
}

export function resolveCurrentApiConfig(): ApiConfigResolution {
  const sqliteStore = getStore();
  if (!sqliteStore) {
    return { config: null, error: 'Store is not initialized.' };
  }

  const appConfig = sqliteStore.get<AppConfig>('app_config');
  if (!appConfig) {
    return { config: null, error: 'Application config not found.' };
  }

  const { matched, error } = resolveMatchedProvider(appConfig);
  if (!matched) {
    return { config: null, error };
  }

  const effectiveApiKey = resolveProviderApiKey(matched.providerName, matched.providerConfig);
  const headers = resolveCustomProviderHeaders(
    matched.providerName,
    matched.providerConfig.headers,
  );

  return {
    config: {
      apiKey: effectiveApiKey,
      baseURL: matched.baseURL,
      model: matched.modelId,
      ...(headers ? { headers } : {}),
      apiType: 'openai',
    },
    providerMetadata: {
      providerName: matched.providerName,
      supportsImage: matched.supportsImage,
      modelName: matched.modelName,
      displayName: trimOptionalString(matched.providerConfig.displayName),
      contextLength: matched.contextLength,
      maxTokens: matched.maxTokens,
    },
  };
}

export function resolveRendererApiConfig(): ApiConfigResolution {
  const resolution = resolveCurrentApiConfig();
  if (
    !resolution.config ||
    resolution.providerMetadata?.providerName !== ProviderName.BuiltinModels
  ) {
    return resolution;
  }
  return {
    ...resolution,
    config: {
      ...resolution.config,
      apiKey: '',
    },
  };
}

export function resolveRawApiConfig(): ApiConfigResolution {
  const sqliteStore = getStore();
  if (!sqliteStore) {
    console.debug('[ProviderApiConfig] resolveRawApiConfig: store is not initialized');
    return { config: null, error: 'Store is not initialized.' };
  }
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  if (!appConfig) {
    console.debug('[ProviderApiConfig] resolveRawApiConfig: app_config not found in store');
    return { config: null, error: 'Application config not found.' };
  }

  const { matched, error } = resolveMatchedProvider(appConfig);
  if (!matched) {
    const providerKeys = Object.keys(appConfig.providers ?? {});
    const defaultModel = appConfig.model?.defaultModel;
    const defaultProvider = appConfig.model?.defaultModelProvider;
    console.debug(
      `[ProviderApiConfig] resolveRawApiConfig: no matched provider, error=${error}, providers=[${providerKeys.join(',')}], defaultModel=${defaultModel}, defaultProvider=${defaultProvider}`,
    );
    return { config: null, error };
  }

  const effectiveApiKey = resolveProviderApiKey(matched.providerName, matched.providerConfig);
  const headers = resolveCustomProviderHeaders(
    matched.providerName,
    matched.providerConfig.headers,
  );
  const providerSignature = `${matched.providerName}:${matched.modelId}:${matched.providerConfig.apiFormat ?? 'unknown'}`;
  if (providerSignature !== lastLoggedProviderSignature) {
    lastLoggedProviderSignature = providerSignature;
    console.debug(
      `[ProviderApiConfig] resolved provider=${matched.providerName} model=${matched.modelId} apiFormat=${matched.providerConfig.apiFormat ?? 'unknown'}`,
    );
  }

  return {
    config: {
      apiKey: effectiveApiKey,
      baseURL: matched.baseURL,
      model: matched.modelId,
      ...(headers ? { headers } : {}),
      apiType: 'openai',
    },
    providerMetadata: {
      providerName: matched.providerName,
      supportsImage: matched.supportsImage,
      modelName: matched.modelName,
      displayName: trimOptionalString(matched.providerConfig.displayName),
      contextLength: matched.contextLength,
      maxTokens: matched.maxTokens,
    },
  };
}

export type ProviderManagedSecretValues = Record<
  string,
  { apiKey: string; headers: Record<string, string> }
>;

// OpenClaw looks up the canonical key, then falls back to the literal provider/model key.
export const modelRequestParamsKey = (provider: string, id: string): string => {
  const model = id.trim();
  return model.toLowerCase().startsWith(`${provider}/`) ? model : `${provider}/${model}`;
};

export const findModelRequestParamsConflict = (
  provider: string,
  ids: readonly string[],
  id: string,
  key = modelRequestParamsKey(provider, id),
): string | undefined => ids.find(other => other !== id &&
    (modelRequestParamsKey(provider, other) === key || `${provider}/${other.trim()}` === key));

export function validateProviderModelRequestOptions(
  providers: unknown,
): { key: string; params?: Record<string, string> } | undefined {
  if (!providers || typeof providers !== 'object') return;
  for (const [provider, config] of Object.entries(providers)) {
    if (!isJustDoCustomProviderKey(provider) || !Array.isArray(config?.models)) continue;
    const models: ProviderModel[] = config.models.filter(Boolean);
    for (const { requestBody } of models) {
      if (requestBody === undefined) continue;
      const result = validateModelRequestBody(requestBody);
      if (result.ok === false) {
        return result.field !== undefined
          ? { key: 'modelRequestBodyManagedField', params: { field: result.field } }
          : { key: 'modelRequestBodyInvalid' };
      }
    }
    const enabledModels = models.filter(isProviderModelEnabled);
    const withRequestParams = enabledModels.filter(model => typeof model.id === 'string' && model.id.trim() && (
      (isModelThinking(model.thinking) && model.thinking !== OMIT_MODEL_THINKING) ||
      (model.requestBody && Object.keys(model.requestBody).length > 0)
    ));
    if (!config.enabled || withRequestParams.length === 0) continue;
    const name = getEffectiveCustomProviderDisplayName(provider, config.displayName);
    const providerId = normalizeOpenClawProviderId(name);
    const embeddingModels: ProviderModel[] = Array.isArray(config.embeddingModels) ? config.embeddingModels : [];
    const enabledIds = [...enabledModels, ...embeddingModels].flatMap(model =>
      typeof model?.id === 'string' && model.id.trim() ? [model.id] : [],
    );
    for (const { id } of withRequestParams) {
      const other = findModelRequestParamsConflict(providerId, enabledIds, id);
      if (other !== undefined) return {
        key: 'conflictingModelRequestIds',
        params: { provider: name, model: id, other },
      };
    }
  }
}

export function resolveAllProviderSecrets(): ProviderManagedSecretValues {
  const result: ProviderManagedSecretValues = {};
  const sqliteStore = getStore();
  if (!sqliteStore) return result;
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  const providers = appConfig?.providers ?? {};

  for (const [providerName, providerConfig] of Object.entries(providers)) {
    if (!providerConfig?.enabled) continue;
    if (providerName === ProviderName.BuiltinModels) continue;
    const apiKey = resolveProviderApiKey(providerName, providerConfig);
    if (!apiKey) continue;
    const providerId = isJustDoCustomProviderKey(providerName)
      ? normalizeOpenClawProviderId(
          getEffectiveCustomProviderDisplayName(providerName, providerConfig.displayName),
        )
      : providerName;
    result[providerId] = {
      apiKey,
      headers: normalizeModelProviderHeaders(providerConfig.headers),
    };
  }

  return result;
}

export type ProviderRawConfig = {
  providerName: string;
  baseURL: string;
  apiKey: string;
  headers?: Record<string, string>;
  apiType: 'openai';
  models: ProviderModel[];
  embeddingModels: ProviderModel[];
  displayName?: string;
};

export type ConfiguredOpenClawProviderNameValidation =
  | { ok: true }
  | {
      ok: false;
      providerKey: string;
      displayName: string;
      reason: 'reserved' | 'format' | 'duplicate';
    };

export function validateConfiguredOpenClawProviderNames(): ConfiguredOpenClawProviderNameValidation {
  const sqliteStore = getStore();
  if (!sqliteStore) return { ok: true };
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  const providers = appConfig?.providers ?? {};
  const seenProviderIds = new Set<string>();

  for (const [providerKey, providerConfig] of Object.entries(providers)) {
    if (!providerConfig?.enabled || !isJustDoCustomProviderKey(providerKey)) continue;

    if (
      providerConfig.displayName !== undefined &&
      typeof providerConfig.displayName !== 'string'
    ) {
      return {
        ok: false,
        providerKey,
        displayName: getEffectiveCustomProviderDisplayName(providerKey),
        reason: 'format',
      };
    }

    const displayName = getEffectiveCustomProviderDisplayName(
      providerKey,
      providerConfig.displayName,
    );
    const validation = validateCustomProviderDisplayName(displayName);
    if (validation.valid === false) {
      return {
        ok: false,
        providerKey,
        displayName,
        reason: validation.reason,
      };
    }

    const providerId = normalizeOpenClawProviderId(displayName);
    if (seenProviderIds.has(providerId)) {
      return {
        ok: false,
        providerKey,
        displayName,
        reason: 'duplicate',
      };
    }
    seenProviderIds.add(providerId);
  }

  return { ok: true };
}

export function resolveAllEnabledProviderConfigs(): ProviderRawConfig[] {
  const sqliteStore = getStore();
  if (!sqliteStore) return [];
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  const providers = appConfig?.providers ?? {};

  const result: ProviderRawConfig[] = [];

  for (const [providerName, providerConfig] of Object.entries(providers)) {
    if (!providerConfig?.enabled) continue;

    const apiKey = resolveProviderApiKey(providerName, providerConfig);
    if (!apiKey) continue;

    const baseURL = providerConfig.baseUrl?.trim() || '';
    if (!baseURL) continue;

    const models = (providerConfig.models ?? []).filter(
      model => isProviderModelEnabled(model) && model.id?.trim(),
    );
    const embeddingModels = (providerConfig.embeddingModels ?? []).filter(model =>
      model.id?.trim(),
    );
    if (models.length === 0 && embeddingModels.length === 0) continue;

    const headers = resolveCustomProviderHeaders(providerName, providerConfig.headers);
    result.push({
      providerName,
      baseURL,
      apiKey: apiKey || 'sk-justdo-local',
      ...(headers ? { headers } : {}),
      apiType: 'openai',
      models,
      embeddingModels,
      displayName: trimOptionalString(providerConfig.displayName),
    });
  }

  return result;
}

export function getProviderDisplayNameMap(): Record<string, string> {
  const sqliteStore = getStore();
  if (!sqliteStore) return {};
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  const providers = appConfig?.providers ?? {};

  return Object.fromEntries(
    Object.entries(providers)
      .filter(
        ([providerKey, providerConfig]) =>
          providerConfig?.enabled && isJustDoCustomProviderKey(providerKey),
      )
      .map(([providerKey, providerConfig]) => [
        providerKey,
        getEffectiveCustomProviderDisplayName(providerKey, providerConfig.displayName),
      ]),
  );
}
