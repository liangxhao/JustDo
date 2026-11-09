import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface ManagedInputIdentity { agentId: string; sessionKey: string; sessionId: string; runId: string }
export interface ManagedInputDisposition {
  assertClear(identity: ManagedInputIdentity): void;
  prepare(identity: ManagedInputIdentity): () => void;
}

/** Negative metadata only. An uncertain admission cannot become replayable after restart. */
export function createManagedInputDisposition(directory: string): ManagedInputDisposition {
  const filename = ({ agentId, sessionKey, sessionId, runId }: ManagedInputIdentity) => {
    if ([agentId, sessionKey, sessionId, runId].some(value => typeof value !== 'string' || !value || value.length > 4096 || /[\s\0]/u.test(value)))
      throw new Error('Native input disposition requires an exact bounded identity.');
    return path.join(directory,
      `${createHash('sha256').update(JSON.stringify([agentId, sessionKey, sessionId])).digest('hex')}.json`);
  };
  const assertClear = (identity: ManagedInputIdentity) => {
    try { lstatSync(filename(identity)); }
    catch (error) {
      if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') return;
      throw error;
    }
    throw new Error('The native input disposition is uncertain; this session cannot continue.');
  };
  return {
    assertClear,
    prepare(identity) {
      const file = filename(identity);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      assertClear(identity);
      const contents = JSON.stringify({ version: 1, state: 'pending', id: randomUUID(), ...identity });
      const descriptor = openSync(file, 'wx', 0o600);
      try {
        writeFileSync(descriptor, contents);
        fsyncSync(descriptor);
      } finally { closeSync(descriptor); }
      return () => {
        const metadata = lstatSync(file);
        if (!metadata.isFile() || metadata.size > 16_384 || readFileSync(file, 'utf8') !== contents)
          throw new Error('The native input disposition owner changed.');
        unlinkSync(file);
      };
    },
  };
}
