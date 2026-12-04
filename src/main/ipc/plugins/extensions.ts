import { BrowserWindow, ipcMain } from 'electron';

import {
  type ExtensionChangedEvent,
  type ExtensionDataInfoRequest,
  type ExtensionDataInfoResult,
  type ExtensionDeleteRequest,
  type ExtensionImportRequest,
  ExtensionIpc,
  type ExtensionRemovalConfirmedEvent,
  type ExtensionSetEnabledRequest,
  type ExtensionUpdateConfigurationRequest,
  type InstalledOpenClawExtension,
} from '../../../shared/plugins/extensions';
import { getExtensionManagement } from '../../../shared/plugins/management';
import { MarketplaceInstallOperation, PluginKind } from '../../../shared/plugins/marketplace';
import { OpenClawExtensionId } from '../../../shared/plugins/nativeIds';
import {
  PluginOperationAction,
  type PluginOperationContext,
  PluginOperationStage,
  toPluginOperationStage,
} from '../../../shared/plugins/pluginOperation';
import { t } from '../../core/i18n';
import { enqueueAppConfigUpdate } from '../../data/appConfigUpdateQueue';
import type { OpenClawExtensionImportService } from '../../plugins/extensions';
import {
  installExtensionPackage,
  removeExtensionPackage,
  setExtensionEnabled,
} from '../../plugins/extensions/extensionMutation';
import {
  type ApplyExtensionPackageMutation,
  type WithExtensionPackageMutation,
} from '../../plugins/extensions/extensionPackageLifecycle';
import { type PluginInstallationService, PluginInstallOrigin } from '../../plugins/installation';
import { sanitizeInstallationFailureReason } from '../../plugins/installation/installationFailureReason';
import {
  createPluginOperationReporter,
  type PluginOperationReporter,
  withPluginOperationFailure,
} from './pluginOperationProgress';

const REMOVAL_BACKGROUND_REFRESH_TIMEOUT_MS = 60_000;
const REMOVAL_BACKGROUND_REFRESH_INTERVAL_MS = 1000;

type ExtensionHandlerDependencies = {
  extensionImportService: OpenClawExtensionImportService;
  installationService: PluginInstallationService;
  onMarketplacePluginDeleted?: (kind: typeof PluginKind.EXTENSION, runtimeId: string) => void;
  mutateAppPlugin?: <T>(id: string, enabled: boolean, operation: () => Promise<T>) => Promise<T>;
  mutateAppPackage?: <T>(operation: () => Promise<T>) => Promise<T>;
  withExtensionPackageMutation?: WithExtensionPackageMutation;
  approveInstalledAppPackage?: (input: {
    nativePluginId: string;
    installPath: string;
  }) => Promise<void>;
  syncNativeMcpData?: (isCurrent?: () => boolean) => Promise<boolean>;
};

export const registerExtensionHandlers = ({
  extensionImportService,
  installationService,
  onMarketplacePluginDeleted,
  mutateAppPlugin,
  mutateAppPackage,
  withExtensionPackageMutation,
  approveInstalledAppPackage,
  syncNativeMcpData,
}: ExtensionHandlerDependencies): void => {
  const applyNativeMcpData = async <T extends {
    success: boolean;
    error?: string;
    failedStage?: string;
    operationUnconfirmed?: true;
    runtimeRecoveryPending?: true;
    installSourceInUse?: true;
  }>(result: T, report?: (stage: PluginOperationStage) => void): Promise<T> => {
    if (!syncNativeMcpData || !result.success || result.operationUnconfirmed ||
        result.runtimeRecoveryPending || result.installSourceInUse) return result;
    report?.(PluginOperationStage.APPLYING_CONFIGURATION);
    try {
      // Native has released the earlier config write. The data sync acquires its
      // own turn and reads the selected providers from the current configuration.
      await syncNativeMcpData();
      return result;
    } catch (error) {
      const detail = sanitizeInstallationFailureReason(
        error instanceof Error ? error.message : undefined, [], { preserveLocalPaths: true },
      );
      return {
        ...result,
        refreshWarning: true as const,
        failedStage: result.failedStage ?? PluginOperationStage.APPLYING_CONFIGURATION,
        error: [result.error, t('extensionNativeMcpDataSyncFailed'), detail].filter(Boolean).join('\n'),
      };
    }
  };

  // Mutations can persist before reporting a restart error. Publish observed state,
  // including installs/removals, and keep catalog notifications in completion order.
  let stateNotification = Promise.resolve();
  const publishExtensionState = (
    extensionId: string,
    isCurrent = () => true,
  ): Promise<boolean> => {
    const notification = stateNotification.then(async () => {
      try {
        if (!isCurrent()) return false;
        const extensions = await extensionImportService.listCatalog();
        if (!isCurrent()) return false;
        const change: ExtensionChangedEvent = {
          extensionId,
          enabled: extensions.find(extension => extension.id === extensionId)?.enabled ?? false,
        };
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
            window.webContents.send(ExtensionIpc.Changed, change);
          }
        }
        return true;
      } catch (error) {
        console.warn(
          '[Extensions] Failed to refresh extension state after mutation:',
          error instanceof Error ? error.message : String(error),
        );
        return false;
      }
    });
    stateNotification = notification.then((): void => undefined);
    return notification;
  };

  installationService.registerInstaller({
    kind: PluginKind.EXTENSION,
    install: async request => {
      if (request.payload.kind !== PluginKind.EXTENSION) {
        return { success: false, error: 'Invalid extension installation payload' };
      }
      const payload = request.payload;
      const approveInstalled = async (
        result: Awaited<ReturnType<OpenClawExtensionImportService['importPath']>>,
      ): Promise<Awaited<ReturnType<OpenClawExtensionImportService['importPath']>>> => {
        if (
          !approveInstalledAppPackage ||
          !result.success || result.error || result.failedStage || result.operationFailedStage ||
          result.operationUnconfirmed || result.installSourceInUse || result.capabilityReview ||
          result.refreshWarning || result.runtimeRecoveryPending
        ) return result;
        if (
          !result.extensionId?.trim() ||
          !result.installPath?.trim()
        ) {
          return {
            ...result,
            success: false,
            installationCommitted: true as const,
            failedStage: PluginOperationStage.CONFIRMING,
            operationFailedStage: PluginOperationStage.CONFIRMING,
            error: t('extensionPackageOwnershipUnconfirmed'),
          };
        }
        request.onProgress?.({ stage: PluginOperationStage.VALIDATING, percent: 0 });
        try {
          // Approve only the confirmed installed companion before its Main/UI
          // replacement is published. Native-only packages need no approval.
          await approveInstalledAppPackage({
            nativePluginId: result.extensionId,
            installPath: result.installPath,
          });
          request.onProgress?.({ stage: PluginOperationStage.PREPARING_RUNTIME, percent: 0 });
          return result;
        } catch (error) {
          const reason = sanitizeInstallationFailureReason(
            error instanceof Error ? error.message : error,
            [payload.sourcePath, result.installPath],
            { preserveLocalPaths: true },
          ) ?? t('extensionFollowupFailureReasonUnavailable');
          // Return the committed receipt even when its app artifact is invalid;
          // throwing would lose it in the package-recovery observer.
          return {
            ...result,
            success: false,
            installationCommitted: true as const,
            failedStage: PluginOperationStage.VALIDATING,
            operationFailedStage: PluginOperationStage.VALIDATING,
            error: `${t('extensionAppCodeApprovalFailed')}\n${reason}`,
          };
        }
      };
      const importPackage = (applyPackageMutation?: ApplyExtensionPackageMutation) =>
        extensionImportService.importPath(
          payload.sourcePath,
          request.onProgress,
          payload.reviewToken,
          {
            autoAcceptCapabilities: true,
            trustMarketplaceSource: request.origin === PluginInstallOrigin.MARKETPLACE,
            preserveActivation: request.operation === MarketplaceInstallOperation.UPDATE,
            ...(request.onProgress
              ? { onOperationProgress: (stage: PluginOperationStage) => request.onProgress?.({ stage, percent: 0 }) }
              : {}),
            ...(applyPackageMutation
              ? { applyPackageMutation, onInstalled: approveInstalled } : {}),
          },
        );
      const installed = withExtensionPackageMutation
        ? await withExtensionPackageMutation(importPackage)
        : await installExtensionPackage(async () => approveInstalled(
          await importPackage(),
        ), mutateAppPackage);
      const result = installed.nativeMcpDataSyncAttempted
        ? installed
        : await applyNativeMcpData(installed, stage => request.onProgress?.({ stage, percent: 0 }));
      if (
        (result.success || result.installationCommitted) &&
        result.extensionId &&
        request.origin === PluginInstallOrigin.CUSTOM
      ) {
        // A local replacement no longer belongs to the previous marketplace installation.
        onMarketplacePluginDeleted?.(PluginKind.EXTENSION, result.extensionId);
      }
      let refreshWarning = false;
      if (result.extensionId) {
        request.onProgress?.({ stage: PluginOperationStage.REFRESHING_INVENTORY, percent: 0 });
        refreshWarning = !(await publishExtensionState(result.extensionId));
      }
      let installPath: string | undefined = result.installPath;
      if ((result.success || result.installationCommitted) && result.extensionId) {
        try {
          installPath ??= extensionImportService
            .listInstalled()
            .find(extension => extension.id === result.extensionId)?.installPath;
        } catch {
          console.warn('[Extensions] Installation committed, but its path could not be resolved');
        }
      }
      return {
        success: result.success,
        ...(result.installationCommitted ? { installationCommitted: true as const } : {}),
        ...(result.installSourceInUse ? { installSourceInUse: true as const } : {}),
        ...(result.operationUnconfirmed ? { operationUnconfirmed: true as const } : {}),
        ...(result.mutationCompleted ? { mutationCompleted: true as const } : {}),
        ...(result.runtimeRecoveryPending ? { runtimeRecoveryPending: true as const } : {}),
        pluginId: result.extensionId,
        installPath,
        failedStage: result.operationFailedStage ?? result.failedStage,
        error: result.error,
        capabilityReview: result.capabilityReview,
        ...(refreshWarning || result.refreshWarning ? { refreshWarning: true as const } : {}),
      };
    },
  });

  ipcMain.handle(ExtensionIpc.List, async (): Promise<{
    success: boolean;
    extensions: InstalledOpenClawExtension[];
    error?: string;
  }> => {
    try {
      // Discovery may wait for Gateway startup; only configuration projection
      // holds the settings lane, after any overlapping application/rollback.
      await enqueueAppConfigUpdate(async (): Promise<void> => undefined);
      const projectCatalog = await extensionImportService.prepareCatalog();
      const extensions = await enqueueAppConfigUpdate(async () => projectCatalog());
      return {
        success: true,
        extensions: extensions.map(extension => ({
          ...extension,
          ...getExtensionManagement({
            ...extension,
            configurationFieldCount: extension.configurationFields.length,
          }),
        })),
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Failed to list extensions';
      console.error('[Extensions] extensions:list error:', errorMsg);
      return { success: false, extensions: [], error: errorMsg };
    }
  });

  ipcMain.handle(
    ExtensionIpc.Import,
    async (event, request: ExtensionImportRequest, context?: PluginOperationContext) => {
      let progress: PluginOperationReporter | undefined;
      try {
        if (
          !request ||
          typeof request.requestId !== 'string' ||
          !request.requestId.trim() ||
          typeof request.sourcePath !== 'string' ||
          !request.sourcePath.trim() ||
          (request.reviewToken !== undefined &&
            (typeof request.reviewToken !== 'string' ||
              !request.reviewToken.trim() ||
              request.reviewToken.length > 256))
        ) {
          return { success: false, error: 'Extension source path is required' };
        }
        progress = createPluginOperationReporter(
          event,
          context ?? { requestId: request.requestId },
          PluginKind.EXTENSION,
          PluginOperationAction.INSTALL,
        );
        progress.report(PluginOperationStage.QUEUED);
        const operationProgress = progress;
        const result = await installationService.install({
          operation: MarketplaceInstallOperation.INSTALL,
          origin: PluginInstallOrigin.CUSTOM,
          payload: {
            kind: PluginKind.EXTENSION,
            sourcePath: request.sourcePath,
            ...(typeof request.reviewToken === 'string' && request.reviewToken.trim()
              ? { reviewToken: request.reviewToken.trim() }
              : {}),
          },
          onProgress: progress => {
            const stage = toPluginOperationStage(progress.stage);
            if (stage) operationProgress?.report(stage);
          },
        });
        return withPluginOperationFailure(progress, {
          success: result.success,
          extensionId: result.pluginId,
          failedStage: result.failedStage,
          error: result.error,
          capabilityReview: result.capabilityReview,
          ...(result.installationCommitted ? { installationCommitted: true as const } : {}),
          ...(result.installSourceInUse ? { installSourceInUse: true as const } : {}),
          ...(result.operationUnconfirmed ? { operationUnconfirmed: true as const } : {}),
          ...(result.mutationCompleted ? { mutationCompleted: true as const } : {}),
          ...(result.runtimeRecoveryPending ? { runtimeRecoveryPending: true as const } : {}),
          ...(result.refreshWarning ? { refreshWarning: true as const } : {}),
        });
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : 'Failed to import extension';
        console.error('[Extensions] extensions:import error:', errorMsg);
        return withPluginOperationFailure(progress, { success: false, error: errorMsg });
      } finally {
        progress?.finish();
      }
    },
  );

  ipcMain.handle(ExtensionIpc.DataInfo, async (
    _event, request: ExtensionDataInfoRequest,
  ): Promise<ExtensionDataInfoResult> => {
    if (!request || typeof request.extensionId !== 'string' || !request.extensionId.trim() ||
        request.extensionId.length > 512)
      return { success: false, error: 'Extension id is required' };
    return extensionImportService.getDataInfo(request.extensionId.trim());
  });

  ipcMain.handle(
    ExtensionIpc.Delete,
    async (event, request: ExtensionDeleteRequest, context?: PluginOperationContext) => {
      let progress: PluginOperationReporter | undefined;
      try {
        progress = createPluginOperationReporter(
          event,
          context,
          PluginKind.EXTENSION,
          PluginOperationAction.REMOVE,
        );
        progress.report(PluginOperationStage.QUEUED);
        if (!request || typeof request.extensionId !== 'string' || !request.extensionId.trim() ||
            request.extensionId.length > 512 ||
            (request.deleteData !== undefined && typeof request.deleteData !== 'boolean')) {
          return progress.result({ success: false, error: 'Extension id is required' });
        }
        const extensionId = request.extensionId.trim();
        let pendingConfirmation: {
          confirm: () => Promise<boolean>;
          isCurrent: () => boolean;
          reconcileMcp?: () => Promise<boolean>;
        } | undefined;
        const removalOptions = {
          ...(request.deleteData === true ? { deleteData: true } : {}),
          onRemovalUnconfirmed: (confirm: () => Promise<boolean>, isCurrent: () => boolean,
            reconcileMcp?: () => Promise<boolean>) => {
            pendingConfirmation = { confirm, isCurrent, reconcileMcp };
          },
        };
        let result;
        let refreshWarning = false;
        try {
          const reportProgress = progress.report;
          result = withExtensionPackageMutation
            ? await withExtensionPackageMutation(apply =>
              extensionImportService.delete(extensionId, reportProgress, apply, removalOptions))
            : await removeExtensionPackage(
              () => extensionImportService.delete(extensionId, reportProgress, undefined, removalOptions),
              mutateAppPackage);
          if ('nativeMcpDataSyncAttempted' in result) {
            const { nativeMcpDataSyncAttempted, ...receipt } = result;
            result = nativeMcpDataSyncAttempted ? receipt : await applyNativeMcpData(receipt, reportProgress);
          } else {
            result = await applyNativeMcpData(result, reportProgress);
          }
          progress.result(result);
        } catch (error) {
          progress.captureFailure();
          throw error;
        } finally {
          progress.report(PluginOperationStage.REFRESHING_INVENTORY);
          refreshWarning = !(await publishExtensionState(extensionId));
        }
        if (result.success) onMarketplacePluginDeleted?.(PluginKind.EXTENSION, extensionId);
        if (result.operationUnconfirmed && pendingConfirmation) {
          // The original package/configuration owners have released their leases.
          // Continue only their captured observation, never the original mutation.
          const confirmation = pendingConfirmation;
          void (async () => {
            const deadline = Date.now() + REMOVAL_BACKGROUND_REFRESH_TIMEOUT_MS;
            if (!await confirmation.confirm() || !confirmation.isCurrent()) return;
            onMarketplacePluginDeleted?.(PluginKind.EXTENSION, extensionId);
            const reconcileMcp = confirmation.reconcileMcp ?? (syncNativeMcpData &&
              (() => syncNativeMcpData(confirmation.isCurrent)));
            if (reconcileMcp) {
              // This reconciliation acquires a new config turn and cannot delay
              // publication of the already confirmed native removal.
              void reconcileMcp().then(changed => {
                if (changed) return publishExtensionState(extensionId, confirmation.isCurrent);
              }).catch(() => {
                console.warn('[Extensions] Managed MCP data could not be reconciled after confirmed removal');
              });
            }
            while (confirmation.isCurrent() && Date.now() < deadline) {
              const published = await publishExtensionState(extensionId, confirmation.isCurrent);
              if (!confirmation.isCurrent()) return;
              if (published) {
                if (!context || event.sender.isDestroyed()) return;
                const confirmed: ExtensionRemovalConfirmedEvent = {
                  requestId: context.requestId,
                  extensionId,
                };
                event.sender.send(ExtensionIpc.RemovalConfirmed, confirmed);
                return;
              }
              const remaining = deadline - Date.now();
              if (remaining <= 0) return;
              await new Promise(resolve => setTimeout(resolve,
                Math.min(REMOVAL_BACKGROUND_REFRESH_INTERVAL_MS, remaining)));
            }
          })().catch(() => {
            // A lost observation or closing window cannot change the original result.
          });
        }
        return progress.result({
          ...result,
          ...(refreshWarning ? { refreshWarning: true as const } : {}),
        });
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : 'Failed to delete extension';
        console.error('[Extensions] extensions:delete error:', errorMsg);
        return withPluginOperationFailure(progress, { success: false, error: errorMsg });
      } finally {
        progress?.finish();
      }
    },
  );

  ipcMain.handle(
    ExtensionIpc.SetEnabled,
    async (event, request: ExtensionSetEnabledRequest, context?: PluginOperationContext) => {
      let progress: PluginOperationReporter | undefined;
      try {
        progress = createPluginOperationReporter(
          event,
          context,
          PluginKind.EXTENSION,
          request?.enabled ? PluginOperationAction.ENABLE : PluginOperationAction.DISABLE,
        );
        progress.report(PluginOperationStage.QUEUED);
        if (
          !request ||
          typeof request.extensionId !== 'string' ||
          !request.extensionId.trim() ||
          typeof request.enabled !== 'boolean'
        ) {
          return progress.result({
            success: false,
            error: 'Extension id and enabled state are required',
          });
        }
        const extensionId = request.extensionId.trim();
        const mutate = async () => {
          let result;
          let refreshWarning = false;
          try {
            const { skipNativeMcpDataSync, ...toggleResult } = await extensionImportService.setEnabled(
              extensionId,
              request.enabled,
              typeof request.reviewToken === 'string'
                ? request.reviewToken.trim() || undefined
                : undefined,
              progress?.report,
            );
            result = skipNativeMcpDataSync ? toggleResult : await applyNativeMcpData(toggleResult, progress?.report);
            withPluginOperationFailure(progress, result);
          } catch (error) {
            progress?.captureFailure();
            throw error;
          } finally {
            progress?.report(PluginOperationStage.REFRESHING_INVENTORY);
            refreshWarning = !(await publishExtensionState(extensionId));
          }
          return withPluginOperationFailure(progress, {
            ...result,
            ...(refreshWarning ? { refreshWarning: true as const } : {}),
          });
        };
        const apply = () => extensionId === OpenClawExtensionId.TYPESAFE
          ? enqueueAppConfigUpdate(mutate)
          : mutate();
        return await setExtensionEnabled(
          request.enabled,
          apply,
          mutateAppPlugin
            ? operation => mutateAppPlugin(extensionId, request.enabled, operation)
            : undefined,
        );
      } catch (error) {
        const errorMsg =
          error instanceof Error ? error.message : 'Failed to update extension status';
        console.error('[Extensions] extensions:set-enabled error:', errorMsg);
        return withPluginOperationFailure(progress, { success: false, error: errorMsg });
      } finally {
        progress?.finish();
      }
    },
  );

  ipcMain.handle(
    ExtensionIpc.UpdateConfiguration,
    async (
      event,
      request: ExtensionUpdateConfigurationRequest,
      context?: PluginOperationContext,
    ) => {
      let progress: PluginOperationReporter | undefined;
      try {
        progress = createPluginOperationReporter(
          event,
          context,
          PluginKind.EXTENSION,
          PluginOperationAction.SAVE,
        );
        progress.report(PluginOperationStage.QUEUED);
        const valuesAreValid =
          request?.values !== null &&
          typeof request?.values === 'object' &&
          !Array.isArray(request.values) &&
          Object.keys(request.values).length <= 32 &&
          Object.entries(request.values).every(
            ([fieldPath, value]) =>
              fieldPath.length > 0 &&
              fieldPath.length <= 256 &&
              typeof value === 'string' &&
              value.length <= 16_384,
          );
        if (
          typeof request?.extensionId !== 'string' ||
          !request.extensionId.trim() ||
          !valuesAreValid
        ) {
          return progress.result({
            success: false,
            error: 'Invalid extension configuration request',
          });
        }
        const extensionId = request.extensionId.trim();
        const mutate = () =>
          extensionImportService.updateConfiguration(
            extensionId,
            request.values,
            progress?.report,
          );
        return progress.result(
          await (extensionId === OpenClawExtensionId.TYPESAFE
            ? enqueueAppConfigUpdate(mutate)
            : mutate()),
        );
      } catch (error) {
        const errorMsg =
          error instanceof Error ? error.message : 'Failed to update extension configuration';
        console.error('[Extensions] extensions:update-configuration error:', errorMsg);
        return withPluginOperationFailure(progress, { success: false, error: errorMsg });
      } finally {
        progress?.finish();
      }
    },
  );
};
