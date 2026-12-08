import {
  readArtifactImageMime,
  readTranscriptImageArtifactId,
  type TranscriptImageArtifact,
} from '../../../../shared/openclaw/artifacts';
import type { SessionExportAttachmentResolver } from './attachments';

type MediaKind = 'image' | 'audio' | 'video' | 'file';

export type ExportMedia = {
  kind: MediaKind;
  label?: string;
  dataUrl?: string;
  source?: string;
  inlineSource?: string;
  filename?: string;
  mimeType?: string;
};

export type ResolvedExportAttachment = NonNullable<Awaited<ReturnType<SessionExportAttachmentResolver>>>;
export type AttachmentPresentation = {
  resolve?: SessionExportAttachmentResolver;
  links: Set<string>;
  previews: Set<string>;
};

export function attachmentIdentity(asset: ResolvedExportAttachment): string {
  return asset.identity ?? asset.href;
}

/** One download per attachment, except for explicitly listed occurrences. */
export function claimAttachmentDownload(
  presentation: AttachmentPresentation, asset: ResolvedExportAttachment,
  listed = false, equivalentIdentity?: string,
): boolean {
  const identity = attachmentIdentity(asset);
  const alreadyLinked = presentation.links.has(identity) ||
    (equivalentIdentity && presentation.links.has(equivalentIdentity));
  presentation.links.add(identity);
  if (equivalentIdentity) presentation.links.add(equivalentIdentity);
  return listed || !alreadyLinked;
}

const MAX_INLINE_BYTES = 4 * 1024 * 1024;
const INLINE_MIME_TYPES = {
  image: new Set([
    'image/apng', 'image/avif', 'image/bmp', 'image/gif', 'image/jpeg', 'image/jpg',
    'image/png', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon',
  ]),
  audio: new Set([
    'audio/aac', 'audio/flac', 'audio/mp3', 'audio/mp4', 'audio/mpeg', 'audio/ogg',
    'audio/wav', 'audio/webm', 'audio/x-wav',
  ]),
  video: new Set(['video/mp4', 'video/ogg', 'video/webm']),
};
const PREVIEW_EXTENSIONS = {
  image: new Set(['apng', 'avif', 'bmp', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'webp']),
  audio: new Set(['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'opus', 'wav']),
  video: new Set(['m4v', 'mp4', 'ogv', 'webm']),
};
const dataHeader = /^data:([a-z0-9.+/-]{1,80});base64,/i;
const validBase64 = (data: string) => data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/u.test(data);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

const firstSource = (...values: unknown[]): string | undefined =>
  values.find((value): value is string => typeof value === 'string' && Boolean(value.trim()));

const firstText = (...values: unknown[]): string | undefined => firstSource(...values)?.trim();

function mediaKind(type: unknown): MediaKind | undefined {
  switch (type) {
    case 'image':
    case 'image_url':
    case 'input_image':
      return 'image';
    case 'audio':
    case 'input_audio':
      return 'audio';
    case 'video':
    case 'input_video':
      return 'video';
    case 'attachment':
    case 'attachment_error':
    case 'document':
    case 'file':
    case 'input_file':
      return 'file';
  }
}

function inlineDataUrl(kind: MediaKind, mimeType: string | undefined, base64: string): string | undefined {
  if (kind === 'file' || !mimeType || !INLINE_MIME_TYPES[kind].has(mimeType)) return;
  const bytes = base64.length / 4 * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
  if (bytes > MAX_INLINE_BYTES || !validBase64(base64)) return;
  return `data:${mimeType};base64,${base64}`;
}

function readDataUrl(kind: MediaKind, url: string | undefined): string | undefined {
  if (!url) return;
  const header = dataHeader.exec(url);
  if (header) return inlineDataUrl(kind, header[1].toLowerCase(), url.slice(header[0].length));
}

/** Only inline raster images are admitted in exported Markdown image elements. */
export function readSessionExportInlineImage(url: string): string | undefined {
  return readDataUrl('image', url);
}

export function passivePreviewKind(
  filename: string, mimeType: string | undefined,
): Exclude<MediaKind, 'file'> | undefined {
  const mime = mimeType?.split(';', 1)[0].trim().toLowerCase();
  const extension = /\.([a-z0-9]+)$/iu.exec(filename)?.[1].toLowerCase() ?? '';
  for (const kind of ['image', 'audio', 'video'] as const) {
    if (mime && mime !== 'application/octet-stream' ? INLINE_MIME_TYPES[kind].has(mime) : PREVIEW_EXTENSIONS[kind].has(extension))
      return kind;
  }
}

export function readToolImageReference(
  block: Record<string, unknown>, messageSeq: unknown,
): TranscriptImageArtifact | undefined {
  const id = block.type === 'image' ? readTranscriptImageArtifactId(block.artifactId) : undefined;
  if (!id || typeof messageSeq !== 'number' || !Number.isSafeInteger(messageSeq) || messageSeq <= 0) return;
  const source = asRecord(block.source);
  const mimeType = readArtifactImageMime(block.mimeType ?? block.media_type ?? source?.media_type ?? source?.mimeType);
  const label = firstText(block.title, block.fileName, block.alt)
    ?.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').slice(0, 160);
  return { id, messageSeq, mimeType, label };
}

function referenceName(reference: string | undefined): string | undefined {
  if (!reference || reference.length > 4096 || reference.startsWith('/api/chat/media/outgoing/')) return;
  const scheme = /^[a-z][a-z\d+.-]*:/iu.exec(reference)?.[0].toLowerCase();
  if (!scheme || /^[a-z]:[\\/]/iu.test(reference)) return reference.split(/[\\/]/u).at(-1) || undefined;
  if (!['http:', 'https:', 'file:', 'localfile:', 'media:'].includes(scheme)) return;
  let name: string | undefined;
  try {
    name = new URL(reference).pathname.split('/').at(-1);
    return name ? decodeURIComponent(name).split(/[\\/]/u).at(-1) : undefined;
  } catch {
    return name;
  }
}

/** Projects media available in a history block without resolving its external references. */
export function readSessionExportHtmlMedia(
  value: Record<string, unknown>, includeSource = false,
): ExportMedia | undefined {
  const blockKind = mediaKind(value.type);
  if (!blockKind) return;
  const attachment = asRecord(value.attachment ?? value.input_audio ?? value.input_file);
  const content = attachment ?? value;
  const source = asRecord(content.source);
  const image = asRecord(content.image_url);
  const mimeType = firstText(
    source?.media_type, source?.mediaType, source?.mimeType, content.mimeType, content.mime_type,
    content.contentType, value.mimeType,
  )?.toLowerCase();
  const url = firstSource(content.url, image?.url, content.image_url, source?.url, content.source, content.path, content.filePath);
  const dataKind = /^data:(image|audio|video)\//i.exec(url ?? '')?.[1].toLowerCase();
  const kind = blockKind === 'file'
    ? mediaKind(content.kind ?? mimeType?.split('/', 1)[0] ?? dataKind) ?? 'file'
    : blockKind;
  const binary = firstText(
    source?.type === 'base64' ? source.data : undefined, content.base64Data, content.file_data,
  );
  const raw = binary ?? firstText(source?.type === 'url' ? undefined : source?.data, content.data, content.content);
  const formatMimeType = content.format === 'mp3' ? 'audio/mpeg' : content.format === 'wav' ? 'audio/wav' : undefined;
  const dataUrl = value.type === 'attachment_error' ? undefined : (
    readDataUrl(kind, url) ?? readDataUrl(kind, raw) ??
      (raw && inlineDataUrl(kind, mimeType ?? formatMimeType, raw))
  );
  const filename = firstText(content.fileName, content.filename, content.file_name, content.name, value.fileName);
  const labelText = firstText(content.alt, content.label, filename) ?? referenceName(url);
  const label = labelText?.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim().slice(0, 160);
  const media = { kind, ...(label ? { label } : {}), ...(dataUrl ? { dataUrl } : {}) };
  if (!includeSource || value.type === 'attachment_error') return media;
  const rawMime = mimeType ?? formatMimeType ?? (binary ? 'application/octet-stream' : undefined);
  const inlineSource = raw && (dataHeader.test(raw) ? raw
    : rawMime && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/iu.test(rawMime) && validBase64(raw)
      ? `data:${rawMime};base64,${raw}`
      : undefined);
  return { ...media, source: url ?? inlineSource, inlineSource, filename, mimeType: rawMime };
}
