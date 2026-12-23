import { createHash, randomUUID } from 'node:crypto';

import type { BrowserExecutionRun } from '../../../plugins/extensions/browser-control/browserExecutionContract';
import { getChromeAssistantDeliverables } from '../../shared/chrome/chromeExtensionDeliverables';
import type { CoworkAttachmentPayload } from '../../shared/cowork/attachments';
import { isMessageFileLinkTarget } from '../../shared/preview/messageFileLink';
import type { PermissionMode } from '../../shared/security/approvals';
import { assertCodexHistoryFullSize, paginateCodexHistoryItems, paginateCodexHistoryTurns, projectCodexHistory } from '../clients/appServer/protocol/appServerHistory';
import { prepareAppServerInput } from '../clients/appServer/protocol/appServerInput';
import { invalidParams, optionalBoolean, optionalString, paginateIds, paginateThreads } from '../clients/appServer/protocol/appServerPagination';
import {
  type AppServerBinding,
  type AppServerConnectionContext,
  AppServerErrorCode,
  AppServerErrorStyle,
  AppServerNotificationMethod,
  type AppServerOperation,
  type AppServerParams,
  type AppServerResult,
  AppServerRpcError,
} from '../clients/appServer/protocol/appServerProtocol';
import { codexInitializeResult, codexModel, codexThread, codexThreadOpen, codexTurn, CodexTurnStatus } from '../clients/appServer/protocol/appServerWire';
import { ExternalApprovalSessionScope } from '../openclaw/permissions/externalApprovalSessionScope';
import { ChromeAppServerLiveProjection } from './chromeAppServerLiveProjection';
import { toAppServerMetadata, toAppServerThread, toChromeDisplay } from './chromeAppServerProjection';
import { ChromeAppServerMethod, ChromeAppServerNotificationMethod, chromeWebLaunchMethods, wrapChromeWebLaunchOperation } from './chromeAppServerProtocol';
import type {
  ChromeExtensionChatApi,
  ChromeExtensionMessage,
  ChromeExtensionPageContext,
  ChromeExtensionThread,
  ChromeExtensionTurnState,
} from './chromeAppServerTypes';
import {
  ChromeBrowserConnectionUnavailableError,
  type ChromeBrowserTarget,
  ChromeBrowserTargetUnavailableError,
  ChromeBrowserTurns,
  isChromeBrowserConnectionUnavailable,
  isEmptyChromeTabList,
  requestChromeBrowserAction,
} from './chromeBrowserTurns';
import { ChromeDeliveryOpenError } from './chromeExtensionDelivery';
import { readThreadImage } from './chromeExtensionImage';
import type { ChromeWebLaunchService } from './chromeWebLaunchService';
import { type ChromeWorkspaceScope,ChromeWorkspaceSelections } from './chromeWorkspaceSelections';

const POLL_INTERVAL_MS = 500;
const FULL_SNAPSHOT_POLL_INTERVAL = 20;
const TERMINAL_SETTLE_POLLS = 3;
const TERMINAL_MAX_POLLS = 20;
const MAX_LOADED_THREADS = 32;
const MAX_OBSERVED_TURNS = 256;
const CHROME_BACKGROUND_CLIENT = 'browser-web-launch-background';
const HubPhase = { Active: 'active', Paused: 'paused', Stopped: 'stopped' } as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const messageFingerprint = (messages: ChromeExtensionMessage[]): string =>
  createHash('sha256').update(JSON.stringify(messages)).digest('hex');

const hasFinalAssistantAfterLastUser = (messages: ChromeExtensionMessage[]): boolean => {
  const lastUserIndex = messages.findLastIndex(
    message => message.role === 'user' && !message.pendingInput,
  );
  return messages
    .slice(lastUserIndex + 1)
    .some(message => {
      if (
        message.role !== 'assistant' ||
        message.display?.phase === 'commentary' ||
        message.display?.sourceSegmentId ||
        message.display?.nativeFailure ||
        message.display?.stopReason
      ) return false;
      return Boolean(message.text.trim()) || getChromeAssistantDeliverables(message.rawMessage).length > 0;
    });
};

interface ChromePeer {
  context: AppServerConnectionContext;
  controller: AbortController;
  subscriptions: Set<string>;
  generation: number;
  models: Map<string, string>;
  subscriptionTokens: Map<string, symbol>;
  unloadTokens: Map<string, symbol>;
  approvals: Map<string, { controller: AbortController; scope: ExternalApprovalSessionScope }>;
  opening: number;
  browserRelay?: boolean;
  workspaceSelections: ChromeWorkspaceSelections;
}

/** Chrome domain observations outlive a socket; disconnect only detaches that viewer. */
export class ChromeAppServerHub {
  private phase: (typeof HubPhase)[keyof typeof HubPhase] = HubPhase.Stopped;
  // Full stop retires pending requests; pause only retires in-flight observers.
  private generation = 0;
  private observationEpoch = 0;
  private chromePairingPromise: Promise<{ pairingString: string }> | null = null;
  private readonly peers = new Set<ChromePeer>();
  private readonly streamSubscriptions = new Map<string, Promise<() => void>>();
  private readonly projections = new Map<string, ChromeAppServerLiveProjection>();
  private readonly pendingTurns = new Map<string, { threadId: string; leases: Set<symbol> }>();
  private readonly pendingStartResponses = new Map<string, symbol>();
  private readonly observedStatuses = new Map<string, string>();
  private readonly browserTurns = new ChromeBrowserTurns();
  private readonly pollStates = new Map<
    string,
    {
      threadId: string;
      errors: number;
      baselineFingerprint: string;
      missing: number;
      paused: boolean;
      poll: () => void;
      polls: number;
      runtimeConfirmedActive: boolean;
      terminal: number;
      timer: NodeJS.Timeout | null;
      turnId: string;
    }
  >();

  constructor(
    private readonly api: ChromeExtensionChatApi,
    _appVersion: string,
    private readonly createChromePairing?: () => Promise<{ pairingString: string }>,
    private readonly webLaunch?: ChromeWebLaunchService,
    private readonly home = process.cwd(),
  ) {}

  resolveBrowserTurn(run: BrowserExecutionRun) {
    return this.browserTurns.resolve(run);
  }

  revokeBrowserTurns(): void {
    this.browserTurns.clear();
  }

  hasConnectedBrowserRelay(): boolean {
    for (const peer of this.peers) {
      if (peer.browserRelay === true && !peer.context.isClosed()) return true;
    }
    return false;
  }

  async claimDesktopBrowser(
    threadId: string,
    signal: AbortSignal,
    createDailyTarget: () => ChromeBrowserTarget,
  ): Promise<ChromeBrowserTarget | undefined> {
    signal.throwIfAborted();
    const peers = [...this.peers].filter(peer => peer.browserRelay === true && !peer.context.isClosed());
    if (!peers.length) return undefined;
    if (peers.length > 1) throw new Error('More than one Chrome profile is connected. Leave one profile connected.');
    const [peer] = peers;
    const request = peer.context.request;
    const disconnected = () => peer.context.isClosed() || peer.browserRelay !== true;
    const assertCurrent = () => {
      this.assertPeerActive(peer);
      if (peer.browserRelay !== true) throw new Error('The Chrome extension connection changed.');
    };
    assertCurrent();
    signal.throwIfAborted();
    if (!request) throw new Error('The Chrome extension cannot receive browser actions.');
    let response: unknown;
    try {
      response = await request(ChromeAppServerMethod.BrowserClaim, { threadId }, {
        signal, timeoutMs: 10_000,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (disconnected()) return undefined;
      throw error;
    }
    if (!isRecord(response) || response.ok !== true || typeof response.grant !== 'string') {
      signal.throwIfAborted();
      if (isChromeBrowserConnectionUnavailable(response))
        return undefined;
      throw new Error(isRecord(response) && typeof response.error === 'string'
        ? response.error
        : 'Unable to select a shared Chrome tab.');
    }
    const grant = response.grant;
    const close = async () => {
      if (!peer.context.isClosed())
        await request(ChromeAppServerMethod.BrowserRelease, { threadId, grant }, { timeoutMs: 5_000 });
    };
    if (signal.aborted || disconnected()) {
      await close().catch(() => {});
      signal.throwIfAborted();
      return undefined;
    }
    let pageRequestSent = false;
    let pageRequestsInFlight = 0;
    let dailyTarget: ChromeBrowserTarget | undefined;
    return {
      execute: async (command, operationSignal) => {
        const executeDaily = () => {
          operationSignal.throwIfAborted();
          dailyTarget ??= createDailyTarget();
          return dailyTarget.execute(command, operationSignal);
        };
        if (dailyTarget || (!pageRequestSent && !pageRequestsInFlight && disconnected())) {
          return executeDaily();
        }
        let dispatchedPage = false;
        try {
          const result = await requestChromeBrowserAction(
            request, { threadId, grant, command }, operationSignal, assertCurrent,
            () => {
              if (command.action === 'status') return;
              dispatchedPage = true;
              pageRequestsInFlight += 1;
            },
          );
          pageRequestSent ||= dispatchedPage && !(command.action === 'tabs' && isEmptyChromeTabList(result));
          return result;
        } catch (error) {
          if (error instanceof ChromeBrowserTargetUnavailableError) throw error;
          if (!(error instanceof ChromeBrowserConnectionUnavailableError)) {
            pageRequestSent ||= dispatchedPage;
            throw error;
          }
          // The extension explicitly rejected this request before touching the page.
          // A previous or concurrent page request may still have used the grant.
          if (pageRequestSent || pageRequestsInFlight > Number(dispatchedPage)) throw error;
          return executeDaily();
        } finally {
          if (dispatchedPage) pageRequestsInFlight -= 1;
        }
      },
      close: async () => {
        await Promise.all([close(), dailyTarget?.close?.()]);
      },
    };
  }

  connect(context: AppServerConnectionContext): AppServerBinding {
    if (this.phase !== HubPhase.Active) throw new Error('Chrome app-server is not active.');
    const peer: ChromePeer = {
      context, controller: new AbortController(), subscriptions: new Set(), generation: this.generation,
      models: new Map(), subscriptionTokens: new Map(),
      unloadTokens: new Map(), approvals: new Map(),
      opening: 0, workspaceSelections: new ChromeWorkspaceSelections(),
    };
    this.peers.add(peer);
    const operation =
      (run: AppServerOperation): AppServerOperation =>
      params => {
        this.assertPeerActive(peer);
        return run(params);
      };
    const webLaunchOperations = this.webLaunch?.getOperations();
    return {
      initialization: {
        result: { ...codexInitializeResult(this.home), chrome: { literalTextInput: true } },
        requireInitializedNotification: true,
        executeNotifications: false,
        errorStyle: AppServerErrorStyle.Codex,
      },
      threads: {
        start: operation(params => this.withOpening(peer, undefined, () => this.startThread(peer, params))),
        resume: operation(params => this.withOpening(peer, this.threadId(params), () => this.resumeThread(peer, params))),
        list: operation(params => this.listThreads(peer, params)),
        read: operation(params => this.readThread(peer, params)),
        unsubscribe: operation(params => this.unsubscribeThread(peer, params)),
        loadedList: operation(params => paginateIds(this.loadedIds(), params, 'chrome-loaded', id => id)),
        turnsList: operation(async params => paginateCodexHistoryTurns(await this.history(this.threadId(params)), params)),
        itemsList: operation(async params => paginateCodexHistoryItems(await this.history(this.threadId(params)), params)),
        setName: operation(params => this.setName(peer, params)),
      },
      models: { list: operation(params => this.listModels(peer, params)) },
      turns: {
        start: operation(params => this.startTurn(peer, params)),
        interrupt: operation(params => this.interruptTurn(peer, params)),
      },
      extensions: {
        [ChromeAppServerMethod.WorkspaceSelect]: operation(params => this.selectWorkspace(peer, params)),
        [ChromeAppServerMethod.ThreadWorkspaceSet]: operation(params => this.setThreadWorkspace(peer, params)),
        [ChromeAppServerMethod.QuestionsList]: operation(params => this.listQuestions(peer, params)),
        [ChromeAppServerMethod.QuestionsRespond]: operation(params => this.respondQuestion(peer, params)),
        [ChromeAppServerMethod.ComposerOptions]: operation(params => this.composerOptions(peer, params)),
        [ChromeAppServerMethod.ComposerCatalog]: operation(params => this.composerCatalog(peer, params)),
        [ChromeAppServerMethod.ThreadCompact]: operation(params => this.startCompaction(peer, params)),
        [ChromeAppServerMethod.ThreadCompactionStatus]: operation(params => this.readCompaction(peer, params)),
        [ChromeAppServerMethod.ThreadImage]: operation(params => this.readImage(peer, params)),
        [ChromeAppServerMethod.ThreadOpenDelivery]: operation(params => this.openDelivery(peer, params)),
        [ChromeAppServerMethod.ThreadOpenMessageFile]: operation(params => this.openMessageFile(peer, params)),
        [ChromeAppServerMethod.ChromePair]: operation(params => this.pairBrowser(peer, params)),
        [ChromeAppServerMethod.BrowserRegister]: operation(params => {
          if (peer.context.getClientName?.() !== CHROME_BACKGROUND_CLIENT ||
            !peer.context.request || typeof params.connected !== 'boolean')
            invalidParams('The Chrome background peer must report its authenticated relay state.');
          peer.browserRelay = params.connected;
          return {};
        }),
        ...Object.fromEntries(chromeWebLaunchMethods.flatMap(method => {
          const run = webLaunchOperations?.[method];
          return run ? [[method, wrapChromeWebLaunchOperation(operation(run))]] : [];
        })),
      },
      onDisconnect: () => this.detach(peer),
    };
  }

  private canObserve(generation: number): boolean {
    // A detached viewer can leave an accepted run under background observation.
    return generation === this.generation && this.phase !== HubPhase.Stopped;
  }

  private assertPeerActive(peer: ChromePeer): void {
    if (
      this.phase !== HubPhase.Active ||
      peer.generation !== this.generation ||
      !this.peers.has(peer) ||
      peer.context.isClosed()
    )
      throw new Error('Connection closed.');
  }

  private threadId(params: AppServerParams): string {
    const id = optionalString(params, 'threadId');
    if (!id) invalidParams('threadId is required.');
    return id;
  }

  private chromeParams(params: AppServerParams): AppServerParams {
    if (params.chrome == null) return {};
    if (!isRecord(params.chrome)) invalidParams('chrome must be an object.');
    return params.chrome;
  }

  private rejectOverrides(params: AppServerParams, keys: readonly string[]): void {
    if (keys.some(key => params[key] != null)) invalidParams('Execution settings are managed in the desktop app.');
  }

  private validateThreadSettings(params: AppServerParams): void {
    this.rejectOverrides(params, ['serviceTier', 'approvalPolicy', 'sandbox', 'modelProvider', 'profile',
      'baseInstructions', 'developerInstructions', 'compactPrompt', 'includeApplyPatchTool', 'dynamicTools',
      'personality', 'collaborationMode', 'approvalsReviewer', 'serviceName', 'sessionStartSource', 'threadSource', 'title']);
    if (optionalBoolean(params, 'ephemeral')) invalidParams('Ephemeral threads are unavailable.');
    if (params.historyMode != null && params.historyMode !== 'legacy') invalidParams('Unsupported historyMode.');
    if (params.config != null && (!isRecord(params.config) || Object.keys(params.config).length))
      invalidParams('Execution settings are managed in the desktop app.');
  }

  private unsupported(method: string): never {
    throw new AppServerRpcError(AppServerErrorCode.MethodNotFound, `${method} is unavailable.`);
  }

  private loadedIds(): string[] {
    return [...new Set([
      ...[...this.peers].flatMap(peer => peer.context.isClosed() ? [] : [...peer.subscriptions]),
      ...[...this.pollStates.values()].map(state => state.threadId),
      ...[...this.pendingTurns.values()].map(state => state.threadId),
    ])].sort();
  }

  private pollKey(threadId: string, turnId: string): string {
    return JSON.stringify([threadId, turnId]);
  }

  private reservePollSlot(threadId: string, turnId: string): () => void {
    const key = this.pollKey(threadId, turnId);
    if (this.pollStates.has(key)) return () => {};
    let pending = this.pendingTurns.get(key);
    if (!pending) {
      if (this.pollStates.size + this.pendingTurns.size >= MAX_OBSERVED_TURNS)
        invalidParams('Too many chrome turns are still under observation.');
      pending = { threadId, leases: new Set() };
      this.pendingTurns.set(key, pending);
    }
    const lease = Symbol();
    pending.leases.add(lease);
    return () => {
      if (this.pendingTurns.get(key) !== pending) return;
      pending.leases.delete(lease);
      if (!pending.leases.size) this.pendingTurns.delete(key);
    };
  }

  private publishStatus(threadId: string, status: AppServerResult, generation: number): void {
    const fingerprint = JSON.stringify(status);
    if (this.observedStatuses.get(threadId) === fingerprint) return;
    this.observedStatuses.set(threadId, fingerprint);
    this.broadcast(AppServerNotificationMethod.ThreadStatusChanged, { threadId, status }, threadId, generation);
  }

  /** A thread observation is never evidence that an execution has settled. */
  private async publishObservedStatus(threadId: string, generation: number, valid: () => boolean, expectedTurnId?: string): Promise<void> {
    const current = await this.api.getTurnState(threadId);
    if (!valid() || (expectedTurnId && current && current.id !== expectedTurnId)) return;
    if (current && !current.executionSettled) {
      this.publishStatus(threadId, current.status === 'inProgress'
        ? { type: 'active', activeFlags: [] } : { type: 'systemError' }, generation);
      return;
    }
    const runtime = await this.api.getThreadRuntimeStatus(threadId);
    if (!valid()) return;
    const after = await this.api.getTurnState(threadId);
    if (!valid() || (expectedTurnId && after && after.id !== expectedTurnId)) return;
    if (after && !after.executionSettled) {
      this.publishStatus(threadId, after.status === 'inProgress'
        ? { type: 'active', activeFlags: [] } : { type: 'systemError' }, generation);
    } else if (runtime.known) {
      this.publishStatus(threadId, runtime.running ? { type: 'active', activeFlags: [] } : { type: 'idle' }, generation);
    }
  }

  private selectedThread(peer: ChromePeer, thread: ChromeExtensionThread): ChromeExtensionThread {
    const modelRef = peer.models.get(thread.id);
    return modelRef ? { ...thread, modelRef } : thread;
  }

  private async withOpening(peer: ChromePeer, threadId: string | undefined, run: () => Promise<AppServerResult>): Promise<AppServerResult> {
    const reserved = !threadId || !peer.subscriptions.has(threadId);
    if (reserved && peer.subscriptions.size + peer.opening >= MAX_LOADED_THREADS)
      invalidParams(`This connection can load at most ${MAX_LOADED_THREADS} threads.`);
    if (reserved) peer.opening += 1;
    try { return await run(); }
    finally { if (reserved) peer.opening -= 1; }
  }

  private deliver(peer: ChromePeer, method: string, params: AppServerParams): void {
    try {
      peer.context.notify(method, params);
    } catch {
      this.detach(peer);
      try { peer.context.fail?.(new Error('Chrome app-server output failed.')); } catch { /* retired */ }
    }
  }

  private afterResponse(run: () => void, generation = this.generation): void {
    setImmediate(() => {
      if (this.canObserve(generation)) run();
    });
  }

  private projection(threadId: string): ChromeAppServerLiveProjection {
    let projection = this.projections.get(threadId);
    if (!projection) {
      const generation = this.generation;
      projection = new ChromeAppServerLiveProjection(threadId,
        (method, params) => this.broadcast(method, params, threadId, generation),
        error => {
          for (const peer of [...this.peers]) if (peer.subscriptions.has(threadId)) {
            this.detach(peer);
            try { peer.context.fail?.(error); } catch { /* retired */ }
          }
        });
      this.projections.set(threadId, projection);
    }
    return projection;
  }

  private async history(threadId: string) {
    await this.requireThread(threadId);
    if (!this.api.getHistory) return this.unsupported('thread/turns/list');
    const history = await this.api.getHistory(threadId);
    if (history.threadId !== threadId) throw new Error('The history thread identity changed.');
    await this.requireThread(threadId);
    return projectCodexHistory(history);
  }

  private async listModels(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    optionalBoolean(params, 'includeHidden');
    if (!this.api.getModels) return this.unsupported('model/list');
    const models = await this.api.getModels();
    this.assertPeerActive(peer);
    const page = paginateIds(models, params, 'chrome-models', model => model.id);
    return { ...page, data: page.data.map(codexModel) };
  }

  private async setName(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    const threadId = this.threadId(params);
    const name = optionalString(params, 'name');
    if (!name?.trim() || name.trim().length > 500) invalidParams('name must contain 1 to 500 characters.');
    if (!this.api.setThreadName) return this.unsupported('thread/name/set');
    const thread = this.api.setThreadName(threadId, name);
    this.afterResponse(() => {
      this.broadcast(AppServerNotificationMethod.ThreadNameUpdated,
        { threadId, threadName: thread.title }, threadId, peer.generation);
      if (this.peers.has(peer) && !peer.subscriptions.has(threadId))
        this.deliver(peer, AppServerNotificationMethod.ThreadNameUpdated, { threadId, threadName: thread.title });
    }, peer.generation);
    return {};
  }

  private detach(peer: ChromePeer): void {
    this.peers.delete(peer);
    peer.controller.abort();
    peer.workspaceSelections.clear();
    for (const approval of peer.approvals.values()) {
      approval.controller.abort();
      approval.scope.close();
    }
    peer.approvals.clear();
    const threads = [...peer.subscriptions];
    peer.subscriptions.clear();
    peer.subscriptionTokens.clear();
    peer.unloadTokens.clear();
    peer.models.clear();
    for (const threadId of threads) this.releaseStream(threadId);
  }

  async stop(options: { preserveActiveTurns?: boolean } = {}): Promise<void> {
    const preserve = options.preserveActiveTurns === true && this.phase !== HubPhase.Stopped;
    this.phase = preserve ? HubPhase.Paused : HubPhase.Stopped;
    this.observationEpoch += 1;
    if (!preserve) this.generation += 1;
    for (const peer of [...this.peers]) this.detach(peer);
    const streams = [...this.streamSubscriptions.values()];
    this.streamSubscriptions.clear();
    for (const state of this.pollStates.values()) {
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      state.paused = true;
    }
    if (!preserve) {
      this.pollStates.clear();
      this.pendingTurns.clear();
      this.pendingStartResponses.clear();
      this.observedStatuses.clear();
      for (const projection of this.projections.values()) projection.clear();
      this.projections.clear();
    }
    if (!preserve) this.webLaunch?.close();
    await Promise.all(
      streams.map(stream =>
        stream.then(
          dispose => dispose(),
          (): void => {},
        ),
      ),
    );
  }

  activate(): void {
    if (this.phase === HubPhase.Active) return;
    this.phase = HubPhase.Active;
    for (const state of this.pollStates.values()) {
      state.paused = false;
      state.poll();
    }
  }

  notifyWebLaunchChanged(): void {
    if (this.phase !== HubPhase.Active) return;
    for (const peer of this.peers) if (peer.generation === this.generation && !peer.context.isClosed()) {
      this.deliver(peer, ChromeAppServerNotificationMethod.WebLaunchChanged, {});
    }
  }

  private broadcast(
    method: string,
    params: AppServerParams,
    threadId: string,
    generation: number,
  ): void {
    if (this.phase !== HubPhase.Active || generation !== this.generation) return;
    for (const peer of this.peers) {
      if (
        peer.generation === generation &&
        !peer.context.isClosed() &&
        peer.subscriptions.has(threadId)
      )
        this.deliver(peer, method, params);
    }
  }

  private async subscribeStream(peer: ChromePeer, threadId: string): Promise<void> {
    this.assertPeerActive(peer);
    const epoch = this.observationEpoch;
    const subscriptions = peer.subscriptions;
    if (!subscriptions.has(threadId) && subscriptions.size >= MAX_LOADED_THREADS)
      invalidParams(`This connection can load at most ${MAX_LOADED_THREADS} threads.`);
    const token = peer.subscriptionTokens.get(threadId) ?? Symbol();
    peer.subscriptionTokens.set(threadId, token);
    peer.unloadTokens.delete(threadId);
    subscriptions.add(threadId);

    let stream = this.streamSubscriptions.get(threadId);
    if (!stream) {
      stream = (async () => {
        const dispose = await this.api.subscribeThreadEvents(threadId, event => {
          if (epoch === this.observationEpoch) {
            this.broadcast(
              ChromeAppServerNotificationMethod.ThreadStream,
              { threadId, ...event },
              threadId,
              peer.generation,
            );
            this.projection(threadId).accept(event);
          }
        }, activeTurn => {
          if (epoch === this.observationEpoch && stream && this.streamSubscriptions.get(threadId) === stream) {
            this.broadcast(
              ChromeAppServerNotificationMethod.ThreadUpdated,
              { threadId, historyChanged: true, ...(activeTurn ? { activeTurn } : {}) },
              threadId, peer.generation,
            );
          }
        });
        try {
          const disposeQuestions = await this.api.subscribeQuestions?.(threadId, () => {
            if (epoch === this.observationEpoch)
              this.broadcast(ChromeAppServerNotificationMethod.QuestionsChanged, { threadId }, threadId, peer.generation);
          });
          return () => { dispose(); disposeQuestions?.(); };
        } catch (error) {
          dispose();
          throw error;
        }
      })();
      this.streamSubscriptions.set(threadId, stream);
    }
    try {
      await stream;
    } catch (error) {
      if (this.streamSubscriptions.get(threadId) === stream)
        this.streamSubscriptions.delete(threadId);
      if (peer.subscriptionTokens.get(threadId) === token) {
        subscriptions.delete(threadId);
        peer.subscriptionTokens.delete(threadId);
      }
      throw error;
    }
    if (
      peer.context.isClosed() ||
      !this.peers.has(peer) ||
      !this.canObserve(peer.generation) ||
      epoch !== this.observationEpoch ||
      peer.subscriptionTokens.get(threadId) !== token || !subscriptions.has(threadId)
    ) {
      if (peer.subscriptionTokens.get(threadId) === token) {
        subscriptions.delete(threadId);
        peer.subscriptionTokens.delete(threadId);
      }
      this.releaseStream(threadId);
      throw new Error('Connection closed.');
    }
  }

  private releaseStream(threadId: string): void {
    const stream = this.streamSubscriptions.get(threadId);
    if (!stream) return;
    void stream.then(
      dispose => {
        if (this.streamSubscriptions.get(threadId) !== stream) return;
        if (
          [...this.peers].some(peer => !peer.context.isClosed() && peer.subscriptions.has(threadId))
        )
          return;
        this.streamSubscriptions.delete(threadId);
        dispose();
      },
      () => {},
    );
  }

  private async requireThread(threadId: string) {
    if (this.api.getThread) return this.api.getThread(threadId);
    const thread = (await this.api.listSessions()).find(candidate => candidate.id === threadId);
    if (!thread) throw new Error('Thread not found.');
    return thread;
  }

  private async pairBrowser(
    _peer: ChromePeer,
    _params: AppServerParams,
  ): Promise<AppServerResult> {
    if (!this.createChromePairing) throw new Error('Chrome extension pairing is unavailable.');
    try {
      if (!this.chromePairingPromise) {
        this.chromePairingPromise = this.createChromePairing().finally(() => {
          this.chromePairingPromise = null;
        });
      }
      const { pairingString } = await this.chromePairingPromise;
      return { pairingString };
    } catch {
      // Pairing/CLI errors can carry credential-bearing output.
      throw new Error('Chrome extension pairing is unavailable.');
    }
  }

  private async listThreads(_peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    // Older side panels rely on the list to retain their selected draft.
    const chrome = this.chromeParams(params);
    const excludePendingFirstSend = optionalBoolean(chrome, 'excludePendingFirstSend');
    const selectedThreadId = optionalString(chrome, 'selectedThreadId');
    const threads = await this.api.listSessions({ excludePendingFirstSend });
    this.assertPeerActive(_peer);
    const metadata = threads.map(thread => toAppServerMetadata(this.selectedThread(_peer, thread)));
    const page = paginateThreads(
      metadata,
      params,
      excludePendingFirstSend ? 'chrome-exclude-pending-first-send' : undefined,
    );
    const loaded = new Set(this.loadedIds());
    const present = (entry: (typeof metadata)[number]) => codexThread(entry, loaded.has(entry.id));
    const selection = selectedThreadId ? metadata.find(entry => entry.id === selectedThreadId) : undefined;
    return {
      ...page,
      data: page.data.map(present),
      ...(selectedThreadId ? { chrome: { selectedThread: selection ? present(selection) : null } } : {}),
    };
  }

  private async readImage(_peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    const threadId = typeof params.threadId === 'string' ? params.threadId : '';
    const source = typeof params.source === 'string' ? params.source : '';
    const thread = await this.requireThread(threadId);
    if (/^media:/i.test(source) || source.startsWith('/api/chat/media/outgoing/')) {
      if (!this.api.readManagedImage) throw new Error('Gateway image reader is unavailable.');
      const dataUrl = await this.api.readManagedImage(threadId, source);
      await this.requireThread(threadId);
      return { dataUrl };
    }
    const messages = await this.api.getMessages(threadId);
    const dataUrl = await readThreadImage(source, thread.cwd, messages);
    await this.requireThread(threadId);
    return { dataUrl };
  }

  private async openDelivery(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    const threadId = this.threadId(params);
    const source = optionalString(params, 'source');
    const sourceId = optionalString(params, 'sourceId');
    if (!source || source.length > 4096 || /[\x00-\x1f\x7f]/u.test(source)) {
      invalidParams('Invalid delivery reference.');
    }
    if (sourceId !== undefined && (!sourceId.trim() || sourceId.length > 512 || /[\x00-\x1f\x7f]/u.test(sourceId))) {
      invalidParams('Invalid delivery message identity.');
    }
    try {
      if (!this.api.openDelivery) throw new Error('Delivery opening unavailable.');
      const assertCurrent = this.subscriptionScope(peer, threadId, 'Subscribe to the conversation before opening its deliveries.');
      await this.api.openDelivery(threadId, source, assertCurrent, sourceId);
      return { opened: true };
    } catch (error) {
      // Native file and Gateway failures can include local paths or transport details.
      const stage = error instanceof ChromeDeliveryOpenError ? error.stage : 'request';
      console.warn(`[ChromeDelivery] Attachment open failed ${JSON.stringify({ stage })}`);
      throw new Error('Unable to open this delivery.');
    }
  }

  private async openMessageFile(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    const threadId = this.threadId(params);
    const { link } = params;
    if (!isMessageFileLinkTarget(link)) invalidParams('Invalid message file link.');
    try {
      if (!this.api.openMessageFile) throw new Error('Message file opening unavailable.');
      const assertCurrent = this.subscriptionScope(peer, threadId, 'Subscribe to the conversation before opening its file links.');
      await this.api.openMessageFile(threadId, link, assertCurrent);
      return { opened: true };
    } catch {
      throw new Error('Unable to open this message file.');
    }
  }

  private async readThread(peer: ChromePeer, params: AppServerParams, forceFullSnapshot = true): Promise<AppServerResult> {
    const threadId = this.threadId(params);
    const thread = this.selectedThread(peer, await this.requireThread(threadId));
    this.assertPeerActive(peer);
    const includeTurns = optionalBoolean(params, 'includeTurns') ?? false;
    const chrome = this.chromeParams(params);
    const messages =
      optionalBoolean(chrome, 'includeDisplay') === true
        ? await this.api.getMessages(threadId, { forceFullSnapshot })
        : undefined;
    this.assertPeerActive(peer);
    const turnId = optionalString(chrome, 'turnId');
    const activeTurn = await this.api.getTurnState(threadId, turnId);
    this.assertPeerActive(peer);
    const projected = toAppServerThread(thread, messages, activeTurn, this.loadedIds().includes(threadId));
    if (includeTurns) {
      const history = await this.history(threadId);
      this.assertPeerActive(peer);
      assertCodexHistoryFullSize(history.turns);
      projected.turns = history.turns;
    }
    return { thread: projected };
  }

  private async startThread(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    this.validateThreadSettings(params);
    if (peer.subscriptions.size >= MAX_LOADED_THREADS)
      invalidParams(`This connection can load at most ${MAX_LOADED_THREADS} threads.`);
    const chrome = this.chromeParams(params);
    const title = optionalString(chrome, 'title');
    const model = optionalString(params, 'model');
    const requestedCwd = optionalString(params, 'cwd');
    const selectionToken = optionalString(chrome, 'workspaceSelectionToken');
    let cwd = requestedCwd;
    let selectedWorkspace: { assertCurrent: () => void } | undefined;
    if (selectionToken !== undefined) {
      const scope = this.workspaceScope(peer, { draftId: chrome.draftId });
      cwd = peer.workspaceSelections.consume(selectionToken, scope);
      if (requestedCwd !== undefined && requestedCwd !== cwd) invalidParams('The selected folder changed.');
      selectedWorkspace = { assertCurrent: () => this.assertPeerActive(peer) };
    }
    const thread = await this.api.startThread(title, { model, cwd, ...(selectedWorkspace ? { selectedWorkspace } : {}) });
    this.assertPeerActive(peer);
    const result = await this.openResult(peer, thread);
    await this.subscribeStream(peer, thread.id);
    this.afterResponse(() => this.broadcast(AppServerNotificationMethod.ThreadStarted,
      { thread: result.thread }, thread.id, peer.generation), peer.generation);
    const token = peer.subscriptionTokens.get(thread.id);
    this.afterResponse(() => {
      void this.publishObservedStatus(thread.id, peer.generation, () => this.canObserve(peer.generation) &&
        this.peers.has(peer) && peer.subscriptionTokens.get(thread.id) === token).catch(() => {});
    }, peer.generation);
    return result;
  }

  private async openResult(peer: ChromePeer, thread: ChromeExtensionThread): Promise<AppServerResult> {
    let selected = this.selectedThread(peer, thread);
    if (!selected.modelRef) {
      if (!this.api.getModels) return this.unsupported('model/list');
      const model = (await this.api.getModels()).find(candidate => candidate.isDefault);
      this.assertPeerActive(peer);
      if (!model) throw new Error('The selected model is unavailable.');
      selected = { ...selected, modelRef: model.id };
    }
    return {
      ...codexThreadOpen(toAppServerMetadata(selected), toAppServerMetadata(selected),
        this.api.supportsClientApprovals === true && Boolean(peer.context.request)),
      thread: toAppServerThread(selected, undefined, null, true),
    };
  }

  private async resumeThread(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    this.validateThreadSettings(params);
    const threadId = this.threadId(params);
    const thread = await this.requireThread(threadId);
    this.assertPeerActive(peer);
    const cwd = optionalString(params, 'cwd');
    if (cwd !== undefined && (process.platform === 'win32' ? cwd.toLowerCase() !== thread.cwd.toLowerCase() : cwd !== thread.cwd))
      invalidParams('A resumed conversation cannot change its task directory.');
    const model = optionalString(params, 'model');
    if (model !== undefined) {
      const active = await this.api.getTurnState(threadId);
      this.assertPeerActive(peer);
      if (model !== thread.modelRef && active && !active.executionSettled)
        invalidParams('An active or unconfirmed thread cannot change its model.');
      if (!this.api.getModels || !(await this.api.getModels()).some(candidate => candidate.id === model))
        invalidParams('The selected model is unavailable.');
      this.assertPeerActive(peer);
      peer.models.set(threadId, model);
    }
    const result = await this.openResult(peer, thread);
    // A retained Gateway cursor advances against the authenticated native history.
    // A cache miss or native reset still falls back to a full snapshot.
    const read = await this.readThread(peer, {
      threadId, includeTurns: !(optionalBoolean(params, 'excludeTurns') ?? false), chrome: this.chromeParams(params),
    }, false);
    result.thread = read.thread;
    const activeTurn = ((read.thread as AppServerResult).chrome as { activeTurn?: ChromeExtensionTurnState }).activeTurn;
    const needsPoll = activeTurn && !activeTurn.executionSettled;
    const release = needsPoll ? this.reservePollSlot(threadId, activeTurn.id) : () => {};
    try {
      await this.subscribeStream(peer, threadId);
      const currentThread = await this.requireThread(threadId);
      this.assertPeerActive(peer);
      (result.thread as AppServerResult).status = codexThread(toAppServerMetadata(currentThread), true).status;
      if (needsPoll)
        this.afterResponse(() => this.startPollingTurn(threadId, activeTurn.id, '', peer.generation), peer.generation);
      const token = peer.subscriptionTokens.get(threadId);
      this.afterResponse(() => {
        void this.publishObservedStatus(threadId, peer.generation, () => this.canObserve(peer.generation) &&
          this.peers.has(peer) && peer.subscriptionTokens.get(threadId) === token).catch(() => {});
      }, peer.generation);
      return result;
    } catch (error) {
      release();
      throw error;
    }
  }

  private workspaceScope(peer: ChromePeer, params: AppServerParams): ChromeWorkspaceScope {
    const threadId = optionalString(params, 'threadId');
    const draftId = optionalString(params, 'draftId');
    if (Boolean(threadId) === Boolean(draftId)) invalidParams('Select a draft or conversation.');
    if (draftId && (draftId.length > 128 || !/^[A-Za-z0-9_-]+$/u.test(draftId)))
      invalidParams('Invalid draft identity.');
    if (!threadId) return { key: JSON.stringify(['draft', draftId]) };
    const expectedCwd = optionalString(params, 'expectedCwd');
    const subscription = peer.subscriptionTokens.get(threadId);
    if (!subscription || !peer.subscriptions.has(threadId)) invalidParams('Load this conversation before selecting its folder.');
    if (expectedCwd === undefined) invalidParams('expectedCwd is required.');
    return { key: JSON.stringify(['thread', threadId, expectedCwd]), subscription };
  }

  private async selectWorkspace(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    if (!this.api.selectWorkspace) return this.unsupported(ChromeAppServerMethod.WorkspaceSelect);
    const scope = this.workspaceScope(peer, params);
    const threadId = optionalString(params, 'threadId');
    const expectedCwd = optionalString(params, 'expectedCwd');
    const recentCwd = optionalString(params, 'recentCwd');
    const thread = threadId ? await this.requireThread(threadId) : undefined;
    const assertCurrent = () => {
      this.assertPeerActive(peer);
      if (threadId && (!peer.subscriptions.has(threadId) ||
        peer.subscriptionTokens.get(threadId) !== scope.subscription))
        throw new Error('The conversation changed during folder selection.');
    };
    assertCurrent();
    if (thread && thread.cwd !== expectedCwd) invalidParams('The conversation folder changed.');
    const options = thread ? { cwd: thread.cwd } : await this.api.getComposerOptions();
    assertCurrent();
    return peer.workspaceSelections.select(scope,
      () => this.api.selectWorkspace!({ defaultPath: options.cwd, recentCwd }), assertCurrent);
  }

  private async setThreadWorkspace(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    if (!this.api.setThreadWorkspace) return this.unsupported(ChromeAppServerMethod.ThreadWorkspaceSet);
    const scope = this.workspaceScope(peer, params);
    const threadId = this.threadId(params);
    const expectedCwd = optionalString(params, 'expectedCwd')!;
    const token = optionalString(params, 'selectionToken');
    if (!token) invalidParams('selectionToken is required.');
    const cwd = peer.workspaceSelections.consume(token, scope);
    await this.requireThread(threadId);
    const current = () => this.peers.has(peer) && !peer.context.isClosed() &&
      this.phase === HubPhase.Active && peer.generation === this.generation &&
      peer.subscriptions.has(threadId) && peer.subscriptionTokens.get(threadId) === scope.subscription;
    if (!current()) throw new Error('The conversation is no longer current.');
    const result = await this.api.setThreadWorkspace({ sessionId: threadId, expectedCwd, cwd }, current);
    this.assertPeerActive(peer);
    if (result.success) this.afterResponse(() => this.broadcast(
      ChromeAppServerNotificationMethod.ThreadWorkspaceChanged,
      { threadId, cwd: result.cwd }, threadId, peer.generation), peer.generation);
    return { ...result };
  }

  private async composerOptions(
    peer: ChromePeer,
    params: AppServerParams,
  ): Promise<AppServerResult> {
    const threadId = typeof params.threadId === 'string' ? params.threadId : undefined;
    const { pendingCompaction, ...options } = await this.api.getComposerOptions(threadId);
    if (!pendingCompaction || !threadId || !peer.subscriptions.has(threadId)) return options;
    this.assertPeerActive(peer);
    return { ...options, pendingCompaction };
  }

  private async composerCatalog(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    const threadId = params.threadId === undefined ? undefined : this.threadId(params);
    if (Object.keys(params).some(key => key !== 'threadId') ||
        (threadId !== undefined && (!threadId.trim() || /[\r\n\0]/u.test(threadId)))) {
      invalidParams('Invalid composer catalog scope.');
    }
    if (!this.api.getComposerCatalog) return this.unsupported(ChromeAppServerMethod.ComposerCatalog);
    const assertCurrent = threadId
      ? this.subscriptionScope(peer, threadId, 'Subscribe to the conversation before reading its catalog.')
      : () => this.assertPeerActive(peer);
    const commands = await this.api.getComposerCatalog(threadId, assertCurrent);
    assertCurrent();
    return { commands };
  }

  private compactionScope(peer: ChromePeer, params: AppServerParams) {
    if (Object.keys(params).some(key => key !== 'threadId' && key !== 'operationId'))
      invalidParams('Invalid thread compaction scope.');
    const threadId = this.threadId(params);
    const operationId = optionalString(params, 'operationId');
    if (!operationId || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu.test(operationId))
      invalidParams('Invalid compaction operationId.');
    return {
      threadId,
      operationId: operationId.toLowerCase(),
      assertCurrent: this.subscriptionScope(peer, threadId, 'Subscribe to the conversation before compacting its context.'),
    };
  }

  private async startCompaction(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    if (!this.api.compactThread) return this.unsupported(ChromeAppServerMethod.ThreadCompact);
    let prepared = false;
    try {
      const { threadId, operationId, assertCurrent } = this.compactionScope(peer, params);
      prepared = true;
      return { ...await this.api.compactThread(threadId, operationId, assertCurrent) };
    } catch (error) {
      if (prepared && (!isRecord(error) || error.requestSent !== false)) throw error;
      const code = error instanceof AppServerRpcError ? error.code : AppServerErrorCode.Internal;
      throw new AppServerRpcError(code, error instanceof Error ? error.message : 'Unable to start compaction.', {
        requestSent: false,
      });
    }
  }

  private async readCompaction(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    if (!this.api.readThreadCompaction) return this.unsupported(ChromeAppServerMethod.ThreadCompactionStatus);
    const { threadId, operationId, assertCurrent } = this.compactionScope(peer, params);
    const result = await this.api.readThreadCompaction(threadId, operationId, assertCurrent);
    assertCurrent();
    return { ...result };
  }

  private subscriptionScope(peer: ChromePeer, threadId: string, errorMessage: string): () => void {
    const token = peer.subscriptionTokens.get(threadId);
    const assertCurrent = () => {
      this.assertPeerActive(peer);
      if (!token || !peer.subscriptions.has(threadId) || peer.subscriptionTokens.get(threadId) !== token)
        invalidParams(errorMessage);
    };
    assertCurrent();
    return assertCurrent;
  }

  private async listQuestions(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    const threadId = this.threadId(params);
    const assertCurrent = this.subscriptionScope(peer, threadId, 'Subscribe to the conversation before reading or answering its questions.');
    if (!this.api.listQuestions) return this.unsupported(ChromeAppServerMethod.QuestionsList);
    const questions = await this.api.listQuestions(threadId, assertCurrent);
    assertCurrent();
    return { questions };
  }

  private async respondQuestion(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    const threadId = this.threadId(params);
    const assertCurrent = this.subscriptionScope(peer, threadId, 'Subscribe to the conversation before reading or answering its questions.');
    const requestId = optionalString(params, 'requestId');
    if (!requestId || requestId.length > 256) invalidParams('requestId is required.');
    if (params.behavior !== 'submit' && params.behavior !== 'cancel') invalidParams('Invalid question response.');
    if (!this.api.respondQuestion) return this.unsupported(ChromeAppServerMethod.QuestionsRespond);
    await this.api.respondQuestion(threadId, requestId, params.behavior === 'submit'
      ? { behavior: 'submit', answers: params.answers } : { behavior: 'cancel' }, assertCurrent);
    assertCurrent();
    return {};
  }

  private async unsubscribeThread(
    peer: ChromePeer,
    params: AppServerParams,
  ): Promise<AppServerResult> {
    const threadId = this.threadId(params);
    const subscriptions = peer.subscriptions;
    peer.subscriptionTokens.delete(threadId);
    peer.workspaceSelections.clear();
    peer.models.delete(threadId);
    const approval = peer.approvals.get(threadId);
    approval?.controller.abort();
    approval?.scope.close();
    peer.approvals.delete(threadId);
    const removed = threadId ? subscriptions?.delete(threadId) === true : false;
    if (threadId) this.releaseStream(threadId);
    if (removed) {
      const token = Symbol();
      peer.unloadTokens.set(threadId, token);
      this.afterResponse(() => {
        if (peer.unloadTokens.get(threadId) !== token) return;
        peer.unloadTokens.delete(threadId);
        const unloaded = () => this.peers.has(peer) && !peer.context.isClosed() &&
          !peer.subscriptions.has(threadId) && !this.loadedIds().includes(threadId);
        if (!unloaded()) return;
        this.observedStatuses.delete(threadId);
        this.deliver(peer, AppServerNotificationMethod.ThreadStatusChanged, { threadId, status: { type: 'notLoaded' } });
        if (unloaded()) this.deliver(peer, AppServerNotificationMethod.ThreadClosed, { threadId });
      }, peer.generation);
    }
    return { status: removed ? 'unsubscribed' : this.loadedIds().includes(threadId) ? 'notSubscribed' : 'notLoaded' };
  }

  private async startTurn(peer: ChromePeer, params: AppServerParams): Promise<AppServerResult> {
    const admission = { dispatchStarted: false };
    try {
      return await this.prepareAndStartTurn(peer, params, admission);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error('Unable to prepare the chrome turn.');
      if (!admission.dispatchStarted) Object.assign(failure, { requestSent: false });
      throw failure;
    }
  }

  private async prepareAndStartTurn(
    peer: ChromePeer,
    params: AppServerParams,
    admission: { dispatchStarted: boolean },
  ): Promise<AppServerResult> {
    const invalidInput = (message: string): never => {
      throw Object.assign(new AppServerRpcError(AppServerErrorCode.InvalidParams, message), { requestSent: false });
    };
    const chrome = this.chromeParams(params);
    this.rejectOverrides(params, ['effort', 'serviceTier', 'cwd', 'approvalPolicy', 'sandboxPolicy',
      'outputSchema', 'collaborationMode', 'personality', 'approvalsReviewer', 'toolOutput', 'disabledPluginIds',
      'serviceTierForTurn', 'parentTurnId', 'rootTurnId', 'clientUserMessageId', 'turnTrigger', 'summary',
      'message', 'modelRef', 'clientTurnId', 'attachments', 'pageContext', 'permissionMode',
      'interpretSlashCommands']);
    if (
      chrome.clientTurnId !== undefined &&
      (typeof chrome.clientTurnId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
          chrome.clientTurnId,
        ))
    ) {
      invalidInput('Invalid client turn identity.');
    }
    const threadId = this.threadId(params);
    const pageContext = isRecord(chrome.pageContext)
      ? (chrome.pageContext as ChromeExtensionPageContext)
      : undefined;
    if (chrome.pageContext != null && !isRecord(chrome.pageContext)) invalidInput('Invalid page context.');
    if (chrome.attachments !== undefined && !Array.isArray(chrome.attachments)) {
      invalidInput('Invalid attachment payload.');
    }
    const extraAttachments = chrome.attachments as CoworkAttachmentPayload[] | undefined;
    if (
      chrome.permissionMode !== undefined &&
      chrome.permissionMode !== 'ask' &&
      chrome.permissionMode !== 'auto' &&
      chrome.permissionMode !== 'full'
    ) {
      invalidInput('Invalid permission mode.');
    }
    const permissionMode = chrome.permissionMode as PermissionMode | undefined;
    if (chrome.interpretSlashCommands !== undefined && chrome.interpretSlashCommands !== false)
      invalidInput('Invalid slash command option.');
    const modelRef = optionalString(params, 'model') ?? peer.models.get(threadId);
    const clientTurnId = typeof chrome.clientTurnId === 'string' ? chrome.clientTurnId : randomUUID();
    const browserGrant = typeof chrome.browserGrant === 'string' &&
      /^[A-Za-z0-9_-]{16,256}$/u.test(chrome.browserGrant) ? chrome.browserGrant : undefined;
    const sourceThread = await this.requireThread(threadId);
    this.assertPeerActive(peer);
    const preparedInput = await prepareAppServerInput(params.input, {
      cwd: sourceThread.cwd,
      allowEmptyForAttachments: Boolean(extraAttachments?.length),
      signal: peer.controller.signal,
    });
    this.assertPeerActive(peer);
    const currentThread = await this.requireThread(threadId);
    this.assertPeerActive(peer);
    if (currentThread.cwd !== sourceThread.cwd)
      invalidInput('The conversation directory changed while preparing its input.');
    const message = preparedInput.message;
    if (message.length > 32_000) invalidInput('Turn text must contain at most 32000 characters.');
    const attachments = [...preparedInput.attachments, ...(extraAttachments ?? [])];
    let baselineMessages: ChromeExtensionMessage[];
    try {
      await this.requireThread(threadId);
      await this.subscribeStream(peer, threadId);
      baselineMessages = await this.api.getMessages(threadId);
      this.assertPeerActive(peer);
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
        requestSent: false,
      });
    }
    const startedAt = Date.now();
    const release = this.reservePollSlot(threadId, clientTurnId);
    const key = this.pollKey(threadId, clientTurnId);
    if (this.pendingStartResponses.has(key)) {
      release();
      invalidInput('This chrome turn is already awaiting admission.');
    }
    const responseToken = Symbol();
    this.pendingStartResponses.set(key, responseToken);
    const releaseResponse = () => {
      if (this.pendingStartResponses.get(key) === responseToken) this.pendingStartResponses.delete(key);
    };
    const projection = this.projection(threadId);
    projection.prepareTurn(clientTurnId, preparedInput.content, startedAt);
    let approval = peer.approvals.get(threadId);
    if (!approval) {
      const controller = new AbortController();
      approval = { controller, scope: new ExternalApprovalSessionScope(controller.signal) };
      peer.approvals.set(threadId, approval);
    }
    const subscriptionToken = peer.subscriptionTokens.get(threadId);
    const assertCurrent = () => {
      this.assertPeerActive(peer);
      if (approval.controller.signal.aborted || !peer.subscriptions.has(threadId) ||
        peer.subscriptionTokens.get(threadId) !== subscriptionToken)
        throw Object.assign(new Error('Browser send ownership changed before admission.'), { requestSent: false });
    };
    let turn;
    try {
      admission.dispatchStarted = true;
      turn = await this.api.sendMessage({
        clientTurnId, attachments, message, modelRef, pageContext, permissionMode, sessionId: threadId,
        expectedWorkspaceRoot: sourceThread.cwd,
      }, {
        assertCurrent,
        ...(browserGrant && peer.context.request ? {
          finalSyncAdmission: binding => {
            this.browserTurns.accept({
              binding,
              clientTurnId,
              threadId,
              grant: browserGrant,
              context: peer.context,
              assertCurrent,
              signal: approval.controller.signal,
            });
          },
          onNativeAccepted: binding => {
            this.browserTurns.confirmInitial(threadId, clientTurnId, binding);
          },
          onNativeSendAbandoned: async () => {
            this.browserTurns.settleThread(threadId, clientTurnId);
          },
          browserRetry: {
            prepareSuccessor: binding => this.browserTurns.prepareSuccessor(threadId, clientTurnId, binding),
            confirmSuccessor: nativeRunId => this.browserTurns.settleSuccessor(threadId, clientTurnId, nativeRunId, true),
            rejectSuccessor: nativeRunId => this.browserTurns.settleSuccessor(threadId, clientTurnId, nativeRunId, false),
          },
        } : {}),
        ...(chrome.interpretSlashCommands === false ? { interpretSlashCommands: false } : {}),
        ...(this.api.supportsClientApprovals === true && peer.context.request ? {
          automaticErrorRetry: true,
          approvals: { context: peer.context, signal: approval.controller.signal, scope: approval.scope },
        } : {}),
      });
      if (turn.sessionId !== threadId || turn.runId !== clientTurnId)
        throw new Error('The accepted turn identity changed.');
    } catch (error) {
      if (browserGrant) this.browserTurns.retireUnconfirmedInitial(threadId, clientTurnId);
      projection.discardTurn(clientTurnId);
      releaseResponse();
      if (!(error instanceof Error) || (error as Error & { requestSent?: boolean }).requestSent !== false)
        this.afterResponse(() => this.startPollingTurn(threadId, clientTurnId, '', peer.generation), peer.generation);
      else release();
      throw error;
    }
    if (modelRef !== undefined) peer.models.set(threadId, modelRef);
    const turnPayload = codexTurn(turn.runId, CodexTurnStatus.InProgress, { startedAt });
    const activeTurn: ChromeExtensionTurnState = {
      id: turn.runId, ...(turn.nativeRunId ? { nativeRunId: turn.nativeRunId } : {}),
      status: 'inProgress', executionSettled: false, startedAt,
    };
    this.afterResponse(() => {
      this.broadcast(AppServerNotificationMethod.TurnStarted,
        { threadId, turnId: turn.runId, turn: turnPayload }, threadId, peer.generation);
      projection.admitTurn(turn.runId);
      releaseResponse();
      this.startPollingTurn(threadId, turn.runId,
        messageFingerprint(baselineMessages.filter(message => !message.pendingInput)), peer.generation);
    }, peer.generation);
    return { turn: turnPayload, chrome: { activeTurn } };
  }

  private async interruptTurn(
    peer: ChromePeer,
    params: AppServerParams,
  ): Promise<AppServerResult> {
    const threadId = this.threadId(params);
    const turnId = optionalString(params, 'turnId');
    if (!turnId) invalidParams('turnId is required.');
    await this.requireThread(threadId);
    const current = await this.api.getTurnState(threadId);
    this.assertPeerActive(peer);
    if (!current || current.id !== turnId || current.executionSettled)
      throw new Error('The active turn has changed or is already settled.');
    const state = this.pollStates.get(this.pollKey(threadId, turnId));
    const release = this.reservePollSlot(threadId, turnId);
    try { await this.api.interruptThread(threadId, turnId); }
    catch (error) { release(); throw error; }
    if (!state) this.afterResponse(() => this.startPollingTurn(threadId, turnId, '', peer.generation), peer.generation);
    return {};
  }

  private startPollingTurn(
    threadId: string,
    turnId: string,
    baselineFingerprint: string,
    generation: number,
  ): void {
    if (!this.canObserve(generation)) return;
    const key = this.pollKey(threadId, turnId);
    this.pendingTurns.delete(key);
    if (this.pollStates.has(key)) return;
    // All callers reserve a unique pair before their asynchronous admission.
    // Moving that reservation into this map cannot exceed the shared bound.
    const state = {
      threadId,
      errors: 0,
      baselineFingerprint,
      missing: 0,
      paused: this.phase === HubPhase.Paused,
      poll: () => {},
      polls: 0,
      runtimeConfirmedActive: false,
      terminal: 0,
      timer: null as NodeJS.Timeout | null,
      turnId,
    };
    this.pollStates.set(key, state);
    let previousMessages = '';
    let terminalPublishedEpoch: number | undefined;
    const poll = async () => {
      const epoch = this.observationEpoch;
      const current = () =>
        !state.paused &&
        this.phase === HubPhase.Active &&
        generation === this.generation &&
        epoch === this.observationEpoch &&
        this.pollStates.get(key) === state;
      if (!current()) return;
      state.timer = null;
      try {
        const threadStatus = this.api.readThreadStatus(threadId);
        if (threadStatus === undefined) {
          state.missing += 1;
          if (state.missing >= 3) this.pollStates.delete(key);
          else state.timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
          return;
        }
        state.missing = 0;
        const turnState = await this.api.getTurnState(threadId, turnId);
        if (!current()) return;
        const executionSettled =
          turnState?.id === turnId &&
          turnState.executionSettled === true &&
          ['completed', 'failed', 'interrupted'].includes(turnState.status);
        if (executionSettled && terminalPublishedEpoch !== epoch && !this.pendingStartResponses.has(key)) {
          this.browserTurns.settleThread(threadId, turnId);
          // Deliver the verified state even if the transcript read stalls or fails.
          terminalPublishedEpoch = epoch;
          this.broadcast(ChromeAppServerNotificationMethod.ThreadUpdated,
            { threadId, activeTurn: turnState }, threadId, generation);
        }
        let forceFullSnapshot = true;
        if (!executionSettled) {
          const runtimeStatus = await this.api.getThreadRuntimeStatus(threadId, {
            forceRefresh: threadStatus === 'error' && !state.runtimeConfirmedActive,
          });
          if (!current()) return;
          if (turnState && !turnState.executionSettled) {
            await this.publishObservedStatus(threadId, generation, current, turnId);
            if (!current()) return;
          }
          const runtimeRunning = runtimeStatus.known ? runtimeStatus.running : threadStatus === 'running';
          if (runtimeRunning) state.runtimeConfirmedActive = true;
          forceFullSnapshot = !runtimeRunning || state.polls % FULL_SNAPSHOT_POLL_INTERVAL === 0;
        }
        state.polls += 1;
        const messages = await this.api.getMessages(threadId, { forceFullSnapshot });
        if (!current()) return;
        state.errors = 0;
        const fingerprint = createHash('sha256').update(JSON.stringify([messages, turnState])).digest('hex');
        const historyChanged = fingerprint !== previousMessages;
        if (historyChanged) {
          previousMessages = fingerprint;
          state.terminal = 0;
          this.broadcast(
            ChromeAppServerNotificationMethod.ThreadUpdated,
            { threadId, display: toChromeDisplay(threadId, messages), activeTurn: turnState },
            threadId,
            generation,
          );
        }
        if (executionSettled) {
          state.terminal += 1;
        } else {
          state.terminal = 0;
        }
        // OpenClaw can publish the terminal session status just before the final
        // assistant message becomes visible through sessions.history. Keep the
        // poller alive for a short settling window so that the extension receives
        // that final history update before turn/completed stops polling.
        const hasNewHistory =
          messageFingerprint(messages.filter(message => !message.pendingInput)) !==
          state.baselineFingerprint;
        const hasFinalAssistant = hasNewHistory && hasFinalAssistantAfterLastUser(messages);
        const recordedError =
          turnState?.error?.message ??
          (state.terminal >= TERMINAL_SETTLE_POLLS
            ? this.api.consumeTurnError(threadId, turnId)
            : undefined);
        const terminalHistoryReady =
          turnState?.status === 'failed' ||
          turnState?.status === 'interrupted' ||
          Boolean(recordedError) ||
          hasFinalAssistant;
        if (
          executionSettled &&
          !this.pendingStartResponses.has(key) &&
          state.terminal >= TERMINAL_SETTLE_POLLS &&
          (terminalHistoryReady || state.terminal >= TERMINAL_MAX_POLLS)
        ) {
          const failed = turnState.status === 'failed';
          let finalText: string | undefined;
          if (this.api.getHistory) {
            try {
              const history = await this.history(threadId);
              if (!current()) return;
              const items = history.turns.find(turn => turn.id === turnId)?.items ?? [];
              const final = [...items].reverse().find(item => item.type === 'agentMessage' &&
                item.phase === 'final_answer' && typeof item.text === 'string');
              if (typeof final?.text === 'string') finalText = final.text;
            } catch {
              // The exact terminal remains valid even when rich native history
              // cannot be projected as standard items. Do not invent final text.
            }
          }
          if (!current()) return;
          this.projection(threadId).finishTurn(turnId, finalText);
          this.broadcast(
            AppServerNotificationMethod.TurnCompleted,
            {
              threadId,
              turnId,
              turn: codexTurn(turnId, turnState.status === 'interrupted'
                ? CodexTurnStatus.Interrupted : failed ? CodexTurnStatus.Failed : CodexTurnStatus.Completed, {
                startedAt: turnState.startedAt, completedAt: turnState.completedAt,
                ...(failed && recordedError ? { error: recordedError } : {}),
              }),
            },
            threadId,
            generation,
          );
          try { await this.publishObservedStatus(threadId, generation, current, turnId); }
          catch { /* The exact terminal remains valid when the live status is unavailable. */ }
          if (this.pollStates.get(key) === state) this.pollStates.delete(key);
          return;
        }
      } catch {
        state.errors += 1;
      }
      if (current()) {
        state.timer = setTimeout(() => void poll(), state.errors >= 120 ? 5_000 : POLL_INTERVAL_MS);
      }
    };
    state.poll = () => void poll();
    state.poll();
  }
}
