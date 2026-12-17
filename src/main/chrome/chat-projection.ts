import type { ChromeActivity, ChromeActivityMarker } from '../../shared/chrome/session.js';
import { Phase, type SessionView } from '../../shared/protocol.js';
import { groupProjectedTurns, projectTextMessage, settledStatus, toolRunning, toolStatus,
  type ProjectedItem, type TurnEvidence } from '../clients/appServer/projection.js';
import { CodexTurnStatus } from '../clients/appServer/protocol/appServerWire.js';

type Message = SessionView['messages'][number];

function chromeItem(message: Message): ProjectedItem | undefined {
  const base = projectTextMessage(message);
  if (base) {
    if (message.role === 'user') {
      return {
        ...base, inputRunId: message.id,
        ...(message.attachments && { attachments: message.attachments.map((file, index) => ({
          ...file, source: 'attachment:' + message.id + ':' + index,
        })) }),
        ...(message.timestamp !== undefined && { display: { timestampMs: message.timestamp } }),
      };
    }
    if (message.role === 'assistant') {
      const rawMessage = message.model || message.timestamp ? {
        role: 'assistant', model: message.model, timestamp: message.timestamp,
        content: [{ type: 'text', text: message.text }],
      } : undefined;
      return { ...base, ...(rawMessage && { rawMessage }),
        display: { sourceId: message.id, timestampMs: message.timestamp, modelName: message.model } };
    }
    return { ...base, display: { sourceId: message.id, timestampMs: message.timestamp, model: message.model } };
  }
  if (message.phase === Phase.Preparing) return;
  const phase = message.phase;
  const known = phase === Phase.Cancelled || phase === Phase.Interrupted || phase === Phase.Unknown ? phase : toolStatus(message);
  return {
    type: 'toolCall', id: message.id, toolName: message.toolName ?? 'tool', toolUseId: message.callId ?? null,
    input: message.args ?? null, output: toolRunning(message) ? null : message.text,
    status: known, isError: message.isError === true || known === 'failed', display: { sourceId: message.id },
    ...(message.delivery && { rawMessage: { delivery: { mediaUrls: message.delivery.files.map(file => file.path) } } }),
    ...(message.browserScreenshot && { attachments: [{ ...message.browserScreenshot.file,
      source: 'attachment:' + message.browserScreenshot.seq + ':0' }] }),
  };
}

function chromeMarker(marker: ChromeActivityMarker, compacting?: ChromeActivity['compacting']): ProjectedItem {
  if (marker.kind === 'todo') return { type: 'systemMessage', id: marker.id,
    display: { kind: 'todo-progress', tasks: marker.tasks } };
  const { id, kind, status, summary, shadowedTokens, usage } = marker;
  return { type: 'systemMessage', id, status: compacting?.id === id ? 'inProgress' : status,
    display: { kind, ...(status === 'failed' && { keepVisible: true }) },
    rawMessage: { role: 'system', compaction: { kind, summary, shadowedTokens, usage } },
  };
}

function* chromeItems(view: SessionView): Iterable<[item: ProjectedItem, startsTurn?: boolean]> {
  const activity = view.chromeActivity;
  const markers = new Map<string | undefined, ChromeActivityMarker[]>();
  for (const marker of activity?.markers ?? []) {
    const list = markers.get(marker.afterMessageId);
    if (list) list.push(marker);
    else markers.set(marker.afterMessageId, [marker]);
  }
  function* anchoredItems(anchor?: string): Iterable<[item: ProjectedItem]> {
    for (const marker of markers.get(anchor) ?? []) yield [chromeMarker(marker, activity?.compacting)];
  }

  yield* anchoredItems();
  for (const message of view.messages) {
    const item = chromeItem(message);
    if (item) {
      yield [item, message.role === 'user' && !message.steering];
      if (message.mcpView) yield [{
        type: 'systemMessage', id: message.id + ':mcp-view', display: { kind: 'unsupported-content' },
      }];
    }
    yield* anchoredItems(message.id);
  }
}

export function chromeDisplay(view: SessionView) {
  const compacting = view.chromeActivity?.compacting;
  const wait = view.chromeRequestRetry?.wait;
  const activity = wait ? { stage: 'retrying', ...wait,
    retryAttempt: view.chromeRequestRetry?.attempt, lastAgentEventAt: wait.startedAt } : compacting && {
    stage: 'compacting', startedAt: compacting.startedAt, lastAgentEventAt: compacting.startedAt,
  };
  return { id: view.sessionId, turns: groupProjectedTurns(chromeItems(view)), ...(activity && { activity }) };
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
