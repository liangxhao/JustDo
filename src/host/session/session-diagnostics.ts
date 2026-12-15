import type { Context } from '@deepseek-ai/cordis';
import { type SessionEvent, SessionId } from '@deepseek-ai/dsh-session';

import { Phase, type SessionDiagnostics, SessionRuntimeEvent as Event } from '../../shared/protocol.js';
import { COMPLETIONS_PROVIDER, modelFailure } from '../providers/model.js';
import { resultPhase } from './projection.js';
import { reportedUsage } from './usage.js';
import { isConversationInput, recordAutomaticInputs } from './conversation-inputs.js';

const maxSessionBytes = 32 * 1024 * 1024;
const maxEvents = 80_000;
const maxLogEvents = 1000;

function toolCallSequence(events: readonly SessionEvent[], result: SessionEvent<typeof Event.ToolResult>, from: number) {
  return result.sourceEventSeqs?.find(seq => {
    if (seq < from) return false;
    const call = events[seq];
    return call?.type === Event.ToolCall && call.data.turn === result.data.turn && call.data.step === result.data.step &&
      call.data.callId === result.data.message.toolCallId;
  });
}

function runtimeLog(events: readonly SessionEvent[], from: number): NonNullable<SessionDiagnostics['log']> {
  const records: NonNullable<SessionDiagnostics['log']>['events'] = [];
  let declaredTools = new Set<string>();
  for (const event of events) {
    const { type, time, data, seq } = event;
    if (type === 'request/header') declaredTools = new Set(data.header.tools?.map(tool => tool.name));
    if (seq < from) continue;
    switch (type) {
      case Event.TurnStart:
        records.push({ type, time, turn: data.turn });
        break;
      case Event.TurnEnd:
        records.push({ type, time, turn: data.turn, result: data.reason.kind,
          failure: data.reason.kind === 'error' ? modelFailure(data.reason.error) : undefined });
        break;
      case Event.StepStart:
      case Event.StepEnd:
        records.push({ type, time, turn: data.turn, step: data.step });
        break;
      case Event.ToolCall:
        records.push({ type, time, turn: data.turn, step: data.step, call: seq,
          tool: declaredTools.has(data.name) ? data.name : undefined });
        break;
      case Event.ToolResult:
        if (event.surfaceOp === 'append') records.push({ type, time, turn: data.turn, step: data.step,
          call: toolCallSequence(events, event, from), outcome: resultPhase(data) });
        break;
    }
  }
  return { events: records.slice(-maxLogEvents), omitted: Math.max(0, records.length - maxLogEvents) };
}

export async function readSessionDiagnostics(ctx: Context, id: string, includeLog: boolean) {
  const key = SessionId(id);
  const signal = AbortSignal.timeout(4000);
  const size = (await ctx.sessionPersistence.stat(key, { signal }))?.sizeBytes;
  if (size === undefined || size > maxSessionBytes) throw new Error('Session is unavailable for inspection');
  const reader = await ctx.sessionPersistence.open(key, 'read', { signal });
  try {
    const { events } = await reader.read(undefined, maxEvents + 1, { signal });
    if (events.length > maxEvents) throw new Error('Session exceeds the inspection limit');
    // A fork can append synthetic end events immediately after its inherited prefix.
    const inherited = reader.inheritedEventCount;
    const start = inherited ? events.findIndex(event => event.seq >= inherited && event.type === Event.TurnStart) : 0;
    const from = start < 0 ? events.length : start;
    const own = events.slice(from);
    const models = new Set<string>();
    const failedCalls = new Set<number>();
    const summary: Omit<SessionDiagnostics, 'status' | 'permissionMode'> = {
      createdAt: reader.header.createdAt, lastActiveAt: reader.header.createdAt, cwd: reader.header.cwd,
      inputs: 0, replies: 0, toolCalls: 0, toolFailures: 0, models: [],
      usage: reportedUsage(own.filter(event => event.type === 'assistant/message' && event.surfaceOp === 'append')),
    };
    let openTurn: { number: number; time: number } | undefined;
    const automatic = new Set<string>();
    for (const event of events) {
      const local = event.seq >= from;
      switch (event.type) {
        case 'agent/inbox/spliced':
          recordAutomaticInputs(event, automatic);
          continue;
        case 'user/message':
          if (!isConversationInput(event, automatic) || event.surfaceOp !== 'append') continue;
          summary.inputs++;
          break;
        case 'assistant/message': {
          const { content, source } = event.data.message;
          if (event.surfaceOp !== 'append') continue;
          if (content.some(block => (block.type === 'text' ||
              (block.type === 'reasoning' && source.provider === COMPLETIONS_PROVIDER)) && block.text.trim())) summary.replies++;
          if (local) models.add(source.model);
          break;
        }
        case Event.ToolCall:
          summary.toolCalls++;
          break;
        case Event.ToolResult: {
          if (event.surfaceOp !== 'append') continue;
          if (local && resultPhase(event.data) === Phase.Failed) {
            const call = toolCallSequence(events, event, from);
            if (call !== undefined) failedCalls.add(call);
          }
          break;
        }
        case Event.TurnStart:
          if (local) openTurn = { number: event.data.turn, time: event.time };
          break;
        case Event.TurnEnd:
          if (local && openTurn && event.data.turn === openTurn.number) {
            const { reason } = event.data;
            summary.lastTurn = { number: openTurn.number, time: event.time,
              elapsedMs: Math.max(0, event.time - openTurn.time), result: reason.kind,
              failure: reason.kind === 'error' ? modelFailure(reason.error) : undefined };
            openTurn = undefined;
          }
          break;
        default: continue;
      }
      if (local) summary.lastActiveAt = Math.max(summary.lastActiveAt, event.time);
    }
    summary.models = [...models];
    summary.toolFailures = failedCalls.size;
    if (includeLog) summary.log = runtimeLog(events, from);
    return summary;
  } finally {
    await reader.close();
  }
}
