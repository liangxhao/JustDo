import type { Context } from '@deepseek-ai/cordis';
import { type SessionEvent, SessionId } from '@deepseek-ai/dsh-session';

function isTurnBoundary(event: SessionEvent) {
  return event.type === 'turn/start' || event.type === 'turn/end';
}

export async function readScheduleResult(ctx: Context, id: string, messageId: string) {
  const key = SessionId(id);
  const signal = AbortSignal.timeout(4000);
  const size = (await ctx.sessionPersistence.stat(key, { signal }))?.sizeBytes;
  if (size === undefined || size > 32 * 1024 * 1024) return;
  const reader = await ctx.sessionPersistence.open(key, 'read', { signal });
  try {
    const { events } = await reader.read(undefined, 80_001, { signal });
    if (events.length > 80_000) return;
    const matchesInput = (event: SessionEvent) => event.type === 'user/message' && event.data.id === messageId;
    const input = events.findIndex(matchesInput);
    if (input < 0 || input !== events.findLastIndex(matchesInput)) return;
    const message = events[input];
    if (message.type !== 'user/message' || message.surfaceOp !== 'append' || String(message.data.source.kind) !== 'schedule') return;

    const start = events.findLastIndex((event, index) => index < input && isTurnBoundary(event));
    const end = events.findIndex((event, index) => index > input && isTurnBoundary(event));
    const opened = events[start];
    const terminal = events[end];
    if (opened?.type !== 'turn/start' || opened.seq < reader.inheritedEventCount ||
        terminal?.type !== 'turn/end' || terminal.data.turn !== opened.data.turn || terminal.data.reason.kind !== 'completed') return;

    const turn = events.slice(start + 1, end);
    const finalStep = turn.findLast(event => event.type === 'step/end' && event.data.turn === opened.data.turn);
    if (finalStep?.type !== 'step/end') return;
    const replies = turn.filter(event => event.type === 'assistant/message' && event.surfaceOp === 'append' &&
      event.data.turn === finalStep.data.turn && event.data.step === finalStep.data.step && !event.data.interrupted);
    const [reply] = replies;
    if (replies.length !== 1 || reply.type !== 'assistant/message' || reply.seq <= message.seq) return;
    const text = reply.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n').trim();
    if (text) return text.length <= 16_000 ? text : text.slice(0, 16_000).trimEnd() + '…';
  } finally {
    await reader.close();
  }
}
