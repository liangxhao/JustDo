import { isGatewayInjectedModelRef, readModelRef } from '../providers/modelRef';
import { isLocalAssistantDeliverableSource, unwrapAssistantDeliverableSource } from './assistantDeliverables';
import { parseManagedOutgoingMediaSource } from './assistantMedia';
import { filterMediaDirectiveLines } from './mediaDirectives';

type MatchedDocument = {
  path: string;
  managedSource: string;
  title: string;
  artifactId?: string;
  mimeType?: string;
};

type DocumentSupplement = { documents: readonly MatchedDocument[]; messageSeq?: number };
const separateSupplement: DocumentSupplement = { documents: [] };

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function messageRecord(outer: Record<string, unknown> | undefined) {
  return typeof outer?.role === 'string' ? outer : record(outer?.message) ?? outer;
}

function displayContent(message: Record<string, unknown>): unknown {
  return Array.isArray(message.openclawDisplayContent) ? message.openclawDisplayContent : message.content ?? message.text;
}

function hasAdditionalMedia(message: Record<string, unknown> | undefined): boolean {
  return [message?.MediaPath, message?.MediaUrl, message?.MediaPaths, message?.MediaUrls,
    record(message?.openclawDelivery)?.mediaUrls, record(message?.__openclaw)?.media]
    .some(value => Array.isArray(value) ? value.length > 0 : Boolean(value));
}

function originalFileName(path: string): string | undefined {
  if (!/^(?:file|localfile):/iu.test(path)) return path.split(/[\\/]/u).pop();
  try {
    const leaf = new URL(path).pathname.split('/').pop();
    return leaf ? decodeURIComponent(leaf) : undefined;
  } catch {
    return undefined;
  }
}

function originalPathsByName(value: unknown): ReadonlyMap<string, string> | undefined {
  const outer = record(value);
  const producer = messageRecord(outer);
  if (producer?.role !== 'assistant' || producer.display === false || outer?.display === false ||
      isGatewayInjectedModelRef(readModelRef(producer))) return undefined;

  const manifest = record(producer.openclawDelivery) ?? record(outer?.openclawDelivery);
  const sources: unknown[] = Array.isArray(manifest?.mediaUrls) && manifest.mediaUrls.length ? manifest.mediaUrls : [];
  if (!sources.length) {
    const content = displayContent(producer);
    const text = Array.isArray(content) ? content.flatMap(value => {
      const block = record(value);
      return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
    }).join('\n') : typeof content === 'string' ? content : '';
    if (!/MEDIA[\t ]*:/iu.test(text)) return undefined;
    filterMediaDirectiveLines(text, source => {
      sources.push(source);
      return false;
    });
  }
  const pathsByName = new Map<string, string>();
  for (const source of sources) {
    if (typeof source !== 'string' || !isLocalAssistantDeliverableSource(source.trim())) return undefined;
    const path = unwrapAssistantDeliverableSource(source.trim());
    const name = originalFileName(path);
    const earlierPath = name ? pathsByName.get(name) : undefined;
    if (!name || (earlierPath && earlierPath !== path)) return undefined;
    pathsByName.set(name, path);
  }
  return pathsByName;
}

function documentNamesSignature(names: Iterable<string>): string {
  return JSON.stringify([...names].sort());
}

/** Only the exact name set is needed to recognize an earlier competing producer. */
export function readAssistantDocumentProducerSignature(value: unknown): string | undefined {
  const paths = originalPathsByName(value);
  return paths?.size ? documentNamesSignature(paths.keys()) : undefined;
}

/** An empty documents list leaves the indexed document supplement independent. */
export function matchAssistantDocumentSupplement(
  value: unknown,
  preceding: readonly unknown[],
  end = preceding.length,
  hasEarlierProducer?: (signature: string) => boolean,
): DocumentSupplement | undefined {
  const outer = record(value);
  const message = messageRecord(outer);
  if (message?.role !== 'assistant' || message.provider !== 'openclaw' || message.model !== 'gateway-injected') return undefined;
  const outerMarker = record(outer?.__openclaw);
  const marker = record(message.__openclaw) ?? outerMarker;
  const key = message.idempotencyKey ?? marker?.idempotencyKey;
  // The indexed append form identifies a native record shape for display.
  if (typeof key !== 'string' || !/:assistant-media:[1-9]\d*$/u.test(key)) return undefined;

  const content = displayContent(message);
  if (!Array.isArray(content) || content.length === 0) return undefined;
  const attachments: Record<string, unknown>[] = [];
  for (const item of content) {
    const block = record(item);
    const attachment = record(block?.attachment);
    if (block?.type !== 'attachment' || attachment?.kind !== 'document') return undefined;
    attachments.push(attachment);
  }
  if (outer?.display === false || message.display === false || marker?.truncated === true ||
      marker?.turnBoundary === true || message.provenance ||
      hasAdditionalMedia(message) || (outer !== message && hasAdditionalMedia(outer)) ||
      (typeof message.text === 'string' && message.text.trim())) return separateSupplement;

  const previous = preceding[end - 1];
  const previousOuter = record(previous);
  const producer = messageRecord(previousOuter);
  const producerMeta = record(producer?.__openclaw) ?? record(previousOuter?.__openclaw);
  const producerRun = producerMeta?.runId ?? producer?.runId;
  const companionRun = marker?.runId ?? message.runId;
  if (producerMeta?.truncated === true ||
      (typeof producerRun === 'string' && typeof companionRun === 'string' && producerRun !== companionRun) ||
      (typeof producerMeta?.seq === 'number' && typeof marker?.seq === 'number' &&
        producerMeta.seq + 1 !== marker.seq)) return separateSupplement;

  const pathsByName = originalPathsByName(previous);
  if (pathsByName?.size !== attachments.length) return separateSupplement;
  const documents = new Map<string, MatchedDocument>();
  const usedNames = new Set<string>();
  let sessionKey: string | undefined;
  for (const attachment of attachments) {
    const title = typeof attachment.label === 'string' ? attachment.label.trim() : '';
    const path = pathsByName.get(title);
    const managedSource = typeof attachment.url === 'string' ? attachment.url : '';
    const owner = parseManagedOutgoingMediaSource(managedSource, sessionKey);
    if (!path || !owner || documents.has(managedSource) || usedNames.has(title))
      return separateSupplement;
    sessionKey = owner;
    usedNames.add(title);
    documents.set(managedSource, {
      path, managedSource, title,
      artifactId: typeof attachment.artifactId === 'string' ? attachment.artifactId.trim() || undefined : undefined,
      mimeType: typeof attachment.mimeType === 'string' ? attachment.mimeType : undefined,
    });
  }

  // A delayed native supplement can belong to an earlier reply in the same turn.
  let boundary = producerMeta?.turnBoundary === true;
  if (hasEarlierProducer) {
    if (!boundary && hasEarlierProducer(documentNamesSignature(usedNames))) return separateSupplement;
  } else {
    for (let index = end - 2; index >= 0 && !boundary; index--) {
      const candidate = record(preceding[index]);
      const row = messageRecord(candidate);
      if (row?.role === 'user') break;
      const paths = originalPathsByName(candidate);
      if (paths?.size === usedNames.size && [...usedNames].every(name => paths.has(name))) return separateSupplement;
      boundary = (record(row?.__openclaw) ?? record(candidate?.__openclaw))?.turnBoundary === true;
    }
  }
  const seq = outerMarker?.seq ?? marker?.seq;
  return { documents: [...documents.values()], messageSeq: typeof seq === 'number' ? seq : undefined };
}
