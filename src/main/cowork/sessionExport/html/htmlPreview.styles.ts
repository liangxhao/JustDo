import { classicDark } from '../../../../shared/theme/presets/classic-dark';
import { classicLight } from '../../../../shared/theme/presets/classic-light';
import type { ThemeDefinition } from '../../../../shared/theme/presets/types';

// The portable subset of the native Widget theme. An opaque frame needs its own palette.
function widgetPalette({ tokens }: ThemeDefinition): string {
  return `
  --surface: ${tokens.background};
  --card: ${tokens.surface};
  --elevated: ${tokens['surface-raised']};
  --text: ${tokens['text-primary']};
  --muted: ${tokens['text-secondary']};
  --border: ${tokens.border};
  --border-strong: ${tokens['input-border']};
  --accent: ${tokens.primary};
  --accent-fg: ${tokens['primary-foreground']};
  --ok: ${tokens.success};
  --warn: ${tokens.warning};
  --danger: ${tokens.destructive};
  --radius: ${tokens.radius};
`;
}

export const sessionExportWidgetPreviewStyles = `
@layer widget-defaults {
:root {
  color-scheme: light dark;
  ${widgetPalette(classicLight)}
  --text-strong: var(--text);
  --accent-fill: var(--accent);
  --info: var(--accent);
  --font-body: system-ui, sans-serif;
  --font-mono: ui-monospace, Consolas, monospace;
  --accent-subtle: color-mix(in srgb, var(--accent) 10%, transparent);
  --ok-subtle: color-mix(in srgb, var(--ok) 10%, transparent);
  --warn-subtle: color-mix(in srgb, var(--warn) 12%, transparent);
  --danger-subtle: color-mix(in srgb, var(--danger) 10%, transparent);
  --info-subtle: color-mix(in srgb, var(--info) 10%, transparent);
}
@media (prefers-color-scheme: dark) { :root { ${widgetPalette(classicDark)} } }
* { box-sizing: border-box; }
body { margin: 0; display: flow-root; font: 14px/1.5 var(--font-body); color: var(--text); }
h1, h2, h3 { margin: 0 0 8px; color: var(--text-strong); font-weight: 600; }
h1 { font-size: 18px; } h2 { font-size: 16px; } h3 { font-size: 14px; }
p { margin: 0 0 8px; }
button, input, select, textarea {
  font: 13px var(--font-body); color: var(--text); background: var(--elevated);
  border: 1px solid var(--border-strong); border-radius: var(--radius); padding: 6px 10px;
}
button.primary { color: var(--accent-fg); background: var(--accent-fill); border-color: transparent; }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
th { text-align: start; font-weight: 500; color: var(--muted); font-size: 12px; padding: 4px 8px; }
td { padding: 6px 8px; border-top: 1px solid var(--border); }
code, pre { font: 12px var(--font-mono); background: var(--card); border-radius: 4px; }
code { padding: 1px 5px; } pre { padding: 10px; overflow-x: auto; }
.card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px; }
.badge { display: inline-block; font-size: 12px; padding: 2px 10px; border-radius: 999px; background: var(--accent-subtle); color: var(--accent); }
.badge.ok { background: var(--ok-subtle); color: var(--ok); }
.badge.warn { background: var(--warn-subtle); color: var(--warn); }
.badge.danger { background: var(--danger-subtle); color: var(--danger); }
.badge.info { background: var(--info-subtle); color: var(--info); }
.metric { font-size: 24px; font-weight: 600; color: var(--text-strong); }
.muted { color: var(--muted); }
.row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
body:has(> svg:only-child) { display: grid; place-items: center; }
body > svg:only-child { max-width: 100%; }
}
`;
