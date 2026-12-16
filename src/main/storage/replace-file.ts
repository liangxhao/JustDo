import { randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { replaceFile } from '../../node/storage/replacement.js';
export { replaceFile };

const pending = new Map<string, Promise<void>>();

// Order the entire read/modify/write, including publishing the committed state.
// Each caller gets its own failure. Later operations may still proceed.
function ordered<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const key = process.platform === 'win32' ? file.toLowerCase() : file;
  const previous = pending.get(key) ?? Promise.resolve();
  const result = previous.then(operation);
  function settled() {
    if (pending.get(key) === tail) pending.delete(key);
  }
  const tail = result.then(settled, settled);
  pending.set(key, tail);
  return result;
}

export async function flushFileWrites() {
  while (pending.size) await Promise.all(pending.values());
}

async function commit(filename: string, content: string | Uint8Array, current?: () => boolean) {
  if (current && !current()) throw new Error('Destination context changed');
  const temp = join(dirname(filename), '.' + randomUUID() + '.tmp');
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(temp, filename, current);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

export function writeDocument(filename: string, content: string | Uint8Array, current?: () => boolean) {
  return ordered(filename, () => commit(filename, content, current));
}

export function withJsonFile<T>(filename: string,
  operation: (save: (value: unknown, current?: () => boolean) => Promise<void>) => Promise<T>) {
  return ordered(filename, () => operation((value, current) => commit(filename, JSON.stringify(value), current)));
}
