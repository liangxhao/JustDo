import type {
  AppInitializationState,
  AppInitializationWindowContext,
} from '../../shared/app/initialization';
import type {
  ApplicationRepairModeApi,
  MaintenanceRepairModeApi,
} from '../../shared/app/repairMode';
import type {
  ShortcutActionEvent,
  ShortcutSaveResult,
  ShortcutSettingsDraft,
  ShortcutSettingsSnapshot,
} from '../../shared/app/shortcuts';
type DiagnosticScanProgress =
  import('../../shared/cowork/diagnostics/sessionDiagnostics').DiagnosticScanProgress;
type DiagnosticHistoryUpdate =
  import('../../shared/cowork/diagnostics/sessionDiagnostics').DiagnosticHistoryUpdate;
type DiagnosticQuery = import('../../shared/cowork/diagnostics/sessionDiagnostics').DiagnosticQuery;
type DiagnosticReadResult =
  import('../../shared/cowork/diagnostics/sessionDiagnostics').DiagnosticReadResult;
type DiagnosticListResult =
  import('../../shared/cowork/diagnostics/sessionDiagnostics').DiagnosticListResult;
type DiagnosticExportResult =
  import('../../shared/cowork/diagnostics/sessionDiagnostics').DiagnosticExportResult;

import type { AgentExecutionAvailability } from '../../shared/agents/agentExecutionAvailability';
import type { AssistantRuntimeModelOverride } from '../../shared/agents/agentExecutionSelection';
import type {
  Agent,
  AgentFileName,
  AgentFileSnapshot,
  AgentProfileInput,
  AgentResult,
} from '../../shared/agents/agents';
import type {
  SessionReviewFileAction,
  SessionReviewFileResult,
  SessionReviewQuery,
  SessionReviewResult,
} from '../../shared/cowork/sessionReview';
import type { SessionStorageApi } from '../../shared/openclaw/sessionStorage';
import type { StorageDirectoryApi } from '../../shared/storage/storageDirectory';
import type { StorageRelocationApi } from '../../shared/storage/storageRelocation';
type SessionRunUnknownInput = import('../../shared/cowork/sessionRun').SessionRunUnknownInput;
type UnknownSessionFollowupInput = import('../../shared/cowork/sessionRun').UnknownSessionFollowupInput;
type UnknownSessionFollowupResult = import('../../shared/cowork/sessionRun').UnknownSessionFollowupResult;
type BrowserRecordingLease = import('../../shared/browser/browserRecording').BrowserRecordingLease;
type RecordingFilesCommand = import('../../shared/browser/browserRecordingFiles').RecordingFilesCommand;
type RecordingFilesReply = import('../../shared/browser/browserRecordingFiles').RecordingFilesReply;
type RecordingNetworkCommand = import('../../shared/browser/browserRecordingNetwork').RecordingNetworkCommand;
type RecordingNetworkReply = import('../../shared/browser/browserRecordingNetwork').RecordingNetworkReply;
type CoworkAttachmentPayload = import('../../shared/cowork/attachments').CoworkAttachmentPayload;
type BeginSessionRunInput = import('../../shared/cowork/sessionRun').BeginSessionRunInput;
type SetSessionWorkspaceInput =
  import('../../shared/cowork/sessionWorkspace').SetSessionWorkspaceInput;
type SessionWorkspaceChange = import('../../shared/cowork/sessionWorkspace').SessionWorkspaceChange;
type SetSessionWorkspaceResult =
  import('../../shared/cowork/sessionWorkspace').SetSessionWorkspaceResult;
type SessionRunBeginErrorCode = import('../../shared/cowork/sessionRun').SessionRunBeginErrorCode;
type SessionRunTiming = import('../../shared/cowork/sessionRun').SessionRunTiming;
type CoworkSessionSource = import('../../shared/cowork/sessionSource').CoworkSessionSource;
type SessionRuntimeSnapshot = import('../../shared/cowork/sessionRun').SessionRuntimeSnapshot;
type ExternalSessionMetadata =
  import('../../shared/integrations/externalSession').ExternalSessionMetadata;
type CoworkSessionDetailsResult =
  import('../../shared/cowork/sessionDetails').CoworkSessionDetailsResult<CoworkSession>;
type CoworkSubagentDetailsResult =
  import('../../shared/cowork/subagentDetails').CoworkSubagentDetailsResult;
type CoworkSubagentDescendantsResult =
  import('../../shared/cowork/subagentDetails').CoworkSubagentDescendantsResult;
type CoworkSubtaskChangedEvent =
  import('../../shared/cowork/subagentDetails').CoworkSubtaskChangedEvent;
type GenerateSessionTitleRequest =
  import('../../shared/cowork/sessionTitle').GenerateSessionTitleRequest;
type RenameSessionRequest = import('../../shared/cowork/sessionTitle').RenameSessionRequest;
type SaveTextFileOptions = import('../../shared/app/dialogIpc').SaveTextFileOptions;
type SaveTextFileResult = import('../../shared/app/dialogIpc').SaveTextFileResult;
type TerminalActionResult = import('../../shared/app/terminal').TerminalActionResult;
type TerminalCreateRequest = import('../../shared/app/terminal').TerminalCreateRequest;
type TerminalCreateResult = import('../../shared/app/terminal').TerminalCreateResult;
type TerminalDataEvent = import('../../shared/app/terminal').TerminalDataEvent;
type TerminalStatusEvent = import('../../shared/app/terminal').TerminalStatusEvent;
type TerminalExitEvent = import('../../shared/app/terminal').TerminalExitEvent;
type TerminalResizeRequest = import('../../shared/app/terminal').TerminalResizeRequest;
type TerminalWriteRequest = import('../../shared/app/terminal').TerminalWriteRequest;
type ExtensionChangedEvent = import('../../shared/plugins/extensions').ExtensionChangedEvent;
type ExtensionImportRequest = import('../../shared/plugins/extensions').ExtensionImportRequest;
type ExtensionImportResult = import('../../shared/plugins/extensions').ExtensionImportResult;
type ExtensionDeleteRequest = import('../../shared/plugins/extensions').ExtensionDeleteRequest;
type ExtensionDeleteResult = import('../../shared/plugins/extensions').ExtensionDeleteResult;
type ExtensionLockProcessTerminationResult =
  import('../../shared/plugins/extensions').ExtensionLockProcessTerminationResult;
type ExtensionSetEnabledRequest =
  import('../../shared/plugins/extensions').ExtensionSetEnabledRequest;
type ExtensionSetEnabledResult =
  import('../../shared/plugins/extensions').ExtensionSetEnabledResult;
type ExtensionUpdateConfigurationRequest =
  import('../../shared/plugins/extensions').ExtensionUpdateConfigurationRequest;
type ExtensionUpdateConfigurationResult =
  import('../../shared/plugins/extensions').ExtensionUpdateConfigurationResult;
type InstalledOpenClawExtension =
  import('../../shared/plugins/extensions').InstalledOpenClawExtension;
type OpenClawSkillSource = import('../../shared/plugins/skills').OpenClawSkillSource;
type PluginOperationContext = import('../../shared/plugins/pluginOperation').PluginOperationContext;
type PluginOperationFeedback =
  import('../../shared/plugins/pluginOperation').PluginOperationFeedback;
type PluginOperationProgress =
  import('../../shared/plugins/pluginOperation').PluginOperationProgress;
type PluginHubScope = import('../../shared/plugins/management').PluginHubScope;
type PluginManagementCapabilities =
  import('../../shared/plugins/management').PluginManagementCapabilities;
type SystemPromptReplacementRule =
  import('../../shared/prompts/systemPromptReplacements').SystemPromptReplacementRule;
type PermissionMode = import('../../shared/security/approvals').PermissionMode;
type ApprovalKind = import('../../shared/security/approvals').ApprovalKind;
type ApprovalRequest = import('../../shared/security/approvals').ApprovalRequest;
type ApprovalResolved = import('../../shared/security/approvals').ApprovalResolved;
type ApprovalDecision = import('../../shared/security/approvals').ApprovalDecision;
type AgentRuntimeSettings = import('../../shared/agents/agentRuntimeSettings').AgentRuntimeSettings;
type ExternalAgentSettings =
  import('../../shared/integrations/externalAgents').ExternalAgentSettings;
type ExternalAgentId = import('../../shared/integrations/externalAgents').ExternalAgentId;
type ExternalAgentTestResult =
  import('../../shared/integrations/externalAgents').ExternalAgentTestResult;
type AppUpdateActionResult = import('../../shared/app/appUpdate').AppUpdateActionResult;
type AppUpdateState = import('../../shared/app/appUpdate').AppUpdateState;
type BrowserActionResult = import('../../shared/browser/browser').BrowserActionResult;
type BrowserAgentInteractionState =
  import('../../shared/browser/browser').BrowserAgentInteractionState;
type BrowserAgentInteractionReady =
  import('../../shared/browser/browser').BrowserAgentInteractionReady;
type BrowserImportRequest = import('../../shared/browser/browser').BrowserImportRequest;
type BrowserImportResult = import('../../shared/browser/browser').BrowserImportResult;
type BrowserImportSourcesResult = import('../../shared/browser/browser').BrowserImportSourcesResult;
type BrowserLocalHtmlPreviewResult =
  import('../../shared/browser/browser').BrowserLocalHtmlPreviewResult;
type BrowserHistoryListMode = import('../../shared/browser/browser').BrowserHistoryListMode;
type BrowserHistoryListResult = import('../../shared/browser/browser').BrowserHistoryListResult;
type BrowserDownloadListResult = import('../../shared/browser/browser').BrowserDownloadListResult;
type BrowserConnectionTestResult =
  import('../../shared/browser/browser').BrowserConnectionTestResult;
type BrowserClearDataRange = import('../../shared/browser/browser').BrowserClearDataRange;
type BrowserClearDataRequest = import('../../shared/browser/browser').BrowserClearDataRequest;
type BrowserClearDataResult = import('../../shared/browser/browser').BrowserClearDataResult;
type BrowserClearDataSummaryResult =
  import('../../shared/browser/browser').BrowserClearDataSummaryResult;
type BrowserMode = import('../../shared/browser/browser').BrowserMode;
type BrowserModeSwitchAvailabilityResult =
  import('../../shared/browser/browser').BrowserModeSwitchAvailabilityResult;
type BrowserModeUpdateResult = import('../../shared/browser/browser').BrowserModeUpdateResult;
type BrowserPanelOpenTabEvent = import('../../shared/browser/browser').BrowserPanelOpenTabEvent;
type BrowserPanelHttpAuthRequest =
  import('../../shared/browser/browser').BrowserPanelHttpAuthRequest;
type BrowserPanelHttpAuthResponse =
  import('../../shared/browser/browser').BrowserPanelHttpAuthResponse;
type BrowserPanelPdfDetectedEvent =
  import('../../shared/browser/browser').BrowserPanelPdfDetectedEvent;
type BrowserPanelFaviconUpdatedEvent =
  import('../../shared/browser/browser').BrowserPanelFaviconUpdatedEvent;
type BrowserAgentSessionEvent = import('../../shared/browser/browser').BrowserAgentSessionEvent;
type BrowserAgentTabReference = import('../../shared/browser/browser').BrowserAgentTabReference;
type BrowserAgentTabRegistration =
  import('../../shared/browser/browser').BrowserAgentTabRegistration;
type BrowserStatusResult = import('../../shared/browser/browser').BrowserStatusResult;
type ApiFetchOptions = import('../../shared/network/network').ApiFetchOptions;
type FilePreviewReadResult = import('../../shared/preview/filePreview').FilePreviewReadResult;
type FilePreviewEditAuthorizationRequest =
  import('../../shared/preview/filePreview').FilePreviewEditAuthorizationRequest;
type FilePreviewEditAuthorizationResult =
  import('../../shared/preview/filePreview').FilePreviewEditAuthorizationResult;
type FilePreviewWriteRequest = import('../../shared/preview/filePreview').FilePreviewWriteRequest;
type FilePreviewWriteResult = import('../../shared/preview/filePreview').FilePreviewWriteResult;
type WorkspaceDirectoryListResult =
  import('../../shared/preview/filePreview').WorkspaceDirectoryListResult;
type WorkboardCard = import('../../shared/openclaw/workboard').WorkboardCard;
type WorkboardCardInput = import('../../shared/openclaw/workboard').WorkboardCardInput;
type WorkboardCardPatch = import('../../shared/openclaw/workboard').WorkboardCardPatch;
type WorkboardChangedEvent = import('../../shared/openclaw/workboard').WorkboardChangedEvent;
type WorkboardDispatchSummary = import('../../shared/openclaw/workboard').WorkboardDispatchSummary;
type WorkboardResult<T = undefined> = import('../../shared/openclaw/workboard').WorkboardResult<T>;
type WorkboardSnapshot = import('../../shared/openclaw/workboard').WorkboardSnapshot;
type WorkboardStatus = import('../../shared/openclaw/workboard').WorkboardStatus;
type WorkboardStartResult = import('../../shared/openclaw/workboard').WorkboardStartResult;
type WorkboardStopIdentity = import('../../shared/openclaw/workboard').WorkboardStopIdentity;
type WorkboardSessionResolution =
  import('../../shared/openclaw/workboard').WorkboardSessionResolution;

type ApiResponse<T = unknown> = import('../../shared/network/network').ApiResponse<T>;

// Cowork types for IPC
interface CoworkSession {
  id: string;
  title: string;
  status: 'idle' | 'running' | 'completed' | 'error';
  pinned: boolean;
  groupId?: string | null;
  nativeSessionKey?: string;
  nativeParentSessionId?: string;
  historyBinding?: import('../../shared/app/startup/history').HistorySessionBinding;
  cwd: string;
  executionMode: 'local' | 'sandbox';
  permissionMode: PermissionMode;
  activeSkillIds: string[];
  agentId: string;
  modelRef?: string;
  branchCreationPending?: boolean;
  handoffSource?: import('../../shared/agents/agents').AgentHandoffSource;
  forkSource?: {
    sessionId?: string;
    title: string;
    entryId: string;
  };
  external?: ExternalSessionMetadata;
  source?: CoworkSessionSource;
  createdAt: number;
  updatedAt: number;
}

interface CoworkSessionSummary {
  branchCreationPending?: boolean;
  historyBinding?: import('../../shared/app/startup/history').HistorySessionBinding;
  nativeSessionKey?: string;
  id: string;
  title: string;
  status: 'idle' | 'running' | 'completed' | 'error';
  pinned: boolean;
  groupId?: string | null;
  cwd?: string;
  agentId?: string;
  external?: ExternalSessionMetadata;
  source?: CoworkSessionSource;
  createdAt: number;
  updatedAt: number;
}

interface SessionGroup {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  createdAt: number;
}

interface CoworkConfig {
  showWorktreeCheckbox?: boolean;
  allowMainAgentSwitch?: boolean;
  workingDirectory: string;
  executionMode: 'local' | 'sandbox';
  sandboxNetworkEnabled: boolean;
  agentEngine: 'openclaw';
  permissionMode: PermissionMode;
  maxGoalContinuationTurns: number;
  maxRetainedDisplayTabs: number;
}

type CoworkConfigUpdate = Partial<
  Pick<
    CoworkConfig,
    | 'showWorktreeCheckbox'
    | 'workingDirectory'
    | 'allowMainAgentSwitch'
    | 'executionMode'
    | 'sandboxNetworkEnabled'
    | 'agentEngine'
    | 'permissionMode'
    | 'maxGoalContinuationTurns'
    | 'maxRetainedDisplayTabs'
  >
>;

interface CoworkApiConfig {
  apiKey: string;
  baseURL: string;
  model: string;
  headers?: Record<string, string>;
  apiType?: 'openai';
}

type OpenClawEngineStatus = import('../../shared/openclaw/engineStatus').OpenClawEngineStatus;

interface WindowState {
  isMaximized: boolean;
  isFullscreen: boolean;
  isFocused: boolean;
}

interface Skill {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  isOfficial: boolean;
  isBuiltIn: boolean;
  updatedAt: number;
  prompt: string;
  skillPath: string;
  // Gateway extended fields
  source?: OpenClawSkillSource;
  eligible?: boolean;
  missing?: {
    bins: string[];
    env: string[];
    config: string[];
    os: string[];
  };
  install?: Array<{
    id: string;
    kind: 'brew' | 'node' | 'go' | 'uv' | 'download' | 'script';
    label: string;
    bins?: string[];
    formula?: string;
    url?: string;
  }>;
  emoji?: string;
  homepage?: string;
  scope: PluginHubScope;
  ownershipScope: PluginHubScope;
  management: PluginManagementCapabilities;
}

type CoworkInteractionResult =
  | {
      behavior: 'submit';
      updatedInput?: Record<string, unknown>;
      toolUseID?: string;
    }
  | {
      behavior: 'cancel';
      message: string;
      interrupt?: boolean;
      toolUseID?: string;
    };

interface McpProbeResultIPC {
  available: boolean;
  serverName?: string;
  serverVersion?: string;
  instructions?: string;
  capabilities?: {
    tools: boolean;
    resources: boolean;
    prompts: boolean;
  };
  tools: Array<{
    name: string;
    title?: string;
    description?: string;
    inputSchema?: unknown;
    outputSchema?: unknown;
  }>;
  resources: Array<{
    uri: string;
    name: string;
    title?: string;
    description?: string;
    mimeType?: string;
  }>;
  prompts: Array<{
    name: string;
    title?: string;
    description?: string;
    arguments?: Array<{
      name: string;
      description?: string;
      required?: boolean;
    }>;
  }>;
  latencyMs: number;
  error?: string;
}

interface McpReadResourceResultIPC {
  contents: Array<{
    uri?: string;
    mimeType?: string;
    text?: string;
    blob?: string;
    [key: string]: unknown;
  }>;
}

interface HookEntryIPC {
  id?: string;
  hookKey?: string;
  name: string;
  description: string;
  emoji?: string;
  eligible: boolean;
  disabled?: boolean;
  enabledByConfig?: boolean;
  requirementsSatisfied: boolean;
  loadable: boolean;
  blockedReason?: string;
  source: string;
  pluginId?: string;
  events: string[];
  homepage?: string;
  filePath?: string;
  baseDir?: string;
  handlerPath?: string;
  missing: {
    bins: string[];
    anyBins?: string[];
    env: string[];
    config: string[];
    os: string[];
  };
  managedByPlugin: boolean;
  scope?: PluginHubScope;
  management?: PluginManagementCapabilities;
}

import type { GatewayPortSetErrorCode } from '@shared/openclaw/gatewayPort';
import type {
  MemoryDocumentResult,
  MemoryIndexStatusResult,
  MemoryOverviewResult,
  MemorySearchResult,
} from '@shared/openclaw/memory';
import type {
  MemoryLibraryBrowse,
  MemoryLibraryBrowseRequest,
  MemoryLibraryDetail,
  MemoryLibraryReadRequest,
  MemoryLibraryResult,
} from '@shared/openclaw/memoryLibrary';
import type {
  MarketplaceCategoriesResponse,
  MarketplaceCategoryRequest,
  MarketplaceDetailRequest,
  MarketplaceDetailResponse,
  MarketplaceInstallRequest,
  MarketplaceInstallResponse,
  MarketplacePluginKind,
  MarketplaceQuery,
  MarketplaceResolveRequest,
  MarketplaceResolveResponse,
  MarketplaceSearchResponse,
  MarketplaceSourcesResponse,
  MarketplaceUpdateCheckRequest,
  MarketplaceUpdateCheckResponse,
} from '@shared/plugins/marketplace';
import type { McpServerConfig, McpServerFormData } from '@shared/plugins/mcp';
import type {
  McpExportPreview,
  McpExportPreviewInput,
  McpExportRow,
  McpExportSaveReceipt,
  McpImportCommitInput,
  McpImportCommitReceipt,
  McpImportPreview,
  McpImportResultQuery,
  McpImportResultRead,
  McpImportSource,
  McpTransferResult,
} from '@shared/plugins/mcpTransfer';
import type {
  ScheduledTask,
  ScheduledTaskChannelOption,
  ScheduledTaskInput,
  ScheduledTaskManualRunResult,
  ScheduledTaskResult,
  ScheduledTaskResultPage,
  ScheduledTaskResultQuery,
  ScheduledTaskResultUpsertedEvent,
  ScheduledTaskRun,
  ScheduledTaskUnreadCountEvent,
  ScheduledTaskUpdateInput,
} from '@shared/scheduledTask/types';

interface IElectronAPI {
  webpageEmbed: import('../../shared/browser/webpageEmbed').WebpageEmbedApi;
  appServer: {
    getStatus: () => Promise<
      import('../../shared/integrations/appServerIntegration').AppServerIntegrationStatus
    >;
    getConnectionConfig: () => Promise<
      import('../../shared/integrations/appServerIntegration').AppServerConnectionConfig
    >;
    setPort: (
      port: number,
    ) => Promise<
      import('../../shared/integrations/appServerIntegration').AppServerIntegrationStatus
    >;
    regenerateToken: () => Promise<
      import('../../shared/integrations/appServerIntegration').AppServerIntegrationStatus
    >;
  };
  agentCli: {
    getStatus: () => Promise<
      import('../../shared/integrations/agentCliIntegration').AgentCliIntegrationStatus
    >;
  };
  chrome: {
    openUrl: (url: string) => Promise<BrowserActionResult>;
    openRemoteDebugging: () => Promise<BrowserActionResult>;
    openExtensionManagement: () => Promise<BrowserActionResult>;
    revealExtension: () => Promise<BrowserActionResult>;
    copyExtensionPairing: () => Promise<BrowserActionResult>;
    testExtensionConnection: () => Promise<BrowserConnectionTestResult>;
  };
  browser: {
    createLocalHtmlPreview: (
      filePath: string,
      workingDirectory?: string,
    ) => Promise<BrowserLocalHtmlPreviewResult>;
    getStatus: () => Promise<BrowserStatusResult>;
    canSetMode: () => Promise<BrowserModeSwitchAvailabilityResult>;
    setMode: (mode: BrowserMode) => Promise<BrowserModeUpdateResult>;
    testConnection: () => Promise<BrowserConnectionTestResult>;
    onPanelOpenTab: (callback: (event: BrowserPanelOpenTabEvent) => void) => () => void;
    onPanelHttpAuthRequest: (
      callback: (request: BrowserPanelHttpAuthRequest) => void,
    ) => () => void;
    respondToPanelHttpAuth: (response: BrowserPanelHttpAuthResponse) => void;
    onPanelHttpAuthDismissed: (
      callback: (
        event: import('../../shared/browser/browser').BrowserPanelHttpAuthDismissed,
      ) => void,
    ) => () => void;
    onPanelPdfDetected: (callback: (event: BrowserPanelPdfDetectedEvent) => void) => () => void;
    onPanelFaviconUpdated: (
      callback: (event: BrowserPanelFaviconUpdatedEvent) => void,
    ) => () => void;
    registerAgentTab: (registration: BrowserAgentTabRegistration) => void;
    unregisterAgentTab: (reference: BrowserAgentTabReference) => void;
    setAgentActiveTab: (reference: BrowserAgentTabReference) => void;
    setUserInteractionState: (state: BrowserAgentInteractionState) => void;
    setRecordingLease: (state: BrowserRecordingLease) => Promise<boolean>;
    recordingNetwork: (command: RecordingNetworkCommand) => Promise<RecordingNetworkReply>;
    recordingFiles: (command: RecordingFilesCommand) => Promise<RecordingFilesReply>;
    acknowledgeAgentInteraction: (state: BrowserAgentInteractionReady) => void;
    intervention: (
      input: import('../../shared/browser/browserIntervention').BrowserInterventionRequest,
    ) => Promise<import('../../shared/browser/browserIntervention').BrowserInterventionResult>;
    onAgentEnsureTab: (callback: (event: BrowserAgentSessionEvent) => void) => () => void;
    onAgentFocusTab: (callback: (event: BrowserAgentTabReference) => void) => () => void;
    onAgentCloseTab: (callback: (event: BrowserAgentTabReference) => void) => () => void;
    onAgentInteractionState: (
      callback: (event: BrowserAgentInteractionState) => void,
    ) => () => void;
    listImportSources: () => Promise<BrowserImportSourcesResult>;
    importData: (request: BrowserImportRequest) => Promise<BrowserImportResult>;
    listHistory: (query?: string, mode?: BrowserHistoryListMode) => Promise<BrowserHistoryListResult>;
    loadHistoryFavicon: (
      url: string,
      retry?: boolean,
    ) => Promise<import('../../shared/browser/browser').BrowserHistoryFaviconResult>;
    deleteHistory: (urls: string[]) => Promise<BrowserActionResult>;
    clearHistory: () => Promise<BrowserActionResult>;
    listDownloads: (query?: string) => Promise<BrowserDownloadListResult>;
    deleteDownloads: (ids: string[]) => Promise<BrowserActionResult>;
    clearDownloads: () => Promise<BrowserActionResult>;
    openDownload: (id: string) => Promise<BrowserActionResult>;
    revealDownload: (id: string) => Promise<BrowserActionResult>;
    getClearDataSummary: (range: BrowserClearDataRange) => Promise<BrowserClearDataSummaryResult>;
    clearBrowsingData: (request: BrowserClearDataRequest) => Promise<BrowserClearDataResult>;
  };
  terminal: {
    create: (request: TerminalCreateRequest) => Promise<TerminalCreateResult>;
    write: (request: TerminalWriteRequest) => Promise<TerminalActionResult>;
    resize: (request: TerminalResizeRequest) => Promise<TerminalActionResult>;
    close: (id: string) => Promise<TerminalActionResult>;
    onData: (callback: (event: TerminalDataEvent) => void) => () => void;
    onExit: (callback: (event: TerminalExitEvent) => void) => () => void;
    onStatus: (callback: (event: TerminalStatusEvent) => void) => () => void;
  };
  platform: string;
  arch: string;
  store: {
    get: <T = unknown>(key: string) => Promise<T>;
    set: <T>(key: string, value: T) => Promise<void>;
    patchAppConfig: <T extends object>(patch: Partial<T>) => Promise<T>;
    remove: (key: string) => Promise<void>;
  };
  shortcuts: {
    getSettings: () => Promise<ShortcutSettingsSnapshot>;
    saveSettings: (settings: ShortcutSettingsDraft) => Promise<ShortcutSaveResult>;
    beginCapture: () => Promise<boolean>;
    endCapture: () => Promise<void>;
    onAction: (callback: (event: ShortcutActionEvent) => void) => () => void;
  };
  plugins: {
    onOperationProgress: (callback: (progress: PluginOperationProgress) => void) => () => void;
  };
  marketplace: {
    resolveInstalled: (request: MarketplaceResolveRequest) => Promise<MarketplaceResolveResponse>;
    listSources: (kind?: MarketplacePluginKind) => Promise<MarketplaceSourcesResponse>;
    listCategories: (request: MarketplaceCategoryRequest) => Promise<MarketplaceCategoriesResponse>;
    search: (query: MarketplaceQuery) => Promise<MarketplaceSearchResponse>;
    checkUpdates: (
      request: MarketplaceUpdateCheckRequest,
    ) => Promise<MarketplaceUpdateCheckResponse>;
    detail: (request: MarketplaceDetailRequest) => Promise<MarketplaceDetailResponse>;
    install: (
      request: MarketplaceInstallRequest,
      context?: PluginOperationContext,
    ) => Promise<MarketplaceInstallResponse>;
  };
  skillWorkshop: import('../../shared/plugins/skillWorkshop').SkillWorkshopApi;
  skills: {
    list: () => Promise<{
      success: boolean;
      skills?: Skill[];
      error?: string;
      gatewayOffline?: boolean;
    }>;
    setEnabled: (
      options: {
        id: string;
        enabled: boolean;
      },
      context?: PluginOperationContext,
    ) => Promise<
      PluginOperationFeedback & {
        success: boolean;
        skills?: Skill[];
        error?: string;
        gatewayOffline?: boolean;
      }
    >;
    // Offline skill import from a folder or archive
    importPath: (
      sourcePath: string,
      context?: PluginOperationContext,
    ) => Promise<
      PluginOperationFeedback & {
        success: boolean;
        skillId?: string;
        error?: string;
        skills?: Skill[];
      }
    >;
    delete: (
      options: {
        id: string;
        source?: OpenClawSkillSource;
      },
      context?: PluginOperationContext,
    ) => Promise<PluginOperationFeedback & { success: boolean; skills?: Skill[]; error?: string }>;
  };
  extensions: {
    onRemovalConfirmed: (
      callback: (event: import('../../shared/plugins/extensions').ExtensionRemovalConfirmedEvent) => void,
    ) => () => void;
    dataInfo: (
      request: import('../../shared/plugins/extensions').ExtensionDataInfoRequest,
    ) => Promise<import('../../shared/plugins/extensions').ExtensionDataInfoResult>;
    list: () => Promise<{
      success: boolean;
      extensions: InstalledOpenClawExtension[];
      error?: string;
    }>;
    delete: (
      request: ExtensionDeleteRequest,
      context?: PluginOperationContext,
    ) => Promise<ExtensionDeleteResult>;
    terminateLockingProcess: (token: string) => Promise<ExtensionLockProcessTerminationResult>;
    setEnabled: (
      request: ExtensionSetEnabledRequest,
      context?: PluginOperationContext,
    ) => Promise<ExtensionSetEnabledResult>;
    updateConfiguration: (
      request: ExtensionUpdateConfigurationRequest,
      context?: PluginOperationContext,
    ) => Promise<ExtensionUpdateConfigurationResult>;
    importPath: (
      request: ExtensionImportRequest,
      context?: PluginOperationContext,
    ) => Promise<ExtensionImportResult>;
    onChanged: (callback: (event: ExtensionChangedEvent) => void) => () => void;
  };
  hooks: {
    list: () => Promise<{
      success: boolean;
      hooks?: HookEntryIPC[];
      workspaceDir?: string;
      managedHooksDir?: string;
      error?: string;
      gatewayOffline?: boolean;
    }>;
    importPath: (
      sourcePath: string,
      context?: PluginOperationContext,
    ) => Promise<
      PluginOperationFeedback & {
        success: boolean;
        hookId?: string;
        hooks?: HookEntryIPC[];
        workspaceDir?: string;
        managedHooksDir?: string;
        error?: string;
      }
    >;
    delete: (
      hookId: string,
      context?: PluginOperationContext,
    ) => Promise<
      PluginOperationFeedback & {
        success: boolean;
        hooks?: HookEntryIPC[];
        workspaceDir?: string;
        managedHooksDir?: string;
        error?: string;
      }
    >;
    setEnabled: (
      options: { id: string; enabled: boolean },
      context?: PluginOperationContext,
    ) => Promise<
      PluginOperationFeedback & {
        success: boolean;
        hooks?: HookEntryIPC[];
        workspaceDir?: string;
        managedHooksDir?: string;
        error?: string;
        gatewayOffline?: boolean;
      }
    >;
  };
  slashCommands: {
    list: (
      options?: import('@shared/cowork/slashCommands').ListSlashCommandsOptions,
    ) => Promise<import('@shared/cowork/slashCommands').ListSlashCommandsResult>;
  };
  mcpApps: import('../../shared/plugins/mcpApps').McpAppHostApi;
  mcp: {
    list: () => Promise<{
      success: boolean;
      servers?: McpServerConfig[];
      error?: string;
    }>;
    listExtensionServers: () => Promise<{
      success: boolean;
      extensionServers?: import('@shared/plugins/mcp').ExtensionProvidedMcpServer[];
      error?: string;
    }>;
    setExtensionEnabled: (
      input: import('@shared/plugins/mcp').ExtensionMcpEnabledInput,
      context?: PluginOperationContext,
    ) => Promise<import('@shared/plugins/mcp').ExtensionMcpMutationResult>;
    readExtensionSettings: (
      id: string,
    ) => Promise<import('@shared/plugins/mcp').ExtensionMcpSettingsResult>;
    previewImport: (source: McpImportSource) => Promise<McpTransferResult<McpImportPreview>>;
    commitImport: (
      input: McpImportCommitInput,
      context?: PluginOperationContext,
    ) => Promise<McpTransferResult<McpImportCommitReceipt>>;
    readImportResult: (query: McpImportResultQuery) => Promise<McpTransferResult<McpImportResultRead>>;
    listExport: () => Promise<McpTransferResult<McpExportRow[]>>;
    previewExport: (input: McpExportPreviewInput) => Promise<McpTransferResult<McpExportPreview>>;
    saveExport: (token: string) => Promise<McpTransferResult<McpExportSaveReceipt>>;
    create: (
      data: McpServerFormData,
      context?: PluginOperationContext,
    ) => Promise<
      PluginOperationFeedback & { success: boolean; servers?: McpServerConfig[]; error?: string }
    >;
    update: (
      id: string,
      data: Partial<McpServerFormData>,
      context?: PluginOperationContext,
    ) => Promise<
      PluginOperationFeedback & { success: boolean; servers?: McpServerConfig[]; error?: string }
    >;
    delete: (
      id: string,
      context?: PluginOperationContext,
    ) => Promise<
      PluginOperationFeedback & { success: boolean; servers?: McpServerConfig[]; error?: string }
    >;
    setEnabled: (
      options: {
        id: string;
        enabled: boolean;
      },
      context?: PluginOperationContext,
    ) => Promise<
      PluginOperationFeedback & { success: boolean; servers?: McpServerConfig[]; error?: string }
    >;
    syncConfig: (
      context?: PluginOperationContext,
    ) => Promise<PluginOperationFeedback & { success: boolean; tools: number; error?: string }>;
    probe: (
      id: string,
    ) => Promise<{ success: boolean; result?: McpProbeResultIPC; error?: string }>;
    readResource: (options: {
      id: string;
      uri: string;
    }) => Promise<{ success: boolean; result?: McpReadResourceResultIPC; error?: string }>;
    onConfigSyncStart: (callback: (data?: { requestId?: string }) => void) => () => void;
    onConfigSyncDone: (
      callback: (data: { tools: number; error?: string; requestId?: string }) => void,
    ) => () => void;
  };
  appPlugins: import('../../../plugins/sdk/app-plugin-sdk/contracts').AppPluginBridge;
  agents: {
    runtimes: () => Promise<AgentResult<AgentExecutionAvailability[]>>;
    delete: (agentId: string) => Promise<AgentResult<void>>;
    save: (input: AgentProfileInput) => Promise<AgentResult<Agent>>;
    readFile: (agentId: string, name: AgentFileName) => Promise<AgentResult<AgentFileSnapshot>>;
    writeFile: (
      agentId: string,
      name: AgentFileName,
      content: string,
      expected: AgentFileSnapshot,
    ) => Promise<AgentResult<AgentFileSnapshot>>;
    list: () => Promise<Agent[]>;
  };
  api: {
    fetch: (options: ApiFetchOptions) => Promise<ApiResponse>;
    testBuiltinModel: (
      request: import('../../shared/network/network').BuiltinModelProbeRequest,
    ) => Promise<import('../../shared/network/network').BuiltinModelProbeResult>;
    cancelFetch: (requestId: string) => Promise<void>;
    getOutboundHeaderPolicy: () => Promise<import('../../shared/network/network').OutboundHeaderPolicyView>;
    onOutboundHeaderPolicyChanged: (callback: () => void) => () => void;
  };
  getApiConfig: () => Promise<CoworkApiConfig | null>;
  checkApiConfig: (options?: {
    probeModel?: boolean;
  }) => Promise<{ hasConfig: boolean; config: CoworkApiConfig | null; error?: string }>;
  saveApiConfig: (config: CoworkApiConfig) => Promise<{ success: boolean; error?: string }>;
  generateSessionTitle: (request: GenerateSessionTitleRequest) => Promise<string | null>;
  getRecentCwds: (limit?: number) => Promise<string[]>;
  openclaw: {
    computerControl: {
      get: () => Promise<import('../../shared/security/computerControl').ComputerControlResult>;
      setEnabled: (
        enabled: boolean,
      ) => Promise<import('../../shared/security/computerControl').ComputerControlResult>;
    };
    worktrees: {
      getSettings: () => Promise<import('../../shared/openclaw/worktrees').WorktreeSettingsResult>;
      saveSettings: (
        input: import('../../shared/openclaw/worktrees').WorktreeSettingsUpdate,
      ) => Promise<import('../../shared/openclaw/worktrees').WorktreeSettingsResult>;
      list: () => Promise<
        import('../../shared/openclaw/worktrees').WorktreeResult<
          import('../../shared/openclaw/worktrees').ManagedWorktree[]
        >
      >;
      restore: (
        id: string,
      ) => Promise<import('../../shared/openclaw/worktrees').WorktreeResult<boolean>>;
      remove: (
        id: string,
      ) => Promise<
        import('../../shared/openclaw/worktrees').WorktreeResult<
          import('../../shared/openclaw/worktrees').WorktreeRemoveResult
        >
      >;
      clean: () => Promise<
        import('../../shared/openclaw/worktrees').WorktreeResult<
          import('../../shared/openclaw/worktrees').WorktreeCleanResult
        >
      >;
    };
    externalAgents: {
      getSettings: () => Promise<{
        success: boolean;
        settings?: ExternalAgentSettings;
        error?: string;
      }>;
      setSettings: (settings: ExternalAgentSettings) => Promise<{
        success: boolean;
        settings?: ExternalAgentSettings;
        error?: string;
      }>;
      test: (agentId: ExternalAgentId) => Promise<ExternalAgentTestResult>;
    };
    approvals: {
      list: () => Promise<{
        success: boolean;
        requests: ApprovalRequest[];
        error?: string;
      }>;
      resolve: (
        id: string,
        decision: ApprovalDecision,
        kind: ApprovalKind,
      ) => Promise<{ success: boolean; error?: string }>;
      onRequested: (callback: (request: ApprovalRequest) => void) => () => void;
      onResolved: (callback: (resolved: ApprovalResolved) => void) => () => void;
      onSnapshot: (callback: (requests: ApprovalRequest[]) => void) => () => void;
    };
    engine: {
      getStatus: () => Promise<{ success: boolean; status?: OpenClawEngineStatus; error?: string }>;
      startGateway: () => Promise<import('../../shared/openclaw/engineStatus').EngineCommandResult>;
      collectDiagnostics: (
        query: import('../../shared/openclaw/engineDiagnostics').EngineDiagnosticsQuery,
      ) => Promise<import('../../shared/openclaw/engineDiagnostics').EngineDiagnosticResult>;
      cancelDiagnostics: (
        query: import('../../shared/openclaw/engineDiagnostics').EngineDiagnosticsQuery,
      ) => Promise<import('../../shared/openclaw/engineDiagnostics').EngineDiagnosticResult>;
      restartGateway: () => Promise<{
        success: boolean;
        status?: OpenClawEngineStatus;
        error?: string;
      }>;
      getPort: () => Promise<{
        success: boolean;
        port?: number;
        activePort?: number;
        requiresRestart?: boolean;
        error?: string;
      }>;
      getToken: () => Promise<{ success: boolean; token?: string; error?: string }>;
      readAssistantMediaDataUrl: (
        request: import('../../shared/openclaw/assistantMedia').OpenClawAssistantMediaRequest,
      ) => Promise<import('../../shared/openclaw/assistantMedia').OpenClawAssistantMediaResult>;
      saveAssistantDelivery: (
        request: import('../../shared/openclaw/assistantMedia').OpenClawAssistantDeliverySaveRequest,
      ) => Promise<import('../../shared/openclaw/assistantMedia').OpenClawAssistantDeliverySaveResult>;
      prepareAssistantMediaPlayback: (
        request: import('../../shared/openclaw/assistantMedia').OpenClawAssistantMediaPlaybackRequest,
      ) => Promise<
        import('../../shared/openclaw/assistantMedia').OpenClawAssistantMediaPlaybackResult
      >;
      releaseAssistantMediaPlayback: (
        request: import('../../shared/openclaw/assistantMedia').OpenClawAssistantMediaReleaseRequest,
      ) => Promise<
        import('../../shared/openclaw/assistantMedia').OpenClawAssistantMediaReleaseResult
      >;
      setPort: (port: number) => Promise<{
        success: boolean;
        error?: string;
        errorCode?: GatewayPortSetErrorCode;
        requiresRestart?: boolean;
      }>;
      getSystemPromptReplacementRules: () => Promise<{
        success: boolean;
        rules?: SystemPromptReplacementRule[];
        error?: string;
      }>;
      setSystemPromptReplacementRules: (rules: SystemPromptReplacementRule[]) => Promise<{
        success: boolean;
        rules?: SystemPromptReplacementRule[];
        error?: string;
      }>;
      openTerminal: (cwd?: string) => Promise<{
        success: boolean;
        error?: string;
        status?: OpenClawEngineStatus;
      }>;
      onProgress: (callback: (status: OpenClawEngineStatus) => void) => () => void;
    };
    history: {
      getToolInputs: (params: { sessionKey: string; toolCallIds: string[] }) => Promise<{
        success: boolean;
        inputs?: Record<string, { name?: string; input: unknown }>;
        error?: string;
      }>;
      getCompactionDetails: (params: { sessionKey: string; entryIds: string[] }) => Promise<{
        success: boolean;
        details?: Record<string, { summary?: string; tokensBefore?: number; tokensAfter?: number }>;
        error?: string;
      }>;
    };
    models: {
      list: (options?: import('@shared/openclaw/models').OpenClawModelsListOptions) =>
        Promise<import('@shared/openclaw/models').OpenClawModelsListResult>;
      onChanged: (callback: () => void) => () => void;
    };
    memory: {
      getOverview: (agentId?: string) => Promise<MemoryOverviewResult>;
      getIndexStatus: (agentId?: string) => Promise<MemoryIndexStatusResult>;
      getDocument: (relativePath: string, agentId?: string) => Promise<MemoryDocumentResult>;
      search: (query: string, agentId?: string) => Promise<MemorySearchResult>;
      browseLibrary: (request: MemoryLibraryBrowseRequest) => Promise<MemoryLibraryResult<MemoryLibraryBrowse>>;
      readLibraryEntry: (request: MemoryLibraryReadRequest) => Promise<MemoryLibraryResult<MemoryLibraryDetail>>;
    };
    usage: {
      getDaily: (
        options: import('../../shared/openclaw/usage').UsageStatsOptions,
      ) => Promise<import('../../shared/openclaw/usage').DailyTokenUsageResult>;
    };
  };
  ipcRenderer: {
    send: (channel: string, ...args: unknown[]) => void;
    on: (channel: string, func: (...args: unknown[]) => void) => () => void;
  };
  repairMode?: ApplicationRepairModeApi;
  window: {
    minimize: () => void;
    toggleMaximize: () => void;
    close: () => void;
    isMaximized: () => Promise<boolean>;
    showSystemMenu: (position: { x: number; y: number }) => void;
    onStateChanged: (callback: (state: WindowState) => void) => () => void;
  };
  workspaceWindow: {
    prepareSurface: () => Promise<
      import('../../shared/cowork/workspaceWindow').WorkspaceSurfaceGrant | null
    >;
    updateSurface: (
      update: import('../../shared/cowork/workspaceWindow').WorkspaceSurfaceUpdate,
    ) => void;
    closeSurface: (id: string) => void;
    onSurfaceInvalidated: (
      callback: (
        state: import('../../shared/cowork/workspaceWindow').WorkspaceSurfaceInvalidated,
      ) => void,
    ) => () => void;
    getWindowState: (
      generation: string,
    ) => Promise<import('../../shared/cowork/workspaceWindow').WorkspaceNativeWindowState | null>;
    control: (
      generation: string,
      action: import('../../shared/cowork/workspaceWindow').WorkspaceWindowControl,
      position?: { x: number; y: number },
    ) => void;
    onInvalidated: (
      callback: (state: import('../../shared/cowork/workspaceWindow').WorkspaceWindowState) => void,
    ) => () => void;
    prepare: () => Promise<
      import('../../shared/cowork/workspaceWindow').WorkspaceWindowGrant | null
    >;
    update: (update: import('../../shared/cowork/workspaceWindow').WorkspaceWindowUpdate) => void;
    setDetached: (
      generation: string,
      detached: boolean,
    ) => Promise<import('../../shared/cowork/workspaceWindow').WorkspaceWindowResult>;
    focusMain: () => void;
    focus: () => void;
    onStateChanged: (
      callback: (state: import('../../shared/cowork/workspaceWindow').WorkspaceWindowState) => void,
    ) => () => void;
  };
  cowork: {
    exportSession: (
      input: import('../../shared/cowork/sessionExport').CoworkSessionExportInput,
      onProgress?: (progress: import('../../shared/cowork/sessionExport').CoworkSessionExportProgress) => void,
    ) => Promise<import('../../shared/cowork/sessionExport').CoworkSessionExportResult>;
    diagnostics: {
      list: (query: { sessionId: string; cursor?: string }) => Promise<DiagnosticListResult>;
      read: (query: DiagnosticQuery) => Promise<DiagnosticReadResult>;
      refresh: (query: DiagnosticQuery & { snapshotId: string }) => Promise<DiagnosticReadResult>;
      collect: (query: DiagnosticQuery & { snapshotId: string }) => Promise<DiagnosticReadResult>;
      cancel: (query: DiagnosticQuery & { snapshotId: string }) => Promise<{ success: boolean }>;
      onProgress: (callback: (progress: DiagnosticScanProgress) => void) => () => void;
      onHistory: (callback: (update: DiagnosticHistoryUpdate) => void) => () => void;
      export: (query: DiagnosticQuery & { snapshotId: string }) => Promise<DiagnosticExportResult>;
    };
    review: {
      load: (query: SessionReviewQuery) => Promise<SessionReviewResult>;
      file: (
        query: SessionReviewQuery,
        relative: string,
        action: SessionReviewFileAction,
      ) => Promise<SessionReviewFileResult>;
    };
    startSession: (options: {
      modelRef?: string;
      externalRuntimeModel?: AssistantRuntimeModelOverride;
      requireExternalModel?: true;
      appWorkspaceRequestId?: string;
      rendererDispatch?: boolean;
      prompt: string;
      gatewayPrompt?: string;
      cwd?: string;
      title?: string;
      activeSkillIds?: string[];
      agentId?: string;
      attachments?: CoworkAttachmentPayload[];
      clientTurnId?: string;
      startedAt?: number;
      worktree?: boolean;
    }) => Promise<{
      success: boolean;
      session?: CoworkSession;
      appWorkspaceAdopted?: true;
      error?: string;
      code?: string;
      engineStatus?: OpenClawEngineStatus;
      timing?: SessionRunTiming;
      nativeTitleTarget?: import('../../shared/cowork/sessionTitle').SessionTitleTarget;
      cancelled?: boolean;
      worktreeInitialCommit?: import('../../shared/cowork/worktreeInitialCommit').WorktreeInitialCommitOffer;
    }>;
    cancelSessionStart: (
      input: import('../../shared/cowork/sessionStart').CancelSessionStartInput,
    ) => Promise<import('../../shared/cowork/sessionStart').CancelSessionStartResult>;
    confirmWorktreeInitialCommit: (
      input: import('../../shared/cowork/worktreeInitialCommit').WorktreeInitialCommitInput,
    ) => Promise<import('../../shared/cowork/worktreeInitialCommit').WorktreeInitialCommitResult>;
    dismissWorktreeInitialCommit: (offerId: string) => Promise<void>;
    onNativeSessionDispatch: (
      callback: (
        request: import('../../shared/cowork/nativeSessionDispatch').NativeSessionDispatchRequest,
      ) => void,
    ) => () => void;
    respondNativeSessionDispatch: (
      response: import('../../shared/cowork/nativeSessionDispatch').NativeSessionDispatchResponse,
    ) => Promise<{ success: boolean }>;
    stopSession: (sessionId: string) => Promise<{ success: boolean; error?: string }>;
    deleteSession: (
      sessionId: string,
      expected?: import('../../shared/cowork/subagentDetails').CoworkSubagentConversationIdentity,
    ) => Promise<{ success: boolean; error?: string }>;
    copySession: (
      input: import('../../shared/cowork/sessionCopy').CopyCoworkSessionInput,
    ) => Promise<{
      success: boolean;
      /** On failure, an existing target retained for inspection; it is not a successful copy. */
      session?: CoworkSession;
      errorCode?: import('../../shared/cowork/sessionCopy').SessionCopyErrorCode;
      error?: string;
    }>;
    forkSession: (
      input: import('../../shared/cowork/sessionFork').ForkCoworkSessionInput,
    ) => Promise<{
      success: boolean;
      /** On failure, an existing target retained for inspection; it is not a successful fork. */
      session?: CoworkSession;
      error?: string;
    }>;
    deleteSessions: (
      sessionIds: string[],
    ) => Promise<{ success: boolean; error?: string; deletedSessionIds?: string[] }>;
    setSessionPinned: (options: {
      sessionId: string;
      pinned: boolean;
    }) => Promise<{ success: boolean; error?: string }>;
    renameSession: (options: RenameSessionRequest) => Promise<{ success: true; title: string } | { success: false }>;
    setSessionPermissionMode: (options: {
      sessionId: string;
      permissionMode: PermissionMode;
      deferIfActive?: boolean;
    }) => Promise<{
      success: boolean;
      deferred?: boolean;
      error?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    setSessionWorkspace: (input: SetSessionWorkspaceInput) => Promise<SetSessionWorkspaceResult>;
    onSessionWorkspaceChanged: (callback: (change: SessionWorkspaceChange) => void) => () => void;
    getSession: (
      sessionId: string,
    ) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    getSessionDetails: (sessionId: string) => Promise<CoworkSessionDetailsResult>;
    getGatewaySessionId: (
      sessionId: string,
    ) => Promise<{ success: boolean; sessionId?: string; error?: string }>;
    remoteManaged: (
      sessionId: string,
    ) => Promise<{ success: boolean; remoteManaged: boolean; error?: string }>;
    getSessionRuntimeStatus: (
      sessionId: string,
      options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
    ) => Promise<SessionRuntimeSnapshot & { success: boolean; error?: string }>;
    getSessionRuntimeStatuses: (
      sessionIds: string[],
      options?: { includeSubagents?: boolean; forceRefresh?: boolean; fullScan?: boolean },
    ) => Promise<{
      success: boolean;
      statuses: Record<string, SessionRuntimeSnapshot>;
      error?: string;
    }>;
    beginSessionRun: (input: BeginSessionRunInput) => Promise<{
      success: boolean;
      timing?: SessionRunTiming;
      snapshot?: SessionRuntimeSnapshot;
      errorCode?: SessionRunBeginErrorCode;
      error?: string;
    }>;
    markPluginSubmissionStarted: (input: {
      sessionId: string;
      clientTurnId: string;
    }) => Promise<{ success: boolean; error?: string }>;
    abortPluginSubmissionBeforeSend: (input: {
      sessionId: string;
      clientTurnId: string;
    }) => Promise<{ success: boolean; error?: string }>;
    bindSessionRun: (input: { id: string; rootRunId: string }) => Promise<{
      success: boolean;
      timing?: SessionRunTiming;
      error?: string;
    }>;
    listSessionRuns: (sessionId: string) => Promise<{
      success: boolean;
      timings: SessionRunTiming[];
      error?: string;
    }>;
    markSessionRunUnknown: (input: SessionRunUnknownInput) => Promise<{
      success: boolean;
      snapshot?: SessionRuntimeSnapshot;
      error?: string;
    }>;
    authorizeUnknownSessionFollowup: (
      input: UnknownSessionFollowupInput,
    ) => Promise<UnknownSessionFollowupResult>;
    failSessionRun: (input: { sessionId: string; id: string; endedAt: number }) => Promise<{
      success: boolean;
      snapshot?: SessionRuntimeSnapshot;
      error?: string;
    }>;
    patchSessionModel: (options: {
      sessionId: string;
      model: string;
      agentId?: string;
    }) => Promise<{
      success: boolean;
      modelRef?: string;
      appliesTo?: 'next-turn' | 'subsequent-calls';
      source?: 'gateway' | 'local-cache' | 'agent-default';
      error?: string;
    }>;
    getSessionModel: (options: { sessionId: string; agentId?: string }) => Promise<{
      success: boolean;
      modelRef?: string;
      source?: 'gateway' | 'local-cache' | 'agent-default';
      error?: string;
    }>;
    listSessionDirectory: (agentId?: string) => Promise<{
      success: boolean;
      entries?: import('@shared/cowork/sessionDirectory').SessionDirectoryEntry[];
      error?: string;
    }>;
    readSessionSummaries: (
      sessionIds: string[],
    ) => Promise<{ success: boolean; sessions?: CoworkSessionSummary[]; error?: string }>;
    listSessionSearchSummaries: () => Promise<{
      success: boolean;
      sessions?: CoworkSessionSummary[];
      error?: string;
    }>;
    searchSessionMessages: (
      query: string,
      options?: import('@shared/cowork/sessionSearch').CoworkSessionSearchOptions,
    ) => Promise<import('@shared/cowork/sessionSearch').CoworkSessionMessageSearchResult>;
    getSessionGoal: (sessionId: string) => Promise<{
      success: boolean;
      goal?: import('@shared/cowork/sessionGoal').SessionGoal | null;
      error?: string;
    }>;
    mutateSessionGoal: (
      sessionId: string,
      request: import('@shared/cowork/sessionGoal').SessionGoalMutationRequest,
    ) => Promise<{
      success: boolean;
      mutation?: import('@shared/cowork/sessionGoal').SessionGoalMutationResult;
      goal?: import('@shared/cowork/sessionGoal').SessionGoal | null;
      execution?: import('@shared/cowork/sessionGoal').GoalExecutionSnapshot;
      error?: string;
    }>;
    getAutomaticErrorRetry: (sessionId: string) => Promise<{
      success: boolean;
      presentation?: import('@shared/cowork/automaticErrorRetry').AutomaticErrorRetryPresentation | null;
      presentations?: import('@shared/cowork/automaticErrorRetry').AutomaticErrorRetryPresentation[];
      error?: string;
    }>;
    getAutomaticErrorRetryActivity: () => Promise<
      import('@shared/cowork/automaticErrorRetry').AutomaticErrorRetryActivitySnapshot | null
    >;
    onAutomaticErrorRetryChanged: (
      callback: (value: import('@shared/cowork/automaticErrorRetry').AutomaticErrorRetryPresentation) => void,
    ) => () => void;
    getGoalExecution: (sessionId: string) => Promise<{
      success: boolean;
      execution?: import('@shared/cowork/sessionGoal').GoalExecutionSnapshot;
      error?: string;
    }>;
    continueGoal: (sessionId: string) => Promise<{
      success: boolean;
      execution?: import('@shared/cowork/sessionGoal').GoalExecutionSnapshot;
      error?: string;
    }>;
    restartCompletedGoalForFeedback: (
      sessionId: string,
      goalId: string,
      objective?: string,
    ) => Promise<{
      success: boolean;
      objective?: string;
      error?: string;
    }>;
    respondToInteraction: (options: {
      requestId: string;
      result: CoworkInteractionResult;
    }) => Promise<{ success: boolean; error?: string }>;
    replayPendingInteractions: () => Promise<{ success: boolean; count: number }>;
    getConfig: () => Promise<{ success: boolean; config?: CoworkConfig; error?: string }>;
    setConfig: (
      config: CoworkConfigUpdate,
    ) => Promise<
      | { success: true; config: CoworkConfig }
      | { success: false; error?: string; engineStatus?: OpenClawEngineStatus }
    >;
    sessionStorage: SessionStorageApi;
    getAgentRuntimeSettings: () => Promise<{
      success: boolean;
      settings?: AgentRuntimeSettings;
      error?: string;
    }>;
    setAgentRuntimeSettings: (settings: AgentRuntimeSettings) => Promise<{
      success: boolean;
      changed?: boolean;
      settings?: AgentRuntimeSettings;
      error?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    getWindowsSandboxStatus: () => Promise<
      import('@shared/security/windowsSandbox').WindowsSandboxStatus
    >;
    initializeWindowsSandbox: () => Promise<
      import('@shared/security/windowsSandbox').WindowsSandboxOperationResult
    >;
    repairWindowsSandbox: () => Promise<
      import('@shared/security/windowsSandbox').WindowsSandboxOperationResult
    >;
    openWindowsSandboxDiagnostics: () => Promise<{ success: boolean; error?: string }>;
    setDefaultModel: (options: {
      modelId: string;
      providerKey?: string;
      modelRef?: string;
      agentId?: string;
    }) => Promise<{ success: boolean; error?: string }>;
    onSessionActivity: (
      callback: (data: { sessionId: string; kind: 'user' | 'other'; timestamp: number }) => void,
    ) => () => void;
    onStreamInteraction: (
      callback: (data: import('../../shared/cowork/interactions/askUserQuestion').AskUserInteractionEnvelope) => void,
    ) => () => void;
    onStreamInteractionDismiss: (callback: (data: { requestId: string }) => void) => () => void;
    onStreamComplete: (
      callback: (data: {
        sessionId: string;
        finalStatus: 'idle' | 'running' | 'completed' | 'error';
      }) => void,
    ) => () => void;
    onStreamError: (callback: (data: { sessionId: string; error: string }) => void) => () => void;
    onSessionsChanged: (callback: () => void) => () => void;
    onGoalExecutionChanged: (
      callback: (snapshot: import('@shared/cowork/sessionGoal').GoalExecutionSnapshot) => void,
    ) => () => void;
    onSessionGoalChanged: (callback: (data: { sessionId: string }) => void) => () => void;
    getSwarmSnapshot: import('../../shared/cowork/swarm').SwarmApi['getSwarmSnapshot'];
    getSubTaskStatus: (
      sessionId?: string,
      forceRefresh?: boolean,
    ) => Promise<import('../../shared/cowork/subagentDetails').CoworkSubagentStatusResult>;
    findSubTaskChild: (
      sessionId: string,
      childSessionKey: string,
    ) => Promise<import('../../shared/cowork/subagentDetails').CoworkSubagentFindChildResult>;
    getSubTaskDetails: (
      sessionKey: string,
      taskId?: string,
    ) => Promise<CoworkSubagentDetailsResult>;
    getSubagentConversation: (
      parentSessionId: string,
      sessionKey: string,
      sessionId: string,
    ) => Promise<import('../../shared/cowork/subagentDetails').CoworkSubagentConversationResult>;
    listSubTaskDescendants: (sessionId: string) => Promise<CoworkSubagentDescendantsResult>;
    listSubTaskChildren: (
      sessionId: string,
      parentTaskId?: string,
      cursor?: string,
    ) => Promise<import('../../shared/cowork/subagentDetails').CoworkSubagentChildrenResult>;
    controlSubTask: (
      sessionId: string,
      taskId: string,
      action: import('../../shared/cowork/subagentDetails').CoworkSubagentAction,
    ) => Promise<import('../../shared/cowork/subagentDetails').CoworkSubagentControlResult>;
    onSubtasksChanged: (callback: (event: CoworkSubtaskChangedEvent) => void) => () => void;
  };
  localTts: {
    getStatus: (
      modelId: import('../../shared/speech/localTts').LocalTtsModelId,
    ) => Promise<import('../../shared/speech/localTts').LocalTtsStatus>;
  };
  localAsr: {
    stageAttachment: (
      source: string,
      workspace: string,
    ) => Promise<import('../../shared/speech/localAsr').StageAudioAttachmentResult>;
    getStatus: (
      modelId: import('../../shared/speech/localAsr').LocalAsrModelId,
    ) => Promise<import('../../shared/speech/localAsr').LocalAsrStatus>;
    transcribe: (
      audio: Uint8Array,
      options: import('../../shared/speech/localAsr').LocalAsrTranscribeOptions,
    ) => Promise<import('../../shared/speech/localAsr').LocalAsrTranscribeResult>;
  };
  onlineAsr: {
    transcribe: (request: import('../../shared/speech/onlineAsr').OnlineAsrTranscribeRequest) => Promise<import('../../shared/speech/onlineAsr').OnlineAsrTranscribeResult>;
    cancelTranscription: (requestId: string) => Promise<void>;
    getStatus: () => Promise<import('../../shared/speech/onlineAsr').OnlineAsrStatus>;
    getConfiguration: () => Promise<import('../../shared/speech/onlineAsr').OnlineAsrConfiguration>;
    saveConfiguration: (
      update: import('../../shared/speech/onlineAsr').OnlineAsrConfigurationUpdate,
    ) => Promise<void>;
    clearConfiguration: () => Promise<void>;
    start: (
      options: import('../../shared/speech/onlineAsr').OnlineAsrStartOptions,
    ) => Promise<import('../../shared/speech/onlineAsr').OnlineAsrSession>;
    appendAudio: (sessionId: string, audioBase64: string) => Promise<void>;
    close: (sessionId: string) => Promise<void>;
    onEvent: (
      callback: (event: import('../../shared/speech/onlineAsr').OnlineAsrEvent) => void,
    ) => () => void;
  };
  onlineTts: {
    getStatus: () => Promise<import('../../shared/speech/onlineTts').OnlineTtsStatus>;
    getConfiguration: () => Promise<import('../../shared/speech/onlineTts').OnlineTtsConfiguration>;
    saveConfiguration: (
      update: import('../../shared/speech/onlineTts').OnlineTtsConfigurationUpdate,
    ) => Promise<void>;
    clearConfiguration: () => Promise<void>;
  };
  realtimeVoice: import('../../shared/speech/realtimeVoice').RealtimeVoiceBridge;
  speechSynthesis: {
    speak: (
      text: string,
    ) => Promise<import('../../shared/speech/speechSynthesis').SpeechSynthesisResult>;
    previewBuiltin: (
      request: import('../../shared/speech/speechSynthesis').BuiltinSpeechPreviewRequest,
    ) => Promise<import('../../shared/speech/speechSynthesis').BuiltinSpeechPreviewResult>;
    cancelBuiltinPreview: (requestId: string) => Promise<void>;
  };
  mediaGenerationModels: {
    getConfiguration: (
      kind: import('../../shared/providers/mediaGenerationModels').MediaGenerationModelKind,
    ) => Promise<
      import('../../shared/providers/mediaGenerationModels').MediaGenerationModelConfigurationResult
    >;
    saveConfiguration: (
      kind: import('../../shared/providers/mediaGenerationModels').MediaGenerationModelKind,
      configuration: import('../../shared/providers/mediaGenerationModels').MediaGenerationModelConfiguration,
    ) => Promise<void>;
  };
  mediaCapture: {
    armSystemAudio: (surface?: MediaCaptureSurface) => Promise<void>;
  };
  localSpeechModels: {
    list: () => Promise<import('../../shared/speech/localSpeechModels').LocalSpeechModelListResult>;
    install: (
      kind: import('../../shared/speech/localSpeechModels').LocalSpeechModelKind,
      id: string,
    ) => Promise<import('../../shared/speech/localSpeechModels').LocalSpeechModelInstallResult>;
    remove: (
      kind: import('../../shared/speech/localSpeechModels').LocalSpeechModelKind,
      id: string,
    ) => Promise<import('../../shared/speech/localSpeechModels').LocalSpeechModelInstallResult>;
    onChanged: (
      callback: (
        status: import('../../shared/speech/localSpeechModels').LocalSpeechModelStatus,
      ) => void,
    ) => () => void;
  };
  sessionGroup: {
    list: () => Promise<{ success: boolean; groups?: SessionGroup[]; error?: string }>;
    create: (input: { name: string; color?: string }) => Promise<{
      success: boolean;
      group?: SessionGroup;
      error?: string;
    }>;
    update: (
      id: string,
      input: { name?: string; color?: string; sortOrder?: number },
    ) => Promise<{ success: boolean; group?: SessionGroup; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; error?: string }>;
    moveSession: (
      sessionId: string,
      groupId: string | null,
    ) => Promise<{ success: boolean; error?: string }>;
    reorder: (groupIds: string[]) => Promise<{ success: boolean; error?: string }>;
  };
  dialog: {
    getPathForFile: (file: File) => string;
    saveTextFile: (options: SaveTextFileOptions) => Promise<SaveTextFileResult>;
    selectDirectory: () => Promise<{ success: boolean; path: string | null }>;
    selectFile: (options?: {
      title?: string;
      filters?: { name: string; extensions: string[] }[];
    }) => Promise<{ success: boolean; path: string | null }>;
    selectFiles: (options?: {
      title?: string;
      filters?: { name: string; extensions: string[] }[];
    }) => Promise<{ success: boolean; paths: string[]; error?: string }>;
    selectFolders: (options?: { title?: string }) => Promise<{
      success: boolean;
      paths: string[];
      error?: string;
    }>;
    saveInlineFile: (options: {
      dataBase64: string;
      fileName?: string;
      mimeType?: string;
      cwd?: string;
    }) => Promise<{ success: boolean; path: string | null; error?: string }>;
    readFileAsDataUrl: (
      filePath: string,
    ) => Promise<{ success: boolean; dataUrl?: string; error?: string }>;
  };
  shell: {
    showAttachmentContextMenu: () => Promise<'open' | 'open-with-system' | 'show-in-folder' | null>;
    showImageContextMenu: (imageUrl: string) => Promise<{ success: boolean; error?: string }>;
    openPath: (
      filePath: string,
      workingDirectory?: string,
    ) => Promise<{ success: boolean; error?: string; notFound?: boolean }>;
    openPathWith: (filePath: string) => Promise<{
      success: boolean;
      error?: string;
      notFound?: boolean;
      unavailable?: boolean;
    }>;
    listWorkspaceDirectory: (
      sessionId: string,
      relativeDirectory?: string,
    ) => Promise<WorkspaceDirectoryListResult>;
    readWorkspaceFileClipboard: () => Promise<
      import('../../shared/preview/workspaceFiles').WorkspaceFileClipboardResult<
        import('../../shared/preview/workspaceFiles').WorkspaceFileClipboardSnapshot
      >
    >;
    writeWorkspaceFileClipboard: (
      request: import('../../shared/preview/workspaceFiles').WorkspaceFileClipboardWriteRequest,
    ) => Promise<
      import('../../shared/preview/workspaceFiles').WorkspaceFileClipboardResult<
        import('../../shared/preview/workspaceFiles').WorkspaceFileClipboardSnapshot
      >
    >;
    prepareWorkspaceFilePaste: (
      request: import('../../shared/preview/workspaceFiles').WorkspaceFilePasteTarget,
    ) => Promise<
      import('../../shared/preview/workspaceFiles').WorkspaceFileClipboardResult<
        import('../../shared/preview/workspaceFiles').WorkspaceFilePastePreparation
      >
    >;
    pasteWorkspaceFiles: (
      request: import('../../shared/preview/workspaceFiles').WorkspaceFilePasteRequest,
    ) => Promise<
      import('../../shared/preview/workspaceFiles').WorkspaceFileClipboardResult<
        import('../../shared/preview/workspaceFiles').WorkspaceFilePasteOutcome
      >
    >;
    prepareWorkspaceFileMutation: (
      request: import('../../shared/preview/workspaceFiles').WorkspaceFileMutationTarget,
    ) => Promise<
      import('../../shared/preview/workspaceFiles').WorkspaceFileClipboardResult<
        import('../../shared/preview/workspaceFiles').WorkspaceFileMutationPreparation
      >
    >;
    mutateWorkspaceFile: (
      request: import('../../shared/preview/workspaceFiles').WorkspaceFileMutationRequest,
    ) => Promise<
      import('../../shared/preview/workspaceFiles').WorkspaceFileClipboardResult<
        import('../../shared/preview/workspaceFiles').WorkspaceFileMutationOutcome
      >
    >;
    prepareMessageFileLink: (
      request: import('../../shared/preview/messageFileLink').PrepareMessageFileLinkRequest,
    ) => Promise<import('../../shared/preview/messageFileLink').PrepareMessageFileLinkResult>;
    readPreviewFile: (
      filePath: string,
      workingDirectory?: string,
    ) => Promise<FilePreviewReadResult>;
    authorizePreviewFileEdit: (
      request: FilePreviewEditAuthorizationRequest,
    ) => Promise<FilePreviewEditAuthorizationResult>;
    revokePreviewFileEdit: (editToken: string) => Promise<void>;
    writePreviewFile: (request: FilePreviewWriteRequest) => Promise<FilePreviewWriteResult>;
    showItemInFolder: (
      filePath: string,
      workingDirectory?: string,
    ) => Promise<{ success: boolean; error?: string; notFound?: boolean }>;
    openExternal: (url: string) => Promise<{ success: boolean; error?: string }>;
    openLocalHtmlExternal: (previewUrl: string) => Promise<{ success: boolean; error?: string }>;
  };
  imagePreview: {
    open: (
      request: import('../../shared/preview/imagePreview').ImagePreviewOpenRequest,
    ) => Promise<import('../../shared/preview/imagePreview').ImagePreviewOpenResult>;
  };
  autoLaunch: {
    get: () => Promise<{ enabled: boolean }>;
    set: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  };
  preventSleep: {
    get: () => Promise<{ enabled: boolean }>;
    set: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  };
  initialization: AppInitializationWindowContext & {
    openSupport: (
      action: import('../../shared/app/startup/history').StartupSupportAction,
    ) => Promise<import('../../shared/app/startup/history').StartupSupportResult>;
    selectHistoryWorkspace: (input: {
      sessionId: string;
    }) => Promise<import('../../shared/app/startup/history').HistoryWorkspaceResult>;
    getState: () => Promise<AppInitializationState>;
    confirmDowngrade: (input: { requestId: string }) => Promise<{ confirmed: boolean }>;
    relaunch: () => Promise<void>;
    onChanged: (callback: (state: AppInitializationState) => void) => () => void;
  };
  appInfo: {
    getVersion: () => Promise<string>;
    getOpenclawVersion: () => Promise<string>;
    getSystemLocale: () => Promise<string>;
  };
  appUpdate: {
    getState: () => Promise<AppUpdateState>;
    check: () => Promise<AppUpdateState>;
    download: () => Promise<AppUpdateActionResult>;
    quitAndInstall: () => Promise<AppUpdateActionResult>;
    getPreferences: () => Promise<import('../../shared/app/appUpdate').AppUpdatePreferences>;
    setCheckFrequency: (
      frequency: import('../../shared/app/appUpdate').AppUpdateCheckFrequency,
    ) => Promise<import('../../shared/app/appUpdate').AppUpdatePreferences>;
    getReleaseHistory: () => Promise<import('../../shared/app/appUpdate').AppReleaseHistoryResult>;
    onStateChanged: (callback: (state: AppUpdateState) => void) => () => void;
  };
  auth: import('../../shared/app/auth').AuthApi;
  serviceDiagnostics: import('../../shared/app/serviceDiagnostics').ServiceDiagnosticsApi;
  builtinModels: {
    refresh: () => Promise<import('../../shared/providers/builtinModels').BuiltinModelRefreshResult>;
  };
  storageDirectory: StorageDirectoryApi;
  storageRelocation: StorageRelocationApi;
  log: {
    getPath: () => Promise<string>;
    openFolder: () => Promise<void>;
    exportZip: () => Promise<{
      success: boolean;
      canceled?: boolean;
      path?: string;
      missingEntries?: string[];
      error?: string;
    }>;
    debug: (message: string, details?: Record<string, unknown>) => void;
  };
  scheduledTasks: {
    getSchedulerSettings: () => Promise<{
      success: boolean;
      snapshot?: import('@shared/scheduledTask/types').SchedulerSettingsSnapshot;
      error?: string;
    }>;
    updateSchedulerSettings: (
      input: import('@shared/scheduledTask/types').SchedulerSettingsUpdate,
    ) => Promise<{
      success: boolean;
      error?: string;
    }>;
    getSystemSettings: () => Promise<{
      success: boolean;
      settings?: import('@shared/scheduledTask/types').SystemTaskSettings;
      error?: string;
    }>;
    updateSystemSettings: (
      input: import('@shared/scheduledTask/types').SystemTaskSettingsPatch,
    ) => Promise<{ success: boolean; error?: string }>;
    list: () => Promise<{
      success: boolean;
      tasks?: ScheduledTask[];
      error?: string;
    }>;
    get: (id: string) => Promise<{
      success: boolean;
      task?: ScheduledTask;
      error?: string;
    }>;
    create: (input: ScheduledTaskInput) => Promise<{
      success: boolean;
      task?: ScheduledTask;
      error?: string;
    }>;
    update: (
      id: string,
      input: ScheduledTaskUpdateInput,
    ) => Promise<{
      success: boolean;
      task?: ScheduledTask;
      error?: string;
    }>;
    delete: (id: string) => Promise<{ success: boolean; error?: string }>;
    toggle: (
      id: string,
      enabled: boolean,
    ) => Promise<{
      success: boolean;
      task?: ScheduledTask;
      warning?: string;
      error?: string;
    }>;
    runManually: (
      id: string,
      expectedConfigRevision?: string,
    ) => Promise<{
      success: boolean;
      result?: ScheduledTaskManualRunResult;
      error?: string;
    }>;
    listRuns: (
      taskId: string,
      limit?: number,
      offset?: number,
    ) => Promise<{
      success: boolean;
      runs?: ScheduledTaskRun[];
      hasMore?: boolean;
      nextOffset?: number | null;
      error?: string;
    }>;
    resolveSession: (
      sessionKey: string,
      context?: import('@shared/scheduledTask/types').ScheduledTaskSessionResolveContext,
    ) => Promise<{
      success: boolean;
      history?: import('@shared/scheduledTask/types').ScheduledTaskSessionHistory | null;
      error?: string;
    }>;
    listChannels: () => Promise<{
      success: boolean;
      channels?: ScheduledTaskChannelOption[];
      error?: string;
    }>;
    onStatusUpdate: (callback: (task: ScheduledTask) => void) => () => void;
    listResults: (query?: ScheduledTaskResultQuery) => Promise<{
      success: boolean;
      page?: ScheduledTaskResultPage;
      error?: string;
    }>;
    markResultRead: (runId: string) => Promise<{
      success: boolean;
      result?: ScheduledTaskResult;
      unreadCount?: number;
      error?: string;
    }>;
    markAllResultsRead: (taskId?: string) => Promise<{
      success: boolean;
      unreadCount?: number;
      error?: string;
    }>;
    deleteResult: (runId: string) => Promise<{
      success: boolean;
      unreadCount?: number;
      error?: string;
    }>;
    reconcileResults: () => Promise<{ success: boolean; error?: string }>;
    onResultUpserted: (callback: (data: ScheduledTaskResultUpsertedEvent) => void) => () => void;
    onUnreadCountChanged: (callback: (data: ScheduledTaskUnreadCountEvent) => void) => () => void;
    onRefresh: (callback: () => void) => () => void;
  };
  workboard: {
    getSnapshot: () => Promise<WorkboardResult<WorkboardSnapshot>>;
    createCard: (input: WorkboardCardInput) => Promise<WorkboardResult<WorkboardCard>>;
    updateCard: (
      id: string,
      patch: WorkboardCardPatch,
      expectedUpdatedAt: number,
    ) => Promise<WorkboardResult<WorkboardCard>>;
    moveCard: (
      id: string,
      status: WorkboardStatus,
      position: number,
      expectedUpdatedAt: number,
    ) => Promise<WorkboardResult<WorkboardCard>>;
    deleteCard: (id: string) => Promise<WorkboardResult>;
    archiveCard: (id: string, archived: boolean) => Promise<WorkboardResult<WorkboardCard>>;
    commentCard: (id: string, body: string) => Promise<WorkboardResult<WorkboardCard>>;
    startCard: (id: string) => Promise<WorkboardResult<WorkboardStartResult>>;
    stopCard: (
      id: string,
      expectedExecution?: WorkboardStopIdentity,
    ) => Promise<WorkboardResult<WorkboardCard>>;
    resolveSession: (sessionKey: string) => Promise<WorkboardResult<WorkboardSessionResolution>>;
    dispatch: (boardId?: string) => Promise<WorkboardResult<WorkboardDispatchSummary>>;
    onChanged: (callback: (event: WorkboardChangedEvent) => void) => () => void;
  };
  permissions: {
    checkCalendar: () => Promise<{
      success: boolean;
      status?: string;
      error?: string;
      autoRequested?: boolean;
    }>;
    requestCalendar: () => Promise<{
      success: boolean;
      granted?: boolean;
      status?: string;
      error?: string;
    }>;
  };
  networkStatus: {
    send: (status: 'online' | 'offline') => void;
  };
}

declare global {
  interface Window {
    electron: IElectronAPI;
    repairMode?: MaintenanceRepairModeApi;
    /** Playback-only bridge in the fixed workspace document, without the app preload. */
    mediaPlayback?: import('../../shared/openclaw/assistantMedia').MediaPlaybackBridge;
    /** Present only in the fixed native widget viewer's minimal preload. */
    widgetViewer?: import('../../shared/widgets/viewer').WidgetViewerBridge;
    /** Present only in the fixed independent webpage viewer. */
    webpageEmbedViewer?: import('../../shared/browser/webpageEmbed').WebpageEmbedViewerBridge;
  }
}

export {};
import type { MediaCaptureSurface } from '../../shared/app/mediaCapture';
