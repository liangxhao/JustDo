export const Status = {
  Starting: 'starting', Ready: 'ready', Running: 'running', Stopping: 'stopping', Unknown: 'unknown', Error: 'error',
} as const;

export type RunStatus = typeof Status[keyof typeof Status];

export const PermissionMode = {
  ReadOnly: 'read-only', Workspace: 'workspace-write', Full: 'danger-full-access',
} as const;

export type PermissionMode = typeof PermissionMode[keyof typeof PermissionMode];

export function isPermissionMode(value: unknown): value is PermissionMode {
  return value === PermissionMode.ReadOnly || value === PermissionMode.Workspace || value === PermissionMode.Full;
}

// A timeline item can finish while the enclosing turn is still running.
export const Phase = {
  Preparing: 'preparing', Running: 'running', Waiting: 'waiting', Completed: 'completed',
  Failed: 'failed', Cancelled: 'cancelled', Interrupted: 'interrupted', Unknown: 'unknown',
} as const;
export type MessagePhase = typeof Phase[keyof typeof Phase];

export type ToolPreview =
  | (({ kind: 'edit'; path: string; before: string; after: string } | { kind: 'write'; path: string; content: string }) &
    { applied?: { path: string; fragments: Array<{ before: string; after: string }> } })
  | { kind: 'command'; path: string; command: string }
  | { kind: 'patch'; content: string };

export interface QuestionBatch {
  id: string;
  planReview?: true;
  questions: Array<{
    id: string;
    question: string;
    detail?: string;
    header?: string;
    options?: Array<{ label: string; description?: string }>;
    multiSelect?: boolean;
  }>;
}

export interface AnswerItem {
  id: string;
  selected: string[];
  skipped?: boolean;
  custom?: string;
}

export interface ModelInfo {
  execution?: import('./providers/model-probe.js').ExecutionOptions;
  baseURL: string;
  model: string;
  hasKey: boolean;
  assistants: import('./agents/assistants.js').Assistant[];
  assistantId?: string;
  workspace?: string;
  defaultWorkspace?: string;
  recentWorkspaces?: string[];
  fromEnv: boolean;
  activeId?: string;
  providers: import('./providers/language-models.js').LanguageProvider[];
}

export type WorkspaceSelection = boolean | 'default' | { recent: string };

export interface ModelInput {
  execution?: import('./providers/model-probe.js').ExecutionOptions;
  id?: string;
  baseURL: string;
  model: string;
  apiKey?: string;
}

export type ModelChange = ModelInput | { type: 'activate' | 'remove'; id: string }
  | import('./agents/assistants.js').AssistantChange | import('./providers/language-models.js').LanguageCatalogChange;

export const MAX_ATTACHMENTS = 4;
export const ATTACHMENT_IMAGE_BYTES = 4 * 1024 * 1024;
export const ATTACHMENT_TEXT_BYTES = 64 * 1024;
export const ATTACHMENT_CHUNK_BYTES = 1024 * 1024;
export const LOCAL_FILE_ATTACHMENT = 'application/x-local-file-reference';
export type AttachmentCapture =
  | { type: 'begin'; sessionId: string; name: string; size: number }
  | { type: 'chunk'; id: string; bytes: ArrayBuffer }
  | { type: 'finish' | 'cancel'; id: string };
export const SendReceipt = { Accepted: 'accepted', InvalidAttachments: 'invalid-attachments' } as const;
export type SendReceipt = typeof SendReceipt[keyof typeof SendReceipt];
export const SteerReceipt = { ...SendReceipt, Unavailable: 'unavailable' } as const;
export type SteerReceipt = typeof SteerReceipt[keyof typeof SteerReceipt];
export type InlineAttachment = {
  name: string; mediaType: 'text/plain' | 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string;
};
export type FileAttachment = { name: string; mediaType: typeof LOCAL_FILE_ATTACHMENT; path: string };
export type LocalFileUpload = FileAttachment & { identity: { device: string; inode: string; birth: string } };
export type Attachment = Omit<InlineAttachment, 'data'> | FileAttachment;
export type Upload = (InlineAttachment & { fallback?: LocalFileUpload }) | LocalFileUpload;
export type SelectedAttachment = (InlineAttachment | FileAttachment) & { token: string };
export type AttachmentPreview = InlineAttachment | { opened: true };

export interface ContextUsage {
  contextWindow?: number;
  usedTokens?: number;
  estimatedWindow?: true;
}

export interface DiscoveredSkill {
  name: string;
  description: string;
  bundled?: true;
  managedId?: string;
  modelInvocable?: false;
}

export type TaskProgressItem = { content: string; status: 'pending' | 'in_progress' | 'completed' };

export type ChromeActivityMarker = { id: string; afterMessageId?: string } & (
  { kind: 'compaction'; status?: 'completed' | 'failed'; summary?: string; shadowedTokens?: number;
    usage?: { inputTokens: number; outputTokens: number } } |
  { kind: 'todo'; tasks: readonly TaskProgressItem[] });

export interface ChromeActivity {
  markers: readonly ChromeActivityMarker[];
  compacting?: { id: string; startedAt: number };
}

export interface ChromeRequestRetry {
  attempt: number;
  wait?: { startedAt: number; retryAt: number };
}

export const SessionSubtaskStatus = {
  Pending: 'pending', Running: 'running', Completed: 'completed', Failed: 'failed', Stopped: 'stopped', Unknown: 'unknown',
} as const;
export type SessionSubtaskStatus = typeof SessionSubtaskStatus[keyof typeof SessionSubtaskStatus];
export type SessionSubtaskOutcome = Exclude<SessionSubtaskStatus, typeof SessionSubtaskStatus.Pending | typeof SessionSubtaskStatus.Running>;
export interface SessionSubtask {
  id: string;
  label: string;
  status: SessionSubtaskStatus;
  continuable?: true;
}

export type SubtaskConversation = Pick<SessionView, 'messages' | 'runId'> & { activationId?: string };

export interface SubtaskViewUpdate {
  subtaskWatchId: string;
  parentId: string;
  childId: string;
  view?: SubtaskConversation;
}

export const SubtaskWatchAction = { Open: 'open', Close: 'close' } as const;
export type SubtaskWatch = { sessionId: string; watchId: string } & (
  { action: typeof SubtaskWatchAction.Open; childId: string } | { action: typeof SubtaskWatchAction.Close });
export const SubtaskAction = { Send: 'send', Stop: 'stop' } as const;
export type SubtaskControl = { sessionId: string; childId: string; watchId: string } & (
  { action: typeof SubtaskAction.Send; text: string } | { action: typeof SubtaskAction.Stop; activationId: string });

export interface SessionView {
  taskProgress?: readonly TaskProgressItem[];
  chromeActivity?: ChromeActivity;
  chromeRequestRetry?: ChromeRequestRetry;
  subtasks?: readonly SessionSubtask[];
  continuingSubtask?: true;
  canSwitchSession?: boolean;
  preset?: import('./cowork/presets.js').PresetSessionView;
  goalPauseAvailable?: boolean;
  agentTerminals?: import('./app/agent-terminal.js').AgentTerminalDescription[];
  hasRunningAgentTerminals?: boolean;
  jobs?: import('./cowork/background.js').JobSummary[];
  scheduleRevision?: number;
  usage?: import('./app/application-settings.js').ReportedUsage;
  contextUsage?: ContextUsage;
  apps?: PanelApp[];
  sessionId: string;
  workspacePath?: string | null;
  status: RunStatus;
  startupFailed?: true;
  permissionMode?: PermissionMode;
  registeredTools?: string[];
  discoveredSkills?: DiscoveredSkill[];
  draftSessionIds?: string[];
  runId?: string;
  steerAvailable?: boolean;
  sessions?: Array<{ id: string; title?: string; updatedAt: number; pinned?: boolean; archived?: boolean; unread?: boolean;
    running?: boolean; source?: import('./external-conversations.js').ExternalConversationSource }>;
  question?: QuestionBatch;
  approval?: {
    id: string; path: string; content: string; kind: 'create' | 'edit' | 'patch' | 'command' | 'sandbox' | 'computer' | DeviceJob['kind'];
    before?: string; scope?: 'application'; contentZh?: string; replaceAll?: true; background?: true; commandFingerprint?: string;
  };
  extensionErrors?: string[];
  computerUseUnavailable?: true;
  failure?: 'connection' | 'auth' | 'model' | 'limit' | 'unknown';
  messages: Array<{
    id: string;
    role: 'user' | 'assistant' | 'thinking' | 'tool';
    text: string;
    delegated?: true;
    subtaskNotice?: SessionSubtaskOutcome;
    goalRound?: number;
    model?: string;
    canFork?: true;
    canEdit?: true;
    attachments?: Attachment[];
    steering?: true;
    timestamp?: number;
    phase?: MessagePhase;
    argumentChars?: number;
    toolName?: string;
    callId?: string;
    args?: string;
    argumentDetails?: string;
    isError?: boolean;
    diagramXml?: string;
    toolPreview?: ToolPreview;
    mcpView?: { key: string; seq: number; resultId: string };
    browserScreenshot?: { file: Attachment; seq: number };
    turnChanges?: import('./cowork/turn-changes.js').TurnChangesRef;
    delivery?: { files: { path: string; label?: string; kind?: 'file' | 'change' }[] };
  }>;
  outcome?: 'completed' | 'aborted' | 'error' | 'blocked';
  settledRunId?: string;
}

export type MessageHistoryAction = { type: 'fork'; messageId: string; background?: true } | { type: 'delete-message'; messageId: string } |
  { type: 'edit'; messageId: string; text: string };
export type SessionAction = { type: 'rename'; title: string } | { type: 'pin'; pinned: boolean } |
  { type: 'archive'; archived: boolean } | { type: 'unread'; unread: boolean } |
  { type: 'delete' } | { type: 'duplicate'; background?: true } | MessageHistoryAction;
export type SessionMatch = { id: string; snippet: string; messageId?: string };

export const SessionInspection = {
  Read: 'read', CopyId: 'copy-id', CopySummary: 'copy-summary', ExportLog: 'export-log',
} as const;

export const SessionRuntimeEvent = {
  TurnStart: 'turn/start', TurnEnd: 'turn/end', StepStart: 'step/start', StepEnd: 'step/end',
  ToolCall: 'tool/call', ToolResult: 'tool/result',
} as const;

type TurnResult = 'completed' | 'aborted' | 'blocked' | 'error' | 'max-tokens' | 'interrupted' | 'forked';
type FailureKind = NonNullable<SessionView['failure']>;
export type DesktopSnapshot = SessionView & { productName: string; sessionGroupScope?: string };


type RuntimeEvent = { time: number; turn: number } & (
  | { type: typeof SessionRuntimeEvent.TurnStart }
  | { type: typeof SessionRuntimeEvent.TurnEnd; result: TurnResult; failure?: FailureKind }
  | { type: typeof SessionRuntimeEvent.StepStart | typeof SessionRuntimeEvent.StepEnd; step: number }
  | { type: typeof SessionRuntimeEvent.ToolCall; step: number; call: number; tool?: string }
  | { type: typeof SessionRuntimeEvent.ToolResult; step: number; call?: number;
      outcome: typeof Phase.Completed | typeof Phase.Failed | typeof Phase.Cancelled | typeof Phase.Interrupted | typeof Phase.Unknown }
);

export interface SessionDiagnostics {
  status?: RunStatus;
  permissionMode: PermissionMode;
  awaiting?: 'answer' | 'approval';
  createdAt: number;
  lastActiveAt: number;
  cwd?: string;
  inputs: number;
  replies: number;
  toolCalls: number;
  toolFailures: number;
  models: string[];
  usage: import('./app/application-settings.js').ReportedUsage;
  lastTurn?: { number: number; time: number; elapsedMs: number; result: TurnResult; failure?: FailureKind };
  log?: { events: RuntimeEvent[]; omitted: number };
}

export const AppPermissionDecision = { Deny: 'deny', Once: 'once', WhileOpen: 'while-open' } as const;
export type AppPermissionDecision = typeof AppPermissionDecision[keyof typeof AppPermissionDecision];
export interface AppPermission { id: string; server: string; name: string; content: string; allowWhileOpen?: true }

export interface PanelApp {
  id: string;
  name: string;
  icons?: import('./plugins/mcp-app-icons.js').McpAppIcon[];
  tools: { name: string; label: string; description: string; icons?: PanelApp['icons']; ui?: boolean; viewKey?: string }[];
  manualTools?: { name: string; label: string; description: string; icons?: PanelApp['icons'] }[];
  fileTools?: { name: string; label: string; extensions: string[]; icons?: PanelApp['icons'] }[];
}

export interface McpProbeTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

export interface McpProbePrompt {
  name: string;
  title?: string;
  description?: string;
  arguments?: { name: string; description?: string; required?: boolean }[];
}

export interface McpProbeResource {
  name: string;
  uri: string;
  title?: string;
  description?: string;
  mimeType?: string;
  size?: number;
  readGrant?: string;
}

export const maxMcpProbeResourceUriLength = 2048;
export const mcpProbeResourceGrantLength = 64;

export type McpProbeResourceResult =
  | { status: 'ok'; contents: ({ uri: string; mimeType?: string } & ({ text: string } | { blob: string }))[] }
  | { status: 'unavailable' | 'too-large' };

export type McpProbeSection = 'tools' | 'prompts' | 'resources';

export type McpProbe = {
  status: 'ok' | 'unavailable';
  tools: McpProbeTool[];
  latencyMs?: number;
  serverName?: string;
  serverVersion?: string;
  instructions?: string;
  failure?: 'connect' | 'list' | 'cleanup';
  prompts?: McpProbePrompt[];
  resources?: McpProbeResource[];
  partial?: McpProbeSection[];
  listFailures?: Exclude<McpProbeSection, 'tools'>[];
};

export interface McpOAuthConfig {
  issuer: string;
  clientId: string;
  scopes?: string;
  port?: number;
}

export interface ExtensionInfo {
  id: string;
  name: string;
  kind: 'plugin' | 'skill' | 'mcp';
  enabled: boolean;
  readOnly?: true;
  description: string;
  version?: string;
  bundleComponents?: { id: string; name: string; enabled: boolean }[];
  configurationFields?: import('./plugins/extension-configuration.js').ExtensionConfigurationField[];
  configurationRevision?: string;
  directory?: boolean;
  canOpenFolder?: boolean;
  stdio?: { command: string; args: string[]; cwd?: string };
  auth?: string;
  oauth?: McpOAuthConfig;
  authorized?: boolean;
  revocable?: boolean;
}

export const BundledExtensionFolder = {
  AskUserQuestion: 'ask-user-question',
  TaskChecklist: 'task-checklist',
  Drawio: 'drawio',
} as const;

export type ExtensionChange =
  | { type: 'import'; kind: 'plugin' | 'skill'; id?: string; directory?: boolean }
  | { type: 'configure'; id: string; revision: string; changes: import('./plugins/extension-configuration.js').ExtensionConfigurationChange[] }
  | { type: 'connect'; name: string; url: string; id?: string; stdio?: ExtensionInfo['stdio']; auth?: string; secret?: string; oauth?: McpOAuthConfig }
  | { type: 'cancelAuthorization' }
  | { type: 'revoke'; id: string }
  | { type: 'reconnect'; id: string }
  | { type: 'toggle' | 'remove'; id: string };

export type DeviceJob = {
  deviceJob: string;
  kind: 'browser' | 'drawio';
  runId: string;
  sessionId: string;
  callId: string;
  source?: 'schedule' | 'external' | 'chrome';
} &
  ({ step: 'prepare'; input: unknown } | { step: 'execute' | 'cancel'; ticket: string });
export interface BrowserToolResult {
  text: string;
  image?: { mimeType: 'image/png' | 'image/jpeg'; data: string };
  diagram?: import('../../plugins/extensions/drawio/contracts.js').DrawioRevision;
}

export type DeviceAnswer = { type: 'deviceAnswer'; id: string; result?: BrowserToolResult;
  error?: { code: string; message: string };
  proposal?: { id: string; path: string; content: string } };

export type Command =
  | import('./external-conversations.js').ExternalConversationCommand
  | import('./external-conversations.js').WebsiteAdmissionDecision
  | DeviceAnswer
  | { type: 'revokeDeviceApproval'; id: string; sessionId: string; runId: string }
  | { type: 'schedule'; sessionId: string; action: import('./cowork/schedules.js').ScheduleAction }
  | { type: 'scheduleResult'; sessionId: string; taskId: string; resultId: string }
  | { type: 'job'; sessionId: string; action: import('./cowork/background.js').JobAction }
  | { type: 'agentTerminal'; sessionId: string; action: import('./app/agent-terminal.js').AgentTerminalAction }
  | { type: 'selectPreset'; sessionId: string; preset: import('./cowork/presets.js').PresetId }
  | { type: 'presetCommand'; sessionId: string; line: string }
  | { type: 'configurationBarrier'; locked: boolean }
  | { type: 'pluginCatalog'; action: import('./plugins/catalog.js').PluginCatalogHostAction }
  | { type: 'probeMcp'; appId: string; sessionId: string }
  | { type: 'readMcpProbeResource'; appId: string; sessionId: string; uri: string; grant: string }
  | { type: 'appView'; sessionId: string; appId: string; tool: string; seq?: number; resultId?: string; fileExtension?: string }
  | { type: 'appCall'; sessionId: string; appId: string; tool: string; seq?: number; fileExtension?: string;
    lease: string; name: string; args: Record<string, unknown> }
  | { type: 'appResource'; sessionId: string; appId: string; tool: string; seq?: number; fileExtension?: string;
    lease: string; request: import('./plugins/mcp-ui.js').McpUiResourceRequest; resourceGrant?: string }
  | { type: 'manage'; sessionId: string; targetId: string; action: SessionAction; language: 'zh' | 'en' }
  | { type: 'search'; sessionId: string; query: string }
  | ({ type: 'subtaskView' } & SubtaskWatch)
  | ({ type: 'subtaskControl' } & SubtaskControl)
  | { type: 'usage'; sessionId: string; days: import('./app/application-settings.js').UsageDays }
  | { type: 'diagnostics'; sessionId: string; targetId: string; includeLog: boolean }
  | { type: 'export'; sessionId: string; targetId: string; language: 'zh' | 'en'; format?: import('./cowork/session-export.js').SessionExportFormat }
  | { type: 'read' }
  | { type: 'send'; text: string; sessionId: string; uploads?: Upload[]; afterRunId?: string; expectedWorkspace?: string }
  | { type: 'steer'; text: string; sessionId: string; runId: string; uploads?: Upload[] }
  | { type: 'preview'; sessionId: string; messageId: string | number; index: number }
  | { type: 'reviewTurn'; sessionId: string; seq: number; index?: number }
  | { type: 'recordingReference'; sessionId: string; messageId: string; reference: string }
  | ({ type: 'webpageEmbedReference' } & import('./browser/message-webpages.js').WebpageSource)
  | { type: 'stop'; runId: string }
  | { type: 'approve'; runId: string; id: string; allow: boolean }
  | { type: 'permissionMode'; sessionId: string; mode: PermissionMode }
  | { type: 'defaultPermission'; mode: PermissionMode }
  | { type: 'select'; sessionId: string; targetId: string }
  | { type: 'answer'; runId: string; questionId: string; answers: AnswerItem[] | null }
  | { type: 'new'; sessionId: string; waitForReady?: true }
  | { type: 'close' };

export interface Reply {
  pluginCatalog?: import('./plugins/catalog.js').PluginCatalogEntry[];
  pluginFolder?: string;
  externalConversation?: import('./external-conversations.js').ExternalConversationReply;
  schedule?: import('./cowork/schedules.js').ScheduleDocument;
  jobOutput?: import('./cowork/background.js').JobOutput;
  commandFeedback?: import('./cowork/presets.js').PresetCommandResult;
  attachmentRejected?: true;
  steerUnavailable?: true;
  appResult?: unknown;
  mcpProbe?: McpProbe;
  mcpProbeResource?: McpProbeResourceResult;
  preview?: InlineAttachment;
  attachmentFile?: LocalFileUpload;
  matches?: SessionMatch[];
  diagnostics?: SessionDiagnostics;
  usageSummary?: import('./app/application-settings.js').UsageSummary;
  document?: import('./cowork/session-export.js').SessionExportDocument;
  requestId: number;
  accepted: boolean;
  state: SessionView;
}

export interface ChatGroup {
  id: string;
  name: string;
  color: string;
  members: string[];
}

export const WindowAction = {
  Minimize: 'minimize',
  ToggleMaximize: 'toggle-maximize',
  Close: 'close',
  Menu: 'menu',
} as const;
export type WindowAction = typeof WindowAction[keyof typeof WindowAction];

export interface MainWindowState {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
}

export const Channel = {
  WindowState: 'window:state',
  WindowUpdate: 'window:update',
  WindowAction: 'window:action',
  SpeechCatalog: 'speech:catalog',
  Microphone: 'speech:microphone',
  Transcribe: 'speech:transcribe',
  Synthesize: 'speech:synthesize',
  SpeechStop: 'speech:stop',
  Computer: 'computer:settings',
  Preferences: 'preferences:update',
  AutoLaunch: 'preferences:auto-launch',
  ModelProbe: 'model:probe',
  AppPermission: 'app-ui:permission',
  AppDecision: 'app-ui:decision',
  Side: 'chat:side',
  SideUpdate: 'chat:side-update',
  Groups: 'harness:groups',
  Read: 'harness:read',
  Update: 'harness:update',
  Send: 'harness:send',
  Steer: 'harness:steer',
  Stop: 'harness:stop',
  New: 'harness:new',
  Select: 'harness:select',
  Manage: 'harness:manage',
  Search: 'harness:search',
  SubtaskView: 'harness:subtask-view',
  SubtaskControl: 'harness:subtask-control',
  SubtaskUpdate: 'harness:subtask-update',
  Diagnostics: 'harness:session-diagnostics',
  Export: 'harness:export',
  Extensions: 'harness:extensions',
  OpenExtensionFolder: 'extensions:open-folder',
  Install: 'harness:install',
  ProbeMcp: 'mcp:probe',
  ReadMcpProbeResource: 'mcp:probe-resource',
  Answer: 'harness:answer',
  ModelInfo: 'harness:model-info',
  Attach: 'harness:attach',
  ImportAttachments: 'harness:import-attachments',
  CaptureAttachment: 'harness:capture-attachment',
  PreviewAttachmentDraft: 'harness:preview-attachment-draft',
  Detach: 'harness:detach',
  Preview: 'harness:preview',
  ReviewTurn: 'workspace:review-turn',
  Configure: 'harness:configure',
  Workspace: 'harness:workspace',
  PermissionMode: 'harness:permission-mode',
  DefaultPermission: 'harness:default-permission',
  Approve: 'harness:approve',
} as const;
