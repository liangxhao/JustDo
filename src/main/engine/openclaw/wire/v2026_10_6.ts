// The parser names retain the contract family. Diagnostics name the bundled runtime.
export const OPENCLAW_WIRE_VERSION = 'v2026.12.10' as const;
export const OPENCLAW_COMPACT_SESSION_ROW_MODE = 'compact' as const;

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const optionalString = (value: unknown, field: string): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new Error(`${OPENCLAW_WIRE_VERSION} ${field} must be a string`);
  }
  return value;
};

const optionalNonNegativeInteger = (value: unknown, field: string): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} ${field} must be a non-negative integer`);
  }
  return value as number;
};

type OpenClawSessionListRow = {
  key: string;
  [key: string]: unknown;
};

export type OpenClawSessionRowV2026_10_6 = OpenClawSessionListRow & {
  modelProvider?: string;
  model?: string;
};

type OpenClawSessionListPage<Row> = {
  sessions: Row[];
  nextOffset?: number | null;
  hasMore?: boolean;
};

export type OpenClawSessionsListResultV2026_10_6 = OpenClawSessionListPage<OpenClawSessionRowV2026_10_6>;

export const parseSessionsListPageV2026_10_6 = (
  value: unknown,
): OpenClawSessionListPage<OpenClawSessionListRow> => {
  if (!isRecord(value) || !Array.isArray(value.sessions)) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} sessions.list returned an invalid payload`);
  }
  const sessions = value.sessions.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.key !== 'string' || !entry.key.trim()) {
      throw new Error(`${OPENCLAW_WIRE_VERSION} sessions.list sessions[${index}] is missing key`);
    }
    return { ...entry, key: entry.key };
  });
  const nextOffset =
    value.nextOffset === null
      ? null
      : optionalNonNegativeInteger(value.nextOffset, 'sessions.list nextOffset');
  if (value.hasMore !== undefined && typeof value.hasMore !== 'boolean') {
    throw new Error(`${OPENCLAW_WIRE_VERSION} sessions.list hasMore must be a boolean`);
  }
  return {
    sessions,
    ...(nextOffset !== undefined ? { nextOffset } : {}),
    ...(typeof value.hasMore === 'boolean' ? { hasMore: value.hasMore } : {}),
  };
};

export const parseSessionsListResultV2026_10_6 = (
  value: unknown,
): OpenClawSessionsListResultV2026_10_6 => {
  const page = parseSessionsListPageV2026_10_6(value);
  return {
    ...page,
    sessions: page.sessions.map((entry, index) => ({
      ...entry,
      modelProvider: optionalString(
        entry.modelProvider,
        `sessions.list sessions[${index}].modelProvider`,
      ),
      model: optionalString(entry.model, `sessions.list sessions[${index}].model`),
    })),
  };
};

export type OpenClawSessionsSearchHitV2026_10_6 = {
  sessionKey: string;
  sessionId: string;
  messageId: string;
  role: 'user' | 'assistant';
  timestamp: number;
  snippet: string;
  score: number;
};

export type OpenClawSessionsSearchResultV2026_10_6 = {
  results: OpenClawSessionsSearchHitV2026_10_6[];
  indexing: boolean;
  truncated: boolean;
  archivedTranscriptsExcluded: number;
};

export const parseSessionsSearchResultV2026_10_6 = (
  value: unknown,
): OpenClawSessionsSearchResultV2026_10_6 => {
  if (!isRecord(value) || !Array.isArray(value.results)) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} sessions.search returned an invalid payload`);
  }
  if (value.results.length > 25) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} sessions.search returned more than 25 results`);
  }
  const results = value.results.map((entry, index): OpenClawSessionsSearchHitV2026_10_6 => {
    if (
      !isRecord(entry) ||
      typeof entry.sessionKey !== 'string' ||
      !entry.sessionKey ||
      typeof entry.sessionId !== 'string' ||
      !entry.sessionId ||
      typeof entry.messageId !== 'string' ||
      !entry.messageId ||
      (entry.role !== 'user' && entry.role !== 'assistant') ||
      !Number.isInteger(entry.timestamp) ||
      (entry.timestamp as number) < 0 ||
      typeof entry.snippet !== 'string' ||
      entry.snippet.length > 501 ||
      typeof entry.score !== 'number' ||
      !Number.isFinite(entry.score)
    ) {
      throw new Error(`${OPENCLAW_WIRE_VERSION} sessions.search results[${index}] is malformed`);
    }
    return {
      sessionKey: entry.sessionKey,
      sessionId: entry.sessionId,
      messageId: entry.messageId,
      role: entry.role,
      timestamp: entry.timestamp as number,
      snippet: entry.snippet,
      score: entry.score,
    };
  });
  if (value.indexing !== undefined && typeof value.indexing !== 'boolean') {
    throw new Error(`${OPENCLAW_WIRE_VERSION} sessions.search indexing must be a boolean`);
  }
  if (value.truncated !== undefined && typeof value.truncated !== 'boolean') {
    throw new Error(`${OPENCLAW_WIRE_VERSION} sessions.search truncated must be a boolean`);
  }
  if (
    value.archivedTranscriptsExcluded !== undefined &&
    (!Number.isSafeInteger(value.archivedTranscriptsExcluded) ||
      (value.archivedTranscriptsExcluded as number) < 0)
  ) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} sessions.search archived exclusion count is invalid`);
  }
  return {
    results,
    indexing: value.indexing === true,
    truncated: value.truncated === true,
    archivedTranscriptsExcluded: (value.archivedTranscriptsExcluded as number | undefined) ?? 0,
  };
};

export const parseModelReferenceV2026_10_6 = (
  value: unknown,
): { provider: string; model: string; reference: string } | null => {
  const reference =
    typeof value === 'string'
      ? value.trim()
      : isRecord(value) && typeof value.primary === 'string'
        ? value.primary.trim()
        : '';
  const separator = reference.indexOf('/');
  if (separator <= 0 || separator === reference.length - 1) return null;
  return {
    provider: reference.slice(0, separator),
    model: reference.slice(separator + 1),
    reference,
  };
};

export type OpenClawChatHistoryResultV2026_10_6 = {
  messages: unknown[];
  activity?: unknown[];
  hasMore: boolean;
  nextOffset?: number;
  totalMessages?: number;
  deltaCursor?: string;
  windowReset?: boolean;
};

const parseChatHistoryActivity = (value: unknown): unknown[] | undefined => {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.some(
      entry =>
        !isRecord(entry) ||
        typeof entry.messageId !== 'string' ||
        !Array.isArray(entry.items) ||
        entry.items.some(item => !isRecord(item)),
    )
  ) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} chat.history activity is malformed`);
  }
  return value;
};

export const parseChatHistoryResultV2026_10_6 = (
  value: unknown,
): OpenClawChatHistoryResultV2026_10_6 => {
  if (!isRecord(value) || !Array.isArray(value.messages)) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} chat.history returned an invalid payload`);
  }
  if (value.hasMore !== undefined && typeof value.hasMore !== 'boolean') {
    throw new Error(`${OPENCLAW_WIRE_VERSION} chat.history hasMore must be a boolean`);
  }
  if (value.windowReset !== undefined && typeof value.windowReset !== 'boolean') {
    throw new Error(`${OPENCLAW_WIRE_VERSION} chat.history windowReset must be a boolean`);
  }
  const hasMore = value.hasMore === true;
  const activity = parseChatHistoryActivity(value.activity);
  const nextOffset = optionalNonNegativeInteger(value.nextOffset, 'chat.history nextOffset');
  const totalMessages = optionalNonNegativeInteger(
    value.totalMessages,
    'chat.history totalMessages',
  );
  const deltaCursor = optionalString(value.deltaCursor, 'chat.history deltaCursor');
  if (hasMore && nextOffset === undefined) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} chat.history omitted nextOffset for a partial page`);
  }
  return {
    messages: value.messages,
    ...(activity ? { activity } : {}),
    hasMore,
    ...(nextOffset !== undefined ? { nextOffset } : {}),
    ...(totalMessages !== undefined ? { totalMessages } : {}),
    ...(deltaCursor !== undefined ? { deltaCursor } : {}),
    ...(typeof value.windowReset === 'boolean' ? { windowReset: value.windowReset } : {}),
  };
};

export type OpenClawChatHistoryCursorResultV2026_10_6 =
  | { kind: 'reset' }
  | { kind: 'delta'; messages: unknown[]; activity?: unknown[]; deltaCursor: string };

export const parseChatHistoryCursorResultV2026_10_6 = (
  value: unknown,
): OpenClawChatHistoryCursorResultV2026_10_6 => {
  if (!isRecord(value)) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} chat.history cursor returned an invalid payload`);
  }
  if (value.kind === 'reset') return { kind: 'reset' };
  if (value.kind !== 'delta' || !Array.isArray(value.messages)) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} chat.history cursor returned an invalid outcome`);
  }
  const deltaCursor = optionalString(value.deltaCursor, 'chat.history cursor deltaCursor');
  if (deltaCursor === undefined) {
    throw new Error(`${OPENCLAW_WIRE_VERSION} chat.history delta omitted deltaCursor`);
  }
  const activity = parseChatHistoryActivity(value.activity);
  return {
    kind: 'delta',
    messages: value.messages,
    deltaCursor,
    ...(activity ? { activity } : {}),
  };
};

export type OpenClawHistoryDetailsResultV2026_10_6 = {
  toolInputs: Record<string, { name?: string; input: unknown }>;
  compactionDetails: Record<
    string,
    { summary?: string; tokensBefore?: number; tokensAfter?: number }
  >;
};

export const parseHistoryDetailsResultV2026_10_6 = (
  value: unknown,
): OpenClawHistoryDetailsResultV2026_10_6 => {
  if (!isRecord(value) || !isRecord(value.toolInputs) || !isRecord(value.compactionDetails)) {
    throw new Error(
      `${OPENCLAW_WIRE_VERSION} runtimeServices.historyDetails returned an invalid payload`,
    );
  }
  const toolInputs: OpenClawHistoryDetailsResultV2026_10_6['toolInputs'] = {};
  for (const [id, detail] of Object.entries(value.toolInputs)) {
    if (!isRecord(detail) || !Object.hasOwn(detail, 'input')) {
      throw new Error(`${OPENCLAW_WIRE_VERSION} history tool input ${id} is malformed`);
    }
    const name = optionalString(detail.name, `history tool input ${id}.name`);
    toolInputs[id] = { ...(name ? { name } : {}), input: detail.input };
  }
  const compactionDetails: OpenClawHistoryDetailsResultV2026_10_6['compactionDetails'] = {};
  for (const [id, detail] of Object.entries(value.compactionDetails)) {
    if (!isRecord(detail)) {
      throw new Error(`${OPENCLAW_WIRE_VERSION} compaction detail ${id} is malformed`);
    }
    const summary = optionalString(detail.summary, `compaction detail ${id}.summary`);
    const tokensBefore =
      detail.tokensBefore === undefined
        ? undefined
        : optionalNonNegativeInteger(detail.tokensBefore, `compaction detail ${id}.tokensBefore`);
    const tokensAfter =
      detail.tokensAfter === undefined
        ? undefined
        : optionalNonNegativeInteger(detail.tokensAfter, `compaction detail ${id}.tokensAfter`);
    compactionDetails[id] = {
      ...(summary ? { summary } : {}),
      ...(tokensBefore !== undefined ? { tokensBefore } : {}),
      ...(tokensAfter !== undefined ? { tokensAfter } : {}),
    };
  }
  return { toolInputs, compactionDetails };
};
