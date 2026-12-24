import './CoworkDisplayPanel.css';

import { ArrowTopRightOnSquareIcon, ChevronDownIcon, LockClosedIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { type McpAppDiscovery, McpAppEvent } from '@shared/plugins/mcpApps';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import WindowHeader from '@/app/shell/window/WindowHeader';
import BrowserTabLimitDialog from '@/features/browser/BrowserTabLimitDialog';
import { getMcpAppPresentations } from '@/libs/openclaw-chat/components/mcp-app/presentations';
import { McpAppView } from '@/libs/openclaw-chat/components/mcp-app/view';
import { i18nService } from '@/services/i18n';
import FileTreeIcon from '@/shared/components/icons/FileTreeIcon';
import RightSidebarIcon from '@/shared/components/icons/RightSidebarIcon';
import WorkspaceFullscreenIcon from '@/shared/components/icons/WorkspaceFullscreenIcon';
import { OwnerDocumentContext } from '@/shared/dom/ownerDocument';

import FilePathBreadcrumbBar from '../preview/FilePathBreadcrumbBar';
import { FilePreviewToolbarContext } from '../shared/FilePreviewToolbarContext';
import { WorkspaceFileIconContext } from '../shared/WorkspaceFileIconContext';
import DisplayTabContextMenu, {
  type DisplayTabContextMenuItem,
} from './tabs/DisplayTabContextMenu';
import {
  consumeDisplayTabFocus,
  readDisplayTabFocus,
  requestDisplayTabFocus,
  subscribeDisplayTabFocus,
} from './tabs/displayTabFocus';
import {
  BROWSER_DISPLAY_TAB_PREFIX,
  FILE_DISPLAY_TAB_PREFIX,
  WORKSPACE_FILES_DISPLAY_TAB_ID,
} from './tabs/displayTabIds';
import DisplayTabListMenu from './tabs/DisplayTabListMenu';
import useDisplayTabLayout from './tabs/useDisplayTabLayout';
import { useWorkspacePortal } from './workspace/useWorkspacePortal';

export interface CoworkDisplayTab {
  id: string;
  label: string;
  icon: React.ReactNode;
  reference?: boolean;
  readOnly?: boolean;
  contextMenuItems?: DisplayTabContextMenuItem[];
  onClose?: () => void | boolean | Promise<void | boolean>;
  onWorkspaceCleanup?: CoworkDisplayTab['onClose'];
  onContextMenu?: (
    position: { x: number; y: number },
    closeActions: CoworkDisplayTabCloseActions,
  ) => void;
  onSelect: () => void;
}

export interface CoworkDisplayTabCloseActions {
  canCloseOthers: boolean;
  canCloseRight: boolean;
  close: () => Promise<void>;
  closeOthers: () => Promise<void>;
  closeRight: () => Promise<void>;
  restoreFocus: () => void;
}

interface CoworkDisplayPanelProps {
  activeTabId: string;
  browserSessionKey?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  /** Selected message content shares the persistent workspace with all other tabs. */
  referenceContent?: React.ReactNode;
  emptyState?: React.ReactNode;
  fileContextPath?: string;
  fileAppCatalog?: McpAppDiscovery;
  workspacePath?: string;
  isOpen: boolean;
  onClose: () => void;
  onWidthChange?: (width: number) => void;
  onSidePanelClose?: () => void;
  onSidePanelToggle?: () => void;
  sidePanel?: React.ReactNode;
  sidePanelVisible?: boolean;
  showEmptyState?: boolean;
  tabs: CoworkDisplayTab[];
  width?: number;
}

const DISPLAY_PANEL_DEFAULT_WIDTH = 520;
const DISPLAY_PANEL_MIN_WIDTH = 360;
const CHAT_PANEL_MIN_WIDTH = 360;
const SIDE_PANEL_MIN_WIDTH = 160;
const SIDE_PANEL_COLLAPSE_WIDTH = 80;
const PREVIEW_CONTENT_MIN_WIDTH = 180;

const getDisplayPanelMaxWidth = (element: HTMLElement | null): number => {
  const availableWidth = element?.parentElement?.clientWidth ?? window.innerWidth;
  return Math.max(DISPLAY_PANEL_MIN_WIDTH, availableWidth - CHAT_PANEL_MIN_WIDTH);
};

const CoworkDisplayPanel: React.FC<CoworkDisplayPanelProps> = ({
  activeTabId,
  browserSessionKey,
  actions,
  children,
  referenceContent,
  emptyState,
  fileContextPath,
  fileAppCatalog,
  workspacePath,
  isOpen,
  onClose,
  onWidthChange,
  onSidePanelClose,
  onSidePanelToggle,
  sidePanel,
  sidePanelVisible = Boolean(sidePanel),
  tabs,
  showEmptyState = tabs.length === 0,
  width: controlledWidth,
}) => {
  const slotRef = useRef<HTMLElement>(null);
  const portal = useWorkspacePortal(slotRef, isOpen);
  const ownerDocument = portal.target?.ownerDocument ?? document;
  const ownerWindow = (ownerDocument.defaultView ?? window) as Window & typeof globalThis;
  const visible = isOpen || portal.detached;
  const activeFilePath =
    fileContextPath ||
    (activeTabId.startsWith(FILE_DISPLAY_TAB_PREFIX)
      ? activeTabId.slice(FILE_DISPLAY_TAB_PREFIX.length)
      : undefined);
  const [uncontrolledWidth, setUncontrolledWidth] = useState(DISPLAY_PANEL_DEFAULT_WIDTH);
  const configuredWidth = controlledWidth ?? uncontrolledWidth;
  const [automaticWidth, setAutomaticWidth] = useState(() => window.innerWidth / 2);
  const width = configuredWidth === 0 ? automaticWidth : configuredWidth;
  const widthRef = useRef(width);
  widthRef.current = width;
  const onWidthChangeRef = useRef(onWidthChange);
  onWidthChangeRef.current = onWidthChange;
  const [isWorkspaceFullscreen, setIsWorkspaceFullscreen] = useState(false);
  const [fullscreenSessionKey, setFullscreenSessionKey] = useState(browserSessionKey);
  // Reset before committing geometry, while retaining the workspace and its guests.
  if (fullscreenSessionKey !== browserSessionKey || (!visible && isWorkspaceFullscreen)) {
    setFullscreenSessionKey(browserSessionKey);
    setIsWorkspaceFullscreen(false);
  }
  const [tabMenu, setTabMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const mainPromptRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const prompt = mainPromptRef.current;
    if (portal.detached && portal.blocked && prompt && !prompt.open) prompt.showModal();
  }, [portal.detached, portal.blocked]);
  const hasSidePanel = Boolean(sidePanel) && sidePanelVisible;
  const [hasOpenedSidePanel, setHasOpenedSidePanel] = useState(hasSidePanel);
  const [isSidePanelResizing, setIsSidePanelResizing] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const changeMode = (event: Event) => {
      const path = event.composedPath();
      const detail = (
        event as CustomEvent<{
          mode: string;
          respond: (accepted: boolean) => void;
          view?: McpAppView;
        }>
      ).detail;
      const view = detail?.view ?? path[0];
      if (!(view instanceof McpAppView)) return;
      const reference = getMcpAppPresentations().find(view);
      const belongs = detail?.view
        ? reference?.pinned &&
          reference.sidebar &&
          panel?.contains(reference.sidebar) &&
          path.includes(reference.sidebar)
        : panel?.contains(view as Node);
      if (
        !belongs ||
        !visible ||
        typeof detail?.respond !== 'function' ||
        (detail?.mode !== 'inline' && detail.mode !== 'fullscreen')
      )
        return;
      setIsWorkspaceFullscreen(detail.mode === 'fullscreen');
      detail.respond(true);
      event.stopPropagation();
    };
    // Retained cards relay their mode request from the sidebar target while
    // their actual browsing instance remains in its original native carrier.
    ownerDocument.addEventListener(McpAppEvent.DisplayMode, changeMode);
    return () => ownerDocument.removeEventListener(McpAppEvent.DisplayMode, changeMode);
  }, [visible, portal.target, ownerDocument]);
  const sidePanelRef = useRef<HTMLDivElement>(null);
  const sidePanelToggleRef = useRef<HTMLButtonElement>(null);
  const [fileToolbarTarget, setFileToolbarTarget] = useState<HTMLDivElement | null>(null);
  const [contentWidth, setContentWidth] = useState(width);
  const [requestedSidePanelWidth, setRequestedSidePanelWidth] = useState<number | null>(null);
  const sidePanelMaxWidth = Math.max(
    SIDE_PANEL_MIN_WIDTH,
    contentWidth - PREVIEW_CONTENT_MIN_WIDTH,
  );
  const sidePanelWidth = Math.min(
    Math.max(requestedSidePanelWidth ?? contentWidth * 0.42, SIDE_PANEL_MIN_WIDTH),
    sidePanelMaxWidth,
  );
  const sidePanelCloseRef = useRef(onSidePanelClose);
  sidePanelCloseRef.current = onSidePanelClose;
  const tabButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const tabListButtonRef = useRef<HTMLButtonElement>(null);
  const tabListMenuId = useId();
  const [tabListOpen, setTabListOpen] = useState(false);
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const { clusterRef, scrollerRef, actionsRef, tabWidth, hasOverflow, revealTab } =
    useDisplayTabLayout({
      hasActions: Boolean(actions),
      activeTabId,
      isOpen: visible,
      isWorkspaceFullscreen,
      tabCount: tabs.length,
      tabButtonRefs,
      width,
      ownerWindow,
    });

  useLayoutEffect(() => {
    if (!tabListOpen || (visible && hasOverflow && tabs.length)) return;
    setTabListOpen(false);
    if (visible) {
      tabButtonRefs.current.get(activeTabId)?.focus({ preventScroll: true });
    }
  }, [activeTabId, hasOverflow, visible, tabListOpen, tabs.length]);

  const clampWidth = useCallback(
    (nextWidth: number) => {
      return Math.min(
        Math.max(nextWidth, DISPLAY_PANEL_MIN_WIDTH),
        getDisplayPanelMaxWidth(portal.native ? slotRef.current : panelRef.current),
      );
    },
    [portal.native],
  );

  const setWidth = useCallback((value: number | ((current: number) => number)) => {
    const nextWidth = typeof value === 'function' ? value(widthRef.current) : value;
    if (Object.is(widthRef.current, nextWidth)) return;
    widthRef.current = nextWidth;
    setUncontrolledWidth(nextWidth);
    onWidthChangeRef.current?.(nextWidth);
  }, []);

  useEffect(() => {
    const resize = () => {
      if (portal.detached) return;
      if (configuredWidth === 0) {
        const availableWidth = (portal.native ? slotRef.current : panelRef.current)?.parentElement
          ?.clientWidth;
        if (availableWidth) setAutomaticWidth(clampWidth(availableWidth / 2));
      } else {
        setWidth(current => clampWidth(current));
      }
    };
    resize();
    const container = (portal.native ? slotRef.current : panelRef.current)?.parentElement;
    const observer =
      container && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (container) observer?.observe(container);
    window.addEventListener('resize', resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, [clampWidth, configuredWidth, setWidth, portal.native, portal.detached]);

  useEffect(() => {
    if (!hasSidePanel || portal.detached) return;
    setWidth(current => clampWidth(Math.max(current, 760)));
  }, [clampWidth, hasSidePanel, setWidth, portal.detached]);

  useEffect(() => {
    if (!visible) setTabMenu(null);
  }, [visible]);

  useEffect(() => {
    const panel = panelRef.current;
    const measure = () => setContentWidth(panel?.clientWidth || width);
    measure();
    const observer = ownerWindow.ResizeObserver ? new ownerWindow.ResizeObserver(measure) : null;
    if (panel) observer?.observe(panel);
    ownerWindow.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      ownerWindow.removeEventListener('resize', measure);
    };
  }, [width, isWorkspaceFullscreen, visible, ownerWindow]);

  useEffect(() => {
    if (!hasSidePanel || !visible) resizeCleanupRef.current?.();
  }, [hasSidePanel, visible]);

  useEffect(() => {
    if (hasSidePanel) setHasOpenedSidePanel(true);
  }, [hasSidePanel]);

  useLayoutEffect(() => {
    const panel = sidePanelRef.current;
    const isInteractive = hasSidePanel && visible;
    if (!isInteractive && panel?.contains(ownerDocument.activeElement)) {
      sidePanelToggleRef.current?.focus();
    }
    panel?.toggleAttribute('inert', !isInteractive);
  }, [hasSidePanel, hasOpenedSidePanel, visible, ownerDocument]);

  const handleTabKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, tabIndex: number) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || !tabs.length) return;
      event.preventDefault();
      const nextIndex =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? tabs.length - 1
            : event.key === 'ArrowLeft'
              ? (tabIndex - 1 + tabs.length) % tabs.length
              : (tabIndex + 1) % tabs.length;
      const nextTab = tabs[nextIndex];
      if (!nextTab) return;
      nextTab.onSelect();
      // Every tab now shares this document, including retained message cards.
      tabButtonRefs.current.get(nextTab.id)?.focus({ preventScroll: true });
      requestDisplayTabFocus(nextTab.id, portal.detached ? ownerDocument : undefined);
    },
    [tabs, portal.detached, ownerDocument],
  );

  useEffect(
    () => () => {
      resizeCleanupRef.current?.();
    },
    [],
  );

  const beginResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      resizeCleanupRef.current?.();
      const handle = event.currentTarget;
      const resizeDocument = handle.ownerDocument;
      const resizeWindow = resizeDocument.defaultView ?? window;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const initialWidth = widthRef.current;
      const previousCursor = resizeDocument.body.style.cursor;
      const previousUserSelect = resizeDocument.body.style.userSelect;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        setWidth(clampWidth(initialWidth + startX - moveEvent.clientX));
      };
      const cleanupResize = () => {
        if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
        resizeDocument.body.style.cursor = previousCursor;
        resizeDocument.body.style.userSelect = previousUserSelect;
        resizeWindow.removeEventListener('pointermove', handlePointerMove);
        resizeWindow.removeEventListener('pointerup', cleanupResize);
        resizeWindow.removeEventListener('pointercancel', cleanupResize);
        resizeWindow.removeEventListener('blur', cleanupResize);
        resizeCleanupRef.current = null;
      };

      resizeCleanupRef.current = cleanupResize;
      resizeDocument.body.style.cursor = 'col-resize';
      resizeDocument.body.style.userSelect = 'none';
      handle.setPointerCapture?.(pointerId);
      resizeWindow.addEventListener('pointermove', handlePointerMove);
      resizeWindow.addEventListener('pointerup', cleanupResize);
      resizeWindow.addEventListener('pointercancel', cleanupResize);
      resizeWindow.addEventListener('blur', cleanupResize);
    },
    [clampWidth, setWidth],
  );

  const beginSidePanelResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeCleanupRef.current?.();
    const right = sidePanelRef.current?.getBoundingClientRect().right;
    if (right === undefined) return;
    const pointerId = event.pointerId;
    const handle = event.currentTarget;
    const previousCursor = ownerDocument.body.style.cursor;
    const previousUserSelect = ownerDocument.body.style.userSelect;
    const cleanupResize = () => {
      setIsSidePanelResizing(false);
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      ownerDocument.body.style.cursor = previousCursor;
      ownerDocument.body.style.userSelect = previousUserSelect;
      ownerWindow.removeEventListener('pointermove', handlePointerMove);
      ownerWindow.removeEventListener('pointerup', finishResize);
      ownerWindow.removeEventListener('pointercancel', finishResize);
      ownerWindow.removeEventListener('blur', cleanupResize);
      resizeCleanupRef.current = null;
    };
    const finishResize = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId === pointerId) cleanupResize();
    };
    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const nextWidth = right - moveEvent.clientX;
      if (nextWidth <= SIDE_PANEL_COLLAPSE_WIDTH && sidePanelCloseRef.current) {
        cleanupResize();
        sidePanelCloseRef.current();
        return;
      }
      setRequestedSidePanelWidth(
        Math.min(Math.max(nextWidth, SIDE_PANEL_MIN_WIDTH), sidePanelMaxWidth),
      );
    };
    resizeCleanupRef.current = cleanupResize;
    setIsSidePanelResizing(true);
    ownerDocument.body.style.cursor = 'col-resize';
    ownerDocument.body.style.userSelect = 'none';
    handle.setPointerCapture?.(pointerId);
    ownerWindow.addEventListener('pointermove', handlePointerMove);
    ownerWindow.addEventListener('pointerup', finishResize);
    ownerWindow.addEventListener('pointercancel', finishResize);
    ownerWindow.addEventListener('blur', cleanupResize);
  };

  const closeTabs = useCallback(async (closingTabs: CoworkDisplayTab[]): Promise<boolean> => {
    for (const tab of closingTabs) {
      if ((await tab.onClose?.()) === false) return false;
    }
    return true;
  }, []);

  const focusTab = useCallback(
    (tabId: string | undefined) => {
      if (!tabId) return;
      requestDisplayTabFocus(tabId, portal.detached ? ownerDocument : undefined);
    },
    [portal.detached, ownerDocument],
  );

  useLayoutEffect(() => {
    let frame: number | undefined;
    const focus = () => {
      if (frame !== undefined) ownerWindow.cancelAnimationFrame(frame);
      frame = ownerWindow.requestAnimationFrame(() => {
        const request = readDisplayTabFocus();
        if (
          !request ||
          request.id !== activeTabId ||
          !visible ||
          (request.document && request.document !== ownerDocument)
        )
          return;
        const button = tabButtonRefs.current.get(request.id);
        if (!button?.isConnected) return;
        revealTab(request.id);
        button.focus({ preventScroll: true });
        consumeDisplayTabFocus(request.sequence);
      });
    };
    const stop = subscribeDisplayTabFocus(focus);
    focus();
    return () => {
      stop();
      if (frame !== undefined) ownerWindow.cancelAnimationFrame(frame);
    };
  }, [activeTabId, visible, ownerDocument, ownerWindow, portal.detached, revealTab]);

  const getCloseActions = useCallback(
    (tab: CoworkDisplayTab, tabIndex: number): CoworkDisplayTabCloseActions => {
      const otherTabs = tabs.filter(candidate => candidate.id !== tab.id && candidate.onClose);
      const rightTabs = tabs.slice(tabIndex + 1).filter(candidate => candidate.onClose);
      const adjacentTab = tabs[tabIndex + 1] ?? tabs[tabIndex - 1];
      return {
        canCloseOthers: otherTabs.length > 0,
        canCloseRight: rightTabs.length > 0,
        close: async () => {
          const closed = (await tab.onClose?.()) !== false;
          if (closed && tab.id === activeTabId) adjacentTab?.onSelect();
          focusTab(closed ? (tab.id === activeTabId ? adjacentTab?.id : activeTabId) : tab.id);
        },
        closeOthers: async () => {
          tab.onSelect();
          await closeTabs(otherTabs);
          focusTab(tab.id);
        },
        closeRight: async () => {
          await closeTabs(rightTabs);
          focusTab(tab.id);
        },
        restoreFocus: () => focusTab(tab.id),
      };
    },
    [activeTabId, closeTabs, focusTab, tabs],
  );

  const menuTabIndex = tabMenu ? tabs.findIndex(tab => tab.id === tabMenu.tabId) : -1;
  const menuTab = menuTabIndex >= 0 ? tabs[menuTabIndex] : undefined;
  const menuCloseActions = menuTab ? getCloseActions(menuTab, menuTabIndex) : undefined;
  const showFileToolbar = Boolean(
    activeFilePath || activeTabId === WORKSPACE_FILES_DISPLAY_TAB_ID || hasSidePanel,
  );
  const workspaceLabel =
    workspacePath?.match(/^[A-Za-z]:/)?.[0] ??
    workspacePath
      ?.split(/[\\/]+/)
      .filter(Boolean)
      .pop();

  const dismissTabMenu = (restoreFocus = true) => {
    const triggerTabId = tabMenu?.tabId;
    setTabMenu(null);
    if (restoreFocus) focusTab(triggerTabId);
  };

  const dismissTabList = (restoreFocus = true) => {
    setTabListOpen(false);
    if (restoreFocus) tabListButtonRef.current?.focus({ preventScroll: true });
  };

  const windowControl = portal.native ? (
    <button
      type="button"
      onClick={() => void portal.toggleDetached()}
      disabled={portal.transitioning || !portal.target}
      className="inline-flex h-6 w-6 shrink-0 self-center items-center justify-center rounded-md text-secondary hover:bg-surface-raised disabled:opacity-40"
      title={i18nService.t(
        portal.detached ? 'coworkDisplayWindowDock' : 'coworkDisplayWindowDetach',
      )}
      aria-label={i18nService.t(
        portal.detached ? 'coworkDisplayWindowDock' : 'coworkDisplayWindowDetach',
      )}
    >
      <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
    </button>
  ) : null;

  const content = (
    <aside
      id="cowork-display-panel"
      ref={panelRef}
      className={
        portal.native
          ? `flex relative h-full w-full min-w-0 flex-col ${portal.detached ? '' : 'border-l border-border'} bg-background`
          : 'flex cowork-display-panel absolute inset-y-0 right-0 z-50 max-w-[calc(100%-2rem)] flex-col border-l border-border bg-background shadow-xl'
      }
      style={
        {
          opacity: visible ? 1 : 0,
          pointerEvents: visible ? undefined : 'none',
          ...(portal.native
            ? {}
            : isWorkspaceFullscreen
              ? { width: '100%', maxWidth: 'none', position: 'absolute', inset: 0, zIndex: 50 }
              : {
                  width,
                  '--display-panel-width': `${width}px`,
                }),
        } as React.CSSProperties
      }
      aria-label={i18nService.t('coworkCanvasTitle')}
      aria-hidden={!visible}
      {...(!visible ? { inert: '' } : {})}
      data-workspace-fullscreen={isWorkspaceFullscreen}
    >
      <div
        className={`${isWorkspaceFullscreen || portal.native ? '!hidden' : ''} cowork-display-panel-resizer absolute inset-y-0 left-0 z-[90] hidden w-5 -translate-x-1/2 touch-none cursor-col-resize`}
        onPointerDown={beginResize}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          setWidth(current => clampWidth(current + (event.key === 'ArrowLeft' ? 24 : -24)));
        }}
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={i18nService.t('resizePanels')}
        aria-valuemin={DISPLAY_PANEL_MIN_WIDTH}
        aria-valuemax={getDisplayPanelMaxWidth(portal.native ? slotRef.current : panelRef.current)}
        aria-valuenow={Math.round(width)}
      />

      <div
        className={`cowork-workspace-header cowork-display-tabs-header relative z-20 flex shrink-0 items-stretch px-2 ${tabs.length ? 'bg-surface' : 'bg-background'}`}
      >
        <div
          ref={clusterRef}
          className="flex h-full min-w-0 flex-1 items-stretch"
          data-testid="display-tab-cluster"
        >
          <div
            ref={scrollerRef}
            className={`${tabs.length > 0 ? 'flex' : 'hidden'} cowork-display-tab-scroller h-full min-w-0 items-stretch`}
            style={{ width: tabs.length * tabWidth }}
            role={tabs.length > 0 ? 'tablist' : undefined}
            aria-label={tabs.length > 0 ? i18nService.t('coworkCanvasTitle') : undefined}
          >
            {tabs.map((tab, tabIndex) => {
              const isActive = tab.id === activeTabId;
              return (
                <div
                  key={tab.id}
                  className="group cowork-display-tab flex h-full min-w-0 shrink-0 items-center px-2"
                  style={{ width: tabWidth }}
                  data-active={isActive}
                  onContextMenu={
                    tab.onContextMenu
                      ? event => {
                          event.preventDefault();
                          setTabListOpen(false);
                          setTabMenu(null);
                          const rect = event.currentTarget.getBoundingClientRect();
                          const position =
                            event.clientX || event.clientY
                              ? { x: event.clientX, y: event.clientY }
                              : { x: rect.left, y: rect.bottom };
                          tab.onContextMenu?.(position, getCloseActions(tab, tabIndex));
                        }
                      : event => {
                          event.preventDefault();
                          setTabListOpen(false);
                          const rect = event.currentTarget.getBoundingClientRect();
                          setTabMenu({
                            tabId: tab.id,
                            x: event.clientX || event.clientY ? event.clientX : rect.left,
                            y: event.clientX || event.clientY ? event.clientY : rect.bottom,
                          });
                        }
                  }
                >
                  <button
                    ref={element => {
                      if (element) tabButtonRefs.current.set(tab.id, element);
                      else tabButtonRefs.current.delete(tab.id);
                    }}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-description={tab.readOnly ? i18nService.t('mcpAppsReadOnly') : undefined}
                    tabIndex={isActive ? 0 : -1}
                    onClick={tab.onSelect}
                    onKeyDown={event => handleTabKeyDown(event, tabIndex)}
                    className="cowork-display-tab-select flex h-full min-w-0 flex-1 items-center gap-1.5 text-xs font-medium"
                    title={tab.label}
                  >
                    <span className="h-4 w-4 shrink-0" aria-hidden="true">
                      {tab.icon}
                    </span>
                    <span className="min-w-0 truncate">{tab.label}</span>
                    {tab.reference && (
                      <span
                        className="shrink-0 text-muted"
                        title={tab.readOnly
                          ? `${i18nService.t('mcpAppsReadOnly')} · ${i18nService.t('mcpAppsReferenceHint')}`
                          : i18nService.t('mcpAppsReferenceHint')}
                        aria-label={i18nService.t('mcpAppsReferenceHint')}
                      >
                        {tab.readOnly
                          ? <LockClosedIcon aria-hidden="true" className="h-3.5 w-3.5" />
                          : <RightSidebarIcon className="h-3.5 w-3.5" />}
                      </span>
                    )}
                  </button>
                  {tab.onClose && (
                    <button
                      type="button"
                      onClick={event => {
                        event.stopPropagation();
                        if (tab.reference) void getCloseActions(tab, tabIndex).close();
                        else tab.onClose?.();
                      }}
                      className="cowork-display-tab-close ml-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted opacity-70 hover:bg-surface-overlay hover:text-foreground group-hover:opacity-100"
                      aria-label={`${i18nService.t(tab.reference ? 'mcpAppsUnpin' : 'close')}: ${tab.label}`}
                      title={i18nService.t(tab.reference ? 'mcpAppsUnpin' : 'close')}
                    >
                      <XMarkIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {tabs.length > 0 && actions && (
            <div ref={actionsRef} className="flex h-full shrink-0 items-center">
              {actions}
            </div>
          )}
          {tabs.length > 0 && hasOverflow && (
            <button
              ref={tabListButtonRef}
              type="button"
              className="cowork-display-tab-list-button inline-flex h-7 w-8 shrink-0 self-center items-center justify-center rounded-md text-secondary hover:bg-surface-raised hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
              aria-label={i18nService.t('coworkDisplayTabList')}
              title={i18nService.t('coworkDisplayTabList')}
              aria-haspopup="menu"
              aria-expanded={tabListOpen}
              aria-controls={tabListOpen ? tabListMenuId : undefined}
              onClick={() => {
                setTabMenu(null);
                setTabListOpen(open => !open);
              }}
            >
              <ChevronDownIcon className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        {windowControl}
        <button
          type="button"
          onClick={() => setIsWorkspaceFullscreen(fullscreen => !fullscreen)}
          className={`${portal.detached ? 'hidden' : 'inline-flex'} h-6 w-6 shrink-0 self-center items-center justify-center rounded-md text-secondary transition-colors hover:bg-surface-raised hover:text-foreground`}
          title={i18nService.t(
            isWorkspaceFullscreen
              ? 'coworkDisplayPanelExitFullscreen'
              : 'coworkDisplayPanelFullscreen',
          )}
          aria-label={i18nService.t(
            isWorkspaceFullscreen
              ? 'coworkDisplayPanelExitFullscreen'
              : 'coworkDisplayPanelFullscreen',
          )}
          aria-pressed={isWorkspaceFullscreen}
        >
          <WorkspaceFullscreenIcon className="h-3.5 w-3.5" expanded={isWorkspaceFullscreen} />
        </button>
        {!portal.detached && (
          <button
            type="button"
            onClick={() => {
              setIsWorkspaceFullscreen(false);
              onClose();
            }}
            className="inline-flex h-6 w-6 shrink-0 self-center items-center justify-center rounded-md text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
            title={i18nService.t('coworkDisplayPanelClose')}
            aria-label={i18nService.t('coworkDisplayPanelClose')}
          >
            <RightSidebarIcon className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {showFileToolbar && (
        <div
          className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-background px-2"
          role="toolbar"
          aria-label={i18nService.t('coworkWorkspaceFileInfo')}
        >
          {activeFilePath ? (
            <FilePathBreadcrumbBar
              key={activeFilePath}
              filePath={activeFilePath}
              workspacePath={workspacePath}
              isVisible={visible}
            />
          ) : workspaceLabel ? (
            <div
              className="inline-flex h-8 min-w-8 max-w-48 items-center justify-center rounded-full bg-surface-raised px-2 text-xs font-medium text-foreground"
              title={workspacePath}
              aria-label={workspacePath}
            >
              <span className="truncate">{workspaceLabel}</span>
            </div>
          ) : null}
          <div ref={setFileToolbarTarget} className="flex shrink-0 items-center" />
          {sidePanel && onSidePanelToggle && (
            <button
              ref={sidePanelToggleRef}
              type="button"
              onClick={onSidePanelToggle}
              className={`ml-auto inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors ${
                hasSidePanel
                  ? 'border-primary/25 bg-primary/10 text-primary hover:bg-primary/20'
                  : 'border-border bg-surface-raised text-secondary hover:border-primary/40 hover:text-primary'
              }`}
              title={i18nService.t(
                hasSidePanel ? 'coworkWorkspaceFilesHide' : 'coworkWorkspaceFilesShow',
              )}
              aria-label={i18nService.t(
                hasSidePanel ? 'coworkWorkspaceFilesHide' : 'coworkWorkspaceFilesShow',
              )}
              aria-expanded={hasSidePanel}
              aria-controls="cowork-workspace-files-panel"
            >
              <FileTreeIcon className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      <FilePreviewToolbarContext.Provider value={fileToolbarTarget}>
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="relative min-w-0 flex-1 overflow-hidden">
            {children}
            {referenceContent}
            {showEmptyState && emptyState && (
              <div className="absolute inset-0 z-10">{emptyState}</div>
            )}
          </div>
          {sidePanel && (
            <div
              id="cowork-workspace-files-panel"
              ref={sidePanelRef}
              className={`relative min-h-0 shrink-0 overflow-clip motion-reduce:transition-none ${hasSidePanel ? 'border-l border-border' : 'border-l-0'} ${isSidePanelResizing ? '' : 'transition-[width] duration-200 ease-out'}`}
              style={{ width: hasSidePanel ? sidePanelWidth : 0 }}
              aria-hidden={!hasSidePanel}
            >
              <div
                className={`absolute inset-y-0 left-0 z-30 w-3 touch-none cursor-col-resize transition-colors hover:bg-primary/10 focus-visible:bg-primary/10 focus-visible:outline-none ${hasSidePanel ? '' : 'pointer-events-none'}`}
                onPointerDown={beginSidePanelResize}
                onKeyDown={event => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  if (
                    onSidePanelClose &&
                    (event.key === 'Home' ||
                      (event.key === 'ArrowRight' && sidePanelWidth <= SIDE_PANEL_MIN_WIDTH))
                  ) {
                    onSidePanelClose();
                    return;
                  }
                  const nextWidth =
                    event.key === 'Home'
                      ? SIDE_PANEL_MIN_WIDTH
                      : event.key === 'End'
                        ? sidePanelMaxWidth
                        : sidePanelWidth + (event.key === 'ArrowLeft' ? 24 : -24);
                  setRequestedSidePanelWidth(
                    Math.min(Math.max(nextWidth, SIDE_PANEL_MIN_WIDTH), sidePanelMaxWidth),
                  );
                }}
                role="separator"
                tabIndex={hasSidePanel ? 0 : -1}
                aria-orientation="vertical"
                aria-label={i18nService.t('coworkWorkspaceFilesResize')}
                title={i18nService.t('coworkWorkspaceFilesResize')}
                aria-valuemin={onSidePanelClose ? 0 : SIDE_PANEL_MIN_WIDTH}
                aria-valuemax={sidePanelMaxWidth}
                aria-valuenow={Math.round(sidePanelWidth)}
              />
              {(hasSidePanel || hasOpenedSidePanel) && (
                <div
                  className={`h-full motion-reduce:transition-none ${isSidePanelResizing ? '' : 'transition-[transform,opacity] duration-200 ease-out'}`}
                  style={{
                    width: sidePanelWidth,
                    transform: hasSidePanel ? 'translateX(0)' : 'translateX(100%)',
                    opacity: hasSidePanel ? 1 : 0,
                  }}
                >
                  {sidePanel}
                </div>
              )}
            </div>
          )}
        </div>
      </FilePreviewToolbarContext.Provider>
      {visible && hasOverflow && tabListOpen && tabListButtonRef.current && (
        <DisplayTabListMenu
          id={tabListMenuId}
          activeTabId={activeTabId}
          anchor={tabListButtonRef.current}
          tabs={tabs}
          onDismiss={dismissTabList}
          onSelect={tab => {
            dismissTabList(false);
            tab.onSelect();
            ownerWindow.requestAnimationFrame(() => focusTab(activeTabIdRef.current));
          }}
        />
      )}
      {visible && tabMenu && menuTab && menuCloseActions && (
        <DisplayTabContextMenu
          x={tabMenu.x}
          y={tabMenu.y}
          items={menuTab.contextMenuItems}
          canClose={Boolean(menuTab.onClose)}
          canCloseOthers={menuCloseActions.canCloseOthers}
          canCloseRight={menuCloseActions.canCloseRight}
          onActionComplete={() => focusTab(menuTab.id)}
          onDismiss={dismissTabMenu}
          onClose={menuCloseActions.close}
          onCloseOthers={menuCloseActions.closeOthers}
          onCloseRight={menuCloseActions.closeRight}
        />
      )}
      <BrowserTabLimitDialog
        sessionKey={browserSessionKey}
        tabs={tabs.filter(tab => tab.id.startsWith(BROWSER_DISPLAY_TAB_PREFIX))}
      />
    </aside>
  );
  const fileIconContent = (
    <WorkspaceFileIconContext.Provider value={fileAppCatalog}>
      {content}
    </WorkspaceFileIconContext.Provider>
  );
  if (!portal.native) return fileIconContent;
  return (
    <>
      <aside
        ref={slotRef}
        aria-hidden={!isOpen || portal.detached}
        className="flex cowork-display-panel absolute inset-y-0 right-0 z-50 max-w-[calc(100%-2rem)]"
        {...(!isOpen || portal.detached ? { inert: '' } : {})}
        data-workspace-fullscreen={isWorkspaceFullscreen}
        style={
          {
            opacity: isOpen && !portal.detached ? 1 : 0,
            pointerEvents: isOpen && !portal.detached ? undefined : 'none',
            ...(isWorkspaceFullscreen
              ? {
                  width: '100%',
                  maxWidth: 'none',
                  position: 'absolute',
                  inset: 0,
                  zIndex: 50,
                  transition: 'none',
                  transform: 'none',
                }
              : {
                  width,
                  '--display-panel-width': `${width}px`,
                  transition: 'none',
                  transform: 'none',
                }),
          } as React.CSSProperties
        }
      >
        {!isWorkspaceFullscreen && (
          <div
            className="absolute inset-y-0 -left-2 w-2 touch-none cursor-col-resize"
            onPointerDown={beginResize}
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
              event.preventDefault();
              setWidth(current => clampWidth(current + (event.key === 'ArrowLeft' ? 24 : -24)));
            }}
            role="separator"
            tabIndex={isOpen && !portal.detached ? 0 : -1}
            aria-orientation="vertical"
            aria-label={i18nService.t('resizePanels')}
            aria-valuemin={DISPLAY_PANEL_MIN_WIDTH}
            aria-valuemax={getDisplayPanelMaxWidth(slotRef.current)}
            aria-valuenow={Math.round(width)}
          />
        )}
      </aside>
      {portal.target &&
        createPortal(
          <OwnerDocumentContext.Provider value={ownerDocument}>
            <div
              className={`flex h-full min-h-0 flex-col ${portal.detached ? 'bg-surface-raised p-1.5' : ''}`}
            >
              <div
                className={`flex min-h-0 flex-1 flex-col ${portal.detached ? 'overflow-hidden rounded-xl bg-background' : ''}`}
              >
                {portal.detached && <WindowHeader controls={portal.windowControls} />}
                <div
                  className="min-h-0 flex-1"
                  {...(portal.detached && portal.blocked ? { inert: '' } : {})}
                >
                  {fileIconContent}
                </div>
              </div>
            </div>
            {portal.detached && portal.blocked && (
              <dialog
                ref={mainPromptRef}
                data-testid="workspace-main-prompt"
                onCancel={event => event.preventDefault()}
                className="cowork-workspace-main-prompt fixed inset-0 m-0 flex h-full max-h-none w-full max-w-none flex-col border-0 bg-surface-raised p-1.5 text-center text-sm text-foreground"
                aria-label={i18nService.t('coworkDisplayWindowMainPrompt')}
              >
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-background">
                  <WindowHeader controls={portal.windowControls} />
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6">
                    <p>{i18nService.t('coworkDisplayWindowMainPrompt')}</p>
                    <button
                      className="rounded-lg bg-primary px-4 py-2 text-white"
                      onClick={portal.focusMain}
                    >
                      {i18nService.t('coworkDisplayWindowFocusMain')}
                    </button>
                  </div>
                </div>
              </dialog>
            )}
          </OwnerDocumentContext.Provider>,
          portal.target,
        )}
    </>
  );
};

export default CoworkDisplayPanel;
