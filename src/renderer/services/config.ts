import { readLocalShortcuts, type ShortcutSaveResult, type ShortcutSettingsDraft } from '@shared/app/shortcuts';
import {
  normalizeBrowserDownloadSettings,
  normalizeBrowserMode,
  normalizeBrowserSearchEngine,
  resolveBrowserDefaultTarget,
} from '@shared/browser/browser';
import { BrowserLinkTarget, normalizeBrowserLinkTarget } from '@shared/browser/browserLinkOpening';
import { normalizeBrowserTabLimit } from '@shared/browser/browserTabLimit';
import { normalizeProxySettings, ProxyMode } from '@shared/network/proxy';
import { isReservedOpenClawProviderId } from '@shared/providers';
import {
  type LocalSpeechExtensionSettings,
  normalizeLocalSpeechExtensionSettings,
  parseLocalSpeechExtensionSettingsPatch,
} from '@shared/speech/localSpeechExtensionSettings';
import { normalizeLocalSpeechSettings } from '@shared/speech/localSpeechSettings';

import { normalizeAppearanceConfig } from '@/app/appearance';
import {
  AppConfig,
  CONFIG_KEYS,
  defaultConfig,
  isBuiltinModelsProvider,
  isCustomProvider,
} from '@/app/config';
import { localStore } from '@/services/store';

const SUPPORTED_BUILTIN_PROVIDERS = new Set(['builtin_models']);
type ProviderConfig = NonNullable<AppConfig['providers']>[string];

const isSupportedProvider = (providerKey: string, providerConfig?: ProviderConfig): boolean =>
  SUPPORTED_BUILTIN_PROVIDERS.has(providerKey) ||
  isBuiltinModelsProvider(providerKey) ||
  (isCustomProvider(providerKey) &&
    !isReservedOpenClawProviderId(providerKey) &&
    typeof providerConfig?.identity === 'string');

const normalizeModelSelection = (
  model: AppConfig['model'],
  providers: AppConfig['providers'],
): { model: AppConfig['model']; reset: boolean } => {
  const providerKey = model.defaultModelProvider;
  if (!providerKey || isSupportedProvider(providerKey, providers?.[providerKey])) {
    return { model, reset: false };
  }
  return {
    model: {
      ...model,
      defaultModel: defaultConfig.model.defaultModel,
      defaultModelProvider: defaultConfig.model.defaultModelProvider,
    },
    reset: true,
  };
};

const normalizeProviderBaseUrl = (baseUrl: unknown): string => {
  if (typeof baseUrl !== 'string') {
    return '';
  }

  return baseUrl.trim().replace(/\/+$/, '');
};

const normalizeProvidersConfig = (providers: AppConfig['providers']): AppConfig['providers'] => {
  if (!providers) {
    return providers;
  }

  return Object.fromEntries(
    Object.entries(providers)
      .filter(([providerKey, providerConfig]) => isSupportedProvider(providerKey, providerConfig))
      .map(([providerKey, providerConfig]) => [
        providerKey,
        {
          ...providerConfig,
          baseUrl: normalizeProviderBaseUrl(providerConfig.baseUrl),
          apiFormat: 'openai' as const,
        },
      ]),
  ) as AppConfig['providers'];
};

export class ConfigService {
  private config: AppConfig = defaultConfig;
  private updateConfigQueue: Promise<void> = Promise.resolve();
  private modelSelectionRevision = 0;
  private shortcutRevision = 0;
  private browserDefaultRevision = 0;
  private latestReloadRequestId = 0;

  private enqueueConfigPersistence(config: Partial<AppConfig>): void {
    const modelRevision = this.modelSelectionRevision;
    const update = this.updateConfigQueue.then(() => {
      const patch = { ...config };
      if (modelRevision !== this.modelSelectionRevision) {
        delete patch.model;
        delete patch.api;
      }
      return window.electron.store.patchAppConfig<AppConfig>(patch);
    });
    this.updateConfigQueue = update.then(
      () => undefined,
      error => {
        console.error('Failed to persist normalized config:', error);
      },
    );
  }

  async init() {
    try {
      const storedConfig = await localStore.getItem<AppConfig>(CONFIG_KEYS.APP_CONFIG, { requireReadable: true });
      if (storedConfig) {
        const mergedProviders = storedConfig.providers
          ? Object.fromEntries(
              Object.entries({
                ...(defaultConfig.providers ?? {}),
                ...storedConfig.providers,
              })
                .filter(([providerKey, providerConfig]) =>
                  isSupportedProvider(providerKey, providerConfig),
                )
                .map(([providerKey, providerConfig]) => {
                  const mergedProvider = {
                    ...(defaultConfig.providers as Record<string, ProviderConfig> | undefined)?.[
                      providerKey
                    ],
                    ...providerConfig,
                  };
                  return [
                    providerKey,
                    {
                      ...mergedProvider,
                      baseUrl: normalizeProviderBaseUrl(mergedProvider.baseUrl),
                      apiFormat: 'openai' as const,
                    },
                  ];
                }),
            )
          : defaultConfig.providers;

        const normalizedModel = normalizeModelSelection(
          { ...defaultConfig.model, ...storedConfig.model },
          mergedProviders as AppConfig['providers'],
        );
        const browserDownloadSettings = normalizeBrowserDownloadSettings({
          directory: storedConfig.browserDownloadDirectory,
          askWhereToSave: storedConfig.browserAskDownloadLocation,
        });

        const mergedConfig = {
          ...defaultConfig,
          ...storedConfig,
          browserMode: normalizeBrowserMode(storedConfig.browserMode),
          browserDefaultTarget: resolveBrowserDefaultTarget(
            storedConfig.browserDefaultTarget,
            storedConfig.browserMode,
          ),
          browserSearchEngine: normalizeBrowserSearchEngine(storedConfig.browserSearchEngine),
          browserTabLimit: normalizeBrowserTabLimit(storedConfig.browserTabLimit),
          browserWebLinkTarget: normalizeBrowserLinkTarget(
            storedConfig.browserWebLinkTarget,
            BrowserLinkTarget.Embedded,
          ),
          browserHtmlLinkTarget: normalizeBrowserLinkTarget(
            storedConfig.browserHtmlLinkTarget,
            BrowserLinkTarget.Embedded,
          ),
          browserDownloadDirectory: browserDownloadSettings.directory,
          browserAskDownloadLocation: browserDownloadSettings.askWhereToSave,
          api: {
            ...(normalizedModel.reset
              ? defaultConfig.api
              : { ...defaultConfig.api, ...storedConfig.api }),
          },
          model: normalizedModel.model,
          app: {
            ...defaultConfig.app,
            ...storedConfig.app,
          },
          proxy: normalizeProxySettings(storedConfig.proxy),
          browserProxy: normalizeProxySettings(storedConfig.browserProxy, ProxyMode.SYSTEM),
          appearance: normalizeAppearanceConfig(storedConfig.appearance),
          voice: normalizeLocalSpeechSettings(storedConfig.voice),
          localSpeechExtensions: normalizeLocalSpeechExtensionSettings(storedConfig.localSpeechExtensions),
          shortcuts: readLocalShortcuts(storedConfig.shortcuts, window.electron.platform),
          providers: mergedProviders as AppConfig['providers'],
        };
        this.config = mergedConfig;
        if (
          normalizedModel.reset ||
          JSON.stringify(storedConfig.providers) !== JSON.stringify(mergedProviders)
        ) {
          this.enqueueConfigPersistence({
            providers: this.config.providers,
            ...(normalizedModel.reset ? { model: this.config.model, api: this.config.api } : {}),
          });
        }
      }
    } catch (error) {
      console.error('Failed to load config:', error);
      throw error;
    }
  }

  getConfig(): AppConfig {
    return this.config;
  }

  saveShortcutSettings(settings: ShortcutSettingsDraft): Promise<ShortcutSaveResult> {
    const update = this.updateConfigQueue.then(async () => {
      const result = await window.electron.shortcuts.saveSettings(settings);
      if (result.success) {
        this.shortcutRevision += 1;
        this.config = {
          ...this.config,
          shortcuts: result.settings.local,
        };
        window.dispatchEvent(new CustomEvent('config-updated'));
      }
      return result;
    });
    this.updateConfigQueue = update.then(() => undefined, () => undefined);
    return update;
  }

  acceptDefaultModelSelection(modelId: string, providerKey?: string): void {
    this.modelSelectionRevision += 1;
    this.config = {
      ...this.config,
      model: {
        ...this.config.model,
        defaultModel: modelId,
        defaultModelProvider: providerKey ?? this.config.model.defaultModelProvider,
      },
    };
    window.dispatchEvent(new CustomEvent('config-updated'));
  }

  async reloadFromStore(): Promise<AppConfig> {
    const requestId = ++this.latestReloadRequestId;
    const modelRevision = this.modelSelectionRevision;
    const shortcutRevision = this.shortcutRevision;
    const browserDefaultRevision = this.browserDefaultRevision;
    const storedConfig = await localStore.getItem<AppConfig>(CONFIG_KEYS.APP_CONFIG);
    if (!storedConfig || requestId !== this.latestReloadRequestId) {
      return this.config;
    }
    const modelChangedDuringRead = modelRevision !== this.modelSelectionRevision;

    const normalizedProviders = normalizeProvidersConfig(storedConfig.providers);
    const effectiveProviders = normalizedProviders ?? this.config.providers;
    const normalizedModel = normalizeModelSelection(
      { ...this.config.model, ...storedConfig.model },
      effectiveProviders,
    );
    const browserDownloadSettings = normalizeBrowserDownloadSettings({
      directory: storedConfig.browserDownloadDirectory,
      askWhereToSave: storedConfig.browserAskDownloadLocation,
    });
    const mergedConfig = {
      ...this.config,
      ...storedConfig,
      browserMode: normalizeBrowserMode(storedConfig.browserMode),
      browserDefaultTarget:
        browserDefaultRevision === this.browserDefaultRevision
          ? resolveBrowserDefaultTarget(storedConfig.browserDefaultTarget, storedConfig.browserMode)
          : this.config.browserDefaultTarget,
      browserSearchEngine: normalizeBrowserSearchEngine(storedConfig.browserSearchEngine),
      browserTabLimit: normalizeBrowserTabLimit(storedConfig.browserTabLimit),
      browserWebLinkTarget: normalizeBrowserLinkTarget(
        storedConfig.browserWebLinkTarget,
        BrowserLinkTarget.Embedded,
      ),
      browserHtmlLinkTarget: normalizeBrowserLinkTarget(
        storedConfig.browserHtmlLinkTarget,
        BrowserLinkTarget.Embedded,
      ),
      browserDownloadDirectory: browserDownloadSettings.directory,
      browserAskDownloadLocation: browserDownloadSettings.askWhereToSave,
      api: {
        ...(normalizedModel.reset && !modelChangedDuringRead
          ? defaultConfig.api
          : { ...this.config.api, ...storedConfig.api }),
      },
      model: modelChangedDuringRead ? this.config.model : normalizedModel.model,
      app: {
        ...this.config.app,
        ...storedConfig.app,
      },
      proxy: normalizeProxySettings(storedConfig.proxy),
      browserProxy: normalizeProxySettings(storedConfig.browserProxy, ProxyMode.SYSTEM),
      appearance: normalizeAppearanceConfig(storedConfig.appearance),
      voice: normalizeLocalSpeechSettings(storedConfig.voice),
      localSpeechExtensions: normalizeLocalSpeechExtensionSettings(storedConfig.localSpeechExtensions),
      shortcuts:
        shortcutRevision === this.shortcutRevision
          ? readLocalShortcuts(storedConfig.shortcuts, window.electron.platform)
          : this.config.shortcuts,
      ...(normalizedProviders ? { providers: normalizedProviders } : {}),
    };
    this.config = mergedConfig;
    this.modelSelectionRevision += 1;
    if (
      (normalizedModel.reset && !modelChangedDuringRead) ||
      JSON.stringify(storedConfig.providers) !== JSON.stringify(normalizedProviders)
    ) {
      this.enqueueConfigPersistence({
        providers: this.config.providers,
        ...(normalizedModel.reset && !modelChangedDuringRead
          ? { model: this.config.model, api: this.config.api }
          : {}),
      });
    }
    window.dispatchEvent(new CustomEvent('config-updated'));
    return this.config;
  }

  async updateConfig(newConfig: Omit<Partial<AppConfig>, 'localSpeechExtensions' | 'shortcuts'> & {
    localSpeechExtensions?: Partial<LocalSpeechExtensionSettings>;
  }) {
    const update = this.updateConfigQueue.then(async () => {
      const modelRevision = this.modelSelectionRevision;
      const normalizedProviders = normalizeProvidersConfig(
        newConfig.providers as AppConfig['providers'] | undefined,
      );
      const patch = {
        ...newConfig,
        ...(newConfig.browserDefaultTarget !== undefined
          ? {
              browserDefaultTarget: normalizeBrowserLinkTarget(
                newConfig.browserDefaultTarget,
                this.config.browserDefaultTarget,
              ),
            }
          : {}),
        ...(newConfig.browserWebLinkTarget !== undefined
          ? {
              browserWebLinkTarget: normalizeBrowserLinkTarget(
                newConfig.browserWebLinkTarget,
                BrowserLinkTarget.Embedded,
              ),
            }
          : {}),
        ...(newConfig.browserHtmlLinkTarget !== undefined
          ? {
              browserHtmlLinkTarget: normalizeBrowserLinkTarget(
                newConfig.browserHtmlLinkTarget,
                BrowserLinkTarget.Embedded,
              ),
            }
          : {}),
        ...(newConfig.browserSearchEngine !== undefined
          ? { browserSearchEngine: normalizeBrowserSearchEngine(newConfig.browserSearchEngine) }
          : {}),
        ...(newConfig.browserTabLimit !== undefined
          ? { browserTabLimit: normalizeBrowserTabLimit(newConfig.browserTabLimit) }
          : {}),
        ...(newConfig.browserDownloadDirectory !== undefined ||
        newConfig.browserAskDownloadLocation !== undefined
          ? (() => {
              const settings = normalizeBrowserDownloadSettings({
                directory:
                  newConfig.browserDownloadDirectory ?? this.config.browserDownloadDirectory,
                askWhereToSave:
                  newConfig.browserAskDownloadLocation ?? this.config.browserAskDownloadLocation,
              });
              return {
                browserDownloadDirectory: settings.directory,
                browserAskDownloadLocation: settings.askWhereToSave,
              };
            })()
          : {}),
        ...(newConfig.proxy ? { proxy: normalizeProxySettings(newConfig.proxy) } : {}),
        ...(newConfig.browserProxy
          ? { browserProxy: normalizeProxySettings(newConfig.browserProxy, ProxyMode.SYSTEM) }
          : {}),
        ...(newConfig.appearance
          ? { appearance: normalizeAppearanceConfig(newConfig.appearance) }
          : {}),
        ...(newConfig.voice ? { voice: normalizeLocalSpeechSettings(newConfig.voice) } : {}),
        ...(newConfig.localSpeechExtensions
          ? {
              localSpeechExtensions: parseLocalSpeechExtensionSettingsPatch(
                newConfig.localSpeechExtensions,
                this.config.localSpeechExtensions,
              ),
            }
          : {}),
        ...(normalizedProviders ? { providers: normalizedProviders } : {}),
      };
      const saved = await window.electron.store.patchAppConfig(patch);
      this.config = {
        ...this.config,
        ...saved,
        browserDefaultTarget: resolveBrowserDefaultTarget(
          saved.browserDefaultTarget,
          saved.browserMode,
        ),
        shortcuts: this.config.shortcuts,
        localSpeechExtensions: normalizeLocalSpeechExtensionSettings(
          saved.localSpeechExtensions ?? this.config.localSpeechExtensions,
        ),
        // A later confirmed selection supersedes this response's snapshot.
        ...(!newConfig.model && modelRevision !== this.modelSelectionRevision
          ? { model: this.config.model }
          : {}),
      };
      if (patch.browserDefaultTarget !== undefined) this.browserDefaultRevision += 1;
      this.modelSelectionRevision += 1;
      window.dispatchEvent(new CustomEvent('config-updated'));
    });
    this.updateConfigQueue = update.catch((): void => undefined);
    return update;
  }

  getApiConfig() {
    return {
      apiKey: this.config.api.key,
      baseUrl: this.config.api.baseUrl,
    };
  }
}

export const configService = new ConfigService();
