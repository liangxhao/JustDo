import { ipcMain } from 'electron';

import { AppConfigIpc, type AppConfigPatch } from '../../../shared/app/appConfig';
import {
  buildCustomProviderRenameAliases,
  listConfiguredOpenClawProviderIds,
  ProviderName,
} from '../../../shared/providers';
import {
  BuiltinModelIpc,
  type BuiltinModelRefreshResult,
} from '../../../shared/providers/builtinModels';
import {
  mergeLocalSpeechExtensionSettingsPatch,
  reconcileLocalSpeechExtensionCatalog,
} from '../../../shared/speech/localSpeechExtensionSettings';
import { reconcileLocalSpeechCatalog } from '../../../shared/speech/localSpeechSettings';
import { t } from '../../core/i18n';
import { enqueueAppConfigUpdate } from '../../data/appConfigUpdateQueue';
import type { SqliteStore } from '../../data/sqliteStore';
import { getBuiltinModelAuthErrorCode } from '../../providers/builtinModelAuthDiagnostics';
import { describeBuiltinModelAuthIssue } from '../../providers/builtinModelTokenExchange';
import { validateProviderModelRequestOptions } from '../../providers/providerApiConfig';

interface StoreHandlerDependencies {
  getStore: () => SqliteStore;
  onAppConfigChanged: (
    nextConfig: unknown,
    previousConfig: unknown,
    context?: { rollback?: boolean },
  ) => Promise<void>;
  refreshBuiltinModels: () => Promise<boolean>;
  getExternalProviderIds: () => Iterable<string>;
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

// The built-in catalog is owned by Main. Settings may edit model enable flags,
// but an older settings snapshot must not restore removed models or logged-out access.
const mergeProviderPatch = (previous: unknown, incoming: unknown): unknown => {
  const providers = asRecord(incoming);
  if (!providers) return incoming;
  const merged = { ...providers };
  const currentBuiltin = asRecord(asRecord(previous)?.[ProviderName.BuiltinModels]);
  const draftBuiltin = asRecord(providers[ProviderName.BuiltinModels]);
  if (!currentBuiltin) {
    delete merged[ProviderName.BuiltinModels];
    return merged;
  }
  const enabledById = new Map(
    (Array.isArray(draftBuiltin?.models) ? draftBuiltin.models : []).flatMap(value => {
      const model = asRecord(value);
      return typeof model?.id === 'string' && typeof model.enabled === 'boolean'
        ? [[model.id, model.enabled] as const]
        : [];
    }),
  );
  merged[ProviderName.BuiltinModels] = {
    ...currentBuiltin,
    models: (Array.isArray(currentBuiltin.models) ? currentBuiltin.models : []).map(value => {
      const model = asRecord(value);
      return model && typeof model.id === 'string' && enabledById.has(model.id)
        ? { ...model, enabled: enabledById.get(model.id) }
        : value;
    }),
  };
  return merged;
};

export const registerStoreHandlers = ({
  getStore,
  onAppConfigChanged,
  refreshBuiltinModels,
  getExternalProviderIds,
}: StoreHandlerDependencies): void => {
  const persistAppConfig = async (value: unknown, previous: unknown): Promise<void> => {
    const nextProviders = asRecord(value)?.providers;
    const previousProviders = asRecord(previous)?.providers;
    if (nextProviders !== previousProviders) {
      const modelOptionsError = validateProviderModelRequestOptions(nextProviders);
      if (modelOptionsError) throw new Error(t(modelOptionsError.key, modelOptionsError.params));
      const previousIds = new Set(listConfiguredOpenClawProviderIds(previousProviders));
      const addedIds = listConfiguredOpenClawProviderIds(nextProviders).filter(id => !previousIds.has(id));
      if (addedIds.length > 0) {
        const externalIds = new Set(getExternalProviderIds());
        const conflictingId = addedIds.find(id => externalIds.has(id));
        if (conflictingId) throw new Error(t('externalModelProviderIdInUse', { provider: conflictingId }));
      }
    }
    const store = getStore();
    try {
      store.set('app_config', value);
      await onAppConfigChanged(value, previous);
    } catch (error) {
      try {
        if (previous === undefined) store.delete('app_config');
        else store.set('app_config', previous);
        await onAppConfigChanged(previous, value, { rollback: true });
      } catch (rollbackError) {
        console.error('[StoreIPC] Failed to re-apply the previous app config:', rollbackError);
      }
      throw error;
    }
  };

  ipcMain.handle(AppConfigIpc.Patch, (_event, patch: AppConfigPatch) =>
    enqueueAppConfigUpdate(async () => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new Error('App config patch must be an object');
      }
      const previous = getStore().get<AppConfigPatch>('app_config');
      const next = { ...previous, ...patch };
      const catalogs = asRecord(next.onlineModelProviders);
      const categories = {
        stt: catalogs?.['speech-recognition'],
        tts: catalogs?.['speech-synthesis'],
      };
      if ('onlineModelProviders' in patch) {
        next.localSpeechExtensions = reconcileLocalSpeechExtensionCatalog(
          previous?.localSpeechExtensions,
          categories,
        );
        next.voice = reconcileLocalSpeechCatalog(next.voice, {
          recognition: categories.stt,
          synthesis: categories.tts,
          realtime: catalogs?.['realtime-voice'],
        });
      }
      if ('localSpeechExtensions' in patch) {
        next.localSpeechExtensions = mergeLocalSpeechExtensionSettingsPatch(
          'onlineModelProviders' in patch
            ? next.localSpeechExtensions
            : previous?.localSpeechExtensions,
          patch.localSpeechExtensions,
          categories,
        );
      }
      if (patch.providers)
        next.providers = mergeProviderPatch(previous?.providers, patch.providers);
      if (patch.providers && next.model && typeof next.model === 'object') {
        const model = next.model as Record<string, unknown>;
        const aliases = buildCustomProviderRenameAliases(previous?.providers, patch.providers);
        const provider = model.defaultModelProvider;
        if (typeof provider === 'string' && aliases[provider]) {
          next.model = { ...model, defaultModelProvider: aliases[provider] };
        }
      }
      await persistAppConfig(next, previous);
      return getStore().get<AppConfigPatch>('app_config') ?? next;
    }),
  );

  ipcMain.handle('store:get', (_event, key) => {
    // Renderer reads must observe a committed config, after runtime application
    // and any rollback. Main-process synchronization still reads the store directly.
    if (key === 'app_config') {
      return enqueueAppConfigUpdate(async () => getStore().get(key));
    }
    return getStore().get(key);
  });

  ipcMain.handle('store:set', async (_event, key, value) => {
    const store = getStore();
    if (key !== 'app_config') {
      store.set(key, value);
      return;
    }

    return enqueueAppConfigUpdate(async () => {
      const previous = store.get(key);
      await persistAppConfig(value, previous);
    });
  });

  ipcMain.handle('store:remove', (_event, key) => {
    getStore().delete(key);
  });

  ipcMain.handle(BuiltinModelIpc.Refresh, async (): Promise<BuiltinModelRefreshResult> => {
    try {
      return await refreshBuiltinModels() ? { success: true } : { success: false, skipped: true };
    } catch (error) {
      const issue = describeBuiltinModelAuthIssue(error);
      console.error(`[BuiltinModelProvider] Manual refresh failed ${JSON.stringify({
        ...issue, diagnosticCode: getBuiltinModelAuthErrorCode(error),
      })}`);
      return issue ? { success: false, ...issue } : { success: false, skipped: true };
    }
  });
};
