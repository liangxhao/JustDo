import { unwrapAssistantDeliverableSource } from '../../../../shared/openclaw/assistantDeliverables';
import { parseManagedOutgoingMediaSource } from '../../../../shared/openclaw/assistantMedia';
import {
  matchAssistantDocumentSupplement,
  readAssistantDocumentProducerSignature,
} from '../../../../shared/openclaw/assistantMediaSupplement';
import { stripOpenClawLogHintText } from '../../../../shared/openclaw/errorDisplay';
import { isRecord } from '../messages';
import { readSessionExportFailure } from './historyFailures';
import { passivePreviewKind } from './media';
import { isTrustedPeerInput, partitionAssistantDisplayText } from './text';
import { assistantMediaUrls, splitExportMedia } from './transcriptMedia';

type Row = Record<string, unknown>;
type SessionExportAttachmentCompanion = {
  originalPath: string;
  managedSource: string;
  title: string;
  mimeType?: string;
};

const attachmentCompanions = Symbol('attachmentCompanions');
const maxTrackedSignatureChars = 128 * 1024;

export function readSessionExportAttachmentCompanions(row: unknown): readonly SessionExportAttachmentCompanion[] {
  return isRecord(row)
    ? (row as { [attachmentCompanions]?: readonly SessionExportAttachmentCompanion[] })[attachmentCompanions] ?? []
    : [];
}

function marker(row: Row) {
  return isRecord(row.__openclaw) ? row.__openclaw : undefined;
}

function isAssistantAttachmentRow(row: Row): boolean {
  const kind = marker(row)?.kind;
  return row.role === 'assistant' && (kind === undefined || kind === 'message') &&
    !isTrustedPeerInput(row) && !readSessionExportFailure(row);
}

function visibleDocumentPaths(row: Row): Set<string> {
  const sources = assistantMediaUrls(row);
  if (sources.length) return new Set(sources.map(source => unwrapAssistantDeliverableSource(source.trim())));

  // Without the native manifest, only use display text whose block boundaries
  // can be interpreted without reconstructing the assistant bubble.
  const content = row.content;
  if (Array.isArray(content) && !content.every(block => isRecord(block) && block.type === 'text' &&
    typeof block.text === 'string')) return new Set();
  const raw = Array.isArray(content) ? content.map(block => block.text as string).join('\n')
    : typeof content === 'string' ? content : typeof row.text === 'string' ? row.text : '';
  const visible = stripOpenClawLogHintText(partitionAssistantDisplayText(raw).text).replaceAll('[[audio_as_voice]]', '');
  return new Set(splitExportMedia(visible).flatMap(segment => segment.type === 'media' ? [segment.url] : []));
}

function mergeMatchedCompanion(
  producer: unknown, companion: unknown, sessionKey: string,
  hasEarlierProducer: (signature: string) => boolean,
): Row | undefined {
  if (!isRecord(producer) || !isRecord(companion) ||
    !isAssistantAttachmentRow(producer) || !isAssistantAttachmentRow(companion) ||
    companion.openclawDisplayContent !== undefined ||
    (Array.isArray(companion.attachments) && companion.attachments.length) ||
    (Array.isArray(companion.__justdoAttachedToolMessages) && companion.__justdoAttachedToolMessages.length)) return;

  const matched = matchAssistantDocumentSupplement(companion, [producer], 1, hasEarlierProducer);
  if (!matched?.documents.length) return;
  const visiblePaths = visibleDocumentPaths(producer);
  if (!matched.documents.every(({ path, managedSource, title, mimeType }) =>
    visiblePaths.has(path) && !passivePreviewKind(title, mimeType) &&
    parseManagedOutgoingMediaSource(managedSource, sessionKey))) return;

  const companions: SessionExportAttachmentCompanion[] = matched.documents.map(({ path, managedSource, title, mimeType }) => ({
    originalPath: path, managedSource, title, mimeType,
  }));
  return { ...producer, [attachmentCompanions]: companions };
}

/** Fold an exact adjacent native document supplement into its producer for HTML display. */
export async function* projectSessionExportAttachmentCompanions(
  messages: AsyncIterable<unknown>, sessionKey: string | undefined,
): AsyncGenerator<unknown> {
  if (!sessionKey) {
    yield* messages;
    return;
  }

  let pending: { row: unknown; suppressed?: true } | undefined;
  // Once the bounded index fills, keep companions independent until the next turn.
  let earlier: Set<string> | undefined = new Set();
  let signatureChars = 0;
  for await (const row of messages) {
    let suppressed: true | undefined;
    if (pending) {
      const previous = pending.row;
      const merged = !pending.suppressed &&
        mergeMatchedCompanion(previous, row, sessionKey, key => earlier?.has(key) ?? true);
      if (isRecord(previous)) {
        if (previous.role === 'user' || marker(previous)?.turnBoundary === true) {
          earlier = new Set();
          signatureChars = 0;
        }
        const key = earlier && readAssistantDocumentProducerSignature(previous);
        if (key && !earlier?.has(key)) {
          signatureChars += key.length;
          if (signatureChars > maxTrackedSignatureChars) earlier = undefined;
          else earlier?.add(key);
        }
      }
      if (merged) {
        suppressed = true;
        yield merged;
      } else {
        // Keep the physical position used by progress and the error index.
        yield pending.suppressed ? undefined : previous;
      }
    }
    pending = { row, suppressed };
  }
  if (pending) yield pending.suppressed ? undefined : pending.row;
}
