import path from 'node:path';

import { app, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';

import type { AppPluginSnapshot } from '../../../../plugins/sdk/app-plugin-sdk/contracts';
import {
  CoworkSessionExportFailure,
  CoworkSessionExportFormat,
  type CoworkSessionExportInput,
  CoworkSessionExportIpc,
  type CoworkSessionExportProgress,
  type CoworkSessionExportProgressEvent,
  type CoworkSessionExportResult,
  CoworkSessionExportStage,
} from '../../../shared/cowork/sessionExport';
import { readSessionExportMcpAppBranding } from '../../../shared/cowork/sessionExportMcpAppBranding';
import { buildCoworkSessionKey } from '../../../shared/cowork/sessionKey';
import type { SessionRunTiming } from '../../../shared/cowork/sessionRun';
import type { WebpageEmbedConnection } from '../../chat/embed/webpageEmbedMounts';
import { t } from '../../core/i18n';
import { getWorkspaceDialogOwner } from '../../core/window/workspaceWindowManager';
import {
  exportSessionToFile,
  type SessionExportAttachmentReader,
  SessionExportHistoryError,
} from '../../cowork/sessionExport/exportSession';
import { buildSessionExportFileName } from '../../cowork/sessionExport/fileName';
import type { CoworkSession } from '../../data/coworkStore';
import type { OpenClawRuntimeAdapter } from '../../engine';

type Dependencies = {
  isAllowedSender: (event: IpcMainInvokeEvent) => boolean;
  getSession: (sessionId: string) => CoworkSession | undefined | null;
  getSessionRuns: (sessionId: string) => readonly SessionRunTiming[];
  getRuntime: () => Pick<OpenClawRuntimeAdapter, 'getGatewayClient' | 'getGatewayClientGeneration' | 'getAutomaticErrorRetryActivity'> | null;
  getAppPluginSnapshots: () => readonly AppPluginSnapshot[];
  getHostedCanvas?: () => WebpageEmbedConnection | null;
  readAttachment?: SessionExportAttachmentReader;
  isExternalSessionExecuting: (sessionId: string) => boolean;
};

const PROGRESS_INTERVAL_MS = 100;

function parseInput(value: unknown): CoworkSessionExportInput | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { sessionId, format, includeRawData } = value as Record<string, unknown>;
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 512 ||
    sessionId !== sessionId.trim()) return;
  if (format === CoworkSessionExportFormat.Html) return { sessionId, format };
  if ((format === undefined || format === CoworkSessionExportFormat.Json) &&
    typeof includeRawData === 'boolean') {
    return { sessionId, includeRawData };
  }
}

function getBinding(session: CoworkSession) {
  const keys = new Set([
    session.nativeSessionKey,
    session.external?.sessionKey,
    session.historyBinding?.sessionKey,
  ].filter(Boolean));
  if (keys.size > 1) return;
  const [savedKey] = keys;
  const sessionKey = savedKey ||
    (!session.external && buildCoworkSessionKey(session.id, session.agentId || undefined));
  if (sessionKey) return { sessionKey, nativeSessionId: session.historyBinding?.nativeSessionId };
}

export function registerCoworkSessionExport({
  isAllowedSender,
  getSession,
  getSessionRuns,
  getRuntime,
  getAppPluginSnapshots,
  getHostedCanvas,
  readAttachment,
  isExternalSessionExecuting,
}: Dependencies): void {
  const exporting = new Set<number>();
  ipcMain.handle(CoworkSessionExportIpc.Export, async (event, value: unknown): Promise<CoworkSessionExportResult> => {
    const input = parseInput(value);
    const { sender, senderFrame } = event;
    if (!input || !isAllowedSender(event) || exporting.has(sender.id))
      return { success: false, reason: CoworkSessionExportFailure.Unavailable };

    const controller = new AbortController();
    const destroyed = () => controller.abort();
    const progressId = (value as Record<string, unknown>).requestId;
    let lastProgress: CoworkSessionExportProgress | undefined;
    let lastProgressTime = 0;
    const reportProgress = typeof progressId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/u.test(progressId)
      ? (progress: CoworkSessionExportProgress) => {
        try {
          if (controller.signal.aborted || !senderFrame || sender.isDestroyed() ||
            event.senderFrame !== senderFrame || !isAllowedSender(event)) return;
          const now = Date.now();
          if (lastProgress?.stage === progress.stage && lastProgress.total === progress.total) {
            if (lastProgress.completed === progress.completed) return;
            if (progress.completed !== progress.total && now - lastProgressTime < PROGRESS_INTERVAL_MS) return;
          }
          const payload: CoworkSessionExportProgressEvent = { requestId: progressId, ...progress };
          senderFrame.send(CoworkSessionExportIpc.Progress, payload);
          lastProgress = progress;
          lastProgressTime = now;
        } catch {
          // Progress is advisory and can lose its target while a file operation is ending.
        }
      }
      : undefined;
    exporting.add(sender.id);
    sender.once('destroyed', destroyed);
    try {
      const session = getSession(input.sessionId);
      const binding = session && getBinding(session);
      const runtime = getRuntime();
      const client = runtime?.getGatewayClient();
      if (!session || !binding || !runtime || !client)
        return { success: false, reason: CoworkSessionExportFailure.Unavailable };
      const generation = runtime.getGatewayClientGeneration();
      const html = input.format === CoworkSessionExportFormat.Html;
      const workspaceCwd = session.cwd;
      const assertCurrent = () => {
        controller.signal.throwIfAborted();
        const current = getSession(input.sessionId);
        const currentBinding = current && getBinding(current);
        if (!isAllowedSender(event) || currentBinding?.sessionKey !== binding.sessionKey ||
          currentBinding.nativeSessionId !== binding.nativeSessionId || getRuntime() !== runtime ||
          runtime.getGatewayClient() !== client || runtime.getGatewayClientGeneration() !== generation)
          throw new SessionExportHistoryError('history_changed');
        if (runtime.getAutomaticErrorRetryActivity().sessionIds.includes(session.id) ||
          isExternalSessionExecuting(session.id))
          throw new SessionExportHistoryError('running');
      };
      assertCurrent();
      const owner = getWorkspaceDialogOwner(sender);
      const options = {
        title: t('sessionExportMain'),
        defaultPath: path.join(app.getPath('downloads'), html
          ? buildSessionExportFileName(session.title, CoworkSessionExportFormat.Html)
          : buildSessionExportFileName(session.title)),
        filters: html ? [{ name: 'HTML', extensions: ['html'] }] : [{ name: 'JSON', extensions: ['json'] }],
      };
      const result = owner
        ? await dialog.showSaveDialog(owner, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath || controller.signal.aborted)
        return { success: true, canceled: true };

      assertCurrent();
      const { signal } = controller;
      let hostedCanvas: WebpageEmbedConnection | undefined;
      let runTimings: readonly SessionRunTiming[] | undefined;
      if (html) {
        try {
          runTimings = getSessionRuns(session.id);
        } catch {
          // The authorized history remains exportable without local run receipts.
        }
        try {
          const candidate = getHostedCanvas?.();
          if (candidate?.client === client && candidate.canvas?.generation === generation && candidate.isCurrent()) {
            hostedCanvas = candidate;
          }
        } catch {
          // Hosted pages are optional, even when the Canvas lease is unavailable.
        }
      }
      const suppliedBranding = html ? (value as Record<string, unknown>).mcpAppBranding : undefined;
      const iconCatalog = suppliedBranding === undefined ? undefined
        : readSessionExportMcpAppBranding(
          suppliedBranding, (await import('../../cowork/sessionExport/mcpAppBranding')).isSessionExportMcpAppIcon,
        );
      const mcpAppBranding = iconCatalog?.sessionKey === binding.sessionKey &&
        (!binding.nativeSessionId || iconCatalog.nativeSessionId === binding.nativeSessionId) ? iconCatalog : undefined;
      reportProgress?.({ stage: CoworkSessionExportStage.ReadingHistory });
      await exportSessionToFile({
        destination: result.filePath,
        session,
        input,
        binding,
        runTimings,
        mcpAppBranding,
        request: (method, params) => client.request<unknown>(method, params, { timeoutMs: 30_000, signal }),
        assertCurrent,
        signal,
        applicationUrl: html ? event.senderFrame?.url : undefined,
        getAppPluginSnapshots,
        hostedCanvas,
        readAttachment,
        onProgress: reportProgress,
        isWorkspaceCurrent: () => getSession(input.sessionId)?.cwd === workspaceCwd,
      });
      return { success: true, canceled: false };
    } catch (error) {
      if (controller.signal.aborted) return { success: true, canceled: true };
      if (error instanceof SessionExportHistoryError) {
        const reason = error.reason === 'history_changed' ? CoworkSessionExportFailure.Changed
          : error.reason === 'running' ? CoworkSessionExportFailure.Running : CoworkSessionExportFailure.Unavailable;
        return { success: false, reason };
      }
      return { success: false, reason: CoworkSessionExportFailure.Failed };
    } finally {
      sender.removeListener('destroyed', destroyed);
      exporting.delete(sender.id);
    }
  });
}
