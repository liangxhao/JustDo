export const sessionExportSurfaceStyles = `
.timeline-surface { margin: 0 var(--message-inset) 18px; }
.bubble > .surface-card:not(:first-child), .bubble > .surface-card + * { margin-block-start: 10px; }
.surface-card {
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
}
.surface-card-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 10px 12px;
  background: color-mix(in srgb, var(--accent) 5%, var(--surface));
}
.surface-card-icon {
  display: grid;
  flex: 0 0 34px;
  height: 34px;
  place-items: center;
  border-radius: 10px;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, var(--surface));
}
.surface-card-icon > img { display: block; object-fit: contain; }
.surface-card-icon > .surface-icon-dark { display: none; }
:root:has(.titlebar-theme option[data-scheme="dark"]:checked) .surface-icon-light { display: none; }
:root:has(.titlebar-theme option[data-scheme="dark"]:checked) .surface-icon-dark { display: block; }
.surface-card-title { flex: 1 1 100px; min-width: 0; line-height: 1.35; }
.surface-card-title > strong { display: block; font-size: 14px; font-weight: 650; }
.surface-card-title > span, .surface-card-note { color: var(--secondary); }
.surface-card-title > span { font-size: 11px; }
.surface-card-status {
  padding: 2px 7px;
  border-radius: 6px;
  color: var(--secondary);
  background: var(--raised);
  font-size: 11px;
}
.surface-card-status.completed { color: color-mix(in srgb, var(--status-success) 72%, var(--text)); }
.surface-card-status.failed { color: var(--error); }
.surface-card-link { padding: 3px 7px; border-radius: 6px; text-decoration: none; }
.surface-card-link:hover { background: var(--raised); text-decoration: underline; }
.surface-card-html {
  display: block;
  width: 100%;
  border: 0;
  border-block-start: 1px solid var(--border);
  background: var(--surface);
}
.surface-card-section, .surface-card-fallback { padding: 9px 12px; border-block-start: 1px solid var(--border); }
.surface-card-note { margin: 0; padding: 8px 12px; border-block-start: 1px solid var(--border); }
.surface-card-section > h3 {
  margin: 0 0 5px;
  color: var(--secondary);
  font-size: 11px;
  font-weight: 650;
}
.surface-parameters { min-width: 0; margin: 0; }
.surface-parameters > div {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: 2px 8px;
  align-items: baseline;
  padding-block: 4px;
}
.surface-parameters > div + div { border-block-start: 1px solid var(--border); }
.surface-parameters dt { color: var(--secondary); font-weight: 550; }
.surface-parameters dd { min-width: 0; margin: 0; }
.surface-parameters dd > code { white-space: normal; }
.surface-card ol { margin: 0 0 4px; padding-inline-start: 20px; }
.surface-card pre {
  max-height: 280px;
  padding: 7px 8px;
  border-radius: 6px;
  background: var(--raised);
}
.surface-card-preview { display: block; max-width: 100%; max-height: 420px; }
.surface-card-section > :is(.attachment-images, .attachments, .surface-card-preview) + pre { margin-block-start: 6px; }
.surface-card pre > code { white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 480px) { .surface-parameters > div { grid-template-columns: minmax(0, 1fr); } }
`;
