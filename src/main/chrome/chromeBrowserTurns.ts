import type { BrowserExecutionRun } from '../../../plugins/extensions/browser-control/browserExecutionContract';
import { sanitizeBrowserHistoryUrl, sanitizeBrowserUrl } from '../browser/data/browserDataSanitizers';
import type { AppServerConnectionContext } from '../clients/appServer/protocol/appServerProtocol';
import { isAppServerRecord } from '../clients/appServer/protocol/appServerProtocol';
import type { CoworkAutomaticErrorRetryOwner, CoworkNativeAcceptedBinding, CoworkNativeSendBinding } from '../engine/types';
import { ChromeAppServerMethod } from './chromeAppServerProtocol';

export type ChromeBrowserExecution = (
  command: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>;

export type ChromeBrowserTarget = {
  execute: ChromeBrowserExecution;
  close?: () => void | Promise<void>;
};

export class ChromeBrowserConnectionUnavailableError extends Error {}

/** The adapter could not select a page and did not execute the command. */
export class ChromeBrowserTargetUnavailableError extends Error {}

export const isChromeBrowserConnectionUnavailable = (
  value: unknown,
): value is { ok: false; code: 'connection-unavailable'; error?: unknown } =>
  isAppServerRecord(value) && value.ok === false && value.code === 'connection-unavailable';

export function describeChromeBrowserOutcome(opened: unknown, navigated: unknown) {
  const openedTabs = Array.isArray(opened) ? opened.flatMap(tab => {
    if (!isAppServerRecord(tab)) return [];
    const url = typeof tab.url === 'string' ? sanitizeBrowserHistoryUrl(tab.url) : null;
    if (!url) return [{}];
    return [{ url, ...(typeof tab.title === 'string' ? { title: tab.title.slice(0, 240) } : {}) }];
  }) : [];
  const navigatedToUrl = typeof navigated === 'string' ? sanitizeBrowserHistoryUrl(navigated) : null;
  return {
    ...(openedTabs.length ? { openedTabs } : {}),
    ...(navigatedToUrl ? { navigatedToUrl } : {}),
  };
}

export const isEmptyChromeTabList = (value: unknown): boolean =>
  isAppServerRecord(value) && Array.isArray(value.tabs) && value.tabs.length === 0;

function sanitizeResultUrls(value: unknown): unknown {
  if (!isAppServerRecord(value)) return value;
  const { openedTabs, navigatedToUrl, ...result } = value;
  return {
    ...result,
    ...(typeof result.url === 'string' ? { url: sanitizeBrowserUrl(result.url) } : {}),
    ...(typeof result.requestedUrl === 'string' ? { requestedUrl: sanitizeBrowserUrl(result.requestedUrl) } : {}),
    ...describeChromeBrowserOutcome(openedTabs, navigatedToUrl),
  };
}

export async function requestChromeBrowserAction(
  request: NonNullable<AppServerConnectionContext['request']>,
  params: { threadId: string; grant: string; command: Record<string, unknown> },
  signal: AbortSignal,
  assertCurrent: () => void,
  onDispatch?: () => void,
): Promise<unknown> {
  signal.throwIfAborted();
  assertCurrent();
  let response: unknown;
  try {
    onDispatch?.();
    response = await request(ChromeAppServerMethod.BrowserAction, params, { signal, timeoutMs: 25_000 });
    signal.throwIfAborted();
    if (!isChromeBrowserConnectionUnavailable(response)) assertCurrent();
  } catch (error) {
    // A lost app-server reply cannot establish whether Chrome applied a write.
    const { action, request: input } = params.command;
    if (action === 'open' || action === 'navigate' ||
        (action === 'act' && (!isAppServerRecord(input) || input.kind !== 'wait')))
      throw new Error('Chrome may have applied the action. Check the page before trying again.');
    throw error;
  }
  if (isChromeBrowserConnectionUnavailable(response)) {
    throw new ChromeBrowserConnectionUnavailableError(typeof response.error === 'string'
      ? response.error : 'The Chrome extension connection is unavailable.');
  }
  if (isAppServerRecord(response) && response.ok === false && response.code === 'target-unavailable') {
    throw new ChromeBrowserTargetUnavailableError(typeof response.error === 'string'
      ? response.error : 'There is no shared Chrome page for this task.');
  }
  if (!response || typeof response !== 'object' || !('ok' in response))
    throw new Error('The Chrome extension returned an invalid browser response.');
  if (response.ok !== true)
    throw new Error('error' in response && typeof response.error === 'string'
      ? response.error
      : 'The Chrome tab action could not be completed.');
  if (!('result' in response)) throw new Error('The Chrome extension returned no browser result.');
  const { result } = response;
  if (!isAppServerRecord(result) || !Array.isArray(result.tabs)) return sanitizeResultUrls(result);
  return sanitizeResultUrls({ ...result, tabs: result.tabs.map(sanitizeResultUrls) });
}

type BrowserTurn = {
  binding: CoworkNativeSendBinding;
  clientTurnId: string;
  threadId: string;
  grant: string;
  context: AppServerConnectionContext;
  assertCurrent: () => void;
  signal: AbortSignal;
};
type ActiveBrowserTurn = BrowserTurn & {
  lifetime: AbortController;
  removeAbort: () => void;
  acceptance: PromiseWithResolvers<string | undefined>;
  nativeRunId?: string;
  expectedSuccessorRunId?: string;
};

/** The side panel that submitted the turn retains custody of its tab grant. */
export class ChromeBrowserTurns {
  private readonly turns = new Map<string, ActiveBrowserTurn>();

  accept(turn: BrowserTurn, expectedSuccessorRunId?: string): void {
    try {
      turn.assertCurrent();
      turn.signal.throwIfAborted();
    } catch {
      return;
    }
    const key = turn.binding.sessionKey;
    const previous = this.turns.get(key);
    if (previous) this.retire(previous);
    const retire = () => this.retire(active);
    const active = {
      ...turn,
      lifetime: new AbortController(),
      removeAbort: () => turn.signal.removeEventListener('abort', retire),
      acceptance: Promise.withResolvers<string | undefined>(),
      expectedSuccessorRunId,
    };
    this.turns.set(key, active);
    turn.signal.addEventListener('abort', retire, { once: true });
  }

  confirmInitial(threadId: string, clientTurnId: string, receipt: CoworkNativeAcceptedBinding): void {
    const turn = this.turns.get(receipt.sessionKey);
    if (!turn || turn.threadId !== threadId || turn.clientTurnId !== clientTurnId ||
        receipt.clientTurnId !== clientTurnId || turn.nativeRunId || turn.expectedSuccessorRunId ||
        turn.binding.nativeSessionId !== receipt.nativeSessionId ||
        turn.binding.lifecycleRevision !== receipt.lifecycleRevision ||
        turn.binding.clientGeneration !== receipt.clientGeneration) return;
    turn.nativeRunId = receipt.nativeRunId;
    turn.acceptance.resolve(receipt.nativeRunId);
  }

  retireUnconfirmedInitial(threadId: string, clientTurnId: string): void {
    for (const turn of this.turns.values()) {
      if (turn.threadId === threadId && turn.clientTurnId === clientTurnId &&
          !turn.nativeRunId && !turn.expectedSuccessorRunId) this.retire(turn);
    }
  }

  prepareSuccessor(
    threadId: string,
    clientTurnId: string,
    successor: Parameters<CoworkAutomaticErrorRetryOwner['prepareSuccessor']>[0],
  ): void {
    const previous = this.turns.get(successor.sessionKey);
    if (!previous || previous.threadId !== threadId || previous.clientTurnId !== clientTurnId ||
        previous.nativeRunId !== successor.predecessorRunId ||
        previous.binding.nativeSessionId !== successor.nativeSessionId ||
        previous.binding.lifecycleRevision !== successor.lifecycleRevision ||
        previous.binding.clientGeneration !== successor.clientGeneration) return;
    this.accept({
      binding: previous.binding,
      clientTurnId,
      threadId,
      grant: previous.grant,
      context: previous.context,
      assertCurrent: previous.assertCurrent,
      signal: previous.signal,
    }, successor.runId);
  }

  settleSuccessor(threadId: string, clientTurnId: string, nativeRunId: string, accepted: boolean): void {
    for (const turn of this.turns.values()) {
      if (turn.threadId !== threadId || turn.clientTurnId !== clientTurnId ||
          turn.expectedSuccessorRunId !== nativeRunId) continue;
      if (accepted) {
        turn.nativeRunId = nativeRunId;
        turn.expectedSuccessorRunId = undefined;
        turn.acceptance.resolve(nativeRunId);
      } else {
        this.retire(turn);
      }
    }
  }

  private match(run: BrowserExecutionRun): ActiveBrowserTurn | undefined {
    const turn = this.turns.get(run.sessionKey);
    if (!turn || turn.binding.nativeSessionId !== run.sessionId ||
        turn.binding.lifecycleRevision !== run.lifecycleRevision) return undefined;
    // A request may precede the native ACK. It can wait for proof, but cannot
    // execute until the ACK confirms this exact physical run.
    const nativeRunId = turn.nativeRunId ?? turn.expectedSuccessorRunId;
    return nativeRunId === undefined || nativeRunId === run.runId ? turn : undefined;
  }

  resolve(run: BrowserExecutionRun): ChromeBrowserExecution | undefined {
    const turn = this.match(run);
    if (!turn) return undefined;
    return async (command, signal) => {
      const request = turn.context.request;
      if (this.match(run) !== turn || !request) throw new Error('The Chrome tab grant expired.');
      const operationSignal = AbortSignal.any([signal, turn.lifetime.signal]);
      operationSignal.throwIfAborted();
      const confirmation = Promise.withResolvers<string | undefined>();
      const cancel = () => confirmation.resolve(undefined);
      operationSignal.addEventListener('abort', cancel, { once: true });
      void turn.acceptance.promise.then(confirmation.resolve);
      const accepted = await confirmation.promise.finally(() =>
        operationSignal.removeEventListener('abort', cancel));
      operationSignal.throwIfAborted();
      if (accepted !== run.runId) throw new Error('The Chrome conversation did not confirm this browser turn.');
      return requestChromeBrowserAction(
        request,
        { threadId: turn.threadId, grant: turn.grant, command },
        operationSignal,
        turn.assertCurrent,
      );
    };
  }

  settleThread(threadId: string, clientTurnId: string): void {
    for (const turn of this.turns.values()) {
      if (turn.threadId === threadId && turn.clientTurnId === clientTurnId)
        this.retire(turn);
    }
  }

  clear(): void {
    for (const turn of this.turns.values()) this.retire(turn);
  }

  private retire(turn: ActiveBrowserTurn): void {
    const key = turn.binding.sessionKey;
    if (this.turns.get(key) !== turn) return;
    this.turns.delete(key);
    turn.removeAbort();
    turn.lifetime.abort();
    turn.acceptance.resolve(undefined);
  }
}
