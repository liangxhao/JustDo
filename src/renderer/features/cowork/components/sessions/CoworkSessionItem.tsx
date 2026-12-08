import { useDraggable } from '@dnd-kit/core';
import {
  ArrowDownTrayIcon,
  BookmarkIcon,
  DocumentDuplicateIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  Square2StackIcon,
} from '@heroicons/react/24/outline';
import { isSourceGroupedSession } from '@shared/cowork/sessionSource';
import { ExternalSessionStatus } from '@shared/integrations/externalSession';
import { useSyncExternalStore } from 'react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import CoworkSessionDetailsModal from '@/features/cowork/components/sessions/CoworkSessionDetailsModal';
import { WorktreeSessionIndicator } from '@/features/cowork/components/shared/WorktreeSessionIndicator';
import type {
  CoworkSessionStatus,
  CoworkSessionSummary,
  SessionGroup,
} from '@/features/cowork/coworkTypes';
import { isSessionExportRuntimeActive } from '@/features/cowork/sessionExport/exportEligibility';
import { appBrowserRegistry } from '@/features/plugins/app/runtime';
import { i18nService } from '@/services/i18n';
import ListChecksIcon from '@/shared/components/icons/ListChecksIcon';
import PencilSquareIcon from '@/shared/components/icons/PencilSquareIcon';
import TrashIcon from '@/shared/components/icons/TrashIcon';
import Modal from '@/shared/components/ui/Modal';
import Tooltip from '@/shared/components/ui/Tooltip';
import type { RootState } from '@/store';

import CoworkSessionDiagnosticsModal from './CoworkSessionDiagnosticsModal';

interface CoworkSessionItemProps {
  session: CoworkSessionSummary;
  hasUnread: boolean;
  isActive: boolean;
  isRuntimeRunning?: boolean;
  isAutomaticRetryActive?: boolean;
  isBatchMode: boolean;
  isSelected: boolean;
  showBatchOption?: boolean;
  groups?: SessionGroup[];
  onSelect: () => void;
  onDelete: () => void;
  onRename: (title: string) => void;
  onExport: () => void;
  onCopy: () => void;
  onTogglePinned: () => void;
  onToggleSelection: () => void;
  onEnterBatchMode: () => void;
  onMoveToGroup?: (groupId: string | null) => void;
}

const statusLabels: Record<CoworkSessionStatus, string> = {
  idle: 'coworkStatusIdle',
  running: 'coworkStatusRunning',
  completed: 'coworkStatusCompleted',
  error: 'coworkStatusError',
};

const CoworkSessionItem: React.FC<CoworkSessionItemProps> = ({
  session,
  hasUnread,
  isActive,
  isRuntimeRunning = false,
  isAutomaticRetryActive = false,
  isBatchMode,
  isSelected,
  showBatchOption = true,
  groups = [],
  onSelect,
  onDelete,
  onRename,
  onExport,
  onCopy,
  onTogglePinned,
  onToggleSelection,
  onEnterBatchMode,
  onMoveToGroup,
}) => {
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [renameValue, setRenameValue] = useState(session.title);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const [showGroupSubMenu, setShowGroupSubMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const sessionItemRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const ignoreNextBlurRef = useRef(false);
  const closeSubMenuTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const openSubMenu = () => {
    if (closeSubMenuTimerRef.current) {
      clearTimeout(closeSubMenuTimerRef.current);
      closeSubMenuTimerRef.current = null;
    }
    setShowGroupSubMenu(true);
  };

  const closeSubMenu = () => {
    closeSubMenuTimerRef.current = setTimeout(() => {
      setShowGroupSubMenu(false);
    }, 100);
  };

  const canMoveToGroup = !isSourceGroupedSession(session);

  // Draggable setup
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: session.id,
    data: { session },
    disabled: !canMoveToGroup,
  });

  useEffect(() => {
    if (!isRenaming) {
      setRenameValue(session.title);
      ignoreNextBlurRef.current = false;
    }
  }, [isRenaming, session.title]);

  const calculateMenuPosition = (clickX: number, clickY: number) => {
    const menuWidth = 180;
    const padding = 8;
    const x = Math.min(
      Math.max(padding, clickX),
      Math.max(padding, window.innerWidth - menuWidth - padding),
    );
    const y = Math.max(padding, clickY + 4);
    return { x, y };
  };

  const openMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isRenaming) return;
    if (menuPosition) {
      closeMenu();
      return;
    }
    setMenuPosition(calculateMenuPosition(e.clientX, e.clientY));
    setShowConfirmDelete(false);
  };

  const closeMenu = useCallback(() => {
    setMenuPosition(null);
    setShowConfirmDelete(false);
    setShowGroupSubMenu(false);
    if (closeSubMenuTimerRef.current) {
      clearTimeout(closeSubMenuTimerRef.current);
      closeSubMenuTimerRef.current = null;
    }
  }, []);

  const handleRenameClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      ignoreNextBlurRef.current = false;
      setIsRenaming(true);
      setShowConfirmDelete(false);
      setRenameValue(session.title);
      setMenuPosition(null);
    },
    [session.title],
  );

  const handleRenameSave = (e?: React.SyntheticEvent) => {
    e?.stopPropagation();
    ignoreNextBlurRef.current = true;
    const nextTitle = renameValue.trim();
    if (nextTitle && nextTitle !== session.title) {
      onRename(nextTitle);
    }
    setIsRenaming(false);
  };

  const handleRenameCancel = (e?: React.MouseEvent | React.KeyboardEvent) => {
    e?.stopPropagation();
    ignoreNextBlurRef.current = true;
    setRenameValue(session.title);
    setIsRenaming(false);
  };

  const handleRenameBlur = (event: React.FocusEvent<HTMLInputElement>) => {
    if (ignoreNextBlurRef.current) {
      ignoreNextBlurRef.current = false;
      return;
    }
    handleRenameSave(event);
  };

  const handleDeleteClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setShowConfirmDelete(true);
    setMenuPosition(null);
  }, []);

  const handleExportClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      closeMenu();
      sessionItemRef.current?.focus({ preventScroll: true });
      onExport();
    },
    [closeMenu, onExport],
  );

  const handleCopyClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      closeMenu();
      onCopy();
    },
    [closeMenu, onCopy],
  );

  const handleConfirmDelete = () => {
    onDelete();
    setShowConfirmDelete(false);
  };

  const handleCancelDelete = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setShowConfirmDelete(false);
  };

  const handleBatchClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      closeMenu();
      onEnterBatchMode();
    },
    [closeMenu, onEnterBatchMode],
  );

  const handleCopyMainSessionId = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      closeMenu();
      try {
        const result = await window.electron.cowork.getGatewaySessionId(session.id);
        if (!result.success || !result.sessionId) {
          throw new Error(result.error || 'Gateway session ID is unavailable');
        }
        await navigator.clipboard.writeText(result.sessionId);
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: { message: i18nService.t('copyMainSessionIdSuccess'), tone: 'success' },
          }),
        );
      } catch {
        window.dispatchEvent(
          new CustomEvent('app:showToast', {
            detail: { message: i18nService.t('copyMainSessionIdFailed'), tone: 'error' },
          }),
        );
      }
    },
    [closeMenu, session.id],
  );

  const handleShowDetails = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      closeMenu();
      setShowDetails(true);
    },
    [closeMenu],
  );

  const handleShowDiagnostics = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      closeMenu();
      setShowDiagnostics(true);
    },
    [closeMenu],
  );

  const handleTogglePinned = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      closeMenu();
      onTogglePinned();
    },
    [closeMenu, onTogglePinned],
  );

  const handleCloseDetails = useCallback(() => setShowDetails(false), []);

  useEffect(() => {
    if (!menuPosition) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target)) {
        closeMenu();
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
        requestAnimationFrame(() => sessionItemRef.current?.focus());
      }
    };
    const handleScroll = () => closeMenu();
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleScroll);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleScroll);
    };
  }, [closeMenu, menuPosition]);

  useLayoutEffect(() => {
    if (!menuPosition || !menuRef.current) return;
    const padding = 8;
    const rect = menuRef.current.getBoundingClientRect();
    const nextX = Math.min(
      Math.max(padding, menuPosition.x),
      Math.max(padding, window.innerWidth - rect.width - padding),
    );
    const nextY = Math.min(
      Math.max(padding, menuPosition.y),
      Math.max(padding, window.innerHeight - rect.height - padding),
    );
    if (nextX !== menuPosition.x || nextY !== menuPosition.y) {
      setMenuPosition({ x: nextX, y: nextY });
      return;
    }
    const focusFrame = requestAnimationFrame(() => {
      menuRef.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
        ?.focus();
    });
    return () => cancelAnimationFrame(focusFrame);
  }, [groups.length, menuPosition, showGroupSubMenu]);

  const handleSessionItemKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      setMenuPosition(calculateMenuPosition(rect.left + 24, rect.bottom));
      setShowConfirmDelete(false);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (isBatchMode) {
        onToggleSelection();
      } else {
        onSelect();
      }
    }
  };

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    ].filter(item => !item.disabled);
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowUp'
            ? (currentIndex - 1 + items.length) % items.length
            : (currentIndex + 1) % items.length;
    items[nextIndex]?.focus();
  };

  const setSessionNodeRef = useCallback(
    (node: HTMLDivElement | null) => {
      sessionItemRef.current = node;
      setNodeRef(node);
    },
    [setNodeRef],
  );

  useEffect(() => {
    if (!isRenaming) return;
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [isRenaming]);

  const renameLabel = i18nService.t('renameConversation');
  const deleteLabel = i18nService.t('deleteSession');
  const showRunningIndicator = isRuntimeRunning || isAutomaticRetryActive;
  const runtimeActivity = useSelector(
    (state: RootState) => state.cowork?.sessionRuntimeActivity[session.id],
  );
  const externalRunEnded = !showRunningIndicator && runtimeActivity === false &&
    session.external?.status === ExternalSessionStatus.Running;
  const externalActivity = session.external?.readOnly
    ? showRunningIndicator ? 'running' : externalRunEnded ? 'ended' : 'unknown'
    : undefined;
  const showUnreadIndicator = !showRunningIndicator && hasUnread;
  const batchLabel = i18nService.t('batchOperations');
  const moveToGroupLabel = i18nService.t('moveToGroup');
  const copyMainSessionIdLabel = i18nService.t('copyMainSessionId');
  const sessionDetailsLabel = i18nService.t('sessionDetailsMenu');
  const togglePinnedLabel = i18nService.t(session.pinned ? 'unpinConversation' : 'pinConversation');

  interface MenuItem {
    key: string;
    label: string;
    onClick: (e: React.MouseEvent) => void;
    onMouseEnter?: () => void;
    tone: 'neutral' | 'danger';
    isCheckbox?: boolean;
    checked?: boolean;
    disabled?: boolean;
    title?: string;
  }

  useSyncExternalStore(appBrowserRegistry.subscribe, appBrowserRegistry.getContextRevision);
  const pluginPresentation = appBrowserRegistry.sessionPresentation(session.id);
  const exportRunning = isSessionExportRuntimeActive(runtimeActivity ?? (isRuntimeRunning ? true : undefined), session) ||
    isAutomaticRetryActive || pluginPresentation.status === 'running';
  const menuItems = useMemo(() => {
    const items: MenuItem[] = [
      {
        key: 'details',
        label: sessionDetailsLabel,
        onClick: handleShowDetails,
        tone: 'neutral' as const,
      },
      {
        key: 'diagnostics',
        label: i18nService.t('diagnosticsTitle'),
        onClick: handleShowDiagnostics,
        tone: 'neutral' as const,
      },
      {
        key: 'pin',
        label: togglePinnedLabel,
        onClick: handleTogglePinned,
        tone: 'neutral' as const,
      },
      { key: 'rename', label: renameLabel, onClick: handleRenameClick, tone: 'neutral' as const },
      {
        key: 'copySessionId',
        label: copyMainSessionIdLabel,
        onClick: handleCopyMainSessionId,
        tone: 'neutral' as const,
      },
      {
        key: 'export',
        label: i18nService.t('exportSession'),
        onClick: handleExportClick,
        tone: 'neutral' as const,
        disabled: exportRunning || pluginPresentation.exportAllowed === false,
        title: exportRunning ? i18nService.t('coworkExportWaitForCompletion') : undefined,
      },
      ...(pluginPresentation.copyAllowed !== false
        ? [
            {
              key: 'copy',
              label: i18nService.t('coworkCopySession'),
              onClick: handleCopyClick,
              tone: 'neutral' as const,
              disabled: isRuntimeRunning || (!!session.nativeSessionKey && !session.historyBinding),
              title:
                session.nativeSessionKey && !session.historyBinding
                  ? i18nService.t('nativeBoundSessionCopyUnavailable')
                  : isRuntimeRunning
                    ? i18nService.t('coworkCopyWaitForCompletion')
                    : undefined,
            },
          ]
        : []),
    ];
    if (showBatchOption) {
      items.unshift({
        key: 'batch',
        label: batchLabel,
        onClick: handleBatchClick,
        tone: 'neutral' as const,
      });
    }
    if (canMoveToGroup && onMoveToGroup && groups.length > 0) {
      items.push({
        key: 'moveToGroup',
        label: moveToGroupLabel,
        onClick: (e: React.MouseEvent) => {
          e.stopPropagation();
        },
        onMouseEnter: openSubMenu,
        tone: 'neutral' as const,
      });
    }
    items.push({
      key: 'delete',
      label: deleteLabel,
      onClick: handleDeleteClick,
      tone: 'danger' as const,
    });
    return items;
  }, [
    pluginPresentation.exportAllowed,
    pluginPresentation.copyAllowed,
    session.nativeSessionKey,
    session.historyBinding,
    batchLabel,
    copyMainSessionIdLabel,
    deleteLabel,
    handleBatchClick,
    handleCopyMainSessionId,
    handleDeleteClick,
    handleExportClick,
    handleCopyClick,
    handleShowDetails,
    handleShowDiagnostics,
    handleTogglePinned,
    handleRenameClick,
    renameLabel,
    showBatchOption,
    canMoveToGroup,
    onMoveToGroup,
    groups.length,
    moveToGroupLabel,
    sessionDetailsLabel,
    togglePinnedLabel,
    isRuntimeRunning,
    exportRunning,
  ]);

  const handleMoveToGroup = (groupId: string | null) => {
    if (canMoveToGroup && onMoveToGroup) {
      onMoveToGroup(groupId);
    }
    closeMenu();
  };

  return (
    <>
      <div
        ref={setSessionNodeRef}
        {...attributes}
        {...listeners}
        style={{ opacity: isDragging ? 0.5 : 1 }}
        onContextMenu={!isBatchMode && !isRenaming ? openMenu : undefined}
        onKeyDown={!isRenaming ? handleSessionItemKeyDown : undefined}
        onClick={() => {
          if (isRenaming) return;
          closeMenu();
          if (isBatchMode) {
            onToggleSelection();
            return;
          }
          onSelect();
        }}
        aria-current={isActive ? 'page' : undefined}
        aria-label={session.title}
        role="button"
        tabIndex={isRenaming ? -1 : 0}
        className={`group relative min-h-8 rounded-lg pl-7 pr-2 py-1.5 cursor-pointer transition-all duration-150 ${
          isActive
            ? 'bg-black/[0.08] text-foreground dark:bg-surface-raised'
            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
        }`}
      >
        {/* Content area */}
        <div className="flex items-center">
          {isBatchMode && (
            <div className="mr-2 flex flex-shrink-0 items-center">
              <input
                type="checkbox"
                checked={isSelected}
                onChange={e => {
                  e.stopPropagation();
                  onToggleSelection();
                }}
                onClick={e => e.stopPropagation()}
                className="h-4 w-4 rounded border-gray-300 dark:border-gray-600 accent-primary cursor-pointer"
              />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <div className="flex items-center">
              {/* Status indicator */}
              {showRunningIndicator ? (
                <span
                  className="pointer-events-none absolute left-2 top-1/2 block h-3.5 w-3.5 -translate-y-1/2 text-secondary/80"
                  title={i18nService.t(statusLabels.running)}
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    className="h-full w-full animate-spin"
                    aria-hidden="true"
                  >
                    <circle
                      cx="12"
                      cy="12"
                      r="8.5"
                      stroke="currentColor"
                      strokeWidth="3"
                      opacity="0.25"
                    />
                    <circle
                      cx="12"
                      cy="12"
                      r="8.5"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeDasharray="20 34"
                    />
                  </svg>
                </span>
              ) : showUnreadIndicator ? (
                <span className="absolute left-3 top-1/2 block h-2 w-2 -translate-y-1/2 rounded-full bg-primary" />
              ) : null}
              {isRenaming ? (
                <input
                  ref={renameInputRef}
                  value={renameValue}
                  onChange={event => setRenameValue(event.target.value)}
                  onClick={event => event.stopPropagation()}
                  onKeyDown={event => {
                    if (event.key === 'Enter') {
                      handleRenameSave(event);
                    }
                    if (event.key === 'Escape') {
                      handleRenameCancel(event);
                    }
                  }}
                  onBlur={handleRenameBlur}
                  className="flex-1 min-w-0 rounded-lg border border-border bg-background px-2 py-1 text-sm font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                />
              ) : (
                <div className="flex-1 min-w-0 flex items-center gap-1">
                  <Tooltip
                    content={
                      pluginPresentation.titleSuffix
                        ? `${session.title} · ${pluginPresentation.titleSuffix}`
                        : session.title
                    }
                    position="top"
                    delay={500}
                    className="flex-1 min-w-0"
                  >
                    <h3
                      className={`cowork-session-title truncate text-xs leading-5 ${
                        isActive ? 'font-semibold text-foreground' : 'font-normal text-foreground'
                      }`}
                    >
                      {session.title}
                    </h3>
                    {Boolean(pluginPresentation.titleSuffix) && (
                      <p className="truncate text-[10px] text-red-500">
                        {pluginPresentation.titleSuffix}
                      </p>
                    )}
                  </Tooltip>
                  <WorktreeSessionIndicator
                    sessionId={session.id}
                    nativeSessionKey={session.nativeSessionKey}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {menuPosition && (
          <div
            ref={menuRef}
            className="fixed z-50 min-w-[160px] overflow-y-auto rounded-xl border border-border bg-surface shadow-lg"
            style={{
              top: menuPosition.y,
              left: menuPosition.x,
              maxHeight: 'calc(100vh - 16px)',
            }}
            role="menu"
            aria-label={session.title}
            onKeyDown={handleMenuKeyDown}
          >
            {menuItems.map(item => (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={item.onClick}
                onMouseEnter={item.onMouseEnter}
                disabled={item.disabled}
                title={item.title}
                className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
                  item.tone === 'danger'
                    ? 'text-red-500 hover:bg-red-500/10'
                    : 'text-foreground hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent'
                }`}
              >
                {item.key === 'batch' && <ListChecksIcon className="h-4 w-4" />}
                {(item.key === 'details' || item.key === 'diagnostics') && (
                  <InformationCircleIcon className="h-4 w-4" />
                )}
                {item.key === 'pin' && (
                  <BookmarkIcon className={`h-4 w-4 ${session.pinned ? 'fill-current' : ''}`} />
                )}
                {item.key === 'rename' && <PencilSquareIcon className="h-4 w-4" />}
                {item.key === 'copySessionId' && <DocumentDuplicateIcon className="h-4 w-4" />}
                {item.key === 'export' && <ArrowDownTrayIcon className="h-4 w-4" />}
                {item.key === 'copy' && <Square2StackIcon className="h-4 w-4" />}
                {item.key === 'delete' && <TrashIcon className="h-4 w-4" />}
                {item.key === 'moveToGroup' && (
                  <span className="h-4 w-4 flex items-center justify-center">→</span>
                )}
                {item.isCheckbox && (
                  <span className="h-4 w-4 flex items-center justify-center">
                    {item.checked ? (
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        className="h-4 w-4"
                      >
                        <rect
                          x="3"
                          y="3"
                          width="18"
                          height="18"
                          rx="2"
                          className="fill-primary stroke-primary"
                        />
                        <path
                          d="M9 12l2 2 4-4"
                          stroke="white"
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    ) : (
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        className="h-4 w-4"
                      >
                        <rect x="3" y="3" width="18" height="18" rx="2" />
                      </svg>
                    )}
                  </span>
                )}
                {item.label}
                {item.key === 'moveToGroup' && (
                  <span className="ml-auto">{showGroupSubMenu ? '▼' : '▶'}</span>
                )}
              </button>
            ))}
            {/* Group submenu */}
            {showGroupSubMenu && canMoveToGroup && onMoveToGroup && (
              <div
                className="border-t border-border pl-5"
                onMouseEnter={openSubMenu}
                onMouseLeave={closeSubMenu}
              >
                {/* Ungrouped option */}
                {session.groupId && (
                  <button
                    type="button"
                    onClick={() => handleMoveToGroup(null)}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs text-foreground hover:bg-surface-raised"
                  >
                    {i18nService.t('ungrouped')}
                  </button>
                )}
                {groups.map(group => (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => handleMoveToGroup(group.id)}
                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs ${
                      session.groupId === group.id
                        ? 'bg-surface-raised text-secondary'
                        : 'text-foreground hover:bg-surface-raised'
                    }`}
                  >
                    <span
                      className="w-3 h-3 rounded-full"
                      style={{ backgroundColor: group.color }}
                    />
                    {group.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Delete Confirmation Modal */}
        {showConfirmDelete && (
          <Modal
            onClose={handleCancelDelete}
            className="w-full max-w-sm mx-4 bg-surface rounded-2xl shadow-xl overflow-hidden"
          >
            {/* Header */}
            <div className="flex items-center gap-3 px-5 py-4">
              <div className="p-2 rounded-full bg-red-100 dark:bg-red-900/30">
                <ExclamationTriangleIcon className="h-5 w-5 text-red-600 dark:text-red-500" />
              </div>
              <h2 className="text-base font-semibold text-foreground">
                {i18nService.t('deleteTaskConfirmTitle')}
              </h2>
            </div>

            {/* Content */}
            <div className="px-5 pb-4">
              <p className="text-sm text-secondary">
                {pluginPresentation.deletionMessage ?? i18nService.t('deleteTaskConfirmMessage')}
              </p>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-3 px-5 py-4 border-t border-border">
              <button
                onClick={handleCancelDelete}
                className="px-4 py-2 text-sm font-medium rounded-lg text-secondary hover:bg-surface-raised transition-colors"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                onClick={handleConfirmDelete}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-red-500 hover:bg-red-600 text-white transition-colors"
              >
                {i18nService.t('deleteSession')}
              </button>
            </div>
          </Modal>
        )}
      </div>
      {showDiagnostics && (
        <CoworkSessionDiagnosticsModal
          sessionId={session.id}
          sessionTitle={session.title}
          externalActivity={externalActivity}
          scopeLabel={pluginPresentation.diagnosticScopeLabel}
          returnFocusRef={sessionItemRef}
          onClose={() => setShowDiagnostics(false)}
        />
      )}
      {showDetails && (
        <CoworkSessionDetailsModal
          sessionSummary={session}
          groups={groups}
          isRuntimeRunning={session.external?.readOnly ? showRunningIndicator : isRuntimeRunning}
          isRuntimeEnded={externalRunEnded}
          returnFocusRef={sessionItemRef}
          onClose={handleCloseDetails}
        />
      )}
    </>
  );
};

export default CoworkSessionItem;
