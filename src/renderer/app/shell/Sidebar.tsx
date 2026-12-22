import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import type { SessionExportMcpAppBranding } from '@shared/cowork/sessionExportMcpAppBranding';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useSyncExternalStore } from 'react';
import { useSelector } from 'react-redux';

import {
  type FilePreviewNavigationOptions,
  runGuardedFilePreviewNavigation,
} from '@/features/cowork/components/preview/filePreviewNavigation';
import CoworkSessionList from '@/features/cowork/components/sessions/CoworkSessionList';
import { toggleVisibleSessionSelection } from '@/features/cowork/components/sessions/sessionSelection';
import {
  selectCoworkSessions,
  selectCurrentSessionId,
  selectSessionDirectory,
} from '@/features/cowork/coworkSelectors';
import { coworkService } from '@/features/cowork/coworkService';
import ExportSessionModal from '@/features/cowork/sessionExport/ExportSessionModal';
import { useSessionExport } from '@/features/cowork/sessionExport/useSessionExport';
import { requestCoworkSessionListAction } from '@/features/cowork/sessionListActions';
import { appBrowserRegistry } from '@/features/plugins/app/runtime';
import { i18nService } from '@/services/i18n';
import ComposeIcon from '@/shared/components/icons/ComposeIcon';
import SearchIcon from '@/shared/components/icons/SearchIcon';
import TrashIcon from '@/shared/components/icons/TrashIcon';
import Modal from '@/shared/components/ui/Modal';
import { store } from '@/store';

import NavigationRail from './NavigationRail';
import { isShellSessionInScope, isShellSessionVisible, loadShellSession } from './shellSessions';
import { isSessionListView, SidebarView } from './sidebarNavigation';
import { useSessionListResize } from './useSessionListResize';

interface SidebarProps {
  readSessionExportBranding?: (sessionId: string) => SessionExportMcpAppBranding | undefined;
  onShowSettings: () => void;
  activeView: SidebarView;
  onShowCowork: () => void;
  onShowExternalSessions: () => void;
  onShowScheduledTasks: () => void;
  onShowWorkboard: () => void;
  showWorkboard: boolean;
  onShowMemory: () => void;
  onShowPlugins: () => void;
  onNewChat: () => void;
  onBeforeCoworkNavigation: (options?: FilePreviewNavigationOptions) => Promise<boolean>;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onSearch: () => void;
  searchOpen: boolean;
}

const Sidebar: React.FC<SidebarProps> = ({
  readSessionExportBranding,
  onShowSettings,
  activeView,
  onShowCowork,
  onShowExternalSessions,
  onShowScheduledTasks,
  onShowWorkboard,
  showWorkboard,
  onShowMemory,
  onShowPlugins,
  onNewChat,
  onBeforeCoworkNavigation,
  isCollapsed,
  onToggleCollapse,
  onSearch,
  searchOpen,
}) => {
  const sessionNavigationRequestRef = useRef(0);
  const sessionListId = useId();
  const sessionListScrollRef = useRef<HTMLDivElement>(null);
  const sessionListScroll = useRef({ desktop: 0, external: 0 });
  // An unmounted sidebar no longer owns any pending navigation.
  useEffect(() => {
    return () => {
      sessionNavigationRequestRef.current += 1;
    };
  }, []);
  const sessions = useSelector(selectCoworkSessions);
  const directory = useSelector(selectSessionDirectory);
  const sessionListStatus = useSelector(
    (state: import('@/store').RootState) => state.cowork.sessionListStatus,
  );
  const currentSessionId = useSelector(selectCurrentSessionId);
  const unreadScheduledTaskResults = useSelector(
    (state: import('@/store').RootState) => state.scheduledTask.unreadResultCount,
  );
  const [isBatchMode, setIsBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [displayedSessionIds, setDisplayedSessionIds] = useState<string[]>([]);
  const handleVisibleSessionIdsChange = useCallback((ids: string[]) => {
    setDisplayedSessionIds(current =>
      current.length === ids.length && current.every((id, index) => id === ids[index])
        ? current
        : ids,
    );
  }, []);
  const [showBatchDeleteConfirm, setShowBatchDeleteConfirm] = useState(false);
  const externalOnly = activeView === SidebarView.ExternalSessions;
  const listScope = externalOnly ? 'external' : 'desktop';
  const isSessionListVisible = isSessionListView(activeView) && !isCollapsed;
  const showSessionView = externalOnly ? onShowExternalSessions : onShowCowork;
  const sessionListResize = useSessionListResize(isSessionListVisible);
  const canResizeSessionList = sessionListResize.minWidth < sessionListResize.maxWidth;

  useLayoutEffect(() => {
    const scrollContainer = sessionListScrollRef.current;
    if (isSessionListVisible && scrollContainer) {
      scrollContainer.scrollTop = sessionListScroll.current[listScope];
    }
  }, [isSessionListVisible, listScope]);

  useEffect(() => {
    sessionNavigationRequestRef.current += 1;
    setIsBatchMode(false);
    setSelectedIds(new Set());
    setShowBatchDeleteConfirm(false);
  }, [activeView, isSessionListVisible]);

  useEffect(() => {
    if (searchOpen) sessionNavigationRequestRef.current += 1;
  }, [searchOpen]);

  const handleSelectSession = async (sessionId: string) => {
    const requestId = ++sessionNavigationRequestRef.current;
    const isCurrent = () => requestId === sessionNavigationRequestRef.current;
    await runGuardedFilePreviewNavigation(
      onBeforeCoworkNavigation,
      async () => {
        if (!isCurrent()) return;
        showSessionView();
        await loadShellSession(sessionId, isCurrent);
      },
      { preserveTabs: true },
    );
  };

  const handleDeleteSession = async (sessionId: string) => {
    const deleteSession = () => coworkService.deleteSession(sessionId);
    if (sessionId === currentSessionId) {
      await runGuardedFilePreviewNavigation(onBeforeCoworkNavigation, deleteSession);
      return;
    }
    await deleteSession();
  };

  const handleRenameSession = async (sessionId: string, title: string) => {
    const renamed = await coworkService.renameSession(sessionId, title).catch(() => false);
    if (!renamed) {
      window.dispatchEvent(
        new CustomEvent('app:showToast', { detail: i18nService.t('coworkRenameFailed') }),
      );
    }
  };

  useSyncExternalStore(appBrowserRegistry.subscribe, appBrowserRegistry.getContextRevision);
  const scopedDirectory = directory.filter(session => isShellSessionInScope(session, externalOnly));
  const visibleDirectory = scopedDirectory.filter(isShellSessionVisible);
  const visibleDirectoryIds = new Set(visibleDirectory.map(session => session.id));
  const visibleSessions = sessions.filter(session => visibleDirectoryIds.has(session.id));
  const { openExport, modalProps: exportModalProps } = useSessionExport(
    visibleSessions, visibleDirectory, readSessionExportBranding,
  );
  const handleCopySession = async (sessionId: string) => {
    const requestId = ++sessionNavigationRequestRef.current;
    await runGuardedFilePreviewNavigation(
      onBeforeCoworkNavigation,
      async () => {
        if (requestId !== sessionNavigationRequestRef.current) return;
        showSessionView();
        const session = await coworkService.loadSession(sessionId, {
          canSelect: () => requestId === sessionNavigationRequestRef.current,
        });
        if (
          requestId === sessionNavigationRequestRef.current &&
          session &&
          store.getState().cowork.currentSession?.id === sessionId
        ) {
          requestCoworkSessionListAction({ action: 'copy', sessionId });
        }
      },
      { preserveTabs: true },
    );
  };

  const handleEnterBatchMode = useCallback((sessionId: string) => {
    setIsBatchMode(true);
    setSelectedIds(new Set([sessionId]));
  }, []);

  const handleExitBatchMode = useCallback(() => {
    setIsBatchMode(false);
    setSelectedIds(new Set());
    setShowBatchDeleteConfirm(false);
  }, []);

  const handleToggleSelection = useCallback((sessionId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(sessionId)) {
        next.delete(sessionId);
      } else {
        next.add(sessionId);
      }
      return next;
    });
  }, []);

  const visibleSessionIds = displayedSessionIds.filter(id => visibleDirectoryIds.has(id));
  const visibleSelection = new Set([...selectedIds].filter(id => visibleSessionIds.includes(id)));
  const handleSelectAll = () =>
    setSelectedIds(previous => toggleVisibleSessionSelection(previous, visibleSessionIds));

  const handleBatchDeleteClick = useCallback(() => {
    if (selectedIds.size === 0) return;
    setShowBatchDeleteConfirm(true);
  }, [selectedIds.size]);

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds).filter(id => visibleSessionIds.includes(id));
    if (ids.length === 0) return;
    const deleteSessions = async () => {
      await coworkService.deleteSessions(ids);
      handleExitBatchMode();
    };
    if (currentSessionId && ids.includes(currentSessionId)) {
      await runGuardedFilePreviewNavigation(onBeforeCoworkNavigation, deleteSessions);
      return;
    }
    await deleteSessions();
  };

  const navigateFromRail = (navigate: () => void) => {
    sessionNavigationRequestRef.current += 1;
    navigate();
  };
  const navigateToSessionList = (view: SidebarView, navigate: () => void) => {
    navigateFromRail(navigate);
    if (activeView === view || isCollapsed) onToggleCollapse();
  };

  return (
    <>
      <NavigationRail
        activeView={activeView}
        sessionListId={sessionListId}
        isSessionListExpanded={isSessionListVisible}
        showWorkboard={showWorkboard}
        unreadScheduledTaskResults={unreadScheduledTaskResults}
        onShowHome={() => navigateToSessionList(SidebarView.Home, onShowCowork)}
        onShowExternalSessions={() =>
          navigateToSessionList(SidebarView.ExternalSessions, onShowExternalSessions)
        }
        onShowScheduledTasks={() => navigateFromRail(onShowScheduledTasks)}
        onShowPlugins={() => navigateFromRail(onShowPlugins)}
        onShowMemory={() => navigateFromRail(onShowMemory)}
        onShowWorkboard={() => navigateFromRail(onShowWorkboard)}
        onShowSettings={() => navigateFromRail(onShowSettings)}
      />
      <aside
        ref={sessionListResize.panelRef}
        id={sessionListId}
        aria-label={i18nService.t(externalOnly ? 'sidebarExternalSessions' : 'sidebarHome')}
        hidden={!isSessionListVisible}
        style={{ width: sessionListResize.width }}
        className={`relative col-start-2 row-start-2 min-w-0 min-h-0 shrink-0 flex-col pr-1.5 border-r border-border bg-[var(--shell-sidebar-bg)] overflow-hidden ${isSessionListVisible ? 'flex' : 'hidden'}`}
      >
        <div
          role="separator"
          aria-label={i18nService.t('sidebarResizeSessions')}
          aria-orientation="vertical"
          aria-controls={sessionListId}
          aria-valuemin={sessionListResize.minWidth}
          aria-valuemax={sessionListResize.maxWidth}
          aria-valuenow={sessionListResize.width}
          aria-disabled={!canResizeSessionList || undefined}
          tabIndex={isSessionListVisible && canResizeSessionList ? 0 : -1}
          onPointerDown={sessionListResize.beginResize}
          onKeyDown={sessionListResize.handleKeyDown}
          className={`non-draggable absolute inset-y-0 right-0 z-20 w-1.5 ${
            canResizeSessionList
              ? 'cursor-col-resize touch-none hover:bg-primary/20 focus-visible:bg-primary/30 focus-visible:outline-none'
              : ''
          }`}
        />
        {sessionListStatus !== 'loading' && (
          <div className="shrink-0 px-1.5 pt-2 pb-1.5">
            <div className="flex flex-wrap items-center gap-1">
              {externalOnly ? (
                <h2 className="min-w-0 flex-auto truncate pl-3.5 pr-1.5 text-[13px] font-semibold leading-5 tracking-wide text-foreground/90">
                  {i18nService.t('sidebarExternalSessions')}
                </h2>
              ) : (
                <button
                  type="button"
                  onClick={() => navigateFromRail(onNewChat)}
                  title={i18nService.t('newChat')}
                  className="relative min-w-0 flex-auto inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-sm font-medium text-foreground hover:bg-surface transition-colors"
                >
                  <ComposeIcon className="h-4 w-4 shrink-0 text-primary" />
                  <span className="min-w-0 truncate">{i18nService.t('newChat')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  sessionNavigationRequestRef.current += 1;
                  onSearch();
                }}
                className="non-draggable ml-auto h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg text-secondary hover:text-foreground hover:bg-surface-raised transition-colors"
                aria-label={i18nService.t('searchDialogTitle')}
                title={i18nService.t('searchDialogTitle')}
              >
                <SearchIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        <div
          ref={sessionListScrollRef}
          onScroll={event => {
            if (isSessionListVisible) sessionListScroll.current[listScope] = event.currentTarget.scrollTop;
          }}
          className="flex-1 overflow-y-auto px-2.5 pb-4"
        >
          <CoworkSessionList
            groupRecentSessionsByDate
            externalOnly={externalOnly}
            sessions={visibleSessions}
            directory={visibleDirectory}
            workspaceDirectory={scopedDirectory}
            onVisibleSessionIdsChange={handleVisibleSessionIdsChange}
            isLoading={sessionListStatus === 'loading'}
            loadFailed={sessionListStatus === 'error'}
            currentSessionId={
              appBrowserRegistry.sessionPresentation(currentSessionId || '').anchorSessionId ||
              currentSessionId
            }
            isBatchMode={isBatchMode}
            selectedIds={visibleSelection}
            onSelectSession={handleSelectSession}
            onDeleteSession={handleDeleteSession}
            onRenameSession={handleRenameSession}
            onExportSession={openExport}
            onCopySession={sessionId => void handleCopySession(sessionId)}
            onToggleSelection={handleToggleSelection}
            onEnterBatchMode={handleEnterBatchMode}
          />
        </div>
        {isBatchMode ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 px-2 pb-3 pt-1">
            <label className="flex items-center gap-2 whitespace-nowrap cursor-pointer text-sm text-secondary">
              <input
                type="checkbox"
                checked={
                  visibleSessionIds.length > 0 && visibleSessionIds.every(id => selectedIds.has(id))
                }
                onChange={handleSelectAll}
                className="h-4 w-4 rounded border-gray-300 dark:border-gray-600 accent-primary cursor-pointer"
              />
              {i18nService.t('batchSelectAll')}
            </label>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-1 whitespace-nowrap">
              <button
                type="button"
                onClick={handleBatchDeleteClick}
                disabled={visibleSelection.size === 0}
                className={`inline-flex items-center gap-1 px-2 py-1.5 text-sm font-medium rounded-lg transition-colors ${
                  visibleSelection.size > 0
                    ? 'bg-red-500 hover:bg-red-600 text-white'
                    : 'bg-gray-200 dark:bg-gray-700 text-gray-400 dark:text-gray-500 cursor-not-allowed'
                }`}
              >
                <TrashIcon className="h-3.5 w-3.5" />
                {visibleSelection.size > 0 ? `${visibleSelection.size}` : ''}
              </button>
              <button
                type="button"
                onClick={handleExitBatchMode}
                className="px-2 py-1.5 text-sm font-medium rounded-lg text-secondary hover:bg-surface-raised transition-colors"
              >
                {i18nService.t('batchCancel')}
              </button>
            </div>
          </div>
        ) : null}
        {/* Batch Delete Confirmation Modal */}
        {showBatchDeleteConfirm && (
          <Modal
            onClose={() => setShowBatchDeleteConfirm(false)}
            className="w-full max-w-sm mx-4 bg-surface rounded-2xl shadow-xl overflow-hidden"
          >
            <div className="flex items-center gap-3 px-5 py-4">
              <div className="p-2 rounded-full bg-red-100 dark:bg-red-900/30">
                <ExclamationTriangleIcon className="h-5 w-5 text-red-600 dark:text-red-500" />
              </div>
              <h2 className="text-base font-semibold text-foreground">
                {i18nService.t('batchDeleteConfirmTitle')}
              </h2>
            </div>
            <div className="px-5 pb-4">
              <p className="text-sm text-secondary">
                {i18nService
                  .t('batchDeleteConfirmMessage')
                  .replace('{count}', String(visibleSelection.size))}
              </p>
            </div>
            <div className="flex items-center justify-end gap-3 px-5 py-4 border-t border-border">
              <button
                onClick={() => setShowBatchDeleteConfirm(false)}
                className="px-4 py-2 text-sm font-medium rounded-lg text-secondary hover:bg-surface-raised transition-colors"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                onClick={handleBatchDelete}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-red-500 hover:bg-red-600 text-white transition-colors"
              >
                {i18nService.t('batchDelete')} ({visibleSelection.size})
              </button>
            </div>
          </Modal>
        )}
      </aside>
      <ExportSessionModal {...exportModalProps} />
    </>
  );
};

export default Sidebar;
