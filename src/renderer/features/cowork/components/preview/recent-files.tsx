import { XMarkIcon } from '@heroicons/react/24/outline';
import { useCallback, useState } from 'react';

import { useLanguage } from '@/services/i18n';
import { WorkspaceFileIcon } from '@/features/cowork/components/shared/file-type-icon';

interface Visit { workspace: string; path: string }

const key = 'files.recentPreviews';
const limit = 32;

function read(): Visit[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is Visit =>
      !!item && typeof item.workspace === 'string' && typeof item.path === 'string' && !!item.path).slice(0, limit) : [];
  } catch {
    return [];
  }
}

export function useRecentFiles(workspace?: string) {
  const [visits, setVisits] = useState(read);
  const update = useCallback((path: string, viewed: boolean) => {
    if (!workspace) return;
    const current = read();
    if (viewed && current[0]?.workspace === workspace && current[0].path === path) return;
    const remaining = current.filter(item => item.workspace !== workspace || item.path !== path);
    const next = viewed ? [{ workspace, path }, ...remaining].slice(0, limit) : remaining;
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { return; }
    setVisits(next);
  }, [workspace]);
  return {
    paths: visits.filter(item => item.workspace === workspace).slice(0, 8).map(item => item.path),
    viewed: useCallback((path: string) => update(path, true), [update]),
    forget: useCallback((path: string) => update(path, false), [update]),
  };
}

export function RecentFileCards({ paths, onOpen, onRemove }: {
  paths: string[];
  onOpen(path: string): void;
  onRemove(path: string): void;
}) {
  const label = useLanguage() === 'zh' ? '从最近访问移除' : 'Remove from recent visits';
  return paths.map(path => <div key={path} className="web-site" data-recent-file={path}>
    <button className="recent-open" title={path} onClick={() => onOpen(path)}>
      <b aria-hidden="true"><WorkspaceFileIcon name={path} /></b><span>{path.split('/').at(-1)}</span>
    </button>
    <button className="recent-delete" title={label} aria-label={label + ' · ' + path}
      onClick={() => onRemove(path)}><XMarkIcon /></button>
  </div>);
}
