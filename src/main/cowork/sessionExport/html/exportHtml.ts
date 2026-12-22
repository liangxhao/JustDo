import type { AppPluginSnapshot } from '../../../../../plugins/sdk/app-plugin-sdk/contracts';
import type { SessionExportMcpAppBranding } from '../../../../shared/cowork/sessionExportMcpAppBranding';
import type { SessionRunTiming } from '../../../../shared/cowork/sessionRun';
import { getLanguage } from '../../../core/i18n';
import type { SessionExportHistoryPage, SessionExportHistoryPageProjection, SessionExportSnapshotCheck } from '../history';
import type { SessionExportManagedMediaReader, SessionExportToolImageReader } from './attachments';
import { enrichSessionExportCompactions } from './historyCompactions';
import { enrichSessionExportFailures } from './historyFailures';
import { createSessionExportHostedPreview } from './hostedPagePreview';
import { createSessionExportPresentationFilter } from './presentation';
import type { SessionExportHostedPageReader } from './readHostedPage';
import { createSessionExportDiagramRenderer } from './renderer';
import { writeSessionExportHtmlFile } from './writeHtml';

export async function exportSessionHtml(options: {
  destination: string;
  session: { title: string; createdAt: number; cwd?: string };
  sessionKey: string;
  runTimings?: readonly SessionRunTiming[];
  readHistory: (
    onPage: SessionExportHistoryPage,
    assertSource: () => void,
    projectPage: SessionExportHistoryPageProjection,
    deferSnapshotCheck: (verify: SessionExportSnapshotCheck) => void,
  ) => Promise<unknown>;
  assertCurrent: () => void;
  signal: AbortSignal;
  applicationUrl: string | undefined;
  getAppPluginSnapshots: () => readonly AppPluginSnapshot[];
  readAttachment?: SessionExportManagedMediaReader;
  readToolImage: SessionExportToolImageReader;
  readHostedPage?: SessionExportHostedPageReader;
  isWorkspaceCurrent?: () => boolean;
  mcpAppBranding?: SessionExportMcpAppBranding;
  onWritingProgress?: (completed: number, total: number) => void;
}): Promise<void> {
  const {
    destination, session, readHistory, assertCurrent, signal, applicationUrl,
    getAppPluginSnapshots, readAttachment, readToolImage, readHostedPage,
  } = options;
  const rendererOptions = { applicationUrl, signal, assertCurrent };
  const presentation = createSessionExportPresentationFilter({ ...rendererOptions, getAppPluginSnapshots });
  const assertHtmlCurrent = () => {
    assertCurrent();
    presentation.assertCurrent();
  };
  const guardRead = <Source>(read: (source: Source) => ReturnType<SessionExportManagedMediaReader>) =>
    async (source: Source) => {
      assertHtmlCurrent();
      try {
        return await read(source);
      } catch {
        return undefined;
      } finally {
        assertHtmlCurrent();
      }
    };
  const renderer = createSessionExportDiagramRenderer({ ...rendererOptions, assertCurrent: assertHtmlCurrent });
  let verifySnapshot: SessionExportSnapshotCheck;
  try {
    await writeSessionExportHtmlFile({
      destination,
      session,
      sessionKey: options.sessionKey,
      runTimings: options.runTimings,
      language: getLanguage(),
      readHistory: onPage => readHistory(
        onPage,
        assertHtmlCurrent,
        async (messages, source) => {
          const visible = await presentation.filterPage(messages, {
            sessionKey: options.sessionKey, sessionId: source.sessionId,
          });
          const withFailures = await enrichSessionExportFailures(visible, source);
          return enrichSessionExportCompactions(withFailures, source);
        },
        verify => { verifySnapshot = verify; },
      ),
      assertCurrent: assertHtmlCurrent,
      beforePublish: () => verifySnapshot(),
      signal,
      renderDiagram: renderer.renderDiagram,
      renderHtmlPreview: renderer.prepareHtmlPreview,
      renderHostedPreview: readHostedPage && createSessionExportHostedPreview(readHostedPage, renderer, signal, assertHtmlCurrent),
      readAttachment: readAttachment && guardRead(readAttachment),
      readToolImage: guardRead(readToolImage),
      isWorkspaceCurrent: options.isWorkspaceCurrent,
      mcpAppBranding: options.mcpAppBranding,
      onWritingProgress: options.onWritingProgress,
    });
  } finally {
    presentation.close();
    renderer.close();
  }
}
