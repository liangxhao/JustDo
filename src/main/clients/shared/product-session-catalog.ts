import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

import { isChromePermissionMode, type ChromePermissionMode, type ExternalConversationSource, type ExternalThread } from '../../../shared/external-conversations.js';
import { isPermissionMode, type PermissionMode } from '../../../shared/protocol.js';

export const productScopePattern = /^[a-f0-9]{64}$/u;
export const productSessionId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

export interface ProductSessionRecord {
  scope: string;
  home: string;
  id: string;
  source: ExternalConversationSource;
  title: string;
  createdAt?: number;
  updatedAt: number;
  hasMessages: boolean;
  pending?: string;
  archived: boolean;
  permissionMode?: PermissionMode;
  chromePermission?: ChromePermissionMode;
  externalModel?: string;
  replacementModel?: string;
  replacementRevision?: string;
  externalWorkspace?: string;
  lastTurn?: NonNullable<ExternalThread['lastTurn']>;
}

type Locator = Pick<ProductSessionRecord, 'scope' | 'source' | 'id'>;

function terminalRow(value: unknown): ProductSessionRecord['lastTurn'] {
  if (!value || typeof value !== 'object') return;
  const { clientTurnId, runId, outcome } = value as Record<string, unknown>;
  if (typeof clientTurnId === 'string' && clientTurnId && typeof runId === 'string' && runId &&
      (outcome === 'completed' || outcome === 'aborted' || outcome === 'error' || outcome === 'blocked'))
    return { clientTurnId, runId, outcome, executionSettled: true };
}

function records(home: string, scope: string, value: unknown): ProductSessionRecord[] {
  if (!value || typeof value !== 'object' || !('sessions' in value) || !Array.isArray(value.sessions)) return [];
  return value.sessions.flatMap((row: Record<string, unknown> | undefined) => {
    if (!row || row.deleted || (row.source !== 'chrome' && row.source !== 'external') ||
        typeof row.id !== 'string' || !productSessionId.test(row.id) || typeof row.title !== 'string' ||
        typeof row.updatedAt !== 'number' || !Number.isFinite(row.updatedAt)) return [];
    const source = row.source;
    return [{ home, scope, source, id: row.id, title: row.title, updatedAt: row.updatedAt,
      createdAt: typeof row.createdAt === 'number' && Number.isFinite(row.createdAt) ? row.createdAt : undefined,
      hasMessages: row.hasMessages === true, archived: row.archived === true,
      pending: typeof row.pending === 'string' ? row.pending : undefined,
      permissionMode: isPermissionMode(row.permissionMode) ? row.permissionMode : undefined,
      chromePermission: isChromePermissionMode(row.chromePermission) ? row.chromePermission : undefined,
      externalWorkspace: typeof row.externalWorkspace === 'string' && isAbsolute(row.externalWorkspace) &&
        !row.externalWorkspace.includes('\0') ? row.externalWorkspace : undefined,
      externalModel: typeof row.externalModel === 'string' && row.externalModel ? row.externalModel : undefined,
      replacementModel: typeof row.replacementModel === 'string' && row.replacementModel === row.externalModel &&
        typeof row.replacementRevision === 'string' && productScopePattern.test(row.replacementRevision)
        ? row.replacementModel : undefined,
      replacementRevision: typeof row.replacementRevision === 'string' ? row.replacementRevision : undefined,
      lastTurn: row.pending === undefined ? terminalRow(row.externalTurn) : undefined,
    }];
  });
}

export class ProductSessionCatalog {
  constructor(private readonly profilesRoot: string) {}

  async list(excludeScope?: string): Promise<ProductSessionRecord[]> {
    const root = await realpath(this.profilesRoot).catch(() => undefined);
    if (!root) return [];
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    const scopes = entries.filter(entry => entry.isDirectory() && productScopePattern.test(entry.name) && entry.name !== excludeScope);
    const rows: ProductSessionRecord[] = [];
    for (let index = 0; index < scopes.length; index += 16) {
      const group = await Promise.all(scopes.slice(index, index + 16).map(({ name }) => this.scope(root, name)));
      for (const profile of group) rows.push(...profile);
    }
    return rows;
  }

  async get(location: Locator): Promise<ProductSessionRecord | undefined> {
    if (!productSessionId.test(location.id) || !productScopePattern.test(location.scope)) return;
    const root = await realpath(this.profilesRoot).catch(() => undefined);
    if (!root) return;
    const rows = (await this.scope(root, location.scope)).filter(row => row.id === location.id && row.source === location.source);
    return rows.length === 1 ? rows[0] : undefined;
  }

  async home(scope: string) {
    if (!productScopePattern.test(scope)) return;
    const root = await realpath(this.profilesRoot).catch(() => undefined);
    return root && await this.scopeHome(root, scope);
  }

  private async scopeHome(root: string, scope: string) {
    const home = join(root, scope);
    try {
      if ((await lstat(home)).isDirectory() && relative(root, await realpath(home)) === scope) return home;
    } catch { /* A missing or redirected profile has no session authority. */ }
  }

  private async scope(root: string, scope: string): Promise<ProductSessionRecord[]> {
    try {
      const home = await this.scopeHome(root, scope);
      if (!home) return [];
      const index = join(home, 'active.json');
      if (!(await lstat(index)).isFile()) return [];
      return records(home, scope, JSON.parse(await readFile(index, 'utf8')));
    } catch { return []; }
  }
}
