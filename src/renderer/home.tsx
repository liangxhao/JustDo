import './home.css';

import { ChevronDownIcon, FolderIcon } from '@heroicons/react/24/outline';
import { type ReactNode, useEffect, useState } from 'react';

import { i18nService } from './i18n';

const copy = {
  zh: { project: '选择项目', picker: '设置工作目录', defaultFolder: '默认工作目录', none: '不使用工作目录' },
  en: { project: 'Select project', picker: 'Set working directory', defaultFolder: 'Default working directory', none: 'Do not use a working directory' },
};

// Keep the original chat gutters at normal widths. On a wide display the
// column gradually narrows to 60% as the window approaches the screen width.
function homeWidth() {
  const range = window.screen.availWidth - 1280;
  const progress = range > 0 ? Math.max(0, Math.min(1, (window.innerWidth - 1280) / range)) : 0;
  return (100 - 40 * progress) + '%';
}

export function ComposerColumn({ home, children }: { home: boolean; children: ReactNode }) {
  const [width, setWidth] = useState(homeWidth);
  useEffect(() => {
    if (!home) return;
    const resize = () => setWidth(homeWidth());
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [home]);
  const composer = <div className="composer">{children}</div>;
  return home ? <div className="home-column" style={{ width }}>{composer}</div> : composer;
}

export function ProjectPicker({ path, defaultPath, disabled, expanded, onSelect }: {
  path?: string;
  defaultPath?: string;
  disabled: boolean;
  expanded: boolean;
  onSelect(anchor: HTMLButtonElement): void;
}) {
  const t = copy[i18nService.getLanguage()];
  const name = path ? path === defaultPath ? t.defaultFolder : path.split(/[\\/]/).filter(Boolean).at(-1) || path :
    disabled && !defaultPath ? t.project : t.none;
  return <div className="project-tools">
    <button type="button" id="home-project" aria-label={t.picker + ' · ' + name} disabled={disabled}
      aria-haspopup="dialog" aria-expanded={expanded} title={path || t.picker} onClick={event => onSelect(event.currentTarget)}>
      <FolderIcon />
      {path ? <span id="workspace-badge" title={path}><bdi dir="ltr">{name}</bdi></span>
        : <span>{name}</span>}
      <ChevronDownIcon />
    </button>
  </div>;
}

export function NewPanelIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d="M8 5.5v5M5.5 8h5" />
  </svg>;
}
