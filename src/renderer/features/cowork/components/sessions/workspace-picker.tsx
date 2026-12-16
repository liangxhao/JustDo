import { ClockIcon, FolderIcon, FolderPlusIcon, NoSymbolIcon } from '@heroicons/react/24/outline';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import type { WorktreeAction, WorktreeState } from '@shared/cowork/worktrees.js';
import type { ModelInfo, WorkspaceSelection } from '@shared/protocol.js';
import { useLanguage } from '@/services/i18n';
import { GitBranchIcon } from '@/shared/components/icons/git-branch-icon';
import './workspace-picker.css';

const labels = {
  zh: {
    title: '设置工作目录', summary: '文件和任务产物使用此目录，命令从这里启动。读取和搜索结果可能发送给模型。',
    browse: '选择工作空间', browseHint: '从电脑中选择一个文件夹',
    defaultFolder: '默认工作目录', none: '不使用工作目录', noneHint: '停用文件和命令工具',
    recent: '最近使用', empty: '暂无最近文件夹', emptyHint: '选择工作空间后，它会出现在这里。', current: '当前',
    worktrees: '同仓库工作树', chosen: '待使用',
  },
  en: {
    title: 'Set Working Directory', summary: 'Files and task outputs use this directory. Commands start here. Read and search results may be sent to the model.',
    browse: 'Choose workspace', browseHint: 'Choose a folder from your computer',
    defaultFolder: 'Default working directory', none: 'Do not use a working directory', noneHint: 'Disable file and command tools',
    recent: 'Recent', empty: 'No recent folders', emptyHint: 'Workspaces you select will appear here.', current: 'Current',
    worktrees: 'Repository worktrees', chosen: 'Selected',
  },
};

function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}

export function WorkspacePicker({ anchor, model, onDismiss, onSelect, worktrees, worktreeAction, onWorktree }: {
  anchor: HTMLButtonElement;
  model: ModelInfo;
  onDismiss(): void;
  onSelect(selection: WorkspaceSelection): void;
  worktrees?: WorktreeState;
  worktreeAction?: WorktreeAction;
  onWorktree?(action: WorktreeAction): void;
}) {
  const t = labels[useLanguage()];
  const popup = useRef<HTMLElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  const source = worktrees?.workspace;
  const siblings = onWorktree && worktrees && source && source === model.workspace
    ? worktrees.rows.filter(row => row.path !== source && !!row.commit && !row.unavailable) : [];
  const siblingPaths = new Set(siblings.map(row => row.path));
  const folders = (model.recentWorkspaces ?? []).filter(path => !siblingPaths.has(path));
  useLayoutEffect(() => {
    const panel = popup.current!;
    const place = () => {
      const margin = 12;
      const gap = 8;
      const button = anchor.getBoundingClientRect();
      if (!anchor.isConnected || !button.width || !button.height) { onDismiss(); return; }
      const { offsetWidth: width, offsetHeight: height } = panel;
      const above = button.top - margin;
      const below = window.innerHeight - button.bottom - margin;
      const top = above >= height + gap || above >= below ? button.top - height - gap : button.bottom + gap;
      const x = Math.max(margin, Math.min(button.left, window.innerWidth - width - margin));
      const y = Math.max(margin, Math.min(top, window.innerHeight - height - margin));
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
      const bounds = [x, y, width, height].join(',');
      if (panel.dataset.workspacePickerBounds !== bounds) panel.dataset.workspacePickerBounds = bounds;
    };
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !anchor.contains(event.target) && !panel.contains(event.target)) onDismiss();
    };
    place();
    browse.current?.focus({ preventScroll: true });
    const resize = new ResizeObserver(place);
    resize.observe(panel);
    resize.observe(anchor);
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      resize.disconnect();
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, onDismiss]);

  function close() {
    onDismiss();
    anchor.focus({ preventScroll: true });
  }
  function select(selection: WorkspaceSelection, current = false) {
    close();
    if (!current) onSelect(selection);
  }
  function row(id: string | undefined, name: string, detail: string, icon: ReactNode, current: boolean,
    selection: WorkspaceSelection, path?: string) {
    return <button type="button" key={path || id} id={id} className="workspace-option"
      title={path} data-recent-workspace={id ? undefined : ''} aria-current={current || undefined}
      onClick={() => select(selection, current)}>
      <span className="workspace-option-icon">{icon}</span>
      <span className="workspace-option-text"><span>{name}</span>
        <small dir={path ? 'ltr' : undefined}>{detail}</small></span>
      {current && <span className="workspace-current">{t.current}</span>}
    </button>;
  }

  return createPortal(<section id="workspace-picker" ref={popup} role="dialog" aria-labelledby="workspace-picker-title"
    onKeyDown={event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
    <header>
      <h2 id="workspace-picker-title">{t.title}</h2>
      <p>{t.summary}</p>
    </header>
    <div className="workspace-options">
      <button ref={browse} type="button" id="choose-workspace" className="workspace-option workspace-browse"
        onClick={() => select(true)}>
        <span className="workspace-option-icon"><FolderPlusIcon aria-hidden="true" /></span>
        <span className="workspace-option-text"><span>{t.browse}</span><small>{t.browseHint}</small></span>
      </button>
      {model.defaultWorkspace && row('use-default-workspace', t.defaultFolder, model.defaultWorkspace,
        <FolderIcon aria-hidden="true" />, model.workspace === model.defaultWorkspace, 'default', model.defaultWorkspace)}
      {row('disconnect-workspace', t.none, t.noneHint, <NoSymbolIcon aria-hidden="true" />, !model.workspace, false)}
    </div>
    <div className="workspace-recents">
      <div className="workspace-recent-list">
        {siblings.length > 0 && <div className="workspace-worktree-list">
          <h3><GitBranchIcon />{t.worktrees}</h3>
          {siblings.map(({ path, branch, commit }) => {
            const selected = worktreeAction?.type === 'switch' && worktreeAction.workspace === source &&
              worktreeAction.path === path && worktreeAction.commit === commit;
            return <button type="button" key={path} className="workspace-option" data-worktree-choice={path}
              title={path} aria-pressed={selected} onClick={() => {
                close();
                if (source && !selected) onWorktree?.({ type: 'switch', workspace: source, path, commit });
              }}>
              <span className="workspace-option-icon"><GitBranchIcon /></span>
              <span className="workspace-option-text">
                <bdi>{branch || folderName(path)}</bdi><small dir="ltr">{path}</small>
              </span>
              {selected && <span className="workspace-current">{t.chosen}</span>}
            </button>;
          })}
        </div>}
        <h3><ClockIcon aria-hidden="true" />{t.recent}{folders.length > 0 && <span>{folders.length}</span>}</h3>
        {folders.map(path => row(undefined, folderName(path), path, <FolderIcon aria-hidden="true" />,
          path === model.workspace, { recent: path }, path))}
        {!folders.length && <div className="workspace-recent-empty">
          <span className="workspace-option-icon"><FolderIcon aria-hidden="true" /></span>
          <strong>{t.empty}</strong><small>{t.emptyHint}</small>
        </div>}
      </div>
    </div>
  </section>, document.body);
}
