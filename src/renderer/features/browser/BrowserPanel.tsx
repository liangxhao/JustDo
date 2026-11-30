import {
  ArrowLeftIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  ChatBubbleOvalLeftIcon,
  ChevronDownIcon,
  EllipsisVerticalIcon,
  GlobeAltIcon,
  MagnifyingGlassIcon,
  PencilIcon,
  PlusIcon,
  RectangleGroupIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import type { BrowserAgentInteractionState, BrowserGuestCommand, BrowserPanelFrame, BrowserPanelHttpAuthRequest, BrowserPanelHttpAuthResponse, BrowserPanelTab } from '@shared/browser/browser';
import {
  BROWSER_AGENT_PANEL_TARGET_ID,
  BROWSER_GUEST_COMMAND_CHANNEL,
  BROWSER_GUEST_CREDENTIALS_FILL_CHANNEL,
  BROWSER_GUEST_CREDENTIALS_OFFER_CHANNEL,
  BROWSER_GUEST_ZOOM_CHANNEL,
  BrowserMode,
  browserPartitionForProfile,
  isBrowserGuestCommand,
  isBrowserGuestZoomDirection,
  normalizeBrowserSearchEngine,
  resolveBrowserAddressInput,
  resolveBrowserGuestShortcut,
  resolveBrowserPanelShortcutAction,
  stepBrowserZoomFactor,
} from '@shared/browser/browser';
import type { BrowserAnnotationDraft, BrowserAnnotationPoint, BrowserAnnotationRegion, BrowserAnnotationStroke, BrowserInspectedElement } from '@shared/browser/browserAnnotation';
import { getBrowserLocalFilePath } from '@shared/browser/browserHistory';
import type { BrowserContinueResult } from '@shared/browser/browserIntervention';
import { RecordingStatus } from '@shared/browser/browserRecording';
import { RECORDING_NETWORK_LIMITS } from '@shared/browser/browserRecordingNetwork';
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { defaultConfig } from '@/app/config';
import {
  browserAnnotationDataBytes,
  buildBrowserAnnotationDraft,
  composeAnnotatedBrowserImage,
} from '@/features/browser/annotation/browserAnnotation';
import BrowserAnnotationComposer from '@/features/browser/annotation/BrowserAnnotationComposer';
import BrowserAnnotationToolMenu, {
  type BrowserAnnotationTool,
} from '@/features/browser/annotation/BrowserAnnotationToolMenu';
import BrowserElementInspectorCard from '@/features/browser/annotation/BrowserElementInspectorCard';
import { normalizeLiveInspectedElement } from '@/features/browser/annotation/liveBrowserInspection';
import BrowserHttpAuthModal from '@/features/browser/BrowserHttpAuthModal';
import BrowserOverflowMenu, {
  type BrowserOverflowAction,
} from '@/features/browser/BrowserOverflowMenu';
import {
  getRetainedBrowserPanelTabs,
  setRetainedBrowserPanelTabs,
} from '@/features/browser/browserPanelRetention';
import BrowserTabContextMenu, {
  type BrowserTabMenuAction,
} from '@/features/browser/BrowserTabContextMenu';
import BrowserClearDataModal from '@/features/browser/data/BrowserClearDataModal';
import BrowserDataImportModal from '@/features/browser/data/BrowserDataImportModal';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';
import Tooltip from '@/shared/components/ui/Tooltip';
import { isDomElement, useOwnerDocument, useOwnerWindow } from '@/shared/dom/ownerDocument';

import BrowserAddressBar from './BrowserAddressBar';
import { type BrowserLoadError, formatBrowserLoadError } from './browserLoadError';
import { BrowserLoadErrorPage } from './BrowserLoadErrorPage';
import { type BrowserPanelFocusBinding, retainBrowserPanelFocus } from './browserPanelFocus';
import { canPresentBrowserPage, shouldPresentBrowserPopup } from './browserPanelPresentation';
import { BrowserNoticeTone, BrowserPanelToast } from './BrowserPanelToast';
import { reportBrowserTabCapacity } from './browserTabCapacity';
import BrowserTabIcon from './BrowserTabIcon';
import {
  browserToolbarButtonClassName as modeButton,
  browserToolbarGroupClassName,
} from './browserToolbarStyles';
import { BrowserInterventionBar } from './intervention/BrowserInterventionBar';
import { BrowserRecordingControls } from './recording/BrowserRecordingControls';
import { isRecordableBrowserTab, useBrowserRecording } from './recording/useBrowserRecording';
import { getBrowserTabLimit, useBrowserTabLimit } from './useBrowserTabLimit';

type BrowserPanelMode = 'interact' | 'inspect' | 'pen' | 'rectangle';
type BrowserPanelNotice =
  | { message: string; tone: BrowserNoticeTone; annotationTargetId?: never }
  | { annotationTargetId: string; message?: never; tone: typeof BrowserNoticeTone.Success };
type Gesture =
  | { kind: 'pen'; pointerId: number; stroke: BrowserAnnotationStroke }
  | { kind: 'rectangle'; pointerId: number; start: BrowserAnnotationPoint };
type GuestEvent = Event & {
  args?: unknown[];
  channel?: string;
  errorCode?: number;
  errorDescription?: string;
  isMainFrame?: boolean;
  isInPlace?: boolean;
  result?: { requestId?: number; activeMatchOrdinal?: number; matches?: number };
  title?: string;
  url?: string;
  validatedURL?: string;
};
type GuestImage = {
  getSize: () => { width: number; height: number };
  toDataURL: () => string;
};
type LiveWebview = HTMLElement & {
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  capturePage: () => Promise<GuestImage>;
  getTitle: () => string;
  getURL: () => string;
  getWebContentsId?: () => number;
  findInPage?: (text: string, options?: { forward?: boolean; findNext?: boolean }) => number;
  stopFindInPage?: (action: 'clearSelection' | 'keepSelection' | 'activateSelection') => void;
  print?: (options?: Record<string, unknown>) => Promise<void>;
  getZoomFactor?: () => number;
  setZoomFactor?: (factor: number) => void;
  openDevTools?: () => void;
  goBack: () => void;
  goForward: () => void;
  loadURL: (url: string) => Promise<void>;
  reload: () => void;
  isAudioMuted?: () => boolean;
  setAudioMuted?: (muted: boolean) => void;
  send: (channel: string, ...args: unknown[]) => void | Promise<void>;
  sendInputEvent: (event: {
    type: 'mouseWheel';
    x: number;
    y: number;
    deltaX: number;
    deltaY: number;
    canScroll: boolean;
  }) => Promise<void>;
};
type StagedRecordingNavigation = {
  url: string;
  guest?: LiveWebview;
  timer?: ReturnType<typeof setTimeout>;
  expired?: boolean;
  preparing?: boolean;
};

const readGuestUrl = (guest: LiveWebview | undefined, fallback: string): string => {
  try { return guest?.getURL() || fallback; }
  catch { return fallback; }
};

const clearPageFind = (guest: LiveWebview | null): void => {
  try { guest?.stopFindInPage?.('clearSelection'); }
  catch { /* The guest may not be ready or may have detached. */ }
};

const BROWSER_PANEL_MIN_WIDTH = 320;
// Zero lets the display host size the panel to half its available width.
export const BROWSER_PANEL_DEFAULT_WIDTH = 0;
const BROWSER_NOTICE_DURATION_MS = 3_500;
// Bump this when guest creation preferences change. Besides documenting that those
// preferences are attach-time only, the suffix makes Fast Refresh replace guests
// that were created by an older implementation instead of reusing a broken one.
const BROWSER_WEBVIEW_CAPABILITY_VERSION = 'isolated-session-v4-pdf';
const getBrowserPanelMaxWidth = (availableWidth = window.innerWidth): number =>
  Math.max(BROWSER_PANEL_MIN_WIDTH, availableWidth - 32);

// Fragments select a position within the document and are absent from HTTP responses.
const matchesPdfResponseUrl = (responseUrl: string | undefined, documentUrl: string): boolean =>
  !!responseUrl && responseUrl.split('#', 1)[0] === documentUrl.split('#', 1)[0];

type BrowserLocalHtmlSource = {
  sourceFilePath: string;
  sourcePreviewUrl: string;
  sourceRootPath: string;
  sourcePreviewRootUrl: string;
};

type BrowserOpenTabOptions = Partial<BrowserLocalHtmlSource> & {
  insertAfterTargetId?: string;
  notifyOnCapacity?: boolean;
  targetId?: string;
  customTitle?: string;
  profile?: BrowserPanelTab['profile'];
  resourceSessionId?: string;
  preserveSelection?: boolean;
};

export const createBrowserPanelTab = (
  url = 'about:blank',
  source?: BrowserOpenTabOptions,
): BrowserPanelTab => {
  const targetId = source?.targetId ?? `embedded-${crypto.randomUUID()}`;
  return {
    id: targetId,
    targetId,
    title: '',
    url,
    ...(source?.profile ? { profile: source.profile } : {}),
    ...(source?.resourceSessionId ? { resourceSessionId: source.resourceSessionId } : {}),
    ...(source?.customTitle ? { customTitle: source.customTitle } : {}),
    ...(source?.sourceFilePath
      ? {
          sourceFilePath: source.sourceFilePath,
          sourcePreviewUrl: source.sourcePreviewUrl || url,
          sourceRootPath: source.sourceRootPath,
          sourcePreviewRootUrl: source.sourcePreviewRootUrl,
        }
      : {}),
  };
};

const getLocalPreviewFilePath = (tab: BrowserPanelTab): string | null => {
  try {
    const current = new URL(tab.url);
    if (current.protocol === 'file:') {
      return getBrowserLocalFilePath(tab.url);
    }
    if (!tab.sourceFilePath || !tab.sourcePreviewUrl) return null;
    const source = new URL(tab.sourcePreviewUrl);
    if (current.protocol !== source.protocol || current.origin !== source.origin) return null;
    if (current.pathname === source.pathname) return tab.sourceFilePath;
    if (!tab.sourceRootPath || !tab.sourcePreviewRootUrl) return null;
    const previewRoot = new URL(tab.sourcePreviewRootUrl);
    if (current.origin !== previewRoot.origin) return null;
    if (!current.pathname.startsWith(previewRoot.pathname)) return tab.sourceFilePath;
    if (current.pathname === previewRoot.pathname) return tab.sourceFilePath;
    const relativeSegments = current.pathname
      .slice(previewRoot.pathname.length)
      .split('/')
      .filter(Boolean)
      .map(decodeURIComponent);
    if (
      !relativeSegments.length ||
      relativeSegments.some(
        segment => segment === '.' || segment === '..' || /[\\/\0]/u.test(segment),
      )
    ) {
      return null;
    }
    const separator = tab.sourceRootPath.includes('\\') ? '\\' : '/';
    return `${tab.sourceRootPath.replace(/[\\/]+$/u, '')}${separator}${relativeSegments.join(separator)}`;
  } catch {
    return tab.url === tab.sourcePreviewUrl ? (tab.sourceFilePath ?? null) : null;
  }
};

const isAtSourcePreview = (tab: BrowserPanelTab): boolean => getLocalPreviewFilePath(tab) !== null;

export const getBrowserTabAddress = (tab: BrowserPanelTab | null | undefined): string => {
  if (!tab || tab.url === 'about:blank') return '';
  return getLocalPreviewFilePath(tab) ?? tab.url;
};

const getBrowserAddressDisplay = (address: string): string => {
  try {
    const url = new URL(address);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url.host.replace(/^www\./iu, '');
    }
  } catch {
    // Local paths and unfinished address drafts stay readable as entered.
  }
  return address;
};

const normalizeUrl = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === 'about:blank' || trimmed === 'about:srcdoc') return trimmed;
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?![0-9])/i.test(trimmed);
  try {
    const parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    return ['http:', 'https:', 'file:', 'data:', 'blob:'].includes(parsed.protocol)
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
};

const resolveAddressInput = (raw: string): string | null =>
  resolveBrowserAddressInput(
    raw,
    normalizeBrowserSearchEngine(configService.getConfig().browserSearchEngine),
  );

const isLocalFileAddress = (raw: string): boolean =>
  /^(?:file:|[a-z]:[\\/]|\\\\|\/)/iu.test(raw.trim());

export const getBrowserTabDisplayTitle = (tab: BrowserPanelTab): string => {
  if (tab.customTitle) return tab.customTitle;
  if (tab.url === 'about:blank') {
    return i18nService.t('browserPanelNewTab');
  }
  const title = tab.title === 'about:blank' ? '' : tab.title;
  return title || tab.url || i18nService.t('browserPanelNewTab');
};

const loadImage = (dataUrl: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Browser capture could not be decoded.'));
    image.src = dataUrl;
  });

export interface BrowserPanelHandle {
  promoteRecordingSession: (fromSessionId: string, toSessionId: string) => void;
  closeTab: (
    targetId: string,
    options?: { preserveSelection?: boolean; preserveFocus?: boolean; resourceSessionId?: string },
  ) => void;
  openTabContextMenu: (
    targetId: string,
    x: number,
    y: number,
    closeActions?: BrowserTabCloseActions,
  ) => void;
  openTab: (url?: string, options?: Omit<BrowserOpenTabOptions, 'insertAfterTargetId'>) => boolean;
}

export interface BrowserTabCloseActions {
  canCloseOthers: boolean;
  canCloseRight: boolean;
  close: () => void | Promise<void>;
  closeOthers: () => void | Promise<void>;
  closeRight: () => void | Promise<void>;
  restoreFocus?: () => void;
}

interface BrowserPanelProps {
  draftKey: string;
  isOpen: boolean;
  /** Retain the visible page during owner promotion without enabling interaction. */
  keepVisible?: boolean;
  width: number;
  activeTargetId: string | null;
  onClose: () => void;
  onWidthChange: (width: number) => void;
  onActiveTargetChange: (targetId: string | null) => void;
  onAddAnnotation: (annotation: BrowserAnnotationDraft) => boolean;
  onRequestBrowserSettings?: (page?: 'history' | 'downloads') => void;
  onStopTask?: () => Promise<boolean>;
  onCheckTaskStopped?: () => Promise<boolean>;
  onContinueTask?: (prompt: string) => Promise<BrowserContinueResult>;
  onTabsChange?: (tabs: BrowserPanelTab[]) => void;
  onRecordingRetentionChange?: (retained: boolean) => void;
  initialTabs?: readonly BrowserPanelTab[];
  retainedTargetIds?: readonly string[];
  agentInteractionStates?: readonly BrowserAgentInteractionState[];
  embedded?: boolean;
  pageToolsVisible?: boolean;
  navigationBarVisible?: boolean;
  renderStartPage?: (navigate: (url: string) => void) => React.ReactNode;
  capacityFeedbackEnabled?: boolean;
}

const BrowserPanel = forwardRef<BrowserPanelHandle, BrowserPanelProps>(function BrowserPanel(
  {
    draftKey,
    capacityFeedbackEnabled = true,
    isOpen,
    keepVisible = false,
    width,
    activeTargetId,
    onClose,
    onWidthChange,
    onActiveTargetChange,
    onAddAnnotation,
    onRequestBrowserSettings,
    onStopTask,
    onCheckTaskStopped,
    onContinueTask,
    onTabsChange,
    onRecordingRetentionChange,
    initialTabs,
    retainedTargetIds,
    agentInteractionStates = [],
    embedded = false,
    pageToolsVisible = true,
    navigationBarVisible = true,
    renderStartPage,
  },
  ref,
) {
  const isVisible = isOpen || keepVisible;
  const ownerDocument = useOwnerDocument();
  const ownerWindow = useOwnerWindow();
  const navigationBarVisibleRef = useRef(navigationBarVisible);
  navigationBarVisibleRef.current = navigationBarVisible;
  const [tabs, setTabs] = useState<BrowserPanelTab[]>(() => {
    if (initialTabs) {
      const tabs = [...initialTabs];
      setRetainedBrowserPanelTabs(draftKey, tabs);
      return tabs;
    }
    const retainedTabs = getRetainedBrowserPanelTabs(draftKey);
    if (retainedTabs) return retainedTabs;
    const tabs = embedded ? [] : [createBrowserPanelTab()];
    setRetainedBrowserPanelTabs(draftKey, tabs);
    return tabs;
  });
  const [urlDraft, setUrlDraft] = useState('');
  const [loadingTargets, setLoadingTargets] = useState<Set<string>>(() => new Set());
  const [agentBusyTargets, setAgentBusyTargets] = useState<Set<string>>(() => new Set());
  const [interventionBlocked, setInterventionBlocked] = useState(false);
  const [interventionDetailsHost, setInterventionDetailsHost] = useState<HTMLDivElement | null>(
    null,
  );
  const [browserMode, setBrowserMode] = useState(() => configService.getConfig().browserMode);
  const maximumTabs = useBrowserTabLimit();
  useEffect(() => {
    const changed = () => setBrowserMode(configService.getConfig().browserMode);
    window.addEventListener('config-updated', changed);
    return () => window.removeEventListener('config-updated', changed);
  }, []);
  useEffect(() => {
    if (browserMode !== BrowserMode.Embedded || !onStopTask || !onContinueTask)
      setInterventionBlocked(false);
  }, [browserMode, onStopTask, onContinueTask]);
  const pendingAgentInteractionAcksRef = useRef(
    new Map<
      string,
      { sessionId: string; targetId: string; profile?: string; operationId: string }
    >(),
  );
  const acknowledgedExternalInteractionsRef = useRef(new Set<string>());
  const [loadErrors, setLoadErrors] = useState<Map<string, BrowserLoadError>>(() => new Map());
  const loadErrorsRef = useRef(loadErrors);
  loadErrorsRef.current = loadErrors;
  const [notice, setNotice] = useState<BrowserPanelNotice | null>(null);
  const [mode, setMode] = useState<BrowserPanelMode>('interact');
  const [annotationTool, setAnnotationTool] = useState<BrowserAnnotationTool>('inspect');
  const [annotationToolMenuAnchor, setAnnotationToolMenuAnchor] = useState<{
    left: number;
    right: number;
    top: number;
    bottom: number;
  } | null>(null);
  const [strokes, setStrokes] = useState<BrowserAnnotationStroke[]>([]);
  const [regions, setRegions] = useState<BrowserAnnotationRegion[]>([]);
  const [inspected, setInspected] = useState<BrowserInspectedElement | null>(null);
  const [hovered, setHovered] = useState<BrowserInspectedElement | null>(null);
  const [draftRectangle, setDraftRectangle] = useState<BrowserAnnotationRegion | null>(null);
  const [navigationVersion, setNavigationVersion] = useState(0);
  const [readyTargets, setReadyTargets] = useState<Set<string>>(() => new Set());
  const [isCapturing, setIsCapturing] = useState(false);
  const [commentDraft, setCommentDraft] = useState('');
  const [isCommentComposerOpen, setIsCommentComposerOpen] = useState(false);
  const [tabMenu, setTabMenu] = useState<{
    targetId: string;
    x: number;
    y: number;
    closeActions?: BrowserTabCloseActions;
  } | null>(null);
  const [renamingTargetId, setRenamingTargetId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [overflowMenuAnchor, setOverflowMenuAnchor] = useState<{
    left: number;
    right: number;
    top: number;
    bottom: number;
  } | null>(null);
  const [zoomFactor, setZoomFactor] = useState(1);
  const [findVisible, setFindVisible] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findResult, setFindResult] = useState<{ active: number; matches: number } | null>(null);
  const [findDocumentVersion, setFindDocumentVersion] = useState(0);
  const findRequestRef = useRef<{ webview: LiveWebview; requestId: number } | null>(null);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isClearDataModalOpen, setIsClearDataModalOpen] = useState(false);
  const [httpAuthRequests, setHttpAuthRequests] = useState<BrowserPanelHttpAuthRequest[]>([]);
  const httpAuthRequestsRef = useRef(httpAuthRequests);
  httpAuthRequestsRef.current = httpAuthRequests;
  const [credentialOffer, setCredentialOffer] = useState<{
    targetId: string;
    webview: LiveWebview;
    id: string;
    navigationEpoch: number;
  } | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const addressSuggestionsRef = useRef<HTMLDivElement>(null);
  const addressDirtyRef = useRef(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const webviewsRef = useRef(new Map<string, LiveWebview>());
  const installedGuestsRef = useRef(new WeakSet<LiveWebview>());
  const guestElementRefs = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const currentDraftKeyRef = useRef(draftKey);
  currentDraftKeyRef.current = draftKey;
  const registeredDraftKeyRef = useRef(draftKey);
  const registeredResourceSessionsRef = useRef(new Map<string, string>());
  const readyGuestsRef = useRef(new WeakSet<LiveWebview>());
  const guestNavigationEpochsRef = useRef(new WeakMap<LiveWebview, number>());
  const initialUrlsRef = useRef(new Map(tabs.map(tab => [tab.targetId, tab.url])));
  const stagedRecordingNavigations = useRef(new Map<string, StagedRecordingNavigation>());
  const tabsRef = useRef(tabs);
  const onTabsChangeRef = useRef(onTabsChange);
  onTabsChangeRef.current = onTabsChange;
  const closedTabsRef = useRef<BrowserPanelTab[]>([]);
  const pendingInspectionsRef = useRef(
    new Map<string, (value: BrowserInspectedElement[]) => void>(),
  );
  const gestureRef = useRef<Gesture | null>(null);
  const activeTargetRef = useRef(activeTargetId);
  const onActiveTargetChangeRef = useRef(onActiveTargetChange);
  onActiveTargetChangeRef.current = onActiveTargetChange;
  const panelVisibleRef = useRef(isOpen);
  panelVisibleRef.current = isOpen;
  const showNotice = useCallback((next: BrowserPanelNotice) => {
    if (panelVisibleRef.current) setNotice(next);
  }, []);
  const showError = (message: string) => showNotice({ message, tone: BrowserNoticeTone.Error });
  const browserOperationRunningRef = useRef(false);
  const focusBindingRef = useRef<BrowserPanelFocusBinding | null>(null);
  const replacedTargetRef = useRef<string | null>(null);
  const inspectionSequenceRef = useRef(0);
  const contentEpochRef = useRef(0);
  const inspectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const addressSubmissionSequenceRef = useRef(0);
  const addressLoadsRef = useRef(new WeakMap<LiveWebview, symbol>());

  const activeTab = tabs.find(tab => tab.targetId === activeTargetId) ?? tabs[0] ?? null;
  activeTargetRef.current = activeTab?.targetId ?? null;
  const activeWebview = activeTab ? (webviewsRef.current.get(activeTab.targetId) ?? null) : null;
  const presentationState = useCallback(() => ({
    visible: panelVisibleRef.current,
    activeTargetId: activeTargetRef.current,
    agentControlling: browserOperationRunningRef.current,
  }), []);
  const canPresentPage = useCallback(
    (targetId: string | null | undefined) => canPresentBrowserPage(targetId, presentationState()),
    [presentationState],
  );
  const answerCredentialOffer = (confirmed: boolean): void => {
    setCredentialOffer(null);
    if (!credentialOffer) return;
    const { webview, targetId, id, navigationEpoch } = credentialOffer;
    if (
      !canPresentPage(targetId) || !webview.isConnected ||
      webviewsRef.current.get(targetId) !== webview ||
      (guestNavigationEpochsRef.current.get(webview) ?? 0) !== navigationEpoch
    ) return;
    try {
      void webview.send(BROWSER_GUEST_CREDENTIALS_FILL_CHANNEL, id, confirmed)?.catch(() => undefined);
    } catch {
      // The native guest can detach while the toolbar is being used.
    }
  };
  const focusDocumentRef = useRef(ownerDocument);
  focusDocumentRef.current = ownerDocument;
  const queuePageFocus = useCallback((targetId: string, focus: () => void) => {
    const anchor = ownerDocument.activeElement;
    ownerWindow.requestAnimationFrame(() => {
      if (
        focusDocumentRef.current !== ownerDocument || ownerWindow.closed ||
        !canPresentPage(targetId) ||
        (ownerDocument.activeElement !== anchor && ownerDocument.activeElement !== ownerDocument.body)
      ) return;
      focus();
    });
  }, [canPresentPage, ownerDocument, ownerWindow]);
  const browserViewRef = useRef({ draftKey, targetId: activeTargetRef.current, isOpen, ownerDocument });
  const previousView = browserViewRef.current;
  if (
    previousView.draftKey !== draftKey || previousView.targetId !== activeTargetRef.current ||
    previousView.isOpen !== isOpen || previousView.ownerDocument !== ownerDocument
  ) browserViewRef.current = { draftKey, targetId: activeTargetRef.current, isOpen, ownerDocument };
  const browserLifetimeRef = useRef<object | null>(null);
  useEffect(() => {
    const lifetime = {};
    browserLifetimeRef.current = lifetime;
    return () => { if (browserLifetimeRef.current === lifetime) browserLifetimeRef.current = null; };
  }, []);
  const registerGuestFocus = useCallback((targetId: string, guest: LiveWebview) => {
    focusBindingRef.current?.registerGuest(
      guest,
      () => canPresentPage(targetId) && !loadErrorsRef.current.has(targetId),
    );
  }, [canPresentPage]);
  useLayoutEffect(() => {
    const binding = retainBrowserPanelFocus(document, ownerDocument);
    focusBindingRef.current = binding;
    for (const [targetId, guest] of webviewsRef.current) registerGuestFocus(targetId, guest);
    return () => {
      binding.release();
      if (focusBindingRef.current === binding) focusBindingRef.current = null;
    };
  }, [ownerDocument, registerGuestFocus]);
  const canNavigate = (direction: 'back' | 'forward'): boolean => {
    if (!activeWebview?.isConnected || !readyGuestsRef.current.has(activeWebview)) return false;
    try {
      return direction === 'back' ? activeWebview.canGoBack() : activeWebview.canGoForward();
    } catch {
      // A retained target can outlive its Electron guest during session changes.
      return false;
    }
  };
  const recorder = useBrowserRecording({
    draftKey,
    isOpen,
    activeTab: activeTab ?? undefined,
    tabs,
    guests: webviewsRef,
    isInitialNavigationPending: targetId =>
      initialUrlsRef.current.get(targetId) === 'about:blank' &&
      readGuestUrl(webviewsRef.current.get(targetId), 'about:blank') === 'about:blank',
  });
  const recorderRef = useRef(recorder);
  recorderRef.current = recorder;
  const recordingRetentionCallback = useRef(onRecordingRetentionChange);
  recordingRetentionCallback.current = onRecordingRetentionChange;
  const retainsRecording = Boolean(recorder.session) || recorder.busy;
  useEffect(() => {
    recordingRetentionCallback.current?.(retainsRecording);
  }, [retainsRecording]);
  const isRecording = !!recorder.session && recorder.session.status !== RecordingStatus.Review;
  const detectedPdfUrl =
    activeTab && matchesPdfResponseUrl(activeTab.pdfUrl, activeTab.url) ? activeTab.url : null;
  const loading = activeTab ? loadingTargets.has(activeTab.targetId) : false;
  const loadError = activeTab && loadErrors.get(activeTab.targetId);
  const visibleHttpAuthRequest = httpAuthRequests.find(request => {
    try {
      return activeWebview?.getWebContentsId?.() === request.guestId;
    } catch {
      return false;
    }
  });

  const invalidateAnnotationGeometry = useCallback(() => {
    contentEpochRef.current += 1;
    inspectionSequenceRef.current += 1;
    if (inspectionTimerRef.current) clearTimeout(inspectionTimerRef.current);
    inspectionTimerRef.current = null;
    gestureRef.current = null;
    setStrokes([]);
    setRegions([]);
    setDraftRectangle(null);
    setInspected(null);
    setHovered(null);
    setIsCommentComposerOpen(false);
  }, []);

  const clearAnnotations = useCallback(() => {
    invalidateAnnotationGeometry();
    setCommentDraft('');
    setAnnotationToolMenuAnchor(null);
    setMode('interact');
  }, [invalidateAnnotationGeometry]);

  const clearModeAnnotations = useCallback(() => {
    inspectionSequenceRef.current += 1;
    if (inspectionTimerRef.current) clearTimeout(inspectionTimerRef.current);
    inspectionTimerRef.current = null;
    gestureRef.current = null;
    setDraftRectangle(null);
    setHovered(null);
    if (mode === 'inspect') setInspected(null);
    else if (mode === 'pen') setStrokes([]);
    else if (mode === 'rectangle') setRegions([]);
    setCommentDraft('');
    setIsCommentComposerOpen(false);
  }, [mode]);

  const toggleAnnotationMode = useCallback(
    (nextMode: Exclude<BrowserPanelMode, 'interact'>) => {
      if (isRecording) return;
      setAnnotationToolMenuAnchor(null);
      setHovered(null);
      gestureRef.current = null;
      setDraftRectangle(null);

      if (mode === nextMode) {
        clearModeAnnotations();
        setMode('interact');
        return;
      }

      if (nextMode === 'inspect') {
        setInspected(null);
        setCommentDraft('');
        setIsCommentComposerOpen(false);
      }
      setMode(nextMode);
    },
    [mode, isRecording, clearModeAnnotations],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || mode === 'interact' || !activeWebview) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (isCapturing || gestureRef.current || !readyGuestsRef.current.has(activeWebview)) return;
      const bounds = canvas.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
      if (!event.deltaX && !event.deltaY) return;
      // Annotations use viewport coordinates. Keep the comment draft, but discard
      // geometry and pending inspections before the underlying page moves.
      invalidateAnnotationGeometry();
      void activeWebview
        .sendInputEvent({
          type: 'mouseWheel',
          x: Math.round(event.clientX - bounds.left),
          y: Math.round(event.clientY - bounds.top),
          deltaX: -event.deltaX * unit,
          deltaY: -event.deltaY * unit,
          canScroll: true,
        })
        .catch(() => {
          // The guest may detach while the input event is in flight.
        });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [mode, activeWebview, isCapturing, activeTab?.url, invalidateAnnotationGeometry]);

  const commitTabs = useCallback((nextTabs: BrowserPanelTab[]) => {
    tabsRef.current = nextTabs;
    setRetainedBrowserPanelTabs(currentDraftKeyRef.current, nextTabs);
    setTabs(nextTabs);
    // Publish the tab list in the same batch as selection so the workspace
    // cannot reject a new target against an older list and select another tab.
    onTabsChangeRef.current?.(nextTabs);
  }, []);

  useEffect(() => {
    if (tabsRef.current !== tabs) return;
    setRetainedBrowserPanelTabs(draftKey, tabs);
    onTabsChangeRef.current?.(tabs);
  }, [draftKey, tabs]);

  useLayoutEffect(() => {
    setAgentBusyTargets(new Set());
    pendingAgentInteractionAcksRef.current.clear();
    return window.electron.browser.onAgentInteractionState(event => {
      if ((event.ownerSessionId ?? event.sessionId) !== draftKey) return;
      if (event.targetId === BROWSER_AGENT_PANEL_TARGET_ID) return;
      const tab = tabsRef.current.find(candidate => candidate.targetId === event.targetId);
      if (!tab || (tab.resourceSessionId ?? draftKey) !== event.sessionId) return;
      if (
        registeredResourceSessionsRef.current.get(event.targetId) !== event.sessionId ||
        !webviewsRef.current.get(event.targetId)?.isConnected ||
        (event.profile !== undefined && event.profile !== (tab.profile ?? 'embedded'))
      )
        return;
      if (event.operationId) {
        if (event.busy) {
          pendingAgentInteractionAcksRef.current.set(event.operationId, {
            sessionId: event.sessionId,
            targetId: event.targetId,
            ...(event.profile ? { profile: event.profile } : {}),
            operationId: event.operationId,
          });
        } else {
          pendingAgentInteractionAcksRef.current.delete(event.operationId);
        }
      }
      setAgentBusyTargets(current => {
        const next = new Set(current);
        if (event.busy) next.add(event.targetId);
        else next.delete(event.targetId);
        return next;
      });
    });
  }, [draftKey]);

  useEffect(() => {
    if (!initialTabs?.length || tabsRef.current.length) return;
    const tabs = [...initialTabs];
    for (const tab of tabs) initialUrlsRef.current.set(tab.targetId, tab.url);
    tabsRef.current = tabs;
    setTabs(tabs);
  }, [initialTabs]);

  const retainedTargetIdsKey = retainedTargetIds?.join('\0');
  const appliedRetainedTargetIdsKeyRef = useRef<string>();
  useEffect(() => {
    if (
      retainedTargetIdsKey === undefined ||
      appliedRetainedTargetIdsKeyRef.current === retainedTargetIdsKey
    ) {
      return;
    }
    // StrictMode can replay this effect after the parent opens the first tab.
    // Apply each retention snapshot once so stale empty IDs cannot remove it.
    appliedRetainedTargetIdsKeyRef.current = retainedTargetIdsKey;
    const retainedIds = new Set(retainedTargetIdsKey ? retainedTargetIdsKey.split('\0') : []);
    setTabs(current => {
      const retainedTabs = current.filter(tab => retainedIds.has(tab.targetId));
      tabsRef.current = retainedTabs;
      return retainedTabs;
    });
    setLoadingTargets(
      current => new Set([...current].filter(targetId => retainedIds.has(targetId))),
    );
    setReadyTargets(current => new Set([...current].filter(targetId => retainedIds.has(targetId))));
    setLoadErrors(
      current => new Map([...current].filter(([targetId]) => retainedIds.has(targetId))),
    );
    for (const targetId of initialUrlsRef.current.keys()) {
      if (!retainedIds.has(targetId)) initialUrlsRef.current.delete(targetId);
    }
    for (const targetId of guestElementRefs.current.keys()) {
      if (!retainedIds.has(targetId)) guestElementRefs.current.delete(targetId);
    }
  }, [retainedTargetIdsKey]);

  const activeTabTargetId = activeTab?.targetId ?? null;
  const activeResourceSessionId = activeTab?.resourceSessionId ?? draftKey;
  const panelInteractions = agentInteractionStates.filter(
    state =>
      (state.ownerSessionId ?? state.sessionId) === draftKey &&
      state.targetId === BROWSER_AGENT_PANEL_TARGET_ID,
  );
  const userInteractionLocked = Boolean(
    isOpen && activeTabTargetId && (mode !== 'interact' || isCommentComposerOpen || isCapturing),
  );
  const browserOperationRunning = Boolean(
    panelInteractions.some(state => state.busy && state.sessionId === activeResourceSessionId) ||
    (activeTabTargetId && agentBusyTargets.has(activeTabTargetId)),
  );
  browserOperationRunningRef.current = browserOperationRunning;
  const agentInteractionLocked = !userInteractionLocked && browserOperationRunning;
  useLayoutEffect(() => {
    // Revoke an already focused guest when covered by an error page or Agent control.
    focusBindingRef.current?.refresh();
  }, [ownerDocument, isOpen, activeTabTargetId, browserOperationRunning, loadErrors]);
  useLayoutEffect(() => {
    const externalOperationIds = new Set(
      panelInteractions.flatMap(state => (state.operationId ? [state.operationId] : [])),
    );
    for (const operationId of acknowledgedExternalInteractionsRef.current) {
      if (!externalOperationIds.has(operationId)) {
        acknowledgedExternalInteractionsRef.current.delete(operationId);
      }
    }
    for (const acknowledgement of panelInteractions) {
      if (
        !acknowledgement.busy ||
        !acknowledgement.operationId ||
        acknowledgedExternalInteractionsRef.current.has(acknowledgement.operationId) ||
        (userInteractionLocked && acknowledgement.sessionId === activeResourceSessionId)
      ) {
        continue;
      }
      window.electron.browser.acknowledgeAgentInteraction({
        sessionId: acknowledgement.sessionId,
        targetId: acknowledgement.targetId,
        ...(acknowledgement.profile ? { profile: acknowledgement.profile } : {}),
        operationId: acknowledgement.operationId,
      });
      acknowledgedExternalInteractionsRef.current.add(acknowledgement.operationId);
    }
    for (const [operationId, acknowledgement] of pendingAgentInteractionAcksRef.current) {
      const tab = tabsRef.current.find(
        candidate => candidate.targetId === acknowledgement.targetId,
      );
      if (
        !tab ||
        (tab.resourceSessionId ?? draftKey) !== acknowledgement.sessionId ||
        registeredResourceSessionsRef.current.get(acknowledgement.targetId) !==
          acknowledgement.sessionId ||
        !webviewsRef.current.get(acknowledgement.targetId)?.isConnected
      ) {
        pendingAgentInteractionAcksRef.current.delete(operationId);
        continue;
      }
      if (!agentBusyTargets.has(acknowledgement.targetId)) {
        continue;
      }
      if (userInteractionLocked && acknowledgement.targetId === activeTabTargetId) {
        continue;
      }
      window.electron.browser.acknowledgeAgentInteraction(acknowledgement);
      pendingAgentInteractionAcksRef.current.delete(operationId);
    }
  }, [
    activeTabTargetId,
    activeResourceSessionId,
    draftKey,
    agentBusyTargets,
    panelInteractions,
    userInteractionLocked,
  ]);
  useEffect(() => {
    if (!activeTabTargetId || !userInteractionLocked) return;
    const state = {
      sessionId: activeResourceSessionId,
      targetId: activeTabTargetId,
      busy: true,
    };
    window.electron.browser.setUserInteractionState(state);
    return () =>
      window.electron.browser.setUserInteractionState({
        ...state,
        busy: false,
      });
  }, [activeTabTargetId, activeResourceSessionId, userInteractionLocked]);
  useEffect(() => {
    if (!isOpen || !activeTabTargetId) return;
    window.electron.browser.setAgentActiveTab({
      sessionId: activeResourceSessionId,
      targetId: activeTabTargetId,
    });
  }, [isOpen, activeTabTargetId, activeResourceSessionId]);
  useEffect(() => {
    if (!isOpen || !activeTabTargetId) return;
    if (
      activeTargetId !== activeTabTargetId &&
      !(replacedTargetRef.current && activeTargetId === replacedTargetRef.current)
    ) {
      onActiveTargetChange(activeTabTargetId);
    }
  }, [isOpen, activeTabTargetId, activeTargetId, onActiveTargetChange]);

  useEffect(() => {
    // Parent callbacks can change during ordinary chat updates. Only a real
    // tab change should discard the address draft and its dirty state.
    const selectedTab = tabsRef.current.find(tab => tab.targetId === activeTabTargetId);
    addressDirtyRef.current = false;
    setNotice(current => {
      if (current?.tone === BrowserNoticeTone.Error) return null;
      if (current?.annotationTargetId && current.annotationTargetId !== activeTabTargetId)
        return null;
      return current;
    });
    setUrlDraft(getBrowserTabAddress(selectedTab));
  }, [activeTabTargetId]);

  useEffect(() => {
    if (!notice) return;
    const timer = ownerWindow.setTimeout(() => {
      setNotice(current => (current === notice ? null : current));
    }, BROWSER_NOTICE_DURATION_MS);
    return () => ownerWindow.clearTimeout(timer);
  }, [notice, ownerWindow]);

  useEffect(() => clearAnnotations(), [clearAnnotations, draftKey]);
  useEffect(() => setCredentialOffer(null), [activeTabTargetId, browserOperationRunning]);
  useEffect(() => {
    if (!isOpen) {
      setNotice(null);
      setOverflowMenuAnchor(null);
      setAnnotationToolMenuAnchor(null);
      setTabMenu(null);
      setIsImportModalOpen(false);
      setIsClearDataModalOpen(false);
      setIsCommentComposerOpen(false);
      setCredentialOffer(null);
    }
  }, [isOpen]);
  useEffect(
    () => () => {
      if (inspectionTimerRef.current) clearTimeout(inspectionTimerRef.current);
      inspectionSequenceRef.current += 1;
      contentEpochRef.current += 1;
      pendingInspectionsRef.current.forEach(resolve => resolve([]));
      pendingInspectionsRef.current.clear();
    },
    [],
  );

  const updateTab = useCallback(
    (targetId: string, values: Partial<BrowserPanelTab>) => {
      const nextTabs = tabsRef.current.map(tab =>
        tab.targetId === targetId ? { ...tab, ...values } : tab,
      );
      commitTabs(nextTabs);
    },
    [commitTabs],
  );

  const loadGuestAddress = useCallback(async (targetId: string, webview: LiveWebview, url: string, token = Symbol()) => {
    const requests = addressLoadsRef.current;
    requests.set(webview, token);
    setLoadingTargets(current => new Set(current).add(targetId));
    try {
      await webview.loadURL(url);
    } catch (loadError) {
      if (
        requests.get(webview) !== token ||
        webviewsRef.current.get(targetId) !== webview || !webview.isConnected
      ) return;
      setLoadingTargets(current => {
        const next = new Set(current);
        next.delete(targetId);
        return next;
      });
      const message = formatBrowserLoadError(loadError, url);
      // A superseded or stopped load can report ERR_ABORTED, and the native
      // did-fail-load event may already have supplied a more specific reason.
      if (message) setLoadErrors(current => current.has(targetId)
        ? current : new Map(current).set(targetId, message));
    } finally {
      if (requests.get(webview) === token) requests.delete(webview);
    }
  }, []);

  const cancelStagedNavigation = useCallback((targetId: string) => {
    const pending = stagedRecordingNavigations.current.get(targetId);
    if (!pending) return;
    clearTimeout(pending.timer);
    stagedRecordingNavigations.current.delete(targetId);
  }, []);

  const releaseStagedNavigation = useCallback((targetId: string) => {
    const pending = stagedRecordingNavigations.current.get(targetId);
    const guest = webviewsRef.current.get(targetId);
    if (!pending || !guest?.isConnected || !readyGuestsRef.current.has(guest)) return;
    if (pending.guest && pending.guest !== guest) {
      cancelStagedNavigation(targetId);
      return;
    }
    pending.guest = guest;
    const navigate = (ready: boolean) => {
      if (
        stagedRecordingNavigations.current.get(targetId) !== pending ||
        webviewsRef.current.get(targetId) !== guest || !guest.isConnected ||
        !tabsRef.current.some(tab => tab.targetId === targetId)
      ) return;
      cancelStagedNavigation(targetId);
      if (!ready && panelVisibleRef.current && activeTargetRef.current === targetId)
        recorderRef.current.markNetworkLateStart(targetId);
      void loadGuestAddress(targetId, guest, pending.url);
    };
    if (pending.expired || !panelVisibleRef.current || activeTargetRef.current !== targetId) {
      navigate(false);
      return;
    }
    if (pending.preparing) return;
    pending.preparing = true;
    void recorderRef.current.waitForNetworkReady(targetId, undefined, true).then(navigate);
  }, [cancelStagedNavigation, loadGuestAddress]);

  useEffect(() => {
    const navigations = stagedRecordingNavigations.current;
    return () => {
      for (const pending of navigations.values()) clearTimeout(pending.timer);
      navigations.clear();
    };
  }, []);
  useLayoutEffect(() => {
    for (const targetId of stagedRecordingNavigations.current.keys()) {
      releaseStagedNavigation(targetId);
    }
  }, [activeTabTargetId, isOpen, releaseStagedNavigation]);

  const openTab = useCallback(
    (rawUrl = 'about:blank', options?: BrowserOpenTabOptions) => {
      if (options?.targetId) {
        const existing = tabsRef.current.find(tab => tab.targetId === options.targetId);
        if (existing) return existing.resourceSessionId === options.resourceSessionId;
      }
      const url = normalizeUrl(rawUrl);
      if (!url) return false;
      if (tabsRef.current.length >= getBrowserTabLimit()) {
        if (capacityFeedbackEnabled && options?.notifyOnCapacity !== false) {
          reportBrowserTabCapacity(draftKey);
        }
        return false;
      }
      const tab = createBrowserPanelTab(url, options);
      const stageNavigation = !options?.preserveSelection && panelVisibleRef.current &&
        tab.url !== 'about:blank' && recorderRef.current.shouldPrepareNavigation(tab);
      initialUrlsRef.current.set(tab.targetId, stageNavigation ? 'about:blank' : tab.url);
      if (stageNavigation) {
        const pending: StagedRecordingNavigation = { url };
        stagedRecordingNavigations.current.set(tab.targetId, pending);
        pending.timer = setTimeout(() => {
          pending.expired = true;
          releaseStagedNavigation(tab.targetId);
        }, RECORDING_NETWORK_LIMITS.prepareMs);
      }
      const insertionIndex = options?.insertAfterTargetId
        ? tabsRef.current.findIndex(
            candidate => candidate.targetId === options.insertAfterTargetId,
          ) + 1
        : tabsRef.current.length;
      const nextTabs = [...tabsRef.current];
      nextTabs.splice(insertionIndex > 0 ? insertionIndex : nextTabs.length, 0, tab);
      commitTabs(nextTabs);
      if (options?.preserveSelection) return true;
      activeTargetRef.current = tab.targetId;
      onActiveTargetChange(tab.targetId);
      setUrlDraft(getBrowserTabAddress(tab));
      clearAnnotations();
      if (tab.url === 'about:blank') {
        queuePageFocus(tab.targetId, () => {
          addressInputRef.current?.focus();
          addressInputRef.current?.select();
        });
      }
      return true;
    },
    [capacityFeedbackEnabled, clearAnnotations, commitTabs, draftKey, onActiveTargetChange, queuePageFocus, releaseStagedNavigation],
  );

  useEffect(
    () =>
      window.electron.browser.onPanelOpenTab(event => {
        const openerTargetId =
          event.openerGuestId === undefined
            ? undefined
            : [...webviewsRef.current.entries()].find(
                ([, webview]) => {
                  try { return webview.getWebContentsId?.() === event.openerGuestId; }
                  catch { return false; }
                },
              )?.[0];
        if (event.openerGuestId !== undefined && !openerTargetId) {
          return;
        }
        if (event.openerGuestId === undefined && !panelVisibleRef.current) return;
        const openerTab = openerTargetId
          ? tabsRef.current.find(tab => tab.targetId === openerTargetId)
          : undefined;
        const present = shouldPresentBrowserPopup(
          openerTargetId, event.presentation, presentationState(),
        );
        if (event.errorCode === 'post-navigation-blocked') {
          if (present) {
            showNotice({
              message: i18nService.t('browserPanelPostNavigationBlocked'),
              tone: BrowserNoticeTone.Warning,
            });
          }
          return;
        }
        guestHandlersRef.current.openTab(event.url, {
          profile: openerTab?.profile,
          resourceSessionId: openerTab?.resourceSessionId,
          preserveSelection: !present,
          notifyOnCapacity: present,
        });
      }),
    [presentationState, showNotice],
  );

  useEffect(
    () =>
      window.electron.browser.onPanelFaviconUpdated(event => {
        const targetId = [...webviewsRef.current.entries()].find(([, webview]) => {
          try {
            return webview.getWebContentsId?.() === event.guestId && webview.getURL() === event.url;
          } catch {
            return false;
          }
        })?.[0];
        if (targetId) guestHandlersRef.current.updateTab(targetId, { faviconUrl: event.faviconUrl });
      }),
    [],
  );

  const respondToHttpAuth = useCallback((response: BrowserPanelHttpAuthResponse) => {
    window.electron.browser.respondToPanelHttpAuth(response);
    setHttpAuthRequests(current => current.filter(item => item.id !== response.id));
  }, []);

  useEffect(() => {
    const removeRequest = window.electron.browser.onPanelHttpAuthRequest(request => {
      const ownsGuest = [...webviewsRef.current.values()].some(webview => {
        try {
          return webview.getWebContentsId?.() === request.guestId;
        } catch {
          return false;
        }
      });
      if (!ownsGuest) return;
      setHttpAuthRequests(current =>
        current.some(item => item.id === request.id) ? current : [...current, request],
      );
    });
    const removeDismissed = window.electron.browser.onPanelHttpAuthDismissed(event => {
      setHttpAuthRequests(current => current.filter(item => item.id !== event.id));
    });
    return () => {
      removeRequest();
      removeDismissed();
      for (const { id, guestId } of httpAuthRequestsRef.current) {
        window.electron.browser.respondToPanelHttpAuth({ id, guestId });
      }
    };
  }, []);

  useEffect(
    () =>
      window.electron.browser.onPanelPdfDetected(event => {
        const targetId = [...webviewsRef.current.entries()].find(([, webview]) => {
          try {
            return webview.getWebContentsId?.() === event.guestId;
          } catch {
            return false;
          }
        })?.[0];
        if (!targetId) return;
        guestHandlersRef.current.updateTab(targetId, { pdfUrl: event.url });
      }),
    [],
  );

  const closeTab = useCallback(
    (
      targetId: string,
      options?: {
        preserveSelection?: boolean;
        preserveFocus?: boolean;
        resourceSessionId?: string;
      },
    ) => {
      const closingGuest = webviewsRef.current.get(targetId);
      const closingIdentity = tabsRef.current.find(tab => tab.targetId === targetId);
      if (!closingIdentity || (options?.resourceSessionId &&
        closingIdentity.resourceSessionId !== options.resourceSessionId)) return;
      const performClose = () => {
        const currentTabs = tabsRef.current;
        const closingIndex = currentTabs.findIndex(tab => tab.targetId === targetId);
        if (
          webviewsRef.current.get(targetId) !== closingGuest ||
          currentTabs[closingIndex]?.resourceSessionId !== closingIdentity?.resourceSessionId ||
          currentTabs[closingIndex]?.profile !== closingIdentity?.profile
        ) return;
        if (
          options?.resourceSessionId &&
          currentTabs[closingIndex]?.resourceSessionId !== options.resourceSessionId
        )
          return;
        if (closingIndex < 0) return;
        const closingTab = currentTabs[closingIndex]!;
        const closingWebview = webviewsRef.current.get(targetId);
        const closingUrl = readGuestUrl(closingWebview, closingTab.url);
        if (closingUrl && closingUrl !== 'about:blank') {
          closedTabsRef.current = [
            ...closedTabsRef.current.slice(-9),
            { ...closingTab, url: closingUrl },
          ];
        }
        initialUrlsRef.current.delete(targetId);
        guestElementRefs.current.delete(targetId);
        const nextTabs = currentTabs.filter(tab => tab.targetId !== targetId);
        commitTabs(nextTabs);
        setReadyTargets(current => {
          const next = new Set(current);
          next.delete(targetId);
          return next;
        });
        setLoadingTargets(current => {
          const next = new Set(current);
          next.delete(targetId);
          return next;
        });
        setLoadErrors(current => {
          const next = new Map(current);
          next.delete(targetId);
          return next;
        });
        if (activeTargetRef.current !== targetId) return;
        replacedTargetRef.current = options?.preserveSelection ? targetId : null;
        clearAnnotations();
        const nextTab = nextTabs[Math.min(closingIndex, nextTabs.length - 1)] ?? null;
        activeTargetRef.current = nextTab?.targetId ?? null;
        if (!options?.preserveSelection && panelVisibleRef.current)
          onActiveTargetChangeRef.current(nextTab?.targetId ?? null);
        setUrlDraft(getBrowserTabAddress(nextTab));
        if (
          nextTab &&
          !options?.preserveSelection &&
          !options?.preserveFocus &&
          panelVisibleRef.current
        ) {
          queuePageFocus(nextTab.targetId, () => webviewsRef.current.get(nextTab.targetId)?.focus());
        }
      };
      cancelStagedNavigation(targetId);
      if (recorderRef.current.session?.status === RecordingStatus.Recording) {
        recorderRef.current.closeNetworkTarget(targetId);
        void recorderRef.current.drain().then(performClose);
      } else performClose();
    },
    [cancelStagedNavigation, clearAnnotations, commitTabs, queuePageFocus],
  );

  const openTabContextMenu = useCallback(
    (targetId: string, x: number, y: number, closeActions?: BrowserTabCloseActions) => {
      if (!tabsRef.current.some(tab => tab.targetId === targetId)) return;
      setTabMenu({ targetId, x, y, closeActions });
    },
    [],
  );

  useImperativeHandle(
    ref,
    () => ({
      closeTab,
      openTabContextMenu,
      openTab,
      promoteRecordingSession: (fromSessionId, toSessionId) =>
        recorderRef.current.promoteSession(fromSessionId, toSessionId),
    }),
    [closeTab, openTab, openTabContextMenu],
  );

  const runBrowserCommand = useCallback(
    (command: BrowserGuestCommand, sourceTargetId = activeTargetRef.current) => {
      // A document preview has no browser tab strip or address bar to recover a closed page.
      if (!navigationBarVisibleRef.current && !['reload', 'back', 'forward'].includes(command))
        return;
      if (command === 'focus-address') {
        addressInputRef.current?.focus();
        addressInputRef.current?.select();
        return;
      }
      if (command === 'new-tab') {
        const sourceTab = tabsRef.current.find(tab => tab.targetId === sourceTargetId);
        openTab('about:blank', {
          profile: sourceTab?.profile,
          resourceSessionId: sourceTab?.resourceSessionId,
        });
        return;
      }
      if (command === 'reopen-tab') {
        const closedTab = closedTabsRef.current[closedTabsRef.current.length - 1];
        if (closedTab) {
          const reopened = openTab(closedTab.url, {
            profile: closedTab.profile,
            resourceSessionId: closedTab.resourceSessionId,
            sourceFilePath: closedTab.sourceFilePath,
            sourcePreviewUrl: closedTab.sourcePreviewUrl,
            sourceRootPath: closedTab.sourceRootPath,
            sourcePreviewRootUrl: closedTab.sourcePreviewRootUrl,
          });
          if (reopened) closedTabsRef.current.pop();
        }
        return;
      }
      if (command === 'close-tab') {
        if (sourceTargetId) closeTab(sourceTargetId);
        return;
      }
      if (command === 'next-tab' || command === 'previous-tab') {
        const currentTabs = tabsRef.current;
        if (currentTabs.length < 2) return;
        const currentIndex = Math.max(
          0,
          currentTabs.findIndex(tab => tab.targetId === activeTargetRef.current),
        );
        const direction = command === 'next-tab' ? 1 : -1;
        const nextTab =
          currentTabs[(currentIndex + direction + currentTabs.length) % currentTabs.length]!;
        activeTargetRef.current = nextTab.targetId;
        onActiveTargetChange(nextTab.targetId);
        setUrlDraft(getBrowserTabAddress(nextTab));
        clearAnnotations();
        queuePageFocus(nextTab.targetId, () => webviewsRef.current.get(nextTab.targetId)?.focus());
        return;
      }
      const webview = sourceTargetId ? webviewsRef.current.get(sourceTargetId) : null;
      if (!webview?.isConnected || !readyGuestsRef.current.has(webview)) return;
      const navigate = () => {
        try {
          if (command === 'reload') webview.reload();
          else if (command === 'back' && webview.canGoBack()) webview.goBack();
          else if (command === 'forward' && webview.canGoForward()) webview.goForward();
        } catch {
          // The guest can detach between the toolbar render and the command.
        }
      };
      const tab = tabsRef.current.find(item => item.targetId === sourceTargetId);
      if (
        !sourceTargetId || !tab || sourceTargetId !== activeTargetRef.current ||
        !recorderRef.current.shouldPrepareNavigation(tab)
      ) {
        navigate();
        return;
      }
      if (stagedRecordingNavigations.current.has(sourceTargetId)) return;
      const navigationEpoch = guestNavigationEpochsRef.current.get(webview) ?? 0;
      const addressSequence = addressSubmissionSequenceRef.current;
      void recorderRef.current.waitForNetworkReady(sourceTargetId, RECORDING_NETWORK_LIMITS.prepareMs).then(ready => {
        if (
          webviewsRef.current.get(sourceTargetId) !== webview || !webview.isConnected ||
          (guestNavigationEpochsRef.current.get(webview) ?? 0) !== navigationEpoch ||
          addressSubmissionSequenceRef.current !== addressSequence
        ) return;
        if (!ready && panelVisibleRef.current && activeTargetRef.current === sourceTargetId)
          recorderRef.current.markNetworkLateStart(sourceTargetId);
        navigate();
      });
    },
    [clearAnnotations, closeTab, onActiveTargetChange, openTab, queuePageFocus],
  );

  const handleNavigation = useCallback(
    (
      targetId: string,
      webview: LiveWebview,
      url?: string,
      title?: string,
      authoritative = false,
    ) => {
      const nextUrl = url || readGuestUrl(webview, 'about:blank');
      const retainedTab = tabsRef.current.find(tab => tab.targetId === targetId);
      // A newly attached Electron webview can briefly report its bootstrap
      // about:blank document before loading the retained URL. Treat that event
      // as transient so hiding/reopening the panel cannot erase the real page.
      if (
        nextUrl === 'about:blank' && retainedTab?.url !== 'about:blank' &&
        (!authoritative || !readyGuestsRef.current.has(webview) ||
          stagedRecordingNavigations.current.has(targetId))
      ) return;
      let nextTitle = title ?? retainedTab?.title ?? '';
      if (title === undefined) {
        try { nextTitle = webview.getTitle() || ''; }
        catch { /* Retain the last title while the native guest detaches. */ }
      }
      updateTab(targetId, {
        url: nextUrl,
        title: nextTitle,
        pdfUrl: matchesPdfResponseUrl(retainedTab?.pdfUrl, nextUrl)
          ? retainedTab?.pdfUrl
          : undefined,
      });
      if (activeTargetRef.current === targetId) {
        if (authoritative) {
          setCredentialOffer(null);
          addressDirtyRef.current = false;
          findRequestRef.current = null;
          setFindResult(null);
        }
        if (authoritative || !addressDirtyRef.current) {
          const nextTab = retainedTab ? { ...retainedTab, url: nextUrl } : undefined;
          setUrlDraft(getBrowserTabAddress(nextTab));
        }
        clearAnnotations();
        setNavigationVersion(value => value + 1);
      }
      if (authoritative) {
        addressLoadsRef.current.delete(webview);
        setLoadErrors(current => {
          const next = new Map(current);
          next.delete(targetId);
          return next;
        });
      }
    },
    [clearAnnotations, updateTab],
  );

  const guestHandlersRef = useRef({
    closeTab, handleNavigation, invalidateAnnotationGeometry, openTab, runBrowserCommand, updateTab,
  });
  guestHandlersRef.current = {
    closeTab, handleNavigation, invalidateAnnotationGeometry, openTab, runBrowserCommand, updateTab,
  };
  const installGuest = useCallback(
    (targetId: string, webview: LiveWebview | null) => {
      if (!webview) {
        const staged = stagedRecordingNavigations.current.get(targetId);
        if (staged?.guest) cancelStagedNavigation(targetId);
        const previousGuest = webviewsRef.current.get(targetId);
        if (previousGuest) focusBindingRef.current?.unregisterGuest(previousGuest);
        if (previousGuest) readyGuestsRef.current.delete(previousGuest);
        webviewsRef.current.delete(targetId);
        setReadyTargets(current => {
          if (!current.has(targetId)) return current;
          const next = new Set(current);
          next.delete(targetId);
          return next;
        });
        const registeredResource = registeredResourceSessionsRef.current.get(targetId);
        for (const sessionId of new Set(
          registeredResource
            ? [registeredResource]
            : [registeredDraftKeyRef.current, currentDraftKeyRef.current],
        )) {
          window.electron.browser.unregisterAgentTab({ sessionId, targetId });
        }
        registeredResourceSessionsRef.current.delete(targetId);
        return;
      }
      webviewsRef.current.set(targetId, webview);
      registerGuestFocus(targetId, webview);
      const isCurrentGuest = () =>
        webview.isConnected && webviewsRef.current.get(targetId) === webview &&
        tabsRef.current.some(tab => tab.targetId === targetId);
      const onGuest = (name: string, handle: (event: Event) => void) =>
        webview.addEventListener(name, event => { if (isCurrentGuest()) handle(event); });
      const registerAgentTab = () => {
        if (!isCurrentGuest()) return;
        try {
          const webContentsId = webview.getWebContentsId?.();
          if (Number.isInteger(webContentsId)) {
            const sessionId =
              tabsRef.current.find(tab => tab.targetId === targetId)?.resourceSessionId ??
              registeredDraftKeyRef.current;
            const firstRegistration = registeredResourceSessionsRef.current.get(targetId) !== sessionId;
            registeredResourceSessionsRef.current.set(targetId, sessionId);
            window.electron.browser.registerAgentTab({
              sessionId,
              targetId,
              webContentsId: webContentsId!,
              profile:
                tabsRef.current.find(candidate => candidate.targetId === targetId)?.profile ??
                'embedded',
            });
            if (firstRegistration && panelVisibleRef.current && activeTargetRef.current === targetId) {
              window.electron.browser.setAgentActiveTab({ sessionId, targetId });
            }
            void recorderRef.current.waitForNetworkReady(targetId, undefined, true);
          }
        } catch {
          // A newly attached webview receives its id at dom-ready.
        }
      };
      registerAgentTab();
      if (installedGuestsRef.current.has(webview)) return;
      installedGuestsRef.current.add(webview);
      onGuest('did-start-loading', () => {
        setCredentialOffer(current => current?.webview === webview ? null : current);
        if (readyGuestsRef.current.has(webview)) {
          guestNavigationEpochsRef.current.set(
            webview, (guestNavigationEpochsRef.current.get(webview) ?? 0) + 1,
          );
        }
        registerAgentTab();
        guestHandlersRef.current.updateTab(targetId, { pdfUrl: undefined });
        setLoadingTargets(current => new Set(current).add(targetId));
        setLoadErrors(current => {
          const next = new Map(current);
          next.delete(targetId);
          return next;
        });
      });
      onGuest('did-attach', registerAgentTab);
      onGuest('did-start-navigation', event => {
        const details = event as GuestEvent;
        if (details.isMainFrame !== false && !details.isInPlace && details.url !== 'about:blank')
          recorderRef.current.onNavigationStart(targetId);
      });
      onGuest('did-stop-loading', () => {
        registerAgentTab();
        setLoadingTargets(current => {
          const next = new Set(current);
          next.delete(targetId);
          return next;
        });
        guestHandlersRef.current.handleNavigation(targetId, webview);
      });
      onGuest('dom-ready', () => {
        recorderRef.current.onReady(targetId);
        registerAgentTab();
        readyGuestsRef.current.add(webview);
        releaseStagedNavigation(targetId);
        const retainedTab = tabsRef.current.find(tab => tab.targetId === targetId);
        const currentUrl = readGuestUrl(webview, retainedTab?.url || 'about:blank');
        if (retainedTab && isAtSourcePreview({ ...retainedTab, url: currentUrl })) {
          try {
            // Start local documents at their default zoom so a previously visited
            // page's zoom cannot change their canvas coordinate/DPR expectations.
            webview.setZoomFactor?.(1);
            if (activeTargetRef.current === targetId) setZoomFactor(1);
          } catch {
            // The guest can detach while its ready event is being delivered.
          }
        }
        setReadyTargets(current => new Set(current).add(targetId));
        guestHandlersRef.current.handleNavigation(targetId, webview);
        if (activeTargetRef.current === targetId) setFindDocumentVersion(value => value + 1);
      });
      onGuest('ipc-message', event => {
        const details = event as GuestEvent;
        recorderRef.current.onMessage(targetId, details.channel ?? '', details.args?.[0]);
        if (details.channel === BROWSER_GUEST_COMMAND_CHANNEL) {
          const [command] = details.args ?? [];
          if (
            isBrowserGuestCommand(command) &&
            canPresentPage(targetId)
          )
            guestHandlersRef.current.runBrowserCommand(command, targetId);
          return;
        }
        if (details.channel === BROWSER_GUEST_ZOOM_CHANNEL) {
          const [direction] = details.args ?? [];
          if (!isBrowserGuestZoomDirection(direction)) return;
          try {
            const nextFactor = stepBrowserZoomFactor(webview.getZoomFactor?.() ?? 1, direction);
            webview.setZoomFactor?.(nextFactor);
            if (activeTargetRef.current === targetId) setZoomFactor(nextFactor);
          } catch {
            // The guest can detach between receiving its wheel event and applying zoom.
          }
          return;
        }
        if (details.channel === 'justdo-browser-viewport-changed') {
          if (activeTargetRef.current === targetId) guestHandlersRef.current.invalidateAnnotationGeometry();
          return;
        }
        if (details.channel === BROWSER_GUEST_CREDENTIALS_OFFER_CHANNEL) {
          const [id] = details.args ?? [];
          if (id === null) {
            setCredentialOffer(current => current?.webview === webview ? null : current);
          } else if (
            typeof id === 'string' && id.length > 0 && id.length <= 64 && canPresentPage(targetId) &&
            webviewsRef.current.get(targetId) === webview
          ) {
            setCredentialOffer({
              targetId, webview, id,
              navigationEpoch: guestNavigationEpochsRef.current.get(webview) ?? 0,
            });
          }
          return;
        }
        if (details.channel !== 'justdo-browser-inspect-result') return;
        const [requestId, raw] = details.args ?? [];
        if (typeof requestId !== 'string') return;
        const resolve = pendingInspectionsRef.current.get(requestId);
        if (!resolve) return;
        pendingInspectionsRef.current.delete(requestId);
        resolve(
          Array.isArray(raw)
            ? raw.flatMap(value => normalizeLiveInspectedElement(value) ?? []).slice(0, 12)
            : [],
        );
      });
      for (const eventName of ['did-navigate', 'did-navigate-in-page']) {
        onGuest(eventName, event => {
          const details = event as GuestEvent;
          if (details.isMainFrame === false) return;
          guestNavigationEpochsRef.current.set(
            webview, (guestNavigationEpochsRef.current.get(webview) ?? 0) + 1,
          );
          recorderRef.current.onNavigation(
            targetId, details.url ?? readGuestUrl(webview, 'about:blank'), eventName === 'did-navigate-in-page',
          );
          guestHandlersRef.current.handleNavigation(targetId, webview, details.url, undefined, true);
          if (eventName === 'did-navigate-in-page' && activeTargetRef.current === targetId) {
            setFindDocumentVersion(value => value + 1);
          }
        });
      }
      onGuest('page-title-updated', event => {
        const title = (event as GuestEvent).title;
        if (title !== undefined) guestHandlersRef.current.updateTab(targetId, { title });
      });
      onGuest('found-in-page', event => {
        const result = (event as GuestEvent).result;
        const request = findRequestRef.current;
        if (!result || request?.webview !== webview || request.requestId !== result.requestId ||
          activeTargetRef.current !== targetId) return;
        setFindResult({
          active: Math.max(0, result.activeMatchOrdinal ?? 0),
          matches: Math.max(0, result.matches ?? 0),
        });
      });
      onGuest('close', () => guestHandlersRef.current.closeTab(targetId, { preserveFocus: true }));
      onGuest('did-fail-load', event => {
        const details = event as GuestEvent;
        if (details.isMainFrame === false) return;
        const url = details.validatedURL ||
          tabsRef.current.find(tab => tab.targetId === targetId)?.url || '';
        const message = formatBrowserLoadError(details, url);
        if (!message) return;
        setLoadingTargets(current => {
          const next = new Set(current);
          next.delete(targetId);
          return next;
        });
        setLoadErrors(current => new Map(current).set(targetId, message));
      });
    },
    [
      cancelStagedNavigation,
      canPresentPage,
      registerGuestFocus,
      releaseStagedNavigation,
    ],
  );
  const installGuestRef = useRef(installGuest);
  installGuestRef.current = installGuest;
  const getGuestElementRef = useCallback((targetId: string) => {
    const existing = guestElementRefs.current.get(targetId);
    if (existing) return existing;
    const callback = (element: HTMLElement | null) => {
      installGuestRef.current(targetId, element as LiveWebview | null);
    };
    guestElementRefs.current.set(targetId, callback);
    return callback;
  }, []);

  useEffect(() => {
    const previousDraftKey = registeredDraftKeyRef.current;
    if (previousDraftKey === draftKey) {
      const targetId = activeTargetRef.current;
      if (recorderRef.current.completeNetworkTransfer(draftKey) && targetId)
        void recorderRef.current.waitForNetworkReady(targetId, undefined, true);
      return;
    }
    let canceled = false;
    const reregister = () => {
      if (canceled || currentDraftKeyRef.current !== draftKey) return;
      registeredDraftKeyRef.current = draftKey;
      recorderRef.current.completeNetworkTransfer(draftKey);
      for (const [targetId, webview] of webviewsRef.current) {
        if (tabsRef.current.find(tab => tab.targetId === targetId)?.resourceSessionId) continue;
        window.electron.browser.unregisterAgentTab({ sessionId: previousDraftKey, targetId });
        try {
          const webContentsId = webview.getWebContentsId?.();
          if (!Number.isInteger(webContentsId)) continue;
          window.electron.browser.registerAgentTab({
            sessionId: draftKey,
            targetId,
            webContentsId: webContentsId!,
            profile:
              tabsRef.current.find(candidate => candidate.targetId === targetId)?.profile ??
              'embedded',
          });
          registeredResourceSessionsRef.current.set(targetId, draftKey);
          if (activeTargetRef.current === targetId) {
            window.electron.browser.setAgentActiveTab({ sessionId: draftKey, targetId });
            void recorderRef.current.waitForNetworkReady(targetId, undefined, true);
          }
        } catch {
          // Registration retries on the next dom-ready event.
        }
      }
    };
    const transfer = recorderRef.current.prepareNetworkTransfer(previousDraftKey, draftKey);
    if (transfer) void transfer.then(reregister);
    else reregister();
    return () => { canceled = true; };
  }, [draftKey]);

  const drawOverlay = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const bounds = stage.getBoundingClientRect();
    const ratio = ownerWindow.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(bounds.width * ratio));
    canvas.height = Math.max(1, Math.round(bounds.height * ratio));
    canvas.style.width = `${bounds.width}px`;
    canvas.style.height = `${bounds.height}px`;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, bounds.width, bounds.height);
    context.strokeStyle = '#e0442d';
    context.fillStyle = 'rgba(224, 68, 45, 0.12)';
    context.lineWidth = Math.max(2, bounds.width * 0.005);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    strokes.forEach(stroke => {
      if (!stroke.points.length) return;
      context.beginPath();
      stroke.points.forEach((point, index) => {
        const x = point.x * bounds.width;
        const y = point.y * bounds.height;
        if (!index) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.stroke();
    });
    [...regions, ...(draftRectangle ? [draftRectangle] : [])].forEach(region => {
      context.fillRect(
        region.x * bounds.width,
        region.y * bounds.height,
        region.width * bounds.width,
        region.height * bounds.height,
      );
      context.strokeRect(
        region.x * bounds.width,
        region.y * bounds.height,
        region.width * bounds.width,
        region.height * bounds.height,
      );
    });
    const highlight = mode === 'interact' ? null : (inspected ?? hovered);
    if (highlight) {
      context.save();
      context.strokeStyle = inspected ? '#34d399' : '#38bdf8';
      context.fillStyle = inspected ? 'rgba(52, 211, 153, 0.12)' : 'rgba(56, 189, 248, 0.12)';
      context.lineWidth = 2;
      context.setLineDash(inspected ? [] : [5, 3]);
      context.fillRect(
        highlight.rect.x,
        highlight.rect.y,
        highlight.rect.width,
        highlight.rect.height,
      );
      context.strokeRect(
        highlight.rect.x,
        highlight.rect.y,
        highlight.rect.width,
        highlight.rect.height,
      );
      context.restore();
    }
  }, [draftRectangle, hovered, inspected, mode, regions, strokes, ownerWindow]);

  useEffect(() => {
    drawOverlay();
    const observer = new ownerWindow.ResizeObserver(drawOverlay);
    if (stageRef.current) observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, [drawOverlay, navigationVersion, ownerWindow]);

  const pointForEvent = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const bounds = stageRef.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return null;
    const x = Math.min(bounds.width, Math.max(0, event.clientX - bounds.left));
    const y = Math.min(bounds.height, Math.max(0, event.clientY - bounds.top));
    return { css: { x, y }, normalized: { x: x / bounds.width, y: y / bounds.height } };
  };

  const inspectPoints = useCallback(
    async (points: Array<{ x: number; y: number }>): Promise<BrowserInspectedElement[]> => {
      const webview = activeTargetRef.current
        ? webviewsRef.current.get(activeTargetRef.current)
        : null;
      if (!webview) return [];
      const requestId = crypto.randomUUID();
      return new Promise(resolve => {
        pendingInspectionsRef.current.set(requestId, resolve);
        webview.send('justdo-browser-inspect', requestId, points);
        setTimeout(() => {
          const pending = pendingInspectionsRef.current.get(requestId);
          if (!pending) return;
          pendingInspectionsRef.current.delete(requestId);
          pending([]);
        }, 3_000);
      });
    },
    [],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    const point = pointForEvent(event);
    if (!point) return;
    if (mode === 'pen') {
      const stroke = { points: [point.normalized] };
      gestureRef.current = { kind: 'pen', pointerId: event.pointerId, stroke };
      setStrokes(current => [...current, stroke]);
      event.currentTarget.setPointerCapture(event.pointerId);
    } else if (mode === 'rectangle') {
      gestureRef.current = {
        kind: 'rectangle',
        pointerId: event.pointerId,
        start: point.normalized,
      };
      setDraftRectangle({ ...point.normalized, width: 0, height: 0 });
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const point = pointForEvent(event);
    if (!point) return;
    const gesture = gestureRef.current;
    if (gesture?.kind === 'pen' && gesture.pointerId === event.pointerId) {
      const stroke = { points: [...gesture.stroke.points, point.normalized] };
      gestureRef.current = { ...gesture, stroke };
      setStrokes(current => [...current.slice(0, -1), stroke]);
      return;
    }
    if (gesture?.kind === 'rectangle' && gesture.pointerId === event.pointerId) {
      setDraftRectangle({
        x: Math.min(gesture.start.x, point.normalized.x),
        y: Math.min(gesture.start.y, point.normalized.y),
        width: Math.abs(point.normalized.x - gesture.start.x),
        height: Math.abs(point.normalized.y - gesture.start.y),
      });
      return;
    }
    if (mode !== 'inspect' || inspected) return;
    if (inspectionTimerRef.current) clearTimeout(inspectionTimerRef.current);
    const sequence = ++inspectionSequenceRef.current;
    inspectionTimerRef.current = setTimeout(() => {
      void inspectPoints([point.css])
        .then(elements => {
          if (sequence === inspectionSequenceRef.current) setHovered(elements[0] ?? null);
        })
        .catch(() => {
          if (sequence === inspectionSequenceRef.current)
            showError(i18nService.t('browserPanelInspectFailed'));
        });
    }, 120);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    if (gesture.kind === 'pen') {
      setIsCommentComposerOpen(true);
      return;
    }
    const point = pointForEvent(event);
    const bounds = stageRef.current?.getBoundingClientRect();
    setDraftRectangle(null);
    if (!point || !bounds) return;
    const region = {
      x: Math.min(gesture.start.x, point.normalized.x),
      y: Math.min(gesture.start.y, point.normalized.y),
      width: Math.abs(point.normalized.x - gesture.start.x),
      height: Math.abs(point.normalized.y - gesture.start.y),
    };
    if (region.width < 0.005 || region.height < 0.005) return;
    const left = region.x * bounds.width;
    const top = region.y * bounds.height;
    const right = (region.x + region.width) * bounds.width;
    const bottom = (region.y + region.height) * bounds.height;
    const points = [
      { x: (left + right) / 2, y: (top + bottom) / 2 },
      { x: left + 2, y: top + 2 },
      { x: right - 2, y: top + 2 },
      { x: left + 2, y: bottom - 2 },
      { x: right - 2, y: bottom - 2 },
    ];
    const epoch = contentEpochRef.current;
    const targetId = activeTargetRef.current;
    const pendingRegion: BrowserAnnotationRegion = region;
    setRegions(current => [...current, pendingRegion]);
    setIsCommentComposerOpen(true);
    void inspectPoints(points)
      .then(elements => {
        if (epoch === contentEpochRef.current && targetId === activeTargetRef.current) {
          setRegions(current =>
            current.map(candidate =>
              candidate === pendingRegion ? { ...candidate, elements } : candidate,
            ),
          );
        }
      })
      .catch(() => undefined);
  };

  const handleCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (mode !== 'inspect') return;
    const bounds = stageRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const sequence = ++inspectionSequenceRef.current;
    const epoch = contentEpochRef.current;
    const targetId = activeTargetRef.current;
    void inspectPoints([{ x: event.clientX - bounds.left, y: event.clientY - bounds.top }])
      .then(elements => {
        if (
          sequence !== inspectionSequenceRef.current ||
          epoch !== contentEpochRef.current ||
          targetId !== activeTargetRef.current
        )
          return;
        setInspected(elements[0] ?? null);
        setHovered(elements[0] ?? null);
        if (elements[0]) setIsCommentComposerOpen(true);
      })
      .catch(() => {
        if (epoch === contentEpochRef.current && targetId === activeTargetRef.current)
          showError(i18nService.t('browserPanelInspectFailed'));
      });
  };

  const submitUrl = async (
    rawAddress = urlDraft,
    { useNativeFileUrl = false, reuseCurrentTab = false } = {},
  ) => {
    const submissionSequence = ++addressSubmissionSequenceRef.current;
    const view = browserViewRef.current;
    const lifetime = browserLifetimeRef.current;
    const targetId = activeTargetRef.current;
    const activeTab = tabsRef.current.find(tab => tab.targetId === targetId);
    const submittedGuest = targetId ? webviewsRef.current.get(targetId) : undefined;
    const navigationEpoch = submittedGuest
      ? guestNavigationEpochsRef.current.get(submittedGuest) ?? 0 : 0;
    const isCurrentSubmission = () =>
      lifetime !== null && browserLifetimeRef.current === lifetime &&
      browserViewRef.current === view && submissionSequence === addressSubmissionSequenceRef.current &&
      canPresentPage(targetId) && targetId !== null &&
      webviewsRef.current.get(targetId) === submittedGuest &&
      (submittedGuest ? guestNavigationEpochsRef.current.get(submittedGuest) ?? 0 : 0) === navigationEpoch &&
      tabsRef.current.some(tab => tab.targetId === targetId);
    const address = rawAddress.trim();
    let source: BrowserLocalHtmlSource | undefined;
    let url: string | null;
    if (activeTab && address === getBrowserTabAddress(activeTab)) {
      url = activeTab.url;
    } else if (useNativeFileUrl && getBrowserLocalFilePath(address) !== null) {
      // History already contains a browser URL, including non-HTML documents.
      url = new URL(address).href;
    } else if (isLocalFileAddress(address)) {
      try {
        const preview = await window.electron.browser.createLocalHtmlPreview(address);
        if (!isCurrentSubmission()) return;
        if (!preview.success) {
          showError(
            preview.errorCode === 'not_found'
              ? i18nService.t('coworkAttachmentNotFound').replace('{filepath}', address)
              : preview.errorCode === 'invalid_type' || preview.errorCode === 'invalid_source'
                ? i18nService.t('coworkLocalHtmlPreviewInvalid')
                : i18nService.t('coworkFilePreviewFailed'),
          );
          return;
        }
        url = preview.url;
        source = {
          sourceFilePath: preview.filePath,
          sourcePreviewUrl: preview.url,
          sourceRootPath: preview.rootPath,
          sourcePreviewRootUrl: preview.previewRootUrl,
        };
      } catch {
        if (!isCurrentSubmission()) return;
        showError(i18nService.t('coworkFilePreviewFailed'));
        return;
      }
    } else {
      url = resolveAddressInput(address);
    }
    if (!isCurrentSubmission()) return;
    if (!url) {
      showError(i18nService.t('browserPanelInvalidUrl'));
      return;
    }
    if (!reuseCurrentTab && activeTab && isAtSourcePreview(activeTab) && url !== activeTab.url) {
      openTab(url, {
        ...source,
        profile: activeTab.profile,
        resourceSessionId: activeTab.resourceSessionId,
      });
      return;
    }
    const webview = targetId ? webviewsRef.current.get(targetId) : null;
    if (!webview || !targetId) return;
    const staged = stagedRecordingNavigations.current.get(targetId);
    if (staged && !source && /^https?:/.test(url)) {
      // Keep the original guest's readiness barrier when changing a staged URL.
      // It releases the latest accepted address, including before DOM-ready.
      staged.url = url;
      clearAnnotations();
      addressDirtyRef.current = false;
      setNotice(current => (current?.tone === BrowserNoticeTone.Error ? null : current));
      updateTab(targetId, { url });
      setUrlDraft(url);
      releaseStagedNavigation(targetId);
      return;
    }
    cancelStagedNavigation(targetId);
    const token = Symbol();
    if (activeTab && /^https?:/.test(url) && recorderRef.current.shouldPrepareNavigation(activeTab)) {
      addressLoadsRef.current.set(webview, token);
      const ready = await recorderRef.current.waitForNetworkReady(targetId, RECORDING_NETWORK_LIMITS.prepareMs);
      const retained = tabsRef.current.find(tab => tab.targetId === targetId);
      // This address was already accepted while the tab was active. The observer
      // wait may outlast a tab switch, but cannot redirect or supersede its guest.
      if (
        addressLoadsRef.current.get(webview) !== token || browserLifetimeRef.current !== lifetime ||
        browserViewRef.current.ownerDocument !== view.ownerDocument ||
        currentDraftKeyRef.current !== view.draftKey ||
        webviewsRef.current.get(targetId) !== webview || !webview.isConnected ||
        (guestNavigationEpochsRef.current.get(webview) ?? 0) !== navigationEpoch ||
        !retained || retained.resourceSessionId !== activeTab.resourceSessionId || retained.profile !== activeTab.profile
      ) {
        if (addressLoadsRef.current.get(webview) === token) addressLoadsRef.current.delete(webview);
        return;
      }
      if (!ready && panelVisibleRef.current && activeTargetRef.current === targetId)
        recorderRef.current.markNetworkLateStart(targetId);
    }
    if (activeTargetRef.current === targetId) {
      clearAnnotations();
      addressDirtyRef.current = false;
      setNotice(current => (current?.tone === BrowserNoticeTone.Error ? null : current));
    }
    setLoadErrors(current => {
      const next = new Map(current);
      next.delete(targetId);
      return next;
    });
    updateTab(targetId, { url, ...source });
    if (activeTargetRef.current === targetId)
      setUrlDraft(source?.sourceFilePath ?? getBrowserLocalFilePath(url) ?? url);
    await loadGuestAddress(targetId, webview, url, token);
  };

  const submitAddress = (address?: string) => {
    void submitUrl(address);
    addressInputRef.current?.blur();
  };

  const addAnnotation = async () => {
    const comment = commentDraft.trim();
    const targetId = activeTargetRef.current;
    const webview = targetId ? webviewsRef.current.get(targetId) : null;
    const tab = tabs.find(candidate => candidate.targetId === targetId);
    if (
      !targetId ||
      !webview ||
      !tab ||
      isCapturing ||
      !comment ||
      (!strokes.length && !regions.length && !inspected)
    )
      return;
    const captureEpoch = contentEpochRef.current;
    setIsCapturing(true);
    try {
      const capture = await webview.capturePage();
      const size = capture.getSize();
      const sourceDataUrl = capture.toDataURL();
      if (contentEpochRef.current !== captureEpoch || activeTargetRef.current !== targetId) return;
      if (
        size.width < 1 ||
        size.height < 1 ||
        size.width > 16_384 ||
        size.height > 16_384 ||
        size.width * size.height > 40_000_000 ||
        !sourceDataUrl.startsWith('data:image/png;base64,') ||
        browserAnnotationDataBytes(sourceDataUrl) > 20 * 1024 * 1024
      ) {
        showError(i18nService.t('browserPanelCaptureFailed'));
        return;
      }
      const image = await loadImage(sourceDataUrl);
      if (contentEpochRef.current !== captureEpoch || activeTargetRef.current !== targetId) return;
      const frame: BrowserPanelFrame = {
        targetId,
        url: getBrowserTabAddress({ ...tab, url: webview.getURL() || tab.url }),
        title: webview.getTitle() || tab.title,
        width: size.width,
        height: size.height,
        viewportWidth: Math.max(1, webview.clientWidth),
        viewportHeight: Math.max(1, webview.clientHeight),
        capturedAt: Date.now(),
        dataUrl: sourceDataUrl,
      };
      const dataUrl = composeAnnotatedBrowserImage({
        image,
        width: frame.width,
        height: frame.height,
        viewportWidth: frame.viewportWidth,
        viewportHeight: frame.viewportHeight,
        strokes,
        regions,
        element: inspected,
      });
      if (browserAnnotationDataBytes(dataUrl) > 20 * 1024 * 1024) {
        showError(i18nService.t('browserAnnotationTooLarge'));
        return;
      }
      const accepted = onAddAnnotation(
        buildBrowserAnnotationDraft({
          frame,
          profile: tab.profile ?? 'embedded',
          strokes,
          regions,
          element: inspected,
          dataUrl,
          comment,
        }),
      );
      if (!accepted) {
        showError(i18nService.t('browserAnnotationLimitReached'));
        return;
      }
      showNotice({ annotationTargetId: targetId, tone: BrowserNoticeTone.Success });
      clearAnnotations();
    } catch (captureError) {
      showError(
        captureError instanceof Error
          ? captureError.message
          : i18nService.t('browserPanelCaptureFailed'),
      );
    } finally {
      setIsCapturing(false);
    }
  };

  const beginResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const handle = event.currentTarget;
    const max = getBrowserPanelMaxWidth(panelRef.current?.parentElement?.clientWidth);
    const move = (moveEvent: PointerEvent) => {
      onWidthChange(
        Math.max(BROWSER_PANEL_MIN_WIDTH, Math.min(max, startWidth + startX - moveEvent.clientX)),
      );
    };
    const up = () => {
      ownerDocument.body.style.cursor = '';
      ownerDocument.body.style.userSelect = '';
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      handle.removeEventListener('lostpointercapture', up);
    };
    ownerDocument.body.style.cursor = 'col-resize';
    ownerDocument.body.style.userSelect = 'none';
    handle.setPointerCapture(event.pointerId);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
    handle.addEventListener('lostpointercapture', up);
  };

  const commitTabRename = (targetId: string) => {
    const customTitle = renameDraft.trim();
    updateTab(targetId, { customTitle: customTitle || undefined });
    setRenamingTargetId(null);
    setRenameDraft('');
  };

  const handleTabMenuAction = async (action: BrowserTabMenuAction) => {
    const targetId = tabMenu?.targetId;
    const externalCloseActions = tabMenu?.closeActions;
    setTabMenu(null);
    if (!targetId) return;
    const tab = tabsRef.current.find(candidate => candidate.targetId === targetId);
    if (!tab) return;
    const webview = webviewsRef.current.get(targetId);
    const url = readGuestUrl(webview, tab.url);

    if (action === 'new-right') {
      openTab('about:blank', {
        insertAfterTargetId: targetId,
        profile: tab.profile,
        resourceSessionId: tab.resourceSessionId,
      });
      return;
    }
    if (action === 'reload') {
      webview?.reload();
      return;
    }
    if (action === 'duplicate') {
      openTab(url, {
        insertAfterTargetId: targetId,
        profile: tab.profile,
        resourceSessionId: tab.resourceSessionId,
        ...(isAtSourcePreview(tab) && tab.sourceFilePath
          ? {
              sourceFilePath: tab.sourceFilePath,
              sourcePreviewUrl: tab.sourcePreviewUrl,
              sourceRootPath: tab.sourceRootPath,
              sourcePreviewRootUrl: tab.sourcePreviewRootUrl,
            }
          : {}),
      });
      return;
    }
    if (action === 'copy-url') {
      try {
        await ownerWindow.navigator.clipboard.writeText(getBrowserTabAddress({ ...tab, url }));
        showNotice({
          tone: BrowserNoticeTone.Success,
          message: i18nService.t(
            isAtSourcePreview({ ...tab, url })
              ? 'browserTabMenuFilePathCopied'
              : 'browserTabMenuUrlCopied',
          ),
        });
      } catch {
        showError(i18nService.t('browserTabMenuCopyFailed'));
      }
      return;
    }
    if (action === 'open-external') {
      const localFilePath = getLocalPreviewFilePath({ ...tab, url });
      if (!localFilePath && !/^https?:\/\//i.test(url)) return;
      const result = localFilePath
        ? await window.electron.shell.openLocalHtmlExternal(url)
        : await window.electron.shell.openExternal(url);
      if (!result.success) showError(result.error || i18nService.t('browserPanelOpenExternalFailed'));
      return;
    }
    if (action === 'rename') {
      if (embedded && activeTargetRef.current !== targetId) {
        activeTargetRef.current = targetId;
        onActiveTargetChange(targetId);
      }
      setRenameDraft(getBrowserTabDisplayTitle(tab));
      setRenamingTargetId(targetId);
      return;
    }
    if (action === 'toggle-mute') {
      const muted = webview?.isAudioMuted?.() ?? Boolean(tab.muted);
      webview?.setAudioMuted?.(!muted);
      updateTab(targetId, { muted: !muted });
      return;
    }
    if (action === 'close') {
      if (externalCloseActions) {
        await externalCloseActions.close();
        return;
      }
      closeTab(targetId);
      return;
    }
    if (action === 'close-others' && externalCloseActions) {
      await externalCloseActions.closeOthers();
      return;
    }
    if (action === 'close-right' && externalCloseActions) {
      await externalCloseActions.closeRight();
      return;
    }
    const targetIndex = tabsRef.current.findIndex(candidate => candidate.targetId === targetId);
    const targetIds =
      action === 'close-others'
        ? tabsRef.current
            .filter(candidate => candidate.targetId !== targetId)
            .map(candidate => candidate.targetId)
        : tabsRef.current.slice(targetIndex + 1).map(candidate => candidate.targetId);
    targetIds.forEach(targetId => closeTab(targetId));
  };

  const runFind = useCallback(
    (forward = true, findNext = false) => {
      const query = findQuery.trim();
      findRequestRef.current = null;
      if (!findNext) setFindResult(null);
      if (!query || !activeWebview?.findInPage) {
        clearPageFind(activeWebview);
        return;
      }
      try {
        const requestId = activeWebview.findInPage(query, { forward, findNext });
        findRequestRef.current = { webview: activeWebview, requestId };
      } catch {
        // A newly attached guest may still be loading. Retry at dom-ready.
        setFindResult(null);
      }
    },
    [activeWebview, findQuery],
  );

  const closeFind = useCallback(() => {
    findRequestRef.current = null;
    clearPageFind(activeWebview);
    setFindVisible(false);
    setFindQuery('');
    setFindResult(null);
    activeWebview?.focus();
  }, [activeWebview]);

  const changeZoom = useCallback(
    (factor: number) => {
      const normalized = Math.min(2, Math.max(0.5, Math.round(factor * 10) / 10));
      if (!activeWebview || !readyGuestsRef.current.has(activeWebview)) return;
      try {
        activeWebview.setZoomFactor?.(normalized);
      } catch {
        // Electron can detach a guest between the readiness check and this call.
        return;
      }
      setZoomFactor(normalized);
    },
    [activeWebview],
  );

  const handleOverflowAction = async (action: BrowserOverflowAction) => {
    setOverflowMenuAnchor(null);
    if (action === 'print' && detectedPdfUrl) {
      showNotice({ message: i18nService.t('browserPdfUseToolbar'), tone: BrowserNoticeTone.Info });
      return;
    }
    if (action === 'find') {
      setFindVisible(true);
      if (activeTargetRef.current)
        queuePageFocus(activeTargetRef.current, () => findInputRef.current?.focus());
      return;
    }
    if (action === 'print') {
      try {
        if (!activeWebview?.print) throw new Error();
        await activeWebview.print({ silent: false });
      } catch {
        showError(i18nService.t('browserMenuPrintFailed'));
      }
      return;
    }
    if (action === 'device-tools') {
      activeWebview?.openDevTools?.();
      return;
    }
    if (action === 'screenshot') {
      if (!activeWebview || !activeTab) return;
      try {
        const capture = await activeWebview.capturePage();
        const dataUrl = capture.toDataURL();
        if (!dataUrl.startsWith('data:image/png;base64,')) throw new Error();
        const title = getBrowserTabDisplayTitle(activeTab)
          .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
          .slice(0, 80);
        const link = ownerDocument.createElement('a');
        link.href = dataUrl;
        link.download = `${title || 'screenshot'}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
        link.click();
        showNotice({
          message: i18nService.t('browserMenuScreenshotSaved'),
          tone: BrowserNoticeTone.Success,
        });
      } catch {
        showError(i18nService.t('browserPanelCaptureFailed'));
      }
      return;
    }
    if (action === 'import-data') {
      setIsImportModalOpen(true);
      return;
    }
    if (action === 'clear-data') {
      setIsClearDataModalOpen(true);
      return;
    }
    if (action === 'history') {
      onRequestBrowserSettings?.('history');
      return;
    }
    if (action === 'downloads') {
      onRequestBrowserSettings?.('downloads');
      return;
    }
    if (action === 'settings') onRequestBrowserSettings?.();
  };

  useEffect(() => {
    if (!isOpen || !findVisible) return;
    runFind(true, false);
  }, [findDocumentVersion, findVisible, isOpen, runFind]);

  useEffect(() => {
    if (!activeWebview || !readyGuestsRef.current.has(activeWebview)) {
      setZoomFactor(1);
      return;
    }
    try {
      const factor = activeWebview.getZoomFactor?.();
      setZoomFactor(typeof factor === 'number' && Number.isFinite(factor) ? factor : 1);
    } catch {
      // A guest may be detached while React is switching or remounting tabs.
      setZoomFactor(1);
    }
  }, [activeTabTargetId, activeWebview, readyTargets]);

  const showPageTools =
    navigationBarVisible &&
    pageToolsVisible &&
    !loadError &&
    Boolean(activeTab && activeTab.url !== 'about:blank');
  const annotationElement = inspected ?? regions[regions.length - 1]?.elements?.[0] ?? null;
  const stageWidth = stageRef.current?.clientWidth || 520;
  const stageHeight = stageRef.current?.clientHeight || 400;
  const lastRegion = regions[regions.length - 1];
  const lastStroke = strokes[strokes.length - 1];
  const strokeXs = lastStroke?.points.map(point => point.x) ?? [];
  const strokeYs = lastStroke?.points.map(point => point.y) ?? [];
  const annotationAnchor = inspected
    ? inspected.rect
    : lastRegion
      ? {
          x: lastRegion.x * stageWidth,
          y: lastRegion.y * stageHeight,
          width: lastRegion.width * stageWidth,
          height: lastRegion.height * stageHeight,
        }
      : strokeXs.length && strokeYs.length
        ? {
            x: Math.min(...strokeXs) * stageWidth,
            y: Math.min(...strokeYs) * stageHeight,
            width: (Math.max(...strokeXs) - Math.min(...strokeXs)) * stageWidth,
            height: (Math.max(...strokeYs) - Math.min(...strokeYs)) * stageHeight,
          }
        : { x: stageWidth / 2, y: stageHeight / 2, width: 0, height: 0 };
  const annotationComposerWidth = Math.min(560, Math.max(280, stageWidth - 16));
  const annotationAnchorCenter = annotationAnchor.x + annotationAnchor.width / 2;
  const annotationComposerLeft = Math.min(
    Math.max(8, annotationAnchorCenter - annotationComposerWidth / 2),
    Math.max(8, stageWidth - annotationComposerWidth - 8),
  );
  const annotationComposerBelowTop = annotationAnchor.y + annotationAnchor.height + 10;
  const annotationComposerPlacement =
    annotationComposerBelowTop + 48 <= stageHeight - 8 ? 'below' : 'above';
  const annotationComposerTop =
    annotationComposerPlacement === 'below'
      ? annotationComposerBelowTop
      : Math.max(8, annotationAnchor.y - 58);
  const annotationComposerAnchorOffset = Math.min(
    annotationComposerWidth - 18,
    Math.max(18, annotationAnchorCenter - annotationComposerLeft),
  );
  const inspectorElement =
    mode === 'inspect' && !isCommentComposerOpen ? (inspected ?? hovered) : null;
  const annotationActionLabel = i18nService.t(
    {
      inspect: mode === 'inspect' ? 'browserPanelCancelInspect' : 'browserPanelInspect',
      pen: mode === 'pen' ? 'browserPanelCancelPen' : 'browserPanelPen',
      rectangle: mode === 'rectangle' ? 'browserPanelCancelRectangle' : 'browserPanelRectangle',
    }[annotationTool],
  );
  const menuTab = tabMenu
    ? (tabs.find(candidate => candidate.targetId === tabMenu.targetId) ?? null)
    : null;
  const menuTabIndex = menuTab
    ? tabs.findIndex(candidate => candidate.targetId === menuTab.targetId)
    : -1;
  const inspectorCardStyle: React.CSSProperties = inspectorElement
    ? {
        ...(inspectorElement.rect.x > (stageRef.current?.clientWidth ?? 0) * 0.55
          ? { right: 8 }
          : { left: 8 }),
        top: Math.min(
          Math.max(8, inspectorElement.rect.y + inspectorElement.rect.height + 8),
          Math.max(8, (stageRef.current?.clientHeight ?? 320) - 304),
        ),
      }
    : {};

  return (
    <aside
      ref={panelRef}
      className={`flex flex-col bg-surface outline-none ${
        embedded
          ? 'absolute inset-0 min-h-0 min-w-0'
          : 'absolute inset-y-0 right-0 z-50 w-[min(var(--browser-panel-width),calc(100vw-32px))] max-w-[calc(100%-2rem)] border-l border-border shadow-xl min-[900px]:relative min-[900px]:inset-auto min-[900px]:z-auto min-[900px]:min-w-[320px] min-[900px]:max-w-[760px] min-[900px]:shrink-0 min-[900px]:shadow-none'
      }`}
      style={
        {
          display: 'flex',
          opacity: isVisible ? 1 : 0,
          pointerEvents: isOpen ? undefined : 'none',
          ...(!isOpen ? { position: 'absolute' } : {}),
          ...(embedded ? {} : { '--browser-panel-width': `${width}px` }),
        } as React.CSSProperties
      }
      aria-label={i18nService.t('browserPanelTitle')}
      aria-hidden={!isOpen}
      {...(!isOpen ? { inert: '' } : {})}
      tabIndex={-1}
      onKeyDown={event => {
        if (event.defaultPrevented || event.key !== 'Escape' || mode === 'interact') return;
        if (
          isDomElement(event.target) &&
          event.target.closest('[data-browser-http-auth-dialog], [data-browser-intervention]')
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        clearModeAnnotations();
      }}
      onKeyDownCapture={event => {
        if (
          isDomElement(event.target) &&
          event.target.closest('[data-browser-http-auth-dialog], [data-browser-intervention]')
        )
          return;
        if (agentInteractionLocked || interventionBlocked) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        const shortcuts = {
          ...defaultConfig.shortcuts!,
          ...(configService.getConfig().shortcuts ?? {}),
        };
        const shortcutAction = event.repeat
          ? null
          : resolveBrowserPanelShortcutAction(event.nativeEvent, {
              terminal: shortcuts.terminal,
              browser: shortcuts.browser,
              'side-chat': shortcuts.sideChat,
              files: shortcuts.files,
              review: shortcuts.review,
            });
        if (shortcutAction) {
          event.preventDefault();
          event.stopPropagation();
          window.dispatchEvent(new CustomEvent(`cowork:shortcut:${shortcutAction}`));
          return;
        }
        const command = resolveBrowserGuestShortcut({
          type: 'keyDown',
          key: event.key,
          control: event.ctrlKey,
          meta: event.metaKey,
          alt: event.altKey,
          shift: event.shiftKey,
        });
        if (!command) return;
        event.preventDefault();
        runBrowserCommand(command);
      }}
    >
      {(agentInteractionLocked || interventionBlocked) && (
        <div
          className="absolute inset-0 z-[100] cursor-wait"
          aria-label={i18nService.t('browserPanelAgentControlling')}
          data-testid="browser-agent-interaction-lock"
        />
      )}
      {!embedded && (
        <div
          className="absolute inset-y-0 left-0 z-30 hidden w-5 -translate-x-1/2 touch-none cursor-col-resize min-[900px]:block"
          onPointerDown={beginResize}
          onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            onWidthChange(
              Math.max(
                BROWSER_PANEL_MIN_WIDTH,
                Math.min(
                  getBrowserPanelMaxWidth(panelRef.current?.parentElement?.clientWidth),
                  width + (event.key === 'ArrowLeft' ? 20 : -20),
                ),
              ),
            );
          }}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={i18nService.t('browserPanelResize')}
          aria-valuemin={BROWSER_PANEL_MIN_WIDTH}
          aria-valuemax={getBrowserPanelMaxWidth(panelRef.current?.parentElement?.clientWidth)}
          aria-valuenow={width}
        />
      )}
      {!embedded && (
        <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
          <div
            className="flex min-w-0 flex-1 gap-1 overflow-x-auto"
            role="tablist"
            aria-label={i18nService.t('browserPanelTabs')}
          >
            {tabs.map(tab => (
              <div
                key={tab.id}
                data-browser-tab-id={tab.targetId}
                className={`group flex max-w-44 shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs ${tab.targetId === activeTab?.targetId ? 'bg-primary-muted text-primary' : 'bg-surface-raised text-secondary'}`}
                onContextMenu={event => {
                  event.preventDefault();
                  setTabMenu({ targetId: tab.targetId, x: event.clientX, y: event.clientY });
                }}
              >
                <BrowserTabIcon faviconUrl={tab.faviconUrl} />
                {renamingTargetId === tab.targetId ? (
                  <input
                    autoFocus
                    value={renameDraft}
                    className="min-w-0 flex-1 rounded border border-primary bg-background px-1 py-0.5 text-xs text-foreground outline-none"
                    aria-label={i18nService.t('browserTabMenuRenameInput')}
                    onChange={event => setRenameDraft(event.target.value)}
                    onBlur={() => commitTabRename(tab.targetId)}
                    onClick={event => event.stopPropagation()}
                    onKeyDown={event => {
                      if (event.key === 'Enter') commitTabRename(tab.targetId);
                      if (event.key === 'Escape') {
                        setRenamingTargetId(null);
                        setRenameDraft('');
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab.targetId === activeTab?.targetId}
                    onClick={() => {
                      onActiveTargetChange(tab.targetId);
                      activeTargetRef.current = tab.targetId;
                      setUrlDraft(getBrowserTabAddress(tab));
                      clearAnnotations();
                      queuePageFocus(tab.targetId, () => webviewsRef.current.get(tab.targetId)?.focus());
                    }}
                    className="min-w-0 flex-1 truncate text-left"
                    title={getBrowserTabDisplayTitle(tab)}
                  >
                    {getBrowserTabDisplayTitle(tab)}
                  </button>
                )}
                <Tooltip
                  content={i18nService.t('browserPanelCloseTab')}
                  position="bottom"
                  renderInPortal
                  dismissOnClick
                >
                  <button
                    type="button"
                    className="rounded p-0.5 opacity-0 hover:bg-surface group-hover:opacity-100"
                    onClick={() => closeTab(tab.targetId)}
                    aria-label={i18nService.t('browserPanelCloseTab')}
                  >
                    <XMarkIcon className="h-3 w-3" />
                  </button>
                </Tooltip>
              </div>
            ))}
          </div>
          <Tooltip
            content={i18nService.t(
              tabs.length >= maximumTabs ? 'browserTabCapacityFallback' : 'browserPanelNewTab',
            )}
            position="bottom"
            renderInPortal
            dismissOnClick
          >
            <button
              type="button"
              className={modeButton(false)}
              onClick={() => openTab()}
              aria-label={i18nService.t('browserPanelNewTab')}
            >
              <PlusIcon className="h-4 w-4" />
            </button>
          </Tooltip>
          <Tooltip
            content={i18nService.t('browserPanelClose')}
            position="bottom"
            renderInPortal
            dismissOnClick
          >
            <button
              type="button"
              className={modeButton(false)}
              onClick={onClose}
              aria-label={i18nService.t('browserPanelClose')}
            >
              <XMarkIcon className="h-4 w-4" />
            </button>
          </Tooltip>
        </div>
      )}

      {embedded && renamingTargetId && (
        <form
          className="flex shrink-0 items-center border-b border-border bg-surface px-2 py-1.5"
          onSubmit={event => {
            event.preventDefault();
            commitTabRename(renamingTargetId);
          }}
        >
          <input
            autoFocus
            value={renameDraft}
            className="min-w-0 flex-1 rounded-md border border-primary bg-background px-2.5 py-1.5 text-xs text-foreground outline-none"
            aria-label={i18nService.t('browserTabMenuRenameInput')}
            onChange={event => setRenameDraft(event.target.value)}
            onBlur={() => commitTabRename(renamingTargetId)}
            onKeyDown={event => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              setRenamingTargetId(null);
              setRenameDraft('');
            }}
          />
        </form>
      )}

      {navigationBarVisible && (
        <form
          className="flex h-[35px] shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-2"
          onSubmit={event => {
            event.preventDefault();
            submitAddress();
          }}
        >
          <Tooltip
            content={i18nService.t('browserPanelBack')}
            position="bottom"
            renderInPortal
            dismissOnClick
          >
            <button
              type="button"
              className={modeButton(false)}
              disabled={!canNavigate('back')}
              onClick={() => runBrowserCommand('back')}
              aria-label={i18nService.t('browserPanelBack')}
            >
              <ArrowLeftIcon className="h-4 w-4" />
            </button>
          </Tooltip>
          <Tooltip
            content={i18nService.t('browserPanelForward')}
            position="bottom"
            renderInPortal
            dismissOnClick
          >
            <button
              type="button"
              className={modeButton(false)}
              disabled={!canNavigate('forward')}
              onClick={() => runBrowserCommand('forward')}
              aria-label={i18nService.t('browserPanelForward')}
            >
              <ArrowRightIcon className="h-4 w-4" />
            </button>
          </Tooltip>
          <Tooltip
            content={i18nService.t('browserPanelReload')}
            position="bottom"
            renderInPortal
            dismissOnClick
          >
            <button
              type="button"
              className={modeButton(false)}
              disabled={!activeTab || !readyTargets.has(activeTab.targetId)}
              onClick={() => runBrowserCommand('reload')}
              aria-label={i18nService.t('browserPanelReload')}
            >
              <ArrowPathIcon className="h-4 w-4" />
            </button>
          </Tooltip>
          <BrowserAddressBar
            inputRef={addressInputRef}
            suggestionsRootRef={addressSuggestionsRef}
            suggestionsEnabled={
              isOpen && !!activeTab && !agentInteractionLocked && !interventionBlocked
            }
            address={urlDraft}
            compactAddress={addressDirtyRef.current ? null : getBrowserAddressDisplay(urlDraft)}
            view={browserViewRef.current}
            onEdit={value => {
              addressDirtyRef.current = true;
              setUrlDraft(value);
            }}
            onCancel={() => {
              addressDirtyRef.current = false;
              setUrlDraft(getBrowserTabAddress(activeTab));
            }}
            onSubmit={submitAddress}
            onClipboardError={() => showError(i18nService.t('browserAddressClipboardFailed'))}
          />
          {pageToolsVisible && (recorder.session || (activeTab && isRecordableBrowserTab(activeTab))) && (
            <BrowserRecordingControls
              recorder={recorder}
              disabled={
                !activeTab ||
                !readyTargets.has(activeTab.targetId) ||
                !isRecordableBrowserTab(activeTab) ||
                !!detectedPdfUrl ||
                mode !== 'interact' ||
                isCommentComposerOpen ||
                isCapturing ||
                agentInteractionLocked
              }
            />
          )}
          {showPageTools && (
            <>
              <div
                className={`${browserToolbarGroupClassName} ${isRecording ? 'pointer-events-none opacity-40' : ''}`}
                data-testid="browser-annotation-tool-group"
              >
                <div className="relative h-8 w-8 shrink-0">
                  <Tooltip
                    content={annotationActionLabel}
                    position="bottom"
                    renderInPortal
                    dismissOnClick
                  >
                    <button
                      type="button"
                      className={modeButton(mode === annotationTool)}
                      onClick={() => toggleAnnotationMode(annotationTool)}
                      aria-label={annotationActionLabel}
                      aria-pressed={mode === annotationTool}
                    >
                      {annotationTool === 'inspect' ? (
                        <ChatBubbleOvalLeftIcon className="h-4 w-4" />
                      ) : annotationTool === 'pen' ? (
                        <PencilIcon className="h-4 w-4" />
                      ) : (
                        <RectangleGroupIcon className="h-4 w-4" />
                      )}
                    </button>
                  </Tooltip>
                  <button
                    type="button"
                    className="absolute bottom-0 right-0 z-10 flex h-4 w-4 items-end justify-end p-0.5 text-secondary/80 hover:text-foreground"
                    aria-label={i18nService.t('browserAnnotationToolSwitch')}
                    title={i18nService.t('browserAnnotationToolSwitch')}
                    aria-haspopup="menu"
                    aria-expanded={annotationToolMenuAnchor !== null}
                    onClick={event => {
                      const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
                      if (!bounds) return;
                      setAnnotationToolMenuAnchor(current =>
                        current
                          ? null
                          : {
                              left: bounds.left,
                              right: bounds.right,
                              top: bounds.top,
                              bottom: bounds.bottom,
                            },
                      );
                    }}
                  >
                    <ChevronDownIcon className="h-2.5 w-2.5 stroke-2" />
                  </button>
                </div>
              </div>
            </>
          )}
          {browserMode === BrowserMode.Embedded &&
            onStopTask &&
            onContinueTask &&
            !activeTab?.resourceSessionId &&
            !draftKey.startsWith('temp-') && (
              <BrowserInterventionBar
                reference={{
                  sessionId: draftKey,
                  targetId: activeTab?.targetId ?? BROWSER_AGENT_PANEL_TARGET_ID,
                  profile: activeTab?.profile ?? 'embedded',
                }}
                buttonClassName={modeButton(false)}
                detailsHost={interventionDetailsHost}
                active={isOpen}
                browserOperationRunning={
                  browserOperationRunning &&
                  Boolean(activeTab?.url.trim() && activeTab.url !== 'about:blank')
                }
                onStop={onStopTask}
                onCheckStopped={onCheckTaskStopped}
                onContinue={onContinueTask}
                onBlockedChange={setInterventionBlocked}
              />
            )}
          <Tooltip
            content={i18nService.t('browserMenuOpen')}
            position="bottom"
            renderInPortal
            dismissOnClick
          >
            <button
              type="button"
              className={modeButton(overflowMenuAnchor !== null)}
              aria-label={i18nService.t('browserMenuOpen')}
              aria-haspopup="menu"
              aria-expanded={overflowMenuAnchor !== null}
              onClick={event => {
                const bounds = event.currentTarget.getBoundingClientRect();
                setOverflowMenuAnchor(current =>
                  current
                    ? null
                    : {
                        left: bounds.left,
                        right: bounds.right,
                        top: bounds.top,
                        bottom: bounds.bottom,
                      },
                );
              }}
            >
              <EllipsisVerticalIcon className="h-5 w-5" />
            </button>
          </Tooltip>
        </form>
      )}
      {navigationBarVisible && (
        <div ref={addressSuggestionsRef} className="relative z-[95] h-0 shrink-0" />
      )}

      {!loadError && credentialOffer && canPresentPage(credentialOffer.targetId) && (
        <div className="flex items-center gap-2 border-b border-border bg-surface-raised px-3 py-2 text-xs">
          <span className="min-w-0 flex-1 text-secondary">
            {i18nService.t('browserCredentialOffer')}
          </span>
          <button
            type="button"
            className="rounded-md bg-primary px-2.5 py-1 font-medium text-white hover:brightness-105"
            onClick={() => answerCredentialOffer(true)}
          >
            {i18nService.t('browserCredentialFill')}
          </button>
          <button
            type="button"
            className="rounded p-1 text-secondary hover:bg-surface hover:text-foreground"
            aria-label={i18nService.t('browserCredentialDismiss')}
            onClick={() => answerCredentialOffer(false)}
          >
            <XMarkIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1 overflow-hidden bg-neutral-950/5 p-2">
        {!loadError && findVisible && (
          <form
            className="absolute right-2 top-2 z-[120] flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-lg border border-border bg-surface px-2 py-1.5 shadow-lg"
            onSubmit={event => {
              event.preventDefault();
              runFind(true, true);
            }}
          >
            <MagnifyingGlassIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
            <input
              ref={findInputRef}
              value={findQuery}
              className="min-w-0 flex-1 rounded-md border border-border bg-surface-raised px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
              aria-label={i18nService.t('browserMenuFind')}
              placeholder={i18nService.t('browserMenuFindPlaceholder')}
              onChange={event => setFindQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  closeFind();
                }
              }}
            />
            <span className="min-w-10 text-center text-[11px] tabular-nums text-secondary">
              {findQuery && findResult ? `${findResult.active}/${findResult.matches}` : '—'}
            </span>
            <button
              type="button"
              className={modeButton(false)}
              disabled={!findQuery.trim()}
              aria-label={i18nService.t('browserMenuFindPrevious')}
              onClick={() => runFind(false, true)}
            >
              <ChevronDownIcon className="h-4 w-4 rotate-180" />
            </button>
            <button
              type="button"
              className={modeButton(false)}
              disabled={!findQuery.trim()}
              aria-label={i18nService.t('browserMenuFindNext')}
              onClick={() => runFind(true, true)}
            >
              <ChevronDownIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              className={modeButton(false)}
              aria-label={i18nService.t('browserMenuFindClose')}
              onClick={closeFind}
            >
              <XMarkIcon className="h-4 w-4" />
            </button>
          </form>
        )}
        <div
          ref={stageRef}
          className="relative h-full w-full overflow-hidden rounded border border-border bg-white"
        >
          <div
            ref={setInterventionDetailsHost}
            className="pointer-events-none absolute inset-0 z-[110]"
          />
          {tabs.map(tab => {
            const pageVisible = tab.targetId === activeTab?.targetId && !loadErrors.has(tab.targetId);
            const pageInteractive = isOpen && pageVisible;
            return (
              <webview
                key={`${tab.targetId}:${BROWSER_WEBVIEW_CAPABILITY_VERSION}`}
                ref={getGuestElementRef(tab.targetId)}
                src={initialUrlsRef.current.get(tab.targetId) || 'about:blank'}
                partition={browserPartitionForProfile(tab.profile ?? 'embedded')}
                // React 18 drops a bare boolean for unknown/custom-element attributes.
                // Electron types this as boolean, but the DOM must receive the literal attribute.
                allowpopups={'true' as unknown as boolean}
                plugins={'true' as unknown as boolean}
                className="absolute inset-0 h-full w-full"
                style={{
                  opacity: isVisible && pageVisible ? 1 : 0,
                  pointerEvents: pageInteractive ? undefined : 'none',
                }}
                aria-hidden={!pageInteractive}
                tabIndex={pageInteractive ? 0 : -1}
                {...(!pageInteractive ? { inert: '' } : {})}
              />
            );
          })}
          {loadError && (
            <BrowserLoadErrorPage
              error={loadError}
              disabled={!isOpen || browserOperationRunning || interventionBlocked}
              onRetry={() => void submitUrl(loadError.url, {
                useNativeFileUrl: true, reuseCurrentTab: true,
              })}
            />
          )}
          {!loadError && activeTab?.url === 'about:blank' &&
            (renderStartPage ? (
              isVisible && (
                <div className="absolute inset-0 z-[5] bg-background">
                  {renderStartPage(url => void submitUrl(url, { useNativeFileUrl: true }))}
                </div>
              )
            ) : (
              <button
                type="button"
                className="absolute inset-0 z-[5] flex cursor-default items-center justify-center bg-background text-foreground"
                aria-label={i18nService.t('browserPanelEmptyFocusAddress')}
                onClick={() => addressInputRef.current?.focus()}
              >
                <span className="flex -translate-y-2 flex-col items-center gap-2 text-center">
                  <GlobeAltIcon
                    className="h-8 w-8 text-secondary/80"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span className="text-sm font-semibold">
                    {i18nService.t('browserPanelEmptyTitle')}
                  </span>
                  <span className="text-xs text-secondary">
                    {i18nService.t('browserPanelEmptyDescription')}
                  </span>
                </span>
              </button>
            ))}
          {showPageTools && mode !== 'interact' && (
            <canvas
              ref={canvasRef}
              tabIndex={0}
              aria-label={i18nService.t('browserPanelViewport')}
              className={`absolute inset-0 z-10 h-full w-full touch-none ${mode === 'inspect' ? 'browser-element-annotation-cursor' : 'cursor-cell'}`}
              onClick={handleCanvasClick}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            />
          )}
          {showPageTools && inspectorElement && (
            <BrowserElementInspectorCard
              element={inspectorElement}
              locked={inspected !== null}
              style={inspectorCardStyle}
            />
          )}
          {showPageTools &&
            isCommentComposerOpen &&
            (strokes.length || regions.length || inspected) && (
              <BrowserAnnotationComposer
                element={annotationElement}
                value={commentDraft}
                disabled={isCapturing}
                position={{
                  left: annotationComposerLeft,
                  top: annotationComposerTop,
                  width: annotationComposerWidth,
                }}
                placement={annotationComposerPlacement}
                anchorOffset={annotationComposerAnchorOffset}
                onChange={setCommentDraft}
                onSubmit={() => void addAnnotation()}
                onEscape={clearModeAnnotations}
                onDismiss={() => setIsCommentComposerOpen(false)}
              />
            )}
          {loading && (
            <div className="pointer-events-none absolute left-0 right-0 top-0 z-30 h-0.5 overflow-hidden bg-primary/20">
              <div className="h-full w-1/2 animate-pulse bg-primary" />
            </div>
          )}
        </div>
        {isOpen && notice && (
          <BrowserPanelToast
            message={notice.message ?? i18nService.t('browserAnnotationAdded')}
            tone={notice.tone}
            onDismiss={() => setNotice(null)}
          />
        )}
      </div>
      {tabMenu && menuTab && (
        <BrowserTabContextMenu
          x={tabMenu.x}
          y={tabMenu.y}
          muted={Boolean(menuTab.muted)}
          copyAddressLabel={
            isAtSourcePreview(menuTab) ? i18nService.t('browserTabMenuCopyFilePath') : undefined
          }
          canCloseOthers={tabMenu.closeActions?.canCloseOthers ?? tabs.length > 1}
          canCloseRight={
            tabMenu.closeActions?.canCloseRight ??
            (menuTabIndex >= 0 && menuTabIndex < tabs.length - 1)
          }
          onAction={action => void handleTabMenuAction(action)}
          onDismiss={() => setTabMenu(null)}
          onRestoreFocus={tabMenu.closeActions?.restoreFocus}
        />
      )}
      {showPageTools && annotationToolMenuAnchor && (
        <BrowserAnnotationToolMenu
          anchor={annotationToolMenuAnchor}
          selected={annotationTool}
          onSelect={tool => {
            setAnnotationTool(tool);
            if (mode !== tool) toggleAnnotationMode(tool);
            setAnnotationToolMenuAnchor(null);
          }}
          onDismiss={() => setAnnotationToolMenuAnchor(null)}
        />
      )}
      {overflowMenuAnchor && (
        <BrowserOverflowMenu
          anchor={overflowMenuAnchor}
          zoomFactor={zoomFactor}
          disabledActions={detectedPdfUrl ? ['print'] : []}
          disabledActionHint={i18nService.t('browserPdfUseToolbar')}
          onAction={action => void handleOverflowAction(action)}
          onZoomChange={changeZoom}
          onDismiss={() => setOverflowMenuAnchor(null)}
        />
      )}
      {isImportModalOpen && (
        <BrowserDataImportModal
          onClose={() => setIsImportModalOpen(false)}
          onImport={async selection => {
            const result = await window.electron.browser.importData({
              ...selection,
              approved: true,
            });
            if (result.success && result.imported) {
              const summary = i18nService
                .t('browserImportComplete')
                .replace('{passwords}', String(result.imported.passwords))
                .replace('{cookies}', String(result.imported.cookies))
                .replace('{history}', String(result.imported.history));
              const skippedCookies = result.skippedAppBound?.cookies ?? 0;
              const skippedPasswords = result.skippedAppBound?.passwords ?? 0;
              const details = [
                result.imported.cookies === 0 && skippedCookies > 0
                  ? i18nService.t('browserImportLoginStateNotTransferred')
                  : '',
                skippedCookies
                  ? i18nService
                      .t('browserImportAppBoundCookiesSkipped')
                      .replace('{count}', String(skippedCookies))
                  : '',
                skippedPasswords
                  ? i18nService
                      .t('browserImportAppBoundPasswordsSkipped')
                      .replace('{count}', String(skippedPasswords))
                  : '',
              ].filter(Boolean);
              showNotice({
                message: [summary, ...details].join(' '),
                tone: details.length ? BrowserNoticeTone.Warning : BrowserNoticeTone.Success,
              });
              if (
                result.imported.cookies > 0 &&
                activeWebview &&
                readyGuestsRef.current.has(activeWebview)
              ) {
                try {
                  activeWebview.reload();
                } catch {
                  // A later navigation will still use the imported persistent cookies.
                }
              }
            }
            return result;
          }}
        />
      )}
      {isClearDataModalOpen && (
        <BrowserClearDataModal
          onClose={() => setIsClearDataModalOpen(false)}
          onCleared={result => {
            clearAnnotations();
            showNotice({
              tone: result.success ? BrowserNoticeTone.Success : BrowserNoticeTone.Warning,
              message: i18nService.t(
                result.success ? 'browserClearDataComplete' : 'browserClearDataPartial',
              ),
            });
          }}
        />
      )}
      {isOpen && visibleHttpAuthRequest && (
        <BrowserHttpAuthModal
          key={visibleHttpAuthRequest.id}
          request={visibleHttpAuthRequest}
          onRespond={respondToHttpAuth}
        />
      )}
    </aside>
  );
});

BrowserPanel.displayName = 'BrowserPanel';

export default BrowserPanel;
