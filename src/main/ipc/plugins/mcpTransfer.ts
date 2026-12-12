import { type BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';

import { getUserMcpManagement } from '../../../shared/plugins/management';
import {
  type McpImportCommitReceipt,
  type McpImportResultQuery,
  type McpImportResultRead,
  McpTransferIpc,
  type McpTransferResult,
} from '../../../shared/plugins/mcpTransfer';
import { toMcpExportRow } from '../../../shared/plugins/mcpTransferFormat';
import type { PluginOperationContext } from '../../../shared/plugins/pluginOperation';
import type { McpServerRecord } from '../../plugins/mcp';
import { type McpTransferOwner, McpTransferService } from '../../plugins/mcp/mcpTransferService';

interface TransferDependencies {
  getMainWindow: () => BrowserWindow | null;
  readNames: () => Promise<ReadonlySet<string>>;
  readServers: () => Promise<McpServerRecord[]>;
  commit: (
    event: IpcMainInvokeEvent,
    owner: McpTransferOwner,
    input: unknown,
    context?: PluginOperationContext,
  ) => Promise<McpTransferResult<McpImportCommitReceipt>>;
  service: McpTransferService;
}

const IMPORT_RESULT_LIMIT = 16;

type ImportAttempt = {
  owner: McpTransferOwner;
  result: Promise<McpTransferResult<McpImportCommitReceipt>>;
  settled: boolean;
};

function importResultKey(token: unknown, requestId: unknown): string | undefined {
  if (typeof token !== 'string' || !token || token.length > 128 ||
      typeof requestId !== 'string' || !requestId || requestId.length > 128) return undefined;
  return JSON.stringify([token, requestId]);
}

function ownsImport(attempt: ImportAttempt, owner: McpTransferOwner): boolean {
  return attempt.owner.window === owner.window && attempt.owner.frame === owner.frame &&
    attempt.owner.isCurrent();
}

export function registerMcpTransferHandlers(deps: TransferDependencies): void {
  const contentsGeneration = new WeakMap<WebContents, number>();
  const importResults = new Map<string, ImportAttempt>();
  const getOwner = (event: IpcMainInvokeEvent): McpTransferOwner | undefined => {
    const window = deps.getMainWindow();
    const frame = event.senderFrame;
    const sender = event.sender;
    if (!window || !frame) return undefined;
    const isMainFrame = () =>
      window === deps.getMainWindow() &&
      !window.isDestroyed() &&
      !sender.isDestroyed() &&
      window.webContents === sender &&
      sender.mainFrame === frame;
    if (!isMainFrame()) return undefined;
    if (!contentsGeneration.has(sender)) {
      contentsGeneration.set(sender, 0);
      const invalidate = () => {
        contentsGeneration.set(sender, (contentsGeneration.get(sender) ?? 0) + 1);
        if (deps.getMainWindow() === window) {
          deps.service.invalidatePreviews();
          importResults.clear();
        }
      };
      sender.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) invalidate();
      });
      sender.on('render-process-gone', invalidate);
      sender.once('destroyed', invalidate);
    }
    const generation = contentsGeneration.get(sender);
    const isCurrent = () => isMainFrame() && contentsGeneration.get(sender) === generation;
    return { window, frame, isCurrent };
  };

  const register = <T>(
    channel: string,
    action: (
      owner: McpTransferOwner,
      event: IpcMainInvokeEvent,
      input: unknown,
      context?: PluginOperationContext,
    ) => Promise<McpTransferResult<T>>,
  ) => {
    ipcMain.handle(channel, async (event, input: unknown, context?: PluginOperationContext) => {
      try {
        const owner = getOwner(event);
        if (!owner) return { success: false, code: 'forbidden' };
        return await action(owner, event, input, context);
      } catch {
        return { success: false, code: 'unavailable' };
      }
    });
  };

  register(McpTransferIpc.PreviewImport, (owner, _event, input) =>
    deps.service.previewImport(owner, input, deps.readNames),
  );
  register(McpTransferIpc.CommitImport, (owner, event, input, context) => {
    const key = importResultKey((input as { token?: unknown } | null)?.token, context?.requestId);
    const existing = key ? importResults.get(key) : undefined;
    if (existing && ownsImport(existing, owner)) return existing.result;
    const operation = deps.commit(event, owner, input, context);
    if (key) {
      const result = operation.then(
        (outcome): McpTransferResult<McpImportCommitReceipt> => {
          if (!outcome.success) return outcome;
          // Retain the batch receipt without the full configuration and credentials.
          const { imported, skipped, configurationSyncFailed } = outcome.value;
          return { success: true, value: { imported, skipped, configurationSyncFailed } };
        },
        (): McpTransferResult<McpImportCommitReceipt> => ({ success: false, code: 'unavailable' }),
      );
      const attempt = { owner, result, settled: false };
      importResults.set(key, attempt);
      void result.then(() => {
        attempt.settled = true;
        const settled = [...importResults].filter(([, item]) => item.settled);
        for (const [oldest] of settled.slice(0, Math.max(0, settled.length - IMPORT_RESULT_LIMIT))) {
          importResults.delete(oldest);
        }
      });
    }
    return operation;
  });
  register<McpImportResultRead>(McpTransferIpc.ReadImportResult, async (owner, _event, input) => {
    const query = input as Partial<McpImportResultQuery> | null;
    const key = importResultKey(query?.token, query?.requestId);
    if (!key) return { success: false, code: 'invalid' };
    const attempt = importResults.get(key);
    if (attempt && !ownsImport(attempt, owner)) return { success: false, code: 'expired' };
    const result = await attempt?.result;
    // Read the Store directly. Discovery can re-import definitions left by failed recovery.
    const servers = await deps.readServers().catch((): undefined => undefined);
    if (!owner.isCurrent()) return { success: false, code: 'expired' };
    return {
      success: true,
      value: { result, servers: servers?.map(server => ({ ...server, ...getUserMcpManagement() })) },
    };
  });
  register(McpTransferIpc.ListExport, async owner => {
    const servers = await deps.readServers();
    if (!owner.isCurrent()) return { success: false, code: 'expired' };
    return { success: true, value: servers.map(toMcpExportRow) };
  });
  register(McpTransferIpc.PreviewExport, async (owner, _event, input) => {
    const servers = await deps.readServers();
    if (!owner.isCurrent()) return { success: false, code: 'expired' };
    return deps.service.previewExport(owner, input, servers);
  });
  register(McpTransferIpc.SaveExport, (owner, _event, input) =>
    deps.service.saveExport(owner, input),
  );
}
