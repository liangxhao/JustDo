import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';

import type { McpProfileCredential } from '../../../node/plugins/mcp-profile.js';
import { writeDocument } from '../../storage/replace-file.js';

interface SecureStorage {
  encrypt(value: string): string;
  decrypt(value: string): string;
}

/** A profile row selects one opaque credential file. Replacements never overwrite an active credential. */
export class McpCredentials {
  constructor(private readonly root: string, private readonly storage: SecureStorage) {}

  private filename(reference: string) {
    if (!/^MCP_[a-f0-9]{32,64}$/.test(reference)) throw new Error('Invalid MCP credential reference');
    return join(this.root, 'mcp-credential-' + reference.slice(4) + '.json');
  }

  read(id: string, reference?: string): McpProfileCredential | undefined {
    if (!reference) return;
    try {
      const encrypted = JSON.parse(readFileSync(this.filename(reference), 'utf8')) as string;
      const { entryId, credential } = JSON.parse(this.storage.decrypt(encrypted)) as {
        entryId: string; credential: McpProfileCredential;
      };
      if (entryId === id && credential.reference === reference) return credential;
    } catch { /* An unreadable credential leaves only its own connection unauthorized. */ }
  }

  async prepare(id: string, metadata: Omit<McpProfileCredential, 'reference'>) {
    const reference = 'MCP_' + randomUUID().replaceAll('-', '');
    const credential = { ...metadata, reference };
    const encrypted = this.storage.encrypt(JSON.stringify({ entryId: id, credential }));
    await writeDocument(this.filename(reference), JSON.stringify(encrypted));
    return credential;
  }

  async erase(reference: string) {
    await unlink(this.filename(reference)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
