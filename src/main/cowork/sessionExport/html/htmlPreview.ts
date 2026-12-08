import type { SessionExportHtmlPreview, SessionExportHtmlResource } from '../../../../shared/cowork/sessionExportHtmlPreview';
import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { sessionExportWidgetPreviewStyles } from './htmlPreview.styles';

export type SessionExportHtmlPreviewRender = (
  source: string,
  resources?: readonly SessionExportHtmlResource[],
) => Promise<SessionExportHtmlPreview | undefined>;

const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; " +
  "font-src data:; base-uri 'none'; form-action 'none'";

export function renderSessionExportHtmlFrame(
  { htmlOpen, head, body }: SessionExportHtmlPreview,
  title: string,
  { widget, height = widget ? 360 : 420 }: { widget: boolean; height?: number },
): string {
  const styles = widget ? `<style>${sessionExportWidgetPreviewStyles}</style>` : '';
  const srcdoc = `<!doctype html>${htmlOpen}<head><meta charset="utf-8">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">${styles}${head}</head>${body}</html>`;
  return `<iframe class="surface-card-html" title="${escapeHtml(title)}" sandbox="" referrerpolicy="no-referrer" ` +
    `loading="lazy" height="${height}" srcdoc="${escapeHtml(srcdoc)}"></iframe>`;
}
