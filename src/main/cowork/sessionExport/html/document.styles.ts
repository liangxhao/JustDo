import { sessionExportAttachmentCardStyles } from './attachmentCards.styles';
import { sessionExportCompactionStyles } from './compaction';
import { sessionExportSurfaceStyles } from './surfaces.styles';
import { sessionExportTextPreviewStyles } from './textPreview';
import { sessionExportThemeStyles } from './theme';

// Static styles for the exported chat.
export const sessionExportHtmlStyles = `
${sessionExportThemeStyles}
:root {
  --avatar-size: 32px;
  --avatar-gap: 12px;
  --message-inset: calc(var(--avatar-size) + var(--avatar-gap));
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--background);
  color: var(--text);
  font: 14px/1.65 system-ui, "Segoe UI", "Microsoft YaHei UI", sans-serif;
  overflow-wrap: anywhere;
}
.titlebar { background: var(--surface); border-bottom: 1px solid var(--border); }
.titlebar-inner, .chat { width: min(100%, 864px); margin-inline: auto; padding-inline: clamp(16px, 4vw, 32px); }
.titlebar-inner {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding-block: 5px;
}
.titlebar-info {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 12px;
}
.titlebar h1 { min-width: 0; max-width: 100%; margin: 0; font-size: 16px; font-weight: 650; line-height: 1.4; }
.titlebar time { color: var(--secondary); font-size: 11px; line-height: 1.4; white-space: nowrap; }
.titlebar-actions { display: flex; align-items: center; gap: 6px; }
.titlebar-process-toggle {
  display: grid;
  place-items: center;
  width: var(--avatar-size);
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  color: var(--secondary);
  background: transparent;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}
.titlebar-process-toggle:where(:enabled:hover) { color: var(--text); background: var(--raised); }
.titlebar-process-toggle[aria-pressed='true'] { color: var(--accent); background: var(--raised); }
.titlebar-process-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.titlebar-process-toggle:disabled { cursor: default; opacity: 0.45; }
.chat { padding-block: 26px 64px; }
.message, .process-toggle {
  display: grid;
  grid-template-columns: var(--avatar-size) minmax(0, 1fr) var(--avatar-size);
  column-gap: var(--avatar-gap);
  align-items: start;
}
.message { margin-block: 0 18px; }
.message:last-child { margin-bottom: 0; }
.message-body, .process-trigger { grid-area: 1 / 2; min-width: 0; }
.avatar {
  display: grid;
  grid-area: 1 / 1;
  place-items: center;
  height: var(--avatar-size);
  border-radius: var(--avatar-radius);
  color: var(--accent);
  background: var(--avatar);
  font-size: 18px;
  line-height: 1;
}
.user .avatar { grid-column: 3; color: var(--secondary); background: var(--raised); }
.process + .message.assistant > .avatar { visibility: hidden; }
.process:not(:has(> .disclosure-content > .process-items > :not(.compaction-divider))) > .process-toggle > .process-avatar {
  visibility: hidden;
}
.process:not(:has(> .disclosure-content > .process-items > :not(.compaction-divider))) + .message.assistant > .avatar {
  visibility: visible;
}
.bubble { padding: 10px 14px; border-radius: 12px 12px 12px 4px; background: var(--surface); }
.assistant .bubble { padding: 4px 0 0; background: transparent; }
.user .bubble {
  width: fit-content;
  max-width: 100%;
  margin-inline-start: auto;
  color: var(--user-text);
  background: var(--user-bg);
  padding: var(--user-bubble-padding);
  border-radius: var(--user-bubble-radius);
  text-align: start;
}
.message-meta {
  display: flex;
  align-items: baseline;
  gap: 5px;
  margin: 3px 2px 0;
  color: var(--secondary);
  font-size: 11px;
  white-space: nowrap;
}
.message-sender { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.user .message-meta { justify-content: flex-end; }
.markdown { display: flow-root; min-width: 0; max-width: 100%; line-height: 1.65; overflow-wrap: anywhere; }
.markdown p { margin: 0 0 0.9em; }
.markdown p:last-child { margin-bottom: 0; }
.user .markdown > p { margin: 0; padding: 0; }
.user .markdown > p + p { margin-top: var(--user-paragraph-gap); }
.markdown :is(h1, h2, h3, h4, h5, h6) { line-height: 1.35; margin: 1.5em 0 0.6em; font-weight: 600; }
.markdown h1 { font-size: 1.75em; }
.markdown h2 { font-size: 1.5em; }
.markdown h3 { font-size: 1.25em; }
.markdown :is(h4, h5, h6) { font-size: 1em; }
.markdown :is(ol, ul) { margin: 0.6em 0 0.9em; padding-inline-start: 1.65em; }
.markdown li { margin: 0.35em 0; padding-inline-start: 0.15em; }
.markdown li > :is(ol, ul) { margin: 0.3em 0 0; }
.markdown li > p { margin: 0.5em 0; }
.markdown li > p:first-child { margin-top: 0; }
.markdown li > :last-child { margin-bottom: 0; }
.markdown .contains-task-list { list-style: none; }
.markdown .task-list-item-checkbox { margin-inline: 0 6px; }
.markdown blockquote { margin: 0.9em 0; border-inline-start: 3px solid var(--border); padding: 0.15em 1em; color: var(--secondary); }
.markdown blockquote p { margin: 0.6em 0; }
.markdown blockquote > :first-child { margin-top: 0; }
.markdown blockquote > :last-child { margin-bottom: 0; }
.markdown hr { margin: 1.5em 0; border: 0; border-top: 1px solid var(--border); }
a { color: var(--accent); text-underline-offset: 3px; }
.markdown a { color: var(--link); text-decoration: none; }
.markdown a:hover { text-decoration: underline; }
.user .markdown a { color: inherit; text-decoration: underline; }
.markdown .table-scroll { max-width: 100%; margin: 0.9em 0; overflow-x: auto; overflow-y: hidden; overscroll-behavior-inline: contain; }
.markdown table { width: max-content; min-width: 100%; max-width: none; border-collapse: collapse; }
.markdown :is(th, td) { border: 1px solid var(--border); padding: 6px 10px; text-align: start; overflow-wrap: normal; word-break: normal; }
.markdown th { background: var(--table-header); font-weight: 600; }
code, pre { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; }
:not(pre) > code { border-radius: 5px; padding: 2px 5px; background: color-mix(in srgb, currentColor 8%, transparent); }
pre { margin: 0; white-space: pre; overflow: auto; font-size: 12px; line-height: 1.6; }
pre.literal { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
.code-block { margin: 12px 0; overflow: hidden; color: var(--code-text); background: var(--code-surface); border: 1px solid var(--code-border); border-radius: 20px; }
.code-language { display: flex; align-items: center; min-height: 48px; padding: 8px 12px 8px 20px; font-size: 13px; font-weight: 600; line-height: 20px; }
.code-block pre { padding: 20px; font-size: 14px; line-height: 1.5; tab-size: 4; }
.code-language + pre { padding-block-start: 0; }
.code-block pre code { display: block; width: max-content; min-width: 100%; }
.markdown > :first-child { margin-top: 0; }
.markdown > :last-child { margin-bottom: 0; }
.hljs-comment, .hljs-quote { color: var(--code-comment); }
.hljs-keyword, .hljs-selector-tag { color: var(--code-keyword); }
.hljs-string, .hljs-regexp { color: var(--code-string); }
.hljs-number, .hljs-literal { color: var(--code-number); }
.hljs-title, .hljs-built_in, .hljs-type { color: var(--code-title); }
.process { margin-block: -5px 10px; }
summary { cursor: pointer; }
summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.process-toggle, .process-item-toggle {
  list-style: none;
  min-width: 0;
}
.process-toggle::-webkit-details-marker, .process-item-toggle::-webkit-details-marker { display: none; }
.process-trigger {
  display: inline-flex;
  justify-self: start;
  min-height: 38px;
  align-items: center;
  gap: 8px;
  padding: 7px 11px;
  border: 1px solid color-mix(in srgb, var(--border) 35%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--secondary) 4%, transparent);
  color: var(--secondary);
  font-size: 13px;
  font-weight: 550;
  line-height: 20px;
  transition: color 200ms ease, border-color 200ms ease, background-color 200ms ease;
}
.process-toggle:focus-visible .process-trigger {
  color: var(--text);
}
.process-toggle:hover .process-trigger, .process[open] > .process-toggle .process-trigger {
  border-color: color-mix(in srgb, var(--accent) 28%, transparent);
  background: color-mix(in srgb, var(--accent) 7%, transparent);
  color: var(--accent);
}
.process-toggle:focus-visible { outline: none; }
.process-toggle:focus-visible .process-trigger {
  text-decoration: underline;
  text-decoration-thickness: 2px;
  text-underline-offset: 4px;
}
.process-icon, .process-chevron {
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.65;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.process-icon {
  box-sizing: content-box;
  width: 15px;
  height: 15px;
  padding: 4px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--secondary) 9%, transparent);
  transition: background-color 200ms ease, color 200ms ease;
}
.process[open] > .process-toggle .process-icon { background: color-mix(in srgb, var(--accent) 12%, transparent); }
.process-label-open, .process[open] > .process-toggle .process-label-closed { display: none; }
.process[open] > .process-toggle .process-label-open { display: inline; }
.process-chevron {
  width: 13px;
  height: 13px;
  transition: transform 300ms cubic-bezier(0.22, 0.8, 0.25, 1);
}
.process[open] > .process-toggle .process-chevron { transform: rotate(90deg); }
.process-items {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  margin-block: 8px 12px;
  padding-block: 6px;
  padding-inline: var(--message-inset);
}
.process-items::before {
  content: '';
  position: absolute;
  inset-block: 10px;
  inset-inline-start: calc(var(--avatar-size) + var(--avatar-gap) / 2 - 1px);
  width: 2px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--accent) 20%, transparent);
}
.process-summary-group { min-width: 0; }
.process-summary-group-toggle {
  display: flex;
  width: fit-content;
  max-width: 100%;
  min-height: 28px;
  align-items: center;
  gap: 8px;
  padding: 3px 8px;
  border-radius: 6px;
  list-style: none;
  background: color-mix(in srgb, var(--text) 4%, transparent);
  color: var(--secondary);
  font-size: 14px;
  line-height: 1.5;
  transition: color 180ms ease, background-color 180ms ease;
}
.process-summary-group-toggle::-webkit-details-marker { display: none; }
.process-summary-group-toggle:is(:hover, :focus-visible),
.process-summary-group[open] > .process-summary-group-toggle {
  background: color-mix(in srgb, var(--text) 7%, transparent);
  color: color-mix(in srgb, var(--secondary) 75%, var(--text));
}
.process-summary-group[open] > .process-summary-group-toggle .process-chevron { transform: rotate(90deg); }
.process-summary-metrics, .process-summary-metric { display: inline-flex; align-items: center; }
.process-summary-metrics { min-width: 0; gap: 8px; }
.process-summary-metric { gap: 5px; }
.process-summary-metric + .process-summary-metric {
  border-inline-start: 1px solid var(--border);
  padding-inline-start: 8px;
}
.process-summary-count { font-variant-numeric: tabular-nums; }
.process-summary-group-items {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: 12px;
  margin: 10px 0 8px 18px;
  padding-inline-start: 16px;
  border-inline-start: 2px solid color-mix(in srgb, var(--accent) 20%, transparent);
}
.process-item { min-width: 0; padding: 4px 2px; font-size: 12px; }
.process-item-toggle {
  display: flex;
  min-height: 28px;
  align-items: center;
  gap: 7px;
  border-radius: 6px;
  color: var(--text);
  transition: background-color 180ms ease;
}
.process-item-toggle:hover { background: color-mix(in srgb, var(--secondary) 7%, transparent); }
.process-item-toggle:focus-visible { outline-offset: 4px; }
.process-item-toggle::after {
  content: '';
  flex: 0 0 5px;
  width: 5px;
  height: 5px;
  margin-inline-start: 4px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  color: var(--secondary);
  transform: rotate(-45deg);
  transition: transform 300ms cubic-bezier(0.22, 0.8, 0.25, 1);
}
.process-item[open] > .process-item-toggle::after { transform: rotate(45deg); }
.process-status {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--status-warning);
  transition: background-color 220ms ease, box-shadow 220ms ease;
}
.process-status.completed { background: var(--status-success); }
.process-status.error { background: var(--status-error); }
.process-item-title, .process-item-summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.process-item-title { flex: 0 1 auto; max-width: 40%; font-weight: 600; }
.process-item-summary { flex: 1 1 0; color: var(--secondary); }
.disclosure-content { display: flow-root; min-width: 0; }
.process-item-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  margin: 7px 0 0 14px;
}
.process-item-body > section { min-width: 0; }
.process-item-body > section > h3 {
  margin: 0 0 4px;
  color: var(--secondary);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
}
.process-item-body > section > .attachments { margin-block-start: 4px; }
.process-tool-empty { margin: 0; color: var(--secondary); }
.process-item-body pre {
  max-height: 280px;
  padding: 7px 8px;
  border-radius: 6px;
  color: var(--text);
  background: var(--raised);
  font-size: 11px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.process-item-body .tool-error, .process-item-body .failed-tool-result pre { color: var(--error); }
.process-commentary { min-width: 0; padding-block: 4px 2px; }
/* Unsupported browsers keep the native disclosure. Supported browsers animate even in reduced-motion mode. */
@supports (interpolate-size: allow-keywords) and selector(details::details-content) {
  :is(.process, .process-summary-group, .process-item) { interpolate-size: allow-keywords; }
  :is(.process, .process-summary-group, .process-item)::details-content { transition: content-visibility 320ms allow-discrete; }
  :is(.process, .process-summary-group, .process-item) > .disclosure-content {
    block-size: 0;
    opacity: 0;
    overflow: clip;
    transform: translateY(-6px);
    transition:
      block-size 320ms cubic-bezier(0.22, 0.8, 0.25, 1),
      opacity 220ms ease,
      transform 320ms cubic-bezier(0.22, 0.8, 0.25, 1);
  }
  :is(.process, .process-summary-group, .process-item)[open] > .disclosure-content {
    block-size: auto;
    opacity: 1;
    transform: none;
  }
  @starting-style {
    :is(.process, .process-summary-group, .process-item)[open] > .disclosure-content {
      block-size: 0;
      opacity: 0;
      transform: translateY(-6px);
    }
  }
}
:is(.markdown, .surface-card) details.markdown-disclosure {
  min-width: 0;
  margin-block: 0.5em;
  padding-inline-start: 22px;
}
:is(.markdown, .surface-card) details.markdown-disclosure > summary {
  position: relative;
  margin-inline-start: -22px;
  padding-block: 6px;
  padding-inline: 22px 6px;
  border-radius: 6px;
  list-style: none;
}
:is(.markdown, .surface-card) details.markdown-disclosure > summary::-webkit-details-marker { display: none; }
:is(.markdown, .surface-card) details.markdown-disclosure > summary::before {
  content: '';
  position: absolute;
  inset-inline-start: 5px;
  top: calc(6px + 0.65em);
  width: 6px;
  height: 6px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform 160ms ease;
}
:is(.markdown, .surface-card) details.markdown-disclosure:dir(rtl) > summary::before { transform: rotate(135deg); }
:is(.markdown, .surface-card) details.markdown-disclosure[open] > summary { margin-bottom: 0.5em; }
:is(.markdown, .surface-card) details.markdown-disclosure[open] > summary::before { transform: rotate(45deg); }
:is(.markdown, .surface-card) details.markdown-disclosure > summary:hover { background: color-mix(in srgb, var(--accent) 7%, transparent); }
.surface-card details.markdown-disclosure { margin-block: 0; }
.surface-card details.markdown-disclosure > summary { padding-block: 2px; }
.surface-card details.markdown-disclosure > summary::before { top: calc(2px + 0.65em); }
.attachments { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: start; gap: 8px; }
.attachment-images {
  display: grid;
  grid-template-columns: repeat(var(--image-columns, 1), minmax(0, 200px));
  justify-items: center;
  justify-content: center;
  align-items: start;
  gap: 8px;
  max-width: 100%;
}
.attachment-images > * { min-width: 0; max-width: 100%; }
.attachment-images + .attachment-images, .attachments + .attachments,
.bubble > :is(.attachment-images, .attachments):not(:first-child) {
  margin-block-start: 8px;
}
.image-download { display: block; }
.inline-image { display: block; max-width: min(100%, 400px); max-height: 360px; border-radius: 8px; object-fit: contain; }
.markdown .inline-image { max-width: min(200px, 100%); max-height: 200px; margin: 2px 0; }
.attachment-images .inline-image { max-width: min(200px, 100%); max-height: 200px; }
.diagram { min-width: 0; margin: 12px 0; }
.diagram-svg { overflow: hidden; }
.diagram-image, .diagram-svg > svg {
  display: block;
  max-width: 100%;
  height: auto;
  margin-inline: auto;
  border-radius: 8px;
  background: #fff;
}
.diagram-source { margin-top: 8px; }
.media { display: block; max-width: 100%; }
.attachment { display: inline-block; border: 1px solid var(--border); border-radius: 8px; padding: 4px 9px; color: var(--secondary); background: var(--surface); }
.phase-boundary { margin-block: 18px; border: 0; border-top: 1px solid var(--border); }
.message-error { margin-block-end: 8px; }
.error-avatar {
  color: var(--error-avatar-color);
  background: var(--error-avatar-background);
  box-shadow: var(--error-avatar-shadow);
}
.empty { color: var(--secondary); text-align: center; }
@media (max-width: 480px) {
  :root { --avatar-size: 26px; --avatar-gap: 8px; }
  .avatar { font-size: 16px; }
}
@media (max-width: 760px) { .process-summary-group-items { margin-inline-start: 8px; } }
${sessionExportTextPreviewStyles}
${sessionExportAttachmentCardStyles}
${sessionExportCompactionStyles}
${sessionExportSurfaceStyles}
`;
