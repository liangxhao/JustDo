import type { ExternalConversationEvent, ExternalThread } from '../../../shared/external-conversations.js';
import { Phase, type SessionView } from '../../../shared/protocol.js';
import { AppServerNotificationMethod, type AppServerNotify, type AppServerResult } from './protocol/appServerProtocol.js';
import type { AppServerThreadMetadata } from './protocol/appServerTypes.js';
import { codexTurn, CodexTurnStatus } from './protocol/appServerWire.js';

type Message = SessionView['messages'][number];
export type ProjectedItem = AppServerResult & { id: string };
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

export function toolRunning(message: Message) {
  return message.phase === Phase.Running || message.phase === Phase.Waiting;
}

export function toolStatus(message: Message) {
  return toolRunning(message) ? 'inProgress' : message.phase === Phase.Completed ? 'completed' : 'failed';
}

export function projectTextMessage(message: Message): ProjectedItem | undefined {
  if (message.role === 'user') {
    return {
      type: 'userMessage', id: message.id,
      content: [{ type: 'text', text: message.text, text_elements: [] }],
    };
  }
  if (message.role === 'assistant') return { type: 'agentMessage', id: message.id, text: message.text, phase: null };
  if (message.role === 'thinking') return { type: 'reasoning', id: message.id, content: [message.text], summary: [] };
}

function codexItem(message: Message): ProjectedItem | undefined {
  const text = projectTextMessage(message);
  if (text) return text;
  if (message.phase === Phase.Preparing) return;
  const status = toolStatus(message);
  let args: unknown = {};
  try { if (message.args) args = JSON.parse(message.args); } catch { args = message.args; }
  return {
    type: 'dynamicToolCall', id: message.id, namespace: 'dsh', tool: message.toolName ?? 'tool', arguments: args,
    status, contentItems: toolRunning(message) ? null : [{ type: 'inputText', text: message.text }],
    success: toolRunning(message) ? null : status === 'completed', durationMs: null,
  };
}

export function groupProjectedTurns(rows: Iterable<[item: ProjectedItem, startsTurn?: boolean]>): DisplayTurn[] {
  const turns: DisplayTurn[] = [];
  let turn: DisplayTurn | undefined;
  for (const [item, startsTurn] of rows) {
    if (!turn || startsTurn) {
      turn = { id: item.id, items: [] };
      turns.push(turn);
    }
    turn.items.push(item);
  }
  return turns;
}

function* codexItems(messages: readonly Message[]): Iterable<[item: ProjectedItem, startsTurn?: boolean]> {
  for (const message of messages) {
    const item = codexItem(message);
    if (item) yield [item, message.role === 'user' && !message.steering];
  }
}

export function historyTurns(view: SessionView, runs: TurnEvidence[]): AppServerResult[] {
  return groupProjectedTurns(codexItems(view.messages)).map(turn => {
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
    const value = codexItem(row);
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
    const completed = codexItem(row.role === 'tool' && toolRunning(row) ? { ...row, phase: Phase.Unknown } : row);
    if (!completed) return;
    this.running.delete(row.id);
    this.ended.add(row.id);
    this.notify(AppServerNotificationMethod.ItemCompleted, {
      threadId: event.sessionId, turnId: event.clientTurnId, item: completed, completedAtMs: Date.now(),
    });
  }
}
