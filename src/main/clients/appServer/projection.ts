import type { ExternalConversationEvent, ExternalThread } from '../../../shared/external-conversations.js';
import { Phase, type ChromeActivity, type ChromeActivityMarker, type SessionView } from '../../../shared/protocol.js';
import { AppServerNotificationMethod, type AppServerNotify, type AppServerResult } from './protocol/appServerProtocol.js';
import type { AppServerThreadMetadata } from './protocol/appServerTypes.js';
import { codexTurn, CodexTurnStatus } from './protocol/appServerWire.js';

type Message = SessionView['messages'][number];
type DisplayTurn = { id: string; items: AppServerResult[] };
export type TurnEvidence = Pick<ExternalConversationEvent, 'runId' | 'clientTurnId' | 'executionSettled'> &
  { view: Pick<SessionView, 'status' | 'outcome' | 'chromeRequestRetry'> };

export function threadMetadata(thread: ExternalThread): AppServerThreadMetadata {
  return {
    id: thread.id,
    name: thread.title,
    cwd: thread.cwd ?? '',
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    modelRef: thread.model,
    permissionMode: thread.permissionMode,
    status: thread.status,
    source: thread.source === 'chrome' ? 'appServer' : 'cli',
  };
}

function toolRunning(message: Message) {
  return message.phase === Phase.Running || message.phase === Phase.Waiting;
}

function item(message: Message, chrome: boolean): AppServerResult | undefined {
  if (message.role === 'user') {
    return {
      type: 'userMessage', id: message.id,
      ...(chrome && {
        inputRunId: message.id,
        ...(message.attachments && { attachments: message.attachments.map((file, index) => ({
          ...file, source: 'attachment:' + message.id + ':' + index,
        })) }),
        ...(message.timestamp !== undefined && { display: { timestampMs: message.timestamp } }),
      }),
      content: [{ type: 'text', text: message.text, text_elements: [] }],
    };
  }
  if (message.role === 'assistant') {
    const rawMessage = message.model || message.timestamp ? {
      role: 'assistant', model: message.model, timestamp: message.timestamp,
      content: [{ type: 'text', text: message.text }],
    } : undefined;
    return {
      type: 'agentMessage', id: message.id, text: message.text, phase: null,
      ...(chrome && rawMessage && { rawMessage }),
      ...(chrome && { display: { sourceId: message.id, timestampMs: message.timestamp, modelName: message.model } }),
    };
  }
  if (message.role === 'thinking') {
    return {
      type: 'reasoning', id: message.id, content: [message.text], summary: [],
      ...(chrome && { display: { sourceId: message.id, timestampMs: message.timestamp, model: message.model } }),
    };
  }
  if (message.phase === Phase.Preparing) return;
  const status = toolRunning(message) ? 'inProgress' : message.phase === Phase.Completed ? 'completed' : 'failed';
  if (chrome) {
    const phase = message.phase;
    const known = phase === Phase.Cancelled || phase === Phase.Interrupted || phase === Phase.Unknown ? phase : status;
    return {
      type: 'toolCall', id: message.id, toolName: message.toolName ?? 'tool', toolUseId: message.callId ?? null,
      input: message.args ?? null, output: toolRunning(message) ? null : message.text,
      status: known, isError: message.isError === true || known === 'failed', display: { sourceId: message.id },
      ...(message.delivery && { rawMessage: { delivery: { mediaUrls: message.delivery.files.map(file => file.path) } } }),
      ...(message.browserScreenshot && { attachments: [{ ...message.browserScreenshot.file,
        source: 'attachment:' + message.browserScreenshot.seq + ':0' }] }),
    };
  }
  let args: unknown = {};
  try { if (message.args) args = JSON.parse(message.args); } catch { args = message.args; }
  return {
    type: 'dynamicToolCall', id: message.id, namespace: 'dsh', tool: message.toolName ?? 'tool', arguments: args,
    status, contentItems: toolRunning(message) ? null : [{ type: 'inputText', text: message.text }],
    success: toolRunning(message) ? null : status === 'completed', durationMs: null,
  };
}

function chromeMarker(marker: ChromeActivityMarker, compacting?: ChromeActivity['compacting']): AppServerResult {
  if (marker.kind === 'todo') return { type: 'systemMessage', id: marker.id,
    display: { kind: 'todo-progress', tasks: marker.tasks } };
  const { id, kind, status, summary, shadowedTokens, usage } = marker;
  return { type: 'systemMessage', id, status: compacting?.id === id ? 'inProgress' : status,
    display: { kind, ...(status === 'failed' && { keepVisible: true }) },
    rawMessage: { role: 'system', compaction: { kind, summary, shadowedTokens, usage } },
  };
}

function group(view: SessionView, chrome: boolean): DisplayTurn[] {
  const turns: DisplayTurn[] = [];
  const activity = chrome ? view.chromeActivity : undefined;
  const markers = new Map<string | undefined, ChromeActivityMarker[]>();
  for (const marker of activity?.markers ?? []) {
    const list = markers.get(marker.afterMessageId);
    if (list) list.push(marker);
    else markers.set(marker.afterMessageId, [marker]);
  }
  let turn: DisplayTurn | undefined;
  const appendMarkers = (anchor?: string) => {
    const anchored = markers.get(anchor);
    if (!anchored) return;
    if (!turn) {
      turn = { id: anchored[0].id, items: [] };
      turns.push(turn);
    }
    for (const marker of anchored) turn.items.push(chromeMarker(marker, activity?.compacting));
  };
  appendMarkers();
  for (const message of view.messages) {
    const entry = item(message, chrome);
    if (entry) {
      if (!turn || message.role === 'user' && !message.steering) {
        turn = { id: message.id, items: [] };
        turns.push(turn);
      }
      turn.items.push(entry);
      if (chrome && message.mcpView) turn.items.push({
        type: 'systemMessage', id: message.id + ':mcp-view', display: { kind: 'unsupported-content' },
      });
    }
    appendMarkers(message.id);
  }
  return turns;
}

export function chromeDisplay(view: SessionView) {
  const compacting = view.chromeActivity?.compacting;
  const wait = view.chromeRequestRetry?.wait;
  const activity = wait ? { stage: 'retrying', ...wait,
    retryAttempt: view.chromeRequestRetry?.attempt, lastAgentEventAt: wait.startedAt } : compacting && {
    stage: 'compacting', startedAt: compacting.startedAt, lastAgentEventAt: compacting.startedAt,
  };
  return { id: view.sessionId, turns: group(view, true), ...(activity && { activity }) };
}

export function historyTurns(view: SessionView, runs: TurnEvidence[]): AppServerResult[] {
  return group(view, false).map(turn => {
    const evidence = runs.find(candidate => candidate.runId === turn.id);
    const status = evidence?.executionSettled ? settledStatus(evidence) :
      (view.runId === turn.id && view.status !== 'unknown' || evidence && evidence.view.status !== 'unknown')
        ? CodexTurnStatus.InProgress : CodexTurnStatus.Failed;
    const error = status !== CodexTurnStatus.Failed ? undefined :
      evidence?.executionSettled ? 'Execution failed.' : 'EXECUTION_UNKNOWN: native completion is unavailable.';
    return {
      ...codexTurn(evidence?.clientTurnId ?? turn.id, status, { error }),
      itemsView: 'full', items: turn.items,
    };
  });
}

export function settledStatus(event: TurnEvidence): CodexTurnStatus {
  return event.view.outcome === 'completed' ? CodexTurnStatus.Completed :
    event.view.outcome === 'aborted' ? CodexTurnStatus.Interrupted : CodexTurnStatus.Failed;
}

export function activeTurn(event: TurnEvidence) {
  const status = event.executionSettled ? settledStatus(event) :
    event.view.status === 'unknown' ? 'unknown' : CodexTurnStatus.InProgress;
  return { id: event.clientTurnId, nativeRunId: event.runId, status, executionSettled: event.executionSettled === true,
    ...chromeRetryStatus(event.view) };
}

export function chromeRetryStatus(view: TurnEvidence['view']) {
  const retry = view.chromeRequestRetry;
  return retry && { retryAttempt: retry.attempt, retryWaiting: !!retry.wait };
}

export class TurnProgress {
  private running = new Map<string, Message>();
  private ended = new Set<string>();

  constructor(private readonly notify: AppServerNotify) {}

  publish(event: ExternalConversationEvent) {
    const allRows = event.view.messages;
    const first = allRows.findIndex(row => row.role === 'user' && row.id === event.runId);
    if (first >= 0) {
      let last = allRows.findIndex((row, index) => index > first && row.role === 'user' && !row.steering);
      if (last < 0) last = allRows.length;
      for (const row of allRows.slice(first, last)) this.update(event, row);
    }
    if (event.executionSettled) {
      for (const row of this.running.values()) this.complete(event, row);
    }
  }

  private update(event: ExternalConversationEvent, row: Message) {
    if (row.phase === Phase.Preparing || this.ended.has(row.id)) return;
    const value = item(row, false);
    if (!value) return;
    const previous = this.running.get(row.id);
    if (!previous) {
      const initial =
        row.role === 'assistant' ? { ...value, text: '' } :
          row.role === 'thinking' ? { ...value, content: [] } :
            row.role === 'tool' ? { ...value, status: 'inProgress', contentItems: null, success: null } : value;
      this.notify(AppServerNotificationMethod.ItemStarted, {
        threadId: event.sessionId, turnId: event.clientTurnId, item: initial, startedAtMs: row.timestamp ?? Date.now(),
      });
    }
    this.running.set(row.id, row);
    if (row.role === 'assistant' || row.role === 'thinking') {
      const before = previous?.text ?? '';
      if (row.text.startsWith(before) && row.text.length > before.length) {
        const reasoning = row.role === 'thinking';
        this.notify(reasoning ? AppServerNotificationMethod.ReasoningTextDelta : AppServerNotificationMethod.AgentMessageDelta, {
          threadId: event.sessionId, turnId: event.clientTurnId, itemId: row.id, delta: row.text.slice(before.length),
          ...(reasoning && { contentIndex: 0 }),
        });
      }
    } else if (row.role !== 'tool' || !toolRunning(row)) this.complete(event, row);
  }

  private complete(event: ExternalConversationEvent, row: Message) {
    const completed = item(
      row.role === 'tool' && toolRunning(row) ? { ...row, phase: Phase.Unknown } : row,
      false,
    );
    if (!completed) return;
    this.running.delete(row.id);
    this.ended.add(row.id);
    this.notify(AppServerNotificationMethod.ItemCompleted, {
      threadId: event.sessionId, turnId: event.clientTurnId, item: completed, completedAtMs: Date.now(),
    });
  }
}
