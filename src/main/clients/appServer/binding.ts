import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import {
  ExternalGoalStatus, sameConversationBinding, type ExternalConversationAction, type ExternalConversationBinding,
  type ExternalConversationCommand, type ExternalConversationEvent,
  type ExternalConversationNotification, type ExternalConversationReply, type ExternalGoalEvent, type ExternalThread,
} from '../../../shared/external-conversations.js';
import { PermissionMode, Status, type SessionView } from '../../../shared/protocol.js';
import {
  chromePermission, externalWorkingDirectory, optionalRecord, publicPermission, rejectOverrides, requiredString, sendInput,
  type ChromeDocumentExtractor, type ExternalCreateAction, type ExternalSendAction,
} from './input.js';
import { PeerApprovals } from './interactions.js';
import { historyTurns, settledStatus, threadMetadata, TurnProgress, type TurnEvidence } from './projection.js';
import { invalidParams, optionalBoolean, optionalString, paginateIds, paginateThreads } from './protocol/appServerPagination.js';
import {
  AppServerErrorCode, AppServerErrorStyle, AppServerNotificationMethod, AppServerRpcError,
  type AppServerBinding, type AppServerConnectionContext, type AppServerOperation, type AppServerParams, type AppServerResult,
} from './protocol/appServerProtocol.js';
import type { AppServerModel } from './protocol/appServerTypes.js';
import { codexInitializeResult, codexModel, codexThread, codexThreadOpen, codexTurn, CodexTurnStatus } from './protocol/appServerWire.js';

const MAX_LOADED_THREADS = 32;
const HISTORY_LIMIT_BYTES = 8 * 1024 * 1024;
const CHROME_QUESTIONS_CHANGED = 'chrome/questions/changed';
const CHROME_THREAD_UPDATED = 'chrome/thread/updated';
const chromeMethods = new Set([
  'chrome/composer/options', 'chrome/questions/list', 'chrome/questions/respond', 'chrome/workspace/select',
  'chrome/thread/workspace/set', 'chrome/thread/image', 'chrome/thread/openDelivery', 'chrome/thread/openMessageFile',
  'chrome/extension/pair', 'chrome/browser/register',
  ...['sites/read', 'sites/write', 'sites/send-mode', 'prepare', 'revise', 'submit', 'read', 'cancel', 'stop',
    'abandon', 'observations', 'revokeDocument'].map(method => 'chrome/webLaunch/' + method),
]);

export type { ExternalCreateAction, ExternalSendAction } from './input.js';

type Success = Extract<ExternalConversationReply, { ok: true }>;
type ActiveBinding = Extract<ExternalConversationBinding, { generation: string }>;
type ThreadQuery = Extract<ExternalConversationAction, { kind: 'read' | 'resume' }>;
const ownedAdmission = new Set<ExternalConversationAction['kind']>([
  'send', 'stop', 'rename', 'setWorkspace', 'approve', 'answer', 'goal-set', 'goal-clear',
]);

export interface AppServerBackend {
  command(command: ExternalConversationCommand): Promise<ExternalConversationReply>;
  binding?(scope?: string): ActiveBinding | undefined;
  retain?(owner: ActiveBinding): () => void;
  subscribe(listener: (event: ExternalConversationNotification, owner?: ExternalConversationBinding) => void): () => void;
  models(owner?: ActiveBinding): readonly AppServerModel[] | Promise<readonly AppServerModel[]>;
  replacementModels?(scope: string): Promise<readonly Pick<AppServerModel, 'id' | 'name'>[]>;
}

export interface AppServerPeer {
  readonly clientId: string;
  readonly context: AppServerConnectionContext;
  thread(id: string): Promise<ExternalThread>;
  observe(id: string): Promise<ExternalThread>;
  isSubscribed(id: string): boolean;
  isObserved(id: string): boolean;
  owner(id: string): ActiveBinding | undefined;
  request(action: ExternalConversationAction, owner?: ExternalConversationBinding): Promise<Success>;
  withThreadOwner<T>(action: ThreadQuery, scope: string, operation: (owner: ActiveBinding) => Promise<T>): Promise<T>;
}

export interface ChromeAppServerOptions {
  home: string;
  extractChromeDocuments?: ChromeDocumentExtractor;
  recentChromeWorkspaces?: () => string[];
  operations?: (peer: AppServerPeer) => Readonly<Record<string, AppServerOperation>>;
  prepareChromeSend?: (peer: AppServerPeer, params: AppServerParams, input: ExternalSendAction) =>
    ExternalSendAction | Promise<ExternalSendAction>;
  prepareChromeCreate?: (peer: AppServerPeer, params: AppServerParams, input: ExternalCreateAction) =>
    ExternalCreateAction | Promise<ExternalCreateAction>;
}

type AppServerBindingOptions = { source: 'external'; home: string } | (ChromeAppServerOptions & {
  source: 'chrome';
  projection: {
    display(view: SessionView): AppServerResult;
    activeTurn(event: TurnEvidence): AppServerResult;
    retryStatus(view: TurnEvidence['view']): AppServerResult | undefined;
  };
});

type Run = {
  evidence?: TurnEvidence;
  runId: string;
  turnId: string;
  owner: string;
  progress: TurnProgress;
  settled: boolean;
};
type PendingTurn = { event?: ExternalConversationEvent };

function resultError(result: Extract<ExternalConversationReply, { ok: false }>, action: ExternalConversationAction) {
  const message = ({
    invalid: 'Invalid conversation request.',
    unavailable: 'The conversation host is unavailable.',
    'not-found': 'The conversation is unavailable.',
    busy: 'The conversation is busy.',
    unknown: 'The execution outcome is unknown. Check the conversation before sending again.',
    'invalid-attachments': 'The conversation host could not admit the attachments.',
    'workspace-unavailable': 'The requested working directory is unavailable.',
    'model-unavailable': 'The requested model is unavailable.',
    duplicate: 'This input was already submitted.',
    forbidden: 'This connection does not own that conversation operation.',
    'goal-outcome-unknown': 'The native goal write could not be verified. Read the current goal before retrying.',
    'profile-inactive': 'This thread belongs to an inactive execution profile. Use thread/read for its saved history.',
  })[result.code];
  const requestSent = action.kind === 'send' && result.code !== 'unavailable' && result.code !== 'unknown'
    ? result.code === 'duplicate' : undefined;
  return new AppServerRpcError(
    result.code === 'invalid' ? AppServerErrorCode.InvalidParams : AppServerErrorCode.Console, message,
    { code: result.code === 'goal-outcome-unknown' ? 'GOAL_OUTCOME_UNKNOWN' :
      result.code === 'profile-inactive' ? 'PROFILE_INACTIVE' : result.code,
      ...(requestSent !== undefined && { requestSent }), ...(result.runId && { runId: result.runId }) },
  );
}

function historyRows(turns: AppServerResult[], params: AppServerParams, id: string, items: boolean) {
  const mode = optionalString(params, 'itemsView') ?? 'summary';
  if (!['full', 'summary', 'notLoaded'].includes(mode)) invalidParams('Invalid itemsView.');
  const direction = optionalString(params, 'sortDirection') ?? 'desc';
  if (direction !== 'asc' && direction !== 'desc') invalidParams('Invalid sortDirection.');
  const rows = items
    ? turns.find(turn => turn.id === requiredString(params, 'turnId'))?.items
    : turns.map(turn => mode === 'full' ? turn : {
      ...turn, itemsView: mode,
      items: mode === 'notLoaded' ? [] : (turn.items as AppServerResult[])
        .filter((entry, index, entries) => entry.type === 'userMessage' ||
          entry.type === 'agentMessage' && entries.findLastIndex(item => item.type === 'agentMessage') === index),
    });
  if (!Array.isArray(rows)) invalidParams('The requested turn is unavailable.');
  const page = paginateIds(direction === 'asc' ? rows : [...rows].reverse(), params,
    'history:' + id + ':' + direction + ':' + (items ? String(params.turnId) : mode), row => String(row.id));
  if (Buffer.byteLength(JSON.stringify(page.data)) > HISTORY_LIMIT_BYTES)
    invalidParams('History response is too large. Request a smaller page.');
  return { ...page, backwardsCursor: null };
}

export function createAppServerBinding(
  backend: AppServerBackend, context: AppServerConnectionContext, options: AppServerBindingOptions,
): AppServerBinding {
  const { source } = options;
  const chrome = options.source === 'chrome' ? options : undefined;
  const clientId = randomUUID();
  const lifetime = new AbortController();
  const subscriptions = new Map<string, ExternalConversationBinding | undefined>();
  const subscriptionReservations = new Map<string | symbol, number>();
  const subscriptionReleases = new Map<string, () => void>();
  const runs = new Map<string, Run>();
  const pending = new Map<string, PendingTurn>();
  const pendingGoals = new Map<string, ExternalConversationNotification[]>();
  const questions = new Map<string, string>();
  const participants = new Map<string, ActiveBinding>();
  const leases = new Map<string, { count: number; release?: () => void }>();

  function assertOpen() {
    if (lifetime.signal.aborted || context.isClosed())
      throw new AppServerRpcError(AppServerErrorCode.Console, 'The connection has closed.');
  }

  function activeOwner(binding?: ExternalConversationBinding) {
    return binding && 'generation' in binding ? binding : undefined;
  }

  const ownerKey = ({ scope, generation }: ActiveBinding) => JSON.stringify([scope, generation]);

  function touch(binding?: ExternalConversationBinding) {
    const owner = activeOwner(binding);
    if (owner) participants.set(ownerKey(owner), owner);
  }

  function hold(binding?: ExternalConversationBinding) {
    const owner = activeOwner(binding);
    if (!owner || backend.binding && !sameConversationBinding(owner, backend.binding(owner.scope))) return;
    const key = ownerKey(owner);
    const lease = leases.get(key) ?? { count: 0, release: backend.retain?.(owner) };
    leases.set(key, lease);
    lease.count++;
    return () => {
      if (--lease.count === 0) {
        leases.delete(key);
        lease.release?.();
      }
    };
  }

  async function request(action: ExternalConversationAction, owner?: ExternalConversationBinding): Promise<Success> {
    assertOpen();
    const binding = owner ?? ('sessionId' in action ? subscriptions.get(action.sessionId) : undefined);
    const admission = ownedAdmission.has(action.kind);
    const target = binding ?? (admission ? backend.binding?.() : undefined);
    touch(target);
    const release = admission ? hold(target) : undefined;
    try {
      const result = await backend.command({ type: 'externalConversation', source, clientId, action, binding });
      assertOpen();
      if (!result.ok) throw resultError(result, action);
      touch(result.thread?.binding);
      return result;
    } finally { release?.(); }
  }

  async function getThread(action: ThreadQuery) {
    const result = await request(action);
    const thread = result.thread;
    if (!thread || thread.source !== source || thread.id !== action.sessionId) invalidParams('The conversation is unavailable.');
    return { thread, view: result.view };
  }

  function reserveThread(key: string | symbol) {
    const count = subscriptionReservations.get(key) ?? 0;
    if (!count && (typeof key !== 'string' || !subscriptions.has(key))) {
      const pending = [...subscriptionReservations.keys()]
        .filter(id => typeof id !== 'string' || !subscriptions.has(id)).length;
      if (subscriptions.size + pending >= MAX_LOADED_THREADS) invalidParams('Too many loaded conversations.');
    }
    subscriptionReservations.set(key, count + 1);
    return () => {
      const remaining = (subscriptionReservations.get(key) ?? 1) - 1;
      if (remaining) subscriptionReservations.set(key, remaining);
      else subscriptionReservations.delete(key);
    };
  }

  function subscribe(id: string, binding?: ExternalConversationBinding) {
    assertOpen();
    if (!subscriptions.has(id) && subscriptions.size >= MAX_LOADED_THREADS) invalidParams('Too many loaded conversations.');
    if (subscriptions.has(id)) {
      if (sameConversationBinding(subscriptions.get(id), binding)) return;
      runs.delete(id);
      pending.delete(id);
      pendingGoals.delete(id);
      questions.delete(id);
      approvals.revoke(id);
    }
    const release = hold(binding);
    releaseSubscription(id);
    if (release) subscriptionReleases.set(id, release);
    subscriptions.set(id, binding);
  }

  function releaseSubscription(id: string) {
    const release = subscriptionReleases.get(id);
    subscriptionReleases.delete(id);
    release?.();
  }

  async function subscribeThread(action: Extract<ThreadQuery, { kind: 'resume' }>) {
    const releaseCapacity = reserveThread(action.sessionId);
    const previous = subscriptions.get(action.sessionId);
    const release = previous ? hold(backend.binding?.(previous.scope) ?? previous) : undefined;
    try {
      const loaded = await getThread(action);
      subscribe(action.sessionId, loaded.thread.binding);
      return loaded;
    } finally {
      release?.();
      releaseCapacity();
    }
  }

  async function withThreadOwner<T>(action: ThreadQuery, scope: string, operation: (owner: ActiveBinding) => Promise<T>) {
    assertOpen();
    const before = backend.binding?.(scope);
    const releaseBefore = before?.scope === scope ? hold(before) : undefined;
    let release: (() => void) | undefined;
    try {
      const { thread } = await request(action, { scope, readOnly: true });
      assertOpen();
      const owner = activeOwner(thread?.binding);
      if (thread?.id === action.sessionId && thread.source === source && owner?.scope === scope) {
        release = hold(owner);
        if (release) return await operation(owner);
      }
      throw resultError({ ok: false, code: 'profile-inactive' }, action);
    } finally {
      release?.();
      releaseBefore?.();
    }
  }

  function isSubscribed(id: string) {
    if (context.isClosed() || !subscriptions.has(id)) return false;
    const binding = subscriptions.get(id);
    if (!backend.binding) return !binding || !('readOnly' in binding);
    const owner = activeOwner(binding);
    return !!owner && sameConversationBinding(owner, backend.binding(owner.scope));
  }

  function afterResponse(effect: () => void) {
    setImmediate(() => {
      if (context.isClosed()) return;
      try { effect(); } catch { context.fail?.(new Error('App-server output failed.')); }
    });
  }

  const peer: AppServerPeer = {
    clientId, context, request, withThreadOwner,
    isSubscribed,
    owner: id => isSubscribed(id) ? activeOwner(subscriptions.get(id)) : undefined,
    isObserved(id) {
      const owner = subscriptions.get(id);
      return isSubscribed(id) || (!context.isClosed() && !!owner && 'readOnly' in owner);
    },
    thread: async id => (await getThread({ kind: 'read', sessionId: id })).thread,
    observe: async id => (await subscribeThread({ kind: 'resume', sessionId: id })).thread,
  };
  const approvals = new PeerApprovals(peer);

  function chromeParams(params: AppServerParams) {
    if (!chrome && params.chrome !== undefined) invalidParams('Chrome options are not available on this connection.');
    return optionalRecord(params, 'chrome');
  }

  function threadProjection(params: AppServerParams, chromeOptions: AppServerParams, includeHistory = false) {
    const excludeTurns = optionalBoolean(params, 'excludeTurns');
    const includeTurns = optionalBoolean(params, 'includeTurns') === true ||
      excludeTurns === false || (includeHistory && params.excludeTurns === undefined);
    return { includeTurns, turnId: optionalString(chromeOptions, 'turnId'),
      includeDisplay: optionalBoolean(chromeOptions, 'includeDisplay') };
  }

  function runEvidence(thread: ExternalThread): TurnEvidence[] {
    const results: TurnEvidence[] = [];
    const current = sameConversationBinding(subscriptions.get(thread.id), thread.binding) ? runs.get(thread.id)?.evidence : undefined;
    if (current) results.push(current);
    if (thread.lastTurn && !results.some(row => row.runId === thread.lastTurn?.runId)) {
      const { outcome, ...identity } = thread.lastTurn;
      results.push({ ...identity, view: { status: 'ready', outcome } });
    }
    if (thread.activeRunId && thread.activeClientTurnId && !results.some(row => row.runId === thread.activeRunId))
      results.push({ runId: thread.activeRunId, clientTurnId: thread.activeClientTurnId, view: { status: thread.status } });
    return results;
  }

  function projectThread(thread: ExternalThread, view: SessionView | undefined,
    projection: ReturnType<typeof threadProjection>, loaded: boolean) {
    const metadata = threadMetadata(thread);
    const projected = codexThread(metadata, loaded);
    const known = runEvidence(thread);
    if (projection.includeTurns) {
      projected.turns = view ? historyTurns(view, known) : [];
      if (Buffer.byteLength(JSON.stringify(projected.turns)) > HISTORY_LIMIT_BYTES)
        invalidParams('History response is too large. Use paginated history.');
    }
    if (chrome) {
      const { turnId } = projection;
      const evidence = known.find(row => (!turnId && !row.executionSettled) || row.clientTurnId === turnId);
      projected.chrome = {
        ...(thread.binding && 'readOnly' in thread.binding && { readOnly: true }),
        ...(view && projection.includeDisplay && { display: chrome.projection.display(view) }),
        activeTurn: evidence ? chrome.projection.activeTurn(view?.runId === evidence.runId ? { ...evidence, view } : evidence) : null,
      };
    }
    return projected;
  }

  function opened(thread: ExternalThread, view: SessionView | undefined, projection: ReturnType<typeof threadProjection>) {
    const metadata = threadMetadata(thread);
    if (thread.binding && 'readOnly' in thread.binding) return {
      thread: projectThread(thread, view, projection, false), model: metadata.modelRef || '', cwd: metadata.cwd,
      approvalPolicy: 'never', permissionMode: PermissionMode.ReadOnly,
    };
    return {
      ...codexThreadOpen(metadata, metadata, Boolean(context.request)),
      thread: projectThread(thread, view, projection, true),
      ...(chrome && { permissionMode: publicPermission(thread) }),
    };
  }

  function requireSubscribed(id: string) {
    if (peer.isSubscribed(id)) return;
    const owner = subscriptions.get(id);
    if (owner && 'readOnly' in owner) throw resultError({ ok: false, code: 'profile-inactive' }, { kind: 'resume', sessionId: id });
    invalidParams('Subscribe to the conversation before accessing this operation.');
  }

  function announce(sessionId: string, runId: string, turnId: string, owner: string) {
    const run = { runId, turnId, owner, progress: new TurnProgress(context.notify), settled: false };
    runs.set(sessionId, run);
    context.notify(AppServerNotificationMethod.TurnStarted, {
      threadId: sessionId, turn: codexTurn(turnId, CodexTurnStatus.InProgress),
    });
    return run;
  }

  function receive(event: ExternalConversationEvent) {
    if (event.source !== source || !peer.isSubscribed(event.sessionId)) return;
    const waiting = pending.get(event.sessionId);
    if (waiting && event.clientId === clientId) {
      if (!waiting.event?.executionSettled) waiting.event = event;
      return;
    }
    let run = runs.get(event.sessionId);
    if (run?.runId === event.runId && (run.settled || run.owner !== event.clientId || run.turnId !== event.clientTurnId)) return;
    if (!run || run.runId !== event.runId) run = announce(event.sessionId, event.runId, event.clientTurnId, event.clientId);
    const { view, ...identity } = event;
    run.evidence = { ...identity, view: { status: view.status, outcome: view.outcome, chromeRequestRetry: view.chromeRequestRetry } };
    run.progress.publish(event);
    if (chrome) {
      const questionId = event.view.question?.id ?? '';
      if (questions.get(event.sessionId) !== questionId) {
        questions.set(event.sessionId, questionId);
        context.notify(CHROME_QUESTIONS_CHANGED, { threadId: event.sessionId });
      }
      if (event.executionSettled) {
        context.notify(CHROME_THREAD_UPDATED, { threadId: event.sessionId, display: chrome.projection.display(view), activeTurn: chrome.projection.activeTurn(event) });
      } else {
        context.notify('chrome/thread/stream', {
          threadId: event.sessionId, turnId: event.clientTurnId, event: { runId: event.runId },
          display: chrome.projection.display(view), ...chrome.projection.retryStatus(view),
        });
      }
    }
    if (event.executionSettled) {
      run.settled = true;
      approvals.clearPending(event.sessionId);
      context.notify(AppServerNotificationMethod.TurnCompleted, {
        threadId: event.sessionId, turn: codexTurn(event.clientTurnId, settledStatus(event), {
          completedAt: Date.now(), ...(event.view.outcome === 'error' && { error: 'Execution failed.' }),
        }),
      });
    } else void approvals.present(event).catch(() => {});
  }

  function receiveGoal(event: ExternalGoalEvent) {
    if (!peer.isSubscribed(event.sessionId) || chrome) return;
    if (event.goal) context.notify(AppServerNotificationMethod.ThreadGoalUpdated, {
      threadId: event.sessionId, turnId: event.clientTurnId ?? null, goal: event.goal,
    });
    else context.notify(AppServerNotificationMethod.ThreadGoalCleared, { threadId: event.sessionId });
  }

  function notify(event: ExternalConversationNotification) {
    if ('externalGoalEvent' in event) receiveGoal(event);
    else if ('externalWorkspaceEvent' in event) {
      if (chrome && event.source === source && peer.isSubscribed(event.sessionId)) {
        approvals.revoke(event.sessionId);
        context.notify('chrome/thread/workspace/changed', { threadId: event.sessionId, cwd: event.cwd });
      }
    } else receive(event);
  }

  const unsubscribe = backend.subscribe((event, owner) => {
    try {
      if (backend.binding && (!owner || !sameConversationBinding(owner, subscriptions.get(event.sessionId)))) return;
      const goalWrite = event.source === source && pendingGoals.get(event.sessionId);
      if (goalWrite && 'clientId' in event && event.clientId === clientId) goalWrite.push(event);
      else notify(event);
    } catch { context.fail?.(new Error('App-server event delivery failed.')); }
  });

  function goalOrigin(params: AppServerParams) {
    if (params.origin != null && params.origin !== 'user' && params.origin !== 'automatic') invalidParams('Invalid goal origin.');
  }

  async function mutateGoal(action: Extract<ExternalConversationAction, { kind: 'goal-set' | 'goal-clear' }>) {
    const id = action.sessionId;
    if (pendingGoals.has(id)) invalidParams('A goal update is already pending for this conversation.');
    const owner = subscriptions.get(id);
    const events: ExternalConversationNotification[] = [];
    pendingGoals.set(id, events);
    try { return await request(action, owner); }
    finally {
      afterResponse(() => {
        if (pendingGoals.get(id) !== events) return;
        pendingGoals.delete(id);
        if (!peer.isSubscribed(id) || !sameConversationBinding(owner, subscriptions.get(id))) return;
        for (const event of events) notify(event);
      });
    }
  }

  const goals: NonNullable<AppServerBinding['goals']> = {
    get: async params => ({ goal: (await request({ kind: 'goal-get', sessionId: requiredString(params, 'threadId') })).goal ?? null }),
    set: async params => {
      const sessionId = requiredString(params, 'threadId');
      requireSubscribed(sessionId);
      goalOrigin(params);
      const objective = params.objective == null ? undefined : requiredString(params, 'objective', 4000).trim();
      const status = params.status;
      if (status != null && !Object.values(ExternalGoalStatus).some(phase => phase === status)) invalidParams('Invalid goal status.');
      const tokenBudget = params.tokenBudget;
      if (tokenBudget != null && (typeof tokenBudget !== 'number' || !Number.isSafeInteger(tokenBudget) || tokenBudget <= 0))
        invalidParams('Invalid goal token budget.');
      const result = await mutateGoal({ kind: 'goal-set', sessionId, mutationId: randomUUID(), objective,
        status: status == null ? undefined : status as ExternalGoalStatus, tokenBudget });
      if (!result.goal) throw new AppServerRpcError(AppServerErrorCode.Console, 'The native goal write could not be verified.',
        { code: 'GOAL_OUTCOME_UNKNOWN' });
      return { goal: result.goal };
    },
    clear: async params => {
      goalOrigin(params);
      const result = await mutateGoal({ kind: 'goal-clear', sessionId: requiredString(params, 'threadId'), mutationId: randomUUID() });
      return { cleared: result.cleared === true };
    },
  };

  async function startTurn(params: AppServerParams): Promise<AppServerResult> {
    let passedToHost = false;
    let pendingId: string | undefined;
    const waiting: PendingTurn = {};
    try {
      const settings = chromeParams(params);
      const threadId = requiredString(params, 'threadId');
      requireSubscribed(threadId);
      const owner = subscriptions.get(threadId);
      if (pending.has(threadId)) invalidParams('Another request is preparing in this conversation.');
      pending.set(threadId, waiting);
      pendingId = threadId;
      const thread = await peer.thread(threadId);
      if (!sameConversationBinding(owner, thread.binding)) invalidParams('The conversation execution profile changed.');
      let action = await sendInput(params, settings, !!chrome, thread, () => backend.models(activeOwner(owner)), lifetime.signal, chrome?.extractChromeDocuments);
      if (chrome?.prepareChromeSend) action = await chrome.prepareChromeSend(peer, settings, action);
      else if (settings.pageContext != null || settings.browserGrant != null)
        invalidParams('This host cannot validate the Chrome page context.');
      requireSubscribed(threadId);
      if (!sameConversationBinding(owner, subscriptions.get(threadId))) invalidParams('The conversation execution profile changed.');
      passedToHost = true;
      const result = await request(action, owner);
      if (!result.runId) throw new AppServerRpcError(AppServerErrorCode.Console, 'No native run receipt was available.');
      const runId = result.runId;
      afterResponse(() => {
        if (pending.get(threadId) !== waiting) return;
        pending.delete(threadId);
        if (!peer.isSubscribed(threadId) || !sameConversationBinding(owner, subscriptions.get(threadId))) return;
        if (runs.get(threadId)?.runId !== runId) announce(threadId, runId, action.clientTurnId, clientId);
        if (waiting.event?.runId === runId) receive(waiting.event);
      });
      return {
        turn: codexTurn(action.clientTurnId, CodexTurnStatus.InProgress),
        ...(chrome && { chrome: { activeTurn: {
          id: action.clientTurnId, nativeRunId: runId, status: CodexTurnStatus.InProgress, executionSettled: false,
        } } }),
      };
    } catch (error) {
      if (pendingId && pending.get(pendingId) === waiting) pending.delete(pendingId);
      if (!passedToHost && error instanceof AppServerRpcError) Object.assign(error, { requestSent: false });
      throw error;
    }
  }

  const builtInChrome: Record<string, AppServerOperation> = {
    'chrome/composer/options': async params => {
      const sessionId = optionalString(params, 'threadId');
      const thread = sessionId ? await peer.thread(sessionId) : undefined;
      const model = (await backend.models(activeOwner(thread?.binding))).find(candidate => candidate.isDefault);
      const archived = thread?.binding && 'readOnly' in thread.binding ? thread.binding : undefined;
      const replacementModels = archived && thread?.status === Status.Ready
        ? await backend.replacementModels?.(archived.scope) : undefined;
      return { modelRef: thread?.model ?? model?.id ?? '', permissionMode: thread ? publicPermission(thread) : 'full',
        ...(archived && { readOnly: true }),
        ...(replacementModels?.length && { replacementModels }),
        cwd: thread?.cwd ?? '', recentCwds: chrome?.recentChromeWorkspaces?.() ?? [] };
    },
  };
  const chromeEntries = chrome ? Object.entries({ ...builtInChrome, ...chrome.operations?.(peer) })
    .filter(([method]) => chromeMethods.has(method)) : [];

  return {
    initialization: {
      result: { ...codexInitializeResult(options.home), ...(chrome && { chrome: { literalTextInput: true } }) },
      requireInitializedNotification: true, executeNotifications: false, errorStyle: AppServerErrorStyle.Codex,
    },
    models: { list: async params => {
      const threadId = chrome ? optionalString(chromeParams(params), 'threadId') : undefined;
      const owner = threadId ? peer.owner(threadId) : undefined;
      return paginateIds((await backend.models(owner)).map(codexModel), params,
        owner ? 'models:' + threadId : 'models', row => String(row.id));
    } },
    threads: {
      list: async params => {
        const settings = chromeParams(params);
        const result = await request({ kind: 'list' });
        const threads = (result.threads ?? []).filter(thread => thread.source === source &&
          !(settings.excludePendingFirstSend === true && !thread.hasMessages));
        const metadata = threads.map(threadMetadata);
        const historical = new Set(threads.filter(thread => thread.binding && 'readOnly' in thread.binding).map(thread => thread.id));
        const page = paginateThreads(metadata, params, source);
        return { ...page, data: page.data.map(thread => ({ ...codexThread(thread, peer.isSubscribed(thread.id)),
          ...(chrome && historical.has(thread.id) && { chrome: { readOnly: true } }) })) };
      },
      loadedList: params => paginateIds([...subscriptions.keys()].filter(id => peer.isSubscribed(id)), params, 'loaded:' + source, id => id),
      start: async params => {
        const settings = chromeParams(params);
        const projection = threadProjection(params, settings);
        rejectOverrides(params, ['effort', 'approvalPolicy', 'sandbox', 'serviceTier', 'personality', 'ephemeral']);
        const releaseCapacity = reserveThread(Symbol());
        try {
          const model = optionalString(params, 'model');
          if (model && !(await backend.models()).some(entry => entry.id === model))
            invalidParams('The selected model is unavailable.');
          let action: ExternalCreateAction = {
            kind: 'create', title: optionalString(settings, 'title'), cwd: optionalString(params, 'cwd'), model,
            ...(chrome && { chromePermission: chromePermission(settings.permissionMode) ?? 'full' }),
          };
          if (chrome?.prepareChromeCreate) action = await chrome.prepareChromeCreate(peer, settings, action);
          else if (chrome && (action.cwd || settings.workspaceSelectionToken !== undefined))
            invalidParams('Chrome working directory selection requires a trusted host operation.');
          if (!chrome && action.cwd !== undefined)
            action = { ...action, cwd: await externalWorkingDirectory(action.cwd), workspaceSelected: true };
          const result = await request(action);
          if (!result.thread || result.thread.source !== source) invalidParams('No conversation was created.');
          const thread = result.thread;
          subscribe(thread.id, thread.binding);
          const response = opened(thread, result.view, projection);
          afterResponse(() => context.notify(AppServerNotificationMethod.ThreadStarted, { thread: response.thread }));
          return response;
        } finally { releaseCapacity(); }
      },
      resume: async params => {
        const projection = threadProjection(params, chromeParams(params), true);
        const id = requiredString(params, 'threadId');
        const cwd = optionalString(params, 'cwd');
        if (cwd !== undefined && (!isAbsolute(cwd) || cwd.includes('\0'))) invalidParams('Choose an absolute working directory.');
        const model = optionalString(params, 'model');
        if (model !== undefined && (!model.trim() || model.includes('\0'))) invalidParams('Invalid model.');
        const { thread, view } = await subscribeThread({ kind: 'resume', sessionId: id,
          ...(cwd !== undefined && { cwd }), ...(model !== undefined && { model }) });
        return opened(thread, view, projection);
      },
      read: async params => {
        const projection = threadProjection(params, chromeParams(params));
        const id = requiredString(params, 'threadId');
        const { thread, view } = await getThread({ kind: 'read', sessionId: id });
        return { thread: projectThread(thread, view, projection,
          peer.isSubscribed(id) && sameConversationBinding(subscriptions.get(id), thread.binding)) };
      },
      setName: async params => {
        const id = requiredString(params, 'threadId');
        const title = requiredString(params, 'name', 256);
        await request({ kind: 'rename', sessionId: id, title });
        afterResponse(() => context.notify(AppServerNotificationMethod.ThreadNameUpdated, { threadId: id, threadName: title }));
        return {};
      },
      turnsList: async params => {
        const id = requiredString(params, 'threadId');
        const { thread, view } = await getThread({ kind: 'read', sessionId: id });
        return historyRows(view ? historyTurns(view, runEvidence(thread)) : [], params, id, false);
      },
      itemsList: async params => {
        const id = requiredString(params, 'threadId');
        const { thread, view } = await getThread({ kind: 'read', sessionId: id });
        return historyRows(view ? historyTurns(view, runEvidence(thread)) : [], params, id, true);
      },
      unsubscribe: params => {
        const id = requiredString(params, 'threadId');
        const removed = subscriptions.delete(id);
        runs.delete(id);
        pending.delete(id);
        pendingGoals.delete(id);
        questions.delete(id);
        approvals.revoke(id);
        releaseSubscription(id);
        return { status: removed ? 'unsubscribed' : 'notSubscribed' };
      },
    },
    turns: {
      start: startTurn,
      interrupt: async params => {
        const id = requiredString(params, 'threadId');
        const turnId = requiredString(params, 'turnId');
        requireSubscribed(id);
        const owner = subscriptions.get(id);
        const run = runs.get(id);
        let runId = run && run.turnId === turnId && !run.settled && run.owner === clientId ? run.runId : undefined;
        if (!runId && chrome) {
          const thread = await peer.thread(id);
          requireSubscribed(id);
          if (!sameConversationBinding(owner, subscriptions.get(id)) || !sameConversationBinding(owner, thread.binding))
            invalidParams('The conversation execution profile changed.');
          if (thread.activeClientTurnId === turnId) runId = thread.activeRunId;
        }
        if (!runId) invalidParams('The active turn has changed or is already settled.');
        approvals.revoke(id);
        await request({ kind: 'stop', sessionId: id, runId }, owner);
        return {};
      },
    },
    ...(!chrome && { goals }),
    ...(chromeEntries.length && { extensions: Object.fromEntries(chromeEntries) }),
    async onDisconnect() {
      lifetime.abort();
      unsubscribe();
      approvals.close();
      subscriptions.clear();
      pending.clear();
      pendingGoals.clear();
      runs.clear();
      const disconnect = (binding?: ActiveBinding) => backend.command({ type: 'externalConversation', source, clientId,
        action: { kind: 'disconnect', cancel: !chrome }, binding });
      try {
        if (!backend.binding && !participants.size) await disconnect();
        await Promise.allSettled([...participants.values()].map(owner => disconnect(owner)));
      } finally {
        for (const id of subscriptionReleases.keys()) releaseSubscription(id);
        participants.clear();
      }
    },
  };
}
