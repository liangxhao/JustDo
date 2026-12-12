import { isHiddenNativeMessage } from '@shared/openclaw/messageVisibility';
import {
  CHAT_STEER_NOW_METHOD,
  filterNativePendingInputsByReceipts,
  type NativePendingInput,
  parseNativePendingInputs,
  QUEUED_INPUT_RUN_ID_PREFIX,
} from '@shared/openclaw/pendingInputs';

import { readCommittedUserInputKey } from '../../model/history/session-message-apply';
import { projectGatewayHistoryForDisplay } from '../../pipeline/history-display-normalizer';
import { extractText } from '../../pipeline/message-extract';
import type { GatewayMessage } from '../../types';
import { asRecord, type ChatState, readExplicitMessageRunId } from '../chat-controller-support';
import { isTruncatedHistoryMessage } from '../history/chat-history-protocol';
import {
  recoverQueuedInputAdmissions,
  recoverQueuedInputsFromMessages,
  unconfirmedQueuedInputRunIds,
} from './chat-queued-input';
import {
  canEditQueuedInput, canSteerQueuedInput, finishConsumedSteeringChecks,
  queuedReplacementRunIds, queuedSteeringReceiptIds,
  queuedSteeringRecoveryRows, reconcileQueuedSteering,
  unconfirmedQueuedSteeringRunIds,
} from './chat-queued-input-steering';

type PendingInputScope = {
  sessionKey: string;
  sessionId: string | null;
  generation: number;
  client: ChatState['client'];
  clientGeneration: number | undefined;
};

type PendingView = PendingInputScope & {
  revision: number;
  readVersion: number;
  items: NativePendingInput[];
  withdrawnRunIds: Set<string>;
  steerNowRequests: Map<string, 'sending' | 'accepted' | number>;
  failed: boolean;
  suppressedOptimistic?: ChatState['pendingUserMessage'];
  consumedOptimistic?: { message: NonNullable<ChatState['pendingUserMessage']>; entryId: string };
};
// Display-only native custody, not transcript entries or execution identities.
// A new history snapshot replaces this view; nothing survives a renderer reload.
const views = new WeakMap<ChatState, PendingView>();
const steeringReads = new WeakMap<ChatState, { scope: PendingInputScope; refreshRequested: boolean }>();
let pendingInputReadVersion = 0;

export function beginNativePendingInputRead(): number {
  return ++pendingInputReadVersion;
}

const QUEUE_CONFIRMATION_DELAYS_MS = [120, 240, 480, 960];
const QUEUE_CONFIRMATION_TIMEOUT_MS = 1_500;
// Native custody also stages ordinary sends before transcript persistence.
// Only native queue membership or our stable followup admission identity
// establishes that an input belongs in the composer queue cards.
const isFollowupInput = (input: NativePendingInput): boolean =>
  input.state === 'queued' &&
  (input.queued === true || input.runId?.startsWith(QUEUED_INPUT_RUN_ID_PREFIX) === true);
const isPendingSteer = (input: NativePendingInput): input is NativePendingInput & {
  runId: string;
  steerNow: NonNullable<NativePendingInput['steerNow']>;
} => input.state === 'queued' && input.runId !== undefined && input.steerNow !== undefined &&
  input.message.display !== false;
const isComposerPendingInput = (input: NativePendingInput): boolean =>
  isFollowupInput(input) || isPendingSteer(input);

const capturePendingScope = (state: ChatState): PendingInputScope => ({
  sessionKey: state.sessionKey,
  sessionId: state.currentSessionId,
  generation: state.transcript.historyGeneration,
  client: state.client,
  clientGeneration: state.client?.generation,
});
const hasCurrentScope = (state: ChatState, view: PendingInputScope): boolean =>
  state.connected &&
  state.client === view.client &&
  state.client?.generation === view.clientGeneration &&
  state.sessionKey === view.sessionKey &&
  state.currentSessionId === view.sessionId &&
  state.transcript.historyGeneration === view.generation;
const isScopeCurrent = (state: ChatState, view: PendingView): boolean =>
  views.get(state) === view && hasCurrentScope(state, view);

const supportsSteerNow = (state: ChatState): boolean =>
  state.hello?.features?.methods?.includes(CHAT_STEER_NOW_METHOD) === true;

function steerNowInputId(view: PendingView, input: NativePendingInput): string | undefined {
  return isPendingSteer(input) && input.steerNow.status === 'available' &&
    !view.steerNowRequests.has(input.runId) ? input.id : undefined;
}

export async function sendNativeSteerNow(
  state: ChatState,
  inputId: string,
  onChange: () => void,
  refresh: () => void,
): Promise<void> {
  const view = views.get(state);
  if (!view?.sessionId || !view.client || !isScopeCurrent(state, view) || !supportsSteerNow(state)) return;
  const input = view.items.find(item => item.id === inputId);
  if (!input?.runId || !steerNowInputId(view, input)) return;
  const { runId } = input;
  view.steerNowRequests.set(runId, 'sending');
  const request = view.client.request<{ status?: unknown }>(CHAT_STEER_NOW_METHOD, {
    sessionKey: view.sessionKey,
    sessionId: view.sessionId,
    runId,
  }).catch(() => undefined);
  onChange();
  const result = await request;
  if (result?.status === 'interrupted' || result?.status === 'idle') {
    view.steerNowRequests.set(runId, 'accepted');
    return;
  }
  // A failed reply doesn't establish whether the tool was interrupted.
  if (hasCurrentScope(state, view)) {
    view.steerNowRequests.set(runId, pendingInputReadVersion);
    refresh();
  }
}

function hasUnseenConsumedInput(state: ChatState, receipt: Record<string, unknown> | null): boolean {
  return receipt?.state === 'consumed' && !state.chatMessages.some(
    message => asRecord(asRecord(message)?.__openclaw)?.id === receipt.consumedByEventId,
  );
}

function committedInputsInReceiptBatch(messages: unknown, runIds: readonly string[]): unknown[] {
  if (!Array.isArray(messages)) return [];
  const queriedKeys = new Set(runIds.map(runId => `${runId}:user`));
  return messages.filter(message => {
    const key = readCommittedUserInputKey(message);
    return key !== null && queriedKeys.has(key);
  });
}

function pendingReceiptRunIds(state: ChatState, items: readonly NativePendingInput[]): string[] {
  return [...new Set([
    ...items.flatMap(item => (item.runId ? [item.runId] : [])),
    ...unconfirmedQueuedInputRunIds(state),
    ...queuedSteeringReceiptIds(state),
    ...(state.pendingUserMessage && state.chatRunId && state.chatRunId.length <= 256
      ? [state.chatRunId]
      : []),
  ])];
}

function releaseSteerNowRetries(view: PendingView, readVersion: number): boolean {
  let released = false;
  for (const [runId, action] of view.steerNowRequests) {
    if (typeof action === 'number' && action < readVersion) {
      view.steerNowRequests.delete(runId);
      released = true;
    }
  }
  return released;
}

/** Merge notifications received during a native read into one follow-up read. */
export async function refreshNativePendingSteering(
  state: ChatState,
  afterSettlement: boolean,
  onChange: () => void,
  onConsumed: (activeSteering?: boolean) => void,
): Promise<void> {
  if (!supportsSteerNow(state)) return;
  const scope = capturePendingScope(state);
  const { client, sessionId, sessionKey } = scope;
  if (!state.connected || !client || !sessionId) return;
  const inFlight = steeringReads.get(state);
  if (inFlight && hasCurrentScope(state, inFlight.scope)) {
    inFlight.refreshRequested = true;
    return;
  }
  const view = views.get(state);
  if (afterSettlement && !(view && isScopeCurrent(state, view) && view.items.some(isPendingSteer))) return;

  const read = { scope, refreshRequested: false };
  steeringReads.set(state, read);
  try {
    do {
      read.refreshRequested = false;
      const current = views.get(state);
      const inputRunIds = pendingReceiptRunIds(
        state, current && isScopeCurrent(state, current) ? current.items : [],
      ).slice(0, 50);
      const version = beginNativePendingInputRead();
      try {
        const response = asRecord(await client.request('chat.history', {
          sessionKey,
          limit: 20,
          maxChars: 500_000,
          maxBytes: 64 * 1024,
          toolResultMaxChars: 2_000,
          ...(inputRunIds.length > 0 && { inputRunIds }),
        }));
        if (!hasCurrentScope(state, scope)) return;
        if (response?.sessionId === sessionId && response.pendingInputs !== undefined) {
          await refreshNativePendingInputs(state, response, onChange, onConsumed, version, inputRunIds);
          continue;
        }
        if (typeof response?.sessionId === 'string' && response.sessionId !== sessionId) return;
      } catch {
        // Keep the last native page if an auxiliary read fails.
      }
      const latest = views.get(state);
      if (hasCurrentScope(state, scope) && latest && isScopeCurrent(state, latest) &&
          releaseSteerNowRetries(latest, version)) onChange();
    } while (read.refreshRequested && hasCurrentScope(state, scope));
  } finally {
    if (steeringReads.get(state) === read) steeringReads.delete(state);
  }
}

export async function refreshNativePendingInputs(
  state: ChatState,
  response: unknown,
  onChange: () => void,
  onConsumed: (activeSteering?: boolean) => void,
  readVersion = beginNativePendingInputRead(),
  initialReceiptRunIds?: readonly string[],
): Promise<void> {
  const previous = views.get(state);
  const current = previous && isScopeCurrent(state, previous) ? previous : undefined;
  if (current && current.readVersion > readVersion) return;
  const view: PendingView = {
    ...capturePendingScope(state),
    revision: previous?.revision ?? 0,
    readVersion,
    items: current?.items ?? [],
    withdrawnRunIds: current?.withdrawnRunIds ?? new Set(),
    steerNowRequests: current?.steerNowRequests ?? new Map(),
    failed: current?.failed ?? false,
  };
  if (current && state.pendingUserMessage) {
    if (current.suppressedOptimistic === state.pendingUserMessage)
      view.suppressedOptimistic = current.suppressedOptimistic;
    if (current.consumedOptimistic?.message === state.pendingUserMessage)
      view.consumedOptimistic = current.consumedOptimistic;
  }
  views.set(state, view);
  const assertHistoryScope = (response: unknown) => {
    const sessionId = asRecord(response)?.sessionId;
    if (typeof sessionId === 'string' && view.sessionId && sessionId !== view.sessionId) {
      // History pagination and receipts address the current session by key.
      // Reject a native reset that occurred before Renderer learned its new ID.
      onConsumed();
      throw new Error('Pending input history belongs to a different physical session');
    }
  };
  try {
    assertHistoryScope(response);
    const history = asRecord(response);
    if (Array.isArray(history?.messages)) recoverQueuedInputsFromMessages(state, history.sessionId, history.messages);
    let page = parseNativePendingInputs(history?.pendingInputs);
    if (!page || !view.client) {
      if (!initialReceiptRunIds && (view.items.length || view.failed)) {
        view.items = [];
        view.failed = false;
        view.revision += 1;
        onChange();
      }
      return;
    }
    let completeFirstPage = page.nextBefore === undefined;
    const items = new Map<string, NativePendingInput>();
    let previousCursor = Infinity;
    for (;;) {
      if (!isScopeCurrent(state, view)) return;
      for (const input of page.items) {
        items.set(input.id, { ...input });
        if (input.runId && input.runId === state.chatRunId && isHiddenNativeMessage(input.message)) {
          view.suppressedOptimistic = state.pendingUserMessage;
        }
      }
      if (page.nextBefore === undefined) break;
      if (page.nextBefore >= previousCursor)
        throw new Error('Pending input cursor did not advance');
      previousCursor = page.nextBefore;
      const next = await view.client.request('chat.history', {
        sessionKey: view.sessionKey,
        // Native sessionId selects a messageId lookup, not a pending page.
        limit: 20,
        maxChars: 500_000,
        pendingBefore: previousCursor,
      });
      if (!isScopeCurrent(state, view)) return;
      assertHistoryScope(next);
      page = parseNativePendingInputs(asRecord(next)?.pendingInputs);
      if (!page) throw new Error('Pending input page missing');
    }
    let recovered = [...items.values()];
    const retiredIds = new Set<string>();
    for (const input of recovered) {
      if (!isScopeCurrent(state, view)) return;
      if (!isTruncatedHistoryMessage(input.message)) continue;
      const id = asRecord(input.message.__openclaw)?.id;
      if (typeof id !== 'string') continue;
      const optimisticMessage = input.runId && input.runId === state.chatRunId
        ? state.pendingUserMessage
        : null;
      // Pending IDs are native display identities, not raw transcript offsets.
      // Never fall back to the transcript-only chunk/file bridge.
      completeFirstPage = false;
      try {
        const result = asRecord(
          await view.client.request('chat.message.get', {
            sessionKey: view.sessionKey,
            ...(view.sessionId ? { sessionId: view.sessionId } : {}),
            messageId: id,
            maxChars: 2_000_000,
          }),
        );
        if (!isScopeCurrent(state, view)) return;
        if (
          result?.ok === false &&
          (result.unavailableReason === 'not_found' || result.unavailableReason === 'not_visible')
        ) {
          retiredIds.add(input.id);
          if (result.unavailableReason === 'not_visible' && optimisticMessage)
            view.suppressedOptimistic = optimisticMessage;
          if (result.unavailableReason === 'not_found') onConsumed();
          continue;
        }
        const full = result?.ok === true ? asRecord(result.message) : null;
        if (full) {
          input.message = { ...full, __openclaw: { ...asRecord(full.__openclaw), id } };
          if (optimisticMessage && isHiddenNativeMessage(full)) view.suppressedOptimistic = optimisticMessage;
        }
      } catch {
        // A transport/size failure does not establish withdrawal. Keep the
        // native truncated placeholder, but never override an explicit miss.
      }
    }
    recovered = recovered.filter(input => !retiredIds.has(input.id));
    // Custody may be consumed or withdrawn while older pages are in flight.
    // Query native receipts, rather than guessing from text or timestamps.
    const steeringIds = new Set(queuedSteeringReceiptIds(state));
    const awaitingQueue = new Set<string>();
    const runIds = pendingReceiptRunIds(state, recovered);
    // A short read can collect the existing exact receipts together with the
    // pending page. Re-read receipts if paging or hydration added a race window.
    const batches: { runIds: readonly string[]; response?: Record<string, unknown> }[] = [];
    let remainingRunIds = runIds;
    if (completeFirstPage && initialReceiptRunIds?.length && history && Array.isArray(history.inputReceipts)) {
      batches.push({ runIds: initialReceiptRunIds, response: history });
      remainingRunIds = runIds.filter(runId => !initialReceiptRunIds.includes(runId));
    }
    for (let offset = 0; offset < remainingRunIds.length; offset += 50) {
      batches.push({ runIds: remainingRunIds.slice(offset, offset + 50) });
    }
    for (const { runIds: batch, response: receiptResponse } of batches) {
      if (!isScopeCurrent(state, view)) return;
      const optimisticMessage = state.pendingUserMessage;
      const optimisticRunId = state.chatRunId;
      const latest = receiptResponse ?? asRecord(
        await view.client.request('chat.history', {
          sessionKey: view.sessionKey,
          limit: 1,
          maxChars: 500_000,
          inputRunIds: batch,
        }),
      );
      if (!isScopeCurrent(state, view)) return;
      assertHistoryScope(latest);
      const receipts = Array.isArray(latest?.inputReceipts) ? latest.inputReceipts : undefined;
      const beforeReceipts = recovered;
      recovered = filterNativePendingInputsByReceipts(recovered, receipts, batch);
      let unseenCommitted = false;
      let activeSteering = false;
      if (receipts && view.sessionId && latest?.sessionId === view.sessionId) {
        const committed = committedInputsInReceiptBatch(latest.messages, batch);
        if (committed.length) {
          // The pending snapshot and receipts can precede the durable history read.
          const committedKeys = new Set(committed.map(readCommittedUserInputKey));
          recovered = recovered.filter(input => !input.runId || !committedKeys.has(`${input.runId}:user`));
          const loadedKeys = new Set(state.chatMessages.map(readCommittedUserInputKey));
          unseenCommitted = [...committedKeys].some(key => !loadedKeys.has(key));
        }
        const liveQueuedIds = new Set<string>();
        for (const receipt of receipts.map(asRecord)) {
          if (receipt?.state !== 'pending' || receipt.cancelled || typeof receipt.runId !== 'string') continue;
          if (receipt.queued === true) liveQueuedIds.add(receipt.runId);
          if (steeringIds.has(receipt.runId) && !recovered.some(input =>
            input.runId === receipt.runId && (input.queued || receipt.queued === true || isPendingSteer(input)))) {
            awaitingQueue.add(receipt.runId);
          }
        }
        for (const input of recovered) {
          if (input.runId && liveQueuedIds.has(input.runId)) input.queued = true;
        }
        recoverQueuedInputAdmissions(state, receipts);
        activeSteering = reconcileQueuedSteering(state, receipts, batch, recovered, committed);
        if (!receiptResponse && Array.isArray(latest.messages)) {
          recoverQueuedInputsFromMessages(state, view.sessionId, latest.messages);
        }
      }
      const retiredVisibleInput = beforeReceipts.some(
        input =>
          input.message.display !== false && !recovered.some(current => current.id === input.id),
      );
      if (optimisticMessage && optimisticRunId) {
        const receipt = receipts?.map(asRecord).find(record => record?.runId === optimisticRunId);
        if (receipt?.cancelled === true) {
          view.suppressedOptimistic = optimisticMessage;
        } else if (receipt?.state === 'consumed' && typeof receipt.consumedByEventId === 'string') {
          // Custody can end before the durable user row reaches this timeline.
          view.consumedOptimistic = { message: optimisticMessage, entryId: receipt.consumedByEventId };
        }
      }
      const consumed = receipts?.some(receipt => {
        const record = asRecord(receipt);
        return (
          hasUnseenConsumedInput(state, record) ||
          (record?.cancelled === true &&
            [...items.values()].some(
              input => input.runId === record.runId && input.state !== 'cancelled',
            ))
        );
      });
      // Native consumption may remove custody without retaining a consumed
      // receipt. Exact queried absence still needs a canonical history refresh.
      if (activeSteering || consumed || retiredVisibleInput || unseenCommitted) onConsumed(activeSteering || undefined);
    }
    if (!isScopeCurrent(state, view)) return;
    view.items = recovered.filter(input => !input.runId || !view.withdrawnRunIds.has(input.runId));
    view.withdrawnRunIds.clear();
    // A response already in flight when the acceleration reply failed
    // cannot make the same action available again.
    releaseSteerNowRetries(view, readVersion);
    for (const [runId, action] of view.steerNowRequests) {
      if (action === 'accepted' && !view.items.some(item => item.runId === runId)) {
        view.steerNowRequests.delete(runId);
      }
    }
    for (const id of unconfirmedQueuedSteeringRunIds(state)) awaitingQueue.add(id);
    for (const input of view.items) {
      if (isPendingSteer(input)) awaitingQueue.delete(input.runId);
    }
    view.failed = false;
    view.revision += 1;
    onChange();
    if (awaitingQueue.size) void confirmNativeQueueMembership(state, view, awaitingQueue, onChange, onConsumed);
  } catch {
    if (!isScopeCurrent(state, view)) return;
    if (initialReceiptRunIds) {
      view.readVersion = current?.readVersion ?? 0;
      if (releaseSteerNowRetries(view, readVersion)) onChange();
      return;
    }
    view.items = [];
    view.failed = true;
    view.revision += 1;
    onChange();
  }
}

async function confirmNativeQueueMembership(
  state: ChatState,
  view: PendingView,
  awaiting: Set<string>,
  onChange: () => void,
  onConsumed: (activeSteering?: boolean) => void,
): Promise<void> {
  const { client, sessionId } = view;
  if (!client || !sessionId) return;
  for (const delay of QUEUE_CONFIRMATION_DELAYS_MS) {
    if (!awaiting.size) return;
    await new Promise<void>(resolve => setTimeout(resolve, delay));
    if (!isScopeCurrent(state, view)) return;
    const tracked = new Set(queuedSteeringReceiptIds(state));
    for (const runId of awaiting) {
      if (!tracked.has(runId) || view.withdrawnRunIds.has(runId)) awaiting.delete(runId);
    }
    const ids = [...awaiting];
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = ids.slice(offset, offset + 50);
      try {
        const response = asRecord(await client.request('chat.history', {
          sessionKey: view.sessionKey, limit: 1, maxChars: 500_000, inputRunIds: batch,
        }, { timeoutMs: QUEUE_CONFIRMATION_TIMEOUT_MS }));
        if (!isScopeCurrent(state, view) || response?.sessionId !== sessionId) return;
        const receipts = response.inputReceipts;
        if (!Array.isArray(receipts)) continue;
        let items = filterNativePendingInputsByReceipts(view.items, receipts, batch);
        const page = parseNativePendingInputs(response.pendingInputs);
        const records = receipts.map(asRecord);
        const committed = committedInputsInReceiptBatch(response.messages, batch);
        const committedKeys = new Set(committed.map(readCommittedUserInputKey));
        if (committed.length) {
          items = items.filter(input => !input.runId || !committedKeys.has(`${input.runId}:user`));
        }
        let custodyChanged = false;
        for (const id of batch) {
          if (view.withdrawnRunIds.has(id) || committedKeys.has(`${id}:user`)) {
            awaiting.delete(id);
            continue;
          }
          const receipt = records.find(record => record?.runId === id);
          if (receipt?.state !== 'pending' || receipt.cancelled) {
            awaiting.delete(id);
            custodyChanged ||= Boolean(receipt);
            continue;
          }
          const observedSteer = page?.items.find(input => input.runId === id && isPendingSteer(input));
          if (receipt.queued !== true && !observedSteer) continue;
          const matches = (input: NativePendingInput) =>
            input.runId === id && isComposerPendingInput(input) && input.message.display !== false;
          const existing = items.find(matches);
          const item = existing ?? observedSteer ?? page?.items.find(matches);
          if (!item) continue;
          awaiting.delete(id);
          const confirmed = {
            ...item,
            ...(receipt.queued === true && { queued: true as const }),
            ...(observedSteer && { steerNow: observedSteer.steerNow }),
          };
          items = existing ? items.map(input => input === existing ? confirmed : input) : [...items, confirmed];
        }
        const changed = items.length !== view.items.length || items.some((item, index) => item !== view.items[index]);
        const retired = view.items.some(item => item.runId && batch.includes(item.runId) &&
          !items.some(current => current.runId === item.runId));
        const unconfirmedBefore = unconfirmedQueuedSteeringRunIds(state).filter(id => batch.includes(id));
        view.items = items;
        const activeSteering = reconcileQueuedSteering(state, receipts, batch, items, committed);
        if (committed.length) recoverQueuedInputsFromMessages(state, sessionId, committed);
        // Missing evidence may mean admission or withdrawal is still in flight.
        const unconfirmed = new Set(unconfirmedQueuedSteeringRunIds(state));
        for (const id of unconfirmedBefore) {
          if (unconfirmed.has(id) && !items.some(input => input.runId === id && isPendingSteer(input))) {
            awaiting.add(id);
          }
        }
        const unseenCommitted = [...committedKeys].some(key =>
          !state.chatMessages.some(message => readCommittedUserInputKey(message) === key));
        if (activeSteering || retired || unseenCommitted || records.some(receipt => hasUnseenConsumedInput(state, receipt))) {
          onConsumed(activeSteering || undefined);
        }
        if (changed || custodyChanged || committed.length || unconfirmedBefore.some(id => !unconfirmed.has(id))) {
          view.revision += 1;
          onChange();
        }
      } catch {
        // A failed confirmation does not invalidate the last published queue.
      }
      if (!isScopeCurrent(state, view)) return;
    }
  }
  finishConsumedSteeringChecks(state, awaiting);
}

/** Hide a source only after the Gateway confirms its exact withdrawal. */
export function retireNativeQueuedInput(state: ChatState, runId: string): void {
  const view = views.get(state);
  if (!view || !isScopeCurrent(state, view)) return;
  view.withdrawnRunIds.add(runId);
  view.items = view.items.filter(item => item.runId !== runId);
  view.revision += 1;
}

export function nativePendingInputReadFailed(state: ChatState): boolean {
  const view = views.get(state);
  return !!view && isScopeCurrent(state, view) && view.failed;
}

export function hasNativePendingFollowup(state: ChatState): boolean {
  const view = views.get(state);
  return !!view && isScopeCurrent(state, view) &&
    view.items.some(input => input.message.display !== false && isFollowupInput(input));
}

export function nativeQueuedInputRunId(state: ChatState, inputId: string): string | undefined {
  const view = views.get(state);
  if (!view || !isScopeCurrent(state, view)) return undefined;
  return view.items.find(input => input.id === inputId && isFollowupInput(input))?.runId;
}

export function nativePendingInputState(message: unknown): NativePendingInput['state'] | undefined {
  const value = asRecord(message)?.justdoPendingInputState;
  return value === 'queued' || value === 'interrupted' || value === 'cancelled' ? value : undefined;
}

// The loaded history array keeps its identity until its contents change.
const persistedInputsByHistory = new WeakMap<GatewayMessage[], {
  runIds: Set<string>;
  inputKeys: Set<string>;
}>();

function persistedInputs(history: GatewayMessage[]) {
  let inputs = persistedInputsByHistory.get(history);
  if (inputs) return inputs;
  inputs = { runIds: new Set(), inputKeys: new Set() };
  for (const message of history) {
    if (message.role !== 'user') continue;
    const key = message.idempotencyKey;
    const nativeKey = message.__openclaw?.idempotencyKey;
    const runId = readExplicitMessageRunId(message) ?? key;
    if (typeof runId === 'string') inputs.runIds.add(runId);
    if (typeof key === 'string') inputs.inputKeys.add(key);
    if (typeof nativeKey === 'string') inputs.inputKeys.add(nativeKey);
  }
  persistedInputsByHistory.set(history, inputs);
  return inputs;
}

function isPersistedInput(persisted: ReturnType<typeof persistedInputs> | undefined, runId: string): boolean {
  return !!persisted && (persisted.runIds.has(runId) || persisted.inputKeys.has(`${runId}:user`));
}

export function projectNativePendingInputs(
  state: ChatState,
  visibleHistory: GatewayMessage[],
  loadedHistory: GatewayMessage[],
  includeQueued = true,
  pendingSteersInComposer = false,
): { messages: GatewayMessage[]; suppressOptimistic: boolean } {
  const view = views.get(state);
  if (!view || !isScopeCurrent(state, view))
    return { messages: visibleHistory, suppressOptimistic: false };
  const consumed = view.consumedOptimistic;
  let suppressOptimistic = !!state.pendingUserMessage && (
    view.suppressedOptimistic === state.pendingUserMessage ||
    (consumed?.message === state.pendingUserMessage && visibleHistory.some(message =>
      typeof message.role === 'string' && message.role.toLowerCase() === 'user' &&
      message.__openclaw?.id === consumed.entryId &&
      !isHiddenNativeMessage(message),
    ))
  );
  if (!view.items.length) return { messages: visibleHistory, suppressOptimistic };
  const replacements = includeQueued ? queuedReplacementRunIds(state) : undefined;
  const inputs = view.items.filter(input => input.message.display !== false &&
    (includeQueued || !(pendingSteersInComposer ? isComposerPendingInput(input) : isFollowupInput(input))) &&
    // The replacement remains represented by its source row until native custody takes over.
    !(input.state === 'queued' && input.runId && replacements?.has(input.runId)));
  if (!inputs.length) return { messages: visibleHistory, suppressOptimistic };

  const persisted = inputs.some(input => input.runId) ? persistedInputs(loadedHistory) : undefined;
  let messages = visibleHistory;
  for (const input of inputs.sort((a, b) => a.acceptedAt - b.acceptedAt)) {
    const runId = input.runId;
    const replacesOptimistic = Boolean(state.pendingUserMessage && runId && runId === state.chatRunId);
    const inputKey = `${runId}:user`;
    if (runId && isPersistedInput(persisted, runId)) {
      suppressOptimistic ||= replacesOptimistic && visibleHistory.some(message => {
        if (message.role !== 'user' || isHiddenNativeMessage(message)) return false;
        const key = asRecord(message)?.idempotencyKey;
        return (readExplicitMessageRunId(message) ?? key) === runId ||
          key === inputKey || message.__openclaw?.idempotencyKey === inputKey;
      });
      continue;
    }
    const projected = asRecord(projectGatewayHistoryForDisplay([input.message])[0]);
    if (!projected) continue;
    suppressOptimistic ||= replacesOptimistic;
    if (messages === visibleHistory) messages = [...visibleHistory];
    const message = {
      ...projected,
      role: 'user',
      timestamp: input.acceptedAt,
      justdoPendingInputState: input.state,
      justdoPendingInputId: input.runId ? input.id : undefined,
    } as GatewayMessage;
    const index = messages.findIndex(existing => {
      const timestamp =
        typeof existing.timestamp === 'number'
          ? existing.timestamp
          : Date.parse(String(existing.timestamp));
      return Number.isFinite(timestamp) && timestamp > input.acceptedAt;
    });
    messages.splice(index < 0 ? messages.length : index, 0, message);
  }
  return { messages, suppressOptimistic };
}

export type QueuedInputCard = {
  id: string;
  text: string;
  canWithdraw: boolean;
  canSteer?: true;
  awaitingSteer?: true;
  steerNowInputId?: string;
  waitingSteer?: true;
  canEdit?: true;
  editing?: { movesBehindQueuedInputs: boolean; status: 'queued' | 'edit-stale' | 'withdrawn' | 'send-unknown' | 'withdrawal-unknown' };
  steeringStatus?: 'withdrawal-unknown' | 'withdrawn' | 'send-unknown';
  steeringAcknowledged?: true;
};
export type QueuedInputDetail = { message: GatewayMessage; truncated: boolean };

/** Read the full native display message only while its scoped queue item exists. */
export function queuedInputDetail(state: ChatState, inputId: string): QueuedInputDetail | null {
  const view = views.get(state);
  if (!view || !isScopeCurrent(state, view)) return null;
  const input = view.items.find(item =>
    (item.id === inputId || asRecord(item.message.__openclaw)?.id === inputId) &&
    isComposerPendingInput(item) && item.message.display !== false,
  );
  if (!input) return null;
  const message = projectGatewayHistoryForDisplay([input.message])[0] as GatewayMessage | undefined;
  if (!message) return null;
  return {
    message,
    truncated: isTruncatedHistoryMessage(input.message),
  };
}
export type QueuedInputSnapshot = { sessionKey: string; revision: number; items: QueuedInputCard[] };

export function readLiveQueuedInput(state: ChatState, inputId: string) {
  const view = views.get(state);
  if (!view || !isScopeCurrent(state, view) || view.failed) return null;
  const input = view.items.find(item =>
    item.id === inputId && item.queued === true && isFollowupInput(item) && item.message.display !== false,
  );
  if (!input?.runId) return null;
  const text = queuedInputPreview(input.message);
  return text === null ? null : { id: input.id, runId: input.runId, text };
}

const queuedPreviews = new WeakMap<NativePendingInput['message'], string | null>();

function queuedInputPreview(message: NativePendingInput['message']): string | null {
  const cached = queuedPreviews.get(message);
  if (cached !== undefined) return cached;
  const projected = projectGatewayHistoryForDisplay([message])[0] as GatewayMessage | undefined;
  const preview = projected ? (extractText(projected) ?? '').replace(/\s+/g, ' ').trim().slice(0, 240) : null;
  queuedPreviews.set(message, preview);
  return preview;
}

/** A bounded display summary; native history remains the only content authority. */
export function queuedInputSnapshot(state: ChatState, history: GatewayMessage[]): QueuedInputSnapshot {
  const nativeView = views.get(state);
  const view = nativeView && isScopeCurrent(state, nativeView) ? nativeView : undefined;
  const recoveryRows = queuedSteeringRecoveryRows(state);
  const recoveryIds = new Set(recoveryRows.map(row => row.id));
  const queueRows: QueuedInputCard[] = [];
  const livePositions = new Map<string, number>();
  const steerView = view?.sessionId && supportsSteerNow(state) ? view : undefined;
  const queue = view?.items.filter(input => input.runId && isComposerPendingInput(input) && input.message.display !== false);
  const persisted = queue?.length ? persistedInputs(history) : undefined;
  const replacements = queue?.length ? queuedReplacementRunIds(state) : undefined;
  for (const input of queue?.sort((a, b) => a.acceptedAt - b.acceptedAt) ?? []) {
    const { id, runId } = input;
    if (!runId || replacements?.has(runId) || isPersistedInput(persisted, runId)) continue;
    const text = queuedInputPreview(input.message);
    if (text === null) continue;
    if (recoveryIds.has(id)) {
      livePositions.set(id, queueRows.length);
      continue;
    }
    const steering = isPendingSteer(input);
    const row: QueuedInputCard = { id, text, canWithdraw: !steering || input.queued === true };
    if (steering) {
      row.steeringAcknowledged = true;
      if (!input.queued) row.waitingSteer = true;
      const action = steerView && steerNowInputId(steerView, input);
      if (action) row.steerNowInputId = action;
    } else if (canSteerQueuedInput(state, runId)) {
      if (input.queued) row.canSteer = true;
      else row.awaitingSteer = true;
    }
    if (input.queued && canEditQueuedInput(state, runId)) row.canEdit = true;
    queueRows.push(row);
  }
  const items = [...queueRows];
  for (const { edit, position, replacementRunId, ...recovery } of recoveryRows) {
    const row: QueuedInputCard = recovery;
    const replacement = replacementRunId ? view?.items.find(input => input.runId === replacementRunId) : undefined;
    if (replacement && isPendingSteer(replacement)) {
      row.steeringAcknowledged = true;
      row.canWithdraw = false;
      const action = steerView && steerNowInputId(steerView, replacement);
      if (action) row.steerNowInputId = action;
    }
    if (!position) {
      items.push(row);
      continue;
    }
    const next = position.next.find(id => queueRows.some(current => current.id === id));
    const previous = position.previous.find(id => queueRows.some(current => current.id === id));
    const nextIndex = queueRows.findIndex(current => current.id === next);
    const previousIndex = queueRows.findIndex(current => current.id === previous);
    const liveIndex = edit === 'queued' ? livePositions.get(row.id) : undefined;
    const index = liveIndex ?? (nextIndex >= 0 ? nextIndex : previousIndex >= 0
      ? previousIndex + 1 : Math.min(position.index, queueRows.length));
    const anchor = queueRows[index];
    items.splice(anchor ? items.indexOf(anchor) : items.length, 0, {
      ...row,
      ...(edit && { editing: { status: edit, movesBehindQueuedInputs: index < queueRows.length } }),
    });
  }
  return {
    sessionKey: state.sessionKey,
    // Full details are read on demand. Publish native view replacement even
    // when the bounded summary is unchanged (for example, recovered media).
    revision: view?.revision ?? 0,
    items,
  };
}
