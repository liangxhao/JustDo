import { randomUUID } from 'node:crypto';
import fs, { type FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { finished, pipeline } from 'node:stream/promises';

import {
  entryIdentity,
  type ExportOutputFileSnapshot,
  matchesFile,
  readOutputFileSnapshot,
} from './outputIdentity';

export type ExportRange = { offset: number; bytes: number };
export type ExportSpool = {
  readonly offset: number;
  append: (text: string) => Promise<ExportRange>;
  read: (range: ExportRange) => AsyncIterable<Buffer>;
};

function createSpool(file: FileHandle): ExportSpool {
  let offset = 0;
  return {
    get offset() {
      return offset;
    },
    async append(text) {
      const range = { offset, bytes: Buffer.byteLength(text) };
      await file.writeFile(text);
      offset += range.bytes;
      return range;
    },
    async *read(range) {
      for (let read = 0; read < range.bytes;) {
        const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, range.bytes - read));
        const { bytesRead } = await file.read(chunk, 0, chunk.length, range.offset + read);
        if (!bytesRead) throw new Error('Session export page could not be read');
        read += bytesRead;
        yield chunk.subarray(0, bytesRead);
      }
    },
  };
}

/** Stage privately and publish a complete file through a same-directory rename. */
export async function writeStagedExportFile(
  { destination, assertCurrent, signal, beforePublish }: {
    destination: string; assertCurrent: () => void; signal: AbortSignal; beforePublish?: () => Promise<void>;
  },
  stage: (spool: ExportSpool) => Promise<AsyncIterable<string | Uint8Array>>,
): Promise<void> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'session-export-'));
  const temporary = path.join(path.dirname(destination), `.session-export-${randomUUID()}.tmp`);
  let file: FileHandle | undefined;
  let ownsTemporary = false;
  let temporarySnapshot: ExportOutputFileSnapshot | undefined;
  try {
    file = await fs.open(path.join(directory, 'pages'), 'wx+', 0o600);
    const content = await stage(createSpool(file));
    assertCurrent();
    const outputFile = await fs.open(temporary, 'wx', 0o600);
    ownsTemporary = true;
    const output = outputFile.createWriteStream();
    try {
      if (beforePublish) temporarySnapshot = { identity: entryIdentity(await outputFile.stat({ bigint: true })) };
      await pipeline(content, output, { signal });
    } finally {
      output.destroy();
      await finished(output).catch(() => {});
    }
    if (beforePublish) {
      const complete = readOutputFileSnapshot(temporary);
      if (!complete || !temporarySnapshot || !matchesFile(complete, temporarySnapshot)) {
        throw new Error('Session export staged file changed');
      }
      temporarySnapshot = complete;
      await beforePublish();
    }
    signal.throwIfAborted();
    assertCurrent();
    if (temporarySnapshot && !matchesFile(readOutputFileSnapshot(temporary), temporarySnapshot)) {
      throw new Error('Session export staged file changed');
    }
    await fs.rename(temporary, destination);
    ownsTemporary = false;
  } finally {
    await file?.close().catch(() => {});
    if (ownsTemporary) {
      try {
        if (!beforePublish || (temporarySnapshot && matchesFile(readOutputFileSnapshot(temporary), temporarySnapshot))) {
          await fs.rm(temporary, { force: true });
        }
      } catch {
        // Cleanup should preserve the original export failure.
      }
    }
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
