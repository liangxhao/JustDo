import type { OpenClawPluginApi } from 'openclaw/plugin-sdk/core';

// Resolve SDK dependencies while OpenClaw is loading the plugin in its resolver scope.
import { truncateSanitizedExternalContent, wrapExternalContent } from 'openclaw/plugin-sdk/security-runtime';
import {
  DEFAULT_MAX_LIVE_TOOL_RESULT_CHARS,
  estimateToolResultTextChars,
  resolveLiveToolResultMaxChars,
} from 'openclaw/plugin-sdk/text-utility-runtime';

const TOOL_SEARCH = 'tool_search';
const API_ARRAY_FRAME = /\n<<<EXTERNAL_UNTRUSTED_CONTENT id="([a-f0-9]{16})">>>\nSource: API\n---\n(\[[\s\S]*?)\n<<<END_EXTERNAL_UNTRUSTED_CONTENT id="\1">>>/u;
const MAX_SUMMARY_BYTES = 8_000;
const MAX_DESCRIPTION_CHARS = 100;
const MAX_RECENT_CONTEXTS = 256;
const RANK_GUIDANCE = 'Rank 1 is the top search match. ';
const DESCRIBE_GUIDANCE = 'Descriptions may be excerpts. Use tool_describe with the exact id for the full description or input schema.';

type ToolSearchCandidate = { id: string };
type ToolSummary = { id: string; rank: number; source?: 'mcp'; descriptionChars?: string[] };
type McpGroup = { mcp: string; tools: ToolSummary[] };
type RunIdentity = { runId?: string; sessionId?: string; sessionKey?: string };
type TextSize = { bytes: number; weightedChars: number; contextChars: number };

function contextKey({ runId, sessionId, sessionKey }: RunIdentity, ...parts: Array<string | undefined>) {
  if (runId && sessionId && sessionKey && parts.every(Boolean)) {
    return JSON.stringify([runId, sessionId, sessionKey, ...parts]);
  }
}

function remember<T>(contexts: Map<string, T>, key: string, value: T) {
  contexts.delete(key);
  contexts.set(key, value);
  if (contexts.size > MAX_RECENT_CONTEXTS) {
    const oldest = contexts.keys().next().value;
    if (oldest !== undefined) contexts.delete(oldest);
  }
}

function fitsBudget(size: TextSize, budget: TextSize) {
  return size.bytes <= budget.bytes
    && size.weightedChars <= budget.weightedChars
    && size.contextChars <= budget.contextChars;
}

function subtractSize(total: TextSize, size: TextSize): TextSize {
  return {
    bytes: total.bytes - size.bytes,
    weightedChars: total.weightedChars - size.weightedChars,
    contextChars: total.contextChars - size.contextChars,
  };
}

function isToolSearchCandidate(value: unknown): value is ToolSearchCandidate {
  return value !== null && typeof value === 'object' && 'id' in value
    && typeof value.id === 'string' && value.id.trim() !== '';
}

function summarizeCandidates(
  candidates: ToolSearchCandidate[],
  nativeBudget: TextSize,
  measure: (text: string) => TextSize,
): string | undefined {
  const summaryBudget: TextSize = { ...nativeBudget, bytes: MAX_SUMMARY_BYTES };
  const rows: Array<ToolSummary | McpGroup> = [];
  const groups = new Map<string, McpGroup>();
  const flatTools: ToolSummary[] = [];
  for (const value of candidates) {
    const source = 'source' in value && value.source === 'mcp' ? value.source : undefined;
    const description = 'description' in value && typeof value.description === 'string'
      ? truncateSanitizedExternalContent(value.description, MAX_DESCRIPTION_CHARS).text.trim()
      : undefined;
    const tool = { id: value.id, rank: flatTools.length + 1, descriptionChars: description ? Array.from(description) : undefined };
    const flatTool: ToolSummary = { ...tool, source };
    flatTools.push(flatTool);
    const mcp = source && 'mcp' in value ? value.mcp : undefined;
    if (!mcp || typeof mcp !== 'object' || !('serverName' in mcp) || typeof mcp.serverName !== 'string' || !mcp.serverName) {
      rows.push(flatTool);
      continue;
    }

    let group = groups.get(mcp.serverName);
    if (!group) {
      group = { mcp: mcp.serverName, tools: [] };
      groups.set(mcp.serverName, group);
      rows.push(group);
    }
    group.tools.push(tool);
  }

  const wrapSummary = (entries: unknown, guidance = DESCRIBE_GUIDANCE) => {
    const text = `${guidance}\n\n${wrapExternalContent(JSON.stringify(entries), { source: 'api' })}`;
    if (fitsBudget(measure(text), summaryBudget)) return text;
  };
  const excerpt = (tool: ToolSummary, length: number) => tool.descriptionChars?.slice(0, length).join('').trimEnd() || undefined;
  const commaSize = measure(',');
  const fieldSize = (description?: string): TextSize => {
    if (!description) return { bytes: 0, weightedChars: 0, contextChars: 0 };
    // Inserting the field removes its two braces and adds one comma.
    return subtractSize(measure(JSON.stringify({ description })), commaSize);
  };
  const fitDescriptions = (entries: typeof rows, showRank: boolean) => {
    const render = (descriptionFor: (tool: ToolSummary) => string | undefined) => {
      const summarizeTool = (tool: ToolSummary) => ({
        id: tool.id,
        source: tool.source,
        rank: showRank ? tool.rank : undefined,
        description: descriptionFor(tool),
      });
      const visible = entries.map(row => 'mcp' in row
        ? { mcp: row.mcp, tools: row.tools.map(summarizeTool) }
        : summarizeTool(row));
      return wrapSummary(visible, showRank ? RANK_GUIDANCE + DESCRIBE_GUIDANCE : DESCRIBE_GUIDANCE);
    };
    const renderWithLimit = (maxChars: number) => render(tool => excerpt(tool, maxChars));
    const full = renderWithLimit(MAX_DESCRIPTION_CHARS);
    if (full) return full;
    let best = renderWithLimit(0);
    if (!best) return;

    // Fit a shared description length against the final wrapped byte budget.
    let fit = 0;
    let overflow = MAX_DESCRIPTION_CHARS;
    while (overflow - fit > 1) {
      const limit = Math.floor((fit + overflow) / 2);
      const summary = renderWithLimit(limit);
      if (summary) {
        best = summary;
        fit = limit;
      } else {
        overflow = limit;
      }
    }
    // Spend bytes left over from the shared limit on higher-ranked descriptions first.
    const excerpts = new Map<number, string>();
    let remaining = subtractSize(summaryBudget, measure(best));
    for (const tool of flatTools) {
      if (!remaining.bytes || !remaining.weightedChars || !remaining.contextChars) break;
      const base = excerpt(tool, fit);
      const baseSize = fieldSize(base);
      for (let length = tool.descriptionChars?.length ?? 0; length > fit; length -= 1) {
        const description = excerpt(tool, length);
        if (!description || description === base) break;
        const extra = subtractSize(fieldSize(description), baseSize);
        if (!fitsBudget(extra, remaining)) continue;
        excerpts.set(tool.rank, description);
        remaining = subtractSize(remaining, extra);
        break;
      }
    }
    return excerpts.size ? render(tool => excerpts.get(tool.rank) ?? excerpt(tool, fit)) ?? best : best;
  };
  const showRank = rows.flatMap(row => 'mcp' in row ? row.tools : [row])
    .some((tool, index) => tool.rank !== index + 1);
  const summary = fitDescriptions(rows, showRank)
    ?? (groups.size > 0 ? fitDescriptions(flatTools, false) : undefined);
  if (summary) return summary;

  const ids = flatTools.map(({ id }) => ({ id }));
  const allIds = wrapSummary(ids);
  if (allIds) return allIds;

  // Keep whole IDs in search order if the result cannot carry every candidate.
  const fitting: typeof ids = [];
  let partial: string | undefined;
  for (const candidate of ids) {
    const next = wrapSummary([...fitting, candidate]);
    if (!next) continue;
    fitting.push(candidate);
    partial = next;
  }
  return partial;
}

/** Recover complete tool identities before the truncated network text reaches the model. */
export function registerToolSearchResultPolicy(api: Pick<OpenClawPluginApi, 'on' | 'registerAgentToolResultMiddleware'>): void {
  const budgets = new Map<string, number>();
  const searchAttempts = new Map<string, string>();
  let nativeApiPreamble: string | undefined;
  api.on('model_call_started', (event, ctx) => {
    const attempt = contextKey(ctx, ctx.trace?.traceId, ctx.trace?.parentSpanId);
    const tokens = event.contextTokenBudget;
    if (attempt && tokens !== undefined && Number.isFinite(tokens) && tokens > 0) remember(budgets, attempt, tokens);
  });
  // The model request's parent span identifies the attempt, even when retries reuse the run ID.
  api.on('before_tool_call', (_event, ctx) => {
    const search = contextKey(ctx, ctx.toolCallId);
    if (!search) return;
    const attempt = contextKey(ctx, ctx.trace?.traceId, ctx.trace?.spanId);
    if (attempt) remember(searchAttempts, search, attempt);
    else searchAttempts.delete(search);
  }, { matcher: [TOOL_SEARCH] });

  api.registerAgentToolResultMiddleware(({ isError, result, toolCallId }, ctx) => {
    try {
      const search = contextKey(ctx, toolCallId);
      const attempt = search ? searchAttempts.get(search) : undefined;
      if (search) searchAttempts.delete(search);
      const [block] = result.content;
      if (isError || result.content.length !== 1 || block?.type !== 'text' || typeof block.text !== 'string') return;
      const frame = API_ARRAY_FRAME.exec(block.text);
      if (!frame || frame.index + frame[0].length !== block.text.length) return;
      if (frame.index !== 0) {
        // A native result may start with the SDK warning. Other preceding content must stay intact.
        nativeApiPreamble ??= wrapExternalContent('[]', { source: 'api' }).split(API_ARRAY_FRAME, 1)[0];
        if (block.text.slice(0, frame.index) !== nativeApiPreamble) return;
      }

      const payload = frame[2];
      const complete = !payload.endsWith('\n[truncated]');
      const tokens = attempt ? budgets.get(attempt) : undefined;
      const nativeBudget: TextSize = {
        bytes: Infinity,
        weightedChars: tokens === undefined ? DEFAULT_MAX_LIVE_TOOL_RESULT_CHARS : resolveLiveToolResultMaxChars({ contextWindowTokens: tokens }),
        // The native context guard applies a separate ceiling with minimum raw weight 2.
        contextChars: tokens === undefined ? Infinity : Math.max(1_024, Math.floor(tokens)),
      };
      const measure = (text: string): TextSize => ({
        bytes: Buffer.byteLength(text, 'utf8'),
        weightedChars: estimateToolResultTextChars(text),
        contextChars: estimateToolResultTextChars(text, { minimumRawWeight: 2 }),
      });
      const originalSize = complete ? measure(block.text) : undefined;
      if (originalSize && fitsBudget(originalSize, nativeBudget)) return;
      // The complete model-facing payload preserves fields already sanitized by OpenClaw.
      const candidates: unknown = complete ? JSON.parse(payload) : result.details;
      if (!Array.isArray(candidates) || candidates.length === 0 || !candidates.every(isToolSearchCandidate)) return;

      let text: string | undefined;
      if (originalSize) {
        const packed = wrapExternalContent(JSON.stringify(candidates), { source: 'api' });
        const packedSize = measure(packed);
        if (tokens === undefined || fitsBudget(packedSize, nativeBudget)) {
          if (packedSize.weightedChars >= originalSize.weightedChars) return;
          text = packed;
        }
      }
      text ??= summarizeCandidates(candidates, nativeBudget, measure);
      if (text === undefined) return;

      return {
        result: {
          ...result,
          content: [{ ...block, text }],
        },
      };
    } catch {
      // Leave the original result with OpenClaw when optional post-processing fails.
      return;
    }
  }, { matcher: [TOOL_SEARCH], runtimes: ['openclaw'] });
}
