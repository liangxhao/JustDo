import type { AppPluginSnapshot } from '../../../../plugins/sdk/app-plugin-sdk/contracts';
import {
  CoworkSessionExportFormat,
  type CoworkSessionExportOptions,
  type CoworkSessionExportProgress,
  CoworkSessionExportStage,
} from '../../../shared/cowork/sessionExport';
import type { SessionExportMcpAppBranding } from '../../../shared/cowork/sessionExportMcpAppBranding';
import type { SessionRunTiming } from '../../../shared/cowork/sessionRun';
import {
  ArtifactRpcMethod,
  readTranscriptImageArtifactDownload,
  readTranscriptImageArtifactId,
} from '../../../shared/openclaw/artifacts';
import type { WebpageEmbedConnection } from '../../chat/embed/webpageEmbedMounts';
import {
  readSessionExportHistory,
  type SessionExportHistoryPage,
  type SessionExportHistoryPageProjection,
  type SessionExportHistoryRequest,
  type SessionExportSnapshotCheck,
} from './history';
import type { SessionExportManagedMediaReader } from './html/attachments';
import type { JsonExportOptions } from './jsonDocument';
import { writeSessionExportFile } from './writeJson';

export { SessionExportHistoryError } from './history';

export type SessionExportAttachmentReader = (request: {
  source: string;
  sessionKey: string;
  signal: AbortSignal;
}) => ReturnType<SessionExportManagedMediaReader>;

export async function exportSessionToFile(options: {
  destination: string;
  input: CoworkSessionExportOptions;
  session: JsonExportOptions['session'] & { modelRef?: string };
  binding: { sessionKey: string; nativeSessionId?: string };
  runTimings?: readonly SessionRunTiming[];
  mcpAppBranding?: SessionExportMcpAppBranding;
  request: SessionExportHistoryRequest;
  assertCurrent: () => void;
  signal: AbortSignal;
  applicationUrl: string | undefined;
  getAppPluginSnapshots: () => readonly AppPluginSnapshot[];
  hostedCanvas?: WebpageEmbedConnection;
  readAttachment?: SessionExportAttachmentReader;
  onProgress?: (progress: CoworkSessionExportProgress) => void;
  isWorkspaceCurrent?: () => boolean;
}): Promise<void> {
  const { destination, input, session, binding, request, assertCurrent, signal, readAttachment, onProgress } = options;
  const readHistory = async (
    onPage: SessionExportHistoryPage,
    assertSource = assertCurrent,
    projectPage?: SessionExportHistoryPageProjection,
    deferSnapshotCheck?: (verify: SessionExportSnapshotCheck) => void,
  ) => {
    const history = await readSessionExportHistory({
      ...binding,
      signal,
      onPage,
      projectPage,
      deferSnapshotCheck,
      onProgress: onProgress && ((completed, total) => {
        onProgress({ stage: CoworkSessionExportStage.ReadingHistory, completed, total });
      }),
      request: async (method, params) => {
        assertSource();
        try {
          return await request(method, params);
        } finally {
          assertSource();
        }
      },
    });
    onProgress?.({ stage: CoworkSessionExportStage.WritingFile });
    return history;
  };

  if (input.format === CoworkSessionExportFormat.Html) {
    const { exportSessionHtml } = await import('./html/exportHtml');
    const readHostedPage = options.hostedCanvas && (await import('./html/readHostedPage'))
      .createSessionExportHostedPageReader(options.hostedCanvas, assertCurrent);
    assertCurrent();
    await exportSessionHtml({
      destination,
      session: { title: session.title, createdAt: session.createdAt, cwd: session.cwd },
      sessionKey: binding.sessionKey,
      runTimings: options.runTimings,
      mcpAppBranding: options.mcpAppBranding,
      readHistory,
      assertCurrent,
      signal,
      applicationUrl: options.applicationUrl,
      getAppPluginSnapshots: options.getAppPluginSnapshots,
      readHostedPage,
      isWorkspaceCurrent: options.isWorkspaceCurrent,
      onWritingProgress: onProgress && ((completed, total) => {
        onProgress({ stage: CoworkSessionExportStage.WritingFile, completed, total });
      }),
      readAttachment: readAttachment && (source => readAttachment({ source, sessionKey: binding.sessionKey, signal })),
      async readToolImage(image) {
        if (!readTranscriptImageArtifactId(image.id) ||
          image.messageSeq === undefined || !Number.isSafeInteger(image.messageSeq) || image.messageSeq < 1) return;
        const { sessionKey } = binding;
        const value = await request(ArtifactRpcMethod.DOWNLOAD, { sessionKey, artifactId: image.id });
        const downloaded = readTranscriptImageArtifactDownload(value, sessionKey, image);
        if (downloaded) {
          return { bytes: Buffer.from(downloaded.data, 'base64'), mimeType: downloaded.mimeType };
        }
      },
    });
    return;
  }

  await writeSessionExportFile({
    destination,
    document: {
      session,
      sessionKey: binding.sessionKey,
      includeRawData: input.includeRawData,
      model: session.modelRef,
    },
    readHistory,
    assertCurrent,
    signal,
  });
}
