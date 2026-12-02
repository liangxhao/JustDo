import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';

import { redactSensitiveFieldValue, redactToolPayloadText } from 'openclaw/plugin-sdk/logging-core';
import { truncateUtf16Safe } from 'openclaw/plugin-sdk/string-coerce-runtime';

const MAX_TOOLS = 32;
const MAX_TRACKED_TOOLS = 512;
const MAX_TOOL_DETAIL_CHARS = 240;
const MAX_TOOL_INPUT_BYTES = 8_192;
const MAX_TOOL_INPUT_DEPTH = 12;
const TOOL_INPUT_REDACTION_PROBE = 'acp-input-value';
export const MAX_TOOL_HISTORY_ENTRY_BYTES = 96 * 1024;
// The fixed JSON fields, generated call IDs, timestamp and known tool names fit
// in this allowance for either the message envelope or a call/result pair.
const TOOL_HISTORY_FRAME_BYTES = 320;
const MAX_THINKING_CHARS = 16_000;
const MAX_THINKING_SEGMENTS = 8;
const MAX_RETIRED_RUNS = 128;
// Managed cleanup can release the observation before Gateway publishes whole-run settlement.
const RETIRED_TOOL_TTL_MS = 60_000;

const TOOL_KINDS = [
  'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other',
] as const;
const TOOL_STATUSES = ['pending', 'in_progress', 'completed', 'failed'] as const;

type ToolKind = (typeof TOOL_KINDS)[number];
type ToolStatus = (typeof TOOL_STATUSES)[number];

const KNOWN_TOOL_TITLES = new Map<string, ToolKind>([
  ['read', 'read'], ['read file', 'read'], ['read_file', 'read'],
  ['edit', 'edit'], ['edit file', 'edit'], ['edit_file', 'edit'], ['write', 'edit'], ['write_file', 'edit'],
  ['delete', 'delete'], ['delete file', 'delete'], ['move', 'move'], ['move file', 'move'],
  ['search', 'search'], ['glob', 'search'], ['grep', 'search'],
  ['bash', 'execute'], ['exec', 'execute'], ['execute', 'execute'], ['run command', 'execute'],
  ['terminal', 'execute'],
  ['think', 'think'], ['fetch', 'fetch'], ['webfetch', 'fetch'], ['switch_mode', 'switch_mode'],
]);
const ARGUMENT_TITLE_KINDS = new Set<ToolKind>(['execute', 'fetch', 'search']);

export interface RunToolProgressIdentity {
  sessionKey: string;
  sessionId: string;
  runId: string;
}

export type RunToolProgressRequest = Omit<RunToolProgressIdentity, 'runId'> & { runId?: string; includeRetired?: true };

interface ToolProgress {
  id: number;
  toolCallId: string;
  afterThinkingItemId?: string;
  inputRevision?: number;
  kind: ToolKind;
  status: ToolStatus;
  title?: string;
  target?: string;
}

interface TrackedToolProgress {
  view: ToolProgress;
  input?: string;
  settledAt?: number;
  staticTitleOnly: boolean;
}

export interface AcpToolHistoryObservation {
  toolCallId: string;
  kind: ToolKind;
  status: 'completed' | 'failed';
  input: string;
  timestamp: number;
  title?: string;
  target?: string;
}

export interface RetiredRunToolProgress extends RunToolProgressIdentity {
  tools: ToolProgress[];
}

interface ThinkingProgress { id: number; text: string; active: boolean }

export interface RunToolProgressSnapshot extends RetiredRunToolProgress {
  tools: Array<ToolProgress & { input?: string }>;
  outputThroughId?: number;
  thinking?: ThinkingProgress[];
}

export interface RunToolProgressSource {
  active: boolean;
  readonly runtimeId?: string;
  readonly signal?: AbortSignal;
}

interface TimedToolReceipt {
  source: RunToolProgressSource;
  standaloneAgent?: string;
  revision: string | null;
  view: RetiredRunToolProgress;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

const RECEIPTS_KEY = Symbol.for('acpx.retired-run-tool-progress');
const processState = process as typeof process & {
  [RECEIPTS_KEY]?: WeakMap<object, Map<string, TimedToolReceipt>>;
};
const receiptsByOwner = (processState[RECEIPTS_KEY] ??= new WeakMap());

function receiptKey({ sessionKey, sessionId, runId }: RunToolProgressIdentity): string {
  return JSON.stringify([sessionKey, sessionId, runId]);
}

export function forgetRetiredRunToolProgress(owner: object, identity: RunToolProgressIdentity): void {
  const store = receiptsByOwner.get(owner);
  const key = receiptKey(identity);
  const receipt = store?.get(key);
  if (receipt) clearTimeout(receipt.timer);
  store?.delete(key);
}

/** A short-lived view of adapter-confirmed tool outcomes with no run authority. */
export function retainRunToolProgress(
  owner: object,
  source: RunToolProgressSource,
  revision: string | null,
  view: RetiredRunToolProgress,
  standaloneAgent?: string,
): void {
  if (!source.active || source.signal?.aborted || !view.tools.length) return;
  const store = receiptsByOwner.get(owner) ?? new Map<string, TimedToolReceipt>();
  forgetRetiredRunToolProgress(owner, view);
  if (store.size >= MAX_RETIRED_RUNS) {
    const oldest = store.values().next().value;
    if (oldest) forgetRetiredRunToolProgress(owner, oldest.view);
  }
  const key = receiptKey(view);
  const timer = setTimeout(() => store.delete(key), RETIRED_TOOL_TTL_MS);
  timer.unref();
  store.set(key, { source, standaloneAgent, revision, view, expiresAt: Date.now() + RETIRED_TOOL_TTL_MS, timer });
  receiptsByOwner.set(owner, store);
}

export function readRetiredRunToolProgress(
  owner: object,
  identity: RunToolProgressIdentity,
  isSourceCurrent: (source: RunToolProgressSource, standaloneAgent?: string) => boolean,
  readCurrentRevision: () => string | null | undefined,
): RetiredRunToolProgress | undefined {
  const receipt = receiptsByOwner.get(owner)?.get(receiptKey(identity));
  if (!receipt || receipt.expiresAt <= Date.now()) return undefined;
  if (!receipt.source.active || receipt.source.signal?.aborted || !isSourceCurrent(receipt.source, receipt.standaloneAgent)) {
    forgetRetiredRunToolProgress(owner, identity);
    return undefined;
  }
  return receipt.revision === readCurrentRevision() ? receipt.view : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function toolDetail(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_THINKING_CHARS) return undefined;
  const line = stripVTControlCharacters(value).replace(/\p{Bidi_Control}/gu, '')
    .replace(/[\p{Cc}\s]+/gu, ' ').trim();
  const redacted = truncateUtf16Safe(redactToolPayloadText(line), MAX_TOOL_DETAIL_CHARS).trimEnd();
  return redacted || undefined;
}

function toolTarget(locations: unknown, input: Record<string, unknown> | undefined): string | undefined {
  const location = Array.isArray(locations) ? asRecord(locations[0]) : undefined;
  return toolDetail(location?.path) ?? toolDetail(input?.path) ??
    toolDetail(input?.file_path) ?? toolDetail(input?.filePath);
}

function isJsonRedactedToolInputKey(key: string): boolean {
  if (!key) return false;
  const sample = JSON.stringify({ [key]: TOOL_INPUT_REDACTION_PROBE });
  return redactToolPayloadText(sample) !== sample;
}

function isSensitiveToolInputKey(key: string): boolean {
  return redactSensitiveFieldValue(key, TOOL_INPUT_REDACTION_PROBE) !== TOOL_INPUT_REDACTION_PROBE ||
    isJsonRedactedToolInputKey(key);
}

function isUnsafeToolInputKey(key: string): boolean {
  return Boolean(key) && (/[\p{Cc}\p{Bidi_Control}]/u.test(key) || redactToolPayloadText(key) !== key);
}

function decodeToolInput(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  if (raw.length > MAX_TOOL_INPUT_BYTES) return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // A string may begin with a bracket without representing structured arguments.
    }
  }
  return raw;
}

function compactToolInput(source: unknown): string | undefined {
  if (source == null) return undefined;
  const containers = new WeakMap<object, { depth: number; headerList: boolean }>();
  let remaining = MAX_TOOL_INPUT_BYTES;
  try {
    const input = JSON.stringify(source, function (this: object, key, value: unknown) {
      const text = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        ? String(value) : undefined;
      remaining -= key.length + (text?.length ?? 1);
      if (remaining < 0) throw new Error('ACP tool input exceeds its display limit');
      if (isUnsafeToolInputKey(key)) return undefined;
      const field = key.trim();
      if (text === undefined) {
        if (value === null || typeof value !== 'object') return value;
        if (isSensitiveToolInputKey(field)) return '[redacted]';
        const parent = containers.get(this);
        const depth = (parent?.depth ?? 0) + 1;
        if (depth > MAX_TOOL_INPUT_DEPTH) throw new Error('ACP tool input exceeds its display depth');
        let container = value;
        if (parent?.headerList && Array.isArray(value) && value.length === 2 && typeof value[0] === 'string') {
          const name = value[0];
          if (name.length > remaining) throw new Error('ACP tool input exceeds its display limit');
          if (isUnsafeToolInputKey(name)) container = ['[redacted]', '[redacted]'];
          else if (isSensitiveToolInputKey(name.trim())) container = [name, '[redacted]'];
        }
        containers.set(container, { depth, headerList: Array.isArray(container) && field.toLowerCase() === 'headers' });
        return container;
      }
      const cleaned = stripVTControlCharacters(text).replace(/\p{Bidi_Control}/gu, '');
      const byField = redactSensitiveFieldValue(field, cleaned);
      if (byField === cleaned && isJsonRedactedToolInputKey(field)) return '[redacted]';
      const redacted = byField === cleaned ? redactToolPayloadText(cleaned) : byField;
      return typeof value === 'string' || redacted !== text ? redacted : value;
    });
    return input && input !== '{}' && input !== '[]' && input !== '""' && input !== 'null' &&
      Buffer.byteLength(input, 'utf8') <= MAX_TOOL_INPUT_BYTES ? input : undefined;
  } catch {
    return undefined;
  }
}

function toolTitle(value: unknown, kind: ToolKind, staticTitleOnly: boolean): string | undefined {
  const title = toolDetail(value);
  if (!title) return undefined;
  const normalized = title.toLowerCase();
  if (normalized === 'tool call') return undefined;
  if (staticTitleOnly && KNOWN_TOOL_TITLES.get(normalized) !== kind) return undefined;
  return title;
}

function getToolKind(kind: unknown, title: unknown, previous?: ToolKind): ToolKind {
  const known = TOOL_KINDS.find(value => value === kind);
  if (known && known !== 'other') return known;
  if (previous && previous !== 'other') return previous;
  return typeof title === 'string' && title.length <= 32
    ? KNOWN_TOOL_TITLES.get(title.trim().toLowerCase()) ?? 'other'
    : 'other';
}

export function matchesRunToolProgressRequest(
  value: RunToolProgressIdentity,
  request: RunToolProgressRequest,
): boolean {
  return value.sessionKey === request.sessionKey && value.sessionId === request.sessionId &&
    (request.runId === undefined || value.runId === request.runId);
}

export function createRunToolProgress(runId: string) {
  // Protocol IDs are used only to join sparse updates within this turn.
  const tools = new Map<string, TrackedToolProgress>();
  const recentTools = () => [...tools.values()].slice(-MAX_TOOLS);
  const scopeId = randomUUID();
  const thinking: ThinkingProgress[] = [];
  let nextId = 1;
  let nextInputRevision = 1;
  const runIdBytes = Buffer.byteLength(JSON.stringify(runId));
  const pairFrameBytes = TOOL_HISTORY_FRAME_BYTES + 2 * runIdBytes;
  let historyBytes = TOOL_HISTORY_FRAME_BYTES + runIdBytes;
  let thinkingChars = 0;
  let outputThroughId: number | undefined;
  const finishThinking = () => {
    const tail = thinking.at(-1);
    if (tail) tail.active = false;
  };
  return {
    observe(event: {
      toolCallId?: unknown;
      kind?: unknown;
      title?: unknown;
      status?: unknown;
      tag?: unknown;
      locations?: unknown;
      rawInput?: unknown;
    }, afterThinkingItemId?: string) {
      const { toolCallId } = event;
      if (typeof toolCallId !== 'string' || toolCallId.length > 512 || !toolCallId.trim()) return false;
      const recorded = tools.get(toolCallId);
      if (!recorded && tools.size >= MAX_TRACKED_TOOLS) return false;
      const previous = recorded?.view;
      const reportedStatus = TOOL_STATUSES.find(value => value === event.status);
      const status = reportedStatus ?? previous?.status ??
        (event.tag === 'tool_call' && event.status === undefined ? 'pending' : undefined);
      if (!status) return false;
      const startsTool = !previous && (status === 'pending' || status === 'in_progress' || event.tag === 'tool_call');
      if (startsTool) finishThinking();
      const thinkingAnchor = startsTool ? afterThinkingItemId : previous?.afterThinkingItemId;
      const kind = getToolKind(event.kind, event.title, previous?.kind);
      const decodedInput = decodeToolInput(event.rawInput);
      const rawInput = asRecord(decodedInput);
      // A title can repeat command or query arguments, including on sparse updates.
      const staticTitleOnly = recorded?.staticTitleOnly === true || ARGUMENT_TITLE_KINDS.has(kind) ||
        [rawInput?.command, rawInput?.query, rawInput?.pattern, rawInput?.url].some(
          argument => typeof argument === 'string' && Boolean(argument.trim()),
        );
      const title = toolTitle(previous?.title, kind, staticTitleOnly) ?? toolTitle(event.title, kind, staticTitleOnly);
      const target = toolTarget(event.locations, rawInput) ?? previous?.target;
      const previousStatus = previous?.status;
      const preserveStatus = previousStatus === 'completed' || previousStatus === 'failed' ||
        (previousStatus === 'in_progress' && status === 'pending');
      const id = previous?.id ?? nextId++;
      const currentStatus = preserveStatus ? previousStatus : status;
      const settledAt = recorded?.settledAt ??
        (currentStatus === 'completed' || currentStatus === 'failed' ? Date.now() : undefined);
      const previousInput = recorded?.input;
      let input = event.rawInput === undefined ? previousInput : compactToolInput(decodedInput);
      if (input !== previousInput) {
        if (previousInput !== undefined) historyBytes -= pairFrameBytes + Buffer.byteLength(previousInput);
        if (input !== undefined) {
          const updatedBytes = historyBytes + pairFrameBytes + Buffer.byteLength(input);
          if (updatedBytes <= MAX_TOOL_HISTORY_ENTRY_BYTES) historyBytes = updatedBytes;
          else input = undefined;
        }
      }
      const inputRevision = input === undefined ? undefined : input === previousInput
        ? previous?.inputRevision : nextInputRevision++;
      tools.set(toolCallId, {
        input,
        settledAt,
        staticTitleOnly,
        view: {
          id,
          toolCallId: previous?.toolCallId ?? `acp-tool:${scopeId}:${id}`,
          ...(thinkingAnchor !== undefined ? { afterThinkingItemId: thinkingAnchor } : {}),
          ...(inputRevision !== undefined ? { inputRevision } : {}),
          kind,
          status: currentStatus,
          ...(title !== undefined ? { title } : {}),
          ...(target !== undefined ? { target } : {}),
        },
      });
      return startsTool;
    },
    observeThinking(text: string) {
      if (!text) return;
      let tail = thinking.at(-1);
      if (!tail?.active) {
        tail = { id: nextId++, text: '', active: true };
        thinking.push(tail);
      }
      const chunk = truncateUtf16Safe(text, MAX_THINKING_CHARS - tail.text.length);
      tail.text += chunk;
      thinkingChars += chunk.length;
      while (thinking.length > MAX_THINKING_SEGMENTS || thinkingChars > MAX_THINKING_CHARS) {
        const earliest = thinking.shift();
        if (earliest) thinkingChars -= earliest.text.length;
      }
    },
    observeOutput() {
      finishThinking();
      outputThroughId = nextId - 1;
    },
    finishThinking,
    snapshot({ sessionKey, sessionId, runId }: RunToolProgressIdentity): RunToolProgressSnapshot {
      const segments = thinking.flatMap(segment => {
        const text = truncateUtf16Safe(redactToolPayloadText(stripVTControlCharacters(segment.text)
          .replace(/\p{Bidi_Control}/gu, '').replace(/\r\n?/gu, '\n')
          .replace(/\p{Cc}/gu, character => character === '\n' || character === '\t' ? character : '')),
        segment.text.length);
        return text.trim() ? [{ ...segment, text }] : [];
      });
      return { sessionKey, sessionId, runId, tools: recentTools().map(({ view, input }) => ({
        ...view, ...(input !== undefined ? { input } : {}),
      })),
        ...(outputThroughId !== undefined ? { outputThroughId } : {}),
        ...(segments.length ? { thinking: segments } : {}) };
    },
    retired({ sessionKey, sessionId, runId }: RunToolProgressIdentity): RetiredRunToolProgress {
      return { sessionKey, sessionId, runId, tools: recentTools().map(({ view }) => view)
        .filter(tool => tool.status === 'completed' || tool.status === 'failed').map(tool => ({ ...tool })) };
    },
    history(): AcpToolHistoryObservation[] {
      return [...tools.values()].flatMap(({ view: { toolCallId, kind, status, title, target }, input, settledAt }) =>
        input !== undefined && settledAt !== undefined && (status === 'completed' || status === 'failed')
          ? [{ toolCallId, kind, status, input, timestamp: settledAt,
            ...(title !== undefined ? { title } : {}), ...(target !== undefined ? { target } : {}) }]
          : []);
    },
  };
}
