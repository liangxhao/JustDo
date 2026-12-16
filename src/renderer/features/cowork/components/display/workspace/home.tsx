import './home.css';

import { ChevronDownIcon, FolderIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import type { WorktreeAction, WorktreeProblem, WorktreeState } from '@shared/cowork/worktrees.js';
import { i18nService } from '@/services/i18n';
import { worktreeMessages } from '@/features/cowork/worktree-messages';
import { GitBranchIcon } from '@/shared/components/icons/git-branch-icon';

const copy = {
  zh: {
    project: '选择项目', picker: '设置工作目录', defaultFolder: '默认工作目录', none: '不使用工作目录',
    clearWorktree: '取消选择工作树', createOnSend: '发送首条消息时创建',
    worktreeChecking: '正在检查 Git 工作目录…',
  },
  en: {
    project: 'Select project', picker: 'Set working directory', defaultFolder: 'Default working directory', none: 'Do not use a working directory',
    clearWorktree: 'Clear worktree selection', createOnSend: 'Create when sending the first message',
    worktreeChecking: 'Checking the Git working directory…',
  },
};

export function chatWidthProgress(reservedWidth = 0) {
  const range = window.screen.availWidth - 1280;
  return range > 0 ? Math.max(0, Math.min(1, (window.innerWidth - reservedWidth - 1280) / range)) : 0;
}

function homeWidth() {
  return (100 - 40 * chatWidthProgress()) + '%';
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

export function WorktreeChoice({ workspace, worktrees, action, problem, disabled, onChange }: {
  workspace?: string;
  worktrees?: WorktreeState;
  action?: WorktreeAction;
  problem?: WorktreeProblem;
  disabled: boolean;
  onChange(action?: WorktreeAction): void;
}) {
  const language = i18nService.getLanguage();
  const t = copy[language];
  const create = useRef<HTMLInputElement>(null);
  if (action?.type === 'switch') {
    const row = worktrees?.rows.find(row => row.path === action.path);
    const name = row?.branch || action.path.split(/[\\/]/u).filter(Boolean).at(-1) || action.path;
    return <div id="home-worktree-selection" className="home-worktree-chip" title={action.path}>
      <GitBranchIcon /><bdi>{name}</bdi>
      <button type="button" id="home-clear-worktree" aria-label={t.clearWorktree} title={t.clearWorktree}
        disabled={disabled} onClick={() => {
          onChange();
          requestAnimationFrame(() => {
            const target = create.current?.disabled === false ? create.current : document.getElementById('home-project');
            target?.focus({ preventScroll: true });
          });
        }}><XMarkIcon aria-hidden="true" /></button>
    </div>;
  }
  const source = worktrees?.rows.find(row => row.path === workspace && !row.unavailable);
  const createAction: WorktreeAction | undefined = worktrees && !worktrees.problem && workspace && source?.commit
    ? { type: 'create', workspace, root: worktrees.root, commit: source.commit } : undefined;
  const checked = action?.type === 'create';
  const available = checked || !!createAction;
  const reason = problem ?? (workspace ? undefined : 'noFolder');
  const description = reason ? worktreeMessages[language][reason] : available ? t.createOnSend : t.worktreeChecking;
  return <label className="home-worktree-toggle" htmlFor="home-new-worktree" title={description}>
    <input id="home-new-worktree" type="checkbox" ref={create} checked={checked} disabled={disabled || !available}
      aria-description={description}
      onChange={event => onChange(event.currentTarget.checked ? createAction : undefined)} />
    Worktree
  </label>;
}

export function NewPanelIcon() {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d="M8 5.5v5M5.5 8h5" />
  </svg>;
}
