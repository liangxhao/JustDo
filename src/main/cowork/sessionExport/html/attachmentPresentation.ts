import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import type { TranscriptImageArtifact } from '../../../../shared/openclaw/artifacts';
import { isInvalidManagedAssistantDelivery, unwrapAssistantDeliverableSource } from '../../../../shared/openclaw/assistantDeliverables';
import {
  renderSessionExportFileCard,
  renderSessionExportListedAttachment,
  renderSessionExportMediaPlayer,
  type SessionExportAttachmentCardLabels,
} from './attachmentCards';
import { openAttachmentLink } from './markdown';
import {
  attachmentIdentity,
  type AttachmentPresentation,
  claimAttachmentDownload,
  type ExportMedia,
  passivePreviewKind,
} from './media';

type Labels = SessionExportAttachmentCardLabels & Record<ExportMedia['kind'], string>;
export type RenderedMedia = { html: string; image?: true; hasNativeImageArtifact?: true };

export function mediaSourceKey(source: string | undefined): string | undefined {
  return source ? unwrapAssistantDeliverableSource(source) : undefined;
}

export async function renderSessionExportMedia(
  media: ExportMedia,
  labels: Labels,
  attachments: AttachmentPresentation,
  { origin, listMarker, companion }: {
    origin?: 'inbound' | 'delivery' | TranscriptImageArtifact;
    listMarker?: string;
    companion?: { managedSource: string; title: string; mimeType?: string };
  } = {},
): Promise<RenderedMedia | undefined> {
  const { filename, mimeType, inlineSource } = media;
  const source = mediaSourceKey(media.source);
  const invalid = source && isInvalidManagedAssistantDelivery(source);
  if (invalid && !inlineSource && !media.dataUrl) return;
  const toolImage = typeof origin === 'object' ? origin : undefined;
  const sourceType = origin === 'inbound' ? 'inbound' : 'attachment';
  let asset = media.source && !invalid
    ? await attachments.resolve?.(media.source, { sourceType, filename, mimeType })
    : undefined;
  if (!asset && inlineSource && inlineSource !== source) {
    asset = await attachments.resolve?.(inlineSource, { sourceType: 'attachment', filename, mimeType });
  }
  let hasNativeImageArtifact = false;
  if (!asset && !media.dataUrl && toolImage) {
    asset = await attachments.resolve?.(toolImage.id, {
      sourceType: 'tool-image', filename, mimeType: toolImage.mimeType, messageSeq: toolImage.messageSeq,
    });
    hasNativeImageArtifact = Boolean(asset);
  }
  const alternate = companion && await attachments.resolve?.(companion.managedSource, {
    sourceType: 'attachment', filename: companion.title, mimeType: companion.mimeType,
  });
  const savedPreview = asset && passivePreviewKind(asset.filename, asset.mimeType ?? mimeType);
  const preview = savedPreview ?? (media.dataUrl ? media.kind : undefined);
  const src = savedPreview ? asset?.href : media.dataUrl;
  const key = asset ? attachmentIdentity(asset) : media.dataUrl ?? (source ? `unresolved:${source}` : toolImage && `artifact:${toolImage.id}`);
  const alternateKey = alternate && attachmentIdentity(alternate);
  const sameDeliveryCopy = alternate && alternate.href === asset?.href;
  const listed = Boolean(listMarker);
  // The native delivery list can repeat a file already shown from the workspace.
  const workspaceCopyIdentity = origin === 'delivery' ? asset?.workspaceCopyIdentity : undefined;
  const equivalentIdentity = sameDeliveryCopy ? alternateKey : workspaceCopyIdentity;
  const alreadyShown = !listed && ((key && attachments.previews.has(key)) ||
    (equivalentIdentity && attachments.previews.has(equivalentIdentity)));
  const link = asset && claimAttachmentDownload(attachments, asset, listed, equivalentIdentity)
    ? asset.href : undefined;
  const alternateLink = alternate && !sameDeliveryCopy && claimAttachmentDownload(attachments, alternate, listed)
    ? alternate.href : undefined;
  if (alreadyShown && !link && !alternateLink) return;
  if (!preview && (asset || alternate) && !link && !alternateLink) return;
  if (key) attachments.previews.add(key);
  if (alternateLink && alternateKey) attachments.previews.add(alternateKey);
  const label = media.label || toolImage?.label || companion?.title || asset?.filename || labels[media.kind];
  const withAlternate = (html: string) => alternateLink
    ? `<div class="attachments">${html}${renderSessionExportFileCard(label, alternateLink, labels)}</div>`
    : html;
  if (!alreadyShown && preview === 'image' && src) {
    const image = `<img class="inline-image" src="${escapeHtml(src)}" alt="${escapeHtml(label)}" loading="lazy">`;
    return {
      image: true,
      html: renderSessionExportListedAttachment(listMarker, withAlternate(link ? `${openAttachmentLink(link, 'image-download')}${image}</a>` : image)),
      ...(hasNativeImageArtifact ? { hasNativeImageArtifact: true } : {}),
    };
  }
  if (!alreadyShown && (preview === 'audio' || preview === 'video') && src) {
    return {
      html: renderSessionExportListedAttachment(listMarker, withAlternate(renderSessionExportMediaPlayer(preview, src, label, link, labels))),
    };
  }
  return {
    html: renderSessionExportListedAttachment(listMarker,
      renderSessionExportFileCard(label, link ?? alternateLink, labels, link ? alternateLink : undefined)),
  };
}

export function renderSessionExportMediaRows(items: readonly RenderedMedia[]): string {
  const rows: string[] = [];
  const pending: string[] = [];
  let images = false;
  const flush = () => {
    if (!pending.length) return;
    rows.push(images
      ? `<div class="attachment-images" style="--image-columns:${pending.length}">${pending.join('')}</div>`
      : `<div class="attachments">${pending.join('')}</div>`);
    pending.length = 0;
  };
  for (const item of items) {
    const image = Boolean(item.image);
    if (images !== image || (images && pending.length === 3)) flush();
    images = image;
    pending.push(item.html);
  }
  flush();
  return rows.join('');
}
