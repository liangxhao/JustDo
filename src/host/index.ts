import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import type { Context } from '@deepseek-ai/cordis';
import { type Agent, type AgentHandle, foldConsumedWork } from '@deepseek-ai/dsh-agent';
import { HarnessError, type MessageId } from '@deepseek-ai/dsh-llm';
import { type Session, type SessionEvent, SessionId } from '@deepseek-ai/dsh-session';
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence';
import { foldSessionTitle, truncateTitleUtf8 } from '@deepseek-ai/dsh-session-title';
import { type AskUserQuestionAnswer, UserQuestionError } from '@deepseek-ai/dsh-user-questions';

import { browserToolName } from '../../plugins/extensions/browser-control/browserToolContract.js';

import { ChromePermissionMode, isChromePermissionMode, type WebsiteAdmissionRequest } from '../shared/external-conversations.js';
import { HostStartupPhase, HostStartupReason, HostStartupStep, type HostStartupFailure, type HostStartupMessage } from '../shared/agents/host-startup.js';
import { type AnswerItem, type Command, type MessageHistoryAction, PermissionMode, isPermissionMode, type QuestionBatch, type Reply, type SessionAction,
  type SessionSubtask, type SessionView, SessionSubtaskStatus, Status } from '../shared/protocol.js';
import { externalWebpage, scanEmbedShortcodes } from '../shared/browser/embed-shortcodes.js';
import { modelFailure } from './providers/model.js';
import { replaceFileSync } from '../node/storage/replacement.js';
import { MessageProjection, project, turnChangesUpdate } from './session/projection.js';
import { reviewTurn } from './session/turn-changes.js';
import type { TurnChangesReply, TurnChangesResult } from '../shared/cowork/turn-changes.js';
import type { ChromeActivityProjection } from './session/chrome-activity.js';
import { externalConversations, isWorkspaceIdentity, withExternalPageContext, type ExternalRun, type ExternalSessionMetadata } from './session/external-conversations.js';
import { matchesGoalEnqueue } from './session/external-goals.js';
import { readUsage, reportedContextUsage, reportedUsage } from './session/usage.js';
import { isUsageDays } from '../shared/app/application-settings.js';
import { mentionsBrowserRecording } from '../shared/browser/recording-reference.js';
import { createRuntime } from './runtime.js';
import { extensionFolder, readExtensionCatalog, setCatalogEntryEnabled } from './plugins/catalog.js';
import { computerUseTool } from './execution/computer-use.js';
import { configureProxy } from './providers/proxy.js';
import { answerDevice, operate } from './execution/device.js';
import { answerOAuth } from './plugins/mcp-access.js';
import { admit, messageWithAttachments, previewExternalAttachment, previewMessageAttachment, type PreparedInput, userContent } from './session/attachments.js';
import { authorizeMessageAttachments, enableAttachmentReader } from './session/attachment-access.js';
import { accountedGuidance } from './session/guidance.js';
import { readSessionDiagnostics } from './session/session-diagnostics.js';
import { readSubtaskStatuses, trackSubtasks } from './session/subtask-status.js';
import { subtaskView } from './session/subtask-view.js';
import { ownedSubtaskIds, prepareMessageRewind, removeSessionFiles } from './session/session-files.js';
import { forkData, searchSessions, storedConversation } from './session/session-history.js';
import { liveSessionTitle, maxSessionTitleBytes, readStoredTitle, renameStoredSession } from './session/session-titles.js';
import { exportConversation } from './session/session-export.js';
import { sessionExportAttachments } from './session/session-export-attachments.js';
import { SessionExportFormat } from '../shared/cowork/session-export.js';
import { conversationContent, isConversationInput, recordAutomaticInputs } from './session/conversation-inputs.js';
import { backgroundJobs, jobAction, projectJob } from './execution/background.js';
import { mountSchedules } from './execution/schedules.js';
import type { ScheduleResultReply } from '../shared/cowork/schedules.js';
import { startupFailureReason } from './startup-failure.js';
import { isPresetCommand, isPresetId, permissionCommand, requiresDeveloperTools } from '../shared/cowork/presets.js';
import { isAgentTerminalAction, type AgentTerminalReply, type AgentTerminalResult } from '../shared/app/agent-terminal.js';
import { isAbsolute, relative } from 'node:path';
import type {} from '@deepseek-ai/dsh-tool-present/types';
import type { SubagentCatalogEntry } from '@deepseek-ai/dsh-subagent';
import type {} from '@deepseek-ai/dsh-tool-todo';

// Proxy IPC must listen during startup, which also drains Node's queued Host
// commands. Deliver those commands exactly once after opening the session.
type HostCommand = Command & { requestId?: number };
let startupCommands: HostCommand[] | undefined = [];
const reportStartup = (message: HostStartupMessage, callback?: () => void) => {
  if (process.env.HARNESS_PLUGIN_PROFILE && process.connected && process.send) process.send(message, undefined, undefined, callback);
  else callback?.();
};

async function abortStartup(step: HostStartupStep, error: unknown): Promise<never> {
  const failure = { step, reason: startupFailureReason(step, error) };
  await new Promise<void>(done => reportStartup({
    startupPhase: HostStartupPhase.Complete, initialStatus: Status.Error, failure,
  }, done));
  process.exit(1);
}

process.on('message', (command: HostCommand | import('../node/network/proxy.js').ProxyRoute | import('../shared/plugins/oauth.js').OAuthReply) => {
  if ('proxyRoute' in command) return;
  if ('mcpTokenReply' in command) return answerOAuth(command);
  if (startupCommands) startupCommands.push(command);
  else dispatch(command);
});
reportStartup({ startupPhase: HostStartupPhase.Proxy });
await configureProxy().catch(error => abortStartup(HostStartupStep.ConfigureProxy, error));
const cursorPath = 'active.json';
const replacementProfile = process.env.HARNESS_REPLACEMENT_PROFILE === '1';
const externalProfile = replacementProfile || process.env.HARNESS_EXTERNAL_PROFILE === '1';
const replacementCommands = new Set<HostCommand['type']>([
  'externalConversation', 'deviceAnswer', 'websiteAdmission', 'revokeDeviceApproval', 'configurationBarrier', 'read', 'close',
]);
interface Entry extends ExternalSessionMetadata {
  pinned?: boolean;
  guidance?: string[];
  hasMessages: boolean; // An admitted conversation or explicit copy stays listed even with an empty transcript.
}
let entries: Entry[] = [];
let cursorSessionId = '';
let removals: string[] = [];
let directoryReady = false;
// Track native first inputs until their directory markers have been committed.
const admittedSessions = new Set<string>();

function permissionModeOf(entry?: Pick<Entry, 'permissionMode' | 'source'>, agent?: Agent): PermissionMode {
  const native = entry?.source ? undefined : permissions;
  if (agent && native) return native.current(agent.session);
  return isPermissionMode(entry?.permissionMode) ? entry.permissionMode : native?.defaultPreset() ?? PermissionMode.Workspace;
}

function usesNativePermissions(entry?: Pick<Entry, 'source'>) {
  return !!permissions && !entry?.source;
}

function hasNativeMessages(events: readonly SessionEvent[]) {
  const deliveries = new Set<string>();
  for (const event of events) {
    recordAutomaticInputs(event, deliveries);
    if (event.type === 'user/message' && isConversationInput(event, deliveries)) return true;
  }
  return false;
}

async function readDirectory(): Promise<Entry | undefined> {
  let source: string;
  try {
    source = readFileSync(cursorPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const cursor = JSON.parse(source);
  const rows: Entry[] = cursor?.sessions;
  const queued: unknown = cursor?.removals ?? [];
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row.id !== 'string' || !row.id ||
      (row.source && row.title !== undefined && typeof row.title !== 'string') || typeof row.updatedAt !== 'number' || !Number.isFinite(new Date(row.updatedAt).getTime()) ||
      (row.source !== undefined && row.source !== 'external' && row.source !== 'chrome') ||
      (row.externalModel !== undefined && (!row.source || typeof row.externalModel !== 'string' || !row.externalModel)) ||
      (row.replacementModel !== undefined && (!row.source || typeof row.replacementModel !== 'string' || !row.replacementModel)) ||
      (row.replacementRevision !== undefined && (!row.replacementModel || typeof row.replacementRevision !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(row.replacementRevision))) ||
      (row.externalWorkspace !== undefined && (!row.source || typeof row.externalWorkspace !== 'string' ||
        !isAbsolute(row.externalWorkspace) || row.externalWorkspace.includes('\0'))) ||
      (row.externalWorkspaceIdentity !== undefined && (!row.externalWorkspace || !isWorkspaceIdentity(row.externalWorkspaceIdentity))) ||
      (row.chromePermission !== undefined && (row.source !== 'chrome' || !isChromePermissionMode(row.chromePermission))) ||
      (row.createdAt !== undefined && (typeof row.createdAt !== 'number' || !Number.isFinite(row.createdAt))) ||
      (row.externalTurn !== undefined && (!row.externalTurn || typeof row.externalTurn.clientTurnId !== 'string' ||
        typeof row.externalTurn.runId !== 'string' || (row.externalTurn.outcome !== undefined &&
          !(row.externalTurn.outcome === 'completed' || row.externalTurn.outcome === 'aborted' ||
            row.externalTurn.outcome === 'error' || row.externalTurn.outcome === 'blocked')))) ||
      (typeof row.hasMessages !== 'boolean' && !(row.source && row.hasMessages === undefined)) ||
      (row.pending !== undefined && (typeof row.pending !== 'string' || !row.pending)) ||
      (row.guidance !== undefined && (!row.pending || !Array.isArray(row.guidance) ||
        row.guidance.some(id => typeof id !== 'string' || !id || row.pending === id) ||
        new Set(row.guidance).size !== row.guidance.length))) ||
      new Set(rows.map(row => row.id)).size !== rows.length || !Array.isArray(queued) ||
      queued.some(id => typeof id !== 'string' || !id || rows.some(row => row.id === id)) ||
      new Set(queued).size !== queued.length)
    throw new HarnessError('Invalid session directory', HostStartupReason.InvalidSessionDirectory);
  // A pending first input can reach native storage before its directory marker.
  // Project the directory schema independently of the titles in the native log.
  const directory = rows.map(({ title, ...row }) => ({
    ...row, hasMessages: row.hasMessages ?? false,
    ...(row.source && title !== undefined && { title }),
  }));
  const active = directory.find(row => row.id === cursor.sessionId);
  if (!active) throw new HarnessError('Invalid active session', HostStartupReason.InvalidSessionDirectory);
  for (const row of directory) {
    if (row.hasMessages || !row.pending) continue;
    try {
      await using reader = await ctx.sessionPersistence.open(SessionId(row.id), 'read');
      row.hasMessages = hasNativeMessages((await reader.read()).events);
    } catch {
      console.warn('[SessionStore] Could not read conversation history');
    }
  }
  entries = directory;
  cursorSessionId = active.id;
  removals = queued;
  return active;
}

function hasListedMessages(entry: Entry) {
  return entry.hasMessages || admittedSessions.has(entry.id);
}

function viewPreset(agent: Agent) {
  const preset = presets?.view(agent);
  // Rewinding a turn can remove the native lock, but the conversation has already been used.
  if (preset?.selectable && entries.some(entry => entry.id === agent.session.id && hasListedMessages(entry))) {
    return { ...preset, selectable: false };
  }
  return preset;
}

function createAgent(id: SessionId, cwd = workspaceFolder) {
  const agentPreset = ctx.get('agentPresets')?.defaultId;
  return ctx.agents.create({
    sessionId: id, agentOptions, setup: setupAgent,
    meta: { cwd, ...(agentPreset && { agentPreset }) },
  });
}

function registeredToolsFor(agent: Agent) {
  return presets?.toolNames(agent) ?? ctx.tools.getAll(agent).map(tool => tool.name);
}

function sessionList(recovered?: { id: string; title: string }) {
  if (replacementProfile) return [];
  const displayed = new Map<string, string>();
  for (const row of state.sessions ?? []) {
    if (row.title !== undefined) displayed.set(row.id, row.title);
  }
  if (recovered) displayed.set(recovered.id, recovered.title);
  const sessions: NonNullable<SessionView['sessions']> = [];
  for (const entry of entries) {
    if (entry.source === 'external' || !hasListedMessages(entry)) continue;
    const { id, updatedAt, pinned, archived, unread, source } = entry;
    sessions.push({ id, title: liveSessionTitle(ctx, id) ?? displayed.get(id) ?? entry.title,
      updatedAt, pinned, archived, unread, source,
      running: autonomous.has(id) || (id === state.sessionId ? handle : resident.get(id))?.agent.status === 'running' || undefined });
  }
  return sessions;
}

async function restoreListTitles(signal: AbortSignal) {
  // Batch updates to the outgoing list. Native reads never update a second title store.
  const batch = new Map<string, string>();
  const publishBatch = () => {
    if (!batch.size || signal.aborted) return;
    let changed = false;
    const sessions = state.sessions?.map(row => {
      const title = batch.get(row.id);
      // An empty native title has been resolved, just like a non-empty one.
      if (title === undefined || row.title !== undefined || ctx.sessions.get(SessionId(row.id))) return row;
      changed = true;
      return { ...row, title };
    });
    batch.clear();
    if (changed) publish({ sessions });
  };
  for (const { id, title } of state.sessions ?? []) {
    if (signal.aborted) return;
    if (title !== undefined || ctx.sessions.get(SessionId(id))) continue;
    try {
      batch.set(id, await readStoredTitle(ctx, id, signal));
      if (batch.size === 32) publishBatch();
    } catch {
      if (signal.aborted) return;
      console.warn('[SessionStore] Could not read conversation title');
    }
  }
  publishBatch();
}

function writeDirectory(sessions: Entry[], sessionId: string, pendingRemovals: string[]) {
  if (!sessions.some(row => row.id === sessionId)) throw new Error('Missing active session');
  writeFileSync(cursorPath + '.tmp', JSON.stringify({ sessionId, sessions,
    ...(pendingRemovals.length && { removals: pendingRemovals }) }), { flush: true });
  replaceFileSync(cursorPath + '.tmp', cursorPath);
  entries = sessions;
  cursorSessionId = sessionId;
  removals = pendingRemovals;
}

async function finishRemoval(id: string) {
  if (!removals.includes(id)) return;
  try {
    const children = await ownedSubtaskIds(ctx, id, new Set(entries.map(row => row.id)));
    if (children.some(child => !removals.includes(child)))
      writeDirectory(entries, cursorSessionId, [...new Set([...removals, ...children])]);
    for (const target of [...children, id]) {
      await removeSessionFiles(ctx, target);
      writeDirectory(entries, cursorSessionId, removals.filter(value => value !== target));
    }
  } catch {
    // The conversation is already gone from the directory. Resume file cleanup on next launch.
    console.warn('[SessionStore] Conversation file cleanup pending');
  }
}

// A pending identity stays with its own session, including while another is active.
// Only replace the in-memory directory after the atomic file replacement succeeds.
function persist(entry: Entry, sessionId = entry.id, removedId?: string) {
  const previous = entries.find(row => row.id === entry.id);
  const remaining = entries.filter(row => row.id !== removedId);
  const sessions = previous?.updatedAt === entry.updatedAt && !!previous.pinned === !!entry.pinned
    ? remaining.map(row => row.id === entry.id ? entry : row)
    : [entry, ...remaining.filter(row => row.id !== entry.id)]
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt);
  writeDirectory(sessions, sessionId, removedId ? [...removals, removedId] : removals);
  if (entry.hasMessages) admittedSessions.delete(entry.id);
  if (removedId) admittedSessions.delete(removedId);
}

// One desktop input opens the run; steering can supply later steps in that turn.
// A completed model step, a stop acknowledgement or idle alone is insufficient.
function accountedFor(events: readonly SessionEvent[], runId: string, guidance: readonly string[] = []): Pick<SessionView, 'outcome' | 'failure'> {
  const starts = events.filter(e => e.type === 'turn/start');
  const terminals = events.filter(event => event.type === 'turn/end');
  if (starts.length !== 1 || terminals.length !== 1 || starts[0].data.turn !== terminals[0].data.turn) return {};
  // A guide removed after the turn is accounted by its own exact inbox
  // identity below. It cannot undo the native terminal for the root turn.
  const nativeRun = guidance.length ? events.slice(0, events.indexOf(terminals[0]) + 1) : events;
  const { end, droppedUnrun } = foldConsumedWork(nativeRun);
  if (droppedUnrun || end !== terminals[0]) return {};
  const reason = end.data.reason;
  if (guidance.length) {
    if (!accountedGuidance(events, runId, guidance, reason.kind === 'completed')) return {};
  } else {
    const inputs = events.filter((event): event is SessionEvent<'user/message'> => event.type === 'user/message' &&
      (event.data.id === runId || event.data.source.kind === 'user'));
    if (inputs.length !== 1 || inputs[0].data.id !== runId) return {};
  }
  switch (reason.kind) {
    case 'completed':
    case 'aborted':
    case 'blocked': return { outcome: reason.kind };
    case 'error': return { outcome: 'error', failure: modelFailure(reason.error) };
    case 'max-tokens': return { outcome: 'error', failure: 'limit' };
    default: return {};
  }
}

reportStartup({ startupPhase: HostStartupPhase.Runtime });
const {
  ctx, agentOptions, contextModel, modelRoutes, externalDefaultModel, workspace, desktop, permissions, presets, externalCommandSandbox,
  agentTerminals, computerUseUnavailable, executeComputerUse,
  extensionErrors, apps, appServices, listDiscoveredSkills, onMcpDisconnect, probeMcp, readMcpProbeResource,
} = await createRuntime(requestWorkspaceApproval, (kind, input, signal, browserCallId): ReturnType<typeof operate> => {
    const call = interactiveCall.getStore();
    const turn = call?.turn;
    if (!call || !turn || signal.aborted) throw new HarnessError('No active device request.', 'DEVICE_INVOCATION_UNAVAILABLE');
    const peer: ExternalRun | undefined = 'scope' in turn && external.of(turn.agent.session.id) === turn ? turn : undefined;
    if (peer ? kind !== 'browser' || peer.retired || peer.view.status !== Status.Running :
      turn !== activeTurn || turn.agent !== handle?.agent || turn.agent.session.id !== state.sessionId ||
      turn.runId !== state.runId || state.status !== Status.Running) {
      throw new HarnessError('No active device request.', 'DEVICE_INVOCATION_UNAVAILABLE');
    }
    if (kind === 'browser') {
      if (call.name !== browserToolName || call.callId !== browserCallId)
        throw new HarnessError('No matching browser invocation.', 'BROWSER_INVOCATION_UNAVAILABLE');
    }
    return operate(kind, input, signal, {
      sessionId: turn.agent.session.id, runId: turn.runId, callId: call.callId,
      source: peer?.scope.source ?? ('source' in turn && turn.source === 'schedule' ? 'schedule' : undefined),
    },
      async (path, content, id) => {
        let revoked = false;
        const approved = await requestApproval(path, content, signal, kind, undefined, id, undefined, () => { revoked = true; });
        if (revoked) throw new HarnessError('The browser target changed. The operation was not executed.', 'BROWSER_APPROVAL_REVOKED');
        return approved;
      });
  }, canOfferSessionApproval).catch(error => abortStartup(HostStartupStep.CreateRuntime, error));
const workspaceMutationTools = workspace?.mutations ?? [];
let projection: MessageProjection | undefined;
let streamUpdate: ReturnType<typeof setTimeout> | undefined;
let handle: AgentHandle | undefined;
const appOwners = new WeakMap<AgentHandle, string>();
const resident = new Map<string, AgentHandle>();
const titleStreams = new WeakSet<Session>();
const reclaimableResidents = new WeakSet<AgentHandle>();
const titleEdits = new Map<string, Promise<void>>();
const residentDisposals = new Map<string, Promise<void>>();
const titleRestore = new AbortController();
const scheduled = new Map<string, Promise<AgentHandle>>();
const autonomous = new Map<string, Promise<void>>();
const automaticInputs = new WeakMap<Agent['session'], Set<string>>();
const nativeStep = new WeakMap<Agent, { turn: number; step: number; signal: AbortSignal; inputs: Set<MessageId> }>();
const workspaceFolder = process.env.HARNESS_WORKSPACE || undefined;
let schedules: Awaited<ReturnType<typeof mountSchedules>> | undefined;
let state: SessionView = { sessionId: '', status: Status.Starting, messages: [], extensionErrors, apps, computerUseUnavailable };
let pending: Promise<void> | undefined;
const branches = new Set<Promise<void>>();
let closing = false;
let configuring = false;
let searchId = 0;
let usageReading: AbortController | undefined;
let presetCommand: AbortController | undefined;
let activeTurn: {
  agent: Agent; runId: string; turn?: number; step?: number; signal?: AbortSignal; guidance: MessageId[];
  permissionMode: PermissionMode; nativeWorkspace: boolean; source?: 'schedule' | 'subtask';
  autonomous?: true;
} | undefined;
const detachedRuns = new Map<string, {
  handle: AgentHandle; view: SessionView; turn: NonNullable<typeof activeTurn>; projection: MessageProjection;
}>();
const manualRuns = new Map<string, Promise<void>>();
const liveSubtasks = ctx.get('subagents') ? trackSubtasks(ctx, updateSubtaskStatus) : undefined;
const childView = subtaskView(ctx, agentOptions.provider, workspaceMutationTools, {
  taskFor: (parentId, childId) => state.sessionId === parentId
    ? state.subtasks?.find(task => task.id === childId) : undefined,
  activationFor: childId => liveSubtasks?.get(childId),
  canSend: () => !closing && !configuring && state.status === Status.Ready && handle?.agent.status === 'idle' &&
    !entries.some(entry => entry.id === state.sessionId && (entry.archived || entry.pending)),
  continuing: active => publish({ continuingSubtask: active ? true : undefined }),
  update: update => { if (process.connected) process.send?.(update); },
});

const workspaceRestrictions = new WeakMap<Agent, () => void>();
const missingWorkspaceRestrictions = new WeakMap<Agent, () => void>();

function syncWorkspaceCapability(agent: Agent) {
  if (!workspace) return;
  const restriction = missingWorkspaceRestrictions.get(agent);
  if (workspace.current(agent)) {
    restriction?.();
    missingWorkspaceRestrictions.delete(agent);
  } else if (!restriction) {
    missingWorkspaceRestrictions.set(agent, agent.ctx.tools.restrict({ deny: [...workspace.names] }));
  }
}

async function setupAgent(agentContext: Context, agent: Agent) {
  await presets?.setup(agentContext, agent);
  syncWorkspaceCapability(agent);
}

async function preparePermission(agent: Agent, entry?: Entry) {
  if (permissions && !entry?.source) {
    // Profile permission metadata predates the native preset events. Preserve
    // an existing selection only when the stored log has no native authority.
    const previous = entry?.permissionMode;
    const mode = previous === PermissionMode.Full ? PermissionMode.Workspace : previous;
    if (isPermissionMode(mode) && permissions.current(agent.session) !== mode) {
      const stored = await agent.session.readEvents(undefined, agent.session.firstLifecycleSeq);
      if (!stored.some(event => event.type === 'permission/preset' || event.type === 'sandbox/mode' ||
        event.type === 'approval/policy')) permissions.set(agent.session, mode);
    }
  } else {
    applyLegacyPermission(agent, permissionModeOf(entry));
  }
}

function applyLegacyPermission(agent: Agent, mode: PermissionMode) {
  // Chrome/app-server approvals remain at their existing boundary. When that
  // workspace used the command sandbox, Full continues to bypass prompts
  // while the shared shell itself keeps its workspace confinement.
  if (permissions) {
    const engine = mode === PermissionMode.ReadOnly ? mode : externalCommandSandbox ? PermissionMode.Workspace : PermissionMode.Full;
    if (permissions.current(agent.session) !== engine && hasRunningAgentTerminal(agent))
      throw new HarnessError('Close the running Agent terminal before changing permissions.', 'WORKSPACE_TERMINAL_ACTIVE');
    permissions.set(agent.session, engine);
  }
  if (mode === PermissionMode.ReadOnly) restrictWorkspace(agent);
  else releaseWorkspaceRestriction(agent);
}

function restrictWorkspace(agent: Agent) {
  if (workspaceMutationTools.length && !workspaceRestrictions.has(agent)) {
    workspaceRestrictions.set(agent, agent.ctx.tools.restrict({ deny: workspaceMutationTools }));
  }
}

function releaseWorkspaceRestriction(agent: Agent) {
  workspaceRestrictions.get(agent)?.();
  workspaceRestrictions.delete(agent);
}

const detachedTerminalWatches = new WeakMap<Agent, () => void>();

function stopDetachedTerminalWatch(agent: Agent) {
  detachedTerminalWatches.get(agent)?.();
  detachedTerminalWatches.delete(agent);
}

function watchDetachedTerminals(agent: Agent) {
  if (!agentTerminals || detachedTerminalWatches.has(agent) || !hasRunningAgentTerminal(agent)) return;
  const stop = agentTerminals.watchDetached(agent, running => {
    if (detachedTerminalWatches.get(agent) !== stop) return;
    if (!running) stopDetachedTerminalWatch(agent);
    if (!closing) publish({ hasRunningAgentTerminals: hasRunningAgentTerminals() });
  });
  detachedTerminalWatches.set(agent, stop);
}

function hasRunningAgentTerminal(agent: Agent) {
  return ctx.get('terminalController')?.list(agent.id).some(terminal => terminal.state === 'running') === true;
}

async function setNativePermission(agent: Agent, entry: Entry, requested: PermissionMode) {
  if (!permissions || entry.source || agent.session.id !== entry.id) return false;
  const current = permissions.current(agent.session);
  if (current === requested && entry.permissionMode === requested) return true;
  // An already running terminal still has the policy it was launched with.
  if (current !== requested && hasRunningAgentTerminal(agent)) return false;
  permissions.set(agent.session, requested);
  const permissionMode = permissions.current(agent.session);
  publish({ permissionMode, registeredTools: registeredToolsFor(agent) });
  const saved = await ctx.sessions.flush(agent.session);
  const latest = entries.find(row => row.id === entry.id);
  if (!saved || closing || !latest || latest.source || permissions.current(agent.session) !== permissionMode) return false;
  persist({ ...latest, permissionMode }, cursorSessionId);
  return handle?.agent === agent;
}

function hasRunningAgentTerminals() {
  return [handle, ...resident.values()].some(item => item && hasRunningAgentTerminal(item.agent));
}

function publish(update: Partial<SessionView>) {
  if (streamUpdate !== undefined && (update.messages || (update.status && update.status !== Status.Running))) {
    clearTimeout(streamUpdate);
    streamUpdate = undefined;
  }
  if (update.sessionId !== undefined && update.sessionId !== state.sessionId) {
    usageReading?.abort();
    childView.clear();
    state = { ...state, taskProgress: undefined, subtasks: undefined, agentTerminals: undefined };
  }
  state = { ...state, ...update };
  state.goalPauseAvailable = state.status === Status.Running && activeTurn?.autonomous === true && activeTurn.source !== 'subtask';
  if (update.status && update.status !== Status.Error) state.startupFailed = undefined;
  if (state.status !== Status.Ready) state.settledRunId = undefined;
  state.steerAvailable = state.status === Status.Running && activeTurn?.step !== undefined && !activeTurn.autonomous &&
    activeTurn.signal?.aborted === false && !state.question && !state.approval || undefined;
  state.canSwitchSession = state.status === Status.Running && !!activeTurn && !activeTurn.autonomous &&
    !state.question && !state.approval || undefined;
  if (update.sessions) {
    state.draftSessionIds = entries.filter(row => !row.source && !hasListedMessages(row)).map(row => row.id);
  }
  const agent = handle?.agent;
  const terminalAgent = !closing && agent?.session.id === state.sessionId && workspace?.current(agent) ? agent : undefined;
  if (terminalAgent) stopDetachedTerminalWatch(terminalAgent);
  agentTerminals?.sync(terminalAgent,
    items => publish({ agentTerminals: items, hasRunningAgentTerminals: hasRunningAgentTerminals() }));
  if (process.connected && (!startupCommands || state.status === Status.Starting)) process.send?.(state);
  if ('subtasks' in update) childView.sync();
}

function readProjection(id: string, events: readonly SessionEvent[], chromeActivity?: ChromeActivityProjection,
  includeLocalFiles = true): SessionView['messages'] {
  const changes = includeLocalFiles && !chromeActivity ? workspace?.changes : undefined;
  const sessionId = SessionId(id);
  const hasTurnChanges = changes ? (seq: number) => (changes.summary(sessionId, seq)?.files.length ?? 0) > 0 : undefined;
  return project(id, events, workspaceMutationTools, { chromeActivity, includeLocalFiles, hasTurnChanges });
}

const reviewableTurns = new WeakMap<SessionView['messages'], Set<number>>();

function hasReviewableTurn(seq: number) {
  const { messages } = state;
  let sequences = reviewableTurns.get(messages);
  if (!sequences) {
    sequences = new Set(messages.flatMap(row => row.turnChanges?.seq ?? []));
    reviewableTurns.set(messages, sequences);
  }
  return sequences.has(seq);
}

function taskProgress(events: readonly SessionEvent[]) {
  const latest = events.findLast(event => event.type === 'todo/write' || event.type === 'turn/start');
  return latest?.type === 'todo/write' ? latest.data.todos : undefined;
}

function subtaskRow(child: SubagentCatalogEntry, status: SessionSubtaskStatus): SessionSubtask {
  return {
    id: child.id,
    label: child.label || ('name' in child && child.name) || child.id,
    continuable: child.mode === 'continuable' ? true : undefined,
    status: liveSubtasks?.has(child.id) ? SessionSubtaskStatus.Running : status,
  };
}

function sessionSubtaskCatalog(session: Session) {
  if (!liveSubtasks) return;
  const projection = ctx.sessionProjections.getProjections(session, ['subagentCatalog']);
  if (!projection.error) return projection.values.subagentCatalog ?? [];
}

function syncSubtasks(session: Session, restore = false) {
  if (state.sessionId !== session.id || handle?.agent.session !== session) return;
  const catalog = sessionSubtaskCatalog(session);
  if (!catalog) return;
  const previous = new Map(state.subtasks?.map(task => [task.id, task]));
  const rows = catalog.map(child => previous.get(child.id) ?? subtaskRow(child, SessionSubtaskStatus.Pending));
  if (rows.length !== previous.size || rows.some((row, index) => row !== state.subtasks?.[index])) publish({ subtasks: rows });
  const cold = restore ? new Set(rows.filter(task => task.status === SessionSubtaskStatus.Pending)) : undefined;
  if (!cold?.size) return;
  const apply = (statuses?: ReturnType<typeof readSubtaskStatuses>) => {
    if (closing || handle?.agent.session !== session || state.sessionId !== session.id) return;
    publish({ subtasks: state.subtasks?.map(task => cold.has(task)
      ? { ...task, status: statuses?.get(SessionId(task.id)) ?? SessionSubtaskStatus.Unknown }
      : task) });
  };
  void session.readEvents(session.inheritedEventCount).then(events => apply(readSubtaskStatuses(events)), () => {
    console.warn('[Subtasks] Could not read the delegated agent outcomes');
    apply();
  });
}

function updateSubtaskStatus(parentId: SessionId, childId: SessionId, status: SessionSubtaskStatus) {
  if (status !== SessionSubtaskStatus.Running) childView.releaseContinuation();
  if (state.sessionId !== parentId || handle?.agent.session.id !== parentId) return;
  const task = state.subtasks?.find(row => row.id === childId);
  if (task && task.status !== status)
    publish({ subtasks: state.subtasks?.map(row => row === task ? { ...row, status } : row) });
}

if (ctx.get('subagents')) {
  ctx.sessionProjections.onChanged((session, key) => {
    if (key === 'subagentCatalog') syncSubtasks(session);
  });
}

function hasArmedGoal(agent: Agent) {
  const goal = ctx.get('goals')?.get(agent);
  return goal?.phase === 'active' && goal.activation === 'armed';
}

function disposeResident(session: AgentHandle) {
  const id = session.agent.session.id;
  const disposal = session.dispose().finally(() => residentDisposals.delete(id));
  residentDisposals.set(id, disposal);
  return disposal;
}

function adoptHandle(session: AgentHandle) {
  const id = session.agent.session.id;
  if (session.agent.status !== 'idle' || external.holds(id) || autonomous.has(id) || scheduled.has(id) || hasArmedGoal(session.agent) ||
    ctx.get('terminalController')?.list(session.agent.id).length ||
    backgroundJobs(ctx, [id]).some(job => job.status === 'running' || job.status === 'stopping')) {
    resident.set(id, session);
    watchDetachedTerminals(session.agent);
    return;
  }
  if (titleStreams.has(session.agent.session) || titleEdits.has(id)) {
    resident.set(id, session);
    reclaimableResidents.add(session);
    return;
  }
  return disposeResident(session);
}

function releaseIdleResident(session: Session) {
  const candidate = resident.get(session.id);
  if (!candidate || candidate.agent.session !== session || !reclaimableResidents.has(candidate) || closing ||
      state.sessionId === session.id || manualRuns.has(session.id) || titleEdits.has(session.id) || titleStreams.has(session)) return;
  reclaimableResidents.delete(candidate);
  resident.delete(session.id);
  void adoptHandle(candidate)?.catch(() => console.warn('[SessionStore] Previous session cleanup failed'));
}

ctx.on('llm/stream', (request, next) => {
  const session = request.purpose === 'session-title' && request.sessionId && ctx.sessions.get(request.sessionId);
  if (!session) return next();
  return (async function* () {
    titleStreams.add(session);
    try {
      yield* next();
    } finally {
      // Let the official provider commit the title after consuming the stream.
      setImmediate(() => {
        titleStreams.delete(session);
        releaseIdleResident(session);
      });
    }
  })();
}, { global: true });

async function scheduleAgent(id: string, create = false, initial?: ExternalSessionMetadata, byExternal = false): Promise<AgentHandle> {
  const edit = titleEdits.get(id);
  if (edit) await edit;
  if (closing || configuring || !directoryReady || removals.includes(id) || (!byExternal && external.busy(id))) throw new Error('Conversation unavailable');
  const entry = entries.find(row => row.id === id);
  if (entry?.archived) throw new Error('Conversation is archived');
  if (id === state.sessionId) {
    if (!handle || state.status !== Status.Ready || handle.agent.status !== 'idle') throw new Error('Conversation is busy');
    return handle;
  }
  if (!entry && !create) throw new SessionPersistenceNotFoundError(SessionId(id));
  if (entry?.pending) throw new Error('Conversation unavailable');
  const current = scheduled.get(id);
  if (current) return current;
  const loaded = resident.get(id);
  if (loaded) {
    if (loaded.agent.status !== 'idle') throw new Error('Conversation is busy');
    reclaimableResidents.delete(loaded);
    return loaded;
  }
  const load = async () => {
    const disposal = residentDisposals.get(id);
    if (disposal) await disposal;
    const sessionId = SessionId(id);
    const next = entry
      ? await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions, setup: setupAgent })
      : await createAgent(sessionId, initial?.externalWorkspace);
    try {
      if (entry) await preparePermission(next.agent, entry);
      else if (initial?.source) applyLegacyPermission(next.agent, permissionModeOf(initial));
      if (!await ctx.sessions.flush(next.agent.session)) throw new Error('Persistence unavailable');
      if (entry) {
        for (const event of await next.agent.session.readEvents()) authorizeMessageAttachments(next.agent, event);
      } else {
        if (initial?.title) ctx.sessionTitle.rename(next.agent.session, initial.title);
        persist({ ...(initial ?? { id, updatedAt: Date.now() }), hasMessages: false }, cursorSessionId);
      }
      resident.set(id, next);
      return next;
    } catch (error) {
      await next.dispose();
      throw error;
    }
  };
  const result = load().finally(() => scheduled.delete(id));
  scheduled.set(id, result);
  return result;
}

function observeAutonomous(session: Agent['session'], event: Extract<SessionEvent, { type: 'user/message' }>) {
  const id = session.id;
  const previous = entries.find(row => row.id === id);
  const agent = id === state.sessionId ? handle?.agent : resident.get(id)?.agent;
  if (!agent || agent.session !== session || !previous || previous.pending || closing) return;
  if (autonomous.has(id)) return;
  const input = conversationContent(event);
  const foreground = id === state.sessionId && !activeTurn &&
    (state.status === Status.Ready || state.status === Status.Starting);
  const permissionMode = permissionModeOf(previous, agent);
  const nativeWorkspace = usesNativePermissions(previous);
  const entry = { ...previous, hasMessages: true, unread: !foreground, updatedAt: event.time };
  persist(entry, cursorSessionId);
  if (foreground) {
    const subtaskReport = event.data.source.kind === 'subagent-settled';
    const messages: SessionView['messages'] = [...state.messages, { id: event.data.id, role: 'user', ...input, timestamp: event.time }];
    projection = new MessageProjection(id, agentOptions.provider,
      permissionMode === PermissionMode.ReadOnly && !nativeWorkspace ? [] : workspaceMutationTools, messages);
    const step = nativeStep.get(agent);
    activeTurn = { agent, runId: event.data.id, guidance: [], permissionMode, nativeWorkspace, autonomous: true,
      source: subtaskReport ? 'subtask' : String(event.data.source.kind) === 'schedule' ? 'schedule' : undefined,
      ...(step?.inputs.has(event.data.id) && { turn: step.turn, step: step.step, signal: step.signal }) };
    publish({ messages, status: Status.Running, runId: event.data.id, outcome: undefined, failure: undefined, sessions: sessionList() });
  } else publish({ sessions: sessionList() });
  const finished = async () => {
    await agent.whenIdle();
    presets?.settlePlanExit(agent);
    if (!await ctx.sessions.flush(session)) throw new Error('Could not flush the session');
    const events = await session.readEvents();
    const index = events.findIndex(item => item.type === 'user/message' && item.data.id === event.data.id);
    const start = events.findLastIndex((item, position) => position <= index && item.type === 'turn/start');
    const end = events.findIndex((item, position) => position > index && item.type === 'turn/end');
    const result = start >= 0 && end > start ? accountedFor(events.slice(start, end + 1), event.data.id) : {};
    if (activeTurn?.agent === agent && activeTurn.autonomous && activeTurn.runId === event.data.id) {
      activeTurn = undefined;
      projection = undefined;
      publish({ ...result, messages: readProjection(id, events), status: result.outcome ? Status.Ready : Status.Unknown,
        runId: undefined, preset: viewPreset(agent), usage: reportedUsage(events),
        contextUsage: reportedContextUsage(events, contextModel), sessions: sessionList() });
    }
  };
  autonomous.set(id, finished().catch(() => {
    if (activeTurn?.agent === agent && activeTurn.autonomous) failed();
  }).finally(() => {
    autonomous.delete(id);
    if (!closing) publish({ sessions: sessionList() });
  }));
}

async function open(entry?: Entry, removedId?: string, preserveUnread = false) {
  const id = SessionId(entry?.id ?? randomUUID());
  const running = detachedRuns.get(id);
  if (running && !removedId) {
    const previous = handle;
    const current = entries.find(row => row.id === id);
    if (!current) throw new Error('Conversation unavailable');
    persist({ ...current, unread: false });
    handle = running.handle;
    activeTurn = running.turn;
    projection = running.projection;
    detachedRuns.delete(id);
    resident.delete(id);
    reclaimableResidents.delete(handle);
    publish({ ...running.view, messages: projection.streamingSnapshot() ?? projection.snapshot(), sessions: sessionList(),
      subtasks: undefined,
      scheduleRevision: state.scheduleRevision, jobs: state.jobs, apps: state.apps, extensionErrors: state.extensionErrors });
    syncSubtasks(handle.agent.session, true);
    if (previous && previous !== handle) await adoptHandle(previous);
    return;
  }
  const permissionMode = permissionModeOf(entry);
  const status = state.status;
  const previous = handle;
  if (removedId) publish({ status: Status.Starting });
  else {
    publish({
      sessionId: id, permissionMode, preset: undefined, sessions: sessionList(), registeredTools: undefined, status: Status.Starting,
      workspacePath: undefined,
      runId: undefined, outcome: undefined, failure: undefined, question: undefined, approval: undefined, messages: [], usage: undefined,
      contextUsage: reportedContextUsage([], contextModel),
    });
    if (previous) await adoptHandle(previous);
    handle = undefined;
  }
  // Keep the original handle until both replacement and deletion commit.
  let next: AgentHandle | undefined;
  let view: SessionView;
  let recoveredTitle: { id: string; title: string } | undefined;
  try {
    const edit = titleEdits.get(id);
    if (edit) await edit;
    const disposal = residentDisposals.get(id);
    if (disposal) await disposal;
    const recovered = await recoverPending(id, entry);
    if (entry && recovered.status === Status.Unknown) {
      const { hasMessages, title, ...session } = recovered;
      persist({ ...entry, hasMessages: entry.hasMessages || hasMessages }, id, removedId);
      view = { ...session, permissionMode };
      recoveredTitle = { id, title };
    } else {
      next = resident.get(id);
      resident.delete(id);
      if (next) reclaimableResidents.delete(next);
      next ??= entry
        ? await ctx.agents.resume({ resumeSessionId: id, agentOptions, setup: setupAgent })
        : await createAgent(id);
      await preparePermission(next.agent, entry);
      view = { ...await ready(next, entry, removedId, preserveUnread), ...recovered };
    }
  } catch (error) {
    if (removedId) publish({ status });
    await next?.dispose();
    throw error;
  }
  handle = next;
  publish({
    registeredTools: undefined, runId: undefined, outcome: undefined, failure: undefined,
    question: undefined, approval: undefined, ...view, sessions: sessionList(recoveredTitle),
  });
  if (removedId) {
    try { await previous?.dispose(); }
    catch {
      console.warn('[SessionStore] Previous session cleanup failed');
      return;
    }
    await finishRemoval(removedId);
  }
}

async function recoverSubtasks(id: SessionId, events: readonly SessionEvent[]) {
  if (!ctx.get('subagents')) return;
  try {
    using parent = await ctx.sessionQuery.observeSession(id);
    const catalog = parent.projections?.values.subagentCatalog;
    if (!catalog?.length) return;
    const statuses = readSubtaskStatuses(events.slice(parent.inheritedEventCount));
    return catalog.map(child => subtaskRow(child, statuses.get(child.id) ?? SessionSubtaskStatus.Unknown));
  } catch {
    console.warn('[Subtasks] Could not read the delegated agent outcomes');
  }
}

async function recoverPending(id: SessionId, entry?: Entry, native?: readonly SessionEvent[], chromeActivity?: ChromeActivityProjection) {
  const pending = entry?.pending;
  if (!pending || !entry) return { status: Status.Ready } as const;
  const assess = async (events: readonly SessionEvent[], initialCwd?: string) => {
    // A crash can occur between the native flush and the directory replacement.
    if (entry.offset !== undefined && Number.isSafeInteger(entry.offset) && entry.offset >= 0) {
      const tail = events.slice(entry.offset);
      const queued = tail.flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : []);
      const goalEnqueued = entry.source === 'external' && entry.externalTurn?.runId === pending &&
        queued.length === 0 && matchesGoalEnqueue(events, entry.offset, pending);
      if (entry.guidance?.length || (queued.length === 1 && queued[0].id === pending) || goalEnqueued) {
        const recovered = accountedFor(tail, pending, entry.guidance);
        if (recovered.outcome) return { ...recovered, status: Status.Ready } as const;
      }
    }
    const change = events.findLast(event => event.type === 'workspace-root/change');
    const cwd = change?.data.host ? undefined : change?.data.cwd ?? initialCwd;
    return { sessionId: id, status: Status.Unknown, hasMessages: hasNativeMessages(events),
      workspacePath: workspace?.visibleDirectory(cwd) ?? null,
      title: foldSessionTitle(events)?.title ?? '',
      messages: readProjection(id, events, chromeActivity, !native), taskProgress: taskProgress(events), subtasks: await recoverSubtasks(id, events),
      usage: reportedUsage(events), contextUsage: reportedContextUsage(events, contextModel) } as const;
  };
  if (native) return assess(native);
  // Never resume a session which might still have a queued turn.
  const reader = await ctx.sessionPersistence.open(id, 'read');
  try {
    const snapshot = await reader.read();
    return await assess(snapshot.events, reader.header.cwd);
  } finally {
    await reader.close();
  }
}

async function prepareReady(active: AgentHandle, entry?: Entry, preserveUnread = false) {
  const { session } = active.agent;
  const id = session.id;
  if (!await ctx.sessions.flush(session)) throw new HarnessError('Persistence unavailable', HostStartupReason.PersistenceUnavailable);
  const events = await session.readEvents();
  for (const event of events) authorizeMessageAttachments(active.agent, event);
  const messages = readProjection(id, events);
  const permissionMode = permissionModeOf(entry, active.agent);
  const discoveredSkills = await listDiscoveredSkills?.(active.agent).catch(() => {
    console.warn('[Skills] Could not refresh the local skill catalog');
    return undefined;
  });
  const registeredTools = registeredToolsFor(active.agent);
  const catalog = sessionSubtaskCatalog(session);
  const statuses = catalog?.length ? readSubtaskStatuses(events.slice(session.inheritedEventCount)) : undefined;
  const subtasks = statuses && catalog?.map(child => subtaskRow(child, statuses.get(child.id) ?? SessionSubtaskStatus.Unknown));
  const workspacePath = workspace?.current(active.agent);
  const updatedEntry: Entry = { ...entry, id, pinned: entry?.pinned, unread: preserveUnread && entry?.unread, permissionMode,
    ...(entry?.source === 'chrome' && { externalWorkspace: workspacePath }),
    hasMessages: entry?.hasMessages || hasNativeMessages(events),
    pending: undefined, offset: undefined, guidance: undefined,
    updatedAt: entry?.updatedAt || events.at(-1)?.time || Date.now() };
  const view: SessionView = { sessionId: id, permissionMode, preset: viewPreset(active.agent), status: Status.Ready, messages,
    registeredTools, discoveredSkills, workspacePath: workspacePath ?? null, subtasks, taskProgress: taskProgress(events),
    usage: reportedUsage(events), contextUsage: reportedContextUsage(events, contextModel) };
  // A listed conversation keeps its preset locked even if its prefix is empty.
  if (updatedEntry.hasMessages && view.preset?.selectable) view.preset = { ...view.preset, selectable: false };
  return { view, entry: updatedEntry };
}

async function ready(active: AgentHandle, entry?: Entry, removedId?: string, preserveUnread = false): Promise<SessionView> {
  const prepared = await prepareReady(active, entry, preserveUnread);
  persist(prepared.entry, prepared.entry.id, removedId);
  return prepared.view;
}

async function branch(target: Entry, language: 'zh' | 'en', action: Extract<SessionAction, { type: 'fork' | 'duplicate' }>) {
  const previous = handle;
  const currentId = state.sessionId;
  const canOpen = () => !closing && !configuring && state.sessionId === currentId && handle === previous &&
    state.status === Status.Ready && !state.runId && !state.continuingSubtask &&
    previous?.agent.status !== 'running' && !external.busy(currentId);
  const openOnSuccess = action.background !== true && canOpen();
  const id = SessionId(randomUUID());
  const messageId = action.type === 'fork' ? action.messageId : undefined;
  const suffix = messageId !== undefined ? (language === 'zh' ? '（分支）' : ' (branch)')
    : language === 'zh' ? '（副本）' : ' (copy)';
  let child: AgentHandle | undefined;
  try {
    const { data, sourceTitle } = await forkData(ctx, target.id, id, messageId);
    const title = truncateTitleUtf8((liveSessionTitle(ctx, target.id) ?? sourceTitle) || (language === 'zh' ? '新对话' : 'New chat'),
      maxSessionTitleBytes - Buffer.byteLength(suffix)) + suffix;
    child = await ctx.agents.createFromData(data, { mode: 'create', agentOptions, setup: setupAgent });
    ctx.sessionTitle.rename(child.agent.session, title);
    const entry = { id, updatedAt: Date.now(), hasMessages: true };
    if (openOnSuccess && canOpen()) {
      const prepared = await prepareReady(child, entry);
      if (canOpen()) {
        persist(prepared.entry);
        handle = child;
        child = undefined;
        publish({ ...prepared.view, settledRunId: undefined, outcome: undefined, failure: undefined,
          question: undefined, approval: undefined, sessions: sessionList() });
        try { if (previous) await adoptHandle(previous); }
        catch { console.warn('[SessionStore] Previous session cleanup failed'); }
        return;
      }
    } else if (!await ctx.sessions.flush(child.agent.session)) {
      throw new Error('Persistence unavailable');
    }
    // Leave the live run and its interactive requests attached to the foreground.
    await disposeResident(child);
    child = undefined;
    persist(entry, cursorSessionId);
    publish({ sessions: sessionList({ id, title }) });
  } finally {
    await child?.dispose().catch(() => console.warn('[SessionStore] Branch session cleanup failed'));
  }
}

async function rewindLastMessage(target: Entry, action: Exclude<MessageHistoryAction, { type: 'fork' }>) {
  const active = handle;
  if (!active || state.status !== Status.Ready || active.agent.status !== 'idle' || activeTurn || configuring ||
      target.id !== state.sessionId || target.id !== active.agent.session.id || target.pending ||
      !state.messages.findLast(row => row.role === 'user' && row.id === action.messageId)?.canEdit ||
      ctx.get('goals')?.get(active.agent) || hasRunningAgentTerminal(active.agent) || state.continuingSubtask ||
      state.subtasks?.some(task => liveSubtasks?.has(SessionId(task.id))) ||
      backgroundJobs(ctx, [target.id]).some(job => job.status === 'running' || job.status === 'stopping'))
    throw new Error('Conversation history cannot be changed');

  publish({ status: Status.Starting });
  try {
    if (!await ctx.sessions.flush(active.agent.session)) throw new Error('Persistence unavailable');
    const current = () => !closing && state.sessionId === target.id && state.status === Status.Starting;
    if (!current()) throw new Error('Conversation unavailable');
    // Release the live writer and its title work before taking the rewind snapshot.
    handle = undefined;
    await active.dispose();
    const rewind = await prepareMessageRewind(ctx, active.agent.session.id, action);
    try {
      await rewind.commit(current);
      return rewind.replacement;
    } finally {
      await rewind.discard().catch(() => console.warn('[SessionStore] Could not remove temporary history files'));
    }
  } finally {
    if (!closing) {
      if (handle === active) publish({ status: Status.Ready });
      else await open(target, undefined, true).catch(error => { failed(); throw error; });
    }
  }
}

async function visibleConversation(id: string) {
  if (id === state.sessionId) {
    const messages = state.messages;
    return { title: liveSessionTitle(ctx, id) ?? await readStoredTitle(ctx, id), messages };
  }
  const conversation = await storedConversation(ctx, id);
  return { ...conversation, title: liveSessionTitle(ctx, id) ?? conversation.title };
}

ctx.on('agent/assistant-stream', ({ agent, frame }) => {
  childView.frame(agent.session, frame);
  const peer = external.of(agent.session.id);
  if (peer?.agent === agent) {
    external.stream(peer, frame);
    return;
  }
  const detached = detachedRuns.get(agent.session.id);
  if (detached?.turn.agent === agent) {
    detached.projection.frame(frame);
    return;
  }
  if (state.status !== Status.Running || agent !== handle?.agent) return;
  const current = projection;
  if (!current) return;
  const change = current.frame(frame);
  if (change === 'reset') publish({ messages: current.snapshot() });
  else if (change === 'changed' && streamUpdate === undefined) {
    // Keep consuming every native fragment, but only serialize one live view per frame.
    streamUpdate = setTimeout(() => {
      streamUpdate = undefined;
      if (projection !== current || state.status !== Status.Running || !process.connected) return;
      const messages = current.streamingSnapshot();
      if (messages) publish({ messages });
    }, 32);
  }
}, { global: true });

ctx.on('agent/request-error', (request, next) => external.retryRequest(request) ?? next(), { global: true });

ctx.on('agent/pre-step', ({ agent, turn, step, signal, messages }, next) => {
  if (external.rejectGoalStep(agent, messages)) return Promise.resolve({ kind: 'reject' });
  nativeStep.set(agent, { turn, step, signal, inputs: new Set(messages.map(message => message.id)) });
  const owner = activeTurn?.agent === agent ? activeTurn : detachedRuns.get(agent.session.id)?.turn ?? external.of(agent.session.id);
  if (owner?.agent === agent && 'autonomous' in owner && owner.autonomous) owner.turn ??= turn;
  if (owner?.agent === agent && owner.turn === turn) owner.signal = signal;
  const decision = workspace ? workspace.run(agent, next) : next();
  return owner?.agent === agent && 'scope' in owner && owner.pageContext
    ? decision.then(result => withExternalPageContext(owner, messages, result))
    : decision;
}, { global: true, prepend: true });

if (replacementProfile) {
  ctx.on('agent/pre-step', async ({ agent }, next) =>
    await external.replacementExecutionAllowed(agent) ? next() : { kind: 'reject' }, { global: true, prepend: true });
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.agent && !await external.replacementExecutionAllowed(exec.agent))
      throw new HarnessError('The conversation working directory changed.', 'WORKSPACE_PATH_CHANGED');
    return next();
  }, { global: true, prepend: true });
}

ctx.on('session/event', (session, event) => {
  if (event.type === 'session/title') {
    if (!closing && entries.some(row => row.id === session.id && hasListedMessages(row))) {
      publish({ sessions: sessionList() });
    }
    return;
  }
  childView.event(session, event);
  if (external.goalNativeEvent(session, event)) return;
  const peer = external.of(session.id);
  if (peer?.agent.session === session) {
    external.nativeEvent(peer, event);
    return;
  }
  if (event.type === 'workspace/changes') {
    const reference = { seq: event.seq, turn: event.data.turn };
    // The recorder publishes its event before making the snapshot readable.
    queueMicrotask(() => {
      if (closing || handle?.agent.session !== session || state.sessionId !== session.id) return;
      const visible = (workspace?.changes?.summary(session.id, reference.seq)?.files.length ?? 0) > 0;
      if (state.status === Status.Running && projection) {
        if (projection.recordTurnChanges(reference, visible)) publish({ messages: projection.snapshot() });
        return;
      }
      const update = turnChangesUpdate(state.messages, session.id, reference, visible);
      if (!update) return;
      const messages = state.messages.slice();
      messages[update.index] = update.row;
      publish({ messages });
    });
    return;
  }
  if (event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn') {
    const ids = automaticInputs.get(session) ?? new Set<string>();
    recordAutomaticInputs(event, ids);
    if (ids.size) automaticInputs.set(session, ids);
  }
  if (event.type === 'user/message' && automaticInputs.get(session)?.delete(event.data.id)) {
    observeAutonomous(session, event);
  }
  const detached = detachedRuns.get(session.id);
  const current = detached?.turn ?? activeTurn;
  let availabilityChanged = false;
  let listChanged = false;
  if (current?.agent.session === session) {
    authorizeMessageAttachments(current.agent, event);
    if (event.type === 'user/message' && event.data.id === current.runId) {
      const entry = entries.find(row => row.id === session.id && row.pending === current.runId);
      if (entry && !hasListedMessages(entry)) {
        admittedSessions.add(entry.id);
        listChanged = true;
      }
    }
    if (event.type === 'turn/start') current.turn ??= event.data.turn;
    if (event.type === 'step/start' && event.data.turn === current.turn) {
      current.step = event.data.step;
      availabilityChanged = true;
    } else if ((event.type === 'step/end' || event.type === 'turn/end') && event.data.turn === current.turn) {
      current.step = undefined;
      availabilityChanged = true;
    }
  }
  const recordsProgress = event.type === 'todo/write' || event.type === 'turn/start';
  const progress = event.type === 'todo/write' ? event.data.todos : undefined;
  if (detached?.turn.agent.session === session) {
    if (recordsProgress && detached.view.taskProgress !== progress)
      detached.view = { ...detached.view, taskProgress: progress };
    if (event.type === 'plan/mode' || (event.type === 'turn/start' && detached.view.preset?.selectable))
      detached.view = { ...detached.view, preset: viewPreset(detached.turn.agent) };
    if (event.type !== 'user/message' || current?.guidance.includes(event.data.id)) detached.projection.append(event);
    if (listChanged) publish({ sessions: sessionList() });
    return;
  }
  if (handle?.agent.session !== session || state.sessionId !== session.id) return;
  const progressChanged = recordsProgress && state.taskProgress !== progress;
  if (state.status !== Status.Running || !projection) {
    if (progressChanged) publish({ taskProgress: progress });
    return;
  }
  // The root user message is optimistic; steering appears only on native admission.
  const visible = event.type !== 'user/message' || current?.guidance.includes(event.data.id);
  const update: Partial<SessionView> = listChanged ? { sessions: sessionList() } : {};
  if (event.type === 'plan/mode' || (event.type === 'turn/start' && state.preset?.selectable)) {
    update.preset = viewPreset(handle.agent);
  }
  if (progressChanged) update.taskProgress = progress;
  if (event.type === 'assistant/message' || event.type === 'request/context') {
    update.contextUsage = reportedContextUsage([event], contextModel, state.contextUsage);
  }
  const contextChanged = 'contextUsage' in update && (update.contextUsage?.contextWindow !== state.contextUsage?.contextWindow ||
    update.contextUsage?.usedTokens !== state.contextUsage?.usedTokens);
  if (visible && projection.append(event)) publish({ ...update, messages: projection.snapshot() });
  else if (availabilityChanged || listChanged || contextChanged || progressChanged || update.preset) publish(update);
}, { global: true });

// The blocking user-questions request has no call ID of its own. Scope the
// exact invocation instead of guessing from the latest pending tool row.
const interactiveCall = new AsyncLocalStorage<{ callId: string; name: string; turn: typeof activeTurn | ExternalRun }>();
ctx.on('tools/execute', (exec, next) => {
  const detached = exec.agent ? detachedRuns.get(exec.agent.session.id) : undefined;
  const candidate = activeTurn?.agent === exec.agent ? activeTurn :
    detached?.turn ?? (exec.agent ? external.of(exec.agent.session.id) : undefined);
  const native = exec.agent ? nativeStep.get(exec.agent) : undefined;
  const turn = candidate && candidate.agent === exec.agent && candidate.turn === native?.turn && candidate.step === native?.step
    ? candidate : undefined;
  const call = { callId: exec.callId, name: exec.name, turn };
  if (exec.name !== computerUseTool) {
    return interactiveCall.run(call, () => {
      if (exec.agent && workspace?.names.has(exec.name) && !workspace.current(exec.agent))
        throw new HarnessError('Choose a working directory for this conversation.', 'WORKSPACE_REQUIRED');
      const execute = () => exec.definition && workspace?.names.has(exec.name) ? workspace.execute(exec, next) : next();
      const native = !!turn && !('scope' in turn) && turn.nativeWorkspace;
      const guarded = () => agentTerminals && !native ? agentTerminals.guard(exec, execute) : execute();
      const result = workspace ? workspace.run(exec.agent, guarded, native) : guarded();
      const agent = exec.agent;
      return agent && exec.name === 'terminal_open' ? result.then(outcome => {
        if (handle?.agent !== agent) watchDetachedTerminals(agent);
        return outcome;
      }) : result;
    });
  }
  if (!executeComputerUse || !turn || turn.agent !== exec.agent || turn.agent !== handle?.agent ||
      turn.agent.session.id !== state.sessionId || turn.runId !== state.runId || state.status !== Status.Running) {
    throw new HarnessError('Computer use requires an active desktop conversation.', 'COMPUTER_APPROVAL_UNAVAILABLE');
  }
  return interactiveCall.run(call, () => executeComputerUse(turn.agent, exec, next,
    (path, content, signal) => requestApproval(path, content, signal, 'computer')));
}, { global: true });

// Parallel proposals are presented individually. A decision only settles the visible request.
type Approval = NonNullable<SessionView['approval']>;
const approvals = new Map<string, { request: Approval; finish(allow: boolean): void; revoke(): void }>();

function canOfferSessionApproval() {
  const turn = interactiveCall.getStore()?.turn;
  return Boolean(turn && 'scope' in turn && turn.scope.source === 'chrome' &&
    external.of(turn.agent.session.id) === turn && turn.permissionMode === PermissionMode.Workspace);
}

function requestWorkspaceApproval(path: string, content: string, signal: AbortSignal,
  kind: 'create' | 'edit' | 'command' | 'patch', before?: string, replaceAll?: boolean, background?: boolean,
  fingerprint?: string): Promise<boolean> {
  const turn = interactiveCall.getStore()?.turn;
  if (turn && 'scope' in turn && external.of(turn.agent.session.id) === turn) {
    if (turn.retired || turn.view.status !== Status.Running || turn.signal?.aborted !== false || signal.aborted ||
        turn.permissionMode === PermissionMode.ReadOnly) return Promise.resolve(false);
    if (turn.permissionMode === PermissionMode.Full ||
        (turn.chromePermission === ChromePermissionMode.Smart && (kind === 'create' || kind === 'edit'))) return Promise.resolve(true);
    return requestApproval(path, content, signal, kind, before, undefined, {
      replaceAll: replaceAll || undefined, background: background || undefined,
      ...(turn.scope.source === 'chrome' && kind === 'command' && fingerprint && { commandFingerprint: fingerprint }),
    });
  }
  if (turn && detachedRuns.get(turn.agent.session.id)?.turn === turn) {
    return Promise.resolve(turn.permissionMode === PermissionMode.Full && turn.signal?.aborted === false && !signal.aborted);
  }
  if (!turn || turn !== activeTurn || turn.agent !== handle?.agent || turn.agent.session.id !== state.sessionId ||
      turn.runId !== state.runId || state.status !== Status.Running || turn.signal?.aborted !== false || signal.aborted ||
      turn.permissionMode === PermissionMode.ReadOnly) return Promise.resolve(false);
  if (turn.permissionMode === PermissionMode.Full) return Promise.resolve(true);
  return requestApproval(path, content, signal, kind, before, undefined, { replaceAll: replaceAll || undefined, background: background || undefined });
}

function requestApproval(path: string, content: string, signal: AbortSignal,
  kind: Approval['kind'] = 'create', before?: string, id: string = randomUUID(),
  display?: Pick<Approval, 'scope' | 'contentZh' | 'replaceAll' | 'background' | 'commandFingerprint'>, onRevoke?: () => void): Promise<boolean> {
  const call = interactiveCall.getStore();
  const callId = call?.callId;
  const turn = call?.turn;
  const current = projection;
  if (callId && turn && 'scope' in turn && external.of(turn.agent.session.id) === turn) {
    return external.approval(turn, callId, { id, path, content, kind, before, ...display }, signal, onRevoke);
  }
  if (!callId || !turn || turn !== activeTurn || !current || state.status !== Status.Running || signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const request = { id, path, content, kind, before, ...display };
    const abort = () => finish(false);
    const finish = (allow: boolean) => {
      signal.removeEventListener('abort', abort);
      approvals.delete(request.id);
      if (projection === current) publish({
        approval: approvals.values().next().value?.request,
        messages: current.waiting(callId, false),
      });
      resolve(allow && projection === current && state.status === Status.Running && !signal.aborted);
    };
    approvals.set(request.id, { request, finish, revoke: () => { onRevoke?.(); finish(false); } });
    signal.addEventListener('abort', abort, { once: true });
    publish({ approval: state.approval ?? request, messages: current.waiting(callId, true) });
  });
}

function cancelApprovals() {
  for (const item of approvals.values()) item.finish(false);
}

if (permissions) ctx.on('approval/request', async request => {
  const call = interactiveCall.getStore();
  const turn = call?.turn;
  if (!turn || 'scope' in turn || !turn.nativeWorkspace || turn.source || turn.agent !== request.agent ||
      turn !== activeTurn || handle?.agent !== request.agent || state.sessionId !== request.agent.session.id ||
      turn.runId !== state.runId || !request.callId || request.callId !== call?.callId || request.toolName !== call.name ||
      !request.signal) return 'unavailable';
  const { signal, toolName, reason, displayReason } = request;
  const allowed = await requestApproval(toolName, displayReason?.en ?? reason ?? '', signal, 'sandbox',
    undefined, undefined, { contentZh: displayReason?.zh });
  return signal.aborted ? 'cancelled' : allowed ? 'allowed-once' : 'rejected';
}, { global: true, prepend: true });

let respond: ((answers?: AnswerItem[]) => void) | undefined;
ctx.on('user-questions/request', ({ agent, questions, signal }, next) => {
  const call = interactiveCall.getStore();
  const callId = call?.callId;
  const current = projection;
  const turn = call?.turn;
  if (callId && signal && turn && 'scope' in turn && turn.agent === agent && external.of(turn.agent.session.id) === turn &&
      call.name === 'ask_user_question' && turn.view.status === Status.Running && !turn.answer &&
      !questions.some(question => question.intent) && new Set(questions.map(question => question.id)).size === questions.length) {
    signal.throwIfAborted();
    return external.question(turn, callId, {
      id: randomUUID(),
      questions: questions.map(({ id, question, header, multiSelect, options }) => ({
        id, question, header, multiSelect, options: options?.map(({ label, description }) => ({ label, description })),
      })),
    }, signal).then(answers => {
      if (!answers) throw new UserQuestionError('Question cancelled', 'ASK_ABORTED');
      return { answers: answers.map(({ id, selected, custom }) => ({ id, selected, custom })) };
    });
  }
  if (!callId || !current || !agent || agent !== handle?.agent || state.status !== Status.Running || !signal) {
    return next();
  }
  const [question] = questions;
  const intent = question?.intent;
  if (call.name === computerUseTool && questions.length === 1 && question.id === 'cua-app-access' &&
      intent?.kind === 'approval' && intent.subject?.name) {
    const { subject, display } = intent;
    return requestApproval(subject.name, display?.detail?.en ?? question.detail ?? question.question,
      signal, 'computer', undefined, undefined, { scope: 'application', contentZh: display?.detail?.zh })
      .then(allow => ({ answers: [{ id: question.id, selected: [allow ? intent.approve : intent.reject] }] }));
  }
  const planReview = call.name === 'exit_plan_mode' && questions.length === 1 &&
    intent?.kind === 'plan-review' && intent.callId === callId;
  if (respond || (!planReview && (call.name !== 'ask_user_question' || questions.some(question => question.intent))) ||
    new Set(questions.map(q => q.id)).size !== questions.length) {
    return next();
  }
  signal.throwIfAborted();
  return new Promise<AskUserQuestionAnswer>((resolve, reject) => {
    const abort = () => finish();
    const finish = (answers?: AnswerItem[]) => {
      signal.removeEventListener('abort', abort);
      respond = undefined;
      if (projection === current) publish({ question: undefined, messages: current.waiting(callId, false) });
      if (answers) resolve({ answers: answers.map(({ id, selected, custom }) => ({ id, selected, custom })) });
      else reject(new UserQuestionError('Question cancelled', 'ASK_ABORTED'));
    };
    respond = finish;
    signal.addEventListener('abort', abort, { once: true });
    const question: QuestionBatch = {
      id: randomUUID(),
      planReview: planReview || undefined,
      questions: questions.map(({ id, question, header, multiSelect, options, detail }) => ({
        id, question, header, multiSelect, detail: planReview ? detail?.slice(0, 65536) : undefined,
        options: options?.map(({ label, description }) => ({ label, description })),
      })),
    };
    publish({ question, messages: current.waiting(callId, true) });
  });
}, { global: true });

function validAnswers(batch: QuestionBatch, answers: AnswerItem[]) {
  if (!Array.isArray(answers) || answers.length !== batch.questions.length) return false;
  return batch.questions.every(question => {
    const answer = answers.find(item => item?.id === question.id);
    if (!answer || !Array.isArray(answer.selected)) return false;
    const { selected, custom } = answer;
    if (custom !== undefined && typeof custom !== 'string') return false;
    const count = selected.length + (custom?.trim() ? 1 : 0);
    if (answer.skipped === true) return count === 0;
    return count > 0 && (question.multiSelect || count === 1) && new Set(selected).size === selected.length &&
      selected.every(label => question.options?.some(option => option.label === label));
  });
}

async function run({ agent }: AgentHandle, prepared: PreparedInput, preserveListPosition: boolean) {
  const { session } = agent;
  const previous = entries.find(row => row.id === session.id);
  if (previous?.source === 'chrome') {
    const selection = agent.model.current();
    if (selection?.provider !== agentOptions.provider || selection.model !== agentOptions.model)
      agent.model.select({ provider: agentOptions.provider, model: agentOptions.model });
  }
  const offset = session.seq;
  if (prepared.references?.length) enableAttachmentReader(agent);
  const message = messageWithAttachments(prepared);
  const input = userContent(prepared.content, prepared.references);
  const runId = message.id;
  const permissionMode = permissionModeOf(previous, agent);
  const nativeWorkspace = usesNativePermissions(previous);
  const timestamp = Date.now();
  const entry = { ...previous, id: session.id, pinned: previous?.pinned, permissionMode,
    pending: undefined, offset: undefined, guidance: undefined,
    hasMessages: previous?.hasMessages ?? false, updatedAt: (preserveListPosition ? previous?.updatedAt : undefined) ?? timestamp };
  const receipt = { pending: runId, offset };
  persist({ ...entry, ...receipt });
  const messages: SessionView['messages'] = [
    ...state.messages, { id: runId, role: 'user', ...input, timestamp },
  ];
  projection = new MessageProjection(session.id, agentOptions.provider,
    permissionMode === PermissionMode.ReadOnly && !nativeWorkspace ? [] : workspaceMutationTools, messages);
  const turn: NonNullable<typeof activeTurn> = { agent, runId, permissionMode, nativeWorkspace, guidance: [] };
  activeTurn = turn;
  agent.followup(message);
  publish({
    sessions: sessionList(), status: Status.Running, runId, outcome: undefined, failure: undefined,
    messages, ...(prepared.references?.length ? { registeredTools: registeredToolsFor(agent) } : {}),
  });
  await agent.whenIdle();
  presets?.settlePlanExit(agent);
  // A failed or interrupted step can return a claimed guide to the native
  // inbox. Remove that exact identity before the agent can serve more input.
  for (const id of turn.guidance) agent.inbox.remove(id);
  if (!await ctx.sessions.flush(session)) throw new Error('Could not flush the session');
  const events = await session.readEvents();
  const later = events.slice(offset);
  const followingTurn = later.findIndex(event => event.type === 'turn/start' && turn.turn !== undefined && event.data.turn > turn.turn);
  const { outcome, failure } = accountedFor(followingTurn === -1 ? later : later.slice(0, followingTurn), runId, turn.guidance);
  const hasMessages = entry.hasMessages || hasNativeMessages(events);
  if (activeTurn !== turn) {
    const detached = detachedRuns.get(session.id);
    if (detached?.turn === turn) detachedRuns.delete(session.id);
    if (outcome) persist({ ...entry, hasMessages, unread: true }, cursorSessionId);
    else if (hasMessages !== entry.hasMessages) persist({ ...entry, ...receipt, hasMessages, guidance: turn.guidance, unread: true }, cursorSessionId);
    publish({ sessions: sessionList() });
    return;
  }
  projection = undefined;
  activeTurn = undefined;
  if (outcome) persist({ ...entry, hasMessages });
  else if (hasMessages !== entry.hasMessages) persist({ ...entry, ...receipt, hasMessages, guidance: turn.guidance });
  publish({
    messages: readProjection(session.id, events), usage: reportedUsage(events), runId: undefined, outcome, failure, question: undefined,
    preset: viewPreset(agent),
    contextUsage: reportedContextUsage(events, contextModel),
    settledRunId: outcome === 'completed' ? runId : undefined,
    registeredTools: outcome ? state.registeredTools : undefined,
    sessions: sessionList(), status: outcome ? Status.Ready : Status.Unknown,
  });
}

function beginRun(session: AgentHandle, content: PreparedInput, preserveListPosition = false) {
  const id = session.agent.session.id;
  const work = run(session, content, preserveListPosition).catch(() => {
    if (activeTurn?.agent === session.agent || handle === session) failed();
    else {
      detachedRuns.delete(id);
      publish({ sessions: sessionList() });
    }
  }).finally(() => {
    manualRuns.delete(id);
    releaseIdleResident(session.agent.session);
  });
  manualRuns.set(id, work);
  return work;
}

function detachRun() {
  if (!handle || !projection || !activeTurn || activeTurn.autonomous || state.status !== Status.Running ||
    state.question || state.approval) return false;
  detachedRuns.set(state.sessionId, { handle, view: state, turn: activeTurn, projection });
  resident.set(state.sessionId, handle);
  reclaimableResidents.add(handle);
  watchDetachedTerminals(handle.agent);
  handle = undefined;
  activeTurn = undefined;
  projection = undefined;
  return true;
}

function stop(runId: string) {
  if (state.status !== Status.Running || runId !== state.runId) return;
  publish({ status: Status.Stopping });
  handle?.agent.cancel({ kind: 'user' });
  cancelApprovals();
}

async function close() {
  if (closing) return;
  closing = true;
  titleRestore.abort();
  const externalDrain = external.close();
  childView.clear();
  usageReading?.abort();
  presetCommand?.abort();
  const activeProbes = [...mcpProbes.values()];
  for (const probe of activeProbes) probe.controller.abort();
  if (state.runId) stop(state.runId);
  await pending;
  await Promise.allSettled(branches);
  await Promise.allSettled(titleEdits.values());
  await Promise.allSettled(residentDisposals.values());
  await Promise.allSettled(activeProbes.map(probe => probe.pending));
  await Promise.allSettled(scheduled.values());
  for (const session of resident.values()) session.agent.cancel({ kind: 'user' });
  await Promise.allSettled(manualRuns.values());
  await Promise.allSettled(autonomous.values());
  await externalDrain;
  await handle?.dispose();
  await Promise.allSettled([...resident.values()].map(session => session.dispose()));
  await ctx.fiber.dispose();
  schedules?.markClosed();
  if (process.connected) process.disconnect();
  if (agentTerminals && process.platform === 'win32') {
    // ConPTY can retain native handles after the provider has closed its processes.
    process.stdout.write('', () => process.stderr.write('', () => process.exit(0)));
  }
}

function failed() {
  cancelApprovals();
  const messages = projection?.finish() ?? state.messages;
  projection = undefined;
  activeTurn = undefined;
  publish({
    messages, sessions: sessionList(),
    registeredTools: undefined, status: state.runId ? Status.Unknown : Status.Error, runId: undefined, failure: 'unknown',
    startupFailed: startupCommands ? true : undefined,
    question: undefined,
  });
}

const websiteAdmissions = new Map<string, (allowed: boolean) => void>();

function admitWebsite(clientId: string, sessionId: string, clientTurnId: string): Promise<boolean> {
  if (!process.connected || !process.send) return Promise.resolve(false);
  const id = randomUUID();
  return new Promise(resolve => {
    const finish = (allowed: boolean) => {
      clearTimeout(timer);
      websiteAdmissions.delete(id);
      resolve(allowed);
    };
    const timer = setTimeout(() => finish(false), 5_000);
    websiteAdmissions.set(id, finish);
    process.send?.({ websiteAdmission: id, clientId, sessionId, clientTurnId } satisfies WebsiteAdmissionRequest,
      undefined, undefined, error => { if (error) finish(false); });
  });
}

function replacementDefaultIdentity() {
  if (!replacementProfile || !workspaceFolder) return;
  try {
    const identity: unknown = JSON.parse(process.env.HARNESS_REPLACEMENT_WORKSPACE_IDENTITY ?? 'null');
    if (isWorkspaceIdentity(identity)) return identity;
  } catch { /* Without a valid identity the configured root cannot carry a fallback grant. */ }
}

const external: ReturnType<typeof externalConversations<Entry>> = externalConversations<Entry>({
  entries: () => entries,
  create: entry => scheduleAgent(entry.id, true, entry, true),
  acquire: id => scheduleAgent(id, false, undefined, true),
  release: async active => {
    const id = active.agent.session.id;
    if (handle === active || resident.get(id) !== active) return;
    resident.delete(id);
    await adoptHandle(active);
  },
  save: entry => { persist(entry, cursorSessionId); },
  recover: (entry, events, chromeActivity) => recoverPending(SessionId(entry.id), entry, events, chromeActivity),
  scopeAvailable: () => directoryReady && !closing && !configuring,
  sessionAvailable: id => !detachedRuns.has(id) && !autonomous.has(id) && !scheduled.has(id) &&
    (id !== state.sessionId || (state.status === Status.Ready && !!handle && !activeTurn)),
  model: externalDefaultModel,
  modelRoutes,
  replacementProfile,
  replacementDefaultIdentity: replacementDefaultIdentity(),
  cwd: workspaceFolder,
  currentWorkspace: agent => workspace?.current(agent),
  visibleDirectory: cwd => workspace?.visibleDirectory(cwd),
  selectWorkspace: workspace && (async (agent, target, signal) => {
    const id = agent.session.id;
    if (state.sessionId === id || hasRunningAgentTerminal(agent) ||
        backgroundJobs(ctx, [id]).some(job => job.status === 'running' || job.status === 'stopping'))
      throw new HarnessError('Close the active desktop view or finish pending work before changing directories.', 'WORKSPACE_IN_USE');
    const selected = await workspace.change(agent, target, signal);
    syncWorkspaceCapability(agent);
    return selected;
  }),
  read: async id => {
    const source = await ctx.sessionData.open(SessionId(id), { mode: 'read' });
    return readProjection(id, await source.readEvents(undefined, source.persistedEventCount), undefined, false);
  },
  goals: ctx.get('goals'),
  live: id => id === state.sessionId ? handle : resident.get(id),
  readSession: async id => {
    const source = await ctx.sessionData.open(SessionId(id), { mode: 'read' });
    return { cwd: source.header.cwd, events: await source.readEvents(undefined, source.persistedEventCount) };
  },
  fileMessage: async (id, messageId) => {
    if (!workspace) return;
    const source = await ctx.sessionData.open(SessionId(id), { mode: 'read' });
    const events = await source.readEvents(undefined, source.persistedEventCount);
    const projection = new MessageProjection(id, '', workspaceMutationTools);
    const file = projection.fileMessage(events, messageId, source.header.cwd);
    return file && workspace.visibleDirectory(file.cwd) ? file : undefined;
  },
  preview: async (id, messageId, index) => {
    const source = await ctx.sessionData.open(SessionId(id), { mode: 'read' });
    const events = await source.readEvents(undefined, source.persistedEventCount);
    return previewExternalAttachment(ctx.attachments, events, messageId, index);
  },
  project: (id, events, chromeActivity) => readProjection(id, events, chromeActivity, false),
  projection: (id, mode, messages, chromeActivity) => new MessageProjection(id, agentOptions.provider,
    mode === PermissionMode.ReadOnly ? [] : workspaceMutationTools, messages, undefined, chromeActivity, false),
  attachmentInput: async (text, uploads) => [...(await admit(ctx.attachments, text,
    uploads.map(({ name, mediaType, data }) => ({ name, mediaType, data })))).content],
  admitWebsite,
  userContent,
  permission: applyLegacyPermission,
  flush: agent => ctx.sessions.flush(agent.session),
  outcome: accountedFor,
  title: text => truncateTitleUtf8(text.trim().replace(/\s+/g, ' '), maxSessionTitleBytes),
  liveTitle: id => liveSessionTitle(ctx, id),
  async setTitle(id, title) {
    const nativeId = SessionId(id);
    const session = ctx.sessions.get(nativeId);
    if (!session) return renameStoredSession(ctx, nativeId, title);
    ctx.sessionTitle.rename(session, title);
    if (!await ctx.sessions.flush(session)) throw new Error('Could not save the conversation title');
  },
  updateList: () => {
    publish({ sessions: sessionList() });
    if (process.connected) process.send?.({ externalCatalogChanged: true }, () => {});
  },
  event: event => {
    if (process.connected) process.send?.(event, () => {});
    const foreground = handle;
    if (!('executionSettled' in event) || !event.executionSettled || !foreground ||
        foreground.agent.session.id !== event.sessionId || state.sessionId !== event.sessionId ||
        state.status !== Status.Ready || state.runId) return;
    const { agent } = foreground;
    const session = agent.session;
    const displayed = state.messages;
    // External projections omit local file attachments. Refresh the desktop
    // from its native session and require the same foreground and receipt.
    void session.readEvents().then(events => {
      const entry = entries.find(row => row.id === event.sessionId);
      if (closing || handle !== foreground || agent.session !== session || state.sessionId !== event.sessionId ||
          state.status !== Status.Ready || state.runId || state.messages !== displayed ||
          entry?.externalTurn?.runId !== event.runId) return;
      const permissionMode = permissionModeOf(entry);
      publish({ messages: readProjection(event.sessionId, events), ...(permissionMode !== state.permissionMode && {
        permissionMode, registeredTools: registeredToolsFor(agent),
      }) });
    }).catch(() => console.warn('[SessionStore] Could not refresh the external conversation in the desktop'));
  },
  validAnswers,
});

reportStartup({ startupPhase: HostStartupPhase.Session });
let startupStep: HostStartupStep = HostStartupStep.ReadSessionDirectory;
let startupFailure: HostStartupFailure | undefined;
try {
  const active = await readDirectory();
  if (!replacementProfile) for (const id of removals) await finishRemoval(id);
  directoryReady = true;
  if (externalProfile) publish({ status: Status.Ready, sessions: sessionList(), registeredTools: ctx.tools.getAll().map(tool => tool.name) });
  else {
    const target = active?.archived ? entries.find(row => !row.archived && hasListedMessages(row)) : active;
    startupStep = target ? HostStartupStep.RestoreSession : HostStartupStep.CreateSession;
    await open(target);
  }
  if (desktop && !externalProfile) {
    startupStep = HostStartupStep.InitializeSchedules;
    reportStartup({ startupPhase: HostStartupPhase.Schedules });
    await ctx.plugin({
      name: 'desktop-schedule-service',
      inject: ['sessionPersistence'],
      async apply(scope) {
        schedules = await mountSchedules(scope, {
          resolve: async id => (await scheduleAgent(id)).agent,
          create: async (id, folder, preset) => {
            if (folder && (!workspaceFolder || relative(workspaceFolder, folder))) throw new Error('Invalid scheduled workspace');
            const { agent } = await scheduleAgent(id, true);
            if (preset && isPresetId(preset)) await presets?.select(agent, preset);
          },
          canRead: id => entries.some(row => row.id === id),
          changed: () => publish({ scheduleRevision: (state.scheduleRevision ?? 0) + 1 }),
        });
      },
    });
    publish({ scheduleRevision: 0, registeredTools: handle && registeredToolsFor(handle.agent) });
  }
  if (desktop) {
    ctx.get('jobs')?.events.subscribe({ owners: 'all' }, event => {
      if (event.type === 'output' || event.type === 'progress') return;
      const { id, owner } = event.job;
      if (!owner || !entries.some(row => row.id === owner)) return;
      const jobs = (state.jobs ?? []).filter(job => job.id !== id || job.sessionId !== owner);
      if (event.type !== 'removed') jobs.push(projectJob(owner, event.job));
      publish({ jobs });
    });
    if (ctx.get('jobs')) publish({ jobs: backgroundJobs(ctx, entries.map(row => row.id)) });
  }
} catch (error) {
  startupFailure = { step: startupStep, reason: startupFailureReason(startupStep, error) };
  failed();
}
const mcpProbes = new Map<string, { controller: AbortController; pending: Promise<void> }>();
onMcpDisconnect(() => publish({
  apps: [...apps], extensionErrors: [...extensionErrors],
  registeredTools: handle ? registeredToolsFor(handle.agent) : externalProfile ? ctx.tools.getAll().map(tool => tool.name) : undefined,
}));
process.on('disconnect', () => void close());
const commands = startupCommands;
startupCommands = undefined;
reportStartup({ startupPhase: HostStartupPhase.Complete, initialStatus: state.status, failure: startupFailure });
publish({});
for (const command of commands) dispatch(command);
if (!startupFailure && state.sessions?.some(row => row.title === undefined)) void restoreListTitles(titleRestore.signal);

function dispatch(command: HostCommand) {
  if (closing) return;
  const reply = (ok: boolean, payload: Pick<Reply, 'preview' | 'attachmentFile' | 'matches' | 'document' | 'appResult' | 'mcpProbe' | 'mcpProbeResource' | 'diagnostics' | 'usageSummary' | 'attachmentRejected' | 'steerUnavailable' | 'schedule' | 'jobOutput' | 'commandFeedback' | 'pluginCatalog' | 'pluginFolder' | 'externalConversation'> = {}) => {
    if (command.requestId !== undefined && process.connected)
      process.send?.({ requestId: command.requestId, accepted: ok, state, ...payload } satisfies Reply);
  };
  if (replacementProfile && !replacementCommands.has(command.type)) return reply(false);
  let accepted = true;
  switch (command.type) {
    case 'deviceAnswer': answerDevice(command); return;
    case 'websiteAdmission': websiteAdmissions.get(command.id)?.(command.allowed === true); return;
    case 'externalConversation': {
      const action = command.action;
      void external.command(command).then(result => {
        reply(result.ok, { externalConversation: result });
        if (result.runId) external.acknowledge(result.runId);
        if (action.kind === 'goal-set' || action.kind === 'goal-clear') external.acknowledgeGoal(action.sessionId, action.mutationId);
      }, () => reply(false, { externalConversation: { ok: false, code: 'unavailable' } }));
      return;
    }
    case 'revokeDeviceApproval': {
      const peer = external.of(command.sessionId);
      if (peer?.runId === command.runId) {
        const approval = peer.approvals.get(command.id);
        if (approval?.request.kind === 'browser') approval.revoke();
        return;
      }
      const item = approvals.get(command.id);
      if (item?.request.kind === 'browser' && state.sessionId === command.sessionId && state.runId === command.runId) item.revoke();
      return;
    }
    case 'probeMcp':
    case 'readMcpProbeResource': {
      const reading = command.type === 'readMcpProbeResource';
      const current = () => !closing && command.sessionId === state.sessionId && state.status === Status.Ready;
      const key = JSON.stringify(reading ? [command.appId, command.uri] : [command.appId]);
      if (!current() || mcpProbes.has(key)) return reply(false);
      const controller = new AbortController();
      const operation = reading
        ? readMcpProbeResource(command.appId, command.sessionId, command.uri, command.grant, controller.signal)
          .then(mcpProbeResource => ({ mcpProbeResource }))
        : probeMcp(command.appId, command.sessionId, controller.signal).then(mcpProbe => ({ mcpProbe }));
      const pending = operation.then(result => current() ? reply(true, result) : reply(false), () => reply(false))
        .finally(() => mcpProbes.delete(key));
      mcpProbes.set(key, { controller, pending });
      return;
    }
    case 'appView':
    case 'appCall':
    case 'appResource': {
      const service = appServices.get(command.appId);
      const active = handle;
      const readOnly = state.status === Status.Unknown;
      const current = () => !closing && !configuring && command.sessionId === state.sessionId &&
        handle === active && appServices.get(command.appId) === service;
      if (!service || !active || !current() || active.agent.session.id !== command.sessionId) return reply(false);
      const canReadView = () => state.status === Status.Ready || state.status === Status.Running ||
        (state.status === Status.Unknown && readOnly && command.seq !== undefined);
      if (command.type === 'appView' ? !canReadView() : state.status !== Status.Ready) return reply(false);
      let owner = appOwners.get(active);
      if (!owner) {
        owner = randomUUID();
        appOwners.set(active, owner);
      }
      const launch = { owner, tool: command.tool, seq: command.seq, fileExtension: command.fileExtension };
      const result = command.type === 'appView'
        ? service.load(launch, command.seq === undefined ? undefined : active.agent.session.readEvents(), readOnly, command.resultId)
        : command.type === 'appCall'
          ? service.call(launch, command.lease, command.name, command.args)
          : service.resource(launch, command.lease, command.request, command.resourceGrant);
      void result.then(appResult => {
        const visible = command.type !== 'appView' || (canReadView() && readOnly === (state.status === Status.Unknown));
        return current() && visible ? reply(true, { appResult }) : reply(false);
      }).catch(() => reply(false));
      return;
    }
    case 'read': break;
    case 'pluginCatalog': {
      const { action } = command;
      if (action.type === 'folder') return reply(true, { pluginFolder: extensionFolder(ctx, action.entryId) });
      if (action.type === 'setEnabled') {
        if (!configuring) return reply(false);
        void setCatalogEntryEnabled(ctx, action.entryId, action.enabled).then(ok => reply(ok), () => reply(false));
        return;
      }
      void readExtensionCatalog(ctx).then(pluginCatalog => reply(true, { pluginCatalog }), () => reply(false));
      return;
    }
    case 'subtaskView': {
      const accepted = childView.watch(command);
      if (command.requestId !== undefined && process.connected) process.send?.({ requestId: command.requestId, accepted });
      return;
    }
    case 'subtaskControl': {
      void childView.control(command).then(ok => reply(ok), () => reply(false));
      return;
    }
    case 'configurationBarrier': {
      if (command.locked && (state.runId || state.status === Status.Starting || scheduled.size || manualRuns.size || external.hasWork() ||
        autonomous.size || titleEdits.size || handle?.agent.status === 'running' || hasRunningAgentTerminals() || state.continuingSubtask ||
        [handle, ...resident.values()].some(item => item && hasArmedGoal(item.agent)) ||
        state.jobs?.some(job => job.status === 'running' || job.status === 'stopping'))) return reply(false);
      configuring = command.locked;
      break;
    }
    case 'schedule': {
      if (!schedules || command.sessionId !== state.sessionId || !directoryReady) return reply(false);
      const draftSession = command.action.type === 'save' && command.action.draft.sessionId;
      if (draftSession && !entries.some(entry => entry.id === draftSession)) return reply(false);
      void schedules.dispatch(command.action, command.sessionId).then(schedule => reply(true, { schedule }), () => reply(false));
      return;
    }
    case 'scheduleResult': {
      const current = () => !closing && command.sessionId === state.sessionId && directoryReady;
      const respond = (accepted: boolean, scheduleResult?: string) => {
        if (command.requestId !== undefined && process.connected)
          process.send?.({ requestId: command.requestId, accepted, scheduleResult } satisfies ScheduleResultReply);
      };
      if (!schedules || !current()) return respond(false);
      void schedules.result(command.taskId, command.resultId).then(scheduleResult => {
        if (current()) respond(true, scheduleResult);
        else respond(false);
      }, () => respond(false));
      return;
    }
    case 'job': {
      if (command.sessionId !== state.sessionId || !entries.some(row => row.id === command.action.sessionId) ||
        (command.action.type === 'read' && (!Number.isSafeInteger(command.action.offset) || command.action.offset < 0))) return reply(false);
      try { return reply(true, { jobOutput: jobAction(ctx, command.action) }); }
      catch { return reply(false); }
    }
    case 'agentTerminal': {
      const agent = handle?.agent;
      const current = () => !closing && handle?.agent === agent && command.sessionId === state.sessionId &&
        agent?.session.id === command.sessionId;
      const respond = (accepted: boolean, agentTerminal?: AgentTerminalResult) => {
        if (command.requestId !== undefined && process.connected)
          process.send?.({ requestId: command.requestId, accepted, agentTerminal } satisfies AgentTerminalReply);
      };
      if (!agent || !agentTerminals || !current() || !workspace?.current(agent) || !isAgentTerminalAction(command.action)) return respond(false);
      void agentTerminals.dispatch(agent, command.action).then(agentTerminal => respond(current(), agentTerminal),
        () => respond(false));
      return;
    }
    case 'selectPreset':
    case 'presetCommand': {
      if (state.continuingSubtask) return reply(false);
      const agent = handle?.agent;
      if (agent && presets && command.type === 'presetCommand' && command.sessionId === state.sessionId &&
          state.status === Status.Running && activeTurn?.agent === agent &&
          ((command.line === '/goal pause' && activeTurn.autonomous) || command.line === '/plan off')) {
        if (presetCommand) return reply(false);
        const controller = new AbortController();
        presetCommand = controller;
        void presets.runCommand(agent, command.line, controller.signal).then(commandFeedback => {
          if (handle?.agent === agent) publish({ preset: viewPreset(agent) });
          reply(true, { commandFeedback });
        }, () => reply(false)).finally(() => { if (presetCommand === controller) presetCommand = undefined; });
        return;
      }
      if (!agent || !presets || command.sessionId !== state.sessionId || state.status !== Status.Ready ||
        agent.status !== 'idle' || activeTurn) return reply(false);
      if (command.type === 'selectPreset') {
        if (!state.preset?.selectable || !isPresetId(command.preset) ||
            (requiresDeveloperTools(command.preset) && !state.preset.developerTools)) return reply(false);
      } else {
        if (!isPresetCommand(command.line)) return reply(false);
        const requested = permissionCommand(command.line);
        if (requested) {
          const entry = entries.find(row => row.id === command.sessionId && !row.pending);
          if (!permissions || !entry || entry.source || external.busy(entry.id)) return reply(false);
          if (requested.mode !== undefined) {
            const mode = requested.mode;
            void setNativePermission(agent, entry, mode).then(saved => reply(saved, {
              ...(saved && { commandFeedback: { kind: 'success', text: 'preset ' + mode } }),
            }), () => reply(false));
            return;
          }
        }
      }
      publish({ status: Status.Starting });
      const controller = new AbortController();
      presetCommand = controller;
      const perform = async () => {
        const commandFeedback = command.type === 'selectPreset'
          ? (await presets.select(agent, command.preset), undefined)
          : await presets.runCommand(agent, command.line, controller.signal);
        const events = await agent.session.readEvents();
        publish({ ...(!activeTurn && { status: Status.Ready }), preset: viewPreset(agent),
          registeredTools: registeredToolsFor(agent), contextUsage: reportedContextUsage(events, contextModel) });
        reply(true, { commandFeedback });
      };
      pending = perform().catch(() => {
        publish({ ...(!activeTurn && { status: Status.Ready }), preset: viewPreset(agent) });
        reply(false);
      }).finally(() => { if (presetCommand === controller) presetCommand = undefined; });
      return;
    }
    case 'usage': {
      if (command.sessionId !== state.sessionId || !directoryReady || !isUsageDays(command.days)) return reply(false);
      usageReading?.abort();
      const controller = new AbortController();
      usageReading = controller;
      void readUsage(ctx, sessionList(), command.days, controller.signal).then(usageSummary =>
        reply(!closing && command.sessionId === state.sessionId && usageReading === controller, { usageSummary }),
      () => reply(false)).finally(() => { if (usageReading === controller) usageReading = undefined; });
      return;
    }
    case 'diagnostics': {
      const target = entries.find(row => row.id === command.targetId && hasListedMessages(row));
      const current = () => !closing && directoryReady && command.sessionId === state.sessionId && state.status !== Status.Starting;
      if (!target || !current()) return reply(false);
      void readSessionDiagnostics(ctx, target.id, command.includeLog).then(summary => {
        const entry = entries.find(row => row.id === target.id && hasListedMessages(row));
        if (!entry || !current()) return reply(false);
        const active = entry.id === state.sessionId;
        const agent = active && handle?.agent.session.id === entry.id ? handle.agent : resident.get(entry.id)?.agent;
        reply(true, { diagnostics: { ...summary, permissionMode: permissionModeOf(entry, agent),
          status: active ? state.status : entry.pending ? Status.Unknown : undefined,
          awaiting: active ? (state.question ? 'answer' : state.approval ? 'approval' : undefined) : undefined } });
      }).catch(() => reply(false));
      return;
    }
    case 'search': {
      if (command.sessionId !== state.sessionId || !directoryReady) return reply(false);
      const id = ++searchId;
      const current = () => !closing && id === searchId && command.sessionId === state.sessionId;
      void searchSessions(entries.filter(hasListedMessages), command.query, visibleConversation, current).then(matches => {
        if (!current()) return reply(true, { matches: [] });
        const visible = new Set(sessionList().map(row => row.id));
        reply(true, { matches: matches.filter(match => visible.has(match.id)) });
      }).catch(() => reply(false));
      return;
    }
    case 'export': {
      const target = entries.find(row => row.id === command.targetId && hasListedMessages(row));
      const current = () => !closing && command.sessionId === state.sessionId && !state.runId &&
        state.status !== Status.Starting && !!target && entries.includes(target);
      if (!target || !current()) return reply(false);
      void visibleConversation(target.id).then(async ({ title, messages }) => {
        if (!current()) return reply(false);
        const attachments = command.format === SessionExportFormat.Html ? sessionExportAttachments(ctx, target.id, current) : undefined;
        const document = await exportConversation(title, messages, command.language, command.format, { attachments });
        if (!current()) return reply(false);
        reply(true, { document });
      }).catch(() => reply(false));
      return;
    }
    case 'webpageEmbedReference': {
      if (!handle || closing || command.sessionId !== state.sessionId || state.status === Status.Starting) return reply(false);
      const message = state.messages.find(row => row.id === command.messageId && row.role === 'assistant');
      return reply(!!message && scanEmbedShortcodes(message.text).some(segment =>
        segment.type === 'embed' && segment.start === command.offset && externalWebpage(segment.attributes)?.url === command.url));
    }
    case 'recordingReference': {
      if (!handle || command.sessionId !== state.sessionId || state.status === Status.Starting) return reply(false);
      const session = handle.agent.session;
      void session.readEvents().then(events => reply(!closing && session === handle?.agent.session &&
        command.sessionId === state.sessionId && state.status !== Status.Starting && events.some(event =>
          event.type === 'user/message' && event.data.id === command.messageId && event.data.source.kind === 'user' &&
          event.data.content.some(block => block.type === 'text' && mentionsBrowserRecording(block.text, command.reference)))))
        .catch(() => reply(false));
      return;
    }
    case 'preview': {
      if (!handle || command.sessionId !== state.sessionId) return reply(false);
      const session = handle.agent.session;
      void session.readEvents().then(async events => {
        const result = await previewMessageAttachment(ctx.attachments, events, command.messageId, command.index);
        reply(!!result && handle?.agent.session === session, result);
      }).catch(() => reply(false));
      return;
    }
    case 'reviewTurn': {
      const agent = handle?.agent;
      const changes = workspace?.changes;
      const directory = agent && workspace?.current(agent);
      const respond = (turnChanges?: TurnChangesResult, turnChangesError?: true) => {
        if (command.requestId !== undefined && process.connected)
          process.send?.({ requestId: command.requestId, accepted: true, turnChanges, turnChangesError } satisfies TurnChangesReply);
      };
      if (!agent || !changes || !directory || agent.session.id !== command.sessionId) return respond();
      const current = () => !closing && handle?.agent === agent && state.sessionId === command.sessionId &&
        workspace?.current(agent) === directory && hasReviewableTurn(command.seq);
      if (!current()) return respond();
      void reviewTurn(changes, directory, agent.session.id, command.seq, command.index)
        .then(result => respond(current() ? result : undefined), () => respond(undefined, current() ? true : undefined));
      return;
    }
    case 'permissionMode': {
      const agent = handle?.agent;
      const entry = entries.find(row => row.id === command.sessionId && !row.pending);
      if (!entry || !agent || external.busy(command.sessionId) || command.sessionId !== state.sessionId || agent.session.id !== state.sessionId ||
          state.status !== Status.Ready || agent.status !== 'idle' || activeTurn || !isPermissionMode(command.mode)) {
        return reply(false);
      }
      const previous = permissionModeOf(entry, agent);
      if (permissions && !entry.source) {
        void setNativePermission(agent, entry, command.mode).then(saved => reply(saved), () => reply(false));
        return;
      }
      if (previous === command.mode) return reply(true);
      try {
        applyLegacyPermission(agent, command.mode);
        persist({ ...entry, permissionMode: command.mode, chromePermission: undefined });
      } catch {
        applyLegacyPermission(agent, previous);
        return reply(false);
      }
      publish({ permissionMode: command.mode, registeredTools: registeredToolsFor(agent) });
      return reply(true);
    }
    case 'defaultPermission': {
      if (!permissions || !isPermissionMode(command.mode)) return reply(false);
      void permissions.setDefault(command.mode).then(saved => reply(saved), () => reply(false));
      return;
    }
    case 'send': {
      if (configuring || external.busy(command.sessionId) || command.sessionId !== state.sessionId || state.status !== Status.Ready || state.continuingSubtask ||
          !handle || handle.agent.status !== 'idle' ||
          entries.some(entry => entry.id === command.sessionId && entry.archived) ||
          (command.expectedWorkspace !== undefined && command.expectedWorkspace !== workspaceFolder) ||
          (command.afterRunId !== undefined && command.afterRunId !== state.settledRunId)) {
        accepted = false;
        break;
      }
      const active = handle;
      if (command.uploads?.length) {
        publish({ status: Status.Starting });
        pending = admit(ctx.attachments, command.text, command.uploads).then(content => {
          if (closing || configuring || handle !== active || command.sessionId !== state.sessionId) return reply(false);
          const turn = beginRun(active, content);
          reply(!!state.runId);
          return turn;
        }, () => {
          publish({ status: Status.Ready });
          reply(false, { attachmentRejected: true });
        });
        return;
      }
      pending = beginRun(active, { content: [{ type: 'text', text: command.text }] });
      accepted = !!state.runId;
      break;
    }
    case 'steer': {
      const turn = activeTurn;
      const current = () => !closing && turn && turn === activeTurn && turn.agent === handle?.agent &&
        command.sessionId === state.sessionId && command.runId === state.runId && turn.runId === command.runId &&
        state.steerAvailable && turn.step !== undefined && turn.signal?.aborted === false && turn.agent.status === 'running';
      if (!turn || !current()) return reply(false, { steerUnavailable: true });
      const deliver = (prepared: PreparedInput) => {
        // Never call steer after an attachment await unless the original
        // turn still owns an open model step. An idle native steer starts a turn.
        if (!current()) return reply(false, { steerUnavailable: true });
        const entry = entries.find(row => row.id === command.sessionId && row.pending === command.runId);
        if (!entry) return reply(false, { steerUnavailable: true });
        if (prepared.references?.length) enableAttachmentReader(turn.agent);
        const message = messageWithAttachments(prepared);
        const guidance = [...turn.guidance, message.id];
        try {
          persist({ ...entry, guidance });
        } catch {
          return reply(false, { steerUnavailable: true });
        }
        turn.guidance = guidance;
        try {
          turn.agent.steer(message);
          if (prepared.references?.length) publish({ registeredTools: registeredToolsFor(turn.agent) });
          reply(true);
        } catch {
          // A native error may follow a durable enqueue. Do not retry it.
          reply(false);
        }
      };
      if (!command.uploads?.length) return deliver({ content: [{ type: 'text', text: command.text }] });
      void admit(ctx.attachments, command.text, command.uploads).then(deliver, () => reply(false, { attachmentRejected: true }));
      return;
    }
    case 'approve': {
      const item = approvals.get(command.id);
      if (!item || state.approval?.id !== command.id || command.runId !== state.runId ||
          state.status !== Status.Running || typeof command.allow !== 'boolean') accepted = false;
      else item.finish(command.allow);
      break;
    }
    case 'answer': {
      const { question } = state;
      if (!respond || !question || state.status !== Status.Running || state.runId !== command.runId ||
            question.id !== command.questionId ||
            (command.answers !== null && !validAnswers(question, command.answers))) accepted = false;
        else respond(command.answers ?? undefined);
      break;
    }
    case 'stop': stop(command.runId); break;
    case 'manage': {
      const { action, targetId, sessionId } = command;
      const target = entries.find(row => row.id === targetId && hasListedMessages(row));
      if (!directoryReady || !target || target.source === 'external' || sessionId !== state.sessionId ||
          state.status === Status.Starting) return reply(false);
      if (action.type === 'duplicate' || action.type === 'fork') {
        if (action.type === 'fork' && sessionId !== targetId) return reply(false);
        const work = branch(target, command.language, action).then(() => reply(true), () => reply(false))
          .finally(() => branches.delete(work));
        branches.add(work);
        return;
      }
      const leavesCurrent = targetId === sessionId && (action.type === 'delete' || (action.type === 'archive' && action.archived));
      if (external.busy(target.id) || state.runId ||
        (leavesCurrent && (state.continuingSubtask || handle?.agent.status === 'running')) || detachedRuns.has(target.id) ||
        autonomous.has(target.id) || scheduled.has(target.id) || titleEdits.has(target.id)) {
        accepted = false;
        break;
      }
      if (action.type === 'edit' || action.type === 'delete-message') {
        pending = rewindLastMessage(target, action).then(content => {
          if (action.type === 'delete-message') return reply(true);
          if (!content || !handle || closing || state.sessionId !== sessionId || state.status !== Status.Ready) return reply(false);
          const work = beginRun(handle, content, true);
          reply(!!state.runId);
          return work;
        }, () => reply(false));
        return;
      }
      if (action.type === 'rename') {
        if (target.pending) return reply(false);
        const id = SessionId(target.id);
        let session: Session | undefined;
        const rename = async () => {
          const disposal = residentDisposals.get(id);
          if (disposal) await disposal;
          session = ctx.sessions.get(id);
          if (!session) return renameStoredSession(ctx, id, action.title);
          ctx.sessionTitle.rename(session, action.title);
          if (!await ctx.sessions.flush(session)) throw new Error('Could not save the conversation title');
        };
        titleEdits.set(id, rename().then(() => reply(true), () => reply(false)).finally(() => {
          titleEdits.delete(id);
          if (session) releaseIdleResident(session);
        }));
        return;
      }
      const change = async () => {
        if (action.type === 'delete') {
          if (backgroundJobs(ctx, [targetId]).some(job => job.status === 'running' || job.status === 'stopping'))
            throw new Error('Conversation has background jobs');
          if (targetId === sessionId) return open(entries.find(row => row.id !== targetId && !row.archived && hasListedMessages(row)), targetId);
          const checkTarget = () => {
            if (sessionId !== state.sessionId || state.status === Status.Starting || !entries.includes(target) ||
                titleEdits.has(targetId) || scheduled.has(targetId) || autonomous.has(targetId) || detachedRuns.has(targetId))
              throw new Error('Conversation unavailable');
          };
          const disposal = residentDisposals.get(targetId);
          if (disposal) {
            await disposal;
            checkTarget();
          }
          const cached = resident.get(targetId);
          if (cached) {
            reclaimableResidents.delete(cached);
            resident.delete(targetId);
            await disposeResident(cached);
            checkTarget();
          }
          writeDirectory(entries.filter(row => row.id !== targetId), sessionId, [...removals, targetId]);
          admittedSessions.delete(targetId);
          publish({ sessions: sessionList() });
          await finishRemoval(targetId);
          return;
        }
        if (action.type === 'archive' && action.archived) {
          const owner = targetId === sessionId ? handle : resident.get(targetId);
          if ((owner && hasRunningAgentTerminal(owner.agent)) ||
              backgroundJobs(ctx, [targetId]).some(job => job.status === 'running' || job.status === 'stopping'))
            throw new Error('Conversation has running work');
        }
        const patch = action.type === 'archive' ? { archived: action.archived }
          : action.type === 'unread' ? { unread: action.unread } : { pinned: action.pinned };
        persist({ ...target, ...patch }, state.sessionId);
        publish({ sessions: sessionList() });
        if (action.type === 'archive' && action.archived && targetId === sessionId) {
          await open(entries.find(row => row.id !== targetId && !row.archived && hasListedMessages(row)));
        }
      };
      pending = change();
      pending = pending.then(() => reply(true), () => {
        if (state.status === Status.Starting) failed();
        reply(false);
      });
      return;
    }
    case 'new':
    case 'select': {
      const target = command.type === 'select' ? entries.find(row => row.id === command.targetId) : undefined;
      accepted = directoryReady && command.sessionId === state.sessionId &&
        !state.continuingSubtask &&
        (handle?.agent.status !== 'running' || !!state.runId) &&
        state.status !== Status.Starting && (command.type === 'new' || (!!target && !target.archived && target.source !== 'external' && !external.busy(target.id) &&
          !autonomous.has(target.id) && !scheduled.has(target.id)));
      if (accepted && state.runId) accepted = (target?.id !== state.sessionId) && detachRun();
      if (accepted) {
        const opening = open(target);
        if (command.type === 'new' && command.waitForReady) {
          pending = opening.then(() => reply(state.status === Status.Ready && state.sessionId !== command.sessionId), () => {
            failed();
            reply(false);
          });
          return;
        }
        pending = opening.catch(failed);
      }
      break;
    }
    case 'close': void close(); break;
  }
  reply(accepted);
}
