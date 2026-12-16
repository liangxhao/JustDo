import { createHash } from 'node:crypto';
import type { SessionEvent } from '@deepseek-ai/dsh-session';

export interface AppHistoryView {
  input: Record<string, unknown>;
  result: unknown;
}

export function appResultIdentity(event: SessionEvent<'tool/result'>) {
  const { turn, step, message } = event.data;
  return createHash('sha256').update(JSON.stringify([event.seq, event.time, turn, step, message.toolCallId])).digest('hex');
}

export function viewKey(meta: unknown) {
  if (meta && typeof meta === 'object' && 'mcpView' in meta && typeof meta.mcpView === 'string' &&
      /^[a-f0-9]{64}$/.test(meta.mcpView)) return meta.mcpView;
}

// Only the owning service receives its own exact input/result. Never derive
// parameters from chat text, an unverified tool name or a renderer payload.
export function readView(events: readonly SessionEvent[], seq: number, name: string, key: string,
  directArguments = false, resultId?: string): AppHistoryView {
  const result = events.find(event => event.seq === seq);
  if (result?.type !== 'tool/result' || result.data.message.isError) throw new Error('Missing tool result');
  if (resultId !== undefined && appResultIdentity(result) !== resultId) throw new Error('Tool result changed');
  const { meta, message, turn, step } = result.data;
  if (!meta || typeof meta !== 'object' || !('result' in meta) || viewKey(meta) !== key)
    throw new Error('Application changed');
  const call = events.find(event => event.type === 'tool/call' && result.sourceEventSeqs?.includes(event.seq) &&
    event.data.turn === turn && event.data.step === step && event.data.callId === message.toolCallId && event.data.name === name);
  if (call?.type !== 'tool/call') throw new Error('Missing tool input');
  const args = JSON.parse(call.data.arguments);
  const input = directArguments ? args : args?.arguments;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid tool input');
  return { input: input as Record<string, unknown>, result: meta.result };
}
