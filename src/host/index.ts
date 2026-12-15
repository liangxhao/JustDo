import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import { type Agent, type AgentHandle, foldConsumedWork } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type ContentBlock, HarnessError, type MessageId } from '@deepseek-ai/dsh-llm';
import { type SessionEvent, SessionId } from '@deepseek-ai/dsh-session';
import { type AskUserQuestionAnswer, UserQuestionError } from '@deepseek-ai/dsh-user-questions';

import { browserToolName } from '../../plugins/extensions/browser-control/browserToolContract.js';

import { type AnswerItem, type Command, type MessageHistoryAction, PermissionMode, isPermissionMode, type QuestionBatch, type Reply, type SessionView, Status } from '../shared/protocol.js';
import { modelFailure } from './providers/model.js';
import { replaceFileSync } from '../node/storage/replacement.js';
import { MessageProjection, project } from './session/projection.js';
import { readUsage, reportedContextUsage, reportedUsage } from './session/usage.js';
import { isUsageDays } from '../shared/app/application-settings.js';
import { createRuntime } from './runtime.js';
import { computerUseTool } from './execution/computer-use.js';
import { configureProxy } from './providers/proxy.js';
import { answerDevice, operate } from './execution/device.js';
import { answerOAuth } from './plugins/mcp-access.js';
import { admit, browserScreenshot, preview, previewImage, userContent } from './session/attachments.js';
import { accountedGuidance } from './session/guidance.js';
import { readSessionDiagnostics } from './session/session-diagnostics.js';
import { removeSessionFiles } from './session/session-files.js';
import { forkData, searchSessions, storedMessages } from './session/session-history.js';
import { exportConversation } from './session/session-export.js';

// Proxy IPC must listen during startup, which also drains Node's queued Host
// commands. Deliver those commands exactly once after opening the session.
type HostCommand = Command & { requestId?: number };
let startupCommands: HostCommand[] | undefined = [];
process.on('message', (command: HostCommand | import('../node/network/proxy.js').ProxyRoute | import('../shared/plugins/oauth.js').OAuthReply) => {
  if ('proxyRoute' in command) return;
  if ('mcpTokenReply' in command) return answerOAuth(command);
  if (startupCommands) startupCommands.push(command);
  else dispatch(command);
});
await configureProxy();
const cursorPath = 'active.json';
interface Entry {
  id: string; title: string; updatedAt: number; pinned?: boolean; pending?: string; offset?: number;
  guidance?: string[];
  permissionMode?: PermissionMode;
  hasMessages?: boolean;
}
let entries: Entry[] = [];
let cursorSessionId = '';
let removals: string[] = [];
let directoryReady = false;
// Track native first inputs until their directory markers have been committed.
const admittedSessions = new Set<string>();

function permissionModeOf(entry?: Entry): PermissionMode {
  return isPermissionMode(entry?.permissionMode) ? entry.permissionMode : PermissionMode.Workspace;
}

function hasNativeMessages(events: readonly SessionEvent[]) {
  return events.some(event => event.type === 'user/message');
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
  const rows: Array<Entry & { deleted?: boolean }> = cursor.sessions;
  const queued: unknown = cursor.removals ?? [];
  if (!Array.isArray(rows) || rows.some(row => typeof row.id !== 'string' || !row.id ||
      typeof row.title !== 'string' || typeof row.updatedAt !== 'number' || !Number.isFinite(new Date(row.updatedAt).getTime()) ||
      (row.hasMessages !== undefined && typeof row.hasMessages !== 'boolean') ||
      (row.pending !== undefined && (typeof row.pending !== 'string' || !row.pending)) ||
      (row.guidance !== undefined && (!row.pending || !Array.isArray(row.guidance) ||
        row.guidance.some(id => typeof id !== 'string' || !id || row.pending === id) ||
        new Set(row.guidance).size !== row.guidance.length))) ||
      new Set(rows.map(row => row.id)).size !== rows.length || !Array.isArray(queued) ||
      queued.some(id => typeof id !== 'string' || !id || rows.some(row => row.id === id)) ||
      new Set(queued).size !== queued.length) throw new Error('Invalid session directory');
  const active = rows.find(row => row.id === cursor.sessionId);
  if (!active || active.deleted) throw new Error('Invalid active session');
  // A pending first input can reach native storage before its directory marker.
  // Classify those entries and cursors without markers before publishing the list.
  const remaining = rows.filter(row => !row.deleted);
  for (const row of remaining) {
    if (row.hasMessages || (!row.pending && row.hasMessages !== undefined)) continue;
    try {
      const reader = await ctx.sessionPersistence.open(SessionId(row.id), 'read');
      try {
        row.hasMessages = hasNativeMessages((await reader.read()).events);
      } finally {
        await reader.close();
      }
    } catch {
      console.warn('[SessionStore] Could not read conversation history');
    }
  }
  entries = remaining;
  cursorSessionId = active.id;
  removals = queued;
  return active;
}

function hasListedMessages(entry: Entry) {
  return entry.hasMessages || admittedSessions.has(entry.id);
}

function sessionList() {
  return entries.filter(hasListedMessages)
    .map(({ id, title, updatedAt, pinned }) => ({ id, title, updatedAt, pinned }));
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
  try {
    await removeSessionFiles(ctx, id);
    writeDirectory(entries, cursorSessionId, removals.filter(value => value !== id));
  } catch {
    // The conversation is already gone from the directory. Resume file cleanup on next launch.
    console.warn('[SessionStore] Conversation file cleanup pending');
  }
}

// A pending identity stays with its own session, including while another is active.
// Only replace the in-memory directory after the atomic file replacement succeeds.
function persist(entry: Entry, sessionId = entry.id, removedId?: string) {
  const sessions = [entry, ...entries.filter(row => row.id !== entry.id && row.id !== removedId)]
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt);
  writeDirectory(sessions, sessionId, removedId ? [...removals, removedId] : removals);
  if (entry.hasMessages) admittedSessions.delete(entry.id);
  if (removedId) admittedSessions.delete(removedId);
  return sessionList();
}

function titleOf(text: string) {
  return text.trim().replace(/\s+/g, ' ').slice(0, 60);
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
    const inputs = events.filter(event => event.type === 'user/message');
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

const {
  ctx, agentOptions, contextModel, workspace, computerUseUnavailable, executeComputerUse,
  extensionErrors, apps, appServices, listDiscoveredSkills,
} = await createRuntime(requestApproval,
  requestWorkspaceApproval, (kind, input, signal, browserCallId) => {
    const call = interactiveCall.getStore();
    const turn = call?.turn;
    if (!call || !turn || turn !== activeTurn || turn.agent !== handle?.agent || turn.agent.session.id !== state.sessionId ||
        turn.runId !== state.runId || state.status !== Status.Running || signal.aborted)
      throw new HarnessError('No active device request.', 'DEVICE_INVOCATION_UNAVAILABLE');
    if (kind === 'browser') {
      if (call.name !== browserToolName || call.callId !== browserCallId)
        throw new HarnessError('No matching browser invocation.', 'BROWSER_INVOCATION_UNAVAILABLE');
    }
    return operate(kind, input, signal, {
      sessionId: state.sessionId, runId: turn.runId, callId: call.callId,
      ...(turn.source === 'schedule' && { source: 'schedule' as const }),
    },
      async (path, content, id) => {
        let revoked = false;
        const approved = await requestApproval(path, content, signal, kind, undefined, id, undefined, () => { revoked = true; });
        if (revoked) throw new HarnessError('The browser target changed. The operation was not executed.', 'BROWSER_APPROVAL_REVOKED');
        return approved;
      });
  }).catch(() => process.exit(1));
const workspaceMutationTools = workspace?.mutations ?? [];
let projection: MessageProjection | undefined;
let streamUpdate: ReturnType<typeof setTimeout> | undefined;
let handle: AgentHandle | undefined;
let state: SessionView = { sessionId: '', status: Status.Starting, messages: [], extensionErrors, apps, computerUseUnavailable };
let pending: Promise<void> | undefined;
let closing = false;
let searchId = 0;
let usageReading: AbortController | undefined;
type SendSource = Extract<Command, { type: 'send' }>['source'];
let activeTurn: {
  agent: Agent; runId: string; turn?: number; step?: number; signal?: AbortSignal; guidance: MessageId[];
  permissionMode: PermissionMode; source: SendSource;
} | undefined;

const workspaceRestrictions = new WeakMap<Agent, () => void>();

function restrictWorkspace(agent: Agent) {
  if (workspaceMutationTools.length) {
    workspaceRestrictions.set(agent, agent.ctx.tools.restrict({ deny: workspaceMutationTools }));
  }
}

function releaseWorkspaceRestriction(agent: Agent) {
  workspaceRestrictions.get(agent)?.();
  workspaceRestrictions.delete(agent);
}

function publish(update: Partial<SessionView>) {
  if (streamUpdate !== undefined && (update.messages || (update.status && update.status !== Status.Running))) {
    clearTimeout(streamUpdate);
    streamUpdate = undefined;
  }
  if (update.sessionId !== undefined && update.sessionId !== state.sessionId) usageReading?.abort();
  state = { ...state, ...update };
  if (state.status !== Status.Ready) state.settledRunId = undefined;
  state.steerAvailable = state.status === Status.Running && activeTurn?.step !== undefined &&
    activeTurn.signal?.aborted === false && !state.question && !state.approval || undefined;
  if (update.sessions) {
    state.draftSessionIds = entries.filter(row => !hasListedMessages(row)).map(row => row.id);
  }
  if (process.connected) process.send?.(state);
}

async function open(entry?: Entry, removedId?: string) {
  const id = SessionId(entry?.id ?? randomUUID());
  const permissionMode = permissionModeOf(entry);
  const status = state.status;
  const previous = handle;
  if (removedId) publish({ status: Status.Starting });
  else {
    publish({
      sessionId: id, permissionMode, sessions: sessionList(), registeredTools: undefined, status: Status.Starting,
      runId: undefined, outcome: undefined, failure: undefined, question: undefined, approval: undefined, messages: [], usage: undefined,
      contextUsage: reportedContextUsage([], contextModel),
    });
    await previous?.dispose();
    handle = undefined;
  }
  // Keep the original handle until both replacement and deletion commit.
  let next: AgentHandle | undefined;
  let view: SessionView;
  try {
    const recovered = await recoverPending(id, entry);
    if (entry && recovered.status === Status.Unknown) {
      const { hasMessages, ...session } = recovered;
      view = { ...session, permissionMode, sessions: persist({ ...entry, hasMessages }, id, removedId) };
    } else {
      next = entry
        ? await ctx.agents.resume({ resumeSessionId: id, agentOptions })
        : await ctx.agents.create({ sessionId: id, agentOptions });
      if (permissionMode === PermissionMode.ReadOnly) restrictWorkspace(next.agent);
      view = { ...await ready(next, entry, removedId), ...recovered };
    }
  } catch (error) {
    if (removedId) publish({ status });
    await next?.dispose();
    throw error;
  }
  handle = next;
  publish({
    registeredTools: undefined, runId: undefined, outcome: undefined, failure: undefined,
    question: undefined, approval: undefined, ...view,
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

async function recoverPending(id: SessionId, entry?: Entry) {
  let recovered: Pick<SessionView, 'outcome' | 'failure'> = {};
  if (entry?.pending) {
    // Never resume a session which might still have a queued turn.
    const reader = await ctx.sessionPersistence.open(id, 'read');
    try {
      const { events } = await reader.read();
      // A crash can occur between the native flush and the directory replacement.
      if (entry.offset !== undefined && Number.isSafeInteger(entry.offset) && entry.offset >= 0) {
        const tail = events.slice(entry.offset);
        const queued = tail.flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : []);
        if (entry.guidance?.length || (queued.length === 1 && queued[0].id === entry.pending)) {
          recovered = accountedFor(tail, entry.pending, entry.guidance);
        }
      }
      if (!recovered.outcome) {
        return { sessionId: id, status: Status.Unknown, hasMessages: hasNativeMessages(events),
          messages: project(id, events, workspaceMutationTools), usage: reportedUsage(events), contextUsage: reportedContextUsage(events, contextModel) } as const;
      }
    } finally {
      await reader.close();
    }
  }

  return { ...recovered, status: Status.Ready };
}

async function ready(active: AgentHandle, entry?: Entry, removedId?: string): Promise<SessionView> {
  const { session } = active.agent;
  const id = session.id;
  if (!await ctx.sessions.flush(session)) throw new Error('Persistence unavailable');
  const events = await session.readEvents();
  const messages = project(id, events, workspaceMutationTools);
  const title = entry?.title || titleOf(messages.find(message => message.role === 'user')?.text ?? '');
  const permissionMode = permissionModeOf(entry);
  const discoveredSkills = await listDiscoveredSkills?.().catch(() => {
    console.warn('[Skills] Could not refresh the local skill catalog');
    return undefined;
  });
  const registeredTools = ctx.tools.getAll(active.agent).map(tool => tool.name);
  const sessions = persist({ id, title, pinned: entry?.pinned, permissionMode, hasMessages: hasNativeMessages(events),
    updatedAt: entry?.updatedAt || events.at(-1)?.time || Date.now() }, id, removedId);
  return { sessionId: id, permissionMode, status: Status.Ready, sessions, messages, registeredTools, discoveredSkills,
    usage: reportedUsage(events), contextUsage: reportedContextUsage(events, contextModel) };
}

async function branch(target: Entry, language: 'zh' | 'en', action?: MessageHistoryAction) {
  if (target.pending) throw new Error('Pending conversation');
  const status = state.status;
  publish({ status: Status.Starting });
  const id = randomUUID();
  const suffix = action?.type === 'edit' ? (language === 'zh' ? '（编辑）' : ' (edit)')
    : action?.type === 'fork' ? (language === 'zh' ? '（分支）' : ' (branch)')
      : language === 'zh' ? '（副本）' : ' (copy)';
  const title = (target.title || (language === 'zh' ? '新对话' : 'New chat')).slice(0, 120 - suffix.length) + suffix;
  let child: AgentHandle | undefined;
  let view: SessionView;
  try {
    const data = await forkData(ctx, target.id, id, action);
    child = data ? await ctx.agents.createFromData(data, { mode: 'create', agentOptions })
      : await ctx.agents.create({ sessionId: SessionId(id), meta: { parentSession: SessionId(target.id) }, agentOptions });
    view = await ready(child, { id, title, updatedAt: Date.now() });
  } catch (error) {
    await child?.dispose();
    publish({ status });
    throw error;
  }
  const previous = handle;
  handle = child;
  publish({ ...view, outcome: undefined, failure: undefined, question: undefined, approval: undefined });
  try { await previous?.dispose(); }
  catch { console.warn('[SessionStore] Previous session cleanup failed'); }
}

function visibleMessages(id: string) {
  return id === state.sessionId ? Promise.resolve(state.messages) : storedMessages(ctx, id);
}

ctx.on('agent/assistant-stream', ({ agent, frame }) => {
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

ctx.on('agent/pre-step', ({ agent, turn, signal }, next) => {
  if (activeTurn?.agent === agent && activeTurn.turn === turn) activeTurn.signal = signal;
  return next();
}, { global: true });

ctx.on('session/event', (session, event) => {
  const current = activeTurn;
  let availabilityChanged = false;
  let listChanged = false;
  if (current?.agent.session === session) {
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
  if (state.status !== Status.Running || handle?.agent.session !== session || !projection) return;
  // The root user message is optimistic; steering appears only on native admission.
  const visible = event.type !== 'user/message' || current?.guidance.includes(event.data.id);
  const update: Partial<SessionView> = listChanged ? { sessions: sessionList() } : {};
  if (event.type === 'assistant/message' || event.type === 'request/context') {
    update.contextUsage = reportedContextUsage([event], contextModel, state.contextUsage);
  }
  const contextChanged = 'contextUsage' in update && (update.contextUsage?.contextWindow !== state.contextUsage?.contextWindow ||
    update.contextUsage?.usedTokens !== state.contextUsage?.usedTokens);
  if (visible && projection.append(event)) publish({ ...update, messages: projection.snapshot() });
  else if (availabilityChanged || listChanged || contextChanged) publish(update);
}, { global: true });

// The blocking user-questions request has no call ID of its own. Scope the
// exact invocation instead of guessing from the latest pending tool row.
const interactiveCall = new AsyncLocalStorage<{ callId: string; name: string; turn: typeof activeTurn }>();
ctx.on('tools/execute', (exec, next) => {
  const turn = activeTurn;
  const call = { callId: exec.callId, name: exec.name, turn };
  if (exec.name !== computerUseTool) {
    if (!exec.agent || exec.agent !== handle?.agent) return next();
    return interactiveCall.run(call, () => exec.definition && workspace?.names.has(exec.name)
      ? workspace.execute(exec, next) : next());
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

function requestWorkspaceApproval(path: string, content: string, signal: AbortSignal,
  kind: 'create' | 'edit' | 'command' | 'patch', before?: string, replaceAll?: boolean): Promise<boolean> {
  const turn = interactiveCall.getStore()?.turn;
  if (!turn || turn !== activeTurn || turn.agent !== handle?.agent || turn.agent.session.id !== state.sessionId ||
      turn.runId !== state.runId || state.status !== Status.Running || turn.signal?.aborted !== false || signal.aborted ||
      turn.permissionMode === PermissionMode.ReadOnly) return Promise.resolve(false);
  if (turn.permissionMode === PermissionMode.Full) return Promise.resolve(true);
  return requestApproval(path, content, signal, kind, before, undefined, replaceAll ? { replaceAll: true } : undefined);
}

function requestApproval(path: string, content: string, signal: AbortSignal,
  kind: Approval['kind'] = 'create', before?: string, id: string = randomUUID(),
  display?: Pick<Approval, 'scope' | 'contentZh' | 'replaceAll'>, onRevoke?: () => void): Promise<boolean> {
  const callId = interactiveCall.getStore()?.callId;
  const current = projection;
  if (!callId || !current || state.status !== Status.Running || signal.aborted) return Promise.resolve(false);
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

let respond: ((answers?: AnswerItem[]) => void) | undefined;
ctx.on('user-questions/request', ({ agent, questions, signal }, next) => {
  const call = interactiveCall.getStore();
  const callId = call?.callId;
  const current = projection;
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
  if (respond || questions.some(question => question.intent) || new Set(questions.map(q => q.id)).size !== questions.length) {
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
      questions: questions.map(({ id, question, header, multiSelect, options }) => ({
        id, question, header, multiSelect,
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

async function run({ agent }: AgentHandle, content: readonly ContentBlock[], source: SendSource) {
  const { session } = agent;
  const offset = session.seq;
  const message = createUserMessage({ content, source: { kind: 'user' } });
  const input = userContent(content);
  const text = input.text || input.attachments?.[0]?.name || '';
  const runId = message.id;
  const previous = entries.find(row => row.id === session.id);
  const permissionMode = permissionModeOf(previous);
  const entry = { id: session.id, title: previous?.title || titleOf(text), pinned: previous?.pinned, permissionMode,
    hasMessages: previous?.hasMessages ?? false, updatedAt: Date.now() };
  const receipt = { pending: runId, offset };
  persist({ ...entry, ...receipt });
  const messages: SessionView['messages'] = [
    ...state.messages, { id: runId, role: 'user', ...input, timestamp: entry.updatedAt },
  ];
  projection = new MessageProjection(session.id, agentOptions.provider,
    permissionMode === PermissionMode.ReadOnly ? [] : workspaceMutationTools, messages);
  const turn = { agent, runId, permissionMode, source, guidance: [] as MessageId[] };
  activeTurn = turn;
  agent.followup(message);
  publish({
    sessions: sessionList(), status: Status.Running, runId, outcome: undefined, failure: undefined,
    messages,
  });
  await agent.whenIdle();
  // A failed or interrupted step can return a claimed guide to the native
  // inbox. Remove that exact identity before the agent can serve more input.
  for (const id of turn.guidance) agent.inbox.remove(id);
  if (!await ctx.sessions.flush(session)) throw new Error('Could not flush the session');
  const events = await session.readEvents();
  const { outcome, failure } = accountedFor(events.slice(offset), runId, turn.guidance);
  const hasMessages = entry.hasMessages || hasNativeMessages(events);
  projection = undefined;
  activeTurn = undefined;
  if (outcome) persist({ ...entry, hasMessages });
  else if (hasMessages !== entry.hasMessages) persist({ ...entry, ...receipt, hasMessages, guidance: turn.guidance });
  publish({
    messages: project(session.id, events, workspaceMutationTools), usage: reportedUsage(events), runId: undefined, outcome, failure, question: undefined,
    contextUsage: reportedContextUsage(events, contextModel),
    settledRunId: outcome === 'completed' ? runId : undefined,
    registeredTools: outcome ? state.registeredTools : undefined,
    sessions: sessionList(), status: outcome ? Status.Ready : Status.Unknown,
  });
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
  usageReading?.abort();
  if (state.runId) stop(state.runId);
  await pending;
  await handle?.dispose();
  await ctx.fiber.dispose();
  if (process.connected) process.disconnect();
}

function failed() {
  cancelApprovals();
  const messages = projection?.finish() ?? state.messages;
  projection = undefined;
  activeTurn = undefined;
  publish({
    messages, sessions: sessionList(),
    registeredTools: undefined, status: state.runId ? Status.Unknown : Status.Error, runId: undefined, failure: 'unknown',
    question: undefined,
  });
}

try {
  const active = await readDirectory();
  for (const id of removals) await finishRemoval(id);
  directoryReady = true;
  await open(active);
} catch {
  failed();
}
const mcpProbes = new Set<string>();
process.on('disconnect', () => void close());
for (const command of startupCommands) dispatch(command);
startupCommands = undefined;

function dispatch(command: HostCommand) {
  if (closing) return;
  const reply = (ok: boolean, payload: Pick<Reply, 'preview' | 'matches' | 'document' | 'appResult' | 'mcpProbe' | 'diagnostics' | 'usageSummary' | 'attachmentRejected' | 'steerUnavailable'> = {}) => {
    if (command.requestId !== undefined && process.connected)
      process.send?.({ requestId: command.requestId, accepted: ok, state, ...payload } satisfies Reply);
  };
  let accepted = true;
  switch (command.type) {
    case 'deviceAnswer': answerDevice(command); return;
    case 'revokeDeviceApproval': {
      const item = approvals.get(command.id);
      if (item?.request.kind === 'browser' && state.sessionId === command.sessionId && state.runId === command.runId) item.revoke();
      return;
    }
    case 'probeMcp': {
      const service = appServices.get(command.appId);
      const current = () => !closing && command.sessionId === state.sessionId && state.status === Status.Ready;
      if (!service || !current()) return reply(false);
      if (mcpProbes.has(command.appId)) return reply(false);
      mcpProbes.add(command.appId);
      const pending = service.probe();
      void pending.then(tools => {
        reply(current(), { mcpProbe: { status: 'ok', tools } });
      }, () => {
        reply(current(), { mcpProbe: { status: 'unavailable', tools: [] } });
      }).finally(() => mcpProbes.delete(command.appId));
      return;
    }
    case 'appView':
    case 'appCall': {
      const service = appServices.get(command.appId);
      const current = () => !closing && command.sessionId === state.sessionId;
      if (!service || !current() || state.status !== Status.Ready) return reply(false);
      if (command.type === 'appView' && command.seq !== undefined && !handle) return reply(false);
      const result = command.type === 'appView' ? service.load(command.tool, command.seq === undefined ? undefined :
        { seq: command.seq, events: handle!.agent.session.readEvents() }, command.fileExtension) :
        service.call(command.tool, command.name, command.args);
      void result.then(appResult => current() ? reply(true, { appResult }) : reply(false)).catch(() => reply(false));
      return;
    }
    case 'read': break;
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
        reply(true, { diagnostics: { ...summary, permissionMode: permissionModeOf(entry),
          status: active ? state.status : entry.pending ? Status.Unknown : undefined,
          awaiting: active ? (state.question ? 'answer' : state.approval ? 'approval' : undefined) : undefined } });
      }).catch(() => reply(false));
      return;
    }
    case 'search': {
      if (command.sessionId !== state.sessionId || !directoryReady) return reply(false);
      const id = ++searchId;
      const current = () => !closing && id === searchId && command.sessionId === state.sessionId;
      void searchSessions(sessionList(), command.query, visibleMessages, current).then(matches => {
        if (!current()) return reply(true, { matches: [] });
        const visible = new Set(sessionList().map(row => row.id));
        reply(true, { matches: matches.filter(match => visible.has(match.id)) });
      }).catch(() => reply(false));
      return;
    }
    case 'export': {
      const target = entries.find(row => row.id === command.targetId && hasListedMessages(row));
      const current = () => !closing && command.sessionId === state.sessionId && !state.runId &&
        state.status !== Status.Starting;
      if (!target || !current()) return reply(false);
      void visibleMessages(target.id).then(async messages => {
        if (!current() || !entries.includes(target)) return reply(false);
        const document = await exportConversation(target.title, messages, command.language, command.format);
        if (!current() || !entries.includes(target)) return reply(false);
        reply(true, { document });
      }).catch(() => reply(false));
      return;
    }
    case 'preview': {
      if (!handle || command.sessionId !== state.sessionId) return reply(false);
      const session = handle.agent.session;
      void session.readEvents().then(async events => {
        if (typeof command.messageId === 'number') {
          const result = events.find(row => row.type === 'tool/result' && row.seq === command.messageId);
          if (result?.type !== 'tool/result' || command.index !== 0) return reply(false);
          const call = events.find(row => row.type === 'tool/call' && result.sourceEventSeqs?.includes(row.seq));
          const screenshot = browserScreenshot(result, call?.type === 'tool/call' ? call : undefined);
          if (!screenshot) return reply(false);
          const file = await previewImage(ctx.attachments, screenshot.block, screenshot.file);
          return reply(handle?.agent.session === session, { preview: file });
        }
        const event = events.find(row => row.type === 'user/message' && row.data.id === command.messageId);
        if (event?.type !== 'user/message') return reply(false);
        const file = await preview(ctx.attachments, event.data.content, command.index);
        reply(handle?.agent.session === session, { preview: file });
      }).catch(() => reply(false));
      return;
    }
    case 'permissionMode': {
      const agent = handle?.agent;
      const entry = entries.find(row => row.id === command.sessionId && !row.pending);
      if (!entry || !agent || command.sessionId !== state.sessionId || agent.session.id !== state.sessionId ||
          state.status !== Status.Ready || agent.status !== 'idle' || activeTurn || !isPermissionMode(command.mode)) {
        return reply(false);
      }
      const previous = permissionModeOf(entry);
      if (previous === command.mode) return reply(true);
      try {
        if (command.mode === PermissionMode.ReadOnly) restrictWorkspace(agent);
        persist({ ...entry, permissionMode: command.mode });
      } catch {
        if (command.mode === PermissionMode.ReadOnly) releaseWorkspaceRestriction(agent);
        return reply(false);
      }
      if (previous === PermissionMode.ReadOnly) releaseWorkspaceRestriction(agent);
      publish({ permissionMode: command.mode, registeredTools: ctx.tools.getAll(agent).map(tool => tool.name) });
      return reply(true);
    }
    case 'send': {
      if (command.sessionId !== state.sessionId || state.status !== Status.Ready || !handle ||
          (command.afterRunId !== undefined && command.afterRunId !== state.settledRunId)) {
        accepted = false;
        break;
      }
      const active = handle;
      if (command.uploads?.length) {
        publish({ status: Status.Starting });
        pending = admit(ctx.attachments, command.text, command.uploads).then(content => {
          if (closing) return reply(false);
          const turn = run(active, content, command.source).catch(failed);
          reply(!!state.runId);
          return turn;
        }, () => {
          publish({ status: Status.Ready });
          reply(false, { attachmentRejected: true });
        });
        return;
      }
      pending = run(active, [{ type: 'text', text: command.text }], command.source).catch(failed);
      accepted = !!state.runId;
      break;
    }
    case 'steer': {
      const turn = activeTurn;
      const current = () => !closing && turn && turn === activeTurn && turn.agent === handle?.agent &&
        command.sessionId === state.sessionId && command.runId === state.runId && turn.runId === command.runId &&
        state.steerAvailable && turn.step !== undefined && turn.signal?.aborted === false && turn.agent.status === 'running';
      if (!turn || !current()) return reply(false, { steerUnavailable: true });
      const deliver = (content: readonly ContentBlock[]) => {
        // Never call steer after an attachment await unless the original
        // turn still owns an open model step. An idle native steer starts a turn.
        if (!current()) return reply(false, { steerUnavailable: true });
        const entry = entries.find(row => row.id === command.sessionId && row.pending === command.runId);
        if (!entry) return reply(false, { steerUnavailable: true });
        const message = createUserMessage({ content, source: { kind: 'user' } });
        const guidance = [...turn.guidance, message.id];
        try {
          persist({ ...entry, guidance });
        } catch {
          return reply(false, { steerUnavailable: true });
        }
        turn.guidance = guidance;
        try {
          turn.agent.steer(message);
          reply(true);
        } catch {
          // A native error may follow a durable enqueue. Do not retry it.
          reply(false);
        }
      };
      if (!command.uploads?.length) return deliver([{ type: 'text', text: command.text }]);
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
      if (!directoryReady || !target || sessionId !== state.sessionId || state.runId || state.status === Status.Starting) {
        accepted = false;
        break;
      }
      const change = async () => {
        if (action.type === 'duplicate') return branch(target, command.language);
        if (action.type === 'fork' || action.type === 'edit') {
          if (sessionId !== targetId || state.status !== Status.Ready) throw new Error('Inactive conversation');
          return branch(target, command.language, action);
        }
        if (action.type === 'delete') {
          if (targetId === sessionId) return open(entries.find(row => row.id !== targetId && hasListedMessages(row)), targetId);
          writeDirectory(entries.filter(row => row.id !== targetId), sessionId, [...removals, targetId]);
          admittedSessions.delete(targetId);
          publish({ sessions: sessionList() });
          await finishRemoval(targetId);
          return;
        }
        const patch = action.type === 'rename' ? { title: action.title.trim() } : { pinned: action.pinned };
        publish({ sessions: persist({ ...target, ...patch }, state.sessionId) });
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
      accepted = directoryReady && command.sessionId === state.sessionId && !state.runId &&
        state.status !== Status.Starting && (command.type === 'new' || !!target);
      if (accepted) pending = open(target).catch(failed);
      break;
    }
    case 'close': void close(); break;
  }
  reply(accepted);
}
