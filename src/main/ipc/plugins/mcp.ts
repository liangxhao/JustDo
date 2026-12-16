import { type BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';

import { getUserMcpManagement } from '../../../shared/plugins/management';
import { MarketplaceInstallOperation, PluginKind } from '../../../shared/plugins/marketplace';
import {
  ExtensionMcpIpc,
  type ExtensionProvidedMcpServer,
  isValidMcpRequestTimeoutSeconds,
  MCP_NAME_CONFLICT_ERROR,
  type McpServerFormData,
} from '../../../shared/plugins/mcp';
import type { McpImportCommitReceipt, McpTransferResult } from '../../../shared/plugins/mcpTransfer';
import {
  PluginOperationAction,
  type PluginOperationContext,
  PluginOperationStage,
  toPluginOperationStage,
} from '../../../shared/plugins/pluginOperation';
import type { McpDisabledMarkerChange } from '../../openclaw/config/plugins/nativeMcpOverrides';
import { listManagedOpenClawPluginIds } from '../../openclaw/config/plugins/pluginProjection';
import type { PluginInstallationService } from '../../plugins/installation';
import { PluginInstallOrigin } from '../../plugins/installation';
import type {
  McpProbeResult,
  McpReadResourceResult,
  McpStore,
} from '../../plugins/mcp';
import {
  ExtensionMcpSettingsService,
  withExtensionMcpManagement,
} from '../../plugins/mcp/extensionMcpSettingsService';
import { McpTransferService } from '../../plugins/mcp/mcpTransferService';
import { registerMcpTransferHandlers } from './mcpTransfer';
import { createPluginOperationReporter } from './pluginOperationProgress';

type SyncMcpConfig = (
  retiredMcpServerNames?: readonly string[],
  context?: PluginOperationContext,
  preservedMcpServerNames?: readonly string[],
  mcpDisabledMarkerChange?: McpDisabledMarkerChange,
) => Promise<{ tools: number; error?: string }>;

interface McpHandlerDependencies {
  getStore: () => McpStore;
  getMainWindow?: () => BrowserWindow | null;
  runConfigMutationExclusive: <T>(
    operation: (syncConfig: SyncMcpConfig) => Promise<T>,
  ) => Promise<T>;
  probeServer: (id: string) => Promise<McpProbeResult>;
  readResource: (id: string, uri: string) => Promise<McpReadResourceResult>;
  installationService: PluginInstallationService;
  listExtensionServers: () => Promise<ExtensionProvidedMcpServer[]>;
  readExtensionDefinition: (id: string) => Promise<Record<string, unknown> | null>;
  getNativeMcpServerNames?: (strict?: boolean) => ReadonlySet<string>;
  getNativeDisabledMcpServerNames?: () => ReadonlySet<string>;
  requestGateway: <T>(method: string, params?: unknown) => Promise<T>;
  getManagedPluginIds?: () => string[];
  discoverExternalServers: () => void | Promise<void>;
  onMarketplacePluginDeleted?: (kind: typeof PluginKind.MCP, runtimeId: string) => void;
}

class McpMutationApplyError extends Error {
  constructor(
    message: string,
    readonly storageRestored: boolean,
    readonly configurationRestored: boolean,
  ) {
    super(message);
  }
}

export const registerMcpHandlers = ({
  getStore,
  getMainWindow,
  runConfigMutationExclusive,
  probeServer,
  readResource,
  installationService,
  listExtensionServers,
  readExtensionDefinition,
  getNativeMcpServerNames = () => new Set(),
  getNativeDisabledMcpServerNames = () => new Set(),
  requestGateway,
  getManagedPluginIds = listManagedOpenClawPluginIds,
  discoverExternalServers,
  onMarketplacePluginDeleted,
}: McpHandlerDependencies): void => {
  const runMcpMutationExclusive = <T>(
    operation: (syncConfig: SyncMcpConfig) => Promise<T>,
  ): Promise<T> =>
    runConfigMutationExclusive(syncConfig => {
      const projectionNames = new Set(getStore().listServers().map(server => server.name));
      return operation((_retiredNames, context, _preservedNames, disabledMarkerChange) => {
        const currentNames = new Set(getStore().listServers().map(server => server.name));
        // A rollback must also retire names projected by the failed attempt.
        for (const name of currentNames) projectionNames.add(name);
        const retiredNames = [...projectionNames].filter(name => !currentNames.has(name));
        const nativeNames = [...getNativeMcpServerNames()].filter(name => !projectionNames.has(name));
        if (disabledMarkerChange) return syncConfig(retiredNames, context, nativeNames, disabledMarkerChange);
        if (nativeNames.length) return syncConfig(retiredNames, context, nativeNames);
        return context ? syncConfig(retiredNames, context) : syncConfig(retiredNames);
      });
    });
  const syncMcpMutation = async (
    syncConfig: SyncMcpConfig,
    rollback: () => void,
    report?: (stage: PluginOperationStage) => void,
    context?: PluginOperationContext,
    disabledMarkerName?: string,
  ): Promise<void> => {
    let ownsPublication: (() => boolean) | undefined;
    const synchronize = (markerChange?: McpDisabledMarkerChange) => {
      if (markerChange) return syncConfig(undefined, context, undefined, markerChange);
      return context ? syncConfig(undefined, context) : syncConfig();
    };
    try {
      const result = await synchronize(disabledMarkerName === undefined ? undefined : {
        kind: 'replace', name: disabledMarkerName,
        recordPublication: isCurrent => { ownsPublication = isCurrent; },
      });
      if (result.error) throw new Error(result.error);
    } catch (error) {
      report?.(PluginOperationStage.ROLLING_BACK);
      const rollbackErrors: string[] = [];
      let storageRestored = false;
      let configurationRestored = false;
      try {
        rollback();
        storageRestored = true;
      } catch (rollbackError) {
        rollbackErrors.push(
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        );
      }
      try {
        if (disabledMarkerName !== undefined && !ownsPublication) {
          configurationRestored = getNativeDisabledMcpServerNames().has(disabledMarkerName);
          if (!configurationRestored) throw new Error('The native MCP configuration changed before recovery.');
        } else {
          const result = await synchronize(ownsPublication && disabledMarkerName !== undefined ? {
            kind: 'restore', name: disabledMarkerName, isCurrent: ownsPublication,
          } : undefined);
          if (result.error) throw new Error(result.error);
          configurationRestored = true;
        }
      } catch (rollbackError) {
        rollbackErrors.push(
          rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        );
      }
      if (rollbackErrors.length > 0) {
        console.error('[OpenClawMcp] MCP mutation rollback incomplete');
      }
      throw new McpMutationApplyError(
        [
          error instanceof Error ? error.message : 'Failed to synchronize MCP configuration',
          ...(rollbackErrors.length > 0
            ? [`Rollback incomplete: ${rollbackErrors.join('; ')}`]
            : []),
        ].join(' '),
        storageRestored,
        configurationRestored,
      );
    }
  };
  const runMcpMutationWithProgress = <T extends { success: boolean }>(
    event: IpcMainInvokeEvent,
    context: PluginOperationContext | undefined,
    action: PluginOperationAction,
    operation: (
      syncConfig: SyncMcpConfig,
      report: (stage: PluginOperationStage) => void,
    ) => Promise<T>,
  ): Promise<T> => {
    const progress = createPluginOperationReporter(event, context, PluginKind.MCP, action);
    let rollingBack = false;
    const report = (stage: PluginOperationStage) => {
      if (stage === PluginOperationStage.ROLLING_BACK) rollingBack = true;
      progress.report(stage);
    };
    progress.report(PluginOperationStage.QUEUED);
    return runMcpMutationExclusive(syncConfig => {
      progress.report(PluginOperationStage.VALIDATING);
      return operation(async (retiredNames, _context, _preservedNames, disabledMarkerChange) => {
        if (!rollingBack) progress.report(PluginOperationStage.APPLYING_CONFIGURATION);
        if (disabledMarkerChange) return syncConfig(retiredNames, context, undefined, disabledMarkerChange);
        return context ? syncConfig(retiredNames, context) : syncConfig(retiredNames);
      }, report);
    })
      .then(progress.result)
      .finally(progress.finish);
  };
  const listServers = () => {
    const servers = getStore().listServers();
    if (!servers.length) return [];
    const disabledNames = getNativeDisabledMcpServerNames();
    return servers.map(server => ({
      ...server, enabled: server.enabled && !disabledNames.has(server.name), ...getUserMcpManagement(),
    }));
  };
  const editableDisabledMarker = async (name: string): Promise<string | undefined> => {
    if (!getNativeDisabledMcpServerNames().has(name)) return undefined;
    if ((await listExtensionServers()).some(server => server.name === name)) throw new Error(MCP_NAME_CONFLICT_ERROR);
    return name;
  };
  const refreshServersAfterMutation = () => {
    try {
      return { servers: listServers() };
    } catch {
      console.warn('[OpenClawMcp] Mutation completed, but its inventory could not be refreshed');
      return { refreshWarning: true as const };
    }
  };
  const listManagedExtensionServers = async () => {
    const protectedIds = new Set(getManagedPluginIds());
    const userNames = new Set(
      getStore()
        .listServers()
        .map(server => server.name),
    );
    return (await listExtensionServers()).map(server =>
      withExtensionMcpManagement(server, userNames, protectedIds),
    );
  };
  const extensionSettings = new ExtensionMcpSettingsService({
    request: requestGateway,
    listServers: listManagedExtensionServers,
    readDefinition: readExtensionDefinition,
  });
  const conflictsWithNativeName = async (name: string) => {
    if (
      getStore()
        .listServers()
        .some(server => server.name === name)
    )
      return false;
    if (getNativeMcpServerNames().has(name)) return true;
    return (await listExtensionServers()).some(server => server.name === name);
  };

  if (getMainWindow) {
    const service = new McpTransferService();
    const readNames = async () => {
      const extensionServers = await listExtensionServers();
      const storeNames = new Set(getStore().listServers().map(server => server.name));
      const nativeNames = getNativeMcpServerNames(true);
      return new Set([...storeNames, ...nativeNames, ...extensionServers.map(server => server.name)]);
    };
    registerMcpTransferHandlers({
      getMainWindow,
      service,
      readNames: () => runConfigMutationExclusive(readNames),
      readServers: () => runConfigMutationExclusive(async () => getStore().listServers()),
      commit: (event, owner, input, context) => runMcpMutationWithProgress<McpTransferResult<McpImportCommitReceipt>>(
        event,
        context,
        PluginOperationAction.INSTALL,
        async (syncConfig, report) => {
          const plan = await service.planImport(owner, input, readNames);
          if (plan.success === false) return plan;
          const store = getStore();
          let ids: string[];
          report(PluginOperationStage.SAVING_CONFIGURATION);
          try {
            ids = store.createDisabledServers(plan.value.servers.map(server => server.config));
          } catch {
            return { success: false, code: 'import-store-write-failed' };
          }
          const imported = plan.value.servers.map((server, index) => ({
            id: ids[index],
            name: server.config.name,
            missingCredentials: server.missingCredentials,
          }));
          const saved = (
            rows = imported,
            configurationSyncFailed?: true,
          ): McpTransferResult<McpImportCommitReceipt> => {
            report(PluginOperationStage.REFRESHING_INVENTORY);
            return {
              success: true,
              value: {
                imported: rows,
                skipped: plan.value.skipped + imported.length - rows.length,
                ...(configurationSyncFailed ? { configurationSyncFailed } : {}),
                ...refreshServersAfterMutation(),
              },
            };
          };
          try {
            await syncMcpMutation(
              syncConfig,
              () => store.deleteServers(ids),
              report,
            );
          } catch (error) {
            if (!(error instanceof McpMutationApplyError)) throw error;
            if (!error.storageRestored) {
              let remaining: typeof imported;
              try {
                remaining = imported.filter(item => store.getServer(item.id));
              } catch {
                return { success: false, code: 'import-store-read-failed' };
              }
              if (remaining.length) return saved(remaining, true);
            }
            return {
              success: false,
              code: error.configurationRestored ? 'apply-failed' : 'import-config-restore-failed',
            };
          }
          return saved();
        },
      ),
    });
  }

  installationService.registerInstaller({
    kind: PluginKind.MCP,
    install: request => {
      const progress = createPluginOperationReporter(
        undefined,
        undefined,
        PluginKind.MCP,
        request.operation === MarketplaceInstallOperation.UPDATE
          ? PluginOperationAction.SAVE
          : PluginOperationAction.INSTALL,
      );
      const report = (stage: PluginOperationStage) => {
        progress.report(stage);
        request.onProgress?.({ stage, percent: 0 });
      };
      report(PluginOperationStage.QUEUED);
      return runMcpMutationExclusive(async syncConfig => {
        report(PluginOperationStage.VALIDATING);
        if (request.payload.kind !== PluginKind.MCP) {
          return { success: false, error: 'Invalid MCP installation payload' };
        }
        const requestTimeoutSeconds = request.payload.config.requestTimeoutSeconds;
        if (
          requestTimeoutSeconds !== undefined &&
          requestTimeoutSeconds !== null &&
          !isValidMcpRequestTimeoutSeconds(requestTimeoutSeconds)
        ) {
          return {
            success: false,
            error: 'MCP request timeout must be an integer between 1 and 86400 seconds.',
          };
        }
        const store = getStore();
        if (request.operation === MarketplaceInstallOperation.UPDATE) {
          const targetId =
            request.origin === PluginInstallOrigin.CUSTOM
              ? request.payload.targetId
              : store
                  .listServers()
                  .find(server => server.registryId === request.marketplacePluginId)?.id;
          if (!targetId) return { success: false, error: 'Installed MCP server was not found' };
          const previousState = store.getServer(targetId);
          if (!previousState)
            return { success: false, error: 'Installed MCP server was not found' };
          const nextName = request.payload.config.name?.trim();
          const disabledMarker = request.origin === PluginInstallOrigin.CUSTOM
            ? await editableDisabledMarker(nextName || previousState.name) : undefined;
          if (
            nextName &&
            nextName !== previousState.name &&
            !disabledMarker &&
            (await conflictsWithNativeName(nextName))
          ) {
            return { success: false, error: MCP_NAME_CONFLICT_ERROR };
          }
          report(PluginOperationStage.SAVING_CONFIGURATION);
          const updated = store.updateServer(targetId, {
            ...request.payload.config,
            registryId:
              request.origin === PluginInstallOrigin.MARKETPLACE
                ? request.marketplacePluginId
                : request.payload.config.registryId,
          });
          if (!updated) return { success: false, error: 'Installed MCP server was not found' };
          report(PluginOperationStage.APPLYING_CONFIGURATION);
          await syncMcpMutation(
            syncConfig,
            () => store.restoreServer(previousState),
            report,
            request.operationContext,
            disabledMarker,
          );
          return { success: true, pluginId: updated.id };
        }

        const config = request.payload.config;
        if (typeof config.name !== 'string' || !config.name.trim()) {
          return { success: false, error: 'MCP server name is required' };
        }
        if (!config.transportType) {
          return { success: false, error: 'MCP transport type is required' };
        }
        const disabledMarker = request.origin === PluginInstallOrigin.CUSTOM
          ? await editableDisabledMarker(config.name.trim()) : undefined;
        if (!disabledMarker && await conflictsWithNativeName(config.name.trim())) {
          return { success: false, error: MCP_NAME_CONFLICT_ERROR };
        }
        if (
          request.origin === PluginInstallOrigin.MARKETPLACE &&
          store.listServers().some(server => server.registryId === request.marketplacePluginId)
        ) {
          return { success: false, error: 'MCP server is already installed' };
        }
        report(PluginOperationStage.SAVING_CONFIGURATION);
        const created = store.createServer({
          ...config,
          name: config.name,
          transportType: config.transportType,
          registryId:
            request.origin === PluginInstallOrigin.MARKETPLACE
              ? request.marketplacePluginId
              : config.registryId,
        });
        report(PluginOperationStage.APPLYING_CONFIGURATION);
        await syncMcpMutation(
          syncConfig,
          () => {
            store.deleteServer(created.id);
          },
          report,
          request.operationContext,
          disabledMarker,
        );
        return { success: true, pluginId: created.id };
      })
        .then(progress.result)
        .catch(error =>
          progress.result({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to save MCP configuration',
          }),
        )
        .finally(progress.finish);
    },
  });

  ipcMain.handle('mcp:list', () =>
    runConfigMutationExclusive(async () => {
      try {
        try {
          await discoverExternalServers();
        } catch (error) {
          console.warn(
            '[OpenClawMcp] Failed to discover externally installed MCP servers:',
            error instanceof Error ? error.message : String(error),
          );
        }
        return { success: true, servers: listServers() };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list MCP servers',
        };
      }
    }),
  );

  ipcMain.handle('mcp:listExtensionServers', async () => {
    try {
      const extensionServers = await listManagedExtensionServers();
      return {
        success: true,
        extensionServers,
      };
    } catch (error) {
      console.warn(
        '[OpenClawMcp] Failed to discover extension-provided MCP servers:',
        error instanceof Error ? error.message : String(error),
      );
      return { success: false, extensionServers: [] };
    }
  });

  ipcMain.handle(
    ExtensionMcpIpc.SetEnabled,
    (event, input: unknown, context?: PluginOperationContext) => {
      const progress = createPluginOperationReporter(
        event,
        context,
        PluginKind.MCP,
        (input as { enabled?: unknown } | null)?.enabled === true
          ? PluginOperationAction.ENABLE
          : PluginOperationAction.DISABLE,
      );
      progress.report(PluginOperationStage.QUEUED);
      return runConfigMutationExclusive(() => extensionSettings.setEnabled(input, progress.report))
        .then(progress.result)
        .finally(progress.finish);
    },
  );
  ipcMain.handle(ExtensionMcpIpc.ReadSettings, (_event, id: unknown) =>
    runConfigMutationExclusive(() => extensionSettings.readSettings(id)),
  );

  ipcMain.handle(
    'mcp:create',
    async (event, data: McpServerFormData, context?: PluginOperationContext) => {
      const progress = createPluginOperationReporter(
        event,
        context,
        PluginKind.MCP,
        PluginOperationAction.INSTALL,
      );
      try {
        const installResult = await installationService.install({
          operation: MarketplaceInstallOperation.INSTALL,
          origin: PluginInstallOrigin.CUSTOM,
          ...(context ? { operationContext: context } : {}),
          payload: { kind: PluginKind.MCP, config: data },
          onProgress: update => {
            const stage = toPluginOperationStage(update.stage);
            if (stage) progress.report(stage);
          },
        });
        if (!installResult.success) return progress.result(installResult);
        progress.report(PluginOperationStage.REFRESHING_INVENTORY);
        return { success: true, ...refreshServersAfterMutation() };
      } catch (error) {
        return progress.result({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to create MCP server',
        });
      } finally {
        progress.finish();
      }
    },
  );

  ipcMain.handle(
    'mcp:update',
    async (
      event,
      id: string,
      data: Partial<McpServerFormData>,
      context?: PluginOperationContext,
    ) => {
      const progress = createPluginOperationReporter(
        event,
        context,
        PluginKind.MCP,
        PluginOperationAction.SAVE,
      );
      try {
        const installResult = await installationService.install({
          operation: MarketplaceInstallOperation.UPDATE,
          origin: PluginInstallOrigin.CUSTOM,
          ...(context ? { operationContext: context } : {}),
          payload: { kind: PluginKind.MCP, config: data, targetId: id },
          onProgress: update => {
            const stage = toPluginOperationStage(update.stage);
            if (stage) progress.report(stage);
          },
        });
        if (!installResult.success) return progress.result(installResult);
        progress.report(PluginOperationStage.REFRESHING_INVENTORY);
        return { success: true, ...refreshServersAfterMutation() };
      } catch (error) {
        return progress.result({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update MCP server',
        });
      } finally {
        progress.finish();
      }
    },
  );

  ipcMain.handle('mcp:delete', (event, id: string, context?: PluginOperationContext) =>
    runMcpMutationWithProgress(
      event,
      context,
      PluginOperationAction.REMOVE,
      async (syncConfig, report) => {
        try {
          if (typeof id !== 'string' || !id.trim()) {
            return { success: false, error: 'MCP server id is required' };
          }
          const store = getStore();
          report(PluginOperationStage.UNINSTALLING);
          const previousState = store.getServer(id.trim());
          if (!previousState || !store.deleteServer(id.trim())) {
            return { success: false, error: 'MCP server was not found' };
          }
          await syncMcpMutation(syncConfig, () => store.restoreServer(previousState), report);
          onMarketplacePluginDeleted?.(PluginKind.MCP, id.trim());
          report(PluginOperationStage.REFRESHING_INVENTORY);
          return { success: true, ...refreshServersAfterMutation() };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to delete MCP server',
          };
        }
      },
    ),
  );

  ipcMain.handle(
    'mcp:setEnabled',
    (event, options: { id: string; enabled: boolean }, context?: PluginOperationContext) =>
      runMcpMutationWithProgress(
        event,
        context,
        options?.enabled === true ? PluginOperationAction.ENABLE : PluginOperationAction.DISABLE,
        async (syncConfig, report) => {
          try {
            if (
              typeof options?.id !== 'string' ||
              !options.id.trim() ||
              typeof options.enabled !== 'boolean'
            ) {
              return { success: false, error: 'MCP server id and enabled state are required' };
            }
            const store = getStore();
            const previousState = store.getServer(options.id.trim());
            if (!previousState) return { success: false, error: 'MCP server was not found' };
            const disabledMarker = options.enabled ? await editableDisabledMarker(previousState.name) : undefined;
            report(PluginOperationStage.SAVING_CONFIGURATION);
            if (!store.setEnabled(options.id.trim(), options.enabled)) {
              return { success: false, error: 'MCP server was not found' };
            }
            await syncMcpMutation(syncConfig, () => store.restoreServer(previousState), report, undefined, disabledMarker);
            report(PluginOperationStage.REFRESHING_INVENTORY);
            return { success: true, ...refreshServersAfterMutation() };
          } catch (error) {
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Failed to update MCP server',
            };
          }
        },
      ),
  );

  ipcMain.handle('mcp:syncConfig', (event, context?: PluginOperationContext) =>
    runMcpMutationWithProgress(event, context, PluginOperationAction.SYNC, async syncConfig => {
      try {
        const result = await syncConfig();
        return { success: !result.error, tools: result.tools, error: result.error };
      } catch (error) {
        return {
          success: false,
          tools: 0,
          error: error instanceof Error ? error.message : 'Failed to sync MCP configuration',
        };
      }
    }),
  );

  ipcMain.handle('mcp:probe', async (_event, id: string) => {
    try {
      const result = await probeServer(id);
      return { success: true, result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to probe MCP server',
      };
    }
  });

  ipcMain.handle('mcp:readResource', async (_event, options: { id: string; uri: string }) => {
    try {
      const result = await readResource(options.id, options.uri);
      return { success: true, result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read MCP resource',
      };
    }
  });
};
