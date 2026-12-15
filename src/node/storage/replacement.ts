import { renameSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

// A Windows reader can briefly deny replacement. Retry the same rename only.
// Never remove the original, rerun the producer, or retry a permanent failure.
function retryDelay(error: unknown, attempt: number) {
  const code = (error as NodeJS.ErrnoException).code;
  if (attempt >= 8 || !code || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error;
  return Math.min(10 * 2 ** attempt, 250);
}

export async function replaceFile(temp: string, filename: string, current?: () => boolean) {
  for (let attempt = 0; ; attempt++) {
    if (current && !current()) throw new Error('Destination context changed');
    try { await rename(temp, filename); return; }
    catch (error) { await delay(retryDelay(error, attempt)); }
  }
}

// Host only. The send acknowledgement follows a durable pending marker and
// must stay in the same dispatch turn. Main uses the asynchronous path above.
export function replaceFileSync(temp: string, filename: string) {
  for (let attempt = 0; ; attempt++) {
    try { renameSync(temp, filename); return; }
    catch (error) {
      const wait = retryDelay(error, attempt);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}
