import type { SessionExportMcpAppBranding } from '../../../../shared/cowork/sessionExportMcpAppBranding';
import type { SessionRunTiming } from '../../../../shared/cowork/sessionRun';
import type { LanguageType } from '../../../core/i18n';
import type { SessionExportHistoryPage } from '../history';
import { isRecord, projectSessionExportMessage } from '../messages';
import { type ExportRange, type ExportSpool, writeStagedExportFile } from '../spool';
import { projectSessionExportAttachmentCompanions } from './attachmentCompanions';
import {
  createSessionExportAttachments,
  type SessionExportManagedMediaReader,
  type SessionExportToolImageReader,
} from './attachments';
import { hasSessionExportCompaction } from './compactionTimeline';
import { inspectSessionExportHtml, renderSessionExportHtml, type SessionExportDiagramRender } from './document';
import { hasIndexedSessionExportError } from './errorRows';
import type { SessionExportHostedPreviewRender } from './hostedPagePreview';
import type { SessionExportHtmlPreviewRender } from './htmlPreview';
import { readSessionExportReset } from './reset';

/** Read oldest pages first, holding only one serialized message across chunks. */
async function* readHtmlMessages(spool: ExportSpool, pages: readonly ExportRange[], signal: AbortSignal, skip = 0) {
  for (let index = pages.length - 1; index >= 0; index--) {
    const parts: Buffer[] = [];
    for await (const chunk of spool.read(pages[index])) {
      let start = 0;
      for (let end = chunk.indexOf('\n'); end !== -1; end = chunk.indexOf('\n', start)) {
        signal.throwIfAborted();
        parts.push(chunk.subarray(start, end));
        if (skip > 0) skip--;
        else yield JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
        parts.length = 0;
        start = end + 1;
      }
      if (start < chunk.length) parts.push(chunk.subarray(start));
    }
    if (parts.length) throw new Error('Session export message could not be read');
  }
}

async function* reportRenderedRows(
  messages: AsyncIterable<unknown>,
  total: number,
  onProgress: (completed: number, total: number) => void,
) {
  let completed = 0;
  onProgress(completed, total);
  for await (const message of messages) {
    yield message;
    // The consumer asks for the next row only after rendering this one.
    onProgress(++completed, total);
  }
}

/** HTML pages stay in a private spool until the export has passed its source checks. */
export async function writeSessionExportHtmlFile(options: {
  destination: string;
  session: { title: string; createdAt: number; cwd?: string };
  sessionKey?: string;
  runTimings?: readonly SessionRunTiming[];
  language: LanguageType;
  readHistory: (onPage: SessionExportHistoryPage) => Promise<unknown>;
  assertCurrent: () => void;
  beforePublish?: () => Promise<void>;
  signal: AbortSignal;
  renderDiagram?: SessionExportDiagramRender;
  renderHtmlPreview?: SessionExportHtmlPreviewRender;
  renderHostedPreview?: SessionExportHostedPreviewRender;
  readAttachment?: SessionExportManagedMediaReader;
  readToolImage?: SessionExportToolImageReader;
  isWorkspaceCurrent?: () => boolean;
  mcpAppBranding?: SessionExportMcpAppBranding;
  onWritingProgress?: (completed: number, total: number) => void;
}): Promise<void> {
  const {
    destination, session, language, readHistory, assertCurrent, signal, renderDiagram,
    readAttachment, readToolImage, isWorkspaceCurrent, onWritingProgress,
  } = options;
  const attachments = await createSessionExportAttachments({
    destination, cwd: session.cwd, assertCurrent, signal, readAttachment, readToolImage,
    isWorkspaceCurrent,
  });
  try {
    await writeStagedExportFile({
      destination: attachments.destination,
      signal,
      beforePublish: options.beforePublish,
      assertCurrent: () => {
        assertCurrent();
        attachments.assertDestination();
      },
    }, async spool => {
      const pages: ExportRange[] = [];
      let hasReset = false;
      let indexErrors = false;
      let indexCompactions = false;
      let stagedRows = 0;
      const history = await readHistory(async messages => {
        const offset = spool.offset;
        for (const message of messages) {
          signal.throwIfAborted();
          hasReset ||= readSessionExportReset(message);
          indexErrors ||= hasIndexedSessionExportError(message);
          indexCompactions ||= hasSessionExportCompaction(message);
          const row = JSON.stringify(projectSessionExportMessage(message)) ?? 'null';
          await spool.append(`${row}\n`);
        }
        if (spool.offset !== offset) pages.push({ offset, bytes: spool.offset - offset });
        stagedRows += messages.length;
      });
      const branding = options.mcpAppBranding;
      const mcpAppBranding = branding && branding.sessionKey === options.sessionKey &&
        isRecord(history) && branding.nativeSessionId === history.runtimeSessionId ? branding : undefined;
      async function* renderStagedHtml() {
        const presentation = hasReset || indexErrors || indexCompactions
          ? await inspectSessionExportHtml(readHtmlMessages(spool, pages, signal), { indexErrors, indexCompactions })
          : undefined;
        const skip = presentation?.skip ?? 0;
        const messages = projectSessionExportAttachmentCompanions(
          readHtmlMessages(spool, pages, signal, skip), options.sessionKey,
        );
        yield* renderSessionExportHtml(
          {
            ...session, language, renderDiagram, renderHtmlPreview: options.renderHtmlPreview,
            renderHostedPreview: options.renderHostedPreview,
            resolveAttachment: attachments.resolve, presentation, mcpAppBranding, runTimings: options.runTimings,
          },
          onWritingProgress ? reportRenderedRows(messages, stagedRows - skip, onWritingProgress) : messages,
        );
      }
      return renderStagedHtml();
    });
  } catch (error) {
    await attachments.discard().catch(() => {});
    throw error;
  }
}
