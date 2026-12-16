import { type BigIntStats, constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import type { McpAppOpenedFileCapability } from '../../../../plugins/sdk/app-plugin-sdk/mcp-app.js';

const maxChunkBytes = 4 * 1024 * 1024;

type Lease = { file: string; info: BigIntStats; current(): boolean };

export function openedFileAsset(lease: Lease, sessionCurrent: () => boolean) {
  const { file, info } = lease;
  const byteLength = Number(info.size);
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) throw new Error('Invalid file size');
  const matches = (stat: BigIntStats) => stat.isFile() && stat.nlink === 1n && stat.dev === info.dev &&
    stat.ino === info.ino && stat.size === info.size && stat.ctimeNs === info.ctimeNs && stat.mtimeNs === info.mtimeNs;
  const current = () => sessionCurrent() && lease.current();
  return {
    info: { version: 1, name: basename(file), byteLength, maxChunkBytes } satisfies McpAppOpenedFileCapability,
    current,
    async read(offset: unknown, length: unknown) {
      if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > byteLength ||
          typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 ||
          length > maxChunkBytes || length > byteLength - offset || !current()) throw new Error('Invalid file read');
      const descriptor = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!matches(await descriptor.stat({ bigint: true })) || !current()) throw new Error('The file changed');
        const bytes = Buffer.alloc(length);
        for (let progress = 0; progress < bytes.length;) {
          const { bytesRead } = await descriptor.read(bytes, progress, bytes.length - progress, offset + progress);
          if (!bytesRead) throw new Error('The file changed');
          progress += bytesRead;
        }
        if (!matches(await descriptor.stat({ bigint: true })) || !current()) throw new Error('The file changed');
        return bytes;
      } finally {
        await descriptor.close();
      }
    },
  };
}

export type OpenedFileAsset = ReturnType<typeof openedFileAsset>;
