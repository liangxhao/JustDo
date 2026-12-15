import { useId } from 'react';

import type { Appearance } from '@shared/app/preferences';

export function MessageLayoutPreview({ layout }: { layout: Appearance['layout'] }) {
  const bubble = layout === 'bubble';
  const textX = bubble ? 40 : 29;
  const footerY = bubble ? 73 : 67;
  return <svg viewBox="0 0 180 96" aria-hidden="true" data-message-layout-preview={layout}
    className="appearance-preview message-layout-preview">
    <rect width="180" height="96" fill="var(--surface-raised)" />
    <circle cx="15" cy="19" r="7" fill="var(--primary-muted)" />
    <path d="M15 14.5v9M10.5 19h9" stroke="var(--primary)" strokeWidth="1.5" />
    {bubble && <g fill="var(--primary-muted)" stroke="var(--border)" strokeWidth="1.5">
      <rect x="29" y="9" width="139" height="39" rx="10" />
      <path d="M29 19l-5 4.5 5-.8" strokeLinejoin="round" />
    </g>}
    <rect x={textX} y={bubble ? 20 : 11} width="72" height="4" rx="2" fill="var(--foreground)" opacity="0.75" />
    <g fill="var(--text-secondary)" opacity="0.52">
      <rect x={textX} y={bubble ? 30 : 22} width="111" height="3" rx="1.5" />
      <rect x={textX} y={bubble ? 39 : 31} width="91" height="3" rx="1.5" />
    </g>
    <path d={bubble ? 'M41 59h4M43 57v4' : 'M30 45h4M32 43v4'} stroke="var(--primary)" strokeWidth="1.25" opacity="0.8" />
    <rect x={textX + 9} y={bubble ? 57.5 : 43.5} width="70" height="3" rx="1.5" fill="var(--text-secondary)" opacity="0.62" />
    <g fill="var(--text-secondary)" opacity="0.42">
      <rect x={textX} y={footerY} width="42" height="2.5" rx="1.25" />
      <circle cx={textX + 48} cy={footerY + 1.25} r="1.25" />
      <rect x={textX + 54} y={footerY} width="34" height="2.5" rx="1.25" />
    </g>
  </svg>;
}

const modeColors = {
  light: {
    background: '#F8F9FB', sidebar: '#EBEDF0', sidebarHeading: '#C8CBD0', sidebarText: '#D5D7DB',
    surface: '#FFFFFF', heading: '#D5D7DB', text: '#E2E4E7',
  },
  dark: {
    background: '#0F1117', sidebar: '#151820', sidebarHeading: '#3A3F4B', sidebarText: '#2A2F3A',
    surface: '#1A1D27', heading: '#3A3F4B', text: '#252930',
  },
};

function ModeIllustration({ scheme, split = false }: { scheme: keyof typeof modeColors; split?: boolean }) {
  const colors = modeColors[scheme];
  return <>
    <rect width="120" height="80" fill={colors.background} />
    <rect width="30" height="80" fill={colors.sidebar} />
    <rect x="4" y="8" width="22" height="4" rx="2" fill={colors.sidebarHeading} />
    <g fill={colors.sidebarText}>
      <rect x="4" y="16" width="18" height="3" rx="1.5" />
      <rect x="4" y="22" width="20" height="3" rx="1.5" />
      <rect x="4" y="28" width="16" height="3" rx="1.5" />
    </g>
    <rect x="36" y="8" width="78" height="64" rx="4" fill={colors.surface} />
    <g fill={colors.heading}>
      <rect x="42" y="16" width="50" height="4" rx="2" />
      <rect x="42" y="46" width="40" height="4" rx="2" />
    </g>
    <g fill={colors.text}>
      <rect x="42" y="24" width="66" height="3" rx="1.5" />
      <rect x="42" y="30" width="60" height="3" rx="1.5" />
      <rect x="42" y="36" width="55" height="3" rx="1.5" />
      <rect x="42" y="54" width="66" height="3" rx="1.5" />
      {!split && <rect x="42" y="60" width="58" height="3" rx="1.5" />}
    </g>
  </>;
}

export function AppearanceModePreview({ mode }: { mode: Appearance['theme'] }) {
  const id = useId();
  const left = id + '-left';
  const right = id + '-right';
  return <svg viewBox="0 0 120 80" aria-hidden="true" data-appearance-mode-preview={mode} className="appearance-preview">
    {mode === 'system' ? <>
      <defs>
        <clipPath id={left}><rect width="60" height="80" /></clipPath>
        <clipPath id={right}><rect x="60" width="60" height="80" /></clipPath>
      </defs>
      <g clipPath={`url(#${left})`}><ModeIllustration scheme="light" split /></g>
      <g clipPath={`url(#${right})`}><ModeIllustration scheme="dark" split /></g>
      <line x1="60" y1="0" x2="60" y2="80" stroke="#888" strokeWidth="0.5" />
    </> : <ModeIllustration scheme={mode} />}
  </svg>;
}

export function ThemePalettePreview({ colors }: { colors: readonly [string, string, string, string] }) {
  const [background, sidebar, surface, detail] = colors;
  return <svg viewBox="0 0 120 80" aria-hidden="true" className="appearance-preview">
    <rect width="120" height="80" fill={background} />
    <rect x="6" y="10" width="30" height="60" rx="4" fill={sidebar} opacity="0.7" />
    <rect x="42" y="10" width="72" height="60" rx="4" fill={surface} opacity="0.5" />
    <circle cx="78" cy="40" r="12" fill={detail} opacity="0.8" />
    <rect x="48" y="56" width="60" height="6" rx="3" fill={sidebar} opacity="0.6" />
  </svg>;
}
