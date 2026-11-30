import fs from 'node:fs';

import JSON5 from 'json5';

import {
  AuthType,
  isReservedOpenClawProviderId,
  normalizeOpenClawProviderId,
  OpenClawApi,
} from '../../../../shared/providers';
import { OpenAiCompatibleMediaConfigProviderIds } from '../../../../shared/providers/mediaGenerationModels';
import { isRecord } from '../configShape';
import { MANAGED_PROVIDER_SECRET_SOURCE } from './providerSecretFile';

export type NativeLanguageProvider = {
  providerId: string;
  configKey: string;
  models: readonly { id: string }[];
  /** Native source row. It contains the literal credential and must stay in Main. */
  config: Record<string, unknown>;
};

const mediaProviderIds = new Set<string>(Object.values(OpenAiCompatibleMediaConfigProviderIds));
const authenticationHeaderNames = new Set(['authorization', 'api-key', 'x-api-key']);

const hasAuthenticationHeader = (headers: unknown): boolean =>
  isRecord(headers) && Object.keys(headers).some(name => authenticationHeaderNames.has(name.toLowerCase()));

const usesDefaultRequestAuth = ({ request, headers }: Record<string, unknown>): boolean => {
  if (hasAuthenticationHeader(headers)) return false;
  if (request === undefined) return true;
  if (!isRecord(request) || hasAuthenticationHeader(request.headers)) return false;
  const auth = request.auth;
  return auth === undefined || (isRecord(auth) && auth.mode === 'provider-default');
};

/** Recognize direct native chat routes, preserving their source rows verbatim. */
export function collectNativeLanguageProviders(
  config: unknown,
  managedProviderIds: ReadonlySet<string> = new Set(),
): ReadonlyMap<string, NativeLanguageProvider> {
  const result = new Map<string, NativeLanguageProvider>();
  if (!isRecord(config) || !isRecord(config.models) || !isRecord(config.models.providers)) return result;

  const providers = config.models.providers;
  const providerIds = Object.keys(providers).map(normalizeOpenClawProviderId);
  const excludedIds = new Set([
    ...[...managedProviderIds].map(normalizeOpenClawProviderId),
    ...providerIds.filter((id, index) => providerIds.indexOf(id) !== index),
  ]);
  for (const [configKey, provider] of Object.entries(providers)) {
    const providerId = normalizeOpenClawProviderId(configKey);
    if (!/^[a-z0-9][a-z0-9_. -]*$/.test(providerId) || configKey.trim() !== configKey || excludedIds.has(providerId) ||
        isReservedOpenClawProviderId(providerId) || mediaProviderIds.has(providerId) || !isRecord(provider)) continue;
    if ((provider.api !== undefined && provider.api !== OpenClawApi.OpenAICompletions) ||
        (provider.auth !== undefined && provider.auth !== AuthType.ApiKey) ||
        provider.localService !== undefined || provider.agentRuntime !== undefined || !usesDefaultRequestAuth(provider) ||
        typeof provider.apiKey !== 'string' || !provider.apiKey.trim() || provider.apiKey.includes('${') ||
        provider.apiKey.startsWith(`${MANAGED_PROVIDER_SECRET_SOURCE}:/`) ||
        typeof provider.baseUrl !== 'string' || provider.baseUrl.includes('${') ||
        !Array.isArray(provider.models) || !provider.models.length) continue;
    let url: URL;
    try { url = new URL(provider.baseUrl); } catch { continue; }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) continue;

    const models = provider.models as unknown[];
    const validModels = models.filter((model): model is Record<string, unknown> & { id: string } =>
      isRecord(model) && typeof model.id === 'string' && !!model.id.trim() && model.id.trim() === model.id &&
      (model.api === undefined ? provider.api : model.api) === OpenClawApi.OpenAICompletions &&
      model.agentRuntime === undefined && usesDefaultRequestAuth(model),
    ).map(({ id }) => ({ id }));
    if (validModels.length !== models.length) continue;
    if (new Set(validModels.map(model => model.id)).size !== validModels.length) continue;
    result.set(providerId, { providerId, configKey, models: validModels, config: provider });
  }
  return result;
}

export function readNativeLanguageProviders(
  configPath: string,
  managedProviderIds?: ReadonlySet<string>,
): ReadonlyMap<string, NativeLanguageProvider> {
  try {
    return collectNativeLanguageProviders(JSON5.parse(fs.readFileSync(configPath, 'utf8')), managedProviderIds);
  } catch {
    return new Map();
  }
}

/** Model IDs may contain slashes; the first component is always the provider ID. */
export function resolveNativeLanguageModelReference(
  model: unknown,
  providers: ReadonlyMap<string, NativeLanguageProvider>,
): string | undefined {
  const reference = isRecord(model) ? model.primary : model;
  if (typeof reference !== 'string') return;
  const separator = reference.indexOf('/');
  if (separator <= 0) return;
  const providerId = normalizeOpenClawProviderId(reference.slice(0, separator));
  const modelId = reference.slice(separator + 1);
  if (providers.get(providerId)?.models.some(entry => entry.id === modelId)) return `${providerId}/${modelId}`;
}
