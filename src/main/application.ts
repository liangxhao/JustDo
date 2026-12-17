import { type ChildProcess, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, shell } from 'electron';

import { browserToolName } from '../../plugins/extensions/browser-control/browserToolContract.js';
import { drawioAppId, drawioAppServer, drawioUpdateTool } from '../../plugins/extensions/drawio/contracts.js';
import { createDrawioHost } from './plugins/app/drawioHost.js';
import { drawingControl } from './plugins/app/drawioControl.js';
import { ExtensionStore } from './plugins/extensions/extensions.js';
import { SkillFiles } from './plugins/extensions/skill-files.js';
import { CommandMode } from '../shared/security/command-sandbox.js';
import { loadCommandSandboxMode } from './security/command-sandbox.js';
import { RuntimeSettingsChannel } from '../shared/agents/runtime-settings.js';
import { HostStartupPhase, HostStartupReason, HostStartupStep, type HostStartupMessage } from '../shared/agents/host-startup.js';
import { loadRuntimeSettings } from './ipc/cowork/runtime-settings.js';
import { type AnswerItem, Channel, type Command, type ExtensionChange, isPermissionMode,
  maxMcpProbeResourceUriLength, type McpProbe, mcpProbeResourceGrantLength, type McpProbeResourceResult, type ModelChange, type Reply, SendReceipt, SessionInspection,
  type SessionView, Status, SteerReceipt, SubtaskAction, type SubtaskControl,
  type SubtaskViewUpdate, SubtaskWatchAction } from '../shared/protocol.js';
import { APP_USER_MODEL_ID, PRODUCT_NAME, PRODUCT_VERSION } from '../shared/productMetadata.js';
import { resolveAppearanceTheme } from '../shared/theme/presets/appearance-themes.js';
import type { PreferenceState } from '../shared/app/preferences.js';
import { isLoopback, ModelProfile } from './providers/profile.js';
import { loadWorkspaceHistory } from './cowork/sessions/workspace-history.js';
import { BackgroundChannel } from '../shared/cowork/background.js';
import { isPresetCommand, isPresetId, PresetChannel } from '../shared/cowork/presets.js';
import { WorktreeChannel, type WorktreeProblem, type WorktreeStartRequest, type WorktreeStartResult } from '../shared/cowork/worktrees.js';
import type { AgentTerminalReply } from '../shared/app/agent-terminal.js';
import type { TurnChangesReply } from '../shared/cowork/turn-changes.js';
import { maxScheduleInterval, maxScheduleName, maxScheduleText, ScheduleChannel, ScheduleResultChannel,
  type ScheduleResultReply, type ScheduleResultRequest } from '../shared/cowork/schedules.js';
import { PluginCatalogChannel, type PluginCatalogAction } from '../shared/plugins/catalog.js';
import { WebFetchMode, WebSearchSettingsChannel } from '../shared/plugins/web-search.js';
import { loadWebSearchSettings } from './plugins/web-search/settings.js';
import { Attachments, previewLocalFile } from './cowork/attachments.js';
import { diagnosticSummary, saveConversation, saveDiagnosticLog } from './cowork/sessionExport/session-export.js';
import { isSessionExportFormat, SessionExportFormat } from '../shared/cowork/session-export.js';
import { flushFileWrites, replaceFile, writeDocument } from './storage/replace-file.js';
import { sessionGroups } from './ipc/cowork/groups.js';
import { BrowserLinkChannel } from '../shared/network/browser-link.js';
import { connectBrowser } from './browser/browser.js';
import { connectMessageWebpages } from './browser/message-webpages.js';
import { defaultBrowserProfile } from '../shared/browser/browser.js';
import { prepareBrowserAuthenticationTransport, stopBrowserAuthenticationTransport } from './browser/authentication/browserAuthenticationTransport.js';
import { browserRecordingOrigins, browserRecordingRoot } from './browser/recording/browser-recording-origins.js';
import { connectBrowserControl } from './browser-control/browser-control.js';
import { createBrowserWorkspaceFiles } from './browser/agent/browser-workspace-files.js';
import type { BrowserWorkspaceFor } from './browser/agent/browser-tools.js';
import { chromeDevToolsPackageEntry } from './chrome/dailyChromeBrowser.js';
import { openChromePasswordManager } from './chrome/chrome-launch.js';
import { openSystemBrowserLink } from './ipc/app/browser-link.js';
import { connectTerminal } from './ipc/app/terminal.js';
import { pythonRuntime } from './core/runtime/python-runtime.js';
import { initLogger, mainLog } from './core/logging/logger.js';
import { connectFiles } from './ipc/app/files.js';
import { registerFilePreviewScheme } from './ipc/app/file-preview-assets.js';
import { connectWorktrees, WorktreeError, worktreeProblem } from './ipc/cowork/worktrees.js';
import { SideChat } from './cowork/side-chat.js';
import { deviceJobs } from './engine/cowork/device-jobs.js';
import { connectMcpUi } from './plugins/mcp/mcp-ui.js';
import { openedFileAsset } from './ipc/app/file-app-asset.js';
import { fileAppExtension } from '../shared/preview/file-apps.js';
import { appPermission } from './plugins/app/app-permission.js';
import { connectSpeech } from './speech/speech.js';
import { connectApplication } from './ipc/app/application-settings.js';
import { ApplicationChannel, isUsageDays } from '../shared/app/application-settings.js';
import { AppUpdateIpc, type AppUpdatePreferences } from '../shared/app/appUpdate.js';
import { UPDATE_CONFIG_FILE, updateConfiguration } from '../shared/app/update-release.js';
import { AutoUpdateService } from './core/app/autoUpdateService.js';
import { installedWindowsApp } from './core/app/installed-app.js';
import type { PreparedUpdateInstaller } from './core/app/update-release.js';
import { connectAutoUpdate } from './ipc/app/autoUpdate.js';
import { PreferenceStore } from './core/app/preferences.js';
import { connectInlineImageMenu, connectWindowControls } from './ipc/app/window.js';
import { loadProxySettings, ProxyLoadError } from './core/network/proxy.js';
import { loadOutboundHeaders, OutboundHeaderLoadError } from './core/network/outbound-headers.js';
import { createOutboundHeaderPolicy, loadExtensionHeaderPolicies } from './core/network/outbound-header-policy.js';
import { OutboundHeaderChannel, OutboundHeaderPolicyChannel } from '../shared/network/outbound-headers.js';
import { trustSystemCertificates } from '../node/network/trust.js';
import { dataPaths, DataLayoutError, prepareDataLayout, type DataPaths } from './storage/data-paths.js';
import type { McpUiDocument, McpUiResourceResult } from '../shared/plugins/mcp-ui.js';
import type { DeviceJob } from '../shared/protocol.js';
import { ExternalAccessChannel } from '../shared/app/external-access.js';
import {
  sameConversationBinding, type ExternalConversationBinding, type ExternalConversationCommand, type ExternalConversationNotification,
  type ExternalConversationReply, type WebsiteAdmissionRequest,
} from '../shared/external-conversations.js';
import { chromeExtensionOrigin } from './chrome/chromeConnector.js';
import { externalAccess } from './clients/appServer/service.js';
import type { AppServerBackend } from './clients/appServer/binding.js';
import { chromeChatServer } from './chrome/chat-server.js';
import { desktopConversations } from './clients/shared/desktop-conversations.js';
import { NativeSessionReader } from './clients/shared/native-session-reader.js';
import { partitionedConversations } from './clients/shared/partitioned-conversations.js';
import { ProductSessionCatalog } from './clients/shared/product-session-catalog.js';
import { ProductScopeLaunchStore } from './clients/shared/product-scope-launch.js';
import { externalProfileHosts } from './clients/shared/external-profile-hosts.js';
import { extractChromeDocuments } from './chrome/document-attachments.js';
import { createChromeWebLaunch } from './chrome/web-launch.js';
import { chromeConversationOperations } from './chrome/conversation-operations.js';

interface DesktopTest {
  live: boolean;
  run(win: BrowserWindow, capture: (name: string) => Promise<void>, directory: string, live: boolean,
    restart: () => Promise<void>): Promise<void>;
}

registerFilePreviewScheme();

const page = resolve(__dirname, 'renderer/index.html');
const pageURL = pathToFileURL(page).href;
const appRoot = resolve(app.commandLine.getSwitchValue('user-data-dir') || app.getPath('appData'), PRODUCT_NAME);
const hostStartupTimeoutMs = 60_000;
let layout: DataPaths;
let testing = false;
let computerEnabled: boolean | undefined;
let win: BrowserWindow;
let host: ChildProcess | undefined;
let terminal: ReturnType<typeof connectTerminal> | undefined;
let detachAttachments: Promise<void> | undefined;
const side = new SideChat();
let jobs: ReturnType<typeof deviceJobs>;
let syncBrowser: (sessionId: string) => void = () => {};
let external: ReturnType<typeof externalAccess> | undefined;
let chromeChat: ReturnType<typeof chromeChatServer> | undefined;
let desktopViewer: ReturnType<typeof desktopConversations>;
let chromeWebLaunch: ReturnType<typeof createChromeWebLaunch> | undefined;
let chromeConversations: ReturnType<typeof chromeConversationOperations> | undefined;
type ExternalHostBinding = Extract<ExternalConversationBinding, { generation: string }>;
type ScopedHostLaunch = NonNullable<ReturnType<ModelProfile['launchForScope']>>;
let externalHostBinding: ExternalHostBinding | undefined;
let scopeLaunches: ProductScopeLaunchStore;
let scopedHosts: ReturnType<typeof externalProfileHosts> | undefined;
const externalReaders = new Set<(event: ExternalConversationNotification, owner?: ExternalHostBinding) => void>();
const desktopReader = randomUUID();
let waitForHost: Promise<boolean> | undefined;
let externalOnly = false;
let explicitQuit = false;
let externalIdle: ReturnType<typeof setTimeout> | undefined;

function updateExternalIdle() {
  clearTimeout(externalIdle);
  if (!closing && externalOnly && !win?.isVisible() && !external?.hasClients())
    externalIdle = setTimeout(() => { if (!external?.hasClients() && !win?.isVisible()) void quit(0); }, 15_000);
}

function externalBinding(scope?: string) {
  return !scope || externalHostBinding?.scope === scope ? externalHostBinding : scopedHosts?.binding(scope);
}

function externalHost(owner?: ExternalHostBinding) {
  if (!owner || sameConversationBinding(externalHostBinding, owner)) return { child: host, ready: waitForHost };
  return scopedHosts?.owner(owner);
}

async function externalCommand(command: ExternalConversationCommand, owner?: ExternalHostBinding): Promise<ExternalConversationReply> {
  const target = externalHost(owner);
  if (!target && owner) return { ok: false, code: 'profile-inactive' };
  const child = target?.child;
  const cleanup = command.action.kind === 'disconnect' || command.action.kind === 'stop';
  if ((!cleanup && (closing || switching)) || !child?.connected || !target?.ready || !await target.ready || child !== externalHost(owner)?.child ||
      (!cleanup && (closing || switching))) return { ok: false, code: 'unavailable' };
  try {
    const reply = await requestReply(child, command, AbortSignal.timeout(cleanup ? 5000 : 45000));
    if (!('externalConversation' in reply) || !reply.externalConversation) return { ok: false, code: 'unavailable' };
    if (reply.externalConversation.ok && command.action.kind === 'rename') desktopViewer.invalidate();
    return reply.externalConversation;
  } catch {
    const { kind } = command.action;
    return { ok: false, code: kind === 'send' || kind === 'setWorkspace' ? 'unknown'
      : kind === 'goal-set' || kind === 'goal-clear' ? 'goal-outcome-unknown' : 'unavailable' };
  }
}
let disposeBrowserControl: (() => Promise<void>) | undefined;
let ui: ReturnType<typeof connectMcpUi> | undefined;
let uiOwner: string | undefined;
let workspaceSession = '';
let activeWorkspace: string | undefined;
let workspaceRun: string | undefined;
let workspaceGeneration = 0;
let resetMessageWebpages: (() => void) | undefined;
let subtaskOwner: { host: ChildProcess; sessionId: string; childId: string; watchId: string } | undefined;
let workspaceAppAccess = false;
let workspaceAppAccessVersion = 0;
let drawioAvailable = false;
let workspaceMcpAccess: AbortController | undefined;
let syncFilesPreview: (() => void) | undefined;
let syncFilesWorkspace: (() => Promise<void>) | undefined;
let closing = false;
let switching = false;
let pendingExecution = false;
let models: ModelProfile;
let workspaceHistory: Awaited<ReturnType<typeof loadWorkspaceHistory>>;
let extensions: ExtensionStore;
let skillFiles: SkillFiles;
let preferences: PreferenceStore;
let updates: AutoUpdateService | undefined;
let pendingInstaller: PreparedUpdateInstaller | undefined;
let proxies: Awaited<ReturnType<typeof loadProxySettings>>;
let externalSandboxMode: CommandMode;
let runtimeSettings: Awaited<ReturnType<typeof loadRuntimeSettings>>;
let webSearchSettings: Awaited<ReturnType<typeof loadWebSearchSettings>>;
let outboundHeaders: Awaited<ReturnType<typeof loadOutboundHeaders>>;
let outboundHeaderPolicy: ReturnType<typeof createOutboundHeaderPolicy>;
let editor: ReturnType<typeof createDrawioHost> | undefined;
let availableTools: readonly string[] = [];

function refreshOutboundHeaderPolicy() {
  outboundHeaderPolicy = createOutboundHeaderPolicy(outboundHeaders.policy(),
    loadExtensionHeaderPolicies(layout.root, layout.plugins, () => extensions.records()));
}

function withBrand(state: SessionView, sessionGroupScope?: string): Snapshot {
  return { productName: PRODUCT_NAME, ...state, ...(state.sessionId && sessionGroupScope && { sessionGroupScope }) };
}

function modelInfo() {
  return { ...models.info(), recentWorkspaces: workspaceHistory.list() };
}

function offline(): Snapshot {
  return withBrand({ sessionId: '', status: Status.Error, startupFailed: true, messages: [] });
}

const pendingExports = new Set<{ sessionId: string; targetId: string; title?: string; allowRunning?: true }>();

function workspaceIdentity() {
  return workspaceSession ? workspaceGeneration + ':' + workspaceSession : undefined;
}

function closeSubtaskView() {
  const owner = subtaskOwner;
  subtaskOwner = undefined;
  if (owner?.host.connected) owner.host.send({ type: 'subtaskView', action: SubtaskWatchAction.Close,
    sessionId: owner.sessionId, watchId: owner.watchId } satisfies Command, () => {});
}

function forward(state: Snapshot) {
  availableTools = state.registeredTools ?? [];
  const drawingAvailable = state.apps?.some(app => app.id === drawioAppId) ?? false;
  const drawingChanged = drawingAvailable !== drawioAvailable;
  drawioAvailable = drawingAvailable;
  workspaceRun = state.runId;
  pendingExecution = !!(state.runId || state.hasRunningAgentTerminals || state.sessions?.some(row => row.running) ||
    state.continuingSubtask ||
    state.jobs?.some(job => job.status === 'running' || job.status === 'stopping'));
  const directory = state.workspacePath === null ? undefined : state.workspacePath ?? models.workspace;
  if (state.sessionId !== workspaceSession || directory !== activeWorkspace) {
    const directoryChanged = directory !== activeWorkspace;
    closeSubtaskView();
    workspaceSession = state.sessionId;
    activeWorkspace = directory;
    workspaceGeneration++;
    resetMessageWebpages?.();
    ui?.reset();
    uiOwner = undefined;
    syncFilesPreview?.();
    if (directoryChanged) void syncFilesWorkspace?.();
  }
  // Switching away and back cannot revive an export waiting on a dialog or file lock.
  for (const job of pendingExports) {
    const target = state.sessions?.find(row => row.id === job.targetId);
    if (state.sessionId !== job.sessionId || (!job.allowRunning && state.runId) || state.status === Status.Starting ||
        !target || (job.title !== undefined && target.title !== undefined && target.title !== job.title)) pendingExports.delete(job);
  }
  const appAccess = state.status === Status.Ready || state.status === Status.Running;
  if (state.status === Status.Ready) workspaceMcpAccess ??= new AbortController();
  else {
    workspaceMcpAccess?.abort();
    workspaceMcpAccess = undefined;
  }
  if (workspaceAppAccess !== appAccess) {
    workspaceAppAccess = appAccess;
    workspaceAppAccessVersion++;
    ui?.syncAccess();
  } else if (drawingChanged) ui?.syncAccess();
  terminal?.sync(state.sessionId);
  syncBrowser(state.sessionId);
  side.sync(state.sessionId);
  if (win && !win.isDestroyed()) win.webContents.send(Channel.Update, state);
}

let sequence = 0;
const attachmentRejected = Symbol('attachment rejected before submitting');
const steerUnavailable = Symbol('no active steering step');
type HostReply = Reply | AgentTerminalReply | ScheduleResultReply | TurnChangesReply | Pick<Reply, 'requestId' | 'accepted'>;
function requestReply(child: ChildProcess, command: Command, signal?: AbortSignal): Promise<HostReply> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const requestId = ++sequence;
  return new Promise((accept, reject) => {
    function finish(reply?: HostReply) {
      child.off('close', exited);
      child.off('message', receive);
      signal?.removeEventListener('abort', exited);
      const externalOwner = child === host || scopedHosts?.owns(child);
      if (reply && command.type === 'externalConversation' && externalOwner && 'externalConversation' in reply && reply.externalConversation)
        accept(reply);
      else if (reply?.accepted && command.type === 'configurationBarrier' && externalOwner) accept(reply);
      else if (reply?.accepted && (child === host || side.owns(child))) accept(reply);
      else if (child === host && reply && 'state' in reply &&
          (command.type === 'send' || command.type === 'steer') && reply.attachmentRejected) reject(attachmentRejected);
      else if (child === host && reply && 'state' in reply && command.type === 'steer' && reply.steerUnavailable)
        reject(steerUnavailable);
      else reject(new Error('Host did not accept this request'));
    }
    function receive(message: HostReply | SessionView) {
      if ('requestId' in message && message.requestId === requestId) finish(message);
    }
    const exited = () => finish();
    child.once('close', exited);
    child.on('message', receive);
    signal?.addEventListener('abort', exited, { once: true });
    child.send({ ...command, requestId }, error => { if (error) finish(); });
  });
}

async function request(child: ChildProcess, command: Command, signal?: AbortSignal): Promise<Snapshot & Pick<Reply,
  'preview' | 'attachmentFile' | 'matches' | 'document' | 'appResult' | 'mcpProbe' | 'mcpProbeResource' | 'diagnostics' | 'usageSummary' | 'schedule' | 'jobOutput' | 'commandFeedback'>> {
  const reply = await requestReply(child, command, signal);
  if (!('state' in reply)) throw new Error('The Host reply did not contain a session state');
  return {
    ...withBrand(reply.state), preview: reply.preview, attachmentFile: reply.attachmentFile, matches: reply.matches, document: reply.document,
    appResult: reply.appResult, mcpProbe: reply.mcpProbe, mcpProbeResource: reply.mcpProbeResource,
    diagnostics: reply.diagnostics, usageSummary: reply.usageSummary,
    schedule: reply.schedule, jobOutput: reply.jobOutput, commandFeedback: reply.commandFeedback,
  };
}

const serviceFetch: typeof fetch = (input, init) => {
  const target = input instanceof Request ? input.url : input;
  const matches = outboundHeaderPolicy.headers(target);
  if (!matches.length) return fetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  for (const { name, value } of matches) {
    if (!headers.has(name)) headers.set(name, value);
  }
  return fetch(input, { ...init, headers, redirect: 'error' });
};

function hostNode() {
  return app.isPackaged ? resolve(process.resourcesPath, 'node', 'node.exe') : process.env.HARNESS_NODE;
}

function spawnHost(selected: NonNullable<ReturnType<ModelProfile['launch']>>, profile: string, temporary: boolean,
  scoped?: ScopedHostLaunch) {
  mkdirSync(profile, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...selected.env, HARNESS_COMPUTER: !temporary && computerEnabled ? '1' : '0', DSH_HOME: profile, DSH_TELEMETRY_DISABLED: '1',
    HARNESS_DESKTOP_EXECUTABLE: !temporary && computerEnabled ? process.execPath : undefined,
    HARNESS_PROXY: proxies.application(), HARNESS_EXTERNAL_PROFILE: scoped ? '1' : undefined,
    HARNESS_BOOTSTRAP: '1',
    HARNESS_RUNTIME: JSON.stringify(runtimeSettings.current()),
    HARNESS_COMMAND_SANDBOX: !temporary && externalSandboxMode === CommandMode.Sandbox ? '1' : undefined,
    HARNESS_DSH_SKILLS: temporary ? undefined : testing ? resolve(layout.root, 'dsh-skills') : resolve(app.getPath('home'), '.dsh', 'skills'),
    HARNESS_AGENTS_SKILLS: temporary ? undefined : testing ? resolve(layout.root, 'agent-skills')
      : resolve(app.getPath('home'), '.agents', 'skills'),
    HARNESS_MANAGED_SKILLS: temporary ? undefined : resolve(layout.harness, 'skills'),
    HARNESS_PLUGIN_PROFILE: temporary ? undefined : resolve(layout.harness, 'extension-profile'),
    HARNESS_PLUGIN_ASSETS: temporary ? undefined : layout.plugins };
  if (temporary) env.HARNESS_WORKSPACE = '';
  for (const key of ['SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'PATH', 'PATHEXT', 'NODE_EXTRA_CA_CERTS']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (!temporary) {
    const python = pythonRuntime(app.isPackaged, env);
    if (python) {
      Object.assign(env, python.shellEnv);
      env.HARNESS_PYTHON = python.executable;
    }
  }
  const mcp = temporary ? undefined : extensions.mcpBootstrap();
  const modelProviders = temporary ? undefined : scoped?.modelProviders ?? models.externalProviders();
  const targets = [selected.env.HARNESS_BASE_URL + '/chat/completions',
    ...(modelProviders ?? []).map(({ baseURL }) => baseURL + '/chat/completions'), ...(mcp?.endpoints ?? [])];
  const webSearch = temporary ? undefined : webSearchSettings.launch();
  if (webSearch?.search) targets.push(webSearch.search.endpoint);
  if (webSearch?.fetch?.kind === WebFetchMode.Service) targets.push(webSearch.fetch.endpoint);
  const bootstrap = {
    modelProviders,
    webSearch,
    credentials: mcp?.credentials ?? {},
    mcpCredentials: mcp?.mcpCredentials,
    outboundHeaders: [...new Set(targets)].flatMap(target => {
      const headers = outboundHeaderPolicy.headers(target);
      return headers.length ? [{ target, headers }] : [];
    }),
  };
  const child = fork(resolve(__dirname, 'host.mjs'), [], {
    execPath: hostNode(),
    execArgv: [], cwd: profile, env, windowsHide: true,
    stdio: ['pipe', 'ignore', testing ? 'inherit' : 'ignore', 'ipc'],
  });
  child.stdin?.on('error', () => {});
  child.stdin?.end(JSON.stringify(bootstrap));
  proxies.connectHost(child);
  return child;
}

type HostMessage = SessionView | Reply | AgentTerminalReply | TurnChangesReply | DeviceJob | ExternalConversationNotification |
  WebsiteAdmissionRequest | HostStartupMessage | SubtaskViewUpdate | { externalCatalogChanged: true } |
  import('../shared/plugins/oauth.js').OAuthRequest;

function handleExternalHostMessage(child: ChildProcess, state: HostMessage, binding: ExternalHostBinding | undefined,
  current: () => boolean) {
  if ('externalCatalogChanged' in state) {
    desktopViewer.invalidate();
    return true;
  }
  if ('websiteAdmission' in state) {
    const decide = (allowed: boolean) => {
      if (child.connected)
        child.send({ type: 'websiteAdmission', id: state.websiteAdmission, allowed: allowed && current() } satisfies Command, () => {});
    };
    if (current() && chromeWebLaunch) void chromeWebLaunch.admit(state, binding).then(decide, () => decide(false));
    else decide(false);
    return true;
  }
  if ('externalConversationEvent' in state || 'externalGoalEvent' in state || 'externalWorkspaceEvent' in state) {
    if ('externalConversationEvent' in state) {
      chromeConversations?.observe(state, binding);
      chromeWebLaunch?.observe(state, binding);
      if (binding) desktopViewer.observe(binding.scope, state);
    }
    if ('externalWorkspaceEvent' in state) {
      chromeConversations?.observeWorkspace(state);
      desktopViewer.invalidate();
    }
    for (const listener of externalReaders) {
      try { listener(state, binding); } catch { mainLog.warn('ExternalAccess', 'An app-server notification could not be delivered'); }
    }
    return true;
  }
  if ('mcpTokenRequest' in state) {
    const send = (access?: import('../shared/plugins/oauth.js').OAuthAccess) => {
      if (child.connected) child.send({ mcpTokenReply: state.mcpTokenRequest,
        access: current() ? access : undefined } satisfies import('../shared/plugins/oauth.js').OAuthReply, () => {});
    };
    if (current()) void extensions.access(state).then(send, () => send());
    else send();
    return true;
  }
  if ('deviceJob' in state && (state.source === 'chrome' || state.source === 'external')) {
    if (state.source === 'chrome' && state.kind === 'browser' && chromeConversations && current())
      void chromeConversations.browserJob(child, state);
    else child.send({ type: 'deviceAnswer', id: state.deviceJob,
      error: { code: 'BROWSER_NOT_DISPATCHED', message: 'This device operation requires an authorized desktop or Chrome page.' } }, () => {});
    return true;
  }
  return false;
}

function launch() {
  if (closing || host) return;
  const selected = models.launch(layout.harness, runtimeSettings.current().subagentModelId);
  if (!selected) return;
  const scope = models.partition();
  const selection = models.scopeSelection();
  if (scope && selection) void scopeLaunches.remember(scope, selection, !existsSync(resolve(selected.directory, 'active.json')))
    .catch(() => mainLog.warn('ExternalAccess', 'Could not record the session profile launch settings'));
  const binding = scope ? { scope, generation: randomUUID() } : undefined;
  const launchedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - launchedAt);
  mainLog.info('Harness', 'Startup requested', { timeoutMs: hostStartupTimeoutMs });
  const child = spawnHost(selected, selected.directory, false);
  host = child;
  externalHostBinding = binding;
  let resolveStartup!: (ready: boolean) => void;
  waitForHost = new Promise<boolean>(resolve => { resolveStartup = resolve; });
  let starting = true;
  let started = false;
  let phase: typeof HostStartupPhase.Modules | HostStartupMessage['startupPhase'] = HostStartupPhase.Modules;
  // A local module can hang even its own event loop. Keep the settings UI available for removal.
  const startup = setTimeout(() => {
    if (host !== child || !starting) return;
    mainLog.error('Harness', 'Startup timed out', { phase, elapsedMs: elapsed() });
    child.kill();
  }, hostStartupTimeoutMs);
  const current = () => host === child && child.connected && !closing && !switching;
  child.on('message', (state: HostMessage) => {
    if (host !== child || 'requestId' in state || 'proxyLookup' in state) return;
    if (handleExternalHostMessage(child, state, binding, current)) return;
    if ('subtaskWatchId' in state) {
      if (!closing && subtaskOwner?.host === child && subtaskOwner.watchId === state.subtaskWatchId &&
          subtaskOwner.sessionId === state.parentId && subtaskOwner.childId === state.childId && !win.isDestroyed())
        win.webContents.send(Channel.SubtaskUpdate, state);
      return;
    }
    if ('startupPhase' in state) {
      if (!starting || !Object.values(HostStartupPhase).includes(state.startupPhase)) return;
      if (state.startupPhase !== HostStartupPhase.Complete) {
        phase = state.startupPhase;
        mainLog.info('Harness', 'Startup phase', { phase, elapsedMs: elapsed() });
        return;
      }
      const status = state.initialStatus;
      if (!Object.values(Status).includes(status)) return;
      starting = false;
      started = status === Status.Ready || status === Status.Running || status === Status.Stopping;
      clearTimeout(startup);
      resolveStartup(started);
      desktopViewer.hostChanged(scope);
      const log = status === Status.Error ? mainLog.error : mainLog.info;
      const failure = status === Status.Error && state.failure &&
        Object.values(HostStartupStep).includes(state.failure.step) && Object.values(HostStartupReason).includes(state.failure.reason)
        ? state.failure : undefined;
      log('Harness', 'Startup completed', { status, phase, elapsedMs: elapsed(), step: failure?.step, reason: failure?.reason });
      return;
    }
    if ('deviceJob' in state) {
      if (!jobs)
        child.send({ type: 'deviceAnswer', id: state.deviceJob,
          error: { code: 'BROWSER_NOT_DISPATCHED', message: 'This device operation requires an authorized desktop or Chrome page.' } }, () => {});
      else if (state.kind === 'drawio' ? availableTools.includes(drawioUpdateTool) :
          state.kind === 'browser' && availableTools.includes(browserToolName)) void jobs.handle(child, state);
      return;
    }
    if (!('status' in state)) return;
    jobs?.sync(child, state);
    if (!starting && state.status === Status.Ready) started = true;
    forward(withBrand(state, binding?.generation));
  });
  child.once('disconnect', () => {
    resolveStartup(false);
    chromeConversations?.hostLost(child);
    if (host === child) jobs?.sync();
  });
  child.once('error', (error: NodeJS.ErrnoException) => {
    if (host === child) {
      mainLog.error('Harness', 'Process error', { phase, errno: error.errno, uptimeMs: elapsed() });
      resolveStartup(false);
      jobs?.sync();
      forward(offline());
    }
  });
  child.once('close', (code, signal) => {
    clearTimeout(startup);
    const expected = host !== child || closing;
    const log = expected ? mainLog.info : mainLog.warn;
    log('Harness', 'Process exited', { code, signal, phase, uptimeMs: elapsed(), expected });
    resolveStartup(false);
    if (host !== child) return;
    jobs?.sync();
    terminal?.close();
    void side.close();
    host = undefined;
    externalHostBinding = undefined;
    desktopViewer.hostChanged(scope);
    forward(offline());
    if (started && !closing) launch();
  });
  return child;
}

async function shutdown() {
  ui?.reset();
  uiOwner = undefined;
  jobs?.sync();
  terminal?.close();
  await side.close();
  await scopedHosts?.close();
  const child = host;
  if (!child) return;
  subtaskOwner = undefined;
  host = undefined;
  externalHostBinding = undefined;
  waitForHost = undefined;
  const done = new Promise<void>(accept => child.once('close', () => accept()));
  const timer = setTimeout(() => child.kill(), 5000);
  try {
    if (child.connected) child.send({ type: 'close' }, () => {});
    await done;
  } finally {
    clearTimeout(timer);
  }
}

function listen(channel: string, handler: (input: unknown, sessionId: unknown) => unknown) {
  ipcMain.handle(channel, (event, value: unknown, sessionId: unknown) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== pageURL) throw new Error('Invalid caller');
    return handler(value, sessionId);
  });
}

async function connectRenderer() {
  let activeMcpAppCalls = 0;
  let savingDefaultPermission = false;
  function requireIdleIntegrations() {
    if (side.busy || activeMcpAppCalls > 0) throw new Error('Runtime is busy');
  }

  proxies.connect(listen, reconfigure);
  listen(ExternalAccessChannel.Status, () => external?.status());
  listen(ExternalAccessChannel.Configure, port => external?.configure(port));
  listen(ExternalAccessChannel.Rotate, () => external?.rotate());
  listen(ExternalAccessChannel.CopyConfiguration, value => {
    if (typeof value !== 'string' || !value || value.length > 8192) return false;
    clipboard.writeText(value);
    return true;
  });
  listen(ExternalAccessChannel.CopyWebSocket, () => {
    const config = external?.currentWebSocket();
    if (!config) return false;
    clipboard.writeText(JSON.stringify(config, null, 2));
    return true;
  });
  listen(ExternalAccessChannel.List, desktopViewer.list);
  listen(ExternalAccessChannel.MoreOfficial, desktopViewer.moreOfficial);
  listen(ExternalAccessChannel.Read, desktopViewer.read);
  listen(ExternalAccessChannel.ReleaseView, desktopViewer.release);
  listen(ExternalAccessChannel.Preview, desktopViewer.preview);
  listen(ExternalAccessChannel.OfficialProfile, desktopViewer.officialProfile);
  listen(ExternalAccessChannel.SelectOfficialProfile, desktopViewer.selectOfficialProfile);
  connectApplication(listen, layout, () => models.launch(layout.harness)?.directory, testing);
  if (updates) connectAutoUpdate(listen, updates);
  listen(ApplicationChannel.Usage, async (sessionId, days) => {
    const child = host;
    const current = workspaceIdentity();
    if (!child?.connected || closing || switching || typeof sessionId !== 'string' || !sessionId ||
        sessionId !== workspaceSession || !isUsageDays(days)) throw new Error('No active usage scope');
    const { usageSummary } = await request(child, { type: 'usage', sessionId, days });
    if (!usageSummary || closing || switching || child !== host || current !== workspaceIdentity())
      throw new Error('Usage scope changed');
    return usageSummary;
  });
  if (process.platform === 'win32') {
    connectWindowControls(win, listen, () => preferences.language());
    const updateBackground = () => {
      void preferences.read().then(state => {
        if (!win.isDestroyed()) win.setBackgroundColor(windowBackground(state));
      });
    };
    nativeTheme.on('updated', updateBackground);
    win.once('closed', () => nativeTheme.removeListener('updated', updateBackground));
  }
  listen(Channel.Preferences, async patch => {
    if (patch === undefined) return preferences.read();
    const state = await preferences.update(patch);
    if (process.platform === 'win32' && !win.isDestroyed()) win.setBackgroundColor(windowBackground(state));
    return state;
  });
  listen(RuntimeSettingsChannel, async input => {
    if (input !== undefined) await reconfigure(() => {
      requireIdleIntegrations();
      if (runtimeSettings.current().mcpAppsEnabled && input && typeof input === 'object' &&
          'mcpAppsEnabled' in input && input.mcpAppsEnabled === false && !confirmDiscardDrawings()) return false;
      return runtimeSettings.save(input);
    });
    return runtimeSettings.current();
  });
  listen(Channel.DefaultPermission, async mode => {
    const previous = runtimeSettings.current().defaultPermissionMode;
    if (mode === undefined || mode === previous) return previous;
    if (!isPermissionMode(mode)) throw new Error('Invalid default permission mode');
    if (switching || closing || savingDefaultPermission) throw new Error('Cannot configure the model');
    const child = host;
    const apply = (value: typeof mode) => child?.connected
      ? requestReply(child, { type: 'defaultPermission', mode: value }, AbortSignal.timeout(5000)) : undefined;
    savingDefaultPermission = true;
    try {
      await apply(mode);
      await runtimeSettings.save({ defaultPermissionMode: mode });
    } catch (error) {
      await apply(previous)?.catch(() => mainLog.warn('RuntimeSettings', 'Could not restore the permission default'));
      throw error;
    } finally {
      savingDefaultPermission = false;
    }
    return runtimeSettings.current().defaultPermissionMode;
  });
  listen(Channel.AutoLaunch, enabled => preferences.setAutoLaunch(enabled));
  listen(WebSearchSettingsChannel, async input => {
    if (input !== undefined) await webSearchSettings.save(input, write => reconfigure(() => {
      requireIdleIntegrations();
      if (!confirmDiscardDrawings()) throw new Error('Unsaved drawing');
      return write();
    }));
    return webSearchSettings.current();
  });
  listen(OutboundHeaderChannel, async update => {
    if (update !== undefined) await reconfigure(() => outboundHeaders.save(update));
    return outboundHeaders.current();
  });
  listen(OutboundHeaderPolicyChannel, () => outboundHeaderPolicy.view());
  listen(Channel.ModelProbe, input => models.probe(input, serviceFetch));
  const workspaceFor: BrowserWorkspaceFor = (job, current) => {
    const workspace = activeWorkspace;
    const identity = workspaceIdentity();
    const child = host;
    if (!workspace || !identity || workspaceSession !== job.sessionId || !child?.connected || !jobs.isCurrent(job))
      throw Object.assign(new Error('Select a workspace in the current conversation before using browser file actions.'),
        { code: 'BROWSER_FILE_UNAVAILABLE' });
    const workspaceCurrent = () => !closing && !switching && host === child && child.connected &&
      workspaceSession === job.sessionId && identity === workspaceIdentity() && activeWorkspace === workspace;
    return createBrowserWorkspaceFiles({
      workspace, workspaceCurrent,
      current: () => workspaceCurrent() && jobs.isCurrent(job) && current(),
      canWrite: jobs.canWriteWorkspace(job) && models.info().execution?.workspaceAccess !== 'read',
    });
  };
  const recordingOrigins = browserRecordingOrigins(layout.browser);
  function activeHostSession(sessionId: string, current: () => boolean) {
    const child = host;
    const identity = workspaceIdentity();
    if (switching || closing || !child?.connected || !identity || workspaceSession !== sessionId) return;
    return { child, current: () => !switching && !closing && child === host && child.connected &&
      workspaceIdentity() === identity && current() };
  }
  const messageWebpages = connectMessageWebpages({
    win, listen, testing, allowed: () => preferences.externalEmbedsAllowed(),
    prepareProfile: () => browser.prepareProfile(defaultBrowserProfile),
    proxyCredentials: info => browser.proxyCredentials(info),
    claim(source) {
      const session = activeHostSession(source.sessionId, () => true);
      if (session) return { current: session.current, async verify() {
        try { await requestReply(session.child, { type: 'webpageEmbedReference', ...source }); return true; }
        catch { return false; }
      } };
    },
  });
  resetMessageWebpages = messageWebpages.reset;
  const browser = connectBrowser(win, listen, layout.browser, testing, () => preferences.language(), () => preferences.browserTabLimit(),
    async (sessionId, collect) => {
      const { key, current } = await attachmentDraft(sessionId);
      const entries = current() && collect();
      return entries ? attachments.admitBytes(key, entries, current) : undefined;
    }, () => control.embeddedChanged(), {
      started: details => control.backgroundNetwork.started(details),
      finished: details => control.backgroundNetwork.finished(details),
    }, workspaceFor, {
      scope: (sessionId, current) => activeHostSession(sessionId, current)?.current,
      workspace(sessionId, current, write) {
        const workspace = activeWorkspace;
        const session = activeHostSession(sessionId, current);
        if (!workspace || !session) return;
        const canWrite = () => models.info().execution?.workspaceAccess !== 'read';
        const valid = () => session.current() && activeWorkspace === workspace && (!write || canWrite());
        const profile = write && models.partition(false);
        const origin = profile && browserRecordingRoot(workspace);
        return { root: workspace, current: valid, files: createBrowserWorkspaceFiles({ workspace, canWrite: canWrite(), current: valid }),
          ...(profile && origin && { remember: (reference: string) =>
            recordingOrigins.remember({ profile, sessionId, reference }, origin, valid) }) };
      },
      async history(sessionId, messageId, reference, current) {
        const session = activeHostSession(sessionId, current);
        const profile = models.partition(false);
        if (!session || !profile) return null;
        const origin = await recordingOrigins.original({ profile, sessionId, reference }, session.current, async () => {
          try { await requestReply(session.child, { type: 'recordingReference', sessionId, messageId, reference }); return true; }
          catch { return false; }
        });
        return origin ? { root: origin.workspace, current: origin.current,
          files: createBrowserWorkspaceFiles({ workspace: origin.workspace, canWrite: false, current: origin.current }) } : origin;
      },
    }, async (workspace, path) => {
      const lease = await files.access(workspace, path);
      return lease?.current() ? lease.file : undefined;
    }, messageWebpages.guard, openChromePasswordManager);
  const control = connectBrowserControl({
    win, listen, embedded: browser, browserDirectory: layout.browser, workspaceFor,
    chrome: {
      extensionDirectory: resolve(__dirname, 'chrome-extension'),
      chromeDevToolsEntry: resolve(__dirname, '../node_modules', chromeDevToolsPackageEntry),
      nodePath: hostNode, packaged: app.isPackaged,
      registerNativeHost: !testing && !app.commandLine.hasSwitch('user-data-dir'),
      discoverAppServer: () => chromeChat?.discover(),
    },
    enabled: () => availableTools.includes(browserToolName),
    maxTabs: () => preferences.browserTabLimit(),
    language: () => preferences.language(),
    withdraw: ticket => jobs.withdraw(ticket),
  });
  chromeConversations?.setPairing(control.pairForExtension);
  syncBrowser = id => { browser.sync(id); control.sync(id); };
  disposeBrowserControl = async () => {
    try { await control.dispose(); }
    finally { await browser.flushProfile(); }
  };
  listen(BrowserLinkChannel, openSystemBrowserLink);
  jobs = deviceJobs(control, drawingControl((owner, name, args, deadline, signal) => {
    if (!ui || !host?.connected || closing || switching || owner.sessionId !== workspaceSession || owner.runId !== workspaceRun)
      throw new Error('No active drawing run');
    return ui.editorTool(owner.sessionId, name, args, deadline, signal);
  }, () => preferences.language()));
  const confirm = appPermission(win, listen);
  const files = connectFiles(win, listen, () => activeWorkspace, workspaceIdentity, () => workspaceSession);
  syncFilesPreview = files.syncPreviewSession;
  syncFilesWorkspace = files.sync;
  if (!editor) throw new Error('Missing diagram host');
  const drawingEnabled = () => !closing && drawioAvailable && runtimeSettings.current().mcpAppsEnabled;
  ui = connectMcpUi(win, listen, {
    language: () => preferences.language(),
    directory: () => activeWorkspace,
    owner: () => workspaceSession,
    drawing: editor,
    drawingEnabled,
    accessVersion: () => workspaceAppAccess ? workspaceAppAccessVersion : null,
    async load({ sessionId, appId, tool, seq, resultId, file }) {
      const child = host;
      const identity = workspaceIdentity();
      if (closing || switching || !child?.connected || workspaceSession !== sessionId) throw new Error('No app host');
      const current = () => !closing && !switching && host === child && child.connected &&
        identity === workspaceIdentity();
      const fileExtension = file && fileAppExtension(file.path);
      const access = file && fileExtension ? await files.access(file.workspace, file.path) : undefined;
      if (file && (!access || !access.current() || !current())) throw new Error('File unavailable');
      uiOwner = sessionId;
      const result = await request(child, { type: 'appView', sessionId, appId, tool, seq, resultId, fileExtension });
      if (!current()) throw new Error('App context changed');
      const doc = result.appResult as McpUiDocument;
      return access ? { ...doc, openedFile: openedFileAsset(access, () => workspaceAppAccess && current()) } : doc;
    },
    async call({ sessionId, appId, tool, seq, file }, server, name, args, signal, lease, grant) {
      const child = host;
      const bundled = appId === drawioAppId && server === drawioAppServer;
      const configured = bundled || extensions.list().some(item =>
        item.id === appId && item.enabled && item.kind === 'mcp' && item.description === server);
      const identity = workspaceIdentity();
      const access = workspaceMcpAccess;
      const current = () => access && access === workspaceMcpAccess &&
        !closing && !switching && !signal.aborted && host === child && child?.connected &&
        uiOwner === sessionId && workspaceSession === sessionId && identity === workspaceIdentity() &&
        (!bundled || drawingEnabled());
      if (!lease || !child || !configured || !access || !current()) throw new Error('App call declined');
      return confirm(server, name, args, AbortSignal.any([signal, access.signal]), async () => {
        if (!current()) throw new Error('App context changed');
        activeMcpAppCalls++;
        try {
          const fileExtension = file && fileAppExtension(file.path);
          const response = await request(child, { type: 'appCall', sessionId, appId, tool, seq, fileExtension, lease, name, args });
          if (!current()) throw new Error('App context changed');
          return response.appResult;
        } finally {
          activeMcpAppCalls--;
        }
      }, bundled ? grant : undefined);
    },
    async resource({ sessionId, appId, tool, seq, file }, server, operation, signal, lease, resourceGrant) {
      const child = host;
      const entry = extensions.list().find(item => item.id === appId && item.enabled && item.kind === 'mcp');
      const identity = workspaceIdentity();
      const access = workspaceMcpAccess;
      const current = () => access && access === workspaceMcpAccess &&
        !closing && !switching && !signal.aborted && host === child && child?.connected &&
        uiOwner === sessionId && workspaceSession === sessionId && identity === workspaceIdentity();
      if (!child || !entry || !access || entry.description !== server || !current()) throw new Error('App resource unavailable');
      const execute = async () => {
        if (!current()) throw new Error('App context changed');
        activeMcpAppCalls++;
        try {
          const fileExtension = file && fileAppExtension(file.path);
          const response = await request(child, {
            type: 'appResource', sessionId, appId, tool, seq, fileExtension, lease, request: operation, resourceGrant,
          });
          if (!current()) throw new Error('App context changed');
          return response.appResult as McpUiResourceResult;
        } finally {
          activeMcpAppCalls--;
        }
      };
      return operation.method === 'resources/read' && resourceGrant
        ? confirm(server, operation.method, { uri: operation.uri }, AbortSignal.any([signal, access.signal]), execute)
        : execute();
    },
  });

  terminal = connectTerminal(win, listen, () => !closing && !switching && host?.connected ? activeWorkspace : undefined,
    async (sessionId, action) => {
      const child = host;
      const detaching = action.type === 'detach';
      if (!child?.connected || closing || (switching && !detaching) || sessionId !== workspaceSession)
        throw new Error('No active Agent terminal');
      const reply = await requestReply(child, { type: 'agentTerminal', sessionId, action });
      if (!('agentTerminal' in reply) || !reply.agentTerminal || child !== host || sessionId !== workspaceSession || closing ||
          (switching && !detaching)) throw new Error('Agent terminal scope changed');
      return reply.agentTerminal;
    });
  const attachments = new Attachments(resolve(layout.harness, 'attachment-imports'));
  function detachRenderer() {
    const pending = attachments.clear();
    detachAttachments = Promise.all([detachAttachments, pending]).then(() => {});
    closeSubtaskView();
    messageWebpages.reset();
    jobs.sync();
    void side.close();
  }
  win.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) detachRenderer();
  });
  win.webContents.on('render-process-gone', detachRenderer);
  win.once('closed', detachRenderer);
  listen(Channel.Side, async payload => {
    const { id, action, value } = (payload ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || !id || id.length > 100) return false;
    if (action === 'close') return side.dismiss(id);
    if (closing || switching || !host?.connected) return false;
    if (action === 'open') {
      const selected = models.launch(layout.harness);
      if (!selected) return false;
      return side.open(id, layout.harness, path => spawnHost(selected, path, true), state => {
        if (!win.isDestroyed()) win.webContents.send(Channel.SideUpdate, id, withBrand(state));
      });
    }
    if (typeof value !== 'string' || !value.trim() || (action !== 'send' && action !== 'stop')) return false;
    return side.dispatch(id, action, value, request);
  });
  const owner = (id: string) => models.partition() + ':' + id;
  async function attachmentDraft(sessionId: unknown) {
    const child = host;
    if (switching || closing || !child?.connected || typeof sessionId !== 'string') throw new Error('Not connected');
    const key = owner(sessionId);
    const generation = workspaceGeneration;
    const current = attachments.track(() => !switching && !closing && child === host && child.connected &&
      workspaceGeneration === generation && workspaceSession === sessionId && owner(sessionId) === key);
    const active = await request(child, { type: 'read' });
    if (!current() || active.sessionId !== sessionId ||
        (active.status !== Status.Ready && active.status !== Status.Running)) throw new Error('No active draft');
    return { key, current };
  }
  listen(Channel.Groups, async (scope, groups) => {
    const child = host;
    const binding = externalHostBinding;
    if (!child?.connected || !binding || scope !== binding.generation || closing) throw new Error('Inactive profile');
    const directory = resolve(layout.harness, 'profiles', binding.scope);
    if (groups === undefined) return sessionGroups(directory);
    if (switching) throw new Error('Inactive profile');
    const state = await request(child, { type: 'read' });
    if (child !== host || switching || closing) throw new Error('Inactive profile');
    const ids = new Set(state.sessions?.filter(row => !row.source).map(row => row.id));
    for (const draftId of state.draftSessionIds ?? []) ids.add(draftId);
    return sessionGroups(directory, { groups, known: ids });
  });
  listen(Channel.Read, async () => {
    const child = host;
    if (!child?.connected) return offline();
    const binding = externalHostBinding;
    try {
      const state = await request(child, { type: 'read' });
      return child === host ? withBrand(state, binding?.generation) : offline();
    }
    catch (error) {
      if (!child.connected || child !== host) return offline();
      throw error;
    }
  });
  listen(PresetChannel, async (input, sessionId) => {
    if (!host?.connected || switching || closing || typeof sessionId !== 'string') throw new Error('Preset unavailable');
    if (isPresetId(input)) {
      await request(host, { type: 'selectPreset', sessionId, preset: input });
      return;
    }
    if (!isPresetCommand(input)) throw new Error('Invalid preset command');
    return (await request(host, { type: 'presetCommand', sessionId, line: input })).commandFeedback;
  });
  listen(BackgroundChannel, async (input, sessionId) => {
    const action = input as Extract<Command, { type: 'job' }>['action'] | null;
    if (!host?.connected || switching || closing || typeof sessionId !== 'string' || !action ||
      typeof action.sessionId !== 'string' || typeof action.id !== 'string' ||
      (action.type !== 'stop' && !(action.type === 'read' && Number.isSafeInteger(action.offset) && action.offset >= 0))) {
      throw new Error('Invalid background job action');
    }
    return (await request(host, { type: 'job', sessionId, action })).jobOutput;
  });
  listen(ScheduleChannel, async (input, sessionId) => {
    const action = input as Extract<Command, { type: 'schedule' }>['action'] | null;
    const key = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 256;
    if (!host?.connected || switching || closing || typeof sessionId !== 'string' || !action) throw new Error('Scheduler unavailable');
    if (action.type === 'save') {
      const { draft } = action;
      const rule = draft?.rule;
      const expression = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 4096;
      if (!draft || typeof draft.name !== 'string' || draft.name.length > maxScheduleName ||
        typeof draft.text !== 'string' || draft.text.length > maxScheduleText || !Number.isFinite(new Date(draft.at).getTime()) ||
        (draft.id !== undefined && !key(draft.id)) || (draft.revision !== undefined && !key(draft.revision)) ||
        (draft.sessionId !== undefined && !key(draft.sessionId)) ||
        (draft.enabled !== undefined && typeof draft.enabled !== 'boolean') ||
        (draft.target !== undefined && !['session', 'new', 'new_once'].includes(draft.target)) || !rule ||
        !( ['once', 'daily', 'weekdays', 'weekly', 'monthly'].includes(rule.kind) ||
          (rule.kind === 'interval' && Number.isSafeInteger(rule.minutes) && rule.minutes >= 1 && rule.minutes <= maxScheduleInterval) ||
          (rule.kind === 'cron' && expression(rule.expression) && key(rule.timeZone)) ||
          (rule.kind === 'rrule' && expression(rule.expression)))) throw new Error('Invalid schedule');
    } else if (!(action.type === 'read' || (action.type === 'auto' && typeof action.enabled === 'boolean') ||
      (action.type === 'enable' && key(action.id) && typeof action.enabled === 'boolean') ||
      ((action.type === 'run' || action.type === 'remove') && key(action.id)))) throw new Error('Invalid schedule action');
    const schedule = (await request(host, { type: 'schedule', sessionId, action })).schedule;
    if (!schedule) throw new Error('Scheduler unavailable');
    return schedule;
  });
  listen(ScheduleResultChannel, async (input, sessionId) => {
    const { taskId, resultId } = (input ?? {}) as Partial<ScheduleResultRequest>;
    const child = host;
    const current = () => child === host && child?.connected && !switching && !closing && sessionId === workspaceSession;
    if (!child || !current() || typeof sessionId !== 'string' || typeof taskId !== 'string' ||
        !taskId || taskId.length > 256 || typeof resultId !== 'string' || !resultId || resultId.length > 513)
      throw new Error('Invalid schedule result');
    const reply = await requestReply(child, { type: 'scheduleResult', sessionId, taskId, resultId });
    return current() && 'scheduleResult' in reply ? reply.scheduleResult : undefined;
  });
  listen(Channel.Attach, async sessionId => {
    const { key, current } = await attachmentDraft(sessionId);
    return attachments.pick(win, key, models.info().execution?.imageInput === true, current,
      testing ? resolve(layout.root, 'attachments') : undefined);
  });
  listen(Channel.ImportAttachments, async (sessionId, files) => {
    const { key, current } = await attachmentDraft(sessionId);
    return attachments.admit(key, files, models.info().execution?.imageInput === true, current);
  });
  listen(Channel.CaptureAttachment, async value => {
    const action = value as import('../shared/protocol.js').AttachmentCapture | undefined;
    if (action?.type === 'begin') {
      const { key, current } = await attachmentDraft(action.sessionId);
      return attachments.captured.begin(key, action.name, action.size, current);
    }
    if (!action || !('id' in action) || typeof action.id !== 'string') throw new Error('Invalid attachment capture');
    if (action.type === 'chunk') return attachments.captured.append(action.id, action.bytes);
    if (action.type === 'finish') return attachments.finishCapture(action.id);
    if (action.type === 'cancel') return attachments.captured.cancel(action.id);
    throw new Error('Invalid attachment capture');
  });
  listen(Channel.Detach, token => {
    if (typeof token !== 'string') throw new Error('Invalid attachment');
    return attachments.discard(token);
  });
  listen(Channel.PreviewAttachmentDraft, async (sessionId, token) => {
    if (typeof token !== 'string') throw new Error('Invalid attachment');
    const { key, current } = await attachmentDraft(sessionId);
    return attachments.previewDraft(key, token, current);
  });
  listen(Channel.Preview, async payload => {
    const child = host;
    const generation = workspaceGeneration;
    const { sessionId, messageId, index } = (payload ?? {}) as Extract<Command, { type: 'preview' }>;
    if (switching || !child?.connected || typeof sessionId !== 'string' ||
        (typeof messageId !== 'string' && (typeof messageId !== 'number' || !Number.isSafeInteger(messageId) || messageId < 0)) ||
        !Number.isSafeInteger(index) || index < 0) throw new Error('Invalid preview');
    const result = await request(child, { type: 'preview', sessionId, messageId, index });
    const current = () => child === host && child.connected && !switching && !closing &&
      workspaceGeneration === generation && workspaceSession === sessionId;
    if (!current()) throw new Error('Preview unavailable');
    if (result.attachmentFile) return previewLocalFile(result.attachmentFile, current);
    if (!result.preview) throw new Error('Preview unavailable');
    return result.preview;
  });
  listen(Channel.ReviewTurn, async payload => {
    const child = host;
    const generation = workspaceGeneration;
    const { sessionId, seq, index } = (payload ?? {}) as Partial<Extract<Command, { type: 'reviewTurn' }>>;
    if (typeof sessionId !== 'string' || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 ||
        index !== undefined && (!Number.isSafeInteger(index) || index < 0)) return null;
    const current = () => child?.connected && child === host && workspaceSession === sessionId &&
      workspaceGeneration === generation && !switching && !closing;
    if (!child || !current()) return null;
    try {
      const reply = await requestReply(child, { type: 'reviewTurn', sessionId, seq, index }, AbortSignal.timeout(20_000));
      if (!current()) return null;
      if ('turnChangesError' in reply && reply.turnChangesError) throw new Error('Could not read turn changes');
      return 'turnChanges' in reply ? reply.turnChanges ?? null : null;
    } catch (error) {
      if (!current()) return null;
      throw error;
    }
  });
  listen(Channel.Send, async (value, sessionId) => {
    const { text, tokens, afterRunId } = (value ?? {}) as { text: string; tokens: string[]; afterRunId?: string };
    if (switching || closing || !host?.connected || typeof text !== 'string' ||
        (afterRunId !== undefined && (typeof afterRunId !== 'string' || !afterRunId)) ||
        typeof sessionId !== 'string') throw new Error('Cannot send input');
    const uploads = attachments.resolve(owner(sessionId), tokens, models.info().execution?.imageInput === true);
    if (!uploads || (!text.trim() && !uploads.length)) return false;
    const settle = attachments.hold(tokens);
    let retain = true;
    try {
      await request(host, { type: 'send', text: text.trim(), sessionId, uploads, afterRunId });
    } catch (error) {
      if (error === attachmentRejected) {
        retain = false;
        return SendReceipt.InvalidAttachments;
      }
      throw error;
    } finally {
      settle(retain);
    }
    for (const token of tokens) attachments.discard(token);
    return SendReceipt.Accepted;
  });
  listen(Channel.Steer, async (value, sessionId) => {
    const { text, tokens, runId } = (value ?? {}) as { text: unknown; tokens: string[]; runId: unknown };
    if (switching || closing || !host?.connected) return SteerReceipt.Unavailable;
    if (typeof text !== 'string' || typeof runId !== 'string' || !runId || typeof sessionId !== 'string') throw new Error('Invalid steering input');
    const uploads = attachments.resolve(owner(sessionId), tokens, models.info().execution?.imageInput === true);
    if (!uploads || (!text.trim() && !uploads.length)) return SteerReceipt.InvalidAttachments;
    const settle = attachments.hold(tokens);
    let retain = true;
    try {
      await request(host, { type: 'steer', text: text.trim(), uploads, runId, sessionId });
    } catch (error) {
      retain = error !== attachmentRejected && error !== steerUnavailable;
      if (error === attachmentRejected) return SteerReceipt.InvalidAttachments;
      if (error === steerUnavailable) return SteerReceipt.Unavailable;
      throw error;
    } finally {
      settle(retain);
    }
    for (const token of tokens) attachments.discard(token);
    return SteerReceipt.Accepted;
  });
  listen(Channel.Stop, async runId => {
    if (host?.connected && typeof runId === 'string') {
      jobs.stop(runId);
      await request(host, { type: 'stop', runId });
    }
  });
  listen(Channel.New, async (_value, sessionId) => {
    if (switching || closing || savingDefaultPermission) throw new Error('Changing model');
    if (!host) launch();
    else if (host.connected && typeof sessionId === 'string') await request(host, { type: 'new', sessionId });
  });
  listen(Channel.Select, async (targetId, sessionId) => {
    if (switching || !host?.connected || typeof targetId !== 'string' || typeof sessionId !== 'string')
      throw new Error('Cannot switch sessions');
    await request(host, { type: 'select', sessionId, targetId });
  });
  listen(Channel.PermissionMode, async (mode, sessionId) => {
    if (switching || closing || !host?.connected || !isPermissionMode(mode) || typeof sessionId !== 'string' || !sessionId)
      throw new Error('Cannot change session permission');
    await request(host, { type: 'permissionMode', sessionId, mode });
  });
  listen(Channel.Search, async payload => {
    const { sessionId, query } = (payload ?? {}) as Extract<Command, { type: 'search' }>;
    if (switching || closing || !host?.connected || typeof sessionId !== 'string' || typeof query !== 'string')
      throw new Error('Invalid search');
    const result = await request(host, { type: 'search', sessionId, query });
    return result.matches ?? [];
  });
  listen(Channel.SubtaskView, async payload => {
    const input = (payload ?? {}) as Partial<Extract<Command, { type: 'subtaskView' }>>;
    const { sessionId, watchId, action } = input;
    if (typeof sessionId !== 'string' || typeof watchId !== 'string' || !watchId) return false;
    if (action === SubtaskWatchAction.Close) {
      if (subtaskOwner?.sessionId === sessionId && subtaskOwner.watchId === watchId) closeSubtaskView();
      return true;
    }
    const child = host;
    if (!child?.connected || closing || sessionId !== workspaceSession ||
        action !== SubtaskWatchAction.Open || typeof input.childId !== 'string') return false;
    closeSubtaskView();
    const owner = { host: child, sessionId, watchId, childId: input.childId };
    subtaskOwner = owner;
    try {
      await requestReply(child, { type: 'subtaskView', sessionId, watchId, action, childId: owner.childId });
      if (subtaskOwner === owner && child === host && !closing) return true;
    } catch { /* Reclaim this watch if it no longer owns the current view. */ }
    if (subtaskOwner === owner) closeSubtaskView();
    return false;
  });
  listen(Channel.SubtaskControl, async payload => {
    const input = (payload ?? {}) as Partial<SubtaskControl>;
    const owner = subtaskOwner;
    if (!owner?.host.connected || owner.host !== host || closing || switching || owner.sessionId !== workspaceSession ||
        input.sessionId !== owner.sessionId || input.childId !== owner.childId || input.watchId !== owner.watchId) return false;
    const { host: child, sessionId, childId, watchId } = owner;
    if (input.action === SubtaskAction.Send && typeof input.text === 'string') {
      const text = input.text.trim();
      if (!text) return false;
      await requestReply(child, { type: 'subtaskControl', sessionId, childId, watchId, action: input.action, text });
    } else if (input.action === SubtaskAction.Stop && typeof input.activationId === 'string') {
      await requestReply(child, { type: 'subtaskControl', sessionId, childId, watchId,
        action: input.action, activationId: input.activationId });
    } else return false;
    return true;
  });
  listen(Channel.Diagnostics, async input => {
    const { sessionId, targetId, action } = (input ?? {}) as { sessionId?: string; targetId?: string; action?: unknown };
    const source = host;
    const generation = workspaceGeneration;
    if (!source?.connected || typeof sessionId !== 'string' || typeof targetId !== 'string' || sessionId !== workspaceSession ||
        switching || closing || (action !== SessionInspection.Read && action !== SessionInspection.CopyId &&
          action !== SessionInspection.CopySummary && action !== SessionInspection.ExportLog))
      throw new Error('Invalid session inspection request');
    const current = () => source === host && source.connected && generation === workspaceGeneration &&
      !switching && !closing && !win.isDestroyed();
    const saving = action === SessionInspection.ExportLog;
    const job = saving ? { sessionId, targetId, allowRunning: true as const } : undefined;
    if (job) pendingExports.add(job);
    try {
      const result = await request(source, action === SessionInspection.CopyId ? { type: 'read' } :
        { type: 'diagnostics', sessionId, targetId, includeLog: saving });
      if (!current() || result.sessionId !== sessionId || result.status === Status.Starting ||
          !result.sessions?.some(row => row.id === targetId)) throw new Error('Session inspection target changed');
      if (action === SessionInspection.CopyId) {
        clipboard.writeText(targetId);
        return;
      }
      const { diagnostics } = result;
      if (!diagnostics) throw new Error('Diagnostics unavailable');
      if (action === SessionInspection.CopySummary) {
        clipboard.writeText(JSON.stringify(diagnosticSummary(targetId, diagnostics), null, 2));
        return;
      }
      if (job) return await saveDiagnosticLog(win, targetId, diagnostics, () => current() && pendingExports.has(job));
      return diagnostics;
    } finally {
      if (job) pendingExports.delete(job);
    }
  });
  listen(Channel.Export, async payload => {
    const { sessionId, targetId, format = SessionExportFormat.Markdown } = (payload ?? {}) as Extract<Command, { type: 'export' }>;
    if (switching || closing || !host?.connected || typeof sessionId !== 'string' || typeof targetId !== 'string' ||
        !isSessionExportFormat(format))
      throw new Error('Invalid export');
    const current = host;
    const job = { sessionId, targetId, title: undefined as string | undefined };
    pendingExports.add(job);
    try {
      const { document, sessions } = await request(current, { type: 'export', sessionId, targetId, format, language: preferences.language() });
      const target = sessions?.find(row => row.id === targetId);
      if (!document || !target || document.format !== format) throw new Error('No conversation to export');
      if (target.title !== undefined && target.title !== document.title) throw new Error('Conversation changed during export');
      job.title = document.title;
      return await saveConversation(win, document, () => pendingExports.has(job) && current === host &&
        current.connected && !switching && !closing && !win.isDestroyed());
    } finally {
      pendingExports.delete(job);
    }
  });
  listen(Channel.Manage, async payload => {
    const { sessionId, targetId, action } = (payload ?? {}) as Extract<Command, { type: 'manage' }>;
    const history = action?.type === 'fork' || action?.type === 'edit' || action?.type === 'delete-message';
    if (switching || closing || !host?.connected || typeof sessionId !== 'string' || typeof targetId !== 'string' ||
        !action || !(action.type === 'delete' || action.type === 'duplicate' ||
          (history && sessionId === targetId && typeof action.messageId === 'string' && action.messageId.length > 0 && action.messageId.length <= 256 &&
            (action.type !== 'edit' || typeof action.text === 'string')) ||
          (action.type === 'pin' && typeof action.pinned === 'boolean') ||
          (action.type === 'archive' && typeof action.archived === 'boolean') ||
          (action.type === 'unread' && typeof action.unread === 'boolean') ||
          (action.type === 'rename' && typeof action.title === 'string' && action.title.trim() && action.title.length <= 120)))
      throw new Error('Invalid session action');
    const result = await request(host, { type: 'manage', sessionId, targetId, action, language: preferences.language() });
    if (action.type === 'delete') ui?.closeSession(targetId);
    if (history || action.type === 'duplicate') return result.sessionId;
  });
  listen(Channel.Answer, async payload => {
    const { runId, questionId, answers } = (payload ?? {}) as { runId: string; questionId: string; answers: AnswerItem[] | null };
    const valid = answers === null || (Array.isArray(answers) && answers.every(answer =>
      typeof answer?.id === 'string' && (answer.skipped === undefined || typeof answer.skipped === 'boolean') &&
      Array.isArray(answer.selected) && answer.selected.every(item => typeof item === 'string') &&
      (answer.custom === undefined || typeof answer.custom === 'string')));
    if (!host?.connected || typeof runId !== 'string' || typeof questionId !== 'string' || !valid)
      throw new Error('Invalid answer');
    return request(host, { type: 'answer', runId, questionId, answers }).then(() => true, () => false);
  });
  listen(Channel.Computer, async change => {
    if (change === undefined) {
      if (computerEnabled === undefined) throw new Error('Unreadable computer settings');
      return { enabled: computerEnabled };
    }
    const { enabled } = (change ?? {}) as { enabled?: boolean };
    if (typeof enabled !== 'boolean' || (enabled && process.platform !== 'win32')) throw new Error('Invalid option');
    await reconfigure(async () => {
      if (enabled === computerEnabled) return false;
      requireIdleIntegrations();
      if (!confirmDiscardDrawings()) return false;
      await writeDocument(resolve(layout.settings, 'computer.json'), JSON.stringify({ enabled }));
      computerEnabled = enabled;
      return true;
    });
    if (computerEnabled === undefined) throw new Error('Unreadable computer settings');
    return { enabled: computerEnabled };
  });
  listen(Channel.ModelInfo, modelInfo);
  const listExtensions = () => [...extensions.list(), ...skillFiles.list()];
  listen(Channel.Extensions, listExtensions);
  listen(PluginCatalogChannel, async input => {
    const action = input as PluginCatalogAction;
    if (action?.type !== 'list' && (action?.type !== 'setEnabled' || typeof action.entryId !== 'string' ||
        !action.entryId || action.entryId.length > 512 || typeof action.enabled !== 'boolean')) throw new Error('Invalid plugin action');
    const current = host;
    if (closing || !current?.connected) return [];
    if (action.type === 'setEnabled') {
      await reconfigure(async () => {
        requireIdleIntegrations();
        if (!confirmDiscardDrawings()) return false;
        await requestReply(current, { type: 'pluginCatalog', action });
        return true;
      });
      return [];
    }
    const reply = await requestReply(current, { type: 'pluginCatalog', action });
    return host === current && 'state' in reply ? reply.pluginCatalog ?? [] : [];
  });
  listen(Channel.OpenExtensionFolder, async id => {
    const local = await skillFiles.openFolder(id);
    if (local !== undefined) return local;
    if (await extensions.openFolder(id)) return true;
    const current = host;
    if (typeof id !== 'string' || !id || id.length > 512 || !current?.connected || closing) return false;
    const result = await requestReply(current, { type: 'pluginCatalog', action: { type: 'folder', entryId: id } });
    if (host !== current || !('state' in result) || !result.pluginFolder ||
        !statSync(result.pluginFolder, { throwIfNoEntry: false })?.isDirectory()) return false;
    return await shell.openPath(result.pluginFolder) === '';
  });
  async function inspectMcp(id: unknown, resource?: { uri: string; grant: string }) {
    const child = host;
    if (typeof id !== 'string' || !id || id.length > 512 || !child?.connected) return;
    const current = () => !closing && !switching && host === child;
    if (!current()) return;
    try {
      const active = await request(child, { type: 'read' });
      if (active.status !== Status.Ready || !current()) return;
      const subject = { appId: id, sessionId: active.sessionId };
      const result = await request(child, resource
        ? { type: 'readMcpProbeResource', ...subject, ...resource }
        : { type: 'probeMcp', ...subject });
      if (current()) return result;
    } catch { /* The Host may have disconnected or been replaced. */ }
  }
  listen(Channel.ProbeMcp, async (id): Promise<McpProbe> =>
    (await inspectMcp(id))?.mcpProbe ?? { status: 'unavailable', tools: [] });
  listen(Channel.ReadMcpProbeResource, async (input): Promise<McpProbeResourceResult> => {
    const { id, uri, grant } = (input ?? {}) as { id?: unknown; uri?: unknown; grant?: unknown };
    if (typeof uri !== 'string' || !uri || uri.length > maxMcpProbeResourceUriLength ||
        typeof grant !== 'string' || grant.length !== mcpProbeResourceGrantLength) return { status: 'unavailable' };
    return (await inspectMcp(id, { uri, grant }))?.mcpProbeResource ?? { status: 'unavailable' };
  });
  let cancelEpoch = 0;
  listen(Channel.Install, async change => {
    if ((change as { type?: unknown })?.type === 'cancelAuthorization') {
      cancelEpoch++;
      extensions.cancelAuthorization();
      return listExtensions();
    }
    const epoch = cancelEpoch;
    await reconfigure(async () => {
      if ((change as { auth?: unknown })?.auth === 'OAuth' && epoch !== cancelEpoch)
        throw new Error('Authorization cancelled');
      const settings = change as { type?: unknown; id?: unknown } | undefined;
      if (settings?.type === 'configure' && extensions.records().some(item => item.id === settings.id && item.enabled)) {
        requireIdleIntegrations();
        if (!confirmDiscardDrawings()) throw new Error('Unsaved drawing');
      }
      return await skillFiles.change(win, change as ExtensionChange) ?? extensions.change(win, change);
    });
    return listExtensions();
  });
  listen(Channel.Approve, async payload => {
    const { runId, id, allow } = (payload ?? {}) as { runId: string; id: string; allow: boolean };
    if (!host?.connected || typeof runId !== 'string' || typeof id !== 'string' || typeof allow !== 'boolean')
      throw new Error('Invalid decision');
    jobs.decide(runId, id, allow);
    return request(host, { type: 'approve', runId, id, allow }).then(() => true, () => false);
  });
  listen(Channel.Configure, input => reconfigure(async () => {
    const { subagentModelId } = runtimeSettings.current();
    const previous = models.subagentRoute(subagentModelId);
    return await models.save(input as ModelChange) || models.subagentRoute(subagentModelId) !== previous;
  }));
  const materializeWorktree = connectWorktrees(win, listen, layout, testing, { workspace: () => models.workspace });
  listen(WorktreeChannel.Start, async input => {
    const { sessionId, action, text, tokens } = (input ?? {}) as Partial<WorktreeStartRequest>;
    const notSent = (problem: WorktreeProblem): WorktreeStartResult => ({ model: modelInfo(), status: 'notSent', problem });
    if (typeof sessionId !== 'string' || typeof text !== 'string' || !action || closing || switching)
      return notSent('runtimeUnavailable');
    const sourceWorkspace = models.workspace;
    const sourceHost = host;
    if (!sourceWorkspace) return notSent('noFolder');
    if (action.workspace !== sourceWorkspace) return notSent('changed');
    if (!sourceHost?.connected) return notSent('runtimeUnavailable');
    if (!Array.isArray(tokens)) return { model: modelInfo(), status: 'invalidAttachments' } satisfies WorktreeStartResult;
    const uploads = attachments.resolve(owner(sessionId), tokens, models.info().execution?.imageInput === true);
    if (!uploads) return { model: modelInfo(), status: 'invalidAttachments' } satisfies WorktreeStartResult;
    if (!text.trim() && !uploads.length) return notSent('runtimeUnavailable');
    let target: Awaited<ReturnType<typeof materializeWorktree>> | undefined;
    let source: Snapshot | undefined;
    const result: Omit<WorktreeStartResult, 'model'> = { status: 'notSent' };
    const settle = attachments.hold(tokens);
    const info = await reconfigure(async () => {
      source = await request(sourceHost, { type: 'read' }, AbortSignal.timeout(hostStartupTimeoutMs));
      if (host !== sourceHost || closing || source.sessionId !== sessionId || source.status !== Status.Ready ||
          source.messages.length || source.sessions?.some(row => row.id === sessionId)) throw new WorktreeError('runtimeUnavailable');
      target = await materializeWorktree(action).catch(error => {
        throw new WorktreeError(worktreeProblem(error));
      });
      if (host !== sourceHost || models.workspace !== sourceWorkspace || !selectFolder(target.path))
        throw new WorktreeError('changed');
      return true;
    }, async child => {
      let dispatched = false;
      try {
        if (!child?.connected || child !== host || !source || !target) throw new Error('Worktree runtime unavailable');
        const deadline = AbortSignal.timeout(hostStartupTimeoutMs);
        let next = await request(child, { type: 'read' }, deadline);
        if (!next.sessionId || (next.status !== Status.Ready &&
            (action.type !== 'switch' || next.status !== Status.Unknown))) throw new Error('Worktree conversation unavailable');
        if (action.type === 'switch') {
          next = await request(child, { type: 'new', sessionId: next.sessionId, waitForReady: true }, deadline);
        }
        const destination = next.sessionId;
        if (source.preset && source.preset.id !== next.preset?.id) {
          next = await request(child, { type: 'selectPreset', sessionId: destination, preset: source.preset.id }, deadline);
        }
        if (!!source.preset?.plan?.active !== !!next.preset?.plan?.active) {
          next = await request(child, { type: 'presetCommand', sessionId: destination, line: source.preset?.plan?.active ? '/plan' : '/plan off' }, deadline);
        }
        if (source.permissionMode && source.permissionMode !== next.permissionMode) {
          next = await request(child, { type: 'permissionMode', sessionId: destination, mode: source.permissionMode }, deadline);
        }
        await target.verify().catch(error => {
          throw new WorktreeError(worktreeProblem(error, 'changed'));
        });
        deadline.throwIfAborted();
        if (closing || child !== host || !child.connected || models.workspace !== target.path || !destination ||
            next.sessionId !== destination || next.status !== Status.Ready || next.messages.length ||
            next.sessions?.some(row => row.id === destination)) throw new Error('Worktree conversation expired');
        result.sessionId = destination;
        dispatched = true;
        await request(child, { type: 'send', sessionId: destination, text: text.trim(), uploads, expectedWorkspace: target.path }, deadline);
        result.status = 'accepted';
      } catch (error) {
        if (dispatched && error !== attachmentRejected) {
          result.status = 'unknown';
          return;
        }
        if (error === attachmentRejected) result.status = 'invalidAttachments';
        else result.problem = worktreeProblem(error, 'runtimeUnavailable');
        if (closing || models.workspace !== target?.path) return;
        // The destination may already own scheduled or autonomous work. Restoring
        // the original workspace must use the same idle barrier as a manual switch.
        const current = host;
        const rollbackDeadline = AbortSignal.timeout(hostStartupTimeoutMs);
        const locked = !current || (current.connected && await request(current,
          { type: 'configurationBarrier', locked: true }, rollbackDeadline).then(() => true, () => false));
        if (!locked || current !== host) return;
        try {
          if (selectFolder(sourceWorkspace)) await restartWorkspaceHost();
        } finally {
          if (current?.connected && current === host)
            await request(current, { type: 'configurationBarrier', locked: false }, rollbackDeadline).catch(() => {});
        }
      }
    }).catch(async error => {
      if (result.status === 'notSent') {
        result.problem ??= worktreeProblem(error, 'runtimeUnavailable');
        if (!closing && target && models.workspace === target.path)
          await reconfigure(() => selectFolder(sourceWorkspace)).catch(() => {});
      }
      return modelInfo();
    }).finally(() => settle(result.status === 'accepted' || result.status === 'unknown'));
    if (result.status === 'accepted' || result.status === 'unknown') {
      for (const token of tokens) attachments.discard(token);
    }
    return { ...result, model: info } satisfies WorktreeStartResult;
  });
  listen(Channel.Workspace, selection => reconfigure(async () => {
    const model = models.info();
    if (!model.model) throw new Error('Invalid workspace selection');
    if (selection === 'default') {
      if (!model.defaultWorkspace) throw new Error('Default workspace unavailable');
      return selectFolder(model.defaultWorkspace);
    }
    if (selection && typeof selection === 'object' && 'recent' in selection && typeof selection.recent === 'string') {
      const folder = workspaceHistory.select(selection.recent);
      return folder ? selectFolder(folder) : false;
    }
    if (typeof selection !== 'boolean') throw new Error('Invalid workspace selection');
    let folder: string | undefined;
    if (selection) {
      const selected = (await dialog.showOpenDialog(win, { properties: ['openDirectory'] })).filePaths[0];
      if (!selected || closing) return false;
      folder = realpathSync.native(selected);
      if (!statSync(folder).isDirectory()) throw new Error('Invalid directory');
    }
    return selectFolder(folder);
  }));
  function selectFolder(folder?: string) {
    if (closing || folder === models.workspace) return false;
    models.selectFolder(folder);
    workspaceHistory.remember(folder);
    return true;
  }
  async function restartWorkspaceHost() {
    await shutdown();
    extensions.cleanup();
    refreshOutboundHeaderPolicy();
    forward(models.info().model ? { ...offline(), status: Status.Starting } : offline());
    await files.sync();
    if (closing) throw new Error('Closing');
    return launch();
  }
  async function reconfigure(change: () => boolean | Promise<boolean>, afterLaunch?: (child?: ChildProcess) => Promise<void>) {
    if (switching || closing || savingDefaultPermission) throw new Error('Cannot configure the model');
    switching = true;
    const attempted: ChildProcess[] = [];
    try {
      const scopedChildren = await scopedHosts?.childrenForConfiguration() ?? [];
      const previous = [host, ...scopedChildren].filter((child): child is ChildProcess => Boolean(child?.connected));
      for (const child of previous) {
        attempted.push(child);
        await request(child, { type: 'configurationBarrier', locked: true }, AbortSignal.timeout(5000));
      }
      if (!await change()) return modelInfo();
      const child = await restartWorkspaceHost();
      if (afterLaunch) await afterLaunch(child);
      return modelInfo();
    } finally {
      await Promise.allSettled(attempted.filter(child => child.connected).map(child =>
        request(child, { type: 'configurationBarrier', locked: false }, AbortSignal.timeout(5000))));
      switching = false;
      scopedHosts?.resumeRetirement();
    }
  }
  await files.sync();
}

function confirmDiscardDrawings() {
  if (testing || !ui?.hasUnsavedEditors()) return true;
  const zh = preferences.language() === 'zh';
  return dialog.showMessageBoxSync(win, {
    type: 'warning', title: PRODUCT_NAME,
    message: zh ? 'Draw.io 中有未保存的更改，确定放弃吗？' : 'Discard unsaved Draw.io changes?',
    buttons: zh ? ['继续编辑', '放弃更改'] : ['Keep editing', 'Discard changes'], defaultId: 0, cancelId: 0,
  }) === 1;
}

function desktopUpdates() {
  let configuration: ReturnType<typeof updateConfiguration>;
  let unavailableReason: AppUpdatePreferences['unavailableReason'];
  if (!app.isPackaged || testing) unavailableReason = 'development';
  else if (process.platform !== 'win32' || process.arch !== 'x64' || !installedWindowsApp()) unavailableReason = 'unsupported';
  else {
    try {
      const { feedUrl } = JSON.parse(readFileSync(resolve(process.resourcesPath, UPDATE_CONFIG_FILE), 'utf8'));
      configuration = updateConfiguration(feedUrl);
    } catch { /* Distributions can omit the update feed. */ }
    if (!configuration) unavailableReason = 'unconfigured';
  }
  return new AutoUpdateService({
    currentVersion: PRODUCT_VERSION, product: PRODUCT_NAME, configuration, unavailableReason,
    settings: layout.settings, cache: resolve(layout.root, 'updates'),
    emit(state) {
      if (!closing && win && !win.isDestroyed()) win.webContents.send(AppUpdateIpc.StateChanged, state);
    },
    requestInstall(installer) {
      if (closing || pendingInstaller || !win || win.isDestroyed()) return false;
      pendingInstaller = installer;
      app.quit();
      return !!pendingInstaller;
    },
  });
}

function cancelPendingUpdate() {
  if (!pendingInstaller) return;
  pendingInstaller.cancel();
  pendingInstaller = undefined;
  updates?.cancelInstall();
}

async function quit(code: number) {
  if (closing) return;
  closing = true;
  const installer = code === 0 ? pendingInstaller : undefined;
  if (!installer) pendingInstaller?.cancel();
  extensions?.cancelAuthorization();
  editor?.close();
  desktopViewer?.close();
  try {
    await Promise.allSettled([external?.close(), chromeChat?.close()]);
    await chromeWebLaunch?.close();
    await Promise.all([
      shutdown(), preferences?.close(), flushFileWrites(), disposeBrowserControl?.(), stopBrowserAuthenticationTransport(), detachAttachments,
      updates?.close(!!installer),
    ]);
    if (installer) await installer.launch();
  } catch {
    if (installer) {
      installer.cancel();
      mainLog.error('AutoUpdate', 'Could not shut down cleanly and start the installer');
      app.relaunch();
    } else {
      mainLog.error('Desktop', 'Could not shut down cleanly');
    }
  } finally {
    app.exit(code);
  }
}

app.on('before-quit', event => {
  event.preventDefault();
  explicitQuit = true;
  if (win && !win.isDestroyed()) {
    try { win.close(); } finally { explicitQuit = false; }
  } else void quit(0);
});
app.on('window-all-closed', () => void quit(0));

function prepareDefaultWorkspace(home: string): string | undefined {
  try {
    let directory = realpathSync.native(home);
    for (const name of [PRODUCT_NAME.toLowerCase(), 'project']) {
      const path = resolve(directory, name);
      try { mkdirSync(path, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      const checked = realpathSync.native(path);
      if (!lstatSync(path).isDirectory() || relative(path, checked)) throw new Error('Invalid default workspace');
      directory = checked;
    }
    return directory;
  } catch {
    mainLog.warn('Workspace', 'Default project directory unavailable');
  }
}

function windowBackground(state: PreferenceState) {
  const theme = resolveAppearanceTheme(state.theme, state.themeId, nativeTheme.shouldUseDarkColors);
  return theme.id === 'classic-dark' ? '#1c2028' : theme.tokens['surface-raised'];
}

async function start(test?: DesktopTest) {
  app.setName(PRODUCT_NAME);
  if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
  testing = !!test;
  const config: NodeJS.ProcessEnv = {};
  for (const key of ['HARNESS_BASE_URL', 'HARNESS_MODEL', 'HARNESS_API_KEY', 'HARNESS_IMAGE_INPUT']) {
    if (!test && process.env[key] !== undefined) config[key] = process.env[key];
    delete process.env[key];
  }
  const evidence = resolve(__dirname, '../build/tests');
  if (test) mkdirSync(evidence, { recursive: true });
  layout = dataPaths(test ? mkdtempSync(resolve(evidence, '验收 profile-')) : appRoot);
  prepareDataLayout(layout);
  app.commandLine.appendSwitch('disable-background-networking');
  app.setPath('userData', layout.root);
  if (!app.requestSingleInstanceLock()) return app.exit(0);
  initLogger(layout.logs);
  mainLog.info('Desktop', 'Starting', { platform: process.platform, arch: process.arch, electron: process.versions.electron });
  app.setPath('userData', layout.desktop);
  app.setPath('sessionData', layout.desktop);
  externalOnly = !test && process.argv.includes('--app-server-host');
  let openRequested = !externalOnly;
  let initialized = false;
  let opening: Promise<void> | undefined;
  const open = () => {
    externalOnly = false;
    clearTimeout(externalIdle);
    openRequested = true;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
    if (initialized) opening ??= openDesktopWindow(test, evidence);
  };
  app.on('second-instance', (_event, argv) => {
    if (!argv.includes('--app-server-host')) open();
    void opening?.catch(() => void quit(1));
  });
  await prepareBrowserAuthenticationTransport();
  await app.whenReady();
  trustSystemCertificates();
  proxies = await loadProxySettings(layout.settings, layout.browser);
  externalSandboxMode = await loadCommandSandboxMode(layout.settings);
  runtimeSettings = await loadRuntimeSettings(layout.settings);
  webSearchSettings = await loadWebSearchSettings(layout.settings);
  outboundHeaders = await loadOutboundHeaders(layout.settings);
  try {
    const { enabled } = JSON.parse(readFileSync(resolve(layout.settings, 'computer.json'), 'utf8'));
    if (typeof enabled === 'boolean') computerEnabled = process.platform === 'win32' && enabled;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') computerEnabled = false;
  }
  preferences = new PreferenceStore(layout.settings, testing);
  extensions = new ExtensionStore(layout.plugins, resolve(layout.harness, 'extension-profile'), testing, () => preferences.language());
  skillFiles = new SkillFiles(resolve(layout.harness, 'skills'), testing ? layout.plugins : undefined);
  refreshOutboundHeaderPolicy();
  const defaultWorkspace = prepareDefaultWorkspace(test ? layout.root : app.getPath('home'));
  workspaceHistory = await loadWorkspaceHistory(layout.settings, defaultWorkspace);
  try {
    const modelDirectory = test?.live ? dataPaths(appRoot).settings : layout.settings;
    models = new ModelProfile(modelDirectory, config, defaultWorkspace);
  } catch {
    if (test || Object.keys(config).length) throw new Error('Invalid model configuration');
    const file = resolve(layout.settings, 'model.json');
    await replaceFile(file, file + '.' + Date.now() + '.bak');
    models = new ModelProfile(layout.settings, {}, defaultWorkspace);
  }
  if (test?.live && (!models.info().model || !isLoopback(models.info().baseURL)))
    throw new Error('Live tests require a configured local model');
  const catalog = new ProductSessionCatalog(resolve(layout.harness, 'profiles'));
  scopeLaunches = new ProductScopeLaunchStore(layout.settings);
  desktopViewer = desktopConversations({
    catalog, profileSetting: resolve(layout.settings, 'external-session-profile.json'),
    defaultOfficialHome: test ? resolve(layout.root, 'official-dsh') : resolve(process.env.DSH_HOME || resolve(app.getPath('home'), '.dsh')),
    node: hostNode, activeScope: () => models.partition(),
    request(scope, source, action) {
      const owner = externalBinding(scope);
      return owner ? externalCommand({ type: 'externalConversation', clientId: desktopReader, source, action }, owner)
        : Promise.resolve({ ok: false, code: 'unavailable' });
    },
    async chooseProfile(path) {
      const selected = await dialog.showOpenDialog(win, {
        defaultPath: path, properties: ['openDirectory', 'dontAddToRecent'],
      });
      return selected.canceled ? undefined : selected.filePaths[0];
    },
    update(value) {
      if (!closing && win && !win.isDestroyed()) win.webContents.send(ExternalAccessChannel.Update, value);
    },
  });
  const chromeWorkspaceHistory = await loadWorkspaceHistory(layout.settings, defaultWorkspace, 'chrome-workspaces.json');
  const chrome = chromeConversationOperations({
    window: () => win, workspace: () => models.workspace,
    hostProcess: owner => {
      const child = externalHost(owner)?.child;
      return !closing && child?.connected ? child : undefined;
    },
    selectRecentWorkspace: path => chromeWorkspaceHistory.select(path),
    rememberWorkspace: path => chromeWorkspaceHistory.remember(path),
  });
  chromeConversations = chrome;
  const webLaunch = createChromeWebLaunch({ file: resolve(layout.browser, 'website-conversations.json') });
  chromeWebLaunch = webLaunch;
  scopedHosts = externalProfileHosts({
    enabled: () => !closing && !switching,
    async load(scope, allowReplacement) {
      const home = await catalog.home(scope);
      const original = await scopeLaunches.readAuthority(scope);
      if (!home || !original || scope === models.partition()) return;
      const subagentModelId = runtimeSettings.current().subagentModelId;
      const selected = models.launchForScope(layout.harness, scope, original.selection, subagentModelId);
      if (selected) return { ...selected, directory: home };
      if (!allowReplacement) return;
      const replacement = models.launchForReplacement(layout.harness, scope, original.selection, subagentModelId);
      if (replacement) return {
        ...replacement, directory: home,
        env: { ...replacement.env,
          HARNESS_REPLACEMENT_WORKSPACE_IDENTITY: original.workspace ? JSON.stringify(original.workspace) : undefined },
      };
    },
    spawn: selected => spawnHost(selected, selected.directory, false, selected),
    async barrier(child) {
      const signal = AbortSignal.timeout(5000);
      try {
        await request(child, { type: 'configurationBarrier', locked: true }, signal);
        return true;
      } catch {
        if (signal.aborted && child.connected) child.send({ type: 'configurationBarrier', locked: false } satisfies Command, () => {});
        return false;
      }
    },
    message(child, owner, input) {
      if (!input || typeof input !== 'object' || 'requestId' in input || 'proxyLookup' in input) return;
      const current = () => !closing && !switching && externalHost(owner)?.child === child;
      handleExternalHostMessage(child, input as HostMessage, owner, current);
    },
    changed: scope => desktopViewer.hostChanged(scope),
    disconnected: child => chrome.hostLost(child),
    startupTimeout: hostStartupTimeoutMs,
  });
  let archivedReader: NativeSessionReader | undefined;
  const scopedConversations = partitionedConversations({ catalog, command: externalCommand,
    binding: externalBinding, configuredScope: () => models.partition(),
    open: (scope, allowReplacement) => scopedHosts?.open(scope, allowReplacement) ?? Promise.resolve(undefined),
    replacement: owner => scopedHosts?.owner(owner)?.replacement === true,
    async replacementModel(scope, requested) {
      const selection = await scopeLaunches.read(scope);
      return selection && models.replacementModel(selection, requested);
    },
    native() {
      const executable = hostNode();
      if (!executable) throw new Error('Native session reader is unavailable.');
      return archivedReader ??= new NativeSessionReader(executable);
    },
  });
  const backend: AppServerBackend = {
    command: scopedConversations.command,
    binding: externalBinding,
    retain: owner => scopedHosts?.retain(owner) ?? (() => {}),
    subscribe(listener) {
      externalReaders.add(listener);
      return () => externalReaders.delete(listener);
    },
    models: owner => owner && !sameConversationBinding(externalHostBinding, owner)
      ? scopedHosts?.owner(owner)?.models ?? [] : models.externalModels(),
    async replacementModels(scope) {
      const selection = await scopeLaunches.read(scope);
      return selection ? models.replacementModels(selection) : [];
    },
  };
  external = externalAccess({
    backend, home: app.getPath('home'), settings: layout.settings,
    launcher: process.platform === 'win32' ? resolve(app.isPackaged ? resolve(process.execPath, '..') : __dirname,
      PRODUCT_NAME.toLowerCase() + '-cli.exe') : undefined,
    clientsChanged: updateExternalIdle, warning: message => mainLog.warn('ExternalAccess', message),
  });
  chromeChat = chromeChatServer({
    backend, origin: chromeExtensionOrigin,
    binding: {
      home: app.getPath('home'),
      operations: peer => ({ ...chrome.operations(peer), ...webLaunch.operations(peer) }),
      recentChromeWorkspaces: () => chromeWorkspaceHistory.list(),
      prepareChromeSend: chrome.prepare, prepareChromeCreate: chrome.prepareCreate,
      extractChromeDocuments(files, signal) {
        const python = pythonRuntime(app.isPackaged, {});
        if (!python) throw new Error('The packaged document reader is unavailable.');
        return extractChromeDocuments(files, { pythonExecutable: python.executable,
          parserPath: resolve(__dirname, 'chrome-document-parser.py'), signal });
      },
    },
  });
  await external.start();
  initialized = true;
  if (openRequested) {
    open();
    await opening;
  } else {
    launch();
    updateExternalIdle();
  }
}

async function openDesktopWindow(test: DesktopTest | undefined, evidence: string) {
  await chromeChat?.start();
  const windowsChrome = process.platform === 'win32' ? {
    frame: false, titleBarStyle: 'hidden' as const, backgroundColor: windowBackground(await preferences.read()),
  } : {};
  win = new BrowserWindow({
    ...windowsChrome,
    icon: resolve(__dirname, '../resources/icons/logo.png'),
    title: PRODUCT_NAME, width: 1440, height: 900, minWidth: 900, minHeight: 520,
    show: false, autoHideMenuBar: true,
    webPreferences: {
      backgroundThrottling: !testing,
      preload: resolve(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false,
    },
  });
  connectInlineImageMenu(win, () => preferences.language());
  if (process.platform === 'win32') win.setAppDetails({ appId: APP_USER_MODEL_ID });
  win.on('close', event => {
    if (closing || testing) return;
    if (!confirmDiscardDrawings()) {
      event.preventDefault();
      cancelPendingUpdate();
      return;
    }
    if (!explicitQuit && external?.hasClients() && !pendingExecution) {
      event.preventDefault();
      externalOnly = true;
      win.hide();
      return;
    }
    if (!pendingExecution && !(pendingInstaller && (side.busy || external?.hasClients()))) return;
    const zh = preferences.language() === 'zh';
    if (dialog.showMessageBoxSync(win, {
      type: 'warning', title: PRODUCT_NAME,
      message: zh ? '仍有会话、后台任务或助手终端正在运行，关闭窗口将停止它们。' : 'Closing this window will stop running conversations, background jobs, and assistant terminals.',
      buttons: zh ? ['返回', '停止并退出'] : ['Go back', 'Stop and quit'], defaultId: 0, cancelId: 0,
    }) !== 1) {
      event.preventDefault();
      cancelPendingUpdate();
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-prevent-unload', event => {
    const zh = preferences.language() === 'zh';
    const result = dialog.showMessageBoxSync(win, {
      type: 'warning', title: PRODUCT_NAME,
      message: zh ? '有未保存的更改，确定放弃并关闭吗？' : 'Discard unsaved changes and close?',
      buttons: zh ? ['继续编辑', '放弃更改'] : ['Keep editing', 'Discard changes'],
      defaultId: 0, cancelId: 0,
    });
    if (result === 1) event.preventDefault();
    else cancelPendingUpdate();
  });
  if (test) {
    win.webContents.on('console-message', details => {
      if (details.level === 'error') console.error('[Desktop] ' + JSON.stringify(details.message.slice(0, 240)));
    });
  }
  win.webContents.on('will-navigate', event => event.preventDefault());
  const contents = win.webContents;
  const speech = connectSpeech(contents, layout.settings, listen, serviceFetch);
  const isDesktopPage = (sender: typeof contents | null, detail: { isMainFrame: boolean; requestingUrl?: string }) =>
    sender === contents && detail.isMainFrame && detail.requestingUrl === pageURL;
  contents.session.setPermissionCheckHandler((sender, permission, _origin, detail) =>
    isDesktopPage(sender, detail) && (permission === 'clipboard-sanitized-write' ||
      permission === 'media' && detail.mediaType === 'audio' && speech.hasMicrophoneGrant()));
  contents.session.setPermissionRequestHandler((sender, permission, respond, detail) => {
    const allowed = isDesktopPage(sender, detail) && (permission === 'clipboard-sanitized-write' ||
      permission === 'media' && 'mediaTypes' in detail && detail.mediaTypes?.length === 1 &&
      detail.mediaTypes[0] === 'audio' && speech.consumeMicrophoneGrant());
    respond(allowed);
  });
  editor = createDrawioHost(win, layout.root, testing);
  updates = desktopUpdates();
  await connectRenderer();
  launch();
  await win.loadFile(page);
  mainLog.info('Desktop', 'Main window loaded');
  if (!test) {
    win.show();
    return;
  }
  const capture = async (name: string) => {
    await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
    writeFileSync(resolve(evidence, name), (await win.webContents.capturePage()).toPNG());
  };
  await test.run(win, capture, layout.root, test.live, async () => {
    await shutdown();
    refreshOutboundHeaderPolicy();
    launch();
  });
  await quit(0);
}

export function runDesktop(test?: DesktopTest) {
  void start(test).catch(error => {
    mainLog.error('Desktop', test ? 'Verification failed' : 'Startup failed', { reason: error instanceof DataLayoutError ? 'data-layout' :
      error instanceof OutboundHeaderLoadError ? 'outbound-headers' : error instanceof ProxyLoadError ? 'proxy' : 'initialization' });
    if (test || process.argv.includes('--app-server-host')) console.error('[DesktopVerify] ' + JSON.stringify(String(error)));
    else if (error instanceof DataLayoutError) dialog.showErrorBox(PRODUCT_NAME,
      '无法准备数据目录。请检查目录和写入权限。\n' +
      'Could not prepare app data. Check the directory and write permissions.\n' +
      error.path);
    else if (error instanceof OutboundHeaderLoadError) dialog.showErrorBox(PRODUCT_NAME, app.getLocale().startsWith('zh')
      ? '无法加载出站请求头规则。请检查以下文件或从备份恢复后重启。\n' + error.file
      : 'Could not load outbound header rules. Check this file or restore it from a backup, then restart.\n' + error.file);
    else if (error instanceof ProxyLoadError) dialog.showErrorBox(PRODUCT_NAME, app.getLocale().startsWith('zh')
      ? '无法加载代理配置。请检查以下文件或从备份恢复后重启。\n' + error.message
      : 'Could not load proxy settings. Check this file or restore it from a backup, then restart.\n' + error.message);
    else dialog.showErrorBox(PRODUCT_NAME, app.isReady() && app.getLocale().startsWith('zh')
      ? '启动失败，请检查模型配置和安装文件。'
      : 'Unable to start. Check the model configuration and application files.');
    void quit(1);
  });
}
