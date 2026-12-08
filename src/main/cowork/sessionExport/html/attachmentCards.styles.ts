export const sessionExportAttachmentCardStyles = `
.attachment.attachment-card {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  width: fit-content;
  max-width: min(360px, 100%);
  min-height: 42px;
  padding: 6px 10px 6px 8px;
  color: var(--text);
  text-align: start;
  text-decoration: none;
  vertical-align: middle;
  background: color-mix(in srgb, var(--text) 4%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
  border-radius: 10px;
  transition: border-color 150ms ease, background-color 150ms ease;
}
a.attachment.attachment-card:hover {
  color: var(--text);
  text-decoration: none;
  background: color-mix(in srgb, var(--text) 7%, var(--surface));
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
}
a.attachment.attachment-card:active {
  background: color-mix(in srgb, var(--text) 10%, var(--surface));
}
:is(a.attachment-card, .attachment-card-action):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.attachment-card-icon {
  display: grid;
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  border-radius: 7px;
  place-items: center;
}
.attachment-card-icon svg {
  width: 16px;
  height: 16px;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.attachment-card-glyph {
  font: 700 12px/1 ui-monospace, "Cascadia Mono", Consolas, monospace;
}
.attachment-card-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.attachment-card-indicator, a.attachment-card-action {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  color: var(--secondary);
  transition: color 150ms ease, opacity 150ms ease;
}
.attachment-card-indicator {
  width: 16px;
  height: 16px;
  margin-inline-start: 2px;
  opacity: 0.65;
}
.attachment-card:is(:hover, :focus-visible) .attachment-card-indicator,
a.attachment-card-action:is(:hover, :focus-visible) {
  color: var(--accent);
  opacity: 1;
}
.attachment-card-pair {
  display: inline-flex;
  align-items: stretch;
  min-width: 0;
  width: fit-content;
  max-width: min(398px, 100%);
  vertical-align: middle;
  border: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
  border-radius: 10px;
}
.attachment-card-pair .attachment.attachment-card {
  border: none;
  background: transparent;
}
.attachment-card-pair a.attachment-card-action {
  width: 36px;
  border-radius: 10px;
}
.attachment-card-pair a:hover {
  background: color-mix(in srgb, var(--text) 7%, transparent);
}
.attachment-card-pair .attachment-card-indicator, .attachment-card-pair a.attachment-card-action {
  color: var(--accent);
  opacity: 1;
}
.attachment-list-item { display: flex; align-items: flex-start; gap: 6px; min-width: 0; max-width: 100%; }
.attachment-list-marker {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: flex-end;
  min-width: 1.25em;
  height: 42px;
}
.attachment-list-content { flex: 1 1 auto; min-width: 0; max-width: 100%; }
figure.attachment-player { display: block; min-width: 0; max-width: min(640px, 100%); margin: 8px 0; }
.attachment-player figcaption {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  color: color-mix(in srgb, var(--text) 75%, transparent);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.attachment-player figcaption .attachment-card-action { width: 24px; height: 24px; border-radius: 6px; }
.attachment-player audio { display: block; width: 360px; max-width: 100%; }
.attachment-player video { display: block; width: 100%; max-height: 420px; border-radius: 8px; background: #181818; }
`;
