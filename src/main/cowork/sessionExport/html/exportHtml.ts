import type { AppPluginSnapshot } from '../../../../../plugins/sdk/app-plugin-sdk/contracts';
import { getLanguage } from '../../../core/i18n';
import type { SessionExportHistoryPage, SessionExportHistoryPageProjection, SessionExportSnapshotCheck } from '../history';
import type { SessionExportManagedMediaReader, SessionExportToolImageReader } from './attachments';
import { enrichSessionExportCompactions } from './historyCompactions';
import { enrichSessionExportFailures } from './historyFailures';
import { createSessionExportPresentationFilter } from './presentation';
import { createSessionExportDiagramRenderer } from './renderer';
import { writeSessionExportHtmlFile } from './writeHtml';

export async function exportSessionHtml(options: {
  destination: string;
  session: { title: string; createdAt: number; cwd?: string };
  sessionKey: string;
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
  isWorkspaceCurrent?: () => boolean;
  onWritingProgress?: (completed: number, total: number) => void;
}): Promise<void> {
  const {
    destination, session, readHistory, assertCurrent, signal, applicationUrl,
    getAppPluginSnapshots, readAttachment, readToolImage,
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
  const diagrams = createSessionExportDiagramRenderer({ ...rendererOptions, assertCurrent: assertHtmlCurrent });
  let verifySnapshot: SessionExportSnapshotCheck;
  try {
    await writeSessionExportHtmlFile({
      destination,
      session,
      sessionKey: options.sessionKey,
      language: getLanguage(),
      readHistory: onPage => readHistory(
        onPage,
        assertHtmlCurrent,
        async (messages, source) => {
          const visible = await presentation.filterPage(messages);
          const withFailures = await enrichSessionExportFailures(visible, source);
          return enrichSessionExportCompactions(withFailures, source);
        },
        verify => { verifySnapshot = verify; },
      ),
      assertCurrent: assertHtmlCurrent,
      beforePublish: () => verifySnapshot(),
      signal,
      renderDiagram: diagrams.renderDiagram,
      readAttachment: readAttachment && guardRead(readAttachment),
      readToolImage: guardRead(readToolImage),
      isWorkspaceCurrent: options.isWorkspaceCurrent,
      onWritingProgress: options.onWritingProgress,
    });
  } finally {
    presentation.close();
    diagrams.close();
  }
}
