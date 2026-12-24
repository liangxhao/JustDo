import { randomBytes } from 'node:crypto';

import type { WebContents } from 'electron';
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  Menu,
  nativeTheme,
  powerMonitor,
  powerSaveBlocker,
  session,
  shell,
  webContents,
} from 'electron';
import fs from 'fs';
import path from 'path';

import packageJson from '../../package.json';
import { BROWSER_CONTROL_RESOLVE_METHOD } from '../../plugins/extensions/browser-control/browserExecutionContract';
import { ACTIVITY_REPORTING_CONFIG } from '../config/activityReporting';
import { APP_UPDATE_CONFIG } from '../config/appUpdate';
import { BUILTIN_MODEL_PROVIDER_CONFIG } from '../config/builtinModels';
import { AuthIpc } from '../shared/app/auth';
import {
  AppInitializationActivity,
  AppInitializationIpc,
  AppInitializationPhase,
  AppInitializationStep,
  AppInitializationTask,
  AppInitializationTaskStatus,
} from '../shared/app/initialization';
import { RepairModeIpc } from '../shared/app/repairMode';
import { ServiceDiagnosticStatus } from '../shared/app/serviceDiagnostics';
import { type ShortcutActionEvent, ShortcutIpc } from '../shared/app/shortcuts';
import { SHUTDOWN_BUDGET_MS } from '../shared/app/shutdownPolicy';
import { StartupRoute } from '../shared/app/startup/routing';
import {
  normalizeBrowserDownloadSettings,
  normalizeBrowserMode,
  resolveBrowserDefaultTarget,
} from '../shared/browser/browser';
import { BrowserLinkTarget } from '../shared/browser/browserLinkOpening';
import { buildCoworkSessionKey } from '../shared/cowork/sessionKey';
import { SessionWorkspaceIpc } from '../shared/cowork/sessionWorkspace';
import { CoworkSubagentDetailsIpc } from '../shared/cowork/subagentDetails';
import {
  WORKSPACE_WINDOW_BOUNDS_KEY,
  type WorkspaceWindowBounds,
} from '../shared/cowork/workspaceWindow';
import { OutboundCookieRefreshStatus } from '../shared/network/network';
import type { ProxySettings } from '../shared/network/proxy';
import { EngineStartupOutcome, EngineStartupStage } from '../shared/openclaw/engineStartupProgress';
import { EngineFailureReason, EnginePhase } from '../shared/openclaw/engineStatus';
import {
  GATEWAY_RENDERER_DEVICE_IDENTITY_KEY,
  readGatewayRendererDeviceId,
} from '../shared/openclaw/gatewayRendererIdentity';
import { OpenClawModelsIpc } from '../shared/openclaw/models';
import { WorkboardIpc } from '../shared/openclaw/workboard';
import { OpenClawExtensionId } from '../shared/plugins/nativeIds';
import { HOME_WORKSPACE_SESSION_ID } from '../shared/preview/filePreview';
import { USER_DATA_DIRECTORY_NAME } from '../shared/productMetadata';
import {
  buildCustomProviderRenameAliases,
  listConfiguredOpenClawProviderIds,
  listRetiredOpenClawProviderIds,
  ProviderName,
} from '../shared/providers';
import { BuiltinModelIpc } from '../shared/providers/builtinModels';
import { LocalSpeechModelIpc } from '../shared/speech/localSpeechModels';
import { normalizeLocalSpeechSettings } from '../shared/speech/localSpeechSettings';
import { stopBrowserAuthenticationTransport } from './browser/authentication/browserAuthenticationTransport';
import { BrowserAgentBridge } from './browser/browserAgentBridge';
import { BrowserControlGatewayBridge } from './browser/browserControlGatewayBridge';
import { resolveBrowserDesktopSession } from './browser/browserDesktopSession';
import { captureWebpageEmbedConnection } from './chat/embed/webpageEmbedConnection';
import type { ChromeBrowserTarget } from './chrome/chromeBrowserTurns';
import { ChromeExtensionChatController } from './chrome/chromeExtensionChatController';
import { ChromeExtensionChatServer } from './chrome/chromeExtensionChatServer';
import {
  CHROME_EXTENSION_RESTART_SWITCH,
  clearChromeExtensionAppServer,
  publishChromeExtensionAppServer,
  registerChromeExtensionNativeHost,
} from './chrome/chromeExtensionNativeMessaging';
import { ChromeExtensionRelay } from './chrome/chromeExtensionRelay';
import { launchOrFocusChrome } from './chrome/chromeSettings';
import { ChromeWebLaunchService } from './chrome/chromeWebLaunchService';
import { DailyChromeBrowser } from './chrome/dailyChromeBrowser';
import {
  AppServerIntegrationService,
  isAppServerPortInUseError,
} from './clients/appServer/appServerIntegrationService';
import { AppServerSettingsStore } from './clients/appServer/appServerSettingsStore';
import { waitForAppServerShutdown } from './clients/appServer/appServerShutdown';
import { AppServerSessionManager } from './clients/appServer/client/appServerSessionManager';
import {
  resolveDevelopmentAgentCliExecutable,
  resolvePackagedAgentCliExecutable,
} from './clients/cli/agentCliDevLauncher';
import { AgentCliIntegrationService } from './clients/cli/agentCliIntegrationService';
import {
  buildAgentCliBridgeArguments,
  ensureAgentCliCommandLauncher,
  resolvePackagedAgentCliTargetPath,
} from './clients/cli/agentCliLauncher';
import { AgentCommandService } from './clients/cli/agentCommandService';
import { runAgentBridgeClient } from './clients/cli/transport/agentBridgeClient';
import {
  parseAgentBridgeArgv,
  resolveAgentBridgeProfile,
} from './clients/cli/transport/agentBridgeProtocol';
import { AgentBridgeServer } from './clients/cli/transport/agentBridgeServer';
import { ExternalAgentBackendFactory } from './clients/shared/externalAgentBackend';
import { createExternalAgentExecution } from './clients/shared/externalAgentExecution';
import { createExternalAgentGoalOperations } from './clients/shared/externalAgentGoals';
import { createExternalAgentHistoryReader } from './clients/shared/externalAgentHistoryReader';
import { getExternalAgentModelCatalog } from './clients/shared/externalAgentModelCatalog';
import { ExternalAgentResources } from './clients/shared/externalAgentResources';
import { ExternalSessionStore } from './clients/shared/externalSessionStore';
import { AppInitialization } from './core/app/appInitialization';
import { registerAppShutdown } from './core/app/appShutdown';
import { createLoginSdkAdapter } from './core/app/auth/loginSdkAdapter';
import { LoginService } from './core/app/auth/loginService';
import { LoginUserInfoStore } from './core/app/auth/loginUserInfoStore';
import { isAutoLaunched } from './core/app/autoLaunchManager';
import { AutoUpdateService } from './core/app/autoUpdateService';
import { runApplicationCleanup, settleCleanupTasks } from './core/app/cleanupPhases';
import { isNsisInstalledApp } from './core/app/installedApp';
import { createInstallerShutdownListener } from './core/app/installerShutdown';
import { ShortcutService } from './core/app/shortcutService';
import { createTray, destroyTray, updateTrayMenu } from './core/app/trayManager';
import { resolveAppUpdateResourceUrl } from './core/app/updateResourceUrl';
import {
  logDisabledUserActivity,
  USER_ACTIVITY_SCHEDULE_KEY,
  UserActivityService,
} from './core/app/userActivityService';
import { collectUserActivityUsage, USER_ACTIVITY_TIME_ZONE } from './core/app/userActivityUsage';
import { APP_NAME, DEV_SERVER_URL_SWITCH, INSTALLER_QUIT_SWITCH } from './core/appConstants';
import { resolveDevelopmentDataDirectory } from './core/development/developmentDataDirectory';
import { getDevServerUrlFromCommandLine } from './core/development/devServerHandoff';
import {
  bindDevelopmentParentShutdown,
  createDevSessionLifecycle,
} from './core/development/devSessionLifecycle';
import { ManagedDirectoryOperationCoordinator } from './core/filesystem/managedDirectoryOperations';
import { getLanguage, setLanguage, t } from './core/i18n';
import {
  getLogFilePath,
  getRecentMainLogEntries,
  initLogger,
  stopLogMaintenance,
} from './core/logging/logger';
import { getRetainedLogPaths, LogKind } from './core/logging/logMaintenance';
import { mainProcessFetch, mainProcessTitleFetch } from './core/network/mainProcessFetch';
import {
  invalidateOutboundCookieRefresh,
  publishOutboundHeaderUserInfoCache,
  resolveOutboundHeaderUserInfoPath,
  updateOutboundHeaderUserInfoCache,
} from './core/network/outboundHeaderPolicyConfig';
import { OutboundHeaderPolicyService } from './core/network/outboundHeaderPolicyService';
import { OutboundHeaderProxy } from './core/network/outboundHeaderProxy';
import { isLoopbackBaseUrl, setProcessProxyRouting } from './core/network/systemProxy';
import {
  applyBrowserProxyPreference,
  applySystemProxyPreference,
  getBrowserProxyPreferenceSignature,
  getProxyPreferenceSignature,
} from './core/network/systemProxyPreference';
import { enableSystemCaForCurrentProcess } from './core/network/trustedCertificates';
import { applyDependencyManagerConfigEnv } from './core/runtime/dependencyManagerConfig';
import { ensurePythonRuntimeReady } from './core/runtime/pythonRuntime';
import { isApplicationRendererOrigin } from './core/window/browserPanelSecurity';
import { bindComputerOverlay } from './core/window/computer/bindComputerOverlay';
import { registerContentSecurityPolicy } from './core/window/contentSecurityPolicy';
import {
  createInitializationWindow,
  type InitializationWindow,
} from './core/window/initializationWindow';
import {
  registerLocalFileProtocol,
  registerLocalFileScheme,
} from './core/window/localFileProtocol';
import { createMainWindow } from './core/window/mainWindowFactory';
import { isLoadingPackagedRenderer } from './core/window/renderer/packagedRendererLoader';
import { createStartupBootstrapWindow } from './core/window/startupBootstrapWindow';
import { StartupWindowHandoff } from './core/window/startupWindowHandoff';
import {
  getWorkspaceWindowManager,
  isWorkspaceBrowserHost,
} from './core/window/workspaceWindowManager';
import { readDiagnosticNativeExtensions } from './cowork/diagnostics/exportPluginInventory';
import { orderDiagnosticMainLogs } from './cowork/diagnostics/logSources';
import { readDiagnosticRuntimeArtifact } from './cowork/diagnostics/runtimeInfo';
import { SessionDiagnosticsService } from './cowork/diagnostics/service';
import { createSessionExportGatewayAttachmentReader } from './cowork/sessionExport/html/readGatewayAttachment';
import { CoworkStore, getDefaultWorkingDirectory } from './data/coworkStore';
import { GroupStore } from './data/groupStore';
import { SessionDiagnosticsStore } from './data/sessionDiagnosticsStore';
import { SqliteStore } from './data/sqliteStore';
import { CoworkEngineService } from './engine';
import { bindCoworkRuntimeForwarder } from './engine/cowork/coworkRuntimeForwarder';
import type { GatewayRequestOptions } from './engine/types';
import {
  registerAppHandlers,
  registerAuthHandlers,
  registerAutoUpdateHandlers,
  registerBrowserHandlers,
  registerCalendarPermissionHandlers,
  registerChromeHandlers,
  registerDialogHandlers,
  registerImagePreviewHandlers,
  registerLocalFileHandlers,
  registerLogHandlers,
  registerMemoryManagementHandlers,
  registerNetworkHandlers,
  registerServiceDiagnosticsHandlers,
  registerShellHandlers,
  registerStoreHandlers,
  registerTerminalHandlers,
  registerWindowHandlers,
  registerWorkspaceWindowHandlers,
} from './ipc/app';
import { registerAppInitializationHandlers } from './ipc/app/initialization';
import { registerShortcutHandlers } from './ipc/app/shortcuts';
import { registerAgentCliIntegrationHandlers } from './ipc/clients/agentCli';
import { registerAppServerIntegrationHandlers } from './ipc/clients/appServer';
import {
  registerAgentHandlers,
  registerCoworkConfigHandlers,
  registerCoworkInteractionHandlers,
  registerCoworkSessionExecutionHandlers,
  registerCoworkSessionHandlers,
  registerCoworkSessionRuntimeHandlers,
  registerCoworkSubtaskHandlers,
  registerCoworkUtilityHandlers,
  registerDefaultModelHandlers,
  registerSessionGroupHandlers,
  registerSessionTitleHandlers,
  registerWindowsSandboxHandlers,
  waitForCoworkConfigUpdates,
} from './ipc/cowork';
import { registerSessionDiagnosticsHandlers } from './ipc/cowork/sessionDiagnostics';
import { registerCoworkSessionExport } from './ipc/cowork/sessionExport';
import { registerSessionReviewHandlers } from './ipc/cowork/sessionReview';
import {
  registerOpenClawEngineHandlers,
  registerOpenClawHistoryHandlers,
  registerOpenClawMemoryHandlers,
  registerOpenClawModelHandlers,
  registerOpenClawUsageHandlers,
  registerSlashCommandHandlers,
} from './ipc/openclaw';
import { readOpenClawAssistantMedia } from './ipc/openclaw/engine';
import { registerEngineDiagnosticsHandlers } from './ipc/openclaw/engineDiagnostics';
import { registerManagedMediaDownloadHandler } from './ipc/openclaw/managedMediaDownload';
import {
  authorizeManagedMediaPlaybackRequest,
  handleManagedMediaPlaybackRequest,
  registerManagedMediaPlaybackHandlers,
} from './ipc/openclaw/managedMediaPlayback';
import {
  registerExtensionHandlers,
  registerHookHandlers,
  registerMarketplaceHandlers,
  registerMcpHandlers,
  registerOpenClawWorkboardHandlers,
  registerSkillHandlers,
  registerSkillWorkshopHandlers,
} from './ipc/plugins';
import { registerAppPluginHandlers } from './ipc/plugins/app';
import { registerMediaGenerationModelHandlers } from './ipc/providers/mediaGenerationModels';
import {
  getCronJobService,
  getScheduledTaskResultStore,
  getScheduledTaskResultSyncService,
  initCronJobServiceManager,
  registerScheduledTaskHandlers,
} from './ipc/scheduledTask';
import { registerComputerControlHandlers, registerOpenClawApprovalHandlers } from './ipc/security';
import {
  registerLocalAsrHandlers,
  registerLocalSpeechModelHandlers,
  registerLocalTtsHandlers,
  registerOnlineAsrHandlers,
  registerOnlineTtsHandlers,
  registerRealtimeVoiceHandlers,
  registerRecordedOnlineAsrHandlers,
  registerSpeechSynthesisHandlers,
} from './ipc/speech';
import { registerStorageDirectoryHandlers } from './ipc/storage/storageDirectory';
import { registerStorageRelocationHandlers } from './ipc/storage/storageRelocation';
import { removeLegacyWorkspaceSetupFile } from './openclaw/config/agents/legacyWorkspaceSetupCleanup';
import { NativeAssistantCreation } from './openclaw/config/agents/nativeAssistantCreation';
import { isProjectedRuntimeAgent } from './openclaw/config/agents/runtimeAgentProjection';
import { getLanguageModelCatalogAdditions, getOpenClawAppConfigSignature } from './openclaw/config/appConfigSignature';
import {
  publishBuiltinCredentialFile,
  revokeBuiltinCredentialFile,
} from './openclaw/config/models/builtinCredentialFile';
import { isDecisionModelManaged } from './openclaw/config/models/decisionModelConfig';
import {
  readNativeLanguageProviders,
  resolveNativeLanguageModelReference,
} from './openclaw/config/models/nativeLanguageProviders';
import { resolveNativeVideoSelection } from './openclaw/config/models/nativeVideoModelConfig';
import { buildProviderSelection } from './openclaw/config/models/providerProjection';
import { OpenClawConfigSyncService, type SyncOpenClawConfigOptions } from './openclaw/config/openclawConfigSyncService';
import { listInstalledOpenClawExtensionIds } from './openclaw/config/plugins/extensionInventory';
import { listManagedOpenClawPluginIds } from './openclaw/config/plugins/pluginProjection';
import {
  buildLocalSpeechExtensionSttConfig,
  buildLocalSpeechExtensionTtsConfig,
} from './openclaw/config/speech/localSpeechExtensionConfig';
import { buildManagedLocalTtsConfig } from './openclaw/config/speech/localTtsConfig';
import { readManagedAssistantDelivery } from './openclaw/media/readManagedAssistantDelivery';
import { SessionPermissionModeCoordinator } from './openclaw/permissions/sessionPermissionModeCoordinator';
import { createEngineDiagnosticsCollector } from './openclaw/runtime/engineDiagnostics';
import { ensureExecutionReady } from './openclaw/runtime/executionReadiness';
import { waitForGatewayStartup } from './openclaw/runtime/gatewayStartup';
import { getElectronNodeRuntimePath } from './openclaw/runtime/launch/electronNodeRuntime';
import { acquireOpenClawRuntimeDevLease } from './openclaw/runtime/launch/openclawRuntimeDevLease';
import {
  findInstalledOpenClawRuntimeRoot,
  getOpenClawStateDirectory,
  listOpenClawRuntimeRootCandidates,
  OpenClawEngineManager,
  type OpenClawEngineStatus,
} from './openclaw/runtime/openclawEngineManager';
import { justDoSlashCommandPolicy } from './openclaw/slashCommands/slashCommandPolicies';
import {
  createPluginMarketplaceService,
  discoverExtensionMcpOverrideNames,
  discoverExtensionMcpOverrideNamesForConfigSync,
  discoverExtensionMcpServers,
  discoverNativeMcpDataBindings,
  discoverOpenClawManagedMcpServers,
  McpServices,
  OpenClawExtensionImportService,
  OpenClawHookServices,
  OpenClawSkillFileService,
  OpenClawSkillService,
  PluginInstallationService,
  PluginManager,
  readBundledNativePluginPolicies,
  readNativeDisabledMcpServerNames,
  readNativeMcpServerNames,
  syncMcpConfigAfterMutation,
} from './plugins';
import { AppApprovalStore } from './plugins/app/approvalStore';
import { startAppDevelopmentAssets } from './plugins/app/developmentAssets';
import { AppPluginManager, discoverAppCandidates } from './plugins/app/manager';
import { ensureAppPluginRuntimeReady } from './plugins/app/runtimeReadiness';
import { appPluginStoragePaths } from './plugins/app/storage';
import { ownedNativeMcpDataServerNames } from './plugins/data/nativeMcpData';
import {
  createExtensionFileLockRecovery,
  releaseExtensionInstallBlockingProcesses,
} from './plugins/extensions/extensionFileLocks';
import { discoverPackageStdioMcpServers } from './plugins/mcp/extensionMcpDiscovery';
import { managedMcpFileProvider, resolveManagedMcpFile } from './plugins/mcp/managedMcpFile';
import { WorkspaceAppSessions } from './plugins/mcp/workspaceAppSession';
import { SkillWorkshopService } from './plugins/skills/skillWorkshopService';
import {
  getBuiltinModelAuthConfig,
  resolveBuiltinModelDevelopmentApiKey,
} from './providers/builtinModelAuthConfig';
import { BuiltinModelAuthCoordinator } from './providers/builtinModelAuthCoordinator';
import {
  BuiltinModelAuthDiagnosticEvent,
  getBuiltinModelAuthErrorCode,
  writeBuiltinModelAuthDiagnostic,
} from './providers/builtinModelAuthDiagnostics';
import {
  clearActiveBuiltinModelCredential,
  getActiveBuiltinModelCredential,
  getActiveBuiltinModelCredentialBinding,
  getActiveBuiltinModelCredentialSessionId,
  getBuiltinModelCredentialSessionOwnerId,
} from './providers/builtinModelCredential';
import { BuiltinModelCredentialMonitor } from './providers/builtinModelCredentialMonitor';
import { BuiltinModelLifecycle } from './providers/builtinModelLifecycle';
import { BuiltinModelAccess, testBuiltinModelConnection } from './providers/builtinModelProvider';
import { BuiltinModelTokenExchange, requiresBuiltinModelUserAction } from './providers/builtinModelTokenExchange';
import {
  resolveAllEnabledProviderConfigs,
  resolveRawApiConfig,
  setStoreGetter,
  validateConfiguredOpenClawProviderNames,
} from './providers/providerApiConfig';
import { createRepairApplication } from './repair/repairApplication';
import { REPAIR_MODE_SWITCH } from './repair/repairHandoff';
import { offerRepairAfterStartupFailure } from './repair/repairNativeDialog';
import { WindowsSandboxService } from './security/windowsSandboxService';
import { LocalSpeechModelService } from './speech/localSpeechModelService';
import { advanceSpeechConfigurationRevision } from './speech/speechConfigurationRevision';
import { registerHistoryRecoveryHandlers } from './startup/history/historyRecovery';
import { NativeHistoryRuntime } from './startup/history/nativeHistoryRuntime';
import { StartupEnginePreparation } from './startup/initialization/startupEnginePreparation';
import { registerStartupSupportHandlers } from './startup/initialization/startupSupport';
import { releaseStartupProfileWorkingDirectory } from './startup/routing/profileIsolation';
import { StartupCoordinator } from './startup/routing/startupCoordinator';
import { NativeDatabaseUpgradeRuntime } from './startup/upgrade/nativeDatabaseUpgradeRuntime';
import {
  assertStorageExecutionAdmission,
  freezeStorageExecutionAdmission,
  isStorageExecutionFrozen,
} from './storage/relocationAdmission';
import { captureStorageProcesses, findStorageProcessIdentity, terminateStorageProcesses } from './storage/relocationProcessRetirement';
import {
  getStorageBootstrapContext,
  readRelocationJournal,
  RelocationStage,
} from './storage/relocationState';
import { StorageRelocationController } from './storage/storageRelocationController';
import { isUpgradeBackupWorkingDirectory } from './storage/upgradeBackupService';

let outboundHeaderProxy: OutboundHeaderProxy | null = null;
const builtinModelForcedProxyBaseUrls =
  BUILTIN_MODEL_PROVIDER_CONFIG.enabled && isLoopbackBaseUrl(BUILTIN_MODEL_PROVIDER_CONFIG.baseUrl)
    ? [BUILTIN_MODEL_PROVIDER_CONFIG.baseUrl]
    : [];
const getLoopbackLanguageModelBaseUrls = (): string[] => [
  ...builtinModelForcedProxyBaseUrls,
  ...resolveAllEnabledProviderConfigs()
    .filter(provider => provider.models.length > 0 && isLoopbackBaseUrl(provider.baseURL))
    .map(provider => provider.baseURL),
];
const getOutboundHeaderProxy = (): OutboundHeaderProxy => {
  outboundHeaderProxy ??= new OutboundHeaderProxy(
    undefined, undefined, undefined, null, getLoopbackLanguageModelBaseUrls,
  );
  return outboundHeaderProxy;
};

// 设置应用程序名称
app.setName(APP_NAME);

const ENGINE_NOT_READY_CODE = 'ENGINE_NOT_READY';

const resolveDefaultAgentModelRef = (): string => {
  if (!validateConfiguredOpenClawProviderNames().ok) {
    return '';
  }
  const apiResolution = resolveRawApiConfig();
  const config = apiResolution.config;
  if (!config?.model?.trim()) {
    return '';
  }

  return buildProviderSelection({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    modelId: config.model.trim(),
    apiType: config.apiType,
    providerName: apiResolution.providerMetadata?.providerName,
    supportsImage: apiResolution.providerMetadata?.supportsImage,
    modelName: apiResolution.providerMetadata?.modelName,
    displayName: apiResolution.providerMetadata?.displayName,
  }).primaryModel;
};

const configureUserDataPath = (bridgeProfile?: string): void => {
  const appDataPath = app.getPath('appData');
  const bootstrap = getStorageBootstrapContext();
  const defaultUserDataPath = path.join(appDataPath, USER_DATA_DIRECTORY_NAME);
  const developmentDirectory = bridgeProfile || bootstrap
    ? undefined
    : resolveDevelopmentDataDirectory({
        isPackaged: app.isPackaged,
        nodeEnv: process.env.NODE_ENV,
        directory: process.env.JUSTDO_DEV_USER_DATA_DIR,
      });
  const preferredUserDataPath =
    bootstrap?.activeRoot ??
    bridgeProfile ??
    developmentDirectory ??
    defaultUserDataPath;
  if (developmentDirectory && path.relative(defaultUserDataPath, developmentDirectory) !== '') {
    fs.mkdirSync(developmentDirectory, { recursive: true });
    process.env.JUSTDO_DEV_WORKSPACE_DIR = path.join(developmentDirectory, 'project');
  }
  const currentUserDataPath = app.getPath('userData');

  if (currentUserDataPath !== preferredUserDataPath) {
    app.setPath('userData', preferredUserDataPath);
    console.log(`[Main] userData path updated: ${currentUserDataPath} -> ${preferredUserDataPath}`);
  }
  app.setPath('sessionData', preferredUserDataPath);
};

const agentBridgeArgv = parseAgentBridgeArgv(process.argv);
if (agentBridgeArgv) {
  console.log = () => undefined;
  console.info = () => undefined;
  console.warn = () => undefined;
  console.error = () => undefined;
}
let startupPreparationError: unknown;
let releasedStartupWorkingDirectory: string | undefined;
try {
  configureUserDataPath(agentBridgeArgv ? resolveAgentBridgeProfile(process.argv) : undefined);
  if (!agentBridgeArgv)
    releasedStartupWorkingDirectory = releaseStartupProfileWorkingDirectory(
      app.getPath('userData'),
    );
} catch (error) {
  if (agentBridgeArgv) throw error;
  startupPreparationError = error;
}
if (!agentBridgeArgv) {
  try {
    initLogger();
    if (releasedStartupWorkingDirectory)
      console.info(
        '[StartupCoordinator] Released inherited profile working directory before startup:',
        releasedStartupWorkingDirectory,
      );
  } catch (error) {
    console.warn('[AppInitialization] Logging is unavailable; continuing startup:', error);
  }
  try {
    applyDependencyManagerConfigEnv(process.env);
  } catch (error) {
    console.error(
      '[AppInitialization] Dependency configuration unavailable; continuing startup:',
      error,
    );
  }
  enableSystemCaForCurrentProcess();
}

const isDev = process.env.NODE_ENV === 'development';
const isLinux = process.platform === 'linux';
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
let devServerUrl =
  (isDev ? getDevServerUrlFromCommandLine(process.argv) : null) ||
  process.env.ELECTRON_START_URL ||
  `http://localhost:${process.env.JUSTDO_DEV_SERVER_PORT || packageJson.devServer.port}`;
const enableVerboseLogging =
  process.env.ELECTRON_ENABLE_LOGGING === '1' || process.env.ELECTRON_ENABLE_LOGGING === 'true';
const disableGpu =
  process.env.JUSTDO_DISABLE_GPU === '1' ||
  process.env.JUSTDO_DISABLE_GPU === 'true' ||
  process.env.ELECTRON_DISABLE_GPU === '1' ||
  process.env.ELECTRON_DISABLE_GPU === 'true';
const reloadOnChildProcessGone =
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === '1' ||
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === 'true';

const TITLEBAR_HEIGHT = 48;
const TITLEBAR_COLORS = {
  dark: { color: '#0F1117', symbolColor: '#E4E5E9' },
  // Align light title bar with app light surface-muted tone to reduce visual contrast.
  light: { color: '#F3F4F6', symbolColor: '#1A1D23' },
} as const;

// 配置应用
if (isLinux) {
  app.commandLine.appendSwitch('disable-dev-shm-usage');
}
if (disableGpu) {
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer');
  // 禁用硬件加速
  app.disableHardwareAcceleration();
}
if (enableVerboseLogging) {
  app.commandLine.appendSwitch('enable-logging');
  app.commandLine.appendSwitch('v', '1');
}

// 配置网络服务
app.on('ready', () => {
  // 配置网络服务重启策略
  app.configureHostResolver({
    enableBuiltInResolver: true,
    secureDnsMode: 'off',
  });
});

// 添加错误处理
app.on('render-process-gone', (_event, webContents, details) => {
  console.error('Render process gone:', details);
  const shouldReload =
    details.reason === 'crashed' ||
    details.reason === 'killed' ||
    details.reason === 'oom' ||
    details.reason === 'launch-failed' ||
    details.reason === 'integrity-failure';
  if (shouldReload) {
    scheduleReload(`render-process-gone (${details.reason})`, webContents);
  }
});

app.on('child-process-gone', (_event, details) => {
  console.error('Child process gone:', details);
  if (reloadOnChildProcessGone && (details.type === 'GPU' || details.type === 'Utility')) {
    scheduleReload(`child-process-gone (${details.type}/${details.reason})`);
  }
});

// 处理未捕获的异常
process.on('uncaughtException', error => {
  console.error('Uncaught Exception:', error);
});

process.on('unhandledRejection', error => {
  console.error('Unhandled Rejection:', error);
});

process.on('exit', code => {
  console.log(`[Main] Process exiting with code: ${code}`);
});

let store: SqliteStore | null = null;
let coworkStore: CoworkStore | null = null;
let groupStore: GroupStore | null = null;
let coworkEngineService: CoworkEngineService | null = null;
const openClawSkillService = new OpenClawSkillService(
  () => coworkEngineService?.getRuntimeAdapter() ?? null,
  () => coworkEngineService?.getRuntimeAdapter()?.getGatewayClient() ?? null,
);
const pluginInstallationService = new PluginInstallationService();
const pluginManager = new PluginManager(
  createPluginMarketplaceService(pluginInstallationService, () => {
    if (!store) throw new Error('Store is not initialized');
    return store;
  }),
);
let openClawSkillFileService: OpenClawSkillFileService | null = null;
let mcpServices: McpServices | null = null;
let openClawHookServices: OpenClawHookServices | null = null;
let openClawConfigSyncService: OpenClawConfigSyncService | null = null;
let localSpeechModelService: LocalSpeechModelService | null = null;
let userActivityService: UserActivityService | null = null;
let loginService: LoginService | null = null;
let builtinModelAuth: {
  lifecycle: BuiltinModelLifecycle;
  exchange: BuiltinModelTokenExchange;
  coordinator: BuiltinModelAuthCoordinator;
  monitor: BuiltinModelCredentialMonitor;
} | null = null;
let windowsSandboxService: WindowsSandboxService | null = null;
let chromeExtensionChatServer: ChromeExtensionChatServer | null = null;
let storeInitPromise: Promise<SqliteStore> | null = null;
let openClawEngineManager: OpenClawEngineManager | null = null;
let startupHistoryAdmissionReady = false;
let startupEnginePreparationController: StartupEnginePreparation | undefined;
let openClawDirectoryOperations: ManagedDirectoryOperationCoordinator | null = null;
let outboundHeaderPolicyService: OutboundHeaderPolicyService | null = null;
let openClawExtensionImportService: OpenClawExtensionImportService | null = null;
let activeOutboundHeaderPolicyDigest: string | null = null;
let openClawStatusForwarderBound = false;
let openClawGatewayPortProxyBypassBound = false;
let preventSleepBlockerId: number | null = null;
let agentBridgeServer: AgentBridgeServer | null = null;
let agentBridgeStartPromise: Promise<void> | null = null;
let agentCliIntegrationService: AgentCliIntegrationService | null = null;
let appServerIntegrationService: AppServerIntegrationService | null = null;
let agentCommandService: AgentCommandService | null = null;
let externalClientBackend: ExternalAgentBackendFactory | null = null;
let appServerSessionManager: AppServerSessionManager | null = null;
let cliExternalSessionStore: ExternalSessionStore | null = null;
let appPlugins: AppPluginManager | undefined;
let stopAppDevelopmentAssets: (() => Promise<void>) | undefined;
let appApprovalStore: AppApprovalStore | undefined;
const getAppPluginStoragePaths = () =>
  appPluginStoragePaths(getOpenClawEngineManager().getStateDir());
const getAppApprovalStore = () =>
  (appApprovalStore ??= new AppApprovalStore(
    getAppPluginStoragePaths().approvals,
  ));
const getAppPlugins = (): AppPluginManager =>
  (appPlugins ??= new AppPluginManager({
    retentionRoot: getAppPluginStoragePaths().artifacts,
    withStoppedGateway: operation =>
      getOpenClawEngineManager().withStoppedGatewayForMutation(operation),
    syncConfiguration: async () => {
      const result = await getOpenClawConfigSyncService().syncConfig({ reason: 'app-plugin-package-change' });
      if (!result.success || !result.configSynced) throw new Error(result.error || t('extensionPackageRecoveryFailed'));
    },
    isGatewayConnected: () => !!getOpenClawRuntimeAdapter()?.getGatewayClient(),
    getGatewayProcessId: () => getOpenClawEngineManager().getGatewayProcessId(),
    getGatewayProcessGeneration: () => getOpenClawEngineManager().getGatewayProcessGeneration(),
    readDesiredEnabled: id => {
      try {
        const config = JSON.parse(
          fs.readFileSync(getOpenClawEngineManager().getConfigPath(), 'utf8'),
        );
        const plugins = config.plugins;
        return (
          plugins?.enabled !== false &&
          plugins?.entries?.[id]?.enabled === true &&
          !plugins?.deny?.includes(id) &&
          (!plugins?.allow?.length || plugins.allow.includes(id))
        );
      } catch {
        return undefined;
      }
    },
    approveArtifact: (id, hash) => getAppApprovalStore().approve(id, hash),
    candidates: async () =>
      discoverAppCandidates(
        app.isPackaged
          ? path.join(process.resourcesPath, 'app-plugins')
          : path.join(app.getAppPath(), 'build/app-plugins'),
        getOpenClawEngineManager().getRuntimeRoot(),
        getOpenClawExtensionImportService().listInstalled(),
        await getAppApprovalStore().read(),
        getAppPluginStoragePaths().artifacts,
        await getAppApprovalStore().history(),
      ),
    broadcast: (channel, payload) =>
      BrowserWindow.getAllWindows().forEach(window => {
        if (!window.isDestroyed() && !window.webContents.isDestroyed())
          window.webContents.send(channel, payload);
      }),
    resources: {
      getDatabase: () => getStore().getDatabase(),
      getSessions: getCoworkStore,
      getExecution: getCoworkEngineRouter,
      getNativeStateDirectory: () => getOpenClawEngineManager().getStateDir(),
      getPythonRuntime: async () => getOpenClawEngineManager().getGatewayPythonRuntime(),
      getRuntime: getOpenClawRuntimeAdapter,
      ensureReady: () => ensureAppPluginRuntimeReady(ensureOpenClawRunningForCowork),
      requestGateway: (method, params, options) =>
        getCoworkEngineService().requestGateway(method, params, options),
      requestConnectedGateway: (method, params, options) => {
        const client = getOpenClawRuntimeAdapter()?.getGatewayClient();
        if (!client) return Promise.reject(new Error('appPluginUnavailable'));
        return options ? client.request(method, params, options) : client.request(method, params);
      },
      onNativeEvent: listener => {
        const runtime = getOpenClawRuntimeAdapter();
        if (!runtime) throw new Error('appPluginUnavailable');
        runtime.on('gatewayEvent', listener);
        return () => {
          runtime.off('gatewayEvent', listener);
        };
      },
      onSessionStopped: listener => {
        const router = getCoworkEngineRouter();
        router.on('sessionStopped', listener);
        return () => {
          router.off('sessionStopped', listener);
        };
      },
      sessionsChanged: notifyCoworkSessionsChanged,
      createAssistant: (input, identity, assertActive) =>
        new NativeAssistantCreation({
          getDatabase: () => getStore().getDatabase(),
          getStore: getCoworkStore,
          getStateDir: () => getOpenClawEngineManager().getStateDir(),
          exclusive: operation =>
            getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
          requestGateway: (method, params) =>
            getCoworkEngineService().requestGateway(method, params),
          onChanged: notifyCoworkSessionsChanged,
        }).create(input, identity, assertActive),
    },
  }));

const initStore = async (): Promise<SqliteStore> => {
  if (!storeInitPromise) {
    if (!app.isReady()) {
      throw new Error('Store accessed before app is ready.');
    }
    storeInitPromise = Promise.resolve(SqliteStore.create(app.getPath('userData')));
  }
  return storeInitPromise;
};

const getStore = (): SqliteStore => {
  if (!store) {
    throw new Error('Store not initialized. Call initStore() first.');
  }
  return store;
};

const getOutboundHeaderPolicyService = (): OutboundHeaderPolicyService => {
  outboundHeaderPolicyService ??= new OutboundHeaderPolicyService({
    listInstalledExtensions: () =>
      openClawExtensionImportService?.listInstalled() ??
      new OpenClawExtensionImportService({ getOpenClawEngineManager }).listInstalled(),
  });
  return outboundHeaderPolicyService;
};

const prepareOutboundHeaderNetworkGeneration = async (): Promise<void> => {
  const snapshot = getOutboundHeaderPolicyService().reconcile();
  const proxy = getOutboundHeaderProxy();
  if (activeOutboundHeaderPolicyDigest !== snapshot.digest) proxy.stop();
  await proxy.start();
  activeOutboundHeaderPolicyDigest = snapshot.digest;
};

const getOpenClawEngineManager = (): OpenClawEngineManager => {
  if (!store) throw new Error('Application data preparation has not completed.');
  if (!openClawEngineManager) {
    openClawEngineManager = new OpenClawEngineManager({
      canStartGateway: () => startupHistoryAdmissionReady,
      withdrawPackageMcpSuspensionsBeforeLaunch: manager =>
        getOpenClawConfigSyncService().withdrawPackageMcpSuspensionsBeforeLaunch(manager),
      beginNetworkGeneration: () => getOutboundHeaderProxy().rotateGatewayCapability(),
      prepareNetworkGeneration: prepareOutboundHeaderNetworkGeneration,
      buildNetworkEnvironment: baseEnv => getOutboundHeaderProxy().buildGatewayEnvironment(baseEnv),
      isNetworkEnvironmentReusable: env =>
        getOutboundHeaderProxy().isGatewayEnvironmentReusable(env),
    });
  }
  return openClawEngineManager;
};

const getOpenClawDirectoryOperations = (): ManagedDirectoryOperationCoordinator => {
  if (!openClawDirectoryOperations) {
    openClawDirectoryOperations = new ManagedDirectoryOperationCoordinator({
      ownsAppProcess: pid => app.getAppMetrics().some(metric => metric.pid === pid),
      runtime: {
        isRunning: () => {
          const phase = getOpenClawEngineManager().getStatus().phase;
          return phase === 'running' || phase === 'starting';
        },
        ownsProcess: pid => getOpenClawEngineManager().getGatewayProcessId() === pid,
        prepareStop: () =>
          getOpenClawConfigSyncService().prepareGatewayStopAfterExclusiveMutation(
            'managed-directory-lock',
          ),
        stop: token => getOpenClawConfigSyncService().stopGatewayAfterExclusiveMutation(token),
        start: token => getOpenClawConfigSyncService().startGatewayAfterExclusiveMutation(token),
      },
    });
  }
  return openClawDirectoryOperations;
};

const getOptionalBundledPluginPolicies = (externalIds: readonly string[] | null) => ({
  // A configured path may shadow a staged plugin when its inventory is incomplete.
  ...(externalIds ? readBundledNativePluginPolicies(externalIds) : {}),
  ...getAppPlugins().getBundledNativePolicies(),
});

const getApplicationManagedPluginIds = (): string[] => {
  const installedIds = listInstalledOpenClawExtensionIds(getOpenClawEngineManager().getStateDir());
  const managed = listManagedOpenClawPluginIds(getOptionalBundledPluginPolicies(installedIds));
  const decision = getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.decision;
  let videoProviderId: string | undefined;
  try {
    videoProviderId = resolveNativeVideoSelection(
      getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.video,
    )?.providerId;
  } catch {
    /* Invalid draft settings do not change plugin ownership. */
  }
  return [
    ...managed,
    ...(isDecisionModelManaged(decision) ? [OpenClawExtensionId.TYPESAFE] : []),
    ...(videoProviderId ? [videoProviderId] : []),
  ];
};

const isProtectedExtensionLockProcess = (pid: number): boolean =>
  getOpenClawEngineManager().getGatewayProcessId() === pid ||
  app.getAppMetrics().some(metric => metric.pid === pid);

const getOpenClawExtensionImportService = (): OpenClawExtensionImportService => {
  openClawExtensionImportService ??= new OpenClawExtensionImportService({
    getOpenClawEngineManager,
    getManagedPluginIds: getApplicationManagedPluginIds,
    requiresHotToggle: id => getAppPlugins().isAppCompanion(id),
    getConnectedGatewayClient: () => getOpenClawRuntimeAdapter()?.getGatewayClient() ?? null,
    subscribeNativePluginChanges: notify => {
      const runtime = getOpenClawRuntimeAdapter();
      if (!runtime) return;
      const listener = ({ event }: { event: string }) => {
        if (event === 'plugins.changed' || event === 'config.changed') notify();
      };
      runtime.on('gatewayEvent', listener);
      return () => runtime.off('gatewayEvent', listener);
    },
    requestGateway: <T>(method: string, params?: unknown, options?: GatewayRequestOptions) =>
      getCoworkEngineService().requestGateway<T>(method, params, options),
    runConfigMutationExclusive: operation =>
      getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
    restartGatewayAfterMutation: (reason, options) =>
      getOpenClawConfigSyncService().restartGatewayAfterExclusiveMutation(reason, options),
    getNativeSkillIds: id => getAppPlugins().registry.nativePolicy(id).skills ?? [],
    directoryOperations: getOpenClawDirectoryOperations(),
    releaseInstallFileLocks: target => releaseExtensionInstallBlockingProcesses(target, isProtectedExtensionLockProcess),
    outboundHeaderPolicy: {
      inspectExtension: extensionRoot =>
        getOutboundHeaderPolicyService().inspectExtension(extensionRoot),
      reconcile: () => getOutboundHeaderPolicyService().reconcile(),
    },
  });
  return openClawExtensionImportService;
};

const forwardOpenClawStatus = (status: OpenClawEngineStatus): void => {
  const windows = BrowserWindow.getAllWindows();
  windows.forEach(win => {
    if (win.isDestroyed()) return;
    try {
      win.webContents.send('openclaw:engine:onProgress', status);
    } catch (error) {
      console.error('Failed to forward OpenClaw engine status:', error);
    }
  });
};

const bindOpenClawStatusForwarder = (): void => {
  if (openClawStatusForwarderBound) return;
  const manager = getOpenClawEngineManager();
  manager.on('status', status => {
    startupEnginePreparationController?.observe(status);
    forwardOpenClawStatus(status);
  });
  openClawStatusForwarderBound = true;
  forwardOpenClawStatus(manager.getStatus());
};

const bindOpenClawGatewayPortProxyBypass = (): void => {
  if (openClawGatewayPortProxyBypassBound) return;
  const manager = getOpenClawEngineManager();
  manager.setGatewayPortListener(port => {
    if (port) {
      const bypassEntries = [
        `127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`,
        `[::ffff:7f00:1]:${port}`, `0.0.0.0:${port}`,
      ];
      setProcessProxyRouting({
        bypassEntries,
        forcedBaseUrls: builtinModelForcedProxyBaseUrls,
      });
      getOutboundHeaderProxy().setProxyBypassEntries(bypassEntries);
      return;
    }
    setProcessProxyRouting({
      bypassEntries: [],
      forcedBaseUrls: builtinModelForcedProxyBaseUrls,
    });
    getOutboundHeaderProxy().setProxyBypassEntries([]);
  });
  openClawGatewayPortProxyBypassBound = true;
};

const getEngineNotReadyResponse = (status: OpenClawEngineStatus) => {
  const fallbackMessage = 'AI engine is initializing. Please try again in a moment.';
  return {
    success: false,
    code: ENGINE_NOT_READY_CODE,
    error: status.message || fallbackMessage,
    engineStatus: status,
  };
};

const prepareOpenClawExecution = async (
  options: { prepareComputerForSend?: boolean; userInitiated?: boolean } = {},
) => {
  bindOpenClawGatewayPortProxyBypass();
  return ensureExecutionReady({
    manager: getOpenClawEngineManager(),
    startWithPermissionPolicy: () =>
      getOpenClawConfigSyncService().startGatewayWithExecutionPolicy(options),
    verifyPermissionPolicy: () =>
      getOpenClawConfigSyncService().verifyExecutionPermissionPolicy(options),
  });
};

const ensureOpenClawRunningForCowork = (
  options: { prepareComputerForSend?: boolean; userInitiated?: boolean } = {},
): Promise<OpenClawEngineStatus> => {
  assertStorageExecutionAdmission();
  return startupEnginePreparationController
    ? startupEnginePreparationController.run(() => prepareOpenClawExecution(options))
    : prepareOpenClawExecution(options);
};

const getStartupEngineNotReadyResponse = () =>
  startupEnginePreparationController && !startupEnginePreparationController.isReady()
    ? getEngineNotReadyResponse({
        ...getOpenClawEngineManager().getStatus(),
        message: t('enginePreparationPending'),
      })
    : undefined;

const getCoworkStore = () => {
  if (!coworkStore) {
    const sqliteStore = getStore();
    coworkStore = new CoworkStore(sqliteStore.getDatabase(), agentId => {
      const engine = getOpenClawEngineManager();
      return isProjectedRuntimeAgent(engine.getConfigPath(), engine.getStateDir(), agentId);
    });
  }
  return coworkStore;
};

const getWindowsSandboxService = (): WindowsSandboxService => {
  if (!windowsSandboxService) {
    windowsSandboxService = new WindowsSandboxService();
  }
  return windowsSandboxService;
};

const getGroupStore = () => {
  if (!groupStore) {
    const sqliteStore = getStore();
    groupStore = new GroupStore(sqliteStore.getDatabase());
  }
  return groupStore;
};

const getOpenClawConfigSyncService = (): OpenClawConfigSyncService => {
  if (!openClawConfigSyncService) {
    openClawConfigSyncService = new OpenClawConfigSyncService({
      getCoworkStore,
      getAppPluginDefaults: getOptionalBundledPluginPolicies,
      getAppPluginEntries: () =>
        getAppPlugins().registry.projectNativeConfig(getCoworkStore().listAgents()),
      getAppPluginPolicy: () => getAppPlugins().registry.nativePolicy(),
      getOpenClawEngineManager,
      getMcpStore,
      getNativeMcpDataBindings: purpose => discoverNativeMcpDataBindings(getOpenClawEngineManager(), purpose),
      discoverPackageStdioMcpServers,
      getExtensionMcpServerNames: () =>
        discoverExtensionMcpOverrideNamesForConfigSync(
          getOpenClawEngineManager(),
          new Set(
            getMcpStore()
              .listServers()
              .map(server => server.name),
          ),
        ),
      getHookStore,
      disconnectGatewayClient: () => getCoworkEngineService().disconnectGatewayClient(),
      connectGatewayClient: () => getCoworkEngineService().connectGatewayClient(),
      requestGateway: (method, params, options) =>
        getCoworkEngineService().requestGateway(method, params, options),
      getGatewayClient: () => getOpenClawRuntimeAdapter()?.getGatewayClient() ?? null,
      getModelAuthSessionId: getActiveBuiltinModelCredentialSessionId,
      getModelAuthSessionOwnerId: getBuiltinModelCredentialSessionOwnerId,
      getBrowserMode: () =>
        normalizeBrowserMode(getStore().get<{ browserMode?: unknown }>('app_config')?.browserMode),
      getControlUiEnabled: () => {
        const config = getStore().get<AppConfigSettings>('app_config');
        return config?.developerMode === true && config.controlUiEnabled === true;
      },
      getDecisionModelCategory: () =>
        getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.decision,
      getEmbeddingModelCategory: () =>
        getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.embedding,
      getNativeVideoCategory: () =>
        getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.video,
      getSpeechModelSettings: () => {
        const config = getStore().get<AppConfigSettings>('app_config');
        return {
          extensions: config?.localSpeechExtensions,
          voice: config?.voice,
          recognitionModels: config?.onlineModelProviders?.['speech-recognition'],
          synthesisModels: config?.onlineModelProviders?.['speech-synthesis'],
          realtimeModels: config?.onlineModelProviders?.['realtime-voice'],
          language: config?.language === 'en' ? 'en' : 'zh',
        };
      },
      getLocalSttConfig: () => {
        const appConfig = getStore().get<AppConfigSettings>('app_config');
        return buildLocalSpeechExtensionSttConfig(
          appConfig?.localSpeechExtensions,
          appConfig?.language === 'en' ? 'en' : 'zh',
        );
      },
      getLocalTtsConfig: () =>
        buildManagedLocalTtsConfig(
          undefined,
          normalizeLocalSpeechSettings(getStore().get<AppConfigSettings>('app_config')?.voice),
        ),
      getLocalSpeechExtensionTtsConfig: () =>
        buildLocalSpeechExtensionTtsConfig(
          getStore().get<AppConfigSettings>('app_config')?.localSpeechExtensions,
        ),
      getSpeechOutputState: () => {
        const settings = normalizeLocalSpeechSettings(
          getStore().get<AppConfigSettings>('app_config')?.voice,
        );
        return { enabled: settings.outputEnabled, mode: settings.synthesisMode };
      },
      getWindowsSandboxStatus: () => getWindowsSandboxService().getStatus(),
      getWindowsSandboxEnvironment: () => getWindowsSandboxService().getGatewayEnvironment(),
    });
  }
  return openClawConfigSyncService;
};

const syncOpenClawConfig = (
  options: SyncOpenClawConfigOptions = { reason: 'unknown' },
) => getOpenClawConfigSyncService().syncConfig(options);

const getLocalSpeechModelService = (): LocalSpeechModelService => {
  if (!localSpeechModelService) {
    localSpeechModelService = new LocalSpeechModelService({
      userDataPath: app.getPath('userData'),
      fetch: (url, init) => session.defaultSession.fetch(url, init),
      notify: status => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send(LocalSpeechModelIpc.Changed, status);
        }
      },
      syncOpenClawConfig: async reason => {
        const result = await syncOpenClawConfig({ reason });
        if (!result.success) throw new Error(result.error || 'Failed to apply speech model.');
      },
    });
  }
  return localSpeechModelService;
};

const notifyModelChange = (
  channel: typeof BuiltinModelIpc.Changed | typeof OpenClawModelsIpc.Changed,
): void => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      continue;
    }
    try {
      window.webContents.send(channel);
    } catch (error) {
      writeBuiltinModelAuthDiagnostic('warn', BuiltinModelAuthDiagnosticEvent.NotificationFailed, {
        errorCode: getBuiltinModelAuthErrorCode(error),
      });
    }
  }
};

const notifyRuntimeModelsChanged = (): void => notifyModelChange(OpenClawModelsIpc.Changed);

const getBuiltinModelAuth = () => {
  if (builtinModelAuth) return builtinModelAuth;
  const userInfoPath = resolveOutboundHeaderUserInfoPath();
  const lifecycle = new BuiltinModelLifecycle({
    getStore,
    syncOpenClawConfig,
    reloadBuiltinModelCredential: () => getOpenClawConfigSyncService().reloadBuiltinModelCredential(),
    notifyCatalogChanged: () => notifyModelChange(BuiltinModelIpc.Changed),
    notifyRuntimeModelsChanged,
    scheduleCatalogRetry: () => monitor.scheduleCatalogRetry(),
  });
  const exchange = new BuiltinModelTokenExchange({
    userInfoPath,
    getConfig: getBuiltinModelAuthConfig,
    getDevelopmentApiKey: config => resolveBuiltinModelDevelopmentApiKey(config, app.isPackaged),
    fetch: (url, init, beforeDispatch) => mainProcessFetch(url, init, { maxResponseBytes: 32_768, beforeDispatch }),
    onInvalidated: () => revokeBuiltinCredentialFile(getOpenClawEngineManager().getStateDir()),
  });
  const coordinator = new BuiltinModelAuthCoordinator({
    exchange: () => exchange.refresh(),
    getActiveBinding: getActiveBuiltinModelCredentialBinding,
    publishCredential: binding => publishBuiltinCredentialFile(getOpenClawEngineManager().getStateDir(), binding),
    onBackgroundError: error => monitor.retryAfterError(error),
    onApplicationUnconfirmed: () => {
      if (getOpenClawEngineManager().getStatus().phase === EnginePhase.Running) {
        monitor.retryAfterError(undefined);
      }
    },
    needsCatalogRetry: () => lifecycle.needsCatalogRetry(),
    login: () => lifecycle.refreshAfterLogin(),
    rotate: () => lifecycle.refreshAfterCredentialRotation(),
    invalidate: () => {
      try {
        exchange.suspend();
      } finally {
        clearActiveBuiltinModelCredential();
      }
    },
    logout: () => lifecycle.refreshAfterLogout(),
  });
  const monitor = new BuiltinModelCredentialMonitor({
    userInfoPath,
    refresh: () => coordinator.refreshInBackground(),
    needsCatalogRetry: () => lifecycle.needsCatalogRetry(),
  });
  builtinModelAuth = { lifecycle, exchange, coordinator, monitor };
  return builtinModelAuth;
};

const refreshBuiltinModelCredentialFromLoginFile = async (refreshCatalog = false) => {
  const { coordinator, monitor } = getBuiltinModelAuth();
  try {
    return await coordinator.refresh(refreshCatalog);
  } catch (error) {
    if (requiresBuiltinModelUserAction(error)) throw error;
    monitor.retryAfterError(error);
    return null;
  }
};

const finishLoginSync = async (): Promise<boolean> => {
  getBuiltinModelAuth().exchange.resume();
  const credential = await refreshBuiltinModelCredentialFromLoginFile(true);
  userActivityService?.start();
  void userActivityService?.sync();
  return !BUILTIN_MODEL_PROVIDER_CONFIG.enabled || credential !== null;
};

// Authentication handlers should call these only after the Main process has
// committed the corresponding authenticated/logged-out state.
export const refreshAfterLogin = async (): Promise<void> => {
  updateOutboundHeaderUserInfoCache();
  await finishLoginSync();
};

export const refreshAfterLogout = (): Promise<void> => {
  userActivityService?.stop();
  updateOutboundHeaderUserInfoCache();
  invalidateOutboundCookieRefresh(OutboundCookieRefreshStatus.Unconfirmed);
  return getBuiltinModelAuth().coordinator.logout();
};

const getLoginService = (): LoginService => {
  loginService ??= new LoginService({
    store: new LoginUserInfoStore(resolveOutboundHeaderUserInfoPath()),
    adapter: createLoginSdkAdapter({ getParentWindow: () => mainWindow }),
    onLoginCommitted: finishLoginSync,
    onLogoutCommitted: refreshAfterLogout,
    waitForLogoutCatalog: () => getBuiltinModelAuth().lifecycle.waitForLogoutCatalog(),
    publishCommittedHeaders: (values, options) =>
      publishOutboundHeaderUserInfoCache(values, undefined, options),
    onCookieRefreshFailed: expectedBinding =>
      invalidateOutboundCookieRefresh(OutboundCookieRefreshStatus.Failed, expectedBinding),
    onStateChanged: state => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        try {
          mainWindow.webContents.send(AuthIpc.StateChanged, state);
        } catch {
          console.warn('[LoginService] Failed to notify the account view.');
        }
      }
    },
  });
  return loginService;
};

const getCoworkEngineService = (): CoworkEngineService => {
  if (!coworkEngineService) {
    coworkEngineService = new CoworkEngineService({
      getCoworkStore,
      getOpenClawEngineManager,
      fetchSessionTitle: mainProcessTitleFetch,
      getUserDataPath: () => app.getPath('userData'),
      onRuntimeCreated: runtime => {
        runtime.setExecutionSessionResolver(
          query => getAppPlugins().resolveExecutionSession(query),
          nativeId => getAppPlugins().isNativeOnlyExecutionSource(nativeId),
        );
        getAppPlugins().onExecutionSessionsChanged(metadataOnly => {
          void runtime.refreshExecutionSessionInteractions(metadataOnly).catch(() => {
            console.warn('[AppPlugins] Failed to refresh execution interactions.');
          });
        });
        const diagnostics = getSessionDiagnosticsService();
        runtime.on('gatewayEvent', event => {
          diagnostics.observe(event);
          if (event.event === 'config.changed' && runtime.getGatewayClient()) {
            notifyRuntimeModelsChanged();
          }
        });
        runtime.on('diagnosticCancellation', event => diagnostics.recordCancellation(event));
        runtime.on('diagnosticConnection', event => diagnostics.recordConnection(event));
        runtime.on('gatewayReady', () => {
          if (runtime.getGatewayClient()) notifyRuntimeModelsChanged();
        });
        runtime.on('gatewayDisconnected', notifyRuntimeModelsChanged);
      },
    });
  }
  return coworkEngineService;
};

const getCoworkEngineRouter = () => {
  return getCoworkEngineService().getRouter();
};

const getOpenClawRuntimeAdapter = () => {
  return coworkEngineService?.getRuntimeAdapter() ?? null;
};

const getNativeLanguageProviders = () => readNativeLanguageProviders(
  getOpenClawEngineManager().getConfigPath(),
  new Set(listConfiguredOpenClawProviderIds(getStore().get<AppConfigSettings>('app_config')?.providers)),
);

let sessionDiagnosticsService: SessionDiagnosticsService | undefined;
const getSessionDiagnosticsService = (): SessionDiagnosticsService => {
  sessionDiagnosticsService ??= new SessionDiagnosticsService({
    store: new SessionDiagnosticsStore(getStore().getDatabase()),
    hasSession: id => Boolean(getCoworkStore().getSession(id)),
    getSessionBinding: id => {
      const session = getCoworkStore().getSession(id);
      if (!session) return null;
      const externalKey = session.external?.sessionKey;
      if (externalKey && session.nativeSessionKey && externalKey !== session.nativeSessionKey)
        return null;
      const key =
        session.nativeSessionKey ||
        externalKey ||
        (session.external ? null : buildCoworkSessionKey(session.id, session.agentId));
      if (!key) return null;
      return {
        key,
        nativeSessionId:
          session.historyBinding?.sessionKey === key
            ? session.historyBinding.nativeSessionId
            : undefined,
      };
    },
    getExportSessionDetails: (id, runId) => {
      const store = getCoworkStore();
      const row = store.getSession(id);
      if (!row) return;
      const run = runId === undefined ? undefined : store.getSessionRun(runId);
      return {
        session: {
          title: row.title,
          cwd: row.cwd,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          status: row.status,
          executionMode: row.executionMode,
          source: row.source,
          externalOrigin: row.external?.origin,
          agentId: row.agentId,
          groupId: row.groupId,
          modelRef: row.modelRef,
        },
        groupName: row.groupId ? getGroupStore().getGroup(row.groupId)?.name : undefined,
        runModelRef: run?.sessionId === id ? run.modelRef : undefined,
      };
    },
    getPluginInventorySources: () => ({
      readExtensions: signal => {
        const stateDir = getOpenClawStateDirectory();
        return readDiagnosticNativeExtensions(
          {
            stateDir,
            configPath: path.join(stateDir, 'openclaw.json'),
            runtimeRoots: listOpenClawRuntimeRootCandidates(),
          },
          signal,
        );
      },
      readMcpServers: () => getMcpStore().listServers(),
      readSavedHooks: () => getHookStore().listHooks(),
      readAppPlugins: () => appPlugins?.snapshot(),
    }),
    getRuntime: getOpenClawRuntimeAdapter,
    getRuntimeArtifact: signal =>
      readDiagnosticRuntimeArtifact(openClawEngineManager?.getRuntimeRoot() ?? null, signal),
    logSources: {
      main: report => orderDiagnosticMainLogs(getRecentMainLogEntries(true), report),
      cowork: () => getRetainedLogPaths(path.join(app.getPath('userData'), 'logs'), LogKind.Cowork),
      gateway: () =>
        getRetainedLogPaths(
          path.join(app.getPath('userData'), 'openclaw', 'logs'),
          LogKind.Gateway,
        ),
    },
  });
  return sessionDiagnosticsService;
};

const notifyCoworkSessionsChanged = (): void => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('cowork:sessions:changed');
  }
};

const ensureAgentBridgeRunning = async (): Promise<void> => {
  if (agentBridgeServer?.running) return;
  if (agentBridgeStartPromise) return agentBridgeStartPromise;
  const candidate = new AgentBridgeServer({
    userDataPath: app.getPath('userData'),
    commandService: getAgentCommandService(),
  });
  agentBridgeStartPromise = candidate
    .start()
    .then(() => {
      agentBridgeServer = candidate;
    })
    .finally(() => {
      agentBridgeStartPromise = null;
    });
  return agentBridgeStartPromise;
};

const getAgentCliIntegrationService = (): AgentCliIntegrationService => {
  agentCliIntegrationService ??= new AgentCliIntegrationService({
    getBridgeState: () => ({
      running: agentBridgeServer?.running === true,
      activeTaskCount: agentCommandService?.activeTaskCount ?? 0,
    }),
    getGatewayPhase: () => getOpenClawEngineManager().getStatus().phase,
    prepareLauncher: () => {
      if (process.platform === 'win32')
        return ensureAgentCliCommandLauncher({
          targetPath: app.isPackaged
            ? resolvePackagedAgentCliExecutable(process.execPath)
            : resolveDevelopmentAgentCliExecutable(
                app.getAppPath(),
                process.env.JUSTDO_DEV_USER_DATA_DIR,
              ),
        });
      return ensureAgentCliCommandLauncher({
        profileDirectory: app.getPath('userData'),
        targetPath: app.isPackaged
          ? resolvePackagedAgentCliTargetPath(process.execPath)
          : process.execPath,
        targetArgs: buildAgentCliBridgeArguments(
          app.getPath('userData'),
          app.isPackaged ? undefined : app.getAppPath(),
        ),
      });
    },
  });
  return agentCliIntegrationService;
};

const getExternalClientBackend = (): ExternalAgentBackendFactory => {
  externalClientBackend ??= new ExternalAgentBackendFactory({
    getCoworkStore,
    getExternalSessionStore: () => {
      cliExternalSessionStore ??= new ExternalSessionStore(getStore().getDatabase());
      return cliExternalSessionStore;
    },
    getModels: () => getExternalAgentModelCatalog(resolveDefaultAgentModelRef()),
    onSessionsChanged: notifyCoworkSessionsChanged,
    readHistory: createExternalAgentHistoryReader(getOpenClawRuntimeAdapter),
    goalOperations: createExternalAgentGoalOperations({
      getRouter: getCoworkEngineRouter,
      getRuntime: getOpenClawRuntimeAdapter,
      ensureReady: ensureOpenClawRunningForCowork,
      onGoalChanged: (sessionId, goal, activated) =>
        getOpenClawRuntimeAdapter()?.synchronizeExternalGoal(sessionId, goal, activated),
    }),
    execute: createExternalAgentExecution({
      getStore: getCoworkStore,
      getRouter: getCoworkEngineRouter,
      getRuntime: getOpenClawRuntimeAdapter,
      ensureReady: ensureOpenClawRunningForCowork,
    }),
  });
  return externalClientBackend;
};

const getAppServerSessionManager = (): AppServerSessionManager => {
  appServerSessionManager ??= new AppServerSessionManager({
    backend: getExternalClientBackend(),
    createResources: () => new ExternalAgentResources(getOpenClawRuntimeAdapter),
    getHome: () => path.join(app.getPath('userData'), 'app-server'),
  });
  return appServerSessionManager;
};

const getAgentCommandService = (): AgentCommandService => {
  agentCommandService ??= new AgentCommandService({
    backend: getExternalClientBackend(),
    createResources: () => new ExternalAgentResources(getOpenClawRuntimeAdapter),
    getStatus: () => getAgentCliIntegrationService().getStatus(),
    appServerSessions: getAppServerSessionManager(),
  });
  return agentCommandService;
};

const getAppServerIntegrationService = (): AppServerIntegrationService => {
  appServerIntegrationService ??= new AppServerIntegrationService({
    sessionManager: getAppServerSessionManager(),
    getDefaultCwd: () => getCoworkStore().getConfig().workingDirectory,
    getReservedPort: () => getOpenClawEngineManager().getConfiguredGatewayPort(),
    settings: new AppServerSettingsStore(app.getPath('userData')),
  });
  return appServerIntegrationService;
};

const getOpenClawSkillFiles = () => {
  if (!openClawSkillFileService) {
    openClawSkillFileService = new OpenClawSkillFileService({
      getOpenClawEngineManager,
      directoryOperations: getOpenClawDirectoryOperations(),
      runConfigMutationExclusive: operation =>
        getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
    });
  }
  return openClawSkillFileService;
};

const getMcpServices = (): McpServices => {
  if (!mcpServices) {
    mcpServices = new McpServices({
      getManager: getOpenClawEngineManager,
      getDatabase: () => getStore().getDatabase(),
    });
  }
  return mcpServices;
};

const getMcpStore = () => {
  return getMcpServices().getStore();
};

const getOpenClawHookServices = (): OpenClawHookServices => {
  if (!openClawHookServices) {
    openClawHookServices = new OpenClawHookServices({
      getDatabase: () => getStore().getDatabase(),
      syncOpenClawConfig,
    });
  }
  return openClawHookServices;
};

const getHookStore = () => {
  return getOpenClawHookServices().getStore();
};

const syncHookConfig = (): Promise<{ hooks: number; error?: string }> => {
  return getOpenClawHookServices().syncConfig();
};

const probeMcpServer = (id: string) => {
  return getMcpServices().probeServer(id);
};

const readMcpResource = (id: string, uri: string) => {
  return getMcpServices().readResource(id, uri);
};

// 获取正确的预加载脚本路径
const PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'preload.js')
  : path.join(__dirname, '../dist-electron/preload.js');
const IMAGE_PREVIEW_PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'imagePreviewPreload.js')
  : path.join(__dirname, '../dist-electron/imagePreviewPreload.js');
const MEDIA_PLAYBACK_PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'mediaPlaybackPreload.js')
  : path.join(__dirname, '../dist-electron/mediaPlaybackPreload.js');
const BROWSER_GUEST_PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'browserGuestPreload.js')
  : path.join(__dirname, '../dist-electron/browserGuestPreload.js');
const WIDGET_VIEWER_PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'widgetViewerPreload.js')
  : path.join(__dirname, '../dist-electron/widgetViewerPreload.js');
const WEBPAGE_EMBED_PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'webpageEmbedPreload.js')
  : path.join(__dirname, '../dist-electron/webpageEmbedPreload.js');

// 获取应用图标路径（Windows 使用 .ico，其他平台使用 .png）
const getAppIconPath = (): string | undefined => {
  if (process.platform !== 'win32' && process.platform !== 'linux') return undefined;
  const basePath = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.join(__dirname, '..', 'resources', 'icons', 'tray');
  return process.platform === 'win32'
    ? path.join(basePath, 'tray-icon.ico')
    : path.join(basePath, 'tray-icon.png');
};

// 保存对主窗口的引用
let mainWindow: BrowserWindow | null = null;
let storageDirectoryController: ReturnType<typeof registerStorageDirectoryHandlers> | undefined;
let disposeComputerOverlay: (() => void) | undefined;
const browserAgentBridge = new BrowserAgentBridge(
  (channel, payload) => {
    if (!mainWindow?.isDestroyed() && !mainWindow?.webContents.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  },
  webContentsId => mainWindow?.webContents.id === webContentsId,
  sessionId => getCoworkStore().getSession(sessionId)?.cwd ?? null,
  true,
  isWorkspaceBrowserHost,
  () => getStore().get<AppConfigSettings>('app_config')?.browserTabLimit,
  undefined,
  {
    homeWorkspace: () => getCoworkStore().getConfig().workingDirectory || null,
    getBinding: recordingId => getStore().get(`browser_recording_workspace:${recordingId}`),
    setBinding: (recordingId, binding) => {
      getStore().set(`browser_recording_workspace:${recordingId}`, binding);
    },
    getLegacyRecordingId: identity => getStore().get<string>(`browser_recording_import:${identity}`),
    setLegacyRecordingId: (identity, recordingId) => {
      getStore().set(`browser_recording_import:${identity}`, recordingId);
    },
    getInterruptedRecordingId: sessionId => getStore().get<string>(`browser_recording_interrupted:${sessionId}`),
    setInterruptedRecordingId: (sessionId, recordingId) => {
      getStore().set(`browser_recording_interrupted:${sessionId}`, recordingId ?? '');
    },
  },
);
let browserControlGatewayBridge: BrowserControlGatewayBridge | null = null;
const chromeExtensionRelay = new ChromeExtensionRelay(() =>
  getOpenClawEngineManager().buildCliEnvironment(),
);
const dailyChromeBrowser = new DailyChromeBrowser({
  resolveRuntime: async () => {
    const runtime = getOpenClawEngineManager().getRuntimeRoot();
    if (!runtime) throw new Error('The bundled Chrome DevTools MCP is unavailable.');
    return {
      nodePath: getElectronNodeRuntimePath(),
      entryPath: path.join(runtime, 'node_modules', 'chrome-devtools-mcp', 'build', 'src', 'bin', 'chrome-devtools-mcp.js'),
    };
  },
});

const bindBrowserControlGateway = (): void => {
  if (browserControlGatewayBridge) return;
  const runtimeAdapter = getOpenClawRuntimeAdapter();
  if (!runtimeAdapter) {
    throw new Error('OpenClaw runtime adapter was not initialized with the Cowork router.');
  }
  const bridge = new BrowserControlGatewayBridge({
    getDesktopSession: sessionKey => resolveBrowserDesktopSession(getCoworkStore(), sessionKey),
    resolveExecutionSession: query => getAppPlugins().resolveExecutionSession(query),
    isNativeOnlyExecutionSource: nativeId => getAppPlugins().isNativeOnlyExecutionSource(nativeId),
    isExecutionSourceCurrent: (pluginId, epoch) =>
      getAppPlugins()
        .snapshot()
        .some(
          plugin => plugin.id === pluginId && plugin.epoch === epoch && plugin.state === 'active',
        ),
    getScheduledTask: jobId => getCronJobService().getJob(jobId),
    execute: (sessionKey, command, signal, scope) =>
      browserAgentBridge.executeCommand(sessionKey, command, signal, scope),
    launchChrome: launchOrFocusChrome,
    getDesktopGatewayDeviceId: () =>
      readGatewayRendererDeviceId(getStore().get(GATEWAY_RENDERER_DEVICE_IDENTITY_KEY)),
    isDesktopEmbeddedBrowserEnabled: () => {
      const config = getStore().get<AppConfigSettings>('app_config');
      return resolveBrowserDefaultTarget(config?.browserDefaultTarget, config?.browserMode) ===
        BrowserLinkTarget.Embedded;
    },
    getSidePanelExecution: run => chromeExtensionChatServer?.resolveBrowserTurn(run),
    claimDesktopChrome: async (threadId, runId, signal) => {
      const createDailyTarget = (): ChromeBrowserTarget => ({
        execute: (command, operationSignal) => dailyChromeBrowser.runCommand(command, { runId }, operationSignal),
        close: () => dailyChromeBrowser.closeRun(runId),
      });
      const target = await chromeExtensionChatServer?.claimDesktopBrowser(threadId, signal, createDailyTarget);
      signal.throwIfAborted();
      return target ?? createDailyTarget();
    },
    releaseScope: (sessionId, closePages) =>
      browserAgentBridge.releaseExecutionScope(sessionId, closePages),
    revokeAll: () => browserAgentBridge.revokeBackgroundPages(),
    resolve: (requestId, response) =>
      runtimeAdapter.requestGateway(BROWSER_CONTROL_RESOLVE_METHOD, { requestId, ...response }),
  });
  runtimeAdapter.on('gatewayEvent', event => bridge.handleEvent(event));
  runtimeAdapter.on('gatewayDisconnected', () => {
    bridge.revoke();
    chromeExtensionChatServer?.revokeBrowserTurns();
  });
  runtimeAdapter.on('sessionDeleted', sessionId => bridge.deleteSession(sessionId));
  getAppPlugins().onExecutionSessionsChanged(metadataOnly => {
    void bridge.reconcileOwners(metadataOnly).catch(() => {
      console.warn('[BrowserControlGatewayBridge] Failed to reconcile execution owners.');
    });
  });
  browserControlGatewayBridge = bridge;
};

let lastReloadAt = 0;
const MIN_RELOAD_INTERVAL_MS = 5000;
const APP_UPDATE_CHECK_FREQUENCY_KEY = 'app_update_check_frequency';
const APP_UPDATE_LAST_AUTOMATIC_CHECK_AT_KEY = 'app_update_last_automatic_check_at';
type AppConfigSettings = {
  api?: unknown;
  developerMode?: unknown;
  controlUiEnabled?: unknown;
  browserMode?: unknown;
  browserDefaultTarget?: unknown;
  browserTabLimit?: unknown;
  browserDownloadDirectory?: unknown;
  browserAskDownloadLocation?: unknown;
  model?: unknown;
  theme?: string;
  language?: string;
  useSystemProxy?: boolean;
  proxy?: Partial<ProxySettings>;
  browserProxy?: Partial<ProxySettings>;
  providers?: unknown;
  onlineModelProviders?: {
    decision?: unknown;
    embedding?: unknown;
    video?: unknown;
    'speech-recognition'?: unknown;
    'speech-synthesis'?: unknown;
    'realtime-voice'?: unknown;
  };
  voice?: unknown;
  localSpeechExtensions?: unknown;
  shortcuts?: unknown;
  globalShortcuts?: unknown;
};

const resolveThemeFromConfig = (config?: AppConfigSettings): 'light' | 'dark' => {
  if (config?.theme === 'dark') {
    return 'dark';
  }
  if (config?.theme === 'light') {
    return 'light';
  }
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
};

const getInitialTheme = (): 'light' | 'dark' => {
  const config = getStore().get<AppConfigSettings>('app_config');
  return resolveThemeFromConfig(config);
};

const getTitleBarOverlayOptions = () => {
  const config = getStore().get<AppConfigSettings>('app_config');
  const theme = resolveThemeFromConfig(config);
  return {
    color: TITLEBAR_COLORS[theme].color,
    symbolColor: TITLEBAR_COLORS[theme].symbolColor,
    height: TITLEBAR_HEIGHT,
  };
};

const updateTitleBarOverlay = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!isMac && !isWindows) {
    mainWindow.setTitleBarOverlay(getTitleBarOverlayOptions());
  }
  // Also update the window background color to match the theme
  const config = getStore().get<AppConfigSettings>('app_config');
  const theme = resolveThemeFromConfig(config);
  mainWindow.setBackgroundColor(theme === 'dark' ? '#0F1117' : '#F8F9FB');
  getWorkspaceWindowManager(mainWindow.webContents.id)?.updateAppearance();
};

const emitWindowState = (window = mainWindow) => {
  if (!window || window.isDestroyed()) return;
  if (window.webContents.isDestroyed()) return;
  window.webContents.send('window:state-changed', {
    isMaximized: window.isMaximized(),
    isFullscreen: window.isFullScreen(),
    isFocused: window.isFocused(),
  });
};

const showSystemMenu = (position?: { x?: number; y?: number }, targetWindow = mainWindow) => {
  if (!isWindows) return;
  if (!targetWindow || targetWindow.isDestroyed()) return;

  const window = targetWindow;
  const isMaximized = window.isMaximized();
  const menu = Menu.buildFromTemplate([
    { label: t('windowRestore'), enabled: isMaximized, click: () => window.restore() },
    { label: t('windowMinimize'), click: () => window.minimize() },
    { label: t('windowMaximize'), enabled: !isMaximized, click: () => window.maximize() },
    { type: 'separator' },
    { label: t('windowClose'), click: () => window.close() },
  ]);

  menu.popup({
    window,
    x: Math.max(0, Math.round(position?.x ?? 0)),
    y: Math.max(0, Math.round(position?.y ?? 0)),
  });
};

const scheduleReload = (reason: string, webContents?: WebContents) => {
  const target = webContents ?? mainWindow?.webContents;
  if (!target || target.isDestroyed() || isLoadingPackagedRenderer(target)) {
    return;
  }
  const now = Date.now();
  if (now - lastReloadAt < MIN_RELOAD_INTERVAL_MS) {
    console.warn(`Skipping reload (${reason}); last reload was ${now - lastReloadAt}ms ago.`);
    return;
  }
  lastReloadAt = now;
  console.warn(`Reloading window due to ${reason}`);
  target.reloadIgnoringCache();
};

// Bridge subprocesses never join the UI singleton.
const gotTheLock = agentBridgeArgv ? true : app.hasSingleInstanceLock() || app.requestSingleInstanceLock();

if (agentBridgeArgv) {
  void (async () => {
    let code = 70;
    try {
      code = await runAgentBridgeClient(app.getPath('userData'), agentBridgeArgv);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${message}\n`);
    } finally {
      process.exitCode = code;
      setImmediate(() => app.exit(code));
    }
  })();
} else if (!gotTheLock) {
  if (isDev && !app.isPackaged) {
    console.warn(
      '[Main] Another application instance is already running. Quit it from the tray and restart this command to keep development logs in this terminal.',
    );
  }
  app.quit();
} else if (process.argv.includes(INSTALLER_QUIT_SWITCH)) {
  // Older installers may still launch the control switch. With no incumbent,
  // this request must exit instead of initializing a new application/profile.
  app.exit(0);
} else {
  const releaseRuntimeDevLease = acquireOpenClawRuntimeDevLease({
    appPath: app.getAppPath(),
    isPackaged: app.isPackaged,
  });
  process.once('exit', releaseRuntimeDevLease);

  const restartGatewayForProxyChange = (): void => {
    const manager = getOpenClawEngineManager();
    const phase = manager.getStatus().phase;
    if (phase !== 'running' && phase !== 'starting') return;
    void getOpenClawConfigSyncService()
      .restartGatewayWhenIdle('proxy-change')
      .catch(async error => {
        console.error('[OpenClaw] Failed to restart Gateway after proxy change:', error);
        await manager.stopGateway().catch(stopError => {
          console.error('[OpenClaw] Failed to stop Gateway after runtime adapter reconnect failure:', stopError);
        });
      });
  };
  registerStoreHandlers({
    getStore,
    getExternalProviderIds: () => getNativeLanguageProviders().keys(),
    onAppConfigChanged: async (nextConfig, previousConfig, context) => {
      advanceSpeechConfigurationRevision(nextConfig, previousConfig);
      if (
        getOpenClawAppConfigSignature(nextConfig) === getOpenClawAppConfigSignature(previousConfig)
      ) {
        return;
      }
      const syncResult = await syncOpenClawConfig({
        reason: 'app-config-change',
        ...(context?.rollback ? { restoreDecisionModelSnapshot: true } : {}),
        modelCatalogAdditions: context?.rollback ? undefined : getLanguageModelCatalogAdditions(previousConfig, nextConfig),
        retiredProviderIds: listRetiredOpenClawProviderIds(
          (previousConfig as AppConfigSettings | undefined)?.providers,
          (nextConfig as AppConfigSettings | undefined)?.providers,
        ),
      });
      if (!syncResult.success) {
        console.error(
          '[OpenClaw] Failed to sync config after app_config update:',
          syncResult.error,
        );
        throw new Error(syncResult.error || 'Failed to apply OpenClaw configuration.');
      }
    },
    refreshBuiltinModels: async () => {
      const appConfig = getStore().get<{
        providers?: Record<string, unknown>;
      }>('app_config');
      if (!appConfig?.providers?.[ProviderName.BuiltinModels]) {
        console.warn(
          '[BuiltinModelLifecycle] Ignoring manual refresh because built-in model access is disabled.',
        );
        return false;
      }
      return (await refreshBuiltinModelCredentialFromLoginFile(true)) !== null;
    },
  });

  registerNetworkHandlers({
    getMainWindow: () => mainWindow,
    renewBuiltinModelCredential: async () => {
      const { coordinator, monitor } = getBuiltinModelAuth();
      try {
        await coordinator.refreshInBackground();
      } catch (error) {
        monitor.retryAfterError(error);
        throw error;
      }
    },
    hasBuiltinModel: (modelId, kind) => {
      const config = getStore().get<{ providers?: Record<string, {
        models?: { id: string }[];
        embeddingModels?: { id: string }[];
      }> }>('app_config');
      const builtin = config?.providers?.[ProviderName.BuiltinModels];
      const models = kind === 'embedding' ? builtin?.embeddingModels : builtin?.models;
      return Array.isArray(models) && models.some(model => model?.id === modelId);
    },
  });
  registerLogHandlers();
  const isStorageMaintenanceReady = () => {
    if (!startupHistoryAdmissionReady || appShutdown.isQuitting() || isStorageExecutionFrozen())
      return false;
    try {
      const bootstrap = getStorageBootstrapContext()?.bootstrapRoot;
      const relocation = bootstrap ? readRelocationJournal(bootstrap) : null;
      if (relocation && relocation.stage !== RelocationStage.Activated &&
          relocation.stage !== RelocationStage.Cancelled) return false;
      return true;
    } catch {
      return false;
    }
  };
  storageDirectoryController = registerStorageDirectoryHandlers({
    getMainWindow: () => mainWindow,
    isCacheReady: isStorageMaintenanceReady,
    isReady: root => {
      if (!isStorageMaintenanceReady()) return false;
      try {
        return !getCoworkStore().listReferencedWorkspaceDirectories().some(directory =>
          isUpgradeBackupWorkingDirectory(root, directory),
        );
      } catch {
        return false;
      }
    },
  });
  registerAgentCliIntegrationHandlers({
    getService: getAgentCliIntegrationService,
    getMainWindow: () => mainWindow,
  });
  registerAppServerIntegrationHandlers({
    getService: getAppServerIntegrationService,
    getMainWindow: () => mainWindow,
    isQuitting: () => appShutdown.isQuitting(),
  });
  registerBrowserHandlers({ testDailyChrome: () => dailyChromeBrowser.testConnection() });
  registerChromeHandlers({
    testExtensionConnection: async () => chromeExtensionChatServer?.hasConnectedBrowserRelay()
      ? { success: true }
      : { success: false, errorCode: 'extension-not-connected' },
    pairExtension: () => chromeExtensionRelay.pair(),
  });
  browserAgentBridge.registerIpc();

  registerAppHandlers({
    getStore,
    getPreventSleepBlockerId: () => preventSleepBlockerId,
    setPreventSleepBlockerId: blockerId => {
      preventSleepBlockerId = blockerId;
    },
  });
  registerAuthHandlers({ getService: getLoginService, getMainWindow: () => mainWindow });
  registerMemoryManagementHandlers({
    getMainWindow: () => mainWindow,
    getManager: () => openClawEngineManager ?? null,
    isQuitting: () => appShutdown.isQuitting(),
  });
  registerServiceDiagnosticsHandlers({
    getMainWindow: () => mainWindow,
    isQuitting: () => appShutdown.isQuitting(),
    testJwt: async signal => {
      if (!BUILTIN_MODEL_PROVIDER_CONFIG.enabled) {
        return { status: ServiceDiagnosticStatus.Skipped, reason: 'provider-disabled' };
      }
      return getBuiltinModelAuth().exchange.testExchange(signal);
    },
    testLiteLlm: testBuiltinModelConnection,
    reportActivity: async signal => {
      if (userActivityService) return userActivityService.reportNow(signal);
      if (!ACTIVITY_REPORTING_CONFIG.enabled) {
        return { status: ServiceDiagnosticStatus.Skipped, reason: 'reporting-disabled' };
      }
      if (!BUILTIN_MODEL_PROVIDER_CONFIG.enabled) {
        return { status: ServiceDiagnosticStatus.Skipped, reason: 'provider-disabled' };
      }
      return { status: ServiceDiagnosticStatus.Skipped, reason: 'not-ready' };
    },
  });
  registerWindowHandlers({
    getMainWindow: () => mainWindow,
    showSystemMenu,
  });
  registerWorkspaceWindowHandlers();
  registerImagePreviewHandlers({
    devServerUrl,
    getIconPath: getAppIconPath,
    getMainWindow: () => mainWindow,
    isDev,
    preloadPath: IMAGE_PREVIEW_PRELOAD_PATH,
  });

  registerOpenClawHistoryHandlers({
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
  });
  registerComputerControlHandlers({
    getRuntimeRoot: () => getOpenClawEngineManager().getRuntimeRoot(),
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
    runConfigMutationExclusive: operation =>
      getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
  });
  registerLocalTtsHandlers();
  registerOpenClawUsageHandlers({ getRuntime: getOpenClawRuntimeAdapter });
  registerOpenClawWorkboardHandlers({ getRuntime: getOpenClawRuntimeAdapter });
  registerOpenClawApprovalHandlers({ getRuntime: getOpenClawRuntimeAdapter });
  registerOpenClawMemoryHandlers({
    isAgentAvailable: agentId => {
      const agent = getCoworkStore().getAgent(agentId);
      return Boolean(agent && !agent.deletedAt);
    },
    getManager: getOpenClawEngineManager,
    getConnectedGatewayClient: () => getOpenClawRuntimeAdapter()?.getGatewayClient() ?? null,
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
  });
  registerOpenClawModelHandlers({
    getRuntime: getOpenClawRuntimeAdapter,
    getNativeLanguageProviders,
  });
  registerOnlineAsrHandlers({
    getRuntime: getOpenClawRuntimeAdapter,
    getSettings: () =>
      normalizeLocalSpeechSettings(getStore().get<AppConfigSettings>('app_config')?.voice),
    getModelCategory: () =>
      getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.['speech-recognition'],
    getStateDir: () => getOpenClawEngineManager().getStateDir(),
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
    runConfigMutationExclusive: operation =>
      getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
  });
  registerOnlineTtsHandlers({
    getSettings: () =>
      normalizeLocalSpeechSettings(getStore().get<AppConfigSettings>('app_config')?.voice),
    getRuntime: getOpenClawRuntimeAdapter,
    getModelCategory: () =>
      getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.['speech-synthesis'],
    getStateDir: () => getOpenClawEngineManager().getStateDir(),
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
    runConfigMutationExclusive: operation =>
      getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
  });
  registerRecordedOnlineAsrHandlers({
    getSettings: () =>
      normalizeLocalSpeechSettings(getStore().get<AppConfigSettings>('app_config')?.voice),
    getModelCategory: () =>
      getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.['speech-recognition'],
  });
  registerRealtimeVoiceHandlers({
    getRuntime: getOpenClawRuntimeAdapter,
    getSettings: () =>
      normalizeLocalSpeechSettings(getStore().get<AppConfigSettings>('app_config')?.voice),
    getModelCategory: () =>
      getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.['realtime-voice'],
    getSessionIdentity: id => {
      const session = getCoworkStore().getSession(id);
      if (!session || session.external || session.source || session.branchCreationPending)
        return null;
      return JSON.stringify([
        session.agentId,
        session.nativeSessionKey,
        session.historyBinding,
        session.cwd,
        session.executionMode,
        session.permissionMode,
        session.activeSkillIds,
      ]);
    },
    runConfigMutationExclusive: operation =>
      getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
  });
  registerSpeechSynthesisHandlers({
    getModelCategory: () =>
      getStore().get<AppConfigSettings>('app_config')?.onlineModelProviders?.['speech-synthesis'],
    getSettings: () =>
      normalizeLocalSpeechSettings(getStore().get<AppConfigSettings>('app_config')?.voice),
    requestGateway: (method, params, options) =>
      getCoworkEngineService().requestGateway(method, params, options),
  });
  registerMediaGenerationModelHandlers({
    getRuntime: getOpenClawRuntimeAdapter,
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
    runConfigMutationExclusive: operation =>
      getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
  });

  registerSlashCommandHandlers({
    getGatewayClient: () => getOpenClawRuntimeAdapter()?.getGatewayClient() ?? null,
    policies: [justDoSlashCommandPolicy],
  });
  const skillWorkshopService = new SkillWorkshopService(
    <T>(method: string, params?: unknown, options?: GatewayRequestOptions) =>
      getCoworkEngineService().requestGateway<T>(method, params, options),
    () => {
      const adapter = getOpenClawRuntimeAdapter();
      const client = adapter?.getGatewayClient();
      if (!adapter || !client) return undefined;
      const generation = adapter.getGatewayClientGeneration();
      return () => getOpenClawRuntimeAdapter() === adapter &&
        adapter.getGatewayClient() === client && adapter.getGatewayClientGeneration() === generation;
    },
  );
  registerSkillWorkshopHandlers(skillWorkshopService);
  registerSkillHandlers({
    skillService: openClawSkillService,
    skillFileService: getOpenClawSkillFiles(),
    installationService: pluginInstallationService,
    getOpenClawEngineManager,
    onMarketplacePluginDeleted: (kind, runtimeId, installPath) =>
      pluginManager.forgetMarketplaceInstallation(kind, runtimeId, installPath),
  });
  const fileLockRecovery = createExtensionFileLockRecovery({
    isApplicationFrame: event =>
      !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents &&
      event.senderFrame === event.sender.mainFrame,
    isProtectedProcess: isProtectedExtensionLockProcess,
  });
  registerMarketplaceHandlers(pluginManager, fileLockRecovery);
  registerExtensionHandlers({
    fileLockRecovery,
    mutateAppPlugin: (id, enabled, operation) => getAppPlugins().mutate(id, enabled, operation),
    withExtensionPackageMutation: operation =>
      getAppPlugins().withExtensionPackageMutation(operation),
    approveInstalledAppPackage: input => getAppPlugins().approveInstalledPackage(input),
    syncNativeMcpData: isCurrent =>
      getOpenClawConfigSyncService().syncNativeMcpDataAfterMutation(isCurrent),
    extensionImportService: getOpenClawExtensionImportService(),
    installationService: pluginInstallationService,
    onMarketplacePluginDeleted: (kind, runtimeId) =>
      pluginManager.forgetMarketplaceInstallation(kind, runtimeId),
  });
  registerHookHandlers({
    getStore: getHookStore,
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
    requestConnectedGateway: <T>(method: string, params?: unknown, options?: GatewayRequestOptions) => {
      const client = getOpenClawRuntimeAdapter()?.getGatewayClient();
      return client
        ? client.request<T>(method, params, options)
        : Promise.reject(new Error('Gateway not connected'));
    },
    syncConfig: syncHookConfig,
    runConfigMutationExclusive: operation =>
      getOpenClawConfigSyncService().runConfigMutationExclusive(({ syncConfig }) =>
        operation(() => getOpenClawHookServices().syncConfigAfterExclusiveMutation(syncConfig)),
      ),
    installationService: pluginInstallationService,
  });

  registerEngineDiagnosticsHandlers({
    getMainWindow: () => mainWindow,
    getDiagnosticContext: id => id
      ? getOpenClawEngineManager().getDiagnosticContext(id)
      : getOpenClawEngineManager().getDiagnosticContext(),
    collect: createEngineDiagnosticsCollector({
      getManager: getOpenClawEngineManager,
      getGatewayClient: () => getOpenClawRuntimeAdapter()?.getGatewayClient() ?? null,
    }),
  });
  registerManagedMediaPlaybackHandlers({
    getMainWindow: () => mainWindow,
    getManager: getOpenClawEngineManager,
  });
  registerManagedMediaDownloadHandler({
    getMainWindow: () => mainWindow,
    getManager: getOpenClawEngineManager,
  });
  registerOpenClawEngineHandlers({
    ensureEngineRunning: ensureOpenClawRunningForCowork,
    runConfigMutationExclusive: operation =>
      getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
    getManager: getOpenClawEngineManager,
    getCoworkStore,
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
    reconnectGatewayClient: () => getCoworkEngineService().reconnectGatewayClient(),
  });

  registerMcpHandlers({
    getStore: getMcpStore,
    getMainWindow: () => mainWindow,
    getManagedPluginIds: getApplicationManagedPluginIds,
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
    runConfigMutationExclusive: operation =>
      getOpenClawConfigSyncService().runConfigMutationExclusive(({ syncConfig }) =>
        operation((retiredMcpServerNames, context, preservedMcpServerNames, mcpDisabledMarkerChange) =>
          syncMcpConfigAfterMutation(
            options => syncConfig({ ...options, retiredMcpServerNames, preservedMcpServerNames, mcpDisabledMarkerChange }),
            () => getMcpStore().getEnabledServers().length,
            context,
          ),
        ),
      ),
    probeServer: probeMcpServer,
    readResource: readMcpResource,
    listExtensionServers: () => discoverExtensionMcpServers(getOpenClawEngineManager()),
    readExtensionDefinition: id => getMcpServices().readExtensionDefinition(id),
    getNativeMcpServerNames: strict =>
      readNativeMcpServerNames(getOpenClawEngineManager().getConfigPath(), strict),
    getNativeDisabledMcpServerNames: () => readNativeDisabledMcpServerNames(getOpenClawEngineManager().getConfigPath()),
    discoverExternalServers: async () => {
      const manager = getOpenClawEngineManager();
      const configPath = manager.getConfigPath();
      const extensionNames = await discoverExtensionMcpOverrideNames(
        manager,
        new Set(
          getMcpStore()
            .listServers()
            .map(server => server.name),
        ),
      );
      const discovered = discoverOpenClawManagedMcpServers(
        configPath,
        getMcpStore(),
        new Set([...extensionNames, ...ownedNativeMcpDataServerNames(configPath, manager.getStateDir())]),
      );
      if (discovered > 0) {
        console.log(`[OpenClawMcp] discovered ${discovered} externally installed server(s)`);
      }
    },
    installationService: pluginInstallationService,
    onMarketplacePluginDeleted: (kind, runtimeId) =>
      pluginManager.forgetMarketplaceInstallation(kind, runtimeId),
  });

  const sessionPermissionModeCoordinator = new SessionPermissionModeCoordinator({
    getCoworkStore,
    isSessionActive: sessionId => getCoworkEngineRouter().isSessionActive(sessionId),
    prepareSession: async options => {
      await getCoworkEngineRouter().prepareSession(options.sessionId, options);
    },
  });
  const applyDeferredSessionPermissionMode = (sessionId: string): void => {
    void sessionPermissionModeCoordinator
      .applyPendingSessionMode(sessionId)
      .then(result => {
        if (!result.success || result.deferred) {
          const errorSuffix = 'error' in result ? `: ${result.error}` : '.';
          console.warn(
            `[OpenClaw] Failed to apply the deferred permission mode for session ${sessionId}${errorSuffix}`,
          );
        }
      })
      .catch(error => {
        console.warn(
          `[OpenClaw] Failed to read the deferred permission mode for session ${sessionId}: ${String(error)}`,
        );
      });
  };
  let sessionPermissionModeRuntimeBound = false;
  const bindSessionPermissionModeRuntime = (): void => {
    if (sessionPermissionModeRuntimeBound) return;
    const router = getCoworkEngineRouter();
    const runtimeAdapter = getOpenClawRuntimeAdapter();
    if (!runtimeAdapter) {
      throw new Error('OpenClaw runtime adapter was not initialized with the Cowork router.');
    }
    runtimeAdapter.setContinuationPermissionPreparer(async sessionId => {
      assertStorageExecutionAdmission();
      const result = await sessionPermissionModeCoordinator.prepareSessionForRun(sessionId);
      assertStorageExecutionAdmission();
      if (!result.success) {
        throw new Error(
          'error' in result ? result.error : 'Failed to prepare session permissions.',
        );
      }
    });
    router.on('complete', applyDeferredSessionPermissionMode);
    router.on('error', applyDeferredSessionPermissionMode);
    router.on('sessionStopped', applyDeferredSessionPermissionMode);
    sessionPermissionModeRuntimeBound = true;
  };

  const captureMcpAppGateway = (manager: OpenClawEngineManager) => {
    const port = manager.getGatewayPort();
    const generation = manager.getGatewayProcessGeneration();
    return {
      port,
      isCurrent: () =>
        openClawEngineManager === manager &&
        manager.getGatewayPort() === port &&
        manager.getGatewayProcessGeneration() === generation,
    };
  };
  const managedFileBinding = (input: unknown) => {
    const manager = getOpenClawEngineManager();
    return [manager.getStateDir(), manager.getConfigPath(), input, captureMcpAppGateway(manager)] as const;
  };
  const workspaceAppSessions = new WorkspaceAppSessions({
    getStore: getCoworkStore,
    resolveManagedFile: input => resolveManagedMcpFile(...managedFileBinding(input)),
    canOpenManagedFile: input => {
      managedMcpFileProvider(...managedFileBinding(input))();
      return true;
    },
    waitForStartup: assertCurrent => {
      assertCurrent();
      return waitForGatewayStartup({ port: openClawEngineManager!.getGatewayPort(), assertCurrent });
    },
    request: <T>(method: string, params?: unknown, options?: GatewayRequestOptions) =>
      getCoworkEngineService().requestGateway<T>(method, params, options),
    captureResponseContext: async () => {
      const service = getCoworkEngineService();
      await service.connectGatewayClient();
      const adapter = service.getRuntimeAdapter();
      const router = service.getCurrentRouter();
      const manager = openClawEngineManager;
      const context = adapter?.captureGatewayResponseContext();
      if (!context || !adapter || !router || !manager) return null;
      const processGeneration = manager.getGatewayProcessGeneration();
      const lifecycleGeneration = manager.getGatewayLifecycleGeneration();
      return {
        isResponseError: context.isResponseError,
        isCurrent: () =>
          !appShutdown.isQuitting() &&
          coworkEngineService === service &&
          openClawEngineManager === manager &&
          manager.getGatewayProcessGeneration() === processGeneration &&
          manager.getGatewayLifecycleGeneration() === lifecycleGeneration &&
          service.getCurrentRouter() === router &&
          service.getRuntimeAdapter() === adapter &&
          context.isCurrent(),
      };
    },
  });
  registerCoworkSessionExecutionHandlers({
    getStartupEngineNotReadyResponse,
    workspaceAppSessions,
    getMainWindow: () => mainWindow,
    getSessionPlugins: () => getAppPlugins().sessions,
    ensureEngineRunning: () => ensureOpenClawRunningForCowork({ prepareComputerForSend: true }),
    getCoworkStore,
    getCoworkEngineRouter,
    waitForConfigUpdates: waitForCoworkConfigUpdates,
    hasNativeLanguageModel: modelRef =>
      resolveNativeLanguageModelReference(modelRef, getNativeLanguageProviders()) === modelRef,
    bindInitialRecordingReference: (sessionId, workspaceRoot, reference) =>
      browserAgentBridge.bindFirstTurnReference('__home__', sessionId, workspaceRoot, reference),
    getEngineNotReadyResponse,
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
  });

  const isAllowedCoworkWorkspaceSender = (event: Electron.IpcMainInvokeEvent) =>
    !!mainWindow &&
    !mainWindow.isDestroyed() &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === event.sender.mainFrame;
  const { setSessionWorkspace, discoverNativeChildSessions, disposeMcpAppResourcePreviews } = registerCoworkSessionHandlers({
    isAllowedWorkspaceSender: isAllowedCoworkWorkspaceSender,
    getOpenedFileGateway: () => {
      const manager = openClawEngineManager;
      if (appShutdown.isQuitting() || !manager || manager.getStatus().phase !== 'running') return null;
      const gateway = captureMcpAppGateway(manager);
      const lifecycle = manager.getGatewayLifecycleGeneration();
      return {
        port: gateway.port,
        isCurrent: () => !appShutdown.isQuitting() && gateway.isCurrent() &&
          manager.getGatewayLifecycleGeneration() === lifecycle && manager.getStatus().phase === 'running',
      };
    },
    getStartupEngineNotReadyResponse,
    onSessionWorkspaceChanged: change => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send(SessionWorkspaceIpc.Changed, change);
      }
    },
    workspaceAppSessions,
    getSessionPlugins: () => getAppPlugins().sessions,
    getCoworkStore,
    getCoworkEngineRouter,
    getAutomaticErrorRetryActivity: () => getOpenClawRuntimeAdapter()?.getAutomaticErrorRetryActivity() ?? null,
    isExternalSessionExecuting: sessionId => externalClientBackend?.isExecuting(sessionId) === true,
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
    setSessionPermissionMode: (sessionId, permissionMode, options) =>
      sessionPermissionModeCoordinator.setSessionMode(sessionId, permissionMode, options),
  });

  registerSessionTitleHandlers({
    isAllowedSender: isAllowedCoworkWorkspaceSender,
    getStore: getCoworkStore,
    generateTitle: (userInput, nativeSessionId) => getCoworkEngineRouter().generateTitle(userInput, { nativeSessionId }),
    onChanged: notifyCoworkSessionsChanged,
    getGateway: () => {
      const adapter = getOpenClawRuntimeAdapter();
      const client = adapter?.getGatewayClient();
      if (!adapter || !client) return null;
      const generation = adapter.getGatewayClientGeneration();
      return {
        request: client.request.bind(client),
        isCurrent: () =>
          getOpenClawRuntimeAdapter() === adapter &&
          adapter.getGatewayClient() === client &&
          adapter.getGatewayClientGeneration() === generation,
      };
    },
  });

  registerCoworkSessionRuntimeHandlers({
    getCoworkStore,
    getCoworkEngineRouter,
    getRuntime: getOpenClawRuntimeAdapter,
  });

  registerSessionGroupHandlers(getGroupStore, getCoworkStore);

  registerSessionReviewHandlers({
    getRuntime: getOpenClawRuntimeAdapter,
    getSession: sessionId => getCoworkStore().getSession(sessionId),
  });

  registerSessionDiagnosticsHandlers(getSessionDiagnosticsService);

  registerCoworkSessionExport({
    isAllowedSender: event =>
      !!mainWindow &&
      !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents &&
      event.senderFrame === event.sender.mainFrame,
    getSession: sessionId => getCoworkStore().getSession(sessionId),
    getSessionRuns: sessionId => getCoworkStore().getSessionRuns(sessionId),
    getRuntime: getOpenClawRuntimeAdapter,
    getAppPluginSnapshots: () => getAppPlugins().snapshot(),
    getHostedCanvas: () => captureWebpageEmbedConnection(getOpenClawRuntimeAdapter, getOpenClawEngineManager()),
    readAttachment: createSessionExportGatewayAttachmentReader({
      readManagedDelivery: request => readManagedAssistantDelivery(getOpenClawEngineManager(), request),
      readAssistantMedia: (request, signal) => readOpenClawAssistantMedia(getOpenClawEngineManager(), request, signal),
    }),
    isExternalSessionExecuting: sessionId => externalClientBackend?.isExecuting(sessionId) === true,
  });

  registerCoworkSubtaskHandlers({
    getRuntime: getOpenClawRuntimeAdapter,
    hasSession: sessionId => Boolean(getCoworkStore().getSession(sessionId)),
    conversation: {
      getStore: getCoworkStore,
      discoverNativeChildSessions,
      isAllowedSender: event =>
        !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents &&
        event.senderFrame === event.sender.mainFrame,
    },
  });
  registerAppPluginHandlers(
    getAppPlugins,
    contents =>
      !!mainWindow &&
      isWorkspaceBrowserHost(mainWindow.webContents.id, contents.id) &&
      isApplicationRendererOrigin(contents.getURL(), {
        isDev,
        devServerUrl,
        applicationUrl: mainWindow.webContents.getURL(),
      }),
  );

  registerAgentHandlers({
    getStore: getCoworkStore,
    syncConfig: () => syncOpenClawConfig({ reason: 'agent-profile-change' }),
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
  });

  registerCoworkInteractionHandlers({
    getRuntime: getOpenClawRuntimeAdapter,
  });

  registerCoworkConfigHandlers({
    getCoworkStore,
    getCoworkEngineRouter,
    getEngineManager: getOpenClawEngineManager,
    syncOpenClawConfig,
    updateWorkingDirectory: (cwd, savePreference) =>
      getOpenClawConfigSyncService().updateWorkingDirectory(cwd, savePreference),
    ensureEngineRunning: ensureOpenClawRunningForCowork,
    requestGateway: <T>(method: string, params?: unknown) =>
      getCoworkEngineService().requestGateway<T>(method, params),
    getWindowsSandboxService,
    engineNotReadyCode: ENGINE_NOT_READY_CODE,
  });

  registerWindowsSandboxHandlers({
    getCoworkStore,
    getWindowsSandboxService,
  });

  registerDefaultModelHandlers({
    getStore,
    getCoworkStore,
    syncOpenClawConfig,
  });

  // ==================== Scheduled Task IPC Handlers (OpenClaw) ====================

  initCronJobServiceManager({
    getOpenClawRuntimeAdapter,
    getDatabase: () => getStore().getDatabase(),
    getOpenClawStateDir: () => getOpenClawEngineManager().getStateDir(),
    getOpenClawRuntimeRoot: () => getOpenClawEngineManager().getRuntimeRoot(),
  });
  registerScheduledTaskHandlers({
    getCronJobService,
    getOpenClawRuntimeAdapter,
    getResultStore: getScheduledTaskResultStore,
    getResultSyncService: getScheduledTaskResultSyncService,
  });

  registerCalendarPermissionHandlers(isDev);

  registerCoworkUtilityHandlers({
    listRecentCwds: limit => getCoworkStore().listRecentCwds(limit),
    hasNativeLanguageProviders: () => getNativeLanguageProviders().size > 0,
  });

  registerDialogHandlers();
  registerLocalFileHandlers();
  registerLocalAsrHandlers();
  registerLocalSpeechModelHandlers({ getService: getLocalSpeechModelService });

  registerShellHandlers({
    resolveWorkspaceRoot: sessionId =>
      sessionId === HOME_WORKSPACE_SESSION_ID
        ? getCoworkStore().getConfig().workingDirectory
        : getCoworkStore().getSession(sessionId)?.cwd,
  });
  registerTerminalHandlers({
    ensureRunning: async () => {
      const status = await ensureOpenClawRunningForCowork();
      if (status.phase !== 'running') throw new Error(status.message || 'OpenClaw is unavailable');
    },
    getRuntime: () => {
      getCoworkEngineService();
      const runtime = getOpenClawRuntimeAdapter();
      if (!runtime) throw new Error('OpenClaw is unavailable');
      return runtime;
    },
    getSession: id => getCoworkStore().getSession(id),
  });

  const startupWindowHandoff = new StartupWindowHandoff({
    canShow: () => !isAutoLaunched(),
    isQuitting: () => appShutdown.isQuitting(),
    onCancelled: () => app.quit(),
  });
  let mainWindowCreationReady = false;
  let repairApplicationUrl: string | undefined;
  let initializationWindow: InitializationWindow | undefined;
  let repairDiagnosticsPending = false;
  const presentRequestedRepairDiagnostics = () => {
    const url = getRepairApplicationUrl();
    if (!repairDiagnosticsPending || !url || !mainWindow || mainWindow.isDestroyed() ||
        mainWindow.webContents.isDestroyed() || mainWindow.webContents.getURL() !== url)
      return;
    mainWindow.webContents.send(RepairModeIpc.OpenDiagnostics);
    repairDiagnosticsPending = false;
  };
  const getRepairApplicationUrl = () => isDev
    ? getDevServerUrlFromCommandLine([DEV_SERVER_URL_SWITCH + '=' + devServerUrl]) ?? undefined
    : initializationWindow && initializationWindow.window === mainWindow
      ? initializationWindow.getApplicationUrl()
      : repairApplicationUrl;
  const getTrayWindow = () => {
    if (appShutdown.isQuitting() || !mainWindow || startupWindowHandoff.requestShow(mainWindow)) return null;
    return mainWindow;
  };

  // 创建主窗口
  const createWindow = () => {
    if (appShutdown.isQuitting()) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (startupWindowHandoff.requestShow(mainWindow)) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      if (!mainWindow.isFocused()) mainWindow.focus();
      return;
    }
    if (!mainWindowCreationReady) {
      startupWindowHandoff.requestShow();
      return;
    }

    mainWindow = createMainWindow({
      appName: APP_NAME,
      firstLaunch: initialization.getState().firstLaunch,
      getEntryStartedAt: startupWindowHandoff.getEntryStartedAt,
      startupPresentation: {
        route: startupCoordinator.route,
      },
      readWorkspaceWindowBounds: () =>
        getStore().get<WorkspaceWindowBounds>(WORKSPACE_WINDOW_BOUNDS_KEY),
      saveWorkspaceWindowBounds: bounds => getStore().set(WORKSPACE_WINDOW_BOUNDS_KEY, bounds),
      devServerUrl,
      getBackgroundColor: () =>
        getInitialTheme() === 'dark' ? TITLEBAR_COLORS.dark.color : '#F8F9FB',
      getIconPath: getAppIconPath,
      getRendererPreferenceStore: getStore,
      getLocalShortcuts: () => shortcutService.getLocalSettings(),
      isBrowserGuestAutomating: guestId => browserAgentBridge.isAutomatingGuest(guestId),
      browserGuestPreloadPath: BROWSER_GUEST_PRELOAD_PATH,
      mediaPlaybackPreloadPath: MEDIA_PLAYBACK_PRELOAD_PATH,
      widgetViewerPreloadPath: WIDGET_VIEWER_PRELOAD_PATH,
      webpageEmbedPreloadPath: WEBPAGE_EMBED_PRELOAD_PATH,
      getWebpageEmbedConnection: () =>
        captureWebpageEmbedConnection(getOpenClawRuntimeAdapter, getOpenClawEngineManager()),
      runConfigMutationExclusive: operation =>
        getOpenClawConfigSyncService().runConfigMutationExclusive(operation),
      getBrowserDownloadSettings: () => {
        const config = getStore().get<AppConfigSettings>('app_config');
        return normalizeBrowserDownloadSettings({
          directory: config?.browserDownloadDirectory,
          askWhereToSave: config?.browserAskDownloadLocation,
        });
      },
      getProxyCredentials: () => {
        const proxy = getStore().get<AppConfigSettings>('app_config')?.browserProxy;
        const custom = proxy?.custom;
        const port = Number(custom?.port);
        if (
          proxy?.mode !== 'custom' ||
          !custom?.host?.trim() ||
          !custom.username?.trim() ||
          !Number.isInteger(port) ||
          port < 1 ||
          port > 65_535
        ) {
          return null;
        }
        return {
          host: custom.host.trim(),
          port,
          username: custom.username.trim(),
          password: custom.password ?? '',
        };
      },
      getTitleBarOverlay: getTitleBarOverlayOptions,
      showSystemMenu: (window, position) => showSystemMenu(position, window),
      isDev,
      isMac,
      isQuitting: appShutdown.isQuitting,
      isWindows,
      enterRepairMode: repairApplication.enterMaintenance,
      onApplicationUrl: url => { repairApplicationUrl = url; },
      onDidFinishLoad: window => {
        repairApplication.markWindowReady();
        presentRequestedRepairDiagnostics();
        emitWindowState(window);
        if (openClawEngineManager && !window.isDestroyed()) {
          window.webContents.send('openclaw:engine:onProgress', openClawEngineManager.getStatus());
        }
      },
      onReadyToShow: window => {
        if (appShutdown.isQuitting()) return;
        emitWindowState(window);
        startupWindowHandoff.present(window);
        const initLang = getStore().get<{ language?: string }>('app_config')?.language;
        setLanguage(initLang === 'en' ? 'en' : 'zh');
        createTray(getTrayWindow);
        try {
          getCronJobService().startPolling();
        } catch {
          // CronJobService not available yet, will start when OpenClaw is ready.
        }
      },
      onWindowStateChanged: emitWindowState,
      preloadPath: PRELOAD_PATH,
      scheduleReload,
    });
    startupWindowHandoff.prepare(mainWindow);

    mainWindow.on('closed', () => {
      mainWindow = null;
      // Cached invisible presentation windows must not keep the app alive.
      disposeComputerOverlay?.();
      disposeComputerOverlay = undefined;
    });
  };

  const shortcutService = new ShortcutService({
    platform: process.platform,
    native: globalShortcut,
    onActivate: action => {
      createWindow();
      const window = mainWindow;
      if (
        action === 'showApp' ||
        appShutdown.isQuitting() ||
        !window ||
        window.isDestroyed() ||
        !window.isVisible() ||
        window.webContents.isLoadingMainFrame()
      ) return;
      window.webContents.send(ShortcutIpc.Action, { action, source: 'system' } satisfies ShortcutActionEvent);
    },
  });
  registerShortcutHandlers({
    getMainWindow: () => mainWindowCreationReady ? mainWindow : null,
    getStore,
    service: shortcutService,
  });

  const runAppCleanup = async (): Promise<void> => {
    startupHistoryAdmissionReady = false;
    const admissionErrors: unknown[] = [];
    for (const revokeAdmission of [
      () => openClawEngineManager?.beginApplicationShutdown(),
      () => startupCoordinator?.stop(),
    ]) {
      try {
        revokeAdmission();
      } catch (error) {
        admissionErrors.push(error);
      }
    }
    const appServerStopped = Promise.resolve().then(() => appServerIntegrationService?.stop());
    // Observe immediately while startup owners join; preserve the original rejection.
    void appServerStopped.catch(error =>
      console.error('[AppServer] Failed to stop local WebSocket service:', error),
    );
    await runApplicationCleanup({
      retireStartup: () =>
        settleCleanupTasks([
          () => startupHistoryRuntime.stop(),
          () => startupDatabaseRuntime.stop(),
          () => startupCoordinator?.settleProfileIsolation(),
          () => startupIntegrationPreparation,
          () => {
            if (admissionErrors.length)
              throw new AggregateError(admissionErrors, 'Startup admission revocation failed.');
          },
        ]),
      retireServices: () =>
        settleCleanupTasks([
          () => storageDirectoryController?.stop(),
          async () => {
            if (!isStorageExecutionFrozen()) return;
            const sessions = new Set(
              webContents.getAllWebContents().map(contents => contents.session),
            );
            for (const browserSession of sessions) browserSession.flushStorageData();
            await Promise.all(
              [...sessions].map(browserSession => browserSession.cookies.flushStore()),
            );
          },
          () => {
            disposeComputerOverlay?.();
            disposeComputerOverlay = undefined;
          },
          () => devSessionLifecycle?.stop(),
          () => detachDevelopmentParent?.(),
          () => appPlugins?.dispose(),
          () => stopAppDevelopmentAssets?.(),
          () => builtinModelAuth?.monitor.stop(),
          () => loginService?.dispose(),
          () => userActivityService?.stop(),
          () => builtinModelAuth?.exchange.invalidate(),
          () => builtinModelAuth?.coordinator.stop(),
          () => clearActiveBuiltinModelCredential(),
          () => clearChromeExtensionAppServer(app.getPath('userData')),
          async () => {
            const server = chromeExtensionChatServer;
            await server?.stop();
            if (chromeExtensionChatServer === server) chromeExtensionChatServer = null;
          },
          () => appServerStopped,
          () => destroyTray(),
          async () => {
            const server = agentBridgeServer;
            await server?.stop();
            if (agentBridgeServer === server) agentBridgeServer = null;
          },
          async () => {
            // Prevent scheduled work while the native runtime drains existing work.
            try {
              getCronJobService().stopPolling();
            } catch {
              /* Not initialized. */
            }
            if (!isStorageExecutionFrozen())
              await coworkEngineService?.getCurrentRouter()?.stopAllSessions();
          },
        ]),
      retireGateway: async () => {
        await openClawEngineManager?.stopForApplicationShutdown();
        await appPlugins?.settleShutdown();
      },
      retireRemainingServices: () =>
        settleCleanupTasks([
          () => startupEnginePreparationController?.settle(),
          () => browserControlGatewayBridge?.revoke(),
          () => dailyChromeBrowser.dispose(),
          () => chromeExtensionRelay.dispose(),
          () => browserAgentBridge.stop(),
          disposeMcpAppResourcePreviews,
          stopBrowserAuthenticationTransport,
          () => outboundHeaderProxy?.stop(),
        ]),
      // Never initialize a Store during shutdown, or close it underneath an unjoined owner.
      closeStore: () => store?.close(),
    });
  };

  let installerShutdown: ReturnType<typeof createInstallerShutdownListener> | undefined;
  const appShutdown = registerAppShutdown({
    cleanup: runAppCleanup,
    cleanupTimeoutMs: SHUTDOWN_BUDGET_MS.applicationExit,
    onBeginCleanup: () => {
      installerShutdown?.markQuitting();
      shortcutService.dispose();
      void stopBrowserAuthenticationTransport();
      stopLogMaintenance();
      startupWindowHandoff.stop();
      // Retire the visible shell immediately while native owners close safely.
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.hide();
      }
      destroyTray();
    },
  });
  const repairApplication = createRepairApplication({
    shutdown: appShutdown,
    getWindow: () => mainWindow,
    getLanguage,
    getDevelopmentUrl: () => isDev ? devServerUrl : undefined,
    getTrustedUrl: getRepairApplicationUrl,
    getGatewayPid: () => openClawEngineManager?.getGatewayProcessId(),
    getGatewayFailed: () => openClawEngineManager?.getStatus().phase === EnginePhase.Error,
    gatewayConfigRecoveryAvailable: () => {
      const manager = openClawEngineManager;
      const phase = manager?.getStatus().phase;
      return !manager?.getGatewayProcessId() && phase !== EnginePhase.Running && phase !== EnginePhase.Starting;
    },
  });
  let storageRelocation: StorageRelocationController | undefined;
  registerStorageRelocationHandlers({
    getMainWindow: () => mainWindow,
    getController: () => {
      storageRelocation ??= new StorageRelocationController({
        bootstrapRoot: getStorageBootstrapContext()?.bootstrapRoot ?? app.getPath('userData'),
        getSourceRoot: () => app.getPath('userData'),
        getLanguage,
        available: () => app.isPackaged && isWindows,
        selectTargetDirectory: async () => {
          const owner = mainWindow;
          if (!owner || owner.isDestroyed()) return undefined;
          const selected = await dialog.showOpenDialog(owner, {
            properties: ['openDirectory', 'createDirectory'],
          });
          if (
            owner !== mainWindow ||
            owner.isDestroyed() ||
            selected.canceled ||
            !selected.filePaths[0]
          )
            return undefined;
          return selected.filePaths[0];
        },
        isQuitting: () => appShutdown.isQuitting(),
        shutdownRuntime: { runtimeRoot: path.join(process.resourcesPath, 'cfmind'), appVersion: packageJson.version },
        getProcesses: () => {
          const processes = app.getAppMetrics()
            .map(metric => ({ pid: metric.pid, creationTime: metric.creationTime }));
          const gatewayPid = openClawEngineManager?.getGatewayProcessId();
          const gateway = gatewayPid ? findStorageProcessIdentity(gatewayPid) : null;
          if (gateway) processes.push(gateway);
          return processes;
        },
        freezeAdmission: freezeStorageExecutionAdmission,
        captureForceProcesses: () => captureStorageProcesses(
          app.getAppMetrics().map(metric => ({ pid: metric.pid, creationTime: metric.creationTime })),
          path.join(process.resourcesPath, 'cfmind', 'node-runtime', 'node.exe'),
          openClawEngineManager?.getGatewayProcessId(),
        ),
        forceProcesses: terminateStorageProcesses,
        beginShutdown: (afterCleanup, afterTimeout) => appShutdown.quitForMaintenance(afterCleanup, afterTimeout),
        relaunch: () =>
          app.relaunch({
            execPath: app.getPath('exe'),
            args: [`--storage-language=${getLanguage()}`],
          }),
      });
      return storageRelocation;
    },
  });
  if (isWindows && app.isPackaged) {
    installerShutdown = createInstallerShutdownListener(() => {
      console.log('[Main] Installer requested a graceful shutdown.');
      app.quit();
    });
    void installerShutdown.ready.catch(error => {
      console.warn('[InstallerShutdown] Could not listen for update shutdown:', error);
    });
    process.once('exit', () => installerShutdown?.stop());
  }
  const developmentParentServerUrl = devServerUrl;
  const detachDevelopmentParent = !app.isPackaged
    ? bindDevelopmentParentShutdown(
        () => app.quit(),
        process,
        () => !isDev || new URL(devServerUrl).href === new URL(developmentParentServerUrl).href,
      )
    : null;
  const devSessionLifecycle =
    isDev && !app.isPackaged
      ? createDevSessionLifecycle(() => {
          console.log('[Main] Development server stopped; quitting application.');
          app.quit();
        })
      : null;
  devSessionLifecycle?.follow(devServerUrl);
  app.on('second-instance', (_event, commandLine) => {
    if (commandLine.includes(INSTALLER_QUIT_SWITCH)) {
      console.log('[Main] Installer requested a graceful shutdown.');
      app.quit();
      return;
    }
    if (repairApplication.enterMaintenance && commandLine.includes(REPAIR_MODE_SWITCH)) {
      repairDiagnosticsPending = true;
      createWindow();
      presentRequestedRepairDiagnostics();
      return;
    }
    if (commandLine.includes(CHROME_EXTENSION_RESTART_SWITCH)) {
      console.warn(
        '[ChromeExtensionChat] Ignored extension restart request; restart the app manually.',
      );
      return;
    }

    const handedOffDevServerUrl = isDev ? getDevServerUrlFromCommandLine(commandLine) : null;
    if (handedOffDevServerUrl) {
      const existingWindow = mainWindow;
      devServerUrl = handedOffDevServerUrl;
      devSessionLifecycle?.follow(handedOffDevServerUrl);
      console.log(`[Main] Switching existing development window to ${handedOffDevServerUrl}`);
      createWindow();
      if (existingWindow && mainWindow && !mainWindow.isDestroyed()) {
        void mainWindow.webContents.loadURL(handedOffDevServerUrl).catch(error => {
          console.error('[Main] Failed to load handed-off development server:', error);
        });
      }
      return;
    }
    if (isDev && commandLine.some(value => value.startsWith(`${DEV_SERVER_URL_SWITCH}=`))) {
      console.warn('[Main] Ignored an invalid development server handoff URL.');
    }
    createWindow();
  });
  const autoUpdateService = new AutoUpdateService({
    currentVersion: app.getVersion(),
    enabled: isNsisInstalledApp({
      isPackaged: app.isPackaged,
      platform: process.platform,
      resourcesPath: process.resourcesPath,
    }),
    getWindows: () => BrowserWindow.getAllWindows(),
    installAfterCleanup: installUpdate => appShutdown.quitAndInstall(installUpdate),
    recoverAfterInstallFailure: () => {
      console.error('[AutoUpdate] Restarting the app after update installation failure.');
      app.relaunch();
      app.exit(1);
    },
    getCheckFrequency: () => getStore().get(APP_UPDATE_CHECK_FREQUENCY_KEY),
    setCheckFrequency: frequency => getStore().set(APP_UPDATE_CHECK_FREQUENCY_KEY, frequency),
    getLastAutomaticCheckAt: () => getStore().get(APP_UPDATE_LAST_AUTOMATIC_CHECK_AT_KEY),
    setLastAutomaticCheckAt: checkedAt =>
      getStore().set(APP_UPDATE_LAST_AUTOMATIC_CHECK_AT_KEY, checkedAt),
    releaseHistoryUrl: resolveAppUpdateResourceUrl('release-history.json'),
    fetchReleaseHistory: (requestUrl, init) =>
      mainProcessFetch(requestUrl, init, {
        maxResponseBytes: APP_UPDATE_CONFIG.releaseHistory.maxBytes,
      }),
  });
  registerAutoUpdateHandlers(autoUpdateService);

  let startupCoordinator: StartupCoordinator;
  const startupStartedAt = Date.now();
  const startupNativeStateDir = getOpenClawStateDirectory();
  const startupDatabaseRuntime = new NativeDatabaseUpgradeRuntime({
    getRuntimeRoot: findInstalledOpenClawRuntimeRoot,
    stateDir: startupNativeStateDir,
    configPath: path.join(startupNativeStateDir, 'openclaw.json'),
    gatewayStopped: () =>
      !openClawEngineManager ||
      (!openClawEngineManager.getGatewayProcessId() &&
        !['running', 'starting'].includes(openClawEngineManager.getStatus().phase)),
  });
  const startupHistoryRuntime = new NativeHistoryRuntime({
    getEnvironment: () => getOpenClawEngineManager().buildCliEnvironment(),
    gatewayStopped: () =>
      !getOpenClawEngineManager().getGatewayProcessId() &&
      !['running', 'starting'].includes(getOpenClawEngineManager().getStatus().phase),
    stateDir: () => getOpenClawEngineManager().getStateDir(),
  });
  let initialization: AppInitialization;
  const prepareStartup = async (): Promise<void> => {
    startupCoordinator = await StartupCoordinator.prepare(app.getPath('userData'), {
      appVersion: packageJson.version,
      native: startupDatabaseRuntime,
      startedAt: startupStartedAt,
    });
    initialization = new AppInitialization(
      app.getPath('userData'),
      startupCoordinator.route,
      state => {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
          try {
            mainWindow.webContents.send(AppInitializationIpc.Changed, state);
          } catch (error) {
            console.warn(
              '[AppInitialization] Failed to publish progress; startup continues:',
              error,
            );
          }
        }
      },
      () => ({ logPath: getLogFilePath() }),
      startupCoordinator.stage,
      startupCoordinator.startedAt,
    );
    initialization.setDowngradeConfirmation(startupCoordinator.getDowngradeConfirmation());
    registerAppInitializationHandlers(initialization, {
      getWindow: () => mainWindow,
      canConfirm: () => !appShutdown.isQuitting(),
      confirm: requestId => startupCoordinator.confirmDowngrade(requestId),
    });
    registerStartupSupportHandlers({
      getWindow: () => mainWindow,
      getState: () => initialization.getState(),
      getBackupDirectory: () => startupCoordinator.getHistoryBackupDirectory(),
    });
    registerHistoryRecoveryHandlers({
      getWindow: () => mainWindow,
      isReady: () =>
        !appShutdown.isQuitting() &&
        initialization.getState().phase === AppInitializationPhase.Ready,
      getStore,
      getCoworkStore,
      blocksWorkspaceChange: (sessionId, cwd) => {
        const sessions = getAppPlugins().sessions;
        return sessions.isManaged(sessionId) || sessions.blocksWorkspaceChange(sessionId, cwd);
      },
    });
  };

  const createStartupWindow = (): InitializationWindow => {
    const startup = createInitializationWindow({
      appName: APP_NAME,
      firstLaunch: initialization.getState().firstLaunch,
      getEntryStartedAt: startupWindowHandoff.getEntryStartedAt,
      startupPresentation: {
        route: startupCoordinator.route,
      },
      preloadPath: PRELOAD_PATH,
      isWindows,
      isDev,
      devServerUrl,
      devServerPort: Number(process.env.JUSTDO_DEV_SERVER_PORT || packageJson.devServer.port),
      enterRepairMode: repairApplication.enterMaintenance,
      onReady: window => {
        emitWindowState(window);
        startupWindowHandoff.present(window);
      },
    });
    initializationWindow = startup;
    startupWindowHandoff.prepare(startup.window, false);
    mainWindow = startup.window;
    startup.window.on('closed', () => {
      if (startupCoordinator.getDowngradeConfirmation()) {
        startupCoordinator.stop();
        app.quit();
      }
      if (mainWindow === startup.window) mainWindow = null;
      if (initializationWindow === startup) initializationWindow = undefined;
    });
    return startup;
  };

  // 初始化应用
  let startupEnginePreparation: Promise<void> | undefined;
  let startupIntegrationPreparation: Promise<void> | undefined;
  let startupExecutionGeneration: number | undefined;
  let startupEngineFailureReason: EngineFailureReason | undefined;
  const completeEnginePreparation = () => {
    if (
      appShutdown.isQuitting() ||
      initialization.getState().phase === AppInitializationPhase.Failed
    )
      return;
    const manager = getOpenClawEngineManager();
    const { phase, failureReason } = manager.getStatus();
    if (
      phase !== EnginePhase.Error &&
      (startupExecutionGeneration === undefined ||
        startupExecutionGeneration !== manager.getGatewayProcessGeneration() ||
        phase !== EnginePhase.Running)
    ) {
      const memoryFailure = (failureReason ?? startupEngineFailureReason) === EngineFailureReason.MemoryAllocation;
      throw new Error(t(memoryFailure ? 'startupEngineMemoryAllocationFailed' : 'runtimeNodeUnavailable'), {
        cause: new Error(
          'Startup execution readiness was not confirmed for the current Gateway process.',
        ),
      });
    }
    initialization.setEnginePreparationPending(false);
  };
  const initApp = async () => {
    registerLocalFileScheme();
    await app.whenReady();
    if (appShutdown.isQuitting()) return;
    try {
      const startupBootstrap = createStartupBootstrapWindow({
        appName: APP_NAME,
        isDev,
        isWindows,
        devServerUrl,
        onReady: window => {
          startupWindowHandoff.showBootstrap(window);
        },
      });
      startupWindowHandoff.setBootstrap(startupBootstrap.window);
    } catch (error) {
      console.warn('[StartupBootstrap] Could not create first paint:', error);
    }
    await prepareStartup();
    if (appShutdown.isQuitting()) return;

    const startup = initialization.getState().firstLaunch ? createStartupWindow() : null;
    if (startup && startupCoordinator.getDowngradeConfirmation() && !(await startup.loaded)) {
      throw new Error(t('startupWindowFailed'));
    }
    if (appShutdown.isQuitting()) return;
    if (startupPreparationError) throw startupPreparationError;
    initialization.setTaskStatus(
      AppInitializationTask.UserData,
      AppInitializationTaskStatus.Running,
    );
    await startupCoordinator.prepareBeforeStore(initialization);
    await initialization.prepareUserData();
    if (appShutdown.isQuitting()) return;
    initialization.reportActivity(AppInitializationActivity.Database);
    store = await initStore();
    if (appShutdown.isQuitting()) return;
    await getAppPlugins().prepare();
    if (appShutdown.isQuitting()) return;
    getAppPlugins().initializeDatabase(store.getDatabase());
    // Engine construction requires the admitted Store. Keep startup state IPC
    // available before this point so preparation failures remain readable.
    if (startupCoordinator.route === StartupRoute.Normal) {
      const manager = getOpenClawEngineManager();
      startupEnginePreparationController = new StartupEnginePreparation({
        initialization,
        manager,
        progress: manager.startupProgress,
        isQuitting: () => appShutdown.isQuitting(),
        prepare: prepareOpenClawExecution,
      });
    }
    initialization.setTaskStatus(
      AppInitializationTask.UserData,
      AppInitializationTaskStatus.Complete,
    );
    if (isDev && !app.isPackaged)
      stopAppDevelopmentAssets = await startAppDevelopmentAssets(
        path.join(app.getAppPath(), 'build/app-plugins/development-assets.json'),
      );
    if (appShutdown.isQuitting()) return;
    // Applying the proxy closes the default session's existing connections.
    // Finish before the main window starts reading its local document and scripts.
    bindOpenClawGatewayPortProxyBypass();
    const appConfig = getStore().get<AppConfigSettings>('app_config');
    initialization.reportActivity(AppInitializationActivity.Network);
    await applySystemProxyPreference(appConfig);
    if (appShutdown.isQuitting()) return;
    await getLoginService().prepareMtokenExpiryAtStartup();
    if (appShutdown.isQuitting()) return;
    mainWindow = null;
    registerContentSecurityPolicy({
      isDev,
      devServerPort: Number(process.env.JUSTDO_DEV_SERVER_PORT || packageJson.devServer.port),
    });
    mainWindowCreationReady = true;
    shortcutService.initialize(appConfig?.shortcuts, appConfig?.globalShortcuts);
    createWindow();
    if (startupCoordinator.route !== StartupRoute.Normal) {
      initialization.advance(AppInitializationStep.Runtime, 1);
      await initialization.runOptionalTask('prepare Python runtime', async () => {
        const runtimeResult = await ensurePythonRuntimeReady();
        if (!runtimeResult.success) {
          console.error(
            '[AppInitialization] Python runtime preparation failed; continuing:',
            runtimeResult.error,
          );
        }
      });
    }
    if (appShutdown.isQuitting()) return;
    initialization.advance(AppInitializationStep.Configuration, 2);
    initialization.setTaskStatus(
      AppInitializationTask.Configuration,
      AppInitializationTaskStatus.Running,
    );
    initialization.reportActivity(AppInitializationActivity.LocalServices);
    const startChromeExtensionIngress = async (): Promise<boolean> => {
      const userDataPath = app.getPath('userData');
      const chromeExtensionChatToken = randomBytes(32).toString('hex');
      const extensionChatController = new ChromeExtensionChatController({
        setSessionWorkspace,
        selectDirectory: async defaultPath => {
          const options: Electron.OpenDialogOptions = {
            defaultPath,
            properties: ['openDirectory', 'createDirectory'],
          };
          const result =
            mainWindow && !mainWindow.isDestroyed()
              ? await dialog.showOpenDialog(mainWindow, options)
              : await dialog.showOpenDialog(options);
          return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        onSessionsChanged: notifyCoworkSessionsChanged,
        ensureEngineRunning: ensureOpenClawRunningForCowork,
        getStore: getCoworkStore,
        getRouter: getCoworkEngineRouter,
        getRuntime: getOpenClawRuntimeAdapter,
        getDefaultModelRef: resolveDefaultAgentModelRef,
        readAssistantMedia: request =>
          readOpenClawAssistantMedia(getOpenClawEngineManager(), request),
        readManagedDelivery: request =>
          readManagedAssistantDelivery(getOpenClawEngineManager(), request),
        managedDeliveryDirectory: path.join(userDataPath, 'opened-deliveries'),
        openDeliveryPath: filePath => shell.openPath(filePath),
      });
      let extensionChatServer: ChromeExtensionChatServer | undefined;
      try {
        const webLaunchService = new ChromeWebLaunchService({
          getDatabase: () => getStore().getDatabase(),
          getStore: getCoworkStore,
          chat: extensionChatController,
          getRuntime: getOpenClawRuntimeAdapter,
          getDefaultModelRef: resolveDefaultAgentModelRef,
          onChanged: () => extensionChatServer?.notifyWebLaunchChanged(),
          onSessionsChanged: notifyCoworkSessionsChanged,
        });
        extensionChatServer = new ChromeExtensionChatServer(
          extensionChatController,
          chromeExtensionChatToken,
          packageJson.version,
          0,
          () => chromeExtensionRelay.pair(),
          webLaunchService,
          path.join(userDataPath, 'app-server'),
        );
        await extensionChatServer.start();
        if (appShutdown.isQuitting()) {
          await extensionChatServer.stop();
          return false;
        }
        chromeExtensionChatServer = extensionChatServer;
        await registerChromeExtensionNativeHost({
          userDataPath,
          appDataPath: app.getPath('appData'),
          ownsDesktopProfile: getStorageBootstrapContext()?.singletonOwned,
          packagedResourcesPath: app.isPackaged ? process.resourcesPath : undefined,
          developmentExecutablePath: process.env.CHROME_EXTENSION_NATIVE_HOST_EXECUTABLE,
        });
        if (appShutdown.isQuitting()) return false;
        await publishChromeExtensionAppServer(userDataPath, extensionChatServer.getCapability());
        if (appShutdown.isQuitting()) {
          await clearChromeExtensionAppServer(userDataPath).catch(() => {
            console.warn(
              `[ChromeExtensionChat] ${JSON.stringify({ event: 'rendezvous-clear-failed', code: 'UNAVAILABLE' })}`,
            );
          });
          return false;
        }
        console.info('[ChromeExtensionChat] WebSocket app-server is listening on loopback.');
        return true;
      } catch {
        await extensionChatServer?.stop().catch((): void => undefined);
        if (chromeExtensionChatServer === extensionChatServer) chromeExtensionChatServer = null;
        console.error(
          `[ChromeExtensionChat] ${JSON.stringify({ event: 'startup-failed', code: 'UNAVAILABLE' })}`,
        );
        return false;
      }
    };
    if (appShutdown.isQuitting()) return;
    initialization.reportActivity(AppInitializationActivity.Network);
    const initialOutboundHeaderPolicy = getOutboundHeaderPolicyService().reconcile();
    await getOutboundHeaderProxy().start({ headerPolicyOnly: true });
    if (appShutdown.isQuitting()) {
      outboundHeaderProxy?.stop();
      return;
    }
    activeOutboundHeaderPolicyDigest = initialOutboundHeaderPolicy.digest;

    // Note: Calendar permission is checked on-demand when calendar operations are requested
    // We don't trigger permission dialogs at startup to avoid annoying users

    // Ensure default working directory exists
    const defaultProjectDir = getDefaultWorkingDirectory();
    initialization.reportActivity(AppInitializationActivity.Workspace);
    await initialization.runOptionalTask('prepare default project directory', async () => {
      await fs.promises.mkdir(defaultProjectDir, { recursive: true });
    });
    if (appShutdown.isQuitting()) return;

    // 注册本地文件、媒体和 Markdown 图片的预览协议。
    registerLocalFileProtocol({
      gatewayMedia: {
        authorize: authorizeManagedMediaPlaybackRequest,
        respond: handleManagedMediaPlaybackRequest,
      },
      getMainWindow: () => mainWindow,
    });

    // Checkpoint previous desktop receipts; unresolved CLI executions keep
    // their open receipt and reservation until exact native settlement is known.
    // Runtime reconciliation can reopen ordinary desktop checkpoints.
    const interruptedRunCount = getCoworkStore().interruptOpenSessionRuns(Date.now());
    if (interruptedRunCount > 0) {
      console.log(`[Main] Interrupted ${interruptedRunCount} stale cowork run receipt(s)`);
    }
    // Defensive recovery: app may be force-closed during execution and leave
    // stale running flags in DB. Unresolved external execution flags retain their evidence.
    const resetCount = getCoworkStore().resetRunningSessions();
    if (resetCount > 0) {
      console.log(`[Main] Reset ${resetCount} stuck cowork session(s) from running -> idle`);
    }
    // Inject store getter into providerApiConfig
    setStoreGetter(() => store);

    initialization.reportActivity(AppInitializationActivity.Network);
    await applyBrowserProxyPreference(appConfig);
    if (appShutdown.isQuitting()) return;

    initialization.reportActivity(AppInitializationActivity.ModelAccess);
    const builtinModels = getBuiltinModelAuth();
    await builtinModels.coordinator.prepareStartup(async hasCredential => {
      if (appShutdown.isQuitting()) return;
      await builtinModels.lifecycle.loadStartupCatalog(
        hasCredential ? BuiltinModelAccess.Enabled : BuiltinModelAccess.Disabled,
      );
    });
    if (appShutdown.isQuitting()) return;

    const coworkEngineRouter = getCoworkEngineRouter();
    bindBrowserControlGateway();
    disposeComputerOverlay = bindComputerOverlay(
      getOpenClawRuntimeAdapter()!,
      () =>
        getStore().get<{ computerOverlayRemotePreview?: unknown }>('app_config')
          ?.computerOverlayRemotePreview === true,
    );
    await getAppPlugins().activate();
    getOpenClawRuntimeAdapter()!.on('gatewayReady', () => {
      void getAppPlugins().refresh();
    });
    getOpenClawRuntimeAdapter()!.on('gatewayDisconnected', () => getAppPlugins().invalidate());
    await getAppPlugins().refresh();
    bindSessionPermissionModeRuntime();
    bindCoworkRuntimeForwarder(coworkEngineRouter, getCoworkStore);
    coworkEngineRouter.on('cronChanged', payload => {
      void getCronJobService()
        .reconcileGatewayChange(payload)
        .catch(error => {
          console.warn('[CronJobService] Failed to reconcile OpenClaw cron change:', error);
        });
    });
    coworkEngineRouter.on('workboardChanged', payload => {
      BrowserWindow.getAllWindows().forEach(window => {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send(WorkboardIpc.Changed, payload);
        }
      });
    });
    coworkEngineRouter.on('taskChanged', event => {
      if (event.visibleChildDiscovered) void discoverNativeChildSessions();
      BrowserWindow.getAllWindows().forEach(window => {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send(CoworkSubagentDetailsIpc.Changed, event);
        }
      });
    });
    bindOpenClawStatusForwarder();

    const engineProgress = getOpenClawEngineManager().startupProgress;
    engineProgress.bind(progress => initialization.setEngineStartupProgress(progress));
    let startupSync: Awaited<ReturnType<typeof syncOpenClawConfig>> | undefined;
    initialization.reportActivity(AppInitializationActivity.DefaultFiles);
    const configurationAttempt = engineProgress.startStage(EngineStartupStage.SyncingConfiguration);
    await initialization.runOptionalTask('synchronize assistant configuration', async () => {
      try {
        await removeLegacyWorkspaceSetupFile(getCoworkStore().getConfig().workingDirectory);
      } catch (error) {
        startupSync = {
          success: false,
          changed: false,
          configSynced: false,
          error: error instanceof Error ? error.message : String(error),
        };
        return;
      }
      startupSync = await syncOpenClawConfig({
        reason: 'startup',
      });
      if (startupSync.success) {
        builtinModels.coordinator.recordStartupProjection(startupSync.builtinCredentialSessionId ?? null);
      }
    });
    if (startupSync?.success) {
      engineProgress.completeStep(configurationAttempt, EngineStartupStage.SyncingConfiguration);
    } else {
      engineProgress.finish(configurationAttempt, EngineStartupOutcome.Failed);
    }
    if (startupSync && !startupSync.success) {
      console.error('[OpenClaw] Startup config sync failed:', startupSync.error);
    }
    if (appShutdown.isQuitting()) return;

    await startupCoordinator.restoreHistory(
      getStore().getDatabase(),
      getOpenClawEngineManager().getStateDir(),
      initialization,
      (mode, planFile) => startupHistoryRuntime.run(mode, planFile),
    );
    if (appShutdown.isQuitting()) return;
    if (initialization.getState().historySummary) {
      const result = await syncOpenClawConfig({ reason: 'startup-history' });
      if (!result.success)
        throw new Error(`Historical assistant identities could not be prepared: ${result.error}`);
    }
    initialization.setTaskStatus(
      AppInitializationTask.Configuration,
      startupSync?.success
        ? AppInitializationTaskStatus.Complete
        : AppInitializationTaskStatus.Failed,
    );
    initialization.advance(AppInitializationStep.Engine, 3);
    startupHistoryAdmissionReady = await startupCoordinator.verifyNativeReady(activity =>
      initialization.reportActivity(activity),
    );
    if (appShutdown.isQuitting()) return;
    const normalStartup = startupCoordinator.route === StartupRoute.Normal;
    const startStartupEngine = async (): Promise<void> => {
      if (appShutdown.isQuitting()) return;
      if (!startupSync?.success || !startupHistoryAdmissionReady) {
        engineProgress.finish(configurationAttempt, EngineStartupOutcome.Failed);
        if (normalStartup)
          initialization.failEnginePreparation(
            new Error(startupSync?.error || t('enginePreparationFailed')),
          );
        return;
      }
      initialization.reportActivity(AppInitializationActivity.EngineStart);
      const startEngine = initialization.runOptionalTask('start assistant engine', async () => {
        const status = await (normalStartup
          ? ensureOpenClawRunningForCowork()
          : engineProgress.trackInitialAdmission(configurationAttempt, ensureOpenClawRunningForCowork));
        if (status.phase !== 'running') {
          startupEngineFailureReason = status.failureReason;
          console.error(
            '[OpenClaw] Startup engine unavailable; settings remain accessible:',
            status,
          );
          return;
        }
        if (
          appShutdown.isQuitting() ||
          initialization.getState().phase === AppInitializationPhase.Failed
        )
          return;
        startupExecutionGeneration = getOpenClawEngineManager().getGatewayProcessGeneration();
        getCronJobService().startPolling();
      });
      startupEnginePreparation = startEngine;
      if (!normalStartup) await startEngine;
    };
    // Start the ordinary Gateway immediately after its real configuration is
    // loaded; local integration setup can overlap its native startup.
    if (normalStartup) await startStartupEngine();
    if (appShutdown.isQuitting()) return;
    const prepareStartupIntegrations = async (): Promise<void> => {
      if (appShutdown.isQuitting()) return;
      initialization.reportActivity(AppInitializationActivity.Integrations);
      initialization.setTaskStatus(
        AppInitializationTask.Integrations,
        AppInitializationTaskStatus.Running,
      );
      let integrationsSucceeded = await startChromeExtensionIngress();
      if (appShutdown.isQuitting()) return;
      try {
        getAgentCliIntegrationService().prepare();
      } catch (error) {
        integrationsSucceeded = false;
        console.warn(
          '[AgentCli] Launcher preparation failed:',
          error instanceof Error ? error.message : String(error),
        );
      }
      await ensureAgentBridgeRunning().catch(error => {
        integrationsSucceeded = false;
        console.error('[AgentBridge] Failed to start:', error);
        agentBridgeServer = null;
      });
      if (!appShutdown.isQuitting()) {
        await getAppServerIntegrationService()
          .start()
          .catch(error => {
            // The service reports port conflicts through the application integration settings.
            if (isAppServerPortInUseError(error)) return;
            integrationsSucceeded = false;
            console.error('[AppServer] Failed to start local WebSocket service.');
          });
      }
      if (appShutdown.isQuitting()) {
        await waitForAppServerShutdown(
          appServerIntegrationService?.stop().catch(() => {
            console.error('[AppServer] Failed to stop local WebSocket service.');
          }),
        );
        await agentBridgeServer?.stop();
        agentBridgeServer = null;
        return;
      }
      initialization.setTaskStatus(
        AppInitializationTask.Integrations,
        integrationsSucceeded
          ? AppInitializationTaskStatus.Complete
          : AppInitializationTaskStatus.Failed,
      );
    };
    startupIntegrationPreparation = prepareStartupIntegrations();
    // Keep one cleanup owner and observe failures even while the core shell and
    // workspace mount independently of optional local integration connections.
    void startupIntegrationPreparation.catch(error => {
      console.error('[AppInitialization] Local integration preparation failed:', error);
      if (!appShutdown.isQuitting()) {
        initialization.setTaskStatus(
          AppInitializationTask.Integrations,
          AppInitializationTaskStatus.Failed,
        );
        if (!normalStartup) initialization.fail(error);
      }
    });
    if (!normalStartup) await startupIntegrationPreparation;
    if (!normalStartup) await startStartupEngine();
    if (appShutdown.isQuitting()) return;

    initialization.reportActivity(AppInitializationActivity.Finalize);
    builtinModels.monitor.start(getActiveBuiltinModelCredential());
    // The local account is available on the first query. SDK verification can follow model startup.
    void getLoginService().restoreSdkSession();
    if (BUILTIN_MODEL_PROVIDER_CONFIG.enabled && ACTIVITY_REPORTING_CONFIG.enabled) {
      userActivityService = new UserActivityService({
        getCredential: getActiveBuiltinModelCredential,
        baseUrl: BUILTIN_MODEL_PROVIDER_CONFIG.baseUrl,
        productName: APP_NAME,
        version: app.getVersion(),
        userInfoPath: resolveOutboundHeaderUserInfoPath(),
        stateStore: {
          read: () => getStore().get(USER_ACTIVITY_SCHEDULE_KEY),
          write: state => getStore().set(USER_ACTIVITY_SCHEDULE_KEY, state),
        },
        isIdle: () => {
          const runtime = getOpenClawRuntimeAdapter();
          return Boolean(
            runtime?.getGatewayClient() && !runtime.hasActiveSessions() && powerMonitor.getSystemIdleTime() >= 60,
          );
        },
        getIdleStatus: () => {
          const runtime = getOpenClawRuntimeAdapter();
          return {
            gatewayConnected: Boolean(runtime?.getGatewayClient()),
            activeSessions: Boolean(runtime?.hasActiveSessions()),
            idleSeconds: powerMonitor.getSystemIdleTime(),
          };
        },
        collectMetadata: async signal => {
          const usage = await collectUserActivityUsage(
            getOpenClawRuntimeAdapter()?.getGatewayClient() ?? null,
            { signal },
          );
          return usage
            ? { usage: { ...usage, timeZone: USER_ACTIVITY_TIME_ZONE, collectedAt: Date.now() } }
            : null;
        },
      });
      userActivityService.start();
    } else {
      logDisabledUserActivity(
        ACTIVITY_REPORTING_CONFIG.enabled ? 'provider-disabled' : 'reporting-disabled',
      );
    }

    createTray(getTrayWindow);
    autoUpdateService.scheduleAutomaticChecks({ skipMissedCheck: true });

    // Reconnect OpenClaw gateway WS after system wake from sleep/suspend
    powerMonitor.on('resume', () => {
      loginService?.onSystemResume();
      getOpenClawRuntimeAdapter()?.onSystemResume();
    });

    // 首次启动时默认关闭开机自启动（先写标记再设置，避免崩溃后重复设置）
    if (!getStore().get('auto_launch_initialized')) {
      getStore().set('auto_launch_initialized', true);
      getStore().set('auto_launch_enabled', false);
      // No need to call setAutoLaunchEnabled(false) since it's already disabled by default
    }

    // Restore prevent-sleep setting
    const preventSleepEnabled = getStore().get<boolean>('prevent_sleep_enabled');
    if (preventSleepEnabled) {
      try {
        preventSleepBlockerId = powerSaveBlocker.start('prevent-display-sleep');
      } catch (err) {
        console.error('[Main] Failed to start prevent-sleep blocker:', err);
      }
    }

    let lastLanguage = getStore().get<AppConfigSettings>('app_config')?.language;
    let lastProxyPreference = getProxyPreferenceSignature(
      getStore().get<AppConfigSettings>('app_config'),
    );
    getStore().onDidChange<AppConfigSettings>('app_config', (newConfig, oldConfig) => {
      updateTitleBarOverlay();

      const providerRenameAliases = buildCustomProviderRenameAliases(
        oldConfig?.providers,
        newConfig?.providers,
      );
      if (Object.keys(providerRenameAliases).length > 0) {
        const renamed = getCoworkStore().renameCurrentModelProviderRefs(providerRenameAliases);
        console.info(
          `[OpenClaw] Updated current model refs after provider rename: agents=${renamed.agents}, sessions=${renamed.sessions}, runtimeSettings=${renamed.runtimeSettings}`,
        );
      }

      // 仅在语言变更时刷新托盘菜单文本
      const currentLanguage = newConfig?.language;
      if (currentLanguage !== lastLanguage) {
        lastLanguage = currentLanguage;
        setLanguage(currentLanguage === 'en' ? 'en' : 'zh');
        updateTrayMenu(getTrayWindow);
      }

      const previousProxyPreference = oldConfig
        ? getProxyPreferenceSignature(oldConfig)
        : lastProxyPreference;
      const currentProxyPreference = getProxyPreferenceSignature(newConfig);
      if (currentProxyPreference !== previousProxyPreference) {
        void applySystemProxyPreference(newConfig).then(isLatest => {
          if (isLatest) restartGatewayForProxyChange();
        });
      }
      lastProxyPreference = currentProxyPreference;
      if (
        getBrowserProxyPreferenceSignature(newConfig) !==
        getBrowserProxyPreferenceSignature(oldConfig)
      ) {
        void applyBrowserProxyPreference(newConfig);
      }
    });

    // 在 macOS 上，当点击 dock 图标时显示已有窗口或重新创建
    app.on('activate', () => {
      if (appShutdown.isQuitting()) return;
      if ((mainWindow && !mainWindow.isDestroyed()) || BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      } else {
        startupWindowHandoff.requestShow();
      }
    });
  };

  // 启动应用
  void initApp()
    .then(async () => {
      if (
        !appShutdown.isQuitting() &&
        initialization.getState().phase !== AppInitializationPhase.Failed
      ) {
        if (startupEnginePreparation && initialization.getState().firstLaunch)
          completeEnginePreparation();
        startupCoordinator.complete();
        await initialization.complete();
        repairApplication.markInitializationReady(() => { getCoworkStore().listSessionDirectory(); });
        // The same preparation remains owned by cleanup; its domain failure does not close the shell.
        if (startupEnginePreparation && !initialization.getState().firstLaunch)
          await startupEnginePreparation;
        const manager = openClawEngineManager;
        repairApplication.markGatewayFinished(!!manager && manager.getStatus().phase === EnginePhase.Running &&
          startupExecutionGeneration === manager.getGatewayProcessGeneration() &&
          (startupEnginePreparationController?.isReady() ?? true));
      }
    })
    .catch(error => {
      repairApplication.markInitializationFailed();
      if (!initialization) {
        console.error('[AppInitialization] Startup could not be prepared:', error);
        if (!appShutdown.isQuitting()) {
          void offerRepairAfterStartupFailure(
            t('startupWindowFailed'),
            repairApplication.enterMaintenance ?? (() => false),
          ).then(entered => { if (!entered) app.quit(); });
        }
        return;
      }
      if (appShutdown.isQuitting()) {
        console.error(
          '[AppInitialization] Startup failed during shutdown:',
          initialization.getState(),
          error,
        );
        return;
      }
      initialization.fail(error);
      const failureWindow = !mainWindow && app.isReady() ? createStartupWindow() : initializationWindow;
      if (failureWindow?.window === mainWindow) {
        void failureWindow.loaded.then(loaded => {
          if (!loaded && !appShutdown.isQuitting()) failureWindow.reportWindowFailure(error, () => app.quit());
        });
      }
    });

  // 当所有窗口关闭时退出应用
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
