import { ipcMain } from 'electron';

import {
  type MarketplaceCategoriesResponse,
  type MarketplaceDetailResponse,
  MarketplaceErrorCode,
  MarketplaceInstallOperation,
  type MarketplaceInstallRequest,
  type MarketplaceInstallResponse,
  MarketplaceIpc,
  MarketplacePluginKind,
  type MarketplaceQuery,
  type MarketplaceResolveResponse,
  type MarketplaceSearchResponse,
  type MarketplaceSourcesResponse,
  type MarketplaceUpdateCheckResponse,
} from '../../../shared/plugins/marketplace';
import {
  PluginOperationAction,
  type PluginOperationContext,
  type PluginOperationStage,
  toPluginOperationStage,
} from '../../../shared/plugins/pluginOperation';
import { t } from '../../core/i18n';
import type { PluginManager } from '../../plugins';
import { sanitizeInstallationFailureReason } from '../../plugins/installation/installationFailureReason';
import { MarketplaceError } from '../../plugins/marketplace/types';
import { createPluginOperationReporter } from './pluginOperationProgress';

const pluginKinds = new Set<string>(Object.values(MarketplacePluginKind));
const installOperations = new Set<string>(Object.values(MarketplaceInstallOperation));

const requireRecord = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MarketplaceError(
      MarketplaceErrorCode.INVALID_REQUEST,
      'Marketplace request must be an object',
    );
  }
  return value as Record<string, unknown>;
};

const requireString = (value: unknown, field: string, maxLength = 256): string => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new MarketplaceError(
      MarketplaceErrorCode.INVALID_REQUEST,
      `Marketplace ${field} is required`,
    );
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw new MarketplaceError(
      MarketplaceErrorCode.INVALID_REQUEST,
      `Marketplace ${field} is too long`,
    );
  }
  return normalized;
};

const optionalString = (value: unknown, field: string, maxLength = 256): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new MarketplaceError(
      MarketplaceErrorCode.INVALID_REQUEST,
      `Marketplace ${field} must be a string`,
    );
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw new MarketplaceError(
      MarketplaceErrorCode.INVALID_REQUEST,
      `Marketplace ${field} is too long`,
    );
  }
  return normalized || undefined;
};

const requireKind = (kind: unknown): MarketplaceQuery['kind'] => {
  if (typeof kind !== 'string' || !pluginKinds.has(kind)) {
    throw new MarketplaceError(
      MarketplaceErrorCode.UNSUPPORTED_KIND,
      'Unsupported marketplace plugin kind',
    );
  }
  return kind as MarketplaceQuery['kind'];
};

const optionalLimit = (limit: unknown): number | undefined => {
  if (limit === undefined) return undefined;
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
    throw new MarketplaceError(
      MarketplaceErrorCode.INVALID_REQUEST,
      'Marketplace limit must be a number',
    );
  }
  return limit;
};

const optionalOperation = (operation: unknown): MarketplaceInstallRequest['operation'] => {
  if (operation === undefined) return undefined;
  if (typeof operation !== 'string' || !installOperations.has(operation)) {
    throw new MarketplaceError(
      MarketplaceErrorCode.INVALID_REQUEST,
      'Unsupported marketplace install operation',
    );
  }
  return operation as MarketplaceInstallRequest['operation'];
};

const requireInstalledPlugins = (value: unknown): Array<{ id: string; version?: string }> => {
  if (!Array.isArray(value) || value.length > 200) {
    throw new MarketplaceError(
      MarketplaceErrorCode.INVALID_REQUEST,
      'Marketplace installed plugins must be an array',
    );
  }
  return value.map(item => {
    const input = requireRecord(item);
    return {
      id: requireString(input.id, 'installed plugin id'),
      version: optionalString(input.version, 'installed plugin version', 128),
    };
  });
};

const publicError = (
  error: unknown,
): {
  error: string;
  errorCode: (typeof MarketplaceErrorCode)[keyof typeof MarketplaceErrorCode];
} => {
  if (error instanceof MarketplaceError) {
    return { error: error.message, errorCode: error.code };
  }
  return {
    error: 'Marketplace request failed',
    errorCode: MarketplaceErrorCode.INTERNAL,
  };
};

const logError = (operation: string, error: unknown): void => {
  const safe = publicError(error);
  console.error(`[PluginMarketplace] ${operation} failed:`, safe.errorCode, safe.error);
};

const publicInstallResult = (
  result: {
    success: boolean;
    pluginId?: string;
    installationCommitted?: true;
    installSourceInUse?: true;
    operationUnconfirmed?: true;
    refreshWarning?: true;
    mutationCompleted?: true;
    runtimeRecoveryPending?: true;
    failedStage?: string;
    publicReason?: string;
  },
  kind: MarketplacePluginKind,
  currentStage?: PluginOperationStage,
): MarketplaceInstallResponse => {
  const pluginId =
    typeof result.pluginId === 'string' && result.pluginId.trim().length <= 256
      ? result.pluginId.trim() || undefined
      : undefined;
  const failedStage = toPluginOperationStage(result.failedStage ?? '');
  const publicReason = sanitizeInstallationFailureReason(
    result.publicReason,
    [],
    kind === MarketplacePluginKind.EXTENSION ? { preserveLocalPaths: true } : undefined,
  );
  if (!result.success) {
    const stage = failedStage ?? currentStage;
    return {
      success: false,
      ...(result.installationCommitted
        ? { installationCommitted: true as const, ...(pluginId ? { pluginId } : {}) }
        : {}),
      ...(result.installSourceInUse ? { installSourceInUse: true as const } : {}),
      ...(result.operationUnconfirmed ? { operationUnconfirmed: true as const } : {}),
      ...(result.mutationCompleted ? { mutationCompleted: true as const } : {}),
      ...(result.runtimeRecoveryPending ? { runtimeRecoveryPending: true as const } : {}),
      error: publicReason || 'Marketplace installation failed',
      errorCode: MarketplaceErrorCode.INTERNAL,
      ...(stage ? { failedStage: stage } : {}),
    };
  }
  return {
    success: true,
    ...(result.refreshWarning ? { refreshWarning: true as const } : {}),
    ...(result.refreshWarning && failedStage ? { failedStage } : {}),
    ...(result.refreshWarning && publicReason ? { error: publicReason } : {}),
    ...(result.mutationCompleted ? { mutationCompleted: true as const } : {}),
    ...(result.runtimeRecoveryPending ? { runtimeRecoveryPending: true as const } : {}),
    ...(pluginId ? { pluginId } : {}),
  };
};

export const registerMarketplaceHandlers = (
  pluginManager: PluginManager,
  fileLockRecovery?: Pick<import('../../plugins/extensions/extensionFileLocks').ExtensionFileLockRecovery, 'recover'>,
): void => {
  ipcMain.handle(
    MarketplaceIpc.ResolveInstalled,
    async (_event, request: unknown): Promise<MarketplaceResolveResponse> => {
      try {
        const input = requireRecord(request);
        const kind = requireKind(input.kind);
        if (!Array.isArray(input.installed) || input.installed.length > 200) {
          throw new MarketplaceError(
            MarketplaceErrorCode.INVALID_REQUEST,
            'Invalid marketplace inventory',
          );
        }
        const installed = input.installed.map(value => {
          const item = requireRecord(value);
          return {
            id: requireString(item.id, 'runtime id'),
            installPath: optionalString(item.installPath, 'install path', 4096),
          };
        });
        return {
          success: true,
          installations: pluginManager.resolveMarketplaceInstalled({ kind, installed }),
        };
      } catch (error) {
        logError('resolve installed', error);
        return { success: false, ...publicError(error) };
      }
    },
  );
  ipcMain.handle(
    MarketplaceIpc.ListSources,
    async (_event, kind?: unknown): Promise<MarketplaceSourcesResponse> => {
      try {
        return {
          success: true,
          sources: pluginManager.listMarketplaceSources(
            kind === undefined ? undefined : requireKind(kind),
          ),
        };
      } catch (error) {
        logError('list sources', error);
        return { success: false, ...publicError(error) };
      }
    },
  );

  ipcMain.handle(
    MarketplaceIpc.ListCategories,
    async (_event, request: unknown): Promise<MarketplaceCategoriesResponse> => {
      try {
        const input = requireRecord(request);
        const result = await pluginManager.listMarketplaceCategories({
          sourceId: requireString(input.sourceId, 'source id'),
          kind: requireKind(input.kind),
        });
        return { success: true, result };
      } catch (error) {
        logError('list categories', error);
        return { success: false, ...publicError(error) };
      }
    },
  );

  ipcMain.handle(
    MarketplaceIpc.Search,
    async (_event, query: unknown): Promise<MarketplaceSearchResponse> => {
      try {
        const input = requireRecord(query);
        const categoryId = optionalString(input.categoryId, 'category id', 128);
        const result = await pluginManager.searchMarketplace({
          kind: requireKind(input.kind),
          query: optionalString(input.query, 'query', 500),
          ...(categoryId ? { categoryId } : {}),
          limit: optionalLimit(input.limit),
          cursor: optionalString(input.cursor, 'cursor', 4096),
          sourceId: optionalString(input.sourceId, 'source id'),
        });
        return { success: true, result };
      } catch (error) {
        logError('search', error);
        return { success: false, ...publicError(error) };
      }
    },
  );

  ipcMain.handle(
    MarketplaceIpc.CheckUpdates,
    async (_event, request: unknown): Promise<MarketplaceUpdateCheckResponse> => {
      try {
        const input = requireRecord(request);
        const result = await pluginManager.checkMarketplaceUpdates({
          kind: requireKind(input.kind),
          installed: requireInstalledPlugins(input.installed),
        });
        return { success: true, result };
      } catch (error) {
        logError('check updates', error);
        return { success: false, ...publicError(error) };
      }
    },
  );

  ipcMain.handle(
    MarketplaceIpc.Detail,
    async (_event, request: unknown): Promise<MarketplaceDetailResponse> => {
      try {
        const input = requireRecord(request);
        const detail = await pluginManager.getMarketplaceDetail({
          sourceId: requireString(input.sourceId, 'source id'),
          pluginId: requireString(input.pluginId, 'plugin id'),
          kind: requireKind(input.kind),
        });
        return { success: true, detail };
      } catch (error) {
        logError('detail', error);
        return { success: false, ...publicError(error) };
      }
    },
  );

  ipcMain.handle(
    MarketplaceIpc.Install,
    async (event, request: unknown, context?: unknown): Promise<MarketplaceInstallResponse> => {
      let reporter: ReturnType<typeof createPluginOperationReporter> | undefined;
      let currentStage: PluginOperationStage | undefined;
      try {
        const input = requireRecord(request);
        const installRequest: MarketplaceInstallRequest = {
          sourceId: requireString(input.sourceId, 'source id'),
          pluginId: requireString(input.pluginId, 'plugin id'),
          kind: requireKind(input.kind),
          version: optionalString(input.version, 'version', 128),
          operation: optionalOperation(input.operation),
        };
        try {
          reporter = createPluginOperationReporter(
            event,
            context as PluginOperationContext | undefined,
            installRequest.kind,
            installRequest.operation === MarketplaceInstallOperation.UPDATE
              ? PluginOperationAction.UPDATE
              : PluginOperationAction.INSTALL,
          );
        } catch {
          throw new MarketplaceError(
            MarketplaceErrorCode.INVALID_REQUEST,
            'Invalid plugin operation context',
          );
        }
        const operationReporter = reporter;
        const onProgress = (stage: PluginOperationStage) => {
          const enteredStage = toPluginOperationStage(stage);
          if (!enteredStage) return;
          currentStage = enteredStage;
          operationReporter.report(enteredStage);
        };
        const result = context
          ? await pluginManager.installFromMarketplace(
              installRequest,
              onProgress,
              context as PluginOperationContext,
            )
          : await pluginManager.installFromMarketplace(installRequest, onProgress);
        const receipt = publicInstallResult(result, installRequest.kind, currentStage);
        if (receipt.success || installRequest.kind !== MarketplacePluginKind.EXTENSION || !result.fileLockTarget)
          return receipt;
        const recovery = await fileLockRecovery?.recover(event, result.fileLockTarget);
        if (recovery?.offer) return { ...receipt, extensionFileLock: recovery.offer };
        if (recovery?.released && !receipt.installationCommitted &&
            !receipt.installSourceInUse && !receipt.operationUnconfirmed) {
          return { ...receipt, error: `${t('extensionFileLockPreviousFailure')}\n${receipt.error}` };
        }
        return receipt;
      } catch (error) {
        logError('install', error);
        const failedStage =
          (error instanceof MarketplaceError && toPluginOperationStage(error.failedStage ?? '')) ||
          currentStage;
        return {
          success: false,
          ...publicError(error),
          ...(failedStage ? { failedStage } : {}),
        };
      } finally {
        reporter?.finish();
      }
    },
  );
};
