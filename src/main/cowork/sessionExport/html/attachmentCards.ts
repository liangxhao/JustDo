import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { FILE_ICON_SHAPES } from '../../../../shared/preview/fileTypeDefinitions';
import { getWorkspaceFileIconAppearance } from '../../../../shared/preview/workspaceFileIcons';

export type SessionExportAttachmentCardLabels = {
  downloadAttachment: string;
  unavailableAttachment: string;
  downloadAlternateAttachment?: string;
};

/** The attachment resolver supplies an encoded relative href. */
export function sessionExportDownloadAttributes(href: string): string {
  return `href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" download`;
}

function actionLabel(action: string, filename: string): string {
  const label = escapeHtml(`${action} · ${filename}`);
  return `title="${label}" aria-label="${label}"`;
}

function actionIcon(alternate = false): string {
  const path = alternate ? 'M7 17 17 7M7 7h10v10' : 'M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4';
  return `<svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" ` +
    `stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
}

function fileIcon(filename: string): string {
  const appearance = getWorkspaceFileIconAppearance(filename);
  const shape = appearance.iconKind ? FILE_ICON_SHAPES[appearance.iconKind] : undefined;
  let icon = '';
  if (appearance.glyph) {
    icon = `<span class="attachment-card-glyph">${escapeHtml(appearance.glyph)}</span>`;
  } else if (shape) {
    const text = shape.text
      ? `<text x="12" y="17.5" text-anchor="middle" fill="currentColor" stroke="none" font-size="${shape.textSize}" ` +
        `font-weight="bold" font-family="Arial, sans-serif">${escapeHtml(shape.text)}</text>`
      : '';
    icon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="${shape.path}"/>${text}</svg>`;
  }
  return `<span class="attachment-card-icon" aria-hidden="true" data-file-icon-kind="${escapeHtml(appearance.kind)}" ` +
    `style="color: ${appearance.color}">${icon}</span>`;
}

function downloadAction(href: string, label: string, action: string): string {
  return `<a class="attachment-card-action" ${sessionExportDownloadAttributes(href)} ${actionLabel(action, label)}>` +
    `${actionIcon()}</a>`;
}

export function renderSessionExportFileCard(
  label: string,
  href: string | undefined,
  labels: SessionExportAttachmentCardLabels,
  secondaryHref?: string,
): string {
  const contents = `${fileIcon(label)}<span class="attachment-card-name" dir="auto">${escapeHtml(label)}</span>`;
  if (!href) {
    return `<span class="attachment attachment-card" aria-disabled="true" ` +
      `title="${escapeHtml(`${labels.unavailableAttachment} · ${label}`)}">${contents}</span>`;
  }

  const paired = Boolean(secondaryHref && secondaryHref !== href);
  const primary = `<a class="attachment attachment-card" ${sessionExportDownloadAttributes(href)} ` +
    `${actionLabel(labels.downloadAttachment, label)}>${contents}` +
    `<span class="attachment-card-indicator">${actionIcon(paired)}</span></a>`;
  if (!paired || !secondaryHref) return primary;
  const secondary = downloadAction(secondaryHref, label, labels.downloadAlternateAttachment ?? labels.downloadAttachment);
  return `<span class="attachment-card-pair">${primary}${secondary}</span>`;
}

export function renderSessionExportMediaPlayer(
  kind: 'audio' | 'video',
  src: string,
  label: string,
  href: string | undefined,
  labels: SessionExportAttachmentCardLabels,
): string {
  const name = escapeHtml(label);
  const download = href ? downloadAction(href, label, labels.downloadAttachment) : '';
  const player = `<${kind} class="media" controls tabindex="0"${kind === 'video' ? ' playsinline' : ''} ` +
    `preload="metadata" src="${escapeHtml(src)}" aria-label="${name}"></${kind}>`;
  return `<figure class="attachment-player"><figcaption><span dir="auto">${name}</span>${download}</figcaption>${player}</figure>`;
}

export function renderSessionExportListedAttachment(marker: string | undefined, content: string): string {
  if (!marker) return content;
  return `<div class="attachment-list-item"><span class="attachment-list-marker" aria-hidden="true">` +
    `${escapeHtml(marker === '-' ? '•' : marker)}</span><div class="attachment-list-content">${content}</div></div>`;
}
