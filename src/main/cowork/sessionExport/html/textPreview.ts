import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { TERMINAL_ERROR_PREVIEW_LINES } from '../../../../shared/openclaw/errorDisplay';

const previewLines = 10;

function renderTextPreview(body: string, expand: string, collapse: string, className: string, showLabel = false): string {
  const expandLabel = escapeHtml(expand);
  const collapseLabel = escapeHtml(collapse);
  return `<div class="text-preview ${className}"><div class="text-preview-viewport"><div class="text-preview-body">` +
    body + '</div></div>' +
    `<button class="text-preview-toggle" type="button" hidden aria-expanded="false" aria-label="${expandLabel}" ` +
    `title="${expandLabel}" data-expand-label="${expandLabel}" data-collapse-label="${collapseLabel}">` +
    (showLabel ? `<span>${expandLabel}</span>` : '') +
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button></div>';
}

export function renderSessionExportThinking(
  body: string,
  labels: { thinking: string; thinkingExpand: string; thinkingCollapse: string },
): string {
  return '<div class="thinking"><div class="thinking-heading">' +
    `<span class="thinking-marker" aria-hidden="true"></span><strong>${escapeHtml(labels.thinking)}</strong></div>` +
    renderTextPreview(body, labels.thinkingExpand, labels.thinkingCollapse, 'thinking-bubble') + '</div>\n';
}

export function renderSessionExportToolOutput(body: string, labels: { expand: string; collapse: string }): string {
  return renderTextPreview(body, labels.expand, labels.collapse, 'tool-result-preview');
}

export function renderSessionExportErrorPreview(text: string, labels: { errorDetails: string; errorCollapse: string }): string {
  return renderTextPreview(escapeHtml(text), labels.errorDetails, labels.errorCollapse, 'error-preview', true);
}

export const sessionExportTextPreviewStyles = `
.thinking { min-width: 0; }
.thinking-heading { display: flex; min-height: 28px; align-items: center; gap: 7px; }
.thinking-heading strong { font-weight: 600; }
.thinking-marker {
  flex: 0 0 9px;
  height: 9px;
  background: var(--accent);
  clip-path: polygon(50% 0, 61% 36%, 100% 50%, 61% 64%, 50% 100%, 39% 64%, 0 50%, 39% 36%);
}
.thinking-bubble {
  margin: 6px 0 0 16px;
  color: var(--secondary);
  font-size: 13px;
  line-height: 1.65;
}
.tool-result-preview {
  font: 12px/1.55 ui-monospace, "Cascadia Mono", Consolas, monospace;
}
.text-preview {
  --preview-lines: ${previewLines};
  position: relative;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--raised);
}
.text-preview[data-overflow] { margin-block-end: 10px; }
.text-preview-viewport { min-width: 0; overflow-wrap: anywhere; }
.text-preview[data-overflow]:not([data-expanded]) > .text-preview-viewport {
  max-height: calc(var(--preview-lines) * 1lh);
  overflow: hidden;
  overflow-anchor: none;
}
.text-preview-body { display: flow-root; }
.thinking-bubble :is(.code-block > pre, pre.literal), .process-item-body .tool-result-preview pre {
  max-height: none;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.thinking-bubble .code-block pre code { width: auto; min-width: 0; }
.process-item-body .tool-result-preview pre {
  margin: 0;
  padding: 0;
  background: transparent;
  font: inherit;
}
.tool-result-preview pre + pre { margin-block-start: 4px; }
.text-preview-toggle:not([hidden]) { display: grid; }
.text-preview-toggle {
  position: absolute;
  bottom: -11px;
  left: 50%;
  translate: -50% 0;
  place-items: center;
  width: 32px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  color: var(--secondary);
  cursor: pointer;
}
.text-preview-toggle:hover { color: var(--accent); }
.text-preview-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.text-preview-toggle svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform 120ms ease;
}
.text-preview-toggle[aria-expanded='true'] svg { transform: rotate(180deg); }
.error-preview {
  --preview-lines: ${TERMINAL_ERROR_PREVIEW_LINES};
  width: fit-content;
  max-width: 100%;
  padding: calc(16px - 0.8em) 14px calc(16px - 0.8em) 0;
  border-radius: 12px 12px 12px 4px;
  background: transparent;
  color: var(--error);
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
}
.error-preview[data-overflow] { margin-block-end: 0; }
.error-preview[data-overflow]:not([data-expanded]) .text-preview-body {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--preview-lines);
  overflow: hidden;
}
.error-preview .text-preview-toggle:not([hidden]) { display: flex; }
.error-preview .text-preview-toggle {
  position: static;
  translate: none;
  align-items: center;
  gap: 3px;
  width: auto;
  height: auto;
  margin-top: 4px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
}
.error-preview .text-preview-toggle svg { width: 12px; height: 12px; }
`;
