import {
  normalizeOpenClawProviderId,
  ProviderName,
  validateCustomProviderDisplayName,
} from '@shared/providers';
import {
  type EmbeddingModelSelection,
  normalizeEmbeddingModelBaseUrl,
} from '@shared/providers/embeddingModels';
import {
  findNativeVideoProvider,
  isNativeVideoModelSupported,
} from '@shared/providers/nativeVideoProviders';
import {
  isOnlineSpeechBindingEndpointValid,
  isOnlineSpeechModelKind,
  parseOnlineSpeechModelBindings,
  parseOnlineSpeechModelParameters,
  parseOnlineSpeechProviderProtocol,
} from '@shared/speech/onlineSpeechModels';

import type { AppConfig } from '@/app/config';
import { i18nService } from '@/services/i18n';

import {
  type NonLanguageModelKind,
  normalizeNonLanguageModelBaseUrl,
} from './nonLanguageModelUrls';
import { assertNoRetiredSpeechProfile } from './retiredSpeechConfiguration';

export type NonLanguageModelProviders = NonNullable<AppConfig['onlineModelProviders']>;
export type NonLanguageModelCategory = NonNullable<NonLanguageModelProviders[NonLanguageModelKind]>;

export const NON_LANGUAGE_MODEL_KINDS: readonly NonLanguageModelKind[] = [
  'embedding',
  'speech-recognition',
  'speech-synthesis',
  'realtime-voice',
  'image',
  'video',
  'decision',
];

export const createEmptyNonLanguageModelCategory = (): NonLanguageModelCategory => ({
  providers: {},
});

export const normalizeNonLanguageModelCategory = (
  kind: NonLanguageModelKind,
  category: NonLanguageModelCategory,
): NonLanguageModelCategory => {
  assertNoRetiredSpeechProfile(category);
  for (const provider of Object.values(category.providers)) {
    assertNoRetiredSpeechProfile(provider);
    for (const model of provider.models) {
      assertNoRetiredSpeechProfile(model);
      model.voices?.forEach(assertNoRetiredSpeechProfile);
      model.bindings?.forEach(assertNoRetiredSpeechProfile);
    }
  }
  if (kind === 'video') return category;
  const supportsCatalogDefault = kind === 'image' || kind === 'decision';
  const defaultProviderId =
    supportsCatalogDefault &&
    category.defaultProviderId &&
    category.providers[category.defaultProviderId]
      ? category.defaultProviderId
      : undefined;
  return {
    providers: Object.fromEntries(
      Object.entries(category.providers).map(([id, provider]) => {
        const protocol = isOnlineSpeechModelKind(kind)
          ? parseOnlineSpeechProviderProtocol(provider, kind)
          : undefined;
        return [
          id,
          supportsCatalogDefault
            ? {
                ...provider,
                baseUrl: normalizeNonLanguageModelBaseUrl(kind, provider.baseUrl),
              }
            : {
                displayName: provider.displayName,
                ...(protocol ?? {}),
                baseUrl: normalizeNonLanguageModelBaseUrl(kind, provider.baseUrl, protocol),
                apiKey: provider.apiKey,
                models: provider.models.map(model => ({
                  id: model.id,
                  name: model.name,
                  ...(isOnlineSpeechModelKind(kind)
                    ? parseOnlineSpeechModelParameters(model, protocol)
                    : {}),
                  ...((kind === 'speech-synthesis' || kind === 'realtime-voice') &&
                  model.voices?.length
                    ? { voices: model.voices }
                    : {}),
                  ...(isOnlineSpeechModelKind(kind) && model.bindings !== undefined
                    ? { bindings: parseOnlineSpeechModelBindings(model.bindings, kind) }
                    : {}),
                })),
              },
        ];
      }),
    ),
    ...(defaultProviderId ? { defaultProviderId } : {}),
    ...(kind === 'embedding' && category.defaultSelection !== undefined
      ? { defaultSelection: category.defaultSelection }
      : {}),
  };
};

export const hasNonLanguageModelDefaultChanges = (
  current: NonLanguageModelProviders,
  draft: NonLanguageModelProviders,
): boolean => {
  const selectionSignature = (category: NonLanguageModelCategory | undefined): string =>
    category?.defaultProviderId
      ? JSON.stringify([
          category.defaultProviderId,
          category.providers[category.defaultProviderId]?.defaultModel ?? '',
        ])
      : '';
  const embeddingSelectionSignature = (selection: EmbeddingModelSelection | null | undefined) =>
    selection ? JSON.stringify([selection.providerId, selection.modelId]) : selection;
  return (
    embeddingSelectionSignature(current.embedding?.defaultSelection) !==
      embeddingSelectionSignature(draft.embedding?.defaultSelection) ||
    (['decision', 'image', 'video'] as const).some(
      kind => selectionSignature(current[kind]) !== selectionSignature(draft[kind]),
    )
  );
};

export const getNonLanguageModelProviderNameError = (
  category: NonLanguageModelCategory,
  name: string,
  providerId?: string,
): string => {
  if (!name.trim()) return i18nService.t('customModelProviderNameRequired');
  const nameValidation = validateCustomProviderDisplayName(name);
  if (!nameValidation.valid) {
    return i18nService.t(
      nameValidation.reason === 'reserved' ? 'providerNameReserved' : 'providerNameInvalid',
    );
  }
  const normalizedName = normalizeOpenClawProviderId(name);
  const duplicateName = Object.entries(category.providers).some(
    ([id, candidate]) =>
      id !== providerId && normalizeOpenClawProviderId(candidate.displayName) === normalizedName,
  );
  if (duplicateName) return i18nService.t('providerNameExists');
  return '';
};

const getProviderValidationError = (
  kind: NonLanguageModelKind,
  category: NonLanguageModelCategory,
  providerId: string,
): string => {
  const provider = category.providers[providerId];
  const nameError = getNonLanguageModelProviderNameError(
    category,
    provider?.displayName ?? '',
    providerId,
  );
  if (nameError) return nameError;
  let speechProtocol: ReturnType<typeof parseOnlineSpeechProviderProtocol>;
  try {
    speechProtocol = isOnlineSpeechModelKind(kind)
      ? parseOnlineSpeechProviderProtocol(provider, kind)
      : undefined;
  } catch {
    return i18nService.t('speechBindingInvalid');
  }
  try {
    const baseUrl =
      kind === 'embedding'
        ? normalizeEmbeddingModelBaseUrl(provider.baseUrl)
        : normalizeNonLanguageModelBaseUrl(kind, provider.baseUrl, speechProtocol);
    const url = new URL(baseUrl ?? '');
    const protocols =
      kind === 'speech-recognition' || kind === 'realtime-voice'
        ? ['http:', 'https:', 'ws:', 'wss:']
        : ['http:', 'https:'];
    if (!protocols.includes(url.protocol) || url.username || url.password) throw new Error();
  } catch {
    return i18nService.t('customModelProviderUrlInvalid');
  }
  if (isOnlineSpeechModelKind(kind)) {
    try {
      const protocol = speechProtocol;
      if (
        protocol &&
        !isOnlineSpeechBindingEndpointValid(provider, { id: 'provider', ...protocol })
      )
        throw new Error('Invalid speech endpoint.');
      provider.models.forEach(model => {
        const bindings = parseOnlineSpeechModelBindings(model.bindings, kind);
        parseOnlineSpeechModelParameters(model, protocol);
        if (
          !protocol &&
          bindings?.some(binding => !isOnlineSpeechBindingEndpointValid(provider, binding))
        )
          throw new Error('Invalid speech endpoint.');
      });
    } catch {
      return i18nService.t('speechBindingInvalid');
    }
  }
  if (kind === 'decision' && !provider.apiKey.trim())
    return i18nService.t('decisionApiKeyRequired');
  if (
    kind === 'decision' &&
    provider.models.some(model => !/^[a-zA-Z0-9._/-]{1,128}$/.test(model.id))
  )
    return i18nService.t('decisionModelIdInvalid');
  if (kind === 'decision' && new URL(provider.baseUrl.trim()).search)
    return i18nService.t('customModelProviderUrlInvalid');
  if (kind === 'image' || kind === 'video' || kind === 'decision') {
    if (!provider.defaultModel) return i18nService.t('customModelDefaultRequired');
    if (!provider.models.some(model => model.id === provider.defaultModel)) {
      return i18nService.t('customModelDefaultRequired');
    }
  }
  return '';
};

const MEDIA_MODEL_KINDS = ['image'] as const;

const getMediaRuntimeConfigurationSignature = (category: NonLanguageModelCategory): string => {
  const providerId = category.defaultProviderId;
  const provider = providerId ? category.providers[providerId] : undefined;
  if (!provider?.defaultModel) return 'null';
  return JSON.stringify({
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey.trim() || 'local',
    model: provider.defaultModel,
  });
};

const syncMediaRuntimeConfiguration = async (
  kind: (typeof MEDIA_MODEL_KINDS)[number],
  category: NonLanguageModelCategory,
): Promise<void> => {
  const providerId = category.defaultProviderId;
  const provider = providerId ? category.providers[providerId] : undefined;
  if (!provider?.defaultModel) {
    await window.electron.mediaGenerationModels.saveConfiguration(kind, {
      primary: '',
      fallbacks: [],
    });
    return;
  }
  await window.electron.mediaGenerationModels.saveConfiguration(kind, {
    primary: `openai/${provider.defaultModel}`,
    fallbacks: [],
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey.trim() || 'local',
  });
};

export const getNonLanguageModelCategoryValidationError = (
  kind: NonLanguageModelKind,
  category: NonLanguageModelCategory,
  activeProviderId?: string,
): string => {
  if (kind === 'video') {
    for (const [id, entry] of Object.entries(category.providers)) {
      const provider = findNativeVideoProvider(entry.nativeVideoProvider);
      if (
        !provider ||
        entry.models.some(model => !isNativeVideoModelSupported(provider, model.id)) ||
        (entry.defaultModel && !entry.models.some(model => model.id === entry.defaultModel))
      )
        return i18nService.t('nativeVideoConfigurationInvalid');
      const nameError = getNonLanguageModelProviderNameError(category, entry.displayName, id);
      if (nameError) return nameError;
    }
    const selected = category.defaultProviderId
      ? category.providers[category.defaultProviderId]
      : undefined;
    if (!category.defaultProviderId) return '';
    if (!selected?.nativeVideoProvider) return i18nService.t('nativeVideoConfigurationInvalid');
    const provider = findNativeVideoProvider(selected.nativeVideoProvider);
    if (!provider || !isNativeVideoModelSupported(provider, selected.defaultModel))
      return i18nService.t('nativeVideoConfigurationInvalid');
    if (selected.apiKey.length > 16384 || /[\r\n]/.test(selected.apiKey))
      return i18nService.t('nativeVideoApiKeyRequired');
    try {
      const url = new URL(selected.baseUrl);
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        selected.baseUrl.length > 2048
      )
        throw new Error();
    } catch {
      return i18nService.t('customModelProviderUrlInvalid');
    }
    return '';
  }
  if (kind === 'embedding') {
    const selection = category.defaultSelection;
    if (
      selection &&
      selection.providerId !== ProviderName.BuiltinModels &&
      !category.providers[selection.providerId]?.models.some(
        model => model.id === selection.modelId,
      )
    ) {
      return i18nService.t('customModelDefaultRequired');
    }
  }
  const providerIds = Object.keys(category.providers);
  const orderedProviderIds =
    activeProviderId && category.providers[activeProviderId]
      ? [activeProviderId, ...providerIds.filter(providerId => providerId !== activeProviderId)]
      : providerIds;
  for (const providerId of orderedProviderIds) {
    const provider = category.providers[providerId];
    const error = getProviderValidationError(kind, category, providerId);
    if (!error) continue;
    return providerId === activeProviderId
      ? error
      : i18nService
          .t('customModelProviderInvalid')
          .replace('{provider}', provider.displayName || providerId)
          .replace('{error}', error);
  }
  return '';
};

export const commitNonLanguageModelConfigurations = async (
  current: NonLanguageModelProviders,
  draft: NonLanguageModelProviders,
  persist: (normalized: NonLanguageModelProviders) => Promise<void>,
): Promise<NonLanguageModelProviders> => {
  const normalized = { ...draft };
  const changedRuntimeKinds: Array<(typeof MEDIA_MODEL_KINDS)[number]> = [];
  for (const kind of NON_LANGUAGE_MODEL_KINDS) {
    const category = draft[kind];
    if (!category) continue;
    normalized[kind] = normalizeNonLanguageModelCategory(kind, category);
  }

  try {
    for (const kind of MEDIA_MODEL_KINDS) {
      const normalizedCategory = normalized[kind];
      if (!normalizedCategory) continue;
      const currentCategory = normalizeNonLanguageModelCategory(
        kind,
        current[kind] ?? createEmptyNonLanguageModelCategory(),
      );
      if (
        getMediaRuntimeConfigurationSignature(currentCategory) !==
        getMediaRuntimeConfigurationSignature(normalizedCategory)
      ) {
        changedRuntimeKinds.push(kind);
        await syncMediaRuntimeConfiguration(kind, normalizedCategory);
      }
    }
    await persist(normalized);
    return normalized;
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const kind of changedRuntimeKinds.reverse()) {
      try {
        await syncMediaRuntimeConfiguration(
          kind,
          normalizeNonLanguageModelCategory(
            kind,
            current[kind] ?? createEmptyNonLanguageModelCategory(),
          ),
        );
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new Error(i18nService.t('nonLanguageModelRollbackFailed'));
    }
    throw error;
  }
};
