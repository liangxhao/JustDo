import { createHash } from 'node:crypto';

import { OpenClawExtensionId } from '../../../../shared/plugins/nativeIds';
import { OpenClawApi, OpenClawProviderId, ProviderName } from '../../../../shared/providers';
import { normalizeEmbeddingModelBaseUrl } from '../../../../shared/providers/embeddingModels';
import { OPENAI_REQUEST_USER_AGENT } from '../../../../shared/providers/modelRequestHeaders';
import { saveExtensionSecrets } from '../../../plugins/extensions/extensionSecretFile';
import type { ProviderRawConfig } from '../../../providers/providerApiConfig';
import { isRecord } from '../configShape';
import { containsBuiltinCredentialRef } from './builtinSecretProjection';
import {
  buildBuiltinMemorySearchConfig,
  type ManagedMemorySearchConfig,
  type OpenClawProviderSelection,
  withMemorySearch,
} from './providerProjection';

type MemoryEmbeddingConfiguration = {
  search: ManagedMemorySearchConfig;
  explicit: boolean;
  apiKey?: string;
};

export function resolveMemoryEmbeddingConfig(
  category: unknown,
  providers: ProviderRawConfig[],
): MemoryEmbeddingConfiguration {
  const settings = isRecord(category) ? category : undefined;
  if (category !== undefined && !settings) throw new Error('Invalid embedding category.');
  const selection = settings?.defaultSelection;
  if (selection === undefined) {
    return { explicit: false, search: buildBuiltinMemorySearchConfig(providers) };
  }
  if (selection === null) return { explicit: true, search: { enabled: false } };
  if (
    !isRecord(selection) ||
    typeof selection.providerId !== 'string' || !selection.providerId.trim() ||
    typeof selection.modelId !== 'string' || !selection.modelId.trim()
  ) {
    throw new Error('Invalid embedding model selection.');
  }
  const { providerId, modelId } = selection;
  if (providerId === ProviderName.BuiltinModels) {
    return { explicit: true, search: buildBuiltinMemorySearchConfig(providers, modelId) };
  }
  const customProviders = settings?.providers;
  const provider = isRecord(customProviders) && Object.hasOwn(customProviders, providerId)
    ? customProviders[providerId]
    : undefined;
  if (!isRecord(provider) || !Array.isArray(provider.models) ||
      !provider.models.some(model => isRecord(model) && model.id === modelId)) {
    return { explicit: true, search: { enabled: false } };
  }
  const baseUrl = typeof provider.baseUrl === 'string' && normalizeEmbeddingModelBaseUrl(provider.baseUrl);
  const apiKey = provider.apiKey ?? '';
  if (!baseUrl || typeof apiKey !== 'string' || /[\r\n]/.test(apiKey)) {
    throw new Error('Invalid embedding model connection.');
  }
  return {
    explicit: true,
    apiKey: apiKey.trim(),
    search: {
      enabled: true,
      provider: OpenClawExtensionId.RUNTIME_SERVICES,
      model: modelId,
      remote: { baseUrl, headers: { 'User-Agent': OPENAI_REQUEST_USER_AGENT } },
    },
  };
}

export function applyExplicitMemoryEmbeddingConfig(
  config: Record<string, unknown>,
  { explicit, search, apiKey }: MemoryEmbeddingConfiguration,
  stateDir: string,
): { config: Record<string, unknown>; secretsChanged: boolean } {
  if (!explicit) return { config, secretsChanged: false };
  const next = withMemorySearch(config, search);
  if (!search.enabled || !apiKey) return { config: next, secretsChanged: false };

  // Stage a separate credential when the connection changes. A failed publication
  // cannot change the credential resolved by the previous native configuration.
  const connection = createHash('sha256').update(JSON.stringify([search.remote.baseUrl, apiKey])).digest('hex');
  const slot = `memoryEmbedding.${connection}.apiKey`;
  const secrets = saveExtensionSecrets(next, stateDir, OpenClawExtensionId.RUNTIME_SERVICES, { [slot]: apiKey });
  return {
    config: withMemorySearch(next, {
      ...search,
      remote: { ...search.remote, apiKey: secrets.references[slot] },
    }),
    secretsChanged: secrets.changed,
  };
}

type BuiltinMemoryProviderConnection = Pick<
  OpenClawProviderSelection['providerConfig'], 'baseUrl' | 'api' | 'apiKey'
> & { models: [] };

export function buildBuiltinMemoryProviderConnection(
  search: ManagedMemorySearchConfig,
): BuiltinMemoryProviderConnection | undefined {
  if (!search.enabled || !containsBuiltinCredentialRef(search.remote.apiKey)) return;
  // Runtime Services needs the built-in route and credential to authenticate
  // even when the server advertises no language models.
  return {
    baseUrl: search.remote.baseUrl,
    api: OpenClawApi.OpenAICompletions,
    apiKey: search.remote.apiKey,
    models: [],
  };
}

export function addBuiltinMemoryProvider(
  config: Record<string, unknown>,
  search: ManagedMemorySearchConfig,
  connection: BuiltinMemoryProviderConnection,
): Record<string, unknown> {
  const models = isRecord(config.models) ? config.models : {};
  const providers = isRecord(models.providers) ? models.providers : {};
  return withMemorySearch({
    ...config,
    models: {
      ...models,
      providers: { ...providers, [OpenClawProviderId.BuiltinModels]: connection },
    },
  }, search);
}
