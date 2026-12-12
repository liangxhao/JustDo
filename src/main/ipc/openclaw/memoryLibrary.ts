import { posix } from 'node:path';

import { ipcMain } from 'electron';
import type MarkdownIt from 'markdown-it';

import { MemoryIpc } from '../../../shared/openclaw/memory';
import {
  MemoryLibrary,
  type MemoryLibraryBrowse,
  type MemoryLibraryBrowseRequest,
  type MemoryLibraryDetail,
  type MemoryLibraryEntry,
  type MemoryLibraryFailureStatus,
  type MemoryLibraryReadRequest,
  type MemoryLibraryResult,
  type MemoryLibraryRevision,
  type MemoryLibrarySource,
  MemoryLibraryStatus,
} from '../../../shared/openclaw/memoryLibrary';
import type { GatewayClientLike } from '../../engine/gateway/types';

type NativeRecord = Record<string, unknown>;
type NativeRead = (method: string, params: NativeRecord) => Promise<unknown>;
type RequestScope = { library: MemoryLibrary; agentId: string; scope?: string; offset: number };

const PAGE_SIZE = 25;
const KNOWLEDGE_ID_LENGTH = 96;
const WIKI_OVERVIEW_LIMIT = 200;
const WIKI_LINE_COUNT = 160;
const BODY_LIMIT = 32_768;
const HISTORY_LIMIT = 16;
const EVIDENCE_LIMIT = 12;
const RELATED_LIMIT = 12;
const SEARCH_OFFSET_LIMIT = 500;
const wikiCorpus = { backend: 'local', corpus: 'wiki' } as const;
let wikiMarkdown: MarkdownIt | undefined;

class LibraryReadError extends Error {
  constructor(readonly status: MemoryLibraryFailureStatus) {
    super(status);
  }
}

const isRecord = (value: unknown): value is NativeRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function record(value: unknown): NativeRecord {
  if (!isRecord(value)) throw new LibraryReadError(MemoryLibraryStatus.Failed);
  return value;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new LibraryReadError(MemoryLibraryStatus.Failed);
  return value;
}

function text(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.trim().slice(0, limit) || undefined;
}

function identity(value: unknown, limit: number): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value !== value.trim() ||
    value.length > limit ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new LibraryReadError(MemoryLibraryStatus.Failed);
  }
  return value;
}

const nonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const nextOffset = (value: unknown, current: number): number | undefined =>
  nonNegativeInteger(value) && value > current ? value : undefined;

function requestScope(raw: NativeRecord): RequestScope {
  if (raw.library !== MemoryLibrary.Knowledge && raw.library !== MemoryLibrary.Wiki) {
    throw new LibraryReadError(MemoryLibraryStatus.Failed);
  }
  const offset = raw.offset === undefined ? 0 : raw.offset;
  if (typeof raw.agentId !== 'string' || !nonNegativeInteger(offset)) {
    throw new LibraryReadError(MemoryLibraryStatus.Failed);
  }
  return {
    library: raw.library,
    agentId: raw.agentId,
    scope:
      raw.library === MemoryLibrary.Knowledge && raw.scope !== undefined
        ? identity(raw.scope, 80)
        : undefined,
    offset,
  };
}

function isWikiPath(value: string): boolean {
  return (
    /\.md$/iu.test(value) &&
    !/[\\:\u0000-\u001f\u007f]/u.test(value) &&
    value.split('/').every(part => part !== '' && part !== '..' && part !== '.')
  );
}

function wikiPath(value: unknown): string {
  if (typeof value !== 'string' || !isWikiPath(value)) {
    throw new LibraryReadError(MemoryLibraryStatus.Failed);
  }
  return value;
}

type KnowledgeQuery = 'status' | 'records_detail' | 'grep' | 'record_detail' | 'history';

async function readKnowledge(
  read: NativeRead,
  agent: string,
  operation: KnowledgeQuery,
  input: NativeRecord,
): Promise<NativeRecord> {
  const response = record(
    await read('plugins.sessionAction', {
      pluginId: MemoryLibrary.Knowledge,
      actionId: 'agent_query',
      payload: { agent, operation, input },
    }),
  );
  if (response.ok !== true) throw new LibraryReadError(MemoryLibraryStatus.Failed);
  return record(response.result);
}

async function knowledgeScope(
  read: NativeRead,
  agentId: string,
  expected?: string,
): Promise<{ vault: string; snapshot: unknown } | undefined> {
  const status = await readKnowledge(read, agentId, 'status', {});
  if (status.agent !== agentId || status.scope !== 'private') {
    throw new LibraryReadError(MemoryLibraryStatus.Failed);
  }
  const scope = status.store === 'ready' ? identity(status.vault, 80) : undefined;
  if (expected !== undefined && expected !== scope) {
    throw new LibraryReadError(MemoryLibraryStatus.Changed);
  }
  if (!scope && status.store !== 'unprovisioned') {
    throw new LibraryReadError(MemoryLibraryStatus.Failed);
  }
  return scope ? { vault: scope, snapshot: status.snapshot } : undefined;
}

function knowledgeEntry(value: unknown): MemoryLibraryEntry {
  const row = record(value);
  const id = identity(row.id, KNOWLEDGE_ID_LENGTH);
  return {
    id,
    title: text(row.title, 200) ?? id,
    kind: text(row.type, 64) ?? text(row.kind, 30) ?? 'record',
    updatedAt: text(row.updatedAt, 40) ?? text(row.recordedAt, 40),
    lifecycle: row.valid === false ? 'invalid' : text(row.lifecycle, 20),
  };
}

async function browseKnowledge(
  read: NativeRead,
  {
    agentId,
    query,
    scope: expected,
    offset,
    snapshot: expectedSnapshot,
  }: MemoryLibraryBrowseRequest & { offset: number },
): Promise<MemoryLibraryBrowse> {
  if (
    (offset > 0 && (!expected || !expectedSnapshot)) ||
    (query && offset > SEARCH_OFFSET_LIMIT)
  ) {
    throw new LibraryReadError(MemoryLibraryStatus.Failed);
  }
  const catalog = await knowledgeScope(read, agentId, expected);
  if (!catalog) return { entries: [] };
  let snapshot = query ? undefined : knowledgeHash(catalog.snapshot);
  if (!query && expectedSnapshot !== undefined && snapshot !== expectedSnapshot) {
    throw new LibraryReadError(MemoryLibraryStatus.Changed);
  }

  const page = query
    ? await readKnowledge(read, agentId, 'grep', { query, offset, limit: PAGE_SIZE })
    : await readKnowledge(read, agentId, 'records_detail', {
        offset,
        limit: PAGE_SIZE,
        lifecycle: 'all',
      });
  if (query) {
    const index = isRecord(page.index) ? page.index : undefined;
    if (page.total === null || index?.state === 'unavailable') {
      throw new LibraryReadError(MemoryLibraryStatus.Failed);
    }
    snapshot = index?.snapshot === undefined ? undefined : identity(index.snapshot, 64);
    if (expectedSnapshot !== undefined && snapshot !== expectedSnapshot) {
      throw new LibraryReadError(MemoryLibraryStatus.Changed);
    }
  }
  const entries = query
    ? array(page.hits).map(value => knowledgeEntry(record(value).record))
    : array(page.records).map(knowledgeEntry);
  const latestCatalog = await knowledgeScope(read, agentId, catalog.vault);
  if (!query && latestCatalog?.snapshot !== snapshot) {
    throw new LibraryReadError(MemoryLibraryStatus.Changed);
  }
  const cursor = nextOffset(page.nextOffset, offset);
  const limitReached = Boolean(
    query && cursor !== undefined && (!snapshot || cursor > SEARCH_OFFSET_LIMIT),
  );
  return {
    entries,
    scope: catalog.vault,
    snapshot,
    nextOffset: limitReached ? undefined : cursor,
    limited: limitReached || (isRecord(page.coverage) && page.coverage.complete === false),
  };
}

function knowledgeSource(value: unknown): MemoryLibrarySource {
  const row = record(value);
  return {
    label: text(row.filename, 200) ?? text(row.path, 500) ?? '',
    excerpt: typeof row.excerpt === 'string' ? row.excerpt : undefined,
    verified: typeof row.verified === 'boolean' ? row.verified : undefined,
    truncated: row.excerptTruncated === true,
    startLine:
      nonNegativeInteger(row.start_line) && row.start_line > 0 ? row.start_line : undefined,
    endLine: nonNegativeInteger(row.end_line) && row.end_line > 0 ? row.end_line : undefined,
  };
}

async function readKnowledgeHistory(
  read: NativeRead,
  agentId: string,
  id: string,
): Promise<Pick<MemoryLibraryDetail, 'history' | 'historyPartial' | 'historyUnavailable'>> {
  try {
    const result = await readKnowledge(read, agentId, 'history', { id, limit: HISTORY_LIMIT });
    const history: MemoryLibraryRevision[] = array(result.entries).map(value => {
      const row = record(value);
      if (row.id !== id || !nonNegativeInteger(row.revision)) {
        throw new LibraryReadError(MemoryLibraryStatus.Failed);
      }
      return {
        revision: row.revision,
        timestamp: text(row.at, 40),
        action: text(row.provenance, 40),
      };
    });
    return { history, historyPartial: nextOffset(result.nextOffset, 0) !== undefined };
  } catch (error) {
    if (error instanceof LibraryReadError && error.status === MemoryLibraryStatus.Changed)
      throw error;
    return { historyUnavailable: true };
  }
}

async function readKnowledgeEntry(
  read: NativeRead,
  { agentId, id, scope, offset, recordHash }: MemoryLibraryReadRequest & { offset: number },
): Promise<MemoryLibraryDetail> {
  if (!scope || (offset > 0 && !recordHash)) throw new LibraryReadError(MemoryLibraryStatus.Failed);
  await knowledgeScope(read, agentId, scope);
  const firstPage = offset === 0;
  const result = await readKnowledge(read, agentId, 'record_detail', {
    id,
    view: 'content',
    offset,
    maxChars: BODY_LIMIT,
    metadataView: 'none',
    // Native detail inspects evidence even when the response omits it.
    evidenceLimit: firstPage ? EVIDENCE_LIMIT : 1,
    ...(firstPage && {
      includeEvidence: true,
      maxEvidenceChars: 3_000,
      includeReferences: true,
      referenceLimit: RELATED_LIMIT,
    }),
  });
  if (result.record === null) throw new LibraryReadError(MemoryLibraryStatus.Missing);
  const content = record(result.content);
  const row = record(result.record);
  const entry = knowledgeEntry(row);
  const observedHash = knowledgeHash(row.hash);
  if (
    entry.id !== id ||
    content.offset !== offset ||
    typeof row.body !== 'string' ||
    (recordHash !== undefined && recordHash !== observedHash)
  ) {
    throw new LibraryReadError(MemoryLibraryStatus.Changed);
  }
  const history = firstPage ? await readKnowledgeHistory(read, agentId, id) : undefined;
  await knowledgeScope(read, agentId, scope);
  return {
    entry,
    body: row.body,
    recordHash: observedHash,
    nextOffset: nextOffset(content.nextOffset, offset),
    ...(firstPage && {
      sources: result.evidence === undefined ? [] : array(result.evidence).map(knowledgeSource),
      evidencePartial: nextOffset(result.nextEvidenceOffset, 0) !== undefined,
      related: result.references === undefined ? [] : array(result.references).map(knowledgeEntry),
    }),
    ...history,
  };
}

function knowledgeHash(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new LibraryReadError(MemoryLibraryStatus.Failed);
  }
  return value;
}

function wikiEntry(value: unknown, key: 'path' | 'pagePath'): MemoryLibraryEntry {
  const row = record(value);
  if (key === 'path' && row.corpus !== 'wiki')
    throw new LibraryReadError(MemoryLibraryStatus.Failed);
  const id = wikiPath(row[key]);
  return {
    id,
    title: text(row.title, 240) ?? posix.basename(id, '.md'),
    kind: text(row.kind, 30) ?? 'page',
    updatedAt: text(row.updatedAt, 64),
  };
}

async function browseWiki(
  read: NativeRead,
  { agentId, query, offset }: MemoryLibraryBrowseRequest & { offset: number },
): Promise<MemoryLibraryBrowse> {
  if (offset !== 0) throw new LibraryReadError(MemoryLibraryStatus.Failed);
  if (query) {
    const response = array(
      await read('wiki.search', { agentId, query, maxResults: PAGE_SIZE, ...wikiCorpus }),
    );
    return {
      entries: response.map(value => wikiEntry(value, 'path')),
      limited: response.length >= PAGE_SIZE,
    };
  }
  const overview = record(await read('wiki.overview', { agentId }));
  const entries: MemoryLibraryEntry[] = [];
  for (const cluster of array(overview.clusters)) {
    const remaining = WIKI_OVERVIEW_LIMIT - entries.length;
    if (remaining === 0) break;
    for (const item of array(record(cluster).items).slice(0, remaining)) {
      entries.push(wikiEntry(item, 'pagePath'));
    }
  }
  return {
    entries,
    limited:
      overview.truncated === true ||
      (nonNegativeInteger(overview.totalItems) && overview.totalItems > entries.length),
    overviewHasPages: nonNegativeInteger(overview.totalPages) && overview.totalPages > 0,
  };
}

function resolveWikiLink(from: string, href: string): string | undefined {
  try {
    const target = decodeURIComponent(href.split('#', 1)[0]);
    if (!target || /[:\\?]/u.test(target) || posix.isAbsolute(target)) return undefined;
    const id = posix.normalize(posix.join(posix.dirname(from), target));
    return isWikiPath(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

async function wikiRelatedEntries(from: string, body: string): Promise<MemoryLibraryEntry[]> {
  if (!body.includes('[')) return [];
  if (!wikiMarkdown) {
    const { default: MarkdownItRenderer } = await import('markdown-it');
    wikiMarkdown ??= new MarkdownItRenderer();
  }
  const references = new Map<string, MemoryLibraryEntry>();
  const add = (id: string | undefined, title?: string) => {
    if (!id || id === from || references.has(id) || references.size >= RELATED_LIMIT) return;
    references.set(id, {
      id,
      title: text(title, 240) ?? posix.basename(id, '.md'),
      kind: 'reference',
    });
  };
  for (const node of wikiMarkdown.parse(body, {})) {
    const children = node.children ?? [];
    for (const [index, token] of children.entries()) {
      if (token.type === 'link_open') {
        const href = token.attrGet('href');
        if (href) add(resolveWikiLink(from, href), children[index + 1]?.content);
      } else if (token.type === 'text') {
        // The Obsidian rendering mode emits vault-relative wikilinks.
        for (const match of token.content.matchAll(
          /\[\[([^\]\r\n|#]+)(?:#[^\]\r\n|]*)?(?:\|([^\]\r\n]*))?\]\]/gu,
        )) {
          const target = match[1].trim();
          const id = /\.md$/iu.test(target) ? target : target + '.md';
          if (target && isWikiPath(id)) add(id, match[2]);
        }
      }
      if (references.size >= RELATED_LIMIT) return [...references.values()];
    }
  }
  return [...references.values()];
}

async function readWikiEntry(
  read: NativeRead,
  { agentId, id, offset }: MemoryLibraryReadRequest & { offset: number },
): Promise<MemoryLibraryDetail> {
  const fromLine = offset + 1;
  if (!Number.isSafeInteger(fromLine)) throw new LibraryReadError(MemoryLibraryStatus.Failed);
  const value = await read('wiki.get', {
    agentId,
    lookup: id,
    fromLine,
    lineCount: WIKI_LINE_COUNT,
    ...wikiCorpus,
  });
  if (value === null) throw new LibraryReadError(MemoryLibraryStatus.Missing);
  const row = record(value);
  const entry = wikiEntry(row, 'path');
  if (
    entry.id !== id ||
    row.fromLine !== fromLine ||
    row.lineCount !== WIKI_LINE_COUNT ||
    typeof row.content !== 'string'
  ) {
    throw new LibraryReadError(MemoryLibraryStatus.Changed);
  }
  let body = row.content;
  let consumedLines = WIKI_LINE_COUNT;
  let hasMore = row.truncated === true;
  let partial = false;
  if (body.length > BODY_LIMIT) {
    const lastLineBreak = body.lastIndexOf('\n', BODY_LIMIT);
    if (lastLineBreak >= 0) {
      body = body.slice(0, lastLineBreak);
      consumedLines = body.split('\n').length;
      hasMore = true;
    } else {
      // Advance past a single oversized line while reporting its incomplete display.
      const lastCodePoint = body.codePointAt(BODY_LIMIT - 1) ?? 0;
      hasMore ||= body.includes('\n');
      body = body.slice(0, lastCodePoint > 0xffff ? BODY_LIMIT - 1 : BODY_LIMIT);
      consumedLines = 1;
      partial = true;
    }
  }
  const provenance = text(row.provenanceLabel, 500);
  return {
    entry,
    body,
    partial,
    nextOffset: hasMore ? nextOffset(offset + consumedLines, offset) : undefined,
    sources: provenance ? [{ label: provenance }] : [],
    related: await wikiRelatedEntries(id, body),
  };
}

function isMissingNativeLibrary(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = error.gatewayCode ?? error.code;
  return (
    (code === 'UNAVAILABLE' &&
      error.message === 'unknown plugin session action: knowledge/agent_query') ||
    (code === 'INVALID_REQUEST' &&
      [
        'unknown method: wiki.overview',
        'unknown method: wiki.search',
        'unknown method: wiki.get',
      ].includes(String(error.message)))
  );
}

export function registerMemoryLibraryHandlers({
  assertAgentAvailable,
  getConnectedGatewayClient,
}: {
  assertAgentAvailable: (agentId: string) => void;
  getConnectedGatewayClient: () => Pick<GatewayClientLike, 'request'> | null;
}): void {
  const callLibrary = async <T>(
    raw: unknown,
    operation: (read: NativeRead, request: RequestScope, input: NativeRecord) => Promise<T>,
  ): Promise<MemoryLibraryResult<T>> => {
    try {
      const input = record(raw);
      const request = requestScope(input);
      assertAgentAvailable(request.agentId);
      const client = getConnectedGatewayClient();
      if (!client) return { status: MemoryLibraryStatus.Offline };

      const read: NativeRead = (method, params) =>
        client.request<unknown>(method, params).finally(() => {
          if (getConnectedGatewayClient() !== client)
            throw new LibraryReadError(MemoryLibraryStatus.Changed);
        });
      const data = await operation(read, request, input);
      if (getConnectedGatewayClient() !== client) {
        return { status: MemoryLibraryStatus.Changed };
      }
      return { status: MemoryLibraryStatus.Ready, data };
    } catch (error) {
      if (error instanceof LibraryReadError) return { status: error.status };
      return {
        status: isMissingNativeLibrary(error)
          ? MemoryLibraryStatus.Unavailable
          : MemoryLibraryStatus.Failed,
      };
    }
  };

  ipcMain.handle(MemoryIpc.BrowseLibrary, (_event, raw: unknown) =>
    callLibrary(raw, (read, request, input) => {
      let query: string | undefined;
      if (typeof input.query === 'string') {
        query = input.query.trim();
      } else if (input.query !== undefined) {
        throw new LibraryReadError(MemoryLibraryStatus.Failed);
      }
      const params = { ...request, query };
      return request.library === MemoryLibrary.Knowledge
        ? browseKnowledge(read, {
            ...params,
            snapshot: input.snapshot === undefined ? undefined : identity(input.snapshot, 64),
          })
        : browseWiki(read, params);
    }),
  );
  ipcMain.handle(MemoryIpc.ReadLibraryEntry, (_event, raw: unknown) =>
    callLibrary(raw, (read, request, input) =>
      request.library === MemoryLibrary.Knowledge
        ? readKnowledgeEntry(read, {
            ...request,
            id: identity(input.id, KNOWLEDGE_ID_LENGTH),
            recordHash:
              request.offset > 0 && input.recordHash !== undefined
                ? knowledgeHash(input.recordHash)
                : undefined,
          })
        : readWikiEntry(read, { ...request, id: wikiPath(input.id) }),
    ),
  );
}
