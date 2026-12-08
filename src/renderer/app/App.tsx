import { ChatBubbleLeftRightIcon } from '@heroicons/react/24/outline';
import type { AppShortcutAction } from '@shared/app/shortcuts';
import { CoworkInteractionKind } from '@shared/cowork/interactions/interactions';
import type { CoworkSessionMessageSearchMatch } from '@shared/cowork/sessionSearch';
import { BuiltinModelIpc } from '@shared/providers/builtinModels';
import {
  type ApprovalDecision,
  type ApprovalRequest,
  type ApprovalResolved,
} from '@shared/security/approvals';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { applyAppearanceConfig } from '@/app/appearance';
import { observeChatContentWidth } from '@/app/chatContentWidth';
import { getProviderDisplayName } from '@/app/config';
import ApplicationSessionSearch from '@/app/shell/ApplicationSessionSearch';
import BottomRightStatusStack from '@/app/shell/BottomRightStatusStack';
import { loadShellSession } from '@/app/shell/shellSessions';
import Sidebar from '@/app/shell/Sidebar';
import { SidebarView } from '@/app/shell/sidebarNavigation';
import ApplicationLoading, {
  useInitializationFailure,
  useStartupActivity,
} from '@/app/shell/startup/routing/ApplicationLoading';
import { RendererStartupActivity } from '@/app/shell/startup/routing/startupPresentation';
import Toast, { type ToastContent } from '@/app/shell/Toast';
import { useAppShortcuts } from '@/app/shell/useAppShortcuts';
import WindowHeader from '@/app/shell/window/WindowHeader';
import { WorkspaceNotifications } from '@/app/shell/WorkspaceNotifications';
import { agentService } from '@/features/agents/agentService';
import {
  loadPendingApprovalsWithRetry,
  markApprovalResolved,
  reconcilePendingApprovalSnapshot,
  removePendingApproval,
  submitApprovalDecision,
  upsertPendingApproval,
} from '@/features/cowork/approvalQueue';
import { CoworkView, type CoworkViewHandle } from '@/features/cowork/components';
import ExecApprovalModal from '@/features/cowork/components/approvals/ExecApprovalModal';
import type { WorkspaceShortcutAction } from '@/features/cowork/components/CoworkView';
import {
  type FilePreviewNavigationOptions,
  runGuardedFilePreviewNavigation,
} from '@/features/cowork/components/preview/filePreviewNavigation';
import CoworkInteractionModal from '@/features/cowork/components/questions/CoworkInteractionModal';
import CoworkQuestionFloatingWindow from '@/features/cowork/components/questions/CoworkQuestionFloatingWindow';
import {
  questionSourceLabel,
  visibleQuestionQueue,
} from '@/features/cowork/components/questions/questionQueue';
import { QuestionSurface } from '@/features/cowork/components/questions/QuestionSurface';
import {
  selectCurrentSessionId,
  selectPendingInteractions,
} from '@/features/cowork/coworkSelectors';
import { coworkService } from '@/features/cowork/coworkService';
import type { CoworkInteractionResult } from '@/features/cowork/coworkTypes';
import MemoryView from '@/features/memory/MemoryView';
import {
  BUILTIN_MODELS_UPDATED_EVENT,
  getEnabledProviderModels,
} from '@/features/models/modelConfig';
import { setConfiguredModels } from '@/features/models/modelSlice';
import { AppPageSlot } from '@/features/plugins/app/AppPageSlot';
import { appBrowserRegistry } from '@/features/plugins/app/runtime';
import {
  APP_PLUGIN_SHOW_SETTINGS_EVENT,
  type AppSettingsNavigationRequest,
} from '@/features/plugins/app/settingsNavigation';
import PluginsView from '@/features/plugins/PluginsView';
import { CronView } from '@/features/scheduled-tasks/components';
import { scheduledTaskService } from '@/features/scheduled-tasks/scheduledTaskService';
import Settings, { type SettingsOpenOptions } from '@/features/settings/Settings';
import AppUpdateToast from '@/features/settings/updates/AppUpdateToast';
import {
  type AppUpdateToastState,
  selectAppUpdateToastState,
} from '@/features/settings/updates/appUpdateToastState';
import { OPEN_SPEECH_SETTINGS_EVENT, SPEECH_SURFACE_HIDDEN_EVENT } from '@/features/speech/speechSettingsNavigation';
import WorkboardView from '@/features/workboard/components/WorkboardView';
import { useWorkboardAvailability } from '@/features/workboard/useWorkboardAvailability';
import { configService } from '@/services/config';
import { i18nService } from '@/services/i18n';
import { themeService } from '@/theme/themeService';

function getShortcutBindings() {
  return configService.getConfig().shortcuts;
}

const InitializedApp: React.FC = () => {
  useEffect(() => {
    const widthObserver = observeChatContentWidth(
      document.documentElement,
      window.electron?.window,
    );
    return widthObserver.dispose;
  }, []);

  useSyncExternalStore(appBrowserRegistry.subscribe, appBrowserRegistry.getContextRevision);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [settingsNavigationRevision, setSettingsNavigationRevision] = useState(0);
  const settingsLeaveGuard = useRef<((onLeave: () => void, onCancel?: () => void) => void) | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchSuspended, setSearchSuspended] = useState(false);
  const searchGeneration = useRef(0);
  const shortcutBlockedRef = useRef(false);
  const [pendingWorkspaceAction, setPendingWorkspaceAction] = useState<{
    action: WorkspaceShortcutAction | 'newChat';
  } | null>(null);
  const [settingsOptions, setSettingsOptions] = useState<SettingsOpenOptions>({});
  const [mainView, setMainView] = useState<SidebarView>(SidebarView.Home);
  const [appPageVisible, setAppPageVisible] = useState(false);
  const pageNavigation = useRef({ mainView, showSettings, revision: 0 });
  if (
    pageNavigation.current.mainView !== mainView ||
    pageNavigation.current.showSettings !== showSettings
  ) {
    pageNavigation.current = {
      mainView,
      showSettings,
      revision: pageNavigation.current.revision + 1,
    };
  }
  const [isInitialized, setIsInitialized] = useState(false);
  const [startupActivity, setStartupActivity] = useStartupActivity(
    RendererStartupActivity.Preferences,
  );
  const [initError, setInitError] = useState<Error | null>(null);
  useInitializationFailure(initError);
  const [toast, setToast] = useState<ToastContent | null>(null);
  const [updateToast, setUpdateToast] = useState<AppUpdateToastState>(null);
  const [, forceLanguageRefresh] = useState(0);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const workboardEnabled = useWorkboardAvailability(isInitialized);
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalRequest[]>([]);
  const resolvedApprovalIdsRef = useRef(new Map<string, number>());
  const dismissedUpdateRevisionRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const coworkViewRef = useRef<CoworkViewHandle>(null);
  const hasInitialized = useRef(false);
  const dispatch = useDispatch();
  const currentSessionId = useSelector(selectCurrentSessionId);
  const pendingInteractions = useSelector(selectPendingInteractions);
  const [selectedQuestionId, setSelectedQuestionId] = useState<string | null>(null);
  const isWindows = window.electron.platform === 'win32';

  const dismissApproval = useCallback((approval: Pick<ApprovalRequest, 'id' | 'kind'>) => {
    markApprovalResolved(resolvedApprovalIdsRef.current, approval);
    setPendingApprovals(current => removePendingApproval(current, approval));
  }, []);

  const enqueueApproval = useCallback((request: ApprovalRequest) => {
    if (
      !request?.id ||
      !request.request ||
      !Number.isFinite(request.expiresAtMs) ||
      request.expiresAtMs <= Date.now()
    ) {
      return;
    }
    setPendingApprovals(current =>
      upsertPendingApproval(current, request, resolvedApprovalIdsRef.current),
    );
  }, []);

  const applyApprovalSnapshot = useCallback((requests: ApprovalRequest[]) => {
    setPendingApprovals(reconcilePendingApprovalSnapshot(requests, resolvedApprovalIdsRef.current));
  }, []);

  const waitWithTimeout = useCallback(
    async <T,>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
      return await new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        promise.then(
          value => {
            window.clearTimeout(timer);
            resolve(value);
          },
          error => {
            window.clearTimeout(timer);
            reject(error);
          },
        );
      });
    },
    [],
  );

  // 初始化应用
  useEffect(() => {
    if (hasInitialized.current) {
      return;
    }
    hasInitialized.current = true;

    const initializeApp = async () => {
      try {
        console.info('[App] initializeApp: start');
        // 标记平台，用于 CSS 条件样式（如 Windows 标题栏按钮区域留白）
        document.documentElement.classList.add(`platform-${window.electron.platform}`);

        // 初始化配置
        console.info('[App] initializeApp: configService.init');
        setStartupActivity(RendererStartupActivity.Preferences);
        await waitWithTimeout(configService.init(), 30000, 'configService.init');
        applyAppearanceConfig(configService.getConfig().appearance);

        // 初始化主题
        setStartupActivity(RendererStartupActivity.Appearance);
        console.info('[App] initializeApp: themeService.initialize');
        themeService.initialize();

        // 初始化语言
        setStartupActivity(RendererStartupActivity.Language);
        console.info('[App] initializeApp: i18nService.initialize');
        await i18nService.initialize();

        setStartupActivity(RendererStartupActivity.Models);
        console.info('[App] initializeApp: configService.getConfig');
        const config = await configService.getConfig();
        const { defaultModel, defaultModelProvider } = config.model;

        dispatch(
          setConfiguredModels({
            models: getEnabledProviderModels(config.providers),
            defaultModel,
            defaultModelProvider,
          }),
        );

        setIsInitialized(true);
        console.info('[App] initializeApp: shell ready');

        // 定时任务列表会等待 Gateway 就绪；启动超时由 Main 管理，不阻塞首屏。
        void scheduledTaskService.init().catch(error => {
          console.error('[App] initializeApp: scheduledTaskService.init failed:', error);
        });

        // 加载 agents 列表，不阻塞首屏
        void agentService.loadAgents();
      } catch (error) {
        console.error('Failed to initialize app:', error);
        setInitError(
          error instanceof Error
            ? error
            : Object.assign(new Error('Application initialization failed'), {
                cause: error,
              }),
        );
        setIsInitialized(true);
      }
    };

    void initializeApp();
  }, [dispatch, setStartupActivity, waitWithTimeout]);

  useEffect(
    () =>
      window.electron?.cowork?.onSessionsChanged(() => {
        void agentService.loadAgents();
      }),
    [],
  );

  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => {
      forceLanguageRefresh(prev => prev + 1);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!workboardEnabled && mainView === 'workboard') setMainView('cowork');
  }, [mainView, workboardEnabled]);

  useEffect(() => {
    const approvals = window.electron.openclaw.approvals;
    type ApprovalEvent =
      | { type: 'requested'; request: ApprovalRequest }
      | { type: 'resolved'; resolved: ApprovalResolved }
      | { type: 'snapshot'; requests: ApprovalRequest[] };
    const bufferedEvents: ApprovalEvent[] = [];
    let loadingInitialSnapshot = true;
    const remove = (resolved: ApprovalResolved) => {
      if (!resolved?.id) return;
      dismissApproval(resolved);
    };
    const dispatchApprovalEvent = (event: ApprovalEvent) => {
      if (event.type === 'requested') enqueueApproval(event.request);
      else if (event.type === 'resolved') remove(event.resolved);
      else applyApprovalSnapshot(event.requests);
    };
    const receiveApprovalEvent = (event: ApprovalEvent) => {
      if (loadingInitialSnapshot) bufferedEvents.push(event);
      else dispatchApprovalEvent(event);
    };
    const stopRequested = approvals.onRequested(request =>
      receiveApprovalEvent({ type: 'requested', request }),
    );
    const stopResolved = approvals.onResolved(resolved =>
      receiveApprovalEvent({ type: 'resolved', resolved }),
    );
    const stopSnapshot = approvals.onSnapshot(requests =>
      receiveApprovalEvent({ type: 'snapshot', requests }),
    );
    let cancelled = false;
    const loadPendingApprovals = async () => {
      const result = await loadPendingApprovalsWithRetry({
        list: approvals.list,
        wait: delayMs => new Promise(resolve => window.setTimeout(resolve, delayMs)),
        isCancelled: () => cancelled,
      });
      if (!result) return;
      if (result.success) {
        applyApprovalSnapshot(result.requests);
      } else {
        console.error('[App] Failed to load pending approvals:', result.error);
      }
      loadingInitialSnapshot = false;
      bufferedEvents.splice(0).forEach(dispatchApprovalEvent);
    };
    void loadPendingApprovals();
    return () => {
      cancelled = true;
      stopRequested();
      stopResolved();
      stopSnapshot();
    };
  }, [applyApprovalSnapshot, dismissApproval, enqueueApproval]);

  useEffect(() => {
    const unsubscribe = window.electron.ipcRenderer.on(BuiltinModelIpc.Changed, () => {
      void configService
        .reloadFromStore()
        .then(config => {
          dispatch(
            setConfiguredModels({
              models: getEnabledProviderModels(config.providers),
              ...config.model,
            }),
          );
          window.dispatchEvent(new CustomEvent(BUILTIN_MODELS_UPDATED_EVENT));
        })
        .catch(error => {
          console.error('[App] Failed to reload models after authentication change:', error);
        });
    });
    return unsubscribe;
  }, [dispatch]);

  useEffect(() => {
    let active = true;
    const applyUpdateState = (state: Parameters<typeof selectAppUpdateToastState>[1]) => {
      if (!active) return;
      setUpdateToast(current =>
        selectAppUpdateToastState(current, state, dismissedUpdateRevisionRef.current),
      );
    };
    const unsubscribe = window.electron.appUpdate.onStateChanged(applyUpdateState);
    void window.electron.appUpdate
      .getState()
      .then(applyUpdateState)
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Network status monitoring
  useEffect(() => {
    const handleOnline = () => {
      console.log('[Renderer] Network online');
      window.electron.networkStatus.send('online');
    };

    const handleOffline = () => {
      console.log('[Renderer] Network offline');
      window.electron.networkStatus.send('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const handleShowSettings = useCallback((options?: SettingsOpenOptions) => {
    window.dispatchEvent(new Event(SPEECH_SURFACE_HIDDEN_EVENT));
    if (options) {
      setSettingsNavigationRevision(revision => revision + 1);
      setSettingsOptions({
        initialTab: options.initialTab,
        speechModels: options.speechModels,
        speechModelTarget: options.speechModelTarget,
        browserPage: options.browserPage,
        notice: options.notice,
      });
    }
    setSettingsMounted(true);
    setShowSettings(true);
  }, []);
  useEffect(() => {
    window.dispatchEvent(new Event(SPEECH_SURFACE_HIDDEN_EVENT));
  }, [mainView, appPageVisible]);
  useEffect(() => {
    const show = () => handleShowSettings({ initialTab: 'voice' });
    window.addEventListener(OPEN_SPEECH_SETTINGS_EVENT, show);
    return () => window.removeEventListener(OPEN_SPEECH_SETTINGS_EVENT, show);
  }, [handleShowSettings]);
  useEffect(() => {
    const show = (event: Event) => {
      const options = (event as CustomEvent<Partial<AppSettingsNavigationRequest> | null>).detail;
      if (typeof options === 'object' && options?.initialTab === 'runtime')
        handleShowSettings({ initialTab: 'runtime' });
    };
    window.addEventListener(APP_PLUGIN_SHOW_SETTINGS_EVENT, show);
    return () => window.removeEventListener(APP_PLUGIN_SHOW_SETTINGS_EVENT, show);
  }, [handleShowSettings]);

  const handleShowCowork = useCallback(() => {
    appBrowserRegistry.dismissPages();
    setMainView('cowork');
  }, []);

  const requestCoworkNavigation = useCallback(
    async (options?: FilePreviewNavigationOptions): Promise<boolean> => {
      return (await coworkViewRef.current?.requestFilePreviewTransition(options)) ?? true;
    },
    [],
  );

  const handleShowScheduledTasks = useCallback(async () => {
    await runGuardedFilePreviewNavigation(
      requestCoworkNavigation,
      () => {
        appBrowserRegistry.dismissPages();
        setMainView('scheduledTasks');
      },
      { preserveTabs: true },
    );
  }, [requestCoworkNavigation]);

  const handleShowWorkboard = useCallback(async () => {
    if (!workboardEnabled) return;
    await runGuardedFilePreviewNavigation(
      requestCoworkNavigation,
      () => {
        appBrowserRegistry.dismissPages();
        setMainView('workboard');
      },
      {
        preserveTabs: true,
      },
    );
  }, [requestCoworkNavigation, workboardEnabled]);

  const handleShowPlugins = useCallback(async () => {
    await runGuardedFilePreviewNavigation(
      requestCoworkNavigation,
      () => {
        appBrowserRegistry.dismissPages();
        setMainView('plugins');
      },
      {
        preserveTabs: true,
      },
    );
  }, [requestCoworkNavigation]);

  const handleShowMemory = useCallback(async () => {
    await runGuardedFilePreviewNavigation(
      requestCoworkNavigation,
      () => {
        appBrowserRegistry.dismissPages();
        setMainView('memory');
      },
      {
        preserveTabs: true,
      },
    );
  }, [requestCoworkNavigation]);

  const handleToggleSidebar = useCallback(() => {
    setIsSidebarCollapsed(prev => !prev);
  }, []);

  const handlePreparedNewChat = useCallback(
    async ({
      canCommit,
      leaveSettings = false,
    }: { canCommit?: () => boolean; leaveSettings?: boolean } = {}): Promise<boolean> => {
      return runGuardedFilePreviewNavigation(
        requestCoworkNavigation,
        () => {
          coworkService.clearSession();
          appBrowserRegistry.dismissPages();
          if (leaveSettings) setShowSettings(false);
          setMainView(SidebarView.Home);
          setPendingWorkspaceAction({ action: 'newChat' });
        },
        { preserveTabs: true, canCommit },
        canCommit && (() => Promise.resolve(canCommit())),
      );
    },
    [requestCoworkNavigation],
  );
  const handleNewChat = useCallback(() => handlePreparedNewChat(), [handlePreparedNewChat]);

  const showToast = useCallback((content: string | ToastContent) => {
    const nextToast = typeof content === 'string' ? { message: content } : content;
    setToast(nextToast);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, nextToast.duration ?? 10_000);
  }, []);

  const handleDownloadAppUpdate = useCallback(async () => {
    try {
      const result = await window.electron.appUpdate.download();
      if (!result.success) {
        setUpdateToast(current =>
          current ? { ...current, state: result.state, installError: false } : current,
        );
      }
    } catch {
      setUpdateToast(current =>
        current
          ? {
              ...current,
              state: {
                ...current.state,
                revision: current.state.revision + 1,
                phase: 'error',
                errorCode: 'DOWNLOAD_FAILED',
              },
              installError: false,
            }
          : current,
      );
    }
  }, []);

  const handleInstallAppUpdate = useCallback(async () => {
    setUpdateToast(current =>
      current ? { ...current, installing: true, installError: false } : current,
    );
    try {
      const result = await window.electron.appUpdate.quitAndInstall();
      if (!result.success) {
        setUpdateToast(current =>
          current ? { ...current, installing: false, installError: true } : current,
        );
      }
    } catch {
      setUpdateToast(current =>
        current ? { ...current, installing: false, installError: true } : current,
      );
    }
  }, []);

  const handleDismissAppUpdate = useCallback(() => {
    setUpdateToast(current => {
      dismissedUpdateRevisionRef.current = current?.state.revision ?? null;
      return null;
    });
  }, []);

  const handleInteractionResponse = useCallback(
    async (requestId: string, result: CoworkInteractionResult): Promise<boolean> => {
      try {
        const success = await coworkService.respondToInteraction(requestId, result);
        if (!success) {
          showToast(i18nService.t('coworkInteractionResponseFailed'));
        }
        return success;
      } catch (error) {
        console.error('Failed to respond to interaction:', error);
        showToast(i18nService.t('coworkInteractionResponseFailed'));
        return false;
      }
    },
    [showToast],
  );

  const handleCloseSettings = () => {
    setShowSettings(false);
    setSettingsMounted(false);
    setSettingsOptions({});
    const config = configService.getConfig();

    if (config.providers) {
      const allModels: {
        id: string;
        name: string;
        provider?: string;
        providerKey?: string;
        supportsImage?: boolean;
        contextLength?: number;
        maxTokens?: number;
      }[] = [];
      Object.entries(config.providers).forEach(([providerName, providerConfig]) => {
        if (providerConfig.enabled && providerConfig.models) {
          providerConfig.models.forEach(
            (model: {
              id: string;
              name: string;
              enabled?: boolean;
              supportsImage?: boolean;
              contextLength?: number;
              maxTokens?: number;
            }) => {
              if (!model?.id || model.enabled === false) {
                return;
              }
              allModels.push({
                id: model.id,
                name: model.name,
                provider: getProviderDisplayName(providerName, providerConfig),
                providerKey: providerName,
                supportsImage: model.supportsImage ?? false,
                contextLength: model.contextLength,
                maxTokens: model.maxTokens,
              });
            },
          );
        }
      });
      dispatch(setConfiguredModels({ models: allModels, ...config.model }));
    }
  };

  const requestSettingsLeave = useCallback((): Promise<boolean> => {
    const guard = pageNavigation.current.showSettings ? settingsLeaveGuard.current : null;
    if (!guard) return Promise.resolve(true);
    return new Promise(resolve => guard(() => resolve(true), () => resolve(false)));
  }, []);

  const openSessionSearch = useCallback(() => {
    window.electron.workspaceWindow?.focusMain();
    setSearchOpen(true);
  }, []);

  const closeSessionSearch = useCallback(() => {
    searchGeneration.current += 1;
    setSearchSuspended(false);
    setSearchOpen(false);
  }, []);

  const selectSearchSession = useCallback(async (
    sessionId: string,
    match?: CoworkSessionMessageSearchMatch,
  ): Promise<boolean> => {
    const generation = searchGeneration.current;
    const revision = pageNavigation.current.revision;
    const isCurrent = () =>
      generation === searchGeneration.current &&
      revision === pageNavigation.current.revision &&
      !shortcutBlockedRef.current;
    setSearchSuspended(true);
    try {
      if (!(await requestSettingsLeave()) || !isCurrent()) return false;
      if (!(await requestCoworkNavigation({ preserveTabs: true, canCommit: isCurrent })) || !isCurrent()) {
        return false;
      }
      const selectedId = await loadShellSession(sessionId, isCurrent, selected => {
        appBrowserRegistry.dismissPages();
        if (match?.sessionId === selected) coworkViewRef.current?.revealSearchMatch(match);
        setShowSettings(false);
        setMainView(SidebarView.Home);
        closeSessionSearch();
      });
      return selectedId !== null;
    } finally {
      if (generation === searchGeneration.current) {
        if (revision === pageNavigation.current.revision) setSearchSuspended(false);
        else closeSessionSearch();
      }
    }
  }, [closeSessionSearch, requestCoworkNavigation, requestSettingsLeave]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Listen for toast events from child components
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string | ToastContent>).detail;
      if (typeof detail === 'string' ? detail : detail?.message) showToast(detail);
    };
    window.addEventListener('app:showToast', handler);
    return () => window.removeEventListener('app:showToast', handler);
  }, [showToast]);

  // 监听托盘菜单打开设置的 IPC 事件
  useEffect(() => {
    const unsubscribe = window.electron.ipcRenderer.on('app:openSettings', () => {
      handleShowSettings();
    });
    return unsubscribe;
  }, [handleShowSettings]);

  const activePlanInteraction = pendingInteractions.find(
    interaction =>
      interaction.interactionKind === CoworkInteractionKind.PLAN_APPROVAL &&
      interaction.sessionId === currentSessionId,
  );
  const structuredQuestionInteractions = useMemo(
    () =>
      pendingInteractions.filter(
        interaction => interaction.interactionKind === CoworkInteractionKind.STRUCTURED_QUESTION,
      ),
    [pendingInteractions],
  );
  const questionQueue = visibleQuestionQueue(structuredQuestionInteractions, {
    currentSessionId,
    visible: !showSettings && mainView === 'cowork',
    sourceViewVisible: !appPageVisible,
    presentation: key => appBrowserRegistry.interactionPresentation(key),
    isPluginCurrent: (id, epoch) => appBrowserRegistry.isBusinessCurrent(id, epoch),
  });
  const activeQuestionInteraction =
    questionQueue.find(item => item.requestId === selectedQuestionId) ?? questionQueue[0];
  const activeQuestionRequestId = activeQuestionInteraction?.requestId ?? null;
  const isQuestionWindowVisible = activeQuestionRequestId !== null;
  const displayedPlanInteraction = isQuestionWindowVisible ? undefined : activePlanInteraction;
  const modalInteraction =
    displayedPlanInteraction || isQuestionWindowVisible
      ? undefined
      : pendingInteractions.find(
          interaction =>
            interaction.interactionKind !== CoworkInteractionKind.STRUCTURED_QUESTION &&
            interaction.interactionKind !== CoworkInteractionKind.PLAN_APPROVAL,
        );

  const activeApproval = pendingApprovals[0] ?? null;
  const shortcutBlocked = Boolean(
    activeApproval || isQuestionWindowVisible || displayedPlanInteraction || modalInteraction,
  );
  shortcutBlockedRef.current = shortcutBlocked;

  useEffect(() => {
    if (!pendingWorkspaceAction) return;
    const workspaceAvailable = !showSettings && mainView === SidebarView.Home && !shortcutBlocked;
    if (workspaceAvailable && appPageVisible) return;
    setPendingWorkspaceAction(null);
    if (!workspaceAvailable) return;
    if (pendingWorkspaceAction.action === 'newChat') {
      if (!currentSessionId) coworkViewRef.current?.focusComposer();
    } else {
      coworkViewRef.current?.runWorkspaceShortcut(pendingWorkspaceAction.action);
    }
  }, [appPageVisible, currentSessionId, mainView, pendingWorkspaceAction, shortcutBlocked, showSettings]);
  const routeShortcut = useCallback((action: AppShortcutAction) => {
    if (shortcutBlocked || searchOpen) return;

    if (action === 'settings') {
      window.electron.workspaceWindow?.focusMain();
      if (!showSettings) handleShowSettings();
      return;
    }
    if (action === 'search') {
      openSessionSearch();
      return;
    }

    const revision = pageNavigation.current.revision;
    const isCurrent = () => revision === pageNavigation.current.revision && !shortcutBlockedRef.current;
    void (async () => {
      if (!(await requestSettingsLeave()) || !isCurrent()) return;
      if (action === 'newChat') {
        window.electron.workspaceWindow?.focusMain();
        await handlePreparedNewChat({ canCommit: isCurrent, leaveSettings: true });
        return;
      }
      if (showSettings || mainView !== SidebarView.Home || appPageVisible) {
        if (!(await requestCoworkNavigation({ preserveTabs: true, canCommit: isCurrent })) || !isCurrent()) return;
        appBrowserRegistry.dismissPages();
        setShowSettings(false);
        setMainView(SidebarView.Home);
      }
      setPendingWorkspaceAction({ action });
    })().catch(() => undefined);
  }, [
    appPageVisible, handlePreparedNewChat, handleShowSettings, mainView, openSessionSearch,
    requestCoworkNavigation, requestSettingsLeave, searchOpen, shortcutBlocked, showSettings,
  ]);
  useAppShortcuts(
    isInitialized && !initError && !shortcutBlocked && !searchOpen,
    getShortcutBindings,
    routeShortcut,
  );

  useEffect(() => {
    return window.electron.ipcRenderer.on('app:newTask', () => routeShortcut('newChat'));
  }, [routeShortcut]);

  const questionWindows = structuredQuestionInteractions.map(interaction => {
    const presentation = appBrowserRegistry.interactionPresentation(
      interaction.toolInput.sessionKey,
    );
    return (
      <QuestionSurface key={interaction.requestId} target={presentation?.ownerDocument}>
        <CoworkQuestionFloatingWindow
          interaction={interaction}
          sourceLabel={questionSourceLabel(interaction, presentation)}
          queue={questionQueue.map(item => ({
            id: item.requestId,
            label: questionSourceLabel(
              item,
              appBrowserRegistry.interactionPresentation(item.toolInput.sessionKey),
            ),
          }))}
          onSelectRequest={setSelectedQuestionId}
          isVisible={!activeApproval && interaction.requestId === activeQuestionRequestId}
          onRespond={result => handleInteractionResponse(interaction.requestId, result)}
        />
      </QuestionSurface>
    );
  });

  const interactionModal = useMemo(() => {
    if (!modalInteraction) return null;

    return (
      <CoworkInteractionModal
        key={modalInteraction.requestId}
        interaction={modalInteraction}
        isActive={!activeApproval}
        onRespond={result => handleInteractionResponse(modalInteraction.requestId, result)}
      />
    );
  }, [modalInteraction, handleInteractionResponse, activeApproval]);

  const resolveExecApproval = useCallback(
    async (decision: ApprovalDecision) => {
      if (!activeApproval) return;
      await submitApprovalDecision({
        approval: activeApproval,
        decision,
        resolve: window.electron.openclaw.approvals.resolve,
        dismiss: dismissApproval,
        failureMessage: i18nService.t('execApprovalFailed'),
      });
    },
    [activeApproval, dismissApproval],
  );
  const windowsStandaloneTitleBar = isWindows ? <WindowHeader showEngineStatus /> : null;
  const toastCard = toast && <Toast {...toast} onClose={() => setToast(null)} />;

  if (!isInitialized) {
    return (
      <div className="h-screen overflow-hidden flex flex-col">
        {windowsStandaloneTitleBar}
        <ApplicationLoading activity={startupActivity} />
      </div>
    );
  }

  if (initError) {
    return (
      <div className="h-screen overflow-hidden flex flex-col">
        {showSettings && toastCard}
        {!showSettings && windowsStandaloneTitleBar}
        {showSettings ? (
          <div className="min-h-0 flex-1 bg-background">
            <Settings
              onClose={handleCloseSettings}
              initialTab={settingsOptions.initialTab}
              navigationRevision={settingsNavigationRevision}
              speechModels={settingsOptions.speechModels}
              speechModelTarget={settingsOptions.speechModelTarget}
              notice={settingsOptions.notice}
            />
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center bg-background">
            <div className="flex flex-col items-center space-y-6 max-w-md px-6">
              <div className="w-16 h-16 rounded-full bg-red-500 flex items-center justify-center shadow-lg">
                <ChatBubbleLeftRightIcon className="h-8 w-8 text-white" />
              </div>
              <div className="text-foreground text-xl font-medium text-center">
                {i18nService.t('initializationError')}
              </div>
              <button
                onClick={() => handleShowSettings()}
                className="px-6 py-2.5 bg-primary hover:bg-primary-hover text-white rounded-xl shadow-md transition-colors text-sm font-medium"
              >
                {i18nService.t('openSettings')}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="h-screen overflow-hidden flex flex-col bg-[var(--shell-chrome-bg)]">
      {/* Bridge the shell's top inset to the view title bars, including while
          the gateway is starting. Keep this strip clear of window controls. */}
      <div aria-hidden="true" className="draggable fixed inset-x-0 top-0 z-40 h-1.5 select-none" />
      <WorkspaceNotifications>
        <BottomRightStatusStack>
          {updateToast && (
            <AppUpdateToast
              state={updateToast.state}
              installing={updateToast.installing}
              installError={updateToast.installError}
              onDownload={() => void handleDownloadAppUpdate()}
              onInstall={() => void handleInstallAppUpdate()}
              onDismiss={handleDismissAppUpdate}
            />
          )}
        </BottomRightStatusStack>
        {toastCard}
      </WorkspaceNotifications>
      <div
        className={`${showSettings ? 'flex' : 'grid grid-cols-[2.75rem_auto_minmax(0,1fr)] grid-rows-[2.25rem_minmax(0,1fr)]'} flex-1 min-h-0 overflow-hidden`}
      >
        {settingsMounted && (
          <div className={showSettings ? 'flex-1 min-w-0 p-1.5' : 'hidden'}>
            <div className="relative h-full min-h-0 overflow-hidden rounded-xl bg-background">
              <Settings
                onClose={handleCloseSettings}
                visible={showSettings}
                leaveGuardRef={settingsLeaveGuard}
                initialTab={settingsOptions.initialTab}
                navigationRevision={settingsNavigationRevision}
                speechModels={settingsOptions.speechModels}
                speechModelTarget={settingsOptions.speechModelTarget}
                notice={settingsOptions.notice}
              />
            </div>
          </div>
        )}
        {!showSettings && (
          <Sidebar
            readSessionExportBranding={sessionId => coworkViewRef.current?.readSessionExportBranding(sessionId)}
            onShowSettings={handleShowSettings}
            activeView={mainView}
            onShowCowork={handleShowCowork}
            onShowScheduledTasks={handleShowScheduledTasks}
            onShowWorkboard={handleShowWorkboard}
            showWorkboard={workboardEnabled}
            onShowMemory={handleShowMemory}
            onShowPlugins={handleShowPlugins}
            onNewChat={handleNewChat}
            onBeforeCoworkNavigation={requestCoworkNavigation}
            isCollapsed={isSidebarCollapsed}
            onToggleCollapse={handleToggleSidebar}
            onSearch={openSessionSearch}
            searchOpen={searchOpen}
          />
        )}
        {!showSettings && (
          <div
            className={`col-start-2 col-span-2 row-start-1 min-w-0 pt-1.5 pr-1.5 ${isSidebarCollapsed || mainView !== SidebarView.Home ? 'pl-1.5' : ''}`}
          >
            <div className="overflow-hidden rounded-t-xl bg-background">
              <WindowHeader showEngineStatus />
            </div>
          </div>
        )}
        <div
          className={`${showSettings ? 'hidden' : ''} col-start-3 row-start-2 min-h-0 min-w-0 pb-1.5 pr-1.5 ${isSidebarCollapsed || mainView !== SidebarView.Home ? 'pl-1.5' : ''}`}
        >
          <div className="relative h-full min-h-0 rounded-b-xl bg-background overflow-hidden">
            {mainView === 'scheduledTasks' && (
              <CronView
                isSidebarCollapsed={false}
                onToggleSidebar={handleToggleSidebar}
                onNewChat={handleNewChat}
              />
            )}
            {mainView === 'workboard' && workboardEnabled && (
              <WorkboardView
                isSidebarCollapsed={false}
                onToggleSidebar={handleToggleSidebar}
                onNewChat={handleNewChat}
              />
            )}
            {mainView === 'plugins' && (
              <PluginsView
                isActive={!showSettings}
                onManageSpeechModels={(kind, target) =>
                  handleShowSettings({
                    initialTab: 'model',
                    speechModels: kind,
                    speechModelTarget: target,
                  })
                }
                onOpenRuntime={() => handleShowSettings({ initialTab: 'runtime' })}
                isSidebarCollapsed={false}
                onToggleSidebar={handleToggleSidebar}
                onNewChat={handleNewChat}
              />
            )}
            {mainView === 'memory' && (
              <MemoryView
                isSidebarCollapsed={false}
                onToggleSidebar={handleToggleSidebar}
                onNewChat={handleNewChat}
              />
            )}
            <div className={mainView === 'cowork' && !appPageVisible ? 'h-full' : 'hidden'}>
              <CoworkView
                ref={coworkViewRef}
                onRequestAppSettings={handleShowSettings}
                isQuestionInputBlocked={
                  isQuestionWindowVisible || displayedPlanInteraction !== undefined
                }
                inputBlockedMessage={
                  displayedPlanInteraction ? i18nService.t('coworkPlanInputBlocked') : undefined
                }
                onNewChat={handleNewChat}
                planInteraction={displayedPlanInteraction}
                onPlanRespond={result =>
                  displayedPlanInteraction
                    ? handleInteractionResponse(displayedPlanInteraction.requestId, result)
                    : Promise.resolve(false)
                }
              />
            </div>
            <div className={mainView === 'cowork' && appPageVisible ? 'h-full' : 'hidden'}>
              <AppPageSlot
                onVisibleChange={setAppPageVisible}
                context={{
                  active: !showSettings && mainView === 'cowork',
                  navigation: {
                    revision: pageNavigation.current.revision,
                    requestTransition: requestCoworkNavigation,
                    showChat: () => setMainView('cowork'),
                  },
                }}
              />
            </div>
          </div>
        </div>
      </div>
      {searchOpen && (
        <ApplicationSessionSearch
          onClose={closeSessionSearch}
          onSelectSession={selectSearchSession}
          suspended={searchSuspended || shortcutBlocked}
        />
      )}
      {questionWindows}
      <div hidden={Boolean(activeApproval)}>{interactionModal}</div>
      {activeApproval && (
        <ExecApprovalModal
          approval={activeApproval}
          onExpire={() => dismissApproval(activeApproval)}
          onResolve={resolveExecApproval}
        />
      )}
    </div>
  );
};

export default InitializedApp;
