import type { Context } from '@deepseek-ai/cordis';
import { type SessionEvent, SessionId } from '@deepseek-ai/dsh-session';
import type { ReportedUsage, UsageDay, UsageDays, UsageSummary } from '../../shared/app/application-settings.js';
import type { ContextUsage } from '../../shared/protocol.js';
import { attachmentCount, attachmentReferences } from './attachments.js';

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
  const result = emptyUsage();
  for (const event of events) {
    if (event.type === 'assistant/message') addUsage(result, event.data.usage);
  }
  return result;
}

function emptyUsage(): ReportedUsage {
  return { steps: 0, reported: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function addUsage(result: ReportedUsage, usage: SessionEvent<'assistant/message'>['data']['usage']) {
  result.steps++;
  if (!usage) return 0;
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage;
  const counts = [inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens];
  if (!counts.every(n => Number.isSafeInteger(n) && n >= 0) || !counts.some(n => n > 0)) return 0;
  result.reported++;
  // DSH inputTokens excludes cache reads and writes. Output includes reasoning.
  const input = inputTokens + cacheReadTokens + cacheWriteTokens;
  result.input += input;
  result.output += outputTokens;
  result.cacheRead += cacheReadTokens;
  result.cacheWrite += cacheWriteTokens;
  return input + outputTokens;
}

function dateKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

const maxSessions = 250;
const maxEvents = 80_000;
const maxSessionBytes = 32 * 1024 * 1024;
const maxTotalBytes = 128 * 1024 * 1024;

export async function readUsage(ctx: Context, entries: readonly { id: string; updatedAt: number }[], count: UsageDays,
  requestSignal: AbortSignal): Promise<UsageSummary> {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - count + 1);
  const start = first.getTime();
  const buckets = new Map<string, UsageDay>();
  for (let day = 0; day < count; day++) {
    const date = dateKey(first);
    buckets.set(date, { date, ...emptyUsage(), prompts: 0, toolCalls: 0, errors: 0, attachments: 0 });
    first.setDate(first.getDate() + 1);
  }
  const models = new Map<string, number>();
  const tools = new Map<string, number>();
  const add = (rows: Map<string, number>, name: string, value: number) => rows.set(name, (rows.get(name) ?? 0) + value);
  const rank = (rows: Map<string, number>) => [...rows].sort((a, b) => b[1] - a[1])
    .map(([name, value]) => ({ name, value }));
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(3000)]);
  const candidates = entries.toSorted((a, b) => b.updatedAt - a.updatedAt);
  let partial = candidates.length > maxSessions;
  let remaining = maxEvents;
  let remainingBytes = maxTotalBytes;
  let activeSessions = 0;
  for (const { id } of candidates.slice(0, maxSessions)) {
    if (signal.aborted || !remaining) { partial = true; break; }
    try {
      const key = SessionId(id);
      // JSONL may load an entire physical generation even for a bounded logical read.
      const size = (await ctx.sessionPersistence.stat(key, { signal }))?.sizeBytes;
      if (size === undefined || size > maxSessionBytes || size > remainingBytes) { partial = true; continue; }
      remainingBytes -= size;
      const reader = await ctx.sessionPersistence.open(key, 'read', { signal });
      try {
        // Inherited events are copied history, so count each session's own suffix.
        const { events } = await reader.read(reader.inheritedEventCount, remaining + 1, { signal });
        const limit = Math.min(events.length, remaining);
        if (events.length > limit) partial = true;
        remaining -= limit;
        let active = false;
        for (let index = 0; index < limit; index++) {
          const event = events[index];
          if (event.time < start || event.time > now.getTime()) continue;
          const row = buckets.get(dateKey(new Date(event.time)));
          if (!row) continue;
          switch (event.type) {
            case 'user/message':
              if (event.data.source.kind !== 'user') continue;
              row.prompts++;
              row.attachments += attachmentCount(event.data.content, attachmentReferences(event.data.source));
              break;
            case 'assistant/message': {
              const value = addUsage(row, event.data.usage);
              if (value) add(models, event.data.message.source.model, value);
              break;
            }
            case 'tool/call':
              row.toolCalls++;
              add(tools, event.data.name, 1);
              break;
            case 'turn/end':
              if (!['error', 'max-tokens'].includes(event.data.reason.kind)) continue;
              row.errors++;
              break;
            default: continue;
          }
          active = true;
        }
        if (active) activeSessions++;
      } finally {
        await reader.close();
      }
    } catch {
      partial = true;
    }
  }
  requestSignal.throwIfAborted();
  return { days: [...buckets.values()], activeSessions, models: rank(models), tools: rank(tools), partial };
}
