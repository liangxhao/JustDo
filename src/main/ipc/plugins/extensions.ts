import { BrowserWindow, ipcMain } from 'electron';

import {
  type ExtensionChangedEvent,
  type ExtensionDataInfoRequest,
  type ExtensionDataInfoResult,
  type ExtensionDeleteRequest,
  type ExtensionFileLockOffer,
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
import type { ExtensionFileLockRecovery, ExtensionFileLockTarget } from '../../plugins/extensions/extensionFileLocks';
import { setExtensionEnabled } from '../../plugins/extensions/extensionMutation';
import type { WithExtensionPackageMutation } from '../../plugins/extensions/extensionPackageLifecycle';
import { type PluginInstallationService, PluginInstallOrigin } from '../../plugins/installation';
import { sanitizeInstallationFailureReason } from '../../plugins/installation/installationFailureReason';
import {
  createPluginOperationReporter,
  type PluginOperationReporter,
  withPluginOperationFailure,
} from './pluginOperationProgress';

type ExtensionHandlerDependencies = {
  extensionImportService: OpenClawExtensionImportService;
  installationService: PluginInstallationService;
  fileLockRecovery?: ExtensionFileLockRecovery;
  onMarketplacePluginDeleted?: (kind: typeof PluginKind.EXTENSION, runtimeId: string) => void;
  mutateAppPlugin?: <T>(id: string, enabled: boolean, operation: () => Promise<T>) => Promise<T>;
  withExtensionPackageMutation: WithExtensionPackageMutation;
  approveInstalledAppPackage?: (input: {
    nativePluginId: string;
    installPath: string;
  }) => Promise<void>;
  syncNativeMcpData?: (isCurrent?: () => boolean) => Promise<boolean>;
};

export const registerExtensionHandlers = ({
  extensionImportService,
  installationService,
  fileLockRecovery,
  onMarketplacePluginDeleted,
  mutateAppPlugin,
  withExtensionPackageMutation,
  approveInstalledAppPackage,
  syncNativeMcpData,
}: ExtensionHandlerDependencies): void => {
  if (fileLockRecovery) {
    ipcMain.handle(ExtensionIpc.TerminateLockingProcess, fileLockRecovery.terminate);
  }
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

  const publishExtensionState = (extensionId: string, enabled?: boolean): void => {
    const change: ExtensionChangedEvent = {
      extensionId,
      ...(enabled !== undefined ? { enabled } : {}),
    };
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send(ExtensionIpc.Changed, change);
        }
      } catch {
        // A window closing during publication cannot affect the mutation or its peers.
      }
    }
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
          result.operationUnconfirmed || result.installSourceInUse ||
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
      const installed = await withExtensionPackageMutation(applyPackageMutation =>
        extensionImportService.importPath(
          payload.sourcePath,
          request.onProgress,
          {
            enableOnFirstInstall: request.origin === PluginInstallOrigin.MARKETPLACE,
            preserveActivation: request.operation === MarketplaceInstallOperation.UPDATE,
            ...(request.onProgress
              ? { onOperationProgress: (stage: PluginOperationStage) => request.onProgress?.({ stage, percent: 0 }) }
              : {}),
            applyPackageMutation,
            onInstalled: approveInstalled,
          },
        ),
      );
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
      if (result.extensionId) publishExtensionState(result.extensionId);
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
        ...(result.fileLockTarget ? { fileLockTarget: result.fileLockTarget } : {}),
        failedStage: result.operationFailedStage ?? result.failedStage,
        error: result.error,
        ...(result.refreshWarning ? { refreshWarning: true as const } : {}),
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
          !request.sourcePath.trim()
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
          },
          onProgress: progress => {
            const stage = toPluginOperationStage(progress.stage);
            if (stage) operationProgress?.report(stage);
          },
        });
        const recovery = await fileLockRecovery?.recover(event, result.fileLockTarget);
        const canRetry = recovery?.released && !recovery.offer && !result.success &&
          !result.installationCommitted && !result.installSourceInUse && !result.operationUnconfirmed;
        return withPluginOperationFailure(progress, {
          success: result.success,
          extensionId: result.pluginId,
          failedStage: result.failedStage,
          error: canRetry
            ? [t('extensionFileLockPreviousFailure'), result.error].filter(Boolean).join('\n')
            : result.error,
          ...(result.installationCommitted ? { installationCommitted: true as const } : {}),
          ...(result.installSourceInUse ? { installSourceInUse: true as const } : {}),
          ...(result.operationUnconfirmed ? { operationUnconfirmed: true as const } : {}),
          ...(result.mutationCompleted ? { mutationCompleted: true as const } : {}),
          ...(result.runtimeRecoveryPending ? { runtimeRecoveryPending: true as const } : {}),
          ...(result.refreshWarning ? { refreshWarning: true as const } : {}),
          ...(recovery?.offer ? { extensionFileLock: recovery.offer } : {}),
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
        let recoveredTarget: ExtensionFileLockTarget | undefined;
        let remainingLocks: ExtensionFileLockOffer | undefined;
        const removalOptions = {
          ...(request.deleteData === true ? { deleteData: true } : {}),
          ...(fileLockRecovery ? {
            releaseFileLocks: async (target: ExtensionFileLockTarget) => {
              const recovery = await fileLockRecovery.recover(event, target);
              recoveredTarget = target;
              remainingLocks = recovery?.offer;
              return recovery?.released === true;
            },
          } : {}),
          onRemovalUnconfirmed: (confirm: () => Promise<boolean>, isCurrent: () => boolean,
            reconcileMcp?: () => Promise<boolean>) => {
            pendingConfirmation = { confirm, isCurrent, reconcileMcp };
          },
        };
        let result;
        try {
          const reportProgress = progress.report;
          result = await withExtensionPackageMutation(apply =>
            extensionImportService.delete(extensionId, reportProgress, apply, removalOptions));
          if ('nativeMcpDataSyncAttempted' in result) {
            const { nativeMcpDataSyncAttempted, ...receipt } = result;
            result = nativeMcpDataSyncAttempted ? receipt : await applyNativeMcpData(receipt, reportProgress);
          } else {
            result = await applyNativeMcpData(result, reportProgress);
          }
        } catch (error) {
          progress.captureFailure();
          throw error;
        } finally {
          publishExtensionState(extensionId, result?.success ? false : undefined);
        }
        if (result.success) onMarketplacePluginDeleted?.(PluginKind.EXTENSION, extensionId);
        if (result.operationUnconfirmed && pendingConfirmation) {
          // The original package/configuration owners have released their leases.
          // Continue only their captured observation, never the original mutation.
          const confirmation = pendingConfirmation;
          void (async () => {
            if (!await confirmation.confirm() || !confirmation.isCurrent()) return;
            onMarketplacePluginDeleted?.(PluginKind.EXTENSION, extensionId);
            const reconcileMcp = confirmation.reconcileMcp ?? (syncNativeMcpData &&
              (() => syncNativeMcpData(confirmation.isCurrent)));
            if (reconcileMcp) {
              // This reconciliation acquires a new config turn and cannot delay
              // publication of the already confirmed native removal.
              void reconcileMcp().then(changed => {
                if (changed && confirmation.isCurrent()) publishExtensionState(extensionId);
              }).catch(() => {
                console.warn('[Extensions] Managed MCP data could not be reconciled after confirmed removal');
              });
            }
            if (!confirmation.isCurrent()) return;
            publishExtensionState(extensionId, false);
            if (!context || event.sender.isDestroyed()) return;
            const confirmed: ExtensionRemovalConfirmedEvent = { requestId: context.requestId, extensionId };
            event.sender.send(ExtensionIpc.RemovalConfirmed, confirmed);
          })().catch(() => {
            // A lost observation or closing window cannot change the original result.
          });
        }
        const { fileLockTarget, ...receipt } = result;
        const extensionFileLock = fileLockTarget === recoveredTarget
          ? remainingLocks
          : await fileLockRecovery?.offer(event, fileLockTarget, !recoveredTarget);
        return progress.result({
          ...receipt,
          ...(extensionFileLock ? { extensionFileLock } : {}),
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
          let refreshCatalog: true | undefined;
          try {
            const { skipNativeMcpDataSync, refreshCatalog: invalidatesCatalog, ...toggleResult } =
              await extensionImportService.setEnabled(extensionId, request.enabled, progress?.report);
            refreshCatalog = invalidatesCatalog;
            result = skipNativeMcpDataSync ? toggleResult : await applyNativeMcpData(toggleResult, progress?.report);
          } catch (error) {
            progress?.captureFailure();
            throw error;
          } finally {
            const savedMemoryDisable = !request.enabled && result?.settingSaved === true &&
              (extensionId === OpenClawExtensionId.KNOWLEDGE ||
                extensionId === OpenClawExtensionId.MEMORY_WIKI ||
                extensionId === OpenClawExtensionId.MEMORY_CORE);
            // A slot owner can change the availability of other memory providers.
            const enabled = !refreshCatalog && (result?.success || savedMemoryDisable) ? request.enabled : undefined;
            publishExtensionState(extensionId, enabled);
          }
          return withPluginOperationFailure(progress, result);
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
