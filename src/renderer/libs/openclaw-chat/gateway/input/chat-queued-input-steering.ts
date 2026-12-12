import {
  parseBrowserAnnotationPrompt,
  readBrowserPromptBoundary,
  replaceBrowserGatewayRecording,
} from '@shared/browser/browserMessageContext';
import type { GatewayAttachmentPayload } from '@shared/cowork/attachments';
import { stripChatInputControls } from '@shared/cowork/messageInput';
import { resolveSlashInput } from '@shared/cowork/slashCommands';
import { type NativePendingInput, QUEUED_INPUT_RUN_ID_PREFIX } from '@shared/openclaw/pendingInputs';

import {
  prepareBrowserRecordingForSend,
  withoutRecordingFilesForSend,
} from '@/features/browser/recording/prepareBrowserRecordingForSend';
import { readCommittedSteerTargetRunId } from '@/libs/openclaw-chat/model/history/optimistic-history-tail';
import { readCommittedUserInputKey } from '@/libs/openclaw-chat/model/history/session-message-apply';
import { rememberLiveSteeringDispatch } from '@/libs/openclaw-chat/model/timeline/live-steering-placement';
import { i18nService } from '@/services/i18n';

import { asRecord, type ChatState } from '../chat-controller-support';

export type QueuedInputRequest = {
  sessionKey: string;
  sessionId: string;
  message: string;
  queueMode: 'followup' | 'steer';
  suppressCommandInterpretation: true;
  deliver: false;
  justdoUserInitiated: true;
  idempotencyKey: string;
  expectedPermissionMode?: string;
  attachments?: GatewayAttachmentPayload[];
};

export type QueuedInputPosition = {
  index: number;
  previous: string[];
  next: string[];
};

export type QueuedInputEditAction =
  | { kind: 'begin' }
  | { kind: 'save'; text: string }
  | { kind: 'cancel' };

type QueuedInputTarget = { id: string; text: string; runId: string };
export type QueuedInputActionGuard = (
  expectedPermissionMode: string | undefined,
  phase: 'prepare' | 'dispatch',
) => void;
type QueuedInputMode = QueuedInputRequest['queueMode'];

export class QueuedInputOutcomeUnknownError extends Error {
  constructor() {
    super('Queue operation acknowledgment unavailable');
  }
}

type Source = {
  request: QueuedInputRequest;
  row?: { id: string; text: string };
  position?: QueuedInputPosition;
  dismissed?: true;
  editable?: { start: number; text: string };
  edit?: { draft: string };
  status: 'queued' | 'withdrawal-unknown' | 'withdrawn' | 'send-unknown' | 'edit-stale';
  replacement?: { request: QueuedInputRequest; editableText?: string; acknowledged?: true; consumed?: true };
  busy?: boolean;
};

// Limit inactive and dismissed queue copies, which can include base64 attachments.
const INACTIVE_REQUEST_BUDGET = 32 * 1024 * 1024;
// Retain original send parameters and open editors within the renderer session.
const sources = new WeakMap<object, Map<string, Source>>();
const owners = new WeakMap<ChatState, object>();

export function bindQueuedSteeringOwner(state: ChatState, owner: object): void {
  owners.set(state, owner);
}

function scopedSources(state: ChatState): Source[] {
  return [...(sources.get(owners.get(state) ?? state)?.values() ?? [])].filter(({ request }) =>
    request.sessionKey === state.sessionKey && request.sessionId === state.currentSessionId,
  );
}

export function retainQueuedInputForSteering(
  state: ChatState,
  request: QueuedInputRequest,
  editableText?: string,
): void {
  const owner = owners.get(state) ?? state;
  let inputs = sources.get(owner);
  if (!inputs) {
    inputs = new Map();
    sources.set(owner, inputs);
  }
  if (inputs.has(request.idempotencyKey)) return;
  const start = readBrowserPromptBoundary(request.message)?.userTextStart ?? 0;
  const suffix = request.message.slice(start + (editableText?.length ?? 0));
  const hasEditableText = editableText !== undefined && request.message.startsWith(editableText, start) &&
    (!editableText || !suffix || suffix.startsWith('\n\n'));
  inputs.set(request.idempotencyKey, {
    request,
    editable: hasEditableText ? { start, text: editableText } : undefined,
    status: 'queued',
  });

  let inactiveBytes = 0;
  for (const [id, source] of [...inputs.entries()].reverse()) {
    const retained = source.request;
    const activeSession = retained.sessionKey === request.sessionKey && retained.sessionId === request.sessionId;
    if (source.busy || source.edit || (!source.dismissed && (source.status !== 'queued' || activeSession))) continue;
    const attachmentLength = retained.attachments?.reduce((size, item) => size + item.content.length, 0) ?? 0;
    const requestLength = retained.sessionKey.length + retained.sessionId.length + retained.message.length + attachmentLength;
    if (inactiveBytes + 2 * requestLength > INACTIVE_REQUEST_BUDGET) {
      inputs.delete(id);
    } else {
      inactiveBytes += 2 * requestLength;
    }
  }
}

export function queuedSteeringReceiptIds(state: ChatState): string[] {
  return scopedSources(state).filter(input => !input.busy && input.status !== 'withdrawn' && input.status !== 'edit-stale').map(input =>
    input.replacement?.request.idempotencyKey ?? input.request.idempotencyKey,
  );
}

export function unconfirmedQueuedSteeringRunIds(state: ChatState): string[] {
  return scopedSources(state).filter(source => !source.busy &&
    (source.status === 'withdrawal-unknown' || source.status === 'send-unknown'),
  ).map(source => source.replacement?.request.idempotencyKey ?? source.request.idempotencyKey);
}

export function queuedReplacementRunIds(state: ChatState): Set<string> {
  return new Set(scopedSources(state).flatMap(({ replacement }) =>
    replacement ? [replacement.request.idempotencyKey] : [],
  ));
}

export function finishConsumedSteeringChecks(state: ChatState, runIds: ReadonlySet<string>): void {
  const inputs = sources.get(owners.get(state) ?? state);
  for (const source of scopedSources(state)) {
    if (source.replacement?.consumed && runIds.has(source.replacement.request.idempotencyKey)) {
      inputs?.delete(source.request.idempotencyKey);
    }
  }
}

export function reconcileQueuedSteering(
  state: ChatState,
  receipts: readonly unknown[],
  requestedIds: readonly string[],
  pending: readonly NativePendingInput[],
  committed: readonly unknown[],
): boolean {
  const inputs = sources.get(owners.get(state) ?? state);
  const queried = new Set(requestedIds);
  const byId = new Map(receipts.map(asRecord).map(receipt => [receipt?.runId, receipt]));
  const turn = state.transcript.activeTurn;
  const activeRun = turn?.status === 'running' ? turn.runId : null;
  let activeSteering = false;
  for (const source of scopedSources(state)) {
    if (source.busy) continue;
    const replacement = source.replacement;
    const id = replacement?.request.idempotencyKey ?? source.request.idempotencyKey;
    if (!queried.has(id)) continue;
    const receipt = byId.get(id);
    const awaitsSteerTarget = replacement?.request.queueMode === 'steer' && activeRun !== null;
    if (awaitsSteerTarget) {
      const ownsGuide = (message: unknown) => readCommittedUserInputKey(message) === `${id}:user` &&
        readCommittedSteerTargetRunId(message) === activeRun;
      activeSteering ||= committed.some(ownsGuide) && !state.chatMessages.some(ownsGuide);
    }
    if (source.status === 'send-unknown' && receipt) {
      if (replacement && awaitsSteerTarget && receipt.state === 'consumed') {
        // The next native write can annotate the already durable input with its target.
        activeSteering ||= replacement.consumed !== true;
        replacement.consumed = true;
        source.dismissed = true;
        continue;
      }
      if (replacement?.request.queueMode === 'steer' && receipt.state === 'pending' &&
          !receipt.cancelled && (receipt.queued !== true || !pending.some(input =>
            input.runId === id && input.state === 'queued' && input.queued === true))) continue;
      inputs?.delete(source.request.idempotencyKey);
      if (receipt.state === 'pending' && !receipt.cancelled && replacement) {
        retainQueuedInputForSteering(state, replacement.request, replacement.editableText);
      }
    } else if (source.status === 'withdrawal-unknown') {
      if (receipt?.state === 'consumed') {
        if (source.edit) source.status = 'edit-stale';
        else inputs?.delete(id);
      } else if (receipt?.cancelled === true) {
        // An unacknowledged withdrawal never submitted a replacement.
        source.status = 'withdrawn';
      }
    } else if (source.status === 'queued' && (receipt?.state !== 'pending' || receipt.cancelled === true) &&
        !pending.some(input => input.runId === id && input.state === 'queued')) {
      if (source.edit) source.status = 'edit-stale';
      else inputs?.delete(id);
    }
  }
  return activeSteering;
}

export function observeCommittedQueuedSteering(state: ChatState, messages: readonly unknown[]): void {
  const inputs = sources.get(owners.get(state) ?? state);
  if (!inputs?.size) return;
  const committed = new Map(messages.map(message => [readCommittedUserInputKey(message), message]));
  for (const source of scopedSources(state)) {
    const id = source.replacement?.request.idempotencyKey ?? source.request.idempotencyKey;
    const message = committed.get(`${id}:user`);
    if (message) {
      if (source.replacement?.request.queueMode === 'steer' && state.transcript.activeTurn?.status === 'running' &&
          !readCommittedSteerTargetRunId(message)) {
        source.dismissed = true;
        continue;
      }
      if (source.edit && !source.replacement) source.status = 'edit-stale';
      else inputs.delete(source.request.idempotencyKey);
    }
  }
}

function queuedSteeringSource(state: ChatState, runId: string): Source | undefined {
  const source = sources.get(owners.get(state) ?? state)?.get(runId);
  return source?.request.sessionKey === state.sessionKey &&
    source.request.sessionId === state.currentSessionId ? source : undefined;
}

export function canSteerQueuedInput(state: ChatState, runId: string): boolean {
  return queuedSteeringSource(state, runId)?.status === 'queued';
}

export function queuedSteeringRecoveryRows(state: ChatState) {
  return scopedSources(state).flatMap(source => source.row && !source.dismissed && (source.status !== 'queued' || source.edit) ? [{
    ...source.row,
    canWithdraw: !source.edit,
    steeringStatus: source.status === 'queued' || source.status === 'edit-stale' ? undefined : source.status,
    steeringAcknowledged: source.replacement?.acknowledged,
    replacementRunId: source.replacement?.request.idempotencyKey,
    position: source.position,
    edit: source.edit && source.status,
  }] : []);
}

export function dismissQueuedSteeringRecovery(state: ChatState, inputId: string): boolean {
  const recovery = scopedSources(state).find(source =>
    source.row?.id === inputId && !source.dismissed && source.status !== 'queued' && !source.busy && !source.edit,
  );
  if (!recovery) return false;
  if (recovery.replacement?.request.queueMode === 'steer') {
    // Dismissing the notice leaves the replacement observable if native custody falls back to the queue.
    recovery.dismissed = true;
    return true;
  }
  return sources.get(owners.get(state) ?? state)?.delete(recovery.request.idempotencyKey) === true;
}

export async function steerQueuedInput(
  state: ChatState,
  input: QueuedInputTarget,
  position: QueuedInputPosition,
  assertCurrent: QueuedInputActionGuard,
  target: { runId: string; isCurrent: () => boolean; selectMode: () => QueuedInputMode | Promise<QueuedInputMode> },
  onWithdrawal: (runId: string) => void,
  workspaceSessionId?: string,
): Promise<void> {
  const source = queuedSteeringSource(state, input.runId);
  if (!source || source.status !== 'queued' || source.busy || source.edit) {
    throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
  }

  // The original is already admitted. Preserve its queue position if the
  // target changes before any withdrawal.
  if (!target.isCurrent()) return;
  source.position = position;
  await submitReplacement(state, source, assertCurrent, target.selectMode, {
    withdraw: input, onWithdrawal, canWithdraw: target.isCurrent, workspaceSessionId, steerTargetRunId: target.runId,
  });
}

export async function restoreQueuedSteering(
  state: ChatState,
  inputId: string,
  assertCurrent: QueuedInputActionGuard,
  workspaceSessionId?: string,
): Promise<void> {
  const source = scopedSources(state).find(item => item.row?.id === inputId);
  if (!source || source.status !== 'withdrawn' || source.busy || source.edit) {
    throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
  }

  await submitReplacement(state, source, assertCurrent, 'followup', { workspaceSessionId });
}

export function canEditQueuedInput(state: ChatState, runId: string): boolean {
  const source = queuedSteeringSource(state, runId);
  return source?.status === 'queued' && source.editable !== undefined;
}

export function readQueuedInputEditor(state: ChatState, id: string) {
  const source = scopedSources(state).find(item => item.row?.id === id && item.edit);
  return source?.edit;
}

export function closeQueuedInputEditLocally(state: ChatState, id: string): boolean {
  const source = scopedSources(state).find(item => item.row?.id === id && item.edit);
  if (!source || source.busy || source.status === 'withdrawn') return false;
  if (source.status === 'edit-stale') {
    sources.get(owners.get(state) ?? state)?.delete(source.request.idempotencyKey);
  } else {
    source.edit = undefined;
    if (source.status === 'queued') {
      source.row = undefined;
      source.position = undefined;
    }
  }
  return true;
}

export function beginQueuedInputEdit(
  state: ChatState,
  input: QueuedInputTarget,
  position: QueuedInputPosition,
  assertCurrent: QueuedInputActionGuard,
): void {
  const source = queuedSteeringSource(state, input.runId);
  if (!source?.editable || source.status !== 'queued' || source.busy ||
      scopedSources(state).some(item => item.edit)) {
    throw new Error(i18nService.t('coworkQueueEditUnavailable'));
  }

  queuedInputContext(state, source, assertCurrent).assertScope();
  source.row = { id: input.id, text: input.text };
  source.position = position;
  source.edit = { draft: source.editable.text };
}

export async function finishQueuedInputEdit(
  state: ChatState,
  id: string,
  action: Exclude<QueuedInputEditAction, { kind: 'begin' }>,
  assertCurrent: QueuedInputActionGuard,
  input: QueuedInputTarget | null,
  onRequest: () => void,
  onWithdrawal: (runId: string) => void,
  workspaceSessionId?: string,
  executionRuntimeId?: string,
): Promise<void> {
  const source = scopedSources(state).find(item => item.row?.id === id);
  const editable = source?.editable;
  if (!source?.edit || !editable || source.busy ||
      source.status === 'send-unknown' || source.status === 'withdrawal-unknown') {
    throw new Error(i18nService.t('coworkQueueEditUnavailable'));
  }
  const text = action.kind === 'cancel' ? editable.text : action.text.trim();
  if (action.kind === 'cancel' || text === editable.text) {
    if (!closeQueuedInputEditLocally(state, id)) {
      await submitReplacement(state, source, assertCurrent, 'followup', { onRequest, workspaceSessionId });
    }
    return;
  }
  if (source.status === 'edit-stale' || (source.status === 'queued' && input?.runId !== source.request.idempotencyKey)) {
    throw new Error(i18nService.t('coworkQueueEditUnavailable'));
  }

  if (resolveSlashInput(text, { executionRuntimeId }).command) {
    throw new Error(i18nService.t('coworkQueueCommandUnsupported'));
  }
  if (text.includes('\u0000')) throw new Error(i18nService.t('coworkQueueEditInvalidText'));
  const { message, attachments } = source.request;
  const prefix = message.slice(0, editable.start);
  const suffix = message.slice(editable.start + editable.text.length);
  // Replace just the typed span. The suffix can contain media paths and quoted messages.
  const separator = text && !editable.text && suffix && !suffix.startsWith('\n\n') ? '\n\n' : '';
  const updated = prefix + text + separator + (text ? suffix : suffix.replace(/^\n\n/, ''));
  if (!attachments?.length && !stripChatInputControls(updated).trim()) {
    throw new Error(i18nService.t('coworkQueueEditEmpty'));
  }
  await submitReplacement(state, source, assertCurrent, 'followup', {
    withdraw: source.status === 'queued' ? input ?? undefined : undefined,
    message: updated,
    editableText: text,
    onRequest,
    onWithdrawal,
    workspaceSessionId,
  });
}

async function submitReplacement(
  state: ChatState,
  source: Source,
  assertCurrent: QueuedInputActionGuard,
  selectQueueMode: 'followup' | (() => QueuedInputMode | Promise<QueuedInputMode>),
  input: {
    withdraw?: QueuedInputTarget;
    message?: string;
    editableText?: string;
    onRequest?: () => void;
    onWithdrawal?: (runId: string) => void;
    canWithdraw?: () => boolean;
    steerTargetRunId?: string;
    workspaceSessionId?: string;
  } = {},
): Promise<void> {
  const { client, assertScope, isScopeCurrent } = queuedInputContext(state, source, assertCurrent);
  const { request } = source;
  assertScope();
  source.busy = true;
  try {
    let message = input.message ?? request.message;
    const browser = parseBrowserAnnotationPrompt(message);
    const recording = browser?.recording;
    if (browser && recording && (recording.network || recording.networkInvalid ||
        (recording.recordingRef && input.workspaceSessionId))) {
      const prepared = input.workspaceSessionId
        ? await prepareBrowserRecordingForSend(
            { ...recording, id: request.idempotencyKey }, input.workspaceSessionId,
          )
        : withoutRecordingFilesForSend(recording);
      assertScope();
      const usable = prepared.steps.length > 0 || prepared.recordingRef !== undefined;
      if (!usable && !browser.userText.trim() && !request.attachments?.length) {
        throw new Error(i18nService.t('recordingNetworkOnlySubmission'));
      }
      const migrated = replaceBrowserGatewayRecording(message, usable ? prepared : undefined);
      if (!migrated) throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
      message = migrated;
    }
    if (input.withdraw) {
      if (input.canWithdraw?.() === false) return;
      input.onRequest?.();
      await withdrawQueuedSource(client, source, input.withdraw);
      if (isScopeCurrent()) input.onWithdrawal?.(input.withdraw.runId);
    }
    // The Gateway has removed this exact input. Presentation readiness is checked
    // before withdrawal; dispatch still requires current custody and authorization.
    const dispatchPhase = input.withdraw && typeof selectQueueMode === 'function' ? 'dispatch' : 'prepare';
    assertScope(dispatchPhase);

    // Once withdrawal is confirmed, the approved input still has to reach
    // native custody even if its original steer target is no longer confirmed.
    const selectedMode = typeof selectQueueMode === 'function' ? selectQueueMode() : selectQueueMode;
    const queueMode = typeof selectedMode === 'string' ? selectedMode : await selectedMode;
    if (typeof selectedMode !== 'string') assertScope(dispatchPhase);
    const idempotencyKey = QUEUED_INPUT_RUN_ID_PREFIX + crypto.randomUUID();
    const replacement = { ...request, message, queueMode, idempotencyKey };
    source.replacement = { request: replacement, editableText: input.editableText ?? source.editable?.text };
    source.status = 'send-unknown';
    let result;
    try {
      input.onRequest?.();
      if (queueMode === 'steer' && input.steerTargetRunId) {
        rememberLiveSteeringDispatch(state.transcript.activeTurn, {
          sessionId: request.sessionId,
          historyGeneration: state.transcript.historyGeneration,
          client,
          clientGeneration: client.generation,
        }, input.steerTargetRunId, idempotencyKey);
      }
      result = asRecord(await client.request('chat.send', replacement));
    } catch (error) {
      const failure = asRecord(error);
      // This exact rejection is emitted before native input admission.
      const settingsChanged = failure?.gatewayCode === 'INVALID_REQUEST' &&
        asRecord(failure.details)?.reason === 'session-settings-changed';
      if (failure?.requestSent === false || settingsChanged) {
        source.status = 'withdrawn';
        source.replacement = undefined;
        throw new Error(i18nService.t(settingsChanged
          ? 'coworkQueueSteerPermissionChanged' : 'coworkQueueSteerUnavailable'));
      }
      throw new QueuedInputOutcomeUnknownError();
    }
    if (result?.runId !== idempotencyKey || !['started', 'ok', 'accepted'].includes(String(result.status))) {
      throw new QueuedInputOutcomeUnknownError();
    }
    if (queueMode === 'steer') {
      // Transport acknowledgment is followed by a native custody receipt or durable input.
      source.replacement.acknowledged = true;
      return;
    }
    sources.get(owners.get(state) ?? state)?.delete(request.idempotencyKey);
    retainQueuedInputForSteering(state, replacement, input.editableText ?? source.editable?.text);
  } finally {
    source.busy = false;
  }
}

function queuedInputContext(state: ChatState, source: Source, assertCurrent: QueuedInputActionGuard) {
  const { client, transcript } = state;
  const generation = client?.generation;
  const historyGeneration = transcript.historyGeneration;
  const { request } = source;
  const isScopeCurrent = () => state.connected && state.client === client && client?.generation === generation &&
    state.sessionKey === request.sessionKey && state.currentSessionId === request.sessionId &&
    state.transcript === transcript && transcript.historyGeneration === historyGeneration;
  const assertScope = (phase: Parameters<QueuedInputActionGuard>[1] = 'prepare') => {
    if (!isScopeCurrent() || state.compactionInFlight ||
        (phase === 'prepare' && (state.historyReadFailed || state.historyPreparationPending))) {
      throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
    }
    assertCurrent(request.expectedPermissionMode, phase);
  };
  if (!client) throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
  return { client, assertScope, isScopeCurrent };
}

async function withdrawQueuedSource(
  client: NonNullable<ChatState['client']>,
  source: Source,
  input: QueuedInputTarget,
): Promise<void> {
  source.row = { id: input.id, text: input.text };
  let result;
  try {
    result = asRecord(await client.request('chat.abort', {
      sessionKey: source.request.sessionKey,
      runId: input.runId,
      discardPendingInput: true,
    }));
  } catch (error) {
    if (asRecord(error)?.requestSent === false) throw error;
    source.status = 'withdrawal-unknown';
    throw new QueuedInputOutcomeUnknownError();
  }
  if (result?.ok === true && result.aborted === false && Array.isArray(result.runIds) && !result.runIds.length) {
    if (source.edit) {
      source.status = 'edit-stale';
      throw new Error(i18nService.t('coworkQueueEditStale'));
    }
    throw new Error(i18nService.t('coworkQueueSteerUnavailable'));
  }
  if (result?.ok !== true || result.aborted !== true || !Array.isArray(result.runIds) ||
      result.runIds.length !== 1 || result.runIds[0] !== input.runId) {
    source.status = 'withdrawal-unknown';
    throw new QueuedInputOutcomeUnknownError();
  }
  source.status = 'withdrawn';
}
