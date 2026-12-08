import { escapeHtml } from '../../../../shared/markdown/escapeHtml';
import { allThemes, type ThemeDefinition } from '../../../../shared/theme/presets';
import { classicLight } from '../../../../shared/theme/presets/classic-light';

const pickerId = 'export-theme';
const appearanceOptions = ['light', 'dark'] as const;

const paletteTokens = {
  background: 'background',
  surface: 'surface',
  raised: 'surface-raised',
  text: 'foreground',
  secondary: 'text-secondary',
  border: 'border',
  accent: 'primary-hover',
  avatar: 'primary-muted',
  'user-bg': 'chat-user',
  'user-text': 'chat-user-foreground',
  'status-success': 'success',
  'status-warning': 'warning',
  'status-error': 'destructive',
} as const;

function renderPalette({ tokens }: ThemeDefinition): string {
  return Object.entries(paletteTokens).map(([name, token]) => `--${name}: ${tokens[token]};`).join('\n');
}

const schemeStyles = {
  light: `
  color-scheme: light;
  --table-header: rgba(0, 0, 0, 0.03);
  --code-text: #0d0d0d;
  --code-comment: #6e6e73;
  --code-keyword: #0169cc;
  --code-string: #008030;
  --code-number: #8046d9;
  --code-title: #a8560a;
  --avatar-radius: 50%;
  --error-avatar-color: var(--error);
  --error-avatar-background: color-mix(in srgb, var(--status-error) 15%, var(--surface));
  --error-avatar-shadow: none;
  --user-bubble-padding: 10px 14px;
  --user-bubble-radius: 12px 12px 4px 12px;
  --user-paragraph-gap: 8px;
`,
  dark: `
  color-scheme: dark;
  --table-header: rgba(255, 255, 255, 0.06);
  --code-text: #fff;
  --code-comment: #b9b9b9;
  --code-keyword: #f8a6c8;
  --code-string: #83d197;
  --code-number: #f1a275;
  --code-title: #b897f4;
  --avatar-radius: 10px;
  --error-avatar-color: color-mix(in srgb, var(--status-error) 64%, var(--text));
  --error-avatar-background: linear-gradient(145deg, color-mix(in srgb, var(--status-error) 19%, var(--raised)), color-mix(in srgb, var(--status-error) 8%, var(--surface)));
  --error-avatar-shadow: inset 0 0 0 1px color-mix(in srgb, var(--status-error) 38%, transparent), 0 2px 5px rgba(0, 0, 0, 0.16);
  --user-bubble-padding: 10px 16px;
  --user-bubble-radius: 20px;
  --user-paragraph-gap: 16px;
`,
} as const;

function selection(option: string): string {
  return `:root:has(#${pickerId} option${option}:checked)`;
}

export const sessionExportThemeStyles = `
:root {
  ${renderPalette(classicLight)}
  ${schemeStyles.light}
  --link: color-mix(in srgb, var(--accent) 90%, var(--text));
  --code-surface: var(--raised);
  --code-border: color-mix(in oklab, var(--code-text) 10%, transparent);
  --error: color-mix(in srgb, var(--status-error) 80%, var(--text));
}
.titlebar-theme { display: none; position: relative; }
@supports selector(:has(option:checked)) {
  .titlebar-theme { display: block; }
  ${selection('[data-scheme="dark"]')} { ${schemeStyles.dark} }
  ${allThemes.filter(theme => theme.meta.id !== classicLight.meta.id)
    .map(theme => `${selection(`[value="${theme.meta.id}"]`)} { ${renderPalette(theme)} }`).join('\n')}
}
.titlebar-theme svg {
  position: absolute;
  inset-inline-start: 7px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--accent);
  pointer-events: none;
}
.titlebar-theme select {
  display: block;
  max-width: min(132px, 36vw);
  height: 28px;
  padding-inline: 26px 5px;
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text);
  background: var(--surface);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.titlebar-theme select:hover { background: var(--raised); }
.titlebar-theme select:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
`;

const themeIcon = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 3a9 9 0 0 0 0 18h1.5a1.5 1.5 0 0 0 1.06-2.56 1.5 1.5 0 0 1 1.06-2.56H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3Z"/>' +
  '<path d="M7.5 12h.01M10 7.5h.01M15 7.5h.01M18 11.5h.01"/></svg>';

export function renderSessionExportThemePicker(
  labels: { label: string; light: string; dark: string },
  language: 'zh' | 'en',
): string {
  const groups = appearanceOptions.map(scheme => {
    const options = allThemes.filter(theme => theme.meta.appearance === scheme).map(({ meta }) =>
      `<option value="${escapeHtml(meta.id)}" data-scheme="${scheme}"${meta.id === classicLight.meta.id ? ' selected' : ''}>` +
        `${escapeHtml(language === 'zh' ? meta.name : meta.nameEn)}</option>`,
    ).join('');
    return `<optgroup label="${escapeHtml(labels[scheme])}">${options}</optgroup>`;
  }).join('');
  const label = escapeHtml(labels.label);
  return `<label class="titlebar-theme">${themeIcon}<select id="${pickerId}" aria-label="${label}" title="${label}">` +
    `${groups}</select></label>`;
}
