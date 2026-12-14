import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { ReportedUsage } from '../application-settings.js';
import type { ContextUsage } from '../protocol.js';

interface ContextModel {
  provider: string;
  model: string;
  contextWindow?: number;
  estimatedWindow: boolean;
}

function knownWindow(value: number | undefined) {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

// Harness context pressure is a single request's prompt-side usage, including
// cache traffic. Retain the last reported value until another request reports it.
export function reportedContextUsage(events: readonly SessionEvent[], model: ContextModel, previous?: ContextUsage): ContextUsage | undefined {
  const resolvedWindow = knownWindow(model.contextWindow);
  let contextWindow = resolvedWindow ?? previous?.contextWindow;
  let usedTokens = previous?.usedTokens;
  for (const event of events) {
    if (event.type === 'request/context') {
      if (event.data.provider === model.provider && event.data.model === model.model) {
        contextWindow = resolvedWindow ?? knownWindow(event.data.contextWindow);
      }
    } else if (event.type === 'assistant/message') {
      const { source } = event.data.message;
      const usage = event.data.usage;
      if (source.provider !== model.provider || source.model !== model.model || !usage) continue;
      const prompt = [usage.inputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0];
      if (!prompt.every(value => Number.isSafeInteger(value) && value >= 0)) continue;
      const count = prompt[0] + prompt[1] + prompt[2];
      if (Number.isSafeInteger(count) && count > 0) usedTokens = count;
    }
  }
  if (contextWindow === undefined && usedTokens === undefined) return;
  return { contextWindow, usedTokens, estimatedWindow: contextWindow !== undefined && model.estimatedWindow ? true : undefined };
}

// Count the committed message once. Packed stream chunks may carry the same
// accounting again, and Pi returns all-zero counters when usage is unavailable.
export function reportedUsage(events: readonly SessionEvent[]): ReportedUsage {
  const result = { steps: 0, reported: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const event of events) {
    if (event.type !== 'assistant/message') continue;
    result.steps++;
    if (!event.data.usage) continue;
    const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = event.data.usage;
    const counts = [inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens];
    if (!counts.every(n => Number.isSafeInteger(n) && n >= 0) || !counts.some(n => n > 0)) continue;
    result.reported++;
    // DSH inputTokens excludes cache reads and writes. Output includes reasoning.
    result.input += inputTokens + cacheReadTokens + cacheWriteTokens;
    result.output += outputTokens;
    result.cacheRead += cacheReadTokens;
    result.cacheWrite += cacheWriteTokens;
  }
  return result;
}
