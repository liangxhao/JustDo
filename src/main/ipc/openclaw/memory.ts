import type { FileHandle } from 'node:fs/promises';

import { ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';

import {
  type MemoryDocument,
  type MemoryDocumentCounts,
  type MemoryDocumentKind,
  type MemoryDocumentResult,
  type MemoryDocumentSummary,
  MemoryIndexHealth,
  type MemoryIndexStatus,
  type MemoryIndexStatusResult,
  MemoryIpc,
  type MemoryOverview,
  type MemoryOverviewResult,
  type MemorySearchHit,
  type MemorySearchResult,
} from '../../../shared/openclaw/memory';
import { t } from '../../core/i18n';
import type { GatewayClientLike } from '../../engine/gateway/types';
import type { OpenClawEngineManager } from '../../openclaw/runtime/openclawEngineManager';
import { registerMemoryLibraryHandlers } from './memoryLibrary';

const MEMORY_AGENT_ID = 'main';
const MEMORY_CORE_PROVIDER = 'memory-core';
const MEMORY_API_VERSION = 2;
const MAX_SEARCH_RESULTS = 20;
const MAX_MEMORY_DOCUMENTS = 2_000;
const MAX_PREVIEW_BYTES = 64 * 1024;
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const PREVIEW_READ_CONCURRENCY = 4;
const MEMORY_READ_FLAGS = fs.constants.O_RDONLY |
  (process.platform === 'win32' ? 0 : (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));

interface MemoryHandlerDependencies {
  getManager: () => OpenClawEngineManager;
  getConnectedGatewayClient: () => Pick<GatewayClientLike, 'request'> | null;
  isAgentAvailable: (agentId: string) => boolean;
  requestGateway: <T>(method: string, params?: unknown) => Promise<T>;
}

type OpenClawConfig = {
  agents?: {
    defaults?: { workspace?: unknown };
    entries?: Record<string, { workspace?: unknown }>;
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const readJsonFile = <T>(filePath: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
};

export const resolveMemoryWorkspace = async (
  manager: OpenClawEngineManager,
  requestGateway: MemoryHandlerDependencies['requestGateway'],
  agentId = MEMORY_AGENT_ID,
): Promise<string> => {
  const config = readJsonFile<OpenClawConfig>(manager.getConfigPath());
  const agent = config?.agents?.entries?.[agentId];
  const configured = typeof agent?.workspace === 'string' ? agent.workspace.trim() : '';
  if (path.isAbsolute(configured)) return path.resolve(configured);
  // Native home/environment and ownership rules resolve all other workspace paths.
  const result = await requestGateway<unknown>('agents.files.list', { agentId });
  if (
    !isRecord(result) ||
    typeof result.workspace !== 'string' ||
    !path.isAbsolute(result.workspace)
  ) {
    throw new Error(t('memoryWorkspaceUnavailable'));
  }
  return result.workspace;
};

const readFilePrefix = async (file: FileHandle, maxBytes: number): Promise<Buffer> => {
  const buffer = Buffer.allocUnsafe(maxBytes);
  let length = 0;
  while (length < maxBytes) {
    const { bytesRead } = await file.read(buffer, length, maxBytes - length, length);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  return buffer.subarray(0, length);
};

const readMemoryText = (bytes: Buffer): string => bytes.toString('utf8').replace(/\0/g, '');

const matchesMemoryFile = (opened: fs.BigIntStats, expected: fs.BigIntStats): boolean =>
  opened.isFile() && opened.dev === expected.dev && opened.ino === expected.ino;

const firstHeading = (content: string): string | undefined => {
  for (const match of content.matchAll(/(?:^|\n)#{1,4}[^\S\n]+(.+?)[^\S\n]*(?=\n|$)/g)) {
    const heading = match[1].replace(/[*_`]/g, '').trim();
    if (heading) return heading;
  }
  return undefined;
};

const extractPreview = (content: string): string => {
  const preview = content
    .replace(/^---[\s\S]*?---\s*/m, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[`*_>[\]]/g, '')
    .replace(/\((?:https?:\/\/|localfile:)[^)]+\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return preview.length > 280 ? `${preview.slice(0, 277)}…` : preview;
};

const classifyMemoryDocument = (
  relativePath: string,
): { kind: MemoryDocumentKind; date?: string } => {
  if (/^USER\.md$/i.test(relativePath)) return { kind: 'profile' };
  if (/^MEMORY\.md$/i.test(relativePath)) return { kind: 'longTerm' };
  if (/^DREAMS\.md$/i.test(relativePath)) return { kind: 'dream' };
  if (/^memory\/dreaming\//i.test(relativePath)) return { kind: 'dreaming' };
  const date = /(?:^|\/)(\d{4}-\d{2}-\d{2})(?:-[^/]*)?\.md$/i.exec(relativePath)?.[1];
  return { kind: 'daily', ...(date ? { date } : {}) };
};

const isTopLevelMemoryFile = (fileName: string): boolean =>
  /^USER\.md$/i.test(fileName) || /^MEMORY\.md$/i.test(fileName) || /^DREAMS\.md$/i.test(fileName);

const isAllowedMemoryRelativePath = (relativePath: string): boolean =>
  isTopLevelMemoryFile(relativePath) ||
  (relativePath.toLowerCase().startsWith('memory/') && relativePath.toLowerCase().endsWith('.md'));

const walkMarkdownFiles = async (directory: string, output: string[]): Promise<void> => {
  if (output.length >= MAX_MEMORY_DOCUMENTS) return;
  let entries: fs.Dirent[];
  try {
    if (!(await fs.promises.lstat(directory)).isDirectory()) return;
    entries = await fs.promises.readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (output.length >= MAX_MEMORY_DOCUMENTS) return;
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await walkMarkdownFiles(entryPath, output);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      output.push(entryPath);
    }
  }
};

const buildDocumentSummary = (
  relativePath: string,
  fileName: string,
  stats: fs.BigIntStats,
  content: string,
): MemoryDocumentSummary => {
  const classification = classifyMemoryDocument(relativePath);
  return {
    id: relativePath,
    relativePath,
    fileName,
    title: firstHeading(content) || classification.date || path.basename(fileName, path.extname(fileName)),
    kind: classification.kind,
    ...(classification.date ? { date: classification.date } : {}),
    modifiedAt: Number(stats.mtimeNs) / 1_000_000,
    size: Number(stats.size),
    preview: extractPreview(content),
  };
};

const summarizeMemoryFile = async (
  workspaceDir: string,
  filePath: string,
): Promise<MemoryDocumentSummary | null> => {
  try {
    const [expected, realFile] = await Promise.all([
      fs.promises.lstat(filePath, { bigint: true }),
      fs.promises.realpath(filePath),
    ]);
    // Traversal starts in the canonical workspace and only follows real directories.
    if (!expected.isFile() || path.relative(filePath, realFile) !== '') return null;
    const file = await fs.promises.open(realFile, MEMORY_READ_FLAGS);
    try {
      const stats = await file.stat({ bigint: true });
      if (!matchesMemoryFile(stats, expected)) return null;
      const preview = await readFilePrefix(file, Math.min(Number(stats.size), MAX_PREVIEW_BYTES));
      const relativePath = path.relative(workspaceDir, filePath).replace(/\\/g, '/');
      return buildDocumentSummary(relativePath, path.basename(filePath), stats, readMemoryText(preview));
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
};

export const scanMemoryDocuments = async (workspaceDir: string): Promise<MemoryDocumentSummary[]> => {
  let root: string;
  try {
    root = await fs.promises.realpath(workspaceDir);
  } catch {
    return [];
  }
  const filePaths: string[] = [];
  for (const fileName of ['USER.md', 'MEMORY.md', 'DREAMS.md', 'dreams.md']) {
    const filePath = path.join(root, fileName);
    try {
      if ((await fs.promises.lstat(filePath)).isFile()) {
        filePaths.push(filePath);
      }
    } catch {
      // The optional top-level memory file does not exist or changed during the scan.
    }
  }
  await walkMarkdownFiles(path.join(root, 'memory'), filePaths);

  const uniquePaths = new Map<string, string>();
  for (const filePath of filePaths) {
    const resolvedPath = path.resolve(filePath);
    uniquePaths.set(process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath, filePath);
  }
  const paths = [...uniquePaths.values()];
  const documents: MemoryDocumentSummary[] = [];
  for (let offset = 0; offset < paths.length; offset += PREVIEW_READ_CONCURRENCY) {
    const summaries = await Promise.all(
      paths.slice(offset, offset + PREVIEW_READ_CONCURRENCY).map(filePath =>
        summarizeMemoryFile(root, filePath),
      ),
    );
    for (const summary of summaries) {
      if (summary) documents.push(summary);
    }
  }
  return documents.sort((left, right) => {
    if (left.kind === 'profile' && right.kind !== 'profile') return -1;
    if (right.kind === 'profile' && left.kind !== 'profile') return 1;
    if (left.kind === 'longTerm' && right.kind !== 'longTerm') return -1;
    if (right.kind === 'longTerm' && left.kind !== 'longTerm') return 1;
    return right.modifiedAt - left.modifiedAt;
  });
};

const countDocuments = (documents: MemoryDocumentSummary[]): MemoryDocumentCounts => {
  let longTerm = 0;
  let daily = 0;
  for (const document of documents) {
    if (document.kind === 'longTerm') longTerm += 1;
    if (document.kind === 'daily') daily += 1;
  }
  return { total: documents.length, longTerm, daily };
};

const sanitizeMemoryDiagnostic = (value: string): string =>
  value
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/((?:api[_-]?key|token|secret)\s*[=:]\s*)\S+/gi, '$1***')
    .replace(/(Bearer\s+)\S+/gi, '$1***')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1***:***@')
    .trim()
    .slice(-1_500);

const toPublicMemoryError = (error: unknown, fallback: string): string => {
  const message = error instanceof Error ? sanitizeMemoryDiagnostic(error.message) : '';
  return message.replace(/openclaw/gi, 'memory service') || fallback;
};

const hasProviderIdentity = (
  value: unknown,
  agentId: string,
): value is Record<string, unknown> & { providerId: string } =>
  isRecord(value) &&
  value.version === MEMORY_API_VERSION &&
  value.agentId === agentId &&
  typeof value.providerId === 'string' &&
  Boolean(value.providerId.trim());

export const normalizeMemoryIndexStatus = (
  value: unknown,
  agentId: string,
): MemoryIndexStatus => {
  if (
    !hasProviderIdentity(value, agentId) ||
    (value.status !== 'ready' && value.status !== 'degraded' && value.status !== 'unavailable')
  ) {
    throw new Error(t('memoryStatusUnavailable'));
  }
  const message =
    value.status !== 'ready' && typeof value.message === 'string'
      ? sanitizeMemoryDiagnostic(value.message)
      : '';
  const providerStatus: MemoryIndexStatus = {
    providerId: value.providerId,
    available: value.status !== 'unavailable',
    dirty: false,
    health: {
      ready: MemoryIndexHealth.ProviderReady,
      degraded: MemoryIndexHealth.Degraded,
      unavailable: MemoryIndexHealth.Unavailable,
    }[value.status],
    ...(message && (value.status === 'unavailable' ? { error: message } : { warning: message })),
  };
  if (value.providerId !== MEMORY_CORE_PROVIDER || !providerStatus.available) {
    return providerStatus;
  }
  const item = isRecord(value.details) ? value.details.legacy : undefined;
  if (!isRecord(item) || typeof item.provider !== 'string' || item.backend !== 'builtin') {
    return providerStatus;
  }
  const vector = isRecord(item.vector) ? item.vector : {};
  const fts = isRecord(item.fts) ? item.fts : {};
  const custom = isRecord(item.custom) ? item.custom : {};
  const identity = isRecord(custom.indexIdentity) ? custom.indexIdentity : {};
  const stale =
    identity.status === 'missing' ||
    identity.status === 'mismatched' ||
    (typeof item.lastSyncError === 'string' && Boolean(item.lastSyncError.trim()));
  const vectorIndex = isRecord(vector.index) ? vector.index : {};
  const indexed = vectorIndex.state === 'complete' && identity.status === 'valid';
  const semantic = vector.enabled !== false && vector.semanticAvailable === true;
  const keywordOnly =
    custom.searchMode === 'fts-only' ||
    item.provider === 'none' ||
    vector.enabled === false ||
    vector.semanticAvailable === false;
  const health = stale
    ? MemoryIndexHealth.Stale
    : keywordOnly && fts.available === true
      ? MemoryIndexHealth.KeywordOnly
      : semantic
        ? MemoryIndexHealth.Ready
        : indexed && !keywordOnly
          ? MemoryIndexHealth.Indexed
          : fts.available === false && keywordOnly
            ? MemoryIndexHealth.Unavailable
            : MemoryIndexHealth.Unknown;
  const warnings = [message, identity.reason, item.lastSyncError, vector.loadError, fts.error]
    .filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()))
    .map(sanitizeMemoryDiagnostic)
    .filter(Boolean);
  return {
    ...providerStatus,
    health: value.status === 'degraded' && health === MemoryIndexHealth.Ready
      ? MemoryIndexHealth.Degraded
      : health,
    ...(warnings.length ? { warning: [...new Set(warnings)].join('\n') } : {}),
    ...(typeof item.chunks === 'number' && Number.isSafeInteger(item.chunks) && item.chunks >= 0
      ? { chunks: item.chunks }
      : {}),
    dirty: item.dirty === true,
  };
};

const buildOverview = async (workspaceDir: string): Promise<MemoryOverview> => {
  const documents = await scanMemoryDocuments(workspaceDir);
  return {
    documents,
    counts: countDocuments(documents),
    index: { available: false, dirty: false, loading: true },
  };
};

const resolveDocumentPath = (
  workspaceDir: string,
  relativePath: string,
): { filePath: string; relativePath: string; realFilePath: string; stats: fs.BigIntStats } | null => {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.includes('\0') || !isAllowedMemoryRelativePath(normalized)) return null;
  const workspaceRoot = path.resolve(workspaceDir);
  const filePath = path.resolve(workspaceRoot, normalized);
  const canonicalRelativePath = path.relative(workspaceRoot, filePath).replace(/\\/g, '/');
  if (!isAllowedMemoryRelativePath(canonicalRelativePath)) return null;
  try {
    const stats = fs.lstatSync(filePath, { bigint: true });
    if (!stats.isFile()) return null;
    const realWorkspace = fs.realpathSync(workspaceRoot);
    const realFile = fs.realpathSync(filePath);
    const realRelativePath = path.relative(realWorkspace, realFile).replace(/\\/g, '/');
    if (!isAllowedMemoryRelativePath(realRelativePath)) return null;
    return { filePath, relativePath: canonicalRelativePath, realFilePath: realFile, stats };
  } catch {
    return null;
  }
};

const readLineNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const normalizeSearchHits = (
  hits: unknown[],
  providerId: string,
  workspaceDir?: string,
): MemorySearchHit[] => {
  const documentPaths = new Map<string, string | null>();
  return hits.map(hit => {
    if (
      !isRecord(hit) ||
      !isRecord(hit.reference) ||
      hit.reference.providerId !== providerId ||
      typeof hit.reference.id !== 'string' ||
      !hit.reference.id.trim() ||
      typeof hit.excerpt !== 'string'
    ) {
      throw new Error(t('memorySearchUnavailable'));
    }
    const source = hit.source === 'memory' || hit.source === 'sessions' ? hit.source : undefined;
    const citation = Array.isArray(hit.citations) && isRecord(hit.citations[0])
      ? hit.citations[0]
      : undefined;
    const id = hit.reference.id;
    const localMemory = providerId === MEMORY_CORE_PROVIDER && source === 'memory';
    let documentPath: string | null | undefined;
    if (workspaceDir && localMemory) {
      documentPath = documentPaths.get(id);
      if (documentPath === undefined) {
        const locator = path.isAbsolute(id) ? path.relative(workspaceDir, id) : id;
        documentPath = resolveDocumentPath(workspaceDir, locator)?.relativePath ?? null;
        documentPaths.set(id, documentPath);
      }
    }
    const label = documentPath ?? (localMemory ? id : citation?.label);
    const startLine = readLineNumber(citation?.startLine);
    const endLine = readLineNumber(citation?.endLine);
    const score =
      providerId === MEMORY_CORE_PROVIDER &&
      typeof hit.score === 'number' && hit.score >= 0 && hit.score <= 1
        ? hit.score
        : undefined;
    return {
      ...(source ? { source } : {}),
      label: (typeof label === 'string' && label.trim() ? label : id).slice(0, 1_000),
      ...(documentPath ? { documentPath } : {}),
      ...(startLine !== undefined ? { startLine } : {}),
      ...(endLine !== undefined && startLine !== undefined && endLine >= startLine
        ? { endLine }
        : {}),
      ...(score !== undefined ? { score } : {}),
      snippet: hit.excerpt.slice(0, 8_000),
    };
  });
};

export const registerOpenClawMemoryHandlers = ({
  getManager,
  getConnectedGatewayClient,
  isAgentAvailable,
  requestGateway,
}: MemoryHandlerDependencies): void => {
  const assertAgentAvailable = (agentId: string) => {
    if (
      typeof agentId !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agentId) ||
      !isAgentAvailable(agentId)
    ) {
      throw new Error(t('agentUnavailable'));
    }
  };
  const workspace = async (agentId: string) => {
    assertAgentAvailable(agentId);
    return resolveMemoryWorkspace(getManager(), requestGateway, agentId);
  };

  registerMemoryLibraryHandlers({ assertAgentAvailable, getConnectedGatewayClient });

  ipcMain.handle(
    MemoryIpc.GetOverview,
    async (_event, agentId = MEMORY_AGENT_ID): Promise<MemoryOverviewResult> => {
      try {
        return { success: true, overview: await buildOverview(await workspace(agentId)) };
      } catch (error) {
        return {
          success: false,
          error: toPublicMemoryError(error, 'Failed to load memory overview'),
        };
      }
    },
  );

  ipcMain.handle(
    MemoryIpc.GetIndexStatus,
    async (_event, agentId = MEMORY_AGENT_ID): Promise<MemoryIndexStatusResult> => {
      try {
        assertAgentAvailable(agentId);
        const client = getConnectedGatewayClient();
        if (!client) return { success: false, error: t('memoryStatusUnavailable') };
        const result = await client.request<unknown>('memory.status', { agentId });
        return { success: true, index: normalizeMemoryIndexStatus(result, agentId) };
      } catch (error) {
        return {
          success: false,
          error: toPublicMemoryError(error, t('memoryStatusUnavailable')),
        };
      }
    },
  );

  ipcMain.handle(
    MemoryIpc.GetDocument,
    async (
      _event,
      relativePath: string,
      agentId = MEMORY_AGENT_ID,
    ): Promise<MemoryDocumentResult> => {
      try {
        const workspaceDir = await workspace(agentId);
        const resolved = resolveDocumentPath(workspaceDir, relativePath);
        if (!resolved) return { success: false, error: 'Memory document was not found' };
        const file = await fs.promises.open(resolved.realFilePath, MEMORY_READ_FLAGS);
        try {
          const stats = await file.stat({ bigint: true });
          if (!matchesMemoryFile(stats, resolved.stats)) {
            return { success: false, error: 'Memory document was not found' };
          }
          const size = Number(stats.size);
          if (size > MAX_DOCUMENT_BYTES) {
            return { success: false, error: 'Memory document is too large to preview' };
          }
          let bytes = await readFilePrefix(file, size + 1);
          // Read a growing file through the same descriptor within the existing preview limit.
          if (bytes.length > size && size < MAX_DOCUMENT_BYTES) {
            bytes = await readFilePrefix(file, MAX_DOCUMENT_BYTES + 1);
          }
          if (bytes.length > MAX_DOCUMENT_BYTES) {
            return { success: false, error: 'Memory document is too large to preview' };
          }
          const content = readMemoryText(bytes);
          const preview = bytes.length <= MAX_PREVIEW_BYTES
            ? content
            : readMemoryText(bytes.subarray(0, MAX_PREVIEW_BYTES));
          const document: MemoryDocument = {
            ...buildDocumentSummary(resolved.relativePath, path.basename(resolved.filePath), stats, preview),
            filePath: resolved.filePath,
            content,
          };
          return { success: true, document };
        } finally {
          await file.close();
        }
      } catch (error) {
        return {
          success: false,
          error: toPublicMemoryError(error, 'Failed to read memory document'),
        };
      }
    },
  );

  ipcMain.handle(
    MemoryIpc.Search,
    async (_event, query: string, agentId = MEMORY_AGENT_ID): Promise<MemorySearchResult> => {
      const normalizedQuery = typeof query === 'string' ? query.trim().slice(0, 500) : '';
      if (!normalizedQuery) return { success: true, hits: [] };
      try {
        assertAgentAvailable(agentId);
        const result = await requestGateway<unknown>('memory.search', {
          version: MEMORY_API_VERSION,
          query: normalizedQuery,
          agentId,
          maxResults: MAX_SEARCH_RESULTS,
        });
        if (!hasProviderIdentity(result, agentId) || !Array.isArray(result.hits)) {
          throw new Error(t('memorySearchUnavailable'));
        }
        const hits = result.hits.slice(0, MAX_SEARCH_RESULTS);
        const workspaceDir =
          result.providerId === MEMORY_CORE_PROVIDER &&
          hits.some(hit => isRecord(hit) && hit.source === 'memory')
            ? await workspace(agentId).catch((): undefined => undefined)
            : undefined;
        return {
          success: true,
          hits: normalizeSearchHits(hits, result.providerId, workspaceDir),
          ...(result.coverage === 'partial' || result.coverage === 'complete'
            ? { coverage: result.coverage }
            : {}),
          ...(typeof result.warning === 'string'
            ? { warning: sanitizeMemoryDiagnostic(result.warning) }
            : {}),
        };
      } catch (error) {
        return {
          success: false,
          error: toPublicMemoryError(error, t('memorySearchUnavailable')),
        };
      }
    },
  );
};
