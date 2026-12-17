import { setTimeout as delay } from 'node:timers/promises';

import type { LlmFailure } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';

export function rejectedChromeRequest(event: SessionEvent<'assistant/attempt'>) {
  const { turn, step, stream } = event.data;
  const terminal = stream.at(-1);
  // A provider rejection is retryable here only when its durable attempt
  // consists of the error itself, with no reasoning, text, or tool output.
  if (terminal?.type === 'chunk' && terminal.chunk.type === 'finish' && terminal.chunk.reason.kind === 'error' &&
      retryDelay(terminal.chunk.reason.failure) !== undefined && stream.slice(0, -1).every(record =>
        record.type === 'chunk' && record.chunk.type === 'usage' && record.chunk.usage.inputTokens === 0 &&
        record.chunk.usage.outputTokens === 0 && (record.chunk.usage.reasoningTokens ?? 0) === 0)) {
    return { turn, step };
  }
}

export function retryDelay(failure: LlmFailure) {
  // The adapter may infer RATE_LIMIT from error text, but only a real HTTP
  // rejection contributes status. Quota, transport and SSE errors stay final.
  if (failure.status !== 429 || failure.code !== 'RATE_LIMIT') return;
  const requested = failure.providerRetryAfterMs ?? 1500;
  if (Number.isFinite(requested) && requested > 0 && requested <= 30_000) return Math.max(1000, Math.ceil(requested));
}

export async function waitForChromeRetry(ms: number, signal: AbortSignal) {
  try {
    await delay(ms, undefined, { signal });
    return true;
  } catch (error) {
    if (!signal.aborted) throw error;
    return false;
  }
}
