import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { AuthorizationServerMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Installed } from '../../../node/plugins/store.js';
import type { OAuthAccess } from '../../../shared/plugins/oauth.js';
import { scope } from '../../../node/plugins/mcp.js';
import { withJsonFile } from '../../storage/replace-file.js';
import { authorize, renew, revoke, revocationEndpoint, type SystemBrowser } from './mcp-authorization.js';

interface CryptoStorage {
  encrypt(value: string): string;
  decrypt(value: string): string;
}

interface Grant {
  binding: string;
  metadata: AuthorizationServerMetadata;
  access: OAuthAccess;
  refresh?: string;
  renewAt?: number;
}

function grant(entry: Installed, tokens: OAuthTokens, metadata: AuthorizationServerMetadata): Grant {
  if (!entry.oauth || !/^bearer$/i.test(tokens.token_type) || !/^[\x21-\x7e]{1,32768}$/.test(tokens.access_token) ||
      (tokens.refresh_token !== undefined && (!tokens.refresh_token || tokens.refresh_token.length > 32768)) ||
      (tokens.expires_in !== undefined && (!Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0)))
    throw new Error('Invalid OAuth tokens');
  const lifetime = tokens.expires_in !== undefined ? tokens.expires_in * 1000 : undefined;
  return {
    binding: scope(entry), metadata, refresh: tokens.refresh_token,
    access: { token: tokens.access_token, version: randomUUID() },
    renewAt: lifetime === undefined ? undefined :
      Date.now() + lifetime - (tokens.refresh_token ? Math.min(lifetime * 0.1, 30000) : 0),
  };
}

// Each authorized account gets a separate opaque file. Token rotation never
// overwrites extension settings. All read/refresh/delete operations on a grant
// share the same commit queue, including requests from a replacement Host.
export class McpTokens {
  private active?: AbortController;
  private readonly refreshing = new Map<string, Promise<OAuthAccess>>();

  constructor(private readonly root: string, private readonly storage: CryptoStorage, private readonly open: SystemBrowser) {}

  private file(entry: Installed) {
    if (!entry.grant || !/^[a-f0-9-]{36}$/.test(entry.grant)) throw new Error('Missing authorization');
    return join(this.root, 'mcp-auth-' + entry.grant + '.json');
  }

  private async read(entry: Installed) {
    const cipher = JSON.parse(await readFile(this.file(entry), 'utf8'));
    const item: Grant = JSON.parse(this.storage.decrypt(cipher));
    if (item.binding !== scope(entry)) throw new Error('OAuth configuration changed');
    return item;
  }

  cancel() { this.active?.abort(); }

  async authorize(entry: Installed): Promise<Installed> {
    if (this.active || !entry.oauth || entry.auth !== 'OAuth') throw new Error('Authorization unavailable');
    const controller = this.active = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const { tokens, metadata } = await authorize(entry.oauth, entry.source, this.open, controller.signal);
      controller.signal.throwIfAborted();
      const next = { ...entry, grant: randomUUID(), revocable: !!revocationEndpoint(metadata) };
      const item = grant(next, tokens, metadata);
      await withJsonFile(this.file(next), save => save(this.storage.encrypt(JSON.stringify(item))));
      if (controller.signal.aborted) {
        await this.erase(next);
        throw new Error('Authorization cancelled');
      }
      return next;
    } finally {
      clearTimeout(timeout);
      this.active = undefined;
    }
  }

  async access(entry: Installed, rejected?: string): Promise<OAuthAccess> {
    if (!entry.enabled || !entry.oauth || entry.auth !== 'OAuth') throw new Error('Not authorized');
    const file = this.file(entry);
    const config = entry.oauth;
    const key = scope(entry);
    const pending = this.refreshing.get(key);
    if (pending) {
      const access = await pending;
      if (rejected !== access.version) return access;
    }
    const operation = withJsonFile(file, async save => {
      const item = await this.read(entry);
      if (rejected !== item.access.version && (item.renewAt === undefined || item.renewAt > Date.now()))
        return item.access;
      if (!item.refresh) throw new Error('Authorization expired');
      const tokens = await renew(config, entry.source, item.metadata, item.refresh);
      const next = grant(entry, tokens, item.metadata);
      await save(this.storage.encrypt(JSON.stringify(next)));
      return next.access;
    });
    this.refreshing.set(key, operation);
    try { return await operation; }
    finally { if (this.refreshing.get(key) === operation) this.refreshing.delete(key); }
  }

  async revoke(entry: Installed) {
    const config = entry.oauth;
    if (!config || !entry.revocable) throw new Error('Revocation not available');
    await withJsonFile(this.file(entry), async () => {
      const item = await this.read(entry);
      const endpoint = revocationEndpoint(item.metadata);
      if (!endpoint) throw new Error('Revocation not available');
      await revoke(config, endpoint, item.access.token, item.refresh);
    });
  }

  async erase(entry: Installed) {
    const file = this.file(entry);
    await withJsonFile(file, async () => {
      await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    });
  }
}
