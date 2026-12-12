import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { ReportedUsage } from '../application-settings.js';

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
