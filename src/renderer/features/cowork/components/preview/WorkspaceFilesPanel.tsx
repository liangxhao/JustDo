import {
  ArrowPathIcon,
  ChevronRightIcon,
  ClipboardDocumentIcon,
  DocumentDuplicateIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  ScissorsIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import type { WorkspaceDirectoryEntry } from '@shared/preview/filePreview';
import {
  normalizeWorkspaceRelativePath,
  WorkspaceFileMutationKind,
  WorkspaceFileTransferMode,
  workspaceParentDirectory,
} from '@shared/preview/workspaceFiles';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import { isDomElement, useOwnerDocument, useOwnerWindow } from '@/shared/dom/ownerDocument';

import { findFileApps } from '../mcpApps/fileApps';
import { McpAppIcon } from '../mcpApps/McpAppIcon';
import WorkspaceFileIcon from '../shared/WorkspaceFileIcon';
import { WorkspaceFileIconContext } from '../shared/WorkspaceFileIconContext';
import { isFilePreviewWithinPath } from './filePreviewNavigation';
import { useWorkspaceFileClipboard } from './useWorkspaceFileClipboard';
import WorkspaceFileNameDialog from './WorkspaceFileNameDialog';
import WorkspaceFilesContextMenu, {
  type WorkspaceFilesMenuItem,
} from './WorkspaceFilesContextMenu';

interface WorkspaceFilesPanelProps {
  activeFilePath?: string;
  isVisible?: boolean;
  reveal?: { relativePath: string };
  onOpenFile: (filePath: string, appHandlerId?: string) => void;
  onBeforeMutation?: (affectedPaths: string[]) => Promise<boolean>;
  sessionId: string;
}

type NameDialogState = {
  initialName: string;
  isSubmitting?: boolean;
} & (
  | { kind: typeof WorkspaceFileMutationKind.Rename; entry: WorkspaceDirectoryEntry }
  | { kind: typeof WorkspaceFileMutationKind.CreateDirectory; relativePath: string }
);

const WorkspaceFilesPanel = ({
  activeFilePath,
  isVisible = true,
  reveal,
  onOpenFile,
  onBeforeMutation,
  sessionId,
}: WorkspaceFilesPanelProps) => {
  const ownerDocument = useOwnerDocument();
  const ownerWindow = useOwnerWindow();
  const fileAppCatalog = useContext(WorkspaceFileIconContext);
  const treeRef = useRef<HTMLDivElement>(null);
  const [nameDialog, setNameDialog] = useState<NameDialogState | null>(null);
  const nameSubmission = useRef<symbol | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    entry?: WorkspaceDirectoryEntry;
    sessionId: string;
    x: number;
    y: number;
  } | null>(null);
  const [entriesByDirectory, setEntriesByDirectory] = useState<
    Record<string, WorkspaceDirectoryEntry[]>
  >({});
  const [expandedDirectories, setExpandedDirectories] = useState<Set<string>>(new Set());
  const [loadingDirectories, setLoadingDirectories] = useState<Set<string>>(new Set());
  const [failedDirectories, setFailedDirectories] = useState<Set<string>>(new Set());
  const [truncatedDirectories, setTruncatedDirectories] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const activeSessionIdRef = useRef(sessionId);
  const rootRequested = useRef(false);
  const directoryRequestsRef = useRef(new Map<string, symbol>());
  const filterInputRef = useRef<HTMLInputElement>(null);
  const treeItemRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingRevealPath = useRef<string | null>(null);
  const lastRevealRequest = useRef<typeof reveal>();
  activeSessionIdRef.current = sessionId;

  const loadDirectory = useCallback(
    async (relativePath: string) => {
      const requestedSessionId = sessionId;
      const request = Symbol();
      directoryRequestsRef.current.set(relativePath, request);
      const isCurrentRequest = () =>
        activeSessionIdRef.current === requestedSessionId &&
        directoryRequestsRef.current.get(relativePath) === request;
      const markFailed = () => {
        setFailedDirectories(current => new Set(current).add(relativePath));
        setEntriesByDirectory(current => {
          const next = { ...current };
          delete next[relativePath];
          return next;
        });
      };
      setLoadingDirectories(current => new Set(current).add(relativePath));
      setFailedDirectories(current => {
        const next = new Set(current);
        next.delete(relativePath);
        return next;
      });
      try {
        const result = await window.electron.shell.listWorkspaceDirectory(
          requestedSessionId,
          relativePath,
        );
        if (!isCurrentRequest()) return;
        if (!result.success) {
          markFailed();
          return;
        }
        setEntriesByDirectory(current => ({
          ...current,
          [relativePath]: result.entries.map(entry => ({
            ...entry,
            relativePath: normalizeWorkspaceRelativePath(entry.relativePath),
          })),
        }));
        setTruncatedDirectories(current => {
          const next = new Set(current);
          if (result.truncated) next.add(relativePath);
          else next.delete(relativePath);
          return next;
        });
      } catch {
        if (!isCurrentRequest()) return;
        markFailed();
      } finally {
        if (isCurrentRequest()) {
          setLoadingDirectories(current => {
            const next = new Set(current);
            next.delete(relativePath);
            return next;
          });
        }
      }
    },
    [sessionId],
  );

  useEffect(() => {
    const directoryRequests = directoryRequestsRef.current;
    directoryRequests.clear();
    setEntriesByDirectory({});
    setExpandedDirectories(new Set());
    setLoadingDirectories(new Set());
    setFailedDirectories(new Set());
    setTruncatedDirectories(new Set());
    setQuery('');
    setFocusedPath(null);
    rootRequested.current = false;
    lastRevealRequest.current = undefined;
    return () => directoryRequests.clear();
  }, [loadDirectory, sessionId]);

  useEffect(() => {
    if (rootRequested.current || !isVisible) return;
    rootRequested.current = true;
    void loadDirectory('');
  }, [isVisible, loadDirectory]);

  useEffect(() => {
    if (isVisible) filterInputRef.current?.focus();
  }, [isVisible]);

  useEffect(() => {
    setContextMenu(null);
    setNameDialog(null);
    nameSubmission.current = null;
  }, [sessionId, isVisible, ownerDocument]);

  useEffect(() => {
    if (!isVisible) return;
    if (lastRevealRequest.current === reveal) return;
    lastRevealRequest.current = reveal;
    pendingRevealPath.current = null;
    if (!reveal) return;
    const revealPath = reveal.relativePath;
    const parts = revealPath.split('/');
    if (parts.some(part => part === '..' || !part)) return;
    pendingRevealPath.current = revealPath;
    setQuery('');
    const parents = parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
    setExpandedDirectories(new Set(parents));
    setFocusedPath(revealPath);
    for (const parent of parents) void loadDirectory(parent);
  }, [isVisible, reveal, loadDirectory]);
  useEffect(() => {
    if (!isVisible || !pendingRevealPath.current) return;
    const node = treeItemRefs.current.get(pendingRevealPath.current);
    if (!node) return;
    pendingRevealPath.current = null;
    node.scrollIntoView?.({ block: 'nearest' });
    node.focus();
  }, [isVisible, reveal, entriesByDirectory, query, expandedDirectories]);

  const refreshDirectories = useCallback(() => {
    const directories = new Set(['', ...Object.keys(entriesByDirectory), ...expandedDirectories]);
    for (const directory of directories) void loadDirectory(directory);
  }, [entriesByDirectory, expandedDirectories, loadDirectory]);

  const {
    clipboard,
    refreshClipboard,
    copy,
    paste,
    mutate,
    clearError,
    isReadingClipboard,
    isWritingClipboard,
    isTransferring,
    affectedPaths,
    error,
  } = useWorkspaceFileClipboard({
    sessionId,
    onBeforeMutation,
    onTransferred: refreshDirectories,
  });

  useEffect(() => {
    if (!isVisible) return;
    const refresh = () => {
      void refreshClipboard();
    };
    ownerWindow.addEventListener('focus', refresh);
    return () => ownerWindow.removeEventListener('focus', refresh);
  }, [isVisible, ownerWindow, refreshClipboard]);

  const openMenu = (menu: NonNullable<typeof contextMenu>) => {
    setContextMenu(menu);
    void refreshClipboard();
  };

  const pasteDirectory = (entry?: WorkspaceDirectoryEntry) =>
    entry?.kind === 'directory'
      ? entry.relativePath
      : workspaceParentDirectory(entry?.relativePath ?? '');

  const startRename = (entry: WorkspaceDirectoryEntry) => {
    if (isTransferring || isWritingClipboard || nameDialog) return;
    clearError();
    setContextMenu(null);
    setNameDialog({ kind: WorkspaceFileMutationKind.Rename, entry, initialName: entry.name });
  };

  const startCreateDirectory = (entry?: WorkspaceDirectoryEntry) => {
    if (isTransferring || isWritingClipboard || nameDialog) return;
    clearError();
    setContextMenu(null);
    setNameDialog({
      kind: WorkspaceFileMutationKind.CreateDirectory,
      relativePath: pasteDirectory(entry),
      initialName: i18nService.t('coworkWorkspaceFilesNewFolderDefault'),
    });
  };

  const revealMutationResult = (relativePath: string) => {
    const normalizedPath = normalizeWorkspaceRelativePath(relativePath);
    const parts = normalizedPath.split('/');
    const parents = parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
    pendingRevealPath.current = normalizedPath;
    setQuery('');
    setFocusedPath(normalizedPath);
    setExpandedDirectories(current => new Set([...current, ...parents]));
    void loadDirectory(workspaceParentDirectory(normalizedPath));
  };

  const submitName = async (newName: string) => {
    if (!nameDialog || nameSubmission.current || isTransferring || isWritingClipboard) return;
    if (nameDialog.kind === WorkspaceFileMutationKind.Rename && newName === nameDialog.entry.name) {
      setNameDialog(null);
      return;
    }
    const operation = Symbol();
    nameSubmission.current = operation;
    const submittedDialog = { ...nameDialog, initialName: newName, isSubmitting: true };
    setNameDialog(submittedDialog);
    const result = await mutate({
      sessionId,
      kind: submittedDialog.kind,
      relativePath:
        submittedDialog.kind === WorkspaceFileMutationKind.Rename
          ? submittedDialog.entry.relativePath
          : submittedDialog.relativePath,
      newName,
    });
    if (nameSubmission.current !== operation) return;
    nameSubmission.current = null;
    setNameDialog(current =>
      current === submittedDialog
        ? result
          ? null
          : { ...submittedDialog, isSubmitting: false }
        : current,
    );
    if (result) revealMutationResult(result.relativePath);
  };

  const trashEntry = async (entry: WorkspaceDirectoryEntry) => {
    if (isTransferring || isWritingClipboard || nameDialog) return;
    const result = await mutate({
      sessionId,
      kind: WorkspaceFileMutationKind.Trash,
      relativePath: entry.relativePath,
    });
    if (!result) return;
    const parent = workspaceParentDirectory(entry.relativePath);
    (treeItemRefs.current.get(parent) ?? treeRef.current)?.focus();
  };

  const dismissMenu = () => {
    setContextMenu(null);
    const trigger = contextMenu?.entry && treeItemRefs.current.get(contextMenu.entry.relativePath);
    (trigger || treeRef.current)?.focus();
  };

  const reportActionFailure = () =>
    window.dispatchEvent(
      new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkWorkspaceFilesOperationFailed'),
      }),
    );

  const normalizedQuery = query.trim().toLocaleLowerCase();

  const toggleDirectory = useCallback(
    (relativePath: string) => {
      const isExpanded = expandedDirectories.has(relativePath);
      setExpandedDirectories(current => {
        const next = new Set(current);
        if (isExpanded) next.delete(relativePath);
        else next.add(relativePath);
        return next;
      });
      if (!isExpanded && !entriesByDirectory[relativePath]) void loadDirectory(relativePath);
    },
    [entriesByDirectory, expandedDirectories, loadDirectory],
  );

  const visibleTree = useMemo(() => {
    const collectDirectory = (
      relativePath: string,
      depth: number,
    ): Array<{ depth: number; entry: WorkspaceDirectoryEntry }> => {
      const rows: Array<{ depth: number; entry: WorkspaceDirectoryEntry }> = [];
      for (const entry of entriesByDirectory[relativePath] ?? []) {
        const childRows =
          entry.kind === 'directory' &&
          (expandedDirectories.has(entry.relativePath) ||
            (Boolean(normalizedQuery) && Boolean(entriesByDirectory[entry.relativePath])))
            ? collectDirectory(entry.relativePath, depth + 1)
            : [];
        const matchesSelf =
          !normalizedQuery || entry.name.toLocaleLowerCase().includes(normalizedQuery);
        if (matchesSelf || childRows.length > 0) {
          rows.push({ depth, entry });
          rows.push(...childRows);
        }
      }
      return rows;
    };
    return collectDirectory('', 0);
  }, [entriesByDirectory, expandedDirectories, normalizedQuery]);

  const focusTreeItem = useCallback(
    (index: number) => {
      const row = visibleTree[index];
      if (!row) return;
      setFocusedPath(row.entry.relativePath);
      treeItemRefs.current.get(row.entry.relativePath)?.focus();
    },
    [visibleTree],
  );
  const focusedPathIsVisible = visibleTree.some(row => row.entry.relativePath === focusedPath);

  const menuEntry = contextMenu?.entry;
  const fileApps =
    menuEntry && menuEntry.kind !== 'directory' ? findFileApps(fileAppCatalog, menuEntry.filePath) : [];
  const isFileMutationPending = (entry: WorkspaceDirectoryEntry) =>
    entry.kind !== 'directory' &&
    isTransferring &&
    affectedPaths.some(filePath => isFilePreviewWithinPath(entry.filePath, filePath));
  const iconClass = 'h-4 w-4 shrink-0';
  const menuItems: WorkspaceFilesMenuItem[] = [
    ...(menuEntry
      ? [
          {
            id: 'open',
            disabled: isFileMutationPending(menuEntry),
            label: i18nService.t(
              menuEntry.kind === 'directory'
                ? expandedDirectories.has(menuEntry.relativePath)
                  ? 'coworkWorkspaceFilesCollapseFolder'
                  : 'coworkWorkspaceFilesExpandFolder'
                : 'coworkWorkspaceFilesOpenFile',
            ),
            icon: <FolderOpenIcon className={iconClass} />,
            onSelect: () =>
              menuEntry.kind === 'directory'
                ? toggleDirectory(menuEntry.relativePath)
                : onOpenFile(menuEntry.filePath),
          },
          ...(fileApps.length > 1 ? fileApps.map(app => {
            const label = app.title && fileApps.some(other => other !== app && other.label === app.label)
              ? `${app.label} · ${app.title}`
              : app.label;
            return {
              id: app.id,
              label: i18nService.t('coworkWorkspaceFilesOpenWithApp').replace('{app}', () => label),
              icon: <McpAppIcon icons={app.icons} label={app.label} size="file" />,
              disabled: isFileMutationPending(menuEntry),
              onSelect: () => onOpenFile(menuEntry.filePath, app.id),
            };
          }) : []),
          {
            id: 'copy',
            label: i18nService.t('coworkWorkspaceFilesCopy'),
            icon: <DocumentDuplicateIcon className={iconClass} />,
            separated: true,
            disabled: isTransferring || isWritingClipboard,
            onSelect: () => {
              void copy(menuEntry, WorkspaceFileTransferMode.Copy);
            },
          },
          {
            id: 'cut',
            label: i18nService.t('coworkWorkspaceFilesCut'),
            icon: <ScissorsIcon className={iconClass} />,
            disabled: isTransferring || isWritingClipboard,
            onSelect: () => {
              void copy(menuEntry, WorkspaceFileTransferMode.Move);
            },
          },
        ]
      : []),
    {
      id: 'new-folder',
      label: i18nService.t('coworkWorkspaceFilesNewFolder'),
      icon: <FolderPlusIcon className={iconClass} />,
      disabled: isTransferring || isWritingClipboard,
      onSelect: () => startCreateDirectory(menuEntry),
    },
    {
      id: 'paste',
      label: i18nService.t('coworkWorkspaceFilesPaste'),
      icon: <ClipboardDocumentIcon className={iconClass} />,
      disabled:
        !clipboard?.paths.length || isReadingClipboard || isWritingClipboard || isTransferring,
      onSelect: () => {
        void paste(pasteDirectory(menuEntry));
      },
    },
    ...(menuEntry
      ? [
          {
            id: 'rename',
            label: i18nService.t('coworkWorkspaceFilesRename'),
            icon: <PencilSquareIcon className={iconClass} />,
            separated: true,
            disabled: isTransferring || isWritingClipboard,
            onSelect: () => startRename(menuEntry),
          },
          {
            id: 'trash',
            label: i18nService.t('coworkWorkspaceFilesTrash'),
            icon: <TrashIcon className={iconClass} />,
            disabled: isTransferring || isWritingClipboard,
            onSelect: () => {
              void trashEntry(menuEntry);
            },
          },
          {
            id: 'copy-path',
            label: i18nService.t('coworkWorkspaceFilesCopyPath'),
            icon: <LinkIcon className={iconClass} />,
            separated: true,
            disabled: isWritingClipboard,
            onSelect: () => {
              void ownerWindow.navigator.clipboard
                .writeText(menuEntry.filePath)
                .then(refreshClipboard, reportActionFailure);
            },
          },
          {
            id: 'reveal',
            label: i18nService.t('coworkFilePreviewShowInFolder'),
            icon: <FolderOpenIcon className={iconClass} />,
            onSelect: () => {
              void window.electron.shell.showItemInFolder(menuEntry.filePath).then(result => {
                if (!result.success) reportActionFailure();
              }, reportActionFailure);
            },
          },
        ]
      : []),
    {
      id: 'refresh',
      label: i18nService.t('coworkWorkspaceFilesRefresh'),
      icon: <ArrowPathIcon className={iconClass} />,
      separated: true,
      onSelect: refreshDirectories,
    },
  ];

  return (
    <section
      className="flex h-full min-h-0 flex-col bg-background"
      aria-label={i18nService.t('coworkWorkspaceFiles')}
    >
      <div
        className="flex h-10 shrink-0 items-center gap-1 px-2"
        role="toolbar"
        aria-label={i18nService.t('coworkWorkspaceFilesTools')}
      >
        <span className="mr-auto min-w-0 truncate text-xs font-medium text-secondary">
          {i18nService.t('coworkWorkspaceFiles')}
        </span>
        <button
          type="button"
          onClick={refreshDirectories}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
          title={i18nService.t('coworkWorkspaceFilesRefresh')}
          aria-label={i18nService.t('coworkWorkspaceFilesRefresh')}
          aria-busy={loadingDirectories.size > 0}
        >
          <ArrowPathIcon
            className={`h-4 w-4 ${loadingDirectories.size > 0 ? 'animate-spin motion-reduce:animate-spin' : ''}`}
          />
        </button>
        <button
          type="button"
          onClick={() => {
            pendingRevealPath.current = null;
            setExpandedDirectories(new Set());
            setQuery('');
            setFocusedPath(null);
          }}
          disabled={expandedDirectories.size === 0 && query.length === 0}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
          title={i18nService.t('coworkWorkspaceFilesCollapseAll')}
          aria-label={i18nService.t('coworkWorkspaceFilesCollapseAll')}
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4 13V4h9M9 9h11v11H9zM12 14.5h5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
      <div className="shrink-0 border-b border-border px-2 pb-2">
        <label className="flex h-8 items-center gap-2 rounded-lg border border-border bg-surface-raised px-2.5 text-secondary focus-within:border-primary/60">
          <MagnifyingGlassIcon className="h-4 w-4 shrink-0" />
          <input
            ref={filterInputRef}
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'ArrowDown' || visibleTree.length === 0) return;
              event.preventDefault();
              focusTreeItem(0);
            }}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted focus:outline-none"
            placeholder={i18nService.t('coworkWorkspaceFilesFilter')}
            aria-label={i18nService.t('coworkWorkspaceFilesFilter')}
          />
        </label>
      </div>
      {error && (!nameDialog || nameDialog.isSubmitting) && (
        <div className="shrink-0 px-3 py-2 text-xs text-destructive" role="alert">
          {error}
        </div>
      )}
      {isTransferring && (
        <div className="shrink-0 px-3 py-2 text-xs text-muted" role="status">
          {i18nService.t('coworkWorkspaceFilesTransferring')}
        </div>
      )}
      <div
        ref={treeRef}
        className="min-h-0 flex-1 overflow-auto py-1"
        role="tree"
        tabIndex={visibleTree.length ? -1 : 0}
        aria-busy={isTransferring}
        onContextMenu={event => {
          event.preventDefault();
          openMenu({ sessionId, x: event.clientX, y: event.clientY });
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          const itemPath = isDomElement(event.target)
            ? event.target.closest('[role="treeitem"]')?.getAttribute('data-relative-path')
            : null;
          const entry = visibleTree.find(row => row.entry.relativePath === itemPath)?.entry;
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            const rect = (
              entry ? treeItemRefs.current.get(entry.relativePath) : treeRef.current
            )?.getBoundingClientRect();
            openMenu({ entry, sessionId, x: rect?.left ?? 8, y: rect?.bottom ?? 8 });
          } else if (
            (event.ctrlKey || event.metaKey) &&
            event.shiftKey &&
            !event.altKey &&
            event.key.toLowerCase() === 'n'
          ) {
            event.preventDefault();
            startCreateDirectory(entry);
          } else if (
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.shiftKey &&
            event.key === 'F2' &&
            entry
          ) {
            event.preventDefault();
            startRename(entry);
          } else if (
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.shiftKey &&
            event.key === 'Delete' &&
            entry
          ) {
            event.preventDefault();
            void trashEntry(entry);
          } else if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
            const key = event.key.toLowerCase();
            if (key === 'v') {
              event.preventDefault();
              void paste(pasteDirectory(entry));
            } else if ((key === 'c' || key === 'x') && entry) {
              event.preventDefault();
              void copy(
                entry,
                key === 'c' ? WorkspaceFileTransferMode.Copy : WorkspaceFileTransferMode.Move,
              );
            }
          }
        }}
      >
        {loadingDirectories.has('') && !entriesByDirectory[''] ? (
          <div className="px-4 py-3 text-sm text-muted" role="status">
            {i18nService.t('loading')}
          </div>
        ) : failedDirectories.has('') ? (
          <div className="px-4 py-3 text-sm text-destructive" role="alert">
            {i18nService.t('coworkWorkspaceFilesLoadFailed')}
          </div>
        ) : visibleTree.length === 0 ? (
          <div className="px-4 py-3 text-sm text-muted">
            {i18nService.t(
              normalizedQuery ? 'coworkWorkspaceFilesNoMatches' : 'coworkWorkspaceFilesEmpty',
            )}
          </div>
        ) : (
          visibleTree.map(({ depth, entry }, index) => {
            const isDirectory = entry.kind === 'directory';
            const isExpanded = isDirectory && expandedDirectories.has(entry.relativePath);
            const isLoading = isDirectory && loadingDirectories.has(entry.relativePath);
            return (
              <div key={entry.relativePath} role="none">
                <button
                  ref={element => {
                    if (element) treeItemRefs.current.set(entry.relativePath, element);
                    else treeItemRefs.current.delete(entry.relativePath);
                  }}
                  type="button"
                  role="treeitem"
                  data-relative-path={entry.relativePath}
                  aria-expanded={isDirectory ? isExpanded : undefined}
                  aria-level={depth + 1}
                  aria-disabled={isFileMutationPending(entry) || undefined}
                  aria-selected={!isDirectory && activeFilePath === entry.filePath}
                  tabIndex={
                    focusedPath === entry.relativePath || (!focusedPathIsVisible && index === 0)
                      ? 0
                      : -1
                  }
                  onFocus={() => setFocusedPath(entry.relativePath)}
                  onContextMenu={event => {
                    event.preventDefault();
                    event.stopPropagation();
                    event.currentTarget.focus();
                    setFocusedPath(entry.relativePath);
                    openMenu({ entry, sessionId, x: event.clientX, y: event.clientY });
                  }}
                  onClick={() => {
                    if (isDirectory) toggleDirectory(entry.relativePath);
                    else if (!isFileMutationPending(entry)) onOpenFile(entry.filePath);
                  }}
                  onKeyDown={event => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      focusTreeItem(Math.min(index + 1, visibleTree.length - 1));
                    } else if (event.key === 'ArrowUp') {
                      event.preventDefault();
                      focusTreeItem(Math.max(index - 1, 0));
                    } else if (event.key === 'Home') {
                      event.preventDefault();
                      focusTreeItem(0);
                    } else if (event.key === 'End') {
                      event.preventDefault();
                      focusTreeItem(visibleTree.length - 1);
                    } else if (event.key === 'ArrowRight' && isDirectory && !isExpanded) {
                      event.preventDefault();
                      toggleDirectory(entry.relativePath);
                    } else if (event.key === 'ArrowRight' && isDirectory && isExpanded) {
                      event.preventDefault();
                      if (visibleTree[index + 1]?.depth === depth + 1) focusTreeItem(index + 1);
                    } else if (event.key === 'ArrowLeft' && isDirectory && isExpanded) {
                      event.preventDefault();
                      toggleDirectory(entry.relativePath);
                    } else if (event.key === 'ArrowLeft' && depth > 0) {
                      event.preventDefault();
                      for (let parentIndex = index - 1; parentIndex >= 0; parentIndex -= 1) {
                        if (visibleTree[parentIndex]?.depth === depth - 1) {
                          focusTreeItem(parentIndex);
                          break;
                        }
                      }
                    }
                  }}
                  className={`flex h-7 w-full items-center gap-1.5 pr-3 text-left text-sm text-foreground hover:bg-surface-raised focus-visible:bg-surface-raised focus-visible:outline-none ${
                    !isDirectory && activeFilePath === entry.filePath ? 'bg-surface-raised' : ''
                  } ${
                    clipboard?.mode === WorkspaceFileTransferMode.Move &&
                    clipboard.paths.some(filePath =>
                      isFilePreviewWithinPath(entry.filePath, filePath),
                    )
                      ? 'opacity-50'
                      : ''
                  }`}
                  style={{ paddingLeft: `${8 + depth * 16}px` }}
                  title={entry.filePath}
                >
                  {isDirectory ? (
                    <ChevronRightIcon
                      className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                    />
                  ) : (
                    <span className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  {isDirectory ? (
                    <FolderIcon className="h-4 w-4 shrink-0 text-secondary" />
                  ) : (
                    <WorkspaceFileIcon fileName={entry.name} />
                  )}
                  <span className="truncate">{entry.name}</span>
                  {isLoading && (
                    <span className="ml-auto text-xs text-muted">{i18nService.t('loading')}</span>
                  )}
                </button>
                {isExpanded && failedDirectories.has(entry.relativePath) && (
                  <div
                    className="py-1 pr-3 text-xs text-destructive"
                    style={{ paddingLeft: `${40 + depth * 16}px` }}
                  >
                    {i18nService.t('coworkWorkspaceFilesLoadFailed')}
                  </div>
                )}
                {isExpanded && truncatedDirectories.has(entry.relativePath) && (
                  <div
                    className="py-1 pr-3 text-xs text-muted"
                    style={{ paddingLeft: `${40 + depth * 16}px` }}
                  >
                    {i18nService.t('coworkWorkspaceFilesTruncated')}
                  </div>
                )}
              </div>
            );
          })
        )}
        {truncatedDirectories.has('') && (
          <div className="px-4 py-2 text-xs text-muted">
            {i18nService.t('coworkWorkspaceFilesTruncated')}
          </div>
        )}
      </div>
      {isVisible && contextMenu?.sessionId === sessionId && (
        <WorkspaceFilesContextMenu
          key={`${contextMenu.entry?.relativePath ?? ''}:${contextMenu.x}:${contextMenu.y}`}
          x={contextMenu.x}
          y={contextMenu.y}
          items={menuItems}
          onDismiss={dismissMenu}
        />
      )}
      {isVisible && nameDialog && !nameDialog.isSubmitting && (
        <WorkspaceFileNameDialog
          initialName={nameDialog.initialName}
          isRenaming={nameDialog.kind === WorkspaceFileMutationKind.Rename}
          selectBasename={
            nameDialog.kind === WorkspaceFileMutationKind.Rename && nameDialog.entry.kind === 'file'
          }
          error={error}
          onChange={clearError}
          onCancel={() => {
            clearError();
            setNameDialog(null);
          }}
          onSubmit={newName => {
            void submitName(newName);
          }}
        />
      )}
    </section>
  );
};

export default WorkspaceFilesPanel;
